import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import { readDeployLogs, type DeployLogs, type DeployRepo, type DeployTarget } from "../deploy.ts";
import styles from "./Deploy.module.scss";

/** How long Logs listens before it answers. */
const LOG_SECONDS = 10;

/**
 * Production asks first and says where it runs from: the main checkout, its
 * branch and commit, the steps, and uncommitted changes that would go too.
 * Deploy sends that branch and commit, so a checkout that moves since is
 * refused rather than shipped.
 */
export function ProductionDialog(props: { target: DeployTarget; repo: DeployRepo; onDeploy: (branch: string, commit: string) => Promise<unknown>; onClose: () => void }) {
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const plan = props.repo.production;
  const what = props.repo.detection?.project ?? props.repo.repo;
  const ready = !!plan && !plan.refusal && !!plan.branch && !!plan.commit;
  return (
    <Dialog title={l10n.deploy.productionTitle(what)} onClose={props.onClose}>
      <DialogBody>{l10n.deploy.productionBody}</DialogBody>
      {plan && (
        <dl className={styles.plan} data-production-plan>
          <dt>{l10n.deploy.from}</dt>
          <dd className={styles.mono}>{plan.dir}</dd>
          {plan.branch && (
            <>
              <dt>{l10n.deploy.branch}</dt>
              <dd className={styles.mono}>{plan.branch}</dd>
            </>
          )}
          {plan.commit && (
            <>
              <dt>{l10n.deploy.commitAt}</dt>
              <dd className={styles.mono}>{plan.commit.slice(0, 12)}</dd>
            </>
          )}
          {plan.steps.length > 0 && (
            <>
              <dt>{l10n.deploy.steps}</dt>
              <dd>
                <ol className={styles.steps}>
                  {plan.steps.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </dd>
            </>
          )}
        </dl>
      )}
      {plan?.dirty && <Refusal>{l10n.deploy.dirty}</Refusal>}
      {plan?.refusal && <Refusal>{plan.refusal}</Refusal>}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button
          variant="danger"
          disabled={busy || !ready}
          data-action="confirm-production"
          onClick={() => plan?.branch && plan.commit && attempt(() => props.onDeploy(plan.branch!, plan.commit!))}
        >
          {busy ? l10n.deploy.working : l10n.deploy.deploy}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The project's live logs, listened to for a few seconds at a time; the agents' deploy_logs reads the same lines. */
export function LogsDialog(props: { workspaceDir: string; target: DeployTarget; repo: DeployRepo; onClose: () => void }) {
  const [logs, setLogs] = useState<DeployLogs | null>(null);
  const [listening, setListening] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const project = props.repo.detection?.project ?? props.repo.repo;
  const { workspaceDir, target, repo } = props;

  const listen = useCallback(async () => {
    setListening(true);
    setRefused(null);
    try {
      setLogs(await readDeployLogs(workspaceDir, target.id, repo.dir, LOG_SECONDS));
    } catch (e) {
      setRefused((e as Error).message);
    } finally {
      setListening(false);
    }
  }, [workspaceDir, target.id, repo.dir]);

  useEffect(() => {
    void listen();
  }, [listen]);

  return (
    <Dialog wide title={l10n.deploy.logsTitle(project)} onClose={props.onClose}>
      {listening && <Note>{l10n.deploy.listening(LOG_SECONDS)}</Note>}
      {refused && <Refusal>{refused}</Refusal>}
      {logs && !listening && (
        <>
          {logs.error && <Refusal>{logs.error}</Refusal>}
          {logs.note && <Note>{logs.note}</Note>}
          {logs.lines.length === 0 && !logs.error ? <Note>{l10n.deploy.noLines}</Note> : <pre className={styles.logs} data-deploy-logs>{logs.lines.join("\n")}</pre>}
        </>
      )}
      <DialogActions>
        <Button disabled={listening} data-action="listen-again" onClick={() => void listen()}>
          <RefreshCw size={13} />
          {l10n.deploy.listenAgain}
        </Button>
        <Button variant="primary" onClick={props.onClose}>
          {l10n.deploy.close}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** A secret or environment variable for the project; the value goes to the CLI and is not kept here. */
export function SecretDialog(props: { target: DeployTarget; repo: DeployRepo; onSet: (name: string, value: string, scope?: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const scopes = props.target.secretScopes;
  const [scope, setScope] = useState(scopes[0] ?? "");
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const named = /^[A-Za-z0-9_]+$/.test(name.trim());
  const set = () => named && value && attempt(() => props.onSet(name.trim(), value, scope || undefined));
  return (
    <Dialog title={l10n.deploy.secretTitle(props.repo.detection?.project ?? props.repo.repo)} onClose={props.onClose}>
      <DialogBody>{l10n.deploy.secretBody}</DialogBody>
      <Field value={name} autoFocus placeholder={l10n.deploy.secretName} data-field="secret-name" onChange={(e) => setName(e.target.value)} />
      <Field type="password" value={value} placeholder={l10n.deploy.secretValue} data-field="secret-value" autoComplete="off" onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Enter" && set()} />
      {scopes.length > 0 && (
        <div className={styles.scope}>
          <span>{l10n.deploy.secretScope}</span>
          <Select label={l10n.deploy.secretScope} value={scope} options={scopes.map((s) => ({ value: s, label: s }))} onChange={setScope} />
        </div>
      )}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={busy || !named || !value} data-action="set-secret" onClick={set}>
          {l10n.deploy.secretSet}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
