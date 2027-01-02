// Reads what the measurement run recorded: a Chromium trace of every process
// of the app (`contentTracing`) and a CPU profile of the window's JavaScript.
import { readFileSync } from "node:fs";

type AnimationData = { name?: string; displayName?: string; nodeName?: string; compositeFailed?: number; unsupportedProperties?: string[] };
type TraceEvent = { ph: string; name: string; cat?: string; id?: string; id2?: { local?: string }; pid: number; tid: number; ts: number; dur?: number; args?: { name?: string; data?: AnimationData } };

/** One thread's time in a trace: how busy it was and what in. */
export type ThreadTime = {
  /** Its process and thread, as Chromium names them. */
  process: string;
  thread: string;
  /** The share of the recording it spent running a task, 0 to 100. */
  busyPct: number;
  /** Where that time went, by the event it was spent in itself (not in what the event called), in ms. */
  top: [string, number][];
};

export type TraceSummary = {
  seconds: number;
  threads: ThreadTime[];
  /** Per second: frames the compositor drew, and frames the window's main thread was asked to produce. */
  framesDrawnPerS: number;
  mainFramesPerS: number;
  /**
   * Animations that began in the recording and that Chromium kept on the
   * main thread, with its reason code (`compositeFailed`, a bit mask from
   * Blink's CompositorAnimations::FailureReason) and the properties it
   * could not hand to the GPU. One such animation makes the window restyle
   * on every refresh for as long as it runs.
   */
  onMainThread: { name: string; count: number; reason: number; properties: string }[];
};

/** The threads worth a line in the report: where a window's drawing happens. */
const WATCHED = /^(CrRendererMain|Compositor|CrGpuMain|VizCompositorThread|CrBrowserMain)$/;

/**
 * [file]'s trace summed up. [windowPid] is the window's own process: other
 * renderers (a popped window, a Browser page) are left out.
 */
export function readTrace(file: string, windowPid: number): TraceSummary {
  const parsed = JSON.parse(readFileSync(file, "utf8")) as { traceEvents?: TraceEvent[] } | TraceEvent[];
  const events = Array.isArray(parsed) ? parsed : (parsed.traceEvents ?? []);
  const processes = new Map<number, string>();
  const threads = new Map<string, string>();
  for (const e of events) {
    if (e.ph !== "M") continue;
    if (e.name === "process_name" && e.args?.name) processes.set(e.pid, e.args.name);
    if (e.name === "thread_name" && e.args?.name) threads.set(`${e.pid}:${e.tid}`, e.args.name);
  }
  let first = Infinity;
  let last = 0;
  const byThread = new Map<string, TraceEvent[]>();
  let drawn = 0;
  let mainFrames = 0;
  // An animation's events share an id: its name comes with the first, its reason with a later one.
  const animations = new Map<string, AnimationData>();
  for (const e of events) {
    if (e.name === "Animation" && e.pid === windowPid && e.args?.data) {
      const id = e.id2?.local ?? e.id ?? "";
      // Chromium uses an id again once its animation is over: a begin event starts a new one.
      if (e.ph === "b" && animations.has(id)) {
        animations.set(`${id}@${e.ts}`, animations.get(id)!);
        animations.delete(id);
      }
      const held = animations.get(id) ?? {};
      const data = e.args.data;
      animations.set(id, {
        name: data.displayName || data.name || held.name,
        nodeName: data.nodeName || held.nodeName,
        compositeFailed: data.compositeFailed ?? held.compositeFailed,
        unsupportedProperties: data.unsupportedProperties ?? held.unsupportedProperties,
      });
    }
    if (e.name === "DrawFrame" && (e.ph === "I" || e.ph === "i" || e.ph === "X")) drawn += 1;
    if (e.name === "BeginMainThreadFrame" && e.pid === windowPid) mainFrames += 1;
    if (e.ph !== "X" || e.dur === undefined) continue;
    first = Math.min(first, e.ts);
    last = Math.max(last, e.ts + e.dur);
    const key = `${e.pid}:${e.tid}`;
    const thread = threads.get(key) ?? "";
    if (!WATCHED.test(thread)) continue;
    const process = processes.get(e.pid) ?? "";
    if (process === "Renderer" && e.pid !== windowPid) continue;
    const list = byThread.get(key);
    if (list) list.push(e);
    else byThread.set(key, [e]);
  }
  const span = Math.max(1, last - first);
  const out: ThreadTime[] = [];
  for (const [key, list] of byThread) {
    // Parents before their children: earlier first, and of two that start together the longer.
    list.sort((a, b) => a.ts - b.ts || (b.dur ?? 0) - (a.dur ?? 0));
    const self = new Map<string, number>();
    const stack: { end: number; name: string; self: number }[] = [];
    let busy = 0;
    const close = (until: number) => {
      while (stack.length && stack[stack.length - 1]!.end <= until) {
        const done = stack.pop()!;
        self.set(done.name, (self.get(done.name) ?? 0) + done.self);
      }
    };
    for (const e of list) {
      const dur = e.dur ?? 0;
      close(e.ts);
      const parent = stack[stack.length - 1];
      if (parent) parent.self -= dur;
      else busy += dur;
      stack.push({ end: e.ts + dur, name: e.name, self: dur });
    }
    close(Infinity);
    const pid = Number(key.split(":")[0]);
    out.push({
      process: processes.get(pid) ?? String(pid),
      thread: threads.get(key) ?? key,
      busyPct: round1((busy / span) * 100),
      top: [...self]
        .map(([name, us]) => [name, round1(Math.max(0, us) / 1000)] as [string, number])
        .sort((a, b) => b[1] - a[1])
        .slice(0, 12),
    });
  }
  out.sort((a, b) => b.busyPct - a.busyPct);
  const seconds = span / 1e6;
  const kept = new Map<string, { name: string; count: number; reason: number; properties: string }>();
  for (const a of animations.values()) {
    if (!a.compositeFailed) continue;
    const name = `${a.name || "(unnamed)"}${a.nodeName ? ` on ${a.nodeName}` : ""}`;
    const properties = (a.unsupportedProperties ?? []).join(", ");
    const key = `${name}|${a.compositeFailed}|${properties}`;
    const held = kept.get(key) ?? { name, count: 0, reason: a.compositeFailed, properties };
    held.count += 1;
    kept.set(key, held);
  }
  const onMainThread = [...kept.values()].sort((a, b) => b.count - a.count);
  return { seconds: round1(seconds), threads: out, framesDrawnPerS: round1(drawn / seconds), mainFramesPerS: round1(mainFrames / seconds), onMainThread };
}

type ProfileNode = { id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number } };
export type CpuProfile = { nodes: ProfileNode[]; samples?: number[]; timeDeltas?: number[]; startTime: number; endTime: number };

/** A function's own time in a CPU profile. */
export type Hot = { name: string; at: string; ms: number; pct: number };

/** The functions the window's JavaScript spent the most time in itself, idle and the profiler's own left out. */
export function hottest(profile: CpuProfile, limit = 25): { seconds: number; scriptMs: number; top: Hot[] } {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map<string, { name: string; at: string; us: number }>();
  let script = 0;
  const samples = profile.samples ?? [];
  const deltas = profile.timeDeltas ?? [];
  for (let i = 0; i < samples.length; i++) {
    const node = nodes.get(samples[i]!);
    if (!node) continue;
    // V8 writes a sample taken out of order as a step back in time.
    const us = Math.max(0, deltas[i] ?? 0);
    const f = node.callFrame;
    if (f.functionName === "(idle)" || f.functionName === "(program)" || f.functionName === "(root)") continue;
    script += us;
    const file = f.url.split("/").pop() ?? "";
    const at = file ? `${file}:${f.lineNumber + 1}:${f.columnNumber + 1}` : "";
    const key = `${f.functionName}|${at}`;
    const held = self.get(key) ?? { name: f.functionName || "(anonymous)", at, us: 0 };
    held.us += us;
    self.set(key, held);
  }
  const total = Math.max(1, profile.endTime - profile.startTime);
  const top = [...self.values()]
    .sort((a, b) => b.us - a.us)
    .slice(0, limit)
    .map((h) => ({ name: h.name, at: h.at, ms: round1(h.us / 1000), pct: round1((h.us / total) * 100) }));
  return { seconds: round1(total / 1e6), scriptMs: round1(script / 1000), top };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
