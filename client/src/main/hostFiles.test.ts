import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import { copyFromHost, copyPlaceOf, forgetHostFiles, hostFilesDir, PIECE_BYTES, sendToHost, type AskHost } from "./hostFiles.ts";

/** A paired computer's engine as files1 answers: files by name, pieces appended where they end. */
function fakeHost() {
  const files = new Map<string, Buffer>();
  const asked: Record<string, unknown>[] = [];
  let failAt = -1;
  const ask: AskHost = async (_, body: RequestBody) => {
    const b = body as unknown as Record<string, unknown>;
    asked.push(b);
    if (asked.length - 1 === failAt) return { ok: false, reason: "the link dropped" };
    const offset = b.offset as number;
    if (b.type === "putFile") {
      const key = b.threadId ? `${b.repo}/${b.path}` : `/host/ws/dropped/${b.name}`;
      const piece = Buffer.from(b.data as string, "base64");
      const had = offset === 0 ? Buffer.alloc(0) : files.get(key);
      if (!had || had.length !== offset) return { ok: false, reason: "not where it ended" };
      files.set(key, Buffer.concat([had, piece]));
      return { ok: true, reply: { type: "filePut", path: b.threadId ? (b.path as string) : key, name: b.name as string, size: offset + piece.length } } as Answer;
    }
    if (b.type === "getFile") {
      const file = files.get(`${b.repo}/${b.path}`);
      if (!file) return { ok: false, reason: "no such file in the checkout" };
      const piece = file.subarray(offset, offset + PIECE_BYTES);
      return { ok: true, reply: { type: "fileData", size: file.length, offset, data: piece.toString("base64") } } as Answer;
    }
    return { ok: false, reason: "not in this test" };
  };
  return { ask, files, asked, failOn: (n: number) => (failAt = n) };
}

const scratch = () => mkdtempSync(join(tmpdir(), "cs-host-files-"));

test("a file goes to the other computer's dropped/ in pieces and comes back whole", async () => {
  const dir = scratch();
  try {
    const host = fakeHost();
    const big = Buffer.alloc(PIECE_BYTES * 2 + 5, 7);
    big.write("start", 0);
    const local = join(dir, "big shot.png");
    writeFileSync(local, big);
    const sent = await sendToHost(host.ask, "env-laptop", local, { workspaceDir: "/host/ws" });
    assert.deepEqual(sent, { ok: true, path: "/host/ws/dropped/big shot.png" });
    assert.deepEqual(
      host.asked.map((b) => b.offset),
      [0, PIECE_BYTES, PIECE_BYTES * 2],
      "three pieces, each where the last ended",
    );
    assert.ok(host.files.get("/host/ws/dropped/big shot.png")?.equals(big));

    // Into the thread's checkout there, and copied back here.
    const into = await sendToHost(host.ask, "env-laptop", local, { workspaceDir: "/host/ws", threadId: "t-1", repo: "app", path: "art/shot.png", replace: true });
    assert.deepEqual(into, { ok: true, path: "art/shot.png" });
    assert.equal(host.asked.at(-1)?.replace, true);
    const source = { workspaceDir: "/host/ws", threadId: "t-1", repo: "app", path: "art/shot.png" };
    const kept = copyPlaceOf(dir, "env-laptop", source);
    assert.ok(kept.startsWith(join(hostFilesDir(dir), "env-laptop")));
    assert.equal(await copyFromHost(host.ask, "env-laptop", source, kept), kept);
    assert.ok(readFileSync(kept).equals(big));
    assert.deepEqual(readdirSync(dirname(kept)), ["shot.png"], "no part file is left");

    await forgetHostFiles(dir, "env-laptop");
    assert.equal(existsSync(join(hostFilesDir(dir), "env-laptop")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an empty file is still made there, and a copy cut off midway leaves nothing behind", async () => {
  const dir = scratch();
  try {
    const host = fakeHost();
    const empty = join(dir, "empty.txt");
    writeFileSync(empty, "");
    assert.deepEqual(await sendToHost(host.ask, "env-laptop", empty, { workspaceDir: "/host/ws", threadId: "t-1", repo: "app", path: "e.txt" }), { ok: true, path: "e.txt" });
    assert.equal(host.files.get("app/e.txt")?.length, 0);

    host.files.set("app/big.bin", Buffer.alloc(PIECE_BYTES + 1, 1));
    host.failOn(host.asked.length + 1);
    const dest = join(dir, "out", "big.bin");
    const source = { workspaceDir: "/host/ws", threadId: "t-1", repo: "app", path: "big.bin" };
    assert.equal(await copyFromHost(host.ask, "env-laptop", source, dest), null);
    assert.deepEqual(readdirSync(join(dir, "out")), [], "the part file went with the failed copy");

    const nope = await sendToHost(host.ask, "env-laptop", join(dir, "nope.txt"), { workspaceDir: "/host/ws" });
    assert.equal(nope.ok === false && nope.missing, true, "a path that is no file here is said to be missing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
