import { Bot, Columns3, Folder, GitBranch, GitMerge, GitPullRequest, LoaderCircle, Moon, SquareTerminal, Timer, TriangleAlert } from "lucide-react";
import { Fragment, type ReactNode } from "react";

import type { CiState } from "../../../engine/wire.ts";
import { CiDot } from "../../ci/CiDot.tsx";
import { ago } from "../../lib/ago.ts";
import { l10n } from "../../l10n.ts";
import { ProviderLogo } from "../../providers/ProviderLogo.tsx";
import type { ThreadWork } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import type { AttemptsTone } from "../attemptsSay.ts";
import { lineParts, type RowItem, type RowLayout } from "../rowLayout.ts";
import { overlapSays, rowSays, rowTone, worked, workedAt, type OverlapMark, type RowStatus, type RowWake, type SetupState } from "../rowStatus.ts";
import { DiffCount } from "./DiffCount.tsx";
import { RowEnd } from "./RowEnd.tsx";
import styles from "./RowLines.module.scss";

/** Everything a row's parts are drawn from; a part with nothing to say draws nothing. */
export type RowFacts = {
  title: string;
  /** It has no title of its own: [title] only stands in, and is drawn quieter. */
  untitled?: boolean;
  provider?: string;
  /** A task's agents (try1), in place of one provider. */
  providers?: string[];
  /** Where the attempts it stands for are (try1): said in place of its own state, unless it waits on the operator itself. */
  attempts?: { says: string; tone: AttemptsTone };
  /** On a turn that does not wait on the operator. */
  busy: boolean;
  /** Waits on the operator; read from [status] when not given. */
  needsYou?: boolean;
  status: RowStatus;
  work?: ThreadWork;
  wake?: RowWake;
  workedMs?: number;
  setup?: SetupState;
  ci?: CiState;
  /** Its first repo, then how many more. */
  repo?: string;
  branch?: string;
  /** Its PR or MR: "PR #7". */
  request?: { ref: string; merged: boolean };
  /** What the mods put on it (badges.set): its tickets, drawn by the Ticket part. */
  tickets?: ReactNode;
  model?: string;
  lastActiveAt?: string;
  /** When it was archived. The Last active part says this instead, and the Branch part is never empty: the repo stands in, else that there is no branch. */
  archivedAt?: string;
  /** Its chat has no agent up: the next message wakes it. */
  asleep?: boolean;
  /** Close session is putting its agent to sleep: the moon pulses until it is. */
  isPuttingToSleep?: boolean;
  /** What its agent left running and does not wait on (a dev server, a watcher): a quiet mark, never working. */
  leftUp?: { count: number; label: string };
  /** Kept at the top of its space; a green pin where the working pulse goes. */
  pinned?: boolean;
  /** Another open thread it meets (olap1), and what a click on the marker opens. */
  overlap?: OverlapMark;
  onOverlap?: (threadId: string) => void;
};

/** The first line's leading provider mark puts every other line's start under the title. */
export const indented = (layout: RowLayout) => layout.lines.find((line) => lineParts(line).includes("title"))?.start[0] === "provider";

function part(item: RowItem, facts: RowFacts, titled: boolean): ReactNode {
  const { status, work } = facts;
  switch (item) {
    case "provider":
      if (facts.providers)
        return (
          <span className={styles.stack} aria-hidden>
            {facts.providers.map((id, i) => (
              <ProviderLogo key={i} id={id} />
            ))}
          </span>
        );
      // Beside a title an unknown one is the plain agent glyph, so titles line up; on any other line it leaves no hole.
      if (!facts.provider && !titled) return null;
      return <span className={styles.mark}>{facts.provider ? <ProviderLogo id={facts.provider} /> : <Bot size={14} />}</span>;
    case "title":
      return <span className={cx(styles.name, facts.busy && styles.busy, facts.untitled && styles.untitled)}>{facts.title}</span>;
    case "agentState":
      // A running turn: a spinner, where the moon goes.
      if (facts.busy)
        return (
          <span className={cx(styles.glyphed, styles.fixed, styles.working)} title={l10n.threadCardWorking} aria-label={l10n.threadCardWorking} role="status" data-row-working>
            <LoaderCircle size={11} />
          </span>
        );
      if (facts.isPuttingToSleep)
        return (
          <span className={cx(styles.glyphed, styles.fixed, styles.sleeping)} title={l10n.wake.puttingToSleep} aria-label={l10n.wake.puttingToSleep} role="status" data-row-sleeping>
            <Moon size={11} />
          </span>
        );
      if (facts.leftUp) {
        const says = l10n.backgroundTasks.rowLeftUp(facts.leftUp.label, facts.leftUp.count);
        return (
          <span className={cx(styles.glyphed, styles.fixed)} title={says} aria-label={says} data-row-left-up>
            <SquareTerminal size={11} />
          </span>
        );
      }
      // A send on its way says Waking… at the row's end instead.
      return (
        facts.asleep &&
        !facts.busy &&
        !facts.wake && (
          <span className={cx(styles.glyphed, styles.fixed)} title={l10n.wake.asleepHint} aria-label={l10n.wake.asleep} data-row-asleep>
            <Moon size={11} />
          </span>
        )
      );
    case "ci":
      return facts.ci && <CiDot state={facts.ci} />;
    case "state": {
      if (facts.attempts && rowTone(status, facts.wake) !== "needsYou")
        return (
          <span className={cx(styles.glyphed, styles.state)} data-row-state={facts.attempts.tone} data-attempt-says>
            <Columns3 size={10} />
            <span className={styles.text}>{facts.attempts.says}</span>
          </span>
        );
      // A running turn says so with the Agent state part's spinner, not in words.
      const words = rowSays(status);
      return (
        words && (
          <span className={cx(styles.text, styles.state)} data-row-state={rowTone(status, facts.wake) ?? "working"}>
            {words}
          </span>
        )
      );
    }
    case "repo":
      return facts.repo && <span className={styles.text}>{facts.repo}</span>;
    case "branch":
      if (facts.archivedAt) {
        const place = facts.branch || facts.repo;
        const merged = rowTone(status) === "merged";
        // Merged is the glyph's to say, so the branch keeps the line's width.
        const Glyph = merged ? GitMerge : facts.branch || !place ? GitBranch : Folder;
        return (
          <span className={cx(styles.glyphed, !place && styles.none)} title={merged ? l10n.rowStatusMerged : place} data-row-place>
            <span className={cx(styles.glyphed, styles.fixed, styles.state)} data-row-state={merged ? "merged" : undefined}>
              <Glyph size={10} />
            </span>
            <span className={styles.text}>{place || l10n.rowNoBranch}</span>
          </span>
        );
      }
      return (
        facts.branch && (
          <span className={styles.glyphed} title={facts.branch}>
            <GitBranch size={10} />
            <span className={styles.text}>{facts.branch}</span>
          </span>
        )
      );
    case "request":
      return (
        facts.request && (
          <span className={cx(styles.glyphed, styles.fixed)} data-row-request={facts.request.merged ? "merged" : "open"}>
            {facts.request.merged ? <GitMerge size={10} /> : <GitPullRequest size={10} />}
            {facts.request.ref}
          </span>
        )
      );
    case "ticket":
      return facts.tickets;
    case "diff":
      return work && !work.landed && (work.added > 0 || work.deleted > 0) && <DiffCount added={work.added} deleted={work.deleted} />;
    case "time": {
      const millis = status.kind === "worked" ? workedAt(status, Date.now()) : (facts.workedMs ?? 0);
      return (
        millis > 0 && (
          // A stopwatch marks it as time spent, so it is not read as how long ago.
          <span className={cx(styles.glyphed, styles.fixed, styles.figure)} title={l10n.threadCardTimeWorking} data-row-time>
            <Timer size={10} />
            {worked(millis)}
          </span>
        )
      );
    }
    case "active": {
      if (facts.archivedAt)
        return (
          <span className={cx(styles.fixed, styles.age)} title={l10n.rowArchived} data-row-archived>
            {ago(facts.archivedAt, Date.now())}
          </span>
        );
      if (!facts.lastActiveAt) return null;
      const short = ago(facts.lastActiveAt, Date.now());
      return (
        <span className={cx(styles.fixed, styles.figure)} title={l10n.rowLastActive} data-row-active>
          {short === l10n.issuesAgoNow ? short : l10n.rowAgo(short)}
        </span>
      );
    }
    case "model":
      return facts.model && <span className={styles.text}>{facts.model}</span>;
  }
}

/**
 * The overlap marker: a hollow ring for a clean overlap, a filled warning
 * for a predicted conflict. A click opens the thread it meets first (the
 * conflicting one before a clean one), not this row; the hover card names
 * them all with their files.
 */
function OverlapMarker(props: { mark: OverlapMark; onOpen?: (threadId: string) => void }) {
  const { mark } = props;
  const says = overlapSays(mark);
  return (
    <button
      type="button"
      className={cx(styles.overlap, styles.fixed)}
      data-row-overlap={mark.kind}
      title={says}
      aria-label={says}
      onClick={(e) => {
        e.stopPropagation();
        props.onOpen?.(mark.first);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      // Enter or Space presses the marker, not the row it sits in.
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && e.stopPropagation()}
    >
      {mark.kind === "conflict" ? <TriangleAlert size={11} /> : <i className={styles.overlapRing} />}
    </button>
  );
}

/**
 * A thread row's lines as [layout] sets them out, each with its start side
 * and its end side. The line with the title is the row's own; the others
 * are quieter, and a line whose parts all have nothing to say is left out.
 */
export function RowLines(props: { layout: RowLayout; facts: RowFacts }) {
  const { layout, facts } = props;
  const indent = indented(layout);
  const saysState = layout.lines.some((line) => lineParts(line).includes("state"));
  return layout.lines.map((line, i) => {
    const titled = lineParts(line).includes("title");
    const draw = (items: RowItem[]) => items.map((each) => ({ each, node: part(each, facts, titled) || null })).filter((drawn) => drawn.node !== null);
    const start = draw(line.start);
    const end = draw(line.end);
    // Every part with nothing to say: no line.
    if (start.length + end.length === 0) return null;
    const nodes = (drawn: typeof start) => drawn.map(({ each, node }) => <Fragment key={each}>{node}</Fragment>);
    return (
      <div key={i} className={cx(titled ? styles.line : styles.quiet, indent && !titled && line.start[0] !== "provider" && styles.indent)} data-row-line={i} data-row-titled={titled || undefined}>
        {nodes(start)}
        {/* The title takes its line's slack itself; on any other line this holds the end side at the end. */}
        {!titled && <span className={styles.spacer} />}
        {nodes(end)}
        {/* On a layout with no words for its state, its attempts are a glyph. */}
        {titled && facts.attempts && !saysState && (
          <span className={cx(styles.glyphed, styles.fixed, styles.state)} data-row-state={facts.attempts.tone} data-attempt-says role="img" title={facts.attempts.says} aria-label={facts.attempts.says}>
            <Columns3 size={11} />
          </span>
        )}
        {/* Another open thread it meets (olap1), on every layout: subtle for a clean overlap, strong for a predicted conflict. */}
        {titled && facts.overlap && <OverlapMarker mark={facts.overlap} onOpen={facts.onOverlap} />}
        {/* The row's own signal, on every layout: a send that did not go, what needs you, setup, a wake, a running turn. */}
        {titled && (
          <RowEnd
            busy={facts.busy}
            needsYou={facts.needsYou ?? rowTone(facts.status, facts.wake) === "needsYou"}
            wake={facts.wake}
            setup={facts.setup}
            pinned={facts.pinned}
          />
        )}
      </div>
    );
  });
}
