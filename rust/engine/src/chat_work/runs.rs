// A chat's builds and background runs (build1, bgw1): which steps get the
// live build card, what the card says, and the background commands and
// monitors, from `ShellTaskStarted` to `ShellTaskEnded`.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::{Map, Value};

use crate::build_run::{background_output_path, describe_build_run, read_build_progress, BuildOutcome, BuildProgress, BuildRun, RunKind};
use crate::chat::{collapse_js_ws, dart_trim};

/// Shell tools by their own name, Grok's included.
const SHELL_TOOLS: [&str; 11] = [
    "bash",
    "shell",
    "powershell",
    "pwsh",
    "cmd",
    "terminal",
    "run_command",
    "run_terminal_cmd",
    "run_terminal_command",
    "execute_command",
    "local_shell",
];

/// A tool's own name, its MCP server prefix off, lower-cased.
pub fn bare(name: &str) -> String {
    dart_trim(name.rsplit("__").next().unwrap_or(name)).to_lowercase()
}

pub fn is_monitor(name: &str) -> bool {
    bare(name) == "monitor"
}

/// CommandSlate's `wait_for_background`: the agent says which of its
/// background runs it waits on.
pub fn is_wait(name: &str) -> bool {
    bare(name) == "wait_for_background"
}

pub fn is_shell(name: &str) -> bool {
    SHELL_TOOLS.contains(&bare(name).as_str())
}

/// The command a call runs, a shell wrapper peeled off.
pub fn shell_command(args: &Map<String, Value>) -> Option<String> {
    for key in ["command", "cmd", "script", "commandLine"] {
        let Some(value) = args.get(key).filter(|v| !v.is_null()) else {
            continue;
        };
        let text = match value {
            Value::Array(parts) => parts
                .iter()
                .map(|p| match p {
                    Value::String(s) => s.clone(),
                    Value::Null => String::new(),
                    other => other.to_string(),
                })
                .collect::<Vec<_>>()
                .join(" "),
            Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        let trimmed = dart_trim(&text);
        if !trimmed.is_empty() {
            return Some(unwrap_shell_command(trimmed));
        }
    }
    None
}

/// `bash -lc "cargo test"` is `cargo test`.
pub fn unwrap_shell_command(command: &str) -> String {
    let mut current = dart_trim(command).to_string();
    for _ in 0..3 {
        match unwrap_once(&current) {
            Some(inner) => current = dart_trim(&inner).to_string(),
            None => break,
        }
    }
    current
}

fn unwrap_once(command: &str) -> Option<String> {
    const SHELLS: [&str; 7] = ["pwsh", "powershell", "bash", "sh", "zsh", "dash", "cmd"];
    const FLAGS: [&str; 7] = ["-command", "-c", "-lc", "-ic", "-lic", "/c", "/k"];
    let words = words(command);
    if words.len() < 2 || !SHELLS.contains(&bare_word(&words[0]).as_str()) {
        return None;
    }
    for i in 1..words.len() - 1 {
        let word = words[i].to_lowercase();
        if word == "-encodedcommand" || word == "-e" {
            return None;
        }
        if FLAGS.contains(&word.as_str()) {
            let rest = words[i + 1..].join(" ");
            let rest = dart_trim(&rest);
            return (!rest.is_empty()).then(|| rest.to_string());
        }
    }
    None
}

/// A command word without its path or Windows extension.
fn bare_word(word: &str) -> String {
    let w: String = word.chars().filter(|c| *c != '"' && *c != '\'').collect();
    let w = w.rsplit(['/', '\\']).next().unwrap_or(&w).to_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".ps1"] {
        if let Some(stem) = w.strip_suffix(ext) {
            return stem.to_string();
        }
    }
    w
}

/// Split on spaces and tabs, a quoted run kept together.
fn words(command: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut buffer = String::new();
    let mut quote: Option<char> = None;
    for ch in command.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                buffer.push(ch);
            }
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            continue;
        }
        if ch == ' ' || ch == '\t' {
            if !buffer.is_empty() {
                out.push(std::mem::take(&mut buffer));
            }
            continue;
        }
        buffer.push(ch);
    }
    if !buffer.is_empty() {
        out.push(buffer);
    }
    out
}

/// The call's description, a build's name, or the command's first words.
pub fn work_label(name: &str, args: &Map<String, Value>, env: &[(String, String)]) -> String {
    let described = args.get("description").and_then(Value::as_str).map(|s| dart_trim(&collapse_js_ws(s)).to_string()).filter(|s| !s.is_empty());
    if let Some(described) = described {
        return described;
    }
    let command = shell_command(args);
    if let Some(run) = describe_build_run(command.as_deref(), None, cfg!(windows), env) {
        return run.label;
    }
    match command {
        None => bare(name),
        Some(c) => c.split_whitespace().take(4).collect::<Vec<_>>().join(" "),
    }
}

/// A build step the chat follows: what the card needs from the step, its
/// result and the harness's word on it.
#[derive(Clone, Debug)]
pub struct Build {
    pub message_id: String,
    pub run: BuildRun,
    /// A monitor is backgrounded whether or not its file is known yet.
    pub monitor: bool,
    pub started_at: i64,
    pub resolved_at: Option<i64>,
    /// The raw result, once it came.
    pub result: Option<String>,
    pub is_error: bool,
    /// The turn ended before the step reported back.
    pub stopped: bool,
    /// What the CLI streamed while the step ran (`ToolProgress`).
    pub live_output: String,
    pub elapsed_seconds: Option<i64>,
    pub task_status: Option<String>,
    pub task_exit_code: Option<i64>,
    pub task_ended_at: Option<i64>,
}

/// The build a call to [name] runs, or None. [result] adds a
/// backgrounded run's output file.
pub fn build_run_of(name: &str, args: &Map<String, Value>, result: Option<&str>, env: &[(String, String)]) -> Option<BuildRun> {
    if is_monitor(name) {
        return Some(BuildRun {
            label: work_label(name, args, env),
            kind: RunKind::Monitor,
            command: shell_command(args).unwrap_or_default(),
            output_path: background_output_path(result),
            log_path: None,
            exit_echo: None,
            exit_code_is_builds: true,
            run_session: None,
        });
    }
    if !is_shell(name) {
        return None;
    }
    let command = shell_command(args);
    if let Some(command) = command.as_deref().filter(|c| is_slatectl_run(c)) {
        return slatectl_run(command, result?, env);
    }
    describe_build_run(command.as_deref(), result, cfg!(windows), env)
}

/// `slatectl run exec …` or `slatectl run start …`, anywhere in the command
/// (after a `cd`, say), but not `run list`, `logs` or `wait`.
pub fn is_slatectl_run(command: &str) -> bool {
    let words = words(command);
    words.windows(3).any(|w| bare_word(&w[0]) == "slatectl" && w[1] == "run" && (w[2] == "exec" || w[2] == "start"))
}

/// The run card for a `slatectl run` step (runcard1), once its [result]
/// says what started: "Started NAME:ACTION (SID)" then "Command: …". Its
/// kind and verb are those of the command it runs; its name is the run's.
fn slatectl_run(command: &str, result: &str, env: &[(String, String)]) -> Option<BuildRun> {
    static STARTED: OnceLock<Regex> = OnceLock::new();
    static RUNS: OnceLock<Regex> = OnceLock::new();
    let started = STARTED.get_or_init(|| Regex::new(r"(?m)^Started (\S+) \(([A-Za-z0-9_-]+)\)\s*$").unwrap());
    let runs = RUNS.get_or_init(|| Regex::new(r"(?m)^Command: (.+)$").unwrap());
    let caps = started.captures(result)?;
    let title = caps[1].to_string();
    let sid = caps[2].to_string();
    let inner = runs.captures(result).map(|c| dart_trim(&c[1]).to_string()).unwrap_or_else(|| command.to_string());
    let kind = describe_build_run(Some(&inner), None, cfg!(windows), env).map_or(RunKind::Command, |r| r.kind);
    let name = title.strip_suffix(":exec").unwrap_or(&title).to_string();
    Some(BuildRun {
        label: name,
        kind,
        command: inner,
        output_path: None,
        log_path: None,
        exit_echo: None,
        // The session's exit code is the whole command's.
        exit_code_is_builds: true,
        run_session: Some(sid),
    })
}

impl Build {
    pub fn background(&self) -> bool {
        self.monitor || self.run.is_background()
    }

    pub fn resolved(&self) -> bool {
        self.result.is_some() || self.stopped
    }

    /// Whether the step keeps its card: a failed foreground run folds back
    /// among the turn's commands, red.
    pub fn has_card(&self) -> bool {
        self.monitor || !(self.result.is_some() && self.is_error && !self.background())
    }

    /// A build's progress as of now: [log] is the file the output goes
    /// to, [harness] the harness's own file when the output was redirected
    /// away from it; [live] whether the session that ran it is still there.
    pub fn progress(&self, log: Option<&str>, harness: Option<&str>, live: bool) -> BuildProgress {
        let run = &self.run;
        let echo = run.exit_echo.as_ref();
        let background = self.background();
        let mut status = self.task_status.clone();
        if background && run.output_path.is_none() && status.is_none() {
            if self.result.is_some() && self.is_error {
                // The call itself failed: no task started.
                status = Some("failed".into());
            } else if !live {
                // No recorded end, and its session is gone: it went with it.
                status = Some("stopped".into());
            }
        }
        let mut code = self.task_exit_code;
        let mut verdict = None;
        let mut from_result = None;
        if !background && self.resolved() {
            let result = self.result.as_deref().unwrap_or("");
            let read = read_build_progress(result, echo);
            verdict = Some(read.clone());
            from_result = Some(read);
            status = Some(
                if self.stopped {
                    "stopped"
                } else if self.is_error {
                    "failed"
                } else {
                    "completed"
                }
                .into(),
            );
            static STATED: OnceLock<Regex> = OnceLock::new();
            let stated = STATED
                .get_or_init(|| Regex::new(r"^Exit code (-?\d+)").unwrap())
                .captures(result.trim_start())
                .and_then(|c| c[1].parse::<i64>().ok());
            code = match stated {
                Some(c) => Some(c),
                None if self.is_error => code,
                None => None,
            };
        } else if let Some(text) = harness.filter(|t| !t.is_empty()) {
            verdict = Some(read_build_progress(text, echo));
        }
        let output = match (log.filter(|t| !t.is_empty()), self.live_output.is_empty() || self.resolved()) {
            (Some(text), _) => read_build_progress(text, echo),
            // A foreground build has no file, but the CLI may stream its output.
            (None, false) => read_build_progress(&self.live_output, echo),
            (None, true) => from_result.unwrap_or(BuildProgress {
                outcome: BuildOutcome::Running,
                lines: Vec::new(),
                phase: None,
                exit_code: None,
                echoed: false,
            }),
        };
        let judged = judge_build(run, output, verdict.as_ref(), status.as_deref(), code);
        // A run nobody is left to finish does not run on.
        if judged.outcome == BuildOutcome::Running && !live {
            return BuildProgress { outcome: BuildOutcome::Stopped, exit_code: None, ..judged };
        }
        judged
    }
}

/// Lines a build tool prints when it broke, consulted only when the exit
/// code in hand is not the build's.
fn failure_patterns() -> &'static [Regex] {
    static RES: OnceLock<Vec<Regex>> = OnceLock::new();
    RES.get_or_init(|| {
        [
            r"(?i)build process failed",
            r"^\s*BUILD FAILED\b",
            r"^\s*Build FAILED\.",
            r"^\s*FAILURE: Build failed",
            r"^\s*npm ERR!",
            r"(?i)Some tests failed",
            r"^\s*test result: FAILED",
            r"^\s*FAIL\b",
            r"^=+ .*\b\d+ (failed|errors?)\b",
            r"^\d+ issues? found\.",
            r"(?i)^\s*(fatal )?error(\[[A-Z]?\d+\])?\s*:",
            r"(?i):\s*(fatal )?error( [A-Z]+\d+)?\s*:",
        ]
        .iter()
        .map(|p| Regex::new(p).unwrap())
        .collect()
    })
}

/// The card's verdict on [run]. [output] is what to show,
/// [verdict] where the exit code is read when that is elsewhere, the task's
/// status and code the CLI's word when no file has a code.
pub fn judge_build(
    run: &BuildRun,
    output: BuildProgress,
    verdict: Option<&BuildProgress>,
    task_status: Option<&str>,
    task_exit_code: Option<i64>,
) -> BuildProgress {
    let from = verdict.unwrap_or(&output);
    let (echoed, from_outcome, from_code) = (from.echoed, from.outcome, from.exit_code);
    let settle = |outcome: BuildOutcome, code: Option<i64>| BuildProgress {
        outcome,
        lines: output.lines.clone(),
        phase: output.phase.clone(),
        exit_code: code,
        echoed: false,
    };
    let code: Option<i64>;
    let trusted: bool;
    if echoed {
        code = from_code;
        trusted = true;
    } else if from_outcome == BuildOutcome::Stopped {
        return settle(BuildOutcome::Stopped, None);
    } else if from_code.is_some() {
        code = from_code;
        trusted = run.exit_code_is_builds;
    } else if let Some(status) = task_status {
        match status {
            "killed" | "stopped" => return settle(BuildOutcome::Stopped, None),
            "completed" => code = Some(task_exit_code.unwrap_or(0)),
            "failed" => {
                code = task_exit_code;
                if code.is_none_or(|c| c == 0) {
                    return settle(BuildOutcome::Failed, None);
                }
            }
            _ => return settle(BuildOutcome::Running, None),
        }
        trusted = run.exit_code_is_builds;
    } else {
        return settle(BuildOutcome::Running, None);
    }
    if code != Some(0) {
        return settle(BuildOutcome::Failed, if trusted { code } else { None });
    }
    if !trusted && output.lines.iter().any(|l| failure_patterns().iter().any(|p| p.is_match(l))) {
        return settle(BuildOutcome::Failed, None);
    }
    settle(BuildOutcome::Succeeded, if trusted { Some(0) } else { None })
}

/// Where a background run has got to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkStatus {
    Running,
    Completed,
    Failed,
    Stopped,
}

impl WorkStatus {
    pub fn name(self) -> &'static str {
        match self {
            WorkStatus::Running => "running",
            WorkStatus::Completed => "completed",
            WorkStatus::Failed => "failed",
            WorkStatus::Stopped => "stopped",
        }
    }

    /// A live run's status from its word and exit code; an unknown word reads as a good end.
    pub fn of(status: &str, exit_code: Option<i64>) -> WorkStatus {
        match status {
            "killed" | "stopped" => WorkStatus::Stopped,
            "failed" => WorkStatus::Failed,
            "completed" if exit_code.is_some_and(|c| c != 0) => WorkStatus::Failed,
            _ => WorkStatus::Completed,
        }
    }
}

/// How long a run that ended well stays over the composer.
pub const SETTLED_LINGER_MS: i64 = 6_000;

/// One background command or monitor.
#[derive(Clone, Debug)]
pub struct Work {
    /// The call that started it.
    pub tool_id: String,
    pub message_id: String,
    pub monitor: bool,
    pub label: String,
    pub command: Option<String>,
    pub started_at: i64,
    pub status: WorkStatus,
    pub exit_code: Option<i64>,
    pub ended_at: Option<i64>,
    /// The harness's id for it, from the call's result, for `stop_task`.
    pub task_id: Option<String>,
    /// The file its output streams into, from the call's result.
    pub output_path: Option<String>,
    /// It had ended when a later turn started: the agent has been told.
    pub seen: bool,
    /// The agent said it waits on this one (`wait_for_background`), so the
    /// thread is working while it runs. Only the agent knows a wait from a
    /// server it left up, so nothing is read off the command.
    pub awaited: bool,
}

impl Work {
    /// Running, failed until the operator dismisses it (a client's to
    /// keep), a good end for a few seconds until a turn has seen it.
    pub fn visible(&self, now: i64) -> bool {
        match self.status {
            WorkStatus::Running | WorkStatus::Failed => true,
            _ => !self.seen && now - self.ended_at.unwrap_or(now) < SETTLED_LINGER_MS,
        }
    }
}

/// A sub-agent or a workflow's run still at work, as a watch names it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AgentAtWork {
    pub label: String,
    pub since: i64,
}

/// What a thread's running background work adds up to (watch1): a thread
/// whose turn is over is Watching while a run its agent waits on, a
/// sub-agent or a workflow's run goes on. The label and start are the
/// longest-running one's.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Watching {
    pub count: usize,
    /// How many of [count] are sub-agents and workflow runs.
    pub agents: usize,
    pub label: String,
    pub since: i64,
}

impl Watching {
    /// Of the [runs] the agent waits on and the [agents] at work; None when
    /// none of them runs.
    pub fn of<'a>(runs: impl Iterator<Item = &'a Work>, agents: &[AgentAtWork]) -> Option<Watching> {
        let awaited = runs.filter(|r| r.awaited && r.status == WorkStatus::Running).map(|r| (r.started_at, r.label.as_str()));
        Self::sum(awaited.chain(agents.iter().map(|a| (a.since, a.label.as_str()))), agents.len())
    }

    /// Of the [runs] left running that nobody waits on: a server, a watcher,
    /// a follow. Never the thread working; the row only notes them.
    pub fn left_up<'a>(runs: impl Iterator<Item = &'a Work>) -> Option<Watching> {
        Self::sum(runs.filter(|r| !r.awaited && r.status == WorkStatus::Running).map(|r| (r.started_at, r.label.as_str())), 0)
    }

    /// One pass, nothing kept but the oldest.
    fn sum<'a>(running: impl Iterator<Item = (i64, &'a str)>, agents: usize) -> Option<Watching> {
        let mut count = 0;
        let mut oldest: Option<(i64, &str)> = None;
        for (at, label) in running {
            count += 1;
            if oldest.is_none_or(|(since, _)| at < since) {
                oldest = Some((at, label));
            }
        }
        let (since, label) = oldest?;
        Some(Watching { count, agents, label: label.to_string(), since })
    }

    pub fn to_json(&self) -> serde_json::Value {
        let mut out = serde_json::json!({"count": self.count, "label": self.label, "since": self.since});
        if self.agents > 0 {
            out["agents"] = self.agents.into();
        }
        out
    }
}

/// The task id a backgrounded call's result names: `with ID: <id>.`, else
/// the stem of its `tasks/<id>.output` file.
pub fn task_id_of(result: &str) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"with ID: ([A-Za-z0-9_\-]+)").unwrap());
    if let Some(c) = re.captures(result) {
        return Some(c[1].to_string());
    }
    let path = background_output_path(Some(result))?;
    let file = path.rsplit(['/', '\\']).next()?;
    file.strip_suffix(".output").filter(|s| !s.is_empty()).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn build(name: &str, a: Value) -> Build {
        let a = args(a);
        let run = build_run_of(name, &a, None, &[]).expect("a build");
        Build {
            message_id: "m".into(),
            monitor: is_monitor(name),
            run,
            started_at: 1_000,
            resolved_at: None,
            result: None,
            is_error: false,
            stopped: false,
            live_output: String::new(),
            elapsed_seconds: None,
            task_status: None,
            task_exit_code: None,
            task_ended_at: None,
        }
    }

    #[test]
    fn a_wrapped_command_is_read_as_its_inner_command() {
        assert_eq!(unwrap_shell_command(r#"bash -lc "cargo test --all""#), "cargo test --all");
        assert_eq!(unwrap_shell_command(r#""C:\Program Files\pwsh.exe" -Command "npm run build""#), "npm run build");
        assert_eq!(unwrap_shell_command("echo hi"), "echo hi");
        let run = build_run_of("shell", &args(json!({"command": ["bash", "-lc", "cargo build"]})), None, &[]).unwrap();
        assert_eq!(run.kind, RunKind::Build);
        assert!(build_run_of("Read", &args(json!({"command": "cargo build"})), None, &[]).is_none());
        assert!(build_run_of("run_terminal_command", &args(json!({"command": "cargo test"})), None, &[]).is_some());
    }

    #[test]
    fn a_foreground_build_runs_then_takes_its_result() {
        let mut b = build("Bash", json!({"command": "cargo test"}));
        let p = b.progress(None, None, true);
        assert_eq!(p.outcome, BuildOutcome::Running);
        b.live_output = "Compiling engine v0.1.0\n".into();
        let p = b.progress(None, None, true);
        assert_eq!(p.phase.as_deref(), Some("Compiling engine v0.1.0"));
        b.result = Some("test result: ok. 3 passed".into());
        assert_eq!(b.progress(None, None, true).outcome, BuildOutcome::Succeeded);
        b.result = Some("Exit code 101\nerror: test failed".into());
        b.is_error = true;
        let p = b.progress(None, None, true);
        assert_eq!((p.outcome, p.exit_code), (BuildOutcome::Failed, Some(101)));
        assert!(!b.has_card(), "a failed foreground build folds among the commands");
    }

    #[test]
    fn a_turn_that_ends_first_stops_the_build() {
        let mut b = build("Bash", json!({"command": "npm run build"}));
        b.stopped = true;
        assert_eq!(b.progress(None, None, true).outcome, BuildOutcome::Stopped);
        let b = build("Bash", json!({"command": "npm run build"}));
        assert_eq!(b.progress(None, None, false).outcome, BuildOutcome::Stopped, "its session is gone");
    }

    #[test]
    fn a_background_build_is_judged_by_its_file() {
        let mut b = build("Bash", json!({"command": "cargo build", "run_in_background": true}));
        let result = "Command running in background with ID: b1. Output is being written to: /tmp/claude/tasks/b1.output";
        b.run = build_run_of("Bash", &args(json!({"command": "cargo build"})), Some(result), &[]).unwrap();
        b.result = Some(result.into());
        assert!(b.background());
        assert_eq!(b.progress(Some("   Compiling x\n"), None, true).outcome, BuildOutcome::Running);
        let p = b.progress(Some("   Compiling x\nerror[E0425]: oops\n[exited with code 101]\n"), None, true);
        assert_eq!((p.outcome, p.exit_code), (BuildOutcome::Failed, Some(101)));
        assert_eq!(task_id_of(result).as_deref(), Some("b1"));
        // No file yet, but the harness says it ended.
        b.task_status = Some("completed".into());
        b.task_exit_code = Some(0);
        assert_eq!(b.progress(None, None, true).outcome, BuildOutcome::Succeeded);
    }

    #[test]
    fn a_monitor_restored_with_no_end_went_with_its_session() {
        let b = build("Monitor", json!({"command": "tail -f deploy.log", "description": "deploy log"}));
        assert_eq!(b.run.label, "deploy log");
        assert_eq!(b.progress(None, None, true).outcome, BuildOutcome::Running);
        assert_eq!(b.progress(None, None, false).outcome, BuildOutcome::Stopped);
    }

    #[test]
    fn work_status_reads_the_harness_word() {
        assert_eq!(WorkStatus::of("completed", Some(0)), WorkStatus::Completed);
        assert_eq!(WorkStatus::of("completed", Some(2)), WorkStatus::Failed);
        assert_eq!(WorkStatus::of("killed", None), WorkStatus::Stopped);
        assert_eq!(WorkStatus::of("whatever", None), WorkStatus::Completed);
    }

    #[test]
    fn a_label_is_the_description_the_build_or_the_first_words() {
        assert_eq!(work_label("Bash", &args(json!({"command": "sleep 100 && echo done now please"})), &[]), "sleep 100 && echo");
        assert_eq!(work_label("Bash", &args(json!({"command": "x", "description": "  Watch   it "})), &[]), "Watch it");
    }

    #[test]
    fn a_slatectl_run_is_carded_as_the_command_it_runs() {
        assert!(is_slatectl_run(r#"cd client && slatectl run exec "npm run build" --name web"#));
        assert!(is_slatectl_run("slatectl run start client"));
        assert!(!is_slatectl_run("slatectl run logs s85mqs2"));
        assert!(!is_slatectl_run("slatectl run list"));
        let call = args(json!({"command": r#"slatectl run exec "cargo test" --name tests"#}));
        let result = "Started tests:exec (s85mqs2)\nCommand: cargo test\nIn: /tmp/x";
        let run = build_run_of("Bash", &call, Some(result), &[]).expect("a run card");
        assert_eq!(run.label, "tests");
        assert_eq!(run.kind, RunKind::Test);
        assert_eq!(run.command, "cargo test");
        assert_eq!(run.run_session.as_deref(), Some("s85mqs2"));
        assert!(run.is_background());
        // Until the result says what started, and when it failed to, no card.
        assert!(build_run_of("Bash", &call, None, &[]).is_none());
        assert!(build_run_of("Bash", &call, Some("No run named tests"), &[]).is_none());
    }
}
