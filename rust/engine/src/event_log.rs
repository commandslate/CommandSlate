//! The local structural event log: one session's
//! append-only `events/sessions/<sessionId>.jsonl` under the workspace's own
//! directory (never a project's), and `events/CURRENT` naming the session
//! opened last. Nothing is transmitted.
//!
//! The gate is `eventLogEnabled` in settings.json (`telemetryEnabled` before
//! it), read on every emit, so switching it off stops writing at once and
//! releases each session; switching it on opens a session in every workspace
//! a client has opened this run.
//!
//! Every record goes through a per-type allowlist: an
//! unknown key is dropped and a record missing a required key is not written.
//! A token holds no whitespace, so no task text, message or credential can
//! reach the log. Best effort: an emit never fails its caller.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

/// The event schema version; the consumer pins it.
const SCHEMA_VERSION: u64 = 1;
const EVENTS_DIR: &str = "events";
const SESSIONS_DIR: &str = "sessions";
const CURRENT_FILE: &str = "CURRENT";

/// The event types this engine emits, by their wire names.
pub const SESSION_START: &str = "session.start";
pub const SESSION_END: &str = "session.end";
pub const MERGE_REQUEST_OPENED: &str = "merge_request.opened";
pub const SETTING_CHANGED: &str = "board.setting.changed";
pub const OPERATOR_DECISION: &str = "operator.decision";

#[derive(Clone, Copy)]
enum Kind {
    Id,
    Token,
    Hash,
    Url,
}

#[derive(Clone, Copy)]
struct Attr {
    kind: Kind,
    one_of: Option<&'static [&'static str]>,
}

const fn of(kind: Kind) -> Attr {
    Attr { kind, one_of: None }
}

const fn one_of(values: &'static [&'static str]) -> Attr {
    Attr { kind: Kind::Token, one_of: Some(values) }
}

const ID: Attr = of(Kind::Id);
const TOKEN: Attr = of(Kind::Token);
const HASH: Attr = of(Kind::Hash);
const URL: Attr = of(Kind::Url);

const REASONS: &[&str] = &["normal", "crash_recovery", "shutdown"];
const LAYERS: &[&str] = &["global", "workspace", "folder", "pane", "task", "unavailable"];
const OWNERSHIP: &[&str] = &["bound", "unscoped"];
const OUTCOMES: &[&str] = &["answered", "dismissed", "expired"];

/// The allowed and required keys for the types written here: each key a record
/// may carry, and the ones it must.
fn spec(kind: &str) -> Option<(&'static [(&'static str, Attr)], &'static [&'static str])> {
    const SESSION: &[(&str, Attr)] = &[("reason", one_of(REASONS))];
    const MERGE: &[(&str, Attr)] = &[
        ("mr_id", ID),
        ("url", URL),
        ("branch_name", TOKEN),
        ("head_sha", TOKEN),
        ("worker_id", ID),
        ("task_ownership", one_of(OWNERSHIP)),
        ("task_id", ID),
    ];
    const SETTING: &[(&str, Attr)] = &[("setting_key", TOKEN), ("value_hash", HASH), ("value_enum", TOKEN), ("layer", one_of(LAYERS))];
    const DECISION: &[(&str, Attr)] =
        &[("request_id", ID), ("worker_id", ID), ("outcome", one_of(OUTCOMES)), ("kind", TOKEN), ("selected", TOKEN), ("task_id", ID)];
    match kind {
        SESSION_START | SESSION_END => Some((SESSION, &[])),
        MERGE_REQUEST_OPENED => Some((MERGE, &["mr_id", "worker_id", "task_ownership"])),
        SETTING_CHANGED => Some((SETTING, &["setting_key", "layer"])),
        OPERATOR_DECISION => Some((DECISION, &["request_id", "worker_id", "outcome"])),
        _ => None,
    }
}

/// The value as written, or None when it may not be.
fn admit(key: &str, value: &Value, attr: Attr) -> Option<Value> {
    // `selected` is the one array: option ids only.
    if key == "selected" {
        let ids: Vec<Value> =
            value.as_array()?.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty() && s.len() <= 200).map(|s| json!(s)).collect();
        return (!ids.is_empty()).then_some(Value::Array(ids));
    }
    let text = value.as_str()?;
    match attr.kind {
        Kind::Url => {
            let (scheme, rest) = text.split_once("://")?;
            let web = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
            (web && !rest.is_empty() && !text.chars().any(char::is_whitespace)).then(|| json!(text))
        }
        Kind::Hash => {
            let v = text.trim();
            let hex = (8..=64).contains(&v.len()) && v.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
            hex.then(|| json!(v))
        }
        Kind::Id | Kind::Token => {
            let v = text.trim();
            // A token never holds a sentence: bounded length, no whitespace.
            if v.is_empty() || v.len() > 200 || v.chars().any(char::is_whitespace) {
                return None;
            }
            if attr.one_of.is_some_and(|allowed| !allowed.contains(&v)) {
                return None;
            }
            Some(json!(v))
        }
    }
}

/// An event's redacted and validated attrs: the attrs as written, or
/// None for a record that must not be.
fn redacted(kind: &str, attrs: &Map<String, Value>) -> Option<Map<String, Value>> {
    let (allowed, required) = spec(kind)?;
    let mut out = Map::new();
    for (key, value) in attrs {
        let Some((_, attr)) = allowed.iter().find(|(k, _)| k == key) else { continue };
        if let Some(admitted) = admit(key, value, *attr) {
            out.insert(key.clone(), admitted);
        }
    }
    if required.iter().any(|key| !out.contains_key(*key)) {
        return None;
    }
    if let Some(ownership) = out.get("task_ownership") {
        if (ownership == "bound") != out.contains_key("task_id") {
            return None;
        }
    }
    Some(out)
}

/// A short stable digest, for joining on a value that must not
/// be stored.
pub fn event_hash(value: &str) -> String {
    let digest = Sha256::digest(value.as_bytes());
    digest.iter().take(8).map(|b| format!("{b:02x}")).collect()
}

/// UTC with exactly six fractional digits, so the
/// consumer's string order is time order.
fn timestamp() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string()
}

/// A prefix and twelve of `[a-z0-9]`.
fn opaque_id(prefix: &str) -> String {
    const ALPHABET: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let body: String = (0..12).map(|_| ALPHABET[(rand::random::<u32>() as usize) % ALPHABET.len()] as char).collect();
    format!("{prefix}-{body}")
}

/// One workspace's open session.
struct Session {
    id: String,
    next_seq: u64,
}

impl Session {
    fn sessions_dir(workspace: &Path) -> PathBuf {
        workspace.join(EVENTS_DIR).join(SESSIONS_DIR)
    }

    /// Appends one record, assigning its `seq`. False (and no `seq` used) for
    /// an invalid record or an I/O failure.
    fn append(&mut self, workspace: &Path, kind: &str, attrs: &Map<String, Value>) -> bool {
        let Some(attrs) = redacted(kind, attrs) else { return false };
        let record = json!({
            "v": SCHEMA_VERSION,
            "seq": self.next_seq,
            "ts": timestamp(),
            "session_id": self.id,
            "class": "structural",
            "type": kind,
            "attrs": attrs,
        });
        let dir = Self::sessions_dir(workspace);
        let written = fs::create_dir_all(&dir).and_then(|_| {
            let mut file = fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("{}.jsonl", self.id)))?;
            file.write_all(format!("{record}\n").as_bytes())?;
            file.sync_data()
        });
        if written.is_err() {
            return false;
        }
        self.next_seq += 1;
        true
    }

    /// Points `events/CURRENT` at this session. A hint only,
    /// never a liveness signal.
    fn mark_current(&self, workspace: &Path) -> bool {
        let dir = workspace.join(EVENTS_DIR);
        let temp = dir.join(format!(".{CURRENT_FILE}.{}.tmp", std::process::id()));
        let current = dir.join(CURRENT_FILE);
        let done = fs::create_dir_all(&dir).and_then(|_| fs::write(&temp, format!("{}\n", self.id))).and_then(|_| {
            // Windows cannot rename over an existing file.
            let _ = fs::remove_file(&current);
            fs::rename(&temp, &current)
        });
        done.is_ok()
    }
}

#[derive(Default)]
struct Log {
    /// The open session per workspace directory.
    sessions: HashMap<PathBuf, Session>,
    /// Every workspace a client opened this run, so turning the log on opens
    /// a session in each.
    opened: HashSet<PathBuf>,
}

static LOG: LazyLock<Mutex<Log>> = LazyLock::new(|| Mutex::new(Log::default()));

fn held() -> std::sync::MutexGuard<'static, Log> {
    LOG.lock().unwrap_or_else(|e| e.into_inner())
}

impl Log {
    /// A no-op when one is open.
    fn start(&mut self, workspace: &Path) {
        if self.sessions.contains_key(workspace) {
            return;
        }
        let mut session = Session { id: opaque_id("s"), next_seq: 0 };
        let mut reason = Map::new();
        reason.insert("reason".into(), json!("normal"));
        session.append(workspace, SESSION_START, &reason);
        session.mark_current(workspace);
        self.sessions.insert(workspace.to_path_buf(), session);
    }

    /// Off: every writer released without a `session.end`, and the gate
    /// writes none once the gate is closed. A later opt-in starts afresh.
    fn release(&mut self) {
        self.sessions.clear();
    }
}

/// A client opened [workspace]: its session starts now when the log is on.
pub fn open(data_root: &Path, workspace: &Path) {
    let mut log = held();
    log.opened.insert(workspace.to_path_buf());
    if crate::settings::event_log_enabled(data_root) {
        log.start(workspace);
    } else {
        log.release();
    }
}

/// The gate moved (or may have): on opens a session in each opened
/// workspace, off releases them all.
pub fn sync(data_root: &Path) {
    let mut log = held();
    if crate::settings::event_log_enabled(data_root) {
        let opened: Vec<PathBuf> = log.opened.iter().cloned().collect();
        for workspace in opened {
            log.start(&workspace);
        }
    } else {
        log.release();
    }
}

/// Records one event in [workspace]'s session, opening it when the log is
/// on and none is. Nothing is written while the log is off.
pub fn record(data_root: &Path, workspace: &Path, kind: &str, attrs: Map<String, Value>) -> bool {
    let mut log = held();
    if !crate::settings::event_log_enabled(data_root) {
        log.release();
        return false;
    }
    log.opened.insert(workspace.to_path_buf());
    log.start(workspace);
    match log.sessions.get_mut(workspace) {
        Some(session) => session.append(workspace, kind, &attrs),
        None => false,
    }
}

/// The engine is going: each open session gets its `session.end`.
pub fn end_all(data_root: &Path) {
    let mut log = held();
    let enabled = crate::settings::event_log_enabled(data_root);
    let mut reason = Map::new();
    reason.insert("reason".into(), json!("shutdown"));
    for (workspace, mut session) in log.sessions.drain() {
        if enabled {
            session.append(&workspace, SESSION_END, &reason);
        }
    }
}

/// What a setting's value is hashed from.
fn value_token(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => "<null>".to_string(),
        Some(v) => crate::protocol::dart_json(v),
    }
}

/// One `board.setting.changed` per workspace
/// setting that moved, as its key and a hash of its value.
pub fn record_setting_changes(data_root: &Path, workspace: &Path, before: &Value, after: &Value) {
    let empty = Map::new();
    let before = before.as_object().unwrap_or(&empty);
    let after = after.as_object().unwrap_or(&empty);
    let mut keys: Vec<&String> = after.keys().collect();
    keys.extend(before.keys().filter(|key| !after.contains_key(*key)));
    for key in keys {
        let (was, now) = (value_token(before.get(key)), value_token(after.get(key)));
        if was == now {
            continue;
        }
        let mut attrs = Map::new();
        attrs.insert("setting_key".into(), json!(key));
        attrs.insert("layer".into(), json!("workspace"));
        attrs.insert("value_hash".into(), json!(event_hash(&now)));
        record(data_root, workspace, SETTING_CHANGED, attrs);
    }
}

/// A merge request opened from Source Control: the request's id is the
/// last number in its URL (the URL itself without one), and its title and
/// description are never read.
pub fn record_merge_request(data_root: &Path, workspace: &Path, worker_id: &str, url: &str, branch: Option<&str>) {
    // No query, no fragment.
    let clean = url.split(['?', '#']).next().unwrap_or_default().trim();
    if !clean.contains("://") {
        return;
    }
    let mr_id = clean.rsplit('/').find(|segment| !segment.is_empty() && segment.parse::<u64>().is_ok()).unwrap_or(clean);
    let mut attrs = Map::new();
    attrs.insert("mr_id".into(), json!(mr_id));
    attrs.insert("worker_id".into(), json!(worker_id));
    attrs.insert("task_ownership".into(), json!("unscoped"));
    attrs.insert("url".into(), json!(clean));
    if let Some(branch) = branch.map(str::trim).filter(|b| !b.is_empty()) {
        attrs.insert("branch_name".into(), json!(branch));
    }
    record(data_root, workspace, MERGE_REQUEST_OPENED, attrs);
}

/// An operator question resolved. The prompt and any typed answer never
/// reach the log; options carry labels, not ids, so `selected` is left out.
pub fn record_decision(data_root: &Path, workspace: &Path, request_id: &str, worker_id: &str, outcome: &str, kind: Option<&str>) {
    let mut attrs = Map::new();
    attrs.insert("request_id".into(), json!(request_id));
    attrs.insert("worker_id".into(), json!(worker_id));
    attrs.insert("outcome".into(), json!(outcome));
    if let Some(kind) = kind.filter(|k| !k.is_empty()) {
        attrs.insert("kind".into(), json!(kind));
    }
    record(data_root, workspace, OPERATOR_DECISION, attrs);
}
