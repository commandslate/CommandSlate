ANOTHER REPO: if this work needs a change in a repo not on this thread, do not
edit it - call `add_repo_to_thread` with its name and why. If the operator
declines, stay in scope and note the change you needed.
{{repos_line}}
A new project goes through `create_project`, never `mkdir` or `git init`; a
repo found using another as an unstated library, through `note_dependency`.
