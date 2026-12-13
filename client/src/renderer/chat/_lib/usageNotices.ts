// What the usage-limit card and the session notices ask of the engine
// (ulim1, note1): the card's wait for the reset (`resumeAtUsageReset`), and
// a notice's Sign in (`signInMcpServer`). The engine keeps the wait, sends
// the turn and runs the sign-in; the chat is read again for the card's new
// state. A refusal is the engine's own words. What they say is `noticeCopy.ts`.
import { ask, chatMoved, getState, reportFailure } from "../../store.ts";

export * from "./noticeCopy.ts";

const why = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The card's wait: when the account resets (`resumeWhenReady`), at once
 * with now (`continueNow`, and after a move to another account), or called
 * off with cancel (`cancelResume`). False when the engine refused.
 */
export async function resumeAtReset(threadId: string, how: { now?: boolean; cancel?: boolean } = {}): Promise<boolean> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return false;
  try {
    await ask({ type: "resumeAtUsageReset", workspaceDir, threadId, now: how.now || undefined, cancel: how.cancel || undefined }, "ok");
    return true;
  } catch (error) {
    reportFailure("chat", why(error), error, { threadId });
    return false;
  } finally {
    chatMoved();
  }
}

/** A notice row's Sign in: the engine runs it, its progress on the row. */
export async function signInMcpServer(threadId: string, server: string): Promise<void> {
  const workspaceDir = getState().workspaceDir;
  if (!workspaceDir) return;
  try {
    await ask({ type: "signInMcpServer", workspaceDir, threadId, server }, "ok");
  } catch (error) {
    reportFailure("mcp", why(error), error, { threadId, server });
  } finally {
    chatMoved();
  }
}
