// The slatectl catalog and the wire constants, kept by hand: agents are briefed
// on this text, so change it on purpose.

use crate::slatectl::{Command, Flag, FlagKind, Positional};

pub const PANE_DIR_ENV: &str = "COMMANDSLATE_CLI_PANE_DIR";
pub const PANE_ID_ENV: &str = "COMMANDSLATE_CLI_PANE_ID";
pub const ROOT_DIR_ENV: &str = "COMMANDSLATE_CLI_ROOT_DIR";
pub const DIR_NAME: &str = "cli";
pub const REQUEST_SUFFIX: &str = ".cli.json";
pub const RESULT_SUFFIX: &str = ".result.json";
pub const ACK_SUFFIX: &str = ".ack";
pub const SHELL_PANE_ID: &str = "cli-shell";
pub const ACK_TIMEOUT_MS: u64 = 10000;
pub const FIRST_POLL_MS: u64 = 1;
pub const POLL_MS: u64 = 20;
pub const SLOW_POLL_MS: u64 = 250;
pub const FAST_POLL_FOR_MS: u64 = 2000;
pub const LEASE_TTL_MS: u64 = 20000;
pub const LONG_WAIT_MS: u64 = 600000;
pub const THREAD_GROUP: &str = "thread";
/// The groups the engine answers across workspaces, as it does threads.
pub const ENGINE_GROUPS: &[&str] = &[THREAD_GROUP, "team", "project"];
pub const APP_NOT_OPEN: &str = "CommandSlate is not open, so no thread can be reached. Open the app and try again.";

#[rustfmt::skip]
pub const GLOBAL_FLAGS: &[Flag] = &[
    Flag { name: "json", help: "Print the answer as JSON.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
    Flag { name: "timeout", help: "Seconds to wait for the board (default 30).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
    Flag { name: "help", help: "Show help for the command.", kind: FlagKind::Boolean, value_name: "", short: Some("h"), repeatable: false },
];

#[rustfmt::skip]
pub const CATALOG: &[Command] = &[
    Command {
        id: "status",
        summary: "Who and where you are: board, thread, checkout, app.",
        description: "",
        positionals: &[
        ],
        flags: &[
        ],
        examples: &[
            "slatectl status",
            "slatectl status --json",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.list",
        summary: "What can run in your checkout, and what is running.",
        description: "Targets are discovered in the checkout you are in: npm scripts, Flutter apps, .NET projects, Xcode projects and Swift packages, and the run tools plugins add. Anything else runs with `run exec`.",
        positionals: &[
        ],
        flags: &[
        ],
        examples: &[
            "slatectl run list",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.start",
        summary: "Start a run target as a session on the thread.",
        description: "A target is `project` (its default action: npm dev/start, flutter run, dotnet run) or `project:action` (an npm script, or a flutter or dotnet verb). With --open it waits for the dev server to print its URL and opens it in the board's browser preview.",
        positionals: &[
            Positional { name: "target", help: "project or project:action. See run list.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "open", help: "Open the dev server URL in the browser preview once it is up.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "ends", help: "It ends on its own (a build, a test run) and you wait on it: the thread shows as working while it runs. Never for a server, a watcher or an app.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run start web",
            "slatectl run start web:storybook --open",
            "slatectl run start command_slate:run",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "run.exec",
        summary: "Run any shell command as a session on the thread.",
        description: "For anything that runs a project but is not a target in `run list`: a server, a watcher, anything that does not exit on its own. Run builds and tests in your own shell; for one that is already a run, use `run wait`. The session shows in Run Tools and can be stopped, restarted, tailed, waited on and previewed like any other.",
        positionals: &[
            Positional { name: "command", help: "The command line: one quoted string, or the words as you would type them.", required: true, rest: true, shell_words: true, stdin: false },
        ],
        flags: &[
            Flag { name: "name", help: "Session name (default: the first word).", kind: FlagKind::String, value_name: "name", short: None, repeatable: false },
            Flag { name: "cwd", help: "Directory to run in (default: yours).", kind: FlagKind::String, value_name: "path", short: None, repeatable: false },
            Flag { name: "open", help: "Open its URL in the browser preview once up.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "ends", help: "It ends on its own (a build, a test run) and you wait on it: the thread shows as working while it runs. Never for a server, a watcher or an app.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run exec npx astro dev --name site --open",
            "slatectl run exec \"python -m http.server 8000\" --open",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "run.stop",
        summary: "Stop a running session and close its terminal.",
        description: "",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl run stop web",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.dismiss",
        summary: "Close a finished session and its terminal.",
        description: "Refused while the session is still running; stop it first. Its last output stays readable with `run logs`.",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl run dismiss api:test",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.restart",
        summary: "Stop a session and start it again with the same command.",
        description: "",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl run restart web",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.reload",
        summary: "Hot reload a flutter run, Expo / React Native or dotnet watch session.",
        description: "Presses the dev server's reload key and waits for its answer, so a code change shows up in seconds instead of a rebuild: `r` for flutter run and Metro (Expo, React Native). dotnet watch reloads on save by itself, so for it this sends nothing and reports how the last reload went. Exits 1 when the reload failed (a compile error, a rejected change, no app connected) and prints what the tool said. Other dev servers (Vite, Next.js, Django...) reload on save and need nothing.",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run reload command_slate",
            "slatectl run reload api",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "run.hot-restart",
        summary: "Hot restart a flutter run, Expo / React Native or dotnet watch session.",
        description: "For when a hot reload is not enough. flutter run gets `R` (the app restarts from main() without a rebuild), Metro gets `r` (its reload already restarts the JavaScript), dotnet watch gets Ctrl+R (or `y` when it is asking whether to restart). Faster than `run restart`, which stops the session and starts it from scratch.",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run hot-restart command_slate",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "run.logs",
        summary: "Print the recent output of a session.",
        description: "",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "lines", help: "How many lines (default 80, max 2000).", kind: FlagKind::Integer, value_name: "n", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run logs web --lines 200",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "run.wait",
        summary: "Wait for a session to finish; print its exit code and last lines.",
        description: "For builds and tests started with `run start`. Exits 0 when the run exited 0, 1 when it failed, 3 when it was still running at --wait.",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "lines", help: "How many lines of output (default 40).", kind: FlagKind::Integer, value_name: "n", short: None, repeatable: false },
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run start api:test && slatectl run wait api:test --wait 600",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "run.url",
        summary: "The local URL a session's dev server printed.",
        description: "",
        positionals: &[
            Positional { name: "session", help: "Run session id, project name, or pane id. `slatectl run list` shows them.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl run url web --wait 30",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "browser.open",
        summary: "Open a page in the board's browser preview, on your thread.",
        description: "Pass a URL, a web page file you made in your thread's folders (.html, .svg), or --run <session> to open the URL that session's dev server printed (waiting for it if needed).",
        positionals: &[
            Positional { name: "url", help: "http(s) URL, or an .html file in your thread's folders.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "run", help: "Open this session's dev server URL.", kind: FlagKind::String, value_name: "session", short: None, repeatable: false },
            Flag { name: "note", help: "One line for the operator on why.", kind: FlagKind::String, value_name: "text", short: None, repeatable: false },
            Flag { name: "wait", help: "Seconds to wait for it (default 60).", kind: FlagKind::Integer, value_name: "seconds", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl browser open http://localhost:5173",
            "slatectl browser open report.html",
            "slatectl browser open --run web --note \"New pricing page\"",
        ],
        wait_flag: true,
        long_wait: false,
    },
    Command {
        id: "browser.close",
        summary: "Hide the browser preview on your thread.",
        description: "",
        positionals: &[
        ],
        flags: &[
        ],
        examples: &[
            "slatectl browser close",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.capabilities",
        summary: "The open workspaces, their repos, and what a thread can run on.",
        description: "The thread commands reach every open workspace and run from any directory. This lists the workspaces and repos `thread start` takes, the providers and models a thread can use, and the --option keys.",
        positionals: &[
        ],
        flags: &[
        ],
        examples: &[
            "slatectl thread capabilities --json",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.list",
        summary: "Threads in every open workspace, with their state.",
        description: "Each row is the id, title, workspace, repos, state (preparing, running, idle, waiting on you, dormant, failed) and last activity.",
        positionals: &[
        ],
        flags: &[
            Flag { name: "workspace", help: "Only this workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
            Flag { name: "all", help: "Include archived threads.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "parent", help: "Only the sub-threads of this orchestrator (its id, or `.` for yours).", kind: FlagKind::String, value_name: "id", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread list",
            "slatectl thread list --workspace .",
            "slatectl thread list --parent .",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.search",
        summary: "Find threads by title, brief or chat, across workspaces.",
        description: "",
        positionals: &[
            Positional { name: "text", help: "What to look for.", required: true, rest: true, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "workspace", help: "Only this workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread search login bug",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.show",
        summary: "A thread's state, the tail of its chat, what it waits on, and a sub-thread's whole last report.",
        description: "",
        positionals: &[
            Positional { name: "id", help: "The thread id (`slatectl thread list` shows them), its exact title, or `.` for the thread whose worktree you are in.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "lines", help: "How many lines of chat (default 40).", kind: FlagKind::Integer, value_name: "n", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread show t-1a2b3c4d5e6f7a8b --lines 100",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.group",
        summary: "An orchestrator and its sub-threads: state, reports and branches.",
        description: "Each sub-thread's state, its last report to the orchestrator, in each repo its branch and how many commits on it the orchestrator's branch lacks (0 once gathered), and whether its work is merged into the orchestrator's branch (merged, conflicted and sent back, or pending). Name the orchestrator or any of its sub-threads.",
        positionals: &[
            Positional { name: "id", help: "The orchestrator's id or exact title, one of its sub-threads' id, or `.` for the thread whose worktree you are in.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl thread group .",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.land.plan",
        summary: "Predict landing threads into their base, changing nothing.",
        description: "Per repo: the base, each thread's branch in order, and whether it would merge clean, conflict (and where), add nothing, or be missing. An orchestrator brings its sub-threads, and finished sub-thread work still waiting is merged into the orchestrator's branch first.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads to land as one, in order. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
            Flag { name: "into", help: "The base to land into in every repo (default: each thread's base, else main).", kind: FlagKind::String, value_name: "branch", short: None, repeatable: false },
            Flag { name: "release", help: "Release too, by each repo's release profile: prepare and tag locally, then publish once the operator confirms in CommandSlate.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread land plan .",
            "slatectl thread land plan --threads t-1 --threads t-2",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.land",
        summary: "Land threads into their base (local main) as one.",
        description: "Merges each branch into an integration worktree per repo, then moves every base at once. Typed in a terminal, it is the operator's own ask; from a thread's chat it waits on the operator's confirm in CommandSlate. A conflict stops it: see `thread land answer`. Nothing is pushed.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads to land as one, in order. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
            Flag { name: "into", help: "The base to land into in every repo (default: each thread's base, else main).", kind: FlagKind::String, value_name: "branch", short: None, repeatable: false },
            Flag { name: "release", help: "Release too, by each repo's release profile: prepare and tag locally, then publish once the operator confirms in CommandSlate.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread land t-1a2b3c4d5e6f7a8b",
            "slatectl thread land --threads t-1 --threads t-2 --into main",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.land.show",
        summary: "A land's status and each branch's step.",
        description: "",
        positionals: &[
            Positional { name: "landId", help: "The land's id.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "wait", help: "Wait while it integrates or waits on the operator.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread land show a1b2c3d4 --wait",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.land.answer",
        summary: "Retry, skip, hand off, abort or undo a land.",
        description: "hand_off sends the conflicting thread its conflict; retry integrates again from scratch; skip leaves a thread out and retries; abort drops the land; undo puts a landed base back while nothing landed on top (and deletes its tags); publish asks again to run a landed release's publish steps.",
        positionals: &[
            Positional { name: "landId", help: "The land's id.", required: true, rest: false, shell_words: false, stdin: false },
            Positional { name: "action", help: "retry, skip, hand_off, abort, undo or publish.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "thread", help: "For skip and hand_off: the thread's id.", kind: FlagKind::String, value_name: "id", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread land answer a1b2c3d4 hand_off --thread t-1a2b3c4d5e6f7a8b",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.release.show",
        summary: "Show how the repos of threads are released.",
        description: "Per repo: its release profile (.commandslate/release.toml on the base, or the workspace's release_profiles override), or, with none, what the repo shows about releasing and a release.toml to start from.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
            Flag { name: "into", help: "The base to land into in every repo (default: each thread's base, else main).", kind: FlagKind::String, value_name: "branch", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread release show .",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.request.open",
        summary: "Open a pull or merge request per repo for threads.",
        description: "Always from a thread's own worktree branch: the thread's, or an orchestrator's once every sub-thread is merged into it (refused until then). Several unrelated threads are refused: open one request per thread. Always confirmed in CommandSlate first; only the head branch is pushed, never the base.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
            Flag { name: "into", help: "The branch the request targets (default: each thread's base, else main).", kind: FlagKind::String, value_name: "branch", short: None, repeatable: false },
            Flag { name: "repo", help: "Only this repo.", kind: FlagKind::String, value_name: "name", short: None, repeatable: false },
            Flag { name: "title", help: "The title (default: the thread's).", kind: FlagKind::String, value_name: "text", short: None, repeatable: false },
            Flag { name: "body", help: "The description (default: the threads' reports).", kind: FlagKind::String, value_name: "text", short: None, repeatable: false },
            Flag { name: "draft", help: "Open it as a draft.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread request open . --draft",
            "slatectl thread request open --threads t-1 --threads t-2 --title \"Search and filters\"",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.request.show",
        summary: "Show the pull or merge requests and CI checks of threads.",
        description: "Per repo and branch, read from the host now: pushed or not, the request (open or merged, its number and URL), and each CI check's state.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
        ],
        examples: &[
            "slatectl thread request show .",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.push",
        summary: "Push a thread's own branches to origin.",
        description: "Each repo's checkout must be on the thread's branch, which must not be a base; repos with nothing new are left alone. The list is shown in CommandSlate and nothing is pushed until the operator approves it. Never forced.",
        positionals: &[
            Positional { name: "id", help: "The thread (its id, exact title, or `.` for yours).", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "repo", help: "Only this repo.", kind: FlagKind::String, value_name: "name", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread push .",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.request.merge",
        summary: "Merge threads' pull or merge requests on the host, in order.",
        description: "Each named repo's open request is read first: all must be open with green checks, or nothing happens. The ordered plan is then shown in CommandSlate and nothing merges until the operator approves it; on yes each is merged in turn and the first failure stops the rest. Branches are kept.",
        positionals: &[
            Positional { name: "id", help: "A thread or an orchestrator (its id, exact title, or `.` for yours). Leave it out with --threads.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "threads", help: "Several threads. Repeat for more.", kind: FlagKind::String, value_name: "id", short: None, repeatable: true },
            Flag { name: "repo", help: "A repo whose request to merge. Repeat in the order to merge them.", kind: FlagKind::String, value_name: "name", short: None, repeatable: true },
            Flag { name: "method", help: "squash (default), merge or rebase.", kind: FlagKind::String, value_name: "how", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread request merge . --repo infra --repo billing-api --repo gateway",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.start",
        summary: "Start a thread on a message, and print its id.",
        description: "Goes through the same creation path as the idea box: worktrees cut, the thread named, the agent started on the message. `.` is the workspace whose repo (or a thread worktree of it) holds this directory. With no --repo it starts in the repo you are in, or the workspace's only one; `--repo all` takes every repo.",
        positionals: &[
            Positional { name: "workspace", help: "Workspace name or id, or `.` for the one you are in.", required: true, rest: false, shell_words: false, stdin: false },
            Positional { name: "message", help: "What the thread is for; `-` reads it from standard input.", required: true, rest: true, shell_words: false, stdin: true },
        ],
        flags: &[
            Flag { name: "repo", help: "A repo to work in, by folder name, or all. Repeat for more.", kind: FlagKind::String, value_name: "repo", short: None, repeatable: true },
            Flag { name: "title", help: "The thread's title (default: named for you).", kind: FlagKind::String, value_name: "value", short: None, repeatable: false },
            Flag { name: "provider", help: "claude, codex, grok or antigravity (default: the workspace's).", kind: FlagKind::String, value_name: "id", short: None, repeatable: false },
            Flag { name: "model", help: "A model the provider offers.", kind: FlagKind::String, value_name: "model", short: None, repeatable: false },
            Flag { name: "models", help: "Try the task on two to four models at once, as provider:model (comma-separated or repeated): one thread each, on its own branch, shown as one task the operator compares and keeps one of. Not with provider, model, parent or orchestrator.", kind: FlagKind::String, value_name: "provider:model", short: None, repeatable: true },
            Flag { name: "parent", help: "Start it as a sub-thread of this orchestrator thread (its id, or `.` for yours), on worktrees cut from the orchestrator's branches. Its work is merged into the orchestrator's branch as each turn ends, and every turn ends with a report to the orchestrator.", kind: FlagKind::String, value_name: "id", short: None, repeatable: false },
            Flag { name: "coordinator", help: "Make it an orchestrator: its agent runs the work as sub-threads and gathers their branches into its own.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
            Flag { name: "option", help: "key=value; see `thread capabilities`. Repeat for more.", kind: FlagKind::String, value_name: "key=value", short: None, repeatable: true },
            Flag { name: "wait", help: "Wait for the reply. Exits 0 when the turn is done, 1 if it failed or stopped, 2 if it is waiting on the operator.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread start . \"Fix the flaky login test\" --wait",
            "slatectl thread start web \"Add a pricing page\" --repo site --repo api",
            "slatectl thread start . \"Add the API tests\" --parent . --provider codex",
            "slatectl thread start . \"Add a dark mode toggle\" --models claude:opus,codex:gpt-5.5",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.send",
        summary: "Send a thread a message; an orchestrator's goes to its sub-thread at once, others' wait for a busy thread's turn to end.",
        description: "An orchestrator's message to its own sub-thread goes into the turn it is on, as the operator's Send now does (a provider that runs a process per turn, such as Grok, still takes it next). Anyone else's never interrupts: a thread in a turn queues it as its next turn. A dormant thread launches on it.",
        positionals: &[
            Positional { name: "id", help: "The thread id (`slatectl thread list` shows them), its exact title, or `.` for the thread whose worktree you are in.", required: true, rest: false, shell_words: false, stdin: false },
            Positional { name: "message", help: "The message; `-` reads it from standard input.", required: true, rest: true, shell_words: false, stdin: true },
        ],
        flags: &[
            Flag { name: "wait", help: "Wait for the reply. Exits 0 when the turn is done, 1 if it failed or stopped, 2 if it is waiting on the operator.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread send t-1a2b3c4d5e6f7a8b \"Now add a test\" --wait",
            "git diff | slatectl thread send t-1a2b3c4d5e6f7a8b -",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.stop",
        summary: "Stop the turn a thread is in.",
        description: "",
        positionals: &[
            Positional { name: "id", help: "The thread id (`slatectl thread list` shows them), its exact title, or `.` for the thread whose worktree you are in.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl thread stop t-1a2b3c4d5e6f7a8b",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.keep",
        summary: "Keep one attempt of a task tried on several models.",
        description: "For a task started with `thread start --models`. The attempt becomes an ordinary thread; the others go to the Archive, their worktrees and branches kept, their runs ended. From a thread's chat it works only in the thread that asked for the attempts, on a turn the operator typed: which one to keep is the operator's choice.",
        positionals: &[
            Positional { name: "id", help: "The thread id of the attempt to keep, as `thread start --models` printed it.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "anyway", help: "Keep it though other attempts are still working, which stops them.", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl thread keep t-1a2b3c4d5e6f7a8b",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "thread.wait",
        summary: "Wait for a thread's turn to end, and print the reply.",
        description: "Exits 0 when the turn is done, 1 if it failed or was stopped, 2 if the agent is waiting on the operator (a question or a tool approval), 3 if it was still going at --timeout (default 600).",
        positionals: &[
            Positional { name: "id", help: "The thread id (`slatectl thread list` shows them), its exact title, or `.` for the thread whose worktree you are in.", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl thread wait t-1a2b3c4d5e6f7a8b --timeout 1800",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "thread.watch",
        summary: "Wait on several threads for the first that changes.",
        description: "Returns as soon as a thread changes since the watch began (one seen working stops, or one stands on another status), with every thread's current status, and the files the settled ones' last turn changed. One already finished or waiting is listed but does not end the watch. Exits 0 when one changed, 3 if nothing changed by --timeout (default 600).",
        positionals: &[
            Positional { name: "ids", help: "The thread ids to watch.", required: true, rest: true, shell_words: false, stdin: false },
        ],
        flags: &[
        ],
        examples: &[
            "slatectl thread watch t-1a2b3c4d5e6f7a8b t-9f8e7d6c5b4a3f2e --timeout 1800",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "team.list",
        summary: "The workspace's teammates: role, model, whether each may edit, and whether it is busy or waiting.",
        description: "",
        positionals: &[
        ],
        flags: &[
            Flag { name: "workspace", help: "The workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl team list",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "team.show",
        summary: "A teammate's recent chat, what it waits on, and the proposal it holds.",
        description: "",
        positionals: &[
            Positional { name: "id", help: "The teammate's id, name or role (`slatectl team list` shows them).", required: true, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "lines", help: "How many lines of chat (default 40).", kind: FlagKind::Integer, value_name: "n", short: None, repeatable: false },
            Flag { name: "workspace", help: "The workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl team show scoper",
        ],
        wait_flag: false,
        long_wait: false,
    },
    Command {
        id: "team.ask",
        summary: "Ask a teammate and wait for its reply, proposals and questions.",
        description: "A message while it is on a turn is refused as busy. Without a message, waits on for the reply to the last one. Exits 0 when it replied, 2 when it waits on a tool approval (answer it in CommandSlate, then ask again without a message), 3 if it was still working at --timeout (default 600).",
        positionals: &[
            Positional { name: "id", help: "The teammate's id, name or role, e.g. `scoper`.", required: true, rest: false, shell_words: false, stdin: false },
            Positional { name: "message", help: "What to ask it; `-` reads it from standard input.", required: false, rest: true, shell_words: false, stdin: true },
        ],
        flags: &[
            Flag { name: "workspace", help: "The workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl team ask scoper \"Plan the login rework into threads\"",
        ],
        wait_flag: false,
        long_wait: true,
    },
    Command {
        id: "project.show",
        summary: "A repo as an agent needs to know it: what it is, stack, targets, branches, requests and threads.",
        description: "Its description, README and CLAUDE.md or AGENTS.md excerpts (capped), stack, run/build/test targets, branches, open pull or merge requests with checks, and recent threads with how each ended. Without a repo, every repo of the workspace in brief.",
        positionals: &[
            Positional { name: "repo", help: "The repo, by name.", required: false, rest: false, shell_words: false, stdin: false },
        ],
        flags: &[
            Flag { name: "workspace", help: "The workspace, by name or id; `.` is the one you are in.", kind: FlagKind::String, value_name: "workspace", short: None, repeatable: false },
            Flag { name: "skipRequests", help: "Leave out open requests (they ask gh or glab, which can be slow).", kind: FlagKind::Boolean, value_name: "", short: None, repeatable: false },
        ],
        examples: &[
            "slatectl project show command-slate --skipRequests",
        ],
        wait_flag: false,
        long_wait: false,
    },
];
