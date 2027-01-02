// The open thread's chat as the engine pushes it (tchat2). The first read is
// the newest few turns; each `threadChatUpdate` after it carries only what
// moved, and older turns come in pages as the operator scrolls up. These
// fold each into the chat the store holds, keeping every object that did not
// change so the timeline draws only what moved.

import type {
  ChatMessage,
  ChatSubAgent,
  ChatTurnEnd,
  ThreadChatReply,
  ThreadChatUpdateReply,
} from "../../../engine/wire.ts";
import { steady } from "../../lib/steady.ts";
import type { Chat } from "../../store.ts";

/** Where the chat stands with the engine's projection of it. */
export type ChatSync = {
  /** The projection the versions count in; a new one means a full read. */
  epoch: number;
  version: number;
  /** The oldest message held, for the page before it. */
  cursor?: string;
};

/** The keys beside the messages an update carries only when they moved, null when they went. */
const META = [
  "live",
  "working",
  "waking",
  "approvals",
  "turns",
  "turnCount",
  "turnOutputTokens",
  "usageLimit",
  "subAgents",
  "workflowRuns",
  "question",
  "rewind",
  "slashCommands",
  "repoRequest",
  "goal",
  "queued",
  "notices",
  "backgroundWork",
  "backgroundTasks",
  "watching",
  "builds",
  "threadContext",
] as const;

/** A whole read (`threadChat`, or a full `threadChatUpdate`) as the store's chat. */
export function chatOf(threadId: string, reply: ThreadChatReply | ThreadChatUpdateReply, provider?: string): Chat {
  const r = reply as ThreadChatReply;
  const chat: Chat = {
    threadId,
    provider: r.provider ?? provider ?? "",
    live: r.live ?? false,
    working: r.working ?? false,
    more: r.more ?? false,
    messages: r.messages,
  };
  for (const key of META) {
    if (key === "live" || key === "working") continue;
    const v = (r as Record<string, unknown>)[key];
    if (v !== undefined && v !== null) (chat as Record<string, unknown>)[key] = v;
  }
  if (typeof r.epoch === "number" && typeof r.version === "number") chat.sync = { epoch: r.epoch, version: r.version, cursor: r.cursor };
  return chat;
}

/**
 * [held] with [moved] folded in: a message it has is replaced where it is,
 * a new one goes on the end, [removed] ones go. A message the delta puts
 * before one [held] has but that [held] lacks lies in an older page it never
 * loaded, so it is left for that page to bring.
 */
export function mergeMessages(held: ChatMessage[], moved: ChatMessage[], removed: readonly string[] = []): ChatMessage[] {
  if (!moved.length && !removed.length) return held;
  const gone = new Set(removed);
  const at = indexOf(held);
  let lastKnown = -1;
  moved.forEach((m, i) => {
    if (at.has(m.id)) lastKnown = i;
  });
  const out = held.slice();
  // What is new, once each (its latest copy), in the order it came.
  const tail = new Map<string, ChatMessage>();
  let same = !gone.size;
  moved.forEach((m, i) => {
    const was = at.get(m.id);
    // A message sent again saying what it said keeps the object held.
    if (was !== undefined) same = (out[was] = steady(out[was], m)) === held[was] && same;
    else if (i > lastKnown && !gone.has(m.id)) tail.set(m.id, m);
  });
  // Nothing it brought is news: the list held, so nothing below draws again.
  if (same && !tail.size) return held;
  if (gone.size) return out.filter((m) => !gone.has(m.id)).concat([...tail.values()]);
  // Nothing went, so every held message keeps its place: the index carries on to the merged list.
  for (const m of tail.values()) {
    at.set(m.id, out.length);
    out.push(m);
  }
  indexes.delete(held);
  indexes.set(out, at);
  return out;
}

/**
 * Where each message of a held list is, by id. A push merges into the list
 * the last one made, so the index is handed on from list to list rather
 * than built over the whole chat on every push.
 */
const indexes = new WeakMap<readonly ChatMessage[], Map<string, number>>();
function indexOf(held: readonly ChatMessage[]): Map<string, number> {
  let at = indexes.get(held);
  if (!at) {
    at = new Map();
    held.forEach((m, i) => at!.set(m.id, i));
  }
  return at;
}

/** Both lists of finished turns as one, oldest first, [newer]'s copy of one both hold. */
function mergeTurns(older: ChatTurnEnd[] | undefined, newer: ChatTurnEnd[] | undefined): ChatTurnEnd[] | undefined {
  if (!older?.length) return newer;
  if (!newer?.length) return older;
  const byEnd = new Map<number, ChatTurnEnd>();
  for (const t of older) byEnd.set(t.endedAt, t);
  for (const t of newer) byEnd.set(t.endedAt, t);
  return [...byEnd.values()].sort((a, b) => a.endedAt - b.endedAt);
}

/**
 * Both lists of sub-agents as one, each id once: the latest copy, where it
 * first came. The Agents panel keys by id, and a repeated id
 * there leaks rows the way a repeated key does anywhere in React.
 */
export function mergeAgents(older: ChatSubAgent[] | undefined, newer: ChatSubAgent[] | undefined): ChatSubAgent[] | undefined {
  if (!older?.length && !newer?.length) return newer ?? older;
  const byId = new Map<string, ChatSubAgent>();
  const fresh = new Set((newer ?? []).map((a) => a.id));
  for (const a of older ?? []) if (!fresh.has(a.id)) byId.set(a.id, a);
  for (const a of newer ?? []) byId.set(a.id, a);
  return [...byId.values()];
}

/**
 * [chat] after the update [u]: a full one replaces it, a delta moves only
 * what it names. Undefined when [u] cannot apply to [chat] (another
 * projection, or one older than [chat] holds), so the caller reads afresh.
 */
export function applyUpdate(chat: Chat | null | undefined, u: ThreadChatUpdateReply | ThreadChatReply): Chat | undefined {
  const full = (u as ThreadChatUpdateReply).full === true || (u.type === "threadChat" && !(u as ThreadChatReply).delta);
  if (full) {
    const next = chatOf(u.threadId, u, chat?.provider);
    if (chat?.threadId !== u.threadId) return next;
    // A read that set out before the push the chat already has would undo it.
    if (chat.sync && next.sync && chat.sync.epoch === next.sync.epoch && next.sync.version < chat.sync.version) return chat;
    return keepOlder(chat, next);
  }
  if (!chat || chat.threadId !== u.threadId || !chat.sync || chat.sync.epoch !== u.epoch) return undefined;
  // A reply that set out before the last push brings nothing newer.
  if (typeof u.version === "number" && u.version < chat.sync.version) return chat;
  const next: Chat = { ...chat, messages: mergeMessages(chat.messages, u.messages ?? [], u.removed ?? []) };
  const r = u as Record<string, unknown>;
  for (const key of META) {
    if (!(key in r) || r[key] === undefined) continue;
    const v = r[key];
    if (key === "turns") next.turns = mergeTurns(chat.turns, (v as ChatTurnEnd[] | null) ?? undefined);
    else if (key === "subAgents") next.subAgents = v === null ? undefined : mergeAgents(chat.subAgents, v as ChatSubAgent[]);
    else if (v === null) delete (next as Record<string, unknown>)[key];
    else (next as Record<string, unknown>)[key] = v;
  }
  next.sync = { ...chat.sync, version: u.version ?? chat.sync.version };
  return next;
}

/**
 * A full read of the same projection after a gap keeps the older pages
 * [held] had loaded above it, so the operator's place does not jump.
 */
function keepOlder(held: Chat, next: Chat): Chat {
  if (!held.sync || !next.sync || held.sync.epoch !== next.sync.epoch || !next.messages.length) return next;
  const first = next.messages[0].id;
  const at = held.messages.findIndex((m) => m.id === first);
  if (at <= 0) return next;
  return {
    ...next,
    messages: held.messages.slice(0, at).concat(next.messages),
    more: held.more,
    turns: mergeTurns(held.turns, next.turns),
    subAgents: mergeAgents(held.subAgents, next.subAgents),
    sync: { ...next.sync, cursor: held.sync.cursor },
  };
}

/**
 * Loads older pages with [older] until [held]() has message [id]: true once
 * it does, false when the pages run out first or one brings nothing.
 */
export async function loadUntil(id: string, held: () => Chat | null | undefined, older: () => Promise<void>, most = 500): Promise<boolean> {
  for (let pages = 0; pages < most; pages++) {
    const chat = held();
    if (!chat) return false;
    if (chat.messages.some((m) => m.id === id)) return true;
    if (!chat.more) return false;
    const had = chat.messages.length;
    await older();
    if ((held()?.messages.length ?? 0) <= had) return false;
  }
  return false;
}

/**
 * [chat] with [page], the turns before its oldest message, above what it
 * holds. [before] is the message the page was asked for above: when [chat]
 * no longer starts there (a full read replaced it while the page was on its
 * way), the page would leave a gap, so [chat] is kept as it is.
 */
export function prependPage(chat: Chat, page: ThreadChatReply, before?: string): Chat {
  if (before !== undefined && (chat.sync?.cursor ?? chat.messages[0]?.id) !== before) return chat;
  const held = new Set(chat.messages.map((m) => m.id));
  const older = page.messages.filter((m) => !held.has(m.id));
  return {
    ...chat,
    messages: older.concat(chat.messages),
    more: page.more,
    turns: mergeTurns(page.turns, chat.turns),
    subAgents: mergeAgents(page.subAgents, chat.subAgents),
    sync: chat.sync && { ...chat.sync, cursor: page.cursor ?? chat.sync.cursor },
  };
}
