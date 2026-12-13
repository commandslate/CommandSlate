// The agent's own plan as one checklist in the turn's work log, updated in
// place: the turn's first plan step carries the plan as the
// turn last left it, its header Planned · 3 tasks · 1 done, and every step
// under it. Claude's TodoWrite and
// task tools, Codex's plan and Grok's plan all arrive the same, folded by the
// engine.
import { ListChecks } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { todoProgress } from "../_lib/liveWork.ts";
import styles from "./PlanChecklist.module.scss";
import { TodoList } from "./TodoList.tsx";
import { ToolStep } from "./ToolStep.tsx";

/** Whether [step] holds the plan the agent works on now: the chat's newest plan, while it works. */
function useCurrent(step: ChatMessage): boolean {
  return useStore((s) => s.chat?.working === true && s.chat.messages.findLast((m) => m.plan !== undefined)?.id === step.id);
}

export function PlanChecklist(props: { step: ChatMessage }) {
  const todos = props.step.plan ?? [];
  const current = useCurrent(props.step);
  // An emptied plan is the plain step it came in on.
  if (todos.length === 0) return <ToolStep message={props.step} />;
  const { done, total } = todoProgress(todos);
  return (
    <div className={styles.plan} data-item="plan">
      <div className={styles.head}>
        <ListChecks size={15} className={styles.icon} />
        <span className={styles.verb}>{l10n.chatWork.planned}</span>
        <span className={styles.counts}>{l10n.chatWork.todoCounts(total, done)}</span>
      </div>
      <div className={styles.list}>
        <TodoList todos={todos} running={current} />
      </div>
    </div>
  );
}
