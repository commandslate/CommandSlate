import { Plus } from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import { l10n } from "../../../l10n.ts";
import type { DiffLine } from "../../../turn-diffs/_lib/patch.ts";
import { Button } from "../../../ui/Button.tsx";
import { HIGHLIGHT_UP_TO_CHARS, highlighted } from "../../../ui/Code.tsx";
import { useHighlighter } from "../../../ui/highlighter.ts";
import { ContextMenu, MenuItem } from "../../../ui/Menu.tsx";
import { numberOf, runOf, type Row } from "../_lib/rows.ts";
import styles from "./ReviewLines.module.scss";

/** How many rows of one file are drawn at first, and with each Show more. */
const ROWS_SHOWN = 1500;
const GLYPH = { add: "+", remove: "-", context: " " };

type Pick = { from: number; to: number };

const indexOf = (e: MouseEvent, within: string): number => {
  const target = e.target as HTMLElement;
  return target.closest(within) ? Number(target.closest<HTMLElement>("[data-row]")?.dataset.row ?? -1) : -1;
};

/**
 * A reviewed file's lines, each with its number in both versions. A comment
 * starts from a line's +, its right-click menu, or a drag down the numbers for
 * several. [under] is what sits below a row: comments and conversations.
 */
export function ReviewLines(props: { path: string; rows: Row[]; onStart: ((run: DiffLine[]) => void) | null; under: ReadonlyMap<number, ReactNode> }) {
  const { rows, onStart } = props;
  const [limit, setLimit] = useState(ROWS_SHOWN);
  const [pick, setPick] = useState<Pick | null>(null);
  const [menu, setMenu] = useState<{ index: number; x: number; y: number } | null>(null);
  const highlighter = useHighlighter();
  const colour = useMemo(() => rows.reduce((n, r) => n + (r.kind === "line" ? r.line.text.length : 0), 0) <= HIGHLIGHT_UP_TO_CHARS, [rows]) && highlighter !== null;

  const start = (from: number, to = from) => {
    const run = runOf(rows, from, to);
    if (run.length > 0) onStart?.(run);
  };
  // The drag may end anywhere in the window.
  const ended = useRef(() => {});
  ended.current = () => {
    if (pick) start(pick.from, pick.to);
    setPick(null);
  };
  const dragging = pick !== null;
  useEffect(() => {
    if (!dragging) return;
    const end = () => ended.current();
    window.addEventListener("mouseup", end);
    return () => window.removeEventListener("mouseup", end);
  }, [dragging]);
  const picked = useMemo(() => new Set(pick ? runOf(rows, pick.from, pick.to) : []), [rows, pick]);

  const menuRow = menu ? rows[menu.index] : undefined;
  return (
    <div
      className={styles.lines}
      onClick={(e) => {
        const index = indexOf(e, "[data-action='comment-line']");
        if (index >= 0) start(index);
      }}
      onMouseDown={(e) => {
        const index = e.button === 0 && onStart ? indexOf(e, "[data-numbers]") : -1;
        if (index < 0) return;
        e.preventDefault();
        setPick({ from: index, to: index });
      }}
      onMouseOver={(e) => {
        const index = pick ? indexOf(e, "[data-row]") : -1;
        if (pick && index >= 0 && index !== pick.to) setPick({ ...pick, to: index });
      }}
      onContextMenu={(e) => {
        const index = onStart ? indexOf(e, "[data-row]") : -1;
        if (index < 0) return;
        e.preventDefault();
        setMenu({ index, x: e.clientX, y: e.clientY });
      }}
    >
      {rows.slice(0, limit).map((row, i) => (
        <Fragment key={i}>
          {row.kind === "gap" ? (
            <div className={styles.gap}>{row.skipped > 0 && l10n.unmodifiedLines(row.skipped)}</div>
          ) : (
            <Line index={i} line={row.line} path={props.path} colour={colour} picked={picked.has(row.line)} commentable={onStart !== null} />
          )}
          {props.under.has(i) && <div className={styles.under}>{props.under.get(i)}</div>}
        </Fragment>
      ))}
      {rows.length > limit && (
        <div className={styles.gap}>
          <Button data-action="show-more-lines" onClick={() => setLimit((n) => n + ROWS_SHOWN)}>
            {l10n.showMore}
          </Button>
        </div>
      )}
      {menu && menuRow?.kind === "line" && (
        <ContextMenu at={menu} onClose={() => setMenu(null)} data-panel="review-line-menu">
          <MenuItem icon={<Plus size={14} />} data-action="comment-line-menu" onClick={() => start(menu.index)}>
            {l10n.diffCommentOn(numberOf(menuRow.line))}
          </MenuItem>
        </ContextMenu>
      )}
    </div>
  );
}

const Line = memo(function Line(props: { index: number; line: DiffLine; path: string; colour: boolean; picked: boolean; commentable: boolean }) {
  const { line } = props;
  return (
    <div className={styles.row} data-row={props.index} data-kind={line.kind} data-old={line.oldLine} data-new={line.newLine} data-picked={props.picked || undefined}>
      <span className={styles.numbers} data-numbers>
        <span>{line.oldLine}</span>
        <span>{line.newLine}</span>
      </span>
      {props.commentable ? (
        <button className={styles.plus} title={l10n.pullRequests.reviewing.startComment(numberOf(line))} data-action="comment-line">
          <Plus size={12} />
        </button>
      ) : (
        <span className={styles.plus} />
      )}
      <span className={styles.glyph}>{GLYPH[line.kind]}</span>
      <code className={styles.code}>{line.text ? (props.colour ? highlighted(props.path, line.text) : line.text) : " "}</code>
    </div>
  );
});
