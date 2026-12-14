// Space settings, laid out as the Settings page is (SettingGroup and
// SettingRow, words left and control right, on one left edge): the name a
// space is shown by and the agent, model and reasoning level new work here
// starts on, both written on Save; its icon, which changes as soon as one is
// picked, found or removed; its root and repos, summed up here and managed in
// the repo picker, the one place for them, the root renamed on disk from
// here (wsren1); and, for the space in front, the
// accounts its agents run on. The groups scroll between the title and the foot.
import { FolderCog, FolderInput, ImageUp, Pencil, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";

import { useAccounts } from "../accounts/accounts.ts";
import { AccountsPanel } from "../accounts/_components/AccountsPanel.tsx";
import { l10n } from "../l10n.ts";
import { leaf, within } from "../lib/paths.ts";
import type { Tuning } from "../providers/providers.ts";
import { SettingBlock, SettingGroup, SettingRow } from "../settings/_components/SettingRow.tsx";
import { NO_SPACE_DEFAULTS } from "../settings/_lib/model.ts";
import { loadSpaceDefaults, saveWorkspace, setSpaceDefaults, showSettings, useStore, type Workspace } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogActions } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";
import { DefaultAgent } from "./_components/DefaultAgent.tsx";
import { Spinner } from "./_components/Spinner.tsx";
import { WorkspaceTile } from "./_components/WorkspaceTile.tsx";
import { useIconsKept, useWorkspaceIcon } from "./_lib/icon.ts";
import { changeRootChoice, chooseReposChoice } from "./_lib/repoChoices.ts";
import { RemoveWorkspaceDialog } from "./RemoveWorkspaceDialog.tsx";
import { RenameFolderDialog } from "./RenameFolderDialog.tsx";
import { RepoChoiceDialog, type RepoChoice } from "./RepoChoiceDialog.tsx";
import styles from "./WorkspaceSettingsDialog.module.scss";

export function WorkspaceSettingsDialog(props: { workspace: Workspace; onClose: () => void }) {
  const { workspace } = props;
  const named = workspace.label === workspace.name ? "" : workspace.label;
  const [name, setName] = useState(named);
  const [removing, setRemoving] = useState(false);
  // The repo picker, opened over these settings; closing it comes back here.
  const [choice, setChoice] = useState<RepoChoice | null>(null);
  // The folder being renamed on disk, opened over these settings as the picker is.
  const [renaming, setRenaming] = useState<string | null>(null);
  const renameServed = useStore((s) => s.status?.capabilities?.includes("wsren1") ?? false);
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const home = useStore((s) => s.machine?.home ?? "");
  const iconsKept = useIconsKept();
  const icon = useWorkspaceIcon(workspace.workspaceDir);
  const root = workspace.root;
  const dir = workspace.workspaceDir;
  const providers = useStore((s) => s.providers);
  const stored = useStore((s) => s.spaceDefaults[dir]);
  const settingsServed = useStore((s) => s.status?.capabilities?.includes("wset1") ?? false);
  useEffect(() => {
    if (stored === undefined) void loadSpaceDefaults(dir);
  }, [dir, stored]);
  // The default agent as picked here, undefined until changed; written with the name on Save.
  const [agentPick, setAgentPick] = useState<Tuning | null | undefined>(undefined);
  const storedPick: Tuning | null = stored?.agent ? { provider: stored.agent, model: stored.model ?? undefined, effort: stored.effort ?? undefined } : null;
  const agent = agentPick === undefined ? storedPick : agentPick;
  // Accounts are switched for the space in front, so only that one's show here.
  const inFront = useStore((s) => s.workspaceDir === dir);
  const accounts = useAccounts(inFront);
  const save = () =>
    attempt(async () => {
      await saveWorkspace(dir, { displayName: name.trim() === named ? undefined : name.trim() });
      if (agentPick !== undefined) {
        await setSpaceDefaults(dir, agentPick ? { agent: agentPick.provider, model: agentPick.model ?? null, effort: agentPick.effort ?? null } : NO_SPACE_DEFAULTS);
      }
    });

  if (choice) return <RepoChoiceDialog choice={choice} onClose={() => setChoice(null)} />;
  // Renamed, the settings close: the space they were opened on has a new root.
  if (renaming) return <RenameFolderDialog workspace={workspace} path={renaming} onClose={() => setRenaming(null)} onDone={props.onClose} />;
  if (removing) return <RemoveWorkspaceDialog workspace={workspace} onClose={props.onClose} />;
  const repos = workspace.folders.map((f) => leaf(f));
  return (
    <Dialog
      wide
      title={l10n.workspaceSettings}
      onClose={props.onClose}
      actions={
        <IconButton title={l10n.cancel} onClick={props.onClose}>
          <X size={15} />
        </IconButton>
      }
    >
      <div className={styles.body}>
        {/* Who the space is: its name, then its icon and the ways to change it, under the name field. */}
        <SettingGroup flat title={l10n.wsIdentity}>
          <SettingRow name={l10n.wsDisplayName} about={l10n.wsDisplayNameHint}>
            <div className={styles.control}>
              <Field data-field="workspace-name" placeholder={l10n.wsDisplayNamePlaceholder(workspace.name)} value={name} onChange={(e) => setName(e.target.value)} />
            </div>
          </SettingRow>
          {iconsKept && (
            <SettingRow name={l10n.wsIcon} about={l10n.wsIconAbout}>
              <div className={styles.control}>
                <span className={styles.tile} title={l10n.wsIconHint}>
                  <WorkspaceTile workspace={workspace} size={26} />
                </span>
                <Button variant="subtle" data-action="workspace-icon-choose" disabled={icon.busy !== null} onClick={icon.choose}>
                  <ImageUp size={14} />
                  {l10n.wsIconChoose}
                </Button>
                <Button variant="subtle" data-action="workspace-icon-find" disabled={icon.busy !== null} onClick={icon.find}>
                  {icon.busy === "finding" ? <Spinner size={14} /> : <Sparkles size={14} />}
                  {icon.busy === "finding" ? l10n.wsIconFinding : l10n.wsIconFind}
                </Button>
                {workspace.icon && (
                  <IconButton title={l10n.wsIconRemove} aria-label={l10n.wsIconRemove} data-action="workspace-icon-remove" disabled={icon.busy !== null} onClick={icon.remove}>
                    <Trash2 size={14} />
                  </IconButton>
                )}
              </div>
            </SettingRow>
          )}
        </SettingGroup>

        {/* The space's root and repos, managed in one place, the repo picker; here they are summed up. */}
        <SettingGroup flat title={l10n.wsFoldersHeading(repos.length)}>
          <SettingRow
            name={l10n.wsRoot}
            about={
              root ? (
                <span className={styles.path} title={root}>
                  {within(root, home) === root ? root : `~/${within(root, home)}`}
                </span>
              ) : (
                l10n.wsRootAbout
              )
            }
          >
            {root && renameServed && !workspace.mirroredFrom && !workspace.threadsHome && (
              <Button variant="subtle" data-action="rename-root" onClick={() => setRenaming(root)}>
                <Pencil size={14} />
                {l10n.wsRenameFolder}
              </Button>
            )}
            <Button variant="subtle" data-action="change-root" onClick={() => void changeRootChoice(workspace).then((c) => c && setChoice(c))}>
              <FolderInput size={14} />
              {l10n.spaceMenu.changeRoot}
            </Button>
          </SettingRow>
          <SettingRow
            name={l10n.wsRepos}
            about={
              repos.length > 0 ? (
                <span className={styles.chips} aria-label={l10n.wsFolderCount(repos.length)}>
                  {repos.map((repo, i) => (
                    <span key={`${repo}-${i}`} className={styles.chip}>
                      {repo}
                    </span>
                  ))}
                </span>
              ) : (
                l10n.wsNoFoldersYet
              )
            }
          >
            <Button variant="subtle" data-action="choose-repos" onClick={() => void chooseReposChoice(workspace).then(setChoice)}>
              <FolderCog size={14} />
              {l10n.spaceMenu.chooseRepos}
            </Button>
          </SettingRow>
        </SettingGroup>

        {/* What new work here starts on, picked as the composer picks it. */}
        {settingsServed && providers.length > 0 && (
          <SettingGroup flat title={l10n.wsAgents}>
            <div data-part="space-default-agent-card">
              <DefaultAgent pick={agent} providers={providers} onChange={setAgentPick} />
            </div>
          </SettingGroup>
        )}

        {/* The accounts its agents run on: the bottom bar's switcher, laid open across the dialog. */}
        {accounts.available && (
          <SettingGroup flat title={l10n.wsAccounts}>
            {inFront ? (
              <div data-part="space-accounts-card">
                <AccountsPanel
                  roomy
                  accounts={accounts}
                  onManage={() => {
                    props.onClose();
                    showSettings(true, "connections#integrations");
                  }}
                />
              </div>
            ) : (
              <SettingBlock about={l10n.wsAccountsOtherSpace} />
            )}
          </SettingGroup>
        )}
      </div>

      {refused && <Refusal>{refused}</Refusal>}
      <div className={styles.foot}>
        <span className={styles.leading}>
          <Button variant="quiet" className={styles.remove} data-action="remove-workspace" onClick={() => setRemoving(true)}>
            <Trash2 size={14} />
            {l10n.removeWorkspaceOpen}
          </Button>
        </span>
        <DialogActions>
          <Button onClick={props.onClose}>{l10n.cancel}</Button>
          <Button variant="primary" data-action="save-workspace" disabled={busy} onClick={save}>
            {l10n.save}
          </Button>
        </DialogActions>
      </div>
    </Dialog>
  );
}
