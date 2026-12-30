# voice

A voice call with CommandSlate, started on a thread: press the Talk button, which
stands where Send does while the thread's message box is empty, and talk. The voice answers in about a second and stays
in the conversation; work goes to that thread's agent, and its answer is
spoken back when it comes. It runs on a self-hosted [LiveKit](https://livekit.io) server and
local models, all free. Every address it uses is on this computer's loopback,
and no speech, text or audio leaves it, with two exceptions: asking for the
weather sends the place's name to Open-Meteo, and an operator who chooses to
have Claude answer (below) sends the conversation's text to Anthropic.

## Turning it on

It is off until asked for. **Settings > Voice > Voice call > Talk to
CommandSlate** installs it, with a progress bar per part and the reason and a
Try again when a part fails. Nothing below is fetched or run before that.

| Part | From | Size |
| --- | --- | --- |
| LiveKit server 1.14.1 | LiveKit's GitHub release (Linux, Windows); Homebrew's bottle of the same release on macOS, where LiveKit publishes no build | 19 to 21 MB |
| llama.cpp server b13792 | llama.cpp's GitHub release | 18 to 28 MB |
| Node 24.24.0, for the agent | nodejs.org | 38 to 59 MB |
| The voice agent's packages | the npm registry, exactly the ones `package-lock.json` names | about 290 MB unpacked |
| Language model | Qwen3 4B (or 8B), Q4_K_M, from Qwen's Hugging Face repository | 2.5 GB (5 GB) |
| Speech models | the call's whisper model (small.en, from whisper.cpp's Hugging Face repository), dictation's, and Kokoro's model with the chosen voice (or a Piper voice), when not already there | about 665 MB |

Each download is pinned to a version and checked against a pinned hash
(`client/src/main/voice/callInstall.ts`, `client/src/shared/voiceCall.ts`)
before it is used, and lands under `<data>/voice/`. No install script runs
and npm is not needed on the computer. The agent gets a Node of its own
because the app's executable, run as Node, already holds a WebRTC and the
agent's LiveKit library would load a second into the same process.

The servers run only around a call. Pressing Talk starts them (a few
seconds), and they stop five minutes after the last call ends, when the call
is turned off, and when the app quits. The same settings choose the language
model and the voice, and under Advanced the server's port and **Remove**,
which turns the call off and deletes what the install fetched.
`<data>/voice/call.log` holds the last run's output, without what was said.

## What it is made of

| Stage | What | Why |
| --- | --- | --- |
| Transport | `livekit-server`, bound to 127.0.0.1 | Self-hosted WebRTC, with echo cancellation in the window |
| Voice activity, end of turn | Silero VAD and LiveKit's `v1-mini` turn detector, both run in the agent | Barge-in and not cutting in on a pause |
| Speech to text | whisper.cpp `whisper-server`, `ggml-small.en-q5_1.bin`, given the call's vocabulary (`prompts/voice-call/vocabulary.md`) and the thread's name as a hint | About 0.3 s a turn on Metal. base.en took 0.12 s and garbled names and coding words on a noisy line; large-v3-turbo took 1.3 to 1.9 s |
| Language model | llama.cpp `llama-server`, Qwen3 4B with thinking off | First token in about 0.1 s; calls tools as asked; Apache-2.0 |
| Text to speech | the app's `kokoro-synth` sidecar with a Kokoro voice (Heart by default) | Sounds like a person; 0.15 to 0.9 s to a reply's first audio, growing with the length of its opening clause. The model pads each utterance with about 0.3 s of silence before and 0.45 s after and makes all of it before any is heard, so `src/synth.ts` trims the padding to a short pause and speaks a long opening sentence as its first clause and the rest. A Piper low or medium voice is offered as the quick choice: about 0.07 s, and flatter |

Measured on an Apple M4 with 16 GB, from the end of the caller's speech to the
first audio back, as the agent logs it in the app: **0.9 to 1.0 s** for a
plain reply (a call's first included), 1.6 to 2.2 s when the reply needs a
tool. A call is live about 5 s after pressing Call while the servers
start, and at once while they are still up. The agent stops
speaking about 0.3 s after it is talked over. The agent logs each reply's own
breakdown (`reply latency ...`).

### Claude instead of the local model

Settings > Voice > Voice call > Answer with can be set to Claude, on the
operator's own Anthropic API key (Haiku 5.5 by default, or Sonnet 5.6). Only
the language model changes: speech to text, the voice and the LiveKit server
stay on this computer, and llama.cpp and the Qwen model are neither fetched
nor started. What is said reaches Anthropic as text, never as audio, and each
call is billed to the key. There are two ways to authorise it. Sign in with Claude starts the browser
sign-in of Anthropic's own `ant` CLI, which must be installed; the app never
reads that sign-in's token, and the agent asks `ant` for it when a call
begins and every few minutes after, since it is short-lived. Or paste an API
key, which is used first when both are there. The key is encrypted with the OS keychain in
`<data>/voice/claude-key`; it goes to the agent in its environment when a call
starts, and never into the settings file, the log or a window. The agent
answers through `@livekit/agents-plugin-anthropic`, with thinking off on Haiku
and at low effort on Sonnet, which cannot turn it off.

### ElevenLabs instead of the local voice or hearing

Settings > Voice > Voice call > Speak with can be set to ElevenLabs, on the
operator's own ElevenLabs API key. Only the voice changes: no Kokoro or Piper
voice is fetched and the speech sidecar is not started. What the call says
reaches ElevenLabs as text and is billed to the key. The key is kept as the
Claude one is, in `<data>/voice/elevenlabs-key`, and goes to the agent in its
environment. Once a key is saved the app asks ElevenLabs for the account's
voices and lists them; with none chosen, ElevenLabs' default voice speaks. The
agent speaks through `@livekit/agents-plugin-elevenlabs` on its default model.
Delivery sets how much feeling the voice speaks with: Expressive (the
default) lowers the voice's stability and raises its style, and adds
`prompts/voice-call/expressive.md` to the instructions so the words carry
feeling for it to speak; Steady holds it even.
`VOICE_ELEVEN_URL` points the app and the agent at another address, for a
stand-in server.

Hear with, beside it, can be set to ElevenLabs on the same key: the
operator's speech then reaches ElevenLabs as audio, transcribed as it is
spoken by `scribe_v2_realtime` with the call's vocabulary as key terms, and
no whisper-server is started.

Models tried and left: Qwen2.5 3B is as quick but its licence is
research-only and it calls tools it should not; `llama3.2:3b` does the same;
Qwen3 needs llama.cpp's `--reasoning off`, since Ollama's OpenAI endpoint
cannot turn its thinking off.

The agent's own voice can come back through the microphone and be heard as
the operator, which makes it cut in on itself. Words whisper is unsure of
(`src/whisper.ts`) that were heard while the agent spoke are dropped, the
agent stops only for half a second of voice, and stopped for nothing it
carries on after a second. The call log says when words were dropped and why
the agent stopped speaking, never the words.

## How it reaches the thread

A call is bound to the thread it was started on, one call at a time. The
voice agent has no access to the engine. The voice says nothing until the operator speaks. What it says is also written into the thread's chat as it is said, marked with a waveform, for as long as the window is open; the thread's own record does not hold it. A room holds one voice: an agent that finds another there leaves, and the window plays the first agent's audio only. As the call begins it asks the app
window in the same room, over LiveKit RPC, how the thread stands
(`cs.voice.thread`: its title, state, checkouts, last few turns and its
agent's latest message), and its tools go the same way: `read_thread` asks again, and `message_agent`
(`cs.voice.tell`) has the window send the thread's agent a message through
the store's own action, exactly as typing it would, so it shows in the chat.
`ask_agent` (`cs.voice.ask`) is how the voice knows the code: the window puts
the question to the thread's agent on the side, a fork of its session that a
running turn neither holds up nor notices, and sends the answer back as
`cs.voice.news`. Only a thread on Claude Code can be asked this way.
Another tool, `get_weather` (`src/weather.ts`), is the agent's own: it asks
Open-Meteo's geocoder and forecast, which need no key, for a place the
operator names. The agent has no web search; for anything else that needs
looking up it offers to ask the thread's agent.
When the thread's turn ends, fails or stops to ask, the window sends
`cs.voice.news` with the agent's last message, and the voice agent speaks a
short summary once the call has been quiet for a moment. While the call is
up, the bottom bar shows what the voice is doing, with mute and End,
wherever in the app the operator goes.

- `src/agent.ts`: the agent: session, tools, news, the latency log.
- `src/whisper.ts`, `src/synth.ts`: the speech-to-text and text-to-speech
  adapters. `src/config.ts`: the settings below.
- `../prompts/voice-call/`: every word the voice model is given.
- `../client/src/main/voice/callService.ts`: the switch, the install's steps
  and the servers' lifecycle. `callInstall.ts`: what is fetched and how it is
  checked. `call.ts`: the room token, minted from
  `<data>/voice/livekit-keys.yaml`, a random key made on this computer (mode
  0600). Only a loopback server is ever called.
- `../client/src/renderer/voice/call.ts`: the call in the window.
  `CallButton.tsx`: the Talk button in a thread's composer, in Send's place while the box is empty. `CallBar.tsx`: the bar
  floating over the window while the operator is on another thread or page,
  with the call's thread and the way back to it. `CallSegment.tsx`: the
  bottom bar while a call is up. `callSetup.ts` and
  `settings/_components/VoiceCallGroup.tsx`: its settings.

The client's build bundles `src/agent.ts` to `client/dist/voice-call/` with
this folder's `package-lock.json` and the prompts; a new dependency here is
installed on operators' computers from that lockfile.

## Working on the agent

`node dev.mjs` runs a stack by hand, for changing the agent without building
the app: LiveKit from your PATH (`brew install livekit`), Ollama for the
model, whisper.cpp and the agent straight from `src/` (Node 23.6 or later).

```bash
cd voice && npm ci && node dev.mjs
```

While it runs, a call from the app (the call must be on in Settings) goes
to it and starts nothing of its own. A development app with its own data
folder needs the same folder here: `COMMANDSLATE_DATA_DIR=<folder> node
dev.mjs`. Stopped and started again at once, it can find the old LiveKit
server still closing and exit; wait a few seconds.

Its environment variables, each stage swappable:

| Variable | Default | |
| --- | --- | --- |
| `VOICE_LLM_MODEL` | `qwen2.5:3b` | An Ollama model that supports tools |
| `VOICE_LLM_URL`, `VOICE_LLM_KEY` | Ollama on 11434 | Any OpenAI-compatible chat endpoint |
| `VOICE_LLM_PROVIDER` | `local` | `claude` answers with `VOICE_LLM_MODEL` (a Claude model id) on the API key in `VOICE_LLM_KEY` |
| `VOICE_WHISPER_MODEL` | `ggml-base.en.bin` | A model file in the app's `whisper` folder |
| `VOICE_STT_URL`, `VOICE_STT_MODEL`, `VOICE_STT_KEY` | the whisper-server it starts | An OpenAI-compatible transcription endpoint |
| `VOICE_TTS_ENGINE` | `piper` | `piper` or `kokoro` |
| `VOICE_TTS_VOICE`, `VOICE_TTS_SPEED` | the first low or medium Piper voice found | |
| `VOICE_TTS_BIN` | the built or installed `kokoro-synth` | |
| `VOICE_TTS_URL`, `VOICE_TTS_MODEL`, `VOICE_TTS_KEY`, `VOICE_TTS_RATE` | none | An OpenAI-compatible speech endpoint instead of the sidecar |
| `VOICE_ENDPOINTING_MS` | `300` | The shortest silence that ends a turn |
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | |
| `VOICE_DEBUG` | off | `1` logs transcripts, tool calls and news |

`npm run check` typechecks the agent.
