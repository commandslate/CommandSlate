import { l10n } from "../../l10n.ts";
import { removeTeammate } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";

/** Asks before a teammate (the open one unless [teammateId] names another) leaves the team, and says what stays. */
export function RemoveTeammate(props: { name: string; teammateId?: string; workspaceDir?: string; onClose: () => void }) {
  const { refused, busy, attempt } = useAttempt(props.onClose);
  return (
    <Dialog title={l10n.teamRemoveTitle(props.name)} onClose={props.onClose}>
      <DialogBody>{l10n.teamRemoveBody}</DialogBody>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="danger" disabled={busy} data-action="confirm-remove-teammate" onClick={() => attempt(() => removeTeammate(props.teammateId, props.workspaceDir))}>
          {l10n.remove}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
