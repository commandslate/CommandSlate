// The coordinator chat's sub-thread card, fed from the store: each
// sub-thread's record and list row as the engine pushes them, and its recent
// chat, read every few seconds while it works (once when it stops) for the
// card's ticker, step pips and heartbeat.
import { useEffect, useMemo, useState, type ReactNode } from "react";

import { modelName, providerName } from "../../providers/providers.ts";
import { ask, messageThread, selectThread, setLandOrder, useStore } from "../../store.ts";
import { useNow } from "../../lib/time.ts";
import { SubThreadsCard, type SubThreadView } from "../_components/SubThreadsCard.tsx";
import { activityOf, isActive, NO_ACTIVITY, settledAt, subThreadState, subThreadsOf, type SubThreadActivity } from "./subThreads.ts";

/** How often a working sub-thread's chat is read again. */
const POLL_MS = 5000;
/** How much of its chat each read takes: enough for its latest steps and plan. */
const READ_LIMIT = 40;

/** Each of [ids]' recent chat, read again every few seconds for those in [working], once for the rest. */
function useActivities(workspaceDir: string | null, ids: string[], working: string[]): Record<string, SubThreadActivity> {
  const [seen, setSeen] = useState<Record<string, SubThreadActivity>>({});
  const idsKey = ids.join(",");
  const workingKey = working.join(",");
  useEffect(() => {
    if (!workspaceDir || !idsKey) return;
    let live = true;
    const read = async (id: string) => {
      try {
        const reply = await ask({ type: "readThreadChat", workspaceDir, threadId: id, limit: READ_LIMIT }, "threadChat");
        if (live) setSeen((was) => ({ ...was, [id]: activityOf(reply.messages ?? []) }));
      } catch {
        // A chat that cannot be read keeps what was last read of it.
      }
    };
    // Everything once now (a thread that just stopped is read for how it ended), then the working ones on a beat.
    idsKey.split(",").forEach((id) => void read(id));
    const beat = workingKey ? window.setInterval(() => workingKey.split(",").forEach((id) => void read(id)), POLL_MS) : undefined;
    return () => {
      live = false;
      if (beat !== undefined) window.clearInterval(beat);
    };
  }, [workspaceDir, idsKey, workingKey]);
  return seen;
}

/**
 * Coordinator [threadId]'s sub-thread card, when it has sub-threads: the
 * node, whether it is pinned over the composer (any still at work), and
 * when the group settled, for where the timeline puts it once it is not.
 */
export function useSubThreadGroup(threadId: string): { node: ReactNode; pinned: boolean; settledAt: number } | null {
  const threads = useStore((s) => s.threads);
  const rows = useStore((s) => s.threadRows);
  const work = useStore((s) => s.threadWork);
  const providers = useStore((s) => s.providers);
  const workspaceDir = useStore((s) => s.workspaceDir);
  const coordinator = useMemo(() => threads.find((t) => t.id === threadId), [threads, threadId]);
  const subs = useMemo(() => subThreadsOf(threads, threadId), [threads, threadId]);
  const ids = subs.map((t) => t.id);
  // The group's titles, the coordinator's among them, for the land plan's suggested order.
  const titles = useMemo(() => Object.fromEntries([...(coordinator ? [coordinator] : []), ...subs].map((t) => [t.id, t.title ?? ""])), [coordinator, subs]);
  const working = subs.filter((t) => rows[t.id]?.working).map((t) => t.id);
  const activities = useActivities(workspaceDir, ids, working);
  const views: SubThreadView[] = subs.map((thread) => {
    const row = rows[thread.id];
    const activity = activities[thread.id] ?? NO_ACTIVITY;
    const model = row?.model;
    const provider = providers.find((p) => p.id === (model?.provider ?? thread.provider));
    return {
      thread,
      state: subThreadState(thread, row, activity),
      model: model?.model ? modelName(provider, model.model) : providerName(providers, thread.provider),
      activity,
      added: work[thread.id]?.added ?? 0,
      removed: work[thread.id]?.deleted ?? 0,
    };
  });
  const pinned = views.some((v) => isActive(v.state));
  const now = useNow(pinned);
  if (views.length === 0) return null;
  return {
    pinned,
    settledAt: settledAt(subs),
    node: (
      <SubThreadsCard
        views={views}
        landCheck={coordinator?.landCheck}
        landOrder={coordinator?.landOrder}
        titles={titles}
        onUseOrder={coordinator ? (order) => setLandOrder(coordinator.id, order) : undefined}
        now={now}
        settled={!pinned}
        onOpen={selectThread}
        onMessage={messageThread}
      />
    ),
  };
}
