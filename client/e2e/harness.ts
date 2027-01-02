// What every end-to-end scenario stands on: the built app in Electron under
// Playwright, its engine on a scratch data root, a scratch repos folder, a
// picture of each step and a video of the whole run.
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

import { _electron, expect, type ElectronApplication, type Locator, type Page, type TestInfo } from "@playwright/test";
import electron from "electron";

const desktop = resolve(import.meta.dirname, "..");
const repoRoot = resolve(desktop, "..");
export const out = join(desktop, "e2e", ".out");
export const engine = process.env.CS_ENGINE ?? join(repoRoot, "rust/engine/target/debug/cs-engine");

/** The model every agent in the run is on, as the model menu names it: quick, since each scenario only needs a short brief followed. */
export const MODEL = process.env.CS_E2E_MODEL ?? "Haiku";

/** How long one agent turn may take before a scenario calls it stuck. */
export const TURN_MS = Number(process.env.CS_E2E_TURN_S ?? 240) * 1000;

/**
 * The launch's environment: the operator's own, so the agent CLI finds its
 * sign-in, without anything that ties a process to a live CommandSlate or
 * agent session (pane ids, the live data root, a parent Claude Code's
 * session), which would point the scratch engine's agents at the real app.
 */
export function cleanEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/^(COMMANDSLATE_|CS_|CLAUDE_CODE_|CLAUDECODE$|CLAUDE_PID$|CLAUDE_EFFORT$|MCP_TOOL_TIMEOUT$|ENABLE_CLAUDEAI_MCP_SERVERS$)/.test(key)) continue;
    env[key] = value;
  }
  return { ...env, ...extra };
}

/** How long `Slate.quit` gives the app to quit before it kills it. */
const QUIT_MS = Number(process.env.CS_E2E_QUIT_S ?? 15) * 1000;
/** How much of the app's last output a launch keeps. */
const OUTPUT_BYTES = 64 * 1024;

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref());

/**
 * [pid], every process under it and every one whose command line names [also] (what outlived it
 * and was handed to init), one `pid ppid stat command` line each: what a hung quit left running.
 */
function processTree(pid: number | undefined, also: string): string {
  if (!pid || process.platform === "win32") return "";
  let listing = "";
  try {
    listing = execFileSync("ps", ["-A", "-o", "pid=,ppid=,stat=,command="], { encoding: "utf8" });
  } catch {
    return "";
  }
  const rows = listing
    .split("\n")
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => !!m);
  const under = new Set([pid]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const [, child, parent] of rows) if (under.has(Number(parent)) && !under.has(Number(child))) (under.add(Number(child)), (grew = true));
  }
  return rows
    .filter(([, child, , , command]) => under.has(Number(child)) || command.includes(also))
    .map(([, child, parent, stat, command]) => `${child} ${parent} ${stat} ${command.slice(0, 300)}`)
    .join("\n");
}

type Scratch ={ root: string; data: string; spaces: string; worktrees: string };

/** A fresh scratch home for one run, under the system temp folder unless CS_E2E_SCRATCH names one. */
export function makeScratch(): Scratch {
  const base = process.env.CS_E2E_SCRATCH ?? tmpdir();
  mkdirSync(base, { recursive: true });
  // Canonical: the workspace and the agent CLIs key by the real on-disk spelling (/private/var on macOS).
  const root = realpathSync(mkdtempSync(join(base, "cs-e2e-")));
  const scratch = { root, data: join(root, "data"), spaces: join(root, "spaces"), worktrees: join(root, "wt") };
  mkdirSync(scratch.data);
  mkdirSync(scratch.spaces);
  mkdirSync(scratch.worktrees);
  // Both roots default to the operator's home (~/Developer/Workspaces and
  // ~/.cs/wt): seeded here so the run writes only inside scratch, whatever
  // the first run's space is named.
  // The agent CLIs are the operator's own, installed globally: a test never updates them.
  // The GitHub star prompt answered never: with the operator's gh signed in it is due after one
  // finished thread, and its dialog's scrim would block every click after a real turn.
  writeFileSync(
    join(scratch.data, "settings.json"),
    JSON.stringify({
      workspacesRoot: scratch.spaces,
      worktreesRoot: scratch.worktrees,
      agentCliAutoUpdate: false,
      starPrompt: { threads: 0, days: [], askedAt: 0, outcome: "never" },
    }),
  );
  console.log(`scratch: ${root}`);
  return scratch;
}

/** Whether this run's old pictures and videos are cleared yet, and how many steps it has pictured: across every spec of the run. */
let cleared = false;
let shots = 0;

export class Slate {
  app!: ElectronApplication;
  page!: Page;
  private launches = 0;
  /** The current launch's stdout and stderr, newest last, for a quit that hangs. */
  private output: string[] = [];

  constructor(readonly scratch: Scratch) {
    // Each run's pictures and videos only: a stale one would read as this run's.
    // Once a run, not once a spec: a second spec's app keeps the first's pictures, which the storyboard still reads.
    if (cleared) return;
    cleared = true;
    rmSync(join(out, "steps"), { recursive: true, force: true });
    rmSync(join(out, "video"), { recursive: true, force: true });
  }

  /** Opens the app on the scratch data root, starting its engine there if none answers. */
  /**
   * [env] goes to the app on top of the harness's own (CS_DESKTOP_HANDSFREE, say). [scale] pins the
   * window's pixel density, whatever display it lands on: 2 draws (and `capturePage` captures) at
   * Retina density on a 1x monitor too. Left out, it follows the display. [args] are further
   * Chromium switches for the launch.
   */
  async launch(env: Record<string, string> = {}, options: { scale?: number; args?: string[] } = {}): Promise<void> {
    this.launches += 1;
    this.app = await _electron.launch({
      executablePath: electron as unknown as string,
      // CS_E2E_NO_SANDBOX=1 for a container run as root, where Chromium's sandbox cannot start.
      args: [...(process.env.CS_E2E_NO_SANDBOX === "1" ? ["--no-sandbox"] : []), ...(options.scale ? [`--force-device-scale-factor=${options.scale}`] : []), ...(options.args ?? []), "."],
      cwd: desktop,
      env: cleanEnv({
        COMMANDSLATE_DATA_DIR: this.scratch.data,
        CS_ENGINE: engine,
        // The one native dialog a run meets: a folder picked for the repos folder.
        CS_DESKTOP_PICK: this.scratch.spaces,
        // The page's own right-click menus, not macOS's native ones, so specs click them by data-action.
        CS_DESKTOP_HTML_MENUS: "1",
        ...env,
      }),
      // CS_E2E_VIDEO=0 records none: on some Macs the screencast holds the window's first load, so it never shows.
      ...(process.env.CS_E2E_VIDEO === "0" ? {} : { recordVideo: { dir: join(out, "video", `launch-${this.launches}`), size: { width: 1440, height: 900 } } }),
    });
    // The app's own output, kept for a quit that hangs: its last OUTPUT_BYTES.
    this.output = [];
    let kept = 0;
    const keep = (stream: string) => (chunk: Buffer) => {
      const text = chunk.toString("utf8").replace(/^(?=.)/gm, `[${stream}] `);
      this.output.push(text.endsWith("\n") ? text : `${text}\n`);
      kept += text.length;
      while (kept > OUTPUT_BYTES && this.output.length > 1) kept -= this.output.shift()!.length;
    };
    this.app.process().stdout?.on("data", keep("out"));
    this.app.process().stderr?.on("data", keep("err"));
    this.page = await this.app.firstWindow();
    await this.app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0];
      window?.setContentSize(1440, 900);
      window?.center();
    });
    await this.page.waitForLoadState("domcontentloaded");
  }

  /**
   * Quits the app and hands back its video. The engine keeps running, as it does for a person.
   * An app that has not quit within QUIT_MS is killed, so the run carries on, and says so in the
   * job log with the app's last output and what of it was still running, attached to the report.
   */
  async quit(info: TestInfo): Promise<void> {
    const app = this.app;
    const launch = this.launches;
    const video = this.page?.video();
    const child = app.process();
    const exited = new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) return done();
      child.once("exit", () => done());
    });
    const closed = app.close().catch(() => undefined);
    const inTime = await Promise.race([closed.then(() => true), sleep(QUIT_MS).then(() => false)]);
    if (!inTime) {
      const alive = child.exitCode === null && child.signalCode === null;
      const report = [
        `app did not quit within ${QUIT_MS / 1000}s (launch ${launch}, pid ${child.pid}): ${alive ? "still running, killing it" : "exited, but its output is still held open"}`,
        `processes under it or on this run's scratch folder:\n${processTree(child.pid, this.scratch.root) || "(none)"}`,
        `its last output:\n${this.output.join("") || "(none)"}`,
      ].join("\n\n");
      const file = info.outputPath(`app-output-launch-${launch}.txt`);
      writeFileSync(file, report);
      await info.attach(`app output (launch ${launch}, did not quit)`, { path: file, contentType: "text/plain" });
      const tail = report.split("\n").slice(-80).join("\n");
      console.error(`\n${"-".repeat(72)}\n${tail}\n${"-".repeat(72)}\n(full output: ${file})`);
      if (alive) child.kill("SIGKILL");
      await Promise.race([exited, sleep(10_000)]);
    }
    const path = await video?.path().catch(() => undefined);
    if (path && existsSync(path)) await info.attach(`video (launch ${launch})`, { path, contentType: "video/webm" });
  }

  /**
   * Stops the scratch engine, which outlives the app by design, and what it
   * started that outlives it in turn (the agents' MCP host, dictation's
   * server): every process whose command line names this run's scratch folder.
   */
  stopEngine(): void {
    const file = join(this.scratch.data, "daemon.json");
    try {
      if (existsSync(file)) process.kill(JSON.parse(readFileSync(file, "utf8")).pid as number);
    } catch {
      // Already gone.
    }
    if (process.platform === "win32") return;
    try {
      execFileSync("pkill", ["-f", this.scratch.root]);
    } catch {
      // pkill exits 1 when nothing matched.
    }
  }

  /**
   * One step a person would see: pictured into the report and into the
   * storyboard, numbered across the run so the pictures read in order.
   */
  async step(info: TestInfo, name: string): Promise<void> {
    shots += 1;
    const n = shots;
    const file = join(out, "steps", `${String(n).padStart(2, "0")}-${slug(name)}.png`);
    mkdirSync(join(out, "steps"), { recursive: true });
    await this.page.screenshot({ path: file, animations: "disabled", caret: "hide" });
    await info.attach(`${String(n).padStart(2, "0")} ${name}`, { path: file, contentType: "image/png" });
    storyboard.push({ n, scenario: info.title, name, file });
  }

  /** `slatectl` against the scratch engine, from inside the scratch repos folder, as an agent would run it. */
  async cli(args: string[], cwd = this.scratch.spaces): Promise<string> {
    const { stdout } = await promisify(execFile)(engine, ["cli", ...args], {
      cwd,
      env: cleanEnv({ COMMANDSLATE_DATA_DIR: this.scratch.data }),
      timeout: TURN_MS,
    });
    return stdout;
  }

  /** The engine's threads, read from its store: what survives a restart is what counts. */
  threadsOnDisk(): ThreadOnDisk[] {
    const file = join(this.scratch.data, "commandslate.sqlite");
    if (!existsSync(file)) return [];
    // The engine writes while this reads: wait out its lock instead of failing with "database is locked".
    const db = new DatabaseSync(file, { readOnly: true, timeout: 5_000 });
    try {
      const rows = db.prepare("SELECT record FROM threads ORDER BY workspace, position").all() as { record: string }[];
      return rows.map((row) => JSON.parse(row.record) as ThreadOnDisk);
    } finally {
      db.close();
    }
  }
}

type ThreadOnDisk = { id: string; title?: string; parentId?: string | null; archivedAt?: string | null; pinned?: boolean; [key: string]: unknown };

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** Every step pictured this run, written out as one page by `writeStoryboard`. */
const storyboard: { n: number; scenario: string; name: string; file: string }[] = [];

/** A single page of every step's picture in order, beside the run's videos: the run at a glance. */
export function writeStoryboard(results: Record<string, string>): string {
  const groups = new Map<string, typeof storyboard>();
  for (const s of storyboard) groups.set(s.scenario, [...(groups.get(s.scenario) ?? []), s]);
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const sections = [...groups]
    .map(([scenario, steps]) => {
      const result = results[scenario] ?? "not run";
      const figures = steps
        // Inlined, so the one file can be sent or published on its own.
        .map((s) => `<figure><img loading="lazy" src="data:image/png;base64,${readFileSync(s.file).toString("base64")}"><figcaption>${s.n}. ${esc(s.name)}</figcaption></figure>`)
        .join("");
      return `<section><h2><span class="r ${result}">${result}</span>${esc(scenario)}</h2><div class="grid">${figures}</div></section>`;
    })
    .join("");
  const html = `<!doctype html><meta charset="utf-8"><title>CommandSlate threads end-to-end</title>
<style>body{font:14px system-ui;background:#151618;color:#e6e6e6;margin:32px}h1{font-size:20px}h2{font-size:15px;margin:32px 0 12px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(420px,1fr));gap:16px}figure{margin:0;background:#1d1e21;border:1px solid #2c2d31;border-radius:8px;overflow:hidden}
img{width:100%;display:block;cursor:zoom-in}figcaption{padding:8px 10px;color:#aaa}.r{font-size:11px;text-transform:uppercase;padding:2px 6px;border-radius:4px;margin-right:8px;background:#444}
.passed{background:#1f6f43}.failed,.timedOut,.interrupted{background:#8a2a2a}.skipped{background:#555}</style>
<h1>CommandSlate threads, end to end</h1><p>The real app on a real engine with a real agent (${esc(MODEL)}). Videos and traces are in the Playwright report (report/index.html).</p>${sections}
<dialog id="z" style="padding:0;border:0;max-width:96vw;background:none"><img style="max-width:96vw;max-height:94vh;cursor:zoom-out"></dialog>
<script>const z=document.getElementById("z");z.onclick=()=>z.close();document.querySelectorAll("figure img").forEach(i=>i.onclick=()=>{z.querySelector("img").src=i.src;z.showModal()})</script>`;
  const file = join(out, "storyboard.html");
  writeFileSync(file, html);
  return file;
}

/** Waits until a locator shows, for as long as an agent turn may take. */
export const shows = (locator: Locator, timeout = TURN_MS) => expect(locator).toBeVisible({ timeout });

/** The space the e2e runs set up on the first run; its folder is `default-space` in the scratch spaces folder. */
export const FIRST_SPACE = "Default space";

/**
 * A project made by its name. On the first run the board opens on a new thread
 * with no project (home1), so New project is opened from the sidebar; an
 * engine without home1 has it open already. Creating it opens its hub.
 */
export async function firstSpace(page: Page, name = FIRST_SPACE): Promise<void> {
  const field = page.locator("[role=dialog] [data-field=project-name]");
  const newSpace = page.locator("[data-action=new-space]").first();
  await expect(field.or(newSpace).first()).toBeVisible({ timeout: 30_000 });
  if (!(await field.isVisible())) await newSpace.click();
  await field.fill(name, { timeout: 30_000 });
  await page.locator("[role=dialog] [data-action=space-create]").click({ timeout: 30_000 });
  await expect(page.locator("[role=dialog]")).toHaveCount(0, { timeout: 30_000 });
}

/** Adds folders from anywhere to the open project through its hub, the folder dialog answered with [folders]. */
export async function addFolders(slate: Slate, folders: string[]): Promise<void> {
  await slate.app.evaluate((_electron, picked) => {
    process.env.CS_DESKTOP_PICK = picked;
  }, folders.join(delimiter));
  await slate.page.locator("[data-action=hub-add-folders]").click({ timeout: 30_000 });
}

/**
 * Names a project on the hub's New project, which opens the palette on its
 * New project page: Name a folder, then the name. `createProject` makes it.
 */
export async function nameProject(page: Page, name: string): Promise<void> {
  await page.locator("[data-action=new-project]").click();
  await page.locator("[data-item='newProject:name']").click();
  await page.locator("[data-palette] input").fill(name);
}

/** [name]'s row in the hub's folders, opened from the hub's foot. */
export async function projectRow(page: Page, name: string): Promise<Locator> {
  await page.locator("[data-action=hub-folders]").click({ timeout: 15_000 });
  const row = page.locator(`[role=dialog] [data-project-row="${name}"]`);
  await shows(row, 15_000);
  return row;
}

/** Makes the project `nameProject` named: a folder in the space, git-initialised and linked. */
export const createProject = (page: Page) => page.locator("[data-item='newProject:create']").click();

/** Opens the open thread's deck, which starts shut, if it is shut. */
export async function openDeck(page: Page): Promise<void> {
  const show = page.locator("[data-action=deck-show]").filter({ visible: true });
  if (await show.count()) await show.first().click();
}

/**
 * Opens the model chip's panel on [agent]'s tab and picks [model] there (a pattern for the
 * model list), or that agent's first model. The stills spread their threads across agents
 * so the website's pictures are not all one agent's.
 */
export async function pickModel(page: Page, agent: string, model?: string): Promise<void> {
  const panel = page.locator("[role=listbox]").filter({ visible: true });
  await page.locator("[data-action=model]").last().click();
  await page.locator(`[data-tab="${agent}"]`).filter({ visible: true }).click();
  const options = panel.locator(`[role=option][data-agent="${agent}"]`);
  await (model ? options.filter({ hasText: new RegExp(`^${model}`, "i") }) : options).first().click();
  // A model on another agent closes the panel; one on the same agent leaves it open.
  if (await panel.count()) await page.keyboard.press("Escape");
}

/** Each stills thread's agent in turn: Claude on [claudeModel], then Codex, Grok and Antigravity on their first models. */
export const stillsAgent = (i: number, claudeModel = "Haiku"): { agent: string; model?: string } =>
  [{ agent: "claude", model: claudeModel }, { agent: "codex" }, { agent: "grok" }, { agent: "antigravity" }][i % 4]!;

/**
 * The theme every website still wears: Default's dark side, the app's own
 * look out of the box (operator, 2026-12-09). Default is no pinned theme, so a
 * stills spec writes these into the scratch settings before launch:
 * `themeId` unset and `themeMode` dark.
 */
export const STILLS_LOOK = { themeId: null, themeMode: "dark" } as const;

/**
 * What no still may have over it: the GitHub star card (src/renderer/starPrompt.ts),
 * which a signed-in gh asks after the first thread, answered "never" ahead.
 * A stills spec writes it into the scratch settings beside STILLS_LOOK.
 */
export const STILLS_QUIET = { starPrompt: { threads: 0, days: [], askedAt: 0, outcome: "never" } } as const;

/** The deck Default's dark side wears, as the window reports it in `data-theme` (THEMES in src/renderer/lib/theme.ts). */
export const STILLS_THEME = "carbon";

/**
 * The thread rows every website still shows: the One line preset (provider
 * and title, then checks, diff and the agent's state at the end), so the
 * sidebar fits more threads and reads cleanly (operator, 2026-12-14). A copy
 * of `ROW_PRESETS.oneLine` (src/renderer/sidebar/rowLayout.ts), which pulls
 * in the store and so is not imported here. A stills spec pins it as
 * `threadRows` beside `themeId`; the staged stills' Storybook samples pin
 * the same preset (.storybook/samples/stage.ts, review.ts, ship.ts). `v` is
 * the stored layout's version (ROW_LAYOUT_VERSION): without it a layout with
 * no ticket gets one put back on a line of its own.
 */
export const STILLS_ROWS = {
  lines: [{ start: ["provider", "title"], end: ["ci", "diff", "agentState"] }],
  density: "comfortable",
  v: 2,
};

/**
 * The sidebar rows every website still turns on: Team, so the space's Scoper
 * (every new space has one) sits under it. It shows by default; a stills spec
 * still pins it as `sidebarRows` beside `threadRows`, so a changed default
 * leaves the stills as they are.
 */
export const STILLS_SIDEBAR = ["team"];

/**
 * The thread list's and the deck's widths in the stills, in px, the same on
 * both sides so the chat sits centred between them (operator, 2026-12-07).
 * 300 is the deck's own minimum (PANEL_LIMITS.dock.min), so the two can match;
 * it is the sidebar's minimum too, its space rail included (its default is 356). Written into `cs.sizes` as `sidebar` and `dock`.
 */
export const STILLS_SIDEBAR_WIDTH = 300;
export const STILLS_DOCK_WIDTH = 300;
/** The deck at half of what the sidebar leaves (1440 wide): the plan still's chat and diff side by side. */
export const STILLS_HALF_DOCK_WIDTH = 570;
/** The deck at a third of the window: the website stills' Browser and the work beside the chat. */
export const STILLS_THIRD_DOCK_WIDTH = 480;

/**
 * Names every agent's system account in the scratch data at [dataDir] before
 * launch: a named account never shows its email, so none reaches a still.
 * Accounts added during the run are not named; no still adds one.
 */
export function nameStillsAccounts(dataDir: string, name = "Work"): void {
  const file = join(dataDir, "harness-accounts", "accounts.json");
  const root = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, unknown>>) : {};
  for (const harness of ["claude", "codex", "grok", "antigravity"]) root[harness] = { ...root[harness], ambientNickname: name };
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(root, null, 2));
}

/**
 * Fails unless the window wears the stills' look: Default in dark, standard
 * colour vision and no backdrop. Never a scene, and never whatever theme a
 * turn might have left behind.
 */
export async function expectStillsLook(page: Page): Promise<void> {
  const look = await page.evaluate(() => {
    const d = document.documentElement.dataset;
    return { theme: d.theme ?? null, vision: d.vision ?? null, backdrop: d.backdrop ?? null };
  });
  expect(look, "the stills' look: Default in dark, no backdrop").toEqual({ theme: STILLS_THEME, vision: "standard", backdrop: null });
}
