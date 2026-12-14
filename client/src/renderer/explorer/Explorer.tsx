// The Explorer, a surface of the deck: the open files as small tabs across
// the top, the file in front under them, and a compact tree with a file
// search beside it. With nothing open the tree has the whole surface. Every
// file the thread opens lands here, a chat's file links among them.
import { FolderTree } from "lucide-react";

import { FileLinks } from "../chat/_lib/fileLinks.ts";
import { leaf, repoName } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { browsable, deckCheckouts, explorerKey, fileKey, NO_EXPLORER, useStore } from "../store.ts";
import { EmptyState } from "../ui/EmptyState.tsx";
import { FileTabs } from "./_components/FileTabs.tsx";
import { FileTree } from "./_components/FileTree.tsx";
import { FileView } from "./_components/FileView.tsx";
import styles from "./Explorer.module.scss";

export function Explorer() {
  // The open thread's, on the Projects hub the clicked project's, or beside a teammate its folders.
  const threadId = useStore(explorerKey);
  const checkouts = useStore(deckCheckouts);
  const explorer = useStore((s) => s.explorers[explorerKey(s) ?? ""]) ?? NO_EXPLORER;
  const view = useStore((s) => s.view);
  const browsed = checkouts.filter((c) => browsable(view, c));
  // A repo is asked for by its folder's leaf; it is shown as spelt on disk.
  const repos = browsed.map((c) => leaf(c.folder));
  const names = Object.fromEntries(browsed.map((c) => [leaf(c.folder), repoName(c)]));

  if (repos.length === 0)
    return (
      <EmptyState icon={FolderTree} headline={l10n.noRepos} data-empty="explorer">
        {l10n.noReposBody}
      </EmptyState>
    );
  const files = explorer.open.length > 0;
  return (
    <div className={styles.explorer} data-explorer="" data-tree={explorer.tree || !files || undefined} data-files={files || undefined}>
      {files && <FileTabs explorer={explorer} />}
      {/* A markdown file's own links to its neighbours open here too. */}
      <FileLinks.Provider value={threadId}>
      <div className={styles.body}>
        {files && (
          <div className={styles.files}>
            {/* Every open file stays mounted behind the front one, keeping its scroll. */}
            {explorer.open.map((file) => {
              const key = fileKey(file.repo, file.path);
              return <FileView key={`${threadId} ${key}`} file={file} hidden={key !== explorer.active} />;
            })}
          </div>
        )}
        {(explorer.tree || !files) && <FileTree key={threadId} repos={repos} names={names} explorer={explorer} />}
      </div>
      </FileLinks.Provider>
    </div>
  );
}
