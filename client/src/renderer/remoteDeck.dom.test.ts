import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { SessionInfo } from "../engine/wire.ts";
import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// A stand-in for this computer's engine and a paired host's (env1). A spawn
// is answered as the test says: a new PTY, or the one already running under
// the key. Each engine lists its own sessions.
const LOCAL_SPACE = "/Users/me/workspaces/acme";
const HOST_SPACE = "/home/me/workspaces/acme-1";
const asked: { body: RequestBody; env: string | undefined }[] = [];
let spawnAnswer: "spawned" | "attached" = "spawned";
const listed: Record<string, SessionInfo[]> = { local: [], "env-laptop": [] };

const session = (sessionId: string, boardDir: string, paneId: string): SessionInfo => ({
  sessionId,
  key: { boardDir, paneId },
  pid: 1,
  running: true,
  bufferedBytes: 0,
  startedAt: "2026-12-10T00:00:00Z",
  label: "Terminal 1",
  attached: true,
  kind: "pty",
});

const ask = (body: RequestBody, env?: string): Promise<Answer> => {
  asked.push({ body, env });
  if (body.type === "spawn") {
    const s = session(env ? "s-host-1" : "s-local-1", body.key.boardDir, body.key.paneId);
    listed[env ?? "local"] = [s];
    return Promise.resolve({ ok: true, reply: { type: spawnAnswer, sessionId: s.sessionId, session: s } } as Answer);
  }
  if (body.type === "list") return Promise.resolve({ ok: true, reply: { type: "sessions", sessions: listed[env ?? "local"] ?? [] } } as Answer);
  return Promise.resolve({ ok: false, reason: "not in this test" });
};
let emit: (event: unknown) => void = () => {};
const onEvent = (listener: (event: unknown) => void) => {
  emit = listener;
  return () => {};
};
Object.assign(window, {
  commandslate: new Proxy(
    {},
    { get: (_, name) => (name === "ask" ? ask : name === "onEvent" ? onEvent : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) },
  ),
});
const { getState, newDeckShell, refreshSessions, sessionEnvironment } = await import("./store.ts");

const onThread = (threadId: string, over: Partial<State> = {}) =>
  Object.assign(getState(), {
    workspaceDir: LOCAL_SPACE,
    machine: { platform: "darwin", home: "/Users/me", shell: "/bin/zsh -l", pid: 1, version: "0" },
    view: "thread",
    threadId,
    checkouts: [],
    sendError: null,
    status: { state: "ready", capabilities: [] },
    ...over,
  } as unknown as Partial<State>);

test("a deck shell the engine already runs under its key opens as the thread's tab, not as an error", async () => {
  onThread("t-local");
  spawnAnswer = "attached";
  await newDeckShell();
  assert.equal(getState().sendError, null);
  assert.deepEqual(getState().deckTerminals["t-local"]?.ids, ["s-local-1"]);
  spawnAnswer = "spawned";
});

test("a remote thread's deck shell starts on its host, under the host's folder, in the host's shell, and lists here", async () => {
  onThread("t-remote", {
    remoteThreadHosts: { "t-remote": { environmentId: "env-laptop", workspaceDir: HOST_SPACE, hostName: "Laptop" } },
    environments: [{ id: "env-laptop", name: "Laptop", state: "ready" }],
  } as unknown as Partial<State>);
  asked.length = 0;
  await newDeckShell();

  const spawn = asked.find((a) => a.body.type === "spawn");
  assert.ok(spawn && spawn.body.type === "spawn");
  assert.equal(spawn.env, "env-laptop");
  assert.equal(spawn.body.key.boardDir, HOST_SPACE);
  assert.equal(spawn.body.hostShell, true);
  assert.notEqual(spawn.body.commandLine, "/bin/zsh -l", "this computer's shell is not the host's");

  await refreshSessions();
  const mine = getState().sessions.find((s) => s.sessionId === "s-host-1");
  assert.ok(mine, "the host's terminal is listed here");
  assert.equal(mine.key.boardDir, LOCAL_SPACE, "under this computer's folder for the space");
  assert.equal(sessionEnvironment("s-host-1"), "env-laptop", "and what is typed in it goes to the host");
  assert.deepEqual(getState().deckTerminals["t-remote"]?.ids, ["s-host-1"]);
});

test("a deck shell the host's own window opens for the thread joins its deck here, behind the tab on screen", async () => {
  Object.assign(getState(), { threads: [{ id: "t-remote", title: "Remote" }] } as unknown as Partial<State>);
  listed["env-laptop"] = [...(listed["env-laptop"] ?? []), session("s-host-2", HOST_SPACE, "deck-term-t-remote-2")];
  emit({
    type: "notice",
    environmentId: "env-laptop",
    reply: { type: "terminalStarted", workspaceDir: HOST_SPACE, threadId: "t-remote", sessionId: "s-host-2", paneId: "deck-term-t-remote-2" },
  });
  await new Promise((r) => setTimeout(r, 20));
  const tabs = getState().deckTerminals["t-remote"];
  assert.deepEqual(tabs?.ids, ["s-host-1", "s-host-2"]);
  assert.equal(tabs?.active, "s-host-1", "the tab on screen stays in front");
  assert.equal(tabs?.seq, 2, "the next shell opened here takes the number after it");
  assert.equal(sessionEnvironment("s-host-2"), "env-laptop");
});
