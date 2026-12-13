import assert from "node:assert/strict";
import { test } from "node:test";

import type { Provider } from "../../engine/wire.ts";
import { steerByHarness, steerMode, steersFor } from "./steerMode.ts";

const GROK_REASON = "Grok can not take a message mid-reply yet, so it waits for the reply to end.";

/** A provider record as an engine with `steer1` sends it, the steer fields beside what wire.ts knows. */
const provider = (id: string, name: string, steer?: string, steerReason?: string): Provider =>
  ({ id, name, installed: true, takesTurns: true, models: [], ...(steer && { steer }), ...(steerReason && { steerReason }) }) as unknown as Provider;

const PROVIDERS = [
  provider("claude", "Claude Code", "join"),
  provider("codex", "Codex", "native"),
  provider("antigravity", "Antigravity", "join"),
  provider("grok", "Grok", "none", GROK_REASON),
];

test("with steer1 each harness takes the engine's mode, and a none its reason", () => {
  const caps = ["queue1", "steer1"];
  assert.deepEqual(steerMode("claude", PROVIDERS, caps), { mode: "join" });
  assert.deepEqual(steerMode("codex", PROVIDERS, caps), { mode: "native" });
  assert.deepEqual(steerMode("antigravity", PROVIDERS, caps), { mode: "join" });
  assert.deepEqual(steerMode("grok", PROVIDERS, caps), { mode: "none", reason: GROK_REASON });
  assert.deepEqual(steerMode("pi", [provider("pi", "Pi", "interrupt")], caps), { mode: "interrupt" });
});

test("without steer1 the fields are ignored: Claude Code joins, Codex steers natively, the rest wait", () => {
  const caps = ["queue1"];
  assert.deepEqual(steerMode("claude", PROVIDERS, caps), { mode: "join" });
  assert.deepEqual(steerMode("codex", PROVIDERS, caps), { mode: "native" });
  assert.deepEqual(steerMode("antigravity", PROVIDERS, caps), { mode: "none" });
  assert.deepEqual(steerMode("grok", PROVIDERS, undefined), { mode: "none" });
});

test("with steer1 but no record, or a mode it does not know, the name decides as without it", () => {
  const caps = ["steer1"];
  assert.deepEqual(steerMode("claude", [], caps), { mode: "join" });
  assert.deepEqual(steerMode("antigravity", [provider("antigravity", "Antigravity", "teleport")], caps), { mode: "none" });
  assert.deepEqual(steerMode(undefined, PROVIDERS, caps), { mode: "none" });
});

test("a reason is kept only on none", () => {
  assert.deepEqual(steerMode("claude", [provider("claude", "Claude Code", "join", "never shown")], ["steer1"]), { mode: "join" });
  assert.deepEqual(steerMode("grok", [provider("grok", "Grok", "none", "  ")], ["steer1"]), { mode: "none" });
});

test("Steer steers where the harness joins and queues where it would interrupt; Steer, even if it interrupts, steers both", () => {
  for (const mode of ["join", "native"] as const) {
    assert.equal(steersFor("queue", mode), false);
    assert.equal(steersFor("steer", mode), true, `steer on ${mode}`);
    assert.equal(steersFor("steerAll", mode), true);
  }
  assert.equal(steersFor("queue", "interrupt"), false);
  assert.equal(steersFor("steer", "interrupt"), false, "an interrupting harness stays on queue unless picked for it");
  assert.equal(steersFor("steerAll", "interrupt"), true);
  assert.equal(steersFor(undefined, "join"), false, "nothing stored is queue");
  assert.equal(steersFor("sideways", "join"), false);
});

test("Settings groups the harnesses by how each takes a message mid-reply", () => {
  const all = [...PROVIDERS, provider("pi", "Pi", "interrupt")];
  assert.deepEqual(steerByHarness(all, ["queue1", "steer1"]), {
    joins: ["Claude Code", "Codex", "Antigravity"],
    interrupts: ["Pi"],
    waits: [{ name: "Grok", reason: GROK_REASON }],
  });
  assert.deepEqual(steerByHarness(all, ["queue1"]), { joins: ["Claude Code", "Codex"], interrupts: [], waits: [{ name: "Antigravity" }, { name: "Grok" }, { name: "Pi" }] });
});
