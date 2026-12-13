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
