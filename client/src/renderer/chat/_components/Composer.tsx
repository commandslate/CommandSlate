import { ArrowUp, Paperclip, Square } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import type { ThreadRef } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { chordLabel, modifiedEnterLabel, triggered, useBindings } from "../../lib/keybindings.ts";
import { candidates, MAX_REFS, mentionAt, threadCandidates, without, type Mention, type ThreadOption, type ThreadState } from "../../lib/mention.ts";
import { leaf } from "../../lib/paths.ts";
import { PluginComposerButtons, usePluginComposer } from "../../plugins/_components/PluginComposer.tsx";
import { useBoxLine } from "../_lib/boxLine.ts";
import { runSlash } from "../../plugins/_lib/composerPoints.ts";
import type { ComposerHandle } from "../../plugins/_lib/composers.ts";
import { pluginsState, type CardTarget } from "../../plugins/_lib/plugins.ts";
import type { PluginSlash } from "../../plugins/_lib/points.ts";
import { fileOnDisk, getState, notify, pickFiles, queuedEditable, useStore, type QueuedTurn } from "../../store.ts";
import { Confirm } from "../../ui/Confirm.tsx";
import { cx } from "../../ui/cx.ts";
import { MentionList, type MentionThread, type MentionTone } from "../../ui/MentionList.tsx";
import type { StashedPrompt } from "../../../shared/bridge.ts";
import { CallButton, EndCallButton } from "../../voice/CallButton.tsx";
import { insertDictated, useDictationSession } from "../../voice/dictation.ts";
import { DictationButton } from "../../voice/DictationButton.tsx";
import { extensionOf } from "../_lib/attachments.ts";
import { draftFor, keepDraft, keepQuotes, quotesFor, useQuotes } from "../_lib/drafts.ts";
import { parseQuoted, withQuotes, type Quote } from "../_lib/quotes.ts";
import { onEdgeLine, placeOf, type Recall, type Sent } from "../_lib/recall.ts";
import { stashDraft, takeStashed, useStash } from "../_lib/stash.ts";
import { argumentAt, argumentMatches, invocation, matches, slashQueryAt, type ArgumentAt, type ArgumentOption, type SlashCommand } from "../_lib/slash.ts";
import { pickSkill, skillMatches, skillQueryAt, type SkillAt, type SkillOption } from "../_lib/skills.ts";
import { SlashList } from "./SlashList.tsx";
import styles from "./Composer.module.scss";
import { FileChips } from "./FileChips.tsx";
import { PlusChips } from "./PlusChips.tsx";
import { QuoteChips } from "./QuoteChips.tsx";
import { PlusMenu } from "./PlusMenu.tsx";
import { QueuedMessages, type QueueActions, type QueueBox } from "./QueuedMessages.tsx";
import { StashMenu } from "./StashMenu.tsx";
import { ThreadChips } from "./ThreadChips.tsx";
import { ComposerSnow } from "./ComposerSnow.tsx";

/** How each state reads in the `@` list: waiting on the operator stands out, work merged or finished reads done. */
const STATE_TONE: Record<ThreadState, MentionTone> = {
  open: "quiet",
  needsYou: "attention",
  finished: "done",
  merged: "done",
  abandoned: "quiet",
};

/** A thread as the `@` list shows it: its title, its state and, beside them, its repos and branch. */
export function mentionRow(t: ThreadOption): MentionThread {
  return { id: t.id, title: t.title, state: { label: l10n.threadRefs.state[t.state], tone: STATE_TONE[t.state] }, hint: l10n.threadRefs.hint(t.repos, t.branches) || undefined };
}

/**
 * What a message carries beside its words and files: the + menu's modes and
 * the other threads an `@` referred it to; `other` is Ctrl+Enter, which
 * mid-reply does the other of queue and steer than Enter.
 */
export type SendExtras = { research?: boolean; diagram?: boolean; other?: boolean; threadRefs?: ThreadRef[] };

/**
 * The box a message is typed into: the text, a row of controls under it, and
 * a quiet line of facts under the box.
 * Enter sends and Shift+Enter breaks the line. What is typed and not sent
 * is kept per chat. Up, in an empty box, brings back the last message sent,
 * and Up and Down then go through the ones before it, back to the empty box.
 * A chord sets the whole draft aside in the stash (`StashMenu`), and in an
 * empty box brings one back.
 * While the agent is on a turn an empty box offers Stop, and a message sent
 * then waits above the box for the turn to end, or goes into the reply
 * under way: Enter does the one the setting picks and Ctrl+Enter (Cmd+Enter
 * too) the other. In an empty box Ctrl+Enter sends the queued messages into
 * the reply. Two rebindable chords work the queue from the box: one opens
 * the newest queued message to edit, one sends the oldest into the reply.
 *
 * Where the chat takes files, the paperclip picks them, a file dragged onto
 * the box is attached, and so is a file or a picture pasted into it. They
 * sit over the text as chips and go with the next message. Where the chat
 * has the + menu it stands in for the paperclip, and what it adds, research
 * mode and diagram mode, sits as chips beside the files.
 *
 * Where the chat takes quotes, a passage cited from a reply, a diff or a
 * file sits over the box with a comment field of its own, and takes the
 * caret to the box as it lands. Quotes are kept with the draft and go in the
 * next message's text, after its words.
 *
 * Where the chat passes `threads` (a thread, a teammate's chat, the side
 * chats), typing `@` lists the workspace's other threads, searching all of
 * them as the operator types: picking one refers the next message to it, as
 * a chip beside the files, up to `MAX_REFS`. The agent is sent a pointer to
 * that thread (its state and branches), never its history. The workspace's repos
 * the thread is not on yet follow them, and picking one adds it to the
 * thread once the operator has said yes to that. A `/` at the start lists the
 * chat's slash commands, and picking one finishes its name. Past the name
 * of a command whose argument has known values, those are listed instead.
 * A `$` lists the thread's skills, and picking one finishes its name.
 *
 * In a thread's or a teammate's chat, plugins' slash commands are listed
 * after the chat's own, under the plugin's name, and their buttons sit
 * before the mic. Sending one of their commands asks its plugin, which
 * answers within a few seconds with what the box holds next, or a message to
 * send; without an answer the box stays as it was.
 *
 * It draws again only when what it is given changes, not on every push to
 * the chat above it.
 */
export const Composer = memo(function Composer(props: {
  chatKey: string;
  placeholder: string;
  onSend: (text: string, files: string[], extras?: SendExtras) => Promise<boolean>;
  /** The chat takes files with a message. */
  attach?: boolean;
  /** The chat takes quotes cited from the window's replies, diffs and files. */
  quotes?: boolean;
  /** The + menu stands in for the paperclip; `agents` offers Claude Code's agents in it. */
  plus?: { agents: boolean };
  /** The operator's messages in this chat, for Up and Down to go through. */
  recall?: Recall;
  /** The agent is on a turn. */
  working?: boolean;
  /** Stops that turn. Absent where a chat cannot be stopped. */
  onStop?: () => void;
  /** Messages waiting for the turn to end. */
  queued?: QueuedTurn[];
  onUnqueue?: (index: number) => void;
  queueActions?: QueueActions;
  /** The folders an `@` offers, and what picking one does once the operator has said yes to it. Absent where a chat has no repos to add. */
  repos?: string[];
  onAddRepo?: (folder: string) => void;
  /** The other threads an `@` offers to refer a message to. Absent where a chat takes no such reference. */
  threads?: ThreadOption[];
  /** The slash commands a `/` at the start offers. Absent where a chat takes none. */
  commands?: SlashCommand[];
  /** The values a command's argument can take: models after `/model `. */
  argumentOptions?: (command: SlashCommand, index: number) => ArgumentOption[];
  /** The skills a `$` offers. Absent where a chat has none to offer. */
  skills?: SkillOption[];
  /** The operator typed into the box: a sleeping chat starts waking ahead of Send. */
  onTyping?: () => void;
  /** False where a change of chat leaves the caret alone: a box beside the thread's own, which keeps it. */
  takesCaret?: boolean;
  /** The thread or teammate the chat is on, as plugins name it: their commands and buttons come with it. */
  pluginTarget?: CardTarget;
  /** The thread a voice call from this box is on. Absent where a chat is no thread's own: a teammate's, a side chat. */
  callThread?: string;
  /** The chat's chips on the row of controls: the model, the account. */
  foot?: ReactNode;
  /** A quiet line under the box, for what need not crowd it: a thread's repos, its computer and its state. */
  under?: ReactNode;
}) {
  // The thread's box has a strip under it; a panel's box beside it ends on the same line.
  const boxLine = useBoxLine(props.under !== undefined);
  const { chatKey } = props;
  const [text, setText] = useState(() => draftFor(chatKey));
  const [files, setFiles] = useState<string[]>([]);
  const held = useQuotes(chatKey);
  const quotes = props.quotes ? held : [];
  /** Research mode and diagram mode stay on across messages until each is switched off. */
  const [research, setResearch] = useState(false);
  const [diagram, setDiagram] = useState(false);
  /** The other threads the next message refers to, in the order picked. */
  const [refs, setRefs] = useState<ThreadRef[]>([]);
  const [sending, setSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [mention, setMention] = useState<Mention | null>(null);
  /** The repo picked from the `@` list, while the operator is asked whether it goes onto the thread. */
  const [adding, setAdding] = useState<string | null>(null);
  /** The command name being typed after a leading slash, while its list is open. */
  const [slash, setSlash] = useState<string | null>(null);
  /** The command argument the caret is in, while it has values to offer. */
  const [argument, setArgument] = useState<ArgumentAt | null>(null);
  /** The skill name being typed after a `$`, while its list is open. */
  const [skill, setSkill] = useState<SkillAt | null>(null);
  const [highlight, setHighlight] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const queueBox = useRef<QueueBox>(null);
  const platform = useStore((s) => s.machine?.platform);
  /** The box's text drawn again at its width, which sizes it. */
  const mirror = useRef<HTMLDivElement>(null);
  /** The sent message the box shows, while Up and Down go through them. */
  const recalled = useRef<Sent | null>(null);
  const stashed = useStash();
  const [stashRequests, setStashRequests] = useState(0);
  const stashing = useRef(false);
  const stashChord = chordLabel(useBindings().chords.stashPrompt, platform);
  /** Where the caret goes once a mention has been taken out of the text. */
  const caret = useRef<number | null>(null);

  // Another chat brings its own draft, and takes the caret.
  useEffect(() => {
    setText(draftFor(chatKey));
    setFiles([]);
    setResearch(false);
    setDiagram(false);
    setRefs([]);
    setMention(null);
    setAdding(null);
    setSlash(null);
    setArgument(null);
    setSkill(null);
    recalled.current = null;
    if (props.takesCaret !== false) area.current?.focus();
  }, [chatKey]);

  useLayoutEffect(() => {
    if (caret.current !== null) {
      area.current?.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
  }, [text]);

  /** What the box holds now, for an answer that lands later: a plugin's, a page of older messages, the stash's. */
  const current = useRef({ chatKey, text });
  current.current = { chatKey, text };

  const type = (next: string) => {
    current.current = { chatKey, text: next };
    setText(next);
    keepDraft(chatKey, next);
  };

  /** What a plugin this box invoked may do with it (cs.composer); always this render's. */
  const handle: ComposerHandle = {
    chatKey: () => current.current.chatKey,
    target: () => props.pluginTarget,
    insert: (words) => {
      const had = current.current.text;
      const start = area.current?.selectionStart ?? had.length;
      const end = area.current?.selectionEnd ?? had.length;
      caret.current = start + words.length;
      type(had.slice(0, start) + words + had.slice(end));
    },
    replace: (words) => {
      caret.current = words.length;
      type(words);
    },
    send: (words) => (words === undefined ? send() : props.onSend(words, [])),
  };
  const live = useRef(handle);
  live.current = handle;
  const plugins = usePluginComposer(props.pluginTarget, props.commands, handle);
  /** The chat's slash commands, then the plugins'. */
  const chatCommands = plugins.commands;
  /** The plugin command waiting on its plugin's answer. */
  const [asking, setAsking] = useState<string | null>(null);

  /**
   * Runs a plugin's command typed as [line]. Its answer lands only while the
   * box still holds that line on this chat; a refusal or no answer leaves the
   * box as it was and says so.
   */
  const runPluginSlash = async (entry: PluginSlash, args: string, line: string) => {
    if (!props.pluginTarget || asking !== null) return;
    const asked = chatKey;
    const name = entry.command.name;
    setAsking(name);
    setSlash(null);
    setArgument(null);
    try {
      const answer = await runSlash(pluginsState(), entry, args, props.pluginTarget, plugins.composer);
      const now = current.current;
      // The operator moved on, or the plugin wrote in the box itself.
      if (now.chatKey !== asked || now.text !== line) return;
      if (answer.op === "send") {
        live.current.replace("");
        if (!(await live.current.send(answer.text))) live.current.replace(answer.text);
      } else live.current.replace(answer.op === "none" ? "" : answer.text);
    } catch (e) {
      notify("warning", [l10n.plugins.points.slashFailed(name, e instanceof Error ? e.message : String(e))]);
    } finally {
      setAsking(null);
    }
  };

  const dictation = useDictationSession();
  /** A transcript lands where the caret is, and the box takes the focus back. */
  const dictated = (transcript: string) => {
    const field = area.current;
    const at = insertDictated(text, field?.selectionStart ?? text.length, field?.selectionEnd ?? text.length, transcript);
    caret.current = at.caret;
    type(at.text);
    field?.focus();
  };

  // Words another panel starts a message with go after what is typed, and take the caret.
  const refill = useStore((s) => s.refill);
  const refilled = useRef(refill?.n ?? 0);
  useEffect(() => {
    if (!refill || refill.chatKey !== chatKey || refill.n === refilled.current) return;
    refilled.current = refill.n;
    const typedSoFar = draftFor(chatKey);
    // A rewound message comes back whole, in place of what was typed.
    if (refill.replace) setFiles(refill.files ?? []);
    else if (refill.files && props.attach) add(refill.files);
    // Files alone leave the words and the caret as they are.
    if (!refill.replace && !refill.text) return;
    // Its quotes come back as chips, out of the text they were sent in.
    const back = refill.replace && props.quotes ? parseQuoted(refill.text) : null;
    if (back) keepQuotes(chatKey, back.quotes);
    const next = back ? back.text : refill.replace ? refill.text : typedSoFar && !/\s$/.test(typedSoFar) ? `${typedSoFar} ${refill.text}` : typedSoFar + refill.text;
    caret.current = next.length;
    type(next);
    area.current?.focus();
  }, [refill, chatKey]);

  const mentions = props.onAddRepo !== undefined || props.threads !== undefined;
  /** The message refers to as many threads as it can: the list says so and offers no more. */
  const refsFull = refs.length >= MAX_REFS;
  /** The threads come before the repos in the list, and in the keys' order. */
  const offeredThreads = mention && props.threads && !refsFull ? threadCandidates(props.threads, refs.map((r) => r.threadId), mention.query) : [];
  const offered = mention && props.onAddRepo ? candidates(props.repos ?? [], [], mention.query) : [];
  const mentioned = offered.length + offeredThreads.length;

  const commands = slash === null ? [] : matches(slash, chatCommands ?? []);
  const values = argument && props.argumentOptions ? argumentMatches(argument.query, props.argumentOptions(argument.command, argument.index)) : [];
  const skilled = skill === null ? [] : skillMatches(skill.query, props.skills ?? []);
  /** What the list over the box holds: command names, skills, else an argument's values. */
  const listed = slash !== null ? commands.length : skill !== null ? skilled.length : values.length;

  const typed = (next: string, at: number) => {
    type(next);
    if (next.trim()) props.onTyping?.();
    setMention(mentions ? mentionAt(next, at) : null);
    const naming = chatCommands ? slashQueryAt(next, at) : null;
    setSlash(naming);
    const skillNaming = naming === null && props.skills?.length ? skillQueryAt(next, at) : null;
    setSkill(skillNaming);
    setArgument(chatCommands && naming === null && skillNaming === null ? argumentAt(next, at, chatCommands) : null);
    setHighlight(0);
  };

  // The name is finished and the caret goes past the space after it.
  const pickSkillAt = (picked: SkillOption) => {
    if (!skill) return;
    const next = pickSkill(text, skill, picked);
    caret.current = next.caret;
    type(next.text);
    setSkill(null);
    setHighlight(0);
  };

  // The name is finished and the caret sits where its argument goes.
  const pickCommand = (command: SlashCommand) => {
    const rest = text.replace(/^\/\S*\s?/, "");
    // A plugin's command that takes nothing runs as it is picked.
    const entry = command.kind === "mod" && !command.hint && !rest.trim() ? plugins.entry(command.name) : undefined;
    if (entry) {
      const line = `/${command.name}`;
      type(line);
      setHighlight(0);
      return void runPluginSlash(entry, "", line);
    }
    const next = `/${command.name} ${rest}`;
    const at = command.name.length + 2;
    caret.current = at;
    type(next);
    setSlash(null);
    setArgument(chatCommands ? argumentAt(next, at, chatCommands) : null);
    setHighlight(0);
  };

  // The value takes the place of what was typed of it.
  const pickValue = (option: ArgumentOption) => {
    if (!argument) return;
    const end = argument.start + argument.query.length;
    const next = `${text.slice(0, argument.start)}${option.value} ${text.slice(end).trimStart()}`;
    const at = argument.start + option.value.length + 1;
    caret.current = at;
    type(next);
    setArgument(chatCommands ? argumentAt(next, at, chatCommands) : null);
    setHighlight(0);
  };

  // The `@word` leaves the message, and the repo goes onto the thread only once the operator says so.
  const addRepo = (folder: string) => {
    if (!mention) return;
    const next = without(text, mention);
    caret.current = next.caret;
    type(next.text);
    setMention(null);
    setAdding(folder);
  };

  // The thread becomes a chip on the next message and the `@word` leaves it.
  const addThread = (thread: ThreadOption) => {
    if (!mention) return;
    const next = without(text, mention);
    caret.current = next.caret;
    type(next.text);
    setMention(null);
    setRefs((have) => (have.length >= MAX_REFS || have.some((r) => r.threadId === thread.id) ? have : [...have, { threadId: thread.id, title: thread.title }]));
  };

  /** The row the keys or a click picked: a thread, else one of the repos after them. */
  const pickMention = (index: number) => {
    const thread = offeredThreads[index];
    if (thread) return addThread(thread);
    const folder = offered[index - offeredThreads.length];
    if (folder !== undefined) addRepo(folder);
  };

  const empty = !text.trim() && files.length === 0 && quotes.length === 0;
  const chipped = research || diagram || refs.length > 0;

  // A quote cited from elsewhere in the window brings the caret to the box, ready for what to say about it.
  const quoteCount = useRef(quotes.length);
  useEffect(() => {
    if (quotes.length > quoteCount.current) area.current?.focus();
    quoteCount.current = quotes.length;
  }, [quotes.length]);

  /** What a click on Send does mid-reply: as Enter, by the setting, where the chat takes these words into the reply. */
  const steerable = !!props.working && !!props.queueActions?.canSendNow && !text.trimStart().startsWith("/");
  const interrupts = props.queueActions?.sendNowMode === "interrupt";
  const blocked = props.queueActions?.canSendNow ? null : props.queueActions?.sendNowBlocked;
  const sendTitle = !props.working
    ? l10n.send
    : !steerable
      ? blocked
        ? l10n.queueMessageBlocked(blocked)
        : l10n.queueMessage
      : props.queueActions?.steers
        ? l10n.steerMessage(modifiedEnterLabel(platform), interrupts)
        : l10n.queueMessageOrSteer(modifiedEnterLabel(platform), interrupts);

  const send = async (other = false): Promise<boolean> => {
    if (empty || sending || asking !== null) return false;
    // A plugin's command goes to its plugin, not the agent; what is attached stays for the next message.
    const asked = props.pluginTarget ? invocation(text) : null;
    const entry = asked ? plugins.entry(asked.name) : undefined;
    if (asked && entry) {
      void runPluginSlash(entry, asked.args, text);
      return true;
    }
    setSending(true);
    const modes = props.plus ? { research, diagram } : undefined;
    const extras = refs.length > 0 ? { ...modes, threadRefs: refs } : modes;
    const sent = await props.onSend(withQuotes(text, quotes), files, other ? { ...extras, other } : extras);
    setSending(false);
    // A refused message stays in the box, to be changed and sent again.
    if (sent) {
      type("");
      setFiles([]);
      if (quotes.length > 0) keepQuotes(chatKey, []);
      setRefs([]);
      // The list over the box goes with the command it was naming.
      setSlash(null);
      setArgument(null);
      setSkill(null);
    }
    return sent;
  };

  /** Whether the box shows the message last recalled, as it was sent. */
  const recalling = () => recalled.current !== null && current.current.text === recalled.current.text;

  /** Shows a sent message, or with null the empty box the going back began from. */
  const show = (sent: Sent | null) => {
    recalled.current = sent;
    caret.current = sent?.text.length ?? 0;
    type(sent?.text ?? "");
  };

  /** Up: the message before the one shown, reading older pages for it where there are any. */
  const recallOlder = async () => {
    const { recall } = props;
    if (!recall) return;
    const from = recalling() ? recalled.current : null;
    const box = current.current;
    for (let held = -1; ; ) {
      const sent = recall.sent();
      const at = from ? placeOf(sent, from) : sent.length;
      if (at > 0) return show(sent[at - 1]!);
      // The chat's start, or a page that brought nothing.
      if (!recall.older || sent.length === held) return;
      held = sent.length;
      await recall.older();
      // The operator went on while the page was read.
      if (current.current.chatKey !== box.chatKey || current.current.text !== box.text) return;
    }
  };

  /** Down: the message after the one shown, and after the last the empty box. */
  const recallNewer = () => {
    const sent = props.recall?.sent() ?? [];
    const at = placeOf(sent, recalled.current!);
    show(at < 0 ? null : (sent[at + 1] ?? null));
  };

  const holds = !empty || refs.length > 0;

  /** Sets what the box holds aside. False when it was not, which is said, or when the operator went to another chat meanwhile. */
  const stash = async (): Promise<boolean> => {
    if (!holds || sending || asking !== null || stashing.current) return false;
    stashing.current = true;
    try {
      const { workspaceDir, threads } = getState();
      const from = threads.find((t) => t.id === chatKey)?.title;
      const kept = await stashDraft({ text, files, quotes: quotes.map(({ id: _id, ...quote }) => quote), refs, research, diagram, workspaceDir: workspaceDir ?? undefined, from: from ?? undefined });
      if (!kept) return false;
      // What was typed or picked while it was written stays; a draft left for another chat is emptied where it is kept.
      if (current.current.chatKey !== chatKey) {
        if (draftFor(chatKey) === text) keepDraft(chatKey, "");
        keepQuotes(chatKey, []);
        return false;
      }
      if (current.current.text === text) type("");
      setFiles((have) => have.filter((file) => !files.includes(file)));
      setRefs((have) => have.filter((ref) => !refs.includes(ref)));
      if (quotes.length > 0) keepQuotes(chatKey, quotesFor(chatKey).filter((quote) => !quotes.some((each) => each.id === quote.id)));
      setResearch(false);
      setDiagram(false);
      setMention(null);
      setSlash(null);
      setArgument(null);
      setSkill(null);
      return true;
    } finally {
      stashing.current = false;
    }
  };

  /** Why this box cannot hold all of [prompt]: part of it would be lost, so it stays in the stash. */
  const refuses = (prompt: StashedPrompt): string | null => {
    if (prompt.files.length > 0 && !props.attach) return l10n.stash.noFiles;
    if (prompt.quotes.length > 0 && !props.quotes) return l10n.stash.noQuotes;
    if (prompt.refs.length > 0 && (!props.threads || prompt.workspaceDir !== getState().workspaceDir)) return l10n.stash.noThreads;
    return null;
  };

  /**
   * Puts [prompt] in the box. What the box held is stashed first, and
   * [prompt] leaves the stash last, so at every step both are somewhere.
   */
  const restore = async (prompt: StashedPrompt) => {
    if (refuses(prompt) !== null || (holds && !(await stash()))) return;
    // Words typed while the draft was being stashed stay, ahead of the prompt's.
    const typedSoFar = current.current.text;
    const next = typedSoFar ? `${typedSoFar}\n${prompt.text}` : prompt.text;
    recalled.current = null;
    caret.current = next.length;
    type(next);
    add(prompt.files);
    setRefs((have) => [...have, ...prompt.refs.filter((ref) => !have.some((each) => each.threadId === ref.threadId))]);
    if (prompt.quotes.length > 0) keepQuotes(chatKey, [...quotesFor(chatKey), ...(prompt.quotes as Quote[])]);
    if (props.plus) {
      setResearch(prompt.research === true);
      setDiagram(prompt.diagram === true);
    }
    area.current?.focus();
    await takeStashed(prompt);
  };

  // A file attached twice is one file.
  const add = (paths: string[]) => setFiles((have) => [...have, ...paths.filter((path) => !have.includes(path))]);

  const addAll = async (list: File[]) => {
    const paths = await Promise.all(list.map((file) => fileOnDisk(file, extensionOf(file.type))));
    add(paths.filter((path): path is string => path !== null));
  };

  const browse = async () => {
    add(await pickFiles({ message: l10n.attachFilesMessage, prompt: l10n.attachFilesPrompt }));
    area.current?.focus();
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (!props.attach || pasted.length === 0) return;
    // The files are the paste; their names are not typed into the box as well.
    e.preventDefault();
    void addAll(pasted);
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!props.attach) return;
    e.preventDefault();
    setDragOver(false);
    void addAll([...e.dataTransfer.files]);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!props.attach || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragOver(true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // The queue's chords come first, and take the key only when the queue has a message for them: otherwise it means what it always did.
    if (!e.nativeEvent.isComposing && triggered("editLatestQueued", e) && queueBox.current?.editLatest()) return e.preventDefault();
    if (!e.nativeEvent.isComposing && triggered("steerOldestQueued", e) && props.queueActions?.canSendNow && props.queueActions.onSendNow) {
      const oldest = (props.queued ?? []).findIndex(queuedEditable);
      if (oldest >= 0) {
        e.preventDefault();
        return props.queueActions.onSendNow(oldest);
      }
    }
    if (!e.nativeEvent.isComposing && triggered("stashPrompt", e)) {
      e.preventDefault();
      if (holds) return void stash();
      // One comes straight back; of several, or one this box cannot take, the list says which.
      if (stashed.length === 1 && refuses(stashed[0]!) === null) return void restore(stashed[0]!);
      return setStashRequests((n) => n + 1);
    }
    if (skill !== null && skilled.length > 0) {
      if (e.key === "Escape") return setSkill(null);
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        return setHighlight((highlight + (e.key === "ArrowDown" ? 1 : -1) + listed) % listed);
      }
      const at = skilled[highlight];
      if (at && !e.nativeEvent.isComposing && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey))) {
        e.preventDefault();
        return pickSkillAt(at);
      }
    }
    if (slash !== null || values.length > 0) {
      if (e.key === "Escape") return setSlash(null), setArgument(null);
      if (listed > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        return setHighlight((highlight + (e.key === "ArrowDown" ? 1 : -1) + listed) % listed);
      }
    }
    if (slash === null && argument && values.length > 0) {
      const at = values[highlight];
      // Enter finishes a value half typed; with none typed, or one typed in full, it sends.
      const partial = argument.query !== "" && at !== undefined && at.value.toLowerCase() !== argument.query.toLowerCase();
      if (at && !e.nativeEvent.isComposing && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && partial))) {
        e.preventDefault();
        return pickValue(at);
      }
    }
    if (slash !== null) {
      const at = commands[highlight];
      // Enter on a name typed in full sends it; Tab always completes.
      const whole = at !== undefined && [at.name, ...at.aliases].some((name) => name.toLowerCase() === slash);
      if (at && !e.nativeEvent.isComposing && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && !whole))) {
        e.preventDefault();
        return pickCommand(at);
      }
    }
    if (mention) {
      if (e.key === "Escape") return setMention(null);
      if (mentioned > 0 && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        return setHighlight((highlight + (e.key === "ArrowDown" ? 1 : -1) + mentioned) % mentioned);
      }
      if (highlight < mentioned && (e.key === "Enter" || e.key === "Tab") && !e.nativeEvent.isComposing) {
        e.preventDefault();
        return pickMention(highlight);
      }
    }
    // Enter while an input method is composing picks a candidate; it does not send.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      // Ctrl+Enter in an empty box sends what is queued into the reply; with words typed it does the other of queue and steer than Enter.
      const other = e.ctrlKey || e.metaKey;
      if (other && empty && props.queueActions?.canSendNow) props.queueActions.onSendAllNow?.();
      else void send(other);
    }
    // Up and Down go through the sent messages from an empty box, or from one unchanged since it was recalled, and only where the caret has no line left to move to.
    const plain = !e.nativeEvent.isComposing && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
    const at = e.currentTarget.selectionStart;
    if (!plain || at !== e.currentTarget.selectionEnd || !props.recall) return;
    if (e.key === "ArrowUp" && (text === "" || recalling()) && onEdgeLine(mirror.current, text, at, "first")) {
      e.preventDefault();
      void recallOlder();
    }
    if (e.key === "ArrowDown" && text !== "" && recalling() && onEdgeLine(mirror.current, text, at, "last")) {
      e.preventDefault();
      recallNewer();
    }
  };

  const sendButton = (
    <button className={styles.send} title={sendTitle} aria-label={l10n.send} disabled={empty || sending || asking !== null} data-action="send" onClick={() => void send()}>
      <ArrowUp size={16} />
    </button>
  );
  return (
    <div className={styles.band}>
      <div className={styles.column}>
        <QueuedMessages ref={queueBox} messages={props.queued ?? []} onRemove={(index) => props.onUnqueue?.(index)} onEditEnd={() => area.current?.focus()} {...props.queueActions} />
        <div className={styles.box} ref={boxLine} data-part="composer-box" data-drag-over={dragOver} onDragOver={onDragOver} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
          {/* Keyed by the chat, so a new thread's snow does not fade out over the thread opened after it. */}
          <ComposerSnow key={props.chatKey} />
          {slash !== null && (
            <SlashList
              rows={commands.map((c) => ({ id: c.name, name: `/${c.name}`, hint: c.hint, description: c.description, source: c.source }))}
              highlight={highlight}
              onHighlight={setHighlight}
              onPick={(index) => pickCommand(commands[index]!)}
            />
          )}
          {skill !== null && skilled.length > 0 && (
            <SlashList
              label={l10n.composerSkills}
              rows={skilled.map((s) => ({ id: s.name, name: `$${s.name}`, description: s.description, source: s.origin }))}
              highlight={highlight}
              onHighlight={setHighlight}
              onPick={(index) => pickSkillAt(skilled[index]!)}
            />
          )}
          {slash === null && skill === null && values.length > 0 && (
            <SlashList
              rows={values.map((v) => ({ id: v.value, name: v.value, hint: v.label === v.value ? undefined : v.label, description: v.description }))}
              highlight={highlight}
              onHighlight={setHighlight}
              onPick={(index) => pickValue(values[index]!)}
            />
          )}
          {mention && (
            <MentionList
              above
              folders={offered}
              threads={offeredThreads.map(mentionRow)}
              note={props.threads && refsFull ? l10n.threadRefs.full(MAX_REFS) : undefined}
              highlight={highlight}
              none={!props.threads ? l10n.composerNoRepos : props.onAddRepo ? l10n.composerNoMentions : l10n.threadRefs.none}
              onHighlight={setHighlight}
              onPick={addRepo}
              onPickThread={(id) => pickMention(offeredThreads.findIndex((t) => t.id === id))}
            />
          )}
          {quotes.length > 0 && (
            <div className={styles.quotes}>
              <QuoteChips
                quotes={quotes}
                onComment={(id, comment) => keepQuotes(chatKey, quotes.map((quote) => (quote.id === id ? { ...quote, comment } : quote)))}
                onRemove={(id) => {
                  keepQuotes(chatKey, quotes.filter((quote) => quote.id !== id));
                  area.current?.focus();
                }}
                onDone={() => area.current?.focus()}
              />
            </div>
          )}
          {(chipped || files.length > 0) && (
            <div className={styles.files}>
              <PlusChips research={research} onResearchOff={() => setResearch(false)} diagram={diagram} onDiagramOff={() => setDiagram(false)} />
              <ThreadChips refs={refs} onRemove={(index) => setRefs(refs.filter((_, i) => i !== index))} />
              <FileChips files={files} thumbnails onRemove={(index) => setFiles(files.filter((_, i) => i !== index))} />
            </div>
          )}
          {asking !== null && (
            <div className={styles.pluginWait} role="status">
              {l10n.plugins.points.slashWaiting(asking)}
            </div>
          )}
          <div className={styles.field}>
            <div className={styles.mirror} aria-hidden ref={mirror}>
              {/* A last empty line still takes its height. */}
              {`${text}​`}
            </div>
            <textarea
              ref={area}
              className={styles.input}
              rows={1}
              placeholder={props.placeholder}
              value={text}
              data-action="compose"
              onChange={(e) => typed(e.target.value, e.target.selectionStart)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              onBlur={() => (setMention(null), setSlash(null), setArgument(null), setSkill(null))}
            />
          </div>
          <div className={styles.controls}>
            {props.attach && props.plus && (
              <PlusMenu
                onFiles={() => void browse()}
                research={research}
                onResearch={setResearch}
                diagram={diagram}
                onDiagram={setDiagram}
                agents={props.plus.agents}
              />
            )}
            {props.attach && !props.plus && (
              <button className={styles.attach} title={l10n.attachFiles} data-action="attach" onClick={() => void browse()}>
                <Paperclip size={16} />
              </button>
            )}
            <div className={styles.foot}>{props.foot}</div>
            <div className={styles.tools}>
              {props.pluginTarget && (
                <PluginComposerButtons
                  buttons={plugins.buttons}
                  target={props.pluginTarget}
                  composer={plugins.composer}
                  draft={() => current.current.text}
                  className={styles.pluginButtons}
                  buttonClassName={styles.pluginButton}
                />
              )}
              <StashMenu
                prompts={stashed}
                canStash={holds && !sending && asking === null}
                chord={stashChord}
                refuses={refuses}
                onStash={() => void stash().then(() => area.current?.focus())}
                onRestore={(prompt) => void restore(prompt)}
                onRemove={(prompt) => window.commandslate.unstashPrompt(prompt.id, true)}
                openRequests={stashRequests}
              />
              {/* Stop holds Send's place while the agent works, so Talk stands before the mic. */}
              {props.callThread && props.working && props.onStop && empty && <CallButton threadId={props.callThread} fallback={null} />}
              <DictationButton session={dictation} onTranscript={dictated} />
              {props.callThread && <EndCallButton threadId={props.callThread} />}
            </div>
            {props.working && props.onStop && empty ? (
              <button className={cx(styles.send, styles.stop)} title={l10n.stopTurn} aria-label={l10n.stopTurn} data-action="stop" onClick={props.onStop}>
                <Square size={12} fill="currentColor" />
              </button>
            ) : empty && props.callThread && !sending && asking === null ? (
              // With nothing to send, the slot is the way into a voice call.
              <CallButton threadId={props.callThread} fallback={sendButton} />
            ) : (
              sendButton
            )}
          </div>
        </div>
        <div className={styles.under}>{props.under}</div>
      </div>
      {adding !== null && (
        <Confirm
          autoFocus
          title={l10n.composerAddRepoTitle(leaf(adding))}
          body={l10n.composerAddRepoBody(leaf(adding))}
          action={l10n.composerAddRepo}
          // The add reports its own failure in the chat, so the question does not wait on it.
          onConfirm={async () => props.onAddRepo?.(adding)}
          // Either answer hands the caret back to the box.
          onClose={() => (setAdding(null), area.current?.focus())}
        />
      )}
    </div>
  );
});
