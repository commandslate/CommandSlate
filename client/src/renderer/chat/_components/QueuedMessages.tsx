// The box above the composer that holds messages sent while the agent was
// replying. A held message
// can be dragged into another order, edited in place, removed, or sent into
// the running reply; the first one goes when the reply ends.
import { GripVertical, MessageSquare, Paperclip, Pencil, SendHorizontal, X } from "lucide-react";
import { useEffect, useImperativeHandle, useRef, useState, type DragEvent, type KeyboardEvent, type Ref } from "react";

import { l10n } from "../../l10n.ts";
import { chordLabel, modifiedEnterLabel, useBindings } from "../../lib/keybindings.ts";
import type { SteerMode } from "../../lib/steerMode.ts";
import { queuedEditable, useStore, type QueuedTurn } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import styles from "./QueuedMessages.module.scss";

/** The drag's own type, so a file dropped on the composer is never taken for a row. */
const ROW = "application/x-commandslate-queued";

/** What the box does to a held message beyond removing it. */
export type QueueActions = {
  onEdit?: (index: number, text: string) => void;
  onMove?: (from: number, to: number) => void;
  onSendNow?: (index: number) => void;
  /** The composer's Ctrl+Enter: every message that Send now takes goes, in order. */
  onSendAllNow?: () => void;
  /** Whether the chat takes a message into the running reply now. */
  canSendNow?: boolean;
  /** How the running reply takes one sent now: joins it, or interrupts its current step ("interrupt"). */
  sendNowMode?: SteerMode;
  /** Why the chat cannot take one into the running reply: Send now shows, off, with it as the tooltip. */
  sendNowBlocked?: string | null;
  /** Enter mid-reply steers (the setting), so the composer's Ctrl+Enter queues what is typed. */
  steers?: boolean;
};

/** What the composer's shortcut asks of the box. */
export type QueueBox = {
  /** Opens the newest message that may be edited; false when there is none. */
  editLatest: () => boolean;
};

export function QueuedMessages(
  props: {
    messages: QueuedTurn[];
    onRemove: (index: number) => void;
    /** An edit was saved or cancelled: the composer takes the caret back. */
    onEditEnd?: () => void;
    ref?: Ref<QueueBox>;
  } & QueueActions,
) {
  const { messages } = props;
  const platform = useStore((s) => s.machine?.platform);
  const { chords } = useBindings();
  /** The row being edited, by its id, so a reorder or a send keeps or drops it rightly. */
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [dragging, setDragging] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const keyOf = (turn: QueuedTurn, index: number) => turn.id ?? `at${index}`;
  const editingAt = editing === null ? -1 : messages.findIndex((turn, i) => keyOf(turn, i) === editing);

  // The message being edited went (sent, or the queue was cleared).
  useEffect(() => {
    if (editing !== null && editingAt < 0) setEditing(null);
  }, [editing, editingAt]);
  useEffect(() => {
    if (editing !== null) field.current?.focus();
  }, [editing]);

  const startEdit = (turn: QueuedTurn, index: number) => {
    if (!props.onEdit || !queuedEditable(turn)) return;
    setDraft(turn.text);
    setEditing(keyOf(turn, index));
  };
  /** The message each shortcut acts on: the newest that may be edited, the oldest that may be sent now. */
  const latest = props.onEdit ? messages.findLastIndex(queuedEditable) : -1;
  const oldest = props.canSendNow && props.onSendNow ? messages.findIndex(queuedEditable) : -1;
  useImperativeHandle(props.ref, () => ({
    editLatest: () => {
      const turn = messages[latest];
      if (!turn) return false;
      startEdit(turn, latest);
      return true;
    },
  }));

  if (messages.length === 0) return null;

  const endEdit = () => {
    setEditing(null);
    props.onEditEnd?.();
  };
  const save = () => {
    if (editingAt >= 0 && draft.trim() !== messages[editingAt]!.text) props.onEdit?.(editingAt, draft);
    endEdit();
  };
  const onEditKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      // Esc here cancels the edit, not the dialog or the chat around it.
      e.preventDefault();
      e.stopPropagation();
      endEdit();
    }
  };

  const draggable = messages.length > 1 && !!props.onMove;
  const interrupts = props.sendNowMode === "interrupt";
  /** Ctrl+Enter has something to send: the hint says so, and from where when Enter steers. */
  const sendsAll = !!props.canSendNow && !!props.onSendAllNow && messages.some(queuedEditable);
  const hint = !sendsAll ? l10n.queueHint : props.steers ? l10n.queueHintSteer(modifiedEnterLabel(platform)) : l10n.queueHintSendNow(modifiedEnterLabel(platform));
  const dragEnd = () => {
    setDragging(null);
    setOver(null);
  };
  const onDragOver = (e: DragEvent, index: number) => {
    if (dragging === null || !e.dataTransfer.types.includes(ROW)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    if (over !== index) setOver(index);
  };
  const onDrop = (e: DragEvent, index: number) => {
    if (dragging === null || !e.dataTransfer.types.includes(ROW)) return;
    e.preventDefault();
    e.stopPropagation();
    if (dragging !== index) props.onMove?.(dragging, index);
    dragEnd();
  };

  return (
    <div className={styles.queue} aria-label={l10n.queuedMessages} data-panel="queue-box">
      <div className={styles.head}>
        <span className={styles.title}>{l10n.queueTitle(messages.length)}</span>
        <span className={styles.hint}>{hint}</span>
      </div>
      <ul className={styles.list}>
        {messages.map((turn, index) => {
          const key = keyOf(turn, index);
          const editable = queuedEditable(turn) && !!props.onEdit;
          if (key === editing) {
            return (
              <li key={key} className={styles.editRow} data-queued={index} data-editing>
                <textarea
                  ref={field}
                  className={styles.field}
                  aria-label={l10n.queueEdit}
                  value={draft}
                  rows={Math.min(6, Math.max(1, draft.split("\n").length))}
                  data-field="queue-edit"
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={onEditKey}
                />
                <div className={styles.editFoot}>
                  <span className={styles.hint}>{l10n.queueEditHint}</span>
                  <Button variant="quiet" data-action="queue-edit-cancel" onClick={endEdit}>
                    {l10n.cancel}
                  </Button>
                  <Button variant="primary" data-action="queue-edit-save" onClick={save}>
                    {l10n.save}
                  </Button>
                </div>
              </li>
            );
          }
          return (
            <li
              key={key}
              className={cx(styles.message, dragging === index && styles.dragging, over === index && dragging !== index && styles.over)}
              data-queued={index}
              onDragOver={(e) => onDragOver(e, index)}
              onDrop={(e) => onDrop(e, index)}
            >
              {draggable ? (
                <span
                  className={styles.handle}
                  title={l10n.queueDrag}
                  draggable
                  data-action="queue-drag"
                  onDragStart={(e) => {
                    e.dataTransfer.setData(ROW, String(index));
                    e.dataTransfer.effectAllowed = "move";
                    const row = e.currentTarget.closest("li");
                    if (row) e.dataTransfer.setDragImage(row, 12, 12);
                    setDragging(index);
                  }}
                  onDragEnd={dragEnd}
                >
                  <GripVertical size={13} />
                </span>
              ) : (
                <span className={styles.handleSpace} />
              )}
              <span className={styles.text} onDoubleClick={() => startEdit(turn, index)}>
                {turn.text || l10n.attachedFiles(turn.files.length)}
              </span>
              {turn.refused && (
                <span className={styles.refused} title={turn.refused} data-refused>
                  {l10n.queueRefused(turn.refused)}
                </span>
              )}
              {turn.text && turn.files.length > 0 && (
                <span className={styles.files} title={l10n.attachedFiles(turn.files.length)}>
                  <Paperclip size={12} />
                  {turn.files.length}
                </span>
              )}
              {turn.threadRefs && turn.threadRefs.length > 0 && (
                <span className={styles.files} title={l10n.threadRefs.count(turn.threadRefs.length)} data-thread-refs>
                  <MessageSquare size={12} />
                  {turn.threadRefs.length}
                </span>
              )}
              {editable && (
                <button
                  className={styles.action}
                  title={index === latest ? l10n.queueEditLatest(chordLabel(chords.editLatestQueued, platform)) : l10n.queueEdit}
                  data-action="queue-edit"
                  onClick={() => startEdit(turn, index)}
                >
                  <Pencil size={13} />
                </button>
              )}
              {editable && props.canSendNow && props.onSendNow && (
                <button
                  className={styles.action}
                  title={index === oldest ? l10n.queueSendOldestNow(chordLabel(chords.steerOldestQueued, platform), interrupts) : l10n.queueSendNow(interrupts)}
                  data-action="queue-send-now"
                  onClick={() => props.onSendNow?.(index)}
                >
                  <SendHorizontal size={13} />
                </button>
              )}
              {editable && !props.canSendNow && props.sendNowBlocked && props.onSendNow && (
                // aria-disabled, not disabled: a disabled button shows no tooltip, and the tooltip is the point.
                <button className={styles.action} title={l10n.queueSendNowBlocked(props.sendNowBlocked)} aria-disabled data-action="queue-send-now" data-blocked>
                  <SendHorizontal size={13} />
                </button>
              )}
              <button className={styles.action} title={l10n.removeQueued} data-action="queue-remove" onClick={() => props.onRemove(index)}>
                <X size={13} />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
