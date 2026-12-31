// CommandSlate's voice call: a LiveKit Agents worker whose every model runs on
// this computer. It hears the operator (VAD, whisper.cpp), thinks with a local
// LLM and speaks through the app's own TTS sidecar. It does no work itself:
// a call is on one thread, and its tools ask the CommandSlate window in the
// call, over LiveKit RPC, to read that thread and to message its agent; the
// window tells it when the agent has answered.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type JobContext, ServerOptions, cli, defineAgent, inference, llm, voice } from "@livekit/agents";
import Anthropic from "@anthropic-ai/sdk";
import * as anthropic from "@livekit/agents-plugin-anthropic";
import * as elevenlabs from "@livekit/agents-plugin-elevenlabs";
import * as openai from "@livekit/agents-plugin-openai";
import { z } from "zod";

import { paired } from "./pairing.ts";
import { config } from "./config.ts";
import { SidecarTTS } from "./synth.ts";
import { weather } from "./weather.ts";
import { WhisperSTT } from "./whisper.ts";

/** The calls between this worker and the window; `client/src/renderer/voice/call.ts` holds the other end. */
const RPC = { thread: "cs.voice.thread", tell: "cs.voice.tell", ask: "cs.voice.ask", news: "cs.voice.news", said: "cs.voice.said" } as const;

/** Sending a message can wake a sleeping chat first. */
/** LiveKit's participant kind for an agent (`ParticipantKind.AGENT`). */
const AGENT_KIND = 4;
const RPC_TIMEOUT_MS = 45_000;

/**
 * How an ElevenLabs voice is asked to deliver: lower stability lets its tone
 * move with the words, and style leans into the feeling in them. `natural`
 * is the voice as its owner set it.
 */
const DELIVERY: Record<string, { stability: number; similarity_boost: number; style: number; use_speaker_boost: boolean } | undefined> = {
  steady: { stability: 0.75, similarity_boost: 0.75, style: 0, use_speaker_boost: true },
  expressive: { stability: 0.3, similarity_boost: 0.75, style: 0.5, use_speaker_boost: true },
};

/** A room's echo of the agent's voice can outlast its speech by this long. */
const ECHO_TAIL_MS = 400;

/** How long the call must be quiet before a thread's news is spoken. */
// Longer than the second a talked-over reply waits before it carries on, so news never queues behind a paused reply.
const NEWS_PAUSE_MS = 1300;

// The app runs a bundled copy of this file and says where its prompts are.
const PROMPTS = process.env.VOICE_PROMPTS_DIR || join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "voice-call");

/** A prompt file without its final newline, as the engine reads them. */
const prompt = (name: string) => readFileSync(join(PROMPTS, `${name}.md`), "utf8").replace(/\r\n/g, "\n").replace(/\n$/, "");

/** Fills `{{slots}}` literally; a value's own braces are never filled again. */
const fill = (text: string, values: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole);

// Read as the worker starts, so a missing prompt stops it there and not in the middle of a call.
const SAYS = {
  instructions: prompt("instructions"),
  noModel: prompt("no_model"),
  threadNews: prompt("thread_news"),
  messageAgent: prompt("tools/message_agent"),
  askAgent: prompt("tools/ask_agent"),
  sideQuestion: prompt("side_question"),
  readThread: prompt("tools/read_thread"),
  getWeather: prompt("tools/get_weather"),
  vocabulary: prompt("vocabulary"),
  expressive: prompt("expressive"),
};

const OUTCOMES: Record<string, string> = {
  finished: "finished its turn",
  failed: "failed",
  needsYou: "stopped to ask the operator something",
  answer: "answered the question you asked it on the side",
  noAnswer: "not been able to answer the question you asked it on the side",
};

type About = { title?: string; state?: string; lastMessage?: string; recent?: { from?: string; text?: string }[]; checkouts?: { repo?: string; branch?: string; base?: string }[] };

/** The thread's last turns and its checkouts as lines of the prompt; a part with nothing in it says so. */
const lines = (rows: string[]) => (rows.length > 0 ? rows.join("\n") : "(none)");

/** `VOICE_DEBUG=1` prints what was heard, said and asked of the window. Off by default: it is the operator's conversation. */
const DEBUG = process.env.VOICE_DEBUG === "1";

const ms = (seconds: number | undefined) => (seconds === undefined ? "-" : `${Math.round(seconds * 1000)}ms`);

/**
 * Claude on the operator's own key. A call wants the first word at once, so
 * thinking is off where the model allows it (Haiku) and at its lowest
 * elsewhere; a reply is a sentence or two, so the cap is small.
 */
class ClaudeLLM extends anthropic.LLM {
  readonly #quick: Record<string, unknown>;

  constructor(model: string, client: Anthropic) {
    super({ model, client, maxTokens: 1024 });
    this.#quick = model.includes("haiku") ? { thinking: { type: "disabled" } } : { output_config: { effort: "low" } };
  }

  override chat(args: Parameters<anthropic.LLM["chat"]>[0]) {
    return super.chat({ ...args, chatCtx: paired(args.chatCtx), extraKwargs: { ...this.#quick, ...args.extraKwargs } });
  }
}

const antToken = (ant: string) =>
  new Promise<string>((resolve, reject) => {
    execFile(ant, ["auth", "print-credentials", "--access-token"], { timeout: 15_000, windowsHide: true }, (error, stdout) => (error || !stdout.trim() ? reject(new Error("The Claude sign-in has ended.")) : resolve(stdout.trim())));
  });

/**
 * Claude's client on the operator's key, or on the sign-in Anthropic's `ant`
 * CLI holds. That sign-in's token is short-lived and `ant` renews it, so it
 * is asked for again every few minutes while the call is up.
 */
async function claudeClient(cfg: { apiKey: string; ant: string }): Promise<Anthropic> {
  if (cfg.apiKey) return new Anthropic({ apiKey: cfg.apiKey, maxRetries: 0 });
  const client = new Anthropic({ apiKey: null, authToken: "signed-out", maxRetries: 0 });
  // A slow or failed answer is asked for again soon, so one bad start does not cost the call its first minutes.
  const renew = (): Promise<void> =>
    antToken(cfg.ant).then(
      (token) => {
        client.authToken = token;
        setTimeout(() => void renew(), 4 * 60_000).unref();
      },
      () => {
        setTimeout(() => void renew(), 15_000).unref();
      },
    );
  await renew();
  return client;
}

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const cfg = config();
    const tts = cfg.tts;
    const speech =
      tts.kind === "sidecar"
        ? new SidecarTTS(tts)
        : tts.kind === "elevenlabs"
          ? new elevenlabs.TTS({ apiKey: tts.apiKey, ...(tts.voice ? { voiceId: tts.voice } : {}), ...(tts.url ? { baseURL: tts.url } : {}), ...(DELIVERY[tts.delivery] ? { voiceSettings: DELIVERY[tts.delivery] } : {}) })
          : new openai.TTS({ baseURL: tts.url, model: tts.model, voice: tts.voice as never, apiKey: tts.apiKey, sampleRate: tts.sampleRate });
    speech.prewarm();

    await ctx.connect();
    // One voice to a room: an agent that finds another already here leaves before it can speak.
    if ([...ctx.room.remoteParticipants.values()].some((p) => p.kind === AGENT_KIND)) {
      console.warn("[voice] another voice agent is already in this room; leaving");
      ctx.shutdown("another voice agent is in the room");
      return;
    }
    const operator = await ctx.waitForParticipant();

    /** Asks the window to act on the engine; its refusals come back as words the model can say. */
    const ask = async (method: string, payload: object): Promise<string> => {
      try {
        const reply = await ctx.room.localParticipant!.performRpc({ destinationIdentity: operator.identity, method, payload: JSON.stringify(payload), responseTimeout: RPC_TIMEOUT_MS });
        if (DEBUG) console.log(`[voice] ${method} ${JSON.stringify(payload)} -> ${reply}`);
        return reply;
      } catch (e) {
        throw new llm.ToolError(e instanceof Error && e.message ? e.message : "CommandSlate did not answer.");
      }
    };

    // What the call is about, read once as it begins: the thread's name, how it stands and what its agent last said.
    const about = await ask(RPC.thread, {}).then(
      (reply) => JSON.parse(reply) as About,
      () => ({}) as About,
    );
    const agent = voice.Agent.create({
      // A voice that carries feeling is given words with feeling in them.
      instructions: fill(tts.kind === "elevenlabs" && tts.delivery === "expressive" ? `${SAYS.instructions}\n\n${SAYS.expressive}` : SAYS.instructions, {
        title: about.title || "this thread",
        state: about.state || "idle",
        message: about.lastMessage || "(nothing yet)",
        recent: lines((about.recent ?? []).map((said) => `${said.from === "operator" ? "Operator" : "Agent"}: ${said.text ?? ""}`)),
        checkouts: lines((about.checkouts ?? []).map((c) => `${c.repo ?? ""}, on branch ${c.branch ?? ""}${c.base ? `, based on ${c.base}` : ""}`)),
      }),
      tools: [
        llm.tool({
          name: "message_agent",
          description: SAYS.messageAgent,
          parameters: z.object({ message: z.string().describe("What to tell the thread's agent, complete enough for someone who did not hear the call") }),
          execute: ({ message }) => ask(RPC.tell, { message }),
        }),
        llm.tool({
          name: "ask_agent",
          description: SAYS.askAgent,
          parameters: z.object({ question: z.string().describe("The question, whole, as someone who had not heard the call would need it") }),
          execute: ({ question }) => ask(RPC.ask, { question: fill(SAYS.sideQuestion, { question }) }),
        }),
        llm.tool({ name: "read_thread", description: SAYS.readThread, execute: () => ask(RPC.thread, {}) }),
        llm.tool({
          name: "get_weather",
          description: SAYS.getWeather,
          parameters: z.object({ place: z.string().describe("The town or city, as the operator named it") }),
          execute: async ({ place }) => {
            try {
              const found = await weather(place);
              if (DEBUG) console.log(`[voice] get_weather ${place} -> ${found}`);
              return found;
            } catch (e) {
              throw new llm.ToolError(e instanceof Error && e.message ? e.message : "The weather could not be looked up.");
            }
          },
        }),
      ],
    });

    // The words a call is full of, and the thread's name, so they are heard as they are spelt.
    const terms = [...SAYS.vocabulary.split(",").map((term) => term.trim()), about.title ?? ""].filter((term) => term && term.length <= 50);
    const whisper = cfg.stt.kind === "local" ? new WhisperSTT(cfg.stt, `${terms.join(", ")}.`) : null;
    const ears = cfg.stt.kind === "elevenlabs" ? new elevenlabs.STT({ apiKey: cfg.stt.apiKey, model: "scribe_v2_realtime", languageCode: "en", keyterms: terms, ...(cfg.stt.url ? { baseURL: cfg.stt.url } : {}) }) : null;
    const session = new voice.AgentSession({
      stt: whisper ?? ears!,
      llm: cfg.llm.kind === "claude" ? new ClaudeLLM(cfg.llm.model, await claudeClient(cfg.llm)) : new openai.LLM({ baseURL: cfg.llm.url, model: cfg.llm.model, apiKey: cfg.llm.apiKey }),
      tts: speech,
      turnHandling: {
        // Both are pinned to the models in this process: left to choose, a dev run tries LiveKit's hosted ones first.
        turnDetection: new inference.TurnDetector({ version: "v1-mini" }),
        // Half a second of voice before the agent stops, so a cough or its own echo does not cut it off; cut off by nothing, it carries on after a second.
        interruption: { mode: "vad", minDuration: 500, falseInterruptionTimeout: 1000, resumeFalseInterruption: true },
        endpointing: { minDelay: cfg.endpointingMs },
      },
    });

    // Whether the operator has been told the model cannot be reached, and whether that is being said now.
    let warned = false;
    let warning = false;
    // When the agent last spoke, for telling its own voice in the microphone from the operator's.
    let spokeUntil = 0;
    session.on(voice.AgentSessionEventTypes.AgentStateChanged, (ev) => {
      if (ev.oldState === "speaking" || ev.newState === "speaking") spokeUntil = Date.now();
      // A reply got through: the next failure is news again.
      if (ev.newState === "speaking" && !warning) warned = false;
      if (ev.oldState === "speaking" && ev.newState !== "speaking") console.log(`[voice] agent stopped speaking (${session.userState === "speaking" ? "talked over" : "done"})`);
    });
    if (whisper) whisper.overAgent = (startedAt) => session.agentState === "speaking" || spokeUntil >= startedAt - ECHO_TAIL_MS;

    // End of the operator's speech to the first audio sent back, per reply, with where it went.
    let heard: llm.MetricsReport | undefined;
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (item.type !== "message") return;
      if (DEBUG) console.log(`[voice] ${item.role}: ${item.textContent ?? ""}`);
      if (item.role === "user") heard = item.metrics;
      // The window keeps the voice's own lines beside the thread's chat. What was cut short is told as far as it was spoken.
      const spoken = item.role === "assistant" ? (item.textContent ?? "").trim() : "";
      if (spoken) void ctx.room.localParticipant!.performRpc({ destinationIdentity: operator.identity, method: RPC.said, payload: JSON.stringify({ text: spoken }) }).catch(() => undefined);
      const m = item.metrics;
      if (item.role !== "assistant" || m?.e2eLatency === undefined) return;
      console.log(`[voice] reply latency ${ms(m.e2eLatency)} (turn end ${ms(heard?.endOfTurnDelay)}, of it transcript ${ms(heard?.transcriptionDelay)}; llm first token ${ms(m.llmNodeTtft)}; speech first audio ${ms(m.ttsNodeTtfb)})`);
    });
    // A refused key or an unreachable model would leave the call silent: say so, once.
    session.on(voice.AgentSessionEventTypes.Error, (ev) => {
      // Only the error's own words: the whole object carries what was said on the call.
      console.error("[voice]", (ev.error as { type?: string }).type ?? "error", String((ev.error as { error?: unknown }).error ?? ev.error).slice(0, 300));
      if ((ev.error as { type?: string }).type !== "llm_error" || warned) return;
      warned = true;
      warning = true;
      void session
        .say(SAYS.noModel)
        .waitForPlayout()
        .catch(() => undefined)
        .finally(() => (warning = false));
    });
    // A session that gave up after repeated failures hears and says nothing: the agent leaves, so the window ends the call
    // and does not show one that is dead.
    session.on(voice.AgentSessionEventTypes.Close, () => ctx.shutdown("the voice session closed"));

    // The window reports the thread's turn ending. The news waits
    // for a pause, so it never talks over the operator. Spoken over, it is not
    // said again: it is in the conversation by then, and the next reply has it.
    const news: string[] = [];
    let telling = false;
    let pause: NodeJS.Timeout | undefined;
    const quiet = () => session.userState !== "speaking" && (session.agentState === "listening" || session.agentState === "idle");
    const tell = async () => {
      if (telling || !quiet()) return;
      const next = news.shift();
      if (!next) return;
      telling = true;
      try {
        // Given as a turn of the conversation: a small model answers nothing to instructions that follow its own last words.
        await session.generateReply({ userInput: next }).waitForPlayout();
      } finally {
        telling = false;
        settle();
      }
    };
    const settle = () => {
      clearTimeout(pause);
      if (news.length > 0) pause = setTimeout(() => void tell(), NEWS_PAUSE_MS);
    };
    session.on(voice.AgentSessionEventTypes.AgentStateChanged, settle);
    session.on(voice.AgentSessionEventTypes.UserStateChanged, settle);
    ctx.room.localParticipant!.registerRpcMethod(RPC.news, async (data) => {
      const said = JSON.parse(data.payload) as { kind?: string; text?: string };
      if (DEBUG) console.log(`[voice] news ${data.payload}`);
      news.push(fill(SAYS.threadNews, { outcome: OUTCOMES[said.kind ?? ""] ?? "said something new", message: said.text ?? "" }));
      settle();
      return "";
    });

    // The room's audio arrives at whisper's own rate, so nothing resamples it.
    await session.start({ agent, room: ctx.room, inputOptions: { audioSampleRate: 16000 }, record: false });
    // Nothing is said until the operator speaks: the call opens listening.
  },
});

// One operator, one call: a busy computer is no reason to turn it down, and
// a single warm job process is enough. The health port is this computer's
// alone; the app hands over a free one, since the library reads 0 as its
// fixed default, which a second copy of the agent would find taken.
cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), loadThreshold: Number.POSITIVE_INFINITY, numIdleProcesses: 1, host: "127.0.0.1", port: Number(process.env.VOICE_AGENT_PORT) || 8081 }));
