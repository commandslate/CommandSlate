// The website's spaces stills (command-slate-website, src/assets/shots/en/dark):
// a person's spaces already set up, each with several projects, on the Default
// theme in dark. Every space is opened through the app's own New space dialog from
// folders seeded here, and every repo is given a history of its own (feature
// branches merged back, tags, branches still open, a few edits not yet
// committed) by a small cast of made-up authors, so the graph reads as a team's
// month and not a single commit.
//
// spaces.png: the Projects hub with all five spaces in the sidebar, each a
// section with its threads, some with their Bots folded away, and one space's
// right-click menu open on its head. picker.png: the New space dialog with a space's projects
// laid out, about to open. hub.png: the Projects hub with Source Control in
// the deck beside it, the graph open. team.png: the Scoper teammate that
// space starts with, having turned a rough idea into a thread it proposes, its card
// waiting for Start (on Haiku, with the threads). themes.png: Settings > General
// at its Theme group, every theme's light and dark halves and the scenes.
//
// No agent is needed for the pictures. Short threads in every space, taking turns
// on Claude (Haiku), Codex, Grok and Antigravity (two to five each), give the hub's rows their counts and every section of the
// sidebar its rows; CS_STILLS_THREADS=0 leaves them out and makes the run free. Handsfree and at 2x, as website.spec.ts is.
// Writes spaces.png, picker.png, hub.png, team.png and themes.png to e2e/.out/stills/.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { expect, test } from "@playwright/test";

import { createNewSpace, expectStillsLook, firstSpace, makeScratch, nameNewSpace, nameStillsAccounts, out, pickModel, shows, Slate, stillsAgent, STILLS_ROWS, STILLS_SIDEBAR, STILLS_DOCK_WIDTH, STILLS_SIDEBAR_WIDTH, STILLS_LOOK, STILLS_QUIET } from "../harness.ts";
import { FILES as ORRERY, LIGHTS } from "./demo.ts";

const STILLS = join(out, "stills");
/** Short Haiku threads on the hub's space, unless set to 0. */
const THREADS = process.env.CS_STILLS_THREADS !== "0";
/** Where the spaces live for the run, made and removed by it. */
const SPACES_ROOT = join(homedir(), "Spaces");
/** What the hub's idea box holds in the pictures, as if about to be sent. */
const IDEA = "@mission-control add a pad planner that puts today's launches on free pads by liftoff time, with tests";

type Files = Record<string, string>;
/** The rough idea the Scoper turns into a thread. */
const SCOPE_IDEA =
  "Rough idea for mission-control: a pad planner that puts today's launches on free pads by liftoff time, and tells us when two launches want the same pad. " +
  "You have what you need: take a quick look at the repo, then propose the thread now without asking me anything first.";
const pkg = (name: string, version: string) => JSON.stringify({ name, version, type: "module", scripts: { test: "node --test" } }, null, 2) + "\n";
const readme = (name: string, line: string) => `# ${name}\n\n${line}\n`;

/** The people in the graphs: invented, with addresses that can never deliver. */
const AUTHORS = ["Ada Okafor", "Lin Brandt", "Mara Quill", "Theo Vance", "Ines Haldane"];
const email = (name: string) => `${name.toLowerCase().replace(/\s+/g, ".")}@team.invalid`;

/**
 * One repo's history as steps: a commit (`c`), a branch cut from where HEAD is
 * (`b`), a checkout (`o`), a merge without fast-forward (`m`), a tag (`t`).
 * Commits are spread over the last fortnight, the newest an hour ago.
 */
type Step =
  | { c: string; by?: number; files?: Files }
  | { b: string }
  | { o: string }
  | { m: string; by?: number }
  | { t: string };

/** A repo from its first files and its story. */
type RepoPlan = { name: string; files: Files; story: Step[] };

/** A space: its folder, its display name, its repos. */
type SpacePlan = { folder: string; label: string; repos: RepoPlan[] };

/** A small story for a repo that is not the hub's: a feature merged, a fix, a tag, one branch still open. */
function everyday(slug: string, feature: string, fix: string, open: string, version: string): Step[] {
  return [
    { c: `chore: ${slug} test runner and CI`, by: 1, files: { ".gitignore": "node_modules/\n" } },
    { b: `feature/${feature}` },
    { c: `feat: ${feature.replaceAll("-", " ")}`, by: 2, files: { [`src/${feature}.ts`]: `export const ${feature.replace(/-./g, (m) => m[1]!.toUpperCase())} = true;\n` } },
    { c: `test: cover ${feature.replaceAll("-", " ")}`, by: 2, files: { [`test/${feature}.test.ts`]: `import "node:test";\n` } },
    { o: "main" },
    { c: `fix: ${fix}`, by: 3, files: { "CHANGELOG.md": `## Unreleased\n\n- ${fix}\n` } },
    { m: `feature/${feature}`, by: 0 },
    { t: version },
    { b: `feature/${open}` },
    { c: `feat: ${open.replaceAll("-", " ")} (wip)`, by: 4, files: { [`src/${open}.ts`]: "export {};\n" } },
    { o: "main" },
    { c: `docs: ${slug} usage`, by: 1, files: { "docs/usage.md": `# Using ${slug}\n` } },
  ];
}

const plain = (name: string, line: string, story: Step[], extra: Files = {}): RepoPlan => ({ name, files: { "README.md": readme(name, line), "package.json": pkg(name, "0.1.0"), ...extra }, story });

/**
 * The hub's repo: a busy month on mission-control. Three features and a fix
 * merged in, two releases, two branches still open beside main, and a clean
 * main checkout: no uncommitted changes in the hub's Source Control.
 */
const MISSION_CONTROL: RepoPlan = {
  name: "mission-control",
  files: {
    "README.md": readme("mission-control", "The launch director's web app: pads, launches and the window panel."),
    "package.json": pkg("mission-control", "1.2.0"),
    "src/pads.ts": "export type Pad = { id: string; maxHeightM: number; rocket?: string };\n",
    "src/launches.ts": "export type Launch = { rocket: string; liftoff: Date; heightM: number };\n",
  },
  story: [
    { c: "chore: run tests with node --test", by: 1, files: { "test/pads.test.ts": `import "node:test";\n` } },
    { b: "feature/weather-holds" },
    { c: "feat: hold a launch on high winds", by: 2, files: { "src/weather.ts": "export const MAX_WIND_KTS = 30;\n" } },
    { c: "feat: show weather holds on the window panel", by: 2, files: { "src/panel.ts": "export const panel = ['weather'];\n" } },
    { o: "main" },
    { c: "fix: pads sorted by height, not by name", by: 3, files: { "src/sort.ts": "export const byHeight = true;\n" } },
    { c: "test: weather holds at the wind limit", by: 2, files: { "test/weather.test.ts": `import "node:test";\n` } },
    { m: "feature/weather-holds", by: 0 },
    { t: "v1.3.0" },
    { b: "fix/pad-height-units" },
    { c: "fix: pad heights in metres everywhere", by: 3, files: { "src/units.ts": "export const UNIT = 'm';\n" } },
    { c: "test: a rocket exactly as tall as the pad", by: 3, files: { "test/units.test.ts": `import "node:test";\n` } },
    { o: "main" },
    { b: "feature/countdown-clock" },
    { c: "feat: T-minus clock for the next launch", by: 4, files: { "src/countdown.ts": "export const tick = 1000;\n" } },
    { o: "main" },
    { m: "fix/pad-height-units", by: 1 },
    { o: "feature/countdown-clock" },
    { c: "feat: clock holds when the launch is held", by: 4, files: { "src/countdown.ts": "export const tick = 1000;\nexport const holds = true;\n" } },
    { o: "main" },
    { m: "feature/countdown-clock", by: 0 },
    { c: "chore(release): 1.4.0", by: 0, files: { "package.json": pkg("mission-control", "1.4.0") } },
    { t: "v1.4.0" },
    { b: "feature/range-safety" },
    { c: "feat: range safety officer sign-off", by: 2, files: { "src/range.ts": "export const signOff = false;\n" } },
    { c: "feat: block liftoff without sign-off", by: 2, files: { "src/range.ts": "export const signOff = true;\n" } },
    { o: "main" },
    { c: "docs: the window panel, with a screenshot", by: 1, files: { "docs/panel.md": "# The window panel\n" } },
    { b: "feature/pad-planner" },
    { c: "feat: assign today's launches to free pads", by: 0, files: { "src/planner.ts": "export function plan() {}\n" } },
    { c: "test: every pad taken, two launches at once", by: 0, files: { "test/planner.test.ts": `import "node:test";\n` } },
    { c: "docs: Planner section in the README", by: 3, files: { "docs/planner.md": "# Planner\n" } },
    { o: "main" },
    { c: "fix: launches after midnight UTC kept on their day", by: 4, files: { "src/day.ts": "export const utc = true;\n" } },
  ],
};

/** The spaces, the hub's first. Each opens through New space; the sidebar lists them by name. */
const SPACES: SpacePlan[] = [
  {
    folder: "orbital",
    label: "Orbital Labs",
    repos: [
      MISSION_CONTROL,
      { name: "orrery", files: ORRERY, story: everyday("orrery", "transfer-windows", "leap days in longitudeAt", "outer-planets", "v0.3.0") },
      plain("probe-feed", "Reads the probes' telemetry CSV feed: one reading a line.", everyday("probe-feed", "csv-reader", "skip blank lines", "bus-voltage-alerts", "v0.2.0")),
      plain("ground-station", "Antenna scheduling for the ground network.", everyday("ground-station", "pass-predictor", "elevation mask in degrees", "doppler-shift", "v2.1.0")),
    ],
  },
  {
    folder: "starfall",
    label: "Starfall",
    repos: [
      plain("starfall-server", "The game server: lobbies, matches and the boss waves.", everyday("starfall-server", "boss-waves", "lobby leak on disconnect", "ranked-queue", "v0.9.0")),
      plain("starfall-client", "The browser client, canvas and WebAudio.", everyday("starfall-client", "parallax-stars", "audio pop on pause", "gamepad-support", "v0.9.0")),
      plain("starfall-levels", "Level data and the editor that makes it.", everyday("starfall-levels", "nebula-zone", "spawn points off the map", "level-editor-undo", "v0.4.0")),
    ],
  },
  {
    folder: "ledger",
    label: "Ledger",
    repos: [
      plain("ledger-api", "Accounts, transfers and the audit trail.", everyday("ledger-api", "idempotent-transfers", "rounding on currency conversion", "webhooks", "v3.2.0")),
      plain("ledger-web", "The dashboard.", everyday("ledger-web", "monthly-statements", "date picker in Safari", "dark-charts", "v3.2.0")),
      plain("ledger-ios", "The iPhone app.", everyday("ledger-ios", "face-id-unlock", "badge count after sync", "widgets", "v2.8.0")),
      plain("infra", "Terraform and the deploy pipeline.", everyday("infra", "blue-green-deploys", "log retention to 30 days", "read-replicas", "v1.0.0")),
    ],
  },
  {
    folder: "field-notes",
    label: "Field Notes",
    repos: [
      plain("notes-app", "Notes that sync, offline first.", everyday("notes-app", "markdown-tables", "cursor jump on paste", "shared-notebooks", "v1.6.0")),
      plain("sync-service", "The sync server behind notes-app.", everyday("sync-service", "delta-sync", "conflict on clock skew", "end-to-end-keys", "v1.6.0")),
    ],
  },
  {
    folder: "atlas",
    label: "Atlas Maps",
    repos: [
      plain("tiles", "Vector tile builder.", everyday("tiles", "contour-lines", "seams at tile edges", "3d-buildings", "v0.7.0")),
      plain("atlas-web", "The map viewer.", everyday("atlas-web", "route-planner", "zoom snapping on trackpads", "offline-maps", "v0.7.0")),
      plain("geocoder", "Addresses to places and back.", everyday("geocoder", "fuzzy-search", "postcode spacing", "reverse-geocode-cache", "v0.3.0")),
    ],
  },
];

/**
 * Quick threads in every space, so each section of the sidebar reads as work under way and not "No threads yet":
 * each one a title in the sidebar and a count on its project's row. The hub's space goes last, so it is the one left open.
 */
const QUICK: { space: string; repo: string; title: string }[] = [
  { space: "Atlas Maps", repo: "tiles", title: "Contour lines at every zoom" },
  { space: "Atlas Maps", repo: "atlas-web", title: "Route planner avoids ferries" },
  { space: "Atlas Maps", repo: "geocoder", title: "Fuzzy search for street names" },
  { space: "Field Notes", repo: "notes-app", title: "Markdown tables in the editor" },
  { space: "Field Notes", repo: "notes-app", title: "Cursor jump on paste" },
  { space: "Field Notes", repo: "sync-service", title: "Delta sync for big notebooks" },
  { space: "Field Notes", repo: "sync-service", title: "End-to-end keys per notebook" },
  { space: "Ledger", repo: "ledger-api", title: "Webhooks for settled transfers" },
  { space: "Ledger", repo: "ledger-web", title: "Dark mode for the charts" },
  { space: "Ledger", repo: "ledger-ios", title: "Home screen widgets" },
  { space: "Starfall", repo: "starfall-server", title: "Ranked queue by skill" },
  { space: "Starfall", repo: "starfall-client", title: "Gamepad support" },
  { space: "Orbital Labs", repo: "mission-control", title: "Pad planner for today's launches" },
  { space: "Orbital Labs", repo: "mission-control", title: "Range safety sign-off flow" },
  { space: "Orbital Labs", repo: "orrery", title: "Outer planets in nextWindow" },
  { space: "Orbital Labs", repo: "probe-feed", title: "Bus voltage alerts" },
  { space: "Orbital Labs", repo: "ground-station", title: "Doppler shift on fast passes" },
];

/** The spaces whose Bots fold is shut in the pictures, so some sections show only their threads. */
const BOTS_FOLDED = ["Atlas Maps", "Ledger", "Starfall"];
/** The space whose head is right-clicked in spaces.png, its menu open. */
const MENU_SPACE = "Field Notes";

/** Writes [files] under [root]. */
function write(root: string, files: Files): void {
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
}

/** Builds [plan] at [repo]: first commit, then its story, then the edits left on the desk. */
function build(repo: string, plan: RepoPlan): void {
  const commits = 1 + plan.story.filter((s) => "c" in s || "m" in s).length;
  // Two weeks back to an hour ago, evenly: the graph's dates read as a working fortnight.
  const span = 14 * 24 * 60;
  let n = 0;
  const run = (by: number, ...args: string[]) => {
    const minutes = Math.round(span - (n * (span - 60)) / Math.max(1, commits - 1));
    const at = new Date(Date.now() - minutes * 60_000).toISOString();
    const name = AUTHORS[by % AUTHORS.length]!;
    execFileSync("git", args, {
      cwd: repo,
      env: { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email(name), GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email(name), GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at },
      stdio: "pipe",
    });
    n += 1;
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  mkdirSync(repo, { recursive: true });
  git("init", "-q", "-b", "main");
  // The repo's own author, which the threads' worktrees share: never whoever runs the stills.
  git("config", "user.name", AUTHORS[0]!);
  git("config", "user.email", email(AUTHORS[0]!));
  write(repo, plan.files);
  git("add", ".");
  run(0, "commit", "-q", "-m", `feat: ${plan.name}, first cut`);
  for (const step of plan.story) {
    if ("c" in step) {
      write(repo, step.files ?? { [`notes/${n}.md`]: `${step.c}\n` });
      git("add", ".");
      run(step.by ?? 0, "commit", "-q", "-m", step.c);
    } else if ("b" in step) git("checkout", "-q", "-b", step.b);
    else if ("o" in step) git("checkout", "-q", step.o);
    else if ("m" in step) run(step.by ?? 0, "merge", "-q", "--no-ff", "-m", `Merge branch '${step.m}'`, step.m);
    else git("tag", step.t);
  }
}

test("spaces stills", async () => {
  test.setTimeout(20 * 60_000);
  mkdirSync(STILLS, { recursive: true });
  for (const name of ["spaces", "picker", "hub", "team", "themes", "stuck"]) rmSync(join(STILLS, `${name}.png`), { force: true });
  // The spaces sit in ~/Spaces for the run, so the hub reads "~/Spaces/orbital" and not a temp path.
  // A ~/Spaces of the person's own is never touched: the run stops instead.
  expect(existsSync(SPACES_ROOT), `${SPACES_ROOT} is in use; move it aside to take the spaces stills`).toBe(false);
  const scratch = { ...makeScratch(), spaces: SPACES_ROOT };
  mkdirSync(SPACES_ROOT);
  for (const space of SPACES) for (const repo of space.repos) build(join(scratch.spaces, space.folder, repo.name), repo);
  // Named accounts keep every email out of the pictures; the theme is Default, in dark.
  nameStillsAccounts(scratch.data);
  const settings = join(scratch.data, "settings.json");
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), workspacesRoot: SPACES_ROOT, ...STILLS_LOOK, ...STILLS_QUIET, threadRows: STILLS_ROWS, sidebarRows: STILLS_SIDEBAR }));
  const slate = new Slate(scratch);
  await slate.launch({ CS_DESKTOP_HANDSFREE: "1" }, { scale: 2 });
  const { page } = slate;

  const still = async (name: string) => {
    await page.waitForTimeout(1_500);
    await page.evaluate((lights) => document.body.insertAdjacentHTML("beforeend", lights), LIGHTS);
    await page.waitForTimeout(600);
    await expectStillsLook(page);
    const png = await slate.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    const bytes = Buffer.from(png, "base64");
    expect(bytes.readUInt32BE(16), `${name}.png width`).toBe(2880);
    writeFileSync(join(STILLS, `${name}.png`), bytes);
    await page.evaluate(() => document.querySelector("[data-stills-lights]")?.remove());
  };
  /** The space on screen: its section's head in the sidebar, marked current. */
  const currentSpace = page.locator("aside [data-space][aria-current=true]");
  /** The open space's head: its Projects hub, out of any thread. */
  const toHub = () => currentSpace.locator("[data-action=open-space]").click();
  /** A space's head in the sidebar, by its name. */
  const headIn = (label: string) => page.locator("[data-space]").filter({ has: page.locator("[data-action=open-space]", { hasText: label }) });
  const headOf = (label: string) => page.locator("aside").locator(headIn(label));
  /** A space's whole section in the sidebar, its head, bots and threads (`has` reads inside the section, so no `aside`). */
  const sectionOf = (label: string) => page.locator("aside section").filter({ has: headIn(label) });
  /**
   * New space, in its dialog: Open folder answers with the space's folder, and the confirm screen lists its repos, named over the folder's name.
   * The harness answers every folder pick with CS_DESKTOP_PICK (the scratch folder), ahead of the dialog, so that is what changes.
   */
  const newSpace = async (space: SpacePlan) => {
    const folder = join(SPACES_ROOT, space.folder);
    await slate.app.evaluate((_electron, path) => {
      process.env.CS_DESKTOP_PICK = path;
    }, folder);
    // The title bar's New space: always there, where the + at Elsewhere shows only once another space exists.
    await page.locator("[data-action=new-space]").click();
    await page.locator("[role=dialog] [data-action=space-from-folders]").click();
    await nameNewSpace(page, space.label);
    await shows(page.locator("[role=dialog] [data-action=space-choose-folder]"), 15_000);
  };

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
    // The stills' panel widths, and the graph open over most of Source Control.
    await page.evaluate(({ sidebar, dock }) => {
      localStorage.setItem("cs.sizes", JSON.stringify({ ...JSON.parse(localStorage.getItem("cs.sizes") ?? "{}"), dock, sidebar }));
      localStorage.setItem("cs.scGraph", JSON.stringify({ collapsed: false, fraction: 0.58 }));
    }, { sidebar: STILLS_SIDEBAR_WIDTH, dock: STILLS_DOCK_WIDTH });
    await page.reload();
    await expect(page.getByText("No folders yet", { exact: true })).toBeVisible({ timeout: 30_000 });

    // Each space through New space (its folder, then a name), the hub's last so it is the one shown; the dialog is pictured on the hub's.
    for (const space of [...SPACES.slice(1), SPACES[0]!]) {
      await newSpace(space);
      await shows(page.locator("[role=dialog] [data-space-repos] [data-repo]").first(), 30_000);
      if (space === SPACES[0]) await still("picker");
      await createNewSpace(page);
      await expect(page.locator("[role=dialog]")).toHaveCount(0, { timeout: 30_000 });
      await expect(currentSpace).toContainText(space.label, { timeout: 30_000 });
    }

    // The space onboarding made is removed, so the sidebar lists only the five. Every space is a section of the sidebar.
    const spare = page.locator("aside [data-space]").filter({ hasNotText: new RegExp(SPACES.map((s) => s.label).join("|")) });
    while ((await spare.count()) > 0) {
      await spare.first().click({ button: "right" });
      await page.locator("[data-panel=space-menu] [data-action=remove-workspace]").click();
      await page.getByRole("dialog").getByRole("button", { name: /^Remove/ }).last().click();
      await expect(spare).toHaveCount(0, { timeout: 15_000 });
    }
    await expect(currentSpace).toContainText(SPACES[0]!.label);
    // A first run with no space opens on a new chat with no project (App.tsx). Never written in, it would sit
    // atop the sidebar as "New thread" in every still: deleted through its row's menu, as a person would.
    for (const empty of slate.threadsOnDisk().filter((t) => t.provisionalTitle === true && t.lastActiveAt === t.createdAt)) {
      await page.locator(`[data-thread="${empty.id}"]`).filter({ visible: true }).first().click({ button: "right" });
      await page.locator("[data-action=delete-thread]").click();
      await page.locator("[role=dialog] [data-action=confirm]").click();
      await expect.poll(() => slate.threadsOnDisk().some((t) => t.id === empty.id), { timeout: 15_000 }).toBe(false);
    }

    if (THREADS) {
      // From each project row's New thread on the hub, as a person starts one (slatectl needs an attached board,
      // which the handsfree app is not). The brief leads with the title the thread is named for.
      const working = page.locator("[data-part=turn-status][data-working]");
      /** Each thread started, by its row's id, with the title it is meant to read. */
      const named: { id: string; title: string }[] = [];
      for (const [i, quick] of QUICK.entries()) {
        // Into the thread's space by its head in the sidebar, which opens that space's hub.
        await headOf(quick.space).locator("[data-action=open-space]").click();
        await expect(currentSpace).toContainText(quick.space, { timeout: 15_000 });
        await toHub();
        const row = page.locator(`[data-project-row="${quick.repo}"]`);
        await shows(row, 15_000);
        await row.hover();
        await row.locator("[data-action=new-thread]").click();
        await shows(page.locator("[data-action=idea]"), 15_000);
        const { agent, model } = stillsAgent(i);
        await pickModel(page, agent, model);
        await page.locator("[data-action=idea]").fill(`${quick.title}. For now reply with the one word: ready. Change nothing and use no tools.`);
        await page.locator("[data-action=idea]").press("Enter");
        await shows(page.locator("[data-message=user]").filter({ hasText: quick.title.slice(0, 20) }).first(), 30_000);
        await expect(working).toHaveCount(0, { timeout: 120_000 });
        const open = page.locator("aside [data-thread][aria-current=true]").first();
        await shows(open, 15_000);
        named.push({ id: (await open.getAttribute("data-thread"))!, title: quick.title });
      }
      // Each thread's own title, as a person renames a row (double-click, type, Enter): the model sometimes names it
      // for the whole brief or a single word, and late, so this waits until every thread has had its name.
      await page.waitForTimeout(5_000);
      for (const { id, title } of named) {
        const row = page.locator(`aside [data-thread="${id}"]`).first();
        await row.scrollIntoViewIfNeeded();
        // Kept only when named for the title alone: a name that runs on into the brief ("… For now reply…") holds it too.
        const text = (await row.textContent()) ?? "";
        if (text.includes(title) && !text.includes("For now")) continue;
        await row.dblclick();
        const field = page.locator("aside input:focus");
        await shows(field, 5_000);
        await field.fill(title);
        await field.press("Enter");
        await expect(page.locator(`aside [data-thread="${id}"]`).first()).toContainText(title, { timeout: 10_000 });
      }
      console.log("threads:", slate.threadsOnDisk().map((t) => t.title));
    }

    // Back on the hub of Orbital Labs, the threads' chats shut.
    await headOf(SPACES[0]!.label).locator("[data-action=open-space]").click();
    await expect(currentSpace).toContainText(SPACES[0]!.label, { timeout: 15_000 });
    await toHub();
    await shows(page.locator(`[data-project-row="${MISSION_CONTROL.name}"]`), 15_000);
    // Some spaces' Bots folded away, so those sections show only their threads.
    for (const label of BOTS_FOLDED) {
      const fold = sectionOf(label).locator("[data-action=team-fold][aria-expanded=true]");
      if (await fold.count()) await fold.first().click();
      await expect(sectionOf(label).locator("[data-action=team-fold]").first()).toHaveAttribute("aria-expanded", "false");
    }
    // The sidebar back at its top, so the first spaces lead the picture.
    await page.locator("aside [data-list=all-spaces]").evaluate((el) => {
      let box: HTMLElement | null = el.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      box?.scrollTo(0, 0);
    });
    // A request typed and ready, in place of the box's own typed-out examples, on Codex.
    await pickModel(page, "codex");
    await page.locator("[data-action=idea]").first().fill(IDEA);
    await page.mouse.move(1, 899);

    // spaces: every space in the sidebar beside the hub, one space's right-click menu open on its head.
    await page.waitForTimeout(800);
    const menuHead = headOf(MENU_SPACE);
    const box = (await menuHead.boundingBox())!;
    await page.mouse.click(box.x + box.width * 0.45, box.y + box.height / 2, { button: "right" });
    await shows(page.locator("[data-panel=space-menu]"), 10_000);
    // Off the menu, so no item is lit as pointed at.
    await page.mouse.move(1, 899);
    await still("spaces");
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-panel=space-menu]")).toHaveCount(0, { timeout: 5_000 });

    // hub: mission-control's Source Control beside the hub, the graph open.
    await page.locator(`[data-project-row="${MISSION_CONTROL.name}"] [data-project="${MISSION_CONTROL.name}"]`).click();
    const dock = page.locator("[data-graph-dock]").filter({ visible: true }).first();
    await shows(dock, 20_000);
    // The graph may open on its own (cs.scGraph above) between a look and a click: open it only while it is still folded.
    await expect(async () => {
      const fold = dock.locator("button[aria-expanded=false]");
      if (await fold.count()) await fold.first().click({ timeout: 2_000 });
      await expect(dock).toHaveAttribute("data-open", { timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    // The sidebar scrolled down to the open space, so this picture shows Orbital Labs' own bots and threads. The list
    // ends too soon under it to bring Orbital Labs to the top (a row of the space above would peek out under its sticky
    // head), so Ledger, the space above, leads, whole, with Orbital Labs under it.
    await sectionOf("Ledger").evaluate((el) => {
      let box: HTMLElement | null = el.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top;
    });
    await page.waitForTimeout(3_000);
    // Off the graph, so no row's card hangs over the hub.
    await page.mouse.move(1, 899);
    await page.waitForTimeout(800);
    await still("hub");

    if (THREADS) {
      // team: the Scoper every new space starts with (the sidebar's Team row is on in the settings
      // above), turning a rough idea into a thread it proposes, its card above the composer waiting
      // for Start.
      // The open space's own Scoper: every space is a section of the sidebar, each with its Scoper.
      const scoper = page.locator("aside section[data-space-top] [data-teammate]").filter({ hasText: "Scoper" }).first();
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
      // The sent copy and the engine's echo can both be on screen for a moment.
      await shows(page.locator("[data-message=user]").filter({ hasText: SCOPE_IDEA.slice(0, 20) }).first(), 30_000);
      const card = page.locator("[data-thread-proposal]:not([data-thread-proposal=drafting])");
      await shows(card, 300_000);
      await expect(page.locator("[data-part=turn-status][data-working]")).toHaveCount(0, { timeout: 180_000 });
      await page.mouse.move(1, 899);
      await page.waitForTimeout(2_000);
      await still("team");
    }

    // themes: Settings > General at its Theme group, every built-in theme as its light and
    // dark halves and the scenes under them, Default worn. The site's "Highly customisable".
    await page.locator("[data-action=settings]").first().click();
    await page.locator("[data-category=general]").first().click();
    const pair = page.locator("[data-theme-pair]").first();
    await shows(pair, 10_000);
    await pair.evaluate((el) => {
      el.scrollIntoView({ block: "start" });
      // Back up past the group's title, so the picture opens on "Theme".
      let box: HTMLElement | null = el.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      box?.scrollBy(0, -96);
    });
    await still("themes");
    console.log(`stills: ${STILLS}`);
  } catch (error) {
    await page.screenshot({ path: join(STILLS, "stuck.png") }).catch(() => undefined);
    throw error;
  } finally {
    await slate.app.close().catch(() => undefined);
    slate.stopEngine();
    rmSync(SPACES_ROOT, { recursive: true, force: true });
  }
});
