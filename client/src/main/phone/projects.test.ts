// A new project made from a phone. What matters: a clone that fails leaves
// nothing of its own and takes nothing that was there, and no folder of this
// computer or credential of git's is told to a phone.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import type { Reply } from "../../engine/wire.ts";
import type { Answer, RequestBody } from "../../shared/bridge.ts";
import { PHONE_NEEDS, type PhoneAct, type PhoneMaking, type PhoneNews } from "../../shared/phone.ts";
import { environmentId } from "./computers.ts";
import { type FeedEngine, PhoneFeed, projectId, Refused } from "./feed.ts";
import { wordsForPhone } from "./projects.ts";

type Asked = RequestBody & Record<string, unknown>;
type Space = { name: string; label: string; workspaceDir: string; folders: string[]; root?: string };
const ENV = "env-secret-1";
const LINK = "https://github.com/acme/app";

const until = async (when: () => boolean, what: string) => {
  for (let i = 0; i < 400; i++) {
    if (when()) return;
    await new Promise((done) => setTimeout(done, 5));
  }
  assert.fail(`never: ${what}`);
};

/** This computer: its engine's part in making a project, on a real folder, and a phone looking on. */
function desk(t: TestContext) {
  // A space in the path, as a home folder may have.
  const root = join(mkdtempSync(join(tmpdir(), "cs-projects-")), "My Projects");
  mkdirSync(root);
  t.after(() => rmSync(join(root, ".."), { recursive: true, force: true }));
  const asked: Asked[] = [];
  const spaces: Space[] = [];
  const no = (message: string): never => {
    throw new Error(message);
  };
  /** Holds each clone until it is let go. */
  const gate = { held: false, open: () => undefined as void };
  const steps: Record<string, (body: Asked) => object | Promise<object>> = {
    workspaces: () => ({ type: "workspaces", workspaces: structuredClone(spaces) }),
    providers: () => ({ type: "providers", providers: [{ id: "codex", name: "Codex", installed: true, models: [{ id: "gpt-5", name: "GPT-5" }], efforts: ["high"] }] }),
    threads: () => ({ type: "threads", threads: [] }),
    threadList: () => ({ type: "threadList", rows: [] }),
    workspacesRoot: () => ({ type: "workspacesRoot", root, custom: false, exists: true, folders: readdirSync(root).map((name) => ({ name, path: join(root, name), linked: false, git: false })) }),
    createFolder: (b) => (mkdirSync(join(b.root as string, b.name as string), { recursive: true }), { type: "folder", path: join(b.root as string, b.name as string) }),
    cloneRepo: async (b) => {
      if (gate.held) await new Promise<void>((done) => (gate.open = () => done()));
      const path = join((b.root as string | undefined) ?? spaces.find((one) => one.workspaceDir === b.workspaceDir)!.root!, "app");
      if (existsSync(path)) no(`app is already in ${b.root as string}`);
      mkdirSync(path);
      return { type: "folder", path };
    },
    createWorkspace: (b) => {
      const workspace = { name: b.name as string, label: b.name as string, workspaceDir: `/secret/data/${b.name as string}`, folders: b.folders as string[], root: b.root as string };
      spaces.unshift(workspace);
      return { type: "workspace", workspace: structuredClone(workspace) };
    },
    linkFolders: (b) => ({ type: "foldersLinked", added: b.folders, notRepos: [] }),
    addRepoToThread: () => ({ type: "repoAdded" }),
    createThread: (b) => ({ type: "thread", thread: { id: "t-1", title: b.title, createdAt: "2026-01-01" } }),
  };
  const run = async (body: RequestBody) => {
    asked.push(body as Asked);
    return (await (steps[body.type]?.(body as Asked) ?? { type: "ok" })) as Reply;
  };
  const link: FeedEngine = { capabilities: [...PHONE_NEEDS], ask: run };
  const homes: [string, string][] = [];
  const steady = (env: string | undefined, body: RequestBody): Promise<Answer> => {
    assert.equal(env, undefined, "a project is made on this computer");
    return run(body).then((reply) => ({ ok: true, reply }), (e: Error) => ({ ok: false, reason: e.message, refusal: { type: "error" } }));
  };
  const feed = new PhoneFeed(undefined, undefined, undefined, steady, 5, (dir, env) => homes.push([dir, env]));
  const heard: PhoneNews[] = [];
  feed.connected(link);
  feed.paired([{ id: ENV, name: "Big Box" }], {});
  const stop = feed.listen({ tell: (news) => heard.push(news) });
  t.after(() => (stop(), feed.stop()));
  const making = (): PhoneMaking[] => (heard.filter((news) => news.event === "making").at(-1) as Extract<PhoneNews, { event: "making" }>).data;
  return {
    root, asked, spaces, steps, no, gate, homes, feed, heard, making,
    act: (body: PhoneAct) => feed.act(body),
    count: (type: string) => asked.filter((one) => one.type === type).length,
    ended: (id: string) => until(() => making().find((one) => one.id === id)?.state !== "cloning", "the clone's end").then(() => making().find((one) => one.id === id)!),
    left: () => readdirSync(root),
  };
}
const clone = (name: string, more: object = {}): PhoneAct => ({ verb: "projectNew", name, clone: LINK, ...more });
const fresh = (name: string, more: object = {}): PhoneAct => ({ verb: "projectNew", name, text: "a recipe site", ...more });

test("a clone is answered at once, goes on with no phone there, and becomes a project", async (t) => {
  const d = desk(t);
  d.gate.held = true;
  const { making } = await d.act(clone("My Acme", { environment: environmentId(ENV) }));
  assert.deepEqual(d.making(), [{ id: making, name: "My Acme", state: "cloning" }]);
  assert.equal(d.count("createWorkspace"), 0, "no project is listed before its repo is there");
  // The phone and the feed's own engine connection go; the clone does not need them.
  d.feed.connected(null);
  await until(() => d.count("cloneRepo") === 1, "the clone");
  d.gate.open();
  const done = await d.ended(making!);
  const dir = "/secret/data/My Acme";
  assert.deepEqual(done, { id: making, name: "My Acme", state: "done", project: projectId(dir) });
  assert.deepEqual(d.spaces[0], { name: "My Acme", label: "My Acme", workspaceDir: dir, folders: [join(d.root, "my-acme", "app")], root: join(d.root, "my-acme") });
  assert.deepEqual(d.homes, [[dir, ENV]]);
  // A phone that was asleep hears of it when it is back.
  const late: PhoneNews[] = [];
  d.feed.listen({ tell: (news) => late.push(news) })();
  assert.deepEqual(late.find((news) => news.event === "making")?.data, [done]);
  assert.doesNotMatch(JSON.stringify([d.heard, late]), /secret|My Projects/);
});

test("a failed clone leaves no project and no folder it made, and says why with no path or credential", async (t) => {
  const d = desk(t);
  d.steps.cloneRepo = () => d.no(`fatal: could not create work tree dir ${join(d.root, "acme", "app")}: see https://me:hunter2@github.com/acme/app?token=s3cret`);
  const { making } = await d.act(clone("Acme"));
  const failed = await d.ended(making!);
  assert.equal(failed.state, "failed");
  assert.equal(failed.why, "fatal: could not create work tree dir app: see https://github.com/acme/app");
  assert.deepEqual([d.spaces, d.left()], [[], []]);
  // The name is free again.
  assert.ok((await d.act(clone("Acme"))).making);
});

test("a failed clone never takes a folder that was there, nor one with anything in it", async (t) => {
  const d = desk(t);
  mkdirSync(join(d.root, "acme"));
  d.steps.cloneRepo = () => d.no("fatal: repository not found");
  await d.ended((await d.act(clone("Acme"))).making!);
  assert.deepEqual(d.left(), ["acme"], "an empty one that was there stays");
  d.steps.cloneRepo = (b) => (writeFileSync(join(b.root as string, "mine.txt"), "x"), d.no("fatal: gone"));
  await d.ended((await d.act(clone("Other"))).making!);
  assert.ok(existsSync(join(d.root, "other", "mine.txt")));
});

test("a project's folder is never another project's, nor one that already holds the repo", async (t) => {
  const d = desk(t);
  mkdirSync(join(d.root, "acme", "app"), { recursive: true });
  mkdirSync(join(d.root, "acme-2"));
  d.spaces.push({ name: "Old", label: "Old", workspaceDir: "/secret/data/Old", folders: [], root: join(d.root, "acme-2") });
  await d.ended((await d.act(clone("Acme"))).making!);
  assert.equal(d.spaces[0]!.root, join(d.root, "acme-3"));
});

test("a taken name, a name being made, a computer not listed and a third clone are refused before anything is made", async (t) => {
  const d = desk(t);
  d.spaces.push({ name: "old", label: "Acme", workspaceDir: "/secret/data/old", folders: [] });
  for (const act of [clone("ACME"), fresh("acme")]) await assert.rejects(d.act(act), /already have a project named/);
  await assert.rejects(d.act(clone("New", { environment: "f".repeat(32) })), /no such computer/);
  await assert.rejects(d.act(fresh("New", { environment: environmentId(ENV) })), /begins on this computer/);
  await assert.rejects(d.act(fresh("New", { agent: "grok" })), /no such agent/);
  assert.deepEqual([d.left(), d.count("createFolder")], [[], 0]);
  d.gate.held = true;
  const tries = await Promise.allSettled([clone("One"), clone("one"), clone("Two"), clone("Three")].map((act) => d.act(act)));
  assert.deepEqual(tries.map((one) => (one.status === "fulfilled" ? "made" : (one.reason as Error).message.slice(0, 25))), ["made", "one is being made already", "made", "two repos are being clone"]);
});

test("starting from words makes the project and the thread that sets it up", async (t) => {
  const d = desk(t);
  const done = await d.act(fresh("Acme", { agent: "codex", model: "gpt-5" }));
  const workspaceDir = "/secret/data/Acme";
  assert.deepEqual(done, { project: projectId(workspaceDir), thread: "t-1" });
  await until(() => d.count("queueTurn") === 1, "the first message");
  assert.deepEqual(d.asked.find((one) => one.type === "createThread"), { type: "createThread", workspaceDir, title: "a recipe site", provisionalTitle: true, provider: "codex", coordinator: true, newSpace: true });
  assert.deepEqual(d.asked.find((one) => one.type === "queueTurn"), { type: "queueTurn", workspaceDir, threadId: "t-1", text: "a recipe site" });
  assert.deepEqual(d.left(), ["acme"]);
});

test("repos the words link are on the thread before its first message, and one that is not is said", async (t) => {
  const d = desk(t);
  await d.act(fresh("Acme", { text: `build on ${LINK} and http://github.com/acme/old` }));
  await until(() => d.count("queueTurn") === 1, "the first message");
  const order = d.asked.map((one) => one.type).filter((type) => ["createThread", "cloneRepo", "linkFolders", "addRepoToThread", "queueTurn"].includes(type));
  assert.deepEqual(order, ["createThread", "cloneRepo", "linkFolders", "addRepoToThread", "queueTurn"]);
  const { text } = d.asked.find((one) => one.type === "queueTurn") as unknown as { text: string };
  assert.match(text, /acme\/old\n\nhttp:\/\/github\.com\/acme\/old could not be cloned/);
});

test("a project whose thread did not start stays, and asked for again is used", async (t) => {
  const d = desk(t);
  const start = d.steps.createThread!;
  d.steps.createThread = () => d.no("the agent is not signed in");
  await assert.rejects(d.act(fresh("Acme")), (error: Error) => error instanceof Refused && /Acme was made, but its first thread did not start \(the agent is not signed in\)/.test(error.message));
  assert.equal(d.spaces.length, 1);
  assert.ok((d.heard.filter((news) => news.event === "projects").at(-1) as Extract<PhoneNews, { event: "projects" }>).data.some((one) => one.name === "Acme"));
  d.steps.createThread = start;
  assert.equal((await d.act(fresh("acme"))).thread, "t-1");
  assert.deepEqual([d.spaces.length, d.left()], [1, ["acme"]]);
  await assert.rejects(d.act(fresh("Acme")), /already have a project named/, "once begun it is a project like any other");
});

test("git's and the engine's words lose their paths and credentials", () => {
  const home = "C:\\Users\\Ann Lee";
  const root = "/home/ann lee/Projects";
  for (const [said, told] of [
    [`app is already in ${home}\\Developer\\acme`, "app is already in acme"],
    ["app is already in C:/Users/Ann Lee/Developer/acme", "app is already in acme"],
    [`${root}/acme: Permission denied`, "acme: Permission denied"],
    [`fatal: destination '${root}/acme/app' exists`, "fatal: destination 'app' exists"],
    ["Load key \"/etc/keys/id\": bad permissions", 'Load key "id": bad permissions'],
    ["fatal: 'file:///srv/x y/app' not found", "fatal: 'app' not found"],
    ["fatal: unable to access 'https://me:pa%40ss@h.example/a/b.git/': 403", "fatal: unable to access 'https://h.example/a/b.git/': 403"],
    ["see ssh://git:pw@host/a and https://tok@host/b?key=1", "see ssh://host/a and https://host/b"],
    ["git@github.com: Permission denied (publickey).", "git@github.com: Permission denied (publickey)."],
  ] as const) assert.equal(wordsForPhone(said, [home, root]), told);
});
