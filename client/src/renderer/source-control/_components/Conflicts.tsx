import { Bot } from "lucide-react";
import { useState } from "react";

import type { ConflictPath } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import type { GitOp } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { Confirm } from "../../ui/Confirm.tsx";
import { CopyButton } from "../../ui/CopyButton.tsx";
import { Note, Refusal } from "../../ui/Text.tsx";
import { conflictsToAgent, type MergeState } from "../gitDetail.ts";
import styles from "./Conflicts.module.scss";
import { Section } from "./Section.tsx";

/** One unmerged path and how it conflicts. */
function ConflictRow(props: { file: ConflictPath }) {
  const { file } = props;
  const cut = file.path.lastIndexOf("/") + 1;
  return (
    <div className={styles.file} data-conflict={file.path} data-kind={file.kind}>
      <div className={styles.line}>
        <span className={styles.path}>
          <b>{file.path.slice(cut)}</b>
          <span className={styles.dir}>{file.path.slice(0, cut).replace(/\/$/, "")}</span>
        </span>
        <span className={styles.kind}>{l10n.conflict.kind[file.kind]}</span>
      </div>
    </div>
  );
}

/**
 * A merge, rebase, cherry-pick or revert stopped on conflicts: what is coming
 * into what and each conflicted file. The thread's agent resolves them (the
 * primary action); Continue finishes once none is left, Abort drops it.
 */
export function Conflicts(props: {
  dir: string;
  state: MergeState;
  busy: boolean;
  /** Runs a git write and rereads; false when git refused it. */
  onWrite: (op: GitOp, paths?: string[]) => Promise<boolean>;
  /** The thread whose agent can take it over; absent off a thread. */
  agent?: { workspaceDir: string; threadId: string };
}) {
  const { state } = props;
  const [aborting, setAborting] = useState(false);
  const [said, setSaid] = useState<{ text: string; copy?: string; refused?: boolean } | null>(null);
  const [handing, setHanding] = useState(false);

  const op = l10n.conflict.operation[state.operation ?? "merge"] ?? l10n.conflict.operation.merge;
  const theirs = state.theirs ?? "";
  const ours = state.ours ?? "";
  const what = state.operation === "rebase" ? l10n.conflict.onto(theirs, ours) : l10n.conflict.into(op, theirs, ours);
  const left = state.files.length;

  const handOff = async () => {
    if (!props.agent) return;
    setHanding(true);
    setSaid(null);
    try {
      const got = await conflictsToAgent(props.agent.workspaceDir, props.agent.threadId, props.dir);
      if (got.handedOff) setSaid({ text: l10n.conflict.handedOff });
      else if (got.busy) setSaid({ text: l10n.conflict.busy });
      else setSaid({ text: l10n.conflict.copyThis, copy: got.text });
    } catch (e) {
      setSaid({ text: (e as Error).message, refused: true });
    } finally {
      setHanding(false);
    }
  };

  return (
    <Section label={l10n.conflict.label} count={left}>
      <div className={styles.body} data-merge-state={state.operation ?? "merge"}>
        <div className={styles.what}>
          <span className={styles.op}>{what}</span>
          {state.step !== undefined && state.steps !== undefined && <span className={styles.step}>{l10n.conflict.step(state.step, state.steps)}</span>}
        </div>
        {state.files.map((file) => (
          <ConflictRow key={file.path} file={file} />
        ))}
        {left === 0 ? <Note>{l10n.conflict.allResolved}</Note> : !props.agent && <Note>{l10n.conflict.noAgent}</Note>}
        <div className={styles.actions}>
          {left === 0 ? (
            <Button variant="primary" disabled={props.busy} data-action="continue-merge" onClick={() => void props.onWrite("continueMerge")}>
              {l10n.conflict.continue}
            </Button>
          ) : (
            props.agent && (
              <Button variant="primary" title={l10n.conflict.toAgentHint} disabled={handing} data-action="conflicts-to-agent" onClick={() => void handOff()}>
                <Bot size={13} />
                {l10n.conflict.toAgent}
              </Button>
            )
          )}
          <Button variant="quiet" disabled={props.busy} data-action="abort-merge" onClick={() => setAborting(true)}>
            {l10n.conflict.abort}
          </Button>
        </div>
        {said &&
          (said.refused ? (
            <Refusal>{said.text}</Refusal>
          ) : (
            <div className={styles.said}>
              <Note>{said.text}</Note>
              {said.copy && (
                <div className={styles.copy}>
                  <pre className={styles.instruction}>{said.copy}</pre>
                  <CopyButton text={said.copy} />
                </div>
              )}
            </div>
          ))}
      </div>
      {aborting && (
        <Confirm
          danger
          title={l10n.conflict.abortTitle(op)}
          body={l10n.conflict.abortBody}
          action={l10n.conflict.abortAction}
          // A refusal shows under the ship button, as every write's does.
          onConfirm={() => props.onWrite("abortMerge")}
          onClose={() => setAborting(false)}
        />
      )}
    </Section>
  );
}
