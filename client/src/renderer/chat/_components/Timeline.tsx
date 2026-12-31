import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";

import type { ChatMessage, ChatTurnEnd } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { steady } from "../../lib/steady.ts";
import type { ToolSteps } from "../../lib/settings.ts";
import type { Turn } from "../../turn-diffs/_lib/turns.ts";
import type { CommandCard } from "../_lib/cards.ts";
import { verbOf } from "../_lib/steps.ts";
import { itemAt, liveActivity, opensTurn, TimelineCache, turnStartedAt, waitingOn, type FoldState, type LiveActivity, type TimelineItem } from "../_lib/timeline.ts";
import { anchorOf, carry, offsets, restore, steadyRange, type Anchor, type Seen } from "../_lib/virtual.ts";
import { AssistantMessage } from "./AssistantMessage.tsx";
import { BroughtCard } from "./BroughtCard.tsx";
import { CancelledRow } from "./CancelledRow.tsx";
import { CommandCard as CardView } from "./CommandCard.tsx";
import { CompactionCard } from "./CompactionCard.tsx";
import { Divider } from "./Divider.tsx";
import { ErrorMessage } from "./ErrorMessage.tsx";
import { ForkMarker } from "./ForkMarker.tsx";
import { HandoffMarker } from "./HandoffMarker.tsx";
import { MadeCoordinatorCard } from "./MadeCoordinatorCard.tsx";
import type { Revealed } from "./FindBar.tsx";
import { JumpToLatest } from "./JumpToLatest.tsx";
import { ModelSwitchMarker } from "./ModelSwitchMarker.tsx";
import { RelayMessage } from "./RelayMessage.tsx";
import { ThinkingStep } from "./ThinkingStep.tsx";
import { SubAgentLines, SubAgentsAtWork } from "./SubAgentLine.tsx";
import styles from "./Timeline.module.scss";
import { ToolCluster } from "./ToolCluster.tsx";
import { ToolStep } from "./ToolStep.tsx";
import { RoutineSteps, TurnFold } from "./TurnFold.tsx";
import { TurnChanges } from "./TurnChanges.tsx";
import { TurnStatus } from "./TurnStatus.tsx";
import { UserMessage } from "./UserMessage.tsx";
import { WorkflowRunCard } from "./WorkflowRunCard.tsx";
import { ShownFileCard } from "./ShownFileCard.tsx";
import { ChatPluginCard } from "./ChatPluginCard.tsx";
import { useChatPlugins } from "../_lib/chatPlugins.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { BuildCard } from "./BuildCard.tsx";
import { PlanChecklist } from "./PlanChecklist.tsx";
import { SessionNotice } from "./SessionNotice.tsx";
import { ThreadContextCard } from "./ThreadContextCard.tsx";
import { ToolCard } from "./ToolCard.tsx";
import { UsageLimitCard } from "./UsageLimitCard.tsx";
import { isWorkflowTool } from "../../workflows/_lib/runs.ts";

/** This close to the foot still counts as being at it. */
const AT_FOOT_WITHIN = 40;

type Toggles = { fold: (turn: string) => void; routine: (turn: string) => void };

/** The step the turn waits on as its row reads, verb then what it acts on: "Running npm test". */
const taskOf = (step: ChatMessage | undefined): string | undefined => (step ? [verbOf(step), step.detail].filter(Boolean).join(" ") : undefined);

/** One item as its kind draws it. This switch is the whole map from data to component. */

const Item = memo(function Item(props: { item: TimelineItem; streaming: boolean; toggles: Toggles; activity?: LiveActivity }): ReactNode {
  const { item, toggles } = props;
  const chatPlugins = useChatPlugins();
  const extras = useChatExtras();
  switch (item.type) {
    case "cluster":
      return <ToolCluster steps={item.steps} live={item.live} />;
    case "fold":
      return (
        <TurnFold
          steps={item.steps}
          worked={item.worked}
          live={item.live}
          hidden={item.hidden}
          open={item.open}
          activity={props.activity}
          onToggle={() => toggles.fold(item.turn)}
        />
      );
    case "routine":
      return <RoutineSteps count={item.count} shown={item.shown} onToggle={() => toggles.routine(item.turn)} />;
    case "switch":
      return <ModelSwitchMarker switched={item.switched} />;
    case "step":
      if (item.message.kind === "thinking") return <ThinkingStep message={item.message} />;
      // A workflow run gets its live card where it was launched.
      if (isWorkflowTool(item.message.tool)) return <WorkflowRunCard step={item.message} />;
      // A plugin saved into the chat is drawn live at its latest save.
      if (item.message.chatPluginId && chatPlugins.has(item.message.id)) return <ChatPluginCard step={item.message} pluginId={item.message.chatPluginId} />;
      // A tool's result card, the agent's checklist and a build's live card take the step's row.
      if (item.message.card && item.message.card.kind !== "setup") return <ToolCard step={item.message} />;
      if (item.message.plan) return <PlanChecklist step={item.message} />;
      {
        const build = item.message.build ? extras.builds.get(item.message.id) : undefined;
        if (build) return <BuildCard step={item.message} build={build} />;
      }
      // A shown file's card sits under its step.
      if (item.message.shown)
        return (
          <>
            <ToolStep message={item.message} />
            <ShownFileCard file={item.message.shown} />
          </>
        );
      return <ToolStep message={item.message} />;
    case "subAgents":
      return <SubAgentLines steps={item.steps} />;
    default:
  }
  const { message } = item;
  switch (message.kind) {
    case "user":
      return <UserMessage message={message} />;
    case "relay":
      // What the operator brought in, and a fork's first line, are the engine's own marks, not words from another agent.
      if (message.brought) return <BroughtCard message={message} brought={message.brought} />;
      if (message.forkedFrom) return <ForkMarker from={message.forkedFrom} />;
      if (message.handoff) return <HandoffMarker handoff={message.handoff} />;
      if (message.madeCoordinator) return <MadeCoordinatorCard message={message} />;
      return <RelayMessage message={message} />;
    case "assistant":
      return <AssistantMessage message={message} streaming={props.streaming} />;
    case "error":
      return message.cancelled ? <CancelledRow /> : <ErrorMessage message={message} />;
    case "compaction":
      // The CLI's own compaction is a card; a `/compact` the operator typed is a line.
      return message.id.endsWith(":compact") ? <CompactionCard message={message} /> : <Divider>{message.text}</Divider>;
    default:
      return null;
  }
});

const toggled = (set: ReadonlySet<string>, key: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(key)) next.add(key);
  return next;
};

/** The messages an item draws, so find can name the row a message is in. */
function idsOf(item: TimelineItem): string[] {
  switch (item.type) {
    case "message":
    case "step":
      return [item.message.id];
    case "cluster":
    case "subAgents":
      return item.steps.map((s) => s.id);
    default:
      return [];
  }
}

/** One row the timeline may draw: an item, a card or a turn's changes. */
type Row = { key: string; ids: string[]; node: ReactNode };
/** An item's row, with what it was drawn with. */
type ItemRow = Row & { streaming: boolean; toggles: Toggles; activity?: string };

/** The activity as one string to compare, so a push that leaves it as it was keeps the live row's node. */
const activityKey = (a: LiveActivity | undefined): string | undefined => (a ? (a.kind === "thinking" ? "thinking" : `${a.step.id}:${a.step.text}:${a.step.detail ?? ""}`) : undefined);

/** What the chat around the timeline can ask of it. */
export type TimelineHandle = {
  /** Brings the row message [id] is in into view and draws it; null when no row holds it. */
  reveal: (id: string) => Revealed | null;
};

/** A drawn row, which says when its height changes. */
const RowBox = memo(function RowBox(props: { rowKey: string; observe: (key: string, el: HTMLElement | null) => void; children: ReactNode }) {
  const { rowKey, observe } = props;
  const ref = useCallback((el: HTMLDivElement | null) => observe(rowKey, el), [rowKey, observe]);
  return (
    <div className={styles.row} data-row={rowKey} ref={ref}>
      {props.children}
    </div>
  );
});

/**
 * The scrolling part of a chat. It opens on the latest message and follows
 * new ones while it is at the foot; scrolled away, it stays put and offers
 * a way back down. Only the rows near the view are drawn, each where its
 * measured height puts it; the row being read stays put when rows above it
 * come (an older page) or change size.
 */
export function Timeline(props: {
  chatKey: string;
  messages: ChatMessage[];
  cards?: CommandCard[];
  /** The finished turns that changed files, each leaving a row where it ended. */
  changes?: Turn[];
  working: boolean;
  more: boolean;
  /** Words sit on a divider; a node stands as it is. */
  empty: ReactNode;
  /** The chat's finished turns, for the line the last one leaves. */
  turns?: ChatTurnEnd[];
  /** Output tokens the running turn has streamed. */
  turnOutputTokens?: number;
  awaitingApproval?: boolean;
  /** How much of each turn's work is in sight. */
  steps: ToolSteps;
  /** Brings the turns before the oldest message, when the chat comes in pages; [more] then means there are some. */
  onOlder?: () => void;
  /** Cards that settled at their [at] (a coordinator's finished sub-threads, a thread's landing): each a row after what was said by then. */
  settled?: { key: string; at: number; node: ReactNode }[];
  handle?: Ref<TimelineHandle>;
}) {
  const { chatKey, messages, working, cards, changes, steps: mode, onOlder, settled } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const [atFoot, setAtFoot] = useState(true);
  // Read by the layout effect below, which must not re-run when it changes.
  const following = useRef(true);
  // On the way to the foot from a jump: the scroll there is not the operator leaving it.
  const jumping = useRef(false);
  // Where the scroll was when last heard, and where the timeline last put it while away from the foot: only the
  // operator going down to the foot follows it again, not the browser clamping a shorter list nor the timeline
  // holding the row being read.
  const lastTop = useRef(0);
  const placed = useRef<number | null>(null);
  const [folds, setFolds] = useState<FoldState>({ open: new Set(), routine: new Set() });
  const fold = useCallback((turn: string) => setFolds((f) => ({ ...f, open: toggled(f.open, turn) })), []);
  const routine = useCallback((turn: string) => setFolds((f) => ({ ...f, routine: toggled(f.routine, turn) })), []);
  const toggles = useMemo(() => ({ fold, routine }), [fold, routine]);

  // Items rebuilt from a moved chat keep the objects of those that did not move, so their memo holds.
  const lastItems = useRef<TimelineItem[]>([]);
  const turnCache = useRef<TimelineCache | null>(null);
  const items = useMemo(() => {
    turnCache.current ??= new TimelineCache();
    const built = mode === "expanded" ? turnCache.current.items(messages, working, null) : turnCache.current.items(messages, working, folds, mode);
    return (lastItems.current = steady(lastItems.current, built));
  }, [messages, working, folds, mode]);
  const lastItem = items[items.length - 1];
  const streamingId = working ? messages[messages.length - 1]?.id : undefined;
  // What the live turn does, for its live fold row's words.
  const activity = useMemo(() => liveActivity(messages, working), [messages, working]);
  // Each item's row as last built, while the item lives.
  const rowOf = useRef(new WeakMap<TimelineItem, ItemRow>());
  // A card sits where it was made: after what had been said by then. A
  // turn's changes close the chat turn it ended in, after its reply, whose
  // last words can be stamped later than the checkpoint.
  const { usageLimit, notices, threadContext } = useChatExtras();
  const rows = useMemo(() => {
    const out: Row[] = [];
    // The thread's brief opens the transcript, and scrolls away with it; only above the oldest page.
    if (threadContext && !props.more) {
      const empty = !messages.some((m) => m.kind !== "compaction");
      out.push({ key: "thread-context", ids: [], node: <ThreadContextCard context={threadContext} conversationIsEmpty={empty} /> });
    }
    // The usage-limit card and the session notices stand after the message they came with, else at the foot.
    const standing: { at?: string; row: Row }[] = [];
    if (usageLimit) standing.push({ at: usageLimit.messageId, row: { key: "usage-limit", ids: [], node: <UsageLimitCard limit={usageLimit} /> } });
    for (const notice of notices) standing.push({ at: notice.messageId, row: { key: `notice-${notice.id}`, ids: [], node: <SessionNotice notice={notice} /> } });
    const standAfter = (ids: string[]) => {
      for (const s of standing) if (s.at && ids.includes(s.at) && !out.includes(s.row)) out.push(s.row);
    };
    // While older pages are still to come, what happened before the oldest message loaded belongs to them: it
    // comes with them, not stacked above this page.
    const since = props.more ? (messages[0]?.at ?? -Infinity) : -Infinity;
    const waiting = (cards ?? []).filter((c) => c.at >= since);
    const flush = (before: number) => {
      while (waiting[0] && waiting[0].at < before) {
        const card = waiting.shift()!;
        out.push({ key: `card-${card.id}`, ids: [], node: <CardView card={card} /> });
      }
    };
    // The running turn has no end to sit after yet; it shows in Turn diffs until it ends.
    const ended = (changes ?? []).filter((t) => !t.live && t.endedAt >= since).sort((a, b) => a.endedAt - b.endedAt);
    // When the turn after each began: the live one too. A turn closes where the next message of the operator's opens
    // one, after its reply, whose last words can be stamped later than the checkpoint; or once the chat reaches the
    // next turn's start, which may be one the agent woke for on its own (`wake-`), with no message to open it. Such a
    // turn closes at the first thing said after its end.
    const starts = (changes ?? []).map((t) => t.startedAt ?? (t.live ? Infinity : t.endedAt)).sort((a, b) => a - b);
    const nextStart = (turn: Turn) => starts.find((at) => at > (turn.startedAt ?? turn.endedAt) && at >= turn.endedAt) ?? Infinity;
    const close = (before: number, opens: boolean) => {
      while (ended[0] && ended[0].endedAt < before && (opens || ended[0].id.startsWith("wake-") || before >= nextStart(ended[0]))) {
        const turn = ended.shift()!;
        out.push({ key: `changes-${turn.id}`, ids: [], node: <TurnChanges turn={turn} /> });
      }
    };
    const limitCard = standing.find((s) => s.row.key === "usage-limit")?.row;
    const settledRows = [...(settled ?? [])].sort((a, b) => a.at - b.at).map((s) => ({ at: s.at, row: { key: s.key, ids: [], node: s.node } as Row }));
    let nextSettled = 0;
    for (const item of items) {
      const at = itemAt(item);
      if (at !== undefined) close(at, item.type === "message" && opensTurn(item.message));
      if (at !== undefined) flush(at);
      while (at !== undefined && nextSettled < settledRows.length && at > settledRows[nextSettled].at) out.push(settledRows[nextSettled++].row);
      // The card stands in place of the fold's own limit row (UsageLimitMessageVM), not under it.
      if (limitCard && item.type === "message" && item.message.kind === "error" && item.message.limit) {
        if (!out.includes(limitCard)) out.push(limitCard);
        standAfter(idsOf(item));
        continue;
      }
      // An item that did not move keeps its row, so a push draws (and allocates) only what moved.
      // By the message: Quiet's words keep their row's id while the newest message takes it.
      const streaming = item.type === "message" ? item.message.id === streamingId : item.id === streamingId;
      const live = item.type === "fold" && item.live ? activity : undefined;
      const liveKey = activityKey(live);
      let row = rowOf.current.get(item);
      if (!row || row.streaming !== streaming || row.toggles !== toggles || row.activity !== liveKey) {
        row = { key: item.id, ids: idsOf(item), node: <Item item={item} streaming={streaming} toggles={toggles} activity={live} />, streaming, toggles, activity: liveKey };
        rowOf.current.set(item, row);
      }
      out.push(row);
      standAfter(row.ids);
    }
    close(Infinity, true);
    flush(Infinity);
    while (nextSettled < settledRows.length) out.push(settledRows[nextSettled++].row);
    for (const s of standing) if (!out.includes(s.row)) out.push(s.row);
    return out;
  }, [items, cards, changes, streamingId, activity, toggles, usageLimit, notices, threadContext, messages, props.more, settled]);
  // The same keys keep the same array, so the offsets below are not worked out again on every push.
  const lastKeys = useRef<string[]>([]);
  const keys = useMemo(() => {
    const next = rows.map((r) => r.key);
    const was = lastKeys.current;
    return (lastKeys.current = next.length === was.length && next.every((k, i) => k === was[i]) ? was : next);
  }, [rows]);

  // Each drawn row's height as last measured, by key; a guess for the rest.
  const heights = useRef(new Map<string, number>());
  const elements = useRef(new Map<string, HTMLElement>());
  // Rows drawn since their heights were last read.
  const fresh = useRef(new Set<string>());
  const [measured, setMeasured] = useState(0);
  const [gap, setGap] = useState(0);
  // The row being read, and how far into it the view starts.
  const anchor = useRef<Anchor | null>(null);
  // Room under the column, in pixels, so the row being read can stay put when the view grows taller (a question card
  // leaving the composer) or the rows under it shrink: without it the browser clamps the scroll and the line read
  // jumps. It goes as rows come under the view, and once the chat follows its foot again.
  const slack = useRef(0);
  const setSlack = useCallback((px: number) => {
    const next = Math.max(0, Math.ceil(px));
    if (next === slack.current) return;
    slack.current = next;
    if (column.current) column.current.style.paddingBottom = next ? `${next}px` : "";
  }, []);
  /** Puts the view's top at [want], with as much slack under the rows as that needs. */
  const placeAt = useCallback(
    (el: HTMLElement, want: number) => {
      setSlack(want + el.clientHeight - (el.scrollHeight - slack.current));
      if (Math.abs(el.scrollTop - want) >= 1) placed.current = el.scrollTop = want;
    },
    [setSlack],
  );

  /**
   * Scrolls so the view is where it was: at the foot when following it,
   * else with the anchor row as far up as it was. False when the anchor row
   * is not drawn, so it can only be placed from the offsets.
   */
  /**
   * Pins the view to the foot while following it; false, and following no
   * more, when the operator has scrolled up since the view was last put
   * there. Their scroll is only heard on the next frame, and a render that
   * pinned the view before then would undo it unheard: the chat would go on
   * following, carrying the line being read away with each new row.
   */
  const pin = useCallback(
    (el: HTMLElement): boolean => {
      if (el.scrollTop < lastTop.current - 1 && el.scrollHeight - slack.current - el.scrollTop - el.clientHeight >= AT_FOOT_WITHIN) {
        following.current = false;
        setAtFoot(false);
        // The row to hold is taken where the operator stopped, once their scroll is heard; any older one is stale.
        anchor.current = null;
        return false;
      }
      setSlack(0);
      el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      return true;
    },
    [setSlack],
  );

  const keepPlace = useCallback((): boolean => {
    const el = scroller.current;
    if (!el) return true;
    if (following.current && (jumping.current || pin(el))) return true;
    const a = anchor.current;
    const row = a && elements.current.get(a.key);
    if (!a || !row) return !a;
    placeAt(el, el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top + a.into);
    return true;
  }, [setSlack, placeAt]);

  const resizeRaf = useRef<number | null>(null);
  const observer = useMemo(
    () =>
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver((entries) => {
            let moved = false;
            for (const entry of entries) {
              const key = (entry.target as HTMLElement).dataset.row;
              if (key === undefined) continue;
              const h = entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight;
              if (Math.abs((heights.current.get(key) ?? -1) - h) < 0.5) continue;
              heights.current.set(key, h);
              moved = true;
            }
            if (!moved) return;
            // Put back before the frame is painted, so the row being read never jumps; coalesce the React state update into one rAF.
            keepPlace();
            if (resizeRaf.current === null) {
              resizeRaf.current = requestAnimationFrame(() => {
                resizeRaf.current = null;
                setMeasured((n) => n + 1);
              });
            }
          }),
    [keepPlace],
  );
  useEffect(
    () => () => {
      observer?.disconnect();
      if (resizeRaf.current !== null) {
        cancelAnimationFrame(resizeRaf.current);
        resizeRaf.current = null;
      }
    },
    [observer],
  );
  const observe = useCallback(
    (key: string, el: HTMLElement | null) => {
      const was = elements.current.get(key);
      if (was && was !== el) {
        observer?.unobserve(was);
        elements.current.delete(key);
      }
      if (el && was !== el) {
        elements.current.set(key, el);
        fresh.current.add(key);
        observer?.observe(el);
      }
    },
    [observer],
  );
  /**
   * Reads the height of every drawn row now, true when one moved. Rows a
   * render draws for a moment (the top of a page that just came, before the
   * view is put back under it) are gone again before the ResizeObserver
   * hears of them; were their heights left as guesses, the rows above the
   * one being read would shrink back to those guesses and the view jump.
   */
  const measureDrawn = useCallback((): boolean => {
    let moved = false;
    // Only rows drawn since the last look: the ResizeObserver hears of every other row's change.
    const keys = [...fresh.current];
    fresh.current.clear();
    for (const key of keys) {
      const el = elements.current.get(key);
      if (!el) continue;
      const h = el.getBoundingClientRect().height;
      if (Math.abs((heights.current.get(key) ?? -1) - h) < 0.5) continue;
      heights.current.set(key, h);
      moved = true;
    }
    return moved;
  }, []);
  // [measured] says the heights moved.
  const tops = useMemo(() => offsets(keys, heights.current, gap), [keys, gap, measured]);

  // The view, as far down the list as it starts and as tall as it is.
  const [view, setView] = useState({ top: 0, height: 0 });
  // The view as last looked at, whether or not that drew anything, and the rows drawn then.
  const seen = useRef<Seen | null>(null);
  const drawn = useRef<{ keys: readonly string[]; start: number; end: number } | null>(null);
  const { start, end } = useMemo(() => {
    // Until the list is laid out, the newest rows: a chat opens at its foot.
    if (view.height === 0 || !seen.current) return { start: Math.max(0, keys.length - 30), end: keys.length };
    let held = drawn.current;
    if (held && held.keys !== keys) {
      const from = keys.indexOf(held.keys[held.start]!);
      const to = keys.indexOf(held.keys[held.end - 1]!);
      held = from < 0 || to < from ? null : { keys, start: from, end: to + 1 };
    }
    return steadyRange(tops, carry(seen.current, keys, tops, following.current), view.height, held);
  }, [tops, view, keys]);

  // Cached offset of the list container inside the scroller (recomputed on layout/resize, never on scroll).
  const listTopRef = useRef(0);
  const measureListTop = useCallback(() => {
    const el = scroller.current;
    const rowsEl = list.current;
    if (!el || !rowsEl) {
      listTopRef.current = 0;
      return 0;
    }
    const next = rowsEl.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    listTopRef.current = next;
    return next;
  }, []);
  const listTop = () => listTopRef.current;

  const viewRef = useRef(view);
  viewRef.current = view;
  const sliceRef = useRef({ start, end });
  sliceRef.current = { start, end };
  drawn.current = { keys, start, end };
  const topsRef = useRef(tops);
  topsRef.current = tops;
  const keysRef = useRef(keys);
  keysRef.current = keys;

  const look = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const top = el.scrollTop - listTopRef.current;
    const height = el.clientHeight;
    if (!following.current) {
      const a = anchorOf(keysRef.current, topsRef.current, Math.max(0, top));
      let found: Anchor | null = a;
      if (a) {
        const elTop = el.getBoundingClientRect().top;
        const ks = keysRef.current;
        const { start: s, end: e } = sliceRef.current;
        // Start near the binary-searched index and step only as far as needed to find the visible row.
        let idx = Math.max(s, Math.min(e - 1, ks.indexOf(a.key)));
        const rectOf = (i: number) => (i >= s && i < e ? elements.current.get(ks[i]!)?.getBoundingClientRect() : undefined);
        let r = rectOf(idx);
        if (r && r.bottom <= elTop) {
          while (idx + 1 < e) {
            idx++;
            r = rectOf(idx);
            if (r && r.bottom > elTop) break;
          }
        } else if (r && r.top > elTop) {
          while (idx - 1 >= s) {
            const prevRect = rectOf(idx - 1);
            if (!prevRect || prevRect.bottom <= elTop) break;
            idx--;
            r = prevRect;
          }
        }
        if (r && r.bottom > elTop) found = { key: ks[idx]!, into: elTop - r.top };
      }
      anchor.current = found;
    }
    seen.current = { top, height, keys: keysRef.current, tops: topsRef.current };
    const prev = viewRef.current;
    if (prev.height === height && prev.height > 0) {
      const nextRange = steadyRange(topsRef.current, top, height, sliceRef.current);
      const prevNearTop = prev.top < prev.height * 1.5;
      const nextNearTop = top < height * 1.5;
      if (nextRange.start === sliceRef.current.start && nextRange.end === sliceRef.current.end && prevNearTop === nextNearTop) {
        return;
      }
    }
    // Other rows are to be drawn, however little the view itself moved since it last drew.
    setView((v) => (height === 0 && v.height === 0 && Math.abs(v.top - top) < 1 ? v : { top, height }));
  }, []);

  const scrollRaf = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (scrollRaf.current !== null) {
        cancelAnimationFrame(scrollRaf.current);
        scrollRaf.current = null;
      }
    },
    [],
  );

  const toFoot = (smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    following.current = true;
    setAtFoot(true);
    setSlack(0);
    const foot = el.scrollHeight - el.clientHeight;
    if (!smooth) {
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
      return;
    }
    // From far up, most of the way at once: a smooth scroll across rows not drawn yet would stall on each.
    jumping.current = true;
    if (foot - el.scrollTop > el.clientHeight * 2) el.scrollTo({ top: foot - el.clientHeight * 2, behavior: "instant" });
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  // Another chat opens at its foot with its folds shut, wherever the last one was left.
  useLayoutEffect(() => {
    following.current = true;
    jumping.current = false;
    anchor.current = null;
    // Where the last chat was scrolled: against it a shorter chat reads as one the operator scrolled up.
    lastTop.current = 0;
    placed.current = null;
    setSlack(0);
    // Heights are by row, and rows are another chat's now: a long session would keep every chat's.
    heights.current = new Map();
    for (const key of elements.current.keys()) fresh.current.add(key);
    setAtFoot(true);
    setFolds({ open: new Set(), routine: new Set() });
  }, [chatKey]);
  useLayoutEffect(() => {
    if (column.current) setGap(parseFloat(getComputedStyle(column.current).rowGap) || 0);
    measureListTop();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // The view changing size (the composer growing under it) and what the column holds besides the rows (the turn's
    // status line) put the view back as the rows' own changes do: at the foot, or the row being read where it was.
    const ro = new ResizeObserver(() => {
      measureListTop();
      keepPlace();
      look();
    });
    ro.observe(el);
    if (column.current) ro.observe(column.current);
    return () => ro.disconnect();
  }, [measureListTop, look, keepPlace]);
  // When the rows move: at the foot it follows; away from it, the row being read stays where it was.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    // Rows drawn by this render are measured before anything is placed by them.
    if (measureDrawn()) setMeasured((n) => n + 1);
    measureListTop();
    // Fast path while streaming at the foot: keep scroll pinned without forcing a second sync render.
    if (following.current && !jumping.current && sliceRef.current.end === keys.length && viewRef.current.height > 0 && el.clientHeight === viewRef.current.height) {
      if (pin(el)) return;
    }
    // A row not drawn (a page just came above it) is placed from the offsets; it is drawn next.
    if (!keepPlace() && anchor.current) {
      const to = restore(keys, tops, anchor.current);
      if (to !== null) placeAt(el, to + listTop());
    }
    look();
    // What moves the rows, not the view: a scroll near the foot must not be pulled back down.
  }, [chatKey, messages, working, cards, keys, tops]);

  useImperativeHandle(
    props.handle,
    () => ({
      reveal: (id: string) => {
        const el = scroller.current;
        const i = rows.findIndex((r) => r.ids.includes(id));
        if (!el || i < 0) return null;
        const key = rows[i]!.key;
        following.current = false;
        jumping.current = false;
        // Not following now, so the way back down shows.
        setAtFoot(false);
        // A third of the way down: where the eye looks for it.
        if (!elements.current.has(key)) {
          const top = Math.max(0, tops[i]! - el.clientHeight / 3);
          anchor.current = { key, into: top - tops[i]! };
          el.scrollTop = top + measureListTop();
          seen.current = { top, height: el.clientHeight, keys, tops };
          flushSync(() => setView({ top, height: el.clientHeight }));
        }
        const shown = elements.current.get(key);
        return shown ? { el: shown, ids: rows[i]!.ids } : null;
      },
    }),
    [rows, keys, tops, measureListTop],
  );

  // Near the top of what is held, the page before it.
  const nearTop = view.height > 0 && view.top < view.height * 1.5;
  useEffect(() => {
    const el = scroller.current;
    if (!nearTop || !props.more || !onOlder || !el) return;
    // Read off the page: the view in the state is the one from before a page that just came was put above it.
    if (el.scrollTop - listTop() < el.clientHeight * 1.5) onOlder();
  }, [nearTop, props.more, onOlder, keys.length]);

  const since = turnStartedAt(messages);
  const lastTurn = props.turns?.[props.turns.length - 1];
  return (
    <div className={styles.frame} data-part="timeline">
      <div
        className={styles.scroll}
        ref={scroller}
        // A smooth jump aims at the foot as it was when it set off: what came on the way leaves it short. It ends at
        // the foot as it is now, and follows from there.
        onScrollEnd={(e) => {
          if (!jumping.current) return;
          jumping.current = false;
          const el = e.currentTarget;
          if (following.current) el.scrollTop = lastTop.current = el.scrollHeight;
          setAtFoot(following.current);
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          // Up and pinned at the end: the browser clamped the scroll (the view grew, or the rows shrank) before anything
          // put it back. Away from the foot that is never the operator: put the row being read back where it was, with
          // slack under it, before the clamped place is taken as the one to hold.
          const clamped = el.scrollTop < lastTop.current && el.scrollTop >= el.scrollHeight - el.clientHeight - 1;
          if (clamped && !following.current && !jumping.current && !(placed.current !== null && Math.abs(el.scrollTop - placed.current) < 1)) keepPlace();
          // The foot of the rows, not of the slack under them.
          const there = el.scrollHeight - slack.current - el.scrollTop - el.clientHeight < AT_FOOT_WITHIN;
          const top = el.scrollTop;
          const down = top > lastTop.current;
          const ours = placed.current !== null && Math.abs(top - placed.current) < 1;
          lastTop.current = top;
          placed.current = null;
          if (jumping.current) {
            if (there) jumping.current = false;
          } else if (following.current) {
            // Left only by going up: a list that grew before the view caught up is still followed.
            if (!there && !down) following.current = false;
          } else if (there && down && !ours) {
            following.current = true;
            setSlack(0);
          }
          // The way back down shows whenever the chat is not following: a scroll the browser clamped can leave the view
          // at the foot without following it, and the rows that come next grow under it with no scroll to say so.
          setAtFoot(following.current || jumping.current);
          if (scrollRaf.current === null) {
            scrollRaf.current = requestAnimationFrame(() => {
              scrollRaf.current = null;
              look();
            });
          }
        }}
      >
        <div className={styles.column} ref={column}>
          {props.more && !onOlder && <Divider>{l10n.olderLeftOut}</Divider>}
          {rows.length === 0 && !working && (typeof props.empty === "string" ? <Divider>{props.empty}</Divider> : props.empty)}
          {rows.length > 0 && (
            <div className={styles.rows} ref={list}>
              {start > 0 && <div style={{ height: Math.max(0, tops[start]! - gap) }} aria-hidden />}
              {rows.slice(start, end).map((row) => (
                <RowBox key={row.key} rowKey={row.key} observe={observe}>
                  {row.node}
                </RowBox>
              ))}
              {end < rows.length && <div style={{ height: Math.max(0, tops[rows.length]! - tops[end]!) }} aria-hidden />}
            </div>
          )}
          {/* Once the turn is over the strip over the composer names them instead. */}
          {working && <SubAgentsAtWork last={lastItem?.type === "subAgents" ? lastItem.steps : undefined} />}
          <TurnStatus
            working={working}
            since={since}
            endedAt={lastTurn?.endedAt}
            tokens={working ? props.turnOutputTokens : lastTurn?.outputTokens}
            awaitingApproval={props.awaitingApproval}
            task={taskOf(waitingOn(messages, working))}
          />
        </div>
      </div>
      {!atFoot && <JumpToLatest onClick={() => toFoot(true)} />}
    </div>
  );
}
