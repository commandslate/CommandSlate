import { l10n } from "../../l10n.ts";
import { showTeammatePage } from "../../store.ts";
import { Count } from "../../ui/Count.tsx";
import styles from "./ChatSwitch.module.scss";

/** The open teammate's chat or its Home, with what its Home holds for the operator counted on its tab. */
export function PageSwitch(props: { page: "chat" | "home"; waiting: number }) {
  return (
    <div className={styles.chats} role="tablist" aria-label={l10n.home.pagesLabel} data-part="page-switch">
      <button className={styles.chat} role="tab" aria-selected={props.page === "chat"} data-page="chat" onClick={() => showTeammatePage("chat")}>
        {l10n.home.chatTab}
      </button>
      <button
        className={styles.chat}
        role="tab"
        aria-selected={props.page === "home"}
        data-page="home"
        title={props.waiting > 0 ? l10n.home.waiting(props.waiting) : undefined}
        onClick={() => showTeammatePage("home")}
      >
        {l10n.home.tab}
        {props.waiting > 0 && <Count value={props.waiting} max={9} />}
      </button>
    </div>
  );
}
