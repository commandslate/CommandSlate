// Asked as a thread with no project, and files of its own, leaves for a project
// (home1): its files move into the project as a git repo, or stay where they are
// and the thread is pointed at them. Closing it moves nothing.
import { l10n } from "../../l10n.ts";
import { answerMovingFiles, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";

export function MoveFilesDialog() {
  const asked = useStore((s) => s.movingFiles);
  if (!asked) return null;
  const words = l10n.projectless;
  return (
    <Dialog title={words.filesTitle(asked.project)} onClose={() => void answerMovingFiles(null)}>
      <DialogBody>{words.filesLead(asked.title, asked.project)}</DialogBody>
      <DialogActions>
        <Button onClick={() => void answerMovingFiles(null)}>{l10n.cancel}</Button>
        <Button data-action="files-reference" onClick={() => void answerMovingFiles("reference")}>
          {words.filesReference}
        </Button>
        <Button variant="primary" autoFocus data-action="files-move" onClick={() => void answerMovingFiles("move")}>
          {words.filesMove}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
