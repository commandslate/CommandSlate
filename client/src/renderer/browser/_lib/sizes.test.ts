import assert from "node:assert/strict";
import { test } from "node:test";

import { frameCapFor, FROZEN } from "./frameCap.ts";
import { addFrame, boundsOf, defaultFrames, fitView, FRAME_GAP, inView, LABEL_HEIGHT, layoutFrames, MAX_FRAMES, parseSize, parseSizes, pickFrame, removeFrame, zoomAt } from "./sizes.ts";

test("an agent's tools work on the first frame unless frame names another, by id or size", () => {
  const { frames } = defaultFrames();
  const id = (asked: unknown) => {
    const picked = pickFrame(frames, asked);
    return "frame" in picked ? picked.frame.id : picked.error;
  };
  assert.equal(id(undefined), "frame-1");
  assert.equal(id("  "), "frame-1");
  assert.equal(id("frame-3"), "frame-3");
  assert.equal(id("Desktop"), "frame-4");
  assert.equal(id(" tablet "), "frame-2");
  assert.equal(id("1280x800"), "frame-3");
  const missing = id("watch");
  assert.match(missing, /no frame "watch"/);
  assert.ok(missing.includes("frame-1 (phone, 390x844)"), missing);
  assert.match(id(2), /as a string/);
  const none = pickFrame([], undefined);
  assert.ok("error" in none && /no frames/.test(none.error));
});

const listOf = (sizes: unknown[]) => {
  const parsed = parseSizes(sizes);
  assert.ok("list" in parsed, "error" in parsed ? parsed.error : "");
  return parsed.list;
};

test("presets and WxH parse to their CSS sizes, named as the agent gets them back", () => {
  assert.deepEqual(parseSize("phone"), { width: 390, height: 844, size: "phone" });
  assert.deepEqual(parseSize("Phone-Small"), { width: 320, height: 568, size: "phone_small" });
  assert.deepEqual(parseSize("800x600"), { width: 800, height: 600, size: "800x600" });
  assert.deepEqual(parseSize(" 1024 × 768 "), { width: 1024, height: 768, size: "1024x768" });
});

test("an unknown size, fit, a size out of range or not a string is refused with a sentence", () => {
  const unknown = parseSize("watch");
  assert.ok("error" in unknown && unknown.error.includes('"watch" is not a size') && unknown.error.includes('"phone"') && !unknown.error.includes('"fit"'));
  assert.ok("error" in parseSize("fit"));
  assert.ok("error" in parseSize("100x100"));
  assert.ok("error" in parseSize(390));
  assert.ok("error" in parseSize(""));
});

test("a sizes list keeps its order and numbers its frames", () => {
  const list = listOf(["phone", "tablet", "1000x700"]);
  assert.deepEqual(
    list.frames.map((f) => [f.id, f.size]),
    [
      ["frame-1", "phone"],
      ["frame-2", "tablet"],
      ["frame-3", "1000x700"],
    ],
  );
  assert.equal(list.next, 4);
  assert.deepEqual(
    defaultFrames().frames.map((f) => f.size),
    ["phone", "tablet", "laptop", "desktop"],
  );
});

test("a sizes list is capped at six, never empty, and names the first size it cannot read", () => {
  const seven = parseSizes(["phone", "phone", "phone", "phone", "phone", "phone", "phone"]);
  assert.ok("error" in seven && seven.error.includes("At most 6"));
  assert.ok("list" in parseSizes(Array(MAX_FRAMES).fill("tablet")));
  assert.ok("error" in parseSizes([]));
  assert.ok("error" in parseSizes("phone"));
  const bad = parseSizes(["phone", "huge"]);
  assert.ok("error" in bad && bad.error.includes('"huge"'));
});

test("frames are added up to the cap, and removed without reusing ids or emptying the canvas", () => {
  let list = listOf(["phone"]);
  for (let i = 1; i < MAX_FRAMES; i++) {
    const added = addFrame(list, "laptop");
    assert.ok("list" in added);
    list = added.list;
  }
  const full = addFrame(list, "tablet");
  assert.ok("error" in full && full.error.includes("remove one first"));
  list = removeFrame(list, "frame-2");
  assert.equal(list.frames.length, MAX_FRAMES - 1);
  const again = addFrame(list, "tablet");
  assert.ok("list" in again);
  assert.equal(again.list.frames.at(-1)?.id, `frame-${MAX_FRAMES + 1}`);
  const one = listOf(["phone"]);
  assert.equal(removeFrame(one, "frame-1"), one);
  assert.equal(removeFrame(list, "frame-99"), list);
});

test("frames sit in one row under their labels, and fit shows them all centred, never above 1:1", () => {
  const placed = layoutFrames(listOf(["phone", "tablet"]).frames);
  assert.deepEqual(
    placed.map((p) => [p.x, p.y]),
    [
      [0, LABEL_HEIGHT],
      [390 + FRAME_GAP, LABEL_HEIGHT],
    ],
  );
  const bounds = boundsOf(placed);
  assert.deepEqual(bounds, { x: 0, y: 0, width: 390 + FRAME_GAP + 768, height: LABEL_HEIGHT + 1024 });
  const view = fitView(bounds, 1000, 600, 20);
  assert.ok(view.zoom < 1);
  // Centred: equal room each side along the axis with room to spare.
  assert.ok(Math.abs(view.x - (1000 - bounds.width * view.zoom - view.x)) < 1e-6);
  assert.equal(fitView({ x: 0, y: 0, width: 100, height: 100 }, 1000, 1000).zoom, 1);
});

test("zoom keeps the point under the pointer still, within its limits", () => {
  const view = { x: 10, y: 20, zoom: 0.5 };
  const zoomed = zoomAt(view, 2, { x: 110, y: 120 });
  assert.equal(zoomed.zoom, 1);
  // Canvas point under (110, 120) before and after.
  assert.deepEqual([(110 - view.x) / view.zoom, (120 - view.y) / view.zoom], [(110 - zoomed.x) / zoomed.zoom, (120 - zoomed.y) / zoomed.zoom]);
  assert.equal(zoomAt(view, 100, { x: 0, y: 0 }).zoom, 2);
  assert.equal(zoomAt(view, 0.0001, { x: 0, y: 0 }).zoom, 0.05);
});

test("a frame panned off the screen is out of view, and is frozen", () => {
  const [phone] = layoutFrames(listOf(["phone"]).frames);
  assert.equal(inView(phone!, { x: 0, y: 0, zoom: 1 }, 500, 500), true);
  assert.equal(inView(phone!, { x: -1000, y: 0, zoom: 1 }, 500, 500), false);
  assert.equal(inView(phone!, { x: 0, y: 600, zoom: 1 }, 500, 500), false);
  assert.equal(frameCapFor(false, false), FROZEN);
  assert.equal(frameCapFor(true, false), FROZEN);
  assert.equal(frameCapFor(true), null);
});
