// The Inputs group's editors. CodeEditor is a text area laid over its own
// text coloured by the app's highlighter (ui/highlighter.ts, as ui/Code
// colours a file), the two scrolled together. MarkdownEditor is the app's
// own ui/MarkdownEditor: its format toolbar and Write / Preview switch. Each
// keeps what is typed and writes it through its bound value, so the caret
// never jumps on the round trip; an unbound one shows its text read-only.
import { createComponentImplementation } from "@a2ui/react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import { l10n } from "../../l10n.ts";
import { HIGHLIGHT_UP_TO_CHARS } from "../../ui/Code.tsx";
import { useHighlighter } from "../../ui/highlighter.ts";
import { MarkdownEditor } from "../../ui/MarkdownEditor.tsx";
import { CodeEditorApi, MarkdownEditorApi } from "../_lib/inputsApis.ts";
import styles from "./InputsGroup.module.scss";
import { bound, failing, Label, str, useShownChecks, WithHint } from "./InputsGroupParts.tsx";

/** What an editor is typing: its own copy of the text, written through [write] and taken again when the data model's changes from elsewhere. */
function useTyped(value: string, write: ((text: string) => void) | null) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return [
    text,
    (next: string) => {
      if (!write) return;
      setText(next);
      write(next);
    },
  ] as const;
}

const INDENT = "  ";

export const PluginCodeEditor = createComponentImplementation(CodeEditorApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const live = bound(context);
  const [text, edit] = useTyped(str(props.value), live ? (t) => props.setValue(t) : null);
  const language = props.language ?? "plaintext";
  const label = str(props.label);
  const highlight = useHighlighter();
  const layer = useRef<HTMLPreElement>(null);
  const area = useRef<HTMLTextAreaElement | null>(null);
  /** Where an indent left the caret, put back as soon as React has drawn its text, before the next key lands. */
  const caret = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (caret.current === null || !area.current) return;
    area.current.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  });
  // Tab indents; Escape first lets the next Tab leave the box, so the keyboard is never trapped.
  const escaped = useRef(false);
  const body = highlight && text.length <= HIGHLIGHT_UP_TO_CHARS ? (highlight(language, text) ?? text) : text;
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      escaped.current = true;
      return;
    }
    const leave = escaped.current;
    escaped.current = false;
    if (e.key !== "Tab" || e.shiftKey || leave || !live || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    const { selectionStart: start, selectionEnd: end } = e.currentTarget;
    caret.current = start + INDENT.length;
    edit(text.slice(0, start) + INDENT + text.slice(end));
  };
  const checks = useShownChecks(props, props.value);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <div className={styles.field}>
        <Label id={`${id}-label`} text={label} htmlFor={`${id}-input`} />
        <div className={styles.code} data-language={language}>
          {/* A trailing newline needs a line under it, as the text area draws one. */}
          <pre ref={layer} className={styles.codeLayer} aria-hidden>
            {body}
            {"\n"}
          </pre>
          <textarea
            ref={(el) => {
              area.current = el;
              checks.target(accessibilityRef)?.(el);
            }}
            id={`${id}-input`}
            className={styles.codeArea}
            rows={props.rows ?? 8}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            readOnly={!live}
            value={text}
            placeholder={str(props.placeholder) || undefined}
            aria-label={label ? undefined : l10n.pluginInputs.code(language)}
            aria-description={live ? l10n.pluginInputs.tabHint : undefined}
            aria-invalid={failing(checks) || undefined}
            onChange={(e) => edit(e.target.value)}
            onKeyDown={onKeyDown}
            onScroll={(e) => {
              if (!layer.current) return;
              layer.current.scrollTop = e.currentTarget.scrollTop;
              layer.current.scrollLeft = e.currentTarget.scrollLeft;
            }}
          />
        </div>
      </div>
    </WithHint>
  );
});

export const PluginMarkdownEditor = createComponentImplementation(MarkdownEditorApi, ({ props, context, accessibilityRef, validationErrorsRef }) => {
  const id = useId();
  const live = bound(context);
  const [text, edit] = useTyped(str(props.value), live ? (t) => props.setValue(t) : null);
  const label = str(props.label);
  const checks = useShownChecks(props, props.value);
  return (
    <WithHint checked={checks} errorsRef={validationErrorsRef} weight={props.weight}>
      <div ref={checks.target(accessibilityRef)} className={styles.field} role="group" aria-labelledby={label ? `${id}-label` : undefined}>
        <Label id={`${id}-label`} text={label} />
        <MarkdownEditor
          className={styles.markdown}
          value={text}
          onChange={edit}
          label={label || undefined}
          placeholder={str(props.placeholder) || undefined}
          disabled={!live}
          rows={props.rows ?? 6}
        />
      </div>
    </WithHint>
  );
});
