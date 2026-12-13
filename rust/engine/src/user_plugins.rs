// A workspace's user plugins (plugin1): one
// `<workspaceDir>/plugins/<id>.json` per plugin (format 1) and `plugins/disabled.json`
// for the ones the operator switched off. An agent's saves are the MCP
// server's; the engine writes only the operator's switch, delete and typing,
// and caps sizes without validating components, since the React client's
// strict A2UI processor checks them before drawing. A file is read as
// `UserPlugin.read` reads it, with the same broken codes in the same order.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, SystemTime};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::sync::Locked;
use crate::workspaces::write_file;

/// A bigger file is broken and never parsed.
pub const MAX_FILE_BYTES: u64 = 262_144;
pub const MAX_COMPONENTS: usize = 300;
/// A plugin's data model cap, encoded.
pub const MAX_DATA_MODEL_BYTES: usize = 131_072;
/// A scalar is 0, an object or a list one more than its deepest member.
pub const MAX_DEPTH: usize = 24;
pub const MAX_ARRAY: usize = 1000;
/// A plugin action's cap, encoded.
pub const MAX_ACTION_BYTES: usize = 32_768;
/// The largest data model an action turn repeats.
pub const ACTION_PROMPT_DATA_BYTES: usize = 16_384;
/// A second action of one plugin sooner than this is dropped.
pub const ACTION_GAP: Duration = Duration::from_millis(750);

pub const CATALOG_ID: &str = "https://commandslate.ai/a2ui/catalogs/deck/v1/catalog.json";
pub const PROTOCOL_VERSION: &str = "1.0";
pub const FORMAT: i64 = 1;
pub const DISABLED_FILE: &str = "disabled.json";
pub const DEFAULT_ICON: &str = "star";
/// A deck tab, also drawn live in its chat, or also drawn in the thread
/// sidebar under the threads; deck first.
pub const PLACEMENTS: [&str; 3] = ["deck", "chat", "sidebar"];

/// `chatPluginIdOf`'s call half: the plugin a `plugin_save` call (any server
/// prefix) asks to place in the chat, from its arguments alone.
pub fn chat_plugin_id<'a>(tool: &str, args: &'a Map<String, Value>) -> Option<&'a str> {
    let bare = tool.rsplit("__").next().unwrap_or(tool);
    if bare != "plugin_save" || args.get("placement").and_then(Value::as_str) != Some(PLACEMENTS[1]) {
        return None;
    }
    args.get("id").and_then(Value::as_str).filter(|id| !id.is_empty())
}

/// Whether a `plugin_save` [result] may have written the plugin: anything but the
/// tool's own refusal, `{"ok": false, ...}`, which it returns without
/// `isError`. A result in another shape is taken as written.
pub fn plugin_saved(result: &str) -> bool {
    let trimmed = result.trim();
    if !trimmed.starts_with('{') {
        return true;
    }
    serde_json::from_str::<Value>(trimmed).map_or(true, |v| v.get("ok") != Some(&Value::Bool(false)))
}

/// A rewritten file puts these first, then any other key as read.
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

/// The tab icons both clients map.
const ICON_NAMES: [&str; 59] = [
    "accountCircle",
    "add",
    "arrowBack",
    "arrowForward",
    "attachFile",
    "calendarToday",
    "call",
    "camera",
    "check",
    "close",
    "delete",
    "download",
    "edit",
    "event",
    "error",
    "fastForward",
    "favorite",
    "favoriteOff",
    "folder",
    "help",
    "home",
    "info",
    "locationOn",
    "lock",
    "lockOpen",
    "mail",
    "menu",
    "moreVert",
    "moreHoriz",
    "notificationsOff",
    "notifications",
    "pause",
    "payment",
    "person",
    "phone",
    "photo",
    "play",
    "print",
    "refresh",
    "rewind",
    "search",
    "send",
    "settings",
    "share",
    "shoppingCart",
    "skipNext",
    "skipPrevious",
    "star",
    "starHalf",
    "starOff",
    "stop",
    "upload",
    "visibility",
    "visibilityOff",
    "volumeDown",
    "volumeMute",
    "volumeOff",
    "volumeUp",
    "warning",
];

static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9-]{0,39}$").unwrap());
static FILE_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z][a-z0-9-]{0,39}\.json$").unwrap());

/// A plugin id. Every path built from an id is checked against this first, as
/// it is what keeps a path inside `plugins/`.
pub fn is_plugin_id(id: &str) -> bool {
    ID.is_match(id)
}

pub fn surface_id(id: &str) -> String {
    format!("plugin-{id}")
}

pub fn plugins_dir(ws: &Path) -> PathBuf {
    ws.join("plugins")
}

fn file_of(ws: &Path, id: &str) -> Option<PathBuf> {
    is_plugin_id(id).then(|| plugins_dir(ws).join(format!("{id}.json")))
}

/// Compact JSON.
pub fn encoded_bytes(value: &Value) -> usize {
    serde_json::to_string(value).map_or(usize::MAX, |s| s.len())
}

pub fn depth(value: &Value) -> usize {
    match value {
        Value::Object(m) => 1 + m.values().map(depth).max().unwrap_or(0),
        Value::Array(a) => 1 + a.iter().map(depth).max().unwrap_or(0),
        _ => 0,
    }
}

fn longest_list(value: &Value) -> usize {
    match value {
        Value::Object(m) => m.values().map(longest_list).max().unwrap_or(0),
        Value::Array(a) => a.iter().map(longest_list).max().unwrap_or(0).max(a.len()),
        _ => 0,
    }
}

/// The size, depth and list caps on a data model
/// the operator's own typing produced (string length is the agent's cap).
pub fn data_within_limits(data: &Value) -> bool {
    data.is_object() && encoded_bytes(data) <= MAX_DATA_MODEL_BYTES && depth(data) <= MAX_DEPTH && longest_list(data) <= MAX_ARRAY
}

/// One plugin file as read: its JSON (empty when it is not an object) and why
/// it cannot be shown, or None.
pub struct Read {
    pub id: String,
    pub json: Map<String, Value>,
    pub broken: Option<String>,
}

fn broken(id: &str, why: &str) -> Read {
    Read { id: id.into(), json: Map::new(), broken: Some(why.into()) }
}

/// Why a plugin file cannot be shown: the `kPluginBroken…` codes, which each
/// client words in its own language.
pub mod broken_code {
    pub const UNREADABLE: &str = "unreadable";
    pub const FILE_TOO_BIG: &str = "fileTooBig";
    pub const NOT_JSON: &str = "notJson";
    pub const NOT_OBJECT: &str = "notObject";
    pub const FORMAT: &str = "format";
    pub const ID_MISMATCH: &str = "idMismatch";
    pub const PLACEMENT: &str = "placement";
    pub const CATALOG: &str = "catalog";
    pub const NO_NAME: &str = "noName";
    pub const NO_CREATED_BY: &str = "noCreatedBy";
    pub const NO_REVISION: &str = "noRevision";
    pub const NO_COMPONENTS_REVISION: &str = "noComponentsRevision";
    pub const NO_COMPONENTS: &str = "noComponents";
    pub const NO_DATA_MODEL: &str = "noDataModel";
    pub const TOO_MANY_COMPONENTS: &str = "tooManyComponents";
    pub const TOO_DEEP: &str = "tooDeep";
    pub const LIST_TOO_LONG: &str = "listTooLong";
    pub const DATA_MODEL_TOO_BIG: &str = "dataModelTooBig";
}

/// Over the depth limit, or a list over its cap, depth first.
fn shape_problem(value: &Value) -> Option<&'static str> {
    if depth(value) > MAX_DEPTH {
        Some(broken_code::TOO_DEEP)
    } else if longest_list(value) > MAX_ARRAY {
        Some(broken_code::LIST_TOO_LONG)
    } else {
        None
    }
}

/// `UserPlugin.brokenReason`.
fn broken_reason(id: &str, json: &Map<String, Value>) -> Option<&'static str> {
    use broken_code as code;
    let is_int = |key: &str| json.get(key).is_some_and(|v| v.is_i64() || v.is_u64());
    // Compared as numbers: 1.0 is 1.
    if json.get("format").and_then(Value::as_f64) != Some(FORMAT as f64) {
        return Some(code::FORMAT);
    }
    if json.get("id").and_then(Value::as_str) != Some(id) {
        return Some(code::ID_MISMATCH);
    }
    let placement = json.get("placement").and_then(|p| p.get("kind")).and_then(Value::as_str);
    if !placement.is_some_and(|p| PLACEMENTS.contains(&p)) {
        return Some(code::PLACEMENT);
    }
    if json.get("protocolVersion").and_then(Value::as_str) != Some(PROTOCOL_VERSION)
        || json.get("catalogId").and_then(Value::as_str) != Some(CATALOG_ID)
    {
        return Some(code::CATALOG);
    }
    if !json.get("name").is_some_and(Value::is_string) {
        return Some(code::NO_NAME);
    }
    if !json.get("createdBy").and_then(|c| c.get("threadId")).is_some_and(Value::is_string) {
        return Some(code::NO_CREATED_BY);
    }
    if !is_int("revision") {
        return Some(code::NO_REVISION);
    }
    if !is_int("componentsRevision") {
        return Some(code::NO_COMPONENTS_REVISION);
    }
    let Some(components) = json.get("components").filter(|c| c.is_array()) else {
        return Some(code::NO_COMPONENTS);
    };
    let Some(data) = json.get("dataModel").filter(|d| d.is_object()) else {
        return Some(code::NO_DATA_MODEL);
    };
    if components.as_array().map_or(0, Vec::len) > MAX_COMPONENTS {
        return Some(code::TOO_MANY_COMPONENTS);
    }
    if let Some(why) = shape_problem(components).or_else(|| shape_problem(data)) {
        return Some(why);
    }
    if encoded_bytes(data) > MAX_DATA_MODEL_BYTES {
        return Some(code::DATA_MODEL_TOO_BIG);
    }
    None
}

/// Never fails; a file that cannot be shown is broken.
pub fn read(ws: &Path, id: &str) -> Read {
    use broken_code as code;
    let Some(file) = file_of(ws, id) else { return broken(id, code::UNREADABLE) };
    match fs::metadata(&file) {
        Ok(meta) if meta.len() > MAX_FILE_BYTES => return broken(id, code::FILE_TOO_BIG),
        Ok(_) => {}
        Err(_) => return broken(id, code::UNREADABLE),
    }
    let Ok(text) = fs::read_to_string(&file) else { return broken(id, code::UNREADABLE) };
    if text.len() as u64 > MAX_FILE_BYTES {
        return broken(id, code::FILE_TOO_BIG);
    }
    let decoded = match serde_json::from_str::<Value>(&text) {
        Ok(decoded) => decoded,
        // Past serde_json's nesting limit: the file is too deep.
        Err(e) if e.to_string().starts_with("recursion limit exceeded") => return broken(id, code::TOO_DEEP),
        Err(_) => return broken(id, code::NOT_JSON),
    };
    let Value::Object(json) = decoded else { return broken(id, code::NOT_OBJECT) };
    let why = broken_reason(id, &json).map(String::from);
    Read { id: id.into(), json, broken: why }
}

impl Read {
    fn text(&self, key: &str) -> String {
        if self.broken.is_some() {
            return String::new();
        }
        self.json.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
    }

    fn created_by(&self, key: &str) -> String {
        if self.broken.is_some() {
            return String::new();
        }
        let by = self.json.get("createdBy").and_then(|c| c.get(key));
        by.and_then(Value::as_str).unwrap_or_default().to_string()
    }

    pub fn revision(&self) -> u64 {
        if self.broken.is_some() {
            return 0;
        }
        self.json.get("revision").and_then(Value::as_u64).unwrap_or(0)
    }

    fn components_revision(&self) -> u64 {
        if self.broken.is_some() {
            return 0;
        }
        self.json.get("componentsRevision").and_then(Value::as_u64).unwrap_or(0)
    }

    pub fn name(&self) -> String {
        if self.broken.is_some() {
            self.id.clone()
        } else {
            self.text("name")
        }
    }

    /// The thread that made it, which its actions go to; empty when broken.
    pub fn thread_id(&self) -> String {
        self.created_by("threadId")
    }

    /// `UserPlugin.placement`: `deck`, `chat` or `sidebar`; deck when broken.
    fn placement(&self) -> &str {
        match self.json.get("placement").and_then(|p| p.get("kind")).and_then(Value::as_str) {
            Some(kind) if self.broken.is_none() => kind,
            _ => PLACEMENTS[0],
        }
    }

    fn icon(&self) -> String {
        let icon = self.json.get("icon").and_then(Value::as_str);
        match icon {
            Some(icon) if self.broken.is_none() && ICON_NAMES.contains(&icon) => icon.into(),
            _ => DEFAULT_ICON.into(),
        }
    }

    pub fn data_model(&self) -> Value {
        match self.json.get("dataModel") {
            Some(d) if self.broken.is_none() && d.is_object() => d.clone(),
            _ => json!({}),
        }
    }

    /// `UserPluginSummary.toJson`, the wire's `UserPluginSummary`.
    pub fn summary(&self, enabled: bool) -> Value {
        json!({
            "id": self.id,
            "name": self.name(),
            "description": self.text("description"),
            "icon": self.icon(),
            "placement": self.placement(),
            "enabled": enabled,
            "createdBy": {"threadId": self.created_by("threadId"), "harness": self.created_by("harness")},
            "revision": self.revision(),
            "componentsRevision": self.components_revision(),
            "updatedAt": self.text("updatedAt"),
            "broken": self.broken,
        })
    }
}

/// The ids with a plugin file, sorted.
fn ids(ws: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(plugins_dir(ws)) else { return Vec::new() };
    let mut out: Vec<String> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().into_string().ok())
        .filter(|name| name != DISABLED_FILE && FILE_NAME.is_match(name))
        .map(|name| name.trim_end_matches(".json").to_string())
        .collect();
    out.sort();
    out
}

/// The ids the operator switched off. A damaged list reads as none off.
pub fn disabled(ws: &Path) -> Vec<String> {
    let text = fs::read_to_string(plugins_dir(ws).join(DISABLED_FILE)).unwrap_or_default();
    let parsed = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
    let mut out: Vec<String> =
        parsed.get("ids").and_then(Value::as_array).map(|ids| ids.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default();
    out.sort();
    out.dedup();
    out
}

fn write_disabled(ws: &Path, mut ids: Vec<String>) -> Result<(), String> {
    ids.sort();
    ids.dedup();
    let text = serde_json::to_string_pretty(&json!({"format": FORMAT, "ids": ids})).unwrap_or_default();
    write_file(&plugins_dir(ws).join(DISABLED_FILE), &text).map_err(|(_, e)| e)
}

/// Every plugin in [ws], broken ones included: by name ignoring case, then id.
pub fn list(ws: &Path) -> Vec<Value> {
    let off = disabled(ws);
    let mut out: Vec<(String, String, Value)> = ids(ws)
        .into_iter()
        .map(|id| {
            let plugin_ = read(ws, &id);
            let summary = plugin_.summary(!off.contains(&id));
            (plugin_.name().to_lowercase(), id, summary)
        })
        .collect();
    out.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    out.into_iter().map(|(_, _, s)| s).collect()
}

/// The whole file plus `enabled`, or None when there is no such plugin or it is broken.
pub fn get(ws: &Path, id: &str) -> Option<Value> {
    let file = file_of(ws, id)?;
    if !file.exists() {
        return None;
    }
    let plugin_ = read(ws, id);
    if plugin_.broken.is_some() {
        return None;
    }
    let mut out = ordered(plugin_.json);
    out.insert("enabled".into(), json!(!disabled(ws).iter().any(|d| d == id)));
    Some(Value::Object(out))
}

/// The operator's switch. An id that is not a plugin id is refused.
pub fn set_enabled(ws: &Path, id: &str, on: bool) -> Result<(), String> {
    if !is_plugin_id(id) {
        return Err(format!("{id:?} is not a plugin id"));
    }
    let mut off = disabled(ws);
    let was = off.iter().any(|d| d == id);
    if on == was {
        if on {
            off.retain(|d| d != id);
        } else {
            off.push(id.into());
        }
        write_disabled(ws, off)?;
    }
    Ok(())
}

/// The operator's delete: the file, then its id in `disabled.json`.
pub fn delete(ws: &Path, id: &str) -> Result<(), String> {
    let file = file_of(ws, id).ok_or_else(|| format!("{id:?} is not a plugin id"))?;
    match fs::remove_file(&file) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(format!("{}: {e}", file.display())),
    }
    let mut off = disabled(ws);
    if off.iter().any(|d| d == id) {
        off.retain(|d| d != id);
        write_disabled(ws, off)?;
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub enum SaveDataError {
    /// No such plugin, or its file is broken.
    Unknown,
    /// The file is at this revision now, not the one given.
    Conflict(u64),
    /// Over a limit; nothing was written.
    TooBig,
    Write(String),
}

/// `UserPlugin.ordered`: [KEY_ORDER] first, then any other key as read.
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

/// The operator's typing saved only over
/// [revision], since an agent's write wins. Returns the new revision.
pub fn save_data(ws: &Path, id: &str, revision: u64, data: Value) -> Result<u64, SaveDataError> {
    let file = file_of(ws, id).ok_or(SaveDataError::Unknown)?;
    if !file.exists() {
        return Err(SaveDataError::Unknown);
    }
    let plugin_ = read(ws, id);
    if plugin_.broken.is_some() {
        return Err(SaveDataError::Unknown);
    }
    if plugin_.revision() != revision {
        return Err(SaveDataError::Conflict(plugin_.revision()));
    }
    if !data_within_limits(&data) {
        return Err(SaveDataError::TooBig);
    }
    let next = revision + 1;
    let mut json = plugin_.json;
    json.insert("updatedAt".into(), json!(now()));
    json.insert("revision".into(), json!(next));
    json.insert("dataModel".into(), data);
    let text = serde_json::to_string_pretty(&Value::Object(ordered(json))).unwrap_or_default();
    if text.len() as u64 > MAX_FILE_BYTES {
        return Err(SaveDataError::TooBig);
    }
    write_file(&file, &text).map_err(|(_, e)| SaveDataError::Write(e))?;
    Ok(next)
}

/// UTC with milliseconds and `Z`.
fn now() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string()
}

/// What the watcher compares: each plugin file's and `disabled.json`'s name,
/// length and modification time, sorted by name. The off list is in it so
/// a switch made by another client is noticed too.
pub fn signature(ws: &Path) -> Vec<(String, u64, SystemTime)> {
    let Ok(entries) = fs::read_dir(plugins_dir(ws)) else { return Vec::new() };
    let mut out: Vec<(String, u64, SystemTime)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().into_string().ok()?;
            if name != DISABLED_FILE && !FILE_NAME.is_match(&name) {
                return None;
            }
            let meta = e.metadata().ok().filter(|m| m.is_file())?;
            Some((name, meta.len(), meta.modified().unwrap_or(SystemTime::UNIX_EPOCH)))
        })
        .collect();
    out.sort();
    out
}

/// [envelope] (an action envelope, or the action
/// inside one) as `{version, action: {name, surfaceId, sourceComponentId,
/// timestamp, userMessage?, context}}`, userMessage trimmed and only when
/// it holds more than whitespace.
pub fn action_envelope(envelope: &Value) -> Option<Value> {
    let inner = match envelope.get("action") {
        Some(a) if a.is_object() => a,
        _ => envelope,
    };
    let inner = inner.as_object()?;
    let text = |key: &str| inner.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let message = text("userMessage").trim().to_string();
    let mut action = Map::new();
    action.insert("name".into(), json!(text("name")));
    action.insert("surfaceId".into(), json!(text("surfaceId")));
    action.insert("sourceComponentId".into(), json!(text("sourceComponentId")));
    action.insert("timestamp".into(), json!(text("timestamp")));
    if !message.is_empty() {
        action.insert("userMessage".into(), json!(message));
    }
    let context = inner.get("context").filter(|c| c.is_object()).cloned().unwrap_or_else(|| json!({}));
    action.insert("context".into(), context);
    Some(json!({"version": PROTOCOL_VERSION, "action": Value::Object(action)}))
}

/// The turn the maker of [plugin_] receives for [action],
/// with the surface's whole [data] when it is small enough to repeat.
pub fn action_line(plugin_: &Read, action: &Value, data: &Value) -> Option<String> {
    let envelope = action_envelope(action)?;
    let message = envelope["action"].get("userMessage").and_then(Value::as_str).unwrap_or_default().to_string();
    let data = serde_json::to_string(data).unwrap_or_else(|_| "{}".into());
    let data_line = if data.len() <= ACTION_PROMPT_DATA_BYTES {
        crate::thread_brief::render("plugins/action_data_model", &[("data_model", &data)])
    } else {
        crate::thread_brief::render("plugins/action_data_model_too_big", &[])
    };
    let action = serde_json::to_string(&envelope).unwrap_or_default();
    Some(crate::thread_brief::render(
        "plugins/action",
        &[("plugin_name", &plugin_.name()), ("plugin_id", &plugin_.id), ("user_message", &message), ("action", &action), ("data_model", &data_line)],
    ))
}

static LAST_ACTION: LazyLock<Mutex<HashMap<PathBuf, i64>>> = LazyLock::new(Mutex::default);

/// Whether an action of the plugin at [file], pressed at [pressed_ms], may go:
/// The action gap after the last one that went. The gap is measured
/// between presses, as the client measured it, so a slow request does not
/// make two presses look closer than they were. One that may is counted as
/// gone.
pub fn take_action_slot(file: &Path, pressed_ms: i64) -> bool {
    let gap = ACTION_GAP.as_millis() as i64;
    let mut last = LAST_ACTION.locked();
    if last.get(file).is_some_and(|at| (0..gap).contains(&(pressed_ms - at))) {
        return false;
    }
    let now = chrono::Utc::now().timestamp_millis();
    last.retain(|_, at| now - *at < gap);
    last.insert(file.to_path_buf(), pressed_ms);
    true
}

/// When [action] was pressed, from its `timestamp`, else now.
fn pressed_ms(action: &Value) -> i64 {
    let inner = action.get("action").unwrap_or(action);
    inner
        .get("timestamp")
        .and_then(Value::as_str)
        .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
        .map_or_else(|| chrono::Utc::now().timestamp_millis(), |t| t.timestamp_millis())
}

/// Why an action for [id] cannot go to its maker, checked before the turn
/// is built: the wire's error code and message.
pub enum ActionRefusal {
    UnknownPlugin,
    BadRequest(String),
    UnknownThread(String),
    /// Inside the gap: answered ok, nothing sent.
    Dropped,
}

/// `pluginAction`'s checks, in order, and the maker's thread id and the turn.
pub fn prepare_action(ws: &Path, id: &str, action: &Value, data: &Value) -> Result<(String, String), ActionRefusal> {
    let file = file_of(ws, id).ok_or(ActionRefusal::UnknownPlugin)?;
    if !file.exists() {
        return Err(ActionRefusal::UnknownPlugin);
    }
    let plugin_ = read(ws, id);
    if plugin_.broken.is_some() {
        return Err(ActionRefusal::UnknownPlugin);
    }
    if !action.is_object() || encoded_bytes(action) > MAX_ACTION_BYTES {
        return Err(ActionRefusal::BadRequest(format!("action must be an object of at most {MAX_ACTION_BYTES} bytes")));
    }
    let inner = action.get("action").unwrap_or(action);
    if inner.get("surfaceId").and_then(Value::as_str) != Some(surface_id(id).as_str()) {
        return Err(ActionRefusal::BadRequest(format!("action.surfaceId must be {}", surface_id(id))));
    }
    if !data_within_limits(data) {
        return Err(ActionRefusal::BadRequest("dataModel is over a limit".into()));
    }
    if !take_action_slot(&file, pressed_ms(action)) {
        return Err(ActionRefusal::Dropped);
    }
    let owner = plugin_.thread_id();
    let records = crate::threads::read_threads(ws).unwrap_or_default();
    if owner.is_empty() || !records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(owner.as_str())) {
        return Err(ActionRefusal::UnknownThread(format!("the thread that made {} is gone", plugin_.name())));
    }
    let line = action_line(&plugin_, action, data).ok_or(ActionRefusal::BadRequest("action is not an action".into()))?;
    Ok((owner, line))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn chat_plugin_id_needs_a_chat_placed_plugin_save_with_an_id() {
        let chat = args(json!({"id": "todo", "placement": "chat"}));
        assert_eq!(chat_plugin_id("mcp__commandslate-mcp__plugin_save", &chat), Some("todo"));
        assert_eq!(chat_plugin_id("plugin_save", &chat), Some("todo"));
        assert_eq!(chat_plugin_id("mcp__commandslate-mcp__plugin_get", &chat), None);
        assert_eq!(chat_plugin_id("plugin_save", &args(json!({"id": "todo", "placement": "deck"}))), None);
        assert_eq!(chat_plugin_id("plugin_save", &args(json!({"id": "todo"}))), None);
        assert_eq!(chat_plugin_id("plugin_save", &args(json!({"id": "", "placement": "chat"}))), None);
        assert_eq!(chat_plugin_id("plugin_save", &args(json!({"placement": "chat"}))), None);
    }

    #[test]
    fn only_the_tools_own_refusal_counts_as_not_saved() {
        assert!(plugin_saved(r#"{"ok":true,"id":"r","revision":1}"#));
        assert!(!plugin_saved(r#"{"ok":false,"errors":["x"]}"#));
        assert!(!plugin_saved(" {\"ok\": false}\n"));
        assert!(plugin_saved("Error: something else"));
        assert!(plugin_saved("{not json"));
        assert!(plugin_saved(""));
    }
}
