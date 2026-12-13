// The last view of each recently opened thread's chat, kept so opening one
// again shows it at once while the engine is asked what moved since.

import type { Chat } from "../../store.ts";

/** Threads remembered, the least recently opened going first. */
const KEPT = 10;
/** Messages kept of each: about the newest few turns. */
const MESSAGES = 160;
const KEY = "cs.chatViews";
const keyOf = (threadId: string) => `cs.chatView.${threadId}`;

/**
 * [chat] cut to what a view needs: its newest messages, the cursor moved to
 * the first one kept so the page before it leaves no gap. Null for a chat
 * not worth keeping (one with nothing in it, or none the engine can catch up).
 */
export function viewOf(chat: Chat): Chat | null {
  if (chat.unavailable || !chat.sync || !chat.messages.length) return null;
  if (chat.messages.length <= MESSAGES) return chat;
  const messages = chat.messages.slice(-MESSAGES);
  return { ...chat, messages, more: true, sync: { ...chat.sync, cursor: messages[0].id } };
}

function order(storage: Storage): string[] {
  try {
    const ids = JSON.parse(storage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function keepView(chat: Chat, storage: Storage = localStorage): void {
  const view = viewOf(chat);
  if (!view) return;
  const ids = [chat.threadId, ...order(storage).filter((id) => id !== chat.threadId)];
  for (const old of ids.splice(KEPT)) storage.removeItem(keyOf(old));
  try {
    storage.setItem(keyOf(chat.threadId), JSON.stringify(view));
    storage.setItem(KEY, JSON.stringify(ids));
  } catch {
    // A full store keeps no view: the chat reads as it would without one.
    storage.removeItem(keyOf(chat.threadId));
  }
}

export function keptView(threadId: string, storage: Storage = localStorage): Chat | null {
  try {
    const chat = JSON.parse(storage.getItem(keyOf(threadId)) ?? "null") as Chat | null;
    return chat?.threadId === threadId && Array.isArray(chat.messages) ? chat : null;
  } catch {
    return null;
  }
}
