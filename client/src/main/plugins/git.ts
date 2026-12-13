// Plugins kept in git repos: installed from a repo's branch or tag, updated to
// its newest commit (on their own while they follow it, so an agent that
// maintains a plugin and pushes is picked up), published to a repo from an
// installed copy, and cloned whole into a space for an agent to work in. A
// mod built in the Mod Space follows its folder there the same way: a commit
// to it is installed, with no push and no reinstall.
// Git runs with the operator's own credentials and config, never a shell,
// never a prompt; a URL or ref is checked before it reaches git.
import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import { isFolderSource, isGitRef, isGitSource, isGitUrl, type FolderPluginSource, type InstalledPlugin, type PluginSource } from "../../shared/plugins.ts";
import { findPlugin, installPlugin, listPlugins, pluginSource, setPluginSource } from "./store.ts";

const TIMEOUT_MS = 120_000;

/** Runs git in [cwd]; its output trimmed, or a throw with what it said. */
function git(args: string[], cwd?: string): Promise<string> {
  return new Promise((done, fail) =>
    execFile(
      "git",
      args,
      { cwd, timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "" } },
      (error, out, err) => {
        if (!error) return done(out.trim());
        const said = String(err || error.message).trim().split("\n").filter(Boolean).at(-1) ?? "git failed";
        fail(new Error(said.replace(/^fatal: /, "")));
      },
    ),
  );
}

function checked(url: string, ref: string | undefined): void {
  if (!isGitUrl(url)) throw new Error("that is not a git URL this can clone (https, ssh or git@host:path)");
  if (ref !== undefined && !isGitRef(ref)) throw new Error("that is not a branch or tag name");
}

const scratch = (what: string) => mkdtempSync(join(tmpdir(), `cs-plugin-${what}-`));

/** The newest commit of [url]'s [ref] (its default branch when unset), without cloning it. */
export async function remoteHead(url: string, ref?: string): Promise<string> {
  checked(url, ref);
  const out = await git(["ls-remote", "--", url, ref ?? "HEAD"]);
  const line = out.split("\n").find((l) => (ref ? l.endsWith(`refs/heads/${ref}`) || l.endsWith(`refs/tags/${ref}`) || l.endsWith(`refs/tags/${ref}^{}`) : true));
  const sha = line?.split(/\s+/)[0];
  if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(ref ? `the repo has no branch or tag ${ref}` : "the repo has no commits yet");
  return sha;
}

/** Installs the plugin at the top of [url]'s [ref], and remembers the repo; [follow] keeps a reinstall's choice. */
export async function installFromGit(dataDir: string, url: string, ref?: string, follow = true): Promise<InstalledPlugin> {
  checked(url, ref);
  const dir = scratch("clone");
  try {
    await git(["clone", "--depth", "1", "--quiet", ...(ref ? ["--branch", ref] : []), "--", url, join(dir, "repo")]);
    const commit = await git(["rev-parse", "HEAD"], join(dir, "repo"));
    const plugin = installPlugin(dataDir, join(dir, "repo"));
    const source: PluginSource = { git: url, ...(ref ? { ref } : {}), commit, follow };
    setPluginSource(dataDir, plugin.manifest.id, source);
    return { ...plugin, source };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The newest commit that touched [folder], a plugin's folder in a git repo on
 * this computer (a Mod Space mod's); "" when none has yet.
 */
export async function folderHead(folder: string): Promise<string> {
  if (!isAbsolute(folder) || !existsSync(folder)) throw new Error(`${folder} is not there`);
  const sha = await git(["log", "-1", "--format=%H", "--", "."], folder).catch((e: Error) => {
    if (/does not have any commits|bad default revision|unknown revision/i.test(e.message)) return "";
    throw e;
  });
  if (sha && !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error(`${folder} is not in a git repo`);
  return sha;
}

/**
 * Records [folder] (a Mod Space mod's) as plugin [id]'s source at its newest
 * commit, so the plugin follows it: what is committed there next is installed.
 */
export async function followFolder(dataDir: string, id: string, folder: string): Promise<FolderPluginSource> {
  const source: FolderPluginSource = { folder, commit: await folderHead(folder), follow: true };
  setPluginSource(dataDir, id, source);
  return source;
}

/** Installs the plugin as [folder]'s newest commit has it (never what is uncommitted), and follows the folder. */
export async function installFromFolder(dataDir: string, folder: string, follow = true): Promise<InstalledPlugin> {
  const commit = await folderHead(folder);
  if (!commit) throw new Error(`nothing is committed in ${folder} yet`);
  const dir = scratch("folder");
  try {
    const zip = join(dir, "plugin.zip");
    // From the repo's top, `<commit>:<prefix>` is the folder's own tree, so a plugin in a repo's
    // subfolder comes out at the top (run in the folder, archive would look for it inside itself).
    const top = await git(["rev-parse", "--show-toplevel"], folder);
    const prefix = (await git(["rev-parse", "--show-prefix"], folder)).replace(/\/$/, "");
    await git(["archive", "--format=zip", "-o", zip, prefix ? `${commit}:${prefix}` : commit], top);
    const plugin = installPlugin(dataDir, zip);
    const source: FolderPluginSource = { folder, commit, follow };
    setPluginSource(dataDir, plugin.manifest.id, source);
    return { ...plugin, source };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Installs plugin [id]'s newest commit from its repo or Mod Space folder; false when it has it already. */
export async function updateFromGit(dataDir: string, id: string): Promise<boolean> {
  const source = pluginSource(dataDir, id);
  if (!source) throw new Error("this plugin was not installed from git");
  if (isFolderSource(source)) {
    const head = await folderHead(source.folder);
    if (!head || head === source.commit) return false;
    const plugin = await installFromFolder(dataDir, source.folder, source.follow);
    if (plugin.manifest.id !== id) throw new Error(`the folder now holds the plugin ${plugin.manifest.id}, not ${id}`);
    return true;
  }
  if ((await remoteHead(source.git, source.ref)) === source.commit) return false;
  const plugin = await installFromGit(dataDir, source.git, source.ref, source.follow);
  if (plugin.manifest.id !== id) throw new Error(`the repo now holds the plugin ${plugin.manifest.id}, not ${id}`);
  return true;
}

/** Updates every plugin that follows its repo; the ids that changed. One that fails is tried again next time. */
export async function followAll(dataDir: string): Promise<string[]> {
  const changed: string[] = [];
  for (const plugin of listPlugins(dataDir)) {
    if (!plugin.source?.follow) continue;
    try {
      if (await updateFromGit(dataDir, plugin.manifest.id)) changed.push(plugin.manifest.id);
    } catch {
      // Offline, or the repo moved: the installed copy stays as it is.
    }
  }
  return changed;
}

export function setFollow(dataDir: string, id: string, on: boolean): void {
  const source = pluginSource(dataDir, id);
  if (source) setPluginSource(dataDir, id, { ...source, follow: on });
}

/**
 * Pushes installed plugin [id]'s files to [url]'s [ref] (the repo's default
 * branch, or main for an empty repo) as one commit over what is there, never
 * forced; then it is a git-installed plugin of that repo. The commit pushed.
 */
export async function publishToGit(dataDir: string, id: string, url: string, ref?: string): Promise<string> {
  checked(url, ref);
  const plugin = findPlugin(dataDir, id);
  if (!plugin) throw new Error("that plugin is not installed");
  const dir = scratch("publish");
  const repo = join(dir, "repo");
  try {
    // An empty repo clones too, with no branch yet.
    await git(["clone", "--quiet", ...(ref ? ["--branch", ref] : []), "--", url, repo]).catch(async (e: Error) => {
      if (!ref || !/not found in upstream|Remote branch .* not found/i.test(e.message)) throw e;
      await git(["clone", "--quiet", "--", url, repo]);
      await git(["checkout", "--quiet", "-b", ref], repo);
    });
    for (const name of readdirSync(repo)) if (name !== ".git") rmSync(join(repo, name), { recursive: true, force: true });
    for (const name of readdirSync(plugin.dir)) if (name !== ".git" && name !== ".DS_Store") cpSync(join(plugin.dir, name), join(repo, name), { recursive: true });
    await git(["add", "--all"], repo);
    const status = await git(["status", "--porcelain"], repo);
    if (status) await git(["commit", "--quiet", "-m", `Publish ${plugin.manifest.name} ${plugin.manifest.version}`], repo);
    const branch = ref ?? ((await git(["symbolic-ref", "--short", "-q", "HEAD"], repo).catch(() => "")) || "main");
    await git(["push", "--quiet", "origin", `HEAD:refs/heads/${branch}`], repo);
    const commit = await git(["rev-parse", "HEAD"], repo);
    setPluginSource(dataDir, id, { git: url, ...(ref ? { ref } : {}), commit, follow: plugin.source?.follow ?? true });
    return commit;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The folder name a clone of [url] takes: the repo's own name. */
export const repoFolderName = (url: string) => basename(url.replace(/\/+$/, "")).replace(/\.git$/, "") || "plugin";

/**
 * A full clone of plugin [id]'s repo in [parent] for an agent to work in, on
 * its branch; a folder there that is already a clone of it is reused.
 */
export async function checkoutRepo(dataDir: string, id: string, parent: string): Promise<string> {
  const source = pluginSource(dataDir, id);
  if (!isGitSource(source)) throw new Error("this plugin was not installed from a git repo");
  checked(source.git, source.ref);
  const path = join(parent, repoFolderName(source.git));
  if (existsSync(path)) {
    const remote = await git(["remote", "get-url", "origin"], path).catch(() => "");
    if (remote !== source.git) throw new Error(`${path} is there already and is not a clone of ${source.git}`);
    return path;
  }
  await git(["clone", "--quiet", ...(source.ref ? ["--branch", source.ref] : []), "--", source.git, path]);
  return path;
}
