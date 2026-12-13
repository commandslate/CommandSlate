import { FolderInput } from "lucide-react";
import { useState } from "react";

import { riskyFolderWarning } from "../../lib/riskyFolder.ts";
import { useSetting, useWorktreesLayout, WORKTREES_LAYOUTS, type WorktreesLayout } from "../../lib/settings.ts";
import { l10n } from "../../l10n.ts";
import { ask, pickFolders, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { Switch } from "../../ui/Switch.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useDefaultOf, useSave } from "../_lib/useSave.ts";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import styles from "./GitSection.module.scss";
import { SettingAdvanced, SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";
import { WorktreeCleanup } from "./WorktreeCleanup.tsx";
import { WriterPicker } from "./WriterPicker.tsx";

type Scope = "off" | "warn" | "block";

/** Who writes commits and pull requests (the app's), diffs and merge requests (this space's), where worktrees go (the app's), what happens to them (this space's), and syncing remotes. */
export function GitSection() {
  const workspace = useWorkspaceSettings();
  const autoSync = useSetting("autoSyncRemotes");
  const worktreesLayout = useWorktreesLayout();
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const syncReset = defaultOf("autoSyncRemotes");
  const backgroundFetch = useSetting("backgroundFetch");
  const fetchReset = defaultOf("backgroundFetch");
  const [moveSummary, setMoveSummary] = useState<string | null>(null);
  const ready = workspace.ready;
  const scope = workspace.text("worker_scope_enforcement");
  return (
    <>
      <Writers />

      {!ready && <Note>{workspace.open ? l10n.settingsWorkspaceLoading : l10n.settingsWorkspaceNoWorkspace}</Note>}
      <SettingGroup title={l10n.prefs.diffs} workspace>
        <SettingRow name={l10n.prefs.diffBase} about={l10n.prefs.diffBaseSubtitle} disabled={!ready} words="diff base" {...workspace.defaultOf("diff_base")}>
          <Select
            label={l10n.prefs.diffBase}
            value={workspace.text("diff_base") === "local" ? "local" : "remote"}
            disabled={!ready}
            options={[
              { value: "remote", label: l10n.prefs.diffBaseRemote },
              { value: "local", label: l10n.prefs.diffBaseLocal },
            ]}
            onChange={(next) => workspace.save("diff_base", next)}
          />
        </SettingRow>
        {/* Stated positively: on means a merge request is opened. */}
        <SettingRow name={l10n.prefs.autoMergeRequest} about={l10n.prefs.autoMergeRequestSubtitle} disabled={!ready} words={`${l10n.prefs.mergeRequests} pull request`} {...workspace.defaultOf("auto_merge_request")}>
          <Switch
            on={workspace.flag("auto_merge_request", true)}
            label={l10n.prefs.autoMergeRequest}
            disabled={!ready}
            data-setting="auto_merge_request"
            onChange={(on) => workspace.save("auto_merge_request", on)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.worktrees}>
        {/* A new folder makes the last move's summary stale, so changing it clears that. */}
        <WorktreeFolder onChanged={() => setMoveSummary(null)} />
        <MoveWorktrees workspaceDir={workspace.dir} summary={moveSummary} setSummary={setMoveSummary} />
        <SettingRow name={l10n.prefs.worktreesLayout} about={l10n.prefs.worktreesLayoutSubtitle} words="worktrees list layout compact table dots tiles density" {...defaultOf("worktreesLayout")}>
          <Select<WorktreesLayout>
            label={l10n.prefs.worktreesLayout}
            value={worktreesLayout}
            options={WORKTREES_LAYOUTS.map((value) => ({ value, label: l10n.prefs.worktreesLayouts[value] }))}
            onChange={(picked) => save("worktreesLayout", picked)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.worktreesInSpace} workspace>
        {/* Warn briefs and reports escapes; Block also refuses where the harness can (Claude). */}
        <SettingRow name={l10n.prefs.workerFence} about={l10n.prefs.workerFenceSubtitle} disabled={!ready} words="fence scope" {...workspace.defaultOf("worker_scope_enforcement")}>
          <Select
            label={l10n.prefs.workerFence}
            value={scope === "off" || scope === "block" ? scope : "warn"}
            disabled={!ready}
            options={(["off", "warn", "block"] as Scope[]).map((v) => ({ value: v, label: l10n.prefs.scopeEnforcement[v] }))}
            onChange={(next) => workspace.save("worker_scope_enforcement", next)}
          />
        </SettingRow>
      </SettingGroup>
      {ready && <WorktreeCleanup />}
      {(refused || workspace.refused) && <Refusal>{refused ?? workspace.refused}</Refusal>}

      <SettingAdvanced changed={syncReset.changed || fetchReset.changed}>
        <SettingGroup>
          {/* The engine's own clock (background_fetch.rs): fetch and fast-forward only, never a busy checkout. */}
          <SettingRow name={l10n.prefs.backgroundFetch} about={l10n.prefs.backgroundFetchSubtitle} words="background fetch remotes landed merged" {...fetchReset}>
            <Switch on={backgroundFetch} label={l10n.prefs.backgroundFetch} data-setting="backgroundFetch" onChange={(on) => save("backgroundFetch", on)} />
          </SettingRow>
          <SettingRow name={l10n.prefs.autoSyncRemotes} about={l10n.prefs.autoSyncRemotesSubtitle} words="sync remotes fetch pull" {...syncReset}>
            <Switch on={autoSync} label={l10n.prefs.autoSyncRemotes} data-setting="autoSyncRemotes" onChange={(on) => save("autoSyncRemotes", on)} />
          </SettingRow>
        </SettingGroup>
      </SettingAdvanced>
    </>
  );
}

/** Which model writes pull request text, the whole app's. Commit messages are always the thread's own model's. */
function Writers() {
  const served = useStore((s) => s.status?.capabilities?.includes("gtw1") ?? false);
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  return (
    <SettingGroup title={l10n.prefs.writers}>
      {!served && <Note>{l10n.prefs.writerNotServed}</Note>}
      <SettingBlock name={l10n.prefs.prWriter} about={l10n.prefs.prWriterSubtitle} words="pull request merge request title description model haiku sonnet writer fast" {...defaultOf("pullRequestModel")}>
        <WriterPicker settingKey="pullRequestModel" autoHint={l10n.prefs.writerAutoPrHint} disabled={!served} onSave={(value) => save("pullRequestModel", value)} />
      </SettingBlock>
      {refused && <Refusal>{refused}</Refusal>}
    </SettingGroup>
  );
}

const slashed = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "");

/** Where new thread checkouts go: the home default, the drive root on Windows, or a folder picked. */
function WorktreeFolder(props: { onChanged: () => void }) {
  const machine = useStore((s) => s.machine);
  const stored = useSetting("worktreesRoot");
  const { refused, save } = useSave();
  const defaultOf = useDefaultOf(save);
  const windows = machine?.platform === "win32";
  const home = `${slashed(machine?.home ?? "~")}/.cs/wt`;
  // The home's drive, else C.
  const drive = windows ? `${(/^([A-Za-z]):/.exec(machine?.home ?? "")?.[1] ?? "C").toUpperCase()}:/wt` : null;
  const native = (path: string) => (windows ? path.replace(/\//g, "\\") : path);
  const root = stored.trim() || home;
  const value = !stored.trim() ? "home" : drive && slashed(stored).toLowerCase() === drive.toLowerCase() ? "drive" : "custom";
  const shown = native(root);
  const risky = riskyFolderWarning(root, machine?.platform, machine?.home);
  const choose = async (choice: string) => {
    if (choice === "home") save("worktreesRoot", null);
    else if (choice === "drive" && drive) save("worktreesRoot", drive);
    else {
      const [picked] = await pickFolders({ message: l10n.prefs.worktreeFolder, prompt: l10n.prefs.worktreePickerConfirm, startIn: root });
      if (!picked?.trim()) return;
      save("worktreesRoot", picked);
    }
    props.onChanged();
  };
  return (
    <SettingRow
      name={l10n.prefs.worktreeFolder}
      about={windows ? l10n.prefs.worktreeFolderSubtitleWindows(shown, shown.length) : l10n.prefs.worktreeFolderSubtitle(shown)}
      words="worktrees root checkout folder"
      {...defaultOf("worktreesRoot")}
    >
      <Select
        label={l10n.prefs.worktreeFolder}
        value={value}
        options={[
          { value: "home", label: l10n.prefs.worktreeHome, hint: native(home) },
          ...(drive ? [{ value: "drive", label: l10n.prefs.worktreeDriveRoot, hint: native(drive) }] : []),
          { value: "custom", label: value === "custom" ? l10n.prefs.worktreeCustom : l10n.prefs.worktreeChoose, hint: value === "custom" ? shown : undefined },
        ]}
        onChange={(next) => void choose(next)}
      />
      {risky && <Note>{risky}</Note>}
      {refused && <Refusal>{refused}</Refusal>}
    </SettingRow>
  );
}

interface MoveLine {
  threadTitle: string;
  skipped?: "agent" | "terminal" | "session" | "noName";
  label?: string;
  status?: "moved" | "copied" | "copiedOldKept" | "failed";
  reason?: "missing" | "occupied" | "mkdir" | "git" | "copy" | "oldKept";
  detail?: string;
  recordError?: string;
}

/** A line's own reason, in words. */
function failure(line: MoveLine): string {
  const detail = line.detail ?? "";
  switch (line.reason) {
    case "missing":
      return l10n.prefs.wtMigrationMissing;
    case "occupied":
      return l10n.prefs.wtMigrationOccupied;
    case "mkdir":
      return l10n.prefs.wtMigrationCouldNotCreate(detail);
    case "copy":
      return l10n.prefs.wtMigrationCopyFailed(detail);
    case "oldKept":
      return l10n.prefs.wtMigrationOldKept(detail);
    case "git":
      return detail || l10n.prefs.wtMigrationGitGaveNoReason;
    default:
      return l10n.prefs.worktreeNotMoved;
  }
}

/** How many moved, then a line for each one that did not or moved with a caveat. */
function describe(lines: MoveLine[]): string {
  if (lines.length === 0) return l10n.prefs.worktreeMoveNothing;
  const moved = (l: MoveLine) => !l.skipped && l.status !== undefined && l.status !== "failed";
  const out = [l10n.prefs.worktreeMoved(lines.filter(moved).length)];
  for (const l of lines) {
    if (moved(l)) {
      if (l.status === "copiedOldKept") out.push(l10n.prefs.worktreeMovedBut(l.threadTitle, failure(l)));
      if (l.recordError) out.push(l10n.prefs.worktreeMovedBut(l.threadTitle, l10n.prefs.worktreeMoveRecordFailed(l.recordError)));
      continue;
    }
    const why =
      l.skipped === "agent"
        ? l10n.prefs.worktreeMoveAgent
        : l.skipped === "terminal"
          ? l10n.prefs.worktreeMoveTerminal(l.label ?? "")
          : l.skipped === "session"
            ? l10n.prefs.worktreeMoveRunning(l.label ?? "")
            : l.skipped === "noName"
              ? l10n.prefs.worktreeMoveNoFreeFolderName
              : failure(l);
    out.push(l10n.prefs.worktreeSkipped(l.threadTitle, why));
  }
  return out.join("\n");
}

/** Moves this workspace's thread checkouts into the folder above, skipping any a chat or session runs in. */
function MoveWorktrees(props: { workspaceDir: string | null; summary: string | null; setSummary: (summary: string | null) => void }) {
  const served = useStore((s) => s.status?.capabilities?.includes("wtm2") ?? false);
  const [moving, setMoving] = useState(false);
  const { workspaceDir, summary, setSummary } = props;
  const run = async () => {
    if (!workspaceDir) return;
    setMoving(true);
    setSummary(null);
    try {
      const reply = await ask({ type: "moveWorktrees", workspaceDir }, "worktreesMoved");
      setSummary(describe(reply.lines as unknown as MoveLine[]));
    } catch (e) {
      setSummary(l10n.prefs.worktreeMoveFailed((e as Error).message));
    } finally {
      setMoving(false);
    }
  };
  return (
    <SettingRow name={l10n.prefs.moveWorktrees} about={summary ?? (moving ? l10n.prefs.moveWorktreesMoving : l10n.prefs.moveWorktreesSubtitle)}>
      <Button
        variant="subtle"
        className={styles.move}
        aria-label={l10n.prefs.moveWorktrees}
        data-action="move-worktrees"
        disabled={!served || !workspaceDir || moving}
        onClick={() => void run()}
      >
        <FolderInput size={14} />
      </Button>
    </SettingRow>
  );
}
