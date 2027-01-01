# rust/engine/src/server

The session server's request handlers, split out of `../server.rs` (the
module root: the control socket and lane, the one state lock, sessions,
connections and the request dispatch). Each file here adds the handlers for
one capability; the capability names in brackets are what the engine
advertises in `hello` and what `protocol/engine-wire.schema.json` tags its
requests with.

The rule from `server.rs` holds here too: the state lock is never held
across an `await`.

## Thread chats

- `thread_chat_read.rs`: `readThreadChat` and the pushed chat updates
  (tchat1, tchat2), from the kept projection.
- `chat_cards.rs` (ctx1), `chat_notices.rs` (ulim1, note1), `chat_work.rs`
  (plan1, bgw1, build1), `chat_images.rs` (img1): what a chat read adds for
  each kind of card.
- `turn_queue.rs`: queued turns (queue2).
- `automations.rs`: the tick that starts teammates' automations, window or not, and settles their runs.
- `pr_review.rs`: reading, drafting and submitting the operator's review of a pull request (prr1).
- `webhooks.rs`: the webhook listener and what a delivery queues (thook1).
- `pr_watch.rs`: when a watched thread's pull requests are looked at, and waking it (prw1).
- `news.rs`: agent news for client notifications (news1).

## Agents and tools

- `browser_serve.rs`: `browser_*` calls relayed to client windows. Apps
  that answer every one (`watchThreads answersBrowser`, brw2) are waited
  on in `BrowserWaits`: a real answer wins, unavailable only when all said
  so or left, a late answer is dropped.
- `cli_serve.rs`: the engine's end of `slatectl` (cli1).
- `cli_threads.rs`: the thread verbs for `slatectl thread` and outside
  agents' `cs_*` tools, and `thread_status`, the one status a thread has
  for them. A chat waiting on background work between turns (watch1: what
  its agent named in `wait_for_background`, a sub-agent, a workflow's run;
  never what it only left running) reads
  as working, noted "Watching <label>", never finished or idle; a question
  or needsYou still wins.
- `cli_team.rs`: the outside agents loop's other verbs: `team.list`,
  `team.show` and `team.ask` (a turn in the asking agent's own chat with
  the teammate, its proposals, tickets and questions returned, approvals
  left with the operator; `slatectl` asks in the operator's chat),
  `project.show` and `thread.watch`.
- `teammate_cli.rs`: a teammate chat's own channel, any role, answering
  `watch_threads`, `message_thread` and `start_thread` (`builder.threads`,
  `builder.message`, `builder.start`) about the threads it started and
  their sub-threads. It starts one only when its threads start straight
  away. A thread a plugin, or the developer from a proposal card, starts as
  a teammate's own (createThread's `teammateId`, with `proposalId` from the
  card, tmown1, in `server.rs` `write_thread`) is stamped and kept
  the same way (`team_store::owned_thread_stamp`, `record_thread`), so these
  verbs reach it too. A plugin's `handOff` brief text never replaces the
  threads section of a teammate whose threads start straight away unless the
  entry opts it in (`threadStart: ["auto"]`, `teammate_chat::brief`).
  `message_teammate` (`builder.ask`) goes to `teammate_asks.rs`.
- `teammate_asks.rs`: one teammate asking another for a turn, by the rules
  in `src/team_asks.rs` (another role only, two asks deep at most, one
  waiting a pair). A busy teammate keeps the ask in `home.json`'s `asks`
  until the automations tick hands it over; settling the ask's run queues
  the answer for the asker the same way.
- `outside_loop_tests.rs`: the loop end to end against a stand-in Scoper.
- `phone_threads.rs`: threads made outside a window.
- `outside_endpoint.rs`: the outside MCP endpoint while a client hosts it
  (out2).
- `lands.rs`: landing threads' branches into a base branch.
- `teammate_bar.rs`: a teammate's changed agent, model or reasoning acted
  on, the turn that waits for it, the hand-over and `clearTeammateChat`
  (tbar1).

## Workspace features

- `runs.rs`: Run Tools (runt1).
- `worktree_clean.rs`: `clearBuildOutput` (wtm4), and with `stop` (wtm7)
  everything running in the worktree stopped (sessions through
  `stop_sessions`, the teardown a thread's end uses; the holding threads'
  chats put to sleep) and checked stopped before anything is cleared. The
  cleanup rules never stop anything.
- `plugins.rs`: user plugins (plugin1).
- `files.rs`: files between paired computers (files1), `putFile` into
  `dropped/` or a thread's checkout and `getFile` out of one, by the rules
  of `crate::file_transfer`, with `expect` (fedit1) only over the file that
  was read, which is how the Explorer edits a paired computer's; and `thread_work_of`, the checkouts a
  `threadWork`-shaped request names.
- `tunnels.rs`: tunnels (tun1), a connection's own link to a loopback port
  here as output and input frames under a `tun-` id, so a paired computer's
  Browser opens a dev server a thread runs here. `handle_frame` routes
  their input before sessions; they close with the connection.
- `settings_tools.rs`: harness sign-ins, the agent CLI updater, the
  account switcher, outside agents and the agents added by their command.
- `upgrade.rs`: replacing the engine with a newer build in place (upg1).

## Tests

`tests.rs` (rails against a broken peer) and `wake_tests.rs` (sends to a
sleeping or busy chat).
