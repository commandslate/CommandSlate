import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Answer, EditableRead, RequestBody, TextFormat } from "../shared/bridge.ts";
import { MAX_EDIT_BYTES, partsOf, readHostText, readText, saveHostText, saveText } from "./checkoutText.ts";

const UTF8: TextFormat = { encoding: "utf8", bom: false, eol: "\n" };
const posix = process.platform !== "win32";
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function checkout(t: TestContext): Promise<{ root: string; outside: string }> {
  const outside = await mkdtemp(join(tmpdir(), "cs-edit-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const root = join(outside, "repo");
  await mkdir(join(root, ".git"), { recursive: true });
  await writeFile(join(root, ".git", "config"), "[core]\n");
  return { root, outside };
}

const text = (read: EditableRead) => {
  assert.equal(read.kind, "text", JSON.stringify(read));
  return read as EditableRead & { kind: "text" };
};
const why = (answer: { kind: string } | { ok: boolean }) => (answer as { why?: string }).why;

test("a path that leaves the checkout or names git's own files is neither read nor written", async (t) => {
  const { root, outside } = await checkout(t);
  await writeFile(join(outside, "secret.txt"), "secret");
  const version = hash(Buffer.from("secret"));
  for (const path of ["../secret.txt", "a/../../secret.txt", join(outside, "secret.txt"), "./x", "a//b", "", "a/", ".git/config", ".GIT/config", "sub/.git/hooks/pre-commit", ".commandslate-worktree.json", "x\0y", 7]) {
    assert.equal(why(await readText(root, path)), "outside", String(path));
    assert.equal(why(await saveText(root, path, "x", version, UTF8)), "outside", String(path));
    assert.equal(why(await saveText(root, path, "x", null, UTF8)), "outside", String(path));
  }
  for (const path of ["..\\secret.txt", "C:/secret.txt", "a.txt:stream", ".git\\config"]) assert.throws(() => partsOf(path, "win32"));
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");
  assert.equal(await readFile(join(root, ".git", "config"), "utf8"), "[core]\n");
});

test("a link out of the checkout or into .git is refused; one inside is written through and stays a link", { skip: !posix }, async (t) => {
  const { root, outside } = await checkout(t);
  await writeFile(join(outside, "secret.txt"), "secret");
  await symlink(join(outside, "secret.txt"), join(root, "file-out"));
  await symlink(outside, join(root, "dir-out"));
  await symlink(".git/config", join(root, "git-in"));
  await symlink(".git", join(root, "gitdir"));
  for (const path of ["file-out", "dir-out/secret.txt", "git-in", "gitdir/config"]) {
    assert.equal(why(await readText(root, path)), "outside", path);
    assert.equal(why(await saveText(root, path, "x", hash(Buffer.from("secret")), UTF8)), "outside", path);
  }
  assert.equal(why(await saveText(root, "dir-out/new.txt", "x", null, UTF8)), "outside");
  await symlink(join(outside, "not-there"), join(root, "dangling"));
  assert.equal((await saveText(root, "dangling", "x", null, UTF8)).ok, false);
  assert.deepEqual((await readdir(outside)).sort(), ["repo", "secret.txt"]);
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret");

  await mkdir(join(root, "real"));
  await writeFile(join(root, "real", "a.txt"), "one");
  await symlink("real/a.txt", join(root, "a-link"));
  const { version } = text(await readText(root, "a-link"));
  assert.equal((await saveText(root, "a-link", "two", version, UTF8)).ok, true);
  assert.equal((await lstat(join(root, "a-link"))).isSymbolicLink(), true);
  assert.equal(await readFile(join(root, "real", "a.txt"), "utf8"), "two");
});

test("a file another program changed, replaced or deleted is never written over unasked", async (t) => {
  const { root } = await checkout(t);
  const file = join(root, "a.ts");
  await writeFile(file, "mine\n");
  const { version } = text(await readText(root, "a.ts"));
  assert.deepEqual(await readText(root, "a.ts", version), { kind: "same" });

  await writeFile(file, "agent\n");
  const refused = await saveText(root, "a.ts", "edited\n", version, UTF8);
  assert.ok(!refused.ok && refused.why === "changed");
  const now = text(refused.now);
  assert.equal(now.text, "agent\n");
  assert.equal(await readFile(file, "utf8"), "agent\n");
  // The operator, shown that version, picks theirs.
  assert.equal((await saveText(root, "a.ts", "edited\n", now.version, UTF8)).ok, true);
  assert.equal(await readFile(file, "utf8"), "edited\n");

  // Two windows saving at once: one of them is told.
  const at = text(await readText(root, "a.ts")).version;
  const both = await Promise.all([saveText(root, "a.ts", "one", at, UTF8), saveText(root, "a.ts", "two", at, UTF8)]);
  assert.deepEqual(both.map((each) => each.ok), [true, false]);
  assert.equal(await readFile(file, "utf8"), "one");

  // Become binary: said as that, not as a failure.
  await writeFile(file, Buffer.from([0, 1, 2]));
  const binary = await saveText(root, "a.ts", "x", at, UTF8);
  assert.ok(!binary.ok && binary.why === "changed" && binary.now.kind === "refused" && binary.now.why === "binary");

  await unlink(file);
  const gone = await saveText(root, "a.ts", "x", at, UTF8);
  assert.ok(!gone.ok && gone.why === "changed" && gone.now.kind === "refused" && gone.now.why === "missing");
  assert.deepEqual(await readdir(root), [".git"], "nothing made, nothing left behind");
  assert.equal((await saveText(root, "a.ts", "a\nb", null, { ...UTF8, eol: "\r\n" })).ok, true);
  assert.equal(await readFile(file, "utf8"), "a\r\nb");
  const there = await saveText(root, "a.ts", "again", null, UTF8);
  assert.ok(!there.ok && there.why === "changed", "made again only where none is");
});

test("encoding, byte order mark, line ends and the last line break are kept", async (t) => {
  const { root } = await checkout(t);
  const utf16 = (s: string, big = false) => {
    const bytes = Buffer.from(`\ufeff${s}`, "utf16le");
    return big ? bytes.swap16() : bytes;
  };
  const cases: [string, Buffer, string, string, Buffer][] = [
    ["lf", Buffer.from("a\nb\n"), "a\nb\n", "a\nB\nc\n", Buffer.from("a\nB\nc\n")],
    ["no last break", Buffer.from("a\nb"), "a\nb", "a\nc", Buffer.from("a\nc")],
    ["crlf", Buffer.from("a\r\nb\r\n"), "a\nb\n", "a\nx\nb\n", Buffer.from("a\r\nx\r\nb\r\n")],
    ["cr", Buffer.from("a\rb\r"), "a\nb\n", "a\nc\n", Buffer.from("a\rc\r")],
    ["bom", Buffer.from("\ufeffé\r\n"), "é\n", "è\n", Buffer.from("\ufeffè\r\n")],
    ["utf16le", utf16("é☕\r\n"), "é☕\n", "☕\n", utf16("☕\r\n")],
    ["utf16be", utf16("é☕\n", true), "é☕\n", "☕\n", utf16("☕\n", true)],
    // Each untouched line keeps its own; the new one takes the kind most have.
    ["mixed", Buffer.from("a\r\nb\nc\r\nd\ne\r\nf"), "a\nb\nc\nd\ne\nf", "a\nb\nnew\nc\nD\ne\nf", Buffer.from("a\r\nb\nnew\r\nc\r\nD\r\ne\r\nf")],
    ["empty", Buffer.alloc(0), "", "a\n", Buffer.from("a\n")],
  ];
  for (const [name, before, shown, edited, after] of cases) {
    await writeFile(join(root, "f"), before);
    const read = text(await readText(root, "f"));
    assert.equal(read.text, shown, name);
    // A save of what was read gives the same bytes.
    assert.deepEqual(await saveText(root, "f", read.text, read.version, UTF8), { ok: true, version: read.version }, name);
    assert.deepEqual(await readFile(join(root, "f")), before, name);
    const saved = await saveText(root, "f", edited, read.version, UTF8);
    assert.deepEqual(saved, { ok: true, version: hash(after) }, name);
    assert.deepEqual(await readFile(join(root, "f")), after, name);
  }
});

test("binary, invalid UTF-8, too large and what is no file are refused with why", async (t) => {
  const { root } = await checkout(t);
  const refuses = async (bytes: Uint8Array, reason: string) => {
    await writeFile(join(root, "f"), bytes);
    assert.equal(why(await readText(root, "f")), reason);
    assert.equal(why(await saveText(root, "f", "x", hash(bytes), UTF8)), reason);
    assert.deepEqual(await readFile(join(root, "f")), Buffer.from(bytes));
  };
  await refuses(Buffer.from([0x89, 0x50, 0, 1]), "binary");
  await refuses(Buffer.from([0x63, 0x61, 0x66, 0xe9]), "encoding");
  await refuses(Buffer.from([0xff, 0xfe, 0x00, 0xd8]), "encoding");
  await refuses(Buffer.alloc(MAX_EDIT_BYTES + 1, 97), "tooLarge");
  await writeFile(join(root, "f"), "a");
  assert.equal(why(await saveText(root, "f", "a".repeat(MAX_EDIT_BYTES + 1), hash(Buffer.from("a")), UTF8)), "tooLarge");
  assert.equal(await readFile(join(root, "f"), "utf8"), "a");
  await mkdir(join(root, "folder"));
  assert.equal((await readText(root, "folder")).kind, "refused");
  assert.equal(why(await readText(root, "none")), "missing");
});

test("a save keeps the mode, leaves a read-only file alone and takes the file's place whole", { skip: !posix }, async (t) => {
  const { root } = await checkout(t);
  const file = join(root, "run.sh");
  await writeFile(file, "old");
  await chmod(file, 0o755);
  // A reader holding the old file still has all of it: the new one is another.
  await link(file, join(root, "held"));
  const { version } = text(await readText(root, "run.sh"));
  assert.equal((await saveText(root, "run.sh", "new", version, UTF8)).ok, true);
  assert.equal((await stat(file)).mode & 0o777, 0o755);
  assert.equal(await readFile(join(root, "held"), "utf8"), "old");
  await chmod(file, 0o444);
  if (process.getuid?.() !== 0) assert.equal(why(await saveText(root, "run.sh", "newer", hash(Buffer.from("new")), UTF8)), "failed");
  assert.equal(await readFile(file, "utf8"), "new");
  assert.deepEqual((await readdir(root)).sort(), [".git", "held", "run.sh"]);
});

test("a paired computer's file is saved only over the version read, and the write there is told that version", async () => {
  const source = { workspaceDir: "/home/me/acme", threadId: "t-1", repo: "app", path: "a.txt" };
  let there: Buffer | null = Buffer.from("a\r\nb\r\n");
  const puts: (RequestBody & { type: "putFile" })[] = [];
  let before = () => {};
  const ask = async (_: string, body: RequestBody): Promise<Answer> => {
    if (body.type === "getFile") return there ? { ok: true, reply: { type: "fileData", size: there.length, offset: 0, data: there.toString("base64") } } : { ok: false, reason: "no such file in the checkout" };
    assert.equal(body.type, "putFile");
    const put = body as RequestBody & { type: "putFile" };
    puts.push(put);
    before();
    if (put.expect !== undefined ? !there || hash(there) !== put.expect : there !== null) return { ok: false, reason: "refused there" };
    there = Buffer.from(put.data, "base64");
    return { ok: true, reply: { type: "filePut", path: put.path!, size: there.length } };
  };
  const read = text(await readHostText(ask, "env", source));
  assert.equal(read.text, "a\nb\n");
  assert.equal((await saveHostText(ask, "env", source, "a\nc\n", read.version, read.format)).ok, true);
  assert.equal(there?.toString(), "a\r\nc\r\n");
  assert.equal(puts[0]?.expect, read.version);

  // Changed between this computer's look and the write there.
  const at = hash(there!);
  before = () => (there = Buffer.from("agent"));
  const late = await saveHostText(ask, "env", source, "x", at, read.format);
  assert.ok(!late.ok && late.why === "changed" && late.now.kind === "text" && late.now.text === "agent");
  before = () => {};
  const early = await saveHostText(ask, "env", source, "x", at, read.format);
  assert.ok(!early.ok && early.why === "changed");
  assert.equal(puts.length, 2, "not even asked");

  there = null;
  const gone = await saveHostText(ask, "env", source, "x", at, read.format);
  assert.ok(!gone.ok && gone.why === "changed" && gone.now.kind === "refused");
  assert.equal((await saveHostText(ask, "env", source, "x\n", null, read.format)).ok, true);
  assert.equal(String(there), "x\r\n");
  assert.equal(why(await saveHostText(ask, "env", { ...source, path: "../a.txt" }, "x", at, read.format)), "outside");
});
