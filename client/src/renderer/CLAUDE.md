# client/src/renderer

The React window. It asks the engine for everything through
`window.commandslate` (the bridge in `src/shared/bridge.ts`) and keeps nothing as truth.

- `store.ts`: the one store. Each slice is what the engine last said, reread
  when the engine says it moved, plus the actions that ask it for more.
- `l10n.ts`: every word the UI shows. New text goes here, a whole sentence
  per variant, never a literal in a component.
- `App.tsx`, `main.tsx`, `startApp.tsx`: the window's root; the entry point,
  which sets up the bridge and then loads `startApp.tsx` (the app) with a
  dynamic import. Keep that import dynamic (see `main.tsx`).
- `bridgeSetup.ts`, `webBridge.ts`: in a browser tab (View > Open in
  Browser) there is no preload, so `bridgeSetup.ts` (imported first) puts
  the web bridge on `window.commandslate`, carried over the gateway's
  WebSocket (`main/gateway/`). Hide a feature a tab can't have with
  `CAPABILITIES` from the store (`bridge.capabilities`). Keep a role only
  the workspace window may take (answering outside agents, prompts,
  background sweeps) behind `HOST_WINDOW`, never `!POPPED_WINDOW` alone.
  Load a `cs-file:` address through `bridge.localUrl`.
- `index.html`: the page, and the splash (the mark, centred) the workspace
  window opens on until `boot()` settles (`lib/splash.ts`).
- `styles/`: `tokens/` (the typed theme table behind every `--cs-*`
  variable: `names.ts` lists them, `themes.ts` holds the values),
  `tokens.css` (written from that table by `tool/tokens.mjs`; never edit it),
  `_mixins.scss` and `global.scss`.

## Folder shape

Each surface is a folder: the surface file at its top (`Chat.tsx`,
`Explorer.tsx`, ...), `_components/` with one small component per file and
its `.module.scss` beside it, and `_lib/` for what is not a component.
Stories sit beside their component as `*.stories.tsx`.

## Folders

- `ui/`: the shared parts (Button, IconButton, Dialog, Menu, Panel, Field,
  Select, Switch, Splitter, EmptyState, ...). Use one before writing a new
  one. Its CLAUDE.md lists them.
- `shell/`: the window's frame: the centre `View`, the bottom bar, the menu
  bar, a resizable panel's box, the thread and deck panel, popped windows,
  and macOS's traffic lights while the interface is scaled.
- `sidebar/`: the thread list, its rows, multi-select and drag-out. The
  operator's own thread groups in a space's list (`tgrp1`) are laid out by
  `listGroups.ts` (pinned, then the groups in order, then the ungrouped
  threads) and drawn by
  `_components/GroupFold.tsx`; with no group made, the list is drawn
  exactly as without them. A thread whose agent waits on background work it
  named, or left sub-agents at work, between turns (watch1) is working; what
  it only left running (a dev server) is the row's `leftUp`, a quiet
  terminal mark in the Agent state part and never working. The store reads every `threadList`
  row through `watchAsWorking` (`rowStatus.ts`, which also turns an older
  engine's `watching` status into working), so it spins, sorts and counts
  with the working, and its line says what it watches (`rowWord` with the
  row's `watching`) unless something waits on the operator.
  Snoozed and tidied threads (`shelf1`) leave the list for two folds at its
  foot (`_components/ShelfFold.tsx`): `shelves.ts` splits a space's threads
  by the marks on each group's top thread, before `spaceRows`, so what is
  away is in no row, count or Close idle. The engine decides what moves; the
  window only draws it. Times are worked out in `lib/snoozeTimes.ts` and sent
  as one moment.
- `thread/`: the centre panel on a thread.
- `chat/`: the timeline and composer, for a thread or a teammate. Its
  CLAUDE.md maps it.
- `deck/`: the panel beside the chat and its layout; `surfaces.ts` lists
  what it can hold.
- Deck surfaces: `explorer/`, `source-control/` (its CLAUDE.md maps it),
  `checks/` (CI, worded by `ci/`), `pull-requests/` (a thread's or a hub
  project's PRs/MRs, their checks and job logs; `review/` is the dialog that
  reviews one: the engine keeps its draft, `_lib/useReview.ts` saves to it, and
  only a click posts), `turn-diffs/`, `side/` (a thread's side
  chats, asked beside the conversation from the chat's own `Composer` and
  brought into it), `browser/` (one page per owner, or its Sizes canvas:
  `SizesView.tsx`, with the frame list, layout and pan/zoom maths in
  `_lib/sizes.ts` and navigation/scroll sync in `_lib/sync.ts`; the Effect
  test app it opens empty is `e2e/fixtures/sizes-app`, `npm run sizes-app`),
  `terminal/`, `sub-agents/` (the deck's Agents tab: every sub-agent of the
  thread's chat, and one's conversation in the chat's own `Timeline`), `background/` (the deck's Background
  tasks tab: every command and monitor the chat ran in the background, the running first with whether the
  agent waits on each, the finished under a fold; several running over the composer open it), `workflows/`, `plugins/` (user plugins' A2UI panels and their
  guards).
- Pages: `projects/` (where a thread begins), `team/` (with a teammate's
  filed tickets), `insights/`, `settings/` (its CLAUDE.md maps
  it). Issues is not here: it is the Issues plugin, installed like any other.
- Dialogs and pickers: `palette/` (command palette), `search/`,
  `workspaces/`, `agents/` (Claude Code project agents), `mcp/` (MCP
  servers), `open-in/`, `providers/` (model picker; harness facts come from
  the engine's `providers` answer).
- `phone/`: the phone page, a bundle of its own (`dist/phone`, built by
  `buildPhonePage` in `client/bundles.mjs` for iOS Safari 17.5 and Chrome 123)
  that `main/phone/` serves. It has no bridge and no store: import only what
  runs without them, and word it in `phoneWords`, not `l10n`, so the app's
  words stay out of it. An agent's text is untrusted: no raw HTML, no pictures.
- Bottom bar: `accounts/` (account switcher and per-thread account),
  `usage/` (plan usage bars), `resources/` (CPU and memory), `run/` (Run
  Tools).
- Background: `notices/` (agent notices to the OS and chips),
  `diagnostics/` (the local failure log), `voice/` (dictation,
  read-aloud and the voice call: `call.ts` joins the room on one thread and answers
  the voice agent's requests with the store's actions, `CallButton.tsx` is
  the Talk button in that thread's composer, shown only while the call is on in
  Settings, `CallSegment.tsx` is the bottom bar while a call is up, `CallBar.tsx` floats over the window while the operator is off the call's thread, and `callSetup.ts`
  is what Settings' `VoiceCallGroup` changes), `onboarding/` (first run).
- `lib/`: cross-cutting helpers: settings, themes and decks (`deck.ts`,
  `theme.ts`, `colour.ts`, `customThemes.ts`, `looks.ts`), keybindings,
  `useRead`, `steady` (structural sharing for rereads), paths and time.
- `test/dom.ts`: the happy-dom page component tests run on.
