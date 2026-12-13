// The bottom bar's Launch list: the workspace's folders, each with a new
// terminal and a new thread, and the one new terminals open in.
import { Folder, FolderPlus, Link, Rocket, SquarePen, SquareTerminal, Undo2 } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { CloneDialog } from "../../workspaces/_components/CloneDialog.tsx";
import { LinkFolderDialog } from "../../workspaces/_components/LinkFolderDialog.tsx";
import { leaf } from "../../lib/paths.ts";
import { newTerminal, newThread, pickFolders, saveWorkspace, setTerminalRoot, terminalRoot, useStore } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./Launch.module.scss";

export function Launch(props: { className?: string }) {
  const workspace = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir));
  const root = useStore(terminalRoot);
  // The folder picker or the clone dialog, opened from the list and outliving it.
  const [adding, setAdding] = useState<"link" | "clone" | null>(null);
  if (!workspace) return null;
  const { folders, workspaceDir } = workspace;

  const link = (paths: string[]) => {
    const added = paths.filter((p) => !folders.includes(p));
    if (added.length > 0) void saveWorkspace(workspaceDir, { folders: [...folders, ...added] });
  };
  // A workspace with no root has nowhere to list folders from, so the system chooser stands in.
  const addFolders = async () => link(await pickFolders({ message: l10n.pickFoldersMessage, prompt: l10n.pickFoldersPrompt, many: true }));

  return (
    <>
      {adding === "link" && workspace.root && (
        <LinkFolderDialog place={{ workspaceDir }} root={workspace.root} linked={folders} onLink={(path) => link([path])} onClose={() => setAdding(null)} />
      )}
      {adding === "clone" && workspace.root && <CloneDialog place={{ workspaceDir }} root={workspace.root} onCloned={(path) => link([path])} onClose={() => setAdding(null)} />}
    <Menu
      up
      bare
      trigger={(open, toggle) => (
        <button className={props.className} aria-haspopup="dialog" aria-expanded={open} title={l10n.folders(folders.length)} data-action="launch" onClick={toggle}>
          <Rocket size={13} />
          {l10n.launch}
          {folders.length > 0 && <span className={styles.count}>{folders.length}</span>}
        </button>
      )}
    >
      {(close) => (
        <div className={styles.panel} data-panel="launch">
          <div className={styles.heading}>{l10n.launch}</div>
          <div className={styles.hint}>{folders.length > 0 ? l10n.launchHint : l10n.launchNoFolders}</div>
          <div className={styles.rows}>
            {folders.map((folder, i) => {
              const name = leaf(folder);
              // Terminals open in the workspace's home before its first folder, so only a homeless one has a default folder.
              const badge = folder === root ? l10n.terminalRootBadge : !root && !workspace.root && i === 0 ? l10n.terminalDefaultBadge : null;
              return (
                <div key={folder} className={styles.row} data-launch-folder={name}>
                  {/* The name takes the slack, so the two starters sit at the far right. */}
                  <button className={styles.pick} title={folder} aria-pressed={folder === root} data-action="terminal-root" onClick={() => setTerminalRoot(folder)}>
                    <Folder size={14} />
                    <span className={styles.name}>{name}</span>
                    {badge && <span className={styles.badge}>{badge}</span>}
                  </button>
                  <IconButton
                    title={l10n.newTerminalIn(name)}
                    data-action="new-terminal-in"
                    onClick={() => {
                      close();
                      void newTerminal(undefined, folder);
                    }}
                  >
                    <SquareTerminal size={14} />
                  </IconButton>
                  <IconButton
                    title={l10n.newThreadWith(name)}
                    data-action="new-thread-with"
                    onClick={() => {
                      close();
                      newThread([folder]);
                    }}
                  >
                    <SquarePen size={14} />
                  </IconButton>
                </div>
              );
            })}
          </div>
          <MenuSeparator />
          <div className={styles.foot} onClick={close}>
            <MenuItem icon={<FolderPlus size={14} />} data-action="launch-add-folder" onClick={() => (workspace.root ? setAdding("link") : void addFolders())}>
              {l10n.addFolder}
            </MenuItem>
            {workspace.root && (
              <MenuItem icon={<Link size={14} />} data-action="launch-clone" onClick={() => setAdding("clone")}>
                {l10n.launchCloneRepo}
              </MenuItem>
            )}
            {root && (
              <MenuItem icon={<Undo2 size={14} />} data-action="clear-terminal-root" onClick={() => setTerminalRoot(null)}>
                {l10n.clearTerminalRoot}
              </MenuItem>
            )}
          </div>
        </div>
      )}
    </Menu>
    </>
  );
}
