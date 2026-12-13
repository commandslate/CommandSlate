<div align="center">

<img src="assets/branding/commandslate-mark-1024.png" alt="CommandSlate" width="96" height="96">

# CommandSlate

**The agent development environment: your coding agents, every repo, in parallel.**

Run Claude Code, Codex, Grok and Antigravity side by side, each on its own
branch and worktree, across every repo you ship. Review every diff, then say
"ship it" and watch the pull requests open, the checks go green and the merges
land in order. Free, open source, no extra AI bill. Currently in beta.

[![Electron](https://img.shields.io/badge/Electron-React-47848F?logo=electron&logoColor=white)](client)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?logo=rust&logoColor=white)](https://rustup.rs)
[![MCP](https://img.shields.io/badge/MCP-native-6E56CF)](https://modelcontextprotocol.io)
[![Bring your own agents](https://img.shields.io/badge/LLM%20calls-none%20--%20bring%20your%20own%20agents-2ea44f)](#why-commandslate)

[Website](https://commandslate.ai) · [Downloads](#downloads) · [Why CommandSlate](#why-commandslate) · [Shipping](#shipping-your-way) · [Quick start](#quick-start) · [Privacy](#privacy) · [Open source](#open-source) · [Development](#development) · [Changelog](CHANGELOG.md)

<img src="assets/screenshots/ship-flow.jpg" alt="A thread ships a change across two repos: the agent's summary on the left, a pipelines panel with every check passed on the right" width="900">

</div>

---

## Why CommandSlate

One coding agent in one terminal is easy. Several agents, across several repos,
without them trampling each other's files, without losing track of what each
one changed, and without a second AI bill, is not. CommandSlate is the desktop
app that makes it routine. You describe the work, agents do it in parallel in
isolated worktrees, and nothing reaches your repos until you have read the diff.

- **Parallel by design.** Every thread is an agent with its own branch and
  worktree in each repo it edits, and each worktree gets its own block of
  ports. Two threads never share a folder or fight over `localhost`, so you can
  run as many as you like at once.
- **One change, every repo.** A thread can span your app, API, website and
  design repos together. It writes a checklist and ticks it off as it goes,
  opens a pull request in each repo, reads a failing check and fixes it, then
  merges them one by one in the order you asked.
- **The agents you already use.** Claude Code, OpenAI Codex, xAI Grok and
  Google Antigravity, picked per thread. CommandSlate runs the real CLIs on your
  own subscriptions and makes no LLM calls of its own: no API key to hand over,
  no extra bill, no account, and no telemetry.
- **You stay in charge.** Agents only ever commit. Each turn has its own live
  diff against your working tree, and every push, pull request and merge waits
  on your say-so unless you choose otherwise. Production deploys always need a
  click, in every mode.
- **Built for triage.** The sidebar groups threads by Needs you, Working,
  Pinned and Recent, with sub-threads under the thread that started them, so the
  one waiting on you never sinks under the ones still at work.
- **Tools, not just a terminal.** CommandSlateMCP, the app's own MCP server,
  hands agents structured tools for the space: a browser, their own ports,
  tickets, pull requests, CI checks and deploys. They show you the result, not
  only the code.

## One ask, start to finish

Here is what a single message does on **Auto + merge**: *"Ship it: push, open
the PRs, get the checks green, deal with any review, merge in order and deploy
to production."*

1. The thread pushes each repo's branch and opens a pull request in each, with a
   **Close PR** undo if you change your mind.
2. Each repo's pipeline runs in the deck, job by job, while the thread waits.
3. A reviewer asks for a change. The thread reads the comment, makes the change,
   runs the tests and pushes again.
4. The pull requests merge in order, with a one-line reason for the order and
   every check green first.
5. A card lists each repo's commit on `main`, once `main`'s staging deploy and
   smoke tests pass.
6. It reads the version on `main` and asks to deploy. **You click Deploy.** It
   never takes that step itself.
7. The release pipeline runs, and the thread reports what went live.

## Shipping, your way

What happens when you ask an agent to push is set per thread, from a chip beside
the model picker.

| Mode | What it does |
| --- | --- |
| **Push card** (the default) | Every push, pull request and merge waits on a card that says what will happen. A merge's order is agreed in chat first. |
| **Auto** | When you ask, it pushes and opens the pull request for you. A toast says what it opened, with Close PR to undo it. |
| **Auto + merge** | It merges as well, with no card. The agent picks the order and says why, and every check must be green first. |

Only your own message counts: a teammate, an automation, a ticket or a plugin
still gets the card. Only the thread's own branches are ever pushed, never a
base branch, and force pushes, releases and pushes to `main` happen only when
you ask.

## Everything around the chat

- **Spaces.** A space is one product and all its repos. Keep each product,
  client or side project in its own, with its own threads, settings and icon,
  and switch between them in a keystroke. One hub shows every repo, its threads
  and its history, with the commit graph built in.
- **Teammates.** Standing agents that work for the space. The Scoper takes a
  rough idea, reads the repo and hands back a thread with a title, a branch and
  a brief, ready for you to start.
- **Review comments, answered.** Each pull request's reviews and line notes show
  under its checks. Ask the thread to deal with them and it reads every one,
  fixes the code and commits. Nothing is pushed until you say so.
- **A browser beside the chat.** The built-in browser opens what the agent
  serves, so you check the result without leaving the thread.
- **Source control, built in.** Source Control, History, worktrees and a file
  explorer with a read-only viewer, for every repo in the space.
- **Highly customisable.** Eight themes, each with a light and a dark side,
  scenes that set a backdrop behind the app, and mods you can add or write.
- **Yours to change.** MIT licensed and built in the open: fork it, theme it,
  or change the app itself.

## Downloads

Download from [commandslate.ai](https://commandslate.ai). Builds are for macOS
(Apple Silicon, macOS 14 Sonoma or later; there is no Intel build) and Linux
(x86_64: an AppImage for any distro, a `.deb` for Ubuntu and Debian), and the
app updates itself. The Mac app is notarised and releases are signed.

```text
https://updates.commandslate.ai/app/stable/CommandSlate-<version>-arm64.dmg
https://updates.commandslate.ai/app/stable/CommandSlate-<version>-x86_64.AppImage
https://updates.commandslate.ai/app/stable/CommandSlate-<version>-amd64.deb
```

`latest-mac.yml` and `latest-linux.yml` in the same folder name the current
version and each file's SHA-512. The nightly is the same layout under
`app/nightly/`.

## Quick start

1. Install the prerequisites: Git, the GitHub or GitLab CLI, and at least one
   agent CLI you are signed in to, for example `claude`.
2. Install CommandSlate from [Downloads](#downloads).
3. Open CommandSlate and set up your first space in three steps: name it after
   your product, add its repos (or choose **Add later**), and read what a space
   holds. It opens on the space's board.
4. Start a thread from the board's idea box: describe the task (or pick a
   ticket) and choose the repos it touches, or leave them out. A thread that
   names repos gets its own branch and worktree in each; without any it starts
   plain and can find and create them as it goes.
5. Start more threads in parallel, review each one's diff, and ask for a PR
   or a merge when it's right.
6. Another product? Add another space with **New space** in the sidebar.

## Development

| Tool | Why |
| --- | --- |
| Node.js 23.6+ | The desktop client (`client`) |
| Rust (`cargo`), stable | `cs-engine` (`rust/engine`), the voice sidecar, the git probe |
| An agent CLI | `claude`, `codex`, `grok` or `agy` |

```bash
cd client && npm ci
npm run dev            # the app, with the engine built for it
npm run check && npm test
```

The engine, CommandSlateMCP (`cs-engine mcp`) included: `cd rust/engine &&
cargo test`. `client/README.md` has the
rest: Storybook, packaging locally, and releasing (`v<X.Y.Z>-stable` tags, which
start the `release` workflow; see the `release-a-react-version` skill).

## CI and releases

CI runs on GitHub Actions (`.github/workflows`):

| Workflow | Runs on | What it does |
| --- | --- | --- |
| `checks` | Pull requests | Types, unit tests, wire drift, the engine's tests and `cargo fmt --check`. Each job runs only when the pull request touches what it checks. No agent is started and no secret is read. |
| `release` | `v<X.Y.Z>-stable` and `v<X.Y.Z>-nightly[.<n>]` tags, pushed by the owner | Packages macOS and Linux, installs the Linux builds into clean Ubuntu and Debian images, then publishes to Cloudflare R2, where the download links above are served from. |

- macOS packaging, signing and notarization run on a self-hosted Mac runner
  (label `macOS-release`), which holds the signing keychain. Linux jobs run on
  a self-hosted Linux runner (`linux-x64`) in `ubuntu:22.04`, which sets the
  glibc floor for the packages.
- Only the repository owner can start a release, and its publish jobs run in
  the `release` environment, the only place the R2 and signing secrets are readable.
- The nightly's build number is the workflow run number.

## Project layout

```text
client/           The app: Electron main process, React renderer, preload
rust/engine/      cs-engine: sessions, chats, threads, git, CommandSlateMCP
rust/             Also the git probe, the Kokoro voice sidecar
prompts/          Every prompt and tool description an agent is given
protocol/         The engine wire schema and the A2UI deck catalog
assets/           Voice runtimes, file-type and provider marks, MCP icons
tool/             Build, package, publish and codegen scripts
.github/          GitHub Actions workflows: checks and release
```

## Privacy

CommandSlate is built privacy first, and the app collects **no telemetry**:

- **No analytics, no crash reports, no usage tracking.** Nothing about how you
  use the app, your code, your prompts or your repos is sent to us or to anyone
  we work with. There is no account to create and no sign-in to download.
- **Your code stays with your agents.** Threads run the real Claude Code, Codex,
  Grok and Antigravity CLIs on your own subscriptions, so your code and prompts
  go only to the provider whose CLI you chose. CommandSlate makes no LLM calls
  of its own and holds no API keys.
- **Everything is local.** Threads, chats, settings and teammates' memory live
  on your machine.
- **The only call it makes on its own is the update check**, a plain request
  for a public manifest at `updates.commandslate.ai`. The server counts file
  requests (which file, platform and channel) with no IP address or identifier
  stored. Past that, it connects only to what you ask for: your agent CLIs,
  your git host, MCP servers you add, and downloads you start.
- **Check it yourself.** It is open source, so the claim above is one you can
  verify in the code.

The [website](https://commandslate.ai) counts page views with a cookieless,
self-hosted analytics tool, with no ad trackers.

## Open source

CommandSlate is open source under the MIT licence: the app, the engine and the
prompts every agent is given. Read it, run it, change it.

- **Something bugs you? Fix it.** Fork the repo, make the change, open a pull
  request. No sign-up, no contributor agreement.
- **Want a feature?** [Open an issue](https://github.com/commandslate/CommandSlate/issues/new/choose)
  to talk it through first, or just send the pull request.
- **Make it yours.** The MIT licence lets you keep a private fork, ship your
  own build or learn from how it works.
- **No tracking to remove.** CommandSlate collects no telemetry and makes no
  LLM calls of its own, so there is nothing hidden to audit.

## Contributing

1. **Fork** [commandslate/CommandSlate](https://github.com/commandslate/CommandSlate)
   and clone your fork.
2. **Branch** from `main`, for example `fix/diff-scroll`.
3. **Build and run it** with the steps under [Development](#development).
4. **Make one focused change** and run what you touched: `cd client && npm run
   check && npm test`, and `cd rust/engine && cargo fmt && cargo test` for the
   engine.
5. **Open a pull request** into `main` from your fork. Say what changed and
   what you ran. A maintainer approves the first run of the `checks` workflow
   on a pull request from a fork, and the checks must pass before it merges.

Commits follow [Conventional Commits](https://www.conventionalcommits.org)
(`feat(desktop):`, `fix(engine):`, `docs:`). Write for macOS, Linux and
Windows. Keep comments short and in the present tense: say why, or what must
stay true, rather than restating the code. See [CONTRIBUTING.md](CONTRIBUTING.md)
for the short version and [SECURITY.md](https://github.com/commandslate/.github/blob/main/SECURITY.md)
to report a vulnerability privately.

## Licence

CommandSlate is released under the [MIT Licence](LICENSE). Third-party
components and their licences are listed in
[THIRD_PARTY_LICENCES.md](THIRD_PARTY_LICENCES.md).
