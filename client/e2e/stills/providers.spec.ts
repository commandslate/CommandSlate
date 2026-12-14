// The website's providers still (command-slate-website, src/assets/shots/en/dark/providers.png):
// the real app on a scratch data root of its own and real agents on a small demo repo, with
// named accounts, on the Default theme in dark (STILLS_LOOK). Three threads at once, one on each
// agent the app runs (Claude Code, OpenAI Codex and xAI Grok), each picked from the new
// thread's model chip, so the sidebar shows each with its agent's mark; one is left open on
// its finished turn, its chip naming its agent and model.
//
// Handsfree, as website.spec.ts: the window is drawn but never focused, and the traffic
// lights macOS would draw are drawn into the still. Writes providers.png to e2e/.out/stills/.
//
// CS_STILLS_OPEN names the agent whose thread is shown open (codex by default);
// CS_STILLS_MODEL, CS_STILLS_CODEX_MODEL and CS_STILLS_GROK_MODEL name a model from each
// agent's list (by default Sonnet, and the first listed for the other two).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createProject, expectStillsLook, firstSpace, makeScratch, nameProject, nameStillsAccounts, openDeck, out, shows, Slate, STILLS_ROWS, STILLS_SIDEBAR, STILLS_DOCK_WIDTH, STILLS_SIDEBAR_WIDTH, STILLS_LOOK, STILLS_QUIET } from "../harness.ts";
import { FILES, LIGHTS, PROJECT, seed } from "./demo.ts";

const STILLS = join(out, "stills");
const TURN_MS = Number(process.env.CS_STILLS_TURN_S ?? 900) * 1000;

/** Each agent, the model picked on it (a pattern for the model list; none takes the first listed) and its brief. */
const AGENTS: { id: string; model?: string; brief: string }[] = [
  {
    id: "claude",
    model: process.env.CS_STILLS_MODEL ?? "Sonnet",
    brief: "Add a Usage section to README.md in orrery showing nextWindow and describeTransfer with a short example. Do not commit. End with a short table of what changed.",
  },
  {
    id: "codex",
    model: process.env.CS_STILLS_CODEX_MODEL,
    brief: "Add a test to test/transfer.test.ts in orrery that leadAngle from Earth to Mars is about 44 degrees, then run node --test. Do not make a plan and do not commit. End with a short table of the tests and their results.",
  },
  {
    id: "grok",
    model: process.env.CS_STILLS_GROK_MODEL,
    brief: "Add test/format.test.ts in orrery with tests for describeTransfer covering Earth to Mars and Earth to Venus, then run node --test. Do not commit. End with a short table of the tests and their results.",
  },
];
const OPEN = process.env.CS_STILLS_OPEN ?? "codex";

test("providers still", async () => {
  mkdirSync(STILLS, { recursive: true });
  // A scratch root of its own, beside the other stills' runs.
  const scratch = makeScratch();
  nameStillsAccounts(scratch.data);
  const settings = join(scratch.data, "settings.json");
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), ...STILLS_LOOK, ...STILLS_QUIET, threadRows: STILLS_ROWS, sidebarRows: STILLS_SIDEBAR }));
  const slate = new Slate(scratch);
  // At 2x whatever screen the run is on, so the still is 2880 x 1800 for the site's retina layouts.
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1" }, { scale: 2 });
  const { page } = slate;
  const still = async (name: string) => {
    await page.evaluate(() => document.querySelectorAll<HTMLIFrameElement>("iframe[sandbox]").forEach((frame) => (frame.src = frame.src)));
    await page.waitForTimeout(2_000);
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    await page.waitForTimeout(800);
    await expectStillsLook(page);
    const png = await slate.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    const bytes = Buffer.from(png, "base64");
    // The PNG's width, from its header: a 1x still is refused, not shipped.
    expect(bytes.readUInt32BE(16)).toBe(2880);
    writeFileSync(join(STILLS, `${name}.png`), bytes);
    await page.evaluate(() => document.querySelector("[data-stills-lights]")?.remove());
  };
  const tab = (surface: string) => page.locator(`[data-tab="${surface}"]:not([inert] *)`).filter({ visible: true }).first();
  try {
    // Onboarding, as the thread suite does it.
    await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
    await page.locator("[data-action=not-now]").first().click();
    await page.locator("[data-action=not-now]").first().click();
    await page.getByRole("button", { name: "Choose…" }).click();
    await expect(page.getByText("3 of 3 done")).toBeVisible();
    await page.locator("[data-action=continue]").click();
    await firstSpace(page);
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible();
    await page.evaluate(({ sidebar, dock }) => localStorage.setItem("cs.sizes", JSON.stringify({ ...JSON.parse(localStorage.getItem("cs.sizes") ?? "{}"), dock, sidebar })), { sidebar: STILLS_SIDEBAR_WIDTH, dock: STILLS_DOCK_WIDTH });
    await page.reload();
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible({ timeout: 30_000 });

    // The demo repo, with a first commit to cut worktrees from, by its own author.
    await nameProject(page, PROJECT);
    await createProject(page);
    await expect(page.getByText(/· 1 folder$/)).toBeVisible();
    const repo = join(scratch.spaces, "default-space", PROJECT);
    await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
    seed(repo, FILES, "feat: launch windows between two planets");

    const working = page.locator("[data-part=turn-status][data-working]");
    const panel = page.locator("[role=listbox]").filter({ visible: true });
    /** Opens the chip's panel on [agent]'s tab and picks [model] there, or its first model. */
    const pickModel = async (agent: string, model?: string) => {
      await page.locator("[data-action=model]").click();
      await page.locator(`[data-tab="${agent}"]`).filter({ visible: true }).click();
      const options = panel.locator(`[role=option][data-agent="${agent}"]`);
      await (model ? options.filter({ hasText: new RegExp(`^${model}`, "i") }) : options).first().click();
      // A model on another agent closes the panel; one on the same agent leaves it open.
      if (await panel.count()) await page.keyboard.press("Escape");
    };
    /** A thread from the project's row on [agent], briefed with [brief]. Hands back its id, the newest top-level thread on disk. */
    const thread = async (agent: string, model: string | undefined, brief: string): Promise<string> => {
      const before = new Set(slate.threadsOnDisk().map((t) => t.id));
      await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
      const row = page.locator(`[data-project-row="${PROJECT}"]`);
      await shows(row, 15_000);
      const button = row.locator("[data-action=new-thread]");
      await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
      await shows(page.locator("[data-action=idea]"), 15_000);
      await pickModel(agent, model);
      // Full access, which is the workspace's: asked and confirmed once.
      await page.locator("[data-action=model]").click();
      const full = page.locator("[data-menu-layer] [data-action=access-full]");
      if ((await full.getAttribute("aria-checked")) !== "true") {
        await full.click();
        await page.locator("[data-action=confirm]").click();
      } else await page.keyboard.press("Escape");
      // The app's tooltip layer moves a title into data-tip as soon as it is drawn.
      await expect(page.locator("[data-action=model]")).toHaveAttribute("data-tip", new RegExp(agent, "i"));
      await page.locator("[data-action=idea]").fill(brief);
      const chip = page.locator("[data-action=coordinate]");
      if ((await chip.getAttribute("aria-pressed")) === "true") await chip.click();
      await page.locator("[data-action=idea]").press("Enter");
      await shows(page.locator("[data-message=user]").filter({ hasText: brief.slice(0, 24) }).first(), 30_000);
      await shows(working.first(), 90_000);
      let id = "";
      await expect.poll(() => (id = slate.threadsOnDisk().find((t) => !t.parentId && !before.has(t.id))?.id ?? "")).not.toBe("");
      return id;
    };
    const open = async (id: string) => {
      await page.locator(`[data-thread="${id}"]:not([data-sub-thread])`).filter({ visible: true }).first().click();
      await page.waitForTimeout(1_500);
    };
    /** Until the open thread has answered with its closing table and stayed quiet a while. */
    const finished = async (timeout = TURN_MS) => {
      let quietSince = 0;
      await expect
        .poll(
          async () => {
            const lastIsAnswer = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].at(-1)?.getAttribute("data-message") === "assistant");
            const tabled = (await page.locator("[data-message=assistant] table").count()) > 0;
            const queued = await page.locator("[data-panel=queue-box]").filter({ visible: true }).count();
            const quiet = (await working.count()) === 0 && lastIsAnswer && tabled && queued === 0;
            quietSince = quiet ? quietSince || Date.now() : 0;
            return quiet && Date.now() - quietSince > 10_000;
          },
          { timeout, intervals: [3_000] },
        )
        .toBe(true);
    };

    // One thread on each agent, all at once; the one to show is started last.
    const order = [...AGENTS.filter((a) => a.id !== OPEN), ...AGENTS.filter((a) => a.id === OPEN)];
    const ids: Record<string, string> = {};
    for (const agent of order) ids[agent.id] = await thread(agent.id, agent.model, agent.brief);
    for (const agent of order) {
      await open(ids[agent.id]!);
      await finished();
    }
    // Each thread is on its own agent, whose mark its row carries.
    for (const agent of AGENTS) {
      expect(slate.threadsOnDisk().find((t) => t.id === ids[agent.id])?.provider).toBe(agent.id);
      await expect(page.locator(`[data-thread="${ids[agent.id]}"] [data-mark="${agent.id}"]`).first()).toBeVisible();
    }

    // providers: the three threads in the sidebar, the open one's finished turn beside its Turn diffs.
    await open(ids[OPEN]!);
    await openDeck(page);
    const empty = page.locator("[data-empty=deck]").filter({ visible: true });
    if (await empty.count()) await empty.getByText(/^Turn diffs$/i).click();
    else if (await tab("turns").count()) await tab("turns").click();
    else {
      await page.locator("[data-action=deck-add]").first().click();
      await page.locator("[data-action=deck-add-turns]").click();
    }
    await page.mouse.move(720, 450);
    await page.waitForTimeout(3_000);
    await still("providers");
    console.log(`stills: ${STILLS}`);
  } finally {
    await slate.app.close().catch(() => undefined);
    slate.stopEngine();
  }
});
