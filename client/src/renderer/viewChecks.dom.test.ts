import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import * as deckLayout from "./deck/_lib/layout.ts";
import type { State } from "./store.ts";

// An engine that never answers: the hub's repo read waits, which these tests do not need.
const never = () => new Promise<never>(() => {});
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (String(name).startsWith("on") ? () => () => {} : never) }),
});
const { getState, viewChecksAction, deckShown, deckBelongs } = await import("./store.ts");

const WORKSPACE = "/workspaces/acme";
// The workspace keeps its folders as the engine compares them: lower case.
const FOLDERS = ["/users/me/code/web", "/users/me/code/api"];

/** The open workspace on [view], with [deck] beside it. */
function open(view: State["view"], deck: State["deck"] = null): void {
  const patch = {
    workspaceDir: WORKSPACE,
    workspaces: [{ workspaceDir: WORKSPACE, label: "Acme", folders: FOLDERS }],
    status: { state: "ready", capabilities: ["work2", "ci1", "ci2"] },
    view,
    deck,
    deckHidden: false,
    flyout: null,
    hubFolder: null,
    threadId: view === "thread" ? "t1" : null,
  };
  Object.assign(getState(), patch as unknown as Partial<State>);
}

const front = () => deckLayout.corner(getState().deck)?.active;

for (const view of ["thread", "projects"] as const) {
  for (const folder of ["/users/me/code/api", "/Users/me/code/api"]) {
    test(`a push's View checks from ${view} for ${folder} opens the hub deck on that project's Checks`, () => {
      open(view, view === "thread" ? deckLayout.groupOf(["files", "git"], "git") : null);
      viewChecksAction(folder)!.run();
      const s = getState();
      assert.equal(s.view, "projects");
      assert.equal(s.hubFolder, "/users/me/code/api");
      assert.equal(front(), "checks");
      assert.ok(deckBelongs(s));
      assert.ok(deckShown(s));
    });
  }
}
