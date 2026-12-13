// The installed plugins on disk: `<data>/plugins/<id>/` holds each one as it
// was unpacked, `<data>/plugins/state.json` the operator's off switches,
// and `<data>/plugin-data/<id>/` what each one keeps (storage and secrets),
// which a reinstall keeps and an uninstall deletes. The engine's MCP server
// reads the same folders for the agents' tools.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

import { insidePath, mainScripts, MANIFEST_FILE, manifestProblem, type InstalledPlugin, type PluginManifest, type PluginSource } from "../../shared/plugins.ts";
import { readZip, unwrapTopFolder, type ZipEntry } from "./zip.ts";

export const pluginsDir = (dataDir: string) => join(dataDir, "plugins");
export const pluginDataDir = (dataDir: string, id: string) => join(dataDir, "plugin-data", id);

type State = { disabled: string[]; installedAt: Record<string, string>; sources: Record<string, PluginSource>; seeded: Record<string, string> };

function readState(dataDir: string): State {
  try {
    const raw = JSON.parse(readFileSync(join(pluginsDir(dataDir), "state.json"), "utf8")) as Partial<State>;
    return {
      disabled: Array.isArray(raw.disabled) ? raw.disabled : [],
      installedAt: raw.installedAt ?? {},
      sources: raw.sources ?? {},
      seeded: raw.seeded && typeof raw.seeded === "object" ? raw.seeded : {},
    };
  } catch {
    return { disabled: [], installedAt: {}, sources: {}, seeded: {} };
  }
}

/** Bundled plugins already seeded on this profile, by id -> version. */
export const seededPlugins = (dataDir: string): Record<string, string> => ({ ...readState(dataDir).seeded });

/** Records plugin [id]'s seeded bundled version; null forgets it so the next seed installs it again. */
export function setPluginSeeded(dataDir: string, id: string, version: string | null): void {
  const state = readState(dataDir);
  if (version !== null) state.seeded[id] = version;
  else delete state.seeded[id];
  writeState(dataDir, state);
}

/** Where plugin [id] was installed from, when that was a git repo. */
export const pluginSource = (dataDir: string, id: string): PluginSource | undefined => readState(dataDir).sources[id];

/** Records plugin [id]'s git repo; null forgets it. */
export function setPluginSource(dataDir: string, id: string, source: PluginSource | null): void {
  const state = readState(dataDir);
  if (source) state.sources[id] = source;
  else delete state.sources[id];
  writeState(dataDir, state);
}

function writeState(dataDir: string, state: State): void {
  mkdirSync(pluginsDir(dataDir), { recursive: true });
  const file = join(pluginsDir(dataDir), "state.json");
  writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
  renameSync(`${file}.tmp`, file);
}

function readManifest(dir: string): PluginManifest | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), "utf8"));
    return manifestProblem(raw) === null ? (raw as PluginManifest) : null;
  } catch {
    return null;
  }
}

/** Every plugin installed, readable manifests only, by name. */
export function listPlugins(dataDir: string, bundledIds?: ReadonlySet<string>): InstalledPlugin[] {
  const root = pluginsDir(dataDir);
  if (!existsSync(root)) return [];
  const state = readState(dataDir);
  const out: InstalledPlugin[] = [];
  for (const name of readdirSync(root)) {
    const dir = join(root, name);
    if (!statSync(dir).isDirectory()) continue;
    const manifest = readManifest(dir);
    if (!manifest || manifest.id !== name) continue;
    const source = state.sources[name];
    const runs = mainScripts(manifest, (path) => existsSync(join(dir, path))).length > 0;
    const bundled = bundledIds?.has(name) === true;
    out.push({
      manifest,
      dir,
      enabled: !state.disabled.includes(name),
      runs,
      installedAt: state.installedAt[name] ?? "",
      ...(source ? { source } : {}),
      ...(bundled ? { bundled: true } : {}),
    });
  }
  return out.sort((a, b) => a.manifest.name.localeCompare(b.manifest.name));
}

export const findPlugin = (dataDir: string, id: string): InstalledPlugin | undefined => listPlugins(dataDir).find((p) => p.manifest.id === id);

/** Reads a plugin from a zip file or a folder; throws with the reason it is not one. */
function entriesOf(source: string): ZipEntry[] {
  if (statSync(source).isDirectory()) {
    const out: ZipEntry[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        if (name === ".DS_Store" || name === "node_modules" || name === ".git" || name === ".vendored.json") continue;
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else out.push({ name: relative(source, full).split(sep).join("/"), data: readFileSync(full) });
      }
    };
    walk(source);
    return out;
  }
  return unwrapTopFolder(readZip(readFileSync(source)));
}

/**
 * Installs the plugin in [source] (a `.zip` or a folder) over any older copy
 * of it; its stored data stays. A git repo it came from before is
 * forgotten: git.ts records it again after a git install. Throws with the
 * reason it could not.
 */
export function installPlugin(dataDir: string, source: string): InstalledPlugin {
  const entries = entriesOf(source);
  const manifestEntry = entries.find((e) => e.name === MANIFEST_FILE);
  if (!manifestEntry) throw new Error("there is no plugin.json at the top of it");
  let raw: unknown;
  try {
    raw = JSON.parse(manifestEntry.data.toString("utf8"));
  } catch {
    throw new Error("plugin.json is not valid JSON");
  }
  const problem = manifestProblem(raw);
  if (problem) throw new Error(problem);
  const manifest = raw as PluginManifest;
  for (const script of mainScripts(manifest, (path) => entries.some((e) => e.name === path)))
    if (!entries.some((e) => e.name === script)) throw new Error(`${script} is named in main but is not in the plugin`);

  const root = pluginsDir(dataDir);
  const target = join(root, manifest.id);
  const staging = join(root, `.installing-${manifest.id}`);
  rmSync(staging, { recursive: true, force: true });
  for (const entry of entries) {
    if (!insidePath(entry.name)) throw new Error(`${entry.name} is outside the plugin's folder`);
    const file = resolve(staging, entry.name);
    if (!file.startsWith(staging + sep)) throw new Error(`${entry.name} is outside the plugin's folder`);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, entry.data);
  }
  rmSync(target, { recursive: true, force: true });
  renameSync(staging, target);
  const state = readState(dataDir);
  state.installedAt[manifest.id] = new Date().toISOString();
  delete state.sources[manifest.id];
  writeState(dataDir, state);
  return findPlugin(dataDir, manifest.id)!;
}

/** Uninstalls a plugin and everything it kept. */
export function removePlugin(dataDir: string, id: string): void {
  if (!/^[a-z0-9-]+$/.test(id)) return;
  rmSync(join(pluginsDir(dataDir), id), { recursive: true, force: true });
  rmSync(pluginDataDir(dataDir, id), { recursive: true, force: true });
  const state = readState(dataDir);
  state.disabled = state.disabled.filter((d) => d !== id);
  delete state.installedAt[id];
  delete state.sources[id];
  writeState(dataDir, state);
}

export function setPluginEnabled(dataDir: string, id: string, on: boolean): void {
  const state = readState(dataDir);
  state.disabled = on ? state.disabled.filter((d) => d !== id) : [...new Set([...state.disabled, id])].sort();
  writeState(dataDir, state);
}

/** A file inside an installed plugin's folder, or null for any path that leaves it. */
export function pluginFile(plugin: InstalledPlugin, path: string): Buffer | null {
  if (!insidePath(path)) return null;
  const file = resolve(plugin.dir, path);
  if (!file.startsWith(resolve(plugin.dir) + sep)) return null;
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}
