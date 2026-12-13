import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement, createRef, useCallback, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type { ChatMessage } from "../../../engine/wire.ts";
import { highlights, layout, settle } from "../../test/dom.ts";
import type { Turn } from "../../turn-diffs/_lib/turns.ts";
import { FindBar } from "./FindBar.tsx";
import { Timeline, type TimelineHandle } from "./Timeline.tsx";

const ROW = 50;
layout.viewHeight = 600;
layout.rowHeight = () => ROW;

const said = (n: number, text = `message ${n}`): ChatMessage => ({ id: `m${n}`, seq: n, kind: "user", text, at: n * 1000 });
const page = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => said(from + i));

type Props = { messages: ChatMessage[]; more?: boolean; onOlder?: () => void; changes?: Turn[] };

function mount(first: Props) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const handle = createRef<TimelineHandle>();
  const draw = (p: Props) =>
    act(() => root.render(createElement(Timeline, { chatKey: "c", working: false, empty: "", steps: "expanded", more: false, handle, ...p })));
  const scroller = () => host.querySelector<HTMLElement>(".scroll")!;
  const rowTop = (id: string) => {
    const row = host.querySelector<HTMLElement>(`[data-row="${id}"]`);
    return row ? row.getBoundingClientRect().top - scroller().getBoundingClientRect().top : null;
  };
  return { host, root, handle, draw, scroller, rowTop, done: () => act(() => root.unmount()) };
}

/** As the operator does: the view moves and the scroll event follows. */
async function scrollTo(el: HTMLElement, top: number) {
  el.scrollTop = top;
  await settle();
}

test("a page that comes above the row being read leaves that row where it was", async () => {
  const view = mount({ messages: page(100, 140) });
  await view.draw({ messages: page(100, 140), more: true, onOlder: () => {} });
  await settle();
  await scrollTo(view.scroller(), 1000);
  const before = view.rowTop("m120");
  assert.notEqual(before, null);

  // The page's rows far taller than the timeline guesses before it draws them.
  layout.rowHeight = (key) => (Number(key.slice(1)) < 100 ? 3 * ROW : ROW);
  try {
    await view.draw({ messages: page(80, 140), more: true, onOlder: () => {} });
    await settle();
    assert.equal(view.rowTop("m120"), before);
  } finally {
    layout.rowHeight = () => ROW;
  }
  await view.done();
});

test("near the top it asks for one older page, and not again once that page is put above the view", async () => {
  let asked = 0;
  const onOlder = () => asked++;
  const view = mount({ messages: page(100, 140) });
  await view.draw({ messages: page(100, 140), more: true, onOlder });
  await settle();
  await scrollTo(view.scroller(), 300);
  assert.equal(asked, 1);
  const before = view.rowTop("m108");
  assert.notEqual(before, null);

  // The page arrives later, as it does from the engine.
  await view.draw({ messages: page(80, 140), more: true, onOlder });
  await settle(60);

  assert.equal(asked, 1);
  assert.equal(view.rowTop("m108"), before);
  await view.done();
});

/** A chat with find open on it, wired as the chat wires them, searching for [query]. */
async function finding(first: ChatMessage[], query: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let update: (next: (was: ChatMessage[]) => ChatMessage[]) => void = () => {};
  function Harness() {
    const [messages, setMessages] = useState(first);
    update = setMessages;
    const handle = useRef<TimelineHandle>(null);
    const within = useRef<HTMLDivElement>(null);
    // Kept from render to render, as the chat keeps it.
    const reveal = useCallback(async (id: string) => handle.current?.reveal(id) ?? null, []);
    return createElement(
      "div",
      { ref: within },
      createElement(FindBar, { within, messages, reveal, onClose: () => {} }),
      createElement(Timeline, { chatKey: "c", messages, working: false, more: false, empty: "", steps: "expanded", handle }),
    );
  }
  await act(() => root.render(createElement(Harness)));
  await settle();
  const input = host.querySelector<HTMLInputElement>('[data-action="find"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(() => {
    setValue.call(input, query);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(200);
  return {
    scroller: host.querySelector<HTMLElement>(".scroll")!,
    update: async (next: (was: ChatMessage[]) => ChatMessage[]) => {
      await act(() => update(next));
      await settle(200);
    },
    done: () => act(() => root.unmount()),
  };
}

test("find leaves the view where the operator scrolled it as the chat grows", async () => {
  const chat = await finding([...page(100, 140), said(140, "needle")], "needle");
  await scrollTo(chat.scroller, 500);
  const left = chat.scroller.scrollTop;
  assert.ok(left < 1000, `the view stays up the chat, at ${left}`);
  // More of what is being found, and more after it.
  await chat.update((was) => [...was, said(141, "needle again")]);
  await chat.update((was) => [...was, said(142)]);

  assert.equal(chat.scroller.scrollTop, left);
  await chat.done();
});

test("find paints the matches the chat gains as it grows, and keeps the one it is on painted", async () => {
  const chat = await finding([...page(100, 140), said(140, "needle")], "needle");
  const painted = (name: string) => [...(highlights.get(name) ?? [])].filter((r) => r.startContainer.isConnected).length;
  assert.equal(painted("chat-find"), 1);
  assert.equal(painted("chat-find-current"), 1);

  // The message being found is written again, and one more comes.
  await chat.update((was) => [...was.slice(0, -1), said(140, "needle, and a needle")]);
  await chat.update((was) => [...was, said(141, "needle again")]);

  assert.equal(painted("chat-find"), 3);
  assert.equal(painted("chat-find-current"), 1);
  await chat.done();
});

test("a turn's changes from a page not loaded yet wait for that page, not stack above this one", async () => {
  const turn = (n: number): Turn => ({ id: `t${n}`, number: n, endedAt: n * 1000 + 500, repos: [{ name: "app", files: 1, added: 1, removed: 0 }] });
  const changes = [turn(10), turn(20), turn(120)];
  const view = mount({ messages: page(100, 140) });
  await view.draw({ messages: page(100, 140), more: true, onOlder: () => {}, changes });
  await settle();
  const shown = () => [...view.host.querySelectorAll("[data-turn-changes]")].map((e) => e.getAttribute("data-turn-changes"));
  await scrollTo(view.scroller(), 0);
  // Only this page's own turn: none from the 40 messages before it.
  assert.deepEqual(shown(), ["t120"]);
  await view.draw({ messages: page(0, 140), more: false, onOlder: () => {}, changes });
  await settle();
  await scrollTo(view.scroller(), 0);
  assert.deepEqual(shown().slice(0, 2), ["t10", "t20"]);
  view.done();
});

test("a turn the agent woke for on its own shows its changes after its reply, not at the next message of the operator's", async () => {
  const reply = (n: number): ChatMessage => ({ id: `r${n}`, seq: n, kind: "assistant", text: `reply ${n}`, at: n * 1000 });
  const messages = [said(1), reply(2), reply(4), reply(6), said(8), reply(9)];
  const changes: Turn[] = [
    { id: "u1", number: 1, startedAt: 900, endedAt: 2500, repos: [{ name: "app", files: 1, added: 1, removed: 0 }] },
    { id: "wake-a", number: 2, startedAt: 3500, endedAt: 4500, repos: [{ name: "app", files: 1, added: 1, removed: 0 }] },
  ];
  const view = mount({ messages });
  await view.draw({ messages, changes });
  await settle();
  const order = [...view.host.querySelectorAll("[data-row]")].map((e) => e.getAttribute("data-row"));
  // Each card follows its own reply, never two in a row: the operator's turn's before the woken one begins.
  assert.deepEqual(order, ["m1", "r2", "changes-u1", "r4", "changes-wake-a", "r6", "m8", "r9"]);
  await view.done();
});
