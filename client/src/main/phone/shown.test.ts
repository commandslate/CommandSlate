import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PhoneFeed } from "./feed.ts";
import { MAX_SHOWN, readShown } from "./shown.ts";

test("a phone is sent only a file a chat showed, of a kind it draws, and never one it was not told of", async () => {
  const data = mkdtempSync(join(tmpdir(), "cs-shown-"));
  try {
    const root = join(data, "workspaces");
    const shown = join(root, "space", "threads", "t1", "shown");
    mkdirSync(shown, { recursive: true });
    mkdirSync(join(root, "space", "threads", "t1", "chat"), { recursive: true });
    writeFileSync(join(shown, "page.html"), "<h1>hi</h1>");
    writeFileSync(join(shown, "notes.exe"), "x");
    writeFileSync(join(shown, "big.png"), Buffer.alloc(MAX_SHOWN + 1));
    writeFileSync(join(root, "space", "threads", "t1", "chat", "log.txt"), "the transcript");
    writeFileSync(join(data, "secret.txt"), "not a chat's");

    const page = await readShown(root, join(shown, "page.html"), "Page");
    assert.deepEqual(page, { title: "Page", kind: "page", mime: "text/html", data: Buffer.from("<h1>hi</h1>").toString("base64") });
    // Outside a shown folder, outside the workspaces, by a path that climbs out, another kind, too large, relative.
    assert.equal(await readShown(root, join(root, "space", "threads", "t1", "chat", "log.txt"), "x"), null);
    assert.equal(await readShown(root, join(data, "secret.txt"), "x"), null);
    assert.equal(await readShown(root, join(shown, "..", "..", "..", "..", "..", "secret.txt"), "x"), null);
    assert.equal(await readShown(root, join(shown, "notes.exe"), "x"), null);
    assert.equal(await readShown(root, join(shown, "big.png"), "x"), null);
    assert.equal(await readShown(root, "page.html", "x"), null);

    // The feed hands over nothing for a message it never sent a phone.
    const feed = new PhoneFeed(root);
    await assert.rejects(feed.act({ verb: "shown", thread: "t1", message: "m1" }));
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
