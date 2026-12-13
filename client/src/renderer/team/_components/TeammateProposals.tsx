import { useState } from "react";

import type { TeammateChatReply } from "../../../engine/wire.ts";
import { ThreadProposalCard } from "../../chat/_components/ThreadProposalCard.tsx";
import { dismissTeammateProposal, proposedThreadFolder, startTeammateThread, useStore } from "../../store.ts";
import { EditThreadDialog } from "./EditThreadDialog.tsx";

const NO_FOLDERS: string[] = [];

/**
 * The card a teammate's thread proposal gets above its composer (tprop1):
 * the thread its latest proposing reply holds, or the one the running reply
 * is writing while none waits. A ticket a teammate proposes is the Issues
 * plugin's card, drawn with the other plugin cards.
 */
export function TeammateProposals(props: { teammateId: string; chat: TeammateChatReply }) {
  const { teammateId, chat } = props;
  const p = chat.proposal;
  const work = useStore((s) => (p ? s.proposalWork[p.id] : undefined));
  const folders = useStore((s) => s.workspaces.find((w) => w.workspaceDir === s.workspaceDir)?.folders ?? NO_FOLDERS);
  const [editing, setEditing] = useState(false);

  return (
    <>
      {chat.drafting && !p && <ThreadProposalCard proposal={null} draftTitle={chat.drafting.title} starting={false} onStart={() => {}} onEdit={() => {}} onDismiss={() => {}} />}
      {p && (
        <ThreadProposalCard
          proposal={{ title: p.title, repo: p.repo, branch: p.branch, brief: p.brief ?? "" }}
          starting={work?.busy === "starting" || p.status === "working"}
          error={work?.error}
          onStart={() => void startTeammateThread(teammateId, p)}
          onEdit={() => setEditing(true)}
          onDismiss={() => void dismissTeammateProposal(teammateId, p.id)}
        />
      )}
      {editing && p && (
        <EditThreadDialog
          proposal={{ title: p.title, brief: p.brief ?? "", branch: p.branch }}
          folders={folders}
          folder={proposedThreadFolder(p.repo ?? "", folders)}
          onStart={(edits) => {
            setEditing(false);
            void startTeammateThread(teammateId, p, { edits });
          }}
          onClose={() => setEditing(false)}
        />
      )}
    </>
  );
}
