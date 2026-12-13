// Which engine a request with no environment given goes to (env1).
import assert from "node:assert/strict";
import { test } from "node:test";

import { hostFoldersOf, localFolderOf, mirroredRepoOf, pathsNamedBy, remoteRepoStates, remoteRouteOf, type RemoteRouteContext } from "./remoteRoute.ts";

const LOCAL_SPACE = "/Users/me/Library/commandslate/workspaces/acme";
const HOST_SPACE = "/home/me/.local/share/commandslate/workspaces/acme-1";

/** A laptop holding one remote thread of a space mirrored to it, beside a local thread. */
const context = (over: Partial<RemoteRouteContext> = {}): RemoteRouteContext => ({
  threadHosts: { "t-remote": { environmentId: "env-laptop", workspaceDir: HOST_SPACE } },
  sessionHosts: new Map([["s-remote", "env-laptop"]]),
  mirrored: { [LOCAL_SPACE]: { "env-laptop": { workspaceDir: HOST_SPACE } } },
  localWorkspaceDirs: [LOCAL_SPACE],
  localPlaces: () => [LOCAL_SPACE, "/Users/me/work/web", "/Users/me/work/.worktrees/t-local/web"],
  remotePlaces: (id) => (id === "env-laptop" ? [HOST_SPACE, "/home/me/CommandSlate/repos/Acme/web", "/home/me/CommandSlate/worktrees/t-remote/web"] : []),
  onScreen: undefined,
  ...over,
});

test("a thread's request goes to its engine, with the host's space folder", () => {
  assert.deepEqual(remoteRouteOf({ type: "chatTurn", workspaceDir: LOCAL_SPACE, threadId: "t-remote" }, context()), { environmentId: "env-laptop", workspaceDir: HOST_SPACE });
  assert.equal(remoteRouteOf({ type: "chatTurn", workspaceDir: LOCAL_SPACE, threadId: "t-local" }, context()), null);
});

test("an answer to what a host's agent waits on is given to that host", () => {
  // The approval and the question arrive in the thread's chat; nobody has to answer them on the host.
  const host = { environmentId: "env-laptop", workspaceDir: HOST_SPACE };
  assert.deepEqual(remoteRouteOf({ type: "answerApproval", workspaceDir: LOCAL_SPACE, threadId: "t-remote", requestId: "r1", allow: true }, context()), host);
  assert.deepEqual(remoteRouteOf({ type: "answerQuestion", workspaceDir: LOCAL_SPACE, threadId: "t-remote", requestId: "q1", answers: [] }, context()), host);
  assert.equal(remoteRouteOf({ type: "answerApproval", workspaceDir: LOCAL_SPACE, threadId: "t-local", requestId: "r1", allow: true }, context()), null);
});

test("a local thread's request is never routed by a path it names", () => {
  const body = { type: "gitWrite", threadId: "t-local", dir: "/home/me/CommandSlate/repos/Acme/web" };
  assert.equal(remoteRouteOf(body, context()), null);
});

test("a request naming only a host path goes to that host", () => {
  const write = { type: "gitWrite", dir: "/home/me/CommandSlate/worktrees/t-remote/web", op: "discard" };
  assert.deepEqual(remoteRouteOf(write, context()), { environmentId: "env-laptop", workspaceDir: undefined });
  // With the local space's folder beside the path, the folder becomes the host's.
  const listed = { type: "listDir", workspaceDir: LOCAL_SPACE, path: "/home/me/CommandSlate/repos/Acme/web/src" };
  assert.deepEqual(remoteRouteOf(listed, context()), { environmentId: "env-laptop", workspaceDir: HOST_SPACE });
  // A path that only starts with a known one's name is not inside it.
  assert.equal(remoteRouteOf({ type: "gitWrite", dir: "/home/me/CommandSlate/repos/Acme/web-old" }, context()), null);
  // The deploys of its worktrees are named by a list of them.
  const deploys = { type: "deployStatus", workspaceDir: LOCAL_SPACE, dirs: ["/home/me/CommandSlate/worktrees/t-remote/web"] };
  assert.deepEqual(remoteRouteOf(deploys, context()), { environmentId: "env-laptop", workspaceDir: HOST_SPACE });
});

test("a request naming a local path, or none, stays on this computer", () => {
  assert.equal(remoteRouteOf({ type: "gitWrite", dir: "/Users/me/work/web", op: "push" }, context()), null);
  assert.equal(remoteRouteOf({ type: "threads", workspaceDir: LOCAL_SPACE }, context()), null);
  assert.equal(remoteRouteOf({ type: "gitStatus", dir: "/somewhere/unknown" }, context()), null);
  assert.equal(remoteRouteOf({ type: "gitStatus", dir: "relative/web" }, context()), null);
});

test("a session's and a host space folder's requests go to their host", () => {
  assert.deepEqual(remoteRouteOf({ type: "resize", sessionId: "s-remote" }, context()), { environmentId: "env-laptop" });
  assert.equal(remoteRouteOf({ type: "resize", sessionId: "s-local" }, context()), null);
  assert.deepEqual(remoteRouteOf({ type: "threadList", workspaceDir: HOST_SPACE }, context()), { environmentId: "env-laptop" });
});

test("a path both computers have goes by the thread on screen", () => {
  // The same repos folder on each computer.
  const shared = "/home/me/CommandSlate/repos/Acme/web";
  const both = { localPlaces: () => [LOCAL_SPACE, shared] };
  const write = { type: "gitWrite", dir: shared, op: "discard" };
  assert.equal(remoteRouteOf(write, context(both)), null, "this computer's, with no remote thread on screen");
  assert.deepEqual(remoteRouteOf(write, context({ ...both, onScreen: "env-laptop" })), { environmentId: "env-laptop", workspaceDir: undefined });
  // Another host's thread on screen does not claim it for the laptop.
  assert.equal(remoteRouteOf(write, context({ ...both, onScreen: "env-other" })), null);
});

test("with no remote environment known, nothing is routed", () => {
  const none = context({ threadHosts: {}, mirrored: {}, sessionHosts: new Map() });
  assert.equal(remoteRouteOf({ type: "gitWrite", dir: "/home/me/CommandSlate/repos/Acme/web" }, none), null);
});

test("this computer's folders become the host's clones of them", () => {
  const repos = [
    { name: "web", path: "/home/me/CommandSlate/repos/Acme/web", cloned: true, orphaned: false },
    { name: "api", path: "/home/me/CommandSlate/repos/Acme/api", cloned: false, orphaned: false },
    { name: "old", path: "/home/me/CommandSlate/repos/Acme/old", cloned: true, orphaned: true },
  ];
  // Not yet cloned, no longer in the space, or never mirrored: none has a place on the host.
  assert.deepEqual(hostFoldersOf(["/Users/me/code/web/", "/Users/me/code/api", "/Users/me/code/old", "/Users/me/code/docs"], repos), ["/home/me/CommandSlate/repos/Acme/web"]);
  assert.deepEqual(hostFoldersOf(["C:\\code\\web", "/elsewhere/web"], repos), ["/home/me/CommandSlate/repos/Acme/web"]);
  assert.deepEqual(hostFoldersOf([], repos), []);
});

test("two repos of one folder name are told apart by their remote", () => {
  const repos = [
    { name: "utils", path: "/home/me/CommandSlate/repos/Acme/utils", cloned: true, orphaned: false, normalizedUrl: "github.com/acme/utils" },
    { name: "utils", path: "/home/me/CommandSlate/repos/Acme/utils-2", cloned: true, orphaned: false, normalizedUrl: "github.com/other/utils" },
  ];
  const urls: Record<string, string> = { "/Users/me/acme/utils": "github.com/acme/utils", "/Users/me/other/utils": "github.com/other/utils" };
  const urlOf = (f: string) => urls[f];
  assert.deepEqual(hostFoldersOf(["/Users/me/other/utils"], repos, urlOf), ["/home/me/CommandSlate/repos/Acme/utils-2"]);
  // With no remote known, a name two repos share matches neither.
  assert.deepEqual(hostFoldersOf(["/Users/me/other/utils"], repos), []);
  assert.equal(mirroredRepoOf("/Users/me/acme/utils", "github.com/acme/utils", repos)?.path, "/home/me/CommandSlate/repos/Acme/utils");
});

test("a host's clone is read back as this computer's folder", () => {
  const repos = [
    { name: "web", path: "/home/me/CommandSlate/repos/Acme/web", cloned: true, orphaned: false, normalizedUrl: "github.com/acme/web" },
    { name: "api", path: "/home/me/CommandSlate/repos/Acme/api", cloned: true, orphaned: false, normalizedUrl: "github.com/acme/api" },
  ];
  const folders = ["/Users/me/code/web", "/Users/me/code/api"];
  assert.equal(localFolderOf("/home/me/CommandSlate/repos/Acme/api/", folders, repos), "/Users/me/code/api");
  assert.equal(localFolderOf("/home/me/CommandSlate/repos/Acme/docs", folders, repos), undefined);
});

test("each repo says whether a host has it, will clone it, or cannot get it", () => {
  const repos = [{ name: "web", path: "/home/me/repos/web", cloned: true, orphaned: false, normalizedUrl: "github.com/acme/web" }];
  const states = remoteRepoStates(
    [
      { folder: "/Users/me/code/web", name: "web", normalizedUrl: "github.com/acme/web", status: "ok" },
      { folder: "/Users/me/code/api", name: "api", normalizedUrl: "github.com/acme/api", status: "ok" },
      { folder: "/Users/me/code/notes", name: "notes", status: "no_remote" },
      { folder: "/Users/me/code/app", name: "app", normalizedUrl: "github.com/acme/app", status: "unpushed_commits", baseBranch: "main", aheadCount: 2 },
    ],
    repos,
  );
  assert.deepEqual(
    states.map((s) => [s.name, s.state, s.state === "blocked" ? s.pushable : undefined]),
    [
      ["web", "ready", undefined],
      ["api", "clone", undefined],
      ["notes", "blocked", false],
      ["app", "blocked", true],
    ],
  );
  // A host whose mirror is not known yet clones every repo it can get.
  assert.equal(remoteRepoStates([{ folder: "/Users/me/code/web", name: "web", status: "ok" }], undefined)[0]!.state, "clone");
});

test("the paths a request names are its absolute ones, lists too", () => {
  assert.deepEqual(pathsNamedBy({ dir: "/a", repo: "web", folders: ["/b", "c"], paths: ["C:\\d"], text: "/not/a/path/field" }), ["/a", "/b", "C:\\d"]);
});
