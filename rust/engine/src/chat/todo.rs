// An agent's plan: Codex's todo list and plan updates, and Grok's ACP plan.

use serde_json::Value;

use super::event::{TodoItem, TodoStatus};
use super::{collapse_js_ws, dart_num_string, dart_trim, is_js_space};

/// Anything unrecognised is pending.
pub fn status_from_wire(raw: Option<&Value>) -> TodoStatus {
    let text = match raw.and_then(Value::as_str) {
        Some(s) => {
            let lower = dart_trim(s).to_lowercase();
            let mut out = String::new();
            let mut run = false;
            for c in lower.chars() {
                if c == '-' || is_js_space(c) {
                    if !run {
                        out.push('_');
                    }
                    run = true;
                } else {
                    out.push(c);
                    run = false;
                }
            }
            out
        }
        None => String::new(),
    };
    match text.as_str() {
        "in_progress" | "inprogress" | "active" | "working" => TodoStatus::InProgress,
        "completed" | "complete" | "done" => TodoStatus::Completed,
        _ => TodoStatus::Pending,
    }
}

/// The first value present and not null.
fn first_present<'a>(m: &'a serde_json::Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| m.get(*k).filter(|v| !v.is_null()))
}

/// None when the item carries no list.
pub fn parse_codex_todos(raw: Option<&Value>) -> Option<Vec<TodoItem>> {
    let item = raw?.as_object()?;
    let list = first_present(item, &["items", "plan", "entries", "todos"])?.as_array()?;
    Some(plan_entries(list))
}

/// None when the update is not a plan.
pub fn parse_acp_plan(update: &serde_json::Map<String, Value>) -> Option<Vec<TodoItem>> {
    let kind = first_present(update, &["sessionUpdate", "type"]).and_then(Value::as_str);
    if kind != Some("plan") && kind != Some("plan_update") {
        return None;
    }
    let raw = first_present(update, &["entries", "plan"]);
    let entries = match raw {
        Some(Value::Object(m)) => m.get("entries"),
        other => other,
    };
    Some(plan_entries(entries?.as_array()?))
}

/// A `TodoWrite` call's list, the running step in its
/// `activeForm`. None when the call carries no list.
pub fn parse_claude_todos(args: &serde_json::Map<String, Value>) -> Option<Vec<TodoItem>> {
    let list = args.get("todos")?.as_array()?;
    let mut out = Vec::new();
    for entry in list.iter().filter_map(Value::as_object) {
        let status = status_from_wire(entry.get("status"));
        let shown = if status == TodoStatus::InProgress { first_present(entry, &["activeForm", "content"]) } else { entry.get("content") };
        let item = TodoItem { text: text(shown), status, key: Some(text(entry.get("content"))) };
        if !item.text.is_empty() {
            out.push(item);
        }
    }
    Some(out)
}

fn plan_entries(raw: &[Value]) -> Vec<TodoItem> {
    let mut out = Vec::new();
    for entry in raw.iter().filter_map(Value::as_object) {
        if is_cancelled(entry.get("status")) {
            continue;
        }
        let text = text(first_present(entry, &["text", "content", "step"]));
        if text.is_empty() {
            continue;
        }
        out.push(TodoItem {
            text,
            status: if entry.get("completed") == Some(&Value::Bool(true)) { TodoStatus::Completed } else { status_from_wire(entry.get("status")) },
            key: id_of(entry.get("id")),
        });
    }
    out
}

fn is_cancelled(status: Option<&Value>) -> bool {
    status.and_then(Value::as_str).map(|s| dart_trim(s).to_lowercase()).is_some_and(|t| t == "cancelled" || t == "canceled")
}

fn id_of(raw: Option<&Value>) -> Option<String> {
    match raw? {
        Value::String(s) if !dart_trim(s).is_empty() => Some(dart_trim(s).to_string()),
        Value::Number(n) => Some(dart_num_string(n)),
        _ => None,
    }
}

fn text(raw: Option<&Value>) -> String {
    match raw.and_then(Value::as_str) {
        Some(s) => dart_trim(&collapse_js_ws(s)).to_string(),
        None => String::new(),
    }
}
