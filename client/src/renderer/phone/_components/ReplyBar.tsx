import { ArrowUp, Square } from "lucide-react";
import { useState, type FormEvent } from "react";

import { phoneWords as t } from "../../l10n.ts";
import styles from "./ReplyBar.module.scss";

/** The reply, and Stop while a turn runs. A reply sent then waits for the turn to end. */
export function ReplyBar(props: { working: boolean; away: boolean; onSend: (text: string) => Promise<boolean>; onStop: () => Promise<boolean> }) {
  const [words, setWords] = useState("");
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const slash = words.trimStart().startsWith("/");
  const ready = words.trim() !== "" && !slash && !sending && !props.away;
  const send = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSending(true);
    // A reply that did not go stays to be sent again.
    if (await props.onSend(words)) setWords("");
    setSending(false);
  };
  const stop = async () => {
    setStopping(true);
    await props.onStop();
    setStopping(false);
  };
  const note = slash ? t.slashNote : props.working && words.trim() !== "" ? t.sendNote : null;
  return (
    <form className={styles.bar} onSubmit={(e) => void send(e)}>
      {note && <p>{note}</p>}
      <textarea rows={1} value={words} readOnly={sending} placeholder={t.replyPlaceholder} aria-label={t.replyLabel} enterKeyHint="enter" onChange={(e) => setWords(e.target.value)} />
      {props.working && (
        <button type="button" className={styles.stop} disabled={stopping || props.away} aria-label={stopping ? t.stopping : t.stop} title={t.stop} data-action="stop" onClick={() => void stop()}>
          <Square size={16} fill="currentColor" />
        </button>
      )}
      <button className={styles.send} disabled={!ready} aria-label={t.send} title={t.send} data-action="send">
        <ArrowUp size={22} />
      </button>
    </form>
  );
}
