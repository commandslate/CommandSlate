<div align="center">

<img src="assets/branding/commandslate-mark-1024.png" alt="CommandSlate" width="96" height="96">

# CommandSlate

**A better way to run your agents.**

A desktop app for running AI coding agents in parallel, across all your repos.
Free, open source and privacy first. In beta.

[Website](https://commandslate.ai) · [Download](#download) · [Quick start](#quick-start) · [Development](#development) · [Changelog](CHANGELOG.md)

<img src="assets/screenshots/hero.jpg" alt="CommandSlate with a project's threads in the sidebar, an agent's chat in the middle, and the page it built beside its diff on the right" width="900">

</div>

## Features

- **Parallel threads:** each gets its own branch and worktree in every repo it
  edits.
- **Your own agents:** Claude Code, Codex, Grok, Antigravity, Muse Code, local
  models through [Ollama](https://ollama.com), or [any ACP agent](docs/acp-agents.md).
- **You decide what ships:** agents push and merge only when you ask.
- **Pull request review:** on GitHub and GitLab.
- **[Automations](docs/automations.md):** run bots on a schedule, an event or a
  webhook.
- **[Other computers](docs/environments.md):** run threads on a second machine.
- **[Plugins and themes](docs/plugins/README.md):** change how it looks and
  works.
- **[Phone app](docs/phone.md) (alpha):** may not work as intended yet.

## Download

Get it from [commandslate.ai](https://commandslate.ai).

- **Windows:** x64. Not signed yet, so Windows may warn you.
- **macOS:** Apple Silicon, macOS 14 or later.
- **Linux:** x86_64, as an AppImage or `.deb`.

## Quick start

1. Install Git, the GitHub (`gh`) or GitLab (`glab`) CLI, and one agent. Sign
   in to each.
2. Open CommandSlate, choose **Set up a project** and add your folders.
3. Start a thread and describe a small task.
4. Review the diff, then ask for a pull request.

## Privacy

No telemetry and no account. Your code goes only to the agent you chose, and
your chats stay on your machine. The only call the app makes on its own is a
check for updates.

## Development

You need Node.js 23.6+, stable Rust and an agent CLI.

```bash
cd client && npm ci
(cd ../rust/engine && cargo build --release)
npm run dev
```

The engine keeps running after the app quits. After pulling changes, run
`../rust/engine/target/release/cs-engine stop` from `client`, then build it
again. This ends any running agents.

See [client/README.md](client/README.md) for tests and packaging, and
[CONTRIBUTING.md](CONTRIBUTING.md) to send a change.

## Licence

Copyright (C) 2026 CommandSlate.

[GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`).
[Third-party licences](THIRD_PARTY_LICENCES.md).
