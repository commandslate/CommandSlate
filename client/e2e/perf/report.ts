// What a measurement run found, as the file it writes and the page a person reads.
import type { Animation, Census } from "./probes.ts";
import type { Hot, TraceSummary } from "./trace.ts";

/** Each process's share of one CPU core over a phase, 0 to 100 (and more on several cores). */
export type Cpu = { window: number; gpu: number; main: number; engine: number; other: number };

export type Phase = {
  name: string;
  /** Recorded with the trace and the profiler on: its CPU reads high, so compare CPU on the plain phases. */
  traced: boolean;
  seconds: number;
  cpu: Cpu;
  commits: number;
  /** Components by how often they rendered, most first. */
  renders: [string, number, string?][];
  longTasks: { count: number; maxMs: number; totalMs: number };
  animations: Animation[];
  census: Census;
  /** False when the window was hidden or covered: it draws nothing then, and the phase says nothing. */
  visible: boolean;
  trace?: TraceSummary;
  hot?: { seconds: number; scriptMs: number; top: Hot[] };
};

export type Run = {
  label: string;
  at: string;
  commit: string;
  machine: string;
  displayHz: number;
  /** Whether React reported to the probe; without it the commit and render counts are all zero. */
  probed: boolean;
  phases: Phase[];
};

const per = (n: number, seconds: number) => (seconds > 0 ? Math.round((n / seconds) * 10) / 10 : 0);
const row = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;

/** One run as a page: the table first, then each phase's detail. */
export function page(run: Run): string {
  const lines = [
    `# CommandSlate client measurement: ${run.label}`,
    "",
    `${run.at}, commit ${run.commit}, ${run.machine}, display ${run.displayHz} Hz.`,
    run.probed ? "" : "\nReact did not report to the probe: commit and render counts are missing.\n",
    "CPU is each process's share of one core. Phases marked traced ran with the trace and profiler on, so their CPU reads high.",
    "",
    row(["Phase", "s", "Window %", "GPU %", "Main %", "Engine %", "Commits/s", "Long tasks", "Frames/s", "Nodes", "Heap MB"]),
    row(Array(11).fill("---")),
    ...run.phases.map((p) =>
      row([
        `${p.name}${p.traced ? " (traced)" : ""}${p.visible ? "" : " (NOT VISIBLE)"}`,
        p.seconds,
        p.cpu.window,
        p.cpu.gpu,
        p.cpu.main,
        p.cpu.engine,
        per(p.commits, p.seconds),
        p.longTasks.count ? `${p.longTasks.count} (max ${p.longTasks.maxMs} ms)` : "0",
        p.trace ? p.trace.framesDrawnPerS : "",
        p.census.nodes,
        p.census.heapMb,
      ]),
    ),
  ];
  for (const p of run.phases) {
    lines.push("", `## ${p.name}${p.traced ? " (traced)" : ""}`, "");
    if (p.renders.length) {
      lines.push(`Renders in ${p.seconds} s (${p.commits} commits):`, "", row(["Component", "Renders", "Per s", "Made to by"]), row(["---", "---", "---", "---"]));
      for (const [name, count, why] of p.renders.slice(0, 20)) lines.push(row([name, count, per(count, p.seconds), why ?? ""]));
      lines.push("");
    }
    const running = p.animations.filter((a) => a.endless);
    if (running.length) {
      lines.push("Endless animations running:", "", row(["Animation", "On", "Where", "Count", "Properties", "GPU alone", "On screen"]), row(Array(7).fill("---")));
      for (const a of running) lines.push(row([a.name, a.target, a.where, a.count, a.props.join(", "), a.compositor ? "yes" : "no", a.shown ? "yes" : "no"]));
      lines.push("");
    }
    if (p.trace) {
      lines.push(`Trace, ${p.trace.seconds} s: ${p.trace.framesDrawnPerS} frames drawn per second, ${p.trace.mainFramesPerS} asked of the main thread.`, "");
      for (const t of p.trace.threads) {
        lines.push(`- ${t.process} / ${t.thread}: busy ${t.busyPct}%. ${t.top.slice(0, 8).map(([name, ms]) => `${name} ${ms} ms`).join(", ")}`);
      }
      lines.push("");
      if (p.trace.onMainThread.length) {
        lines.push("Animations Chromium kept on the main thread:", "", row(["Animation", "Count", "Reason code", "Properties it could not hand over"]), row(Array(4).fill("---")));
        for (const a of p.trace.onMainThread) lines.push(row([a.name, a.count, a.reason, a.properties]));
        lines.push("");
      }
    }
    if (p.hot?.top.length) {
      lines.push(`JavaScript, ${p.hot.scriptMs} ms of ${p.hot.seconds} s:`, "", row(["Function", "At", "Own ms", "% of time"]), row(Array(4).fill("---")));
      for (const h of p.hot.top) lines.push(row([h.name, h.at, h.ms, h.pct]));
      lines.push("");
    }
  }
  return lines.join("\n");
}

/** Two runs side by side, phase by phase: what moved between them. */
export function compare(before: Run, after: Run): string {
  const lines = [
    `# ${before.label} against ${after.label}`,
    "",
    `Before: commit ${before.commit}, ${before.at}. After: commit ${after.commit}, ${after.at}.`,
    "",
    row(["Phase", "Window %", "GPU %", "Main %", "Engine %", "Commits/s", "Frames/s", "Main thread frames/s"]),
    row(Array(8).fill("---")),
  ];
  const moved = (a: number, b: number) => `${a} → ${b}`;
  for (const a of before.phases) {
    const b = after.phases.find((p) => p.name === a.name && p.traced === a.traced);
    if (!b) continue;
    lines.push(
      row([
        `${a.name}${a.traced ? " (traced)" : ""}`,
        moved(a.cpu.window, b.cpu.window),
        moved(a.cpu.gpu, b.cpu.gpu),
        moved(a.cpu.main, b.cpu.main),
        moved(a.cpu.engine, b.cpu.engine),
        moved(per(a.commits, a.seconds), per(b.commits, b.seconds)),
        a.trace && b.trace ? moved(a.trace.framesDrawnPerS, b.trace.framesDrawnPerS) : "",
        a.trace && b.trace ? moved(a.trace.mainFramesPerS, b.trace.mainFramesPerS) : "",
      ]),
    );
  }
  return lines.join("\n");
}
