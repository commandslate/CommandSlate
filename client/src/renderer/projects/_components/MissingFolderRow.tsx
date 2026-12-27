// A folder of the project's that is not on disk now: moved, deleted, or on a
// drive not connected. Find it picks where it went; Remove takes it off.
import { TriangleAlert } from "lucide-react";

import { leaf } from "../../lib/paths.ts";
import { l10n } from "../../l10n.ts";
import { failureReason, notify, saveWorkspace, type Workspace } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { useAddFolders } from "../../workspaces/_components/AddFolders.tsx";
import styles from "./MissingFolderRow.module.scss";

const t = l10n.addFolders;

export function MissingFolderRow(props: { folder: string; shown: string; workspace: Workspace }) {
  const { folder, workspace } = props;
  const { choose, dialog } = useAddFolders({ workspaceDir: workspace.workspaceDir, replaces: folder });
  const remove = () =>
    void saveWorkspace(workspace.workspaceDir, { folders: workspace.folders.filter((f) => f !== folder) }).catch((e: unknown) => notify("error", [failureReason(e)]));
  return (
    <div className={styles.row} data-missing-folder={leaf(folder)}>
      <span className={styles.words}>
        <span className={styles.name} title={folder}>
          {leaf(folder)}
          <span className={styles.path}>{props.shown}</span>
        </span>
        <span className={styles.why}>
          <TriangleAlert size={12} />
          {t.missing}
        </span>
      </span>
      <Button variant="subtle" data-action="find-folder" onClick={choose}>
        {t.find}
      </Button>
      <Button variant="quiet" title={t.removeWhy} data-action="remove-missing-folder" onClick={remove}>
        {t.remove}
      </Button>
      {dialog}
    </div>
  );
}
