// Makes or changes one of a bot's automations: its name, what it asks, and
// when it runs - on a schedule, by a cron line, when something happens, or on a webhook -
// with the schedule read back in words as it is set.
import { CalendarClock, Clock, Trash2, Webhook, Zap } from "lucide-react";
import { useState } from "react";

import type { Automation, TeammateWebhookReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { cx } from "../../ui/cx.ts";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { Refusal, Spacer } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { DAYS, draftOf, EVENTS, EVERY, problem, whenOf, type AutomationDraft, type WhenKind } from "../_lib/automationDraft.ts";
import { whenWords } from "../_lib/homeLanes.ts";
import styles from "./AutomationDialog.module.scss";
import { WebhookPanel, WebhookWarning, type WebhookActions } from "./WebhookPanel.tsx";

/** The note on a mod's ask as plain text, for the clipboard. */
function modExplainText(): string {
  const m = l10n.automation.modExplain;
  return [m.title, m.body, "", `${m.ideasLabel}:`, ...m.ideas.map((idea) => `- ${idea}`), "", `${m.howLabel}:`, m.how].join("\n");
}

const KINDS: { kind: WhenKind; icon: typeof Clock }[] = [
  { kind: "schedule", icon: CalendarClock },
  { kind: "cron", icon: Clock },
  { kind: "event", icon: Zap },
  { kind: "webhook", icon: Webhook },
];

export function AutomationDialog(props: {
  /** The one it edits; absent for a new one. */
  automation?: Automation;
  /** Saves it and answers its id. */
  onSave: (draft: AutomationDraft) => Promise<string>;
  /** On an engine that takes webhooks (thook1); absent, the kind is not offered. */
  webhooks?: WebhookActions;
  /** The bot's tools run without asking, which a webhook automation warns of. */
  unasked?: boolean;
  onDelete?: () => Promise<void>;
  onClose: () => void;
}) {
  const a = l10n.automation;
  const [draft, setDraft] = useState(() => draftOf(props.automation));
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  // Its secret, made as a webhook automation is first saved: the dialog stays to show it.
  const [made, setMade] = useState<TeammateWebhookReply | null>(null);
  const webhooks = props.webhooks;
  const saved = props.automation && draftOf(props.automation).kind === "webhook" ? props.automation.id : null;
  const change = (patch: Partial<AutomationDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const wrong = problem(draft);
  // Words for the schedule as set, once it reads as one.
  const preview = wrong && wrong !== a.needsName && wrong !== a.needsPrompt ? null : whenWords(whenOf(draft));

  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      props.onClose();
    } catch (e) {
      setRefused((e as Error).message);
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setRefused(null);
    try {
      const id = await props.onSave(draft);
      if (draft.kind !== "webhook" || saved || !webhooks) return props.onClose();
      // Saved already, should the secret be refused: the next save changes this one.
      change({ id });
      setMade(await webhooks.replace(id));
    } catch (e) {
      setRefused((e as Error).message);
    }
    setBusy(false);
  };

  if (made && webhooks) {
    return (
      <Dialog title={draft.name.trim()} onClose={props.onClose} wide>
        <div className={styles.form} data-panel="automation-dialog">
          <WebhookPanel automationId={made.automationId} actions={webhooks} made={made} />
        </div>
        <DialogActions>
          <Spacer />
          <Button variant="primary" data-action="webhook-done" onClick={props.onClose}>
            {a.done}
          </Button>
        </DialogActions>
      </Dialog>
    );
  }

  return (
    <Dialog title={props.automation ? a.editTitle : a.newTitle} onClose={props.onClose} wide>
      <div className={styles.form} data-panel="automation-dialog">
        <label className={styles.field}>
          <Eyebrow>{a.name}</Eyebrow>
          <Field value={draft.name} placeholder={a.namePlaceholder} data-action="automation-name" autoFocus onChange={(e) => change({ name: e.target.value })} />
        </label>
        <label className={styles.field}>
          <Eyebrow>{a.prompt}</Eyebrow>
          <TextArea value={draft.prompt} rows={4} placeholder={a.promptPlaceholder} data-action="automation-prompt" onChange={(e) => change({ prompt: e.target.value })} />
        </label>

        <div className={styles.field}>
          <Eyebrow>{a.when}</Eyebrow>
          <div className={styles.kinds} role="radiogroup" aria-label={a.when}>
            {KINDS.filter(({ kind }) => kind !== "webhook" || webhooks || saved).map(({ kind, icon: Icon }) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={draft.kind === kind}
                className={cx(styles.kind, draft.kind === kind && styles.picked)}
                data-kind={kind}
                onClick={() => change({ kind })}
              >
                <Icon size={14} aria-hidden />
                {a.kinds[kind]}
              </button>
            ))}
          </div>

          <div className={styles.when}>
            {draft.kind === "schedule" && (
              <div className={styles.row}>
                <Select label={a.when} value={draft.every} options={EVERY.map((e) => ({ value: e, label: a.every[e]! }))} onChange={(every) => change({ every })} />
                {draft.every === "weekly" && <Select label={a.day} value={draft.day} options={DAYS.map((d) => ({ value: d, label: a.days[d]! }))} onChange={(day) => change({ day })} />}
                {draft.every === "hourly" ? (
                  <label className={styles.inline}>
                    <span>{a.minute}</span>
                    <Field className={styles.minute} type="number" min={0} max={59} value={draft.minute} aria-label={a.minute} onChange={(e) => change({ minute: e.target.value })} />
                  </label>
                ) : (
                  <label className={styles.inline}>
                    <span>{a.at}</span>
                    <Field className={styles.time} type="time" value={draft.at} aria-label={a.at} data-action="automation-at" onChange={(e) => change({ at: e.target.value })} />
                  </label>
                )}
              </div>
            )}
            {draft.kind === "cron" && (
              <>
                <Field className={styles.cron} value={draft.cron} placeholder={a.cronPlaceholder} aria-label={a.kinds.cron} spellCheck={false} onChange={(e) => change({ cron: e.target.value })} />
                <p className={styles.hint}>{a.cronHint}</p>
              </>
            )}
            {draft.kind === "webhook" && (
              <>
                {props.unasked && <WebhookWarning />}
                {saved && webhooks ? <WebhookPanel automationId={saved} actions={webhooks} /> : <p className={styles.hint}>{a.webhook.about}</p>}
                <p className={styles.hint}>{a.webhook.untrusted}</p>
              </>
            )}
            {draft.kind === "event" && (
              <>
                <Select label={a.event} value={draft.on} options={EVENTS.map((e) => ({ value: e, label: l10n.home.events[e] ?? e }))} onChange={(on) => change({ on })} />
                {draft.on === "file.changed" && (
                  <label className={styles.field}>
                    <Field value={draft.path} placeholder={a.pathPlaceholder} aria-label={a.path} spellCheck={false} onChange={(e) => change({ path: e.target.value })} />
                    <span className={styles.hint}>{a.pathHint}</span>
                  </label>
                )}
                {draft.on === "bot.trigger" && (
                  <label className={styles.field}>
                    <Field value={draft.source} placeholder={a.sourcePlaceholder} aria-label={a.source} spellCheck={false} onChange={(e) => change({ source: e.target.value })} />
                    <span className={styles.hint}>{a.sourceHint}</span>
                  </label>
                )}
                {draft.on === "bot.trigger" && (
                  <aside className={styles.explain} data-mod-explain>
                    <div className={styles.explainHead}>
                      <strong>{a.modExplain.title}</strong>
                      <CopyButton text={modExplainText} label={a.modExplain.copy} />
                    </div>
                    <p>{a.modExplain.body}</p>
                    <span className={styles.explainLabel}>{a.modExplain.ideasLabel}</span>
                    <ul>
                      {a.modExplain.ideas.map((idea) => (
                        <li key={idea}>{idea}</li>
                      ))}
                    </ul>
                    <span className={styles.explainLabel}>{a.modExplain.howLabel}</span>
                    <p>{a.modExplain.how}</p>
                  </aside>
                )}
              </>
            )}
          </div>
          {preview && (
            <p className={styles.preview} data-automation-preview>
              {a.preview(preview)}
            </p>
          )}
        </div>
        {refused && <Refusal>{refused}</Refusal>}
      </div>
      <DialogActions>
        {props.onDelete &&
          (confirming ? (
            <Button variant="danger" data-action="confirm-delete-automation" disabled={busy} onClick={() => void act(props.onDelete!)}>
              {a.removeConfirm}
            </Button>
          ) : (
            <Button variant="quiet" data-action="delete-automation" disabled={busy} onClick={() => setConfirming(true)}>
              <Trash2 size={14} />
              {a.remove}
            </Button>
          ))}
        <Spacer />
        {wrong && draft.name.trim() && <span className={styles.wrong}>{wrong}</span>}
        <Button onClick={props.onClose}>{a.cancel}</Button>
        <Button variant="primary" data-action="save-automation" disabled={busy || wrong !== null} onClick={() => void save()}>
          {draft.kind === "webhook" && !saved ? a.createWebhook : props.automation ? a.save : a.create}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
