// Which window answers an agent's browser request, and whether its Browser can.
// Every window watching threads hears the notice; only the one showing the
// thread answers it, so a popped thread's window answers for its thread and
// the workspace window for the rest.
import type { BrowserControlNotice } from "../../../shared/browserControl.ts";
import { toUrl } from "./address.ts";

export type RouteView = {
  workspaceDir: string | null;
  view: string;
  threadId: string | null;
  /** The threads in windows of their own. */
  popped: readonly string[];
  /** The thread this window was popped out for, else null. */
  poppedThread: string | null;
  /** This window was popped out for a teammate, so it holds no thread's deck. */
  teammateWindow?: boolean;
};

export type Route = { kind: "ignore" } | { kind: "unavailable"; message: string } | { kind: "drive"; opens: string | null };

/** Whether this window holds [threadId]'s deck: a popped window its own thread's, the workspace window every other's. */
export const holdsThread = (s: Pick<RouteView, "popped" | "poppedThread" | "teammateWindow">, threadId: string): boolean =>
  threadId !== "" && !s.teammateWindow && (s.poppedThread !== null ? threadId === s.poppedThread : !s.popped.includes(threadId));

export function routeBrowserControl(s: RouteView, notice: BrowserControlNotice): Route {
  if (!holdsThread(s, notice.threadId)) return { kind: "ignore" };
  if (notice.workspaceDir !== s.workspaceDir) {
    return { kind: "unavailable", message: "CommandSlate has another workspace open, so this thread's browser is not on screen. Ask the operator to open its workspace." };
  }
  if (s.view !== "thread" || s.threadId !== notice.threadId) {
    return { kind: "unavailable", message: "The operator is not on this thread, so its browser is not on screen. Ask them to open the thread, then try again." };
  }
  return { kind: "drive", opens: pageItOpens(notice) };
}

/** The page a navigate opens, which can start an empty or closed Browser on it. A new tab's page opens in its own tab. */
function pageItOpens({ request }: BrowserControlNotice): string | null {
  const asked = request.action === "navigate" ? request.params.url : null;
  if (typeof asked !== "string" || /^(back|forward|reload)$/i.test(asked.trim())) return null;
  return toUrl(asked);
}
