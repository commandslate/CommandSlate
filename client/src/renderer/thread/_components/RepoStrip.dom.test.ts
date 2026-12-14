import "../../test/dom.ts";

import assert from "node:assert/strict";
import { test } from "node:test";

import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import type { Checkout } from "../../../engine/wire.ts";
import type { Answer, RequestBody } from "../../../shared/bridge.ts";
import { l10n } from "../../l10n.ts";

// An engine that puts a chosen folder on a thread unless it is no git repo
// yet (notARepo), and makes one a repo on initRepos. The folder dialog picks
// [picks]. The store reads the bridge as it loads, so this is in place first.
const asked: RequestBody[] = [];
let picks: string[] = [];
/** A refusal every add gets, as the engine's for CommandSlate's own data folder. */
let refusing: string | null = null;
const repos = new Set<string>();
const never = () => new Promise<never>(() => {});
const answer = (reply: unknown): Promise<Answer> => Promise.resolve({ ok: true, reply } as unknown as Answer);
const ask = (body: RequestBody): Promise<Answer> => {
  asked.push(body);
  if (body.type === "addRepoToThread") {
    if (refusing) return Promise.resolve({ ok: false, reason: refusing, code: "badRequest" });
    if (!repos.has(body.folder)) return Promise.resolve({ ok: false, reason: `${body.folder} is not a git repo`, code: "notARepo" });
    return answer({ type: "repoAdded", workspaceDir: body.workspaceDir, thread: { id: body.threadId }, folder: body.folder, status: "added" });
  }
  if (body.type === "initRepos") {
    for (const f of body.folders) repos.add(f);
    return answer({ type: "initRepos", folders: body.folders.map((path) => ({ path, initialized: true })) });
  }
  if (body.type === "threads") return answer({ type: "threads", threads: [], working: [] });
  return never();
};
Object.assign(window, {
  commandslate: new Proxy(
    {},
    {
      get: (_, name) =>
        name === "ask" ? ask : name === "pickFolders" ? async () => picks : String(name).startsWith("on") ? () => () => {} : never,
    },
  ),
});
const { canChooseAnyFolder, chooseFoldersForThread, getState } = await import("../../store.ts");
const { RepoStrip } = await import("./RepoStrip.tsx");

const t = l10n.repoStrip;
const API: Checkout = { folder: "/code/api", path: "/wt/api", worktree: true, branch: "feature/x", base: "main", ahead: 0, behind: 0, changed: 0 };

async function render(props: Parameters<typeof RepoStrip>[0]) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(() => root.render(createElement(RepoStrip, props)));
  return {
    host,
    unmount: async () => {
      await act(() => root.unmount());
      host.remove();
    },
  };
}
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());

function open(capabilities: string[], remote = false): void {
  Object.assign(getState(), {
    workspaceDir: "/w",
    threadId: "t-1",
    threads: [{ id: "t-1", title: "One" }],
    status: { state: "ready", capabilities },
    remoteThreadHosts: remote ? { "t-1": { environmentId: "env-1" } } : {},
    sendError: null,
  });
}

test("a thread with no repos shows Add folder, which opens the folder dialog straight away", async () => {
  let chosen = 0;
  const { host, unmount } = await render({ threadId: "t-1", checkouts: [], onEditRepos: () => {}, onChooseFolder: () => chosen++ });
  const chip = host.querySelector('[data-action="repo-add-folder"]');
  assert.ok(chip, "the chip is Add folder");
  assert.equal(chip.textContent, t.addFolder);
  assert.equal(host.querySelector('[data-action="repo-strip"]'), null, "not the repo count");
  await click(chip);
  assert.equal(chosen, 1);
  assert.equal(document.querySelector('[data-panel="repo-strip"]'), null, "no menu opens");
  await unmount();
});

test("without the folder dialog (an older engine) no repos still reads 0 repos", async () => {
  const { host, unmount } = await render({ threadId: "t-1", checkouts: [], onEditRepos: () => {} });
  assert.equal(host.querySelector('[data-action="repo-add-folder"]'), null);
  assert.match(host.querySelector('[data-action="repo-strip"]')!.textContent ?? "", new RegExp(t.count(0)));
  await unmount();
});

test("with repos the chip keeps the count, and its menu offers Choose a folder beside the repos dialog", async () => {
  let chosen = 0;
  const { host, unmount } = await render({ threadId: "t-1", checkouts: [API], onEditRepos: () => {}, onChooseFolder: () => chosen++ });
  const chip = host.querySelector('[data-action="repo-strip"]');
  assert.match(chip!.textContent ?? "", new RegExp(t.count(1)));
  await click(chip);
  const item = document.querySelector('[data-action="repo-choose-folder"]');
  assert.ok(item, "Choose a folder is in the menu");
  assert.match(item.textContent ?? "", new RegExp(t.chooseFolder));
  assert.ok(document.querySelector('[data-action="repo-edit"]'), "the repos dialog stays");
  await click(item);
  assert.equal(chosen, 1);
  await unmount();
});

test("a folder from anywhere is offered only on a thread on this computer whose engine has anyf1", () => {
  open(["wt1", "anyf1"]);
  assert.equal(canChooseAnyFolder(getState()), true);
  open(["wt1"]);
  assert.equal(canChooseAnyFolder(getState()), false);
  open(["wt1", "anyf1"], true);
  assert.equal(canChooseAnyFolder(getState()), false, "a remote thread's dialog would show this computer's folders");
});

test("each chosen folder goes on as anywhere; one that is no repo is git-initialised only on a yes", async () => {
  open(["wt1", "anyf1"]);
  repos.clear();
  repos.add("/far/tools");
  picks = ["/far/tools", "/far/notes", "/far/scratch"];
  asked.length = 0;
  const questions: string[] = [];
  await chooseFoldersForThread(async (folder) => (questions.push(folder), folder === "/far/notes"));

  assert.deepEqual(questions, ["/far/notes", "/far/scratch"], "asked about each folder that is not a repo");
  const adds = asked.filter((b) => b.type === "addRepoToThread") as { folder: string; anywhere?: boolean }[];
  assert.ok(adds.every((b) => b.anywhere === true));
  assert.deepEqual(
    adds.map((b) => b.folder),
    ["/far/tools", "/far/notes", "/far/notes", "/far/scratch"],
    "notes is tried again once it is a repo; scratch is not",
  );
  const inits = asked.filter((b) => b.type === "initRepos") as { folders: string[] }[];
  assert.deepEqual(
    inits.map((b) => b.folders),
    [["/far/notes"]],
    "git init runs only on the yes",
  );
  assert.equal(getState().sendError, null);
});

test("a refusal (CommandSlate's own data folder) is said under the composer", async () => {
  open(["wt1", "anyf1"]);
  repos.clear();
  picks = ["/data"];
  refusing = "/data is CommandSlate's own data folder, which the app writes to; choose a folder of your own";
  const data = refusing;
  let questions = 0;
  await chooseFoldersForThread(async () => (questions++, true));
  assert.equal(questions, 0, "a refusal is not a not-a-repo question");
  assert.equal(getState().sendError, data);
});

test("the thread folders dialog lists a folder from outside the workspace, and unticking it takes it off", async () => {
  const { ThreadReposDialog } = await import("./ThreadReposDialog.tsx");
  const saved: string[][] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const thread = { id: "t-1", title: "One", folders: ["/code/api", "/far/tools"], worktrees: [] } as never;
  const onSave = async (folders: string[]) => void saved.push(folders);
  await act(() => root.render(createElement(ThreadReposDialog, { thread, folders: ["/code/api"], onClose: () => {}, onSave })));
  const row = document.querySelector('[data-repo="tools"] input, [data-repo="tools"] [data-action="thread-repo-toggle"]');
  assert.ok(row, "the outside folder has a row");
  await click(row);
  await click(document.querySelector('[data-action="thread-repos-save"]'));
  assert.deepEqual(saved, [["/code/api"]]);
  await act(() => root.unmount());
  host.remove();
});
