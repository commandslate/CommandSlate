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
      if (b.type === "listTeam") return reply({ type: "team", workspaceDir: DIR, teammates: [{ id: "mate-1", name: "Ada", role: "Reviewer", hue: 200, face: {}, provider: "claude", state: "idle" }] });
      if (b.type === "readTeammateChat") return reply({ type: "teammateChat", workspaceDir: DIR, teammateId: b.teammateId, provider: "claude", live: false, working: false, messages: [{ id: "m1", kind: "assistant", text: "Hello" }] });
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

test("a phone reaches only a teammate the team list named, with words alone", async () => {
  const { feed, asked } = feedWith();
  await new Promise((done) => setTimeout(done, 50));
  const { team } = await feed.act({ verb: "team" });
  assert.equal(team?.length, 1);
  const ada = team![0]!;
  assert.deepEqual({ ...ada, id: "", project: "" }, { id: "", project: "", name: "Ada", role: "Reviewer", hue: 200, face: {}, agent: "claude", space: "Shop", state: "idle" });
  assert.notEqual(ada.id, "mate-1");

  for (const mate of ["mate-1", "nope"]) await assert.rejects(feed.act({ verb: "mateSay", mate, text: "hi" }), mate);
  assert.equal(asked.some((a) => a.type === "teammateTurn"), false);

  const { mate } = await feed.act({ verb: "mateSay", mate: ada.id, text: "look at the cache" });
  assert.deepEqual(asked.filter((a) => a.type === "teammateTurn"), [{ type: "teammateTurn", workspaceDir: DIR, teammateId: "mate-1", text: "look at the cache" }]);
  assert.equal(mate?.messages.length, 1);
  for (const type of ["saveTeammate", "removeTeammate", "teammateProposal", "clearTeammateChat"]) assert.equal(asked.some((a) => a.type === type), false, type);
  for (const body of [{ verb: "mateSay", mate: "m", text: "hi", attachments: ["/x"] }, { verb: "mateSay", mate: "m", text: "hi", workspaceDir: DIR }, { verb: "mateSay", mate: "m", text: " " }, { verb: "mate", mate: "m", outsideAgentId: "a" }, { verb: "team", workspaceDir: DIR }])
    assert.equal(phoneAct(body), null, JSON.stringify(body));
});

test("a phone snoozes only for a listed time and moves a thread only into a group its space has", async () => {
  assert.equal(phoneAct({ verb: "snooze", thread: "t", hours: 5 }), null);
  assert.equal(phoneAct({ verb: "snooze", thread: "t", hours: 24, until: 1 }), null);
  assert.equal(phoneAct({ verb: "group", thread: "t", group: "g", name: "x" }), null);
  assert.equal(phoneAct({ verb: "groups", thread: "t", create: "x" }), null);
  assert.deepEqual(phoneAct({ verb: "tidy", thread: "t", tidied: true }), { verb: "tidy", thread: "t", tidied: true });
});

test("a phone saves a teammate with a face of a face's own fields alone, for one teammate or one project", () => {
  const ok = { name: "Ada", hue: 1, agent: "claude", face: { body: "ghost", eyeSize: 0.4 } };
  assert.ok(phoneAct({ verb: "mateSave", project: "p", ...ok }));
  assert.equal(phoneAct({ verb: "mateSave", project: "p", mate: "m", ...ok }), null);
  assert.equal(phoneAct({ verb: "mateSave", ...ok }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", ...ok, face: { body: "ghost", folders: "x" } }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", ...ok, face: { path: "<script>" } }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", ...ok, hue: 9 }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", ...ok, access: "full" }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", ...ok, folders: ["/"] }), null);
});

test("a phone moves a thread to another agent by its id alone", () => {
  assert.deepEqual(phoneAct({ verb: "tune", thread: "t", agent: "codex" }), { verb: "tune", thread: "t", agent: "codex" });
  assert.equal(phoneAct({ verb: "tune", thread: "t", agent: "codex", provider: "x" }), null);
  assert.equal(phoneAct({ verb: "tune", thread: "t", agent: 5 }), null);
});

test("a phone names an account by its digest and never adds, signs in or removes one", () => {
  const slot = "0123456789abcdef0123456789abcdef";
  assert.deepEqual(phoneAct({ verb: "account", thread: "t", agent: "claude", slot }), { verb: "account", thread: "t", agent: "claude", slot });
  assert.deepEqual(phoneAct({ verb: "account", thread: "t", agent: "claude", slot, all: true }), { verb: "account", thread: "t", agent: "claude", slot, all: true });
  for (const extra of ["action", "code", "name", "slotId", "providerId"]) assert.equal(phoneAct({ verb: "account", thread: "t", agent: "claude", slot, [extra]: "add" }), null, extra);
  assert.equal(phoneAct({ verb: "account", thread: "t", agent: "claude", slot: "../home" }), null);
  assert.equal(phoneAct({ verb: "account", thread: "t", agent: "claude", slot, all: false }), null);
});

test("a teammate's model is a pick alone, and a stashed prompt is words alone", () => {
  assert.deepEqual(phoneAct({ verb: "mateTune", mate: "m", agent: "codex", effort: "high" }), { verb: "mateTune", mate: "m", agent: "codex", effort: "high" });
  assert.equal(phoneAct({ verb: "mateTune", mate: "m" }), null);
  for (const extra of ["folders", "access", "automations", "triggerSources", "values"]) assert.equal(phoneAct({ verb: "mateTune", mate: "m", model: "opus", [extra]: "full" }), null, extra);
  assert.deepEqual(phoneAct({ verb: "stashKeep", text: " later " }), { verb: "stashKeep", text: "later" });
  for (const extra of ["files", "workspaceDir", "repos", "refs"]) assert.equal(phoneAct({ verb: "stashKeep", text: "later", [extra]: ["C:/x"] }), null, extra);
  assert.equal(phoneAct({ verb: "stashDrop", stash: "../prompts" }), null);
  assert.equal(phoneAct({ verb: "mateSay", mate: "m", text: "see", photos: ["../x.png"] }), null);
});

test("a teammate's approval is a yes or a no, and its proposal keeps its own repo and branch", () => {
  assert.deepEqual(phoneAct({ verb: "mateApprove", mate: "m", requestId: "d:r", allow: true }), { verb: "mateApprove", mate: "m", requestId: "d:r", allow: true });
  for (const extra of ["remember", "always", "canRemember"]) assert.equal(phoneAct({ verb: "mateApprove", mate: "m", requestId: "d:r", allow: true, [extra]: true }), null, extra);
  assert.deepEqual(phoneAct({ verb: "mateProposal", mate: "m", proposal: "p", start: true, title: " Fix it ", brief: "Do this" }), { verb: "mateProposal", mate: "m", proposal: "p", start: true, title: "Fix it", brief: "Do this" });
  for (const extra of ["repo", "branch", "folder", "repos", "agent", "workspaceDir"]) assert.equal(phoneAct({ verb: "mateProposal", mate: "m", proposal: "p", start: true, [extra]: "main" }), null, extra);
  assert.equal(phoneAct({ verb: "mateProposal", mate: "m", proposal: "p", start: false, brief: "x" }), null);
});

test("a phone pauses, resumes or runs an automation and never writes one", () => {
  assert.deepEqual(phoneAct({ verb: "mateAuto", mate: "m", automation: "a", paused: true }), { verb: "mateAuto", mate: "m", automation: "a", paused: true });
  assert.deepEqual(phoneAct({ verb: "mateAuto", mate: "m", automation: "a", run: true }), { verb: "mateAuto", mate: "m", automation: "a", run: true });
  assert.equal(phoneAct({ verb: "mateAuto", mate: "m", automation: "a" }), null);
  assert.equal(phoneAct({ verb: "mateAuto", mate: "m", automation: "a", paused: false, run: true }), null);
  for (const extra of ["prompt", "when", "name", "automations", "cron", "secret"]) assert.equal(phoneAct({ verb: "mateAuto", mate: "m", automation: "a", run: true, [extra]: "x" }), null, extra);
  for (const extra of ["source", "triggerSources"]) assert.equal(phoneAct({ verb: "mateRefused", mate: "m", refused: "r", [extra]: true }), null, extra);
  assert.equal(phoneAct({ verb: "mateMemorySave", mate: "m" }), null);
  assert.equal(phoneAct({ verb: "mateMemorySave", mate: "m", text: "a", undo: true }), null);
  assert.equal(phoneAct({ verb: "mateMemorySave", mate: "m", text: "a", path: "C:/x" }), null);
});

test("an automation from a phone runs on a schedule, a cron line or a thread event, never a path, a mod or a webhook", () => {
  const base = { verb: "mateAutoSave", mate: "m", name: "Morning", prompt: "Review" };
  assert.deepEqual(phoneAct({ ...base, when: { every: "weekly", day: "fri", at: "17:00" } }), { ...base, when: { every: "weekly", day: "fri", at: "17:00" } });
  assert.deepEqual(phoneAct({ ...base, when: { cron: "30 8 * * 1-5" } }), { ...base, when: { cron: "30 8 * * 1-5" } });
  assert.deepEqual(phoneAct({ ...base, when: { on: "check.failed" } }), { ...base, when: { on: "check.failed" } });
  assert.deepEqual(phoneAct({ ...base, automation: "a" }), { ...base, automation: "a" });
  assert.equal(phoneAct(base), null);
  for (const when of [{ on: "webhook" }, { on: "file.changed", path: "C:/x" }, { on: "bot.trigger", source: "mod" }, { on: "thread.finished", path: "x" }, { every: "daily", at: "25:00" }, { every: "hourly", at: "09:00" }, { cron: "* * *" }, { cron: "* * * * * ; rm" }, { every: "daily", at: "09:00", secret: "s" }]) assert.equal(phoneAct({ ...base, when }), null, JSON.stringify(when));
  for (const extra of ["paused", "id", "automations", "triggerSources", "secret"]) assert.equal(phoneAct({ ...base, when: { on: "check.failed" }, [extra]: "x" }), null, extra);
  assert.equal(phoneAct({ verb: "mateAccess", mate: "m", access: "always" }), null);
  assert.equal(phoneAct({ verb: "mateAccess", mate: "m", access: "full", folders: ["C:/"] }), null);
  assert.equal(phoneAct({ verb: "mateRefused", mate: "m", refused: "r", allow: false }), null);
  assert.equal(phoneAct({ verb: "mateSave", mate: "m", name: "Ada", hue: 0, agent: "claude", face: {}, threadStart: "never" }), null);
});
