import { ArrowLeft } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ChatMessage, WorkflowAgent, WorkflowAgentReply, WorkflowRun } from "../../../engine/wire.ts";
import { FeedRow } from "../../chat/_components/SubAgentOutput.tsx";
import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { agentDuration, agentTone, agentWord, tokenCount } from "../_lib/runs.ts";
import styles from "./AgentDetail.module.scss";
import { ResultView } from "./ResultView.tsx";

/** Tool calls the detail shows before "Show all". */
const RECENT_CALLS = 10;
/** Messages of the whole transcript shown at a time. */
const WINDOW = 80;
/** How often a working agent's transcript is read again. */
const REFRESH_MS = 2000;

/** Reads an agent's transcript; null when it cannot be read. */
export type ReadAgent = (runId: string, agentId: string) => Promise<WorkflowAgentReply | null>;

function Heading(props: { children: string }) {
  return <span className={styles.eyebrow}>{props.children}</span>;
}

/** The task the agent was given: four lines, and the rest when asked. */
function Prompt(props: { text: string }) {
  const [whole, setWhole] = useState(false);
  const [clips, setClips] = useState(false);
  const body = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !whole) setClips(el.scrollHeight > el.clientHeight + 1);
  }, [props.text, whole]);
  return (
    <>
      <p ref={body} className={whole ? styles.promptWhole : styles.prompt}>
        {props.text}
      </p>
      {(clips || whole) && (
        <button className={styles.toggle} onClick={() => setWhole(!whole)}>
          {whole ? l10n.workflowShowLess : l10n.workflowShowMore}
        </button>
      )}
    </>
  );
}

/**
 * One workflow agent, drilled into in the Workflows tab: the task it was
 * given, its last tool calls (or its whole transcript) drawn with the chat's
 * own rows, what it returned, and its model, tokens, time and tools. A
 * working agent's transcript is read again every two seconds.
 */
export function AgentDetail(props: { run: WorkflowRun; agent: WorkflowAgent; read: ReadAgent; onBack: () => void }) {
  const { run, agent } = props;
  const id = agent.agentId;
  const [read, setRead] = useState<{ id: string; prompt?: string; feed: ChatMessage[]; size: number } | null>(null);
  const [unreadable, setUnreadable] = useState(false);
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(WINDOW);
  const running = run.status === "running";
  const size = useRef<number | undefined>(undefined);

  useEffect(() => {
    setRead(null);
    setUnreadable(false);
    setAll(false);
    size.current = undefined;
  }, [id]);

  useEffect(() => {
    if (!id) return;
    let gone = false;
    let busy = false;
    const load = async () => {
      if (busy) return;
      busy = true;
      try {
        const answer = await props.read(run.id, id);
        if (gone) return;
        if (!answer) {
          setUnreadable((was) => was || size.current === undefined);
          return;
        }
        // An unchanged transcript keeps what is drawn.
        if (answer.size === size.current) return;
        size.current = answer.size;
        setRead({ id, prompt: answer.prompt ?? undefined, feed: answer.feed, size: answer.size });
        setUnreadable(false);
      } finally {
        busy = false;
      }
    };
    void load();
    const timer = running ? window.setInterval(() => void load(), REFRESH_MS) : undefined;
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [id, run.id, running, props.read]);

  const tone = agentTone(run, agent);
  // What was read for another agent is never shown for this one.
  const current = read && read.id === id ? read : null;
  const feed = current?.feed ?? null;
  const calls = feed?.filter((m) => m.kind === "tool") ?? [];
  const shown = all ? feed!.slice(Math.max(0, feed!.length - limit)) : calls.slice(-RECENT_CALLS);
  const earlier = all && feed ? Math.max(0, feed.length - limit) : 0;
  const result = agent.resultValue ?? agent.result;
  const took = agentDuration(agent);
  const footer = [agent.model, agent.tokens > 0 ? l10n.workflowTokens(tokenCount(agent.tokens)) : undefined, took, agent.toolsUsed?.length ? l10n.workflowAgentTools(agent.toolsUsed.join(", ")) : undefined].filter(
    (p): p is string => !!p,
  );

  return (
    <div className={styles.detail} data-part="workflow-agent" data-agent={id}>
      <div className={styles.head}>
        <IconButton title={l10n.workflowAgentBack} aria-label={l10n.workflowAgentBack} data-action="workflow-agent-back" onClick={props.onBack}>
          <ArrowLeft size={15} />
        </IconButton>
        <span className={styles.label}>{agent.label}</span>
        <span className={styles.word} data-tone={tone ?? "queued"}>
          {agentWord(tone)}
        </span>
      </div>
      {current?.prompt && (
        <section className={styles.section}>
          <Heading>{l10n.workflowAgentPrompt}</Heading>
          <Prompt text={current.prompt} />
        </section>
      )}
      {unreadable ? (
        <p className={styles.note}>{l10n.workflowAgentTranscriptUnavailable}</p>
      ) : feed && feed.length === 0 ? (
        <p className={styles.note}>{l10n.workflowAgentTranscriptEmpty}</p>
      ) : feed ? (
        <section className={styles.section}>
          <div className={styles.callsHead}>
            <Heading>{all ? l10n.workflowAgentTranscript : l10n.workflowAgentRecentCalls}</Heading>
            <button
              className={styles.toggle}
              data-action="workflow-agent-show-all"
              onClick={() => {
                setAll(!all);
                setLimit(WINDOW);
              }}
            >
              {all ? l10n.workflowAgentShowRecent : l10n.workflowAgentShowAll}
            </button>
          </div>
          <div className={styles.feed}>
            {earlier > 0 && (
              <button className={styles.toggle} onClick={() => setLimit(limit + WINDOW)}>
                {l10n.subAgentShowEarlier(earlier)}
              </button>
            )}
            {shown.map((m) => (
              <FeedRow key={m.id} message={m} running={running} />
            ))}
          </div>
        </section>
      ) : null}
      {agent.state === "failed" && agent.error && (
        <section className={styles.section}>
          <Heading>{l10n.workflowRunFailed}</Heading>
          <p className={styles.error}>{agent.error}</p>
        </section>
      )}
      {result !== undefined && result !== null && (
        <section className={styles.section}>
          <Heading>{l10n.workflowResult}</Heading>
          <ResultView value={result} />
        </section>
      )}
      {footer.length > 0 && (
        <div className={styles.footer}>
          {footer.map((part) => (
            <span key={part}>{part}</span>
          ))}
        </div>
      )}
    </div>
  );
}
