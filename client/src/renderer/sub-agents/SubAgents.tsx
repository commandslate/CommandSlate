// The deck's Agents tab: every sub-agent the open thread's chat has
// started, the working ones first, and one's whole conversation in place
// of the list with a way back. A click on an agent's line in the chat
// opens the tab on it.
//
// What is said about an agent is `chat/_lib/subAgents.ts`, shared with its
// line; `_components/` draws the list's row and the conversation.
import { useMemo } from "react";

import type { ChatSubAgent } from "../../engine/wire.ts";
import { isRunning, movesOf, providerAt, SubAgentsContext } from "../chat/_lib/subAgents.ts";
import { l10n } from "../l10n.ts";
import { useNow } from "../lib/time.ts";
import { canStopSubAgent, closeSubAgent, openProvider, openSubAgentOf, showSubAgent, stopSubAgent, useStore } from "../store.ts";
import { AgentConversation } from "./_components/AgentConversation.tsx";
import { AgentRow } from "./_components/AgentRow.tsx";
import styles from "./SubAgents.module.scss";

/** The tab's body, for whichever agents it is given and the one of them opened. */
export function SubAgentsPanel(props: { agents: ChatSubAgent[]; openId?: string; onOpen: (id: string) => void; onBack: () => void; onStop?: (id: string) => void }) {
  const { agents, onStop } = props;
  const working = agents.filter((a) => isRunning(a.status));
  const settled = agents.filter((a) => !isRunning(a.status)).reverse();
  const now = useNow(working.length > 0);
  const stopOf = (a: ChatSubAgent) => (onStop && a.canStop ? () => onStop(a.id) : undefined);
  const opened = agents.find((a) => a.id === props.openId);

  if (opened) return <AgentConversation key={opened.id} agent={opened} now={now} onBack={props.onBack} onStop={stopOf(opened)} />;
  if (agents.length === 0) return <div className={styles.empty}>{l10n.subAgentsNone}</div>;
  const rows = (list: ChatSubAgent[]) => list.map((a) => <AgentRow key={a.id} agent={a} now={now} onOpen={() => props.onOpen(a.id)} onStop={stopOf(a)} />);
  return (
    <div className={styles.list} data-part="sub-agents">
      {working.length > 0 && <span className={styles.heading}>{l10n.subAgentsRunning(working.length)}</span>}
      {rows(working)}
      {settled.length > 0 && <span className={styles.heading}>{l10n.subAgentsSettled(settled.length)}</span>}
      {rows(settled)}
    </div>
  );
}

const NONE: ChatSubAgent[] = [];

/** The open thread's Agents tab. */
export function SubAgents() {
  const agents = useStore((s) => (s.chat && s.chat.threadId === s.threadId ? s.chat.subAgents : undefined));
  const openId = useStore(openSubAgentOf);
  const stops = useStore(canStopSubAgent);
  const provider = useStore(openProvider);
  const moves = useStore((s) => movesOf(s.chat?.messages));
  // What an agent started in turn has no record here, so its line opens in place.
  const inChat = useMemo(() => ({ byMessage: new Map<string, ChatSubAgent>(), provider: providerAt(moves, provider || "claude"), all: true }), [moves, provider]);
  return (
    <SubAgentsContext.Provider value={inChat}>
      <SubAgentsPanel agents={agents ?? NONE} openId={openId} onOpen={showSubAgent} onBack={closeSubAgent} onStop={stops ? (id) => void stopSubAgent(id) : undefined} />
    </SubAgentsContext.Provider>
  );
}
