import { useMemo, useState } from "react";

import type { ChatMessage, ThreadRef } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { selectThread, useStore } from "../../store.ts";
import { isImage, parseTurn } from "../_lib/attachments.ts";
import { picturesOf, type Picture } from "../_lib/images.ts";
import { usePendingSend } from "../_lib/pendingContext.ts";
import type { PendingSend } from "../_lib/pendingSends.ts";
import { parseQuoted } from "../_lib/quotes.ts";
import { ChatImageGallery } from "./ChatImageGallery.tsx";
import { FileChips } from "./FileChips.tsx";
import { ForkAction } from "./ForkAction.tsx";
import { MessageActions } from "./MessageActions.tsx";
import { useMessageMenu } from "./MessageMenu.tsx";
import { QuoteCards } from "./QuoteCards.tsx";
import { RewindAction } from "./RewindAction.tsx";
import { ThreadChips } from "./ThreadChips.tsx";
import styles from "./UserMessage.module.scss";

/** How many lines of a long message show before "Show more". */
const FOLD_AFTER_LINES = 14;

/**
 * A turn's pictures and its other files. The engine names a sent turn's
 * pictures (img1) with their real paths, which its text has cut to the leaf;
 * a send not in the transcript yet has the paths it went with. Without
 * either (an engine before img1) every file is a chip.
 */
function attached(message: ChatMessage, sending: string[] | null, parsed: string[]): { images: Picture[]; files: string[] } {
  if (sending) return { images: picturesOf(sending), files: sending.filter((f) => !isImage(f)) };
  if (!message.images) return { images: [], files: parsed };
  return { images: message.images, files: parsed.filter((f) => !isImage(f)) };
}

/** `code` on one line, as the operator typed it to mean code. */
const INLINE_CODE = /`([^`\n]+)`/g;

/** The operator's words as typed, with `code` set in mono; nothing else is read as markdown. */
function Spans(props: { text: string }) {
  const parts = props.text.split(INLINE_CODE);
  if (parts.length === 1) return <>{props.text}</>;
  return <>{parts.map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : part))}</>;
}

/** The other threads a sent message referred to: a chip each, opening its thread while the space still has it. A side chat's question shows them too. */
export function ReferredThreads(props: { refs: ThreadRef[] }) {
  const threads = useStore((s) => s.threads);
  return <ThreadChips refs={props.refs} align="right" onOpen={selectThread} canOpen={(id) => threads.some((t) => t.id === id)} />;
}

/** What the operator said: a bubble at the right, with the quotes it carried, its pictures, files and the threads it referred to under it. A long paste folds. */
export function UserMessage(props: { message: ChatMessage }) {
  const { at } = props.message;
  const pending = usePendingSend(props.message.id);
  const parsed = useMemo(() => parseTurn(props.message.text), [props.message.text]);
  // The quotes it carried are in its text, after its words.
  const { text, quotes } = useMemo(() => parseQuoted(parsed.text), [parsed.text]);
  const { images, files } = useMemo(() => attached(props.message, pending?.send.files ?? null, parsed.files), [props.message, pending, parsed.files]);
  const long = text.split("\n").length > FOLD_AFTER_LINES || text.length > 1600;
  const [open, setOpen] = useState(false);
  const refs = props.message.threadRefs;
  const { onContextMenu, menu } = useMessageMenu({ id: props.message.id, text, turnId: pending ? undefined : props.message.turnId, role: "user" });
  return (
    <div className={styles.row} data-message="user" data-send={pending?.send.state}>
      {text && (
        <div className={styles.bubble} data-folded={long && !open} data-unsent={pending?.send.state === "failed"} onContextMenu={onContextMenu}>
          <Spans text={text} />
        </div>
      )}
      {menu}
      {long && (
        <button className={styles.more} onClick={() => setOpen(!open)}>
          {open ? l10n.showLess : l10n.showMore}
        </button>
      )}
      {quotes.length > 0 && (
        <div className={styles.quotes} data-first={!text}>
          <QuoteCards quotes={quotes} />
        </div>
      )}
      {images.length > 0 && (
        <div className={styles.files} data-first={!text && quotes.length === 0}>
          <ChatImageGallery images={images} align="right" />
        </div>
      )}
      {files.length > 0 && (
        <div className={styles.files} data-first={!text && quotes.length === 0 && images.length === 0}>
          <FileChips files={files} align="right" />
        </div>
      )}
      {refs && refs.length > 0 && (
        <div className={styles.files} data-first={!text && quotes.length === 0 && images.length === 0 && files.length === 0}>
          <ReferredThreads refs={refs} />
        </div>
      )}
      {pending ? (
        <SendState send={pending.send} onRetry={pending.retry} onEdit={pending.edit} />
      ) : (
        <MessageActions id={props.message.id} text={text} at={at} align="right">
          {props.message.turnId && <RewindAction turnId={props.message.turnId} checkpoint={props.message.checkpoint ?? false} />}
          {props.message.turnId && <ForkAction turnId={props.message.turnId} />}
        </MessageActions>
      )}
    </div>
  );
}

/**
 * The one quiet line under a bubble the transcript does not show yet:
 * "Waking…" while the agent starts (only once a fast wake would be over, so
 * it never flashes), nothing while it is on its way, and "Not sent" with
 * why, Retry and Edit when the launch failed.
 */
export function SendState(props: { send: PendingSend; onRetry?: () => void; onEdit?: () => void }) {
  const { send } = props;
  if (send.state === "waking") {
    return (
      <div className={styles.state} data-state="waking" role="status">
        {l10n.wake.waking}
      </div>
    );
  }
  if (send.state !== "failed") return null;
  return (
    <div className={styles.state} data-state="failed" role="alert">
      <span className={styles.notSent}>{l10n.wake.notSent}</span>
      {send.reason && <span className={styles.reason}>{send.reason}</span>}
      {props.onRetry && (
        <button className={styles.act} data-action="retry-send" onClick={props.onRetry}>
          {l10n.wake.retry}
        </button>
      )}
      {props.onEdit && (
        <button className={styles.act} data-action="edit-send" onClick={props.onEdit}>
          {l10n.wake.edit}
        </button>
      )}
    </div>
  );
}
