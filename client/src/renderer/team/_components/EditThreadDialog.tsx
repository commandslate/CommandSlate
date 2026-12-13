import { useState } from "react";

import { MarkdownEditor } from "../../ui/MarkdownEditor.tsx";
import { l10n } from "../../l10n.ts";
import { leaf } from "../../lib/paths.ts";
import type { ThreadEdits } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions } from "../../ui/Dialog.tsx";
import { Eyebrow } from "../../ui/Eyebrow.tsx";
import { Field } from "../../ui/Field.tsx";
import { Select } from "../../ui/Select.tsx";
import { Spacer } from "../../ui/Text.tsx";
import styles from "./EditThreadDialog.module.scss";

/**
 * Edit first on a teammate's proposed thread: its title, repo, branch and
 * brief, then Create and start. Backing out leaves the card up.
 */
export function EditThreadDialog(props: {
  proposal: { title: string; brief: string; branch?: string };
  /** The workspace folders it can work in, and the one it names. */
  folders: string[];
  folder: string | null;
  onStart: (edits: ThreadEdits) => void;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(props.proposal.title);
  const [folder, setFolder] = useState(props.folder ?? props.folders[0] ?? "");
  const [branch, setBranch] = useState(props.proposal.branch ?? "");
  const [brief, setBrief] = useState(props.proposal.brief);
  const ready = title.trim() !== "" && brief.trim() !== "" && folder !== "";

  return (
    <Dialog title={l10n.proposal.editThreadTitle} onClose={props.onClose} wide>
      <Eyebrow>{l10n.proposal.threadName}</Eyebrow>
      <Field value={title} aria-label={l10n.proposal.threadName} data-action="thread-title" onChange={(e) => setTitle(e.target.value)} />
      <Eyebrow>{l10n.proposal.threadRepo}</Eyebrow>
      <div className={styles.where}>
        <Select label={l10n.proposal.threadRepo} value={folder} options={props.folders.map((f) => ({ value: f, label: leaf(f) }))} onChange={setFolder} />
        <Field className={styles.branch} value={branch} placeholder={l10n.proposal.threadBranch} aria-label={l10n.proposal.threadBranch} data-action="thread-branch" onChange={(e) => setBranch(e.target.value)} />
      </div>
      <Eyebrow>{l10n.proposal.threadBrief}</Eyebrow>
      <MarkdownEditor rows={10} value={brief} data-action="thread-brief" onChange={setBrief} />
      <DialogActions>
        <Spacer />
        <Button onClick={props.onClose}>{l10n.proposal.notNow}</Button>
        <Button
          variant="primary"
          data-action="thread-create-start"
          disabled={!ready}
          onClick={() => props.onStart({ title: title.trim(), folder, branch: branch.trim(), brief: brief.trim() })}
        >
          {l10n.proposal.createAndStart}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
