// What starts a webhook automation, inside its dialog: the address to POST to
// and whether it is listening, its secret (shown the once it is made), and
// what came in lately.
import { KeyRound, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";

import type { TeammateWebhookReply, WebhookDelivery } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { cx } from "../../ui/cx.ts";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Refusal } from "../../ui/Text.tsx";
import styles from "./WebhookPanel.module.scss";

/** How a webhook automation is read, and given a new secret. */
export type WebhookActions = {
  read: (automationId: string) => Promise<TeammateWebhookReply>;
  replace: (automationId: string) => Promise<TeammateWebhookReply>;
};

/** How often the deliveries are read again while the dialog is open. */
const READ_MS = 5_000;

/** That nobody is asked before a tool runs, on an automation an outside sender starts. */
export function WebhookWarning() {
  return (
    <p className={styles.warning} role="note" data-webhook-warning>
      <TriangleAlert size={14} aria-hidden />
      <span>{l10n.automation.webhook.fullAccess}</span>
    </p>
  );
}

function Copied(props: { label: string; value: string; copy: string; name: string }) {
  return (
    <div className={styles.field}>
      <Eyebrow>{props.label}</Eyebrow>
      <div className={styles.value} data-webhook={props.name}>
        <code>{props.value}</code>
        <CopyButton text={props.value} label={props.copy} />
      </div>
    </div>
  );
}

function Delivery({ line, now }: { line: WebhookDelivery; now: number }) {
  const w = l10n.automation.webhook;
  const refused = !["waiting", "started"].includes(line.outcome);
  return (
    <li className={styles.delivery}>
      <span className={cx(refused && styles.refused)}>{w.outcomes[line.outcome]}</span>
      {line.times && <span className={styles.quiet}>{w.times(line.times)}</span>}
      {line.event && <span className={styles.quiet}>{line.event}</span>}
      <time className={styles.quiet} title={new Date(line.atMs).toLocaleString()}>
        {ago(new Date(line.atMs).toISOString(), now)}
      </time>
    </li>
  );
}

export function WebhookPanel(props: {
  automationId: string;
  actions: WebhookActions;
  /** The answer that made its secret, when it was made just now. */
  made?: TeammateWebhookReply;
}) {
  const w = l10n.automation.webhook;
  const { automationId, actions } = props;
  const [hook, setHook] = useState<TeammateWebhookReply | null>(props.made ?? null);
  const [secret, setSecret] = useState(props.made?.secret);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    let open = true;
    const read = () =>
      actions.read(automationId).then(
        (next) => open && setHook(next),
        (e: Error) => open && setRefused(e.message),
      );
    void read();
    const clock = setInterval(() => void read(), READ_MS);
    return () => {
      open = false;
      clearInterval(clock);
    };
  }, [automationId, actions]);

  const replace = async () => {
    setBusy(true);
    try {
      const next = await actions.replace(automationId);
      setHook(next);
      setSecret(next.secret);
      setRefused(null);
      setConfirming(false);
    } catch (e) {
      setRefused((e as Error).message);
    }
    setBusy(false);
  };

  if (!hook) return refused ? <Refusal>{refused}</Refusal> : null;
  return (
    <div className={styles.panel} data-panel="webhook">
      <p className={styles.state} data-webhook-state={hook.state}>
        {w.states[hook.state]}
      </p>
      {hook.address && <Copied name="address" label={w.address} value={hook.address} copy={w.copyAddress} />}
      {secret && (
        <>
          <Copied name="secret" label={w.secret} value={secret} copy={w.copySecret} />
          <p className={styles.once}>{w.once}</p>
        </>
      )}
      <p className={styles.hint}>{w.how}</p>
      {!secret && (
        <div>
          {confirming ? (
            <Button variant="danger" data-action="confirm-replace-secret" disabled={busy} onClick={() => void replace()}>
              {w.replaceConfirm}
            </Button>
          ) : (
            <Button data-action="replace-secret" disabled={busy} onClick={() => (hook.state === "noSecret" ? void replace() : setConfirming(true))}>
              <KeyRound size={14} />
              {hook.state === "noSecret" ? w.make : w.replace}
            </Button>
          )}
        </div>
      )}
      <div className={styles.field}>
        <Eyebrow>{w.deliveries}</Eyebrow>
        {hook.deliveries.length === 0 ? (
          <p className={styles.hint}>{w.noDeliveries}</p>
        ) : (
          <ul className={styles.deliveries} data-webhook-deliveries>
            {hook.deliveries.map((line) => (
              <Delivery key={line.id ?? `${line.outcome}:${line.atMs}`} line={line} now={Date.now()} />
            ))}
          </ul>
        )}
      </div>
      {refused && <Refusal>{refused}</Refusal>}
    </div>
  );
}
