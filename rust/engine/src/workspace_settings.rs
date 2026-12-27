//! A workspace's own `settings.json`, for a client's Settings (wset1): the
//! keys of `WorkspaceSettings` a
//! client shows. The file also holds what is not a client's to read, MCP
//! servers among it, so only the keys listed here are served, and a write
//! lays its keys over the file as it is then.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE};
use crate::workspaces::{write_file, WsError};

/// What a key's value may be.
enum Kind {
    /// Any text; empty follows the built-in.
    Text,
    /// One of these words.
    OneOf(&'static [&'static str]),
    /// A provider here (`providers::get`).
    Agent,
    Bool,
}

/// Ask before a tool, or full access.
const APPROVAL_MODES: [&str; 2] = ["prompt", "auto"];

/// While the operator is away, wait or approve.
const UNATTENDED: [&str; 2] = ["pause", "allow"];

const DIFF_BASES: [&str; 2] = ["remote", "local"];

const SCOPE_ENFORCEMENT: [&str; 3] = ["off", "warn", "block"];

/// When a watch ends (watch1): tell the operator, wake the agent, or neither.
pub const WATCH_END_ACTIONS: [&str; 3] = ["notify", "wake", "off"];

const KEYS: [(&str, Kind); 15] = [
    // The agent, model and reasoning level new work here starts on; unset
    // follows each start's own rule (Claude, else the first that can run).
    ("default_agent", Kind::Agent),
    ("default_model", Kind::Text),
    ("default_effort", Kind::Text),
    // Whether the space's mirror shows on the computers it is paired with;
    // unset follows the composer's Run on pick (the client's to work out).
    ("show_on_paired_computers", Kind::Bool),
    ("watch_end_action", Kind::OneOf(&WATCH_END_ACTIONS)),
    ("director_approval_mode", Kind::OneOf(&APPROVAL_MODES)),
    ("thread_namer_prompt", Kind::Text),
    ("pr_text_prompt", Kind::Text),
    ("custom_system_prompt", Kind::Text),
    ("allow_operator_questions", Kind::Bool),
    ("unattended_tool_policy", Kind::OneOf(&UNATTENDED)),
    ("diff_base", Kind::OneOf(&DIFF_BASES)),
    ("auto_merge_request", Kind::Bool),
    ("worker_scope_enforcement", Kind::OneOf(&SCOPE_ENFORCEMENT)),
    ("wire_workspace_mcp_servers", Kind::Bool),
];

const PR_TEXT: &str = include_str!("../../../prompts/pr-text/write.md");

/// Held across each read-modify-write, so two clients' changes never race.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn file(workspace: &Path) -> PathBuf {
    workspace.join("settings.json")
}

/// The whole stored object. A missing file is no settings; a damaged one is
/// an error, so a write never replaces every setting with one key.
fn stored(workspace: &Path) -> Result<Map<String, Value>, WsError> {
    let file = file(workspace);
    if !file.exists() {
        return Ok(Map::new());
    }
    let unreadable = |why: String| (ERROR_THREADS_UNREADABLE, format!("settings.json: {why}"));
    let raw = fs::read_to_string(&file).map_err(|e| unreadable(e.to_string()))?;
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(unreadable("not an object".into())),
        Err(e) => Err(unreadable(format!("damaged: {e}"))),
    }
}

fn fits(kind: &Kind, value: &Value) -> bool {
    if let Kind::Bool = kind {
        return value.is_boolean();
    }
    match (kind, value.as_str()) {
        (Kind::Text, Some(_)) => true,
        (Kind::OneOf(words), Some(word)) => words.contains(&word),
        (Kind::Agent, Some(id)) => crate::providers::get(id).is_some(),
        _ => false,
    }
}

/// The listed keys that are set, and the built-in prompts an empty one
/// follows, for a client to show in its place.
fn reply(all: &Map<String, Value>) -> Value {
    let values: Map<String, Value> = KEYS
        .iter()
        .filter_map(|(key, kind)| {
            let value = all.get(*key).filter(|v| fits(kind, v))?;
            Some((key.to_string(), value.clone()))
        })
        .collect();
    json!({
        "type": "workspaceSettings",
        "values": values,
        "defaults": {
            "thread_namer_prompt": crate::thread_namer::TEMPLATE.trim(),
            "pr_text_prompt": PR_TEXT.trim(),
        },
    })
}

/// A damaged file reads as nothing set.
pub fn read(workspace: &Path) -> Value {
    reply(&stored(workspace).unwrap_or_default())
}

/// Whether this workspace's chats ask before
/// a tool. Only a stored `prompt` asks; anything else is full access.
pub fn asks_before_tools(workspace: &Path) -> bool {
    stored(workspace).ok().and_then(|all| Some(all.get("director_approval_mode")?.as_str()? == "prompt")).unwrap_or(false)
}

/// Whether a tool asked about while no
/// window is there is approved. Only a stored `allow` approves; anything
/// else, and a damaged file, pauses, the safe side.
pub fn unattended_allows(workspace: &Path) -> bool {
    stored(workspace).ok().and_then(|all| Some(all.get("unattended_tool_policy")?.as_str()? == "allow")).unwrap_or(false)
}

/// What happens when a watch ends (watch1): one of [WATCH_END_ACTIONS],
/// `notify` unless another is stored.
pub fn watch_end_action(workspace: &Path) -> &'static str {
    let stored = stored(workspace).ok().and_then(|all| all.get("watch_end_action")?.as_str().map(str::to_string));
    WATCH_END_ACTIONS.into_iter().find(|w| Some(*w) == stored.as_deref()).unwrap_or("notify")
}

/// Whether diffs count from the local base branch.
/// Only a stored `local` does; anything else is the remote one.
pub fn diff_base_local(workspace: &Path) -> bool {
    stored(workspace).ok().and_then(|all| Some(all.get("diff_base")?.as_str()? == "local")).unwrap_or(false)
}

/// Whether a plan's approval is asked in a dialog
/// rather than in the harness. Off unless stored on.
pub fn intercepts_plan_approval(workspace: &Path) -> bool {
    stored(workspace).ok().and_then(|all| all.get("intercept_plan_approval")?.as_bool()).unwrap_or(false)
}

/// How long an operator question waits, when the
/// workspace sets it.
pub fn question_timeout_seconds(workspace: &Path) -> Option<i64> {
    stored(workspace).ok()?.get("question_timeout_seconds")?.as_i64().filter(|seconds| *seconds > 0)
}

/// [stored] as the agent to start on: only a chat provider that [ready]
/// says can run here. None leaves the start to its own rule.
pub fn usable_agent(stored: Option<&str>, ready: impl Fn(&str) -> bool) -> Option<&'static str> {
    let stored = stored?;
    crate::providers::get(stored).map(|p| p.id).filter(|id| ready(id))
}

/// Whether a harness can start a chat on this machine: a chat provider whose CLI is installed.
pub fn ready_here(id: &str) -> bool {
    crate::providers::get(id).is_some_and(|p| p.installed())
}

/// The agent this space starts new work on when nothing names one, if it
/// sets one that [ready] says can run; None follows the caller's own rule.
pub fn default_agent(workspace: &Path, ready: impl Fn(&str) -> bool) -> Option<&'static str> {
    let all = stored(workspace).ok()?;
    usable_agent(all.get("default_agent").and_then(Value::as_str), ready)
}

/// The model and reasoning level this space starts [provider] on: the
/// space's own only when [provider] is its default agent, and a level only
/// when [provider] offers it.
pub fn default_pick(workspace: &Path, provider: &crate::providers::Provider) -> crate::providers::Pick {
    let all = stored(workspace).unwrap_or_default();
    if all.get("default_agent").and_then(Value::as_str) != Some(provider.id) {
        return crate::providers::Pick::default();
    }
    let word = |key: &str| all.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    crate::providers::Pick { model: word("default_model"), effort: word("default_effort").filter(|e| provider.efforts.contains(&e.as_str())) }
}

/// Starts new [pane] on the space's default model and reasoning level for
/// [provider], if it sets them. Called before any pick of the pane's own,
/// which then wins.
pub fn start_on_default(workspace: &Path, pane: &str, provider: &str) {
    let Some(p) = crate::providers::get(provider) else { return };
    let pick = default_pick(workspace, p);
    if !pick.is_empty() {
        let _ = crate::providers::set_tuning(workspace, pane, p, pick.model.as_deref(), pick.effort.as_deref(), None);
    }
}

/// The operator's own words for every briefing here.
pub fn custom_system_prompt(workspace: &Path) -> String {
    stored(workspace).ok().and_then(|all| Some(all.get("custom_system_prompt")?.as_str()?.to_string())).unwrap_or_default()
}

/// The operator's own naming prompt for this workspace; empty follows the
/// built-in one.
pub fn thread_namer_prompt(workspace: &Path) -> String {
    stored(workspace).ok().and_then(|all| Some(all.get("thread_namer_prompt")?.as_str()?.to_string())).unwrap_or_default()
}

/// The operator's own Create PR prompt for this workspace; empty follows the
/// built-in one.
pub fn pr_text_prompt(workspace: &Path) -> String {
    stored(workspace).ok().and_then(|all| Some(all.get("pr_text_prompt")?.as_str()?.to_string())).unwrap_or_default()
}

/// The stored settings file, normalised: every key, a missing or wrong-kind one at its default, in the app's key
/// order. A damaged file reads as the defaults. It is the
/// `settings` a thread's `state.json` carries for `get_workspace_state`.
pub fn snapshot(workspace: &Path) -> Value {
    let all = stored(workspace).unwrap_or_default();
    let flag = |key: &str, fallback: bool| all.get(key).and_then(Value::as_bool).unwrap_or(fallback);
    let count = |key: &str, fallback: i64| all.get(key).and_then(Value::as_f64).filter(|v| *v >= 1.0).map_or(fallback, |v| v as i64);
    let text = |key: &str| all.get(key).and_then(Value::as_str).unwrap_or("").to_string();
    let word = |key: &str, words: &[&str], fallback: &str| {
        all.get(key).and_then(Value::as_str).filter(|w| words.contains(w)).unwrap_or(fallback).to_string()
    };
    let git_host = all.get("git_host").and_then(Value::as_str).filter(|w| GIT_HOSTS.contains(w)).map_or(Value::Null, |w| Value::String(w.into()));
    let servers: Vec<Value> = all
        .get("mcp_servers")
        .and_then(Value::as_array)
        .map(|list| list.iter().filter(|v| v.get("id").and_then(Value::as_str).is_some_and(|id| !id.is_empty())).cloned().collect())
        .unwrap_or_default();
    json!({
        "git_host": git_host,
        "auto_merge_request": flag("auto_merge_request", true),
        "grok_max_turns": count("grok_max_turns", 0),
        "question_timeout_seconds": count("question_timeout_seconds", 600),
        "intercept_plan_approval": flag("intercept_plan_approval", false),
        "auto_restore_minimized_on_attention": flag("auto_restore_minimized_on_attention", false),
        "director_approval_mode": word("director_approval_mode", &["prompt"], "auto"),
        "unattended_tool_policy": word("unattended_tool_policy", &["allow"], "pause"),
        "allow_operator_questions": flag("allow_operator_questions", true),
        "wire_workspace_mcp_servers": flag("wire_workspace_mcp_servers", false),
        "diff_base": word("diff_base", &["local"], "remote"),
        "mcp_servers": servers,
        "custom_system_prompt": text("custom_system_prompt"),
        "thread_namer_prompt": text("thread_namer_prompt"),
        "pr_text_prompt": text("pr_text_prompt"),
        "worker_scope_enforcement": word("worker_scope_enforcement", &SCOPE_ENFORCEMENT, "warn"),
        "default_agent": usable_agent(all.get("default_agent").and_then(Value::as_str), |_| true),
        "default_model": text("default_model"),
        "default_effort": text("default_effort"),
    })
}

const GIT_HOSTS: [&str; 7] = ["gitlab", "github", "gitea", "forgejo", "bitbucket", "azure_devops", "gitcafe"];

/// One key of the whole stored object, for the engine's own readers of keys
/// a client is not served (`mcp_servers`).
pub fn stored_key(workspace: &Path, key: &str) -> Result<Option<Value>, WsError> {
    Ok(stored(workspace)?.get(key).cloned())
}

/// A read-modify-write of the whole stored object under the write lock;
/// nothing is written when [change] refuses.
pub fn update<T>(workspace: &Path, change: impl FnOnce(&mut Map<String, Value>) -> Result<T, WsError>) -> Result<T, WsError> {
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = stored(workspace)?;
    let out = change(&mut all)?;
    let text = serde_json::to_string_pretty(&Value::Object(all)).map_err(|e| (ERROR_THREADS_UNREADABLE, format!("settings.json: {e}")))?;
    write_file(&file(workspace), &text)?;
    Ok(out)
}

/// Sets each of [changes]' keys, or clears one given as null. Every key is
/// checked before anything is written, so a refused change writes nothing.
pub fn write(workspace: &Path, changes: &Map<String, Value>) -> Result<Value, WsError> {
    for (key, value) in changes {
        let Some((_, kind)) = KEYS.iter().find(|(k, _)| k == key) else {
            return Err((ERROR_BAD_REQUEST, format!("{key} is not a setting a client changes")));
        };
        if !value.is_null() && !fits(kind, value) {
            return Err((ERROR_BAD_REQUEST, format!("{key} has the wrong kind of value")));
        }
    }
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = stored(workspace)?;
    for (key, value) in changes {
        if value.is_null() {
            all.shift_remove(key);
        } else {
            all.insert(key.clone(), value.clone());
        }
    }
    let text = serde_json::to_string_pretty(&Value::Object(all.clone())).map_err(|e| (ERROR_THREADS_UNREADABLE, format!("settings.json: {e}")))?;
    write_file(&file(workspace), &text)?;
    Ok(reply(&all))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-wsettings-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_write_keeps_the_keys_it_does_not_name_and_shows_only_listed_ones() {
        let dir = scratch("keeps");
        fs::write(file(&dir), r#"{"mcp_servers":[{"env":{"TOKEN":"s"}}],"diff_base":"local","git_host":"github"}"#).unwrap();
        assert_eq!(read(&dir)["values"], json!({"diff_base": "local"}));
        // Full access unless the workspace says to ask.
        assert!(!asks_before_tools(&dir));
        write(&dir, &object(json!({"director_approval_mode": "prompt"}))).unwrap();
        assert!(asks_before_tools(&dir));
        write(&dir, &object(json!({"director_approval_mode": null}))).unwrap();
        assert!(!asks_before_tools(&dir));

        let changed = write(&dir, &object(json!({"diff_base": null, "thread_namer_prompt": "Name it: {{brief}}"}))).unwrap();
        assert_eq!(changed["values"], json!({"thread_namer_prompt": "Name it: {{brief}}"}));
        let on_disk = stored(&dir).unwrap();
        assert_eq!(on_disk["mcp_servers"][0]["env"]["TOKEN"], "s");
        assert_eq!(on_disk["git_host"], "github");
        assert_eq!(thread_namer_prompt(&dir), "Name it: {{brief}}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_default_agent_is_the_spaces_only_while_it_can_run() {
        let dir = scratch("agent");
        let ready = |id: &str| id == "claude" || id == "codex";
        // Unset: each start keeps its own rule.
        assert_eq!(default_agent(&dir, ready), None);
        write(&dir, &object(json!({"default_agent": "codex", "default_model": "gpt-5", "default_effort": "high"}))).unwrap();
        assert_eq!(default_agent(&dir, ready), Some("codex"));
        // Set to an agent that cannot run here: as if unset.
        assert_eq!(default_agent(&dir, |id| id == "claude"), None);
        assert_eq!(usable_agent(Some("nope"), |_| true), None);

        let codex = crate::providers::get("codex").unwrap();
        let pick = default_pick(&dir, codex);
        assert_eq!(pick.model.as_deref(), Some("gpt-5"));
        assert_eq!(pick.effort.as_deref(), codex.efforts.contains(&"high").then_some("high"));
        // The model and level are the default agent's alone.
        assert!(default_pick(&dir, crate::providers::get("claude").unwrap()).is_empty());

        start_on_default(&dir, "t-1", "codex");
        let started = crate::providers::tuning(&dir, "t-1", codex);
        assert_eq!(started["model"], "gpt-5");
        assert_eq!(started["picked"], true);

        assert!(write(&dir, &object(json!({"default_agent": "nope"}))).is_err());
        write(&dir, &object(json!({"default_agent": null}))).unwrap();
        assert_eq!(default_agent(&dir, ready), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unlisted_key_or_an_unknown_mode_writes_nothing() {
        let dir = scratch("refuses");
        assert!(write(&dir, &object(json!({"mcp_servers": []}))).is_err());
        assert!(write(&dir, &object(json!({"diff_base": "panes"}))).is_err());
        assert!(!file(&dir).exists());
        let _ = fs::remove_dir_all(&dir);
    }
}
