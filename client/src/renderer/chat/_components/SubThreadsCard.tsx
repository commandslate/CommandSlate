import { ChevronDown, ExternalLink, GitBranch, Send } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import type { ChatTodo, ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import { Button } from "../../ui/Button.tsx";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { cx } from "../../ui/cx.ts";
import { Dot } from "../../ui/Dot.tsx";
import { Field } from "../../ui/Field.tsx";
import { formatElapsed } from "../_lib/liveWork.ts";
import {
  branchOf,
  cappedReport,
  dotOf,
  groupMerge,
  isActive,
  mergeDetail,
  mergeOf,
  quietFor,
  tally,
  type SubThreadActivity,
  type SubThreadState,
} from "../_lib/subThreads.ts";
import styles from "./SubThreadsCard.module.scss";

/** One sub-thread as the card draws it, worked out by the caller from the store. */
export type SubThreadView = {
  thread: ThreadRecord;
  state: SubThreadState;
  /** The model's name, else the provider's. */
  model: string;
  activity: SubThreadActivity;
  added: number;
  removed: number;
};

/** What the last land plan said of the group; absent when none ran. */
export type LandCheck = NonNullable<ThreadRecord["landCheck"]>;
type SuggestedOrder = NonNullable<LandCheck["suggestedOrder"]>;

/**
 * The land plan's suggested order (olap1): the threads in the order with the
 * fewest predicted conflicts, why, and Use this order, which only records it
 * for the next plan and land. Advisory: nothing applies it on its own, and a
 * plan whose order is already the best says so without a button.
 */
function Suggested(props: { order: SuggestedOrder; landOrder?: string[]; titles: Record<string, string>; onUse?: (order: string[]) => Promise<void> }) {
  const { order } = props;
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  if (order.capped || !order.changed) {
    return (
      <div className={styles.suggested} data-suggested={order.capped ? "capped" : "same"}>
        {order.capped ? l10n.landOrder.capped : l10n.landOrder.sameOrder}
      </div>
    );
  }
  const using = props.landOrder !== undefined && props.landOrder.join("\n") === order.threadIds.join("\n");
  const use = async () => {
    if (!props.onUse) return;
    setState("saving");
    try {
      await props.onUse(order.threadIds);
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className={styles.suggested} data-suggested="changed">
      <div className={styles.suggestedHead}>{l10n.landOrder.heading}</div>
      <ol className={styles.suggestedList}>
        {order.threadIds.map((id) => (
          <li key={id}>{props.titles[id] || id}</li>
        ))}
      </ol>
      <div className={styles.suggestedReason}>{l10n.landOrder.reason(order.conflicts, order.givenConflicts)}</div>
      {props.onUse && (
        <Button variant={using ? "quiet" : "subtle"} className={styles.suggestedUse} disabled={using || state === "saving"} title={l10n.landOrder.useHint} onClick={() => void use()} data-action="use-land-order">
          {using ? l10n.landOrder.using : l10n.landOrder.use}
        </Button>
      )}
      {state === "failed" && <div className={styles.suggestedFailed}>{l10n.landOrder.failed}</div>}
    </div>
  );
}

const STATE_ORDER: SubThreadState[] = ["working", "needsApproval", "waitingOnCoordinator", "done", "failed", "stopped"];

/** "Sub-threads · 2 running · 1 done". */
export function cardTitle(states: SubThreadState[]): string {
  const counts = tally(states);
  return l10n.subThreadsTitle(STATE_ORDER.flatMap((s) => (counts[s] ? [l10n.subThreadsTally(s, counts[s])] : [])));
}

/** A whole number of minutes or hours: "quiet 4m". */
const short = (ms: number) => (ms < 3_600_000 ? `${Math.floor(ms / 60_000)}m` : `${Math.floor(ms / 3_600_000)}h`);

const ms = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

/** How long it has run: from its start to now, or to its last turn's end once it stopped. */
function elapsedOf(view: SubThreadView, now: number): number | undefined {
  const start = ms(view.thread.createdAt);
  if (start === undefined) return undefined;
  const end = isActive(view.state) ? now : (ms(view.thread.lastWorkedAt) ?? ms(view.thread.lastActiveAt) ?? now);
  return Math.max(0, end - start);
}

/** A pip per plan step: done, in progress or pending. */
function Pips(props: { plan: ChatTodo[] }) {
  const done = props.plan.filter((t) => t.status === "completed").length;
  return (
    <span className={styles.pips} role="img" aria-label={l10n.subThreadSteps(done, props.plan.length)} title={l10n.subThreadSteps(done, props.plan.length)}>
      {props.plan.slice(0, 12).map((t, i) => (
        <i key={i} className={styles.pip} data-step={t.status} />
      ))}
    </span>
  );
}

/** The row opened: the capped report, the full one on demand, Open thread and a message box. */
function Opened(props: { view: SubThreadView; onOpen: (id: string) => void; onMessage: (id: string, text: string) => Promise<string | null> }) {
  const { thread } = props.view;
  const report = thread.lastReport ?? thread.report ?? "";
  const capped = cappedReport(report);
  const [full, setFull] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const field = useId();
  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || sending) return;
    setSending(true);
    const failed = await props.onMessage(thread.id, text);
    setSending(false);
    setSaid(failed ? { ok: false, text: failed } : { ok: true, text: l10n.subThreadSent });
    if (!failed) setText("");
  };
  return (
    <div className={styles.opened} data-part="sub-thread-opened">
      {report ? (
        <div className={styles.report} data-report={full ? "full" : "capped"}>
          {full ? report.trim() : capped.text}
        </div>
      ) : (
        <div className={styles.quietText}>{l10n.subThreadNoReport}</div>
      )}
      <div className={styles.actions}>
        {capped.more && (
          <Button variant="quiet" className={styles.action} data-action="sub-thread-full-report" onClick={() => setFull(!full)}>
            {full ? l10n.subThreadHideFullReport : l10n.subThreadShowFullReport}
          </Button>
        )}
        <Button variant="quiet" className={styles.action} data-action="sub-thread-open" onClick={() => props.onOpen(thread.id)}>
          <ExternalLink size={12} />
          {l10n.subThreadOpen}
        </Button>
      </div>
      <form className={styles.message} onSubmit={send}>
        <label htmlFor={field} className={styles.hidden}>
          {l10n.subThreadMessageLabel(thread.title || l10n.untitled)}
        </label>
        <Field
          id={field}
          className={styles.input}
          value={text}
          placeholder={l10n.subThreadMessagePlaceholder}
          onChange={(e) => (setText(e.target.value), setSaid(null))}
          disabled={sending}
        />
        <Button variant="subtle" className={styles.action} type="submit" disabled={!text.trim() || sending} data-action="sub-thread-send">
          <Send size={12} />
          {l10n.subThreadSend}
        </Button>
      </form>
      {said && (
        <div className={said.ok ? styles.quietText : styles.failedText} role={said.ok ? undefined : "alert"}>
          {said.text}
        </div>
      )}
    </div>
  );
}

function Row(props: { view: SubThreadView; now: number; open: boolean; onToggle: () => void; onOpen: (id: string) => void; onMessage: (id: string, text: string) => Promise<string | null> }) {
  const { view, now } = props;
  const { thread, state, activity } = view;
  const branch = branchOf(thread);
  const quiet = quietFor(state, activity.lastEventAt, now);
  const elapsed = elapsedOf(view, now);
  const title = thread.title || l10n.untitled;
  const ticker = isActive(state) ? activity.now : (thread.report ?? activity.now);
  const merge = mergeOf(thread);
  return (
    <div className={styles.item} data-sub-thread-row={thread.id} data-state={state}>
      <button className={styles.row} aria-expanded={props.open} aria-label={l10n.subThreadRowLabel(title, l10n.subThreadState[state])} onClick={props.onToggle}>
        <Dot state={dotOf(state)} />
        <span className={styles.title} title={title}>
          {title}
        </span>
        <span className={cx(styles.state, styles[state])}>{l10n.subThreadState[state]}</span>
        {view.model && (
          <span className={styles.chip} title={view.model}>
            {thread.provider && <ProviderLogo id={thread.provider} size={11} />}
            <span>{view.model}</span>
          </span>
        )}
        {branch && (
          <span className={styles.branch} title={branch}>
            <GitBranch size={11} />
            <span>{branch}</span>
          </span>
        )}
        {merge && (
          <span className={styles.merge} data-merge={merge} title={mergeDetail(thread) || l10n.subThreadMerge[merge]}>
            {l10n.subThreadMerge[merge]}
          </span>
        )}
        <span className={styles.ticker} title={ticker}>
          {ticker && (
            <>
              {isActive(state) && <span className={styles.now}>{l10n.subThreadNow}</span>} {ticker}
            </>
          )}
        </span>
        {activity.plan && activity.plan.length > 0 && <Pips plan={activity.plan} />}
        {(view.added > 0 || view.removed > 0) && <ChangeCount added={view.added} removed={view.removed} />}
        <span className={styles.time} data-quiet={quiet !== undefined || undefined}>
          {quiet !== undefined ? l10n.subThreadQuiet(short(quiet)) : elapsed !== undefined ? formatElapsed(elapsed) : ""}
        </span>
        <ChevronDown size={14} className={styles.chevron} aria-hidden />
      </button>
      {props.open && <Opened view={view} onOpen={props.onOpen} onMessage={props.onMessage} />}
    </div>
  );
}

/** What the last land plan said, and how much of the group is merged into the coordinator's branch. */
function Landing(props: { check?: LandCheck; threads: ThreadRecord[] }) {
  const { check } = props;
  const words = !check ? l10n.subThreadsLandingUnchecked : check.conflicts === 0 ? l10n.subThreadsLandingClean : l10n.subThreadsLandingConflicts(check.conflicts);
  const merged = groupMerge(props.threads);
  const parts = [words, l10n.subThreadsMerged(merged.merged, merged.total)];
  if (merged.conflicted > 0) parts.push(l10n.subThreadsMergeConflicts(merged.conflicted));
  const landing = !check ? "unchecked" : check.conflicts === 0 && merged.conflicted === 0 ? "clean" : "conflicts";
  return (
    <div
      className={styles.foot}
      data-landing={landing}
      data-merged={merged.total > 0 && merged.merged === merged.total ? "all" : merged.merged > 0 ? "some" : "none"}
      title={check ? l10n.subThreadsLandingCheckedAt(check.checkedAt) : l10n.subThreadsLandingHow}
    >
      <i className={styles.landingMark} />
      {parts.join(" · ")}
    </div>
  );
}

/**
 * A coordinator's sub-threads as one card: a one-line row each (state,
 * model, branch, what it is doing now, its plan's steps, its diff and how
 * long it has run, or how long it has been quiet), opened for its report,
 * Open thread and a message box, and a footer with what the last land plan
 * said. Pinned over the composer while any works; settled into the
 * timeline once the group is done. Its reports never land as chat bubbles.
 */
export function SubThreadsCard(props: {
  views: SubThreadView[];
  landCheck?: LandCheck;
  /** The order the operator took from a plan's suggestion, if any. */
  landOrder?: string[];
  /** The group's titles by thread id, the coordinator's among them, for the suggested order. */
  titles?: Record<string, string>;
  /** Records the suggested order for the next plan and land (setLandOrder). */
  onUseOrder?: (order: string[]) => Promise<void>;
  now: number;
  /** In the timeline, the group done; else pinned over the composer. */
  settled?: boolean;
  onOpen: (id: string) => void;
  onMessage: (id: string, text: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [folded, setFolded] = useState(false);
  const [showStopped, setShowStopped] = useState(false);
  if (props.views.length === 0) return null;
  // Stopped and archived rows fold away under one line; the title and footer still count them.
  const stopped = props.views.filter((v) => v.state === "stopped");
  const shown = showStopped ? props.views : props.views.filter((v) => v.state !== "stopped");
  const title = cardTitle(props.views.map((v) => v.state));
  const toggle = (id: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return (
    <section className={props.settled ? styles.settled : styles.pinned} data-part="sub-threads-card" aria-label={l10n.subThreadsLabel}>
      <div className={styles.column}>
        <div className={styles.group}>
          <button className={styles.head} aria-expanded={!folded} onClick={() => setFolded(!folded)}>
            <span className={styles.heading} aria-live="polite">
              {title}
            </span>
            <ChevronDown size={14} className={styles.chevron} aria-hidden />
          </button>
          {!folded &&
            shown.map((v) => (
              <Row key={v.thread.id} view={v} now={props.now} open={open.has(v.thread.id)} onToggle={() => toggle(v.thread.id)} onOpen={props.onOpen} onMessage={props.onMessage} />
            ))}
          {!folded && stopped.length > 0 && (
            <Button variant="quiet" className={styles.showStopped} aria-expanded={showStopped} onClick={() => setShowStopped(!showStopped)} data-action="sub-threads-show-stopped">
              {showStopped ? l10n.subThreadsHideStopped : l10n.subThreadsShowStopped(stopped.length)}
            </Button>
          )}
          <Landing check={props.landCheck} threads={props.views.map((v) => v.thread)} />
          {props.landCheck?.suggestedOrder && (
            <Suggested order={props.landCheck.suggestedOrder} landOrder={props.landOrder} titles={props.titles ?? {}} onUse={props.onUseOrder} />
          )}
        </div>
      </div>
    </section>
  );
}
