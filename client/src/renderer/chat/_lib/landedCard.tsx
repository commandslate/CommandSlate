// A landed thread's card for its chat, fed from its list row: each repo's
// landing as the engine read it, the tags over it and their pipelines, and
// Archive for when the work is done.
import type { ReactNode } from "react";

import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { archiveThread, reportFailure, showSurface, useStore, viewCommit } from "../../store.ts";
import { LandedCard } from "../_components/LandedCard.tsx";

/** [threadId]'s landing card, once its work has landed, with when it landed for where the timeline puts it. */
export function useLandedCard(threadId: string): { node: ReactNode; at: number } | null {
  const git = useStore((s) => s.threadRows[threadId]?.git);
  const landings = git?.landed ? (git.landings ?? []) : [];
  const running = landings.some((l) => l.pipelines?.some((p) => p.state === "running" || p.state === "pending"));
  const now = useNow(running);
  if (landings.length === 0) return null;
  const at = Math.max(0, ...landings.map((l) => l.at ?? 0));
  const archive = () => void archiveThread(threadId, true).catch((e: unknown) => reportFailure("threads", l10n.landed.archiveFailed, e));
  return {
    at: at || now,
    node: (
      <LandedCard
        landings={landings}
        now={now}
        onOpenCommit={viewCommit}
        onOpenPipelines={() => showSurface("checks")}
        onArchive={archive}
      />
    ),
  };
}
