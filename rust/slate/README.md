# slate-agent

Two programs:

- **`slate`**: our own coding agent. Its own loop, tools, approvals, sessions
  and summaries, on any model behind an OpenAI-compatible API. It needs an API
  key or a local model: a Claude subscription only works through Claude Code.
- **`slate-agent`**: Claude Code with a smaller prompt, for that subscription.

CommandSlate ships both beside its engine (`tool/build_slate.sh`). For a
development engine, which has none beside it, or for a terminal:

```sh
cargo install --path . --root ~/.local
```

# slate

```sh
slate models                                              # what it can use
slate -p "Fix the failing test" --permission-mode acceptEdits
slate -p --resume <session id> "Now the docs"
```

In CommandSlate it is the agent "Slate" in the model picker.

## Settings

`~/.slate/config.json`; every key is optional. Without the file it uses
Ollama on this computer.

```json
{
  "base_url": "https://openrouter.ai/api/v1",
  "api_key": "...",
  "models": ["vendor/model-a", "vendor/model-b"],
  "context_window": 200000
}
```

Keep the file to yourself: `chmod 600 ~/.slate/config.json`. `models` is what
the picker shows, the first is the default; without it, what the API lists.
`SLATE_BASE_URL` and `SLATE_API_KEY` win over the file.

With Ollama, the window is the one the model was loaded with
(`OLLAMA_CONTEXT_LENGTH`). For another server it is `context_window`, else what
the server's model list says, else 128,000. A window that the instructions and
tools alone fill to 80% ends the turn with an error. Take a model that is made for tool calls: with
`llama3.2` (3B) and `phi4-mini` the loop runs, but they cannot fix a bug.

## How it works

- **Four tools:** `Bash`, `Read`, `Edit`, `Write`. MCP servers are reached
  through `find_tools` and `call_tool`, so a server with a hundred tools costs
  a list of names and not a hundred schemas. The few CommandSlate tools that
  most threads use are given in full.
- **Finish check:** a turn that used tools ends only when its plan has no open
  step and no `Stop` hook has more to ask. CommandSlate's hook asks for the
  thread's name, a project for new work, and a commit. The same thing is asked
  once, and a turn is sent on 3 times at most.
- **Approvals:** `default` asks for every change and command, `acceptEdits`
  changes files in its own folders unasked, `bypassPermissions` never asks.
  Files outside its folders, through links too, and in `.git` always count as
  outside. Bash commands are not in a sandbox.
- **Limits:** `--tools Read,Edit` leaves only those of its four,
  `--disallowedTools` and the settings' `permissions.deny` switch a tool off by
  its whole name, and `--max-turns` ends a turn after so many replies.
- **Failures:** a request that fails, or a reply that breaks off, is sent again
  3 times, after the wait the server asks for (60 seconds at most). A reply cut
  off at the output limit is gone on with.
- **Files changed meanwhile:** `Write` refuses a file that changed after it was read.
- **Tokens:** a result over 10,000 characters is cut in its middle, and the
  whole is in a file it can read. The system prompt never changes within a
  session, so the API can cache it.
- **Summaries:** at 80% of the window, the model replaces the conversation by
  its own summary of it. `/compact` does it at once.
- **Output:** `--output-format stream-json` writes Claude Code's lines, and
  `--input-format stream-json` takes its messages, approvals and interrupts.
- **Project notes:** `AGENTS.md`, else `CLAUDE.md`, of each folder it works in.

Not there: sub-agents, pictures, web search, skills, an interactive terminal,
MCP over SSE or with OAuth. Conversations stay in `~/.slate/sessions` until you
delete them.

# slate-agent, for Claude Code

Claude Code with a smaller prompt. `slate-agent` starts the `claude` that is
installed on your computer, unmodified, with documented options that make each
request smaller. Sign-in, subscription, sessions, tools, hooks, skills and the
`stream-json` output are Claude Code's own.

You need Claude Code, signed in (`slate-agent auth login`).

## Use

Every argument goes to `claude` as you typed it:

```sh
slate-agent                                   # interactive
slate-agent -p "Fix the failing test"
slate-agent -p --output-format stream-json --verbose "..."
slate-agent --resume <session id>             # either CLI resumes the other's sessions
```

One command is its own. `slate-agent stats` shows where the tokens of this
folder's newest session went, by kind and by tool; `slate-agent stats <session id>`
shows any session, one that plain `claude` ran too.

In CommandSlate: Settings > Agents > Advanced > "Start Claude Code with a smaller prompt".

## What it changes

| Default | Replace it with |
|---|---|
| A short system prompt (`src/system.txt`) | `--system-prompt` |
| No `Workflow`, `ScheduleWakeup`, `ReportFindings` or `ListAgents` tool, so no ultracode workflows or self-paced `/loop` | `--disallowedTools` or `--tools` |
| Fable, on a new conversation | `--model` or `ANTHROPIC_MODEL` |
| At most 4,000 characters of skill descriptions; with many skills Claude sees names only | `SLASH_COMMAND_TOOL_CHAR_BUDGET` |
| At most 10,000 characters of a command's output; past that Claude gets a preview and a file with all of it | `BASH_MAX_OUTPUT_LENGTH` |
| No built-in commit guide or git status snapshot | `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS=0` |

## Measured

Tokens in the first request of a one-word turn, Claude Code 2.1.355, one setup
with 151 skills and 5 MCP servers, 2026-12-22:

| | `claude` | `slate-agent` |
|---|---|---|
| Fable | 40,344 | 25,716 |
| Fable, `--strict-mcp-config` | 32,240 | 17,612 |
| Haiku | 39,746 | 25,741 |

On whole tasks the gain is smaller, since the work itself costs the same. Four
modules of a TypeScript app deleted and written again to pass their tests, twice
each on Sonnet 5.6, Claude Code 2.1.356, 2026-12-23, before the output limit was added:

| | `claude` | `slate-agent` |
|---|---|---|
| Tasks passed | 8 of 8 | 8 of 8 |
| Input tokens, all requests | 3,477,874 | 2,793,524 |
| Cost at API prices | $2.82 | $2.41 |

## Smaller still

Not on by default, because each takes something away. Tokens are for the first request:

- `CLAUDE_CODE_DISABLE_BUNDLED_SKILLS=1`: about 2,700 fewer, without `/code-review`, `/simplify`, `/loop` and the others Claude Code brings.
- `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH=1000`: about 2,000 fewer, with long MCP instructions and tool descriptions cut short.

MCP servers and agents you do not use still cost tokens. `--strict-mcp-config`
leaves out every server you do not name with `--mcp-config`.
