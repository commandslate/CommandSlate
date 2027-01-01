# rust/engine

`cs-engine`: the headless Rust process behind the desktop app
(`client`). It runs as its own executable and clients talk to it
over a protocol, never through FFI.

- **Where it stands:** it is the app's backend: PTY and pipe sessions on its
  wire (protocol version 3, `protocol/engine-wire.schema.json`), every chat,
  thread, teammate, worktree and git request. Issue trackers belong to
  installed plugins, not the engine. The desktop starts the bundled
  engine, or in a dev build `target/{release,debug}` here.
- **CommandSlateMCP is the engine's own** (`src/mcp_server.rs`,
  `src/mcp_server/`): `cs-engine mcp` is a
  pane's tool server over stdio, `cs-engine mcp --serve-http --data-root <d>
  --version <v>` the shared host (`http.rs`: loopback streamable HTTP, one
  bearer per pane, each token's record under `workspace-mcp/sessions/`), and
  `--ask-hook`, `--tool-hook`, `--turn-hook`, `--server-hook` and
  `--branch-hook` the Claude Code hooks (`hooks.rs`, fail-open, exit 0);
  `cs-engine mcp cli` is `slatectl`. `chat_mcp::locate` names this engine,
  so a thread chat, a teammate's mcp.json, the host (`bmcp1`) and the ask
  hook all run it. Each request is answered as its pane (`context.rs`: the
  launch variables, old spellings too, and the workspace dir, a relay's
  included). `tools.rs` lists the tools, gates them and dispatches every call;
  each group is a module (`browser`, `feedback`, `project`,
  `blender`, `backdrops`, `plugins`, `review`, `deploy`/`fleet`, `media`,
  `themes`, `chat_files`, `worktrees`), and `prompts.rs` the MCP prompts.
  Error texts come from `dart_io.rs` (file errors) and `dart_json.rs` (JSON
  parse errors). A tool's description lives in `prompts/tools/`.
- Packaging: `tool/build_engine.sh <out>` builds it (arm64 on macOS, the
  host arch on Linux), gates the arch and deps, and runs `serve` and `stop`.
  `tool/package_react_macos.sh` and `tool/package_react_linux.sh` build it
  into the desktop app's `resources/cs-engine`. Windows does
  not ship it yet.
- Key files: `src/wire.rs` (generated from
  `protocol/engine-wire.schema.json` by `node tool/gen_engine_wire.mjs`:
  the version, frame types, capabilities, sizes and request and reply type
  names; never edit it), `src/protocol.rs` (frames, keys, session info JSON),
  `src/ring.rs` (PTY ring and mode restores), `src/pipe.rs` (pipe line
  splitting and buffering), `src/server.rs` (requests, outboxes,
  backpressure, staged catch-ups), `src/process.rs` (children over
  portable-pty and std::process), `src/endpoint.rs`, `src/main.rs` (the CLI:
  `serve`, `status`, `stop`, `drain`, `link-snapshot`, `link`).
- `upg1` (`src/server/upgrade.rs`, `src/carry.rs`, macOS and Linux): an app
  update replaces the engine without stopping a terminal. `upgrade` names
  the new build; it must list this engine's `HANDOFF_FORMAT` in
  `cs-engine handoff-formats` (an older build: print it for
  `handoff-format`, which now prints the oldest format read). Bump
  `HANDOFF_FORMAT` whenever the hand-over file changes, keep the one before
  in `HANDOFF_READS` and turn it into the new one in `migrate`, so the last
  release still hands over instead of restarting. While an upgrade waits,
  every turn that would start is held in the thread's on-disk queue instead
  (`holds_turn`/`hold_turn`: `take_turn`, `deliver_turn`, `grok_turn`; the
  drain and Send now stand still, idle compaction is skipped), so the wait
  is the turns already running; the new engine's `resume_queues` sends them,
  as does a given-up upgrade. Teammate turns are not held. A repeat
  `upgrade` for the same build only reports, with `waitingOn` said for the
  operator (`sessions_blocked`), which the app shows.
  The engine then waits, once a second, until nothing is mid-way: no chat
  running (quiet ones are put to sleep as wake1 does, at rest), no request
  unanswered, no input unwritten, no goal, queue, wake, sign-in, install,
  CLI update or child of its own but a helper (`process::note_helper`: the
  board MCP host). Then every session's reader and waiter threads park
  (`carry::park_all`: a reader stops between reads and leaves the rest in
  the kernel, a waiter never reaps), the sessions, runs, ring and line
  buffers go into `<data>/engine-upgrade.json` (0600: it holds the token),
  the carried fds and the listener lose `FD_CLOEXEC`, and the engine execs
  `serve --resume <file>` with the same pid. The new one adopts each child
  (`process::adopt_pty`/`adopt_pipe`), serves the same port and token on
  the inherited listener, a fresh data port, and reaps what else the old
  one started. A failed exec starts the parked threads again
  (`resume_*_events`, keeping each session's own input: a PTY writer
  dropped would send EOT). Never add a thread that reads, writes or reaps a
  child without parking it on the gate. The desktop asks this on connect
  when the engine is another build (`client/src/main/engineUpgrade.ts`);
  an engine without `upg1`, or on Windows, it restarts once nothing runs.
  `tests/upgrade.rs` execs a real engine.
- Build id and `relabel` (`src/build_id.rs`): CI builds the engine with
  `CS_ENGINE_BUILD_ID`, a hash of its inputs (`build-id-inputs`,
  `tool/engine_build_id.sh`); the welcome reports it as `buildId` and
  `cs-engine --build-id` prints it. An app update whose bundled binary has
  the running engine's id sends `relabel {version, buildId}` (loopback only):
  the engine reports the new version with nothing restarted. Refused with no
  id, another id, or an upgrade waiting. Embed a file from outside the crate
  and add its path to `build-id-inputs`, or `build_id`'s test fails.
- `src/slatectl.rs` is `slatectl`, as `cs-engine cli <command>`: argv against
  the catalog, one request file under the pane's dir, the answer printed.
  `src/slatectl_catalog.rs` is the catalog and the wire constants, kept by
  hand.
- It advertises every capability the daemon does: `pipe1`, `pace1`,
  `meta1`, `stats1`, `par1`, `stage1` and `bmcp1`, and a hundred and six of its own.
- `try1` (`threads::keep_attempt`): one task given to several agents at
  once. Each attempt is an ordinary thread made by `createThread` with the
  same `attemptGroup`, the client's id; the engine only keeps the mark.
  `keepAttempt` clears it on every attempt and archives the open others in
  one write (worktrees and branches kept, their runs ended as an archived
  thread's), so one brought back from the Archive is an ordinary thread.
  Attempts a thread's chat asked for (`slatectl thread start --models`) hold
  its id as `attemptRoot`, and that thread shows them as its own. Its agent
  keeps the one the operator names with `slatectl thread keep`
  (`Engine::thread_keep`), only on a turn the operator typed there.
- `tref1` (`src/thread_refs.rs`): a message that refers to other threads of
  its workspace, which the composer's `@` picks. `chatTurn` and `queueTurn`
  take `threadRefs`, eight at most; the thread's own and any the workspace
  does not have are dropped. The transcript's turn keeps the operator's
  words and the references (`ChatMessage.threadRefs`); the agent's copy
  alone ends with a pointer to each (`prompts/thread-reference/`): its
  title, its id and the first line of its brief (`ThreadContext`'s
  summary). No history is sent: the agent reads a thread when it needs it,
  with `slatectl thread show`.
- `tref2`: the same references from a teammate's chat (`teammateTurn`,
  the operator's own chat alone) and a side question (`askSideChat`, not a
  slash command; kept on the exchange). Every pointer now also names the
  thread's state and, for each repo, its branch and base, so an agent can
  merge them into an integration branch or cut a release without looking
  them up.
- `skills1` (`src/skills.rs`, `thread_chat::skill_places`): agent skills
  (`<root>/<name>/SKILL.md`) for every provider, from the `.claude`,
  `.agents`, `.codex`, `.gemini` and `.grok` skills folders of a thread's
  checkouts and of the operator's own homes (the chat's account slot and
  the ambient `~/.claude`, `~/.codex`, `~/.agents`, `~/.gemini`, Grok's).
  `threadSkills` lists them for the composer's `$` picker. `chatTurn`
  rewrites a `$name` on the agent's copy only: left for a CLI that loads
  that skill itself (Claude's opening one as `/name`), else named plainly
  with its SKILL.md listed after (`prompts/skills/invoked`). The briefing's
  SKILLS section lists what the CLI will not load (`prompts/skills/catalog`).
  Which folders a CLI loads is `native_roots`; keep it in step with the CLIs.
- `ship1` (`thread_chat::ships_on_ask`, `server/cli_threads.rs`
  `ships_unasked`, `server/ship_mode_tests.rs`): how a thread ships follows
  its access (`thread_chat::asks_before_tools`); there is no setting of its
  own. Agents still only commit and push only when asked. On Full access,
  `thread push`, a one-thread `thread request open` and `thread request
  merge` skip `confirm_why` only when the call comes from that thread's own
  chat about that thread alone and the turn its agent is answering is the
  operator's typing in it: `Engine::operator_turns`, noted by
  `note_turn_source` wherever a turn starts or joins (`deliver_turn`,
  `grok_turn`, `join_live_turn`) from its transcript record
  (`thread_chat::typed_by_operator`: a user turn without `via`; a
  terminal's `slatectl thread send` is marked `via`). Relays, kick-offs,
  goals, orchestrators, teammates, plugins and outside agents keep the card.
  Every other check runs as before (own branch, never a base, never forced,
  green checks for a merge); lands and releases are unchanged. What goes out
  unasked is told as `threadShipped` (the toast), and `closeThreadRequest`
  closes a request the thread's `requested` names with `gh`/`glab`. The
  three tools' descriptions (`tools/ship_mode_*`) say the rule in force.
- `tbar1` (`src/server/teammate_bar.rs`, `teammate_chat::hand_over`,
  `clear`): the bar under a teammate's composer. `saveTeammate` acts on a
  changed `providerId`, `model` or `effort`: each Claude Code or Codex chat
  of the teammate that runs is marked in `Engine::retired` and ended once
  its turn has, so the next launch reads the record and resumes the
  conversation on the same agent; a per-turn harness reads the record every
  turn. No turn is written to a retired chat, and none goes in beside
  another agent's: `teammateTurn` holds it through wake1 and
  `settle_teammate` waits. While another agent is on a turn the chat reads
  as that one (`teammate_shown`), so the turn shows and Stop reaches it;
  `listTeam`'s `provider`, `model`, `effort` and `edits` are the record's.
  A turn to an agent that missed part of the conversation carries
  `prompts/teammates/hand_over` ahead of the words, on its copy only: what
  every transcript holds since that agent last replied, in time order, cut
  as a rewind's replay is. `clearTeammateChat` ends every chat, empties
  every transcript and `sessions.json`, and leaves the scratch folder. A
  teammate's Claude Code turn marks its recorder's turn open, as Codex's
  does, since both of these wait on its end.
- `tmem1` (`src/team_memory.rs`, `mcp_server/memory.rs`): a teammate's
  memory, `team/<id>/MEMORY.md`, a plain file the operator edits too.
  `teammate_chat::brief` carries it whole (`brief/memory`), so a change
  reaches the next chat. The teammate's own chat changes it with
  `remember`; an outside agent's chat reads it and never writes. A
  teammate's purpose is its job on its form. Each write keeps the text it
  replaced under `memory-history/` (twenty) for `saveTeammateMemory`'s undo; the files are stamped in the Team
  watch (`team::home_files`).
- `tauto1` (`src/team_automations.rs`, `server/automations.rs`): a
  teammate's `automations` in `team.json` (a schedule as cron, or a local
  event) start turns in its own chat. A tick every 30 s runs them, window or
  not (`tauto2`): in the workspaces a window hosts, else those the last one
  had open (`automation_spaces`, kept in `<data>/automation-spaces.json`). An
  engine with one to wait for does not idle out (`automations_waiting`), and
  only the holder of `<data>/automations.lock` runs any. A run and its slot
  are claimed on the Home before the turn is sent, so none starts twice; one
  cut short settles as failed. Its tool approvals wait for the operator
  whatever `unattended_tool_policy` says (`news.rs` `waits_for_operator`). A
  missed slot runs once, marked late, and a new, changed or resumed one
  starts from now; clock changes are `Cron::next_after`'s. `docs/automations.md`
  is the operator's page. The
  events: `thread.finished` and `thread.blocked` from the threads it
  started, `check.failed` from their branches' CI (`ci::take_due` paces the
  reads; read only for a teammate with such an automation), `file.changed`
  from a path's mtime, and `bot.trigger` from a mod. Runs and
  progress live in `team/<id>/home.json`, written only by the engine.
  Every turn of a teammate leads with its threads' status (`threads_note`).
  Its own chat reads pull requests and checks, and `open_pull_request`
  asks for one through a request land, which the operator always confirms.
  `teammateHome` reads what the Home shows (`home_json`);
  `setTeammateAutomation` and `runTeammateAutomation` act on one.
- `thook1` (`src/webhooks.rs`, `server/webhooks.rs`): an automation started by
  an HTTP POST (`when: {on: "webhook"}`). A listener of its own on 127.0.0.1,
  on a kept port, up only while an unpaused webhook automation with a secret
  is in `automation_spaces` and this engine holds the automations lock
  (`sync_webhooks`, each tick and on `automations_wake`). Triggers and secrets
  are in `<data>/webhooks.json` (0600); the wire tells a secret once, in
  `replaceWebhookSecret`'s answer. Loopback `Host` only, no `Origin` or
  `Sec-Fetch-Site`, 1 MB, 10 s, 16 connections; `X-Hub-Signature-256` or a bearer,
  constant time, and one answer for an unknown trigger and a wrong secret. A
  delivery is queued in `home.json` with its hashed delivery id in one write
  and started by the tick. Its body goes only through `webhooks::detail`
  (random marks, `$name` and `@path` escaped so neither the chat nor a CLI
  acts on them); nothing in a request picks more than the trigger.
- `ttrig1` (`server/automations.rs`, `src/mod_events.rs`): mods and
  teammates. `teammateTrigger` comes from a mod that lists `bot.trigger`
  in `contributes.hooks` (the app sets `source` to its id); it runs only
  when the source is in the teammate's `triggerSources`, led by a matching
  `bot.trigger` automation, and is kept on the Home as refused otherwise.
  `answerRefusedTrigger` allows (adds the source, then runs it) or
  dismisses one. The tick tells subscribed mods `thread.created`,
  `thread.finished`, `thread.archived`, `pr.opened`, `pr.merged`,
  `check.failed` and `check.passed` (`plugin_hooks::tell`, answers
  unread), from the kept CI readings only; `turn.ended` (the recorder),
  `thread.needsYou` (`questions::ask`, repo requests, push and merge
  cards) and `run.failed` (`announce_run_end`) go at once
  (`mod_events::tell_now`). The asked hooks are `thread.creating`,
  `turn.sending` (`take_turn`, a capped `prepend` per mod) and the gates
  `push.before` / `merge.before` (`thread_push`, `request_merge`), which
  only add a stop: late, thrown or odd answers go on. A plugin tool marked `proposes` is kept
  for an outside agent in its chat with a teammate, as `propose_ticket` is.
- `tskill1` (`teammate_chat::skill_places`, `command_text`): a teammate's
  slash commands. `teammateSkills` lists the skills of its own repos (else
  the workspace's folders) and the operator's homes, replying `threadSkills`;
  the composer puts the built-in `/deep-dive` and `/brainstorm`
  (`BUILT_IN_SKILLS`) above them. `teammateTurn` rewrites the agent's copy
  only: a leading built-in becomes `prompts/teammates/skills/invoked`, a
  leading `/name` of a skill is taken as `$name`, and every `$name` is a
  pointer to its SKILL.md, whatever the harness (its Claude has no Skill tool).
- `mcp1` (`src/mcp_servers.rs`, `src/claude_agents.rs`, served in
  `server.rs`): the composer's + menu. `mcpServers` lists the workspace's
  `mcp_servers` from its `settings.json` (`McpServerEntry`'s shape, every
  unknown key kept, the retired catalog ids dropped) with the catalogue;
  `addMcpServer`, `saveMcpServer`, `setMcpServerEnabled` and
  `removeMcpServer` write it under the settings lock. A server is named
  `serverId` on the wire, since `id` is the request's. A chat the engine
  runs gets the servers wired to its provider (`for_chat`, the thread's one
  folder's scope else the workspace's): Claude Code in its `--mcp-config`
  beside CommandSlateMCP, Codex as `-c mcp_servers.<id>`, Grok in its home's
  `config.toml`; a remote one goes to Codex and Grok through `mcp-remote`.
  The engine cannot read the app's secure storage, so a server with secrets
  is left out, except a Claude Code sign-in one, wired without them.
  `reloadChatServers` restarts a running chat once its turn ends, resuming
  the conversation, so it loads the change. `claudeAgents` and
  `createClaudeAgent` read and write `<folder>/.claude/agents/<name>.md`.
  `chatTurn`'s `research` puts the `research-mode/brief` prompt ahead of
  the agent's copy only. Not here yet: a server's OAuth sign-in and the
  Blender add-on install. `mcpServers` also lists the servers the
  workspace's folders declare (`src/mcp_discovery.rs`, as
  `McpDiscovery` reads them) with `workspaceServersWired`, and a chat gets
  them only while `wire_workspace_mcp_servers` is on and the folder is
  trusted.
- `out1`, `clipath1` (`src/outside_agents.rs`, `src/cli_path.rs`, served
  through `outside_tools` in `src/server/settings_tools.rs`): Settings >
  Outside agents. `outsideAgents` lists `<data>/outside-agents/agents.json`
  as `OutsideAgentStore` keeps it, with the endpoint from the
  `endpoint.json` the app publishes while it listens; `outsideAgentAction`
  mints a `cso_` token (kept only as its hash), sets a level or revokes,
  sets an agent's guardrails (`setGuardrails`: autonomy propose or start,
  maxRunning, maxPerDay; `cs_thread_start` checks them through
  `outside_agents::may_start`, whose `Reservation` holds the start's
  place until the thread's record exists, or frees it when dropped) or
  stops the threads it started (`stopStarted`, marking them `stoppedAt`
  so they no longer count as running), writing the file 0600 in a 0700
  folder by write and
  rename. The app's
  store re-reads the file when it changes, so these hold from the agent's
  next call. `cliPath` and `cliPathAction` install the engine's `slatectl`
  launcher on the PATH, unavailable on Windows, never with
  administrator rights.
- `out2` (`src/outside_mcp.rs`, hosted by `src/server/outside_endpoint.rs`,
  its verbs in `src/server/cli_threads.rs`): the outside MCP endpoint
  itself, as `OutsideMcpServer` serves it - loopback Host and Origin only,
  dynamic client registration with loopback redirects, PKCE S256 sign-in,
  a 30-day bearer, and the `cs_*` tools at the agent's level (the thread
  verbs, and the loop's `cs_project_read`, `cs_team_list`, `cs_team_read`,
  `cs_team_ask` and `cs_watch` in `src/server/cli_team.rs`). An agent
  asks a teammate in a chat of its own, `<teammate>~<agent id>`
  (`team::scoped_id`): the teammate's record under that id, so its
  transcript, session, scratch, proposals and the tickets its relay's
  `propose_ticket` keeps (`team/<scoped>/outside-tickets.jsonl`, under a
  file lock) are apart from the operator's chat and other agents'. A new
  chat's first turn starts with the end of the operator's chat. Its
  proposal is settled `outside` when handed over and is never a card;
  readTeammateChat lists these chats as `outsideChats` and reads one with
  `outsideAgentId`. An answer's `status` is the call's; a thread's is
  `threadStatus`, a teammate's `teammateStatus`, a land's `landStatus`. It
  runs while a connection sends `hostOutsideAgents` (the React workspace
  window does) and stops when the last such connection goes. A first
  sign-in is put to the hosts as `outsideApproval`, one at a time, and
  answered by `answerOutsideApproval` (a null level refuses); with no host
  it is refused, and the desktop's main process refuses one at once when
  no workspace window is up. Ask each time stamps `askEachTime` on threads
  it starts, so their Claude and Codex chats ask before tools. The verbs
  see only the workspaces the hosts name in `workspaceDirs` (sent again as
  they change), as the app's see its mounted ones. A start answers once the
  record is written, the worktrees cut behind it; a row's state is
  `stateOf`'s, read from the record and the chat (pending, running, failed,
  dormant); a line sent to a Grok chat mid-turn is queued
  (`per_turn_queue`) and goes in as the next turn when that one exits.
- `confirm1` (`OutsideHost::confirm` in `src/server/outside_endpoint.rs`):
  a land, pull request or release an agent asked for waits on the
  operator's yes. It is put to the hosts as `operatorConfirm` (kind land,
  request or release; who asks, as the agent named itself; detail lines),
  one at a time, answered by `answerOperatorConfirm`, and closed with
  `operatorConfirmClosed`. No host, no answer in 10 minutes, or no window
  (the desktop's main process) is a no. Only slatectl typed in a terminal
  (`c.cli` with no `from_thread`) skips it, as the operator.
- `land1` (`src/land.rs` for the git, `src/server/lands.rs` for the run,
  verbs `thread.land.*` in `src/server/cli_threads.rs`): threads, or a
  orchestrator with its sub-threads, merged into local main as one. Each
  repo is integrated in a worktree of its own on `land/<id>`, never the
  main checkout; a conflict stops it with skip, retry, hand off or abort;
  then the confirm card; then every repo's base moves together by
  compare-and-swap (ff-only where it is checked out), or none does. It
  never pushes. Undo puts the bases back while nothing landed on top.
  With `release`, `src/release.rs` reads each repo's profile
  (`.commandslate/release.toml` on the base, or the workspace's
  `release_profiles`): checks on every land, then prepare committed on the
  land branch, a local tag after the move, and publish in a detached
  checkout only after a "release" confirm that even the operator's slatectl
  gets. `thread.release.show` (cs_release_read) shows the profiles, or
  `release::detect`'s signs and a suggested release.toml.
  A land with `request` (`thread.request.open`, cs_request_open) opens a
  pull or merge request per repo instead of moving the bases: one thread's
  own worktree branch (an orchestrator's once its sub-threads are merged in,
  refused before; several unrelated threads refused), never a branch made
  for the request, so the deck tracks it by that name, through
  `ship::open_request` after a "request" confirm; `thread.request.show`
  reads them with `ci::read`.
- `src/main_mode.rs`: a thread with merge-to-main on has each turn's
  commits merged into its base after the turn; a
  failure is handed to the thread's agent as a [board] message.
- `hauth1`, `cliup1` (`src/harness_auth.rs`, `src/cli_updater.rs`,
  served in `src/server/settings_tools.rs`): Settings > Integrations.
  `harnessAuth` probes each harness's status command as
  `HarnessAuthService` does; there is no sign-in here. `cliUpdates` and
  `updateCli` are `AgentCliUpdater` over this engine's chats: its clock
  starts on the first ask (the desktop client asks once it connects), it
  does nothing automatic while `agentCliAutoUpdate` is off, its schedule
  (each CLI's next check, and the transient failures backing it off) is
  kept in `<data>/cli-updates.json`, and an updated CLI's idle chats are
  ended so their next turn resumes on it. A spawn that sets PATH itself takes
  `worktree_setup::shell_path`.
- `src/devtools_retired.rs`: Development tools are gone. At `serve` start
  it takes back out the shell integration they recorded in
  `<data>/shell/integration.json` (the profile blocks, the fish conf, the
  Windows user PATH entries and variables), then forgets the record; it
  tries again each launch until that works. `<data>/tools` is left alone.
- `hacct1` (`src/harness_accounts.rs`, `src/harness_account_hub.rs`,
  `src/harness_login.rs`, served in `src/server/settings_tools.rs`): the
  bottom bar's account switcher. `harness_accounts.rs` is
  `HarnessAccountsRegistry` over the same `harness-accounts/accounts.json`
  (slots, default, thread pins, the slot an add is signing in), with a
  workspace's pin in `workspaces.json`'s `harnessAccountIds`; the hub is
  `HarnessAccountHub` (probes three at a time, duplicates merged by email
  and org into the system account, else the default, postponed while a chat
  runs on the loser, switch, pin, add, sign-in, remove, restart of the
  chats still on another account). `harnessAccounts` answers the view for
  the workspace in front and `harnessAccountAction` acts; notices and
  refusals are kinds the client words. A chat the engine starts launches on
  the thread's pin, the workspace's, the default, else the system account:
  Claude Code with `CLAUDE_CONFIG_DIR` (its conversation carried into that
  home first), Codex with `CODEX_HOME` as the slot, Grok with its home's
  sign-in seeded from the slot. A sign-in runs the CLI's own login under
  the slot's home; a pasted code goes to its stdin and is never echoed,
  logged or kept. One sign-in and one Add account run at a time, each
  claimed in the hub's state before its work starts. When a sign-in ends,
  the slots are probed after any probe already running; a new slot read
  signed out is removed, and one the CLI signed in whose status cannot be
  read is kept for the next probe to settle (`signInUnread`). Antigravity
  keeps one sign-in in the keyring for every folder, so it has no second
  account (`canAdd` false, `add` refused). With a `threadId` each harness also names the account
  that thread is on (its running chat's, else its pin's), and `moveThread`
  is the thread bar's account menu: the thread pinned to the slot (no pin
  when it would follow that account anyway), its chat's limit cleared, and
  its idle chat relaunched there at once, resuming the conversation; a chat
  mid-turn moves on its next start and gets the client's `midTurnNote` as
  a relay turn. Each usage limit a chat's line reports (the `Recorder`) is
  held against the slot it launched on, as `recordLimit` does, and a slot
  row carries it as `limit` until a reached one resets; `readThreadChat`'s
  `usageLimit` is the chat's own (`chat.limitReached`). Both are in memory.
  Check it only on a scratch data dir with a stand-in `claude`, and never
  complete a real sign-in. Not here yet: each account's own usage for that
  menu.
- `usage1` (`src/usage.rs`): `harnessUsage` is each installed, signed-in
  harness's plan usage:
  Claude Code from one `claude -p /usage` (thirty seconds at most, its prose
  parsed whatever it exits with), Codex from the last `token_count` event of
  the newest rollout under `CODEX_HOME` or `~/.codex`, Grok from the newest
  billing line in `logs/unified.jsonl` under `GROK_HOME` or `~/.grok`. No
  figure carries a reason (`unknown`) and is never a zero. Each figure is
  kept (Claude Code ten minutes, Grok five, Codex ninety seconds) unless
  `refresh` asks again. Codex and Grok count as signed in when their
  `auth.json` is there; the file is never opened. Not here yet: account
  slots, pane homes' rollouts, and Grok's live billing read. Check it only
  against a stand-in `claude` and scratch homes.
- `ins1` (`src/insights.rs`): `insights` is the desktop's Insights page, a
  workspace's top-level threads as tasks (a sub-thread's turns count to its
  top thread): turns, tokens and cost by model, by local day and by `depth`
  (how far into the task a turn came, in the order taken: turns 1 to 5, 6 to
  15, 16 to 30, the rest), which is what the page's "As a thread grows"
  reads; each `days` row also names the `provider` whose transcript the turns
  came off, for the split by harness, and the `account` slot they ran on
  where the turn's end noted one (the `Recorder` writes it on `turn_end`;
  kept in `usage_turn_accounts`), for the split by account. Each
  transcript's `TurnComplete` usage (through `chat::line_parser`) goes into
  the data root's `commandslate.sqlite` (`usage_transcripts`, `usage_turns`),
  titled from its `threads` and `closed_threads` tables; a transcript
  is read again only when its size or time moved, and one that shrank
  (cleared) keeps its old turns as an earlier generation, so spend is never
  lost with a chat or a deleted thread. Claude Code's `total_cost_usd` is the
  process's running total, so a turn's cost is the step from the last
  result (a drop is a new process). A cost no turn reported is null, never
  zero. Answered off the runtime's threads; a store error is
  `insightsUnreadable`.
- `goal1` (`src/goal.rs`, served in `server.rs`): a thread's goal for a
  chat the engine runs, kept in the pane's `chat_goal.json` in the app's
  shape. `setGoal` starts, pauses, resumes, rewords or clears it
  (`readThreadChat`'s `goal`, a `threadChatChanged` notice when it moves);
  the desktop client sends it for `/goal`. `serve_pane` prompts the agent
  three seconds after each turn ends, up to twenty-five times in a row,
  pauses after a failed turn, and takes `update_goal`'s `goal.flag`. The
  prompts are `goal/start` and `goal/continue` from `prompts/`,
  recorded as relay turns. A goal still pursuing with no chat running reads
  as paused. A Grok chat is a process per turn, so each prompt is a turn
  of its own: `continue_goal` starts it three seconds after the last one
  exits, and `per_turn_chats` keeps the goal from reading as left behind
  in between.
- `ask1` (`src/chat_mcp.rs`, `src/thread_brief.rs`, `src/questions.rs`,
  served in `server.rs`): a chat the engine runs is a thread agent's pane
  to CommandSlateMCP. `wire_chat` gives it the variables the app gives one
  (`chat_mcp::environment`) and a pane record under
  `workspace-mcp/sessions/` on the shared HTTP host, or the stdio server
  with those variables when the host is not up within three seconds. Claude
  Code takes it as `--mcp-config` (`<thread dir>/mcp/<id>.json`, 0600) and
  Codex as `-c mcp_servers.commandslate-mcp`, its token in the process
  environment only. The briefing is `BootstrapPrompts.soloBootstrap` from
  `prompts/`, written to the pane's `bootstrap.md` and put in
  front of the first turn of a new conversation; the transcript keeps the
  operator's words alone, and Claude Code gets the durable pointer as
  `--append-system-prompt`. `ask_operator`'s question is read from the
  pane's `question.json` (`readThreadChat`'s `question`, a `threadChatChanged`
  notice to a watcher when it is asked, answered or runs out) and
  `answerQuestion` writes `answer.json` in the `cs-seq` envelope. Claude
  Code's own `AskUserQuestion`, and `ExitPlanMode` while
  `intercept_plan_approval` is on, go through the same file: its
  `--settings` carries CommandSlateMCP's `--ask-hook` as a PreToolUse hook
  (`claudePaneHooksSettingsMap`'s ask half), which denies the tool with the
  answer, or with "questions are off" while `allow_operator_questions` is.
  When either tool reaches the permission prompt instead (no CommandSlateMCP
  found, or the hook let it through), `src/operator_tools.rs` does the
  hook's work: the question in the pane, the same deny back, `ExitPlanMode`
  a plan approval while intercepted and else a yes or no (allowed outright
  on full access). Neither is ever an approval card, and Stop takes the
  question down. A step whose result is the operator's answer carries
  `operatorAnswers` and is not an error. `locate` names this engine's own
  `mcp` (a test binary finds the engine above it). While
  the chat's process runs, `serve_pane` reads the pane twice a second:
  `set_thread_state`'s `thread-state.flag` (`src/thread_state.rs`) files
  the record's `needsYou` note, or pins the thread as finished, and the
  operator's next `chatTurn` clears the note. A Grok chat takes its
  servers from its home alone, so each turn runs in a home of its own
  (`src/grok_home.rs`, as `prepareAgentHome` builds a pane's):
  `<thread dir>/agent-homes/grok/<id>` as `GROK_HOME`, with CommandSlateMCP
  in its `config.toml` (0600; `headers` where Codex says `http_headers`),
  the account's `auth.json` and `mcp_credentials.json` hard-linked in from
  the engine's `GROK_HOME` or `~/.grok` (a token the CLI refreshed by
  replacing the file is carried back, as `adoptRefreshedSignIn` does), and
  the chat's folders in `trusted_folders.toml`, since nobody answers its
  trust prompt. The briefing goes ahead of the first turn of a
  conversation that home does not have, and the pointer as `--rules`.
  Check it only against a stand-in `grok` and a scratch `GROK_HOME`. Not
  here yet: Grok's turn hooks and edit-deny rules, the briefing's SDK, dependency, ticket and
  review blocks, and the pane's other files (browse), which only
  the app answers. The pane's `cli/` is `cli1`'s.
- `cli1` (`src/cli_host.rs`, `src/server/cli_serve.rs`,
  `src/server/cli_threads.rs`): `slatectl` for a chat the engine runs.
  The chat's launch carries the
  pane's CLI variables and `<data>/cli-bin` first on `PATH`, holding a
  `slatectl` launcher for this engine's `cli`; `serve_pane` heartbeats
  `cli-host.lease` in the workspace (which `slatectl` takes as a live
  host) and answers the pane's request files, each under its own deadline.
  The pane is read every half second and at once on `paneNudge` (`nudge1`),
  which `slatectl` sends over the wire after it files a request, as
  `update_goal`, `set_thread_state`, `name_thread` and `name_branch` do after they leave
  their flag (`client::nudge_panes`); the nudge is only a hint, so a
  sandbox that refuses the connection, or an older host, costs the poll's
  wait and nothing else.
  Runs are engine PTY sessions under the thread (`run-<stack>-<name>-<action>`
  and a mark of the folder it runs in, on the given board dir), found in a checkout's package.json scripts,
  Flutter pubspecs and .NET projects as the app's catalog finds them;
  `runsChanged` tells the threads watchers one started or ended, and
  `browser open`/`close` is `previewRequest` to them (unavailable when no
  client watches). The `thread` verbs go through the engine's own wire.
  A sub-thread takes its repos from its orchestrator's record
  (`link_thread_plan::sub_thread_folders`), so an orchestrator with no
  project hands on the repos added to it.
- Diagram mode (`server.rs`, `turn_queue.rs`): `chatTurn` and `queueTurn`
  take `diagram: true` beside `research: true`; the
  `prompts/diagram-mode/brief.md` brief goes in front of the agent's copy
  (never the transcript's), asking for a Mermaid `.mmd` (or `.svg`/`.html`)
  shown with `show_in_chat`, which the chat draws.
- `plugin1` (`src/user_plugins.rs`, `src/server/plugins.rs`): user plugins, the deck
  panels a thread's agent made with CommandSlateMCP's `plugin_*` tools, kept
  in a workspace's `plugins/` (one
  `<id>.json` each, `disabled.json` for the switches). The MCP server
  writes an agent's saves; the engine writes only the operator's:
  `setPluginEnabled`, `deletePlugin`, and `savePluginData` (compare-and-swap on
  `revision`, so an agent's write wins; `pluginConflict` carries
  `currentRevision`). `plugins` lists the summaries, broken ones included, and
  `plugin` reads one whole. It caps sizes and never validates components: the
  React client's strict A2UI processor does. `watchPlugins` polls the folder's
  names, lengths and times once a second and sends `pluginsChanged`, the
  engine's own writes included, and the first look at a newly watched
  folder. A broken plugin's `broken` is a code (`user_plugins::broken_code`),
  which each client words. `pluginAction` checks the
  action and the plugin, drops one pressed within 750 ms of the plugin's last
  (by the action's own `timestamp`), renders the `plugins/action` prompts byte
  for byte as `userPluginActionLine` does, and hands the line to `chatTurn`
  for the thread that made the plugin as a relay turn, as the app hands it
  over, whose refusals pass through. Check it only on a scratch data dir.
  A plugin's `placement` is `deck` or `chat` (a summary carries it); a chat
  plugin is also drawn live in its thread's chat, at the step
  `readThreadChat` marks `chatPluginId` (`user_plugins::chat_plugin_id`, from the
  `plugin_save` call's own arguments). A `show_in_chat` step that
  showed its file is marked `shown` (`src/chat_shown.rs`, from its result:
  the title and the stored copy's path) for the desktop's card; the copy
  lives in the chat's own `shown/` folder (`mcp_server/chat_files.rs`), and
  the desktop's main process serves only files under one; a page's script runs,
  in a sandboxed frame with no origin of its own
  (`client/src/main/localFiles.ts`). A fork takes its own copy of the folder
  (`thread_fork::carry_shown`), and clearing a teammate's chat removes its. There is no library: an earlier
  `publish_artifact` step still reads as `shown`, so old chats keep their
  cards.
- `repo1` (`src/repo_requests.rs`, served in `server.rs`):
  `add_repo_to_thread`'s request is read from the pane's
  `repo_request.json` (`readThreadChat`'s `repoRequest`) and
  `answerRepoRequest` settles it: a no, or the proposed repo or another
  candidate put on the thread as `addRepoToThread` does, linked to the
  workspace first when it is not, with the outcome in
  `repo_request_result.json`. A Claude Code or Codex chat is then
  relaunched once its turn ends, so its launch carries the worktree, and
  told to continue. `alwaysAllow` sets the record's `auto_add_repos`, and
  `serve_pane` then adds a linked repo unasked. `create_project`'s request
  (`newProject`, with the `path` it would be made as and whether it
  `exists`) always waits for the operator, and its yes is
  `_applyProjectRequest` (`repo_requests::create_project`): the name in
  `projectFolderName`'s style made in the workspace root (an existing
  folder is used with its files), linked through `updateWorkspace`, and `git init`
  by `prepareThreadRepos`' rule (no repo yet, or inside another repo that
  tracks none of it; `autoGitInit` does not decide it, as in the app). With
  `addToThread` it goes on the thread as `_addRepoToThread` puts a linked
  repo: a repo with no commits is worked in place (`repoRoles` checkout,
  no worktree, `worktrees::add_repo_in_place`), and the chat is relaunched
  as above; without it the status is `created`. The reply is `repoRequestAnswered`, the outcome for the
  client's notice. A request is held while one answer is carried out, so
  a second answer (or `serve_pane`'s auto-add) meanwhile is refused rather
  than overwriting its result. `tests/create_project.rs` runs it on
  scratch roots.
- No folder is ever made from the idea box's words. A thread started with
  no project (an empty space, or No project picked) is an ordinary
  `createThread` on no repo, at the space root; its briefing
  (`prompts/chat-only/no_repos.md`) has the agent ask the operator what to
  call the project, or which to attach, before it calls `create_project` or
  `add_repo_to_thread`.
- A new project is made by its name alone, and its hub takes the first
  request. `nameProject` (`src/project_namer.rs`, `pname1`) suggests names
  from a request: one quick call, up to four names, nothing kept. The first
  request's
  orchestrator is created with `newSpace` (and `newSpaceLayout`: `monorepo`
  or `repos`), stamped on the record, and only that record's briefing
  carries `prompts/new-space-coordinator/`: it decides the repos, draws a
  logo and sets it with `set_space_logo`, makes the repos, and has one
  sub-thread build the first version, asking nothing. `set_space_logo`
  (`workspace_icon::set`) and `name_space` (the workspace's `displayName`)
  are the thread agent's; neither moves a folder.
- `run2` (`src/codex_chat.rs`, `src/thread_chat.rs`, served in
  `server.rs`): `run1` for Codex and Grok. A Codex chat is one `codex
  app-server` under the chat's key with a `codex_chat::Driver` on the
  session, as `CodexAppServerBackend` drives it: the handshake, `thread/resume`
  (a conversation the server no longer has becomes `thread/start`),
  `turn/start` with the thread's model and reasoning, `turn/interrupt` for
  Stop, and the thread's folders as a `permissions.board` profile, with
  each linked worktree's own and repo git dirs writable (Codex keeps the
  dir a `.git` file names read-only otherwise, so no commit). CommandSlate's
  tools go in with `default_tools_approval_mode = "approve"`: it gates them
  itself, and Codex would ask for some under a policy that never asks. It never
  asks unless the workspace's mode is `prompt`; then a server approval
  request waits on the driver, shows in `approvals` and is answered by
  `answerApproval` (an allow for good is Codex's own, for the session). A
  failed handshake is recorded as a failed turn and ends the process. A
  Grok turn is its own process (`grok -p`, streaming-json, a new
  `--session-id` first and `--resume` after, stdin closed), refused while
  one runs; Stop ends the process. A Codex or Grok process that exits
  mid-turn is recorded as an error and a `turn_end`. `setThreadProvider`
  moves a thread to another agent: the record's provider, the new agent's
  transcript touched so `resolve_chat` picks it, the other agents' chats
  ended. Each agent keeps its own transcript and conversation id, so a
  move back finds them. Check it only against stand-in CLIs on `PATH`,
  never the real ones.
- `turn1` (`src/turn_changes.rs`): a completed turn's changes for a client
  on this machine, as `TurnDiffController` reads and reverts them.
  `turnPatch` is git's own patch between the turn's checkpoints in one repo
  (renames followed, `-w` when asked, one file when named), cut at a file's
  start over 3 MB. `revertTurnFile` puts one file's working copy back to
  the turn's start (`git restore --source --worktree`; an added file is
  deleted, a renamed one gets its old name back) and only for a path git
  lists as changed in that turn. The index, commits and branch stay. Test
  it only against scratch repos.
- `rwd1` (`src/rewind.rs`): `performChatRewind` for a thread chat.
  `rewindPlan` reads what restoring a message's start checkpoint touches
  (files, commits since, hand edits). `rewindThread` restores the code
  (deletes first, then the checkpoint's files from a temp index; commits
  since stay), hides the conversation from that message with a `rewind`
  record, or both, and returns the message's words. Before it restores, it
  takes an undo snapshot, and `undoRewind` puts it back. The notice lives in
  memory until the next turn, which commits the rewind: the live chat ends,
  the stored session is cleared and the turn carries the `rewind/replay`
  brief, for every provider. Refused while a turn runs. `readThreadChat`
  marks the user messages that carry a checkpoint. Test it only against
  scratch repos and a stand-in CLI.
- `tlist1` (`src/thread_list.rs`): `threadList`, the sidebar's rows:
  `threadActivityOf` with `ThreadWorkingHold`, `threadRowStatus`, and the
  entry's facts, over the chats the engine
  runs. Working is never guessed from what runs: a thread is working on a
  turn, or between turns (watch1) while its agent waits on something it
  said it waits on. A sub-agent and a workflow's run count by themselves;
  a monitor or a backgrounded command counts only once the agent named it
  in `wait_for_background` (the fold reads the call off the transcript,
  `chat_work::Work::wait`, so nothing is written or asked), and a
  `slatectl` run only when started with `--ends` (`cli_serve::Run::awaited`).
  Such a row is working and in the Working group, the watch carried beside
  it as `watching` for the row's words, its status as it would be; what
  waits on the operator still wins the status. Everything else still
  running (a dev server, a watcher) is `leftUp` on the row, a quiet note
  that is never working. The `threads` reply's `working` lists a watching
  thread too, and a quiet suspend leaves a thread with anything running
  alone, waited on or left up (`wake::Busy::watching`). A chat read carries
  every background command and monitor it ran as `backgroundTasks`, for
  the deck's Background tasks tab. What a process left
  running ends with it: a line of another session settles it
  (`DeskFold::item`), and `runs_in` tells a new session that has yet to
  write one.
  The hold and when each thread came under Working live in memory,
  one per workspace for every client. Git counts are kept per thread and
  read after the reply when missing or stale (20 seconds, 5 while
  working); `fresh` reads every one before it. A ticket shows as a plugin's
  badge on the row, the model from the thread's tuning.
- `ci1` (`src/ci.rs`): CI per thread over `gh` and `glab`. Readings are kept per (checkout, branch) in memory
  and read after a `threadList` reply when due (30 seconds while a check
  runs or the branch is unpushed, 5 minutes once settled); a failed host
  answer keeps the last checks. Rows carry them as `ci`, and PRs/MRs never
  say a row's status word (a thread spans repos): the hover card lists them. `threadChecks`
  reads a thread's now; `ciFailures` writes the failed jobs' log tails
  (40 lines, colours stripped, fenced longer than any backtick run) as
  one message, from the kept readings (read again only where due, and
  only for the repo a send names) with the logs read side by side. The
  client sends it into the running reply where the CLI takes one (Claude
  Code, Codex), else as the operator's turn.
- `pr1` (`src/pull_requests.rs`): pull requests over `gh` and `glab`,
  read-only and never kept: each list is the host's answer now.
  `pullRequests` takes a `threadId` (each repo's PRs/MRs from the thread's
  branch, open or landed, ten at most; an unpushed branch says so without
  asking the host) or a workspace `folder` (the repo's open ones, thirty at
  most), each with the checks on its head: GitHub's come in the list's
  roll-up, GitLab's are each open MR's branch pipeline, read six at a time.
  `pullRequestLog` reads the end of one job's log (200 lines) by the URL its
  check carries, in a repo the scope names; only digits from that URL reach
  the CLI. The agents' `pull_requests`, `pull_request_log` and
  `pull_request_failures` (`src/mcp_server/pull_requests.rs`) read the same
  for the pane's thread, or any workspace repo by name.
- `prr1` (`src/pr_review.rs`, `src/pr_review_draft.rs`, `src/server/pr_review.rs`):
  the operator reviewing a PR/MR in the app. The draft (line comments,
  summary, replies, GitLab's viewed ticks) is one file a request in the
  workspace's `pr-reviews/`, written before a change is answered. Each read
  places its comments on the changes as they are now, by their lines' text;
  one that fits no more is kept, marked and never sent. A submit is for the
  draft (`rev`) and commit (`head`) that were on screen, one at a time, and
  notes itself in the draft before the host is asked: when the host never
  answers, the next read asks it whether it has the review before anything
  can be sent again. GitHub gets one `POST /pulls/N/reviews`; GitLab draft
  notes published together, then the approval, and is refused while the
  operator has other draft notes there. Request changes is not offered on
  GitLab, whose REST API has none. **Posting is the operator's click alone**:
  it is refused over the LAN listener, and no agent tool or `slatectl`
  command may call `submitPullRequestReview` or `replyPullRequest`. What
  people wrote reaches the CLI as JSON on stdin.
- `prw1` (`src/pr_watch.rs`, `src/server/pr_watch.rs`): `watchThreadRequests`
  has a thread's PRs/MRs watched, off until the operator asks. The
  automations tick looks at each watched thread every two minutes (slower
  while its host cannot be read), never while it is on a turn, and wakes it
  with one note: failed checks once the rest settle, a conflict, a comment or
  review, a merge or close. News starts a turn unattended, so only authors
  the repo trusts count (GitHub's association or an installed app, GitLab's
  Developer role) and never the operator's own login, which the agents share;
  their words go in quoted. What was told is in the thread's `pr-watch.json`,
  written after the note arrives. The watch ends itself after the last
  request does, or after 20 turns.
- `runt1` (`src/run_tools.rs`, `src/server/runs.rs`): Run Tools across a
  workspace. `runTargets` is `cli_host::targets` for each repo's main
  checkout, then each open thread's worktrees; `runStart` starts one (or a
  command) as the same PTY run `slatectl run` starts, for the operator: an
  `Origin` with no pane, so no `slatectl` env, and the thread whose
  worktree holds it. `runList` groups every open run on the workspace, the
  agents' too: the workspace's own first, then a thread each in the order
  its first run started, live first, each with the URL it printed.
  `runsChanged` carries `byAgent`, and comes again when a run first prints
  a local URL (watched for ten minutes).
- `cdetail1` (`src/commit_detail.rs`): `GitService.commitDetail` and
  `commitFileDiff` for the graph's commit sheet, against the first parent
  (a root lists everything as added). gitWrite's `branchAt` and `revert`
  are the sheet's actions; a revert that conflicts stops for `conflict1`.
- `conflict1` (`src/git_conflict.rs`): conflict resolution
  for merges, rebases, cherry-picks and reverts, always
  probed from git. There is no take-a-side write: the thread's agent
  resolves the files. `markResolved` stages one (a deleted one is a
  `git rm --cached`). Continue never opens an editor (`GIT_EDITOR=true`). `conflictsToAgent` relays the instruction as the
  thread agent's next turn, as `mergeIntoThread` hands off a conflict.
- `thr2` (`src/threads.rs`): `pinThread`, and `deleteThread`, which drops
  the record and its sub-threads' at every depth (kept in
  `usage/closed_threads.jsonl`), ends their sessions, then deletes the
  scratch folder, or the whole thread directory when asked. Worktrees stay
  as leftovers, each sub-thread's as the root's: with no record holding
  them, the Worktrees dialog and the cleanup rules treat them alike.
- `tgrp1` (`src/thread_groups.rs`, served in `server.rs`): the operator's
  own groups of threads in a space's list, kept in the workspace dir's
  `thread-groups.json` so they follow the space. `threadGroups` reads them;
  `createThreadGroup` (optionally with a first thread),
  `renameThreadGroup`, `deleteThreadGroup` (its threads go back to the
  list), `moveThreadGroup` and `setThreadGroup` (a thread in, to another
  group, or out with no `groupId`) write them, each replying the whole
  list, and broadcast `threadsChanged` with `groups: true`. A thread is in
  one group at most; a sub-thread stands for its top-level thread; ids of
  this engine's archived threads and sub-threads are left out of every
  reply, and archiving (`threads::archive_thread`) takes the thread out of
  its group, so bringing it back puts it in the ungrouped list; closing
  (`threads::remove_thread`) takes it out for good.
- `tgrp2` (same module): a space's groups hold its threads on every
  computer. An id this engine has no record of is another computer's
  thread and is kept; `createThreadGroup` and `setThreadGroup` take
  `elsewhere: true` for one. The file and every `threadGroups` reply carry
  `updatedAt` (ms, moved forward on each write, past the stored stamp even
  with a slow clock); `putThreadGroups` writes another computer's copy over
  this one only when its `updatedAt` is newer, keeping that stamp, and
  broadcasts only when it wrote. The app (`syncThreadGroups` in the
  client's store) reads every copy of a mirrored space and puts the newest
  over the older ones.
- `shelf1` (`src/thread_shelf.rs`, `src/server/shelf.rs`): threads out of
  the main list. `snoozeThread` puts a top thread and its sub-threads away
  until a time (`snoozed` on the top thread's record, epoch ms, so a time
  zone moves nothing); `tidyThread` does it for good until something moves
  (`tidied`, with `why`), and the engine does it by itself by the settings
  `tidyMergedThreads` and `tidyQuietDays`. Only marks on the record: nothing
  is ever ended, archived or deleted, and coming back leaves `relisted` with
  its why. `run_shelf` looks every 20 s against the wall clock (a slept or
  shut computer wakes them late, never not at all) and tidies every ten
  minutes. A snooze ends early for something new that waits on the operator,
  a failed turn or the operator's own words, never for an agent merely
  working. `candidates` and `tidy` hold every "never tidied" rule; one that
  cannot be read counts as a reason to keep the thread. A new way for a
  thread to be busy or to hold unsaved work must be added there.
  `threadsShelved` tells the windows what moved; `threadList`'s groups are
  unchanged, so the client places rows by the record's marks.
- `subrm1` (`src/thread_removal.rs`, served in `server.rs`): closing or
  archiving a thread takes its whole subtree (`threads::descendants`,
  parents before children); a sub-thread alone takes only its own, and
  `parentId` stays. Archiving stamps the subtree with the thread's
  `archivedAt`; taking it out (or pinning it) brings back those bearing that
  stamp, so one archived on its own earlier stays archived.
  `previewThreadRemoval` (reads only) replies `threadRemoval`: every
  descendant with its depth, and per thread the worktrees it owns (none for
  a sub-thread in its parent's) with commits ahead of `baseBranch` (else
  `baseCommit`) or uncommitted changes.
- `wsf1` (`src/workspace_folders.rs`): `createFolder` makes a folder by
  name inside a workspace's root (the app's folder name rule), and
  `cloneRepo` clones a link there with the machine's own git, never
  prompting; a failed clone leaves nothing behind. Only https, http, ssh,
  git and scp-style links are taken, after `--`. Neither lists the folder
  on the workspace: the client saves that with `updateWorkspace`.
- `wsf2` (same file): `rootFolders` lists a root's folders (hidden ones
  skipped) and which are already linked; `cloneRepo` takes a `branch`,
  `shallow` and `submodules`. `hostRepos` lists the signed-in repos of `gh`
  and `glab` (each source answers alone, a failure as its `error`), and
  `remoteBranches` reads a link's branches with `git ls-remote`. Every call
  runs quiet (no prompt, no colour) and bounded at twenty seconds. A new
  workspace is chosen before it exists: `workspacesRoot` answers the folder
  workspaces live in (`workspacesRoot` in settings.json, else
  `~/Developer/Workspaces` on every platform, unless only a legacy
  `~/Workspaces` or, on Windows, `Documents\Workspaces` is there) and makes
  it with `create`;
  `rootFolders`, `createFolder` and `cloneRepo` take a `root` in place of
  `workspaceDir` (a folder made there takes any name a file system can
  hold); and `initRepos` runs `git init` where there is no repo yet.
  `wsf3`: `defaultSpace` is `firstRunDefaultSpaceHost`: with no workspace
  saved and `defaultSpaceCreated` unset in settings.json, it makes
  `<workspaces root>/default-space` and saves it as the root of a workspace
  with no folders and the client's name for it (its home, not a project, and
  not a repo: projects are made inside it), then sets the key, so it is
  made once ever. The desktop client asks it once at start.
- `wsicon1` (`src/workspace_icon.rs`): a workspace's own icon, `icon.png`
  (scaled to 128px) or `icon.svg` in its dir, told as a data URL in
  `Workspace.icon`. `setWorkspaceIcon` takes a picture's path, or none to
  take it off; `findWorkspaceIcon` ranks the square logo and icon files in
  the workspace's projects and has the quick model pick among the best by
  their paths (`prompts/workspace-icon/pick.md`), taking the top-ranked one
  when it gives no answer. Neither writes `workspaces.json`.
- `wset1` (`src/workspace_settings.rs`): `workspaceSettings` and
  `setWorkspaceSettings` read and write a workspace's own `settings.json`
  (`WorkspaceSettings`), for the keys in `KEYS` only:
  `director_approval_mode`, `thread_namer_prompt` and
  `pr_text_prompt`. A `run1` chat starts in `bypassPermissions` (full
  access, the default) unless the mode is `prompt`, which starts it in
  `acceptEdits` and asks about the rest. The reply carries the built-in
  prompts an empty one follows. It writes as `set1` does. `nameThread` reads
  the namer prompt and `writePullRequestText` the pull request one. The
  thread mode is stored for the app: the engine starts Chat only threads.
  `unattended_tool_policy` settles a chat's waiting approvals once no
  connection has watched agent news (`watchAgentNews`) for five seconds:
  an allow, or a deny worded by `director/unattended_pause`. `diff_base`
  picks the ref `threadGit` counts from. Each chat the engine starts gets
  the thread's `state.json` and `STATE.md` as `OrchestrationService.writeState`
  writes them (`thread_chat::write_board_state`, every key at
  `WorkspaceSettings`' default when unset), and a settings write rewrites
  every thread's file already there, so `get_workspace_state` reads
  `auto_merge_request` with no window open. There are no reclaim
  switches: a worktree is never removed automatically.
  `default_agent`, `default_model` and `default_effort` are what new work
  in the space starts on when nothing names an agent (`default_agent`,
  `start_on_default`): `createThread` with no provider, a link or
  `start_thread` plan with no harness or model (`link_thread_plan::
  with_space_default`), `draftSkills`, a record with no provider, and the
  default flag in `harness_options`. An agent that is not installed counts
  as unset, and unset keeps each start's own rule (Claude, else the first
  ready). The model and level are written as the new thread's pick, so a
  pick of its own replaces them and existing threads keep theirs.
- `gitw1` (`src/git_write.rs`): `gitWrite` is Source Control's writes on a
  checkout the engine knows (a workspace folder or a thread's worktree):
  stage, unstage, discard, delete an untracked file, commit, fetch, a
  fast-forward-only pull, push (setting origin as the upstream when there is
  none), switch and a new branch. Git's own refusal comes back as
  `gitRefused`. Nothing is ever forced, and no hook is skipped.
- `sync1` (`src/remote_sync.rs`): `syncRemote` is `syncRepoRemote` on such
  a checkout: `fetch --prune`, then a fast-forward of the checked-out
  branch only on a clean tree with nothing local on top, and of a trunk
  that is not checked out (`fetch <remote> <branch>:<trunk>`); every other
  case is a problem in the `remoteSynced` report. The desktop client's
  Projects hub runs it for Fetch all and, while "Keep remotes in sync" is
  on, every ten minutes. Test it only against scratch repos and a scratch
  bare remote.
- `trust2` (`src/folder_trust.rs`): `folderTrustQuestions` names the
  folders the trust question is for (`FolderTrustStatus.undecided`), and
  records as trusted one the Claude CLI already trusts. A Grok chat's home
  trusts only folders whose answer allows it, never a refused one. A Codex
  chat gets one `-c projects={…}` override (paths hold dots, which `-c`
  splits on), carrying the operator's own trusted projects from
  `config.toml`, since the override replaces the table. `trust3`:
  `folderTrustStatus` is each folder's standing for the Projects shield
  (`FolderTrustBadge`).
- `ship1` (`src/ship.rs`): `shipPlan` is what the ship button offers:
  commit when dirty, pull when behind,
  then the first of a request (`gh` or `glab`, found through the providers'
  search dirs), push to the target, push, or a local merge, each disabled
  step with its reason. `ship` runs one. The host CLI is only ever asked
  about sign-in and requests; its token is never read.
- `wtm1` (`src/worktrees.rs`): `worktrees` lists every worktree of a
  workspace's repos with why each is kept (the main checkout, a thread's,
  a live session's, dirty, unpushed), and `deleteWorktree` removes one that
  nothing keeps, refused as `worktreeRefused` otherwise.
- `db1` (`src/db.rs`): one SQLite store per data root,
  `commandslate.sqlite`, in WAL mode: `workspaces`, `threads` (keyed by the
  workspace's folder name under `workspaces/`), `closed_threads`,
  `thread_board_state`, `usage_transcripts` and `usage_turns`. Each record is
  kept whole as JSON in `record`, beside readable copies of its main fields.
  A write is an immediate transaction, so the engine's processes (serve,
  `mcp`, `slatectl`) never lose each other's changes. `db::read` and
  `db::write` reuse the connections a process has opened (up to 8, idle for
  up to a minute; a busy one is never waited for, a new one is opened), and
  never one whose file has been removed or replaced under its name. A write
  checkpoints the log before it returns, so `commandslate.sqlite` alone
  holds everything written. Windows keeps no connection, as an open file
  there cannot be deleted. `store_info` holds the schema version: an
  older file is moved up through `MIGRATIONS` on its first open in a process,
  and one a newer build made is refused (`db::Error::Newer`). A stored record
  that is not JSON is an error, never skipped. Errors are `db::Error` (`Busy`
  when another process held the lock for the whole wait). The import of the
  JSON files earlier builds kept is gone: a data root that never ran 0.1.32
  starts empty, with its old files untouched beside the store.
  `open_existing` is for readers of a data root they do not own, and never
  makes a store. Chat transcripts stay `chat/*.ndjson` files.
- `thr1` (`src/threads.rs`): workspaces and their threads from `db1`, the
  records passed through untouched, so nothing a newer app writes is lost.
  `createThread` (a Chat only thread, with `folders` for repos it works in
  where they are, and with `repos` (tsetup1) the worktrees cut for it, as
  `addRepoToThread` does, before the reply), `renameThread` and `archiveThread` change the changed
  record in one transaction; removing a thread logs it and its sub-threads
  into `closed_threads`. `watchThread` tails a thread's
  `chat/<id>-<provider>.ndjson` (the provider written last, as
  `resolveLinkChat` picks it). `sendToThread` is `LinkChatDirectDelivery`:
  Claude Code only; it appends
  a relay turn to the transcript, then writes the user turn to the live chat
  session's stdin.
- `team1` (`src/team.rs`, served in `server.rs`): the Team as an API, so a
  phone or a desktop reads it from the engine rather than from a window.
  `listTeam` is a workspace's `team.json` with each teammate's presence
  (`teammatePresence` over `team/presence.json`, the transcript and the live
  session); `readTeammateChat` is one teammate's chat projected as the phone
  shows it, with its standing thread proposal; `watchTeam` polls those files and sessions and
  sends `teamChanged {workspaceDir, teammateId?}` until `unwatchTeam`.
  `sendToTeammate` and `stopTeammate` follow `sendToThread`'s rules: Claude
  Code only, refused as `chatUnavailable` while the chat is not running; a send appends the relay turn (`via:
  phone` as the phone's prefix) and writes the turn to stdin, Stop writes the
  CLI's interrupt. `unknownTeammate` and `teamUnreadable` are its own errors.
- `teamw1` (`src/team_store.rs`): `team.json` written for a client that is
  the operator's own window. `teamRoles` is the role picker's list with
  each role's words from `prompts/teammates/roles/`;
  `teammate` reads one record's settings; `saveTeammate` adds a teammate
  or changes one and `removeTeammate` takes one out, ends its chats and
  deletes what it kept (`src/team_leftovers.rs`: `team/<id>`, each outside
  agent's `team/<id>~<agent>`, and `agent-homes/<provider>/team-<id>`). The
  first `listTeam` of a workspace in an engine's run sweeps the same folders
  of every `mate-` id no record names, and never when `team.json` is missing
  or unreadable. A record is written
  in `Teammate.toJson`'s key order with every key it does not set kept,
  and every other record is kept as read; a wrong kind or an unknown key
  refuses the whole change. All of it is refused as `workspaceBusy` while
  an app window has the workspace open, since the app holds the team in
  memory and would write over it.
- `trun1` (`src/teammate_chat.rs`, served in `server.rs`): the engine runs
  a teammate's chat itself. `teammateTurn` starts it when it is not running,
  as `TeammateLauncher` does on Claude Code: `teammateBrief` word for word
  from `prompts/teammates/`, `teammateClaudeArgs`, its
  `team/<id>/scratch` as the working directory, and
  `team/<id>/claude-settings.json` denying an edit under every repo it
  reaches and any push. No worktree is cut here, so its own repos are
  read-only too and an editing role is told its checkout is pending; a
  launch whose rules cannot be written is refused. The session runs under
  the teammate's chat key with a `Recorder` that keeps the conversation id
  in `team/<id>/sessions.json`, and the turn is recorded as the operator's.
  What plugins add comes from `plugin_published::agent_context`
  (`PluginContext::read`). A plugin's `handOff` entry replaces the brief's
  threads section only for the teammates it reaches
  (`plugin_published::HandOff::reaches`): one with no `threadStart` reaches
  teammates that propose or never start threads, and never the threads
  section of one that starts threads itself (`auto`, a builder). That one
  keeps `brief/threads` with `threads_auto`, plus
  `brief/tickets_on_request` (a ticket only when the developer asks) while a
  hand-off exists, even when its record's `handOff` is `issues`. Only an
  entry listing `auto` in `threadStart` reaches it: the plugin's text then
  stands for the section, followed by `brief/ticket_then_coordinator` (once
  the ticket exists, the work runs on an orchestrator thread of its own). A
  record's `handOff: threads` takes no hand-off at all. A teammate the
  hand-off reaches that does not start threads itself, with a builder among
  its `teammates`, also gets `brief/ticket_to_builder` after the teammates
  section: it sends the developer through the filed card's Pass to
  `<builder>` instead of handing the work to the builder.
- `tmown1` (`server.rs` `write_thread`, `team_store::owned_thread_stamp`):
  `createThread`'s `teammateId` makes the new thread that teammate's own,
  as its `start_thread` makes one (`server/cli_threads.rs`): `startedBy`
  its name, `fromTeammate` (which the sidebar nests under its row), and the
  thread in its record's `threads` (`record_thread`), so `watch_threads`
  and `message_thread` reach it. Two callers: a plugin's `cs.threads.start`
  with `teammateId`, where only a teammate whose threads start straight
  away may own it; and the app's proposal card (Start thread), which adds
  `proposalId`, the proposal it claimed with `teammateProposal` first
  (`teammate_proposals::claimed`), and then any teammate of the workspace
  owns it, since the developer said yes. Otherwise `badRequest`; a teammate
  on no team is `unknownTeammate`.
- `trun2` (`src/teammate_chat.rs`, served in `server.rs`): the teammate's
  chat runs on the harness its record's `providerId` names
  (`teammate_chat::HARNESSES`, the app's `kTeammateProviders`), which
  `team::chat_target` follows ahead of the newest transcript. Claude Code
  as above; Codex as `codex app-server` in the scratch folder under the
  `teammate` permissions profile (`CODEX_PROFILE`: everything readable,
  only the scratch folder writable, no network, so no push), the scratch
  folder trusted, approval never, the brief ahead of a new conversation's
  first words; Grok as `grok -p` per turn with the brief on `--rules`,
  `--deny Bash(git push:*)` and its own `GROK_HOME`; Antigravity as `agy
  acp` per turn with the repos on `--add-dir` and the brief ahead of a new
  conversation (no deny rule, so no push refusal). Each gets the
  teammate server (`chat_mcp::teammate_server`, role `teammate`:
  `show_in_chat`) in its own shape. A
  teammate that may not edit runs on every harness: Claude Code and Codex
  hold it to read-only themselves (`teammate_chat::holds_read_only`), Grok
  and Antigravity only by its brief, and the form says so. Sessions stay keyed per
  provider, so a switch starts a new conversation and switching back
  resumes the old; `readTeammateChat` adds the other harnesses'
  transcripts (`team::earlier_messages`) in time order. A per-turn
  teammate's turn goes through wake1 like a Claude one (`teammate_send`),
  `sendToTeammate` starts it as a turn of its own, and `stopTeammate` ends
  its process; Codex's goes through its driver. Not here yet: worktrees, served pages and
  account slots.
- `tatt1` (`server.rs`): `teammateTurn` takes `attachments`, copied by
  `thread_chat::attach_into` into `team/<id>/scratch/attachments` (the app's
  teammate `attachmentsDir`, inside the chat's working directory) once the
  teammate is found on the roster and before its chat starts, then named on
  the turn's `Attached file(s)` line as `chatTurn` names them.
- `tchat1`: `readThreadChat` is a thread's chat as messages, the transcript
  and the live session's lines through `team::project_messages` (the
  projector `readTeammateChat` uses, uncut), the newest `limit` of them.
  It projects in full: the agent's thoughts are messages and each tool step
  carries its output and whether it failed, which the phone's feed sends
  only when its relay allows.
  The desktop client (`client`) draws its chat from it and rereads
  on a `threadRecords` notice or a live line. For it, `project_desk_chat`
  taps the projector's turn events (`Projector::tapped`, off for the phone,
  whose messages stay as they were) and adds to each message what the
  chat draws: a step's tool and when its result came, an error's
  `fatal`, `cancelled` and `limit`, a Codex compaction as its own message,
  and the reply's `turns` (each ended turn's time, usage and output
  tokens), `turnCount` and a live turn's `turnOutputTokens`. Its
  `subAgents` (`src/sub_agents.rs`) are the agents a Claude Task, Codex `spawn_agent` or Grok
  `spawn_subagent` started: status with the app's pause and settle windows,
  the brief, answer, plan, edited files, and each one's own chat as
  messages, for those the shown messages reach and any still working. A
  read with no live session settles the running ones as stopped. A slash
  command Claude Code runs in a fork (`/code-review`) is one too, with no
  call behind it: its `task_started` stands in for the call
  (`chat/claude.rs`, id `forked-task-<task>`), and as the CLI hands its
  lines over only once it is over, a read takes its chat, activity and
  `tokens` from the agent's own transcript until then
  (`src/forked_agents.rs`: the file is read before the chat's lock is
  taken and a growing one only every few seconds, the reply takes the last
  reading from memory), its output tokens counted into `turnOutputTokens`
  while its turn is open and into the turn's `outputTokens` after. `wf1`
  (`src/workflow_runs.rs`): the reply's
  `workflowRuns` are the chat's Claude `Workflow` runs, folded from the
  launch result and the `task_*` lines' `workflow_progress`, then from the
  run's files (`journal.jsonl`, each `agent-<id>.jsonl`, the output file
  once it has ended). `stopWorkflow` sends `stop_task` for a running one on
  the interrupt's channel and holds it as stopped until the CLI says so;
  `workflowAgent` is one agent's task and transcript as chat messages, and
  the file's size, so a client rereads only when it grew. `wf2` is the
  same for a teammate's chat: `readTeammateChat`'s `workflowRuns`, and
  `teammateId` in place of `threadId` on `stopWorkflow` and
  `workflowAgent`. The
  `threads`
  reply's `working` names the threads whose chat is on a turn: one the
  engine records while a turn is open (a stream-json CLI stays up between
  turns), any other while its process runs.
- `ws1` (`src/workspaces.rs`): `createWorkspace`, `updateWorkspace` and
  `removeWorkspace` write `workspaces.json` as `WorkspaceStore` does (reread,
  then replace through a rename), name a new workspace's dir as
  `workspaceDirNameFor` does (`<root-leaf>-<sha256 of the folder set, 8 hex>`)
  and write its `workspace.json`. A folder change or a remove is refused
  with `workspaceBusy` while an app window has the workspace open; a remove
  leaves the dir and its threads on disk. `ws2`: a workspace may have no
  folders. `createWorkspace` then needs a `root` (its home, never a
  project), and `updateWorkspace` with `folders: []` keeps the root, or the
  old first folder when it had none. The folder-set check is `createWorkspace`'s
  only (two workspaces may come to list the same folders) and compares
  non-empty sets, and an empty workspace's dir hash is over `root:` and its
  normalized root, so it never names a one-folder workspace's dir; a dir
  another entry already holds gets a `-2` (`-3`…) suffix.
- `link1` (`workspace_folders::link`): `linkFolders` lists folders from
  anywhere on this computer on a workspace, each left where it is: nothing
  is moved or copied. A folder that is no repo but holds repos adds those;
  one with neither comes back in `notRepos` and is added only with
  `initialise`, which runs `git init` in it. `replaces` puts the one folder
  given in the place of a listed one, for a folder that moved. The home
  folder and CommandSlate's own data are refused, as is a second folder of
  the same name, and one refusal adds none. A workspace's `missing` names
  its folders not on disk now (moved, or on a drive not connected), which
  `updateWorkspace` keeps. The client offers this on an engine without it
  too, and says there that the engine is still to be updated.
- `onb1`: `permissions` and `settlePermissions` read and add to the first
  run's `permissions.json`. The engine never asks the OS; the client with a
  window does and reports the outcome.
- `prov1` (`src/providers/`): the harnesses as data, one file each
  (`claude.rs`, `codex.rs`, `grok.rs`, `antigravity.rs`, `muse.rs`, `slate.rs`): id,
  name, CLI, how its chat takes a turn, its models, reasoning levels, defaults
  and extra, as `ModelCatalog` and `ModelChoice` hold them. Slate is our own
  agent (the `slate` CLI, on any OpenAI-compatible model). Muse Code is
  Meta's `muse acp`, a process a turn run as an added ACP agent's is
  (`thread_chat::muse_turn`): threads only, the model set on the session and
  the reasoning level on the process. Slate speaks Claude
  Code's stream-json, and `Provider::models()` asks `slate models` for its list. **Adding a provider is a new file with a
  `Provider` const and its line in `providers::ALL`**; `CHAT_PROVIDERS`, the
  stdin-turn check and the replies all read that list. `providers` describes
  them (with whether the CLI is installed); `threadTuning` and
  `setThreadTuning` read and write a thread's pick in the workspace's
  `pane-tuning.json` as `PaneTuningStore` does, refused as `threadsBusy`
  while an app window has the workspace open. A pick takes effect when the
  chat is next started, by the app or by `run1`.
- `msrch1` (`src/message_search.rs`): `searchMessages` finds the operator's
  words and the agents' replies across every space's threads. The text is
  copied off the transcripts into `<data root>/message-search.sqlite`, which
  holds nothing of its own and can be deleted: each search first brings it up
  to date by size and time, and drops what a removed thread said. A pass past
  400 ms goes on alone, and `left` tells the client to ask again.
- `convi1` (`src/conversation_import.rs`): `importableConversations` lists
  the sessions in Claude Code's and Codex's own homes, leaving out those a
  program ran (`entrypoint` `sdk*`, Codex `exec` and this app's originator),
  and `importConversation` makes a thread of one. The session file is only
  read: its lines are turned into a transcript the harness's own parser
  reads, ending in a `handoff` mark with `imported`, so the first turn goes
  out in a fresh session with `prompts/import/replay.md`. A session is named
  by its file's stem and looked up among the files found, never as a path.
- `acpa1` (`src/providers/added.rs`): agents the operator adds by their
  command, any that speaks the Agent Client Protocol and can load or resume
  a session. Kept in `<data root>/acp-agents.json` (0600; `acpAgents` names
  their variables and never answers the values), as ids `acp-<slug>`.
  `acpAgentAction` starts an agent once (`antigravity_chat::look`) and keeps
  it only once it answers, with the models and reasoning levels it offered.
  `providers::get` finds them after `ALL`; a turn runs as Antigravity's does,
  a process each, with `Plan.added` for what differs: options by the names
  the agent gave them, MCP servers over stdio where it takes no HTTP, and
  its permission requests as approval cards while the workspace asks. An
  agent that opens in a mode that never asks (Goose's `auto`) is then moved
  to its asking one before the prompt, and a refusal ends the turn
  (`asking_mode`, by the names agents use, since ACP fixes none). They
  run threads only: teammates and quick calls stay on the built-in ones. A
  thread on a removed agent still answers `threadTuning`, so it can be moved.
  What was tried with real agents: `docs/acp-agents.md`.
- `lmod1` (`src/local_models.rs`): the models Ollama runs on this computer,
  which Slate uses. `localModels` answers whether Ollama runs, what is
  installed (and whether it can call tools), what suits the memory, and the
  downloads; `localModelAction` pulls, cancels, deletes or starts Ollama. A
  download goes on in the engine with the page closed.
- `name1` (`src/thread_namer.rs`): `nameThread` is the app's thread namer:
  one quick call (`src/quick_model.rs`,
  `_quickModelRun`: the asked `provider` when it is installed and has a
  quick model, else Claude Code, else Codex) with the `thread-namer/name`
  prompt, no tools, no MCP, nothing kept, thirty seconds at most, and its
  two-line reply parsed as the app parses it. It writes nothing; the client
  titles the thread. With a `workspaceDir` it runs in that workspace's
  `agent-chat` folder and uses its own namer template from Settings when
  there is one.
- `route1` (`src/project_router.rs`): `routeRequest` is the idea box's
  router: each project's cheap
  look, the `project-router/` prompts, one `claude -p` on Sonnet with
  Read, Grep and Glob only, no MCP, nothing kept, three minutes at most,
  and `decideProjectRoute` on the answer: a start with the projects that
  join it, or the options to pick from and a free new-folder name. It
  writes nothing; `stopRoute` ends a call by the client's `routeId`.
- `prtext1` (`src/pr_text.rs`): `writePullRequestText` is the Create PR
  dialog's written title and body: the branch's
  commits, diff stat and diff, the repo's template, and the brief and last
  report of the thread whose worktree it is, in the workspace's
  `pr_text_prompt` or the built-in `pr-text/` prompts, on one quick call on
  the operator's `pullRequestModel` when its CLI is installed, else on
  that thread's agent. Local paths are scrubbed from the thread part and
  the answer. It writes nothing.
- `gtw1`: `pullRequestModel` (`settings::writer_model`,
  `{provider, model, effort?}`). Commit messages are always written by the
  thread's own model. `gitHostClis`
  (`src/git_host_clis.rs`) probes git (installed, and its global user.name
  and user.email; on macOS `/usr/bin/git` only runs once `xcode-select -p`
  finds the command line tools, since the stub would open Apple's
  installer) and gh, glab and gt (Gitea's CLI since tea was archived):
  installed, signed in, version and account, reading only. A
  host is listed only when its CLI covers PRs, their diffs and comments,
  reviews, CI runs, logs and reruns, so Azure DevOps and Bitbucket are not.
- `set1` (`src/settings.rs`): `settings` and `setSettings` read and write
  the app's `settings.json` under the data root, for the keys in `KEYS`
  only, each stored as `AppSettings` stores it. The file also holds MCP
  servers, so a key is added to the list on purpose. A write rereads the file, changes the named keys (null clears
  one) and leaves every other key as read; a wrong kind or an unlisted key
  refuses the whole change, and a damaged file is never written over.
  `eventLogEnabled` reads the legacy `telemetryEnabled` too, and a write
  drops it. While it is on, `src/event_log.rs` keeps the local structural
  log (`events/sessions/<id>.jsonl` and `CURRENT` in
  each workspace a client opened with `threads`): a workspace setting
  changed, a question answered, dismissed or left to expire (the news
  watcher notes the question it saw waiting), a request opened by `ship`.
  It has no worker or artifact events, since the engine runs neither.
- `look1` (`src/looks.rs`): `looks` reads the themes and backdrop specs the
  installed plugins that are on bring (`src/look_plugins.rs`: each saved theme or
  backdrop is a plugin of its own under `<data>/plugins/`, its folder laid out
  as a data root; raw, each with the `plugin` it came with, and the client parses
  them and carries the built-ins), the backdrop playing
  (`backdrops/active.json`) and, with `takeApply`, a pending apply request
  (`themes/apply.json`, taken once). `setBackdrop` plays a scene or turns it
  off. Looks saved under the data root's `themes/` and `backdrops/` before
  they were plugins move into plugins of their own when first read.
- `run1` (`src/thread_chat.rs`, served in `server.rs`): the engine runs a
  thread's chat itself, for a client that is the operator's own window.
  `chatTurn` starts the chat when it is not running, as
  `buildClaudeHeadlessLaunch` does (stream-json in the thread's directory,
  `--add-dir` for the thread's folders that exist, the thread's model pick,
  `acceptEdits`, `--resume` from `director-chat-sessions.json`, no Claude
  attribution unless `hideClaudeAttribution` is off; through the
  `slate-agent` CLI, which becomes `claude`, when `slateAgent` is on), as a pipe
  session under the chat's own key, so the app, the link and
  `readThreadChat` find it where they look. It records the turn as a `user`
  turn and writes it to stdin. A turn's `attachments` are copied into the
  workspace's `dropped/` (copies older than a week cleared first, as the
  composer does) and named on the app's `Attached file(s): ` line; the
  launch adds `dropped/` to `--add-dir`, since nobody is asked for a read
  outside the chat's folders. A BMP is copied as it is, not re-encoded.
  A tool the operator's own Claude Code settings do not allow is asked
  about over the chat's own pipe (`--permission-prompt-tool stdio`,
  `src/tool_approvals.rs`): the `can_use_tool` request waits on the
  session, `readThreadChat` lists it in `approvals`, and `answerApproval`
  writes the control response. An allow for good goes into the workspace's
  `tool-approvals.json` under `ToolApprovals`' rules (plain tool names,
  allows only), into the next launch's `--settings`, and is answered by
  the engine for the rest of the session. The request lines are not
  recorded: the transcript stays as the app writes it.
  A `Recorder` thread writes the chat's stdout
  into the transcript as `ChatTranscriptLog` does (raw records with the
  session and seq, a `turn_end` after each `result`, the conversation id
  kept for the next resume); partial messages (`stream_event`) are not
  recorded, since the whole message follows. `stopThread` writes the CLI's
  interrupt. `readThreadChat` reads a chat as working only while its process
  runs. Codex and Grok are `run2`; CommandSlateMCP and the briefing are `ask1`;
  the operator's own MCP servers are `mcp1`.
- `res1` (`src/resources.rs`): `resources` is one read of the process
  table (the `sysinfo` crate, so all three platforms) grouped as
  `ResourceMonitor.build` groups it: each running session's tree as an
  owned group (a PTY is a `terminal`, a pipe an `agent`), the asking
  client's process (`clientPid`) and its helpers by executable, then the
  engine with whatever no session claimed. CPU is a share of the whole
  machine since the read before, kept in the engine's one `Sampler`, so
  the first answer is `measuring`.
- `work1`: `threadWork` is the link's thread reads on the engine's wire,
  for a client on this machine: `link_thread_work.rs`'s `list`, `read` and
  `search` and `link_thread_turns.rs`'s `turns` and `turn_diff`, answered
  with the link's own result frame under `result`. `grep` is the desktop's
  own: `content_search.rs` finds the lines holding a literal (smart case,
  three characters at least, capped per file and overall) in the files
  `search` would name. The phone's caps and
  path rules apply unchanged, so a large file arrives cut and marked
  `truncated`.
- `tmrg1` (`src/thread_merge.rs`): `mergeIntoThread` brings each repo's base
  into the thread's branch in its worktree, as the app's "Merge main into
  this thread" does: skipped when the checkout is dirty or mid-operation,
  fast-forwarded when the branch has no commits of its own, and left
  untouched when `merge-tree` predicts a conflict. A conflict goes to the
  thread's idle agent as a `[board]` turn, or back as `handOff` for the
  operator to paste; an open turn answers `busy` before any git runs.
  `tmrg2` is "Merge threads into this": `mergeCandidates` lists the local
  branches (bases first, then newest, never the thread's own) and
  `mergeIntoThread`'s `source` merges the picked one under the same rules,
  leaving out a repo that has no such branch. The client names the branches
  other threads work on by their thread and sends one `mergeIntoThread` per
  ticked branch, stopping at the first that does not merge cleanly.
- `slash1`: what a composer's own slash commands need. `chatInfo` reads
  Claude Code's newest `system/init` (`chat/slash.rs`'s `last_init`) for the
  session, folder, model, subagents and MCP servers, and lists the CLAUDE.md
  files a session in that folder reads. `clearThreadChat` ends the chat,
  empties its transcript (emptied, not removed: the newest transcript is the
  thread's chat) and forgets the conversation to resume. `chatTurn`'s
  `command` (`review`, `init`) records the turn as typed and sends the agent
  the Codex prompt it stands for.
- `slash2` (`src/codex_ask.rs`): the rest of the slash commands. `codexInfo`
  (`mcp`, `skills`, `status`), `renameCodexThread` and a Codex `signOutChat`
  ask the app-server outside a turn: the running chat's own through
  `Driver::ask`, whose answer comes back by request id, or `one_shot`'s
  short-lived server when the chat is down. `chatTurn`'s `compact` sends
  `thread/compact/start` in a turn's place and records nothing as the
  operator's; `now` (`queue1`, the queue box's Send now) joins the reply in
  flight rather than opening a turn, by the provider's `Steer`
  (`providers::Steer`, the wire Provider's `steer`, `steer1`): Claude Code
  on stdin, Codex as `turn/steer` (`Driver::steer`; a refused steer waits
  for the next turn), Antigravity as a second `session/prompt` on the live
  `agy acp` session (`Engine::join_live_turn`, `antigravity_chat::Driver::join`:
  the superseded prompt's `end_turn` is dropped and the turn ends with the
  last prompt's answer; queued when it can not be written), Grok queued.
  Stopping an Antigravity turn writes `session/cancel` and records `agy`'s
  own `cancelled`, ending the process (and writing the stand-in stop line)
  only when none comes within `ACP_CANCEL_WAIT`; `payload` is what the agent gets while the transcript keeps
  `text` (a custom prompt the client expanded). `codexPrompts` reads the
  Codex home's `prompts/*.md`, `saveChatExport` writes under the workspace's
  `exports/`, `chatInfo` gains `todos` (`last_todos`), and a Claude
  `signOutChat` runs `claude auth logout`.
- `btw1` (`src/side_question.rs`, served in `server.rs`): `/btw`.
  `askOnTheSide` runs one `claude -p` that resumes the thread's session with
  `--fork-session --no-session-persistence`, on the chat's own launch flags
  less its streams, session and permission prompt, with the
  `side-question/` prompts and the exchanges a follow-up carries. Nothing
  is recorded and a running turn is left alone. Its text goes to the asking
  connection as `sideQuestionChanged`, at most every 80 ms, ending
  `answered`, `failed` or `stopped`; `stopSideQuestion` ends its process
  tree. Claude Code only, and only once the thread has a session. Not here
  yet: the fork's sub-agent rows and its changed-files note.
- `side1` (`src/side_chats.rs`, `src/thread_fork.rs`, `src/brought.rs`,
  served in `server/side_and_fork.rs`): side chats and forks.
  A side chat is `btw1`'s side question kept: `askSideChat` files the
  question on a row of the store's `side_chats` table (a new table only, as
  `worktree_rows` is) and runs the same fork, with the chat's answered
  exchanges as the earlier ones; its end is filed before it is forgotten, and
  an exchange left `running` by a restart reads as `stopped`. `sideChats`,
  `removeSideChat`, and `sideChatsChanged` to a watcher. A thread's side
  chats go with it on `deleteThread`.
  `bringSideChat` and `mergeBackFork` append a `brought` transcript record
  (`text`, and `from` naming the side chat or fork). It projects as a relay
  message with `brought` and opens no turn. `take_turn` puts the
  `brought/` brief for those since the last turn ahead of the next one
  (any turn but a compaction); a rewind's replay carries them itself.
  `forkThread` writes a Chat only thread whose transcript is the other's up
  to the `turn_end` after the operator's message (hidden records and rewinds
  left out, raw lines without their `sid`/`seq`), then a `fork` record, and
  whose record has `forkedFrom` (never `parentId`: a fork is no sub-thread).
  Its first turn carries the `fork/replay` brief to a fresh session. Each
  worktree of the other thread is cut one for the fork from that thread's
  branch as committed (`worktrees::cut_for_fork`), on a provisional branch;
  repos worked in place stay shared. Refused while that turn runs, and for a
  sub-thread. Merge back moves words only: the branch is the operator's to
  merge. Insights counts a fork's turns from its `fork` record on. A build
  that does not know the two record kinds skips them. Not here yet: a turn
  held across an engine update skips these briefs, as it skips a rewind's.
- `side2` (`side_question::composed_prompt`): a side chat asked from a
  composer like the thread's. `askSideChat`'s `attachments` are copied and
  named on the question as a turn's are (`thread_chat::attach`,
  `turn_text`), so the exchange keeps the line. The fork reads a slash only
  at the head of its own prompt, which the question never is: a `$skill`,
  and a `command` that is one, are pointed at their SKILL.md
  (`skills::point`), and any other `command` gets
  `side-question/command`, which tells the fork to run it.
- `git1` (`src/git.rs`): `gitRead` answers through `rust/git-probe`'s read
  layer (a path dependency, so the app and the engine share one
  implementation), byte for byte as the CLI. A shape it leaves to git runs
  the CLI only for commands that cannot write (`CLI_READS`); `branch`,
  `worktree`, `remote` and `symbolic-ref` are in-process or refused as
  `notAGitRead`, as are `-c` and `--output`. `threadGit` sums up each repo on
  a thread in the checkout it works in (its worktree, else the main one),
  in-process (a stored `nativeGitProbes` is ignored), and against the base `diffRefForWith` picks for the workspace's
  `diff_base` (local for a thread that merges to main).
- `wt1` (`src/worktrees.rs`): `addRepoToThread` is the app's "add repo to
  thread" once the folder is linked (`provisionThreadWorktree` through
  `provisionThreadWorktreesBatch`): the thread's branch (`threadBranchFor`;
  continued when it already exists here or on origin, else cut from a fresh
  trunk) in `<root>/<repo token>-<id slice>` under `settings.json`'s
  `worktreesRoot` or `~/.cs/wt`, the marker excluded in the common gitdir,
  and the worktree filed on the record. Refused as `threadsBusy` before any
  git runs, and a refusal (`worktreeRefused`) leaves the record untouched.
  `src/worktree_setup.rs` then sets the checkout up as
  `provisionThreadWorktree` does, in its order: `.worktreeinclude`, the
  ignored-file copy globs, the dependency install, the port variables in an
  ignored `.env`, then the setup commands. The install clones the main
  checkout's `node_modules` or `.dart_tool` copy-on-write (`src/cow_clone.rs`:
  `clonefile` on APFS, `FICLONE` reflinks on Linux, none on Windows) while
  the lockfile is byte for byte the main checkout's and that folder was
  installed from it (marker newer, else npm's hidden lockfile or pnpm's
  `.pnpm/lock.yaml` agreeing); the clone drops `.cache`/`.vite` and
  `.dart_tool`'s build caches and points `.bin` shims at the worktree.
  Otherwise it runs the install preferring the local cache (`npm ci
  --prefer-offline`, `pnpm install --frozen-lockfile --prefer-offline`,
  classic yarn's `--prefer-offline`, Berry's `--immutable`). Copies, clones
  and `.env` run at once (`worktree_setup::prepare`); the installs no clone
  met and the setup commands are one job per worktree on the engine-wide
  setup queue (`src/setup_queue.rs`, `worktree_setup::finish`): first come
  first served, at most `setupConcurrency` from settings.json at once (absent
  or 0: half the cores, at least 2; Settings does not offer it, so only a
  hand-edited file or a test sets it), their processes at nice 10 (below
  normal on Windows). Meanwhile the worktree is filed with `setupState`
  `queued` then `running` and its `setupPending`, announced as
  `threadsChanged`, and replaced by the finished worktree after; the
  thread's chat still waits for its repos (`SETUP_WAIT`), and one launched
  past that wait is briefed with what is pending
  (`thread-setup/dependencies_pending_line`). Catch-up reinstalls and a
  setup card's install go through the same queue. The ports are allocated before
  the worktree is cut, clear of every record's, and the failures become the
  worktree's `setupNote`. While a thread's repos go on (`createThread`'s
  `repos`, `addRepoToThread`) `src/thread_setup.rs` holds it: no chat of
  the thread launches until they are on its record, so its briefing names
  them; a chat already up is relaunched with the repo, as for an agent's
  `add_repo_to_thread`. `createThread`'s cuts are quick
  (`add_repo_to_thread_as`): no fetch, from the trunk as it is here;
  `catch_up` then fetches and fast-forwards a checkout still untouched.
  Every thread's first cut, by any path, is on the working branch
  `thread/<id>` filed `provisionalBranch` unless a branch is given, and
  later repos continue it. While it is, the briefing has the agent name
  the branch (`name_branch`, `name_thread_branch`: `agent_branch_name`
  makes it `<kind>/<slug>`, the slug at most 40 characters, and every
  worktree is renamed together while none is on origin). Until then the
  chat's Claude launch carries `--branch-hook` on Bash, which refuses a
  `git commit` with the line to name it first.
  `removeRepoFromThread` is the thread repos
  dialog's drop (`withFolders` with `allowDroppingWorktreeFolders`); with
  `deleteWorktree` it first deletes the checkout as `deleteWorktreeFast`
  does (renamed aside, pruned, the bytes deleted on a background thread,
  leftovers in the app's pending-sweep file; the branch kept), refused while
  it has changes, when git does not list it as a linked worktree of that
  repo, or while a live session's `cwd` is inside it. A new checkout of a
  folder whose answer allows trust inherits the Claude CLI's yes for it
  (`folder_trust::inherit_claude_trust`: every other key of the config
  kept, written by rename). A repo with no commits has nothing to cut
  from, so `add_repo_to_thread_as` puts it on the thread in place
  (`add_repo_in_place`). Not yet built: linking a new folder, and seeding
  an empty repo from its `origin` trunk.
- `thw1`: `watchThreads` subscribes a connection to `threadsChanged
  {workspaceDir, threadId}`, sent after every thread write the engine
  makes. The app subscribes and rereads the list on each event; every thread
  change it makes goes through the engine.
- The phone link and its relay are gone; the `link_*` modules below hold only
  what the local clients, slatectl and the chat cache use. The phone's frames,
  door checks, feed, session snapshot and thread create went with it, so the
  notes below describe more than is left.
- `src/link_snapshot.rs` is the workspace board: the `session.start`
  frame from disk, as `LinkWorkspaceSource.read` and `linkSessionStart` build
  it (the active-board marker, the workspace manifest, `threads.json`, each
  thread's `state.json`, `thread-list.json`, `session.json`, the lease, the
  settings' open workspaces and the saved labels; sidebar grouping and order;
  every string fitted and its absolute paths cut to a leaf). `poll_frames`
  is `LinkService`'s poll after a read: `workspace.switched` on a switch,
  otherwise a `snapshot.delta` (`WorkspaceStatusDelta.between`, entries
  compared by value), or `session.start` when a thread moved or
  the delta is over its cap. `door_text` is `LinkFrameDoor`: the shape
  checks of `validateOutboundLinkFrame` for every frame the engine sends
  (those three, `link.hello`, `desktop.state` and the refusals below), then
  the byte caps. `cs-engine link-snapshot` prints the `session.start` as
  `commandslate_link snapshot` does, git probe included.
- `src/tls.rs`: aws-lc-rs, X25519MLKEM768 first; every ureq agent takes
  `tls::ureq_tls()`.
- `src/chat/` is the chat parsers: `event.rs` is `ChatEvent` (`to_json` is
  the recorder's shape), and `claude.rs` is `parseClaudeStreamJsonLine` with
  `ClaudeTaskTracker` (agents, shells, workflows, context size), over
  `usage_limit.rs`, `slash.rs` and `workflow.rs`. `slash::last_reported`
  is the commands a Claude chat's newest init named (or an Antigravity
  chat's newest `available_commands_update`), which `readThreadChat`
  carries as `slashCommands` for a composer's `/` list. `codex.rs` is
  `parseCodexExecJsonLine` with `CodexCollabTracker` and
  `CodexAppServerParser`, and `grok.rs` is `parseAcpTranscriptLine` through
  `AcpSubAgentRouter`, else `parseGrokStreamingJsonLine`, both over
  `todo.rs`. `antigravity.rs` is the same ACP decoder after `neutral_tool`
  has turned `agy`'s own tool names and capitalised arguments
  (`run_command`'s `CommandLine`, `update_steps`, `mcp_<server>_<tool>`)
  into the ones a step is read from. `LineParser` in each is what
  `directorChatLineParser` returns for that provider (`chat::line_parser`).
- `src/link_chat.rs`: `Projector` folds
  transcript turns and CLI lines into the phone's chat messages, and returns
  its tool hooks (`onToolCall`, `onToolResult`, `onToolOutput`) as
  `Projected` entries in order. Around it are
  the scrubber (`scrub_chat_text`, which rebases a path inside one of the
  thread's checkouts onto its repo name), the fitters, the tool step verbs,
  details and diffs, and the chat frames. The door checks those frames and
  gives `chat.history` its larger cap.
- `src/link_chat_feed.rs` is the standalone link's chat: `resolve_link_chat`,
  the link's own `link/cursor.json`, and a task per subscribed thread that
  sends the history, then follows the engine's pipe session and the
  transcript tail, polls builds and coalesces results. Sends and pictures
  are deduped by `clientMsgId` and go into a live Claude Code director only
  while no app window holds the lease. It reaches the engine through
  `src/async_client.rs`, an async client of the engine's own wire (list,
  attach a pipe, its lines and `exited`, detach, input) on the control
  socket.
- `src/link_thread_work.rs` is the link's thread reads: per-repo counts, the diff since
  the base, and a checkout's tree, a file, a name search and locating a
  chat's file reference, with their frames and the door's checks. Paths
  resolve inside the checkout (a link out of it is refused) and nothing
  absolute leaves.
- `src/link_thread_writes.rs` is the link's two writes (`link.thread.merge`,
  `link.thread.push`): the thread's branch merged into its base in the main
  checkout (`mergeThreadBranchToBase`, syncing first), and the branch pushed
  (`planPush`/`performPush`). It runs git itself, since `git.rs` only reads.
  Both refuse rather than force: no force, lease, refspec or `--no-verify`
  anywhere in its argument lists, and a conflict is aborted. Test it only
  against scratch repos and a scratch bare remote.
- `src/link_thread_turns.rs` (`link.thread.turns`): a Chat only thread's
  completed turns from its checkpoint log with their prompts from the
  transcript, and one turn's diff in one repo.
- `src/build_run.rs` is build detection (`describe_build_run`,
  `background_output_path`, `read_build_progress`), with the environment
  passed in rather than read. `src/link_chat_build.rs` is
  the tracker the projector's tool hooks feed, the
  output tail, the entries and the `chat.build` check. `src/transcript.rs`
  reads `ChatTranscriptRecord`s, the cursor and what a rewind hid.
- `par1` with one lane: the welcome names the connection and one data
  port, and a data socket's first frame is a `hello` with the token and
  `link`. Once linked, session traffic goes on it: output, lines, `exited`,
  `gap`, and the replies the daemon's lanes give (`spawned`, `attached`,
  spawn failures, catch-up `ok`s). Input comes in on it too. Backpressure
  (1 MB slow window, 4 MB shed to the ring and a `gap`) reads that socket,
  so `DaemonClient.holdOutput` works. Unlinked, the same traffic goes on
  the control socket with no limit, as the daemon relays it.
- `src/mcp_host.rs` is `bmcp1`:
  it starts the workspace MCP host detached unless `host-<version>.json`
  answers `/health`, and every 3 s restarts one that stopped answering
  while a record in `workspace-mcp/sessions/` names its version. The host
  outlives the engine.
- Loopback TCP plus a 32-byte token from the 0600 `daemon.endpoint` under
  the data root, exactly as the daemon does; `daemon.json` has the pid and
  port, never the token.
- One lock holds every session and connection and is never held across an
  await. Each child reports through its own threads into one channel, so
  output, EOF and exit arrive in order.
- Tests: `tests/add_repo_to_thread.rs` cuts and sets up worktrees in
  scratch repos, `tests/upgrade.rs` execs a real engine, and the `*_bench.rs`
  files time the hot reads.
- Windows: PTYs go through portable-pty's ConPTY as `cmd.exe /d /c
  <commandLine>`, and pipes are killed with `taskkill /T`. Not yet run on
  Windows, and there is no kill-on-close job object yet.
