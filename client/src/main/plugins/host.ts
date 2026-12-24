// What a plugin's logic may ask of this process, each held to its manifest:
// https requests to the hosts it names, its own secrets (encrypted with the
// OS keychain's key through safeStorage) and storage, a browser sign-in on
// the app's loopback listener, opening a web page, reading its own files,
// and publishing what the engine reads (thread badges, agent context).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { extname, join } from "node:path";

import { safeStorage, shell } from "electron";

import { agentContextProblem, hostAllowed, PUBLISHED_KEY, type FetchAnswer, type InstalledPlugin, type PluginHostCall } from "../../shared/plugins.ts";
import { fetchPermitted } from "./fetchPermitted.ts";
import { pageWords, signInPage } from "./signInPage.ts";
import { pluginDataDir, pluginFile } from "./store.ts";

/** The loopback port a provider sends a sign-in back to; the one the tracker OAuth apps register. */
export const OAUTH_PORT = 8976;
const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_STORAGE = 4 * 1024 * 1024;
/** How long one request may take, body included; the frame's SDK gives up a little later. */
const FETCH_MS = 75_000;

const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

function readJson(file: string): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function writeJson(file: string, value: unknown): void {
  const text = JSON.stringify(value);
  if (text.length > MAX_STORAGE) throw new Error("the plugin's storage would pass 4 MB");
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function readSecrets(file: string): Record<string, string> {
  try {
    const bytes = readFileSync(file);
    return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(bytes) : bytes.toString("utf8")) as Record<string, string>;
  } catch {
    return {};
  }
}

function writeSecrets(file: string, secrets: Record<string, string>): void {
  const text = JSON.stringify(secrets);
  // Without a keychain (a bare Linux session) the file is the plugin's own, readable by this user only.
  writeFileSync(`${file}.tmp`, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

let signIn: { server: Server; reject: (e: Error) => void } | null = null;

function cancelSignIn(): void {
  if (!signIn) return;
  signIn.reject(new Error("cancelled"));
  signIn.server.close();
  signIn = null;
}

/**
 * Opens [authorizeUrl] in the browser and waits for the provider to come
 * back to [callbackPath]; the query it came back with. With [state], a
 * callback carrying another is refused, and so is one carrying `error`,
 * each with the failed page.
 */
function loopbackSignIn(authorizeUrl: string, callbackPath: string, state: string | undefined, pages: { done?: unknown; failed?: unknown } | undefined): Promise<Record<string, string>> {
  cancelSignIn();
  return new Promise((resolvePromise, reject) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${OAUTH_PORT}`);
      if (url.pathname !== callbackPath) {
        res.writeHead(204).end();
        return;
      }
      const query = Object.fromEntries(url.searchParams);
      const refused = query.error
        ? `Sign-in was cancelled or denied (${query.error_description ?? query.error}).`
        : state !== undefined && query.state !== state
          ? "Sign-in response failed a security check (state mismatch). Please try again."
          : state !== undefined && !query.code
            ? "No authorization code returned."
            : null;
      res.writeHead(refused ? 400 : 200, { "content-type": "text/html; charset=utf-8" }).end(signInPage(!refused, pageWords(refused ? pages?.failed : pages?.done, !refused)));
      clearTimeout(timer);
      server.close();
      signIn = null;
      if (refused) reject(new Error(refused));
      else resolvePromise(query);
    });
    const timer = setTimeout(() => {
      if (signIn?.server === server) cancelSignIn();
    }, OAUTH_TIMEOUT_MS);
    server.on("error", (e: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      signIn = null;
      reject(new Error(e.code === "EADDRINUSE" ? `port ${OAUTH_PORT} is in use by another sign-in` : e.message));
    });
    signIn = { server, reject };
    server.listen(OAUTH_PORT, "127.0.0.1", () => void shell.openExternal(authorizeUrl));
  });
}

/** Answers [call] for [plugin]; throws with a reason the plugin's logic sees. */
export async function hostCall(dataDir: string, plugin: InstalledPlugin, call: PluginHostCall): Promise<unknown> {
  const { manifest } = plugin;
  const data = pluginDataDir(dataDir, manifest.id);
  const need = (granted: boolean | undefined, what: string) => {
    if (!granted) throw new Error(`${manifest.name} has no ${what} permission in its plugin.json`);
  };
  switch (call.op) {
    case "fetch": {
      let url: URL;
      try {
        url = new URL(call.url);
      } catch {
        throw new Error("not a URL");
      }
      const permit = (to: URL) => {
        const local = to.protocol === "http:" && ["127.0.0.1", "localhost"].includes(to.hostname) && process.env.COMMANDSLATE_PLUGIN_STAND_IN === "1";
        if (to.protocol !== "https:" && !local) throw new Error("plugins reach the web over https only");
        if (!local && !hostAllowed(manifest, to.hostname)) throw new Error(`${to.hostname} is not among ${manifest.name}'s permitted hosts`);
      };
      // Never left open: a server that stops answering mid-request would hold the plugin's call for good.
      const res = await fetchPermitted(url, { method: call.method ?? "GET", headers: call.headers, body: call.body, credentials: "omit", signal: AbortSignal.timeout(FETCH_MS) }, permit);
      const body = await res.text();
      if (body.length > MAX_RESPONSE) throw new Error("the answer is larger than 8 MB");
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));
      return { status: res.status, headers, body } satisfies FetchAnswer;
    }
    case "secretGet":
    case "secretSet": {
      need(manifest.permissions?.secrets || manifest.contributes?.settings?.some((s) => s.type === "secret"), "secrets");
      mkdirSync(data, { recursive: true });
      const file = join(data, "secrets.bin");
      const secrets = readSecrets(file);
      if (call.op === "secretGet") return secrets[call.key] ?? null;
      if (call.value === null) delete secrets[call.key];
      else secrets[call.key] = call.value;
      writeSecrets(file, secrets);
      return null;
    }
    case "storageGet":
    case "storageSet": {
      mkdirSync(data, { recursive: true });
      const file = join(data, "storage.json");
      const store = readJson(file);
      if (call.op === "storageGet") return store[call.key] ?? null;
      if (call.value === null || call.value === undefined) delete store[call.key];
      else store[call.key] = call.value;
      writeJson(file, store);
      return null;
    }
    case "oauth": {
      need(manifest.permissions?.oauth, "oauth");
      if (!call.authorizeUrl.startsWith("https://")) throw new Error("a sign-in page must be https");
      if (!/^\/[A-Za-z0-9/_-]{1,120}$/.test(call.callbackPath)) throw new Error("the callback path must be a plain path");
      return loopbackSignIn(call.authorizeUrl, call.callbackPath, typeof call.state === "string" ? call.state : undefined, call.pages);
    }
    case "oauthCancel":
      cancelSignIn();
      return null;
    case "publish": {
      if (!PUBLISHED_KEY.test(call.key)) throw new Error("not a key a plugin publishes");
      const kind = call.key.slice(0, call.key.indexOf(":"));
      need(kind === "threadBadge" ? manifest.contributes?.threadBadges : manifest.contributes?.agentContext, kind === "threadBadge" ? "contributes.threadBadges" : "contributes.agentContext");
      const problem = kind === "agentContext" && call.value != null ? agentContextProblem(call.value) : null;
      if (problem) throw new Error(problem);
      mkdirSync(data, { recursive: true });
      const file = join(data, "published.json");
      const published = readJson(file);
      if (call.value === null || call.value === undefined) delete published[call.key];
      else published[call.key] = call.value;
      writeJson(file, published);
      return null;
    }
    case "openUrl":
      if (!/^https?:\/\//.test(call.url)) throw new Error("only web pages open");
      await shell.openExternal(call.url);
      return null;
    case "file": {
      const bytes = pluginFile(plugin, call.path);
      if (!bytes) return null;
      if (call.as === "text") return bytes.toString("utf8");
      const mime = MIME[extname(call.path).toLowerCase()];
      return mime ? `data:${mime};base64,${bytes.toString("base64")}` : null;
    }
  }
}
