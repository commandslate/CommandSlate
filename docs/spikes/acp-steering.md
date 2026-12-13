# Spike: steering Grok and Antigravity over ACP

Date: 2026-12-09. Question: can CommandSlate steer (send a message into a reply
in flight) the two `Turns::PerTurn` harnesses, Grok and Antigravity, over ACP?
Research only: no engine or client code was changed.

Tools used (kept here): `acp_probe.py` drives one ACP agent over stdio through
one scenario (`cancel`, `resume`, `concurrent`, each with an essay turn or a
`--tools` turn of six `sleep 4` shell calls) and logs every line with a
timestamp; `acp_timeline.py` prints a log as a timeline. Raw logs stayed in the
thread's scratch folder (they carry local paths and the host name); the
snippets below are cut from them.

## Recommendation

| Harness | Mode | One line of evidence |
| --- | --- | --- |
| Antigravity (`agy acp`, 1.5.27) | **Join** (and Interrupt as the stop/fallback) | A second `session/prompt` mid-turn resolved the first with `end_turn` in 6 ms and the steer landed at the next model step: step 2 of 6 ran, steps 3–6 never did, the turn ended `BANANA`. `session/cancel` answered `cancelled` in 9–10 ms and a re-prompt in the same session recalled `PERIWINKLE`. |
| Grok (`grok agent stdio`, 2.0.15) | **None for now (untested)** | Not signed in on this Mac (`grok whoami`: `Not logged in`), so `session/new` returns `-32000 Authentication required`. Initialize does advertise `sessionCapabilities.resume` and `_meta.cancelRewind: true`, and the TUI has a native "steer" follow-up, so Interrupt/Join are likely; rerun the probes once signed in. |

## Antigravity

### How it was started

```
agy acp --dangerously-skip-permissions
```

The same as the engine (`rust/engine/src/thread_chat.rs` `antigravity_turn`)
minus `--gemini-dir` and `--add-dir`: the probes ran on the default `~/.gemini`
home, which is signed in. Probe commands, from a scratch cwd:

```
acp_probe.py cancel                 --log agy-cancel.jsonl            -- agy acp --dangerously-skip-permissions
acp_probe.py cancel --tools --delay 6 --log agy-cancel-tools.jsonl    -- agy acp --dangerously-skip-permissions
acp_probe.py resume --method session/resume --session <id> ...        -- agy acp --dangerously-skip-permissions
acp_probe.py resume --method session/load   --session <id> ...        -- agy acp --dangerously-skip-permissions
acp_probe.py concurrent             --log agy-concurrent.jsonl        -- agy acp --dangerously-skip-permissions
acp_probe.py concurrent --tools --delay 6 --log agy-concurrent-tools.jsonl -- agy acp --dangerously-skip-permissions
```

### Capabilities (initialize)

```json
"agentCapabilities": {"loadSession": true, "load_session": true,
  "sessionCapabilities": {"resume": {}, "close": {}, "load": {}, "list": {}, "additionalDirectories": {}, "fork": {}},
  "session_capabilities": { ...same, snake_case duplicate... }, ...},
"agentInfo": {"name": "Antigravity ACP Server", "version": "1.5.27"}
```

Nothing cancel-specific is advertised (ACP has no capability for
`session/cancel`; it is a baseline notification). `resume` and `load` are both
offered.

### 1. `session/cancel` ends the turn with `cancelled`, fast, and the session lives on

Essay turn (cancel 3 s into the streamed text):

```
first text at 9.12s after prompt
prompt#1 answered 0.009s after session/cancel: {"result": {"stopReason": "cancelled", "usage": {"inputTokens": 9459, "outputTokens": 1045, ...}}, "id": 3}
text streamed before stop: 1501 chars
text streamed 3s after answer: 1501 chars          <- no late chunks after the answer
prompt#2 answered after 4.00s: {"result": {"stopReason": "end_turn", ...}, "id": 4}
prompt#2 text: 'PERIWINKLE'                          <- context kept
```

Tool turn (cancel between tool calls, after step 1 finished):

```
6.124  update tool_call  run_command "sleep 4 && echo step 1"
10.278 update tool_call_update (step 1 done)
12.195 out  session/cancel
12.205 in   {"result": {"stopReason": "cancelled", ...}, "id": 3}     <- 10 ms
15.262 out  session/prompt "What was the secret word..."
19.648 in   {"result": {"stopReason": "end_turn"}, "id": 4}           text: PERIWINKLE
```

Answer: yes. `cancelled` comes back within ~10 ms, no updates trail it, the
cancelled prompt's `usage` is still reported, and the next `session/prompt` in
the same process and session is accepted at once and keeps the conversation.
(Not tested: cancel while a tool call is mid-run, i.e. whether a running
`sleep` is killed.)

### 2. A second `session/prompt` after a turn, and after resume/load in a fresh process

- Same process, after a finished or cancelled turn: accepted at once (above).
- Fresh process, `session/resume` on the cancelled session: answered in 1.19 s,
  then a prompt answered `end_turn` in 7.08 s with `PERIWINKLE`.
- Fresh process, `session/load` on the same session: answered in 1.17 s (it
  replays the history as `session/update`s first: 18 log lines against
  resume's 11), then a prompt answered `end_turn` in 2.92 s with `PERIWINKLE`.

Answer: yes, both. So a per-turn process (today's model) can also cancel, exit
and resume; the history the cancelled turn produced is kept.

### 3. A second `session/prompt` while one is in flight: it **joins**

Neither an error nor a plain queue. The moment the second prompt arrives, the
first `session/prompt` request is answered `end_turn`; the agent loop carries on
and everything after is reported under the second request, which ends when the
whole (joined) turn ends. The new message is read at the agent's next model
step, not after the turn.

Tool turn (steer sent after step 1's result, while the model was writing):

```
5.669  update tool_call  run_command "sleep 4 && echo step 1"
9.797  update tool_call_update (step 1 done)
11.744 out  session/prompt id 4 "Stop running any more commands right now and reply with the single word BANANA."
11.749 in   {"result": {"stopReason": "end_turn", "usage": {...}}, "id": 3}   <- prompt#1 closed in 5 ms
11.976 update agent_message_chunk "done 1"
12.579 update tool_call  run_command "sleep 4 && echo step 2"              <- the step already decided
16.714 update tool_call_update (step 2 done)
19.543 update agent_message_chunk "\n\nBANANA"                            <- steer read at the next step
19.623 in   {"result": {"stopReason": "end_turn", ...}, "id": 4}
```

Steps 3–6 never ran. Essay turn (no tools, one long model call): prompt#1
answered `end_turn` in 2 ms with **no** `usage`, the essay kept streaming for
50 s under request 4, then `\n\nBANANA` was appended and request 4 ended
`end_turn`. So a steer cannot cut a single long model call short; it lands at
the next step boundary (tool result or end of generation), as Claude's stdin
steering does.

### Antigravity quirks

- On a join, the first request's answer is `end_turn`, not a distinct reason;
  the client must know it sent a second prompt to tell "joined" from "done".
  Its `usage` is present when the join landed between steps, absent when it
  landed mid-generation; the second request's `usage` covers the rest.
- All updates carry the same `sessionId`; nothing in the stream marks where the
  steer was read (no `user_message_chunk` echo). The text before and after the
  boundary runs together (`...lighthouses...\n\nBANANA`).
- Capabilities are sent twice, camelCase and snake_case.
- `session/load` replays history; `session/resume` does not. The engine already
  prefers resume (`antigravity_chat.rs`).

### What Antigravity steering needs in the engine (for the implementing thread)

Join: keep the `agy acp` process open for the turn (it already is, the driver
just waits for the prompt answer) and write a further `session/prompt` on the
same session when the operator steers; treat the earlier request's `end_turn`
as "joined", keep streaming, and end the turn on the last request's answer.
Interrupt (stop, or a fallback): send `{"method":"session/cancel","params":{"sessionId":...}}`
instead of killing the process, wait ~1 s for `stopReason: "cancelled"`, then
`session/prompt` again; the fake `stopped_line` in `thread_chat.rs` would no
longer be needed for Antigravity.

## Grok

### How it would be started

The engine does not use ACP for Grok today: `grok_turn` in
`rust/engine/src/thread_chat.rs` runs `grok -p <words> --no-auto-update
--always-approve --output-format streaming-json [--resume|--session-id]` per
turn; `chat/grok.rs` can already decode ACP lines. Grok's ACP mode, per its own
docs (`~/.grok/docs/user-guide/15-agent-mode.md`) and as run here:

```
grok agent --always-approve stdio
```

(Agent options go between `agent` and the mode. `yoloMode: true` on
`session/new|load|resume` is the per-session equivalent. `GROK_HOME` picks the
home, as the engine already sets.)

### What was observed

```
initialize -> "agentCapabilities": {"loadSession": true,
   "sessionCapabilities": {"list": {}, "resume": {}, "close": {}}, ...,
   "_meta": {"x.ai/session/turns/list": true, "x.ai/hooks": {...}}},
 "authMethods": [{"id": "grok.com", ...}],
 "_meta": {"agentVersion": "2.0.15", "cancelRewind": true, ...}
session/new -> {"code": -32000, "message": "Authentication required", "data": "no auth method id provided"}
```

`grok whoami` reports `Not logged in` for `~/.grok` and for both CommandSlate
pane homes in this workspace (`agent-homes/grok/agent-chat`,
`agent-homes/grok/team-mate-*`); no `XAI_API_KEY` is set. Signing in is a
browser flow (`grok login`), so the three questions were not answered live.

### What the docs suggest (unverified)

- `_meta.cancelRewind: true` in initialize suggests `session/cancel` is
  supported and rewinds the cancelled turn.
- `sessionCapabilities.resume` and `loadSession` are offered, like Antigravity.
- The TUI has a native steer: `[ui].follow_up_behavior = "steer"` "injects at
  the next tool/model safe gap", and subagent messages have `steer` ("joins the
  current turn at its next safe point"), `interject` and `queue` deliveries
  (`user-guide/05-configuration.md`, `16-subagents.md`). The agent core can
  join a running turn; whether a second ACP `session/prompt` reaches that path
  (or errors, or queues) is the open question.

### Recommendation

**None** until tested. To finish: sign a Grok home in (`grok login`, or
`GROK_HOME=<pane home>` already signed in), then run

```
acp_probe.py cancel              --log grok-cancel.jsonl          -- grok agent --always-approve stdio
acp_probe.py cancel --tools      --log grok-cancel-tools.jsonl    -- grok agent --always-approve stdio
acp_probe.py resume --session <id from cancel> --log grok-resume.jsonl -- grok agent --always-approve stdio
acp_probe.py concurrent --tools  --log grok-concurrent-tools.jsonl -- grok agent --always-approve stdio
```

If cancel answers `cancelled` and the re-prompt keeps context, Grok qualifies
for Interrupt, but only after moving its driver from `grok -p` to ACP (an
`antigravity_chat`-style driver); a concurrent prompt that joins as
Antigravity's does would make it Join.
