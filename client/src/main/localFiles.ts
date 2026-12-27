// A file an agent showed in its chat (`show_in_chat`), for the chat's card
// (renderer/chat/_components/ShownFileCard.tsx). Only a file inside a chat's
// own `shown/` folder under `<data>/workspaces/<workspace>/` is read, served,
// opened or copied.
//
// A page loads from `cs-file://shown/<path>`, so the links between a
// page and the assets copied with it resolve. A page may run script: a
// mock-up or an A2UI preview is a React or Lit page whose libraries come from
// a CDN (esm.sh, unpkg), and drawn without script it is blank. It runs in a
// sandbox with an opaque origin (the CSP's and the frame's `allow-scripts`,
// never `allow-same-origin`): no storage, no cookies, no reach into the app,
// no popups, forms or top navigation, and it loads only from that folder,
// inline data and https. It cannot call anything on this machine (no
// http://localhost), so the engine's MCP host stays out of its reach. A link
// in it opens in the operator's browser.
//
// The backdrop behind the app (renderer/backdrop/BackdropLayer.tsx) loads
// from `cs-file://backdrop/<plugin>/<file>`: a plain file name in the
// `backdrops/` folder of the installed plugin that brings the look (or a bare
// `<file>` in `<data>/backdrops/`), in the same sandbox, so a page an agent
// wrote runs as a shown one does.
//
// A running plugin's hidden frame loads from `cs-file://plugin/<id>/<n>.html`,
// the document the window staged for it (main/plugins/documents.ts), under
// its own stricter policy. A plugin's or an agent's EChart draws in a frame on
// `cs-file://chart/<n>.html`, the one chart document the window staged. A
// Canvas draws its plugin's HTML in a frame on `cs-file://canvas/<n>.html`,
// under the canvas policy (shared/canvas.ts): nothing fetched, no origin.
import { copyFile, open, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { dialog, net, protocol, shell, type WebContents } from "electron";

import { CHANNEL, type ShownRead } from "../shared/bridge.ts";
import { handle, windowOf } from "./handlers.ts";
import { LOCAL_SCHEME, PREVIEW_BYTES, fileExtension, fileMode, isShownPath } from "../shared/fileMode.ts";
import { SHOWN_PAGE_REPORTER } from "../shared/shownPage.ts";
import { PLUGIN_ID } from "../shared/plugins.ts";
import { CANVAS_HOST, CANVAS_POLICY } from "../shared/canvas.ts";
import { CHART_HOST, CHART_POLICY, PLUGIN_HOST, PLUGIN_POLICY, stagedCanvasDocument, stagedChartDocument, stagedPluginDocument } from "./plugins/documents.ts";
import { pluginsDir } from "./plugins/store.ts";
import { hostCopiesDir, hostCopy, type HostFile } from "./hostCopies.ts";

const HOST = "shown";
const BACKDROP_HOST = "backdrop";

/** A backdrop's file name, as the engine allows it: no folders, no leading dot. */
const BACKDROP_FILE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

const LOCAL = `${LOCAL_SCHEME}: data: blob:`;

const POLICY = [
  "default-src 'none'",
  `img-src ${LOCAL} https:`,
  `style-src ${LOCAL} https: 'unsafe-inline'`,
  `font-src ${LOCAL} https:`,
  `media-src ${LOCAL} https:`,
  // 'unsafe-eval' is for Babel standalone, which a no-build React mock-up compiles its JSX with.
  `script-src ${LOCAL} https: 'unsafe-inline' 'unsafe-eval'`,
  `worker-src ${LOCAL}`,
  `connect-src ${LOCAL_SCHEME}: data: https:`,
  "form-action 'none'",
  "sandbox allow-scripts",
].join("; ");

/** Before the app is ready: the scheme is a standard one, so relative links resolve. */
export function registerLocalScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: LOCAL_SCHEME, privileges: { standard: true, secure: true, stream: true } }]);
}

/** [path]'s `cs-file:` address. */
const shownUrl = (path: string): string => `${LOCAL_SCHEME}://${HOST}${pathToFileURL(path).pathname}`;

/** [path] with its links resolved when it is a file a chat holds, here or as a copy from the computer that holds it, else null. */
async function inShown(dataDir: string, path: string): Promise<string | null> {
  if (!isAbsolute(path)) return null;
  try {
    const real = await realpath(resolve(path));
    const below = async (folder: string): Promise<string | null> => {
      const rel = relative(await realpath(folder), real);
      return !rel || rel.startsWith("..") || isAbsolute(rel) ? null : rel;
    };
    // A data folder an older build made keeps its workspaces under `boards`, as the engine still reads them.
    const rel = (await below(join(dataDir, "workspaces")).catch(() => null)) ?? (await below(join(dataDir, "boards")).catch(() => null));
    const held = rel ? isShownPath(rel.split(sep)) : (await below(hostCopiesDir(dataDir)).catch(() => null)) !== null;
    if (!held) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}

/**
 * [path] (`<plugin>/<file>`, or a bare `<file>` in the inbox) when it is a plain
 * file in that installed plugin's backdrops folder, or in `<data>/backdrops/`.
 */
async function inBackdrops(dataDir: string, path: string): Promise<string | null> {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (parts.length > 2 || !BACKDROP_FILE.test(name)) return null;
  if (parts.length === 2 && !PLUGIN_ID.test(parts[0]!)) return null;
  const folder = parts.length === 2 ? join(pluginsDir(dataDir), parts[0]!, "backdrops") : join(dataDir, "backdrops");
  try {
    const real = await realpath(join(folder, name));
    if (dirname(real) !== (await realpath(folder))) return null;
    return (await stat(real)).isFile() ? real : null;
  } catch {
    return null;
  }
}

/** A file that is gone and one outside the chats' folders read alike, so nothing else is probed. */
async function read(dataDir: string, path: string): Promise<ShownRead> {
  const real = await inShown(dataDir, path);
  if (!real) return { kind: "missing" };
  const mode = fileMode(real);
  if (mode === "external" || mode === "unknown") return { kind: "external", extension: fileExtension(real) };
  const size = (await stat(real)).size;
  if (size === 0) return { kind: "empty" };
  if (mode === "html" || mode === "pdf" || mode === "image" || mode === "svg") return { kind: "url", url: shownUrl(real) };
  const length = Math.min(size, PREVIEW_BYTES);
  const file = await open(real, "r");
  try {
    const bytes = new Uint8Array(length);
    await file.read(bytes, 0, length, 0);
    const text = new TextDecoder("utf-8").decode(bytes);
    if (!text.trim()) return { kind: "empty" };
    return { kind: "text", text, truncated: size > PREVIEW_BYTES };
  } finally {
    await file.close();
  }
}

/**
 * The answer to a `cs-file:` request: what the app's windows load through the
 * scheme, and browser tabs through the gateway (`gateway/gateway.ts`), which
 * hands it the same address and rewrites the policy's `cs-file:` to its own.
 */
export async function answerLocal(dataDir: string, request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === PLUGIN_HOST || url.hostname === CHART_HOST) {
    const plugin = url.hostname === PLUGIN_HOST;
    const html = plugin ? stagedPluginDocument(url.pathname) : stagedChartDocument(url.pathname);
    if (html === null) return new Response(null, { status: 404 });
    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": plugin ? PLUGIN_POLICY : CHART_POLICY,
        "X-Content-Type-Options": "nosniff",
        // The chart document is the same for every chart; each frame may keep it.
        "Cache-Control": plugin ? "no-store" : "private, max-age=86400",
      },
    });
  }
  if (url.hostname === CANVAS_HOST) {
    const html = stagedCanvasDocument(url.pathname);
    if (html === null) return new Response(null, { status: 404 });
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": CANVAS_POLICY, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" },
    });
  }
  let real: string | null = null;
  if (url.hostname === HOST) real = await inShown(dataDir, fileURLToPath(`file://${url.pathname}`));
  else if (url.hostname === BACKDROP_HOST) real = await inBackdrops(dataDir, url.pathname.slice(1));
  if (!real) return new Response(null, { status: 404 });
  // The Range header passes on, so a video seeks and loops.
  const range = request.headers.get("Range");
  const answer = await net.fetch(pathToFileURL(real).href, range ? { headers: { Range: range } } : undefined);
  const headers = new Headers(answer.headers);
  headers.set("Content-Security-Policy", POLICY);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  // A shown page says how tall it is, so its frame in the chat fits it. Added at the end, past any doctype.
  if (url.hostname === HOST && !range && answer.ok && fileMode(real) === "html") {
    headers.delete("Content-Length");
    return new Response(new Blob([await answer.arrayBuffer(), SHOWN_PAGE_REPORTER]), { status: answer.status, headers });
  }
  return new Response(answer.body, { status: answer.status, headers });
}

export function serveLocalFiles(dataDir: string, hostFile?: HostFile): void {
  protocol.handle(LOCAL_SCHEME, (request) => answerLocal(dataDir, request));
  // A file a chat on another computer shows is read from this computer's copy of it.
  const here = async (path: string, environmentId?: string): Promise<string> =>
    environmentId && hostFile ? ((await hostCopy(dataDir, hostFile, environmentId, path)) ?? "") : path;
  handle(CHANNEL.readShown, (_, path: string, environmentId?: string): Promise<ShownRead> =>
    here(path, environmentId)
      .then((file) => read(dataDir, file))
      .catch(() => ({ kind: "missing" }) as const),
  );
  handle(CHANNEL.openShown, async (_, path: string, environmentId?: string) => {
    const real = await inShown(dataDir, await here(path, environmentId));
    // A file from another computer opens only as a kind the app knows: its
    // name is that computer's to choose, and the system would run a
    // `.command`, `.app` or installer it was handed.
    if (real && (!environmentId || fileMode(real) !== "unknown")) await shell.openPath(real);
  });
  handle(CHANNEL.saveShownCopy, async (caller, path: string, environmentId?: string): Promise<boolean> => {
    const real = await inShown(dataDir, await here(path, environmentId));
    if (!real) return false;
    // A browser tab's dialog opens on its own, never on a window that may be hidden.
    const window = windowOf(caller);
    const options = { defaultPath: basename(real) };
    const picked = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (picked.canceled || !picked.filePath) return false;
    try {
      await copyFile(real, picked.filePath);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Keeps a frame in [contents] on this machine's files: a link that would
 * take it elsewhere opens in the operator's browser instead.
 */
export function keepFramesLocal(contents: WebContents): void {
  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame) return;
    const url = event.url;
    if (url.startsWith(`${LOCAL_SCHEME}:`) || url.startsWith("about:")) return;
    event.preventDefault();
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
  });
}
