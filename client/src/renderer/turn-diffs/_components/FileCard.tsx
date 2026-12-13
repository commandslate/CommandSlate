import { Check, ChevronDown, ChevronRight, Copy, Ellipsis, FileSearch, MessageSquare, Square, SquareCheck, Undo2 } from "lucide-react";
import { useEffect, useState, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import { openInItems } from "../../open-in/OpenInItems.tsx";
import { getState, hostFileAt, openFile, refillComposer, useStore, type TurnView } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { pathItems } from "../../open-in/pathItems.tsx";
import { Note } from "../../ui/Text.tsx";
import { askAbout, type Entry } from "../_lib/turns.ts";
import { ChangeLetter } from "./ChangeLetter.tsx";
import { DiffLines } from "./DiffLines.tsx";
import styles from "./FileCard.module.scss";

/**
 * One file a turn changed: how, its path, its counts, a Viewed tick and its
 * tools, with the fold at the far right. Open, it shows the changed lines.
 */
export function FileCard(props: {
  entry: Entry;
  /** The turn's number, for a question about the file. */
  turn: number;
  view: TurnView;
  expanded: boolean;
  /** The file the keyboard is on. */
  current: boolean;
  viewed: boolean;
  /** Put back to how the turn found it, since the diff was read. */
  reverted: boolean;
  onToggle: () => void;
  onViewed: (viewed: boolean) => void;
  /** Absent while the turn runs: nothing is put back under the agent. */
  onRevert?: () => void;
  ref?: Ref<HTMLElement>;
}) {
  const { repo, file } = props.entry;
  const checkout = useStore((s) => s.checkouts.find((c) => leaf(c.folder) === repo)?.path);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const slash = file.path.lastIndexOf("/");
  const copyPath = () => void navigator.clipboard.writeText(file.path).then(() => setCopied(true));
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const apps = useStore((s) => s.openInApps);
  const platform = useStore((s) => s.machine?.platform);
  const m = l10n.turnFileMenu;
  const gone = file.change === "deleted";
  // A remote thread's file is copied here to open, reveal or save.
  const onHost = useStore((s) => hostFileAt(s, repo, file.path) !== null);
  const host = () => (onHost && !gone ? hostFileAt(getState(), repo, file.path) : null);

  return (
    <section className={styles.card} aria-current={props.current || undefined} data-changed-file={`${repo}/${file.path}`} ref={props.ref}>
      <div
        className={styles.head}
        role="button"
        aria-expanded={props.expanded}
        data-action="toggle-file"
        onClick={props.onToggle}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
      >
        {/* The leading group takes the slack, so the fold sits flush at the far right. */}
        <div className={styles.lead}>
          <ChangeLetter change={file.change} />
          <span className={styles.path} title={file.path}>
            {file.oldPath && <span className={styles.dim}>{file.oldPath} → </span>}
            <span className={styles.dim}>{file.path.slice(0, slash + 1)}</span>
            <span className={styles.name} data-viewed={props.viewed || undefined} data-reverted={props.reverted || undefined}>
              {file.path.slice(slash + 1)}
            </span>
          </span>
          <span className={styles.tools} onClick={(e) => e.stopPropagation()}>
            <IconButton className={styles.copy} title={copied ? l10n.pathCopied : l10n.copyPath} data-action="copy-path" onClick={copyPath}>
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </IconButton>
          </span>
          {props.reverted && <span className={styles.tag}>{l10n.revertedTag}</span>}
        </div>
        {!file.binary && (
          <span className={styles.counts}>
            <span className={styles.removed}>-{file.removed}</span>
            <span className={styles.added}>+{file.added}</span>
          </span>
        )}
        <span className={styles.tools} onClick={(e) => e.stopPropagation()}>
          <button className={styles.viewed} role="checkbox" aria-checked={props.viewed} title={l10n.viewedHint} data-action="viewed" onClick={() => props.onViewed(!props.viewed)}>
            {props.viewed ? <SquareCheck size={14} /> : <Square size={14} />}
            <span className={styles.viewedWord}>{l10n.viewed}</span>
          </button>
          <Menu
            right
            trigger={(open, toggle) => (
              <IconButton title={l10n.fileTools} aria-haspopup="menu" aria-expanded={open} data-action="file-tools" onClick={toggle}>
                <Ellipsis size={14} />
              </IconButton>
            )}
          >
            {(close) => (
              <>
                {file.change !== "deleted" && (
                  <>
                    <MenuItem icon={<FileSearch size={14} />} data-action="open-in-explorer" onClick={() => (close(), openFile(repo, file.path))}>
                      {l10n.fileLinkOpen}
                    </MenuItem>
                    {checkout && openInItems({ apps, file: true, paths: [`${checkout}/${file.path}`], done: close, host: host() })}
                    <MenuSeparator />
                  </>
                )}
                <MenuItem icon={<Copy size={14} />} data-action="copy-file-diff" onClick={() => (close(), void navigator.clipboard.writeText(file.raw))}>
                  {l10n.copyFileDiff}
                </MenuItem>
                <MenuItem icon={<MessageSquare size={14} />} data-action="ask-agent" onClick={() => (close(), refillComposer(askAbout(file.path, repo, props.turn)))}>
                  {l10n.askAgentAboutFile}
                </MenuItem>
                {props.onRevert && (
                  <>
                    <MenuSeparator />
                    <MenuItem icon={<Undo2 size={14} />} hint={l10n.revertFileHint} disabled={props.reverted} data-action="revert-file" onClick={() => (close(), props.onRevert?.())}>
                      {l10n.revertFile}
                    </MenuItem>
                  </>
                )}
              </>
            )}
          </Menu>
        </span>
        {props.expanded ? <ChevronDown size={14} className={styles.fold} /> : <ChevronRight size={14} className={styles.fold} />}
      </div>
      {menuAt && (
        <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="turn-file-menu">
          <MenuItem data-action="toggle-file" onClick={props.onToggle}>
            {props.expanded ? m.collapse : m.expand}
          </MenuItem>
          <MenuItem data-action="viewed" checked={props.viewed} onClick={() => props.onViewed(!props.viewed)}>
            {m.viewed}
          </MenuItem>
          <MenuSeparator />
          {!gone && (
            <MenuItem data-action="open-in-explorer" onClick={() => openFile(repo, file.path)}>
              {m.openInExplorer}
            </MenuItem>
          )}
          {pathItems({ abs: checkout && !gone ? `${checkout}/${file.path}` : null, relative: file.path, dir: false, apps, platform, host: host() })}
          <MenuSeparator />
          <MenuItem data-action="copy-file-diff" onClick={() => void navigator.clipboard.writeText(file.raw)}>
            {m.copyDiff}
          </MenuItem>
          <MenuItem data-action="ask-agent" onClick={() => refillComposer(askAbout(file.path, repo, props.turn))}>
            {m.askAgent}
          </MenuItem>
          {props.onRevert && (
            <>
              <MenuSeparator />
              <MenuItem hint={l10n.revertFileHint} disabled={props.reverted} data-action="revert-file" onClick={props.onRevert}>
                {m.revert}
              </MenuItem>
            </>
          )}
        </ContextMenu>
      )}
      {props.expanded && (
        <div className={styles.body}>
          {file.hunks.length > 0 ? (
            <DiffLines file={file} split={props.view.split} wrap={props.view.wrap} repo={repo} />
          ) : (
            <Note>{file.binary ? l10n.binaryNoDiff : file.change === "renamed" ? l10n.renamedNoChange : l10n.noChangedLines}</Note>
          )}
        </div>
      )}
    </section>
  );
}
