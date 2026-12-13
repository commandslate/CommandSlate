import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// A paired host's confirm card (cfm2): its thread's push, pull request or
// merge, shown here named by the host and answered back to the host.
const asked: { body: RequestBody; env: string | undefined }[] = [];
const ask = (body: RequestBody, env?: string): Promise<Answer> => {
  asked.push({ body, env });
  return Promise.resolve({ ok: true, reply: { type: "ok" } } as Answer);
};
let emit: (event: unknown) => void = () => {};
const onEvent = (listener: (event: unknown) => void) => {
  emit = listener;
  return () => {};
};
Object.assign(window, {
  commandslate: new Proxy(
    {},
    { get: (_, name) => (name === "ask" ? ask : name === "onEvent" ? onEvent : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) },
  ),
});
const { getState, answerOperatorConfirm } = await import("./store.ts");

const card = { type: "operatorConfirm", requestId: "c-1", kind: "request", by: "Fix login", title: "Open a pull request", detail: ["app: fix/login"] };
const fromHost = (reply: unknown) => emit({ type: "notice", environmentId: "env-laptop", reply });

test("a host's confirm card shows here, named by the host, and the answer goes to the host", async () => {
  Object.assign(getState(), { environments: [{ id: "env-laptop", name: "Laptop", state: "ready" }], operatorConfirm: null } as unknown as Partial<State>);
  fromHost(card);
  const shown = getState().operatorConfirm;
  assert.equal(shown?.requestId, "c-1");
  assert.equal(shown?.environmentId, "env-laptop");
  assert.equal(shown?.hostName, "Laptop");

  asked.length = 0;
  await answerOperatorConfirm("c-1", true);
  assert.equal(getState().operatorConfirm, null);
  assert.deepEqual(
    asked.map((a) => [a.body, a.env]),
    [[{ type: "answerOperatorConfirm", requestId: "c-1", approve: true }, "env-laptop"]],
  );
});

test("answered on the host, its card here closes; another computer's close leaves it", () => {
  fromHost(card);
  emit({ type: "notice", environmentId: "env-desk", reply: { type: "operatorConfirmClosed", requestId: "c-1" } });
  assert.equal(getState().operatorConfirm?.requestId, "c-1", "a close from another computer is not this card's");
  fromHost({ type: "operatorConfirmClosed", requestId: "c-1" });
  assert.equal(getState().operatorConfirm, null);
});

test("this computer's own card is still answered here", async () => {
  emit({ type: "notice", reply: { ...card, requestId: "c-local" } });
  assert.equal(getState().operatorConfirm?.environmentId, undefined);
  asked.length = 0;
  await answerOperatorConfirm("c-local", false);
  assert.deepEqual(
    asked.map((a) => a.env),
    ["local"],
  );
});
