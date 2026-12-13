import { Circle, CircleCheck, CircleDot } from "lucide-react";

import type { ChatTodo } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { todoProgress } from "../_lib/liveWork.ts";
import { Shimmer } from "./Shimmer.tsx";
import styles from "./TodoList.module.scss";

function TodoMark(props: { status: ChatTodo["status"] }) {
  switch (props.status) {
    case "completed":
      return <CircleCheck size={12} className={styles.done} />;
    case "inProgress":
      return <CircleDot size={12} className={styles.now} />;
    default:
      return <Circle size={12} className={styles.later} />;
  }
}

/**
 * An agent's own plan: a mark per step, the current one
 * shimmering while it works. With [window], a long plan shows that many
 * steps around the current one.
 */
export function TodoList(props: { todos: ChatTodo[]; running: boolean; window?: number }) {
  const { todos, window } = props;
  let from = 0;
  let to = todos.length;
  if (window !== undefined && todos.length > window) {
    const at = todos.findIndex((t) => t.status !== "completed");
    from = Math.min(Math.max(at < 0 ? todos.length - window : at - 1, 0), todos.length - window);
    to = from + window;
  }
  return (
    <div className={styles.plan} data-part="todo-list">
      {todos.slice(from, to).map((t, k) => (
        <div key={from + k} className={styles.todo} data-status={t.status}>
          <TodoMark status={t.status} />
          <Shimmer active={props.running && t.status === "inProgress"}>{t.text}</Shimmer>
        </div>
      ))}
      {to - from < todos.length && <span className={styles.progress}>{l10n.chatWork.planProgress(todoProgress(todos).done, todos.length)}</span>}
    </div>
  );
}
