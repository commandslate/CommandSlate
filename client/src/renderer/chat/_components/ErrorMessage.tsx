import { CircleAlert } from "lucide-react";

import type { ChatMessage } from "../../../engine/wire.ts";
import styles from "./ErrorMessage.module.scss";

/** Something the agent's CLI reported as going wrong. */
export function ErrorMessage(props: { message: ChatMessage }) {
  return (
    <div className={styles.error} role="alert" data-message="error">
      <CircleAlert size={15} />
      <span>{props.message.text}</span>
    </div>
  );
}
