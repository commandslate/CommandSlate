# rust/git-probe

- `rust/git-probe/` — the in-process git probes: a Rust crate over gix
  (gitoxide). It answers `git status`, `git diff --numstat -M`,
  ahead/behind and the worktree manager's per-row facts in the CLI's own
  output format, so callers parse it as they parse git.
- **The read layer** (`src/read/`, `api::read::git_read`): each module
  answers only the argv shapes it knows, byte for byte and exit code for
  exit code as the CLI; any other shape is `Ok(None)` and git runs. A new
  flag is unsupported until a module parses it. Writes are never in
  `READS`. A caller that passes its own environment always runs git.
- cs-engine (`rust/engine`) is its only user: it depends on this crate by
  path and serves the read layer over its wire (`git1`), through `git_read`
  and the crate-root `read_command`. A change here changes the engine's
  answers too; build and test both.
- **Parity is the rail**: `tests/parity.rs` runs every answered shape against
  the real git on scratch repos and compares stdout bytes, stderr and exit
  code, and checks the shapes left to git stay unanswered. Add a read shape
  together with its case there. It needs `git` on PATH.
