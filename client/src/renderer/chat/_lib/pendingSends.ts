// Messages the operator has sent that the chat's transcript does not show
// yet (wake1). Each is a bubble the
// moment Send is pressed, under a stable client id the engine gives the
// turn, so the transcript's echo replaces it rather than adding a second.
// While the chat wakes it reads "Waking…"; a launch that fails leaves it
// "Not sent", kept for Retry or Edit.
import type { ChatMessage, ThreadRef } from "../../../engine/wire.ts";
import { parseTurn } from "./attachments.ts";

/** Where a pending message is: on its way, waiting on the agent's launch, delivered and awaiting its echo, or not sent. */
export type SendState = "sending" | "waking" | "delivered" | "failed";

export type PendingSend = {
  clientId: string;
  /** What the composer sent: the words and the files, and what else it carries for the engine. */
  text: string;
  files: string[];
  extras?: Record<string, unknown>;
  state: SendState;
  /** Not sent: why, in plain words. */
  reason?: string;
  reasonKind?: string;
  /** When Send was pressed, epoch ms. */
  at: number;
};

/** A `chatWake` notice, as far as a pending message needs it. */
export type WakeNotice = { state: string; clientId?: string; reason?: string; reasonKind?: string };

/** A fresh client id: a UUID, which the engine takes as the turn's id. */
export function newClientId(): string {
  return crypto.randomUUID();
}

/** [list] with [send] last. */
export function addPending(list: readonly PendingSend[] | undefined, send: PendingSend): PendingSend[] {
  return [...(list ?? []).filter((p) => p.clientId !== send.clientId), send];
}

/** [list] with [clientId] gone. */
export function removePending(list: readonly PendingSend[] | undefined, clientId: string): PendingSend[] {
  return (list ?? []).filter((p) => p.clientId !== clientId);
}

/** [list] with a send's state as the engine reported it; the same array when nothing moved. */
export function applyWake(list: readonly PendingSend[] | undefined, notice: WakeNotice): readonly PendingSend[] {
  const all = list ?? [];
  if (!notice.clientId) return all;
  const at = all.findIndex((p) => p.clientId === notice.clientId);
  const was = all[at];
  if (!was) return all;
  // A send handed over is never set back: a late "waking" after "delivered" changes nothing.
  if (was.state === "delivered" && notice.state !== "failed") return all;
  let next: PendingSend;
  switch (notice.state) {
    case "waking":
    case "sending":
      next = { ...was, state: notice.state, reason: undefined, reasonKind: undefined };
      break;
    case "delivered":
      next = { ...was, state: "delivered" };
      break;
    case "failed":
      next = { ...was, state: "failed", reason: notice.reason, reasonKind: notice.reasonKind };
      break;
    default:
      return all;
  }
  return all.map((p, i) => (i === at ? next : p));
}

/** A send refused outright: not sent, with [reason]. */
export function failPending(list: readonly PendingSend[] | undefined, clientId: string, reason: string, reasonKind = "other"): readonly PendingSend[] {
  return applyWake(list, { state: "failed", clientId, reason, reasonKind });
}

/** Whether any of [list] is still on its way: the engine has not said delivered or not sent. */
export const anyInFlight = (list: readonly PendingSend[] | undefined): boolean =>
  (list ?? []).some((p) => p.state === "sending" || p.state === "waking");

/**
 * [list] after the engine connection came back with nothing waking the
 * chat: a send still on its way was lost with the connection (or the engine
 * restarted), so it reads Not sent, for Retry or Edit. The caller drops
 * what the transcript shows first, so a send delivered meanwhile is never
 * offered again. The same array when none was on its way.
 */
export function orphanPending(list: readonly PendingSend[] | undefined, reason: string): readonly PendingSend[] {
  const all = list ?? [];
  if (!anyInFlight(all)) return all;
  return all.map((p) => (p.state === "sending" || p.state === "waking" ? { ...p, state: "failed", reason, reasonKind: "lost" } : p));
}

/**
 * The operator's Retry: [clientId] back on its way, and the send to make
 * again. Only a send that was not sent is retried, so a second press while
 * the first is on its way sends nothing.
 */
export function retryPending(list: readonly PendingSend[] | undefined, clientId: string): { list: readonly PendingSend[]; send?: PendingSend } {
  const all = list ?? [];
  const was = all.find((p) => p.clientId === clientId);
  if (!was || was.state !== "failed") return { list: all };
  const send: PendingSend = { ...was, state: "sending", reason: undefined, reasonKind: undefined, at: Date.now() };
  return { list: all.map((p) => (p === was ? send : p)), send };
}

/**
 * Which pending sends the transcript already shows. A thread's echo carries
 * the client id as its `turnId`; a teammate's carries no id, so a delivered
 * one is matched to a user message of the same words not matched already,
 * from after it was sent.
 */
function echoed(list: readonly PendingSend[], messages: readonly ChatMessage[]): Set<string> {
  const ids = new Set(messages.flatMap((m) => (m.kind === "user" && m.turnId ? [m.turnId] : [])));
  const seen = new Set<string>();
  const used = new Set<string>();
  for (const p of list) {
    if (ids.has(p.clientId)) {
      seen.add(p.clientId);
      continue;
    }
    if (p.state !== "delivered") continue;
    const words = p.text.trim();
    const echo = messages.find((m) => m.kind === "user" && !m.turnId && !used.has(m.id) && m.at >= p.at - ECHO_SKEW_MS && parseTurn(m.text).text.trim() === words);
    if (echo) {
      used.add(echo.id);
      seen.add(p.clientId);
    }
  }
  return seen;
}

/** How far a transcript's stamp may run behind the client's clock and still be the echo. */
const ECHO_SKEW_MS = 5_000;

/** [list] without the sends [messages] already show; the same array when none. */
export function reconcile(list: readonly PendingSend[] | undefined, messages: readonly ChatMessage[]): readonly PendingSend[] {
  const all = list ?? [];
  if (all.length === 0) return all;
  const seen = echoed(all, messages);
  return seen.size === 0 ? all : all.filter((p) => !seen.has(p.clientId));
}

/** The id a pending send's bubble goes by in the timeline. */
export const pendingMessageId = (clientId: string): string => `pending:${clientId}`;

/** [messages] and, after them, a bubble for each pending send they do not show. */
export function withPending(messages: ChatMessage[], list: readonly PendingSend[] | undefined): ChatMessage[] {
  const shown = reconcile(list, messages);
  if (shown.length === 0) return messages;
  const seq = messages.at(-1)?.seq ?? 0;
  return [...messages, ...shown.map((p, i): ChatMessage => ({ id: pendingMessageId(p.clientId), seq: seq + i + 1, kind: "user", text: p.text, at: p.at, ...referring(p) }))];
}

/** The other threads a pending send refers to, as its bubble shows them before the transcript does. */
function referring(send: PendingSend): Pick<ChatMessage, "threadRefs"> {
  const refs = send.extras?.threadRefs as ThreadRef[] | undefined;
  return refs?.length ? { threadRefs: refs } : {};
}

/** Whether the chat waits on its agent's launch for any of [list]. */
export const anyWaking = (list: readonly PendingSend[] | undefined): boolean => (list ?? []).some((p) => p.state === "waking");

/** The newest send that was not sent, for the sidebar's word. */
export const notSent = (list: readonly PendingSend[] | undefined): PendingSend | undefined => (list ?? []).findLast((p) => p.state === "failed");
