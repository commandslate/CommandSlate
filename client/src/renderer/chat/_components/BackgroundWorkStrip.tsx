// The background commands and monitors an agent started, and between turns
// the sub-agents and workflow runs it left at work, pinned over the
// composer (bgw1, watch1): each with its time, Stop and its output while it
// runs, then how it ended. Several fold into one line until opened. A good
// end goes after a few seconds (the engine's); a failure goes after
// FAILED_STAYS_MS here, held while the pointer is on it or its output is
// open, or sooner when the operator dismisses it.
import { ChevronDown, ChevronRight, ChevronUp, Eye, FileText, SquareTerminal, Square, Workflow, X } from "lucide-react";
import { useEffect, useState } from "react";

import type { ChatBackgroundWork, ChatSubAgent, WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { backgroundWorkOutput, stopBackgroundWork } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { cx } from "../../ui/cx.ts";
import { runElapsed, stateLabel } from "../../workflows/_lib/runs.ts";
import { dismissWork, shownWork, useDismissedWork, workLine } from "../_lib/backgroundWork.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { isRunning } from "../_lib/subAgents.ts";
import styles from "./BackgroundWorkStrip.module.scss";
import { SubAgentLine } from "./SubAgentLine.tsx";

/** How long a failure stays once nothing holds it: the pointer off it and its output shut. */
const FAILED_STAYS_MS = 5000;

/** How often open output is read again while its run goes on. */
const OUTPUT_POLL_MS = 2000;

/** [work]'s output, read when opened and again while it runs. */
function Output(props: { threadId: string; work: ChatBackgroundWork }) {
  const { threadId, work } = props;
  const [read, setRead] = useState<{ output: string; truncated: boolean } | null>(null);
  const running = work.status === "running";
  useEffect(() => {
    let gone = false;
    let timer: number | undefined;
    const fetch = async () => {
      const got = await backgroundWorkOutput(threadId, work.id);
      if (gone) return;
      if (got) setRead({ output: got.output, truncated: got.truncated });
      if (running && got?.running !== false) timer = window.setTimeout(() => void fetch(), OUTPUT_POLL_MS);
    };
    void fetch();
    return () => {
      gone = true;
      window.clearTimeout(timer);
    };
  }, [threadId, work.id, running]);
  return (
    <div className={styles.output} data-part="background-work-output">
      {read?.truncated && <div className={styles.earlier}>{l10n.watching.earlierOutput}</div>}
      <pre>{read === null ? "" : read.output || l10n.watching.noOutput}</pre>
    </div>
  );
}

function Row(props: { threadId?: string; work: ChatBackgroundWork; now: number }) {
  const { threadId, work } = props;
  const [open, setOpen] = useState(false);
  const [stopFailed, setStopFailed] = useState(false);
  const [held, setHeld] = useState(false);
  const Icon = work.kind === "monitor" ? Eye : SquareTerminal;
  const running = work.status === "running";
  const failed = work.status === "failed";
  // A failure goes on its own, the full time again each time the pointer leaves it or its output shuts.
  useEffect(() => {
    if (!threadId || !failed || held || open) return;
    const timer = window.setTimeout(() => dismissWork(threadId, work.id), FAILED_STAYS_MS);
    return () => window.clearTimeout(timer);
  }, [threadId, failed, held, open, work.id]);
  const stop = async () => {
    if (threadId) setStopFailed(!(await stopBackgroundWork(threadId, work.id)));
  };
  return (
    <div className={styles.item} data-status={work.status} data-part="background-work" onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)}>
      <div className={styles.line}>
        <Icon size={13} className={styles.icon} />
        <span className={styles.words} title={work.command}>
          {workLine(work, props.now)}
        </span>
        {stopFailed && <span className={styles.refused}>{l10n.watching.stopFailed}</span>}
        {threadId && work.hasOutput && (
          <IconButton
            title={open ? l10n.watching.hideOutput(work.label) : l10n.watching.openOutput(work.label)}
            aria-label={open ? l10n.watching.hideOutput(work.label) : l10n.watching.openOutput(work.label)}
            aria-expanded={open}
            data-action="background-work-output"
            onClick={() => setOpen(!open)}
          >
            <FileText size={13} />
          </IconButton>
        )}
        {running && work.canStop && (
          <IconButton title={l10n.watching.stop(work.label)} aria-label={l10n.watching.stop(work.label)} data-action="background-work-stop" onClick={() => void stop()}>
            <Square size={12} />
          </IconButton>
        )}
        {threadId && failed && (
          <IconButton title={l10n.watching.dismiss(work.label)} aria-label={l10n.watching.dismiss(work.label)} data-action="background-work-dismiss" onClick={() => dismissWork(threadId, work.id)}>
            <X size={13} />
          </IconButton>
        )}
      </div>
      {open && threadId && <Output threadId={threadId} work={work} />}
    </div>
  );
}

/** A workflow's run still at work: its phase and time; a click opens it. */
function RunRow(props: { run: WorkflowRun; now: number; onOpen?: (id: string) => void }) {
  const { run, now, onOpen } = props;
  const words = [run.name ?? run.summary ?? l10n.workflowRunKind, stateLabel(run), runElapsed(run, now)].filter(Boolean).join(" · ");
  return (
    <button type="button" className={styles.head} disabled={!onOpen} data-part="background-workflow" data-action="background-workflow-open" onClick={() => onOpen?.(run.id)}>
      <Workflow size={13} className={styles.icon} />
      <span className={styles.words}>{words}</span>
      {onOpen && <ChevronRight size={13} />}
    </button>
  );
}

/** [agents] and [runs]: the chat's sub-agents and workflow runs once its turn is over, those still at work a line each; absent while a turn runs. */
export function BackgroundWorkStrip(props: { agents?: ChatSubAgent[]; runs?: WorkflowRun[]; onOpenRun?: (id: string) => void }) {
  const { threadId, backgroundWork } = useChatExtras();
  const dismissed = useDismissedWork();
  const shown = shownWork(backgroundWork, threadId, dismissed);
  const running = shown.filter((w) => w.status === "running");
  const agents = (props.agents ?? []).filter((a) => isRunning(a.status));
  const runs = (props.runs ?? []).filter((r) => r.status === "running");
  const atWork = agents.length + runs.length;
  const now = useNow(running.length + runs.length > 0);
  const [expanded, setExpanded] = useState(false);
  const [agentsOpen, setAgentsOpen] = useState(true);
  if (shown.length === 0 && atWork === 0) return null;
  // Several running fold into one line; what ended stays a row of its own, to read and dismiss.
  const folded = running.length > 1 && !expanded;
  const rows = folded ? shown.filter((w) => w.status !== "running") : shown;
  return (
    <div className={styles.pinned} data-part="background-work-strip">
      <div className={cx(styles.column, styles.group)}>
        {atWork > 1 && (
          <button type="button" className={styles.head} aria-expanded={agentsOpen} data-action="background-agents-expand" onClick={() => setAgentsOpen(!agentsOpen)}>
            <i className={styles.light} />
            <span className={styles.words}>{l10n.subAgentsAtWork(atWork)}</span>
            <span className={styles.hint}>{agentsOpen ? l10n.watching.collapse : l10n.watching.expand}</span>
            {agentsOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        )}
        {(atWork === 1 || agentsOpen) && agents.map((a) => <SubAgentLine key={`agent:${a.id}`} agent={a} />)}
        {(atWork === 1 || agentsOpen) && runs.map((r) => <RunRow key={`run:${r.id}`} run={r} now={now} onOpen={props.onOpenRun} />)}
        {running.length > 1 && (
          <button type="button" className={styles.head} aria-expanded={!folded} data-action="background-work-expand" onClick={() => setExpanded(!expanded)}>
            <i className={styles.light} />
            <span className={styles.words}>{l10n.watching.several(running.length)}</span>
            <span className={styles.hint}>{folded ? l10n.watching.expand : l10n.watching.collapse}</span>
            {folded ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          </button>
        )}
        {rows.map((w) => (
          <Row key={w.id} threadId={threadId} work={w} now={now} />
        ))}
      </div>
    </div>
  );
}
