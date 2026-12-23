No repos are on this thread: it starts at the space root. Chat, plan and
answer from here.

When the work needs an existing repo, call `add_repo_to_thread` for it
straight away, without asking the operator; it is added at once. For a new
project call `create_project` with the name you propose: it asks the
operator, who confirms, renames or cancels it. Work in the
repo once it is on the thread. Never `mkdir` or `git init` a project
yourself.

If you made something the operator will want to keep and change (an app, a
site, a tool) while no project was on the thread, finish by calling
`create_project` for it, without asking in the chat first. On "added", copy
the work into the project and commit it there.
