import { ShieldCheck, ShieldOff, X } from "lucide-react";
import { useEffect, useState } from "react";

import { displayPathForRow } from "../../lib/displayPath.ts";
import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { ask, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Select } from "../../ui/Select.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useWorkspaceSettings } from "../_lib/useWorkspaceSettings.ts";
import styles from "./PermissionsSection.module.scss";
import { SettingBlock, SettingGroup, SettingRow } from "./SettingRow.tsx";

type Policy = "pause" | "allow";

/** What runs unasked: the director's tools while the app is away, the tools allowed for good, and every folder trust answer. */
export function PermissionsSection() {
  const settings = useWorkspaceSettings();
  const [confirming, setConfirming] = useState(false);
  const policy: Policy = settings.text("unattended_tool_policy") === "allow" ? "allow" : "pause";
  return (
    <>
      {!settings.ready && <Note>{settings.open ? l10n.settingsWorkspaceLoading : l10n.settingsWorkspaceNoWorkspace}</Note>}
      <SettingGroup title={l10n.prefs.whileAway} workspace>
        <SettingRow name={l10n.prefs.unapprovedTools} about={l10n.prefs.unapprovedToolsSubtitle} disabled={!settings.ready} words="approve unattended away" {...settings.defaultOf("unattended_tool_policy")}>
          <Select
            label={l10n.prefs.unapprovedTools}
            value={policy}
            disabled={!settings.ready}
            options={[
              { value: "pause", label: l10n.prefs.unattendedPause },
              { value: "allow", label: l10n.prefs.unattendedApprove },
            ]}
            // Turning unsupervised approval on asks first; turning it off does not.
            onChange={(next) => (next === "allow" ? setConfirming(true) : settings.save("unattended_tool_policy", next))}
          />
        </SettingRow>
      </SettingGroup>
      {confirming && (
        <Confirm
          title={l10n.prefs.unattendedConfirmTitle}
          body={l10n.prefs.unattendedAllowDescription}
          action={l10n.prefs.unattendedApprove}
          cancel={l10n.prefs.unattendedKeepPausing}
          danger
          onConfirm={async () => settings.save("unattended_tool_policy", "allow")}
          onClose={() => setConfirming(false)}
        />
      )}

      <SettingGroup title={l10n.prefs.preapprovedTools} workspace>
        <SettingBlock name={l10n.prefs.preapprovedToolsTitle} about={l10n.prefs.preapprovedToolsSubtitle}>
          {settings.dir ? <ToolApprovalsList workspaceDir={settings.dir} /> : <Note>{l10n.prefs.preapprovedToolsNoWorkspace}</Note>}
        </SettingBlock>
      </SettingGroup>

      <SettingGroup title={l10n.prefs.trustedFolders}>
        <SettingBlock name={l10n.prefs.trustedFoldersTitle} about={l10n.prefs.trustedFoldersSubtitle} words="trust hooks">
          <TrustedFoldersList />
        </SettingBlock>
      </SettingGroup>
      {settings.refused && <Refusal>{settings.refused}</Refusal>}
    </>
  );
}

/** The tools allowed for good in this workspace, each one taken back with its ×. */
function ToolApprovalsList(props: { workspaceDir: string }) {
  const { workspaceDir } = props;
  const [tools, setTools] = useState<string[] | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    ask({ type: "toolApprovals", workspaceDir }, "toolApprovals")
      .then((reply) => current && setTools(reply.tools))
      .catch((e: Error) => current && setRefused(e.message));
    return () => {
      current = false;
    };
  }, [workspaceDir]);
  const revoke = (tool: string) => {
    setRefused(null);
    ask({ type: "revokeToolApproval", workspaceDir, tool }, "toolApprovals")
      .then((reply) => setTools(reply.tools))
      .catch((e: Error) => setRefused(e.message));
  };
  if (refused) return <Refusal>{refused}</Refusal>;
  if (tools === null) return null;
  if (tools.length === 0) return <Note>{l10n.prefs.toolApprovalsEmpty}</Note>;
  return (
    <div className={styles.list}>
      {tools.map((tool) => (
        <div key={tool} className={styles.item} data-tool={tool}>
          <span className={styles.name}>{tool}</span>
          <IconButton aria-label={l10n.prefs.toolApprovalsRevoke(tool)} title={l10n.prefs.toolApprovalsRevoke(tool)} onClick={() => revoke(tool)}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
    </div>
  );
}

interface TrustEntry {
  path: string;
  trusted: boolean;
  source: string;
}

/** Every folder trust answer, in every workspace, each one changeable or forgotten so it is asked again. */
function TrustedFoldersList() {
  const home = useStore((s) => s.machine?.home);
  // An answer given in this window's trust question moves the list.
  const answers = useStore((s) => s.trustAnswers);
  const [entries, setEntries] = useState<TrustEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    const read = () =>
      ask({ type: "folderTrust" }, "folderTrust")
        .then((reply) => current && setEntries(reply.entries as unknown as TrustEntry[]))
        .catch((e: Error) => current && setError(e.message));
    void read();
    // The app or another window may answer meanwhile.
    window.addEventListener("focus", read);
    return () => {
      current = false;
      window.removeEventListener("focus", read);
    };
  }, [answers]);
  const change = (body: { type: "setFolderTrust"; path: string; trusted: boolean } | { type: "forgetFolderTrust"; path: string }) => {
    ask(body, "folderTrust")
      .then((reply) => {
        setEntries(reply.entries as unknown as TrustEntry[]);
        const failed = reply.failures.join(" ");
        setError(!failed ? null : body.type === "setFolderTrust" ? l10n.prefs.trustSavedButCliFailed(failed) : l10n.prefs.trustForgottenButCliFailed(failed));
      })
      .catch((e: Error) => setError(e.message));
  };
  if (entries === null) return error ? <Refusal>{error}</Refusal> : null;
  if (entries.length === 0) return <Note>{l10n.prefs.trustNoAnswers}</Note>;
  // Home-relative, never the account name.
  const where = (path: string) => [displayPathForRow(path, home), leaf(path)].filter(Boolean).join("/");
  const status = (entry: TrustEntry) => {
    const fromClaude = entry.source === "claude";
    if (entry.trusted) return fromClaude ? l10n.prefs.trustTrustedFromClaude(where(entry.path)) : l10n.prefs.trustTrusted(where(entry.path));
    return fromClaude ? l10n.prefs.trustNotTrustedFromClaude(where(entry.path)) : l10n.prefs.trustNotTrusted(where(entry.path));
  };
  return (
    <div className={styles.list}>
      {entries.map((entry) => (
        <div key={entry.path} className={styles.item} data-folder={leaf(entry.path)} data-trusted={entry.trusted}>
          {entry.trusted ? <ShieldCheck size={14} className={styles.glyph} /> : <ShieldOff size={14} className={styles.glyph} />}
          <div className={styles.words}>
            <div className={styles.name}>{leaf(entry.path)}</div>
            <div className={styles.status}>{status(entry)}</div>
          </div>
          <Button variant="quiet" data-action="toggle-trust" onClick={() => change({ type: "setFolderTrust", path: entry.path, trusted: !entry.trusted })}>
            {entry.trusted ? l10n.prefs.trustDontTrust : l10n.prefs.trustTrust}
          </Button>
          <IconButton aria-label={l10n.prefs.trustForget} title={l10n.prefs.trustForget} data-action="forget-trust" onClick={() => change({ type: "forgetFolderTrust", path: entry.path })}>
            <X size={14} />
          </IconButton>
        </div>
      ))}
      {error && <Refusal>{error}</Refusal>}
    </div>
  );
}
