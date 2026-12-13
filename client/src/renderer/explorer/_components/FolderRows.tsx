import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { fileKey, openFile, toggleExplorerFolder, type ExplorerState } from "../../store.ts";
import { Note } from "../../ui/Text.tsx";
import { join, listFolder } from "../_lib/files.ts";
import type { EntryAt } from "./EntryMenu.tsx";
import { TreeRow } from "./TreeRow.tsx";

/** Git's own entry and the app's worktree marker are never shown. */
const HIDDEN = new Set([".git", ".commandslate-worktree.json"]);

/**
 * What is inside one folder, a row each. A folder's own rows are read when
 * it is first opened, by this same component one level down. `reads` goes
 * up when the tree is refreshed, so every open folder is read again.
 */
export function FolderRows(props: {
  repo: string;
  path: string;
  depth: number;
  explorer: ExplorerState;
  reads: number;
  onMenu: (entry: EntryAt) => void;
  /** Files from this computer dropped into [folder] of [repo]; absent where nothing can be dropped. */
  onDropFiles?: (repo: string, folder: string, paths: string[]) => void;
}) {
  const { repo, path, depth, explorer, reads, onMenu, onDropFiles } = props;
  const dropInto = (folder: string) => onDropFiles && ((paths: string[]) => onDropFiles(repo, folder, paths));
  const folder = useRead(`${repo} ${path} ${reads}`, () => listFolder(repo, path));

  if (folder === undefined) return null;
  if (folder === null) return <Note>{l10n.folderUnreadable}</Note>;
  const entries = folder.entries.filter((entry) => !HIDDEN.has(entry.name));
  if (entries.length === 0 && depth === 0) return <Note>{l10n.folderEmpty}</Note>;
  return (
    <>
      {entries.map((entry) => {
        const inside = join(path, entry.name);
        const key = fileKey(repo, inside);
        if (!entry.dir) {
          return (
            <TreeRow
              key={entry.name}
              name={entry.name}
              depth={depth}
              selected={explorer.active === key}
              data-path={key}
              onClick={() => openFile(repo, inside)}
              onMenu={(at) => onMenu({ repo, path: inside, dir: false, ...at })}
              onDropFiles={dropInto(path)}
            />
          );
        }
        const open = explorer.expanded.includes(key);
        return (
          <div key={entry.name}>
            <TreeRow
              name={entry.name}
              depth={depth}
              folder={open ? "open" : "closed"}
              selected={explorer.revealed === key}
              data-path={key}
              onClick={() => toggleExplorerFolder(key)}
              onMenu={(at) => onMenu({ repo, path: inside, dir: true, ...at })}
              onDropFiles={dropInto(inside)}
            />
            {open && <FolderRows repo={repo} path={inside} depth={depth + 1} explorer={explorer} reads={reads} onMenu={onMenu} onDropFiles={onDropFiles} />}
          </div>
        );
      })}
      {folder.truncated && <Note>{l10n.moreNotShown}</Note>}
    </>
  );
}
