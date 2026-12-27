# ACP agents tried for real

Settings > Connections > Other agents runs any agent that speaks the Agent
Client Protocol over stdio (`acpa1`, `rust/engine/src/providers/added.rs`).
This page says which real agents were run, how far, and what is left.

Tried on Linux x86_64 with CommandSlate 0.1.33 and the fixes that came with
this page, on 27 December 2026. Both agents ran with a scratch home and no
account.

| Agent | Version | From | Command |
| --- | --- | --- | --- |
| Gemini CLI | 0.74.1 | npm `@google/gemini-cli` | `gemini --acp` |
| Goose | 1.64.0 | GitHub release, `aaif-goose/goose` | `goose acp` |

## Results

**Scripted** means the real agent talking to a small local server that plays
its model, so everything but the model's own judgement is real. No step
got an answer from a hosted model.

| Step | Gemini CLI | Goose |
| --- | --- | --- |
| Launch, `initialize`, protocol version 1 | Works | Works |
| New session; `session/load` resumes it, replay hidden | Works | Works |
| Ending the process by closing its input | Works | Works |
| Models listed and picked | Works (`session/set_model`) | Works (config option) |
| Modes offered | default, autoEdit, yolo, plan | auto, approve, smart_approve |
| Adding it signed out | Says it is not signed in, with the ways to | Says no provider is set, and to run `goose configure` |
| Signed out in a chat | Shows "Could not load the default credentials." | Shows "Authentication required" |
| Streamed reply | Works, scripted | Works, scripted |
| Ask each time: a file write and an edit wait for a yes | Works, scripted | Works, scripted; was broken |
| Refusing a command | Works, scripted: it did not run | Works, scripted: it did not run |
| Full access: write and edit with no card | Works, scripted | Works, scripted |
| CommandSlate's own tools | Works, scripted, in a trusted folder only | Works, scripted |
| Stop | Works, scripted: `cancelled` in under 0.1 s | Works, scripted: `cancelled` in under 0.1 s |
| Agent killed mid-turn | Says so in the chat; the next message resumes | Says so in the chat; the next message resumes |
| A turn on a real model | Not run: needs an account | Works, on Qwen3 1.7B run locally by llama.cpp: asked, wrote the file, remembered it on the next turn |

Not tried: macOS and Windows, a browser sign-in, attachments, several repos in
one thread, the card `show_in_chat` draws, and any other agent.

## Good to know

- **Ask each time.** ACP does not fix the names of modes, so an agent's asking
  mode is found by the names agents use (`asking_mode` in
  `antigravity_chat.rs`). An agent whose modes have other names keeps the mode
  it opens in, and may then not ask. Check a new agent with a file write first.
- Even in its asking mode, Gemini CLI runs commands it holds to be safe, such
  as `echo`, without asking.
- **Always allow** is the agent's to keep, and it may outlive the thread.
  Goose keeps it for the whole tool, in its own settings.
- **Gemini CLI and trusted folders.** In a folder it does not trust, Gemini CLI
  starts no MCP servers, so CommandSlate's tools are missing. Trust the folder
  the worktrees are in (`~/.cs/wt` unless it was moved) from Gemini's own
  `/permissions`, or add `GEMINI_CLI_TRUST_WORKSPACE=true` to the agent's
  environment variables, which trusts every folder it is run in.
- Gemini CLI writes only inside the folder it starts in, and is not told of a
  thread's other repos.

## Finishing the check with an account

Gemini CLI:

1. Run `gemini` in a terminal and sign in with Google, or put
   `GEMINI_API_KEY=<key>` in the agent's environment variables when adding it.
2. Settings > Connections > Add agent, command `gemini --acp`.

Goose:

1. Run `goose configure` in a terminal and pick a provider and a model.
2. Settings > Connections > Add agent, command `goose acp`.

Then, for each, start a thread on **Ask each time** and check that:

1. a question is answered as it is written;
2. "Create notes.txt with one line in it" shows an approval card, and the file
   is there only after Allow;
3. a command you deny does not run;
4. "Show notes.txt in the chat" draws a card, which proves CommandSlate's tools
   reach it;
5. Stop ends a long answer, and the next message still knows the conversation.
