//! What a composer's slash commands ask of Codex outside a turn: its MCP
//! servers, its skills, the account and its limits, and the operator's custom
//! prompts. A running chat is asked over its own app-server; [one_shot] is
//! for a thread whose chat is not running.

use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::protocol::dart_json;

/// One request to the app-server and its parameters.
pub type Ask = (&'static str, Value);

/// Kills the server when the asking is over, however it ended.
struct Server(std::process::Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// Starts a short-lived `codex app-server` in [cwd], asks it [asks] in order
/// and stops it: one answer per ask, an error only when the server never came
/// up. Blocks for up to [budget].
pub fn one_shot(executable: &str, cwd: &str, asks: &[Ask], budget: Duration) -> Result<Vec<Result<Value, String>>, String> {
    let child = Command::new(executable)
        .arg("app-server")
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("could not start codex ({:?})", e.kind()))?;
    let mut server = Server(child);
    let mut stdin = server.0.stdin.take().ok_or("codex has no stdin")?;
    let stdout = server.0.stdout.take().ok_or("codex has no stdout")?;
    let (lines, read) = mpsc::channel::<String>();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if lines.send(line).is_err() {
                break;
            }
        }
    });
    let until = Instant::now() + budget;
    let mut next_id = 0i64;
    let mut ask = |method: &str, params: Value| -> Result<Value, String> {
        next_id += 1;
        let mut message = json!({"jsonrpc": "2.0", "id": next_id, "method": method});
        if !params.is_null() {
            message["params"] = params;
        }
        writeln!(stdin, "{}", dart_json(&message)).map_err(|e| e.to_string())?;
        loop {
            let left = until.saturating_duration_since(Instant::now());
            let line = read.recv_timeout(left).map_err(|_| "codex did not answer".to_string())?;
            let Ok(Value::Object(msg)) = serde_json::from_str::<Value>(line.trim()) else {
                continue;
            };
            if msg.get("method").is_some() || msg.get("id").and_then(Value::as_i64) != Some(next_id) {
                continue;
            }
            return match msg.get("error").filter(|e| !e.is_null()) {
                Some(e) => {
                    let words = e.get("message").and_then(Value::as_str).unwrap_or_default();
                    Err(if words.is_empty() { "codex error".to_string() } else { words.to_string() })
                }
                None => Ok(msg.get("result").cloned().unwrap_or(Value::Null)),
            };
        }
    };
    ask("initialize", json!({"clientInfo": {"name": "commandslate", "title": "CommandSlate", "version": "1"}}))?;
    Ok(asks.iter().map(|(method, params)| ask(method, params.clone())).collect())
}

fn words(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(text)) => text.clone(),
        _ => String::new(),
    }
}

/// `mcpServerStatus/list`'s servers as codexInfo words them.
pub fn mcp_servers(result: &Value) -> Vec<Value> {
    let Some(data) = result.get("data").and_then(Value::as_array) else {
        return Vec::new();
    };
    data.iter()
        .filter(|s| s.is_object())
        .map(|s| {
            let runtime = s.get("runtimeStatus");
            let status = match runtime {
                Some(Value::Object(r)) => words(r.get("status")),
                other => words(other),
            };
            json!({
                "name": words(s.get("name")),
                "status": status,
                "authStatus": words(s.get("authStatus")),
                "tools": s.get("tools").and_then(Value::as_object).map_or(0, |t| t.len()),
                "error": words(s.get("toolsError")),
            })
        })
        .collect()
}

/// `skills/list`'s skills, each name once, described by its first line.
pub fn skills(result: &Value) -> Vec<Value> {
    let mut seen = Vec::<String>::new();
    let mut out = Vec::new();
    let entries = result.get("data").and_then(Value::as_array).into_iter().flatten();
    for skill in entries.filter_map(|e| e.get("skills")?.as_array()).flatten() {
        let name = words(skill.get("name"));
        if !skill.is_object() || seen.contains(&name) {
            continue;
        }
        let description = words(skill.get("description"));
        out.push(json!({
            "name": name,
            "description": description.lines().next().unwrap_or_default().trim(),
            "scope": words(skill.get("scope")),
            "enabled": skill.get("enabled") != Some(&Value::Bool(false)),
        }));
        seen.push(name);
    }
    out
}

/// `account/read`'s account, or None when nobody is signed in.
pub fn account(result: &Value) -> Option<Value> {
    let account = result.get("account").filter(|a| a.is_object())?;
    let mut out = json!({"kind": words(account.get("type"))});
    for (key, from) in [("email", "email"), ("plan", "planType")] {
        if let Some(text) = account.get(from).and_then(Value::as_str) {
            out[key] = json!(text);
        }
    }
    Some(out)
}

/// `account/rateLimits/read`'s windows, the short one first.
pub fn limits(result: &Value) -> Vec<Value> {
    let Some(all) = result.get("rateLimits").filter(|l| l.is_object()) else {
        return Vec::new();
    };
    ["primary", "secondary"]
        .iter()
        .filter_map(|key| {
            let window = all.get(key)?;
            let mut out = json!({"usedPercent": window.get("usedPercent")?.as_f64()?});
            if let Some(minutes) = window.get("windowDurationMins").and_then(Value::as_i64) {
                out["windowMinutes"] = json!(minutes);
            }
            if let Some(at) = window.get("resetsAt").and_then(Value::as_i64) {
                out["resetsAt"] = json!(at);
            }
            Some(out)
        })
        .collect()
}

/// The operator's Codex home: `CODEX_HOME`, else `.codex` under the home folder.
pub fn codex_home() -> Option<PathBuf> {
    let set = |key: &str| std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from);
    set("CODEX_HOME").or_else(|| Some(set("HOME").or_else(|| set("USERPROFILE"))?.join(".codex")))
}

fn unquote(value: &str) -> &str {
    let quoted = |q: char| value.len() >= 2 && value.starts_with(q) && value.ends_with(q);
    if quoted('"') || quoted('\'') {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

/// A prompt file as its body, description and argument hint. The last two
/// come from a leading frontmatter block, when there is one.
fn parse_prompt(raw: &str) -> (String, String, String) {
    let text = raw.replace("\r\n", "\n");
    let front = text.strip_prefix("---\n").and_then(|rest| {
        let end = rest.find("\n---")?;
        Some((&rest[..end], rest[end + 4..].strip_prefix('\n').unwrap_or(&rest[end + 4..])))
    });
    let Some((front, body)) = front else {
        return (text.trim().to_string(), String::new(), String::new());
    };
    let (mut description, mut hint) = (String::new(), String::new());
    for line in front.lines() {
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = unquote(value.trim()).to_string();
        match key.trim().to_lowercase().as_str() {
            "description" => description = value,
            "argument-hint" | "argument_hint" => hint = value,
            _ => {}
        }
    }
    (body.trim().to_string(), description, hint)
}

/// Every `.md` file under [home]'s `prompts` folder, sorted by name. A file
/// that cannot be read is left out.
pub fn prompts(home: &Path) -> Vec<Value> {
    let mut by_name = BTreeMap::new();
    let entries = std::fs::read_dir(home.join("prompts")).into_iter().flatten().flatten();
    for path in entries.map(|e| e.path()) {
        let markdown = path.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"));
        let name = path.file_stem().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        if !markdown || name.is_empty() || !path.is_file() {
            continue;
        }
        if let Ok(raw) = std::fs::read_to_string(&path) {
            let (body, description, hint) = parse_prompt(&raw);
            let prompt = json!({"name": name, "description": description, "hint": hint, "body": body});
            by_name.insert(name, prompt);
        }
    }
    by_name.into_values().collect()
}

/// Writes [markdown] to a new file under the workspace's `exports` folder,
/// named for [stamp], and answers its path.
pub fn save_export(workspace: &Path, markdown: &str, stamp: &str) -> Result<String, String> {
    let dir = workspace.join("exports");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = stamp.chars().map(|c| if c == ':' || c == '.' { '-' } else { c }).collect();
    let file = dir.join(format!("conversation-{safe}.md"));
    std::fs::write(&file, markdown).map_err(|e| e.to_string())?;
    Ok(file.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_prompt_file_gives_up_its_frontmatter() {
        let (body, description, hint) = parse_prompt("---\ndescription: \"Draft a PR\"\nargument-hint: <branch>\n---\n\nWrite it for $1.\n");
        assert_eq!((body.as_str(), description.as_str(), hint.as_str()), ("Write it for $1.", "Draft a PR", "<branch>"));
        assert_eq!(parse_prompt("Just words.\n").0, "Just words.");
    }

    #[test]
    fn codex_answers_are_reworded_for_the_wire() {
        let servers = mcp_servers(&json!({"data": [
            {"name": "github", "tools": {"a": {}, "b": {}}, "authStatus": "oAuth", "runtimeStatus": {"status": "connected"}},
            {"name": "down", "toolsError": "refused"},
        ]}));
        assert_eq!(servers[0], json!({"name": "github", "status": "connected", "authStatus": "oAuth", "tools": 2, "error": ""}));
        assert_eq!(servers[1]["error"], "refused");
        let found = skills(&json!({"data": [{"skills": [
            {"name": "pdf", "description": "Read PDFs\nmore", "scope": "user"},
            {"name": "pdf", "description": "again"},
            {"name": "off", "enabled": false},
        ]}]}));
        assert_eq!(found.len(), 2);
        assert_eq!(found[0]["description"], "Read PDFs");
        assert_eq!(found[1]["enabled"], false);
        assert!(account(&json!({"account": null})).is_none());
        let windows = limits(&json!({"rateLimits": {"primary": {"usedPercent": 42.0, "windowDurationMins": 300}, "secondary": null}}));
        assert_eq!(windows, vec![json!({"usedPercent": 42.0, "windowMinutes": 300})]);
    }
}
