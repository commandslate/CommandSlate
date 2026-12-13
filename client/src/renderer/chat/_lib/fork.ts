// Fork in a chat: what the action beside the operator's own message needs
// from the chat it sits in. A thread's chat that can be forked gives it; any
// other (a teammate's, another provider's, a sub-thread's) shows no Fork.
import { createContext } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";

export type Forking = {
  /** The turn still running, which cannot be forked from until it ends. */
  runningTurn: string | null;
  /** Starts a thread with the conversation up to the end of the turn, and opens it. */
  fork: (turnId: string) => Promise<void>;
};

export const ForkContext = createContext<Forking | null>(null);

/** The turn a working chat is on: its last operator message's. Null when no turn runs. */
export function runningTurn(messages: ChatMessage[] | undefined, working: boolean): string | null {
  if (!working) return null;
  return messages?.findLast((m) => m.kind === "user" && m.turnId)?.turnId ?? null;
}
