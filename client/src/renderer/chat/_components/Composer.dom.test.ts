import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { getState, type QueuedTurn, type State } from "../../store.ts";
import { keepDraft } from "../_lib/drafts.ts";
import { Composer, type SendExtras } from "./Composer.tsx";

const QUEUED: QueuedTurn[] = [
  { id: "a", text: "run the tests", files: [] },
  { id: "b", text: "then update the changelog", files: [] },
];

let chats = 0;

/** The composer mid-reply on a Mac, with [typed] in its box, and what its keys asked for. */
async function mount(typed: string, queued: QueuedTurn[], canSendNow = true, keyBindings?: Record<string, string>) {
  Object.assign(getState(), { machine: { platform: "darwin" }, settings: keyBindings ? { keyBindings } : {} } as unknown as Partial<State>);
  const chatKey = `composer-test-${++chats}`;
  keepDraft(chatKey, typed);
  const calls: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSend = async (text: string, _files: string[], extras?: SendExtras) => (calls.push(`send ${text}${extras?.other ? " other" : ""}`), true);
  const queueActions = {
    onEdit: () => {},
    onSendNow: (index: number) => void calls.push(`sendNow ${index}`),
    onSendAllNow: () => void calls.push("sendAllNow"),
    canSendNow,
  };
  await act(() => root.render(createElement(Composer, { chatKey, placeholder: "", onSend, working: true, queued, queueActions })));
  const box = host.querySelector<HTMLTextAreaElement>('[data-action="compose"]')!;
  /** Presses a key in the box; answers whether the box took it. */
  const press = async (key: string, code: string, plugins: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean } = {}) => {
    const event = new window.KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true, ...plugins });
    await act(async () => void box.dispatchEvent(event));
    return event.defaultPrevented;
  };
  return { host, calls, press, unmount: () => act(() => root.unmount()) };
}

test("Enter sends, and Ctrl or Cmd with it asks for the other of queue and steer", async () => {
  const plain = await mount("use the account id", QUEUED);
  await plain.press("Enter", "Enter");
  assert.deepEqual(plain.calls, ["send use the account id"]);
  await plain.unmount();

  for (const plugins of [{ metaKey: true }, { ctrlKey: true }]) {
    const other = await mount("use the account id", QUEUED);
    await other.press("Enter", "Enter", plugins);
    assert.deepEqual(other.calls, ["send use the account id other"]);
    await other.unmount();
  }
});

test("Cmd+Enter in an empty box sends the whole queue into the reply, where the chat takes one", async () => {
  const steerable = await mount("", QUEUED);
  await steerable.press("Enter", "Enter", { metaKey: true });
  assert.deepEqual(steerable.calls, ["sendAllNow"]);
  await steerable.unmount();

  const not = await mount("", QUEUED, false);
  await not.press("Enter", "Enter", { metaKey: true });
  assert.deepEqual(not.calls, []);
  await not.unmount();
});

test("the steer-oldest chord sends only the first message the reply may take", async () => {
  const two = await mount("half typed", QUEUED);
  assert.equal(await two.press("Enter", "Enter", { metaKey: true, shiftKey: true }), true);
  assert.deepEqual(two.calls, ["sendNow 0"]);
  await two.unmount();

  // A slash command waits for its own turn: the first message after it goes.
  const behind = await mount("", [{ id: "c", text: "/compact", files: [] }, ...QUEUED]);
  await behind.press("Enter", "Enter", { metaKey: true, shiftKey: true });
  assert.deepEqual(behind.calls, ["sendNow 1"]);
  await behind.unmount();
});

test("the edit-latest chord opens the newest queued message in place", async () => {
  const two = await mount("half typed", QUEUED);
  assert.equal(await two.press("ArrowUp", "ArrowUp", { altKey: true }), true);
  const field = two.host.querySelector<HTMLTextAreaElement>('[data-field="queue-edit"]');
  assert.equal(field?.value, "then update the changelog");
  assert.equal(two.host.querySelector("[data-editing]")?.getAttribute("data-queued"), "1");
  await two.unmount();
});

test("both chords do nothing with an empty queue, and steer-oldest nothing where the chat takes none", async () => {
  const empty = await mount("half typed", []);
  assert.equal(await empty.press("ArrowUp", "ArrowUp", { altKey: true }), false);
  assert.equal(await empty.press("Enter", "Enter", { metaKey: true, shiftKey: true }), false);
  assert.deepEqual(empty.calls, []);
  await empty.unmount();

  const not = await mount("half typed", QUEUED, false);
  assert.equal(await not.press("Enter", "Enter", { metaKey: true, shiftKey: true }), false);
  assert.deepEqual(not.calls, []);
  await not.unmount();
});

test("a rebound chord answers and its default no longer does", async () => {
  const rebound = await mount("half typed", QUEUED, true, { steerOldestQueued: "alt+s", editLatestQueued: "meta+e" });
  await rebound.press("Enter", "Enter", { metaKey: true, shiftKey: true });
  await rebound.press("ArrowUp", "ArrowUp", { altKey: true });
  assert.deepEqual(rebound.calls, []);
  assert.equal(rebound.host.querySelector('[data-field="queue-edit"]'), null);

  await rebound.press("ß", "KeyS", { altKey: true });
  assert.deepEqual(rebound.calls, ["sendNow 0"]);
  await rebound.press("e", "KeyE", { metaKey: true });
  assert.ok(rebound.host.querySelector('[data-field="queue-edit"]'));
  await rebound.unmount();
});
