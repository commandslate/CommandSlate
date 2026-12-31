# CommandSlate

CommandSlate is an **agentic desktop workspace**: one place for the agents
working on your code and the things they work with. It brings together:

- **Threads and chats**: a thread per piece of work, chatting with its agent
  (Claude Code, Codex, Grok or Google Antigravity).
- **Agents and teammates**: thread agents with their sub-agents, and standing
  teammates.
- **Terminals**: terminal and run sessions held by the engine.
- **Git and files**: in-app git (Source Control, History, worktrees, Ship)
  and a file explorer that views files and edits text files.
- **More beside the chat**: the Browser (which agents can drive), issues,
  and plugins.

The app is the React desktop client (`client`, Electron) over
`cs-engine` (`rust/engine`), which it talks to over the engine's wire
(`client/src/engine/`). Agents get CommandSlateMCP, the engine's own
`cs-engine mcp`, as their MCP server.

Shipping: macOS (Apple Silicon, signed and notarized) and Linux (x86_64
AppImage and .deb), on a `v<X.Y.Z>-stable` tag (the `release-a-react-version`
skill) or a `v<X.Y.Z>-nightly[.<n>]` one (`release-a-nightly`). The version
is `client/package.json`'s. `.github/workflows/release.yml` is the pipeline; each
platform publishes only after its own verify passes. Installed apps update
from `https://updates.commandslate.ai/app/<channel>/`.
Windows is a real target but does not ship yet.

## Orientation

- `client/` - the app: `src/main/` (Electron main process: windows,
  the engine's lifecycle, updates, the Browser driver), `src/preload/`,
  `src/renderer/` (React), `src/shared/`. Its README covers Storybook,
  packaging and releasing, and the three runs under `e2e/`: `specs/` (real
  agents, never in CI), `shell/` (agent-free, stand-in CLIs) and `stories/`
  (every story's play function). `.github/workflows/checks.yml` runs the checks on pull
  requests.
- `client/src/engine/` - the engine's wire client. `wire.ts` is generated from
  `protocol/engine-wire.schema.json` by `node tool/gen_engine_wire.mjs`
  (with `rust/engine/src/wire.rs`); never edit either by hand.
- `rust/engine/` - `cs-engine`: sessions, chats, threads, worktrees, git
  and CommandSlateMCP (`cs-engine mcp`,
  `src/mcp_server/`: the agents' tools, their shared HTTP host and the Claude
  Code hooks). Its CLAUDE.md is the map. CommandSlateMCP registers under the
  wire name `commandslate-mcp`; that string namespaces every chat's tools and
  is not renameable without a migration.
- `prompts/` - every word an agent is given (briefings,
  teammate, router and namer prompts, tool descriptions), as markdown. The
  engine embeds them with `include_str!`; see its README.
- `rust/git-probe/` - in-process git reads over gix, a path dependency of the
  engine. `rust/kokoro-synth/` - read-aloud's sidecar.
- `voice/` - the voice call's agent: a LiveKit Agents worker on local models,
  talking over a self-hosted LiveKit server. Off until Settings > Voice turns
  it on, which downloads the servers, the agent's packages and the models
  (`client/src/main/voice/callInstall.ts`). Its README is the guide.
- `rust/slate/` - our own agent, `slate`, and `slate-agent` (Claude Code with a
  smaller prompt), shipped beside the engine. Its README is the guide.
- `protocol/` - the engine wire schema and the A2UI deck catalog.
- `.github/workflows`, `tool/` - the CI and release pipelines and their scripts.

Each folder above with more to know has its own CLAUDE.md, which loads when you work there.

## Safety rails

Never run anything against a data store, deploy or publish, touch secrets,
run destructive git (including any push), weaken tests, change machine state,
or report a check you did not run. Ask first when in doubt.

## Conventions

- **Test critical functionality only.** A test
  exists only where a regression would lose users' data, open a security or
  safety hole, ship a broken update, or break the build: thread data and its
  migrations, the updater, sign-in and phone pairing, the teammate read-only
  and folder-trust rails, plugin guards and the system prompts. Before committing run what you touched:
  `cd client && npm run check && npm test`, `cd rust/engine && cargo
  test`.
  - **Everything else is verified by isolating the component** in a
    throwaway harness - render the real component or call the real function,
    drive it the way a person would, print what happened - and by exercising
    the running app. Delete the harness before committing; never commit it,
    not even "temporarily". Say plainly what you ran.
  - **Using Storybook to improve UI, view the story in full isolation**, not
    in Storybook's manager UI: open the bare iframe,
    `<storybook-url>/iframe.html?id=<story-id>&viewMode=story`, so the
    sidebar, toolbar and addon panel don't crowd the viewport or skew what
    you read and screenshot. Start your checkout's own Storybook with
    `cd client && npm run storybook`; it takes the first free port from
    6006, so other checkouts' Storybooks never block it, and prints its
    address. Never assume 6006 or reuse a running Storybook without
    checking it serves your checkout: another worktree's shows that
    worktree's code and `node_modules`. Story ids are in
    `<storybook-url>/index.json`.
  - **Do not add unit tests by default.** Add one only when the new code is
    itself critical in the sense above, and keep it to the behaviour that
    matters.
- **Comments** are short, present tense, a why or an
  invariant rather than a restatement, and no history or ticket numbers.
- **Format Rust after every change**: run `cargo fmt` in each crate you
  touched (`rust/engine`, `rust/git-probe`, `rust/kokoro-synth`, `rust/slate`) before
  committing. `rust/rustfmt.toml` sets the format and CI's `check-rust-fmt`
  fails unformatted code, so leave wrapping to rustfmt.
- Commits follow Conventional Commits (`feat(desktop):`, `fix(engine):`,
  `chore(release):`, …).
- **Write for all three platforms.** macOS and Linux ship and Windows is
  developed on, so a platform-only assumption is a defect, not a shortcut.
  Use `node:path` / `std::path` rather than spelling separators, read `HOME`
  *and* `USERPROFILE`, and where behaviour genuinely differs, branch on the
  platform and say why.
  - **Paths that other tools key by are not yours to re-spell.** macOS and
    Windows open a mis-cased path happily, so every file check passes while an
    exact-match lookup elsewhere silently misses: the workspace stores its
    folder paths lowercased, and `~/.claude.json` keys `projects` by the real
    on-disk spelling. Canonicalise (resolve symlinks and casing) before
    reading or writing anything keyed by path in another tool's config.
- The only place CI launches the app is `react-linux-verify`
  (`tool/verify_react_linux.sh` installs into clean images). macOS has no
  verify job; `tool/smoke_test_react_macos.sh` opens the packaged app on a
  scratch home by hand. Launch nothing else from CI. Launching it
  locally to verify a fix is fine and is sometimes the only honest check.
- A collapse/expand affordance on a card sits at the **far right of that card's
  header row**, flush to the card's content padding, with nothing trailing it.

## Strings

UI text lives in `client/src/renderer/l10n.ts`, in English. New UI
text goes there, never as a literal in a component. Never build a sentence by
concatenation: give a whole sentence per variant (a function of its values
where it needs them). Out of scope: agent and CLI output, anything sent to an
agent (prompts live in `prompts/`), read-aloud, log lines.

## Publishing a new version

Use the `release-a-react-version` skill: bump `client/package.json`
with `npm version <X.Y.Z> --no-git-tag-version`, commit `chore(release):
desktop X.Y.Z`, then an annotated `v<X.Y.Z>-stable` tag whose message is the
release notes. Only such a tag builds and publishes.
