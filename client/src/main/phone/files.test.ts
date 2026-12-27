import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { RequestBody } from "../../shared/bridge.ts";
import type { Reply } from "../../engine/wire.ts";
import { PhoneFeed, repoId } from "./feed.ts";
import { phoneAct } from "./policy.ts";

const DIR = "/data/workspaces/space";

test("a phone reads and saves only text files inside a checkout of the thread it names", async () => {
  const data = mkdtempSync(join(tmpdir(), "cs-phone-files-"));
  try {
    const checkout = join(data, "wt", "api");
    mkdirSync(join(checkout, "src"), { recursive: true });
    mkdirSync(join(checkout, ".git"), { recursive: true });
    writeFileSync(join(checkout, "src", "a.ts"), "one\r\ntwo\r\n");
    writeFileSync(join(checkout, ".git", "config"), "[core]");
    writeFileSync(join(data, "secret.txt"), "not the thread's");
    const asked: RequestBody[] = [];
    const feed = new PhoneFeed();
    feed.connected({
      ask: async (body) => {
        asked.push(body);
        if (body.type === "workspaces") return { type: "workspaces", workspaces: [{ name: "space", label: "Space", workspaceDir: DIR, folders: ["/code/api", "/code/web"] }] } as unknown as Reply;
        if (body.type === "threads") return { type: "threads", threads: [{ id: "t1", title: "Fix login" }], working: [] } as unknown as Reply;
        if (body.type === "threadList") return { type: "threadList", workspaceDir: DIR, rows: [] } as unknown as Reply;
        if (body.type === "threadGit") return { type: "threadGit", threadId: "t1", checkouts: [{ folder: "/code/api", path: checkout, worktree: true }] } as unknown as Reply;
        if (body.type === "threadWork") return { type: "threadWork", result: { ok: true, entries: [{ name: "src", dir: true }, { name: "a.ts", dir: false, size: 10 }], truncated: false } } as unknown as Reply;
        return { type: "ok" } as unknown as Reply;
      },
    });
    const at = { thread: "t1", repo: repoId("/code/api") };

    // The engine is asked for the folder by the repo's name, in this thread.
    const { folder } = await feed.act({ verb: "files", ...at, path: "src" });
    assert.deepEqual(folder, { entries: [{ name: "src", dir: true }, { name: "a.ts", dir: false, size: 10 }], cut: false });
    assert.deepEqual(asked.find((a) => a.type === "threadWork"), { type: "threadWork", workspaceDir: DIR, threadId: "t1", read: "files", repo: "api", path: "src" });

    const { file } = await feed.act({ verb: "file", ...at, path: "src/a.ts" });
    assert.ok(file?.kind === "text" && file.text === "one\ntwo\n");
    const version = file.kind === "text" ? file.version : "";

    // Out of the checkout, into git's store, a repo not on the thread: nothing is read.
    for (const path of ["../../secret.txt", "src/../../../secret.txt", ".git/config", "/etc/passwd"]) assert.deepEqual((await feed.act({ verb: "file", ...at, path })).file, { kind: "refused", why: "outside" }, path);
    await assert.rejects(feed.act({ verb: "file", thread: "t1", repo: repoId("/code/web"), path: "src/a.ts" }));

    // A save keeps the file's own line ends, and lands only on the version that was read.
    const saved = await feed.act({ verb: "fileSave", ...at, path: "src/a.ts", text: "one\nthree\n", version });
    assert.ok(saved.saved?.ok);
    assert.equal(readFileSync(join(checkout, "src", "a.ts"), "utf8"), "one\r\nthree\r\n");
    assert.deepEqual((await feed.act({ verb: "fileSave", ...at, path: "src/a.ts", text: "late", version })).saved, { ok: false, why: "changed" });
    // No new file, and nothing outside.
    assert.equal((await feed.act({ verb: "fileSave", ...at, path: "src/new.ts", text: "x", version })).saved?.ok, false);
    assert.equal((await feed.act({ verb: "fileSave", ...at, path: "../../secret.txt", text: "x", version })).saved?.ok, false);
    assert.equal(readFileSync(join(data, "secret.txt"), "utf8"), "not the thread's");
    assert.equal(readFileSync(join(checkout, "src", "a.ts"), "utf8"), "one\r\nthree\r\n");
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test("a file ask names a path that stays inside the checkout", () => {
  const ask = { verb: "file", thread: "t1", repo: "r1" };
  assert.deepEqual(phoneAct({ ...ask, path: "src/a.ts" }), { ...ask, path: "src/a.ts" });
  for (const path of ["", "/etc/passwd", "../a", "a/../b", "a/./b", "a//b", ".git/config", "a/.GIT/x", "C:/x", "a\\b", "a\0b", 1, "x".repeat(1025)]) assert.equal(phoneAct({ ...ask, path }), null, String(path));
  assert.deepEqual(phoneAct({ verb: "files", thread: "t1", repo: "r1" }), { verb: "files", thread: "t1", repo: "r1" });
  assert.equal(phoneAct({ verb: "files", thread: "t1", repo: "r1", path: "../x" }), null);
  const save = { verb: "fileSave", thread: "t1", repo: "r1", path: "a.ts", text: "x", version: "v" };
  assert.deepEqual(phoneAct(save), save);
  assert.equal(phoneAct({ ...save, version: undefined }), null, "a save with no version");
  assert.equal(phoneAct({ ...save, text: "x".repeat(512 * 1024 + 1) }), null);
  for (const extra of ["dir", "root", "expect", "format", "create", "workspaceDir"]) assert.equal(phoneAct({ ...save, [extra]: "x" }), null, extra);
});
