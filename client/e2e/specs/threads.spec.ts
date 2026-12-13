// Threads, end to end: the real app, the real engine and a real agent, driven
// the way a person drives them, each step pictured. Every scenario runs at
// most one agent plus one sub-agent or one sub-thread, so a run is quick and
// cheap; the scenarios run in order and build on each other's threads.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expect, type Locator, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, MODEL, nameProject, shows, Slate, TURN_MS, writeStoryboard } from "../harness.ts";

/** The one project the run's threads work on. */
const PROJECT = "e2e-app";

/**
 * Each brief asks for a sum, so the answer appears nowhere in the request: a
 * reply holding it was worked out by the agent, not echoed from the bubble above.
 */
// Small sums: a quick model gets four-digit ones wrong often enough to fail a run.
const PONG = { ask: "Reply with the word PONG, a dash, then the sum of 40 and 2, with no spaces and nothing else. Do not use any tools.", answer: "PONG-42" };
const FILE = { name: "e2e-note.txt", ask: "Create the file e2e-note.txt at the root of the repo, holding one line: NOTE- followed by the sum of 20 and 6. Do not commit. Then reply with DONE.", content: "NOTE-26" };
const SUB_AGENT = {
  ask:
    "Use your Task tool exactly once, to launch exactly one general-purpose sub-agent with this prompt: " +
    '"Reply with the word SUB, a dash, then the sum of 10 and 7, and nothing else. Use no tools." ' +
    "Launch no other sub-agent and use no other tool. When it answers, reply with its answer and nothing else.",
  answer: "SUB-17",
};
const SUB_THREAD = {
  ask:
    `Coordinate exactly one sub-thread, no more, on Claude Code with the model haiku. Its brief: create the file sub-thread.txt at the root of the repo holding one line, SUBTHREAD- followed by the sum of 30 and 3, commit it with the message "chore: sub-thread note", then report done. ` +
    "Do not do its work yourself and start no other sub-thread or sub-agent. When it reports, reply with the line it wrote and nothing else.",
  answer: "SUBTHREAD-33",
};

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

let slate: Slate;
const results: Record<string, string> = {};
/** The scenarios' threads by role, as the engine keeps them. */
const threads: Record<"chat" | "subAgent" | "coordinator", string | undefined> = { chat: undefined, subAgent: undefined, coordinator: undefined };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  await slate.launch();
});

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
});

test.afterAll(async ({}, info) => {
  await slate.quit(info).catch(() => undefined);
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

/** The thread on screen's id, from its row in the thread list. */
async function openThreadId(page: Page): Promise<string> {
  const id = await page.locator("[data-thread][aria-current=true], [data-thread][aria-selected=true], [data-thread][data-selected]").first().getAttribute("data-thread").catch(() => null);
  if (id) return id;
  // Rows mark the open one differently across surfaces; the newest top-level thread on disk is the one just started.
  const top = slate.threadsOnDisk().filter((t) => !t.parentId);
  return top[top.length - 1]!.id;
}

/**
 * Waits for the open thread's turn to end with an answer holding [text]. A
 * turn that ends on another answer fails at once, quoting it, rather than
 * waiting out the turn's whole allowance.
 */
async function turnEnds(page: Page, text: string): Promise<void> {
  const answers = page.locator("[data-message=assistant]");
  const working = page.locator("[data-part=turn-status][data-working]");
  let quietSince = 0;
  await expect
    .poll(
      async () => {
        if ((await answers.filter({ hasText: text }).count()) > 0 && (await working.count()) === 0) return "answered";
        // Quiet for a few seconds with an answer on screen: the turn ended without the one asked for.
        // Only an answer below the newest message counts: one above it belongs to a turn before.
        const answeredLast = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].at(-1)?.getAttribute("data-message") === "assistant");
        const quiet = (await working.count()) === 0 && answeredLast;
        quietSince = quiet ? quietSince || Date.now() : 0;
        if (quiet && Date.now() - quietSince > 8_000) return `ended on: ${(await answers.last().innerText()).slice(0, 200)}`;
        return "working";
      },
      { timeout: TURN_MS, intervals: [1_000] },
    )
    .toBe("answered");
}

/**
 * Waits until [started] shows, or the open thread's turn ends without it,
 * quiet for a few seconds on an answer: the agent asked something first.
 */
async function startedOrAsked(page: Page, started: Locator): Promise<"started" | "asked"> {
  const working = page.locator("[data-part=turn-status][data-working]");
  let quietSince = 0;
  let seen: "started" | "asked" | undefined;
  await expect
    .poll(
      async () => {
        if ((await started.count()) > 0) return (seen = "started");
        const answeredLast = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].at(-1)?.getAttribute("data-message") === "assistant");
        const quiet = (await working.count()) === 0 && answeredLast;
        quietSince = quiet ? quietSince || Date.now() : 0;
        if (quiet && Date.now() - quietSince > 8_000) return (seen = "asked");
        return "working";
      },
      { timeout: TURN_MS, intervals: [1_000] },
    )
    .not.toBe("working");
  return seen!;
}

/** Sends [text] from the open thread's composer, as a person types and presses send. */
async function send(page: Page, text: string): Promise<void> {
  await page.locator("[data-action=compose]").click();
  await page.keyboard.type(text);
  await page.locator("[data-action=send]").click();
}

/**
 * Starts a thread on [text] from the project's row in Projects, which tags the
 * idea box with that repo alone. The thread list's New thread clears the tags,
 * and a thread with no repo asks the operator for one before it can work.
 */
async function startFromIdeaBox(page: Page, text: string, opts: { coordinate?: boolean } = {}): Promise<void> {
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  const row = page.locator(`[data-project-row="${PROJECT}"]`);
  await shows(row, 15_000);
  const button = row.locator("[data-action=new-thread]");
  await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
  await shows(page.locator("[data-action=idea]"), 15_000);
  await shows(page.locator(`[data-tag="${PROJECT}"]`), 15_000);
  await page.locator("[data-action=idea]").fill(text);
  // The chip follows the words ("coordinate…") until clicked, so it is clicked only when it is not on already.
  const chip = page.locator("[data-action=coordinate]");
  if (opts.coordinate && (await chip.getAttribute("aria-pressed")) !== "true") await chip.click();
  if (opts.coordinate) await expect(chip).toHaveAttribute("aria-pressed", "true");
}

/** Every worktree under the operator's own ~/.cs/wt that belongs to this run's scratch repos. */
function strayWorktrees(): string[] {
  const root = join(homedir(), ".cs", "wt");
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => {
    const link = join(root, name, ".git");
    return existsSync(link) && readFileSync(link, "utf8").includes(slate.scratch.root);
  });
}

test("first run: onboarding to a space with a project", async ({}, info) => {
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await slate.step(info, "Onboarding asks once, before anything else");
  // The first screen depends on nothing but the app, so it is held to a picture; the recommended folder names the operator's home.
  await expect(page).toHaveScreenshot("onboarding.png", { mask: [page.getByText(/^Recommended:/)] });
  // Notifications and Local network are the operator's machine settings: a run declines them.
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  // The repos folder is picked through the dialog, which the run answers with its scratch folder.
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await slate.step(info, "Onboarding settled, repos folder picked");
  await page.locator("[data-action=continue]").click();
  // The first run names its space, leaves its repos for later and lands on it, its folder made inside the scratch repos folder.
  await firstSpace(page);
  // The hub shows a root under the home folder relative to it (`within`); text matching is by substring, so this fits both.
  const spaceDir = `${slate.scratch.spaces}/default-space`;
  const shown = spaceDir.startsWith(`${homedir()}/`) ? spaceDir.slice(homedir().length + 1) : spaceDir;
  await expect(page.getByText(shown).first()).toBeVisible();
  await expect(page.getByText("No folders yet", { exact: true })).toBeVisible();
  await slate.step(info, "Default space, no projects yet");
  // A project made through New project: a folder in the space, git-initialised and linked.
  await nameProject(page, PROJECT);
  await slate.step(info, "New project, named");
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible();
  const repo = join(slate.scratch.spaces, "default-space", PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
  // A worktree is cut from a commit, and a new project has none: a person's first commit, made outside the app.
  writeFileSync(join(repo, "README.md"), "# e2e-app\n\nA project the end-to-end suite's agents work in.\n");
  git(repo, "add", "README.md");
  git(repo, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit");
  await slate.step(info, "Project made, git-initialised and linked");
});

test("chat: a thread started from the idea box gets a real agent reply", async ({}, info) => {
  const { page } = slate;
  // Every thread in the run is on one quick model with full access, so no turn waits on an approval.
  await page.locator("[data-action=model]").click();
  await page.getByRole("option", { name: new RegExp(`^${MODEL}`) }).click();
  await page.locator("[data-menu-layer] [data-action=access-full]").click();
  await slate.step(info, `Model menu: ${MODEL}, full access`);
  await page.keyboard.press("Escape");
  await page.locator("[data-action=idea]").fill(PONG.ask);
  await slate.step(info, "The request, typed into the idea box");
  await page.locator("[data-action=idea]").press("Enter");

  // The thread opens on the request, gets a row and a name, and its agent answers.
  await shows(page.locator("[data-message=user]").filter({ hasText: "sum of 40 and 2" }), 30_000);
  await slate.step(info, "Thread opened on the request; the agent is working");
  await turnEnds(page, PONG.answer);
  await expect(page.locator("[data-action=model]").last()).toContainText(MODEL);
  await expect(page.locator("[data-part=turn-status]").last()).toContainText("Worked for");
  threads.chat = await openThreadId(page);
  const row = page.locator(`[data-thread="${threads.chat}"]`).first();
  await expect(row).toBeVisible();
  await expect(row).not.toHaveText("");
  await slate.step(info, `The agent answered ${PONG.answer}; the turn ended`);

  // The engine cut a worktree for the thread inside scratch, never in the operator's ~/.cs/wt.
  expect(readdirSync(slate.scratch.worktrees).length).toBeGreaterThan(0);
  expect(strayWorktrees()).toEqual([]);
});

test("follow-up turn: the agent edits a file in the thread's worktree", async ({}, info) => {
  const { page } = slate;
  await send(page, FILE.ask);
  await shows(page.locator("[data-message=user]").filter({ hasText: FILE.name }), 15_000);
  await slate.step(info, "A second message, sent from the composer");
  await turnEnds(page, "DONE");
  await expect(page.locator("[data-message=assistant]").filter({ hasText: PONG.answer })).toBeVisible();
  await slate.step(info, "Second turn done; the first is still above it");

  // The file is in the thread's worktree, and only there: the project's own checkout is untouched.
  const worktree = readdirSync(slate.scratch.worktrees)
    .map((name) => join(slate.scratch.worktrees, name))
    .find((dir) => existsSync(join(dir, FILE.name)));
  expect(worktree, "no worktree holds the agent's file").toBeTruthy();
  expect(readFileSync(join(worktree!, FILE.name), "utf8").trim()).toBe(FILE.content);
  expect(existsSync(join(slate.scratch.spaces, "default-space", PROJECT, FILE.name))).toBe(false);
  // The turn's change is shown under it.
  await shows(page.locator("[data-turn-changes]").last(), 30_000);
  await page.locator("[data-turn-changes]").last().scrollIntoViewIfNeeded();
  await slate.step(info, "The turn's change to e2e-note.txt, shown under the turn");
});

test("deck: every tab listed from the start, with badges, a tab menu and empty states", async ({}, info) => {
  const { page } = slate;
  // Not the deck's hidden copies of each tab, kept only to measure their widths.
  const tab = (surface: string) => page.locator(`[data-tab="${surface}"]:not([inert] *)`);
  const panel = (surface: string) => page.locator(`[role=tabpanel][data-surface="${surface}"]`);
  const LISTED = ["files", "terminal", "git", "browser", "checks", "prs"];

  // A thread's deck starts shut; opened, it is collapsed on its empty state, each row with its shortcut; Reset Tabs lists all six, in order, Explorer in front, none folded away.
  await expect(page.locator("[data-empty=deck]")).toHaveCount(0);
  await page.locator("[data-action=deck-show]").first().click();
  await shows(page.locator("[data-empty=deck]"), 15_000);
  await expect(page.locator("[role=tablist] [data-tab]:not([inert] *)")).toHaveCount(0);
  await expect(page.locator("[data-open=files] kbd")).toHaveText(/E/);
  await page.locator("[data-open=browser]").click();
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-reset]").click();
  await shows(tab("files"), 15_000);
  await expect(page.locator("[role=tablist] [data-tab]:not([inert] *)")).toHaveCount(LISTED.length);
  expect(await page.locator("[role=tablist] [data-tab]:not([inert] *)").evaluateAll((tabs) => tabs.map((t) => t.getAttribute("data-tab")))).toEqual(LISTED);
  await expect(tab("files")).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-action=deck-more]")).toHaveCount(0);
  // A Terminal behind starts no shell until it is shown.
  await expect(page.locator("[data-terminal]")).toHaveCount(0);
  // The turn before left e2e-note.txt uncommitted, which Source Control's tab counts without being opened.
  await expect(tab("git").locator("button").first()).toHaveAttribute("title", /1 changed file/, { timeout: 30_000 });
  await slate.step(info, "Every tab listed; Explorer in front; Source Control counts the change");

  await tab("git").click();
  await shows(panel("git").getByText(PROJECT).first(), 30_000);
  // The checks are not in it any more.
  await expect(panel("git").locator("[data-checks]")).toHaveCount(0);
  await tab("checks").click();
  // The project has no remote, so its repo says why it shows no checks.
  await shows(panel("checks").locator("[data-ci-note]").first(), 30_000);
  await slate.step(info, "Checks, its own panel");

  // The tab's menu closes it; the add menu brings it back.
  await tab("checks").click({ button: "right" });
  await shows(page.locator("[data-panel=deck-tab-menu]"), 5_000);
  await slate.step(info, "A tab's menu: close, close others, split, reopen");
  await page.locator("[data-action=deck-tab-close]").click();
  await expect(tab("checks")).toHaveCount(0);
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-reopen]").click();
  await shows(tab("checks"), 5_000);
  await expect(tab("checks")).toHaveAttribute("aria-selected", "true");

  // Shown, the Terminal starts a shell; its last shell closed, the tab stays, empty, and starts the next.
  await tab("terminal").click();
  await shows(page.locator("[data-terminal]").first(), 30_000);
  await expect(tab("terminal").locator("button").first()).toHaveAttribute("title", /1 terminal running/, { timeout: 15_000 });
  // Its close shows on hover, over the name's end, as a deck tab's does.
  await page.getByRole("button", { name: /^Terminal \d+$/ }).first().hover();
  await page.locator("[data-action=deck-terminal-close]").first().click();
  await shows(panel("terminal").locator("[data-empty=terminal]"), 15_000);
  await expect(tab("terminal")).toBeVisible();
  await slate.step(info, "The Terminal's empty state, its tab still listed");
  await page.locator("[data-action=deck-terminal-start]").click();
  await shows(page.locator("[data-terminal]").first(), 30_000);

  // Every tab closed, the deck stays open on a plain list of the tabs it can open.
  await tab("files").click({ button: "right" });
  await page.locator("[data-action=deck-tab-close-others]").click();
  await expect(page.locator("[role=tablist] [data-tab]:not([inert] *)")).toHaveCount(1);
  await tab("files").click({ button: "middle" });
  const empty = page.locator("[data-empty=deck]");
  await shows(empty, 5_000);
  await expect(page.locator("[data-action=deck-show]")).toHaveCount(0);
  // The six a thread starts with, then what else it offers now: Turn diffs, after the turns before.
  const opens = await empty.locator("[data-open]").evaluateAll((els) => els.map((e) => e.getAttribute("data-open")));
  expect(opens.slice(0, LISTED.length)).toEqual(LISTED);
  expect(opens).toContain("turns");
  // It fills the panel's height, its list held in the middle rather than bunched at the top.
  const box = (await empty.boundingBox())!;
  const list = (await empty.locator("[role=list]").boundingBox())!;
  expect(box.height).toBeGreaterThan(400);
  expect(list.y - box.y).toBeGreaterThan(120);
  await slate.step(info, "Every tab closed: the deck stays, with what it can open");
  await empty.locator("[data-open=git]").click();
  await shows(tab("git"), 5_000);
  await expect(empty).toHaveCount(0);
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-reset]").click();
  await expect(page.locator("[role=tablist] [data-tab]:not([inert] *)")).toHaveCount(LISTED.length);

  // Back to Explorer for the scenarios after.
  await tab("files").click();
  await expect(tab("files")).toHaveAttribute("aria-selected", "true");
});

test("thread list: rename, pin, archive and bring back", async ({}, info) => {
  const { page } = slate;
  const id = threads.chat!;
  const row = page.locator(`[data-thread="${id}"]`).first();

  await row.dblclick();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("E2E chat thread");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("E2E chat thread");
  await slate.step(info, "Renamed in place");

  await row.click({ button: "right" });
  await slate.step(info, "The thread's menu");
  await page.locator("[data-action=pin-thread]").click();
  // The row wears its pin.
  await expect(row.locator("[data-row-pinned]")).toBeVisible();
  await slate.step(info, "Pinned to the top of the thread list");

  await row.click({ button: "right" });
  await page.locator("[data-action=archive-thread]").click();
  await expect(page.locator(`[data-thread="${id}"]`)).toHaveCount(0);
  // The Archive is a fold of its own at the list's foot.
  await page.locator("[data-action=archive]").click();
  await expect(page.locator(`[data-thread="${id}"]`).first()).toBeVisible();
  await slate.step(info, "Archived, and found in the opened Archive");

  await page.locator(`[data-thread="${id}"]`).first().click({ button: "right" });
  await page.locator("[data-action=archive-thread]").click();
  // With nothing left archived, the Archive closes (its bar stays) and the thread stands in the list again.
  await expect(page.locator("[data-archive][data-open]")).toHaveCount(0);
  await expect(page.locator(`[data-thread="${id}"]`).first()).toBeVisible();
  await slate.step(info, "Unarchived, back in the list");

  // What the list shows is what the engine wrote down.
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === id)?.title).toBe("E2E chat thread");
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === id)?.archivedAt ?? null).toBeNull();
  await expect(page.locator("aside, nav").filter({ has: page.locator(`[data-thread="${id}"]`) }).first()).toHaveScreenshot("thread-list-renamed-pinned.png", {
    mask: [page.locator("time"), page.getByText(/^<?\d+[smhd]$/)],
  });
});

test("sub-agent: one agent runs one sub-agent and relays its answer", async ({}, info) => {
  const { page } = slate;
  await startFromIdeaBox(page, SUB_AGENT.ask);
  await page.locator("[data-action=idea]").press("Enter");
  await shows(page.locator("[data-message=user]").filter({ hasText: "Task tool" }), 30_000);
  threads.subAgent = await openThreadId(page);

  const card = page.locator("[data-item=sub-agent]");
  await shows(card.first());
  await slate.step(info, "The sub-agent's card, while it runs");
  await turnEnds(page, SUB_AGENT.answer);
  // Exactly one sub-agent, and it reads finished as soon as its answer is in, not a minute later.
  await expect(card).toHaveCount(1);
  await expect(card.locator("[data-state]").first()).toHaveAttribute("data-state", "done", { timeout: 10_000 });
  await slate.step(info, `Sub-agent done; the agent relayed ${SUB_AGENT.answer}`);
  // Its card opens on what it was asked and what it answered.
  // Opened again if it shut: the card can be drawn anew just after its turn ends, which closes it.
  const output = card.first().locator("[data-part=sub-agent-output]");
  await expect(async () => {
    if ((await output.count()) === 0) await card.first().locator("[data-action=sub-agent-toggle]").first().click();
    await expect(output).toContainText("10 and 7", { timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await slate.step(info, "The sub-agent's card, opened on its brief and answer");
});

test("sub-thread: a coordinator runs one sub-thread that reports back", async ({}, info) => {
  const { page } = slate;
  await startFromIdeaBox(page, SUB_THREAD.ask, { coordinate: true });
  await slate.step(info, "Coordinate on, with the brief for one sub-thread");
  await page.locator("[data-action=idea]").press("Enter");
  await shows(page.locator("[data-message=user]").filter({ hasText: "exactly one sub-thread" }), 30_000);
  threads.coordinator = await openThreadId(page);

  // The sub-thread nests under the coordinator in the sidebar list.
  const chip = page.locator("[data-sub-thread][data-thread]");
  // A coordinator may lay out its plan and wait for a go-ahead before it starts anything: it gets one, as from a person.
  if ((await startedOrAsked(page, chip)) === "asked") {
    await slate.step(info, "The coordinator asked for a go-ahead first");
    await send(page, "Go ahead.");
  }
  await shows(chip.first());
  await slate.step(info, "The sub-thread started, in the thread list");
  const subId = (await chip.first().getAttribute("data-thread"))!;
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === subId)?.parentId).toBe(threads.coordinator);

  // It reports, and the report starts the coordinator's next turn, which answers with the sub-thread's line.
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === subId)?.reportedAt, { timeout: TURN_MS * 2 }).toBeTruthy();
  // Its first turn ended on starting the sub-thread, so the quiet before the report's turn is no failure here.
  await shows(page.locator("[data-message=assistant]").filter({ hasText: SUB_THREAD.answer }).last());
  await expect(chip).toHaveCount(1);
  expect(slate.threadsOnDisk().filter((t) => t.parentId === threads.coordinator)).toHaveLength(1);
  await slate.step(info, `Sub-thread reported; the coordinator answered ${SUB_THREAD.answer}`);

  // The sub-thread's commit is on its own branch, in its own worktree.
  const committed = readdirSync(slate.scratch.worktrees)
    .map((name) => join(slate.scratch.worktrees, name))
    .find((dir) => existsSync(join(dir, "sub-thread.txt")));
  expect(committed, "no worktree holds the sub-thread's file").toBeTruthy();
  expect(git(committed!, "log", "-1", "--format=%s").trim()).toBe("chore: sub-thread note");

  await chip.first().click();
  await shows(page.locator("[data-message=assistant]").first(), 15_000);
  await slate.step(info, "The sub-thread opened: its own chat and report");
});

test("persistence: threads and chats survive the app and the engine restarting", async ({}, info) => {
  await slate.quit(info);
  slate.stopEngine();
  await slate.launch();
  const { page } = slate;
  // The app starts a new engine on the same data root, which reads everything back from disk.
  const row = page.locator(`[data-thread="${threads.chat}"]`).first();
  await shows(row, 60_000);
  await expect(row).toContainText("E2E chat thread");
  for (const id of [threads.subAgent, threads.coordinator]) await expect(page.locator(`[data-thread="${id}"]`).first()).toBeVisible();
  await slate.step(info, "After a restart of both: every thread is back");
  await row.click();
  await expect(page.locator("[data-message=assistant]").filter({ hasText: PONG.answer })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-message=assistant]").filter({ hasText: "DONE" })).toBeVisible();
  await slate.step(info, "The chat thread's transcript, read back from disk");
  // Nothing the run made escaped its scratch folder.
  expect(strayWorktrees()).toEqual([]);
});
