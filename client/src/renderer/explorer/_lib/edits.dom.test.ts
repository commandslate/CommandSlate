import "../../test/dom.ts";

import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { createElement } from "react";

import type { EditableRead, EditableSaved, TextFormat } from "../../../shared/bridge.ts";

const format: TextFormat = { encoding: "utf8", bom: false, eol: "\n" };
const SOURCE = { workspaceDir: "/w", threadId: "t", repo: "app", path: "a.ts" };
let disk: { text: string; version: string } | null = null;
let told: string[] = [];
let holdRead: Promise<void> | null = null;
const saves: { text: string; expect: string | null }[] = [];

const now = (known?: string): EditableRead =>
  !disk ? { kind: "refused", why: "missing" } : disk.version === known ? { kind: "same" } : { kind: "text", ...disk, format };
const bridge: Record<string, unknown> = {
  readEditable: async (_: unknown, known?: string) => {
    const read = now(known);
    await holdRead;
    return read;
  },
  saveEditable: async (_: unknown, text: string, expect: string | null): Promise<EditableSaved> => {
    saves.push({ text, expect });
    if ((disk?.version ?? null) !== expect) return { ok: false, why: "changed", now: now() };
    disk = { text, version: `v:${text}` };
    return { ok: true, version: disk.version };
  },
  unsavedEdits: (names: string[]) => (told = names),
};
Object.assign(window, {
  commandslate: new Proxy(bridge, { get: (target, name) => target[String(name)] ?? (String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { editFile, keepMine, rereadFile, saveFile, takeTheirs, useFileEdit, dropEdits } = await import("./edits.ts");
type OpenEdit = ReturnType<typeof useFileEdit>;

let shown: OpenEdit = { state: "reading" };
function Shows() {
  shown = useFileEdit(SOURCE, true);
  return null;
}
const text = () => {
  assert.equal(shown.state, "text");
  return shown as OpenEdit & { state: "text" };
};
const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
const root = createRoot(document.body.appendChild(document.createElement("div")));

// Its reread timer goes with it.
after(() => act(() => root.unmount()));

beforeEach(async () => {
  act(() => dropEdits(SOURCE));
  act(() => root.render(null));
  disk = { text: "one", version: "v1" };
  holdRead = null;
  saves.length = 0;
  act(() => root.render(createElement(Shows)));
  await settled();
});

test("unedited text follows the disk; edited text stays until the operator picks", async () => {
  disk = { text: "agent", version: "v2" };
  await act(() => rereadFile(SOURCE));
  assert.equal(text().text, "agent");

  act(() => editFile(SOURCE, "mine"));
  assert.deepEqual(told, ["app/a.ts"]);
  disk = { text: "agent again", version: "v3" };
  await act(() => rereadFile(SOURCE));
  assert.equal(text().text, "mine");
  assert.equal(text().conflict?.kind, "text");
  act(() => saveFile(SOURCE));
  assert.equal(saves.length, 0, "a plain save does not settle a conflict");

  act(() => keepMine(SOURCE));
  await settled();
  assert.deepEqual(saves, [{ text: "mine", expect: "v3" }]);
  assert.deepEqual(told, []);

  act(() => editFile(SOURCE, "more"));
  disk = null;
  await act(() => rereadFile(SOURCE));
  assert.equal(text().text, "more");
  act(() => keepMine(SOURCE));
  await settled();
  assert.deepEqual(saves.at(-1), { text: "more", expect: null });

  act(() => editFile(SOURCE, "x"));
  disk = { text: "theirs", version: "v9" };
  act(() => saveFile(SOURCE));
  await settled();
  assert.equal(text().text, "x", "the save found it changed, and neither is lost");
  act(() => takeTheirs(SOURCE));
  assert.equal(text().text, "theirs");
});

test("a read begun before a save does not bring the old text back, and typing while it saves stays unsaved", async () => {
  let release = () => {};
  holdRead = new Promise((done) => (release = done));
  const reread = rereadFile(SOURCE);
  act(() => editFile(SOURCE, "two"));
  act(() => saveFile(SOURCE));
  act(() => editFile(SOURCE, "two and more"));
  await settled();
  disk = { text: "two", version: "v:two" };
  release();
  await act(() => reread);
  assert.equal(text().text, "two and more");
  assert.equal(text().base, "two");
  assert.equal(text().conflict, null);
  assert.deepEqual(told, ["app/a.ts"]);
});

test("unsaved text outlives the view that showed it", async () => {
  act(() => editFile(SOURCE, "kept"));
  act(() => root.render(null));
  act(() => root.render(createElement(Shows)));
  await settled();
  assert.equal(text().text, "kept");
});
