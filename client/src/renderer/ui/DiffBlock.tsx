import { useMemo, type ReactNode } from "react";

import { ChangeCount } from "./ChangeCount.tsx";
import { highlighted } from "./Code.tsx";
import styles from "./DiffBlock.module.scss";
import { DEFAULT_DIFF_LOOK, type DiffLook } from "./diffLook.ts";
import { useHighlighter } from "./highlighter.ts";

/** How many lines a diff adds and removes; headers (`+++`, `---`) do not count. */
function countDiff(diff: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) added++;
    else if (line.startsWith("-") && !line.startsWith("---")) removed++;
  }
  return { added, removed };
}

/** A diff's own "+12 −3", counted from its lines. */
export function DiffCount(props: { diff: string }) {
  return <ChangeCount {...countDiff(props.diff)} />;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

type Row = {
  line: string;
  change?: "added" | "removed" | "hunk";
  /** A line of the file as the reader names it; absent on a header, which is about lines and is not one. */
  kind?: "add" | "remove" | "context";
  /** The file's names or a hunk's `@@` line, which a look can leave out. */
  header?: boolean;
  old?: number;
  new?: number;
};

/** A diff's lines, each with its number in the file before and after, counted on from the hunk header over it. */
function rowsOf(diff: string): Row[] {
  let before: number | undefined;
  let after: number | undefined;
  // A diff ends in a newline, which is not a line of its own.
  return diff.replace(/\n$/, "").split("\n").map((line): Row => {
    const change = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : undefined;
    const hunk = HUNK.exec(line);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
    }
    if (line.startsWith("@@")) return { line, change: "hunk", header: true };
    // The file's names over the first hunk.
    if (before === undefined && (line.startsWith("+++") || line.startsWith("---"))) return { line, change, header: true };
    // `\ No newline at end of file`.
    if (line.startsWith("\\")) return { line, change };
    if (change === "added") return { line, change, kind: "add", new: after === undefined ? undefined : after++ };
    if (change === "removed") return { line, change, kind: "remove", old: before === undefined ? undefined : before++ };
    return { line, kind: "context", old: before === undefined ? undefined : before++, new: after === undefined ? undefined : after++ };
  });
}

/** Past this a diff's code is not coloured: colouring it line by line would stall the window. */
const COLOR_UP_TO_CHARS = 200_000;

type Props = { diff: string; path?: string; repo?: string; look?: DiffLook };

/**
 * The changed lines of an edit, one row a line, drawn as its [look] says
 * (as a diff has always been drawn, with none). Given the file's [path], its
 * selected lines can be cited into the composer (chat/_lib/citeSelection.ts),
 * with their numbers where the diff has hunk headers to count from, and its
 * code can be coloured by the file's language.
 */
export function DiffBlock(props: Props) {
  // The highlighter is its own chunk: only a diff that colours its code asks for it.
  return props.look?.colors && props.path && props.diff.length <= COLOR_UP_TO_CHARS ? <ColoredLines {...props} path={props.path} /> : <Lines {...props} />;
}

function ColoredLines(props: Props & { path: string }) {
  // Read so the lines redraw, coloured, once the highlighter loads.
  const highlighter = useHighlighter();
  const { path } = props;
  const paint = useMemo(() => (highlighter ? (text: string) => highlighted(path, text) : undefined), [highlighter, path]);
  return <Lines {...props} paint={paint} />;
}

function Lines(props: Props & { paint?: (text: string) => ReactNode }) {
  const { paint } = props;
  const look = props.look ?? DEFAULT_DIFF_LOOK;
  const rows = useMemo(() => rowsOf(props.diff), [props.diff]);
  const lines = useMemo(() => {
    let shown = 0;
    return rows.map((row, index) => {
      if (row.header && !look.headers) {
        // Under the first lines shown, a hunk left out still breaks the run of lines.
        return row.change === "hunk" && shown > 0 ? <span key={index} className={styles.skip} aria-hidden /> : null;
      }
      shown++;
      return (
        <span
          key={index}
          className={styles.line}
          data-change={row.change}
          data-cite-row={row.kind && ""}
          data-kind={row.kind}
          data-old={row.old}
          data-new={row.new}
          data-number={look.numbers ? (row.kind === "remove" ? row.old : row.new) : undefined}
        >
          {row.kind ? (
            <>
              <span className={styles.sign}>{row.line.slice(0, 1) || " "}</span>
              <span className={styles.code} data-cite-text>
                {paint ? paint(row.line.slice(1)) : row.line.slice(1)}
              </span>
            </>
          ) : (
            row.line || " "
          )}
        </span>
      );
    });
  }, [rows, look.headers, look.numbers, paint]);
  return (
    <pre
      className={styles.diff}
      data-cite={props.path ? "diff" : undefined}
      data-cite-path={props.path}
      data-cite-repo={props.repo}
      data-numbers={look.numbers || undefined}
      data-marks={look.marks}
      data-wrap={look.wrap || undefined}
      data-colors={paint ? "" : undefined}
      data-density={look.density}
      data-diff-height={look.height}
    >
      {lines}
    </pre>
  );
}
