// The Team page: the teammate picked in the list with its chat as the
// engine's `team1` projects it, or the form that makes or changes one.
import { Eraser, ExternalLink, Pencil, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import type { ChatMessage } from "../../engine/wire.ts";
import { mateChatId } from "../accounts/accounts.ts";
import { ThreadAccountChip } from "../accounts/ThreadAccountChip.tsx";
import { FileLinks } from "../chat/_lib/fileLinks.ts";
import type { SendExtras } from "../chat/_components/Composer.tsx";
import { asksToClear, teammateCatalog } from "../chat/_lib/slash.ts";
import { withWorkflowSteps } from "../chat/_lib/workflowRuns.ts";
import { Chat } from "../chat/Chat.tsx";
import { DeckShowButton } from "../deck/DeckShowButton.tsx";
import { l10n } from "../l10n.ts";
import { threadOptions } from "../lib/mention.ts";
import { PluginCards } from "../plugins/_components/PluginCards.tsx";
import { AccessSwitch } from "../providers/AccessPicker.tsx";
import { ModelPicker } from "../providers/ModelPicker.tsx";
import { picked, providerName, threadsOnly, type TuningPick } from "../providers/providers.ts";
import { PoppedActions } from "../shell/PoppedActions.tsx";
import { View } from "../shell/View.tsx";
import {
  answerTeammateApproval,
  CAPABILITIES,
  clearTeammateChat,
  editSend,
  editTeammate,
  loadTeammateSkills,
  newTeammate,
  pickTeammateTuning,
  POPPED_TEAMMATE,
  popOutTeammate,
  prewarm,
  putBackTeammate,
  retrySend,
  sendKey,
  setTeammateAccess,
  sendToTeammate,
  showWorkflowRun,
  shownTeammateAgent,
  stopTeammate,
  teammatePopped,
  useStore,
} from "../store.ts";
import { WakeWord } from "../chat/_components/WakeWord.tsx";
import { Button } from "../ui/Button.tsx";
import { Confirm } from "../ui/Confirm.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { IconButton } from "../ui/IconButton.tsx";
import { Refusal } from "../ui/Text.tsx";
import { holdsReadOnly } from "./_lib/draft.ts";
import { ChatSwitch } from "./_components/ChatSwitch.tsx";
import { Face } from "./_components/Face.tsx";
import { PageSwitch } from "./_components/PageSwitch.tsx";
import { PickAgent } from "./_components/PickAgent.tsx";
import { TeammateHomePanel } from "./_components/TeammateHomePanel.tsx";
import { RemoveTeammate } from "./_components/RemoveTeammate.tsx";
import { TeammateForm } from "./_components/TeammateForm.tsx";
import { TeammateIntro } from "./_components/TeammateIntro.tsx";
import { TeammateProposals } from "./_components/TeammateProposals.tsx";
import styles from "./TeamView.module.scss";

/** The face before the bot's name in the bar. */
const HEAD_FACE = 24;
/** A run's card in the teammate's chat shows the run on the teammate's deck. */
const openRun = (runId: string) => showWorkflowRun(runId, "teammate");
/** A turn for the teammate: its words and files, and the threads its `@` referred it to; a teammate's chat has no + menu. */
const sendTurn = (text: string, files: string[], extras?: SendExtras) => sendToTeammate(text, files, undefined, extras?.threadRefs);
/** The composer's stop, on the open teammate (the composer passes its click, which is not an id). */
const stopOpenTeammate = () => void stopTeammate();

export function TeamView() {
  const team = useStore((s) => s.team);
  const mate = useStore((s) => s.team.find((t) => t.id === s.teammateId));
  const chat = useStore((s) => s.teammateChat);
  const form = useStore((s) => s.teamForm);
  const sendError = useStore((s) => s.sendError);
  const pending = useStore((s) => (s.teammateId ? s.pending[sendKey("teammate", s.teammateId)] : undefined));
  const wake = useStore((s) => (s.teammateId ? s.wakes[sendKey("teammate", s.teammateId)] : undefined));
  const canWake = useStore((s) => s.status?.capabilities?.includes("wake1") ?? false);
  const providers = useStore((s) => s.providers);
  const canWrite = useStore((s) => s.status?.capabilities?.includes("teamw1") ?? false);
  /** The engine runs the teammate's chat and takes files with a turn. */
  const canAttach = useStore((s) => (s.status?.capabilities?.includes("trun1") && s.status.capabilities.includes("tatt1")) ?? false);
  const [removing, setRemoving] = useState(false);
  // Its Home beside its chat, where the engine keeps one (tauto1, tmem1).
  const canHome = useStore((s) => (s.status?.capabilities?.includes("tauto1") || s.status?.capabilities?.includes("tmem1")) ?? false);
  const page = useStore((s) => s.teammatePage);
  const onHome = canHome && page === "home";
  const homeWaiting = useStore((s) => s.team.find((t) => t.id === s.teammateId)?.homeWaiting ?? 0);
  const popped = useStore((s) => s.teammateId !== null && teammatePopped(s, s.teammateId));
  // An outside agent's own chat with it, picked on the switch over the chat: only read here.
  const outside = useStore(shownTeammateAgent);
  const agentChat = useStore((s) => s.teammateAgentChat);
  const outsideChats = chat?.outsideChats ?? [];
  const agentName = outside ? outsideChats.find((c) => c.agentId === outside)?.name ?? outside : null;
  const runs = chat?.workflowRuns;
  const messages = useMemo(() => withWorkflowSteps((chat?.messages ?? []) as ChatMessage[], runs), [chat?.messages, runs]);
  const agentRuns = agentChat?.workflowRuns;
  const agentMessages = useMemo(() => withWorkflowSteps((agentChat?.messages ?? []) as ChatMessage[], agentRuns), [agentChat?.messages, agentRuns]);

  // What the composer is given keeps its identity from push to push, so a push does not draw it again.
  const mateId = mate?.id;
  const onTyping = useMemo(() => (canWake && mateId ? () => prewarm("teammate", mateId, true) : undefined), [canWake, mateId]);
  // Its slash commands: the built-in ways of working first, then its skills, reread as it opens, changes agent or after its form closes (its repos may have moved).
  const canSkill = useStore((s) => (s.status?.capabilities?.includes("trun1") && s.status.capabilities.includes("tskill1")) ?? false);
  const editing = form !== null;
  const { provider: agent, model, effort, edits } = mate ?? {};
  useEffect(() => {
    if (canSkill && mateId && !editing) void loadTeammateSkills(mateId);
  }, [canSkill, mateId, editing, agent]);
  const mateSkills = useStore((s) => (s.teammateId ? s.teammateSkills[s.teammateId] : undefined));
  const skills = useMemo(
    () => (canSkill ? (mateSkills ?? []).filter((s) => s.userInvocable).map((s) => ({ name: s.name, description: s.description, origin: s.origin })) : undefined),
    [canSkill, mateSkills],
  );
  // The bar's picker and Clear: the engine acts on a pick and starts a conversation over.
  const canBar = useStore((s) => (s.status?.capabilities?.includes("trun1") && s.status.capabilities.includes("tbar1")) ?? false);
  const everyHarness = useStore((s) => s.status?.capabilities?.includes("trun2") ?? false);
  const [clearing, setClearing] = useState(false);
  const commands = useMemo(() => (skills ? teammateCatalog(skills, canBar) : undefined), [skills, canBar]);
  // `/clear` is the window's: it asks as the button does, and the agent never sees it.
  const send = useMemo(
    () =>
      canBar ? (text: string, files: string[], extras?: SendExtras) => (asksToClear(text) ? (setClearing(true), Promise.resolve(true)) : sendTurn(text, files, extras)) : sendTurn,
    [canBar],
  );
  // Every thread of the space that is not archived, for its `@` (tref2): a teammate's chat is on none of them.
  const canRefer = useStore((s) => (s.status?.capabilities?.includes("trun1") && s.status.capabilities.includes("tref2")) ?? false);
  const threads = useStore((s) => s.threads);
  const referable = useMemo(() => (canRefer ? threadOptions(threads, undefined, l10n.untitled) : undefined), [canRefer, threads]);
  const hasChat = Boolean(chat);
  const live = chat?.live ?? false;
  const speaker = providerName(providers, chat?.provider ?? mate?.provider);
  /** The harness its chat runs on, whose accounts its chip offers. */
  const harness = chat?.provider ?? mate?.provider;
  const tuning = useMemo(() => (agent ? { provider: agent, model, effort } : null), [agent, model, effort]);
  const pick = useMemo(() => (tuning ? (change: TuningPick) => void pickTeammateTuning(picked(tuning, change, providers)) : undefined), [tuning, providers]);
  // Told to stay read-only where its agent cannot be held to it, as its form says.
  const askedReadOnly = agent && edits === false && !holdsReadOnly(agent) ? l10n.teamHarnessReadOnly(providerName(providers, agent)) : undefined;
  // Its tool access, where the engine keeps one (tacc1): only Claude Code asks over the engine's pipe.
  const canAccess = useStore((s) => s.status?.capabilities?.includes("tacc1") ?? false) && agent === "claude";
  const full = chat?.access === "full";
  const mateName = mate?.name ?? "";
  // On Ask each time its tool approvals are a Yes / No dialog that names it.
  const askerDialog = useMemo(() => ({ asker: mateName }), [mateName]);
  const foot = useMemo(
    () => (
      <>
        {canBar && pick ? (
          <>
            <ModelPicker noBoost start barred={threadsOnly} oneAgent={!everyHarness} tuning={tuning} onPick={pick} />
            {askedReadOnly && (
              <span className={styles.readOnlyNote} role="img" aria-label={askedReadOnly} title={askedReadOnly} data-note="harness-read-only">
                <TriangleAlert size={13} />
              </span>
            )}
          </>
        ) : (
          <span>{speaker}</span>
        )}
        {/* The account its chat runs on, moved as a thread's is, beside the model it runs. */}
        {mateId && harness && <ThreadAccountChip threadId={mateChatId(mateId)} provider={harness} idle={live && !(chat?.working ?? false)} />}
        {canAccess && hasChat && (
          <AccessSwitch
            full={full}
            onPick={(on) => setTeammateAccess(on ? "full" : "ask")}
            fullAbout={l10n.teamAccessFullAbout(mateName)}
            askAbout={l10n.teamAccessAskAbout(mateName)}
            confirmTitle={l10n.teamAccessFullConfirmTitle(mateName)}
          />
        )}
        {canBar && (
          <IconButton title={l10n.teamClearChat} aria-label={l10n.teamClearChat} data-action="clear-chat" onClick={() => setClearing(true)}>
            <Eraser size={14} />
          </IconButton>
        )}
        {sendError ? <Refusal>{sendError}</Refusal> : canWake && hasChat && <WakeWord wake={wake} />}
      </>
    ),
    [canBar, sendError, canWake, hasChat, live, wake, speaker, askedReadOnly, everyHarness, tuning, pick, canAccess, full, mateName, mateId, harness, chat?.working],
  );

  if (form) {
    return (
      <View title={form.teammate ? l10n.editTeammate : l10n.newTeammate}>
        <TeammateForm key={form.teammate?.id ?? `new:${form.role ?? ""}`} teammate={form.teammate} role={form.role} />
      </View>
    );
  }
  if (!mate) {
    return (
      <View title={l10n.team}>
        <EmptyState headline={team.length === 0 ? l10n.teamEmptyTitle : l10n.pickTeammate}>
          {team.length === 0 && <p className={styles.about}>{l10n.teamEmptyBody}</p>}
          {canWrite && (
            <Button variant="primary" data-action="new-teammate" onClick={() => newTeammate()}>
              <Plus size={14} />
              {l10n.newTeammate}
            </Button>
          )}
        </EmptyState>
      </View>
    );
  }
  if (popped && !POPPED_TEAMMATE) {
    return (
      <View title={mate.name}>
        <EmptyState headline={l10n.teammatePoppedOutTitle(mate.name)}>
          <span className={styles.poppedActions}>
            <Button variant="primary" data-action="show-popped" onClick={() => popOutTeammate(mate.id)}>
              {l10n.threadPoppedOutShow}
            </Button>
            <Button data-action="put-back" onClick={() => putBackTeammate(mate.id)}>
              {l10n.threadPutBack}
            </Button>
          </span>
        </EmptyState>
      </View>
    );
  }
  // No agent yet, and none or several CLIs to run it on: the operator says which before its chat opens.
  if (mate.pickAgent && canWrite) {
    return (
      <View title={mate.name}>
        <PickAgent key={mate.id} name={mate.name} />
      </View>
    );
  }
  return (
    <View
      title={mate.name}
      icon={<Face face={mate.face} hue={mate.hue} size={HEAD_FACE} state={mate.state} activity={mate.activity} id={mate.id} />}
      actions={
        <>
          {POPPED_TEAMMATE ? (
            <PoppedActions onPutBack={() => putBackTeammate(mate.id)} />
          ) : (
            CAPABILITIES.windows && (
              <IconButton title={l10n.threadPopOut} data-action="pop-out" onClick={() => popOutTeammate(mate.id)}>
                <ExternalLink size={15} />
              </IconButton>
            )
          )}
          {canWrite && (
            <>
              <IconButton title={l10n.editTeammate} data-action="edit-teammate" onClick={() => void editTeammate()}>
                <Pencil size={15} />
              </IconButton>
              <IconButton title={l10n.remove} data-action="remove-teammate" onClick={() => setRemoving(true)}>
                <Trash2 size={15} />
              </IconButton>
            </>
          )}
          <DeckShowButton />
        </>
      }
    >
      {/* A file its chat names opens in its own Explorer, beside it. */}
      <FileLinks.Provider value={`teammate:${mate.id}`}>
      <div className={styles.body}>
        {canHome && <PageSwitch page={page} waiting={homeWaiting} />}
        {onHome ? (
          <TeammateHomePanel />
        ) : (
        <>
        {(outsideChats.length > 0 || outside) && <ChatSwitch chats={outsideChats} shown={outside} />}
        {outside ? (
          <Chat
            key={`${mate.id}~${outside}`}
            chatKey={`${mate.id}~${outside}`}
            messages={agentMessages}
            provider={agentChat?.provider ?? harness}
            workflowRuns={agentRuns}
            onOpenWorkflowRun={openRun}
            working={agentChat?.working ?? false}
            more={false}
            empty={agentChat ? l10n.noMessages : ""}
            placeholder=""
            onSend={sendTurn}
            teammate
            approvals={agentChat?.approvals}
            onAnswer={answerTeammateApproval}
            readOnly={l10n.teamChatAgentReadOnly(agentName ?? outside, mate.name)}
          />
        ) : (
        <Chat
          chatKey={mate.id}
          pluginTarget={`teammate:${mate.id}`}
          messages={messages}
          provider={harness}
          workflowRuns={chat?.workflowRuns}
          onOpenWorkflowRun={openRun}
          working={chat?.working ?? false}
          more={false}
          empty={chat ? <TeammateIntro mate={mate} /> : ""}
          placeholder={l10n.teammateHint}
          onSend={send}
          attach={canAttach}
          quotes
          onStop={stopOpenTeammate}
          commands={commands}
          skills={skills}
          threads={referable}
          teammate
          pending={pending}
          onRetry={(clientId) => retrySend(sendKey("teammate", mate.id), clientId)}
          onEdit={(clientId) => editSend(sendKey("teammate", mate.id), clientId)}
          onTyping={onTyping}
          approvals={chat?.approvals}
          onAnswer={answerTeammateApproval}
          approvalDialog={askerDialog}
          proposal={
            <>
              {chat && <TeammateProposals teammateId={mate.id} chat={chat} />}
              <PluginCards target={`teammate:${mate.id}`} />
            </>
          }
          foot={foot}
        />
        )}
        </>
        )}
      </div>
      </FileLinks.Provider>
      {removing && <RemoveTeammate name={mate.name} onClose={() => setRemoving(false)} />}
      {clearing && (
        <Confirm
          danger
          title={l10n.teamClearTitle(mate.name)}
          body={chat?.working ? l10n.teamClearBodyWorking : l10n.teamClearBody}
          action={l10n.teamClearAction}
          onConfirm={() => clearTeammateChat(mate.id)}
          onClose={() => setClearing(false)}
        />
      )}
    </View>
  );
}
