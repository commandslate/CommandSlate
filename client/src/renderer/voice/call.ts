// The voice call: this window in a LiveKit room on this computer with
// CommandSlate's voice agent (`voice/` in the repo), started on a thread and
// bound to it for as long as it lasts. The voice agent is quick and local and
// does no work; the window is its hands. Over the room's RPC it asks this
// window how the thread stands and to send the thread's agent a message,
// which goes through the store as typing it would, and the window tells it
// when the thread's turn ends so it can say what came of it. A question about
// the code goes to the thread's agent on the side, which a running turn does
// not hold up, and its answer comes back the same way. The one socket the
// renderer opens itself.
import type { Room } from "livekit-client";
import { useSyncExternalStore } from "react";

import type { ThreadListRow, ThreadRecord } from "../../engine/wire.ts";
import { ask, askThreadOnTheSide, getState, messageThread } from "../store.ts";
import { dictationOptions } from "./dictation.ts";

/** The calls between this window and the worker; `voice/src/agent.ts` holds the other end. */
const RPC = { thread: "cs.voice.thread", tell: "cs.voice.tell", ask: "cs.voice.ask", news: "cs.voice.news", said: "cs.voice.said" } as const;

/** An RPC payload is 15 KiB at most; an agent's last message is cut well inside it. */
const NEWS_CHARS = 4000;
const READ_CHARS = 1500;
/** What was said lately, as the call begins: this many turns, each message cut to this. */
const RECENT_TURNS = 4;
const RECENT_CHARS = 500;

export type CallProblem = "notSetUp" | "installing" | "micDenied" | "failed";
/** What the agent is doing, as the room says it; `joining` until it is in the call. */
export type AgentActivity = "joining" | "listening" | "thinking" | "speaking";
export type CallState = {
  phase: "idle" | "connecting" | "live";
  /** The thread the call is on; after a call that failed, the one it was asked for. */
  threadId: string | null;
  agent: AgentActivity;
  muted: boolean;
  problem: CallProblem | null;
  /** Why, in the main process's words, when it said. */
  detail: string | null;
};

const IDLE: CallState = { phase: "idle", threadId: null, agent: "joining", muted: false, problem: null, detail: null };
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

/** Told how loud the call is, 0 to 1, many times a second: the operator's microphone and the voice together. */
export const callLevels = new Set<(level: number) => void>();

/** Measures the tracks it is given until stopped. Drawing only: nothing it reads is kept or sent. */
function meter(): { hear: (track: MediaStreamTrack) => void; stop: () => void } {
  const audio = new AudioContext();
  const analyser = audio.createAnalyser();
  analyser.fftSize = 512;
  const samples = new Float32Array(analyser.fftSize);
  let frame = requestAnimationFrame(function tick() {
    analyser.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    // Speech sits well under full scale, so the root is stretched to fill the meter.
    const level = Math.min(1, Math.sqrt(sum / samples.length) * 6);
    for (const told of callLevels) told(level);
    frame = requestAnimationFrame(tick);
  });
  return {
    hear: (track) => audio.createMediaStreamSource(new MediaStream([track])).connect(analyser),
    stop: () => {
      cancelAnimationFrame(frame);
      void audio.close();
      for (const told of callLevels) told(0);
    },
  };
}

let room: Room | null = null;
let hangUp: (() => void) | null = null;
/** The thread's turn ends still to come before one is the answer to what the call last sent. */
let ahead = 0;

type Standing = "working" | "waiting for the operator" | "idle";
const standing = (row: ThreadListRow | undefined, thread: ThreadRecord): Standing =>
  row?.waitingOnYou || (row?.questions ?? 0) > 0 || thread.needsYou ? "waiting for the operator" : row?.working ? "working" : "idle";

/** A thread's latest assistant message, cut to [chars]. */
async function latest(workspaceDir: string, threadId: string, chars: number): Promise<string> {
  const chat = await ask({ type: "readThreadChat", workspaceDir, threadId, turns: 1 }, "threadChat");
  const text = chat.messages.findLast((m) => m.kind === "assistant")?.text ?? chat.messages.findLast((m) => m.kind === "error")?.text ?? "";
  return text.length > chars ? `${text.slice(0, chars)}…` : text;
}

const cut = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, chars)}…` : text);

/** The thread's last few turns, as who said what: the operator's messages and the agent's replies, not its steps. */
async function recent(workspaceDir: string, threadId: string): Promise<{ from: "operator" | "agent"; text: string }[]> {
  const chat = await ask({ type: "readThreadChat", workspaceDir, threadId, turns: RECENT_TURNS }, "threadChat");
  return chat.messages.filter((m) => (m.kind === "user" || m.kind === "assistant") && m.text?.trim()).map((m) => ({ from: m.kind === "user" ? ("operator" as const) : ("agent" as const), text: cut(m.text!.trim(), RECENT_CHARS) }));
}

/** One thing the voice said on a thread's call, and when. */
export type VoiceLine = { key: string; at: number; text: string };

/** How many of a thread's lines are kept: a long call does not grow the chat without end. */
const LINES_KEPT = 200;
const NO_LINES: readonly VoiceLine[] = [];
// Kept for as long as the window lives, and nowhere else: the lines are the call's, not the thread's record.
const lines = new Map<string, readonly VoiceLine[]>();
const lineListeners = new Set<() => void>();
let lineCount = 0;

/** What the voice has said on [threadId]'s calls since the window opened, oldest first. */
export const useVoiceLines = (threadId: string | undefined): readonly VoiceLine[] =>
  useSyncExternalStore(
    (listener) => {
      lineListeners.add(listener);
      return () => lineListeners.delete(listener);
    },
    () => (threadId && lines.get(threadId)) || NO_LINES,
  );

/** Side questions still being answered, each by what stops it; a call that ends stops them. */
const asides = new Set<() => void>();

/** Tells the voice agent something came of the thread, for it to say. */
async function tellAgent(kind: string, text: string): Promise<void> {
  const agent = room && [...room.remoteParticipants.values()].find((p) => p.isAgent);
  if (!room || !agent) return;
  await room.localParticipant.performRpc({ destinationIdentity: agent.identity, method: RPC.news, payload: answer({ kind, text }) }).catch(() => undefined);
}

/** Answers are data for the agent to put into words, never sentences of ours. */
const answer = (value: unknown) => JSON.stringify(value);

const bound = (): ThreadRecord | null => getState().threads.find((t) => t.id === call.threadId) ?? null;

const handlers: Record<string, (payload: Record<string, unknown>) => Promise<string>> = {
  [RPC.thread]: async () => {
    const s = getState();
    const thread = bound();
    if (!thread || !s.workspaceDir) return answer({ error: "the thread is no longer open" });
    const lastMessage = await latest(s.workspaceDir, thread.id, READ_CHARS).catch(() => "");
    const said = await recent(s.workspaceDir, thread.id).catch(() => []);
    const checkouts = (thread.worktrees ?? []).map((w) => ({ repo: w.folder, branch: w.branch, ...(w.baseBranch ? { base: w.baseBranch } : {}) }));
    return answer({ title: thread.title ?? "", state: standing(s.threadRows[thread.id], thread), lastMessage, recent: said, checkouts });
  },
  [RPC.ask]: async ({ question }) => {
    const thread = bound();
    if (!thread) return answer({ error: "the thread is no longer open" });
    if (typeof question !== "string" || !question.trim()) return answer({ error: "no question was given" });
    const joined = room;
    let stop: (() => void) | undefined;
    // A fork of the agent's session answers, so a turn at work is neither waited for nor disturbed.
    stop = await askThreadOnTheSide(thread.id, question.trim(), [], (side) => {
      if (side.state === "running") return;
      if (stop) asides.delete(stop);
      if (room !== joined) return;
      void tellAgent(side.state === "answered" ? "answer" : "noAnswer", cut(side.answer.trim() || side.error || "", NEWS_CHARS));
    });
    // The call ended while the question was being put: it is stopped here, since End has already been through the list.
    if (room !== joined) stop();
    else asides.add(stop);
    return answer({ asked: true, note: "the answer comes as news in a little while; the agent's own work is not interrupted" });
  },
  [RPC.said]: async ({ text }) => {
    const threadId = call.threadId;
    if (!threadId || typeof text !== "string" || !text.trim()) return answer({});
    lines.set(threadId, [...(lines.get(threadId) ?? NO_LINES), { key: `voice-line-${++lineCount}`, at: Date.now(), text: text.trim() }].slice(-LINES_KEPT));
    for (const listener of lineListeners) listener();
    return answer({});
  },
  [RPC.tell]: async ({ message }) => {
    const thread = bound();
    if (!thread) return answer({ error: "the thread is no longer open" });
    if (typeof message !== "string" || !message.trim()) return answer({ error: "no message was given" });
    // A turn already running ends first; the news wanted is the answer to this message.
    const running = getState().threadRows[thread.id]?.working ? 1 : 0;
    const refused = await messageThread(thread.id, message.trim());
    if (refused) return answer({ error: refused });
    ahead = Math.max(ahead, running + 1);
    return answer({ delivered: true, note: "the agent is working on it; news comes when it has answered" });
  },
};

/** The call's thread ended a turn, failed or stopped to ask: the voice agent is told, to say so. */
async function heard(news: { workspaceDir: string; threadId: string; teammate?: boolean; kind: string }): Promise<void> {
  if (!room || news.threadId !== call.threadId || news.teammate) return;
  if (news.kind !== "finished" && news.kind !== "failed" && news.kind !== "needsYou") return;
  if (news.kind === "finished" && ahead > 1) {
    ahead -= 1;
    return;
  }
  // A thread that asks is still at work: its end is still to come.
  if (news.kind !== "needsYou") ahead = 0;
  await tellAgent(news.kind, await latest(news.workspaceDir, news.threadId, NEWS_CHARS).catch(() => ""));
}

const ACTIVITY: Record<string, AgentActivity> = { listening: "listening", thinking: "thinking", speaking: "speaking" };

/** Counts starts and ends: a start that finds the count moved on was ended, and takes back what it took. */
let attempt = 0;

/** Starts a call on [threadId]; one call at a time, so it does nothing while another is up. */
export async function startCall(threadId: string): Promise<void> {
  if (call.phase !== "idle") return;
  const mine = ++attempt;
  const current = () => mine === attempt;
  ahead = 0;
  put({ phase: "connecting", threadId, agent: "joining", muted: false, problem: null, detail: null });
  // What this start has taken, given back once and in reverse: by End, by a failure, or by this start finding itself ended.
  const taken: (() => void)[] = [];
  const release = () => {
    for (const undo of taken.splice(0).reverse()) {
      try {
        undo();
      } catch (e) {
        console.warn("[voice call]", e);
      }
    }
  };
  const fail = (problem: CallProblem, detail: string | null = null) => {
    release();
    // An ended start says nothing: the button is no longer its to mark.
    if (!current()) return;
    endCall();
    put({ threadId, problem, detail });
  };
  try {
    const bridge = window.commandslate;
    if (!(await bridge.micAccess())) return fail("micDenied");
    if (!current()) return;
    const join = await bridge.voiceCallJoin();
    if (join.state === "failed") return fail("failed", join.message || null);
    if (join.state !== "ready") return fail(join.state);
    // The servers are told of every call that leaves, so they never wait on one that is not coming.
    taken.push(() => bridge.voiceCallLeave());
    if (!current()) return release();
    hangUp = release;
    // Loaded for a call only, so the window does not carry WebRTC's client until one starts.
    const { Room, RoomEvent, Track } = await import("livekit-client");
    if (!current()) return release();
    const joined = new Room();
    room = joined;
    taken.push(() => void joined.disconnect());
    const players: HTMLMediaElement[] = [];
    taken.push(() => {
      for (const player of players.splice(0)) player.remove();
    });
    const levels = meter();
    taken.push(levels.stop);
    // One voice is ever played: one agent's. Anything else in the room stays silent.
    let voice: string | null = null;
    const follow = () => {
      const agents = [...joined.remoteParticipants.values()].filter((p) => p.isAgent);
      // The agent that spoke has left: the next one to send audio is the voice.
      if (voice !== null && !agents.some((p) => p.identity === voice)) voice = null;
      const agent = agents.find((p) => p.identity === voice) ?? agents[0];
      put({ agent: ACTIVITY[agent?.attributes["lk.agent.state"] ?? ""] ?? "joining" });
    };
    joined.on(RoomEvent.TrackSubscribed, (track, _publication, participant) => {
      if (track.kind !== Track.Kind.Audio) return;
      if (!participant.isAgent || (voice !== null && voice !== participant.identity) || players.length > 0) return;
      voice = participant.identity;
      const player = track.attach();
      levels.hear(track.mediaStreamTrack);
      players.push(player);
      document.body.append(player);
    });
    joined.on(RoomEvent.TrackUnsubscribed, (track) => {
      for (const player of track.detach()) {
        player.remove();
        const at = players.indexOf(player);
        if (at >= 0) players.splice(at, 1);
      }
    });
    joined.on(RoomEvent.ParticipantAttributesChanged, follow);
    joined.on(RoomEvent.ParticipantConnected, follow);
    joined.on(RoomEvent.ParticipantDisconnected, (participant) => {
      // The voice gave up (its model or its speech failed for good): the call ends here and says so, not left open and silent.
      if (participant.isAgent && current() && ![...joined.remoteParticipants.values()].some((p) => p.isAgent)) return fail("failed");
      follow();
    });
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
    taken.push(
      bridge.onEvent((event) => {
        if (event.type === "notice" && event.reply.type === "agentNews") void heard(event.reply);
      }),
    );
    await joined.connect(join.url, join.token);
    if (!current()) return release();
    // A call's microphone is cleaned up, where dictation's is left raw: the agent's own voice must not come back to it.
    const deviceId = dictationOptions().inputDeviceId;
    await joined.localParticipant.setMicrophoneEnabled(true, { ...(deviceId ? { deviceId } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true });
    if (!current()) return release();
    for (const mic of joined.localParticipant.audioTrackPublications.values()) if (mic.track) levels.hear(mic.track.mediaStreamTrack);
    put({ phase: "live" });
    follow();
  } catch (e) {
    console.warn("[voice call]", e);
    const name = e instanceof Error ? e.name : "";
    fail(name === "NotAllowedError" ? "micDenied" : "failed");
  }
}

export function endCall(): void {
  attempt++;
  const end = hangUp;
  hangUp = null;
  room = null;
  for (const stop of asides) stop();
  asides.clear();
  end?.();
  put(IDLE);
}

export async function toggleMute(): Promise<void> {
  if (!room || call.phase !== "live") return;
  const muted = !call.muted;
  await room.localParticipant.setMicrophoneEnabled(!muted);
  put({ muted });
}
