// What a branch changed against its target, for the Diff dialog: the files
// with their counts first, each file's lines only when it is opened.
import { gitRead } from "../store.ts";
import { parseStatus } from "./gitStatus.ts";

/** Which changes are counted: everything since the target, only what is committed, or only what is not. */
export type Scope = "all" | "committed" | "uncommitted";

export type FileChange = {
  path: string;
  /** A, M or D; an untracked file reads A. */
  status: string;
  added: number;
  removed: number;
  binary: boolean;
  untracked: boolean;
};

export type Summary = {
  /** Where the branch left the target; empty when the two share no history. */
  base: string;
  commits: number;
  files: FileChange[];
  added: number;
  removed: number;
};

/** How many untracked files have their lines counted; past it they read as zero until opened. */
const UNTRACKED_COUNTED = 60;

const range = (scope: Scope, base: string): string[] => (scope === "committed" ? [base, "HEAD"] : scope === "uncommitted" ? ["HEAD"] : [base]);

/** `--numstat` lines: added, removed (both `-` for a binary file), then the path. */
function parseNumstat(out: string): Map<string, { added: number; removed: number; binary: boolean }> {
  const counts = new Map<string, { added: number; removed: number; binary: boolean }>();
  for (const line of out.split("\n")) {
    const [added, removed, ...path] = line.split("\t");
    if (!added || removed === undefined || path.length === 0) continue;
    counts.set(path.join("\t"), { added: Number(added) || 0, removed: Number(removed) || 0, binary: added === "-" });
  }
  return counts;
}

/**
 * What a branch is diffed from against [target], by the
 * workspace's Diff base. Remote is `origin/<target>` where that ref exists,
 * else `<target>`; local is `<target>` where it exists, else
 * `origin/<target>`. Nothing fetches.
 */
async function diffRefFor(dir: string, target: string, local: boolean): Promise<string> {
  if (target === "HEAD") return target;
  const exists = async (ref: string) => (await gitRead(dir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => null))?.exitCode === 0;
  const remote = `origin/${target}`;
  if (local) return (await exists(target)) || !(await exists(remote)) ? target : remote;
  return (await exists(remote)) ? remote : target;
}

/** [local] is the workspace's Diff base set to Local main, or a thread that merges to main. */
export async function readSummary(dir: string, target: string, scope: Scope, local = false): Promise<Summary> {
  const ref = await diffRefFor(dir, target, local);
  const merge = await gitRead(dir, ["merge-base", ref, "HEAD"]);
  const base = merge.exitCode === 0 ? merge.stdout.trim() : "";
  // No shared history: only what is uncommitted can be told apart.
  const from = range(base ? scope : "uncommitted", base);
  const [names, numbers, counted, status] = await Promise.all([
    gitRead(dir, ["diff", "--name-status", "--no-renames", ...from]),
    gitRead(dir, ["diff", "--numstat", "--no-renames", ...from]),
    base ? gitRead(dir, ["rev-list", "--count", `${base}..HEAD`]) : null,
    scope === "committed" ? null : gitRead(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]),
  ]);
  const counts = parseNumstat(numbers.stdout);
  const files: FileChange[] = [];
  for (const line of names.stdout.split("\n")) {
    const [status, path] = line.split("\t");
    if (!status || !path) continue;
    files.push({ path, status: status[0]!, untracked: false, ...(counts.get(path) ?? { added: 0, removed: 0, binary: false }) });
  }
  const untracked = status ? parseStatus(status.stdout).changes.filter((c) => c.untracked) : [];
  const sized = await Promise.all(
    untracked.slice(0, UNTRACKED_COUNTED).map((c) => gitRead(dir, ["diff", "--no-index", "--numstat", "--", "/dev/null", c.path]).catch(() => null)),
  );
  untracked.forEach((change, i) => {
    const size = [...parseNumstat(sized[i]?.stdout ?? "").values()][0];
    files.push({ path: change.path, status: "A", untracked: true, added: size?.added ?? 0, removed: 0, binary: size?.binary ?? false });
  });
  files.sort((a, b) => b.added + b.removed - (a.added + a.removed) || a.path.localeCompare(b.path));
  return {
    base,
    commits: Number(counted?.stdout.trim()) || 0,
    files,
    added: files.reduce((n, f) => n + f.added, 0),
    removed: files.reduce((n, f) => n + f.removed, 0),
  };
}

/** The arguments that diff one file of a summary. */
export function fileDiffArgs(file: FileChange, scope: Scope, base: string): string[] {
  if (file.untracked) return ["diff", "--no-index", "--", "/dev/null", file.path];
  return ["diff", "--no-renames", ...range(base ? scope : "uncommitted", base), "--", file.path];
}

export type DiffLine = {
  kind: "hunk" | "added" | "removed" | "context";
  text: string;
  /** The line's number in the new file; in the old one for a removed line. */
  number?: number;
};

/** A file's diff from its first hunk on, each line with its number. */
export function parseDiff(text: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let [before, after] = [0, 0];
  let inHunk = false;
  for (const raw of text.replace(/\n$/, "").split("\n")) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(raw);
    if (hunk) {
      [before, after, inHunk] = [Number(hunk[1]), Number(hunk[2]), true];
      lines.push({ kind: "hunk", text: raw });
    } else if (!inHunk || raw.startsWith("\\")) {
      continue;
    } else if (raw.startsWith("+")) {
      lines.push({ kind: "added", text: raw.slice(1), number: after++ });
    } else if (raw.startsWith("-")) {
      lines.push({ kind: "removed", text: raw.slice(1), number: before++ });
    } else {
      lines.push({ kind: "context", text: raw.slice(1), number: after++ });
      before++;
    }
  }
  return lines;
}

/**
 * A comment on a run of lines of one file's diff, waiting to be sent with
 * the review. `code` holds the run, one entry per line from `line` on.
 */
export type ReviewComment = { id: string; path: string; line: number; removed: boolean; code: string[]; body: string };

/** A comment's id, in the shape the app's review turns carry. */
export const newCommentId = () => `rc-${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}`;

/**
 * The one message a review sends: each comment
 * numbered with its id, file, line, fenced code and quoted text.
 * Agent-facing, so English by design.
 */
export function reviewMessage(comments: ReviewComment[]): string {
  const sorted = [...comments].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const files = new Set(sorted.map((c) => c.path)).size;
  const count = sorted.length === 1 ? "1 comment" : `${sorted.length} comments`;
  const out = [
    `Code review: ${count} on ${files === 1 ? "1 file" : `${files} files`}.`,
    `Address each comment in the code. Then reply with one line per comment, starting with its id (e.g. ${sorted[0]?.id}), saying what you changed - or why you left it.`,
  ];
  sorted.forEach((c, i) => {
    let fence = "```";
    while (c.code.some((line) => line.includes(fence))) fence += "`";
    const extension = /\.([a-z0-9+#-]{1,10})$/i.exec(c.path)?.[1]?.toLowerCase() ?? "";
    const last = c.line + c.code.length - 1;
    const width = String(last).length;
    out.push(
      "",
      `${i + 1}. [${c.id}] ${c.path}, ${last > c.line ? `lines ${c.line}-${last}` : `line ${c.line}`}${c.removed ? " (removed lines; numbers are in the old version)" : ""}`,
      fence + extension,
      ...c.code.map((line, k) => `${String(c.line + k).padStart(width)}  ${line}`),
      fence,
      ...c.body.trim().split("\n").map((line) => `> ${line}`),
    );
  });
  return out.join("\n");
}
