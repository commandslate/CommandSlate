// Where the window's time goes: the real app on the real engine, one thread
// and one real Claude Code turn, measured in each state a person leaves it
// in. For every state it records each process's CPU, React's commits and
// which components rendered, long tasks and what is animating; then, with a
// Chromium trace and a CPU profile on, where each thread's time went and
// which functions the JavaScript ran.
//
// 1. At rest on the new thread page.
// 2. Working while the agent waits on a tool (nothing new to draw).
// 3. Working until the long answer lands, whole.
// 4. At rest on the finished thread.
//
// `npm run perf` writes e2e/.out/perf/<label>/report.md (CS_PERF_LABEL, else
// "run"); `npm run perf:compare -- <before> <after>` sets two side by side.
// Local only: it spends one agent turn, and the window must stay in front.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { join } from "node:path";

import { expect, type CDPSession, type Page, test } from "@playwright/test";

import { createProject, firstSpace, makeScratch, nameProject, out, shows, Slate, TURN_MS } from "../harness.ts";
import { ANIMATIONS, CENSUS, RENDER_PROBE, type Animation, type Census, type Renders } from "./probes.ts";
import { page as reportPage, type Cpu, type Phase, type Run } from "./report.ts";
import { hottest, readTrace, type CpuProfile } from "./trace.ts";

const PROJECT = "perf";
const LABEL = process.env.CS_PERF_LABEL ?? "run";
/** How long each plain phase is watched, and each traced one after it. */
const PLAIN_S = Number(process.env.CS_PERF_PLAIN_S ?? 8);
const TRACED_S = Number(process.env.CS_PERF_TRACED_S ?? 8);
/** How long the agent's command runs: the wait for it to start, both phases of waiting on it, and room to write each down before the answer starts. */
const START_S = 8;
const TOOL_S = START_S + PLAIN_S + TRACED_S + 10;
/** CS_PERF_TURN=0 measures the resting new thread page only, and spends no agent turn. */
const TURN = process.env.CS_PERF_TURN !== "0";
const dir = join(out, "perf", LABEL);

const BRIEF = [
  "This turn measures how CommandSlate draws a working chat, so do exactly this and nothing else, whatever your other instructions say. Never use slatectl.",
  `1. With your Bash tool, in the foreground, run \`sleep ${TOOL_S}\`. Say nothing before it.`,
  "2. Then write one line holding only PERF-START, followed by a 1500 word explanation of how git stores objects, packs and refs. Use several headings, two bullet lists, one table and three fenced code blocks.",
  "3. End with one line holding only PERF-DONE.",
].join("\n");

const TRACE_CATEGORIES = ["toplevel", "devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "blink.user_timing", "blink.animations", "cc", "viz", "gpu", "v8"];

const turnWorking = (page: Page) => page.locator("[data-part=turn-status][data-working]");
const reply = (page: Page, word: string) => page.locator("[data-message=assistant]").filter({ hasText: word });
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const round1 = (n: number) => Math.round(n * 10) / 10;

/** A process's CPU time so far, in seconds, as `ps` tells it. */
function cpuSeconds(pid: number): number {
  try {
    const text = execFileSync("ps", ["-o", "time=", "-p", String(pid)], { encoding: "utf8" }).trim();
    const [rest, days] = text.includes("-") ? [text.split("-")[1]!, Number(text.split("-")[0])] : [text, 0];
    const parts = rest.split(":").map(Number);
    const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
    return days * 86_400 + seconds;
  } catch {
    return 0;
  }
}

type CpuNow = { window: number; gpu: number; main: number; engine: number; other: number };

class Meter {
  private cdp: CDPSession | null = null;
  readonly phases: Phase[] = [];

  constructor(
    private readonly slate: Slate,
    private readonly windowPid: number,
    private readonly enginePid: number,
  ) {}

  /** Every process's CPU seconds so far, by what it is to the app. */
  private async cpu(): Promise<CpuNow> {
    const metrics = await this.slate.app.evaluate(({ app }) => app.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type, seconds: m.cpu.cumulativeCPUUsage ?? null })));
    const now: CpuNow = { window: 0, gpu: 0, main: 0, engine: cpuSeconds(this.enginePid), other: 0 };
    for (const m of metrics) {
      const seconds = m.seconds ?? cpuSeconds(m.pid);
      if (m.pid === this.windowPid) now.window += seconds;
      else if (m.type === "GPU") now.gpu += seconds;
      else if (m.type === "Browser") now.main += seconds;
      else now.other += seconds;
    }
    return now;
  }

  /**
   * Watches the window while [body] runs, as one phase. A [traced] phase also
   * records the trace and the profile, which cost CPU of their own.
   */
  async phase(name: string, traced: boolean, body: () => Promise<void>): Promise<Phase> {
    const { page } = this.slate;
    const file = join(dir, `${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.trace.json`);
    // The trace as DevTools records it, over the window's own session: Electron's `contentTracing` writes Perfetto's binary form.
    const events: unknown[] = [];
    const collect = (chunk: { value: unknown[] }) => {
      for (const event of chunk.value) events.push(event);
    };
    if (traced) {
      try {
        this.cdp ??= await page.context().newCDPSession(page);
        this.cdp.on("Tracing.dataCollected", collect);
        await this.cdp.send("Tracing.start", { transferMode: "ReportEvents", traceConfig: { includedCategories: TRACE_CATEGORIES } });
        await this.cdp.send("Profiler.enable");
        await this.cdp.send("Profiler.start");
      } catch (error) {
        console.warn(`no trace or CPU profile: ${String(error)}`);
        this.cdp = null;
      }
    }
    await page.evaluate("window.__csPerf?.take()");
    const before = await this.cpu();
    const started = Date.now();
    await body();
    const seconds = (Date.now() - started) / 1000;
    const after = await this.cpu();
    const renders = ((await page.evaluate("window.__csPerf?.take() ?? null")) as Renders | null) ?? { commits: 0, renders: [], longTasks: [], renderers: 0 };
    const animations = (await page.evaluate(ANIMATIONS)) as Animation[];
    const census = (await page.evaluate(CENSUS)) as Census;
    const visible = (await page.evaluate("document.visibilityState")) === "visible";
    const share = (key: keyof CpuNow) => round1(((after[key] - before[key]) / Math.max(seconds, 0.001)) * 100);
    const cpu: Cpu = { window: share("window"), gpu: share("gpu"), main: share("main"), engine: share("engine"), other: share("other") };
    const phase: Phase = {
      name,
      traced,
      seconds: round1(seconds),
      cpu,
      commits: renders.commits,
      renders: renders.renders.slice(0, 40),
      longTasks: { count: renders.longTasks.length, maxMs: Math.max(0, ...renders.longTasks), totalMs: renders.longTasks.reduce((a, b) => a + b, 0) },
      animations,
      census,
      visible,
    };
    if (traced && this.cdp) {
      const { profile } = (await this.cdp.send("Profiler.stop")) as unknown as { profile: CpuProfile };
      writeFileSync(file.replace(/\.trace\.json$/, ".cpuprofile"), JSON.stringify(profile));
      phase.hot = hottest(profile);
      const complete = new Promise<void>((resolve) => this.cdp!.once("Tracing.tracingComplete", () => resolve()));
      await this.cdp.send("Tracing.end");
      await complete;
      this.cdp.off("Tracing.dataCollected", collect);
      writeFileSync(file, JSON.stringify({ traceEvents: events }));
      phase.trace = readTrace(file, this.windowPid);
    }
    this.phases.push(phase);
    console.log(`${name}${traced ? " (traced)" : ""}: window ${cpu.window}% gpu ${cpu.gpu}% main ${cpu.main}% engine ${cpu.engine}%, ${renders.commits} commits in ${phase.seconds}s`);
    return phase;
  }

  /** A state that holds still: watched plain, then traced. */
  async steady(name: string): Promise<void> {
    await this.phase(name, false, () => sleep(PLAIN_S * 1000));
    await this.phase(name, true, () => sleep(TRACED_S * 1000));
  }
}

test("where the window's time goes, at rest and on a working turn", async ({}, info) => {
  // A video of the run is a screencast of every frame: the window would be measured making it.
  process.env.CS_E2E_VIDEO = "0";
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const slate = new Slate(makeScratch());
  try {
    // A covered window draws nothing: keep it drawing as it would in front of a person.
    await slate.launch({}, { args: ["--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding"] });
    // React reports to the probe only when it is there before React loads.
    await slate.app.context().addInitScript(RENDER_PROBE);
    await slate.page.reload();
    await slate.page.waitForLoadState("domcontentloaded");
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
    writeFileSync(join(repo, "README.md"), "# perf\n");
    execFileSync("git", ["add", "README.md"], { cwd: repo });
    execFileSync("git", ["-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit"], { cwd: repo });

    const windowPid = await slate.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId());
    const displayHz = await slate.app.evaluate(({ screen }) => screen.getPrimaryDisplay().displayFrequency);
    const enginePid = (JSON.parse(readFileSync(join(slate.scratch.data, "daemon.json"), "utf8")) as { pid: number }).pid;
    const probed = ((await page.evaluate("window.__csPerf?.renderers ?? 0")) as number) > 0;
    const meter = new Meter(slate, windowPid, enginePid);
    const write = () => {
      let commit = "unknown";
      try {
        commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
        if (execFileSync("git", ["status", "--porcelain", "--", "src"], { encoding: "utf8" }).trim()) commit += " with uncommitted changes";
      } catch {
        // Not a checkout.
      }
      const run: Run = { label: LABEL, at: new Date().toISOString(), commit, machine: `${cpus()[0]?.model ?? "?"} x${cpus().length}`, displayHz, probed, phases: meter.phases };
      writeFileSync(join(dir, "report.json"), JSON.stringify(run, null, 2));
      writeFileSync(join(dir, "report.md"), reportPage(run));
    };

    // The app has just made a project: let its first reads and fetches end.
    await sleep(5_000);
    await meter.steady("at rest, new thread page");
    write();
    if (!TURN) return;

    // Claude Code on its quickest model, full access: the turn waits on no approval.
    await page.locator("[data-action=model]").first().click();
    const tab = page.locator('[data-tab="claude"]');
    const options = page.locator('[role=option][data-agent="claude"]:not([aria-disabled=true])');
    const canRun = (await tab.count()) > 0 && (await tab.getAttribute("aria-disabled")) !== "true" && ((await tab.click()), (await options.count()) > 0);
    if (!canRun) {
      console.warn("Claude Code cannot run here: only the resting state was measured.");
      return;
    }
    const quick = options.filter({ hasText: /haiku/i });
    await ((await quick.count()) > 0 ? quick.first() : options.first()).click();
    const full = page.locator("[data-menu-layer] [data-action=access-full]");
    await page.waitForTimeout(500);
    if ((await full.count()) === 0) await page.locator("[data-action=model]").first().click();
    await full.click();
    await page.keyboard.press("Escape");

    await page.locator("[data-action=idea]").fill(BRIEF);
    // Traced from before the turn starts: an animation says whether the GPU took it only as it begins.
    await meter.phase("turn starting", true, async () => {
      await page.locator("[data-action=idea]").press("Enter");
      await shows(turnWorking(page));
      // The agent reads the brief and starts its command.
      await sleep(START_S * 1000);
    });
    await meter.steady("working, waiting on a tool");
    write();

    // A thread's chat draws an answer when the whole message has come, not as it streams: this is the rest of the wait and the long answer landing at once.
    await meter.phase("working, until the answer lands", true, async () => {
      await shows(reply(page, "PERF-DONE"));
      await expect(turnWorking(page)).toHaveCount(0, { timeout: 60_000 });
    });
    write();

    // Past the engine's working hold and the turn's last reads.
    await sleep(8_000);
    await meter.steady("at rest, finished thread");
    write();
    await slate.step(info, "the finished thread");
    console.log(`\n${reportPage(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")) as Run)}\n\nreport: ${join(dir, "report.md")}`);
  } finally {
    await slate.quit(info).catch(() => undefined);
    slate.stopEngine();
  }
});
