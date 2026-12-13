import { ChevronDown, CornerUpLeft, GitFork, Split } from "lucide-react";
import { useState } from "react";

import type { ChatMessage } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { MergeBranchDialog } from "../../sidebar/_components/MergeBranchDialog.tsx";
import { selectThread, useStore } from "../../store.ts";
import { Button } from "../../ui/Button.tsx";
import { IconButton } from "../../ui/IconButton.tsx";
import { useChatExtras } from "../_lib/chatExtras.ts";
import { Markdown } from "./Markdown.tsx";
import { MessageActions } from "./MessageActions.tsx";
import styles from "./BroughtCard.module.scss";

/** Past this a card starts folded to its first line, so what was brought in does not push the conversation away. */
const FOLD_OVER_LINES = 16;
const FOLD_OVER_CHARS = 1400;

/** The first line with words, without a quote's mark, for a folded card. */
function firstLine(text: string): string {
  const line = text.split("\n").find((l) => l.replace(/^>\s?/, "").trim() !== "") ?? "";
  return line.replace(/^>\s?/, "").trim();
}

/**
 * What the operator brought into the conversation from beside it: an
 * answer from a side chat, or a fork's summary merged back. The agent gets
 * it with the next turn, so it reads as a message of the operator's, marked
 * with where it came from. A fork's card links to the fork and, when the
 * fork has a branch of its own, offers to merge that branch as a step apart.
 */
export function BroughtCard(props: { message: ChatMessage; brought: NonNullable<ChatMessage["brought"]> }) {
  const { message, brought } = props;
  const { threadId } = useChatExtras();
  const fork = useStore((s) => (brought.kind === "fork" ? s.threads.find((t) => t.id === brought.threadId) : undefined));
  const here = useStore((s) => s.threads.find((t) => t.id === threadId));
  const canMerge = useStore((s) => s.status?.capabilities?.includes("tmrg2") ?? false);
  const long = message.text.split("\n").length > FOLD_OVER_LINES || message.text.length > FOLD_OVER_CHARS;
  const [open, setOpen] = useState(!long);
  const [merging, setMerging] = useState(false);
  const forkBranch = fork?.worktrees?.[0]?.branch;
  const offersMerge = canMerge && !!here && (here.worktrees?.length ?? 0) > 0 && !!forkBranch;
  const fromFork = brought.kind === "fork";
  return (
    <div className={styles.row} data-message="relay" data-brought={brought.kind}>
      <section className={styles.card}>
        <div className={styles.head}>
          {fromFork ? <Split size={13} className={styles.mark} /> : <CornerUpLeft size={13} className={styles.mark} />}
          <span className={styles.from}>{fromFork ? l10n.side.cardFromFork(brought.title) : l10n.side.cardFromSide}</span>
          {/* A shut card shows how it starts, or nobody opens it. */}
          <span className={styles.summary}>{open ? (fromFork ? "" : brought.title) : firstLine(message.text)}</span>
          <IconButton aria-label={open ? l10n.side.cardCollapse : l10n.side.cardExpand} aria-expanded={open} className={styles.chevron} data-action="brought-toggle" onClick={() => setOpen(!open)}>
            <ChevronDown size={14} />
          </IconButton>
        </div>
        {open && (
          <div className={styles.body}>
            <Markdown text={message.text} />
          </div>
        )}
        {fromFork && (
          <div className={styles.foot}>
            {fork ? (
              <Button variant="quiet" data-action="open-fork" onClick={() => selectThread(fork.id)}>
                {l10n.side.cardOpenFork}
              </Button>
            ) : (
              <span className={styles.gone}>{l10n.side.cardForkGone}</span>
            )}
            {offersMerge && (
              <Button variant="quiet" data-action="merge-fork-branch" onClick={() => setMerging(true)}>
                <GitFork size={13} />
                {l10n.side.cardMergeBranch}
              </Button>
            )}
          </div>
        )}
      </section>
      <MessageActions id={message.id} text={message.text} at={message.at} align="right" />
      {merging && here && <MergeBranchDialog thread={here} search={forkBranch} onClose={() => setMerging(false)} />}
    </div>
  );
}
