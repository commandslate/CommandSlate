// CommandSlate's voice call: a LiveKit Agents worker whose every model runs on
// this computer. It hears the operator (VAD, whisper.cpp), thinks with a local
// LLM and speaks through the app's own TTS sidecar. It does no work itself:
// its tools ask the CommandSlate window in the call, over LiveKit RPC, to
// start, message and read threads, and the window tells it when one finishes.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { type JobContext, ServerOptions, cli, defineAgent, inference, llm, voice } from "@livekit/agents";
import * as openai from "@livekit/agents-plugin-openai";
import { z } from "zod";

import { config } from "./config.ts";
import { SidecarTTS } from "./synth.ts";
import { WhisperSTT } from "./whisper.ts";

/** The calls between this worker and the window; `client/src/renderer/voice/call.ts` holds the other end. */
const RPC = { threads: "cs.voice.threads", start: "cs.voice.start", tell: "cs.voice.tell", read: "cs.voice.read", news: "cs.voice.news" } as const;

/** Starting a thread can make a worktree first. */
const RPC_TIMEOUT_MS = 45_000;

/** How long the call must be quiet before a thread's news is spoken. */
const NEWS_PAUSE_MS = 700;

// The app runs a bundled copy of this file and says where its prompts are.
const PROMPTS = process.env.VOICE_PROMPTS_DIR || join(dirname(fileURLToPath(import.meta.url)), "..", "..", "prompts", "voice-call");

/** A prompt file without its final newline, as the engine reads them. */
const prompt = (name: string) => readFileSync(join(PROMPTS, `${name}.md`), "utf8").replace(/\r\n/g, "\n").replace(/\n$/, "");

/** Fills `{{slots}}` literally; a value's own braces are never filled again. */
const fill = (text: string, values: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (whole, key: string) => values[key] ?? whole);

// Read as the worker starts, so a missing prompt stops it there and not in the middle of a call.
const SAYS = {
  instructions: prompt("instructions"),
  greeting: prompt("greeting"),
  threadNews: prompt("thread_news"),
  listThreads: prompt("tools/list_threads"),
  startThread: prompt("tools/start_thread"),
  messageThread: prompt("tools/message_thread"),
  readThread: prompt("tools/read_thread"),
};

const OUTCOMES: Record<string, string> = { finished: "finished its turn", failed: "failed", needsYou: "stopped to ask the operator something" };

/** `VOICE_DEBUG=1` prints what was heard, said and asked of the window. Off by default: it is the operator's conversation. */
const DEBUG = process.env.VOICE_DEBUG === "1";

const ms = (seconds: number | undefined) => (seconds === undefined ? "-" : `${Math.round(seconds * 1000)}ms`);

export default defineAgent({
  entry: async (ctx: JobContext) => {
    const cfg = config();
    const speech = cfg.tts.kind === "sidecar" ? new SidecarTTS(cfg.tts) : new openai.TTS({ baseURL: cfg.tts.url, model: cfg.tts.model, voice: cfg.tts.voice as never, apiKey: cfg.tts.apiKey, sampleRate: cfg.tts.sampleRate });
    speech.prewarm();

    await ctx.connect();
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

    const agent = voice.Agent.create({
      instructions: SAYS.instructions,
      tools: [
        llm.tool({ name: "list_threads", description: SAYS.listThreads, execute: () => ask(RPC.threads, {}) }),
        llm.tool({
          name: "start_thread",
          description: SAYS.startThread,
          parameters: z.object({ task: z.string().describe("The task, in the operator's words") }),
          execute: ({ task }) => ask(RPC.start, { task }),
        }),
        llm.tool({
          name: "message_thread",
          description: SAYS.messageThread,
          parameters: z.object({ thread: z.string().describe("The thread's title, or the words of it the operator used"), message: z.string().describe("What to tell its agent") }),
          execute: ({ thread, message }) => ask(RPC.tell, { thread, message }),
        }),
        llm.tool({
          name: "read_thread",
          description: SAYS.readThread,
          parameters: z.object({ thread: z.string().describe("The thread's title, or the words of it the operator used") }),
          execute: ({ thread }) => ask(RPC.read, { thread }),
        }),
      ],
    });

    const session = new voice.AgentSession({
      stt: new WhisperSTT(cfg.stt),
      llm: new openai.LLM({ baseURL: cfg.llm.url, model: cfg.llm.model, apiKey: cfg.llm.apiKey }),
      tts: speech,
      turnHandling: {
        // Both are pinned to the models in this process: left to choose, a dev run tries LiveKit's hosted ones first.
        turnDetection: new inference.TurnDetector({ version: "v1-mini" }),
        interruption: { mode: "vad", minDuration: 300 },
        endpointing: { minDelay: cfg.endpointingMs },
      },
    });

    // End of the operator's speech to the first audio sent back, per reply, with where it went.
    let heard: llm.MetricsReport | undefined;
    session.on(voice.AgentSessionEventTypes.ConversationItemAdded, (ev) => {
      const item = ev.item;
      if (item.type !== "message") return;
      if (DEBUG) console.log(`[voice] ${item.role}: ${item.textContent ?? ""}`);
      if (item.role === "user") heard = item.metrics;
      const m = item.metrics;
      if (item.role !== "assistant" || m?.e2eLatency === undefined) return;
      console.log(`[voice] reply latency ${ms(m.e2eLatency)} (turn end ${ms(heard?.endOfTurnDelay)}, of it transcript ${ms(heard?.transcriptionDelay)}; llm first token ${ms(m.llmNodeTtft)}; speech first audio ${ms(m.ttsNodeTtfb)})`);
    });
    session.on(voice.AgentSessionEventTypes.Error, (ev) => console.error("[voice]", ev.error));

    // The window reports a thread this call started or messaged. The news waits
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
      const said = JSON.parse(data.payload) as { title?: string; kind?: string; text?: string };
      if (DEBUG) console.log(`[voice] news ${data.payload}`);
      news.push(fill(SAYS.threadNews, { title: said.title ?? "", outcome: OUTCOMES[said.kind ?? ""] ?? "something new", message: said.text ?? "" }));
      settle();
      return "";
    });

    // The room's audio arrives at whisper's own rate, so nothing resamples it.
    await session.start({ agent, room: ctx.room, inputOptions: { audioSampleRate: 16000 }, record: false });
    // As a turn, not as instructions: the model then keeps what it has read of the prompt, and the first real reply does not wait on reading it again.
    session.generateReply({ userInput: SAYS.greeting });
  },
});

// One operator, one call: a busy computer is no reason to turn it down.
// One operator, one call: a single warm job process, and a health port
// that is this computer's alone and never a fixed one another program holds.
cli.runApp(new ServerOptions({ agent: fileURLToPath(import.meta.url), loadThreshold: Number.POSITIVE_INFINITY, numIdleProcesses: 1, host: "127.0.0.1", port: 0 }));
