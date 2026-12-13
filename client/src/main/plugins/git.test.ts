import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { MANIFEST_FORMAT } from "../../shared/plugins.ts";
import { followAll, followFolder, folderHead, installFromFolder, updateFromGit } from "./git.ts";
import { findPlugin, installPlugin, pluginSource } from "./store.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" })
    .toString()
    .trim();

/** A Mod Space mod: [folder] a git repo with the plugin at its top, at [version]. */
function writeMod(folder: string, version: string): void {
  mkdirSync(join(folder, "scripts"), { recursive: true });
  writeFileSync(join(folder, "plugin.json"), JSON.stringify({ format: MANIFEST_FORMAT, id: "approach", name: "Approach", version, main: "scripts/main.js" }));
  writeFileSync(join(folder, "scripts", "main.js"), `// approach ${version}\n`);
}

function setup() {
  const root = mkdtempSync(join(tmpdir(), "cs-plugin-folder-"));
  const data = join(root, "data");
  const mod = join(root, "Mod Space", "approach");
  mkdirSync(data, { recursive: true });
  mkdirSync(mod, { recursive: true });
  git(mod, "init", "--quiet");
  return { root, data, mod };
}

test("a mod installed from its Mod Space folder follows it: a commit there updates the installed copy", async () => {
  const { root, data, mod } = setup();
  try {
    writeMod(mod, "1.0.0");
    git(mod, "add", "--all");
    git(mod, "commit", "--quiet", "-m", "first");
    const plugin = await installFromFolder(data, mod);
    assert.equal(plugin.manifest.version, "1.0.0");
    assert.deepEqual(pluginSource(data, "approach"), { folder: mod, commit: git(mod, "rev-parse", "HEAD"), follow: true });
    assert.equal(await updateFromGit(data, "approach"), false, "nothing new is committed");

    // Uncommitted work is not installed.
    writeMod(mod, "1.1.0");
    assert.deepEqual(await followAll(data), []);
    assert.equal(findPlugin(data, "approach")?.manifest.version, "1.0.0");

    git(mod, "commit", "--quiet", "-am", "second");
    assert.deepEqual(await followAll(data), ["approach"]);
    const now = findPlugin(data, "approach")!;
    assert.equal(now.manifest.version, "1.1.0");
    assert.equal(readFileSync(join(now.dir, "scripts", "main.js"), "utf8"), "// approach 1.1.0\n");
    assert.equal(pluginSource(data, "approach")?.commit, git(mod, "rev-parse", "HEAD"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an agent's install from a Mod Space folder with nothing committed yet follows it from the first commit", async () => {
  const { root, data, mod } = setup();
  try {
    writeMod(mod, "0.1.0");
    assert.equal(await folderHead(mod), "");
    installPlugin(data, mod);
    await followFolder(data, "approach", mod);
    assert.deepEqual(pluginSource(data, "approach"), { folder: mod, commit: "", follow: true });
    assert.deepEqual(await followAll(data), [], "nothing to follow until something is committed");

    writeMod(mod, "0.2.0");
    git(mod, "add", "--all");
    git(mod, "commit", "--quiet", "-m", "first");
    assert.deepEqual(await followAll(data), ["approach"]);
    assert.equal(findPlugin(data, "approach")?.manifest.version, "0.2.0");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a plugin in a subfolder of a Mod Space repo installs from that subfolder", async () => {
  const { root, data, mod } = setup();
  try {
    const sub = join(mod, "plugin");
    writeMod(sub, "2.0.0");
    writeFileSync(join(mod, "README.md"), "outside the plugin\n");
    git(mod, "add", "--all");
    git(mod, "commit", "--quiet", "-m", "first");
    const plugin = await installFromFolder(data, sub);
    assert.equal(plugin.manifest.version, "2.0.0");
    assert.throws(() => readFileSync(join(plugin.dir, "README.md")));

    // A commit elsewhere in the repo leaves it be.
    writeFileSync(join(mod, "README.md"), "changed\n");
    git(mod, "commit", "--quiet", "-am", "readme");
    assert.equal(await updateFromGit(data, "approach"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
