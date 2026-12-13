// The Browser's pages for one owner (a thread, a teammate). Each is a tab of
// the deck's own (`browser:tab-3`); the active one is the page an agent's
// browser tools work on, and the one the operator last brought to the front.
// Kept per owner, so a thread reopens on its pages.

/** One tab: an id an agent names it by (`tab-3`), the page it was last on, and its title and icon once the page has them. */
export type BrowserTab = { id: string; url: string; title?: string; favicon?: string };

/** An owner's tabs, in strip order; [next] numbers the next tab opened, so a closed tab's id is never reused. */
export type TabSet = { tabs: BrowserTab[]; active: string; next: number };

/** A tab as an agent's `tabs` action lists it. */
type TabListing = { id: string; active: boolean; url: string | null; title?: string };

const keyOf = (owner: string): string => `cs.browser.tabs.${owner}`;
/** Where a single-page Browser kept its page, read once to open on it. */
const singleKeyOf = (owner: string): string => `cs.browser.url.${owner}`;

const withOne = (url: string, next = 1): TabSet => ({ tabs: [{ id: `tab-${next}`, url }], active: `tab-${next}`, next: next + 1 });

const isTab = (v: unknown): v is BrowserTab =>
  typeof v === "object" && v !== null && typeof (v as BrowserTab).id === "string" && typeof (v as BrowserTab).url === "string";

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

/** [owner]'s pages as last kept, else the page a single-page Browser was on (or none). */
export function loadTabs(owner: string): TabSet {
  try {
    const kept = JSON.parse(localStorage.getItem(keyOf(owner)) ?? "null") as Partial<TabSet> | null;
    const tabs = Array.isArray(kept?.tabs)
      ? kept.tabs.filter(isTab).map((t) => ({ id: t.id, url: t.url, ...(text(t.title) && { title: t.title }), ...(text(t.favicon) && { favicon: t.favicon }) }))
      : [];
    if (tabs.length > 0) {
      const front = tabs.find((t) => t.id === kept?.active) ?? tabs[0];
      const next = Math.max(typeof kept?.next === "number" ? kept.next : 0, highestOf(tabs) + 1);
      return { tabs, active: front.id, next };
    }
  } catch {
    // Unreadable: start over below.
  }
  return withOne(localStorage.getItem(singleKeyOf(owner)) ?? "");
}

const highestOf = (tabs: readonly BrowserTab[]): number => Math.max(0, ...tabs.map((t) => Number(/^tab-(\d+)$/.exec(t.id)?.[1] ?? 0)));

/** Keeps [set] for [owner], with each page's title and icon, so a tab behind shows them before its page loads. */
export function saveTabs(owner: string, set: TabSet): void {
  const tabs = set.tabs.map(({ id, url, title, favicon }) => ({ id, url, ...(title && { title }), ...(favicon && { favicon }) }));
  localStorage.setItem(keyOf(owner), JSON.stringify({ tabs, active: set.active, next: set.next }));
}

export const activeTab = (set: TabSet): BrowserTab => set.tabs.find((t) => t.id === set.active) ?? set.tabs[0];

export const hasTab = (set: TabSet, id: string): boolean => set.tabs.some((t) => t.id === id);

/** A new page on [url] (empty for none) after the others, in front. */
export function openTab(set: TabSet, url: string): TabSet {
  const id = `tab-${set.next}`;
  return { tabs: [...set.tabs, { id, url }], active: id, next: set.next + 1 };
}

/** [id] as a page of the set, empty, when a deck names a page the set no longer has. */
export function adoptTab(set: TabSet, id: string): TabSet {
  if (hasTab(set, id)) return set;
  const n = Number(/^tab-(\d+)$/.exec(id)?.[1] ?? 0);
  return { ...set, tabs: [...set.tabs, { id, url: "" }], next: Math.max(set.next, n + 1) };
}

export const selectTab = (set: TabSet, id: string): TabSet => (hasTab(set, id) ? { ...set, active: id } : set);

/** Closes [id]; the tab after it comes to the front (else the one before). The last tab closed leaves one empty tab. */
export function closeTab(set: TabSet, id: string): TabSet {
  const at = set.tabs.findIndex((t) => t.id === id);
  if (at < 0) return set;
  const tabs = set.tabs.filter((t) => t.id !== id);
  if (tabs.length === 0) return withOne("", set.next);
  const active = set.active === id ? tabs[Math.min(at, tabs.length - 1)].id : set.active;
  return { ...set, tabs, active };
}

/**
 * [id] has moved to another page, or its page has a new title. An empty title
 * or icon is not news: a page reports one as a navigation commits, before its
 * own is read, so the tab keeps its last until a real one comes and its label
 * does not flick to the host and back.
 */
export function updateTab(set: TabSet, id: string, update: { url?: string; title?: string; favicon?: string }): TabSet {
  const change: typeof update = {
    ...(update.url !== undefined && { url: update.url }),
    ...(update.title && { title: update.title }),
    ...(update.favicon && { favicon: update.favicon }),
  };
  const tab = set.tabs.find((t) => t.id === id);
  const same = (key: "url" | "title" | "favicon") => change[key] === undefined || change[key] === tab?.[key];
  if (!tab || (same("url") && same("title") && same("favicon"))) return set;
  return { ...set, tabs: set.tabs.map((t) => (t.id === id ? { ...t, ...change } : t)) };
}

export const listTabs = (set: TabSet): TabListing[] =>
  set.tabs.map((t) => ({ id: t.id, active: t.id === set.active, url: t.url || null, ...(t.title && { title: t.title }) }));
