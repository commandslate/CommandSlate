// New project: a name and Create, or a folder already on this computer. The project opens on its hub,
// where the first request is typed and more folders are added. The sidebar's +
// hangs the box off itself; the palette, the menu and the first run show it
// in a small dialog.
import { FolderOpen } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { l10n } from "../l10n.ts";
import { askForFolder, canLinkFolders, createProject, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";
import styles from "./NewProject.module.scss";

const t = l10n.newProjectBox;

export function NewProjectBox(props: { /** Once the project is open, or the folder dialog is asked for. */ onMade: () => void }) {
  const [name, setName] = useState("");
  const { refused, busy, attempt } = useAttempt(props.onMade);
  const opens = useStore(canLinkFolders);
  const field = useRef<HTMLInputElement>(null);
  // A menu places itself hidden first, and what is hidden cannot take the focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => field.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  const create = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && !busy) attempt(() => createProject(name));
  };
  return (
    <form className={styles.box} onSubmit={create}>
      <div className={styles.line}>
        <Field ref={field} className={styles.name} data-field="project-name" aria-label={t.name} placeholder={t.name} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="primary" data-action="space-create" disabled={!name.trim() || busy}>
          {busy ? t.creating : t.create}
        </Button>
      </div>
      {opens && (
        <Button
          variant="quiet"
          className={styles.open}
          title={t.openWhy}
          data-action="space-open-folder"
          disabled={busy}
          onClick={() => {
            props.onMade();
            askForFolder(name);
          }}
        >
          <FolderOpen size={14} />
          {t.open}
        </Button>
      )}
      {refused && <Refusal>{refused}</Refusal>}
    </form>
  );
}

export function NewProjectDialog(props: { onClose: () => void; /** Once the project is open; closing by default. */ onMade?: () => void }) {
  return (
    <Dialog className={styles.dialog} title={l10n.newWorkspace} onClose={props.onClose}>
      <NewProjectBox onMade={props.onMade ?? props.onClose} />
    </Dialog>
  );
}
