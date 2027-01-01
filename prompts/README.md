# System prompts

Every piece of text CommandSlate gives an agent lives here, as markdown: the
thread-agent briefings, the launch pointers, teammates and their roles,
skills, the composer's research and diagram modes, the project router, the MCP prompts, every thread
tool's description, and the smaller prompts around them (goals, thread
names, pull request text and so on). Edit
the words here, never in code.

This README is documentation only - it is not a prompt.

## Editing a prompt

1. Edit the `.md` file.
2. The engine embeds every prompt it sends with `include_str!`
   (`thread_brief.rs`, `team_store.rs`, `mcp_server/` and others), so the edit
   is in the next `cargo build`. Check the engine's tests that render it
   (`cargo test` in `rust/engine`).

Adding a file is the same: create it and `include_str!` it where it is sent.
Its key is its path without `.md`.

## Slots

One rule: `{{snake_case}}` is replaced with a value the code supplies,
literally - no conditionals, loops, includes or template engine. Anything
that varies structurally is decided in code, which renders the varying part
from its own file first and passes it in as one value. One file per piece of
prose; the logic that picks between pieces stays in code.

A slot the code does not supply is a bug the engine's tests catch; a slot
supplied as `""` is fine - that is how an absent
section renders as nothing. Braces inside a supplied value are never
re-substituted.

Two kinds of file are not rendered that way, so their braces mean something
else or nothing:

- `workspace-prompts/*/prompt.md`: the `{{...}}` are the MCP prompt's own
  arguments (and `pane_id` / `worktrees_root`), filled by `cs-engine mcp`
  (`mcp_server/prompts.rs`) when the prompt is invoked, or turned into `$ARGUMENTS` / `$1` for Codex.
- Files read whole: most tool descriptions,
  the teammate roles and skills. They have no slots.

## Whitespace

- **A file's final newline is not part of the prompt.** The engine drops
  exactly one trailing newline (`team_store::prompt_text`), so save files
  normally.
- **Line breaks are content.** The older briefings (`director/` and
  `thread-scope/`) are wrapped by hand at about 79 columns because they are
  read in a terminal; most other files are one line per paragraph because
  that is how the text was always sent. Re-wrapping either changes the prompt.
- **Blank lines and spaces BETWEEN pieces belong to the code, not the
  file.** A section that is sometimes absent has to collapse to nothing, so
  the separating newlines or spaces are added where the pieces are joined. No
  file starts or ends with whitespace on purpose; do not add any to "fix"
  spacing.
- Line endings are normalised to LF, and `.gitattributes` pins these files to
  LF in the working tree.

## Two kinds of file that must stay one line

- `director/kickoff_*.md` and everything in `pane-launch/` ride a `cmd.exe
  /k call ...` command line as a single argument on Windows. Keep them to ONE
  line with no double quotes and no shell metacharacters (no angle brackets),
  or a pane fails to launch.

## Map

Every file, who receives it and when, and the slots it takes. The paths in
each folder's note are the code that assembles it.

### `director/`

The pieces of a Chat-only thread agent's briefing that come from its thread's autostart mode (`rust/engine/src/thread_brief.rs`), and its launch line.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `autostart_auto.md` | thread autostart mode `auto` | - |
| `autostart_discuss.md` | thread autostart mode `discuss` (standing description, re-read after /clear) | - |
| `kickoff_auto.md` | the one-shot first-turn sentence for `auto` - ONE line, no double quotes or shell metacharacters | - |
| `kickoff_discuss.md` | the one-shot first-turn sentence for `discuss` - ONE line, no double quotes or shell metacharacters (rides a `cmd.exe /k` line) | - |
| `unattended_pause.md` | a tool call refused while the thread runs unattended | `tool_name` |
| `unresolved_workspace_dir.md` | stands in for the workspace directory when none was resolved | - |

### `thread-scope/`

Sections every generated briefing carries.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `add_repo.md` | director, worker and thread-agent briefings: ask for another repo with `add_repo_to_thread`, and one line pointing at `create_project` and `note_dependency` (their descriptions hold the detail) | `repos_line` |
| `add_repo_no_repos.md` | its repos line when every linked repo is already on the thread | - |
| `add_repo_repos.md` | its repos line otherwise, naming the repos that can be asked for | `repos` |
| `command_cli.md` | every briefing: the `slatectl` rule in short (dev servers, and trying a task on several models); the detail is in `slatectl help` (`rust/engine/src/slatectl.rs`) | - |
| `scratch.md` | after it, when the thread has a directory: the scratch folder, and a pointer to `show_in_chat` for mock-ups | `scratch_dir` |

### `chat-only/`

The one agent on a Chat-only thread (`rust/engine/src/thread_brief.rs`).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `workspace.md` | its Workspace section and file deliverables | `live_workspace`, `files` |
| `files_claude.md` | inside it, on Claude Code: a file the operator asks for is published with Claude's `Artifact` tool and linked (never credentials), or shown with `show_in_chat` without that tool | - |
| `files.md` | inside it, on any other harness: a file the operator asks for is shown with `show_in_chat`, which keeps the chat's own copy | - |
| `closing.md` | last line | - |
| `finish_title.md` | Slate, at the end of a turn that used tools (`--finish-hook`): the thread still has no name | - |
| `finish_project.md` | the same: the turn made files and the thread has no project | `scratch` |
| `finish_commit.md` | the same: the turn's changes in a repo are not committed | `path`, `files` |
| `intro.md` | Chat-only thread agent, one repo (or a budget set): who it is | `provider_name` |
| `intro_per_repo.md` | Chat-only thread agent on several repos with no budget | `provider_name` |
| `main_mode.md` | Main mode on: commits are merged each turn | `base` |
| `main_mode_any_base.md` | stands in for the base branch when the repos have different ones | - |
| `no_repos.md` | in place of the table when the thread has no repos | - |
| `repos.md` | its Repos section | `table` |
| `repos_table_header.md` | the table's header rows | - |
| `rules.md` | its Rules section; the push rule points at the push, request and merge tools for the shipping setting | `sub_agent_rule`, `branch_rule`, `plan_tool`, `edit_tools`, `reply_rule` |
| `plan_tool_claude.md` | in the plan rule, as `plan_tool`, on Claude Code | - |
| `plan_tool_codex.md` | the same on Codex | - |
| `plan_tool.md` | the same on any other CLI | - |
| `edit_tools_claude.md` | in the edit rule, as `edit_tools`, on Claude Code | - |
| `edit_tools_codex.md` | the same on Codex | - |
| `edit_tools.md` | the same on any other CLI | - |
| `reply_rule.md` | the reply-style rule, as `reply_rule`, on every CLI but Claude Code (whose own system prompt says it) | - |
| `sub_agent_rule_budget.md` | the rule when an older thread carries a budget | `max`, `plural` |
| `sub_agent_rule_none.md` | the sub-agent rule at a budget of zero (the default) | - |
| `sub_agent_rule_per_repo.md` | the rule on several repos with no budget | `count`, `spawn_hint`, `agents`, `first_repo` |
| `sub_agent_rule_coordinator.md` | the rule on an orchestrator, whatever its budget or repos: no sub-agents, its pieces are sub-threads | - |

### `pane-launch/`

The one-line pointers a pane is launched with (`rust/engine/src/thread_brief.rs`). They ride a `cmd.exe` argument on Windows: ONE line, no double quotes, no shell metacharacters.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `durable_instructions.md` | the system-prompt note (`--append-system-prompt` / `--rules`) every pane launches with - no double quotes or angle brackets | `pane_id`, `bootstrap_path` |

### `thread-context/`

Sections the app adds to a thread's bootstrap (`rust/engine/src/thread_brief.rs`).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `images_note.md` | under that context when it embeds photos | - |
| `section.md` | the operator's thread context, appended to the director / thread agent bootstrap when the thread has one | `context` |

### `coordinator/`

An orchestrator and the sub-threads it starts (`rust/engine/src/thread_brief.rs`; the mid-thread delivery is `rust/engine/src/thread_chat.rs`).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `coordinator.md` | an orchestrator's section, after its briefing; when the operator makes a running thread an orchestrator, sent with its next turn instead | `thread_id`, `finish` |
| `finish_request.md` | in it, as `finish`, when the orchestrator ends by opening the group's pull request | `thread_id` |
| `converted_now.md` | after that section, sent into the turn a thread is on when the operator makes it an orchestrator, so it stops running the work as sub-agents | - |
| `sub_thread.md` | a sub-thread's section, after its briefing | `thread_id`, `parent_id`, `parent_title` |

### `new-space-coordinator/`

`rust/engine/src/thread_brief.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `brief.md` | an orchestrator started by a new project's first request (`newSpace` on `createThread`), after its orchestrator section: it decides the repos, designs the space's logo, makes the repos and has one sub-thread build out the first version, without asking | `layout` |
| `layout_auto.md` | in it, as `layout`, when the operator left the layout to the orchestrator (`newSpaceLayout` auto or absent) | - |
| `layout_monorepo.md` | the same, for `newSpaceLayout` monorepo: one repo, a folder per part | - |
| `layout_repos.md` | the same, for `newSpaceLayout` repos: one repo per part | - |

### `teammates/`

`rust/engine/src/teammate_chat.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `hand_over.md` | ahead of a teammate's turn to an agent that missed part of its conversation: what was said on its other agents since this one last replied | `transcript` |
| `teammate_ask.md` | a teammate's turn started by another's `message_teammate` (`rust/engine/src/team_asks.rs`) | `from`, `reason`, `job`, `back`, `text` |
| `teammate_ask_part.md` | inside it, as `job`: do the part that is its own | - |
| `teammate_ask_take_over.md` | inside it, as `job`, for `take_over`: own the whole job and see it through | `from` |
| `teammate_ask_reply.md` | inside it, as `back`: its reply goes back to the asker | `from` |
| `teammate_ask_no_reply.md` | inside it, as `back`: the asker wants nothing back | - |
| `teammate_answer.md` | the asker's turn carrying the answer (`rust/engine/src/team_asks.rs`) | `from`, `text` |
| `teammate_answer_took_over.md` | the same, after a `take_over`: the job is the teammate's now | `from`, `text` |
| `automation_turn.md` | a teammate's turn started by one of its automations (`rust/engine/src/team_automations.rs`) | `name`, `trigger`, `late`, `prompt`, `detail` |
| `webhook_payload.md` | inside it, as the end of `detail`: what a webhook sent, marked as data from outside (`rust/engine/src/webhooks.rs`) | `mark`, `cut`, `event`, `payload` |
| `mod_thread.md` | ahead of the brief of a thread a teammate starts with `start_thread`'s `mod` (`rust/engine/src/mcp_server/builder.rs`) | - |

### `teammates/brief/`

A teammate's standing brief (`rust/engine/src/teammate_chat.rs`). Handing work on as a ticket is the Issues plugin's, which publishes its own hand-off text.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `intro.md` | Teammate brief: every teammate: who it is | `name` |
| `job.md` | Teammate brief: its job, in the developer's words | `intent` |
| `may_do.md` | Teammate brief: what it may do, when set | `may_do` |
| `pages.md` | Teammate brief: pages and documents | `kit`, `served` |
| `reply.md` | Teammate brief: how it replies (last section) | - |
| `scratch_folder.md` | Teammate brief: its scratch folder | `scratch` |
| `show.md` | Teammate brief: showing a file in the chat; Claude teammates only, whose launch lists `show_in_chat` | - |
| `style.md` | Teammate brief: how it talks, when set | `style` |
| `threads.md` | Teammate brief: handing work on as a thread (it may start threads, has repos) | `fence`, `repos`, `how` |
| `threads_auto.md` | Teammate brief: inside it: threads start straight away | - |
| `threads_never.md` | Teammate brief: in place of it: it never starts threads | - |
| `threads_propose.md` | Teammate brief: inside it: threads are proposed as a card | - |
| `tickets_on_request.md` | Teammate brief: after the threads section of a teammate that starts threads itself, when a plugin offers a hand-off it did not opt that teammate into: threads still, a ticket only when asked | - |
| `ticket_then_coordinator.md` | Teammate brief: after a plugin's hand-off that opts in a teammate that starts threads itself (`threadStart: ["auto"]`): once the ticket exists, the work runs on a thread of its own: plain, or an orchestrator only when asked or too large for one agent | - |
| `ticket_to_builder.md` | Teammate brief: after the teammates section of one that hands work on as a plugin's ticket and does not start threads itself, when the team has a builder: send the developer through Create, then Pass to `<builder>` on the ticket card, never hand the work to the builder itself | `builders` |
| `mods.md` | Teammate brief, after the threads section when it may start threads: a mod is built through a thread | - |
| `teammates.md` | Teammate brief: its own chat with CommandSlateMCP, when there are other teammates: who they are and when to ask one | `teammates` |
| `web.md` | Teammate brief: the web | - |
| `where.md` | Teammate brief: where it works | `repos`, `workspace_folders`, `scratch_folder` |
| `where_no_repos.md` | Teammate brief: no repos set | - |
| `where_repos.md` | Teammate brief: its repos | `repos` |
| `where_workspace_folders.md` | Teammate brief, no repos set: the workspace's folders, when there are any | `folders` |
| `where_workspace_folders_read_only.md` | Teammate brief, repos set: the workspace's other folders, read only, when there are any | `folders` |

### `teammates/roles/`

The starting roles offered on an empty Team screen (`rust/engine/src/team_store.rs`). Their names and blurbs are UI text, in `client/src/renderer/l10n.ts`.

A role's text is copied into a teammate when it is made, so editing a role here changes only teammates made after it. Existing teammates keep their saved job text; the developer edits theirs on the Team screen (for example a scoper made before the one-ticket rule still says to split work into two threads). The exception is a job text the engine retired (`RETIRED_INTENTS` in `team_store.rs`): a teammate still holding one word for word was never edited, so it takes the role's current text when the team is next read; an edited one is left alone. When you change a role's `intent.md`, add the old text there if existing teammates should follow. The ticket and thread briefs in `teammates/brief/` are not saved per teammate, so a change there reaches every teammate on its next launch.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `researcher/intent.md` | the `researcher` starting role's intent - copied into a new teammate made from it (the developer can edit it there) | - |
| `researcher/may_do.md` | the `researcher` starting role's may do - copied into a new teammate made from it (the developer can edit it there) | - |
| `researcher/style.md` | the `researcher` starting role's style - copied into a new teammate made from it (the developer can edit it there) | - |
| `reviewer/intent.md` | the `reviewer` starting role's intent - copied into a new teammate made from it (the developer can edit it there) | - |
| `reviewer/may_do.md` | the `reviewer` starting role's may do - copied into a new teammate made from it (the developer can edit it there) | - |
| `reviewer/style.md` | the `reviewer` starting role's style - copied into a new teammate made from it (the developer can edit it there) | - |
| `scoper/intent.md` | the `scoper` starting role's intent - copied into a new teammate made from it (the developer can edit it there) | - |
| `scoper/may_do.md` | the `scoper` starting role's may do - copied into a new teammate made from it (the developer can edit it there) | - |
| `teacher/intent.md` | the `teacher` starting role's intent - copied into a new teammate made from it (the developer can edit it there) | - |
| `teacher/may_do.md` | the `teacher` starting role's may do - copied into a new teammate made from it (the developer can edit it there) | - |
| `teacher/style.md` | the `teacher` starting role's style - copied into a new teammate made from it (the developer can edit it there) | - |

### `teammates/skills/`

`rust/engine/src/teammate_chat.rs`; `brainstorm.md` also `rust/engine/src/mcp_server/prompts.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `brainstorm.md` | the Brainstorm skill: teammates and the `brainstorm` MCP prompt (the result drawn as a Mermaid diagram in the chat) | - |
| `brainstorm_triggers.md` | the words that ask for Brainstorm | - |
| `deep_dive.md` | the Deep dive skill | - |
| `deep_dive_triggers.md` | the words that ask for it | - |
| `entry.md` | one entry per skill | `title`, `command`, `triggers`, `instructions` |
| `intro.md` | Teammate brief: the skills section | - |

### `project-router/`

`rust/engine/src/project_router.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `intro.md` | Project router (one-shot `claude -p` that picks the repo for a request): opening and the project list heading | - |
| `reply_format.md` | Project router (one-shot `claude -p` that picks the repo for a request): the JSON it must answer with | `confident` |
| `request.md` | Project router (one-shot `claude -p` that picks the repo for a request): the request | `request` |
| `tagged_many.md` | Project router (one-shot `claude -p` that picks the repo for a request): they @-tagged several | - |
| `tagged_one.md` | Project router (one-shot `claude -p` that picks the repo for a request): the developer @-tagged one project | - |

### `pr-watch/`

`rust/engine/src/pr_watch.rs`: the turn a thread is woken with when its watched pull requests change (prw1).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `news.md` | the thread's agent: what changed on each request, other people's comments quoted | `news` |
| `last.md` | after it, when the watch has started as many turns as it may | `wakes` |
| `over.md` | after it, when no request is open any more | - |

### `pr-text/`

`rust/engine/src/pr_text.rs` (the default `write.md` in `rust/engine/src/workspace_settings.rs`): the one-shot quick-model call (`claude -p` / `codex exec`) that writes the Create PR dialog's title and body. The operator can replace `write.md` in Settings > Agents; their prompt keeps the `{{format}}` and `{{inputs}}` slots.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `write.md` | the whole prompt, unless the operator set their own | `format`, `inputs` |
| `format_default.md` | the body rule when the repo has no PR/MR template: Summary and Testing | - |
| `format_template.md` | the body rule when it has one: fill it in | - |
| `inputs.md` | the branches, commits, diff stat and patch | `base_branch`, `head_branch`, `commits`, `diff_stat`, `diff_patch`, `template_section`, `thread_section` |
| `template_section.md` | the repo's template, when there is one | `template` |
| `thread_section.md` | the thread's brief and final report, on a thread's worktree | `brief`, `report` |

### `project-namer/`

`rust/engine/src/project_namer.rs`: the one-shot quick-model call that suggests names for a new project from what the operator wants built, for New project's name step.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `name.md` | the whole prompt | `brief` |

### `workspace-icon/`

`rust/engine/src/workspace_icon.rs`: the one-shot quick-model call (`claude -p` / `codex exec`, no tools) that picks a workspace's icon from the square logo and icon files found in its projects, when the operator asks for it to be found. It sees paths and sizes, never the pictures.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `pick.md` | the whole prompt | `candidates` |

### `workspace-prompts/`

CommandSlateMCP's prompts, served as `/mcp__commandslate-mcp__<name>` (`rust/engine/src/mcp_server/prompts.rs`). Argument descriptions stay in the code.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `brainstorm/description.md` | MCP prompt `/brainstorm`: its description in `prompts/list` | - |
| `brainstorm/prompt.md` | MCP prompt `/brainstorm` (every role); also written as a Codex custom prompt. Its `{{slots}}` are the prompt's arguments, filled by `WorkspacePrompt.render` | `topic` |
| `worktree-setup/description.md` | MCP prompt `/worktree-setup`: its description in `prompts/list` | - |
| `worktree-setup/prompt.md` | MCP prompt `/worktree-setup` (worker); also written as a Codex custom prompt. Its `{{slots}}` are the prompt's arguments, filled by `WorkspacePrompt.render` | `branch_name`, `worktrees_root`, `pane_id` |

### `codex-prompts/`

Prompts the Chat composer sends for Codex slash commands (`rust/engine/src/server.rs`, `rust/engine/src/thread_brief.rs`).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `init.md` | Codex `/init` typed in a Chat composer | - |
| `review.md` | Codex `/review` | - |
| `review_focus.md` | appended when `/review` has instructions | `focus` |

### `goal/`

`rust/engine/src/goal.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `continue.md` | sent after a turn ends with the goal still open | `objective` |
| `start.md` | sent when the operator sets a /goal | `objective` |

### `research-mode/`

`rust/engine/src/server.rs`, `rust/engine/src/thread_brief.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `brief.md` | Chat composer research mode: put in front of each message | - |

### `diagram-mode/`

`rust/engine/src/server.rs`, `rust/engine/src/thread_brief.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `brief.md` | Chat composer diagram mode (`diagram: true` on the send): put in front of each message, asking for a Mermaid `.mmd` (or `.svg`/`.html`) shown with `show_in_chat` | - |

### `thread-reference/`

`rust/engine/src/thread_refs.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `pointer.md` | A thread's agent, after the words of a message whose `@` referred to other threads: where each is, and how to read one when the message needs it | `threads` |
| `pointer_line.md` | One referred thread in `pointer.md` that has a brief | `title`, `id`, `summary` |
| `pointer_line_bare.md` | One referred thread in `pointer.md` with no brief yet | `title`, `id` |

### `side-question/`

`rust/engine/src/side_question.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `command.md` | a side chat's question that opens with a slash command the fork must run itself: after the question | `command` |
| `earlier.md` | `/btw` follow-up: before earlier exchanges | - |
| `earlier_exchange.md` | one earlier exchange | `question`, `answer` |
| `intro.md` | `/btw` side question: opening | - |
| `question.md` | the question | `question` |

### `rewind/`

`rust/engine/src/rewind.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `replay.md` | first message of a fresh session after a rewind | `transcript` |

### `fork/`

`rust/engine/src/thread_fork.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `replay.md` | first message of a fork: the conversation it was forked from, up to the forked turn | `title`, `transcript` |

### `import/`

`rust/engine/src/thread_fork.rs`, for a thread made by `rust/engine/src/conversation_import.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `replay.md` | first message of a thread brought in from Claude Code or Codex: the conversation it had there | `agent`, `where`, `transcript` |

### `brought/`

`rust/engine/src/brought.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `intro.md` | thread agent, ahead of its next turn after the operator brought a side chat or a fork's outcome into the thread | - |
| `side_chat.md` | one thing brought in from a side chat | `title`, `text` |
| `fork.md` | one fork's outcome, merged back | `title`, `text` |
| `outro.md` | after the last one, before the operator's message | - |

### `repo-sub-agents/`

`rust/engine/src/thread_brief.rs`.

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `spawn_hint_claude.md` | how the thread agent starts one (Claude, and the default) | - |
| `spawn_hint_codex.md` | same, Codex | - |
| `spawn_hint_grok.md` | same, Grok | - |

### `tools/`

One file per tool CommandSlateMCP (`cs-engine mcp`) lists, holding its description; the parameter schemas stay in the code. Who sees each is read from the server's role-scoped `tools/list`. Defined in `rust/engine/src/mcp_server/` (`tools.rs` and a module per group).

| File | Who receives it, and when | Slots |
| --- | --- | --- |
| `approve_tool_use.md` | `approve_tool_use` description in `tools/list`: director, thread agent (Chat only) | - |
| `ask_operator.md` | `ask_operator` description in `tools/list`: director, thread agent (Chat only) | - |
| `backdrop_list.md` | `backdrop_list` description in `tools/list`: director, thread agent (Chat only) | - |
| `backdrop_save.md` | `backdrop_save` description in `tools/list`: director, thread agent (Chat only); the backdrop reference | - |
| `blender_setup.md` | `blender_setup` description in `tools/list`: director, thread agent (Chat only: only when the connector is on, a repo holds a `.blend` file, or Blender is installed), worker (only when the Blender connector is on) | - |
| `browse.md` | `browse` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `browse_page_review.md` | appended to the `browse` description for a client with `request_page_review` (not the director, not the desktop app) | - |
| `browser_act.md` | `browser_act` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `browser_eval.md` | `browser_eval` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `browser_read.md` | `browser_read` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `find_page_feedback_source.md` | `find_page_feedback_source` description in `tools/list`: worker | - |
| `get_workspace_paths.md` | `get_workspace_paths` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `get_workspace_state.md` | `get_workspace_state` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `get_page_feedback.md` | `get_page_feedback` description in `tools/list`: worker | - |
| `list_folders.md` | `list_folders` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `list_runs.md` | `list_runs` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `list_worktrees.md` | `list_worktrees` description in `tools/list`: director, thread agent (Chat only) | - |
| `name_thread.md` | `name_thread` description in `tools/list`: director, thread agent (Chat only) | - |
| `open_in_browser.md` | `open_in_browser` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `pull_request_failures.md` | `pull_request_failures` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `pull_request_comments.md` | `pull_request_comments` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `merge_pull_requests.md` | `merge_pull_requests` description in `tools/list`: director, thread agent (Chat only), worker; not teammates or review sub-threads | - |
| `open_pull_requests.md` | `open_pull_requests` description in `tools/list`: director, thread agent (Chat only), worker; not teammates or review sub-threads | - |
| `push_branches.md` | `push_branches` description in `tools/list`: director, thread agent (Chat only), worker; not teammates or review sub-threads | - |
| `ship_mode_ask_each_time.md` | after the `push_branches`, `open_pull_requests` and `merge_pull_requests` descriptions on a thread on Ask each time (ship1, which follows the thread's access); the one place the shipping rule is written | - |
| `ship_mode_full_access.md` | the same on Full access | - |
| `pull_request_log.md` | `pull_request_log` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `pull_requests.md` | `pull_requests` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `read_image_as_png.md` | `read_image_as_png` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `register_worktree.md` | `register_worktree` description in `tools/list`: worker | - |
| `request_page_review.md` | `request_page_review` description in `tools/list`: worker | - |
| `resolve_page_feedback.md` | `resolve_page_feedback` description in `tools/list`: worker | - |
| `set_activity.md` | `set_activity` description in `tools/list`: worker | - |
| `name_space.md` | `name_space` description in `tools/list`: director, thread agent (Chat only) | - |
| `set_space_logo.md` | `set_space_logo` description in `tools/list`: director, thread agent (Chat only) | - |
| `set_thread_state.md` | `set_thread_state` description in `tools/list`: director, thread agent (Chat only) | - |
| `set_working.md` | `set_working` description in `tools/list`: worker | - |
| `stop_run.md` | `stop_run` description in `tools/list`: director, thread agent (Chat only), worker | - |
| `show_in_chat.md` | `show_in_chat` description in `tools/list`: every workspace pane, and a Claude teammate | - |
| `show_release_notes.md` | `show_release_notes` description in `tools/list`: director, thread agent (Chat only: only when a thread repo keeps a CHANGELOG.md) | - |
| `theme_get.md` | `theme_get` description in `tools/list`: director, thread agent (Chat only: only while a saved theme exists or the thread names themes) | - |
| `theme_list.md` | `theme_list` description in `tools/list`: director, thread agent (Chat only: only while a saved theme exists or the thread names themes) | - |
| `theme_save.md` | `theme_save` description in `tools/list`: director, thread agent (Chat only: only while a saved theme exists or the thread names themes) | - |
| `update_goal.md` | `update_goal` description in `tools/list`: director, thread agent (Chat only) | - |
| `wait_for_background.md` | `wait_for_background` description in `tools/list`: every role, listed only on a Claude Code pane (`WORKSPACE_HARNESS=claude` or `slate`; the one harness that runs background commands and monitors) | - |
| `update_plan.md` | `update_plan` description in `tools/list`: every role, listed only on a Codex or Claude pane (`WORKSPACE_HARNESS=codex` or `claude`; Claude Code turns `TodoWrite` off in some sessions) | - |
