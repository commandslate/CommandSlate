import { ArrowRightLeft, Bot, Globe, RotateCw, Square, X } from "lucide-react";
import { useEffect, useState } from "react";

import { l10n } from "../../l10n.ts";
import { askMoveThread, threadById, useStore } from "../../store.ts";
import { useMoveTargets } from "../../thread/_components/MoveItems.tsx";
import { Dot } from "../../ui/Dot.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { ContextMenu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { Note } from "../../ui/Text.tsx";
import { dismissRun, openRunUrl, restartRun, showRunOutput, stopRun, type RunGroup, type RunRow } from "../_lib/runTools.ts";
import styles from "./DevServers.module.scss";

/**
 * Every run on the workspace whose terminal is open, the operator's and the
 * agents', grouped as the engine groups them: the workspace's own, then a
 * thread each. A row shows its output; a live one stops or restarts, an
 * ended one restarts or closes, and the URL it printed opens in the Browser.
 */
export function DevServers(props: { groups: readonly RunGroup[]; busy: readonly string[] }) {
  if (props.groups.length === 0) return <Note>{l10n.runDevServersEmpty}</Note>;
  return (
    <div className={styles.groups}>
      {props.groups.map((group) => (
        <div key={group.threadId ?? ""} data-run-group={group.threadId ?? "workspace"}>
          <div className={styles.groupTitle}>{group.threadId ? group.title || l10n.untitled : l10n.runWorkspaceGroup}</div>
          {group.sessions.map((run) => (
            <Row key={run.sessionId} run={run} threadId={group.threadId ?? undefined} busy={props.busy.includes(run.sessionId)} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** Minutes until [at] (epoch ms), at least one, read again each half minute. */
function useMinutesUntil(at: number | undefined): number | undefined {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (at === undefined) return;
    // A new stop time is read against the clock now, not the last tick's.
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [at]);
  return at === undefined ? undefined : Math.max(1, Math.ceil((at - now) / 60_000));
}

function Row(props: { run: RunRow; threadId?: string; busy: boolean }) {
  const { run } = props;
  // The idle stop is not a failure: it says why instead of an exit code (runlife1).
  const idleStopped = run.stoppedBy === "idle";
  const ended = idleStopped ? l10n.runStoppedIdle(run.idleMinutes ?? 1) : run.exitCode === undefined ? l10n.terminalExited : l10n.terminalExitedWith(run.exitCode);
  const stopsIn = useMinutesUntil(run.running ? run.idleStopsAt : undefined);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const m = l10n.runMenu;
  // A run that failed on another computer may be one that computer cannot run (tmove1): its thread can come here.
  const failed = !run.running && !idleStopped && run.exitCode !== undefined && run.exitCode !== 0;
  const thread = useStore((s) => (failed && props.threadId && s.remoteThreadHosts[props.threadId] ? threadById(s.threads, props.threadId) : undefined));
  const comeHere = useMoveTargets(thread).find((x) => x.id === "local" && !x.disabled);
  // Beside the row, not in it: a click in the page's menu would bubble to the row's own.
  const menu = menuAt && (
    <ContextMenu at={menuAt} onClose={() => setMenuAt(null)} data-panel="run-menu">
      <MenuItem data-action="show-run-output" onClick={() => showRunOutput(run.sessionId)}>
        {m.showOutput}
      </MenuItem>
      {run.url && (
        <MenuItem data-action="open-run-url" onClick={() => openRunUrl(run.url!, props.threadId)}>
          {m.openUrl}
        </MenuItem>
      )}
      <MenuSeparator />
      {run.url && (
        <MenuItem data-action="copy-run-url" onClick={() => void navigator.clipboard.writeText(run.url!)}>
          {m.copyUrl}
        </MenuItem>
      )}
      <MenuItem data-action="copy-run-command" disabled={!run.command} onClick={() => void navigator.clipboard.writeText(run.command)}>
        {m.copyCommand}
      </MenuItem>
      <MenuSeparator />
      <MenuItem data-action="restart-run" disabled={props.busy} onClick={() => void restartRun(run)}>
        {m.restart}
      </MenuItem>
      {run.running ? (
        <MenuItem data-action="stop-run" disabled={props.busy} onClick={() => void stopRun(run)}>
          {m.stop}
        </MenuItem>
      ) : (
        <MenuItem data-action="dismiss-run" disabled={props.busy} onClick={() => void dismissRun(run)}>
          {m.dismiss}
        </MenuItem>
      )}
      {thread && comeHere && (
        <>
          <MenuSeparator />
          <MenuItem icon={<ArrowRightLeft size={14} />} hint={l10n.environments.moveHint} data-action="move-thread-here" onClick={() => askMoveThread(thread.id, "local")}>
            {l10n.environments.runFailedMoveHere}
          </MenuItem>
        </>
      )}
    </ContextMenu>
  );
  return (
    <>
      <div
        className={styles.row}
        data-run={run.sessionId}
        data-running={run.running}
        title={run.command}
        onClick={() => showRunOutput(run.sessionId)}
        onContextMenu={(e) => (e.preventDefault(), setMenuAt({ x: e.clientX, y: e.clientY }))}
      >
        <Dot state={run.running ? "working" : run.exitCode === 0 || idleStopped ? "done" : "error"} />
        <span className={styles.main}>
          <span className={styles.title}>{run.title}</span>
          {run.url ? (
            <button className={styles.url} title={l10n.runOpenUrl(run.url)} data-action="open-run-url" onClick={(e) => (e.stopPropagation(), openRunUrl(run.url!, props.threadId))}>
              <Globe size={11} />
              {run.url.replace(/^https?:\/\//, "")}
            </button>
          ) : (
            !run.running && <span className={styles.ended}>{ended}</span>
          )}
          {stopsIn !== undefined && (
            <span className={styles.ended} title={l10n.runStopsInTitle} data-run-stops-in={stopsIn}>
              {l10n.runStopsIn(stopsIn)}
            </span>
          )}
        </span>
        {run.byAgent && (
          <span className={styles.agent} title={l10n.runStartedByAgent}>
            <Bot size={12} />
          </span>
        )}
        <span className={styles.actions} onClick={(e) => e.stopPropagation()}>
          <IconButton title={l10n.runRestart} disabled={props.busy} data-action="restart-run" onClick={() => void restartRun(run)}>
            <RotateCw size={13} />
          </IconButton>
          {run.running ? (
            <IconButton title={l10n.runStop} disabled={props.busy} data-action="stop-run" onClick={() => void stopRun(run)}>
              <Square size={12} />
            </IconButton>
          ) : (
            <IconButton title={l10n.runDismiss} disabled={props.busy} data-action="dismiss-run" onClick={() => void dismissRun(run)}>
              <X size={13} />
            </IconButton>
          )}
        </span>
      </div>
      {menu}
    </>
  );
}
