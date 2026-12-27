import { useState, type ReactNode } from "react";

import { l10n } from "../../../l10n.ts";
import { Button } from "../../../ui/Button.tsx";
import { TextArea } from "../../../ui/TextArea.tsx";
import type { DraftComment } from "../_lib/useReview.ts";
import styles from "./DraftNote.module.scss";

const whereOf = (c: DraftComment) => {
  const many = c.line > c.startLine;
  if (c.side === "old") return many ? l10n.diffOldLines(c.startLine, c.line) : l10n.diffOldLine(c.line);
  return many ? l10n.diffLines(c.startLine, c.line) : l10n.diffLine(c.line);
};

/** A line comment not sent yet: its words, or the box they are being written in, which keeps them as they are typed. */
export function DraftNote(props: {
  comment: DraftComment;
  editing: boolean;
  disabled: boolean;
  onEdit: () => void;
  onText: (body: string) => void;
  onKeep: () => void;
  /** Back to how it was before it was opened. */
  onCancel: () => void;
  onRemove: () => void;
}) {
  const { comment, editing } = props;
  const t = l10n.pullRequests.reviewing;
  return (
    <div className={styles.note} data-draft-comment={comment.id} data-editing={editing || undefined}>
      <div className={styles.head}>
        <span className={styles.where}>{whereOf(comment)}</span>
        <span className={styles.chip}>{t.draft}</span>
        {!editing && (
          <span className={styles.tools}>
            <Button variant="quiet" className={styles.tool} disabled={props.disabled} data-action="edit-draft" onClick={props.onEdit}>
              {t.edit}
            </Button>
            <Button variant="quiet" className={styles.tool} disabled={props.disabled} data-action="remove-draft" onClick={props.onRemove}>
              {t.remove}
            </Button>
          </span>
        )}
      </div>
      {editing ? (
        <Writing field="draft-comment" text={comment.body} placeholder={t.placeholder} onText={props.onText} onEnter={props.onKeep} onEscape={comment.body.trim() ? props.onKeep : props.onCancel}>
          <Button onClick={props.onCancel} data-action="cancel-draft">
            {l10n.cancel}
          </Button>
          <Button variant="primary" disabled={!comment.body.trim()} data-action="keep-draft" onClick={props.onKeep}>
            {t.keep}
          </Button>
        </Writing>
      ) : (
        <div className={styles.body}>{comment.body}</div>
      )}
    </div>
  );
}

/** A box for a comment or a reply with its buttons under it. Command or Ctrl with Enter keeps it. */
export function Writing(props: {
  field: string;
  text: string;
  placeholder: string;
  disabled?: boolean;
  onText: (text: string) => void;
  onEnter?: () => void;
  onEscape: () => void;
  children: ReactNode;
}) {
  // Its own copy: text that went round the store would move the caret to its end.
  const [text, setText] = useState(props.text);
  return (
    <div className={styles.writing}>
      <TextArea
        autoFocus
        rows={3}
        value={text}
        disabled={props.disabled}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        data-field={props.field}
        onChange={(e) => {
          setText(e.target.value);
          props.onText(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && text.trim()) props.onEnter?.();
          if (e.key === "Escape") {
            e.stopPropagation();
            props.onEscape();
          }
        }}
      />
      <div className={styles.actions}>{props.children}</div>
    </div>
  );
}
