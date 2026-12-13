import { Expand, Shrink, X } from "lucide-react";
import { useState } from "react";

import type { ChatSubAgent } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { useNow } from "../../lib/time.ts";
import { Dialog } from "../../ui/Dialog.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { dotState, heading, isRunning, reading, splitAnswer } from "../_lib/subAgents.ts";
import styles from "./SubAgentDialog.module.scss";
import { SubAgentOutput } from "./SubAgentOutput.tsx";

/** The picked agent's line under its title: `Explore · Working · 5 tools · 1m 38s`. */
function Facts(props: ReturnType<typeof heading>) {
  const rest = [props.tools > 0 && l10n.subAgentTools(props.tools), props.tokens, props.elapsed].filter(Boolean);
  return (
    <p className={styles.facts}>
      <span className={styles.factsName}>{props.name}</span>
      <span className={styles.rowWord} data-state={props.state}>
        {props.word}
      </span>
      {rest.map((fact) => (
        <span key={String(fact)}>{fact}</span>
      ))}
    </p>
  );
}

/**
 * The Agents window, laid out as a desktop app's is: a sidebar of every
 * agent the chat has started, each by what it was asked, and the picked
 * one beside it under a title, its brief and log as plain content. It
 * opens on the agent it was opened from, else the first.
 */
export function SubAgentDialog(props: { agents: ChatSubAgent[]; initialId?: string; onClose: () => void }) {
  const { agents } = props;
  const [picked, setPicked] = useState(props.initialId);
  const [full, setFull] = useState(false);
  const running = agents.filter((a) => isRunning(a.status)).length;
  const now = useNow(running > 0);
  const selected = agents.find((a) => a.id === picked) ?? agents[0];
  const { feed, result } = splitAnswer(selected);
  return (
    <Dialog
      title={l10n.subAgentsTitle(agents.length)}
      wide
      full={full}
      onClose={props.onClose}
      actions={
        <>
          {running > 0 && <span className={styles.chip}>{l10n.subAgentsRunning(running)}</span>}
          <IconButton
            title={full ? l10n.subAgentsExitFullScreen : l10n.subAgentsFullScreen}
            aria-label={full ? l10n.subAgentsExitFullScreen : l10n.subAgentsFullScreen}
            onClick={() => setFull(!full)}
          >
            {full ? <Shrink size={14} /> : <Expand size={14} />}
          </IconButton>
          <IconButton title={l10n.close} aria-label={l10n.close} data-action="sub-agents-close" onClick={props.onClose}>
            <X size={15} />
          </IconButton>
        </>
      }
    >
      <div className={full ? styles.bodyFull : styles.body} data-part="sub-agent-dialog">
        {!selected ? (
          <p className={styles.none}>{l10n.subAgentsNone}</p>
        ) : (
          <>
            <nav className={styles.list}>
              {agents.map((a) => (
                <button key={a.id} className={styles.row} aria-selected={a.id === selected.id} onClick={() => setPicked(a.id)}>
                  <Dot state={dotState(a.status)} />
                  <span className={styles.rowText}>
                    <span className={styles.rowTitle}>{a.description ?? a.name ?? l10n.subAgentFallbackName}</span>
                    <span className={styles.rowMeta}>
                      <span>{a.name ?? l10n.subAgentFallbackName}</span>
                      <span className={styles.rowWord} data-state={dotState(a.status)}>
                        {reading(a, now)}
                      </span>
                    </span>
                  </span>
                </button>
              ))}
            </nav>
            <section className={styles.detail}>
              <header className={styles.detailHead}>
                <h3 className={styles.detailTitle}>{selected.description ?? selected.name ?? l10n.subAgentFallbackName}</h3>
                <Facts {...heading(selected, undefined, now)} />
              </header>
              <div className={styles.output}>
                <SubAgentOutput
                  key={selected.id}
                  flat
                  brief={selected.prompt}
                  feed={feed}
                  result={result}
                  running={isRunning(selected.status)}
                  failed={selected.status === "failed"}
                />
              </div>
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}
