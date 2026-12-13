import type { SessionInfo } from "../../../engine/wire.ts";
import type { DeckTabs } from "../../store.ts";

/** The pane id of a shell in the bottom panel; the engine keeps it running when the window goes. */
export const panelShellPane = (stamp: string) => `desktop-term-${stamp}`;
/** The pane id of a CLI's sign-in, which also opens in the bottom panel. */
export const signInPane = (stamp: string) => `desktop-signin-${stamp}`;
/** The pane id of shell [n] in [threadId]'s deck Terminal. */
export const deckShellPane = (threadId: string, n: number) => `deck-term-${threadId}-${n}`;

const PANEL = /^desktop-(?:term|signin)-/;
const DECK = /^deck-term-(.+)-(\d+)$/;

/** The number of [threadId]'s deck shell [paneId] names, or null for any other pane. */
export function deckShellNumber(paneId: string, threadId: string): number | null {
  const m = DECK.exec(paneId);
  return m && m[1] === threadId ? Number(m[2]) : null;
}

/**
 * A workspace's terminals as the window left them: the bottom panel's
 * groups, names, the one on screen and whether it was open or filled the
 * window, and each thread's deck Terminal tabs.
 */
export type TerminalLayout = {
  groups: string[][];
  names: Record<string, string>;
  active: string | null;
  open: boolean;
  max: boolean;
  deck: Record<string, DeckTabs>;
};

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** [raw] read back as a layout, whatever was kept; null where nothing usable was. */
export function readLayout(raw: unknown): TerminalLayout | null {
  const o = record(raw);
  if (!Array.isArray(o.groups)) return null;
  const deck: Record<string, DeckTabs> = {};
  for (const [threadId, t] of Object.entries(record(o.deck))) {
    const tabs = record(t);
    const shells = Object.fromEntries(Object.entries(record(tabs.shells)).filter((e): e is [string, number] => typeof e[1] === "number"));
    deck[threadId] = { ids: strings(tabs.ids), shells, active: typeof tabs.active === "string" ? tabs.active : null, seq: typeof tabs.seq === "number" ? tabs.seq : 0 };
  }
  return {
    groups: o.groups.map(strings),
    names: Object.fromEntries(Object.entries(record(o.names)).filter((e): e is [string, string] => typeof e[1] === "string")),
    active: typeof o.active === "string" ? o.active : null,
    open: o.open === true,
    max: o.max === true,
    deck,
  };
}

/**
 * The engine outlives the window, so a reload or a relaunch finds the
 * terminals it had still there. This puts them back as [saved] had them,
 * each one of [workspaceDir] the engine still lists and the window does not [held] already:
 * shells, sign-ins and agents' runs, in their groups and with their names.
 * Then any running shell of [workspaceDir] the layout missed (one started
 * before layouts were kept, or in a window that crashed before saving)
 * joins after them, oldest first: panel shells in groups of their own,
 * deck shells in their thread's deck with their numbers.
 */
export function restoreLayout(saved: TerminalLayout | null, sessions: readonly SessionInfo[], workspaceDir: string, held: ReadonlySet<string>): TerminalLayout {
  // The panel outlasts a switch of workspace, so a layout can name another one's terminals: those stay with it.
  const listed = new Set(sessions.filter((s) => s.key.boardDir === workspaceDir).map((s) => s.sessionId));
  const taken = new Set(held);
  // A session goes back in one place: the first the layout gives it.
  const take = (id: string) => {
    if (!listed.has(id) || taken.has(id)) return false;
    taken.add(id);
    return true;
  };

  const groups = (saved?.groups ?? []).map((g) => g.filter(take)).filter((g) => g.length > 0);
  const deck: Record<string, DeckTabs> = {};
  for (const [threadId, tabs] of Object.entries(saved?.deck ?? {})) {
    const ids = tabs.ids.filter(take);
    if (ids.length === 0) continue;
    const shells = Object.fromEntries(Object.entries(tabs.shells).filter(([id]) => ids.includes(id)));
    deck[threadId] = { ids, shells, active: tabs.active && ids.includes(tabs.active) ? tabs.active : ids[0], seq: tabs.seq };
  }

  const lost = sessions
    .filter((s) => s.kind === "pty" && s.running && s.key.boardDir === workspaceDir && !taken.has(s.sessionId))
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  for (const s of lost) {
    if (PANEL.test(s.key.paneId)) {
      groups.push([s.sessionId]);
      continue;
    }
    const shell = DECK.exec(s.key.paneId);
    if (!shell) continue;
    const n = Number(shell[2]);
    const tabs = deck[shell[1]] ?? { ids: [], shells: {}, active: null, seq: 0 };
    deck[shell[1]] = { ids: [...tabs.ids, s.sessionId], shells: { ...tabs.shells, [s.sessionId]: n }, active: tabs.active ?? s.sessionId, seq: Math.max(tabs.seq, n) };
  }

  const panel = groups.flat();
  const names = Object.fromEntries(Object.entries(saved?.names ?? {}).filter(([id]) => panel.includes(id)));
  const active = saved?.active && panel.includes(saved.active) ? saved.active : (panel[0] ?? null);
  const open = panel.length > 0 && (saved?.open ?? false);
  return { groups, names, active, open, max: open && (saved?.max ?? false), deck };
}
