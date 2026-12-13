import assert from "node:assert/strict";
import { test } from "node:test";

import { candidates, completed, mentionAt, mentionEndingAt, mentionSpans, newFolderName, threadCandidates, threadOptions, without } from "./mention.ts";

/** A workspace's threads; `t-here` is the one whose composer asks. */
const THREADS = [
  { id: "t-here", title: "Composer thread mentions", folders: ["/w/acme-web"], lastActiveAt: "2026-12-05T10:00:00Z" },
  { id: "t-old-web", title: "Fix the login redirect", folders: ["/w/Acme-Web"], lastActiveAt: "2026-11-01T10:00:00Z" },
  { id: "t-api", title: "Login rate limiter", folders: ["/w/acme-api"], lastActiveAt: "2026-12-04T10:00:00Z" },
  { id: "t-new-web", title: "Dark mode tokens", folders: ["/w/acme-web", "/w/acme-docs"], lastActiveAt: "2026-12-03T10:00:00Z" },
  { id: "t-gone", title: "Archived login work", folders: ["/w/acme-web"], archivedAt: "2026-10-01T10:00:00Z" },
  { id: "t-blank", title: "  ", createdAt: "2026-12-02T10:00:00Z" },
];

const offered = () => threadOptions(THREADS, "t-here", "Untitled thread");

test("tagged @names become their own runs, and the runs join back to the text", () => {
  const text = "share types between @web and @API.\nthen @nope";
  const spans = mentionSpans(text, ["web", "api"]);
  assert.deepEqual(spans, [
    { text: "share types between ", mention: false },
    { text: "@web", mention: true },
    { text: " and ", mention: false },
    { text: "@API", mention: true },
    { text: ".\nthen @nope", mention: false },
  ]);
  assert.equal(spans.map((s) => s.text).join(""), text);
});

test("an @ inside a word, or a name only started, is not a mention", () => {
  assert.deepEqual(mentionSpans("mail me@web or @we", ["web"]), [{ text: "mail me@web or @we", mention: false }]);
  assert.deepEqual(mentionSpans("", ["web"]), []);
});

test("a mention offers to make a folder only for a new, valid name", () => {
  const folders = ["/w/acme-web"];
  assert.equal(newFolderName(folders, "acme-api"), "acme-api");
  assert.equal(newFolderName(folders, "acme-web"), null);
  assert.equal(newFolderName(folders, ""), null);
  for (const bad of ["-api", "api-", "a--b", "a_b", "a.b"]) assert.equal(newFolderName(folders, bad), null, bad);
});

test("the tag the caret ends or sits inside is found whole; one before or past it is not", () => {
  const text = "fix @web now";
  assert.deepEqual(mentionEndingAt(text, 8, ["web"]), { start: 4, end: 8 });
  assert.deepEqual(mentionEndingAt(text, 6, ["web"]), { start: 4, end: 8 });
  assert.equal(mentionEndingAt(text, 4, ["web"]), null);
  assert.equal(mentionEndingAt(text, 9, ["web"]), null);
  assert.equal(mentionEndingAt("fix @nope", 9, ["web"]), null);
});

test("a picked folder completes the @word and leaves the caret after its space", () => {
  const text = "fix @comm";
  const out = completed(text, mentionAt(text, text.length)!, "command-slate");
  assert.deepEqual(out, { text: "fix @command-slate ", caret: 19 });
});

test("a mention mid-text keeps one space before what follows", () => {
  const text = "ask @co about it";
  const out = completed(text, mentionAt(text, 7)!, "command-slate");
  assert.deepEqual(out, { text: "ask @command-slate about it", caret: 19 });
});

test("a bare @ completes too", () => {
  const out = completed("@", mentionAt("@", 1)!, "api");
  assert.deepEqual(out, { text: "@api ", caret: 5 });
});

test("a composer offers the workspace's other open threads, its own repos' first, then the latest active", () => {
  const threads = offered();
  assert.deepEqual(threads.map((t) => t.id), ["t-new-web", "t-old-web", "t-api", "t-blank"]);
  assert.deepEqual(threads.map((t) => t.shared), [true, true, false, false]);
  assert.deepEqual(threads[0]!.repos, ["acme-web", "acme-docs"]);
  assert.equal(threads[3]!.title, "Untitled thread");
});

test("a thread with no repos shares none, and a lone thread is offered nothing", () => {
  assert.deepEqual(threadOptions(THREADS, "t-blank", "Untitled thread").map((t) => t.shared), [false, false, false, false]);
  assert.deepEqual(threadOptions([THREADS[0]!], "t-here", "Untitled thread"), []);
});

test("a bare @ lists the threads in their own order, capped", () => {
  assert.deepEqual(threadCandidates(offered(), [], "").map((t) => t.id), ["t-new-web", "t-old-web", "t-api", "t-blank"]);
  assert.deepEqual(threadCandidates(offered(), [], "", 2).map((t) => t.id), ["t-new-web", "t-old-web"]);
});

test("typing narrows the threads: a title starting with it, then a word of one, then a title holding it", () => {
  // "Login rate limiter" starts with it; "Fix the login redirect" has a word that does.
  assert.deepEqual(threadCandidates(offered(), [], "log").map((t) => t.id), ["t-api", "t-old-web"]);
  assert.deepEqual(threadCandidates(offered(), [], "ogi").map((t) => t.id), ["t-old-web", "t-api"]);
  assert.deepEqual(threadCandidates(offered(), [], "mode").map((t) => t.id), ["t-new-web"]);
  assert.deepEqual(threadCandidates(offered(), [], "nothing-like-it"), []);
});

test("a thread already picked is not offered again", () => {
  assert.deepEqual(threadCandidates(offered(), ["t-api"], "log").map((t) => t.id), ["t-old-web"]);
});

test("the query a mention carries is lower case, so a title matches whatever its case", () => {
  const text = "as in @LOGIN";
  const mention = mentionAt(text, text.length)!;
  assert.equal(mention.query, "login");
  assert.deepEqual(threadCandidates(offered(), [], mention.query).map((t) => t.id), ["t-api", "t-old-web"]);
});

test("a picked thread takes its @word out of the text, as a picked repo does", () => {
  const text = "do it as @log did";
  assert.deepEqual(without(text, mentionAt(text, 13)!), { text: "do it as did", caret: 9 });
  assert.deepEqual(without("@log", mentionAt("@log", 4)!), { text: "", caret: 0 });
});

/** A busy workspace: twenty threads, the last ones the most recently active. */
const MANY = Array.from({ length: 20 }, (_, i) => ({
  id: `t-${i}`,
  title: i === 3 ? "Ship the billing export" : `Chore ${i}`,
  folders: ["/w/acme-web"],
  worktrees: [{ branch: i === 17 ? "release/2.4" : `feature/chore-${i}` }],
  lastActiveAt: `2026-12-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
}));

test("typing searches every thread, not only the first rows a bare @ lists", () => {
  const all = threadOptions(MANY, undefined, "Untitled thread");
  assert.equal(threadCandidates(all, [], "").length, 8);
  // The oldest thread sorts last, far past the eight a bare @ shows.
  assert.equal(all.at(-1)!.id, "t-0");
  assert.deepEqual(threadCandidates(all, [], "billing").map((t) => t.id), ["t-3"]);
  // Nineteen titles hold it, and the billing thread's branch does: none capped.
  const chores = threadCandidates(all, [], "chore");
  assert.equal(chores.length, 20);
  assert.equal(chores.at(-1)!.id, "t-3");
});

test("a branch or a repo finds a thread its title does not", () => {
  const all = threadOptions(MANY, undefined, "Untitled thread");
  assert.deepEqual(threadCandidates(all, [], "release/2.4").map((t) => t.id), ["t-17"]);
  assert.deepEqual(all.find((t) => t.id === "t-17")!.branches, ["release/2.4"]);
  assert.equal(threadCandidates(threadOptions(THREADS, undefined, "Untitled thread"), [], "acme-api")[0]!.id, "t-api");
});

test("a teammate's composer, in no thread, offers every thread but the archived ones", () => {
  const ids = threadOptions(THREADS, undefined, "Untitled thread").map((t) => t.id);
  assert.ok(ids.includes("t-here"));
  assert.ok(!ids.includes("t-gone"));
  assert.ok(!threadCandidates(threadOptions(THREADS, undefined, "Untitled thread"), [], "archived").length);
});

test("each thread carries its state, and merged or abandoned work sorts after work still going", () => {
  const threads = [
    { id: "t-merged", title: "Merged", outcome: "merged", lastActiveAt: "2026-12-09T10:00:00Z" },
    { id: "t-waiting", title: "Waiting", needsYou: "Which icon?", lastActiveAt: "2026-12-01T10:00:00Z" },
    { id: "t-done", title: "Done", finished: "Shipped", lastActiveAt: "2026-12-02T10:00:00Z" },
    { id: "t-dropped", title: "Dropped", outcome: "abandoned", lastActiveAt: "2026-12-08T10:00:00Z" },
  ];
  const offered = threadOptions(threads, undefined, "Untitled thread");
  assert.deepEqual(offered.map((t) => [t.id, t.state]), [
    ["t-done", "finished"],
    ["t-waiting", "needsYou"],
    ["t-merged", "merged"],
    ["t-dropped", "abandoned"],
  ]);
});

test("repos are still offered by name alone, whatever threads there are", () => {
  const folders = ["/w/acme-api", "/w/acme-web", "/w/login-service"];
  assert.deepEqual(candidates(folders, [], "log"), ["/w/login-service"]);
  assert.deepEqual(candidates(folders, [], "acme"), ["/w/acme-api", "/w/acme-web"]);
  assert.deepEqual(candidates(folders, [], "web"), ["/w/acme-web"]);
});
