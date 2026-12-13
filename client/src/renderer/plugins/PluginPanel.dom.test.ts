import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { l10n } from "../l10n.ts";
import { PluginPanel } from "./PluginPanel.tsx";

test("a panel whose plugin has not been read yet says so instead of drawing nothing", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(createElement(PluginPanel, { pluginId: "report", inChat: true })));
  assert.equal(host.querySelector('[data-panel="chat-plugin-report"]')?.textContent, l10n.plugins.user.panelLoading);
  await act(async () => root.unmount());
});
