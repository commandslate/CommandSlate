/** A branch on the remote a request can go into. */
export type MergeTarget = { name: string; isDefault: boolean };

/** Reads origin's branches newest commit first, for [mergeTargets]. */
export const TARGET_REFS_ARGS = ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes/origin"];
/** Reads origin's default branch (`origin/main`), for [mergeTargets]. */
export const TARGET_DEFAULT_ARGS = ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"];

/**
 * The remote's branches from `for-each-ref` lines (newest commit first) as
 * request targets: the default first, then the most recently committed;
 * [branch] itself and `origin/HEAD` are left out.
 */
export function mergeTargets(refs: string, defaultRef: string, branch: string | undefined): MergeTarget[] {
  const fallback = defaultRef.trim().replace(/^origin\//, "");
  const names = refs
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("origin/"))
    .map((line) => line.slice("origin/".length))
    .filter((name, i, all) => name && name !== "HEAD" && name !== branch && all.indexOf(name) === i);
  const ordered = [...names.filter((name) => name === fallback), ...names.filter((name) => name !== fallback)];
  return ordered.map((name) => ({ name, isDefault: name === fallback }));
}
