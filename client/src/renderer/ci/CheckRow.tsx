// One CI check as Checks and Pull requests both draw it: its state, its
// stage and name, whether it may fail, and how long it took (or has run),
// then its tools. A failure that counts can go to an agent (Send, on a
// thread) or start a thread to fix it (Fix, on a project); a job that ran
// reads its log in place, and any job opens on its host. Clicking the row
// reads the log where there is one, or opens the job.
import { ExternalLink, LoaderCircle, ScrollText, Send, Wrench } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { l10n } from "../l10n.ts";
import { checkDuration, countedState, opensInBrowser, openPage, stateLabel, type CiCheck } from "./ci.ts";
import { CiButton } from "./CiButton.tsx";
import { CiGlyph } from "./CiGlyph.tsx";
import styles from "./CheckRow.module.scss";
import { JobLog, type LogRead } from "./JobLog.tsx";

/** What a counted failure's own key does: send it to the thread's agent, or start a thread on it. */
export type FailureAction = { kind: "send" | "fix"; going: boolean; disabled: boolean; onClick: () => void };

/** A GitHub check's `workflow / job` name as its stage and job; a name without one is all job. */
export function stageOf(name: string): { stage?: string; job: string } {
  const at = name.lastIndexOf(" / ");
  return at > 0 ? { stage: name.slice(0, at), job: name.slice(at + 3) } : { job: name };
}

export function CheckRow(props: {
  check: CiCheck;
  now: number;
  /** The failure's key; none when it cannot go anywhere, or the check did not fail. */
  failure?: FailureAction;
  /** Reads the job's log (pr1); without it Log is not offered. */
  readLog?: (url: string, failed: boolean) => Promise<LogRead>;
  /** Changes when the row is picked from elsewhere (a stage bar): it comes into view, lights up, and a failure opens its log. */
  focus?: number;
  /** Names the row for the stories and e2e: the Checks panel's and Pull requests' own attribute. */
  marker: "data-ci-check" | "data-pr-check";
}) {
  const { check } = props;
  const [logShown, setLogShown] = useState(false);
  const [lit, setLit] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const counted = countedState(check) === "failed";
  const { stage, job } = stageOf(check.name);
  // A skip or a job not started says its state; the rest say how long, a failure allowed to fail beside its pill.
  const said = check.state === "skipped" || check.state === "pending" ? stateLabel(check) : checkDuration(check, props.now);
  const opens = opensInBrowser(check.url);
  // A job not started has no log to read yet.
  const hasLog = !!props.readLog && opens && check.state !== "pending" && check.state !== "skipped";
  const failure = props.failure;
  // Each panel keeps its own action names, which its stories and e2e find the keys by.
  const inRequest = props.marker === "data-pr-check";
  const sendWords =
    failure?.kind === "send"
      ? { hint: l10n.ciSendOneHint, label: l10n.ciSendOne, action: inRequest ? "send-pr-failure" : "send-ci-failure" }
      : { hint: l10n.ciFixInThreadHint, label: l10n.ciFixInThread, action: inRequest ? "fix-pr-failure" : "fix-ci-failure" };

  useEffect(() => {
    if (!props.focus) return;
    row.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (hasLog && check.state === "failed") setLogShown(true);
    setLit(true);
    const off = setTimeout(() => setLit(false), 1200);
    return () => clearTimeout(off);
    // Only a new pick does this, not the row's own changes.
  }, [props.focus]);

  return (
    <div ref={row} data-lit={lit || undefined} className={styles.check} {...{ [props.marker]: check.name }} data-ci-state={check.state} data-counted-failure={counted || undefined} data-log-shown={logShown || undefined}>
      <div className={styles.line}>
        <button
          type="button"
          className={styles.main}
          disabled={!hasLog && !opens}
          title={hasLog ? l10n.pullRequests.logHint : opens ? l10n.ciOpenJobHint(check.url!) : undefined}
          aria-expanded={hasLog ? logShown : undefined}
          onClick={() => (hasLog ? setLogShown(!logShown) : openPage(check.url))}
        >
          <CiGlyph state={check.state} />
          <span className={styles.label}>
            {stage && <span className={styles.stage}>{stage}</span>}
            <span className={styles.name}>{job}</span>
          </span>
          {check.state === "failed" && check.allowedToFail && (
            <span className={styles.allowed} title={l10n.ciAllowedToFailHint} data-ci-allowed>
              {l10n.ciAllowedToFail}
            </span>
          )}
          {said && (
            <span className={styles.detail} data-ci-detail={check.state}>
              {said}
            </span>
          )}
        </button>
        <span className={styles.tools}>
          {/* No log to read keeps its slot, so every row's time sits in one column. */}
          {!hasLog && opens && <span className={styles.slot} aria-hidden />}
          {hasLog && (
            <CiButton small icon className={styles.reveal} title={logShown ? l10n.pullRequests.hideLog : l10n.pullRequests.logHint} aria-label={logShown ? l10n.pullRequests.hideLog : l10n.pullRequests.log} aria-pressed={logShown} data-action="pr-job-log" onClick={() => setLogShown(!logShown)}>
              <ScrollText size={13} />
            </CiButton>
          )}
          {opens && (
            <CiButton small icon className={styles.reveal} title={l10n.ciOpenJobHint(check.url!)} aria-label={l10n.ciOpenJob} data-action={inRequest ? "open-pr-job" : "open-ci-job"} onClick={() => openPage(check.url)}>
              <ExternalLink size={13} />
            </CiButton>
          )}
          {failure && (
            <CiButton small tone="fix" title={sendWords.hint} disabled={failure.disabled} data-action={sendWords.action} onClick={failure.onClick}>
              {failure.going ? <LoaderCircle size={12} className={styles.spin} /> : failure.kind === "send" ? <Send size={12} /> : <Wrench size={12} />}
              {failure.going ? (failure.kind === "send" ? l10n.ciSending : l10n.ciFixStarting) : sendWords.label}
            </CiButton>
          )}
        </span>
      </div>
      {/* Keyed by the job and how it stands: a new run's job, or one that finished, is read afresh. */}
      {logShown && hasLog && (
        <div className={styles.log}>
          <JobLog key={`${check.url}:${check.state}`} url={check.url} read={() => props.readLog!(check.url!, check.state === "failed")} />
        </div>
      )}
    </div>
  );
}
