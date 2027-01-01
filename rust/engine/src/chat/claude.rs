// Claude's `--output-format stream-json` lines into `ChatEvent`s. A malformed line yields nothing.

use std::collections::HashSet;
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{json, Map, Value};

use super::event::{ChatEvent, McpServerReport, Object, SubAgentPhase, WorkflowRunStatus, WorkflowRunUpdate};
use super::{
    dart_num_string, dart_trim, looks_like_auth_required, looks_like_session_not_found, non_empty, num_to_int, slash, str_of, usage_limit, workflow,
};

/// The id prefix of the board's `initialize` request, to tell its answer apart.
pub const INITIALIZE_REQUEST_PREFIX: &str = "cs-init-";

/// Line types whose `parent_tool_use_id` is not sub-agent parentage.
const NOT_SUB_AGENT_PARENTAGE: [&str; 1] = ["tool_progress"];

/// The bounds on the shell and pending-line maps, oldest dropped first.
const TASK_MAP_CAP: usize = 128;

/// What one chat's lines say about its agents, shells,
/// workflows and context, carried from line to line.
#[derive(Default)]
pub struct TaskTracker {
    context_tokens: Option<i64>,
    cache_ttl_seconds: Option<i64>,
    agents: HashSet<String>,
    background: HashSet<String>,
    /// Agents whose `task_started` said `is_backgrounded: false`: the parent
    /// waits on the call, so their `completed` is final, never a pause.
    foreground: HashSet<String>,
    /// Forked commands' agents whose step no ending has closed yet.
    open_forks: HashSet<String>,
    tool_by_task: IndexMap<String, String>,
    pending_by_task: IndexMap<String, Object>,
    shell_by_task: IndexMap<String, String>,
    workflows: HashSet<String>,
    workflow_by_task: IndexMap<String, String>,
}

impl TaskTracker {
    pub fn new() -> Self {
        Self::default()
    }

    fn with_context(&mut self, obj: &Object, events: Vec<ChatEvent>) -> Vec<ChatEvent> {
        let mine = non_empty(obj.get("parent_tool_use_id")).is_none();
        let kind = str_of(obj.get("type"));
        if kind == Some("assistant") && mine {
            let usage = obj.get("message").and_then(Value::as_object).and_then(|m| m.get("usage")).and_then(Value::as_object);
            if let Some(usage) = usage {
                let mut total = 0i64;
                for key in ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"] {
                    if let Some(v) = num_to_int(usage.get(key).filter(|v| v.is_number())) {
                        total += v;
                    }
                }
                if total > 0 {
                    self.context_tokens = Some(total);
                }
                if let Some(creation) = usage.get("cache_creation").and_then(Value::as_object) {
                    let positive = |k: &str| creation.get(k).and_then(Value::as_f64).is_some_and(|n| n > 0.0);
                    if positive("ephemeral_1h_input_tokens") {
                        self.cache_ttl_seconds = Some(3600);
                    } else if positive("ephemeral_5m_input_tokens") {
                        self.cache_ttl_seconds = Some(300);
                    }
                }
            }
            return events;
        }
        if kind != Some("result") {
            return events;
        }
        let mut window: Option<i64> = None;
        if let Some(models) = obj.get("modelUsage").and_then(Value::as_object) {
            for m in models.values() {
                let w = m.as_object().and_then(|m| m.get("contextWindow"));
                if let Some(w) = w.and_then(Value::as_f64) {
                    if window.is_none_or(|cur| w > cur as f64) {
                        window = Some(w.trunc() as i64);
                    }
                }
            }
        }
        let (Some(window), Some(used)) = (window, self.context_tokens) else {
            return events;
        };
        events
            .into_iter()
            .map(|e| match e {
                ChatEvent::TurnComplete { usage } => {
                    let mut usage = usage.unwrap_or_default();
                    usage.insert("context_tokens".into(), json!(used));
                    usage.insert("context_window".into(), json!(window));
                    if let Some(ttl) = self.cache_ttl_seconds {
                        usage.insert("cache_ttl_seconds".into(), json!(ttl));
                    }
                    ChatEvent::TurnComplete { usage: Some(usage) }
                }
                other => other,
            })
            .collect()
    }

    /// The line's own events with the agent, shell
    /// and workflow news the tracker reads from it.
    fn map(&mut self, obj: &Object, events: Vec<ChatEvent>) -> Vec<ChatEvent> {
        let mut out = Vec::new();
        let tool_metadata = obj.get("tool_use_result").filter(|v| !v.is_null()).or_else(|| obj.get("toolUseResult")).filter(|v| !v.is_null());
        let single_result = events.iter().filter(|e| matches!(e, ChatEvent::ToolResult { .. })).count() == 1;
        for event in events {
            if let ChatEvent::ToolUseStarted { id, name, .. } = &event {
                if workflow::is_workflow_tool_name(name) {
                    self.workflows.insert(id.clone());
                }
            }
            if let ChatEvent::ToolResult { id, .. } = &event {
                if self.workflows.contains(id) {
                    let launched = self.workflow_launched(&event, if single_result { tool_metadata } else { None });
                    out.push(event);
                    out.push(launched);
                    continue;
                }
            }
            if let ChatEvent::ToolUseStarted { id, name, args } = &event {
                let lower = name.to_lowercase();
                if lower == "agent" || lower == "task" {
                    self.agents.insert(id.clone());
                    if args.get("run_in_background") == Some(&Value::Bool(true)) {
                        self.background.insert(id.clone());
                    }
                }
            }
            if let ChatEvent::ToolResult { id, .. } = &event {
                let launched = tool_metadata
                    .and_then(Value::as_object)
                    .filter(|m| m.get("status").and_then(Value::as_str) == Some("async_launched"))
                    .and_then(|m| non_empty(m.get("agentId")));
                if let (true, true, Some(task)) = (single_result, self.agents.contains(id), launched) {
                    self.background.insert(id.clone());
                    self.foreground.remove(id);
                    self.tool_by_task.insert(task.to_string(), id.clone());
                    out.push(lifecycle(id, task, SubAgentPhase::Working, true, ""));
                }
            }
            match event {
                ChatEvent::ToolResult { id, result, is_error, patch, tool_use_result, .. } if self.background.contains(&id) => {
                    if is_error {
                        for (task, tool) in &self.tool_by_task {
                            if *tool == id {
                                out.push(lifecycle(&id, task, SubAgentPhase::Failed, false, &result));
                            }
                        }
                    }
                    out.push(ChatEvent::ToolResult { id, result, is_error, completes_sub_agent: is_error, patch, tool_use_result });
                }
                other => out.push(other),
            }
        }
        if str_of(obj.get("type")) != Some("system") {
            let tasks: Vec<String> = self.pending_by_task.keys().cloned().collect();
            for task in tasks {
                let tool = self.pending_by_task[&task].get("tool_use_id").and_then(Value::as_str).map(str::to_string);
                if let Some(tool) = tool.filter(|t| self.agents.contains(t)) {
                    self.tool_by_task.insert(task.clone(), tool);
                }
                if self.tool_by_task.contains_key(&task) {
                    let pending = self.pending_by_task.shift_remove(&task).unwrap();
                    let more = self.map(&pending, Vec::new());
                    out.extend(more);
                }
            }
            return out;
        }
        let subtype = str_of(obj.get("subtype"));
        if !matches!(subtype, Some("task_started" | "task_progress" | "task_notification" | "task_updated")) {
            return out;
        }
        let subtype = subtype.unwrap();
        let Some(task) = non_empty(obj.get("task_id")).map(str::to_string) else {
            return out;
        };
        let tool = str_of(obj.get("tool_use_id")).map(str::to_string);
        let workflow = self.workflow_by_task.get(&task).cloned().or_else(|| tool.clone().filter(|t| self.workflows.contains(t)));
        if let Some(workflow) = workflow {
            self.workflow_by_task.insert(task.clone(), workflow.clone());
            if let Some(update) = workflow_task_line(&workflow, &task, obj) {
                out.push(update);
            }
            return out;
        }
        if str_of(obj.get("task_type")) == Some("local_workflow") {
            return out;
        }
        // A slash command run in a fork (`/code-review`) starts an agent no
        // tool call asked for: the line itself stands in for the call. Its
        // description is the command as typed, which tells it from an agent
        // whose call has not been read yet.
        if subtype == "task_started"
            && tool.is_none()
            && !self.tool_by_task.contains_key(&task)
            && str_of(obj.get("task_type")) == Some("local_agent")
            && str_of(obj.get("description")).is_some_and(|d| d.starts_with('/'))
        {
            let id = forked_id(&task);
            self.agents.insert(id.clone());
            self.open_forks.insert(id.clone());
            self.tool_by_task.insert(task.clone(), id.clone());
            out.push(ChatEvent::ToolUseStarted { id, name: "Agent".into(), args: forked_args(&task, obj) });
        }
        if let Some(t) = tool.as_ref().filter(|t| self.agents.contains(*t)) {
            self.tool_by_task.insert(task.clone(), t.clone());
        }
        let id = self.tool_by_task.get(&task).cloned();
        let kind = str_of(obj.get("task_type"));
        if let (None, "task_started", Some(tool), Some(kind)) = (&id, subtype, &tool, kind) {
            if kind.contains("bash") || kind.contains("shell") || kind.contains("monitor") {
                if self.shell_by_task.len() >= TASK_MAP_CAP {
                    self.shell_by_task.shift_remove_index(0);
                }
                self.shell_by_task.insert(task.clone(), tool.clone());
                out.push(ChatEvent::ShellTaskStarted { id: tool.clone(), task: task.clone() });
                return out;
            }
        }
        let shell = self.shell_by_task.get(&task).cloned();
        if let (None, Some(shell)) = (&id, shell) {
            if subtype != "task_notification" || !terminal_task(obj) {
                return out;
            }
            self.shell_by_task.shift_remove(&task);
            static EXIT: OnceLock<Regex> = OnceLock::new();
            let exit = EXIT.get_or_init(|| Regex::new(r"exit code (-?\d+)").unwrap());
            let code = str_of(obj.get("summary")).and_then(|s| exit.captures(s)).and_then(|m| m[1].parse::<i64>().ok());
            out.push(ChatEvent::ShellTaskEnded { id: shell, status: str_of(obj.get("status")).unwrap_or("").to_string(), exit_code: code });
            return out;
        }
        let Some(id) = id else {
            if subtype == "task_updated" || subtype == "task_notification" {
                if !self.pending_by_task.contains_key(&task) && self.pending_by_task.len() >= TASK_MAP_CAP {
                    self.pending_by_task.shift_remove_index(0);
                }
                let keep_previous = self.pending_by_task.get(&task).is_some_and(terminal_task);
                if !keep_previous {
                    self.pending_by_task.insert(task.clone(), obj.clone());
                }
            }
            return out;
        };
        // Started in the foreground, and not sent to the background by its call: its
        // `completed` is the end of it, as its result is already the parent's. A later
        // line saying it was backgrounded takes that back.
        match obj.get("is_backgrounded").and_then(Value::as_bool) {
            Some(false) if subtype == "task_started" && !self.background.contains(&id) => {
                self.foreground.insert(id.clone());
            }
            Some(true) => {
                self.foreground.remove(&id);
            }
            _ => {}
        }
        self.background.insert(id.clone());
        let status = if subtype == "task_updated" {
            match obj.get("patch").and_then(Value::as_object) {
                Some(patch) => patch.get("status"),
                None => obj.get("status"),
            }
        } else {
            obj.get("status")
        };
        let forked = id.starts_with(FORKED_PREFIX);
        let phase = match status.and_then(Value::as_str) {
            // A background agent's completed run may be woken again; a foreground one's
            // may not, and nor may a fork's, whose command is over with it.
            Some("completed") if forked || self.foreground.contains(&id) => Some(SubAgentPhase::Completed),
            Some("completed") => Some(SubAgentPhase::TurnEnded),
            Some("failed") => Some(SubAgentPhase::Failed),
            Some("stopped" | "killed") => Some(SubAgentPhase::Stopped),
            Some("paused") => Some(SubAgentPhase::TurnEnded),
            Some("pending" | "running") => Some(SubAgentPhase::Working),
            _ => None,
        };
        if phase.is_none() && subtype != "task_started" && subtype != "task_progress" {
            return out;
        }
        let phase = phase.unwrap_or(SubAgentPhase::Working);
        // A fork's summary is its command's name again, not an answer.
        let summary = str_of(obj.get("summary")).filter(|_| !forked).unwrap_or("");
        out.push(lifecycle(&id, &task, phase, subtype == "task_started", summary));
        // No call's result will close a fork's step: its ending does, once,
        // however many lines say it has ended.
        if forked && terminal_task(obj) && self.open_forks.remove(&id) {
            out.push(ChatEvent::ToolResult {
                id: id.clone(),
                result: String::new(),
                is_error: phase == SubAgentPhase::Failed,
                completes_sub_agent: false,
                patch: None,
                tool_use_result: None,
            });
        }
        if let Some(pending) = self.pending_by_task.shift_remove(&task) {
            let more = self.map(&pending, Vec::new());
            out.extend(more);
        }
        out
    }

    /// The run a `Workflow` call's result launched, from its
    /// `tool_use_result`, else the result's own lines.
    fn workflow_launched(&mut self, result: &ChatEvent, meta: Option<&Value>) -> ChatEvent {
        let ChatEvent::ToolResult { id, result: text, is_error, .. } = result else {
            unreachable!("only a tool result launches a workflow");
        };
        let empty = Map::new();
        let fields = meta.and_then(Value::as_object).unwrap_or(&empty);
        let field = |key: &str, line: Option<&str>| -> Option<String> {
            if let Some(v) = str_of(fields.get(key)) {
                let t = dart_trim(v);
                if !t.is_empty() {
                    return Some(t.to_string());
                }
            }
            let line = line?;
            let re = Regex::new(&format!("(?mR)^{line}: (.+)$")).ok()?;
            let found = re.captures(text)?;
            let t = dart_trim(found.get(1)?.as_str());
            (!t.is_empty()).then(|| t.to_string())
        };
        let task = field("taskId", Some("Workflow launched in background. Task ID"));
        let run_id = field("runId", Some("Run ID"));
        let name = field("workflowName", None);
        let summary = field("summary", Some("Summary"));
        let transcript_dir = field("transcriptDir", Some("Transcript dir"));
        if let Some(task) = &task {
            self.workflow_by_task.insert(task.clone(), id.clone());
        }
        let error = non_empty(fields.get("error"));
        let failed = *is_error || error.is_some();
        ChatEvent::WorkflowRunUpdate(WorkflowRunUpdate {
            id: id.clone(),
            task_id: task,
            run_id,
            name,
            summary,
            transcript_dir,
            status: Some(if failed { WorkflowRunStatus::Failed } else { WorkflowRunStatus::Running }),
            detail: failed.then(|| error.unwrap_or(text).to_string()),
            ..Default::default()
        })
    }
}

fn lifecycle(id: &str, run: &str, phase: SubAgentPhase, starts: bool, result: &str) -> ChatEvent {
    ChatEvent::SubAgentLifecycle {
        id: id.to_string(),
        run_id: run.to_string(),
        phase,
        starts_run: starts,
        output_available: true,
        description: String::new(),
        result: result.to_string(),
    }
}

/// What the id of a forked command's agent starts with: the task's id follows.
pub const FORKED_PREFIX: &str = "forked-task-";

/// What Claude Code puts before a forked command's name as the parent of
/// its agent's lines; the same for every run of the command.
const FORKED_PARENT_PREFIX: &str = "forked-command-";

fn forked_id(task: &str) -> String {
    format!("{FORKED_PREFIX}{task}")
}

/// A forked command's `task_started` as the arguments of the `Agent` call it
/// never had; `forked` names its transcript (`forked_agents`).
fn forked_args(task: &str, obj: &Object) -> Object {
    let mut args = Map::new();
    for key in ["description", "subagent_type", "prompt"] {
        if let Some(value) = non_empty(obj.get(key)) {
            args.insert(key.into(), json!(value));
        }
    }
    args.insert("forked".into(), json!({"task": task, "session": str_of(obj.get("session_id")).unwrap_or("")}));
    args
}

/// The agent a line is from: a forked command's by its agent's id, which
/// tells one run of the command from the next, else the line's parent.
fn parent_of(obj: &Object) -> Option<String> {
    let parent = non_empty(obj.get("parent_tool_use_id"))?;
    match non_empty(obj.get("agent_id")) {
        Some(agent) if parent.starts_with(FORKED_PARENT_PREFIX) => Some(forked_id(agent)),
        _ => Some(parent.to_string()),
    }
}

fn terminal_task(obj: &Object) -> bool {
    let status = if str_of(obj.get("subtype")) == Some("task_updated") {
        match obj.get("patch").and_then(Value::as_object) {
            Some(patch) => patch.get("status"),
            None => obj.get("status"),
        }
    } else {
        obj.get("status")
    };
    matches!(status.and_then(Value::as_str), Some("completed" | "failed" | "stopped" | "killed"))
}

/// A run's `task_*` line as an update; None for one that says nothing new.
fn workflow_task_line(id: &str, task: &str, obj: &Object) -> Option<ChatEvent> {
    let text = |v: Option<&Value>| str_of(v).map(dart_trim).filter(|t| !t.is_empty()).map(str::to_string);
    let base = WorkflowRunUpdate { id: id.to_string(), task_id: Some(task.to_string()), ..Default::default() };
    let update = match str_of(obj.get("subtype"))? {
        "task_started" => WorkflowRunUpdate {
            name: text(obj.get("workflow_name")),
            summary: text(obj.get("description")),
            status: Some(WorkflowRunStatus::Running),
            ..base
        },
        "task_progress" => {
            let progress = obj.get("workflow_progress").filter(|v| v.is_array())?;
            let progress = workflow::parse_progress(Some(progress));
            WorkflowRunUpdate {
                summary: text(obj.get("summary")),
                phases: Some(progress.phases),
                agents: Some(progress.agents),
                logs: (!progress.logs.is_empty()).then_some(progress.logs),
                ..base
            }
        }
        "task_notification" => {
            let status = workflow::run_status_of(obj.get("status")).filter(|s| *s != WorkflowRunStatus::Running)?;
            let duration = obj.get("usage").and_then(Value::as_object).and_then(|u| u.get("duration_ms")).filter(|v| v.is_number());
            WorkflowRunUpdate {
                status: Some(status),
                detail: text(obj.get("summary")),
                output_file: text(obj.get("output_file")),
                duration_ms: num_to_int(duration),
                ..base
            }
        }
        "task_updated" => {
            let patch = obj.get("patch").and_then(Value::as_object);
            let status = workflow::run_status_of(patch.and_then(|p| p.get("status"))).filter(|s| *s != WorkflowRunStatus::Running)?;
            WorkflowRunUpdate { status: Some(status), ..base }
        }
        _ => return None,
    };
    Some(ChatEvent::WorkflowRunUpdate(update))
}

/// One stdout line; nothing for a blank,
/// non-JSON or unmapped line.
pub fn parse_line(line: &str, tasks: Option<&mut TaskTracker>) -> Vec<ChatEvent> {
    let trimmed = dart_trim(line);
    if trimmed.is_empty() {
        return Vec::new();
    }
    match serde_json::from_str::<Value>(trimmed) {
        Ok(Value::Object(obj)) => parse_object(&obj, tasks),
        _ => Vec::new(),
    }
}

/// A sub-agent's lines come back wrapped.
pub fn parse_object(obj: &Object, tasks: Option<&mut TaskTracker>) -> Vec<ChatEvent> {
    let own = own_events(obj);
    let events = match tasks {
        Some(t) => {
            let mapped = t.map(obj, own);
            t.with_context(obj, mapped)
        }
        None => own,
    };
    if events.is_empty() {
        return events;
    }
    if str_of(obj.get("type")).is_some_and(|t| NOT_SUB_AGENT_PARENTAGE.contains(&t)) {
        return events;
    }
    let Some(parent) = parent_of(obj) else {
        return events;
    };
    events.into_iter().map(|inner| ChatEvent::SubAgentEvent { parent_tool_use_id: parent.clone(), inner: Box::new(inner) }).collect()
}

/// The local commands that change what a running chat is on: the engine
/// sends them as turns ahead of the operator's (`thread_chat::claude_switch`).
pub const TUNING_COMMANDS: [&str; 2] = ["model", "effort"];

/// Whether [obj] is Claude Code's answer to one of [TUNING_COMMANDS]: the
/// words it printed (`local_command_run`) or the `result` that closes them
/// (`local_command`).
pub fn tuning_reply(obj: &Object) -> bool {
    let ran = obj.get("local_command_run").and_then(|run| run.get("command"));
    str_of(obj.get("local_command").or(ran)).is_some_and(|command| TUNING_COMMANDS.contains(&command))
}

/// [tuning_reply] of a stdout line.
pub fn is_tuning_reply(line: &str) -> bool {
    line.contains("\"local_command") && matches!(serde_json::from_str::<Value>(line), Ok(Value::Object(obj)) if tuning_reply(&obj))
}

/// What a [tuning_reply] leaves in the chat: nothing when the command took,
/// since the chat marks the turn it switched at, and the CLI's own words
/// when it refused ("Model 'x' not found"). Its `result` is no turn's end.
fn tuning_events(obj: &Object) -> Vec<ChatEvent> {
    if str_of(obj.get("type")) != Some("assistant") {
        return Vec::new();
    }
    assistant(obj).into_iter().filter(|event| !matches!(event, ChatEvent::AssistantMessage(said) if said.starts_with("Set "))).collect()
}

fn own_events(obj: &Object) -> Vec<ChatEvent> {
    if tuning_reply(obj) {
        return tuning_events(obj);
    }
    match str_of(obj.get("type")) {
        Some("system") => system(obj),
        Some("stream_event") => stream_event(obj),
        Some("assistant") => assistant(obj),
        Some("user") => user(obj),
        Some("result") => result(obj),
        Some("command_lifecycle") => match (non_empty(obj.get("command_uuid")), str_of(obj.get("state"))) {
            (Some(id), Some(state)) => vec![ChatEvent::UserTurnLifecycle { id: id.to_string(), state: state.to_string() }],
            _ => Vec::new(),
        },
        Some("control_response") => control_response(obj),
        Some("tool_progress") => {
            let elapsed = obj.get("elapsed_time_seconds").filter(|v| v.is_number());
            match (non_empty(obj.get("parent_tool_use_id")), num_to_int(elapsed)) {
                (Some(id), Some(secs)) => {
                    vec![ChatEvent::ToolProgress { id: id.to_string(), output: None, elapsed_seconds: Some(secs), replace: false, args: None }]
                }
                _ => Vec::new(),
            }
        }
        Some("rate_limit_event") => {
            usage_limit::from_claude_rate_limit_info(obj.get("rate_limit_info")).map(ChatEvent::UsageLimitNotice).into_iter().collect()
        }
        Some("error") => vec![ChatEvent::BackendError {
            message: error_message(obj).unwrap_or_else(|| "Backend error.".into()),
            is_fatal: true,
            retryable: false,
            notice: false,
            host_lost: false,
            lost_mid_turn: false,
        }],
        _ => Vec::new(),
    }
}

fn system(obj: &Object) -> Vec<ChatEvent> {
    match str_of(obj.get("subtype")) {
        Some("init") => {
            let Some(session_id) = non_empty(obj.get("session_id")) else {
                return Vec::new();
            };
            let mut out = vec![ChatEvent::SessionStarted {
                session_id: session_id.to_string(),
                model: str_of(obj.get("model")).map(str::to_string),
                mcp_servers: mcp_server_reports(obj.get("mcp_servers")),
            }];
            out.extend(mcp_server_errors(obj.get("mcp_server_errors")));
            if obj.get("slash_commands").is_some_and(Value::is_array) {
                out.push(ChatEvent::SlashCommandsReported {
                    commands: slash::parse_init_slash_commands(obj.get("slash_commands")),
                    complete: false,
                    models: Vec::new(),
                    agents: Vec::new(),
                    account: None,
                });
            }
            out
        }
        Some("api_retry") => {
            let err = error_message(obj).unwrap_or_else(|| "Transient API error; retrying.".into());
            let suffix = match (obj.get("attempt"), obj.get("max_retries")) {
                (Some(Value::Number(a)), Some(Value::Number(m))) => {
                    format!(" (attempt {}/{})", dart_num_string(a), dart_num_string(m))
                }
                _ => String::new(),
            };
            vec![ChatEvent::error(format!("{err}{suffix}"))]
        }
        _ => Vec::new(),
    }
}

fn control_response(obj: &Object) -> Vec<ChatEvent> {
    let Some(response) = obj.get("response").and_then(Value::as_object) else {
        return Vec::new();
    };
    if str_of(response.get("subtype")) != Some("success") {
        return Vec::new();
    }
    if !str_of(response.get("request_id")).is_some_and(|id| id.starts_with(INITIALIZE_REQUEST_PREFIX)) {
        return Vec::new();
    }
    let Some(body) = response.get("response").and_then(Value::as_object) else {
        return Vec::new();
    };
    if !body.get("commands").is_some_and(Value::is_array) {
        return Vec::new();
    }
    vec![ChatEvent::SlashCommandsReported {
        commands: slash::parse_command_list(body.get("commands")),
        complete: true,
        models: slash::parse_model_list(body.get("models")),
        agents: slash::parse_agent_list(body.get("agents")),
        account: slash::parse_account(body.get("account")),
    }]
}

fn stream_event(obj: &Object) -> Vec<ChatEvent> {
    let Some(event) = obj.get("event").and_then(Value::as_object) else {
        return Vec::new();
    };
    let tokens = |usage: Option<&Value>| {
        usage.and_then(Value::as_object).and_then(|u| u.get("output_tokens")).filter(|v| v.is_number()).and_then(|v| num_to_int(Some(v)))
    };
    match str_of(event.get("type")) {
        Some("message_start") => {
            let usage = event.get("message").and_then(Value::as_object).and_then(|m| m.get("usage"));
            return vec![ChatEvent::OutputTokenCount { output_tokens: tokens(usage).unwrap_or(0), starts_message: true }];
        }
        Some("message_delta") => {
            return tokens(event.get("usage")).map(|n| ChatEvent::OutputTokenCount { output_tokens: n, starts_message: false }).into_iter().collect();
        }
        Some("content_block_delta") => {}
        _ => return Vec::new(),
    }
    let Some(delta) = event.get("delta").and_then(Value::as_object) else {
        return Vec::new();
    };
    match str_of(delta.get("type")) {
        Some("text_delta") => non_empty(delta.get("text")).map(|t| ChatEvent::AssistantTextDelta(t.to_string())).into_iter().collect(),
        Some("thinking_delta") => {
            non_empty(delta.get("thinking")).map(|t| ChatEvent::Thinking { text: t.to_string(), is_delta: true }).into_iter().collect()
        }
        _ => Vec::new(),
    }
}

fn content(obj: &Object) -> Option<&Vec<Value>> {
    obj.get("message").and_then(Value::as_object)?.get("content")?.as_array()
}

fn assistant(obj: &Object) -> Vec<ChatEvent> {
    let Some(content) = content(obj) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for block in content.iter().filter_map(Value::as_object) {
        match str_of(block.get("type")) {
            Some("text") => {
                if let Some(t) = non_empty(block.get("text")) {
                    out.push(ChatEvent::AssistantMessage(t.to_string()));
                }
            }
            Some("thinking") => {
                if let Some(t) = non_empty(block.get("thinking")) {
                    out.push(ChatEvent::Thinking { text: t.to_string(), is_delta: false });
                }
            }
            Some("tool_use") => {
                if let (Some(id), Some(name)) = (str_of(block.get("id")), str_of(block.get("name"))) {
                    out.push(ChatEvent::ToolUseStarted {
                        id: id.to_string(),
                        name: name.to_string(),
                        args: block.get("input").and_then(Value::as_object).cloned().unwrap_or_default(),
                    });
                }
            }
            _ => {}
        }
    }
    out
}

fn user(obj: &Object) -> Vec<ChatEvent> {
    let Some(content) = content(obj) else {
        return Vec::new();
    };
    let is_result = |b: &&Map<String, Value>| str_of(b.get("type")) == Some("tool_result");
    let single = content.iter().filter_map(Value::as_object).filter(is_result).count() == 1;
    let meta = obj.get("tool_use_result");
    let patch = if single { structured_patch(meta) } else { None };
    let output = if single { meta.and_then(Value::as_object).cloned() } else { None };
    let mut out = Vec::new();
    for block in content.iter().filter_map(Value::as_object).filter(is_result) {
        let Some(id) = str_of(block.get("tool_use_id")) else {
            continue;
        };
        out.push(ChatEvent::ToolResult {
            id: id.to_string(),
            result: tool_result_text(block.get("content")),
            is_error: block.get("is_error") == Some(&Value::Bool(true)),
            completes_sub_agent: true,
            patch: patch.clone(),
            tool_use_result: output.clone(),
        });
    }
    out
}

/// An edit's `structuredPatch` as unified-diff hunks.
pub fn structured_patch(meta: Option<&Value>) -> Option<String> {
    let hunks = meta?.as_object()?.get("structuredPatch")?.as_array()?;
    if hunks.is_empty() {
        return None;
    }
    let mut out = String::new();
    let num = |h: &Map<String, Value>, k: &str| match h.get(k) {
        None | Some(Value::Null) => "0".to_string(),
        Some(Value::Number(n)) => dart_num_string(n),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    };
    for hunk in hunks.iter().filter_map(Value::as_object) {
        let Some(lines) = hunk.get("lines").and_then(Value::as_array) else {
            continue;
        };
        out.push_str(&format!("@@ -{},{} +{},{} @@\n", num(hunk, "oldStart"), num(hunk, "oldLines"), num(hunk, "newStart"), num(hunk, "newLines")));
        for line in lines.iter().filter_map(Value::as_str) {
            out.push_str(line);
            out.push('\n');
        }
    }
    (!out.is_empty()).then_some(out)
}

fn result(obj: &Object) -> Vec<ChatEvent> {
    let mut out = Vec::new();
    let is_error = obj.get("is_error") == Some(&Value::Bool(true)) || str_of(obj.get("subtype")).is_some_and(|s| s.starts_with("error"));
    let aborted = str_of(obj.get("terminal_reason")).is_some_and(|r| r.starts_with("aborted"));
    if is_error && aborted {
        out.push(ChatEvent::TurnAborted { reason: None });
    } else if is_error {
        let message = error_message(obj).unwrap_or_else(|| "The turn ended with an error.".into());
        // A resume of a conversation Claude no longer has is left out: the
        // engine starts a new one on its own, so the chat never shows it.
        if !looks_like_session_not_found(&message) {
            out.push(if looks_like_auth_required(&message) {
                ChatEvent::AuthRequiredError { message, login_command: None }
            } else if let Some(limit) = usage_limit::from_text(&message) {
                ChatEvent::UsageLimitNotice(limit)
            } else {
                ChatEvent::error(message)
            });
        }
    }
    let nested = obj.get("message").and_then(Value::as_object).and_then(|m| m.get("usage")).and_then(Value::as_object);
    let mut usage = nested.or_else(|| obj.get("usage").and_then(Value::as_object)).cloned();
    // A command run in a fork reports no usage of its own: what its agent
    // used is in the models' figures since the last result.
    if !usage.as_ref().is_some_and(counts_tokens) {
        if let Some(used) = tokens_since_last_result(obj.get("model_usage_since_last_result")) {
            usage.get_or_insert_with(Map::new).extend(used);
        }
    }
    if let Some(cost) = cost_since_last_result(obj.get("model_usage_since_last_result")) {
        usage.get_or_insert_with(Map::new).insert("total_cost_usd".into(), json!(cost));
    }
    out.push(ChatEvent::TurnComplete { usage });
    out
}

/// A usage map's token counts, each with its key among the models' figures.
const TOKEN_KEYS: [(&str, &str); 4] = [
    ("input_tokens", "inputTokens"),
    ("output_tokens", "outputTokens"),
    ("cache_read_input_tokens", "cacheReadInputTokens"),
    ("cache_creation_input_tokens", "cacheCreationInputTokens"),
];

/// Whether [usage] counts any token.
fn counts_tokens(usage: &Object) -> bool {
    TOKEN_KEYS.iter().any(|(key, _)| usage.get(*key).and_then(Value::as_f64).is_some_and(|n| n > 0.0))
}

/// Every model's tokens since the last result, summed under a usage map's
/// keys; None when none were used.
fn tokens_since_last_result(models: Option<&Value>) -> Option<Object> {
    let mut used = Map::new();
    for (key, theirs) in TOKEN_KEYS {
        let total: i64 = models?.as_object()?.values().filter_map(|m| num_to_int(m.get(theirs).filter(|v| v.is_number()))).sum();
        used.insert(key.into(), json!(total));
    }
    counts_tokens(&used).then_some(used)
}

fn cost_since_last_result(models: Option<&Value>) -> Option<f64> {
    let mut total: Option<f64> = None;
    for m in models?.as_object()?.values() {
        let cost = m.as_object().and_then(|m| m.get("costUSD"));
        if let Some(c) = cost.and_then(Value::as_f64) {
            total = Some(total.unwrap_or(0.0) + c);
        }
    }
    total
}

fn mcp_server_reports(raw: Option<&Value>) -> Option<Vec<McpServerReport>> {
    let list = raw?.as_array()?;
    let mut out = Vec::new();
    for s in list {
        match s {
            Value::String(name) => out.push(McpServerReport { name: name.clone(), status: None }),
            Value::Object(m) => {
                if let Some(name) = str_of(m.get("name")) {
                    out.push(McpServerReport { name: name.to_string(), status: str_of(m.get("status")).map(str::to_string) });
                }
            }
            _ => {}
        }
    }
    Some(out)
}

fn tool_result_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(blocks)) => {
            let mut buf = String::new();
            for block in blocks {
                match block {
                    Value::Object(b) if str_of(b.get("type")) == Some("text") => {
                        if let Some(t) = str_of(b.get("text")) {
                            buf.push_str(t);
                        }
                    }
                    Value::String(s) => buf.push_str(s),
                    _ => {}
                }
            }
            buf
        }
        _ => String::new(),
    }
}

/// The first key unless it is missing or null, else the second.
fn either<'a>(m: &'a Object, a: &str, b: &str) -> Option<&'a Value> {
    m.get(a).filter(|v| !v.is_null()).or_else(|| m.get(b))
}

fn mcp_server_errors(raw: Option<&Value>) -> Vec<ChatEvent> {
    let Some(list) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in list.iter().filter_map(Value::as_object) {
        let Some(name) = non_empty(either(entry, "name", "server")) else {
            continue;
        };
        let detail = match non_empty(either(entry, "message", "error")) {
            Some(m) => m.to_string(),
            None => str_of(entry.get("type")).unwrap_or("invalid config").to_string(),
        };
        out.push(ChatEvent::error(format!("MCP server \"{name}\" was skipped: {detail}")));
    }
    out
}

/// `error`, `error.message`, `errors[]`, `message`, `result`.
fn error_message(obj: &Object) -> Option<String> {
    match obj.get("error") {
        Some(Value::String(s)) if !s.is_empty() => return Some(s.clone()),
        Some(Value::Object(e)) => {
            if let Some(m) = str_of(e.get("message")) {
                return Some(m.to_string());
            }
        }
        _ => {}
    }
    if let Some(errors) = obj.get("errors").and_then(Value::as_array) {
        for e in errors {
            if let Value::String(s) = e {
                if !s.is_empty() && !s.starts_with('[') {
                    return Some(s.clone());
                }
            }
            let Some(e) = e.as_object() else {
                continue;
            };
            if let Some(m) = non_empty(e.get("message")) {
                return Some(m.to_string());
            }
            if let Some(t) = non_empty(e.get("type")) {
                return Some(t.replace('_', " "));
            }
        }
    }
    non_empty(obj.get("message")).or_else(|| non_empty(obj.get("result"))).map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The phases the tracker reads from an `Agent` call's task lines, as
    /// Claude Code wrote them for a sub-agent started with [backgrounded].
    fn phases(backgrounded: bool) -> Vec<SubAgentPhase> {
        let mut tasks = TaskTracker::new();
        let lines = [
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"toolu_1","name":"Agent","input":{"description":"Reply with SUB-17","prompt":"Reply SUB-17","subagent_type":"general-purpose"}}]}}"#.to_string(),
            format!(r#"{{"type":"system","subtype":"task_started","task_id":"t1","run_id":"r1","tool_use_id":"toolu_1","description":"Reply with SUB-17","subagent_type":"general-purpose","is_backgrounded":{backgrounded},"task_type":"local_agent"}}"#),
            r#"{"type":"system","subtype":"task_updated","task_id":"t1","run_id":"r1","patch":{"status":"completed"}}"#.to_string(),
        ];
        lines
            .iter()
            .flat_map(|line| parse_line(line, Some(&mut tasks)))
            .filter_map(|e| match e {
                ChatEvent::SubAgentLifecycle { phase, .. } => Some(phase),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_foreground_sub_agent_that_completed_is_finished_at_once() {
        // Not paused: a paused agent reads as working for a minute after its answer is in.
        assert_eq!(phases(false), [SubAgentPhase::Working, SubAgentPhase::Completed]);
    }

    #[test]
    fn a_background_sub_agent_that_completed_may_still_wake() {
        assert_eq!(phases(true), [SubAgentPhase::Working, SubAgentPhase::TurnEnded]);
    }

    #[test]
    fn the_answers_to_model_and_effort_end_no_turn_and_only_a_refusal_is_said() {
        // As Claude Code 2.1 prints them for a `/model` sent as a turn.
        let said = |text: &str| {
            format!(
                r#"{{"type":"assistant","message":{{"model":"<synthetic>","role":"assistant","content":[{{"type":"text","text":"{text}"}}]}},"local_command_run":{{"command":"model","args":"sonnet"}}}}"#
            )
        };
        let closed = |command: &str| {
            format!(r#"{{"type":"result","subtype":"success","is_error":false,"num_turns":0,"result":"","local_command":"{command}"}}"#)
        };
        assert!(parse_line(&said("Set model to `Sonnet 5.5` for this session only"), None).is_empty());
        assert!(parse_line(&closed("model"), None).is_empty());
        assert!(parse_line(&closed("effort"), None).is_empty());
        let refused = parse_line(&said("Model 'nonsense-9' not found"), None);
        assert!(matches!(&refused[..], [ChatEvent::AssistantMessage(words)] if words == "Model 'nonsense-9' not found"));
        // Any other command's result ends its turn.
        assert!(parse_line(&closed("cost"), None).iter().any(|e| matches!(e, ChatEvent::TurnComplete { .. })));
    }
}
