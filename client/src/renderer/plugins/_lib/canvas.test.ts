import assert from "node:assert/strict";
import { test } from "node:test";

import { CANVAS_META_POLICY, CANVAS_POLICY } from "../../../shared/canvas.ts";
import { CANVAS_MESSAGE, CanvasRate, readCanvasMessage, sendPost, type CanvasReading } from "./canvas.ts";
import { canvasDocument } from "./canvasFrame.ts";
import { CANVAS_ACTION_GAP_MS, CANVAS_SET_BURST, CANVAS_SETS_PER_SECOND, MAX_CANVAS_MESSAGE_BYTES } from "./limits.ts";

const OPEN: CanvasReading = { fromFrame: true, actions: ["pick", "game.over"], hasValue: true, userActive: true };
const msg = (m: Record<string, unknown>) => ({ type: CANVAS_MESSAGE, ...m });

test("the frame's ready, set and declared action are read", () => {
  assert.deepEqual(readCanvasMessage(msg({ kind: "ready" }), OPEN), { kind: "ready" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: { x: 1, tags: ["a"] } }), OPEN), { kind: "set", value: { x: 1, tags: ["a"] } });
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: null }), OPEN), { kind: "set", value: null });
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "pick", context: { id: 7 } }), OPEN), { kind: "action", name: "pick", context: { id: 7 } });
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "game.over" }), OPEN), { kind: "action", name: "game.over", context: {} });
});

test("a message from anywhere but the canvas's own frame is refused", () => {
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: 1 }), { ...OPEN, fromFrame: false }), { kind: "refused", reason: "source" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "ready" }), { ...OPEN, fromFrame: false }), { kind: "refused", reason: "source" });
});

test("a malformed message is refused", () => {
  const shape = { kind: "refused", reason: "shape" };
  for (const bad of [
    null,
    "set",
    42,
    [CANVAS_MESSAGE, "set"],
    { kind: "set", value: 1 },
    { type: "cs-echart", kind: "set", value: 1 },
    msg({}),
    msg({ kind: 3 }),
    msg({ kind: "eval", code: "1" }),
    msg({ kind: "ready", extra: 1 }),
    msg({ kind: "set" }),
    msg({ kind: "set", value: 1, path: "/other" }),
    msg({ kind: "action" }),
    msg({ kind: "action", name: 5 }),
    msg({ kind: "action", name: "pick", context: [1] }),
    msg({ kind: "action", name: "pick", context: "x" }),
    msg({ kind: "action", name: "pick", userMessage: "do it" }),
  ])
    assert.deepEqual(readCanvasMessage(bad, OPEN), shape, JSON.stringify(bad));
});

test("a message that is not plain JSON is refused", () => {
  for (const value of [new Date(0), new Map(), NaN, Infinity, new Uint8Array(2), { at: new Date(0) }, [() => 1]])
    assert.deepEqual(readCanvasMessage(msg({ kind: "set", value }), OPEN), { kind: "refused", reason: "json" }, String(value));
  let deep: unknown = 1;
  for (let i = 0; i < 40; i++) deep = [deep];
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: deep }), OPEN), { kind: "refused", reason: "json" });
});

test("an oversized message is refused", () => {
  const big = "x".repeat(MAX_CANVAS_MESSAGE_BYTES);
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: big }), OPEN), { kind: "refused", reason: "size" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "pick", context: { big } }), OPEN), { kind: "refused", reason: "size" });
  assert.equal(readCanvasMessage(msg({ kind: "set", value: "x".repeat(MAX_CANVAS_MESSAGE_BYTES - 100) }), OPEN).kind, "set");
});

test("an action not declared, or not from the operator's press, is refused; a set with no value bound is refused", () => {
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "delete" }), OPEN), { kind: "refused", reason: "name" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "pick" }), { ...OPEN, actions: [] }), { kind: "refused", reason: "name" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "action", name: "pick" }), { ...OPEN, userActive: false }), { kind: "refused", reason: "activation" });
  assert.deepEqual(readCanvasMessage(msg({ kind: "set", value: 1 }), { ...OPEN, hasValue: false }), { kind: "refused", reason: "noValue" });
});

test("sets are held to a burst that refills, and actions to a gap", () => {
  let t = 0;
  const rate = new CanvasRate(() => t);
  const set = { kind: "set", value: 1 } as const;
  for (let i = 0; i < CANVAS_SET_BURST; i++) assert.ok(rate.allows(set), `set ${i}`);
  assert.equal(rate.allows(set), false);
  t += 1000 / CANVAS_SETS_PER_SECOND;
  assert.ok(rate.allows(set));
  assert.equal(rate.allows(set), false);

  const action = { kind: "action", name: "pick", context: {} } as const;
  assert.ok(rate.allows(action));
  t += CANVAS_ACTION_GAP_MS - 1;
  assert.equal(rate.allows(action), false);
  t += 1;
  assert.ok(rate.allows(action));
  assert.ok(rate.allows({ kind: "ready" }));
});

test("what the plugin sends goes in as JSON, and anything else does not", () => {
  assert.deepEqual(sendPost({ score: 3 }), { type: CANVAS_MESSAGE, kind: "message", data: { score: 3 } });
  assert.deepEqual(sendPost(undefined), { type: CANVAS_MESSAGE, kind: "message", data: null });
  assert.equal(sendPost(new Date()), null);
});

test("the canvas document carries the no-network policy ahead of the plugin's HTML, and its bridge cannot be closed early", () => {
  const doc = canvasDocument("<p>hi</p><script>canvas.set(1)</script>");
  const meta = doc.indexOf(`content="${CANVAS_META_POLICY}"`);
  assert.ok(meta > 0 && meta < doc.indexOf("<p>hi</p>"));
  assert.ok(doc.indexOf("<script>") > meta);
  for (const d of ["default-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'"]) assert.ok(CANVAS_META_POLICY.includes(d), d);
  assert.ok(!/https?:|'self'|\*/.test(CANVAS_META_POLICY));
  assert.ok(CANVAS_POLICY.endsWith("sandbox allow-scripts") && !CANVAS_POLICY.includes("allow-same-origin"));
  // The bridge's own source never ends its script tag before the plugin's HTML.
  assert.equal(doc.slice(0, doc.indexOf("</head>")).match(/<\/script>/g)?.length, 1);
});
