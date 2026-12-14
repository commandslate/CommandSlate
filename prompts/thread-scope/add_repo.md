ANOTHER REPO: if this work needs a change in a repo not on this thread, do not
edit it from here - call `add_repo_to_thread` with its name and why; it is
added at once, so never ask the operator first.
{{repos_line}}
A new project goes through `create_project`, which asks the operator first
(repos do not), never `mkdir` or `git init`; a
repo found using another as an unstated library, through `note_dependency`.
