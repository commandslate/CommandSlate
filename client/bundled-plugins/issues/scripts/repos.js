// Which of the workspace's repos an issue's work goes in, picked without
// asking: the repos its team's threads worked in before, a GitHub issue's
// own repository or a GitLab issue's own project, a repo named by its team or a label, or the only repo
// there is. Used to fill a new thread's repos, by the `thread.creating`
// hook for a thread made elsewhere with none, and to check the repos a
// teammate names.
"use strict";

/** The workspace's repos (`cs.repos.list`): the added ones a thread can work in, and the ones found but not added. */
async function workspaceRepos() {
  const all = await cs.repos.list().catch(() => []);
  return { added: all.filter((r) => r.added), found: all.filter((r) => !r.added) };
}

const lower = (s) => String(s ?? "").toLowerCase();
const leafOf = (path) => String(path).replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";

/** `owner/repo` from a remote URL, either form. */
function repoSlug(remote) {
  const m = /[:/]([^/:]+\/[^/]+?)(\.git)?\/?$/.exec(String(remote ?? ""));
  return m ? m[1].toLowerCase() : null;
}

/** The whole path of a remote URL, either form (`group/sub/project`), for GitLab's nested groups. */
function remotePath(remote) {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/[^/]+\/|[^@/\s]+@[^:/\s]+:)(.+?)(\.git)?\/?$/i.exec(String(remote ?? "").trim());
  return m ? m[1].toLowerCase() : null;
}

/** The added repo [name] names, by path, folder name or `owner/repo`; null for none. */
function repoNamed(added, name) {
  const want = lower(name).replace(/[\\/]+$/, "");
  if (!want) return null;
  return added.find((r) => lower(r.path) === want) ?? added.find((r) => lower(r.name) === want) ?? added.find((r) => repoSlug(r.remote) === want) ?? null;
}

/** The repo paths [issue]'s work goes in, among the workspace's added repos; empty when nothing points anywhere. */
async function reposFor(dir, issue) {
  const { added } = await workspaceRepos();
  if (!added.length) return [];
  const paths = new Set(added.map((r) => r.path));
  // What its team's threads used before.
  const map = (await cs.storage.get(wsKey(dir, "teamRepos")).catch(() => null)) ?? {};
  const kept = map[`${issue.provider}:${issue.teamId ?? ""}`];
  const remembered = Array.isArray(kept) ? kept : [];
  const before = remembered.map((r) => repoNamed(added, r)?.path).filter((p) => p && paths.has(p));
  if (before.length) return [...new Set(before)];
  // A GitHub issue lives in a repository.
  const gh = issue.provider === "github" ? githubKey(issue.key ?? "") : null;
  if (gh) {
    const own = added.find((r) => repoSlug(r.remote) === `${gh[0]}/${gh[1]}`.toLowerCase());
    if (own) return [own.path];
  }
  // A GitLab issue lives in a project, at any depth of groups.
  const gl = issue.provider === "gitlab" ? gitlabKey(issue.key ?? "") : null;
  if (gl) {
    const own = added.find((r) => remotePath(r.remote) === gl[0].toLowerCase());
    if (own) return [own.path];
  }
  // A repo its team or one of its labels is named for.
  const names = [issue.teamKey, issue.teamName, ...(issue.labels ?? [])].map(lower).filter(Boolean);
  const named = added.filter((r) => names.includes(lower(r.name)));
  if (named.length) return named.map((r) => r.path);
  return added.length === 1 ? [added[0].path] : [];
}

/** Remembers the repos [threadId] works in for [issue]'s team, so the next of its issues starts there. */
async function learnRepos(dir, threadId, issue) {
  const thread = (await cs.threads.list().catch(() => [])).find((t) => t.id === threadId);
  for (const folder of thread?.folders ?? []) await rememberTeamFor(dir, issue.provider, issue.teamId ?? "", folder).catch(() => undefined);
}

const namesKey = (text, key) => new RegExp(`(^|[^a-z0-9])${lower(key).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`).test(text);

/** The cached issue a new thread is about: one whose key its title or the start of its brief names, or whose title it has. */
function issueOfThread(title, brief) {
  const issues = UI.reply?.issues ?? [];
  const t = lower(title);
  const b = lower(String(brief ?? "").slice(0, 2000));
  return issues.find((i) => i.key && (namesKey(t, i.key) || namesKey(b, i.key))) ?? (t ? issues.find((i) => lower(i.title) === t) : null) ?? null;
}

// A thread made with no repos chosen (the idea box, the phone): when it is
// about one of the open issues, its repos are the ones that issue's work goes in.
cs.hooks.on("thread.creating", async (payload) => {
  const dir = UI.dir;
  const issue = dir && issueOfThread(payload.title, payload.brief);
  if (!issue) return {};
  const repos = await reposFor(dir, issue);
  return repos.length ? { repos } : {};
});
