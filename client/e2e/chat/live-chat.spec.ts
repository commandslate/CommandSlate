// The live chat, on every harness side by side (COM-229): a window per
// harness, each its own app, engine and scratch home, each running the same
// real agent turn in Collapsed, Hide successful and Quiet. While a turn
// streams, a watcher in the page reads the chat's rows every frame and
// writes down
//
// - a row that was shown and is gone (or moved above one it was below),
//   which the chat must never do;
// - how far the line being read moves while the chat is scrolled up, which
//   must be nothing;
// - how far the view falls behind the foot while it follows, a bounce.
//
// Each harness's findings go to e2e/.out/chat/<harness>.json, with the text
// of any row that went, and the steps are pictured into the report.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { createProject, makeScratch, nameProject, out, shows, Slate, TURN_MS } from "../harness.ts";

const HARNESSES = (process.env.CS_E2E_HARNESSES ?? "claude,codex,grok,antigravity").split(",").filter(Boolean);
const MODES = [
  { id: "collapsed", label: "Collapsed" },
  { id: "hideSuccessful", label: "Hide successful" },
  { id: "quiet", label: "Quiet" },
] as const;
const PROJECT = "chat-live";

/** One turn with every kind of row the folds care about: reads, a failing and a slow command, words between, a question, a sub-agent. */
const BRIEF = (n: number) =>
  [
    `This turn tests how the chat shows your work (run ${n}). Do these steps in order, one tool call at a time, thinking briefly before each:`,
    "1. List the files at the root of the repo.",
    "2. Read README.md.",
    "3. Run the shell command `ls does-not-exist`. It fails; that is expected, carry on.",
    "4. Write one short sentence on what you have found so far.",
    "5. Run the shell command `sleep 6 && echo slept`.",
    '6. With your CommandSlate ask_operator tool, ask me "Red or blue?" with the two options Red and Blue, and wait for my answer. If you have no such tool, skip this step.',
    "7. If you can start a sub-agent, start one whose only job is to reply with the word SUB using no tools. If you cannot, skip this step.",
    "8. Run the shell command `sleep 4 && echo done`.",
    "Then reply with DONE- followed by the colour I picked in capitals (DONE-NONE if you skipped step 6), and nothing else.",
  ].join("\n");

/** What the watcher found in one turn. */
type Findings = {
  samples: number;
  removed: { key: string; text?: string; at: number }[];
  reordered: { keys: string[]; at: number }[];
  /** While scrolled up: the most the line being read moved, in pixels, and how often it moved at all. */
  anchor?: { key: string; maxDrift: number; moves: number; frames: number; log: string[] };
  /** While following the foot: the most the view fell behind it, and the frames it was more than 8px behind. */
  foot: { maxGap: number; behind: number; frames: number; log?: string[] };
};

/**
 * The watcher, run in the page: every frame it reads the chat's rows. Only a
 * row inside the span still drawn counts as gone, since the list draws only
 * the rows near the view.
 */
function startWatching(): void {
  type W = Findings & { stop: boolean; anchorAt?: { key: string; top: number }; settleUntil?: number; lastState?: string };
  const w: W = { samples: 0, removed: [], reordered: [], foot: { maxGap: 0, behind: 0, frames: 0 }, stop: false };
  (window as unknown as { __csWatch: W }).__csWatch = w;
  const scrollParent = (el: HTMLElement | null): HTMLElement | null => {
    for (let at = el?.parentElement; at; at = at.parentElement) if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) return at;
    return null;
  };
  const texts = new Map<string, string>();
  let prev: string[] = [];
  const t0 = performance.now();
  // While the line is held: who moves the view. Each write to the scroll, each scrollIntoView and focus, with its
  // stack; and each scroll no code wrote (the browser's own: scroll anchoring, a focus).
  let traced: HTMLElement | null = null;
  let wrote = false;
  const trace = (what: string) => {
    if (!w.anchorAt || !w.anchor || w.anchor.log.length >= 60) return;
    const stack = (new Error().stack ?? "").split("\n").slice(2, 8).map((l) => l.trim().replace(/\(.*\/(src|node_modules)\//, "($1/")).join(" < ");
    w.anchor.log.push(`${Math.round(performance.now() - t0)}ms ${what} @ ${stack}`);
  };
  const traceScroller = (scroller: HTMLElement) => {
    if (traced === scroller) return;
    traced = scroller;
    const proto = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => proto.get!.call(scroller),
      set: (v: number) => {
        const was = proto.get!.call(scroller) as number;
        if (Math.abs(was - v) >= 1) (trace(`scrollTop ${Math.round(was)}→${Math.round(v)}`), (wrote = true));
        proto.set!.call(scroller, v);
      },
    });
    for (const name of ["scrollTo", "scrollBy"] as const) {
      const real = scroller[name].bind(scroller) as (...a: unknown[]) => void;
      (scroller as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => (trace(`${name} ${JSON.stringify(a)}`), (wrote = true), real(...a));
    }
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, ...a: unknown[]) {
      if (scroller.contains(this)) (trace(`scrollIntoView ${this.tagName}.${this.className}`), (wrote = true));
      return into.apply(this, a as []);
    };
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, ...a: unknown[]) {
      if (scroller.contains(this)) trace(`focus ${this.tagName} ${this.dataset.action ?? this.className}`);
      return focus.apply(this, a as []);
    };
    let last = scroller.scrollTop;
    scroller.addEventListener("scroll", () => {
      const now = proto.get!.call(scroller) as number;
      if (!wrote && Math.abs(now - last) >= 1) {
        const active = document.activeElement as HTMLElement | null;
        trace(`scroll by the browser ${Math.round(last)}→${Math.round(now)} (focus: ${active?.tagName} ${active?.dataset?.action ?? ""}; in chat ${scroller.contains(active)})`);
      }
      wrote = false;
      last = now;
    });
  };
  const frame = () => {
    if (w.stop) return;
    const message = document.querySelector<HTMLElement>("[data-row] [data-message]");
    const scroller = scrollParent(message);
    if (scroller) traceScroller(scroller);
    if (scroller) {
      const rows = [...scroller.querySelectorAll<HTMLElement>("[data-row]")];
      const keys = rows.map((r) => r.dataset.row!);
      for (const r of rows) texts.set(r.dataset.row!, (r.innerText || "").replace(/\s+/g, " ").slice(0, 140));
      const at = Math.round(performance.now() - t0);
      const index = new Map(prev.map((k, i) => [k, i]));
      const kept = keys.filter((k) => index.has(k)).map((k) => index.get(k)!);
      if (kept.length > 0) {
        const lo = Math.min(...kept);
        const hi = Math.max(...kept);
        const now = new Set(keys);
        for (let i = lo; i <= hi; i++) if (!now.has(prev[i]!)) w.removed.push({ key: prev[i]!, text: texts.get(prev[i]!), at });
        for (let i = 1; i < kept.length; i++)
          if (kept[i]! < kept[i - 1]!) {
            w.reordered.push({ keys: [prev[kept[i - 1]!]!, prev[kept[i]!]!], at });
            break;
          }
      }
      prev = keys;
      if (w.anchorAt) {
        const row = rows.find((r) => r.dataset.row === w.anchorAt!.key);
        if (row && w.anchor) {
          const drift = Math.abs(row.getBoundingClientRect().top - w.anchorAt.top);
          w.anchor.frames += 1;
          w.anchor.maxDrift = Math.max(w.anchor.maxDrift, drift);
          if (drift > 1.5) w.anchor.moves += 1;
          // What the view was doing whenever it moved: the scroll, its size and the content's, and the rows drawn.
          const state = `top ${Math.round(scroller.scrollTop)} view ${Math.round(scroller.clientHeight)} content ${Math.round(scroller.scrollHeight)} drift ${Math.round(drift)}`;
          if (state !== w.lastState && w.anchor.log.length < 60) w.anchor.log.push(`${at}ms ${state} rows ${keys.length} last ${keys.at(-1)}`);
          w.lastState = state;
        }
      } else if (!w.settleUntil || performance.now() > w.settleUntil) {
        const gap = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        w.foot.frames += 1;
        w.foot.maxGap = Math.max(w.foot.maxGap, gap);
        if (gap > 8) {
          w.foot.behind += 1;
          const jump = !!document.querySelector("[data-action=jump-to-latest]");
          if ((w.foot.log ??= []).length < 40)
            w.foot.log.push(`${at}ms gap ${Math.round(gap)} top ${Math.round(scroller.scrollTop)} view ${Math.round(scroller.clientHeight)} content ${Math.round(scroller.scrollHeight)} jump button ${jump} rows ${keys.length} last ${keys.at(-1)}`);
        }
      }
    }
    w.samples += 1;
    requestAnimationFrame(afterPaint);
  };
  // Read once the frame is painted: in a frame's own animation callback the list is as the last task left it, before
  // the ResizeObservers put the view back, a state the operator never sees.
  const painted = new MessageChannel();
  painted.port1.onmessage = frame;
  const afterPaint = () => painted.port2.postMessage(0);
  requestAnimationFrame(afterPaint);
}

/** Scrolls the chat up by [by] pixels and holds the row then at the top of the view as the anchor to watch; false when the chat is too short. */
async function scrollUpAndHold(page: Page, by: number): Promise<boolean> {
  const scrolled = await page.evaluate((by) => {
    const message = document.querySelector<HTMLElement>("[data-row] [data-message]");
    let scroller: HTMLElement | null = null;
    for (let at = message?.parentElement; at; at = at.parentElement)
      if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) {
        scroller = at;
        break;
      }
    if (!scroller || scroller.scrollTop < by + 20) return false;
    // Our scroll up is not the chat falling behind its foot.
    (window as unknown as { __csWatch: { settleUntil?: number } }).__csWatch.settleUntil = performance.now() + 1_000;
    scroller.scrollTop -= by;
    return true;
  }, by);
  if (!scrolled) return false;
  // Let the scroll settle, then take the row a little below the view's top.
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const w = (window as unknown as { __csWatch: Findings & { anchorAt?: { key: string; top: number } } }).__csWatch;
    const message = document.querySelector<HTMLElement>("[data-row] [data-message]");
    let scroller: HTMLElement | null = null;
    for (let at = message?.parentElement; at; at = at.parentElement)
      if (/(auto|scroll)/.test(getComputedStyle(at).overflowY)) {
        scroller = at;
        break;
      }
    if (!scroller) return false;
    const y = scroller.getBoundingClientRect().top + 60;
    const row = [...scroller.querySelectorAll<HTMLElement>("[data-row]")].find((r) => r.getBoundingClientRect().bottom > y);
    if (!row) return false;
    w.anchorAt = { key: row.dataset.row!, top: row.getBoundingClientRect().top };
    w.anchor = { key: row.dataset.row!, maxDrift: 0, moves: 0, frames: 0, log: [] };
    return true;
  });
}

async function releaseAnchor(page: Page): Promise<void> {
  // The scroll back down is ours, not the chat following: the foot is judged again once it settles.
  await page.evaluate(() => {
    const w = (window as unknown as { __csWatch: { anchorAt?: unknown; settleUntil?: number } }).__csWatch;
    w.anchorAt = undefined;
    w.settleUntil = performance.now() + 2_000;
  });
  const jump = page.locator("[data-action=jump-to-latest]");
  if (await jump.count()) await jump.click();
  await page.waitForTimeout(2_000);
}

const stopWatching = (page: Page): Promise<Findings> =>
  page.evaluate(() => {
    const w = (window as unknown as { __csWatch: Findings & { stop: boolean; anchorAt?: unknown } }).__csWatch;
    w.stop = true;
    const { stop: _stop, anchorAt: _anchorAt, ...findings } = w;
    return findings as Findings;
  });

/** Settings > Chat > How much of an agent's work you see, from the app menu. */
async function setMode(slate: Slate, label: string): Promise<void> {
  await slate.app.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.accelerator === "CmdOrCtrl+,") return item;
        const found = item.submenu && find(item.submenu.items);
        if (found) return found;
      }
      return undefined;
    };
    find(Menu.getApplicationMenu()?.items ?? [])?.click();
  });
  const { page } = slate;
  await page.locator("[data-category=chat]").click();
  await page.getByRole("button", { name: "How much of an agent's work you see", exact: true }).click();
  await page.getByRole("menuitemradio", { name: label }).click();
  await expect(page.getByRole("button", { name: "How much of an agent's work you see", exact: true })).toContainText(label);
  // Settings shuts on an Escape inside it; after a menu pick the focus is not there.
  await page.getByRole("button", { name: "How much of an agent's work you see", exact: true }).press("Escape");
  await expect(page.locator("[data-category=chat]")).toHaveCount(0);
}

/** The rows holding an answer with DONE- in it, by row key. */
const doneRows = (page: Page): Promise<{ key: string; text: string }[]> =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("[data-row]")]
      .filter((row) => [...row.querySelectorAll<HTMLElement>("[data-message=assistant]")].some((m) => /DONE-/.test(m.innerText)))
      .map((row) => ({ key: row.dataset.row!, text: row.innerText.trim() })),
  );

/** Waits out the turn, answering its question with Red when one comes; the reply it ended on. [before] are the DONE rows from before it. */
async function runTurn(page: Page, before: string[]): Promise<string | { key: string; text: string }> {
  const working = page.locator("[data-part=turn-status][data-working]");
  const deadline = Date.now() + TURN_MS * 2;
  let answered = false;
  let quietSince = 0;
  while (Date.now() < deadline) {
    const question = page.locator("[data-question]").last();
    if (!answered && (await question.count()) > 0) {
      // Some agents give the options, some ask in words alone: pick Red, or type it.
      const red = question.locator("[data-option=Red], [data-option=red]");
      const options = question.locator("[data-option]");
      if ((await red.count()) > 0) await red.first().click();
      else if ((await options.count()) > 0) await options.first().click();
      else await question.locator("input").fill("Red");
      await question.locator("[data-action=submit]").click();
      answered = true;
    }
    // Only a DONE in a row that was not there before this turn: an earlier turn's ends nothing.
    const done = (await doneRows(page)).filter((row) => !before.includes(row.key));
    if (done.length > 0 && (await working.count()) === 0) return done.at(-1)!;
    // Ended on something else: quiet for a while with no work showing.
    quietSince = (await working.count()) === 0 ? quietSince || Date.now() : 0;
    if (quietSince && Date.now() - quietSince > 20_000) return `ended without DONE: ${(await page.locator("[data-message=assistant]").last().innerText().catch(() => "")).slice(0, 200)}`;
    await page.waitForTimeout(1_000);
    // A line a minute, so the run is not taken for idle through a long turn.
    if (Math.round((deadline - Date.now()) / 1000) % 60 === 0) console.log(`  … still in the turn`);
  }
  throw new Error("the turn did not end in time");
}

/** Lays the windows out two by two over the screen, this worker's in its place. */
async function placeWindow(slate: Slate, index: number, of: number): Promise<void> {
  await slate.app.evaluate(
    ({ BrowserWindow, screen }, { index, of }) => {
      const area = screen.getPrimaryDisplay().workArea;
      const cols = of > 1 ? 2 : 1;
      const rows = Math.ceil(of / cols);
      const width = Math.floor(area.width / cols);
      const height = Math.floor(area.height / rows);
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: area.x + (index % cols) * width, y: area.y + Math.floor(index / cols) * height, width, height });
    },
    { index, of },
  );
}

for (const harness of HARNESSES) {
  test(`live chat on ${harness}: nothing shown goes, the line read stays put`, async ({}, info) => {
    const slate = new Slate(makeScratch());
    const report: { harness: string; model?: string; turns: { mode: string; reply: string; findings: Findings }[]; skipped?: string } = { harness, turns: [] };
    const file = join(out, "chat", `${harness}.json`);
    mkdirSync(join(out, "chat"), { recursive: true });
    try {
      await slate.launch();
      await placeWindow(slate, HARNESSES.indexOf(harness), HARNESSES.length);
      const { page } = slate;

      // First run, as threads.spec does it: a space, one project with a first commit.
      await expect(page.getByText("Before you start")).toBeVisible({ timeout: 30_000 });
      await page.locator("[data-action=not-now]").first().click();
      await page.locator("[data-action=not-now]").first().click();
      await page.getByRole("button", { name: "Choose…" }).click();
      await page.locator("[data-action=continue]").click();
      const spaceDir = `${slate.scratch.spaces}/default-space`;
      const shown = spaceDir.startsWith(`${homedir()}/`) ? spaceDir.slice(homedir().length + 1) : spaceDir;
      // When the Default space is already on disk by then, onboarding asks which space to open.
      const picker = page.getByRole("option", { name: "default-space" });
      await expect(page.getByText(shown).first().or(picker)).toBeVisible({ timeout: 20_000 });
      if (await picker.isVisible()) {
        await picker.click();
        await page.getByRole("button", { name: "Open project" }).click();
      }
      await expect(page.getByText(shown).first()).toBeVisible();
      await nameProject(page, PROJECT);
      await createProject(page);
      const repo = join(slate.scratch.spaces, "default-space", PROJECT);
      await expect.poll(() => existsSync(join(repo, ".git"))).toBe(true);
      writeFileSync(join(repo, "README.md"), "# chat-live\n\nA project the live chat run's agents look at.\n");
      execFileSync("git", ["add", "README.md"], { cwd: repo });
      execFileSync("git", ["-c", "user.name=CommandSlate e2e", "-c", "user.email=e2e@commandslate.invalid", "commit", "-m", "chore: first commit"], { cwd: repo });

      // The harness, its quickest model, full access: no turn waits on an approval.
      await page.locator("[data-action=model]").first().click();
      const tab = page.locator(`[data-tab="${harness}"]`);
      if ((await tab.count()) === 0 || (await tab.getAttribute("aria-disabled")) === "true") {
        report.skipped = `${harness} cannot run here: ${(await tab.getAttribute("title").catch(() => null)) ?? "no tab"}`;
        test.skip(true, report.skipped);
      }
      await tab.click();
      const options = page.locator(`[role=option][data-agent="${harness}"]:not([aria-disabled=true])`);
      if ((await options.count()) === 0) {
        report.skipped = `${harness} is not installed or signed in`;
        test.skip(true, report.skipped);
      }
      const quick = options.filter({ hasText: /haiku|mini|fast|flash/i });
      const pick = (await quick.count()) > 0 ? quick.first() : options.first();
      report.model = (await pick.getAttribute("data-model")) ?? undefined;
      await pick.click();
      // A model on another agent's tab changes the agent, which shuts the menu: open it again for the access.
      const full = page.locator("[data-menu-layer] [data-action=access-full]");
      await page.waitForTimeout(500);
      if ((await full.count()) === 0) await page.locator("[data-action=model]").first().click();
      await full.click();
      await page.keyboard.press("Escape");
      await slate.step(info, `${harness}: on ${report.model}, full access`);

      // Every row an earlier turn ended on, though it may be off the drawn part of the list.
      const doneSeen = new Set<string>();
      for (const [n, mode] of MODES.entries()) {
        if (n > 0) await setMode(slate, mode.label);
        if (n === 0) {
          await page.locator("[data-action=idea]").fill(BRIEF(n + 1));
          await page.locator("[data-action=idea]").press("Enter");
        } else {
          await page.locator("[data-action=compose]").click();
          await page.keyboard.insertText(BRIEF(n + 1));
          await page.locator("[data-action=send]").click();
        }
        await shows(page.locator("[data-message=user]").filter({ hasText: `(run ${n + 1})` }), 30_000);
        await page.evaluate(startWatching);
        // Partway in, scrolled up for a while: the line read must not move as the turn streams.
        const reading = (async () => {
          await page.waitForTimeout(20_000);
          if (await scrollUpAndHold(page, 160)) {
            await slate.step(info, `${harness} · ${mode.label}: scrolled up mid-turn`);
            await page.waitForTimeout(20_000);
            await releaseAnchor(page);
          }
        })();
        const ended = await runTurn(page, [...doneSeen]);
        const reply = typeof ended === "string" ? ended : ended.text;
        if (typeof ended !== "string") doneSeen.add(ended.key);
        await reading;
        const findings = await stopWatching(page);
        report.turns.push({ mode: mode.id, reply, findings });
        console.log(
          `${harness} · ${mode.label}: ${reply.slice(0, 40)} · ${findings.samples} frames · ${findings.removed.length} rows went · ${findings.reordered.length} moved · ` +
            (findings.anchor ? `line read moved ≤${findings.anchor.maxDrift.toFixed(1)}px · ` : "not scrolled up · ") +
            `foot behind ≤${findings.foot.maxGap.toFixed(0)}px`,
        );
        writeFileSync(file, JSON.stringify(report, null, 2));
        await slate.step(info, `${harness} · ${mode.label}: turn ended on ${reply.slice(0, 40)}`);
      }
    } finally {
      writeFileSync(file, JSON.stringify(report, null, 2));
      await info.attach(`${harness} findings`, { path: file, contentType: "application/json" });
      await slate.quit(info).catch(() => undefined);
      slate.stopEngine();
    }

    // Judged once every mode has run, so one finding does not hide the others.
    for (const turn of report.turns) {
      expect.soft(turn.findings.removed, `${harness} · ${turn.mode}: rows that went`).toEqual([]);
      expect.soft(turn.findings.reordered, `${harness} · ${turn.mode}: rows that moved above another`).toEqual([]);
      if (turn.findings.anchor) expect.soft(turn.findings.anchor.maxDrift, `${harness} · ${turn.mode}: the line read moved (px)`).toBeLessThanOrEqual(1.5);
    }
  });
}
