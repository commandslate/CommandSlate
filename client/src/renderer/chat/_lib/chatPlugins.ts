// The steps where the chat draws its plugins live: the last save into the chat
// of each plugin, for the timeline to pick each one's card.
import { createContext, useContext } from "react";

export const ChatPluginsContext = createContext<ReadonlySet<string>>(new Set());

export const useChatPlugins = (): ReadonlySet<string> => useContext(ChatPluginsContext);
