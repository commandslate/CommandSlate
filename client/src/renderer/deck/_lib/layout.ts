// The deck's layout as data: a tree of groups, split side by side or
// stacked, each group a strip of tabs with one in front. A surface is open
// in at most one group. Every change is a pure function from one layout to
// the next, so the layout can be reasoned about without a component in
// sight. A deck starts with no surface and holds only the ones opened into it.

export const SURFACES = ["files", "git", "checks", "prs", "turns", "side", "agents", "background", "workflows", "browser", "terminal"] as const;
export type BuiltInSurface = (typeof SURFACES)[number];
/** A built-in surface, one Browser page by its tab's id, a user plugin's panel by the plugin's id, or an installed plugin's deck widget. */
export type Surface = BuiltInSurface | `browser:${string}` | `plugin:${string}` | `plugin:${string}/${string}`;

/**
 * Each Browser page has a tab of its own (`browser:tab-3`), the page its
 * owner's tab set keeps by that id. A bare `browser` is the owner's front
 * page, as a deck saved before pages had tabs holds it.
 */
const BROWSER_SURFACE = /^browser:(tab-\d+)$/;
export const browserSurface = (tab: string): Surface => `browser:${tab}`;
/** The Browser page a surface is, or null. */
export const browserTabOf = (surface: string): string | null => BROWSER_SURFACE.exec(surface)?.[1] ?? null;
/** Whether a surface is a Browser page, its own or the front one. */
export const isBrowser = (surface: string): boolean => surface === "browser" || browserTabOf(surface) !== null;
/** The built-in a surface is a kind of: a Browser page is the Browser. */
export const kindOf = (surface: Surface): Surface => (browserTabOf(surface) !== null ? "browser" : surface);

const PLUGIN_SURFACE = /^plugin:([a-z][a-z0-9-]{0,39})$/;
export const pluginSurface = (id: string): Surface => `plugin:${id}`;
/** The plugin a surface is the panel of, or null for a built-in one. */
export const pluginIdOf = (surface: string): string | null => PLUGIN_SURFACE.exec(surface)?.[1] ?? null;

const WIDGET_SURFACE = /^plugin:([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\/([a-z][a-z0-9]*(?:-[a-z0-9]+)*)$/;
export const widgetSurface = (plugin: string, widget: string): Surface => `plugin:${plugin}/${widget}`;
/** The installed plugin and deck widget a surface is, or null. */
export const widgetOf = (surface: string): { plugin: string; widget: string } | null => {
  const m = WIDGET_SURFACE.exec(surface);
  return m ? { plugin: m[1], widget: m[2] } : null;
};
/** Whether a string names a surface: a built-in, a well-formed plugin panel or a deck widget. */
export const isSurface = (s: string): s is Surface =>
  (SURFACES as readonly string[]).includes(s) || browserTabOf(s) !== null || pluginIdOf(s) !== null || widgetOf(s) !== null;

/** `id` names a group for as long as it lives, so it keeps its place on screen. */
export type Group = { kind: "group"; id: string; tabs: Surface[]; active: Surface };
/**
 * `across` lays its children side by side; otherwise they stack top to
 * bottom. [sizes] is each child's share of the room, as weights, once a seam
 * between them has been dragged; without it they share it evenly.
 */
export type Split = { kind: "split"; across: boolean; children: Node[]; sizes?: number[] };
export type Node = Group | Split;
/** Null is a deck with no surface. */
export type Layout = Node | null;

/** Where a dragged tab lands on a group: its middle joins it, an edge splits it that way. */
export type Zone = "middle" | "left" | "right" | "top" | "bottom";
/** The deck's own edges, where a drop opens a column or row along the whole deck. */
export type Edge = Exclude<Zone, "middle">;

let made = 0;
const group = (surface: Surface): Group => ({ kind: "group", id: `g${++made}`, tabs: [surface], active: surface });

/** One group holding [tabs] in order, [active] in front. */
export const groupOf = (tabs: readonly Surface[], active: Surface): Layout => ({ kind: "group", id: `g${++made}`, tabs: [...tabs], active });

export function groups(layout: Layout): Group[] {
  if (!layout) return [];
  return layout.kind === "group" ? [layout] : layout.children.flatMap(groups);
}

/** The columns side by side at the deck's top level: what a drop that adds one widens the deck by. */
export const columns = (layout: Layout): number => (layout?.kind === "split" && layout.across ? layout.children.length : layout ? 1 : 0);

export const isOpen = (layout: Layout, surface: Surface): boolean => groups(layout).some((g) => g.tabs.includes(surface));
/** Whether [surface] is in front of a group; the View items' toggles close it then. */
export const isShowing = (layout: Layout, surface: Surface): boolean => groups(layout).some((g) => g.active === surface);

/** The group at the deck's top right, whose strip carries the deck's own buttons. */
export function corner(layout: Layout): Group | undefined {
  let at = layout;
  while (at?.kind === "split") at = at.across ? at.children.at(-1)! : at.children[0]!;
  return at ?? undefined;
}

/**
 * Whether the node at [path] (child indexes from the root) runs along the
 * deck's top edge, so its strip is the window's title bar there: a side by
 * side split keeps every part at the top, a stack only its first.
 */
export function onTopEdge(path: readonly number[], root: Layout): boolean {
  let at: Node | null | undefined = root;
  for (const i of path) {
    if (at?.kind !== "split") return false;
    if (!at.across && i !== 0) return false;
    at = at.children[i];
  }
  return at != null;
}

/** A split with one child is that child, and a split inside one laid the same way joins it. */
function tidy(node: Node | null): Node | null {
  if (!node || node.kind === "group") return node;
  const kept = node.children.map(tidy).filter((c): c is Node => c !== null);
  const children = kept.flatMap((c) => (c.kind === "split" && c.across === node.across ? c.children : [c]));
  if (children.length === 0) return null;
  if (children.length === 1) return children[0]!;
  // Sizes belong to the parts they were dragged for: a part come or gone shares the room evenly again.
  const { sizes, ...rest } = node;
  const same = sizes?.length === children.length && kept.length === children.length;
  return same ? { ...rest, children, sizes } : { ...rest, children };
}

/**
 * A layout as it was saved, read back whatever was kept: each group with a
 * fresh id (ids are made per window, so a saved one could clash with a new
 * group's), a tab that names no surface dropped, a group left with none
 * gone, and the splits tidied around what is left. Null where nothing usable was.
 */
export function revive(raw: unknown): Layout {
  const seen = new Set<Surface>();
  const read = (v: unknown): Node | null => {
    if (!v || typeof v !== "object") return null;
    const o = v as Record<string, unknown>;
    if (o.kind === "group") {
      // A surface is open in at most one group.
      const tabs = (Array.isArray(o.tabs) ? o.tabs : []).filter((t): t is Surface => typeof t === "string" && isSurface(t) && !seen.has(t));
      if (tabs.length === 0) return null;
      for (const t of tabs) seen.add(t);
      const active = typeof o.active === "string" && tabs.includes(o.active as Surface) ? (o.active as Surface) : tabs[0]!;
      return groupOf(tabs, active);
    }
    if (o.kind !== "split" || !Array.isArray(o.children)) return null;
    const children = o.children.map(read);
    const kept = children.filter((c): c is Node => c !== null);
    const sizes = Array.isArray(o.sizes) && o.sizes.length === children.length && o.sizes.every((n) => typeof n === "number" && n > 0) ? (o.sizes as number[]) : null;
    const split: Split = { kind: "split", across: o.across === true, children: kept };
    // A part dropped takes its share with it.
    if (sizes && kept.length > 0) split.sizes = sizes.filter((_, i) => children[i] !== null);
    return split;
  };
  return tidy(read(raw));
}

/** Each of [split]'s children's share of its room, as weights. */
export const weights = (split: Split): number[] => (split.sizes?.length === split.children.length ? split.sizes : split.children.map(() => 1));

/** Sets the shares of the split at [path] (child indexes from the root); null shares it evenly again. */
export function resize(layout: Layout, path: number[], sizes: number[] | null): Layout {
  const at = (node: Node, depth: number): Node => {
    if (node.kind === "group") return node;
    if (depth === path.length) {
      const { sizes: _was, ...rest } = node;
      return sizes && sizes.length === node.children.length ? { ...rest, sizes } : rest;
    }
    const i = path[depth]!;
    return { ...node, children: node.children.map((c, j) => (j === i ? at(c, depth + 1) : c)) };
  };
  return layout ? at(layout, 0) : null;
}

function mapGroups(node: Node, change: (g: Group) => Node | null): Node | null {
  if (node.kind === "group") return change(node);
  return { ...node, children: node.children.map((c) => mapGroups(c, change)).filter((c): c is Node => c !== null) };
}

const changeGroups = (layout: Layout, change: (g: Group) => Node | null): Layout => (layout ? tidy(mapGroups(layout, change)) : null);

/** Brings a surface to the front, opening it in the corner group when it is not open. */
export function show(layout: Layout, surface: Surface): Layout {
  if (isOpen(layout, surface)) return changeGroups(layout, (g) => (g.tabs.includes(surface) ? { ...g, active: surface } : g));
  const target = corner(layout);
  if (!target) return group(surface);
  return changeGroups(layout, (g) => (g === target ? { ...g, tabs: [...g.tabs, surface], active: surface } : g));
}

/** Opens a surface's tab in the corner group behind the one in front, unless it is open already. */
export function hold(layout: Layout, surface: Surface): Layout {
  if (isOpen(layout, surface)) return layout;
  const target = corner(layout);
  if (!target) return group(surface);
  return changeGroups(layout, (g) => (g === target ? { ...g, tabs: [...g.tabs, surface] } : g));
}

/**
 * Moves [surface]'s tab to the start of its group's strip, the strip's other
 * tabs in the order they were and the one in front unchanged. A surface not
 * open, or leading already, leaves the layout as it was.
 */
export function lead(layout: Layout, surface: Surface): Layout {
  if (!groups(layout).some((g) => g.tabs.includes(surface) && g.tabs[0] !== surface)) return layout;
  return changeGroups(layout, (g) => (g.tabs.includes(surface) ? { ...g, tabs: [surface, ...g.tabs.filter((t) => t !== surface)] } : g));
}

/** [from]'s tab named [to] where it stands, in front if it was; when [to] is open already, [from] just closes and [to] comes to the front. */
export function rename(layout: Layout, from: Surface, to: Surface): Layout {
  if (!isOpen(layout, from)) return layout;
  if (isOpen(layout, to)) return show(close(layout, from), to);
  return changeGroups(layout, (g) => (g.tabs.includes(from) ? { ...g, tabs: g.tabs.map((t) => (t === from ? to : t)), active: g.active === from ? to : g.active } : g));
}

/** Closes a surface's tab. Its group shows the tab beside it, and goes when it was the last. */
export function close(layout: Layout, surface: Surface): Layout {
  return changeGroups(layout, (g) => {
    const at = g.tabs.indexOf(surface);
    if (at < 0) return g;
    const tabs = g.tabs.filter((t) => t !== surface);
    const beside = tabs[Math.min(at, tabs.length - 1)];
    if (!beside) return null;
    return { ...g, tabs, active: g.active === surface ? beside : g.active };
  });
}

/**
 * A tab dropped on a group: its middle joins the group, an edge splits the
 * group with the tab on that side. A tab alone in its group dropped on its
 * own group stays.
 */
export function drop(layout: Layout, surface: Surface, onto: string, zone: Zone): Layout {
  const target = groups(layout).find((g) => g.id === onto);
  if (!target) return layout;
  if (target.tabs.includes(surface) && (zone === "middle" || target.tabs.length === 1)) return show(layout, surface);
  const without = close(layout, surface);
  return changeGroups(without, (g) => {
    if (g.id !== onto) return g;
    if (zone === "middle") return { ...g, tabs: [...g.tabs, surface], active: surface };
    const across = zone === "left" || zone === "right";
    const first = zone === "left" || zone === "top";
    return { kind: "split", across, children: first ? [group(surface), g] : [g, group(surface)] };
  });
}

/** A tab dropped on the deck's own edge: a column or row along the whole deck. */
export function dropOnEdge(layout: Layout, surface: Surface, edge: Edge): Layout {
  const without = close(layout, surface);
  if (!without) return group(surface);
  const across = edge === "left" || edge === "right";
  const first = edge === "left" || edge === "top";
  return tidy({ kind: "split", across, children: first ? [group(surface), without] : [without, group(surface)] });
}

/** A tab dropped on another tab: it takes that tab's place in its strip, before it or after it, in front. */
export function place(layout: Layout, surface: Surface, beside: Surface, after: boolean): Layout {
  if (surface === beside || !isOpen(layout, beside)) return layout;
  return changeGroups(close(layout, surface), (g) => {
    const at = g.tabs.indexOf(beside);
    if (at < 0) return g;
    const tabs = [...g.tabs];
    tabs.splice(after ? at + 1 : at, 0, surface);
    return { ...g, tabs, active: surface };
  });
}
