import "../../test/dom.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { act, createElement, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { diagnostics } from "../../diagnostics/diagnostics.ts";
import { ScreenBoundary, stuckAfter } from "./ScreenBoundary.tsx";

let root: Root | null = null;
let host: HTMLElement;

afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

/** A panel whose effect hands back a cleanup that is not a function, as the crash in the log did. */
function BadCleanup() {
  // @ts-expect-error -- the bug under test: React throws "is not a function" when this unmounts
  useEffect(() => 1, []);
  return createElement("p", { "data-part": "bad" }, "bad");
}

// Kept outside the screen, as the store is, so a redraw shows what the window had moved to.
let bad = true;
let show: (on: boolean) => void = () => {};
function Screen() {
  const [on, setOn] = useState(bad);
  show = (next) => {
    bad = next;
    setOn(next);
  };
  return createElement("main", { "data-part": "screen" }, on ? createElement(BadCleanup) : "fine");
}

async function mount() {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => root!.render(createElement(ScreenBoundary, null, createElement(Screen))));
}

test("a cleanup that throws on unmount redraws the screen instead of emptying the window", async () => {
  const before = diagnostics.entries.length;
  await mount();
  assert.ok(host.querySelector('[data-part="bad"]'));
  const errors = console.error;
  console.error = () => {};
  try {
    await act(() => show(false));
  } finally {
    console.error = errors;
  }
  assert.ok(host.querySelector('[data-part="screen"]'), "the screen is drawn again");
  assert.equal(host.querySelector('[data-empty="screen-broken"]'), null);
  assert.equal(diagnostics.entries.length, before + 1, "the failure is recorded");
  assert.equal(diagnostics.entries[0]!.message, "The window failed to draw");
  assert.ok(diagnostics.entries[0]!.context.component?.includes("BadCleanup"), "with the component it came from");
});

test("a screen that keeps failing stops redrawing and asks", () => {
  let failures: number[] = [];
  for (let i = 0; i < 3; i++) {
    const next = stuckAfter(failures, 1_000 + i);
    assert.equal(next.stuck, false);
    failures = next.failures;
  }
  assert.equal(stuckAfter(failures, 1_010).stuck, true);
  assert.equal(stuckAfter(failures, 60_000).stuck, false, "old failures are forgotten");
});
