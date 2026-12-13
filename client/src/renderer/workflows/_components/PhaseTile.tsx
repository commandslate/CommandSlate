import { ChevronDown, ChevronUp } from "lucide-react";
import { useState } from "react";

import type { WorkflowAgent, WorkflowRun } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { settled } from "../_lib/runs.ts";
import { AgentRow } from "./AgentRow.tsx";
import { DotStrip } from "./DotStrip.tsx";
import styles from "./PhaseTile.module.scss";

/** Agents a phase lists before its status filter shows. */
const FILTER_FROM = 8;

type Filter = "all" | "running" | "failed";
const FILTERS: [Filter, string][] = [
  ["all", l10n.workflowFilterAll],
  ["running", l10n.workflowFilterRunning],
  ["failed", l10n.workflowFilterFailed],
];

/**
 * A phase: its title, done of total and dot strip over a chevron; open, its
 * agents, with a status filter when there are many.
 */
export function PhaseTile(props: {
  run: WorkflowRun;
  title: string;
  /** What the tab keeps it open under; empty for the agents under no phase. */
  keyName: string;
  agents: WorkflowAgent[];
  open: boolean;
  onToggle: () => void;
  onOpenAgent?: (agentId: string) => void;
}) {
  const { run, agents, open } = props;
  const [filter, setFilter] = useState<Filter>("all");
  const done = agents.filter(settled).length;
  const shown = agents.filter((a) => filter === "all" || a.state === filter);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <div className={styles.tile} data-phase={props.keyName}>
      <button className={styles.header} aria-expanded={open} data-action="workflow-phase-toggle" onClick={props.onToggle}>
        <span className={styles.top}>
          <span className={styles.title}>{props.title}</span>
          <span className={styles.count}>
            {done}/{agents.length}
          </span>
          <Chevron size={16} className={styles.chevron} />
        </span>
        <DotStrip agents={agents} settled={run.status !== "running"} />
      </button>
      {open && agents.length > FILTER_FROM && (
        <div className={styles.filters}>
          {FILTERS.map(([f, label]) => (
            <button key={f} className={styles.filter} aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {open && shown.map((a, i) => <AgentRow key={a.agentId ?? `${a.label}:${i}`} run={run} agent={a} onOpen={props.onOpenAgent} />)}
    </div>
  );
}
