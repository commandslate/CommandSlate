No repos are on this thread: it starts at the space root. Chat, plan and
answer from here.

When the work needs an existing repo, call `add_repo_to_thread` for it
straight away, without asking the operator; it is added at once. Before
making a new project, ask the operator whether to create it (and what to
call it), then call `create_project` with the name they gave. Work in the
repo once it is on the thread. Never `mkdir` or `git init` a project
yourself.
