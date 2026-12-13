// Checks, a surface of the deck: the open thread's CI, or on the Projects hub
// the CI of the clicked project's own checkout (ci2). The roll-up and how
// many checks are in each state, then each repo's checks grouped by state
// with its PR/MR, or why it shows none, read as the panel opens and every
// half minute after (`threadChecks`, ci1): what the engine kept shows at once,
// then each repo fills in as it is read, one at a time (ci3). A job's log reads in place
// where the engine reads logs (pr1). On a thread a failure goes to its
// agent with its log tail on its own, or all of them at once (`ciFailures`);
// on a project, Fix in thread starts a thread on it briefed with the failure,
// or Fix all in thread one thread briefed with every failure.
import { CircleAlert, CircleCheckBig, CircleDashed, CircleX, Clock, FolderGit2, LoaderCircle, RefreshCw, Send, Unplug, Workflow, Wrench } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { CI_STATES, countedState, tallyChecks, type CiState, type ThreadChecksRepo } from "../ci/ci.ts";
import { CiButton } from "../ci/CiButton.tsx";
import { CiHead, type CiOverview } from "../ci/CiHead.tsx";
import { useFading, useNow } from "../ci/useNow.ts";
import { useRequestsMoved } from "../ci/useRequestsMoved.ts";
import { l10n } from "../l10n.ts";
import { readAgain } from "../lib/readAgain.ts";
import {
  fixChecksInThread,
  hasPullRequests,
  pullRequestScopeKey,
  readPullRequestLog,
  readsChecks,
  readsChecksByRepo,
  readThreadChecks,
  sendCiFailures,
  useStore,
  type CheckFailure,
  type PullRequestScope,
} from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { RepoChecks } from "./_components/RepoChecks.tsx";
import styles from "./Checks.module.scss";

/** How often the open panel reads again, as the engine reads a branch with checks running. */
const EVERY_MS = 30_000;

type Read = { repos: ThreadChecksRepo[]; state?: CiState };

/** One job of one row: a repo's branch and its release tags share its name, so the branch is in the key. */
const sendingKey = (repo: Pick<ThreadChecksRepo, "repo" | "branch">, check: string) => `${repo.repo}\n${repo.branch}\n${check}`;

/** Every failure across [repos] that blocks: a failure allowed to fail is left out, as the tally leaves it. */
const failuresOf = (repos: ThreadChecksRepo[]): CheckFailure[] => repos.flatMap((repo) => repo.checks.filter((check) => countedState(check) === "failed").map((check) => ({ repo, check })));

const scopeOf = (key: string): PullRequestScope => (key.startsWith("t:") ? { threadId: key.slice(2) } : { folder: key.slice(2) });

/**
 * [was] with [got]'s repos in their places (a one-repo answer carries only it) and its roll-up of them all.
 * A checkout carries several rows, its branch and its release tags, all of one dir: the answer's rows for a
 * dir take the place of all of [was]'s for it, so no row of it stands in for another or is shown twice.
 */
function withRepos(was: Read | null, got: Read): Read {
  if (!was) return got;
  const by = new Map<string, ThreadChecksRepo[]>();
  for (const r of got.repos) by.set(r.dir, [...(by.get(r.dir) ?? []), r]);
  const repos = was.repos.flatMap((r, i) => {
    const fresh = by.get(r.dir);
    if (!fresh) return [r];
    // The checkout's first row takes all its fresh ones; its later rows go.
    return was.repos.findIndex((w) => w.dir === r.dir) === i ? fresh : [];
  });
  return { repos, state: got.state };
}

export function Checks() {
  const key = useStore(pullRequestScopeKey);
  const ci = useStore(readsChecks);
  if (!key)
    return (
      <EmptyState icon={Workflow} headline={l10n.ciNoThread} data-empty="checks">
        {l10n.ciNoThreadBody}
      </EmptyState>
    );
  if (!ci)
    return (
      <EmptyState icon={Unplug} headline={l10n.ciOff} data-empty="checks">
        {l10n.ciOffBody}
      </EmptyState>
    );
  // Keyed by whose they are: another thread's or project's never show under this one's while it is read.
  return <ScopedChecks key={key} scopeKey={key} />;
}

/** The first read: the panel's shape drawn faintly, so it fills in rather than jumps. */
function Reading() {
  return (
    <div className={styles.reading} data-empty="checks-reading" role="status" aria-label={l10n.ciReadingRepo}>
      <div className={styles.ghostHead}>
        <i className={styles.ghostBadge} />
        <div className={styles.ghostLines}>
          <i style={{ width: "46%" }} />
          <i style={{ width: "28%" }} />
        </div>
      </div>
      <i className={styles.ghostBar} />
      {[0, 1].map((n) => (
        <div key={n} className={styles.ghostCard}>
          <i style={{ width: "52%" }} />
          <i style={{ width: "34%" }} />
          <i className={styles.ghostBar} />
          <i style={{ width: "78%" }} />
          <i style={{ width: "64%" }} />
        </div>
      ))}
      <span className={styles.readingSaid}>
        <LoaderCircle size={12} className={styles.spin} />
        {l10n.ciReadingRepo}
      </span>
    </div>
  );
}

function ScopedChecks(props: { scopeKey: string }) {
  // A project has no agent to send a failure to: Fix in thread starts one instead.
  const onThread = props.scopeKey.startsWith("t:");
  const byRepo = useStore(readsChecksByRepo);
  const [read, setRead] = useState<Read | null>(null);
  const [busy, setBusy] = useState(false);
  // The repo whose checks are being read now, by dir; the rest show what was kept.
  const [readingDir, setReadingDir] = useState<string | null>(null);
  // What is being sent: "all", or the one job as `repo/check`; reading its log takes seconds.
  const [sending, setSending] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; refused?: boolean } | null>(null);
  useFading(said, () => setSaid(null));
  // Logs read in place where the engine reads them (pr1).
  const logs = useStore(hasPullRequests);
  const tally = tallyChecks(read?.repos ?? []);
  // Every check finished and none failing: said in green where Fix all would sit.
  const tallied = CI_STATES.flatMap((s) => (tally[s] > 0 ? [l10n.ciTally[s](tally[s])] : []));
  const allPassed = tally.passed > 0 && tally.failed === 0 && tally.running === 0 && tally.pending === 0;
  // A running check's duration counts up between reads.
  const now = useNow(tally.running > 0);
  // One pass at a time, and none after the panel closes: a pass outlives its ticks. A request
  // that moves mid-pass is not dropped: one more pass follows, full if any asker wanted it so.
  const [gate] = useState(() => readAgain<boolean>((was, asked) => was || asked));
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);

  /**
   * One pass: the kept readings at once, then each repo read in turn, never-read ones first, each
   * shown as it lands. Rather than every repo's host calls before anything shows. [all] reads every
   * repo (Refresh); a tick reads only the stale ones, as the engine's background read would.
   */
  const pass = useCallback(
    async (all: boolean) => {
      setBusy(true);
      const scope = scopeOf(props.scopeKey);
      try {
        if (!byRepo) {
          const got = await readThreadChecks(scope);
          if (got && open.current) setRead(got);
          return;
        }
        const kept = await readThreadChecks(scope, { kept: true });
        if (!kept || !open.current) return;
        setRead(kept);
        // One read per repo: it answers with all of the repo's rows, its branch and its tags.
        const order = [...kept.repos.filter((r) => r.unread), ...kept.repos.filter((r) => !r.unread)].filter(
          (r, i, all) => all.findIndex((o) => o.repo === r.repo) === i,
        );
        for (const repo of order) {
          if (!open.current) return;
          setReadingDir(repo.dir);
          try {
            const got = await readThreadChecks(scope, { repo: repo.repo, due: !all && !repo.unread });
            if (got && open.current) setRead((was) => withRepos(was, got));
          } catch (e) {
            if (open.current) setSaid({ text: (e as Error).message, refused: true });
          }
        }
      } catch (e) {
        if (open.current) setSaid({ text: (e as Error).message, refused: true });
      } finally {
        if (open.current) {
          setReadingDir(null);
          setBusy(false);
        }
      }
    },
    [props.scopeKey, byRepo],
  );
  const reread = useCallback((all: boolean) => gate((each) => (open.current ? pass(each) : Promise.resolve()), all), [gate, pass]);

  useEffect(() => {
    void reread(true);
    const every = setInterval(() => {
      if (!document.hidden) void reread(false);
    }, EVERY_MS);
    return () => clearInterval(every);
  }, [reread]);
  useRequestsMoved(() => void reread(true));

  /** Fix in thread, on a project: one thread on it briefed with [failures], opened once it exists. */
  const fix = async (failures: CheckFailure[], key: string) => {
    setSending(key);
    setSaid(null);
    try {
      await fixChecksInThread(props.scopeKey.slice(2), failures);
    } catch (e) {
      setSaid({ text: (e as Error).message, refused: true });
    } finally {
      setSending(null);
    }
  };

  const send = async (only?: { repo: string; branch: string; check: string }) => {
    setSending(only ? sendingKey(only, only.check) : "all");
    setSaid(null);
    try {
      const sent = await sendCiFailures(only);
      setSaid({ text: sent > 0 ? l10n.ciSent(sent) : l10n.ciNoFailures });
    } catch (e) {
      setSaid({ text: (e as Error).message, refused: true });
    } finally {
      setSending(null);
    }
  };

  const refresh = (
    <IconButton title={l10n.ciRefresh} disabled={busy} data-action="checks-refresh" onClick={() => void reread(true)}>
      <RefreshCw size={13} className={busy ? styles.spin : undefined} />
    </IconButton>
  );

  if (!read) {
    if (!said?.refused) return <Reading />;
    return (
      <EmptyState
        icon={CircleAlert}
        headline={l10n.ciUnreadable}
        data-empty="checks"
        action={
          <Button disabled={busy} data-action="checks-refresh" onClick={() => void reread(true)}>
            <RefreshCw size={14} className={busy ? styles.spin : undefined} />
            {l10n.ciRefresh}
          </Button>
        }
      >
        {said.text}
      </EmptyState>
    );
  }
  if (read.repos.length === 0)
    return (
      <EmptyState icon={FolderGit2} headline={l10n.noRepos} data-empty="checks">
        {l10n.noReposBody}
      </EmptyState>
    );
  const total = CI_STATES.reduce((n, s) => n + tally[s], 0);
  const repoCount = new Set(read.repos.map((r) => r.dir)).size;
  // The worst of what is counted leads: failing, then going, then queued, then all passed.
  const overall: CiOverview = tally.failed > 0
    ? { tone: "failed", icon: <CircleX size={16} />, headline: l10n.ciOverall.failed(tally.failed) }
    : tally.running > 0
      ? { tone: "running", icon: <LoaderCircle size={16} className={styles.spin} />, headline: l10n.ciOverall.running }
      : tally.pending > 0
        ? { tone: "pending", icon: <Clock size={16} />, headline: l10n.ciOverall.pending }
        : allPassed
          ? { tone: "passed", icon: <CircleCheckBig size={16} />, headline: l10n.ciOverall.passed }
          : // Never empty: with nothing passed, failing or going, it says what there is.
            { tone: "neutral", icon: <CircleDashed size={16} />, headline: tallied.length > 0 ? tallied.join(" · ") : l10n.ciOverall.none };
  return (
    <div className={styles.panel} data-checks-panel>
      {/* The deck's tab already says Checks: the head carries the roll-up, its counts and their bar instead. */}
      <CiHead
        data-head="checks"
        overview={{ ...overall, detail: total > 0 ? l10n.ciOverallDetail(total, repoCount) : undefined }}
        counts={CI_STATES.map((s) => ({ tone: s, count: tally[s], label: l10n.ciTally[s](tally[s]) }))}
        actions={refresh}
        // One failure has its own Send (Fix in thread, on a project) on its row; all of them go together from here.
        bulk={
          tally.failed < 2 ? undefined : onThread ? (
            <CiButton tone="fix" title={l10n.ciSendFailuresHint} disabled={!!sending} data-action="send-ci-failures" onClick={() => void send()}>
              {sending === "all" ? <LoaderCircle size={12} className={styles.spin} /> : <Send size={12} />}
              {sending === "all" ? l10n.ciSending : l10n.ciSendAll}
            </CiButton>
          ) : (
            <CiButton tone="fix" title={l10n.ciFixAllHint} disabled={!!sending} data-action="fix-ci-failures" onClick={() => void fix(failuresOf(read.repos), "all")}>
              {sending === "all" ? <LoaderCircle size={12} className={styles.spin} /> : <Wrench size={12} />}
              {sending === "all" ? l10n.ciFixStarting : l10n.ciFixAll}
            </CiButton>
          )
        }
      />
      {said && (
        <div className={styles.said} data-said={said.refused ? "refused" : "note"}>
          {said.refused ? <Refusal>{said.text}</Refusal> : <Note>{said.text}</Note>}
        </div>
      )}
      <div className={styles.scroll} data-checks>
        {read.repos.map((repo) => (
          <RepoChecks
            key={`${repo.dir}\n${repo.branch}`}
            repo={repo}
            now={now}
            reading={readingDir === repo.dir}
            canSend={onThread}
            sending={sending}
            sendingKey={(check) => sendingKey(repo, check.name)}
            onSend={(check) => void send({ repo: repo.repo, branch: repo.branch, check: check.name })}
            onFix={onThread ? undefined : (check) => void fix([{ repo, check }], sendingKey(repo, check.name))}
            onRecheck={() => void reread(true)}
            readLog={logs ? (url, failed) => readPullRequestLog(scopeOf(props.scopeKey), repo.repo, url, failed) : undefined}
          />
        ))}
      </div>
    </div>
  );
}
