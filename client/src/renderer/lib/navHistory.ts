// Back and forward through the places this window has shown: a workspace's
// page, thread or teammate, as a browser walks its pages. Kept for the run
// only; a reload starts it again.
import { getState, selectTeammate, selectThread, selectWorkspace, showView, subscribeStore, useStore, type View } from "../store.ts";

type Place = { workspaceDir: string; view: View; threadId: string | null; teammateId: string | null };

/** More places than this and the oldest drop off. */
const LIMIT = 100;

const places: Place[] = [];
/** The place on screen, an index into [places]. */
let at = -1;
/** True while going back or forward, so the moves it makes are not recorded as new places. */
let walking = false;

const keyOf = (p: Place) => `${p.workspaceDir}\n${p.view}\n${p.view === "thread" ? p.threadId : p.view === "team" ? p.teammateId : ""}`;

/** Where the window is now, or null between places (no workspace, or a thread view before its thread is picked). */
function here(): Place | null {
  const s = getState();
  if (!s.workspaceDir || (s.view === "thread" && !s.threadId)) return null;
  return { workspaceDir: s.workspaceDir, view: s.view, threadId: s.threadId, teammateId: s.teammateId };
}

/** A place that can still be shown: a thread closed or popped out since is skipped. Another workspace's threads are not loaded, so they are taken on trust. */
function reachable(p: Place): boolean {
  const s = getState();
  if (p.view !== "thread" || p.workspaceDir !== s.workspaceDir) return true;
  return s.threads.some((t) => t.id === p.threadId && !t.archivedAt) && !s.popped.includes(p.threadId ?? "");
}

function record(): void {
  if (walking) return;
  const now = here();
  if (!now || (at >= 0 && keyOf(places[at]) === keyOf(now))) return;
  places.splice(at + 1, places.length, now);
  if (places.length > LIMIT) places.splice(0, places.length - LIMIT);
  at = places.length - 1;
}

record();
subscribeStore(record);

/** The nearest reachable place [step] away (-1 back, 1 forward), or -1 when there is none. */
function target(step: -1 | 1): number {
  for (let i = at + step; i >= 0 && i < places.length; i += step) if (reachable(places[i])) return i;
  return -1;
}

function go(step: -1 | 1): void {
  const to = target(step);
  if (to < 0) return;
  const place = places[to];
  // Moved first, so the buttons read the new place when the moves below tell React.
  at = to;
  walking = true;
  try {
    if (place.workspaceDir !== getState().workspaceDir) selectWorkspace(place.workspaceDir);
    if (place.view === "thread" && place.threadId) selectThread(place.threadId);
    else if (place.view === "team" && place.teammateId) selectTeammate(place.teammateId);
    else showView(place.view);
  } finally {
    walking = false;
  }
}

export const goBack = () => go(-1);
export const goForward = () => go(1);

/** Whether there is a place to go back and forward to. The history is recorded before React reads the store, so this sees each move. */
export function useNavHistory(): { canBack: boolean; canForward: boolean } {
  const canBack = useStore(() => target(-1) >= 0);
  const canForward = useStore(() => target(1) >= 0);
  return { canBack, canForward };
}
