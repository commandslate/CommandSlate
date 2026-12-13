// The website's staged stills (command-slate-website, src/assets/shots/en/dark/six-repos-*.png):
// the whole window drawn in Storybook from .storybook/samples/stage.ts, with no
// engine and no agent, so they cost no tokens and come out the same every time.
// One thread brings six repos in line with a config guideline: its plan as a
// checklist, six pull requests and their checks in the deck, merged one by one.
//
//   npm run stills:staged     # builds Storybook, then takes them (about a minute)
//
// CS_STAGE_URL points it at a running Storybook (`npm run storybook`) instead
// of the build. Taken at 2x (2880 x 1800), the traffic lights drawn in as the
// other stills have them. Writes six-repos-<scene>.png to e2e/.out/stills/.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { out } from "../harness.ts";
import { LIGHTS } from "./demo.ts";

const STILLS = join(out, "stills");
const PORT = Number(process.env.CS_STORIES_PORT ?? 6106);
const BASE = process.env.CS_STAGE_URL ?? `http://127.0.0.1:${PORT}`;

/**
 * The scenes, by story id: what each one's picture must show before it is
 * taken, and the pull requests left open on their checks (the rest are folded
 * to one row, so all six fit in the deck).
 */
const SCENES = [
  { story: "stills-six-repos--checks", file: "six-repos-checks.png", shows: "11 tasks · 8 done", open: [1048] },
  { story: "stills-six-repos--merging", file: "six-repos-merging.png", shows: "11 tasks · 9 done", open: [231, 1048] },
  { story: "stills-six-repos--landed", file: "six-repos-landed.png", shows: "All six services follow the config guideline", open: [] },
];

/** Opens the newest stretch of the chat's work, where the checklist is, unless it is open already. */
async function openLatestWork(page: Page): Promise<void> {
  const fold = page.locator('[data-action="turn-fold"]').last();
  if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
}

/** Folds every pull request to its row but [open], which shows its checks. */
async function foldRequests(page: Page, open: number[]): Promise<void> {
  for (const card of await page.locator("[data-pr]").all()) {
    const number = Number(await card.getAttribute("data-pr"));
    const row = card.locator("button[aria-expanded]").first();
    const expanded = (await row.getAttribute("aria-expanded")) === "true";
    if (expanded !== open.includes(number)) await row.click();
  }
  // Folding moved the list; back to its top, so infra shows first.
  await page.locator("[data-pr]").first().evaluate((card) => {
    for (let at: HTMLElement | null = card.parentElement; at; at = at.parentElement) at.scrollTop = 0;
  });
}

let server: ChildProcess | undefined;

// `npm run stills` runs every stills spec; this one needs a built Storybook (or CS_STAGE_URL), which `npm run stills:staged` makes.
const built = existsSync(resolve(import.meta.dirname, "../../storybook-static/index.json"));
test.skip(!built && !process.env.CS_STAGE_URL, 'no built Storybook: run "npm run stills:staged"');

test.beforeAll(async () => {
  mkdirSync(STILLS, { recursive: true });
  if (process.env.CS_STAGE_URL) return;
  server = spawn(process.execPath, [resolve(import.meta.dirname, "../stories/serve.mjs")], { stdio: "inherit" });
  await expect.poll(async () => (await fetch(`${BASE}/index.json`).catch(() => null))?.ok ?? false, { timeout: 20_000 }).toBe(true);
});

test.afterAll(() => {
  server?.kill();
});

/** Waits until the page has stopped moving: fonts in, nothing still fading. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
}

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, colorScheme: "dark" });

for (const scene of SCENES) {
  test(scene.file, async ({ page }) => {
    await page.goto(`${BASE}/iframe.html?id=${scene.story}&viewMode=story&globals=theme:carbon`);
    // Every repo's request is in the deck.
    await expect(page.locator("[data-pr]")).toHaveCount(6, { timeout: 30_000 });
    await openLatestWork(page);
    await foldRequests(page, scene.open);
    await expect(page.getByText(scene.shows).first()).toBeVisible({ timeout: 10_000 });
    // Nothing hovered or focused by the clicks above.
    await page.mouse.move(0, 899);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    await settle(page);
    await page.screenshot({ path: join(STILLS, scene.file) });
  });
}

/** The mods stills: Settings > Plugins with three installed and on, and the Ship room page one of them adds. */
const MOD_SCENES = [
  { story: "stills-mods--settings", file: "mods-settings.png", shows: "This week's releases" },
  { story: "stills-mods--ship-room", file: "mods-page.png", shows: "Deploys by day" },
];

for (const scene of MOD_SCENES) {
  test(scene.file, async ({ page }) => {
    await page.goto(`${BASE}/iframe.html?id=${scene.story}&viewMode=story&globals=theme:carbon`);
    await expect(page.getByText(scene.shows).first()).toBeVisible({ timeout: 30_000 });
    await page.mouse.move(0, 899);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    await settle(page);
    await page.screenshot({ path: join(STILLS, scene.file) });
  });
}

/** The review still: the gateway's pull request back from review, its comments in the deck and the agent's answer in the chat. */
test("review-comments.png", async ({ page }) => {
  await page.goto(`${BASE}/iframe.html?id=stills-review--answered&viewMode=story&globals=theme:carbon`);
  const card = page.locator("[data-pr]").first();
  await expect(card.locator("[data-pr-comments=read]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Not pushed yet.").first()).toBeVisible({ timeout: 10_000 });
  // Folded at first, its row saying how many: opened as an accordion.
  const toggle = card.locator("[data-action=toggle-pr-comments]");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toHaveText("6 comments");
  await toggle.click();
  await expect(card.locator("[data-pr-comments][data-open=true]")).toBeVisible();
  // The deck scrolled to the conversation, past the checks.
  await card.locator("[data-pr-comments]").evaluate((comments) => comments.scrollIntoView({ block: "start" }));
  await page.mouse.move(0, 899);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
  await settle(page);
  await page.screenshot({ path: join(STILLS, "review-comments.png") });
  await card.locator("[data-pr-comments]").evaluate((comments) => comments.scrollIntoView({ block: "start" }));
  await settle(page);
  await card.screenshot({ path: join(STILLS, "review-comments-card.png") });
});
