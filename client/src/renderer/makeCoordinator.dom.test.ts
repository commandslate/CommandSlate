import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { ThreadRecord } from "../engine/wire.ts";
import { l10n } from "./l10n.ts";
import type { State } from "./store.ts";

// An engine that takes setCoordinator (or refuses it) and lists threads.
// The store reads the bridge as it loads, so this is in place before the store is.
const asked: RequestBody[] = [];
let refusal: string | null = null;
const never = () => new Promise<never>(() => {});
const ask = (body: RequestBody): Promise<Answer> => {
  if (body.type === "threads") return Promise.resolve({ ok: true, reply: { type: "threads", threads: [], working: [] } } as unknown as Answer);
  if (body.type !== "setCoordinator") return never();
  asked.push(body);
  if (refusal) return Promise.resolve({ ok: false, reason: refusal } as Answer);
  return Promise.resolve({ ok: true, reply: { type: "thread", thread: { id: body.threadId, coordinator: true } } } as unknown as Answer);
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : never) }),
});
const { canMakeCoordinator, getState, makeCoordinator } = await import("./store.ts");

const thread = (extra: Partial<ThreadRecord> = {}): ThreadRecord => ({ id: "t-1", title: "Lead", ...extra }) as ThreadRecord;

test("Make coordinator is offered on a top-level thread only, never a sub-thread", () => {
  const caps = ["mkco1"];
  assert.equal(canMakeCoordinator(thread(), caps), true);
  assert.equal(canMakeCoordinator(thread({ parentId: "t-0" }), caps), false, "sub-threads never nest");
  assert.equal(canMakeCoordinator(thread({ coordinator: true }), caps), false, "already one");
  assert.equal(canMakeCoordinator(thread({ archivedAt: "2026-01-01T00:00:00.000" }), caps), false);
  assert.equal(canMakeCoordinator(thread(), ["thr2"]), false, "an engine without mkco1");
  assert.equal(canMakeCoordinator(thread(), undefined), false);
});

test("making a thread a coordinator asks the engine and says what changes", async () => {
  Object.assign(getState(), { workspaceDir: "/workspaces/acme", notice: null } as unknown as Partial<State>);
  asked.length = 0;
  refusal = null;
  await makeCoordinator("t-1", "Lead");
  assert.deepEqual(
    asked.map((b) => ({ ...b })),
    [{ type: "setCoordinator", workspaceDir: "/workspaces/acme", threadId: "t-1" }],
  );
  assert.equal(getState().notice?.tone, "success");
  assert.deepEqual(getState().notice?.lines, [l10n.threadMadeCoordinator("Lead")]);
  assert.match(l10n.threadMadeCoordinator("Lead"), /told now.*next message.*sub-threads/);
});

test("a refused conversion says why", async () => {
  refusal = "t-2 is a sub-thread: only a top-level thread can coordinate";
  await makeCoordinator("t-2", "Sub");
  assert.equal(getState().notice?.tone, "error");
  assert.match(getState().notice?.lines[0] ?? "", /sub-thread/);
  refusal = null;
});
