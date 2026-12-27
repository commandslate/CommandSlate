# Writing a CommandSlate plugin

A plugin adds to CommandSlate: a page in the sidebar, a panel in the deck beside the chat,
palette commands, form dialogs, items in right-click menus, buttons on thread rows and
beside the composer, slash commands, a line on thread rows, cards above a composer, tools for the
space's agents, and answers to the engine's hooks. The app draws all of it with its
own components, so a plugin looks like part of the app and can't break the window around it.

There are two kinds of plugin:

- **Agent-made plugins** (`plugin_save`): one JSON file per plugin in the space's `plugins/`
  folder, made by an agent in a chat. They run no code. The agents' reference is
  `prompts/tools/plugin_spec_guide.md`, which they read through the `plugin_guide` tool.
- **Installed plugins** (this guide): a folder or zip with a `plugin.json` manifest, logic
  scripts and assets, installed from Settings > Plugins, from a zip or from a git repo, or
  by a thread's agent with `plugin_install`. The scripts run in a sandboxed frame and use
  the `cs` API. Agents read this guide through the `plugin_dev_guide` tool.

Themes and backdrops are installed plugins too. `theme_save` and `backdrop_save` (and the
app's own saving) make one plugin per look, `theme-<id>` or `backdrop-<id>`, with no
script; a plugin may also bring a set of them (`contributes.themes`, `contributes.backdrops`).
The engine's `rust/engine/src/look_plugins.rs` reads and writes them.

An agent-made plugin needs its thread open to answer it. An installed plugin runs on its own,
can have pages in the main sidebar and palette commands, and can run code. Pick an
installed plugin when a plugin needs any of that (`prompts/plugins/thread.md` is what agents are
told).

| File | What it covers |
| --- | --- |
| `README.md` | The folder, the manifest, permissions, contributions, installing, checking (this file) |
| [`runtime.md`](runtime.md) | The `cs` API and its events, call by call |
| [`cs.d.ts`](cs.d.ts) | The same API as TypeScript types, for checking a plugin's scripts |
| [`page-catalog.md`](page-catalog.md) | The components a page, deck widget or card is built from |
| [`hooks.md`](hooks.md) | The engine's hooks, their payloads and answers |
| [`provider-spec.md`](provider-spec.md) | The provider pattern for issue-tracker plugins like Issues |
| [`examples/standup`](examples/standup) | A plugin that opens a form from the palette, adds right-click items, a thread-row button, a composer button and slash commands (`client/src/renderer/plugins/PluginPoints.dom.test.ts` runs it) |

## The folder

```
my-plugin/
  plugin.json          the manifest (required)
  scripts/main.js   logic, run in a sandboxed frame (optional; main.js at the top is the default)
  assets/mark.svg   images the pages and badges name by path
  README.md         what it does and what it may reach
  jsconfig.json     type-checks the scripts against cs.d.ts (see "Checking a plugin")
  types/cs.d.ts     a copy of docs/plugins/cs.d.ts
```

A zip holds the same files, either at its top or inside a single folder.

## A small plugin, whole

`plugin.json`:

```json
{
  "format": "commandslate.plugin/1",
  "id": "open-threads",
  "name": "Open threads",
  "version": "1.0.0",
  "description": "This space's threads that are still open, newest first.",
  "icon": { "lucide": "list-checks", "material": "checklist", "phosphor": "list-checks" },
  "main": "scripts/main.js",
  "permissions": { "threads": "read" },
  "contributes": {
    "pages": [{ "id": "open", "title": "Open threads", "icon": { "lucide": "list-checks", "material": "checklist", "phosphor": "list-checks" } }]
  }
}
```

`scripts/main.js`:

```js
"use strict";

const PAGE = cs.page("open");

async function draw() {
  const threads = (await cs.threads.list()).filter((t) => !t.archived);
  threads.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  await PAGE.render([
    { id: "root", component: "Page", title: "Open threads", sub: `${threads.length} open`, children: ["list"] },
    { id: "list", component: "Column", children: threads.map((t) => `t_${t.id.replace(/\W/g, "_")}`) },
    ...threads.map((t) => ({
      id: `t_${t.id.replace(/\W/g, "_")}`,
      component: "Action",
      label: t.title || "Untitled",
      variant: "quiet",
      name: "open",
      context: { id: t.id },
    })),
  ]);
  await PAGE.count(threads.length);
}

cs.on("action", ({ name, context }) => {
  if (name === "open") void cs.threads.open(context.id);
});
cs.on("threads", () => void draw());
cs.on("workspace", () => void draw());
```

## The manifest

| Field | Required | What it is |
| --- | --- | --- |
| `format` | yes | `"commandslate.plugin/1"` |
| `id` | yes | Lower-case words joined by hyphens, at most 40 characters. It must stay the same between versions |
| `name` | yes | At most 60 characters |
| `version` | yes | Any version string; raise it on every release |
| `description` | | At most 500 characters, shown in Settings > Plugins |
| `author`, `homepage` | | Shown in Settings > Plugins |
| `icon` | | A Lucide name, or `{ "lucide", "material", "phosphor" }` names so it fits every icon pack |
| `main` | | A script path or a list of them, run in order in one frame. Defaults to `main.js` when it exists |
| `permissions` | | What the scripts may reach (below) |
| `contributes` | | What the plugin adds to the app (below) |

Paths are relative to the plugin's folder, with no `..` and no backslashes. Settings > Plugins
refuses a manifest that breaks a rule and says which one
(`manifestProblem` in `client/src/shared/plugins.ts`).

### Permissions

A plugin gets nothing it doesn't ask for, and Settings > Plugins lists what each plugin asks for.

| Permission | Lets the scripts |
| --- | --- |
| `hosts: ["api.example.com", "*.example.net"]` | `cs.http.fetch` those hosts over https. `*.` takes subdomains |
| `secrets: true` | `cs.secrets`: values encrypted with the OS keychain. A `secret` setting grants it too |
| `oauth: true` | `cs.oauth.signIn`: a browser sign-in back to `http://127.0.0.1:8976<callbackPath>` |
| `threads: "read"` | `cs.threads.list`, `cs.threads.open` and `cs.repos.list` |
| `threads: "write"` | All of `read`, plus `cs.threads.start` |
| `git: true` | `cs.threads.branches`: each checkout's head, whether it's pushed, whether it's merged |
| `data: "read"` | `cs.data.query`: read-only SQL over the operator's `commandslate.sqlite` |
| `themes: true` | `cs.themes` and `cs.backdrops`: save, wear and delete the app's themes (held to `theme_save`'s checks), and choose the backdrop |
| `files: true` | `cs.files`: read the images the operator picks or drops on the plugin's FileDrop, by handle, never by path |

Ask for the fewest hosts you can. Storage, notices, dialogs, settings, assets and logging
need no permission.

### Contributions

| Field | Adds |
| --- | --- |
| `settings` | Fields under the plugin in Settings > Plugins: `{ key, label, description?, type, default?, options? }`, where `type` is `text`, `url`, `secret`, `boolean` or `select` (with `options: [{ value, label }]`). Up to 30. Read them with `cs.settings.get()` and hear about changes on the `settings` event. Secret values go to `cs.secrets` under their key and are never in `settings.get()` |
| `pages` | Full pages in the sidebar: `{ id, title, icon?, glyph?, sidebar? }`, up to 8. `glyph` draws the sidebar mark the way the app's own are drawn: `paths` and `circles` on a 24-unit grid, any part `accent`ed or `fill`ed, up to 8 of each, with an optional `rotate`. `sidebar: false` leaves the page out of the sidebar. The operator can turn each page's row off in Settings > Appearance |
| `deckWidgets` | Panels in the deck: `{ id, title, icon? }`, up to 8 |
| `commands` | Command palette entries: `{ id, title, icon? }`, up to 30. Each sends a `command` event |
| `threadBadges: true` | Lets `cs.badges.set` put a line on thread rows, on the desktop and the phone |
| `cards: true` | Lets `cs.cards.show` put cards above a teammate's or a thread's composer |
| `agentContext: true` | Lets `cs.agents.context` and `cs.agents.note` add to what agents are told. A `handOff` entry never replaces the threads section of a teammate that starts threads itself (a builder) unless it lists `"auto"` in `threadStart`: see [Teammates that start threads](#teammates-that-start-threads) |
| `menus` | Items in the app's right-click menus: `{ id, title, icon?, where, when? }`, up to 20. `where` lists `thread` (a thread's row), `message` (a chat message), `file` (a file in the Explorer, or named in a chat while its repo is open), `repo` (a repo in Projects), `teammate` (a teammate's row) and `terminal` (a terminal in the deck's list). They sit after the app's items, under a row with the plugin's name, at most 6 per plugin and 8 plugins per menu. `when` shows one only on a target whose fields match: `{ "role": "assistant" }`, `{ "repos": ["app", "web"] }` (any of them). A field the plugin can't see never matches. Picking one sends a `menu` event: see [Menus, row buttons and composers](runtime.md#menus-row-buttons-and-composers) |
| `rowActions` | Icon buttons on a thread's row, shown while it's pointed at or focused: `{ id, title, icon }`, up to 3 (3 in all on a row). Each sends a `rowAction` event with the thread |
| `composer` | Icon buttons before the mic in a thread's or a teammate's composer: `{ id, title, icon, where? }`, up to 3. `where` is `thread`, `teammate` or both (both when left out). Each sends a `composer` event. The plugin can then write in that box with `cs.composer` |
| `slashCommands` | Slash commands in the composer's `/` list, labelled with the plugin's name: `{ name, description, args?, where? }`, up to 10. `name` is lower-case words joined by hyphens, at most 32 characters. A name that's one of CommandSlate's or a CLI's own (`clear`, `compact`, `model`, `goal`…) is refused at install. One the open chat's CLI lists as its own (a skill, a custom command) stays the CLI's in that chat. `args` is the hint shown after the name. Sending one sends a `slash` event, and the plugin answers what the box does |
| `connectors` | Remote MCP servers pinned under the composer's **+ > Connectors**, each with a switch: `{ id, title, hint, url, icon?, docsUrl? }`, up to 3. `url` is the server's `https://` Streamable HTTP endpoint. There is no `command`: a plugin cannot pin a local server, because one could run anything on a single click. The first time the operator switches one on, it is saved to the space's MCP servers as `<plugin id>-<id>` (signing in through the browser if the server asks), and the chat restarts with it loaded. Switching it off disables that entry. The row says which plugin it came from. While the plugin is off its connectors are hidden, and entries already saved stay in the MCP servers manager |
| `hooks` | The engine hooks the plugin answers, from [`hooks.md`](hooks.md) |
| `agentTools` | Tools the space's agents get, up to 20: `{ name, description, inputSchema, for? }`. `name` is snake_case. `inputSchema` is a JSON Schema whose `type` is `object`. `for` lists `thread`, `worker` and `teammate` (thread agents only when left out). Answer them with `cs.tools.handle`. `proposes` is a lowercase word, such as `ticket`. It marks a tool that only proposes. When a teammate calls it in an outside agent's chat, the call never reaches the plugin: it goes back to that agent as a proposal of that kind. A tool named `propose_ticket` proposes a ticket without the field |

| `themes` | Theme ids, up to 40, each `themes/<id>.json` in the plugin's folder in `theme_save`'s JSON. Offered in Settings > Appearance while the plugin is on |
| `backdrops` | Backdrop ids, up to 40, each `backdrops/<id>.json` in `backdrop_save`'s JSON, with the files it names (`"file": "<name>"`) beside it in `backdrops/`. A theme's own page or picture goes there too |

A plugin that only brings themes or backdrops needs no script and runs no frame. A look
that came with a plugin is changed in the plugin and installed again; `theme_save` and
`backdrop_save` only write the plugins they made.

The description is all an agent knows about a tool. Say what it does, when to call it,
and what each answer means. A name that's already one of CommandSlate's own tools is
refused.

### Teammates that start threads

A tracker plugin tells teammates how to hand work on with a `handOff` entry:
`cs.agents.context([{ for: ["teammate"], slot: "handOff", text }])`. The text takes the
place of the teammate's threads section, the part of its brief that says how it hands
work on.

- **Without `threadStart`** the entry is for teammates that propose threads or never
  start them. It never reaches a teammate that starts threads itself (`threadStart: auto`,
  a builder): that one keeps its threads section and starts threads as before. Your agent
  tools stay available to it, and it is told to file a ticket only when the developer
  asks for one. A teammate set to hand work on as issues still stays on threads if it
  starts them itself, since a builder that can't start a thread can't build.
- **With `threadStart: ["auto"]`** (or `["auto", "propose"]`, and so on) the entry opts
  those teammates in. A builder it reaches hands work on your way, and is told that once
  the ticket exists the work runs on an orchestrator thread of its own: one you start for
  it, or one it starts with `start_thread`. Its thread tools stay available.
- **A builder's own orchestrator thread.** `cs.threads.start({ title, brief, repos,
  teammateId, orchestrator: true })` starts it at once, with no dialog, as that teammate's
  own: kept on the teammate exactly as its `start_thread` keeps one, so it follows the
  thread with `watch_threads`, reaches it with `message_thread`, and the sidebar nests it
  under the teammate's row instead of the thread list. It needs `threads: "write"`, and
  only a teammate of the open space whose threads start themselves may own one; any
  other is refused.

## How it runs

- **One frame per plugin.** The scripts run in a hidden iframe with no origin. Its content
  policy allows nothing but its own inline scripts, so `fetch`, `XMLHttpRequest`, images,
  `localStorage` and `indexedDB` all fail. It can't reach the window. Timers, `crypto`,
  `TextEncoder` and `btoa` work.
- **Scripts share one scope.** They are classic scripts, run in the order `main` lists
  them. A top-level `const` in one is visible in the ones after it, and two scripts
  declaring the same top-level name stop the second from running. Start each with
  `"use strict"`, and wrap a module's internals in an IIFE the way `scripts/linear.js`
  does.
- **Everything else goes through `cs`.** Each call is a message to the window, checked
  against the manifest there. Network, secrets, storage, files and sign-in are checked
  again in the main process. Calls are asynchronous, and a refusal rejects with the
  reason.
- **When it starts and stops.** A plugin starts when it's turned on, when the app opens, and
  after each update. It stops when it's turned off or removed. Its pages keep what they
  last rendered, but its badges and cards go when it stops. Rebuild what you show on
  `ready` and `workspace`.
- **Failures.** An uncaught error, or a `cs.log("error: …")`, marks the plugin failed in
  Settings > Plugins and shows the message. `cs.log` writes to the window's console as
  `[plugin <id>]`.

## Data

| Where | API | Limit | Notes |
| --- | --- | --- | --- |
| Storage | `cs.storage` | 4 MB as JSON | Shared by every space. Pass `{ workspace: true }` to keep a key per space |
| Secrets | `cs.secrets` | | Encrypted with the OS keychain. Never write tokens anywhere else |
| Published | `cs.badges`, `cs.agents` | | Written for the engine to read (`published.json`) |
| Files | `cs.asset`, `cs.readFile` | | Read-only, from the plugin's own folder |

All of it lives in `<data>/plugin-data/<id>/`, outside the plugin's folder, so it survives
updates. Removing the plugin removes it.

## Installing, updating, publishing

- **Bundled:** CommandSlate ships with **Issues** bundled, installed and turned on by default,
  and upgrades it with app releases when a newer version is bundled (preserving its data and
  on/off state). Turning it off or removing it sticks across restarts; **Settings > Plugins >
  Restore included plugins** brings a removed bundled plugin back. Installing a newer `.zip`
  or installing from git takes precedence and is not overwritten by app updates.
- **Zip:** Settings > Plugins > Install from zip. Installing a zip with the same id over an
  installed plugin updates it.
- **Git:** Settings > Plugins > Install from git takes an https or ssh URL and an optional
  branch or tag. With **Follow** on, each new commit on that branch installs on its own
  within a few minutes, and **Update** takes one at once.
- **Publish:** an installed plugin can be pushed to a git repo, as one commit over what's
  there and never forced. **Maintain with an agent** then clones the repo into the open
  space and starts a thread on it (`prompts/plugins/maintain.md`).

- **From an agent:** a thread's agent writes a plugin in a repo on its thread and calls
  `plugin_install` with its folder. The app asks the operator before a new plugin goes in, or
  an update that asks for more permissions, hosts, agent tools, hooks or contributions
  that reach agents (`reachesFurther` in `client/src/renderer/plugins/_lib/reach.ts`). An
  update that asks for nothing more goes straight in, so an agent can change a plugin and
  install it again as it works. The plugin is turned on at once.

A newly enabled plugin turns its pages on in the sidebar.

## Checking a plugin

1. **Parse as one scope.** This catches a missing bracket and two scripts declaring the
   same name:
   `cat scripts/*.js > /tmp/all.js && node --check /tmp/all.js`. Concatenate the scripts
   in `main` order.
2. **Type-check against `cs.d.ts`.** Copy `docs/plugins/cs.d.ts` to `types/cs.d.ts` and add
   this `jsconfig.json`:

   ```json
   {
     "compilerOptions": { "checkJs": true, "noEmit": true, "target": "ES2022", "lib": ["ES2022", "WebWorker"], "types": [] },
     "include": ["scripts/**/*.js", "types/cs.d.ts"]
   }
   ```

   Then run `npx -p typescript tsc -p jsconfig.json`. This catches a misspelled `cs` call,
   a wrong argument and a name no script declares. The `WebWorker` lib gives the frame's
   globals (timers, `crypto`, `TextEncoder`) without the DOM's window globals, which a
   plugin's own names would collide with.
3. **Try it in the app.** Install the folder as a zip, turn it on, open its pages, and run
   each tool from a thread. Its failures show in Settings > Plugins. Install again after
   every change: the app runs the copy it installed, not your folder. Then:
   - **Look for a refusal.** A page that shows an error, or goes blank, refused a
     component, most often a Lucide name where a basic Icon name belongs (`EmptyState`'s
     `icon`). The plugin hears nothing of it, so look at each page and each state it can
     be in (empty, loading, full). See [the page catalog](page-catalog.md).
   - **Wait through a refresh.** Rest the pointer on something with a tooltip and let the
     plugin refresh with nothing new. Nothing should move, close or restart. If it does,
     see [Keeping a page steady](page-catalog.md#keeping-a-page-steady).
4. **Validate manifest changes.** Settings > Plugins refuses a bad manifest and says why.
