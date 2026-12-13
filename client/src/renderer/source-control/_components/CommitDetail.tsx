import { ChevronDown, ChevronRight, Ellipsis } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { gitWrite } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { ChangeCount } from "../../ui/ChangeCount.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { DiffBlock } from "../../ui/DiffBlock.tsx";
import { Field } from "../../ui/Field.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { useAttempt } from "../../ui/useAttempt.ts";
import type { GraphRef } from "../gitGraph.ts";
import { readCommit, readCommitFileDiff, type CommitDetail, type CommitFile } from "../gitDetail.ts";
import styles from "./CommitDetail.module.scss";

/** One file's diff in the commit, read when its row opens. */
function FileDiff(props: { dir: string; hash: string; file: CommitFile }) {
  const [diff, setDiff] = useState<{ text: string; cut: boolean } | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    readCommitFileDiff(props.dir, props.hash, props.file).then(
      (got) => live && setDiff(got),
      (e: Error) => live && setRefused(e.message),
    );
    return () => {
      live = false;
    };
  }, [props.dir, props.hash, props.file]);
  if (refused) return <Refusal>{refused}</Refusal>;
  if (!diff) return null;
  const lines = diff.text.split("\n");
  const from = lines.findIndex((l) => l.startsWith("@@"));
  return (
    <div className={styles.diff}>
      {from < 0 ? <Note>{l10n.commit.noDiff}</Note> : <DiffBlock diff={lines.slice(from).join("\n")} />}
      {diff.cut && <Note>{l10n.commit.cut}</Note>}
    </div>
  );
}

/** A file the commit changed: its status, path and counts, and its diff while open. */
function FileRow(props: { dir: string; hash: string; file: CommitFile; open: boolean; onToggle: () => void }) {
  const { file } = props;
  return (
    <div data-commit-file={file.path}>
      <button className={styles.file} aria-expanded={props.open} onClick={props.onToggle}>
        {props.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <span className={styles.status} data-status={file.status} title={l10n.commit.statusName[file.status]}>
          {l10n.commit.status[file.status]}
        </span>
        <span className={styles.path}>{file.path}</span>
        {file.oldPath && <span className={styles.old}>{l10n.commit.renamedFrom(file.oldPath)}</span>}
        {file.binary ? <span className={styles.old}>{l10n.commit.binary}</span> : <ChangeCount added={file.added ?? 0} removed={file.deleted ?? 0} />}
      </button>
      {props.open && <FileDiff dir={props.dir} hash={props.hash} file={file} />}
    </div>
  );
}

/** Name a new branch at the commit; the checkout stays where it is. */
function BranchHereDialog(props: { dir: string; hash: string; short: string; onDone: () => void; onClose: () => void }) {
  const [name, setName] = useState("");
  const { refused, busy, attempt } = useAttempt(props.onClose);
  const create = () => attempt(() => gitWrite(props.dir, "branchAt", { branch: name.trim(), from: props.hash }).finally(props.onDone));
  return (
    <Dialog title={l10n.commit.branchTitle} onClose={props.onClose}>
      <DialogBody>{l10n.commit.branchBody(props.short)}</DialogBody>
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

/**
 * A commit from the graph: its message, who wrote it and when, the refs on
 * it, the files it changed with each one's diff, and what can be done from
 * it: copy its hash or message, cut a branch there, or revert it.
 */
export function CommitDetailDialog(props: { dir: string; hash: string; refs?: GraphRef[]; onDone: () => void; onClose: () => void }) {
  const [commit, setCommit] = useState<CommitDetail | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<"branch" | "revert" | null>(null);

  useEffect(() => {
    let live = true;
    setCommit(null);
    readCommit(props.dir, props.hash).then(
      (got) => live && setCommit(got),
      (e: Error) => live && setRefused(e.message),
    );
    return () => {
      live = false;
    };
  }, [props.dir, props.hash]);

  const message = commit ? (commit.body ? `${commit.subject}\n\n${commit.body}` : commit.subject) : "";
  const copy = (text: string) => void navigator.clipboard.writeText(text);
  const title = l10n.commit.title(commit?.short ?? props.hash.slice(0, 7));

  const actions = commit && (
    <Menu
      right
      trigger={(isOpen, toggle) => (
        <IconButton title={l10n.scMore} aria-expanded={isOpen} data-action="commit-menu" onClick={toggle}>
          <Ellipsis size={14} />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <MenuItem onClick={() => (close(), copy(commit.hash))}>{l10n.commit.copyHash}</MenuItem>
          <MenuItem onClick={() => (close(), copy(commit.short))}>{l10n.commit.copyShort}</MenuItem>
          <MenuItem onClick={() => (close(), copy(message))}>{l10n.commit.copyMessage}</MenuItem>
          <MenuItem onClick={() => (close(), setAsking("branch"))}>{l10n.commit.branchHere}</MenuItem>
          <MenuItem onClick={() => (close(), setAsking("revert"))}>{l10n.commit.revert}</MenuItem>
        </>
      )}
    </Menu>
  );

  return (
    <>
      <Dialog wide title={title} actions={actions} onClose={props.onClose}>
        {refused && <Refusal>{refused}</Refusal>}
        {!commit && !refused && <Note>{l10n.commit.loading}</Note>}
        {commit && (
          <div className={styles.scroll} data-commit-detail={commit.short}>
            <div className={styles.message}>
              <div className={styles.subject}>{commit.subject}</div>
              {commit.body && <div className={styles.body}>{commit.body}</div>}
            </div>
            {props.refs && props.refs.length > 0 && (
              <div className={styles.refs}>
                {props.refs.map((ref) => (
                  <span key={ref.kind + ref.name} className={styles.ref} data-kind={ref.kind}>
                    {ref.name}
                  </span>
                ))}
              </div>
            )}
            <dl className={styles.facts}>
              <dt>{l10n.commit.author}</dt>
              <dd>
                {commit.author} <span className={styles.quiet}>&lt;{commit.email}&gt;</span>
              </dd>
              <dt>{l10n.commit.date}</dt>
              <dd title={commit.date}>
                {new Date(commit.date).toLocaleString()} <span className={styles.quiet}>{commit.relative}</span>
              </dd>
              {commit.parents.length > 0 && (
                <>
                  <dt>{l10n.commit.parents}</dt>
                  <dd className={styles.mono}>{commit.parents.map((p) => p.slice(0, 7)).join("  ")}</dd>
                </>
              )}
            </dl>
            <div className={styles.filesHead}>
              {l10n.commit.files(commit.files.length)}
              {commit.parents.length > 1 && <span className={styles.quiet}>{l10n.commit.againstFirstParent}</span>}
            </div>
            {commit.files.length === 0 && <Note>{l10n.commit.noFiles}</Note>}
            {commit.files.map((file) => (
              <FileRow key={file.path} dir={props.dir} hash={commit.hash} file={file} open={open === file.path} onToggle={() => setOpen(open === file.path ? null : file.path)} />
            ))}
          </div>
        )}
      </Dialog>
      {asking === "branch" && commit && <BranchHereDialog dir={props.dir} hash={commit.hash} short={commit.short} onDone={props.onDone} onClose={() => setAsking(null)} />}
      {asking === "revert" && commit && (
        <Confirm
          title={l10n.commit.revertTitle(commit.short)}
          body={l10n.commit.revertBody}
          action={l10n.commit.revertAction}
          onConfirm={() => gitWrite(props.dir, "revert", { commit: commit.hash }).finally(props.onDone)}
          onClose={() => setAsking(null)}
        />
      )}
    </>
  );
}
