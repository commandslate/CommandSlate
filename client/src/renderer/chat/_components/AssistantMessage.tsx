import { CircleCheckBig, GitPullRequest } from "lucide-react";
import { memo } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { showSurface, useStore } from "../../store.ts";
import { closesRequestTurn, requestView } from "../_lib/steps.ts";
import styles from "./AssistantMessage.module.scss";
import { Markdown } from "./Markdown.tsx";
import { MessageActions } from "./MessageActions.tsx";
import { useMessageMenu } from "./MessageMenu.tsx";

/**
 * What the agent said: markdown across the column, with no bubble. Its
 * actions wait for it to finish. A selection in its words can be cited into
 * the composer; a right click elsewhere in it opens its menu. The last reply
 * of a turn that read or acted on the thread's pull requests offers their tab
 * once one is open, or Checks once its pushed branches have any.
 */
export const AssistantMessage = memo(function AssistantMessage(props: { message: ChatMessage; streaming?: boolean }) {
  const { id, text, at } = props.message;
  const { onContextMenu, menu } = useMessageMenu({ id, text, markdown: true, listen: !props.streaming, role: "assistant" });
  const view = useStore((s) =>
    s.view === "thread" && s.threadId && s.chat?.threadId === s.threadId && closesRequestTurn(s.chat.messages, id) ? requestView(s.threadRows[s.threadId]?.ci) : null,
  );
  return (
    <div data-message="assistant" onContextMenu={onContextMenu}>
      <div data-cite="reply">
        <Markdown text={text} streaming={props.streaming} />
      </div>
      {!props.streaming && view === "prs" && (
        <button className={styles.view} data-action="view-pull-requests" onClick={() => showSurface("prs")}>
          <GitPullRequest size={13} />
          {l10n.chatViewPullRequests}
        </button>
      )}
      {!props.streaming && view === "checks" && (
        <button className={styles.view} data-action="view-checks" onClick={() => showSurface("checks")}>
          <CircleCheckBig size={13} />
          {l10n.chatViewChecks}
        </button>
      )}
      {!props.streaming && <MessageActions id={id} text={text} at={at} align="left" listen />}
      {menu}
    </div>
  );
});
