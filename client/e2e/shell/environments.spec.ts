// A thread on another computer, end to end (env1): the real app on its
// engine, and a second engine on its own data root standing in for the other
// computer, sharing on loopback. Stand-in `claude`, `gh` and `glab` scripts
// are first on both engines' PATH, so no agent turn is spent and no host is
// reached; the project's remote is a bare repo in the scratch folder under a
// file link, so the other computer clones for real.
//
// What is driven is what an operator does: pair by code in Settings, pick the
// computer under Run on, start a thread, and work its Source Control from
// here, through to opening a request with the other computer's own CLI.
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import { Effect, Fiber } from "effect";
import { expect, type Page, test } from "@playwright/test";

import * as Engine from "../../src/engine/engine.ts";
import { cleanEnv, createNewSpace, createProject, engine, firstSpace, makeScratch, nameNewSpace, nameProject, shows, Slate, writeStoryboard } from "../harness.ts";

const PROJECT = "shop";
const HOST_NAME = "Garage Mac";

let slate: Slate;
let root = "";
let fakes = "";
let hostFakes = "";
let hostData = "";
let hostEngine: Engine.Engine | null = null;
let hostProcess: ChildProcess | null = null;
let hostFiber: Fiber.Fiber<never, never> | null = null;
/** What the app is launched with, for the launch after a restart. */
let appEnv: Record<string, string> = {};
const results: Record<string, string> = {};

/** Answers `<name> <first> <second> ...` from `<name>-<first>-<second>.out`, `.err` and `.code` beside it. */
const HOST_CLI = `#!/bin/sh
here="$(cd "$(dirname "$0")" && pwd)"
key="$here/$(basename "$0")-$1-$2"
echo "$@" >> "$key.calls"
[ -f "$key.out" ] && cat "$key.out"
[ -f "$key.err" ] && cat "$key.err" >&2
[ -f "$key.code" ] && exit "$(cat "$key.code")"
exit 0
`;
/** An agent CLI that is installed, takes a chat's turn and says nothing for a while, then gives up. */
const AGENT = `#!/bin/sh
case "$1" in --version|-v) echo "0.0.0 (stand-in)"; exit 0;; esac
echo "$@" >> "$(dirname "$0")/claude.calls"
case "$2" in --input-format) sleep 12;; esac
echo "stand-in agent: not starting" >&2
exit 1
`;
/** A shell that reads no profile, so the PATH the engine asks it for is the launch's. */
const SHELL = `#!/bin/sh
case "$1" in -*c) shift; exec /bin/sh -c "$@";; esac
exec /bin/sh
`;

/** What the other computer's stand-in host CLI answers `<cli> <first> <second>` with from now on. This computer's has no answers. */
function answers(key: string, out: string, err = "", code = 0): void {
  writeFileSync(join(hostFakes, `${key}.out`), out);
  writeFileSync(join(hostFakes, `${key}.err`), err);
  writeFileSync(join(hostFakes, `${key}.code`), String(code));
}

const REQUESTS = (branch: string) =>
  JSON.stringify([
    {
      number: 7,
      title: "Rate limit by account",
      url: "https://github.com/acme/shop/pull/7",
      state: "OPEN",
      isDraft: false,
      author: { login: "sam" },
      headRefName: branch,
      baseRefName: "main",
      updatedAt: new Date(Date.now() - 3_600_000).toISOString(),
      reviewDecision: "APPROVED",
      statusCheckRollup: [{ __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/acme/shop/actions/runs/1/job/22" }],
    },
  ]);
const panel = (page: Page) => page.locator('[role=tabpanel][data-surface="prs"]');

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: gitEnv() }).trim();
/** Git as this computer's engine runs it: the scratch config. */
const gitEnv = () => ({ ...process.env, GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1" });

const askHost = (body: Parameters<Engine.Engine["ask"]>[0]) => Effect.runPromise(hostEngine!.ask(body));

type HostThread = { id: string; title?: string; worktrees?: { path: string; branch: string }[]; folders?: string[] };
/** The other computer's threads, read from its store. */
function hostThreads(): HostThread[] {
  const file = join(hostData, "commandslate.sqlite");
  if (!existsSync(file)) return [];
  const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
  try {
    return (db.prepare("SELECT record FROM threads ORDER BY workspace, position").all() as { record: string }[]).map((row) => JSON.parse(row.record) as HostThread);
  } finally {
    db.close();
  }
}

const tab = (page: Page, surface: string) => page.locator(`[data-tab="${surface}"]:not([inert] *)`);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  root = slate.scratch.root;
  fakes = join(root, "fakes");
  mkdirSync(fakes);
  for (const [name, body] of [["claude", AGENT], ["gh", HOST_CLI], ["glab", HOST_CLI], ["plain-shell", SHELL]] as const) {
    writeFileSync(join(fakes, name), body);
    chmodSync(join(fakes, name), 0o755);
  }
  // The other computer has its own, so a request seen here can only be what its CLI answered.
  hostFakes = join(root, "host-fakes");
  mkdirSync(hostFakes);
  for (const [name, body] of [["claude", AGENT], ["gh", HOST_CLI], ["glab", HOST_CLI], ["plain-shell", SHELL]] as const) {
    writeFileSync(join(hostFakes, name), body);
    chmodSync(join(hostFakes, name), 0o755);
  }
  mkdirSync(join(root, "remotes"));
  writeFileSync(join(root, "gitconfig"), "[user]\n\tname = CommandSlate e2e\n\temail = e2e@commandslate.invalid\n[init]\n\tdefaultBranch = main\n");
  appEnv = {
    CS_DESKTOP_HANDSFREE: "1",
    SHELL: join(fakes, "plain-shell"),
    PATH: `${fakes}${delimiter}${process.env.PATH ?? ""}`,
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    // What the file picker answers: a file on this computer, attached to the other's thread.
    CS_DESKTOP_PICK_FILES: join(root, "attach", "limits.txt"),
  };
  mkdirSync(join(root, "attach"));
  writeFileSync(join(root, "attach", "limits.txt"), "100 requests a minute per account\n");

  // The other computer: an engine on its own data, repos and worktrees, with nobody at it.
  hostData = join(root, "host-data");
  mkdirSync(hostData);
  writeFileSync(join(hostData, "settings.json"), JSON.stringify({ workspacesRoot: join(root, "host-spaces"), worktreesRoot: join(root, "host-wt") }));
  await startHost();
  // One port for the run, so the other computer is found where it was after it comes back.
  const shared = await askHost({ type: "lanConfigure", enabled: true, bindAddr: `127.0.0.1:${await freePort()}`, reposRoot: join(root, "host-repos") });
  expect(shared.type === "lanStatus" && shared.listening).toBe(true);

  await slate.launch(appEnv);
});

/** A port nothing listens on now. */
const freePort = () =>
  new Promise<number>((done, failed) => {
    const probe = createServer();
    probe.once("error", failed);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => done(port));
    });
  });

/** The other computer's engine started on its data, and this run's handle on it. */
async function startHost(): Promise<void> {
  hostEngine = null;
  rmSync(join(hostData, "daemon.endpoint"), { force: true });
  hostProcess = spawn(engine, ["serve", "--data-dir", hostData, "--idle-minutes", "30"], {
    stdio: "ignore",
    env: cleanEnv({ ...appEnv, SHELL: join(hostFakes, "plain-shell"), PATH: `${hostFakes}${delimiter}${process.env.PATH ?? ""}`, COMMANDSLATE_DATA_DIR: hostData }),
  });
  await expect.poll(() => existsSync(join(hostData, "daemon.endpoint")), { timeout: 20_000 }).toBe(true);
  hostFiber = Effect.runFork(Engine.supervise({ dataDir: hostData, onEvent: () => {}, onState: (_state, eng) => void (hostEngine = eng) }));
  await expect.poll(() => hostEngine !== null, { timeout: 20_000 }).toBe(true);
}

/** The other computer switched off: its engine gone with no goodbye. */
async function stopHost(): Promise<void> {
  if (hostFiber) Effect.runFork(Fiber.interrupt(hostFiber));
  hostFiber = null;
  hostEngine = null;
  const child = hostProcess;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((done) => child.once("exit", done));
  child.kill("SIGKILL");
  await gone;
}

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
  if (info.status !== info.expectedStatus) await slate.step(info, "failed here").catch(() => undefined);
});

test.afterAll(async ({}, info) => {
  await slate.quit(info).catch(() => undefined);
  if (hostFiber) Effect.runFork(Fiber.interrupt(hostFiber));
  hostProcess?.kill();
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

test("first run: a project whose repo is on a remote the other computer can clone", async ({}, info) => {
  const { page } = slate;
  if (process.platform === "darwin") {
    await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
    await page.locator("[data-action=not-now]").first().click();
    await page.locator("[data-action=not-now]").first().click();
    await page.getByRole("button", { name: "Choose…" }).click();
    await expect(page.getByText("3 of 3 done")).toBeVisible();
    await page.locator("[data-action=continue]").click();
  }
  await firstSpace(page);
  const spaceDir = `${slate.scratch.spaces}/default-space`;
  const shown = spaceDir.startsWith(`${homedir()}/`) ? spaceDir.slice(homedir().length + 1) : spaceDir;
  await expect(page.getByText(shown).first()).toBeVisible({ timeout: 30_000 });
  await nameProject(page, PROJECT);
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible();
  const repo = join(spaceDir, PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
  writeFileSync(join(repo, "README.md"), "# shop\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-m", "chore: first commit");
  git(repo, "branch", "-M", "main");
  execFileSync("git", ["init", "--bare", "-b", "main", join(root, "remotes", "shop.git")], { env: gitEnv() });
  // A file link, spelt as a URL (a space in the scratch path is %20), which both engines take for a remote.
  git(repo, "remote", "add", "origin", pathToFileURL(join(root, "remotes", "shop.git")).href);
  git(repo, "push", "-u", "origin", "main");
  await slate.step(info, "Project made and pushed");
});

test("pairing by code: the other computer is listed and online", async ({}, info) => {
  const { page } = slate;
  const made = await askHost({ type: "lanCreatePairingCode", host: "127.0.0.1", ttlSeconds: 120 });
  expect(made.type).toBe("lanPairingCode");
  if (made.type !== "lanPairingCode") return;
  await page.locator("[data-action=settings]").first().click();
  await page.locator("[data-category=environments]").first().click();
  await page.locator("[data-action=use-code]").click();
  await page.getByLabel("Paste pairing code or link").fill(made.code);
  // The SSH form has a name field labelled alike: this is the pairing one's.
  await page.locator("[data-field=pair-name]").fill(HOST_NAME);
  await page.locator("[data-action=pair-with-code]").click();
  const card = page.locator("[data-environment]").filter({ hasText: HOST_NAME });
  await shows(card, 30_000);
  await shows(card.locator('[data-state="ready"]'), 30_000);
  await slate.step(info, "Paired and online");
  // Out of Settings by its scrim, as a click beside the sheet is.
  await page.mouse.click(4, 450);
  await expect(page.locator("[data-category=environments]")).toHaveCount(0);
});

test("a thread started on the other computer is made there, from its own clone, and listed here under its name", async ({}, info) => {
  const { page } = slate;
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  const row = page.locator(`[data-project-row="${PROJECT}"]`);
  await shows(row, 15_000);
  const button = row.locator("[data-action=new-thread]");
  await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
  await shows(page.locator("[data-action=idea]"), 15_000);
  await shows(page.locator(`[data-tag="${PROJECT}"]`), 15_000);
  await page.locator("[data-action=environment]").click();
  await page.getByRole("menuitemradio", { name: HOST_NAME }).click();
  await expect(page.locator("[data-action=environment]")).toContainText(HOST_NAME);
  await page.locator("[data-action=idea]").fill("Key the rate limiter on the account");
  await slate.step(info, "Run on the other computer picked");
  await page.locator("[data-action=idea]").press("Enter");

  // Made on the other computer, in a worktree cut from its own clone of the remote.
  await expect.poll(() => hostThreads()[0]?.worktrees?.length ?? 0, { timeout: 60_000 }).toBeGreaterThan(0);
  const thread = hostThreads()[0]!;
  const worktree = thread.worktrees![0]!;
  expect(worktree.path.startsWith(join(root, "host-wt"))).toBe(true);
  expect(existsSync(join(root, "host-repos"))).toBe(true);
  expect(readFileSync(join(worktree.path, "README.md"), "utf8")).toBe("# shop\n");
  // Nothing of it is on this computer.
  expect(slate.threadsOnDisk().some((t) => t.id === thread.id)).toBe(false);

  // Listed here, under the other computer's name, with what was typed.
  const listed = page.locator(`[data-thread="${thread.id}"]`).first();
  await shows(listed, 30_000);
  await shows(page.locator(`[data-host-tag]`).filter({ hasText: HOST_NAME }).first(), 15_000);
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 60_000);
  await slate.step(info, "Thread on the other computer, listed here");
});

test("its row here says what the other computer says: working while its turn runs, and the lines it changed", async ({}, info) => {
  const { page } = slate;
  const thread = hostThreads()[0]!;
  const row = page.locator(`[data-thread="${thread.id}"]`).first();
  // The turn is the other computer's: only its engine knows it is on one.
  await shows(row.locator("[data-row-working]"), 10_000);
  await slate.step(info, "Working, as the other computer reports");
  // The agent gives up, and the row stops saying so.
  await expect(row.locator("[data-row-working]")).toHaveCount(0, { timeout: 60_000 });

  // A commit in the other computer's worktree is counted on the row here.
  const worktree = thread.worktrees![0]!.path;
  writeFileSync(join(worktree, "README.md"), "# shop\n\nRate limits are per account.\n");
  git(worktree, "commit", "-am", "docs: say what the limit is keyed on");
  await shows(row.locator("[data-row-diff]"), 60_000);
  await slate.step(info, "Its changes counted here");
});

test("its requests are read by the other computer's CLI, and a signed-out one is said to be that computer's", async ({}, info) => {
  const { page } = slate;
  const { path, branch } = hostThreads()[0]!.worktrees![0]!;
  await page.locator("[data-action=deck-show]").first().click();
  await page.locator("[data-open=prs]").click();
  await shows(tab(page, "prs"), 15_000);

  // As a push to a GitHub repo leaves the other computer's clone, with its CLI signed in.
  git(path, "remote", "set-url", "origin", "git@github.com:acme/shop.git");
  git(path, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  answers("gh-pr-list", REQUESTS(branch));
  await panel(page).locator("[data-action=prs-refresh]").first().click();
  const card = panel(page).locator('[data-pr="7"]');
  await shows(card, 30_000);
  await expect(card).toHaveAttribute("data-pr-state", "open");
  expect(readFileSync(join(hostFakes, "gh-pr-list.calls"), "utf8")).toContain("pr list");
  expect(existsSync(join(fakes, "gh-pr-list.calls"))).toBe(false);
  await slate.step(info, "The other computer's request, read by its own CLI");

  // Signed out there: said as that computer's, never as no requests.
  answers("gh-pr-list", "", "To get started with GitHub CLI, please run:  gh auth login\n", 4);
  await panel(page).locator("[data-action=prs-refresh]").first().click();
  const setup = panel(page).locator('[data-cli-setup="signedOut"]');
  await shows(setup, 30_000);
  await expect(setup).toContainText(`gh is signed out on ${HOST_NAME}`);
  await expect(panel(page).locator("[data-pr]")).toHaveCount(0);
  await slate.step(info, "Signed out on the other computer");
});

test("Source Control works its worktree on the other computer: a change is seen, committed and pushed from here", async ({}, info) => {
  const { page } = slate;
  const { path, branch } = hostThreads()[0]!.worktrees![0]!;
  // Its origin is the bare repo again, so a push is a real one.
  git(path, "remote", "set-url", "origin", pathToFileURL(join(root, "remotes", "shop.git")).href);
  git(path, "update-ref", "-d", `refs/remotes/origin/${branch}`);
  writeFileSync(join(path, "LIMITS.md"), "One bucket per account.\n");
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-add-git]").click();
  const sc = page.locator('[role=tabpanel][data-surface="git"]');
  await shows(sc.getByText("LIMITS.md").first(), 30_000);
  // Nothing of it is on this computer: the file is read where it is.
  expect(existsSync(join(slate.scratch.spaces, "default-space", PROJECT, "LIMITS.md"))).toBe(false);
  await slate.step(info, "The other computer's change, seen here");

  // Committed there, as its agent does, then pushed with this window's button: the other computer's git does the push.
  git(path, "add", "LIMITS.md");
  git(path, "commit", "-m", "docs: one bucket per account");
  const head = git(path, "rev-parse", "HEAD");
  const bare = join(root, "remotes", "shop.git");
  const pushedHead = () => {
    try {
      return git(bare, "rev-parse", `refs/heads/${branch}`);
    } catch {
      return "";
    }
  };
  expect(pushedHead()).toBe("");
  await sc.locator("[data-action=refresh]").first().click();
  await expect(sc.getByText("LIMITS.md")).toHaveCount(0, { timeout: 30_000 });
  await sc.locator("[data-action=push]").first().click();
  await expect.poll(pushedHead, { timeout: 30_000 }).toBe(head);
  await slate.step(info, "Pushed from here by the other computer");
});

/** The text of the last terminal in [scope], read from its xterm (WebGL draws on a canvas). */
const terminalText = (page: Page, scope: string) =>
  page.evaluate((scope) => {
    const hosts = document.querySelectorAll(`${scope} .xterm`);
    type Buffer = { length: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined };
    const host = hosts[hosts.length - 1]?.parentElement as (HTMLElement & { __xterm?: { buffer: { active: Buffer } } }) | null | undefined;
    const buf = host?.__xterm?.buffer.active;
    if (!buf) return host?.querySelector(".xterm-rows")?.textContent ?? "";
    const lines: string[] = [];
    for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? "");
    return lines.join("\n");
  }, scope);

test("its deck Terminal is a shell on the other computer, in its worktree, streamed here", async ({}, info) => {
  const { page } = slate;
  const { path } = hostThreads()[0]!.worktrees![0]!;
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-add-terminal]").click();
  const scope = '[role=tabpanel][data-surface="terminal"]';
  const terminal = page.locator(`${scope} .xterm`).last();
  await shows(terminal, 30_000);
  await terminal.click();
  await page.keyboard.type("pwd > deck-pwd.txt; echo cs-host-$((40+2))\n");
  // Typed here, run there: in the other computer's worktree, and its output drawn here.
  await expect.poll(() => existsSync(join(path, "deck-pwd.txt")), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => terminalText(page, scope), { timeout: 30_000 }).toContain("cs-host-42");
  // The other computer's engine holds it, under its own folder for the space.
  const listed = await askHost({ type: "list" });
  const ours = listed.type === "sessions" ? listed.sessions.filter((s) => s.key.paneId.startsWith(`deck-term-${hostThreads()[0]!.id}-`)) : [];
  expect(ours.length).toBeGreaterThan(0);
  expect(ours.every((s) => s.key.boardDir.startsWith(hostData))).toBe(true);
  rmSync(join(path, "deck-pwd.txt"));
  await slate.step(info, "A terminal on the other computer, here");
});

test("Run Tools lists its worktree on the other computer, and a dev server started here runs there", async ({}, info) => {
  const { page } = slate;
  const thread = hostThreads()[0]!;
  const { path } = thread.worktrees![0]!;
  writeFileSync(join(path, "package.json"), JSON.stringify({ name: "shop", scripts: { dev: "node -e \"console.log('ran-on-host-' + process.pid); setInterval(() => {}, 1000)\"" } }));
  await page.locator("[data-action=search]").first().click();
  await page.locator("[data-palette] input").fill("Run Tools");
  await page.locator("[data-palette] [data-item='surface:runTools']").click();
  await page.locator("[data-action=refresh-run-targets]").first().click();
  const checkout = page.locator(`[data-run-checkout="${path}"]`);
  await shows(checkout, 30_000);
  await slate.step(info, "The other computer's worktree in Run Tools");
  if ((await checkout.locator("[data-action=run-target]").count()) === 0) await checkout.locator("button").first().click();
  await checkout.locator("[data-action=run-target]").first().click();
  // Started by the other computer's engine, for that thread, and listed here as a dev server.
  await expect
    .poll(
      async () => {
        const listed = await askHost({ type: "list" });
        return listed.type === "sessions" ? listed.sessions.filter((s) => s.running && s.cwd?.startsWith(path)).length : 0;
      },
      { timeout: 30_000 },
    )
    .toBeGreaterThan(0);
  const run = page.locator("[data-run][data-running=true]").first();
  await shows(run, 30_000);
  await slate.step(info, "A dev server on the other computer, listed here");
  // Stopped from here: the stop goes to the computer that holds it.
  await checkout.locator("[data-action=stop-target]").first().click();
  await expect(page.locator("[data-run][data-running=true]")).toHaveCount(0, { timeout: 30_000 });
  rmSync(join(path, "package.json"));
});

test("what is done to it here is done there: a reply, a new name, the archive and back", async ({}, info) => {
  const { page } = slate;
  const id = hostThreads()[0]!.id;
  const onHost = () => hostThreads().find((t) => t.id === id) as (HostThread & { archivedAt?: string | null }) | undefined;
  const row = page.locator(`[data-thread="${id}"]`).first();

  // A reply typed here is the other computer's agent's next turn. This computer's calls so far include the
  // thread first run opened on (312a92a74), so only what comes after the reply is read.
  const localCalls = () => (existsSync(join(fakes, "claude.calls")) ? readFileSync(join(fakes, "claude.calls"), "utf8") : "");
  const before = localCalls().length;
  await page.locator("[data-action=compose]").first().fill("Use the account id, not the email");
  await page.locator("[data-action=compose]").first().press("Enter");
  await shows(page.locator("[data-message=user]").filter({ hasText: "Use the account id, not the email" }), 30_000);
  await shows(row.locator("[data-row-working]"), 15_000);
  await expect(row.locator("[data-row-working]")).toHaveCount(0, { timeout: 60_000 });
  // This computer started no agent for it.
  expect(localCalls().slice(before)).not.toContain("--input-format");
  expect(readFileSync(join(hostFakes, "claude.calls"), "utf8")).toContain("--input-format");

  await row.dblclick();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Limiter by account");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("Limiter by account");
  await expect.poll(() => onHost()?.title).toBe("Limiter by account");

  const choose = (action: string, target = row) =>
    expect(async () => {
      await target.click({ button: "right", timeout: 5_000 });
      await page.locator(`[data-action=${action}]`).click({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });
  await choose("archive-thread");
  await expect(page.locator(`[data-thread="${id}"]`)).toHaveCount(0);
  await expect.poll(() => onHost()?.archivedAt ?? null).not.toBeNull();
  await page.locator("[data-action=archive]").click();
  await choose("archive-thread", page.locator(`[data-thread="${id}"]`).first());
  await expect.poll(() => onHost()?.archivedAt ?? null).toBeNull();
  await shows(row, 15_000);
  await row.click();
  await slate.step(info, "Renamed and archived there, from here");
});

/** The thread's folder in the other computer's data, where its chat keeps what it shows. */
function hostThreadDir(threadId: string): string {
  const spaces = join(hostData, "workspaces");
  const space = readdirSync(spaces).find((name) => existsSync(join(spaces, name, "threads", threadId)));
  if (!space) throw new Error(`the other computer has no folder for ${threadId}`);
  return join(spaces, space, "threads", threadId);
}

test("a file its chat shows is fetched from the other computer, and nothing else there can be", async () => {
  const { page } = slate;
  const thread = hostThreads()[0]!;
  const environmentId = await page.locator("[data-host-tag]").first().getAttribute("data-host-tag");
  expect(environmentId).toMatch(/^env-/);
  const shown = join(hostThreadDir(thread.id), "shown");
  mkdirSync(shown, { recursive: true });
  writeFileSync(join(shown, "notes.md"), "# Limits\n\nKeyed on the account.\n");
  const read = (path: string, env: string | undefined) =>
    page.evaluate(([p, e]) => (window as unknown as { commandslate: { readShown(path: string, env?: string): Promise<unknown> } }).commandslate.readShown(p!, e), [path, env] as const);

  // The path is the other computer's: this one has no such file, and reads its copy.
  expect(await read(join(shown, "notes.md"), environmentId!)).toMatchObject({ kind: "text", text: "# Limits\n\nKeyed on the account.\n" });
  const copies = join(slate.scratch.data, "environments", "shown", environmentId!);
  // One copy: its own folder, and beside it the stamp the host gave it (hostCopies.ts).
  const [key] = readdirSync(copies).filter((name) => !name.endsWith(".json"));
  expect(readdirSync(copies).sort()).toEqual([key, `${key}.json`]);
  expect(readdirSync(join(copies, key!))).toEqual(["notes.md"]);
  // Asked as this computer's own, it is not one of its chats' files.
  expect(await read(join(shown, "notes.md"), undefined)).toEqual({ kind: "missing" });
  // Only what a chat holds is given: not the other computer's settings, nor its repo.
  expect(await read(join(hostData, "settings.json"), environmentId!)).toEqual({ kind: "missing" });
  expect(await read(join(thread.worktrees![0]!.path, "README.md"), environmentId!)).toEqual({ kind: "missing" });
  expect(await read(join(shown, "..", "..", "..", "..", "..", "settings.json"), environmentId!)).toEqual({ kind: "missing" });
});

test("files go both ways: one attached here reaches the other computer's chat, and one of its worktree is copied here", async ({}, info) => {
  const { page } = slate;
  const thread = hostThreads()[0]!;
  const space = join(hostThreadDir(thread.id), "..", "..");
  const row = page.locator(`[data-thread="${thread.id}"]`).first();
  await row.click();

  // Attached here with the composer's picker, sent there before the turn, and named there.
  await page.locator("[data-action=plus]").first().click();
  await page.locator("[data-action=plus-files]").click();
  await shows(page.locator("[data-file='limits.txt']").first(), 10_000);
  await page.locator("[data-action=compose]").first().fill("These are the limits");
  await page.locator("[data-action=compose]").first().press("Enter");
  const dropped = join(space, "dropped", "limits.txt");
  await expect
    .poll(() => (existsSync(dropped) ? readFileSync(dropped, "utf8") : ""), { timeout: 30_000 })
    .toBe("100 requests a minute per account\n");
  await shows(page.locator("[data-message=user]").filter({ hasText: "These are the limits" }), 30_000);
  await shows(page.locator("[data-message=user] [data-file='limits.txt']").first(), 30_000);
  await slate.step(info, "A file attached here, sent to the other computer");
  await expect(row.locator("[data-row-working]")).toHaveCount(0, { timeout: 60_000 });

  // A file of its worktree there: copied here, and one written there from here.
  const environmentId = (await page.locator("[data-host-tag]").first().getAttribute("data-host-tag"))!;
  const worktree = thread.worktrees![0]!.path;
  // A checkout is named by its repo folder's leaf, as the Explorer names it.
  const repo = (thread.folders?.[0] ?? worktree).split("/").pop()!;
  const source = { workspaceDir: space, threadId: thread.id, repo, path: "README.md" };
  type Files = {
    copyFromHost(env: string, source: unknown, how: string): Promise<string | null>;
    sendToHost(env: string, local: string, target: unknown): Promise<{ ok: boolean; path?: string }>;
  };
  const copy = await page.evaluate(([env, src]) => (window as unknown as { commandslate: Files }).commandslate.copyFromHost(env, src, "keep"), [environmentId, source] as const);
  expect(copy && copy.startsWith(join(slate.scratch.data, "environments", "files", environmentId))).toBe(true);
  expect(readFileSync(copy!, "utf8")).toBe(readFileSync(join(worktree, "README.md"), "utf8"));

  const send = (path: string) =>
    page.evaluate(
      ([env, local, target]) => (window as unknown as { commandslate: Files }).commandslate.sendToHost(env, local, target),
      [environmentId, join(root, "attach", "limits.txt"), { ...source, path }] as const,
    );
  expect(await send("docs/limits.txt")).toEqual({ ok: true, path: "docs/limits.txt" });
  expect(readFileSync(join(worktree, "docs", "limits.txt"), "utf8")).toBe("100 requests a minute per account\n");
  // Nothing goes past the worktree, nor over a file there unasked.
  for (const path of ["../escaped.txt", "docs/limits.txt"]) expect((await send(path)).ok).toBe(false);
  expect(existsSync(join(worktree, "..", "escaped.txt"))).toBe(false);
  rmSync(join(worktree, "docs"), { recursive: true, force: true });
});

test("the other computer goes away and comes back: its thread says so, and is as it was", async ({}, info) => {
  const { page } = slate;
  const thread = hostThreads()[0]!;
  const row = page.locator(`[data-thread="${thread.id}"]`).first();
  await stopHost();
  // Seen gone by the connection's own check, with nothing asked of it.
  await expect(row).toHaveAttribute("data-offline", "true", { timeout: 45_000 });
  await expect(page.locator("[data-host-tag]").first()).toContainText(`${HOST_NAME} offline`);
  // Whatever it was doing, nothing says it still is.
  await expect(row.locator("[data-row-working]")).toHaveCount(0);
  await slate.step(info, "The other computer is off");

  // Run on does not offer a computer that cannot take the thread.
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  await page.locator("[data-action=environment]").click();
  await expect(page.getByRole("menuitemradio", { name: HOST_NAME })).toBeDisabled();
  await page.keyboard.press("Escape");

  await startHost();
  await expect(row).not.toHaveAttribute("data-offline", "true", { timeout: 60_000 });
  await row.click();
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 30_000);
  await slate.step(info, "Back, and its thread as it was");
});

test("from another space, its thread stays listed under its own, with what the other computer says of it", async ({}, info) => {
  const { page } = slate;
  const id = hostThreads()[0]!.id;
  // A space of repos already on this computer: a folder with one in it.
  const folder = join(root, "second-space");
  mkdirSync(join(folder, "notes"), { recursive: true });
  git(join(folder, "notes"), "init", "-b", "main");
  writeFileSync(join(folder, "notes", "README.md"), "# notes\n");
  git(join(folder, "notes"), "add", "README.md");
  git(join(folder, "notes"), "commit", "-m", "chore: first commit");
  await slate.app.evaluate((_electron, path) => {
    process.env.CS_DESKTOP_PICK = path;
  }, folder);
  await page.locator("[data-action=new-space]").first().click();
  await page.locator("[role=dialog] [data-action=space-from-folders]").click();
  await nameNewSpace(page, "Second");
  await shows(page.locator("[role=dialog] [data-repo=notes]"), 30_000);
  await createNewSpace(page);
  await expect(page.locator("[role=dialog]")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.locator("aside [data-space][aria-current=true]")).toContainText("Second", { timeout: 30_000 });

  // Back on the first space, from its tile on the rail: its list still has the other computer's thread.
  await page.locator('aside [data-action=rail-space][aria-label^="Default space"]').click();
  const row = page.locator(`aside [data-thread="${id}"]`).first();
  await shows(row, 45_000);
  await shows(page.locator("[data-host-tag]").filter({ hasText: HOST_NAME }).first(), 15_000);
  await shows(row.locator("[data-row-diff]"), 45_000);
  await slate.step(info, "Listed under its own space, back from another");

  // Opening it opens its chat.
  await row.click();
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 30_000);
  await expect(page.locator("aside [data-space][aria-current=true]")).toContainText("Default space");
});

test("restart: the pairing and the other computer's thread are there when the app comes back", async ({}, info) => {
  const thread = hostThreads()[0]!;
  await slate.quit(info);
  // Stopping this computer's engine stops everything on the scratch folder, the other computer's too: it is started again.
  slate.stopEngine();
  await sleep(500);
  await stopHost();
  await startHost();
  await slate.launch(appEnv);
  const { page } = slate;
  // The pairing is kept, and connects again with nothing asked.
  await page.locator("[data-action=settings]").first().click();
  await page.locator("[data-category=environments]").first().click();
  const card = page.locator("[data-environment]").filter({ hasText: HOST_NAME });
  await shows(card.locator('[data-state="ready"]'), 30_000);
  await slate.step(info, "Still paired after a restart");
  await page.mouse.click(4, 450);
  await expect(page.locator("[data-category=environments]")).toHaveCount(0);
  const row = page.locator(`[data-thread="${thread.id}"]`).first();
  await shows(row, 60_000);
  await expect(row).not.toHaveAttribute("data-offline", "true");
  await shows(page.locator("[data-host-tag]").filter({ hasText: HOST_NAME }).first(), 15_000);
  await row.click();
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 30_000);
  await slate.step(info, "After a restart");
});

test("this computer taken off the other's list is told so, and removing the other here takes its threads off the list", async ({}, info) => {
  const { page } = slate;
  const id = hostThreads()[0]!.id;
  const row = page.locator(`aside [data-thread="${id}"]`).first();
  await shows(row, 30_000);

  // The other computer's owner removes this one from its devices.
  const before = await askHost({ type: "lanStatus" });
  expect(before.type === "lanStatus" && before.devices.length).toBe(1);
  if (before.type !== "lanStatus") return;
  const after = await askHost({ type: "lanRevokeDevice", deviceId: before.devices[0]!.id });
  expect(after.type === "lanStatus" && after.devices.length).toBe(0);

  await page.locator("[data-action=settings]").first().click();
  await page.locator("[data-category=environments]").first().click();
  const card = page.locator("[data-environment]").filter({ hasText: HOST_NAME });
  // Refused, which is not the same as away: it is not tried again and again.
  await shows(card.locator('[data-state="auth_failed"]'), 45_000);
  await slate.step(info, "No longer allowed by the other computer");
  // Its thread cannot be worked meanwhile, and says so.
  await expect(row).toHaveAttribute("data-offline", "true");

  await card.locator("[data-action=remove-environment]").click();
  await expect(page.locator("[data-environment]")).toHaveCount(0);
  await page.mouse.click(4, 450);
  await expect(page.locator("[data-category=environments]")).toHaveCount(0);
  // Nothing here can reach its threads now: none is left listed, and the one that was open is closed.
  await expect(page.locator(`[data-thread="${id}"]`)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-host-tag]")).toHaveCount(0);
  await expect(page.locator("[data-message=user]")).toHaveCount(0);
  // The other computer still has it: removing a computer here deletes nothing there.
  expect(hostThreads().map((t) => t.id)).toContain(id);
  await slate.step(info, "Removed here, kept there");
});
