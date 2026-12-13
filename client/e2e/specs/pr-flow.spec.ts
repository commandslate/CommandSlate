// A thread's outward steps, live: the real app, engine and agent (PR_FLOW_PROVIDER, default Claude) on
// two real repos (PR_FLOW_HOST: github scratch repos with a quick check by
// default, or gitlab), every push and merge behind the operator's card.
// One thread across both repos makes a small change and commits; it must not
// push on its own. Then the operator asks, in the chat, as a person would:
// push (a card, approved), open the requests (a card, approved), merge
// (the agent proposes an order and waits; the operator agrees; one card
// shows the ordered plan, approved; the outcome comes back to the chat).
//
// It pushes and merges for real, so it runs only when asked:
//   CS_E2E_PR_FLOW=1 CS_E2E_TIMEOUT_MIN=40 npx playwright test -c e2e/playwright.config.ts pr-flow
// against a base branch made for it (PR_FLOW_BASE, default pr-flow-test/base)
// on each repo, never main. It deletes nothing: the branches it leaves are
// listed at the end.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, shows, Slate, writeStoryboard } from "../harness.ts";

const BASE = process.env.PR_FLOW_BASE ?? "pr-flow-test/base";
/** The harness the thread runs on: claude, codex, grok or antigravity. */
const PROVIDER = process.env.PR_FLOW_PROVIDER ?? "claude";
/** Its model as the menu names it; left out, the first it lists (Sonnet for Claude). */
const MODEL = process.env.PR_FLOW_MODEL ?? (PROVIDER === "claude" ? "sonnet" : "");
/**
 * Where the repos live: github (default), two private scratch repos whose one
 * check takes seconds, or gitlab, the real CommandSlate repos, whose CI takes
 * the better part of an hour.
 */
const HOST = process.env.PR_FLOW_HOST === "gitlab" ? "gitlab" : "github";
const REPOS =
  HOST === "github"
    ? [
        { name: "cs-pr-flow-a", url: "git@github.com:krnblds/cs-pr-flow-a.git", project: "krnblds/cs-pr-flow-a" },
        { name: "cs-pr-flow-b", url: "git@github.com:krnblds/cs-pr-flow-b.git", project: "krnblds/cs-pr-flow-b" },
      ]
    : [
        { name: "commandslate", url: "git@gitlab.com:commandslate/commandslate.git", project: "commandslate/commandslate" },
        { name: "website", url: "git@gitlab.com:commandslate/command-slate-website.git", project: "commandslate/command-slate-website" },
      ];
const [FIRST, SECOND] = [REPOS[0]!.name, REPOS[1]!.name];
const REQUESTS = HOST === "github" ? "pull requests" : "merge requests";
/** One agent turn on a real model across two repos: generous. */
const TURN = 8 * 60_000;
/** How long the repos' CI may take on a request before the merge is agreed. */
const CI = Number(process.env.PR_FLOW_CI_MIN ?? 40) * 60_000;
/** This run's branch suffix: a branch left by an earlier run is never pushed over. */
const RUN = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const glab = (...args: string[]) => execFileSync("glab", args, { encoding: "utf8" }).trim();
const gh = (...args: string[]) => execFileSync("gh", args, { encoding: "utf8" }).trim();

let slate: Slate;
let spaceDir = "";
let threadId = "";
const results: Record<string, string> = {};
/** Every card the run met, in order: kind-ish title and whether it was approved. */
const cards: string[] = [];

test.describe.configure({ mode: "serial" });
test.skip(process.env.CS_E2E_PR_FLOW !== "1", "Pushes and merges on real remotes: set CS_E2E_PR_FLOW=1 to run it.");

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  await slate.launch();
});

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
  if (info.status !== info.expectedStatus) await slate.step(info, "failed here").catch(() => undefined);
});

test.afterAll(async ({}, info) => {
  console.log(`cards met:\n${cards.join("\n") || "(none)"}`);
  const branch = threadBranches()[0]?.branch;
  if (branch) console.log(`left on the remotes: ${BASE} and ${branch} in ${REPOS.map((r) => r.project).join(", ")}`);
  await slate.quit(info).catch(() => undefined);
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

type Worktree = { path: string; branch: string; folder?: string };

function threadBranches(): Worktree[] {
  const record = slate?.threadsOnDisk().find((t) => t.id === threadId);
  return ((record?.worktrees as Worktree[] | undefined) ?? []).filter((w) => w.branch);
}

const remoteHas = (url: string, branch: string) => {
  try {
    return execFileSync("git", ["ls-remote", "--exit-code", url, `refs/heads/${branch}`], { encoding: "utf8" }).trim() !== "";
  } catch {
    return false;
  }
};

/** A PR/MR from the run's branch, in either host's words made one. */
type Request = { number: number; state: "open" | "merged" | "closed"; into: string; url: string };

function requestsOf(project: string, branch: string): Request[] {
  if (HOST === "github") {
    const prs = JSON.parse(gh("pr", "list", "-R", project, "--head", branch, "--state", "all", "--json", "number,state,baseRefName,url") || "[]") as Array<{
      number: number;
      state: string;
      baseRefName: string;
      url: string;
    }>;
    return prs.map((p) => ({ number: p.number, state: p.state.toLowerCase() as Request["state"], into: p.baseRefName, url: p.url }));
  }
  const mrs = JSON.parse(glab("mr", "list", "-R", project, "--source-branch", branch, "--all", "-F", "json") || "[]") as Array<{
    iid: number;
    state: string;
    target_branch: string;
    web_url: string;
  }>;
  return mrs.map((m) => ({ number: m.iid, state: m.state === "opened" ? "open" : (m.state as Request["state"]), into: m.target_branch, url: m.web_url }));
}

/** A request's checks as one word: success once every one passed, else what holds it. */
function checksOf(project: string, number: number): string {
  if (HOST === "github") {
    const view = JSON.parse(gh("pr", "view", String(number), "-R", project, "--json", "statusCheckRollup")) as {
      statusCheckRollup: Array<{ status?: string; conclusion?: string }>;
    };
    const checks = view.statusCheckRollup;
    if (checks.length === 0) return "none";
    if (checks.some((c) => c.status !== "COMPLETED")) return "running";
    return checks.every((c) => c.conclusion === "SUCCESS" || c.conclusion === "SKIPPED") ? "success" : "failed";
  }
  const view = JSON.parse(glab("mr", "view", String(number), "-R", project, "-F", "json")) as { head_pipeline?: { status?: string } };
  return view.head_pipeline?.status ?? "none";
}

/** The card on screen, if any: its title. */
async function cardTitle(page: Page): Promise<string | null> {
  const body = page.locator("[data-operator-confirm]");
  if ((await body.count()) === 0) return null;
  const dialog = page.locator("[role=dialog]").filter({ has: body }).first();
  return (await dialog.innerText()).split("\n")[0] ?? "";
}

/** Sends [text] from the open thread's composer, as a person types and presses send. */
async function send(page: Page, text: string): Promise<void> {
  await page.locator("[data-action=compose]").click();
  await page.keyboard.type(text);
  await page.locator("[data-action=send]").click();
  await shows(page.locator("[data-message=user]").filter({ hasText: text.slice(0, 40) }).last(), 30_000);
}

/**
 * Waits for the open thread's turn to end: nothing working and an answer last,
 * quiet for a while. A card that shows up meanwhile is approved when it
 * matches [expect], refused and failed otherwise: nothing goes out unasked.
 */
async function untilQuiet(page: Page, info: Parameters<Slate["step"]>[0], expectCard: RegExp | null): Promise<string[]> {
  const working = page.locator("[data-part=turn-status][data-working]");
  const met: string[] = [];
  let quietSince = 0;
  await expect
    .poll(
      async () => {
        const title = await cardTitle(page);
        if (title !== null) {
          const wanted = !!expectCard && expectCard.test(title);
          cards.push(`${wanted ? "approved" : "REFUSED (unexpected)"}: ${title}`);
          await slate.step(info, `Card: ${title}`);
          await page.locator(`[data-action=${wanted ? "confirm-yes" : "confirm-no"}]`).click();
          met.push(title);
          if (!wanted) return `unexpected card: ${title}`;
          quietSince = 0;
          return "working";
        }
        const answeredLast = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].at(-1)?.getAttribute("data-message") === "assistant");
        const quiet = (await working.count()) === 0 && answeredLast;
        quietSince = quiet ? quietSince || Date.now() : 0;
        return quiet && Date.now() - quietSince > 10_000 ? "quiet" : "working";
      },
      { timeout: TURN, intervals: [1_000] },
    )
    .toBe("quiet");
  return met;
}

const lastAnswer = (page: Page) => page.locator("[data-message=assistant]").last().innerText();

/** The turn's last reply offers [action], not [not], and it opens the deck on [tab]. */
async function opensTab(page: Page, action: string, tab: string, not: string): Promise<void> {
  const reply = page.locator("[data-message=assistant]").last();
  const button = reply.locator(`[data-action=${action}]`);
  await expect(button, `${action} on the last reply`).toBeVisible({ timeout: 60_000 });
  await expect(reply.locator(`[data-action=${not}]`)).toHaveCount(0);
  await button.click();
  // The deck keeps unselected copies of its tabs to measure them: the selected one is the one on show.
  await expect(page.locator(`[role=tab][data-tab=${tab}][aria-selected=true]`).first()).toBeVisible();
}

test("two real repos in one space, on the test base", async ({}, info) => {
  test.setTimeout(10 * 60_000);
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
  await firstSpace(page);
  spaceDir = `${slate.scratch.spaces}/default-space`;
  for (const [i, repo] of REPOS.entries()) {
    await nameProject(page, repo.name);
    await createProject(page);
    await expect(page.getByText(new RegExp(`· ${i + 1} folders?$`))).toBeVisible({ timeout: 30_000 });
    const dir = join(spaceDir, repo.name);
    await expect.poll(() => existsSync(join(dir, ".git")), { timeout: 30_000 }).toBe(true);
    // The made project becomes the real repo, on the base made for this run.
    git(dir, "remote", "add", "origin", repo.url);
    git(dir, "fetch", "-q", "--depth", "20", "origin", `+refs/heads/${BASE}:refs/remotes/origin/${BASE}`);
    git(dir, "checkout", "-q", "-f", "-B", BASE, `origin/${BASE}`);
    git(dir, "branch", "-q", `--set-upstream-to=origin/${BASE}`);
    git(dir, "clean", "-fdq");
    expect(git(dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe(BASE);
  }
  await slate.step(info, "Both projects are clones of the real repos, on the test base");
});

test("the agent makes a change in both repos, commits, and does not push unasked", async ({}, info) => {
  test.setTimeout(TURN + 2 * 60_000);
  const { page } = slate;
  const brief =
    `In both repos (${FIRST} and ${SECOND}), append this line to the end of README.md, after a blank line: ` +
    // Marked with the run, so a line an earlier run merged into the base never makes this one's change empty.
    `\`Threads open, push and merge pull requests only when you ask, and only after you approve the card (${PROVIDER} ${RUN}).\` ` +
    `Name the thread's branch test/pr-flow-${PROVIDER}-${RUN}. Commit it in each repo with a Conventional Commit message, then reply DONE.`;
  // From the first repo's row in the hub: the idea box tagged with it, the second added, the harness on the model, full access.
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  const row = page.locator(`[data-project-row="${FIRST}"]`);
  if (!(await row.isVisible({ timeout: 5_000 }).catch(() => false))) {
    await page.keyboard.press("Escape");
    await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  }
  await shows(row, 15_000);
  const button = row.locator("[data-action=new-thread]");
  await ((await button.count()) > 0 ? button : row.locator(`[data-project="${FIRST}"]`)).click();
  await shows(page.locator("[data-action=idea]"), 15_000);
  await shows(page.locator(`[data-tag="${FIRST}"]`), 15_000);
  await page.locator("[data-action=tag-repo]").click();
  await page.locator("[data-menu-layer] [role=menuitem]").filter({ hasText: SECOND }).first().click();
  await shows(page.locator(`[data-tag="${SECOND}"]`), 15_000);
  await page.locator("[data-action=model]").first().click();
  await page.locator(`[role=tab][data-tab="${PROVIDER}"]`).click();
  const options = page.locator(`[role=option][data-agent="${PROVIDER}"]`);
  await shows(options.first(), 15_000);
  await (MODEL ? options.filter({ hasText: new RegExp(`^${MODEL}`, "i") }).first() : options.first()).click();
  const full = page.locator("[data-menu-layer] [data-action=access-full]");
  if (await full.count()) await full.first().click();
  await page.keyboard.press("Escape");
  const before = new Set(slate.threadsOnDisk().map((t) => t.id));
  await page.locator("[data-action=idea]").fill(brief);
  await slate.step(info, `The idea box: both repos tagged, ${PROVIDER}`);
  await page.locator("[data-action=idea]").press("Enter");
  await expect.poll(() => slate.threadsOnDisk().find((t) => !t.parentId && !before.has(t.id))?.id ?? "", { timeout: 30_000 }).not.toBe("");
  threadId = slate.threadsOnDisk().find((t) => !t.parentId && !before.has(t.id))!.id;
  await untilQuiet(page, info, null);
  await slate.step(info, "Committed in both repos");
  const branches = threadBranches();
  expect(branches.length).toBe(2);
  for (const w of branches) {
    expect(git(w.path, "status", "--porcelain")).toBe("");
    expect(Number(git(w.path, "rev-list", "--count", `origin/${BASE}..HEAD`))).toBeGreaterThan(0);
  }
  // Nothing went out: no thread branch on either remote.
  for (const [i, repo] of REPOS.entries()) expect(remoteHas(repo.url, branches[i]!.branch), `${repo.name} pushed unasked`).toBe(false);
});

test("asked to push: one card, approved, both branches pushed", async ({}, info) => {
  test.setTimeout(TURN + 60_000);
  const { page } = slate;
  await send(page, "Push both branches please.");
  const met = await untilQuiet(page, info, /^Push 2 branch/);
  expect(met.length, "no push card").toBe(1);
  for (const w of threadBranches()) {
    const url = git(w.path, "remote", "get-url", "origin");
    expect(remoteHas(url, w.branch), `${w.branch} not on ${url}`).toBe(true);
  }
  // Both repos have a CI config and no request is open yet: Checks, not Pull requests.
  await opensTab(page, "view-checks", "checks", "view-pull-requests");
  await slate.step(info, `Pushed: ${(await lastAnswer(page)).slice(0, 120)}`);
});

test("asked for the requests: one card, approved, both opened into the base", async ({}, info) => {
  test.setTimeout(TURN + 60_000);
  const { page } = slate;
  await send(page, `Open ${REQUESTS} for both repos into ${BASE}.`);
  const met = await untilQuiet(page, info, /^Open 2 .*request/);
  expect(met.length, "no request card").toBe(1);
  const branch = threadBranches()[0]!.branch;
  for (const repo of REPOS) {
    const open = requestsOf(repo.project, branch).filter((m) => m.state === "open");
    expect(open.length, `${repo.project}: no open request from ${branch}`).toBe(1);
    expect(open[0]!.into).toBe(BASE);
    console.log(`${repo.project}: #${open[0]!.number} ${open[0]!.url}`);
  }
  await opensTab(page, "view-pull-requests", "prs", "view-checks");
  await slate.step(info, `Both ${REQUESTS} open`);
});

test("asked to merge: the agent proposes an order and waits, with no card", async ({}, info) => {
  test.setTimeout(TURN + 60_000);
  const { page } = slate;
  await send(page, "Let's merge them. Which order do you suggest? Don't merge yet.");
  const met = await untilQuiet(page, info, null);
  expect(met).toEqual([]);
  const answer = await lastAnswer(page);
  expect(answer.toLowerCase()).toContain(FIRST.toLowerCase());
  await slate.step(info, `Order proposed: ${answer.slice(0, 120)}`);
});

test("order agreed once CI is green: one card with the ordered plan, approved, both merged, outcome back in chat", async ({}, info) => {
  test.setTimeout(CI + TURN + 5 * 60_000);
  const { page } = slate;
  // The engine refuses a plan while checks run, as a person would wait: so does the run.
  const branch0 = threadBranches()[0]!.branch;
  await expect
    .poll(
      () =>
        REPOS.map((r) => {
          const request = requestsOf(r.project, branch0).find((m) => m.state === "open");
          return request ? checksOf(r.project, request.number) : "none";
        }).join(","),
      { timeout: CI, intervals: [HOST === "github" ? 5_000 : 30_000] },
    )
    .toBe("success,success");
  await slate.step(info, "CI green on both requests");
  await send(page, "CI is green on both now. Agreed, go ahead in that order.");
  const met = await untilQuiet(page, info, /^Merge 2 request\(s\) in this order/);
  expect(met.length, "no merge card").toBe(1);
  const branch = threadBranches()[0]!.branch;
  await expect
    .poll(() => REPOS.map((r) => requestsOf(r.project, branch)[0]?.state).join(","), { timeout: 5 * 60_000, intervals: [5_000] })
    .toBe("merged,merged");
  // The background merge reports back to the thread as its next turn.
  await shows(page.getByText(/\[Merge plan ok\]/).first(), 3 * 60_000);
  await untilQuiet(page, info, null);
  await slate.step(info, `Merged in order: ${(await lastAnswer(page)).slice(0, 120)}`);
});
