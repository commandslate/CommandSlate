// Which of a root folder's repos a space shows: every repo found in the root
// as a tick box, then any other folder of the space (nested deeper, not a
// repo, or from before it had a root) under its own heading, where a folder
// inside the root can be added by hand. Unticked repos stay on disk, so ticking one again later brings
// it back. Used to choose a space's repos and to move a space
// to another root.
import { FolderPlus } from "lucide-react";
import { useMemo, useState } from "react";

import { l10n } from "../l10n.ts";
import { leaf, samePath, within } from "../lib/paths.ts";
import { pickFolders, useStore } from "../store.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog, DialogActions } from "../ui/Dialog.tsx";
import { Field } from "../ui/Field.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { useAttempt } from "../ui/useAttempt.ts";
import styles from "./RepoChoiceDialog.module.scss";

export type RepoChoice = {
  title: string;
  root: string;
  /** The repos found in the root. */
  repos: string[];
  /** The space's folders outside the root, kept as choices so they are not dropped by accident. */
  outside?: string[];
  /** Ticked to begin with. */
  ticked: string[];
  confirm: string;
  onConfirm: (chosen: string[]) => Promise<void>;
};

const has = (list: string[], path: string) => list.some((p) => samePath(p, path));

export function RepoChoiceDialog(props: { choice: RepoChoice; onClose: () => void }) {
  const { choice } = props;
  const home = useStore((s) => s.machine?.home ?? "");
  // Folders outside the root: the space's own, and any added here.
  const [outside, setOutside] = useState(choice.outside ?? []);
  const [ticked, setTicked] = useState(() => [...choice.repos, ...outside].filter((p) => has(choice.ticked, p)));
  const [filter, setFilter] = useState("");
  const [refusedAdd, setRefusedAdd] = useState<string | null>(null);
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const every = useMemo(() => [...choice.repos, ...outside], [choice, outside]);
  const addOutside = () =>
    void pickFolders({ message: l10n.repoChoice.addMessage, prompt: l10n.repoChoice.addPrompt, startIn: choice.root, many: true }).then((picked) => {
      // A space's folders live inside its root, as Space settings has always held them.
      const away = picked.find((p) => within(p, choice.root) === p);
      setRefusedAdd(away ? l10n.wsOutsideRoot(leaf(away), leaf(choice.root)) : null);
      const paths = picked.filter((p) => within(p, choice.root) !== p);
      const fresh = paths.filter((p) => !has(every, p));
      setOutside((now) => [...now, ...fresh]);
      setTicked((now) => [...now, ...paths.filter((p) => !has(now, p))]);
    });
  const query = filter.trim().toLowerCase();
  const shown = (list: string[]) => list.filter((p) => !query || leaf(p).toLowerCase().includes(query));
  const tick = (path: string, on: boolean) => setTicked((now) => (on ? [...now, path] : now.filter((p) => !samePath(p, path))));
  const all = ticked.length === every.length ? true : ticked.length === 0 ? false : "mixed";
  const row = (path: string) => (
    <div key={path} className={styles.repo} title={path} data-repo={leaf(path)}>
      <Checkbox checked={has(ticked, path)} onChange={(on) => tick(path, on)}>
        <span className={styles.name}>{leaf(path)}</span>
      </Checkbox>
    </div>
  );
  return (
    <Dialog title={choice.title} wide onClose={props.onClose}>
      <Note>{l10n.repoChoice.lead(within(choice.root, home))}</Note>
      {every.length > 8 && <Field autoFocus data-field="filter-repos" placeholder={l10n.linkFilter} value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className={styles.bar}>
        <Checkbox checked={all} onChange={(on) => setTicked(on ? every : [])} data-action="tick-all-repos">
          {all === true ? l10n.repoChoice.none : l10n.repoChoice.all}
        </Checkbox>
        <span className={styles.count}>{l10n.repoChoice.count(ticked.length, every.length)}</span>
        <Button variant="quiet" data-action="add-outside-folder" onClick={addOutside}>
          <FolderPlus size={14} />
          {l10n.repoChoice.add}
        </Button>
      </div>
      <div className={styles.list} role="group" aria-label={choice.title}>
        {shown(choice.repos).map(row)}
        {choice.repos.length === 0 && outside.length === 0 && <Note>{l10n.repoChoice.empty}</Note>}
        {outside.length > 0 && (
          <>
            <div className={styles.heading}>{l10n.repoChoice.outside}</div>
            {shown(outside).map(row)}
          </>
        )}
      </div>
      {refusedAdd && <Refusal>{refusedAdd}</Refusal>}
      {refused && <Refusal>{refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        <Button
          variant="primary"
          disabled={busy || ticked.length === 0}
          title={ticked.length === 0 ? l10n.repoChoice.noneTicked : undefined}
          data-action="confirm-repos"
          // In the order found, not the order ticked.
          onClick={() => attempt(() => choice.onConfirm(every.filter((p) => has(ticked, p))))}
        >
          {choice.confirm}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
