// git's unified patch read into files, hunks and numbered lines, so a
// diff can be drawn with its line numbers, side by side or in one column.

export type DiffLine = {
  kind: "add" | "remove" | "context";
  text: string;
  /** Its line in the file before; absent on an added line. */
  oldLine?: number;
  /** Its line in the file after; absent on a removed line. */
  newLine?: number;
};

type Hunk = { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] };

export type Change = "added" | "deleted" | "renamed" | "modified";

export type PatchFile = {
  path: string;
  /** The name a renamed file had. */
  oldPath?: string;
  change: Change;
  added: number;
  removed: number;
  binary: boolean;
  hunks: Hunk[];
  /** This file's own part of the patch, as git printed it. */
  raw: string;
};

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** A path as git prints it in a header: quoted when it holds an odd character. */
function unquote(path: string): string {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  try {
    return JSON.parse(path) as string;
  } catch {
    return path.slice(1, -1);
  }
}

const side = (text: string, lead: "a/" | "b/"): string | undefined => {
  const path = unquote(text.trim());
  return path === "/dev/null" ? undefined : path.startsWith(lead) ? path.slice(2) : path;
};

function readFile(raw: string): PatchFile {
  const lines = raw.replace(/\n$/, "").split("\n");
  const file: PatchFile = { path: "", change: "modified", added: 0, removed: 0, binary: false, hunks: [], raw };
  // `diff --git a/<old> b/<new>`: the b side names the file when no other header does.
  const header = lines[0] ?? "";
  const at = header.lastIndexOf(" b/");
  if (at >= 0) file.path = unquote(header.slice(at + 3));
  let hunk: Hunk | null = null;
  let oldLine = 0;
  let newLine = 0;
  for (const line of lines.slice(1)) {
    if (hunk === null || line.startsWith("@@")) {
      const start = HUNK.exec(line);
      if (start) {
        hunk = { oldStart: Number(start[1]), oldLines: Number(start[2] ?? 1), newStart: Number(start[3]), newLines: Number(start[4] ?? 1), lines: [] };
        file.hunks.push(hunk);
        oldLine = hunk.oldStart;
        newLine = hunk.newStart;
        continue;
      }
      if (hunk === null) {
        if (line.startsWith("new file mode")) file.change = "added";
        else if (line.startsWith("deleted file mode")) file.change = "deleted";
        else if (line.startsWith("rename from ")) {
          file.change = "renamed";
          file.oldPath = unquote(line.slice("rename from ".length));
        } else if (line.startsWith("rename to ")) file.path = unquote(line.slice("rename to ".length));
        else if (line.startsWith("Binary files ") || line.startsWith("GIT binary patch")) file.binary = true;
        else if (line.startsWith("--- ")) file.path = side(line.slice(4), "a/") ?? file.path;
        else if (line.startsWith("+++ ")) file.path = side(line.slice(4), "b/") ?? file.path;
        continue;
      }
    }
    const text = line.slice(1);
    if (line.startsWith("+")) {
      hunk.lines.push({ kind: "add", text, newLine: newLine++ });
      file.added++;
    } else if (line.startsWith("-")) {
      hunk.lines.push({ kind: "remove", text, oldLine: oldLine++ });
      file.removed++;
    } else if (line.startsWith(" ") || line === "") {
      hunk.lines.push({ kind: "context", text, oldLine: oldLine++, newLine: newLine++ });
    }
    // `\ No newline at end of file` is about the line before it, not a line.
  }
  return file;
}

/** Every file a patch changes, in git's order. */
export function parsePatch(patch: string): PatchFile[] {
  const starts: number[] = [];
  const mark = "diff --git ";
  const after = (from: number) => {
    const next = patch.indexOf(`\n${mark}`, from);
    return next < 0 ? -1 : next + 1;
  };
  for (let at = patch.startsWith(mark) ? 0 : after(0); at >= 0; at = after(at)) starts.push(at);
  return starts.map((start, i) => readFile(patch.slice(start, starts[i + 1])));
}

/** A row in one column, or one side of a side-by-side row, with the part of the line that was rewritten. */
export type Cell = { line: DiffLine; changed?: [number, number] };

/** A hunk as runs: removals, the additions after them, then one line of context. */
function* runs(lines: DiffLine[]): Generator<[DiffLine[], DiffLine[], DiffLine | null]> {
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  for (const line of lines) {
    if (line.kind === "remove") {
      if (added.length > 0) {
        yield [removed, added, null];
        removed = [];
        added = [];
      }
      removed.push(line);
    } else if (line.kind === "add") added.push(line);
    else {
      yield [removed, added, line];
      removed = [];
      added = [];
    }
  }
  if (removed.length > 0 || added.length > 0) yield [removed, added, null];
}

/**
 * For each removal paired with an addition, the span that differs on each
 * side, when the two share enough to be read as one line rewritten.
 */
function pairMarks(removed: DiffLine[], added: DiffLine[]): Map<number, [[number, number], [number, number]]> {
  const marks = new Map<number, [[number, number], [number, number]]>();
  for (let i = 0; i < Math.min(removed.length, added.length); i++) {
    const a = removed[i].text;
    const b = added[i].text;
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    let end = 0;
    while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
    const longest = Math.max(a.length, b.length);
    if (longest === 0 || (start + end) * 10 < longest * 4) continue;
    marks.set(i, [
      [start, a.length - end],
      [start, b.length - end],
    ]);
  }
  return marks;
}

/** One column: each run's removals, then its additions, then its context. */
export function unifiedRows(lines: DiffLine[]): Cell[] {
  const rows: Cell[] = [];
  for (const [removed, added, context] of runs(lines)) {
    const marks = pairMarks(removed, added);
    removed.forEach((line, i) => rows.push({ line, changed: marks.get(i)?.[0] }));
    added.forEach((line, i) => rows.push({ line, changed: marks.get(i)?.[1] }));
    if (context) rows.push({ line: context });
  }
  return rows;
}

/** Side by side: a removal beside the addition that replaced it, and a blank side where one run is longer. */
export function splitRows(lines: DiffLine[]): [Cell | null, Cell | null][] {
  const rows: [Cell | null, Cell | null][] = [];
  for (const [removed, added, context] of runs(lines)) {
    const marks = pairMarks(removed, added);
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push([i < removed.length ? { line: removed[i], changed: marks.get(i)?.[0] } : null, i < added.length ? { line: added[i], changed: marks.get(i)?.[1] } : null]);
    }
    if (context) rows.push([{ line: context }, { line: context }]);
  }
  return rows;
}

/** The lines a hunk skips before it starts; git counts a side from 0 when it is empty. */
export function skippedBefore(hunk: Hunk, oldEnd: number, newEnd: number): number {
  return hunk.oldStart === 0 ? hunk.newStart - newEnd : hunk.newStart === 0 ? hunk.oldStart - oldEnd : hunk.newStart - newEnd;
}
