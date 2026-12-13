// The card for an account that ran out of usage:
// what happened, when it resets, and the two ways to carry on with the
// conversation intact - wait for the reset, and the turn goes again then,
// or move the thread to another account, and it goes again there. Once it
// has (resumed, switched) the card is one quiet line. The
// engine keeps the wait and sends the turn; the card only asks.
import { CirclePause, CirclePlay, Clock, Repeat } from "lucide-react";
import { useState } from "react";

import type { UsageLimit } from "../../../engine/wire.ts";
import { ThreadAccountMenu, useThreadAccountName } from "../../accounts/ThreadAccountChip.tsx";
import { l10n } from "../../l10n.ts";
import { useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { formatResetTime, resumeAtReset } from "../_lib/usageNotices.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import styles from "./UsageLimitCard.module.scss";

const words = l10n.chatNotices;

export function UsageLimitCard(props: { limit: UsageLimit }) {
  const { limit } = props;
  const { threadId } = useChatExtras();
  // The open thread's chat, as primitives so the card draws only when they change.
  const provider = useStore((s) => (s.chat && s.chat.threadId === threadId ? s.chat.provider : undefined));
  const working = useStore((s) => s.chat !== null && s.chat.threadId === threadId && s.chat.working);
  const idle = useStore((s) => s.chat !== null && s.chat.threadId === threadId && s.chat.live && !s.chat.working);
  const name = useThreadAccountName(threadId, provider);
  const [asking, setAsking] = useState(false);

  if (limit.status !== "reached") return null;
  const phase = limit.phase ?? "open";

  if (phase === "resumed" || phase === "switched") {
    const line = phase === "resumed" ? words.resumed : name ? words.movedTo(name) : words.movedToAnother;
    return (
      <div className={styles.settled} data-message="usage-limit" data-phase={phase}>
        {phase === "resumed" ? <CirclePlay size={14} className={styles.settledIcon} /> : <Repeat size={14} className={styles.settledIcon} />}
        <span>{line}</span>
      </div>
    );
  }

  const now = Date.now();
  const inForce = limit.resetsAt !== undefined && limit.resetsAt > now;
  const waiting = phase === "waiting";
  const resets = limit.resetsAt !== undefined ? words.resets(formatResetTime(limit.resetsAt, now)) : limit.resetLabel;
  const meta = [name, resets].filter(Boolean).join(" · ");
  const body = waiting ? (limit.resumeAt !== undefined ? words.waitingAt(formatResetTime(limit.resumeAt, now)) : words.waiting) : words.limitReached;

  const go = async (how: { now?: boolean; cancel?: boolean }) => {
    if (!threadId) return;
    setAsking(true);
    try {
      await resumeAtReset(threadId, how);
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className={styles.card} data-message="usage-limit" data-phase={phase}>
      <div className={styles.head}>
        {waiting ? <Clock size={15} className={styles.icon} /> : <CirclePause size={15} className={styles.icon} />}
        <div className={styles.text}>
          <div className={styles.body}>{body}</div>
          {meta && <div className={styles.meta}>{meta}</div>}
        </div>
      </div>
      {threadId && (
        <div className={styles.actions}>
          {provider && (
            <ThreadAccountMenu
              threadId={threadId}
              provider={provider}
              chatLimit={limit}
              idle={idle}
              up
              trigger={(isOpen, toggle) => (
                <Button variant="primary" aria-expanded={isOpen} disabled={asking} data-action="usage-limit-choose-account" onClick={toggle}>
                  {words.chooseAccount}
                </Button>
              )}
            />
          )}
          {waiting ? (
            <>
              <Button disabled={asking || working} data-action="usage-limit-resume-now" onClick={() => void go({ now: true })}>
                {words.resumeNow}
              </Button>
              <Button variant="quiet" disabled={asking} data-action="usage-limit-cancel" onClick={() => void go({ cancel: true })}>
                {words.cancel}
              </Button>
            </>
          ) : inForce ? (
            <Button disabled={asking} data-action="usage-limit-resume-when-ready" onClick={() => void go({})}>
              {words.resumeWhenReady}
            </Button>
          ) : (
            <Button disabled={asking || working} data-action="usage-limit-resume-now" onClick={() => void go({ now: true })}>
              {words.resumeNow}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
