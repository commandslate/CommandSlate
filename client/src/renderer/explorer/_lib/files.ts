// The Explorer's reads, each one `threadWork` answer about the open thread.
// A repo is named by its folder's name and a path is relative to its
// checkout; the engine refuses a path that leaves it.
import { threadWork } from "../../store.ts";

export type Entry = { name: string; dir: boolean; size?: number };
export type Folder = { entries: Entry[]; truncated: boolean };
export type FileBody = {
  /** `text` and `markdown` carry text; `image` carries base64 in data with its mime; anything else is not shown. */
  kind?: "text" | "markdown" | "image" | "binary" | "too_large";
  size?: number;
  text?: string;
  mime?: string;
  data?: string;
  truncated?: boolean;
};

export const listFolder = (repo: string, path: string) => threadWork<Folder>("files", { repo, path });
export const readFile = (repo: string, path: string) => threadWork<FileBody>("file", { repo, path });
export const searchFiles = (repo: string, query: string) => threadWork<{ paths: string[]; truncated: boolean }>("search", { repo, query });

/** A line holding what was typed; `start` and `end` bound the match in `text`. */
export type LineHit = { path: string; line: number; text: string; start: number; end: number };
export const grepFiles = (repo: string, query: string) => threadWork<{ matches: LineHit[]; truncated: boolean }>("grep", { repo, query });

/** `a/b` and `c` as `a/b/c`; the checkout's top is the empty path. */
export const join = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name);
