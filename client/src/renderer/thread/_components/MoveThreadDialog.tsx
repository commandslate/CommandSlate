// The question before a thread moves to another computer (tmove1): what goes
// (the thread, its sub-threads, each branch and whether its uncommitted work
// goes as a WIP commit), what stays behind, and what to do with a turn under
// way. Nothing moves until the operator says so, and the push still asks on
// its own card.
import { useEffect, useState } from "react";

import type { ThreadMovePlanReply } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { closeMoveAsk, moveThreadToComputer, planThreadMove, Refused, threadById, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Dialog, DialogActions, DialogBody } from "../../ui/Dialog.tsx";
import { Refusal } from "../../ui/Text.tsx";
import { useMoveTargets } from "./MoveItems.tsx";
import styles from "./MoveThreadDialog.module.scss";

const t = l10n.environments;

/** What the dialog knows of the move: still asking, the plan, or why it cannot go (a turn under way can wait or be stopped). */
export type MovePlanState = { loading: true } | { plan: Pick<ThreadMovePlanReply, "threads" | "repos" | "inPlace" | "leftBehind"> } | { refused: string; busy?: boolean };

export function MoveThreadDialog(props: { title: string; host: string; state: MovePlanState; onMove: (when?: "stop" | "wait") => void; onClose: () => void }) {
  const { state } = props;
  const plan = "plan" in state ? state.plan : null;
  const busy = "busy" in state && state.busy;
  const subs = plan ? plan.threads.length - 1 : 0;
  return (
    <Dialog title={t.moveTitle(props.title, props.host)} onClose={props.onClose}>
      <DialogBody>{t.moveLead(props.host)}</DialogBody>
      <div className={styles.plan} data-panel="move-plan">
        {"loading" in state && <p className={styles.quiet}>{t.movePlanning}</p>}
        {plan && (
          <>
            <p className={styles.head}>
              {t.moveThreads}
              {subs > 0 && <span className={styles.quiet}> · {t.moveSubThreadsToo(subs)}</span>}
            </p>
            <ul className={styles.list}>
              {plan.threads.map((m) => (
                <li key={m.id} data-move-thread={m.id} className={m.parentId ? styles.sub : undefined}>
                  {m.title || l10n.untitled}
                </li>
              ))}
            </ul>
            {(plan.repos.length > 0 || plan.inPlace.length > 0) && (
              <>
                <p className={styles.head}>{t.moveRepos}</p>
                <ul className={styles.list}>
                  {plan.repos.map((r) => (
                    <li key={`${r.threadId}:${r.path}`} data-move-repo={r.name}>
                      <span>{r.name}</span> <code className={styles.branch}>{r.branch}</code>
                      {r.uncommitted && <span className={styles.wip} data-part="wip"> · {t.moveWip}</span>}
                    </li>
                  ))}
                  {plan.inPlace.map((r) => (
                    <li key={`${r.threadId}:${r.folder}`} className={styles.quiet}>
                      {t.moveInPlace(r.name)}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <p className={styles.head}>{t.moveStays}</p>
            <ul className={styles.list}>
              {plan.leftBehind.map((line) => (
                <li key={line} className={styles.quiet}>
                  {line}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {"refused" in state && <Refusal>{busy ? t.moveBusy : state.refused}</Refusal>}
      <DialogActions>
        <Button onClick={props.onClose}>{l10n.cancel}</Button>
        {busy ? (
          <>
            <Button data-action="move-when-done" onClick={() => props.onMove("wait")}>
              {t.moveWhenDone}
            </Button>
            <Button variant="primary" data-action="move-stop-first" onClick={() => props.onMove("stop")}>
              {t.moveStopAndMove}
            </Button>
          </>
        ) : (
          <Button variant="primary" data-action="move-confirm" disabled={!plan} onClick={() => props.onMove()}>
            {t.moveConfirm}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

/** The move the operator asked about from a menu, the header or the computer chip, read from its computer and asked. */
export function MoveThreadQuestion() {
  const ask = useStore((s) => s.moveAsk);
  const thread = useStore((s) => (ask ? threadById(s.threads, ask.threadId) : undefined));
  const target = useMoveTargets(thread).find((x) => x.id === ask?.to);
  const [state, setState] = useState<MovePlanState>({ loading: true });
  useEffect(() => {
    if (!ask) return;
    let live = true;
    setState({ loading: true });
    planThreadMove(ask.threadId).then(
      (plan) => live && setState({ plan }),
      (e: Error) => live && setState({ refused: e.message, busy: e instanceof Refused && e.code === "chatUnavailable" }),
    );
    return () => {
      live = false;
    };
  }, [ask]);
  if (!ask || !thread) return null;
  const shown: MovePlanState = target?.disabled ? { refused: target.disabled } : state;
  return (
    <MoveThreadDialog
      title={thread.title || l10n.untitled}
      host={target?.name ?? t.remoteHost}
      state={shown}
      onClose={closeMoveAsk}
      onMove={(when) => {
        closeMoveAsk();
        void moveThreadToComputer(ask.threadId, ask.to, when);
      }}
    />
  );
}
