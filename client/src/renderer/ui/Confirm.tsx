import { l10n } from "../l10n.ts";
import { Button } from "./Button.tsx";
import { Dialog, DialogActions, DialogBody } from "./Dialog.tsx";
import { Refusal } from "./Text.tsx";
import { useAttempt } from "./useAttempt.ts";

/** A question before something that cannot be taken back, or that leaves this machine. */
export function Confirm(props: {
  title: string;
  body: string;
  action: string;
  /** The way out, when Cancel does not say it. */
  cancel?: string;
  danger?: boolean;
  /** The action takes the keys as it opens, for a question asked from the keyboard: Enter says yes, Escape no. */
  autoFocus?: boolean;
  onConfirm: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { refused, busy, attempt } = useAttempt(props.onClose);
  return (
    <Dialog title={props.title} onClose={props.onClose}>
      <DialogBody>{props.body}</DialogBody>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{props.cancel ?? l10n.cancel}</Button>
        <Button variant={props.danger ? "danger" : "primary"} disabled={busy} autoFocus={props.autoFocus} data-action="confirm" onClick={() => attempt(props.onConfirm)}>
          {props.action}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
