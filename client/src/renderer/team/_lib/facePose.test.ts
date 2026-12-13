import assert from "node:assert/strict";
import { test } from "node:test";

import { eyeShapes, faceOf, STANDARD_FACE } from "./face.ts";
import { FaceAnimator, faceSeed, pointerLook, stillFrame, type PresenceState } from "./facePose.ts";

const STATES: PresenceState[] = ["idle", "asleep", "working", "needsYou", "newReply", "error"];

test("eye scale stays 1 in every state, still and animated", () => {
  for (const state of STATES) {
    assert.equal(stillFrame(state).pose.scale, 1, `stillFrame(${state}) scale`);
    const animator = new FaceAnimator(STANDARD_FACE, faceSeed(`m-${state}`));
    animator.setState(state, 0);
    for (let t = 0; t <= 3; t += 0.1) {
      assert.equal(animator.frameAt(t, "full").pose.scale, 1, `animated ${state} at ${t}s`);
    }
  }
});

test("awake faces never blink over time, while asleep faces stay shut", () => {
  for (const state of ["idle", "working", "needsYou"] as const) {
    const animator = new FaceAnimator(STANDARD_FACE, faceSeed(`m-noblink-${state}`));
    animator.setState(state, 0);
    const baseline = animator.frameAt(0, "full").pose.open;
    assert.ok(baseline > 0.5, `${state} eyes are open`);
    for (let step = 1; step <= 400; step++) {
      const frame = animator.frameAt(step * 0.05, "full");
      assert.equal(frame.pose.open, baseline, `${state} lid changed at ${step * 0.05}s`);
    }
  }

  const asleep = new FaceAnimator(STANDARD_FACE, faceSeed("m-asleep"));
  asleep.setState("asleep", 0);
  const frame = asleep.frameAt(1, "full");
  assert.equal(frame.pose.open, 0);
  const shapes = eyeShapes(STANDARD_FACE, frame);
  assert.equal(shapes.length, 2);
  assert.equal(shapes[0]?.kind, "box");
  if (shapes[0]?.kind === "box") assert.ok(shapes[0].height < shapes[0].width * 0.3, "asleep eye is drawn shut");
});

test("older saved faces with blinkRate still load cleanly", () => {
  const loaded = faceOf({ body: "egg", tone: "vivid", eyes: "oval", blinkRate: 0.9, fidget: 0.25 });
  assert.equal(loaded.body, "egg");
  assert.equal(loaded.tone, "vivid");
  assert.equal(loaded.eyes, "oval");
  assert.equal(loaded.fidget, 0.25);
});

test("pointerLook maps centre, near, full reach, fade band and past radius", () => {
  const size = 40; // radius = max(300, 320) = 320, fullReach = 60

  // At the centre: zero look.
  assert.deepEqual(pointerLook(0, 0, size), { x: 0, y: 0 });

  // Near the centre: small pull in pointer direction.
  const near = pointerLook(10, 0, size);
  assert.ok(near !== null);
  assert.ok(near.x > 0 && near.x < 0.2, `expected tiny look near centre, got ${near.x}`);
  assert.equal(near.y, 0);

  // At full reach (1.5× size): full strength in pointer direction.
  const full = pointerLook(60, 0, size);
  assert.ok(full !== null);
  assert.ok(Math.abs(full.x - 1) < 1e-6);
  assert.equal(full.y, 0);

  // Diagonal at full reach: unit vector.
  const diag = pointerLook(60, 60, size);
  assert.ok(diag !== null);
  assert.ok(Math.abs(Math.hypot(diag.x, diag.y) - 1) < 1e-6);
  assert.ok(Math.abs(diag.x - diag.y) < 1e-6);

  // Fades smoothly towards the edge of the radius without snapping.
  const midFade = pointerLook(250, 0, size);
  const edge = pointerLook(315, 0, size);
  assert.ok(midFade !== null && edge !== null);
  assert.ok(midFade.x < 1 && midFade.x > edge.x && edge.x > 0 && edge.x < 0.05);

  // At and past the radius: null so the face returns to idle/working motion.
  assert.equal(pointerLook(320, 0, size), null);
  assert.equal(pointerLook(500, 0, size), null);

  // Large faces scale their radius to 8× size.
  const big = pointerLook(500, 0, 112); // radius = 896
  assert.ok(big !== null && big.x > 0.5);
  assert.equal(pointerLook(900, 0, 112), null);
});
