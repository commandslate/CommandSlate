// A thread's moves to another computer (tmove1), as menu items: one per
// computer it can go to (disabled with why when it cannot now), or the move
// under way, or the way out of one left unfinished. Shared by the thread
// menu and the computer chip under the composer (the one move control in
// the thread view).
import { ArrowRightLeft, CircleX } from "lucide-react";
import { useMemo } from "react";

import type { ThreadRecord } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { askMoveThread, cancelMoveWait, cancelThreadMove, type MoveTarget, moveTargetsOf, useStore } from "../../store.ts";
import { MenuItem, MenuSeparator } from "../../ui/Menu.tsx";

const t = l10n.environments;
const ICON = 14;

/** Where [thread] can be moved to, each with why it cannot go there now (moveTargetsOf), kept while nothing it reads changes. */
export function useMoveTargets(thread: ThreadRecord | undefined): MoveTarget[] {
  const status = useStore((s) => s.status);
  const environments = useStore((s) => s.environments);
  const remoteThreadHosts = useStore((s) => s.remoteThreadHosts);
  const threads = useStore((s) => s.threads);
  return useMemo(() => moveTargetsOf({ status, environments, remoteThreadHosts, threads }, thread), [status, environments, remoteThreadHosts, threads, thread]);
}

export function MoveItems(props: { thread: ThreadRecord; close?: () => void }) {
  const { thread } = props;
  const targets = useMoveTargets(thread);
  const move = useStore((s) => s.threadMoves[thread.id]);
  const close = () => props.close?.();
  // A move this window is not running, left marked on the record: undone from here.
  if (thread.moving && !move) {
    return (
      <>
        <MenuSeparator />
        <MenuItem icon={<CircleX size={ICON} />} hint={t.cancelMoveHint} data-action="cancel-move" onClick={() => (close(), void cancelThreadMove(thread.id))}>
          {t.cancelMove}
        </MenuItem>
      </>
    );
  }
  if (move?.waiting) {
    return (
      <>
        <MenuSeparator />
        <MenuItem icon={<CircleX size={ICON} />} hint={t.waitingToMove(move.project ?? targets.find((x) => x.id === move.to)?.name ?? t.remoteHost)} data-action="stop-waiting-to-move" onClick={() => (close(), cancelMoveWait(thread.id))}>
          {t.stopWaitingToMove}
        </MenuItem>
      </>
    );
  }
  if (targets.length === 0) return null;
  return (
    <>
      <MenuSeparator />
      {targets.map((target) => (
        <MenuItem
          key={target.id}
          icon={<ArrowRightLeft size={ICON} />}
          hint={target.disabled ?? t.moveHint}
          hintWarning={!!target.disabled}
          disabled={!!move || !!target.disabled}
          data-action="move-thread"
          onClick={() => (close(), askMoveThread(thread.id, target.id))}
        >
          {target.id === "local" ? t.moveHere : t.moveTo(target.name)}
        </MenuItem>
      ))}
    </>
  );
}
