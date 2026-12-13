// What Claude reports about its commands, models, agents and account.

use serde_json::Value;

use super::event::{CliAccountInfo, CliAgentInfo, CliModelOption, SlashCommandSpec, TodoItem, TodoStatus};
use super::{dart_to_string, dart_trim, non_empty, str_of, todo};

const CLAUDE_INTERNAL_COMMANDS: [&str; 2] = ["workflow-launch-exec", "heapdump"];

fn internal(name: &str) -> bool {
    name.starts_with('_') || CLAUDE_INTERNAL_COMMANDS.contains(&name)
}

fn command(name: &str) -> SlashCommandSpec {
    SlashCommandSpec { name: name.to_string(), description: String::new(), argument_hint: String::new(), aliases: Vec::new(), builtin: false }
}

/// The first line, trimmed.
fn one_line(v: Option<&Value>) -> String {
    let Some(s) = str_of(v) else {
        return String::new();
    };
    dart_trim(dart_trim(s).split('\n').next().unwrap_or("")).to_string()
}

fn strings(v: Option<&Value>, keep_empty: bool) -> Vec<String> {
    v.and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).filter(|s| keep_empty || !s.is_empty()).map(str::to_string).collect())
        .unwrap_or_default()
}

/// The commands in Claude's `initialize` answer or its `commands_changed`:
/// each an object with its name, or the bare name.
pub fn parse_command_list(commands: Option<&Value>) -> Vec<SlashCommandSpec> {
    let Some(list) = commands.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in list {
        if let Some(name) = entry.as_str().map(|n| n.strip_prefix('/').unwrap_or(n)).filter(|n| !n.is_empty()) {
            if !internal(name) {
                out.push(command(name));
            }
            continue;
        }
        let Some(entry) = entry.as_object() else {
            continue;
        };
        let Some(name) = non_empty(entry.get("name")) else {
            continue;
        };
        if internal(name) {
            continue;
        }
        let mut spec = command(name);
        spec.description = one_line(entry.get("description"));
        spec.argument_hint = str_of(entry.get("argumentHint")).map(|s| dart_trim(s).to_string()).unwrap_or_default();
        spec.aliases = strings(entry.get("aliases"), false);
        spec.builtin = entry.get("builtin") == Some(&Value::Bool(true));
        out.push(spec);
    }
    out
}

/// The commands Claude Code last said it takes: the newest `system/init`
/// among the live session's lines, else in the transcript's raw records.
pub fn last_reported(transcript: &str, live: &[String]) -> Vec<String> {
    last_init(transcript, live)
        .map(|init| parse_init_slash_commands(init.get("slash_commands")))
        .unwrap_or_default()
        .into_iter()
        .map(|c| c.name)
        .collect()
}

/// Whether [line] may be a report of the commands a chat takes: Claude's
/// `system/init`, `commands_changed` and `initialize` answer, or
/// Antigravity's `available_commands_update`.
pub fn reports_commands(line: &str) -> bool {
    may_report_commands(line.as_bytes())
}

/// [reports_commands] of a line's bytes, before they are read as text.
pub fn may_report_commands(line: &[u8]) -> bool {
    let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
    has(b"slash_commands") || has(b"available_commands_update") || has(b"commands_changed") || answers_initialize(line)
}

/// Whether [line] may be Claude's answer to the engine's `initialize`.
pub fn answers_initialize(line: &[u8]) -> bool {
    let has = |needle: &[u8]| line.windows(needle.len()).any(|w| w == needle);
    has(super::claude::INITIALIZE_REQUEST_PREFIX.as_bytes()) && has(b"control_response")
}

/// What one raw line says of the commands a chat takes.
pub struct CommandReport {
    pub names: Vec<String>,
    /// The chat's whole list (Claude's `initialize` answer and
    /// `commands_changed`, Antigravity's update), which a `system/init`'s
    /// names do not replace.
    pub complete: bool,
    /// The line as a `system/init`, when it reads as one.
    pub init: Option<Value>,
}

/// The commands a single raw line reports, if any: from `system/init`,
/// `commands_changed`, Claude's `initialize` answer, or Antigravity's
/// `available_commands_update`. A list whose entries are in no shape read
/// here reports nothing, so it never empties what the chat holds.
pub fn report_in(line: &str) -> Option<CommandReport> {
    let names = |specs: Vec<SlashCommandSpec>| specs.into_iter().map(|c| c.name).collect::<Vec<_>>();
    let parsed: Value = serde_json::from_str(line).ok()?;
    if parsed.get("slash_commands").is_some_and(Value::is_array) {
        return Some(CommandReport { names: names(parse_init_slash_commands(parsed.get("slash_commands"))), complete: false, init: Some(parsed) });
    }
    if let Some(update) = parsed.get("params").and_then(|p| p.get("update")) {
        let listed: Vec<&Value> = update.get("availableCommands")?.as_array()?.iter().filter_map(|c| c.get("name")).collect();
        let init = serde_json::json!({ "slash_commands": listed });
        return Some(CommandReport { names: names(parse_init_slash_commands(init.get("slash_commands"))), complete: true, init: Some(init) });
    }
    let listed = if parsed.get("subtype").and_then(Value::as_str) == Some("commands_changed") {
        parsed.get("commands")
    } else if parsed.pointer("/response/subtype").and_then(Value::as_str) == Some("success")
        && parsed.pointer("/response/request_id").and_then(Value::as_str).is_some_and(|id| id.starts_with(super::claude::INITIALIZE_REQUEST_PREFIX))
    {
        parsed.pointer("/response/response/commands")
    } else {
        None
    };
    let listed = listed.filter(|v| v.is_array())?;
    let found = names(parse_command_list(Some(listed)));
    let none_listed = listed.as_array().is_some_and(Vec::is_empty);
    (!found.is_empty() || none_listed).then_some(CommandReport { names: found, complete: true, init: None })
}

/// Claude Code's newest `system/init`: among the live session's lines, else
/// in the transcript's raw records. Antigravity's `available_commands_update`
/// reads as one, its names as the `slash_commands`.
pub fn last_init(transcript: &str, live: &[String]) -> Option<Value> {
    let init = |line: &str| -> Option<Value> {
        let init: Value = serde_json::from_str(line).ok()?;
        if init.get("slash_commands").is_some_and(Value::is_array) {
            return Some(init);
        }
        let update = init.get("params")?.get("update")?;
        let names: Vec<&Value> = update.get("availableCommands")?.as_array()?.iter().filter_map(|c| c.get("name")).collect();
        Some(serde_json::json!({ "slash_commands": names }))
    };
    let marked = |line: &&str| reports_commands(line);
    live.iter().rev().map(String::as_str).filter(marked).find_map(init).or_else(|| {
        transcript.lines().rev().filter(marked).find_map(|record| {
            let record: Value = serde_json::from_str(record).ok()?;
            init(record.get("line")?.as_str()?)
        })
    })
}

/// The account in Claude Code's newest answer to `initialize`: among the
/// live session's lines, else in the transcript's raw records.
pub fn last_account(transcript: &str, live: &[String]) -> Option<CliAccountInfo> {
    let answer = |line: &str| -> Option<CliAccountInfo> {
        let events = super::claude::parse_line(line, None);
        events.into_iter().find_map(|e| match e {
            super::event::ChatEvent::SlashCommandsReported { complete: true, account, .. } => account,
            _ => None,
        })
    };
    let marked = |line: &&str| line.contains(super::claude::INITIALIZE_REQUEST_PREFIX) && line.contains("control_response");
    live.iter().rev().map(String::as_str).filter(marked).find_map(answer).or_else(|| {
        transcript.lines().rev().filter(marked).find_map(|record| {
            let record: Value = serde_json::from_str(record).ok()?;
            answer(record.get("line")?.as_str()?)
        })
    })
}

/// [account] as chatInfo's `account`.
pub fn account_json(account: &CliAccountInfo) -> Value {
    let mut out = serde_json::Map::new();
    for (key, value) in [("email", &account.email), ("organization", &account.organization), ("plan", &account.plan)] {
        if let Some(value) = value {
            out.insert(key.into(), Value::String(value.clone()));
        }
    }
    Value::Object(out)
}

/// The plan in one raw line of a chat: Claude Code's `TodoWrite` call, or
/// Codex's plan update or todo list item.
fn todos_in(line: &str) -> Option<Vec<TodoItem>> {
    let msg: Value = serde_json::from_str(line).ok()?;
    if let Some(blocks) = msg.get("message").and_then(|m| m.get("content")).and_then(Value::as_array) {
        return blocks.iter().rev().find_map(|block| {
            let named = str_of(block.get("name")).is_some_and(|n| n.eq_ignore_ascii_case("TodoWrite"));
            todo::parse_claude_todos(block.get("input").filter(|_| named)?.as_object()?)
        });
    }
    let params = msg.get("params")?;
    match str_of(msg.get("method"))? {
        "turn/plan/updated" => todo::parse_codex_todos(Some(params)),
        "item/started" | "item/completed" => {
            let item = params.get("item")?;
            let kind = str_of(item.get("type"))?.to_lowercase().replace('_', "");
            (kind == "todolist").then(|| todo::parse_codex_todos(Some(item))).flatten()
        }
        _ => None,
    }
}

/// The agent's newest plan as `(step, status)`: among the live session's
/// lines, else in the transcript's raw records. Empty when it has made none.
pub fn last_todos(transcript: &str, live: &[String]) -> Vec<(String, &'static str)> {
    let marked = |line: &&str| line.contains("TodoWrite") || line.contains("plan") || line.contains("odo");
    let found = live.iter().rev().map(String::as_str).filter(marked).find_map(todos_in).or_else(|| {
        transcript.lines().rev().filter(marked).find_map(|record| {
            let record: Value = serde_json::from_str(record).ok()?;
            todos_in(record.get("line")?.as_str()?)
        })
    });
    let word = |status: &TodoStatus| match status {
        TodoStatus::Completed => "completed",
        TodoStatus::InProgress => "inProgress",
        TodoStatus::Pending => "pending",
    };
    found.unwrap_or_default().into_iter().map(|t| (t.text, word(&t.status))).collect()
}

/// The CLAUDE.md files a session in [folder] reads and that exist: the
/// user's, then each directory's from the root down, as `(path, kind)`.
pub fn memory_files(folder: Option<&std::path::Path>, home: Option<&std::path::Path>) -> Vec<(String, &'static str)> {
    let mut files: Vec<(String, &'static str)> = Vec::new();
    let mut add = |path: std::path::PathBuf, kind: &'static str| {
        let path = path.to_string_lossy().into_owned();
        if std::path::Path::new(&path).is_file() && !files.iter().any(|(have, _)| *have == path) {
            files.push((path, kind));
        }
    };
    if let Some(home) = home {
        add(home.join(".claude").join("CLAUDE.md"), "user");
    }
    let chain: Vec<&std::path::Path> = folder.map(|f| f.ancestors().collect()).unwrap_or_default();
    for dir in chain.into_iter().rev() {
        add(dir.join("CLAUDE.md"), "project");
        add(dir.join(".claude").join("CLAUDE.md"), "project");
        add(dir.join("CLAUDE.local.md"), "local");
    }
    files
}

/// The `chatInfo` answer, from a chat's newest `system/init` when it has one.
pub fn info_json(init: Option<&Value>, home: Option<&std::path::Path>) -> Value {
    let text = |key: &str| init.and_then(|i| non_empty(i.get(key))).map(str::to_string);
    let folder = text("cwd");
    let servers: Vec<Value> = init
        .and_then(|i| i.get("mcp_servers"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| {
            let name = non_empty(s.get("name"))?;
            Some(serde_json::json!({"name": name, "status": str_of(s.get("status")).unwrap_or("")}))
        })
        .collect();
    let memory: Vec<Value> = memory_files(folder.as_deref().map(std::path::Path::new), home)
        .into_iter()
        .map(|(path, kind)| serde_json::json!({"path": path, "kind": kind}))
        .collect();
    let mut out = serde_json::json!({
        "type": "chatInfo",
        "agents": strings(init.and_then(|i| i.get("agents")), false),
        "mcpServers": servers,
        "memoryFiles": memory,
        "listed": init.is_some(),
    });
    for (key, value) in [("sessionId", text("session_id")), ("folder", folder), ("model", text("model"))] {
        if let Some(value) = value {
            out[key] = Value::String(value);
        }
    }
    out
}

/// The names-only list on `system/init`.
pub fn parse_init_slash_commands(names: Option<&Value>) -> Vec<SlashCommandSpec> {
    let Some(list) = names.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter().filter_map(Value::as_str).filter(|n| !n.is_empty() && !internal(n)).map(|n| command(n.strip_prefix('/').unwrap_or(n))).collect()
}

pub fn parse_model_list(models: Option<&Value>) -> Vec<CliModelOption> {
    let Some(list) = models.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(Value::as_object)
        .filter_map(|m| {
            let value = non_empty(m.get("value"))?;
            Some(CliModelOption {
                value: value.to_string(),
                display_name: match m.get("displayName") {
                    None | Some(Value::Null) => String::new(),
                    Some(v) => dart_to_string(v),
                },
                description: one_line(m.get("description")),
                efforts: strings(m.get("supportedEffortLevels"), true),
            })
        })
        .collect()
}

pub fn parse_agent_list(agents: Option<&Value>) -> Vec<CliAgentInfo> {
    let Some(list) = agents.and_then(Value::as_array) else {
        return Vec::new();
    };
    list.iter()
        .filter_map(Value::as_object)
        .filter_map(|a| {
            Some(CliAgentInfo {
                name: non_empty(a.get("name"))?.to_string(),
                description: one_line(a.get("description")),
                model: str_of(a.get("model")).map(str::to_string),
            })
        })
        .collect()
}

pub fn parse_account(account: Option<&Value>) -> Option<CliAccountInfo> {
    let a = account?.as_object()?;
    let s = |k: &str| non_empty(a.get(k)).map(str::to_string);
    let info = CliAccountInfo { email: s("email"), organization: s("organization"), plan: s("subscriptionType") };
    if info.email.is_none() && info.organization.is_none() && info.plan.is_none() {
        return None;
    }
    Some(info)
}
