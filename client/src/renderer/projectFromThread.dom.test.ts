import "./test/dom.ts";

import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";

import type { Answer, RequestBody } from "../shared/bridge.ts";
import type { State } from "./store.ts";

// Create project from thread (home1): asks the name, filled in from the thread
// and then from the quick model unless the operator has typed one; on yes the
// project is made in a folder where New project makes one and the thread moves
// in, its files as asked. A thread that cannot move asks and makes nothing.
type Handler = (body: Record<string, unknown>) => unknown;
const asked: { type: string; body: Record<string, unknown> }[] = [];
let handlers: Record<string, Handler> = {};
/** Requests the engine refuses, with why and its code. */
let refusals: Record<string, { reason: string; code?: string }> = {};
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push({ type: body.type, body: body as unknown as Record<string, unknown> });
  const refusal = refusals[body.type];
  if (refusal) return Promise.resolve({ ok: false, ...refusal });
  const handler = handlers[body.type];
  if (!handler) return Promise.resolve({ ok: false, reason: `unmocked ${body.type}` } as Answer);
  return Promise.resolve({ ok: true, reply: handler(body as unknown as Record<string, unknown>) } as Answer);
};
Object.assign(window, {
  commandslate: new Proxy({}, { get: (_, name) => (name === "ask" ? ask : String(name).startsWith("on") ? () => () => {} : () => Promise.resolve(null)) }),
});
const { answerCreatingProject, answerMovingFiles, createProjectFromThread, editCreatingProject, getState, moveThreadToProject } = await import("./store.ts");

const HOME = "/data/workspaces/threads-home";
const NEW = "/data/workspaces/sketch-a-cli";
const GAMES = "/data/workspaces/games";
const listed = [
  { workspaceDir: HOME, name: "Threads (no project)", label: "Threads", folders: [], threadsHome: true },
  { workspaceDir: GAMES, name: "Games", label: "Games", folders: [], threadsHome: false },
];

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
    removeWorkspace: (b) => {
      listed.splice(
        listed.findIndex((w) => w.workspaceDir === b.workspaceDir),
        1,
      );
      return { type: "ok" };
    },
  };
  refusals = {};
  listed.splice(2);
  Object.assign(getState(), {
    workspaceDir: HOME,
    workspaces: [...listed],
    status: { capabilities: ["home1"] },
    threads: [
      { id: "t-sketch", title: "Sketch a CLI for invoices", dir: "t-sketch" },
      { id: "t-repo", title: "Fix the build", dir: "t-repo", folders: ["/code/app"] },
    ],
    spaceThreads: {},
    chat: null,
    notice: null,
    movingFiles: null,
    creatingProject: null,
  } as unknown as Partial<State>);
});

const made = () => asked.filter((a) => ["createFolder", "createWorkspace", "moveThreadToSpace"].includes(a.type));

test("the name is asked first, filled in from the title, and nothing is made until yes", async () => {
  await createProjectFromThread("t-sketch", HOME);
  assert.deepEqual(getState().creatingProject, { threadId: "t-sketch", from: HOME, title: "Sketch a CLI for invoices", name: "Sketch A CLI", edited: false, names: [], files: null });
  assert.deepEqual(made(), []);
});

test("on yes the project is made by that name and the thread moves in", async () => {
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(true);
  assert.equal(getState().creatingProject, null);
  assert.deepEqual(
    made().map((a) => a.type),
    ["createFolder", "createWorkspace", "moveThreadToSpace"],
  );
  const [folder, workspace, move] = made();
  assert.equal(folder!.body.name, "sketch-a-cli");
  assert.deepEqual(workspace!.body, { type: "createWorkspace", folders: [], name: "Sketch A CLI", root: "/Users/me/Projects/sketch-a-cli" });
  assert.deepEqual(move!.body, { type: "moveThreadToSpace", workspaceDir: HOME, threadId: "t-sketch", toWorkspaceDir: NEW });
  assert.equal(getState().workspaceDir, NEW);
});

test("the quick model's best name replaces the title's, and the name the operator typed is kept", async () => {
  getState().status = { capabilities: ["home1", "pname1"] } as State["status"];
  handlers.nameProject = (b) => {
    assert.equal(b.brief, "Sketch a CLI for invoices");
    return { type: "projectNames", names: ["Invoicer", "Bill CLI"] };
  };
  await createProjectFromThread("t-sketch", HOME);
  assert.deepEqual(getState().creatingProject?.names, ["Invoicer", "Bill CLI"]);
  assert.equal(getState().creatingProject?.name, "Invoicer");

  await answerCreatingProject(false);
  let typed = false;
  handlers.nameProject = () => {
    editCreatingProject({ name: "My invoices" });
    typed = getState().creatingProject?.edited === true;
    return { type: "projectNames", names: ["Invoicer", "Bill CLI"] };
  };
  const pending = createProjectFromThread("t-sketch", HOME);
  await pending;
  assert.ok(typed, "typed while the names were asked for");
  assert.equal(getState().creatingProject?.name, "My invoices");
  await answerCreatingProject(true);
  assert.equal(made().find((a) => a.type === "createWorkspace")!.body.name, "My invoices");
});

test("an untitled thread's name comes from its first message, not New thread", async () => {
  getState().threads.push({ id: "t-new", title: "New thread", provisionalTitle: true, dir: "t-new" } as State["threads"][number]);
  handlers.readThreadChat = () => ({
    type: "threadChat",
    messages: [
      { id: "m1", seq: 1, kind: "user", text: "Build me a recipe search app", at: 0 },
      { id: "m2", seq: 2, kind: "assistant", text: "On it.", at: 1 },
    ],
  });
  await createProjectFromThread("t-new", HOME);
  assert.equal(getState().creatingProject?.name, "Recipe Search App");
});

test("an untitled thread with no message yet is named Untitled project, as is an emptied name", async () => {
  getState().threads.push({ id: "t-new", title: "New thread", provisionalTitle: true, dir: "t-new" } as State["threads"][number]);
  handlers.readThreadChat = () => ({ type: "threadChat", messages: [] });
  await createProjectFromThread("t-new", HOME);
  assert.equal(getState().creatingProject?.name, "Untitled project");
  editCreatingProject({ name: "  " });
  await answerCreatingProject(true);
  assert.equal(made().find((a) => a.type === "createWorkspace")!.body.name, "Untitled project");
});

test("a thread with repos is refused with why, and nothing is asked or made", async () => {
  await createProjectFromThread("t-repo", HOME);
  assert.equal(getState().creatingProject, null);
  assert.deepEqual(made(), []);
  assert.match(JSON.stringify(getState().notice), /repos/);
});

test("a thread with no project that has made nothing yet stays, and nothing is asked", async () => {
  getState().threads.push({ id: "t-empty", title: "Just chatting", dir: "t-empty", ownFiles: false } as State["threads"][number]);
  await createProjectFromThread("t-empty", HOME);
  assert.equal(getState().creatingProject, null);
  assert.deepEqual(made(), []);
  assert.match(JSON.stringify(getState().notice), /not made anything yet/);
});

test("a thread's own files go into the new project unless unticked", async () => {
  getState().threads.push({ id: "t-game", title: "Starlight dodge", dir: "t-game", ownFiles: true } as State["threads"][number]);
  handlers.moveThreadToSpace = (b) => ({
    type: "threadMovedToSpace",
    workspaceDir: b.workspaceDir,
    toWorkspaceDir: b.toWorkspaceDir,
    thread: { id: b.threadId },
    filesAt: "/Users/me/Projects/starlight-dodge/starlight-dodge",
  });
  await createProjectFromThread("t-game", HOME);
  assert.equal(getState().creatingProject?.files, true);
  await answerCreatingProject(true);
  assert.equal(made().find((a) => a.type === "moveThreadToSpace")!.body.files, "move");
  assert.match(JSON.stringify(getState().notice), /a git repo of the project/);

  asked.length = 0;
  getState().workspaceDir = HOME;
  await createProjectFromThread("t-game", HOME);
  editCreatingProject({ files: false });
  await answerCreatingProject(true);
  assert.equal(made().find((a) => a.type === "moveThreadToSpace")!.body.files, "reference");
});

test("cancel makes nothing", async () => {
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(false);
  assert.equal(getState().creatingProject, null);
  assert.deepEqual(made(), []);
});

test("a move into a project with files of its own asks first, and moves them as answered", async () => {
  getState().threads.push({ id: "t-game", title: "Starlight dodge", dir: "t-game", ownFiles: true } as State["threads"][number]);
  await moveThreadToProject("t-game", HOME, GAMES);
  assert.deepEqual(made(), [], "nothing moved before the answer");
  assert.deepEqual(getState().movingFiles, { threadId: "t-game", from: HOME, to: GAMES, title: "Starlight dodge", project: "Games" });
  await answerMovingFiles("reference");
  assert.equal(getState().movingFiles, null);
  assert.deepEqual(made()[0]!.body, { type: "moveThreadToSpace", workspaceDir: HOME, threadId: "t-game", toWorkspaceDir: GAMES, files: "reference" });
});

test("a move from one project to another asks nothing about files", async () => {
  const TOOLS = "/data/workspaces/tools";
  getState().workspaces.push({ workspaceDir: TOOLS, name: "Tools", label: "Tools", folders: [], threadsHome: false } as unknown as State["workspaces"][number]);
  getState().spaceThreads = { [GAMES]: [{ id: "t-game", title: "Starlight dodge", dir: "t-game", ownFiles: true }] } as unknown as State["spaceThreads"];
  await moveThreadToProject("t-game", GAMES, TOOLS);
  assert.equal(getState().movingFiles, null);
  assert.deepEqual(made()[0]!.body, { type: "moveThreadToSpace", workspaceDir: GAMES, threadId: "t-game", toWorkspaceDir: TOOLS });
});

test("closing the files question moves nothing", async () => {
  getState().threads.push({ id: "t-game", title: "Starlight dodge", dir: "t-game", ownFiles: true } as State["threads"][number]);
  await moveThreadToProject("t-game", HOME, GAMES);
  await answerMovingFiles(null);
  assert.equal(getState().movingFiles, null);
  assert.deepEqual(made(), []);
});

test("a move the engine refuses takes back the project made for it, and the thread's own opens again", async () => {
  refusals.moveThreadToSpace = { reason: "the thread is on a turn" };
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(true);
  assert.deepEqual(
    asked.filter((a) => ["createWorkspace", "moveThreadToSpace", "removeWorkspace"].includes(a.type)).map((a) => a.type),
    ["createWorkspace", "moveThreadToSpace", "removeWorkspace"],
  );
  assert.equal(asked.find((a) => a.type === "removeWorkspace")!.body.workspaceDir, NEW);
  assert.ok(!getState().workspaces.some((w) => w.workspaceDir === NEW), "no empty project left");
  assert.equal(getState().workspaceDir, HOME);
  assert.match(JSON.stringify(getState().notice), /Could not move “Sketch a CLI for invoices”: the thread is on a turn/);
});

test("a thread that made files since asks about them, and closing the question takes back the project made", async () => {
  refusals.moveThreadToSpace = { reason: "it has files", code: "filesChoice" };
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(true);
  assert.deepEqual(getState().movingFiles, { threadId: "t-sketch", from: HOME, to: NEW, title: "Sketch a CLI for invoices", project: "Sketch A CLI", made: true });
  assert.ok(getState().workspaces.some((w) => w.workspaceDir === NEW), "kept while asked");
  await answerMovingFiles(null);
  assert.equal(asked.find((a) => a.type === "removeWorkspace")?.body.workspaceDir, NEW);
  assert.ok(!getState().workspaces.some((w) => w.workspaceDir === NEW), "no empty project left");
});

test("a thread that made files since moves once answered, and the project made stays", async () => {
  refusals.moveThreadToSpace = { reason: "it has files", code: "filesChoice" };
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(true);
  delete refusals.moveThreadToSpace;
  await answerMovingFiles("move");
  assert.ok(!asked.some((a) => a.type === "removeWorkspace"));
  assert.equal(getState().workspaceDir, NEW);
});

test("a project that cannot be made says so, and the thread stays", async () => {
  delete handlers.createWorkspace;
  await createProjectFromThread("t-sketch", HOME);
  await answerCreatingProject(true);
  assert.deepEqual(
    made().map((a) => a.type),
    ["createFolder", "createWorkspace"],
  );
  assert.match(JSON.stringify(getState().notice), /Could not create Sketch A CLI/);
});
