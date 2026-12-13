# Hooks

A hook is a point where the engine asks the installed plugins before it goes on. A plugin
answers a hook when two things are true:

- the plugin is on
- its `plugin.json` lists the hook in `contributes.hooks`

The plugin answers with `cs.hooks.on(name, fn)`. `fn(payload)` returns an object, or a
promise of one.

- The engine asks every subscribed plugin at once.
- It waits 2.5 seconds for all of them together, and leaves out a plugin that's late.
- A throw, or an answer that isn't an object, counts as no answer.

Keep a handler quick. Read what it needs from storage you kept warm, not from the
network.

There are two sorts:

- **Asked** hooks wait for the answer: `thread.creating`, `turn.sending`, and the gates
  `push.before` and `merge.before`.
- **Told** hooks only say what happened, and the answer isn't read: `thread.created`,
  `thread.finished`, `thread.archived`, `thread.needsYou`, `turn.ended`, `pr.opened`,
  `pr.merged`, `check.failed`, `check.passed` and `run.failed`.

The engine's side is `rust/engine/src/plugin_hooks.rs` (asking) and
`rust/engine/src/mod_events.rs` (telling). Requests go through `<data>/plugin-inbox`, the
same way agent tool calls do. `cs.d.ts` types every payload and answer.

## `thread.creating`

This hook is asked before a thread is made with no repos chosen. A plugin that knows where
the work belongs can pick the repos.

| | |
| --- | --- |
| Payload | `{ title, brief, provider }`: the thread's title, its first message, and the agent harness |
| Answer | `{ repos: [path] }`, with paths as `cs.repos.list()` gives them, or `{}` to pass |
| Taken | The first answer, by plugin id, that names any repos |

```js
cs.hooks.on("thread.creating", async ({ title, brief }) => {
  const key = /\b[A-Z][A-Z0-9]+-\d+\b/.exec(`${title}\n${brief}`)?.[0];
  if (!key) return {};
  const repos = (await cs.storage.get("teamRepos", { workspace: true })) ?? {};
  const repo = repos[key.split("-")[0]];
  return repo ? { repos: [repo] } : {};
});
```

The Issues plugin answers this hook when the title or brief names one of its issues
(`scripts/repos.js`). It picks repos in this order:

1. the repos the issue's team worked in before
2. a GitHub issue's own repository
3. a repo named by the team or a label
4. the only repo there is

## `turn.sending`

This hook is asked before an operator's turn goes to a thread's agent. A plugin can put
context ahead of the message: the Issues plugin, say, could add the ticket the thread is
linked to.

| | |
| --- | --- |
| Payload | `{ threadId, title, teammateId?, text }`: the thread, and what the operator typed |
| Answer | `{ prepend: string }`, or `{}` to pass |
| Taken | Every plugin's, in plugin id order |

Each `prepend` is cut to 4000 characters and wrapped as
`<mod-context from="<plugin id>">…</mod-context>`, so the agent knows whose words they are.
It goes on the agent's copy only: the chat shows what the operator typed. The hook isn't
asked for a relayed message or a command such as `/compact`. The turn waits for the answers,
so with no plugin listening there's no wait at all.

```js
cs.hooks.on("turn.sending", async ({ threadId }) => {
  const ticket = await cs.storage.get(`ticket:${threadId}`, { workspace: true });
  return ticket ? { prepend: `Linked ticket ${ticket.key}: ${ticket.title}\n${ticket.summary}` } : {};
});
```

## Gates: `push.before`, `merge.before`

These are asked before a thread's branches are pushed (`push_branches`, `slatectl thread
push`) and before its requests are merged (`merge_pull_requests`, `slatectl thread request
merge`). They're asked whether a confirm card follows or Full access skips it, after the
engine's own checks and before the card.

| Hook | Payload | Answer |
| --- | --- | --- |
| `push.before` | `{ threadId, title, teammateId?, branches: [{ repo, branch, commits }] }` | `{ block: reason }` to stop it, or `{}` |
| `merge.before` | `{ threadId, title, teammateId?, method, requests: [{ repo, url, number }] }` | The same |

A gate can only add a stop:

- It can't approve, skip the confirm card or change the Ship mode. When no plugin stops it,
  the push or merge goes on exactly as it would have.
- An answer that's late, thrown, or not a `block` with words in it counts as no stop.
- The first stop, by plugin id, wins. Its reason (cut to 600 characters) is shown to the
  operator and the agent with the plugin's name and id, so the operator knows which mod to
  switch off. Nothing is pushed or merged.

A merge plan over several threads asks once per thread, each with its own requests.

```js
cs.hooks.on("push.before", async ({ branches }) => {
  const frozen = await cs.storage.get("freeze", { workspace: true });
  return frozen ? { block: `Pushes are frozen until ${frozen.until}.` } : {};
});
```

## Told hooks

These tell a plugin what happened to a thread. The engine doesn't read the answer, so a
handler can return nothing. Every payload has `threadId` and `title`, and `teammateId` when
a teammate started the thread.

### Told at once: `turn.ended`, `thread.needsYou`, `run.failed`

These go out as they happen, from where the engine sees them, so a plugin can notify in a
second or two.

| Hook | When | Payload, beside the thread |
| --- | --- | --- |
| `turn.ended` | A thread's agent ends a turn | `status`: `done`, `failed` or `stopped` |
| `thread.needsYou` | A thread starts waiting on the operator | `kind` and `text`, below |
| `run.failed` | A thread's Run Tools target exits non-zero | `target` (the run's name), `exitCode` |

`thread.needsYou`'s `kind` is what the thread waits on, and `text` is what the operator is
shown:

- `question`: the agent's `ask_operator`, or its harness's own question
- `planApproval`: a plan to approve
- `permission`: a tool to allow
- `repoRequest`: `add_repo_to_thread` or `create_project`
- `confirm`: a push or merge card, `text` being its title

`run.failed` isn't told for a run that was stopped: by the operator, the agent, its idle
limit or its thread ending.

### Told on the tick

The rest go out from the engine's automations tick, every 30 seconds, while a window is
open. A thread the engine sees for the first time tells nothing: only a change since the
last look does.

| Hook | When | Payload, beside the thread |
| --- | --- | --- |
| `thread.created` | A thread or sub-thread is made | `repos: [path]`, `parentId?`, `ticket?` |
| `thread.finished` | A thread is finished or merged | Nothing more |
| `thread.archived` | A thread is archived, or brought back | `archived` |
| `pr.opened` | A thread has more pull or merge requests than before | `requests: [{ repo, url }]`, all of them |
| `pr.merged` | A thread's request merged, or its branch landed | `requests: [{ repo, url }]`; told once |
| `check.failed` | A thread's checks have just turned failed | `failing: [name]` |
| `check.passed` | A thread's checks turned green after having failed | `passing: [name]`; told once per failure |

`thread.created` is told only in a workspace the engine looked at before, so the threads
there when it starts are not news. The check hooks use only the check readings the engine
has already made, so they never add a CI call of their own.

```js
cs.hooks.on("thread.needsYou", async ({ title, kind, text }) => {
  await cs.ui.notify("info", `${title} needs you: ${text}`);
});
cs.hooks.on("check.failed", async ({ title, failing }) => {
  await cs.ui.notify("warning", `${title}: ${failing.join(", ")} failed`);
});
```

## Install consent

A plugin's `contributes.hooks` shows on the install card. The gates (`push.before`,
`merge.before` and `turn.sending`) get a line of their own, because they let the plugin stop
the operator's pushes and merges or speak to the agents ahead of them. A new version that
lists a hook the old one didn't asks again.

## `bot.trigger`: asking a teammate for a turn

Listing `bot.trigger` lets a plugin start a teammate's turn with
`cs.team.trigger({ teammateId, text, event? })`. `cs.team.list()` gives the teammates.
The engine never asks this hook. Listing it is how the plugin asks for the right.

The teammate's who-can-ask list (`triggerSources` in its settings) decides what happens
next. The source is always the plugin's id, so a plugin can't speak for another one.

- **Listed**: the turn starts, and the answer is `{ status: "started" }`. If one of the
  teammate's automations has `when: { on: "bot.trigger", source?, event? }` and fits,
  its prompt leads and `text` goes under it. Otherwise the run is called "Asked by
  <plugin>".
- **Not listed**: the answer is `{ status: "refused" }`. The ask waits under Needs you on
  the teammate's Home. **Allow** adds the plugin to the list and runs the turn.
  **Dismiss** drops the ask.
- **Busy or unknown teammate**: the call rejects with the engine's reason.

The engine keeps the first 4000 characters of `text`. Write `text` as the brief for the
turn: what happened, and what you want done.

The Issues plugin is the example (`scripts/asks.js`). An issue labelled `bot:<name>`, or one
that mentions `@<name>`, asks that teammate once. The teammate posts its result back on the
issue with `comment_on_ticket`.

```js
const [mate] = (await cs.team.list()).filter((m) => m.role === "triage");
if (mate) await cs.team.trigger({ teammateId: mate.id, event: "issue.created", text: `Triage ${key}: ${title}` });
```
