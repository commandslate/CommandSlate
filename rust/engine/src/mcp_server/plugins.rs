// The user plugin tools besides `plugin_guide`, over a workspace's `plugins/` folder, one
// `<id>.json` each and `disabled.json` for the operator's switches, read
// through `crate::user_plugins` (the engine's own reader of the same files).
// Every save passes `plugin_guard.rs` before anything is written. Only a
// thread's own agent (a director with a pane id) may use them.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::chat_files::write_atomically;
use super::context::Ctx;
use super::dart_json::dart_string;
use super::plugin_guard;
use super::tools::{dart_trim, Answer};
use crate::protocol::{dart_json, dart_json_indented};
use crate::user_plugins;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 5] = ["plugin_list", "plugin_get", "plugin_save", "plugin_update_data", "plugin_delete"];

const MAX_PER_WORKSPACE: usize = 30;
const ONLY_THREADS: &str = "only a thread's agent can make plugins";

/// The keys a plugin file is written with, in order; any other key follows.
const KEY_ORDER: [&str; 15] = [
    "format",
    "id",
    "name",
    "description",
    "icon",
    "placement",
    "createdBy",
    "createdAt",
    "updatedAt",
    "revision",
    "componentsRevision",
    "protocolVersion",
    "catalogId",
    "components",
    "dataModel",
];

/// Tool [name]'s listing.
pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let id_only = || json!({"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"]});
    let (description, schema) = match name {
        "plugin_list" => (tool_text!("plugin_list"), json!({"type": "object", "properties": {}})),
        "plugin_get" => (tool_text!("plugin_get"), id_only()),
        "plugin_save" => (
            tool_text!("plugin_save"),
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "name": {"type": "string"},
                    "description": {"type": "string"},
                    "icon": {"type": "string"},
                    "placement": {"type": "string", "enum": user_plugins::PLACEMENTS},
                    "components": {"type": "array", "items": {"type": "object"}},
                    "dataModel": {"type": "object"},
                },
                "required": ["id", "name", "components"],
            }),
        ),
        "plugin_update_data" => (
            tool_text!("plugin_update_data"),
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string"},
                    "updates": {
                        "type": "array",
                        "items": {"type": "object", "properties": {"path": {"type": "string"}, "value": {}}},
                    },
                },
                "required": ["id", "updates"],
            }),
        ),
        "plugin_delete" => (tool_text!("plugin_delete"), id_only()),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Why a call was refused; nothing was written.
enum Refusal {
    Plugin(Vec<String>),
    /// A folder or file that could not be written, worded by `dart_io`.
    Io(String),
}

impl From<Vec<String>> for Refusal {
    fn from(errors: Vec<String>) -> Self {
        Refusal::Plugin(errors)
    }
}

fn refused(errors: Vec<String>) -> Answer {
    Answer::Text(dart_json(&json!({"ok": false, "errors": errors})))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let thread = if ctx.is_director() { ctx.pane_id() } else { None };
    let Some(thread) = thread else { return refused(vec!["only a thread's agent can use plugins".into()]) };
    let ws = PathBuf::from(ctx.workspace_root_dir());
    let args = &unstring(args);
    let id = args.get("id");
    let outcome: Result<String, Refusal> = match name {
        "plugin_list" => Ok(list(&ws, thread)),
        "plugin_get" => Ok(get(&ws, id, thread)),
        "plugin_save" => save(&ws, args, thread, ctx.harness()),
        "plugin_update_data" => match id {
            Some(Value::String(id)) => update_data(&ws, id, args.get("updates"), thread),
            _ => return refused(vec!["id: must be text".into()]),
        },
        "plugin_delete" => match id {
            Some(Value::String(id)) => delete(&ws, id, thread),
            _ => return refused(vec!["id: must be text".into()]),
        },
        _ => Ok(dart_json(&json!({"error": format!("unknown plugin tool {name}")}))),
    };
    match outcome {
        Ok(text) => Answer::Text(text),
        Err(Refusal::Plugin(errors)) => refused(errors),
        Err(Refusal::Io(message)) => refused(vec![format!("(plugin): the plugins folder cannot be written: {message}")]),
    }
}

/// [args] with `components`, `dataModel` and `updates` read from their JSON
/// text where a harness or model sent them as a string; a string that is
/// not a list or an object (as the key wants) is left for the guard to name.
fn unstring(args: &Map<String, Value>) -> Map<String, Value> {
    let mut out = args.clone();
    for (key, list) in [("components", true), ("dataModel", false), ("updates", true)] {
        let Some(Value::String(text)) = args.get(key) else { continue };
        match serde_json::from_str::<Value>(text) {
            Ok(v @ Value::Array(_)) if list => out.insert(key.into(), v),
            Ok(v @ Value::Object(_)) if !list => out.insert(key.into(), v),
            _ => None,
        };
    }
    out
}

fn list(ws: &Path, thread: &str) -> String {
    let plugins: Vec<Value> = user_plugins::list(ws)
        .into_iter()
        .map(|s| {
            let field = |k: &str| s.get(k).cloned().unwrap_or(Value::Null);
            let mine = s.pointer("/createdBy/threadId").and_then(Value::as_str) == Some(thread);
            json!({
                "id": field("id"),
                "name": field("name"),
                "description": field("description"),
                "placement": field("placement"),
                "enabled": field("enabled"),
                "mine": mine,
                "broken": field("broken"),
                "revision": field("revision"),
                "updatedAt": field("updatedAt"),
            })
        })
        .collect();
    dart_json(&json!({"plugins": plugins}))
}

fn plugin_file(ws: &Path, id: &str) -> PathBuf {
    user_plugins::plugins_dir(ws).join(format!("{id}.json"))
}

fn get(ws: &Path, id: Option<&Value>, thread: &str) -> String {
    let shown = dart_string(id.unwrap_or(&Value::Null));
    let found =
        id.and_then(Value::as_str).filter(|i| user_plugins::is_plugin_id(i) && plugin_file(ws, i).exists()).map(|i| user_plugins::read(ws, i));
    let Some(m) = found else { return dart_json(&json!({"error": format!("no plugin with id \"{shown}\"")})) };
    if let Some(broken) = &m.broken {
        return dart_json(&json!({"error": format!("plugin \"{shown}\" is broken: {broken}")}));
    }
    // What the operator typed into a plugin is its maker's alone.
    let mine = m.thread_id() == thread;
    let mut out = Map::new();
    for (k, v) in ordered(m.json.clone()) {
        if mine || k != "dataModel" {
            out.insert(k, v);
        }
    }
    out.insert("enabled".into(), json!(!user_plugins::disabled(ws).contains(&m.id)));
    dart_json_indented(&Value::Object(out))
}

/// `UserPlugin.ordered`.
fn ordered(mut json: Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for key in KEY_ORDER {
        if let Some(v) = json.shift_remove(key) {
            out.insert(key.into(), v);
        }
    }
    out.extend(json);
    out
}

/// The file's maker, read even from a broken file; None when
/// there is no file.
fn owner_of(ws: &Path, id: &str) -> Option<String> {
    let text = fs::read_to_string(plugin_file(ws, id)).ok()?;
    let Ok(json) = serde_json::from_str::<Value>(&text) else { return Some(String::new()) };
    Some(json.pointer("/createdBy/threadId").and_then(Value::as_str).unwrap_or_default().to_string())
}

fn not_owner(id: &str) -> Refusal {
    Refusal::Plugin(vec![format!("id: plugin \"{id}\" belongs to another thread; pick a new id")])
}

fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

fn plugin_count(ws: &Path) -> usize {
    static FILE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^[a-z][a-z0-9-]{0,39}\.json$").unwrap());
    fs::read_dir(user_plugins::plugins_dir(ws))
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
                .filter_map(|e| e.file_name().into_string().ok())
                .filter(|n| n != "disabled.json" && FILE.is_match(n))
                .count()
        })
        .unwrap_or(0)
}

/// [KEY_ORDER] first, refused over 256 KiB.
fn write(ws: &Path, json: Map<String, Value>) -> Result<(), Refusal> {
    let id = json.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let text = dart_json_indented(&Value::Object(ordered(json)));
    if text.len() > user_plugins::MAX_FILE_BYTES as usize {
        return Err(vec!["(plugin): the saved file would be over 256 KiB".to_string()].into());
    }
    let dir = user_plugins::plugins_dir(ws);
    fs::create_dir_all(&dir).map_err(|_| Refusal::Io("Creation failed".into()))?;
    write_atomically(&plugin_file(ws, &id).to_string_lossy(), &text).map_err(|_| Refusal::Io("Cannot open file".into()))
}

fn save(ws: &Path, args: &Map<String, Value>, thread: &str, harness: Option<&str>) -> Result<String, Refusal> {
    if thread.is_empty() {
        return Err(vec![ONLY_THREADS.to_string()].into());
    }
    let errors = plugin_guard::check_plugin(args);
    if !errors.is_empty() {
        return Err(errors.into());
    }
    let id = args.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let owner = owner_of(ws, &id);
    if owner.as_deref().is_some_and(|o| o != thread) {
        return Err(not_owner(&id));
    }
    let stamp = now();
    let enabled = !user_plugins::disabled(ws).contains(&id);
    let components = args.get("components").cloned().unwrap_or(Value::Array(Vec::new()));
    let text = |k: &str| args.get(k).and_then(Value::as_str);
    let placement = json!({"kind": text("placement").unwrap_or("deck")});
    let name = dart_trim(text("name").unwrap_or_default()).to_string();
    let description = dart_trim(text("description").unwrap_or_default()).to_string();
    let icon = text("icon").unwrap_or(user_plugins::DEFAULT_ICON).to_string();
    // Saved all the same: parts the operator will never see, such as a Hotkey on one of the app's shortcuts.
    let warnings = plugin_guard::plugin_warnings(args);
    let saved = |revision: u64, created: bool| {
        let mut answer = json!({"ok": true, "id": id, "revision": revision, "created": created, "enabled": enabled});
        if !warnings.is_empty() {
            answer["warnings"] = json!(warnings);
        }
        dart_json(&answer)
    };
    if owner.is_none() {
        if plugin_count(ws) >= MAX_PER_WORKSPACE {
            return Err(vec![format!("id: this workspace already has {MAX_PER_WORKSPACE} plugins; change or delete one of this thread's")].into());
        }
        let data = args.get("dataModel").filter(|d| d.is_object()).cloned().unwrap_or(json!({}));
        let json = json!({
            "format": 1,
            "id": id,
            "name": name,
            "description": description,
            "icon": icon,
            "placement": placement,
            "createdBy": {"threadId": thread, "harness": harness.unwrap_or_default()},
            "createdAt": stamp,
            "updatedAt": stamp,
            "revision": 1,
            "componentsRevision": 1,
            "protocolVersion": "1.0",
            "catalogId": plugin_guard::CATALOG_ID,
            "components": components,
            "dataModel": data,
        });
        write(ws, json.as_object().cloned().unwrap_or_default())?;
        return Ok(saved(1, true));
    }
    let old = user_plugins::read(ws, &id);
    let healthy = old.broken.is_none();
    let old_components = if healthy { old.json.get("components").cloned().unwrap_or(json!([])) } else { json!([]) };
    let same_layout = healthy && dart_json(&old_components) == dart_json(&components);
    let revision = old.revision() + 1;
    let components_revision = if healthy { old.json.get("componentsRevision").and_then(Value::as_u64).unwrap_or(0) } else { 0 };
    let old_harness = if healthy { old.json.get("createdBy").and_then(|c| c.get("harness")).and_then(Value::as_str).unwrap_or_default() } else { "" };
    let old_created = if healthy { old.json.get("createdAt").and_then(Value::as_str).unwrap_or_default() } else { "" };
    let mut json = old.json.clone();
    let mut set = |k: &str, v: Value| {
        json.insert(k.into(), v);
    };
    set("format", json!(1));
    set("id", json!(id));
    set("name", json!(name));
    set("description", json!(description));
    set("icon", json!(icon));
    set("placement", placement);
    set("createdBy", json!({"threadId": thread, "harness": harness.unwrap_or(old_harness)}));
    set("createdAt", json!(if old_created.is_empty() { stamp.as_str() } else { old_created }));
    set("updatedAt", json!(stamp));
    set("revision", json!(revision));
    set("componentsRevision", json!(if same_layout { components_revision } else { components_revision + 1 }));
    set("protocolVersion", json!("1.0"));
    set("catalogId", json!(plugin_guard::CATALOG_ID));
    set("components", components);
    if let Some(data) = args.get("dataModel").filter(|d| d.is_object()) {
        json.insert("dataModel".into(), data.clone());
    } else if !json.get("dataModel").is_some_and(Value::is_object) {
        json.insert("dataModel".into(), json!({}));
    }
    write(ws, json)?;
    Ok(saved(revision, false))
}

/// A healthy plugin [thread] made.
fn own_plugin(ws: &Path, id: &str, thread: &str) -> Result<user_plugins::Read, Refusal> {
    if !user_plugins::is_plugin_id(id) {
        return Err(vec!["id: not a plugin id".to_string()].into());
    }
    let Some(owner) = owner_of(ws, id) else { return Err(vec![format!("id: no plugin with id \"{id}\"")].into()) };
    if owner != thread {
        return Err(not_owner(id));
    }
    let m = user_plugins::read(ws, id);
    if let Some(broken) = &m.broken {
        return Err(vec![format!("id: plugin \"{id}\" is broken ({broken}); save it again")].into());
    }
    Ok(m)
}

fn update_data(ws: &Path, id: &str, updates: Option<&Value>, thread: &str) -> Result<String, Refusal> {
    if thread.is_empty() {
        return Err(vec![ONLY_THREADS.to_string()].into());
    }
    let m = own_plugin(ws, id, thread)?;
    let components = m.json.get("components").and_then(Value::as_array).cloned().unwrap_or_default();
    let data = plugin_guard::check_update(&components, &m.data_model(), id, updates)?;
    let revision = m.revision() + 1;
    let mut json = m.json.clone();
    json.insert("updatedAt".into(), json!(now()));
    json.insert("revision".into(), json!(revision));
    json.insert("dataModel".into(), data);
    write(ws, json)?;
    Ok(dart_json(&json!({"ok": true, "revision": revision})))
}

fn delete(ws: &Path, id: &str, thread: &str) -> Result<String, Refusal> {
    if thread.is_empty() {
        return Err(vec![ONLY_THREADS.to_string()].into());
    }
    own_plugin(ws, id, thread)?;
    user_plugins::delete(ws, id).map_err(|_| Refusal::Io("Deletion failed".into()))?;
    Ok(dart_json(&json!({"ok": true})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_sent_as_json_text_are_read_as_json() {
        let args = json!({
            "id": "r",
            "name": "R",
            "components": "[{\"id\": \"root\", \"component\": \"Text\", \"text\": \"Hi\"}]",
            "dataModel": "{\"n\": 1}",
            "updates": "[{\"path\": \"/n\", \"value\": 2}]",
        });
        let out = unstring(args.as_object().unwrap());
        assert_eq!(out["components"], json!([{"id": "root", "component": "Text", "text": "Hi"}]));
        assert_eq!(out["dataModel"], json!({"n": 1}));
        assert_eq!(out["updates"], json!([{"path": "/n", "value": 2}]));
        assert_eq!(plugin_guard::check_plugin(&out), Vec::<String>::new());
    }

    #[test]
    fn text_of_the_wrong_shape_is_left_for_the_guard() {
        let args = json!({"id": "r", "name": "R", "components": "{\"id\": \"root\"}", "dataModel": "[1]"});
        let out = unstring(args.as_object().unwrap());
        assert_eq!(out["components"], json!("{\"id\": \"root\"}"));
        assert_eq!(out["dataModel"], json!("[1]"));
        assert!(!plugin_guard::check_plugin(&out).is_empty());
    }

    // --- Interactive containers group

    #[test]
    fn a_hotkey_on_an_app_shortcut_is_saved_and_its_warning_comes_back() {
        let ws = std::env::temp_dir().join(format!("cs-plugin-warnings-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        let plugin = |keys: &str| {
            json!({"id": "keys", "name": "Keys", "components": [
                {"id": "root", "component": "Column", "children": ["key"]},
                {"id": "key", "component": "Hotkey", "keys": keys, "action": {"event": {"name": "go"}}}
            ]})
            .as_object()
            .cloned()
            .unwrap()
        };
        let answer: Value = serde_json::from_str(&save(&ws, &plugin("mod+k"), "t-1", None).ok().unwrap()).unwrap();
        assert_eq!(answer["ok"], json!(true));
        assert_eq!(answer["warnings"].as_array().map(Vec::len), Some(1));
        assert!(answer["warnings"][0].as_str().unwrap().starts_with("components[1].keys: mod+k is one of CommandSlate's own shortcuts"));
        let answer: Value = serde_json::from_str(&save(&ws, &plugin("mod+shift+u"), "t-1", None).ok().unwrap()).unwrap();
        assert_eq!(answer.get("warnings"), None);
        let _ = fs::remove_dir_all(&ws);
    }
}
