// The Explorer's tree: a file search and a refresh over the thread's
// checkouts. One repo's contents are the tree; several each get a row of
// their own to open. A right click on a row opens its menu. On a thread
// that runs on another computer (files1), files dragged in from this one are
// sent into the folder they are dropped on.
import { RefreshCw, Search } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { fileKey, hostFileAt, sendIntoHostFolder, toggleExplorerFolder, useStore, type ExplorerState } from "../../store.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { EntryMenu, type EntryAt } from "./EntryMenu.tsx";
import { FileHits } from "./FileHits.tsx";
import styles from "./FileTree.module.scss";
import { FolderRows } from "./FolderRows.tsx";
import { TreeRow } from "./TreeRow.tsx";

/** [repos] are the names the repos are asked for by; [names] how each is shown, as spelt on disk. */
export function FileTree(props: { repos: string[]; names?: Record<string, string>; explorer: ExplorerState }) {
  const { repos, explorer } = props;
  const [query, setQuery] = useState("");
  const [reads, setReads] = useState(0);
  const [menu, setMenu] = useState<EntryAt | null>(null);
  const asked = query.trim();
  const onHost = useStore((s) => repos.length > 0 && hostFileAt(s, repos[0]!, "") !== null);
  // Read again once they are there, so they show.
  const drop = onHost ? (repo: string, folder: string, paths: string[]) => void sendIntoHostFolder(repo, folder, paths).then((sent) => sent && setReads((n) => n + 1)) : undefined;
  return (
    <div className={styles.tree} data-panel="file-tree">
      <div className={styles.tools}>
        <label className={styles.search}>
          <Search size={13} />
          <input value={query} placeholder={l10n.searchFiles} spellCheck={false} data-action="search-files" onChange={(e) => setQuery(e.target.value)} />
        </label>
        <IconButton title={l10n.refresh} data-action="refresh-files" onClick={() => setReads(reads + 1)}>
          <RefreshCw size={13} />
        </IconButton>
      </div>
      <div className={styles.scroll}>
        {asked ? (
          <FileHits repos={repos} query={asked} active={explorer.active} reads={reads} onMenu={setMenu} />
        ) : repos.length === 1 ? (
          <FolderRows repo={repos[0]!} path="" depth={0} explorer={explorer} reads={reads} onMenu={setMenu} onDropFiles={drop} />
        ) : (
          repos.map((repo) => {
            const open = explorer.expanded.includes(repo);
            return (
              <div key={repo}>
                <TreeRow
                  name={props.names?.[repo] ?? repo}
                  depth={0}
                  root
                  folder={open ? "open" : "closed"}
                  selected={explorer.revealed === repo}
                  data-path={repo}
                  onClick={() => toggleExplorerFolder(repo)}
                  onMenu={(at) => setMenu({ repo, path: "", dir: true, ...at })}
                  onDropFiles={drop && ((paths) => drop(repo, "", paths))}
                />
                {open && <FolderRows repo={repo} path="" depth={1} explorer={explorer} reads={reads} onMenu={setMenu} onDropFiles={drop} />}
              </div>
            );
          })
        )}
      </div>
      {menu && (
        <EntryMenu
          entry={menu}
          expanded={explorer.expanded.includes(menu.path ? fileKey(menu.repo, menu.path) : menu.repo)}
          onClose={() => setMenu(null)}
          onSent={() => setReads((n) => n + 1)}
        />
      )}
    </div>
  );
}
