// The repos of a workspace, as plugins see them (`cs.repos.list`): its added
// folders, and the git repos found under its root and those folders that
// are not added (yet). Read from the files git keeps, with no git run: the
// origin's URL (without any credentials in it), its default branch, and the
// branch checked out.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";

import type { WorkspaceRepo } from "../../shared/plugins.ts";

const MAX_FOUND = 50;
const MAX_DEPTH = 2;
const SKIP = new Set(["node_modules", "target", "build", "dist", "Pods", "vendor"]);

const read = (path: string) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

/** The git dir of the checkout at [dir] (a worktree's `.git` file points at it), and the dir its config and remote refs live in. */
function gitDirs(dir: string): { git: string; common: string } | null {
  const dotGit = join(dir, ".git");
  let git: string;
  try {
    if (statSync(dotGit).isDirectory()) git = dotGit;
    else {
      const m = /^gitdir:\s*(.+)$/m.exec(read(dotGit) ?? "");
      if (!m) return null;
      git = isAbsolute(m[1]!.trim()) ? m[1]!.trim() : resolve(dir, m[1]!.trim());
    }
  } catch {
    return null;
  }
  const common = read(join(git, "commondir"))?.trim();
  return { git, common: common ? resolve(git, common) : git };
}

/** [url] without a user or token in it. */
export function withoutCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^@/]*@/i, "$1");
}

/** The origin's URL in the [config] text git keeps, if any. */
export function originUrl(config: string): string | null {
  let inOrigin = false;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("[")) inOrigin = /^\[remote\s+"origin"\]$/.test(line);
    else if (inOrigin) {
      const m = /^url\s*=\s*(.+)$/.exec(line);
      if (m) return withoutCredentials(m[1]!.trim());
    }
  }
  return null;
}

function repoAt(path: string, added: boolean): WorkspaceRepo {
  const dirs = gitDirs(path);
  const one: WorkspaceRepo = { path, name: basename(path), added, git: dirs !== null, remote: null, defaultBranch: null, branch: null };
  if (!dirs) return one;
  one.remote = originUrl(read(join(dirs.common, "config")) ?? "");
  one.defaultBranch = /^ref:\s*refs\/remotes\/origin\/(.+)$/m.exec(read(join(dirs.common, "refs", "remotes", "origin", "HEAD")) ?? "")?.[1]?.trim() ?? null;
  one.branch = /^ref:\s*refs\/heads\/(.+)$/m.exec(read(join(dirs.git, "HEAD")) ?? "")?.[1]?.trim() ?? null;
  return one;
}

/** The git repos under [dir], [depth] levels down at most, not looking inside a repo. */
function findUnder(dir: string, depth: number, out: string[]): void {
  if (out.length >= MAX_FOUND || depth < 0) return;
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.sort()) {
    if (out.length >= MAX_FOUND) return;
    if (name.startsWith(".") || SKIP.has(name)) continue;
    const path = join(dir, name);
    try {
      if (!statSync(path).isDirectory()) continue;
    } catch {
      continue;
    }
    if (existsSync(join(path, ".git"))) out.push(path);
    else findUnder(path, depth - 1, out);
  }
}

/** The workspace's added folders first, then the repos found under [root] and inside them that are not added. */
export function workspaceRepos(root: string | null, folders: string[]): WorkspaceRepo[] {
  const repos = folders.map((f) => repoAt(f, true));
  const found: string[] = [];
  if (root && !folders.includes(root)) findUnder(root, MAX_DEPTH, found);
  for (const f of folders) findUnder(f, 1, found);
  for (const path of found) if (!repos.some((r) => r.path === path)) repos.push(repoAt(path, false));
  return repos;
}
