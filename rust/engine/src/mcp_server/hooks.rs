// The Claude Code hook modes of `cs-engine mcp`, each a hook command a pane's
// settings name:
//
//   --ask-hook --board-dir <dir> --pane-id <id>    PreToolUse on AskUserQuestion
//       (and ExitPlanMode while plan approval is intercepted): the question
//       goes to the pane's `question.json` and the answer comes back as a deny
//   --tool-hook --board-dir <dir> --pane-id <id>   PostToolUse: the pane's
//       `working` flag refreshed
//   --turn-hook start|stop --board-dir ... --pane-id ...
//                                                  UserPromptSubmit / Stop
//   --server-hook --root-dir <dir>                 PreToolUse on shell
//       commands: a dev server is denied with the `slatectl` line instead
//   --branch-hook --board-dir <dir> --pane-id <id> PreToolUse on Bash: a
//       `git commit` is denied while the thread's branch is its working name
//   --finish-hook --board-dir <dir> --pane-id <id> Stop, on Slate: the turn
//       goes on while the thread has no name, its new work has no project, or
//       its changes are not committed
//
// FAIL-OPEN BY CONTRACT: every one exits 0, and any failure of its own lets
// the call through (an allow from the ask hook, nothing from the others).
// The tool and turn hooks print nothing, since a PostToolUse hook's output
// reaches the agent.

use std::io::Read;
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use super::arg_value;
use super::context::{normalize_folder_path, Ctx};
use crate::protocol::dart_json;
use crate::thread_brief::render;

mod dev_server;

/// The flags that pick a hook mode.
pub const MODES: [&str; 6] = ["--ask-hook", "--tool-hook", "--server-hook", "--turn-hook", "--branch-hook", "--finish-hook"];

/// Runs hook [mode] with the command line [args]. Always 0.
pub fn run(mode: &str, args: &[String]) -> i32 {
    match mode {
        "--ask-hook" => ask_hook(args),
        "--tool-hook" => tool_hook(args),
        "--turn-hook" => turn_hook(args),
        "--server-hook" => {
            let _ = server_hook(args);
        }
        "--branch-hook" => {
            let _ = branch_hook(args);
        }
        "--finish-hook" => {
            let _ = finish_hook(args);
        }
        _ => {}
    }
    0
}

/// The pane: `--pane-id`, else the launch's `WORKSPACE_PANE_ID`.
fn pane_id(args: &[String]) -> Option<String> {
    arg_value(args, "--pane-id").map(String::from).or_else(|| Ctx::from_process().pane_id().map(String::from))
}

/// All of stdin as text, waited for no longer than [budget]: `''` when it
/// does not close in time, Err when it is not UTF-8.
fn read_stdin(budget: Duration) -> Result<String, ()> {
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut raw = Vec::new();
        let read = std::io::stdin().lock().read_to_end(&mut raw);
        let _ = tx.send(read.map(|_| raw));
    });
    match rx.recv_timeout(budget) {
        Ok(Ok(raw)) => String::from_utf8(raw).map_err(|_| ()),
        Ok(Err(_)) => Err(()),
        Err(_) => Ok(String::new()),
    }
}

/// Drains stdin on a thread of its own, so the agent's write of the payload
/// never meets a closed pipe; the process exits without waiting for it.
fn drain_stdin() {
    std::thread::spawn(|| {
        let _ = std::io::copy(&mut std::io::stdin().lock(), &mut std::io::sink());
    });
}

fn print_line(value: &Value) {
    println!("{}", dart_json(value));
}

fn decision(kind: &str, reason: Option<&str>) -> Value {
    let mut out = Map::new();
    out.insert("hookEventName".into(), json!("PreToolUse"));
    out.insert("permissionDecision".into(), json!(kind));
    if let Some(reason) = reason.filter(|r| !r.is_empty()) {
        out.insert("permissionDecisionReason".into(), json!(reason));
    }
    json!({"hookSpecificOutput": Value::Object(out)})
}

fn allow() -> Value {
    decision("allow", None)
}

fn deny(reason: &str) -> Value {
    decision("deny", Some(reason))
}

// ---- the working flag (tool and turn hooks)

/// `working.json` written whole, atomically, with this
/// process's clock.
fn write_working_flag(pane_dir: &str, working: bool) -> Result<(), String> {
    std::fs::create_dir_all(pane_dir).map_err(|e| e.to_string())?;
    let flag = dart_json(&json!({"working": working, "workingAt": crate::threads::dart_local_now()}));
    crate::workspaces::write_file(&Path::new(pane_dir).join("working.json"), &flag).map_err(|(_, why)| why)
}

fn tool_hook(args: &[String]) {
    let (Some(dir), Some(pane)) = (arg_value(args, "--board-dir"), pane_id(args).filter(|p| !p.is_empty())) else {
        return;
    };
    // A tool ran, so the agent is mid-turn.
    if write_working_flag(&format!("{dir}/panes/{pane}"), true).is_ok() {
        let _ = read_stdin(Duration::from_secs(5));
    }
}

fn turn_hook(args: &[String]) {
    let (Some(dir), Some(pane)) = (arg_value(args, "--board-dir"), pane_id(args).filter(|p| !p.is_empty())) else {
        return;
    };
    let edge = arg_value(args, "--turn-hook");
    if edge != Some("start") && edge != Some("stop") {
        return;
    }
    drain_stdin();
    let _ = write_working_flag(&format!("{dir}/panes/{pane}"), edge == Some("start"));
}

// ---- the ask hook

const ANSWER_STATUSES: [&str; 4] = ["answered", "timeout", "dismissed", "busy"];

/// The chat reads a deny that opens with it as
/// "Answered" rather than an error.
const OPERATOR_ANSWERED: &str = "The operator answered via the CommandSlate dialog";

/// The settings the ask hook reads (`WorkspaceSettings.load`).
struct AskSettings {
    timeout: i64,
    intercept_plan: bool,
    questions_on: bool,
}

fn ask_settings(dir: &str) -> AskSettings {
    let map = std::fs::read_to_string(Path::new(dir).join("settings.json"))
        .ok()
        .and_then(|raw| match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => Some(map),
            _ => None,
        })
        .unwrap_or_default();
    AskSettings {
        // A number of at least 1, truncated.
        timeout: map.get("question_timeout_seconds").and_then(Value::as_f64).filter(|v| *v >= 1.0).map_or(600, |v| v as i64),
        intercept_plan: map.get("intercept_plan_approval").and_then(Value::as_bool).unwrap_or(false),
        questions_on: map.get("allow_operator_questions").and_then(Value::as_bool).unwrap_or(true),
    }
}

/// Where the settings are: the board dir is `<root>/threads/<id>`, or the
/// root for an adopted thread, and the settings are the root's. Only the
/// board dir's own parent is looked at, since the data root's path may hold
/// a `threads` folder too.
fn settings_dir(board_dir: &str) -> String {
    let board = Path::new(board_dir);
    let parent = board.parent().unwrap_or(board);
    let leaf = parent.to_string_lossy().rsplit(['/', '\\']).next().unwrap_or_default().to_string();
    if leaf == "threads" {
        parent.parent().unwrap_or(parent).to_string_lossy().into_owned()
    } else {
        board_dir.to_string()
    }
}

/// What a question must carry to be read.
fn question_valid(q: &Map<String, Value>) -> bool {
    let text = |k: &str| q.get(k).and_then(Value::as_str).is_some_and(|v| !super::tools::dart_trim(v).is_empty());
    text("requestId") && text("question")
}

/// The operator's answer to a question.
struct Answered {
    status: String,
    selected: Vec<String>,
    free_text: Option<String>,
}

/// One entry of AskUserQuestion's `questions`.
struct Entry {
    question: String,
    multi: bool,
    options: Vec<crate::questions::Choice>,
}

fn option(raw: &Value) -> Option<crate::questions::Choice> {
    let raw = raw.as_object()?;
    let label = super::tools::dart_trim(raw.get("label")?.as_str()?);
    if label.is_empty() {
        return None;
    }
    let description = raw.get("description").and_then(Value::as_str).map(super::tools::dart_trim).filter(|d| !d.is_empty());
    Some(crate::questions::Choice::new(label, description))
}

/// Malformed options degrade to free text.
fn questions_of(input: Option<&Value>) -> Vec<Entry> {
    let Some(list) = input.and_then(Value::as_object).and_then(|i| i.get("questions")).and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(Value::as_object)
        .filter_map(|raw| {
            let text = super::tools::dart_trim(raw.get("question")?.as_str()?);
            if text.is_empty() {
                return None;
            }
            let options = raw.get("options").and_then(Value::as_array).into_iter().flatten().filter_map(option).collect();
            Some(Entry { question: text.to_string(), multi: raw.get("multiSelect") == Some(&Value::Bool(true)), options })
        })
        .collect()
}

fn reason_line(question: &str, answer: &Answered) -> String {
    match answer.status.as_str() {
        "answered" => {
            let mut parts = Vec::new();
            if !answer.selected.is_empty() {
                parts.push(format!("selected: {}", answer.selected.join("; ")));
            }
            if let Some(text) = &answer.free_text {
                parts.push(format!("free text: {text}"));
            }
            let said = if parts.is_empty() { "no selection".to_string() } else { parts.join("; ") };
            format!("Q: {question} -> {said}")
        }
        "dismissed" => format!(
            "Q: {question} -> the operator saw this and declined to choose; proceed with your own best judgment and note it in your report."
        ),
        "timeout" => format!(
            "Q: {question} -> the operator did not answer in time; proceed with your own best judgment and note the unanswered question in your report."
        ),
        _ => format!("Q: {question} -> another question is already pending for this pane; proceed with your own best judgment."),
    }
}

/// The question/answer round trip: None when another question is still
/// pending for the pane (the native tool then asks), else the answer, or a
/// timeout once the workspace's ceiling passes.
fn round_trip(
    pane: &Path,
    question: &str,
    multi: bool,
    options: &[crate::questions::Choice],
    timeout: i64,
    kind: &str,
) -> Result<Option<Answered>, String> {
    let pending =
        super::channels::pending(&pane.join("question.json"), &pane.join("answer.json"), question_valid, "askedAtIso", &ANSWER_STATUSES, true);
    if pending.is_some() {
        return Ok(None);
    }
    let request = crate::questions::ask(pane, question, multi, options, timeout, kind, crate::questions::now_ms())?;
    let found =
        super::channels::wait(&pane.join("answer.json"), &request, &ANSWER_STATUSES, true, Duration::from_secs(timeout.max(0) as u64), || false);
    Ok(Some(match found {
        Some(body) => Answered {
            status: super::channels::str_of(&body, "status").to_string(),
            selected: body
                .get("selected")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect(),
            free_text: body.get("freeText").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from),
        },
        None => Answered { status: "timeout".into(), selected: Vec::new(), free_text: None },
    }))
}

fn ask_hook(args: &[String]) {
    let decided = ask_decision(args).unwrap_or_else(|_| allow());
    print_line(&decided);
}

fn ask_decision(args: &[String]) -> Result<Value, String> {
    let (Some(dir), Some(pane)) = (arg_value(args, "--board-dir"), pane_id(args).filter(|p| !p.is_empty())) else {
        return Ok(allow());
    };
    // Bounded by Claude's hook lifecycle: stdin closes after the payload.
    let raw = read_stdin(Duration::from_secs(10)).map_err(|_| "stdin".to_string())?;
    let Ok(payload) = serde_json::from_str::<Value>(if raw.is_empty() { "{}" } else { &raw }) else {
        return Ok(allow());
    };
    let Value::Object(payload) = payload else { return Ok(allow()) };
    let tool = payload.get("tool_name");
    let settings = ask_settings(&settings_dir(dir));
    let pane_dir = format!("{dir}/panes/{pane}");
    let pane_dir = Path::new(&pane_dir);

    if tool.and_then(Value::as_str) == Some("ExitPlanMode") {
        // Read live, so turning interception off reaches running panes too.
        if !settings.intercept_plan {
            return Ok(allow());
        }
        let options = [
            crate::questions::Choice::new("Approve plan", Some("Exit plan mode and start implementing.")),
            crate::questions::Choice::new("Revise plan", Some("Stay in plan mode; add guidance in the text box.")),
        ];
        let answer = round_trip(pane_dir, "Approve this plan?", false, &options, settings.timeout, "plan-approval")?;
        return Ok(match answer {
            None => allow(),
            Some(a) if a.status == "answered" && a.selected.iter().any(|s| s == "Approve plan") => allow(),
            Some(a) if a.status == "answered" => deny(&format!(
                "The operator asked for plan revisions via CommandSlate{}",
                a.free_text.map_or(".".to_string(), |g| format!(": {g}"))
            )),
            // Neither approval nor guidance: stay in plan mode and say why.
            Some(_) => deny(
                "The operator did not approve the plan (no response in the CommandSlate dialog). Continue in plan mode; refine the plan or try again later.",
            ),
        });
    }

    let questions = questions_of(payload.get("tool_input"));
    if tool.and_then(Value::as_str) != Some("AskUserQuestion") || questions.is_empty() {
        return Ok(allow());
    }
    // Questions off: no dialog, and the native tool must not ask either.
    if !settings.questions_on {
        return Ok(deny(
            "Operator questions are turned off for this board. Do not ask; decide with your own best judgment and continue, noting the decision in your report.",
        ));
    }
    let mut lines = Vec::new();
    for q in &questions {
        let Some(answer) = round_trip(pane_dir, &q.question, q.multi, &q.options, settings.timeout, "question")? else {
            return Ok(allow());
        };
        lines.push(reason_line(&q.question, &answer));
    }
    Ok(deny(&format!("{OPERATOR_ANSWERED} (do not re-ask in the terminal). {}", lines.join(" | "))))
}

// ---- the unnamed branch guard

/// A commit on the working branch a quick cut gave the thread is denied
/// until its agent names the branch: a commit there would go out under
/// `thread/<id>`. The board dir is the thread's, two levels under its
/// workspace's.
fn branch_hook(args: &[String]) -> Option<()> {
    let dir = arg_value(args, "--board-dir")?;
    let thread_id = pane_id(args).filter(|p| !p.is_empty())?;
    let raw = read_stdin(Duration::from_secs(5)).ok()?;
    let payload: Value = serde_json::from_str(&raw).ok()?;
    let command = payload.get("tool_input")?.get("command")?.as_str()?;
    if !commits(command) {
        return None;
    }
    let workspace = Path::new(dir).parent()?.parent()?;
    let branch = crate::worktrees::thread_unnamed_branch(workspace, &thread_id)?;
    print_line(&deny(&render("chat-only/branch_unnamed_commit", &[("branch", &branch)])));
    Some(())
}

/// Whether a shell command runs `git commit`: some segment's command word
/// `git`, then its global options (`-C <dir>`, `-c <k=v>`, `--no-pager`, ...) and then
/// `commit`. `git log --grep commit` is not one.
fn commits(command: &str) -> bool {
    command.split(['\n', ';', '&', '|', '(', ')', '{', '}']).any(|segment| {
        let mut words = segment.split_whitespace().map(|w| w.trim_matches(['"', '\'']));
        // The command word: past `FOO=bar` assignments and wrappers.
        let Some(word) = words.find(|w| !w.contains('=') && !matches!(*w, "env" | "command" | "time" | "nice" | "sudo")) else {
            return false;
        };
        if word != "git" && !word.ends_with("/git") {
            return false;
        }
        while let Some(next) = words.next() {
            match next {
                "-C" | "-c" | "--git-dir" | "--work-tree" | "--namespace" => {
                    words.next();
                }
                option if option.starts_with('-') => {}
                sub => return sub == "commit",
            }
        }
        false
    })
}

// ---- the finish check

/// Keeps a turn going while something is [open_steps]. Slate's payload says
/// when the turn began, in milliseconds.
fn finish_hook(args: &[String]) -> Option<()> {
    let dir = arg_value(args, "--board-dir")?;
    let thread_id = pane_id(args).filter(|p| !p.is_empty())?;
    let raw = read_stdin(Duration::from_secs(5)).ok()?;
    let payload: Value = serde_json::from_str(&raw).ok()?;
    let began = UNIX_EPOCH + Duration::from_millis(payload.get("turn_started_ms")?.as_u64()?);
    let steps = open_steps(Path::new(dir), &thread_id, began)?;
    if !steps.is_empty() {
        print_line(&json!({"decision": "block", "reason": steps.join("\n")}));
    }
    Some(())
}

/// What a turn that began at [began] has still to do in the thread kept in
/// [dir], two levels under its workspace. Only files changed since then
/// count, so the operator's own uncommitted work is never asked for.
fn open_steps(dir: &Path, thread_id: &str, began: SystemTime) -> Option<Vec<String>> {
    let workspace = dir.parent()?.parent()?;
    let record = crate::threads::read_threads(workspace).ok()?.into_iter().rev().find(|r| r["id"] == thread_id)?;
    let list = |key: &str| record[key].as_array().cloned().unwrap_or_default();
    let mut steps = Vec::new();
    if record[crate::threads::PROVISIONAL_TITLE] == true {
        steps.push(render("chat-only/finish_title", &[]));
    }
    let folders = list("folders");
    if folders.is_empty() {
        let scratch = crate::threads_home::scratch_of(workspace, thread_id).unwrap_or_else(|| dir.join("scratch"));
        let refused = crate::repo_requests::project_refused(&dir.join("panes").join(thread_id));
        if !refused && changed_under(&scratch, began) {
            steps.push(render("chat-only/finish_project", &[("scratch", &scratch.to_string_lossy())]));
        }
    }
    let worktrees = list("worktrees");
    for folder in folders.iter().filter_map(Value::as_str) {
        let own = worktrees.iter().find(|w| w["folder"].as_str().is_some_and(|f| normalize_folder_path(f) == normalize_folder_path(folder)));
        let path = own.and_then(|w| w["path"].as_str()).unwrap_or(folder);
        let files = uncommitted(path, began);
        if !files.is_empty() {
            steps.push(render("chat-only/finish_commit", &[("path", path), ("files", &files.join(", "))]));
        }
    }
    Some(steps)
}

fn changed_since(path: &Path, began: SystemTime) -> bool {
    std::fs::symlink_metadata(path).and_then(|m| m.modified()).is_ok_and(|at| at >= began)
}

/// Whether a file under [dir] changed since [began]; hidden folders and
/// installed packages are not looked in.
fn changed_under(dir: &Path, began: SystemTime) -> bool {
    std::fs::read_dir(dir).into_iter().flatten().flatten().any(|entry| {
        let name = entry.file_name();
        if name.to_string_lossy().starts_with('.') || name == "node_modules" {
            return false;
        }
        match entry.file_type() {
            Ok(kind) if kind.is_dir() => changed_under(&entry.path(), began),
            Ok(_) => changed_since(&entry.path(), began),
            Err(_) => false,
        }
    })
}

/// The first few files of the repo at [path] changed since [began] and not
/// committed.
fn uncommitted(path: &str, began: SystemTime) -> Vec<String> {
    // shortcut: a file only deleted has no time to read, so it is not listed; compare with the turn's first status if that is missed.
    let status = crate::worktrees::git(path, &["status", "--porcelain", "-z", "--untracked-files=all"], Some(Duration::from_secs(8)));
    if !status.ok {
        return Vec::new();
    }
    // `-z` paths are from the repo's root, which is where a thread's repo is.
    let named = status.stdout.split('\0').filter_map(|line| line.get(3..));
    named.filter(|file| changed_since(&Path::new(path).join(file), began)).take(5).map(String::from).collect()
}

// ---- the dev server guard

fn server_hook(args: &[String]) -> Option<()> {
    let root = arg_value(args, "--root-dir")?;
    // While no CommandSlate window is attached, slatectl could not act.
    if !app_attached(root) {
        return None;
    }
    let raw = read_stdin(Duration::from_secs(5)).ok()?;
    if raw.trim().is_empty() {
        return None;
    }
    let Value::Object(payload) = serde_json::from_str::<Value>(&raw).ok()? else { return None };
    let command = payload.get("tool_input")?.as_object()?.get("command")?.as_str()?;
    let found = dev_server::command_in(command, payload.get("cwd").and_then(Value::as_str))?;
    print_line(&deny(&dev_server::deny_reason(&found)));
    Some(())
}

/// A heartbeat at most 20 s old.
fn app_attached(root: &str) -> bool {
    let file = format!("{}/app-attached.lease", root.trim_end_matches(['/', '\\']));
    let Ok(raw) = std::fs::read_to_string(file) else { return false };
    let first = raw.split('\n').next().unwrap_or("").trim();
    crate::questions::dart_time_ms(first).is_some_and(|seen| crate::questions::now_ms() - seen <= 20_000)
}

#[cfg(test)]
mod tests {
    use super::{commits, open_steps};
    use std::fs;
    use std::path::Path;
    use std::time::{Duration, SystemTime};

    use serde_json::{json, Map};

    #[test]
    fn a_turn_is_not_over_while_its_work_has_no_name_project_or_commit() {
        let root = std::env::temp_dir().join(format!("cs-finish-hook-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (ws, repo) = (root.join("workspaces/demo"), root.join("app"));
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&repo).unwrap();
        let open = |id: &str, began: SystemTime| open_steps(&ws.join("threads").join(id), id, began).unwrap();
        let before = SystemTime::now() - Duration::from_secs(60);
        let after = SystemTime::now() + Duration::from_secs(60);

        let stamp = Map::from_iter([(crate::threads::PROVISIONAL_TITLE.to_string(), json!(true))]);
        let made = crate::threads::create_thread(&ws, "make a calendar", Some("slate"), &[], false, false, false, &stamp).unwrap();
        let id = made["id"].as_str().unwrap();
        let dir = ws.join("threads").join(id);
        fs::create_dir_all(dir.join("scratch")).unwrap();
        fs::write(dir.join("scratch/index.html"), "x").unwrap();
        let steps = open(id, before);
        assert!(steps.len() == 2 && steps[0].contains("name_thread") && steps[1].contains("create_project"), "{steps:?}");
        assert_eq!(open(id, after).len(), 1, "files of an earlier turn are not asked about");
        let pane = dir.join("panes").join(id);
        fs::create_dir_all(&pane).unwrap();
        fs::write(pane.join("repo_request.json"), r#"{"requestId":"a","newProject":true}"#).unwrap();
        fs::write(pane.join("repo_request_result.json"), r#"{"requestId":"a","status":"declined"}"#).unwrap();
        assert_eq!(open(id, before).len(), 1, "a no is not asked again");

        let git = |args: &[&str]| assert!(crate::worktrees::git(&repo.to_string_lossy(), args, None).ok, "{args:?}");
        git(&["init", "-q"]);
        fs::write(repo.join("a b.txt"), "x").unwrap();
        let folders = [repo.to_string_lossy().into_owned()];
        let made = crate::threads::create_thread(&ws, "App", Some("slate"), &folders, false, false, false, &Map::new()).unwrap();
        let id = made["id"].as_str().unwrap();
        let steps = open(id, before);
        assert!(steps.len() == 1 && steps[0].contains("a b.txt"), "{steps:?}");
        assert!(open(id, after).is_empty(), "the operator's own changes are left alone");
        git(&["add", "."]);
        git(&["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "x"]);
        assert!(open(id, before).is_empty());
        assert!(!Path::new(&ws.join("nowhere")).exists() && open_steps(&ws.join("threads/none"), "none", before).is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn only_a_git_commit_is_a_commit() {
        for yes in [
            "git commit -m 'x'",
            "cd \"/a b/wt\" && git add . && git commit -qm \"feat: x\"",
            "git -C /tmp/x -c user.name=t commit -m x",
            "python3 -m unittest; git --no-pager commit --amend",
            "/usr/bin/git commit",
            "(cd wt && git commit -m x)",
        ] {
            assert!(commits(yes), "{yes}");
        }
        for no in ["git log --grep commit", "git status && echo commit", "git -C commit status", "gitk commit", "echo 'git' commit", ""] {
            assert!(!commits(no), "{no}");
        }
    }
}
