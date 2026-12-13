import { Sparkles } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { duration, useNow } from "../../lib/time.ts";
import { compactTokens } from "../_lib/took.ts";
import styles from "./TurnStatus.module.scss";
import { WorkingSpheres } from "./WorkingSpheres.tsx";

/** How long each playful word stays up before the next. */
const WORD_PERIOD_MS = 5000;

/** The word for [now]; the turn's start picks where the rotation begins. */
function whimsy(started: number, now: number): string {
  const words = l10n.turnWhimsyWords;
  const step = Math.max(0, Math.floor((now - started) / WORD_PERIOD_MS));
  return words[(Math.floor(started / 1000) + step) % words.length]!;
}

/**
 * The line at the foot of a chat while the agent is on a turn, as the CLI's
 * own spinner line: "Pondering… (4m 54s · ↓ 20.3k tokens)". Once the turn
 * ends it stays as "Worked for 4m 54s", until the next one starts, so the
 * chat above does not drop by a row. While the agent waits on a step (a
 * command, a screenshot) it spends no tokens, so the line says what it waits
 * on instead: "Working… Running npm test (1m 3s)", the time alone.
 */
export function TurnStatus(props: {
  working: boolean;
  /** When the turn began. */
  since?: number;
  /** When the last turn ended, for the line it leaves. */
  endedAt?: number;
  tokens?: number;
  awaitingApproval?: boolean;
  /** The step the agent waits on, as its row reads ("Running npm test"): it works, but makes no tokens until it returns. */
  task?: string;
}) {
  const now = useNow(props.working);
  const { since, endedAt, tokens } = props;
  if (since === undefined) return null;
  if (!props.working) {
    // A turn under a second says nothing worth a row.
    if (endedAt === undefined || endedAt - since < 1000) return null;
    const parts = [l10n.turnWorkedFor(duration(endedAt - since)), tokens !== undefined && l10n.turnTokensDown(compactTokens(tokens))].filter(Boolean);
    return (
      <div className={styles.status} data-part="turn-status">
        <Sparkles size={13} className={styles.glyph} />
        <span className={styles.figures}>{parts.join(" · ")}</span>
      </div>
    );
  }
  const task = props.awaitingApproval ? undefined : props.task;
  const word = props.awaitingApproval ? l10n.turnWaitingForApproval : task ? l10n.turnWorking : whimsy(since, now);
  const shownTokens = task || tokens === undefined ? undefined : compactTokens(tokens);
  const figures = l10n.turnLiveFigures(duration(Math.max(0, now - since)), shownTokens);
  return (
    <div className={styles.status} role="status" data-part="turn-status" data-working data-task={task ? "" : undefined}>
      <WorkingSpheres />
      <span className={styles.shimmer}>{word}</span>
      {task && <span className={styles.task}>{task}</span>}
      <span className={styles.figures}>{figures}</span>
    </div>
  );
}
