// The website's shipping stills and recording (command-slate-website,
// src/assets/shots/en/dark/ship-*.png and public/media/ship-flow.*): the
// whole window drawn in Storybook from .storybook/samples/ship.ts, with no
// engine and no agent, so they cost no tokens and come out the same every
// time. A thread on Full access is asked to push, get the checks green,
// answer a review, merge in order and deploy, and its release pipeline runs;
// the same thread on Ask each time waits on its card.
//
//   npm run stills:ship       # builds Storybook, then takes them (about two minutes)
//
// CS_STAGE_URL points it at a running Storybook (`npm run storybook`) instead
// of the build. The stills are 2x (2880 x 1800), traffic lights drawn in as
// the other stills have them. The recording is the Flow story played on its
// clock, caught frame by frame with Chrome's screencast at 2x and encoded by
// ffmpeg (on PATH) to ship-flow.mp4 (H.264) and ship-flow.webm (VP9) at
// 1920 x 1200, with a poster. A drawn pointer types the ask into the composer
// and clicks Deploy, as the operator would, and a camera pushes in on each
// step as it lands (MOMENT_SHOTS) from the 2x frames, so the close-ups stay
// sharp. Writes to e2e/.out/stills/.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { out } from "../harness.ts";
import { LIGHTS } from "./demo.ts";

const STILLS = join(out, "stills");
const FRAMES = join(out, "ship-frames");
const PORT = Number(process.env.CS_STORIES_PORT ?? 6107);
const BASE = process.env.CS_STAGE_URL ?? `http://127.0.0.1:${PORT}`;

let server: ChildProcess | undefined;

const built = existsSync(resolve(import.meta.dirname, "../../storybook-static/index.json"));
test.skip(!built && !process.env.CS_STAGE_URL, 'no built Storybook: run "npm run stills:ship"');

test.beforeAll(async () => {
  mkdirSync(STILLS, { recursive: true });
  if (process.env.CS_STAGE_URL) return;
  server = spawn(process.execPath, [resolve(import.meta.dirname, "../stories/serve.mjs")], {
    stdio: "inherit",
    env: { ...process.env, CS_STORIES_PORT: String(PORT) },
  });
  await expect.poll(async () => (await fetch(`${BASE}/index.json`).catch(() => null))?.ok ?? false, { timeout: 20_000 }).toBe(true);
});

test.afterAll(() => {
  server?.kill();
});

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  colorScheme: "dark",
});

const story = (page: Page, id: string) => page.goto(`${BASE}/iframe.html?id=stills-ship--${id}&viewMode=story&globals=theme:carbon`);

/** Waits until the page has stopped moving: fonts in, nothing still fading. */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(1200);
}

/** Nothing hovered or focused, the traffic lights drawn in. */
async function dress(page: Page): Promise<void> {
  await page.mouse.move(0, 899);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
}

/** Opens the newest stretch of the chat's work, unless it is open already. */
async function openLatestWork(page: Page): Promise<void> {
  const fold = page.locator('[data-action="turn-fold"]').last();
  if ((await fold.count()) === 0) return;
  if ((await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
}

/** Opens web-app's request on Maya's comments, folding billing-api to its row. */
async function showReview(page: Page): Promise<void> {
  const web = page.locator('[data-pr="1052"]');
  await expect(web).toBeVisible({ timeout: 30_000 });
  const billing = page.locator('[data-pr="418"]').locator("button[aria-expanded]").first();
  if ((await billing.getAttribute("aria-expanded")) === "true") await billing.click();
  const toggle = web.locator("[data-action=toggle-pr-comments]");
  await expect(toggle).toBeVisible({ timeout: 10_000 });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
}

const STILL_SCENES: {
  id: string;
  file: string;
  ready: (page: Page) => Promise<void>;
}[] = [
  {
    // The model menu open on Full access, over the committed thread: how it ships follows it.
    id: "ready",
    file: "ship-modes.png",
    ready: async (page) => {
      const model = page.locator('[data-action="model"]');
      await expect(model).toBeVisible({ timeout: 30_000 });
      await model.click();
      await expect(page.locator('[data-action="access-full"]')).toHaveAttribute("aria-checked", "true");
    },
  },
  {
    // The one ask, sent: the thread starts pushing with no card.
    id: "asked",
    file: "ship-asked.png",
    ready: async (page) => {
      await openLatestWork(page);
      await expect(page.getByText("with no cards").first()).toBeVisible({ timeout: 30_000 });
    },
  },
  {
    // Pushed and opened with no card: the toast, with Close PR.
    id: "pushed",
    file: "ship-pushed.png",
    ready: async (page) => {
      await openLatestWork(page);
      await expect(page.getByText("Pushed and opened #418, #1052").first()).toBeVisible({ timeout: 30_000 });
    },
  },
  {
    // Both requests' pipelines, in the deck's Pipelines tab.
    id: "checks",
    file: "ship-pipelines.png",
    ready: async (page) => {
      await openLatestWork(page);
      await page.getByRole("tab", { name: "Pipelines" }).click();
      await expect(page.locator('[data-surface="checks"]')).toBeVisible({ timeout: 30_000 });
    },
  },
  {
    id: "reviewed",
    file: "ship-review.png",
    ready: async (page) => {
      await openLatestWork(page);
      await showReview(page);
      await expect(page.getByText("Maya asked for a change").first()).toBeVisible();
    },
  },
  {
    id: "merged",
    file: "ship-merged.png",
    ready: async (page) => {
      await openLatestWork(page);
      await expect(page.getByText("Merged #418, #1052").first()).toBeVisible({
        timeout: 30_000,
      });
    },
  },
  {
    // On main in both: the Landed card in the chat, main's pipelines green in the deck.
    id: "landed",
    file: "ship-landed.png",
    ready: async (page) => {
      await expect(page.locator("[data-landed]")).toBeVisible({ timeout: 30_000 });
      await page.locator("[data-landed]").evaluate((c) => c.scrollIntoView({ block: "center" }));
    },
  },
  {
    id: "deploy",
    file: "ship-deploy.png",
    ready: async (page) => {
      await expect(page.getByRole("button", { name: "Deploy", exact: true })).toBeVisible({ timeout: 30_000 });
    },
  },
  {
    // Deploy clicked: v4.12.0's release pipeline running in Pipelines, the tag on the Landed card.
    id: "release",
    file: "ship-release.png",
    ready: async (page) => {
      await page.getByRole("tab", { name: "Pipelines" }).click();
      await expect(page.locator('[data-surface="checks"]').getByText("v4.12.0").first()).toBeVisible({ timeout: 30_000 });
      await page.locator("[data-landed]").evaluate((c) => c.scrollIntoView({ block: "end" }));
    },
  },
  {
    id: "live",
    file: "ship-live.png",
    ready: async (page) => {
      await expect(page.getByText("Shipped. Invoice PDFs are live").first()).toBeVisible({ timeout: 30_000 });
      await page.getByRole("tab", { name: "Pipelines" }).click();
      await expect(page.locator('[data-surface="checks"]').getByText("v4.12.0").first()).toBeVisible({ timeout: 30_000 });
    },
  },
  {
    id: "guard",
    file: "ship-guard.png",
    ready: async (page) => {
      await expect(page.getByText("Push 2 branches and open 2 PRs?").first()).toBeVisible({ timeout: 30_000 });
      await page.locator('[data-action="model"]').click();
      await expect(page.locator('[data-action="access-ask"]')).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Escape");
    },
  },
];

for (const scene of STILL_SCENES) {
  test(scene.file, async ({ page }) => {
    await story(page, scene.id);
    await expect(page.locator('[data-action="compose"]')).toBeVisible({
      timeout: 30_000,
    });
    await scene.ready(page);
    // A menu open stays open: only the pointer goes, never the focus.
    if (scene.id === "ready") {
      await page.mouse.move(0, 899);
      await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    } else await dress(page);
    await settle(page);
    await page.screenshot({ path: join(STILLS, scene.file) });
  });
}

// ------------------------------------------------------------ the recording

/** A pointer drawn over the window, since a screencast shows none: glides, and rings on a click. */
const POINTER = `<div data-ship-pointer style="position:fixed;left:0;top:0;width:22px;height:22px;z-index:2147483646;pointer-events:none;transform:translate(1500px,520px);transition:transform .9s cubic-bezier(.4,0,.2,1)">
<svg width="22" height="22" viewBox="0 0 24 24"><path d="M5 3l14 8-6.2 1.6L10 19z" fill="#fff" stroke="#111" stroke-width="1.4" stroke-linejoin="round"/></svg>
<span data-ring style="position:absolute;left:-14px;top:-14px;width:28px;height:28px;border-radius:50%;border:2px solid rgba(255,255,255,.85);opacity:0;transform:scale(.4);transition:opacity .35s, transform .35s"></span></div>`;

/** Glides the drawn pointer, and the real mouse, to [target]'s centre. */
async function glide(page: Page, target: Locator): Promise<{ x: number; y: number }> {
  const box = (await target.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.evaluate(({ x, y }) => {
    const pointer = document.querySelector<HTMLElement>("[data-ship-pointer]")!;
    pointer.style.transform = `translate(${x - 4}px, ${y - 2}px)`;
  }, at);
  await page.waitForTimeout(950);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  return at;
}

/** Glides to [target] and rings the pointer; clicks it too unless [click] is false (Send, which has no engine to reach). */
async function press(page: Page, target: Locator, click = true): Promise<void> {
  await glide(page, target);
  await page.evaluate(() => {
    const ring = document.querySelector<HTMLElement>("[data-ship-pointer] [data-ring]")!;
    ring.style.opacity = "1";
    ring.style.transform = "scale(1)";
    setTimeout(() => ((ring.style.opacity = "0"), (ring.style.transform = "scale(.4)")), 380);
  });
  await page.waitForTimeout(160);
  if (click) await target.click();
}

/** Moves the mouse (and the drawn pointer) off a tab it clicked, so no tooltip hangs over the deck. */
async function rest(page: Page): Promise<void> {
  await page.evaluate(() => (document.querySelector<HTMLElement>("[data-ship-pointer]")!.style.transform = "translate(1240px, 700px)")).catch(() => {});
  await page.mouse.move(1240, 700, { steps: 4 });
}

// ------------------------------------------------------------ the camera

/** Where the film looks, from [at] (seconds, the screencast's clock): [z] times in on ([x], [y]) in CSS pixels. */
type Shot = { at: number; z: number; x: number; y: number };
const camera: Shot[] = [];
const VIEW = { width: 1440, height: 900 };
/** Seconds a move takes, eased in and out. */
const MOVE = 1.1;

/** Moves the camera to [z] times in on ([x], [y]), kept inside the window. */
function cam(z: number, x = VIEW.width / 2, y = VIEW.height / 2): void {
  const half = { w: VIEW.width / z / 2, h: VIEW.height / z / 2 };
  const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
  camera.push({ at: Date.now() / 1000, z, x: clamp(x, half.w, VIEW.width - half.w), y: clamp(y, half.h, VIEW.height - half.h) });
}

/** Where to look as each moment lands: the chat, the corner toasts, the deck. */
const CHAT = 660;
const DECK = 1230;
const MOMENT_SHOTS: Record<string, [number, number, number]> = {
  asked: [1.45, CHAT, 470],
  pushed: [1.6, 1200, 800],
  fixed: [1.4, CHAT, 560],
  green: [1, 720, 450],
  merged: [1.6, 1200, 800],
  landed: [1.5, CHAT, 560],
  deploy: [1.45, 720, 300],
  live: [1.35, CHAT, 520],
};

/**
 * The camera as ffmpeg zoompan expressions over the screencast's frames, at
 * [fps] from [start]: each shot eases from the last over MOVE seconds.
 */
function zoompan(start: number, fps: number, size: string): string {
  const shots = [{ at: start, z: 1, x: VIEW.width / 2, y: VIEW.height / 2 }, ...camera];
  const t = `(on/${fps})`;
  const track = (key: "z" | "x" | "y") => {
    let expr = shots.at(-1)![key].toFixed(3);
    for (let i = shots.length - 1; i >= 1; i--) {
      const [from, to] = [shots[i - 1][key], shots[i][key]];
      const p = `clip((${t}-${(shots[i].at - start).toFixed(3)})/${MOVE},0,1)`;
      const eased = `(${from.toFixed(3)}+${(to - from).toFixed(3)}*${p}*${p}*(3-2*${p}))`;
      expr = i === shots.length - 1 ? eased : `if(lt(${t},${(shots[i + 1].at - start).toFixed(3)}),${eased},${expr})`;
    }
    return `if(lt(${t},${(shots[1]?.at ?? start) - start}),${shots[0][key]},${expr})`;
  };
  const k = `(iw/${VIEW.width})`;
  return `zoompan=z='${track("z")}':x='${track("x")}*${k}-iw/zoom/2':y='${track("y")}*${k}-ih/zoom/2':d=1:s=${size}:fps=${fps}`;
}

/**
 * Keeps the newest stretch of work open as the moments arrive, so each step
 * shows as it lands, and opens Maya's comments in the deck once her review is in.
 */
async function follow(page: Page, until: string, done = new Set<string>()): Promise<void> {
  for (;;) {
    const moment = await page.evaluate(() => document.body.dataset.shipMoment);
    // Aimed before the return, so the moment it waits for (the deploy card, the summary) gets its shot too.
    const shot = moment && MOMENT_SHOTS[moment];
    if (shot && !done.has(`cam:${moment}`)) {
      done.add(`cam:${moment}`);
      cam(...shot);
    }
    if (moment === until) return;
    await openLatestWork(page).catch(() => {});
    // Once each: the pipelines while they run, back to the requests for the review.
    if (moment === "checks" && !done.has("checks")) {
      done.add("checks");
      await page.waitForTimeout(700);
      await press(page, page.getByRole("tab", { name: "Pipelines" })).catch(() => {});
      await rest(page);
      cam(1.7, DECK, 280);
    }
    if (moment === "reviewed" && !done.has("prs")) {
      done.add("prs");
      await press(page, page.getByRole("tab", { name: "Pull requests" })).catch(() => {});
      await rest(page);
    }
    if (moment === "landed" && !done.has("landed")) {
      done.add("landed");
      await page
        .locator("[data-landed]")
        .evaluate((c) => c.scrollIntoView({ block: "center", behavior: "smooth" }))
        .catch(() => {});
    }
    // Deploy clicked: follow the release pipeline in Pipelines, the tag on the Landed card.
    if (moment === "release" && !done.has("release")) {
      done.add("release");
      await press(page, page.getByRole("tab", { name: "Pipelines" })).catch(() => {});
      await rest(page);
      cam(1.7, DECK, 280);
      await page
        .locator("[data-landed]")
        .evaluate((c) => c.scrollIntoView({ block: "end", behavior: "smooth" }))
        .catch(() => {});
    }
    if (moment === "reviewed") {
      const toggle = page.locator('[data-pr="1052"] [data-action=toggle-pr-comments]');
      if ((await toggle.count()) && (await toggle.getAttribute("aria-expanded")) !== "true") {
        await press(page, toggle).catch(() => {});
        await page
          .locator('[data-pr="1052"] [data-pr-comments]')
          .evaluate((c) => c.scrollIntoView({ block: "center", behavior: "smooth" }))
          .catch(() => {});
        cam(1.7, DECK, 520);
      }
    }
    await page.waitForTimeout(250);
  }
}

test("ship-flow recording", async ({ page }) => {
  test.setTimeout(4 * 60_000);
  rmSync(FRAMES, { recursive: true, force: true });
  camera.length = 0;
  mkdirSync(FRAMES, { recursive: true });
  await story(page, "flow");
  const compose = page.locator('[data-action="compose"]');
  await expect(compose).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.body.dataset.shipMoment).then(async (m) => m ?? (await page.waitForFunction(() => document.body.dataset.shipMoment === "ready")));
  await page.evaluate((html) => document.body.insertAdjacentHTML("beforeend", html), LIGHTS + POINTER);
  await settle(page);

  // Chrome's screencast, every frame as it is painted, with when.
  const cdp = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  cdp.on("Page.screencastFrame", (frame) => {
    const file = join(FRAMES, `f${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
  });
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: 2880,
    maxHeight: 1800,
    everyNthFrame: 1,
  });
  await page.waitForTimeout(1200);

  // The model menu first: Full access ticked, which is how the thread ships.
  const chip = page.locator('[data-action="model"]');
  const chipAt = (await chip.boundingBox())!;
  cam(1.4, chipAt.x, chipAt.y - 230);
  await press(page, chip);
  await expect(page.locator('[data-action="access-full"]')).toHaveAttribute("aria-checked", "true");
  await page.waitForTimeout(2600);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  // The operator types the ask (the sample's own words) and sends it.
  const ask = await page.evaluate(() => (window as unknown as { __shipAsk: string }).__shipAsk);
  const composeAt = (await compose.boundingBox())!;
  cam(1.5, composeAt.x + composeAt.width / 2, composeAt.y + composeAt.height / 2 - 60);
  await press(page, compose);
  await page.keyboard.type(ask, { delay: 26 });
  await page.waitForTimeout(500);
  await press(page, page.locator('[data-action="send"]'), false);
  await compose.fill("");
  await compose.blur();
  await page.evaluate(() => (window as unknown as { __shipGo: (gate: string) => void }).__shipGo("ask"));
  await page.mouse.move(1500, 520);
  await page.evaluate(() => (document.querySelector<HTMLElement>("[data-ship-pointer]")!.style.transform = "translate(1180px, 600px)"));

  // Pushed, checked, reviewed, fixed and merged with no card; then the deploy card.
  await follow(page, "deploy");
  const deploy = page.getByRole("button", { name: "Deploy", exact: true });
  await expect(deploy).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(1600);
  await press(page, deploy);
  await follow(page, "live");
  // The chat was held on the Landed card for the release: back down to the summary.
  const latest = page.locator('[data-action="jump-to-latest"]');
  if (await latest.isVisible().catch(() => false)) await press(page, latest).catch(() => {});
  await openLatestWork(page).catch(() => {});
  await page.mouse.move(1439, 899);
  await page.evaluate(() => (document.querySelector<HTMLElement>("[data-ship-pointer]")!.style.opacity = "0"));
  await page.waitForTimeout(3600);
  // Back out to the whole window to end on, the poster's view.
  cam(1);
  await page.waitForTimeout(3000);
  await cdp.send("Page.stopScreencast");
  expect(frames.length).toBeGreaterThan(60);

  // Each frame held until the next one came: ffmpeg's concat list, then H.264 and VP9.
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, (frames[i + 1]?.at ?? f.at + 0.04) - f.at).toFixed(4)}`).join("\n");
  writeFileSync(join(FRAMES, "list.txt"), `${list}\nfile '${frames.at(-1)!.file}'\n`);
  // The camera from the screencast's 2x frames, so a push in stays sharp.
  const scale = `fps=30,${zoompan(frames[0].at, 30, "1920x1200")},format=yuv420p`;
  writeFileSync(join(FRAMES, "camera.json"), JSON.stringify({ start: frames[0].at, camera }, null, 1));
  const ffmpeg = (args: string[]) => {
    const run = spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(FRAMES, "list.txt"), ...args], { stdio: "inherit" });
    expect(run.status).toBe(0);
  };
  ffmpeg(["-vf", scale, "-c:v", "libx264", "-preset", "slow", "-crf", "24", "-movflags", "+faststart", join(STILLS, "ship-flow.mp4")]);
  ffmpeg(["-vf", scale, "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-row-mt", "1", "-deadline", "good", join(STILLS, "ship-flow.webm")]);
  // The poster: the deck at its fullest, both requests merged and the summary in.
  spawnSync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", "-i", frames.at(-1)!.file, "-vf", "scale=1920:1200:flags=lanczos", "-q:v", "3", join(STILLS, "ship-flow-poster.jpg")], {
    stdio: "inherit",
  });
});
