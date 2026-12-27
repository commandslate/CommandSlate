# The `cs` API

A plugin's scripts run with one global, `cs`. It's frozen, and every call on it is
asynchronous. A call the manifest doesn't allow rejects with a reason such as
`My Plugin has no threads permission in its plugin.json`. [`cs.d.ts`](cs.d.ts) has the same API
as types, and `client/src/renderer/plugins/_lib/sdk.ts` is the source.

## Events: `cs.on(event, fn)`

`cs.on` returns a function that stops listening. A listener may be `async`. Its errors go
to `cs.log` and never stop the other listeners.

| Event | Payload | When |
| --- | --- | --- |
| `ready` | `{ iconPack }` | Once, after the scripts have run. Draw your first render here |
| `workspace` | `{ dir, name, folders }` or `null` | At start, and whenever the operator opens another space |
| `threads` | `null` | A thread changed: its record, or the app's live reading of it (an agent starting or ending a turn, waiting on the operator, its git or CI). Read them with `cs.threads.list()` |
| `team` | `null` | The open space's teammates changed: one added, changed or removed, or another space opened. Only to a plugin with `bot.trigger` in `contributes.hooks`. Read them with `cs.team.list()` |
| `settings` | the saved values, or `null` after a reset | The operator saved the plugin's settings |
| `iconPack` | `"lucide"`, `"material"` or `"phosphor"` | The operator picked another icon pack |
| `pageShown`, `pageHidden` | `{ page }` | One of the plugin's pages came on screen, or went |
| `widgetShown`, `widgetHidden` | `{ widget }` | One of its deck widgets came on screen, or went |
| `action` | `{ page, name, context, source? }` | A control on a page, widget or card was pressed. `page` is the surface's id, `card-<id>` for a card |
| `data` | `{ page, value }` | The operator typed or ticked on a surface. `value` is its whole data model, gathered over a moment |
| `command` | `{ command }` | One of its palette commands was run |
| `menu` | `{ id, where, target }` | One of its `contributes.menus` items was picked. See [Menus, row buttons and composers](#menus-row-buttons-and-composers) |
| `rowAction` | `{ id, where: "thread", target }` | One of its `contributes.rowActions` buttons was pressed on a thread's row |
| `composer` | `{ id, where, target, composer, text? }` | One of its `contributes.composer` buttons was pressed |
| `slash` | `{ name, args, where, target, composer }` | One of its `contributes.slashCommands` was sent. The listener's return value is the answer |

Events that arrive before the frame has loaded are queued and sent in order once it has.
Calls the scripts make while they first run, before then, are answered as usual.

## Time limits and the watchdog

No call is left waiting for good. A call the host hasn't answered after 30 seconds
rejects with an error whose `code` is `"timeout"` and whose message ends `timed out`
(`cs.http.fetch` gets 90 seconds; the host stops the request itself after 75). An answer
that comes later is dropped. Calls that wait on the operator have no limit:
`cs.threads.start`, `cs.ui.confirm`, `cs.ui.notify`, `cs.files.pick` and `cs.oauth.signIn`
(which gives up on its own after 5 minutes). So a plugin that queues its work, one job
behind another, should treat a timeout as a failed job and carry on, not wait.

The app also watches every running plugin's frame, so a plugin doesn't have to:

- It pings each loaded frame every 10 seconds, and the SDK answers at once. The ping
  never reaches `cs.on`.
- A frame is started over, as a new frame running the scripts from the top, when it
  leaves a ping unanswered for 30 seconds (hung, or its process gone), takes more than
  30 seconds to load, or can't be built at all.
- Restarts back off: 2, 10, then 30 seconds. After three in a row the plugin is left
  stopped, and Settings > Plugins says why, with a Restart button. A frame that stays
  up for 5 minutes earns its restarts back.
- Time the computer spent asleep never counts as a hang.

A restart loses what the frame held in memory, so keep what must survive in
`cs.storage` and draw again from it on `ready`. The surfaces stay as last rendered
until the new frame draws them.

## Surfaces: `cs.page(id)`

The same calls work for a page, a deck widget or a card. Pass the id from `contributes`,
or `card-<id>` for a card.

| Call | Does |
| --- | --- |
| `render(components)` | Adds or replaces components by id. The first render must include the one with id `"root"`. At most 1500 components per call. Components from earlier renders stay until replaced. Each call redraws the whole surface, so skip one that changes nothing ([Keeping a page steady](page-catalog.md#keeping-a-page-steady)). It resolves once the components are stored, before the surface checks them: one refused component refuses the whole surface, and the plugin is not told |
| `data(value, path?)` | Writes `value` at the JSON Pointer `path` of the surface's data model. `"/"` (the default) replaces the whole model. Components bound with `{"@path": …}` follow it. Each write sends the surface the whole model, so skip one that changes nothing, and keep clocks out of what a Canvas's `send` is bound to |
| `count(n?, space?)` | The number on the page's sidebar row. `null` or nothing clears it. With `space` (a dir from `workspace.list()`), the row under that space, kept while another space is on screen |
| `marks(marks, space)` | Up to four marks (`{ image, name?, color? }`, images in the plugin's folder) on the page's sidebar row under the space whose dir is `space`, before its count: the trackers that space shows, say. An empty list clears them |

What a surface may hold is in [`page-catalog.md`](page-catalog.md). A component the
catalog doesn't know, or a property it doesn't declare, shows in place of the surface as
the reason it can't be drawn.

An image named by path in a render (`image`, `mark`) is read from the plugin's folder.

## Answering a component: `cs.handle(name, fn)`

Some components ask the plugin for something and wait: `ItemDetail` asks for `detail`,
`moveTargets`, `move` and `comment`, and `NewItemDialog` asks for `teams`, `labels` and
`defaultTeam`. A `cs.threads.start` dialog with `briefRequest` asks too.
`fn(args, page)` returns the answer or a promise of it. To refuse, throw an `Error`; set
`e.code` and the component can tell refusals apart (`"reconnect"` and `"uncertain"` are
read by `ItemDetail`). If nothing answers within 60 seconds, the request fails.

## Network: `cs.http.fetch(url, init?)`

Needs the URL's host in `permissions.hosts`, over https. `init` takes `method`,
`headers`, and `body`, where a string is sent as is and anything else as JSON. It
resolves with `{ status, ok, headers, body, json(), text() }`, even for a 404 or a 500.
It rejects only when the request can't be made, the host isn't allowed, or the answer is
over 8 MB. Cookies are never sent. Redirects are followed, and every host on the way
must be in `permissions.hosts` too.

## Secrets and storage

| Call | Does |
| --- | --- |
| `cs.secrets.get(key)` / `set(key, value)` / `delete(key)` | Strings encrypted with the OS keychain. Needs `permissions.secrets` or a `secret` setting. A `secret` setting's value is here under its key |
| `cs.storage.get(key, { workspace? })` / `set(key, value, { workspace? })` | JSON values, 4 MB in all. Setting `null` removes the key. With `{ workspace: true }` the key belongs to the open space |

Keys are the plugin's own; no other plugin can read them.

## Sign-in: `cs.oauth`

`cs.oauth.signIn({ authorizeUrl, callbackPath, state?, pages? })` needs `permissions.oauth`.
It opens `authorizeUrl` (https) in the operator's browser and listens on
`http://127.0.0.1:8976` for the provider to come back to `callbackPath`, a plain path
such as `/integrations/my-plugin/callback`. Register
`http://127.0.0.1:8976/integrations/my-plugin/callback` as the redirect URI.

- It resolves with the callback's query as an object (`code`, `state`, …).
- With `state` set, a callback with a different state, an `error`, or no `code` is
  refused.
- The browser then shows a page in the app's style. `pages.done` and `pages.failed`
  (`{ title, eyebrow, heading, body }`) set its words.
- It rejects if refused, after 5 minutes, or when `cs.oauth.cancel()` is called.
- Only one sign-in runs at a time across all plugins. Starting one cancels the last.

Swap the code for tokens with `cs.http.fetch`, with PKCE where the provider supports it
(`scripts/core.js` in the Issues plugin has SHA-256 and PKCE helpers), and keep the tokens in
`cs.secrets`.

## The plugin's own files

| Call | Answers |
| --- | --- |
| `cs.asset(path)` | An image in the plugin's folder (svg, png, jpg, gif, webp) as a `data:` URL, or `null` |
| `cs.readFile(path)` | A text file in the plugin's folder, or `null` |

## Notices and dialogs

| Call | Does |
| --- | --- |
| `cs.ui.notify(kind, text, action?, also?)` | A toast. `kind` is `success`, `warning` or `error`. `action` and `also` are `{ label }` buttons. It resolves with `"action"`, `"also"` or `null` once the toast has gone (30 s at most) |
| `cs.ui.confirm({ title, body, confirm })` | The app's confirmation dialog, naming the plugin. Resolves `true` or `false` |
| `cs.ui.dialog({ title, components, data?, submitLabel?, cancelLabel?, size?, actions?, validate? })` | A form in the app's dialog, naming the plugin, from anywhere: no page of the plugin need be open. Resolves `{ action, data }`. See below |
| `cs.ui.prompt({ title, label, placeholder?, value?, multiline? })` | One line (or, with `multiline`, a box of text) asked in the app's dialog. Resolves what was typed, or `null` when cancelled |
| `cs.open(url)` | Opens an http or https page in the operator's browser |

### Dialogs

`cs.ui.dialog` draws `components` (the [page catalog](page-catalog.md), one of them with id
`root`) in the app's own dialog, with the plugin's name, Cancel and a submit button
(`submitLabel`, "OK" when left out) in its foot. `size` is `small` (the default),
`medium` or `large`. `data` is the form's data model to start with, and inputs bound to it
fill the result's `data`. `actions` adds up to two more buttons to the foot,
`{ name, label }`. Each closes the dialog with its `name` as the action. A `Button` in the
form whose action is named `submit` or `cancel` does what the foot's does.

It resolves `{ action, data }`: `action` is `"submit"`, `"cancel"` or a foot action's name,
and `data` is the form as the operator left it. Esc, the close button and Cancel all
cancel. So does the plugin stopping: a plugin that crashes, is turned off or restarted
has its dialogs closed, cancelled. One plugin dialog is up at a time. Others, the
plugin's or another's, wait their turn.

While it's up, the promise is also the dialog's handle:

```js
cs.on("command", async ({ command }) => {
  if (command !== "new-ticket") return;
  const dialog = cs.ui.dialog({
    title: "New ticket",
    components: [
      { id: "root", component: "Column", children: ["title", "team"] },
      { id: "title", component: "TextField", label: "Title", value: { "@path": "/title" } },
      { id: "team", component: "ChoicePicker", label: "Team", options: [], value: { "@path": "/team" } },
    ],
    data: { title: "", team: [] },
    submitLabel: "File it",
    validate: (data) => (data.title ? null : "Give it a title"),
  });
  // The teams load while the dialog is already up.
  void loadTeams().then((options) => dialog.render([{ id: "team", component: "ChoicePicker", label: "Team", options, value: { "@path": "/team" } }]));
  const { action, data } = await dialog;
  if (action === "submit") await fileTicket(data);
});
```

`dialog.render(components)` and `dialog.data(value, path?)` change it as `cs.page(id)`
does a page. `dialog.on("action" | "data", fn)` hears only its own events, and
`dialog.close(action?)` closes it (`"cancel"` when left out). `dialog.id` is its surface,
the `page` of its events for a listener on `cs.on`.

`validate` is asked on submit, and on a foot action, before the dialog closes. It's a
function `(data, action) => answer`, or the name of a `cs.handle` handler, which gets
`{ action, data }`. `null` or `true` lets it close. A string keeps it open with that line
under the form, as does `{ error }`. `{ data }` is merged into the form first, and so
into the result. A check that doesn't answer in 10 s leaves the dialog open and says so.
Cancel is never checked.

## Space, threads, repos, data

| Call | Needs | Answers |
| --- | --- | --- |
| `cs.workspace.current()` | | `{ dir, name, folders }` or `null` |
| `cs.workspace.list()` | | Every space, `[{ dir, name }]` |
| `cs.threads.list(options?)` | `threads` | The open space's threads, or every space's with `{ allSpaces: true }`. Each is `{ id, title, folders, archived, outcome, branches: [{ repo, branch, path, base }], createdAt, space, provider, parentId, coordinator, lastActiveAt, lastWorkedAt, workedMs, needsYou, finished, report, status }`, and with `git` also `git` and `ci`. See [What a thread says](#what-a-thread-says) |
| `cs.threads.open(id)` | `threads` | Shows the thread |
| `cs.threads.start(options)` | `threads: "write"` | The new thread's id, or `null` if the operator cancelled |
| `cs.threads.branches(id)` | `git` | `[{ dir, branch, base, head, onOrigin, pushed, inBase, squashedIntoBase }]` |
| `cs.repos.list()` | `threads` | The space's repos, added and found: `[{ path, name, added, git, remote, defaultBranch, branch }]` |
| `cs.data.query(sql, params?)` | `data: "read"` | `{ columns, rows, truncated }` |

`cs.threads.start` takes:

- `{ title, brief, repos? }`. `brief` is the first message the agent gets, and `repos`
  are folder names or paths, main one first.
- By default the operator sees the Start thread dialog filled in, and can change it.
- `dialog: false` starts the thread at once.
- `heading` and `subtitle` word the dialog.
- `rememberKey` remembers the repos last picked.
- `briefRequest: { name, args }` asks your `cs.handle(name)` for the brief as the dialog
  opens, with `briefPlaceholder` shown meanwhile.
- `coordinator: true`, with `dialog: false` or `teammateId`, makes it an orchestrator,
  which splits the work into sub-threads and gathers their branches.
- `teammateId` starts it at once as that teammate's own thread, kept on the teammate as
  its `start_thread` keeps one: it follows and messages the thread, and the sidebar nests
  it under the teammate's row. Only a teammate of the open space whose threads start
  themselves (a builder) may own one; any other is refused. An orchestrator a builder owns
  opens the group's pull request itself once the group is clean.

### What a thread says

`cs.threads.list` gives each thread's record and the app's own live reading of it, the
one the thread list draws from. Read what a thread is doing from these rather than
guessing it from times or from the database:

| Field | Means |
| --- | --- |
| `status.working` | Its agent is on a turn now, or watches background work it left running (or was a few seconds ago) |
| `status.waitingOnYou` | Its agent waits on a tool approval, a question or a repo it asked for |
| `needsYou` | What its agent said it waits on the operator for (`set_thread_state`); cleared when the operator next writes |
| `finished` | Its agent filed the work as done, with this note; cleared when its next turn starts |
| `status.asleep`, `status.watching` | No session runs (the next message wakes it); or background work runs between turns, which counts as working (`status.working` is true and the group is `working`) |
| `status.kind` | The line its row shows: `questions`, `needsYou`, `waiting`, `conflicts` (merging its base would conflict), `behindBase`, `ready` (commits ahead of its base, nothing in the way), `merged`, or `worked`; an older engine says `watching` for a watch |
| `status.group` | The thread list's group: `needsYou`, `working`, `inReview`, `pinned`, `recent`, `withChanges`, `idle` or `archived` |
| `lastWorkedAt`, `workedMs` | When its agent's last turn ended, and how long its agents have worked |
| `report` | A sub-thread's last report to its orchestrator: `{ text, at }` |
| `outcome` | `merged` or `abandoned` once closed |
| `git` (with `git`) | `{ ahead, behind, behindBase, base, changed, conflictFiles, overlaps, landed, landedIn }`: commits not in the base, files that would conflict merging the base in, other open threads whose commits meet this one's (`kind: "overlap"` or `"conflict"`, with the files), and whether its work has landed |
| `git.landed` | The thread made commits of its own and every one is now on its base branch, locally or on origin as last fetched (merged, rebased or squashed), or inside a tag, with nothing left uncommitted. `landedIn` says where: `main`, `origin/main` or a tag's name. A branch only cut, or caught up with its base, never counts. This is the signal for "it landed": `status.kind` turns `merged` with it |
| `ci` (with `git`) | `{ state, repos: [{ repo, branch, state, checks: [{ name, state, url, allowedToFail }] }], requests: [{ repo, number, url, into, merged, mergeRequest }] }`: checks and pull or merge requests as last read. `state` is `failed`, `running`, `pending`, `passed` or `skipped` |

`status`, `git` and `ci` are `null` until the app has read the thread's row. A thread in
another space (`allSpaces`) has them as that space was last read. The `threads` event
fires when any of this changes, not only the record.

`cs.data.query` runs one read-only statement over the operator's `commandslate.sqlite`
(spaces, threads, board state, usage):

- It's opened read-only. A statement that writes or attaches is refused.
- It stops after 5 seconds, and at most 5000 rows come back.
- Params bind `?1`, `?2` and on.
- A blob comes back as `{ blob: size }`.

Feed the rows to an `EChart` or a `Chart` for reports.

## Thread rows, cards, agents

| Call | Needs | Does |
| --- | --- | --- |
| `cs.badges.set(threadId, badge)` | `threadBadges` | A line on the thread's row: `{ label, text?, status?, color?, icon?, image?, imageColor?, title?, merged? }`. `null` clears it. The phone shows it too |
| `cs.cards.show({ id, target, components })` | `cards` | A card above a teammate's or a thread's composer (`target: { kind: "teammate" or "thread", id }`), drawn with the page catalog. Its actions come as `action` events with `page: "card-<id>"`. At most 20 |
| `cs.cards.clear(id)` | `cards` | Takes the card away |
| `cs.agents.context(entries)` | `agentContext` | Text in the brief of the open space's agents: `[{ for: ["thread", "worker", "teammate"], slot?: "handOff", text }]`. An empty list clears it. With `slot: "handOff"`, the text replaces how a teammate set to hand work on through a plugin hands work on. Add `threadStart: ["auto" \| "propose" \| "never"]` to name which teammates; without it the entry never replaces the threads section of a teammate that starts threads itself (a builder). See [Teammates that start threads](README.md#teammates-that-start-threads) |
| `cs.agents.note(id, text)` | `agentContext` | A note ahead of each message to teammate or thread `id`. Empty clears it |

Badges and cards go when the plugin stops, so set them again on `ready`. Context and notes
stay until cleared.

## Menus, row buttons and composers

`contributes.menus`, `rowActions`, `composer` and `slashCommands` (see the
[README](README.md#contributions)) put a plugin's items on the app's own controls,
drawn as the app's are. The app shows them only while the plugin is on and running. A
plugin that is turned off, crashes or is given up on by the watchdog loses them until it
runs again. A click only sends the plugin an event. The app never waits on it, apart from
a slash command's few seconds.

### Targets

Each event says what the item was used on: `where` is the place, and `target` the thing,
with its `kind`. Some fields go only to a plugin with `permissions.threads` (`"read"` or
`"write"`).

| `kind` | Always | With `threads` |
| --- | --- | --- |
| `thread` | `id` | `title`, `branch` (its first checkout's, or `null`), `repos` (folder names) |
| `message` | `threadId` or `teammateId`, `messageId`, `role` (`user` or `assistant`) | `text` (the first 4000 characters) and `capped` (`true` when there were more) |
| `file` | `path` as the space names it, `<repo>/<path in the repo>`, and `repo` | |
| `repo` | `name` | `path` and `remote` (origin's URL as `cs.repos.list` has it, or `null`) |
| `teammate` | `id`, `name` | |
| `terminal` | `id`, `title` | |

A menu item's `when` is matched against what the plugin is sent. A field it can't see
never matches, so `{ "role": "assistant" }` works without permissions and
`{ "repos": ["app"] }` needs `threads`. A file named in a chat outside the repos the
space has open has no path in the space, so plugins' file items aren't offered on it.

### Composer buttons and `cs.composer`

A `contributes.composer` button sends `composer`:
`{ id, where, target, composer, text? }`. `where` is `thread` or `teammate`, and `target` is
that thread (as above) or teammate, or `null` once it has gone. `text` is what's typed in
the box, only with `permissions.threads`. `composer` names the box for `cs.composer`:

| Call | Does |
| --- | --- |
| `cs.composer.insert(text, { composer? })` | Puts `text` at the caret, in place of any selection |
| `cs.composer.replace(text, { composer? })` | Puts `text` in place of everything in the box |
| `cs.composer.send(text?, { composer? })` | Sends `text` as the operator's message, or the box's own words without it. Resolves `false` when the chat refused it |

A plugin may write only in a composer that invoked it, through a button or a slash
command. It may do so for 10 minutes, and only while that box stays on the same chat.
Left out, `composer` means the last one that invoked the plugin. A call outside that
rejects. Text is at most 100,000 characters.

### Slash commands

Sending `/name args` in a composer, or picking a command that takes no `args` from the
list, sends `slash`: `{ name, args, where, target, composer }`. The first listener to
return something answers it. Answer within 4 s:

| Answer | The box |
| --- | --- |
| `{ replace: text }` or `{ insert: text }` | Holds `text` in place of the command |
| `{ send: text }` | Is emptied and `text` is sent as the operator's message. If the chat refuses it, `text` is left in the box |
| `{ dialog, answer? }` | The command leaves the box and `cs.ui.dialog(dialog)` opens. Once it closes, `answer(result)` may return `{ replace }`, `{ insert }` or `{ send }` for the same box. (The key isn't `then`: an object with a `then` function is a promise to JavaScript) |
| `null`, nothing | The command leaves the box. The plugin may write in it itself with `cs.composer` |

```js
cs.on("slash", async ({ name, args }) => {
  if (name !== "standup") return;
  return { replace: `Yesterday: ${args || "…"}\nToday: …\nBlockers: none` };
});
```

A command that isn't answered in 4 s, or whose listener throws, leaves the box as it was,
and the operator is told. An answer that lands after the operator has typed something
else, or moved to another chat, is dropped.

## Themes, backdrops, files

| Call | Needs | Does |
| --- | --- | --- |
| `cs.themes.list()` | `themes` | `{ current, builtIn, saved: [{ id, key, name, dark }] }`: the theme worn now (`null` for Default) and every one there is |
| `cs.themes.save(theme, { wallpaper?, apply? })` | `themes` | Saves `theme` (`theme_save`'s JSON: `id`, `name`, `dark`, `basedOn?`, `tokens`, `colors`, `frame`, `backdrop`, `radius`, `font`), replacing one of the same id. `wallpaper` is a picked file's handle: the image is copied in as the theme's own and its backdrop's `image.file` names it, so a `backdrop` you give sets the rest (`glass`, `frost`, `dark`, the image's `fit`). With `apply` it is worn at once. Resolves with its `key` (`custom.<id>`); rejects with every problem |
| `cs.themes.apply(key)` | `themes` | Wears a theme by key: `custom.<id>`, a built-in or a scene key from `list`, or `null` for Default |
| `cs.themes.remove(id)` | `themes` | Deletes a saved theme and its wallpaper; one being worn goes back to Default |
| `cs.backdrops.apply(id)` | `themes` | Shows a saved backdrop, `"off"` for none, or `null` for the worn theme's own |
| `cs.files.pick({ message?, prompt?, multiple? })` | `files` | The system's file picker. Resolves with `[{ handle, name, size, type }]`, `[]` when cancelled |
| `cs.files.image(handle, { size? })` | `files` | A picked or dropped image's pixels: `{ width, height, sampleWidth, sampleHeight, pixels }`, `pixels` flat RGBA bytes with the longer side at most `size` (default 96, at most 256). PNG, JPEG, GIF, WebP and AVIF, up to 64 MB |

A plugin never sees a path. A handle comes from `cs.files.pick` or from a `FileDrop` on one
of its surfaces, reads only for the plugin it was given to, and lasts until the app quits.
The frame can't load images itself, so `cs.files.image` is how a plugin reads a picture
(for colours, a histogram, a check of its size).

## Agent tools: `cs.tools.handle(name, fn)`

For each tool in `contributes.agentTools`, `fn(args, context)` answers the agent's call.
`args` are the agent's arguments as the schema describes them. `context` is
`{ role, paneId?, teammateId?, workspaceDir?, harness? }`: who is calling, and from where.

- Return a string, `{ text, isError? }`, or any other value, which goes to the agent as
  JSON.
- A throw goes back as an error result with its message.
- If the plugin isn't running, the agent is told so.

Answer in words the agent can act on, and give each answer a `status` it can branch on.
`scripts/tickets.js` in the Issues plugin is the example.

## Hooks: `cs.hooks.on(name, fn)`

For each hook in `contributes.hooks`, `fn(payload)` answers the engine with an object.
The engine waits 2.5 seconds for all the plugins together, and leaves out a plugin that's
late. See [`hooks.md`](hooks.md).

## Teammates: `cs.team`

These need `bot.trigger` in `contributes.hooks`.

| Call | Answers |
| --- | --- |
| `cs.team.list()` | `[{ id, name, role }]`: the open space's teammates |
| `cs.team.add({ role? })` | `null`, once the app's New teammate form is open on the Team page, starting from that role's preset (`"builder"`, `"scoper"`, `"reviewer"`, `"researcher"`, `"teacher"`) when given. Nothing is made until the operator saves the form; the `team` event then says the team changed. Rejects with no space open, or in a space whose team can't be changed here |
| `cs.team.trigger({ teammateId, text, event? })` | `{ status: "started" }`, or `{ status: "refused" }` when the teammate's who-can-ask list leaves the plugin out. A refused ask waits on the teammate's Home. The call rejects when the teammate is busy or unknown |

See [`hooks.md`](hooks.md#bottrigger-asking-a-teammate-for-a-turn).

## Settings, icons, logging

| Call | Answers |
| --- | --- |
| `cs.settings.get()` | `contributes.settings`' values by key, defaults filled in, secrets left out |
| `cs.icons.pack()` | The icon pack in use |
| `cs.log(...parts)` | Writes to the window's console as `[plugin <id>]`. A line starting `error:` marks the plugin failed in Settings > Plugins, with a Restart button, and so does an uncaught error or rejection. Keep `error:` for a plugin that is really broken, not a network call that failed |

## Code on a surface: the `Canvas` component

A plugin's scripts run in a hidden frame and draw only through the catalog. When a
surface needs drawing no component does (a game board, a diagram to drag, a custom
visual), a [`Canvas`](page-catalog.md#canvas) runs the plugin's own HTML and JavaScript
in a second frame on the surface itself. That frame is not the plugin's frame and has
no `cs`:

- **Sandboxed:** scripts only, no origin. It can't reach the app or the plugin's frame,
  and has no cookies, storage or IndexedDB.
- **No network:** its policy is `default-src 'none'` with inline script and style, and
  images, fonts and media only from `data:` and `blob:`. To show something from the web,
  fetch it here with `cs.http.fetch` and send it in.
- **Talks only through the surface:** the plugin sends with
  `cs.page(id).data(value, path)` on the path the Canvas's `send` is bound to, and the
  frame hears it with `canvas.on("message", fn)`. The frame answers with
  `canvas.set(value)`, written to its `value` binding (a `data` event here), and
  `canvas.action(name, context)` for a name listed in its `actions` (an `action` event
  here, from the operator's own press only).
- **Themed:** the app's theme reaches it as `--cs-*` CSS variables that change with it.

Every message is checked before it arrives: plain JSON under 16 KB, at most 10 writes a
second and an action every 750 ms. Anything else is dropped. `page-catalog.md` has the
full list of what it can and can't do.
