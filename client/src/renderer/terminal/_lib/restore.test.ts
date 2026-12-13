import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionInfo } from "../../../engine/wire.ts";
import { deckShellPane, panelShellPane, readLayout, restoreLayout, signInPane, type TerminalLayout } from "./restore.ts";

const WS = "/ws";
let started = 0;
const pty = (sessionId: string, paneId: string, more: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId,
  key: { boardDir: WS, paneId },
  pid: 1,
  running: true,
  bufferedBytes: 0,
  startedAt: `2026-12-03T10:00:0${started++}Z`,
  label: "Terminal",
  attached: false,
  kind: "pty",
  ...more,
});
const none = new Set<string>();
const layout = (more: Partial<TerminalLayout>): TerminalLayout => ({ groups: [], names: {}, active: null, open: false, max: false, deck: {}, ...more });

test("the panel comes back as it was left: splits, names, the one on screen, open and filling the window", () => {
  const sessions = [pty("a", panelShellPane("1")), pty("b", panelShellPane("2")), pty("run", "run:t-1:dev"), pty("c", signInPane("3"))];
  const saved = layout({ groups: [["a", "b"], ["run"], ["c"]], names: { b: "server" }, active: "b", open: true, max: true });
  assert.deepEqual(restoreLayout(saved, sessions, WS, none), saved);
});

test("what the engine no longer lists leaves the layout, and its name and focus with it", () => {
  const sessions = [pty("a", panelShellPane("1"))];
  const saved = layout({ groups: [["a", "gone"], ["gone2"]], names: { gone: "x", a: "keep" }, active: "gone", open: true });
  assert.deepEqual(restoreLayout(saved, sessions, WS, none), layout({ groups: [["a"]], names: { a: "keep" }, active: "a", open: true }));
});

test("an exited run keeps its tab, with its output", () => {
  const sessions = [pty("r", "run:t-1:build", { running: false, exitCode: 0 })];
  assert.deepEqual(restoreLayout(layout({ groups: [["r"]] }), sessions, WS, none).groups, [["r"]]);
});

test("a thread's deck comes back with its shells numbered and its runs, and the one on screen", () => {
  const sessions = [pty("s1", deckShellPane("t-1", 1)), pty("run", "run:t-1:dev"), pty("s4", deckShellPane("t-1", 4))];
  const saved = layout({ deck: { "t-1": { ids: ["run", "s1", "s4"], shells: { s1: 1, s4: 4 }, active: "s4", seq: 4 } } });
  assert.deepEqual(restoreLayout(saved, sessions, WS, none).deck, saved.deck);
});

test("running shells the layout missed join after it, oldest first; deck shells by thread even where its id has dashes", () => {
  const sessions = [
    pty("late", panelShellPane("2"), { startedAt: "2026-12-03T11:00:00Z" }),
    pty("early", panelShellPane("1"), { startedAt: "2026-12-03T09:00:00Z" }),
    pty("kept", panelShellPane("0")),
    pty("d3", deckShellPane("t-abc-1", 3)),
  ];
  const out = restoreLayout(layout({ groups: [["kept"]] }), sessions, WS, none);
  assert.deepEqual(out.groups, [["kept"], ["early"], ["late"]]);
  assert.deepEqual(out.deck, { "t-abc-1": { ids: ["d3"], shells: { d3: 3 }, active: "d3", seq: 3 } });
});

test("with nothing kept, only running shells of this workspace that no tab holds come back", () => {
  const sessions = [
    pty("held", panelShellPane("1")),
    pty("exited", panelShellPane("2"), { running: false }),
    pty("elsewhere", panelShellPane("3"), { key: { boardDir: "/other", paneId: panelShellPane("3") } }),
    pty("pipe", panelShellPane("4"), { kind: "pipe" }),
    pty("run", "run:t-1:dev"),
    pty("mine", panelShellPane("5")),
  ];
  assert.deepEqual(restoreLayout(null, sessions, WS, new Set(["held"])), layout({ groups: [["mine"]], active: "mine" }));
});

test("a kept layout reads back, and junk reads as nothing", () => {
  const saved = layout({ groups: [["a"]], names: { a: "n" }, active: "a", open: true, deck: { t: { ids: ["s"], shells: { s: 1 }, active: "s", seq: 1 } } });
  assert.deepEqual(readLayout(JSON.parse(JSON.stringify(saved))), saved);
  assert.equal(readLayout("nope"), null);
  assert.equal(readLayout({ groups: "x" }), null);
});
