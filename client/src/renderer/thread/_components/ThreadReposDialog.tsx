// The thread folders dialog: the workspace's repos as tick boxes, the
// thread's own ticked, with any it has from outside the workspace after them. Save adds each newly ticked one in a worktree and
// takes each unticked one off, asking first when that leaves a worktree
// behind on disk.
import { useEffect, useState } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { remoteRepoNote } from "../../lib/environmentState.ts";
import { homeRelative } from "../../lib/displayPath.ts";
import { leaf } from "../../lib/paths.ts";
import type { RemoteRepoState } from "../../lib/remoteRoute.ts";
import { l10n } from "../../l10n.ts";
import { useRemoteRepoStates } from "../../projects/_components/useRemoteRepoStates.ts";
import { environmentOfThread, hostOnlyFolders, setThreadRepos, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./ThreadReposDialog.module.scss";

const t = l10n.threadRepos;

/** The record spells its folders in lower case; the workspace keeps the real spelling. */
const key = (folder: string) => folder.toLowerCase();

export function ThreadReposDialog(props: {
  thread: ThreadRecord;
  /** The workspace's linked repos, in its order. */
  folders: string[];
  onClose: () => void;
  /** Saves the ticked folders; the store's by default. */
  onSave?: (folders: string[]) => Promise<unknown>;
  /**
   * A remote thread's computer and what each folder comes to there (env1):
   * said beside it, and one it cannot get is not offered.
   */
  remote?: {
    host: string;
    states: ReadonlyMap<string, RemoteRepoState> | null;
    /** Checkouts only that computer has (hostdir1), offered in a section of their own by their path there. */
    hostOnly?: readonly string[];
  };
}) {
  const { thread, folders, onClose } = props;
  const hostOnly = props.remote?.hostOnly ?? [];
  const listed = [...folders, ...hostOnly];
  const unlisted = (thread.folders ?? []).filter((f) => !listed.some((w) => key(w) === key(f)));
  // On a thread here, one the workspace does not list is a folder chosen from anywhere (anyf1): a row too, so it can
  // come off. A remote thread's record holds its host's paths, read in a while, so its unlisted ones are not drawn.
  // The record lowercases its folders: each is drawn as spelt on disk, from its worktree or its checkout here.
  const checkouts = useStore((s) => s.checkouts);
  const spelt = (f: string) =>
    thread.worktrees?.find((w) => key(w.folder) === key(f))?.folder ?? checkouts.find((c) => !c.worktree && key(c.path) === key(f))?.path ?? f;
  const elsewhere = props.remote ? [] : unlisted.map(spelt);
  const all = [...listed, ...elsewhere];
  const [ticked, setTicked] = useState(() => new Set((thread.folders ?? []).map(key)));
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState(false);
  const { refused, busy, attempt } = useAttempt(onClose);

  const worktrees = new Set((thread.worktrees ?? []).map((w) => key(w.folder)));
  const words = query.trim().toLowerCase();
  const matches = (f: string) => !words || leaf(f).toLowerCase().includes(words);
  const shownHere = [...folders, ...elsewhere].filter(matches);
  const shownThere = hostOnly.filter(matches);
  const shown = [...shownHere, ...shownThere];
  const toggle = (folder: string) =>
    setTicked((was) => {
      const next = new Set(was);
      if (!next.delete(key(folder))) next.add(key(folder));
      return next;
    });
  const picked = all.filter((f) => ticked.has(key(f)));
  // A remote thread's repo the workspace does not list stays unless it was unticked here: it is not shown.
  const next = [...picked, ...(props.remote ? unlisted : [])];
  const orphaned = (thread.folders ?? []).filter((f) => worktrees.has(key(f)) && !next.some((n) => key(n) === key(f)));
  const store = () => (props.onSave ?? setThreadRepos)(next);
  const save = () => attempt(store);

  const row = (folder: string, theirs: boolean) => {
    const repo = theirs ? undefined : props.remote?.states?.get(key(folder));
    const note = repo && props.remote ? remoteRepoNote(repo, props.remote.host) : undefined;
    // One already on the thread can still be taken off.
    const barred = repo?.state === "blocked" && !ticked.has(key(folder));
    return (
      <div key={folder} className={cx(styles.row, barred && styles.barred)} data-repo={leaf(folder)} data-remote-state={theirs ? "host-only" : repo?.state}>
        <Checkbox checked={ticked.has(key(folder))} disabled={barred} title={barred ? note : undefined} data-action="thread-repo-toggle" onChange={() => toggle(folder)}>
          <span className={styles.name}>{leaf(folder)}</span>
        </Checkbox>
        <span className={cx(styles.facts, repo?.state === "blocked" && styles.blocked)} title={note ? `${homeRelative(folder)}\n${note}` : homeRelative(folder)}>
          {worktrees.has(key(folder)) ? t.hasWorktree : (note ?? homeRelative(folder))}
        </span>
      </div>
    );
  };

  if (confirming) {
    return (
      <Confirm
        title={t.dropTitle}
        body={t.dropBody(orphaned.length)}
        cancel={t.keepIt}
        action={t.drop(orphaned.length)}
        danger
        // Done closes the whole dialog; Keep it goes back to the ticks.
        onConfirm={() => store().then(onClose)}
        onClose={() => setConfirming(false)}
      />
    );
  }
  return (
    <Dialog title={t.title} onClose={onClose}>
      <DialogBody>{t.body(thread.title ?? l10n.untitled)}</DialogBody>
      {all.length === 0 ? (
        <Note>{t.noRepos}</Note>
      ) : (
        <>
          <Field
            autoFocus
            className={styles.search}
            placeholder={t.search}
            value={query}
            data-action="thread-repos-search"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !shown[0]) return;
              e.preventDefault();
              // Never ticks one the thread's computer cannot get.
              const top = shown[0];
              if (props.remote?.states?.get(key(top))?.state === "blocked" && !ticked.has(key(top))) return;
              toggle(top);
              setQuery("");
            }}
          />
          <div className={styles.list} data-panel="thread-repos">
            {shown.length === 0 && <Note>{t.noMatches(query.trim())}</Note>}
            {shownHere.map((folder) => row(folder, false))}
            {props.remote && shownThere.length > 0 && (
              <div className={styles.section} data-part="host-only" title={l10n.environments.hostOnlyAbout(props.remote.host)}>
                {l10n.environments.hostOnlyHeading(props.remote.host)}
              </div>
            )}
            {shownThere.map((folder) => row(folder, true))}
          </div>
        </>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={busy} data-action="thread-repos-save" onClick={() => (orphaned.length > 0 ? setConfirming(true) : save())}>
          {busy ? t.saving : l10n.save}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * The dialog for the open thread: a remote one's is told what each folder
 * comes to on its computer, read while the dialog is open.
 */
export function ThreadReposEditor(props: { thread: ThreadRecord; folders: string[]; onClose: () => void }) {
  // Primitives: the object `environmentOfThread` builds is new on every read.
  const environmentId = useStore((s) => environmentOfThread(s, props.thread.id)?.environmentId ?? null);
  const hostName = useStore((s) => environmentOfThread(s, props.thread.id)?.name ?? null);
  const { states } = useRemoteRepoStates(environmentId, props.folders);
  const [hostOnly, setHostOnly] = useState<string[]>([]);
  useEffect(() => {
    if (!environmentId) return;
    let current = true;
    // Unread (a host away or too old), only this space's repos are offered.
    hostOnlyFolders(environmentId).then(
      (found) => current && setHostOnly(found),
      () => current && setHostOnly([]),
    );
    return () => {
      current = false;
    };
  }, [environmentId]);
  return <ThreadReposDialog thread={props.thread} folders={props.folders} onClose={props.onClose} remote={hostName ? { host: hostName, states, hostOnly } : undefined} />;
}
