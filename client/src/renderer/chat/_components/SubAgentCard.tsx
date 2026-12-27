import type { ChatMessage, ChatSubAgent } from "../../../engine/wire.ts";
import { useNow } from "../../lib/time.ts";
import { ModelLogo } from "../../providers/ProviderLogo.tsx";
import { modelName, providerName, useProvider } from "../../providers/providers.ts";
import { useStore } from "../../store.ts";
import { facts, isRunning, naming, preview, splitAnswer, statusOf, useSubAgents } from "../_lib/subAgents.ts";
import styles from "./SubAgentCard.module.scss";

/** The provider that runs an agent, and its model by name when it said which. */
export function useAgentMaker(agent: ChatSubAgent | undefined, step?: ChatMessage): { id: string; model?: string } {
  const { provider } = useSubAgents();
  const id = provider(agent?.startedAt ?? step?.at);
  const known = useProvider(id);
  return { id, model: agent?.model && modelName(known, agent.model) };
}

/** The mark of what runs an agent. */
export function SubAgentLogo(props: { agent?: ChatSubAgent; step?: ChatMessage; size?: number }) {
  const { id } = useAgentMaker(props.agent, props.step);
  return <ModelLogo agent={id} model={props.agent?.model} size={props.size} />;
}

/** What an agent's one line has no room for, on hover: all it was asked, what runs it, how it stands and what it is doing or found. */
export function SubAgentCard(props: { agent?: ChatSubAgent; step?: ChatMessage }) {
  const { agent, step } = props;
  const now = useNow(isRunning(statusOf(agent, step)));
  const { id, model } = useAgentMaker(agent, step);
  const providers = useStore((s) => s.providers);
  const { name, description } = naming(agent, step);
  const words = preview(agent, splitAnswer(agent, step).result);
  return (
    <div className={styles.card} data-part="sub-agent-card">
      <span className={styles.title}>{description ?? name}</span>
      <span className={styles.maker}>
        <ModelLogo agent={id} model={agent?.model} size={13} />
        {[providerName(providers, id), model, description && name].filter(Boolean).join(" · ")}
      </span>
      <span className={styles.facts}>{facts(agent, step, now).join(" · ")}</span>
      {words && <p className={styles.words}>{words}</p>}
    </div>
  );
}
