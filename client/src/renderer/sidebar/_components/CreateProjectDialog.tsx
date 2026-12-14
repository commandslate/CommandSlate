// Create project from thread (home1): the name comes filled in from the thread,
// then from the quick model's best guess until the operator types their own, and
// a thread with files of its own is asked whether they go into the project.
import { l10n } from "../../l10n.ts";
import { answerCreatingProject, editCreatingProject, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import styles from "./CreateProjectDialog.module.scss";

const t = l10n.projectless;

export function CreateProjectDialog() {
  const open = useStore((s) => s.creatingProject);
  if (!open) return null;
  const ready = open.name.trim() !== "";
  return (
    <Dialog title={t.createTitle} onClose={() => void answerCreatingProject(false)}>
      <DialogBody>
        <div className={styles.body}>
          <span className={styles.lead}>{t.createLead(open.title)}</span>
          <input
            autoFocus
            className={styles.name}
            data-field="project-name"
            aria-label={t.createNameLabel}
            value={open.name}
            onChange={(e) => editCreatingProject({ name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && ready) void answerCreatingProject(true);
            }}
          />
          <div className={styles.suggestions} aria-label={t.createSuggestions} aria-busy={open.names === null}>
            {open.names === null ? (
              <span className={styles.thinking}>{t.createSuggesting}</span>
            ) : (
              open.names.map((name) => (
                <button key={name} className={styles.chip} data-action="pick-project-name" aria-pressed={name === open.name.trim()} onClick={() => editCreatingProject({ name })}>
                  {name}
                </button>
              ))
            )}
          </div>
          {open.files !== null && (
            <div className={styles.files}>
              <Checkbox checked={open.files} onChange={(files) => editCreatingProject({ files })} data-action="move-files">
                {t.createFiles}
              </Checkbox>
              {!open.files && <span className={styles.about}>{t.createFilesAbout}</span>}
            </div>
          )}
        </div>
      </DialogBody>
      <DialogActions>
        <Button onClick={() => void answerCreatingProject(false)}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={!ready} data-action="create-project" onClick={() => void answerCreatingProject(true)}>
          {t.createConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
