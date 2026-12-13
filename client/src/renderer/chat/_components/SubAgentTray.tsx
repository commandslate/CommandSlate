import { ChevronDown, Expand, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { duration, useNow } from "../../lib/time.ts";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { doing, dotState, heading, isRunning, nextTrayExpiry, planProgress, reading, splitAnswer, statusWord, trayAgents } from "../_lib/subAgents.ts";
import { Shimmer } from "./Shimmer.tsx";
import { SubAgentHeading } from "./SubAgentHeading.tsx";
import { SubAgentOutput } from "./SubAgentOutput.tsx";
import styles from "./SubAgentTray.module.scss";

function Chip(props: { agent: ChatSubAgent; now: number; showName: boolean; selected: boolean; onPick: () => void; onClose: () => void }) {
  const { agent, now } = props;
  const running = isRunning(agent.status);
  const describes = Boolean(agent.description);
  const withName = props.showName || !describes;
  const trailing = running && agent.startedAt !== undefined ? duration(now - agent.startedAt) : statusWord(agent.status);
  const activity = running ? doing(agent) : undefined;
  const plan = planProgress(agent);
  return (
    <span className={styles.chip} data-selected={props.selected || undefined} data-wide={activity ? true : undefined}>
      <button className={styles.pick} title={reading(agent, now)} onClick={props.onPick}>
        <Dot state={dotState(agent.status)} />
        <span className={styles.label}>
          {withName && <span className={styles.name}>{agent.name ?? l10n.subAgentFallbackName}</span>}
          {describes && <span className={withName ? styles.descriptionDim : styles.description}>{agent.description}</span>}
        </span>
        {plan && <span className={styles.figure}>{plan}</span>}
        {activity && <Shimmer className={styles.doing}>{activity}</Shimmer>}
        <span className={styles.trailing} data-state={running ? undefined : dotState(agent.status)}>
          {trailing}
        </span>
      </button>
      {!running && (
        <IconButton className={styles.close} title={l10n.close} aria-label={l10n.close} onClick={props.onClose}>
          <X size={11} />
        </IconButton>
      )}
    </span>
  );
}

/** The opened agent over the strip: its header, then its output, kept scrolled to the newest line. */
function Opened(props: { agent: ChatSubAgent; now: number; onHide: () => void }) {
  const { agent } = props;
  const output = useRef<HTMLDivElement>(null);
  const { feed, result } = splitAnswer(agent);
  useLayoutEffect(() => {
    const el = output.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [agent]);
  return (
    <div className={styles.opened}>
      <div className={styles.openedHead}>
        <SubAgentHeading {...heading(agent, undefined, props.now)} />
        <IconButton title={l10n.subAgentsHideOutput} aria-label={l10n.subAgentsHideOutput} onClick={props.onHide}>
          <ChevronDown size={14} />
        </IconButton>
      </div>
      <div className={styles.output} ref={output}>
        <SubAgentOutput brief={agent.prompt} feed={feed} result={result} running={isRunning(agent.status)} failed={agent.status === "failed"} />
      </div>
    </div>
  );
}

/**
 * Above the composer while the chat's sub-agents work: a chip per agent,
 * running ones and each settled one for a moment after, and a chip's click
 * opens its output over the strip. The last button opens the Agents window.
 */
export function SubAgentTray(props: { agents: ChatSubAgent[]; onOpenAll: (id?: string) => void }) {
  const [openId, setOpenId] = useState<string>();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const running = props.agents.filter((a) => isRunning(a.status)).length;
  const now = useNow(running > 0);
  const [, redraw] = useState(0);
  const shown = trayAgents(props.agents, Date.now(), hidden, openId);
  const expiry = nextTrayExpiry(props.agents, Date.now(), hidden);

  // A settled agent leaves when its moment is up, with nothing else to redraw the tray.
  useEffect(() => {
    if (expiry === undefined) return;
    const timer = window.setTimeout(() => redraw((n) => n + 1), expiry - Date.now() + 50);
    return () => window.clearTimeout(timer);
  }, [expiry]);

  if (shown.length === 0) return null;
  const opened = shown.find((a) => a.id === openId);
  const showNames = new Set(shown.map((a) => a.name)).size > 1;
  const close = (id: string) => {
    if (openId === id) setOpenId(undefined);
    setHidden((h) => new Set(h).add(id));
  };
  return (
    <div className={styles.tray} data-part="sub-agent-tray">
      <div className={styles.column}>
        {opened && <Opened key={opened.id} agent={opened} now={now} onHide={() => setOpenId(undefined)} />}
        <div className={styles.strip}>
          <Shimmer active={running > 0} className={running > 0 ? styles.count : styles.countDone}>
            {running > 0 ? l10n.subAgentsRunning(running) : l10n.subAgentsDone}
          </Shimmer>
          <div className={styles.chips}>
            {shown.map((a) => (
              <Chip
                key={a.id}
                agent={a}
                now={now}
                showName={showNames}
                selected={a.id === openId}
                onPick={() => setOpenId(a.id === openId ? undefined : a.id)}
                onClose={() => close(a.id)}
              />
            ))}
          </div>
          <IconButton title={l10n.subAgentsViewAll} aria-label={l10n.subAgentsViewAll} data-action="sub-agents-view-all" onClick={() => props.onOpenAll(openId)}>
            <Expand size={13} />
          </IconButton>
        </div>
      </div>
    </div>
  );
}
