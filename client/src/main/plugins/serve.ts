// The IPC side of installed plugins, and the agents' tool inbox: the engine's
// MCP server writes `<data>/plugin-inbox/<id>.request.json` for a plugin's
// tool, this process hands it to the workspace window (where the plugin's
// logic runs) and writes back `<id>.result.json`.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";

import { app, BrowserWindow, dialog } from "electron";

import { handle } from "../handlers.ts";

import { l10n } from "../../renderer/l10n.ts";
import { reach, reachesFurther } from "../../renderer/plugins/_lib/reach.ts";
import { CHANNEL, type BridgeEvent } from "../../shared/bridge.ts";
import { MANIFEST_FILE, manifestProblem, PLUGIN_GATE_HOOKS, type PluginHostCall, type PluginManifest, type PluginToolCall, type PluginToolResult } from "../../shared/plugins.ts";
import { stageCanvasDocument, stageChartDocument, stagePluginDocument } from "./documents.ts";
import { hostCall } from "./host.ts";
import { checkoutRepo, followAll, followFolder, installFromGit, publishToGit, setFollow, updateFromGit } from "./git.ts";
import { workspaceRepos } from "./repos.ts";
import { bundledPluginIds, bundledPluginsDir, removedBundledPlugins, restoreBundledPlugins, seedBundledPlugins } from "./seed.ts";
import { findPlugin, installPlugin, listPlugins, pluginsDir, removePlugin, setPluginEnabled } from "./store.ts";

const POLL_MS = 250;
/** How long the plugins folder stays quiet before a change to it is told, so one install is one refresh. */
const WATCH_SETTLE_MS = 400;

/** The largest picture a plugin's page reads, so a stray pick does not pull gigabytes into the window. */
const MAX_PICKED_IMAGE = 64 * 1024 * 1024;
const PICKED_IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif" };

/**
 * A picture as a data URL, for the window to sample. The window only asks for
 * a path the operator picked or dropped (runtime.ts keeps them); a plugin never
 * names one.
 */
async function readPickedImage(path: unknown): Promise<string | null> {
  if (typeof path !== "string" || !isAbsolute(path)) return null;
  const type = PICKED_IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type) return null;
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > MAX_PICKED_IMAGE) return null;
    return `data:${type};base64,${(await readFile(path)).toString("base64")}`;
  } catch {
    return null;
  }
}
const FOLLOW_FIRST_MS = 15_000;
const FOLLOW_EVERY_MS = 3 * 60_000;

/** [toWorkspace] reaches the workspace window, where the plugins' logic runs, and says whether it is open; [broadcast] reaches every window. */
export function servePlugins(dataDir: string, broadcast: (event: BridgeEvent) => void, toWorkspace: (event: BridgeEvent) => boolean): void {
  const changed = () => broadcast({ type: "pluginsChanged" });
  const bundledDir = bundledPluginsDir({ isPackaged: app.isPackaged, resourcesPath: process.resourcesPath, appPath: app.getAppPath() });
  if (seedBundledPlugins(dataDir, bundledDir).length > 0) changed();
  handle(CHANNEL.plugins, () => listPlugins(dataDir, bundledPluginIds(bundledDir)));
  handle(CHANNEL.removedBundledPlugins, () => removedBundledPlugins(dataDir, bundledDir));
  handle(CHANNEL.restoreBundledPlugins, () => {
    const restored = restoreBundledPlugins(dataDir, bundledDir);
    if (restored.length > 0) changed();
    return restored;
  });
  // The engine installs and removes the plugins theme_save and backdrop_save make itself, so the folder is watched for them.
  mkdirSync(pluginsDir(dataDir), { recursive: true });
  let settle: ReturnType<typeof setTimeout> | null = null;
  try {
    watch(pluginsDir(dataDir), () => {
      if (settle) clearTimeout(settle);
      settle = setTimeout(changed, WATCH_SETTLE_MS);
    }).on("error", () => undefined);
  } catch {
    // Without a watch the list catches up on the next change made in the app.
  }
  handle(CHANNEL.installPlugin, (_, source: string) => {
    try {
      const plugin = installPlugin(dataDir, source);
      changed();
      return { ok: true, plugin };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  });
  const failed = (e: unknown) => ({ ok: false as const, reason: e instanceof Error ? e.message : String(e) });
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  handle(CHANNEL.installPluginFromGit, async (_, url: unknown, ref: unknown) => {
    try {
      const plugin = await installFromGit(dataDir, text(url) ?? "", text(ref));
      changed();
      return { ok: true, plugin };
    } catch (e) {
      return failed(e);
    }
  });
  handle(CHANNEL.updatePluginFromGit, async (_, id: string) => {
    try {
      const updated = await updateFromGit(dataDir, id);
      if (updated) changed();
      return { ok: true, updated };
    } catch (e) {
      return failed(e);
    }
  });
  handle(CHANNEL.publishPluginToGit, async (_, id: string, url: unknown, ref: unknown) => {
    try {
      const commit = await publishToGit(dataDir, id, text(url) ?? "", text(ref));
      changed();
      return { ok: true, commit };
    } catch (e) {
      return failed(e);
    }
  });
  handle(CHANNEL.setPluginFollow, (_, id: string, on: boolean) => {
    setFollow(dataDir, id, on === true);
    changed();
  });
  handle(CHANNEL.checkoutPluginRepo, async (_, id: string, parent: unknown) => {
    try {
      const where = text(parent);
      if (!where || !existsSync(where)) throw new Error("there is no folder to clone it into");
      return { ok: true, path: await checkoutRepo(dataDir, id, where) };
    } catch (e) {
      return failed(e);
    }
  });
  // Plugins that follow their repo take its new commits: at start, then every few minutes.
  const follow = () => void followAll(dataDir).then((ids) => ids.length > 0 && changed(), () => undefined);
  setTimeout(follow, FOLLOW_FIRST_MS);
  setInterval(follow, FOLLOW_EVERY_MS);
  handle(CHANNEL.removePlugin, (_, id: string) => {
    removePlugin(dataDir, id);
    changed();
  });
  handle(CHANNEL.setPluginEnabled, (_, id: string, on: boolean) => {
    setPluginEnabled(dataDir, id, on);
    changed();
  });
  handle(CHANNEL.stagePluginDocument, (_, id: unknown, html: unknown) => stagePluginDocument(id, html));
  handle(CHANNEL.stageChartDocument, (_, html: unknown) => stageChartDocument(html));
  handle(CHANNEL.stageCanvasDocument, (_, html: unknown) => stageCanvasDocument(html));
  handle(CHANNEL.pluginHost, async (_, id: string, call: PluginHostCall) => {
    const plugin = findPlugin(dataDir, id);
    if (!plugin?.enabled) return { ok: false, reason: "the plugin is not installed or is off" };
    try {
      return { ok: true, value: await hostCall(dataDir, plugin, call) };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : String(e) };
    }
  });

  const inbox = join(dataDir, "plugin-inbox");
  const handed = new Set<string>();
  const answer = (requestId: string, result: PluginToolResult) => {
    handed.delete(requestId);
    const request = join(inbox, `${requestId}.request.json`);
    // Taken back by the MCP server after its wait: nobody is listening for the answer.
    if (!existsSync(request)) return;
    const file = join(inbox, `${requestId}.result.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(result));
    renameSync(`${file}.tmp`, file);
    rmSync(request, { force: true });
  };
  handle(CHANNEL.answerPluginTool, (_, requestId: string, result: PluginToolResult) => {
    if (/^[A-Za-z0-9-]+$/.test(requestId)) answer(requestId, result);
  });

  // An agent's plugin_install: a plugin it wrote goes in, asking the operator when it is new or reaches further.
  const installing = new Set<string>();
  const answerInstall = (requestId: string, result: PluginToolResult) => {
    installing.delete(requestId);
    const request = join(inbox, `${requestId}.install.json`);
    if (!existsSync(request)) return;
    const file = join(inbox, `${requestId}.result.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(result));
    renameSync(`${file}.tmp`, file);
    rmSync(request, { force: true });
  };
  const takeInstall = async (requestId: string) => {
    const t = l10n.plugins.installed;
    try {
      const asked = JSON.parse(readFileSync(join(inbox, `${requestId}.install.json`), "utf8")) as {
        path?: unknown;
        why?: unknown;
        inModSpace?: unknown;
        modSpaceRoot?: unknown;
      };
      const path = typeof asked.path === "string" && isAbsolute(asked.path) ? asked.path : null;
      if (!path) throw new Error("the request names no plugin folder");
      const raw: unknown = JSON.parse(readFileSync(join(path, MANIFEST_FILE), "utf8"));
      const problem = manifestProblem(raw);
      if (problem) throw new Error(problem);
      const manifest = raw as PluginManifest;
      // Mods are built in the Mod Space; one from elsewhere still goes in, and says so. The plugins CommandSlate ships are built in its own repo.
      const inModSpace = asked.inModSpace === true;
      const modSpaceRoot = typeof asked.modSpaceRoot === "string" && asked.modSpaceRoot ? asked.modSpaceRoot : null;
      const outside = !inModSpace && !bundledPluginIds(bundledDir).has(manifest.id) ? t.agentInstallOutsideModSpace(modSpaceRoot) : null;
      const was = findPlugin(dataDir, manifest.id);
      if (!was || reachesFurther(was.manifest, manifest)) {
        const c = manifest.contributes ?? {};
        // A gate can stop a push or merge, or speak ahead of the operator to the agent: named on its own line.
        const gates = (c.hooks ?? []).filter((h) => PLUGIN_GATE_HOOKS.includes(h));
        const told = (c.hooks ?? []).filter((h) => !PLUGIN_GATE_HOOKS.includes(h));
        const adds = [
          c.pages?.length ? t.agentInstallAddsPages(c.pages.length) : null,
          c.agentTools?.length ? t.agentInstallAddsTools(c.agentTools.map((x) => x.name).join(", ")) : null,
          gates.length ? t.agentInstallAddsGates(gates.join(", ")) : null,
          told.length ? t.agentInstallAddsHooks(told.join(", ")) : null,
        ].filter((x): x is string => x !== null);
        const options = {
          type: "question" as const,
          message: was ? t.agentInstallMore(manifest.name) : t.agentInstallNew(manifest.name),
          detail: [t.agentInstallDetail(typeof asked.why === "string" ? asked.why : "", manifest.version, reach(manifest), adds), outside]
            .filter(Boolean)
            .join("\n\n"),
          buttons: [t.agentInstallAccept, t.agentInstallDecline],
          defaultId: 0,
          cancelId: 1,
        };
        const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
        const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
        if (response !== 0) return answerInstall(requestId, { text: t.agentInstallDeclined(manifest.name), isError: true });
      }
      const plugin = installPlugin(dataDir, path);
      setPluginEnabled(dataDir, plugin.manifest.id, true);
      // From the Mod Space it follows its folder: the next commit there installs on its own.
      const follows = inModSpace ? await followFolder(dataDir, plugin.manifest.id, path).then(() => true, () => false) : false;
      changed();
      const said = [t.agentInstalled(plugin.manifest.name, plugin.manifest.version), follows ? t.agentInstalledFollows(path) : outside];
      answerInstall(requestId, { text: said.filter(Boolean).join(" ") });
    } catch (e) {
      answerInstall(requestId, { text: t.agentInstallFailed(e instanceof Error ? e.message : String(e)), isError: true });
    }
  };
  handle(CHANNEL.readPickedImage, (_, path: unknown) => readPickedImage(path));
  handle(CHANNEL.workspaceRepos, (_, root: unknown, folders: unknown) =>
    workspaceRepos(typeof root === "string" && root ? root : null, Array.isArray(folders) ? folders.filter((f): f is string => typeof f === "string") : []),
  );
  mkdirSync(inbox, { recursive: true });
  setInterval(() => {
    let names: string[];
    try {
      names = readdirSync(inbox);
    } catch {
      return;
    }
    for (const name of names) {
      const install = /^([A-Za-z0-9-]+)\.install\.json$/.exec(name);
      if (install && !installing.has(install[1]!)) {
        installing.add(install[1]!);
        void takeInstall(install[1]!);
        continue;
      }
      const m = /^([A-Za-z0-9-]+)\.request\.json$/.exec(name);
      if (!m || handed.has(m[1]!)) continue;
      const requestId = m[1]!;
      let call: PluginToolCall;
      try {
        call = { ...(JSON.parse(readFileSync(join(inbox, name), "utf8")) as Omit<PluginToolCall, "requestId">), requestId };
      } catch {
        continue;
      }
      handed.add(requestId);
      const plugin = findPlugin(dataDir, call.plugin);
      if (!plugin?.enabled) answer(requestId, { text: `The ${call.plugin} plugin is not installed or is turned off in Settings > Plugins.`, isError: true });
      else if (!toWorkspace({ type: "pluginToolCall", call })) answer(requestId, { text: "CommandSlate's window is not open, so the plugin cannot answer.", isError: true });
    }
  }, POLL_MS).unref();
}
