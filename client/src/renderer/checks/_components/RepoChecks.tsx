// One repo in the Checks panel, as a card: its branch and how its run stands,
// a line of its repo, PR/MR, when it last moved and how many jobs are done, a
// bar per job in the run's order, then its checks in a group per state, worst
// first, each group folding open or shut. In a failing run the groups that
// need nothing (passed, skipped) start shut. Each counted failure can go to the
// thread on its own (on a project, start a thread to fix it), read its log in
// place, or open its job on the host.
import { ChevronRight, CircleDashed, FolderGit2, GitBranch, GitMerge, GitPullRequest, Info, LoaderCircle, Tag, Unplug, Upload, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { CheckRow } from "../../ci/CheckRow.tsx";
import { CliSetup, cliSetup } from "../../ci/CliSetup.tsx";
import { CI_STATES, checkDuration, countedState, noteText, opensInBrowser, openPage, requestRef, runSpan, sortChecks, type CiCheck, type CiState, type ThreadChecksRepo } from "../../ci/ci.ts";
import type { LogRead } from "../../ci/JobLog.tsx";
import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import { Count } from "../../ui/Count.tsx";
import styles from "./RepoChecks.module.scss";

/** Why a repo shows no checks, as a glyph beside the words. */
const NOTE_ICONS: Partial<Record<ThreadChecksRepo["note"], LucideIcon>> = { unpushed: Upload, noPipeline: CircleDashed, unsupported: Unplug };

/** The groups that need nothing from the operator: shut by default in a failing run. */
const isQuietState = (s: CiState) => s === "passed" || s === "skipped";

export function RepoChecks(props: {
  repo: ThreadChecksRepo;
  now: number;
  /** Whether this repo's checks are being read now; its kept ones show meanwhile. */
  reading?: boolean;
  /** Whether a failure can go to an agent: a thread's can, a project's has none. */
  canSend: boolean;
  /** What is being sent, as [sendingKey] names a job; null when nothing is. */
  sending: string | null;
  sendingKey: (check: CiCheck) => string;
  onSend: (check: CiCheck) => void;
  /** Fix in thread, where there is no agent to send to (a project's): starts a thread on the failure. */
  onFix?: (check: CiCheck) => void;
  /** Reads a job's log in this repo (pr1); without it the rows offer no Log. */
  readLog?: (url: string, failed: boolean) => Promise<LogRead>;
  /** Reads the checks again, offered when the host's CLI is missing or signed out. */
  onRecheck?: () => void;
}) {
  const { repo, now } = props;
  const request = repo.mergeRequest;
  const checks = sortChecks(repo.checks);
  const done = repo.checks.filter((c) => c.state !== "running" && c.state !== "pending").length;
  // When the run last moved: its latest start or finish.
  const moved = Math.max(0, ...repo.checks.flatMap((c) => [c.startedAt ?? 0, c.finishedAt ?? 0]));
  const when = moved > 0 ? ago(new Date(moved).toISOString(), now) : null;
  const span = runSpan(repo.checks, now);
  const failing = checks.some((c) => countedState(c) === "failed");
  const groups = CI_STATES.flatMap((state) => {
    const of = checks.filter((c) => countedState(c) === state);
    return of.length > 0 ? [{ state, checks: of }] : [];
  });
  // A group the operator opened or shut stays so; the rest follow the run.
  const [opened, setOpened] = useState<Partial<Record<CiState, boolean>>>({});
  const isOpen = (s: CiState) => opened[s] ?? !(failing && isQuietState(s));
  // A stage bar picks its job: its group opens for it, and the row comes into view.
  const [picked, setPicked] = useState<{ check: CiCheck; at: number } | null>(null);
  const pick = (check: CiCheck) => {
    setOpened((was) => ({ ...was, [countedState(check)]: true }));
    setPicked({ check, at: Date.now() });
  };
  const tag = repo.branch.startsWith("refs/tags/");
  const BranchIcon = tag ? Tag : GitBranch;
  const NoteIcon = NOTE_ICONS[repo.note] ?? Info;

  return (
    <section className={styles.repo} data-ci-repo={repo.repo} data-tone={repo.state}>
      <div className={styles.head}>
        <span className={styles.dot} data-tone={repo.state} aria-hidden />
        <BranchIcon size={13} className={styles.branchIcon} aria-hidden />
        <span className={styles.name} title={`${repo.repo} · ${repo.branch}`}>
          {repo.branch.replace(/^refs\/tags\//, "")}
        </span>
        {props.reading && !repo.unread && <LoaderCircle size={12} className={`${styles.quiet} ${styles.spin}`} aria-label={l10n.ciReadingRepoHint} data-ci-reading />}
        {repo.state && (
          <span className={styles.pill} data-tone={repo.state} data-ci-state={repo.state}>
            {l10n.ciRunState[repo.state]}
          </span>
        )}
      </div>
      <div className={styles.facts}>
        <span className={styles.fact}>
          <FolderGit2 size={11} aria-hidden />
          {repo.repo}
        </span>
        {request && (
          <button
            type="button"
            className={styles.request}
            data-merged={request.merged || undefined}
            disabled={!opensInBrowser(request.url)}
            title={l10n.requestState(requestRef(request), request.merged, request.into)}
            data-ci-request={request.number ?? ""}
            onClick={() => openPage(request.url)}
          >
            {request.merged ? <GitMerge size={11} aria-hidden /> : <GitPullRequest size={11} aria-hidden />}
            {requestRef(request)}
          </button>
        )}
        {/* A run still going says how long it has run instead. */}
        {when && done === repo.checks.length && <span className={styles.fact}>{when === l10n.issuesAgoNow ? when : l10n.rowAgo(when)}</span>}
        {span && (
          <span className={styles.fact} data-ci-span>
            {span}
          </span>
        )}
        {repo.checks.length > 0 && <span className={styles.fact}>{l10n.ciJobsDone(done, repo.checks.length)}</span>}
      </div>
      {repo.checks.length > 0 && (
        <div className={styles.stages} data-ci-stages>
          {repo.checks.map((check, i) => {
            const said = l10n.ciStage(check.name, l10n.ciRunState[countedState(check)], checkDuration(check, now));
            return <button key={`${check.name}-${i}`} type="button" data-tone={countedState(check)} title={said} aria-label={said} data-ci-stage={check.name} onClick={() => pick(check)} />;
          })}
        </div>
      )}
      {repo.unread ? (
        <div className={styles.note} data-ci-note="reading">
          <LoaderCircle size={13} className={styles.spin} />
          {l10n.ciReadingRepo}
        </div>
      ) : (
        repo.checks.length === 0 &&
        (cliSetup(repo.host, repo.note) ? (
          <CliSetup host={repo.host} note={repo.note} busy={props.reading} onRecheck={props.onRecheck} className={styles.setup} />
        ) : (
          <div className={styles.note} data-ci-note={repo.note}>
            <NoteIcon size={13} aria-hidden />
            {noteText(repo.note) ?? l10n.ciNothing}
          </div>
        ))
      )}
      {groups.length > 0 && (
        <div className={styles.groups}>
          {groups.map((group) => {
            const open = isOpen(group.state);
            return (
              <div key={group.state} className={styles.group} data-tone={group.state} data-ci-group={group.state} data-open={open || undefined}>
                <button
                  type="button"
                  className={styles.groupHead}
                  aria-expanded={open}
                  data-action="ci-group"
                  onClick={() => setOpened((was) => ({ ...was, [group.state]: !open }))}
                >
                  <span className={styles.swatch} aria-hidden />
                  <span className={styles.groupName}>{l10n.ciGroup[group.state]}</span>
                  <Count value={group.checks.length} />
                  <ChevronRight size={13} className={styles.chevron} aria-hidden />
                </button>
                {open && (
                  <div className={styles.checks}>
                    {group.checks.map((check, i) => {
                      const counted = countedState(check) === "failed";
                      const going = counted && props.sending === props.sendingKey(check);
                      const failure = !counted
                        ? undefined
                        : props.canSend
                          ? { kind: "send" as const, going, disabled: !!props.sending, onClick: () => props.onSend(check) }
                          : props.onFix
                            ? { kind: "fix" as const, going, disabled: !!props.sending, onClick: () => props.onFix?.(check) }
                            : undefined;
                      return (
                        <CheckRow
                          key={`${check.name}-${i}`}
                          check={check}
                          now={now}
                          failure={failure}
                          readLog={props.readLog}
                          focus={picked?.check === check ? picked.at : undefined}
                          marker="data-ci-check"
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
