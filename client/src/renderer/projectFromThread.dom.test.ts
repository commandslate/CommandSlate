import "./test/dom.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// Create project from thread (home1): the project made at once, named from
// the thread, in a folder made where New project makes one, and the thread
// moved into it; no dialog. A thread that cannot move makes nothing.
type Handler = (body: Record<string, unknown>) => unknown;
const asked: { type: string; body: Record<string, unknown> }[] = [];
let handlers: Record<string, Handler> = {};
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push({ type: body.type, body: body as unknown as Record<string, unknown> });
  const handler = handlers[body.type];
  if (!handler) return Promise.resolve({ ok: false, reason: `unmocked ${body.type}` } as Answer);
  return Promise.resolve({ ok: true, reply: handler(body as unknown as Record<string, unknown>) } as Answer);
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { createProjectFromThread, getState } = await import("./store.ts");

const HOME = "/data/workspaces/threads-home";
const NEW = "/data/workspaces/sketch-a-cli";
const listed = [{ workspaceDir: HOME, name: "Threads (no project)", label: "Threads", folders: [], threadsHome: true }];

beforeEach(() => {
  asked.length = 0;
  handlers = {
    workspacesRoot: () => ({ type: "workspacesRoot", root: "/Users/me/Projects", exists: true, folders: [] }),
    createFolder: (b) => ({ type: "folder", path: `/Users/me/Projects/${String(b.name)}` }),
    createWorkspace: (b) => {
      listed.push({ workspaceDir: NEW, name: String(b.name), label: String(b.name), folders: [], threadsHome: false });
      return { type: "workspace", workspace: listed.at(-1) };
    },
    workspaces: () => ({ type: "workspaces", workspaces: [...listed] }),
    moveThreadToSpace: (b) => ({ type: "threadMovedToSpace", workspaceDir: b.workspaceDir, toWorkspaceDir: b.toWorkspaceDir, thread: { id: b.threadId } }),
    threads: () => ({ type: "threads", threads: [] }),
  };
  listed.splice(1);
  Object.assign(getState(), {
    workspaceDir: HOME,
    workspaces: [...listed],
    status: { capabilities: ["home1"] },
    threads: [
      { id: "t-sketch", title: "Sketch a CLI for invoices", dir: "t-sketch" },
      { id: "t-repo", title: "Fix the build", dir: "t-repo", folders: ["/code/app"] },
    ],
    spaceThreads: {},
    notice: null,
  } as unknown as Partial<State>);
});

const made = () => asked.filter((a) => ["createFolder", "createWorkspace", "moveThreadToSpace"].includes(a.type));

test("a thread with no repos: its project is made at once, named from its title, and it moves in", async () => {
  await createProjectFromThread("t-sketch", HOME);
  assert.deepEqual(
    made().map((a) => a.type),
    ["createFolder", "createWorkspace", "moveThreadToSpace"],
  );
  const [folder, workspace, move] = made();
  assert.equal(folder!.body.name, "sketch-a-cli");
  assert.deepEqual(workspace!.body, { type: "createWorkspace", folders: [], name: "Sketch A CLI", root: "/Users/me/Projects/sketch-a-cli" });
  assert.deepEqual(move!.body, { type: "moveThreadToSpace", workspaceDir: HOME, threadId: "t-sketch", toWorkspaceDir: NEW });
  assert.equal(getState().workspaceDir, NEW);
  assert.equal(getState().palettePage ?? null, null);
  assert.equal(getState().asking ?? null, null);
});

test("a thread with repos is refused with why, and no project is made", async () => {
  await createProjectFromThread("t-repo", HOME);
  assert.deepEqual(made(), []);
  assert.match(JSON.stringify(getState().notice), /repos/);
});

test("a project that cannot be made says so, and the thread stays", async () => {
  delete handlers.createWorkspace;
  await createProjectFromThread("t-sketch", HOME);
  assert.deepEqual(
    made().map((a) => a.type),
    ["createFolder", "createWorkspace"],
  );
  assert.match(JSON.stringify(getState().notice), /Could not create Sketch A CLI/);
});
