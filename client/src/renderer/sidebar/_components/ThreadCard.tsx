// The card a thread row opens on hover: what the one-line row has no room for. The
// full title, what its edge means, each repo and its branch, its git changes, its PRs/MRs, the standing
// context, the model, how long and how much the thread has worked, and its CI checks.
import { CircleCheck, GitBranch, GitMerge, GitPullRequest, TriangleAlert } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import type { CiMergeRequest, ThreadListStatus, ThreadRecord } from "../../../engine/wire.ts";
import { opensInBrowser, openPage, requestRef } from "../../ci/ci.ts";
import { CheckList } from "../../ci/CheckList.tsx";
import { folderName, leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { modelName, providerName } from "../../providers/providers.ts";
import { ask, openSpaceThread, selectThread, useStore, type ThreadWork } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { gitFacts, overlapChecked, rowSays, rowTone, setupState, withWatch, worked } from "../rowStatus.ts";
import styles from "./ThreadCard.module.scss";

type Repo = { name: string; branch?: string };

/** A worktree's folder is stored normalized, so the match is too. */
const normal = (folder: string) => folder.replaceAll("\\", "/").toLowerCase();

function reposOf(thread: ThreadRecord): Repo[] {
  return (thread.folders ?? []).map((folder) => ({
    name: folderName(thread, folder),
    branch: thread.worktrees?.find((w) => normal(w.folder) === normal(folder))?.branch || undefined,
  }));
}

/**
 * The repos grouped by branch, in the order each branch
 * first appears, so five repos on one long branch name it once. Repos whose
 * branch is unknown form their own group.
 */
function byBranch(repos: Repo[]): { branch?: string; names: string[] }[] {
  const groups = new Map<string | undefined, string[]>();
  for (const repo of repos) groups.set(repo.branch, [...(groups.get(repo.branch) ?? []), repo.name]);
  return [...groups].map(([branch, names]) => ({ branch, names }));
}

/**
 * `+added −deleted · N commits ahead` in the row's diff
 * colours, the other git facts quieter under it, then any conflict in red.
 */
function Changes(props: { work: ThreadWork | undefined; merged: boolean }) {
  const { work, merged } = props;
  // Landed work is on the base already, so its lines and commits are no longer the thread's own.
  const diff = !!work && !work.landed && (work.added > 0 || work.deleted > 0);
  const ahead = work?.landed ? 0 : (work?.ahead ?? 0);
  const rest = gitFacts(work, merged, { headline: false, conflict: false });
  const conflicts = work?.base ? work.conflictFiles.length : 0;
  return (
    <div data-card-changes>
      {(diff || ahead > 0) && (
        <div className={styles.quiet} data-card-headline>
          {diff && (
            <>
              <span className={cx(styles.count, styles.added)}>{l10n.rowDiffAdded(l10n.grouped(work.added))}</span>{" "}
              <span className={cx(styles.count, styles.deleted)}>{l10n.rowDiffDeleted(l10n.grouped(work.deleted))}</span>
            </>
          )}
          {diff && ahead > 0 && "  ·  "}
          {ahead > 0 && l10n.rowCommitsAhead(ahead)}
        </div>
      )}
      {rest.map((fact) => (
        <div key={fact} className={cx(styles.quiet, styles.restFact)}>
          {fact}
        </div>
      ))}
      {conflicts > 0 && work?.base && (
        <div className={styles.conflict} data-card-conflict>
          <TriangleAlert size={11} />
          {l10n.rowConflictsWithBase(conflicts, work.base)}
        </div>
      )}
    </div>
  );
}

/** The model the thread's agent runs, asked for when the card opens. */
function useModel(thread: ThreadRecord): string {
  const workspaceDir = useStore((s) => s.workspaceDir);
  const providers = useStore((s) => s.providers);
  const [model, setModel] = useState("");
  useEffect(() => {
    if (!workspaceDir || providers.length === 0) return;
    let current = true;
    ask({ type: "threadTuning", workspaceDir, threadId: thread.id }, "tuning")
      .then((tuning) => {
        if (current) setModel(modelName(providers.find((p) => p.id === tuning.provider), tuning.model));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [workspaceDir, providers, thread.id]);
  return model || providerName(providers, thread.provider);
}

function Fact(props: { name: string; children: ReactNode }) {
  return (
    <div className={styles.fact}>
      <div className={styles.label}>{props.name}</div>
      <div className={styles.value}>{props.children}</div>
    </div>
  );
}

/** Each repo's PR/MR and where it lands, as a link to its page, with the repo under it when there are several. */
function Requests(props: { requests: CiMergeRequest[] }) {
  const named = new Set(props.requests.map((r) => r.repo)).size > 1;
  return props.requests.map((request) => {
    const says = l10n.requestState(requestRef(request), request.merged, request.into);
    return (
      <div key={request.repo} className={styles.request} data-card-request={request.merged ? "merged" : "open"}>
        {request.merged ? <GitMerge size={11} /> : <GitPullRequest size={11} />}
        {opensInBrowser(request.url) ? (
          <button className={styles.link} title={request.url} onClick={() => openPage(request.url)}>
            {says}
          </button>
        ) : (
          <span>{says}</span>
        )}
        {named && <span className={cx(styles.quiet, styles.requestRepo)}>{request.repo}</span>}
      </div>
    );
  });
}

/**
 * What the row's edge and pulse stand for, spelt out under the title in the
 * edge's colour: needs you, its questions, ready, merged, else working while
 * a turn runs or a watch does (in the watch's words). The agent's own words
 * are the Needs you fact below.
 */
function State(props: { status: ThreadListStatus | undefined; live: boolean }) {
  const { status, live } = props;
  const tone = status && rowTone(status);
  const words = status && rowSays(status, { ownWords: false });
  if (tone && words) {
    return (
      <div className={styles.state} data-card-state={tone}>
        {tone === "ready" ? <CircleCheck size={12} /> : tone === "merged" ? <GitMerge size={12} /> : <i className={styles.stateDot} />}
        {words}
      </div>
    );
  }
  if (!live) return null;
  // A watch (watch1) is working too, said as what it watches.
  return (
    <div className={styles.state} data-card-state="working">
      <i className={styles.stateDot} />
      {(status?.kind === "watching" && words) || l10n.threadCardWorking}
    </div>
  );
}

/** While its checkouts are still being set up: waiting or running, and what is left in each. */
function Setup(props: { thread: ThreadRecord }) {
  const state = setupState(props.thread);
  if (!state) return null;
  const pending = (props.thread.worktrees ?? []).filter((w) => w.setupState).flatMap((w) => (w.setupPending ?? []).map((step) => ({ repo: leaf(w.folder), step })));
  return (
    <Fact name={l10n.threadCardSetup}>
      <div data-card-setup={state}>{state === "queued" ? l10n.setupQueuedHint : l10n.setupRunning}</div>
      {pending.map(({ repo, step }) => (
        <div key={`${repo} ${step}`} className={styles.quiet}>
          {repo}: {step.replaceAll("`", "")}
        </div>
      ))}
    </Fact>
  );
}

/**
 * The other open threads this one meets (olap1), conflicts first, one line
 * each: its mark, its title (a link that opens it), and the first file
 * with how many more; every path is in the line's tooltip. Then when the
 * radar last looked, so a stale answer reads as stale. Another space's
 * thread ([onScreen] false) names its own space's threads and opens there.
 */
function Overlaps(props: { work: ThreadWork; workspaceDir?: string; onScreen: boolean }) {
  const { workspaceDir, onScreen } = props;
  const threads = useStore((s) => (onScreen || !workspaceDir ? s.threads : (s.spaceThreads[workspaceDir] ?? [])));
  const overlaps = props.work.overlaps ?? [];
  const checked = overlapChecked(props.work, Date.now());
  const open = (id: string) => (onScreen ? selectThread(id) : workspaceDir && openSpaceThread(workspaceDir, id));
  return (
    <div data-card-overlaps>
      {overlaps.map((o) => {
        const title = threads.find((t) => t.id === o.threadId)?.title || l10n.overlap.unknownThread;
        const whole = l10n.overlap.entry(o.kind, title, o.files);
        return (
          <div key={o.threadId} className={styles.overlap} data-card-overlap={o.kind} title={whole}>
            {o.kind === "conflict" ? <TriangleAlert size={11} /> : <i className={styles.overlapRing} />}
            <button className={cx(styles.link, styles.overlapTitle)} aria-label={whole} onClick={() => open(o.threadId)}>
              {title}
            </button>
            <span className={styles.overlapFiles}>{l10n.overlap.files(o.files)}</span>
          </div>
        );
      })}
      {checked && (
        <div className={cx(styles.quiet, styles.overlapsChecked)} title={l10n.overlap.checkedHint} data-card-overlaps-checked>
          {checked}
        </div>
      )}
    </div>
  );
}

function Branch(props: { name: string }) {
  return (
    <span className={styles.branch} title={props.name}>
      <GitBranch size={11} />
      <span>{props.name}</span>
    </span>
  );
}

export function ThreadCard(props: {
  thread: ThreadRecord;
  live: boolean;
  /** The space the thread is in; the one on screen unless given. */
  workspaceDir?: string;
  /** False for another space's thread, as the Needs you strip shows one. */
  onScreen?: boolean;
}) {
  const { thread } = props;
  const model = useModel(thread);
  const repos = reposOf(thread);
  const listed = useStore((s) => s.threadRows[thread.id]);
  const merged = listed?.merged ?? false;
  const ci = listed?.ci;
  const work = useStore((s) => s.threadWork[thread.id]);
  const tokens = Object.values(thread.tokens ?? {}).reduce((sum, n) => sum + n, 0);
  const workedMs = thread.workedMs ?? 0;
  return (
    <div data-thread-card={thread.id}>
      <div className={styles.title}>{thread.title || l10n.untitled}</div>
      <State status={withWatch(listed?.status, listed?.watching)} live={props.live || !!listed?.watching} />
      {thread.forkedFrom && <Fact name={l10n.fork.cardLabel}>{thread.forkedFrom.title}</Fact>}
      {repos.length > 0 && (
        <Fact name={l10n.threadCardRepos}>
          {byBranch(repos).map((group) => (
            <div key={group.branch ?? ""} className={styles.group} data-card-branch-group={group.branch ?? ""}>
              <div>{group.names.join(", ")}</div>
              {group.branch && <Branch name={group.branch} />}
            </div>
          ))}
        </Fact>
      )}
      <Setup thread={thread} />
      {gitFacts(work, merged).length > 0 && (
        <Fact name={l10n.threadCardChanges}>
          <Changes work={work} merged={merged} />
        </Fact>
      )}
      {work && !thread.archivedAt && (work.overlaps?.length ?? 0) > 0 && (
        <Fact name={l10n.overlap.cardLabel}>
          <Overlaps work={work} workspaceDir={props.workspaceDir} onScreen={props.onScreen ?? true} />
        </Fact>
      )}
      {ci && ci.mergeRequests.length > 0 && (
        <Fact name={l10n.threadCardRequests}>
          <Requests requests={ci.mergeRequests} />
        </Fact>
      )}
      {thread.needsYou && (
        <Fact name={l10n.groupNeedsYou}>
          <div className={styles.context}>{thread.needsYou}</div>
        </Fact>
      )}
      {thread.context && (
        <Fact name={l10n.threadCardContext}>
          <div className={styles.context}>{thread.context}</div>
        </Fact>
      )}
      {model && <Fact name={l10n.threadCardModel}>{model}</Fact>}
      {/* A thread that has not worked yet has nothing to say here. */}
      {(workedMs > 0 || props.live) && (
        <Fact name={l10n.threadCardTimeWorking}>
          {worked(workedMs)}
          {props.live && <span className={styles.now}>{l10n.threadCardWorkingNow}</span>}
        </Fact>
      )}
      {tokens > 0 && <Fact name={l10n.threadCardTokens}>{l10n.compactCount(tokens)}</Fact>}
      {/* CI on its pushed branches: each repo, then its checks, the failing first. */}
      {ci && ci.repos.length > 0 && (
        <div className={styles.checks} data-card-checks>
          <div className={styles.label}>{l10n.ciChecks}</div>
          {ci.repos.map((repo) => (
            <CheckList key={repo.repo} repo={repo.repo} branch={repo.branch} state={repo.state} checks={repo.checks} now={Date.now()} />
          ))}
        </div>
      )}
    </div>
  );
}
