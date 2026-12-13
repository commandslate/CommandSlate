// A thread's side chats as the panel reads them: the engine's list, with
// each answer still being written laid over the exchange it is for. The
// engine files an answer only when it ends, so until then its words come by
// notice and live beside the list.
import type { SideChat } from "../../../engine/wire.ts";
import { resolve, type SlashCommand } from "../../chat/_lib/slash.ts";

export type Exchange = SideChat["exchanges"][number];

/** An answer as it comes, by the id that names it while it runs. */
export type LiveAnswer = { state: Exchange["state"]; answer: string; error?: string };

/** [chats] with each answer in [answers] shown on the running exchange it is for. */
export function withAnswers(chats: SideChat[], answers: Record<string, LiveAnswer>): SideChat[] {
  return chats.map((chat) => {
    if (!chat.exchanges.some((x) => x.state === "running" && x.sideId && answers[x.sideId])) return chat;
    return {
      ...chat,
      exchanges: chat.exchanges.map((x) => {
        const live = x.state === "running" && x.sideId ? answers[x.sideId] : undefined;
        return live ? { ...x, state: live.state, answer: live.answer, ...(live.error ? { error: live.error } : {}) } : x;
      }),
    };
  });
}

/** The answers still wanted once [chats] is read again: those the list still files as running. */
export function keptAnswers(chats: SideChat[], answers: Record<string, LiveAnswer>): Record<string, LiveAnswer> {
  const running = new Set(chats.flatMap((chat) => chat.exchanges.filter((x) => x.state === "running" && x.sideId).map((x) => x.sideId!)));
  const kept = Object.entries(answers).filter(([sideId]) => running.has(sideId));
  return kept.length === Object.keys(answers).length ? answers : Object.fromEntries(kept);
}

/** [chats] with [chat] in its place, or at the end when it is new. */
export function withChat(chats: SideChat[], chat: SideChat): SideChat[] {
  return chats.some((c) => c.id === chat.id) ? chats.map((c) => (c.id === chat.id ? chat : c)) : [...chats, chat];
}

/** What the panel shows when [picked] is this: a side chat not asked yet. */
export const NEW_CHAT = "";

/**
 * The side chat on show: the one picked while it is still there, else the
 * newest. Null for a new one, and when there is none.
 */
export function shownChat(chats: SideChat[], picked: string | undefined): SideChat | null {
  if (picked === NEW_CHAT) return null;
  return chats.find((c) => c.id === picked) ?? chats.at(-1) ?? null;
}

/** Its last question is still being answered, so the next one waits. */
export const answering = (chat: SideChat): boolean => chat.exchanges.at(-1)?.state === "running";

/** An exchange has words to bring into the thread: an answer, whole or cut short. */
export const hasAnswer = (exchange: Exchange): boolean => exchange.state !== "running" && exchange.answer.trim() !== "";

/** How many of its exchanges can be brought into the thread. */
export const answered = (chat: SideChat): number => chat.exchanges.filter(hasAnswer).length;

/** The draft, and the box, of the side chat on show: one per side chat, and one for the next new one. */
export const sideChatKey = (threadId: string, sideChatId: string | undefined): string => `side:${threadId}:${sideChatId ?? NEW_CHAT}`;

/**
 * The slash commands a side chat's box offers out of the thread's
 * [commands]: the ones the chat's CLI runs. The window's own act on the
 * thread, so they stay in its box.
 */
export const sideCommands = (commands: SlashCommand[]): SlashCommand[] => commands.filter((c) => !c.action);

/**
 * What [text] typed into a side chat's box is: words, a command the fork
 * is told to run, or `refused` for one of the window's own, which is never
 * asked. [commands] are the thread's, the window's own among them.
 */
export function sideAsked(text: string, commands: SlashCommand[], cliListed: boolean): { command?: string } | "refused" {
  const found = resolve(text, "claude", commands, cliListed);
  if (found.type === "own") return "refused";
  if (found.type !== "cli") return {};
  // One of the window's own that takes its arguments to the CLI is still the thread's.
  const name = found.typed.name.toLowerCase();
  const ours = commands.some((c) => c.action && (c.name.toLowerCase() === name || c.aliases.some((a) => a.toLowerCase() === name)));
  return ours ? "refused" : { command: found.typed.name };
}
