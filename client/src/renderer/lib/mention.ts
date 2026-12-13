// The `@` in the idea box and a thread's composer: typing one opens the
// list of the workspace's folders. Picking a folder in the idea box completes
// the `@word` to `@folder`; in a thread's composer it takes the `@word` out.
// A thread's composer lists the workspace's other threads before the folders,
// and a teammate's or a side chat's lists the threads alone: picking one
// refers the message to it, and takes the `@word` out too.
import { leaf } from "./paths.ts";

export type Mention = { start: number; end: number; query: string };

/** The `@word` the caret sits at the end of, when it starts a word. */
export function mentionAt(text: string, caret: number): Mention | null {
  const found = /(^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!found) return null;
  const query = found[2] ?? "";
  return { start: caret - query.length - 1, end: caret, query: query.toLowerCase() };
}

/** The folders a mention could mean: not tagged yet, named like what is typed, best first. */
export function candidates(folders: string[], tagged: string[], query: string): string[] {
  const open = folders.filter((f) => !tagged.includes(f));
  const starts = open.filter((f) => leaf(f).toLowerCase().startsWith(query));
  const holds = open.filter((f) => !starts.includes(f) && leaf(f).toLowerCase().includes(query));
  return [...starts, ...holds];
}

/**
 * Where a thread's work stands, from its record alone: merged or abandoned
 * (its outcome), waiting on the operator, finished by its agent, else open.
 * The engine's pointer names it the same way.
 */
export type ThreadState = "open" | "needsYou" | "finished" | "merged" | "abandoned";

/** A thread an `@` in a composer can refer to. */
export type ThreadOption = {
  id: string;
  title: string;
  /** The names of the repos it works in. */
  repos: string[];
  /** The branches it works on, each once, in its repos' order. */
  branches: string[];
  state: ThreadState;
  /** It works in a repo the composer's own thread is on. */
  shared: boolean;
  /** When it was last active, epoch ms; 0 when that is not known. */
  at: number;
};

/** As much of a thread's record as says whether, and where, it is offered. */
type ThreadFacts = {
  id: string;
  title?: string;
  folders?: string[];
  worktrees?: { branch?: string }[];
  archivedAt?: string;
  outcome?: string;
  needsYou?: string;
  finished?: string;
  lastActiveAt?: string;
  createdAt?: string;
};

/** How many threads a bare `@` lists: typing searches them all. */
export const THREAD_ROWS = 8;

/** The most threads one message refers to, as the engine takes them. */
export const MAX_REFS = 8;

/** [t]'s state, as `ThreadState` words it. */
function stateOf(t: ThreadFacts): ThreadState {
  if (t.outcome === "merged" || t.outcome === "abandoned") return t.outcome;
  if (t.needsYou?.trim()) return "needsYou";
  if (t.finished?.trim()) return "finished";
  return "open";
}

/** Whether a thread's work is over: it sorts after the open ones. */
const closed = (t: ThreadOption) => t.state === "merged" || t.state === "abandoned";

/**
 * The threads a composer can refer to: every thread of the workspace that
 * is not archived, sub-threads too. In a thread's composer, [current] is
 * that thread: it is left out, and those on one of its repos come first.
 * Then work still going before work merged or abandoned, then the latest
 * active. One with no title goes by [untitled].
 */
export function threadOptions(threads: ThreadFacts[], current: string | undefined, untitled: string): ThreadOption[] {
  const on = (threads.find((t) => t.id === current)?.folders ?? []).map((f) => f.toLowerCase());
  const at = (t: ThreadFacts) => Date.parse(t.lastActiveAt ?? t.createdAt ?? "") || 0;
  return threads
    .filter((t) => t.id !== current && !t.archivedAt)
    .map((t) => {
      const folders = t.folders ?? [];
      const branches = [...new Set((t.worktrees ?? []).map((w) => w.branch?.trim() ?? "").filter((b) => b !== ""))];
      return {
        id: t.id,
        title: t.title?.trim() || untitled,
        repos: folders.map(leaf),
        branches,
        state: stateOf(t),
        shared: folders.some((f) => on.includes(f.toLowerCase())),
        at: at(t),
      };
    })
    .sort((a, b) => Number(b.shared) - Number(a.shared) || Number(closed(a)) - Number(closed(b)) || b.at - a.at);
}

/**
 * The threads a mention could mean, not picked yet. A bare `@` lists the
 * first [max] in [threads]' own order (`threadOptions`). Once something is
 * typed every thread is searched and each match listed, best first: a title
 * starting with it, then one with a word starting with it, then one that
 * holds it, then one whose branch, repo or id does; [threads]' own order
 * decides between equals.
 */
export function threadCandidates(threads: ThreadOption[], picked: string[], query: string, max = THREAD_ROWS): ThreadOption[] {
  const open = threads.filter((t) => !picked.includes(t.id));
  if (query === "") return open.slice(0, max);
  const rank = (t: ThreadOption) => {
    const title = t.title.toLowerCase();
    if (title.startsWith(query)) return 0;
    if (title.split(/[^\p{L}\p{N}]+/u).some((word) => word.startsWith(query))) return 1;
    if (title.includes(query)) return 2;
    return [...t.branches, ...t.repos, t.id].some((name) => name.toLowerCase().includes(query)) ? 3 : -1;
  };
  return open
    .map((t) => ({ t, rank: rank(t) }))
    .filter((r) => r.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .map((r) => r.t);
}

/**
 * The folder a mention could make, when no folder of the space is named
 * that: [query] when it is a new folder's name as the engine takes it
 * (lowercase letters, digits and single dashes), or null.
 */
export function newFolderName(folders: string[], query: string): string | null {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(query)) return null;
  return folders.some((f) => leaf(f).toLowerCase() === query) ? null : query;
}

/** [text] with the mention completed to `@name` and a space, and where the caret then is: after that space. */
export function completed(text: string, mention: Mention, name: string): { text: string; caret: number } {
  const before = `${text.slice(0, mention.start)}@${name} `;
  return { text: before + text.slice(mention.end).replace(/^ /, ""), caret: before.length };
}

/** A run of [text]: plain words, or an `@name` naming one of the tagged repos. */
type MentionSpan = { text: string; mention: boolean };

/**
 * [text] cut into runs, each `@name` that starts a word and names one of
 * [names] (any case) its own run, so the idea box can draw it as a tag.
 * The runs join back to [text] exactly.
 */
export function mentionSpans(text: string, names: string[]): MentionSpan[] {
  const known = new Set(names.map((n) => n.toLowerCase()));
  const spans: MentionSpan[] = [];
  let from = 0;
  for (const found of text.matchAll(/(^|\s)(@([^\s@]+))/g)) {
    // A name ends where the word does, less any punctuation closing a sentence.
    const name = found[3]!.replace(/[.,;:!?)\]}'"]+$/, "");
    if (!known.has(name.toLowerCase())) continue;
    const start = found.index + found[1]!.length;
    const end = start + 1 + name.length;
    if (start > from) spans.push({ text: text.slice(from, start), mention: false });
    spans.push({ text: text.slice(start, end), mention: true });
    from = end;
  }
  if (from < text.length) spans.push({ text: text.slice(from), mention: false });
  return spans;
}

/**
 * The tagged `@name` the caret sits right after or inside, so Backspace
 * takes the whole tag at once, as it would a chip.
 */
export function mentionEndingAt(text: string, caret: number, names: string[]): { start: number; end: number } | null {
  let from = 0;
  for (const span of mentionSpans(text, names)) {
    const end = from + span.text.length;
    if (span.mention && caret > from && caret <= end) return { start: from, end };
    from = end;
  }
  return null;
}

/** [text] with the mention taken out, and where the caret then is. */
export function without(text: string, mention: Mention): { text: string; caret: number } {
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.end).replace(/^ /, before === "" || before.endsWith(" ") || before.endsWith("\n") ? "" : " ");
  return { text: before + after, caret: before.length };
}
