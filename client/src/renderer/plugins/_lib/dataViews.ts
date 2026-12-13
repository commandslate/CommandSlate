// The pure logic of the deck catalog's interactive data components (Table,
// Tree, SortableList, Board): sorting and paging a table's rows, its
// selection, moving an item in a list and a card between a board's columns,
// and walking a tree. Nothing here draws or writes; the components do.

export type Row = Record<string, unknown>;
export type SortDirection = "ascending" | "descending";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const blank = (v: unknown) => v === undefined || v === null || v === "";

/**
 * How two cells order: numbers by value, booleans false first, everything
 * else as text in the reader's language with runs of digits read as numbers
 * ("item 2" before "item 10"). An empty cell sorts last whichever way.
 */
export function compareCells(a: unknown, b: unknown): number {
  if (blank(a) || blank(b)) return blank(a) === blank(b) ? 0 : blank(a) ? 1 : -1;
  if (typeof a === "number" && typeof b === "number") return Number.isNaN(a) || Number.isNaN(b) ? 0 : a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1;
  return collator.compare(cellText(a), cellText(b));
}

/** A cell as the table writes it: text as it is, a number in the reader's format, a list joined, anything else as JSON. */
export function cellText(v: unknown): string {
  if (blank(v)) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? v.toLocaleString() : "";
  if (typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return v.map(cellText).join(", ");
  return JSON.stringify(v);
}

/**
 * The indexes of [rows] in the order the table shows them: sorted by the
 * cells under [key] when one is given, stably, so equal rows keep the order
 * the plugin gave. Empty cells stay at the end whichever way it sorts.
 */
export function sortedIndexes(rows: readonly Row[], key: string | null, direction: SortDirection): number[] {
  const order = rows.map((_, i) => i);
  if (key === null) return order;
  const sign = direction === "ascending" ? 1 : -1;
  return order.sort((i, j) => {
    const a = rows[i]?.[key];
    const b = rows[j]?.[key];
    if (blank(a) || blank(b)) return compareCells(a, b) || i - j;
    return sign * compareCells(a, b) || i - j;
  });
}

/** The next sort after a click on [key]'s header: ascending, then descending, then back to the plugin's order. */
export function nextSort(current: { key: string; direction: SortDirection } | null, key: string): { key: string; direction: SortDirection } | null {
  if (current?.key !== key) return { key, direction: "ascending" };
  return current.direction === "ascending" ? { key, direction: "descending" } : null;
}

/** How many pages [total] rows make at [size] a page; one, even when there are none. */
export const pageCount = (total: number, size: number): number => Math.max(1, Math.ceil(total / Math.max(1, size)));

/** [page] (from 0) held to the pages there are, so a table whose rows shrank never shows an empty page past the end. */
export const clampPage = (page: number, total: number, size: number): number => Math.min(Math.max(0, Math.floor(page)), pageCount(total, size) - 1);

/** The slice of [order] on [page] (from 0) at [size] a page; the whole of it with no size. */
export function pageOf<T>(order: readonly T[], page: number, size: number | undefined): T[] {
  if (!size) return [...order];
  const at = clampPage(page, order.length, size) * size;
  return order.slice(at, at + size);
}

/** A row's key: its [rowKey] field when that is text or a number, else its place in the list. */
export function rowKeyOf(row: Row | undefined, index: number, rowKey: string): string {
  const v = row?.[rowKey];
  return typeof v === "string" || (typeof v === "number" && Number.isFinite(v)) ? String(v) : String(index);
}

/**
 * The selection after the reader picks [key]: in a single selection it
 * becomes the one picked (picking it again keeps it), in a multiple one it is
 * added or taken out.
 */
export function toggleSelection(selected: readonly string[], key: string, mode: "single" | "multiple"): string[] {
  if (mode === "single") return [key];
  return selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
}

/**
 * The selection after the header box is ticked over [keys] (the rows on the
 * page): all of them added when any is unticked, all taken out when every one
 * is ticked. Rows off the page keep what they had.
 */
export function toggleAll(selected: readonly string[], keys: readonly string[]): string[] {
  const all = keys.length > 0 && keys.every((k) => selected.includes(k));
  if (all) return selected.filter((k) => !keys.includes(k));
  return [...selected, ...keys.filter((k) => !selected.includes(k))];
}

/** Whether the header box over [keys] is ticked, empty, or mixed. */
export function allState(selected: readonly string[], keys: readonly string[]): boolean | "mixed" {
  const ticked = keys.filter((k) => selected.includes(k)).length;
  return ticked === 0 ? false : ticked === keys.length ? true : "mixed";
}

/** What a bound selection holds, as a list of keys: a list's text and numbers, or a single key. */
export function selectionOf(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((v) => typeof v === "string" || typeof v === "number").map(String);
  return typeof value === "string" || typeof value === "number" ? [String(value)] : [];
}

/** [list] with the item at [from] moved so it ends at [to]; the same list when either is out of range. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return next;
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** An item carried from the keyboard: where it was picked up and where it is now. */
export type Carry = { from: number; at: number };

/** [carry] moved one place up ([dir] -1) or down (1) in a list of [n], held at the ends. */
export function stepCarry(carry: Carry, dir: -1 | 1, n: number): Carry {
  return { ...carry, at: Math.min(n - 1, Math.max(0, carry.at + dir)) };
}

/** [list] with the carried item dropped where it is now: what a keyboard drop writes. */
export function dropCarry<T>(list: readonly T[], carry: Carry): T[] {
  return moveItem(list, carry.from, carry.at);
}

/** The indexes in [cards] of the cards in column [column], in order. */
export function columnCards(cards: readonly Row[], column: string, columnKey: string): number[] {
  const at: number[] = [];
  cards.forEach((card, i) => {
    if (String(card?.[columnKey] ?? "") === column) at.push(i);
  });
  return at;
}

/** Where a card sits on a board: its column's id and its place in that column (from 0). */
export type CardPlace = { column: string; position: number };

/** The place of the card at [index] in [cards]. */
export function placeOf(cards: readonly Row[], index: number, columnKey: string): CardPlace {
  const column = String(cards[index]?.[columnKey] ?? "");
  return { column, position: columnCards(cards, column, columnKey).indexOf(index) };
}

/**
 * [cards] with the card at [index] moved to [to]: its column field set to the
 * new column and the card placed at that position among the column's cards
 * (held to the column's length). The other cards and their order are kept.
 * Returns the cards, where the card came from and where it went, or null
 * when nothing moves.
 */
export function moveCard(
  cards: readonly Row[],
  index: number,
  to: CardPlace,
  columnKey: string,
): { cards: Row[]; from: CardPlace; to: CardPlace; index: number } | null {
  const card = cards[index];
  if (card === undefined || card === null || typeof card !== "object") return null;
  const from = placeOf(cards, index, columnKey);
  const rest = cards.filter((_, i) => i !== index);
  const target = columnCards(rest, to.column, columnKey);
  const position = Math.min(Math.max(0, to.position), target.length);
  if (from.column === to.column && from.position === position) return null;
  // Before the card now at that place, or after the column's last card, or at the end of an empty column.
  const at = position < target.length ? target[position] : target.length > 0 ? target[target.length - 1] + 1 : rest.length;
  const moved = { ...card, [columnKey]: to.column };
  rest.splice(at, 0, moved);
  return { cards: rest, from, to: { column: to.column, position }, index: at };
}

/**
 * Where a card being carried by the keyboard goes next: up and down within
 * its column, left and right to the neighbouring column at the same place
 * (or its end). Null when it cannot go that way.
 */
export function stepPlace(
  place: CardPlace,
  direction: "up" | "down" | "left" | "right",
  columns: readonly string[],
  sizeOf: (column: string) => number,
): CardPlace | null {
  const c = columns.indexOf(place.column);
  if (c === -1) return null;
  if (direction === "up") return place.position > 0 ? { column: place.column, position: place.position - 1 } : null;
  if (direction === "down") return place.position < sizeOf(place.column) - 1 ? { column: place.column, position: place.position + 1 } : null;
  const next = columns[c + (direction === "left" ? -1 : 1)];
  if (next === undefined) return null;
  return { column: next, position: Math.min(place.position, sizeOf(next)) };
}

/** A tree node as the Tree draws it, with where it sits in the plugin's data. */
export type TreeNode = { id: string; label: string; caption: string; icon: unknown; depth: number; path: (string | number)[]; children: TreeNode[]; parent: TreeNode | null };

/** The most levels a Tree draws; deeper nodes are left out, as the data model's own nesting limit would refuse them anyway. */
export const MAX_TREE_DEPTH = 12;

/** [items] (nodes of `{id, label, caption, icon, children}`) as a tree, each node with its path under the bound list. */
export function treeOf(items: unknown): TreeNode[] {
  const build = (list: unknown, depth: number, base: (string | number)[], parent: TreeNode | null): TreeNode[] => {
    if (!Array.isArray(list) || depth >= MAX_TREE_DEPTH) return [];
    const nodes: TreeNode[] = [];
    list.forEach((raw, i) => {
      if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return;
      const item = raw as Row;
      const path = [...base, i];
      const id = item.id;
      const node: TreeNode = {
        // A node with no id of its own is known by its place, as "0.children.2".
        id: typeof id === "string" || (typeof id === "number" && Number.isFinite(id)) ? String(id) : path.join("."),
        label: cellText(item.label),
        caption: cellText(item.caption),
        icon: item.icon,
        depth,
        path,
        children: [],
        parent,
      };
      node.children = build(item.children, depth + 1, [...path, "children"], node);
      nodes.push(node);
    });
    return nodes;
  };
  return build(items, 0, [], null);
}

/** The nodes a reader can see, top to bottom: every root, and the children of each open node. */
export function visibleNodes(roots: readonly TreeNode[], open: ReadonlySet<string>): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      out.push(node);
      if (node.children.length > 0 && open.has(node.id)) walk(node.children);
    }
  };
  walk(roots);
  return out;
}

/** The ids of every node with children, for a tree that opens fully. */
export function branchIds(roots: readonly TreeNode[]): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      if (node.children.length > 0) {
        out.push(node.id);
        walk(node.children);
      }
    }
  };
  walk(roots);
  return out;
}
