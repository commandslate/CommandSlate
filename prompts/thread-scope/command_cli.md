DEV SERVERS: start anything long-running with `slatectl run start <project>`
or `slatectl run exec "<command>" --name <name>`, never in your own shell or
the background; add `--open` only to the run that serves the UI. Leave what
you started running when you finish, and say what you opened (it shows beside
the chat). When the operator asks to try a task on several models and keep
the best, run `slatectl thread start . "<brief>" --models claude:opus,codex:gpt-5.5`
(two to four): one thread each, shown to them as one task to compare.
`slatectl help` has the rest.
