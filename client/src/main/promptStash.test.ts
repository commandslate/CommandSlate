import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { createPromptStash, MAX_STASHED } from "./promptStash.ts";

const made: string[] = [];
const folder = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
};
after(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const draft = (text: string, more: object = {}) => ({ text, files: [], quotes: [], refs: [], ...more });
const DAYS = 24 * 60 * 60 * 1000;

test("a prompt set aside comes back whole after a restart, newest first", async () => {
  const data = folder("cs-stash-");
  const whole = { quotes: [{ source: { kind: "reply" }, text: "q", comment: "c" }], refs: [{ threadId: "t1", title: "Other" }], research: true, workspaceDir: "/w", from: "Fix login" };
  await createPromptStash(data).keep(draft("first\nline two", whole));
  await createPromptStash(data).keep(draft("second"));
  const [second, first] = await createPromptStash(data).list();
  assert.equal(second!.text, "second");
  const { id: _id, at: _at, ...kept } = first!;
  assert.deepEqual(kept, { text: "first\nline two", files: [], ...whole });
});

test("a pasted picture is copied, a file of the operator's own is named where it is, and a lost one is said", async () => {
  const data = folder("cs-stash-");
  const pasted = join(folder("commandslate-pasted-"), "shot.png");
  writeFileSync(pasted, "PNG");
  const own = join(folder("cs-own-"), "notes.txt");
  writeFileSync(own, "mine");
  const stash = createPromptStash(data);
  await stash.keep(draft("", { files: [pasted, own] }));
  rmSync(pasted);
  let [prompt] = await stash.list();
  assert.equal(readFileSync(prompt!.files[0]!, "utf8"), "PNG");
  assert.equal(prompt!.files[1], own);
  assert.equal(prompt!.missing, undefined);
  rmSync(own);
  [prompt] = await stash.list();
  assert.deepEqual(prompt!.missing, [own]);

  // Taken back, the box still names the copy: it goes only by a sweep long after.
  const copy = prompt!.files[0]!;
  assert.equal(await stash.remove(prompt!.id, false), true);
  await stash.sweep();
  assert.ok(existsSync(copy));
  await stash.sweep(Date.now() + 31 * DAYS);
  assert.ok(!existsSync(copy));
});

test("the sweep leaves the copies of a prompt still kept, however old, and removing one deletes them", async () => {
  const data = folder("cs-stash-");
  const pasted = join(folder("commandslate-pasted-"), "shot.png");
  writeFileSync(pasted, "PNG");
  const stash = createPromptStash(data);
  await stash.keep(draft("", { files: [pasted] }));
  await stash.sweep(Date.now() + 400 * DAYS);
  const [prompt] = await stash.list();
  assert.ok(existsSync(prompt!.files[0]!));
  await stash.remove(prompt!.id, true);
  assert.ok(!existsSync(prompt!.files[0]!));
  assert.equal(await stash.remove(prompt!.id, true), false);
});

test("a full stash refuses rather than drops", async () => {
  const stash = createPromptStash(folder("cs-stash-"));
  // At once, so the changes also prove they take turns.
  await Promise.all(Array.from({ length: MAX_STASHED }, (_, i) => stash.keep(draft(`p${i}`))));
  assert.equal((await stash.list()).length, MAX_STASHED);
  assert.deepEqual(await stash.keep(draft("one more")), { ok: false, why: "full" });
  const now = await stash.list();
  assert.equal(now.length, MAX_STASHED);
  assert.equal(new Set(now.map((p) => p.text)).size, MAX_STASHED);
});

test("a list that cannot be read is moved aside, never written over", async () => {
  const data = folder("cs-stash-");
  mkdirSync(join(data, "prompt-stash"));
  writeFileSync(join(data, "prompt-stash", "prompts.json"), '{"prompts": [{"text": "half');
  const stash = createPromptStash(data);
  assert.deepEqual(await stash.list(), []);
  await stash.keep(draft("new"));
  const aside = readdirSync(join(data, "prompt-stash")).find((name) => name.startsWith("prompts.unreadable-"));
  assert.match(readFileSync(join(data, "prompt-stash", aside!), "utf8"), /half/);
});
