import "../test/dom.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { adoptTitle, OPEN_AFTER, TooltipLayer, WARM_FOR } from "./Tooltip.tsx";

const button = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host.firstElementChild as HTMLElement;
};
const wait = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
const hover = (el: Element) => act(() => void el.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" })));
const shown = () => document.querySelector("[data-tooltip]")?.textContent ?? null;

let root: Root | null = null;
afterEach(async () => {
  await act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});
async function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(() => root?.render(createElement(TooltipLayer)));
}

test("an icon's title becomes its name, and the OS's tooltip goes", () => {
  const el = button(`<button title="Settings"><svg></svg></button>`);
  assert.equal(adoptTitle(el), "Settings");
  assert.equal(el.getAttribute("title"), null);
  assert.equal(el.getAttribute("aria-label"), "Settings");
  assert.equal(el.getAttribute("data-tip"), "Settings");
});

test("a title beside a name of its own becomes its description", () => {
  const el = button(`<button title="Opens the space's settings">Settings</button>`);
  adoptTitle(el);
  assert.equal(el.getAttribute("aria-label"), null);
  assert.equal(el.getAttribute("aria-description"), "Opens the space's settings");
});

test("a title set anew is taken over again, and still names the icon", () => {
  const el = button(`<button title="Pin"><svg></svg></button>`);
  adoptTitle(el);
  el.setAttribute("title", "Unpin");
  assert.equal(adoptTitle(el), "Unpin");
  assert.equal(el.getAttribute("aria-label"), "Unpin");
});

test("an empty title shows nothing", () => {
  assert.equal(adoptTitle(button(`<button title=" ">Go</button>`)), null);
});

test("a tooltip shows after a short rest, and the next one at once", async () => {
  await mount();
  const one = button(`<button title="One"><svg></svg></button>`);
  const two = button(`<button title="Two"><svg></svg></button>`);
  await hover(one);
  assert.equal(shown(), null);
  assert.equal(one.getAttribute("title"), null, "taken over at once, before the OS can show its own");
  await wait(OPEN_AFTER + 20);
  assert.equal(shown(), "One");
  await hover(two);
  assert.equal(shown(), "Two");
  await act(() => void document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  assert.equal(shown(), null);
  // Cold again once the moment has passed.
  await wait(WARM_FOR + 20);
  await hover(one);
  assert.equal(shown(), null);
});
