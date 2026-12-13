import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { forgetHostCopies, HOST_COPY_MAX_AGE_MS, HOST_COPY_RECHECK_MS, hostCopiesDir, hostCopy, sweepHostCopies, type HostFile } from "./hostCopies.ts";

/** A host holding [files] (path to bytes), that answers by stamp as the engine does, and counts what it is asked. */
function fakeHost(files: Map<string, string>) {
  const asked: { path: string; unlessStamp?: string }[] = [];
  let online = true;
  const stampOf = (text: string) => `${text.length}-${text}`;
  const hostFile: HostFile = async (_, path, unlessStamp) => {
    asked.push({ path, unlessStamp });
    if (!online) return null;
    const text = files.get(path);
    if (text === undefined) return null;
    if (unlessStamp === stampOf(text)) return { bytes: Buffer.alloc(0), stamp: unlessStamp, unchanged: true };
    return { bytes: Buffer.from(text), stamp: stampOf(text) };
  };
  return { hostFile, asked, offline: (gone: boolean) => (online = !gone) };
}

const data = () => mkdtempSync(join(tmpdir(), "cs-host-copies-"));

test("a copy is fetched once, checked by its stamp after, and fetched again only when it changed", async () => {
  const dir = data();
  try {
    const files = new Map([["/host/ws/threads/t-1/shown/page.html", "<p>one</p>"]]);
    const host = fakeHost(files);
    let clock = 1_000_000;
    const now = () => clock;
    const path = "/host/ws/threads/t-1/shown/page.html";

    const first = await hostCopy(dir, host.hostFile, "env-abc123", path, now);
    assert.ok(first && readFileSync(first, "utf8") === "<p>one</p>");
    assert.equal(host.asked.length, 1);
    assert.equal(host.asked[0]!.unlessStamp, undefined, "nothing held, nothing to check");

    // Within the recheck window the copy is read as it is: the host is not asked.
    assert.equal(await hostCopy(dir, host.hostFile, "env-abc123", path, now), first);
    assert.equal(host.asked.length, 1);

    // After it, the host is asked with the copy's stamp, and sends no bytes for an unchanged file.
    clock += HOST_COPY_RECHECK_MS;
    assert.equal(await hostCopy(dir, host.hostFile, "env-abc123", path, now), first);
    assert.equal(host.asked.length, 2);
    assert.equal(host.asked[1]!.unlessStamp, "10-<p>one</p>");

    // The file changed there: the next check fetches it, and the copy is replaced whole.
    files.set(path, "<p>two, longer</p>");
    clock += HOST_COPY_RECHECK_MS;
    assert.equal(await hostCopy(dir, host.hostFile, "env-abc123", path, now), first);
    assert.equal(readFileSync(first!, "utf8"), "<p>two, longer</p>");
    const folder = join(first!, "..");
    assert.deepEqual(readdirSync(folder), ["page.html"], "no part file is left beside it");

    // Out of reach, the copy held still shows.
    host.offline(true);
    clock += HOST_COPY_RECHECK_MS;
    assert.equal(await hostCopy(dir, host.hostFile, "env-abc123", path, now), first);
    assert.equal(readFileSync(first!, "utf8"), "<p>two, longer</p>");
    // A file never fetched has no copy to fall back on.
    assert.equal(await hostCopy(dir, host.hostFile, "env-abc123", "/host/ws/shown/other.png", now), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a host's file name never escapes its copy's folder or takes the place of a part or a stamp", async () => {
  const dir = data();
  try {
    const names = ["/x/shown/..", "/x/shown/.part-123", "/x/shown/../../../evil.sh", "/x/shown/", "/x/shown/a\\b"];
    const host = fakeHost(new Map(names.map((p) => [p, "bytes"])));
    for (const path of names) {
      const copy = await hostCopy(dir, host.hostFile, "env-abc123", path);
      assert.ok(copy, path);
      assert.ok(copy.startsWith(join(hostCopiesDir(dir), "env-abc123") + "/"), copy);
      assert.ok(!copy.split("/").pop()!.startsWith(".part-") && !copy.endsWith("/.."), copy);
    }
    // An id that is not one the app makes is never a folder.
    assert.equal(await hostCopy(dir, host.hostFile, "../env-abc123", "/x/shown/a.png"), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a removed computer's copies go, and the sweep takes unpaired, unused, half-written and stray ones", async () => {
  const dir = data();
  try {
    const host = fakeHost(new Map([["/h/shown/a.png", "a"], ["/h/shown/b.png", "b"]]));
    const kept = (await hostCopy(dir, host.hostFile, "env-aaaaaa", "/h/shown/a.png"))!;
    const old = (await hostCopy(dir, host.hostFile, "env-aaaaaa", "/h/shown/b.png"))!;
    const gone = (await hostCopy(dir, host.hostFile, "env-bbbbbb", "/h/shown/a.png"))!;
    const root = hostCopiesDir(dir);

    // b's copy was last checked a month and more ago.
    const month = new Date(Date.now() - HOST_COPY_MAX_AGE_MS - 1_000);
    utimesSync(`${join(old, "..")}.json`, month, month);
    // A part file an hour old, and one being written now.
    const stale = join(kept, "..", ".part-old");
    const fresh = join(kept, "..", ".part-new");
    writeFileSync(stale, "x");
    writeFileSync(fresh, "x");
    const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(stale, hourAgo, hourAgo);
    // A copy whose stamp was never written, a stamp with no copy, a stray file and a folder no environment has.
    const orphanCopy = join(root, "env-aaaaaa", "deadbeefdeadbeef");
    mkdirSync(orphanCopy);
    writeFileSync(join(orphanCopy, "x.png"), "x");
    writeFileSync(join(root, "env-aaaaaa", "feedfacefeedface.json"), "{}");
    writeFileSync(join(root, "stray.txt"), "x");
    mkdirSync(join(root, "not-an-env"));

    await sweepHostCopies(dir, ["env-aaaaaa"]);
    assert.ok(existsSync(kept), "a paired computer's copy in use stays");
    assert.ok(!existsSync(old) && !existsSync(`${join(old, "..")}.json`), "one unused a month goes, with its stamp");
    assert.ok(!existsSync(join(root, "env-bbbbbb")), "a computer no longer paired loses its copies");
    assert.ok(!existsSync(stale) && existsSync(fresh), "only a part file from a fetch long finished goes");
    assert.ok(!existsSync(orphanCopy) && !existsSync(join(root, "env-aaaaaa", "feedfacefeedface.json")));
    assert.ok(!existsSync(join(root, "stray.txt")) && !existsSync(join(root, "not-an-env")));
    assert.ok(!existsSync(gone));

    // Removing the computer takes the rest; the next read fetches again rather than trusting what it checked.
    await forgetHostCopies(dir, "env-aaaaaa");
    assert.ok(!existsSync(join(root, "env-aaaaaa")));
    const asked = host.asked.length;
    assert.ok(await hostCopy(dir, host.hostFile, "env-aaaaaa", "/h/shown/a.png"));
    assert.equal(host.asked.length, asked + 1);
    // An id that is not one the app makes is not a path to delete.
    await forgetHostCopies(dir, "..");
    assert.ok(existsSync(dir));
    // Nothing to sweep is no error.
    await sweepHostCopies(join(dir, "nowhere"), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
