# client/src/renderer/settings

Settings: a search bar, a rail of categories and the picked category's
section.

- `Settings.tsx`: the page and `CATEGORIES`. A category is one row there
  (its id, rail group, icon, section component, search words, and the app
  and space keys its Reset section puts back) plus a section in
  `_components/`. The page header shows the Space setting tag when the
  category holds any of the space's settings, and Reset section.
- `_components/SettingRow.tsx`: the pieces every section is built from.
  `SettingRow` (words left, control right) and `SettingBlock` (a wide
  control below its words) take `changed` and `onReset` for the dot and
  the quiet Reset. `SettingGroup` takes `workspace` to tag its settings as
  the space's, `flat` to drop the box round its rows in a dialog (Space
  settings), `compact` for short rows and `note` for a line under its
  heading. `SettingAdvanced` is the fold at the bottom of a section, or of a
  group's card with a `title` of its own.
  `SettingPart` is one part of a page made of several, and a deep-link
  target. `SettingsSearchContext` and `useSearchMark` mark each row a
  search hit or miss.
- `_components/PartsEditor.tsx`: the drag-and-arrow-key editor for a layout
  of parts on lines (`lib/partLayout.ts`), whose lines are added, removed and
  dragged by a handle too. An added line is stored once it holds a part.
  `ThreadRowsGroup`, `SubThreadRowsGroup` (any number of lines) and
  `TurnCardGroup` (three at most) are each a preview over one.
- `_lib/useSave.ts`: `useSave` stores app settings (`save` for one,
  `saveAll` for several in one write) and keeps the engine's refusal to show
  beside them. `useDefaultOf(save)` gives a row its `changed` and `onReset`.
  App settings and their defaults are in `lib/settingValues.ts` (store-free,
  so tests load it; `lib/settings.ts` re-exports it with the hooks). The
  engine keeps them in `settings.json`, and `rust/engine/src/settings.rs`
  lists the keys it accepts.
- `_lib/useWorkspaceSettings.ts`: the open space's own settings, with
  `defaultOf(key)` for a row's dot and Reset.
- `_lib/model.ts`: what is changed (`changedAppKeys`, `workspaceChanged`
  over `WORKSPACE_DEFAULTS`), what a reset writes (`resetValues`: each key
  cleared to null, so nothing default is stored), where a deep link lands
  (`settingsTarget`, `PAGE_ALIASES`), search matching, and the space's
  default agent (`spaceDefaultsOf`, `spaceAgent`, `spaceTuning`: the
  `default_*` keys as a pick, null when unset or not installed). Tested in
  `model.test.ts`. The default agent is edited in the Space settings
  dialog (`workspaces/WorkspaceSettingsDialog.tsx`), not on a Settings
  page; the store keeps it per space (`spaceDefaults`), and
  `providers/providers.ts`'s `useSpaceTuning` is how a start reads it.
- `_lib/thirdParty.ts`: the credits Settings > About shows.

## Categories and sections (`_components/`)

- Workbench: General (named Interface; `GeneralSection`:
  `AppearanceSection`), Sidebar (`SidebarSection`: the views with a row,
  then `ThreadRowsGroup` and `SubThreadRowsGroup`, each a preview beside its
  pickers with the parts editor folded under them), Notifications
  (`NotificationsSection`), Chat
  (`ChatSection` with `TurnCardGroup` and `ChatDiffsGroup`), Terminal (font
  and cursor, then the runs agents start), Keyboard, Voice (Kokoro, or the
  read-aloud engine under Advanced off macOS; then `VoiceCallGroup`, the
  voice call's switch, install progress, model, voice and port, which the
  main process keeps, so its rows have no Reset).
- Agents and tools: Agents (`AgentsSection`: how agents work, then
  `ThreadsSection` and `PermissionsSection` as parts, claude.ai connectors
  under Advanced; `PromptSetting` for the prompts), Git (Writing first:
  `WriterPicker` tiles for who writes commit messages and pull request
  text; sync under Advanced), Local models (`LocalModelsSection`: the
  models Ollama runs for Slate: installed, downloading, suggested),
  Environments (`EnvironmentsSection`: targets, this computer as a target, then
  `PhoneGroup`, which keeps no app setting: `main/phone/` holds its state),
  Providers (`ProvidersSection`: `IntegrationsSection` and
  `AcpAgentsGroup` (acpa1: agents added by their command, checked before
  they are kept)), Connections (`ConnectionsSection`: `GitHostsSection` and `OutsideAgentsSection` as parts; `PerComputer`
  puts the paired computer picker over it and over Local models; the agent CLI updater heads `IntegrationsSection`; `GitHostsSection`
  is a card for git (install, then name and email) and one per host CLI
  with its install and sign-in steps and Check now), Plugins (`PluginsSection`: plugins are called plugins
  wherever the operator reads it; the code keeps "plugin").
- Help: Privacy & Diagnostics (`PrivacySection`: screen sharing, then
  `DiagnosticsSection`, with the event log under Advanced), About (updates
  and notices).

## Conventions

- A setting earns a row only if a person can say what it does for them and
  has a reason to change it; otherwise the app picks the value. Few people
  change it: it goes in the section's `SettingAdvanced`, at the bottom.
- Words are outcome first and short; a warning is one sentence.
- Every row that can differ from a default passes `changed` and `onReset`
  (`useDefaultOf` or `workspace.defaultOf`), and its keys go in its
  category's `appKeys` or `workspaceKeys` for Reset section.
- A group of the space's settings is `<SettingGroup workspace>`.
- Search shows each matching category's section under a heading. Rows mark
  themselves hit or miss from the category name, group title, name, about
  and `words`; `Settings.module.scss` hides the misses (and groups, parts
  and folds left empty) once any row of that category hits, and Advanced
  opens. A category's `words` must hold every row's name, or a search for a
  row will not find its page.
- Deep links are `<page>` or `<page>#<part>` (`showSettings(true,
  "privacy#diagnostics")`); an id that names no category goes in
  `PAGE_ALIASES`.

A new setting needs its default in `lib/settingValues.ts`, its key in the
engine's `settings.rs`, its words in `l10n.ts`, a `SettingRow` with its
reset in its section, and its key in its category's reset keys.
