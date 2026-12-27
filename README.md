<div align="center">

<img src="assets/branding/commandslate-mark-1024.png" alt="CommandSlate" width="96" height="96">

# CommandSlate

**The agent development environment: your coding agents, every repo, in parallel.**

Run Claude Code, Codex, Grok and Antigravity in parallel, each on its own
branch and worktree, across every repo you ship. Review every diff, then say
"ship it". Free, open source, no extra AI bill. In beta.

[![Electron](https://img.shields.io/badge/Electron-React-47848F?logo=electron&logoColor=white)](client)
[![Rust](https://img.shields.io/badge/Rust-stable-000000?logo=rust&logoColor=white)](https://rustup.rs)
[![MCP](https://img.shields.io/badge/MCP-native-6E56CF)](https://modelcontextprotocol.io)
[![Bring your own agents](https://img.shields.io/badge/LLM%20calls-none%20--%20bring%20your%20own%20agents-2ea44f)](#why-commandslate)

[Website](https://commandslate.ai) · [Downloads](#downloads) · [Why CommandSlate](#why-commandslate) · [Shipping](#shipping-your-way) · [Quick start](#quick-start) · [Privacy](#privacy) · [Open source](#open-source) · [Development](#development) · [Changelog](CHANGELOG.md)

<img src="assets/screenshots/hero.jpg" alt="CommandSlate with a project's threads in the sidebar, an agent's chat in the middle, and the page it built beside its diff on the right" width="900">

</div>

---

## Why CommandSlate

Monorepo or many repos, CommandSlate splits your work into **projects**, one
per product. Add folders from anywhere on your computer (they stay where they
are), or start from scratch.

- **Parallel.** Each thread gets its own branch, worktree and ports in every
  repo it edits, so agents never collide.
- **A team per project.** Its own LLM account and default model, and its own
  bots: scope, teach, research, review, or whatever you define.
- **You decide what ships.** Agents only commit. A push, PR or merge happens
  when you ask for it, and production always needs your click.
- **On your other devices.** Run threads on a second computer, over your local
  network or SSH, and answer them [from your phone](docs/phone.md).
- **No extra bill.** It runs the real agent CLIs on your own subscriptions: no
  API key, no account, no telemetry.

| | |
| --- | --- |
| **Agents** | Claude Code, Codex, Grok Build, Antigravity |
| **Local models** | Slate, our own agent, on models you run with [Ollama](https://ollama.com) (**Settings > Local models**) |
| **Other agents** | Any agent that speaks the Agent Client Protocol, such as Gemini CLI or Goose (**Settings > Connections**; [what we tried](docs/acp-agents.md)) |
| **Git hosts** | GitHub (`gh`), GitLab (`glab`) |

## One ask, start to finish

On **Full access**, one message does it all: *"Ship it: push, open the PRs,
get the checks green, deal with any review and merge in order."*

1. Pushes each repo's branch and opens a PR in each.
2. Watches every pipeline, job by job.
3. Reads a reviewer's comment, fixes it, tests and pushes again.
4. Merges in order, every check green first.

## Shipping, your way

It follows the access you set in the model picker. There is no separate setting.

| Access | What happens when you ask it to ship |
| --- | --- |
| **Full access** (default) | Pushes, opens the PR (with Close PR to undo) and merges in order once every check is green. No cards. |
| **Ask each time** | Every push, PR and merge waits on a card. |

Cutting a release always waits on your click.
Only the thread's own branches are pushed, never a base branch, and never forced.

## Also in the box

- **Project hub:** every repo, its threads and its commit graph in one place.
- **Scoper:** turns a rough idea into a thread with a title, branch and brief.
- **Pull request review:** read the changes, comment on lines and submit your
  review in the app. Or ask a thread to read and fix a reviewer's comments.
- **Pull request watching:** press the bell and a failed check, a comment or a
  conflict wakes the thread. Off until you turn it on.
- **Automations:** bots that run on a schedule, on an event or from a webhook,
  also with the app window closed. See [docs/automations.md](docs/automations.md).
- **Built-in browser:** click an element on a page to send it to the chat.
- **Source control and a file explorer** that edits any text file.
- **Search and import:** find what was said in any thread, and bring in
  conversations from Claude Code and Codex.
- **A tidy list:** snooze a thread until later, and have merged ones put away.
- **Eight themes, scenes and mods.** MIT licensed: fork it and change anything.

## Guides

| Guide | What it covers |
| --- | --- |
| [Phone](docs/phone.md) | Pairing your phone over Tailscale, and what it may do |
| [Automations](docs/automations.md) | Schedules, webhooks, and running with the app closed |
| [Environments](docs/environments.md) | Threads on another computer, and moving them |
| [Other agents](docs/acp-agents.md) | Which ACP agents were tried, and how far |
| [Plugins](docs/plugins/README.md) | Writing a plugin, theme or backdrop |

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
   agent CLI you are signed in to, for example `claude`. With
   [Ollama](https://ollama.com), a model on your own computer will do instead.
2. Install CommandSlate from [Downloads](#downloads).
3. Open CommandSlate and choose **Set up a project**: name it after your
   product, then say what to build or add folders you already have. Or choose
   **Start without one** and add folders later.
4. Start a thread from the project's prompt box: describe the task (or pick a
   ticket) and choose the repos it touches, or leave them out. A thread that
   names repos gets its own branch and worktree in each; without any it starts
   plain and can find and create them as it goes.
5. Start more threads in parallel, review each one's diff, and ask for a PR
   or a merge when it's right.
6. Another product? Choose **New project** in the sidebar: give it a name, or
   open a folder from anywhere on your computer.

## Development

| Tool | Why |
| --- | --- |
| Node.js 23.6+ | The desktop client (`client`) |
| Rust (`cargo`), stable | `cs-engine` (`rust/engine`), the voice sidecar, the git probe |
| An agent CLI | `claude`, `codex`, `grok` or `agy` |

```bash
cd client && npm ci
(cd ../rust/engine && cargo build --release)
npm run dev            # the app, on the engine just built
npm run check && npm test
```

The engine keeps running after the app quits, and neither `npm run dev` nor
`npm start` rebuilds it. After pulling changes, quit the app, then stop the
engine (this ends its running agents and terminals) and rebuild it, from
`client`. On Windows the file is `cs-engine.exe`.

```bash
../rust/engine/target/release/cs-engine stop
cd ../rust/engine && cargo build --release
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
  of its own. Slate, the agent that comes with the app, runs models on your own
  computer unless you point it at another service yourself.
- **Everything is local.** Threads, chats, settings and teammates' memory live
  on your machine.
- **The only call it makes on its own is the update check**, a plain request
  for a public manifest at `updates.commandslate.ai`. The server counts file
  requests (which file, platform and channel) with no IP address or identifier
  stored. Past that, it connects only to what you ask for: your agent CLIs,
  your git host, MCP servers you add, and downloads you start.
- **Nothing listens until you say so.** Sharing with another computer, phone
  access and webhooks are each off until you set them up.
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
