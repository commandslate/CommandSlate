// The open files as small tabs across the Explorer's top, and the button
// that shows or hides the tree. A right click on a tab closes it, the
// others, the ones after it, or all.
import { Folder, FolderOpen, X } from "lucide-react";
import { useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { closeFiles, fileKey, selectFile, toggleExplorerTree, type ExplorerState } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./FileTabs.module.scss";
import { FileTypeIcon } from "./FileTypeIcon.tsx";

export function FileTabs(props: { explorer: ExplorerState }) {
  const { explorer } = props;
  const keys = explorer.open.map((file) => fileKey(file.repo, file.path));
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const at = menu ? keys.indexOf(menu.key) : -1;
  return (
    <div className={styles.tabs}>
      <div className={styles.strip} role="tablist">
        {explorer.open.map((file) => {
          const key = fileKey(file.repo, file.path);
          const name = leaf(file.path);
          return (
            <div
              key={key}
              className={styles.tab}
              role="tab"
              aria-selected={key === explorer.active}
              title={key}
              data-file-tab={key}
              onClick={() => selectFile(key)}
              onAuxClick={(e) => e.button === 1 && closeFiles([key])}
              onContextMenu={(e) => (e.preventDefault(), setMenu({ key, x: e.clientX, y: e.clientY }))}
            >
              <FileTypeIcon name={name} />
              <span className={styles.name}>{name}</span>
              <button className={styles.close} title={l10n.closeFile(name)} data-action="close-file" onClick={(e) => (e.stopPropagation(), closeFiles([key]))}>
                <X size={12} />
              </button>
            </div>
          );
        })}
      </div>
      <IconButton title={explorer.tree ? l10n.hideFileTree : l10n.showFileTree} aria-pressed={explorer.tree} data-action="toggle-tree" onClick={toggleExplorerTree}>
        {explorer.tree ? <FolderOpen size={14} className={styles.treeOn} /> : <Folder size={14} />}
      </IconButton>
      {menu && (
        <ContextMenu at={menu} onClose={() => setMenu(null)} data-panel="file-tab-menu">
          <MenuItem icon={<X size={14} />} data-action="close-tab" onClick={() => closeFiles([menu.key])}>
            {l10n.close}
          </MenuItem>
          {keys.length > 1 && (
            <MenuItem data-action="close-others" onClick={() => closeFiles(keys.filter((k) => k !== menu.key))}>
              {l10n.closeOthers}
            </MenuItem>
          )}
          {at < keys.length - 1 && (
            <MenuItem data-action="close-right" onClick={() => closeFiles(keys.slice(at + 1))}>
              {l10n.closeToTheRight}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem data-action="close-all" onClick={() => closeFiles(keys)}>
            {l10n.closeAll}
          </MenuItem>
        </ContextMenu>
      )}
    </div>
  );
}
