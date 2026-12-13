// The app without an agent or a host, end to end: the real app and engine,
// with stand-in `claude`, `gh` and `glab` scripts first on PATH. The stand-in
// agent never starts, so a thread is made, cut and kept without a turn; the
// stand-in hosts answer from files, so the deck's Pull requests is driven
// through a failing request, its log, a signed-out host and the Projects hub
// without a network. Then the thread list and a restart.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import { chromium, expect, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, out, shows, Slate, writeStoryboard } from "../harness.ts";

const PROJECT = "shop";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

let slate: Slate;
let fakes = "";
let gatewayFile = "";
const results: Record<string, string> = {};
let threadId = "";

/** Answers `<name> <first> <second> ...` from `<name>-<first>-<second>.out`, `.err` and `.code` beside it. */
const HOST = `#!/bin/sh
here="$(cd "$(dirname "$0")" && pwd)"
key="$here/$(basename "$0")-$1-$2"
[ -f "$key.out" ] && cat "$key.out"
[ -f "$key.err" ] && cat "$key.err" >&2
[ -f "$key.code" ] && exit "$(cat "$key.code")"
exit 0
`;
/** An agent CLI that is installed and will not start. */
const AGENT = `#!/bin/sh
case "$1" in --version|-v) echo "0.0.0 (stand-in)"; exit 0;; esac
echo "stand-in agent: not starting" >&2
exit 1
`;

/**
 * The shell the engine asks for the operator's PATH (`$SHELL -ilc`, `-lc`):
 * one that reads no profile, so the PATH it prints is the launch's, stand-ins
 * first. A real login shell puts the operator's own folders, and their real
 * agent CLI, ahead of them.
 */
const SHELL = `#!/bin/sh
case "$1" in -*c) shift; exec /bin/sh -c "$@";; esac
exec /bin/sh
`;

/** What the stand-in host CLI answers `<cli> <first> <second>` with from now on. */
function answers(key: string, out: string, err = "", code = 0): void {
  writeFileSync(join(fakes, `${key}.out`), out);
  writeFileSync(join(fakes, `${key}.err`), err);
  writeFileSync(join(fakes, `${key}.code`), String(code));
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
      reviewDecision: "CHANGES_REQUESTED",
      statusCheckRollup: [
        { __typename: "CheckRun", name: "test", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://github.com/acme/shop/actions/runs/1/job/22" },
        { __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://github.com/acme/shop/actions/runs/1/job/21" },
      ],
    },
  ]);
const LOG = "test\tRun tests\t2026-12-06T17:09:08.7269258Z FAIL-SHELL: limiter keyed on ip, expected account\ntest\tRun tests\t2026-12-06T17:09:08.7288287Z ##[error]Process completed with exit code 1.\n";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  fakes = join(slate.scratch.root, "fakes");
  mkdirSync(fakes);
  for (const [name, body] of [["claude", AGENT], ["gh", HOST], ["glab", HOST], ["plain-shell", SHELL]] as const) {
    writeFileSync(join(fakes, name), body);
    chmodSync(join(fakes, name), 0o755);
  }
  gatewayFile = join(slate.scratch.root, "gateway-url");
  // Open in Browser hands the run its address instead of opening the operator's browser.
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1", CS_DESKTOP_GATEWAY_FILE: gatewayFile, SHELL: join(fakes, "plain-shell"), PATH: `${fakes}${delimiter}${process.env.PATH ?? ""}` });
});

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
  if (info.status !== info.expectedStatus) await slate.step(info, "failed here").catch(() => undefined);
});

test.afterAll(async ({}, info) => {
  await slate.quit(info).catch(() => undefined);
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

type Worktree = { path: string; branch: string };
const newest = () => {
  const top = slate.threadsOnDisk().filter((t) => !t.parentId);
  return top[top.length - 1] as { id: string; worktrees?: Worktree[] } | undefined;
};
const tab = (page: Page, surface: string) => page.locator(`[data-tab="${surface}"]:not([inert] *)`);
const panel = (page: Page) => page.locator('[role=tabpanel][data-surface="prs"]');
const refresh = (page: Page) => panel(page).locator("[data-action=prs-refresh]").first().click();

test("first run: onboarding to a space with a project", async ({}, info) => {
  const { page } = slate;
  // Only macOS has permissions to ask about; elsewhere the first run opens on naming the space.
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
  // The app's first screen where nothing was asked, so it has the start's time to show.
  await expect(page.getByText(shown).first()).toBeVisible({ timeout: 30_000 });
  // The space opens on its board with the caret in the idea box.
  await expect(page.locator("textarea[data-action=idea]")).toBeFocused();
  // Bundled Issues plugin is installed and enabled by default on a fresh profile.
  const issuesRow = page.locator("[data-action=page-issues-issues]");
  await expect(issuesRow).toBeVisible({ timeout: 15_000 });
  await expect(issuesRow).toContainText("Issues");
  await expect(page.getByText("No folders yet", { exact: true })).toBeVisible();
  await nameProject(page, PROJECT);
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible();
  const repo = join(spaceDir, PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
  writeFileSync(join(repo, "README.md"), "# shop\n");
  git(repo, "add", "README.md");
  git(repo, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit");
  // A GitHub address nothing fetches from: the stand-in gh answers for it.
  git(repo, "remote", "add", "origin", "git@github.com:acme/shop.git");
  await slate.step(info, "Project made");
});

/** A new thread in the project from the space's hub, its first message [idea]; resolves once its worktree is cut. */
async function makeThread(page: Page, idea: string): Promise<string> {
  const before = newest()?.id;
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  const row = page.locator(`[data-project-row="${PROJECT}"]`);
  if (!(await row.isVisible({ timeout: 5_000 }).catch(() => false))) {
    await page.keyboard.press("Escape");
    await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  }
  await shows(row, 15_000);
  const button = row.locator("[data-action=new-thread]");
  await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
  await shows(page.locator("[data-action=idea]"), 15_000);
  await shows(page.locator(`[data-tag="${PROJECT}"]`), 15_000);
  await page.locator("[data-action=idea]").fill(idea);
  await page.locator("[data-action=idea]").press("Enter");

  // The thread is made and its worktree cut whether or not the agent starts.
  await expect.poll(() => (newest()?.id !== before ? newest()?.worktrees?.length ?? 0 : 0), { timeout: 30_000 }).toBeGreaterThan(0);
  return newest()!.id;
}

test("a thread is made, with its worktree and its message, when its agent cannot start", async ({}, info) => {
  const { page } = slate;
  threadId = await makeThread(page, "Key the rate limiter on the account");
  await shows(page.locator(`[data-thread="${threadId}"]`).first(), 15_000);
  // What was typed is still there, and the worktree is on the thread's working branch.
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 60_000);
  const worktree = newest()!.worktrees![0]!;
  expect(git(worktree.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(worktree.branch);
  expect(worktree.path.startsWith(slate.scratch.worktrees)).toBe(true);
  // The stand-in is what ran: a real agent would have answered. Checked after
  // the engine has had time to start one.
  await page.waitForTimeout(5_000);
  await expect(page.locator("[data-message=assistant]")).toHaveCount(0);
  await slate.step(info, "Thread made and its worktree cut; the agent did not start");
});

test("thread deck: a failing request, its checks and the failed job's log", async ({}, info) => {
  const { page } = slate;
  const { path, branch } = newest()!.worktrees![0]!;
  await page.locator("[data-action=deck-show]").first().click();
  await page.locator("[data-open=prs]").click();
  await shows(tab(page, "prs"), 15_000);
  // Origin has never had the branch: said without asking the host.
  await shows(panel(page).locator('[data-prs-note="unpushed"]'), 30_000);
  await slate.step(info, "Thread tab: branch not pushed yet");

  // As a push leaves it: origin's copy of the branch, and the host's request for it.
  git(path, "update-ref", `refs/remotes/origin/${branch}`, "HEAD");
  answers("gh-pr-list", REQUESTS(branch));
  answers("gh-run-view", LOG);
  await refresh(page);
  const card = panel(page).locator('[data-pr="7"]');
  await shows(card, 30_000);
  await expect(card).toHaveAttribute("data-pr-state", "open");
  // The head's meter names the counts and draws the failing one.
  const meter = panel(page).locator('[data-ci-head="prs"] [role=img]');
  await expect(meter).toHaveAttribute("aria-label", /\b1 open\b.*\b1 failing\b/);
  await expect(meter.locator('[data-tone="failed"][data-count="1"]')).toBeVisible();
  await expect(card.locator('[data-review="changesRequested"]')).toBeVisible();
  await expect(card.locator('[data-pr-check="test"][data-counted-failure]')).toBeVisible();
  await expect(card.locator('[data-pr-check="lint"][data-counted-failure]')).toHaveCount(0);
  // Only a thread can be sent its failures.
  await expect(card.locator("[data-action=send-pr-failures]")).toBeVisible();

  await card.locator('[data-pr-check="test"] [data-action="pr-job-log"]').click();
  const log = panel(page).locator('[data-pr-log="read"]');
  await shows(log, 30_000);
  // The job and step once, the time and the repeats gone, the failure in view.
  await expect(log).toHaveText(/^# test \/ Run tests\s+FAIL-SHELL: limiter keyed on ip, expected account/);
  await slate.step(info, "Thread tab: failing request and its log");
});

test("thread deck: a signed-out host and a host that fails are said, never shown as no requests", async ({}, info) => {
  const { page } = slate;
  answers("gh-pr-list", "", "To get started with GitHub CLI, please run:  gh auth login\n", 4);
  await refresh(page);
  // A signed-out CLI is said with how to sign in (CliSetup), not as a bare note:
  // which CLI, its sign-in command, and Check again.
  const setup = panel(page).locator('[data-cli-setup="signedOut"]');
  await shows(setup, 30_000);
  await expect(setup).toContainText("gh auth login");
  await expect(setup.locator("[data-action=ci-recheck]")).toBeVisible();
  await expect(panel(page).locator("[data-pr]")).toHaveCount(0);
  await slate.step(info, "Thread tab: signed out");

  answers("gh-pr-list", "", "HTTP 502: Bad Gateway\n", 1);
  await refresh(page);
  const failed = panel(page).locator('[data-prs-note="failed"]');
  await shows(failed, 30_000);
  await expect(failed).toContainText("HTTP 502: Bad Gateway");
  await slate.step(info, "Thread tab: the host failed");
});

test("hub deck: a project's open requests, with nothing to send", async ({}, info) => {
  const { page } = slate;
  answers("gh-pr-list", REQUESTS("feature/elsewhere"));
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  await page.locator(`[data-project-row="${PROJECT}"] [data-project="${PROJECT}"]`).click();
  await shows(tab(page, "git"), 15_000);
  await page.locator("[data-action=deck-add]").first().click();
  // The hub's deck offers what reads a project, not a thread's Terminal or Browser.
  await expect(page.locator("[data-action=deck-add-terminal]")).toHaveCount(0);
  // Checks reads the project's own checkout, with nobody to send a failure to.
  await page.locator("[data-action=deck-add-checks]").click();
  const checks = page.locator('[role=tabpanel][data-surface="checks"]');
  await shows(checks.locator(`[data-ci-repo="${PROJECT}"]`), 30_000);
  await expect(checks.locator("[data-action=send-ci-failure]")).toHaveCount(0);
  await slate.step(info, "Hub deck: the project's checks");
  await page.locator("[data-action=deck-add]").first().click();
  await page.locator("[data-action=deck-add-prs]").click();
  const card = panel(page).locator('[data-pr="7"]');
  await shows(card, 30_000);
  await expect(panel(page).locator(`[data-prs-repo="${PROJECT}"]`)).toBeVisible();
  await expect(card.locator("[data-action=send-pr-failures]")).toHaveCount(0);
  await expect(card.locator("[data-action=send-pr-failure]")).toHaveCount(0);
  await slate.step(info, "Hub deck: the project's open request");
});

test("thread list: rename, pin, archive and bring back, as the engine wrote them down", async ({}, info) => {
  const { page } = slate;
  const row = page.locator(`[data-thread="${threadId}"]`).first();
  await row.dblclick();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Renamed by the run");
  await page.keyboard.press("Enter");
  await expect(row).toContainText("Renamed by the run");
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === threadId)?.title).toBe("Renamed by the run");

  // A refreshed list can rebuild the row and close its menu mid-click, so open and click are retried together.
  const choose = (action: string, target = row) =>
    expect(async () => {
      await target.click({ button: "right", timeout: 5_000 });
      await page.locator(`[data-action=${action}]`).click({ timeout: 5_000 });
    }).toPass({ timeout: 30_000 });

  await choose("pin-thread");
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === threadId)?.pinned).toBe(true);

  await choose("archive-thread");
  await expect(page.locator(`[data-thread="${threadId}"]`)).toHaveCount(0);
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === threadId)?.archivedAt ?? null).not.toBeNull();
  // The Archive is a fold of its own at the list's foot.
  await page.locator("[data-action=archive]").click();
  await choose("archive-thread", page.locator(`[data-thread="${threadId}"]`).first());
  await expect(page.locator("[data-archive][data-open]")).toHaveCount(0);
  await expect.poll(() => slate.threadsOnDisk().find((t) => t.id === threadId)?.archivedAt ?? null).toBeNull();
  await slate.step(info, "Renamed, pinned, archived and back");
});

test("overlap radar: two threads changing the same file are marked, and the mark clears once one lands", async ({}, info) => {
  const { page } = slate;
  const other = await makeThread(page, "Document the rate limiter");
  const first = slate.threadsOnDisk().find((t) => t.id === threadId) as { worktrees?: Worktree[] } | undefined;
  const second = slate.threadsOnDisk().find((t) => t.id === other) as { worktrees?: Worktree[] } | undefined;
  const commit = (path: string, text: string, message: string) => {
    writeFileSync(join(path, "README.md"), text);
    git(path, "add", "README.md");
    git(path, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", message);
  };
  // Both change README's one line, differently: merging the two would conflict.
  commit(first!.worktrees![0]!.path, "# shop\n\nRate limited by account.\n", "docs: limiter by account");
  commit(second!.worktrees![0]!.path, "# shop\n\nRate limited per IP for now.\n", "docs: limiter per ip");

  const marker = (id: string) => page.locator(`[data-thread="${id}"] [data-row-overlap]`).first();
  await expect(marker(threadId)).toHaveAttribute("data-row-overlap", "conflict", { timeout: 60_000 });
  await expect(marker(other)).toHaveAttribute("data-row-overlap", "conflict", { timeout: 30_000 });
  // The hover card names the other thread and the file.
  await page.locator(`[data-thread="${threadId}"]`).first().hover();
  const card = page.locator(`[data-thread-card="${threadId}"] [data-card-overlap="conflict"]`);
  await shows(card, 15_000);
  await expect(card).toContainText("README.md");
  await slate.step(info, "Two threads would conflict in README.md");

  // The first lands on main (as a land merges it): the other no longer meets it.
  await page.mouse.move(0, 0);
  const repo = join(slate.scratch.spaces, "default-space", PROJECT);
  git(repo, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "merge", "--no-ff", "--no-edit", first!.worktrees![0]!.branch);
  await expect(page.locator(`[data-thread="${other}"] [data-row-overlap]`)).toHaveCount(0, { timeout: 60_000 });
  await expect(page.locator(`[data-thread="${threadId}"] [data-row-overlap]`)).toHaveCount(0, { timeout: 30_000 });
  await slate.step(info, "One landed: the overlap mark cleared");
});

test("browser tabs: two tabs on the gateway stay in step with the app, and take no window's role", async ({}, info) => {
  const { page } = slate;
  const opened = await page.evaluate(() => (window as unknown as { commandslate: { openInBrowser(): Promise<boolean> } }).commandslate.openInBrowser());
  expect(opened).toBe(true);
  const address = readFileSync(gatewayFile, "utf8");
  expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[0-9a-f]{64}$/);

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const [one, two] = [await context.newPage(), await context.newPage()];
    const problems: string[] = [];
    for (const tab of [one, two]) tab.on("pageerror", (error) => void problems.push(error.message));
    await one.goto(address);
    await two.goto(address);
    for (const tab of [one, two]) {
      // The key leaves the address bar, and the page knows it is a tab.
      await expect.poll(() => tab.evaluate(() => location.href)).not.toContain("#");
      await expect(tab.locator("html[data-browser-tab]")).toHaveCount(1);
      await shows(tab.locator(`[data-thread="${threadId}"]`).first(), 60_000);
    }

    // A rename in one tab reaches the app and the other tab.
    const row = (p: Page) => p.locator(`[data-thread="${threadId}"]`).first();
    const rename = async (p: Page, to: string) => {
      await row(p).dblclick();
      await p.keyboard.press("ControlOrMeta+A");
      await p.keyboard.type(to);
      await p.keyboard.press("Enter");
    };
    await rename(one, "Renamed in a tab");
    for (const p of [page, one, two]) await expect(row(p)).toContainText("Renamed in a tab", { timeout: 30_000 });
    await rename(two, "Renamed by the run");
    for (const p of [page, one, two]) await expect(row(p)).toContainText("Renamed by the run", { timeout: 30_000 });

    // A tab cannot pop a thread out into a window it does not have.
    await row(one).click({ button: "right" });
    await shows(one.locator("[data-action=archive-thread]"), 10_000);
    await expect(one.locator("[data-action=pop-out]")).toHaveCount(0);
    await one.keyboard.press("Escape");

    // A terminal opened in a tab runs on the engine.
    await row(one).click();
    await one.keyboard.press("ControlOrMeta+K");
    // A tab has no menu bar, so the page answers the palette's chord itself.
    await shows(one.locator("[data-palette] input"), 10_000);
    await one.keyboard.type("New terminal");
    await one.keyboard.press("Enter");
    const terminal = one.locator(".xterm").last();
    await shows(terminal, 30_000);
    await terminal.click();
    await one.keyboard.type("echo cs-tab-$((40+2))\n");
    // WebGL renders onto a canvas (no .xterm-rows DOM), so read the active xterm buffer with DOM fallback.
    await expect
      .poll(
        () =>
          one.evaluate(() => {
            const hosts = document.querySelectorAll(".xterm");
            const host = hosts[hosts.length - 1]?.parentElement as
              | (HTMLElement & { __xterm?: { buffer: { active: { length: number; getLine(i: number): { translateToString(trim?: boolean): string } | undefined } } } })
              | null
              | undefined;
            const term = host?.__xterm;
            if (!term) return host?.querySelector(".xterm-rows")?.textContent ?? "";
            const buf = term.buffer.active;
            const lines: string[] = [];
            for (let i = 0; i < buf.length; i++) {
              const line = buf.getLine(i);
              if (line) lines.push(line.translateToString(true));
            }
            return lines.join("\n");
          }),
        { timeout: 30_000 },
      )
      .toContain("cs-tab-42");
    await one.screenshot({ path: join(out, "steps", "browser-tab.png") });

    expect(problems).toEqual([]);
  } finally {
    await browser.close();
  }
  await slate.step(info, "Two browser tabs in step with the app");
});

test("restart: the thread, its name and its message survive the app and the engine", async ({}, info) => {
  await slate.quit(info);
  slate.stopEngine();
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1", SHELL: join(fakes, "plain-shell"), PATH: `${fakes}${delimiter}${process.env.PATH ?? ""}` });
  const { page } = slate;
  const row = page.locator(`[data-thread="${threadId}"]`).first();
  await shows(row, 60_000);
  await expect(row).toContainText("Renamed by the run");
  await row.click();
  await shows(page.locator("[data-message=user]").filter({ hasText: "Key the rate limiter on the account" }), 30_000);
  await slate.step(info, "After a restart");
});
