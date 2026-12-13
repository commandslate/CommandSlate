// "Link a folder": the folders under the workspace's root, searchable, with
// Add new folder, Clone and Open the folder pinned above. A workspace links
// only folders inside its root, so there is no system file chooser: a project
// from elsewhere is moved in. It never lists a folder on the workspace
// itself: `onLink` does.
import { FolderOpen, FolderPlus, GitBranch, Link } from "lucide-react";
import { useState } from "react";

import { leaf } from "../../lib/paths.ts";
import { useRead } from "../../lib/useRead.ts";
import { l10n } from "../../l10n.ts";
import { createFolder, openFolder, rootFolders, type FolderPlace } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { FileTypeMark } from "../../ui/FileTypeMark.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { CloneDialog } from "./CloneDialog.tsx";
import styles from "./LinkFolderDialog.module.scss";

const key = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

export function LinkFolderDialog(props: {
  place: FolderPlace;
  root: string;
  /** The folders the workspace has already, which show marked and cannot be picked. */
  linked: string[];
  onLink: (path: string) => void;
  onClose: () => void;
}) {
  const rootName = leaf(props.root);
  const [filter, setFilter] = useState("");
  const [naming, setNaming] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [cloning, setCloning] = useState(false);
  // Reread each time the dialog is shown, so a folder moved in meanwhile is there.
  const [readError, setReadError] = useState<string | null>(null);
  const answer = useRead(`root ${props.root}`, () =>
    rootFolders(props.place).catch((e: Error) => {
      setReadError(e.message);
      return null;
    }),
  );
  const linked = new Set(props.linked.map(key));
  const query = filter.trim().toLowerCase();
  const folders = (answer?.folders ?? []).filter((f) => !query || f.name.toLowerCase().includes(query));

  const link = (path: string) => {
    props.onLink(path);
    props.onClose();
  };
  const create = () => {
    const name = naming?.trim();
    if (!name || creating) return;
    setCreating(true);
    setRefused(null);
    createFolder(props.place, name).then(link, (e: Error) => (setRefused(e.message), setCreating(false)));
  };

  if (cloning) return <CloneDialog place={props.place} root={props.root} onCloned={link} onClose={() => setCloning(false)} />;

  return (
    <Dialog title={l10n.linkTitle} wide onClose={props.onClose}>
      <Field autoFocus data-field="filter-folders" placeholder={l10n.linkFilter} value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className={styles.pinned}>
        <button className={styles.action} title={l10n.linkAddNewHint(rootName)} aria-expanded={naming !== null} data-action="link-new-folder" onClick={() => setNaming(naming === null ? "" : null)}>
          <FolderPlus size={15} />
          {l10n.linkAddNew}
        </button>
        {naming !== null && (
          <div className={styles.naming}>
            <div className={styles.line}>
              <Field
                autoFocus
                data-field="new-folder-name"
                placeholder={l10n.wsNewFolderName}
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && create()}
              />
              <Button variant="primary" data-action="create-folder" disabled={!naming.trim() || creating} onClick={create}>
                {creating ? l10n.linkCreating : l10n.linkCreate}
              </Button>
            </div>
            {/* Only a workspace's own folders keep the strict naming rule. */}
            <Note>{"workspaceDir" in props.place ? l10n.linkNameHint(rootName) : l10n.linkNameHintAny(rootName)}</Note>
            {refused && <Refusal>{refused}</Refusal>}
          </div>
        )}
        <button className={styles.action} title={l10n.linkCloneHint(rootName)} data-action="link-clone" onClick={() => setCloning(true)}>
          <Link size={15} />
          {l10n.linkClone}
        </button>
        <button className={styles.action} title={l10n.linkOpenRootHint(rootName)} data-action="open-root" onClick={() => openFolder(props.root)}>
          <FolderOpen size={15} />
          {l10n.linkOpenRoot(rootName)}
        </button>
      </div>
      <Note>{l10n.linkIntro(rootName)}</Note>
      <div className={styles.list} role="listbox" aria-label={l10n.linkTitle}>
        {answer === undefined && !readError && <Note>{l10n.linkReading}</Note>}
        {readError && <Refusal>{l10n.linkCouldNotRead(rootName, readError)}</Refusal>}
        {folders.map((folder) => {
          const already = linked.has(key(folder.path));
          return (
            <button
              key={folder.path}
              className={styles.folder}
              role="option"
              aria-disabled={already}
              disabled={already}
              title={folder.path}
              data-root-folder={folder.name}
              onClick={() => link(folder.path)}
            >
              <FileTypeMark name={folder.name} folder size={16} />
              <span className={styles.name}>{folder.name}</span>
              {folder.git && (
                <span className={styles.tag}>
                  <GitBranch size={11} />
                  {l10n.linkGit}
                </span>
              )}
              {already && <span className={styles.tag}>{l10n.linkLinked}</span>}
            </button>
          );
        })}
        {answer && folders.length === 0 && <Note>{query ? l10n.linkNoMatch : l10n.linkNoneYet(rootName)}</Note>}
      </div>
      <Note>{l10n.linkMoveIn(rootName)}</Note>
    </Dialog>
  );
}
