Start a thread in a workspace, as the operator's New thread does: worktrees are cut, the thread is named, and its agent starts on the first message. Returns the thread id at once; set `wait` to also wait for the first reply.

To start a teammate's proposal, pass its fields as cs_team_ask returned them: `title`, `repo`, `branch` and `brief` (the first message, unless you give `message`), with `fromTeammate` set to the teammate's id so the thread is kept as its. Otherwise give `message`.

`workspace` is an id or name from cs_capabilities; left out, it is the one `cwd` is in, or the only one open. `repo` lists the repos it works in, or `["all"]`; left out, it is the repo `cwd` is in, or the workspace's only one. When that does not settle it, the call is refused with the choices: ask the operator which they want. cs_capabilities lists the providers, models and options.

The operator sets what you may start under Settings > Connections > Outside agents: an agent that may only propose is refused (hand the proposal to the operator instead), and every agent has a budget of threads running at once and started a day. An orchestrator's sub-threads count in the budgets of the agent that started it, whoever starts them. A refusal gives the numbers.

To run several threads as one piece of work, set `coordinator`: that thread's agent splits the work into sub-threads, follows them and gathers their branches into its own, so the operator merges one thread. Or start sub-threads yourself with `parent` set to an orchestrator's id; each gets worktrees of its own on branches cut from the orchestrator's, and reports to the orchestrator's chat when done. Sub-threads do not nest. Follow the group with cs_group_read.

When the operator wants one task tried on several models to keep the best, set `models` to two to four of them as `provider:model` (e.g. `["claude:opus", "codex:gpt-5.5"]`) instead of `provider` and `model`. Each gets a thread on its own branch from the same message; the operator sees them as one task, compares them and keeps one. Each counts in your budgets.
