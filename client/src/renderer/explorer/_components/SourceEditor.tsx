// A file's source as it is typed: a plain textarea, its own text see-through,
// with the same text coloured by `useHighlighter` drawn over it. The two lie
// in one grid cell with the same type, so each letter covers its twin; the
// box is as tall as the text and the view around it scrolls.
import { useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";

import { triggered } from "../../lib/keybindings.ts";
import { l10n } from "../../l10n.ts";
import { languageOf } from "../../ui/Code.tsx";
import { useHighlighter } from "../../ui/highlighter.ts";
import styles from "./SourceEditor.module.scss";

/** Past this it is edited plain: it is coloured again on every key. */
const COLOUR_UP_TO_CHARS = 60_000;

/** What one indent is in [text]: a tab, or its least run of leading spaces. */
export function indentOf(text: string): string {
  let least = 0;
  for (const [, lead] of text.slice(0, 20_000).matchAll(/^([ \t]+)\S/gm)) {
    if (lead!.startsWith("\t")) return "\t";
    if (lead!.length > 1 && (least === 0 || lead!.length < least)) least = lead!.length;
  }
  return " ".repeat(least === 0 ? 2 : Math.min(least, 8));
}

export function SourceEditor(props: { text: string; fileName: string; wrap?: boolean; onChange: (text: string) => void; onSave: () => void }) {
  const { text, fileName } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  const highlight = useHighlighter();
  const drawn = useMemo(() => (highlight && text.length <= COLOUR_UP_TO_CHARS && highlight(languageOf(fileName), text)) || text, [highlight, text, fileName]);
  const lines = useMemo(() => text.split("\n").length, [text]);

  // The caret at the start, not the text's end, so the view stays where it was.
  useLayoutEffect(() => {
    area.current?.setSelectionRange(0, 0);
    area.current?.focus({ preventScroll: true });
  }, []);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (triggered("saveFile", e)) return e.preventDefault(), props.onSave();
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
    const el = e.currentTarget;
    // Tab types here, so Escape is the keyboard's way out.
    if (e.key === "Escape") return el.blur();
    // `insertText` and not a new value: the box's own undo keeps every step.
    const insert = (typed: string) => (e.preventDefault(), void document.execCommand(typed ? "insertText" : "delete", false, typed));
    const { selectionStart: start, selectionEnd: end } = el;
    const from = text.lastIndexOf("\n", start - 1) + 1;
    if (e.key === "Enter" && !e.shiftKey) return insert(`\n${/^[ \t]*/.exec(text.slice(from, start))![0]}`);
    if (e.key !== "Tab") return;
    const indent = indentOf(text);
    if (!e.shiftKey && !text.slice(start, end).includes("\n")) return insert(indent);
    // Whole lines move, and stay selected. One selected up to its start is not among them.
    const until = Math.max(from, end > start && text[end - 1] === "\n" ? end - 1 : end);
    const last = text.indexOf("\n", until);
    const block = text.slice(from, last < 0 ? text.length : last);
    const moved = block
      .split("\n")
      .map((line) => (e.shiftKey ? (line.startsWith(indent) ? line.slice(indent.length) : line.replace(/^[ \t]+/, "")) : line && indent + line))
      .join("\n");
    e.preventDefault();
    if (moved === block) return;
    el.setSelectionRange(from, from + block.length);
    insert(moved);
    if (block.includes("\n")) el.setSelectionRange(from, from + moved.length);
    else el.setSelectionRange(Math.max(from, start + moved.length - block.length), Math.max(from, end + moved.length - block.length));
  };

  return (
    <div className={styles.editor} data-wrap={props.wrap || undefined}>
      {!props.wrap && (
        <pre className={styles.numbers} aria-hidden>
          {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
        </pre>
      )}
      <div className={styles.field}>
        <textarea
          ref={area}
          className={styles.input}
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          wrap={props.wrap ? "soft" : "off"}
          aria-label={l10n.fileSourceOf(fileName)}
          data-field="file-source"
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <pre className={styles.drawn} aria-hidden>
          {drawn}
          {/* A last empty line still takes its height. */}
          {"\u200b"}
        </pre>
      </div>
    </div>
  );
}
