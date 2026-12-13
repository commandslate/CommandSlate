import { ArrowUp, Paperclip, Square } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type CSSProperties, type DragEvent, type KeyboardEvent, type ReactNode } from "react";

import type { ThreadRef } from "../../../engine/wire.ts";
import { l10n } from "../../l10n.ts";
import { modifiedEnterLabel, triggered } from "../../lib/keybindings.ts";
import { candidates, MAX_REFS, mentionAt, threadCandidates, without, type Mention, type ThreadOption, type ThreadState } from "../../lib/mention.ts";
import { leaf } from "../../lib/paths.ts";
import { PluginComposerButtons, usePluginComposer } from "../../plugins/_components/PluginComposer.tsx";
import { runSlash } from "../../plugins/_lib/composerPoints.ts";
import type { ComposerHandle } from "../../plugins/_lib/composers.ts";
import { pluginsState, type CardTarget } from "../../plugins/_lib/plugins.ts";
import type { PluginSlash } from "../../plugins/_lib/points.ts";
import { fileOnDisk, notify, pickFiles, queuedEditable, useStore, type QueuedTurn } from "../../store.ts";
import { Confirm } from "../../ui/Confirm.tsx";
import { MentionList, type MentionThread, type MentionTone } from "../../ui/MentionList.tsx";
import { insertDictated, useDictationBusy, useDictationSession } from "../../voice/dictation.ts";
import { DictationButton, MicrophoneMenuButton } from "../../voice/DictationButton.tsx";
import { extensionOf } from "../_lib/attachments.ts";
import { draftFor, keepDraft, keepQuotes, useQuotes } from "../_lib/drafts.ts";
import { parseQuoted, withQuotes } from "../_lib/quotes.ts";
import { argumentAt, argumentMatches, invocation, matches, slashQueryAt, type ArgumentAt, type ArgumentOption, type SlashCommand } from "../_lib/slash.ts";
import { pickSkill, skillMatches, skillQueryAt, type SkillAt, type SkillOption } from "../_lib/skills.ts";
import { SlashList } from "./SlashList.tsx";
import styles from "./Composer.module.scss";
import { FileChips } from "./FileChips.tsx";
import { PlusChips } from "./PlusChips.tsx";
import { QuoteChips } from "./QuoteChips.tsx";
import { PlusMenu } from "./PlusMenu.tsx";
import { QueuedMessages, type QueueActions, type QueueBox } from "./QueuedMessages.tsx";
import { ThreadChips } from "./ThreadChips.tsx";

/** One row of the box: a line of text and its padding. */
const ROW_HEIGHT = 30;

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
 * The box a message is typed into, with a line of facts under it.
 * Enter sends and Shift+Enter breaks the line. What is typed and not sent
 * is kept per chat. Up, in an empty box, brings back the last message sent.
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
  /** The operator's last message in this chat, for Up to recall. */
  lastSent?: string;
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
  foot?: ReactNode;
  /** A quiet line under the foot, for what need not crowd it: the computer a thread runs on. */
  under?: ReactNode;
}) {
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
  /** The text has outgrown the row: it stays so until the box is emptied. */
  const [roomy, setRoomy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const queueBox = useRef<QueueBox>(null);
  const platform = useStore((s) => s.machine?.platform);
  /** The text laid out unseen under the field, which is as tall as it is. */
  const mirror = useRef<HTMLDivElement>(null);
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
    if (props.takesCaret !== false) area.current?.focus();
  }, [chatKey]);

  // The box grows with what is typed, up to its cap.
  useLayoutEffect(() => {
    if (caret.current !== null) {
      area.current?.setSelectionRange(caret.current, caret.current);
      caret.current = null;
    }
    // An emptied box goes back to one row; a second line, or a first one too long for the row, opens it.
    if (text === "") setRoomy(false);
    else if (!roomy && (text.includes("\n") || (mirror.current?.offsetHeight ?? 0) > ROW_HEIGHT * 1.5)) setRoomy(true);
  }, [text]);

  const type = (next: string) => {
    setText(next);
    keepDraft(chatKey, next);
  };

  /** What the box holds now, for a plugin's answer that lands later. */
  const current = useRef({ chatKey, text });
  current.current = { chatKey, text };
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
  const dictating = useDictationBusy(dictation);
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
    if (e.key === "ArrowUp" && text === "" && props.lastSent) {
      e.preventDefault();
      type(props.lastSent);
    }
  };

  return (
    <div className={styles.band}>
      <div className={styles.column}>
        <QueuedMessages ref={queueBox} messages={props.queued ?? []} onRemove={(index) => props.onUnqueue?.(index)} onEditEnd={() => area.current?.focus()} {...props.queueActions} />
        <div className={styles.box} data-drag-over={dragOver} onDragOver={onDragOver} onDragLeave={() => setDragOver(false)} onDrop={onDrop}>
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
          {/* One layout at rest and open: the field grows up and across, and the buttons stay on the bottom edge, so the caret never moves. */}
          <div
            className={styles.line}
            data-open={roomy || chipped || files.length > 0 || quotes.length > 0}
            data-attach={props.attach ?? false}
            data-dictating={dictating}
            style={plugins.buttons.length > 0 ? ({ "--plugins": `${plugins.buttons.length * 30}px` } as CSSProperties) : undefined}
          >
            <div className={styles.field}>
              <div className={styles.mirror} ref={mirror} aria-hidden>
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
            {props.attach && props.plus && (
              <PlusMenu
                className={styles.plus}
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
            <div className={styles.voice}>
              <DictationButton session={dictation} onTranscript={dictated} />
              <MicrophoneMenuButton />
            </div>
            {props.working && props.onStop && empty ? (
              <button className={styles.stop} title={l10n.stopTurn} data-action="stop" onClick={props.onStop}>
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button className={styles.send} title={sendTitle} disabled={empty || sending || asking !== null} data-action="send" onClick={() => void send()}>
                <ArrowUp size={17} />
              </button>
            )}
          </div>
        </div>
        <div className={styles.foot}>{props.foot}</div>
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
