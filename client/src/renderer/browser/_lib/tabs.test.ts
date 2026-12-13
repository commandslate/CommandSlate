import assert from "node:assert/strict";
import { test } from "node:test";

import { updateTab, type TabSet } from "./tabs.ts";

const set: TabSet = { tabs: [{ id: "tab-1", url: "http://localhost:5173/", title: "Acme", favicon: "data:image/png;base64,AA" }], active: "tab-1", next: 2 };

test("an empty title or icon keeps the tab's last, so its label does not flick to the host", () => {
  assert.equal(updateTab(set, "tab-1", { title: "" }), set);
  assert.equal(updateTab(set, "tab-1", { favicon: "" }), set);
  const moved = updateTab(set, "tab-1", { url: "http://localhost:5173/docs", title: "" });
  assert.deepEqual(moved.tabs[0], { id: "tab-1", url: "http://localhost:5173/docs", title: "Acme", favicon: "data:image/png;base64,AA" });
});

test("a new title or icon replaces the last", () => {
  const titled = updateTab(set, "tab-1", { title: "Docs", favicon: "https://acme.dev/icon.png" });
  assert.equal(titled.tabs[0].title, "Docs");
  assert.equal(titled.tabs[0].favicon, "https://acme.dev/icon.png");
});

test("the same title is no change", () => {
  assert.equal(updateTab(set, "tab-1", { title: "Acme" }), set);
});
