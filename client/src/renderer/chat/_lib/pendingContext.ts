// The chat's pending sends for the bubbles that stand for them: each one's
// state by its timeline id, and what Retry and Edit do.
import { createContext, useContext } from "react";

import type { PendingSend } from "./pendingSends.ts";

type PendingSends = {
  byId: ReadonlyMap<string, PendingSend>;
  retry?: (clientId: string) => void;
  edit?: (clientId: string) => void;
};

export const PendingSendsContext = createContext<PendingSends | null>(null);

/** The pending send behind the bubble [messageId], when it stands for one. */
export function usePendingSend(messageId: string): { send: PendingSend; retry?: () => void; edit?: () => void } | null {
  const pending = useContext(PendingSendsContext);
  const send = pending?.byId.get(messageId);
  if (!send) return null;
  return {
    send,
    retry: pending?.retry && (() => pending.retry?.(send.clientId)),
    edit: pending?.edit && (() => pending.edit?.(send.clientId)),
  };
}
