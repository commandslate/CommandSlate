import { l10n } from "../../l10n.ts";
import { answerFolderTrust, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import styles from "./FolderTrustQuestion.module.scss";

/**
 * "Do you trust this folder?": for the first folder waiting on an answer.
 * The full path and the settings files found are shown, since they are what
 * the operator checks before saying yes. Closing it records nothing.
 */
export function FolderTrustQuestion() {
  const question = useStore((s) => s.trustQuestions[0]);
  if (!question) return null;
  const { path, settingsFiles, environmentId, hostName } = question;
  // A folder on another computer: asked here, kept there.
  return (
    <TrustDialog
      path={path}
      settingsFiles={settingsFiles}
      where={hostName ? l10n.environments.trustOnHost(hostName) : undefined}
      answer={(trusted) => void answerFolderTrust(path, trusted, environmentId).catch(() => undefined)}
    />
  );
}

function TrustDialog(props: { path: string; settingsFiles: string[]; where?: string; answer: (trusted: boolean | null) => void }) {
  const { path, settingsFiles, answer } = props;
  const p = l10n.prefs;
  return (
    <Dialog title={p.trustDialogTitle} onClose={() => answer(null)}>
      <div className={styles.body} data-folder-trust={path}>
        <div className={styles.path}>{path}</div>
        {props.where && <p data-trust-where="">{props.where}</p>}
        <p>{settingsFiles.length === 0 ? p.trustDialogNoSettings : p.trustDialogHasSettings}</p>
        {settingsFiles.length > 0 && (
          <ul className={styles.files}>
            {settingsFiles.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        )}
        <p>{p.trustDialogTrustIf}</p>
        <p>{p.trustDialogDontTrustIf}</p>
        <p className={styles.later}>{p.trustDialogChangeLater}</p>
      </div>
      <DialogActions>
        <Button variant="quiet" data-action="dont-trust" onClick={() => answer(false)}>
          {p.trustDialogDontTrust}
        </Button>
        <Button variant="primary" data-action="trust" onClick={() => answer(true)}>
          {p.trustDialogTrust}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
