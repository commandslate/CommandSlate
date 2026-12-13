// The field a harness sign-in's code goes in when the browser shows it rather
// than returning here (`AuthCodeField`). The code goes to the engine, which
// writes it to the CLI and never keeps it; a paste it turns down stays in the
// field so it can be fixed.
import { LoaderCircle } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import type { LoginStatus } from "../accounts.ts";
import styles from "./AuthCodeField.module.scss";

const l = l10n.accounts;

export function AuthCodeField(props: { status: LoginStatus; onSubmit: (code: string) => Promise<boolean>; dense?: boolean }) {
  const [value, setValue] = useState("");
  // Set while this field's last code is out and nothing has come back. A new
  // keystroke is a new attempt, so the button returns at once.
  const [sent, setSent] = useState(false);
  const error = props.status.codeError ? (props.status.codeError.kind === "badPaste" ? l.badPaste : props.status.codeError.text) : null;
  const pending = sent && props.status.codeSubmitted === true && error === null;
  const submit = async () => {
    if (value.trim() === "") return;
    const accepted = await props.onSubmit(value);
    setSent(accepted);
    if (accepted) setValue("");
  };
  return (
    <div className={cx(styles.field, props.dense && styles.dense)} data-part="auth-code">
      <p className={styles.lead}>{l.codeIfBrowserShowed}</p>
      <div className={styles.row}>
        <Field
          className={cx(styles.input, error !== null && styles.invalid)}
          aria-label={l.codeFieldLabel}
          aria-invalid={error !== null}
          placeholder={l.codePlaceholder}
          value={value}
          autoComplete="off"
          spellCheck={false}
          data-field="auth-code"
          onChange={(e) => {
            setValue(e.target.value);
            if (sent) setSent(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") void submit();
          }}
        />
        {pending ? (
          <span className={styles.checking}>
            <LoaderCircle size={13} className={styles.spin} />
            {l.checking}
          </span>
        ) : (
          <Button variant="primary" data-action="submit-auth-code" onClick={() => void submit()}>
            {l.submitCode}
          </Button>
        )}
      </div>
      {error !== null && <p className={styles.error}>{error}</p>}
    </div>
  );
}
