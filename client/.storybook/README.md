# Storybook for the desktop renderer

```sh
npm run storybook          # dev server on 127.0.0.1, first free port from 6006
npm run build-storybook    # static build in storybook-static/ (ignored by git)
npm run check-stories      # type-checks .storybook/ and every story
```

Stories live beside their component as `*.stories.tsx` under
`src/renderer/`. `npm run check` (the app's type check) skips them and
`build.mjs` never bundles them; `check-stories` covers them.

`main.ts` builds with the renderer's own Vite pieces from `bundles.mjs`, so
`lucide-react` draws in the picked icon pack, CSS module classes read
`File_class`, and `file-types/*.svg` resolves as in the app.

## Theme

The toolbar's **Theme** and **Vision** set `data-theme` and `data-vision`
on `<html>`, as `App.tsx` does from `useDeck()`. **Light and dark, side by
side** draws the story twice, in `light` and `carbon` (the dark Default).
A story can pin one with `globals: { theme: "light" }`. Dialogs and menus
portal to `<body>`, so side by side they wear the page's theme (`carbon`).

The toolbar also writes the store's settings, so a component that reads the
theme from the store (Settings > Appearance, `ProviderLogo`) follows it:
Light and Carbon set `themeMode` with no `themeId`, any other theme pins
`themeId`, and Vision sets `colorVision`. A story that seeds `themeId`,
`themeMode` or `colorVision` owns that setting and the toolbar leaves it.
The store is one for the page, so side by side it holds Carbon and the
light half's store readers draw their dark look.

## Text

Show the app's words: import `l10n` from `src/renderer/l10n.ts` for any text
the component would show (`l10n.create`, `l10n.newThreadIn("api")`). Sample
data (repo names, paths, messages) is neutral: `/Users/sample/...`,
`acme-api`.

## Mocks

There is no engine and no main process. Import from
`.storybook/mocks/index.ts` and give a story its mocks with `mocked()`:

```tsx
import type { Meta, StoryObj } from "@storybook/react-vite";
import { mocked } from "../../../.storybook/mocks/index.ts";

export const WithANotice: StoryObj<typeof meta> = {
  parameters: mocked({
    // The store, before the story mounts.
    store: { notice: { tone: "warning", lines: ["Sample line"], n: 1 } },
    // What the engine answers, by request type.
    bridge: {
      ask: {
        workspacesRoot: () => ({ type: "workspacesRoot", root: "/Users/sample/Workspaces", custom: false, exists: true, folders: [] }),
      },
    },
  }),
};
```

### The store (`parameters.store`)

- Before each story the preview puts the store back to how it starts, then
  writes the seed over it. A seed is a `Partial<State>` (see `State` in
  `src/renderer/store.ts`) or a function of the fresh state:
  `store: (s) => ({ settings: { ...s.settings, themeMode: "light" } })`.
- Seeds on the meta and on the story merge the way Storybook merges
  parameters: plain objects deeply, arrays and functions replaced whole.
- The store is not changed for Storybook: the seed is written into the
  object `getState()` returns. Its actions (`selectThread`, `showView`, ...)
  work as in the app and ask the bridge for whatever they need.
- To change the state after the story is on screen (a play function, a
  button in a `render`), call `updateStore(patch)`; it re-renders whatever
  reads the store.
- Module state outside `State` (kept decks, timers, the notice center)
  is not reset between stories.

### The bridge (`parameters.bridge`)

`window.commandslate` is `mocks/bridge.ts`, typed against `Bridge` in
`src/shared/bridge.ts`. Every call shows in the Actions panel as `bridge`.

- `ask`: answers engine requests by `type`. A handler gets the request and
  returns a reply (sent as `{ ok: true, reply }`), a whole `Answer` (for a
  refusal: `{ ok: false, reason: "..." }`), or `undefined`. A request with
  no handler never settles, so the component stays as it is while it waits.
- `methods`: replaces any other bridge method, e.g.
  `methods: { openInApps: async () => [{ id: "code", label: "VS Code", kind: "editor" }] }`.
- By default `status()` is ready, `machine()` is a sample Mac, pickers
  return nothing, voice and dictation are unavailable, and downloads never
  finish.
- `emitBridgeEvent(event)` sends a `BridgeEvent` to every `onEvent`
  listener, as the main process would (`whisperLoading`, `appFocus`, ...).

`mocks/install.ts` sets the bridge before anything from `src/renderer`
loads: the store and the voice modules read it once, at import. Keep it
the preview's first import.

## Shared samples and helpers

Reach for these before writing a story's own data. Each file's head says
what it holds.

- `mocks/sampleBoard.ts`: one workspace of three repos with threads,
  sessions, checkouts, usage and resources, for the shell, terminal and
  search stories (`feedTerminals`, `echoInput`, `sampleThreadWork`).
- `mocks/settingsEngine.tsx`: an engine that keeps the app's and a
  workspace's settings as a story changes them (`appSettingsAsks`,
  `workspaceSettingsAsks`), `SETTINGS_STATUS`, `statusWith` and the
  `settingsColumn` decorator.
- `mocks/mcpSamples.ts`: MCP servers and catalogue tiles, and `mcpAsks`,
  which keeps a workspace's servers as a story edits them.
- `samples/hub.tsx`: the Projects hub, the model picker and first run
  (`hubStore`, `SAMPLE_PROVIDERS`, `windowFrame`).
- `samples/sidebar.tsx`: the thread list, the workspace switcher and the
  team, with a thread in every state the list tells apart (`sidebarStore`,
  `inThreadList`).
- `samples/deck.tsx`: a thread on two repos and the deck's surfaces
  (`threadStore`, `threadWork`, `deckFrame`, `deckStrip`, `attachTerminal`).
- `samples/git.ts`: Source Control's status, history, branches, diffs, ship
  plans and worktrees (`gitRead`, `gitWritten`, `shipPlan` and the refusals).
- `samples/chatTimeline.ts`, `samples/subAgents.tsx`, `fixtures/chat.ts`,
  `fixtures/turns.ts`, `fixtures/usage.ts`: chat turns, sub-agents, turn
  diffs and plan usage.
- `samples/plugins.tsx`: user plugins as an agent writes them (`SAMPLE_PLUGINS`,
  `pluginStore`), `pluginAsks`, which keeps the list as a story switches and
  deletes, the `withPluginList` decorator that reads it, and `PluginSurface`, a
  strict deck-catalog surface for one layout.
- `samples/looks.tsx`: saved themes (`SAVED_THEMES`, `looksAsks`) and
  `withLooks`, which reads them and wears the store's theme as App does. It
  needs `look1` in the store's status.
- `fixtures/play.ts`: `clickFirst(selector)`, a play that waits for the
  first match in the story and clicks it, and `clickInPage(selector)`, the
  same on the whole page for menus and dialogs drawn on `<body>`.

The plugins and looks modules keep what they read beside the store, so in the
dev server it carries from one story to the next until the page reloads.
