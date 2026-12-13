import { useEffect, useState } from "react";

import type { CleanupItem, CleanupRules, CleanupRun } from "../../../engine/wire.ts";
import { formatBytes } from "../../lib/bytes.ts";
import { leaf } from "../../lib/paths.ts";
import { since } from "../../lib/time.ts";
import { l10n } from "../../l10n.ts";
import { cleansWorktrees, clearsLandedBuilds, useStore, worktreeCleanup } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import styles from "./WorktreeCleanup.module.scss";

const DAYS = [1, 3, 7, 14, 30, 60, 90];
// One empty list, so the store selector answers the same thing each time.
const NO_FOLDERS: string[] = [];

const dayOptions = (current: number) =>
  [...new Set([...DAYS, current])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: l10n.prefs.cleanupDays(n) }));

/** When clear builds acts (wtm8): once merged, or that or N idle days. */
const clearOptions = (current: number) => [
  { value: "0", label: l10n.prefs.cleanupMergedOnly },
  ...[...new Set([...DAYS, current])]
    .filter((n) => n > 0)
    .sort((a, b) => a - b)
    .map((n) => ({ value: String(n), label: l10n.prefs.cleanupMergedOrDays(n) })),
];

const agoOf = (at: number) => {
  const { unit, count } = since(at);
  return l10n.ago(unit, count);
};

/**
 * The open space's cleanup rules (wtm6): clear the builds of worktrees whose
 * branch has landed (wtm8) or that sit idle, and archive or delete merged
 * leftovers, both off until turned on, with a preview, a Run now and what
 * past runs freed.
 */
export function WorktreeCleanup() {
  const able = useStore(cleansWorktrees);
  const landed = useStore(clearsLandedBuilds);
  const workspaceDir = useStore((s) => s.workspaceDir);
  const folders = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir)?.folders ?? NO_FOLDERS);
  const [rules, setRules] = useState<CleanupRules | null>(null);
  const [activity, setActivity] = useState<CleanupRun[]>([]);
  const [matches, setMatches] = useState<CleanupItem[] | null>(null);
  const [busy, setBusy] = useState<"preview" | "run" | null>(null);
  const [refused, setRefused] = useState<string | null>(null);

  useEffect(() => {
    if (!able || !workspaceDir) return;
    let stale = false;
    setRules(null);
    setMatches(null);
    worktreeCleanup("read").then(
      (reply) => {
        if (stale) return;
        setRules(reply.rules);
        setActivity(reply.activity);
      },
      (error: unknown) => !stale && setRefused(String(error instanceof Error ? error.message : error)),
    );
    return () => {
      stale = true;
    };
  }, [able, workspaceDir]);

  if (!able || !workspaceDir) return null;

  const save = (next: CleanupRules) => {
    const was = rules;
    setRules(next);
    setMatches(null);
    setRefused(null);
    worktreeCleanup("setRules", next).then(
      (reply) => {
        setRules(reply.rules);
        setActivity(reply.activity);
      },
      (error: unknown) => {
        setRules(was);
        setRefused(String(error instanceof Error ? error.message : error));
      },
    );
  };

  const act = (op: "preview" | "run") => {
    setBusy(op);
    setRefused(null);
    worktreeCleanup(op).then(
      (reply) => {
        setActivity(reply.activity);
        setMatches(op === "preview" ? (reply.matches ?? []) : (reply.ran?.items ?? []));
      },
      (error: unknown) => setRefused(String(error instanceof Error ? error.message : error)),
    ).finally(() => setBusy(null));
  };

  const ready = rules !== null;
  const r = rules ?? { clearBuilds: { on: false, days: 3 }, tidyMerged: { on: false, days: 14, action: "archive" as const }, skipRepos: [] };
  const anyOn = r.clearBuilds.on || r.tidyMerged.on;
  const skipped = new Set(r.skipRepos);
  const clearName = landed ? l10n.prefs.cleanupClearFinished : l10n.prefs.cleanupClear;

  return (
    <SettingGroup title={l10n.prefs.cleanupRules} workspace>
      <SettingRow
        name={clearName}
        about={landed ? l10n.prefs.cleanupClearFinishedSubtitle : l10n.prefs.cleanupClearSubtitle}
        disabled={!ready}
        words="cleanup clear builds node_modules idle merged finished"
      >
        <div className={styles.controls}>
          <Select
            label={landed ? l10n.prefs.cleanupClearWhen : l10n.prefs.cleanupAfter}
            value={String(r.clearBuilds.days)}
            disabled={!ready || !r.clearBuilds.on}
            options={landed ? clearOptions(r.clearBuilds.days) : dayOptions(r.clearBuilds.days)}
            onChange={(days) => save({ ...r, clearBuilds: { ...r.clearBuilds, days: Number(days) } })}
          />
          <Switch
            on={r.clearBuilds.on}
            label={clearName}
            disabled={!ready}
            data-setting="cleanup_clear_builds"
            onChange={(on) => save({ ...r, clearBuilds: { ...r.clearBuilds, on } })}
          />
        </div>
      </SettingRow>
      <SettingRow name={l10n.prefs.cleanupTidy} about={l10n.prefs.cleanupTidySubtitle} disabled={!ready} words="cleanup tidy merged archive delete">
        <div className={styles.controls}>
          <Select
            label={l10n.prefs.cleanupAction}
            value={r.tidyMerged.action}
            disabled={!ready || !r.tidyMerged.on}
            options={[
              { value: "archive", label: l10n.prefs.cleanupArchive },
              { value: "delete", label: l10n.prefs.cleanupDelete },
            ]}
            onChange={(action) => save({ ...r, tidyMerged: { ...r.tidyMerged, action } })}
          />
          <Select
            label={l10n.prefs.cleanupAfter}
            value={String(r.tidyMerged.days)}
            disabled={!ready || !r.tidyMerged.on}
            options={dayOptions(r.tidyMerged.days)}
            onChange={(days) => save({ ...r, tidyMerged: { ...r.tidyMerged, days: Number(days) } })}
          />
          <Switch
            on={r.tidyMerged.on}
            label={l10n.prefs.cleanupTidy}
            disabled={!ready}
            data-setting="cleanup_tidy_merged"
            onChange={(on) => save({ ...r, tidyMerged: { ...r.tidyMerged, on } })}
          />
        </div>
      </SettingRow>
      {folders.length > 1 && (
        <SettingBlock name={l10n.prefs.cleanupSkip} about={l10n.prefs.cleanupSkipSubtitle} words="cleanup skip repos">
          <div className={styles.repos}>
            {folders.map((folder) => (
              <label key={folder} className={styles.repo} title={folder}>
                <input
                  type="checkbox"
                  checked={skipped.has(folder)}
                  disabled={!ready}
                  data-action="cleanup-skip-repo"
                  onChange={(e) => save({ ...r, skipRepos: e.target.checked ? [...r.skipRepos, folder] : r.skipRepos.filter((s) => s !== folder) })}
                />
                {leaf(folder)}
              </label>
            ))}
          </div>
        </SettingBlock>
      )}
      <SettingBlock about={l10n.prefs.cleanupRunsHourly}>
        <div className={styles.controls}>
          <Button disabled={!ready || !anyOn || busy !== null} data-action="cleanup-preview" onClick={() => act("preview")}>
            {l10n.prefs.cleanupPreview}
          </Button>
          <Button disabled={!ready || !anyOn || busy !== null} data-action="cleanup-run" onClick={() => act("run")}>
            {busy === "run" ? l10n.prefs.cleanupRunning : l10n.prefs.cleanupRunNow}
          </Button>
        </div>
        {matches && (matches.length === 0 ? <Note>{l10n.prefs.cleanupNothing}</Note> : <Items items={matches} />)}
        {refused && <Refusal>{refused}</Refusal>}
      </SettingBlock>
      <SettingBlock name={l10n.prefs.cleanupActivity} words="cleanup activity history">
        {activity.length === 0 ? (
          <Note>{l10n.prefs.cleanupNoActivity}</Note>
        ) : (
          <ul className={styles.list} data-list="cleanup-activity">
            {activity.map((run) => (
              <li key={run.at} title={run.items.map((i) => `${l10n.prefs.cleanupActions[i.action]} ${leaf(i.path)}${i.error ? ` (${i.error})` : ""}`).join("\n")}>
                {l10n.prefs.cleanupRun(agoOf(run.at), run.trigger, run.items.length, formatBytes(run.bytes))}
              </li>
            ))}
          </ul>
        )}
      </SettingBlock>
    </SettingGroup>
  );
}

/** What a preview would do, or a run did, one line a worktree. */
function Items(props: { items: CleanupItem[] }) {
  return (
    <>
      <div className={styles.head}>{l10n.prefs.cleanupWould(props.items.length)}</div>
      <ul className={styles.list} data-list="cleanup-matches">
        {props.items.map((item) => (
          <li key={`${item.action}:${item.path}`} title={item.path}>
            <span className={styles.action}>{l10n.prefs.cleanupActions[item.action]}</span> {item.branch ?? leaf(item.path)}
            {item.why && item.action === "clearBuilds" && <span className={styles.quiet}> · {l10n.prefs.cleanupWhy[item.why]}</span>}
            {item.threadTitle && <span className={styles.quiet}> · {item.threadTitle}</span>}
            {item.bytes !== undefined && <span className={styles.quiet}> · {formatBytes(item.bytes)}</span>}
            {item.changedAt !== undefined && <span className={styles.quiet}> · {l10n.wtChangedAgo(agoOf(item.changedAt))}</span>}
            {item.error && <span className={styles.error}> · {item.error}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}
