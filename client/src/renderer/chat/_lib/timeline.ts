// Turns the engine's flat list of messages into what the timeline draws, in
// two passes:
//
// 1. Each unbroken run of routine steps (reads, searches, commands) becomes
//    one cluster, headed by what it counts ("Read 3 files · ran 2
//    commands"). Edits, questions, sub-agents and commits keep rows of their
//    own: they are the work. A turn that started more than one sub-agent
//    shows them as one group card where the first started, under the id the
//    first one's card had. An error that is not fatal goes to the agent with
//    its next turn rather than on screen, unless the turn had made nothing
//    when it came: then it shows, and stays. Reasoning is drawn only once
//    the answer it led into has started; while it streams, and when it led
//    into more work instead, it is left out, so it never shows and goes.
// 2. Each run of a turn's steps between what it says folds behind one row,
//    "Worked for 3m · 14 steps", shut until the operator opens it, live or
//    not. A run's row is there from its first step and only its count
//    grows; what still runs, and the reasoning streaming, show as the row's
//    live words ("Running `npm test`…"), not as rows of their own.
//    Whatever asks the operator for something stays out of the fold, asked
//    or answered.
//
// THE RULE (COM-229): once a row is shown it is never removed or folded
// away as the turn streams; only new rows come, and counts and labels
// change. Anything that ends up put away starts put away. timeline.test.ts
// holds every mode to it, push by push.
//
// The second pass has three ways to put the work away (`FoldMode`). The one
// above is "collapsed". "hideSuccessful" keeps a step that failed in sight
// beside its run's row, which counts the rest. "quiet" gives a turn what
// opened it, one row for all its work, one place for what the agent last
// said (the newest words take the older ones' place) and whatever asks for
// the operator. All three read each step as it is on this push, so one that
// fails later comes into sight.
import type { ChatMessage } from "../../../engine/wire.ts";
import type { ToolSteps } from "../../lib/settings.ts";
import { bareName, foldsIntoCount, isRoutine, stepKind } from "./steps.ts";

export type TimelineItem =
  | { type: "message"; id: string; message: ChatMessage }
  /** Under the message that opened a turn: the model or reasoning level the turn was the first to go out on. */
  | { type: "switch"; id: string; switched: NonNullable<ChatMessage["switched"]> }
  /** A tool step or a thought with a row of its own. */
  | { type: "step"; id: string; message: ChatMessage }
  /** A run of routine steps; `live` while its last step still runs. */
  | { type: "cluster"; id: string; steps: ChatMessage[]; live: boolean }
  /** The sub-agents a turn started, as one card each, or one group card at the first when it started more. */
  | { type: "subAgents"; id: string; steps: ChatMessage[] }
  /**
   * A run's row. `hidden` when it counts the steps left out beside the ones
   * still in sight, rather than the run's work. `live` while the turn works
   * on in it: the row then reads the turn's `liveActivity`.
   */
  | { type: "fold"; id: string; turn: string; steps: number; worked?: number; live: boolean; open: boolean; hidden: boolean }
  /** An open fold's reads and searches, behind one row. */
  | { type: "routine"; id: string; turn: string; count: number; shown: boolean };

/** Which folds the operator opened, and which show their routine steps, by the id of the run's first item. */
export type FoldState = { open: ReadonlySet<string>; routine: ReadonlySet<string> };

/** How the second pass puts a turn's work away. "expanded" puts none away, so it never reaches the pass. */
export type FoldMode = Exclude<ToolSteps, "expanded">;

/** What the operator brought in and a fork's first line are relays that start no turn: the agent gets them with the next one. */
export const opensTurn = (m: ChatMessage): boolean => m.kind === "user" || (m.kind === "relay" && !m.brought && !m.forkedFrom && !m.handoff);

const isStep = (m: ChatMessage): boolean => m.kind === "tool" || m.kind === "thinking";

const isSpawn = (m: ChatMessage): boolean => m.kind === "tool" && stepKind(m) === "subAgent";

export function buildItems(messages: ChatMessage[], working: boolean): TimelineItem[] {
  const items: TimelineItem[] = [];
  const lastIndex = messages.length - 1;
  // Reasoning is drawn once the answer it led into has started, and not
  // before: a block shown while it streams would go again if more work came
  // after it rather than words. Its live label is the fold row's.
  const scratch = (index: number): boolean => {
    if (messages[index]?.kind !== "thinking") return false;
    for (let k = index + 1; k < messages.length; k++) {
      const next = messages[k]!;
      if (next.kind === "thinking") continue;
      return next.kind !== "assistant";
    }
    return true;
  };
  let i = 0;
  while (i < messages.length) {
    let end = i + 1;
    while (end < messages.length && !opensTurn(messages[end]!)) end++;
    // An error that is not fatal shows only when it came before anything the turn made, and then it
    // stays: what the turn makes after it does not take it away.
    let made = false;
    const hiddenErrors = new Set<ChatMessage>();
    for (let k = i; k < end; k++) {
      const m = messages[k]!;
      if (m.kind === "assistant" || m.kind === "tool") made = true;
      else if (made && m.kind === "error" && !m.fatal && !m.cancelled) hiddenErrors.add(m);
    }
    // A later plan step's list is drawn by the turn's checklist, updated in place.
    const skipped = (k: number) => hiddenErrors.has(messages[k]!) || scratch(k) || messages[k]!.planUpdate === true;
    const spawns = messages.slice(i, end).filter(isSpawn);
    for (let k = i; k < end; k++) {
      if (skipped(k)) continue;
      const message = messages[k]!;
      if (isSpawn(message)) {
        // One id from the first spawn on, so the card that becomes a group card keeps its row.
        if (message === spawns[0]) items.push({ type: "subAgents", id: `agents:${message.id}`, steps: spawns });
        continue;
      }
      if (foldsIntoCount(message)) {
        const run = [message];
        let last = k;
        for (let j = k + 1; j < end; j++) {
          if (skipped(j)) continue;
          if (!foldsIntoCount(messages[j]!)) break;
          run.push(messages[j]!);
          last = j;
        }
        const live = working && last === lastIndex && run[run.length - 1]!.resolvedAt === undefined;
        items.push({ type: "cluster", id: message.id, steps: run, live });
        k = last;
        continue;
      }
      items.push(isStep(message) ? { type: "step", id: message.id, message } : { type: "message", id: message.id, message });
      if (message.switched) items.push({ type: "switch", id: `switch:${message.id}`, switched: message.switched });
    }
    i = end;
  }
  return items;
}

type Role = "tool" | "thinking" | "reply" | "kept";

function roleOf(item: TimelineItem): Role {
  if (item.type === "cluster") return "tool";
  if (item.type === "step") {
    if (item.message.kind === "thinking") return "thinking";
    // A question to the operator stays in sight, waiting or answered, as do
    // a workflow run, which works on long after its turn, a plugin in the
    // chat, which the operator works in, and a shown file's card. Each is
    // known by its call, not its result, so it is in sight from the start
    // rather than coming out of a fold when the result comes.
    const m = item.message;
    if (stepKind(m) === "askOperator") return "kept";
    const bare = m.tool ? bareName(m.tool) : "";
    if (bare === "workflow" || bare === "show_in_chat" || m.chatPluginId || m.shown) return "kept";
    // A ready-for-review card stays in sight, running too; the other cards fold with the turn.
    if (bare === "ticket_ready_for_review" || m.card?.kind === "readyForReview") return "kept";
    return "tool";
  }
  if (item.type === "message" && item.message.kind === "assistant") return "reply";
  return "kept";
}

function stepsOf(item: TimelineItem): ChatMessage[] {
  if (item.type === "cluster") return item.steps;
  if (item.type === "step" && item.message.kind === "tool") return [item.message];
  return [];
}

/** First call to last result; undefined when that is no time at all. */
function worked(steps: ChatMessage[]): number | undefined {
  let first = Infinity;
  let last = -Infinity;
  for (const s of steps) {
    first = Math.min(first, s.at);
    last = Math.max(last, s.resolvedAt ?? s.at);
  }
  const span = last - first;
  return Number.isFinite(span) && span > 0 ? span : undefined;
}

const opens = (item: TimelineItem) => item.type === "message" && opensTurn(item.message);

export function foldTurns(items: TimelineItem[], working: boolean, state: FoldState, mode: FoldMode = "collapsed"): TimelineItem[] {
  const out: TimelineItem[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && !opens(items[end]!)) end++;
    foldTurn(items.slice(start, end), working && end === items.length, state, mode, out);
    start = end;
  }
  return out;
}

/**
 * The step the live turn waits on, if any: a tool still without a result at
 * the end of the turn (a command, a screenshot, a page fetch), with nothing
 * the agent wrote after it. While it runs the agent is working but spends no
 * tokens (operator, 2026-12-08). A sub-agent spends its own, and a question
 * waits on the operator, so neither counts.
 */
export function waitingOn(messages: ChatMessage[], working: boolean): ChatMessage | undefined {
  if (!working) return undefined;
  for (let k = messages.length - 1; k >= 0; k--) {
    const message = messages[k]!;
    // Calls made side by side: the agent waits on whichever of the trailing ones still runs.
    if (message.kind !== "tool") return undefined;
    const kind = stepKind(message);
    if (message.resolvedAt === undefined && kind !== "subAgent" && kind !== "askOperator") return message;
  }
  return undefined;
}

/** What the live turn is doing at its tail, for the live fold row's words: "Thinking…", "Running `npm test`…". */
export type LiveActivity = { kind: "thinking" } | { kind: "step"; step: ChatMessage };

/**
 * What the live turn is doing at its foot: reasoning that streams, or the
 * newest of its trailing steps that still runs (a sub-agent too). Undefined
 * while it writes words, or when it is not working.
 */
export function liveActivity(messages: ChatMessage[], working: boolean): LiveActivity | undefined {
  if (!working) return undefined;
  const last = messages[messages.length - 1];
  if (last?.kind === "thinking") return { kind: "thinking" };
  for (let k = messages.length - 1; k >= 0; k--) {
    const message = messages[k]!;
    if (message.kind === "thinking") continue;
    if (message.kind !== "tool") return undefined;
    if (message.resolvedAt === undefined) return { kind: "step", step: message };
  }
  return undefined;
}

/** A run of a turn's work, [start, end), keyed by its first item; it folds only when it holds a tool step. */
type Run = { start: number; end: number; key: string };

const isWork = (role: Role): boolean => role === "tool" || role === "thinking";

/** Each unbroken run of steps and thoughts between what the turn says (a reply, a question, a card), that holds a tool step. */
function runsOf(turn: TimelineItem[], roles: Role[]): Run[] {
  const runs: Run[] = [];
  let k = 0;
  while (k < turn.length) {
    if (!isWork(roles[k]!)) {
      k++;
      continue;
    }
    let end = k + 1;
    while (end < turn.length && isWork(roles[end]!)) end++;
    if (roles.slice(k, end).includes("tool")) runs.push({ start: k, end, key: turn[k]!.id });
    k = end;
  }
  return runs;
}

function foldTurn(turn: TimelineItem[], live: boolean, state: FoldState, mode: FoldMode, out: TimelineItem[]) {
  const roles = turn.map(roleOf);
  if (mode === "quiet") return quietTurn(turn, roles, live, state, out);
  const runs = runsOf(turn, roles);
  const hiding = mode === "hideSuccessful";
  // The steps a run's row does not put away: in hideSuccessful, one that failed. One still running is the row's
  // live words, never a row of its own that would go when it succeeds.
  const stays = (step: ChatMessage): boolean => hiding && step.resultIsError === true;
  let k = 0;
  for (const run of runs) {
    while (k < run.start) out.push(turn[k++]!);
    const items = turn.slice(run.start, run.end);
    k = run.end;
    const steps = items.flatMap((item, j) => (roles[run.start + j] === "tool" ? stepsOf(item) : []));
    const away = steps.filter((s) => !stays(s)).length;
    // Working while nothing has come after it in the live turn.
    const running = live && run.end === turn.length;
    const open = state.open.has(run.key);
    const routineShown = state.routine.has(run.key);
    const tucked = (s: ChatMessage) => isRoutine(s) && !stays(s);
    const routine = items.reduce((n, item) => n + (item.type === "cluster" ? item.steps.filter(tucked).length : 0), 0);
    // The row is there from the run's first step, even when all it holds failed: drawn once, it stays.
    out.push({ type: "fold", id: `fold:${run.key}`, turn: run.key, steps: away, worked: running || hiding ? undefined : worked(steps), live: running, open, hidden: hiding });
    if (open && routine > 0) out.push({ type: "routine", id: `routine:${run.key}`, turn: run.key, count: routine, shown: routineShown });
    items.forEach((item, j) => {
      const tool = roles[run.start + j] === "tool";
      let shown: TimelineItem | null;
      if (!open) shown = tool ? withSteps(item, stays) : null;
      else shown = routineShown || item.type !== "cluster" ? item : withSteps(item, (s) => !tucked(s));
      if (shown) out.push(shown);
    });
  }
  while (k < turn.length) out.push(turn[k++]!);
}

/** Quiet's work: steps, thoughts and sub-agents' cards, which the fold leaves in sight but Quiet does not. */
const quietWork = (item: TimelineItem, role: Role): boolean => isWork(role) || item.type === "subAgents";

/** The item Quiet's one row for a turn's work is keyed by: its first step or sub-agent (a thought is drawn only once words follow it). */
function quietKey(turn: TimelineItem[], roles: Role[]): string | undefined {
  return turn.find((item, k) => quietWork(item, roles[k]!) && roles[k] !== "thinking")?.id;
}

/**
 * Quiet: what opened the turn, one row for all its work where the work
 * began (live, it reads what runs), and one place for what the agent said,
 * where it first spoke, that the newest words take over: nothing comes and
 * goes as the turn streams. What the fold keeps out of itself (a question,
 * an error, a card to act on) is kept here too. Opened, the row shows the
 * work in its place.
 */
function quietTurn(turn: TimelineItem[], roles: Role[], live: boolean, state: FoldState, out: TimelineItem[]) {
  const key = quietKey(turn, roles);
  const firstReply = roles.indexOf("reply");
  const lastReply = roles.lastIndexOf("reply");
  const open = key !== undefined && state.open.has(key);
  turn.forEach((item, k) => {
    const role = roles[k]!;
    if (role === "reply") {
      // The same row from the first words on, drawing the newest.
      if (k === firstReply) {
        const latest = turn[lastReply] as Extract<TimelineItem, { type: "message" }>;
        out.push(k === lastReply ? item : { type: "message", id: item.id, message: latest.message });
      }
      return;
    }
    if (!quietWork(item, role)) return void out.push(item);
    if (item.id === key) {
      const steps = turn.flatMap((it, j) => (quietWork(it, roles[j]!) ? (it.type === "subAgents" ? it.steps : stepsOf(it)) : []));
      // Live while the turn's newest item is work.
      const running = live && quietWork(turn[turn.length - 1]!, roles[turn.length - 1]!);
      out.push({ type: "fold", id: `fold:${key}`, turn: key, steps: steps.length, worked: running ? undefined : worked(steps), live: running, open, hidden: false });
    }
    if (open && role !== "thinking") out.push(item);
  });
}

/** Which of a turn's folds are open and show their routine steps, as one string to compare. */
function foldMarks(turn: TimelineItem[], state: FoldState): string {
  const roles = turn.map(roleOf);
  const keys = runsOf(turn, roles).map((run) => run.key);
  const quiet = quietKey(turn, roles);
  if (quiet !== undefined) keys.push(quiet);
  return keys.map((key) => `${state.open.has(key) ? "o" : "-"}${state.routine.has(key) ? "r" : "-"}`).join("");
}

type BuiltTurn = { messages: ChatMessage[]; live: boolean; items: TimelineItem[] };
type FoldedTurn = { live: boolean; mode: FoldMode; marks: string; items: TimelineItem[] };

/**
 * `buildItems`, then `foldTurns` in [mode] when [folds] is given, a turn at a time,
 * each turn's items kept while its messages are the same objects. A push
 * moves the newest turn only, so a long chat does not build and fold
 * every turn it holds on every push, and the items of the turns that did
 * not move keep their identity. The same items as the two
 * passes over the whole chat (timeline.test.ts holds them to that).
 */
export class TimelineCache {
  private built = new Map<string, BuiltTurn>();
  private folded = new WeakMap<TimelineItem[], FoldedTurn>();

  items(messages: ChatMessage[], working: boolean, folds: FoldState | null, mode: FoldMode = "collapsed"): TimelineItem[] {
    // Each turn as buildItems cuts them: from an opener (or the start) to the next.
    const starts: number[] = [];
    for (let i = 0; i < messages.length; i++) if (i === 0 || opensTurn(messages[i]!)) starts.push(i);
    const turns: TimelineItem[][] = [];
    const built = new Map<string, BuiltTurn>();
    starts.forEach((start, t) => {
      const end = starts[t + 1] ?? messages.length;
      // Only the newest turn reads as live: buildItems asks [working] of the last message alone.
      const live = working && end === messages.length;
      const key = messages[start]!.id;
      let turn = this.built.get(key);
      if (!turn || turn.live !== live || !sameRun(turn.messages, messages, start, end)) {
        const slice = messages.slice(start, end);
        turn = { messages: slice, live, items: buildItems(slice, live) };
      }
      built.set(key, turn);
      turns.push(turn.items);
    });
    this.built = built;
    if (!folds) return turns.flat();
    const shown = turns.filter((items) => items.length > 0);
    const out: TimelineItem[] = [];
    shown.forEach((items, t) => {
      const live = working && t === shown.length - 1;
      const marks = foldMarks(items, folds);
      let turn = this.folded.get(items);
      if (!turn || turn.live !== live || turn.mode !== mode || turn.marks !== marks) {
        const folded: TimelineItem[] = [];
        foldTurn(items, live, folds, mode, folded);
        turn = { live, mode, marks, items: folded };
        this.folded.set(items, turn);
      }
      for (const item of turn.items) out.push(item);
    });
    return out;
  }
}

/** [held] is [messages] from [start] to [end], the same objects. */
function sameRun(held: ChatMessage[], messages: ChatMessage[], start: number, end: number): boolean {
  if (held.length !== end - start) return false;
  for (let i = 0; i < held.length; i++) if (held[i] !== messages[start + i]) return false;
  return true;
}

/** [item] with only the steps [keep] takes, null when it takes none. A sub-agent group stays whole while it takes any. */
function withSteps(item: TimelineItem, keep: (step: ChatMessage) => boolean): TimelineItem | null {
  switch (item.type) {
    case "step":
      return keep(item.message) ? item : null;
    case "subAgents":
      return item.steps.some(keep) ? item : null;
    case "cluster": {
      const kept = item.steps.filter(keep);
      if (kept.length === item.steps.length) return item;
      return kept.length === 0 ? null : { ...item, steps: kept };
    }
    default:
      return item;
  }
}

/** When an item happened, for placing the window's command cards among them. */
export function itemAt(item: TimelineItem): number | undefined {
  switch (item.type) {
    case "message":
    case "step":
      return item.message.at;
    case "cluster":
    case "subAgents":
      return item.steps[0]?.at;
    default:
      return undefined;
  }
}

/** When the operator last spoke, which is when the agent's current turn began. */
export function turnStartedAt(messages: ChatMessage[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message && opensTurn(message)) return message.at;
  }
  return messages[0]?.at;
}
