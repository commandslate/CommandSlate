// Threads on paired computers, as a phone lists, starts and answers them: each
// ask goes to the thread's own computer and to no other, one that is away
// holds nothing up, and a phone is told nothing of where a computer is.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PHONE_NEEDS, type PhoneNews } from "../../shared/phone.ts";
import { AskFailed, environmentId, pathless } from "./computers.ts";
import { type FeedEngine, type Forward, PhoneFeed, projectId, Refused, repoId, runId } from "./feed.ts";

/** Both computers keep the space at the same folder: a path never tells them apart. */
const DIR = "/data/workspaces/a";
const ENV = "env-secret-1";
const FAR = environmentId(ENV);
const APP = "/home/me/app";
const URL = "gitlab.com/acme/app";

type Asked = RequestBody & Record<string, unknown>;
type Handlers = Record<string, (body: Asked) => object>;
const no = (message: string, code = "refused"): never => {
  throw new AskFailed(message, true, code);
};

function engine(handlers: Handlers, capabilities: readonly string[] = [...PHONE_NEEDS, "tsetup1", "wset1"]) {
  const asked: Asked[] = [];
  const it: FeedEngine & { asked: Asked[]; handlers: Handlers; of(type: string): Asked[] } = {
    asked,
    handlers,
    capabilities,
    ask: async (body) => {
      asked.push(body as Asked);
      return (handlers[body.type]?.(body as Asked) ?? { type: "ok" }) as Reply;
    },
    of: (type) => asked.filter((one) => one.type === type),
  };
  return it;
}

const agent = (id: string) => ({ id, name: id, installed: true, models: [{ id: `${id}-1`, name: "One", primary: true }], efforts: ["low"] });
const home = (over: Handlers = {}) =>
  engine({
    workspaces: () => ({
      type: "workspaces",
      workspaces: [
        { name: "a", label: "Alpha", workspaceDir: DIR, folders: [APP], sharedId: "s-1", icon: "" },
        { name: "none", label: "", workspaceDir: "/data/none", folders: [], threadsHome: true },
      ],
    }),
    providers: () => ({ type: "providers", providers: [agent("claude")] }),
    threads: (b) => ({ type: "threads", threads: b.workspaceDir === DIR ? [{ id: "t-here", title: "Here", createdAt: "2026-01-02" }] : [] }),
    threadList: () => ({ type: "threadList", rows: [] }),
    ensureSharedId: () => ({ type: "workspaceShareDef", workspaceDir: DIR, sharedId: "s-1", name: "a", repos: [] }),
    lanStatus: () => ({ type: "lanStatus", hostName: "Desk" }),
    workspaceSettings: () => ({ type: "workspaceSettings", values: {} }),
    preflightRemoteThread: () => ({ type: "remoteThreadPreflight", ok: true, repos: [{ name: "app", folder: APP, remoteUrl: `git@${URL}.git`, normalizedUrl: URL, status: "ok" }] }),
    ...over,
  });
const away = (over: Handlers = {}, capabilities?: readonly string[]) =>
  engine({
    workspaces: () => ({ type: "workspaces", workspaces: [{ name: "a", label: "Alpha", workspaceDir: DIR, folders: [], sharedId: "s-1", mirroredFrom: "Desk" }] }),
    providers: () => ({ type: "providers", providers: [agent("codex")] }),
    threads: () => ({ type: "threads", threads: [{ id: "t-far", title: "Far", createdAt: "2026-01-01" }] }),
    threadList: () => ({ type: "threadList", rows: [{ id: "t-far", working: true, waitingOnYou: false, questions: 0 }] }),
    mirrorWorkspace: () => ({ type: "workspaceMirrored", workspaceDir: DIR, repos: [] }),
    setWorkspaceSettings: (b) => ({ type: "workspaceSettings", values: b.values }),
    prepareMirroredRepos: () => ({ type: "mirroredReposPrepared", repos: [{ name: "app", normalizedUrl: URL, path: "/srv/clones/app", cloned: true, orphaned: false, remoteUrl: "" }] }),
    createThread: () => ({ type: "thread", thread: { id: "t-made", title: "fix it" } }),
    ...over,
  }, capabilities);

const until = async (when: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (when()) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  assert.fail(`never: ${what}`);
};

async function feeding(t: TestContext, { here = home(), there = away(), thread, forward }: { here?: ReturnType<typeof home>; there?: ReturnType<typeof away> | null; thread?: string; forward?: Forward } = {}) {
  const feed = new PhoneFeed(undefined, undefined, forward);
  const heard: PhoneNews[] = [];
  feed.connected(here);
  feed.paired([{ id: ENV, name: "Big Box" }], { [DIR]: ENV });
  if (there) feed.host(ENV, there);
  const stop = feed.listen({ ...(thread ? { thread } : {}), tell: (news) => heard.push(news) });
  t.after(() => (stop(), feed.stop()));
  const last = <E extends PhoneNews["event"]>(event: E) => (heard.filter((news) => news.event === event).at(-1) as Extract<PhoneNews, { event: E }> | undefined)?.data as Extract<PhoneNews, { event: E }>["data"] | undefined;
  const listed = (id: string) => last("threads")?.find((one) => one.id === id);
  await until(() => !!listed("t-here") && (!there || !!listed("t-far")), "the first lists");
  return { feed, here, there: there!, heard, last, listed, stop };
}
const START = { verb: "start", project: projectId(DIR), text: "fix it", environment: FAR } as const;
/** Every request made of [one] says nothing of the thread, project or clones on the other computer. */
const never = (one: ReturnType<typeof engine>, ...words: string[]) => {
  for (const word of words) assert.ok(!JSON.stringify(one.asked).includes(word), `${word} reached the wrong computer`);
};

test("a phone is told each computer by name and digest, its agents, and the project's own pick; never where it is", async (t) => {
  const { heard, last, listed } = await feeding(t);
  const [mine, box] = last("environments")!;
  assert.deepEqual([mine!.id, mine!.ready], ["local", true]);
  assert.deepEqual([box!.id, box!.name, box!.ready, box!.agents?.map((a) => a.id)], [FAR, "Big Box", true, ["codex"]]);
  assert.equal(last("projects")!.find((p) => p.name === "Alpha")!.environment, FAR);
  assert.equal(listed("t-far")!.computer, "Big Box");
  assert.equal(listed("t-far")!.working, true);
  assert.equal(listed("t-here")!.computer, undefined);
  const told = JSON.stringify(heard);
  for (const secret of [ENV, DIR, "pinnedCert", "deviceId", "routes", "workspaceDir", "sharedId"]) assert.ok(!told.includes(secret), secret);
});

test("a remote thread's asks reach its own computer and never this one's engine", async (t) => {
  const chat = { type: "threadChat", threadId: "t-far", messages: [], more: false, live: true, working: true, provider: "codex", question: { requestId: "q", options: [{ label: "A" }], multi: false } };
  const { feed, here, there } = await feeding(t, { there: away({ readThreadChat: () => chat, threadTuning: () => ({ type: "tuning", provider: "codex" }), setThreadTuning: () => ({ type: "tuning", provider: "codex", model: "codex-1" }) }) });
  await feed.act({ verb: "reply", thread: "t-far", text: "go on" });
  await feed.act({ verb: "stopTurn", thread: "t-far" });
  await feed.act({ verb: "answer", thread: "t-far", requestId: "q", selected: ["A"] });
  assert.ok((await feed.act({ verb: "earlier", thread: "t-far", before: "m" })).page);
  await feed.act({ verb: "rename", thread: "t-far", title: "New" });
  assert.deepEqual((await feed.act({ verb: "tune", thread: "t-far", model: "codex-1" })).tuning, { agent: "codex", model: "codex-1" });
  // This computer's agent is not one of that computer's.
  await assert.rejects(feed.act({ verb: "tune", thread: "t-far", agent: "claude" }), /no such agent/);
  for (const type of ["queueTurn", "stopThread", "answerQuestion", "renameThread"]) assert.equal(there.of(type)[0]?.threadId, "t-far", type);
  never(here, "t-far", ENV, FAR);
  await feed.act({ verb: "reply", thread: "t-here", text: "and you" });
  never(there, "t-here");
});

test("a reference across computers, and a picture for a computer that cannot take one, are refused before anything is sent", async (t) => {
  const { feed, here, there } = await feeding(t);
  await assert.rejects(feed.act({ verb: "reply", thread: "t-far", text: "see", refs: ["t-here"] }), Refused);
  await assert.rejects(feed.act({ verb: "reply", thread: "t-here", text: "see", refs: ["t-far"] }), Refused);
  await assert.rejects(feed.takesPhotos({ verb: "reply", thread: "t-far", text: "see", photos: ["p"] }), /Big Box .*cannot take pictures/);
  await assert.rejects(feed.takesPhotos({ ...START, photos: ["p"] }), /pictures/);
  await assert.rejects(feed.act({ ...START, photos: ["p"] }, ["/data/phone/photos/p.png"]), /pictures/);
  await feed.takesPhotos({ verb: "reply", thread: "t-here", text: "see", photos: ["p"] });
  assert.deepEqual([...here.of("queueTurn"), ...there.of("queueTurn"), ...there.of("createThread"), ...there.of("mirrorWorkspace")], []);
});

test("a picture goes to the thread's own computer before its turn; one that does not arrive sends and makes nothing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "phone-photos-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const photos = ["phone-1.png", "phone-2.png"].map((name) => join(dir, name));
  for (const photo of photos) writeFileSync(photo, "png");
  const takes = [...PHONE_NEEDS, "tsetup1", "wset1", "files1"];
  const put = (b: Asked) => ({ type: "filePut", path: `/srv/dropped/${b.name}`, name: b.name });
  const { feed, here, there, last } = await feeding(t, { there: away({ putFile: put }, takes) });
  assert.deepEqual(last("environments")!.map((one) => one.photos), [true, true]);
  const spent = photos.map(() => "p");
  await feed.takesPhotos({ ...START, photos: spent });
  await feed.act({ ...START, photos: spent }, photos);
  await feed.act({ verb: "reply", thread: "t-far", text: "see", photos: spent }, photos);
  for (const turn of there.of("queueTurn")) assert.deepEqual(turn.attachments, ["/srv/dropped/phone-1.png", "/srv/dropped/phone-2.png"]);
  const order = there.asked.map((a) => a.type);
  assert.deepEqual(order.filter((type) => type === "putFile" || type === "createThread").slice(0, 3), ["putFile", "putFile", "createThread"]);
  for (const body of [...there.asked, ...here.asked]) assert.ok(!JSON.stringify(body).includes(JSON.stringify(dir).slice(1, -1)), "this computer's folder was told");
  never(here, "/srv/dropped", "t-far");

  const made = [there.of("createThread").length, there.of("queueTurn").length];
  there.handlers.putFile = (b) => (b.name === "phone-2.png" ? no("no space left on '/srv/dropped/phone-2.png'") : put(b));
  await assert.rejects(feed.act({ ...START, photos: spent }, photos), (e: Error) => e instanceof Refused && /could not be sent to Big Box/.test(e.message) && !/srv/.test(e.message));
  await assert.rejects(feed.act({ verb: "reply", thread: "t-far", text: "see", photos: spent }, photos), /could not be sent/);
  assert.deepEqual([there.of("createThread").length, there.of("queueTurn").length], made);
});

test("a start on another computer sends the project, clones every repo, then makes the thread there and only there", async (t) => {
  const { feed, here, there, listed } = await feeding(t);
  const done = await feed.act({ ...START, agent: "codex", model: "codex-1", repos: [repoId(APP)] });
  assert.deepEqual(done, { thread: "t-made" });
  const order = there.asked.map((a) => a.type).filter((type) => ["mirrorWorkspace", "setWorkspaceSettings", "prepareMirroredRepos", "createThread", "setThreadTuning", "queueTurn"].includes(type));
  assert.deepEqual(order, ["mirrorWorkspace", "setWorkspaceSettings", "prepareMirroredRepos", "createThread", "setThreadTuning", "queueTurn"]);
  assert.deepEqual(there.of("createThread")[0], { type: "createThread", workspaceDir: DIR, title: "fix it", provisionalTitle: true, provider: "codex", repos: ["/srv/clones/app"] });
  assert.equal(there.of("queueTurn")[0]!.text, "fix it");
  assert.equal(listed("t-made")!.computer, "Big Box");
  assert.deepEqual([here.of("createThread"), here.of("queueTurn")], [[], []]);
  never(here, "/srv/clones", "t-made");
});

test("a project the other computer set up for itself is listed and started in, and is never loosened", async (t) => {
  const OWN = "/srv/own";
  let asks = false;
  const there = away(
    {
      workspaces: () => ({ type: "workspaces", workspaces: [{ name: "mine", label: "Mine", workspaceDir: OWN, folders: ["/srv/code/app"] }] }),
      threads: (b) => ({ type: "threads", threads: b.workspaceDir === OWN ? [{ id: "t-far", title: "Far", createdAt: "2026-01-01" }] : [] }),
      mirrorWorkspace: () => ({ type: "workspaceMirrored", workspaceDir: OWN, repos: [], linked: true }),
    },
    [...PHONE_NEEDS, "tsetup1", "wset1", "envown1"],
  );
  const here = home({
    ensureSharedId: () => ({ type: "workspaceShareDef", workspaceDir: DIR, sharedId: "s-1", name: "a", repos: [{ name: "app", remoteUrl: URL }] }),
    workspaceSettings: () => ({ type: "workspaceSettings", values: asks ? { director_approval_mode: "prompt" } : {} }),
  });
  const { feed, listed } = await feeding(t, { here, there });
  assert.equal(listed("t-far")?.computer, "Big Box");
  assert.ok(there.of("mirrorWorkspace").every((one) => one.links === true && one.linkOnly === true), "looking makes nothing");
  await feed.act({ ...START, repos: [repoId(APP)] });
  assert.equal(there.of("createThread")[0]!.workspaceDir, OWN);
  assert.deepEqual(there.of("setWorkspaceSettings"), []);
  asks = true;
  await feed.act({ ...START, repos: [repoId(APP)] });
  assert.deepEqual(there.of("setWorkspaceSettings").map((one) => one.values), [{ director_approval_mode: "prompt" }]);
});

test("a start that cannot be whole makes nothing, and says why in plain words", async (t) => {
  const refusals: [Handlers, Handlers, RegExp][] = [
    [{ preflightRemoteThread: () => ({ type: "remoteThreadPreflight", ok: false, repos: [{ name: "app", folder: APP, status: "no_remote" }] }) }, {}, /app has no git remote/],
    [{ preflightRemoteThread: () => ({ type: "remoteThreadPreflight", ok: false, repos: [{ name: "app", folder: APP, status: "unpushed_commits", baseBranch: "main", aheadCount: 2 }] }) }, {}, /2 local commits not pushed/],
    [{}, { prepareMirroredRepos: () => ({ type: "mirroredReposPrepared", repos: [] }) }, /app could not be cloned on Big Box/],
    [{}, { prepareMirroredRepos: () => no("fatal: could not write '/srv/clones/app/.git'") }, /^(?!.*srv).*fatal/],
    // A project that asks first is never started where its threads would not.
    [{ workspaceSettings: () => ({ type: "workspaceSettings", values: { director_approval_mode: "prompt" } }) }, { setWorkspaceSettings: () => ({ type: "workspaceSettings", values: {} }) }, /Nothing was started/],
  ];
  for (const [mine, theirs, why] of refusals) {
    const { feed, there, here } = await feeding(t, { here: home(mine), there: away(theirs) });
    await assert.rejects(feed.act({ ...START, repos: [repoId(APP)] }), (e: Error) => e instanceof Refused && why.test(e.message) && !/srv/.test(e.message), String(why));
    assert.deepEqual([...there.of("createThread"), ...here.of("createThread")], [], String(why));
  }
});

test("a first message that computer turns down takes the thread back", async (t) => {
  const { feed, there, listed } = await feeding(t, { there: away({ queueTurn: () => no("no account is signed in") }) });
  await assert.rejects(feed.act(START), /no account is signed in/);
  assert.deepEqual(there.of("archiveThread"), [{ type: "archiveThread", workspaceDir: DIR, threadId: "t-made", archived: true }]);
  assert.equal(listed("t-made"), undefined);
});

test("a computer is taken only by an id the list gave, and one that is away or too old is refused by name", async (t) => {
  const { feed, here } = await feeding(t, { there: null });
  for (const environment of [ENV, environmentId("env-other"), "Big Box"]) await assert.rejects(feed.act({ ...START, environment }), /no such computer/, environment);
  await assert.rejects(feed.act(START), /Big Box is offline/);
  feed.host(ENV, engine({}, []));
  await assert.rejects(feed.act(START), /too old/);
  feed.host(ENV, away());
  await assert.rejects(feed.act({ ...START, project: projectId("/data/none") }), /this computer alone/);
  assert.deepEqual([here.of("createThread"), here.of("ensureSharedId")], [[], []]);
});

/** Everything a paired computer of this version can do. */
const FULL = [...PHONE_NEEDS, "tsetup1", "wset1", "files1", "fedit1", "tun1", "cfm2", "tgrp2"];

test("every ask about a remote thread goes to its own computer, and its folders stay there", async (t) => {
  const pty = (sessionId: string, paneId: string) => ({ sessionId, key: { boardDir: DIR, paneId }, running: true, label: "Terminal", kind: "pty" });
  const there = away(
    {
      list: () => ({ type: "sessions", sessions: [pty("s1", "deck-term-t-far-1"), pty("s2", "deck-term-t-other-1")] }),
      runList: () => ({ type: "runList", groups: [{ threadId: "t-far", sessions: [{ sessionId: "r1", threadId: "t-far", title: "dev", running: true, url: "http://localhost:5173/x", byAgent: false }] }] }),
      attach: (b) => ({ type: "attached", sessionId: b.sessionId }),
      spawn: () => ({ type: "spawned", sessionId: "s3" }),
      pullRequests: () => ({ type: "pullRequests", repos: [] }),
      threadChecks: () => ({ type: "threadChecks", repos: [] }),
      sideChats: () => ({ type: "sideChats", chats: [] }),
      threadGit: () => ({ type: "threadGit", checkouts: [{ folder: "/srv/clones/app", path: "/srv/trees/app", error: "fatal: '/srv/trees/app' is gone" }, { folder: "/srv/clones/web", path: "/srv/trees/web", branch: "fix" }] }),
      gitWrite: () => ({ type: "gitWritten", ok: false, message: "could not lock '/srv/trees/web/.git/index'" }),
      harnessAccounts: () => ({ type: "harnessAccounts", providers: [] }),
      readThreadChat: () => ({ type: "threadChat", threadId: "t-far", messages: [{ id: "m1", kind: "user", text: "do it" }] }),
      nameThread: () => ({ type: "threadName", title: "Better" }),
    },
    FULL,
  );
  const { feed, here, heard } = await feeding(t, { there, forward: async (env, port) => (env === ENV && port === 5173 ? { ok: true, port: 40_000 } : { ok: false, reason: "no" }) });
  const on = { thread: "t-far" };
  const answers = [
    await feed.act({ verb: "prs", ...on }),
    await feed.act({ verb: "checks", ...on }),
    await feed.act({ verb: "sideAsk", ...on, text: "why" }),
    await feed.act({ verb: "terms", ...on }),
    await feed.act({ verb: "termOpen", ...on }),
    await feed.act({ verb: "termEnd", ...on, term: runId("s1") }),
    await feed.act({ verb: "runs", ...on }),
    await feed.act({ verb: "git", ...on }),
    await feed.act({ verb: "gitDo", ...on, repo: repoId("/srv/clones/web"), op: "push" }),
    await feed.act({ verb: "accounts", ...on }),
    await feed.act({ verb: "pin", ...on, pinned: true }),
    await feed.act({ verb: "snooze", ...on, hours: 1 }),
    await feed.act({ verb: "tidy", ...on, tidied: true }),
    await feed.act({ verb: "retitle", ...on }),
  ];
  assert.equal(there.of("renameThread")[0]!.title, "Better");
  // A shell there is that computer's own, never this one's.
  assert.deepEqual([there.of("spawn")[0]!.hostShell, there.of("spawn")[0]!.commandLine], [true, "/bin/sh -l"]);
  await assert.rejects(feed.act({ verb: "termEnd", ...on, term: runId("s2") }), /no such terminal/);
  await assert.rejects(feed.act({ verb: "gitDo", ...on, repo: repoId(APP), op: "push" }), /no such repo/);
  // Its web app comes through the tunnel to this computer's loopback.
  assert.deepEqual(await feed.runTarget("t-far", runId("r1")), { port: 40_000, path: "/x" });
  never(here, "t-far", "/srv", ENV);
  const told = JSON.stringify([answers, heard]);
  for (const secret of ["/srv", DIR, ENV, "s1\"", "hostShell"]) assert.ok(!told.includes(secret), secret);
});

test("a file of a remote thread is read and saved by its own computer, never on this disk", async (t) => {
  // The same path is a real checkout here, which must stay as it is.
  const checkout = mkdtempSync(join(tmpdir(), "phone-decoy-"));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  writeFileSync(join(checkout, "a.ts"), "here\n");
  let file = "there\n";
  const files: Handlers = {
    threadGit: () => ({ type: "threadGit", checkouts: [{ folder: "/srv/clones/app", path: checkout }] }),
    getFile: () => ({ type: "fileData", size: file.length, offset: 0, data: Buffer.from(file).toString("base64") }),
    putFile: (b) => {
      if (b.expect !== createHash("sha256").update(file).digest("hex")) return no("the file has changed since it was read");
      file = Buffer.from(b.data as string, "base64").toString();
      return { type: "filePut", path: b.path, size: file.length };
    },
  };
  const { feed, here, there } = await feeding(t, { there: away(files, FULL) });
  const at = { thread: "t-far", repo: repoId("/srv/clones/app"), path: "a.ts" };
  const read = (await feed.act({ verb: "file", ...at })).file;
  assert.ok(read?.kind === "text" && read.text === "there\n");
  const { version } = read as { version: string };
  assert.equal((await feed.act({ verb: "fileSave", ...at, text: "new\n", version })).saved?.ok, true);
  assert.equal(file, "new\n");
  assert.deepEqual((await feed.act({ verb: "fileSave", ...at, text: "late\n", version })).saved, { ok: false, why: "changed" });
  assert.deepEqual((await feed.act({ verb: "file", ...at, path: ".git/config" })).file, { kind: "refused", why: "outside" });
  assert.deepEqual([file, readFileSync(join(checkout, "a.ts"), "utf8")], ["new\n", "here\n"]);
  assert.deepEqual(there.of("getFile")[0], { type: "getFile", workspaceDir: DIR, threadId: "t-far", repo: "app", path: "a.ts", offset: 0 });
  never(here, "t-far", "a.ts");
  // One that cannot check the version as it writes is never asked to.
  feed.host(ENV, away(files, [...PHONE_NEEDS, "files1"]));
  await assert.rejects(feed.act({ verb: "fileSave", ...at, text: "x", version }), /too old to save a file safely/);
});

test("a shown file is read on the computer its thread is on", async (t) => {
  const { feed, here, there } = await feeding(t, { there: away({ readShownFile: (b) => (b.path === "/srv/shown/p.png" ? { type: "shownFileData", base64: "aGk=", mime: "image/png", stamp: "1" } : no("file not found")) }, FULL), thread: "t-far" });
  feed.chat({ type: "threadChatUpdate", threadId: "t-far", messages: [{ id: "m1", seq: 1, kind: "assistant", shown: { title: "Pic", path: "/srv/shown/p.png" } }], full: true, live: true, working: false } as unknown as Parameters<typeof feed.chat>[0], ENV);
  assert.deepEqual((await feed.act({ verb: "shown", thread: "t-far", message: "m1" })).shown, { title: "Pic", kind: "image", mime: "image/png", data: "aGk=" });
  await assert.rejects(feed.act({ verb: "shown", thread: "t-far", message: "m2" }), /could not be shown/);
  assert.equal(there.of("readShownFile").length, 1);
  assert.deepEqual(here.of("readShownFile"), []);
});

test("a card another computer asks with is named by it, and its yes reaches that computer alone", async (t) => {
  const { feed, here, there, last } = await feeding(t, { there: away({}, FULL) });
  assert.equal(there.of("watchThreads")[0]!.answersConfirms, true);
  const card = (title: string) => ({ type: "operatorConfirm", requestId: "r1", kind: "push", by: "Claude", title, detail: ["from '/srv/trees/app'", "2 commits"] }) as unknown as Reply;
  feed.hostHeard(ENV, card("Push far"));
  const far = last("confirm")!;
  assert.deepEqual([far.by, far.title, far.detail], ["Claude on Big Box", "Push far", ["from 'app'", "2 commits"]]);
  // This computer's own waits behind it, under the same id.
  feed.heard(card("Push here"));
  assert.equal(last("confirm")!.id, far.id);
  await feed.act({ verb: "confirm", confirm: far.id, approve: true });
  assert.deepEqual(there.of("answerOperatorConfirm"), [{ type: "answerOperatorConfirm", requestId: "r1", approve: true }]);
  assert.deepEqual(here.of("answerOperatorConfirm"), []);
  feed.hostHeard(ENV, { type: "operatorConfirmClosed", requestId: "r1" } as Reply);
  assert.equal(last("confirm")!.title, "Push here");
  await assert.rejects(feed.act({ verb: "confirm", confirm: far.id, approve: true }), /no longer waiting/);
  // The same words from the other computer are another card, and one that drops takes its card with it.
  feed.heard({ type: "operatorConfirmClosed", requestId: "r1" } as Reply);
  feed.hostHeard(ENV, card("Push here"));
  feed.host(ENV, null);
  assert.equal(last("confirm"), null);
  assert.equal(there.of("answerOperatorConfirm").length, 1);
});

test("two computers' terminals under one id are never mixed", async (t) => {
  const typed: string[] = [];
  const terminal = (thread: string): Handlers => ({
    list: () => ({ type: "sessions", sessions: [{ sessionId: "s", key: { boardDir: DIR, paneId: `deck-term-${thread}-1` }, running: true, label: "Terminal", kind: "pty" }] }),
    runList: () => ({ type: "runList", groups: [] }),
    attach: () => ({ type: "attached", sessionId: "s" }),
  });
  const here = home(terminal("t-here"));
  const there = away(terminal("t-far"), FULL);
  here.input = (_id, data) => void typed.push(`here ${data}`);
  there.input = (_id, data) => void typed.push(`there ${data}`);
  const { feed } = await feeding(t, { here, there });
  const term = runId("s");
  await feed.act({ verb: "term", thread: "t-far", term });
  await feed.act({ verb: "term", thread: "t-here", term });
  feed.output("s", Buffer.from("far words"), ENV);
  feed.output("s", Buffer.from("near words"));
  assert.equal((await feed.act({ verb: "termType", thread: "t-far", term, text: "ls" })).term?.text, "far words");
  assert.equal((await feed.act({ verb: "term", thread: "t-here", term })).term?.text, "near words");
  assert.deepEqual(typed, ["there ls"]);
});

test("the archive, the search and the groups take in a remote thread, each through the computer that keeps it", async (t) => {
  const hit = (threadId: string, at: number) => ({ threadId, workspaceDir: DIR, mine: true, at, text: "word", start: 0, end: 4 });
  const groups = [{ id: "g1", name: "Now", threadIds: [] as string[] }];
  const here = home({
    searchMessages: () => ({ type: "messagesFound", hits: [hit("t-here", 1), hit("t-far", 9)], left: 0 }),
    threadGroups: () => ({ type: "threadGroups", groups, updatedAt: 1 }),
    setThreadGroup: (b) => ({ type: "threadGroups", groups: [{ ...groups[0]!, threadIds: [b.threadId] }], updatedAt: 2 }),
  });
  here.capabilities = FULL;
  const old = { id: "t-old", title: "Old", createdAt: "2026-01-01", archivedAt: "2026-02-01" };
  const there = away({ searchMessages: () => ({ type: "messagesFound", hits: [hit("t-far", 2)], left: 0 }), threads: () => ({ type: "threads", threads: [{ id: "t-far", title: "Far", createdAt: "2026-01-01" }, old] }) }, FULL);
  const { feed, listed } = await feeding(t, { here, there });
  assert.deepEqual((await feed.act({ verb: "search", text: "word" })).hits!.map((one) => [one.thread, one.at]), [["t-far", 2], ["t-here", 1]]);
  assert.deepEqual((await feed.act({ verb: "archived" })).archived, [{ id: "t-old", title: "Old", space: "Alpha", at: "2026-02-01", computer: "Big Box" }]);
  await feed.act({ verb: "restore", thread: "t-old" });
  assert.deepEqual(there.of("archiveThread"), [{ type: "archiveThread", workspaceDir: DIR, threadId: "t-old", archived: false }]);
  assert.deepEqual(here.of("archiveThread"), []);
  // Groups are the space's, kept here under the thread's name alone, and the same on each computer that has it.
  assert.deepEqual((await feed.act({ verb: "group", thread: "t-far", group: "g1" })).groups, [{ id: "g1", name: "Now", on: true }]);
  assert.deepEqual(here.of("setThreadGroup"), [{ type: "setThreadGroup", workspaceDir: DIR, threadId: "t-far", groupId: "g1", elsewhere: true }]);
  assert.equal(there.of("putThreadGroups")[0]!.updatedAt, 2);
  groups[0]!.threadIds = ["t-far"];
  await until(() => listed("t-far")!.group === "Now", "the group in the list");
});

test("a computer that drops keeps its threads listed as they were, refuses their asks, and holds up nothing here", async (t) => {
  const row = { id: "t-far", working: true, waitingOnYou: false, questions: 0, watching: { count: 1, agents: 1, label: "Look", since: 5 } };
  const { feed, there, last, listed, here } = await feeding(t, { there: away({ threadList: () => ({ type: "threadList", rows: [row] }) }) });
  assert.deepEqual(listed("t-far")!.watching, row.watching);
  feed.host(ENV, null);
  assert.equal(listed("t-far")!.watching, undefined);
  assert.equal(last("environments")![1]!.ready, false);
  assert.equal(listed("t-far")!.working, false, "nothing is known to be under way");
  await assert.rejects(feed.act({ verb: "reply", thread: "t-far", text: "go" }), /Big Box is offline/);
  assert.equal(there.of("queueTurn").length, 0);
  never(here, "t-far");
  // One that answers nothing at all.
  feed.host(ENV, { capabilities: PHONE_NEEDS, ask: () => new Promise(() => undefined) });
  here.handlers.threads = (b) => ({ type: "threads", threads: b.workspaceDir === DIR ? [{ id: "t-here", title: "Renamed" }] : [] });
  feed.heard({ type: "threadsChanged", workspaceDir: DIR } as Reply);
  await until(() => listed("t-here")!.title === "Renamed", "this computer's news");
  // Unpaired, its threads go.
  feed.paired([], {});
  assert.equal(listed("t-far"), undefined);
  assert.equal(last("environments")!.length, 1);
});

test("an open remote chat is watched on its own computer, again when that is back, and let go there", async (t) => {
  const { feed, here, there, heard, last, stop } = await feeding(t, { thread: "t-far" });
  await until(() => there.of("watchThread").length === 1, "the watch");
  const update = { type: "threadChatUpdate", threadId: "t-far", messages: [], full: true, delta: false, live: true, working: true } as unknown as Parameters<typeof feed.chat>[0];
  feed.chat(update);
  assert.equal(last("chat"), undefined, "this computer does not speak for another's thread");
  feed.chat({ ...update, threadId: "t-here" } as typeof update, ENV);
  feed.chat(update, ENV);
  assert.equal(heard.filter((n) => n.event === "chat").length, 1);
  feed.host(ENV, null);
  const back = away();
  feed.host(ENV, back);
  await until(() => back.of("watchThread").length === 1, "the watch after it came back");
  assert.equal(last("gone"), undefined);
  stop();
  assert.equal(back.of("unwatchThread").at(-1)?.threadId, "t-far");
  never(here, "t-far");
});

test("a chat opened before its computer is there is not told it is gone, and opens once it is listed", async (t) => {
  const { feed, heard } = await feeding(t, { there: null, thread: "t-far" });
  await new Promise((done) => setTimeout(done, 50));
  assert.ok(!heard.some((n) => n.event === "gone"));
  const there = away();
  feed.host(ENV, there);
  await until(() => there.of("watchThread").length === 1, "the watch");
});

test("what runs between turns reaches a phone as its name and state, never its command, output or folders", async (t) => {
  const watching = { count: 2, agents: 1, label: `node /home/me/secret-dir/watch.js ${"x".repeat(300)}`, since: 7 };
  // An older engine says only that it watches.
  const { feed, heard, last, listed } = await feeding(t, { here: home({ threadList: () => ({ type: "threadList", rows: [{ id: "t-here", waitingOnYou: false, questions: 0, watching }] }) }), thread: "t-here" });
  assert.equal(listed("t-here")!.working, true);
  assert.equal(listed("t-here")!.watching!.label.length, 120);
  const work = { id: "w1", kind: "command", label: "npm test\n  in C:\\Users\\me\\secret-dir\\app", command: "npm test --secret-dir", status: "running", startedAt: 3, outputFile: "/home/me/secret-dir/out", output: "secret-dir" };
  const update = { type: "threadChatUpdate", threadId: "t-here", messages: [], delta: true, live: true, working: false, watching, backgroundWork: [work] } as unknown as Parameters<typeof feed.chat>[0];
  feed.chat(update);
  assert.deepEqual(last("chat")!.backgroundWork, [{ id: "w1", kind: "command", label: "npm test in app", status: "running", startedAt: 3 }]);
  assert.deepEqual([last("chat")!.watching!.count, last("chat")!.watching!.agents, last("chat")!.watching!.since], [2, 1, 7]);
  // A null says it ended, which a phone has to hear.
  feed.chat({ ...update, watching: null, backgroundWork: null } as unknown as typeof update);
  assert.deepEqual([last("chat")!.watching, last("chat")!.backgroundWork], [null, null]);
  assert.ok(!JSON.stringify(heard).includes("secret-dir"));
});

test("paths are cut from another computer's words, and web addresses are not", () => {
  assert.equal(pathless("could not write '/srv/my clones/app/.git' or C:\\Users\\me\\app, see https://git-scm.com/docs and a/b"), "could not write '.git' or app, see https://git-scm.com/docs and a/b");
});
