import "./test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Answer } from "../shared/bridge.ts";
import { groupOf, groups, type Surface } from "./deck/_lib/layout.ts";
import type { State } from "./store.ts";

// A Browser an agent opens leads its strip in the deck; one the operator
// opens joins it at the end. Either way the operator's own order of the rest stays.
const SPACE = "/Users/me/workspaces/acme";
let emit: (event: unknown) => void = () => {};
Object.assign(window, {
  commandslate: new Proxy(
    {},
    {
      // No capabilities of its own: the store takes an app window's, which has the Browser panel.
      get: (_, name) =>
        name === "capabilities"
          ? undefined
          : name === "ask"
          ? () => Promise.resolve({ ok: false, reason: "not in this test" } as Answer)
          : name === "onEvent"
            ? (listener: (event: unknown) => void) => ((emit = listener), () => {})
            : String(name).startsWith("on")
              ? () => () => {}
              : () => Promise.resolve(null),
    },
  ),
});
const { getState, openInBrowser } = await import("./store.ts");

/** The open thread [threadId], its deck one strip the operator ordered themselves. */
const onThread = (threadId: string, tabs: Surface[]) =>
  Object.assign(getState(), {
    workspaceDir: SPACE,
    view: "thread",
    threadId,
    popped: [],
    deck: groupOf(tabs, tabs[0]!),
    deckHidden: false,
    flyout: null,
    windowWidth: 2400,
  } as unknown as Partial<State>);

const strip = (): Surface[] => groups(getState().deck).flatMap((g) => g.tabs);
const isPage = (t: Surface) => t === "browser" || t.startsWith("browser:");

test("the Browser an agent opens moves to the front of the deck's tabs, the operator's order of the rest kept", () => {
  onThread("t-agent", ["git", "turns", "files"]);
  emit({ type: "notice", reply: { type: "previewRequest", workspaceDir: SPACE, threadId: "t-agent", url: "http://localhost:41011/" } });
  const tabs = strip();
  assert.ok(isPage(tabs[0]!), `the Browser leads: ${tabs.join(", ")}`);
  assert.deepEqual(tabs.slice(1), ["git", "turns", "files"]);
});

test("a Browser already open, behind the operator's tabs, moves to the front when an agent opens a page in it", () => {
  onThread("t-open", ["git", "turns", "files"]);
  openInBrowser("http://localhost:41011/a", "t-open");
  const before = strip();
  assert.ok(isPage(before.at(-1)!), "the operator's Browser opened at the end");
  emit({ type: "notice", reply: { type: "previewRequest", workspaceDir: SPACE, threadId: "t-open", url: "http://localhost:41011/b" } });
  assert.deepEqual(strip(), [before.at(-1), "git", "turns", "files"]);
});

test("the Browser the operator opens reorders nothing", () => {
  onThread("t-operator", ["git", "turns", "files"]);
  openInBrowser("http://localhost:41011/", "t-operator");
  const tabs = strip();
  assert.deepEqual(tabs.slice(0, 3), ["git", "turns", "files"]);
  assert.ok(isPage(tabs[3]!), "the Browser joins at the end");
});
