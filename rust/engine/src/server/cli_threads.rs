// The thread verbs: `slatectl thread
// ...` for the operator, and the outside MCP endpoint's `cs_*` tools for an
// approved agent at its level. They see the workspaces the hosting windows
// have open, read over the engine's own
// wire; a start goes through the phone's create path
// and a send through the chat's own delivery, so
// both land as a window's would. Where a verb lands follows the caller's
// folder; when that does not settle it, the refusal lists the choices.

use std::path::{Component, Path};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::phone_threads::PhoneThread;
use super::*;
use crate::async_client::AsyncClient;
use crate::cli_host::{Answer, Request};
use crate::link_thread_plan as plan;
use crate::outside_mcp::{Caller, VERBS};

const START_OPTIONS: [(&str, &str); 4] = [
    ("worktree", "on (default) cuts a branch and worktree per repo; off works in the repo's own checkout."),
    ("branch-prefix", "The branch prefix (default feature)."),
    ("merge-to-main", "on merges the work to the main branch when done."),
    ("first-turn", "auto (default) starts work at once; discuss talks first."),
];

const DEFAULT_BRANCH_PREFIX: &str = "feature";

/// The most models one task is tried on at once, as the idea box's picker allows (try1).
const ATTEMPTS_MAX: usize = 4;

/// How long trying a task waits for its one name before it takes the first line.
const NAME_TRY_WAIT: Duration = Duration::from_secs(20);

/// The models a task is tried on, as `provider:model` (or `provider/model`,
/// or a bare provider for its default), or why not: two to four, none twice.
fn attempt_picks(named: &[String]) -> Result<Vec<(String, Option<String>)>, String> {
    let mut picks: Vec<(String, Option<String>)> = Vec::new();
    for one in named {
        let (provider, model) = match one.split_once(':').or_else(|| one.split_once('/')) {
            Some((p, m)) => (p.trim().to_lowercase(), Some(m.trim().to_string()).filter(|m| !m.is_empty())),
            None => (one.trim().to_lowercase(), None),
        };
        if provider.is_empty() {
            return Err(format!("\"{one}\" names no provider. Name each model as provider:model, e.g. claude:opus."));
        }
        if picks.iter().any(|p| p.0 == provider && p.1 == model) {
            return Err(format!("{one} is named twice: each model is tried once."));
        }
        picks.push((provider, model));
    }
    if picks.len() < 2 || picks.len() > ATTEMPTS_MAX {
        return Err(format!(
            "Name two to {ATTEMPTS_MAX} models to try it on, as provider:model, e.g. claude:opus,codex:gpt-5.5. For one, use provider and model."
        ));
    }
    Ok(picks)
}

/// The branch an attempt works on: the task's, told apart by its agent and model.
fn attempt_branch(base: &str, provider: &str, model: Option<&str>) -> String {
    let who = crate::worktrees::slugify_title(&[Some(provider), model].into_iter().flatten().collect::<Vec<_>>().join(" "));
    format!("{}-{who}", base.trim_end_matches(['-', '/']))
}

/// A teammate's start: the dir of the space the teammate is on, when the
/// thread starts in another (a mod thread, in the Mod Space).
const TEAMMATE_HOME: &str = "teammateWorkspace";

const TITLE_MAX: usize = 200;

/// The most a thread takes in one message.
const MESSAGE_MAX: usize = 4000;

/// How much of a sub-thread's report its record keeps, flattened to a line.
const REPORT_MAX: usize = 280;

/// The cap on what a coordinator's agent is sent of a sub-thread's report;
/// the whole report stays on the sub-thread's record (`lastReport`) for the
/// coordinator chat's card and `slatectl thread show`.
const SUMMARY_LINES: usize = 5;
const SUMMARY_LINE_MAX: usize = 200;
const SUMMARY_MAX: usize = 600;

/// The argument a capped report carries its whole text in, past `thread send`.
const FULL_REPORT: &str = "_fullReport";

const NO_WORKSPACE: &str = "CommandSlate has no workspace open. Open one in the app and try again.";

/// The operator's words are relayed with this ahead of them.
const OPERATOR_PREFIX: &str = "[Message from the operator by slatectl]";

/// What an outside agent's message starts with in
/// the thread's chat.
fn outside_prefix(name: &str) -> String {
    format!("[Message from {name}, an outside agent]")
}

/// What a builder teammate's message to a thread it started opens with.
fn builder_prefix(name: &str) -> String {
    format!("[Message from {name}, the builder teammate that started this thread. Pass on to your sub-threads what is for them.]")
}

/// How many of a teammate's newest threads `watch_threads` lists.
const BUILDER_WATCHED: usize = 5;

/// Why [level] may not run a verb that changes a thread,
/// or None when it may.
fn refusal(level: &str, write: bool) -> Option<String> {
    let label = match level {
        "read" => "Read only",
        _ => return None,
    };
    write.then(|| {
        format!(
            "This agent is approved as {label}, which can list, search, read and wait on threads, read projects and read the team, but not start, message or stop threads or ask a teammate. Raise its level in CommandSlate under Settings > Connections > Outside agents."
        )
    })
}

/// One verb's caller and arguments.
#[derive(Clone)]
pub(super) struct Call {
    args: Map<String, Value>,
    /// Where the caller works: the CLI's own cwd, or the absolute folder an
    /// MCP agent says it is in. Empty when neither.
    cwd: String,
    /// `slatectl` callers are the operator; MCP callers never are.
    pub(super) cli: bool,
    /// Who started a thread, as its record keeps it.
    pub(super) name: String,
    level: &'static str,
    /// The thread whose chat ran `slatectl`, when one did.
    from_thread: Option<String>,
    /// The outside agent's id in `agents.json`; empty for `slatectl`.
    agent_id: String,
    /// The teammate a `watch_threads`, `message_thread` or `start_thread` is from.
    builder: Option<String>,
    /// The task a start is one attempt of: set only by [Engine::thread_try], never from a caller's args.
    attempt_group: Option<String>,
}

impl Call {
    fn operator(request: &Request) -> Call {
        Call {
            args: request.args.clone(),
            cwd: request.cwd.clone(),
            cli: true,
            name: "slatectl".into(),
            level: "full",
            from_thread: None,
            agent_id: String::new(),
            builder: None,
            attempt_group: None,
        }
    }

    fn outside(caller: Caller, args: Map<String, Value>) -> Call {
        let cwd = args.get("cwd").and_then(Value::as_str).map(absolute).unwrap_or_default();
        Call {
            args,
            cwd,
            cli: false,
            name: caller.name,
            level: caller.level,
            from_thread: None,
            agent_id: caller.id,
            builder: None,
            attempt_group: None,
        }
    }

    /// Builder teammate [name], never the operator.
    fn builder(name: &str, args: Map<String, Value>) -> Call {
        Call {
            args,
            cwd: String::new(),
            cli: false,
            name: name.to_string(),
            level: "full",
            from_thread: None,
            agent_id: String::new(),
            builder: Some(name.to_string()),
            attempt_group: None,
        }
    }

    /// An outside agent, not the operator.
    pub(super) fn is_outside(&self) -> bool {
        !self.cli && self.builder.is_none()
    }

    /// The outside agent's id, when one called: what its own chats are named by.
    pub(super) fn outside_agent(&self) -> Option<&str> {
        Some(self.agent_id.as_str()).filter(|id| self.is_outside() && crate::team::valid_agent_id(id))
    }

    pub(super) fn string(&self, name: &str) -> Option<String> {
        match self.args.get(name)? {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        }
    }

    pub(super) fn flag(&self, name: &str) -> bool {
        matches!(self.args.get(name), Some(Value::Bool(true))) || self.args.get(name).and_then(Value::as_str) == Some("true")
    }

    pub(super) fn integer(&self, name: &str) -> Option<i64> {
        match self.args.get(name)? {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }
    }

    pub(super) fn strings(&self, name: &str) -> Vec<String> {
        let shown = |v: &Value| match v {
            Value::String(s) => s.trim().to_string(),
            other => other.to_string(),
        };
        match self.args.get(name) {
            Some(Value::Array(all)) => all.iter().map(shown).filter(|s| !s.is_empty()).collect(),
            Some(Value::String(s)) => s.split(',').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect(),
            _ => Vec::new(),
        }
    }

    /// `--option k=v` (repeatable) or an MCP `options` object, in order.
    fn options(&self) -> Vec<(String, String)> {
        if let Some(Value::Object(m)) = self.args.get("options").or_else(|| self.args.get("option")) {
            return m.iter().map(|(k, v)| (k.clone(), v.as_str().map(String::from).unwrap_or_else(|| v.to_string()))).collect();
        }
        self.strings("option").iter().filter_map(|kv| kv.split_once('=')).map(|(k, v)| (k.trim().to_string(), v.trim().to_string())).collect()
    }

    fn option(&self, key: &str) -> Option<String> {
        self.options().into_iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// The verb that waits again, as the caller names it.
    fn wait_hint(&self, id: &str) -> String {
        if self.cli {
            format!("`slatectl thread wait {id}`")
        } else {
            "cs_thread_wait".into()
        }
    }

    fn read_hint(&self, id: &str) -> String {
        if self.cli {
            format!("`slatectl thread show {id}`")
        } else {
            "cs_thread_read".into()
        }
    }

    fn list_hint(&self) -> &'static str {
        if self.cli {
            "`slatectl thread list`"
        } else {
            "cs_thread_list"
        }
    }
}

/// `p.normalize` of an absolute [path], or empty when it is not absolute.
fn absolute(path: &str) -> String {
    let path = Path::new(path.trim());
    if !path.is_absolute() {
        return String::new();
    }
    let mut out = std::path::PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out.to_string_lossy().into_owned()
}

/// A workspace as the verbs see it.
pub(super) struct Host {
    pub(super) dir: String,
    pub(super) id: String,
    pub(super) name: String,
    pub(super) folders: Vec<String>,
    pub(super) root: String,
    pub(super) threads: Vec<Value>,
    pub(super) working: Vec<String>,
}

pub(super) fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

pub(super) fn leaf(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string())
}

/// [cwd] is [path] or inside it, case and separators aside.
fn holds(path: &str, cwd: &str) -> bool {
    if path.is_empty() || cwd.is_empty() {
        return false;
    }
    let key = |s: &str| s.replace('\\', "/").to_lowercase().trim_end_matches('/').to_string();
    let (a, b) = (key(path), key(cwd));
    a == b || b.starts_with(&format!("{a}/"))
}

pub(super) fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub(super) fn clip(text: &str, max: usize) -> String {
    let flat = flat(text);
    if flat.chars().count() <= max {
        return flat;
    }
    let cut: String = flat.chars().take(max - 1).collect();
    format!("{cut}…")
}

/// What a sub-thread's coordinator's agent is sent of a report over the cap:
/// its first lines, then any later line on the build, tests, branch or
/// outcome, [SUMMARY_LINES] at most, each clipped to [SUMMARY_LINE_MAX] and
/// [SUMMARY_MAX] in all, and where the rest is. None when [report] is within
/// the cap, so it goes as written.
fn report_summary(report: &str, id: &str) -> Option<String> {
    let lines: Vec<&str> = report.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if lines.len() <= SUMMARY_LINES && report.trim().chars().count() <= SUMMARY_MAX {
        return None;
    }
    static TELLING: OnceLock<regex::Regex> = OnceLock::new();
    let telling = TELLING
        .get_or_init(|| regex::Regex::new(r"(?i)\b(build|builds|built|tests?|branch|done|blocked|fail(ed|s|ing)?|pass(ed|es|ing)?)\b").unwrap());
    let mut kept = Vec::new();
    let mut size = 0;
    for (i, line) in lines.iter().enumerate() {
        if kept.len() == SUMMARY_LINES {
            break;
        }
        if i >= 3 && !telling.is_match(line) {
            continue;
        }
        let line = clip(line, SUMMARY_LINE_MAX);
        size += line.chars().count() + 1;
        if size > SUMMARY_MAX && !kept.is_empty() {
            break;
        }
        kept.push(line);
    }
    Some(format!(
        "{}\n[Report capped at {SUMMARY_LINES} lines; {} of {} shown. The full report: `slatectl thread show {id}`.]",
        kept.join("\n"),
        kept.len(),
        lines.len()
    ))
}

/// Conflicts a land plan predicts, across its repos.
fn predicted_conflicts(land: &lands::Land) -> usize {
    land.repos.iter().flat_map(|r| &r.steps).filter(|s| matches!(s, crate::land::Step::Conflict { .. })).count()
}

fn first_line(text: &str) -> String {
    let line = text.trim().lines().next().unwrap_or("").trim();
    if line.is_empty() {
        "New thread".into()
    } else {
        line.to_string()
    }
}

/// The part of a sent message that finds it in the chat.
fn marker_of(message: &str) -> String {
    flat(message).chars().take(120).collect()
}

fn worktree_paths(record: &Value) -> Vec<String> {
    record
        .get("worktrees")
        .and_then(Value::as_array)
        .map(|all| all.iter().filter_map(|w| w.get("path").and_then(Value::as_str)).map(String::from).collect())
        .unwrap_or_default()
}

pub(super) fn folders_of(record: &Value) -> Vec<String> {
    record.get("folders").and_then(Value::as_array).map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

/// A chat's lines as the verbs read them: what went to the agent and what
/// came back, steps and thoughts left out.
struct Line {
    role: &'static str,
    text: String,
}

fn lines_of(chat: &Map<String, Value>) -> Vec<Line> {
    chat.get("messages")
        .and_then(Value::as_array)
        .map(|all| {
            all.iter()
                .filter_map(|m| {
                    let role = match m.get("kind").and_then(Value::as_str)? {
                        "user" => "you",
                        "relay" => "relay",
                        "assistant" => "agent",
                        "error" if m.get("cancelled") == Some(&Value::Bool(true)) => "stopped",
                        "error" => "error",
                        _ => return None,
                    };
                    Some(Line { role, text: text(m, "text") })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn to_agent(l: &Line) -> bool {
    l.role == "you" || l.role == "relay"
}

fn role_label(role: &str) -> &'static str {
    match role {
        "you" => "Operator",
        "agent" => "Agent",
        "relay" => "Message",
        "error" => "Error",
        _ => "Stopped",
    }
}

/// What the thread waits on the operator for: its question, with the
/// choices it offers (eight at most), and the tool uses it
/// asked to run.
fn pending_of(chat: &Map<String, Value>) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(q) = chat.get("question").filter(|q| q.is_object()) {
        let kind = Some(text(q, "kind")).filter(|k| !k.is_empty()).unwrap_or_else(|| "question".into());
        let mut entry = json!({"question": text(q, "question"), "kind": kind});
        if let Some(options) = q.get("options").and_then(Value::as_array).filter(|o| !o.is_empty()) {
            entry["options"] = options.iter().take(8).cloned().collect::<Vec<_>>().into();
        }
        out.push(entry);
    }
    for a in chat.get("approvals").and_then(Value::as_array).into_iter().flatten() {
        let what = [text(a, "title"), text(a, "toolName"), text(a, "tool")].into_iter().find(|s| !s.is_empty()).unwrap_or_default();
        out.push(json!({"question": format!("Allow {what}?"), "kind": "approval"}));
    }
    out
}

fn is_error(reply: &Map<String, Value>) -> bool {
    reply.get("type").and_then(Value::as_str) == Some("error")
}

/// What a thread's chat says about its state: the rest of `stateOf`'s facts
/// beside the record's.
#[derive(Default)]
pub(super) struct Facts {
    pub(super) pending: Vec<Value>,
    /// Its turn has not ended.
    pub(super) working: bool,
    /// What its chat watches between turns (watch1), in words: the
    /// longest-running work's label. A watch counts as working.
    watching: Option<String>,
    /// A chat session for it runs in the engine.
    live: bool,
    provider: String,
    /// The last turn ended in an error.
    failed: bool,
    /// It has a conversation: a chat that has never run is not dormant yet,
    /// its first turn is on its way.
    pub(super) talked: bool,
    /// The thread's goal as the chat read carries it.
    goal: Option<Value>,
    /// The builds and test runs the shown steps ran (build1), oldest first.
    builds: Vec<Value>,
}

/// A thread's one explicit status for outside agents and `slatectl`:
/// working, finished, blocked, needs_operator, failed or idle, with the
/// note that says why. Derived only from the record's flags
/// (`set_thread_state`), its goal (`update_goal`), whether a turn runs or
/// background work it left runs (watch1: working, not finished or idle), what
/// waits on the operator, and the last turn's error; never from what the
/// transcript's words say.
pub(super) fn thread_status(r: &Value, on_turn: bool, f: &Facts) -> (&'static str, Option<String>) {
    let said = |v: Option<&Value>| v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let goal_status = f.goal.as_ref().map(|g| text(g, "status")).unwrap_or_default();
    let goal_note = said(f.goal.as_ref().and_then(|g| g.get("note")));
    if let Some(q) = f.pending.first() {
        return ("needs_operator", Some(text(q, "question")));
    }
    if let Some(needs) = said(r.get("needsYou")) {
        return ("needs_operator", Some(needs));
    }
    if on_turn || r.get("preparing").is_some_and(|p| !p.is_null()) {
        return ("working", None);
    }
    // Background work it left running between turns (watch1) is the thread still working.
    if let Some(label) = &f.watching {
        return ("working", Some(label.clone()));
    }
    if goal_status == "blocked" {
        return ("blocked", goal_note);
    }
    if f.failed {
        return ("failed", None);
    }
    if let Some(done) = said(r.get(crate::thread_state::FINISHED)) {
        return ("finished", Some(done));
    }
    if goal_status == "complete" {
        return ("finished", goal_note);
    }
    ("idle", None)
}

/// The status block beside a thread's row: its status and note, its goal,
/// the branch it works on in each repo and the last build and test result
/// its steps reported. The last turn's files are added by the reads that
/// can afford git ([with_changed_files]).
pub(super) fn status_block(h: &Host, r: &Value, f: &Facts) -> Map<String, Value> {
    let on_turn = h.working.contains(&text(r, "id")) || f.working;
    let (status, note) = thread_status(r, on_turn, f);
    let mut out = Map::new();
    // Not `status`: an MCP answer's `status` is how the call went.
    out.insert("threadStatus".into(), status.into());
    if let Some(note) = note {
        out.insert("note".into(), note.into());
    }
    if let Some(goal) = &f.goal {
        out.insert("goal".into(), goal.clone());
    }
    let branches: Vec<Value> = r
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|w| !text(w, "branch").is_empty())
        .map(|w| json!({"repo": leaf(&text(w, "folder")), "branch": text(w, "branch")}))
        .collect();
    if !branches.is_empty() {
        out.insert("branches".into(), branches.into());
    }
    let mut checks = Map::new();
    for b in f.builds.iter().filter(|b| text(b, "outcome") != "running") {
        let kind = text(b, "kind");
        if kind == "build" || kind == "test" {
            let mut entry = json!({"label": text(b, "label"), "outcome": text(b, "outcome")});
            if let Some(code) = b.get("exitCode").filter(|c| c.is_i64()) {
                entry["exitCode"] = code.clone();
            }
            checks.insert(kind, entry);
        }
    }
    if !checks.is_empty() {
        out.insert("checks".into(), Value::Object(checks));
    }
    out
}

/// [row] with the files the thread's last turn changed, read with git.
pub(super) async fn with_changed_files(h: &Host, mut row: Value) -> Value {
    let (dir, id) = (h.dir.clone(), text(&row, "id"));
    let files = tokio::task::spawn_blocking(move || crate::rewind::last_turn_files(Path::new(&dir), &id)).await.unwrap_or_default();
    if let Some(map) = row.as_object_mut() {
        map.insert("changedFiles".into(), files.into());
    }
    row
}

/// One line of a status block for a text answer.
pub(super) fn status_line(row: &Value) -> String {
    let mut out = format!("Status: {}", text(row, "threadStatus"));
    let note = text(row, "note");
    if !note.is_empty() {
        out.push_str(&format!(" - {note}"));
    }
    if let Some(goal) = row.get("goal") {
        out.push_str(&format!("\nGoal ({}): {}", text(goal, "status"), text(goal, "objective")));
    }
    for b in row.get("branches").and_then(Value::as_array).into_iter().flatten() {
        out.push_str(&format!("\nBranch: {} {}", text(b, "repo"), text(b, "branch")));
    }
    if let Some(checks) = row.get("checks").and_then(Value::as_object) {
        for (kind, c) in checks {
            out.push_str(&format!("\nLast {kind}: {} ({})", text(c, "outcome"), text(c, "label")));
        }
    }
    if let Some(files) = row.get("changedFiles").and_then(Value::as_array).filter(|f| !f.is_empty()) {
        let shown: Vec<&str> = files.iter().filter_map(Value::as_str).take(20).collect();
        let more = files.len().saturating_sub(shown.len());
        out.push_str(&format!(
            "\nChanged in the last turn: {}{}",
            shown.join(", "),
            if more > 0 { format!(" (+{more} more)") } else { String::new() }
        ));
    }
    out
}

/// A chat's `watching` (watch1) as a status note.
fn watch_note(watching: &Value) -> String {
    let label = text(watching, "label");
    match watching.get("agents").and_then(Value::as_u64).unwrap_or(0) {
        0 if label.is_empty() => "Watching background work".into(),
        0 => format!("Watching {label}"),
        1 => format!("1 sub-agent working: {label}"),
        n => format!("{n} sub-agents working, the longest on {label}"),
    }
}

/// How many of a chat's newest messages a row's state is read from.
const FACT_LINES: usize = 20;

impl Facts {
    pub(super) fn of(chat: &Map<String, Value>) -> Facts {
        let lines = lines_of(chat);
        Facts {
            talked: !lines.is_empty(),
            pending: pending_of(chat),
            working: chat.get("working") == Some(&Value::Bool(true)),
            watching: chat.get("watching").filter(|w| w.is_object()).map(watch_note),
            live: chat.get("live") == Some(&Value::Bool(true)),
            provider: chat.get("provider").and_then(Value::as_str).unwrap_or_default().to_string(),
            failed: lines.last().is_some_and(|l| l.role == "error"),
            goal: chat.get("goal").filter(|g| g.is_object()).cloned(),
            builds: chat.get("builds").and_then(Value::as_array).cloned().unwrap_or_default(),
        }
    }
}

impl Engine {
    /// A `slatectl thread` verb from the chat of thread [caller].
    pub(super) async fn cli_thread(self: &Arc<Self>, caller: &str, request: &Request) -> Answer {
        let budget = request.answer_budget_ms(now_ms()) - 1000;
        let mut call = Call::operator(request);
        call.from_thread = (!caller.is_empty()).then(|| caller.to_string());
        self.thread_verb(&call, &request.command, budget).await
    }

    /// A verb for an outside agent over MCP, at its level now: [command] as
    /// `slatectl` names it, any waiting within [budget].
    pub(super) async fn outside_thread(self: &Arc<Self>, caller: Caller, command: &str, args: Map<String, Value>, budget: Duration) -> Answer {
        let write = VERBS.iter().any(|(_, c, write)| *c == command && *write);
        if let Some(refused) = refusal(caller.level, write) {
            return Answer::error("forbidden", refused);
        }
        let budget = i64::try_from(budget.as_millis()).unwrap_or(i64::MAX);
        self.thread_verb(&Call::outside(caller, args), command, budget).await
    }

    /// A teammate's `watch_threads` (`builder.threads`), `message_thread`
    /// (`builder.message`) or `start_thread` (`builder.start`). [own] are the
    /// threads it started, newest first: it reads them and their sub-threads,
    /// and messages only them, so a word for a sub-thread goes through its
    /// coordinator. A thread it starts is in its own workspace and kept as
    /// its own.
    pub(super) async fn builder_verb(
        self: &Arc<Self>,
        mate: &super::teammate_cli::Teammate<'_>,
        own: &[String],
        command: &str,
        args: Map<String, Value>,
        budget: i64,
    ) -> Answer {
        let Some((client, _events)) = AsyncClient::connect(&self.config.data_root).await else {
            return Answer::error("unavailable", crate::slatectl_catalog::APP_NOT_OPEN);
        };
        // Its automations run with no window open, and need their verbs then too.
        let open = self.automation_spaces();
        let mut hosts = Verbs::hosts(&client, &open).await;
        if hosts.is_empty() {
            return Answer::error("unavailable", NO_WORKSPACE);
        }
        // A teammate's mod threads run in the Mod Space: it reads and messages
        // them there whether or not a window has that space open.
        Verbs::add_mod_space(&client, &mut hosts, Path::new(&self.config.data_root)).await;
        if command == "builder.start" && args.get("mod") == Some(&Value::Bool(true)) {
            return self.mod_start(&client, hosts, &open, mate, args, budget).await;
        }
        if command == "builder.start" {
            let Some(host) = hosts.iter().find(|h| Path::new(&h.dir) == mate.workspace) else {
                return Answer::error("unavailable", NO_WORKSPACE);
            };
            let mut start = Map::new();
            for (from, to) in [
                ("brief", "message"),
                ("title", "title"),
                ("repo", "repo"),
                ("branch", "branch"),
                ("coordinator", "coordinator"),
                ("models", "models"),
            ] {
                if let Some(v) = args.get(from) {
                    start.insert(to.into(), v.clone());
                }
            }
            start.insert("workspace".into(), json!(host.id));
            start.insert("fromTeammate".into(), json!(mate.id));
            let c = Call::builder(mate.name, start);
            if !c.strings("models").is_empty() {
                return self.thread_try(&client, &hosts, &open, &c, budget).await;
            }
            return self.thread_start(&client, &hosts, &open, &c, budget).await;
        }
        let c = Call::builder(mate.name, args);
        let mine = |r: &Value| own.contains(&text(r, "id"));
        let watched = |r: &Value| mine(r) || r.get("parentId").and_then(Value::as_str).is_some_and(|p| own.iter().any(|o| o == p));
        let named = match c.string("id") {
            Some(id) => match Verbs::by_id(&hosts, &id) {
                Ok(Some(found)) => Some((id, Some(found))),
                Ok(None) => Some((id, None)),
                Err(refusal) => return refusal,
            },
            None => None,
        };
        match (command, named) {
            ("builder.threads", None) => {
                let found: Vec<(&Host, &Value)> = own.iter().filter_map(|id| Verbs::by_id(&hosts, id).ok().flatten()).take(BUILDER_WATCHED).collect();
                if found.is_empty() {
                    return Answer::ok("You have no threads open in CommandSlate yet.", json!({"threads": []}));
                }
                let (mut body, mut data) = (Vec::new(), Vec::new());
                for (h, r) in found {
                    let led = r.get(threads::COORDINATOR) == Some(&Value::Bool(true));
                    let answer = if led { Verbs::group(&client, h, r).await } else { Verbs::show(&client, h, r, &c).await };
                    let mut text_of = answer.text;
                    for q in r.get("requested").and_then(|q| q.get("requests")).and_then(Value::as_array).into_iter().flatten() {
                        text_of.push_str(&format!("\nPull request ({}): {}", text(q, "repo"), text(q, "url")));
                    }
                    body.push(text_of);
                    data.push(Value::Object(answer.data));
                }
                Answer::ok(body.join("\n\n"), json!({"threads": data}))
            }
            ("builder.threads", Some((_, Some((h, r))))) if watched(r) => Verbs::show(&client, h, r, &c).await,
            ("builder.message", Some((_, Some((h, r))))) if mine(r) => self.thread_send(&client, &hosts, h, r, &c, budget).await,
            ("builder.message", Some((id, Some((_, r))))) if watched(r) => Answer::error(
                "forbidden",
                format!(
                    "{id} is a sub-thread. Message its orchestrator ({}) and say the part is for {id}; the orchestrator passes it on.",
                    text(r, "parentId")
                ),
            ),
            ("builder.message", None) => Answer::error("invalid", "Name the thread to message by its id."),
            // Pushed and opened only on the operator's yes (open_land_requests).
            ("builder.request", Some((_, Some((_, r))))) if mine(r) => {
                let mut ask = c.clone();
                ask.args.insert("wait".into(), json!(false));
                let answer = self.request_open(&hosts, &ask, budget).await;
                if answer.status == "ok" {
                    let said = format!(
                        "Asked the developer to push and open the request for \"{}\". watch_threads shows its link once they say yes.",
                        text(r, "title")
                    );
                    Answer::ok(said, Value::Object(answer.data))
                } else {
                    answer
                }
            }
            ("builder.request", Some((id, Some((_, r))))) if watched(r) => Answer::error(
                "forbidden",
                format!(
                    "{id} is a sub-thread. Open the request for its orchestrator ({}); it takes in the work merged from {id}.",
                    text(r, "parentId")
                ),
            ),
            ("builder.request", None) => Answer::error("invalid", "Name the thread whose work the request is for by its id."),
            (_, Some((id, _))) => {
                Answer::error("notFound", format!("{id} is not a thread you started or one of its sub-threads; watch_threads lists yours."))
            }
            (other, _) => Answer::error("invalid", format!("This CommandSlate does not know \"{other}\".")),
        }
    }

    async fn thread_verb(self: &Arc<Self>, c: &Call, command: &str, budget: i64) -> Answer {
        let Some((client, _events)) = AsyncClient::connect(&self.config.data_root).await else {
            return Answer::error("unavailable", crate::slatectl_catalog::APP_NOT_OPEN);
        };
        let open = self.outside_open();
        let hosts = Verbs::hosts(&client, &open).await;
        if hosts.is_empty() {
            return Answer::error("unavailable", NO_WORKSPACE);
        }
        match command {
            "thread.capabilities" => Verbs::capabilities(&hosts, c).await,
            "thread.list" => Verbs::list(&client, &hosts, c).await,
            "thread.search" => Verbs::search(&client, &hosts, c).await,
            "thread.show" => match Verbs::find_thread(&hosts, c) {
                Ok((h, r)) => Verbs::show(&client, h, r, c).await,
                Err(refusal) => refusal,
            },
            "thread.wait" => match Verbs::find_thread(&hosts, c) {
                Ok((h, r)) => Verbs::wait(&client, c, h, &text(r, "id"), budget, false, None).await,
                Err(refusal) => refusal,
            },
            "thread.land.plan" => self.land_plan(&hosts, c).await,
            "thread.land" => self.land_start(&hosts, c, budget).await,
            "thread.land.show" => self.land_show(c, budget).await,
            "thread.land.answer" => self.land_answer(&hosts, c, budget).await,
            "thread.release.show" => self.release_show(&hosts, c).await,
            "thread.request.open" => self.request_open(&hosts, c, budget).await,
            "thread.request.show" => self.request_show(&hosts, c).await,
            "thread.request.merge" => self.request_merge(&hosts, c).await,
            "thread.push" => self.thread_push(&hosts, c).await,
            "thread.group" => match Verbs::find_thread(&hosts, c) {
                Ok((h, r)) => Verbs::group(&client, h, r).await,
                Err(refusal) => refusal,
            },
            "thread.start" if !c.strings("models").is_empty() => self.thread_try(&client, &hosts, &open, c, budget).await,
            "thread.start" => self.thread_start(&client, &hosts, &open, c, budget).await,
            "team.list" | "team.show" | "team.ask" | "project.show" | "thread.watch" => self.loop_verb(&client, &hosts, c, command, budget).await,
            "thread.send" => match Verbs::addressed_thread(&hosts, c) {
                Ok((h, r)) => {
                    let capped = Verbs::capped_report(h, r, c);
                    self.thread_send(&client, &hosts, h, r, capped.as_ref().unwrap_or(c), budget).await
                }
                Err(refusal) => refusal,
            },
            "thread.stop" => match Verbs::addressed_thread(&hosts, c) {
                Ok((h, r)) => {
                    let id = text(r, "id");
                    let reply = client.request_any("stopThread", json!({"workspaceDir": h.dir, "threadId": id})).await;
                    let row = Verbs::row_now(&client, h, r).await;
                    match reply.as_ref().filter(|r| !is_error(r)) {
                        Some(_) => Answer::ok(format!("Stopped {id}."), row),
                        None => Answer::of(
                            "failed",
                            reply.map(|r| text(&Value::Object(r), "message")).unwrap_or_else(|| "The engine did not answer.".into()),
                            row,
                        ),
                    }
                }
                Err(refusal) => refusal,
            },
            "thread.keep" => match self.keepable(&hosts, c) {
                Ok((h, r, others)) => {
                    let id = text(r, "id");
                    let reply = client.request_any("keepAttempt", json!({"workspaceDir": h.dir, "threadId": id})).await;
                    match reply.as_ref().filter(|r| !is_error(r)) {
                        Some(_) => Answer::ok(
                            format!(
                                "Kept {id}, now an ordinary thread. Archived, branches kept: {}.",
                                if others.is_empty() { "none".into() } else { others.join(", ") }
                            ),
                            json!({"id": id, "archived": others}),
                        ),
                        None => Answer::error(
                            "failed",
                            reply.map(|r| text(&Value::Object(r), "message")).unwrap_or_else(|| "The engine did not answer.".into()),
                        ),
                    }
                }
                Err(refusal) => refusal,
            },
            other => Answer::error("invalid", format!("This CommandSlate does not know \"{other}\".")),
        }
    }

    /// The attempt `thread keep` names (try1) and the open ones it sets
    /// aside, or why not. The choice is the operator's: a thread's agent keeps
    /// only what its own chat asked for, on a turn the operator typed there.
    pub(super) fn keepable<'a>(&self, hosts: &'a [Host], c: &Call) -> Result<(&'a Host, &'a Value, Vec<String>), Answer> {
        let (h, r) = Verbs::addressed_thread(hosts, c)?;
        let (id, group) = (text(r, "id"), text(r, threads::ATTEMPT_GROUP));
        if group.is_empty() {
            return Err(Answer::error("invalid", format!("{id} is not an attempt at a task tried on several models, or one was already kept.")));
        }
        let theirs = c.cli && c.from_thread.as_ref().is_none_or(|caller| text(r, threads::ATTEMPT_ROOT) == *caller && self.operator_turn(caller));
        if !theirs {
            return Err(Answer::error(
                "forbidden",
                "The operator chooses which attempt to keep: they say so in the chat of the thread that asked for the attempts, or press Keep this one on its Overview.",
            ));
        }
        let others: Vec<String> = h
            .threads
            .iter()
            .filter(|o| text(o, threads::ATTEMPT_GROUP) == group && o.get("archivedAt").is_none_or(Value::is_null))
            .map(|o| text(o, "id"))
            .filter(|o| *o != id)
            .collect();
        let working: Vec<&str> = others.iter().filter(|o| h.working.contains(o)).map(String::as_str).collect();
        if !working.is_empty() && !c.flag("anyway") {
            return Err(Answer::error(
                "invalid",
                format!("Still working: {}. Keeping {id} stops them. Ask the operator, then run it again with --anyway.", working.join(", ")),
            ));
        }
        Ok((h, r, others))
    }

    /// A teammate's `start_thread` with `mod`: the thread runs in the Mod
    /// Space, made with its icon the first time, in the mod's own folder and
    /// repo there (its `repo`, else its title, as a folder name), in that
    /// checkout with no worktree, so what it commits there is what the
    /// installed copy follows. It is kept on the teammate as any thread it
    /// starts, wherever the teammate is.
    async fn mod_start(
        self: &Arc<Self>,
        client: &AsyncClient,
        mut hosts: Vec<Host>,
        open: &[String],
        mate: &super::teammate_cli::Teammate<'_>,
        args: Map<String, Value>,
        budget: i64,
    ) -> Answer {
        let named = ["repo", "title"]
            .iter()
            .find_map(|k| args.get(*k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()))
            .map(leaf)
            .unwrap_or_default();
        let root = PathBuf::from(&self.config.data_root);
        let made = tokio::task::spawn_blocking(move || {
            let (space, created) = crate::mod_space::ensure(&root)?;
            let (space, folder) = crate::mod_space::mod_folder(&root, &space, &named)?;
            Ok::<_, crate::workspaces::WsError>((space, folder, created))
        })
        .await;
        let (space, folder, created) = match made {
            Ok(Ok(made)) => made,
            Ok(Err((_, why))) => return Answer::error("failed", format!("The Mod Space could not be made ready: {why}")),
            Err(_) => return Answer::error("failed", "The Mod Space could not be made ready."),
        };
        let dir = space.workspace_dir.to_string_lossy().into_owned();
        // The app lists the new space, or the mod's new folder in it.
        self.tell_workspaces_changed(&dir);
        if created {
            log(format!("made the Mod Space at {} for {}'s mod", space.root.display(), mate.name));
        }
        hosts.retain(|h| !threads::same_path(&h.dir, &dir));
        Verbs::add_mod_space(client, &mut hosts, Path::new(&self.config.data_root)).await;
        let Some(host) = hosts.iter().find(|h| threads::same_path(&h.dir, &dir)) else {
            return Answer::error("failed", "The Mod Space was made but could not be read.");
        };
        let mut start = Map::new();
        for (from, to) in [("brief", "message"), ("title", "title")] {
            if let Some(v) = args.get(from) {
                start.insert(to.into(), v.clone());
            }
        }
        start.insert("repo".into(), json!(folder));
        start.insert("workspace".into(), json!(host.id));
        start.insert("fromTeammate".into(), json!(mate.id));
        start.insert(TEAMMATE_HOME.into(), json!(mate.workspace.to_string_lossy()));
        start.insert("options".into(), json!({"worktree": "off"}));
        let c = Call::builder(mate.name, start);
        self.thread_start(client, &hosts, open, &c, budget).await
    }

    /// Tells every app watching threads that the space list changed, so it reads it again.
    pub(super) fn tell_workspaces_changed(&self, workspace_dir: &str) {
        let event = json!({ "type": reply::WORKSPACES_CHANGED, "workspaceDir": workspace_dir });
        let st = self.state.locked();
        for conn in st.conns.values().filter(|c| c.watches_threads) {
            conn.control(event.clone());
        }
    }

    async fn thread_start(self: &Arc<Self>, client: &AsyncClient, hosts: &[Host], open: &[String], c: &Call, budget: i64) -> Answer {
        let until = now_ms() + budget.max(0);
        // A sub-thread starts in its coordinator's workspace, whatever the caller named.
        let parent = match c.string("parent") {
            Some(named) => match Verbs::find_parent(hosts, c, &named) {
                Ok(found) => Some(found),
                Err(refusal) => return refusal,
            },
            None => None,
        };
        let host = match parent {
            Some((h, _)) => h,
            None => match Verbs::workspace(hosts, &c.string("workspace").unwrap_or_else(|| ".".into()), c) {
                Ok(h) => h,
                Err(refusal) => return refusal,
            },
        };
        // A teammate's proposal comes back with its brief: that is the first message.
        let Some(message) = c.string("message").or_else(|| c.string("brief")) else {
            return Answer::error("invalid", "Say what the thread is for: the message (or a proposal's brief) starts its first turn.");
        };
        // The space the teammate is on: the thread's own, unless a teammate's
        // mod thread starts in the Mod Space ([mod_start]). Only a teammate's
        // own start names another, so an outside agent cannot.
        let mate_home = c.builder.as_ref().and_then(|_| c.string(TEAMMATE_HOME)).unwrap_or_else(|| host.dir.clone());
        // The teammate whose proposal this is, recorded as the thread's origin.
        let from_teammate = match c.string("fromTeammate") {
            None => None,
            Some(named) => match crate::team::read_team(Path::new(&mate_home)) {
                Ok(roster) => match roster.iter().find(|t| t.id == named || t.name.eq_ignore_ascii_case(&named)) {
                    Some(t) => Some((t.id.clone(), t.name.clone())),
                    None => {
                        let names: Vec<String> = roster.iter().map(|t| format!("{} ({})", t.name, t.id)).collect();
                        return Answer::error("notFound", format!("No teammate \"{named}\" in {}. Its team: {}.", host.name, names.join(", ")));
                    }
                },
                Err(e) => return Answer::error("failed", format!("The team could not be read: {e}")),
            },
        };
        // An outside agent starts threads only as far as the operator lets it,
        // and so does a coordinator it started: its sub-threads count in the
        // same budgets. The place taken is held until the thread is made.
        let budget_agent = if c.is_outside() {
            Some(c.agent_id.clone())
        } else {
            parent.and_then(|(_, p)| p.get(threads::OUTSIDE_AGENT_ID).and_then(Value::as_str)).map(String::from)
        };
        let reservation = match budget_agent.clone() {
            Some(agent) => {
                let root = PathBuf::from(&self.config.data_root);
                let allowed = tokio::task::spawn_blocking(move || crate::outside_agents::may_start(&root, &agent)).await;
                match allowed {
                    Ok(Ok(held)) => Some(held),
                    Ok(Err(why)) if c.is_outside() => return Answer::error("forbidden", why),
                    Ok(Err(why)) => {
                        return Answer::error(
                            "forbidden",
                            format!("This orchestrator was started by an outside agent, and its sub-threads count in that agent's budgets. {why}"),
                        )
                    }
                    Err(_) => return Answer::error("failed", "The agent's budgets could not be read."),
                }
            }
            None => None,
        };
        let coordinator = c.flag("coordinator");
        if coordinator && parent.is_some() {
            return Answer::error(
                "invalid",
                "A sub-thread cannot coordinate: sub-threads do not nest. Start it with coordinator or with parent, not both.",
            );
        }
        if let Some((unknown, _)) = c.options().into_iter().find(|(k, _)| !START_OPTIONS.iter().any(|(o, _)| o == k)) {
            let known: Vec<&str> = START_OPTIONS.iter().map(|(k, _)| *k).collect();
            return Answer::error("invalid", format!("Unknown option {unknown}. Options: {}.", known.join(", ")));
        }
        let repos = match parent {
            Some((_, p)) if c.strings("repo").is_empty() => Verbs::parent_repos(p),
            _ => match Verbs::start_repos(host, c, parent.map(|(_, p)| p)) {
                Ok(repos) => repos,
                Err(refusal) => return refusal,
            },
        };
        let typed_title = c.string("title");
        let title = clip(&typed_title.clone().unwrap_or_else(|| first_line(&message)), TITLE_MAX);
        // A sub-thread always has worktrees of its own, so its work merges back as a branch.
        let worktrees = parent.is_some() || c.option("worktree").as_deref() != Some("off");
        // A proposal's branch names the new branch in every repo it works in.
        let branch = c.string("branch").filter(|_| parent.is_none());
        let repo_entry = |leaf: &String| {
            let mut entry = json!({"folder": leaf, "role": if worktrees { "worktree" } else { "checkout" }});
            if let Some(base) = parent.and_then(|(_, p)| Verbs::parent_branch(host, p, leaf)) {
                entry["baseBranch"] = base.into();
            }
            if let Some(branch) = &branch {
                entry["branch"] = branch.clone().into();
            }
            entry
        };
        let mut request = json!({
            "clientMsgId": format!("outside-{}", chrono::Utc::now().timestamp_micros()),
            "title": title,
            "context": message,
            "repos": repos.iter().map(repo_entry).collect::<Vec<_>>(),
            "createWorktrees": worktrees,
            "branchPrefix": c.option("branch-prefix").unwrap_or_else(|| DEFAULT_BRANCH_PREFIX.into()),
            "mergeToMain": c.option("merge-to-main").as_deref() == Some("on"),
            "firstTurn": if c.option("first-turn").as_deref() == Some("discuss") { "discuss" } else { "auto" },
        });
        if let Some(provider) = c.string("provider") {
            request["harness"] = provider.into();
        }
        if let Some(model) = c.string("model") {
            request["model"] = model.into();
        }
        let mut stamp = Map::new();
        stamp.insert("startedBy".into(), c.name.clone().into());
        // Whose budgets the thread counts in, so a coordinator's sub-threads count there too.
        if let Some(agent) = &budget_agent {
            stamp.insert(threads::OUTSIDE_AGENT_ID.into(), agent.clone().into());
        }
        if c.level == "ask" {
            stamp.insert("askEachTime".into(), true.into());
        }
        if let Some((_, p)) = parent {
            stamp.insert("parentId".into(), text(p, "id").into());
            stamp.insert(threads::OWN_WORKTREES.into(), true.into());
            // A coordinator an Ask each time agent started asks before tools,
            // and so do the sub-threads it starts.
            if p.get("askEachTime") == Some(&Value::Bool(true)) {
                stamp.insert("askEachTime".into(), true.into());
            }
        }
        if coordinator {
            stamp.insert(threads::COORDINATOR.into(), true.into());
        }
        if let Some(group) = &c.attempt_group {
            stamp.insert(threads::ATTEMPT_GROUP.into(), group.clone().into());
            // Only a thread of this space can show the attempts as its own.
            if let Some(asked_in) = c.from_thread.as_ref().filter(|id| host.threads.iter().any(|r| text(r, "id") == **id)) {
                stamp.insert(threads::ATTEMPT_ROOT.into(), asked_in.clone().into());
            }
        }
        if let Some((id, name)) = &from_teammate {
            stamp.insert("fromTeammate".into(), crate::team_store::from_teammate(id, name));
        }
        let (root, dir, eng, chat_only) = (PathBuf::from(&self.config.data_root), host.dir.clone(), self.clone(), repos.is_empty());
        let (listed_tx, listed_rx) = tokio::sync::oneshot::channel::<String>();
        let listed_tx = std::sync::Mutex::new(Some(listed_tx));
        let (reservation, kept_as) = (std::sync::Mutex::new(reservation), title.clone());
        let mut made = tokio::task::spawn_blocking(move || {
            let listed = |id: &str| {
                // Kept under the agent for its budgets and Settings the moment
                // it exists, however long the rest takes; a start that never
                // makes a record frees its place when this is dropped.
                if let Some(held) = reservation.locked().take() {
                    if let Err(e) = held.record(crate::outside_agents::Started::new(id, &dir, &kept_as)) {
                        log(format!("thread {id}'s start was not kept under its agent: {e}"));
                    }
                }
                eng.phone_thread(dir.clone(), id.to_string(), PhoneThread::Listed);
                if let Some(tx) = listed_tx.locked().take() {
                    let _ = tx.send(id.to_string());
                }
            };
            let env = plan::Env::live();
            if chat_only {
                plan::create_chat_only(&root, &dir, &request, &env, &listed, &stamp)
            } else {
                plan::create_stamped(&root, &dir, &request, &env, &listed, &stamp)
            }
        });
        // The id goes back as soon as the record exists; the worktrees are
        // cut and set up behind it, as the idea box's preparing thread is.
        let wait_for = Duration::from_millis(u64::try_from(budget.max(0)).unwrap_or(0));
        let listed = tokio::select! {
            listed = listed_rx => listed.ok(),
            _ = tokio::time::sleep(wait_for) => None,
        };
        let Some(id) = listed else {
            return match tokio::time::timeout(Duration::from_secs(1), &mut made).await {
                Ok(Ok(made)) => {
                    let created = made.outcome.is_created();
                    Answer::error(
                        "failed",
                        made.outcome.error.filter(|_| !created).unwrap_or_else(|| "CommandSlate could not create the thread.".into()),
                    )
                }
                Ok(Err(_)) => Answer::error("failed", "CommandSlate could not create the thread."),
                Err(_) => Answer::error("failed", "thread.start failed: TimeoutException: still creating"),
            };
        };
        // Kept under the teammate whose proposal it was, as the app's Start thread keeps it.
        if let Some((mate, _)) = from_teammate.clone() {
            let (dir, id, title, message) = (mate_home.clone(), id.clone(), title.clone(), message.clone());
            let _ = tokio::task::spawn_blocking(move || crate::team_store::record_thread(Path::new(&dir), &mate, &id, &title, &message)).await;
        }
        let (eng, dir, started) = (self.clone(), host.dir.clone(), id.clone());
        let (lead, started_as) = (parent.map(|(_, p)| text(p, "id")), title.clone());
        tokio::spawn(async move {
            let why = match made.await {
                Ok(made) if made.outcome.is_created() => {
                    eng.phone_thread(dir, started, PhoneThread::Started { kickoff: made.kickoff });
                    return;
                }
                Ok(made) => made.outcome.error.unwrap_or_else(|| "CommandSlate could not create the thread.".into()),
                Err(_) => "its creation stopped".to_string(),
            };
            log(format!("thread {started} was not started: {why}"));
            // A sub-thread that never started still reports, so its coordinator is not left waiting.
            if let Some(lead) = lead {
                let report = format!(
                    "Failed: this sub-thread could not be started: {why}\nStart the piece again with `slatectl thread start`, or tell the operator."
                );
                if let Err(e) = eng.send_report_for(&dir, &started, &started_as, &lead, &report).await {
                    log(format!("a report for sub-thread {started} did not reach {lead}: {e}"));
                }
            }
        });
        if typed_title.is_none() {
            self.name_from(&host.dir, &id, &title, &message);
        }
        if c.flag("wait") {
            return Verbs::wait(client, c, host, &id, until - now_ms(), true, None).await;
        }
        let now = Verbs::hosts(client, open).await;
        let mut row = None;
        if let Some(h) = now.iter().find(|h| h.dir == host.dir) {
            if let Some(r) = h.threads.iter().find(|r| text(r, "id") == id) {
                row = Some(Verbs::row_now(client, h, r).await);
            }
        }
        let row = row.unwrap_or_else(
            || json!({"id": id, "title": title, "workspace": host.name, "workspaceId": host.id, "repos": repos, "state": "preparing"}),
        );
        let shown = text(&row, "title");
        let body = if repos.is_empty() {
            format!("Started {id} in {} (no project): {shown}", host.name)
        } else {
            format!("Started {id} in {} ({}): {shown}", host.name, repos.join(", "))
        };
        Answer::ok(body, row)
    }

    /// A start that names `models` (try1): the one task tried on each, as
    /// the idea box's Shift-click does. Every model is checked before any
    /// thread starts; the task is named once, and each attempt is an
    /// ordinary start on its own branch, stamped with the group the sidebar
    /// folds and the compare view reads.
    async fn thread_try(self: &Arc<Self>, client: &AsyncClient, hosts: &[Host], open: &[String], c: &Call, budget: i64) -> Answer {
        let until = now_ms() + budget.max(0);
        let picks = match attempt_picks(&c.strings("models")) {
            Ok(picks) => picks,
            Err(why) => return Answer::error("invalid", why),
        };
        if c.string("provider").is_some() || c.string("model").is_some() {
            return Answer::error("invalid", "Name every model in models (provider:model), not in provider or model as well.");
        }
        if c.string("parent").is_some() || c.flag("coordinator") {
            return Answer::error(
                "invalid",
                "Each attempt is an ordinary thread: an orchestrator or a sub-thread cannot be tried on several models.",
            );
        }
        if c.option("worktree").as_deref() == Some("off") {
            return Answer::error("invalid", "Each attempt works on its own branch, so worktree cannot be off.");
        }
        let host = match Verbs::workspace(hosts, &c.string("workspace").unwrap_or_else(|| ".".into()), c) {
            Ok(h) => h,
            Err(refusal) => return refusal,
        };
        match Verbs::start_repos(host, c, None) {
            Ok(repos) if repos.is_empty() => {
                return Answer::error("invalid", "Attempts are compared by their changes, so name a repo for them to work in.");
            }
            Ok(_) => {}
            Err(refusal) => return refusal,
        }
        let Some(message) = c.string("message").or_else(|| c.string("brief")) else {
            return Answer::error("invalid", "Say what the task is: the message starts each attempt's first turn.");
        };
        // Checked up front, so a model this computer cannot run starts none of them.
        let asked = picks.clone();
        let refused = tokio::task::spawn_blocking(move || {
            let env = plan::Env::live();
            asked.iter().find_map(|(provider, model)| {
                if !(env.ready)(provider) {
                    return Some(format!("{provider} cannot run on this computer. {}", plan::NEEDS_AGENT));
                }
                let offered = (env.models_for)(provider);
                model
                    .as_ref()
                    .filter(|m| !offered.is_empty() && !offered.contains(m))
                    .map(|m| format!("{provider} does not offer {m} here. It offers: {}.", offered.join(", ")))
            })
        })
        .await
        .unwrap_or_else(|_| Some("The agents on this computer could not be read.".into()));
        if let Some(why) = refused {
            return Answer::error("invalid", why);
        }
        // One name for the task: the model tells its attempts apart.
        let title = match c.string("title") {
            Some(typed) => clip(&typed, TITLE_MAX),
            None => {
                let naming = client.request_any("nameThread", json!({"workspaceDir": host.dir, "brief": message}));
                let named = tokio::time::timeout(NAME_TRY_WAIT, naming).await.ok().flatten().filter(|r| !is_error(r));
                let named = named.and_then(|r| r.get("title").and_then(Value::as_str).map(str::trim).filter(|t| !t.is_empty()).map(String::from));
                clip(&named.unwrap_or_else(|| first_line(&message)), TITLE_MAX)
            }
        };
        let base = match c.string("branch") {
            Some(typed) => typed,
            None => {
                format!("{}/{}", c.option("branch-prefix").unwrap_or_else(|| DEFAULT_BRANCH_PREFIX.into()), crate::worktrees::slugify_title(&title))
            }
        };
        let group = format!("ag-{}", chrono::Utc::now().timestamp_micros());
        let (mut lines, mut started) = (Vec::new(), Vec::new());
        for (provider, model) in &picks {
            let mut args = c.args.clone();
            for key in ["models", "wait", "provider", "model"] {
                args.remove(key);
            }
            args.insert("provider".into(), provider.clone().into());
            if let Some(model) = model {
                args.insert("model".into(), model.clone().into());
            }
            args.insert("title".into(), title.clone().into());
            args.insert("branch".into(), attempt_branch(&base, provider, model.as_deref()).into());
            let one = Call { args, attempt_group: Some(group.clone()), ..c.clone() };
            let answer = self.thread_start(client, hosts, open, &one, (until - now_ms()).max(1_000)).await;
            let named = model.clone().unwrap_or_else(|| provider.clone());
            if answer.status != "ok" {
                // The first is the task: nothing else starts without it.
                if started.is_empty() {
                    return answer;
                }
                lines.push(format!("{named}: not started. {}", answer.text));
                continue;
            }
            lines.push(format!("{named}: {}", answer.text));
            started.push(Value::Object(answer.data));
        }
        let body = format!(
            "Trying \"{title}\" on {} models. The operator sees them as one task and keeps one. When they tell you which, run `slatectl thread keep <id>`.\n{}",
            started.len(),
            lines.join("\n")
        );
        Answer::ok(body, json!({"attemptGroup": group, "title": title, "threads": started}))
    }

    /// The threads a land brings: `threads` in order, or `id` - a
    /// coordinator (or one of its sub-threads) bringing the whole group,
    /// the coordinator first. All in one workspace.
    fn land_records<'a>(hosts: &'a [Host], c: &Call) -> Result<(&'a Host, Vec<&'a Value>), Answer> {
        let named = c.strings("threads");
        if !named.is_empty() {
            let mut host: Option<&Host> = None;
            let mut out: Vec<&Value> = Vec::new();
            for n in &named {
                let mut one = Call { args: Map::new(), ..c.clone() };
                one.args.insert("id".into(), n.clone().into());
                let (h, r) = Verbs::find_thread(hosts, &one)?;
                if host.is_some_and(|x| x.dir != h.dir) {
                    return Err(Answer::error("invalid", "A land's threads must all be in one workspace."));
                }
                host = Some(h);
                if !out.iter().any(|x| text(x, "id") == text(r, "id")) {
                    out.push(r);
                }
            }
            return Ok((host.unwrap(), out));
        }
        let (h, r) = Verbs::find_thread(hosts, c)?;
        let lead = match r.get("parentId").and_then(Value::as_str) {
            Some(pid) => h.threads.iter().find(|t| text(t, "id") == pid).unwrap_or(r),
            None => r,
        };
        let lead_id = text(lead, "id");
        let mut out = vec![lead];
        out.extend(h.threads.iter().filter(|t| t.get("parentId").and_then(Value::as_str) == Some(lead_id.as_str())));
        // The order the operator chose from a plan's suggestion (setLandOrder), the coordinator kept first.
        if let Some(order) = lead.get("landOrder").and_then(Value::as_array) {
            let at = |r: &&Value| order.iter().position(|id| id.as_str() == Some(text(r, "id").as_str())).unwrap_or(usize::MAX);
            out[1..].sort_by_key(at);
        }
        Ok((h, out))
    }

    fn land_by(hosts: &[Host], c: &Call) -> String {
        if let Some(id) = &c.from_thread {
            if let Some(r) = hosts.iter().flat_map(|h| h.threads.iter()).find(|r| text(r, "id") == *id) {
                return format!("Thread \"{}\"", text(r, "title"));
            }
        }
        c.name.clone()
    }

    /// The operator typed it in a terminal: slatectl from no thread's chat.
    fn land_by_operator(c: &Call) -> bool {
        c.cli && c.from_thread.is_none()
    }

    /// ship1: whether a push, request open or merge that [c] asks for goes
    /// through with no card. Only when every one of these holds: it comes
    /// from a thread's own chat and acts on that thread alone ([targets] is
    /// just it), the thread is on Full access (`thread_chat::ships_on_ask`),
    /// and the turn its agent is answering is the operator's own typing in
    /// it. Anything else (Ask each time, another thread, a group, an outside
    /// agent, a terminal, a relay turn) keeps the card. The handlers' other
    /// checks run either way, and releases always ask.
    pub(super) fn ships_unasked(&self, hosts: &[Host], c: &Call, targets: &[String]) -> bool {
        let Some(h) = self.hosting_operators_ask(hosts, c, targets) else { return false };
        crate::thread_chat::ships_on_ask(Path::new(&h.dir), &targets[0])
    }

    /// The host of [targets]' one thread when the call is that thread's own
    /// agent answering the operator's own typed turn there: the engine's
    /// reading of the turn's source, never the agent's word.
    fn hosting_operators_ask<'a>(&self, hosts: &'a [Host], c: &Call, targets: &[String]) -> Option<&'a Host> {
        let caller = c.from_thread.as_deref()?;
        if !c.cli || c.builder.is_some() || targets.len() != 1 || targets[0] != caller || !self.operator_turn(caller) {
            return None;
        }
        hosts.iter().find(|h| h.threads.iter().any(|r| text(r, "id") == caller))
    }

    /// `closeThreadRequest` (ship1): the Close PR on an Auto-push toast. Only
    /// a request the thread's record says it opened is closed, through the
    /// operator's signed-in `gh` or `glab` in that repo; its branch is kept.
    pub(super) async fn close_thread_request(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (given, id, url) = (field("workspaceDir"), field("threadId"), field("url"));
        let root = PathBuf::from(&self.config.data_root);
        let closed = tokio::task::spawn_blocking(move || -> Result<(), (&'static str, String)> {
            let ws = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
            let record = records.iter().find(|r| text(r, "id") == id).ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {id}")))?;
            let opened = record.pointer("/requested/requests").and_then(Value::as_array).into_iter().flatten();
            let Some(request) = opened.into_iter().find(|r| !url.is_empty() && text(r, "url") == url) else {
                return Err((ERROR_BAD_REQUEST, "that request is not one this thread opened".into()));
            };
            let gitlab = url.contains("/merge_requests/");
            let (cli, args): (&str, Vec<String>) = if gitlab {
                let number = request_number(&url).ok_or_else(|| (ERROR_BAD_REQUEST, "the request's URL has no number".to_string()))?;
                ("glab", vec!["mr".into(), "close".into(), number.to_string()])
            } else {
                ("gh", vec!["pr".into(), "close".into(), url.clone()])
            };
            match crate::ship::cli_run(&text(request, "dir"), cli, &args, Duration::from_secs(60)) {
                Some(run) if run.code == 0 => Ok(()),
                Some(run) => Err((ERROR_BAD_REQUEST, cli_failure(&run.stderr, &run.stdout))),
                None => Err((ERROR_BAD_REQUEST, format!("{cli} is not installed"))),
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        match closed {
            Ok(()) => self.reply(&st, cid, ok(&rid)),
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    /// ship1: tells the apps that show the confirm cards what thread [id] of
    /// [dir] shipped with no card: `opened` (the toast offers Close PR) or
    /// `merged` (a link), with each request's repo, URL and number.
    pub(super) fn tell_shipped(&self, dir: &str, id: &str, title: &str, kind: &str, requests: Vec<Value>) {
        if requests.is_empty() {
            return;
        }
        let notice = json!({"type": "threadShipped", "workspaceDir": dir, "threadId": id, "title": title, "kind": kind, "requests": requests});
        self.tell_shipped_apps(notice);
    }

    fn land_answer_of(land: &lands::Land) -> Answer {
        let status = match land.status {
            lands::Status::Failed => "failed",
            lands::Status::Declined => "refused",
            _ => "ok",
        };
        Answer::of(status, land.text(), land.view())
    }

    async fn land_plan(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let records: Vec<Value> = records.into_iter().cloned().collect();
        let lead = Self::land_lead(&records);
        // Sub-threads at rest whose work waited (the coordinator's checkout was busy) go into its branch first.
        if let Some(lead) = &lead {
            let resting: Vec<String> = records
                .iter()
                .filter(|r| r.get("parentId").and_then(Value::as_str) == Some(lead.as_str()))
                .map(|r| text(r, "id"))
                .filter(|id| !h.working.contains(id))
                .filter(|id| {
                    let said = records.iter().find(|r| text(r, "id") == *id).map(|r| text(r, "lastReport")).unwrap_or_default();
                    !said.trim().is_empty() && crate::coordinator_merge::verdict(&said) == "done"
                })
                .collect();
            if !resting.is_empty() {
                self.gather_into_coordinator(&h.dir, resting).await;
            }
        }
        let into = c.string("into");
        let release = c.flag("release");
        let (root, dir) = (PathBuf::from(&self.config.data_root), h.dir.clone());
        let given: Vec<String> = records.iter().map(|r| text(r, "id")).collect();
        let given_ids = given.clone();
        let lead_id = lead.clone();
        let planned = tokio::task::spawn_blocking(move || -> Result<(lands::Land, crate::overlap::Suggestion), String> {
            let refs: Vec<&Value> = records.iter().collect();
            let mut repos = lands::gather(&refs, into.as_deref())?;
            let workspace = threads::known_workspace(&root, &dir)?;
            for r in &mut repos {
                r.steps = crate::land::predict(&r.dir, &r.base, &r.sources)?;
                r.profile = crate::release::profile(&r.dir, &r.base, &r.repo, &workspace)?;
            }
            // Advisory: the order with the fewest predicted conflicts, never applied here.
            // The plan just predicted the given order, so its count is reused.
            let suggestion = {
                let known = repos.iter().flat_map(|r| &r.steps).filter(|s| matches!(s, crate::land::Step::Conflict { .. })).count();
                let groups: Vec<crate::overlap::Group> =
                    repos.iter().map(|r| crate::overlap::Group { dir: &r.dir, base: &r.base, sources: &r.sources }).collect();
                crate::overlap::suggest_order(&groups, &given_ids, Some(known), lead_id.as_deref())?
            };
            let land = lands::Land {
                id: "plan".into(),
                workspace,
                workspace_dir: dir,
                by: String::new(),
                operator: false,
                release,
                landed: false,
                request: None,
                status: lands::Status::Planned,
                repos,
                skipped: Vec::new(),
                unasked: None,
                message: "Predicted; nothing was merged. cs_land_start lands it.".into(),
                root: PathBuf::from(crate::worktrees::worktrees_root(&root)),
            };
            Ok((land, suggestion))
        })
        .await;
        match planned {
            Ok(Ok((land, suggestion))) => {
                let suggested = suggestion.to_json(&given);
                if let Some(lead) = lead {
                    self.note_land_check(&h.dir, &lead, predicted_conflicts(&land), suggested.clone()).await;
                }
                let mut answer = Self::land_answer_of(&land);
                answer.data.insert("suggestedOrder".into(), suggested);
                answer.text = format!("{}\n{}", answer.text, suggestion.text(&given));
                answer
            }
            Ok(Err(why)) => Answer::error("invalid", why),
            Err(_) => Answer::error("failed", "The plan stopped."),
        }
    }

    /// The coordinator a land plan of [records] is for: the one the others
    /// are sub-threads of, else one marked a coordinator.
    fn land_lead(records: &[Value]) -> Option<String> {
        let parent_of = |r: &Value| r.get("parentId").and_then(Value::as_str).map(str::to_string);
        records
            .iter()
            .map(|r| text(r, "id"))
            .find(|id| records.iter().any(|r| parent_of(r).as_deref() == Some(id.as_str())))
            .or_else(|| records.iter().find(|r| r.get(threads::COORDINATOR) == Some(&Value::Bool(true))).map(|r| text(r, "id")))
    }

    /// What the last land plan predicted for coordinator [id]'s group,
    /// kept on its record (`landCheck`) for its chat's sub-thread card.
    async fn note_land_check(self: &Arc<Self>, dir: &str, id: &str, conflicts: usize, suggested: Value) {
        let Ok(workspace) = threads::known_workspace(Path::new(&self.config.data_root), dir) else { return };
        let thread = id.to_string();
        let written = tokio::task::spawn_blocking(move || {
            threads::update_thread(&workspace, &thread, |r| {
                threads::edited(r, |m| {
                    m.insert("landCheck".into(), json!({"conflicts": conflicts, "checkedAt": threads::dart_utc_now(), "suggestedOrder": suggested}));
                })
            })
        })
        .await;
        if matches!(written, Ok(Ok(_))) {
            let st = self.state.locked();
            self.announce_thread(&st, dir, id);
        }
    }

    /// How the repos of a land's threads are released: each repo's profile,
    /// or what the repo shows and a release.toml to start from.
    async fn release_show(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let records: Vec<Value> = records.into_iter().cloned().collect();
        let into = c.string("into");
        let (root, dir) = (PathBuf::from(&self.config.data_root), h.dir.clone());
        let shown = tokio::task::spawn_blocking(move || -> Result<(String, Vec<Value>), String> {
            let refs: Vec<&Value> = records.iter().collect();
            let repos = lands::gather(&refs, into.as_deref())?;
            let workspace = threads::known_workspace(&root, &dir)?;
            let (mut text, mut rows) = (String::new(), Vec::new());
            for r in &repos {
                match crate::release::profile(&r.dir, &r.base, &r.repo, &workspace) {
                    Ok(Some(p)) => {
                        text.push_str(&format!(
                            "{} ({}): profile from {}\n  checks: {}\n  prepare: {}\n  tag: {}\n  publish: {}\n",
                            r.repo,
                            r.base,
                            p.source,
                            if p.checks.is_empty() { "none".into() } else { p.checks.join(" && ") },
                            if p.prepare.is_empty() { "none".into() } else { p.prepare.join(" && ") },
                            p.tag.clone().unwrap_or_else(|| "none".into()),
                            if p.publish.is_empty() { "none".into() } else { p.publish.join(" && ") },
                        ));
                        rows.push(json!({"repo": r.repo, "base": r.base, "profile": p.wire()}));
                    }
                    Ok(None) => {
                        let (signs, suggested) = crate::release::detect(Path::new(&r.dir));
                        text.push_str(&format!(
                            "{} ({}): no release defined. Seen: {}\n  A {} to start from (check it with the operator, then commit it on {}):\n{}\n",
                            r.repo,
                            r.base,
                            if signs.is_empty() { "nothing about releasing".into() } else { signs.join(" ") },
                            crate::release::FILE,
                            r.base,
                            suggested.lines().map(|l| format!("    {l}")).collect::<Vec<_>>().join("\n")
                        ));
                        rows.push(json!({"repo": r.repo, "base": r.base, "profile": null, "signs": signs, "suggested": suggested}));
                    }
                    Err(why) => {
                        text.push_str(&format!("{} ({}): its release profile is broken: {why}\n", r.repo, r.base));
                        rows.push(json!({"repo": r.repo, "base": r.base, "profile": null, "error": why}));
                    }
                }
            }
            Ok((text.trim_end().to_string(), rows))
        })
        .await;
        match shown {
            Ok(Ok((text, rows))) => Answer::ok(text, json!({"repos": rows})),
            Ok(Err(why)) => Answer::error("invalid", why),
            Err(_) => Answer::error("failed", "Reading the release profiles stopped."),
        }
    }

    async fn land_start(self: &Arc<Self>, hosts: &[Host], c: &Call, budget: i64) -> Answer {
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let refs: Vec<Value> = records.into_iter().cloned().collect();
        let into = c.string("into");
        let root = PathBuf::from(&self.config.data_root);
        let workspace = match threads::known_workspace(&root, &h.dir) {
            Ok(w) => w,
            Err(why) => return Answer::error("notFound", why),
        };
        let repos = {
            let refs: Vec<&Value> = refs.iter().collect();
            match lands::gather(&refs, into.as_deref()) {
                Ok(repos) => repos,
                Err(why) => return Answer::error("invalid", why),
            }
        };
        let land = lands::Land {
            id: crate::outside_agents::random_id(4),
            workspace,
            workspace_dir: h.dir.clone(),
            by: Self::land_by(hosts, c),
            operator: Self::land_by_operator(c),
            release: c.flag("release"),
            landed: false,
            request: None,
            status: lands::Status::Integrating,
            repos,
            skipped: Vec::new(),
            unasked: None,
            message: "Merging the branches in the integration worktrees.".into(),
            root: PathBuf::from(crate::worktrees::worktrees_root(&root)),
        };
        let id = land.id.clone();
        self.lands.locked().insert(id.clone(), land);
        self.run_land(&id);
        if c.args.get("wait") == Some(&Value::Bool(false)) {
            return self.land_now(&id);
        }
        self.land_wait(&id, budget).await
    }

    fn land_now(&self, id: &str) -> Answer {
        match self.lands.locked().get(id) {
            Some(land) => Self::land_answer_of(land),
            None => Answer::error("notFound", format!("No land {id} this session.")),
        }
    }

    async fn land_wait(&self, id: &str, budget: i64) -> Answer {
        let until = now_ms() + budget.max(0);
        loop {
            let busy = self.lands.locked().get(id).is_some_and(|l| l.status.busy());
            if !busy || now_ms() >= until {
                return self.land_now(id);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    }

    async fn land_show(self: &Arc<Self>, c: &Call, budget: i64) -> Answer {
        let Some(id) = c.string("landId").or_else(|| c.string("id")) else {
            return Answer::error("invalid", "Name the land by its landId.");
        };
        if c.flag("wait") {
            return self.land_wait(&id, budget).await;
        }
        self.land_now(&id)
    }

    /// Integrates land [id] in the background, then asks the operator (unless
    /// they typed it) and moves the bases on their yes; a release then tags
    /// and goes on to [Self::publish_land].
    fn run_land(self: &Arc<Self>, id: &str) {
        let (eng, id) = (self.clone(), id.to_string());
        tokio::spawn(async move {
            let Some(mut land) = eng.lands.locked().get(&id).cloned() else { return };
            land.status = lands::Status::Integrating;
            eng.lands.locked().insert(id.clone(), land.clone());
            let mut land = tokio::task::spawn_blocking(move || {
                land.integrate();
                land
            })
            .await
            .unwrap_or_else(|_| {
                let mut l = eng.lands.locked().get(&id).cloned().unwrap();
                l.status = lands::Status::Failed;
                l.message = "The land stopped.".into();
                l
            });
            eng.lands.locked().insert(id.clone(), land.clone());
            if land.status != lands::Status::Confirming {
                return;
            }
            if land.request.is_some() {
                eng.open_land_requests(&id, land).await;
                return;
            }
            let moves = land.moves();
            let tags: Vec<String> = land.repos.iter().filter_map(|r| r.tag.as_ref().map(|t| format!("{} {t}", r.repo))).collect();
            if (!moves.is_empty() || !tags.is_empty()) && !land.operator {
                let bases: Vec<String> = land.repos.iter().map(|r| r.base.clone()).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
                let threads: std::collections::BTreeSet<String> = land
                    .repos
                    .iter()
                    .flat_map(|r| r.sources.iter())
                    .filter(|s| !land.skipped.contains(&s.thread_id))
                    .map(|s| s.thread_id.clone())
                    .collect();
                let title = format!(
                    "Merge {} thread(s) into {} in {}{}?",
                    threads.len(),
                    bases.join(", "),
                    land.repos.iter().map(|r| r.repo.clone()).collect::<Vec<_>>().join(", "),
                    if tags.is_empty() { String::new() } else { format!(" and tag {}", tags.join(", ")) }
                );
                let mut detail: Vec<String> = land
                    .repos
                    .iter()
                    .map(|r| {
                        let branches: Vec<String> =
                            r.sources.iter().filter(|s| !land.skipped.contains(&s.thread_id)).map(|s| s.branch.clone()).collect();
                        let mut line = format!("{}: {} into {}", r.repo, branches.join(", "), r.base);
                        if let Some(p) = r.profile.as_ref().filter(|_| land.release) {
                            if !p.prepare.is_empty() {
                                line.push_str(&format!(", with the release commit from {}", p.prepare.join(" && ")));
                            }
                        }
                        if let Some(p) = r.profile.as_ref().filter(|p| !p.checks.is_empty()) {
                            line.push_str(&format!(" (checks passed: {})", p.checks.join(" && ")));
                        }
                        line
                    })
                    .collect();
                detail.push("Local only: nothing is pushed or published by this step.".into());
                if let Err(why) = eng.confirm_why("land", &land.by, &title, &detail).await {
                    land.discard();
                    land.status = lands::Status::Declined;
                    land.message = format!("{why} Nothing was merged.");
                    eng.lands.locked().insert(id.clone(), land);
                    return;
                }
            }
            let settled = tokio::task::spawn_blocking(move || {
                match crate::land::advance(&moves) {
                    Ok(()) => {
                        land.discard();
                        land.landed = true;
                        land.status = lands::Status::Landed;
                        land.message = if moves.is_empty() {
                            "Nothing to land: every base already had these branches.".into()
                        } else {
                            let at = threads::dart_utc_now();
                            let landed: Vec<String> = land.repos.iter().flat_map(|r| r.sources.iter()).filter(|s| !land.skipped.contains(&s.thread_id)).map(|s| s.thread_id.clone()).collect();
                            for t in landed.iter().collect::<std::collections::BTreeSet<_>>() {
                                let note = json!({"landId": land.id, "at": at, "into": land.repos.iter().map(|r| json!({"repo": r.repo, "base": r.base, "commit": r.to})).collect::<Vec<_>>()});
                                let _ = threads::update_thread(&land.workspace, t, |r| threads::edited(r, |m| {
                                    m.insert("landed".into(), note.clone());
                                }));
                            }
                            format!("Landed. {} moved; undo puts them back while nothing lands on top.", moves.iter().map(|m| format!("{} {}", m.repo, m.base)).collect::<Vec<_>>().join(", "))
                        };
                        if let Err(why) = land.tag_all() {
                            land.status = lands::Status::Failed;
                            land.message = format!("Landed, but {why}. Undo puts the bases back.");
                        } else if land.repos.iter().any(|r| r.tagged) {
                            land.message.push_str(&format!(
                                " Tagged {}, locally.",
                                land.repos.iter().filter(|r| r.tagged).filter_map(|r| r.tag.clone()).collect::<Vec<_>>().join(", ")
                            ));
                        }
                    }
                    Err(why) => {
                        land.status = lands::Status::Failed;
                        land.message = why;
                    }
                }
                land
            })
            .await;
            let Ok(land) = settled else { return };
            // A merged thread's runs end with it (runlife1), once the land
            // is recorded, so nothing reading it waits on the kills.
            let mut merged: Vec<String> = if land.landed {
                land.repos
                    .iter()
                    .flat_map(|r| r.sources.iter())
                    .filter(|s| !land.skipped.contains(&s.thread_id))
                    .map(|s| s.thread_id.clone())
                    .collect()
            } else {
                Vec::new()
            };
            merged.sort();
            merged.dedup();
            let workspace = land.workspace.clone();
            let publish = land.status == lands::Status::Landed && !land.publish_steps().is_empty();
            eng.lands.locked().insert(id.clone(), land);
            if !merged.is_empty() {
                let ending = eng.clone();
                tokio::spawn(async move { ending.end_thread_runs(&workspace, &merged).await });
            }
            if publish {
                eng.publish_land(&id).await;
            }
        });
    }

    /// A request land: the operator's yes in the app, every time, whoever
    /// asked; then each repo's head pushed and its request opened.
    async fn open_land_requests(self: &Arc<Self>, id: &str, mut land: lands::Land) {
        let repos = land.request_repos();
        if repos.is_empty() {
            land.discard();
            land.status = lands::Status::Requested;
            land.message = "Nothing to open: every base already has these branches.".into();
            self.lands.locked().insert(id.to_string(), land);
            return;
        }
        let ask = land.request.clone().unwrap_or_default();
        let title = format!("Open {} {}request(s): \"{}\"?", repos.len(), if ask.draft { "draft " } else { "" }, ask.title);
        let mut detail: Vec<String> = repos
            .iter()
            .map(|(i, head, base)| {
                let r = &land.repos[*i];
                let host = crate::worktrees::git(&r.dir, &["remote", "get-url", "origin"], None);
                let on = if host.ok { host.out().to_string() } else { "no origin".into() };
                format!("{}: pushes {head}, opens it into {base} ({on})", r.repo)
            })
            .collect();
        detail.push(format!(
            "{} is not pushed.",
            repos.iter().map(|(_, _, b)| b.clone()).collect::<std::collections::BTreeSet<_>>().into_iter().collect::<Vec<_>>().join(", ")
        ));
        let by = if land.operator { "You (slatectl)".to_string() } else { land.by.clone() };
        // ship1: on Full access the operator's own ask in the thread is the yes.
        let asked = if land.unasked.is_some() { Ok(()) } else { self.confirm_why("request", &by, &title, &detail).await };
        if let Err(why) = asked {
            land.discard();
            land.status = lands::Status::Declined;
            land.message = format!("{why} Nothing was pushed or opened.");
            self.lands.locked().insert(id.to_string(), land);
            return;
        }
        land.message = "Pushing and opening.".into();
        self.lands.locked().insert(id.to_string(), land.clone());
        let done = tokio::task::spawn_blocking(move || {
            let opened = land.open_requests();
            let urls: Vec<String> = land.repos.iter().filter_map(|r| r.url.clone().filter(|u| !u.is_empty())).collect();
            match opened {
                Ok(()) => {
                    land.status = lands::Status::Requested;
                    land.message = format!("Opened {}.", if urls.is_empty() { "the request(s)".to_string() } else { urls.join(", ") });
                }
                Err(why) => {
                    land.status = lands::Status::Failed;
                    land.message = format!("{why}{}", if urls.is_empty() { String::new() } else { format!(" (opened: {})", urls.join(", ")) });
                }
            }
            let at = threads::dart_utc_now();
            let opened: Vec<Value> = land
                .repos
                .iter()
                .filter(|r| r.url.is_some())
                .map(|r| json!({"repo": r.repo, "dir": r.dir, "branch": r.head, "base": r.base, "url": r.url}))
                .collect();
            if !opened.is_empty() {
                let ids: std::collections::BTreeSet<String> = land
                    .repos
                    .iter()
                    .flat_map(|r| r.sources.iter())
                    .filter(|s| !land.skipped.contains(&s.thread_id))
                    .map(|s| s.thread_id.clone())
                    .collect();
                for t in ids {
                    let note = json!({"landId": land.id, "at": at, "requests": opened});
                    let _ = threads::update_thread(&land.workspace, &t, |r| {
                        threads::edited(r, |m| {
                            m.insert("requested".into(), note.clone());
                        })
                    });
                }
            }
            land
        })
        .await;
        if let Ok(land) = done {
            if let Some(thread) = &land.unasked {
                let title = land.repos.iter().flat_map(|r| r.sources.iter()).map(|s| s.title.clone()).next().unwrap_or_default();
                let opened: Vec<Value> =
                    land.repos.iter().filter_map(|r| r.url.as_ref().filter(|u| !u.is_empty()).map(|u| shipped_request(&r.repo, u))).collect();
                self.tell_shipped(&land.workspace_dir, thread, &title, "opened", opened);
            }
            self.lands.locked().insert(id.to_string(), land);
        }
    }

    /// cs_request_open: a pull or merge request per repo from one thread's
    /// own worktree branch: the thread's, or a coordinator's once its
    /// sub-threads are merged into it. Never a branch made for the request,
    /// so the head is the name the deck tracks. Runs as a land that opens
    /// instead of moving.
    async fn request_open(self: &Arc<Self>, hosts: &[Host], c: &Call, budget: i64) -> Answer {
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let refs: Vec<Value> = records.into_iter().cloned().collect();
        let root = PathBuf::from(&self.config.data_root);
        let workspace = match threads::known_workspace(&root, &h.dir) {
            Ok(w) => w,
            Err(why) => return Answer::error("notFound", why),
        };
        let mut repos = {
            let refs: Vec<&Value> = refs.iter().collect();
            match lands::gather(&refs, c.string("into").as_deref()) {
                Ok(repos) => repos,
                Err(why) => return Answer::error("invalid", why),
            }
        };
        if let Some(only) = c.string("repo") {
            repos.retain(|r| r.repo == only);
            if repos.is_empty() {
                return Answer::error("invalid", format!("Those threads have no branch in a repo named {only}."));
            }
        }
        let lead = &refs[0];
        // A request's head is always a thread's own worktree branch: a coordinator's, holding its sub-threads' work.
        if refs.len() > 1 {
            let lead_id = text(lead, "id");
            let group = refs[1..].iter().all(|r| r.get("parentId").and_then(Value::as_str) == Some(lead_id.as_str()));
            if !group {
                return Answer::error(
                    "invalid",
                    "A request opens from one thread's own branch, so it carries that branch's name. Open one request per thread, or merge these threads' work into one thread's branch and open it from there.",
                );
            }
            if let Err(why) = lands::keep_lead_branch(&mut repos, &lead_id) {
                return Answer::error("invalid", why);
            }
        }
        let title = c.string("title").filter(|t| !t.trim().is_empty()).unwrap_or_else(|| {
            if refs.len() == 1 || lead.get(threads::COORDINATOR) == Some(&Value::Bool(true)) {
                text(lead, "title")
            } else {
                refs.iter().map(|r| text(r, "title")).collect::<Vec<_>>().join("; ")
            }
        });
        let body = c.string("body").unwrap_or_else(|| {
            refs.iter()
                .filter_map(|r| {
                    let report = text(r, "report");
                    (!report.trim().is_empty()).then(|| format!("**{}**\n\n{}", text(r, "title"), report.trim()))
                })
                .collect::<Vec<_>>()
                .join("\n\n")
        });
        let own: Vec<String> = refs.iter().map(|r| text(r, "id")).collect();
        let unasked = self.ships_unasked(hosts, c, &own).then(|| own[0].clone());
        let land = lands::Land {
            id: crate::outside_agents::random_id(4),
            workspace,
            workspace_dir: h.dir.clone(),
            by: Self::land_by(hosts, c),
            operator: Self::land_by_operator(c),
            release: false,
            landed: false,
            request: Some(lands::RequestAsk { title, body, draft: c.flag("draft"), direct: true }),
            status: lands::Status::Integrating,
            repos,
            skipped: Vec::new(),
            unasked,
            message: "Preparing the request(s).".into(),
            root: PathBuf::from(crate::worktrees::worktrees_root(&root)),
        };
        let id = land.id.clone();
        self.lands.locked().insert(id.clone(), land);
        self.run_land(&id);
        if c.args.get("wait") == Some(&Value::Bool(false)) {
            return self.land_now(&id);
        }
        self.land_wait(&id, budget).await
    }

    /// cs_request_read: each repo's request and CI checks, for the threads'
    /// own branches and any request branch opened for them, read from the host now.
    async fn request_show(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let mut targets: Vec<crate::ci::Target> = records.iter().flat_map(|r| crate::team_automations::thread_ci_targets(r)).collect();
        let mut seen = std::collections::HashSet::new();
        targets.retain(|t| seen.insert((t.dir.clone(), t.branch.clone())));
        let configured = threads::known_workspace(&PathBuf::from(&self.config.data_root), &h.dir).ok().and_then(|w| crate::ci::configured_host(&w));
        let read = tokio::task::spawn_blocking(move || {
            targets.iter().map(|t| (t.clone(), crate::ci::read(t, configured, crate::ci::kept(t).as_ref(), now_ms()))).collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        let mut lines = Vec::new();
        let rows: Vec<Value> = read
            .iter()
            .map(|(t, reading)| {
                let state = crate::ci::roll_up(&reading.checks).map(|s| s.wire());
                let mr = reading.merge_request.as_ref().map(|m| m.to_json(&t.repo));
                let said = match (&reading.merge_request, reading.pushed) {
                    (Some(m), _) => format!(
                        "{} {}{}",
                        if m.merged { "merged" } else { "open" },
                        m.number.map_or(String::new(), |n| format!("#{n} ")),
                        m.url.clone().unwrap_or_default()
                    ),
                    (None, true) => "pushed, no request".into(),
                    (None, false) => "not pushed".into(),
                };
                let checks: Vec<String> =
                    reading.checks.iter().map(|c| c.to_json()).map(|c| format!("{} {}", text(&c, "name"), text(&c, "state"))).collect();
                lines.push(format!(
                    "{} {}: {said}; checks {}",
                    t.repo,
                    t.branch,
                    if checks.is_empty() { "none".into() } else { format!("{} ({})", state.unwrap_or("?"), checks.join(", ")) }
                ));
                json!({"repo": t.repo, "branch": t.branch, "pushed": reading.pushed, "mergeRequest": mr,
                    "state": state, "checks": reading.checks.iter().map(|c| c.to_json()).collect::<Vec<_>>()})
            })
            .collect();
        if rows.is_empty() {
            return Answer::ok("Those threads have no branches.", json!({"branches": []}));
        }
        Answer::ok(lines.join("\n"), json!({"branches": rows}))
    }

    /// Threads' open requests merged on the host in the order given: every
    /// one read first (open, checks green), the whole plan shown on one card,
    /// and nothing merged without the operator's yes, whoever asked. On yes
    /// each is merged in turn; the first that fails stops the rest. Branches
    /// are kept.
    async fn request_merge(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let order: Vec<String> = c.strings("repo").into_iter().map(|r| r.trim().to_string()).filter(|r| !r.is_empty()).collect();
        if order.is_empty() {
            return Answer::error("invalid", "Name the repos to merge, in order: --repo infra --repo billing-api …");
        }
        let method = c.string("method").unwrap_or_else(|| "squash".into());
        if !matches!(method.as_str(), "squash" | "merge" | "rebase") {
            return Answer::error("invalid", "The method is squash, merge or rebase.");
        }
        let (h, records) = match Self::land_records(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let all: Vec<crate::ci::Target> = records.iter().flat_map(|r| crate::team_automations::thread_ci_targets(r)).collect();
        let mut targets = Vec::new();
        for repo in &order {
            if targets.iter().any(|t: &crate::ci::Target| &t.repo == repo) {
                return Answer::error("invalid", format!("{repo} is named twice."));
            }
            match all.iter().find(|t| &t.repo == repo) {
                Some(t) => targets.push(t.clone()),
                None => return Answer::error("invalid", format!("Those threads have no branch in a repo named {repo}.")),
            }
        }
        let configured = threads::known_workspace(&PathBuf::from(&self.config.data_root), &h.dir).ok().and_then(|w| crate::ci::configured_host(&w));
        let read = tokio::task::spawn_blocking(move || {
            targets
                .into_iter()
                .map(|t| {
                    let reading = crate::ci::read(&t, configured, crate::ci::kept(&t).as_ref(), now_ms());
                    (t, reading)
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        // Every request checked before the card: a plan the operator approves runs as shown.
        let mut steps: Vec<MergeStep> = Vec::new();
        let mut merged_already = Vec::new();
        let mut blocked = Vec::new();
        let mut links: Vec<Value> = Vec::new();
        for (t, reading) in &read {
            let Some(mr) = &reading.merge_request else {
                blocked.push(format!("{}: {} has no request; open one first.", t.repo, t.branch));
                continue;
            };
            let mark = if mr.says_merge_request { "!" } else { "#" };
            let Some(number) = mr.number else {
                blocked.push(format!("{}: the request has no number on the host.", t.repo));
                continue;
            };
            let name = format!("{} {mark}{number}", t.repo);
            if mr.merged {
                merged_already.push(name);
                continue;
            }
            let Some(host) = reading.host else {
                blocked.push(format!("{name}: no GitHub or GitLab host for it."));
                continue;
            };
            match crate::ci::roll_up(&reading.checks) {
                Some(crate::ci::State::Failed) => blocked.push(format!("{name}: its checks failed.")),
                Some(crate::ci::State::Running | crate::ci::State::Pending) => blocked.push(format!("{name}: its checks are still running.")),
                _ => {
                    let into = mr.into.clone().unwrap_or_else(|| "its base".into());
                    steps.push((t.clone(), host, number, format!("{name} into {into}"), mr.head.clone()));
                    links.push(json!({"repo": t.repo, "url": mr.url.clone().unwrap_or_default(), "number": number}));
                }
            }
        }
        let already = if merged_already.is_empty() { String::new() } else { format!(" Already merged: {}.", merged_already.join(", ")) };
        if !blocked.is_empty() {
            return Answer::error("invalid", format!("Not merging anything yet:\n{}{already}", blocked.join("\n")));
        }
        if steps.is_empty() {
            return Answer::ok(format!("Nothing to merge.{already}"), json!({"merged": [], "already": merged_already}));
        }
        let title = format!("Merge {} request(s) in this order?", steps.len());
        let mut detail: Vec<String> = steps.iter().enumerate().map(|(i, (_, _, _, said, _))| format!("{}. {said}", i + 1)).collect();
        detail.push(format!(
            "Each is {method}-merged on the host once the one before it merged; the first that fails stops the rest. Branches are kept."
        ));
        // Each thread in the plan is put to the mods' gate with its own requests.
        for record in &records {
            let id = text(record, "id");
            let mine: Vec<Value> = steps
                .iter()
                .zip(&links)
                .filter(|((t, ..), _)| crate::team_automations::thread_ci_targets(record).iter().any(|x| x.repo == t.repo && x.branch == t.branch))
                .map(|(_, link)| link.clone())
                .collect();
            if mine.is_empty() {
                continue;
            }
            let said = json!({"method": method, "requests": mine});
            if let Some(why) = self.mods_gate(&h.dir, record, crate::plugin_hooks::MERGE_BEFORE, said).await {
                let why = if records.len() > 1 { format!("{}: {why}", text(record, "title")) } else { why };
                log(format!("merge plan for {id} stopped by a mod"));
                return Answer::of("blocked", format!("{why} Nothing was merged."), json!({"merged": [], "why": why}));
            }
        }
        let by = if Self::land_by_operator(c) { "You (slatectl)".to_string() } else { Self::land_by(hosts, c) };
        // ship1: Full access, on the operator's own ask in the thread: the
        // checks were read green above, and no card.
        let own: Vec<String> = records.iter().map(|r| text(r, "id")).collect();
        let unasked = self.ships_unasked(hosts, c, &own);
        if !unasked {
            if let Some(record) = records.first() {
                self.card_needs_you(&h.dir, record, &title);
            }
            if let Err(why) = self.confirm_why("merge", &by, &title, &detail).await {
                return Answer::of("declined", format!("{why} Nothing was merged."), json!({"merged": [], "why": why}));
            }
        }
        let plan: Vec<String> = steps.iter().map(|s| s.3.clone()).collect();
        let repos: Vec<(String, crate::ci::Target)> = steps.iter().map(|s| (s.3.clone(), s.0.clone())).collect();
        // A thread's agent is not kept waiting past its harness's tool limit:
        // it hears the plan started now, and the outcome as its next turn.
        if let Some(thread) = c.from_thread.clone() {
            let (eng, dir) = (self.clone(), h.dir.clone());
            let title = records.first().map(|r| text(r, "title")).unwrap_or_default();
            tokio::spawn(async move {
                let (status, text, data) = merge_in_order(steps, method, merged_already).await;
                eng.sync_after_merge(&dir, &repos, &data).await;
                if unasked && status == "ok" {
                    eng.tell_shipped(&dir, &thread, &title, "merged", links);
                }
                let note = format!("[Merge plan {status}] {text}");
                if let Err(why) = eng.deliver_line(&dir, &thread, &note, false, false).await {
                    eprintln!("merge plan: could not tell thread {thread}: {why}");
                }
            });
            let lead = if unasked { "Full access is on, so no card" } else { "Approved" };
            return Answer::ok(
                format!(
                    "{lead}. Merging in order in the background: {}. The outcome comes to this chat as a message when it finishes; pull_requests shows progress meanwhile.",
                    plan.join(" → ")
                ),
                json!({"merging": plan, "unasked": unasked}),
            );
        }
        let (status, text, data) = merge_in_order(steps, method, merged_already).await;
        self.sync_after_merge(&h.dir, &repos, &data).await;
        Answer::of(status, text, data)
    }

    /// After a merge plan merged anything: every repo of [dir]'s workspace
    /// fetched and its trunk fast-forwarded where that is safe
    /// (`remote_sync`), a diverged one moved to its upstream where nothing
    /// is lost (`remote_sync::settle`), so a squash-merged thread reads as landed at once,
    /// not at the next sweep. Then the apps showing confirm cards hear
    /// `requestsMerged` and have every other computer they reach do the
    /// same. [repos] pairs each step's words with its repo.
    async fn sync_after_merge(&self, dir: &str, repos: &[(String, crate::ci::Target)], data: &Value) {
        let merged: Vec<&crate::ci::Target> = data
            .get("merged")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter_map(|said| repos.iter().find(|(s, _)| s == said).map(|(_, target)| target))
            .collect();
        if merged.is_empty() {
            return;
        }
        // Told here, so the next CI read of these requests is no news.
        for target in &merged {
            crate::ci::mark_merged(target);
        }
        let root = Path::new(&self.config.data_root);
        let folders = threads::known_workspace(root, dir).map(|w| crate::workspaces::folders(root, &w)).unwrap_or_default();
        let synced = tokio::task::spawn_blocking(move || {
            for folder in folders {
                let report = crate::remote_sync::sync(Path::new(&folder));
                // A checked-out trunk left diverged by the merge (its own commits squashed upstream) moves to origin's when nothing is lost.
                let diverged = report.get("problems").and_then(Value::as_array).is_some_and(|p| p.iter().any(|x| x == "diverged"));
                if diverged {
                    crate::remote_sync::settle(Path::new(&folder));
                }
            }
        })
        .await;
        if let Err(why) = synced {
            eprintln!("merge plan: could not fetch the workspace's repos: {why}");
        }
        let mut names: Vec<String> = merged.iter().map(|t| t.repo.clone()).collect();
        names.sort();
        names.dedup();
        self.tell_shipped_apps(json!({"type": crate::wire::reply::REQUESTS_MERGED, "workspaceDir": dir, "repos": names}));
    }

    /// Puts [record]'s push or merge to the mods' gate [hook] with [said]
    /// beside the thread: the stop, in words, when one blocks it. A mod only
    /// adds a stop; its silence, lateness or error lets the ship go on to its
    /// card or Auto-push as before.
    async fn mods_gate(&self, dir: &str, record: &Value, hook: &'static str, said: Value) -> Option<String> {
        let root = PathBuf::from(&self.config.data_root);
        let mut payload = crate::mod_events::base(record);
        if let Value::Object(said) = said {
            payload.extend(said);
        }
        let dir = dir.to_string();
        let why = tokio::task::spawn_blocking(move || crate::plugin_hooks::gate(&root, hook, &Value::Object(payload), &dir)).await.ok().flatten();
        if let Some(why) = &why {
            log(format!("{hook} for {} stopped: {why}", text(record, "id")));
        }
        why
    }

    /// `thread.needsYou` for the confirm card [title] about to wait on the operator.
    fn card_needs_you(&self, dir: &str, record: &Value, title: &str) {
        if let Ok(ws) = threads::known_workspace(Path::new(&self.config.data_root), dir) {
            let said = json!({"kind": "confirm", "text": title});
            crate::mod_events::tell_now(&ws, &text(record, "id"), crate::mod_events::THREAD_NEEDS_YOU, said);
        }
    }

    /// A thread's own branches pushed to origin: each repo's checked first
    /// (on its branch, not a base, commits to send), the list shown on a
    /// card, and nothing pushed without the operator's yes, whoever asked.
    /// Never forced: a branch the remote moved on is reported, not
    /// overwritten.
    async fn thread_push(self: &Arc<Self>, hosts: &[Host], c: &Call) -> Answer {
        let (h, record) = match Verbs::find_thread(hosts, c) {
            Ok(found) => found,
            Err(refusal) => return refusal,
        };
        let only = c.string("repo").filter(|r| !r.trim().is_empty());
        let mut worktrees = crate::link_thread_work::worktrees_of(record);
        let named = |w: &crate::link_thread_work::Worktree| {
            Path::new(&crate::worktrees::spelt_on_disk(&w.dir)).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        };
        if let Some(only) = &only {
            worktrees.retain(|w| &named(w) == only);
            if worktrees.is_empty() {
                return Answer::error("invalid", format!("This thread has no branch in a repo named {only}."));
            }
        }
        let read = tokio::task::spawn_blocking(move || {
            worktrees
                .into_iter()
                .map(|w| {
                    // The thread's own checkout (its worktree), not the project's, which sits on the base.
                    let dir = w.path.clone();
                    let repo = named(&w);
                    (repo, dir.clone(), w.branch.clone(), push_check(&dir, &w.branch, w.base_branch.as_deref()))
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        let mut steps = Vec::new();
        let mut blocked = Vec::new();
        let mut current = Vec::new();
        for (repo, dir, branch, check) in read {
            match check {
                Err(why) => blocked.push(format!("{repo}: {why}")),
                Ok(0) => current.push(repo),
                Ok(ahead) => steps.push((repo, dir, branch, ahead)),
            }
        }
        if !blocked.is_empty() {
            return Answer::error("invalid", format!("Not pushing anything:\n{}", blocked.join("\n")));
        }
        let up_to_date = if current.is_empty() { String::new() } else { format!(" Already on origin: {}.", current.join(", ")) };
        if steps.is_empty() {
            return Answer::ok(format!("Nothing to push.{up_to_date}"), json!({"pushed": [], "current": current}));
        }
        let title = format!("Push {} branch(es) to origin?", steps.len());
        let mut detail: Vec<String> = steps
            .iter()
            .map(|(repo, _, branch, ahead)| format!("{repo}: pushes {branch} ({ahead} new commit{})", if *ahead == 1 { "" } else { "s" }))
            .collect();
        detail.push("Only this thread's branches; never a base, never forced.".into());
        let branches: Vec<Value> = steps.iter().map(|(repo, _, branch, ahead)| json!({"repo": repo, "branch": branch, "commits": ahead})).collect();
        if let Some(why) = self.mods_gate(&h.dir, record, crate::plugin_hooks::PUSH_BEFORE, json!({"branches": branches})).await {
            return Answer::of("blocked", format!("{why} Nothing was pushed."), json!({"pushed": [], "why": why}));
        }
        let by = if Self::land_by_operator(c) { "You (slatectl)".to_string() } else { Self::land_by(hosts, c) };
        // ship1: on Full access the operator's own ask in the thread is the yes; every check above still ran.
        if !self.ships_unasked(hosts, c, &[text(record, "id")]) {
            self.card_needs_you(&h.dir, record, &title);
            if let Err(why) = self.confirm_why("push", &by, &title, &detail).await {
                return Answer::of("declined", format!("{why} Nothing was pushed."), json!({"pushed": [], "why": why}));
            }
        }
        let mut pushed: Vec<String> = Vec::new();
        for (repo, dir, branch, _) in &steps {
            let (d, b) = (dir.clone(), branch.clone());
            let refspec = format!("refs/heads/{b}:refs/heads/{b}");
            let run = tokio::task::spawn_blocking(move || {
                crate::worktrees::git(&d, &["push", "--set-upstream", "origin", &refspec], Some(Duration::from_secs(120)))
            })
            .await;
            match run {
                Ok(run) if run.ok => pushed.push(format!("{repo} {branch}")),
                other => {
                    let why = match other {
                        Ok(run) => crate::worktrees::first_line(&run.stderr),
                        Err(_) => "git push did not finish".into(),
                    };
                    let text = format!("Pushed {}. {repo} {branch} failed: {why}", if pushed.is_empty() { "none".into() } else { pushed.join(", ") });
                    return Answer::of("failed", text, json!({"pushed": pushed, "failed": repo, "reason": why}));
                }
            }
        }
        Answer::ok(format!("Pushed {}.{up_to_date}", pushed.join(", ")), json!({"pushed": pushed, "current": current}))
    }
}

/// Whether [branch] in [dir] may be pushed, and how many commits it would
/// send: the checkout must be on it, and it must not be a base.
fn push_check(dir: &str, branch: &str, base: Option<&str>) -> Result<usize, String> {
    let git = |args: &[&str]| crate::worktrees::git(dir, args, Some(Duration::from_secs(20)));
    let on = git(&["rev-parse", "--abbrev-ref", "HEAD"]);
    if !on.ok || on.out() != branch {
        return Err(format!("the checkout is on {}, not {branch}", if on.ok { on.out() } else { "nothing" }));
    }
    let remote_head = git(&["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    let default = remote_head.ok.then(|| remote_head.out().trim_start_matches("origin/").to_string());
    if base == Some(branch) || default.as_deref() == Some(branch) || matches!(branch, "main" | "master") {
        return Err(format!("{branch} is a base branch; a thread pushes only its own"));
    }
    if !git(&["remote", "get-url", "origin"]).ok {
        return Err("it has no origin remote".into());
    }
    let tracked = format!("refs/remotes/origin/{branch}");
    let from = if git(&["rev-parse", "--verify", "--quiet", &tracked]).ok {
        tracked
    } else {
        match (base, &default) {
            (Some(b), _) => format!("refs/remotes/origin/{b}"),
            (None, Some(d)) => format!("refs/remotes/origin/{d}"),
            (None, None) => return Err("no base to count new commits from".into()),
        }
    };
    let count = git(&["rev-list", "--count", &format!("{from}..HEAD")]);
    if !count.ok {
        return Err(format!("could not compare with {from}"));
    }
    Ok(count.out().parse().unwrap_or(0))
}

/// Why a host CLI failed, in its own words: every line that says something,
/// joined, past a bare banner such as glab's "ERROR" (its reason comes
/// lines below it). Capped, since a CLI can print a whole page.
fn cli_failure(stderr: &str, stdout: &str) -> String {
    let said: Vec<&str> = stderr
        .lines()
        .chain(stdout.lines())
        .map(|l| l.trim().trim_end_matches('.'))
        .filter(|l| !l.is_empty() && !matches!(l.to_ascii_lowercase().as_str(), "error" | "error:" | "failed" | "x"))
        .collect();
    let joined = said.join(" ");
    match joined.char_indices().nth(400) {
        _ if joined.is_empty() => "it failed with no message".into(),
        Some((cut, _)) => format!("{}…", &joined[..cut]),
        None => joined,
    }
}

#[cfg(test)]
mod cli_failure_tests {
    #[test]
    fn a_banner_line_gives_way_to_the_reason_under_it() {
        let glab = "          \n   ERROR  \n          \n  failed to get merge request 999999: 404 Not Found.   \n\n";
        assert_eq!(super::cli_failure(glab, ""), "failed to get merge request 999999: 404 Not Found");
        assert_eq!(super::cli_failure("", ""), "it failed with no message");
        assert_eq!(super::cli_failure("GraphQL: Pull request is not mergeable", ""), "GraphQL: Pull request is not mergeable");
    }
}

#[cfg(test)]
mod merge_args_tests {
    use super::merge_args;
    use crate::ship::Host;

    #[test]
    fn a_merge_is_pinned_to_the_head_its_checks_ran_on() {
        assert_eq!(
            merge_args(Host::GitLab, 37, "squash", Some("d485cde")),
            ["mr", "merge", "37", "--squash", "--sha", "d485cde", "--auto-merge=false", "--yes"]
        );
        assert_eq!(merge_args(Host::GitHub, 5, "merge", Some("abc1234")), ["pr", "merge", "5", "--merge", "--match-head-commit", "abc1234"]);
        assert_eq!(merge_args(Host::GitLab, 2, "merge", None), ["mr", "merge", "2", "--auto-merge=false", "--yes"]);
    }

    #[test]
    fn a_gitlab_rebase_merge_is_not_pinned_since_glab_refuses_sha_beside_rebase() {
        assert_eq!(merge_args(Host::GitLab, 38, "rebase", Some("13ff3d4")), ["mr", "merge", "38", "--rebase", "--auto-merge=false", "--yes"]);
        assert_eq!(merge_args(Host::GitHub, 5, "rebase", Some("abc1234")), ["pr", "merge", "5", "--rebase", "--match-head-commit", "abc1234"]);
    }
}

#[cfg(test)]
#[path = "ship_mode_tests.rs"]
mod ship_mode_tests;

#[cfg(test)]
mod push_check_tests {
    use super::push_check;

    fn git(dir: &std::path::Path, args: &[&str]) {
        let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn a_thread_branch_counts_its_new_commits_and_a_base_or_other_checkout_is_refused() {
        let root = std::env::temp_dir().join(format!("cs-push-check-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (origin, work) = (root.join("origin.git"), root.join("work"));
        std::fs::create_dir_all(&work).unwrap();
        git(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
        git(&work, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")] {
            git(&work, &["config", k, v]);
        }
        git(&work, &["remote", "add", "origin", origin.to_str().unwrap()]);
        git(&work, &["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&work, &["push", "-q", "origin", "main"]);
        git(&work, &["fetch", "-q", "origin"]);
        let dir = work.to_str().unwrap();

        assert!(push_check(dir, "main", Some("main")).unwrap_err().contains("base branch"));
        assert!(push_check(dir, "feature/x", Some("main")).unwrap_err().contains("is on main"));

        git(&work, &["checkout", "-q", "-b", "feature/x"]);
        git(&work, &["commit", "-q", "--allow-empty", "-m", "one"]);
        git(&work, &["commit", "-q", "--allow-empty", "-m", "two"]);
        assert_eq!(push_check(dir, "feature/x", Some("main")), Ok(2));

        git(&work, &["push", "-q", "origin", "feature/x"]);
        git(&work, &["fetch", "-q", "origin"]);
        assert_eq!(push_check(dir, "feature/x", Some("main")), Ok(0));
        let _ = std::fs::remove_dir_all(&root);
    }
}

/// ship1: one request a threadShipped notice names: its repo, URL and number
/// (the URL's last part, for GitHub's `/pull/12` and GitLab's `/merge_requests/12`).
fn shipped_request(repo: &str, url: &str) -> Value {
    json!({"repo": repo, "url": url, "number": request_number(url)})
}

/// The request number at the end of a pull or merge request [url].
fn request_number(url: &str) -> Option<i64> {
    url.trim_end_matches('/').rsplit('/').next().and_then(|n| n.parse().ok())
}

/// One request to merge: its checkout, host, number, how the card names it,
/// and the head commit its checks were read on.
type MergeStep = (crate::ci::Target, crate::ship::Host, i64, String, Option<String>);

/// The host CLI's `merge` arguments for request [number] by [method]. With
/// [head], the host merges only while the request is still at that commit,
/// so nothing pushed after the green checks lands unchecked; GitLab also
/// refuses a merge without it on some projects ("SHA must be provided").
fn merge_args(host: crate::ship::Host, number: i64, method: &str, head: Option<&str>) -> Vec<String> {
    use crate::ship::Host;
    let mut args = vec![if host == Host::GitHub { "pr" } else { "mr" }.to_string(), "merge".into(), number.to_string()];
    match (host, method) {
        (Host::GitHub, m) => args.push(format!("--{m}")),
        (Host::GitLab, "squash") => args.push("--squash".into()),
        (Host::GitLab, "rebase") => args.push("--rebase".into()),
        (Host::GitLab, _) => {}
    }
    // glab's --rebase rebases the request onto its target before merging, which
    // gives it a new head, so glab refuses a --sha pin beside it.
    if let Some(sha) = head.filter(|_| !(host == Host::GitLab && method == "rebase")) {
        args.extend([if host == Host::GitHub { "--match-head-commit" } else { "--sha" }.into(), sha.to_string()]);
    }
    if host == Host::GitLab {
        // Merged now, as the card said: the checks were read green before it, so never queued as auto-merge.
        args.extend(["--auto-merge=false".into(), "--yes".into()]);
    }
    args
}

/// [steps] merged on their hosts one after another; the first failure stops
/// the rest. The status (`ok` or `failed`), a summary and its data.
async fn merge_in_order(steps: Vec<MergeStep>, method: String, merged_already: Vec<String>) -> (&'static str, String, Value) {
    let already = if merged_already.is_empty() { String::new() } else { format!(" Already merged: {}.", merged_already.join(", ")) };
    {
        let mut merged: Vec<String> = Vec::new();
        for (t, host, number, said, head) in steps.iter() {
            let args = merge_args(*host, *number, &method, head.as_deref());
            let (dir, cli) = (t.dir.clone(), host.cli());
            let ran = tokio::task::spawn_blocking(move || crate::ship::cli_run(&dir, cli, &args, Duration::from_secs(180))).await.ok().flatten();
            match ran {
                Some(run) if run.code == 0 => merged.push(said.clone()),
                other => {
                    let why = match other {
                        None => format!("{cli} is not installed"),
                        Some(run) => cli_failure(&run.stderr, &run.stdout),
                    };
                    let left: Vec<String> = steps.iter().skip(merged.len() + 1).map(|s| s.3.clone()).collect();
                    let text = format!(
                        "Merged {}. {said} failed: {why}.{}",
                        if merged.is_empty() { "none".into() } else { merged.join(", ") },
                        if left.is_empty() { String::new() } else { format!(" Not merged: {}.", left.join(", ")) }
                    );
                    return ("failed", text, json!({"merged": merged, "failed": said, "reason": why, "left": left}));
                }
            }
        }
        ("ok", format!("Merged in order: {}.{already}", merged.join(", ")), json!({"merged": merged, "already": merged_already}))
    }
}

impl Engine {
    /// A landed release's outward step: always the operator's yes in the
    /// app, whoever asked; then each repo's publish commands.
    async fn publish_land(self: &Arc<Self>, id: &str) {
        let Some(mut land) = self.lands.locked().get(id).cloned() else { return };
        let steps = land.publish_steps();
        if steps.is_empty() {
            return;
        }
        land.status = lands::Status::Publishing;
        land.message = "Waiting on the operator to confirm the release's outward step.".into();
        self.lands.locked().insert(id.to_string(), land.clone());
        let named: Vec<String> = steps
            .iter()
            .map(|(i, _)| {
                let r = &land.repos[*i];
                r.tag.as_ref().map_or_else(|| r.repo.clone(), |t| format!("{} {t}", r.repo))
            })
            .collect();
        let title = format!("Release {}: run the publish steps?", named.join(", "));
        let mut detail: Vec<String> = steps.iter().map(|(i, commands)| format!("{}: {}", land.repos[*i].repo, commands.join(" && "))).collect();
        detail.push("This goes out (push, publish). It cannot be taken back from CommandSlate.".into());
        let by = if land.operator { "You (slatectl)".to_string() } else { land.by.clone() };
        if !self.confirm("release", &by, &title, &detail).await {
            land.status = lands::Status::Landed;
            land.message = "Landed and tagged locally. The operator did not confirm the publish, so nothing went out; `publish` asks again.".into();
            self.lands.locked().insert(id.to_string(), land);
            return;
        }
        land.message = "Publishing.".into();
        self.lands.locked().insert(id.to_string(), land.clone());
        let done = tokio::task::spawn_blocking(move || {
            match land.publish() {
                Ok(()) => {
                    land.status = lands::Status::Released;
                    land.message = format!("Released {}.", named.join(", "));
                }
                Err(why) => {
                    land.status = lands::Status::Failed;
                    land.message = format!("Landed and tagged, but {why}. Fix it and answer `publish` to run the remaining steps again.");
                }
            }
            land
        })
        .await;
        if let Ok(land) = done {
            self.lands.locked().insert(id.to_string(), land);
        }
    }

    async fn land_answer(self: &Arc<Self>, hosts: &[Host], c: &Call, budget: i64) -> Answer {
        let Some(id) = c.string("landId") else {
            return Answer::error("invalid", "Name the land by its landId.");
        };
        let Some(mut land) = self.lands.locked().get(&id).cloned() else {
            return Answer::error("notFound", format!("No land {id} this session."));
        };
        if land.status.busy() {
            return Answer::of("busy", format!("Land {id} is {}; wait for it first.", land.status.wire()), land.view());
        }
        let action = c.string("action").unwrap_or_default();
        let thread = c.string("thread");
        let in_land = |t: &str| land.repos.iter().any(|r| r.sources.iter().any(|s| s.thread_id == t));
        match action.as_str() {
            "retry" | "skip" => {
                if land.landed {
                    return Answer::error("invalid", format!("Land {id} has landed; undo puts it back, publish runs its release."));
                }
                if !matches!(land.status, lands::Status::Conflicted | lands::Status::Failed | lands::Status::Declined) {
                    return Answer::error(
                        "invalid",
                        format!("Land {id} is {}; only a conflicted, failed or declined land is retried.", land.status.wire()),
                    );
                }
                if action == "skip" {
                    let Some(t) = thread.filter(|t| in_land(t)) else {
                        return Answer::error("invalid", "Name the thread to skip (its id), one of this land's.");
                    };
                    land.skipped.push(t);
                }
                land.by = Self::land_by(hosts, c);
                land.operator = Self::land_by_operator(c);
                // Busy before the task starts, so a wait never reads the old state.
                land.status = lands::Status::Integrating;
                land.message = "Merging the branches in the integration worktrees again.".into();
                self.lands.locked().insert(id.clone(), land);
                self.run_land(&id);
                self.land_wait(&id, budget).await
            }
            "hand_off" => {
                let Some(t) = thread.filter(|t| in_land(t)) else {
                    return Answer::error("invalid", "Name the conflicting thread (its id).");
                };
                let Some(note) = land.hand_off(&t) else {
                    return Answer::error("invalid", format!("{t} has no conflict in land {id}."));
                };
                match self.deliver_line(&land.workspace_dir, &t, &note, false, false).await {
                    Ok(_) => Answer::ok(format!("Sent {t} its conflict. When it reports done, retry the land."), land.view()),
                    Err(why) => Answer::error("failed", format!("Could not reach {t}: {why}")),
                }
            }
            "publish" => {
                if land.publish_steps().is_empty() {
                    return Answer::error(
                        "invalid",
                        format!("Land {id} has no publish steps waiting (it must be a landed release with a publish profile)."),
                    );
                }
                self.publish_land(&id).await;
                self.land_now(&id)
            }
            "abort" => {
                if land.landed {
                    return Answer::error("invalid", format!("Land {id} has landed; undo puts it back."));
                }
                let mut land = tokio::task::spawn_blocking(move || {
                    land.discard();
                    land
                })
                .await
                .unwrap();
                land.status = lands::Status::Aborted;
                land.message = "Aborted; the base was never moved and the integration worktrees are gone.".into();
                let answer = Self::land_answer_of(&land);
                self.lands.locked().insert(id, land);
                answer
            }
            "undo" => {
                if !land.landed {
                    return Answer::error("invalid", format!("Land {id} is {}; only a landed one is undone.", land.status.wire()));
                }
                if land.repos.iter().any(|r| r.published) {
                    return Answer::error("invalid", format!("Land {id} was published; what went out cannot be undone from here."));
                }
                let moves = land.moves();
                if !Self::land_by_operator(c) {
                    let title = format!(
                        "Undo land {id}: put {} back?",
                        moves.iter().map(|m| format!("{} {}", m.repo, m.base)).collect::<Vec<_>>().join(", ")
                    );
                    let detail: Vec<String> =
                        moves.iter().map(|m| format!("{}: {} back to {}", m.repo, m.base, &m.from[..m.from.len().min(10)])).collect();
                    if !self.confirm("land", &Self::land_by(hosts, c), &title, &detail).await {
                        return Answer::of("refused", "The operator did not confirm the undo; nothing moved.", land.view());
                    }
                }
                let undone = tokio::task::spawn_blocking(move || crate::land::undo(&moves)).await.unwrap_or_else(|_| Err("The undo stopped.".into()));
                match undone {
                    Ok(()) => {
                        let tagged = land.repos.iter().any(|r| r.tagged);
                        land.untag_all();
                        land.landed = false;
                        land.status = lands::Status::Undone;
                        land.message =
                            format!("Undone: every base is back where the land found it{}.", if tagged { ", and its tags are gone" } else { "" });
                        let answer = Self::land_answer_of(&land);
                        self.lands.locked().insert(id, land);
                        answer
                    }
                    Err(why) => Answer::of("failed", why, land.view()),
                }
            }
            other => Answer::error("invalid", format!("Unknown action \"{other}\": retry, skip, hand_off, abort, undo or publish.")),
        }
    }

    /// Names thread [id] from [message] in the background,
    /// renaming it only while it still has the title it started with.
    fn name_from(self: &Arc<Self>, dir: &str, id: &str, started_as: &str, message: &str) {
        let (root, dir, id, started_as, brief) =
            (self.config.data_root.clone(), dir.to_string(), id.to_string(), started_as.to_string(), message.to_string());
        tokio::spawn(async move {
            let Some((client, _events)) = AsyncClient::connect(&root).await else { return };
            let named = client.request_any("nameThread", json!({"workspaceDir": dir, "brief": brief})).await;
            let Some(title) = named.filter(|r| !is_error(r)).and_then(|r| r.get("title").and_then(Value::as_str).map(String::from)) else {
                return;
            };
            let listed = client.request("threads", json!({"workspaceDir": dir})).await;
            let still = listed
                .as_ref()
                .and_then(|r| r.get("threads"))
                .and_then(Value::as_array)
                .and_then(|all| all.iter().find(|r| text(r, "id") == id).map(|r| text(r, "title") == started_as))
                .unwrap_or(false);
            if still && !title.trim().is_empty() {
                let _ = client.request_any("renameThread", json!({"workspaceDir": dir, "threadId": id, "title": title})).await;
            }
        });
    }

    async fn thread_send(self: &Arc<Self>, client: &AsyncClient, hosts: &[Host], h: &Host, r: &Value, c: &Call, budget: i64) -> Answer {
        let id = text(r, "id");
        let Some(message) = c.string("message") else {
            return Answer::error("invalid", "Say what to send.");
        };
        if message.encode_utf16().count() > MESSAGE_MAX {
            return Answer::error("invalid", "That message is longer than a thread takes at once.");
        }
        let chat = Verbs::chat(client, &h.dir, &id, 200).await;
        let facts = Facts::of(&chat);
        let (prefix, from_operator) = Verbs::sender(hosts, h, r, c);
        // A line typed while a question or approval is open is taken as its
        // answer, and that answer is the operator's to give.
        let pending = facts.pending.clone();
        if !from_operator && !pending.is_empty() {
            let mut row = Verbs::row(h, r, &facts);
            row["pending"] = pending.clone().into();
            return Answer::of(
                "waiting",
                format!(
                    "The thread is waiting on the operator: {}\nA message now would answer it, so it was not sent. Tell the operator; send again once they have answered.",
                    text(&pending[0], "question")
                ),
                row,
            );
        }
        // A coordinator's word to its sub-thread goes into the turn running;
        // anyone else's waits for it to end, so as not to cut across work
        // the sender does not direct.
        let now = Verbs::from_coordinator(r, c);
        let marker = marker_of(&message);
        let seen = lines_of(&chat).iter().filter(|l| to_agent(l) && flat(&l.text).contains(&marker)).count();
        let busy = match self.deliver_line(&h.dir, &id, &format!("{prefix} {message}"), from_operator, now).await {
            Ok(queued) => facts.working && queued,
            Err(why) => {
                log(format!("a message to thread {id} was not delivered: {why}"));
                return Answer::of("failed", "The message could not be delivered.", Verbs::row(h, r, &facts));
            }
        };
        self.note_report(h, r, c, &message).await;
        if c.flag("wait") {
            return Verbs::wait(client, c, h, &id, budget, true, Some((marker, seen))).await;
        }
        let mut row = Verbs::row(h, r, &facts);
        row["queued"] = busy.into();
        let said = if busy {
            format!("Queued for {id}: it goes in after the current turn.")
        } else if now && facts.working {
            format!("Sent to {id}: it goes into the turn it is on.")
        } else {
            format!("Sent to {id}.")
        };
        Answer::ok(said, row)
    }

    /// A sub-thread's message to its coordinator is its report, kept on the
    /// sub-thread's record (`reportedAt`, `report`) for the coordinator's
    /// chat to show; the coordinator's message back clears it, as the
    /// sub-thread is at work again. The whole report, before its cap
    /// ([Verbs::capped_report]), stays as `lastReport` for the card.
    async fn note_report(self: &Arc<Self>, h: &Host, target: &Value, c: &Call, message: &str) {
        let message = c.args.get(FULL_REPORT).and_then(Value::as_str).unwrap_or(message);
        let Some(caller) = c.from_thread.as_deref() else { return };
        let target_id = text(target, "id");
        let parent_of = |r: &Value| r.get("parentId").and_then(Value::as_str).map(str::to_string);
        let (id, report) = if parent_of(target).as_deref() == Some(caller) {
            if target.get("reportedAt").is_none() {
                return;
            }
            (target_id, None)
        } else if h.threads.iter().any(|r| text(r, "id") == caller && parent_of(r) == Some(target_id.clone())) {
            (caller.to_string(), Some((clip(message, REPORT_MAX), message.trim().to_string())))
        } else {
            return;
        };
        self.write_report(&h.dir, &id, report).await;
    }

    /// Keeps [report] (capped, whole) on sub-thread [id]'s record, or clears
    /// it with None, and tells the windows.
    async fn write_report(self: &Arc<Self>, dir: &str, id: &str, report: Option<(String, String)>) {
        let Ok(workspace) = threads::known_workspace(Path::new(&self.config.data_root), dir) else { return };
        let thread = id.to_string();
        let written = tokio::task::spawn_blocking(move || {
            threads::update_thread(&workspace, &thread, |r| {
                threads::edited(r, |m| match report {
                    Some((report, full)) => {
                        let now = threads::dart_utc_now();
                        m.insert("reportedAt".into(), now.clone().into());
                        m.insert("report".into(), report.into());
                        m.insert("lastReportAt".into(), now.into());
                        m.insert("lastReport".into(), full.into());
                    }
                    None => {
                        m.shift_remove("reportedAt");
                        m.shift_remove("report");
                    }
                })
            })
        })
        .await;
        if matches!(written, Ok(Ok(_))) {
            let st = self.state.locked();
            self.announce_thread(&st, dir, id);
        }
    }

    /// Sends [report] to coordinator [lead] for its sub-thread [sub] (titled
    /// [title]), as the sub-thread's own `thread send` would: capped for the
    /// coordinator's agent, and kept whole on the sub-thread's record.
    pub(super) async fn send_report_for(self: &Arc<Self>, dir: &str, sub: &str, title: &str, lead: &str, report: &str) -> Result<(), String> {
        let shown = report_summary(report, sub).unwrap_or_else(|| report.trim().to_string());
        let line = format!("[Report from sub-thread \"{title}\" ({sub})] {shown}");
        self.deliver_line(dir, lead, &line, false, false).await?;
        self.write_report(dir, sub, Some((clip(report, REPORT_MAX), report.trim().to_string()))).await;
        Ok(())
    }

    /// [line] as thread [id]'s next turn, the operator's own words when
    /// [from_operator], else a relay. [now] sends it into the turn running
    /// (a coordinator to its sub-thread) where the provider takes input
    /// mid-turn; else, and on a process-per-turn provider, it waits for the
    /// turn to end. True when it was queued.
    pub(super) async fn deliver_line(self: &Arc<Self>, dir: &str, id: &str, line: &str, from_operator: bool, now: bool) -> Result<bool, String> {
        self.deliver_as(dir, id, line, from_operator, None, now).await
    }

    /// [deliver_line] for a relay the engine sends of its own, kept in the
    /// transcript with [from] (`{"kind": ...}`), which the chat draws as a
    /// card of its own in place of the relayed text.
    pub(super) async fn deliver_marked(self: &Arc<Self>, dir: &str, id: &str, line: &str, from: Value, now: bool) -> Result<bool, String> {
        self.deliver_as(dir, id, line, false, Some(from), now).await
    }

    async fn deliver_as(
        self: &Arc<Self>,
        dir: &str,
        id: &str,
        line: &str,
        from_operator: bool,
        from: Option<Value>,
        now: bool,
    ) -> Result<bool, String> {
        let mut m = Map::new();
        m.insert("workspaceDir".into(), json!(dir));
        m.insert("threadId".into(), json!(id));
        let target = self.chat_target(&m).await.map_err(|(_, e)| e)?;
        let workspace = threads::known_workspace(Path::new(&self.config.data_root), dir)?;
        let record = if from_operator {
            let id = crate::thread_checkpoints::new_turn_id();
            // The operator's words, but not typed in the thread: anything in a terminal can run slatectl (ship1).
            let record = thread_chat::user_turn_record(&target.provider, line, Some(&id));
            match serde_json::from_str::<Value>(&record) {
                Ok(Value::Object(mut r)) => {
                    r.insert(thread_chat::TURN_VIA.into(), json!("slatectl"));
                    crate::protocol::dart_json(&Value::Object(r))
                }
                _ => record,
            }
        } else {
            let record = threads::relay_turn_line(&target.provider, line, &threads::dart_utc_now());
            match (from, serde_json::from_str::<Value>(&record)) {
                (Some(from), Ok(Value::Object(mut r))) => {
                    r.insert("from".into(), from);
                    crate::protocol::dart_json(&Value::Object(r))
                }
                _ => record,
            }
        };
        if from_operator {
            self.operator_wrote(dir, &workspace, &target).await;
        }
        if crate::providers::per_turn(&target.provider) {
            // A turn is a process: a line sent during one goes in after it.
            if self.queue_turn(&target, &record, line) {
                return Ok(true);
            }
            return self.grok_turn(dir, &workspace, &target, &record, line).await.map(|()| false);
        }
        let sid = match self.live_chat(&target) {
            Some(sid) => sid,
            None => {
                let sid = self.start_chat(&workspace, &target).await?;
                self.serve_pane(dir, &workspace, &target, &sid);
                sid
            }
        };
        if now {
            return self.join_or_deliver(&workspace, &target, &sid, &record, line).await;
        }
        let queued = self.on_turn(&target);
        self.queue_or_deliver(&workspace, &target, &sid, &record, line).await.map(|()| queued)
    }
}

/// The verbs themselves, apart from the engine's own methods.
pub(super) struct Verbs;

impl Verbs {
    /// The workspaces the hosts have open ([open], in that order), as the
    /// app's verbs see only its mounted ones; a saved workspace no window has
    /// open is out of reach.
    async fn hosts(client: &AsyncClient, open: &[String]) -> Vec<Host> {
        let Some(reply) = client.request("workspaces", json!({})).await else {
            return Vec::new();
        };
        let saved: Vec<&Value> = reply.get("workspaces").and_then(Value::as_array).into_iter().flatten().collect();
        let mut out = Vec::new();
        for dir in open {
            let Some(ws) = saved.iter().find(|ws| text(ws, "workspaceDir") == *dir) else {
                continue;
            };
            let (threads, working) = Self::threads_of(client, dir).await;
            let folders = folders_of(ws);
            out.push(Host {
                id: leaf(dir),
                name: text(ws, "name"),
                root: ws.get("root").and_then(Value::as_str).map(String::from).or_else(|| folders.first().cloned()).unwrap_or_default(),
                folders,
                dir: dir.clone(),
                threads,
                working,
            });
        }
        out
    }

    /// [hosts] with the Mod Space among them, when there is one and no window
    /// has it open: a teammate's mod threads run there.
    pub(super) async fn add_mod_space(client: &AsyncClient, hosts: &mut Vec<Host>, data_root: &Path) {
        let root = data_root.to_path_buf();
        let Ok(Some(space)) = tokio::task::spawn_blocking(move || crate::mod_space::find(&root)).await else {
            return;
        };
        let dir = space.workspace_dir.to_string_lossy().into_owned();
        if hosts.iter().any(|h| threads::same_path(&h.dir, &dir)) {
            return;
        }
        let (records, working) = Self::threads_of(client, &dir).await;
        hosts.push(Host {
            id: leaf(&dir),
            name: crate::mod_space::NAME.into(),
            root: space.root.to_string_lossy().into_owned(),
            folders: space.folders,
            dir,
            threads: records,
            working,
        });
    }

    /// [dir]'s thread records and the ids of those on a turn.
    pub(super) async fn threads_of(client: &AsyncClient, dir: &str) -> (Vec<Value>, Vec<String>) {
        Self::threads_read(client, dir).await.unwrap_or_default()
    }

    /// [threads_of], or None when the engine gave no answer (busy, timed
    /// out, refused): a read that failed, never a workspace with no threads.
    pub(super) async fn threads_read(client: &AsyncClient, dir: &str) -> Option<(Vec<Value>, Vec<String>)> {
        let read = client.request("threads", json!({"workspaceDir": dir})).await?;
        let threads = read.get("threads").and_then(Value::as_array).cloned()?;
        let working =
            read.get("working").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
        Some((threads, working))
    }

    /// `stateOf`: [r]'s state from its record, its chat and whether it is on
    /// a turn. A chat thread with a conversation whose agent is not up is
    /// dormant; a process per turn (Grok) is never up between turns, so it
    /// reads idle.
    fn state_of(h: &Host, r: &Value, f: &Facts) -> &'static str {
        if r.get("preparing").is_some_and(|p| !p.is_null()) {
            return "preparing";
        }
        if r.get("needsYou").is_some_and(|n| !n.is_null()) || !f.pending.is_empty() {
            return "waitingOnYou";
        }
        if h.working.contains(&text(r, "id")) || f.working || f.watching.is_some() {
            return "running";
        }
        if f.failed {
            return "failed";
        }
        if !f.live && f.talked && !f.provider.is_empty() && !crate::providers::per_turn(&f.provider) {
            return "dormant";
        }
        "idle"
    }

    /// [r]'s row with its state read from its chat now.
    async fn row_now(client: &AsyncClient, h: &Host, r: &Value) -> Value {
        let chat = Self::chat(client, &h.dir, &text(r, "id"), FACT_LINES).await;
        Self::row(h, r, &Facts::of(&chat))
    }

    /// The rows of [records], each with its state, read side by side.
    async fn rows(client: &AsyncClient, of: &[(&Host, &Value)]) -> Vec<Value> {
        futures_util::future::join_all(of.iter().map(|(h, r)| Self::row_now(client, h, r))).await
    }

    fn state_label(state: &str) -> &'static str {
        match state {
            "preparing" => "preparing",
            "running" => "running",
            "waitingOnYou" => "waiting on you",
            "dormant" => "dormant",
            "failed" => "failed",
            _ => "idle",
        }
    }

    pub(super) fn row(h: &Host, r: &Value, f: &Facts) -> Value {
        let mut row = json!({
            "id": text(r, "id"),
            "title": text(r, "title"),
            "workspace": h.name,
            "workspaceId": h.id,
            "repos": folders_of(r).iter().map(|f| leaf(f)).collect::<Vec<_>>(),
            "state": Self::state_of(h, r, f),
        });
        let map = row.as_object_mut().unwrap();
        let at = [text(r, "lastWorkedAt"), text(r, "lastActiveAt")].into_iter().find(|s| !s.is_empty());
        if let Some(at) = at {
            map.insert("lastActivity".into(), at.into());
        }
        if r.get("archivedAt").is_some_and(|a| !a.is_null()) {
            map.insert("archived".into(), true.into());
        }
        if let Some(by) = r.get("startedBy").and_then(Value::as_str) {
            map.insert("startedBy".into(), by.into());
        }
        if let Some(from) = r.get("fromTeammate").filter(|v| v.is_object()) {
            map.insert("fromTeammate".into(), from.clone());
        }
        map.extend(status_block(h, r, f));
        row
    }

    pub(super) fn row_line(row: &Value) -> String {
        let repos: Vec<&str> = row["repos"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
        let at = row.get("lastActivity").and_then(Value::as_str).map(|a| format!("  {a}")).unwrap_or_default();
        let status = match (text(row, "threadStatus"), text(row, "note")) {
            (s, _) if s.is_empty() => String::new(),
            (s, n) if n.is_empty() => format!(" ({s})"),
            (s, n) => format!(" ({s}: {})", clip(&flat(&n), 120)),
        };
        format!(
            "{}  {}  [{}{}]  {}{status}{at}",
            text(row, "id"),
            text(row, "title"),
            text(row, "workspace"),
            if repos.is_empty() { String::new() } else { format!(": {}", repos.join(", ")) },
            Self::state_label(row["state"].as_str().unwrap_or_default()),
        )
    }

    /// The workspaces whose root, folders or thread worktrees hold [cwd] most
    /// closely: several when they link the same folder.
    fn hosts_at<'a>(hosts: &'a [Host], cwd: &str) -> Vec<&'a Host> {
        let mut best = Vec::new();
        let mut depth = 0;
        for h in hosts {
            let paths = std::iter::once(h.root.clone()).chain(h.folders.iter().cloned()).chain(h.threads.iter().flat_map(worktree_paths));
            let deepest = paths.filter(|p| !p.is_empty() && holds(p, cwd)).map(|p| p.len()).max().unwrap_or(0);
            if deepest > depth {
                (depth, best) = (deepest, vec![h]);
            } else if deepest > 0 && deepest == depth {
                best.push(h);
            }
        }
        best
    }

    /// The one workspace [cwd] is in, None when it is in none or in several.
    fn host_at<'a>(hosts: &'a [Host], cwd: &str) -> Option<&'a Host> {
        match Self::hosts_at(hosts, cwd)[..] {
            [only] => Some(only),
            _ => None,
        }
    }

    /// The workspace holding thread [id], when one does.
    fn host_of<'a>(hosts: &'a [Host], id: &str) -> Option<&'a Host> {
        hosts.iter().find(|h| h.threads.iter().any(|r| text(r, "id") == id))
    }

    /// Thread [id] as the open workspaces hold it: None when none does, and
    /// a refusal when two do (a copied workspace folder), as either could be
    /// the one meant.
    pub(super) fn by_id<'a>(hosts: &'a [Host], id: &str) -> Result<Option<(&'a Host, &'a Value)>, Answer> {
        let found: Vec<(&Host, &Value)> = hosts.iter().flat_map(|h| h.threads.iter().filter(|r| text(r, "id") == id).map(move |r| (h, r))).collect();
        match found[..] {
            [] => Ok(None),
            [one] => Ok(Some(one)),
            _ => Err(Answer::error(
                "invalid",
                format!(
                    "Thread {id} is in more than one open workspace: {}. Close the copy in CommandSlate, then try again.",
                    found.iter().map(|(h, _)| format!("{} ({})", h.name, h.id)).collect::<Vec<_>>().join(", ")
                ),
            )),
        }
    }

    fn repo_at(h: &Host, cwd: &str) -> Option<String> {
        if cwd.is_empty() {
            return None;
        }
        if let Some(f) = h.folders.iter().find(|f| holds(f, cwd)) {
            return Some(leaf(f));
        }
        for r in &h.threads {
            for w in r.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
                if holds(&text(w, "path"), cwd) {
                    let folder = text(w, "folder");
                    if let Some(f) = h.folders.iter().find(|f| f.eq_ignore_ascii_case(&folder)) {
                        return Some(leaf(f));
                    }
                }
            }
        }
        None
    }

    async fn capabilities(hosts: &[Host], c: &Call) -> Answer {
        let cwd = &c.cwd;
        let here = Self::host_at(hosts, cwd);
        let here_repo = here.and_then(|h| Self::repo_at(h, cwd));
        let mut body = String::from("Workspaces:\n");
        let mut workspaces = Vec::new();
        for h in hosts {
            let repos: Vec<String> = h.folders.iter().map(|f| leaf(f)).collect();
            let is_here = here.is_some_and(|x| std::ptr::eq(x, h));
            let mut w = json!({"id": h.id, "name": h.name, "repos": repos});
            if is_here {
                w["here"] = true.into();
                if let Some(repo) = &here_repo {
                    w["hereRepo"] = repo.clone().into();
                }
            }
            body.push_str(&format!(
                "  {} ({}): {}{}\n",
                h.name,
                h.id,
                repos.join(", "),
                if is_here {
                    format!("  <- this folder{}", here_repo.as_ref().map(|r| format!(", in {r}")).unwrap_or_default())
                } else {
                    String::new()
                }
            ));
            workspaces.push(w);
        }
        let tied = Self::hosts_at(hosts, cwd);
        if !cwd.is_empty() && tied.len() > 1 {
            body.push_str(&format!(
                "  ({cwd} is in {} of them: {}; name one by its id)\n",
                tied.len(),
                tied.iter().map(|h| h.id.as_str()).collect::<Vec<_>>().join(", ")
            ));
        } else if !cwd.is_empty() && here.is_none() {
            body.push_str(&format!("  ({cwd} is in none of them)\n"));
        }
        // The phone's New thread harnesses: the default is this folder's
        // space's default agent, else the first that can run here, else Claude.
        let here_dir = here.map(|h| PathBuf::from(&h.dir));
        let providers = tokio::task::spawn_blocking(move || plan::harness_options(&plan::Env::live(), here_dir.as_deref())).await.unwrap_or_default();
        body.push_str("Providers:\n");
        for p in &providers {
            let models: Vec<&str> =
                p.get("models").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
            body.push_str(&format!(
                "  {}{}{}{}\n",
                text(p, "id"),
                if p.get("default") == Some(&Value::Bool(true)) { " (default)" } else { "" },
                if p.get("available") == Some(&Value::Bool(true)) { "" } else { " - not installed" },
                if models.is_empty() { String::new() } else { format!(": {}", models.join(", ")) }
            ));
        }
        body.push_str("Start options:\n");
        let mut options = Map::new();
        for (k, v) in START_OPTIONS {
            body.push_str(&format!("  {k}: {v}\n"));
            options.insert(k.into(), v.into());
        }
        Answer::ok(body.trim_end(), json!({"workspaces": workspaces, "providers": providers, "options": options}))
    }

    /// The workspace `workspace` names, else all.
    fn scope<'a>(hosts: &'a [Host], c: &Call) -> Result<Vec<&'a Host>, Answer> {
        match c.string("workspace") {
            None => Ok(hosts.iter().collect()),
            Some(named) => Self::workspace(hosts, &named, c).map(|h| vec![h]),
        }
    }

    pub(super) fn workspace<'a>(hosts: &'a [Host], named: &str, c: &Call) -> Result<&'a Host, Answer> {
        let cwd = &c.cwd;
        let choices = || hosts.iter().map(|h| format!("{} ({})", h.name, h.id)).collect::<Vec<_>>().join(", ");
        if named == "." {
            let here = Self::hosts_at(hosts, cwd);
            if let [only] = here[..] {
                return Ok(only);
            }
            // The calling thread's own workspace settles a folder two link.
            let caller = c.from_thread.as_deref().and_then(|id| Self::host_of(hosts, id));
            if let Some(own) = caller.filter(|own| here.is_empty() || here.iter().any(|h| std::ptr::eq(*h, *own))) {
                return Ok(own);
            }
            if here.len() > 1 {
                return Err(Answer::error(
                    "invalid",
                    format!(
                        "{cwd} is in {} open workspaces: {}. Name one by its id; if the operator did not say, ask them.",
                        here.len(),
                        here.iter().map(|h| format!("{} ({})", h.name, h.id)).collect::<Vec<_>>().join(", ")
                    ),
                ));
            }
            if hosts.len() == 1 {
                return Ok(&hosts[0]);
            }
            return Err(Answer::error(
                "invalid",
                format!(
                    "{} Open: {}. Name one with {}; if the operator did not say, ask them.",
                    if cwd.is_empty() { "Say which workspace.".to_string() } else { format!("{cwd} is in no open workspace.") },
                    choices(),
                    if c.cli { "its name or id" } else { "workspace (or pass cwd)" },
                ),
            ));
        }
        let want = named.to_lowercase();
        if let Some(h) = hosts.iter().find(|h| h.id.to_lowercase() == want) {
            return Ok(h);
        }
        let by_name: Vec<&Host> = hosts.iter().filter(|h| h.name.to_lowercase() == want).collect();
        match by_name.len() {
            1 => Ok(by_name[0]),
            0 => Err(Answer::error(
                "notFound",
                format!("No open workspace \"{named}\". Open: {}. A closed workspace has to be opened in CommandSlate first.", choices()),
            )),
            n => Err(Answer::error(
                "invalid",
                format!(
                    "{n} open workspaces are called \"{named}\". Name one by its id: {}.",
                    by_name.iter().map(|h| h.id.clone()).collect::<Vec<_>>().join(", ")
                ),
            )),
        }
    }

    async fn list(client: &AsyncClient, hosts: &[Host], c: &Call) -> Answer {
        let scope = match Self::scope(hosts, c) {
            Ok(scope) => scope,
            Err(refusal) => return refusal,
        };
        let all = c.flag("all");
        // `--parent` lists that coordinator's sub-threads; otherwise they stay under it.
        let parent = match c.string("parent").as_deref() {
            Some(".") => c.from_thread.clone(),
            other => other.map(String::from),
        };
        let mut shown: Vec<(&Host, &Value)> = Vec::new();
        for h in scope {
            for r in &h.threads {
                let under = r.get("parentId").and_then(Value::as_str);
                if under != parent.as_deref() {
                    continue;
                }
                if !all && r.get("archivedAt").is_some_and(|a| !a.is_null()) {
                    continue;
                }
                shown.push((h, r));
            }
        }
        let mut rows = Self::rows(client, &shown).await;
        rows.sort_by_cached_key(|r| std::cmp::Reverse(text(r, "lastActivity")));
        let body = if rows.is_empty() { "No threads.".to_string() } else { rows.iter().map(Self::row_line).collect::<Vec<_>>().join("\n") };
        Answer::ok(body, json!({"threads": rows}))
    }

    pub(super) async fn chat(client: &AsyncClient, dir: &str, id: &str, limit: usize) -> Map<String, Value> {
        client.request("readThreadChat", json!({"workspaceDir": dir, "threadId": id, "limit": limit})).await.unwrap_or_default()
    }

    async fn search(client: &AsyncClient, hosts: &[Host], c: &Call) -> Answer {
        let Some(query) = c.string("text").or_else(|| c.string("query")).map(|q| q.to_lowercase()) else {
            return Answer::error("invalid", "Say what to search.");
        };
        let scope = match Self::scope(hosts, c) {
            Ok(scope) => scope,
            Err(refusal) => return refusal,
        };
        let mut rows = Vec::new();
        for h in scope {
            for r in &h.threads {
                if r.get("parentId").is_some_and(Value::is_string) {
                    continue;
                }
                let title = text(r, "title");
                let chat = Self::chat(client, &h.dir, &text(r, "id"), 200).await;
                let found = if title.to_lowercase().contains(&query) || text(r, "context").to_lowercase().contains(&query) {
                    Some(title.clone())
                } else {
                    lines_of(&chat).iter().rev().find(|l| l.text.to_lowercase().contains(&query)).map(|l| clip(&l.text, 160))
                };
                if let Some(found) = found {
                    let mut row = Self::row(h, r, &Facts::of(&chat));
                    row["match"] = found.into();
                    rows.push(row);
                }
            }
        }
        let body = if rows.is_empty() {
            format!("Nothing matches \"{query}\".")
        } else {
            rows.iter().map(|r| format!("{}\n    {}", Self::row_line(r), text(r, "match"))).collect::<Vec<_>>().join("\n")
        };
        Answer::ok(body, json!({"threads": rows}))
    }

    /// By id, `.` for the thread whose worktree holds the cwd, or
    /// a title only one thread has.
    fn find_thread<'a>(hosts: &'a [Host], c: &Call) -> Result<(&'a Host, &'a Value), Answer> {
        let (list, cwd) = (c.list_hint(), &c.cwd);
        let Some(id) = c.string("id") else {
            return Err(Answer::error("notFound", format!("Name the thread by its id ({list} shows them).")));
        };
        if id == "." {
            let mut best = None;
            let mut depth = 0;
            for h in hosts {
                for r in &h.threads {
                    for path in worktree_paths(r) {
                        if holds(&path, cwd) && path.len() > depth {
                            depth = path.len();
                            best = Some((h, r));
                        }
                    }
                }
            }
            return best.ok_or_else(|| {
                Answer::error(
                    "notFound",
                    format!(
                        "{} \".\" names no thread. Name it by its id ({list} shows them).",
                        if cwd.is_empty() { "With no folder given".to_string() } else { format!("{cwd} is in no thread's worktree, so") }
                    ),
                )
            });
        }
        if let Some(found) = Self::by_id(hosts, &id)? {
            return Ok(found);
        }
        let want = id.to_lowercase();
        let by_title: Vec<(&Host, &Value)> = hosts
            .iter()
            .flat_map(|h| h.threads.iter().map(move |r| (h, r)))
            .filter(|(_, r)| !r.get("parentId").is_some_and(Value::is_string) && text(r, "title").to_lowercase() == want)
            .collect();
        match by_title.len() {
            1 => Ok(by_title[0]),
            0 => Err(Answer::error("notFound", format!("No thread \"{id}\" in any open workspace ({list} shows them)."))),
            n => Err(Answer::error(
                "invalid",
                format!(
                    "{n} threads are called \"{id}\": {}. Name one by its id.",
                    by_title.iter().map(|(h, r)| format!("{} in {}", text(r, "id"), h.name)).collect::<Vec<_>>().join(", ")
                ),
            )),
        }
    }

    /// The thread a message or a stop goes to: by its id only, never by
    /// title or folder, so it cannot land in a thread the caller did not name.
    fn addressed_thread<'a>(hosts: &'a [Host], c: &Call) -> Result<(&'a Host, &'a Value), Answer> {
        let list = c.list_hint();
        let Some(id) = c.string("id") else {
            return Err(Answer::error("notFound", format!("Name the thread by its id ({list} shows them).")));
        };
        if let Some(found) = Self::by_id(hosts, &id)? {
            return Ok(found);
        }
        let want = id.to_lowercase();
        let titled: Vec<String> = hosts
            .iter()
            .flat_map(|h| h.threads.iter().map(move |r| (h, r)))
            .filter(|(_, r)| text(r, "title").to_lowercase() == want)
            .map(|(h, r)| format!("{} in {} ({})", text(r, "id"), h.name, h.id))
            .collect();
        let hint = if titled.is_empty() { String::new() } else { format!(" Threads with that title: {}.", titled.join(", ")) };
        Err(Answer::error(
            "notFound",
            format!(
                "No thread with the id \"{id}\" in any open workspace; this takes a thread's id, never its title or \".\" ({list} shows them).{hint}"
            ),
        ))
    }

    /// What a message starts with, and whether it is the operator's own
    /// words: only a `slatectl` no thread's chat ran speaks for the operator.
    fn sender(hosts: &[Host], h: &Host, target: &Value, c: &Call) -> (String, bool) {
        if let Some(team) = Self::team_prefix(h, target, c) {
            return (team, false);
        }
        if let Some(name) = &c.builder {
            return (builder_prefix(name), false);
        }
        match c.from_thread.as_deref() {
            Some(id) => {
                let title = Self::by_id(hosts, id).ok().flatten().map(|(_, r)| text(r, "title")).unwrap_or_default();
                (format!("[Message from thread \"{title}\" ({id})]"), false)
            }
            None if c.cli => (OPERATOR_PREFIX.to_string(), true),
            None => (outside_prefix(&c.name), false),
        }
    }

    async fn show(client: &AsyncClient, h: &Host, r: &Value, c: &Call) -> Answer {
        let id = text(r, "id");
        let max = c.integer("lines").unwrap_or(40).clamp(1, 2000) as usize;
        let chat = Self::chat(client, &h.dir, &id, 400).await;
        let all = lines_of(&chat);
        let mut tail = Vec::new();
        let mut count = 0;
        for l in all.iter().rev() {
            count += l.text.matches('\n').count() + 1;
            tail.insert(0, l);
            if count >= max {
                break;
            }
        }
        let facts = Facts::of(&chat);
        let pending = facts.pending.clone();
        let mut row = with_changed_files(h, Self::row(h, r, &facts)).await;
        let mut body = format!("{} ({id})\nWorkspace: {} ({})\n", text(r, "title"), h.name, h.id);
        let repos = folders_of(r);
        if !repos.is_empty() {
            body.push_str(&format!("Repos: {}\n", repos.iter().map(|f| leaf(f)).collect::<Vec<_>>().join(", ")));
        }
        body.push_str(&format!("State: {}\n", Self::state_label(row["state"].as_str().unwrap_or_default())));
        body.push_str(&format!("{}\n", status_line(&row)));
        if let Some(by) = r.get("startedBy").and_then(Value::as_str) {
            body.push_str(&format!("Started by: {by}\n"));
        }
        for q in &pending {
            body.push_str(&format!("Waiting on the operator: {}\n", text(q, "question")));
        }
        let needs = text(r, "needsYou");
        if pending.is_empty() && !needs.is_empty() {
            body.push_str(&format!("Needs the operator: {needs}\n"));
        }
        // A sub-thread's whole last report, which its coordinator was sent capped.
        let last_report = text(r, "lastReport");
        if !last_report.is_empty() {
            body.push_str(&format!("Last report ({}):\n{last_report}\n", text(r, "lastReportAt")));
        }
        if !tail.is_empty() {
            body.push('\n');
            body.push_str(&tail.iter().map(|l| format!("{}: {}", role_label(l.role), l.text)).collect::<Vec<_>>().join("\n"));
        }
        let map = row.as_object_mut().unwrap();
        map.insert("transcript".into(), tail.iter().map(|l| json!({"role": l.role, "text": l.text})).collect());
        map.insert("pending".into(), pending.into());
        if !needs.is_empty() {
            map.insert("needsYou".into(), needs.into());
        }
        if !last_report.is_empty() {
            map.insert("lastReport".into(), last_report.into());
            map.insert("lastReportAt".into(), text(r, "lastReportAt").into());
        }
        Answer::ok(body.trim_end(), row)
    }

    /// A coordinator and its sub-threads as one piece of work, read from the
    /// coordinator or any of its sub-threads: each sub-thread's state, its
    /// last report, and in each repo its branch and the commits on it that
    /// the coordinator's branch does not have yet.
    async fn group(client: &AsyncClient, h: &Host, r: &Value) -> Answer {
        let coordinator = match r.get("parentId").and_then(Value::as_str) {
            Some(pid) => match h.threads.iter().find(|t| text(t, "id") == pid) {
                Some(p) => p,
                None => return Answer::error("notFound", format!("{}'s orchestrator {pid} is gone.", text(r, "id"))),
            },
            None => r,
        };
        let cid = text(coordinator, "id");
        let subs: Vec<&Value> = h.threads.iter().filter(|t| t.get("parentId").and_then(Value::as_str) == Some(cid.as_str())).collect();
        if subs.is_empty() && coordinator.get(threads::COORDINATOR) != Some(&Value::Bool(true)) {
            return Answer::error("invalid", format!("{cid} is not an orchestrator and has no sub-threads."));
        }
        let mut of: Vec<(&Host, &Value)> = vec![(h, coordinator)];
        of.extend(subs.iter().map(|s| (h, *s)));
        let mut rows = Self::rows(client, &of).await.into_iter();
        let lead = rows.next().unwrap_or_default();
        let mut body = format!("Orchestrator: {}\n", Self::row_line(&lead));
        if subs.is_empty() {
            body.push_str("No sub-threads yet.");
        }
        let mut members = Vec::new();
        for (sub, mut row) in subs.iter().zip(rows) {
            body.push_str(&format!("\n{}\n", Self::row_line(&row)));
            let map = row.as_object_mut().unwrap();
            let report = text(sub, "report");
            if !report.is_empty() {
                body.push_str(&format!("    report ({}): {report}\n", text(sub, "reportedAt")));
                map.insert("report".into(), report.into());
                map.insert("reportedAt".into(), text(sub, "reportedAt").into());
            }
            let mut branches = Vec::new();
            for w in sub.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
                let (folder, branch) = (text(w, "folder"), text(w, "branch"));
                if folder.is_empty() || branch.is_empty() {
                    continue;
                }
                let repo = leaf(&folder);
                let into = Self::parent_branch(h, coordinator, &repo);
                let ahead = into.as_deref().and_then(|into| {
                    let n = crate::worktrees::git(&folder, &["rev-list", "--count", &format!("{into}..{branch}")], None);
                    n.ok.then(|| n.out().parse::<i64>().ok()).flatten()
                });
                body.push_str(&format!(
                    "    {repo}: {branch}{}\n",
                    match (&into, ahead) {
                        (Some(into), Some(0)) => format!(", nothing {into} lacks"),
                        (Some(into), Some(n)) => format!(", {n} commit(s) {into} lacks"),
                        _ => String::new(),
                    }
                ));
                branches.push(json!({"repo": repo, "branch": branch, "into": into, "ahead": ahead}));
            }
            map.insert("branches".into(), branches.into());
            if let Some(merge) = sub.get(crate::coordinator_merge::KEY) {
                let state = text(merge, "state");
                let said: Vec<String> = merge.get("repos").and_then(Value::as_array).into_iter().flatten().map(|r| text(r, "message")).collect();
                body.push_str(&format!("    into your branch: {state} ({})\n", said.join(" ")));
                map.insert(crate::coordinator_merge::KEY.into(), merge.clone());
            }
            members.push(row);
        }
        Answer::ok(body.trim_end(), json!({"coordinator": lead, "subThreads": members}))
    }

    /// The repos a start names, as folder leaves; with none
    /// named, the repo the caller's folder is in, else the workspace's only
    /// one. `all` names every repo. A workspace with no projects starts a
    /// thread with none. Under [parent], the coordinator's own repos can be
    /// named too.
    fn start_repos(host: &Host, c: &Call, parent: Option<&Value>) -> Result<Vec<String>, Answer> {
        let folders = match parent {
            Some(p) => plan::sub_thread_folders(p, &host.folders),
            None => host.folders.clone(),
        };
        let names: Vec<String> = folders.iter().map(|f| leaf(f)).collect();
        let named = c.strings("repo");
        if folders.is_empty() {
            if named.is_empty() {
                return Ok(Vec::new());
            }
            return Err(Answer::error("invalid", format!("{} has no projects yet; add one first.", host.name)));
        }
        if named.len() == 1 && named[0].eq_ignore_ascii_case("all") {
            return Ok(names);
        }
        if named.is_empty() {
            if let Some(here) = Self::repo_at(host, &c.cwd) {
                return Ok(vec![here]);
            }
            if names.len() == 1 {
                return Ok(names);
            }
            return Err(Answer::error(
                "invalid",
                format!(
                    "{} has {} repos: {}. Name the ones the thread works in with {} (or all). If the operator did not say, ask them.",
                    host.name,
                    names.len(),
                    names.join(", "),
                    if c.cli { "--repo" } else { "repo" },
                ),
            ));
        }
        let mut out: Vec<String> = Vec::new();
        for n in &named {
            // A proposal may name its repo by path: its folder name is the repo.
            let n = &leaf(n);
            let Some(hit) = names.iter().find(|x| x.to_lowercase() == n.to_lowercase()) else {
                return Err(Answer::error("invalid", format!("No repo \"{n}\" in {}. Its repos: {}.", host.name, names.join(", "))));
            };
            if !out.contains(hit) {
                out.push(hit.clone());
            }
        }
        Ok(out)
    }

    /// The coordinator a sub-thread is started under: by id, or `.` for the
    /// thread whose chat is calling. A sub-thread cannot coordinate.
    fn find_parent<'a>(hosts: &'a [Host], c: &Call, named: &str) -> Result<(&'a Host, &'a Value), Answer> {
        let id = if named == "." {
            c.from_thread
                .clone()
                .ok_or_else(|| Answer::error("invalid", "\".\" names the thread whose chat runs this; name the orchestrator by its id."))?
        } else {
            named.to_string()
        };
        let Some((h, r)) = Self::by_id(hosts, &id)? else {
            return Err(Answer::error("notFound", format!("No thread {id} in any open workspace to start a sub-thread under.")));
        };
        if r.get("parentId").is_some_and(Value::is_string) {
            return Err(Answer::error("invalid", format!("{id} is itself a sub-thread, and sub-threads do not nest.")));
        }
        Ok((h, r))
    }

    /// Whether [c] comes from the coordinator of thread [target].
    fn from_coordinator(target: &Value, c: &Call) -> bool {
        c.from_thread.as_deref().is_some_and(|caller| target.get("parentId").and_then(Value::as_str) == Some(caller))
    }

    /// A sub-thread's report to its own coordinator, its message cut to what
    /// the coordinator's agent is sent ([report_summary]) and the whole
    /// report carried beside it for the record. None leaves [c] as it is.
    fn capped_report(h: &Host, target: &Value, c: &Call) -> Option<Call> {
        let mut out = c.clone();
        // Only this verb sets it; a caller's own is dropped.
        let spoofed = out.args.shift_remove(FULL_REPORT).is_some();
        let target_id = text(target, "id");
        let caller = c
            .from_thread
            .as_deref()
            .filter(|id| h.threads.iter().any(|r| text(r, "id") == *id && r.get("parentId").and_then(Value::as_str) == Some(target_id.as_str())));
        if let (Some(caller), Some(message)) = (caller, c.string("message")) {
            // Over the most a thread takes, it goes on whole to be refused.
            if message.encode_utf16().count() <= MESSAGE_MAX {
                if let Some(summary) = report_summary(&message, caller) {
                    out.args.insert("message".into(), summary.into());
                    out.args.insert(FULL_REPORT.into(), message.into());
                    return Some(out);
                }
            }
        }
        spoofed.then_some(out)
    }

    /// What a message between a coordinator and its sub-thread starts with,
    /// so it lands as a relay from that thread, never as the operator's words.
    /// None when [c] is not one of [target]'s team.
    fn team_prefix(h: &Host, target: &Value, c: &Call) -> Option<String> {
        let caller_id = c.from_thread.as_deref()?;
        let caller = h.threads.iter().find(|r| text(r, "id") == caller_id)?;
        let title = text(caller, "title");
        if target.get("parentId").and_then(Value::as_str) == Some(caller_id) {
            return Some(format!("[Message from your orchestrator \"{title}\" ({caller_id})]"));
        }
        let target_id = text(target, "id");
        (caller.get("parentId").and_then(Value::as_str) == Some(target_id.as_str()))
            .then(|| format!("[Report from sub-thread \"{title}\" ({caller_id})]"))
    }

    /// The coordinator's repos by name, whether or not the workspace lists them.
    fn parent_repos(parent: &Value) -> Vec<String> {
        plan::sub_thread_folders(parent, &[]).iter().map(|f| leaf(f)).collect()
    }

    /// The branch the coordinator works on in repo [repo_leaf]: its
    /// worktree's, else the checkout's own.
    fn parent_branch(host: &Host, parent: &Value, repo_leaf: &str) -> Option<String> {
        let folders = plan::sub_thread_folders(parent, &host.folders);
        let folder = folders.iter().find(|f| leaf(f).eq_ignore_ascii_case(repo_leaf))?;
        let want = crate::worktrees::normalize_folder(folder);
        let worktree = parent
            .get("worktrees")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|w| w.get("folder").and_then(Value::as_str).is_some_and(|f| crate::worktrees::normalize_folder(f) == want));
        if let Some(branch) = worktree.and_then(|w| w.get("branch")).and_then(Value::as_str).filter(|b| !b.is_empty()) {
            return Some(branch.to_string());
        }
        let head = crate::worktrees::git(folder, &["rev-parse", "--abbrev-ref", "HEAD"], None);
        (head.ok && !head.out().is_empty() && head.out() != "HEAD").then(|| head.out().to_string())
    }

    /// Until the thread's turn ends, it waits on the operator, or
    /// the budget runs out. [after_send] gives a turn that has not begun yet
    /// a grace to begin; with [marker] (the sent message, and how many lines
    /// held it before), the turn is the one that answers that line.
    async fn wait(
        client: &AsyncClient,
        c: &Call,
        host: &Host,
        id: &str,
        budget_ms: i64,
        after_send: bool,
        marker: Option<(String, usize)>,
    ) -> Answer {
        let mut answer = Self::wait_turn(client, c, host, id, budget_ms, after_send, marker).await;
        // A settled wait says where the thread stands, with what its turn changed.
        if answer.status != "timeout" && answer.data.contains_key("threadStatus") {
            let row = with_changed_files(host, Value::Object(std::mem::take(&mut answer.data))).await;
            answer.text = format!("{}\n\n{}", answer.text.trim_end(), status_line(&row));
            answer.data = row.as_object().cloned().unwrap_or_default();
        }
        answer
    }

    async fn wait_turn(
        client: &AsyncClient,
        c: &Call,
        host: &Host,
        id: &str,
        budget_ms: i64,
        after_send: bool,
        marker: Option<(String, usize)>,
    ) -> Answer {
        let deadline = now_ms() + budget_ms.max(0);
        let grace_ends = now_ms() + if after_send { 20_000 } else { 0 };
        let mut begun = !after_send;
        loop {
            // The record and the chat are read again each time round, for
            // its state and its row.
            // A read the engine did not answer is tried again, never taken as the thread gone.
            let Some((threads, working)) = Self::threads_read(client, &host.dir).await else {
                if now_ms() >= deadline {
                    let again = c.wait_hint(id);
                    return Answer::of("timeout", format!("The thread could not be read just now. Wait again with {again}."), json!({"id": id}));
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
                continue;
            };
            let Some(r) = threads.into_iter().find(|r| text(r, "id") == id) else {
                return Answer::error("notFound", format!("Thread {id} is gone: it was closed or its workspace was."));
            };
            let h = Host {
                dir: host.dir.clone(),
                id: host.id.clone(),
                name: host.name.clone(),
                folders: Vec::new(),
                root: String::new(),
                threads: Vec::new(),
                working,
            };
            let chat = Self::chat(client, &h.dir, id, 200).await;
            let facts = Facts::of(&chat);
            let state = Self::state_of(&h, &r, &facts);
            let lines = lines_of(&chat);
            let at = marker.as_ref().map(|(m, seen)| {
                let hits: Vec<usize> = (0..lines.len()).filter(|&i| to_agent(&lines[i]) && flat(&lines[i].text).contains(m)).collect();
                if hits.len() > *seen {
                    hits.last().copied()
                } else {
                    None
                }
            });
            let taken = at.is_none_or(|a| a.is_some());
            let start = match at.flatten() {
                Some(i) => i as i64,
                None => lines.iter().rposition(to_agent).map_or(-1, |i| i as i64),
            };
            let turn = &lines[(start + 1) as usize..];
            let answered = turn.iter().any(|l| matches!(l.role, "agent" | "error" | "stopped"));
            // What the agent said in the turn, else its error;
            // with no message to answer, its last words.
            let reply = || {
                let said: Vec<&str> = turn.iter().filter(|l| l.role == "agent").map(|l| l.text.as_str()).collect();
                if !said.is_empty() {
                    return said.join("\n\n");
                }
                if let Some(error) = turn.iter().rev().find(|l| l.role == "error") {
                    return error.text.clone();
                }
                if marker.is_some() {
                    return String::new();
                }
                lines.iter().rev().find(|l| l.role == "agent").map(|l| l.text.clone()).unwrap_or_default()
            };
            // The row, with what the turn left.
            let ended = |status: &'static str, body: String, reply: String| {
                let mut row = Self::row(&h, &r, &facts);
                row["reply"] = reply.into();
                row["pending"] = facts.pending.clone().into();
                if let Some(needs) = r.get("needsYou").and_then(Value::as_str) {
                    row["needsYou"] = needs.into();
                }
                Answer::of(status, body, row)
            };
            if state == "waitingOnYou" {
                let tell = if c.cli { "" } else { "\nTell the operator; do not answer for them." };
                let what = match facts.pending.first() {
                    Some(q) => text(q, "question"),
                    None => r.get("needsYou").and_then(Value::as_str).unwrap_or("it needs them in CommandSlate").to_string(),
                };
                return ended("waiting", format!("The thread is waiting on the operator: {what}{tell}"), reply());
            }
            if !taken {
                // Still queued behind the current turn, or held while it launches.
            } else if state == "running" || state == "preparing" {
                begun = true;
            } else if begun || (marker.is_some() && answered) || now_ms() >= grace_ends {
                let failed = state == "failed" || turn.iter().any(|l| l.role == "stopped");
                let reply = reply();
                let body = match (failed, reply.is_empty()) {
                    (true, true) => "The turn failed or was stopped.".to_string(),
                    (false, true) => "The turn is done.".to_string(),
                    _ => reply.clone(),
                };
                return ended(if failed { "failed" } else { "ok" }, body, reply);
            }
            if now_ms() >= deadline {
                let (again, after) = (c.wait_hint(id), c.read_hint(id));
                let mut row = Self::row(&h, &r, &facts);
                row["queued"] = (!taken).into();
                return Answer::of(
                    "timeout",
                    if taken {
                        format!("The thread is still {}. Wait again with {again}.", Self::state_label(state))
                    } else {
                        format!(
                            "The message is still queued behind the thread's current turn. {again} waits out that turn; the reply to yours comes in the one after, so read it with {after} once that has run too."
                        )
                    },
                    row,
                );
            }
            tokio::time::sleep(Duration::from_millis(500)).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_may_read_but_not_change_a_thread() {
        for (_, command, write) in VERBS {
            let refused = refusal("read", write);
            assert_eq!(refused.is_some(), write, "{command}");
            assert!(refusal("ask", write).is_none() && refusal("full", write).is_none());
        }
        assert!(refusal("read", true).unwrap().starts_with("This agent is approved as Read only,"));
        // The loop's verbs: read may learn projects, read the team and watch,
        // but asking a teammate (a turn) is a change.
        let write_of = |tool: &str| VERBS.iter().find(|(t, _, _)| *t == tool).map(|(_, _, w)| *w).unwrap();
        for tool in ["cs_project_read", "cs_team_list", "cs_team_read", "cs_watch"] {
            assert!(refusal("read", write_of(tool)).is_none(), "{tool}");
        }
        for tool in ["cs_team_ask", "cs_thread_start", "cs_thread_send", "cs_thread_stop"] {
            assert!(refusal("read", write_of(tool)).unwrap().contains("ask a teammate"), "{tool}");
            assert!(refusal("ask", write_of(tool)).is_none(), "{tool}");
        }
    }

    #[test]
    fn an_outside_caller_works_only_where_it_names_an_absolute_folder() {
        let caller = |cwd: &str| {
            Call::outside(Caller { id: "a1".into(), name: "Codex".into(), level: "read" }, json!({"cwd": cwd}).as_object().unwrap().clone())
        };
        assert_eq!(caller("relative/path").cwd, "");
        let root = if cfg!(windows) { "C:\\work" } else { "/work" };
        let at = caller(&format!("{root}{0}a{0}..{0}b", std::path::MAIN_SEPARATOR));
        assert_eq!(at.cwd, Path::new(root).join("b").to_string_lossy());
        assert!(!at.cli);
        assert_eq!(at.wait_hint("t-1"), "cs_thread_wait");
    }

    fn host(working: &[&str]) -> Host {
        Host {
            dir: "/ws".into(),
            id: "ws".into(),
            name: "Work".into(),
            folders: Vec::new(),
            root: String::new(),
            threads: Vec::new(),
            working: working.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn chat(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn a_rows_state_reads_as_the_apps_state_of() {
        let r = json!({"id": "t-1"});
        let state = |h: &Host, r: &Value, c: Value| Verbs::state_of(h, r, &Facts::of(&chat(c)));
        let live = json!({"provider": "claude", "live": true, "messages": []});
        assert_eq!(state(&host(&[]), &json!({"id": "t-1", "preparing": {"stage": "cut"}}), live.clone()), "preparing");
        assert_eq!(state(&host(&[]), &json!({"id": "t-1", "needsYou": "a key"}), live.clone()), "waitingOnYou");
        let asking = json!({"provider": "claude", "live": true, "question": {"question": "Which?", "options": [{"label": "A"}]}});
        assert_eq!(state(&host(&[]), &r, asking.clone()), "waitingOnYou");
        assert_eq!(state(&host(&["t-1"]), &r, live.clone()), "running");
        let failed = json!({"provider": "claude", "live": true, "messages": [{"kind": "user", "text": "go"}, {"kind": "error", "text": "boom"}]});
        assert_eq!(state(&host(&[]), &r, failed), "failed");
        let talked = json!([{"kind": "user", "text": "go"}, {"kind": "assistant", "text": "done"}]);
        assert_eq!(state(&host(&[]), &r, json!({"provider": "claude", "live": false, "messages": talked})), "dormant");
        assert_eq!(state(&host(&[]), &r, json!({"provider": "claude", "live": false})), "idle");
        assert_eq!(state(&host(&[]), &r, json!({"provider": "grok", "live": false, "messages": talked})), "idle");
        assert_eq!(state(&host(&[]), &r, live), "idle");
        let watching = json!({"provider": "claude", "live": true, "watching": {"count": 1, "label": "deploy log", "since": 1}});
        assert_eq!(state(&host(&[]), &r, watching), "running");
        let pending = pending_of(&chat(asking));
        assert_eq!(pending[0]["options"], json!([{"label": "A"}]));
        assert_eq!(pending[0]["kind"], "question");
    }

    #[test]
    fn a_watching_thread_reports_working_until_something_waits_on_the_operator() {
        let watch = json!({"count": 2, "label": "deploy log", "since": 1});
        let watching = Facts::of(&chat(json!({"provider": "claude", "live": true, "watching": watch})));
        // Finished before it left the monitor running: the watch still reads as working.
        let finished = json!({"id": "t-1", "finished": "shipped"});
        assert_eq!(thread_status(&finished, false, &watching), ("working", Some("Watching deploy log".to_string())));
        assert_eq!(thread_status(&json!({"id": "t-1"}), false, &watching).0, "working");
        // What waits on the operator wins over the watch.
        let asked = json!({"id": "t-1", "needsYou": "a key"});
        assert_eq!(thread_status(&asked, false, &watching), ("needs_operator", Some("a key".to_string())));
        let asking = Facts::of(&chat(json!({"live": true, "watching": watch, "question": {"question": "Which?"}})));
        assert_eq!(thread_status(&json!({"id": "t-1"}), false, &asking).0, "needs_operator");
        // Sub-agents left at work are the thread working too.
        let agents = json!({"live": true, "watching": {"count": 1, "agents": 1, "label": "Review the diff", "since": 1}});
        assert_eq!(thread_status(&finished, false, &Facts::of(&chat(agents))), ("working", Some("1 sub-agent working: Review the diff".to_string())));
        // No watch: as before.
        let quiet = Facts::of(&chat(json!({"provider": "claude", "live": true})));
        assert_eq!(thread_status(&finished, false, &quiet), ("finished", Some("shipped".to_string())));
    }

    #[test]
    fn a_task_is_tried_on_two_to_four_distinct_models_each_on_a_branch_of_its_own() {
        let named = |all: &[&str]| attempt_picks(&all.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(
            named(&["claude:opus", "Codex/gpt-5.5", "grok"]).unwrap(),
            vec![("claude".into(), Some("opus".into())), ("codex".into(), Some("gpt-5.5".into())), ("grok".into(), None)]
        );
        // One provider on two of its models is two attempts.
        assert!(named(&["claude:opus", "claude:sonnet"]).is_ok());
        assert!(named(&["claude:opus"]).is_err());
        assert!(named(&["claude:opus", "codex", "grok", "antigravity", "claude:sonnet"]).is_err());
        assert!(named(&["claude:opus", "claude:opus"]).unwrap_err().contains("twice"));
        assert!(named(&[":opus", "codex"]).unwrap_err().contains("no provider"));

        let branches = [
            attempt_branch("feature/dark-mode", "claude", Some("opus")),
            attempt_branch("feature/dark-mode", "codex", Some("gpt-5.5")),
            attempt_branch("feature/dark-mode", "claude", Some("sonnet")),
            attempt_branch("feature/dark-mode/", "grok", None),
        ];
        assert_eq!(branches[0], "feature/dark-mode-claude-opus");
        assert_eq!(branches[3], "feature/dark-mode-grok");
        let distinct: std::collections::HashSet<_> = branches.iter().collect();
        assert_eq!(distinct.len(), branches.len(), "{branches:?}");
    }

    #[test]
    fn options_and_repos_read_both_doors() {
        let mcp = Call::outside(
            Caller { id: "a2".into(), name: "x".into(), level: "full" },
            json!({"options": {"worktree": "off"}, "repo": ["a", " b "], "wait": "true"}).as_object().unwrap().clone(),
        );
        assert_eq!(mcp.option("worktree").as_deref(), Some("off"));
        assert_eq!(mcp.strings("repo"), vec!["a", "b"]);
        assert!(mcp.flag("wait"));
        let cli = Call {
            args: json!({"option": ["first-turn=discuss"], "repo": "a, b"}).as_object().unwrap().clone(),
            cwd: String::new(),
            cli: true,
            name: "slatectl".into(),
            level: "full",
            from_thread: None,
            agent_id: String::new(),
            builder: None,
            attempt_group: None,
        };
        assert_eq!(cli.option("first-turn").as_deref(), Some("discuss"));
        assert_eq!(cli.strings("repo"), vec!["a", "b"]);
    }

    fn twin(id: &str, coordinator: &str, subs: [&str; 2]) -> Host {
        let wt = |t: &str| json!([{"folder": "/repos/command-slate", "path": format!("/wt/cs-{t}")}]);
        Host {
            dir: format!("/data/workspaces/{id}"),
            id: id.into(),
            name: "CommandSlate".into(),
            folders: vec!["/repos/command-slate".into()],
            root: "/repos".into(),
            threads: vec![
                json!({"id": coordinator, "title": "Lead", "coordinator": true, "worktrees": wt(coordinator)}),
                json!({"id": subs[0], "title": "Sub A", "parentId": coordinator, "worktrees": wt(subs[0])}),
                json!({"id": subs[1], "title": "Sub B", "parentId": coordinator, "worktrees": wt(subs[1])}),
            ],
            working: Vec::new(),
        }
    }

    fn from(thread: Option<&str>, cwd: &str, args: Value) -> Call {
        Call {
            args: args.as_object().unwrap().clone(),
            cwd: cwd.into(),
            cli: true,
            name: "slatectl".into(),
            level: "full",
            from_thread: thread.map(String::from),
            agent_id: String::new(),
            builder: None,
            attempt_group: None,
        }
    }

    #[test]
    fn a_builders_message_is_marked_as_its_own_never_the_operators() {
        let hosts = [twin("w-1", "t-lead", ["t-a", "t-b"])];
        let lead = &hosts[0].threads[0];
        let c = Call::builder("Bo", json!({"id": "t-lead", "message": "Split the API out"}).as_object().unwrap().clone());
        let (prefix, from_operator) = Verbs::sender(&hosts, &hosts[0], lead, &c);
        assert!(!from_operator && !c.cli);
        assert!(prefix.starts_with("[Message from Bo, the builder teammate") && prefix.contains("sub-threads"), "{prefix}");
    }

    fn twins() -> [Host; 2] {
        [twin("cs-1", "t-c1", ["t-a1", "t-b1"]), twin("cs-2", "t-c2", ["t-a2", "t-b2"])]
    }

    fn refused<T>(r: Result<T, Answer>) -> Answer {
        r.err().expect("refused")
    }

    /// Sub-threads never nest, a thread the operator made a coordinator
    /// mid-thread (setCoordinator) included: its sub-thread can neither be
    /// made a coordinator nor take a sub-thread of its own.
    #[test]
    fn a_converted_coordinators_sub_thread_takes_no_sub_threads() {
        let dir = std::env::temp_dir().join(format!("cs-engine-converted-nesting-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        threads::seed_threads(
            &dir,
            r#"[{"id":"t-lead","title":"Lead","dir":"t-lead"},{"id":"t-sub","title":"Sub","dir":"t-sub","parentId":"t-lead"}]"#,
        );
        threads::set_coordinator(&dir, "t-lead").unwrap();
        assert!(threads::set_coordinator(&dir, "t-sub").unwrap_err().1.contains("sub-thread"));
        let mut h = host(&[]);
        h.threads = threads::read_threads(&dir).unwrap();
        let hosts = [h];
        let call = from(Some("t-sub"), "", json!({}));
        let no = refused(Verbs::find_parent(&hosts, &call, "t-sub"));
        assert_eq!(no.status, "invalid");
        assert!(no.text.contains("sub-threads do not nest"), "{}", no.text);
        assert_eq!(refused(Verbs::find_parent(&hosts, &call, ".")).status, "invalid");
        let (_, lead) = Verbs::find_parent(&hosts, &from(Some("t-lead"), "", json!({})), ".").ok().unwrap();
        assert_eq!(lead["coordinator"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_projectless_coordinators_repo_goes_to_its_sub_threads() {
        let mut h = twin("home", "t-lead", ["t-a", "t-b"]);
        h.folders.clear();
        let lead = json!({"id": "t-lead", "folders": ["/repos/command-slate"],
                          "worktrees": [{"folder": "/repos/command-slate", "branch": "feature/lead"}]});
        assert_eq!(Verbs::parent_repos(&lead), ["command-slate"]);
        assert_eq!(Verbs::parent_branch(&h, &lead, "command-slate").as_deref(), Some("feature/lead"));
        let named = from(None, "", json!({"repo": "command-slate"}));
        assert_eq!(Verbs::start_repos(&h, &named, Some(&lead)).ok().unwrap(), ["command-slate"]);
        assert_eq!(refused(Verbs::start_repos(&h, &from(None, "", json!({"repo": "other"})), Some(&lead))).status, "invalid");
        assert_eq!(refused(Verbs::start_repos(&h, &named, None)).status, "invalid", "only its sub-threads reach it");
    }

    /// Two workspaces with one name and the same repo, each with a
    /// coordinator and two sub-threads whose titles match the other's.
    #[test]
    fn a_send_reaches_the_thread_its_id_names_and_only_that() {
        let hosts = twins();
        for (h, r) in hosts.iter().flat_map(|h| h.threads.iter().map(move |r| (h, r))) {
            let id = text(r, "id");
            let (to_h, to_r) = Verbs::addressed_thread(&hosts, &from(Some("t-c1"), "/wt/cs-t-c1", json!({"id": id}))).ok().unwrap();
            assert_eq!((to_h.dir.as_str(), text(to_r, "id")), (h.dir.as_str(), id));
        }
        // Neither a title nor the caller's folder addresses a message.
        for named in ["Sub A", "sub a", ".", "t-a"] {
            let no = refused(Verbs::addressed_thread(&hosts, &from(Some("t-a1"), "/wt/cs-t-a1", json!({"id": named}))));
            assert_eq!(no.status, "notFound", "{named}");
        }
        let hinted = refused(Verbs::addressed_thread(&hosts, &from(None, "", json!({"id": "Sub A"}))));
        assert!(hinted.text.contains("t-a1 in CommandSlate (cs-1), t-a2 in CommandSlate (cs-2)"), "{}", hinted.text);
    }

    #[test]
    fn an_id_two_open_workspaces_hold_is_refused() {
        let hosts = [twin("cs-1", "t-c1", ["t-a1", "t-b1"]), twin("cs-copy", "t-c1", ["t-a1", "t-b1"])];
        let call = from(None, "", json!({"id": "t-a1"}));
        let no = refused(Verbs::addressed_thread(&hosts, &call));
        assert!(no.text.contains("CommandSlate (cs-1), CommandSlate (cs-copy)"), "{}", no.text);
        assert_eq!(refused(Verbs::find_thread(&hosts, &call)).status, "invalid");
        assert_eq!(refused(Verbs::find_parent(&hosts, &call, "t-c1")).status, "invalid");
    }

    #[test]
    fn a_folder_two_workspaces_link_names_neither() {
        let hosts = twins();
        let at = |thread: Option<&str>, cwd: &str| Verbs::workspace(&hosts, ".", &from(thread, cwd, json!({}))).map(|h| h.id.clone());
        let no = refused(at(None, "/repos/command-slate/rust"));
        assert!(no.text.contains("2 open workspaces: CommandSlate (cs-1), CommandSlate (cs-2)"), "{}", no.text);
        // The calling thread's workspace settles it, and a worktree is one workspace's.
        assert_eq!(at(Some("t-c2"), "/repos/command-slate").ok().unwrap(), "cs-2");
        assert_eq!(at(None, "/wt/cs-t-b2/src").ok().unwrap(), "cs-2");
        assert_eq!(at(Some("t-c1"), "/wt/cs-t-b2").ok().unwrap(), "cs-2");
        let named = refused(Verbs::workspace(&hosts, "CommandSlate", &from(None, "", json!({}))));
        assert!(named.text.contains("Name one by its id: cs-1, cs-2"), "{}", named.text);
    }

    #[test]
    fn a_message_says_who_sent_it() {
        let hosts = twins();
        let sender = |caller: Option<&str>, host: usize, target: usize| {
            Verbs::sender(&hosts, &hosts[host], &hosts[host].threads[target], &from(caller, "", json!({}))).0
        };
        let as_sender = |caller: Option<&str>, host: usize, target: usize| {
            Verbs::sender(&hosts, &hosts[host], &hosts[host].threads[target], &from(caller, "", json!({}))).1
        };
        assert_eq!(sender(Some("t-c1"), 0, 1), "[Message from your orchestrator \"Lead\" (t-c1)]");
        assert_eq!(sender(Some("t-b1"), 0, 0), "[Report from sub-thread \"Sub B\" (t-b1)]");
        // Another workspace's coordinator, or a sibling, is neither team nor the operator.
        assert_eq!(sender(Some("t-c2"), 0, 1), "[Message from thread \"Lead\" (t-c2)]");
        assert_eq!(sender(Some("t-a1"), 0, 2), "[Message from thread \"Sub A\" (t-a1)]");
        assert!(!as_sender(Some("t-c2"), 0, 1));
        assert_eq!(sender(None, 0, 1), OPERATOR_PREFIX);
        assert!(as_sender(None, 0, 1));
    }

    #[test]
    fn a_short_report_goes_to_the_coordinator_as_written() {
        assert_eq!(report_summary("Done. Branch feature/x. cargo test passes.", "t-a1"), None);
        assert_eq!(report_summary("Done\nbranch x\nbuild ok\ntests ok\nnothing else", "t-a1"), None);
    }

    #[test]
    fn a_long_report_is_capped_keeping_its_outcome_lines() {
        let mut report = String::from("Done: the card ships.\nBranch: feature/card\nChanged the engine and the chat.\n");
        for n in 0..30 {
            report.push_str(&format!("- detail {n} about a file\n"));
        }
        report.push_str("Build and tests pass: cargo test, npm test.\n");
        let summary = report_summary(&report, "t-a1").expect("capped");
        let lines: Vec<&str> = summary.lines().collect();
        assert_eq!(lines.len(), 5, "four kept lines and the note: {summary}");
        assert_eq!(lines[0], "Done: the card ships.");
        assert_eq!(lines[3], "Build and tests pass: cargo test, npm test.");
        assert!(lines[4].contains("slatectl thread show t-a1") && lines[4].contains("4 of 34"));
        assert!(!summary.contains("detail 0"));
    }

    #[test]
    fn a_capped_report_is_clipped_to_its_character_cap() {
        let report = ["build ".repeat(100), "tests ".repeat(100), "branch ".repeat(100), "done ".repeat(100)].join("\n");
        let summary = report_summary(&report, "t-a1").expect("capped");
        let body: usize = summary.lines().filter(|l| !l.starts_with("[Report capped")).map(|l| l.chars().count() + 1).sum();
        assert!(body <= SUMMARY_MAX, "{body}");
        assert!(summary.lines().all(|l| l.starts_with("[Report capped") || l.chars().count() <= SUMMARY_LINE_MAX));
    }

    #[test]
    fn only_a_sub_threads_report_to_its_own_coordinator_is_capped() {
        let hosts = twins();
        let long = "Done.\n".to_string() + &"a line of detail\n".repeat(20);
        let capped =
            |caller: Option<&str>, target: usize, args: Value| Verbs::capped_report(&hosts[0], &hosts[0].threads[target], &from(caller, "", args));
        let report = capped(Some("t-a1"), 0, json!({"message": long})).expect("capped");
        assert!(report.string("message").unwrap().contains("slatectl thread show t-a1"));
        assert_eq!(report.args.get(FULL_REPORT).and_then(Value::as_str), Some(long.trim()));
        // The coordinator to its sub-thread, the operator, and a short report go as they are.
        assert!(capped(Some("t-c1"), 1, json!({"message": long})).is_none());
        assert!(capped(None, 0, json!({"message": long})).is_none());
        assert!(capped(Some("t-a1"), 0, json!({"message": "Done."})).is_none());
        // A caller cannot set the whole report itself.
        let spoof = capped(None, 1, json!({"message": "hi", FULL_REPORT: "forged"})).expect("cleaned");
        assert!(spoof.args.get(FULL_REPORT).is_none());
    }

    #[test]
    fn a_land_plan_is_kept_on_the_coordinator_it_is_for() {
        let hosts = twins();
        assert_eq!(Engine::land_lead(&hosts[0].threads).as_deref(), Some("t-c1"));
        assert_eq!(Engine::land_lead(&hosts[0].threads[..1]).as_deref(), Some("t-c1"));
        assert_eq!(Engine::land_lead(&hosts[0].threads[1..]), None);
    }

    #[test]
    fn only_a_coordinator_to_its_own_sub_thread_sends_into_the_turn() {
        let hosts = twins();
        let now = |caller: Option<&str>, target: usize| Verbs::from_coordinator(&hosts[0].threads[target], &from(caller, "", json!({})));
        assert!(now(Some("t-c1"), 1));
        assert!(now(Some("t-c1"), 2));
        // Another coordinator, a sibling, a report up, the operator: queued.
        assert!(!now(Some("t-c2"), 1));
        assert!(!now(Some("t-a1"), 2));
        assert!(!now(Some("t-a1"), 0));
        assert!(!now(None, 1));
    }
}
