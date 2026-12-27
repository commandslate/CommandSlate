// Pull requests, a surface of the deck: the PRs/MRs of the open thread's
// branches (open or landed) in each of its repos, or on the Projects hub the
// open ones of the project clicked there (`pullRequests`, pr1). Each opens to
// the checks on its head; a job's log reads in place (`pullRequestLog`). On a
// thread a failure goes to its agent with its log tail (`ciFailures`); on a
// project, Fix in thread starts a thread briefed with it, and Fix all in
// thread one thread briefed with every open request's failures.
// Read as the panel opens, every half minute while a check runs, and every
// two minutes otherwise. The agents read the same through CommandSlateMCP.
// On a thread the bell has the engine watch them and wake its agent (prw1).
import { Bell, GitPullRequest, LoaderCircle, RefreshCw, Send, Wrench } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { noteText, requestRef, type CiCheck } from "../ci/ci.ts";
import { CliSetup, cliSetup } from "../ci/CliSetup.tsx";
import { CiButton } from "../ci/CiButton.tsx";
import { CiHead } from "../ci/CiHead.tsx";
import { useFading, useNow } from "../ci/useNow.ts";
import { useRequestsMoved } from "../ci/useRequestsMoved.ts";
import { l10n } from "../l10n.ts";
import { canReviewRequests, canWatchRequests, fixChecksInThread, hasPullRequests, pullRequestScopeKey, readPullRequestComments, readPullRequestLog, readPullRequests, sendCiFailures, useStore, watchThreadRequests, type CheckFailure, type PullRequestScope } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { RequestCard } from "./_components/RequestCard.tsx";
import { awaitingChecks, failuresOf, hasRunningChecks, openFailures, tallyRequests, type PullRequest, type PullRequestsRepo } from "./_lib/requests.ts";
import { ReviewDialog } from "./review/ReviewDialog.tsx";
import styles from "./PullRequests.module.scss";

/** How often the open panel reads again while a check runs, and once all have settled. */
const ACTIVE_MS = 30_000;
const SETTLED_MS = 120_000;

const scopeOf = (key: string): PullRequestScope => (key.startsWith("t:") ? { threadId: key.slice(2) } : { folder: key.slice(2) });

/** What is going, by request: a request's failures as `repo#n`, one job as `repo#n/check`. */
const requestKey = (repo: string, request: PullRequest, i: number) => `${repo}#${request.number ?? `i${i}`}`;

export function PullRequests() {
  const key = useStore(pullRequestScopeKey);
  const reads = useStore(hasPullRequests);
  if (!key)
    return (
      <EmptyState icon={GitPullRequest} headline={l10n.pullRequests.nowhere} data-empty="prs">
        {l10n.pullRequests.nowhereBody}
      </EmptyState>
    );
  if (!reads)
    return (
      <EmptyState icon={GitPullRequest} headline={l10n.pullRequests.off} data-empty="prs">
        {l10n.pullRequests.offBody}
      </EmptyState>
    );
  // Keyed by whose they are: another thread's or project's never show under this one's while it is read.
  return <Listed key={key} scopeKey={key} />;
}

/** Why a repo lists none, in the panel's words. */
function noneText(repo: PullRequestsRepo): string {
  switch (repo.note) {
    case "signedOut":
      return l10n.pullRequests.noteSignedOut;
    case "noCli":
      return l10n.pullRequests.noteNoCli;
    case "failed":
      return l10n.pullRequests.noteFailed(repo.error ?? "");
    case "unsupported":
    case "unpushed":
      return noteText(repo.note) ?? "";
    case "none":
      return repo.branch ? l10n.pullRequests.noneThread : l10n.pullRequests.noneRepo;
  }
}

function Listed(props: { scopeKey: string }) {
  const scope = scopeOf(props.scopeKey);
  const onThread = "threadId" in scope;
  const threadId = onThread ? scope.threadId : null;
  const watchable = useStore((s) => threadId !== null && canWatchRequests(s, threadId));
  const reviewable = useStore((s) => canReviewRequests(s, threadId));
  const [reviewing, setReviewing] = useState<{ repo: string; number: number; reference: string; title: string; at?: string } | null>(null);
  const watched = useStore((s) => !!s.threads.find((t) => t.id === threadId)?.prWatch);
  const [repos, setRepos] = useState<PullRequestsRepo[] | null>(null);
  const [busy, setBusy] = useState(false);
  // What is going to an agent: "all", a request's failures, or one job (see requestKey).
  const [going, setGoing] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; refused?: boolean } | null>(null);
  useFading(said, () => setSaid(null));
  const active = useRef(false);
  const last = useRef(Date.now());
  const tally = tallyRequests(repos ?? []);
  // A running check's duration counts up between reads.
  const now = useNow(hasRunningChecks(repos ?? []));

  const reread = useCallback(async () => {
    setBusy(true);
    last.current = Date.now();
    try {
      const got = await readPullRequests(scopeOf(props.scopeKey));
      if (got) {
        setRepos(got);
        active.current = hasRunningChecks(got) || awaitingChecks(got, Date.now());
        setSaid((was) => (was?.refused ? null : was));
      }
    } catch (e) {
      setSaid({ text: (e as Error).message, refused: true });
    } finally {
      setBusy(false);
    }
  }, [props.scopeKey]);

  useEffect(() => {
    void reread();
    const every = setInterval(() => {
      if (document.hidden || Date.now() - last.current < (active.current ? ACTIVE_MS : SETTLED_MS)) return;
      void reread();
    }, ACTIVE_MS);
    return () => clearInterval(every);
  }, [reread]);
  useRequestsMoved(() => void reread());

  /** Runs [work] as [key] going, saying what it came to or why it was refused. */
  const run = async (key: string, work: () => Promise<string | null>) => {
    setGoing(key);
    setSaid(null);
    try {
      const text = await work();
      if (text) setSaid({ text });
    } catch (e) {
      setSaid({ text: (e as Error).message, refused: true });
    } finally {
      setGoing(null);
    }
  };

  /** On a thread: its agent is sent [repo]'s failures, or [check]'s alone, or every failure without a repo. */
  const send = (key: string, only?: { repo: string; check?: string }) =>
    run(key, async () => {
      const sent = await sendCiFailures(only);
      return sent > 0 ? l10n.ciSent(sent) : l10n.ciNoFailures;
    });

  /** On a project: one thread on it briefed with [failures], opened once it exists. */
  const fix = (key: string, failures: CheckFailure[]) =>
    run(key, async () => {
      await fixChecksInThread(props.scopeKey.slice(2), failures);
      return null;
    });

  if (!repos) {
    if (!said?.refused) return <EmptyState icon={LoaderCircle} headline={l10n.pullRequests.reading} data-empty="prs-reading" />;
    return (
      <EmptyState
        icon={GitPullRequest}
        headline={l10n.pullRequests.unreadable}
        data-empty="prs"
        action={
          <Button disabled={busy} data-action="prs-refresh" onClick={() => void reread()}>
            <RefreshCw size={14} className={busy ? styles.spin : undefined} />
            {l10n.pullRequests.refresh}
          </Button>
        }
      >
        {said.text}
      </EmptyState>
    );
  }
  if (repos.length === 0)
    return (
      <EmptyState icon={GitPullRequest} headline={l10n.noRepos} data-empty="prs">
        {l10n.noReposBody}
      </EmptyState>
    );
  // Every failure on an open request; more than one go together from the head.
  const failures = openFailures(repos);
  // A thread's few start open on their checks; a project's many start as a list.
  const startOpen = onThread;
  return (
    <div className={styles.panel} data-prs-panel>
      <CiHead
        data-head="prs"
        // No coloured meter over the cards: each card already tells its own checks.
        meter={false}
        counts={[
          { tone: "neutral", count: tally.open, label: l10n.pullRequests.tallyOpen(tally.open) },
          { tone: "failed", count: tally.failing, label: l10n.pullRequests.tallyFailing(tally.failing) },
          { tone: "running", count: tally.running, label: l10n.pullRequests.tallyRunning(tally.running) },
          { tone: "passed", count: tally.passing, label: l10n.pullRequests.tallyPassing(tally.passing) },
        ]}
        bulk={
          failures.length > 1 &&
              (onThread ? (
                <CiButton tone="fix" title={l10n.ciSendFailuresHint} disabled={going !== null} data-action="send-prs-failures" onClick={() => void send("all")}>
                  {going === "all" ? <LoaderCircle size={12} className={styles.spin} /> : <Send size={12} />}
                  {going === "all" ? l10n.ciSending : l10n.ciSendAll}
                </CiButton>
              ) : (
                <CiButton tone="fix" title={l10n.ciFixAllHint} disabled={going !== null} data-action="fix-prs-failures" onClick={() => void fix("all", failures)}>
                  {going === "all" ? <LoaderCircle size={12} className={styles.spin} /> : <Wrench size={12} />}
                  {going === "all" ? l10n.ciFixStarting : l10n.ciFixAll}
                </CiButton>
              ))
        }
      />
      {said && (
        <div className={styles.said} data-said={said.refused ? "refused" : "note"}>
          {said.refused ? <Refusal>{said.text}</Refusal> : <Note>{said.text}</Note>}
        </div>
      )}
      <div className={styles.scroll} data-prs>
        {repos.map((repo, r) => (
          <section key={repo.dir} className={styles.repo} data-prs-repo={repo.repo}>
            <div className={styles.repoHead}>
              <span className={styles.name}>{repo.repo}</span>
              <span className={styles.branch} title={repo.branch}>
                {repo.branch}
              </span>
              {/* The bell and the reread ride the first repo's line rather than a band of its own. */}
              {r === 0 && watchable && (
                <IconButton
                  title={watched ? l10n.pullRequests.unwatch : l10n.pullRequests.watch}
                  aria-pressed={watched}
                  disabled={going !== null}
                  data-action="prs-watch"
                  onClick={() =>
                    void run("watch", async () => {
                      await watchThreadRequests(threadId!, !watched);
                      return null;
                    })
                  }
                >
                  <Bell size={13} />
                </IconButton>
              )}
              {r === 0 && (
                <IconButton title={l10n.pullRequests.refresh} disabled={busy} data-action="prs-refresh" onClick={() => void reread()}>
                  <RefreshCw size={13} className={busy ? styles.spin : undefined} />
                </IconButton>
              )}
            </div>
            {repo.requests.length === 0 &&
              (cliSetup(repo.host, repo.note) ? (
                <CliSetup host={repo.host} note={repo.note} busy={busy} onRecheck={() => void reread()} className={styles.setup} />
              ) : (
                <div className={styles.none} data-prs-note={repo.note}>
                  {noneText(repo)}
                </div>
              ))}
            {repo.requests.map((request, i) => {
              const key = requestKey(repo.repo, request, i);
              const fails = request.state === "open" && failuresOf(request).length > 0;
              // The thread's agent is sent what its branch's open request fails; a project starts a thread to fix it.
              const act = !fails ? null : onThread ? "send" : "fix";
              const failureOf = (check: CiCheck): CheckFailure => ({ repo: { repo: repo.repo, branch: request.branch }, check });
              return (
                <RequestCard
                  key={request.number ?? `${request.branch}-${i}`}
                  request={request}
                  repoBranch={repo.branch}
                  now={now}
                  startOpen={startOpen && (request.state === "open" || (i === 0 && (request.targetChecks?.length ?? 0) > 0))}
                  act={act}
                  going={going === key ? "all" : going?.startsWith(`${key}/`) ? going.slice(key.length + 1) : null}
                  busy={going !== null}
                  onAct={(check) => {
                    const at = check ? `${key}/${check.name}` : key;
                    if (onThread) void send(at, { repo: repo.repo, check: check?.name });
                    else void fix(at, check ? [failureOf(check)] : failuresOf(request).map(failureOf));
                  }}
                  readLog={(url, failed) => readPullRequestLog(scope, repo.repo, url, failed)}
                  readComments={request.number === undefined ? undefined : () => readPullRequestComments(scope, repo.repo, request.number!)}
                  onReview={
                    reviewable && request.number !== undefined
                      ? (at) => setReviewing({ repo: repo.repo, number: request.number!, reference: requestRef(request), title: request.title, at })
                      : undefined
                  }
                />
              );
            })}
          </section>
        ))}
      </div>
      {reviewing && (
        <ReviewDialog
          key={`${reviewing.repo}#${reviewing.number}`}
          scopeKey={props.scopeKey}
          scope={scope}
          {...reviewing}
          now={now}
          onClose={() => {
            setReviewing(null);
            void reread();
          }}
        />
      )}
    </div>
  );
}
