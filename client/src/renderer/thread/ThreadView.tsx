// The centre panel on a thread: its chat and composer, or the Projects
// list when that is the view.
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ThreadAccountChip } from "../accounts/ThreadAccountChip.tsx";
import { ThreadSignIn } from "../accounts/ThreadSignIn.tsx";
import { attemptsOf } from "../attempts/_lib/attempts.ts";
import { AttemptStrip } from "../attempts/AttemptStrip.tsx";
import { CompareAttempts } from "../attempts/CompareAttempts.tsx";
import { FileLinks } from "../chat/_lib/fileLinks.ts";
import { ForkContext, runningTurn } from "../chat/_lib/fork.ts";
import { buildsByStep, type ChatExtras } from "../chat/_lib/chatExtras.ts";
import { useSubThreadGroup } from "../chat/_lib/subThreadGroup.tsx";
import { useLandedCard } from "../chat/_lib/landedCard.tsx";
import { Chat } from "../chat/Chat.tsx";
import { DeckShowButton } from "../deck/DeckShowButton.tsx";
import { l10n } from "../l10n.ts";
import { sentIn, type Recall } from "../chat/_lib/recall.ts";
import { PluginCards } from "../plugins/_components/PluginCards.tsx";
import { ModelPicker } from "../providers/ModelPicker.tsx";
import { changesAgent, providerName, type TuningPick } from "../providers/providers.ts";
import { PoppedActions } from "../shell/PoppedActions.tsx";
import { View } from "../shell/View.tsx";
import { HostAwayNote, HostChip } from "./_components/HostChip.tsx";
import { RepoStrip } from "./_components/RepoStrip.tsx";
import { ThreadReposEditor } from "./_components/ThreadReposDialog.tsx";
import { ThreadTitle } from "./_components/ThreadTitle.tsx";
import { useChooseFolders } from "./_components/useChooseFolders.tsx";
import { threadOptions } from "../lib/mention.ts";
import { folderName } from "../lib/paths.ts";
import { useRead } from "../lib/useRead.ts";
import { lastTurns, listTurns } from "../turn-diffs/_lib/turns.ts";
import {
  addRepoToThread,
  canChooseAnyFolder,
  answerApproval,
  answerQuestion,
  answerRepoRequest,
  closeChatFind,
  findInChat,
  finishedTurns,
  forkThread,
  hasSideChats,
  loadChatTo,
  loadCodexPrompts,
  loadThreadSkills,
  getState,
  loadOlderChat,
  moveThreadTo,
  pickTuning,
  POPPED_THREAD,
  popOutThread,
  putBackThread,
  rewindPlan,
  rewindThread,
  setGoal,
  undoRewind,
  openProvider,
  showSubAgent,
  showWorkflowRun,
  stopThread,
  unqueue,
  editQueued,
  moveQueued,
  sendQueuedNow,
  sendAllQueuedNow,
  canSendQueuedNow,
  sendNowBlocked as sendNowBlockedOf,
  sendNowMode as sendNowModeOf,
  steersByDefault,
  queueOfThread,
  hubDeckHasProject,
  editSend,
  prewarm,
  retrySend,
  sendKey,
  threadAsHere,
  threadById,
  workspaceByDir,
  useStore,
} from "../store.ts";
import { WakeWord } from "../chat/_components/WakeWord.tsx";
import { Button } from "../ui/Button.tsx";
import { catalog } from "../chat/_lib/slash.ts";
import { argumentOptions, sendFromComposer } from "./_lib/commands.ts";
import { Confirm } from "../ui/Confirm.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Refusal, Spacer } from "../ui/Text.tsx";
import { Projects } from "../projects/Projects.tsx";
import { Greeting } from "./_components/Greeting.tsx";
import styles from "./ThreadView.module.scss";

/** The chat's page before the oldest turn held, as it scrolls up. */
const loadOlder = () => void loadOlderChat();
/** The open thread's sent messages, for Up in its composer. */
const recall: Recall = {
  sent: () => {
    const { chat, threadId, pending } = getState();
    return chat && threadId && chat.threadId === threadId ? sentIn(chat.messages, pending[sendKey("thread", threadId)]) : [];
  },
  older: () => loadOlderChat(),
};

const EMPTY_MESSAGES: never[] = [];

/** Subscribes to `s.chat.messages` in isolation so ThreadView never re-renders on streaming tokens. */
function ThreadSignInSlot(props: { threadId: string; provider: string }) {
  const messages = useStore((s) => (s.chat?.threadId === props.threadId ? s.chat.messages : EMPTY_MESSAGES));
  return <ThreadSignIn threadId={props.threadId} provider={props.provider} messages={messages} />;
}

export function ThreadView() {
  const view = useStore((s) => s.view);
  const thread = useStore((s) => threadById(s.threads, s.threadId));
  // Subscribe only to low-frequency chat metadata fields; high-frequency streaming
  // `messages` and `turnOutputTokens` are read by focused child subscribers.
  const hasChat = useStore((s) => Boolean(s.chat));
  const chatUnavailable = useStore((s) => s.chat?.unavailable);
  const chatThreadId = useStore((s) => s.chat?.threadId);
  const chatProviderRaw = useStore((s) => s.chat?.provider);
  const reported = useStore((s) => s.chat?.slashCommands);
  const working = useStore((s) => s.chat?.working ?? false);
  const live = useStore((s) => s.chat?.live ?? false);
  const more = useStore((s) => s.chat?.more ?? false);
  const hasMessages = useStore((s) => Boolean(s.chat?.messages.length));
  // Once the chat is here: a find opened before it has nothing to look in.
  const findAt = useStore((s) => (s.chatFind && s.chat?.threadId === s.chatFind.threadId && s.chat.messages.length ? s.chatFind : undefined));
  const hasSync = useStore((s) => Boolean(s.chat?.sync));
  const usageLimit = useStore((s) => s.chat?.usageLimit);
  const approvals = useStore((s) => s.chat?.approvals);
  const question = useStore((s) => s.chat?.question);
  const repoRequest = useStore((s) => s.chat?.repoRequest);
  const goal = useStore((s) => s.chat?.goal);
  const turns = useStore((s) => s.chat?.turns);
  const turnCount = useStore((s) => s.chat?.turnCount);
  const subAgents = useStore((s) => s.chat?.subAgents);
  const provider = useStore(openProvider);
  const workflowRuns = useStore((s) => s.chat?.workflowRuns);
  const rewind = useStore((s) => s.chat?.rewind);
  const notices = useStore((s) => s.chat?.notices);
  const backgroundWork = useStore((s) => s.chat?.backgroundWork);
  const builds = useStore((s) => s.chat?.builds);
  const threadContext = useStore((s) => s.chat?.threadContext);
  // Primitive selectors: Object.is holds across every assistant streaming token.
  const forkFrom = useStore((s) => runningTurn(s.chat?.threadId === s.threadId ? s.chat?.messages : undefined, s.chat?.working ?? false));
  const bootStatus = useStore((s) => (s.threadId ? s.threadBootStatus[s.threadId] : undefined));
  const checkouts = useStore((s) => s.checkouts);
  const sendError = useStore((s) => s.sendError);
  // A refused folder is named under the composer; its whole path is the tooltip.
  const sendErrorTitle = useStore((s) => (s.sendErrorWhole && s.sendErrorWhole.shown === s.sendError ? s.sendErrorWhole.whole : undefined));
  const ready = useStore((s) => s.status?.state === "ready");
  const hasWorkspace = useStore((s) => s.workspaces.length > 0);
  const providers = useStore((s) => s.providers);
  const queued = useStore((s) => queueOfThread(s, s.threadId));
  const pending = useStore((s) => (s.threadId ? s.pending[sendKey("thread", s.threadId)] : undefined));
  const wake = useStore((s) => (s.threadId ? s.wakes[sendKey("thread", s.threadId)] : undefined));
  const canWake = useStore((s) => s.status?.capabilities?.includes("wake1") ?? false);
  const sendNowable = useStore(canSendQueuedNow);
  const sendNowMode = useStore(sendNowModeOf);
  const sendNowBlocked = useStore(sendNowBlockedOf);
  const steers = useStore(steersByDefault);
  const tuning = useStore((s) => s.tuning);
  const canRun = useStore((s) => s.status?.capabilities?.includes("run1") ?? false);
  const canAddRepos = useStore((s) => s.status?.capabilities?.includes("wt1") ?? false);
  // Rewind needs the engine's own.
  const canRewind = useStore((s) => s.status?.capabilities?.includes("rwd1") ?? false) && canRun;
  const folders = useStore((s) => workspaceByDir(s.workspaces, s.workspaceDir)?.folders);
  // A Mod Space thread builds its one mod: its composer `@`s no repo and no other thread.
  const modSpace = useStore((s) => workspaceByDir(s.workspaces, s.workspaceDir)?.modSpace === true);
  // A remote thread's repos named by this computer's folders of them, so they match the space's list.
  const mirrored = useStore((s) => s.mirroredWorkspaces);
  const threadHere = useMemo(() => (thread ? threadAsHere(thread) : undefined), [thread, mirrored]);
  const cards = useStore((s) => (s.threadId ? s.cards[s.threadId] : undefined));
  const comparing = useStore((s) => s.comparing);
  const popped = useStore((s) => s.threadId !== null && s.popped.includes(s.threadId));
  // The hub's deck control stands once a project row has been clicked: the deck shows that project.
  const hubDeck = useStore(hubDeckHasProject);
  // The Threads home on none of its threads: it asks for a new one.
  const homePrompt = useStore((s) => s.threadId === null && workspaceByDir(s.workspaces, s.workspaceDir)?.threadsHome === true);
  const workspaceLabel = useStore((s) => workspaceByDir(s.workspaces, s.workspaceDir)?.label);
  // The greeting names the project, unless the thread has none (the Threads home, or the Mod Space).
  const greetIn = useStore((s) => {
    const ws = workspaceByDir(s.workspaces, s.workspaceDir);
    return ws && !ws.threadsHome && !ws.modSpace ? ws.label : undefined;
  });
  const chatProvider = chatProviderRaw || thread?.provider;
  const capabilities = useStore((s) => s.status?.capabilities);
  const prompts = useStore((s) => s.codexPrompts);
  const commands = useMemo(() => (canRun && chatProvider ? catalog(chatProvider, reported, capabilities ?? [], prompts) : undefined), [canRun, chatProvider, reported, capabilities, prompts]);
  // A Codex chat offers the operator's custom prompts: read when one is opened.
  const threadId = thread?.id;
  useEffect(() => {
    if (chatProvider === "codex") void loadCodexPrompts();
  }, [chatProvider, threadId]);
  // Its skills are reread when it opens, changes agent or repos: which ones the CLI loads itself moves with both.
  const canSkill = canRun && (capabilities?.includes("skills1") ?? false);
  const skillFolders = thread?.folders?.join("\n");
  useEffect(() => {
    if (canSkill && threadId) void loadThreadSkills(threadId);
  }, [canSkill, threadId, chatProvider, skillFolders]);
  const threadSkills = useStore((s) => (threadId ? s.threadSkills[threadId] : undefined));
  const skills = useMemo(
    () => (canSkill ? threadSkills?.filter((s) => s.userInvocable).map((s) => ({ name: s.name, description: s.description, origin: s.origin })) : undefined),
    [canSkill, threadSkills],
  );
  // The turns that changed files are reread when a checkpoint is written (turnsChanged), the window
  // is focused, and as a turn starts or ends, for an engine without the push.
  const turnsTick = useStore((s) => s.turnsTick);
  // Its finished turns and the last rewind, which cuts turns from the log (and its undo puts them back).
  // Mid-turn the rows wait for the turn to end, so the running one is not asked for.
  const finished = useStore(finishedTurns);
  const read = useRead(`${threadId} ${turnsTick} ${working ? "working" : finished}`, async () => ({ threadId, list: threadId ? await listTurns(threadId, false) : null }), { keep: true });
  // The last answer stays up while the next is read, so the rows do not blink.
  const listed = read && read.threadId === threadId ? read.list : threadId ? lastTurns(threadId) : undefined;
  const rewindActions = useMemo(() => ({ plan: rewindPlan, run: rewindThread }), []);
  // A sub-thread reports to its coordinator, so only a thread of its own forks.
  const canFork = useStore(hasSideChats) && canRun && !thread?.parentId;
  const forking = useMemo(() => (canFork ? { runningTurn: forkFrom, fork: forkThread } : null), [canFork, forkFrom]);
  /** A move to another agent the engine refused, held for the question that shows why and tries again. */
  const [moving, setMoving] = useState<TuningPick | null>(null);
  const [editingRepos, setEditingRepos] = useState(false);
  // A folder from anywhere on this computer (anyf1); a sub-thread works in its parent's, and a Mod Space thread in its mod.
  const anyFolder = useStore((s) => canChooseAnyFolder(s)) && canAddRepos && !modSpace && !thread?.parentId;
  const chooser = useChooseFolders();
  const chooseFolder = anyFolder ? chooser.choose : undefined;
  // The record says whether the thread has repos; its checkouts are empty while they load.
  const noRepos = !thread?.folders?.length;
  const spaceHasRepos = (folders?.length ?? 0) > 0;
  const pick = useCallback(
    (change: TuningPick) => {
      if (!tuning || !changesAgent(tuning, change)) return void pickTuning(change);
      // The conversation goes with the thread, so the move asks nothing.
      moveThreadTo(change.provider!, change.model, change.effort).catch(() => setMoving(change));
    },
    [tuning],
  );

  // What the composer is given keeps its identity from push to push, so a push does not draw it again.
  const plusAgents = canRun && capabilities?.includes("mcp1") ? chatProvider === "claude" : undefined;
  const plus = useMemo(() => (plusAgents === undefined ? undefined : { agents: plusAgents }), [plusAgents]);
  const queueActions = useMemo(
    () => ({ onEdit: editQueued, onMove: moveQueued, onSendNow: sendQueuedNow, onSendAllNow: () => void sendAllQueuedNow(), canSendNow: sendNowable, sendNowMode, sendNowBlocked, steers }),
    [sendNowable, sendNowMode, sendNowBlocked, steers],
  );
  const threadFolders = threadHere?.folders;
  const addable = useMemo(() => {
    // The thread's record spells its folders in lower case.
    const on = (threadFolders ?? []).map((f) => f.toLowerCase());
    return (folders ?? []).filter((f) => !on.includes(f.toLowerCase()));
  }, [threadFolders, folders]);
  const onAddRepo = useMemo(() => (canAddRepos && !modSpace ? (folder: string) => void addRepoToThread(folder) : undefined), [canAddRepos, modSpace]);
  // An engine that cannot carry a reference is offered no thread to refer to.
  const canRefer = canRun && !modSpace && (capabilities?.includes("tref1") ?? false);
  const threads = useStore((s) => s.threads);
  const referable = useMemo(() => (canRefer && threadId ? threadOptions(threads, threadId, l10n.untitled) : undefined), [canRefer, threads, threadId]);
  const onTyping = useMemo(() => (canWake && threadId ? () => prewarm("thread", threadId, true) : undefined), [canWake, threadId]);
  // The cards the engine sends beside the messages: limit, notices, builds, background work, the brief.
  const extras = useMemo<ChatExtras>(
    () => ({
      threadId: chatThreadId,
      working,
      usageLimit,
      notices: notices ?? [],
      backgroundWork: backgroundWork ?? [],
      builds: buildsByStep(builds),
      threadContext,
    }),
    [chatThreadId, working, usageLimit, notices, backgroundWork, builds, threadContext],
  );
  const foot = useMemo(
    () =>
      threadId === undefined ? null : (
        <>
          <ModelPicker access start tuning={tuning} onPick={pick} />
          {/* The account its chat runs on, beside the model it runs. */}
          {chatProvider && (
            <ThreadAccountChip
              threadId={threadId}
              provider={chatProvider}
              chatLimit={chatThreadId === threadId ? usageLimit : undefined}
              idle={chatThreadId === threadId && live && !working}
            />
          )}
        </>
      ),
    [threadId, live, tuning, pick, chatProvider, chatThreadId, usageLimit, working],
  );

  // Where it works and how it stands sit under the box, which keeps its room for the model and account.
  const under = useMemo(
    () =>
      threadId === undefined ? null : (
        <>
          {/* Shown even with no repos (Add folder, or "0 repos" on an older engine): it is where a thread gets them. */}
          <RepoStrip
            threadId={threadId}
            checkouts={checkouts}
            noRepos={noRepos}
            // An empty thread offers the space's repos only when it has some: Add folder covers the rest.
            onEditRepos={canAddRepos && (!noRepos || !chooseFolder || spaceHasRepos) ? () => setEditingRepos(true) : undefined}
            onChooseFolder={chooseFolder}
          />
          <HostChip threadId={threadId} />
          <Spacer />
          {sendError ? (
            <span className={styles.footRefusal} title={sendErrorTitle ?? sendError}>
              <Refusal>{sendError}</Refusal>
            </span>
          ) : canWake ? (
            hasChat && <WakeWord wake={wake} />
          ) : (
            hasChat && !live && !canRun && <span>{l10n.chatAsleep}</span>
          )}
        </>
      ),
    [threadId, checkouts, noRepos, spaceHasRepos, canAddRepos, chooseFolder, sendError, sendErrorTitle, canWake, hasChat, live, wake, canRun],
  );

  // Any sign-in the thread's agent needs sits right over the composer, as does a remote thread's computer being away.
  const needs = useMemo(
    () =>
      threadId ? (
        <>
          <HostAwayNote threadId={threadId} />
          {chatProvider && <ThreadSignInSlot key={`sign-in:${threadId}`} threadId={threadId} provider={chatProvider} />}
        </>
      ) : undefined,
    [threadId, chatProvider],
  );
  // A coordinator's sub-threads, as one live card.
  const subThreads = useSubThreadGroup(threadId ?? "");
  const landed = useLandedCard(threadId ?? "");

  if (view === "projects" || homePrompt) {
    return (
      <View title={l10n.newThread} actions={hubDeck && <DeckShowButton />}>
        <Projects />
      </View>
    );
  }
  if (!thread) {
    const none = ready && !hasWorkspace;
    return (
      <View title="">
        <EmptyState headline={none ? l10n.noWorkspaces : l10n.pickThread}>{none ? l10n.noWorkspacesBody : l10n.pickThreadBody}</EmptyState>
      </View>
    );
  }

  // A task given to several agents (try1), on its Overview; once one attempt is left it is an ordinary thread.
  if (!POPPED_THREAD && comparing !== null && comparing === thread.attemptGroup && attemptsOf(threads, comparing).length > 1) {
    return (
      <View title={thread.title || l10n.untitled} actions={<DeckShowButton />}>
        <AttemptStrip thread={thread} />
        <CompareAttempts key={comparing} group={comparing} />
      </View>
    );
  }

  if (popped && !POPPED_THREAD) {
    return (
      <View title={thread.title ?? l10n.untitled}>
        <AttemptStrip thread={thread} />
        <EmptyState headline={l10n.threadPoppedOutTitle}>
          <span className={styles.poppedActions}>
            <Button variant="primary" data-action="show-popped" onClick={() => popOutThread(thread.id)}>
              {l10n.threadPoppedOutShow}
            </Button>
            <Button data-action="put-back" onClick={() => putBackThread(thread.id)}>
              {l10n.threadPutBack}
            </Button>
          </span>
        </EmptyState>
      </View>
    );
  }

  // A popped thread's window says where the thread is from, as it has no thread list to say it;
  // otherwise the title stands alone, the agent and its account being by the composer.
  const sub = POPPED_THREAD
    ? thread.folders?.[0]
      ? l10n.threadWindowSubtitle(workspaceLabel ?? "", folderName(thread, thread.folders[0], checkouts, folders))
      : (workspaceLabel ?? "")
    : undefined;
  return (
    <View
      title={thread.title ?? l10n.untitled}
      titleAs={<ThreadTitle thread={thread} />}
      sub={sub}
      actions={
        <>
          {bootStatus && (
            <span className={styles.bootStatus} data-part="thread-boot-status">
              <Loader2 size={12} className={styles.spin} />
              <span className={styles.bootText}>{bootStatus}</span>
            </span>
          )}
          {POPPED_THREAD && <PoppedActions onPutBack={() => putBackThread(thread.id)} />}
          <DeckShowButton />
        </>
      }
    >
      <AttemptStrip thread={thread} />
      {chatUnavailable ? (
        <EmptyState>{chatUnavailable}</EmptyState>
      ) : (
        <FileLinks.Provider value={thread.id}>
        <ForkContext.Provider value={forking}>
        <Chat
          chatKey={thread.id}
          pluginTarget={`thread:${thread.id}`}
          callThread={thread.id}
          streamFromStore
          recall={recall}
          working={working}
          more={more}
          empty={hasChat ? (thread.provisionalTitle ? <Greeting project={greetIn} /> : l10n.noMessages) : ""}
          placeholder={hasMessages ? (referable ? l10n.composerReplyHintThreads : l10n.composerReplyHint) : referable ? l10n.composerHintThreads : l10n.composerHint}
          onSend={sendFromComposer}
          attach={canRun}
          quotes
          plus={plus}
          onStop={canRun ? stopThread : undefined}
          queued={queued}
          onUnqueue={unqueue}
          queueActions={queueActions}
          repos={addable}
          onAddRepo={onAddRepo}
          threads={referable}
          commands={commands}
          argumentOptions={argumentOptions}
          skills={skills}
          cards={cards}
          proposal={<PluginCards target={`thread:${thread.id}`} />}
          approvals={approvals}
          onAnswer={canRun ? answerApproval : undefined}
          question={question}
          onAnswerQuestion={canRun ? answerQuestion : undefined}
          repoRequest={repoRequest}
          onAnswerRepo={canRun ? answerRepoRequest : undefined}
          goal={goal}
          onGoal={canRun ? (change) => void setGoal(change) : undefined}
          turns={turns}
          turnCount={turnCount}
          provider={provider}
          subAgents={subAgents}
          workflowRuns={workflowRuns}
          onOpenWorkflowRun={showWorkflowRun}
          onOpenSubAgent={showSubAgent}
          changes={listed?.turns}
          rewind={canRewind ? rewindActions : undefined}
          rewound={rewind}
          onUndoRewind={canRewind ? () => undoRewind() : undefined}
          onDismissRewind={canRewind ? () => void undoRewind(true) : undefined}
          onOlder={hasSync ? loadOlder : undefined}
          onLoadTo={hasSync ? loadChatTo : undefined}
          onFind={hasSync ? findInChat : undefined}
          findAt={findAt}
          onFindClosed={closeChatFind}
          pending={pending}
          onRetry={(clientId) => retrySend(sendKey("thread", thread.id), clientId)}
          onEdit={(clientId) => editSend(sendKey("thread", thread.id), clientId)}
          onTyping={onTyping}
          needs={needs}
          foot={foot}
          under={under}
          extras={extras}
          subThreads={subThreads}
          landed={landed}
        />
        </ForkContext.Provider>
        </FileLinks.Provider>
      )}
      {editingRepos && threadHere && <ThreadReposEditor thread={threadHere} folders={folders ?? []} onClose={() => setEditingRepos(false)} />}
      {chooser.dialog}
      {moving?.provider && (
        <Confirm
          title={l10n.switchAgentTitle(providerName(providers, moving.provider))}
          body={l10n.switchAgentBody(providerName(providers, tuning?.provider), providerName(providers, moving.provider))}
          action={l10n.switchAgent}
          onConfirm={() => moveThreadTo(moving.provider!, moving.model, moving.effort)}
          onClose={() => setMoving(null)}
        />
      )}
    </View>
  );
}
