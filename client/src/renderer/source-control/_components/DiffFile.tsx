import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { Fragment, useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { gitRead } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { ContextMenu, MenuItem } from "../../ui/Menu.tsx";
import { Note } from "../../ui/Text.tsx";
import { TextArea } from "../../ui/TextArea.tsx";
import { fileDiffArgs, newCommentId, parseDiff, type DiffLine, type FileChange, type ReviewComment, type Scope } from "../diffSummary.ts";
import styles from "./DiffFile.module.scss";

/** How many lines of one file are drawn; past it the rest is left out and said so. */
const LINES_SHOWN = 1500;

/** The lines a comment is being written on, by their place in the file's diff. */
type Picking = { from: number; to: number; dragging: boolean };

const where = (line: number, count: number, removed: boolean) => {
  const last = line + count - 1;
  if (removed) return count > 1 ? l10n.diffOldLines(line, last) : l10n.diffOldLine(line);
  return count > 1 ? l10n.diffLines(line, last) : l10n.diffLine(line);
};

/**
 * One changed file of the Diff dialog: its row, and under it the changed
 * lines once it is opened. A line takes a comment from its +, its right-click
 * menu, or a drag down the numbers.
 */
export function DiffFile(props: {
  dir: string;
  file: FileChange;
  scope: Scope;
  base: string;
  /** Moves when the changes are reread, so the lines are too. */
  stamp: number;
  open: boolean;
  onToggle: () => void;
  onLoaded: (path: string) => void;
  comments: ReviewComment[];
  onComment: (comment: ReviewComment) => void;
  onRemove: (id: string) => void;
}) {
  const { dir, file, scope, base, stamp, open } = props;
  const [lines, setLines] = useState<DiffLine[] | null>(null);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [body, setBody] = useState("");
  // A right-click on a line offers a comment on it, as a menu: on macOS a right-click opens a native menu, never acts at once.
  const [lineMenu, setLineMenu] = useState<{ index: number; number: number; x: number; y: number } | null>(null);

  useEffect(() => setLines(null), [stamp, scope, base]);
  useEffect(() => {
    if (!open || lines) return;
    let live = true;
    gitRead(dir, fileDiffArgs(file, scope, base)).then(
      (out) => {
        if (!live) return;
        setLines(parseDiff(out.stdout));
        props.onLoaded(file.path);
      },
      () => live && setLines([]),
    );
    return () => {
      live = false;
    };
  }, [open, lines, dir, file.path, file.untracked, scope, base]);

  // A run stays on one side of one hunk, so its numbers count up by one.
  const run = (pick: Picking): DiffLine[] => {
    const [first, last] = [Math.min(pick.from, pick.to), Math.max(pick.from, pick.to)];
    const removed = lines?.[first]?.kind === "removed";
    const taken: DiffLine[] = [];
    for (const line of (lines ?? []).slice(first, last + 1)) {
      if (line.kind === "hunk") break;
      if ((line.kind === "removed") === removed) taken.push(line);
    }
    return taken;
  };
  const picked = picking ? run(picking) : [];
  const start = (index: number) => {
    setBody("");
    setPicking({ from: index, to: index, dragging: false });
  };
  const add = () => {
    const first = picked[0];
    if (!first?.number || !body.trim()) return;
    props.onComment({
      id: newCommentId(),
      path: file.path,
      line: first.number,
      removed: first.kind === "removed",
      code: picked.map((line) => line.text),
      body: body.trim(),
    });
    setPicking(null);
  };

  const shown = lines?.slice(0, LINES_SHOWN) ?? [];
  const endOf = (comment: ReviewComment) =>
    shown.findIndex((line) => line.number === comment.line + comment.code.length - 1 && (line.kind === "removed") === comment.removed);
  const editorAt = picking && !picking.dragging ? Math.max(picking.from, picking.to) : -1;
  const inPick = (index: number) => picking !== null && index >= Math.min(picking.from, picking.to) && index <= Math.max(picking.from, picking.to);

  return (
    <div className={styles.file} data-file={file.path}>
      <button className={styles.row} aria-expanded={open} onClick={props.onToggle}>
        <span className={styles.letter} data-status={file.status}>
          {file.status}
        </span>
        <span className={styles.path}>{file.path}</span>
        <span className={styles.status}>{l10n.diffStatus[file.status] ?? file.status}</span>
        {!lines && <span className={styles.chip}>{l10n.diffNotLoaded}</span>}
        {props.comments.length > 0 && <span className={styles.chip}>{l10n.diffCommentCount(props.comments.length)}</span>}
        <span className={styles.counts}>
          <span className={styles.plusCount}>+{file.added}</span>
          <span className={styles.minusCount}>-{file.removed}</span>
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && !lines && <Note>{l10n.diffReading}</Note>}
      {open && lines && lines.length === 0 && <Note>{file.binary ? l10n.diffBinary : l10n.diffNothing}</Note>}
      {open && shown.length > 0 && (
        <div className={styles.lines} onMouseUp={() => picking?.dragging && setPicking({ ...picking, dragging: false })}>
          {shown.map((line, index) => (
            <Fragment key={index}>
              {line.kind === "hunk" ? (
                <div className={cx(styles.line, styles.hunk)}>{line.text}</div>
              ) : (
                <div
                  className={cx(styles.line, line.kind !== "context" && styles[line.kind], inPick(index) && styles.picked)}
                  data-line={line.number}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (line.number !== undefined) setLineMenu({ index, number: line.number, x: e.clientX, y: e.clientY });
                  }}
                  onMouseEnter={() => picking?.dragging && setPicking({ ...picking, to: index })}
                >
                  <span
                    className={styles.number}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setBody("");
                      setPicking({ from: index, to: index, dragging: true });
                    }}
                  >
                    {line.number}
                  </span>
                  <button className={styles.plus} title={l10n.diffCommentOn(line.number ?? 0)} data-action="comment-line" onClick={() => start(index)}>
                    <Plus size={12} />
                  </button>
                  <span className={styles.code}>{line.text || " "}</span>
                </div>
              )}
              {props.comments
                .filter((comment) => endOf(comment) === index)
                .map((comment) => (
                  <div key={comment.id} className={styles.comment} data-comment={comment.id}>
                    <div className={styles.commentHead}>
                      <span className={styles.who}>{where(comment.line, comment.code.length, comment.removed)}</span>
                      <span className={styles.chip}>{l10n.diffCommentStatus}</span>
                      <Button variant="quiet" className={styles.remove} onClick={() => props.onRemove(comment.id)}>
                        {l10n.diffCommentRemove}
                      </Button>
                    </div>
                    <div className={styles.commentBody}>{comment.body}</div>
                  </div>
                ))}
              {editorAt === index && picked[0]?.number !== undefined && (
                <div className={styles.comment}>
                  <div className={styles.commentHead}>
                    <span className={styles.who}>{where(picked[0].number, picked.length, picked[0].kind === "removed")}</span>
                  </div>
                  <TextArea
                    autoFocus
                    rows={3}
                    value={body}
                    placeholder={l10n.diffCommentPlaceholder}
                    data-field="review-comment"
                    onChange={(e) => setBody(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) add();
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setPicking(null);
                      }
                    }}
                  />
                  <div className={styles.commentActions}>
                    <Button onClick={() => setPicking(null)}>{l10n.cancel}</Button>
                    <Button variant="primary" disabled={!body.trim()} data-action="add-comment" onClick={add}>
                      {l10n.diffCommentAdd}
                    </Button>
                  </div>
                </div>
              )}
            </Fragment>
          ))}
          {lines && lines.length > LINES_SHOWN && <Note>{l10n.diffCut}</Note>}
        </div>
      )}
      {lineMenu && (
        <ContextMenu at={lineMenu} onClose={() => setLineMenu(null)} data-panel="diff-line-menu">
          <MenuItem icon={<Plus size={14} />} data-action="comment-line-menu" onClick={() => start(lineMenu.index)}>
            {l10n.diffCommentOn(lineMenu.number)}
          </MenuItem>
        </ContextMenu>
      )}
    </div>
  );
}
