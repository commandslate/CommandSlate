// One PR/MR in the Pull requests panel: its state, title and number, its
// review and who opened it from where, and the roll-up of its checks. Opened,
// it lists the checks worst first; each reads its log in place or opens its
// job on the host. A failure can go to the thread's agent (Send), or on a
// project start a thread to fix it (Fix), one job or all of the request's.
// Under the checks, what was said on it: comments, reviews, line comments.
import { ChevronRight, ExternalLink, FileDiff, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft, LoaderCircle, Send, Wrench } from "lucide-react";
import { useState } from "react";

import { CheckRow } from "../../ci/CheckRow.tsx";
import { countedState, opensInBrowser, openPage, requestRef, sortChecks, type CiCheck } from "../../ci/ci.ts";
import { CiButton } from "../../ci/CiButton.tsx";
import { CiGlyph } from "../../ci/CiGlyph.tsx";
import type { LogRead } from "../../ci/JobLog.tsx";
import { l10n } from "../../l10n.ts";
import { since } from "../../lib/time.ts";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { standingOf, type PullRequest } from "../_lib/requests.ts";
import styles from "./RequestCard.module.scss";
import { RequestComments, type CommentsRead } from "./RequestComments.tsx";

const ICONS = { open: GitPullRequest, draft: GitPullRequestDraft, merged: GitMerge, closed: GitPullRequestClosed };

export function RequestCard(props: {
  request: PullRequest;
  /** The branch the repo line above already names, so the card need not say it again. */
  repoBranch?: string;
  now: number;
  startOpen: boolean;
  /** What its failures can do: go to the thread's agent, start a thread to fix them, or nothing. */
  act: "send" | "fix" | null;
  /** What of this request is going: "all", one job's name, or null. */
  going: string | null;
  /** Something is going somewhere in the panel. */
  busy: boolean;
  /** Sends or fixes [check], or every failure of the request without one. */
  onAct: (check?: CiCheck) => void;
  readLog: (url: string, failed: boolean) => Promise<LogRead>;
  /** What was said on it, read when it opens; none for a request with no number yet. */
  readComments?: () => Promise<CommentsRead>;
  /** Opens its review in the app, on [path] when given; none where the engine cannot. */
  onReview?: (path?: string) => void;
}) {
  const { request, now, act } = props;
  const [open, setOpen] = useState(props.startOpen);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const standing = standingOf(request);
  const Icon = ICONS[standing];
  const ago = request.updatedAt === undefined ? null : since(request.updatedAt, now);
  const checks = sortChecks(request.checks);
  const targetChecks = sortChecks(request.targetChecks ?? []);
  const glyphState = request.state === "merged" ? (request.targetChecksState ?? request.checksState) : request.checksState;
  const m = l10n.requestMenu;
  const allGoing = props.going === "all";
  const openOnHost = opensInBrowser(request.url) && (
    <CiButton small title={l10n.pullRequests.openRequestHint(request.url)} data-action="open-pr" onClick={() => openPage(request.url)}>
      <ExternalLink size={12} />
      {l10n.pullRequests.openRequest}
    </CiButton>
  );

  return (
    <article className={styles.card} data-pr={request.number ?? ""} data-pr-state={standing} data-open={open || undefined}>
      <button className={styles.row} aria-expanded={open} onClick={() => setOpen(!open)} onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}>
        <ChevronRight size={12} className={styles.chevron} />
        <Icon size={15} className={styles.standing} data-standing={standing} role="img" aria-label={l10n.pullRequests.state[standing]} />
        <span className={styles.main}>
          <span className={styles.titleLine}>
            <span className={styles.title}>{request.title}</span>
            <span className={styles.ref}>{requestRef(request)}</span>
          </span>
          <span className={styles.meta}>
            {standing !== "open" && (
              <span className={styles.chip} data-standing={standing}>
                {l10n.pullRequests.state[standing]}
              </span>
            )}
            {request.review && (
              <span className={styles.chip} data-review={request.review}>
                {l10n.pullRequests.review[request.review]}
              </span>
            )}
            <span className={styles.facts}>
              {request.author && <span>{l10n.pullRequests.by(request.author)}</span>}
              {request.branch !== props.repoBranch ? (
                <span className={styles.branches}>{l10n.pullRequests.branches(request.branch, request.into)}</span>
              ) : (
                request.into && <span className={`${styles.branches} ${styles.into}`}>→ {request.into}</span>
              )}
              {ago && <span>{l10n.ago(ago.unit, ago.count)}</span>}
            </span>
          </span>
        </span>
        {glyphState && <CiGlyph state={glyphState} size={15} />}
      </button>
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="pr-menu">
          <MenuItem data-action="toggle-pr" onClick={() => setOpen(!open)}>
            {open ? m.hideChecks : m.showChecks}
          </MenuItem>
          {opensInBrowser(request.url) && (
            <MenuItem data-action="open-pr" onClick={() => openPage(request.url)}>
              {m.open}
            </MenuItem>
          )}
          <MenuSeparator />
          {request.url && (
            <MenuItem data-action="copy-pr-link" onClick={() => void navigator.clipboard.writeText(request.url!)}>
              {m.copyLink}
            </MenuItem>
          )}
          {request.branch && (
            <MenuItem data-action="copy-pr-branch" onClick={() => void navigator.clipboard.writeText(request.branch)}>
              {m.copyBranch}
            </MenuItem>
          )}
          {act && (
            <>
              <MenuSeparator />
              <MenuItem data-action={act === "send" ? "send-pr-failures" : "fix-pr-failures"} disabled={props.busy} onClick={() => props.onAct()}>
                {act === "send" ? m.sendFailures : l10n.pullRequests.fixFailures}
              </MenuItem>
            </>
          )}
        </ContextMenu>
      )}
      {open && (
        <div className={styles.body}>
          {checks.length === 0 && targetChecks.length === 0 && <div className={styles.none}>{l10n.pullRequests.noChecks}</div>}
          {checks.length > 0 && (
            <div className={styles.checks}>
              {checks.map((check, i) => (
                <CheckRow
                  key={`${check.name}-${i}`}
                  check={check}
                  now={now}
                  marker="data-pr-check"
                  readLog={props.readLog}
                  failure={act && countedState(check) === "failed" ? { kind: act, going: props.going === check.name, disabled: props.busy, onClick: () => props.onAct(check) } : undefined}
                />
              ))}
            </div>
          )}
          {targetChecks.length > 0 && (
            <div className={styles.targetSection} data-target-checks={request.into ?? ""}>
              {request.into && (
                <div className={styles.targetHead}>
                  <span className={styles.targetBranch}>{l10n.pullRequests.targetChecks(request.into)}</span>
                  {request.targetChecksState && <CiGlyph state={request.targetChecksState} size={13} />}
                </div>
              )}
              <div className={styles.checks}>
                {targetChecks.map((check, i) => (
                  <CheckRow key={`target-${check.name}-${i}`} check={check} now={now} marker="data-pr-check" readLog={props.readLog} />
                ))}
              </div>
            </div>
          )}
          <div className={styles.tools}>
            {props.onReview && (
              <CiButton title={l10n.pullRequests.reviewing.openHint} data-action="review-pr" onClick={() => props.onReview?.()}>
                <FileDiff size={12} />
                {l10n.pullRequests.reviewing.open}
              </CiButton>
            )}
            {act === "send" && (
              <CiButton tone="fix" title={l10n.pullRequests.sendFailuresHint} disabled={props.busy} data-action="send-pr-failures" onClick={() => props.onAct()}>
                {allGoing ? <LoaderCircle size={12} className={styles.spin} /> : <Send size={12} />}
                {allGoing ? l10n.ciSending : l10n.pullRequests.sendFailures}
              </CiButton>
            )}
            {act === "fix" && (
              <CiButton tone="fix" title={l10n.pullRequests.fixFailuresHint} disabled={props.busy} data-action="fix-pr-failures" onClick={() => props.onAct()}>
                {allGoing ? <LoaderCircle size={12} className={styles.spin} /> : <Wrench size={12} />}
                {allGoing ? l10n.ciFixStarting : l10n.pullRequests.fixFailures}
              </CiButton>
            )}
          </div>
          {/* One quiet footer: the comments fold at the left, the host's page at the right. */}
          {props.readComments ? (
            <RequestComments now={now} read={props.readComments} end={openOnHost} onReview={props.onReview} />
          ) : (
            openOnHost && <div className={styles.footer}>{openOnHost}</div>
          )}
        </div>
      )}
    </article>
  );
}
