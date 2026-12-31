# client/src/main

The Electron main process. It holds the one engine connection every window
shares and does what a window cannot: start processes, touch the OS, serve
local files. State lives in the engine; nothing here outlives a quit.

The renderer reaches this folder only through `src/shared/bridge.ts`
(exposed by `src/preload/preload.ts` in a window, by `renderer/webBridge.ts`
over the gateway in a browser tab). A new main-process ability is a new
bridge entry, its handler here registered with `handle`/`on` from
`handlers.ts` (never `ipcMain` directly), and a rule in `gateway/policy.ts`
(`policy.test.ts` fails until it has one).

A handler gets a `Caller`, not an IPC event: `{kind: "window", sender}` for
an app window, `{kind: "tab", id, tell}` for a browser tab. Use
`windowOf(caller)` for the window (null for a tab) and `tell(caller, event)`
to answer only that caller. Anything that claims a window's role (outside
agents, the Browser, the menu bar, operator prompts) must refuse a tab.

## Files

- `main.ts`: entry point. Windows (the workspace and popped-out threads),
  the engine connection (`supervise` from `src/engine/engine.ts`), the IPC
  handlers behind the bridge.
- `engineUpgrade.ts`: keeps the running engine on this app's build; asks it
  to hand over in place, or restarts it once nothing runs. While an in-place
  upgrade waits it asks again every few seconds for `waitingOn`, and
  `update()` is what `main.ts` puts in the status as `update`: the bottom
  bar's engine segment and the tray show it, and their click is
  `updateEngineNow` (stop the agents' turns and update, asked first).
- `updates.ts`: electron-updater on the packaged channel's feed, and the
  sidebar foot's update arrow and dialog.
- `release_channel.ts`: the channel baked in at build time
  (`src/shared/release_channels.ts` lists them).
- `dataMove.ts`: moves an older stable build's data folder to the current one
  on first start.
- `contextMenu.ts`: `showContextMenu`, a right-click menu as a native popup
  (macOS app windows; `nativeMenusOn` in `src/shared/bridge.ts` decides, and
  `CS_DESKTOP_HTML_MENUS=1` keeps the page's menus for e2e). That is only
  whether a window can: the page asks for one only with Settings > Appearance
  > Menu style on macOS (`"system"`); the default, Themed, draws every menu on
  the page. The rows come
  from `ContextMenu` in `renderer/ui/Menu.tsx`, their icons as 32px PNGs
  (`renderer/ui/menuIcons.ts`) shown as 16pt @2x template images;
  `contextMenuItems.ts` checks the rows a page sent (an icon only as a small
  base64 PNG data URL).
- `webviewContextMenu.ts`: the native right-click menu on a Browser page
  (each `<webview>` is its own webContents), attached in `main.ts` as each is
  created; its rows are `webviewMenuItems.ts` (Back, Forward, Reload, Copy
  Page Address, Inspect Element, around the edit menu's text/link/image rows).
- `appearance.ts`: the OS's own menus, dialogs and title bars in the app's
  theme, not the system's. Each window's page reports its deck's dark flag
  (`nativeAppearance`) and `nativeTheme.themeSource` follows the window in
  front (`appearanceFollow.ts`); this also sets `prefers-color-scheme` for
  every page, the Browser's included.
- `menu.ts`, `titleBar.ts`, `tray.ts`: the menus, the per-OS title bar, the
  tray icon (the menu bar's on macOS, a template image from the design repo).
- `interfaceScale.ts`: Settings > Interface > Interface scale: the page's
  zoom, the window's least width at it, and whether macOS's traffic lights are
  the native ones (100%, full screen) or the page's (`shell/TrafficLights.tsx`).
- `notices.ts`: OS notifications, Dock badge and bounce for agent notices.
- `capture.ts`: the window screenshot (View > Capture screenshot).
- `diagnostics.ts`: the Settings > Diagnostics log file and its rotation.
- `editors.ts`: opening a checkout or file in VS Code, a JetBrains IDE, the
  file manager or a terminal.
- `promptStash.ts`: the drafts set aside from composers, in the data folder's
  `prompt-stash/`, the one thing kept here and not in the engine: they belong
  to this app's boxes, whichever computer a thread runs on. It never drops one
  unasked, and copies pasted files out of the temp folder.
- `editableFiles.ts`: the Explorer's read and save of a thread's text files,
  here or on a paired host. The folder comes from the engine, never the page.
- `checkoutText.ts`: the file rules under it: inside the checkout after links
  resolve, no `.git`, encoding and line endings kept, written only while the
  file is the one that was read.
- `unsavedEdits.ts`: which windows hold unsaved edits, asked before a window
  closes, the app quits or an update restarts it.
- `loginItem.ts`: opening the app at sign-in (Settings > Environments), which
  brings a shared computer back after a restart. The OS's own switch on macOS
  and Windows; on Linux the autostart launcher `autostartEntry.ts` words.
  Packaged builds only.
- `backgroundService.ts`: the engine alone started at sign-in, for
  automations (Settings > Agents): a systemd user unit, a launch agent or a
  Run entry per data folder. Off by default. Its state is read from the
  system, turning it off removes all of it, and a start points it at the
  engine this build ships before old copies are pruned. It never stops a
  running engine. See `docs/automations.md`.
- `nearbyPairing.ts`: finding sharing computers on the network (UDP) and
  pairing with one by matching six digits, with no code carried between them.
  `environmentManager.ts` holds the pairing under way and stores it only once
  the operator says the digits match. See `docs/environments.md`.
- `localFiles.ts`: serving and opening a file an agent showed in the chat
  (`show_in_chat`), from the chat's own `shown/` folder.
- `scratchPages.ts`: a loopback server for teammates' scratch folders.
- `pluginMedia.ts`: anonymous web requests for user plugins' media components.
- `registry.ts`: the bridge's handlers by channel, called by `ipcMain` and by
  the gateway alike; `handlers.ts` is the app's one registry and the caller
  helpers.

## gateway/

View > Open in Browser: the whole UI in the operator's browser, in any number
of tabs, on this process's one engine connection. Loopback only; not for LAN
or headless use.

- `gateway.ts`: started on the first open, stopped on quit. A per-run token
  and file key, the hello, each tab's calls through `policy.ts` then the
  registry, and `broadcast` (called by `send()` in `main.ts`) with output as
  binary frames. The port is kept in `<data>/gateway.json` so a tab's
  localStorage origin stays the same across runs.
- `server.ts`: the HTTP side. Checks Host on every request (DNS rebinding),
  serves only the renderer build (the shell holds no data, so the first load
  needs no token) and `cs-file:` under the file key, and accepts the
  WebSocket only with a loopback Origin and the token as a subprotocol.
- `security.ts`: the loopback bind, secrets and constant-time comparison,
  Host and Origin checks.
- `ws.ts`: a small RFC 6455 server (no dependency).
- `policy.ts`: what a tab may call. Every channel is run, answered with a
  quiet default, or refused.

`CS_DESKTOP_GATEWAY_FILE` makes Open in Browser write the address to that
file instead of opening a browser, for scripted checks.

## phone/

Settings > Phone: the operator's threads on their own
phone, over Tailscale Serve. Off by default. Not the gateway: a phone never
gets the bridge, only the eighty asks of `PHONE_VERBS` (`shared/phone.ts`).
See `docs/phone.md`.

- `phone.ts`: turning it on and off, the 60-second recheck, and the one
  `PhoneStatus` Settings draws.
- `server.ts`: the HTTP side, on 127.0.0.1 only. Checks Host against the
  tailnet address, refuses Funnel, checks Origin, JSON and the phone's cookie,
  and streams events from a POST. It answers nobody while the address is unknown.
- `policy.ts`: the allow-list. It rebuilds each ask from the fields it knows,
  and refuses one with any other field. Add nothing here that reaches
  "always allow", or a setting outside `PHONE_PREFS` (`shared/phone.ts`):
  how the thread list looks, and for the space of a thread it names, whether
  its agents ask before tools, what waits while the operator is away, whether
  they may ask questions, the diff's base and the agent new threads start on.
  A phone names a setting by that list's name and a value from it, never a
  settings key; no path, prompt, connection, secret or the phone access
  itself is ever one. A phone reads and types into
  a terminal only when it is one the engine lists for that thread now: a
  deck shell opened for it or one of its runs (`terms`, `term`,
  `termType`), named by a digest, and ends only such a one (`termEnd`).
  `termOpen` opens one more deck shell for the thread and takes the thread
  alone: the shell is this computer's and it starts in the thread's first
  checkout, so a phone names no command, folder or shell to start. What it
  types is the operator's own typing, and can do anything that shell can. A side question (`sideAsk`)
  is words alone. Pull requests are read, never reviewed or answered. A phone reads a
  folder and reads or saves a text file only inside a checkout the engine
  lists for that thread (`files`, `file`, `fileSave`): the repo by its
  digest, the path relative and held to the checkout after links resolve
  (`checkoutText.ts`), never `.git`, a save only over the version it read,
  and no new file, delete, rename or move. Work
  leaves a thread from a phone two ways. `confirm` is a yes or no to the
  push, merge, pull request, land or release card the engine itself put up,
  matched to the card's words. `gitDo` is one of `PHONE_GIT_OPS` (commit
  everything, fetch, a fast-forward pull, push) in a checkout the engine
  lists for that thread, named by the repo's digest: a phone never names a
  path, a branch, a remote or a file, and nothing it asks forces, discards or
  skips a hook. A phone picks a model or reasoning level only from those the
  agent lists, and moves a thread only to an agent installed here. It brings back only a thread the archive just listed, never
  deletes one, and a search answers only what was said in a thread it lists. A teammate
  is named by a digest the team list gave; a phone reads its chat, sends it
  words and stops its turn. It adds one to a project it names by digest,
  changes one or removes one (`mateSave`, `mateRemove`): a name, a role the
  engine lists or the job in the operator's words, a colour, a face of a
  face's own fields (`phoneFace`), what it may do and its style in words,
  whether its proposed threads start by themselves, and an installed agent,
  and nothing else of the record: never its folders. The operator chose to
  let a phone go further on four things, each an ask of its own: whether a
  teammate's chat asks before tools (`mateAccess`), that thread-start
  switch, its automations, and a refused trigger's source. It sets what a
  teammate's chat runs on from what the agent lists (`mateTune`), empties
  that chat (`mateClear`), and sends it pictures as a reply's. It answers the
  tool approval that chat showed with a yes or a no (`mateApprove`), and
  starts the thread a teammate proposed, on the repo and branch the proposal
  names with only the title and brief changed, or closes the card
  (`mateProposal`). It reads a teammate's Home (`mateHome`), pauses, resumes
  or runs now an automation that Home lists (`mateAuto`), dismisses a refused
  trigger (`mateRefused`), and reads, replaces or undoes its memory
  (`mateMemory`, `mateMemorySave`). It adds, changes or removes an automation
  (`mateAutoSave`, `mateAutoRemove`): a name, a prompt and a schedule, a cron
  line or one of the three events its own threads raise (`phoneWhen`), with
  every other automation kept as read. It never sets a watched path, a mod's
  trigger or a webhook as when one runs, and never reads a webhook's address
  or secret. Allowing a refused trigger (`mateRefused` with `allow`) adds
  that one source. "Always allow" on a tool stays off a phone. A file a teammate showed is read as a thread's
  is (`mateShown`), and its chat is moved between accounts as a thread is
  (`mateAccounts`, `mateAccount`). It reads each
  agent's accounts and moves a thread, or everything on the default, to one
  the engine lists as signed in (`accounts`, `account`), named by a digest:
  it never adds an account, signs one in or out, renames or removes one. Of
  the prompt stash it reads the words, sets words aside and takes one off
  (`stash`, `stashKeep`, `stashDrop`): never a file. It
  snoozes a thread only for one of `PHONE_SNOOZE_HOURS`, moves it only into a
  group its space has now, and never makes, renames or deletes a group.
- `computers.ts`, `onHost.ts`: the paired computers. A `Computer` holds one's
  connection and the threads it last listed; a phone names it by a digest
  (`environmentId`), never by the store's id. Every ask of a thread goes
  through that thread's own computer (`feed.ts`'s `found` and `far`): a remote
  thread's id, folder or path never reaches this computer's engine or disk,
  but for its id in the space's groups, which are kept here (`elsewhere`). A
  new verb asks the `engine` it is handed and reads no disk itself: a file
  there goes through `readHostText` and `saveHostText`, a shown one through
  `readShownFile`, a web app through `HostTunnels`, a picture through
  `sendToHost`. A terminal is known by its computer and id together
  (`screenKey`). Its words lose their paths (`pathless`) before a phone reads
  them. A confirm card its engine puts up names it, and a yes goes to it alone. One that is slow or
  away never holds up the list. `onHost.ts` readies a project there for a new
  thread: the space, its approval mode, then the clones.
- `feed.ts`: what phones see, on engine connections of its own (`link.ts`,
  which never starts an engine): one to this computer's, and a second one to
  each paired computer (`EnvironmentManager.linkHosts`), since an engine keeps
  one watch for each connection and thread. A phone names a project by a digest of its
  folder (`projectId`), never by a path, and a thread it starts is a plain
  chat on this computer's defaults. An approval's id carries a digest of the tool
  use, so a yes is only for what was on the phone's screen.
- `photos.ts`: pictures a phone sends with a reply. It takes bytes only, a
  JPEG or PNG by its first bytes, names the file itself under
  `<data>/phone/photos`, and a reply names a picture by the id it was given.
- `moves.ts`: a thread moved to another computer from a phone (`movePlan`,
  `moveThread`, `moveCancel`), run to its end on the app's own connections
  whether or not a phone is there. The steps are `shared/threadMove.ts`, which
  the window runs too: change them there, never here. The engine's `moving`
  mark keeps two moves off one thread, and it alone shows the push's card:
  nothing here answers one. A copy on the target is taken back only when the
  source is known not to have let go.
- `projects.ts`: a new project made from a phone (`projectNew`), on the app's
  own connection. The link is the one address a phone gives: `repoLink`
  (`policy.ts`) is stricter than the engine's check, so widen neither for the
  other's sake. The folder is picked here (`shared/newProject.ts`, as the
  window picks it). A clone is saved as a project only once its repo is there;
  a failed one takes away only an empty folder it made. Every word of git's or
  the engine's goes through `wordsForPhone`. Clones are told in `making`.
- `shown.ts`: a file an agent showed in its chat, for a phone's card. A phone
  names the message it was sent, never a path; only a file in a chat's own
  `shown/` folder is read, of a listed kind, up to 4 MB.
- `preview.ts`: a phone trying a web app a thread's run serves here. A door on
  127.0.0.1 behind a second Serve entry, made the first time one is asked for
  and taken away with phone access. A phone names a run of a thread, never an
  address or a port; the link it gets holds a ticket that works once, which
  becomes a cookie the page cannot read. Only loopback targets the engine's
  `runList` names for that thread, never this app's own ports, and not over
  the local network listener (a browser cannot be told its pin).
- `pairing.ts`, `phonesStore.ts`: the single-use code and the digits; the
  phones in `<data>/phone/phones.json`, as hashes of their keys.
- `tailscale.ts`: the `tailscale` command, only ever to read its status and to
  add or take away this app's own Serve entries (the phone server's, and the
  web apps' door's). Never `funnel`, `up` or `reset`.
- `lan.ts`: the second way in, for the phone app with no Tailscale (its own
  switch, off by default). This computer's self-signed certificate, whose
  SHA-256 the pairing link carries as the pin, and its one private address.
  `server.ts`'s `listenLan` is the only listener in this app off loopback: it
  binds that address alone (`assertPrivate`), over TLS, and serves no page.
  Never bind the wildcard, and never renew the certificate: phones hold its pin.

## browserDriver/

Agents driving the in-app Browser (`browser_*` tools) over the DevTools
Protocol.

- `serve.ts`: the door between a window's Browser page and the driver.
- `page.ts`: one page under CDP: console and network buffers, an isolated
  world for the driver's scripts.
- `driver.ts`: one agent action, as trusted CDP input.
- `scripts.ts`: the scripts run in the isolated world.
- `pick.ts`: the operator pointing at the page for the chat (an element, or
  a dragged box), with its picture. No agent action reaches it.
- `sizes.ts`: `browser_sizes`. The window opens the Browser's Sizes canvas
  and names each frame's page; this waits for each to load and screenshots
  each one at its own CSS size (clipped with `captureBeyondViewport`, since
  the canvas draws frames scaled down). While the canvas is up the other
  tools drive one frame: the first, or the one their `frame` names (picked
  in the window by `pickFrame`), and `serve.ts` names it back in `data.frame`.
- `buffers.ts`, `keys.ts`, `viewport.ts`, `activity.ts`: console/network
  buffers, key chords, viewport sizes (re-exported from
  `shared/viewport.ts`, which the renderer's Sizes canvas reads too), the
  "agent is driving" glow and Stop.

## voice/

Read-aloud (Kokoro or Piper voices; Settings > Voice > Speak with) and
dictation (Apple Speech on macOS 26+, or whisper.cpp; Settings > Voice >
Transcribe with). The processes run here; the window plays PCM, records the
microphone and takes the skip words out.

- `serve.ts`: the IPC side of voice.
- `synth.ts`: a warm `kokoro-synth` sidecar; one per engine, only one kept warm.
- `whisper.ts`: warm `whisper-server`s, falling back to `whisper-cli`.
- `appleSpeech.ts`: the `apple-speech` helper (`swift/apple-speech`), one
  process per take.
- `paths.ts`, `whisperDirs.ts`: where the runtimes, helpers and models are found.
- `downloads.ts`: model downloads with progress and size checks.
- `callService.ts`: the voice call (Settings > Voice > Voice call), off by
  default. It keeps the operator's choices in `<data>/voice/call-settings.json`
  (not an engine setting), installs on turning on, starts the LiveKit server,
  llama.cpp's server, a whisper-server and the agent (`voice/`) when a call
  begins, and kills them five minutes after the last call, on turning off and
  on quit. Every server binds loopback. With Answer with set to Claude it
  skips llama.cpp and hands the agent the operator's API key instead.
- `callKey.ts`: that key, encrypted with the OS keychain in
  `<data>/voice/claude-key`, and the ElevenLabs one beside it in
  `elevenlabs-key`. Never write either to a settings file or a log, and
  never send one back to a window: a window is only told that one is saved.
- `claudeSignIn.ts`: the other way to authorise Claude, Anthropic's `ant` CLI:
  it starts `ant auth login` and asks whether a sign-in is there. The token
  stays with `ant`; only the voice agent asks for it.
- `elevenLabs.ts`: with Speak with set to ElevenLabs (Hear with can be too, on the same key), the voices on the
  operator's account, asked for with their key. The speech itself is asked
  for by the voice agent.
- `callInstall.ts`: what an install fetches and from where. Every download
  is pinned to a version and a hash here (the agent's packages by its npm
  lockfile); add or bump one only with its hash, and never run an install
  script.
- `call.ts`: the room token, minted from this computer's own LiveKit key.

## Tests

`engineUpgrade.test.ts`, `backgroundService.test.ts` (on a stand-in
system), `registry.test.ts`, `gateway/server.test.ts` (the
token, Host, Origin and loopback checks against a real server),
`gateway/policy.test.ts`, `phone/*.test.ts` (pairing, expiry, revoke, Host
and Origin, the allow-list, the Serve entry), `contextMenuItems.test.ts` and
`voice/whisperDirs.test.ts`, run by `npm test`
in `client/`.
