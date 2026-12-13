import { Archive, Brush, Check, Eraser, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { formatBytes } from "../lib/bytes.ts";
import { leaf } from "../lib/paths.ts";
import { since } from "../lib/time.ts";
import { l10n } from "../l10n.ts";
import { archivesWorktrees, archiveWorktree, clearBuildOutput, clearsBuildOutput, deleteWorktrees, failureReason, getState, listWorktrees, useStore, type Workspace } from "../store.ts";
import { readWorktreeUsage, refreshWorktreeUsage } from "../source-control/worktreeUsage.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { cx } from "../ui/cx.ts";
import { Dialog, DialogActions, DialogBody } from "../ui/Dialog.tsx";
import { Eyebrow } from "../ui/Eyebrow.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { Spinner } from "./_components/Spinner.tsx";
import { CLEAN_GROUPS, cleanUpPlan, itemKey, type CleanAction, type CleanGroup, type CleanItem, type CleanPlan } from "./_lib/cleanUp.ts";
import styles from "./CleanUpSpaceDialog.module.scss";

/** How an item's run went: under way, done (with what it freed), or refused with the engine's reason. */
type Outcome = { state: "working" } | { state: "done"; bytes: number } | { state: "failed"; why: string };

const ICONS: Record<CleanAction, ReactNode> = {
  archive: <Archive size={13} />,
  delete: <Trash2 size={13} />,
  forget: <Eraser size={13} />,
  clear: <Brush size={13} />,
};

/**
 * One question over what [workspace]'s worktrees can give back without losing
 * work, by group: merged leftovers, records of folders already gone, and build
 * output nothing is using. Each is ticked (a build changed within the day
 * starts unticked) and Clean up runs the ticked ones, each row settling on its
 * own result. Works on any space, not only the open one.
 */
export function CleanUpSpaceDialog(props: { workspace: Workspace; onClose: () => void; onOpenWorktrees: () => void }) {
  const dir = props.workspace.workspaceDir;
  const archives = useStore(archivesWorktrees);
  const clears = useStore(clearsBuildOutput);
  const [plan, setPlan] = useState<CleanPlan | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>(new Map());
  const [phase, setPhase] = useState<"picking" | "running" | "done">("picking");

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        // The rows and the measure side by side; a measure that fails only leaves the sizes off.
        const [list, usage] = await Promise.all([listWorktrees(false, dir), readWorktreeUsage(dir)]);
        if (!live) return;
        const next = cleanUpPlan(list.rows, { sizes: usage?.sizes, builds: usage?.buildSizes, archives, clears });
        setPlan(next);
        setTicked(new Set(next.items.filter((i) => i.ticked).map(itemKey)));
      } catch (e) {
        if (live) (setPlan({ items: [], held: 0 }), setRefused(failureReason(e)));
      }
    })();
    return () => {
      live = false;
    };
  }, [dir, archives, clears]);

  const items = plan?.items ?? [];
  const picked = items.filter((i) => ticked.has(itemKey(i)));
  const pickedBytes = picked.reduce((sum, i) => sum + (i.bytes ?? 0), 0);
  const size = pickedBytes > 0 ? formatBytes(pickedBytes) : null;
  const groups = useMemo(() => CLEAN_GROUPS.map((g) => ({ group: g, items: items.filter((i) => i.group === g) })).filter((g) => g.items.length > 0), [items]);
  const locked = phase !== "picking";

  const tick = (list: CleanItem[], on: boolean) =>
    setTicked((now) => {
      const next = new Set(now);
      for (const i of list) on ? next.add(itemKey(i)) : next.delete(itemKey(i));
      return next;
    });
  const stateOf = (list: CleanItem[]): boolean | "mixed" => {
    const n = list.filter((i) => ticked.has(itemKey(i))).length;
    return n === 0 ? false : n === list.length ? true : "mixed";
  };
  const settle = (path: string, outcome: Outcome) => setOutcomes((now) => new Map(now).set(path, outcome));

  /** Runs the ticked items: records and deletes by repo, then archives and clears one at a time, as the engine takes them. */
  const run = async () => {
    setPhase("running");
    setOutcomes(new Map(picked.map((i) => [itemKey(i), { state: "working" } as Outcome])));
    const of = (action: CleanAction) => picked.filter((i) => i.action === action);
    const removed = [...of("forget"), ...of("delete")];
    if (removed.length > 0) {
      const bytes = new Map(removed.map((i) => [i.row.path, i.bytes ?? 0]));
      await deleteWorktrees(
        removed.map((i) => i.row),
        (path, why) => settle(path, why === null ? { state: "done", bytes: bytes.get(path) ?? 0 } : { state: "failed", why }),
        dir,
      );
    }
    for (const item of of("archive")) {
      try {
        await archiveWorktree(item.row, dir);
        settle(item.row.path, { state: "done", bytes: item.bytes ?? 0 });
      } catch (e) {
        settle(item.row.path, { state: "failed", why: failureReason(e) });
      }
    }
    // Nothing running is stopped: one that started since the read refuses, and says so.
    await clearBuildOutput(
      of("clear").map((i) => i.row),
      (path, result) => settle(path, "bytes" in result ? { state: "done", bytes: result.bytes } : { state: "failed", why: result.refused }),
      false,
      dir,
    );
    setPhase("done");
    if (getState().workspaceDir === dir) void refreshWorktreeUsage();
  };

  const results = [...outcomes.values()];
  const doneCount = results.filter((o) => o.state === "done").length;
  const failedCount = results.filter((o) => o.state === "failed").length;
  const freed = formatBytes(results.reduce((sum, o) => sum + (o.state === "done" ? o.bytes : 0), 0));

  return (
    <Dialog wide title={l10n.cleanUpSpace.title(props.workspace.label)} onClose={props.onClose}>
      <p className={styles.lead}>{l10n.cleanUpSpace.lead}</p>
      <div className={styles.list} data-clean-up={dir}>
        {plan === null && (
          <div className={styles.note}>
            <Spinner size={14} />
            {l10n.cleanUpSpace.reading}
          </div>
        )}
        {plan !== null && items.length === 0 && !refused && <Note>{l10n.cleanUpSpace.nothing}</Note>}
        {groups.map(({ group, items: list }) => (
          <Group key={group} group={group} items={list} action={list[0]!.action} state={stateOf(list)} locked={locked} onTick={(on) => tick(list, on)}>
            {list.map((item) => (
              <Row key={itemKey(item)} item={item} ticked={ticked.has(itemKey(item))} outcome={outcomes.get(itemKey(item))} locked={locked} onTick={(on) => tick([item], on)} />
            ))}
          </Group>
        ))}
      </div>
      {plan !== null && plan.held > 0 && (
        <div className={styles.held}>
          <span>{l10n.cleanUpSpace.held(plan.held)}</span>
          <Button variant="subtle" data-action="open-worktrees" onClick={props.onOpenWorktrees}>
            {l10n.cleanUpSpace.openWorktrees}
          </Button>
        </div>
      )}
      {phase === "done" && (
        <DialogBody>
          <span className={cx(styles.message, failedCount > 0 && styles.failed)} role="status">
            {failedCount === 0 ? l10n.cleanUpSpace.finished(doneCount, freed) : l10n.cleanUpSpace.partly(doneCount, failedCount, freed)}
          </span>
        </DialogBody>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        {phase === "done" ? (
          <Button variant="primary" data-action="close" onClick={props.onClose}>
            {l10n.close}
          </Button>
        ) : (
          <>
            <Button onClick={props.onClose} disabled={phase === "running"}>
              {l10n.cancel}
            </Button>
            <Button variant="primary" disabled={picked.length === 0 || phase === "running"} data-action="confirm-clean-up" onClick={() => void run()}>
              {phase === "running" ? l10n.cleanUpSpace.running : l10n.cleanUpSpace.run(picked.length, size)}
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** A group's head (its tick, name, what a tick does and its total) and its rows. */
function Group(props: { group: CleanGroup; items: CleanItem[]; action: CleanAction; state: boolean | "mixed"; locked: boolean; onTick: (on: boolean) => void; children: ReactNode }) {
  const name = l10n.cleanUpSpace.groups[props.group];
  const bytes = props.items.reduce((sum, i) => sum + (i.bytes ?? 0), 0);
  return (
    <section className={styles.group} data-clean-group={props.group}>
      <div className={styles.head}>
        <Checkbox
          checked={props.state}
          disabled={props.locked}
          aria-label={l10n.cleanUpSpace.pickGroup(name)}
          title={l10n.cleanUpSpace.pickGroup(name)}
          data-action="pick-clean-group"
          onChange={props.onTick}
        />
        <span className={styles.headText}>
          <span className={styles.headLine}>
            <Eyebrow>{name}</Eyebrow>
            <span className={styles.count}>{props.items.length}</span>
          </span>
          <span className={styles.hint}>{l10n.cleanUpSpace.groupHint[props.action]}</span>
        </span>
        {bytes > 0 && <span className={styles.groupSize}>{formatBytes(bytes)}</span>}
      </div>
      {props.children}
    </section>
  );
}

/** One worktree: its tick, what it is, its size, then how its run went. */
function Row(props: { item: CleanItem; ticked: boolean; outcome?: Outcome; locked: boolean; onTick: (on: boolean) => void }) {
  const { row, action } = props.item;
  const name = row.branch ?? leaf(row.path);
  const recent = !props.item.ticked && row.changedAt !== undefined;
  // A gone folder's last change says nothing about it.
  const changed = row.changedAt !== undefined && !row.missing ? l10n.wtChangedAgo(l10n.ago(since(row.changedAt).unit, since(row.changedAt).count)) : null;
  const outcome = props.outcome;
  return (
    <div className={cx(styles.row, props.ticked && styles.ticked)} data-clean-item={row.path} data-clean-action={action}>
      <Checkbox checked={props.ticked} disabled={props.locked} aria-label={l10n.cleanUpSpace.pick(name)} title={l10n.cleanUpSpace.pick(name)} data-action="pick-clean-item" onChange={props.onTick} />
      <span className={styles.icon} aria-hidden>
        {ICONS[action]}
      </span>
      <span className={styles.what}>
        <span className={styles.branch} title={row.path}>
          {name}
        </span>
        <span className={styles.facts}>
          {[leaf(row.repo), row.threadTitle, changed].filter(Boolean).join(" · ")}
          {recent && (
            <span className={styles.recent} title={l10n.cleanUpSpace.recent}>
              {" "}
              · {l10n.cleanUpSpace.recent}
            </span>
          )}
        </span>
        {outcome?.state === "failed" && <Refusal>{outcome.why}</Refusal>}
      </span>
      <span className={styles.end}>
        {outcome?.state === "working" ? (
          <Spinner size={13} />
        ) : outcome?.state === "done" ? (
          <span className={styles.done}>
            <Check size={13} />
            {l10n.cleanUpSpace.done[action]}
            {outcome.bytes > 0 && <span className={styles.freed}>{formatBytes(outcome.bytes)}</span>}
          </span>
        ) : (
          props.item.bytes !== undefined && props.item.bytes > 0 && <span className={styles.size}>{formatBytes(props.item.bytes)}</span>
        )}
      </span>
    </div>
  );
}
