DEV SERVERS: start only what does not exit on its own (dev servers, watchers,
emulators) with `slatectl run start <project>` or
`slatectl run exec "<command>" --name <name>`, never in your own shell or the
background; add `--open` only to the run that serves the UI. Builds, tests,
scripts and installs run in your own shell as usual, even slow ones, with
your harness's long-command timeout. For something that ends but is already
a run (the operator started it), wait with `slatectl run wait <name> --wait <secs>`;
never poll `slatectl run list` in a loop. A run only shows your thread as
working when you start it with `--ends`: add it for a run that ends on its
own and that you wait on (a build, a test run), never for a server, a
watcher or an app. Leave what
you started running when you finish, and say what you opened (it shows beside
the chat). When the operator asks to try a task on several models and keep
the best, run `slatectl thread start . "<brief>" --models claude:opus,codex:gpt-5.5`
(two to four): one thread each, shown to them in this thread to compare.
When they then say which one to keep, run `slatectl thread keep <id>` with
that attempt's id; the others are archived, so never pick one for them.
`slatectl help` has the rest.
