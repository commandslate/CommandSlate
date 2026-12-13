import { l10n } from "../l10n.ts";
import { removeWorkspace, type Workspace } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../ui/Dialog.tsx";
import { Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";

/** Confirms taking a workspace off the list; its folders are left as they are. */
export function RemoveWorkspaceDialog(props: { workspace: Workspace; onClose: () => void }) {
  const { refused, busy, attempt } = useAttempt(props.onClose);
  return (
    <Dialog title={l10n.removeWorkspaceTitle(props.workspace.label)} onClose={props.onClose}>
      <DialogBody>{l10n.removeWorkspaceBody}</DialogBody>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="danger" disabled={busy} onClick={() => attempt(() => removeWorkspace(props.workspace.workspaceDir))}>
          {l10n.remove}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
