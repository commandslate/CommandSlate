// The computer a remote thread runs on, beside its repos on the line under the composer:
// its name and how its connection is, opening what is known of it and the
// ways to bring it back (env1). A local thread has none.
import { ChevronDown, ChevronUp, Laptop, RefreshCw, Settings, Unplug } from "lucide-react";

import { l10n } from "../../l10n.ts";
import { ago } from "../../lib/ago.ts";
import { homeRelative } from "../../lib/displayPath.ts";
import { environmentAddress, environmentStateDot, environmentStateLabel } from "../../lib/environmentState.ts";
import { folderName, leaf, samePath } from "../../lib/paths.ts";
import { showSettings, threadById, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { cx } from "../../ui/cx.ts";
import { Dot } from "../../ui/Dot.tsx";
import { Menu, MenuItem, MenuSeparator } from "../../ui/Menu.tsx";
import { MoveItems, useMoveTargets } from "./MoveItems.tsx";
import styles from "./HostChip.module.scss";

const t = l10n.environments;

/**
 * Over a remote thread's composer while its computer is out of reach: what
 * that leaves the thread without, and the way back. Nothing while it is online.
 */
export function HostAwayNote(props: { threadId: string }) {
  const host = useStore((s) => s.remoteThreadHosts[props.threadId]);
  const env = useStore((s) => (host ? s.environments.find((e) => e.id === host.environmentId) : undefined));
  if (!host) return null;
  const state = env?.state ?? "offline";
  if (state === "ready") return null;
  return (
    <div className={styles.note} role="status" aria-live="polite" data-part="host-away">
      <div className={styles.noteRow}>
        <Unplug size={13} className={styles.noteMark} />
        <span className={styles.noteText}>{t.hostAway(env?.name ?? host.hostName, environmentStateLabel(state))}</span>
        {env && state !== "connecting" && (
          <Button variant="quiet" data-action="host-away-reconnect" onClick={() => void window.commandslate.reconnectEnvironment(env.id)}>
            <RefreshCw size={13} /> {t.reconnect}
          </Button>
        )}
      </div>
    </div>
  );
}

/** What the chip says of a move under way: going to the named computer, or waiting for a turn to end first. */
function useMovingLabel(threadId: string): string | null {
  const move = useStore((s) => s.threadMoves[threadId]);
  const environments = useStore((s) => s.environments);
  if (!move) return null;
  const name = move.to === "local" ? t.thisComputer : (environments.find((e) => e.id === move.to)?.name ?? t.remoteHost);
  return move.waiting ? t.waitingToMove(name) : t.moving(name);
}

/**
 * A thread of this computer's: shown only while it could go to another
 * computer (tmove1), as the way to move it there.
 */
function LocalHostChip(props: { threadId: string }) {
  const thread = useStore((s) => threadById(s.threads, props.threadId));
  const targets = useMoveTargets(thread).length;
  const movingTo = useMovingLabel(props.threadId);
  if (!thread || (targets === 0 && !movingTo && !thread.moving)) return null;
  return (
    <Menu
      up
      trigger={(open, toggle) => (
        <button className={styles.chip} aria-expanded={open} title={t.runsHereHint} data-action="host-chip" data-environment="local" data-state="ready" onClick={toggle}>
          <Laptop size={13} />
          <span className={styles.label}>{movingTo ?? t.thisComputer}</span>
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      )}
    >
      {(close) => (
        <div className={styles.menu} data-panel="host-chip">
          <div className={styles.head}>
            <Laptop size={14} className={styles.icon} />
            <span className={styles.lines}>
              <span className={styles.title}>
                <span className={styles.name}>{t.thisComputer}</span>
              </span>
              <span className={styles.facts}>{t.runsHereHint}.</span>
            </span>
          </div>
          <MoveItems thread={thread} close={close} />
        </div>
      )}
    </Menu>
  );
}

export function HostChip(props: { threadId: string }) {
  const host = useStore((s) => s.remoteThreadHosts[props.threadId]);
  const env = useStore((s) => (host ? s.environments.find((e) => e.id === host.environmentId) : undefined));
  const thread = useStore((s) => threadById(s.threads, props.threadId));
  const movingTo = useMovingLabel(props.threadId);
  if (!host) return <LocalHostChip threadId={props.threadId} />;
  const name = env?.name ?? host.hostName;
  // Where its work is on that computer: a repo's worktree when it has one, else its clone.
  const repos = (thread?.folders ?? []).map((folder) => {
    const tree = thread?.worktrees?.find((w) => samePath(w.folder, folder));
    return { folder, shown: homeRelative(tree?.path ?? folder) };
  });
  // A computer taken off the list reads as offline: nothing here can reach it.
  const state = env?.state ?? "offline";
  const away = state !== "ready";
  const facts = env
    ? [
        environmentAddress(env),
        env.engineVersion ? `v${env.engineVersion}` : "",
        away && env.lastConnectedAt ? t.connectedAgo(ago(new Date(env.lastConnectedAt).toISOString(), Date.now())) : "",
      ].filter(Boolean)
    : [];

  return (
    <Menu
      up
      trigger={(open, toggle) => (
        <button
          className={cx(styles.chip, away && styles.away)}
          aria-expanded={open}
          title={t.runsOnHint(name)}
          data-action="host-chip"
          data-environment={host.environmentId}
          data-state={state}
          onClick={toggle}
        >
          <Laptop size={13} />
          <span className={styles.label}>{movingTo ?? (away ? `${name} · ${environmentStateLabel(state)}` : name)}</span>
          {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      )}
    >
      {(close) => (
        <div className={styles.menu} data-panel="host-chip">
          <div className={styles.head}>
            <Laptop size={14} className={styles.icon} />
            <span className={styles.lines}>
              <span className={styles.title}>
                <span className={styles.name}>{name}</span>
                <span className={styles.badge} data-state={state}>
                  <Dot state={environmentStateDot(state)} />
                  {environmentStateLabel(state)}
                </span>
              </span>
              {facts.length > 0 && <span className={styles.facts}>{facts.join(" · ")}</span>}
              {away && env?.why && <span className={styles.why}>{env.why}</span>}
              <span className={styles.facts}>{t.runsOnHint(name)}.</span>
            </span>
          </div>
          {repos.length > 0 && (
            <div className={styles.place} data-part="host-repos">
              <span className={styles.facts}>{t.reposThere(name)}</span>
              {repos.map((r) => (
                <span key={r.folder} className={styles.repo}>
                  <span className={styles.repoName}>{folderName(thread, r.folder)}</span>
                  <code className={styles.path}>{r.shown}</code>
                </span>
              ))}
            </div>
          )}
          {thread && <MoveItems thread={thread} close={close} />}
          <MenuSeparator />
          {env && away && (
            <MenuItem icon={<RefreshCw size={14} />} data-action="host-reconnect" onClick={() => (close(), void window.commandslate.reconnectEnvironment(env.id))}>
              {t.reconnect}
            </MenuItem>
          )}
          <MenuItem icon={<Settings size={14} />} data-action="host-settings" onClick={() => (close(), showSettings(true, "environments"))}>
            {t.environmentSettings}
          </MenuItem>
        </div>
      )}
    </Menu>
  );
}
