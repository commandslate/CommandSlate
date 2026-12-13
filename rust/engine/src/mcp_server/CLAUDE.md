# rust/engine/src/mcp_server

CommandSlateMCP (`cs-engine mcp`): the agents' tool server. `../mcp_server.rs`
is the module root and lists the modes (stdio for one pane, the shared
loopback HTTP host, the Claude Code hooks, `slatectl`). It registers as
`commandslate-mcp`; that name namespaces every chat's tools, so it cannot be
renamed without a migration.

Every tool's description is a markdown file in `prompts/tools/`, embedded
with `include_str!`. Change the words there, not here.

## Core

- `tools.rs`: every tool, the list a pane is shown (in order, with its
  gating by role and setting) and the one dispatch all calls go through. A
  new tool starts here.
- `context.rs`: what a call knows about its pane (launch variables, launch
  directory, workspace).
- `http.rs`: the shared loopback HTTP host.
- `channels.rs`: the pane file channels the blocking tools ask through
  (request in, answer file back).
- `hooks.rs`: the Claude Code hook modes (`--ask-hook`, `--tool-hook`,
  `--turn-hook`, `--server-hook`, `--branch-hook`: a thread
  chat's `git commit` refused while its branch is still the working name,
  until `name_branch`); `hooks/dev_server.rs` spots a dev server started in
  an agent's shell.
- `prompts.rs`: the MCP prompts (`/brainstorm`, `/worktree-setup`).

## Tool groups

- `chat_files.rs`: `show_in_chat`.
- `browser.rs`: `browse`, `open_in_browser`, `browser_read`, `browser_act`,
  `browser_eval`, `browser_sizes` (one page at up to `MAX_SIZES` sizes on
  the Browser's Sizes canvas; the window's `data.sizes` comes back as one
  labelled image block per size, each also saved beside the pane).
- `media.rs`: `read_image_as_png`.
- `tickets.rs`: the ticket tools, through the workspace's Issues
  connections.
- `review.rs`: the review sub-thread's tools.
- `feedback.rs`: page review and annotation tools.
- `project.rs`: `create_project`. `worktrees.rs`: `list_worktrees`,
  `register_worktree`.
- `plugins.rs`, `plugin_guard.rs`, `plugin_schema.rs`, `plugin_catalog.json`: user plugins
  and the guard every save passes.
- `themes.rs`: the theme tools.
- `deploy.rs`, `fleet.rs`, `toml_lite.rs`: the deploy plugins' tools and the
  Cloudflare fleet map. A thread's `deploy_production` is asked of the
  engine as `thread.deploy` through the pane's `slatectl` channel, which
  shows the operator's deploy dialog (ship1); elsewhere it only explains.
- `blender.rs`: `blender_setup`.
- `runs.rs`: `list_runs`, `stop_run`: the thread's `slatectl` runs, asked
  of the engine through the pane's `slatectl` channel (`run list` and
  `run stop`, marked `ownThread`), so no stop code lives here.
- `memory.rs`: `remember`, a teammate's own chat changing its MEMORY.md
  (`crate::team_memory`); no SOUL.md, since its purpose is the job on its form.
- `pull_requests.rs`: `pull_requests`, `pull_request_log`,
  `pull_request_failures`: the thread's PRs/MRs, their checks and failed
  jobs' logs, read from the host through `crate::pull_requests`.
- `requests.rs`: `push_branches`, `open_pull_requests` and
  `merge_pull_requests`, a thread agent pushing its own branches, opening
  its PR/MR per repo and merging them in order: `thread push`,
  `thread request open` / `thread request merge` for its thread id through
  the pane's `slatectl` channel, so the engine's confirm card gates every
  push and merge (`thread_push`, `open_land_requests`, `request_merge`),
  unless the thread is on Auto-push and the operator typed the ask (ship1:
  the engine decides from the turn, never this module). Each description
  ends with the mode in force (`ship_mode`).
  Not for teammates (they have `open_pull_request`) or review sub-threads.

## Exact error text

`dart_io.rs` and `dart_json.rs` word file and JSON errors in a fixed format
(UTF-16 offsets included) because tool answers carry that text and agents
and tests match on it. Keep the wording when touching them.
