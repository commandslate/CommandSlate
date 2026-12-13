// What Claude Code says about a `Workflow` run.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use super::event::{WorkflowAgentReport, WorkflowAgentState, WorkflowRunStatus};
use super::{dart_trim, num_to_int};

/// Whether [name] is the `Workflow` tool, with or without an MCP prefix.
pub fn is_workflow_tool_name(name: &str) -> bool {
    let bare = if name.contains("__") { name.rsplit("__").next().unwrap_or(name) } else { name };
    bare.to_lowercase() == "workflow"
}

/// A task status word as a run status; None for one that ends nothing.
pub fn run_status_of(status: Option<&Value>) -> Option<WorkflowRunStatus> {
    match status?.as_str()? {
        "pending" | "running" => Some(WorkflowRunStatus::Running),
        "completed" => Some(WorkflowRunStatus::Completed),
        "failed" => Some(WorkflowRunStatus::Failed),
        "stopped" | "killed" | "paused" => Some(WorkflowRunStatus::Stopped),
        _ => None,
    }
}

fn text(v: Option<&Value>) -> Option<String> {
    let t = dart_trim(v?.as_str()?);
    (!t.is_empty()).then(|| t.to_string())
}

/// What a roster holds: its phases (by index), agents and log lines.
pub struct Progress {
    pub phases: Vec<String>,
    pub agents: Vec<WorkflowAgentReport>,
    pub logs: Vec<String>,
}

/// The phases (by index), agents and log lines in a
/// roster.
pub fn parse_progress(raw: Option<&Value>) -> Progress {
    let mut phases: Vec<(i64, String)> = Vec::new();
    let mut agents = Vec::new();
    let mut logs = Vec::new();
    let Some(list) = raw.and_then(Value::as_array) else {
        return Progress { phases: Vec::new(), agents, logs };
    };
    for entry in list {
        let Some(entry) = entry.as_object() else {
            continue;
        };
        match entry.get("type").and_then(Value::as_str) {
            Some("workflow_log") => {
                if let Some(line) = text(entry.get("text")).or_else(|| text(entry.get("message"))) {
                    logs.push(line);
                }
            }
            Some("workflow_phase") => {
                let Some(title) = text(entry.get("title")) else {
                    continue;
                };
                let index = num_to_int(entry.get("index").filter(|v| v.is_number())).unwrap_or(phases.len() as i64);
                phases.push((index, title));
            }
            Some("workflow_agent") => {
                let id = text(entry.get("agentId"));
                let state = match entry.get("state").and_then(Value::as_str) {
                    Some("start") | Some("progress") => Some(if id.is_none() { WorkflowAgentState::Queued } else { WorkflowAgentState::Running }),
                    Some("done") => Some(WorkflowAgentState::Done),
                    Some("error") => Some(WorkflowAgentState::Failed),
                    _ => None,
                };
                let tool = text(entry.get("lastToolName"));
                let summary = text(entry.get("lastToolSummary"));
                agents.push(WorkflowAgentReport {
                    index: num_to_int(entry.get("index").filter(|v| v.is_number())),
                    agent_id: id,
                    label: text(entry.get("label")),
                    phase: text(entry.get("phaseTitle")),
                    state,
                    activity: match (tool, summary) {
                        (None, _) => None,
                        (Some(t), None) => Some(t),
                        (Some(t), Some(s)) => Some(format!("{t} {s}")),
                    },
                    result: result_text(entry.get("resultPreview")),
                    error: text(entry.get("error")),
                });
            }
            _ => {}
        }
    }
    phases.sort_by_key(|p| p.0);
    Progress { phases: phases.into_iter().map(|p| p.1).collect(), agents, logs }
}

/// A string as is, else an object's `summary`,
/// `result`, `text` or `answer`; a clipped JSON preview gives up its first
/// string value.
pub fn result_text(result: Option<&Value>) -> Option<String> {
    match result? {
        Value::String(s) => {
            let t = dart_trim(s);
            if t.is_empty() {
                return None;
            }
            if !t.starts_with('{') && !t.starts_with('[') {
                return Some(t.to_string());
            }
            match serde_json::from_str::<Value>(t) {
                Ok(v) => Some(result_text(Some(&v)).unwrap_or_else(|| t.to_string())),
                Err(_) => {
                    static CUT: OnceLock<Regex> = OnceLock::new();
                    let cut = CUT.get_or_init(|| Regex::new(r#"(?s)^\{\s*"\w+"\s*:\s*"(.*)$"#).unwrap());
                    let Some(m) = cut.captures(t) else {
                        return Some(t.to_string());
                    };
                    Some(m[1].replace(r"\n", " ").replace(r#"\""#, "\"").replace(r"\\", r"\"))
                }
            }
        }
        Value::Object(m) => ["summary", "result", "text", "answer"].iter().find_map(|k| result_text(m.get(*k))),
        _ => None,
    }
}
