// The Agent Client Protocol wire every ACP harness (Grok, Antigravity) shares:
// JSON-RPC lines into `ChatEvent`s, with the child
// sessions a spawn makes routed into `SubAgentEvent`.
// Each harness's own extras (Grok's
// headless stream) live in its file beside this one.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::{json, Value};

use super::event::{ChatEvent, Object, SubAgentPhase};
use super::{dart_trim, non_empty, str_of, todo};
use crate::protocol::dart_json;

/// The tool Grok spawns a sub-agent with, lower-cased.
pub const SPAWN_TOOL_NAME: &str = "spawn_subagent";

/// Whether [line] is a JSON-RPC message, the cheap look ahead of a parse.
pub fn is_json_rpc(line: &str) -> bool {
    line.contains("\"jsonrpc\"")
}

/// One decoded JSON-RPC line (`AcpMessage`).
pub struct AcpMessage {
    pub id: Value,
    pub method: Option<String>,
    pub params: Option<Object>,
    pub result: Option<Object>,
    pub error: Option<Object>,
    pub has_result: bool,
}

impl AcpMessage {
    pub fn is_response(&self) -> bool {
        self.has_result
    }

    pub fn is_request(&self) -> bool {
        !self.has_result && !self.id.is_null() && self.method.is_some()
    }

    pub fn is_notification(&self) -> bool {
        !self.has_result && self.id.is_null() && self.method.is_some()
    }
}

/// None for a blank, non-JSON or non-object line.
pub fn decode_acp_line(line: &str) -> Option<AcpMessage> {
    let trimmed = dart_trim(line);
    if trimmed.is_empty() {
        return None;
    }
    let Ok(Value::Object(m)) = serde_json::from_str::<Value>(trimmed) else {
        return None;
    };
    let obj = |k: &str| m.get(k).and_then(Value::as_object).cloned();
    Some(AcpMessage {
        id: m.get("id").cloned().unwrap_or(Value::Null),
        method: str_of(m.get("method")).map(str::to_string),
        params: obj("params"),
        result: obj("result"),
        error: obj("error"),
        has_result: m.contains_key("result") || m.contains_key("error"),
    })
}

/// An update through [map_update], a closing
/// response as its notice and `TurnComplete`.
pub fn parse_acp_transcript_line(message: &AcpMessage, mut map_update: impl FnMut(&Object) -> Vec<ChatEvent>) -> Vec<ChatEvent> {
    if message.is_notification() {
        return match (&message.method, &message.params) {
            (Some(m), Some(p)) if m == "session/update" => map_update(p),
            _ => Vec::new(),
        };
    }
    let Some(result) = message.result.as_ref().filter(|_| message.is_response()) else {
        return Vec::new();
    };
    let Some(stop) = result.get("stopReason").filter(|v| !v.is_null()) else {
        return Vec::new();
    };
    // ACP's answer to a turn its client cancelled.
    if str_of(Some(stop)) == Some("cancelled") {
        return vec![ChatEvent::TurnAborted { reason: None }];
    }
    let mut out: Vec<ChatEvent> = stop_reason_notice(Some(stop)).map(ChatEvent::error).into_iter().collect();
    out.push(ChatEvent::TurnComplete { usage: usage_from_prompt_meta(result.get("_meta")) });
    out
}

/// A notice for a turn that ended early.
pub fn stop_reason_notice(stop: Option<&Value>) -> Option<&'static str> {
    match str_of(stop)? {
        "max_tokens" => Some("The turn stopped early: the model hit its output token limit."),
        "max_turn_requests" => Some("The turn stopped early: the model hit its request limit for one turn."),
        "refusal" => Some("The model refused to continue this turn."),
        _ => None,
    }
}

/// Usage from a prompt's `_meta`, with `costUsdTicks` as `total_cost_usd`.
pub fn usage_from_prompt_meta(meta: Option<&Value>) -> Option<Object> {
    let meta = meta?.as_object()?;
    let mut out = Object::new();
    match meta.get("usage") {
        Some(Value::Object(u)) => out.extend(u.clone()),
        _ => {
            for key in ["inputTokens", "outputTokens", "totalTokens", "cachedReadTokens", "reasoningTokens"] {
                if let Some(v) = meta.get(key).filter(|v| v.is_number()) {
                    out.insert(key.into(), v.clone());
                }
            }
        }
    }
    if let Some(ticks) = out.get("costUsdTicks").and_then(Value::as_f64) {
        out.insert("total_cost_usd".into(), json!(ticks / 1e10));
    }
    (!out.is_empty()).then_some(out)
}

/// Replayed history is suppressed.
pub fn map_session_update(params: &Object) -> Vec<ChatEvent> {
    if is_replay(params) {
        return Vec::new();
    }
    let Some(update) = params.get("update").and_then(Value::as_object) else {
        return Vec::new();
    };
    match str_of(update.get("sessionUpdate")) {
        Some("agent_message_chunk") => {
            let text = content_text(update.get("content"));
            if text.is_empty() {
                Vec::new()
            } else {
                vec![ChatEvent::AssistantTextDelta(text.to_string())]
            }
        }
        Some("agent_thought_chunk") => {
            let text = content_text(update.get("content"));
            if text.is_empty() {
                Vec::new()
            } else {
                vec![ChatEvent::Thinking { text: text.to_string(), is_delta: true }]
            }
        }
        Some("tool_call") => tool_call_events(update),
        Some("tool_call_update") => tool_call_update_events(update),
        Some("plan" | "plan_update") => todo::parse_acp_plan(update).map(ChatEvent::PlanUpdated).into_iter().collect(),
        _ => Vec::new(),
    }
}

fn is_replay(params: &Object) -> bool {
    params.get("_meta").and_then(Value::as_object).is_some_and(|m| m.get("isReplay") == Some(&Value::Bool(true)))
}

/// The first of two keys that is present and not null.
pub(crate) fn either<'a>(m: &'a Object, a: &str, b: &str) -> Option<&'a Value> {
    m.get(a).filter(|v| !v.is_null()).or_else(|| m.get(b))
}

fn update_param<'a>(update: &'a Object, key: &str) -> Option<&'a Value> {
    update.get("_meta")?.as_object()?.get("updateParams")?.as_object()?.get(key)
}

fn status(update: &Object) -> Option<&str> {
    let s = update.get("status").filter(|v| !v.is_null()).or_else(|| update_param(update, "status"));
    str_of(s)
}

fn tool_name(update: &Object) -> String {
    if let Some(named) = str_of(either(update, "toolName", "name")) {
        let t = dart_trim(named);
        if !t.is_empty() {
            return t.to_string();
        }
    }
    let kind = update.get("kind").filter(|v| !v.is_null()).or_else(|| update_param(update, "kind"));
    match str_of(kind) {
        Some("edit") => return "edit".into(),
        Some("execute") => return "run_terminal_command".into(),
        _ => {}
    }
    if let Some(title) = non_empty(update.get("title")) {
        return title.to_string();
    }
    non_empty(kind).unwrap_or("tool").to_string()
}

/// A `use_tool` call as the MCP tool it calls.
pub fn unwrap_use_tool(name: String, raw_input: Option<&Value>) -> (String, Option<Value>) {
    let passthrough = (name.clone(), raw_input.cloned());
    if name != "use_tool" {
        return passthrough;
    }
    let Some(input) = raw_input.and_then(Value::as_object) else {
        return passthrough;
    };
    let Some(tool) = str_of(input.get("tool_name")).map(dart_trim).filter(|t| !t.is_empty()) else {
        return passthrough;
    };
    let inner = match input.get("tool_input") {
        Some(Value::Object(m)) => Value::Object(m.clone()),
        // Some models hand the arguments over as their JSON text.
        Some(Value::String(s)) => match serde_json::from_str::<Value>(s) {
            Ok(Value::Object(m)) => Value::Object(m),
            _ => Value::Object(Object::new()),
        },
        _ => Value::Object(Object::new()),
    };
    (format!("mcp__{tool}"), Some(inner))
}

/// `Agent` for a spawn under another title.
pub fn spawn_tool_name_for(title: &str, raw_input: Option<&Value>) -> Option<&'static str> {
    let input = raw_input?.as_object()?;
    let lower = title.to_lowercase();
    if lower == SPAWN_TOOL_NAME || lower == "agent" {
        return None;
    }
    for key in ["prompt", "subagent_type", "description"] {
        if !input.get(key).is_some_and(Value::is_string) {
            return None;
        }
    }
    Some("Agent")
}

/// A `tool_call` opens the step, with its result when
/// it arrives already terminal.
pub fn tool_call_events(update: &Object) -> Vec<ChatEvent> {
    let Some(id) = non_empty(update.get("toolCallId")) else {
        return Vec::new();
    };
    let (titled, raw_input) = unwrap_use_tool(tool_name(update), update.get("rawInput"));
    let name = spawn_tool_name_for(&titled, raw_input.as_ref()).map(str::to_string).unwrap_or(titled);
    let mut args = match &raw_input {
        Some(Value::Object(m)) => m.clone(),
        _ => Object::new(),
    };
    if name.to_lowercase() == "agent" {
        args.insert("output_available".into(), json!(false));
    }
    let mut out = vec![ChatEvent::ToolUseStarted { id: id.to_string(), name, args }];
    let status = status(update);
    if matches!(status, Some("completed" | "failed")) {
        out.push(ChatEvent::ToolResult {
            id: id.to_string(),
            result: tool_result_text(update),
            is_error: status == Some("failed"),
            completes_sub_agent: true,
            patch: acp_diff_patch(update.get("content")),
            tool_use_result: None,
        });
    }
    out
}

/// Only a terminal status resolves the step.
pub fn tool_call_update_events(update: &Object) -> Vec<ChatEvent> {
    let Some(id) = non_empty(update.get("toolCallId")) else {
        return Vec::new();
    };
    let status = status(update);
    if !matches!(status, Some("completed" | "failed")) {
        let partial = tool_content_text(update);
        if partial.is_empty() {
            return Vec::new();
        }
        return vec![ChatEvent::ToolProgress { id: id.to_string(), output: Some(partial), elapsed_seconds: None, replace: true, args: None }];
    }
    let mut out = Vec::new();
    if let Some(args) = inner_input(update.get("rawInput")).filter(|a| !a.is_empty()) {
        out.push(ChatEvent::ToolProgress { id: id.to_string(), output: None, elapsed_seconds: None, replace: false, args: Some(args) });
    }
    out.push(ChatEvent::ToolResult {
        id: id.to_string(),
        result: tool_result_text(update),
        is_error: status == Some("failed"),
        completes_sub_agent: true,
        patch: acp_diff_patch(update.get("content")),
        tool_use_result: None,
    });
    out
}

fn inner_input(raw: Option<&Value>) -> Option<Object> {
    let raw = raw?.as_object()?;
    if raw.get("tool_name").is_some_and(Value::is_string) {
        if let Some(Value::Object(inner)) = raw.get("tool_input") {
            return Some(inner.clone());
        }
    }
    Some(raw.clone())
}

/// The `text` of an ACP content block, or "".
fn content_text(content: Option<&Value>) -> &str {
    content.and_then(Value::as_object).and_then(|m| str_of(m.get("text"))).unwrap_or("")
}

fn tool_content_text(update: &Object) -> String {
    let Some(content) = update.get("content").and_then(Value::as_array) else {
        return String::new();
    };
    let mut buf = String::new();
    for block in content {
        let Some(b) = block.as_object() else {
            continue;
        };
        let inner = b.get("content").filter(|v| v.is_object()).unwrap_or(block);
        buf.push_str(content_text(Some(inner)));
    }
    buf
}

fn tool_result_text(update: &Object) -> String {
    // A finished Grok sub-agent's answer on its own: the content repeats it
    // with a trailer of ids written for the model.
    let raw = update.get("rawOutput").and_then(Value::as_object);
    if let Some(answer) = raw.filter(|r| str_of(r.get("type")) == Some("SubagentCompleted")).and_then(|r| str_of(r.get("output"))) {
        return answer.trim_end().to_string();
    }
    let text = tool_content_text(update);
    if !text.is_empty() {
        return text;
    }
    match update.get("rawOutput") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        // Nothing to show: `agy` answers a write with `{}`.
        Some(Value::Object(m)) if m.is_empty() => String::new(),
        Some(raw) => tagged_output(raw).unwrap_or_else(|| dart_json(raw)),
    }
}

/// The words in one of Grok's tagged results, `{"type": "ListDir",
/// "Content": {"content": …}}`: what it listed, or what it told the model.
fn tagged_output(raw: &Value) -> Option<String> {
    let raw = raw.as_object().filter(|m| m.len() == 2 && m.get("type").is_some_and(Value::is_string))?;
    let body = raw.values().find_map(Value::as_object)?;
    ["content", "tool_output_for_prompt", "summary_for_prompt"]
        .iter()
        .find_map(|key| non_empty(body.get(*key)))
        .map(|text| text.trim_end().to_string())
}

/// The `diff` content blocks as one unified diff, or None
/// when none of them change a line.
pub fn acp_diff_patch(content: Option<&Value>) -> Option<String> {
    let content = content?.as_array()?;
    let mut out = String::new();
    let mut any = false;
    for block in content.iter().filter_map(Value::as_object) {
        if str_of(block.get("type")) != Some("diff") {
            continue;
        }
        let old = str_of(block.get("oldText"));
        let new = str_of(block.get("newText"));
        if old.is_none() && new.is_none() {
            continue;
        }
        let before = old.unwrap_or("");
        let after = new.unwrap_or("");
        let rows = if before.is_empty() {
            diff_lines(after).into_iter().map(|l| DiffRow { kind: DiffKind::Added, text: l }).collect()
        } else {
            line_diff(before, after)
        };
        if !rows.iter().any(|r| matches!(r.kind, DiffKind::Added | DiffKind::Removed)) {
            continue;
        }
        any = true;
        let name = non_empty(block.get("path")).unwrap_or("file");
        out.push_str(&format!("--- a/{name}\n+++ b/{name}\n@@ -1 +1 @@\n"));
        for row in rows {
            let mark = match row.kind {
                DiffKind::Added => '+',
                DiffKind::Removed => '-',
                DiffKind::Context => ' ',
            };
            out.push(mark);
            out.push_str(&row.text);
            out.push('\n');
        }
    }
    if !any {
        return None;
    }
    Some(super::utf16_prefix(&out, 120_000).to_string())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiffKind {
    Added,
    Removed,
    Context,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DiffRow {
    pub kind: DiffKind,
    pub text: String,
}

/// `diffLines`: CRLF-tolerant, without the empty line a final newline leaves.
pub fn diff_lines(text: &str) -> Vec<String> {
    let mut lines: Vec<String> = text.replace("\r\n", "\n").split('\n').map(str::to_string).collect();
    if lines.len() > 1 && lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    lines
}

/// An LCS line diff, removals ahead of their additions; past
/// 250,000 cells, all of before out and all of after in.
pub fn line_diff(before: &str, after: &str) -> Vec<DiffRow> {
    let a = diff_lines(before);
    let b = diff_lines(after);
    let row = |kind, text: &String| DiffRow { kind, text: text.clone() };
    if a.len() * b.len() > 250_000 {
        return a.iter().map(|l| row(DiffKind::Removed, l)).chain(b.iter().map(|l| row(DiffKind::Added, l))).collect();
    }
    let (n, m) = (a.len(), b.len());
    let mut lcs = vec![vec![0u32; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i][j] = if a[i] == b[j] { lcs[i + 1][j + 1] + 1 } else { lcs[i + 1][j].max(lcs[i][j + 1]) };
        }
    }
    let mut out = Vec::new();
    let mut adds = Vec::new();
    let (mut i, mut j) = (0, 0);
    while i < n || j < m {
        if i < n && j < m && a[i] == b[j] {
            out.append(&mut adds);
            out.push(row(DiffKind::Context, &a[i]));
            i += 1;
            j += 1;
        } else if j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j]) {
            adds.push(row(DiffKind::Added, &b[j]));
            j += 1;
        } else {
            out.push(row(DiffKind::Removed, &a[i]));
            i += 1;
        }
    }
    out.append(&mut adds);
    out
}

/// Each of [events] as a sub-agent's, under the call that spawned it.
pub fn wrap(key: &str, events: Vec<ChatEvent>) -> Vec<ChatEvent> {
    events.into_iter().map(|inner| ChatEvent::SubAgentEvent { parent_tool_use_id: key.to_string(), inner: Box::new(inner) }).collect()
}

/// One session's updates, a Grok child's wrapped in
/// `SubAgentEvent` and keyed by the call that spawned it.
#[derive(Default)]
pub struct SubAgentRouter {
    pending_spawn_calls: Vec<String>,
    ambiguous_spawns: bool,
    finished_subagents: HashSet<String>,
    started_subagents: HashSet<String>,
    background_spawns: HashMap<String, bool>,
    key_by_subagent: IndexMap<String, String>,
    key_by_child_session: HashMap<String, String>,
}

impl SubAgentRouter {
    pub fn child_key(&self, session_id: &str) -> Option<&str> {
        self.key_by_child_session.get(session_id).map(String::as_str)
    }

    /// The spawn call a line that names no session belongs to. Grok's headless
    /// stream prints a foreground child's lines untagged between the call and
    /// its result, while the parent waits. None for the spawn's own updates and
    /// for the parent's other calls of the same reply, whose ids share its stem.
    pub fn foreground_child(&self, update: &Object) -> Option<String> {
        let [key] = self.pending_spawn_calls.as_slice() else {
            return None;
        };
        if self.ambiguous_spawns || self.background_spawns.get(key) != Some(&false) {
            return None;
        }
        if let Some(call) = str_of(update.get("toolCallId")) {
            let stem = |id: &str| id.rsplit_once('-').map(|(stem, _)| stem.to_string());
            if call == key || (stem(call).is_some() && stem(call) == stem(key)) {
                return None;
            }
        }
        Some(key.clone())
    }

    /// An update for a session that is neither
    /// [live_session_id] nor a known child yields nothing; None trusts all.
    pub fn map_session_update(&mut self, params: &Object, live_session_id: Option<&str>) -> Vec<ChatEvent> {
        if is_replay(params) {
            return Vec::new();
        }
        if let Some(sid) = non_empty(params.get("sessionId")) {
            if let Some(key) = self.key_by_child_session.get(sid).cloned() {
                return wrap(&key, map_session_update(params));
            }
            if live_session_id.is_some_and(|live| live != sid) {
                return Vec::new();
            }
        }
        let Some(update) = params.get("update").and_then(Value::as_object) else {
            return Vec::new();
        };
        self.map_own_update(update, || map_session_update(params))
    }

    /// [fallback] renders everything but sub-agent lifecycle.
    pub fn map_own_update(&mut self, update: &Object, fallback: impl FnOnce() -> Vec<ChatEvent>) -> Vec<ChatEvent> {
        match str_of(either(update, "sessionUpdate", "type")) {
            Some("tool_call") => {
                let events = fallback();
                for event in &events {
                    if let ChatEvent::ToolUseStarted { id, name, args } = event {
                        if name.to_lowercase() == SPAWN_TOOL_NAME {
                            self.background_spawns.insert(
                                id.clone(),
                                // Grok's own spawn tool says `background`. Unsaid, a spawn waits on its
                                // child: Grok 1.0.106 leaves the flag out of a foreground spawn.
                                ["run_in_background", "background"].iter().any(|k| args.get(*k) == Some(&Value::Bool(true))),
                            );
                            if !self.pending_spawn_calls.contains(id) {
                                self.pending_spawn_calls.push(id.clone());
                                if self.pending_spawn_calls.len() > 1 {
                                    self.ambiguous_spawns = true;
                                }
                            }
                        }
                    }
                }
                self.tool_results(update, events)
            }
            Some("subagent_spawned") => self.spawned(update),
            Some("subagent_finished") => self.finished(update),
            Some("subagent_progress") => {
                let Some(id) = str_of(update.get("subagent_id")) else {
                    return Vec::new();
                };
                let Some(key) = self.key_by_subagent.get(id) else {
                    return Vec::new();
                };
                if self.finished_subagents.contains(id) {
                    return Vec::new();
                }
                vec![lifecycle(key, id, SubAgentPhase::Working, false, "")]
            }
            Some("tool_call_update") => {
                let events = fallback();
                self.tool_results(update, events)
            }
            _ => fallback(),
        }
    }

    fn tool_results(&mut self, update: &Object, events: Vec<ChatEvent>) -> Vec<ChatEvent> {
        let mut out = Vec::new();
        for event in events {
            let ChatEvent::ToolResult { id, result, is_error, .. } = &event else {
                out.push(event);
                continue;
            };
            let Some(&background) = self.background_spawns.get(id) else {
                out.push(event);
                continue;
            };
            let (id, result, is_error) = (id.clone(), result.clone(), *is_error);
            let raw = update.get("rawOutput").and_then(Value::as_object);
            if let Some(sub) = raw.and_then(|r| str_of(r.get("subagent_id"))) {
                self.key_by_subagent.entry(sub.to_string()).or_insert_with(|| id.clone());
            }
            // Grok names what its result is: a child that finished ends it, whatever the call said.
            let terminal = is_error
                || match raw.and_then(|r| str_of(r.get("type"))) {
                    Some("SubagentCompleted") => true,
                    Some(kind) if kind.starts_with("Subagent") => false,
                    _ => !background,
                };
            let runs: Vec<String> = self.key_by_subagent.iter().filter(|(_, key)| **key == id).map(|(sub, _)| sub.clone()).collect();
            out.push(ChatEvent::ToolResult {
                id: id.clone(),
                result: result.clone(),
                is_error,
                completes_sub_agent: terminal && runs.is_empty(),
                patch: None,
                tool_use_result: None,
            });
            if let Some(at) = self.pending_spawn_calls.iter().position(|c| *c == id) {
                self.pending_spawn_calls.remove(at);
            }
            if !terminal {
                continue;
            }
            for run in runs {
                if self.finished_subagents.insert(run.clone()) {
                    let phase = if is_error { SubAgentPhase::Failed } else { SubAgentPhase::Completed };
                    out.push(lifecycle(&id, &run, phase, false, &result));
                }
            }
        }
        out
    }

    fn spawned(&mut self, update: &Object) -> Vec<ChatEvent> {
        let Some(id) = non_empty(update.get("subagent_id")).map(str::to_string) else {
            return Vec::new();
        };
        let known = self.key_by_subagent.get(&id).cloned();
        let key = match &known {
            Some(k) => k.clone(),
            None if !self.ambiguous_spawns && self.pending_spawn_calls.len() == 1 => self.pending_spawn_calls.remove(0),
            None => id.clone(),
        };
        self.key_by_subagent.insert(id.clone(), key.clone());
        if let Some(child) = non_empty(update.get("child_session_id")) {
            self.key_by_child_session.insert(child.to_string(), key.clone());
        }
        if !self.started_subagents.insert(id.clone()) || self.finished_subagents.contains(&id) {
            return Vec::new();
        }
        let mut out = Vec::new();
        if key == id && known.is_none() {
            let mut args = Object::new();
            if let Some(t) = non_empty(update.get("subagent_type")) {
                args.insert("subagent_type".into(), json!(t));
            }
            if let Some(d) = non_empty(update.get("description")) {
                args.insert("description".into(), json!(d));
            }
            out.push(ChatEvent::ToolUseStarted { id: key.clone(), name: SPAWN_TOOL_NAME.into(), args });
        }
        out.push(lifecycle(&key, &id, SubAgentPhase::Working, true, ""));
        out
    }

    fn finished(&mut self, update: &Object) -> Vec<ChatEvent> {
        let Some(id) = non_empty(update.get("subagent_id")).map(str::to_string) else {
            return Vec::new();
        };
        let Some(key) = self.key_by_subagent.get(&id).cloned() else {
            return Vec::new();
        };
        if !self.finished_subagents.insert(id.clone()) {
            return Vec::new();
        }
        let present = |k: &str| update.get(k).is_some_and(|v| !v.is_null());
        let failed = present("error") || str_of(update.get("status")) == Some("failed") || present("error_kind");
        let text = match non_empty(either(update, "result", "message")) {
            Some(t) => t.to_string(),
            None if failed => "The sub-agent failed.".into(),
            None => "The sub-agent finished.".into(),
        };
        let phase = if failed { SubAgentPhase::Failed } else { SubAgentPhase::Completed };
        vec![
            ChatEvent::ToolResult {
                id: key.clone(),
                result: text.clone(),
                is_error: failed,
                completes_sub_agent: false,
                patch: None,
                tool_use_result: None,
            },
            lifecycle(&key, &id, phase, false, &text),
        ]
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
