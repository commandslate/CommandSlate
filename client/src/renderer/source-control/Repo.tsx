import { Minus, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type { Checkout } from "../../engine/wire.ts";
import { leaf } from "../lib/paths.ts";
import { l10n } from "../l10n.ts";
import { commitViewed, gitWrite, ship, useStore, viewChecksAction, type ShipAction } from "../store.ts";
import { Confirm } from "../ui/Confirm.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Note, Refusal } from "../ui/Text.tsx";
import { BranchBar } from "./_components/BranchBar.tsx";
import { NewBranchDialog, SwitchBranchDialog } from "./_components/BranchDialog.tsx";
import { ChangeRow } from "./_components/ChangeRow.tsx";
import { CommitDetailDialog } from "./_components/CommitDetail.tsx";
import { Conflicts } from "./_components/Conflicts.tsx";
import { Graph } from "./_components/Graph.tsx";
import { GraphDock } from "./_components/GraphDock.tsx";
import { Section } from "./_components/Section.tsx";
import { ShipButton } from "./_components/ShipButton.tsx";
import { hasCommitDetail } from "./gitDetail.ts";
import type { GraphCommit } from "./gitGraph.ts";
import type { Change } from "./gitStatus.ts";
import styles from "./Repo.module.scss";
import { useRepo } from "./useRepo.ts";
import { useShipSteps } from "./useShipSteps.tsx";

/** A dialog the panel has open over itself. */
type Asking = { kind: "switch" | "newBranch" } | { kind: "discard"; change: Change } | { kind: "commit"; commit: GraphCommit };

/**
 * The picked checkout: its branch, the ship button (agents write the
 * commits, so there is no commit box), what
 * is staged and what is not, and the graph, docked at the panel's foot in [dock].
 */
export function Repo(props: { checkout: Checkout; dock: HTMLElement | null; onWorktrees: () => void }) {
  const { checkout } = props;
  const [open, setOpen] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const repo = useRepo(checkout);
  const { dir, status, plan, run } = repo;
  const done = () => setAsking(null);
  const detail = useStore(hasCommitDetail);
  // Only a thread's agent takes a stopped merge over.
  const workspaceDir = useStore((s) => (s.view === "thread" ? s.workspaceDir : null));
  const threadId = useStore((s) => (s.view === "thread" ? s.threadId : null));
  // A landing card's Open in Source Control: the commit's detail, once this repo's graph holds it.
  const focus = useStore((s) => s.gitFocus);
  useEffect(() => {
    const row = focus && detail ? repo.graph.find((r) => r.commit.hash === focus.sha || r.commit.hash.startsWith(focus.sha)) : undefined;
    if (!row) return;
    setAsking({ kind: "commit", commit: row.commit });
    commitViewed();
  }, [focus, detail, repo.graph]);

  const write = (op: Parameters<typeof gitWrite>[1], more?: Parameters<typeof gitWrite>[2]) => run(() => gitWrite(dir, op, more));
  const step = (action: ShipAction) => run(() => ship(dir, action, {}, true, action === "push" ? viewChecksAction(checkout.folder) : undefined));

  const steps = useShipSteps(repo);

  const key = (change: Change) => (change.staged ? "s:" : "c:") + change.path;
  const rows = (changes: Change[]) =>
    changes.map((change) => (
      <ChangeRow
        key={key(change)}
        dir={dir}
        repo={leaf(checkout.folder)}
        change={change}
        open={open === key(change)}
        onToggle={() => setOpen(open === key(change) ? null : key(change))}
        onStage={() => void write("stage", { paths: [change.path] })}
        onUnstage={() => void write("unstage", { paths: [change.path] })}
        onDiscard={() => setAsking({ kind: "discard", change })}
      />
    ));

  return (
    <>
      <BranchBar
        checkout={checkout}
        busy={repo.busy}
        onPull={() => void step("pull")}
        onPush={() => void step("push")}
        onFetch={() => void write("fetch")}
        onRefresh={() => void repo.refresh()}
        onSwitch={() => setAsking({ kind: "switch" })}
        onNewBranch={() => setAsking({ kind: "newBranch" })}
        onWorktrees={props.onWorktrees}
      />
      <div className={styles.commit}>
        {plan && <ShipButton plan={plan} busy={repo.busy} onAct={steps.act} />}
        {repo.note && <Refusal>{repo.note}</Refusal>}
      </div>

      {repo.merge && (
        <Conflicts
          dir={dir}
          state={repo.merge}
          busy={repo.busy}
          onWrite={(op, paths) => write(op, paths ? { paths } : undefined)}
          agent={workspaceDir && threadId ? { workspaceDir, threadId } : undefined}
        />
      )}

      {status.staged.length > 0 && (
        <Section
          label={l10n.scStaged}
          count={status.staged.length}
          actions={
            <IconButton title={l10n.scUnstageAll} data-action="unstage-all" onClick={() => void write("unstageAll")}>
              <Minus size={14} />
            </IconButton>
          }
        >
          {rows(status.staged)}
        </Section>
      )}
      <Section
        label={l10n.changes}
        count={status.changes.length}
        actions={
          status.changes.length > 0 && (
            <IconButton title={l10n.scStageAll} data-action="stage-all" onClick={() => void write("stageAll")}>
              <Plus size={14} />
            </IconButton>
          )
        }
      >
        {status.changes.length === 0 && <Note>{l10n.noChanges}</Note>}
        {rows(status.changes)}
      </Section>
      {props.dock &&
        createPortal(
          <GraphDock count={l10n.scGraphCount(repo.graph.length, repo.more)} busy={repo.busy} onRefresh={() => void repo.refresh()}>
            <Graph
              rows={repo.graph}
              more={repo.more}
              onMore={repo.loadMore}
              selected={asking?.kind === "commit" ? asking.commit.hash : undefined}
              onOpen={detail ? (row) => setAsking({ kind: "commit", commit: row.commit }) : undefined}
            />
          </GraphDock>,
          props.dock,
        )}
      {asking?.kind === "commit" && (
        <CommitDetailDialog dir={dir} hash={asking.commit.hash} refs={asking.commit.refs} onDone={() => void repo.refresh()} onClose={done} />
      )}

      {asking?.kind === "switch" && <SwitchBranchDialog dir={dir} current={checkout.branch ?? null} onDone={() => void repo.refresh()} onClose={done} />}
      {asking?.kind === "newBranch" && <NewBranchDialog dir={dir} current={checkout.branch ?? null} onDone={() => void repo.refresh()} onClose={done} />}
      {steps.dialogs}
      {asking?.kind === "discard" && (
        <Confirm
          danger
          title={(asking.change.untracked ? l10n.scDeleteTitle : l10n.scDiscardTitle)(leaf(asking.change.path))}
          body={asking.change.untracked ? l10n.scDeleteBody : l10n.scDiscardBody}
          action={asking.change.untracked ? l10n.scDeleteAction : l10n.scDiscardAction}
          onConfirm={() => gitWrite(dir, asking.change.untracked ? "deleteUntracked" : "discard", { paths: [asking.change.path] }).finally(() => void repo.refresh())}
          onClose={done}
        />
      )}
    </>
  );
}
