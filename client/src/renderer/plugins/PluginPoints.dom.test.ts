// A plugin's dialogs, prompts, menu items, composer buttons and slash
// commands end to end: the frame's real SDK script talking to the real host
// runtime, with the dialogs drawn by HostPrompts.
import "../test/dom.ts";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { manifestProblem, type PluginManifest } from "../../shared/plugins.ts";
import { mountComposer, type ComposerHandle } from "./_lib/composers.ts";
import { pressComposerButton, runSlash } from "./_lib/composerPoints.ts";
import { putPlugins } from "./_lib/plugins.ts";
import { chooseMenuItem, chooseRowAction, menuGroups, type MenuTarget } from "./_lib/points.ts";
import { askPlugin, attachFrame, detachFrame, emitTo } from "./_lib/runtime.ts";
import { sandboxDocument } from "./_lib/sdk.ts";
import { HostPrompts } from "./PluginRuntimes.tsx";

const manifest = (id: string, threads?: "read"): PluginManifest => ({
  format: "commandslate.plugin/1",
  id,
  name: id === "demo" ? "Demo" : id,
  version: "1.0.0",
  main: ["main.js"],
  permissions: threads ? { threads } : undefined,
  contributes: {
    commands: [{ id: "ask", title: "Ask" }],
    menus: [{ id: "look", title: "Look", where: ["thread", "message", "file", "repo", "teammate", "terminal"] }],
    rowActions: [{ id: "pin", title: "Pin", icon: "pin" }],
    composer: [{ id: "sign", title: "Sign", icon: "pen" }],
    slashCommands: [{ name: "standup", description: "Writes a standup" }],
  },
});

/**
 * Runs [code] as plugin [m]'s logic in a stand-in frame: the SDK's own
 * script, its messages posted through the host window as a frame's are.
 * [report] is a function the plugin's code can call to tell the test.
 */
function runPlugin(m: PluginManifest, code: string) {
  const source = /<script>([\s\S]*?)<\/script>/.exec(sandboxDocument([]))![1]!;
  const heard: unknown[] = [];
  let onMessage: ((e: { source: unknown; data: unknown }) => void) | null = null;
  const frameWindow = { postMessage: (data: unknown) => void setTimeout(() => onMessage?.({ source: parent, data })) } as unknown as Window;
  const parent = { postMessage: (data: unknown) => void setTimeout(() => window.dispatchEvent(new MessageEvent("message", { data, source: frameWindow as never }))) };
  const sdk: Record<string, unknown> = {
    parent,
    addEventListener: (type: string, fn: typeof onMessage) => void (type === "message" && (onMessage = fn)),
  };
  new Function("window", source)(sdk);
  new Function("cs", "report", code)(sdk.cs, (v: unknown) => void heard.push(v));  attachFrame(m.id, m, frameWindow);
  return { heard, frameWindow };
}

const settle = (ms = 10) => act(async () => new Promise((r) => setTimeout(r, ms)));

/** Waits until [pick] finds something. */
async function until<T>(pick: () => T | null | undefined, what: string): Promise<T> {
  for (let i = 0; i < 100; i++) {
    const found = pick();
    if (found) return found;
    await settle(5);
  }
  throw new Error(`never saw ${what}`);
}

async function withPrompts(run: () => Promise<void>) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(HostPrompts)));
    await run();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
}

const dialogEl = () => document.querySelector<HTMLElement>('[role="dialog"]');
const click = (el: Element) => act(async () => void (el as HTMLElement).click());

const ASKS = `
cs.on("command", async () => {
  const d = cs.ui.dialog({
    title: "Name it",
    components: [
      { id: "root", component: "Column", children: ["name"] },
      { id: "name", component: "TextField", label: "Name", value: { path: "/name" } },
    ],
    data: { name: "" },
    submitLabel: "Save",
    actions: [{ name: "later", label: "Later" }],
    validate: (data) => (data.name ? null : "A name, please"),
  });
  report({ opened: d.id });
  cs.on("later-data", (v) => d.data(v));
  report(await d);
});
`;

test("a dialog opened from a palette command, with no page open, gives back what was typed", async () => {
  const m = manifest("demo");
  putPlugins({ installed: [{ manifest: m, dir: "/p/demo", enabled: true, runs: true, installedAt: "" }] });
  const plugin = runPlugin(m, ASKS);
  await withPrompts(async () => {
    emitTo("demo", "command", { command: "ask" });
    const box = await until(dialogEl, "the dialog");
    assert.match(box.textContent ?? "", /Name it/);
    assert.match(box.textContent ?? "", /From Demo/, "it names the plugin");
    // Empty, the plugin's check keeps it open and says why.
    await click(await until(() => box.querySelector('[data-action="dialog-submit"]'), "Save"));
    await until(() => box.querySelector('[role="alert"]')?.textContent?.includes("A name, please"), "the check's line");
    assert.ok(dialogEl(), "still open");
    // The plugin writes the data model while it is up; Save gives it back.
    emitTo("demo", "later-data", { name: "Ada" });
    await settle(30);
    await click(box.querySelector('[data-action="dialog-submit"]')!);
    const result = await until(() => plugin.heard.find((h) => (h as { action?: string }).action), "the result");
    assert.deepEqual(result, { action: "submit", data: { name: "Ada" } });
    assert.equal(dialogEl(), null, "it closed");

    // Esc cancels, with the data as left.
    emitTo("demo", "command", { command: "ask" });
    const again = await until(dialogEl, "the second dialog");
    await act(async () => void again.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await until(() => plugin.heard.filter((h) => (h as { action?: string }).action).length === 2, "the cancel");
    assert.equal((plugin.heard.at(-1) as { action: string }).action, "cancel");

    // A foot action closes it with its name.
    emitTo("demo", "command", { command: "ask" });
    const third = await until(dialogEl, "the third dialog");
    await click(await until(() => third.querySelector('[data-action="dialog-later"]'), "Later"));
    await until(() => plugin.heard.filter((h) => (h as { action?: string }).action).length === 3, "the action");
    assert.equal((plugin.heard.at(-1) as { action: string }).action, "later");
  });
  detachFrame("demo", plugin.frameWindow);
});

test("a dialog closes when its plugin stops, and a prompt answers what was typed or null", async () => {
  const m = manifest("demo2");
  const plugin = runPlugin(
    m,
    `
    cs.on("open", () => cs.ui.dialog({ title: "Stays?", components: [{ id: "root", component: "Text", text: "hi" }] }).then(report));
    cs.on("ask", async () => report({ typed: await cs.ui.prompt({ title: "Rename", label: "Title", value: "Old" }) }));
  `,
  );
  await withPrompts(async () => {
    emitTo("demo2", "ask", null);
    const box = await until(dialogEl, "the prompt");
    const field = await until(() => box.querySelector<HTMLInputElement>('[data-action="prompt-value"]'), "its field");
    assert.equal(field.value, "Old");
    await click(box.querySelector('[data-action="prompt-ok"]')!);
    await until(() => plugin.heard.length === 1, "the answer");
    assert.deepEqual(plugin.heard[0], { typed: "Old" });

    emitTo("demo2", "ask", null);
    await click(await until(() => dialogEl()?.querySelector('[data-action="prompt-cancel"]'), "Cancel"));
    await until(() => plugin.heard.length === 2, "the cancel");
    assert.deepEqual(plugin.heard[1], { typed: null });

    emitTo("demo2", "open", null);
    await until(dialogEl, "the dialog");
    // The frame goes (a crash, a disable): its dialog goes with it.
    await act(async () => detachFrame("demo2", plugin.frameWindow));
    await settle(20);
    assert.equal(dialogEl(), null);
  });
});

test("menu items, row actions and composer buttons send the target the plugin may see", async () => {
  const blind = manifest("blind");
  const reader = manifest("reader", "read");
  putPlugins({
    installed: [
      { manifest: blind, dir: "/p/blind", enabled: true, runs: true, installedAt: "" },
      { manifest: reader, dir: "/p/reader", enabled: true, runs: true, installedAt: "" },
    ],
    stalled: {},
  });
  const listen = `for (const e of ["menu", "rowAction", "composer"]) cs.on(e, (p) => report({ event: e, ...p }));`;
  const a = runPlugin(blind, listen);
  const b = runPlugin(reader, listen);
  const message: MenuTarget = { kind: "message", threadId: "t1", messageId: "m1", role: "user", text: "secret plan" };
  for (const group of menuGroups({ installed: [{ manifest: blind, dir: "", enabled: true, runs: true, installedAt: "" }, { manifest: reader, dir: "", enabled: true, runs: true, installedAt: "" }], stalled: {} }, "message", message)) {
    await chooseMenuItem(group, "look", "message");
  }
  const file: MenuTarget = { kind: "file", path: "app/src/a.ts", repo: "app" };
  for (const group of menuGroups({ installed: [{ manifest: blind, dir: "", enabled: true, runs: true, installedAt: "" }], stalled: {} }, "file", file)) await chooseMenuItem(group, "look", "file");
  chooseRowAction({ installed: [{ manifest: reader, dir: "", enabled: true, runs: true, installedAt: "" }] }, { plugin: "reader", name: "reader", action: { id: "pin", title: "Pin", icon: "pin" } }, { kind: "thread", id: "t9", title: "T", branch: "b", repos: ["app"] });
  await until(() => a.heard.length === 2 && b.heard.length === 2, "the events");
  assert.deepEqual(a.heard[0], { event: "menu", id: "look", where: "message", target: { kind: "message", threadId: "t1", messageId: "m1", role: "user" } });
  assert.deepEqual(b.heard[0], { event: "menu", id: "look", where: "message", target: { kind: "message", threadId: "t1", messageId: "m1", role: "user", text: "secret plan", capped: false } });
  assert.deepEqual(a.heard[1], { event: "menu", id: "look", where: "file", target: file });
  assert.deepEqual(b.heard[1], { event: "rowAction", id: "pin", where: "thread", target: { kind: "thread", id: "t9", title: "T", branch: "b", repos: ["app"] } });

  // A composer button: the box's words go only to a plugin that may read threads.
  const mounted = mountComposer({ chatKey: () => "t1", target: () => "thread:t1", insert: () => undefined, replace: () => undefined, send: async () => true });
  pressComposerButton({ installed: [{ manifest: blind, dir: "", enabled: true, runs: true, installedAt: "" }] }, { plugin: "blind", name: "blind", button: { id: "sign", title: "Sign", icon: "pen" } }, "thread:t1", mounted.id, "draft words");
  pressComposerButton({ installed: [{ manifest: reader, dir: "", enabled: true, runs: true, installedAt: "" }] }, { plugin: "reader", name: "reader", button: { id: "sign", title: "Sign", icon: "pen" } }, "thread:t1", mounted.id, "draft words");
  await until(() => a.heard.length === 3 && b.heard.length === 3, "the composer events");
  const blindPress = a.heard[2] as Record<string, unknown>;
  assert.equal(blindPress.event, "composer");
  assert.equal(blindPress.where, "thread");
  assert.equal(blindPress.text, undefined);
  assert.match(String(blindPress.composer), /^c\d+$/);
  assert.equal((b.heard[2] as Record<string, unknown>).text, "draft words");
  mounted.unmount();
  detachFrame("blind", a.frameWindow);
  detachFrame("reader", b.frameWindow);
});

const EXAMPLE = new URL("../../../../docs/plugins/examples/standup/", import.meta.url);

test("the Standup example: a form from the palette, a note from a menu, and /standup in the box", async () => {
  const m = JSON.parse(readFileSync(new URL("plugin.json", EXAMPLE), "utf8")) as PluginManifest;
  assert.equal(manifestProblem(m), null, "its manifest installs");
  const row = { manifest: m, dir: "/p/standup", enabled: true, runs: true, installedAt: "" };
  putPlugins({ installed: [row], stalled: {} });
  const plugin = runPlugin(m, readFileSync(new URL("main.js", EXAMPLE), "utf8"));
  const done: string[] = [];
  const mounted = mountComposer({ chatKey: () => "t1", target: () => "thread:t1", insert: (t) => void done.push(`insert ${t}`), replace: (t) => void done.push(`replace ${t}`), send: async () => true });
  const entry = { plugin: "standup", name: "Standup", command: m.contributes!.slashCommands![0]! };
  await withPrompts(async () => {
    // A note from a message's menu goes into the form's Yesterday.
    const [group] = menuGroups({ installed: [row], stalled: {} }, "message", { kind: "message", threadId: "t1", messageId: "m1", role: "assistant", text: "Fixed the login loop" });
    await chooseMenuItem(group!, "note", "message");
    await settle(20);

    // No standup yet: /standup asks for it in a dialog, then fills the same box.
    assert.deepEqual(await runSlash({ installed: [row] }, entry, "", "thread:t1", mounted.id), { op: "none" });
    const box = await until(dialogEl, "the standup form");
    const fields = [...box.querySelectorAll("input")];
    assert.equal(fields[0]!.value, '"Fixed the login loop"');
    await click(box.querySelector('[data-action="dialog-submit"]')!);
    await until(() => box.querySelector('[role="alert"]'), "the check: today is empty");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(fields[1], "Ship the fix");
      fields[1]!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle(30);
    await click(box.querySelector('[data-action="dialog-submit"]')!);
    await until(() => done.length === 1, "the box filled");
    assert.equal(done[0], 'replace Yesterday: "Fixed the login loop"\nToday: Ship the fix\nBlockers: none');

    // Now there is one, the composer's button puts it in at the caret.
    pressComposerButton({ installed: [row] }, { plugin: "standup", name: "Standup", button: m.contributes!.composer![0]! }, "thread:t1", mounted.id, "");
    await until(() => done.length === 2, "the insert");
    assert.match(done[1]!, /^insert Yesterday: .*\nToday: Ship the fix/);
  });
  mounted.unmount();
  detachFrame("standup", plugin.frameWindow);
});

test("a slash command's answer says what the box does, cs.composer writes in the box that asked, and silence times out", async () => {
  const m = manifest("slashy");
  putPlugins({ installed: [{ manifest: m, dir: "/p/slashy", enabled: true, runs: true, installedAt: "" }], stalled: {} });
  const plugin = runPlugin(
    m,
    `
    cs.on("slash", async (p) => {
      report(p);
      if (p.args === "edit") { await cs.composer.insert("typed by plugin", { composer: p.composer }); return null; }
      if (p.args === "send") return { send: "Standup: all good" };
      if (p.args === "quiet") return new Promise(() => {});
      if (p.args === "boom") throw new Error("no standup today");
      return { replace: "Yesterday: … Today: …" };
    });
  `,
  );
  const done: string[] = [];
  const handle: ComposerHandle = {
    chatKey: () => "t1",
    target: () => "thread:t1",
    insert: (t) => void done.push(`insert ${t}`),
    replace: (t) => void done.push(`replace ${t}`),
    send: async (t) => (done.push(`send ${t}`), true),
  };
  const mounted = mountComposer(handle);
  const entry = { plugin: "slashy", name: "slashy", command: { name: "standup", description: "x" } };
  assert.deepEqual(await runSlash({ installed: [{ manifest: m, dir: "", enabled: true, runs: true, installedAt: "" }] }, entry, "", "thread:t1", mounted.id), { op: "replace", text: "Yesterday: … Today: …" });
  assert.deepEqual(await runSlash({ installed: [{ manifest: m, dir: "", enabled: true, runs: true, installedAt: "" }] }, entry, "send", "thread:t1", mounted.id), { op: "send", text: "Standup: all good" });
  assert.deepEqual(await runSlash({ installed: [{ manifest: m, dir: "", enabled: true, runs: true, installedAt: "" }] }, entry, "edit", "thread:t1", mounted.id), { op: "none" });
  await until(() => done.length === 1, "the plugin's write");
  assert.deepEqual(done, ["insert typed by plugin"]);
  const first = plugin.heard[0] as Record<string, unknown>;
  assert.equal(first.name, "standup");
  assert.equal(first.where, "thread");
  // A listener that throws refuses it, so the composer leaves the box alone.
  await assert.rejects(runSlash({ installed: [{ manifest: m, dir: "", enabled: true, runs: true, installedAt: "" }] }, entry, "boom", "thread:t1", mounted.id), /no standup today/);
  // Unanswered, the ask is given up on (the composer waits SLASH_MS; here a short wait stands in).
  await assert.rejects(askPlugin("slashy", "slash", (rid) => ({ rid, payload: { name: "standup", args: "quiet", where: "thread", target: null, composer: "" } }), 50), /did not answer in time/);
  mounted.unmount();
  detachFrame("slashy", plugin.frameWindow);
  await assert.rejects(runSlash({ installed: [{ manifest: m, dir: "", enabled: true, runs: true, installedAt: "" }] }, entry, "", "thread:t1", mounted.id), /isn't running/);
});
