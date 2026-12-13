import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { gitRead, gitWrite } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Field } from "../../ui/Field.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import styles from "./BranchDialog.module.scss";

/** Pick another local branch to switch the checkout to. */
export function SwitchBranchDialog(props: { dir: string; current: string | null; onDone: () => void; onClose: () => void }) {
  const [branches, setBranches] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const { refused, busy, attempt } = useAttempt(props.onClose);

  useEffect(() => {
    let live = true;
    void gitRead(props.dir, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]).then((out) => {
      if (live) setBranches(out.stdout.split("\n").filter((b) => b && b !== props.current));
    });
    return () => {
      live = false;
    };
  }, [props.dir, props.current]);

  const shown = branches.filter((b) => b.toLowerCase().includes(filter.trim().toLowerCase()));
  const switchTo = (branch: string) => attempt(() => gitWrite(props.dir, "switch", { branch }).finally(props.onDone));

  return (
    <Dialog title={l10n.scSwitchTitle} onClose={props.onClose}>
      <Field value={filter} autoFocus placeholder={l10n.scBranchFilter} data-field="branch-filter" onChange={(e) => setFilter(e.target.value)} />
      <div className={styles.list}>
        {shown.length === 0 && <Note>{l10n.scNoBranches}</Note>}
        {shown.map((branch) => (
          <button key={branch} className={styles.branch} disabled={busy} data-branch={branch} onClick={() => switchTo(branch)}>
            <GitBranch size={13} />
            <span className={styles.name}>{branch}</span>
          </button>
        ))}
      </div>
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
      </DialogActions>
    </Dialog>
  );
}

/** Cut a new branch from where the checkout is, and switch to it. */
export function NewBranchDialog(props: { dir: string; current: string | null; onDone: () => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const create = () => attempt(() => gitWrite(props.dir, "createBranch", { branch: name.trim() }).finally(props.onDone));
  return (
    <Dialog title={l10n.scNewBranchTitle} onClose={props.onClose}>
      {props.current && <DialogBody>{l10n.scNewBranchFrom(props.current)}</DialogBody>}
      <Field
        value={name}
        autoFocus
        placeholder={l10n.scNewBranchName}
        data-field="branch-name"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && name.trim() && create()}
      />
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button variant="primary" disabled={busy || !name.trim()} data-action="create-branch" onClick={create}>
          {l10n.create}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
