import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { syncBundledPlugin, verifyVendoredPlugin } from "../../../../tool/sync_bundled_plugins.mjs";
import { MANIFEST_FORMAT } from "../../shared/plugins.ts";
import {
  bundledPluginIds,
  bundledPluginsDir,
  compareSemver,
  removedBundledPlugins,
  restoreBundledPlugins,
  seedBundledPlugins,
} from "./seed.ts";
import { findPlugin, installPlugin, listPlugins, pluginDataDir, removePlugin, seededPlugins, setPluginEnabled, setPluginSource } from "./store.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../../..");

function makeTemp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writePlugin(root: string, id: string, version: string, extra: { scriptBody?: string; omitScript?: boolean; badJson?: boolean; badManifest?: boolean; enabledByDefault?: boolean } = {}): string {
  const dir = join(root, id);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  if (extra.badJson) {
    writeFileSync(join(dir, "plugin.json"), "{ not valid json");
    return dir;
  }
  const manifest = extra.badManifest
    ? { format: "wrong/1", id, name: id, version }
    : {
        format: MANIFEST_FORMAT,
        id,
        name: id[0]!.toUpperCase() + id.slice(1),
        version,
        main: "scripts/main.js",
        ...(extra.enabledByDefault === undefined ? {} : { enabledByDefault: extra.enabledByDefault }),
      };
  writeFileSync(join(dir, "plugin.json"), JSON.stringify(manifest, null, 2));
  if (!extra.omitScript) {
    writeFileSync(join(dir, "scripts", "main.js"), extra.scriptBody ?? `// ${id} ${version}\n`);
  }
  return dir;
}

test("compareSemver orders versions including prereleases", () => {
  assert.equal(compareSemver("1.3.1", "1.3.0"), 1);
  assert.equal(compareSemver("1.10.0", "1.2.0"), 1);
  assert.equal(compareSemver("2.0.0", "1.9.9"), 1);
  assert.equal(compareSemver("1.3.0", "1.3.0"), 0);
  assert.equal(compareSemver("1.3.0", "1.3.1"), -1);
  assert.equal(compareSemver("1.3.0", "1.3.0-beta.1"), 1);
  assert.equal(compareSemver("1.3.0-beta.2", "1.3.0-beta.1"), 1);
  assert.equal(compareSemver("v1.4.0", "1.3.9"), 1);
  assert.equal(compareSemver("not-a-version", "1.0.0"), 0);
});

test("bundledPluginsDir resolves both packaged resources and checkout paths", () => {
  const tmp = makeTemp("cs-bundled-dir-");
  try {
    const res = join(tmp, "res");
    mkdirSync(join(res, "bundled-plugins"), { recursive: true });
    assert.equal(bundledPluginsDir({ isPackaged: true, resourcesPath: res }), join(res, "bundled-plugins"));
    assert.equal(bundledPluginsDir({ isPackaged: true, resourcesPath: join(tmp, "missing") }), null);

    const found = bundledPluginsDir({ isPackaged: false, appPath: join(REPO_ROOT, "client", "dist") });
    assert.equal(found, join(REPO_ROOT, "client", "bundled-plugins"));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("fresh profile seeds bundled plugins enabled by default and marks them bundled", () => {
  const tmp = makeTemp("cs-seed-fresh-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "issues", "1.3.1");

    const installed = seedBundledPlugins(dataDir, bundledDir);
    assert.deepEqual(installed, ["issues"]);

    const listed = listPlugins(dataDir, bundledPluginIds(bundledDir));
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.manifest.id, "issues");
    assert.equal(listed[0]!.manifest.version, "1.3.1");
    assert.equal(listed[0]!.enabled, true);
    assert.equal(listed[0]!.bundled, true);
    assert.deepEqual(seededPlugins(dataDir), { issues: "1.3.1" });
    assert.deepEqual(removedBundledPlugins(dataDir, bundledDir), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("fresh profile seeds a plugin with enabledByDefault false installed but switched off", () => {
  const tmp = makeTemp("cs-seed-off-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "issues", "1.3.1", { enabledByDefault: false });
    writePlugin(bundledDir, "other", "1.0.0");

    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir).sort(), ["issues", "other"]);
    assert.equal(findPlugin(dataDir, "issues")!.enabled, false);
    assert.equal(findPlugin(dataDir, "other")!.enabled, true);
    assert.equal(seededPlugins(dataDir).issues, "1.3.1");

    // The operator can switch it on, and a restart keeps that.
    setPluginEnabled(dataDir, "issues", true);
    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir), []);
    assert.equal(findPlugin(dataDir, "issues")!.enabled, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a profile that already seeded the plugin keeps its switch, and an upgrade does not turn it off", () => {
  const tmp = makeTemp("cs-seed-existing-switch-");
  try {
    const dataDir = join(tmp, "data");
    const before = join(tmp, "before");
    const after = join(tmp, "after");
    // An older release seeded it with no opinion, so it is on.
    writePlugin(before, "issues", "1.5.0");
    assert.deepEqual(seedBundledPlugins(dataDir, before), ["issues"]);
    assert.equal(findPlugin(dataDir, "issues")!.enabled, true);

    // The new release ships it enabledByDefault false: an existing profile stays on after the upgrade.
    writePlugin(after, "issues", "1.6.0", { enabledByDefault: false });
    assert.deepEqual(seedBundledPlugins(dataDir, after), ["issues"]);
    assert.equal(findPlugin(dataDir, "issues")!.manifest.version, "1.6.0");
    assert.equal(findPlugin(dataDir, "issues")!.enabled, true);

    // Same for a profile where the operator had switched it off and another where it is already recorded.
    const dataDir2 = join(tmp, "data2");
    assert.deepEqual(seedBundledPlugins(dataDir2, before), ["issues"]);
    setPluginEnabled(dataDir2, "issues", false);
    assert.deepEqual(seedBundledPlugins(dataDir2, after), ["issues"]);
    assert.equal(findPlugin(dataDir2, "issues")!.enabled, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("restoring a removed plugin brings it back on, whatever enabledByDefault says", () => {
  const tmp = makeTemp("cs-seed-restore-off-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "issues", "1.3.1", { enabledByDefault: false });
    seedBundledPlugins(dataDir, bundledDir);
    setPluginEnabled(dataDir, "issues", true);
    removePlugin(dataDir, "issues");

    assert.deepEqual(restoreBundledPlugins(dataDir, bundledDir), ["issues"]);
    assert.equal(findPlugin(dataDir, "issues")!.enabled, true);
    assert.equal(seededPlugins(dataDir).issues, "1.3.1");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("a failed first seed leaves nothing installed, so the retry still switches it off", () => {
  const tmp = makeTemp("cs-seed-fail-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "issues", "1.3.1", { enabledByDefault: false });
    // A directory where the state file's temp copy goes makes every state write fail.
    mkdirSync(join(dataDir, "plugins", "state.json.tmp"), { recursive: true });

    const logs: string[] = [];
    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir, { log: (m) => logs.push(m) }), []);
    assert.equal(logs.length, 1);
    assert.equal(findPlugin(dataDir, "issues"), undefined);
    assert.deepEqual(seededPlugins(dataDir), {});

    rmSync(join(dataDir, "plugins", "state.json.tmp"), { recursive: true });
    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir), ["issues"]);
    assert.equal(findPlugin(dataDir, "issues")!.enabled, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("the shipped Issues plugin seeds switched off", () => {
  const tmp = makeTemp("cs-seed-shipped-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(REPO_ROOT, "client", "bundled-plugins");
    assert.ok(seedBundledPlugins(dataDir, bundledDir).includes("issues"));
    assert.equal(findPlugin(dataDir, "issues")!.enabled, false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("existing install (zip or git) is not overwritten on first seed and keeps its data", () => {
  const tmp = makeTemp("cs-seed-existing-");
  try {
    const dataDir = join(tmp, "data");
    const manualDir = join(tmp, "manual");
    const bundledDir = join(tmp, "bundled");
    const manualPlugin = writePlugin(manualDir, "issues", "1.2.0", { scriptBody: "// user zip copy\n" });
    writePlugin(bundledDir, "issues", "1.3.1", { scriptBody: "// bundled copy\n" });

    installPlugin(dataDir, manualPlugin);
    mkdirSync(pluginDataDir(dataDir, "issues"), { recursive: true });
    writeFileSync(join(pluginDataDir(dataDir, "issues"), "storage.json"), JSON.stringify({ keep: true }));

    const changed = seedBundledPlugins(dataDir, bundledDir);
    assert.deepEqual(changed, []);

    const plugin = findPlugin(dataDir, "issues")!;
    assert.equal(plugin.manifest.version, "1.2.0");
    assert.equal(readFileSync(join(plugin.dir, "scripts", "main.js"), "utf8"), "// user zip copy\n");
    assert.equal(JSON.parse(readFileSync(join(pluginDataDir(dataDir, "issues"), "storage.json"), "utf8")).keep, true);
    assert.equal(seededPlugins(dataDir).issues, "1.2.0");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("removed bundled plugin stays removed across restarts and restore brings it back", () => {
  const tmp = makeTemp("cs-seed-remove-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "issues", "1.3.1");

    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir), ["issues"]);
    removePlugin(dataDir, "issues");
    assert.equal(findPlugin(dataDir, "issues"), undefined);
    // seeded entry is kept after removal
    assert.equal(seededPlugins(dataDir).issues, "1.3.1");

    // Next start does not put it back
    assert.deepEqual(seedBundledPlugins(dataDir, bundledDir), []);
    assert.equal(findPlugin(dataDir, "issues"), undefined);
    assert.deepEqual(removedBundledPlugins(dataDir, bundledDir), [{ id: "issues", name: "Issues" }]);

    // Restore included plugins clears seeded entry and reinstalls it
    assert.deepEqual(restoreBundledPlugins(dataDir, bundledDir), ["issues"]);
    assert.equal(findPlugin(dataDir, "issues")?.enabled, true);
    assert.deepEqual(removedBundledPlugins(dataDir, bundledDir), []);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("newer bundled version upgrades a seeded install while keeping it turned off and keeping data", () => {
  const tmp = makeTemp("cs-seed-upgrade-");
  try {
    const dataDir = join(tmp, "data");
    const bundledV1 = join(tmp, "bundled-v1");
    const bundledV2 = join(tmp, "bundled-v2");
    writePlugin(bundledV1, "issues", "1.3.0", { scriptBody: "// v1\n" });
    writePlugin(bundledV2, "issues", "1.4.0", { scriptBody: "// v2\n" });

    assert.deepEqual(seedBundledPlugins(dataDir, bundledV1), ["issues"]);
    setPluginEnabled(dataDir, "issues", false);
    mkdirSync(pluginDataDir(dataDir, "issues"), { recursive: true });
    writeFileSync(join(pluginDataDir(dataDir, "issues"), "storage.json"), JSON.stringify({ saved: 42 }));

    // Same version does nothing
    assert.deepEqual(seedBundledPlugins(dataDir, bundledV1), []);

    // Newer version upgrades, stays off, keeps data
    assert.deepEqual(seedBundledPlugins(dataDir, bundledV2), ["issues"]);
    const after = findPlugin(dataDir, "issues")!;
    assert.equal(after.manifest.version, "1.4.0");
    assert.equal(after.enabled, false);
    assert.equal(readFileSync(join(after.dir, "scripts", "main.js"), "utf8"), "// v2\n");
    assert.equal(JSON.parse(readFileSync(join(pluginDataDir(dataDir, "issues"), "storage.json"), "utf8")).saved, 42);
    assert.equal(seededPlugins(dataDir).issues, "1.4.0");

    // Older bundle does not downgrade
    assert.deepEqual(seedBundledPlugins(dataDir, bundledV1), []);
    assert.equal(findPlugin(dataDir, "issues")!.manifest.version, "1.4.0");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("git-installed plugin is never overwritten by a newer bundled version", () => {
  const tmp = makeTemp("cs-seed-git-");
  try {
    const dataDir = join(tmp, "data");
    const bundledV1 = join(tmp, "bundled-v1");
    const bundledV2 = join(tmp, "bundled-v2");
    writePlugin(bundledV1, "issues", "1.3.0", { scriptBody: "// git copy\n" });
    writePlugin(bundledV2, "issues", "2.0.0", { scriptBody: "// bundled v2\n" });

    assert.deepEqual(seedBundledPlugins(dataDir, bundledV1), ["issues"]);
    setPluginSource(dataDir, "issues", { git: "git@gitlab.com:commandslate/issues-mod.git", ref: "main", commit: "abcdef0", follow: true });

    assert.deepEqual(seedBundledPlugins(dataDir, bundledV2), []);
    const after = findPlugin(dataDir, "issues")!;
    assert.equal(after.manifest.version, "1.3.0");
    assert.equal(after.source?.follow, true);
    assert.equal(readFileSync(join(after.dir, "scripts", "main.js"), "utf8"), "// git copy\n");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("corrupt bundled plugins are skipped and logged once while healthy siblings still seed", () => {
  const tmp = makeTemp("cs-seed-corrupt-");
  try {
    const dataDir = join(tmp, "data");
    const bundledDir = join(tmp, "bundled");
    writePlugin(bundledDir, "bad-json", "1.0.0", { badJson: true });
    writePlugin(bundledDir, "bad-manifest", "1.0.0", { badManifest: true });
    writePlugin(bundledDir, "missing-script", "1.0.0", { omitScript: true });
    writePlugin(bundledDir, "healthy", "1.0.0");

    const logs: string[] = [];
    const first = seedBundledPlugins(dataDir, bundledDir, { log: (m) => logs.push(m) });
    assert.deepEqual(first, ["healthy"]);
    assert.equal(logs.length, 3);

    // Calling again does not spam the log for the same broken folders
    const second = seedBundledPlugins(dataDir, bundledDir, { log: (m) => logs.push(m) });
    assert.deepEqual(second, []);
    assert.equal(logs.length, 3);
    assert.equal(findPlugin(dataDir, "healthy")?.enabled, true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("bundled-plugins/issues is its own source, not a vendored copy", () => {
  const issuesDir = join(REPO_ROOT, "client", "bundled-plugins", "issues");
  assert.equal(existsSync(join(issuesDir, "plugin.json")), true);
  assert.equal(existsSync(join(issuesDir, ".vendored.json")), false);
});

test("sync_bundled_plugins copies files, skips junk, writes .vendored.json, and detects hand edits", () => {
  const tmp = makeTemp("cs-sync-test-");
  try {
    const src = join(tmp, "src-plugin");
    const destRoot = join(tmp, "dest");
    writePlugin(src, "demo", "1.2.3", { scriptBody: "cs.log('ok');\n" });
    const pluginSrc = join(src, "demo");
    writeFileSync(join(pluginSrc, ".DS_Store"), "junk");
    mkdirSync(join(pluginSrc, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(pluginSrc, "node_modules", "pkg", "index.js"), "module.exports = 1;");
    execFileSync("git", ["init", "-q"], { cwd: pluginSrc });
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "add", "plugin.json", "scripts/main.js"], { cwd: pluginSrc });
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "init"], { cwd: pluginSrc });
    const expectedCommit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: pluginSrc, encoding: "utf8" }).trim();

    const { id, targetDir, vendored } = syncBundledPlugin({ source: pluginSrc, destRoot });
    assert.equal(id, "demo");
    assert.equal(vendored.version, "1.2.3");
    assert.equal(vendored.commit, expectedCommit);
    assert.deepEqual(Object.keys(vendored.files).sort(), ["plugin.json", "scripts/main.js"]);
    assert.equal(existsSync(join(targetDir, ".git")), false);
    assert.equal(existsSync(join(targetDir, ".DS_Store")), false);
    assert.equal(existsSync(join(targetDir, "node_modules")), false);
    assert.deepEqual(verifyVendoredPlugin(targetDir), []);

    // Hand edit fails verification
    writeFileSync(join(targetDir, "scripts", "main.js"), "cs.log('hand edited');\n");
    assert.deepEqual(verifyVendoredPlugin(targetDir), ["hash mismatch: scripts/main.js"]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
