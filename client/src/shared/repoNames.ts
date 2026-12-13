const parts = (folder: string): string[] => folder.split(/[\\/]+/).filter(Boolean);

/**
 * Names a workspace's [folders] as the Repositories menu lists them, in their
 * order: each by its own name, and ones that share a name by their parent
 * folder too (`work/api`, `oss/api`).
 */
export function repoNames(folders: readonly string[]): { folder: string; name: string }[] {
  const base = (folder: string) => parts(folder).at(-1) ?? folder;
  const count = new Map<string, number>();
  for (const folder of folders) count.set(base(folder), (count.get(base(folder)) ?? 0) + 1);
  return folders.map((folder) => {
    const name = base(folder);
    if ((count.get(name) ?? 0) < 2) return { folder, name };
    const parent = parts(folder).at(-2);
    return { folder, name: parent ? `${parent}/${name}` : name };
  });
}
