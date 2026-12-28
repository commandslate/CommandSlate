import assert from "node:assert/strict";
import test from "node:test";

import type { RequestBody } from "../../shared/bridge.ts";
import type { Reply } from "../../engine/wire.ts";
import { PhoneFeed, repoId } from "./feed.ts";
import { phoneAct } from "./policy.ts";

const DIR = "/data/workspaces/space";
const CHECKOUT = { folder: "/code/api", name: "api", path: "/wt/api-t1", worktree: true, branch: "fix/login", upstream: true, ahead: 2, behind: 0, changed: 3, added: 10, deleted: 4 };

test("a phone's git step runs only in a checkout of the thread it names, and is one of four", async () => {
  const asked: RequestBody[] = [];
  const feed = new PhoneFeed();
  feed.connected({
    ask: async (body) => {
      asked.push(body);
      if (body.type === "workspaces") return { type: "workspaces", workspaces: [{ name: "space", label: "Space", workspaceDir: DIR, folders: ["/code/api", "/code/web"] }] } as unknown as Reply;
      if (body.type === "threads") return { type: "threads", threads: [{ id: "t1", title: "Fix login" }], working: [] } as unknown as Reply;
      if (body.type === "threadList") return { type: "threadList", workspaceDir: DIR, rows: [] } as unknown as Reply;
      if (body.type === "threadGit") return { type: "threadGit", threadId: "t1", checkouts: [CHECKOUT] } as unknown as Reply;
      if (body.type === "gitWrite") return { type: "gitWritten", ok: true, message: "done" } as unknown as Reply;
      return { type: "ok" } as unknown as Reply;
    },
  });
  const writes = () => asked.filter((a) => a.type === "gitWrite");

  // What a phone is told names no path.
  const { git } = await feed.act({ verb: "git", thread: "t1" });
  assert.deepEqual(git, [{ id: repoId("/code/api"), name: "api", branch: "fix/login", upstream: true, ahead: 2, behind: 0, changed: 3, added: 10, removed: 4, conflicts: 0 }]);
  assert.ok(!JSON.stringify(git).includes("/wt/"));

  // A repo of the project that is not on this thread, a path, and a thread that is not listed.
  await assert.rejects(feed.act({ verb: "gitDo", thread: "t1", repo: repoId("/code/web"), op: "push" }));
  await assert.rejects(feed.act({ verb: "gitDo", thread: "t1", repo: "/wt/api-t1", op: "push" }));
  await assert.rejects(feed.act({ verb: "gitDo", thread: "t9", repo: repoId("/code/api"), op: "push" }));
  assert.equal(writes().length, 0);

  await feed.act({ verb: "gitDo", thread: "t1", repo: repoId("/code/api"), op: "push" });
  await feed.act({ verb: "gitDo", thread: "t1", repo: repoId("/code/api"), op: "commit", message: "Fix the login wait" });
  assert.deepEqual(writes(), [
    { type: "gitWrite", dir: "/wt/api-t1", op: "push" },
    { type: "gitWrite", dir: "/wt/api-t1", op: "stageAll" },
    { type: "gitWrite", dir: "/wt/api-t1", op: "commit", message: "Fix the login wait" },
  ]);
});

test("a phone puts only its project's repos on a thread, and is told what merging the base came to", async () => {
  const asked: RequestBody[] = [];
  const feed = new PhoneFeed();
  let merge = {};
  feed.connected({
    ask: async (body) => {
      asked.push(body);
      if (body.type === "workspaces") return { type: "workspaces", workspaces: [{ name: "space", label: "Space", workspaceDir: DIR, folders: ["/code/API", "/code/web"] }] } as unknown as Reply;
      if (body.type === "threads") return { type: "threads", threads: [{ id: "t1", title: "Fix login" }], working: [] } as unknown as Reply;
      if (body.type === "threadList") return { type: "threadList", workspaceDir: DIR, rows: [] } as unknown as Reply;
      if (body.type === "threadGit") return { type: "threadGit", threadId: "t1", checkouts: [{ ...CHECKOUT, base: "main", behindBase: 2 }] } as unknown as Reply;
      if (body.type === "addRepoToThread") return { type: "repoAdded" } as unknown as Reply;
      if (body.type === "removeRepoFromThread") return { type: "repoRemoved" } as unknown as Reply;
      if (body.type === "mergeIntoThread") return { type: "threadMerge", busy: false, handedOff: false, results: [], ...merge } as unknown as Reply;
      return { type: "ok" } as unknown as Reply;
    },
  });
  const changes = () => asked.filter((a) => a.type === "addRepoToThread" || a.type === "removeRepoFromThread");
  const on = { thread: "t1" };

  const { git } = await feed.act({ verb: "git", ...on });
  assert.deepEqual([git![0]!.base, git![0]!.behindBase], ["main", 2]);

  // The thread's own spelling of a folder is the project's repo, not one more.
  const { repos } = await feed.act({ verb: "repos", ...on });
  assert.deepEqual(repos, [{ id: repoId("/code/API"), name: "API", on: true }, { id: repoId("/code/web"), name: "web", on: false }]);

  await assert.rejects(feed.act({ verb: "repoSet", ...on, repo: repoId("/etc"), on: true }), /no such repo/);
  await feed.act({ verb: "repoSet", ...on, repo: repoId("/code/API"), on: true });
  assert.equal(changes().length, 0);
  await feed.act({ verb: "repoSet", ...on, repo: repoId("/code/web"), on: true });
  await feed.act({ verb: "repoSet", ...on, repo: repoId("/code/API"), on: false });
  // Taken off, its worktree is never deleted from a phone.
  assert.deepEqual(changes(), [
    { type: "addRepoToThread", workspaceDir: DIR, threadId: "t1", folder: "/code/web" },
    { type: "removeRepoFromThread", workspaceDir: DIR, threadId: "t1", folder: "/code/API" },
  ]);

  const result = { repo: "api", branch: "fix/login", base: "main", message: "", commitCount: 2, fastForward: false, conflictFiles: [] };
  merge = { results: [{ ...result, outcome: "done" }] };
  assert.equal((await feed.act({ verb: "mergeBase", ...on })).gitDone!.ok, true);
  merge = { results: [{ ...result, outcome: "conflicted", conflictFiles: ["a.ts"] }] };
  assert.equal((await feed.act({ verb: "mergeBase", ...on })).gitDone!.ok, false);
  merge = { busy: true };
  assert.equal((await feed.act({ verb: "mergeBase", ...on })).gitDone!.ok, false);
});

test("a git ask names a thread, a repo and one of four steps, and nothing git could be steered by", () => {
  const ask = { verb: "gitDo", thread: "t1", repo: "r1" };
  assert.deepEqual(phoneAct({ ...ask, op: "pull" }), { ...ask, op: "pull" });
  assert.deepEqual(phoneAct({ ...ask, op: "commit", message: "  Fix it \n" }), { ...ask, op: "commit", message: "Fix it" });
  for (const op of ["discard", "deleteUntracked", "switch", "createBranch", "branchAt", "revert", "stage", "stageAll", "unstage", "markResolved", "settleDiverged", "rebaseOnUpstream", "push --force", "", 1]) assert.equal(phoneAct({ ...ask, op }), null, String(op));
  assert.equal(phoneAct({ ...ask, op: "commit" }), null, "a commit with no message");
  assert.equal(phoneAct({ ...ask, op: "commit", message: "   " }), null);
  assert.equal(phoneAct({ ...ask, op: "push", message: "x" }), null, "a message on a push");
  for (const extra of ["dir", "path", "paths", "branch", "from", "commit", "remote", "force", "target", "workspaceDir"]) assert.equal(phoneAct({ ...ask, op: "push", [extra]: "x" }), null, extra);
});
