// A push's toast offers View checks, end to end: the real app and engine on a
// project whose origin is a bare repo on disk. A commit made beside the app is
// pushed from the Projects hub's Source Control; the toast that says so has a
// View checks action, which brings the hub's deck to that project's Checks.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, shows, Slate, writeStoryboard } from "../harness.ts";

const PROJECT = "shop";
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", ...args], { cwd, encoding: "utf8" }).trim();

let slate: Slate;
const results: Record<string, string> = {};

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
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

test("a project with an origin and a commit not pushed", async ({}, info) => {
  const { page } = slate;
  await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
  await page.locator("[data-action=not-now]").first().click();
  await page.locator("[data-action=not-now]").first().click();
  await page.getByRole("button", { name: "Choose…" }).click();
  await expect(page.getByText("3 of 3 done")).toBeVisible();
  await page.locator("[data-action=continue]").click();
  await firstSpace(page);
  await nameProject(page, PROJECT);
  await createProject(page);
  await expect(page.getByText(/· 1 folder$/)).toBeVisible({ timeout: 30_000 });
  const repo = join(slate.scratch.spaces, "default-space", PROJECT);
  await expect.poll(() => existsSync(join(repo, ".git")), { timeout: 30_000 }).toBe(true);
  const origin = join(slate.scratch.root, "origin.git");
  execFileSync("git", ["init", "--bare", "-b", "main", origin]);
  writeFileSync(join(repo, "README.md"), "# shop\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-m", "chore: first commit");
  git(repo, "branch", "-M", "main");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-u", "origin", "main");
  writeFileSync(join(repo, "README.md"), "# shop\n\nA tiny shop.\n");
  git(repo, "commit", "-am", "docs: say what the shop is");
  await slate.step(info, "One commit ahead of origin");
});

test("Push's toast offers View pipeline, which opens the project's Pipelines", async ({}, info) => {
  const { page } = slate;
  const row = page.locator(`[data-project-row="${PROJECT}"]`);
  if (!(await row.isVisible({ timeout: 3_000 }).catch(() => false))) await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
  await shows(row, 15_000);
  await row.locator(`[data-project="${PROJECT}"]`).click();
  await page.locator("[role=tab][data-tab=git]").first().click();
  const push = page.locator("[data-ship=push]").first();
  await shows(push, 30_000);
  await push.click();
  const view = page.locator("[data-action=notice-action]", { hasText: "View pipeline" });
  await shows(view, 30_000);
  await slate.step(info, "Pushed, with View pipeline on the toast");
  await view.click();
  await expect(page.locator("[role=tab][data-tab=checks][aria-selected=true]").first()).toBeVisible({ timeout: 10_000 });
  await slate.step(info, "The project's Pipelines");
});
