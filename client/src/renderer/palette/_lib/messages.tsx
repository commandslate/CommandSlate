// The messages that hold what is typed in the palette, from every thread
// (msrch1). The engine searches; the rows come after everything else's.
import { MessageSquareQuote } from "lucide-react";
import { useEffect, useState } from "react";

import type { MessageHit } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { ask, forWorkspace, type State } from "../../store.ts";
import { WorkspaceTile } from "../../workspaces/_components/WorkspaceTile.tsx";
import type { Item } from "./rank.ts";

const MIN_CHARS = 3;
/** How long typing rests before the engine is asked. */
const SETTLE_MS = 160;
/** How soon it is asked again while it still has transcripts to read. */
const AGAIN_MS = 1000;

/** What was found for a query, and how many threads are still to be read. */
export type Said = { query: string; items: Item[]; left: number };

function row(s: State, hit: MessageHit): Item[] {
  const workspace = s.workspaces.find((w) => w.workspaceDir === hit.workspaceDir);
  const here = hit.workspaceDir === s.workspaceDir;
  const thread = (here ? s.threads : (s.spaceThreads[hit.workspaceDir] ?? [])).find((t) => t.id === hit.threadId);
  // A thread the sidebar does not list has nowhere to open.
  if (!workspace || !thread) return [];
  return [
    {
      id: `message:${hit.threadId}:${hit.messageId}`,
      kind: "message",
      label: hit.text,
      lit: [hit.start, hit.end],
      icon: <MessageSquareQuote size={15} />,
      detail: thread.title?.trim() || l10n.untitled,
      space: s.workspaces.length > 1 ? { label: workspace.label, tile: <WorkspaceTile workspace={workspace} size={14} /> } : undefined,
      spaceDir: hit.workspaceDir,
      run: () => forWorkspace({ kind: "thread", id: hit.threadId, workspaceDir: here ? undefined : hit.workspaceDir, find: { messageId: hit.messageId, query: hit.find } }),
    },
  ];
}

/** The messages holding [typed], of [scope]'s space alone when given; null while there is nothing to search or no answer yet. */
export function useMessages(board: State, typed: string, scope: string | undefined): { said: Said | null; searching: boolean } {
  const served = board.status?.capabilities?.includes("msrch1") ?? false;
  const query = typed.trim();
  const wanted = served && query.length >= MIN_CHARS;
  const [said, setSaid] = useState<Said | null>(null);
  useEffect(() => {
    if (!wanted) return setSaid(null);
    let timer: ReturnType<typeof setTimeout>;
    let current = true;
    const look = () =>
      ask({ type: "searchMessages", query, workspaceDir: scope }, "messagesFound").then(
        ({ hits, left }) => {
          if (!current) return;
          setSaid({ query, items: hits.flatMap((hit) => row(board, hit)), left });
          if (left > 0) timer = setTimeout(look, AGAIN_MS);
        },
        () => current && setSaid({ query, items: [], left: 0 }),
      );
    timer = setTimeout(look, SETTLE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [wanted, query, scope, board]);
  return { said: wanted ? said : null, searching: wanted && said?.query !== query };
}
