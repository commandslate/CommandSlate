// What the search modal finds across the open thread's repos: files by
// name, and lines by what they hold.
import { grepFiles, searchFiles, type LineHit } from "../../explorer/_lib/files.ts";

/** How many files by name are offered, so the lines under them stay in reach. */
const MAX_FILES = 8;

/** Lines are only searched from this many characters, as the engine asks. */
const MIN_CONTENT_CHARS = 3;

type FileFound = { repo: string; path: string };
export type LineFound = LineHit & { repo: string };

export type Found = {
  files: FileFound[];
  lines: LineFound[];
  /** Whether there were more lines than came back. */
  capped: boolean;
};

/** One thing Enter opens: a file, or a file at a line. */
export type Target = { repo: string; path: string; line?: number };

export async function find(repos: string[], query: string): Promise<Found> {
  const [names, lines] = await Promise.all([
    Promise.all(repos.map(async (repo) => ({ repo, hits: await searchFiles(repo, query) }))),
    query.length < MIN_CONTENT_CHARS ? [] : Promise.all(repos.map(async (repo) => ({ repo, hits: await grepFiles(repo, query) }))),
  ]);
  return {
    files: names.flatMap(({ repo, hits }) => (hits?.paths ?? []).map((path) => ({ repo, path }))).slice(0, MAX_FILES),
    lines: lines.flatMap(({ repo, hits }) => (hits?.matches ?? []).map((hit) => ({ ...hit, repo }))),
    capped: lines.some(({ hits }) => hits?.truncated),
  };
}

/** The lines in the order they came, gathered under the file each is in. */
export function byFile(lines: LineFound[]): { repo: string; path: string; lines: LineFound[] }[] {
  const groups = new Map<string, { repo: string; path: string; lines: LineFound[] }>();
  for (const line of lines) {
    const key = `${line.repo}\n${line.path}`;
    const group = groups.get(key) ?? { repo: line.repo, path: line.path, lines: [] };
    group.lines.push(line);
    groups.set(key, group);
  }
  return [...groups.values()];
}
