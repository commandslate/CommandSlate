import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import { l10n } from "./l10n.ts";
import type { State } from "./store.ts";

// An engine that merges a few branches into a thread (the second conflicts,
// with no agent to take it), makes empty threads and names them. Everything
// else it never answers. The store reads the bridge as it loads, so this is
// in place before the store is.
const asked: RequestBody[] = [];
const never = () => new Promise<never>(() => {});
const reply = (r: unknown) => Promise.resolve({ ok: true, reply: r } as unknown as Answer);
const result = (outcome: string, extra: object = {}) => ({ repo: "app", base: "feature/b", branch: "chore/int", outcome, commitCount: 2, conflictFiles: [], ...extra });
const ask = (body: RequestBody): Promise<Answer> => {
  if (body.type === "mergeIntoThread") {
    asked.push(body);
    if (body.source === "feature/b") {
      return reply({ type: "threadMerge", results: [result("conflicted", { conflictFiles: ["a.ts"] })], handedOff: false, handOff: "Resolve a.ts" });
    }
    return reply({ type: "threadMerge", results: [result("done", { base: body.source })] });
  }
  if (body.type === "chatTurn") {
    asked.push(body);
    return reply({ type: "ok" });
  }
  if (body.type === "createThread") return reply({ type: "thread", thread: { id: "t-new", title: body.title, provisionalTitle: true } });
  if (body.type === "nameThread") {
    asked.push(body);
    return never();
  }
  return never();
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : never) }),
});
const { askToMergeThreads, getState, mergeManyIntoThread, sendToThread, startEmptyThread } = await import("./store.ts");

test("merging threads hands them to the thread's agent in one message, with each as a reference, and merges nothing itself", async () => {
  const status = { capabilities: ["tref1"] };
  Object.assign(getState(), { workspaceDir: "/workspaces/acme", status, threadId: "t-other", threadRows: {}, remoteThreadHosts: {} } as unknown as Partial<State>);
  asked.length = 0;
  const a = { id: "t-a", title: "Rate limit", worktrees: [{ folder: "app", branch: "feature/a", path: "/a" }] };
  const b = { id: "t-b", title: "", worktrees: [{ folder: "app", branch: "feature/b", path: "/b" }] };
  await askToMergeThreads("t-int", [a, b] as never);
  assert.equal(asked.length, 1, "one turn, no git merge");
  const turn = asked[0] as { type: string; threadId: string; text: string; threadRefs: unknown };
  assert.equal(turn.type, "chatTurn");
  assert.equal(turn.threadId, "t-int");
  assert.equal(turn.text, l10n.threadMergeAsk(["Rate limit", l10n.untitled]));
  assert.deepEqual(turn.threadRefs, [
    { threadId: "t-a", title: "Rate limit" },
    { threadId: "t-b", title: l10n.untitled },
  ]);
});

test("merging several into a thread says them all in one notice, and keeps a conflict's copy text", async () => {
  Object.assign(getState(), { workspaceDir: "/workspaces/acme", notice: null } as unknown as Partial<State>);
  asked.length = 0;
  await mergeManyIntoThread("t-int", ["feature/a", "feature/b", "feature/c"]);
  // It stops at the conflict: feature/c is never asked for.
  assert.deepEqual(
    asked.map((b) => (b as { source?: string }).source),
    ["feature/a", "feature/b"],
  );
  const notice = getState().notice;
  assert.equal(notice?.tone, "warning");
  assert.equal(notice?.copy, "Resolve a.ts", "the conflict's instruction is still there to copy");
  assert.equal(notice?.lines.length, 3);
  assert.equal(notice?.lines[0], l10n.threadMergeDone(2, "feature/a", "chore/int", "app"));
  assert.equal(notice?.lines[2], l10n.threadMergeStopped("feature/b", ["feature/c"]));
});

test("an empty thread is named from its first message, unless the operator renamed it first", async () => {
  const caps = { status: { state: "ready", capabilities: ["name1"] } };
  // Made in another space than the open one, so it is not opened (that would read the thread list).
  Object.assign(getState(), { ...caps, workspaceDir: "/workspaces/open" } as unknown as Partial<State>);
  await startEmptyThread("/workspaces/acme");
  Object.assign(getState(), { threadId: "t-new", threads: [{ id: "t-new", title: "Mine" }] } as unknown as Partial<State>);
  asked.length = 0;
  void sendToThread("Fix the login page");
  assert.equal(
    asked.some((b) => b.type === "nameThread"),
    false,
    "the operator's name stands",
  );

  await startEmptyThread("/workspaces/acme");
  Object.assign(getState(), { threadId: "t-new", threads: [{ id: "t-new", title: l10n.emptyThread.title, provisionalTitle: true }] } as unknown as Partial<State>);
  asked.length = 0;
  void sendToThread("Fix the login page");
  assert.deepEqual(
    asked.filter((b) => b.type === "nameThread").map((b) => ({ ...b })),
    [{ type: "nameThread", brief: "Fix the login page", workspaceDir: "/workspaces/acme" }],
  );
});
