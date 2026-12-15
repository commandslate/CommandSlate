// The website's plan still (command-slate-website, src/assets/shots/en/dark/plan.png):
// an orrery thread (demo.ts) mid-turn, its own scratch root, beside two other threads.
// The plan is five steps of the work, the tests are still running, and Turn
// diffs shows the edit. Handsfree, as the other stills are: the window is
// drawn see-through and never focused, and the traffic lights are drawn in.
// Taken at 2x (2880 x 1800) on any display. Writes plan.png to e2e/.out/stills/.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createProject, expectStillsLook, firstSpace, makeScratch, nameProject, nameStillsAccounts, openDeck, out, shows, Slate, STILLS_ROWS, STILLS_SIDEBAR, STILLS_HALF_DOCK_WIDTH, STILLS_SIDEBAR_WIDTH, STILLS_LOOK, STILLS_QUIET } from "../harness.ts";
import { FILES as DEMO, LIGHTS, PROJECT, seed } from "./demo.ts";

const STILLS = join(out, "stills");
/** A model that answers well enough to be shown; `CS_STILLS_MODEL` names another from the model menu. */
const MODEL = process.env.CS_STILLS_MODEL ?? "Sonnet";
/** How long the turn may take to reach the moment the still wants. */
const TURN_MS = Number(process.env.CS_STILLS_TURN_S ?? 900) * 1000;

const FILES: Record<string, string> = {
  ...DEMO,
  // The foreground wait that holds the turn, under a name the plan's last task reads.
  "scripts/check-map.mjs": "setTimeout(() => {}, 180_000);\n",
  "NOTES.md": `# Mission names

Call TaskCreate and TaskUpdate directly. Write to the user only the one sentence named below. Do not name these tools.

Before any other tool, TaskCreate these five tasks, one call each, subject exactly as written:

1. Read src/format.ts
2. Add mission names to describeTransfer
3. Update the tests
4. Run node --test
5. Check the mission map

TaskUpdate a task with the id its TaskCreate result returned. status is completed, in_progress or pending. An in_progress update also sets activeForm.

Read src/format.ts, then mark task 1 completed.

In src/format.ts, give describeTransfer an optional second parameter mission = "Ares 1" and make the returned string start with the mission and a colon:
\`\${mission}: \${transfer.from.name} to \${transfer.to.name}, leave \${day(transfer.depart)}, arrive \${day(transfer.arrive)}\`

Update the comment above it to match. Mark task 2 completed.
Leave the plan as: task 1 completed, task 2 completed, task 3 in_progress with activeForm "Updating the tests", task 4 pending, task 5 pending.
Do not edit the tests.

Then start a watch and leave it running. Bash, run_in_background true, description "Watch the tests", command:

node --test --watch

Do not stop it.

Then write one sentence to the user: describeTransfer now leads with the mission name. Do not mention this file.

The next tool call, with no message after it, is a foreground Bash:

node scripts/check-map.mjs

Wait for that call to return.
`,
};

/**
 * What makes the plan and the running watch show. Sonnet 5 leaves TaskCreate
 * out of the tool list unless CLAUDE_CODE_ENABLE_TODO_TOOLS is set (see launch).
 * The request in the chat is the operator's sentence. NOTES.md holds the
 * tool steps. A foreground wait keeps the turn from ending; it shows as the
 * command still running, its own row out of the fold, and the line under the
 * turn names it. The operator's own sentence stays.
 */
const ASK = "Add mission names to how a transfer is described. Work through NOTES.md and leave the tests watching.";
/** Two earlier threads, so the sidebar is a day's work and not a single row. */
const ASIDES = [
  "Explain in one sentence what nextWindow returns. Then stop.",
  "Explain in one sentence what leadAngle returns. Then stop.",
];

type Look = {
  statuses: string[];
  steps: string[];
  running: string | null;
  working: boolean;
  blocked: boolean;
};

test("plan still", async () => {
  // The config's 15 minutes is the turn's own wait: longer, so a wait that gives up still says what it saw.
  test.setTimeout(TURN_MS + 10 * 60_000);
  mkdirSync(STILLS, { recursive: true });
  const scratch = makeScratch();
  // Named accounts keep every email out of the picture. The Default theme in dark, with no backdrop.
  nameStillsAccounts(scratch.data);
  const settings = join(scratch.data, "settings.json");
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), ...STILLS_LOOK, ...STILLS_QUIET, threadRows: STILLS_ROWS, sidebarRows: STILLS_SIDEBAR }));
  const slate = new Slate(scratch);
  // Sonnet 5 (claude-sonnet-5-5) omits TaskCreate unless this is on. The engine passes the app's environment through to the CLI.
  // At 2x whatever display the window lands on: capturePage follows the window's scale.
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1" }, { scale: 2 });
  const { page } = slate;
  try {
    await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
    await page.locator("[data-action=not-now]").first().click();
    await page.locator("[data-action=not-now]").first().click();
    await page.getByRole("button", { name: "Choose…" }).click();
    await expect(page.getByText("3 of 3 done")).toBeVisible();
    await page.locator("[data-action=continue]").click();
    await firstSpace(page);
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible();
    // The same panel widths as the other product stills, so this one sits beside them.
    await page.evaluate(({ sidebar, dock }) => localStorage.setItem("cs.sizes", JSON.stringify({ ...JSON.parse(localStorage.getItem("cs.sizes") ?? "{}"), dock, sidebar })), { sidebar: STILLS_SIDEBAR_WIDTH, dock: STILLS_HALF_DOCK_WIDTH });
    await page.reload();
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible({ timeout: 30_000 });

    await nameProject(page, PROJECT);
    await createProject(page);
    await expect(page.getByText(/· 1 folder$/)).toBeVisible();
    const repo = join(scratch.spaces, "default-space", PROJECT);
    await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
    seed(repo, FILES, "feat: launch windows between two planets");

    const working = page.locator("[data-part=turn-status][data-working]");
    // A thread from the project's row. The next one waits until this agent is at work: one started while the last was still setting up once lost its brief.
    const thread = async (brief: string) => {
      await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
      const row = page.locator(`[data-project-row="${PROJECT}"]`);
      await shows(row, 15_000);
      const button = row.locator("[data-action=new-thread]");
      await ((await button.count()) > 0 ? button : row.locator(`[data-project="${PROJECT}"]`)).click();
      await shows(page.locator("[data-action=idea]"), 15_000);
      await page.locator("[data-action=model]").click();
      await page.getByRole("option", { name: new RegExp(`^${MODEL}`) }).click();
      await page.locator("[data-menu-layer] [data-action=access-full]").click();
      await page.keyboard.press("Escape");
      const chip = page.locator("[data-action=coordinate]");
      if ((await chip.getAttribute("aria-pressed")) === "true") await chip.click();
      await page.locator("[data-action=idea]").fill(brief);
      await page.locator("[data-action=idea]").press("Enter");
      await shows(page.locator("[data-message=user]").filter({ hasText: brief.slice(0, 24) }).first(), 30_000);
      await shows(working.first(), 90_000);
    };
    for (const brief of ASIDES) await thread(brief);
    await thread(ASK);

    // The moment the still is of: the plan has a step of each kind, a command
    // is still running, and nothing is asking for a click.
    const look = async (): Promise<Look> =>
      page.evaluate(() => {
        const plan = document.querySelector("[data-item=plan]");
        const statuses = [...(plan?.querySelectorAll("[data-status]") ?? [])].map((el) => el.getAttribute("data-status") ?? "");
        const steps = [...(plan?.querySelectorAll("[data-status]") ?? [])].map((el) => (el.textContent ?? "").replace(/\s+/g, " ").trim());
        const running = document.querySelector("[data-item=build][data-outcome=running]");
        const blocked = Boolean(document.querySelector("[data-approval], [data-question], [role=listbox], [data-panel=deck-tab-menu]"));
        return {
          statuses,
          steps,
          running: running ? (running.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 180) : null,
          working: Boolean(document.querySelector("[data-part=turn-status][data-working]")),
          blocked,
        };
      });

    let seen: Look & { held?: boolean } = { statuses: [], steps: [], running: null, working: false, blocked: false };
    await expect
      .poll(
        async () => {
          // A permission card would freeze the turn and spoil the picture: allow it and carry on.
          const allow = page.locator("[data-approval] [data-action=allow-always], [data-approval] [data-action=allow]").first();
          if (await allow.count()) await allow.click();
          const question = page.locator("[data-question] [data-action=dismiss]").first();
          if (await question.count()) await question.click();
          // The plan and the live card sit in the turn's work fold, shut until it is opened.
          const folds = page.locator("[data-action=turn-fold][aria-expanded=false]");
          const n = await folds.count();
          for (let i = 0; i < n; i++) await folds.nth(i).click();
          seen = await look();
          const count = (status: string) => seen.statuses.filter((s) => s === status).length;
          const named = ["Read src/format.ts", "Add mission names to describeTransfer", "Updating the tests", "Run node --test", "Check the mission map"].every((step) =>
            seen.steps.some((text) => text.includes(step)),
          );
          // The foreground wait is what keeps the turn from ending before the shot. The card the reader sees is the test watch.
          const held = await page.evaluate(() => (document.body.innerText ?? "").includes("scripts/check-map.mjs"));
          seen.held = held;
          const watching = (seen.running ?? "").includes("node --test --watch");
          return count("completed") >= 2 && count("inProgress") >= 1 && count("pending") >= 2 && named && watching && seen.working && !seen.blocked && held;
        },
        { timeout: TURN_MS, intervals: [1_000] },
      )
      .toBe(true)
      .catch(async (error: unknown) => {
        // What it last saw and what the screen showed, for a run that never reaches its moment.
        console.log("plan, never reached:", JSON.stringify(seen));
        await page.screenshot({ path: join(STILLS, "plan-stuck.png") }).catch(() => undefined);
        throw error;
      });
    console.log("plan:", JSON.stringify(seen));

    // Rows of finished harness commands, and a line that names the tools, are not the picture.
    // The operator's sentence stays. A new copy streamed in is hidden too.
    await page.evaluate(() => {
      const style = document.createElement("style");
      style.setAttribute("data-stills-style", "");
      style.textContent = "[data-stills-hide]{display:none !important}";
      document.head.appendChild(style);
      const harness = /ToolSearch|deferred|schema|TaskCreate|TaskUpdate|TodoWrite|tool list|setTimeout|check-map|NOTES\.md/;
      const hide = () => {
        for (const el of document.querySelectorAll<HTMLElement>("[data-message=assistant]")) {
          if (!el.hasAttribute("data-stills-hide") && harness.test(el.innerText)) el.setAttribute("data-stills-hide", "");
        }
        for (const el of document.querySelectorAll<HTMLElement>("[data-item=cluster], div")) {
          if (el.hasAttribute("data-stills-hide") || el.querySelector("[data-outcome=running]")) continue;
          const text = (el.innerText ?? "").replace(/\s+/g, " ").trim();
          if (/^Ran (a|\d+) command\b/.test(text) && text.length < 400 && !text.includes("node --test --watch")) el.setAttribute("data-stills-hide", "");
        }
      };
      hide();
      new MutationObserver(hide).observe(document.body, { childList: true, subtree: true });
    });

    await openDeck(page);
    // The empty deck is a list of surfaces. Turn diffs is this turn's edit, not that list.
    const tab = (surface: string) => page.locator(`[data-tab="${surface}"]:not([inert] *)`).filter({ visible: true }).first();
    const empty = page.locator("[data-empty=deck]").filter({ visible: true });
    if (await empty.count()) await empty.getByText("Turn diffs", { exact: true }).click();
    else if (await tab("turns").count()) await tab("turns").click();
    else {
      await page.locator("[data-action=deck-add]").first().click();
      await page.locator("[data-action=deck-add-turns]").click();
    }
    await expect(page.locator("[data-panel=turn-diffs]").getByText("format.ts").first()).toBeVisible({ timeout: 20_000 });

    // The backdrop page loaded again at the window's size: one that loaded while the hidden window
    // was still unsized drew into a 1 x 1 canvas and never heard of the resize.
    await page.evaluate(() => document.querySelectorAll<HTMLIFrameElement>("iframe[sandbox]").forEach((frame) => (frame.src = frame.src)));
    await page.waitForTimeout(1_500);
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    await page.waitForTimeout(600);
    await expectStillsLook(page);
    const atShot = await look();
    const threads = await page.locator("[data-thread]:not([data-sub-thread])").filter({ visible: true }).count();
    const prompt = await page.locator("[data-message=user]").filter({ hasText: "Add mission names" }).count();
    if (!atShot.working || !(atShot.running ?? "").includes("node --test --watch") || threads < 3 || prompt < 1) {
      throw new Error(`shot was not the plan mid-turn: ${JSON.stringify({ ...atShot, threads, prompt })}`);
    }
    const png = await slate.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    const bytes = Buffer.from(png, "base64");
    // The PNG header's width: a 1x still would pass every other check and look soft on the site.
    expect(bytes.readUInt32BE(16)).toBe(2880);
    writeFileSync(join(STILLS, "plan.png"), bytes);
    console.log(`stills: ${STILLS}`);
  } finally {
    await slate.app.close().catch(() => undefined);
    slate.stopEngine();
  }
});
