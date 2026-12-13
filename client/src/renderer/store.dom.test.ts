import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import { l10n } from "./l10n.ts";
import type { QueuedTurn, State } from "./store.ts";

// An engine that takes a turn and a queued one, and nothing else. The store
// reads the bridge as it loads, so this is in place before the store is.
const asked: RequestBody[] = [];
/** Why the engine refuses a message meant for the running reply; null takes it. */
let refusal: string | null = null;
const never = () => new Promise<never>(() => {});
const ask = (body: RequestBody): Promise<Answer> => {
  if (!["chatTurn", "queueTurn", "sendQueuedTurnNow"].includes(body.type)) return never();
  asked.push(body);
  if (body.type === "chatTurn" && body.now && refusal) return Promise.resolve({ ok: false, reason: refusal });
  return Promise.resolve({ ok: true, reply: { type: "ok" } });
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : never) }),
});
const { canSendQueuedNow, getState, sendNowBlocked, sendNowMode, sendToThread, steersByDefault } = await import("./store.ts");

const STEERS = ["run1", "queue1", "queue2"];
/** The same on an engine that says each harness's mode (`steer1`). */
const STEER1 = [...STEERS, "steer1"];

const GROK_REASON = "Grok can not take a message mid-reply yet, so it waits for the reply to end.";
/** The providers as an engine with `steer1` lists them; "pi" interrupts. */
const PROVIDERS = [
  { id: "claude", name: "Claude Code", steer: "join" },
  { id: "codex", name: "Codex", steer: "native" },
  { id: "antigravity", name: "Antigravity", steer: "join" },
  { id: "grok", name: "Grok", steer: "none", steerReason: GROK_REASON },
  { id: "pi", name: "Pi", steer: "interrupt" },
];

/** The open thread, mid-reply on [provider], with the engine's [capabilities] and the stored setting. */
function midReply(provider: string, capabilities: string[], sendDuringReply?: string, queued: QueuedTurn[] = []): void {
  asked.length = 0;
  refusal = null;
  const patch = {
    workspaceDir: "/workspaces/acme",
    threadId: "t1",
    threads: [{ id: "t1", provider }],
    chat: { threadId: "t1", provider, live: true, working: true, more: false, messages: [], queued },
    status: { state: "ready", capabilities },
    providers: PROVIDERS,
    settings: sendDuringReply ? { sendDuringReply } : {},
    sendError: null,
  };
  Object.assign(getState(), patch as unknown as Partial<State>);
}

test("send now follows the harness's mode, not its name, on an engine with steer1", () => {
  for (const [provider, mode] of [
    ["claude", "join"],
    ["codex", "native"],
    ["antigravity", "join"],
    ["pi", "interrupt"],
  ] as const) {
    midReply(provider, STEER1);
    assert.equal(canSendQueuedNow(getState()), true, provider);
    assert.equal(sendNowMode(getState()), mode, provider);
    assert.equal(sendNowBlocked(getState()), null, provider);
  }
  midReply("grok", STEER1);
  assert.equal(canSendQueuedNow(getState()), false);
  assert.equal(sendNowMode(getState()), "none");
  assert.equal(sendNowBlocked(getState()), GROK_REASON);
});

test("without steer1 only Claude Code and Codex take a message now, and the rest say why", () => {
  for (const provider of ["claude", "codex"]) {
    midReply(provider, STEERS);
    assert.equal(canSendQueuedNow(getState()), true, provider);
  }
  midReply("antigravity", STEERS);
  assert.equal(canSendQueuedNow(getState()), false);
  assert.equal(sendNowBlocked(getState()), l10n.steerNoHarness("Antigravity"));
  midReply("grok", STEERS);
  assert.equal(sendNowBlocked(getState()), l10n.steerNoHarness("Grok"), "no steer1, so the engine's reason is not read");
});

test("without queue1 nothing takes a message now, whatever the harness says", () => {
  for (const provider of ["claude", "codex", "antigravity"]) {
    midReply(provider, ["run1", "queue2", "steer1"]);
    assert.equal(canSendQueuedNow(getState()), false, provider);
    assert.equal(sendNowMode(getState()), "none", provider);
    assert.equal(sendNowBlocked(getState()), l10n.steerNoEngine, provider);
  }
});

test("a harness the engine gives no reason for gets a plain one", () => {
  midReply("grok", STEER1);
  getState().providers = PROVIDERS.map((p) => (p.id === "grok" ? { id: "grok", name: "Grok", steer: "none" } : p)) as unknown as State["providers"];
  assert.equal(sendNowBlocked(getState()), l10n.steerNoHarness("Grok"));
});

test("on Steer, an interrupting harness still queues on Enter; Steer, even if it interrupts, sends it", async () => {
  midReply("pi", STEER1, "steer");
  assert.equal(steersByDefault(getState()), false);
  await sendToThread("use the account id");
  assert.deepEqual(sent(), ["queueTurn"]);

  midReply("pi", STEER1, "steer");
  await sendToThread("use the account id", [], undefined, true);
  assert.deepEqual(sent(), ["chatTurn now"], "Ctrl+Enter sends it now, interrupting");

  midReply("pi", STEER1, "steerAll");
  assert.equal(steersByDefault(getState()), true);
  await sendToThread("use the account id");
  assert.deepEqual(sent(), ["chatTurn now"]);

  midReply("claude", STEER1, "steerAll");
  await sendToThread("use the account id");
  assert.deepEqual(sent(), ["chatTurn now"], "Steer, even if it interrupts, steers a joining harness too");
});

test("Antigravity steers on an engine with steer1", async () => {
  midReply("antigravity", STEER1, "steer");
  await sendToThread("use the account id");
  assert.deepEqual(sent(), ["chatTurn now"]);
});

/** What the engine was asked, in order: each request's type, with `now` where it went into the reply. */
const sent = () => asked.map((body) => (body.type === "chatTurn" && body.now ? "chatTurn now" : body.type));

test("on Queue, Enter queues and Ctrl+Enter sends the queue and then the message into the reply", async () => {
  midReply("claude", STEERS);
  assert.equal(await sendToThread("use the account id"), true);
  assert.deepEqual(sent(), ["queueTurn"]);

  midReply("claude", STEERS, "queue", [{ id: "q1", text: "run the tests", files: [] }]);
  assert.equal(await sendToThread("use the account id", [], undefined, true), true);
  assert.deepEqual(sent(), ["sendQueuedTurnNow", "chatTurn now"]);
});

test("on Steer, Enter sends the message alone into the reply and Ctrl+Enter queues it", async () => {
  for (const provider of ["claude", "codex"]) {
    midReply(provider, STEERS, "steer", [{ id: "q1", text: "run the tests", files: [] }]);
    assert.equal(await sendToThread("use the account id"), true);
    assert.deepEqual(sent(), ["chatTurn now"], provider);

    midReply(provider, STEERS, "steer");
    assert.equal(await sendToThread("use the account id", [], undefined, true), true);
    assert.deepEqual(sent(), ["queueTurn"], provider);
  }
});

test("on Steer, a chat that takes nothing mid-reply queues whichever key sent it", async () => {
  for (const other of [false, true]) {
    for (const caps of [STEERS, STEER1]) {
      midReply("grok", caps, "steer");
      await sendToThread("use the account id", [], undefined, other);
      assert.deepEqual(sent(), ["queueTurn"], "a provider that cannot be steered");
    }

    midReply("claude", ["run1", "queue2"], "steer");
    await sendToThread("use the account id", [], undefined, other);
    assert.deepEqual(sent(), ["queueTurn"], "an engine without queue1");
  }
});

test("on Steer, a slash command and a custom prompt wait for their own turn", async () => {
  midReply("claude", STEERS, "steer");
  await sendToThread("/compact");
  await sendToThread("/prompts:triage", [], { payload: "Triage the open issues" });
  await sendToThread("review", [], { command: "review" });
  assert.deepEqual(sent(), ["queueTurn", "queueTurn", "queueTurn"]);
});

test("a message the reply refuses is queued, and the composer says why", async () => {
  midReply("claude", STEERS, "steer");
  refusal = "the agent is between steps";
  assert.equal(await sendToThread("use the account id"), true);
  assert.deepEqual(sent(), ["chatTurn now", "queueTurn"]);
  assert.equal(getState().sendError, l10n.steerRefused("the agent is between steps"));
});

test("with no reply under way the message is the next turn, whatever the setting", async () => {
  midReply("claude", STEERS, "steer");
  getState().chat!.working = false;
  assert.equal(await sendToThread("use the account id"), true);
  assert.deepEqual(sent(), ["chatTurn"]);
});
