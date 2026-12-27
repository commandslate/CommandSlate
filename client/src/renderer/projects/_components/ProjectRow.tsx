import { FolderOpen, MoreHorizontal, Plus, RefreshCw, TriangleAlert, WandSparkles } from "lucide-react";
import { useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { since } from "../../lib/time.ts";
import { l10n } from "../../l10n.ts";
import { openInItems } from "../../open-in/OpenInItems.tsx";
import { newThread, openFolder, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { pathItems } from "../../open-in/pathItems.tsx";
import { usePluginMenuItems } from "../../plugins/_components/PluginMenuItems.tsx";
import styles from "./ProjectRow.module.scss";

const ICON = 14;

/** The file manager's own name on each platform. */
function revealLabel(platform: string | undefined): string {
  if (platform === "darwin") return l10n.folderMenuRevealInFinder;
  if (platform === "win32") return l10n.folderMenuRevealInExplorer;
  return l10n.folderMenuShowInFileManager;
}

/**
 * One of the workspace's folders. Clicking it opens its deck beside the hub
 * (`onSelect`), or with no deck starts a new thread on that folder alone.
 * New thread and the actions beside it are siblings of that button, so their
 * clicks never also select the row.
 */
export function ProjectRow(props: {
  folder: string;
  /** Where it is, as shortly as that can be said. */
  shown: string;
  threads: number;
  /** When a thread on it last moved; absent when none has. */
  lastActive?: number;
  /** A remote sync is running on it. */
  syncing?: boolean;
  /** What its last remote sync could not do, one line each. */
  syncWarnings?: string[];
  /** Git's own words for it, for the warnings' tooltip. */
  syncDetail?: string;
  /** Sync with Remote, in the actions menu; absent when it cannot be synced. */
  onSync?: () => void;
  /** Fix with agent, beside the warnings; absent when its last sync found nothing. */
  onFix?: () => void;
  /** Opens its deck beside the hub; absent where the engine cannot read a folder without a thread. */
  onSelect?: () => void;
  /** Its deck is the one beside the hub. */
  selected?: boolean;
}) {
  const platform = useStore((s) => s.machine?.platform);
  const name = leaf(props.folder);
  const last = props.lastActive === undefined ? null : since(props.lastActive);
  const warnings = props.syncWarnings ?? [];
  const detail = props.syncDetail?.trim() ?? "";
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const apps = useStore((s) => s.openInApps);
  const m = l10n.projectMenu;
  const pluginItems = usePluginMenuItems("repo", menuAt ? { kind: "repo", name, path: props.folder, remote: null } : null);
  // Beside the row, not in it, so the page's menu's own events do not reach the row.
  const menu = menuAt && (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="project-menu">
      <MenuItem data-action="new-thread" onClick={() => newThread([props.folder])}>
        {m.newThread}
      </MenuItem>
      {props.onSelect && (
        <MenuItem data-action="show-deck" checked={props.selected ?? false} onClick={props.onSelect}>
          {m.showDeck}
        </MenuItem>
      )}
      {(props.onSync || (props.onFix && warnings.length > 0)) && <MenuSeparator />}
      {props.onSync && (
        <MenuItem data-action="sync-remote" disabled={props.syncing} onClick={props.onSync}>
          {m.sync}
        </MenuItem>
      )}
      {props.onFix && warnings.length > 0 && (
        <MenuItem data-action="fix-sync" disabled={props.syncing} onClick={props.onFix}>
          {m.fix}
        </MenuItem>
      )}
      <MenuSeparator />
      {pathItems({ abs: props.folder, relative: "", dir: true, apps, platform })}
      {pluginItems}
    </ContextMenu>
  );
  return (
    <>
      <div className={styles.row} data-project-row={name} aria-current={props.selected || undefined} onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}>
        <button className={styles.open} title={props.shown} data-project={name} onClick={props.onSelect ?? (() => newThread([props.folder]))}>
          <span className={styles.words}>
            <span className={styles.head}>
              <span className={styles.name}>{name}</span>
              {/* One that lives outside the project's own folder says where. */}
              {props.shown !== name && <span className={styles.path}>{props.shown}</span>}
            </span>
            <span className={styles.when}>
              {props.syncing && <span className={styles.syncing}>{l10n.projectRowSyncing}</span>}
              {last ? l10n.ago(last.unit, last.count) : l10n.noThreadsYet}
              {props.threads > 0 && <span className={styles.threadsInline}>{` · ${l10n.openThreads(props.threads)}`}</span>}
            </span>
            {warnings.length > 0 && (
              <span className={styles.warning} data-sync-warnings="" title={[...warnings, ...(detail ? ["", detail] : [])].join("\n")}>
                <TriangleAlert size={12} />
                <span className={styles.warningText}>{warnings.join("  ·  ")}</span>
              </span>
            )}
          </span>
          {props.threads > 0 && <span className={styles.threads}>{l10n.openThreads(props.threads)}</span>}
          {!props.onSelect && (
            <span className={styles.new}>
              <Plus size={14} />
              <span className={styles.newLabel}>{l10n.newThread}</span>
            </span>
          )}
        </button>
        {props.onSelect && (
          <Button variant="quiet" className={styles.newButton} title={l10n.projectRowStartAThreadAbout} aria-label={l10n.newThread} data-action="new-thread" onClick={() => newThread([props.folder])}>
            <Plus size={ICON} />
            <span className={styles.newLabel}>{l10n.newThread}</span>
          </Button>
        )}
        {props.onFix && warnings.length > 0 && (
          <Button
            variant="quiet"
            className={styles.fix}
            data-action="fix-sync"
            title={l10n.projectRowFixWithAgentTooltip}
            aria-label={l10n.projectRowFixWithAgent}
            disabled={props.syncing}
            onClick={props.onFix}
          >
            <WandSparkles size={ICON} />
            <span className={styles.fixLabel}>{l10n.projectRowFixWithAgent}</span>
          </Button>
        )}
        <Menu
          right
          trigger={(_, toggle) => (
            <IconButton aria-label={l10n.projectRowProjectActions} title={l10n.projectRowProjectActions} data-action="project-actions" onClick={toggle}>
              <MoreHorizontal size={16} />
            </IconButton>
          )}
        >
          {(close) => (
            <>
              {openInItems({ apps, paths: [props.folder], done: close })}
              {props.onSync && (
                <MenuItem icon={<RefreshCw size={ICON} />} data-action="sync-remote" disabled={props.syncing} onClick={() => (close(), props.onSync?.())}>
                  {l10n.projectRowSyncNow}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem icon={<FolderOpen size={ICON} />} data-action="reveal-folder" onClick={() => (close(), openFolder(props.folder))}>
                {revealLabel(platform)}
              </MenuItem>
            </>
          )}
        </Menu>
      </div>
      {menu}
    </>
  );
}
