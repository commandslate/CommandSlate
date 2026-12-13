import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { CheckoutPicker } from "../../projects/_components/CheckoutPicker.tsx";
import { RepoTags } from "../../projects/_components/RepoTags.tsx";
import { useHubTuning } from "../../projects/_lib/hubTuning.ts";
import { ModelPicker } from "../../providers/ModelPicker.tsx";
import { startPluginThread, useStore, type CheckoutMode } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { MarkdownEditor } from "../../ui/MarkdownEditor.tsx";
import { Refusal, Spacer } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import { requestPlugin } from "../_lib/runtime.ts";
import styles from "./PluginThreadDialog.module.scss";

/** The repos each plugin's key went to last: a starting choice only. */
const REPOS_KEY = "cs.pluginThreadRepos";

function lastRepos(key: string | undefined, folders: string[]): string[] {
  if (!key) return [];
  try {
    return ((JSON.parse(localStorage.getItem(REPOS_KEY) ?? "{}") as Record<string, string[]>)[key] ?? []).filter((r) => folders.includes(r));
  } catch {
    return [];
  }
}

function rememberRepos(key: string | undefined, repos: string[]): void {
  if (!key) return;
  try {
    const all = JSON.parse(localStorage.getItem(REPOS_KEY) ?? "{}") as Record<string, string[]>;
    localStorage.setItem(REPOS_KEY, JSON.stringify({ ...all, [key]: repos }));
  } catch {
    // The next start simply has no starting choice.
  }
}

/**
 * A thread a plugin asked to start: which repos it works in, on which model,
 * and the brief the plugin wrote, which the operator may change first. The
 * app's own dialog, so every plugin's start looks and behaves alike.
 */
export function PluginThreadDialog(props: {
  heading: string;
  title: string;
  subtitle?: string;
  brief: string;
  rememberKey?: string;
  /** The repos to start with, by folder name or path; the ones not open here are dropped. */
  repos?: string[];
  /** Asked of the plugin as the dialog opens, [brief] standing in when it cannot answer. */
  briefFrom?: { plugin: string; name: string; args: unknown };
  briefPlaceholder?: string;
  onDone: (threadId: string | null) => void;
}) {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const folders = workspace?.folders ?? [];
  const providers = useStore((s) => s.providers);
  const [tuning, pickTuning] = useHubTuning(providers);
  const [repos, setRepos] = useState(() => {
    const named = (props.repos ?? []).map((r) => r.toLowerCase());
    const given = folders.filter((f) => named.includes(f.toLowerCase()) || named.includes((f.split(/[\\/]/).pop() ?? "").toLowerCase()));
    return given.length ? given : lastRepos(props.rememberKey, folders);
  });
  const [checkout, setCheckout] = useState<CheckoutMode>("worktree");
  const [brief, setBrief] = useState<string | null>(props.briefFrom ? null : props.brief);
  const { refused, busy, attempt } = useAttempt(() => undefined);

  useEffect(() => {
    const from = props.briefFrom;
    if (!from) return;
    let current = true;
    requestPlugin(from.plugin, from.name, from.args).then(
      (read) => current && setBrief(typeof read === "string" ? read : props.brief),
      () => current && setBrief(props.brief),
    );
    return () => {
      current = false;
    };
    // The dialog is opened for one start.
  }, []);

  const start = () =>
    attempt(async () => {
      rememberRepos(props.rememberKey, repos);
      const threadId = await startPluginThread({ title: props.title, brief: (brief ?? "").trim(), repos, checkout, tuning });
      props.onDone(threadId ?? null);
    });

  return (
    <Dialog title={props.heading} onClose={() => props.onDone(null)}>
      {props.subtitle && <div className={styles.subtitle}>{props.subtitle}</div>}
      <Eyebrow>{l10n.plugins.installed.workIn}</Eyebrow>
      <div className={styles.where}>
        <RepoTags tagged={repos} folders={folders} onChange={setRepos} />
        {repos.length > 0 && <CheckoutPicker mode={checkout} onChange={setCheckout} />}
      </div>
      <Eyebrow>{l10n.plugins.installed.brief}</Eyebrow>
      <MarkdownEditor rows={10} value={brief ?? ""} placeholder={props.briefPlaceholder} disabled={brief === null} data-action="issue-brief" onChange={setBrief} />
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <ModelPicker access tuning={tuning} onPick={pickTuning} />
        <Spacer />
        <Button onClick={() => props.onDone(null)}>{l10n.cancel}</Button>
        <Button variant="primary" data-action="start-thread" disabled={busy || !(brief ?? "").trim()} onClick={start}>
          {l10n.plugins.installed.startThread}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
