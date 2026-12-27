# Changelog

The main changes to the CommandSlate desktop app, newest first. Small fixes and
releases before 0.1.24 are in the
[git history](https://github.com/commandslate/CommandSlate/commits/main).

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.36] - 2026-12-27

### Added

- Open a folder from anywhere on the computer as a project, from the New
  project box.

### Changed

- When the engine is older than the app, the ways to add folders stay on screen
  and say why they wait.

## [0.1.35] - 2026-12-27

### Added

- A new project needs only a name. Add folders to it from anywhere on the
  computer; they stay where they are.

## [0.1.34] - 2026-12-27

### Added

- Review a pull request in the app: read the changes, comment on lines and
  submit the review. The draft is kept.
- Phone access over your own Tailscale network: read threads, reply, stop a
  turn, answer questions and allow or deny a tool. Off by default. See
  [docs/phone.md](docs/phone.md).
- Webhooks that start an automation. See
  [docs/automations.md](docs/automations.md).
- Automations run with the app window closed, and can start when you sign in
  (off by default).
- Snooze a thread, and have merged or quiet threads tidied out of the list.
- Edit any text file of a thread's checkout in the Explorer. A save never writes
  over a file that changed since it was read.
- Each sub-agent's conversation in an Agents tab, with a Stop of its own.
- Stash a draft with Ctrl+S (Cmd+S), and press Up in an empty composer to go
  back through sent messages.

### Fixed

- An added ACP agent asks before it runs tools when the project is on Ask each
  time.
- A repo worked in place on Linux runs in its own folder when its path has
  capitals.

## [0.1.33] - 2026-12-27

### Added

- Point at something on a Browser page to send it to the chat.
- Watch a thread's pull requests: failed checks, conflicts, comments, and a
  merge or close wake the thread. Off by default.
- Run any agent that speaks the Agent Client Protocol, added by its command.
  See [docs/acp-agents.md](docs/acp-agents.md).
- Search what was said across every thread, from the palette.
- Import conversations from Claude Code and Codex as threads.

## [0.1.32] - 2026-12-25

### Changed

- Long chats open and send faster, and so does the thread list.

## [0.1.31] - 2026-12-24

### Added

- Ask for a thread straight from the Threads home.

## [0.1.30] - 2026-12-24

### Changed

- The project hub opens on one question and a prompt box.

## [0.1.29] - 2026-12-24

### Added

- The model picker shows which version each Claude model is on.

### Fixed

- Slate recovers from replies that break off, and honours its tool limits.

## [0.1.28] - 2026-12-24

### Security

- Sites opened in the Browser are refused the camera, location and app launches.
- Every redirect of a plugin's request is held to the hosts it was permitted.

## [0.1.27] - 2026-12-23

### Added

- Add, drag and remove whole lines in thread rows.

## [0.1.25] - 2026-12-23

### Added

- Slate, our own agent, which runs local models through Ollama. Download them
  in Settings > Local models.

## [0.1.24] - 2026-12-23

### Changed

- The default dark theme is a neutral grey.
