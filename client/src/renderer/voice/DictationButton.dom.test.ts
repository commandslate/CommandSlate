import "../test/dom.ts";

import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { l10n } from "../l10n.ts";
import { getState } from "../store.ts";
import { settle } from "../test/dom.ts";
import { DictationButton } from "./DictationButton.tsx";
import { dictation, DictationSession, useDictationSession, type DictationState } from "./dictation.ts";
import type { DictationFix } from "./problems.ts";

const v = l10n.voice;

let root: Root | null = null;
let session: DictationSession | null = null;

/** The mic with the engine put in [state], on Linux. */
async function mount(state: DictationState, message: string, fix: DictationFix, packaged = true) {
  getState().machine = { platform: "linux", home: "/home/dev", shell: "/bin/bash", pid: 1, version: "0.0.0" };
  Object.assign(dictation, { state, message, fix, packaged, owner: null });
  session = new DictationSession();
  const started: number[] = [];
  session.start = async () => void started.push(Date.now());
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(() => root!.render(createElement(DictationButton, { session: session!, onTranscript: () => {} })));
  const mic = host.querySelector<HTMLButtonElement>('[data-action="dictate"]');
  assert.ok(mic, "the mic is drawn");
  return { mic, started };
}

const panel = () => document.querySelector<HTMLElement>('[data-part="dictation-problem"]');
const action = (name: string) => document.querySelector<HTMLButtonElement>(`[data-fix-action="${name}"]`);
const click = (el: HTMLElement) => act(() => void el.dispatchEvent(new MouseEvent("click", { bubbles: true })));

afterEach(async () => {
  await act(() => root?.unmount());
  session?.release();
  root = null;
  document.body.innerHTML = "";
  Object.assign(dictation, { state: "idle", message: null, fix: null });
});

test("an unavailable mic stays clickable and says why, with how to install the runtime", async () => {
  const reason = v.runtimeMissingCheckout("tool/fetch_whisper.sh");
  const { mic, started } = await mount("unavailable", reason, "installRuntime", false);
  assert.equal(mic.disabled, false);
  assert.equal(panel(), null);

  await click(mic);
  await settle();
  assert.ok(panel(), "the popover opens");
  assert.match(panel()!.textContent ?? "", /tool\/fetch_whisper\.sh/);
  assert.doesNotMatch(panel()!.textContent ?? "", /not available on linux/);

  await click(action("installRuntime")!);
  const steps = document.querySelector('[data-part="install-steps"]');
  assert.ok(steps, "the install steps show");
  assert.equal(steps.querySelector("code")?.textContent, "tool/fetch_whisper.sh");

  await click(action("retry")!);
  assert.equal(started.length, 1, "Check again starts a take");
  assert.equal(panel(), null, "and closes the popover");
});

test("an installed app missing its runtime says reinstall", async () => {
  const { mic } = await mount("unavailable", v.runtimeMissingInstalled, "installRuntime", true);
  await click(mic);
  await click(action("installRuntime")!);
  assert.equal(document.querySelector('[data-part="install-steps"]')?.textContent, v.installStepsLinux);
});

test("a mic that will not open offers sound settings and a retry", async () => {
  const asked: string[] = [];
  const bridge = window.commandslate;
  Object.assign(window, { commandslate: { ...bridge, openSoundSettings: async (pane: string) => (asked.push(pane), false) } });
  try {
    const { mic, started } = await mount("error", v.couldNotOpenMicWhy("NotReadableError"), "soundSettings");
    assert.equal(mic.disabled, false);
    await click(mic);
    assert.match(panel()!.textContent ?? "", /NotReadableError/);

    await act(async () => {
      action("soundSettings")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await new Promise((done) => setTimeout(done, 10));
    });
    assert.deepEqual(asked, ["sound"]);
    assert.match(panel()!.textContent ?? "", new RegExp(v.noSoundSettings.slice(0, 20)), "no settings app: it says so and stays open");

    await click(action("retry")!);
    assert.equal(started.length, 1);
  } finally {
    Object.assign(window, { commandslate: bridge });
  }
});

test("under StrictMode, as the dev build runs, a field's session still starts a take", async () => {
  const held: { session?: DictationSession } = {};
  function Field() {
    held.session = useDictationSession();
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // StrictMode runs the session's effect cleanup once before keeping it.
  await act(() => root!.render(createElement(StrictMode, null, createElement(Field))));
  assert.ok(held.session);
  void held.session.start();
  assert.equal(dictation.owner, held.session, "the press reaches the engine");
  assert.equal(dictation.state, "starting");
  // No main process answers here, so the take is let go by hand.
  Object.assign(dictation, { owner: null, pending: null, cancelling: null });
});

test("a failed model download offers to download it again", async () => {
  const { mic, started } = await mount("error", v.couldNotDownloadModel("offline"), "downloadModel");
  await click(mic);
  assert.ok(action("downloadModel"));
  assert.equal(action("retry"), null);
  await click(action("downloadModel")!);
  assert.equal(started.length, 1);
});
