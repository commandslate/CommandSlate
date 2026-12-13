import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// An engine that lists [saved] as the workspaces and answers defaultSpace as
// an older engine would, by making one. The store reads the bridge as it
// loads, so this is in place before the store is.
const asked: string[] = [];
let saved: unknown[] = [];
const never = () => new Promise<never>(() => {});
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push(body.type);
  if (body.type === "workspaces") return Promise.resolve({ ok: true, reply: { type: "workspaces", workspaces: saved } } as unknown as Answer);
  if (body.type === "defaultSpace") return Promise.resolve({ ok: true, reply: { type: "defaultSpace", workspace: space("/spaces/default-space", "Default space") } } as unknown as Answer);
  return never();
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : never) }),
});
const { getState, loadWorkspaces } = await import("./store.ts");

function space(workspaceDir: string, label: string) {
  return { workspaceDir, name: label, label, root: workspaceDir, folders: [] };
}

/** A fresh window on an engine that makes a Default space when asked (wsf3). */
function fresh(list: unknown[]): void {
  asked.length = 0;
  saved = list;
  Object.assign(getState(), { workspaces: [], workspacesLoaded: false, workspaceDir: null, status: { state: "ready", capabilities: ["wsf3"] } } as unknown as Partial<State>);
}

test("with no space saved the list stays empty, so the welcome shows, and no Default space is asked for", async () => {
  fresh([]);
  await loadWorkspaces();
  assert.deepEqual(getState().workspaces, []);
  assert.equal(getState().workspacesLoaded, true);
  assert.equal(getState().workspaceDir, null);
  assert.ok(!asked.includes("defaultSpace"), `asked: ${asked.join(", ")}`);
});

test("an existing Default space is listed and opened as it is", async () => {
  const kept = space("/spaces/default-space", "Default space");
  fresh([kept]);
  await loadWorkspaces();
  assert.deepEqual(getState().workspaces, [kept]);
  assert.equal(getState().workspaceDir, kept.workspaceDir);
  assert.deepEqual(asked, ["workspaces"], "nothing is made, renamed or moved");
});
