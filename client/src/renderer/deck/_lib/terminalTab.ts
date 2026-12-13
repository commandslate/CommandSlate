import type { SessionInfo } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import type { DeckTabs } from "../../store.ts";

/** One tab: a shell, or a run the agent started (whose process may have ended, its output kept). */
export type DeckTerminalTab = { id: string; label: string; run: boolean; exited: boolean };

/**
 * The tabs of [tabs] to drop after a reread of the engine's [sessions]: a
 * shell that exited, and any tab (shell or run) whose session the engine no
 * longer lists, as when it forgot a run without the window hearing it end.
 * Only one [seen] in an earlier list counts as gone, so a tab added while an
 * older list was on its way stays until a list could have held it.
 */
export function goneTabs(tabs: DeckTabs, sessions: readonly SessionInfo[], seen: ReadonlySet<string>): string[] {
  return tabs.ids.filter((id) => {
    const session = sessions.find((s) => s.sessionId === id);
    if (!session) return seen.has(id);
    return tabs.shells[id] !== undefined && !session.running;
  });
}

/** A tab's name: a shell's (what an AI CLI in it calls it, else its number), else the run's project and what it runs there. */
export function tabOf(id: string, tabs: DeckTabs, sessions: SessionInfo[], names: Record<string, string>, titles: Record<string, string> = {}): DeckTerminalTab {
  const session = sessions.find((s) => s.sessionId === id);
  const shell = tabs.shells[id];
  if (shell !== undefined) return { id, label: names[id] ?? titles[id] ?? l10n.deckTerminalShell(shell), run: false, exited: false };
  // The engine names a run "name:action", or just its name for an exec.
  const label = session?.label ?? id;
  const cut = label.lastIndexOf(":");
  const named = session?.key.paneId.endsWith("-exec") || cut < 0 ? label : l10n.deckTerminalRunName(label.slice(0, cut), label.slice(cut + 1));
  return { id, label: names[id] ?? named, run: true, exited: session ? !session.running : false };
}
