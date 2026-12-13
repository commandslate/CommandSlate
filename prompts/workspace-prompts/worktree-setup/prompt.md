Set up an isolated worktree for this task on branch `{{branch_name}}`.

Run `pwd` and `git worktree list` BEFORE any git mutation, and never touch the
primary checkout — the director or operator may be using it.

1. Bring `main` current FIRST: `git fetch`, then fast-forward local `main` to
   `origin/main`.
2. Create the worktree OFF `main`:
   `git worktree add -b {{branch_name}} <path> main`
   - The branch is ALWAYS type-prefixed (`feature/`, `hotfix/`, `chore/`,
     `docs/`, `refactor/`, ...) chosen by the work type. NEVER work directly
     on `main`, never an unprefixed name, never your worker id.
   - KEEP THE PATH SHORT: `{{worktrees_root}}/<short-repo>-{{pane_id}}`, where
     <short-repo> is the repo's initials (`command-slate` -> `cs`). Do NOT put
     the task name in the path. On Windows a build inside a long worktree path
     runs past MAX_PATH and fails deep in CMake or node_modules with an error
     that names no cause.
   - Your pane id ({{pane_id}}) goes in that leaf WHOLE, never shortened, so
     CommandSlate can attribute the worktree to you.
3. Do ALL work inside the worktree. Re-check `pwd` before each git command —
   a shell can reset cwd to the primary checkout between commands.
4. Push the branch when you finish so its work is on the remote.
