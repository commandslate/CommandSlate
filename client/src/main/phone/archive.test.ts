// A phone brings back only a thread the archive lists, and a search tells it
// only what was said in a thread it lists.
import assert from "node:assert/strict";
import test from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PhoneFeed } from "./feed.ts";
import { phoneAct } from "./policy.ts";

const DIR = "/data/workspaces/shop";

function feedWith() {
  const asked: Record<string, unknown>[] = [];
  const feed = new PhoneFeed();
  feed.connected({
    ask: async (body: RequestBody): Promise<Reply> => {
      const b = body as unknown as Record<string, unknown>;
      asked.push(b);
      const reply = (r: unknown) => r as Reply;
      if (b.type === "workspaces") return reply({ type: "workspaces", workspaces: [{ name: "shop", label: "Shop", workspaceDir: DIR, folders: [] }] });
      if (b.type === "threads")
        return reply({ type: "threads", working: [], threads: [{ id: "open", title: "Open" }, { id: "gone", title: "Put away", archivedAt: "2026-12-01T10:00:00Z" }, { id: "sub", title: "Its part", parentId: "gone", archivedAt: "2026-12-01T10:00:00Z" }, { id: "far", title: "Elsewhere", archivedAt: "2026-12-02T10:00:00Z", environmentId: "mac" }] });
      if (b.type === "threadList") return reply({ type: "threadList", workspaceDir: DIR, rows: [] });
      if (b.type === "searchMessages")
        return reply({ type: "messagesFound", query: b.query, left: 0, hits: [{ workspaceDir: DIR, threadId: "open", messageId: "m1", mine: true, at: 5, text: "the cache key", start: 4, end: 9, find: "cache" }, { workspaceDir: DIR, threadId: "gone", messageId: "m2", mine: false, at: 6, text: "cache", start: 0, end: 5, find: "cache" }, { workspaceDir: "/data/workspaces/hidden", threadId: "open", messageId: "m3", mine: false, at: 7, text: "cache", start: 0, end: 5, find: "cache" }] });
      return reply({ type: "ok" });
    },
  });
  return { feed, asked };
}

test("a phone brings back only a thread the archive lists", async () => {
  const { feed, asked } = feedWith();
  await new Promise((done) => setTimeout(done, 50));
  const { archived } = await feed.act({ verb: "archived" });
  assert.deepEqual(archived, [{ id: "gone", title: "Put away", space: "Shop", at: "2026-12-01T10:00:00Z" }]);

  for (const thread of ["open", "sub", "far", "nope"]) await assert.rejects(feed.act({ verb: "restore", thread }), thread);
  assert.equal(asked.filter((a) => a.type === "archiveThread").length, 0);

  await feed.act({ verb: "restore", thread: "gone" });
  assert.deepEqual(asked.filter((a) => a.type === "archiveThread"), [{ type: "archiveThread", workspaceDir: DIR, threadId: "gone", archived: false }]);
  assert.equal(asked.some((a) => a.type === "deleteThread"), false);
});

test("a search tells a phone only what was said in a thread it lists", async () => {
  const { feed } = feedWith();
  await new Promise((done) => setTimeout(done, 50));
  const { hits } = await feed.act({ verb: "search", text: "cache" });
  assert.deepEqual(hits, [{ thread: "open", title: "Open", space: "Shop", mine: true, at: 5, text: "the cache key", start: 4, end: 9 }]);
});

test("the new asks take their own fields and no more", () => {
  for (const body of [{ verb: "archived", workspaceDir: DIR }, { verb: "restore", thread: "t", workspaceDir: DIR }, { verb: "restore" }, { verb: "pin", thread: "t" }, { verb: "pin", thread: "t", pinned: "yes" }, { verb: "search", text: "a" }, { verb: "search", text: "cache", workspaceDir: DIR }, { verb: "search", text: "x".repeat(201) }, { verb: "usage", refresh: true }])
    assert.equal(phoneAct(body), null, JSON.stringify(body));
});
