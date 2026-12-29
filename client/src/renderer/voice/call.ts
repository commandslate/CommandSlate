// The voice call: this window in a LiveKit room on this computer with
// CommandSlate's voice agent (`voice/` in the repo). The window is the agent's
// hands. The agent has no way to the engine; it asks this window, over the
// room's RPC, to list, start, message and read threads, which go through the
// store as a click would, and the window tells it when one of those threads'
// turns ends so it can say so. The one socket the renderer opens itself.
import type { Room } from "livekit-client";
import { useSyncExternalStore } from "react";

import type { ThreadListRow, ThreadRecord } from "../../engine/wire.ts";
import { NO_SPACE_DEFAULTS, spaceTuning } from "../settings/_lib/model.ts";
import { ask, getState, messageThread, startThreadBehind } from "../store.ts";
import { dictationOptions } from "./dictation.ts";

/** The calls between this window and the worker; `voice/src/agent.ts` holds the other end. */
const RPC = { threads: "cs.voice.threads", start: "cs.voice.start", tell: "cs.voice.tell", read: "cs.voice.read", news: "cs.voice.news" } as const;

/** An RPC payload is 15 KiB at most; an agent's last message is cut well inside it. */
const NEWS_CHARS = 4000;
const READ_CHARS = 1500;
/** The list the agent is read: the busiest threads first, and no more than it can keep in mind. */
const LISTED = 12;

export type CallProblem = "notSetUp" | "installing" | "micDenied" | "failed";
/** What the agent is doing, as the room says it; `joining` until it is in the call. */
export type AgentActivity = "joining" | "listening" | "thinking" | "speaking";
export type CallState = { phase: "idle" | "connecting" | "live"; agent: AgentActivity; muted: boolean; problem: CallProblem | null; /** Why, in the main process's words, when it said. */ detail: string | null };

const IDLE: CallState = { phase: "idle", agent: "joining", muted: false, problem: null, detail: null };
let call: CallState = IDLE;
const listeners = new Set<() => void>();
const put = (next: Partial<CallState>) => {
  call = { ...call, ...next };
  for (const listener of listeners) listener();
};

export const useCall = (): CallState =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => call,
  );

let room: Room | null = null;
let hangUp: (() => void) | null = null;
/** The threads this call set to work, each with the turn ends still to come before its news is the call's. */
const awaited = new Map<string, number>();

const openThreads = (): ThreadRecord[] => getState().threads.filter((t) => !t.archivedAt);

type Standing = "working" | "waiting for the operator" | "idle";
const standing = (row: ThreadListRow | undefined, thread: ThreadRecord): Standing =>
  row?.waitingOnYou || (row?.questions ?? 0) > 0 || thread.needsYou ? "waiting for the operator" : row?.working ? "working" : "idle";

const words = (text: string) => text.toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** The open thread [spoken] names: its id or title, else the one sharing most of the words said, when at least half of them. */
export function threadSpoken(spoken: string, threads: ThreadRecord[]): ThreadRecord | null {
  const said = spoken.trim().toLowerCase();
  if (!said) return null;
  const exact = threads.find((t) => t.id === spoken.trim() || (t.title ?? "").toLowerCase() === said);
  if (exact) return exact;
  const asked = words(said);
  let best: ThreadRecord | null = null;
  let most = 0;
  for (const thread of threads) {
    const title = new Set(words(thread.title ?? ""));
    const shared = asked.filter((word) => title.has(word)).length;
    if (shared > most) [best, most] = [thread, shared];
  }
  return most * 2 >= asked.length ? best : null;
}

/** A thread's latest assistant message, cut to [chars], and how the thread stands. */
async function latest(workspaceDir: string, threadId: string, chars: number): Promise<{ text: string; working: boolean }> {
  const chat = await ask({ type: "readThreadChat", workspaceDir, threadId, turns: 1 }, "threadChat");
  const text = chat.messages.findLast((m) => m.kind === "assistant")?.text ?? chat.messages.findLast((m) => m.kind === "error")?.text ?? "";
  return { text: text.length > chars ? `${text.slice(0, chars)}…` : text, working: chat.working };
}

/** Answers are data for the agent to put into words, never sentences of ours. */
const answer = (value: unknown) => JSON.stringify(value);
const unknownThread = (spoken: string) => answer({ error: "no open thread matches", asked: spoken, openThreads: openThreads().map((t) => t.title ?? "") });

const handlers: Record<string, (payload: Record<string, unknown>) => Promise<string>> = {
  [RPC.threads]: async () => {
    const rows = getState().threadRows;
    const order: Standing[] = ["waiting for the operator", "working", "idle"];
    const listed = openThreads().map((t) => ({ title: t.title ?? "", state: standing(rows[t.id], t), says: rows[t.id]?.status?.text }));
    return answer(listed.sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state)).slice(0, LISTED));
  },
  [RPC.start]: async ({ task }) => {
    const s = getState();
    if (typeof task !== "string" || !task.trim()) return answer({ error: "no task was given" });
    if (!s.workspaceDir) return answer({ error: "no project is open in CommandSlate" });
    const tuning = spaceTuning(s.spaceDefaults[s.workspaceDir] ?? NO_SPACE_DEFAULTS, s.providers);
    const threadId = await startThreadBehind(task.trim(), tuning);
    awaited.set(threadId, 1);
    return answer({ started: getState().threads.find((t) => t.id === threadId)?.title ?? task.trim(), note: "its agent is working; news comes when it finishes" });
  },
  [RPC.tell]: async ({ thread, message }) => {
    if (typeof thread !== "string" || typeof message !== "string") return answer({ error: "a thread and a message are both needed" });
    const found = threadSpoken(thread, openThreads());
    if (!found) return unknownThread(thread);
    // A turn already running ends first; the news wanted is the answer to this message.
    const ahead = getState().threadRows[found.id]?.working ? 1 : 0;
    const refused = await messageThread(found.id, message);
    if (refused) return answer({ error: refused });
    awaited.set(found.id, Math.max(awaited.get(found.id) ?? 0, ahead + 1));
    return answer({ delivered: found.title ?? "", note: "news comes when its agent has answered" });
  },
  [RPC.read]: async ({ thread }) => {
    const s = getState();
    if (typeof thread !== "string") return answer({ error: "no thread was named" });
    const found = threadSpoken(thread, openThreads());
    if (!found || !s.workspaceDir) return unknownThread(thread);
    const { text } = await latest(s.workspaceDir, found.id, READ_CHARS);
    return answer({ title: found.title ?? "", state: standing(s.threadRows[found.id], found), lastMessage: text });
  },
};

/** A thread this call set to work ended a turn, failed or stopped to ask: the agent is told, to say so. */
async function heard(news: { workspaceDir: string; threadId: string; teammate?: boolean; kind: string }): Promise<void> {
  const left = awaited.get(news.threadId);
  if (!room || left === undefined || news.teammate) return;
  if (news.kind !== "finished" && news.kind !== "failed" && news.kind !== "needsYou") return;
  if (news.kind === "finished" && left > 1) {
    awaited.set(news.threadId, left - 1);
    return;
  }
  // A thread that asks is still at work: its end is still to come.
  if (news.kind !== "needsYou") awaited.delete(news.threadId);
  const agent = [...room.remoteParticipants.values()].find((p) => p.isAgent);
  if (!agent) return;
  const title = getState().threads.find((t) => t.id === news.threadId)?.title ?? "";
  const { text } = await latest(news.workspaceDir, news.threadId, NEWS_CHARS).catch(() => ({ text: "" }));
  await room.localParticipant.performRpc({ destinationIdentity: agent.identity, method: RPC.news, payload: answer({ title, kind: news.kind, text }) }).catch(() => undefined);
}

const ACTIVITY: Record<string, AgentActivity> = { listening: "listening", thinking: "thinking", speaking: "speaking" };

export async function startCall(): Promise<void> {
  if (call.phase !== "idle") return;
  put({ phase: "connecting", agent: "joining", muted: false, problem: null, detail: null });
  const fail = (problem: CallProblem, detail: string | null = null) => {
    endCall();
    put({ problem, detail });
  };
  try {
    const bridge = window.commandslate;
    if (!(await bridge.micAccess())) return fail("micDenied");
    const join = await bridge.voiceCallJoin();
    if (join.state === "failed") return fail("failed", join.message || null);
    if (join.state !== "ready") return fail(join.state);
    // Ended while the servers were starting: they are told, so they do not wait on a call that is not coming.
    if ((call as CallState).phase !== "connecting") return bridge.voiceCallLeave();
    // Loaded for a call only, so the window does not carry WebRTC's client until one starts.
    const { Room, RoomEvent, Track } = await import("livekit-client");
    const joined = new Room();
    room = joined;
    const players: HTMLMediaElement[] = [];
    const follow = () => {
      const agent = [...joined.remoteParticipants.values()].find((p) => p.isAgent);
      put({ agent: ACTIVITY[agent?.attributes["lk.agent.state"] ?? ""] ?? "joining" });
    };
    joined.on(RoomEvent.TrackSubscribed, (track) => {
      if (track.kind !== Track.Kind.Audio) return;
      const player = track.attach();
      players.push(player);
      document.body.append(player);
    });
    joined.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const player of track.detach()) player.remove();
    });
    joined.on(RoomEvent.ParticipantAttributesChanged, follow);
    joined.on(RoomEvent.ParticipantConnected, follow);
    joined.on(RoomEvent.ParticipantDisconnected, follow);
    joined.on(RoomEvent.Disconnected, () => {
      if (room === joined) endCall();
    });
    for (const [method, handler] of Object.entries(handlers)) {
      joined.registerRpcMethod(method, async (data) => {
        try {
          return await handler(JSON.parse(data.payload || "{}") as Record<string, unknown>);
        } catch (e) {
          return answer({ error: e instanceof Error ? e.message : String(e) });
        }
      });
    }
    const unhear = bridge.onEvent((event) => {
      if (event.type === "notice" && event.reply.type === "agentNews") void heard(event.reply);
    });
    hangUp = () => {
      bridge.voiceCallLeave();
      unhear();
      for (const player of players) player.remove();
      void joined.disconnect();
    };
    await joined.connect(join.url, join.token);
    // A call's microphone is cleaned up, where dictation's is left raw: the agent's own voice must not come back to it.
    const deviceId = dictationOptions().inputDeviceId;
    await joined.localParticipant.setMicrophoneEnabled(true, { ...(deviceId ? { deviceId } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    if (room !== joined) return;
    put({ phase: "live" });
    follow();
  } catch (e) {
    console.warn("[voice call]", e);
    const name = e instanceof Error ? e.name : "";
    fail(name === "NotAllowedError" ? "micDenied" : "failed");
  }
}

export function endCall(): void {
  const end = hangUp;
  hangUp = null;
  room = null;
  awaited.clear();
  end?.();
  put(IDLE);
}

export async function toggleMute(): Promise<void> {
  if (!room || call.phase !== "live") return;
  const muted = !call.muted;
  await room.localParticipant.setMicrophoneEnabled(!muted);
  put({ muted });
}
