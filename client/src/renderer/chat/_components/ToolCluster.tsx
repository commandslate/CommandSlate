import { ChevronRight, Layers, LayoutGrid, SquareTerminal } from "lucide-react";
import { useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { stepCategory, stepKind, took, type StepCategory } from "../_lib/steps.ts";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { formatTook } from "../_lib/took.ts";
import styles from "./ToolCluster.module.scss";
import { SetupStep } from "./SetupCard.tsx";
import { SubAgentLogo } from "./SubAgentCard.tsx";
import { ToolStep } from "./ToolStep.tsx";

/** "Read 3 files · ran 2 commands": counts by what the steps did, not by tool. */
function clusterLabel(steps: ChatMessage[]): string {
  const counts = new Map<StepCategory, number>();
  let edits = 0;
  for (const step of steps) {
    if (stepKind(step) === "edit") {
      edits++;
      continue;
    }
    const category = stepCategory(step);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const at = (c: StepCategory) => counts.get(c) ?? 0;
  // Reading and searching first: most of a run, and safe to ignore.
  const parts = [
    edits > 0 && l10n.clusterEdits(edits),
    at("read") > 0 && l10n.clusterRead(at("read")),
    at("search") > 0 && l10n.clusterSearched(at("search")),
    at("command") > 0 && l10n.clusterRan(at("command")),
    at("board") > 0 && l10n.clusterThreadActions(at("board")),
    at("investigation") > 0 && l10n.clusterInvestigations(at("investigation")),
    at("other") > 0 && l10n.clusterToolCalls(at("other")),
  ].filter((p): p is string => Boolean(p));
  if (parts.length === 0) return l10n.clusterSteps(steps.length);
  const label = parts.join(" · ");
  return label[0]!.toUpperCase() + label.slice(1);
}

function ClusterIcon(props: { steps: ChatMessage[] }) {
  const kinds = new Set(props.steps.map(stepKind));
  const only = kinds.size === 1 ? [...kinds][0] : undefined;
  if (only === "subAgent") return <SubAgentLogo step={props.steps[0]} size={15} />;
  const Icon = only === "shell" ? SquareTerminal : only === "board" ? LayoutGrid : Layers;
  return <Icon size={15} className={styles.icon} />;
}

/** Failed steps, else the run's whole time once every step has one; nothing while it runs. */
function status(steps: ChatMessage[], live: boolean): { text: string; failed: boolean } | null {
  if (live) return null;
  // A step that failed only for want of setup is not the agent's failure.
  const failed = steps.filter((s) => s.resultIsError && s.card?.kind !== "setup").length;
  if (failed > 0) return { text: l10n.failedSteps(failed), failed: true };
  let total = 0;
  for (const s of steps) {
    const t = took(s);
    if (t === undefined) return null;
    total += t;
  }
  return { text: formatTook(total), failed: false };
}

/** One step of a cluster: a setup card's step as its setup line, any other as its tool step. */
function Step(props: { step: ChatMessage }) {
  return props.step.card?.kind === "setup" ? <SetupStep step={props.step} /> : <ToolStep message={props.step} />;
}

/**
 * A run of routine steps as one line saying what they came to, shut until
 * clicked, running or not, so it does not open and close as it streams; a
 * click opens them all, each with its own result a click further.
 */
export function ToolCluster(props: { steps: ChatMessage[]; live: boolean }) {
  const { steps, live } = props;
  // Opened by hand or not, else open while a step offers Install.
  const [pinned, setPinned] = useState<boolean>();
  const { working } = useChatExtras();
  const surfaces = !working && steps.some((s) => s.card?.kind === "setup" && s.card.setup?.canInstall);
  const open = pinned ?? surfaces;
  const setOpen = setPinned;
  const label = clusterLabel(steps);
  const end = status(steps, live);
  return (
    <div className={styles.cluster} data-item="cluster" data-live={live || undefined}>
      <button
        className={styles.header}
        aria-expanded={open}
        aria-label={open ? l10n.clusterCollapse(label) : l10n.clusterExpand(label)}
        data-action="cluster"
        onClick={() => setOpen(!open)}
      >
        <ClusterIcon steps={steps} />
        <span className={styles.label}>{label}</span>
        {end && <span className={end.failed ? styles.failed : styles.took}>{end.text}</span>}
        <ChevronRight size={14} className={styles.chevron} />
      </button>
      {open && (
        <div className={styles.steps}>
          {steps.map((step) => (
            <Step key={step.id} step={step} />
          ))}
        </div>
      )}
    </div>
  );
}
