// When to bring a thread back (shelf1): the usual times, each snoozing at a
// press, or any time picked. Opened from a thread's menu and the palette.
import { AlarmClock } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { fieldTime, MAX_SNOOZE_DAYS, snoozePresets } from "../../lib/snoozeTimes.ts";
import { closeSnoozeAsk, snoozeThread, threadById, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { nestThreads, subtreeOf } from "../threadGroups.ts";
import { topThreadOf } from "../shelves.ts";
import styles from "./SnoozeDialog.module.scss";

export function SnoozeDialog(props: { title: string; subThreads: number; onSnooze: (until: number) => void; onClose: () => void }) {
  const [presets] = useState(() => snoozePresets());
  const [picked, setPicked] = useState(() => fieldTime(presets[0]!.until));
  // A field's value is the wall clock here; read as such, it is one moment wherever the computer goes next.
  const until = new Date(picked).getTime();
  const now = Date.now();
  const valid = until > now && until < now + MAX_SNOOZE_DAYS * 86_400_000;
  const words = l10n.shelf;
  return (
    <Dialog title={words.dialogTitle(props.title)} onClose={props.onClose}>
      <DialogBody>
        {words.dialogLead} {props.subThreads > 0 && words.dialogGroup(props.subThreads)}
      </DialogBody>
      <div className={styles.presets}>
        {presets.map((p, i) => (
          <button key={p.id} type="button" className={styles.preset} autoFocus={i === 0} data-snooze={p.id} onClick={() => props.onSnooze(p.until)}>
            <AlarmClock size={14} />
            <span>{p.label}</span>
            <span className={styles.when}>{p.when}</span>
          </button>
        ))}
      </div>
      <form
        id="snooze"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) props.onSnooze(until);
        }}
      >
        <label className={styles.pick}>
          <span>{words.dialogPick}</span>
          <Field
            type="datetime-local"
            value={picked}
            min={fieldTime(now)}
            max={fieldTime(now + (MAX_SNOOZE_DAYS - 1) * 86_400_000)}
            aria-invalid={!valid}
            aria-describedby={valid ? undefined : "snooze-past"}
            data-field="snooze-until"
            onChange={(e) => setPicked(e.target.value)}
          />
        </label>
        {!valid && (
          <p id="snooze-past" className={styles.past}>
            {words.dialogPast}
          </p>
        )}
      </form>
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" type="submit" form="snooze" disabled={!valid} data-action="confirm-snooze">
          {words.dialogConfirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The dialog over the thread askSnooze named, about the whole group it is in. */
export function SnoozeQuestion() {
  const asked = useStore((s) => s.snoozing);
  const threads = useStore((s) => (!asked ? undefined : asked.workspaceDir === s.workspaceDir ? s.threads : s.spaceThreads[asked.workspaceDir]));
  const thread = asked && threads && threadById(threads, asked.threadId);
  if (!asked || !threads || !thread) return null;
  const top = topThreadOf(thread, threads);
  return (
    <SnoozeDialog
      title={top.title || l10n.untitled}
      subThreads={subtreeOf(top.id, nestThreads(threads).subThreads).length}
      onSnooze={(until) => (closeSnoozeAsk(), void snoozeThread(top.id, until, asked.workspaceDir))}
      onClose={closeSnoozeAsk}
    />
  );
}
