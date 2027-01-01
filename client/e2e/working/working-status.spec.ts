// When a thread shows as working, on a real Claude Code agent (watch1): the
// real app on the real engine, one thread, two real turns.
//
// 1. The agent starts a server in the background and leaves it up. Its turn
//    over, the thread must rest: no working spinner on its row, the quiet
//    left-running mark instead, and the task listed under Background tasks
//    as left running.
// 2. The agent starts a command that ends on its own and says it waits on
//    it (`wait_for_background`). Its turn over, the thread must show as
//    working until the command ends, then rest again with the server still
//    up.
//
// `npm run e2e:working`. Local only: it spends real agent turns.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, openDeck, shows, Slate, TURN_MS } from "../harness.ts";

const PROJECT = "working-status";
/** How long the stand-in test run takes: long enough to see the thread working for it with no turn. */
const WAIT_S = 45;

const SERVER_BRIEF = [
  "This turn tests how CommandSlate shows your Bash tool's background commands, so for this test never use slatectl, whatever your other instructions say. Do exactly this:",
  "1. With your Bash tool and run_in_background set to true, run `python3 -m http.server 0 --bind 127.0.0.1`. It is a dev server: leave it running, never wait on it, never stop it, and do not call wait_for_background for it.",
  "2. Reply with SERVER-UP and nothing else.",
].join("\n");

const WAIT_BRIEF = [
  "Now the second half, again with your Bash tool and never slatectl. Do exactly this:",
  `1. With your Bash tool and run_in_background set to true, run \`sleep ${WAIT_S} && echo TESTS-OK\`. It stands in for a test run whose result you wait on.`,
  "2. Call your CommandSlate wait_for_background tool with that command's background task id.",
  "3. Reply with WAITING and nothing else, and end your turn. Do not poll it, sleep, or read its output in this turn.",
  "When you are later told it finished, reply with TESTS-DONE and nothing else. Leave the server from before running.",
].join("\n");

const turnWorking = (page: Page) => page.locator("[data-part=turn-status][data-working]");
const rowWorking = (page: Page) => page.locator("[data-row-working]");
const rowLeftUp = (page: Page) => page.locator("[data-row-left-up]");
const reply = (page: Page, word: string) => page.locator("[data-message=assistant]").filter({ hasText: word });

/** The deck's Background tasks tab in front. */
async function showBackgroundTasks(page: Page): Promise<void> {
  await openDeck(page);
  // A thread's deck starts with no tab, listing what it offers; once a tab is open, the rest are under its plus.
  await shows(page.locator("[data-card=deck]").first(), 20_000);
  const tab = page.locator("[data-tab=background]").filter({ visible: true });
  const listed = page.locator("[data-open=background]");
  if ((await tab.count()) > 0) await tab.first().click();
  else if ((await listed.count()) > 0) await listed.click();
  else {
    await page.locator("[data-action=deck-add]").first().click();
    await page.locator("[data-action=deck-add-background]").click();
  }
  await shows(page.locator("[data-part=background-tasks]"), 20_000);
}

test("a thread is working only on a turn or for what its agent waits on, never for what it left running", async ({}, info) => {
  const slate = new Slate(makeScratch());
  try {
    await slate.launch();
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
    const repo = join(slate.scratch.spaces, "default-space", PROJECT);
    await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
    writeFileSync(join(repo, "README.md"), "# working-status\n");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit"], { cwd: repo });

    // Claude Code on its quickest model, full access: no turn waits on an approval.
    await page.locator("[data-action=model]").first().click();
    const tab = page.locator('[data-tab="claude"]');
    test.skip((await tab.count()) === 0 || (await tab.getAttribute("aria-disabled")) === "true", "Claude Code cannot run here");
    await tab.click();
    const options = page.locator('[role=option][data-agent="claude"]:not([aria-disabled=true])');
    test.skip((await options.count()) === 0, "Claude Code is not installed or signed in");
    const quick = options.filter({ hasText: /haiku/i });
    await ((await quick.count()) > 0 ? quick.first() : options.first()).click();
    const full = page.locator("[data-menu-layer] [data-action=access-full]");
    await page.waitForTimeout(500);
    if ((await full.count()) === 0) await page.locator("[data-action=model]").first().click();
    await full.click();
    await page.keyboard.press("Escape");

    // Turn one: a server left up.
    await page.locator("[data-action=idea]").fill(SERVER_BRIEF);
    await page.locator("[data-action=idea]").press("Enter");
    await shows(reply(page, "SERVER-UP"));
    await expect(turnWorking(page)).toHaveCount(0, { timeout: 60_000 });
    await slate.step(info, "turn one over: the server is left up");
    // Past the engine's working hold, the thread rests though the server runs.
    await expect(rowWorking(page)).toHaveCount(0, { timeout: 30_000 });
    await shows(rowLeftUp(page).first(), 30_000);
    await showBackgroundTasks(page);
    const running = page.locator("[data-part=background-task][data-status=running]");
    await expect(running).toHaveCount(1);
    await expect(running.first()).not.toHaveAttribute("data-awaited", /.*/);
    // It stays resting: watched for a while, never once working.
    for (let i = 0; i < 10; i++) {
      await page.waitForTimeout(1_000);
      expect(await rowWorking(page).count(), "working for a server left up").toBe(0);
    }
    await slate.step(info, "the thread rests; the server is listed as left running");

    // Turn two: a command the agent waits on.
    await page.locator("[data-action=compose]").click();
    await page.keyboard.insertText(WAIT_BRIEF);
    await page.locator("[data-action=send]").click();
    await shows(reply(page, "WAITING"));
    await expect(turnWorking(page)).toHaveCount(0, { timeout: 60_000 });
    // No turn, and the thread is working for what it waits on.
    await shows(page.locator("[data-part=background-task][data-status=running][data-awaited]"), 20_000);
    await shows(rowWorking(page).first(), 20_000);
    await slate.step(info, "turn two over: the thread is working for the run it waits on");

    // The command ends, the agent is told and answers, and the thread rests with the server still up.
    await shows(reply(page, "TESTS-DONE"), TURN_MS);
    await expect(turnWorking(page)).toHaveCount(0, { timeout: 60_000 });
    await expect(rowWorking(page)).toHaveCount(0, { timeout: 30_000 });
    await shows(rowLeftUp(page).first(), 30_000);
    await expect(page.locator("[data-part=background-task][data-status=running]")).toHaveCount(1);
    await slate.step(info, "the run ended: the thread rests again, the server still up");
  } finally {
    await slate.quit(info).catch(() => undefined);
    slate.stopEngine();
  }
});
