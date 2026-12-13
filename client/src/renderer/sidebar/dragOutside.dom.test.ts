import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { INSIDE_RECENT_MS, MIN_DRAG_MS, MIN_TRAVEL_PX, watchDragOut } from "./dragOutside.ts";

/** A clock the test moves by hand. */
function clock() {
  let now = 1000;
  return { read: () => now, wait: (ms: number) => void (now += ms) };
}

const START = { clientX: 50, clientY: 50, screenX: 150, screenY: 150 };

/** A drag event of [type] on the page, entering [relatedTarget] (null: none of the page's elements), at a client point. */
function fire(type: string, init: { relatedTarget?: EventTarget | null; clientX?: number; clientY?: number; screenX?: number; screenY?: number } = {}) {
  document.body.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: null, ...init }));
}

const dropped = (dropEffect = "none") => ({ dataTransfer: { dropEffect } });

/** A drag that travels well and lasts, then leaves the window and stays out for [outFor] ms. */
function dragOut(time: ReturnType<typeof clock>, outFor: number) {
  const watch = watchDragOut(START, time.read);
  fire("dragover", { clientX: 50, clientY: 50 });
  time.wait(100);
  fire("drag", { screenX: 90, screenY: 150 });
  fire("dragover", { clientX: 2, clientY: 50 });
  fire("dragleave", { relatedTarget: null });
  time.wait(outFor);
  return watch;
}

test("a stray leave then a dragend soon after a dragover is inside: no pop-out", () => {
  const time = clock();
  const watch = watchDragOut(START, time.read);
  time.wait(200);
  fire("dragover", { clientX: 120, clientY: 50 });
  fire("dragleave", { relatedTarget: null });
  time.wait(INSIDE_RECENT_MS - 1);
  // This is the case that used to pop out: seen leaving, dropEffect none.
  assert.equal(watch.end(dropped()), null);
});

test("a short-travel drag never pops out, however long it lasts", () => {
  const time = clock();
  const watch = watchDragOut(START, time.read);
  fire("dragover", { clientX: 50 + MIN_TRAVEL_PX - 2, clientY: 50 });
  fire("drag", { screenX: 150 + MIN_TRAVEL_PX - 2, screenY: 150 });
  fire("dragleave", { relatedTarget: null });
  time.wait(200);
  assert.equal(watch.end(dropped()), null);
});

test("a quick drag never pops out, however far it went", () => {
  const time = clock();
  const watch = watchDragOut(START, time.read);
  fire("drag", { screenX: 600, screenY: 150 });
  time.wait(MIN_DRAG_MS - 1);
  assert.equal(watch.end(dropped()), null);
});

test("a drag taken by a drop target, here or in another app, does not pop out", () => {
  const time = clock();
  const watch = dragOut(time, 400);
  assert.equal(watch.end(dropped("move")), null);
});

test("a drag let go outside, with nothing taking it, goes to main with how long it was out", () => {
  const time = clock();
  const watch = dragOut(time, 400);
  assert.deepEqual(watch.end(dropped()), { outsideFor: 400 });
});

test("travel counts from the row's own drag events, whose 0,0 at the release is skipped", () => {
  const time = clock();
  const watch = watchDragOut(START, time.read);
  fire("drag", { screenX: 40, screenY: 150 });
  fire("drag", { screenX: 0, screenY: 0 });
  time.wait(300);
  // Never seen leaving (outsideFor 0): main still decides by the pointer.
  assert.deepEqual(watch.end(dropped()), { outsideFor: 0 });
});

test("a drag that left and came back is inside again", () => {
  const time = clock();
  const watch = dragOut(time, 400);
  fire("dragenter", { relatedTarget: document.body, clientX: 300, clientY: 50 });
  time.wait(INSIDE_RECENT_MS + 50);
  // Not recent enough to rule it out here; main sees the pointer inside. Without a pointer (Wayland), 0 ms out does not pop.
  assert.deepEqual(watch.end(dropped()), { outsideFor: 0 });
});

test("a stopped watch no longer listens, and ends once", () => {
  const time = clock();
  const watch = watchDragOut(START, time.read);
  assert.equal(watch.end(), null);
  fire("drag", { screenX: 900, screenY: 150 });
  time.wait(500);
  assert.equal(watch.end(dropped()), null);
});
