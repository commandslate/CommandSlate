// An empty thread's welcome, over its composer: the time of day and what to make,
// as a chat app greets a new chat, rather than a bare "no messages" line.
import { l10n } from "../../l10n.ts";
import { useChatDate } from "../../lib/useChatDate.ts";
import styles from "./Greeting.module.scss";

/** The part of the day an hour falls in, for its greeting. */
export function partOfDay(hour: number): "morning" | "afternoon" | "evening" {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 18) return "afternoon";
  return "evening";
}

/** Words alone: the time of day, quietly, then the question the composer under it answers. */
export function Greeting(props: { project?: string; hour?: number }) {
  const words = l10n.emptyThread.greeting;
  const date = useChatDate();
  return (
    <div className={styles.greeting} data-part="thread-greeting">
      <div className={styles.hello}>{words[partOfDay(props.hour ?? date.getHours())]}</div>
      <div className={styles.ask}>{props.project ? words.askIn(props.project) : words.ask}</div>
    </div>
  );
}
