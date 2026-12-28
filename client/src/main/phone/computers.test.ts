// Threads on paired computers, as a phone lists, starts and answers them: each
// ask goes to the thread's own computer and to no other, one that is away
// holds nothing up, and a phone is told nothing of where a computer is.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { RequestBody } from "../../shared/bridge.ts";
import { PHONE_NEEDS, type PhoneNews } from "../../shared/phone.ts";
import { AskFailed, environmentId, pathless } from "./computers.ts";
import { type FeedEngine, PhoneFeed, projectId, Refused, repoId } from "./feed.ts";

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

async function feeding(t: TestContext, { here = home(), there = away(), thread }: { here?: ReturnType<typeof home>; there?: ReturnType<typeof away> | null; thread?: string } = {}) {
  const feed = new PhoneFeed();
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
