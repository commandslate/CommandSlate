#!/usr/bin/env node
// Vendors an installed plugin into client/bundled-plugins/<id>/ and writes
// .vendored.json with SHA-256 hashes of every copied file. Never edit a
// vendored copy by hand; change the plugin's own repo and run this script.
// Issues is not vendored: client/bundled-plugins/issues is its source.
//
// Usage:
//   node tool/sync_bundled_plugins.mjs <path-or-git-url> [ref]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_DEST_ROOT = resolve(HERE, "..", "client", "bundled-plugins");
export const VENDORED_FILE = ".vendored.json";
const SKIP = new Set([".git", ".DS_Store", "node_modules", VENDORED_FILE, ".commandslate-worktree.json"]);

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** Walks [root] returning sorted relative POSIX paths of all non-skipped files. */
export function listPluginFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name)) continue;
      const full = join(dir, name);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (st.isFile()) out.push(relative(root, full).split(sep).join("/"));
    }
  };
  walk(root);
  return out.sort();
}

function tryGit(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

function isLocalDir(source) {
  try {
    return existsSync(source) && statSync(source).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Copies a plugin from a local directory or git URL into `<destRoot>/<id>/`
 * and writes `.vendored.json` with `{ source, commit, version, files }`.
 */
export function syncBundledPlugin({ source, ref, destRoot = DEFAULT_DEST_ROOT, sourceLabel } = {}) {
  if (!source || typeof source !== "string") throw new Error("source path or git URL is required");
  let tempDir = null;
  let srcDir;
  let commit = null;
  let recordedSource = sourceLabel ?? source;

  try {
    if (isLocalDir(source)) {
      const absSource = resolve(source);
      const origin = tryGit(absSource, ["remote", "get-url", "origin"]);
      if (!sourceLabel && origin) recordedSource = origin;
      if (ref) {
        tempDir = mkdtempSync(join(tmpdir(), "cs-sync-plugin-"));
        execFileSync("git", ["clone", "--no-checkout", absSource, tempDir], { stdio: ["ignore", "pipe", "pipe"] });
        execFileSync("git", ["checkout", ref], { cwd: tempDir, stdio: ["ignore", "pipe", "pipe"] });
        srcDir = tempDir;
        commit = tryGit(tempDir, ["rev-parse", "HEAD"]);
      } else {
        srcDir = absSource;
        commit = tryGit(absSource, ["rev-parse", "HEAD"]);
      }
    } else {
      tempDir = mkdtempSync(join(tmpdir(), "cs-sync-plugin-"));
      execFileSync("git", ["clone", source, tempDir], { stdio: ["ignore", "pipe", "pipe"] });
      if (ref) execFileSync("git", ["checkout", ref], { cwd: tempDir, stdio: ["ignore", "pipe", "pipe"] });
      srcDir = tempDir;
      commit = tryGit(tempDir, ["rev-parse", "HEAD"]);
    }

    const manifestPath = join(srcDir, "plugin.json");
    if (!existsSync(manifestPath)) throw new Error(`no plugin.json in ${source}`);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest?.id !== "string" || !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(manifest.id)) {
      throw new Error(`invalid plugin id in plugin.json: ${String(manifest?.id)}`);
    }
    if (typeof manifest?.version !== "string" || !manifest.version.trim()) {
      throw new Error("missing version in plugin.json");
    }

    const relFiles = listPluginFiles(srcDir);
    const targetDir = join(destRoot, manifest.id);
    rmSync(targetDir, { recursive: true, force: true });
    mkdirSync(targetDir, { recursive: true });

    const files = {};
    for (const rel of relFiles) {
      const data = readFileSync(join(srcDir, rel));
      const dest = join(targetDir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, data);
      files[rel] = sha256(data);
    }

    const vendored = {
      source: recordedSource,
      commit,
      version: manifest.version,
      files,
    };
    writeFileSync(join(targetDir, VENDORED_FILE), `${JSON.stringify(vendored, null, 2)}\n`);
    return { id: manifest.id, targetDir, vendored };
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

/** Verifies every file in [pluginDir] matches `.vendored.json` (no edits, no extras, no missing files). */
export function verifyVendoredPlugin(pluginDir) {
  const vendoredPath = join(pluginDir, VENDORED_FILE);
  if (!existsSync(vendoredPath)) return [`missing ${VENDORED_FILE}`];
  const vendored = JSON.parse(readFileSync(vendoredPath, "utf8"));
  const expected = vendored?.files && typeof vendored.files === "object" ? vendored.files : null;
  if (!expected) return [`${VENDORED_FILE} has no files map`];

  const problems = [];
  const actual = listPluginFiles(pluginDir);
  const actualSet = new Set(actual);
  const expectedKeys = Object.keys(expected).sort();

  for (const rel of expectedKeys) {
    if (!actualSet.has(rel)) {
      problems.push(`missing file: ${rel}`);
      continue;
    }
    const got = sha256(readFileSync(join(pluginDir, rel)));
    if (got !== expected[rel]) problems.push(`hash mismatch: ${rel}`);
  }
  for (const rel of actual) {
    if (!(rel in expected)) problems.push(`unexpected file: ${rel}`);
  }
  return problems;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [source, ref] = process.argv.slice(2);
  if (!source || source === "-h" || source === "--help") {
    console.error("Usage: node tool/sync_bundled_plugins.mjs <path-or-git-url> [ref]");
    process.exit(source ? 0 : 1);
  }
  const { id, targetDir, vendored } = syncBundledPlugin({ source, ref });
  const count = Object.keys(vendored.files).length;
  console.log(`synced ${id}@${vendored.version} (${vendored.commit?.slice(0, 7) ?? "no-git"}, ${count} files) -> ${targetDir}`);
}
