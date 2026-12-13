import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { originUrl, withoutCredentials, workspaceRepos } from "./repos.ts";

/** A checkout at [dir] whose origin is [url] on [branch], its default [main]. */
function repo(dir: string, url: string, branch = "main") {
  mkdirSync(join(dir, ".git", "refs", "remotes", "origin"), { recursive: true });
  writeFileSync(join(dir, ".git", "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`);
  writeFileSync(join(dir, ".git", "HEAD"), `ref: refs/heads/${branch}\n`);
  writeFileSync(join(dir, ".git", "refs", "remotes", "origin", "HEAD"), "ref: refs/remotes/origin/main\n");
}

test("a remote's credentials are never handed on", () => {
  assert.equal(withoutCredentials("https://x-access-token:secret@github.com/acme/api.git"), "https://github.com/acme/api.git");
  assert.equal(withoutCredentials("git@github.com:acme/api.git"), "git@github.com:acme/api.git");
  assert.equal(originUrl('[remote "upstream"]\n\turl = a\n[remote "origin"]\n\turl = https://u:p@host/r.git\n'), "https://host/r.git");
  assert.equal(originUrl("[core]\n"), null);
});

test("added folders come first, then the repos found under the root that are not added", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-repos-"));
  try {
    repo(join(root, "api"), "git@github.com:acme/api.git", "feature/x");
    repo(join(root, "group", "web"), "https://github.com/acme/web.git");
    repo(join(root, "node_modules", "dep"), "https://example.com/dep.git");
    mkdirSync(join(root, "notes"));
    const repos = workspaceRepos(root, [join(root, "api")]);
    assert.deepEqual(
      repos.map((r) => [r.name, r.added, r.remote, r.defaultBranch, r.branch]),
      [
        ["api", true, "git@github.com:acme/api.git", "main", "feature/x"],
        ["web", false, "https://github.com/acme/web.git", "main", "main"],
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a worktree's .git file leads to its repo's config", () => {
  const root = mkdtempSync(join(tmpdir(), "cs-repos-wt-"));
  try {
    repo(join(root, "main"), "https://github.com/acme/app.git");
    const gitdir = join(root, "main", ".git", "worktrees", "wt");
    mkdirSync(gitdir, { recursive: true });
    writeFileSync(join(gitdir, "commondir"), "../..\n");
    writeFileSync(join(gitdir, "HEAD"), "ref: refs/heads/topic\n");
    mkdirSync(join(root, "wt"));
    writeFileSync(join(root, "wt", ".git"), `gitdir: ${gitdir}\n`);
    const [wt] = workspaceRepos(null, [join(root, "wt")]);
    assert.deepEqual([wt?.git, wt?.remote, wt?.branch, wt?.defaultBranch], [true, "https://github.com/acme/app.git", "topic", "main"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
