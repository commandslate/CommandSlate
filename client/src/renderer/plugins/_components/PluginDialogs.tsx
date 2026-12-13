// What a plugin asks the operator in the app's own dialog: a form built from
// the page catalog (`cs.ui.dialog`), and one line or a few to type
// (`cs.ui.prompt`). Each names the plugin under it, closes on Escape or a
// click outside as cancelled, and takes the focus as it opens.
import { useEffect, useRef, useState, type RefObject } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { Refusal, Spacer } from "../../ui/Text.tsx";
import { dataOf, putSurface, surfaceKey } from "../_lib/plugins.ts";
import type { DialogPrompt, DialogResult } from "../_lib/prompts.ts";
import { requestPlugin } from "../_lib/runtime.ts";
import styles from "./PluginDialogs.module.scss";
import { PluginSurface } from "./LazyPluginSurface.ts";

/** How long a submit waits on the plugin's check before it says it could not check. */
export const VALIDATE_MS = 10_000;

/** What a plugin's check answers: nothing (it may close), the reason it may not, or that and data to show. */
export function checkOutcome(answer: unknown): { error: string | null; data?: Record<string, unknown> } {
  if (answer === null || answer === undefined || answer === true) return { error: null };
  if (typeof answer === "string") return { error: answer.trim() ? answer.slice(0, 500) : null };
  if (typeof answer === "object" && !Array.isArray(answer)) {
    const a = answer as { error?: unknown; data?: unknown };
    const data = a.data && typeof a.data === "object" && !Array.isArray(a.data) ? (a.data as Record<string, unknown>) : undefined;
    return { error: typeof a.error === "string" && a.error.trim() ? a.error.slice(0, 500) : null, data };
  }
  return { error: null };
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])';

/**
 * Keeps the keyboard in the dialog [box] sits in: in on opening, at its first
 * field, Tab and Shift+Tab going round its controls, and back to what had it
 * on closing.
 */
function useFocusInside(box: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = box.current?.closest<HTMLElement>("[role=dialog]") ?? box.current;
    if (!dialog) return;
    const stops = () => [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => !el.closest("[inert]"));
    // A plugin's surface may draw a moment later; its first field takes the focus then.
    const first = () => (stops().find((el) => el.matches("input, textarea, select, [contenteditable=true]")) ?? stops()[0])?.focus();
    first();
    const late = window.setTimeout(() => !dialog.contains(document.activeElement) && first(), 60);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const all = stops();
      const [head, tail] = [all[0], all.at(-1)];
      if (!head || !tail) return;
      if (e.shiftKey && document.activeElement === head) (e.preventDefault(), tail.focus());
      else if (!e.shiftKey && document.activeElement === tail) (e.preventDefault(), head.focus());
    };
    dialog.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(late);
      dialog.removeEventListener("keydown", onKey);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [box]);
}

export function PluginDialog(props: { prompt: DialogPrompt; onDone: (result: DialogResult) => void }) {
  const { prompt } = props;
  const key = surfaceKey(prompt.pluginId, prompt.surface);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  useFocusInside(box);

  const finish = (action: string) => {
    if (done.current) return;
    done.current = true;
    props.onDone({ action, data: dataOf(key) });
  };
  const submit = async (action = "submit") => {
    if (checking || done.current) return;
    if (!prompt.validate) return finish(action);
    setChecking(true);
    setError(null);
    try {
      const out = checkOutcome(await requestPlugin(prompt.pluginId, prompt.validate, { action, data: dataOf(key) }, prompt.surface, VALIDATE_MS));
      // Data the check sends back (its errors, bound to the fields) goes over what the operator has typed.
      if (out.data) putSurface(key, (was) => ({ ...was, data: { ...dataOf(key), ...out.data }, dataVersion: was.dataVersion + 1 }));
      if (out.error) setError(out.error);
      else finish(action);
    } catch (e) {
      setError(l10n.plugins.points.notChecked(e instanceof Error ? e.message : String(e)));
    } finally {
      setChecking(false);
    }
  };
  // A Button in the body whose action is submit or cancel, or a foot action's name, closes it as that one would.
  const onAction = (name: string) => {
    if (name === "cancel") return finish("cancel"), true;
    if (name === "submit") return void submit(), true;
    if (prompt.actions.some((a) => a.name === name)) return finish(name), true;
    return false;
  };

  return (
    <Dialog title={prompt.title} wide={prompt.size === "medium"} full={prompt.size === "large"} onClose={() => finish("cancel")}>
      <div
        ref={box}
        className={styles.body}
        data-plugin-dialog={key}
        // Enter in a one-line field submits, as a form's would; a text area, a menu or a button keeps its own.
        onKeyDown={(e) => {
          const t = e.target as HTMLElement;
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && t instanceof HTMLInputElement && t.type !== "checkbox") {
            e.preventDefault();
            void submit();
          }
        }}
      >
        <PluginSurface plugin={prompt.pluginId} surface={prompt.surface} onAction={onAction} />
      </div>
      {error && (
        <div role="alert" data-dialog-error>
          <Refusal>{error}</Refusal>
        </div>
      )}
      <DialogActions>
        <span className={styles.from}>{l10n.plugins.points.from(prompt.plugin)}</span>
        <Spacer />
        <Button data-action="dialog-cancel" onClick={() => finish("cancel")}>
          {prompt.cancelLabel ?? l10n.cancel}
        </Button>
        {prompt.actions.map((a) => (
          <Button key={a.name} data-action={`dialog-${a.name}`} disabled={checking} onClick={() => finish(a.name)}>
            {a.label}
          </Button>
        ))}
        <Button variant="primary" data-action="dialog-submit" disabled={checking} onClick={() => void submit()}>
          {checking ? l10n.plugins.points.checking : (prompt.submitLabel ?? l10n.plugins.points.submit)}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function PluginPrompt(props: { plugin: string; title: string; label: string; placeholder?: string; value: string; multiline: boolean; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(props.value);
  const box = useRef<HTMLLabelElement>(null);
  useFocusInside(box);
  return (
    <Dialog title={props.title} onClose={() => props.onDone(null)}>
      <label ref={box} className={styles.prompt}>
        {props.label && <span className={styles.label}>{props.label}</span>}
        {props.multiline ? (
          <TextArea
            value={value}
            rows={5}
            placeholder={props.placeholder}
            data-action="prompt-value"
            onChange={(e) => setValue(e.target.value)}
            // Cmd or Ctrl+Enter sends a few lines; Enter breaks one.
            onKeyDown={(e) => e.key === "Enter" && (e.metaKey || e.ctrlKey) && (e.preventDefault(), props.onDone(value))}
          />
        ) : (
          <Field
            value={value}
            placeholder={props.placeholder}
            data-action="prompt-value"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && (e.preventDefault(), props.onDone(value))}
          />
        )}
      </label>
      <DialogActions>
        <span className={styles.from}>{l10n.plugins.points.from(props.plugin)}</span>
        <Spacer />
        <Button data-action="prompt-cancel" onClick={() => props.onDone(null)}>
          {l10n.cancel}
        </Button>
        <Button variant="primary" data-action="prompt-ok" onClick={() => props.onDone(value)}>
          {l10n.plugins.points.submit}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
