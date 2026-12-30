// A chat: the timeline of what was said and done, and the composer under
// it. A thread's chat and a teammate's are both this, with different data.
//
// Each part is one small file in _components/ with its stylesheet beside
// it; _lib/ holds the logic that is not a component. To restyle a part,
// open its .module.scss: nothing about it is styled anywhere else.
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import type { ChatMessage, ChatSubAgent, ChatTurnEnd, OperatorQuestion, RepoRequest as RepoAsked, RewindNotice, ThreadGoal, ToolApproval, WorkflowRun } from "../../engine/wire.ts";
import { RewindBar } from "./_components/RewindBar.tsx";
import { RewindContext, type Rewinding } from "./_lib/rewind.ts";
import { UsageFooter } from "./_components/UsageFooter.tsx";
import { GoalBar, type GoalAction } from "./_components/GoalBar.tsx";
import { RepoRequest, type RepoAnswer } from "./_components/RepoRequest.tsx";
import { triggered } from "../lib/keybindings.ts";
import type { ThreadOption } from "../lib/mention.ts";
import { steady } from "../lib/steady.ts";
import { useSetting, useToolSteps, type ToolSteps } from "../lib/settings.ts";
import type { CardTarget } from "../plugins/_lib/plugins.ts";
import { PluginChatTarget } from "../plugins/_lib/points.ts";
import { useStore, type QueuedTurn } from "../store.ts";
import type { Turn } from "../turn-diffs/_lib/turns.ts";
import { Approval } from "./_components/Approval.tsx";
import { CiteToolbar } from "./_components/CiteToolbar.tsx";
import { Composer, type SendExtras } from "./_components/Composer.tsx";
import type { QueueActions } from "./_components/QueuedMessages.tsx";
import { Question, type QuestionAnswer } from "./_components/Question.tsx";
import type { ApprovalAnswer } from "./_lib/approvals.ts";
import { sentIn, type Recall } from "./_lib/recall.ts";
import type { CommandCard } from "./_lib/cards.ts";
import type { ArgumentOption, SlashCommand } from "./_lib/slash.ts";
import type { SkillOption } from "./_lib/skills.ts";
import { movesOf, providerAt, SubAgentsContext } from "./_lib/subAgents.ts";
import { runsByMessage, WorkflowRunsContext } from "./_lib/workflowRuns.ts";
import { ChatPluginsContext } from "./_lib/chatPlugins.ts";
import { PendingSendsContext } from "./_lib/pendingContext.ts";
import { pendingMessageId, withPending, type PendingSend } from "./_lib/pendingSends.ts";
import { latestChatPluginSaves } from "./_lib/steps.ts";
import type { FindAt } from "../../shared/bridge.ts";
import { FindBar, type Revealed } from "./_components/FindBar.tsx";
import type { FindHit } from "./_lib/find.ts";
import { BackgroundWorkStrip } from "./_components/BackgroundWorkStrip.tsx";
import { Timeline, type TimelineHandle } from "./_components/Timeline.tsx";
import { VoiceLine } from "./_components/VoiceLine.tsx";
import { useVoiceLines } from "../voice/call.ts";
import { ChatExtrasContext, NO_EXTRAS, type ChatExtras } from "./_lib/chatExtras.ts";
import styles from "./Chat.module.scss";

export function Chat(props: {
  /** Which chat this is. A change of key is a change of chat: scroll, draft and find start over. */
  chatKey: string;
  /** Messages when provided directly by the caller; omit when `streamFromStore` is true. */
  messages?: ChatMessage[];
  /** Subscribe to `s.chat.messages` and `s.chat.turnOutputTokens` inside a focused child so static chrome does not re-render per streaming token. */
  streamFromStore?: boolean;
  /** The operator's messages, for Up in the composer, when `streamFromStore` is true. */
  recall?: Recall;
  /** The agent is on a turn. */
  working: boolean;
  /** Older messages exist that the engine did not send. */
  more: boolean;
  /** What to say when there are no messages: words sit on a divider, a node stands as it is. */
  empty: ReactNode;
  placeholder: string;
  /** Resolves true once the message is taken, false when it is refused. */
  onSend: (text: string, files: string[], extras?: SendExtras) => Promise<boolean>;
  /** A chat the operator reads but does not write to: this line stands where the composer would. */
  readOnly?: ReactNode;
  /** The chat takes files with a message. */
  attach?: boolean;
  /** The chat takes quotes: a selection in a reply, a diff or a file can be cited into its composer. */
  quotes?: boolean;
  /** The composer's + menu, where the engine serves it. */
  plus?: { agents: boolean };
  /** Stops the turn in flight. Absent where a chat cannot be stopped. */
  onStop?: () => void;
  /** Messages waiting for the turn to end, and how one is taken back. */
  queued?: QueuedTurn[];
  onUnqueue?: (index: number) => void;
  /** The queue box's edit, reorder and Send now. */
  queueActions?: QueueActions;
  /** Tool uses the agent waits on, and how one is answered. */
  approvals?: ToolApproval[];
  onAnswer?: (requestId: string, answer: ApprovalAnswer) => Promise<void>;
  /** Approvals asked as a Yes / No dialog naming who asks, instead of a card. */
  approvalDialog?: { asker: string };
  /** The question the agent asked the operator, and how it is answered. */
  question?: OperatorQuestion;
  onAnswerQuestion?: (requestId: string, answer: QuestionAnswer) => Promise<void>;
  /** The repo the agent asked to have on the thread, and how it is answered. */
  repoRequest?: RepoAsked;
  onAnswerRepo?: (requestId: string, answer: RepoAnswer) => Promise<void>;
  /** The chat's goal, and the operator's hand on it. */
  goal?: ThreadGoal;
  onGoal?: (change: GoalAction) => void;
  /** The repos an `@` in the composer offers, and what picking one does. */
  repos?: string[];
  onAddRepo?: (folder: string) => void;
  /** The other threads an `@` in the composer offers to refer a message to. */
  threads?: ThreadOption[];
  /** The slash commands the composer offers. */
  commands?: SlashCommand[];
  /** The thread or teammate the chat is on, as plugins name it (`thread:<id>`, `teammate:<id>`): their menu items, slash commands and composer buttons come with it. */
  pluginTarget?: CardTarget;
  /** The thread a voice call from the composer is on; a thread's own chat only. */
  callThread?: string;
  /** The values a command's argument can take, for the composer to offer. */
  argumentOptions?: (command: SlashCommand, index: number) => ArgumentOption[];
  /** The skills a `$` in the composer offers. */
  skills?: SkillOption[];
  /** What the commands this window carried out said back. */
  cards?: CommandCard[];
  /** The chat's chips on the composer's row of controls. */
  foot?: ReactNode;
  /** The quiet line under the composer: a thread's repos, its computer and its state. */
  under?: ReactNode;
  /** The chat's finished turns the messages reach, and how many it has had, for its usage line. */
  turns?: ChatTurnEnd[];
  turnCount?: number;
  /** Output tokens the running turn has streamed. */
  turnOutputTokens?: number;
  /** The provider the chat is on, whose mark its sub-agents wear. */
  provider?: string;
  /** The sub-agents the chat started, for their lines. */
  subAgents?: ChatSubAgent[];
  /** The Claude Code workflow runs the chat launched, for their cards. */
  workflowRuns?: WorkflowRun[];
  /** Shows a run in the deck's Workflows tab, from its card. */
  onOpenWorkflowRun?: (runId: string) => void;
  /** Opens a sub-agent's conversation beside the chat, or the list of them all; without it a sub-agent's line opens in place. */
  onOpenSubAgent?: (id?: string) => void;
  /** The finished turns that changed files: a thread's own chat has them. */
  changes?: Turn[];
  /** A teammate's chat, which shows every step whatever Settings says. */
  teammate?: boolean;
  /** What the agent proposed, as cards over the composer. */
  proposal?: ReactNode;
  /** What the chat needs before it can run, such as its account's sign-in, as a card over the composer. */
  needs?: ReactNode;
  /** Rewind beside the operator's messages, where the chat keeps checkpoints. */
  rewind?: Omit<Rewinding, "working" | "stop">;
  /** The bar the last rewind left, and its Undo and close. */
  rewound?: RewindNotice;
  onUndoRewind?: () => Promise<void>;
  onDismissRewind?: () => void;
  /** Where the chat comes in pages: brings the turns before the oldest message held. */
  onOlder?: () => void;
  /** Where the chat comes in pages: loads them until message [id] is held; false when it never is. */
  onLoadTo?: (id: string) => Promise<boolean>;
  /** Searches the whole chat, loaded or not; null where it cannot. */
  onFind?: (query: string) => Promise<FindHit[] | null>;
  /** The message a search across threads landed on: find opens on it. */
  findAt?: FindAt;
  onFindClosed?: () => void;
  /** Sends the transcript does not show yet, each a bubble after the messages (wake1). */
  pending?: readonly PendingSend[];
  /** Retry and Edit on a Not sent bubble. */
  onRetry?: (clientId: string) => void;
  onEdit?: (clientId: string) => void;
  /** The operator began typing: a sleeping chat starts waking. */
  onTyping?: () => void;
  /** What the engine sends beside the messages for the cards among them, and the background work over the composer. */
  extras?: ChatExtras;
  /** A coordinator's sub-thread card: over the composer while any works, else in the timeline where the group settled. */
  subThreads?: { node: ReactNode; pinned: boolean; settledAt: number } | null;
  /** The thread's landing card, in the timeline where its work landed. */
  landed?: { node: ReactNode; at: number } | null;
}) {
  const extras = props.extras ?? NO_EXTRAS;
  const { subThreads, landed } = props;
  // What the voice said on this thread's calls, each where it was said.
  const voiceLines = useVoiceLines(props.callThread);
  const settled = useMemo(() => {
    const out: { key: string; at: number; node: ReactNode }[] = voiceLines.map((line) => ({ key: line.key, at: line.at, node: <VoiceLine text={line.text} /> }));
    if (subThreads && !subThreads.pinned) out.push({ key: "sub-threads", at: subThreads.settledAt, node: subThreads.node });
    if (landed) out.push({ key: "landed", at: landed.at, node: landed.node });
    return out.length ? out : undefined;
  }, [subThreads, landed, voiceLines]);
  const chat = useRef<HTMLDivElement>(null);
  const timeline = useRef<TimelineHandle>(null);
  const { onLoadTo } = props;
  const reveal = useCallback(
    async (id: string): Promise<Revealed | null> => {
      const shown = timeline.current?.reveal(id);
      if (shown || !onLoadTo || !(await onLoadTo(id))) return shown ?? null;
      // The page it is in is drawn on the next frame.
      await new Promise((done) => requestAnimationFrame(done));
      return timeline.current?.reveal(id) ?? null;
    },
    [onLoadTo],
  );
  const [finding, setFinding] = useState(false);
  const { findAt } = props;
  useEffect(() => {
    if (!findAt) return;
    setFinding(true);
    return () => setFinding(false);
  }, [findAt]);
  // Find searches the words put away too, so an open find shows every step.
  const chosen = useToolSteps();
  const fullWidth = useSetting("chatFullWidth");
  const steps = props.teammate || finding ? "expanded" : chosen;
  const storeMoves = useStore((s) => (props.streamFromStore ? movesOf(s.chat?.messages) : ""));
  const moves = props.streamFromStore ? storeMoves : movesOf(props.messages);
  const provider = useMemo(() => providerAt(moves, props.provider ?? "claude"), [moves, props.provider]);
  const inChat = useMemo(
    () => ({
      provider,
      all: steps === "expanded",
      byMessage: new Map((props.subAgents ?? []).flatMap((a) => (a.messageId ? [[a.messageId, a] as const] : []))),
      open: props.onOpenSubAgent,
    }),
    [provider, steps, props.subAgents, props.onOpenSubAgent],
  );
  const { rewind, working, onStop } = props;
  const rewinding = useMemo(() => (rewind ? { ...rewind, working, stop: onStop } : null), [rewind, working, onStop]);
  const runs = useMemo(() => ({ byMessage: runsByMessage(props.workflowRuns), open: props.onOpenWorkflowRun }), [props.workflowRuns, props.onOpenWorkflowRun]);
  const propMessages = props.messages ?? EMPTY_MESSAGES;
  // Callers pass Retry and Edit as new closures on every render; every user
  // bubble reads this context, so it holds the latest through a ref and
  // changes only when the sends do, or Retry or Edit comes or goes.
  const actions = useRef({ retry: props.onRetry, edit: props.onEdit });
  actions.current = { retry: props.onRetry, edit: props.onEdit };
  const canRetry = props.onRetry !== undefined;
  const canEdit = props.onEdit !== undefined;
  const pendingSends = useMemo(
    () => ({
      byId: new Map((props.pending ?? []).map((p) => [pendingMessageId(p.clientId), p])),
      retry: canRetry ? (clientId: string) => actions.current.retry?.(clientId) : undefined,
      edit: canEdit ? (clientId: string) => actions.current.edit?.(clientId) : undefined,
    }),
    [props.pending, canRetry, canEdit],
  );

  // Read as the key is pressed, from the messages last drawn.
  const drawn = useRef({ messages: propMessages, pending: props.pending });
  drawn.current = { messages: propMessages, pending: props.pending };
  const propRecall = useMemo<Recall>(() => ({ sent: () => sentIn(drawn.current.messages, drawn.current.pending) }), []);
  const recall = props.streamFromStore ? props.recall : propRecall;

  const onKeyDown = (e: KeyboardEvent) => {
    if (triggered("findInChat", e)) {
      e.preventDefault();
      setFinding(true);
    }
  };

  return (
    <div className={styles.chat} data-part="chat" data-full-width={fullWidth || undefined} ref={chat} onKeyDown={onKeyDown}>
      {finding && (
        // Keyed apart from what is beside it, keyed by the chat too.
        <FindBarSlot
          key={`find:${props.chatKey}:${findAt?.messageId ?? ""}`}
          at={findAt}
          streamFromStore={props.streamFromStore}
          messages={propMessages}
          within={chat}
          search={props.onFind}
          reveal={reveal}
          onClose={() => (setFinding(false), props.onFindClosed?.())}
        />
      )}
      <ChatExtrasContext.Provider value={extras}>
      <RewindContext.Provider value={rewinding}>
      <SubAgentsContext.Provider value={inChat}>
        <WorkflowRunsContext.Provider value={runs}>
        <PendingSendsContext.Provider value={pendingSends}>
        <PluginChatTarget.Provider value={props.pluginTarget ?? null}>
        <TimelineSlot
          streamFromStore={props.streamFromStore}
          chatKey={props.chatKey}
          messages={propMessages}
          pending={props.pending}
          cards={props.cards}
          changes={props.changes}
          working={props.working}
          more={props.more}
          empty={props.empty}
          turns={props.turns}
          turnOutputTokens={props.turnOutputTokens}
          awaitingApproval={(props.approvals?.length ?? 0) > 0}
          steps={steps}
          onOlder={props.onOlder}
          settled={settled}
          handle={timeline}
        />
        </PluginChatTarget.Provider>
        </PendingSendsContext.Provider>
        </WorkflowRunsContext.Provider>
      </SubAgentsContext.Provider>
      </RewindContext.Provider>
      </ChatExtrasContext.Provider>
      {/* Every key here is namespaced, and a caller's node (proposal,
          needs) sits in its own keyed Fragment: siblings sharing a key make React
          leak a copy of one on every redraw. */}
      {props.subThreads?.pinned && <Fragment key={`sub-threads:${props.chatKey}`}>{props.subThreads.node}</Fragment>}
      <ChatExtrasContext.Provider value={extras}>
        <SubAgentsContext.Provider value={inChat}>
          <BackgroundWorkStrip key={`background-work:${props.chatKey}`} agents={props.working ? undefined : props.subAgents} runs={props.working ? undefined : props.workflowRuns} onOpenRun={props.onOpenWorkflowRun} />
        </SubAgentsContext.Provider>
      </ChatExtrasContext.Provider>
      <UsageFooter turns={props.turns} turnCount={props.turnCount} />
      {props.onUndoRewind && props.onDismissRewind && <RewindBar notice={props.rewound} onUndo={props.onUndoRewind} onDismiss={props.onDismissRewind} />}
      {props.onAnswer && <Approval waiting={props.approvals ?? []} onAnswer={props.onAnswer} dialog={props.approvalDialog} />}
      {props.onAnswerQuestion && <Question asked={props.question} onAnswer={props.onAnswerQuestion} />}
      {props.onAnswerRepo && <RepoRequest asked={props.repoRequest} onAnswer={props.onAnswerRepo} />}
      <GoalBar goal={props.goal} onChange={props.onGoal} />
      <Fragment key="slot:proposal">{props.proposal}</Fragment>
      <Fragment key="slot:needs">{props.needs}</Fragment>
      {props.readOnly ? (
        <div className={styles.readOnly} data-part="read-only">
          {props.readOnly}
        </div>
      ) : (
      <Composer
        chatKey={props.chatKey}
        placeholder={props.placeholder}
        onSend={props.onSend}
        attach={props.attach}
        quotes={props.quotes}
        plus={props.plus}
        recall={recall}
        working={props.working}
        onStop={props.onStop}
        queued={props.queued}
        onUnqueue={props.onUnqueue}
        queueActions={props.queueActions}
        repos={props.repos}
        onAddRepo={props.onAddRepo}
        threads={props.threads}
        commands={props.commands}
        argumentOptions={props.argumentOptions}
        skills={props.skills}
        onTyping={props.onTyping}
        pluginTarget={props.pluginTarget}
        callThread={props.callThread}
        foot={props.foot}
        under={props.under}
      />
      )}
      {props.quotes && <CiteToolbar key={`cite:${props.chatKey}`} chatKey={props.chatKey} />}
    </div>
  );
}

const EMPTY_MESSAGES: ChatMessage[] = [];

/** Focused subscriber for high-frequency streaming `messages` and `turnOutputTokens` so static chat chrome does not re-render per token. */
const TimelineSlot = memo(function TimelineSlot(props: {
  streamFromStore?: boolean;
  chatKey: string;
  messages: ChatMessage[];
  pending?: readonly PendingSend[];
  cards?: CommandCard[];
  changes?: Turn[];
  working: boolean;
  more: boolean;
  empty: ReactNode;
  turns?: ChatTurnEnd[];
  turnOutputTokens?: number;
  awaitingApproval: boolean;
  steps: ToolSteps;
  onOlder?: () => void;
  settled?: { key: string; at: number; node: ReactNode }[];
  handle: RefObject<TimelineHandle | null>;
}) {
  const storeMessages = useStore((s) => (props.streamFromStore ? (s.chat?.messages ?? EMPTY_MESSAGES) : EMPTY_MESSAGES));
  const storeTokens = useStore((s) => (props.streamFromStore ? s.chat?.turnOutputTokens : undefined));
  const rawMessages = props.streamFromStore ? storeMessages : props.messages;
  const turnOutputTokens = props.streamFromStore ? storeTokens : props.turnOutputTokens;
  const lastChatPlugins = useRef<ReadonlySet<string>>(new Set());
  const chatPlugins = useMemo(() => (lastChatPlugins.current = steady(lastChatPlugins.current, latestChatPluginSaves(rawMessages))), [rawMessages]);
  const messages = useMemo(() => withPending(rawMessages, props.pending), [rawMessages, props.pending]);
  return (
    <ChatPluginsContext.Provider value={chatPlugins}>
      <Timeline
        chatKey={props.chatKey}
        messages={messages}
        cards={props.cards}
        changes={props.changes}
        working={props.working}
        more={props.more}
        empty={props.empty}
        turns={props.turns}
        turnOutputTokens={turnOutputTokens}
        awaitingApproval={props.awaitingApproval}
        steps={props.steps}
        onOlder={props.onOlder}
        settled={props.settled}
        handle={props.handle}
      />
    </ChatPluginsContext.Provider>
  );
});

const FindBarSlot = memo(function FindBarSlot(props: {
  streamFromStore?: boolean;
  messages: ChatMessage[];
  within: RefObject<HTMLDivElement | null>;
  at?: FindAt;
  search?: (query: string) => Promise<FindHit[] | null>;
  reveal: (id: string) => Promise<Revealed | null>;
  onClose: () => void;
}) {
  const storeMessages = useStore((s) => (props.streamFromStore ? (s.chat?.messages ?? EMPTY_MESSAGES) : EMPTY_MESSAGES));
  return <FindBar at={props.at} within={props.within} messages={props.streamFromStore ? storeMessages : props.messages} search={props.search} reveal={props.reveal} onClose={props.onClose} />;
});
