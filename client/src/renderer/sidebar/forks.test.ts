import assert from "node:assert/strict";
import { test } from "node:test";

import type { ThreadRecord } from "../../engine/wire.ts";
import { forkState, mergeBackBlocked } from "./forks.ts";

const thread = (id: string, more: Partial<ThreadRecord> = {}): ThreadRecord => ({ id, title: `Thread ${id}`, ...more }) as ThreadRecord;

const parent = thread("t-1", { title: "Fix the cache" });
const fork = thread("t-2", { title: "Fix the cache (fork)", forkedFrom: { threadId: "t-1", title: "Fix the cache", turnId: "u-3" } });

test("a thread that was not forked has no fork state", () => {
  assert.equal(forkState(parent, [parent, fork]), null);
});

test("a fork names the thread it came from by its title now", () => {
  const renamed = { ...parent, title: "Cache per thread" };
  assert.deepEqual(forkState(fork, [renamed, fork]), { parentId: "t-1", parentTitle: "Cache per thread", parentGone: false, mergedBack: false });
});

test("a fork whose thread is gone keeps the title it was forked under and cannot merge back", () => {
  const state = forkState(fork, [fork])!;
  assert.deepEqual(state, { parentId: "t-1", parentTitle: "Fix the cache", parentGone: true, mergedBack: false });
  assert.equal(mergeBackBlocked(state, "Use sqlite for the cache."), "parentGone");
});

test("merge back waits for the fork's last reply, then for words to post", () => {
  const state = forkState(fork, [parent, fork])!;
  assert.equal(mergeBackBlocked(state, null), "reading");
  assert.equal(mergeBackBlocked(state, "  \n"), "empty");
  assert.equal(mergeBackBlocked(state, "Use sqlite for the cache."), null);
});

test("a fork merged back once can be merged back again", () => {
  const state = forkState({ ...fork, mergedBackAt: "2026-12-05T10:00:00.000Z" }, [parent, fork])!;
  assert.equal(state.mergedBack, true);
  assert.equal(mergeBackBlocked(state, "And one more thing."), null);
});
