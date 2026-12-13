/** A title is cut here, at the last whole word that fits. */
const MAX = 60;

/**
 * A thread's first title, from the request that started it: its first line,
 * cut at a word. It stands until the thread is renamed.
 */
export function titleOf(request: string): string {
  const line =
    request
      .split("\n")
      .map((l) => l.trim())
      .find(Boolean) ?? "";
  if (line.length <= MAX) return line;
  const cut = line.slice(0, MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}
