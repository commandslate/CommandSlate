//! The app's `settings.json`, for a client's Settings (set1). A client sees
//! and changes only the keys listed here: the file also holds what is not a
//! client's to read, MCP servers among it. A write lays
//! its keys over the file as it is then, so
//! the app's own keys are kept.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::sync::Locked;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE};
use crate::workspaces::{write_file, WsError};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Text,
    Bool,
    Number,
    /// A list of strings.
    Names,
    /// A JSON object whose shape is the app's own (key bindings, notices,
    /// dictation).
    Object,
}

/// Each key a client may read and write, by its stored name, and what its
/// value is. Keys the app does not offer stay listed so a settings.json
/// that holds them still loads and saves; each one nothing reads is marked
/// Unread.
const KEYS: [(&str, Kind); 62] = [
    // How large the app's windows draw, 1 being their own size.
    ("interfaceScale", Kind::Number),
    ("themeMode", Kind::Text),
    ("themeId", Kind::Text),
    ("colorVision", Kind::Text),
    ("iconPack", Kind::Text),
    ("menuStyle", Kind::Text),
    ("language", Kind::Text),
    ("sidebarRows", Kind::Names),
    // Installed plugins' pages kept out of the thread list, as "<plugin>/<page>".
    ("hiddenPluginPages", Kind::Names),
    // How a thread row is laid out: its lines, each side's parts, and its density (the client's rowLayout.ts).
    ("threadRows", Kind::Object),
    // How a sub-thread row is laid out, under a coordinator or a bot (the client's rowLayout.ts).
    ("subThreadRows", Kind::Object),
    // What a thread row stands on: none, soft, card or tone (the client's rowFill.ts).
    ("threadRowFill", Kind::Text),
    // Unread: faces follow the system's reduce motion alone.
    ("teammateFaceMotion", Kind::Bool),
    // Unread: a preview has no cap while in use.
    ("previewFrameRate", Kind::Number),
    ("backdropClarity", Kind::Number),
    ("backdropTint", Kind::Number),
    ("chatToolSteps", Kind::Text),
    ("chatFullWidth", Kind::Bool),
    // How a chat draws an edit's diff: numbers, marks, colours, wrapping, headers, density and height (the client's diffLook.ts).
    ("chatDiffs", Kind::Object),
    // How the card a turn leaves is laid out: its lines, each side's parts, and its density (the client's turnCard.ts).
    ("turnCard", Kind::Object),
    // What a message sent mid-reply does: "queue" or "steer".
    ("sendDuringReply", Kind::Text),
    ("terminalFontFamily", Kind::Text),
    ("terminalFontSize", Kind::Number),
    ("terminalLigatures", Kind::Bool),
    ("terminalCursorStyle", Kind::Text),
    ("terminalCursorBlink", Kind::Bool),
    ("closeAgentRunsOnExit", Kind::Bool),
    // Minutes an agent's run may sit idle before it is stopped; 0 is never (runlife1).
    ("agentRunIdleMinutes", Kind::Number),
    ("editorFontSize", Kind::Number),
    ("keyBindings", Kind::Object),
    ("notifications", Kind::Object),
    // Read-aloud: "kokoro" or "piper", and each engine's own voice pick.
    ("voiceEngine", Kind::Text),
    ("voiceId", Kind::Text),
    ("piperVoiceId", Kind::Text),
    ("voiceRate", Kind::Number),
    ("dictation", Kind::Object),
    ("worktreesRoot", Kind::Text),
    // How the Worktrees dialog lists them: "comfortable", "inline", "table", "dots" or "tiles".
    ("worktreesLayout", Kind::Text),
    // How many worktree installs and setup commands run at once (setup_queue); 0 is automatic.
    // Settings does not offer it: only a hand-edited file sets it.
    ("setupConcurrency", Kind::Number),
    ("workspacesRoot", Kind::Text),
    ("hideClaudeAttribution", Kind::Bool),
    // Unread: Claude always compacts at the default window.
    ("claudeAutoCompactWindow", Kind::Number),
    // Unread: idle conversations are always compacted.
    ("compactIdleConversations", Kind::Bool),
    ("loadClaudeAiConnectors", Kind::Bool),
    // Claude chats, threads' and teammates', start through `slate-agent`: Claude Code with a smaller prompt.
    ("slateAgent", Kind::Bool),
    ("sessionDaemon", Kind::Bool),
    // Unread: the daemon's agents always run at background priority on macOS.
    ("agentsBackgroundPriority", Kind::Bool),
    // Unread: the engine's children are always disclaimed on macOS.
    ("countChildEnergyAsApp", Kind::Bool),
    ("autoSuspend", Kind::Bool),
    ("autoSuspendGraceMinutes", Kind::Number),
    // Unread: git reads always run in-process.
    ("nativeGitProbes", Kind::Bool),
    ("autoSyncRemotes", Kind::Bool),
    // Settings > Git's "Fetch in the background": the engine's own fetch of every linked repo (background_fetch).
    (BACKGROUND_FETCH, Kind::Bool),
    // Who writes pull request text: {provider, model, effort?}; absent is automatic.
    (PULL_REQUEST_MODEL, Kind::Object),
    ("agentCliAutoUpdate", Kind::Bool),
    // Unread: account names replaced it; the client clears it once it has named the accounts it hid.
    ("contentCreatorMode", Kind::Bool),
    ("eventLogEnabled", Kind::Bool),
    ("autoUpdateOnStart", Kind::Bool),
    ("earlyBuilds", Kind::Bool),
    // Threads tidied out of the list (thread_shelf): once their requests merge (on unless switched off),
    // and after this many days quiet (0 is never).
    (TIDY_MERGED, Kind::Bool),
    (TIDY_QUIET_DAYS, Kind::Number),
    // The GitHub star prompt's counters and outcome (renderer/starPrompt.ts).
    ("starPrompt", Kind::Object),
];

/// Held across each read-modify-write, so two clients' changes never race.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn file(data_root: &Path) -> PathBuf {
    data_root.join("settings.json")
}

/// The whole stored object. A missing file is no settings; a damaged one is
/// an error, so a write never replaces every setting with one key.
fn stored(data_root: &Path) -> Result<Map<String, Value>, WsError> {
    let file = file(data_root);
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

fn fits(kind: Kind, value: &Value) -> bool {
    match kind {
        Kind::Text => value.is_string(),
        Kind::Bool => value.is_boolean(),
        Kind::Number => value.as_f64().is_some_and(f64::is_finite),
        Kind::Names => value.as_array().is_some_and(|all| all.iter().all(Value::is_string)),
        Kind::Object => value.is_object(),
    }
}

fn reply(all: &Map<String, Value>) -> Value {
    let mut values: Map<String, Value> = KEYS
        .iter()
        .filter_map(|(key, kind)| {
            let value = all.get(*key).filter(|v| fits(*kind, v))?;
            Some((key.to_string(), value.clone()))
        })
        .collect();
    // The event log's old key still turns it on.
    if event_log_on(all) {
        values.insert(EVENT_LOG.into(), json!(true));
    }
    json!({"type": "settings", "values": values})
}

const EVENT_LOG: &str = "eventLogEnabled";
/// The key the event log was stored under before.
const EVENT_LOG_LEGACY: &str = "telemetryEnabled";

fn event_log_on(all: &Map<String, Value>) -> bool {
    all.get(EVENT_LOG) == Some(&Value::Bool(true)) || all.get(EVENT_LOG_LEGACY) == Some(&Value::Bool(true))
}

/// Whether the event log is on: off unless switched on.
pub fn event_log_enabled(data_root: &Path) -> bool {
    stored(data_root).is_ok_and(|all| event_log_on(&all))
}

/// The listed keys that are set. A damaged file reads as nothing set.
pub fn read(data_root: &Path) -> Value {
    reply(&stored(data_root).unwrap_or_default())
}

const AUTO_COMPACT_DEFAULT: u64 = 300_000;

/// The operator's settings a Claude Code launch takes.
pub struct ClaudePrefs {
    /// `hideClaudeAttribution`, on unless switched off: an agent's commits and
    /// pull requests leave Claude's co-author line out.
    pub hide_attribution: bool,
    /// The compact window in tokens; 0 leaves Claude on its own default.
    pub auto_compact_window: u64,
    /// `loadClaudeAiConnectors`, off unless switched on.
    pub load_connectors: bool,
    /// `slateAgent`, off unless switched on: the chat starts through `slate-agent`.
    pub slate_agent: bool,
}

impl Default for ClaudePrefs {
    fn default() -> Self {
        Self { hide_attribution: true, auto_compact_window: AUTO_COMPACT_DEFAULT, load_connectors: false, slate_agent: false }
    }
}

impl ClaudePrefs {
    /// What the launch adds to its environment.
    pub fn env(&self) -> Vec<(String, String)> {
        let mut env = Vec::new();
        if self.auto_compact_window > 0 {
            env.push(("CLAUDE_CODE_AUTO_COMPACT_WINDOW".to_string(), self.auto_compact_window.to_string()));
        }
        if !self.load_connectors {
            env.push(("ENABLE_CLAUDEAI_MCP_SERVERS".to_string(), "false".to_string()));
        }
        env
    }
}

/// How long an agent's run may sit idle before it is stopped (runlife1):
/// `agentRunIdleMinutes`, twenty unless set; None for 0 (never).
pub fn agent_run_idle(data_root: &Path) -> Option<std::time::Duration> {
    let all = stored(data_root).unwrap_or_default();
    idle_limit(all.get(AGENT_RUN_IDLE))
}

/// `closeAgentRunsOnExit`, on unless switched off.
pub fn closes_agent_runs_on_exit(data_root: &Path) -> bool {
    stored(data_root).ok().and_then(|all| all.get("closeAgentRunsOnExit")?.as_bool()).unwrap_or(true)
}

pub const TIDY_MERGED: &str = "tidyMergedThreads";
pub const TIDY_QUIET_DAYS: &str = "tidyQuietDays";
pub const TIDY_QUIET_DAYS_DEFAULT: i64 = 30;

/// When a thread is tidied out of the list (shelf1). A settings file that
/// cannot be read tidies nothing.
pub fn tidy_rules(data_root: &Path) -> crate::thread_shelf::Rules {
    let Ok(all) = stored(data_root) else {
        return crate::thread_shelf::Rules { merged: false, quiet_days: None };
    };
    let days = match all.get(TIDY_QUIET_DAYS).and_then(Value::as_f64) {
        // Under a day is off, never sooner than asked.
        Some(days) => (days.is_finite() && days >= 1.0).then(|| (days as i64).min(3650)),
        None => Some(TIDY_QUIET_DAYS_DEFAULT),
    };
    crate::thread_shelf::Rules { merged: all.get(TIDY_MERGED).and_then(Value::as_bool).unwrap_or(true), quiet_days: days }
}

pub const AGENT_RUN_IDLE: &str = "agentRunIdleMinutes";
pub const AGENT_RUN_IDLE_DEFAULT_MINUTES: f64 = 20.0;

/// The longest idle limit taken: a year, so the minutes always fit a `Duration`
/// and an `Instant` plus it.
const AGENT_RUN_IDLE_MAX_MINUTES: f64 = 60.0 * 24.0 * 365.0;

/// [stored] minutes as a limit: a missing or unusable value is the default.
fn idle_limit(stored: Option<&Value>) -> Option<std::time::Duration> {
    let minutes = stored
        .and_then(Value::as_f64)
        .filter(|m| m.is_finite() && (0.0..=AGENT_RUN_IDLE_MAX_MINUTES).contains(m))
        .unwrap_or(AGENT_RUN_IDLE_DEFAULT_MINUTES);
    (minutes > 0.0).then(|| std::time::Duration::from_secs_f64(minutes * 60.0))
}

/// Git reads run in-process, whatever the `nativeGitProbes` key holds: the
/// app offers no switch, and a stored value is ignored.
pub fn native_git_probes(_data_root: &Path) -> bool {
    true
}

pub const PULL_REQUEST_MODEL: &str = "pullRequestModel";

/// A model the operator picked for a piece of writing: the harness, its model
/// and, when picked, the reasoning level.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WriterModel {
    pub provider: String,
    pub model: String,
    pub effort: Option<String>,
}

/// [key]'s pick (`pullRequestModel`), or None for
/// automatic. A pick without both a harness and a model is automatic too.
pub fn writer_model(data_root: &Path, key: &str) -> Option<WriterModel> {
    let all = stored(data_root).ok()?;
    writer_of(all.get(key)?)
}

fn writer_of(value: &Value) -> Option<WriterModel> {
    let text = |name: &str| value.get(name).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    Some(WriterModel { provider: text("provider")?, model: text("model")?, effort: text("effort") })
}

/// `agentCliAutoUpdate`, on unless switched off.
pub fn agent_cli_auto_update(data_root: &Path) -> bool {
    stored(data_root).ok().and_then(|all| all.get("agentCliAutoUpdate")?.as_bool()).unwrap_or(true)
}

pub const BACKGROUND_FETCH: &str = "backgroundFetch";

/// `backgroundFetch`, on unless switched off.
pub fn background_fetch(data_root: &Path) -> bool {
    stored(data_root).ok().and_then(|all| all.get(BACKGROUND_FETCH)?.as_bool()).unwrap_or(true)
}

/// `sessionDaemon` ("Agents keep working after you close the app"), on unless switched off.
pub fn keeps_agents_running(data_root: &Path) -> bool {
    stored(data_root).ok().and_then(|all| all.get("sessionDaemon")?.as_bool()).unwrap_or(true)
}

/// `autoSyncRemotes` ("Keep repos up to date"), on unless switched off: off,
/// a background fetch fetches and never moves a branch or a working tree.
pub fn auto_sync_remotes(data_root: &Path) -> bool {
    stored(data_root).ok().and_then(|all| all.get("autoSyncRemotes")?.as_bool()).unwrap_or(true)
}

/// Settings > Agents' "Suspend quiet threads" and its grace (wake1).
pub fn auto_suspend(data_root: &Path) -> (bool, std::time::Duration) {
    crate::wake::settings(&Value::Object(stored(data_root).unwrap_or_default()))
}

pub fn claude_prefs(data_root: &Path) -> ClaudePrefs {
    let all = stored(data_root).unwrap_or_default();
    let fallback = ClaudePrefs::default();
    ClaudePrefs {
        hide_attribution: all.get("hideClaudeAttribution").and_then(Value::as_bool).unwrap_or(fallback.hide_attribution),
        // A stored `claudeAutoCompactWindow` is ignored: the window is always the default.
        auto_compact_window: fallback.auto_compact_window,
        load_connectors: all.get("loadClaudeAiConnectors").and_then(Value::as_bool).unwrap_or(fallback.load_connectors),
        slate_agent: all.get("slateAgent").and_then(Value::as_bool).unwrap_or(fallback.slate_agent),
    }
}

/// The first-run Default space was made,
/// so it is never made again. Not a client's key: only `defaultSpace` sets it.
const DEFAULT_SPACE_CREATED: &str = "defaultSpaceCreated";

pub fn default_space_created(data_root: &Path) -> bool {
    stored(data_root).is_ok_and(|all| all.get(DEFAULT_SPACE_CREATED) == Some(&Value::Bool(true)))
}

/// Records that the default space was made, every other key kept as read.
pub fn set_default_space_created(data_root: &Path) -> Result<(), WsError> {
    let _held = WRITES.locked();
    let mut all = stored(data_root)?;
    all.insert(DEFAULT_SPACE_CREATED.into(), Value::Bool(true));
    let text = serde_json::to_string_pretty(&Value::Object(all)).map_err(|e| (ERROR_THREADS_UNREADABLE, format!("settings.json: {e}")))?;
    write_file(&file(data_root), &text)
}

/// Sets each of [changes]' keys, or clears one given as null. Every key is
/// checked before anything is written, so a refused change writes nothing.
pub fn write(data_root: &Path, changes: &Map<String, Value>) -> Result<Value, WsError> {
    for (key, value) in changes {
        let Some((_, kind)) = KEYS.iter().find(|(k, _)| k == key) else {
            return Err((ERROR_BAD_REQUEST, format!("{key} is not a setting a client changes")));
        };
        if !value.is_null() && !fits(*kind, value) {
            return Err((ERROR_BAD_REQUEST, format!("{key} has the wrong kind of value")));
        }
    }
    let _held = WRITES.locked();
    let mut all = stored(data_root)?;
    for (key, value) in changes {
        if key == EVENT_LOG {
            // Off removes the key, and the old key goes
            // either way, so it cannot turn the log back on.
            all.shift_remove(EVENT_LOG_LEGACY);
            if value == &Value::Bool(true) {
                all.insert(key.clone(), value.clone());
            } else {
                all.shift_remove(key);
            }
        } else if value.is_null() {
            all.shift_remove(key);
        } else {
            all.insert(key.clone(), value.clone());
        }
    }
    let text = serde_json::to_string_pretty(&Value::Object(all.clone())).map_err(|e| (ERROR_THREADS_UNREADABLE, format!("settings.json: {e}")))?;
    write_file(&file(data_root), &text)?;
    Ok(reply(&all))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn object(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-engine-settings-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_write_keeps_the_keys_it_does_not_name_and_shows_only_listed_ones() {
        let dir = Scratch::new("keeps");
        fs::write(file(dir.path()), r#"{"mcp_servers":{"x":{"env":{"TOKEN":"s"}}},"themeMode":"light","terminalFontSize":"big"}"#).unwrap();
        assert_eq!(read(dir.path())["values"], json!({"themeMode": "light"}));

        let changed = write(dir.path(), &object(json!({"themeMode": null, "terminalFontSize": 14, "chatToolSteps": "expanded"}))).unwrap();
        assert_eq!(changed["values"], json!({"chatToolSteps": "expanded", "terminalFontSize": 14}));
        let on_disk = stored(dir.path()).unwrap();
        assert_eq!(on_disk["mcp_servers"]["x"]["env"]["TOKEN"], "s");
        assert!(!on_disk.contains_key("themeMode"));
    }

    #[test]
    fn an_unlisted_key_or_a_wrong_value_writes_nothing() {
        let dir = Scratch::new("refuses");
        let unlisted = write(dir.path(), &object(json!({"mcp_servers": {}, "themeMode": "dark"})));
        assert_eq!(unlisted.unwrap_err().0, ERROR_BAD_REQUEST);
        let wrong = write(dir.path(), &object(json!({"terminalCursorBlink": "yes"})));
        assert_eq!(wrong.unwrap_err().0, ERROR_BAD_REQUEST);
        assert!(!file(dir.path()).exists());

        fs::write(file(dir.path()), "{ damaged").unwrap();
        let damaged = write(dir.path(), &object(json!({"themeMode": "dark"})));
        assert_eq!(damaged.unwrap_err().0, ERROR_THREADS_UNREADABLE);
        assert_eq!(fs::read_to_string(file(dir.path())).unwrap(), "{ damaged");
    }

    /// Settings does not offer these, but a file that holds them still
    /// loads, a client may write them, and what reads them acts as their
    /// default whatever they hold.
    #[test]
    fn a_file_holding_unoffered_keys_still_loads_and_they_change_nothing() {
        let dir = Scratch::new("unoffered");
        fs::write(
            file(dir.path()),
            r#"{"teammateFaceMotion":false,"previewFrameRate":30,"claudeAutoCompactWindow":400000,"compactIdleConversations":false,"agentsBackgroundPriority":false,"countChildEnergyAsApp":true,"nativeGitProbes":false,"hideClaudeAttribution":false}"#,
        )
        .unwrap();
        assert_eq!(read(dir.path())["values"]["hideClaudeAttribution"], json!(false));

        let prefs = claude_prefs(dir.path());
        assert!(!prefs.hide_attribution && !prefs.slate_agent);
        write(dir.path(), &object(json!({"slateAgent": true}))).unwrap();
        assert!(claude_prefs(dir.path()).slate_agent);
        assert_eq!(prefs.auto_compact_window, ClaudePrefs::default().auto_compact_window);
        assert!(native_git_probes(dir.path()));

        let written = write(dir.path(), &object(json!({"nativeGitProbes": true, "previewFrameRate": null})));
        assert!(written.is_ok(), "an unoffered key is still accepted: {written:?}");
    }

    #[test]
    fn background_fetch_is_on_unless_switched_off() {
        let dir = Scratch::new("bgfetch");
        assert!(background_fetch(dir.path()), "on with no settings at all");
        write(dir.path(), &object(json!({"backgroundFetch": false}))).unwrap();
        assert!(!background_fetch(dir.path()));
        assert_eq!(read(dir.path())["values"]["backgroundFetch"], json!(false), "a client reads it back");
        write(dir.path(), &object(json!({"backgroundFetch": null}))).unwrap();
        assert!(background_fetch(dir.path()), "a reset is the default again");
    }

    #[test]
    fn agent_runs_idle_twenty_minutes_unless_set_and_zero_is_never() {
        use std::time::Duration;
        assert_eq!(idle_limit(None), Some(Duration::from_secs(20 * 60)));
        assert_eq!(idle_limit(Some(&json!(5))), Some(Duration::from_secs(5 * 60)));
        assert_eq!(idle_limit(Some(&json!(0))), None);
        assert_eq!(idle_limit(Some(&json!(-3))), Some(Duration::from_secs(20 * 60)));
        assert_eq!(idle_limit(Some(&json!("ten"))), Some(Duration::from_secs(20 * 60)));
        assert_eq!(idle_limit(Some(&json!(1e300))), Some(Duration::from_secs(20 * 60)));
    }
}
