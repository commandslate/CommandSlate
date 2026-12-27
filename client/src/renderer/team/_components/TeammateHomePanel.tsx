// The open teammate's Home on the Team page: its lanes from the engine's
// teammateHome and its chat, its memory, and what each card does.
import { useEffect, useMemo, useState } from "react";

import type { Automation } from "../../../engine/wire.ts";
import { useSetting } from "../../lib/settings.ts";
import { answerRefusedTrigger, dismissTeammateProposal, pauseAutomation, runAutomation, replaceWebhookSecret, saveAutomations, saveTeammateMemory, selectThread, showTeammatePage, teammateWebhook, useStore } from "../../store.ts";
import { withSaved, without } from "../_lib/automationDraft.ts";
import { homeLanes } from "../_lib/homeLanes.ts";
import { AutomationDialog } from "./AutomationDialog.tsx";
import type { WebhookActions } from "./WebhookPanel.tsx";
import { TeammateHome, type HomeItem } from "./TeammateHome.tsx";

/** How often the lanes' times are worded again while the Home is open. */
const CLOCK_MS = 30_000;

const WEBHOOKS: WebhookActions = { read: teammateWebhook, replace: replaceWebhookSecret };

export function TeammateHomePanel() {
  const home = useStore((s) => s.teammateHome);
  const memory = useStore((s) => s.teammateMemory);
  const chat = useStore((s) => s.teammateChat);
  const mate = useStore((s) => s.team.find((t) => t.id === s.teammateId));
  const error = useStore((s) => s.homeError);
  const canAutomate = useStore((s) => s.status?.capabilities?.includes("tauto1") ?? false);
  const canWrite = useStore((s) => s.status?.capabilities?.includes("teamw1") ?? false);
  // The engine runs them alone (tauto2), unless agents are to stop with the app.
  const unattended = useStore((s) => s.status?.capabilities?.includes("tauto2") ?? false);
  const runsWhenClosed = useSetting("sessionDaemon") && unattended;
  const canWebhook = useStore((s) => s.status?.capabilities?.includes("thook1") ?? false);
  // Only Claude Code's chat asks before a tool, and only on Ask.
  const unasked = chat?.access === "full" || (mate?.provider ?? "claude") !== "claude";
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(clock);
  }, []);
  const rows = useStore((s) => s.threadRows);
  // A thread the list has not read yet counts as working until it has.
  const lanes = useMemo(() => homeLanes(home, mate, chat, now, (id) => rows[id]?.working ?? true), [home, mate, chat, now, rows]);

  const open = (item: HomeItem) => {
    if (item.id.startsWith("thread:")) selectThread(item.id.slice("thread:".length));
    // A question, approval or proposal is answered in its chat.
    else showTeammatePage("chat");
  };
  // A planned automation's card carries its id as it is.
  const automationId = (item: HomeItem) => item.id;
  const canTrigger = useStore((s) => s.status?.capabilities?.includes("ttrig1") ?? false);
  const teammateId = mate?.id;
  // A refused trigger's card carries "refused:<id>"; a proposal's, "proposal:<id>".
  const allow = (item: HomeItem) => void answerRefusedTrigger(item.id.slice("refused:".length), true);
  const dismiss = (item: HomeItem) => {
    if (item.kind === "refused") void answerRefusedTrigger(item.id.slice("refused:".length), false);
    else if (item.id.startsWith("proposal:") && teammateId) void dismissTeammateProposal(teammateId, item.id.slice("proposal:".length));
  };
  const save = async (text: string) => {
    try {
      await saveTeammateMemory(text);
      setMemoryError(null);
    } catch (e) {
      setMemoryError((e as Error).message);
      throw e;
    }
  };
  const undo = () => {
    saveTeammateMemory().then(
      () => setMemoryError(null),
      (e: Error) => setMemoryError(e.message),
    );
  };
  // The automation its dialog is open on: one of the list, or "new".
  const [editing, setEditing] = useState<Automation | "new" | null>(null);
  const automations = home?.automations ?? [];
  const editAutomation = (item: HomeItem) => {
    const found = automations.find((a) => a.id === automationId(item));
    if (found) setEditing(found);
  };
  return (
    <>
    {editing && (
      <AutomationDialog
        automation={editing === "new" ? undefined : editing}
        onSave={async (draft) => {
          const list = withSaved(automations, draft);
          await saveAutomations(list);
          return draft.id || list[list.length - 1]!.id;
        }}
        webhooks={canWebhook ? WEBHOOKS : undefined}
        unasked={unasked}
        onDelete={editing === "new" ? undefined : () => saveAutomations(without(automations, editing.id))}
        onClose={() => setEditing(null)}
      />
    )}
    <TeammateHome
      lanes={lanes}
      onNewAutomation={canAutomate && canWrite ? () => setEditing("new") : undefined}
      onEditAutomation={canAutomate && canWrite ? editAutomation : undefined}
      memory={memory}
      error={error ?? memoryError}
      runsWhenClosed={runsWhenClosed}
      onOpen={open}
      onPause={canAutomate ? (item, paused) => void pauseAutomation(automationId(item), paused) : undefined}
      onRunNow={canAutomate ? (item) => void runAutomation(automationId(item)) : undefined}
      onAllow={canTrigger ? allow : undefined}
      onDismiss={dismiss}
      onSaveMemory={memory ? save : undefined}
      onUndoMemory={memory ? undo : undefined}
    />
    </>
  );
}
