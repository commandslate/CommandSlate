// The website's product stills (command-slate-website, src/assets/shots/en/dark):
// the real app on a scratch data root and real agents on a small demo repo,
// with real tokens and named accounts, on the Default theme in dark (STILLS_LOOK).
// The demo repo is orrery (demo.ts): launch windows between two planets.
// Three threads run at once: one makes a mission map it opens in the Browser (the
// hero, with the deck split); one coordinates three sub-threads and gathers their branches; one
// runs a Claude Code workflow of reviewers and a checker.
//
// Handsfree: the window is drawn but see-through, out of the Dock and never
// focused (CS_DESKTOP_HANDSFREE), so a run never takes the Mac from the
// person at it. The traffic lights macOS would draw are drawn into each
// still at their place and size. Taken at 2x (2880 x 1800) on any display.
// Writes hero.png, coordinate.png and
// workflows.png to e2e/.out/stills/, to copy into the website.
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { createProject, expectStillsLook, firstSpace, makeScratch, nameProject, nameStillsAccounts, openDeck, out, pickModel, shows, Slate, STILLS_ROWS, STILLS_SIDEBAR, STILLS_THIRD_DOCK_WIDTH, STILLS_SIDEBAR_WIDTH, STILLS_LOOK, STILLS_QUIET } from "../harness.ts";
import { ATLAS_ICON, FIELD_NOTES_ICON, LEDGER_ICON, ORBITAL_ICON, STARFALL_ICON } from "../../.storybook/samples/projectIcons.ts";
import { FILES, LIGHTS, PROJECT, seed } from "./demo.ts";

const STILLS = join(out, "stills");
/** A model that answers well enough to be shown; `CS_STILLS_MODEL` names another from the model menu. */
const MODEL = process.env.CS_STILLS_MODEL ?? "Sonnet";
/** The threads run at once and a coordinator waits on its sub-threads, so each gets longer than the thread suite's turn. */
const TURN_MS = Number(process.env.CS_STILLS_TURN_S ?? 900) * 1000;

/** The space every thread runs in, and the others on the rail beside it: spaces.spec.ts's five. */
const SPACE = { name: "Orbital Labs", icon: ORBITAL_ICON };
const OTHER_SPACES = [
  { name: "Starfall", icon: STARFALL_ICON },
  { name: "Ledger", icon: LEDGER_ICON },
  { name: "Field Notes", icon: FIELD_NOTES_ICON },
  { name: "Atlas Maps", icon: ATLAS_ICON },
];
/** A space's folder, as the engine names it. */
const slug = (name: string) => name.toLowerCase().replaceAll(" ", "-");

/** Two more small repos beside the demo one, so the sidebar reads as a person's working day across projects. */
const OTHER_PROJECTS: Record<string, Record<string, string>> = {
  "probe-feed": {
    "README.md": "# probe-feed\n\nReads the probes' telemetry CSV feed: one reading a line.\n\n```sh\nnode --test\n```\n",
    "package.json": JSON.stringify({ name: "probe-feed", version: "0.1.0", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
    "src/feed.ts": `export type Reading = { probe: string; at: Date; busVolts: number };

/** The feed's lines, blank ones and the header skipped. */
export function lines(feed: string): string[] {
  return feed
    .split("\\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("probe,"));
}
`,
  },
  "mission-control": {
    "README.md": "# mission-control\n\nThe launch director's web app: pads, launches and the window panel.\n",
    "package.json": JSON.stringify({ name: "mission-control", version: "1.4.2", type: "module", scripts: { test: "node --test" } }, null, 2) + "\n",
    "src/pads.ts": `export type Pad = { id: string; maxHeightM: number; rocket?: string };

/** The free pads that take a rocket, smallest first. */
export function freePads(pads: Pad[], heightM: number): Pad[] {
  return pads.filter((p) => !p.rocket && p.maxHeightM >= heightM).sort((a, b) => a.maxHeightM - b.maxHeightM);
}
`,
    "src/launches.ts": `export type Launch = { rocket: string; liftoff: Date; heightM: number };

/** Today's launches, earliest first. */
export function launchesOn(day: Date, launches: Launch[]): Launch[] {
  const key = day.toISOString().slice(0, 10);
  return launches.filter((l) => l.liftoff.toISOString().slice(0, 10) === key).sort((a, b) => a.liftoff.getTime() - b.liftoff.getTime());
}
`,
  },
};

/**
 * Quick threads that finish while the three big ones run: the sidebar's Recent, Pinned and Needs you rows.
 * Each on another agent's first model, so the sidebar is not all Claude; the Needs you one on Codex, which
 * reaches the app's set_thread_state tool.
 */
const QUICK: { agent: string; project: string; brief: string }[] = [
  { agent: "antigravity", project: PROJECT, brief: "Add CHANGELOG.md with a 0.3.0 entry for nextWindow and describeTransfer. Commit it. End with one line." },
  { agent: "grok", project: "probe-feed", brief: "Add parseReading(line) to src/feed.ts for lines like \"V2,2026-12-01T06:00:00Z,28.4\" and a test for it in test/feed.test.ts. Run node --test and commit. End with a short table." },
  {
    agent: "codex",
    project: "mission-control",
    brief: "freePads in src/pads.ts ignores a pad booked for later today. I have not decided whether it should. Put the two options in two short lines, change nothing, then file this thread as needs_you with set_thread_state and stop.",
  },
];

/** The rough idea the Scoper turns into a thread it proposes: the sidebar's Team row. */
// Concrete enough to scope without questions: mission-control's window panel exists, orrery's
// nextWindow gives the date. Pointing at "orrery's web page" (there is none) made it ask instead.
const SCOPE_IDEA =
  "mission-control's window panel should count down the days to the next Earth to Mars launch window, using orrery's nextWindow";
/** The reply if the Scoper asks before proposing. */
const SCOPE_ANSWER = "Go with your recommendations and propose the thread.";

/** Started just before the stills so it is still at work in them: the sidebar's Working row. On Grok. */
const BUSY = {
  agent: "grok",
  project: "mission-control",
  brief: "Add a pad planner to mission-control: src/planner.ts that assigns today's launches (launchesOn) to free pads (freePads) by liftoff time, with tests in test/planner.test.ts covering every pad taken, a rocket too tall for every pad and two launches at once, and a Planner section in README.md. Run node --test and commit.",
};

/** The hero's thread: a page in the Browser, on the Default theme. */
const ASK = [
  "Make web/index.html in orrery: a mission map of the Earth to Mars launch window that nextWindow finds after 1 January 2026, on a canvas, dark with a few faint stars. Draw the Sun with a glow, the orbits of Mercury, Venus, Earth and Mars as thin rings, each planet where it is on launch day in its own colour with its name beside it, Mars again where it is on arrival, and the transfer as a bright arc from Earth at launch to Mars at arrival with a probe flying it on a loop and leaving a fading trail.",
  "The whole page fits a 560 x 380 px pane without scrolling: the map centred and as large as fits, a small title top left, and under the title one line worded as describeTransfer words it and one with the days in flight. No two labels overlap, and none runs off the page.",
  "Serve web/ on your thread's own port and open it in my Browser last, so it is what I see, sized to 560 x 380. Take a screenshot of it there and fix any label that overlaps or is cut off before you finish. Do not save a theme or a backdrop.",
  "Do not commit. End with a short table.",
].join("\n");

/** A coordinator and the three sub-threads it starts, nested under it in the sidebar. */
const COORDINATE = [
  "Coordinate three sub-threads on Claude Code with the model haiku, one job each, each committing on its own branch and reporting back:",
  "1. A Usage section in README.md showing nextWindow and describeTransfer with a short example.",
  "2. A test that leadAngle from Earth to Mars is about 44 degrees.",
  "3. Tests for describeTransfer covering Earth to Mars and Earth to Venus.",
  "Do not do their work yourself. When all three have reported, gather their branches into yours, run node --test, and end with a short table of what each did.",
].join("\n");

/** A Claude Code workflow: reviewers in parallel, then a check of what they found. */
const WORKFLOW = [
  "Use a workflow to review src/planets.ts and src/transfer.ts: three reviewers in parallel on haiku (dates before the epoch and angles that wrap at 360; the same planet twice and planets that never line up; the API's names and docs), then one agent that checks each finding against the code and keeps only the real ones.",
  "Change nothing. End with the confirmed findings as a short table.",
].join("\n");

test("website stills", async () => {
  // The config's 15 minutes is one turn: this waits on three threads and a coordinator's sub-threads, then lets each settle.
  test.setTimeout(TURN_MS * 2 + 30 * 60_000);
  // Only this spec's own stills: the folder is shared with providers.spec.ts and plan.spec.ts.
  mkdirSync(STILLS, { recursive: true });
  for (const name of ["hero", "coordinate", "workflows", "stuck"]) rmSync(join(STILLS, `${name}.png`), { force: true });
  const scratch = makeScratch();
  // Named accounts keep every email out of the pictures. The Default theme in dark, with no backdrop, the Detailed thread rows and the sidebar's Team row.
  nameStillsAccounts(scratch.data);
  const settings = join(scratch.data, "settings.json");
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), ...STILLS_LOOK, ...STILLS_QUIET, threadRows: STILLS_ROWS, sidebarRows: STILLS_SIDEBAR }));
  const slate = new Slate(scratch);
  // At 2x whatever display the window lands on: the website shows the hero up to 1200 px wide, soft at 1x on Retina.
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1" }, { scale: 2 });
  const { page } = slate;
  const still = async (name: string) => {
    // The backdrop page loaded again at the window's size: one that loaded while the hidden window
    // was still unsized drew into a 1 x 1 canvas and never heard of the resize.
    await page.evaluate(() => document.querySelectorAll<HTMLIFrameElement>("iframe[sandbox]").forEach((frame) => (frame.src = frame.src)));
    await page.waitForTimeout(2_000);
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    // A chat scrolled off its foot offers "Jump to latest" over its middle: not part of the picture.
    await page.addStyleTag({ content: "[data-action=jump-to-latest] { display: none !important; }" });
    await page.waitForTimeout(800);
    await expectStillsLook(page);
    // The window's own picture, with the Browser's page and the backdrop composited in.
    const png = await slate.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    const bytes = Buffer.from(png, "base64");
    // The PNG header's width: a 1x still would pass every other check and look soft on the site.
    expect(bytes.readUInt32BE(16), `${name}.png width`).toBe(2880);
    writeFileSync(join(STILLS, `${name}.png`), bytes);
    await page.evaluate(() => document.querySelector("[data-stills-lights]")?.remove());
  };
  /** What the screen showed when a wait gave up, for a run that never gets to its stills. */
  const stuck = () => page.screenshot({ path: join(STILLS, "stuck.png") }).catch(() => undefined);
  /** A deck tab as shown, not its unseen measuring copy. */
  // A Browser page's tab is its own surface, browser:tab-<n> (layout.ts), so "browser" matches those too.
  const tab = (surface: string) => {
    const match = surface === "browser" ? `[data-tab="browser"], [data-tab^="browser:"]` : `[data-tab="${surface}"]`;
    return page.locator(match).and(page.locator(":not([inert] *)")).filter({ visible: true }).first();
  };
  try {
    // Onboarding, as the thread suite does it.
    await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
    await page.locator("[data-action=not-now]").first().click();
    await page.locator("[data-action=not-now]").first().click();
    await page.getByRole("button", { name: "Choose…" }).click();
    await expect(page.getByText("3 of 3 done")).toBeVisible();
    await page.locator("[data-action=continue]").click();
    await firstSpace(page, SPACE.name);
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible();
    // The deck at a third of the window, so the Browser and the work beside the chat read at a glance.
    await page.evaluate(({ sidebar, dock }) => localStorage.setItem("cs.sizes", JSON.stringify({ ...JSON.parse(localStorage.getItem("cs.sizes") ?? "{}"), dock, sidebar })), { sidebar: STILLS_SIDEBAR_WIDTH, dock: STILLS_THIRD_DOCK_WIDTH });
    // The graph open under Source control, for coordinate.
    await page.evaluate(() => localStorage.setItem("cs.scGraph", JSON.stringify({ collapsed: false, fraction: 0.58 })));
    // Each space's own icon, kept where the engine keeps one (workspace_icon.rs): read by the reload.
    for (const { name } of OTHER_SPACES) await firstSpace(page, name);
    const kept = join(scratch.data, "workspaces");
    for (const { name, icon } of [SPACE, ...OTHER_SPACES]) {
      const dir = readdirSync(kept).find((d) => d.startsWith(slug(name)));
      expect(dir, `${name}'s workspace folder`).toBeTruthy();
      writeFileSync(join(kept, dir!, "icon.svg"), icon);
    }
    await page.reload();
    await expect(page.locator("aside [data-action=rail-space] [data-icon]")).toHaveCount(1 + OTHER_SPACES.length, { timeout: 30_000 });
    const tile = page.locator(`aside [data-action=rail-space][aria-label^="${SPACE.name}"]`);
    await tile.click();
    await expect(page.locator("aside [data-space][aria-current=true]")).toContainText(SPACE.name);
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible({ timeout: 30_000 });

    // The demo repos, each with a first commit to cut worktrees from.
    const projects: [string, Record<string, string>, string][] = [
      [PROJECT, FILES, "feat: launch windows between two planets"],
      ["probe-feed", OTHER_PROJECTS["probe-feed"]!, "feat: split the probe feed into lines"],
      ["mission-control", OTHER_PROJECTS["mission-control"]!, "feat: pads and launches"],
    ];
    for (const [n, [name, files, message]] of projects.entries()) {
      await nameProject(page, name);
      await createProject(page);
      await expect(page.getByText(new RegExp(`· ${n + 1} folders?$`))).toBeVisible();
      const repo = join(scratch.spaces, slug(SPACE.name), name);
      await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
      // .git is there before the engine has finished making the repo: seeding then finds no git directory.
      await expect(page.getByText(`Creating ${name}…`)).toHaveCount(0, { timeout: 30_000 });
      seed(repo, files, message);
    }
    // A first run with no space opens on a new chat with no project (App.tsx). Never written in, it would sit
    // under the rail's Threads tile: deleted through its row's menu, as a person would.
    for (const empty of slate.threadsOnDisk().filter((t) => t.provisionalTitle === true && t.lastActiveAt === t.createdAt)) {
      await page.locator("[data-action=rail-threads]").click();
      await page.locator(`[data-thread="${empty.id}"]`).filter({ visible: true }).first().click({ button: "right" });
      await page.locator("[data-action=delete-thread]").click();
      await page.locator("[role=dialog] [data-action=confirm]").click();
      await expect.poll(() => slate.threadsOnDisk().some((t) => t.id === empty.id), { timeout: 15_000 }).toBe(false);
    }
    // Back to the space from the Threads tile.
    await tile.click();

    const working = page.locator("[data-part=turn-status][data-working]");
    /**
     * A thread from [project]'s row, on [agent]'s [model] (its first when left out) with full access,
     * briefed with [brief]; Coordinate on only when [coordinate]. Hands back its id, the newest top-level thread on disk.
     */
    const thread = async (agent: string, model: string | undefined, brief: string, coordinate = false, project = PROJECT): Promise<string> => {
      const before = new Set(slate.threadsOnDisk().map((t) => t.id));
      await page.locator("aside [data-space][aria-current=true] [data-action=open-space]").click();
      const row = page.locator(`[data-project-row="${project}"]`);
      await shows(row, 15_000);
      const button = row.locator("[data-action=new-thread]");
      await ((await button.count()) > 0 ? button : row.locator(`[data-project="${project}"]`)).click();
      await shows(page.locator("[data-action=idea]"), 15_000);
      await pickModel(page, agent, model);
      // Full access, which is the workspace's: asked and confirmed once.
      await page.locator("[data-action=model]").click();
      const full = page.locator("[data-menu-layer] [data-action=access-full]");
      if ((await full.getAttribute("aria-checked")) !== "true") {
        await full.click();
        const confirm = page.locator("[data-action=confirm]");
        await page.waitForTimeout(500);
        if (await confirm.isVisible()) await confirm.click();
      }
      if (await page.locator("[data-menu-layer]").filter({ visible: true }).count()) await page.keyboard.press("Escape");
      await expect(page.locator("[data-action=model]")).toHaveAttribute("data-tip", new RegExp(agent, "i"));
      await page.locator("[data-action=idea]").fill(brief);
      // The chip follows the words ("Coordinate…") until clicked: set to what this thread is.
      const chip = page.locator("[data-action=coordinate]");
      if (((await chip.getAttribute("aria-pressed")) === "true") !== coordinate) await chip.click();
      await page.locator("[data-action=idea]").press("Enter");
      await shows(page.locator("[data-message=user]").filter({ hasText: brief.slice(0, 24) }).first(), 30_000);
      // Its agent at work on the brief before the next thread is started: one started
      // while the last was still setting up once lost its brief, its agent left waiting.
      await shows(working.first(), 90_000);
      let id = "";
      await expect.poll(() => (id = slate.threadsOnDisk().find((t) => !t.parentId && !before.has(t.id))?.id ?? "")).not.toBe("");
      return id;
    };
    /** Opens a top-level thread from the sidebar. */
    const open = async (id: string) => {
      const row = page.locator(`[data-thread="${id}"]:not([data-sub-thread])`).filter({ visible: true }).first();
      // A space shows its first few threads and folds the rest under "Show N more threads".
      const more = page.locator("[data-action=space-threads-more]").filter({ visible: true });
      if (!(await row.isVisible()) && (await more.count())) await more.first().click();
      await row.click();
      await page.waitForTimeout(1_500);
    };
    /** Until the open thread has answered with its closing table and stayed quiet a while: a turn can end and the next start on a report. */
    const finished = async (name: string, timeout = TURN_MS) => {
      let quietSince = 0;
      let stuckSince = 0;
      let seen = {};
      try {
        await expect
          .poll(
            async () => {
              const kinds = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].map((m) => m.getAttribute("data-message")).slice(-4));
              const lastIsAnswer = kinds.at(-1) === "assistant";
              // Its table may sit an answer back: a late report gets a short reply of its own.
              const tabled = (await page.locator("[data-message=assistant] table").count()) > 0;
              // A report still queued would be answered next, and shows as unfinished.
              const box = page.locator("[data-panel=queue-box]").filter({ visible: true });
              let queued = await box.count();
              const busy = await working.allInnerTexts();
              // A report left queued after the reply ended is never sent (seen on a coordinator whose
              // closing table already covered it): after 30 s idle it is taken out of the picture.
              const stuck = busy.length === 0 && lastIsAnswer && tabled && queued > 0;
              stuckSince = stuck ? stuckSince || Date.now() : 0;
              if (stuck && Date.now() - stuckSince > 30_000) {
                console.log(`${name}: removed a queued message the idle thread never sent`);
                while ((await box.locator("[data-action=queue-remove]").count()) > 0) await box.locator("[data-action=queue-remove]").first().click();
                queued = await box.count();
              }
              seen = { kinds, tabled, queued, working: busy };
              const quiet = busy.length === 0 && lastIsAnswer && tabled && queued === 0;
              quietSince = quiet ? quietSince || Date.now() : 0;
              return quiet && Date.now() - quietSince > 10_000;
            },
            { timeout, intervals: [3_000] },
          )
          .toBe(true);
      } finally {
        // What it last saw, for a run that hangs here.
        console.log(`${name}:`, JSON.stringify(seen));
      }
    };
    /** Shows [surface] in the open thread's deck: from the empty deck's list, its tab, or the add menu. */
    const deckShow = async (surface: string, title: string) => {
      await openDeck(page);
      const empty = page.locator("[data-empty=deck]").filter({ visible: true });
      if (await empty.count()) await empty.getByText(title, { exact: true }).click();
      else if (await tab(surface).count()) await tab(surface).click();
      else {
        await page.locator("[data-action=deck-add]").first().click();
        await page.locator(`[data-action=deck-add-${surface}]`).click();
      }
    };

    // Three threads at once: the hero's, a workflow and a coordinator, started last so it is on screen for its go-ahead.
    // Between them, the quick threads on Haiku that fill out the sidebar.
    // The hero's on Codex, so the site's first picture is not Claude's; the workflow is Claude Code's own, and the coordinator stays on Claude.
    const main = await thread("codex", undefined, ASK);
    const review = await thread("claude", MODEL, WORKFLOW);
    for (const quick of QUICK) await thread(quick.agent, undefined, quick.brief, false, quick.project);
    const lead = await thread("claude", MODEL, COORDINATE, true);
    const sub = page.locator("[data-sub-thread][data-thread]");
    // A coordinator may lay out its plan and wait for a go-ahead before it starts anything: it gets one, as from a person.
    let started = false;
    let quietSince = 0;
    await expect
      .poll(
        async () => {
          if ((await sub.count()) > 0) return (started = true);
          const lastIsAnswer = await page.evaluate(() => [...document.querySelectorAll("[data-message]")].at(-1)?.getAttribute("data-message") === "assistant");
          const quiet = (await working.count()) === 0 && lastIsAnswer;
          quietSince = quiet ? quietSince || Date.now() : 0;
          return quiet && Date.now() - quietSince > 8_000;
        },
        { timeout: TURN_MS, intervals: [1_000] },
      )
      .toBe(true);
    if (!started) {
      await page.locator("[data-action=compose]").click();
      await page.keyboard.type("Go ahead.");
      await page.locator("[data-action=send]").click();
    }
    // Every sub-thread reports; the coordinator then gathers their branches.
    await expect
      .poll(() => {
        const subs = slate.threadsOnDisk().filter((t) => t.parentId === lead);
        return subs.length >= 3 && subs.every((t) => t.reportedAt);
      }, { timeout: TURN_MS * 2, intervals: [5_000] })
      .toBe(true);

    // By now each thread has had the coordinator's whole run to finish: a few minutes more is plenty.
    const SETTLE_MS = 5 * 60_000;
    await open(main);
    await finished("hero", SETTLE_MS);
    // What the turn left on screen, for a run whose pictures come out wrong.
    console.log("look:", await page.evaluate(() => ({ backdrop: document.documentElement.dataset.backdrop ?? null, frames: [...document.querySelectorAll("iframe[sandbox]")].map((f) => (f as HTMLIFrameElement).src) })));
    console.log("browser:", await page.locator("[data-action=address]").first().inputValue({ timeout: 2_000 }).catch(() => "(no Browser)"));
    await open(review);
    await finished("review", SETTLE_MS);
    await open(lead);
    await finished("coordinator", SETTLE_MS);

    // The Scoper every new space starts with, under the sidebar's Team row: it turns a rough idea
    // into a thread it proposes, so the row reads as a teammate at work, not an empty slot. On Haiku.
    const scoper = page.locator("aside [data-teammate]").filter({ hasText: "Scoper" }).first();
    await shows(scoper, 20_000);
    await scoper.click();
    // More than one agent installed: the teammate asks which to run on.
    const pick = page.locator("[data-action=pick-agent][data-agent=claude]");
    await page.waitForTimeout(1_500);
    if (await pick.isVisible().catch(() => false)) await pick.click();
    await shows(page.locator("[data-action=compose]").first(), 20_000);
    await page.locator("[data-action=model]").last().click();
    await page.getByRole("option", { name: /^Haiku/ }).click();
    await page.keyboard.press("Escape");
    await page.locator("[data-action=compose]").first().fill(SCOPE_IDEA);
    await page.locator("[data-action=compose]").first().press("Enter");
    // .first(): the sent message's waking copy can sit beside it for a moment.
    await shows(page.locator("[data-message=user]").filter({ hasText: SCOPE_IDEA.slice(0, 20) }).first(), 30_000);
    // The Scoper may ask its questions first instead of proposing: answer them with its own picks.
    const proposal = page.locator("[data-thread-proposal]:not([data-thread-proposal=drafting])");
    const proposed = await proposal.first().waitFor({ timeout: 180_000 }).then(() => true, () => false);
    if (!proposed) {
      await page.locator("[data-action=compose]").first().fill(SCOPE_ANSWER);
      await page.locator("[data-action=compose]").first().press("Enter");
      await shows(proposal, 300_000);
    }
    await expect(working).toHaveCount(0, { timeout: 180_000 });

    // The workflow's thread pinned, as a person keeps a review they will come back to.
    await page.locator(`[data-thread="${review}"]:not([data-sub-thread])`).filter({ visible: true }).first().click({ button: "right" });
    await page.locator("[data-action=pin-thread]").click();
    // One thread still at work through every still: the sidebar's Working row and the status bar's running count.
    await thread(BUSY.agent, undefined, BUSY.brief, false, BUSY.project);
    console.log("groups:", await page.evaluate(() => [...document.querySelectorAll("[data-group]")].map((g) => g.getAttribute("data-group"))));
    // hero: the finished turn, the agent's page in the Browser over its Turn diffs.
    await open(main);
    await openDeck(page);
    if (await tab("browser").count()) await tab("browser").click();
    await page.locator("[data-action=deck-add]").first().click();
    await page.locator("[data-action=deck-add-turns]").click();
    await tab("turns").click({ button: "right" });
    await page.locator("[data-action=deck-tab-split-down]").click();
    if (await tab("browser").count()) await tab("browser").click();
    // The page drew once while the split moved its view, so it may show blank: loaded again in place.
    await page.evaluate(() => document.querySelectorAll("webview").forEach((view) => (view as unknown as { reload(): void }).reload()));
    await page.waitForTimeout(4_000);
    await still("hero");

    // coordinate: the coordinator's report with its sub-threads nested under it, and Source control with the graph open.
    await open(lead);
    await deckShow("git", "Source control");
    // Off the graph, so no row's card hangs over the chat.
    await page.mouse.move(1, 899);
    await page.waitForTimeout(3_000);
    console.log("sub-threads:", await sub.count());
    await still("coordinate");

    // workflows: the review's answer beside its run in the Workflows tab.
    await open(review);
    console.log("workflows tab:", await tab("workflows").count());
    if (await tab("workflows").count()) await tab("workflows").click();
    else await deckShow("workflows", "Workflows");
    await page.waitForTimeout(3_000);
    // The top of the workflow's turn, not its foot: the request that started it, then how the answer opens.
    // A long answer can leave the request scrolled out of view: the newest one the chat holds is brought back to the top.
    await page.evaluate(() => {
      const asked = [...document.querySelectorAll<HTMLElement>("[data-message=user]")].filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
      asked.at(-1)?.scrollIntoView({ block: "start" });
    });
    await page.waitForTimeout(1_000);
    await still("workflows");
    console.log(`stills: ${STILLS}`);
  } catch (error) {
    await stuck();
    throw error;
  } finally {
    await slate.app.close().catch(() => undefined);
    slate.stopEngine();
  }
});
