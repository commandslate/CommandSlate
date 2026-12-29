# voice

A voice call with CommandSlate: press **Call** in the desktop app's bottom bar
and talk. It runs on a self-hosted [LiveKit](https://livekit.io) server and
local models; every address it uses is on this machine's loopback, and no
speech, text or audio leaves it.

It is a development stack: nothing here is packaged with the app yet. The app
shows the Call button always and says "Voice calls are not set up" until this
stack has run once.

## Run it

Once:

```bash
brew install livekit
```

```bash
brew install ollama
```

(On Linux, `livekit-server` and Ollama come from their own installers.) Node
23.6 or later is needed, since the worker runs its TypeScript directly. The
speech models are the app's own: download a Whisper model and a Piper (or
Kokoro) voice in **Settings > Voice** of an installed CommandSlate first.

Then, each time:

```bash
cd voice && npm ci && node dev.mjs
```

`dev.mjs` starts the LiveKit server, whisper.cpp's server, Ollama (pulling
the model on first run, about 2 GB) and the voice worker, and prints `ready`
when a call can start. Ctrl-C stops what it started. It leaves a LiveKit
server or an Ollama that was already running alone and uses it. Stopped and
started again at once, it can find the old LiveKit server still closing and
exit; wait a few seconds.

Then start CommandSlate (`cd client && npm run dev`, or the installed app once
a release carries the button) and press **Call**. A development app with its
own data folder needs the same folder here: `COMMANDSLATE_DATA_DIR=<folder>
node dev.mjs`.

## What it is made of

| Stage | Default | Why |
| --- | --- | --- |
| Transport | `livekit-server`, bound to 127.0.0.1 (`livekit.yaml`) | Self-hosted WebRTC, with echo cancellation in the window |
| Voice activity, end of turn | Silero VAD and LiveKit's `v1-mini` turn detector, both run in the worker | Barge-in and not cutting in on a pause |
| Speech to text | whisper.cpp `whisper-server`, `ggml-base.en.bin`, on port 7890 | About 0.12 s a turn on Metal |
| Language model | Ollama, `qwen2.5:3b` | First token in about 0.1 s, and it calls tools correctly |
| Text to speech | the app's `kokoro-synth` sidecar with a Piper medium voice | About 0.07 s to a sentence's first audio; Kokoro takes 0.6 to 0.9 s |

Measured on an Apple M4 with 16 GB, from the end of the caller's speech to the
first audio back, at the caller: **0.65 to 0.9 s** for a plain reply, about
1.1 s for a call's first reply, 1.6 to 2 s when the reply needs a tool. The
agent stops speaking about 0.3 s after it is talked over. The worker logs each
reply's own breakdown (`[voice] reply latency ...`).

Models tried and left: `llama3.2:3b` calls tools it should not, `qwen3:4b`
cannot have its thinking turned off through Ollama's OpenAI endpoint, and
`qwen2.5:7b` follows instructions better but takes about a second longer on
tool turns; it is the one to try if the small model misroutes requests.

## How it reaches threads

The worker has no access to the engine. Its four tools (`list_threads`,
`start_thread`, `message_thread`, `read_thread`) are LiveKit RPC calls to the
app window in the same room (`cs.voice.threads`, `.start`, `.tell`, `.read`),
and the window does the work with the store's own actions, exactly as a click
would. When a thread the call started or messaged ends its turn, the window
sends `cs.voice.news` with the agent's last message, and the worker speaks a
short summary once the call has been quiet for a moment. The conversation
carries on while threads work.

- `src/agent.ts`: the worker: session, tools, news, the latency log.
- `src/whisper.ts`, `src/synth.ts`: the speech-to-text and text-to-speech
  adapters. `src/config.ts`: the settings below.
- `../prompts/voice-call/`: every word the voice model is given.
- `../client/src/main/voice/call.ts`: mints the room token from
  `<data>/voice/livekit-keys.yaml`, a random key `dev.mjs` writes (mode 0600,
  outside the repository). Only a loopback server address is accepted.
- `../client/src/renderer/voice/call.ts`, `CallSegment.tsx`: the call in the
  window and its bottom-bar segment.

## Settings

Environment variables for `node dev.mjs`; each stage is swappable.

| Variable | Default | |
| --- | --- | --- |
| `VOICE_LLM_MODEL` | `qwen2.5:3b` | An Ollama model that supports tools |
| `VOICE_LLM_URL`, `VOICE_LLM_KEY` | Ollama on 11434 | Any OpenAI-compatible chat endpoint |
| `VOICE_WHISPER_MODEL` | `ggml-base.en.bin` | A model file in the app's `whisper` folder |
| `VOICE_STT_URL`, `VOICE_STT_MODEL`, `VOICE_STT_KEY` | the whisper-server it starts | An OpenAI-compatible transcription endpoint |
| `VOICE_TTS_ENGINE` | `piper` | `piper` or `kokoro` |
| `VOICE_TTS_VOICE`, `VOICE_TTS_SPEED` | the first low or medium Piper voice found | |
| `VOICE_TTS_BIN` | the built or installed `kokoro-synth` | |
| `VOICE_TTS_URL`, `VOICE_TTS_MODEL`, `VOICE_TTS_KEY`, `VOICE_TTS_RATE` | none | An OpenAI-compatible speech endpoint instead of the sidecar |
| `VOICE_ENDPOINTING_MS` | `300` | The shortest silence that ends a turn |
| `LIVEKIT_URL` | `ws://127.0.0.1:7880` | |
| `VOICE_DEBUG` | off | `1` logs transcripts, tool calls and news |

`npm run check` typechecks the worker.
