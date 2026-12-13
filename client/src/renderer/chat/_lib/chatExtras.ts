// What the engine sends beside a thread chat's messages for the cards drawn
// among them (ulim1, note1, bgw1, build1, ctx1), for each
// card to find its own: the usage-limit card and the session notices where
// they stand, a build's live card on its step, the background work over the
// composer. Data only, as the engine sent it; what a card does goes through
// the engine from the card's own `_lib`.
import { createContext, useContext } from "react";

import type { ChatBackgroundWork, ChatBuild, ChatNotice, ThreadContext, UsageLimit } from "../../../engine/wire.ts";

export type ChatExtras = {
  /** The thread the chat is, for a card's call to the engine; absent in a teammate's chat. */
  threadId?: string;
  /** A turn is running: a setup card offers Install only once it is over (ChatStepLedger.turnActive). */
  working: boolean;
  usageLimit?: UsageLimit;
  notices: ChatNotice[];
  backgroundWork: ChatBackgroundWork[];
  /** By the step each runs in. */
  builds: Map<string, ChatBuild>;
  threadContext?: ThreadContext;
};

export const NO_EXTRAS: ChatExtras = { working: false, notices: [], backgroundWork: [], builds: new Map() };

export function buildsByStep(builds: ChatBuild[] | undefined): Map<string, ChatBuild> {
  return new Map((builds ?? []).map((b) => [b.messageId, b]));
}

export const ChatExtrasContext = createContext<ChatExtras>(NO_EXTRAS);

export const useChatExtras = (): ChatExtras => useContext(ChatExtrasContext);
