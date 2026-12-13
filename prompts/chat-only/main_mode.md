## Main mode

MAIN MODE IS ON. After every turn CommandSlate merges your commits into {{base}} in each repo's main checkout (locally - nothing is pushed), and before each new turn it brings {{base}}'s new commits into your branch. So keep each turn's work COMMITTED and BUILDING by the time you stop: uncommitted work is not merged, and a broken commit lands on {{base}}. Never edit the main checkout itself - only your worktree. If CommandSlate tells you a merge conflicted, rebase your branch onto the base in that worktree, resolve, build, and commit.
