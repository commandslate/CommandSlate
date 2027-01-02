import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatMessage, ChatSubAgent, ThreadChatReply, ThreadChatUpdateReply } from "../../../engine/wire.ts";
import type { Chat } from "../../store.ts";
import { applyUpdate, loadUntil, mergeAgents, mergeMessages, prependPage } from "./chatSync.ts";
import { keepView, keptView, viewOf } from "./chatViews.ts";

const msg = (id: string, text = id, kind: ChatMessage["kind"] = "assistant"): ChatMessage => ({ id, seq: 0, kind, text, at: Number(id.replace(/\D/g, "")) || 0 });

/** The whole thread as the engine holds it: turn [t] is a user message and two replies. */
const thread = (turns: number): ChatMessage[] =>
  Array.from({ length: turns }, (_, t) => [msg(`u${t * 3}`, `ask ${t}`, "user"), msg(`a${t * 3 + 1}`), msg(`a${t * 3 + 2}`)]).flat();

/** A page as `readThreadChat` with turns sends it: turns [from, to) of [all]. */
function page(all: ChatMessage[], from: number, to: number, version = 1): ThreadChatReply {
  const messages = all.slice(from * 3, to * 3);
  return {
    type: "threadChat",
    workspaceDir: "/w",
    threadId: "t",
    provider: "claude",
    live: true,
    working: false,
    messages,
    more: from > 0,
    epoch: 7,
    version,
    cursor: messages[0]?.id,
    turns: messages.filter((m) => m.kind === "user").map((m) => ({ endedAt: m.at + 1 })),
  };
}

const full = (reply: ThreadChatReply): ThreadChatUpdateReply => ({ ...reply, type: "threadChatUpdate", full: true, epoch: reply.epoch!, version: reply.version! });

test("a delta replaces what moved in place, appends what came and drops what went", () => {
  const held = [msg("a1"), msg("a2"), msg("a3", "Look")];
  const next = mergeMessages(held, [msg("a2", "done"), msg("a4"), msg("a5")], ["a3"]);
  assert.deepEqual(
    next.map((m) => [m.id, m.text]),
    [
      ["a1", "a1"],
      ["a2", "done"],
      ["a4", "a4"],
      ["a5", "a5"],
    ],
  );
  // What did not move keeps its object.
  assert.equal(next[0], held[0]);
});

test("a delta that says again what is held changes nothing, so nothing draws again", () => {
  const held = [msg("u0", "ask", "user"), msg("a1"), msg("a2", "Look")];
  assert.equal(mergeMessages(held, [msg("u0", "ask", "user")]), held);
  // One that moved beside one that did not: only the one that moved is new.
  const next = mergeMessages(held, [msg("u0", "ask", "user"), msg("a2", "Looking.")]);
  assert.notEqual(next, held);
  assert.equal(next[0], held[0]);
  assert.equal(next[2]!.text, "Looking.");
});

test("deltas merged one after another, or twice from the same list, land as a fresh read would", () => {
  const held = [msg("a1"), msg("a2"), msg("a3")];
  const one = mergeMessages(held, [msg("a3", "more"), msg("a4")]);
  const two = mergeMessages(one, [msg("a4", "done"), msg("a5"), msg("a5", "twice")]);
  assert.deepEqual(
    two.map((m) => [m.id, m.text]),
    [["a1", "a1"], ["a2", "a2"], ["a3", "more"], ["a4", "done"], ["a5", "twice"]],
  );
  // The list merged from before is merged from again (a stale chat): its own messages, not the later list's.
  const again = mergeMessages(held, [msg("a2", "again"), msg("a9")]);
  assert.deepEqual(
    again.map((m) => m.id),
    ["a1", "a2", "a3", "a9"],
  );
  assert.equal(again[1]!.text, "again");
  const removed = mergeMessages(two, [msg("a6")], ["a2"]);
  assert.deepEqual(
    mergeMessages(removed, [msg("a1", "last")]).map((m) => [m.id, m.text]),
    [["a1", "last"], ["a3", "more"], ["a4", "done"], ["a5", "twice"], ["a6", "a6"]],
  );
});

test("a delta's message older than the held window waits for its page", () => {
  const held = [msg("a5"), msg("a6")];
  const next = mergeMessages(held, [msg("a2", "result in"), msg("a6", "new"), msg("a7")]);
  assert.deepEqual(
    next.map((m) => m.id),
    ["a5", "a6", "a7"],
  );
});

test("the first read and the updates after it equal a fresh read", () => {
  let chat = applyUpdate(null, full(page(thread(4), 1, 4, 1)))!;
  const update: ThreadChatUpdateReply = {
    type: "threadChatUpdate",
    threadId: "t",
    epoch: 7,
    version: 2,
    messages: [msg("a11", "a11 now"), msg("u12", "ask 4", "user"), msg("a13", "Look")],
    working: true,
    turns: [{ endedAt: 10 }, { endedAt: 13 }],
    turnOutputTokens: 12,
  };
  chat = applyUpdate(chat, update)!;
  const streamed: ThreadChatUpdateReply = { type: "threadChatUpdate", threadId: "t", epoch: 7, version: 3, messages: [msg("a14", "Looking.")], removed: ["a13"], working: false, turnOutputTokens: null };
  chat = applyUpdate(chat, streamed)!;
  assert.deepEqual(
    chat.messages.map((m) => [m.id, m.text]),
    [...thread(4).slice(3, 11), msg("a11", "a11 now"), msg("u12", "ask 4", "user"), msg("a14", "Looking.")].map((m) => [m.id, m.text]),
  );
  assert.equal(chat.working, false);
  assert.equal(chat.turnOutputTokens, undefined, "a key that went is null and leaves the chat");
  assert.deepEqual(
    chat.turns?.map((t) => t.endedAt),
    [4, 7, 10, 13],
  );
  assert.deepEqual(chat.sync, { epoch: 7, version: 3, cursor: "u3" });
});

test("an update from another projection is refused, and a stale read changes nothing", () => {
  const chat = applyUpdate(null, full(page(thread(3), 0, 3, 5)))!;
  assert.equal(applyUpdate(chat, { type: "threadChatUpdate", threadId: "t", epoch: 8, version: 1, messages: [] }), undefined);
  assert.equal(applyUpdate(chat, { ...page(thread(3), 0, 3, 4), delta: true }), chat);
  assert.equal(applyUpdate(chat, page(thread(3), 0, 3, 4)), chat, "a full read older than what is held");
});

test("older pages come in order with no gaps or repeats", () => {
  const all = thread(10);
  let chat: Chat = applyUpdate(null, full(page(all, 7, 10)))!;
  for (let to = 7; to > 0; to -= 3) chat = prependPage(chat, page(all, Math.max(0, to - 3), to));
  assert.deepEqual(
    chat.messages.map((m) => m.id),
    all.map((m) => m.id),
  );
  assert.equal(chat.more, false);
  assert.equal(chat.sync?.cursor, "u0");
  assert.equal(chat.turns?.length, 10);
});

test("a page asked for above a head the chat no longer has is left out, not put above a gap", () => {
  const all = thread(10);
  const asked: Chat = applyUpdate(null, full(page(all, 3, 6, 1)))!;
  const before = asked.sync!.cursor!;
  // While the page is on its way, a read after a long gap replaces the chat with only its newest turns.
  const replaced = applyUpdate(asked, full(page(all, 7, 10, 2)))!;
  assert.equal(replaced.messages[0]!.id, "u21");
  assert.equal(prependPage(replaced, page(all, 0, 3), before), replaced);
  // Where the chat still starts there, the page goes above it.
  const joined = prependPage(asked, page(all, 0, 3), before);
  assert.deepEqual(
    joined.messages.map((m) => m.id),
    all.slice(0, 18).map((m) => m.id),
  );
});

test("a full read after a gap keeps the older pages already loaded", () => {
  const all = thread(6);
  let chat: Chat = applyUpdate(null, full(page(all, 3, 6, 1)))!;
  chat = prependPage(chat, page(all, 0, 3, 1));
  chat = applyUpdate(chat, full(page(all, 4, 6, 2)))!;
  assert.equal(chat.messages.length, all.length);
  assert.equal(chat.more, false);
});

test("find reaches a message that is not loaded by loading the pages before it", async () => {
  const all = thread(12);
  let chat: Chat = applyUpdate(null, full(page(all, 9, 12)))!;
  let pages = 0;
  const older = async () => {
    pages++;
    const first = all.findIndex((m) => m.id === chat.messages[0]!.id) / 3;
    chat = prependPage(chat, page(all, Math.max(0, first - 2), first));
  };
  assert.equal(await loadUntil("a7", () => chat, older), true);
  assert.ok(chat.messages.some((m) => m.id === "a7"));
  assert.equal(pages, 4);
  assert.equal(await loadUntil("nowhere", () => chat, older), false);
  assert.equal(chat.more, false);
});

test("the cached view keeps the newest messages, cut where a page can carry on", () => {
  const all = thread(80);
  const chat = applyUpdate(null, full(page(all, 0, 80)))!;
  const view = viewOf(chat)!;
  assert.equal(view.messages.length, 160);
  assert.equal(view.more, true);
  assert.equal(view.sync?.cursor, view.messages[0]!.id);
  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  } as Storage;
  keepView(chat, storage);
  assert.deepEqual(keptView("t", storage)?.messages.map((m) => m.id), view.messages.map((m) => m.id));
  for (let i = 0; i < 12; i++) keepView({ ...chat, threadId: `t${i}` }, storage);
  assert.equal(keptView("t", storage), null, "the least recently opened goes");
});

test("sub-agents merge to one per id, the latest copy where it first came", () => {
  const agent = (id: string, status: ChatSubAgent["status"] = "running"): ChatSubAgent => ({ id, status, outputAvailable: false, toolCalls: 0, feed: [] });
  const merged = mergeAgents([agent("a"), agent("b")], [agent("c"), agent("b", "finished"), agent("c", "finished")]);
  assert.deepEqual(
    merged?.map((a) => [a.id, a.status]),
    [
      ["a", "running"],
      ["c", "finished"],
      ["b", "finished"],
    ],
  );
  assert.deepEqual(mergeAgents(undefined, [agent("x"), agent("x", "finished")])?.map((a) => [a.id, a.status]), [["x", "finished"]]);
});
