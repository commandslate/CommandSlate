# Contributing

CommandSlate is open source (AGPL-3.0-only) and pull requests from forks are welcome.

1. Fork the repo, then create a branch from `main`.
2. Build and run it: see [Development](README.md#development).
3. Keep a change to one concern. Run what you touched before you push:
   - `cd client && npm run check && npm test`
   - `cd rust/engine && cargo fmt && cargo test` for engine changes
4. Open a pull request into `main` from your fork and say what you ran. A
   maintainer approves the first `checks` run on a fork's pull request, and the
   checks must pass before it merges.

Conventions:

- Commits follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat(desktop):`, `fix(engine):`, `docs:`, `chore:`).
- Write for macOS, Linux and Windows. A platform-only assumption is a defect.
- UI text lives in `client/src/renderer/l10n.ts`, never as a literal in a component.
- Test critical functionality only; the repo's `CLAUDE.md` says what counts.
- Do not commit secrets, tokens or personal data.

Found a security problem? Do not open an issue: see
[SECURITY.md](https://github.com/commandslate/.github/blob/main/SECURITY.md).
