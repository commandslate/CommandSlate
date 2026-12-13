import assert from "node:assert/strict";
import { test } from "node:test";

import type { SideChat } from "../../../engine/wire.ts";
import { catalog } from "../../chat/_lib/slash.ts";
import { answered, answering, keptAnswers, NEW_CHAT, shownChat, sideAsked, sideCommands, withAnswers, withChat, type Exchange } from "./sideChats.ts";

const exchange = (id: string, more: Partial<Exchange> = {}): Exchange => ({ id, question: `question ${id}`, answer: `answer ${id}`, state: "answered", ...more });
const chat = (id: string, exchanges: Exchange[]): SideChat => ({ id, title: exchanges[0]?.question ?? "", exchanges });

const settled = chat("sc-1", [exchange("x-1"), exchange("x-2")]);
const running = chat("sc-2", [exchange("x-1"), exchange("x-2", { answer: "", state: "running", sideId: "side-a-1" })]);

test("an answer being written shows on the running exchange it is for, and nowhere else", () => {
  const shown = withAnswers([settled, running], { "side-a-1": { state: "running", answer: "So far" } });
  // A chat nothing is written in keeps its identity, so its rows do not draw again.
  assert.equal(shown[0], settled);
  assert.deepEqual(shown[1]!.exchanges[1], { ...running.exchanges[1], answer: "So far" });
  assert.equal(shown[1]!.exchanges[0], running.exchanges[0]);
});

test("the last word of an answer settles its exchange before the list is read again", () => {
  const [shown] = withAnswers([running], { "side-a-1": { state: "failed", answer: "Half", error: "the CLI stopped" } });
  const last = shown!.exchanges[1]!;
  assert.equal(last.state, "failed");
  assert.equal(last.error, "the CLI stopped");
  assert.equal(answering(shown!), false);
  // What it managed to say can still be brought in.
  assert.equal(answered(shown!), 2);
});

test("an answer the engine has filed is no longer kept beside the list", () => {
  const answers = { "side-a-1": { state: "answered" as const, answer: "Done" }, "side-a-0": { state: "stopped" as const, answer: "" } };
  assert.deepEqual(Object.keys(keptAnswers([running], answers)), ["side-a-1"]);
  const filed = chat("sc-2", [exchange("x-1"), exchange("x-2", { answer: "Done" })]);
  assert.deepEqual(keptAnswers([filed], answers), {});
  // Nothing dropped is the same record, so the store tells no one.
  const one = { "side-a-1": answers["side-a-1"] };
  assert.equal(keptAnswers([running], one), one);
});

test("a question asked takes its side chat's place, or starts one at the end", () => {
  const asked = chat("sc-1", [...settled.exchanges, exchange("x-3", { answer: "", state: "running", sideId: "side-a-2" })]);
  assert.deepEqual(withChat([settled, running], asked), [asked, running]);
  const fresh = chat("sc-3", [exchange("x-1", { answer: "", state: "running", sideId: "side-a-3" })]);
  assert.deepEqual(withChat([settled], fresh), [settled, fresh]);
});

test("the panel shows the side chat picked, else the newest, and none for a new one", () => {
  const chats = [settled, running];
  assert.equal(shownChat(chats, "sc-1"), settled);
  assert.equal(shownChat(chats, undefined), running);
  // One deleted from under the pick falls back to the newest left.
  assert.equal(shownChat(chats, "sc-gone"), running);
  assert.equal(shownChat(chats, NEW_CHAT), null);
  assert.equal(shownChat([], undefined), null);
});

test("only an answer with words can be brought in, and a running one makes the next question wait", () => {
  assert.equal(answering(running), true);
  assert.equal(answered(running), 1);
  const stopped = chat("sc-4", [exchange("x-1", { answer: "", state: "stopped" }), exchange("x-2", { answer: "Part of it", state: "stopped" })]);
  assert.equal(answering(stopped), false);
  assert.equal(answered(stopped), 1);
});

test("a side chat's box offers and sends the CLI's commands, and never one of the window's own", () => {
  const thread = catalog("claude", ["review-pr", "mcp__linear__triage", "clear"], ["slash1", "side1"]);
  assert.deepEqual(
    sideCommands(thread).map((c) => c.name),
    ["review-pr", "mcp__linear__triage"],
  );
  assert.deepEqual(sideAsked("/review-pr 42", thread, true), { command: "review-pr" });
  // The window's own act on the thread: a pick, a card, a command with arguments for the CLI, one only a terminal runs.
  for (const typed of ["/clear", "/model opus", "/mcp reconnect linear", "/vim"]) assert.equal(sideAsked(typed, thread, true), "refused");
  // Words, and a slash that opens no command, are asked as typed.
  assert.deepEqual(sideAsked("what does /review-pr do?", thread, true), {});
  assert.deepEqual(sideAsked("/no-such-thing", thread, true), {});
  // Until the CLI lists its own, a name the window does not own is taken to be one of them.
  assert.deepEqual(sideAsked("/review-pr", catalog("claude", undefined, ["slash1"]), false), { command: "review-pr" });
});