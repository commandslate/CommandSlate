import type { TeammateChatReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { showTeammateChat } from "../../store.ts";
import { Dot } from "../../ui/Dot.tsx";
import styles from "./ChatSwitch.module.scss";

type OutsideChat = NonNullable<TeammateChatReply["outsideChats"]>[number];

/** Whose chat with the teammate is shown: the operator's own, or an outside agent's, which is only read. */
export function ChatSwitch(props: { chats: OutsideChat[]; shown: string | null }) {
  return (
    <div className={styles.chats} role="tablist" aria-label={l10n.teamChatsLabel} data-part="chat-switch">
      <button className={styles.chat} role="tab" aria-selected={props.shown === null} data-chat="operator" onClick={() => showTeammateChat(null)}>
        {l10n.teamChatWithYou}
      </button>
      {props.chats.map((c) => (
        <button
          key={c.agentId}
          className={styles.chat}
          role="tab"
          aria-selected={props.shown === c.agentId}
          data-chat={c.agentId}
          onClick={() => showTeammateChat(c.agentId)}
        >
          {(c.waiting || c.working) && <Dot state={c.waiting ? "waiting" : "working"} />}
          {l10n.teamChatWithAgent(c.name)}
        </button>
      ))}
    </div>
  );
}
