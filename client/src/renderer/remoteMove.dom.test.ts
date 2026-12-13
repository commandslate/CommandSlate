import "./test/dom.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// Moving a thread between computers (tmove1), as the window drives it: each
// step asked of the engine it belongs to, and a step that fails taking back
// what the others did, so the thread never ends up live in two places.
type Handler = (body: RequestBody & Record<string, unknown>) => unknown;
const asked: { type: string; env: string; body: Record<string, unknown> }[] = [];
let handlers: Record<string, Handler> = {};
const ask = (body: RequestBody, env?: string): Promise<Answer> => {
  const where = env ?? "local";
  asked.push({ type: body.type, env: where, body: body as unknown as Record<string, unknown> });
  const handler = handlers[`${body.type}@${where}`] ?? handlers[body.type];
  if (!handler) return Promise.resolve({ ok: false, reason: `unmocked ${body.type}` } as Answer);
  try {
    return Promise.resolve({ ok: true, reply: handler(body as RequestBody & Record<string, unknown>) } as Answer);
  } catch (e) {
    const { reason, code } = e as { reason: string; code?: string };
    return Promise.resolve({ ok: false, reason, code } as Answer);
  }
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { getState, moveThreadToComputer, moveTargetsOf } = await import("./store.ts");

const HOST = "env-linux";
const URL = "gitlab.com/acme/app";
const refuse = (reason: string, code?: string) => {
  throw { reason, code };
};
const PLAN = {
  type: "threadMovePlan",
  workspaceDir: "/remote/ws",
  threadId: "t-1",
  threads: [
    { id: "t-1", title: "Fix the mac build" },
    { id: "t-2", title: "Sign it", parentId: "t-1" },
  ],
  repos: [{ threadId: "t-1", name: "app", folder: "/home/me/app", path: "/home/me/.cs/wt/a", remoteUrl: "git@gitlab.com:acme/app.git", normalizedUrl: URL, branch: "fix/mac", uncommitted: true }],
  inPlace: [],
  leftBehind: [],
};
/** Each engine as a move goes well; a test swaps the step it fails. */
const happy = (): Record<string, Handler> => ({
  [`planThreadMove@${HOST}`]: () => PLAN,
  "lanStatus@local": () => ({ type: "lanStatus", hostName: "Desk" }),
  "preflightRemoteThread@local": () => ({ type: "remoteThreadPreflight", ok: true, repos: [{ folder: "/code/app", name: "app", normalizedUrl: URL, remoteUrl: "git@gitlab.com:acme/app.git", status: "ok" }] }),
  [`prepareThreadMove@${HOST}`]: () => ({ ...PLAN, type: "threadMovePrepared", moveId: "mv-1", size: 2 }),
  [`readThreadMove@${HOST}`]: () => ({ type: "threadMovePiece", data: "e30=", size: 2 }),
  "putThreadMove@local": () => ({ type: "threadMovePut", size: 2 }),
  [`pushThreadMove@${HOST}`]: () => ({ type: "threadMovePushed", pushed: ["app fix/mac"] }),
  "importThread@local": () => ({
    type: "threadsMoved",
    workspaceDir: "/ws",
    threads: [],
    ids: [
      { from: "t-1", to: "n-1" },
      { from: "t-2", to: "n-2" },
    ],
  }),
  [`finishThreadMove@${HOST}`]: () => ({ type: "threadMoveFinished", workspaceDir: "/remote/ws", threads: [], left: [] }),
  [`abortThreadMove@${HOST}`]: () => ({ type: "threadMoveAborted", workspaceDir: "/remote/ws", threads: [], undone: ["app"], kept: [] }),
  "dropMovedThreads@local": () => ({ type: "ok" }),
  [`stopThread@${HOST}`]: () => ({ type: "ok" }),
});

const steps = () => asked.filter((a) => !["threads", "threadRows", "lanStatus", "workspaces", "sessions"].includes(a.type)).map((a) => `${a.type}@${a.env}`);

beforeEach(() => {
  asked.length = 0;
  handlers = happy();
  Object.assign(getState(), {
    workspaceDir: "/ws",
    workspaces: [{ workspaceDir: "/ws", name: "ws", folders: ["/code/app"] }],
    status: { capabilities: ["tmove1"] },
    environments: [{ id: HOST, name: "Linux box", state: "ready", capabilities: ["tmove1"] }],
    remoteThreadHosts: {
      "t-1": { environmentId: HOST, workspaceDir: "/remote/ws", hostName: "Linux box" },
      "t-2": { environmentId: HOST, workspaceDir: "/remote/ws", hostName: "Linux box" },
    },
    threads: [
      { id: "t-1", title: "Fix the mac build", dir: "t-1" },
      { id: "t-2", title: "Sign it", dir: "t-2", parentId: "t-1" },
    ],
    threadMoves: {},
    notice: null,
  } as unknown as Partial<State>);
});

test("a coordinator moves here with its sub-thread: packed and pushed there, imported here, let go there", async () => {
  let marked: string[] = [];
  handlers[`pushThreadMove@${HOST}`] = () => ((marked = Object.keys(getState().threadMoves)), { type: "threadMovePushed", pushed: ["app fix/mac"] });
  await moveThreadToComputer("t-1", "local");
  assert.deepEqual(steps(), [
    `planThreadMove@${HOST}`,
    `planThreadMove@${HOST}`,
    "preflightRemoteThread@local",
    `prepareThreadMove@${HOST}`,
    `readThreadMove@${HOST}`,
    "putThreadMove@local",
    `pushThreadMove@${HOST}`,
    "importThread@local",
    `finishThreadMove@${HOST}`,
  ]);
  assert.deepEqual(marked.sort(), ["t-1", "t-2"], "the sub-thread shows as moving with its coordinator");
  const body = (type: string) => asked.find((a) => a.type === type)!.body;
  // Each computer named as the other knows it: the commit and card name this one, the chat's mark the host.
  assert.equal(body("prepareThreadMove").computer, "Desk");
  assert.deepEqual(body("importThread").folders, [{ normalizedUrl: URL, folder: "/code/app" }]);
  assert.equal(body("importThread").computer, "Linux box");
  assert.deepEqual(body("finishThreadMove").ids, [
    { from: "t-1", to: "n-1" },
    { from: "t-2", to: "n-2" },
  ]);
  assert.deepEqual(getState().threadMoves, {});
  assert.equal(getState().notice?.tone, "success");
});

test("a push the operator declines cancels the move there, and nothing is made here", async () => {
  handlers[`pushThreadMove@${HOST}`] = () => refuse("You said no.", "pushDeclined");
  await moveThreadToComputer("t-1", "local");
  const done = steps();
  assert.ok(done.includes(`abortThreadMove@${HOST}`));
  assert.ok(!done.includes("importThread@local") && !done.includes("dropMovedThreads@local") && !done.includes(`finishThreadMove@${HOST}`));
  assert.equal(getState().notice?.tone, "error");
  assert.match(getState().notice!.lines[0]!, /You said no/);
  assert.deepEqual(getState().threadMoves, {});
});

test("an import that fails cancels the move there; nothing was made here to take back", async () => {
  handlers["importThread@local"] = () => refuse("app: this computer has no clone of it in the space", "worktreeRefused");
  await moveThreadToComputer("t-1", "local");
  const done = steps();
  assert.equal(done.at(-1), `abortThreadMove@${HOST}`);
  assert.ok(!done.includes("dropMovedThreads@local"));
});

test("a source that cannot let go takes back what was made here first, then cancels there: never two live copies", async () => {
  handlers[`finishThreadMove@${HOST}`] = () => refuse("origin no longer has fix/mac at the move's commit", "worktreeRefused");
  await moveThreadToComputer("t-1", "local");
  const done = steps();
  const drop = done.indexOf("dropMovedThreads@local");
  assert.ok(drop > done.indexOf(`finishThreadMove@${HOST}`) && drop < done.indexOf(`abortThreadMove@${HOST}`));
  assert.deepEqual(asked.find((a) => a.type === "dropMovedThreads")!.body.threadIds, ["n-1", "n-2"]);
  assert.equal(getState().notice?.tone, "error");
});

test("a failure before anything was prepared leaves both computers alone", async () => {
  handlers["preflightRemoteThread@local"] = () => ({ type: "remoteThreadPreflight", ok: true, repos: [] });
  await moveThreadToComputer("t-1", "local");
  assert.deepEqual(steps(), [`planThreadMove@${HOST}`, `planThreadMove@${HOST}`, "preflightRemoteThread@local"]);
  assert.match(getState().notice!.lines[0]!, /no clone of app/);
});

test("stop first stops the coordinator's and its sub-thread's turns before it plans", async () => {
  await moveThreadToComputer("t-1", "local", "stop");
  const done = steps();
  assert.deepEqual(done.slice(0, 3), [`stopThread@${HOST}`, `stopThread@${HOST}`, `planThreadMove@${HOST}`]);
  assert.deepEqual(
    asked.filter((a) => a.type === "stopThread").map((a) => a.body.threadId),
    ["t-1", "t-2"],
  );
});

test("a turn under way refuses the move unless it was asked to wait or stop", async () => {
  handlers[`planThreadMove@${HOST}`] = () => refuse("The agent is on a turn", "chatUnavailable");
  await moveThreadToComputer("t-1", "local");
  assert.deepEqual(steps(), [`planThreadMove@${HOST}`]);
  assert.equal(getState().notice?.tone, "error");
});

test("an engine too old to move threads is never asked to, and the menu says why", async () => {
  Object.assign(getState(), { environments: [{ id: HOST, name: "Linux box", state: "ready", capabilities: [] }] } as unknown as Partial<State>);
  await moveThreadToComputer("t-1", "local");
  assert.deepEqual(steps(), []);
  assert.match(getState().notice!.lines[0]!, /cannot move threads yet/);
  // A thread of this computer's: the old host is listed, disabled with why; an offline one says it is offline.
  Object.assign(getState(), {
    remoteThreadHosts: {},
    environments: [
      { id: HOST, name: "Linux box", state: "ready", capabilities: [] },
      { id: "env-studio", name: "Studio Mac", state: "offline", capabilities: ["tmove1"] },
      { id: "env-new", name: "New box", state: "ready", capabilities: ["tmove1"] },
    ],
  } as unknown as Partial<State>);
  const s = getState();
  const targets = moveTargetsOf(s, s.threads.find((t) => t.id === "t-1"));
  assert.deepEqual(
    targets.map((t) => [t.id, t.disabled ?? null]),
    [
      [HOST, "Linux box runs a CommandSlate that cannot move threads yet: update it first"],
      ["env-studio", "Studio Mac is offline"],
      ["env-new", null],
    ],
  );
  // A sub-thread alone never moves: every computer is disabled, naming its coordinator.
  const sub = moveTargetsOf(s, s.threads.find((t) => t.id === "t-2"));
  assert.ok(sub.every((t) => t.disabled?.includes('move "Fix the mac build" instead')));
});
