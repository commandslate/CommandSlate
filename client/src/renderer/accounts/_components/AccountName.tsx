// An account's name, and the field that renames it once its row's Rename
// asks: Enter or leaving the field keeps the name, Escape drops it, and an
// empty name goes back to the account's email. Every account renames, the
// system one too, and the name shows everywhere the account is named.
import { useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { cx } from "../../ui/cx.ts";
import { Field } from "../../ui/Field.tsx";
import { nameOf, nicknameOf, type AccountProvider, type Accounts, type AccountSlot } from "../accounts.ts";
import styles from "./AccountName.module.scss";

const l = l10n.accounts;

/** [renaming] shows the field; [onRenamed] is told once it is kept or dropped. */
export function AccountName(props: {
  accounts: Accounts;
  provider: AccountProvider;
  slot: AccountSlot;
  renaming: boolean;
  onRenamed: () => void;
  className?: string;
}) {
  const { accounts, provider: p, slot, renaming, onRenamed } = props;
  if (renaming) return <RenameField accounts={accounts} provider={p} slot={slot} onDone={onRenamed} />;
  return (
    <span className={cx(styles.name, props.className)} data-part="accounts-name">
      <span className={styles.text}>{nameOf(p, slot)}</span>
    </span>
  );
}

function RenameField(props: { accounts: Accounts; provider: AccountProvider; slot: AccountSlot; onDone: () => void }) {
  const { accounts, provider: p, slot, onDone } = props;
  const [text, setText] = useState(nicknameOf(slot) ?? "");
  // Enter, then the blur its closing brings, settle it once.
  const settled = useRef(false);
  const finish = (keep: boolean) => {
    if (settled.current) return;
    settled.current = true;
    if (keep && text.trim() !== (nicknameOf(slot) ?? "")) void accounts.act("rename", p.id, slot.id, { name: text.trim() });
    onDone();
  };
  return (
    <Field
      className={styles.field}
      autoFocus
      aria-label={l.nameThisAccount}
      placeholder={l.namePlaceholder}
      value={text}
      data-field="accounts-rename"
      onFocus={(e) => e.currentTarget.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      }}
    />
  );
}
