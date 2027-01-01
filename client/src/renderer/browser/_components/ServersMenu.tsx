import { Play, Plus, Server, Square } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { liveRunOf, loadRunTargets, openRunUrl, runsOf, showRunOutput, startTarget, stopRun, targetKey, useRunTools } from "../../run/_lib/runTools.ts";
import { IconButton } from "../../ui/IconButton.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import styles from "./ServersMenu.module.scss";

/** The scripts that serve something: a build or a test is not a server. */
const SERVES = /^(dev|start|serve|server|preview|storybook|watch|run)\b/i;

/**
 * The thread's dev servers from the address bar (the workspace's own, with no
 * thread): each one going, with its stop; a click opens the address it
 * printed in this page, or its output while it has printed none. Under them,
 * the servers the engine found in the thread's checkouts (the workspace's,
 * with no thread) that it has not got going, started by a click, which opens
 * the page once it prints its address. Add server is the caller's, for what
 * the engine did not find: a thread asks its agent to work it out and start it.
 */
export function ServersMenu(props: { threadId?: string; onOpen: (url: string) => void; onAdd: () => void }) {
  const groups = useRunTools((s) => s.groups);
  const busy = useRunTools((s) => s.busy);
  const runs = runsOf(groups, props.threadId);
  const live = runs.filter((run) => run.running);
  const w = l10n.browserServers;
  // What can be started here: a thread's own worktrees, else the main checkouts.
  const checkouts = useRunTools((s) => s.checkouts) ?? [];
  const mine = checkouts.filter((c) => c.threadId === props.threadId);
  const found = (mine.length > 0 ? mine : checkouts.filter((c) => !c.threadId))
    .flatMap((checkout) => checkout.targets.filter((target) => SERVES.test(target.action) && !liveRunOf([{ sessions: runs }], target)).map((target) => ({ checkout, target })))
    .slice(0, 6);
  return (
    <Menu
      right
      trigger={(open, toggle) => (
        // The targets are read as the menu opens: a script added since the last look is there.
        <IconButton title={w.title} aria-label={w.title} aria-expanded={open} data-action="browser-servers" onClick={() => (open || void loadRunTargets(), toggle())}>
          <Server size={14} />
        </IconButton>
      )}
    >
      {(close) => (
        <>
          <div className={styles.heading}>{w.title}</div>
          {live.length === 0 && <div className={styles.none}>{w.none}</div>}
          {live.map((run) => (
            <div key={run.sessionId} className={styles.row} data-server={run.sessionId}>
              <button
                className={styles.name}
                title={run.url ? l10n.runOpenUrl(run.url) : run.command}
                data-action="open-server"
                onClick={() => (run.url ? props.onOpen(run.url) : showRunOutput(run.sessionId), close())}
              >
                <span className={styles.title}>{run.title}</span>
                {run.url && <span className={styles.url}>{run.url.replace(/^https?:\/\//, "")}</span>}
              </button>
              <IconButton title={l10n.runStop} aria-label={l10n.runStop} disabled={busy.includes(run.sessionId)} data-action="stop-server" onClick={() => void stopRun(run)}>
                <Square size={11} />
              </IconButton>
            </div>
          ))}
          {live.length > 0 && (
            <MenuItem danger data-action="stop-all-servers" onClick={() => (live.forEach((run) => void stopRun(run)), close())}>
              {w.stopAll}
            </MenuItem>
          )}
          {found.length > 0 && (
            <>
              <MenuSeparator />
              <div className={styles.heading}>{w.found}</div>
              {found.map(({ checkout, target }) => (
                <MenuItem
                  key={targetKey(checkout, target)}
                  icon={<Play size={13} />}
                  hint={target.command}
                  disabled={busy.includes(targetKey(checkout, target))}
                  data-action="start-server"
                  // By its thread, so the page still opens there if the operator has gone to another meanwhile.
                  onClick={() => (void startTarget(checkout, target, (url) => (props.threadId ? openRunUrl(url, props.threadId) : props.onOpen(url)), props.threadId), close())}
                >
                  {target.id}
                </MenuItem>
              ))}
            </>
          )}
          <MenuSeparator />
          <MenuItem icon={<Plus size={14} />} data-action="add-server" onClick={() => (props.onAdd(), close())}>
            {w.add}
          </MenuItem>
        </>
      )}
    </Menu>
  );
}
