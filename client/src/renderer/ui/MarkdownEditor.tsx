// A small markdown writing surface: a
// format toolbar, dictation, a Write / Preview switch and the text area. It
// edits the owner's value in place, so the value stays plain markdown.
import { Bold, Code, Eye, Heading, Italic, Link, List, Pencil } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { Markdown } from "../chat/_components/Markdown.tsx";
import { chordLabel, triggered, useBindings } from "../lib/keybindings.ts";
import { l10n } from "../l10n.ts";
import { useStore } from "../store.ts";
import { insertDictated, useDictationBusy, useDictationSession } from "../voice/dictation.ts";
import { DictationButton } from "../voice/DictationButton.tsx";
import { cx } from "./cx.ts";
import { IconButton } from "./IconButton.tsx";
import { inlineMarker, link, linePrefix, type Edit } from "./markdownEdits.ts";
import styles from "./MarkdownEditor.module.scss";

const text = l10n.markdownEditor;

export function MarkdownEditor(props: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  rows?: number;
  /** The text area's name for screen readers, when no visible label names it. */
  label?: string;
  className?: string;
  "data-action"?: string;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [preview, setPreview] = useState(false);
  /** The selection an edit left, put back once React has drawn its text. */
  const selection = useRef<{ start: number; end: number } | null>(null);
  const { chords } = useBindings();
  const platform = useStore((s) => s.machine?.platform);
  const dictation = useDictationSession();
  const dictating = useDictationBusy(dictation);
  const live = !preview && !props.disabled;

  useLayoutEffect(() => {
    const el = area.current;
    const at = selection.current;
    if (!el || !at) return;
    selection.current = null;
    el.focus();
    el.setSelectionRange(at.start, at.end);
  });

  const apply = (edit: (value: Edit) => Edit) => {
    const el = area.current;
    if (!live || !el) return;
    const next = edit({ text: props.value, start: el.selectionStart, end: el.selectionEnd });
    selection.current = { start: next.start, end: next.end };
    props.onChange(next.text);
  };

  // The chords answer only while the field has the keyboard.
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const marker = triggered("markdownBold", e) ? "**" : triggered("markdownItalic", e) ? "*" : null;
    if (!marker) return;
    e.preventDefault();
    apply((value) => inlineMarker(value, marker));
  };

  const dictated = (transcript: string) =>
    apply((value) => {
      const at = insertDictated(value.text, value.start, value.end, transcript);
      return { text: at.text, start: at.caret, end: at.caret };
    });

  const tool = (label: string, icon: ReactNode, action: string, edit: (value: Edit) => Edit) => (
    // Down, not click, so the field keeps its selection.
    <IconButton title={label} aria-label={label} disabled={!live} data-action={action} onMouseDown={(e) => e.preventDefault()} onClick={() => apply(edit)}>
      {icon}
    </IconButton>
  );

  return (
    <div className={cx(styles.editor, props.className)}>
      {/* The format buttons dim in Preview rather than go, so the toolbar keeps its shape. */}
      <div className={styles.toolbar}>
        <div className={styles.tools}>
          {tool(text.bold(chordLabel(chords.markdownBold, platform)), <Bold size={14} />, "md-bold", (v) => inlineMarker(v, "**"))}
          {tool(text.italic(chordLabel(chords.markdownItalic, platform)), <Italic size={14} />, "md-italic", (v) => inlineMarker(v, "*"))}
          {tool(text.inlineCode, <Code size={14} />, "md-code", (v) => inlineMarker(v, "`"))}
          {tool(text.heading, <Heading size={14} />, "md-heading", (v) => linePrefix(v, "## "))}
          {tool(text.bulletList, <List size={14} />, "md-bullets", (v) => linePrefix(v, "- "))}
          {tool(text.link, <Link size={14} />, "md-link", link)}
        </div>
        <div className={styles.tools}>
          <DictationButton session={dictation} onTranscript={dictated} disabledReason={preview ? text.switchToWriteToDictate : undefined} />
          <div className={styles.modes} role="group">
            <button className={cx(styles.mode, !preview && styles.on)} aria-pressed={!preview} data-action="md-write" onClick={() => setPreview(false)}>
              <Pencil size={13} />
              {text.write}
            </button>
            {/* Not mid-take: the transcript lands in the field. */}
            <button className={cx(styles.mode, preview && styles.on)} aria-pressed={preview} disabled={dictating} data-action="md-preview" onClick={() => setPreview(true)}>
              <Eye size={13} />
              {text.preview}
            </button>
          </div>
        </div>
      </div>
      {preview ? (
        <div className={styles.preview} data-part="md-preview">
          {props.value.trim() ? <Markdown text={props.value} /> : <span className={styles.nothing}>{text.nothingToPreview}</span>}
        </div>
      ) : (
        <textarea
          ref={area}
          className={styles.area}
          rows={props.rows ?? 10}
          value={props.value}
          placeholder={props.placeholder}
          aria-label={props.label}
          disabled={props.disabled}
          data-action={props["data-action"]}
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
      )}
    </div>
  );
}
