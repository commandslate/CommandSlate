import { l10n } from "../../l10n.ts";
import { showSettings, type ShipPlan } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import styles from "./CliSetupDialog.module.scss";

/**
 * The host's own CLI opens the request, so it has to be installed and
 * signed in. The operator runs the command themselves; nothing here signs in.
 */
export function CliSetupDialog(props: { setup: NonNullable<ShipPlan["setup"]>; hostName?: string; onCheckAgain: () => void; onClose: () => void }) {
  const { setup, hostName } = props;
  // A thread on another computer opens its request with that computer's CLI: signing in here changes nothing there.
  const said = hostName
    ? setup.problem === "missing"
      ? l10n.prSetupMissingOn(setup.cli, hostName)
      : l10n.prSetupSignedOutOn(setup.cli, hostName)
    : setup.problem === "missing"
      ? l10n.prSetupMissing(setup.cli)
      : l10n.prSetupSignedOut(setup.cli);
  return (
    <Dialog title={hostName ? l10n.prSetupTitleOn(setup.cli, hostName) : l10n.prSetupTitle(setup.cli)} onClose={props.onClose}>
      <DialogBody>{said}</DialogBody>
      <div className={styles.command}>
        <code className={styles.text}>{setup.loginCommand}</code>
        <CopyButton text={setup.loginCommand} />
      </div>
      {setup.detail && <DialogBody>{setup.detail}</DialogBody>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.close}</Button>
        {hostName && (
          <Button
            data-action="open-host-sign-ins"
            onClick={() => {
              props.onClose();
              showSettings(true, "connections");
            }}
          >
            {l10n.prSetupOpenConnections}
          </Button>
        )}
        <Button
          variant="primary"
          data-action="check-again"
          onClick={() => {
            props.onCheckAgain();
            props.onClose();
          }}
        >
          {l10n.prSetupDone}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
