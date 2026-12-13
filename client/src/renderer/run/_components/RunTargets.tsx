import { ChevronDown, ChevronRight, Ellipsis, Play, Square } from "lucide-react";
import { useState } from "react";

import { l10n } from "../../l10n.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem } from "../../ui/Menu.tsx";
import { Note } from "../../ui/Text.tsx";
import { liveRunOf, showRunOutput, startTarget, stopRun, targetKey, type RunCheckout, type RunGroup, type RunTarget } from "../_lib/runTools.ts";
import styles from "./RunTargets.module.scss";

/** A checkout's targets by project, in the order the engine found them. */
function projectsOf(targets: readonly RunTarget[]): { key: string; project: string; stackName: string; actions: RunTarget[] }[] {
  const out: { key: string; project: string; stackName: string; actions: RunTarget[] }[] = [];
  for (const t of targets) {
    const key = `${t.stack}\n${t.dir}\n${t.project}`;
    const at = out.find((p) => p.key === key);
    if (at) at.actions.push(t);
    else out.push({ key, project: t.project, stackName: t.stackName, actions: [t] });
  }
  return out;
}

/**
 * What each checkout of the workspace can run: its repos' main checkouts,
 * then each open thread's worktrees. A project's Run starts its default
 * action, the menu any of them; one already going shows Running and stops.
 * A checkout with nothing to run folds away.
 */
export function RunTargets(props: { checkouts: readonly RunCheckout[] | null; groups: readonly RunGroup[]; busy: readonly string[]; error?: string | null }) {
  if (props.checkouts === null) return <Note>{l10n.runTargetsLoading}</Note>;
  if (props.error) return <Note>{props.error}</Note>;
  if (props.checkouts.every((c) => c.targets.length === 0)) return <Note>{l10n.runTargetsEmpty}</Note>;
  return (
    <div className={styles.checkouts}>
      {props.checkouts.map((checkout) => (
        <Checkout key={checkout.path} checkout={checkout} groups={props.groups} busy={props.busy} />
      ))}
    </div>
  );
}

function Checkout(props: { checkout: RunCheckout; groups: readonly RunGroup[]; busy: readonly string[] }) {
  const { checkout } = props;
  const empty = checkout.targets.length === 0;
  const [open, setOpen] = useState(!empty);
  const where = checkout.threadId ? (checkout.threadTitle || l10n.untitled) : l10n.runMainCheckout;
  return (
    <div data-run-checkout={checkout.path}>
      <button className={styles.head} title={checkout.path} aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <span className={styles.repo}>{checkout.repo}</span>
        <span className={styles.where}>{checkout.branch ? `${where} · ${checkout.branch}` : where}</span>
      </button>
      {open && empty && <div className={styles.nothing}>{l10n.runNothingHere}</div>}
      {open &&
        projectsOf(checkout.targets).map((p) => {
          const first = p.actions.find((a) => a.default) ?? p.actions[0]!;
          const live = liveRunOf(props.groups, first);
          const busy = props.busy.includes(targetKey(checkout, first)) || (live !== undefined && props.busy.includes(live.sessionId));
          return (
            <div key={p.key} className={styles.project} data-run-project={p.project}>
              <span className={styles.name} title={first.dir}>
                {p.project}
              </span>
              <span className={styles.stack}>{p.stackName}</span>
              {live ? (
                <>
                  <button className={styles.running} title={l10n.runShowOutput} onClick={() => showRunOutput(live.sessionId)}>
                    {l10n.runRunning}
                  </button>
                  <IconButton title={l10n.runStop} disabled={busy} data-action="stop-target" onClick={() => void stopRun(live)}>
                    <Square size={12} />
                  </IconButton>
                </>
              ) : (
                <IconButton title={l10n.runRun(first.action)} disabled={busy} data-action="run-target" onClick={() => void startTarget(checkout, first)}>
                  <Play size={13} />
                </IconButton>
              )}
              <Menu
                right
                trigger={(isOpen, toggle) => (
                  <IconButton title={l10n.runMoreActions(p.project)} aria-expanded={isOpen} data-action="target-actions" onClick={toggle}>
                    <Ellipsis size={13} />
                  </IconButton>
                )}
              >
                {(close) =>
                  p.actions.map((a) => (
                    <MenuItem key={a.id} data-action="run-action" disabled={liveRunOf(props.groups, a) !== undefined} hint={a.command} onClick={() => (close(), void startTarget(checkout, a))}>
                      {a.action}
                    </MenuItem>
                  ))
                }
              </Menu>
            </div>
          );
        })}
    </div>
  );
}
