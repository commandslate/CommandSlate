// Pull request comments, live and read-only: the real app and engine on two
// busy public repos, GitHub's cli/cli and GitLab's gitlab-org/cli, each made a
// project whose origin is the real repo (nothing is fetched or pushed). The
// Projects hub's deck lists each repo's open requests; the one with the most
// said on it is opened, and its comments, reviews and line comments are read
// from the host and drawn under its checks. Pictures go to .out/pr-comments.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, out, shows, Slate, writeStoryboard } from "../harness.ts";

const REPOS = [
  { name: "gh-cli", url: "https://github.com/cli/cli.git", host: "github" as const, project: "cli/cli" },
  { name: "glab", url: "https://gitlab.com/gitlab-org/cli.git", host: "gitlab" as const, project: "gitlab-org/cli" },
];

const SHOTS = join(out, "pr-comments");
let slate: Slate;
const results: Record<string, string> = {};

test.describe.configure({ mode: "serial" });
test.skip(process.env.CS_E2E_PR_COMMENTS !== "1", "Reads public repos on the network: set CS_E2E_PR_COMMENTS=1 to run it.");

const run = (cmd: string, ...args: string[]) => execFileSync(cmd, args, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();

/** Of the repo's open requests the deck lists (its 30 newest), the one with the most said on it. */
function busiest(repo: (typeof REPOS)[number]): number {
  if (repo.host === "github") {
    const prs = JSON.parse(run("gh", "pr", "list", "-R", repo.project, "--state", "open", "--limit", "30", "--json", "number,comments,reviews")) as Array<{
      number: number;
      comments: unknown[];
      reviews: unknown[];
    }>;
    prs.sort((a, b) => b.comments.length + b.reviews.length - (a.comments.length + a.reviews.length));
    return prs[0]!.number;
  }
  const id = encodeURIComponent(repo.project);
  const mrs = JSON.parse(run("glab", "api", `projects/${id}/merge_requests?state=opened&per_page=30`)) as Array<{ iid: number; user_notes_count: number }>;
  mrs.sort((a, b) => b.user_notes_count - a.user_notes_count);
  return mrs[0]!.iid;
}

test.beforeAll(async () => {
  mkdirSync(SHOTS, { recursive: true });
  slate = new Slate(makeScratch());
  await slate.launch();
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

test("two public repos as projects", async ({}, info) => {
  test.setTimeout(5 * 60_000);
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
  await firstSpace(page);
  for (const [i, repo] of REPOS.entries()) {
    await nameProject(page, repo.name);
    await createProject(page);
    await expect(page.getByText(new RegExp(`· ${i + 1} folders?$`))).toBeVisible({ timeout: 30_000 });
    const dir = join(slate.scratch.spaces, "default-space", repo.name);
    await expect.poll(() => existsSync(join(dir, ".git")), { timeout: 30_000 }).toBe(true);
    // The real repo's address alone: the host's CLI reads its requests from there.
    run("git", "-C", dir, "remote", "add", "origin", repo.url);
  }
  await slate.step(info, "Two projects on the real repos");
});

/** Opens [repo]'s deck on the hub at Pull requests. */
async function openPullRequests(page: Page, name: string): Promise<void> {
  const row = page.locator(`[data-project-row="${name}"]`);
  if (!(await row.isVisible({ timeout: 3_000 }).catch(() => false))) await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  await shows(row, 15_000);
  await row.locator(`[data-project="${name}"]`).click();
  const tab = page.locator("[role=tab][data-tab=prs]").first();
  if (!(await tab.isVisible({ timeout: 5_000 }).catch(() => false))) {
    await page.locator("[data-action=deck-add]").first().click();
    await page.locator("[data-action=deck-add-prs]").click();
  }
  await page.locator("[role=tab][data-tab=prs]").first().click();
}

for (const repo of REPOS) {
  test(`${repo.project}: the busiest open request's comments`, async ({}, info) => {
    test.setTimeout(4 * 60_000);
    const { page } = slate;
    const number = busiest(repo);
    await openPullRequests(page, repo.name);
    const card = page.locator(`[data-pr="${number}"]`).first();
    await shows(card, 90_000);
    if ((await card.getAttribute("data-open")) === null) await card.locator("button[aria-expanded]").first().click();
    const comments = card.locator("[data-pr-comments=read]");
    await shows(comments, 90_000);
    // Folded at first: opened as an accordion.
    await card.locator("[data-action=toggle-pr-comments]").click();
    await shows(card.locator("[data-pr-comments][data-open=true]"), 5_000);
    const said = await card.locator("[data-pr-comment]").count();
    expect(said, `no comments drawn for ${repo.project} #${number}`).toBeGreaterThan(0);
    await slate.step(info, `${repo.project} #${number}: ${said} comments`);
    // The card alone, then scrolled to the comments: the deck's own picture.
    await card.locator("[data-pr-comments]").scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await card.screenshot({ path: join(SHOTS, `${repo.name}-${number}-card.png`) });
    await page.screenshot({ path: join(SHOTS, `${repo.name}-${number}-window.png`) });
    const kinds = await card.locator("[data-pr-comment]").evaluateAll((all) => all.map((e) => e.getAttribute("data-pr-comment")));
    console.log(`${repo.project} #${number}: ${said} drawn (${["comment", "review", "line"].map((k) => `${kinds.filter((x) => x === k).length} ${k}`).join(", ")})`);
  });
}
