// A thread moved to another computer from a phone. Letting go of the thread
// deletes its worktrees, so what matters is a failure at each step: the
// thread is left on exactly one computer, and what is told is true.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { Answer, RequestBody } from "../../shared/bridge.ts";
import { PHONE_NEEDS, type PhoneAct, type PhoneNews } from "../../shared/phone.ts";
import { AskFailed, environmentId } from "./computers.ts";
import { type FeedEngine, PhoneFeed, Refused } from "./feed.ts";

const HERE = "/secret/desk/space";
const THERE = "/secret/box/space";
const ENV = "env-secret-1";
const BOX = environmentId(ENV);
const URL = "gitlab.com/acme/app";
const REMOTE = `git@${URL}.git`;

type Asked = RequestBody & Record<string, unknown>;
type Step = (body: Asked) => object | Promise<object>;
type Row = { id: string; title: string; createdAt: string; parentId?: string; movedTo?: object; movedFrom?: object; moving?: object };
/** A failed ask as the app's connection gives it: the engine's no, or no answer at all. */
class Failed extends Error {
  constructor(readonly reason: string, readonly code?: string, readonly answered = true) {
    super(reason);
  }
}
const no = (reason: string, code = "worktreeRefused"): never => {
  throw new Failed(reason, code);
};
const lost = (): never => {
  throw new Failed("connection closed", undefined, false);
};

/** One computer: its threads, and the engine's part in a move as it goes well. */
function computer(name: string, dir: string, threads: Row[], mirrored: boolean) {
  const asked: Asked[] = [];
  let moveId = "";
  const row = (id: unknown) => threads.find((one) => one.id === id)!;
  const steps: Record<string, Step> = {
    workspaces: () => ({ type: "workspaces", workspaces: [{ name: "a", label: "Alpha", workspaceDir: dir, folders: [`${dir}/app`], sharedId: "s-1", ...(mirrored ? { mirroredFrom: "Desk" } : {}) }] }),
    providers: () => ({ type: "providers", providers: [] }),
    threads: () => ({ type: "threads", threads: structuredClone(threads) }),
    threadList: () => ({ type: "threadList", rows: [] }),
    lanStatus: () => ({ type: "lanStatus", hostName: name }),
    ensureSharedId: () => ({ type: "workspaceShareDef", sharedId: "s-1", name: "a", repos: [] }),
    workspaceSettings: () => ({ type: "workspaceSettings", values: {} }),
    setWorkspaceSettings: (b) => ({ type: "workspaceSettings", values: b.values }),
    mirrorWorkspace: () => ({ type: "workspaceMirrored", workspaceDir: dir, repos: [] }),
    prepareMirroredRepos: () => ({ type: "mirroredReposPrepared", repos: [{ name: "app", normalizedUrl: URL, path: `${dir}/app`, cloned: true }] }),
    preflightRemoteThread: () => ({ type: "remoteThreadPreflight", ok: true, repos: [{ name: "app", folder: `${dir}/app`, normalizedUrl: URL, remoteUrl: REMOTE, status: "ok" }] }),
    threadGit: (b) => ({ type: "threadGit", checkouts: b.threadId === "t-1" ? [{ folder: `${dir}/app`, path: `${dir}/wt`, name: "app", changed: 3 }] : [] }),
    planThreadMove: () => ({ type: "threadMovePlan", threads: threads.map(({ id }) => ({ id, title: id })), repos: [{ threadId: "t-1", name: "app", folder: `${dir}/app`, path: `${dir}/wt`, remoteUrl: REMOTE, normalizedUrl: URL, branch: "fix", uncommitted: true }], inPlace: [], leftBehind: [] }),
    prepareThreadMove: (b) => {
      moveId = "mv-1";
      for (const one of threads) one.moving = { moveId, to: b.computer };
      return { type: "threadMovePrepared", moveId, size: 2 };
    },
    readThreadMove: () => ({ type: "threadMovePiece", data: "e30=", size: 2 }),
    putThreadMove: () => ({ type: "threadMovePut", size: 2 }),
    pushThreadMove: () => ({ type: "threadMovePushed", pushed: ["app fix"] }),
    importThread: () => {
      threads.push({ id: "n-1", title: "Fix it", createdAt: "2026-01-03", movedFrom: { computer: "x", threadId: "t-1" } }, { id: "n-2", title: "Part", createdAt: "2026-01-03", parentId: "n-1", movedFrom: { computer: "x", threadId: "t-2" } });
      return { type: "threadsMoved", threads: [], ids: [{ from: "t-1", to: "n-1" }, { from: "t-2", to: "n-2" }] };
    },
    finishThreadMove: (b) => {
      for (const { from, to } of b.ids as { from: string; to: string }[]) (delete row(from).moving, (row(from).movedTo = { computer: b.computer, threadId: to }));
      moveId = "";
      return { type: "threadMoveFinished", threads: [], left: [] };
    },
    abortThreadMove: (b) => {
      const mine = threads.filter((one) => (one.moving as { moveId?: string } | undefined)?.moveId === b.moveId);
      for (const one of mine) delete one.moving;
      return { type: "threadMoveAborted", threads: structuredClone(mine), undone: ["app"], kept: [] };
    },
    dropMovedThreads: (b) => (threads.splice(0, threads.length, ...threads.filter((one) => !(b.threadIds as string[]).includes(one.id))), { type: "ok" }),
  };
  const run = async (body: RequestBody) => {
    asked.push(body as Asked);
    return (await (steps[body.type]?.(body as Asked) ?? { type: "ok" })) as Reply;
  };
  const link: FeedEngine = {
    capabilities: [...PHONE_NEEDS, "tmove1"],
    ask: (body) => run(body).catch((e: Failed) => Promise.reject(new AskFailed(e.reason, e.answered, e.code))),
  };
  const steady = (body: RequestBody): Promise<Answer> => run(body).then((reply) => ({ ok: true, reply }), (e: Failed) => ({ ok: false, reason: e.reason, ...(e.code ? { code: e.code } : {}), ...(e.answered ? { refusal: { type: "error" } } : {}) }));
  return { name, dir, threads, asked, steps, link, steady, count: (type: string) => asked.filter((one) => one.type === type).length, live: () => threads.filter((one) => !one.movedTo).map((one) => one.id) };
}
type Side = ReturnType<typeof computer>;

const until = async (when: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (when()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail(`never: ${what}`);
};

const MOVERS = (): Row[] => [
  { id: "t-1", title: "Fix it", createdAt: "2026-01-01" },
  { id: "t-2", title: "Part", createdAt: "2026-01-01", parentId: "t-1" },
];

/** A phone looking at `t-1`, which is on the desk or, with [away], on the box. */
async function phone(t: TestContext, { away = false } = {}) {
  const desk = computer("Desk", HERE, away ? [] : MOVERS(), false);
  const box = computer("Big Box", THERE, away ? MOVERS() : [], true);
  const feed = new PhoneFeed(undefined, undefined, undefined, (env, body) => (env === undefined ? desk : box).steady(body), 5);
  const heard: PhoneNews[] = [];
  feed.connected(desk.link);
  feed.paired([{ id: ENV, name: "Big Box" }], {});
  feed.host(ENV, box.link);
  const stop = feed.listen({ thread: "t-1", tell: (news) => heard.push(news) });
  t.after(() => (stop(), feed.stop()));
  const listed = (id: string) => (heard.filter((news) => news.event === "threads").at(-1) as Extract<PhoneNews, { event: "threads" }> | undefined)?.data.find((one) => one.id === id);
  await until(() => !!listed("t-1") && !!listed("t-2"), "the first list");
  const moved = () => heard.flatMap((news) => (news.event === "moved" ? [news.data] : []));
  const [from, to] = away ? [box, desk] : [desk, box];
  const act = (body: PhoneAct) => feed.act(body);
  const go = (when?: "stop" | "wait") => act({ verb: "moveThread", thread: "t-1", environment: away ? "local" : BOX, ...(when ? { when } : {}) });
  /** Waits for the move to fail; why. The thread is live on the computer it was on, and nowhere else. */
  const failed = async (onlyOne = true) => {
    await until(() => listed("t-1")?.moving?.state === "failed", "the failure told");
    if (onlyOne) assert.deepEqual([from.live(), to.live()], [["t-1", "t-2"], []], "one live copy, where it was");
    assert.equal(from.count("finishThreadMove") > 0 ? from.threads[0]!.movedTo : undefined, undefined);
    assert.equal(moved().length, 0);
    const why = listed("t-1")!.moving!.why!;
    assert.ok(!why.includes("/secret") && !why.includes(ENV), why);
    return why;
  };
  return { feed, heard, listed, moved, from, to, desk, box, act, go, failed };
}

for (const away of [false, true])
  test(`a thread moves ${away ? "to this computer" : "to a paired one"} with its sub-thread, and the phone is told its new id`, async (t) => {
    const p = await phone(t, { away });
    let during: unknown;
    const push = p.from.steps.pushThreadMove!;
    p.from.steps.pushThreadMove = async (b) => ((during = [p.listed("t-1")?.moving, p.listed("t-2")?.moving]), push(b));
    assert.deepEqual(await p.go(), {});
    await until(() => p.moved().length === 2, "moved");
    assert.deepEqual(p.moved(), [{ from: "t-1", to: "n-1" }, { from: "t-2", to: "n-2" }]);
    assert.deepEqual((during as { state: string }[]).map((one) => one.state), ["moving", "moving"]);
    assert.ok(!p.listed("t-1") && p.listed("n-1") && !p.listed("n-1")!.moving);
    assert.equal(p.listed("n-1")!.computer, away ? undefined : "Big Box");
    // In the engine's order, the letting go last.
    const order = [...p.from.asked, ...p.to.asked].map((one) => one.type).filter((type) => /ThreadMove$|importThread|dropMoved/.test(type));
    assert.deepEqual(order.filter((type) => type !== "planThreadMove"), ["prepareThreadMove", "readThreadMove", "pushThreadMove", "finishThreadMove", "putThreadMove", "importThread"]);
    const made = p.to.asked.find((one) => one.type === "importThread")!;
    assert.deepEqual([made.workspaceDir, made.folders], [p.to.dir, [{ normalizedUrl: URL, folder: `${p.to.dir}/app` }]]);
    for (const [one, other] of [[p.from, p.to], [p.to, p.from]] as [Side, Side][]) assert.ok(!JSON.stringify(one.asked).includes(other.dir), "a folder reached the wrong computer");
    assert.ok(!JSON.stringify(p.heard).includes("/secret") && !JSON.stringify(p.heard).includes(ENV));
    // A phone that slept through it still learns where its thread went.
    const late: PhoneNews[] = [];
    t.after(p.feed.listen({ thread: "t-1", tell: (news) => late.push(news) }));
    await until(() => late.some((news) => news.event === "moved"), "moved, told late");
    assert.ok(!late.some((news) => news.event === "gone"));
  });

test("a push the operator declines makes nothing there and puts the thread back", async (t) => {
  const p = await phone(t);
  p.from.steps.pushThreadMove = () => no("You said no. Nothing was pushed.", "pushDeclined");
  await p.go();
  assert.match(await p.failed(), /You said no/);
  assert.deepEqual([p.to.count("importThread"), p.from.count("finishThreadMove"), p.from.count("abortThreadMove")], [0, 0, 1]);
  // Put away, and it can go again.
  await p.act({ verb: "moveCancel", thread: "t-1" });
  assert.equal(p.listed("t-1")!.moving, undefined);
});

test("a computer that drops while the thread is carried there leaves it where it was", async (t) => {
  const p = await phone(t);
  p.to.steps.putThreadMove = lost;
  await p.go();
  await p.failed();
  assert.deepEqual([p.from.count("pushThreadMove"), p.from.count("abortThreadMove")], [0, 1]);
});

test("a copy made by a computer that dropped before it said so is found and taken back", async (t) => {
  const p = await phone(t);
  const make = p.to.steps.importThread!;
  p.to.steps.importThread = (b) => (make(b), lost());
  await p.go();
  await p.failed();
  assert.deepEqual(p.to.asked.find((one) => one.type === "dropMovedThreads")!.threadIds, ["n-1", "n-2"]);
  assert.equal(p.from.count("finishThreadMove"), 0);
});

test("a computer that will not let go keeps the thread, and the copy is taken back", async (t) => {
  const p = await phone(t);
  p.from.steps.finishThreadMove = () => no(`app: ${HERE}/wt was changed since the move began`);
  await p.go();
  assert.match(await p.failed(), /changed since the move began/);
  assert.deepEqual([p.to.count("dropMovedThreads"), p.from.count("abortThreadMove")], [1, 1]);
});

test("a computer that let go but was not heard keeps the copy: it is the only one", async (t) => {
  const p = await phone(t, { away: true });
  const finish = p.from.steps.finishThreadMove!;
  p.from.steps.finishThreadMove = (b) => (finish(b), lost());
  let tries = 0;
  const abort = p.from.steps.abortThreadMove!;
  p.from.steps.abortThreadMove = (b) => (++tries < 3 ? lost() : abort(b));
  await p.go();
  await until(() => p.moved().length === 2, "moved");
  assert.equal(p.to.count("dropMovedThreads"), 0);
  assert.deepEqual([p.from.live(), p.to.live()], [[], ["n-1", "n-2"]]);
});

test("a computer that did not let go and was not heard, nor its cancelling, is asked until it is known", async (t) => {
  const p = await phone(t, { away: true });
  p.from.steps.finishThreadMove = lost;
  const abort = p.from.steps.abortThreadMove!;
  let tries = 0;
  p.from.steps.abortThreadMove = (b) => (++tries === 1 ? (abort(b), lost()) : abort(b));
  await p.go();
  await p.failed();
  assert.equal(p.to.count("dropMovedThreads"), 1);
});

test("a computer that never says whether it let go: neither copy is touched, and that is told", async (t) => {
  const p = await phone(t, { away: true });
  p.from.steps.finishThreadMove = lost;
  p.from.steps.abortThreadMove = lost;
  await p.go();
  assert.match(await p.failed(false), /did not say whether it let the thread go/);
  assert.equal(p.to.count("dropMovedThreads"), 0);
  assert.deepEqual([p.from.live(), p.to.live()], [["t-1", "t-2"], ["n-1", "n-2"]]);
});

test("a turn under way refuses the move, or is waited for, and the wait can be ended", async (t) => {
  const p = await phone(t);
  let busy = true;
  const plan = p.from.steps.planThreadMove!;
  p.from.steps.planThreadMove = (b) => (busy ? no("its agent is on a turn", "chatUnavailable") : plan(b));
  await assert.rejects(p.go(), /on a turn/);
  assert.equal(p.listed("t-1")!.moving, undefined);
  const { move } = await p.act({ verb: "movePlan", thread: "t-1" });
  assert.deepEqual([move!.running, move!.why, move!.repos], [true, undefined, [{ name: "app", uncommitted: 3 }]]);

  await p.go("wait");
  assert.deepEqual(p.listed("t-1")!.moving, { to: "Big Box", state: "waiting" });
  await assert.rejects(p.go("wait"), /already being moved/);
  await p.act({ verb: "moveCancel", thread: "t-1" });
  assert.equal(p.listed("t-1")!.moving, undefined);
  busy = false;
  await new Promise((done) => setTimeout(done, 40));
  assert.equal(p.from.count("prepareThreadMove"), 0, "a cancelled wait never begins");

  busy = true;
  await p.go("wait");
  busy = false;
  await until(() => p.moved().length === 2, "moved once the turn ended");
});

test("while it moves a thread takes no words, no second move and no cancelling", async (t) => {
  const p = await phone(t);
  let push = (_yes: object) => {};
  p.from.steps.pushThreadMove = () => new Promise<object>((done) => (push = done));
  await p.go();
  await until(() => p.from.count("pushThreadMove") === 1, "the push waits");
  for (const act of [{ verb: "reply", thread: "t-1", text: "and this" }, { verb: "archive", thread: "t-2" }, { verb: "moveCancel", thread: "t-1" }, { verb: "moveThread", thread: "t-1", environment: BOX }] as PhoneAct[]) await assert.rejects(p.act(act), Refused, act.verb);
  assert.equal(p.from.count("queueTurn"), 0);
  // Phone access turned off part way does not stop it.
  p.feed.connected(null);
  push({ type: "threadMovePushed", pushed: [] });
  await until(() => p.from.count("finishThreadMove") === 1, "it lands all the same");
});

test("a plan says what goes and where it can go; only a computer listed, there and new enough is gone to", async (t) => {
  const p = await phone(t);
  const { move } = await p.act({ verb: "movePlan", thread: "t-1" });
  assert.deepEqual([move!.running, move!.subs, move!.repos, move!.targets], [false, 1, [{ name: "app", uncommitted: 3 }], [{ id: BOX, name: "Big Box", ok: true }]]);
  assert.ok(!JSON.stringify(move).includes("/secret"));
  p.from.steps.planThreadMove = () => no(`${HERE}/app has no git remote`);
  assert.match((await p.act({ verb: "movePlan", thread: "t-1" })).move!.why!, /no git remote/);

  const to = (environment: string) => p.act({ verb: "moveThread", thread: "t-1", environment });
  await assert.rejects(to("0".repeat(32)), /no such computer/);
  await assert.rejects(to("local"), /on that computer already/);
  p.feed.host(ENV, { ...p.box.link, capabilities: PHONE_NEEDS });
  await assert.rejects(to(BOX), /cannot move threads yet/);
  p.feed.host(ENV, null);
  await assert.rejects(to(BOX), /offline/);
  assert.equal((await p.act({ verb: "movePlan", thread: "t-1" })).move!.targets[0]!.ok, false);
  assert.equal(p.from.count("prepareThreadMove"), 0);
});

test("a move a window left part way is told and can be cancelled from the phone", async (t) => {
  const p = await phone(t);
  p.from.threads[0]!.moving = { moveId: "mv-old", to: "Big Box", at: "2026-01-01T00:00:00.000" };
  p.feed.heard({ type: "threadsChanged", workspaceDir: HERE } as unknown as Reply);
  await until(() => p.listed("t-1")?.moving?.state === "failed", "the mark told");
  await p.act({ verb: "moveCancel", thread: "t-1" });
  assert.deepEqual(p.from.asked.filter((one) => one.type === "abortThreadMove").map((one) => one.moveId), ["mv-old"]);
  assert.equal(p.listed("t-1")!.moving, undefined);
});
