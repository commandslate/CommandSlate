import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { RepoSurface } from "../shared/bridge.ts";
import * as deckLayout from "./deck/_lib/layout.ts";
import type { State } from "./store.ts";

// An engine that never answers: the hub's repo read waits, which these tests do not need.
const never = () => new Promise<never>(() => {});
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (String(name).startsWith("on") ? () => () => {} : never) }),
});
const { forWorkspace, getState, menuState } = await import("./store.ts");

const WORKSPACE = "/workspaces/acme";
const FOLDERS = ["/code/web", "/code/api"];

/** The open workspace on [view], with the engine's [capabilities] and [deck] beside it. */
function open(view: State["view"], deck: State["deck"] = null, capabilities = ["work2"]): void {
  const patch = {
    workspaceDir: WORKSPACE,
    workspaces: [{ workspaceDir: WORKSPACE, label: "Acme", folders: FOLDERS }],
    status: { state: "ready", capabilities },
    view,
    deck,
    hubFolder: null,
    threadId: view === "thread" ? "t1" : null,
  };
  Object.assign(getState(), patch as unknown as Partial<State>);
}

const tabs = () => deckLayout.groups(getState().deck).flatMap((g) => g.tabs);
const front = () => deckLayout.corner(getState().deck)?.active;

test("the menu lists the open workspace's folders by name", () => {
  open("thread");
  assert.deepEqual(menuState().repos, [
    { folder: "/code/web", name: "web" },
    { folder: "/code/api", name: "api" },
  ]);
});

test("each surface opens the Projects hub on that repo with that tab in front", () => {
  for (const surface of ["git", "checks", "prs", "files"] satisfies RepoSurface[]) {
    for (const view of ["thread", "team", "projects"] as const) {
      open(view);
      forWorkspace({ kind: "repoSurface", folder: "/code/api", surface });
      const s = getState();
      assert.equal(s.view, "projects", `${surface} from ${view}`);
      assert.equal(s.hubFolder, "/code/api", `${surface} from ${view}`);
      assert.equal(front(), surface, `${surface} from ${view}`);
    }
  }
});

test("a hub deck already open keeps its other tabs and brings the chosen one up", () => {
  open("projects", deckLayout.groupOf(["git", "files"], "git"));
  forWorkspace({ kind: "repoSurface", folder: "/code/web", surface: "prs" });
  assert.deepEqual(tabs(), ["git", "files", "prs"]);
  assert.equal(front(), "prs");

  forWorkspace({ kind: "repoSurface", folder: "/code/web", surface: "files" });
  assert.deepEqual(tabs(), ["git", "files", "prs"]);
  assert.equal(front(), "files");
});

test("an engine that cannot read a folder's deck still lands on the hub, with no deck", () => {
  open("thread", null, []);
  forWorkspace({ kind: "repoSurface", folder: "/code/api", surface: "checks" });
  assert.equal(getState().view, "projects");
  assert.equal(getState().hubFolder, null);
  assert.equal(getState().deck, null);
});
