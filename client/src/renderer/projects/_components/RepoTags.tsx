import { AtSign, CircleAlert, CircleCheck, Download, Folder, LoaderCircle, Upload, X } from "lucide-react";

import { homeRelative } from "../../lib/displayPath.ts";
import { leaf } from "../../lib/paths.ts";
import { remoteRepoNote } from "../../lib/environmentState.ts";
import type { RemoteRepoState } from "../../lib/remoteRoute.ts";
import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Note } from "../../ui/Text.tsx";
import styles from "./RepoTags.module.scss";

/** The computer the new thread is to run on, and what each repo comes to there (env1). */
export type RemoteRepos = {
  host: string;
  /** By lower-cased folder; null until read. */
  states: ReadonlyMap<string, RemoteRepoState> | null;
  checking: boolean;
  /** Pushes [folder]'s branch, so the host can clone what is here. */
  onPush: (folder: string) => void;
  /** The folder being pushed now. */
  pushing: string | null;
};

/** The mark a repo wears for what it comes to on the host. */
function StateMark(props: { repo: RemoteRepoState | undefined; checking: boolean }) {
  if (!props.repo) return props.checking ? <LoaderCircle size={13} className={styles.spin} /> : <Folder size={13} />;
  if (props.repo.state === "ready") return <CircleCheck size={13} className={styles.ready} />;
  if (props.repo.state === "clone") return <Download size={13} className={styles.clone} />;
  return <CircleAlert size={13} className={styles.blocked} />;
}

/**
 * The repos the new thread will be on, as chips under the idea box, and a
 * chip that adds one without typing an `@`. With [remote], each says what it
 * comes to on that computer, and one it cannot get offers a push.
 */
export function RepoTags(props: { tagged: string[]; folders: string[]; onChange: (tagged: string[]) => void; remote?: RemoteRepos }) {
  const { remote } = props;
  const open = props.folders.filter((f) => !props.tagged.includes(f));
  const stateOf = (folder: string) => remote?.states?.get(folder.toLowerCase());
  // With nothing to choose, say so rather than draw nothing.
  if (props.folders.length === 0 && props.tagged.length === 0) return <Note>{l10n.ideaNoRepos}</Note>;
  return (
    <>
      {props.tagged.map((folder) => {
        const repo = stateOf(folder);
        const note = remote && repo ? remoteRepoNote(repo, remote.host) : undefined;
        const blocked = repo?.state === "blocked";
        return (
          <span
            key={folder}
            className={cx(styles.tag, blocked && styles.tagBlocked)}
            title={note ? `${homeRelative(folder)}\n${note}` : homeRelative(folder)}
            data-tag={leaf(folder)}
            data-remote-state={repo?.state}
          >
            {remote ? <StateMark repo={repo} checking={remote.checking} /> : <Folder size={13} />}
            <span className={styles.name}>{leaf(folder)}</span>
            {remote && blocked && <span className={styles.why}>{note}</span>}
            {remote && repo?.state === "blocked" && repo.pushable && (
              <button className={styles.push} disabled={remote.pushing !== null} data-action="push-repo" onClick={() => remote.onPush(folder)}>
                <Upload size={12} />
                {remote.pushing === folder ? l10n.environments.pushing : l10n.environments.pushRepo(leaf(folder))}
              </button>
            )}
            <button className={styles.remove} title={l10n.ideaUntag(leaf(folder))} onClick={() => props.onChange(props.tagged.filter((f) => f !== folder))}>
              <X size={12} />
            </button>
          </span>
        );
      })}
      {open.length > 0 && (
        <Menu
          trigger={(expanded, toggle) => (
            <button className={styles.add} aria-expanded={expanded} data-action="tag-repo" onClick={toggle}>
              <AtSign size={13} />
              {props.tagged.length === 0 ? l10n.ideaChooseRepos : l10n.ideaAddRepo}
            </button>
          )}
        >
          {(close) =>
            open.map((folder) => {
              const repo = stateOf(folder);
              return (
                <MenuItem
                  key={folder}
                  icon={remote ? <StateMark repo={repo} checking={remote.checking} /> : <Folder size={14} />}
                  hint={remote && repo ? remoteRepoNote(repo, remote.host) : undefined}
                  onClick={() => (props.onChange([...props.tagged, folder]), close())}
                >
                  {leaf(folder)}
                </MenuItem>
              );
            })
          }
        </Menu>
      )}
      {remote?.checking && !remote.states && props.tagged.length > 0 && <Note>{l10n.environments.repoChecking(remote.host)}</Note>}
    </>
  );
}
