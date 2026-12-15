// Seeds bundled plugins (shipped in `client/bundled-plugins/` in a checkout
// and `<resourcesPath>/bundled-plugins/` in a packaged app) into `<data>/plugins/`
// on startup. Tracks seeded plugins in `state.json`'s `seeded` map so:
//   - a fresh profile gets bundled plugins installed and enabled, unless its manifest
//     says `"enabledByDefault": false` (then it is installed switched off, once);
//   - an existing install (zip or git) is never overwritten on first seed;
//   - a plugin the operator removed stays removed across restarts;
//   - an app update with a newer bundled version upgrades a non-git install
//     while keeping its stored data and on/off switch;
//   - a corrupt bundled copy is logged once and skipped without breaking start.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import { mainScripts, MANIFEST_FILE, manifestProblem, type PluginManifest } from "../../shared/plugins.ts";
import { findPlugin, installPlugin, seededPlugins, setPluginEnabled, setPluginSeeded } from "./store.ts";

export type BundledPlugin = {
  id: string;
  name: string;
  version: string;
  dir: string;
  /** False when the manifest asks to be seeded switched off. */
  enabledByDefault: boolean;
};

type Semver = {
  major: number;
  minor: number;
  patch: number;
  pre: (number | string)[];
};

function parseSemver(raw: string): Semver | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!m) return null;
  const pre = m[4] ? m[4].split(".").map((part) => (/^\d+$/.test(part) ? Number(part) : part)) : [];
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre };
}

/** Compares two semver strings: 1 if a > b, -1 if a < b, 0 if equal or unparseable. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const [x, y] of [
    [pa.major, pb.major],
    [pa.minor, pb.minor],
    [pa.patch, pb.patch],
  ] as const) {
    if (x !== y) return x > y ? 1 : -1;
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  const len = Math.max(pa.pre.length, pb.pre.length);
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x > y ? 1 : -1;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return x > y ? 1 : -1;
  }
  return 0;
}

/** Where bundled plugins live: `<resourcesPath>/bundled-plugins` when packaged, or `client/bundled-plugins` in a checkout. */
export function bundledPluginsDir(env: { isPackaged: boolean; resourcesPath?: string; appPath?: string; cwd?: string }): string | null {
  if (env.isPackaged) {
    if (!env.resourcesPath) return null;
    const dir = join(env.resourcesPath, "bundled-plugins");
    return existsSync(dir) ? dir : null;
  }
  const starts = [env.appPath, env.cwd ?? process.cwd()].filter((s): s is string => typeof s === "string" && s.length > 0);
  for (const start of starts) {
    let dir = start;
    for (let i = 0; i < 6; i++) {
      for (const candidate of [join(dir, "bundled-plugins"), join(dir, "client", "bundled-plugins")]) {
        if (existsSync(candidate)) return candidate;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

const loggedProblems = new Set<string>();

function readBundledPlugin(dir: string): { ok: true; plugin: BundledPlugin } | { ok: false; reason: string } {
  const manifestPath = join(dir, MANIFEST_FILE);
  if (!existsSync(manifestPath)) return { ok: false, reason: `missing ${MANIFEST_FILE}` };
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: false, reason: `${MANIFEST_FILE} is not valid JSON` };
  }
  const problem = manifestProblem(raw);
  if (problem) return { ok: false, reason: problem };
  const manifest = raw as PluginManifest;
  for (const script of mainScripts(manifest, (path) => existsSync(join(dir, path)))) {
    if (!existsSync(join(dir, script))) return { ok: false, reason: `${script} is named in main but missing` };
  }
  return { ok: true, plugin: { id: manifest.id, name: manifest.name, version: manifest.version, dir, enabledByDefault: manifest.enabledByDefault !== false } };
}

/** Valid bundled plugins in [bundledDir]; invalid ones are skipped and logged once when [log] is given. */
export function listBundledPlugins(bundledDir: string | null, log?: (message: string) => void): BundledPlugin[] {
  if (!bundledDir || !existsSync(bundledDir)) return [];
  let entries: string[];
  try {
    entries = readdirSync(bundledDir).sort();
  } catch {
    return [];
  }
  const out: BundledPlugin[] = [];
  for (const name of entries) {
    if (name.startsWith(".")) continue;
    const dir = join(bundledDir, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const read = readBundledPlugin(dir);
    if (!read.ok) {
      if (log) {
        const key = `${dir}:${read.reason}`;
        if (!loggedProblems.has(key)) {
          loggedProblems.add(key);
          log(`[plugins] skipping bundled plugin "${name}": ${read.reason}`);
        }
      }
      continue;
    }
    out.push(read.plugin);
  }
  return out;
}

export function bundledPluginIds(bundledDir: string | null): Set<string> {
  return new Set(listBundledPlugins(bundledDir).map((p) => p.id));
}

/** Bundled plugins that are not currently installed on this profile. */
export function removedBundledPlugins(dataDir: string, bundledDir: string | null): { id: string; name: string }[] {
  return listBundledPlugins(bundledDir)
    .filter((p) => !findPlugin(dataDir, p.id))
    .map(({ id, name }) => ({ id, name }));
}

/**
 * Seeds or upgrades bundled plugins into [dataDir]. Returns the ids that were
 * installed or upgraded so the caller can notify open windows.
 */
export function seedBundledPlugins(dataDir: string, bundledDir: string | null, options: { log?: (message: string) => void; restoring?: boolean } = {}): string[] {
  const log = options.log ?? ((msg: string) => console.warn(msg));
  const bundled = listBundledPlugins(bundledDir, log);
  if (bundled.length === 0) return [];
  const seeded = seededPlugins(dataDir);
  const changed: string[] = [];

  for (const plugin of bundled) {
    const wasSeeded = plugin.id in seeded;
    const installed = findPlugin(dataDir, plugin.id);

    if (!wasSeeded) {
      if (installed) {
        // Already installed (zip or git) before bundling: keep it untouched and record it.
        setPluginSeeded(dataDir, plugin.id, installed.manifest.version);
        continue;
      }
      try {
        // Only a first seed picks the switch (never a restore, never an upgrade). It goes
        // down before the install so a failure leaves nothing installed and the next start
        // seeds again, rather than an installed, unrecorded plugin that stays on.
        if (!plugin.enabledByDefault && !options.restoring) setPluginEnabled(dataDir, plugin.id, false);
        installPlugin(dataDir, plugin.dir);
        setPluginSeeded(dataDir, plugin.id, plugin.version);
        changed.push(plugin.id);
      } catch (e) {
        log(`[plugins] failed to seed bundled plugin "${plugin.id}": ${e instanceof Error ? e.message : String(e)}`);
      }
      continue;
    }

    // Previously seeded and removed by the operator: stay removed.
    if (!installed) continue;

    // Git-installed copy: never overwrite with a bundled version.
    if (installed.source) continue;

    // Upgrade only when the bundled version is strictly newer than what is installed.
    if (compareSemver(plugin.version, installed.manifest.version) > 0) {
      try {
        installPlugin(dataDir, plugin.dir);
        setPluginSeeded(dataDir, plugin.id, plugin.version);
        changed.push(plugin.id);
      } catch (e) {
        log(`[plugins] failed to upgrade bundled plugin "${plugin.id}": ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  return changed;
}

/** Clears the seeded record for any removed bundled plugin and seeds it again; returns restored ids. */
export function restoreBundledPlugins(dataDir: string, bundledDir: string | null, options: { log?: (message: string) => void } = {}): string[] {
  const missing = removedBundledPlugins(dataDir, bundledDir);
  for (const { id } of missing) setPluginSeeded(dataDir, id, null);
  // The operator asked for these back, so they come back on whatever enabledByDefault says.
  return seedBundledPlugins(dataDir, bundledDir, { ...options, restoring: true });
}
