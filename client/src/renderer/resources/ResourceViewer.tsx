// The Resource viewer: the totals, then each part of the app with its cost
// and its share of the memory, opening to the processes inside it.
import { ChevronDown, ChevronRight, CornerDownRight, Cpu, X } from "lucide-react";
import { useState } from "react";

import { l10n } from "../l10n.ts";
import { useStore } from "../store.ts";
import { IconButton } from "../ui/IconButton.tsx";
import { formatBytes, formatCpu, groupCpu, groupMemory, POLL_SECONDS, type Group, type Snapshot } from "./resources.ts";
import styles from "./ResourceViewer.module.scss";

/** What to call a group: a session's own label, else words for its executable. */
function titleOf(group: Group): string {
  if (group.kind === "app") return l10n.appName;
  if (group.kind === "engine") return l10n.resourcesEngine;
  if (group.kind === "owned") return group.title;
  const exe = group.title.toLowerCase().replace(/\.exe$/, "");
  return (l10n.resourcesHelperNames as Record<string, string>)[exe] ?? group.title;
}

function Numbers(props: { cpu: number; memory: number }) {
  return (
    <>
      <span className={styles.cpu}>{formatCpu(props.cpu)}</span>
      <span className={styles.memory}>{formatBytes(props.memory)}</span>
    </>
  );
}

function GroupRows(props: { group: Group; total: number }) {
  const { group } = props;
  const [open, setOpen] = useState(false);
  const thread = useStore((s) => s.threads.find((t) => t.id === group.threadId)?.title);
  const memory = groupMemory(group);
  const subtitle = [
    group.ownerKind && l10n.resourcesOwnerKinds[group.ownerKind],
    group.kind === "app" && l10n.resourcesApp,
    thread,
    l10n.resourcesProcesses(group.processes.length),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <button className={styles.group} aria-expanded={open} data-group={group.id} onClick={() => setOpen(!open)}>
        <span className={styles.leading}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
        <span className={styles.words}>
          <span className={styles.title}>{titleOf(group)}</span>
          <span className={styles.subtitle}>{subtitle}</span>
          <span className={styles.share}>
            <span style={{ width: `${props.total === 0 ? 0 : Math.min(100, (memory * 100) / props.total)}%` }} />
          </span>
        </span>
        <Numbers cpu={groupCpu(group)} memory={memory} />
      </button>
      {open &&
        group.processes.map((p) => (
          <div key={p.pid} className={styles.process} style={{ paddingLeft: `calc(var(--cs-space-md) + 18px + var(--cs-space-sm) + ${p.depth} * var(--cs-space-lg))` }}>
            {p.depth > 0 && <CornerDownRight size={11} />}
            <span className={styles.processName}>
              {p.name}
              <span className={styles.pid}>{p.pid}</span>
            </span>
            <Numbers cpu={p.cpuPercent} memory={p.memoryBytes} />
          </div>
        ))}
    </>
  );
}

export function ResourceViewer(props: { snap: Snapshot | null; close: () => void }) {
  const { snap } = props;
  const byMemory = (a: Group, b: Group) => groupMemory(b) - groupMemory(a);
  const of = (...kinds: Group["kind"][]) => (snap?.groups ?? []).filter((g) => kinds.includes(g.kind) && g.processes.length > 0);
  const owned = of("owned").sort(byMemory);
  const helpers = of("helper", "engine").sort(byMemory);
  return (
    <div className={styles.viewer}>
      <div className={styles.head}>
        <Cpu size={14} className={styles.mark} />
        <span className={styles.heading}>{l10n.resourcesViewer}</span>
        <IconButton title={l10n.resourcesClose} onClick={props.close}>
          <X size={14} />
        </IconButton>
      </div>
      {!snap ? (
        <div className={styles.measuring}>{l10n.resourcesMeasuring}</div>
      ) : (
        <>
          <div className={styles.totals}>
            <div className={styles.lead}>{l10n.resourcesEverything}</div>
            <div className={styles.stats}>
              {[
                [l10n.resourcesCpu, formatCpu(snap.cpuPercent)],
                [l10n.resourcesMemory, formatBytes(snap.memoryBytes)],
                [l10n.resourcesProcessesHeading, String(snap.processCount)],
              ].map(([label, value]) => (
                <div key={label} className={styles.stat}>
                  <span className={styles.eyebrow}>{label}</span>
                  <span className={styles.value}>{value}</span>
                </div>
              ))}
            </div>
          </div>
          <div className={styles.columns}>
            <span className={styles.eyebrow}>{l10n.resourcesProcess}</span>
            <span className={`${styles.eyebrow} ${styles.cpu}`}>{l10n.resourcesCpu}</span>
            <span className={`${styles.eyebrow} ${styles.memory}`}>{l10n.resourcesMemory}</span>
          </div>
          <div className={styles.list}>
            {of("app").map((g) => (
              <GroupRows key={g.id} group={g} total={snap.memoryBytes} />
            ))}
            {owned.length > 0 && <div className={`${styles.eyebrow} ${styles.section}`}>{l10n.resourcesPanesAndAgents}</div>}
            {owned.map((g) => (
              <GroupRows key={g.id} group={g} total={snap.memoryBytes} />
            ))}
            {helpers.length > 0 && <div className={`${styles.eyebrow} ${styles.section}`}>{l10n.resourcesHelpers}</div>}
            {helpers.map((g) => (
              <GroupRows key={g.id} group={g} total={snap.memoryBytes} />
            ))}
          </div>
          <div className={styles.foot}>{l10n.resourcesFooter(snap.cores, POLL_SECONDS)}</div>
        </>
      )}
    </div>
  );
}
