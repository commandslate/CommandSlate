# client

The CommandSlate desktop app on Electron and React. It is a client of
`cs-engine` and nothing else: it reads no CommandSlate file and runs no git
or agent itself.

- `src/main/main.ts` is the main process. It holds one engine connection
  through the Effect client in `src/engine/engine.ts` (`supervise`
  connects, starts the engine detached when none answers on the data root,
  and reconnects), and answers the renderer over IPC.
- `src/shared/bridge.ts` is the whole door between the two: `ask` (one
  engine request, typed by the wire), `input` (bytes into a session) and the
  events the engine pushes.
- `src/renderer/store.ts` is the renderer's one store: what the engine last
  said, reread when the engine says it moved.
- `src/renderer/ui/` are the shared parts every surface is built from:
  `Button`, `IconButton`, `Field`, `Dialog`, `Menu`, `Panel`, `EmptyState`,
  `Count`, `Dot`, `Eyebrow`, `Splitter` and the small text parts in `Text`.
  Reach for one before writing a new button or dialog.
- The surfaces sit in a folder each:
  `shell/` (the centre `View`, the bottom bar, a resizable panel's box),
  `sidebar/` (the thread list), `projects/` (the hub a thread starts
  from), `chat/`, `thread/`, `team/`, `deck/`,
  `explorer/`, `source-control/`, `turn-diffs/`, `browser/`, `terminal/`,
  `workspaces/`, `onboarding/`, `resources/` and `providers/`. A `ui/Menu` draws on the window through a
  portal, so a menu or a popover lies over the thread list and the deck
  rather than being clipped by its own panel. `providers/` names no harness: names, models, reasoning
  levels and extras come from the engine's `providers` answer, so a provider
  added in `rust/engine/src/providers/` shows up here unchanged (its mark is
  an SVG in `assets/branding/providers/`).
- `chat/` is laid out to be styled by hand. `Chat.tsx` is the surface;
  `_components/` holds one small file per part with its stylesheet beside it
  (`Timeline`, `UserMessage`, `AssistantMessage`, `Markdown`, `CodeBlock`,
  `WorkLog`, `ToolStep`, `ThinkingStep`, `Composer`, `FindBar`
  and the rest); `_lib/` holds what is not a component (grouping messages
  into a timeline, find, drafts). `Timeline`'s `Item` switch is the
  whole map from a message kind to its component. Every surface folder
  follows the same shape: the surface file, `_components/`, `_lib/`.
- `deck/` is the panel beside the chat. Its layout is data
  (`deck/_lib/layout.ts`: groups stacked top to bottom, each a strip of
  tabs), changed only by that file's pure moves and saved by the store.
  `deck/surfaces.ts` is the one list of what can open there; a new surface
  is a row in it and a folder of its own. A surface knows nothing of the
  deck: it is a component that fills the box it is given.
- What more than one surface draws lives in `ui/` (`Code`, `DiffBlock`,
  `ChangeCount`, `CopyButton`) and what more than one reads in `lib/`
  (`useRead`, `time`). A surface never imports from another surface.
- A CSS module class is named `<File>_<class>` in the built page
  (`UserMessage_bubble`), so DevTools says which stylesheet to open. Two
  stylesheets must therefore not share a file name.
  `App.tsx` lays them out.
- **One component, one stylesheet.** Each component imports its own
  `Name.module.scss` beside it, so a class name belongs to that component
  alone and cannot leak. There is no shared stylesheet to add to:
  `styles/global.scss` holds only the page reset, and `styles/_mixins.scss`
  the few rules more than one module needs (`truncate`, `mono`, `row`,
  `scroll-y`, `bar`). A value that changes at run time (a panel's size, a
  teammate's hue) is the only thing set inline.
- A scripted check finds a part by `data-*` (`data-action`, `data-step`,
  `data-thread`), a `title` or a role, never by class: module class names
  are hashed.
- `src/renderer/styles/tokens/themes.ts` holds every theme's colours and the
  spacing, radius and type steps; `tool/tokens.mjs` writes
  `src/renderer/styles/tokens.css` from it. The modules use only its
  variables.
- `src/renderer/l10n.ts` holds every word the UI shows.

```sh
npm install
node node_modules/electron/install.js   # when npm skipped Electron's install script
node node_modules/esbuild/install.js    # and esbuild's (npm 11 skips both unless allowed)
npm run check
npm start                               # builds, then opens the window
npm run dev                             # the window with hot reload
```

On Linux where the kernel keeps user namespaces from unprivileged apps
(Ubuntu 23.10 and later), Chromium's sandbox needs
`node_modules/electron/dist/chrome-sandbox` owned by root with mode 4755.
Until it is, `npm start` and `npm run dev` start Electron with
`--no-sandbox` and print the two commands that restore it
(`devElectronArgs` in `devApp.mjs`).

`npm run dev` serves the renderer from Vite, so a saved component or
stylesheet shows in the open window with its state kept. A change under
`src/main/` or `src/preload/` needs the command run again.

It uses the app's data root (`COMMANDSLATE_DATA_DIR` overrides it) and the
engine from `CS_ENGINE`, else `rust/engine/target/{release,debug}`. A
refusal from the engine (`threadsBusy`, `chatUnavailable`) is shown as the
engine words it.

`CS_DESKTOP_SCREENSHOT=<png>` saves a picture of the window and quits, after
running `CS_DESKTOP_DRIVE` (JavaScript) in the page: how a change here is
checked against a scratch data root. `CS_DESKTOP_HANDSFREE=1` opens the
window unfocused, see-through and out of the Dock, for scripted runs that
must not take the Mac from the person at it.

## End-to-end thread suite

```sh
npm run e2e          # builds, then drives the real app through e2e/specs/threads.spec.ts
npm run e2e:report   # the Playwright report: every step's picture, the videos, failure traces
```

Playwright opens the built app in Electron on a scratch data root under the
system temp folder, with the debug `cs-engine` (`CS_ENGINE` overrides it), and
drives it as a person would: onboarding to a space with a new project, a
thread from the idea box answered by a real agent, a follow-up turn that edits
a file in the thread's worktree, the thread's deck (all six tabs listed from
the start with their badges, the tab menu, Reopen, the Terminal's empty state,
and every tab closed leaving the deck open on its own), rename / pin / archive in the thread list,
one sub-agent, an orchestrator with one sub-thread that reports back, and a
restart of the app and the engine that must bring every thread and transcript
back. No scenario runs more than one agent plus one sub-agent or one
sub-thread. Every brief asks for a sum, so a reply holding it is the agent's
own work, not an echo of the request.

- Agents run on the operator's own Claude Code sign-in, on Haiku
  (`CS_E2E_MODEL` names another from the model menu). A run costs a few cents
  and takes about ten minutes; `CS_E2E_TURN_S` is how long one turn may take.
- The scratch `settings.json` points the workspaces and worktrees roots into
  scratch, and the launch drops the `COMMANDSLATE_*` and Claude Code session
  variables of whatever started it, so nothing reaches the operator's
  `~/Developer/Workspaces`, `~/.cs/wt` or a live CommandSlate. The last step
  checks `~/.cs/wt` for strays.
- `e2e/.out/storyboard.html` lays every step's picture out in order, by
  scenario. Two screens that depend on nothing but the app are held to
  baselines in `e2e/specs/__screenshots__/<platform>/`; after a deliberate
  change, `npm run e2e -- -u` rewrites them.
- Never run from CI: it spends agent turns and opens a window.

`npm run e2e -- outside-agents` runs `e2e/specs/outside-agents.spec.ts` alone:
the outside agents loop over the real outside MCP endpoint, as Claude Code or
Codex would drive it. It mints tokens on the engine's socket and calls the
`cs_*` tools over HTTP. Its steps: read the project, read the team, a read-only
agent refused, a real Scoper turn on Haiku (`CS_E2E_SCOPER_MODEL`) whose reply
and proposal come back to the asker and leave nothing on the operator's desk,
propose-only refusing `cs_thread_start`, the proposal started once autonomy is
start, the running budget refusing a second, `cs_watch` on the thread, and
Settings > Outside agents with the guardrails and Stop all. It takes about two
minutes.

## Agent-free run

```sh
npm run e2e:shell    # builds, then drives the real app through e2e/shell/shell.spec.ts
```

The same harness and scratch data root, with stand-in `claude`, `gh` and
`glab` scripts first on `PATH` and a `SHELL` that reads no profile (the engine
asks the login shell for its `PATH`, which would put the operator's real CLIs
ahead of them). The stand-in agent never starts, so no turn is spent; the
stand-in hosts answer from files, so nothing is fetched. It covers onboarding
to a project, a thread made and cut without its agent, the deck's Pull
requests (unpushed, a failing request, its log, a signed-out host, a host
that fails), the hub's Pull requests, rename / pin / archive, and a restart.
About four minutes after the build. It is local only, not in CI: the
`run-app-tests` skill (`.claude/skills/run-app-tests/`) runs it where the
operator can watch. In a Linux container, run it under `xvfb` with
`CS_E2E_NO_SANDBOX=1`.

## Measurement run

```sh
npm run perf                                  # builds, then measures the real app: e2e/perf/perf.spec.ts
CS_PERF_LABEL=after npm run perf              # the same, kept under another name
npm run perf:compare -- baseline after        # two runs side by side
CS_PERF_TURN=0 npm run perf                   # the resting new thread page only: no agent turn
```

Where the window's time goes. The same harness and scratch data root, one
thread and one real Claude Code turn on Haiku, measured in each state a
person leaves it in: at rest on the new thread page, as the turn starts,
working while the agent waits on a tool, working until a long answer lands,
and at rest on the finished thread. A state that holds still is watched
plain, then again with a Chromium trace and a CPU profile on.

- `e2e/.out/perf/<label>/report.md` is the page to read: a table of each
  process's CPU (the window, the GPU process, the main process and the
  engine, as a share of one core), React commits per second and long tasks,
  then per state which components rendered and what made each (the props
  that changed, and for a list how much of it was new), which endless
  animations were running, which animations Chromium kept on the main thread
  and why, how many frames were drawn and how many the main thread was asked
  for, where each thread's time went, and the JavaScript functions that took
  the most. `report.json` is the
  same as data, and each traced state leaves a `.trace.json` (open it in
  Perfetto or `chrome://tracing`) and a `.cpuprofile` (DevTools > Performance).
- Compare CPU on the plain rows: the trace and the profiler cost CPU of their
  own. Take two runs a side before believing a small difference; the agent's
  answer is never the same twice.
- The build keeps names (`node build.mjs --keep-names`) so components and
  functions read as written. `npm run build` after it puts the shipped
  bundle back.
- It uses the release engine when one is built (`cargo build --release` in
  `rust/engine`), else the debug one, whose own CPU reads several times
  higher. `CS_ENGINE` names another.
- The window must stay in front and uncovered, on a display at its usual
  refresh rate: a hidden window draws nothing, and the report marks a state
  it was not visible for. Leave the machine alone while it runs.
- Local only, never in CI: it spends one agent turn, opens a window, and a
  shared runner's CPU says nothing. About three minutes after the build.

## Stories run

```sh
npm run test-stories   # builds Storybook, then plays every story that has a play function
```

`e2e/stories/stories.spec.ts` opens each story with a `play` function from the
built Storybook's index in headless Chromium and fails it when rendering or
the play function throws: a step that could not find its button, an `expect`
that did not hold. Stories that only draw are not run. A story opts out with
`tags: ["!test"]`. `e2e/stories/known-failures.json` lists the stories that
were already failing when the run was added; each must still fail, so the list
only shrinks: fix the story, then take its line out. It needs Playwright's
Chromium (`npx playwright install chromium`). It is local only: CI does not
run it, as most play functions only click into a state and assert nothing.

## Website stills

```sh
npm run stills       # builds, then takes the website's product stills
```

The website's three product pictures, taken the same way as the thread suite
(`e2e/stills/website.spec.ts`, on the harness's scratch data root): a small
demo repo and three threads working at once, with real tokens on Sonnet
(`CS_STILLS_MODEL` names another; `CS_STILLS_TURN_S` bounds a turn, 900 by
default), on the Default theme in dark (`STILLS_LOOK` in e2e/harness.ts) with no backdrop and the
One line thread rows (`STILLS_ROWS`; the staged stills' samples pin the same, `STILLS_SETTINGS` in .storybook/samples/stage.ts), and the sidebar's Team row (`STILLS_SIDEBAR`),
as every stills spec has them; the space's Scoper scopes one idea on Haiku, so
it sits under Team with its proposal. The demo repo is
`orrery` (`e2e/stills/demo.ts`, shared by all three specs): a launch-window
library, circular orbits and Hohmann transfers. `hero.png`: the agent draws
the 2026 Earth to Mars window as a mission map, a page it serves on its thread's own port and opens in the Browser; the
still splits the deck to show it over Turn diffs. `coordinate.png`: an orchestrator starts three sub-threads on
Haiku and merges their branches, shown in Source Control's graph.
`workflows.png`: a workflow of three reviewers and a verifier, beside its run
in the Workflows tab. So the sidebar reads as a working day, two more small
repos sit beside the demo one, three quick threads on Haiku fill out Recent and
Needs you, the workflow's thread is pinned, and one more thread is started just
before the stills so it is still Working in them. Content creator mode is on
and the demo repos have their own git author, so no email or name is in a
picture.

It runs handsfree: `CS_DESKTOP_HANDSFREE=1` draws the window see-through,
lets clicks through it, keeps it out of the Dock and never focuses it, so the
Mac stays the person's while it runs. The pictures are the window's own
(`capturePage`), with the traffic lights drawn in where macOS puts them. It
writes `hero.png`, `coordinate.png` and `workflows.png` to
`e2e/.out/stills/`; copy them into the website's `src/assets/shots/en/dark/`.
Never run from CI, for the same reasons as the suite.

### Spaces stills

```sh
npx playwright test -c e2e/stills/playwright.config.ts spaces   # after npm run build
```

`e2e/stills/spaces.spec.ts` takes three more, on the Default theme in dark: five
spaces of two to four repos each are seeded in `~/Spaces` (the run stops if
that folder already exists, and removes it when done), each repo with a
fortnight of history by invented authors (feature branches merged back, tags,
open branches, edits left uncommitted), and each space opened through the
app's own New space palette. Each space has a logo of its own
(`.storybook/samples/projectIcons.ts`, shared with the staged stills), which
the app finds in its first repo. `spaces.png`: the Projects hub, every space a tile
on the sidebar's rail, and one space's right-click menu open. `picker.png`: New space asking where
the space's repos come from.
`hub.png`: the hub with mission-control's Source Control beside it, the graph
open. `themes.png`: Settings > General at its Theme group, every theme's light
and dark halves and the scenes. Seventeen short threads on Haiku, two to five in every space, give the hub its
thread counts and every section of the sidebar its rows; `CS_STILLS_THREADS=0`
leaves them out and the run spends no tokens. A few minutes with them, about
30 seconds without.

### Staged stills

```sh
npm run stills:staged   # builds Storybook, then takes the staged stills
```

`e2e/stills/staged.spec.ts` takes three more with no engine and no agent, so
they cost no tokens and come out the same every run: the whole window (`App`)
drawn in Storybook by `src/renderer/Stage.stories.tsx` from
`.storybook/samples/stage.ts`. One space, Northwind, of six repos (infra,
billing-api, notify-worker, gateway, web-app, mobile-app), and a thread that
brings all six in line with a config guideline: it plans a checklist, edits
each repo, opens six pull requests, fixes the one whose checks fail and merges
them in order. `six-repos-checks.png`: five PRs green and web-app's e2e
failing, the agent reading its log. `six-repos-merging.png`: three merged,
gateway going in, web-app's checks running again. `six-repos-landed.png`: all
six merged and every box ticked. The spec opens the chat's newest stretch of
work, where the checklist is, and folds the pull requests it does not show
open. `CS_STAGE_URL` points it at a running Storybook instead of the build.
Same size and traffic lights as the other stills, written to
`e2e/.out/stills/`; copy them into the website's `src/assets/shots/en/dark/`.
A new staged scene is a story in `Stage.stories.tsx` and a line in the spec's
`SCENES`.

### Shipping stills and film

```sh
npm run stills:ship     # builds Storybook, then takes the stills and the film (about two minutes)
```

`e2e/stills/ship.spec.ts` stages Push guard and Auto-push + merge (ship1) the
same way, from `.storybook/samples/ship.ts` through `src/renderer/Ship.stories.tsx`.
Northwind's thread putting invoice PDFs in the customer's locale has its work
committed in billing-api and web-app, and the operator asks it to push, get the
checks green, deal with any review and merge in order. The flow is a list of
moments: a still is one drawn at rest, and the `Flow` story plays them on a
clock, firing the real toasts (`threadShipped`) as the engine would. `ship-modes.png`: the chip's menu
on Auto-push + merge. `ship-review.png`: Maya's change request open in the deck
while the thread fixes it. `ship-merged.png`: both merged with no card and the
Merged toast. `ship-live.png`: the summary.
`ship-guard.png`: the same thread on Push guard, its push on the card.

The film (`ship-flow.mp4`, H.264, and `ship-flow.webm`, VP9, 1920 x 1200, with
`ship-flow-poster.jpg`) is the Flow story recorded with Chrome's screencast at
2x and encoded by `ffmpeg`, which must be on PATH. A drawn pointer types the
ask into the composer. Copy the stills into the website's
`src/assets/shots/en/dark/` and the film into its `public/media/`, bumping the
version in the file names (`ship-flow-v<N>.*`).

## Storybook

```sh
npm run storybook          # dev server on 127.0.0.1, first free port from 6006
npm run build-storybook    # static build in storybook-static/
npm run check-stories      # type-checks .storybook/ and every story
```

A story sits beside its component as `src/renderer/**/*.stories.tsx`;
`npm run check` and `build.mjs` skip them. There is no engine and no main
process: a story gives its own with `mocked({ store, bridge })` from
`.storybook/mocks/index.ts`, where `store` is a `Partial<State>` written over
a fresh store before the story mounts and `bridge.ask` answers engine
requests by `type`. After mount, `updateStore(patch)` changes the store and
`emitBridgeEvent(event)` pushes an event as the main process would. Shared
sample data and decorators (a thread, a deck, git, plugins, saved themes) are in
`.storybook/samples/`. Every new `ui/` component, and every new state of one,
gets a story. `.storybook/README.md` has the rest.

## What the app does

Each surface and the engine requests it uses:

| Surface | What works | Engine |
| --- | --- | --- |
| Workspace switcher | lists and switches workspaces; new workspace, rename, folders, remove | `workspaces`, `createWorkspace`, `updateWorkspace`, `removeWorkspace` |
| First run | the "Before you start" screen on macOS (notifications, local network, repos folder), then the first workspace | `permissions`, `settlePermissions` |
| Thread list | the groups as the app has them (Needs you, Working with its six-second hold, In review, Pinned, Recent, With changes, Idle), an orchestrator's sub-threads one line each under it, the waiting light, each row's status word (questions, needs you, PR/MR merged, conflicts, behind base, PR/MR open, ready, merged, time worked; a PR/MR word opens it), its diff count, ticket and model, the CI dot by the title, and the hover card's checks per repo (ten shown, each with its state and duration, opening its page), all from the engine over `gh` and `glab`; rename, archive; New thread opens the Projects hub. The space rail at its left edge has a tile for the threads with no project, one for every space (its working light, and what waits on you there) and New project; the list shows the space on screen alone. A click on a tile opens it, as do Cmd+1 to 9 and Cmd+Left/Right (Ctrl off macOS); a right-click gives the space's menu, a drag reorders the spaces, and a thread let go on a tile moves there. The operator's own thread groups: New group under New thread (the Threads bar's right-click and the space's menu) names one on the spot; each is a fold under the pinned threads, in the operator's order, with its count and, folded, what is working and what waits on you; drag a thread onto a group to move it in, onto the place above the ungrouped threads to take it out, and a group's bar to reorder; its right-click renames, moves, archives all its threads (asked first) or deletes it (its threads go back to the list). Saved per space by the engine; with none made, the list is as before | `threads`, `threadList` (`tlist1`, `ci1`), `renameThread`, `archiveThread`, `watchThreads`, `threadGroups`, `createThreadGroup`, `renameThreadGroup`, `deleteThreadGroup`, `moveThreadGroup`, `setThreadGroup` (`tgrp1`) |
| Projects hub | the idea box (`@` lists the workspace's folders; a picked one is drawn as a folder tag in the text and becomes a repo chip, and an `@name` no folder has offers to create it as a new project; the tags are the thread's repos, untagged it starts on no project; Worktree or Local once tagged; Coordinate; the model pick; Start), New project (a folder made, or a repo cloned, then git initialised, linked and tagged in the box), Fetch all, Configure workspace folders, and a row per folder with its last activity that starts a thread on that folder alone. Start makes the thread, puts the repos on it and sends the request as its first turn. The thread is named by the quick model: at once when the name comes within three seconds, its kind (feature, hotfix, chore, docs, refactor) then prefixing the branch, else under the request's first line and retitled when it does | `nameThread`, `createThread`, `createFolder`, `cloneRepo`, `initRepos`, `syncRemote`, `addRepoToThread`, `setThreadTuning`, `chatTurn` |
| Thread chat | messages, markdown with highlighted code and copy, a turn's tool steps and thoughts folded into a work log (diffs, output, failures, how long), find in chat, a draft kept per chat, recall of the sent messages (Up and Down in an empty box), a stash that sets drafts aside for any chat and across restarts, jump to latest, live refresh. Sending starts the thread's Claude Code chat when it is not running; Stop interrupts a turn; a message sent mid-turn waits above the box and goes when the turn ends. Files go with a message: the paperclip picks them, a file dropped on the box or pasted into it is attached, and a pasted picture is saved first; they show as chips over the text, a picture as its thumbnail. A sent turn's pictures show as thumbnails under it (a wider one when alone, two rows and then +N) and open full size in a viewer (the arrows step through them, Esc closes); a picture that cannot be shown says why: not found, not allowed, not a picture, too large to preview, or unreadable. Other files show as chips on the sent turn. An account's usage limit shows as a card in place of its error: Choose account, Resume when ready (the engine carries on by itself just after the reset, with Resume now and Cancel while it waits), or Resume now once the reset has passed, then one quiet line saying it resumed or moved. Session notices say when the workspace's MCP tools are missing or failed, with what to do, and list MCP servers that need a sign-in, with Sign in (the CLI's own login), Try again and Start over. The agent's plan shows as a checklist where it was made, its changes updating it in place; a build runs as a live card on its step; background work (shell tasks, sub-agent runs) sits over the box with its output and Stop. The + menu switches on Research mode and Diagram mode, each a chip over the box until switched off; in Diagram mode the agent draws what is asked as a diagram artefact in the chat. A tool's result shows as a card: ready for review, with where the ticket went, the summary and how to test it; and a command that failed only because the checkout wasn't set up, shown calmly in its step with Install packages. The thread's brief and ticket come first, open until the chat starts. A tool the agent needs a yes for shows as a card over the box, with the command or the tool's input: Allow, Always allow that tool, or Deny. Typing `@` lists the workspace's repos the thread is not on, and picking one adds it in a worktree on the thread's branch | `readThreadChat`, `watchThread`, `chatTurn`, `readChatImage` (`img1`), `resumeAtUsageReset` (`ulim1`), `signInMcpServer` (`note1`), `stopBackgroundWork`, `backgroundWorkOutput` (`bgw1`, `plan1`, `build1`), `installSetupPackages` (`card1`, `ctx1`), `stopThread`, `answerApproval`, `addRepoToThread` |
| Model picker | the composer's chip and panel: models with search, favourites and "Show more", reasoning levels, the provider's extra (Ultracode, Fast). The pick is stored for the next launch; access mode is not in it yet | `providers`, `threadTuning`, `setThreadTuning` |
| Resource viewer | the bottom bar's CPU and memory readout, and the viewer it opens: totals, the app, panes and agents, helpers, each opening to its processes | `resources` |
| Team | roster with each teammate's face and presence, a teammate's chat, started by the engine on the first message (its repos read-only), send and Stop. New teammate, Edit and Remove: start from a role or a blank page, name, colour, the face builder (body, shade, eyes, three measures and three traits; no SVG import), intent, model, more instructions, and whether it starts threads unasked | `listTeam`, `readTeammateChat`, `watchTeam`, `teammateTurn` (`sendToTeammate` before `trun1`), `stopTeammate`, `teamRoles`, `teammate`, `saveTeammate`, `removeTeammate` |
| Deck | the panel beside the chat: a tab per surface, opened from the thread's bar, closed, dragged between groups or split into a group below; the layout is remembered | none |
| Explorer | a thread's repos as a lazy tree, search by file name, a viewer with highlighting and line numbers (pictures shown as pictures), and an editor for any text file of the checkout: it keeps the encoding, line endings and file mode, asks when the file changed on disk, and asks before unsaved edits are dropped | `threadWork`, `threadGit`; `getFile` and `putFile` on a paired host |
| Checks | a thread's CI, its own deck panel: the checks per repo with the PR/MR, why a repo has none (not pushed, no pipeline, CLI signed out or missing, another host), read every half minute, and Send failures to the thread (the failed jobs and their log tails as the next turn) | `threadChecks`, `ciFailures` (`ci1`) |
| Source Control | listed in every thread's deck from the start, its tab counting the changed files; the thread's repos; the picked one's branch with pull, push, fetch, switch and new branch (agents write the commits, so there is no commit box); the ship button (Pull request first, then push to the target, push, merge locally, each with why it is off) and the host CLI's setup; staged and unstaged changes with stage, unstage, discard and diffs; the graph with lanes and ref chips; a commit opened from the graph (message, author, date, refs, the files it changed with each one's diff; copy hash, short hash or message, branch from here, revert); a merge, rebase, cherry-pick or revert stopped on conflicts (what comes into what, each file's kind and sides, take ours, theirs or both, mark resolved, Continue, Abort, or hand it to the thread's agent); the worktree manager | `threadGit`, `gitRead`, `gitWrite`, `shipPlan`, `ship`, `worktrees`, `deleteWorktree`, `commitDetail`, `commitFileDiff` (`cdetail1`), `mergeState`, `conflictFile`, `conflictsToAgent` (`conflict1`) |
| Diff dialog | View changes in the chat's foot: a branch against its target (picked from the repo's branches), all, committed or uncommitted, each file's lines loaded when opened, comments on a line or a dragged run sent to the agent as one review, Commit all, and the ship steps | `gitRead`, `gitWrite`, `shipPlan`, `ship` |
| Turn diffs | each turn that changed a file, with what was asked, and per repo the files it changed and their diffs | `threadWork`, `turnPatch` |
| Rewind | a sent message's rewind menu: code and conversation, the conversation only, or the code only, back to just before it went out. A warning first when commits were made since, the branch moved or files were edited by hand; refused while a turn runs. The bar under the chat says what it did, with Undo, until the next message, which starts a fresh session briefed with what is left | `rewindPlan`, `rewindThread`, `undoRewind` (`rwd1`) |
| Questions | an agent's question to the operator over the box (`ask_operator`, Claude Code's `AskUserQuestion`, and `ExitPlanMode` as a plan approval when intercepted, never an approval card): options, several picks or free text, and Dismiss. The step then reads Answered with each answer under it. The ask hook is the engine's own `cs-engine mcp --ask-hook` | `answerQuestion` |
| Palette and search | the command palette, and search across the workspace's repos | none |
| Voice | dictation into the box, the microphone pick, read-aloud | `settings` |
| Notices | an agent's news as a system notification in the background or a workspace chip in front | `watchAgentNews` |
| MCP and agents | the MCP servers: add, edit, switch, remove and reload a chat's servers; Claude Code's agents | `mcpServers`, `addMcpServer`, `saveMcpServer`, `setMcpServerEnabled`, `removeMcpServer`, `reloadChatServers`, `claudeAgents`, `createClaudeAgent` |
| Agents | Claude Code, Codex and Grok threads, started from the hub's model pick and moved between agents from the thread's; each chat launched with CommandSlateMCP (`cs-engine mcp`: the shared host, else a stdio relay), the operator's MCP servers, the briefing ahead of a new conversation's first turn, on the thread's account slot | `providers`, `createThread`, `setThreadProvider`, `chatTurn` (`run1`, `run2`, `ask1`, `mcp1`) |
| Accounts and usage | the bottom bar's account switcher (add, sign in with the CLI's own login and a pasted code, switch, pin, remove) and a thread's account chip, which moves the thread; usage bars | `harnessAccounts`, `harnessAccountAction`, `harnessUsage` (`hacct1`) |
| Browser | a page beside the chat in its own process and cookie jar: address bar, back, forward, reload, open outside; http and https only | none |
| User plugins | a deck panel a thread's agent made with CommandSlateMCP's `plugin_*` tools, drawn from its A2UI v1.0 file with `src/renderer/plugins/` (the deck catalog over `ui/`; Image, Video and AudioPlayer from https only, nothing plays until pressed). It opens on its maker's deck when made and from the deck's +, saves what is typed or ticked, sends a press to its maker's chat, and takes an agent's new data in place. Thread decks in the workspace window only. Settings > Plugins lists them with Show in deck, Delete and a switch | `plugins`, `plugin`, `watchPlugins`, `pluginsChanged`, `setPluginEnabled`, `deletePlugin`, `savePluginData`, `pluginAction` (`plugin1`) |
| Terminal panel | tabs on engine PTYs, resize, reattach with scrollback | `spawn`, `attach`, `resize`, `kill` |
| Run Tools | at the terminal panel's left (its header's Play, the palette, or the bottom bar's running count): what each repo's main checkout and each open thread's worktree can run (npm scripts, Flutter, .NET), Run for a project's default and a menu of every action, and the dev servers, every run on the workspace, the agents' `slatectl` runs among them, grouped by thread, with the URL each printed (opens in the deck's Browser), Stop, Restart and Close. A run's output is its terminal, in the panel or its thread's deck tab | `runTargets`, `runList`, `runStart`, `runStop`, `runRestart`, `runDismiss`, `runsChanged` (`runt1`) |
| Themes | every built-in theme | generated tokens |
| Settings | a bar with a search that shows the matching rows, a rail of categories in their sections: General (the theme, this window's own, and notifications), Sidebar (the views with a row, and how thread and sub-thread rows look), Chat (an agent's steps opened or folded, what Enter does mid-reply), Terminal (font, size, cursor, applied to open terminals, and agent runs), Agents (this space's standing instructions, threads and permissions, through `workspaceSettings` and `setWorkspaceSettings`, and the app's background and commit settings), Git (diffs, merge requests and the worktrees folder), Connections, Privacy & Diagnostics, About; a dot and Reset on each changed setting, and Reset section. Account (who is signed in to CommandSlate; sign in or create an account in the browser, cancel, sign out; the engine keeps the session, this window only a name and an email). The values are the app's own `settings.json` | `settings`, `setSettings`, `account`, `signIn`, `cancelSignIn`, `signOut` |
| Issues | the open issues assigned to you on Linear, Jira and GitHub: connect a tracker in the browser, which accounts this workspace shows, search, stage chips, account chips and team, status and label filters, grouped by status or one list, the issue beside the list with its description and comments, moving its status and commenting (Linear and Jira), New issue with team, priority and labels, Start thread with repos, checkout, model and a brief you can change, and each account's status rules (start, push and merge move the issue, with Undo and Turn off), reconnect and no-access sites in Accounts | `trackers`, `connectTracker`, `disconnectTracker`, `showTracker`, `issues`, `issueDetail`, `issueBrief`, `linkIssue`, `issueMoveTargets`, `moveIssue`, `commentIssue`, `trackerLabels`, `issueDefaultTeam`, `createIssue`, `issueRules`, `setIssueRules`, `trackerStatusNames`, `issueThreadStarted`, `checkIssueThreads`, `undoIssueMove` |
| Panel sizes | drag, arrow keys or double click the edge of the thread list, the deck and the terminal panel; sizes are remembered | none |
| Open in Browser | View > Open in Browser, the palette's and the tray's: the whole UI in the default browser, in any number of tabs, on the app's one engine, so the app and every tab stay in step. Served by the main process on 127.0.0.1 only, behind a per-run key (see below). A tab has no Browser panel, voice, pop out, menu bar or update prompts and never answers outside agents or operator prompts; dropped files are uploaded, pickers open on the host, notifications are the browser's | every request, through the gateway |

### Browser tabs

`src/main/gateway/` serves `dist/renderer` and carries the bridge over a
WebSocket, so it needs a built renderer (`npm run build`; under `npm run
dev` Open in Browser serves the last build). It binds 127.0.0.1 on a port
kept in `<data>/gateway.json`. The address carries a 32-byte key in its
fragment, new each run; the page keeps it for the tab, removes it from the
address bar and offers it as a WebSocket subprotocol, where it is compared
in constant time. Requests with a Host other than `127.0.0.1:<port>` or
`localhost:<port>`, and WebSocket upgrades with a foreign Origin, are
refused, and there are no CORS headers. The static page is served without
the key (a first load cannot send a fragment, and the build holds no data);
every bit of data, and `cs-file:` under a second per-run key, is behind it.
After the app restarts, open the page again from the app. Set
`CS_DESKTOP_GATEWAY_FILE=<path>` to have Open in Browser write the address
there instead of opening a browser.

Not yet, and what each waits on. Logic lives in the engine, so a missing
surface needs its logic there first; this client never grows its own copy.

- **The rest of the composer**: files on a teammate's chat.
- **The rest of the Projects hub**: pictures in the idea box.
- **The rest of the deck**: the phone emulator, resizing one group against
  another, the Browser's agent tools (`browse`, `browser_act`), and the
  Explorer's "Open in". A tab that is not showing is not kept alive, so the
  Browser reloads its last page when it comes back.
- **The rest of Settings**: Settings has its categories (General, Sidebar, Chat,
  Terminal, Keyboard, Voice, Agents, Git, Connections, Privacy &
  Diagnostics, About), some made of several parts (Agents holds threads and
  permissions; Connections holds sign-in and MCP, outside agents, plugins and
  dev tools). Rarely changed settings sit in an Advanced fold at the bottom
  of their page; a changed setting has a dot and its own Reset, and a page
  has Reset section. A search shows the matching rows themselves. Each key
  needs to be on the engine's list (`rust/engine/src/settings.rs`); keys
  Settings does not offer stay listed so an old `settings.json` still loads.
  See `src/renderer/settings/CLAUDE.md`.
- **Shell**: the app menu and shortcuts, pop-out windows, the tray, and
  packaging and signing for Windows (macOS and Linux ship; see "Releasing").

## Releasing

This client ships on macOS (arm64, signed and notarized) and Linux (x64
AppImage and .deb) on two channels.

| Channel | Tag | App version | Installs as | Data root | Feed |
| --- | --- | --- | --- | --- | --- |
| `stable` | `v0.1.0-stable` | `0.1.0` | CommandSlate | `commandslate` (it brings an older `commandslate-react` across once) | `app/stable/` |
| `nightly` | `v0.1.0-nightly[.<n>]` | `0.1.0-nightly.<pipeline>` | CommandSlate Nightly | `commandslate-nightly-react` | `app/nightly/` |

`src/shared/release_channels.ts` is the one table of each channel's app id,
names and feed; `electron-builder.config.mjs` packages from it and
`src/main/release_channel.ts` reads it at run time. `X.Y.Z` is this
package's own version (`package.json`, from 0.1.0).
A nightly is `X.Y.Z-nightly.<pipeline>`, so it sorts before the stable
`X.Y.Z` it leads to. A build without a channel (`npm start`, `npm run dev`)
never checks for updates.

### Cutting a release

1. **Version.** For a stable release, bump `version` in `package.json` (and
   `npm install --package-lock-only`) and commit it. A stable tag is used
   once: there is no `.<n>`, since an app on `X.Y.Z` never takes a second
   `X.Y.Z`. A nightly needs no bump; another nightly of one version adds
   `.2`, `.3`.
2. **Check.** `npm ci`, `npm run check`, `npm test`.
3. **Tag** the commit, annotated; its message is the release notes:
   `git tag -a v0.1.0-stable -F notes.md <commit>` (or `v0.1.0-nightly`).
4. **Push the tag** (`git push origin v0.1.0-stable`). `v*` tags are
   protected, which is what gives the publish jobs the R2 and signing
   variables.
5. **Watch `ci/react.yml`.** Each platform runs on its own:
   - macOS: `react-macos-package` (`tool/package_react_macos.sh`: builds and
     stages the sidecars, signs, notarizes, staples) → `react-macos-publish`.
     No verify job; `tool/smoke_test_react_macos.sh` opens the app from the
     zip by hand.
   - Linux: `react-linux-package` (`tool/package_react_linux.sh`, in
     jammy for the glibc floor) → `react-linux-verify` (`tool/verify_react_linux.sh`:
     apt-installs the .deb into clean Ubuntu 22.04, 24.04 and Debian trixie,
     runs the sidecars, starts it and the AppImage) → `react-linux-publish`.

   `tool/publish_react.sh` checks the payload's id, version and signature,
   uploads the versioned files, and the pointer (`latest-mac.yml`,
   `latest-linux.yml`) last. The log prints the download URLs:
   `https://updates.commandslate.ai/app/stable/CommandSlate-<X.Y.Z>-{arm64.dmg,x86_64.AppImage,amd64.deb}`.
6. **Installed apps update themselves** from their channel's feed
   (`src/main/updates.ts`): at start when "Install updates when CommandSlate
   starts" is on, else from the title bar's arrow.

### What ships in the app

`resources/` beside the app (Contents/Resources on macOS, `resources/` next
to the executable on Linux) holds, each where it is looked for first:
`cs-engine` (`main.ts`; as `cs-engine mcp` it is also CommandSlateMCP, the
agents' tool server and its hooks), `kokoro/kokoro-synth` and `whisper/whisper-{cli,server}`
(`main/voice/paths.ts`). The models download on first use.

### Signing

- **macOS**: the runner's Developer ID and notary credentials from
  `~/Developer/.env.secrets` (the `macos-signing-setup` skill); nothing is
  published unsigned or unstapled.
- **Linux**: neither format asks for a signature to open. electron-updater
  checks each download against the sha512 in `latest-linux.yml`, over HTTPS.

### Linux notes

- The .deb installs to `/opt/<name>/` with `/usr/bin/commandslate-react`
  (or `commandslate-nightly-react`), and an AppArmor profile on Ubuntu 24.04
  and later so Chromium's sandbox runs. The AppImage uses the static type-2
  runtime (no libfuse2) and falls back to `--no-sandbox` only where user
  namespaces are off.
- The .deb's Depends are read off every ELF in the app on the build image
  (`tool/deb_depends.sh`), plus what Electron opens at run time.
- A .deb's update asks for the password (pkexec) to run `dpkg -i`.

### Packaging locally

On Linux x64, with cargo, clang, cmake, dpkg-dev and Node
23.6 or later:

```sh
CI_COMMIT_TAG=v0.1.0-stable CI_PIPELINE_IID=1 bash tool/package_react_linux.sh
./client/release/CommandSlate-0.1.0-x86_64.AppImage
```

On the Mac the same with `tool/package_react_macos.sh` needs the signing
secrets; `.claude/skills/release-a-nightly/reference.md` has the nightly's
specifics.
