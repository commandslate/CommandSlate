import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { Answer, RequestBody } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";

// An engine that names a thread (or refuses to, as chatUnavailable), renames it and lists the
// space's threads. The store reads the bridge as it loads, so this is in place before the store is.
const asked: RequestBody[] = [];
let naming: Answer = { ok: true, reply: { type: "threadName", title: "Fresh name", kind: "feature" } } as unknown as Answer;
const never = () => new Promise<never>(() => {});
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push(body);
  if (body.type === "nameThread") return Promise.resolve(naming);
  if (body.type === "renameThread") return Promise.resolve({ ok: true, reply: { type: "thread", thread: { id: body.threadId, title: body.title } } } as unknown as Answer);
  if (body.type === "threads") return Promise.resolve({ ok: true, reply: { type: "threads", threads: [], working: [] } } as unknown as Answer);
  return never();
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : never) }),
});
const { getState } = await import("../../store.ts");
const { ThreadTitle } = await import("./ThreadTitle.tsx");

const thread = { id: "t-1", title: "Old name", provider: "claude", context: "Add rate limiting to the public API" };

async function openMenuAndRegenerate(): Promise<{ host: HTMLElement; unmount: () => Promise<void> }> {
  Object.assign(getState(), { workspaceDir: "/w", threads: [thread], status: { state: "ready", capabilities: ["name1"] }, notice: null, remoteThreadHosts: {} });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(() => root.render(createElement(ThreadTitle, { thread })));
  const title = host.querySelector<HTMLButtonElement>('[data-part="thread-title"]')!;
  assert.equal(title.getAttribute("title"), l10n.threadTitleEdit);
  await act(() => title.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 10, clientY: 10 })));
  const item = document.querySelector<HTMLButtonElement>('[data-action="regenerate-thread-title"]');
  assert.ok(item, "the menu offers Regenerate title");
  assert.ok(document.querySelector('[data-action="rename-thread-title"]'), "and Rename title");
  asked.length = 0;
  await act(async () => {
    item.click();
    await new Promise((done) => setTimeout(done, 0));
  });
  return { host, unmount: async () => act(() => root.unmount()) };
}

test("Regenerate title names the thread again from its brief and saves the name", async () => {
  naming = { ok: true, reply: { type: "threadName", title: "Fresh name", kind: "feature" } } as unknown as Answer;
  const { unmount } = await openMenuAndRegenerate();
  const name = asked.find((b) => b.type === "nameThread") as { brief: string; workspaceDir: string; provider?: string } | undefined;
  assert.deepEqual(name && { brief: name.brief, workspaceDir: name.workspaceDir, provider: name.provider }, { brief: thread.context, workspaceDir: "/w", provider: "claude" });
  const rename = asked.find((b) => b.type === "renameThread") as { threadId: string; title: string } | undefined;
  assert.deepEqual(rename && { threadId: rename.threadId, title: rename.title }, { threadId: "t-1", title: "Fresh name" });
  assert.equal(getState().notice, null);
  await unmount();
});

test("a refused name leaves the title as it was and says so quietly", async () => {
  naming = { ok: false, reason: "no name came back", code: "chatUnavailable" } as Answer;
  const { host, unmount } = await openMenuAndRegenerate();
  assert.ok(asked.some((b) => b.type === "nameThread"));
  assert.equal(asked.some((b) => b.type === "renameThread"), false, "nothing is renamed");
  assert.equal(host.querySelector('[data-part="thread-title"]')?.textContent, "Old name");
  assert.equal(host.querySelector('[data-part="thread-title"]')?.getAttribute("aria-busy"), null, "no longer busy");
  assert.equal(getState().notice?.tone, "error");
  assert.deepEqual(getState().notice?.lines, [l10n.threadRegenerateTitleFailed]);
  await unmount();
});
