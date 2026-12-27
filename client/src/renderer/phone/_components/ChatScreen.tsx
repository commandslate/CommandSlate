import { ArrowLeft } from "lucide-react";
import { useState } from "react";

import type { PhoneAct, PhoneThread } from "../../../shared/phone.ts";
import { phoneWords as t } from "../../l10n.ts";
import type { Chat } from "../../store.ts";
import { NotDone } from "../_lib/client.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import styles from "./ChatScreen.module.scss";
import { Message } from "./Message.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { ReplyBar } from "./ReplyBar.tsx";

/** One thread: what was said, what waits on the operator, and a reply. */
export function ChatScreen(props: {
  thread: string;
  about?: PhoneThread;
  chat: Chat | null;
  gone: boolean;
  /** The computer is out of reach, so nothing can be asked of it. */
  away: boolean;
  ask: (asked: PhoneAct) => Promise<void>;
  onBack: () => void;
}) {
  const { thread, chat, away } = props;
  const [refused, setRefused] = useState<string | null>(null);
  const [paging, setPaging] = useState(false);
  /** Asks, and says so when it did not go through; true when it did. */
  const ask = async (asked: PhoneAct): Promise<boolean> => {
    setRefused(null);
    try {
      await props.ask(asked);
      return true;
    } catch (error) {
      setRefused(error instanceof NotDone && error.message ? t.notSent(error.message) : t.notSentUnknown);
      return false;
    }
  };
  const before = chat?.sync?.cursor ?? chat?.messages[0]?.id;
  const earlier = () => {
    if (!before) return;
    setPaging(true);
    void ask({ verb: "earlier", thread, before }).finally(() => setPaging(false));
  };
  const approvals = chat?.approvals ?? [];
  const [approval] = approvals;

  return (
    <main className={styles.screen}>
      <header className={styles.head}>
        <button className={styles.back} aria-label={t.back} title={t.back} onClick={props.onBack}>
          <ArrowLeft size={22} />
        </button>
        <div className={styles.name}>
          <h1>{props.about?.title || t.untitled}</h1>
          {props.about?.space && <span>{props.about.space}</span>}
        </div>
      </header>

      <div className={styles.scroll}>
        <div className={styles.said}>
          {props.gone && <p className={styles.note}>{t.gone}</p>}
          {!chat && !props.gone && <p className={styles.note}>{t.loading}</p>}
          {chat?.more && (
            <button className={styles.earlier} disabled={paging || away} data-action="earlier" onClick={earlier}>
              {t.earlier}
            </button>
          )}
          {chat && chat.messages.length === 0 && <p className={styles.note}>{t.emptyChat}</p>}
          {chat?.messages.map((message) => (
            <Message key={message.id} message={message} />
          ))}
          {chat?.queued?.map((turn) => (
            <div key={turn.id} className={styles.queued} data-queued>
              <p>{turn.text}</p>
              <span>{t.queued}</span>
            </div>
          ))}
          {chat && (chat.working || chat.waking) && !approval && !chat.question && (
            <p className={styles.working} role="status">
              {chat.waking && !chat.working ? t.waking : t.working}
            </p>
          )}
          {chat?.repoRequest && <p className={styles.note}>{t.repoRequest(chat.repoRequest.repo)}</p>}
          {chat?.question && (
            <QuestionCard
              key={chat.question.requestId}
              asked={chat.question}
              away={away}
              onAnswer={(answer) => ask({ verb: "answer", thread, requestId: chat.question!.requestId, ...answer })}
            />
          )}
          {approval && (
            <ApprovalCard
              key={approval.requestId}
              approval={approval}
              more={approvals.length - 1}
              away={away}
              onAnswer={(allow) => ask({ verb: "approve", thread, requestId: approval.requestId, allow })}
            />
          )}
          {refused && (
            <p className={styles.refused} role="alert">
              {refused}
            </p>
          )}
        </div>
      </div>

      {chat && !props.gone && <ReplyBar working={chat.working} away={away} onSend={(text) => ask({ verb: "reply", thread, text })} onStop={() => ask({ verb: "stopTurn", thread })} />}
    </main>
  );
}
