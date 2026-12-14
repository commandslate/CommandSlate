/**
 * A path as it is shown: without [base] when it lies inside it. Under the
 * home folder that is how a person names where their repos are.
 */
export function within(path: string, base: string | undefined): string {
  if (!base) return path;
  const root = base.replace(/[\\/]+$/, "");
  const inside = path.length > root.length && path.toLowerCase().startsWith(root.toLowerCase()) && /[\\/]/.test(path.charAt(root.length));
  return inside ? path.slice(root.length + 1) : path;
}

/** A path's last part, on either separator: how a repo or folder is named in a list. */
export const leaf = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/**
 * A checkout's repo as it is shown: its name as spelt on disk. Its folder is
 * the record's key, lowercased on a case-insensitive disk, so it stays for
 * matching and asking the engine; an older engine sends no name.
 */
export const repoName = (checkout: { folder: string; name?: string }): string => checkout.name || leaf(checkout.folder);

/**
 * One of a thread's folders as it is shown. The thread keeps its folders
 * lowercased on a case-insensitive disk; the spelling comes from the record,
 * which keeps it as the folder went on, else its checkouts, else its
 * worktree's folder, else the project's folder list.
 */
export function folderName(
  thread: { folders?: string[]; worktrees?: { folder: string }[]; spelt?: Record<string, string> } | undefined,
  folder: string,
  checkouts: readonly { folder: string; name?: string }[] = [],
  projectFolders: readonly string[] = [],
): string {
  const key = pathKey(folder);
  // Older records may hold a worktree with no folder.
  const same = (path: string | undefined) => !!path && pathKey(path) === key;
  // As the record kept it when the folder went on the thread.
  const kept = Object.entries(thread?.spelt ?? {}).find(([k, v]) => same(k) && v)?.[1];
  if (kept) return leaf(kept);
  const checkout = checkouts.find((c) => same(c.folder) && c.name);
  if (checkout) return repoName(checkout);
  const spelt = thread?.worktrees?.find((w) => same(w.folder))?.folder ?? projectFolders.find(same);
  return leaf(spelt ?? folder);
}

/** The folder holding [path], on either separator; null for a filesystem or drive root. */
export function parent(path: string): string | null {
  const trimmed = path.replace(/[\\/]+$/, "");
  const at = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (at < 0 || at === trimmed.length - 1) return null;
  const head = trimmed.slice(0, at);
  // `/` and `C:\` keep their separator: without it they are not a folder.
  return head === "" || /^[A-Za-z]:$/.test(head) ? head + trimmed.charAt(at) : head;
}

const pathKey = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();

/** Whether two paths name one folder, as the engine compares them: either separator, any case. */
export const samePath = (a: string, b: string): boolean => pathKey(a) === pathKey(b);

/** Whether [path] is [folder] or lies anywhere inside it, compared as samePath does. */
export const isWithin = (path: string, folder: string): boolean => {
  const [p, f] = [pathKey(path), pathKey(folder)];
  return p === f || p.startsWith(`${f}/`);
};
