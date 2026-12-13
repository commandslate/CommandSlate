import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Teammate } from "../engine/wire.ts";
import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// A stand-in engine that takes every teammate turn and side question, so the
// test reads what the store asked of it: the threads a teammate's or a side
// chat's `@` referred the message to (tref2).
const asked: RequestBody[] = [];
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push(body);
  if (body.type === "teammateTurn") return Promise.resolve({ ok: true, reply: { type: "ok" } });
  if (body.type === "askSideChat") {
    const chat = { id: "sc-1", title: body.question, exchanges: [] };
    return Promise.resolve({ ok: true, reply: { type: "sideChatAsked", sideId: "side-1", exchangeId: "x-1", chat } });
  }
  return Promise.resolve({ ok: false, reason: "not in this test" });
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { askSideChat, getState, sendToTeammate } = await import("./store.ts");

const mate = { id: "mate-d", name: "Dee", role: "developer", state: "idle" } as Teammate;
const REFS = [
  { threadId: "t-1", title: "Rate limit the public API" },
  { threadId: "t-2", title: "Share types" },
];

const on = (capabilities: string[]) =>
  Object.assign(getState(), {
    workspaceDir: "/workspaces/acme",
    threadId: "t-here",
    team: [mate],
    teammateId: mate.id,
    status: { state: "ready", capabilities },
    pending: {},
    wakes: {},
  } as unknown as Partial<State>);

test("a teammate's message carries the threads its @ referred it to", async () => {
  on(["trun1", "tref1", "tref2"]);
  asked.length = 0;
  assert.equal(await sendToTeammate("Merge these into one branch", [], undefined, REFS), true);
  const turn = asked.find((body) => body.type === "teammateTurn");
  assert.ok(turn && turn.type === "teammateTurn");
  assert.equal(turn.teammateId, "mate-d");
  assert.deepEqual(turn.threadRefs, REFS);
});

test("an engine without tref2 is sent no references from a teammate's chat", async () => {
  on(["trun1", "tref1"]);
  asked.length = 0;
  await sendToTeammate("Merge these", [], undefined, REFS);
  const turn = asked.find((body) => body.type === "teammateTurn");
  assert.ok(turn && turn.type === "teammateTurn");
  assert.equal(turn.threadRefs, undefined);
});

test("a side question carries its references, and a slash command none", async () => {
  on(["side1", "side2", "tref2"]);
  asked.length = 0;
  await askSideChat("How did that thread key it?", undefined, { threadRefs: REFS });
  await askSideChat("/review", undefined, { command: "review", threadRefs: REFS });
  const [words, command] = asked.filter((body) => body.type === "askSideChat");
  assert.ok(words && words.type === "askSideChat" && command && command.type === "askSideChat");
  assert.deepEqual(words.threadRefs, REFS);
  assert.equal(command.threadRefs, undefined);
});
