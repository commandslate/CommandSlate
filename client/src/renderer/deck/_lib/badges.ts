// What a deck tab says about its surface without being opened, as an editor's
// view icons do: Source Control's changed files, Checks' roll-up state, how
// many of the Terminal's tabs are still running and how many sub-agents work. Read from what the store
// already holds, so a tab behind costs no read of its own.
import type { CiState } from "../../../engine/wire.ts";
import { isRunning } from "../../chat/_lib/subAgents.ts";
import { deckCheckouts, openDeckTabs, type State } from "../../store.ts";
import type { Surface } from "./layout.ts";

export type Badge = { count: number } | { ci: CiState };

/** [surface]'s badge on the deck on screen, or null when it has nothing to say. */
export function badgeOf(s: State, surface: Surface): Badge | null {
  switch (surface) {
    case "git": {
      const count = deckCheckouts(s).reduce((n, c) => n + (c.changed ?? 0), 0);
      return count > 0 ? { count } : null;
    }
    case "checks": {
      const ci = s.view === "thread" && s.threadId ? s.threadRows[s.threadId]?.ci?.state : undefined;
      return ci && ci !== "skipped" ? { ci } : null;
    }
    case "terminal": {
      const tabs = openDeckTabs(s);
      const count = tabs.ids.filter((id) => s.sessions.find((x) => x.sessionId === id)?.running !== false).length;
      return count > 0 ? { count } : null;
    }
    case "agents": {
      const agents = s.view === "thread" && s.chat?.threadId === s.threadId ? s.chat?.subAgents : undefined;
      const count = agents?.filter((a) => isRunning(a.status)).length ?? 0;
      return count > 0 ? { count } : null;
    }
    case "background": {
      const tasks = s.view === "thread" && s.chat?.threadId === s.threadId ? s.chat?.backgroundTasks : undefined;
      const count = tasks?.filter((t) => t.status === "running").length ?? 0;
      return count > 0 ? { count } : null;
    }
    default:
      return null;
  }
}

/** A badge as one string, so a selector's answer compares equal while it says the same. */
export const badgeKey = (b: Badge | null): string => (b === null ? "" : "count" in b ? `n${b.count}` : `ci${b.ci}`);

export function parseBadge(key: string): Badge | null {
  if (key.startsWith("n")) return { count: Number(key.slice(1)) };
  if (key.startsWith("ci")) return { ci: key.slice(2) as CiState };
  return null;
}
