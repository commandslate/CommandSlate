import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { BOARD, CHAT } from "../../../.storybook/mocks/sampleBoard.ts";
import { l10n } from "../l10n.ts";
import { getState, setKeyCapturing, type State } from "../store.ts";
import { settle } from "../test/dom.ts";
import { ThreadView } from "./ThreadView.tsx";

/** Writes [patch] into the store and tells what reads it: a setter that changes nothing tells no one, so one is set and put back. */
const update = (patch: Partial<State>) => {
  Object.assign(getState(), patch);
  const capturing = getState().keyCapturing;
  setKeyCapturing(!capturing);
  setKeyCapturing(capturing);
};

test("a push to the chat leaves the composer under it alone", async () => {
  // The composer reads the Send button's title on every render it makes.
  const send = l10n.send;
  let composed = 0;
  Object.defineProperty(l10n, "send", { configurable: true, get: () => (composed++, send) });
  Object.assign(getState(), BOARD);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(() => root.render(createElement(ThreadView)));
  await settle();
  assert.ok(composed > 0, "the composer is drawn");

  const before = composed;
  let messages = CHAT.messages;
  for (let n = 1; n <= 5; n++) {
    messages = [...messages, { id: `push-${n}`, seq: 100 + n, kind: "assistant", text: `more ${n}`, at: Date.UTC(2026, 10, 20, 12, n) }];
    await act(() => update({ chat: { ...getState().chat!, messages } }));
  }
  await settle();

  assert.equal(host.querySelectorAll('[data-message="assistant"]').length, CHAT.messages.filter((m) => m.kind === "assistant").length + 5);
  assert.equal(composed, before);
  await act(() => root.unmount());
});
