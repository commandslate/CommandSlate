// Codex's two wires into `ChatEvent`s: `codex exec --json` lines, the
// `collab_tool_call` sub-agent items and `codex app-server` JSON-RPC lines,
// whose camelCase items are turned into
// exec's shape so one mapping serves both.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{json, Map, Value};

use super::event::{ChatEvent, Object, SubAgentPhase};
use super::{collapse_js_ws, dart_string_of, dart_trim, non_empty, str_of, todo};

/// A transcript can hold both wires, each
/// with its own sub-agent bookkeeping.
#[derive(Default)]
pub struct LineParser {
    exec_collab: CollabTracker,
    app_server: AppServerParser,
}

impl LineParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<ChatEvent> {
        if is_app_server_line(line) {
            self.app_server.parse_line(line)
        } else {
            parse_exec_line(line, Some(&mut self.exec_collab))
        }
    }
}

fn decode_line(line: &str) -> Option<Object> {
    match serde_json::from_str::<Value>(dart_trim(line)) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

pub fn parse_exec_line(line: &str, collab: Option<&mut CollabTracker>) -> Vec<ChatEvent> {
    if dart_trim(line).is_empty() {
        return Vec::new();
    }
    match decode_line(line) {
        Some(obj) => parse_exec_object(&obj, collab),
        None => Vec::new(),
    }
}

pub fn parse_exec_object(obj: &Object, collab: Option<&mut CollabTracker>) -> Vec<ChatEvent> {
    match str_of(obj.get("type")) {
        Some("thread.started") => match non_empty(obj.get("thread_id")) {
            Some(id) => {
                if let Some(c) = collab {
                    c.begin_process();
                }
                vec![ChatEvent::SessionStarted { session_id: id.to_string(), model: None, mcp_servers: None }]
            }
            None => Vec::new(),
        },
        Some("turn.completed") => vec![ChatEvent::TurnComplete { usage: obj.get("usage").and_then(Value::as_object).cloned() }],
        Some("turn.failed") => vec![
            ChatEvent::error(nested_message(obj.get("error")).unwrap_or_else(|| "The turn failed.".into())),
            ChatEvent::TurnComplete { usage: None },
        ],
        Some("error") => vec![ChatEvent::BackendError {
            message: non_empty(obj.get("message")).unwrap_or("Backend error.").to_string(),
            is_fatal: true,
            retryable: false,
            notice: false,
            host_lost: false,
            lost_mid_turn: false,
        }],
        Some("item.started") => exec_item(obj.get("item"), false, collab),
        Some("item.completed") => exec_item(obj.get("item"), true, collab),
        Some("item.updated") => {
            let Some(item) = obj.get("item").and_then(Value::as_object) else {
                return Vec::new();
            };
            match str_of(item.get("type")) {
                Some("collab_tool_call") => collab.map(|c| c.on_item(item, false)).unwrap_or_default(),
                Some("todo_list") => todo::parse_codex_todos(obj.get("item")).map(ChatEvent::PlanUpdated).into_iter().collect(),
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}

fn started(id: &str, name: &str, args: Object) -> ChatEvent {
    ChatEvent::ToolUseStarted { id: id.to_string(), name: name.to_string(), args }
}

fn object(pairs: Vec<(&str, Value)>) -> Object {
    pairs.into_iter().map(|(k, v)| (k.to_string(), v)).collect()
}

/// One exec-shaped item as events.
pub fn exec_item(raw: Option<&Value>, completed: bool, collab: Option<&mut CollabTracker>) -> Vec<ChatEvent> {
    let Some(item) = raw.and_then(Value::as_object) else {
        return Vec::new();
    };
    let id = str_of(item.get("id"));
    let kind = str_of(item.get("type"));
    if kind == Some("collab_tool_call") {
        return collab.map(|c| c.on_item(item, completed)).unwrap_or_default();
    }
    match kind {
        Some("agent_message") if completed => non_empty(item.get("text")).map(|t| ChatEvent::AssistantMessage(t.to_string())).into_iter().collect(),
        Some("reasoning") if completed => {
            non_empty(item.get("text")).map(|t| ChatEvent::Thinking { text: t.to_string(), is_delta: false }).into_iter().collect()
        }
        Some("mcp_tool_call") => {
            let Some(id) = id else {
                return Vec::new();
            };
            if !completed {
                let part = |k: &str| match item.get(k) {
                    None | Some(Value::Null) => String::new(),
                    v => dart_string_of(v),
                };
                let args = item.get("arguments").and_then(Value::as_object).cloned().unwrap_or_default();
                let name = format!("mcp__{}__{}", part("server"), part("tool"));
                return vec![started(id, &name, args)];
            }
            let err = nested_message(item.get("error"));
            let is_error = err.is_some() || is_failed(item.get("status"));
            vec![ChatEvent::tool_result(id, err.unwrap_or_else(|| mcp_result_text(item.get("result"))), is_error)]
        }
        Some("command_execution") => {
            let Some(id) = id else {
                return Vec::new();
            };
            if !completed {
                let command = str_of(item.get("command")).unwrap_or("");
                return vec![started(id, "shell", object(vec![("command", json!(command))]))];
            }
            let exit_failed = item.get("exit_code").and_then(Value::as_f64).is_some_and(|e| e != 0.0);
            vec![ChatEvent::tool_result(id, str_of(item.get("aggregated_output")).unwrap_or(""), is_failed(item.get("status")) || exit_failed)]
        }
        Some("file_change") => {
            let Some(id) = id else {
                return Vec::new();
            };
            if !completed {
                let changes = item.get("changes").cloned().unwrap_or(Value::Null);
                return vec![started(id, "file_change", object(vec![("changes", changes)]))];
            }
            vec![ChatEvent::tool_result(id, file_change_summary(item.get("changes")), is_failed(item.get("status")))]
        }
        Some("error") if completed => non_empty(item.get("message"))
            .map(|m| ChatEvent::BackendError {
                message: m.to_string(),
                is_fatal: false,
                retryable: false,
                notice: true,
                host_lost: false,
                lost_mid_turn: false,
            })
            .into_iter()
            .collect(),
        Some("web_search") => {
            let Some(id) = id else {
                return Vec::new();
            };
            if !completed {
                let query = str_of(item.get("query")).unwrap_or("");
                return vec![started(id, "web_search", object(vec![("query", json!(query))]))];
            }
            vec![ChatEvent::tool_result(id, web_search_summary(item), false)]
        }
        Some(k @ ("image_view" | "image_generation")) => {
            let Some(id) = id else {
                return Vec::new();
            };
            let path = str_of(item.get("path"));
            let name = if k == "image_view" { "view_image" } else { "generate_image" };
            if !completed {
                let mut args = Object::new();
                if let Some(p) = path {
                    args.insert("path".into(), json!(p));
                }
                if let Some(p) = item.get("prompt").filter(|v| v.is_string()) {
                    args.insert("prompt".into(), p.clone());
                }
                return vec![started(id, name, args)];
            }
            let failed = is_failed(item.get("status")) || item.get("error").is_some_and(|e| !e.is_null());
            vec![ChatEvent::tool_result(id, path.unwrap_or(""), failed)]
        }
        Some("todo_list") => todo::parse_codex_todos(raw).map(ChatEvent::PlanUpdated).into_iter().collect(),
        _ => Vec::new(),
    }
}

fn is_failed(status: Option<&Value>) -> bool {
    matches!(str_of(status), Some("failed" | "declined"))
}

fn mcp_result_text(result: Option<&Value>) -> String {
    let Some(result) = result.and_then(Value::as_object) else {
        return String::new();
    };
    match result.get("content") {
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

fn web_search_summary(item: &Object) -> String {
    let mut parts: Vec<&str> = Vec::new();
    if let Some(action) = item.get("action").and_then(Value::as_object) {
        if let Some(t) = non_empty(action.get("type")) {
            parts.push(t);
        }
        for key in ["query", "url", "pattern"] {
            if let Some(v) = non_empty(action.get(key)) {
                parts.push(v);
            }
        }
    }
    if parts.is_empty() {
        if let Some(q) = non_empty(item.get("query")) {
            parts.push(q);
        }
    }
    parts.join(" ")
}

fn file_change_summary(changes: Option<&Value>) -> String {
    let Some(list) = changes.and_then(Value::as_array) else {
        return String::new();
    };
    let or = |c: &Object, k: &str, fallback: &str| match c.get(k) {
        None | Some(Value::Null) => fallback.to_string(),
        v => dart_string_of(v),
    };
    list.iter().filter_map(Value::as_object).map(|c| format!("{}: {}", or(c, "kind", "change"), or(c, "path", ""))).collect::<Vec<_>>().join("\n")
}

fn nested_message(error: Option<&Value>) -> Option<String> {
    non_empty(error?.as_object()?.get("message")).map(str::to_string)
}

struct AgentState {
    status: String,
    message: Option<String>,
}

/// One chat session's collaboration calls. A spawn is
/// held until a `wait` or `close_agent` reports its thread terminal.
#[derive(Default)]
pub struct CollabTracker {
    spawn_by_thread: HashMap<String, String>,
    open_spawns: HashSet<String>,
    seen_items: HashSet<String>,
    completed_items: HashSet<String>,
    run_by_spawn: HashMap<String, String>,
    order: HashMap<String, u64>,
    last_observation: HashMap<String, u64>,
    sequence: u64,
    process: u64,
}

impl CollabTracker {
    pub fn begin_process(&mut self) {
        self.process += 1;
        self.seen_items.clear();
        self.completed_items.clear();
        self.order.clear();
    }

    /// The spawn item a child thread came from.
    pub fn spawn_for_thread(&self, thread: &str) -> Option<&str> {
        self.spawn_by_thread.get(thread).map(String::as_str)
    }

    /// Closes the spawn [thread] came from, on Codex's word that the thread
    /// ended, with what the child last [said]. Nothing for a spawn already closed.
    pub fn finish_thread(&mut self, thread: &str, said: Option<String>, failed: bool) -> Vec<ChatEvent> {
        let Some(spawn) = self.spawn_by_thread.get(thread).cloned() else {
            return Vec::new();
        };
        if !self.open_spawns.remove(&spawn) {
            return Vec::new();
        }
        let result = said.unwrap_or_else(|| if failed { "Agent errored." } else { "Agent completed." }.into());
        let run_id = self.run_by_spawn.entry(spawn.clone()).or_insert_with(|| format!("{spawn}:{thread}")).clone();
        vec![
            ChatEvent::ToolResult {
                id: spawn.clone(),
                result: result.clone(),
                is_error: failed,
                completes_sub_agent: false,
                patch: None,
                tool_use_result: None,
            },
            ChatEvent::SubAgentLifecycle {
                id: spawn,
                run_id,
                phase: if failed { SubAgentPhase::Failed } else { SubAgentPhase::Completed },
                starts_run: false,
                output_available: false,
                description: String::new(),
                result,
            },
        ]
    }

    pub fn on_item(&mut self, item: &Object, completed: bool) -> Vec<ChatEvent> {
        let Some(raw_id) = non_empty(item.get("id")) else {
            return Vec::new();
        };
        let id = if self.process == 0 { raw_id.to_string() } else { format!("codex:{}:{raw_id}", self.process) };
        let name = non_empty(item.get("tool")).unwrap_or("collab").to_string();
        if self.completed_items.contains(&id) {
            return Vec::new();
        }
        let order = match self.order.get(&id) {
            Some(o) => *o,
            None => {
                self.sequence += 1;
                self.order.insert(id.clone(), self.sequence);
                self.sequence
            }
        };
        let mut out = Vec::new();
        if self.seen_items.insert(id.clone()) {
            if name == "spawn_agent" {
                self.open_spawns.insert(id.clone());
            }
            out.push(started(&id, &name, collab_args(item)));
        }
        if completed {
            self.completed_items.insert(id.clone());
        }
        let failed = str_of(item.get("status")) == Some("failed");
        let states = agent_states(item.get("agents_states"));
        if name == "spawn_agent" {
            if let Some(receivers) = item.get("receiver_thread_ids").and_then(Value::as_array) {
                for thread in receivers.iter().filter_map(Value::as_str) {
                    if !thread.is_empty() {
                        self.spawn_by_thread.insert(thread.to_string(), id.clone());
                    }
                }
            }
            if failed && completed {
                self.open_spawns.remove(&id);
                let message =
                    states.values().find_map(|s| s.message.clone().filter(|m| !m.is_empty())).unwrap_or_else(|| "spawn_agent failed.".into());
                out.push(ChatEvent::tool_result(&id, message, true));
            }
        } else if completed {
            out.push(ChatEvent::tool_result(&id, summary(&name, &states), failed));
        }
        for (thread, state) in &states {
            let Some(spawn) = self.spawn_by_thread.get(thread).cloned() else {
                continue;
            };
            if order < self.last_observation.get(&spawn).copied().unwrap_or(0) {
                continue;
            }
            self.last_observation.insert(spawn.clone(), order);
            let status = state.status.as_str();
            if status == "running" || status == "pending_init" {
                let resumed = !self.open_spawns.contains(&spawn);
                self.open_spawns.insert(spawn.clone());
                if resumed || !self.run_by_spawn.contains_key(&spawn) {
                    self.run_by_spawn.insert(spawn.clone(), format!("{spawn}:{id}"));
                }
                out.push(ChatEvent::SubAgentLifecycle {
                    id: spawn.clone(),
                    run_id: self.run_by_spawn[&spawn].clone(),
                    phase: SubAgentPhase::Working,
                    starts_run: resumed,
                    output_available: false,
                    description: String::new(),
                    result: String::new(),
                });
                continue;
            }
            if !self.open_spawns.contains(&spawn) || !is_terminal(status) {
                continue;
            }
            self.open_spawns.remove(&spawn);
            let message = state.message.clone();
            let said = message.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| format!("Agent {status}."));
            out.push(ChatEvent::ToolResult {
                id: spawn.clone(),
                result: said,
                is_error: status != "completed",
                completes_sub_agent: false,
                patch: None,
                tool_use_result: None,
            });
            let run_id = self.run_by_spawn.entry(spawn.clone()).or_insert_with(|| format!("{spawn}:{id}")).clone();
            out.push(ChatEvent::SubAgentLifecycle {
                id: spawn,
                run_id,
                phase: match status {
                    "completed" => SubAgentPhase::Completed,
                    "errored" => SubAgentPhase::Failed,
                    "not_found" => SubAgentPhase::Unknown,
                    _ => SubAgentPhase::Stopped,
                },
                starts_run: false,
                output_available: false,
                description: String::new(),
                result: message.unwrap_or_else(|| format!("Agent {status}.")),
            });
        }
        out
    }
}

/// The spawn call's arguments as the tray reads them.
fn collab_args(item: &Object) -> Object {
    let mut out = object(vec![("output_available", json!(false))]);
    if let Some(prompt) = non_empty(item.get("prompt")) {
        out.insert("prompt".into(), json!(prompt));
        out.insert("description".into(), json!(clip_line(prompt)));
    } else if let Some(description) = non_empty(item.get("description")) {
        out.insert("description".into(), json!(description));
    }
    if let Some(receivers) = item.get("receiver_thread_ids").filter(|v| v.as_array().is_some_and(|a| !a.is_empty())) {
        out.insert("receiver_thread_ids".into(), receivers.clone());
    }
    if let Some(agents) = item.get("receiver_agents").and_then(Value::as_array) {
        for agent in agents.iter().filter_map(Value::as_object) {
            let role = agent.get("agent_role").filter(|v| !v.is_null()).or_else(|| agent.get("role"));
            if let Some(role) = non_empty(role) {
                out.insert("subagent_type".into(), json!(role));
                break;
            }
        }
    }
    out
}

/// A prompt as one line of at most 96 UTF-16 units.
fn clip_line(text: &str) -> String {
    let collapsed = collapse_js_ws(text);
    let line = dart_trim(&collapsed);
    if line.encode_utf16().count() <= 96 {
        return line.to_string();
    }
    let mut out = String::new();
    let mut units = 0;
    for c in line.chars() {
        units += c.len_utf16();
        if units > 95 {
            break;
        }
        out.push(c);
    }
    out.push('…');
    out
}

fn agent_states(raw: Option<&Value>) -> IndexMap<String, AgentState> {
    let mut out = IndexMap::new();
    let Some(map) = raw.and_then(Value::as_object) else {
        return out;
    };
    for (key, value) in map {
        match value {
            Value::String(s) => {
                out.insert(key.clone(), AgentState { status: s.clone(), message: None });
            }
            Value::Object(v) => {
                out.insert(
                    key.clone(),
                    AgentState {
                        status: str_of(v.get("status")).unwrap_or("unknown").to_string(),
                        message: str_of(v.get("message")).map(str::to_string),
                    },
                );
            }
            _ => {}
        }
    }
    out
}

fn is_terminal(status: &str) -> bool {
    matches!(status, "completed" | "errored" | "shutdown" | "not_found" | "interrupted")
}

fn summary(tool: &str, states: &IndexMap<String, AgentState>) -> String {
    if states.is_empty() {
        return format!("{tool} completed.");
    }
    let mut buf = String::new();
    for (thread, state) in states {
        if !buf.is_empty() {
            buf.push('\n');
        }
        buf.push_str(&format!("{thread}: {}", state.status));
        if let Some(m) = state.message.as_ref().filter(|m| !m.is_empty()) {
            buf.push('\n');
            buf.push_str(m);
        }
    }
    buf
}

/// An app-server line as a JSON object, or None.
fn decode_app_server(line: &str) -> Option<Object> {
    let trimmed = dart_trim(line);
    if trimmed.is_empty() || !trimmed.starts_with('{') {
        return None;
    }
    decode_line(trimmed)
}

pub fn is_app_server_line(line: &str) -> bool {
    decode_app_server(line).is_some_and(|m| m.contains_key("method") || m.contains_key("result") || m.contains_key("jsonrpc"))
}

/// The main thread's id, the usage the turn closes
/// with, and the sub-agent bookkeeping.
#[derive(Default)]
pub struct AppServerParser {
    pub thread_id: Option<String>,
    pub collab: CollabTracker,
    usage: Option<Object>,
    /// The error the turn has already said it failed with: `turn/completed`
    /// repeats it.
    failed: Option<String>,
    /// What each child thread last said: its answer once Codex reports it finished.
    child_said: HashMap<String, String>,
}

impl AppServerParser {
    /// A `subAgentActivity` item: Codex's own word that a sub-agent's thread
    /// started or finished, where an older Codex said it with `spawn_agent`
    /// and `wait` calls. A start is the spawn; an end closes it with the
    /// child's last message.
    fn sub_agent_activity(&mut self, item: &Object, completed: bool) -> Vec<ChatEvent> {
        let (Some(id), Some(thread)) = (non_empty(item.get("id")), non_empty(item.get("agentThreadId"))) else {
            return Vec::new();
        };
        match str_of(item.get("kind")) {
            Some("started") => {
                let name = str_of(item.get("agentPath")).and_then(|p| p.rsplit('/').next()).unwrap_or_default();
                let spawn = json!({
                    "id": id,
                    "tool": "spawn_agent",
                    "status": if completed { "completed" } else { "in_progress" },
                    "receiver_thread_ids": [thread],
                    "description": name.replace('_', " "),
                    "agents_states": { thread: "running" },
                });
                spawn.as_object().map(|s| self.collab.on_item(s, completed)).unwrap_or_default()
            }
            Some("completed" | "failed" | "errored") if !completed => {
                let failed = str_of(item.get("kind")) != Some("completed");
                self.collab.finish_thread(thread, self.child_said.remove(thread), failed)
            }
            _ => Vec::new(),
        }
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<ChatEvent> {
        let Some(msg) = decode_app_server(line) else {
            return Vec::new();
        };
        if let Some(method) = str_of(msg.get("method")) {
            if msg.get("id").is_some_and(|v| !v.is_null()) {
                return Vec::new();
            }
            let empty = Map::new();
            let params = msg.get("params").and_then(Value::as_object).unwrap_or(&empty);
            return self.parse_notification(method, params);
        }
        if let Some(result) = msg.get("result").and_then(Value::as_object) {
            if let Some(id) = result.get("thread").and_then(Value::as_object).and_then(|t| str_of(t.get("id"))) {
                return self.session_started(id, result.get("model"), true);
            }
        }
        Vec::new()
    }

    pub fn parse_notification(&mut self, method: &str, p: &Object) -> Vec<ChatEvent> {
        match method {
            "thread/started" => {
                return match p.get("thread").and_then(Value::as_object).and_then(|t| str_of(t.get("id"))) {
                    Some(id) => self.session_started(id, None, false),
                    None => Vec::new(),
                };
            }
            "warning" => return notice(p.get("message")),
            "configWarning" | "deprecationNotice" => {
                return match non_empty(p.get("details")) {
                    Some(details) => notice(Some(&json!(format!("{} ({details})", dart_string_of(p.get("summary")))))),
                    None => notice(p.get("summary")),
                };
            }
            _ => {}
        }
        if let Some(thread) = str_of(p.get("threadId")) {
            if self.thread_id.is_none() {
                self.thread_id = Some(thread.to_string());
            }
            if self.thread_id.as_deref() != Some(thread) {
                return self.for_child(thread, method, p);
            }
        }
        self.for_main(method, p)
    }

    fn for_main(&mut self, method: &str, p: &Object) -> Vec<ChatEvent> {
        match method {
            "turn/started" => {
                self.collab.begin_process();
                self.usage = None;
                Vec::new()
            }
            "item/started" if is_compaction(p.get("item")) => {
                vec![ChatEvent::ContextCompaction { done: false }]
            }
            "item/completed" if is_compaction(p.get("item")) => {
                vec![ChatEvent::ContextCompaction { done: true }]
            }
            "item/started" | "item/completed" if is_sub_agent_activity(p.get("item")) => {
                let item = p.get("item").and_then(Value::as_object).cloned().unwrap_or_default();
                self.sub_agent_activity(&item, method == "item/completed")
            }
            "item/started" => {
                let exec = exec_item_of(p.get("item")).map(Value::Object);
                exec_item(exec.as_ref(), false, Some(&mut self.collab))
            }
            "item/completed" => {
                let exec = exec_item_of(p.get("item"));
                let mut out: Vec<ChatEvent> = changes_progress(exec.as_ref()).into_iter().collect();
                let exec = exec.map(Value::Object);
                out.extend(exec_item(exec.as_ref(), true, Some(&mut self.collab)));
                out
            }
            "item/fileChange/patchUpdated" => {
                let Some(id) = str_of(p.get("itemId")) else {
                    return Vec::new();
                };
                let item = json!({
                    "id": id,
                    "type": "fileChange",
                    "changes": p.get("changes").cloned().unwrap_or(Value::Null),
                });
                changes_progress(exec_item_of(Some(&item)).as_ref()).into_iter().collect()
            }
            "item/agentMessage/delta" => non_empty(p.get("delta")).map(|d| ChatEvent::AssistantTextDelta(d.to_string())).into_iter().collect(),
            "item/reasoning/summaryTextDelta" => {
                non_empty(p.get("delta")).map(|d| ChatEvent::Thinking { text: d.to_string(), is_delta: true }).into_iter().collect()
            }
            "item/commandExecution/outputDelta" => match (str_of(p.get("itemId")), non_empty(p.get("delta"))) {
                (Some(id), Some(delta)) => vec![progress(id, delta.to_string())],
                _ => Vec::new(),
            },
            "item/mcpToolCall/progress" => match (str_of(p.get("itemId")), non_empty(p.get("message"))) {
                (Some(id), Some(m)) => vec![progress(id, format!("{m}\n"))],
                _ => Vec::new(),
            },
            "item/reasoning/summaryPartAdded" => vec![ChatEvent::Thinking { text: "\n\n".into(), is_delta: true }],
            "turn/plan/updated" => {
                let items: Vec<Value> = p
                    .get("plan")
                    .and_then(Value::as_array)
                    .map(|plan| {
                        plan.iter()
                            .filter_map(Value::as_object)
                            .map(|s| {
                                json!({
                                    "text": s.get("step").cloned().unwrap_or(Value::Null),
                                    "status": s.get("status").cloned().unwrap_or(Value::Null),
                                })
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                todo::parse_codex_todos(Some(&json!({ "items": items }))).map(ChatEvent::PlanUpdated).into_iter().collect()
            }
            "thread/tokenUsage/updated" => {
                let usage = p.get("tokenUsage").and_then(Value::as_object);
                if let Some(last) = usage.and_then(|u| u.get("last")).and_then(Value::as_object) {
                    let mut out = Object::new();
                    for (to, from) in [
                        ("input_tokens", "inputTokens"),
                        ("cached_input_tokens", "cachedInputTokens"),
                        ("cache_write_input_tokens", "cacheWriteInputTokens"),
                        ("output_tokens", "outputTokens"),
                        ("reasoning_output_tokens", "reasoningOutputTokens"),
                    ] {
                        if let Some(v) = last.get(from).filter(|v| !v.is_null()) {
                            out.insert(to.into(), v.clone());
                        }
                    }
                    if let Some(v) = last.get("totalTokens").filter(|v| !v.is_null()) {
                        out.insert("context_tokens".into(), v.clone());
                    }
                    if let Some(v) = usage.and_then(|u| u.get("modelContextWindow")).filter(|v| !v.is_null()) {
                        out.insert("context_window".into(), v.clone());
                    }
                    self.usage = Some(out);
                }
                Vec::new()
            }
            "model/rerouted" => {
                notice(Some(&json!(format!("model rerouted: {} -> {}", dart_string_of(p.get("fromModel")), dart_string_of(p.get("toModel"))))))
            }
            "error" => match turn_error_text(p.get("error")) {
                None => Vec::new(),
                Some(message) => {
                    let retry = p.get("willRetry") == Some(&Value::Bool(true));
                    if !retry {
                        self.failed = Some(message.clone());
                    }
                    if !retry && is_unauthorized(p.get("error")) {
                        return vec![sign_in(message)];
                    }
                    vec![ChatEvent::BackendError {
                        message,
                        is_fatal: false,
                        retryable: retry,
                        notice: retry,
                        host_lost: false,
                        lost_mid_turn: false,
                    }]
                }
            },
            "turn/completed" => {
                let mut out = Vec::new();
                let said = self.failed.take();
                if let Some(turn) = p.get("turn").and_then(Value::as_object) {
                    // The operator's stop: Codex ends the turn as interrupted.
                    if str_of(turn.get("status")) == Some("interrupted") {
                        self.usage.take();
                        return vec![ChatEvent::TurnAborted { reason: None }];
                    }
                    if str_of(turn.get("status")) == Some("failed") {
                        let message = turn_error_text(turn.get("error")).unwrap_or_else(|| "The turn failed.".into());
                        if said.as_deref() != Some(message.as_str()) {
                            out.push(if is_unauthorized(turn.get("error")) { sign_in(message) } else { ChatEvent::error(message) });
                        }
                    }
                }
                out.push(ChatEvent::TurnComplete { usage: self.usage.take() });
                out
            }
            _ => Vec::new(),
        }
    }

    /// A child thread's line, filed under the spawn that made it.
    fn for_child(&mut self, thread: &str, method: &str, p: &Object) -> Vec<ChatEvent> {
        let Some(spawn) = self.collab.spawn_for_thread(thread).map(str::to_string) else {
            return Vec::new();
        };
        if method == "item/completed" {
            let said = p.get("item").and_then(Value::as_object).filter(|i| str_of(i.get("type")) == Some("agentMessage"));
            if let Some(text) = said.and_then(|i| non_empty(i.get("text"))) {
                self.child_said.insert(thread.to_string(), text.to_string());
            }
        }
        let item = exec_item_of(p.get("item")).map(Value::Object);
        let inner = match method {
            "item/started" => exec_item(item.as_ref(), false, None),
            "item/completed" => exec_item(item.as_ref(), true, None),
            "item/agentMessage/delta" => match str_of(p.get("delta")) {
                Some(d) => vec![ChatEvent::AssistantTextDelta(d.to_string())],
                None => Vec::new(),
            },
            _ => Vec::new(),
        };
        inner
            .into_iter()
            .map(|e| {
                let inner = match e {
                    ChatEvent::ToolUseStarted { id, name, args } => ChatEvent::ToolUseStarted { id: format!("{thread}:{id}"), name, args },
                    ChatEvent::ToolResult { id, result, is_error, .. } => ChatEvent::tool_result(format!("{thread}:{id}"), result, is_error),
                    other => other,
                };
                ChatEvent::SubAgentEvent { parent_tool_use_id: spawn.clone(), inner: Box::new(inner) }
            })
            .collect()
    }

    fn session_started(&mut self, id: &str, model: Option<&Value>, adopt: bool) -> Vec<ChatEvent> {
        if self.thread_id.as_deref() == Some(id) {
            return Vec::new();
        }
        if self.thread_id.is_some() && !adopt {
            return Vec::new();
        }
        self.thread_id = Some(id.to_string());
        vec![ChatEvent::SessionStarted { session_id: id.to_string(), model: non_empty(model).map(str::to_string), mcp_servers: None }]
    }
}

fn progress(id: &str, output: String) -> ChatEvent {
    ChatEvent::ToolProgress { id: id.to_string(), output: Some(output), elapsed_seconds: None, replace: false, args: None }
}

fn notice(message: Option<&Value>) -> Vec<ChatEvent> {
    non_empty(message)
        .map(|m| ChatEvent::BackendError {
            message: m.to_string(),
            is_fatal: false,
            retryable: false,
            notice: true,
            host_lost: false,
            lost_mid_turn: false,
        })
        .into_iter()
        .collect()
}

fn is_sub_agent_activity(item: Option<&Value>) -> bool {
    item.and_then(Value::as_object).is_some_and(|i| str_of(i.get("type")) == Some("subAgentActivity"))
}

fn is_compaction(item: Option<&Value>) -> bool {
    item.and_then(Value::as_object).is_some_and(|i| str_of(i.get("type")) == Some("contextCompaction"))
}

/// An edit card's change set replaced by the item's, for an edit with changes.
fn changes_progress(exec: Option<&Object>) -> Option<ChatEvent> {
    let exec = exec?;
    if str_of(exec.get("type")) != Some("file_change") {
        return None;
    }
    let changes = exec.get("changes")?.as_array()?;
    if changes.is_empty() {
        return None;
    }
    Some(ChatEvent::ToolProgress {
        id: str_of(exec.get("id"))?.to_string(),
        output: None,
        elapsed_seconds: None,
        replace: false,
        args: Some(object(vec![("changes", Value::Array(changes.clone()))])),
    })
}

fn turn_error_text(error: Option<&Value>) -> Option<String> {
    let error = error?.as_object()?;
    let message = non_empty(error.get("message"))?;
    Some(match non_empty(error.get("additionalDetails")) {
        Some(more) => format!("{message}\n{more}"),
        None => message.to_string(),
    })
}

/// A sign-in Codex no longer holds: its token expired, or was refreshed elsewhere.
fn is_unauthorized(error: Option<&Value>) -> bool {
    error.and_then(|e| e.get("codexErrorInfo")).and_then(Value::as_str) == Some("unauthorized")
}

fn sign_in(message: String) -> ChatEvent {
    ChatEvent::AuthRequiredError { message, login_command: Some("codex login".into()) }
}

/// `inProgress` to `in_progress`; anything but a string as it is.
fn snake(value: Option<&Value>) -> Value {
    static UPPER: OnceLock<Regex> = OnceLock::new();
    match value {
        Some(Value::String(s)) => {
            let re = UPPER.get_or_init(|| Regex::new("[A-Z]").unwrap());
            json!(re.replace_all(s, |m: &regex::Captures| format!("_{}", m[0].to_lowercase())))
        }
        Some(v) => v.clone(),
        None => Value::Null,
    }
}

fn get(raw: &Object, key: &str) -> Value {
    raw.get(key).cloned().unwrap_or(Value::Null)
}

/// An app-server item in exec's shape, or None for one
/// the chat does not show.
pub fn exec_item_of(raw: Option<&Value>) -> Option<Object> {
    let raw = raw?.as_object()?;
    let id = str_of(raw.get("id"))?;
    let item = match str_of(raw.get("type"))? {
        "agentMessage" => object(vec![("id", json!(id)), ("type", json!("agent_message")), ("text", get(raw, "text"))]),
        "reasoning" => {
            let summary = raw.get("summary").and_then(Value::as_array);
            let parts = match summary {
                Some(s) if !s.is_empty() => raw.get("summary"),
                _ => raw.get("content"),
            };
            let text = match parts.and_then(Value::as_array) {
                Some(list) => list.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n\n"),
                None => String::new(),
            };
            object(vec![("id", json!(id)), ("type", json!("reasoning")), ("text", json!(text))])
        }
        "commandExecution" => object(vec![
            ("id", json!(id)),
            ("type", json!("command_execution")),
            ("command", get(raw, "command")),
            ("aggregated_output", raw.get("aggregatedOutput").filter(|v| !v.is_null()).cloned().unwrap_or(json!(""))),
            ("exit_code", get(raw, "exitCode")),
            ("status", snake(raw.get("status"))),
        ]),
        "fileChange" => {
            let changes: Vec<Value> = raw
                .get("changes")
                .and_then(Value::as_array)
                .map(|list| {
                    list.iter()
                        .filter_map(Value::as_object)
                        .map(|c| {
                            let kind = match c.get("kind") {
                                Some(Value::Object(k)) => get(k, "type"),
                                other => other.cloned().unwrap_or(Value::Null),
                            };
                            let mut change = object(vec![("path", get(c, "path")), ("kind", kind)]);
                            if let Some(diff) = c.get("diff").filter(|d| d.is_string()) {
                                change.insert("diff".into(), diff.clone());
                            }
                            Value::Object(change)
                        })
                        .collect()
                })
                .unwrap_or_default();
            object(vec![("id", json!(id)), ("type", json!("file_change")), ("status", snake(raw.get("status"))), ("changes", Value::Array(changes))])
        }
        "mcpToolCall" => object(vec![
            ("id", json!(id)),
            ("type", json!("mcp_tool_call")),
            ("server", get(raw, "server")),
            ("tool", get(raw, "tool")),
            ("arguments", get(raw, "arguments")),
            ("result", get(raw, "result")),
            ("error", get(raw, "error")),
            ("status", snake(raw.get("status"))),
        ]),
        "collabAgentToolCall" => {
            let mut states = Object::new();
            if let Some(map) = raw.get("agentsStates").and_then(Value::as_object) {
                for (k, v) in map {
                    let value = match v {
                        Value::Object(v) => json!({
                            "status": snake(v.get("status")),
                            "message": get(v, "message"),
                        }),
                        other => other.clone(),
                    };
                    states.insert(k.clone(), value);
                }
            }
            object(vec![
                ("id", json!(id)),
                ("type", json!("collab_tool_call")),
                ("tool", snake(raw.get("tool"))),
                ("status", snake(raw.get("status"))),
                ("sender_thread_id", get(raw, "senderThreadId")),
                ("receiver_thread_ids", get(raw, "receiverThreadIds")),
                ("prompt", get(raw, "prompt")),
                ("agents_states", Value::Object(states)),
            ])
        }
        "imageView" => object(vec![("id", json!(id)), ("type", json!("image_view")), ("path", get(raw, "path"))]),
        "imageGeneration" => object(vec![
            ("id", json!(id)),
            ("type", json!("image_generation")),
            ("path", get(raw, "savedPath")),
            ("prompt", get(raw, "revisedPrompt")),
            ("status", get(raw, "status")),
            ("error", raw.get("failure").filter(|f| f.is_object()).cloned().unwrap_or(Value::Null)),
        ]),
        "webSearch" => {
            let action = match raw.get("action") {
                Some(Value::Object(a)) => {
                    let mut a = a.clone();
                    let kind = snake(a.get("type"));
                    a.insert("type".into(), kind);
                    Value::Object(a)
                }
                _ => Value::Null,
            };
            object(vec![("id", json!(id)), ("type", json!("web_search")), ("query", get(raw, "query")), ("action", action)])
        }
        _ => return None,
    };
    Some(item)
}

#[cfg(test)]
mod activity_tests {
    use super::*;

    fn note(parser: &mut AppServerParser, method: &str, params: Value) -> Vec<ChatEvent> {
        parser.parse_notification(method, params.as_object().unwrap())
    }

    /// As Codex's app-server reported one sub-agent: activity items, the child's own thread, no agent states on `wait`.
    #[test]
    fn a_sub_agent_codex_reports_as_activity_gets_a_spawn_its_work_and_its_answer() {
        let mut parser = AppServerParser::default();
        note(&mut parser, "turn/started", json!({"threadId": "main"}));
        let started =
            json!({"type": "subAgentActivity", "id": "call_1", "kind": "started", "agentThreadId": "kid", "agentPath": "/root/read_readme"});
        let events = note(&mut parser, "item/started", json!({"threadId": "main", "item": started}));
        let spawn = match &events[0] {
            ChatEvent::ToolUseStarted { id, name, args } if name == "spawn_agent" && args["description"] == "read readme" => id.clone(),
            other => panic!("{other:?}"),
        };
        assert!(matches!(&events[1], ChatEvent::SubAgentLifecycle { id, phase: SubAgentPhase::Working, .. } if *id == spawn));
        let said =
            note(&mut parser, "item/completed", json!({"threadId": "kid", "item": {"type": "agentMessage", "id": "m1", "text": "# calc-app"}}));
        assert!(said.iter().all(|e| matches!(e, ChatEvent::SubAgentEvent { parent_tool_use_id, .. } if *parent_tool_use_id == spawn)));
        let done = json!({"type": "subAgentActivity", "id": "subagent-completed-1", "kind": "completed", "agentThreadId": "kid"});
        let events = note(&mut parser, "item/started", json!({"threadId": "main", "item": done.clone()}));
        assert!(matches!(&events[0], ChatEvent::ToolResult { id, result, is_error: false, .. } if *id == spawn && result == "# calc-app"));
        assert!(matches!(&events[1], ChatEvent::SubAgentLifecycle { phase: SubAgentPhase::Completed, result, .. } if result == "# calc-app"));
        assert!(note(&mut parser, "item/completed", json!({"threadId": "main", "item": done})).is_empty());
    }

    #[test]
    fn a_turn_codex_ends_as_interrupted_is_a_stopped_one() {
        let mut parser = AppServerParser::default();
        let events = note(&mut parser, "turn/completed", json!({"threadId": "main", "turn": {"id": "t", "status": "interrupted", "error": null}}));
        assert!(matches!(events[..], [ChatEvent::TurnAborted { .. }]));
    }
}
