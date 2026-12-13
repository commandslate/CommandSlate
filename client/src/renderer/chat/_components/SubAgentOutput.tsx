import { CircleCheck, CircleX } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { Markdown } from "./Markdown.tsx";
import { SubAgentLogRow, SubAgentThinkingRow } from "./SubAgentLogRow.tsx";
import styles from "./SubAgentOutput.module.scss";

/** The newest steps the log shows until asked for the rest. */
const FEED_WINDOW = 30;

function Section(props: { label: string; icon?: ReactNode; tone?: "passed" | "failed"; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <div className={styles.label} data-tone={props.tone}>
        {props.icon}
        {props.label}
      </div>
      {props.children}
    </section>
  );
}

/** What the agent was asked: three lines, and the rest when those clip it. */
function Brief(props: { text: string }) {
  const [full, setFull] = useState(false);
  const [clips, setClips] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !full) setClips(el.scrollHeight > el.clientHeight + 1);
  }, [props.text, full]);
  return (
    <>
      <p ref={body} className={full ? styles.briefFull : styles.brief}>
        {props.text}
      </p>
      {(clips || full) && (
        <button className={styles.link} onClick={() => setFull(!full)}>
          {full ? l10n.subAgentShowLess : l10n.subAgentShowFullBrief}
        </button>
      )}
    </>
  );
}

/** One line of an agent's own chat: a call, a thought, an error or its words. */
export function FeedRow(props: { message: ChatMessage; running: boolean }) {
  const { message } = props;
  switch (message.kind) {
    case "tool":
      return <SubAgentLogRow step={message} agentRunning={props.running} />;
    case "thinking":
      return <SubAgentThinkingRow text={message.text} />;
    case "error":
      return <p className={styles.error}>{message.text}</p>;
    case "assistant":
      // The agent's own words: prose, set off from the log by a rule.
      return (
        <div className={styles.words}>
          <Markdown text={message.text} />
        </div>
      );
    default:
      return null;
  }
}

/**
 * An opened agent: what it was asked, its log of steps and words, and its
 * answer, each a section of one panel. The card, the tray and the Agents
 * window all show it.
 */
export function SubAgentOutput(props: {
  brief?: string;
  feed: ChatMessage[];
  result?: string;
  running: boolean;
  failed: boolean;
  /** Plain content on the page, not a boxed panel: for a window that is about this agent alone. */
  flat?: boolean;
}) {
  const [all, setAll] = useState(false);
  const { feed } = props;
  const hidden = all ? 0 : Math.max(0, feed.length - FEED_WINDOW);
  return (
    <div className={styles.panel} data-part="sub-agent-output" data-flat={props.flat || undefined}>
      {props.brief && (
        <Section label={l10n.subAgentBrief}>
          <Brief text={props.brief} />
        </Section>
      )}
      <Section label={l10n.subAgentOutput}>
        {feed.length === 0 ? (
          <p className={styles.empty}>{props.running ? l10n.subAgentWaiting : l10n.subAgentNoOutput}</p>
        ) : (
          <div className={styles.log}>
            {hidden > 0 && (
              <button className={styles.link} onClick={() => setAll(true)}>
                {l10n.subAgentShowEarlier(hidden)}
              </button>
            )}
            {feed.slice(hidden).map((m) => (
              <FeedRow key={m.id} message={m} running={props.running} />
            ))}
          </div>
        )}
      </Section>
      {props.result && (
        <Section
          label={props.failed ? l10n.subAgentFailed : l10n.subAgentResult}
          tone={props.failed ? "failed" : "passed"}
          icon={props.failed ? <CircleX size={11} /> : <CircleCheck size={11} />}
        >
          <div className={styles.result}>
            <Markdown text={props.result} />
          </div>
        </Section>
      )}
    </div>
  );
}
