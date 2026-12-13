// Branch naming, end to end: the real app, engine and agents. A thread started
// from the project hub's composer with its repo tagged is cut at once on the
// working branch thread/<id>, titled by the namer, and its agent names the
// branch and commits on it. Run on Claude, Grok and Codex in turn.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, shows, Slate, TURN_MS, writeStoryboard } from "../harness.ts";

const PROJECT = "shop";
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** Each agent's run: a model row in its tab (first listed when none is named) and a change of its own. */
const AGENTS = [
  { id: "claude", model: /^Haiku/, file: "claude.txt" },
  { id: "grok", model: undefined, file: "grok.txt" },
  { id: "codex", model: undefined, file: "codex.txt" },
] as const;

let slate: Slate;
const results: Record<string, string> = {};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  slate = new Slate(makeScratch());
  await slate.launch();
});

test.afterEach(async ({}, info) => {
  results[info.title] = info.status ?? "unknown";
  // What the window showed when a scenario failed: the storyboard's last picture.
  if (info.status !== info.expectedStatus) await slate.step(info, "failed here").catch(() => undefined);
});

test.afterAll(async ({}, info) => {
  await slate.quit(info).catch(() => undefined);
  slate.stopEngine();
  console.log(`storyboard: ${writeStoryboard(results)}`);
});

type Worktree = { path: string; branch: string; baseCommit?: string; provisionalBranch?: boolean };

/** The newest top-level thread on disk, with its worktrees. */
function newest(): { id: string; title?: string; worktrees?: Worktree[] } | undefined {
  const top = slate.threadsOnDisk().filter((t) => !t.parentId);
  return top[top.length - 1] as never;
}

test("first run: a space with one project that has a commit", async ({}, info) => {
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
  await firstSpace(page);
  const spaceDir = `${slate.scratch.spaces}/default-space`;
  const shown = spaceDir.startsWith(`${homedir()}/`) ? spaceDir.slice(homedir().length + 1) : spaceDir;
  await expect(page.getByText(shown).first()).toBeVisible();
  await nameProject(page, PROJECT);
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible();
  const repo = join(spaceDir, PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
  writeFileSync(join(repo, "README.md"), "# shop\n\nA tiny shop.\n");
  git(repo, "add", "README.md");
  git(repo, "-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit");
  await slate.step(info, "Project made, with a first commit");
});

/** From the project's row in the hub: the composer, tagged with the project alone, on [agent]'s model, full access. */
async function compose(page: Page, agent: (typeof AGENTS)[number], text: string): Promise<void> {
  await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  const row = page.locator(`[data-project-row="${PROJECT}"]`);
  // The hub can open on the composer alone: its Projects page lists the row.
  if (!(await row.isVisible({ timeout: 5_000 }).catch(() => false))) {
    await page.keyboard.press("Escape");
    await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  }
  await shows(row, 15_000);
  const button = row.locator("[data-action=new-thread]");
  await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
  await shows(page.locator("[data-action=idea]"), 15_000);
  await shows(page.locator(`[data-tag="${PROJECT}"]`), 15_000);
  await page.locator("[data-action=model]").first().click();
  await page.locator(`[role=tab][data-tab="${agent.id}"]`).click();
  const options = page.locator(`[role=option][data-agent="${agent.id}"]`);
  await shows(options.first(), 15_000);
  await (agent.model ? options.filter({ hasText: agent.model }).first() : options.first()).click();
  const full = page.locator("[data-menu-layer] [data-action=access-full]");
  if (await full.count()) await full.first().click();
  await page.keyboard.press("Escape");
  await page.locator("[data-action=idea]").fill(text);
}

for (const agent of AGENTS) {
  test(`${agent.id}: tagged repo cut at once, thread titled, agent names the branch and commits`, async ({}, info) => {
    const { page } = slate;
    const before = newest()?.id;
    const text = `Create the file ${agent.file} at the root of the repo holding one line: hello from ${agent.id}. Commit it, then reply DONE.`;
    await compose(page, agent, text);
    await slate.step(info, `${agent.id}: the hub composer, repo tagged`);
    await page.locator("[data-action=idea]").press("Enter");

    // Cut before the agent starts: the record has the worktree on its working branch.
    await expect.poll(() => (newest()?.id !== before ? newest()?.worktrees?.length ?? 0 : 0), { timeout: 30_000 }).toBeGreaterThan(0);
    const thread = newest()!;
    const first = thread.worktrees![0]!;
    expect(first.branch.startsWith(`thread/${thread.id}`) || !first.provisionalBranch).toBe(true);
    await slate.step(info, `${agent.id}: thread opened, worktree cut on ${first.branch}`);

    // The agent names the branch and commits on it.
    await expect
      .poll(
        () => {
          const w = slate.threadsOnDisk().find((t) => t.id === thread.id)?.worktrees as Worktree[] | undefined;
          const now = w?.[0];
          if (!now || now.provisionalBranch || now.branch.startsWith("thread/")) return "unnamed";
          const head = git(now.path, "rev-parse", "--abbrev-ref", "HEAD");
          const committed = existsSync(join(now.path, agent.file)) && git(now.path, "status", "--porcelain", agent.file) === "" && git(now.path, "log", "--format=%H", "-1", "--", agent.file) !== "";
          return head === now.branch && committed ? "named and committed" : `named ${now.branch}, not committed yet`;
        },
        { timeout: TURN_MS, intervals: [2_000] },
      )
      .toBe("named and committed");
    const done = slate.threadsOnDisk().find((t) => t.id === thread.id)!;
    const branch = (done.worktrees as Worktree[])[0]!.branch;
    expect(branch).toMatch(/^(feature|fix|hotfix|chore|docs|refactor)\/[a-z0-9-]{1,40}$/);
    // The namer titled it: not the first line of the request.
    expect(done.title).toBeTruthy();
    expect(done.title).not.toBe(text.slice(0, 80));
    await shows(page.locator(`[data-thread="${thread.id}"]`).first(), 15_000);
    await slate.step(info, `${agent.id}: branch ${branch}, titled "${done.title}"`);
    console.log(`${agent.id}: thread ${thread.id} title="${done.title}" branch=${branch}`);
  });
}
