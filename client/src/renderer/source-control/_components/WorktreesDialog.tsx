import { Archive, ArchiveRestore, Brush, Eraser, FolderOpen, RefreshCw, RotateCcw, Search, Trash2, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { ArchivedWorktree, WorktreeRow, WorktreeRunning } from "../../../engine/wire.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { leaf } from "../../lib/paths.ts";
import { since } from "../../lib/time.ts";
import { useWorktreesLayout, type WorktreesLayout } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import {
  archivesWorktrees,
  archiveWorktree,
  clearBuildOutput,
  clearsBuildOutput,
  deleteWorktrees,
  failureReason,
  forgetArchivedWorktree,
  listWorktrees,
  notify,
  openFolder,
  restoreWorktree,
  stopsToClearBuilds,
  useStore,
} from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { refreshWorktreeUsage, useWorktreeUsage } from "../worktreeUsage.ts";
import styles from "./WorktreesDialog.module.scss";

/** Why a worktree stays, in words; undefined when it can be deleted. */
function keptBecause(row: WorktreeRow): string | undefined {
  const text = l10n.wtKept;
  switch (row.kept) {
    case undefined:
      return undefined;
    case "primary":
      return text.primary;
    case "thread":
      return row.threadTitle ? text.thread(row.threadTitle) : text.threadUnnamed;
    case "live":
      return text.live;
    case "dirty":
      return text.dirty;
    case "locked":
      return row.lockReason ? text.lockedBecause(row.lockReason) : text.locked;
    case "preparing":
      return text.preparing;
    default:
      return text.notListed;
  }
}

type Tone = "plain" | "accent" | "warn" | "danger" | "good";

/** The Dots layout's key, in the order it reads. */
const KEY_TONES: Tone[] = ["accent", "warn", "danger", "good", "plain"];

/** What there is to know about a checkout at a glance, each with its tone. */
function facts(row: WorktreeRow): { text: string; tone: Tone; hint?: string }[] {
  const out: { text: string; tone: Tone; hint?: string }[] = [];
  if (row.primary) out.push({ text: l10n.wtPrimary, tone: "plain" });
  if (row.threadId) out.push({ text: row.threadTitle ? l10n.wtThread(row.threadTitle) : l10n.wtThreadUnnamed, tone: "accent" });
  if (row.running?.length) out.push({ text: l10n.wtRunningChip(tally(row.running)), tone: "accent", hint: l10n.wtRunningHint(titles(row.running)) });
  else if (row.live) out.push({ text: l10n.wtLive, tone: "accent" });
  if (row.stray) out.push({ text: l10n.wtStray, tone: "danger" });
  if (row.missing) out.push({ text: l10n.wtMissing, tone: "danger" });
  if (row.preparing) out.push({ text: l10n.wtPreparing, tone: "accent" });
  else if (row.locked) out.push({ text: row.lockReason ? l10n.wtLockedBecause(row.lockReason) : l10n.wtLocked, tone: "plain" });
  if (row.dirty) out.push({ text: l10n.wtDirty, tone: "warn" });
  if (row.atRisk) out.push({ text: l10n.wtAtRisk(row.atRisk.count, !row.atRisk.complete), tone: "warn" });
  if (row.unpushed) out.push({ text: l10n.wtUnpushed(row.unpushed), tone: "warn" });
  if (row.leftRunning?.length) out.push({ text: l10n.wtLeftRunning(row.leftRunning), tone: "plain", hint: l10n.wtLeftRunningHint(row.leftRunning) });
  if (!row.missing && !row.primary && row.branch && row.upstream === false) out.push({ text: l10n.wtNoUpstream, tone: "plain" });
  if (row.merged && !row.primary) out.push({ text: l10n.wtMerged, tone: "good" });
  return out;
}

/** Work a delete would lose or leave only on its branch: uncommitted changes, ignored files only it holds, commits not pushed, or not merged. */
const risky = (row: WorktreeRow) =>
  !row.missing && !row.stray && (!!row.dirty || !!row.atRisk || (row.unpushed ?? 0) > 0 || (row.branch !== undefined && !row.merged));

/** How many of an at-risk row's files the confirmation names before "and N more". */
const NAMED_FILES = 5;

/** How many runs, terminals and agents [list] holds. */
const tally = (list: WorktreeRunning[]) => ({
  runs: list.filter((r) => r.kind === "run").length,
  terminals: list.filter((r) => r.kind === "terminal").length,
  agents: list.filter((r) => r.kind === "agent").length,
});

/** Each session's title, once. */
const titles = (list: WorktreeRunning[]) => [...new Set(list.map((r) => r.title || r.kind))];

/** Something the engine named runs in it, which a clear stops first. */
const running = (row: WorktreeRow) => (row.running?.length ?? 0) > 0;

/**
 * Its build output can be cleared now, however recently it changed: there is
 * some, and nothing runs in it, or [canStop] (wtm7) and the engine named what
 * runs, which the confirmation then says it stops. The main checkout is the
 * operator's own working folder and never offered.
 */
const clearable = (row: WorktreeRow, build: number | undefined, canStop: boolean) =>
  !row.primary && !row.missing && !row.stray && !row.preparing && (build ?? 0) > 0 && (!row.live || (canStop && running(row)));

/** When it last changed (commits, changed or untracked files), in words; null when git could not say. */
const changedAgo = (row: WorktreeRow, now: number) => {
  if (row.changedAt === undefined) return null;
  const { unit, count } = since(row.changedAt, now);
  return l10n.wtChangedAgo(l10n.ago(unit, count));
};

/** It can be archived: a leftover on a branch with nothing uncommitted (the engine checks again). */
const archivable = (row: WorktreeRow) => !row.kept && !row.missing && !row.stray && !row.preparing && row.branch !== undefined && !row.dirty;

/** Everything the filter matches against. */
const haystack = (row: WorktreeRow) => [row.branch, row.path, leaf(row.path), leaf(row.repo), row.threadTitle].filter(Boolean).join("\n").toLowerCase();

/**
 * Every worktree of the workspace's repos, by repo, each with what holds it;
 * main checkouts are left out. Leftovers can be ticked, one by one, by repo or
 * all at once, and deleted in one confirmed go; a record whose folder is gone
 * is cleared the same way. Branches stay. The list is
 * laid out as Settings > Git and Worktrees picks ([layout] overrides it).
 */
export function WorktreesDialog(props: { onClose: () => void; layout?: WorktreesLayout }) {
  const storedLayout = useWorktreesLayout();
  const layout = props.layout ?? storedLayout;
  const [rows, setRows] = useState<WorktreeRow[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [confirming, setConfirming] = useState<WorktreeRow[] | null>(null);
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [reading, setReading] = useState(true);
  // Rows from the engine's stored last read: shown, but nothing is deleted off them.
  const [stale, setStale] = useState(false);
  // Folders earlier deletes left on disk; each full read sweeps them again.
  const [cleaningUp, setCleaningUp] = useState<string[]>([]);
  // Archived worktrees (wtm5): checkout gone, branch and record kept.
  const canArchive = useStore(archivesWorktrees);
  const [archived, setArchived] = useState<ArchivedWorktree[]>([]);
  const [confirmingArchive, setConfirmingArchive] = useState<WorktreeRow | null>(null);
  const [archiving, setArchiving] = useState<Set<string>>(new Set());
  const [restoring, setRestoring] = useState<Set<string>>(new Set());
  const [restoreErrors, setRestoreErrors] = useState<Map<string, string>>(new Map());
  // Each worktree's size on disk, from the measure the badge and bottom bar share.
  const usage = useWorktreeUsage();
  const canClear = useStore(clearsBuildOutput);
  const canStop = useStore(stopsToClearBuilds);
  const [clearing, setClearing] = useState<Set<string>>(new Set());
  const [clearErrors, setClearErrors] = useState<Map<string, string>>(new Map());
  const [confirmingClear, setConfirmingClear] = useState<WorktreeRow[] | null>(null);
  const buildOf = (row: WorktreeRow) => usage?.buildSizes.get(row.path);

  /** Reads git again (the stored rows first with [cachedFirst]); resolves the fresh rows, or null when the read failed. */
  const load = useCallback(async (cachedFirst = false): Promise<WorktreeRow[] | null> => {
    setReading(true);
    try {
      if (cachedFirst) {
        const stored = await listWorktrees(true).catch(() => null);
        if (stored && !stored.cached) {
          // An engine without the store answered with a full read.
          setRows(stored.rows);
          setCleaningUp(stored.cleaningUp);
          setArchived(stored.archived);
          setRefused(null);
          return stored.rows;
        }
        if (stored && stored.rows.length > 0) {
          setRows(stored.rows);
          setArchived(stored.archived);
          setStale(true);
        }
      }
      const read = await listWorktrees();
      const next = read.rows;
      setCleaningUp(read.cleaningUp);
      setArchived(read.archived);
      setRows(next);
      setStale(false);
      setRefused(null);
      // A tick stays only on a row that can still be deleted.
      const free = new Set(next.filter((r) => !r.kept).map((r) => r.path));
      setSelected((now) => new Set([...now].filter((p) => free.has(p))));
      return next;
    } catch (e) {
      setRows((now) => now ?? []);
      setRefused((e as Error).message);
      return null;
    } finally {
      setReading(false);
    }
  }, []);
  useEffect(() => {
    void load(true);
  }, [load]);

  // A repo's main checkout is never a worktree to manage.
  const all = useMemo(() => (rows ?? []).filter((r) => !r.primary), [rows]);
  const needle = query.trim().toLowerCase();
  const shown = useMemo(() => (needle ? all.filter((r) => haystack(r).includes(needle)) : all), [all, needle]);
  const repos = [...new Set(shown.map((r) => r.repo))];
  const freeOf = (list: WorktreeRow[]) => list.filter((r) => !r.kept && !busy.has(r.path));
  const freeShown = freeOf(shown);
  const inUse = all.filter((r) => r.kept).length;
  const picked = all.filter((r) => selected.has(r.path) && !r.kept && !busy.has(r.path));
  const deleting = busy.size > 0;
  // Ticks and deletes wait for git's own answer, not the stored one.
  const held = deleting || stale;

  const stateOf = (list: WorktreeRow[]): boolean | "mixed" => {
    const n = list.filter((r) => selected.has(r.path)).length;
    return n === 0 ? false : n === list.length ? true : "mixed";
  };
  const tick = (list: WorktreeRow[], on: boolean) =>
    setSelected((now) => {
      const next = new Set(now);
      for (const r of list) on ? next.add(r.path) : next.delete(r.path);
      return next;
    });

  /** Deletes [targets], each row clearing on its own result. */
  const run = async (targets: WorktreeRow[]) => {
    setMessage(null);
    setBusy((now) => new Set([...now, ...targets.map((r) => r.path)]));
    setErrors((now) => {
      const next = new Map(now);
      for (const r of targets) next.delete(r.path);
      return next;
    });
    let removed = 0;
    let failed = 0;
    await deleteWorktrees(targets, (path, why) => {
      setBusy((now) => {
        const next = new Set(now);
        next.delete(path);
        return next;
      });
      if (why === null) {
        removed++;
        setRows((now) => now?.filter((r) => r.path !== path) ?? now);
        setSelected((now) => {
          const next = new Set(now);
          next.delete(path);
          return next;
        });
      } else {
        failed++;
        setErrors((now) => new Map(now).set(path, why));
      }
    });
    if (targets.length > 1 || failed > 0) setMessage({ text: failed === 0 ? l10n.wtBulkDone(removed) : l10n.wtBulkPartly(removed, failed), failed: failed > 0 });
    else notify("success", [l10n.gitNotice.worktreeDeleted(targets[0]!.path)]);
    // What a delete moved (a thread's record) shows on a fresh read, and the badge and bottom bar count again.
    void load();
    void refreshWorktreeUsage();
  };

  /** Archives [row]: its row goes and its record joins the archived ones; a refusal shows as the message. */
  const runArchive = async (row: WorktreeRow) => {
    setMessage(null);
    setArchiving((now) => new Set(now).add(row.path));
    try {
      const record = await archiveWorktree(row);
      setRows((now) => now?.filter((r) => r.path !== row.path) ?? now);
      setArchived((now) => [...now.filter((a) => a.path !== record.path), record]);
      notify("success", [l10n.wtArchived(row.branch ?? leaf(row.path))]);
      void refreshWorktreeUsage();
    } catch (e) {
      setMessage({ text: failureReason(e), failed: true });
    } finally {
      setArchiving((now) => {
        const next = new Set(now);
        next.delete(row.path);
        return next;
      });
    }
  };

  /** Restores [record]; a fresh read then lists it, preparing while its setup runs. */
  const runRestore = async (record: ArchivedWorktree) => {
    setMessage(null);
    setRestoring((now) => new Set(now).add(record.path));
    setRestoreErrors((now) => {
      const next = new Map(now);
      next.delete(record.path);
      return next;
    });
    try {
      await restoreWorktree(record);
      notify("success", [l10n.wtRestored(record.branch)]);
      await load();
      void refreshWorktreeUsage();
    } catch (e) {
      setRestoreErrors((now) => new Map(now).set(record.path, failureReason(e)));
    } finally {
      setRestoring((now) => {
        const next = new Set(now);
        next.delete(record.path);
        return next;
      });
    }
  };

  /** Drops [record]; its branch stays. */
  const runForget = async (record: ArchivedWorktree) => {
    try {
      await forgetArchivedWorktree(record);
      setArchived((now) => now.filter((a) => a.path !== record.path));
    } catch (e) {
      setRestoreErrors((now) => new Map(now).set(record.path, failureReason(e)));
    }
  };

  const archivedShown = needle
    ? archived.filter((a) => [a.branch, a.path, leaf(a.repo), a.threadTitle].filter(Boolean).join("\n").toLowerCase().includes(needle))
    : archived;

  /** Of [list], the worktrees whose build output can be cleared now, whatever their age. */
  const clearableOf = (list: WorktreeRow[]) => list.filter((r) => clearable(r, buildOf(r), canStop) && !busy.has(r.path) && !clearing.has(r.path));

  /**
   * Offers the build output of the ticked worktrees of [list], or of every
   * one there when none is ticked; the confirmation picks which, a running
   * one left unticked until the operator ticks it.
   */
  const findBuilds = (list: WorktreeRow[]) => {
    setMessage(null);
    const offered = clearableOf(list);
    const ticked = offered.filter((r) => selected.has(r.path));
    const targets = ticked.length > 0 ? ticked : offered;
    if (targets.length === 0) setMessage({ text: canStop ? l10n.wtNoBuildsAny : l10n.wtNoBuilds, failed: false });
    else setConfirmingClear(targets);
  };

  /** Clears [targets]' build output one by one, stopping what the confirmation named first, each row settling on its own result. */
  const runClear = async (targets: WorktreeRow[]) => {
    setMessage(null);
    setClearing((now) => new Set([...now, ...targets.map((r) => r.path)]));
    setClearErrors((now) => {
      const next = new Map(now);
      for (const r of targets) next.delete(r.path);
      return next;
    });
    let cleared = 0;
    let failed = 0;
    let freed = 0;
    let stopped = 0;
    const named = new Set(targets.filter(running).map((r) => r.path));
    await clearBuildOutput(
      targets,
      (path, result) => {
        setClearing((now) => {
          const next = new Set(now);
          next.delete(path);
          return next;
        });
        if ("bytes" in result) {
          cleared++;
          freed += result.bytes;
          stopped += result.stopped.length;
        } else {
          failed++;
          const why = result.running.length > 0 ? l10n.wtNotClearedRunning(titles(result.running), named.has(path)) : result.refused;
          setClearErrors((now) => new Map(now).set(path, why));
        }
      },
      canStop,
    );
    const done = failed === 0 ? l10n.wtClearDone(cleared, formatBytes(freed)) : l10n.wtClearPartly(cleared, failed, formatBytes(freed));
    setMessage({ text: stopped > 0 ? `${done} ${l10n.wtClearStopped(stopped)}` : done, failed: failed > 0 });
    // What ran in them has stopped, so their rows read again.
    if (named.size > 0) void load();
    void refreshWorktreeUsage();
  };

  const head = (
    <span className={styles.headActions}>
      {rows !== null && <span className={styles.summary}>{l10n.wtSummary(all.length, inUse, usage ? formatBytes(usage.bytes) : null)}</span>}
      <IconButton title={l10n.wtRefresh} data-action="refresh-worktrees" disabled={reading || deleting} onClick={() => void load()}>
        <RefreshCw size={14} className={cx(reading && styles.spin)} />
      </IconButton>
    </span>
  );

  return (
    <Dialog wide title={l10n.wtTitle} onClose={props.onClose} actions={head}>
      <p className={styles.intro}>{l10n.wtIntro}</p>

      <div className={styles.toolbar}>
        <label className={styles.filter}>
          <Search size={14} className={styles.filterIcon} />
          <Field value={query} placeholder={l10n.wtFilter} data-action="filter-worktrees" onChange={(e) => setQuery(e.target.value)} />
        </label>
        <Checkbox
          checked={stateOf(freeShown)}
          disabled={freeShown.length === 0 || held}
          title={l10n.wtSelectAllHint}
          data-action="select-all-worktrees"
          onChange={(on) => tick(freeShown, on)}
        >
          {l10n.wtSelectAll(freeShown.length)}
        </Checkbox>
        {canClear && (
          <Button variant="subtle" title={canStop ? l10n.wtClearBuildsStopHint : l10n.wtClearBuildsHint} disabled={held || reading || !usage || clearing.size > 0} data-action="clear-builds" onClick={() => findBuilds(shown)}>
            <Brush size={14} />
            {clearing.size > 0 ? l10n.wtClearing : l10n.wtClearBuilds}
          </Button>
        )}
        <Button variant="danger" disabled={picked.length === 0 || held} data-action="delete-selected-worktrees" onClick={() => setConfirming(picked)}>
          <Trash2 size={14} />
          {deleting ? l10n.wtDeleting : picked.length === 0 ? l10n.wtDeleteSelected : l10n.wtDeleteCount(picked.length)}
        </Button>
      </div>

      {message && <div className={cx(styles.message, message.failed && styles.failed)}>{message.text}</div>}
      {cleaningUp.length > 0 && (
        <div className={styles.message} title={cleaningUp.join("\n")} data-cleaning-up={cleaningUp.length}>
          {l10n.wtCleaningUp(cleaningUp.length)}{" "}
          <Button variant="subtle" disabled={reading} data-action="retry-cleanup" onClick={() => void load()}>
            <RefreshCw size={14} />
            {l10n.wtCleaningUpRetry}
          </Button>
        </div>
      )}

      {/* Dots name nothing until hovered, so the key says what each colour means. */}
      {layout === "dots" && (
        <ul className={styles.key} aria-label={l10n.wtKey}>
          {KEY_TONES.map((tone) => (
            <li key={tone}>
              <span className={cx(styles.dot, styles[tone])} aria-hidden />
              {l10n.wtKeyTones[tone]}
            </li>
          ))}
        </ul>
      )}

      <div className={styles.list} data-layout={layout}>
        {rows === null && <Note>{l10n.wtReading}</Note>}
        {stale && <Note>{l10n.wtStale}</Note>}
        {rows?.length === 0 && !refused && <Note>{l10n.wtNone}</Note>}
        {all.length > 0 && shown.length === 0 && <Note>{l10n.wtNoMatch}</Note>}
        {repos.map((repo) => {
          const group = shown.filter((r) => r.repo === repo);
          const free = freeOf(group);
          const repoBuild = canClear ? clearableOf(group).reduce((sum, r) => sum + (buildOf(r) ?? 0), 0) : 0;
          return (
            <section key={repo} className={styles.group} data-repo={repo}>
              <div className={styles.repo}>
                <Checkbox
                  checked={stateOf(free)}
                  disabled={free.length === 0 || held}
                  aria-label={l10n.wtSelectRepo(leaf(repo))}
                  title={l10n.wtSelectRepo(leaf(repo))}
                  data-action="select-repo-worktrees"
                  onChange={(on) => tick(free, on)}
                />
                <Eyebrow>{leaf(repo)}</Eyebrow>
                <span className={styles.repoCount}>{l10n.wtRepoSummary(group.length, group.filter((r) => r.kept).length)}</span>
                {repoBuild > 0 && (
                  <IconButton
                    title={l10n.wtClearRepo(leaf(repo), formatBytes(repoBuild))}
                    disabled={held || reading || clearing.size > 0}
                    data-action="clear-repo-builds"
                    onClick={() => findBuilds(group)}
                  >
                    <Brush size={14} />
                  </IconButton>
                )}
              </div>
              {group.map((row) => (
                <Row
                  key={row.path}
                  row={row}
                  size={usage?.sizes.get(row.path)}
                  build={canClear && clearable(row, buildOf(row), canStop) ? buildOf(row) : undefined}
                  ticked={selected.has(row.path)}
                  busy={busy.has(row.path) || archiving.has(row.path)}
                  clearing={clearing.has(row.path)}
                  error={errors.get(row.path)}
                  clearError={clearErrors.get(row.path)}
                  locked={held}
                  onTick={(on) => tick([row], on)}
                  onDelete={() => (row.missing ? void run([row]) : setConfirming([row]))}
                  onClear={() => setConfirmingClear([row])}
                  onArchive={canArchive && archivable(row) ? () => setConfirmingArchive(row) : undefined}
                />
              ))}
            </section>
          );
        })}
        {archivedShown.length > 0 && (
          <section className={styles.group} data-archived>
            <div className={styles.repo}>
              <Eyebrow>{l10n.wtArchivedHead(archivedShown.length)}</Eyebrow>
            </div>
            {archivedShown.map((record) => (
              <ArchivedRow
                key={record.path}
                record={record}
                restoring={restoring.has(record.path)}
                error={restoreErrors.get(record.path)}
                locked={held}
                onRestore={() => void runRestore(record)}
                onForget={() => void runForget(record)}
              />
            ))}
          </section>
        )}
      </div>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.close}</Button>
      </DialogActions>
      {confirming && (
        <ConfirmDelete
          targets={confirming}
          onClose={() => setConfirming(null)}
          onConfirm={() => {
            const targets = confirming;
            setConfirming(null);
            void run(targets);
          }}
        />
      )}
      {confirmingClear && (
        <ConfirmClear
          targets={confirmingClear}
          builds={usage?.buildSizes}
          onClose={() => setConfirmingClear(null)}
          onConfirm={(targets) => {
            setConfirmingClear(null);
            void runClear(targets);
          }}
        />
      )}
      {confirmingArchive && (
        <ConfirmArchive
          row={confirmingArchive}
          size={usage?.sizes.get(confirmingArchive.path)}
          onClose={() => setConfirmingArchive(null)}
          onConfirm={() => {
            const row = confirmingArchive;
            setConfirmingArchive(null);
            void runArchive(row);
          }}
        />
      )}
    </Dialog>
  );
}

/** One archived worktree: its branch, repo and when, with Restore and Forget. */
function ArchivedRow(props: {
  record: ArchivedWorktree;
  restoring: boolean;
  error?: string;
  locked: boolean;
  onRestore: () => void;
  onForget: () => void;
}) {
  const { record } = props;
  const { unit, count } = since(record.archivedAt);
  return (
    <div className={styles.row} data-archived-worktree={record.path}>
      <span aria-hidden />
      <span className={styles.what}>
        <span className={styles.line}>
          <span className={styles.branch}>{record.branch}</span>
          {record.threadTitle && <span className={cx(styles.fact, styles.accent)}>{l10n.wtThread(record.threadTitle)}</span>}
          <span className={cx(styles.fact, styles.plain)}>{l10n.wtArchivedAgo(l10n.ago(unit, count))}</span>
        </span>
        <span className={styles.path} title={record.path}>
          {leaf(record.repo)} · {leaf(record.path)}
        </span>
        {props.error && <Refusal>{l10n.wtNotRestored(props.error)}</Refusal>}
      </span>
      <span className={styles.size} />
      <span className={cx(styles.actions, styles.shown)}>
        {props.restoring ? (
          <span className={styles.working}>{l10n.wtRestoring}</span>
        ) : (
          <>
            <Button variant="subtle" title={l10n.wtRestoreHint} disabled={props.locked} data-action="restore-worktree" onClick={props.onRestore}>
              <ArchiveRestore size={14} />
              {l10n.wtRestore}
            </Button>
            <IconButton title={l10n.wtForgetArchived} disabled={props.locked} data-action="forget-archived-worktree" onClick={props.onForget}>
              <X size={14} />
            </IconButton>
          </>
        )}
      </span>
    </div>
  );
}

/** One question before an archive: what it frees, that the branch stays, and what the folder alone holds. */
function ConfirmArchive(props: { row: WorktreeRow; size?: number; onConfirm: () => void; onClose: () => void }) {
  const { row } = props;
  const branch = row.branch ?? leaf(row.path);
  return (
    <Dialog title={l10n.wtArchiveTitle(branch)} onClose={props.onClose}>
      <DialogBody>{l10n.wtArchiveBody(branch)}</DialogBody>
      {row.atRisk && row.atRisk.paths.length > 0 && (
        <div className={styles.risks}>
          <span className={styles.risksHead}>{l10n.wtArchiveLost}</span>
          <span className={styles.riskFiles} data-at-risk={row.path}>
            {[...row.atRisk.paths.slice(0, NAMED_FILES), ...(row.atRisk.count > NAMED_FILES ? [l10n.wtAtRiskMore(row.atRisk.count - NAMED_FILES)] : [])].join(", ")}
          </span>
        </div>
      )}
      <StopsFirst targets={[row]} />
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" data-action="confirm-archive" onClick={props.onConfirm}>
          <Archive size={14} />
          {props.size !== undefined ? `${l10n.wtArchiveAction} (${formatBytes(props.size)})` : l10n.wtArchiveAction}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** One checkout: its tick, its branch and facts, and what can be done with it. [build] is set when its build output can be cleared. */
function Row(props: {
  row: WorktreeRow;
  size?: number;
  build?: number;
  ticked: boolean;
  busy: boolean;
  clearing: boolean;
  error?: string;
  clearError?: string;
  locked: boolean;
  onTick: (on: boolean) => void;
  onDelete: () => void;
  onClear: () => void;
  /** Set when it can be archived. */
  onArchive?: () => void;
}) {
  const { row } = props;
  const kept = keptBecause(row);
  const name = row.branch ?? leaf(row.path);
  return (
    <div className={cx(styles.row, props.ticked && styles.ticked)} data-worktree={row.path}>
      <Checkbox
        checked={props.ticked && !kept}
        disabled={!!kept || props.busy || props.locked}
        aria-label={l10n.wtSelectRow(name)}
        title={kept ? l10n.wtCannotSelect(kept) : l10n.wtSelectRow(name)}
        data-action="select-worktree"
        onChange={props.onTick}
      />
      <span className={styles.what}>
        <span className={styles.line}>
          <span className={styles.branch}>{row.branch ?? (row.missing ? leaf(row.path) : l10n.detached)}</span>
          {facts(row).map((f) => (
            <span key={f.text} className={cx(styles.fact, styles[f.tone])} title={f.hint ?? f.text}>
              {f.text}
            </span>
          ))}
        </span>
        {/* The folder's own name (already the title when there is no branch); the whole path on hover. */}
        {row.branch !== undefined && (
          <span className={styles.path} title={row.path}>
            {leaf(row.path)}
          </span>
        )}
        {row.atRisk && row.atRisk.paths.length > 0 && (
          <span className={styles.riskLine} title={row.atRisk.paths.join("\n")}>
            <TriangleAlert size={11} />
            <span className={styles.riskNames}>
              {row.atRisk.paths.slice(0, NAMED_FILES).join(", ")}
              {row.atRisk.count > NAMED_FILES ? `, ${l10n.wtAtRiskMore(row.atRisk.count - NAMED_FILES)}` : ""}
            </span>
          </span>
        )}
        {props.error && <Refusal>{l10n.wtNotDeleted(props.error)}</Refusal>}
        {props.clearError && <Refusal>{l10n.wtNotCleared(props.clearError)}</Refusal>}
      </span>
      <span className={styles.size}>{props.size !== undefined && !row.missing ? l10n.wtSize(formatBytes(props.size)) : ""}</span>
      <span className={styles.actions}>
        {!row.missing && (
          <IconButton title={l10n.wtOpenFolder} data-action="open-worktree-folder" onClick={() => openFolder(row.path)}>
            <FolderOpen size={14} />
          </IconButton>
        )}
        {props.build !== undefined && !props.busy && !props.clearing && (
          <IconButton
            title={running(row) ? l10n.wtClearBuildStops(formatBytes(props.build)) : l10n.wtClearBuild(formatBytes(props.build))}
            disabled={props.locked}
            data-action="clear-build-output"
            onClick={props.onClear}
          >
            <Brush size={14} />
          </IconButton>
        )}
        {props.onArchive && !props.busy && !props.clearing && (
          <IconButton title={l10n.wtArchive} disabled={props.locked} data-action="archive-worktree" onClick={props.onArchive}>
            <Archive size={14} />
          </IconButton>
        )}
        {props.clearing ? (
          <span className={styles.working}>{l10n.wtClearing}</span>
        ) : props.busy ? (
          <span className={styles.working}>{l10n.wtDeleting}</span>
        ) : row.missing && !kept ? (
          <Button variant="subtle" title={l10n.wtClearRecordHint} disabled={props.locked} data-action="clear-worktree-record" onClick={props.onDelete}>
            {props.error ? <RotateCcw size={14} /> : <Eraser size={14} />}
            {props.error ? l10n.wtRetry : l10n.wtClearRecord}
          </Button>
        ) : (
          <IconButton
            className={styles.delete}
            title={kept ?? (props.error ? l10n.wtRetry : l10n.wtDelete)}
            disabled={!!kept || props.locked}
            data-action="delete-worktree"
            onClick={props.onDelete}
          >
            {props.error ? <RotateCcw size={14} /> : <Trash2 size={14} />}
          </IconButton>
        )}
      </span>
    </div>
  );
}

/** One question for one delete or many, naming the work that lives on only in its branch. */
function ConfirmDelete(props: { targets: WorktreeRow[]; onConfirm: () => void; onClose: () => void }) {
  const n = props.targets.length;
  const atRisk = props.targets.filter(risky);
  const title = n === 1 ? l10n.wtDeleteTitle(props.targets[0]!.branch ?? leaf(props.targets[0]!.path)) : l10n.wtBulkTitle(n);
  return (
    <Dialog title={title} onClose={props.onClose}>
      <DialogBody>{n === 1 ? l10n.wtDeleteBody : l10n.wtBulkBody}</DialogBody>
      {atRisk.length > 0 && (
        <div className={styles.risks}>
          <span className={styles.risksHead}>{n === 1 ? l10n.wtRiskyOne : l10n.wtBulkRisky(atRisk.length)}</span>
          {atRisk.map((r) => (
            <div key={r.path} className={styles.risk}>
              <span className={styles.branch}>{r.branch ?? leaf(r.path)}</span>
              <span className={styles.riskWhy}>
                {[
                  leaf(r.repo),
                  r.dirty ? l10n.wtDirtyLost : null,
                  r.atRisk ? l10n.wtAtRiskLost(r.atRisk.count, !r.atRisk.complete) : null,
                  (r.unpushed ?? 0) > 0 ? l10n.wtUnpushed(r.unpushed!) : null,
                  r.branch !== undefined && !r.merged ? l10n.wtNotMerged : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {r.atRisk && r.atRisk.paths.length > 0 && (
                <span className={styles.riskFiles} data-at-risk={r.path}>
                  {[...r.atRisk.paths.slice(0, NAMED_FILES), ...(r.atRisk.count > NAMED_FILES ? [l10n.wtAtRiskMore(r.atRisk.count - NAMED_FILES)] : [])].join(", ")}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      <StopsFirst targets={props.targets} />
      {n > 1 && atRisk.length < n && (
        <div className={styles.targets}>
          {props.targets
            .filter((r) => !risky(r))
            .map((r) => (
              <span key={r.path} className={styles.target}>
                {r.branch ?? leaf(r.path)}
              </span>
            ))}
        </div>
      )}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="danger" data-action="confirm" onClick={props.onConfirm}>
          {n === 1 ? l10n.scDeleteAction : l10n.wtBulkAction(n)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The processes left running in [targets] that going ahead stops first; nothing when there are none. */
function StopsFirst(props: { targets: WorktreeRow[] }) {
  const names = [...new Set(props.targets.flatMap((r) => r.leftRunning ?? []))];
  return names.length > 0 ? (
    <DialogBody>
      <span data-stops-first>{l10n.wtStopsFirst(names)}</span>
    </DialogBody>
  ) : null;
}

/**
 * One question for clearing the build output of one worktree or many, naming
 * each with its size, when it last changed and what runs in it. With many,
 * each has a tick, so a worktree still being worked in can be left out: one
 * something runs in starts unticked. When the picked ones have something
 * running, the question says what stops, in total, and asks Stop and clear.
 */
function ConfirmClear(props: {
  targets: WorktreeRow[];
  builds: Map<string, number> | undefined;
  onConfirm: (picked: WorktreeRow[]) => void;
  onClose: () => void;
}) {
  const now = Date.now();
  const many = props.targets.length > 1;
  const [left, setLeft] = useState<Set<string>>(() => new Set(many ? props.targets.filter(running).map((r) => r.path) : []));
  const picked = props.targets.filter((r) => !left.has(r.path));
  const total = picked.reduce((sum, r) => sum + (props.builds?.get(r.path) ?? 0), 0);
  const stops = picked.flatMap((r) => r.running ?? []);
  return (
    <Dialog title={l10n.wtClearTitle(picked.length)} onClose={props.onClose}>
      {stops.length > 0 ? (
        <DialogBody>
          <span data-stops-then-clears>{l10n.wtStopsThenClears(tally(stops), formatBytes(total))}</span> {l10n.wtStopsThenClearsNote}
        </DialogBody>
      ) : (
        <DialogBody>{l10n.wtClearBody}</DialogBody>
      )}
      <div className={cx(styles.risks, styles.builds)}>
        {props.targets.map((r) => {
          const build = props.builds?.get(r.path);
          const name = r.branch ?? leaf(r.path);
          return (
            <div key={r.path} className={styles.risk} data-clear={r.path}>
              {many && (
                <Checkbox
                  checked={!left.has(r.path)}
                  aria-label={l10n.wtClearPick(name)}
                  title={l10n.wtClearPick(name)}
                  data-action="pick-clear"
                  onChange={(on) =>
                    setLeft((was) => {
                      const next = new Set(was);
                      on ? next.delete(r.path) : next.add(r.path);
                      return next;
                    })
                  }
                />
              )}
              <span className={styles.branch}>{name}</span>
              {running(r) && (
                <span className={cx(styles.fact, styles.accent)} title={l10n.wtRunningHint(titles(r.running!))} data-running={r.path}>
                  {l10n.wtRunningChip(tally(r.running!))}
                </span>
              )}
              <span className={styles.riskWhy}>
                {[leaf(r.repo), build !== undefined ? formatBytes(build) : null, changedAgo(r, now)].filter(Boolean).join(" · ")}
              </span>
            </div>
          );
        })}
      </div>
      <StopsFirst targets={picked} />
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant={stops.length > 0 ? "danger" : "primary"} disabled={picked.length === 0} data-action="confirm-clear" onClick={() => props.onConfirm(picked)}>
          {stops.length > 0 ? l10n.wtStopAndClear(formatBytes(total)) : l10n.wtClearAction(formatBytes(total))}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
