// The agent's own plan as one checklist per turn (plan1): Claude's
// `TodoWrite` and its `TaskCreate` / `TaskUpdate` / `TaskList` calls, Codex's
// `update_plan` call and its plan updates, Grok's `todo_write` and its plan
// line. The turn's first plan step carries the plan as the turn last left
// it (`plan`); every later plan step of the turn is `planUpdate`, drawn by
// that one checklist.

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::chat::event::{TodoItem, TodoStatus};
use crate::chat::todo::{parse_claude_todos, parse_codex_todos, status_from_wire};
use crate::chat::{collapse_js_ws, dart_num_string, dart_trim};

/// The first key present and not null.
fn pick<'a>(m: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| m.get(*k).filter(|v| !v.is_null()))
}

/// Whitespace runs collapsed, trimmed; empty when not a string.
fn text(raw: Option<&Value>) -> String {
    match raw.and_then(Value::as_str) {
        Some(s) => dart_trim(&collapse_js_ws(s)).to_string(),
        None => String::new(),
    }
}

fn text_or_none(raw: Option<&Value>) -> Option<String> {
    Some(text(raw)).filter(|t| !t.is_empty())
}

/// The value as trimmed text, empty when absent.
fn stringify(raw: Option<&Value>) -> String {
    let s = match raw {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => dart_num_string(n),
        Some(Value::Bool(b)) => b.to_string(),
        Some(other) => other.to_string(),
    };
    dart_trim(&s).to_string()
}

fn active_form(args: &Map<String, Value>) -> Option<String> {
    text_or_none(pick(args, &["activeForm", "active_form"]))
}

/// The tool's own name, lower-cased.
fn bare_lower(name: &str) -> String {
    name.rsplit("__").next().unwrap_or(name).to_lowercase()
}

/// A name lower-cased with underscores dropped.
fn bare_plain(name: &str) -> String {
    bare_lower(name).replace('_', "")
}

/// Whether a call to [name] is a plan step: its checklist, not a row of its own.
pub fn is_plan_tool(name: &str) -> bool {
    matches!(bare_plain(name).as_str(), "todowrite" | "updateplan" | "taskcreate" | "taskupdate" | "tasklist")
}

#[derive(Clone, Debug)]
struct Task {
    subject: String,
    active_form: Option<String>,
    status: TodoStatus,
}

/// `ClaudeTaskList`: Claude's task tools kept as the same plan. A create's id
/// is guessed until its result says it; an update naming an id not yet in
/// the plan waits for it.
#[derive(Clone, Debug, Default)]
pub struct ClaudeTaskList {
    tasks: IndexMap<String, Task>,
    guessed: HashMap<String, String>,
    waiting: HashMap<String, Map<String, Value>>,
    lists: HashSet<String>,
    /// Ids handed out so far; the next is this plus one.
    issued: u64,
}

impl ClaudeTaskList {
    /// The plan after call [call_id] to [name], or None when it is not a task
    /// call or changes nothing.
    pub fn on_call(&mut self, call_id: &str, name: &str, args: &Map<String, Value>) -> Option<Vec<TodoItem>> {
        match bare_lower(name).as_str() {
            "taskcreate" => {
                let subject = text(pick(args, &["subject", "content"]));
                if subject.is_empty() {
                    return None;
                }
                self.issued += 1;
                let id = self.issued.to_string();
                self.guessed.insert(call_id.to_string(), id.clone());
                self.tasks.insert(id.clone(), Task { subject, active_form: active_form(args), status: TodoStatus::Pending });
                self.apply_waiting(&id);
                Some(self.todos())
            }
            "taskupdate" => self.update(args).then(|| self.todos()),
            "tasklist" => {
                self.lists.insert(call_id.to_string());
                None
            }
            _ => None,
        }
    }

    /// A task tool's result ([output] is Claude's `tool_use_result`). The
    /// plan when it changed.
    pub fn on_result(&mut self, call_id: &str, result: Option<&str>, is_error: bool, output: Option<&Map<String, Value>>) -> Option<Vec<TodoItem>> {
        if self.lists.remove(call_id) {
            if is_error {
                return None;
            }
            let listed = listed(result, output)?;
            self.tasks = listed;
            self.waiting.clear();
            self.guessed.clear();
            return Some(self.todos());
        }
        let Some(guessed) = self.guessed.remove(call_id) else {
            return self.apply_status_change(output).then(|| self.todos());
        };
        let Some(result) = result.filter(|_| !is_error) else {
            self.tasks.shift_remove(&guessed);
            self.waiting.remove(&guessed);
            return Some(self.todos());
        };
        let said = match created_id(result, output) {
            Some(said) if said != guessed => said,
            _ => return self.apply_waiting(&guessed).then(|| self.todos()),
        };
        let entries = std::mem::take(&mut self.tasks);
        self.tasks = entries.into_iter().map(|(k, v)| if k == guessed { (said.clone(), v) } else { (k, v) }).collect();
        if let Some(moved) = self.waiting.remove(&guessed) {
            self.waiting.insert(said.clone(), moved);
        }
        if let Ok(n) = said.parse::<u64>() {
            if n > self.issued {
                self.issued = n;
            }
        }
        self.apply_waiting(&said);
        Some(self.todos())
    }

    /// [items] is the whole plan (a `TodoWrite`, a snapshot): later task-tool
    /// calls build on it.
    pub fn take_over(&mut self, items: &[TodoItem]) {
        self.tasks.clear();
        self.guessed.clear();
        self.waiting.clear();
        self.lists.clear();
        for item in items {
            let key = item.key().to_string();
            self.tasks
                .insert(key.clone(), Task { subject: key.clone(), active_form: (item.text != key).then(|| item.text.clone()), status: item.status });
        }
    }

    pub fn todos(&self) -> Vec<TodoItem> {
        self.tasks
            .iter()
            .map(|(id, t)| TodoItem {
                text: match (&t.active_form, t.status) {
                    (Some(active), TodoStatus::InProgress) => active.clone(),
                    _ => t.subject.clone(),
                },
                status: t.status,
                key: Some(id.clone()),
            })
            .collect()
    }

    fn update(&mut self, args: &Map<String, Value>) -> bool {
        let mut id = stringify(pick(args, &["taskId", "id", "task_id"]));
        if !self.tasks.contains_key(&id) {
            let named = self.id_for(args.get("subject")).or_else(|| self.id_for(Some(&json!(id))));
            match named {
                Some(named) => id = named,
                None if !id.is_empty() => {
                    self.waiting.insert(id, args.clone());
                    return false;
                }
                None => return false,
            }
        }
        self.write(&id, args)
    }

    fn write(&mut self, id: &str, args: &Map<String, Value>) -> bool {
        let Some(task) = self.tasks.get(id) else {
            return false;
        };
        let status = args.get("status").filter(|v| !v.is_null());
        if status.and_then(Value::as_str) == Some("deleted") {
            self.tasks.shift_remove(id);
            return true;
        }
        let next = Task {
            subject: text_or_none(args.get("subject")).unwrap_or_else(|| task.subject.clone()),
            active_form: active_form(args).or_else(|| task.active_form.clone()),
            status: match status {
                None => task.status,
                Some(s) => status_from_wire(Some(s)),
            },
        };
        self.tasks.insert(id.to_string(), next);
        true
    }

    fn apply_waiting(&mut self, id: &str) -> bool {
        match self.waiting.remove(id) {
            Some(args) => self.write(id, &args),
            None => false,
        }
    }

    fn id_for(&self, raw: Option<&Value>) -> Option<String> {
        let t = text(raw);
        if t.is_empty() {
            return None;
        }
        if self.tasks.contains_key(&t) {
            return Some(t);
        }
        let mut found = None;
        for (id, task) in &self.tasks {
            if task.subject != t {
                continue;
            }
            if found.is_some() {
                return None;
            }
            found = Some(id.clone());
        }
        found
    }

    fn apply_status_change(&mut self, output: Option<&Map<String, Value>>) -> bool {
        let Some(data) = data(output) else {
            return false;
        };
        let Some(change) = data.get("statusChange").and_then(Value::as_object) else {
            return false;
        };
        let id = stringify(data.get("taskId"));
        let Some(to) = change.get("to").filter(|v| !v.is_null()) else {
            return false;
        };
        if id.is_empty() || !self.tasks.contains_key(&id) {
            return false;
        }
        let mut args = Map::new();
        args.insert("status".into(), to.clone());
        self.write(&id, &args)
    }
}

/// The result's `data`, else the result itself.
fn data(output: Option<&Map<String, Value>>) -> Option<&Map<String, Value>> {
    let output = output?;
    match output.get("data") {
        Some(Value::Object(d)) => Some(d),
        _ => Some(output),
    }
}

/// `tool_use_result.task.id`, else `Task #<id> created successfully`.
fn created_id(result: &str, output: Option<&Map<String, Value>>) -> Option<String> {
    if let Some(task) = data(output).and_then(|d| d.get("task")).and_then(Value::as_object) {
        let id = stringify(task.get("id"));
        if !id.is_empty() {
            return Some(id);
        }
    }
    static RE: std::sync::OnceLock<Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"Task #(\S+) created successfully").unwrap());
    re.captures(result).map(|c| c[1].to_string())
}

/// A `TaskList` result as tasks, or None when it is not one.
fn listed(result: Option<&str>, output: Option<&Map<String, Value>>) -> Option<IndexMap<String, Task>> {
    if let Some(raw) = data(output).and_then(|d| d.get("tasks")).and_then(Value::as_array) {
        let mut out = IndexMap::new();
        for entry in raw.iter().filter_map(Value::as_object) {
            let id = stringify(entry.get("id"));
            let subject = text(pick(entry, &["subject", "content"]));
            if id.is_empty() || subject.is_empty() {
                continue;
            }
            out.insert(id, Task { subject, active_form: active_form(entry), status: status_from_wire(entry.get("status")) });
        }
        return Some(out);
    }
    let trimmed = dart_trim(result?);
    if trimmed == "No tasks found" {
        return Some(IndexMap::new());
    }
    static LINE: std::sync::OnceLock<[Regex; 3]> = std::sync::OnceLock::new();
    let [line_re, blocked, paren] = LINE.get_or_init(|| {
        [
            Regex::new(r"^#(\S+) \[([^\]]+)\] (.+)$").unwrap(),
            Regex::new(r"\s+\[blocked by #[^\]]+\]$").unwrap(),
            Regex::new(r"\s+\([^)]*\)$").unwrap(),
        ]
    });
    let mut out = IndexMap::new();
    for line in trimmed.split('\n') {
        let Some(m) = line_re.captures(dart_trim(line)) else {
            continue;
        };
        let subject = blocked.replace(&m[3], "").to_string();
        let subject = paren.replace(&subject, "").to_string();
        let subject = text(Some(&json!(subject)));
        if subject.is_empty() {
            continue;
        }
        out.insert(m[1].to_string(), Task { subject, active_form: None, status: status_from_wire(Some(&json!(m[2].to_string()))) });
    }
    (!out.is_empty()).then_some(out)
}

fn id_of(raw: Option<&Value>) -> Option<String> {
    match raw? {
        Value::String(s) if !dart_trim(s).is_empty() => Some(dart_trim(s).to_string()),
        Value::Number(n) => Some(dart_num_string(n)),
        _ => None,
    }
}

fn is_cancelled(status: Option<&Value>) -> bool {
    status.and_then(Value::as_str).map(|s| dart_trim(s).to_lowercase()).is_some_and(|t| t == "cancelled" || t == "canceled")
}

/// Grok's `todo_write`, keyed by id and merged by
/// default. None when this is not that call.
pub fn apply_id_todo_write(current: &[TodoItem], name: &str, args: &Map<String, Value>) -> Option<Vec<TodoItem>> {
    if bare_plain(name) != "todowrite" {
        return None;
    }
    let raw = args.get("todos")?.as_array()?;
    let has_id = raw.iter().any(|e| e.as_object().is_some_and(|e| id_of(e.get("id")).is_some()));
    if args.get("merge") != Some(&Value::Bool(true)) && !has_id {
        return None;
    }
    let mut items: IndexMap<String, TodoItem> = current.iter().map(|t| (t.key().to_string(), t.clone())).collect();
    if args.get("merge") == Some(&Value::Bool(false)) {
        items.clear();
    }
    for entry in raw.iter().filter_map(Value::as_object) {
        let Some(id) = id_of(entry.get("id")) else {
            continue;
        };
        let content = text(pick(entry, &["content", "text", "step"]));
        let previous_key = if items.contains_key(&id) {
            Some(id.clone())
        } else if content.is_empty() {
            None
        } else {
            items.iter().find(|(k, v)| v.text == content || **k == content).map(|(k, _)| k.clone())
        };
        let previous = previous_key.as_ref().and_then(|k| items.get(k)).cloned();
        if is_cancelled(entry.get("status")) {
            if let Some(k) = previous_key {
                items.shift_remove(&k);
            }
            continue;
        }
        if content.is_empty() && previous.is_none() {
            continue;
        }
        let shown = if content.is_empty() { previous.as_ref().unwrap().text.clone() } else { content };
        let status = match (entry.get("status").filter(|v| !v.is_null()), &previous) {
            (None, Some(p)) => p.status,
            (s, _) => status_from_wire(s),
        };
        let next = TodoItem { text: shown, status, key: Some(id.clone()) };
        match previous_key {
            Some(k) if k != id => {
                let at = items.get_index_of(&k).unwrap();
                items.shift_remove(&k);
                items.shift_insert(at, id, next);
            }
            _ => {
                items.insert(id, next);
            }
        }
    }
    Some(items.into_values().collect())
}

/// Codex's `update_plan` is the whole plan; anything else is
/// Claude's `TodoWrite`, or None when the call is not a plan.
fn plan_from_call(name: &str, args: &Map<String, Value>) -> Option<Vec<TodoItem>> {
    if bare_plain(name) == "updateplan" {
        return parse_codex_todos(Some(&Value::Object(args.clone())));
    }
    parse_claude_todos(args)
}

pub fn todo_json(todos: &[TodoItem]) -> Value {
    Value::Array(
        todos
            .iter()
            .map(|t| {
                json!({
                    "text": t.text,
                    "status": match t.status {
                        TodoStatus::Pending => "pending",
                        TodoStatus::InProgress => "inProgress",
                        TodoStatus::Completed => "completed",
                    },
                })
            })
            .collect(),
    )
}

/// The chat's plan and where each turn draws it.
#[derive(Clone, Debug, Default)]
pub struct Plan {
    /// The agent's plan as it stands, replaced on each revision.
    pub todos: Vec<TodoItem>,
    tasks: ClaudeTaskList,
    /// The running turn's first plan step, once it has one.
    pub step: Option<String>,
}

impl Plan {
    /// A turn opened: its checklist goes on its own first plan step.
    pub fn turn_started(&mut self) {
        self.step = None;
    }

    /// A tool call: the plan after it, when it is a plan call that changed it.
    pub fn on_call(&mut self, call_id: &str, name: &str, args: &Map<String, Value>) -> Option<Vec<TodoItem>> {
        // A TodoWrite is the whole plan, so it replaces the task-tool list
        // rather than racing it. Grok's todo_write patches by id.
        let written = apply_id_todo_write(&self.todos, name, args).or_else(|| plan_from_call(name, args));
        if let Some(written) = &written {
            self.tasks.take_over(written);
        }
        let next = written.or_else(|| self.tasks.on_call(call_id, name, args))?;
        self.todos = next.clone();
        Some(next)
    }

    pub fn on_result(&mut self, call_id: &str, result: &str, is_error: bool, output: Option<&Map<String, Value>>) -> Option<Vec<TodoItem>> {
        let next = self.tasks.on_result(call_id, Some(result), is_error, output)?;
        self.todos = next.clone();
        Some(next)
    }

    /// A snapshot from the harness (Codex, Grok): it replaces the task list.
    pub fn snapshot(&mut self, todos: &[TodoItem]) {
        self.tasks.take_over(todos);
        self.todos = todos.to_vec();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    fn shown(todos: &[TodoItem]) -> Vec<(String, TodoStatus)> {
        todos.iter().map(|t| (t.text.clone(), t.status)).collect()
    }

    #[test]
    fn task_tools_build_one_plan_rekeyed_by_the_result() {
        let mut list = ClaudeTaskList::default();
        list.on_call("c1", "TaskCreate", &args(json!({"subject": "Write the parser", "activeForm": "Writing the parser"})));
        list.on_call("c2", "TaskCreate", &args(json!({"subject": "Test it"})));
        // The CLI numbers them 7 and 8.
        list.on_result("c1", Some("Task #7 created successfully: Write the parser"), false, None);
        // An update that names 8 before its create's result is kept.
        assert!(list.on_call("u1", "TaskUpdate", &args(json!({"taskId": "8", "status": "in_progress"}))).is_none());
        let todos = list.on_result("c2", Some("Task #8 created successfully: Test it"), false, None).unwrap();
        assert_eq!(shown(&todos), vec![("Write the parser".into(), TodoStatus::Pending), ("Test it".into(), TodoStatus::InProgress)]);
        let todos = list.on_call("u2", "TaskUpdate", &args(json!({"taskId": "7", "status": "in_progress"}))).unwrap();
        assert_eq!(todos[0].text, "Writing the parser");
        let todos = list.on_call("u3", "TaskUpdate", &args(json!({"taskId": "8", "status": "deleted"}))).unwrap();
        assert_eq!(todos.len(), 1);
    }

    #[test]
    fn a_failed_create_drops_its_guess() {
        let mut list = ClaudeTaskList::default();
        list.on_call("c1", "TaskCreate", &args(json!({"subject": "A"})));
        assert!(list.on_result("c1", Some("boom"), true, None).unwrap().is_empty());
    }

    #[test]
    fn a_task_list_result_replaces_the_plan() {
        let mut list = ClaudeTaskList::default();
        list.on_call("c1", "TaskCreate", &args(json!({"subject": "Old"})));
        list.on_call("l1", "TaskList", &Map::new());
        let text = "#1 [completed] Read the code (alice)\n#2 [in_progress] Fix it [blocked by #1]";
        let todos = list.on_result("l1", Some(text), false, None).unwrap();
        assert_eq!(shown(&todos), vec![("Read the code".into(), TodoStatus::Completed), ("Fix it".into(), TodoStatus::InProgress)]);
        list.on_call("l2", "TaskList", &Map::new());
        assert!(list.on_result("l2", Some("No tasks found"), false, None).unwrap().is_empty());
    }

    #[test]
    fn a_status_change_on_the_result_moves_the_step() {
        let mut list = ClaudeTaskList::default();
        list.on_call("c1", "TaskCreate", &args(json!({"subject": "A"})));
        list.on_result("c1", Some("Task #1 created successfully"), false, None);
        let output = args(json!({"data": {"taskId": 1, "statusChange": {"from": "pending", "to": "completed"}}}));
        let todos = list.on_result("u9", Some("Updated"), false, Some(&output)).unwrap();
        assert_eq!(todos[0].status, TodoStatus::Completed);
    }

    #[test]
    fn grok_todo_write_patches_by_id() {
        let current = vec![
            TodoItem { text: "One".into(), status: TodoStatus::Pending, key: Some("1".into()) },
            TodoItem { text: "Two".into(), status: TodoStatus::Pending, key: Some("2".into()) },
        ];
        let next = apply_id_todo_write(
            &current,
            "todo_write",
            &args(json!({"todos": [{"id": "1", "status": "completed"}, {"id": "2", "status": "cancelled"}, {"id": 3, "content": "Three"}]})),
        )
        .unwrap();
        assert_eq!(shown(&next), vec![("One".into(), TodoStatus::Completed), ("Three".into(), TodoStatus::Pending)]);
        // Claude's TodoWrite has no ids: not this call.
        assert!(apply_id_todo_write(&current, "TodoWrite", &args(json!({"todos": [{"content": "x", "status": "pending"}]}))).is_none());
    }

    #[test]
    fn a_todo_write_replaces_the_task_list() {
        let mut plan = Plan::default();
        plan.on_call("c1", "TaskCreate", &args(json!({"subject": "Old"})));
        let todos = plan
            .on_call("w1", "TodoWrite", &args(json!({"todos": [{"content": "New", "activeForm": "Doing new", "status": "in_progress"}]})))
            .unwrap();
        assert_eq!(shown(&todos), vec![("Doing new".into(), TodoStatus::InProgress)]);
        // A later update builds on the TodoWrite's list, by its content.
        let todos = plan.on_call("u1", "TaskUpdate", &args(json!({"taskId": "New", "status": "completed"}))).unwrap();
        assert_eq!(shown(&todos), vec![("New".into(), TodoStatus::Completed)]);
    }

    #[test]
    fn codex_update_plan_is_the_whole_plan() {
        let mut plan = Plan::default();
        let todos = plan
            .on_call(
                "p1",
                "update_plan",
                &args(json!({"plan": [{"step": "Read", "status": "completed"}, {"step": "Write", "status": "in_progress"}]})),
            )
            .unwrap();
        assert_eq!(shown(&todos), vec![("Read".into(), TodoStatus::Completed), ("Write".into(), TodoStatus::InProgress)]);
        assert!(plan.on_call("x", "Bash", &args(json!({"command": "ls"}))).is_none());
    }
}
