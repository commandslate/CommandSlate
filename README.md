<div align="center">

<img src="assets/branding/commandslate-mark-1024.png" alt="CommandSlate" width="96" height="96">

# CommandSlate

**A better way to run your agents.**

A desktop app for running AI coding agents in parallel, across all your repos.
Free, open source and privacy first. In beta.

[Website](https://commandslate.ai) · [Download](#download) · [Quick start](#quick-start) · [Guides](#guides) · [Privacy](#privacy) · [Development](#development) · [Changelog](CHANGELOG.md)

<img src="assets/screenshots/hero.jpg" alt="CommandSlate with a project's threads in the sidebar, an agent's chat in the middle, and the page it built beside its diff on the right" width="900">

</div>

## Why CommandSlate

- **Work in parallel.** Each thread gets its own branch and worktree in every
  repo it edits, so agents never collide.
- **One task, many repos.** A thread can change several repos at once, with a
  diff for each.
- **You decide what ships.** Agents push, open pull requests and merge only
  when you ask. Releases always wait for your click.
- **No extra AI bill.** It runs the agents you already use, on your own
  subscriptions.

## Works with

| | |
| --- | --- |
| **Agents** | Claude Code, Codex, Grok, Antigravity, Muse Code |
| **Local models** | Slate, our own agent, through [Ollama](https://ollama.com) |
| **Other agents** | Any that speak the Agent Client Protocol ([what we tried](docs/acp-agents.md)) |
| **Git hosts** | GitHub, GitLab |

## Download

Get it from [commandslate.ai](https://commandslate.ai). It updates itself.

| Platform | Needs |
| --- | --- |
| **Windows** | x64. The installer is not signed yet, so Windows may warn you. |
| **macOS** | Apple Silicon, macOS 14 or later |
| **Linux** | x86_64. AppImage for any distro, `.deb` for Ubuntu and Debian. |

## Quick start

1. Install Git, the GitHub (`gh`) or GitLab (`glab`) CLI, and one agent. Sign
   in to each. A local model through Ollama works as the agent too.
2. Install and open CommandSlate.
3. Choose **Set up a project** and add your folders. They stay where they are.
4. Start a thread: pick the repos and describe a small task.
5. Review the diff, then ask for a pull request or a merge.

## Asking it to ship

Say *"Ship it"* and the thread pushes, opens a pull request in each repo and
merges in order once the checks are green. The access you pick for the thread
sets how much it asks first:

| Access | What happens |
| --- | --- |
| **Full access** (default) | Your ask is the go-ahead. |
| **Ask each time** | Every push, pull request and merge waits for your OK. |

It pushes only the thread's own branches, and never force-pushes.

## Also in the box

- **Pull request review:** read changes, comment on lines and submit a review.
- **Automations:** run bots on a schedule, an event or a webhook.
- **Built-in browser:** click part of a page to send it to the chat.
- **Other computers:** run threads on a second machine.
- **Search and import:** search every thread, and bring in Claude Code and
  Codex chats.
- **Themes and mods:** change how the app looks and what it does.

### Phone app (alpha)

> [!WARNING]
> The phone app is in alpha. It may not work as intended yet.

Read threads, reply and approve tools from your phone. It is off until you turn
it on. See [the phone guide](docs/phone.md).

## Guides

- [Phone (alpha)](docs/phone.md): pairing, and what a phone may do
- [Automations](docs/automations.md): schedules and webhooks
- [Environments](docs/environments.md): threads on other computers
- [Other agents](docs/acp-agents.md): which ones we tried
- [Plugins](docs/plugins/README.md): make a plugin, theme or backdrop

## Privacy

- **No telemetry.** No analytics, crash reports or account.
- **Your code goes only to the agent you chose.** CommandSlate makes no AI
  calls of its own.
- **Your data stays local.** Threads, chats and settings live on your machine.
- **One automatic call:** a check for updates. We count those requests, but
  store no IP address or identifier.
- **Nothing listens until you say so.** Phone access, webhooks and sharing with
  other computers are off by default.

The website counts page views, with no cookies or ad trackers.

## Development

You need Node.js 23.6+, stable Rust and an agent CLI.

```bash
cd client && npm ci
(cd ../rust/engine && cargo build --release)
npm run dev
```

The engine keeps running after the app quits. After pulling changes, quit the
app, then stop and rebuild the engine from `client`. This ends any running
agents. On Windows the file is `cs-engine.exe`.

```bash
../rust/engine/target/release/cs-engine stop
(cd ../rust/engine && cargo build --release)
```

| Folder | What it holds |
| --- | --- |
| `client/` | The desktop app (Electron and React) |
| `rust/engine/` | The engine: threads, chats, git and agent tools |
| `rust/` | Also the Slate agent, voice and git helpers |
| `prompts/` | Every prompt an agent is given |
| `protocol/` | The messages between the app and the engine |
| `tool/` | Build and release scripts |

More on tests, packaging and releases is in
[client/README.md](client/README.md).

## Contributing

Fork it, fix it and open a pull request, with no sign-up. Start with
[CONTRIBUTING.md](CONTRIBUTING.md). For a bigger idea,
[open an issue](https://github.com/commandslate/CommandSlate/issues/new/choose)
first. Report security problems privately: see
[SECURITY.md](https://github.com/commandslate/.github/blob/main/SECURITY.md).

## Licence

[MIT](LICENSE). Third-party licences are in
[THIRD_PARTY_LICENCES.md](THIRD_PARTY_LICENCES.md).
