// What the command palette lists and in what order. Pure: the workspace
// hands it the rows, this ranks them against what was typed.
import type { ReactNode } from "react";

/** Declaration order is the tie-break when two rows rank the same, so a thread beats a command of the same name. */
export const KINDS = ["space", "thread", "teammate", "project", "surface", "command", "message"] as const;
export type Kind = (typeof KINDS)[number];

export type Tone = "neutral" | "needsYou" | "working";

/** Something else to do to a row's thing, behind Tab. Runs after the palette has closed. */
export type Action = { label: string; icon: ReactNode; run: () => void; destructive?: boolean };

/**
 * A page under the palette's search, listed in place of the rows: what a new
 * thread starts on, and where a new project comes from. A new space has a
 * dialog of its own.
 */
export type PageId = "newThread" | "newProject" | "repos" | "link" | "name";

/** A make row's work; [say] replaces the busy line with the step under way. */
export type Make = { busy: string; work: (say: (step: string) => void) => Promise<string | null | undefined> };

/** What Enter or a click on a row does. */
type Does =
  | {
      /** Runs after the palette has closed. */
      run: () => void;
      /** Shift+Enter, or a shift-click. */
      runSecondary?: () => void;
    }
  /** Opens a page; the palette stays up. */
  | { page: PageId }
  /**
   * Makes a project with the palette still up, showing `busy`, or each step
   * the work says, until it settles. A thread starts on the path it resolves
   * to; null closes the palette with nothing more to do; undefined (a
   * cancelled pick) leaves it as it was.
   */
  | { make: Make }
  /** Narrows the search to a space: its chip goes in the box, and only that space's rows are listed. */
  | { scope: Scope };

/** The space a search is narrowed to. */
export type Scope = { dir: string; label: string; tile: ReactNode };

export type Item = {
  /** Stable across openings, for the recents: `thread:t-…`, `command:…`. */
  id: string;
  kind: Kind;
  label: string;
  /** The part of the label that matched, for a message: from and to. */
  lit?: readonly [number, number];
  icon: ReactNode;
  /** A quieter line beside the label: a thread's repos, a project's path. */
  detail?: string;
  /** The space a thread or bot is in, where the sidebar lists more than one: its tile and name. */
  space?: { label: string; tile: ReactNode };
  /** The space the row belongs to, for a search narrowed to one; none for a view or command, which belong to the window. */
  spaceDir?: string;
  /** A thread's or teammate's state, as the sidebar words it. */
  state?: string;
  tone?: Tone;
  /** Lists the row first on an empty box. */
  needsYou?: boolean;
  /** The live shortcut, as the operator reads it. */
  chord?: string;
  actions?: Action[];
  destructive?: boolean;
} & Does;

const isWordChar = (char: string) => /[0-9a-z\u0080-￿]/.test(char);

function wordStarts(label: string, query: string): boolean {
  for (let at = label.indexOf(query); at >= 0; at = label.indexOf(query, at + 1)) {
    if (at === 0 || !isWordChar(label[at - 1]!)) return true;
  }
  return false;
}

function subsequence(label: string, query: string): boolean {
  let matched = 0;
  for (const char of label) {
    if (char === query[matched]) matched++;
    if (matched === query.length) return true;
  }
  return false;
}

/**
 * How well a row matches what was typed (lowercase, trimmed): 0 the label
 * starts with it, 1 a word in it does, 2 the label holds its letters in
 * order, 3 the detail or the space's name holds it. Null is no match.
 */
function matchTier(item: Item, query: string): number | null {
  const label = item.label.toLowerCase();
  if (label.startsWith(query)) return 0;
  if (wordStarts(label, query)) return 1;
  if (subsequence(label, query)) return 2;
  if (item.detail?.toLowerCase().includes(query) || item.space?.label.toLowerCase().includes(query)) return 3;
  return null;
}

/**
 * The rows for what was typed. An empty box lists the threads that need the
 * operator, then what was picked lately, then the rest in the order given.
 */
export function rank(items: Item[], typed: string, recentIds: string[]): Item[] {
  const query = typed.trim().toLowerCase();
  if (!query) {
    // Spaces come up as they are typed; an empty box leaves them out.
    items = items.filter((item) => item.kind !== "space");
    const byId = new Map(items.map((item) => [item.id, item]));
    const first = [...items.filter((item) => item.kind === "thread" && item.needsYou), ...recentIds.flatMap((id) => byId.get(id) ?? [])];
    return [...new Set([...first, ...items])];
  }
  return items
    .flatMap((item, order) => {
      const tier = matchTier(item, query);
      return tier === null ? [] : [{ item, tier, order }];
    })
    .sort((a, b) => Number(!leads(a)) - Number(!leads(b)) || a.tier - b.tier || KINDS.indexOf(a.item.kind) - KINDS.indexOf(b.item.kind) || a.order - b.order)
    .map((scored) => scored.item);
}

/** A space whose name starts with what was typed, or has a word that does, is listed above everything else. */
const leads = (scored: { item: Item; tier: number }) => scored.item.kind === "space" && scored.tier <= 1;

/** The rows of one space, for a search narrowed to it, without the space's name on each: the chip in the box says it. */
export const inSpace = (items: Item[], dir: string): Item[] => items.filter((item) => item.kind !== "space" && item.spaceDir === dir).map((item) => ({ ...item, space: undefined }));

const MAX_RECENTS = 8;
const recents = new Map<string, string[]>();

/** What a workspace picked last, most recent first, for this run of the app. */
export const recentIds = (scope: string): string[] => recents.get(scope) ?? [];

export function noteRecent(scope: string, id: string): void {
  recents.set(scope, [id, ...recentIds(scope).filter((known) => known !== id)].slice(0, MAX_RECENTS));
}
