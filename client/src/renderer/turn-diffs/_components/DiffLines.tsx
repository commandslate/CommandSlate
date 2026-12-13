import { memo, useEffect, useMemo, useRef, useState } from "react";

import { l10n } from "../../l10n.ts";
import { Button } from "../../ui/Button.tsx";
import { HIGHLIGHT_UP_TO_CHARS, highlighted } from "../../ui/Code.tsx";
import { useHighlighter } from "../../ui/highlighter.ts";
import { skippedBefore, splitRows, unifiedRows, type Cell, type PatchFile } from "../_lib/patch.ts";
type PatchHunk = PatchFile["hunks"][number];
import styles from "./DiffLines.module.scss";

const GLYPH = { add: "+", remove: "-", context: " " };
const INITIAL_LINES = 1500;

/**
 * A file's changed lines with their numbers, in one column or side by side,
 * and a rule wherever unchanged lines are skipped. Side by side always wraps:
 * each half is too narrow to scroll. Selected lines can be cited into the
 * composer, whole and with their numbers (chat/_lib/citeSelection.ts).
 */
export function DiffLines(props: { file: PatchFile; split: boolean; wrap: boolean; repo?: string }) {
  const { file, split } = props;
  // The rows colour their code once the highlighter loads; reading it redraws them then.
  const highlighter = useHighlighter();
  const [limit, setLimit] = useState(INITIAL_LINES);
  useEffect(() => setLimit(INITIAL_LINES), [file]);

  const { totalChars, totalLines, hunkMeta } = useMemo(() => {
    let chars = 0;
    let lines = 0;
    let oldEnd = 1;
    let newEnd = 1;
    const meta = file.hunks.map((hunk) => {
      const skipped = skippedBefore(hunk, oldEnd, newEnd);
      const startLine = lines;
      for (const l of hunk.lines) chars += l.text.length;
      lines += hunk.lines.length;
      oldEnd = hunk.oldStart + hunk.oldLines;
      newEnd = hunk.newStart + hunk.newLines;
      return { hunk, skipped, startLine };
    });
    return { totalChars: chars, totalLines: lines, hunkMeta: meta };
  }, [file]);

  const allowHighlight = Boolean(highlighter) && totalChars <= HIGHLIGHT_UP_TO_CHARS;
  const visibleHunks = useMemo(() => hunkMeta.filter((m) => m.startLine < limit), [hunkMeta, limit]);

  return (
    <div className={styles.lines} data-wrap={props.wrap || split} data-layout={split ? "split" : "unified"} data-cite="diff" data-cite-path={file.path} data-cite-repo={props.repo}>
      <div className={styles.rows}>
        {visibleHunks.map(({ hunk, skipped, startLine }, h) => (
          <HunkView
            key={h}
            hunk={hunk}
            skipped={skipped}
            maxLines={Math.max(0, limit - startLine)}
            split={split}
            name={file.path}
            allowHighlight={allowHighlight}
          />
        ))}
        {totalLines > limit && (
          <div className={styles.gap}>
            <Button onClick={() => setLimit((n) => n + INITIAL_LINES)}>{l10n.showMore}</Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** One hunk, highlighting its lines lazily once it scrolls near the viewport. */
const HunkView = memo(function HunkView(props: {
  hunk: PatchHunk;
  skipped: number;
  maxLines: number;
  split: boolean;
  name: string;
  allowHighlight: boolean;
}) {
  const { hunk, skipped, maxLines, split, name, allowHighlight } = props;
  const host = useRef<HTMLDivElement>(null);
  const [inView, setInView] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (!allowHighlight || inView) return;
    const el = host.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setInView(true);
      return;
    }
    const obs = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        obs.disconnect();
        setInView(true);
      },
      { rootMargin: "400px 0px" },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [allowHighlight, inView]);

  const colour = allowHighlight && inView;
  const sliced = useMemo(() => (hunk.lines.length > maxLines ? hunk.lines.slice(0, maxLines) : hunk.lines), [hunk.lines, maxLines]);
  const content = useMemo(() => {
    if (split) {
      return splitRows(sliced).map(([left, right], i) => (
        <div key={i} className={styles.pair}>
          <Side cell={left} number={left?.line.oldLine} name={name} colour={colour} />
          <Side cell={right} number={right?.line.newLine} name={name} colour={colour} />
        </div>
      ));
    }
    return unifiedRows(sliced).map((cell, i) => (
      <Row key={i} cell={cell} number={cell.line.kind === "remove" ? cell.line.oldLine : cell.line.newLine} name={name} colour={colour} />
    ));
  }, [sliced, split, name, colour]);

  return (
    <div ref={host}>
      {skipped > 0 && <div className={styles.gap}>{l10n.unmodifiedLines(skipped)}</div>}
      {content}
    </div>
  );
});

const Side = memo(function Side(props: { cell: Cell | null; number?: number; name: string; colour: boolean }) {
  return <div className={styles.side}>{props.cell ? <Row cell={props.cell} number={props.number} name={props.name} colour={props.colour} /> : <div className={styles.blank} />}</div>;
});

/** One line: its number, how it changed, and its code with the rewritten part on a stronger wash. */
const Row = memo(function Row(props: { cell: Cell; number?: number; name: string; colour: boolean }) {
  const { line, changed } = props.cell;
  const text = line.text;
  const marked = changed && changed[0] < changed[1];
  const render = (s: string) => (props.colour ? highlighted(props.name, s) : s);
  return (
    <div className={styles.row} data-kind={line.kind} data-cite-row data-old={line.oldLine} data-new={line.newLine}>
      <span className={styles.number}>{props.number}</span>
      <span className={styles.glyph}>{GLYPH[line.kind]}</span>
      <code className={styles.code} data-cite-text>
        {/* Each piece is coloured alone, so a token the span cuts may lose its colour. */}
        {!text ? " " : marked ? (
          <>
            {render(text.slice(0, changed[0]))}
            <mark>{render(text.slice(changed[0], changed[1]))}</mark>
            {render(text.slice(changed[1]))}
          </>
        ) : (
          render(text)
        )}
      </code>
    </div>
  );
});
