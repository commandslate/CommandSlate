import "../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { InstalledPlugin } from "../../shared/plugins.ts";
import { pluginsState } from "./_lib/plugins.ts";
import { restartPlugin } from "./_lib/watchdog.ts";
import { PluginRuntimes } from "./PluginRuntimes.tsx";

const plugin: InstalledPlugin = {
  manifest: { format: "commandslate.plugin/1", id: "demo", name: "Demo", version: "1.0.0", main: ["main.js"] } as InstalledPlugin["manifest"],
  dir: "/plugins/demo",
  enabled: true,
  runs: true,
  installedAt: "2026-12-01T00:00:00.000Z",
};

test("a restart puts a new frame in place of the old one", async () => {
  const bridge = window.commandslate;
  const staged: string[] = [];
  // The main process, as far as a plugin's frame needs it.
  (window as { commandslate: unknown }).commandslate = new Proxy(bridge, {
    get: (target, name) =>
      name === "plugins"
        ? async () => [plugin]
        : name === "pluginHost"
          ? async () => ({ ok: true, value: "cs.log('hi')" })
          : name === "stagePluginDocument"
            ? async () => (staged.push("doc"), "about:blank")
            : name === "onEvent"
              ? () => () => undefined
              : (target as unknown as Record<string | symbol, unknown>)[name],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PluginRuntimes)));
    const frameNow = async () => {
      for (let i = 0; i < 50 && !host.querySelector("iframe"); i++) await act(async () => new Promise((r) => setTimeout(r, 5)));
      return host.querySelector("iframe");
    };
    const first = await frameNow();
    assert.ok(first, "the plugin runs in a frame");
    assert.equal(staged.length, 1);
    await act(async () => restartPlugin("demo"));
    const second = await frameNow();
    assert.ok(second && second !== first, "a new frame took its place");
    assert.equal(staged.length, 2, "its document was built again");
    assert.equal(pluginsState().generations.demo, 1);
  } finally {
    await act(async () => root.unmount());
    (window as { commandslate: unknown }).commandslate = bridge;
  }
});
