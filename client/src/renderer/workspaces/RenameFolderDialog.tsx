// Rename folder (wsren1), opened from a project's settings: the folder on disk
// takes the new name, and the engine moves every path the app keeps to it.
// The project can take the same name in the same go, so folder and project
// are renamed in one shot.
import { useState } from "react";

import { l10n } from "../l10n.ts";
import { leaf, parent, within } from "../lib/paths.ts";
import { renameWorkspaceFolder, useStore, type Workspace } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";
import styles from "./RenameFolderDialog.module.scss";

export function RenameFolderDialog(props: { workspace: Workspace; path: string; onClose: () => void; onDone: () => void }) {
  const home = useStore((s) => s.machine?.home ?? "");
  const [name, setName] = useState(leaf(props.path));
  const [project, setProject] = useState(true);
  // What did not follow a folder that moved: shown until closed, rather than closing at once.
  const [notFollowed, setNotFollowed] = useState<string[]>([]);
  const { refused, busy, attempt } = useAttempt(() => undefined);
  const typed = name.trim();
  const shown = (path: string) => (within(path, home) === path ? path : `~/${within(path, home)}`);
  const above = parent(props.path);
  const becomes = above ? `${above.replace(/[\\/]+$/, "")}/${typed}` : typed;
  const ready = typed !== "" && typed !== leaf(props.path) && !busy;
  const rename = () => {
    if (!ready) return;
    attempt(async () => {
      const left = await renameWorkspaceFolder(props.workspace.workspaceDir, props.path, typed, project ? typed : undefined);
      if (left.length === 0) props.onDone();
      else setNotFollowed(left);
    });
  };
  if (notFollowed.length > 0) {
    return (
      <Dialog title={l10n.wsRenameFolderTitle} onClose={props.onDone}>
        <div className={styles.body} data-field="rename-not-followed">
          <span className={styles.lead}>{l10n.wsRenameFolderPartly(shown(becomes))}</span>
          <ul className={styles.notFollowed}>
            {notFollowed.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
        <DialogActions>
          <Button variant="primary" data-action="rename-folder-close" onClick={props.onDone}>
            {l10n.close}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }
  return (
    <Dialog title={l10n.wsRenameFolderTitle} onClose={props.onClose}>
      <div className={styles.body}>
        <span className={styles.lead}>{l10n.wsRenameFolderLead(shown(props.path))}</span>
        <Field
          autoFocus
          data-field="folder-name"
          aria-label={l10n.wsRenameFolderName}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") rename();
          }}
        />
        {typed !== "" && <span className={styles.path}>{l10n.wsRenameFolderTo(shown(becomes))}</span>}
        {typed !== "" && (
          <Checkbox checked={project} onChange={setProject} data-action="rename-project-too">
            {l10n.wsRenameFolderProject(typed)}
          </Checkbox>
        )}
        <span className={styles.about}>{l10n.wsRenameFolderAbout}</span>
        {refused && <Refusal>{refused}</Refusal>}
      </div>
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" data-action="rename-folder" disabled={!ready} onClick={rename}>
          {l10n.wsRenameFolderConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
