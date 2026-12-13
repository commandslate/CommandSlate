// Run with `npm test` (node --test): the bubble a send shows at once, and
// what replaces it.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage } from "../../../engine/wire.ts";
import { addPending, anyInFlight, applyWake, orphanPending, reconcile, retryPending, withPending, type PendingSend } from "./pendingSends.ts";

const sent = (clientId: string, text: string, at = 1_000): PendingSend => ({ clientId, text, files: [], state: "sending", at });
const user = (id: string, text: string, at: number, turnId?: string): ChatMessage => ({ id, seq: 1, kind: "user", text, at, ...(turnId ? { turnId } : {}) });

test("the optimistic bubble is replaced by the thread's echo, not duplicated", () => {
  const pending = addPending([], sent("c-1", "hello"));
  const before = withPending([], pending);
  assert.equal(before.length, 1);
  assert.equal(before[0]!.id, "pending:c-1");
  // The engine's echo carries the client id as its turnId.
  const echo = [user("m-7", "hello", 1_200, "c-1")];
  const after = withPending(echo, pending);
  assert.deepEqual(after.map((m) => m.id), ["m-7"]);
  assert.equal(reconcile(pending, echo).length, 0);
});

test("a teammate's echo, which has no id, replaces its delivered bubble once", () => {
  let pending = addPending(addPending([], sent("a", "same")), sent("b", "same", 1_100));
  pending = [...applyWake(applyWake(pending, { state: "delivered", clientId: "a" }), { state: "delivered", clientId: "b" })];
  const one = [user("m-1", "same", 1_050)];
  assert.deepEqual(reconcile(pending, one).map((p) => p.clientId), ["b"]);
  const two = [...one, user("m-2", "same", 1_150)];
  assert.equal(reconcile(pending, two).length, 0);
});

test("a bubble not yet delivered is never matched by words alone", () => {
  const pending = addPending([], sent("c", "hi"));
  assert.equal(reconcile(pending, [user("old", "hi", 5_000)]).length, 1);
});

test("Retry resends a not-sent message once", () => {
  let pending: readonly PendingSend[] = addPending([], sent("c", "go"));
  pending = applyWake(pending, { state: "failed", clientId: "c", reason: "Codex isn't installed on this computer.", reasonKind: "cliMissing" });
  assert.equal(pending[0]!.state, "failed");
  assert.equal(pending[0]!.reason, "Codex isn't installed on this computer.");
  const first = retryPending(pending, "c");
  assert.equal(first.send?.clientId, "c");
  assert.equal(first.list[0]!.state, "sending");
  assert.equal(first.list[0]!.reason, undefined);
  // A second press while it is on its way sends nothing.
  const second = retryPending(first.list, "c");
  assert.equal(second.send, undefined);
  assert.equal(second.list, first.list);
});

test("after a reconnect, a send still on its way is Not sent unless its echo is in", () => {
  let pending: readonly PendingSend[] = addPending(addPending(addPending([], sent("a", "one")), sent("b", "two")), sent("c", "three"));
  pending = applyWake(pending, { state: "waking", clientId: "b" });
  pending = applyWake(pending, { state: "delivered", clientId: "c" });
  assert.equal(anyInFlight(pending), true);
  // "a" was delivered while the window was away: the transcript has its echo.
  const shown = reconcile(pending, [user("m-1", "one", 1_100, "a")]);
  const after = orphanPending(shown, "lost");
  assert.deepEqual(after.map((p) => [p.clientId, p.state]), [["b", "failed"], ["c", "delivered"]]);
  assert.equal(after[0]!.reason, "lost");
  assert.equal(after[0]!.reasonKind, "lost");
  assert.equal(anyInFlight(after), false);
  // Nothing on its way: the same array.
  assert.equal(orphanPending(after, "lost"), after);
  // Retry is offered for the lost one, and a late delivery still clears it.
  assert.equal(retryPending(after, "b").send?.clientId, "b");
  assert.equal(applyWake(after, { state: "delivered", clientId: "b" })[0]!.state, "delivered");
});

test("an echo that came in before the send's reply is matched once the send is delivered", () => {
  // A teammate's echo carries no id: while the send is "sending" it stays a bubble beside the echo...
  const pending = addPending([], sent("c", "hey", 2_000));
  const echo = [user("m-3", "hey", 2_050)];
  assert.equal(reconcile(pending, echo).length, 1);
  // ...and the reply's "delivered" lets the same messages settle it.
  assert.equal(reconcile(applyWake(pending, { state: "delivered", clientId: "c" }), echo).length, 0);
});

test("wake notices move a send forward and never back", () => {
  let pending: readonly PendingSend[] = addPending([], sent("c", "x"));
  pending = applyWake(pending, { state: "waking", clientId: "c" });
  assert.equal(pending[0]!.state, "waking");
  pending = applyWake(pending, { state: "delivered", clientId: "c" });
  const same = applyWake(pending, { state: "waking", clientId: "c" });
  assert.equal(same, pending);
  assert.equal(applyWake(pending, { state: "waking", clientId: "other" }), pending);
});
