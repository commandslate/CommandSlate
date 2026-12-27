import { ArrowLeft } from "lucide-react";
import { useMemo } from "react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { Divider } from "../../chat/_components/Divider.tsx";
import { SubAgentLogo } from "../../chat/_components/SubAgentCard.tsx";
import { SubAgentMark } from "../../chat/_components/SubAgentLine.tsx";
import { Timeline } from "../../chat/_components/Timeline.tsx";
import { conversation, isRunning, naming } from "../../chat/_lib/subAgents.ts";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { AgentBar } from "./AgentBar.tsx";
import styles from "./AgentConversation.module.scss";

/** One agent's conversation, drawn as any chat is, with a bar saying how it stands where the composer would be. */
export function AgentConversation(props: { agent: ChatSubAgent; now: number; onBack: () => void; onStop?: () => void }) {
  const { agent } = props;
  const { name, description } = naming(agent);
  const running = isRunning(agent.status);
  const messages = useMemo(() => conversation(agent), [agent]);
  const turns = useMemo(() => (agent.endedAt === undefined ? undefined : [{ endedAt: agent.endedAt }]), [agent.endedAt]);
  const silent = !running && agent.feed.length === 0 && !agent.answer;
  const notes = useMemo(() => (silent ? [{ key: "no-output", at: Infinity, node: <Divider>{l10n.subAgentNoOutput}</Divider> }] : undefined), [silent]);
  return (
    <div className={styles.page} data-part="sub-agent-conversation" data-agent={agent.id}>
      <header className={styles.head}>
        <IconButton title={l10n.subAgentsBack} aria-label={l10n.subAgentsBack} data-action="sub-agents-back" onClick={props.onBack}>
          <ArrowLeft size={15} />
        </IconButton>
        <SubAgentLogo agent={agent} />
        <h3 className={styles.title} title={description ?? name}>
          {description ?? name}
        </h3>
        <SubAgentMark status={agent.status} />
      </header>
      <Timeline chatKey={agent.id} messages={messages} working={running} more={false} empty={l10n.subAgentWaiting} turns={turns} steps="expanded" settled={notes} />
      <AgentBar agent={agent} now={props.now} onStop={props.onStop} />
    </div>
  );
}
