// The open files as small tabs across the Explorer's top, and the button
// that shows or hides the tree. A right click on a tab closes it, the
// others, the ones after it, or all. A file with unsaved text has a dot, and
// closing it asks first.
import { Folder, FolderOpen, X } from "lucide-react";
import { useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { closeFiles, editSourceAt, fileKey, getState, selectFile, toggleExplorerTree, type ExplorerState, type OpenFile } from "../../store.ts";
import { Confirm } from "../../ui/Confirm.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { dropEdits, unsavedOf, useUnsaved } from "../_lib/edits.ts";
import styles from "./FileTabs.module.scss";
import { FileTypeIcon } from "./FileTypeIcon.tsx";

export function FileTabs(props: { explorer: ExplorerState }) {
  const { explorer } = props;
  const keys = explorer.open.map((file) => fileKey(file.repo, file.path));
  const [menu, setMenu] = useState<{ key: string; x: number; y: number } | null>(null);
  const [asking, setAsking] = useState<string[] | null>(null);
  const sources = (which: string[]) => explorer.open.filter((f) => which.includes(fileKey(f.repo, f.path))).map((f) => editSourceAt(getState(), f.repo, f.path));
  const close = (which: string[]) => (unsavedOf(sources(which)).length > 0 ? setAsking(which) : closeFiles(which));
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
              onAuxClick={(e) => e.button === 1 && close([key])}
              onContextMenu={(e) => (e.preventDefault(), setMenu({ key, x: e.clientX, y: e.clientY }))}
            >
              <FileTypeIcon name={name} />
              <span className={styles.name}>{name}</span>
              <UnsavedDot file={file} />
              <button className={styles.close} title={l10n.closeFile(name)} data-action="close-file" onClick={(e) => (e.stopPropagation(), close([key]))}>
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
          <MenuItem icon={<X size={14} />} data-action="close-tab" onClick={() => close([menu.key])}>
            {l10n.close}
          </MenuItem>
          {keys.length > 1 && (
            <MenuItem data-action="close-others" onClick={() => close(keys.filter((k) => k !== menu.key))}>
              {l10n.closeOthers}
            </MenuItem>
          )}
          {at < keys.length - 1 && (
            <MenuItem data-action="close-right" onClick={() => close(keys.slice(at + 1))}>
              {l10n.closeToTheRight}
            </MenuItem>
          )}
          <MenuSeparator />
          <MenuItem data-action="close-all" onClick={() => close(keys)}>
            {l10n.closeAll}
          </MenuItem>
        </ContextMenu>
      )}
      {asking && (
        <Confirm
          danger
          title={l10n.unsaved.title(unsavedOf(sources(asking)).length)}
          body={l10n.unsaved.body(unsavedOf(sources(asking)).map((f) => leaf(f.path)).join(", "))}
          action={l10n.unsaved.drop}
          cancel={l10n.unsaved.keep}
          onConfirm={async () => {
            for (const source of unsavedOf(sources(asking))) dropEdits(source);
            closeFiles(asking);
          }}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}

function UnsavedDot(props: { file: OpenFile }) {
  const { repo, path } = props.file;
  const unsaved = useUnsaved(editSourceAt(getState(), repo, path));
  return unsaved ? <span className={styles.unsaved} title={l10n.fileUnsaved(leaf(path))} data-part="tab-unsaved" /> : null;
}
