// The thread's repos under the composer: one chip
// with the count and how far behind the base it is (the lines changed are
// on the sidebar's thread row), opening the repos. Each says its branch and state, opens its diff, and
// merges its base when the base has moved on: at once while the agent is
// idle, else once its reply ends. With no repos yet it is Add folder, which
// opens the folder dialog for a folder from anywhere on this computer.
import { ChevronDown, ChevronUp, FileDiff, Folder, FolderOpen, FolderPlus, FolderX, GitMerge } from "lucide-react";
import { useState } from "react";

import type { Checkout } from "../../../engine/wire.ts";
import { leaf, repoName } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { DiffCount } from "../../sidebar/_components/DiffCount.tsx";
import { DiffDialog } from "../../source-control/_components/DiffDialog.tsx";
import { mergeBaseAfterReply, mergeQueued, refreshCheckouts, useStore } from "../../store.ts";
import { cx } from "../../ui/cx.ts";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./RepoStrip.module.scss";

const t = l10n.repoStrip;

const canMerge = (c: Checkout) => !c.error && (c.behindBase ?? 0) > 0 && !!c.base && !!c.branch && c.branch !== c.base;

export function RepoStrip(props: {
  threadId: string;
  checkouts: Checkout[];
  /** Opens the thread folders dialog; no menu item without it. */
  onEditRepos?: () => void;
  /**
   * Opens the folder dialog for a folder from anywhere on this computer
   * (anyf1). With it, a thread with no repos shows Add folder, which opens
   * the dialog straight away, and the menu offers Choose a folder.
   */
  onChooseFolder?: () => void;
  /** Whether the thread's record has no folders, which picks Add folder; the loaded checkouts decide when absent. */
  noRepos?: boolean;
}) {
  const busy = useStore((s) => s.chat?.threadId === props.threadId && s.chat.working);
  const queued = useStore(() => mergeQueued(props.threadId));
  const [showing, setShowing] = useState<string | null>(null);
  const { checkouts } = props;

  const behind = checkouts.reduce((most, c) => (!c.error && (c.behindBase ?? 0) > most ? c.behindBase! : most), 0);
  const behindRepos = checkouts.filter(canMerge);
  const bases = new Set(behindRepos.map((c) => c.base));
  const shown = checkouts.find((c) => c.folder === showing);
  const mergeHint = (idle: string) => (queued ? t.queued : busy ? t.queuesAfterReply : idle);
  // One merge brings every repo's base in, so a row's merge and the all-repos one are the same request.
  const merge = (close: () => void) => {
    close();
    mergeBaseAfterReply(props.threadId);
  };

  // No repos yet: the chip is the way to add one, so it opens the folder dialog itself. The record says so, not
  // the checkouts, which are empty while they load. The space's own repos stay a chevron away.
  if ((props.noRepos ?? checkouts.length === 0) && props.onChooseFolder) {
    return (
      <span className={styles.split}>
        <button className={styles.chip} data-action="repo-add-folder" onClick={props.onChooseFolder}>
          <FolderPlus size={13} />
          <span className={styles.chipLabel}>{t.addFolder}</span>
        </button>
        {props.onEditRepos && (
          <Menu
            up
            trigger={(open, toggle) => (
              <button className={styles.chip} aria-expanded={open} aria-label={t.editRepos} title={t.editRepos} data-action="repo-strip" onClick={toggle}>
                {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
              </button>
            )}
          >
            {(close) => (
              <div className={styles.menu} data-panel="repo-strip">
                <MenuItem icon={<FolderOpen size={14} />} data-action="repo-choose-folder" hint={t.chooseFolderHint} onClick={() => (close(), props.onChooseFolder!())}>
                  {t.chooseFolder}
                </MenuItem>
                <MenuItem icon={<FolderPlus size={14} />} data-action="repo-edit" onClick={() => (close(), props.onEditRepos!())}>
                  {t.editRepos}
                </MenuItem>
              </div>
            )}
          </Menu>
        )}
      </span>
    );
  }

  return (
    <>
      <Menu
        up
        trigger={(open, toggle) => (
          <button
            className={cx(styles.chip, behind > 0 && styles.behind)}
            aria-expanded={open}
            data-action="repo-strip"
            onClick={() => {
              if (!open) void refreshCheckouts();
              toggle();
            }}
          >
            <Folder size={13} />
            <span className={styles.chipLabel}>{behind > 0 ? t.countBehind(checkouts.length, behind) : t.count(checkouts.length)}</span>
            {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </button>
        )}
      >
        {(close) => (
          <div className={styles.menu} data-panel="repo-strip">
            {checkouts.map((c) =>
              c.error ? (
                <MenuItem key={c.folder} icon={<FolderX size={14} />} disabled hint={t.unreadable(repoName(c), c.error)} onClick={() => {}}>
                  {repoName(c)}
                </MenuItem>
              ) : (
                <div key={c.folder} className={styles.repo} data-repo={leaf(c.folder)}>
                  <div className={styles.head}>
                    <Folder size={14} className={styles.icon} />
                    <span className={styles.lines}>
                      <span className={styles.name}>{repoName(c)}</span>
                      <span className={styles.facts}>{c.base ? t.branchWithBase(c.branch ?? "?", c.base) : (c.branch ?? "?")}</span>
                      <span className={styles.facts}>
                        {(c.behindBase ?? 0) > 0 ? t.countsBehind(c.changed ?? 0, c.ahead ?? 0, c.behindBase!) : t.counts(c.changed ?? 0, c.ahead ?? 0)}
                      </span>
                    </span>
                    {((c.added ?? 0) > 0 || (c.deleted ?? 0) > 0) && <DiffCount added={c.added ?? 0} deleted={c.deleted ?? 0} />}
                  </div>
                  <div className={styles.actions}>
                    <MenuItem icon={<FileDiff size={14} />} data-action="repo-view-diff" onClick={() => (close(), setShowing(c.folder))}>
                      {t.viewDiff}
                    </MenuItem>
                    {canMerge(c) && (
                      <MenuItem
                        icon={<GitMerge size={14} />}
                        data-action="repo-merge-base"
                        disabled={queued}
                        hint={mergeHint(t.behind(c.branch!, c.behindBase!, c.base!))}
                        onClick={() => merge(close)}
                      >
                        {t.merge(c.base!)}
                      </MenuItem>
                    )}
                  </div>
                </div>
              ),
            )}
            {behindRepos.length > 1 && (
              <>
                <MenuSeparator />
                <MenuItem icon={<GitMerge size={14} />} data-action="repo-merge-all" disabled={queued} hint={mergeHint(t.reposBehind(behindRepos.length))} onClick={() => merge(close)}>
                  {bases.size === 1 ? t.mergeInEveryRepo([...bases][0]!) : t.mergeEveryBase}
                </MenuItem>
              </>
            )}
            {(props.onEditRepos || props.onChooseFolder) && checkouts.length > 0 && <MenuSeparator />}
            {props.onChooseFolder && (
              <MenuItem icon={<FolderOpen size={14} />} data-action="repo-choose-folder" hint={t.chooseFolderHint} onClick={() => (close(), props.onChooseFolder!())}>
                {t.chooseFolder}
              </MenuItem>
            )}
            {props.onEditRepos && (
              <MenuItem icon={<FolderPlus size={14} />} data-action="repo-edit" onClick={() => (close(), props.onEditRepos!())}>
                {t.editRepos}
              </MenuItem>
            )}
          </div>
        )}
      </Menu>
      {shown && <DiffDialog checkout={shown} onClose={() => setShowing(null)} />}
    </>
  );
}
