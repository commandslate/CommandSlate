// A reviewed file's patch as rows to draw and to comment on.
import type { PullRequestDraftComment } from "../../../../engine/wire.ts";
import { parsePatch, skippedBefore, type DiffLine } from "../../../turn-diffs/_lib/patch.ts";

export type Side = PullRequestDraftComment["side"];

export type Row = { kind: "gap"; skipped: number } | { kind: "line"; line: DiffLine; hunk: number };

export function rowsOf(path: string, patch: string): Row[] {
  const file = parsePatch(`diff --git a/${path} b/${path}\n${patch}`)[0];
  const rows: Row[] = [];
  let oldEnd = 1;
  let newEnd = 1;
  file?.hunks.forEach((hunk, h) => {
    const skipped = skippedBefore(hunk, oldEnd, newEnd);
    if (h > 0 || skipped > 0) rows.push({ kind: "gap", skipped });
    for (const line of hunk.lines) rows.push({ kind: "line", line, hunk: h });
    oldEnd = hunk.oldStart + hunk.oldLines;
    newEnd = hunk.newStart + hunk.newLines;
  });
  return rows;
}

export const sideOf = (line: DiffLine): Side => (line.kind === "remove" ? "old" : "new");
export const numberOf = (line: DiffLine): number => (line.kind === "remove" ? line.oldLine : line.newLine) ?? 0;

/** The lines from row [from] to row [to] a comment can sit on: those on the side of the first, in its hunk. */
export function runOf(rows: Row[], from: number, to: number): DiffLine[] {
  const start = rows[from];
  if (start?.kind !== "line") return [];
  const side = sideOf(start.line);
  const taken: DiffLine[] = [];
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) {
    const row = rows[i];
    if (row?.kind === "line" && row.hunk === start.hunk && sideOf(row.line) === side) taken.push(row.line);
  }
  return taken;
}

/** The row showing line [number] of [side], or -1. */
export const rowAt = (rows: Row[], side: Side, number: number): number =>
  rows.findIndex((r) => r.kind === "line" && (side === "old" ? r.line.kind === "remove" && r.line.oldLine === number : r.line.newLine === number));
