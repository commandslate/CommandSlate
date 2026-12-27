//! Writing the Team (teamw1): a teammate added, changed or removed in a
//! workspace's `team.json`, and the starting roles.
//!
//! The app holds the team in memory and rewrites the file whole, so every
//! write here is refused while an app window has the workspace open. A
//! changed record is written in `Teammate.toJson`'s key order with whatever
//! else it carried kept after; every other record goes back as it was read.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::protocol::dart_json_indented;
use crate::team::team_file;
use crate::threads::{self, CHAT_PROVIDERS};
use crate::wire::{ERROR_TEAM_UNREADABLE, ERROR_UNKNOWN_TEAMMATE};
use crate::workspaces::{write_file, WsError};

/// The colours a face may wear, by index.
const HUES: i64 = 8;

/// `Teammate.toJson`'s keys, in its order.
const KEY_ORDER: [&str; 21] = [
    "id",
    "name",
    "intent",
    "folders",
    "providerId",
    "model",
    "effort",
    "style",
    "role",
    "icon",
    "hue",
    "face",
    "mayDo",
    "threadStart",
    "handOff",
    "access",
    "host",
    "createdAt",
    "threads",
    "tickets",
    "worktrees",
];

/// What the operator sets on a teammate. `shared` and the history are not
/// here: the app and the teammate's own work write those.
const EDITABLE: [&str; 14] = [
    "automations",
    "triggerSources",
    "name",
    "intent",
    "folders",
    "providerId",
    "model",
    "effort",
    "style",
    "role",
    "hue",
    "face",
    "mayDo",
    "access",
];

/// One starting role (`TeamRole`), its words from the prompt library.
struct Role {
    key: &'static str,
    icon: &'static str,
    hue: i64,
    thread_start: &'static str,
    intent: &'static str,
    style: &'static str,
    may_do: &'static str,
}

macro_rules! role_text {
    ($role:literal, $part:literal) => {
        include_str!(concat!("../../../prompts/teammates/roles/", $role, "/", $part, ".md"))
    };
}

/// The role whose threads start as coordinators that open their own pull request.
pub const BUILDER_ROLE: &str = "builder";

/// The starting roles, in order.
const ROLES: [Role; 5] = [
    Role {
        key: "researcher",
        icon: "search",
        hue: 5,
        thread_start: "never",
        intent: role_text!("researcher", "intent"),
        style: role_text!("researcher", "style"),
        may_do: role_text!("researcher", "may_do"),
    },
    Role {
        key: "teacher",
        icon: "school",
        hue: 6,
        thread_start: "never",
        intent: role_text!("teacher", "intent"),
        style: role_text!("teacher", "style"),
        may_do: role_text!("teacher", "may_do"),
    },
    Role {
        key: "scoper",
        icon: "tree",
        hue: 0,
        thread_start: "propose",
        intent: role_text!("scoper", "intent"),
        style: "",
        may_do: role_text!("scoper", "may_do"),
    },
    Role {
        key: "reviewer",
        icon: "review",
        hue: 3,
        thread_start: "propose",
        intent: role_text!("reviewer", "intent"),
        style: role_text!("reviewer", "style"),
        may_do: role_text!("reviewer", "may_do"),
    },
    Role {
        key: BUILDER_ROLE,
        icon: "build",
        hue: 7,
        thread_start: "auto",
        intent: role_text!("builder", "intent"),
        style: role_text!("builder", "style"),
        may_do: role_text!("builder", "may_do"),
    },
];

/// Roles no longer offered that change files: a teammate made from one
/// keeps its role, and so keeps editing.
const EDITING_ROLES: [&str; 3] = ["pair", "triage", "writer"];

/// A prompt file as the generated library holds it: LF endings, and the one
/// newline an editor saves at the end dropped.
pub fn prompt_text(file: &str) -> String {
    let text = file.replace("\r\n", "\n");
    text.strip_suffix('\n').map(String::from).unwrap_or(text)
}

/// `teammateCanEdit`: a built-in role edits or reads by what it is; one
/// written from scratch edits when it has been told what it may do.
pub fn can_edit(role: Option<&str>, may_do: &str) -> bool {
    match role {
        Some(role) if EDITING_ROLES.contains(&role) => true,
        Some(role) if ROLES.iter().any(|r| r.key == role) => false,
        _ => !may_do.trim().is_empty(),
    }
}

/// The starting roles, for a client's "new teammate" to offer.
pub fn roles() -> Value {
    let roles: Vec<Value> = ROLES
        .iter()
        .map(|r| {
            json!({
                "key": r.key,
                "hue": r.hue,
                "threadStart": r.thread_start,
                "intent": prompt_text(r.intent),
                "style": prompt_text(r.style),
                "mayDo": prompt_text(r.may_do),
                "edits": EDITING_ROLES.contains(&r.key),
            })
        })
        .collect();
    json!({"type": "teamRoles", "roles": roles})
}

fn unreadable(why: String) -> WsError {
    (ERROR_TEAM_UNREADABLE, why)
}

fn refuse(why: &str) -> WsError {
    (ERROR_TEAM_UNREADABLE, why.to_string())
}

/// Every record of `team.json` as it is on disk. A missing file is an empty
/// team; a damaged one is an error, so a write never replaces the team with
/// one teammate.
pub fn records(workspace_dir: &Path) -> Result<Vec<Value>, WsError> {
    let file = team_file(workspace_dir);
    if !file.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&file).map_err(|e| unreadable(format!("team.json: {e}")))?;
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Array(list)) => Ok(list),
        Ok(Value::Object(mut map)) => match map.remove("teammates") {
            Some(Value::Array(list)) => Ok(list),
            _ => Err(refuse("team.json has no teammates")),
        },
        Ok(_) => Err(refuse("team.json is not a team")),
        Err(e) => Err(unreadable(format!("team.json: {e}"))),
    }
}

fn save(workspace_dir: &Path, records: Vec<Value>) -> Result<(), WsError> {
    let text = dart_json_indented(&json!({"version": 1, "teammates": records}));
    write_file(&team_file(workspace_dir), &text)
}

fn id_of(record: &Value) -> Option<&str> {
    record.get("id").and_then(Value::as_str)
}

/// `mate-<ms since the epoch, base 36>`, stepped
/// past any id in use.
fn fresh_id(records: &[Value]) -> String {
    let mut n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or_default();
    loop {
        let id = format!("mate-{}", radix36(n));
        if !records.iter().any(|r| id_of(r) == Some(&id)) {
            return id;
        }
        n += 1;
    }
}

fn radix36(mut n: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// A face normalised: a known body, tone and eyes, and
/// each dial a double from 0 to 1, a whole number written with `.0`.
fn face(raw: Option<&Value>) -> Value {
    let get = |key: &str| raw.and_then(|r| r.get(key));
    let one_of = |key: &str, known: &[&str]| {
        let value = get(key).and_then(Value::as_str).unwrap_or_default();
        known.iter().find(|k| **k == value).copied().unwrap_or(known[0]).to_string()
    };
    let unit = |key: &str| get(key).and_then(Value::as_f64).filter(|v| v.is_finite()).map_or(0.5, |v| v.clamp(0.0, 1.0));
    let body = one_of(
        "body",
        &[
            "squircle",
            "circle",
            "sphere",
            "roundedSquare",
            "blob",
            "egg",
            "pebble",
            "capsule",
            "drop",
            "triangle",
            "diamond",
            "gem",
            "octagon",
            "star",
            "heart",
            "ghost",
            "cloud",
            "custom",
        ],
    );
    let path = get("path").and_then(Value::as_str).filter(|p| !p.is_empty());
    let mut out = Map::new();
    out.insert("body".into(), json!(body));
    if let (true, Some(path)) = (body == "custom", path) {
        out.insert("path".into(), json!(path));
    }
    out.insert("tone".into(), json!(one_of("tone", &["dark", "light", "vivid", "chrome"])));
    out.insert("eyes".into(), json!(one_of("eyes", &["dot", "oval", "tallOval", "arc", "square", "visor", "cyclops"])));
    out.insert("top".into(), json!(one_of("top", &["none", "antenna", "sprout", "ears", "horns", "halo"])));
    out.insert("cheeks".into(), json!(one_of("cheeks", &["none", "blush", "freckles"])));
    out.insert("prop".into(), json!(one_of("prop", &["none", "magnifier", "book", "wrench", "telescope", "pencil", "mug"])));
    for dial in ["eyeSize", "eyeSpacing", "eyeHeight", "blinkRate", "fidget", "reaction"] {
        out.insert(dial.into(), json!(unit(dial)));
    }
    Value::Object(out)
}

/// A new teammate's record before the operator's values go on it, as the
/// `Teammate` constructor defaults it.
fn blank(id: &str) -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("name".into(), json!(""));
    m.insert("intent".into(), json!(""));
    m.insert("folders".into(), json!([]));
    m.insert("providerId".into(), json!("claude"));
    m.insert("icon".into(), json!("person"));
    m.insert("hue".into(), json!(0));
    m.insert("face".into(), face(None));
    m.insert("threadStart".into(), json!("propose"));
    m.insert("handOff".into(), json!("issues"));
    m.insert("host".into(), json!("local"));
    m.insert("createdAt".into(), json!(threads::dart_utc_now()));
    m.insert("threads".into(), json!([]));
    m
}

/// Puts the operator's [values] on [record], each checked first. Text that
/// `toJson` leaves out when empty (`style`, `mayDo`) or null (`model`,
/// `effort`, `role`) is taken off the record instead.
fn apply(record: &mut Map<String, Value>, values: &Map<String, Value>) -> Result<(), WsError> {
    for (key, value) in values {
        let key = key.as_str();
        let text = || value.as_str().map(str::trim);
        match key {
            "name" => match text() {
                Some(name) if !name.is_empty() => record.insert(key.into(), json!(name)),
                _ => return Err(refuse("a teammate needs a name")),
            },
            "intent" => match value.as_str() {
                Some(intent) => record.insert(key.into(), json!(intent.trim())),
                None => return Err(refuse("intent is not text")),
            },
            "style" | "mayDo" | "model" | "effort" | "role" => match (text(), value.is_null()) {
                (Some(""), _) | (None, true) => record.remove(key),
                (Some(words), _) => record.insert(key.into(), json!(words)),
                _ => return Err(refuse(&format!("{key} is not text"))),
            },
            "providerId" => match text() {
                Some(provider) if CHAT_PROVIDERS.contains(&provider) => record.insert(key.into(), json!(provider)),
                _ => return Err(refuse("no such provider")),
            },
            "hue" => match value.as_i64() {
                Some(hue) if (0..HUES).contains(&hue) => record.insert(key.into(), json!(hue)),
                _ => return Err(refuse("no such colour")),
            },
            "face" => record.insert(key.into(), face(Some(value))),
            "automations" => match crate::team_automations::check_all(value) {
                Ok(list) if list.as_array().is_some_and(Vec::is_empty) => record.remove(key),
                Ok(list) => record.insert(key.into(), list),
                Err(why) => return Err(refuse(&why)),
            },
            "triggerSources" => match crate::team_automations::check_sources(value) {
                Ok(list) if list.is_empty() => record.remove(key),
                Ok(list) => record.insert(key.into(), json!(list)),
                Err(why) => return Err(refuse(&why)),
            },
            "folders" => match value.as_array() {
                Some(list) if list.iter().all(|f| f.as_str().is_some_and(|f| !f.is_empty())) => record.insert(key.into(), value.clone()),
                _ => return Err(refuse("folders is not a list of paths")),
            },
            "threadStart" => match text() {
                Some(start) if ["never", "propose", "auto"].contains(&start) => record.insert(key.into(), json!(start)),
                _ => return Err(refuse("no such thread start")),
            },
            // Asking is the default, so it is not written.
            "access" => match text() {
                Some("ask") => record.remove(key),
                Some("full") => record.insert(key.into(), json!("full")),
                _ => return Err(refuse("no such access")),
            },
            _ => return Err(refuse(&format!("{key} is not a teammate setting"))),
        };
    }
    // A role's glyph goes with it, for the older builds that draw one.
    if let Some(role) = values.get("role").and_then(Value::as_str) {
        if let Some(known) = ROLES.iter().find(|r| r.key == role) {
            record.insert("icon".into(), json!(known.icon));
        }
    }
    if record.get("name").and_then(Value::as_str).unwrap_or_default().is_empty() {
        return Err(refuse("a teammate needs a name"));
    }
    Ok(())
}

/// [record] in `toJson`'s key order, then whatever else it carried.
fn ordered(mut record: Map<String, Value>) -> Value {
    let mut out = Map::new();
    for key in KEY_ORDER {
        if let Some(value) = record.shift_remove(key) {
            out.insert(key.into(), value);
        }
    }
    // `shared` is toJson's last key; anything a newer app added follows it.
    if let Some(shared) = record.shift_remove("shared") {
        out.insert("shared".into(), shared);
    }
    out.extend(record);
    Value::Object(out)
}

/// What a client edits of one record.
fn editable(record: &Value) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), record.get("id").cloned().unwrap_or(Value::Null));
    for key in EDITABLE.iter().chain(&["threadStart"]) {
        if let Some(value) = record.get(*key) {
            out.insert((*key).into(), value.clone());
        }
    }
    let role = record.get("role").and_then(Value::as_str);
    let may_do = record.get("mayDo").and_then(Value::as_str).unwrap_or_default();
    out.insert("edits".into(), json!(can_edit(role, may_do)));
    json!({"type": "teammateRecord", "teammate": out})
}

/// One teammate's record as `team.json` has it, for whatever launches it.
pub fn record(workspace_dir: &Path, teammate_id: &str) -> Result<Map<String, Value>, WsError> {
    records(workspace_dir)?
        .iter()
        .find(|r| id_of(r) == Some(teammate_id))
        .and_then(Value::as_object)
        .cloned()
        .ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {teammate_id}")))
}

/// The record chat [chat_id] runs on: its teammate's, under the chat's id,
/// so an outside agent's chat keeps its own folder and relay name.
pub fn chat_record(workspace_dir: &Path, chat_id: &str) -> Result<Map<String, Value>, WsError> {
    let mut found = record(workspace_dir, crate::team::scope_of(chat_id).0)?;
    found.insert("id".into(), json!(chat_id));
    Ok(found)
}

/// One teammate's settings, for the form that edits them.
pub fn read(workspace_dir: &Path, teammate_id: &str) -> Result<Value, WsError> {
    records(workspace_dir)?
        .iter()
        .find(|r| id_of(r) == Some(teammate_id))
        .map(editable)
        .ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {teammate_id}")))
}

/// Adds a teammate, or with [teammate_id] changes the one it names.
/// Nothing is written when a value is refused.
pub fn upsert(workspace_dir: &Path, teammate_id: Option<&str>, values: &Map<String, Value>) -> Result<Value, WsError> {
    let mut all = records(workspace_dir)?;
    let saved = match teammate_id {
        Some(id) => {
            let slot = all.iter_mut().find(|r| id_of(r) == Some(id)).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id}")))?;
            let mut record = slot.as_object().cloned().unwrap_or_default();
            apply(&mut record, values)?;
            *slot = ordered(record);
            slot.clone()
        }
        None => {
            let mut record = blank(&fresh_id(&all));
            apply(&mut record, values)?;
            let record = ordered(record);
            all.push(record.clone());
            record
        }
    };
    save(workspace_dir, all)?;
    Ok(editable(&saved))
}

/// The role a workspace's first teammate is made from, and its name.
const DEFAULT_ROLE: &str = "scoper";
const DEFAULT_NAME: &str = "Scoper";

/// A workspace that has never had a team gets its first teammate, made from
/// the scoper role as the form would make it. It names no agent: the Team's
/// read settles that on the one CLI installed, else the operator picks.
/// A `team.json` on disk, even an empty one, is a team the operator has
/// had, and is left alone. Returns whether one was made.
pub fn seed_default(workspace_dir: &Path) -> Result<bool, WsError> {
    if team_file(workspace_dir).exists() {
        return Ok(false);
    }
    let Some(role) = ROLES.iter().find(|r| r.key == DEFAULT_ROLE) else {
        return Ok(false);
    };
    let mut record = blank(&fresh_id(&[]));
    record.remove("providerId");
    let values = json!({
        "name": DEFAULT_NAME,
        "role": role.key,
        "intent": prompt_text(role.intent),
        "style": prompt_text(role.style),
        "mayDo": prompt_text(role.may_do),
        "hue": role.hue,
        "threadStart": role.thread_start,
    });
    apply(&mut record, values.as_object().unwrap_or(&Map::new()))?;
    save(workspace_dir, vec![ordered(record)])?;
    Ok(true)
}

/// Job texts a starting role once gave, word for word, with the role whose
/// text replaced them. A record still holding one was never edited.
const RETIRED_INTENTS: [(&str, &str); 2] = [(
    BUILDER_ROLE,
    "Build what I ask for, through threads rather than by hand. Read the code the work touches and ask me about anything that is unclear, then start it as one thread: a coordinator that splits the work into sub-threads running side by side, merges their branches into its own, and opens the pull request when the group is clean. Write the brief for the coordinator: the goal, what we agreed, the files that matter, how to build and test, and what done means, with how you would split it if you can see the pieces. One idea is one thread, however large; if I bring two unrelated ideas, start the first and tell me the second is next. Stay with your threads once they start: watch_threads shows each coordinator with its sub-threads, their reports and what is merged, and message_thread tells a coordinator what you or I want changed, and the coordinator passes anything for its sub-threads on to them. Each message I send begins with your threads' latest status, so tell me when one is blocked, failed or has its pull request waiting for my yes, and pass on to the coordinator what I say about its work.",
), (
    BUILDER_ROLE,
    "Build what I ask for, through threads rather than by hand. Read the code the work touches and ask me about anything that is unclear, then start it as one plain thread with a full brief: the goal, what we agreed, the files that matter, how to build and test, what done means, and that it reports back when done (set_thread_state finished, with a one-line report) and leaves the pull request to you. Start a coordinator instead, one that splits the work into sub-threads running side by side and opens its own pull request, only when I ask for one or the work is clearly too large for one agent; then say in its brief how you would split it. One idea is one thread, however large; if I bring two unrelated ideas, start the first and tell me the second is next. Stay with your threads once they start: watch_threads shows each one's state and last report (a coordinator with its sub-threads and what is merged), and message_thread tells a thread what you or I want changed (a coordinator passes anything for its sub-threads on to them). Each message I send begins with your threads' latest status, so tell me when one is blocked, failed or has its pull request waiting for my yes, and pass on to the thread what I say about its work. When a plain thread reports done and its report is clean, open its pull request with open_pull_request.",
)];

/// Each record whose job text is a retired one (trimmed) takes its role's
/// text now; one the operator changed is left alone. Nothing is written
/// when none is stock. Returns whether one was changed.
pub fn upgrade_stock_intents(workspace_dir: &Path) -> Result<bool, WsError> {
    if !team_file(workspace_dir).exists() {
        return Ok(false);
    }
    let mut all = records(workspace_dir)?;
    let mut changed = false;
    for slot in &mut all {
        let Some(intent) = slot.get("intent").and_then(Value::as_str).map(str::trim) else { continue };
        let Some((role, _)) = RETIRED_INTENTS.iter().find(|(_, old)| old.trim() == intent) else { continue };
        let Some(now) = ROLES.iter().find(|r| r.key == *role) else { continue };
        slot["intent"] = json!(prompt_text(now.intent).trim());
        changed = true;
    }
    if changed {
        save(workspace_dir, all)?;
    }
    Ok(changed)
}

/// The most threads a record keeps.
const HISTORY_LIMIT: usize = 50;

/// A teammate thread's brief limit, in characters.
const THREAD_BRIEF_LIMIT: usize = 6000;

/// [entry] at the head of [teammate_id]'s `key` history, any older entry
/// with the same `same` value dropped, the list capped.
fn push_history(workspace_dir: &Path, teammate_id: &str, key: &str, same: &str, entry: Value) -> Result<(), WsError> {
    let mut all = records(workspace_dir)?;
    let slot =
        all.iter_mut().find(|r| id_of(r) == Some(teammate_id)).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {teammate_id}")))?;
    let mut record = slot.as_object().cloned().unwrap_or_default();
    let mut list = vec![entry.clone()];
    if let Some(Value::Array(old)) = record.get(key) {
        list.extend(old.iter().filter(|e| e.get(same) != entry.get(same)).cloned());
    }
    list.truncate(HISTORY_LIMIT);
    record.insert(key.into(), Value::Array(list));
    *slot = ordered(record);
    save(workspace_dir, all)
}

/// Whose a thread is: the `fromTeammate` stamp a thread a teammate started
/// carries, which the app's sidebar nests under that teammate's row.
pub fn from_teammate(id: &str, name: &str) -> Value {
    json!({"id": id, "name": name})
}

/// The stamp of a thread started as teammate [teammate_id]'s own
/// (createThread's `teammateId`), the same as its own `start_thread` writes:
/// `startedBy` its name and `fromTeammate`. Two callers may ask:
/// - the developer starting the teammate's thread proposal from its card,
///   naming the [proposal] the app claimed (`teammateProposal` claim): any
///   teammate of this workspace, since the developer said yes;
/// - anyone else, a plugin's `cs.threads.start` among them, naming none:
///   only a teammate whose threads start straight away (`auto`), since the
///   others' threads wait for the developer.
///
/// A [proposal] that is not claimed for this teammate is refused.
pub fn owned_thread_stamp(workspace_dir: &Path, teammate_id: &str, proposal: Option<&str>) -> Result<Map<String, Value>, WsError> {
    let roster = crate::team::read_team(workspace_dir).map_err(unreadable)?;
    let Some(t) = roster.iter().find(|t| t.id == teammate_id) else {
        return Err((ERROR_UNKNOWN_TEAMMATE, format!("no teammate {teammate_id}")));
    };
    if let Some(p) = proposal {
        if !crate::teammate_proposals::claimed(workspace_dir, &t.id, p) {
            return Err((crate::wire::ERROR_BAD_REQUEST, format!("{}'s proposal {p} is not being started", t.name)));
        }
    } else if t.thread_start != "auto" {
        return Err((crate::wire::ERROR_BAD_REQUEST, format!("{} does not start threads itself, so a thread cannot be started as its own", t.name)));
    }
    let mut stamp = Map::new();
    stamp.insert("startedBy".into(), json!(t.name));
    stamp.insert("fromTeammate".into(), from_teammate(&t.id, &t.name));
    Ok(stamp)
}

/// `Teammate.withThread`: a thread it started, newest first, so it watches it.
pub fn record_thread(workspace_dir: &Path, teammate_id: &str, thread_id: &str, title: &str, brief: &str) -> Result<(), WsError> {
    let mut thread = json!({
        "threadId": thread_id,
        "title": title,
        "startedAt": crate::teammate_proposals::now_iso(),
    });
    if !brief.is_empty() {
        thread["brief"] = json!(brief.chars().take(THREAD_BRIEF_LIMIT).collect::<String>());
    }
    push_history(workspace_dir, teammate_id, "threads", "threadId", thread)
}

/// The record goes. Its folders are `team_leftovers`' to delete, once the
/// teammate's chats have ended.
pub fn remove(workspace_dir: &Path, teammate_id: &str) -> Result<(), WsError> {
    let all = records(workspace_dir)?;
    let kept: Vec<Value> = all.iter().filter(|r| id_of(r) != Some(teammate_id)).cloned().collect();
    if kept.len() == all.len() {
        return Err((ERROR_UNKNOWN_TEAMMATE, format!("no teammate {teammate_id}")));
    }
    save(workspace_dir, kept)
}

/// Puts the team in [ids]' order. An id on no record is passed over, and a
/// record [ids] leaves out keeps its place after the named ones.
pub fn order(workspace_dir: &Path, ids: &[String]) -> Result<(), WsError> {
    let mut rest = records(workspace_dir)?;
    let mut sorted = Vec::with_capacity(rest.len());
    for id in ids {
        if let Some(at) = rest.iter().position(|r| id_of(r) == Some(id.as_str())) {
            sorted.push(rest.remove(at));
        }
    }
    sorted.append(&mut rest);
    save(workspace_dir, sorted)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(std::path::PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-team-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn values(raw: Value) -> Map<String, Value> {
        raw.as_object().cloned().unwrap()
    }

    #[test]
    fn a_thread_started_as_a_builders_own_is_stamped_and_kept_as_its_start_thread_keeps_one() {
        let dir = Scratch::new("owned");
        let team = json!({"version": 1, "teammates": [
            {"id": "mate-b", "name": "Bo", "intent": "Build.", "role": "builder", "threadStart": "auto"},
            {"id": "mate-s", "name": "Sy", "intent": "Scope.", "role": "scoper", "threadStart": "propose"},
        ]});
        std::fs::write(team_file(&dir.0), team.to_string()).unwrap();

        // What createThread does with a teammateId (server.rs write_thread).
        let stamp = owned_thread_stamp(&dir.0, "mate-b", None).unwrap();
        let record = threads::create_thread(&dir.0, "Ship the export", None, &[], true, true, false, &stamp).unwrap();
        let id = record["id"].as_str().unwrap();
        record_thread(&dir.0, "mate-b", id, "Ship the export", "").unwrap();

        // The stamp the builder's own start_thread writes (cli_threads.rs thread_start).
        let kept = threads::read_threads(&dir.0).unwrap().into_iter().find(|r| r["id"] == id).unwrap();
        assert_eq!(kept["startedBy"], "Bo");
        assert_eq!(kept["fromTeammate"], json!({"id": "mate-b", "name": "Bo"}));
        assert_eq!(kept[threads::COORDINATOR], true);
        // On the teammate's record, so watch_threads follows it and message_thread reaches it.
        let mate = crate::team::read_team(&dir.0).unwrap().into_iter().find(|t| t.id == "mate-b").unwrap();
        assert_eq!(mate.threads[0]["threadId"], id);
        assert_eq!(mate.threads[0]["title"], "Ship the export");

        // Only a teammate on the team whose threads start straight away owns one so.
        let refused = owned_thread_stamp(&dir.0, "mate-s", None).unwrap_err();
        assert_eq!(refused.0, crate::wire::ERROR_BAD_REQUEST);
        assert_eq!(owned_thread_stamp(&dir.0, "mate-x", None).unwrap_err().0, ERROR_UNKNOWN_TEAMMATE);
    }

    #[test]
    fn a_proposal_the_developer_starts_is_its_teammates_own_whatever_its_threads_do() {
        let dir = Scratch::new("owned-proposal");
        let team = json!({"version": 1, "teammates": [
            {"id": "mate-s", "name": "Sy", "intent": "Scope.", "role": "scoper", "threadStart": "propose"},
        ]});
        std::fs::write(team_file(&dir.0), team.to_string()).unwrap();
        // Not claimed (the card's claim comes first), so nobody else can borrow the way in.
        assert_eq!(owned_thread_stamp(&dir.0, "mate-s", Some("p-1")).unwrap_err().0, crate::wire::ERROR_BAD_REQUEST);

        assert!(crate::teammate_proposals::claim(&dir.0, "mate-s", "p-1"));
        let stamp = owned_thread_stamp(&dir.0, "mate-s", Some("p-1")).unwrap();
        let record = threads::create_thread(&dir.0, "Scope the export", None, &[], false, false, false, &stamp).unwrap();
        let id = record["id"].as_str().unwrap();
        record_thread(&dir.0, "mate-s", id, "Scope the export", "").unwrap();
        // The card's `started` then records it with its brief: still one entry.
        record_thread(&dir.0, "mate-s", id, "Scope the export", "Write the export.").unwrap();
        crate::teammate_proposals::release(&dir.0, "mate-s", "p-1");

        let kept = threads::read_threads(&dir.0).unwrap().into_iter().find(|r| r["id"] == id).unwrap();
        assert_eq!(kept["startedBy"], "Sy");
        assert_eq!(kept["fromTeammate"], json!({"id": "mate-s", "name": "Sy"}));
        let mate = crate::team::read_team(&dir.0).unwrap().into_iter().next().unwrap();
        assert_eq!(mate.threads.len(), 1);
        assert_eq!(mate.threads[0]["brief"], "Write the export.");
        // Released, the proposal no longer lets anything in.
        assert!(owned_thread_stamp(&dir.0, "mate-s", Some("p-1")).is_err());
    }

    #[test]
    fn a_teammate_is_added_changed_and_removed_beside_the_others() {
        let dir = Scratch::new("upsert");
        let other = r#"{"version":1,"teammates":[{"id":"mate-1","name":"Judge","intent":"review","future":{"kept":true},"threads":[{"threadId":"t-1","title":"x","startedAt":"2026-01-01T00:00:00.000Z"}]}]}"#;
        std::fs::write(team_file(&dir.0), other).unwrap();

        let added = upsert(
            &dir.0,
            None,
            &values(json!({"name": " Scoper ", "intent": "scope", "role": "scoper", "hue": 5, "style": "", "face": {"eyeSize": 1}})),
        )
        .unwrap();
        let id = added["teammate"]["id"].as_str().unwrap().to_string();
        assert!(id.starts_with("mate-"));

        let file: Value = serde_json::from_str(&std::fs::read_to_string(team_file(&dir.0)).unwrap()).unwrap();
        let team = file["teammates"].as_array().unwrap();
        assert_eq!(team[0]["future"]["kept"], true);
        assert_eq!(team[0]["threads"][0]["threadId"], "t-1");
        let keys: Vec<&str> = team[1].as_object().unwrap().keys().map(String::as_str).collect();
        assert_eq!(
            keys,
            [
                "id",
                "name",
                "intent",
                "folders",
                "providerId",
                "role",
                "icon",
                "hue",
                "face",
                "threadStart",
                "handOff",
                "host",
                "createdAt",
                "threads"
            ]
        );
        assert_eq!(team[1]["name"], "Scoper");
        assert_eq!(team[1]["icon"], "tree");
        // A whole dial is still a double on disk.
        assert!(std::fs::read_to_string(team_file(&dir.0)).unwrap().contains("\"eyeSize\": 1.0"));

        upsert(&dir.0, Some(&id), &values(json!({"mayDo": "edit docs", "model": "opus", "role": null}))).unwrap();
        let changed = read(&dir.0, &id).unwrap();
        assert_eq!(changed["teammate"]["model"], "opus");
        assert_eq!(changed["teammate"]["edits"], true);
        assert!(changed["teammate"].get("role").is_none());

        // Full access is written; asking, the default, is taken off.
        upsert(&dir.0, Some(&id), &values(json!({"access": "full"}))).unwrap();
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["access"], "full");
        assert!(crate::team::read_team(&dir.0).unwrap().iter().any(|t| t.id == id && t.full_access));
        upsert(&dir.0, Some(&id), &values(json!({"access": "ask"}))).unwrap();
        assert!(read(&dir.0, &id).unwrap()["teammate"].get("access").is_none());
        assert!(upsert(&dir.0, Some(&id), &values(json!({"access": "always"}))).is_err());

        assert!(upsert(&dir.0, Some(&id), &values(json!({"name": " "}))).is_err());
        assert!(upsert(&dir.0, Some(&id), &values(json!({"threads": []}))).is_err());
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["name"], "Scoper");

        let triage = json!({"id": "triage", "name": "Triage", "prompt": "Triage.", "when": {"every": "daily", "at": "09:00"}});
        upsert(&dir.0, Some(&id), &values(json!({"automations": [triage]}))).unwrap();
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["automations"][0]["paused"], false);
        assert!(
            upsert(&dir.0, Some(&id), &values(json!({"automations": [{"id": "x", "name": "X", "prompt": "p", "when": {"cron": "nope"}}]}))).is_err()
        );
        crate::team_automations::set_paused(&dir.0, &id, "triage", true).unwrap();
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["automations"][0]["paused"], true);
        upsert(&dir.0, Some(&id), &values(json!({"automations": []}))).unwrap();
        assert!(read(&dir.0, &id).unwrap()["teammate"].get("automations").is_none());

        upsert(&dir.0, Some(&id), &values(json!({"triggerSources": ["issues", " issues ", "linear"]}))).unwrap();
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["triggerSources"], json!(["issues", "linear"]));
        assert!(upsert(&dir.0, Some(&id), &values(json!({"triggerSources": ["../x"]}))).is_err());
        upsert(&dir.0, Some(&id), &values(json!({"triggerSources": []}))).unwrap();
        assert!(read(&dir.0, &id).unwrap()["teammate"].get("triggerSources").is_none());

        remove(&dir.0, &id).unwrap();
        assert!(read(&dir.0, &id).is_err());
        assert!(read(&dir.0, "mate-1").is_ok());
    }

    #[test]
    fn a_workspace_with_no_team_starts_with_a_scoper_that_names_no_agent() {
        let dir = Scratch::new("seed");
        assert!(seed_default(&dir.0).unwrap());
        let file: Value = serde_json::from_str(&std::fs::read_to_string(team_file(&dir.0)).unwrap()).unwrap();
        let team = file["teammates"].as_array().unwrap();
        assert_eq!(team.len(), 1);
        assert_eq!(team[0]["name"], "Scoper");
        assert_eq!(team[0]["role"], "scoper");
        assert_eq!(team[0]["icon"], "tree");
        assert_eq!(team[0]["threadStart"], "propose");
        assert!(!team[0]["intent"].as_str().unwrap().is_empty());
        assert!(team[0].get("providerId").is_none());

        // The operator's pick is saved as any other.
        let id = team[0]["id"].as_str().unwrap().to_string();
        upsert(&dir.0, Some(&id), &values(json!({"providerId": "codex"}))).unwrap();
        assert_eq!(read(&dir.0, &id).unwrap()["teammate"]["providerId"], "codex");

        // A team the operator emptied stays empty.
        remove(&dir.0, &id).unwrap();
        assert!(!seed_default(&dir.0).unwrap());
        assert!(records(&dir.0).unwrap().is_empty());
    }

    #[test]
    fn a_builder_on_the_retired_job_text_takes_the_new_one_and_a_customised_one_is_left_alone() {
        let dir = Scratch::new("retired-intent");
        let old = RETIRED_INTENTS[0].1;
        let custom = format!("{old} Always use a coordinator.");
        let team = json!({"version": 1, "teammates": [
            {"id": "mate-b", "name": "Bob", "intent": format!("  {old}\n"), "role": "builder", "threadStart": "auto", "future": 1},
            {"id": "mate-c", "name": "Cy", "intent": custom, "role": "builder", "threadStart": "auto"},
        ]});
        std::fs::write(team_file(&dir.0), team.to_string()).unwrap();

        assert!(upgrade_stock_intents(&dir.0).unwrap());
        let now = records(&dir.0).unwrap();
        let builder = ROLES.iter().find(|r| r.key == BUILDER_ROLE).unwrap();
        assert_eq!(now[0]["intent"], prompt_text(builder.intent).trim());
        assert!(now[0]["intent"].as_str().unwrap().contains("one plain thread"));
        assert_eq!(now[0]["future"], 1, "the rest of the record is kept");
        assert_eq!(now[1]["intent"], custom);

        // Once upgraded there is nothing left to do, and nothing is written.
        let before = std::fs::read_to_string(team_file(&dir.0)).unwrap();
        assert!(!upgrade_stock_intents(&dir.0).unwrap());
        assert_eq!(std::fs::read_to_string(team_file(&dir.0)).unwrap(), before);

        // No team, nothing made.
        let empty = Scratch::new("retired-intent-none");
        assert!(!upgrade_stock_intents(&empty.0).unwrap());
        assert!(!team_file(&empty.0).exists());
    }

    #[test]
    fn the_builder_role_starts_one_plain_thread_unless_asked_for_a_coordinator() {
        let builder = ROLES.iter().find(|r| r.key == BUILDER_ROLE).unwrap();
        assert!(builder.intent.contains("one plain thread"));
        assert!(builder.intent.contains("only when I ask for one or the work is clearly too large for one agent"));
        assert_ne!(prompt_text(builder.intent).trim(), RETIRED_INTENTS[0].1.trim());
    }

    #[test]
    fn a_damaged_team_file_is_never_written_over() {
        let dir = Scratch::new("damaged");
        std::fs::write(team_file(&dir.0), "{not json").unwrap();
        assert!(upsert(&dir.0, None, &values(json!({"name": "A", "intent": "b"}))).is_err());
        assert!(!seed_default(&dir.0).unwrap());
        assert_eq!(std::fs::read_to_string(team_file(&dir.0)).unwrap(), "{not json");
    }

    #[test]
    fn the_team_is_put_in_the_order_given() {
        let dir = Scratch::new("order");
        let ids: Vec<String> = ["A", "B", "C"]
            .iter()
            .map(|n| upsert(&dir.0, None, &values(json!({"name": n, "intent": "x"}))).unwrap()["teammate"]["id"].as_str().unwrap().to_string())
            .collect();
        let names = || records(&dir.0).unwrap().iter().map(|r| r["name"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        order(&dir.0, &[ids[2].clone(), "gone".into(), ids[0].clone()]).unwrap();
        // B, left out, keeps its place after the named ones.
        assert_eq!(names(), ["C", "A", "B"]);
        assert!(records(&dir.0).unwrap().iter().all(|r| r["intent"] == "x"), "each record is kept whole");
    }

    #[test]
    fn a_built_in_role_edits_or_reads_by_what_it_is() {
        assert!(can_edit(Some("pair"), ""));
        assert!(!can_edit(Some("scoper"), "anything"));
        // A builder builds through threads, never in the repos itself.
        assert!(!can_edit(Some(BUILDER_ROLE), "edit everything"));
        assert!(can_edit(None, "edit docs"));
        assert!(!can_edit(None, " "));
        assert_eq!(roles()["roles"].as_array().unwrap().len(), 5);
    }
}
