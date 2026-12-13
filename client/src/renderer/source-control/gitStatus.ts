/** One file on one side of the index: a file changed on both sides is two of these. */
export type Change = {
  path: string;
  /** M, A, D, R, C, or U for an untracked file. */
  status: string;
  staged: boolean;
  untracked: boolean;
  conflicted: boolean;
};

export type Status = { staged: Change[]; changes: Change[] };

/** The XY pairs git gives a file both sides changed. */
const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** `git status --porcelain=v1 -z`, split into what is staged and what is not. */
export function parseStatus(out: string): Status {
  const status: Status = { staged: [], changes: [] };
  const parts = out.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!;
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    const path = entry.slice(3);
    // A rename's old path follows as its own entry.
    if (xy.includes("R") || xy.includes("C")) i++;
    if (xy === "??") {
      status.changes.push({ path, status: "U", staged: false, untracked: true, conflicted: false });
    } else if (CONFLICTS.has(xy)) {
      status.changes.push({ path, status: "!", staged: false, untracked: false, conflicted: true });
    } else {
      const [index, tree] = [xy[0]!, xy[1]!];
      if (index !== " ") status.staged.push({ path, status: index, staged: true, untracked: false, conflicted: false });
      if (tree !== " ") status.changes.push({ path, status: tree, staged: false, untracked: false, conflicted: false });
    }
  }
  return status;
}

/** The arguments that diff one change: the index against HEAD when staged, the tree against the index when not. */
export function diffArgs(change: Change): string[] {
  // An untracked file has no other side, so it is diffed against nothing.
  if (change.untracked) return ["diff", "--no-index", "--", "/dev/null", change.path];
  return change.staged ? ["diff", "--cached", "--", change.path] : ["diff", "--", change.path];
}
