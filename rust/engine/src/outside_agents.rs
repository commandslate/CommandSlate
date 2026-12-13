// Settings > Outside agents on the engine's wire: the approved agents in
// `<data>/outside-agents/agents.json`, kept exactly as `OutsideAgentStore`
// keeps them (a token only as its SHA-256, the file 0600 in a 0700 folder,
// written then renamed, expired sign-ins dropped on the way), and the
// endpoint published in `endpoint.json` while the app or the engine
// (`outside_mcp`) listens. Nothing
// here logs a token, and a damaged file reads as empty: it never grants more.

use std::collections::BTreeMap;
use std::fs;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use chrono::{DateTime, SecondsFormat, SubsecRound, Utc};
use serde_json::{json, Map, Value};

use crate::sync::Locked;

/// So a leaked token is recognisable.
const TOKEN_PREFIX: &str = "cso_";

/// An outside sign-in's lifetime; a token minted in Settings lasts until revoked.
pub const SIGN_IN_LIFETIME: chrono::Duration = chrono::Duration::days(30);

/// Last use is written at most this often.
const LAST_USE_WRITE_EVERY: chrono::Duration = chrono::Duration::minutes(1);

/// Registered OAuth clients kept; the oldest go first.
const MAX_CLIENTS: usize = 64;

/// Each read-modify-write of the file in this process, one at a time.
static FILE: Mutex<()> = Mutex::new(());

/// An agent's use not written yet, and when its last use was: by agent id.
static USES: Mutex<BTreeMap<String, (DateTime<Utc>, DateTime<Utc>)>> = Mutex::new(BTreeMap::new());

/// The access levels' wire names; unknown or absent is read only.
const LEVELS: [&str; 3] = ["read", "ask", "full"];

fn dir(data_root: &Path) -> PathBuf {
    data_root.join("outside-agents")
}

fn file(data_root: &Path) -> PathBuf {
    dir(data_root).join("agents.json")
}

fn random(bytes: usize) -> String {
    let raw: Vec<u8> = (0..bytes).map(|_| rand::random::<u8>()).collect();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw)
}

fn sha256_hex(text: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, text.as_bytes()).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

/// Microseconds and a `Z`.
fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Micros, true)
}

/// An ISO 8601 date parse.
fn parse(raw: Option<&Value>) -> Option<DateTime<Utc>> {
    let text = raw?.as_str()?;
    DateTime::parse_from_rfc3339(text)
        .map(|at| at.with_timezone(&Utc))
        .ok()
        .or_else(|| chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f").ok().map(|n| n.and_utc()))
}

/// One line, no control characters, at most 60 characters.
fn agent_name(raw: &str) -> String {
    let flat: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_empty() {
        return "Unnamed agent".into();
    }
    if flat.chars().count() <= 60 {
        return flat;
    }
    let cut: String = flat.chars().take(59).collect();
    format!("{cut}…")
}

/// A readable agent, with its record kept.
struct Agent {
    record: Map<String, Value>,
    created: DateTime<Utc>,
    expires: Option<DateTime<Utc>>,
}

impl Agent {
    fn read(raw: &Value) -> Option<Agent> {
        let record = raw.as_object()?.clone();
        record.get("id")?.as_str()?;
        record.get("name")?.as_str()?;
        if record.get("tokenHash")?.as_str()?.len() != 64 {
            return None;
        }
        let created = parse(record.get("createdAt"))?;
        let token = record.get("kind").and_then(Value::as_str) == Some("token");
        // An oauth record with no readable expiry is already expired.
        let expires = if token { None } else { Some(parse(record.get("expiresAt")).unwrap_or(created)) };
        Some(Agent { record, created, expires })
    }

    fn id(&self) -> &str {
        self.record.get("id").and_then(Value::as_str).unwrap_or_default()
    }

    fn expired(&self, now: DateTime<Utc>) -> bool {
        self.expires.is_some_and(|at| now >= at)
    }

    /// What Settings shows: never the hash.
    fn shown(&self) -> Value {
        let level = self.record.get("level").and_then(Value::as_str).filter(|l| LEVELS.contains(l)).unwrap_or("read");
        let kind = if self.expires.is_none() { "token" } else { "oauth" };
        let rails = Guardrails::of(&self.record);
        json!({
            "id": self.id(),
            "name": self.record.get("name").cloned().unwrap_or(Value::Null),
            "level": level,
            "kind": kind,
            "createdAt": iso(self.created),
            "expiresAt": self.expires.map(iso),
            "lastUsedAt": parse(self.record.get("lastUsedAt")).map(iso),
            "autonomy": rails.autonomy,
            "maxRunning": rails.max_running,
            "maxPerDay": rails.max_per_day,
            "started": rails.started.iter().rev().map(Started::shown).collect::<Vec<_>>(),
        })
    }
}

/// How far an agent may go on its own: `propose` (the default) leaves every
/// thread for the operator to start, `start` lets it start them itself.
pub const AUTONOMIES: [&str; 2] = ["propose", "start"];

/// The budgets an agent has until the operator sets its own.
pub const DEFAULT_MAX_RUNNING: i64 = 2;
pub const DEFAULT_MAX_PER_DAY: i64 = 5;

/// The most a budget may be set to.
const MAX_BUDGET: i64 = 50;

/// The threads an agent started that its record keeps, newest last.
const STARTED_KEPT: usize = 50;

/// A thread an outside agent started, as its record keeps it.
#[derive(Clone, Debug, PartialEq)]
pub struct Started {
    pub thread_id: String,
    pub workspace_dir: String,
    pub title: String,
    pub at: DateTime<Utc>,
    /// When the operator's Stop all stopped it: it no longer counts as
    /// running, until a new turn on it clears this ([resumed]).
    pub stopped_at: Option<DateTime<Utc>>,
}

impl Started {
    pub fn new(thread_id: &str, workspace_dir: &str, title: &str) -> Started {
        Started { thread_id: thread_id.into(), workspace_dir: workspace_dir.into(), title: title.into(), at: Utc::now(), stopped_at: None }
    }

    fn read(raw: &Value) -> Option<Started> {
        Some(Started {
            thread_id: raw.get("threadId")?.as_str()?.to_string(),
            workspace_dir: raw.get("workspaceDir")?.as_str()?.to_string(),
            title: raw.get("title").and_then(Value::as_str).unwrap_or_default().to_string(),
            at: parse(raw.get("at"))?,
            stopped_at: parse(raw.get("stoppedAt")),
        })
    }

    fn record(&self) -> Value {
        let mut out = json!({"threadId": self.thread_id, "workspaceDir": self.workspace_dir, "title": self.title, "at": iso(self.at)});
        if let Some(at) = self.stopped_at {
            out["stoppedAt"] = json!(iso(at));
        }
        out
    }

    /// Whether the thread still counts against the running budget: it is
    /// there, not archived, merged or abandoned, its agent has not filed it
    /// as finished, and the operator has not stopped it. A store that cannot
    /// be read counts it as running, so the budget fails closed; only a
    /// workspace that is gone frees it.
    pub fn running(&self) -> bool {
        if self.stopped_at.is_some() {
            return false;
        }
        let workspace = Path::new(&self.workspace_dir);
        let Ok(records) = crate::threads::read_threads(workspace) else { return workspace.is_dir() };
        records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(self.thread_id.as_str())).is_some_and(|r| {
            let set = |key: &str| r.get(key).is_some_and(|v| !v.is_null());
            !set("archivedAt") && !set("outcome") && !set("mergedAt") && !set(crate::thread_state::FINISHED)
        })
    }

    fn shown(&self) -> Value {
        let mut out = self.record();
        out["running"] = json!(self.running());
        out["stopped"] = json!(self.stopped_at.is_some());
        out
    }
}

/// An agent's autonomy and budgets, and the threads it started.
#[derive(Clone, Debug, PartialEq)]
pub struct Guardrails {
    pub autonomy: &'static str,
    pub max_running: i64,
    pub max_per_day: i64,
    pub started: Vec<Started>,
}

impl Guardrails {
    fn of(record: &Map<String, Value>) -> Guardrails {
        let budget = |key: &str, default: i64| record.get(key).and_then(Value::as_i64).filter(|n| (0..=MAX_BUDGET).contains(n)).unwrap_or(default);
        Guardrails {
            autonomy: record.get("autonomy").and_then(Value::as_str).and_then(|a| AUTONOMIES.into_iter().find(|x| *x == a)).unwrap_or("propose"),
            max_running: budget("maxRunning", DEFAULT_MAX_RUNNING),
            max_per_day: budget("maxPerDay", DEFAULT_MAX_PER_DAY),
            started: record.get("started").and_then(Value::as_array).into_iter().flatten().filter_map(Started::read).collect(),
        }
    }

    /// The threads started on [now]'s local day.
    fn started_today(&self, now: DateTime<Utc>) -> usize {
        let today = now.with_timezone(&chrono::Local).date_naive();
        self.started.iter().filter(|s| s.at.with_timezone(&chrono::Local).date_naive() == today).count()
    }

    /// Why a start is refused now, or None when it may go ahead. [running]
    /// counts the threads still running among those it started.
    pub fn refusal(&self, running: usize, now: DateTime<Utc>) -> Option<String> {
        const WHERE: &str = "The operator sets this under Settings > Connections > Outside agents.";
        if self.autonomy != "start" {
            return Some(format!(
                "This agent may propose threads but not start them (autonomy: propose only). Hand the proposal to the operator - its title, repo, branch and brief - so they can start it in CommandSlate. {WHERE}"
            ));
        }
        if running as i64 >= self.max_running {
            return Some(format!(
                "Over budget: {running} of the threads this agent started are still running, and it may have {} running at once. Wait for one to finish (cs_watch), or ask the operator to land, archive or stop one. {WHERE}",
                self.max_running
            ));
        }
        let today = self.started_today(now);
        if today as i64 >= self.max_per_day {
            return Some(format!("Over budget: this agent has started {today} threads today, and it may start {} a day. {WHERE}", self.max_per_day));
        }
        None
    }
}

/// Agent [agent_id]'s guardrails as `agents.json` holds them now; the
/// defaults for an agent that is gone.
pub fn guardrails(data_root: &Path, agent_id: &str) -> Guardrails {
    let _held = FILE.locked();
    let (agents, _) = load(data_root);
    agents.iter().find(|a| a.id() == agent_id).map(|a| Guardrails::of(&a.record)).unwrap_or_else(|| Guardrails::of(&Map::new()))
}

/// The starts let through and not yet recorded, by agent: each counts
/// against the budgets as a running thread started today, so two starts at
/// once cannot both take the last place.
static RESERVED: Mutex<BTreeMap<u64, String>> = Mutex::new(BTreeMap::new());

/// A start agent [agent_id] was let through for: the place it holds in the
/// budgets goes with it, kept by [Reservation::record] or freed when it is
/// dropped unrecorded (the start failed).
#[must_use]
#[derive(Debug)]
pub struct Reservation {
    key: u64,
    data_root: PathBuf,
    agent_id: String,
}

impl Reservation {
    /// The thread is made: kept on the agent's record, for its budgets and Settings.
    pub fn record(self, started: Started) -> Result<(), String> {
        // Under the one lock, so no budget read counts it twice, or not at all.
        let _held = FILE.locked();
        let kept = record_held(&self.data_root, &self.agent_id, started);
        RESERVED.locked().remove(&self.key);
        kept
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        RESERVED.locked().remove(&self.key);
    }
}

/// Whether agent [agent_id] may start a thread now, by its autonomy and
/// budgets, holding its place until the start is recorded or fails: Err
/// with the refusal, numbers included.
pub fn may_start(data_root: &Path, agent_id: &str) -> Result<Reservation, String> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let _held = FILE.locked();
    let (agents, _) = load(data_root);
    let mut rails = agents.iter().find(|a| a.id() == agent_id).map(|a| Guardrails::of(&a.record)).unwrap_or_else(|| Guardrails::of(&Map::new()));
    let mut reserved = RESERVED.locked();
    let held = reserved.values().filter(|a| *a == agent_id).count();
    let running = rails.started.iter().filter(|s| s.running()).count() + held;
    rails.started.extend((0..held).map(|_| Started::new("", "", "")));
    if let Some(why) = rails.refusal(running, Utc::now()) {
        return Err(why);
    }
    let key = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    reserved.insert(key, agent_id.to_string());
    Ok(Reservation { key, data_root: data_root.to_path_buf(), agent_id: agent_id.to_string() })
}

/// Keeps a thread agent [agent_id] started on its record, for its budgets
/// and Settings.
#[cfg(test)]
fn record_start(data_root: &Path, agent_id: &str, started: Started) -> Result<(), String> {
    let _held = FILE.locked();
    record_held(data_root, agent_id, started)
}

/// [record_start], with the file's lock held.
fn record_held(data_root: &Path, agent_id: &str, started: Started) -> Result<(), String> {
    let (mut agents, clients) = load(data_root);
    with_uses(&mut agents);
    let Some(agent) = agents.iter_mut().find(|a| a.id() == agent_id) else { return Ok(()) };
    let mut list: Vec<Value> = agent.record.get("started").and_then(Value::as_array).cloned().unwrap_or_default();
    list.push(started.record());
    // Over the cap, the oldest that no longer run go first; one still running
    // stays, or it would stop counting against the running budget.
    while list.len() > STARTED_KEPT {
        let Some(done) = list.iter().position(|s| Started::read(s).is_none_or(|s| !s.running())) else { break };
        list.remove(done);
    }
    agent.record.insert("started".into(), list.into());
    write(data_root, &agents, &clients)
}

/// Thread [thread_id] took a new turn: if Stop all had stopped it, it runs
/// again and counts against its agent's running budget once more.
pub fn resumed(data_root: &Path, thread_id: &str) -> Result<(), String> {
    let _held = FILE.locked();
    let (mut agents, clients) = load(data_root);
    let mut cleared = false;
    for agent in &mut agents {
        for s in agent.record.get_mut("started").and_then(Value::as_array_mut).into_iter().flatten() {
            let this = s.get("threadId").and_then(Value::as_str) == Some(thread_id);
            if let Some(entry) = s.as_object_mut().filter(|_| this) {
                cleared |= entry.remove("stoppedAt").is_some();
            }
        }
    }
    if !cleared {
        return Ok(());
    }
    with_uses(&mut agents);
    write(data_root, &agents, &clients)
}

/// The operator's Stop all stopped [thread_ids] of agent [agent_id]: they
/// no longer count against its running budget, nor show as running.
pub fn mark_stopped(data_root: &Path, agent_id: &str, thread_ids: &[String]) -> Result<(), String> {
    let _held = FILE.locked();
    let (mut agents, clients) = load(data_root);
    with_uses(&mut agents);
    let Some(agent) = agents.iter_mut().find(|a| a.id() == agent_id) else { return Ok(()) };
    let now = iso(Utc::now());
    for s in agent.record.get_mut("started").and_then(Value::as_array_mut).into_iter().flatten() {
        let named = s.get("threadId").and_then(Value::as_str).is_some_and(|id| thread_ids.iter().any(|t| t == id));
        if named && s.get("stoppedAt").is_none() {
            s["stoppedAt"] = json!(now);
        }
    }
    write(data_root, &agents, &clients)
}

/// The agents and the clients as read. A damaged file reads as empty.
fn load(data_root: &Path) -> (Vec<Agent>, Vec<Value>) {
    let Some(raw) = fs::read_to_string(file(data_root)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
        return (Vec::new(), Vec::new());
    };
    let agents = raw.get("agents").and_then(Value::as_array).into_iter().flatten().filter_map(Agent::read).collect();
    let clients = raw.get("clients").and_then(Value::as_array).cloned().unwrap_or_default();
    (agents, clients)
}

/// Expired sign-ins dropped, written to a 0600
/// temp file in a 0700 folder, then renamed over the file.
fn write(data_root: &Path, agents: &[Agent], clients: &[Value]) -> Result<(), String> {
    let now = Utc::now();
    let kept: Vec<Value> = agents.iter().filter(|a| !a.expired(now)).map(|a| Value::Object(a.record.clone())).collect();
    let folder = dir(data_root);
    if !folder.exists() {
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&folder, fs::Permissions::from_mode(0o700));
        }
    }
    let target = file(data_root);
    let temp = PathBuf::from(format!("{}.tmp", target.to_string_lossy()));
    fs::write(&temp, "").map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600)).map_err(|e| e.to_string())?;
    }
    let body = crate::protocol::dart_json_indented(&json!({"agents": kept, "clients": clients}));
    fs::write(&temp, body).map_err(|e| e.to_string())?;
    fs::rename(&temp, &target).map_err(|e| e.to_string())
}

/// The endpoint's URL while the app that published it still listens there.
fn endpoint(data_root: &Path) -> Option<String> {
    let raw = fs::read_to_string(dir(data_root).join("endpoint.json")).ok()?;
    let published: Value = serde_json::from_str(&raw).ok()?;
    let url = published.get("url")?.as_str()?.to_string();
    let port = u16::try_from(published.get("port")?.as_u64()?).ok()?;
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&address, Duration::from_millis(300)).ok()?;
    Some(url)
}

/// The `outsideAgents` reply: every agent still signed in, newest first.
fn reply(data_root: &Path, agents: &[Agent], token: Option<String>) -> Value {
    let now = Utc::now();
    let mut shown: Vec<&Agent> = agents.iter().filter(|a| !a.expired(now)).collect();
    shown.sort_by_key(|a| std::cmp::Reverse(a.created));
    let mut out = json!({
        "type": "outsideAgents",
        "endpoint": endpoint(data_root),
        "agents": shown.iter().map(|a| a.shown()).collect::<Vec<_>>(),
    });
    if let Some(token) = token {
        out["token"] = json!(token);
    }
    out
}

pub fn read(data_root: &Path) -> Value {
    let _held = FILE.locked();
    let (mut agents, _) = load(data_root);
    with_uses(&mut agents);
    reply(data_root, &agents, None)
}

/// The name an agent's config holds CommandSlate under.
const SERVER_NAME: &str = "commandslate";

/// The harnesses `connect` writes into, as a record's `connectedTo`.
const ANTIGRAVITY: &str = "antigravity";

/// The MCP config every Antigravity project shares (CLI, IDE and app), under
/// the operator's home.
fn antigravity_config(home: &Path) -> PathBuf {
    home.join(crate::antigravity_home::CONFIG_DIR).join("config").join("mcp_config.json")
}

/// An agent config's JSON: absent or blank is empty. Anything else that is
/// not an object is refused, so a file CommandSlate cannot read is never
/// overwritten.
fn read_config(file: &Path) -> Result<Map<String, Value>, String> {
    let raw = match fs::read_to_string(file) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
        Err(e) => return Err(format!("Could not read {}: {e}", file.display())),
    };
    if raw.trim().is_empty() {
        return Ok(Map::new());
    }
    match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(doc)) => Ok(doc),
        _ => {
            Err(format!("{} is not a JSON object CommandSlate can read, so it was left alone. Fix or remove it, then connect again.", file.display()))
        }
    }
}

/// Writes an agent config that holds a token: a 0600 temp file beside it,
/// renamed over it, its folder made if missing.
fn write_config(file: &Path, doc: &Map<String, Value>) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("Could not write {}: {e}", file.display());
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let temp = PathBuf::from(format!("{}.cs-tmp", file.to_string_lossy()));
    fs::write(&temp, "").map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&temp, fs::Permissions::from_mode(0o600)).map_err(failed)?;
    }
    let body = serde_json::to_string_pretty(&Value::Object(doc.clone())).map_err(|e| e.to_string())?;
    fs::write(&temp, format!("{body}\n")).map_err(failed)?;
    fs::rename(&temp, file).map_err(failed)
}

/// The bearer token a config's CommandSlate entry carries, if any.
fn configured_token(doc: &Map<String, Value>) -> Option<&str> {
    let entry = doc.get("mcpServers")?.get(SERVER_NAME)?;
    entry.get("headers")?.get("Authorization")?.as_str()?.strip_prefix("Bearer ")
}

/// A revoked connection's entry taken out of the config, when it is still
/// that connection's token. Best effort: the token is refused either way.
fn disconnect(home: Option<&Path>, agent: &Agent) {
    if agent.record.get("connectedTo").and_then(Value::as_str) != Some(ANTIGRAVITY) {
        return;
    }
    let Some(file) = home.map(antigravity_config) else { return };
    let Ok(mut doc) = read_config(&file) else { return };
    let hash = agent.record.get("tokenHash").and_then(Value::as_str);
    if configured_token(&doc).map(sha256_hex).as_deref() != hash {
        return;
    }
    if let Some(servers) = doc.get_mut("mcpServers").and_then(Value::as_object_mut) {
        servers.remove(SERVER_NAME);
    }
    let _ = write_config(&file, &doc);
}

/// `outsideAgentAction`: mint (a Settings token, shown once in the reply),
/// connect (a token written into an agent's own config), setLevel or
/// revoke, each holding from the agent's next call.
pub fn act(data_root: &Path, m: &Map<String, Value>) -> Result<Value, String> {
    act_in(data_root, crate::harness_auth::user_home().as_deref(), m)
}

/// [act], with the operator's home (where an agent's config is) given.
fn act_in(data_root: &Path, home: Option<&Path>, m: &Map<String, Value>) -> Result<Value, String> {
    let _held = FILE.locked();
    let (mut agents, clients) = load(data_root);
    with_uses(&mut agents);
    let text = |key: &str| m.get(key).and_then(Value::as_str);
    let level = || text("level").filter(|l| LEVELS.contains(l)).ok_or_else(|| "level must be read, ask or full".to_string());
    let mut token = None;
    let mut connected = None;
    match text("action") {
        Some("connect") => {
            if text("harness") != Some(ANTIGRAVITY) {
                return Err("harness must be antigravity".into());
            }
            let level = level()?;
            let url = endpoint(data_root).ok_or("The endpoint is not running. Quit and reopen CommandSlate, then connect again.")?;
            let file = antigravity_config(home.ok_or("There is no home folder to find Antigravity's config in.")?);
            let mut doc = read_config(&file)?;
            let servers = doc.entry("mcpServers").or_insert_with(|| json!({}));
            let Some(servers) = servers.as_object_mut() else {
                return Err(format!("{}'s mcpServers is not an object, so it was left alone.", file.display()));
            };
            let minted = format!("{TOKEN_PREFIX}{}", random(32));
            servers.insert(SERVER_NAME.into(), json!({"serverUrl": url, "headers": {"Authorization": format!("Bearer {minted}")}}));
            write_config(&file, &doc)?;
            // The entry it replaced held the last connection's token: that one goes.
            agents.retain(|a| a.record.get("connectedTo").and_then(Value::as_str) != Some(ANTIGRAVITY));
            let now = Utc::now();
            let mut record = Map::new();
            record.insert("id".into(), json!(random(8)));
            record.insert("name".into(), json!("Antigravity"));
            record.insert("level".into(), json!(level));
            record.insert("kind".into(), json!("token"));
            record.insert("tokenHash".into(), json!(sha256_hex(&minted)));
            record.insert("createdAt".into(), json!(iso(now)));
            record.insert("connectedTo".into(), json!(ANTIGRAVITY));
            agents.push(Agent { record, created: now, expires: None });
            connected = Some(file.to_string_lossy().into_owned());
        }
        Some("mint") => {
            let minted = format!("{TOKEN_PREFIX}{}", random(32));
            let now = Utc::now();
            let mut record = Map::new();
            record.insert("id".into(), json!(random(8)));
            record.insert("name".into(), json!(agent_name(text("name").unwrap_or_default())));
            record.insert("level".into(), json!(level()?));
            record.insert("kind".into(), json!("token"));
            record.insert("tokenHash".into(), json!(sha256_hex(&minted)));
            record.insert("createdAt".into(), json!(iso(now)));
            agents.push(Agent { record, created: now, expires: None });
            token = Some(minted);
        }
        Some("setLevel") => {
            let (id, level) = (text("agentId").unwrap_or_default(), level()?);
            for agent in agents.iter_mut().filter(|a| a.id() == id) {
                agent.record.insert("level".into(), json!(level));
            }
        }
        Some("setGuardrails") => {
            let id = text("agentId").unwrap_or_default();
            let autonomy = match text("autonomy") {
                None => None,
                Some(a) => Some(AUTONOMIES.into_iter().find(|x| *x == a).ok_or("autonomy must be propose or start")?),
            };
            let budget = |key: &str| match m.get(key) {
                None | Some(Value::Null) => Ok(None),
                Some(v) => v
                    .as_i64()
                    .filter(|n| (0..=MAX_BUDGET).contains(n))
                    .map(Some)
                    .ok_or_else(|| format!("{key} must be a whole number from 0 to {MAX_BUDGET}")),
            };
            let (running, per_day) = (budget("maxRunning")?, budget("maxPerDay")?);
            for agent in agents.iter_mut().filter(|a| a.id() == id) {
                if let Some(a) = autonomy {
                    agent.record.insert("autonomy".into(), json!(a));
                }
                if let Some(n) = running {
                    agent.record.insert("maxRunning".into(), json!(n));
                }
                if let Some(n) = per_day {
                    agent.record.insert("maxPerDay".into(), json!(n));
                }
            }
        }
        Some("revoke") => {
            let id = text("agentId").unwrap_or_default();
            agents.iter().filter(|a| a.id() == id).for_each(|a| disconnect(home, a));
            agents.retain(|a| a.id() != id);
        }
        other => return Err(format!("unknown outsideAgentAction {other:?}")),
    }
    write(data_root, &agents, &clients)?;
    let mut out = reply(data_root, &agents, token);
    if let Some(file) = connected {
        out["connected"] = json!(file);
    }
    Ok(out)
}

/// Each agent's use held in memory, onto its record where it is newer.
fn with_uses(agents: &mut [Agent]) {
    let uses = USES.locked();
    for agent in agents.iter_mut() {
        let Some((at, _)) = uses.get(agent.id()) else { continue };
        if parse(agent.record.get("lastUsedAt")).is_none_or(|was| was < *at) {
            agent.record.insert("lastUsedAt".into(), json!(iso(*at)));
        }
    }
}

/// An approved agent as the endpoint runs it: never its hash.
#[derive(Debug, Clone, PartialEq)]
pub struct Approved {
    pub id: String,
    pub name: String,
    /// read, ask or full.
    pub level: &'static str,
}

/// A client that registered through dynamic client registration. Public: no
/// secret, so nothing here needs hiding.
#[derive(Debug, Clone, PartialEq)]
pub struct Client {
    pub id: String,
    pub name: String,
    pub redirect_uris: Vec<String>,
    pub registered_at: DateTime<Utc>,
}

impl Client {
    fn read(raw: &Value) -> Option<Client> {
        let uris = raw.get("redirectUris")?.as_array()?;
        Some(Client {
            id: raw.get("id")?.as_str()?.to_string(),
            name: raw.get("name")?.as_str()?.to_string(),
            redirect_uris: uris.iter().map(|u| u.as_str().map(String::from).unwrap_or_else(|| u.to_string())).collect(),
            registered_at: parse(raw.get("registeredAt"))?,
        })
    }
}

/// Every byte compared, so the time says nothing of a match.
fn same_hash(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.bytes().zip(b.bytes()).fold(0u8, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// A fresh opaque id for a client, an agent, a code or a
/// request.
pub fn random_id(bytes: usize) -> String {
    random(bytes)
}

/// An agent's display name, for the endpoint's client names.
pub fn display_name(raw: &str) -> String {
    agent_name(raw)
}

/// `OutsideAgentStore.check`: the agent [token] belongs to, or None when it
/// is unknown, expired or revoked. The use is recorded, written at most once
/// a minute per agent. The file is read on every call, so a revoke or a
/// level change made anywhere holds from the agent's next call.
pub fn check(data_root: &Path, token: Option<&str>) -> Option<Approved> {
    let token = token.filter(|t| t.starts_with(TOKEN_PREFIX))?;
    let _held = FILE.locked();
    let (mut agents, clients) = load(data_root);
    let hash = sha256_hex(token);
    let now = Utc::now();
    let at = agents.iter().position(|a| same_hash(a.record.get("tokenHash").and_then(Value::as_str).unwrap_or_default(), &hash))?;
    if agents[at].expired(now) {
        return None;
    }
    let id = agents[at].id().to_string();
    let found = Approved {
        id: id.clone(),
        name: agents[at].record.get("name").and_then(Value::as_str).unwrap_or_default().to_string(),
        level: agents[at].record.get("level").and_then(Value::as_str).and_then(|l| LEVELS.into_iter().find(|x| *x == l)).unwrap_or("read"),
    };
    let due = {
        let mut uses = USES.locked();
        let written = uses.get(&id).map(|(_, w)| *w);
        let due = written.is_none_or(|w| now - w >= LAST_USE_WRITE_EVERY);
        uses.insert(id, (now, if due { now } else { written.unwrap_or(now) }));
        due
    };
    if due {
        with_uses(&mut agents);
        // In memory still holds when the write fails: the agent keeps working.
        let _ = write(data_root, &agents, &clients);
    }
    Some(found)
}

/// `OutsideAgentStore.client`.
pub fn client(data_root: &Path, id: &str) -> Option<Client> {
    let _held = FILE.locked();
    let (_, clients) = load(data_root);
    clients.iter().filter_map(Client::read).find(|c| c.id == id)
}

/// `OutsideAgentStore.register`: a new client, the oldest dropped past 64.
pub fn register(data_root: &Path, name: &str, redirect_uris: Vec<String>) -> Client {
    let _held = FILE.locked();
    let (mut agents, mut clients) = load(data_root);
    with_uses(&mut agents);
    let client = Client {
        id: format!("csc_{}", random(16)),
        name: agent_name(name),
        redirect_uris,
        // At the microseconds the file keeps, so the client returned is the one read back.
        registered_at: Utc::now().trunc_subsecs(6),
    };
    clients.retain(|c| Client::read(c).is_some());
    clients.push(json!({
        "id": client.id,
        "name": client.name,
        "redirectUris": client.redirect_uris,
        "registeredAt": iso(client.registered_at),
    }));
    if clients.len() > MAX_CLIENTS {
        clients.drain(..clients.len() - MAX_CLIENTS);
    }
    let _ = write(data_root, &agents, &clients);
    client
}

/// `OutsideAgentStore.mint` for a browser sign-in: the token, returned once
/// and kept only as its hash, lasting thirty days. A sign-in by [client_id]
/// replaces that client's earlier one.
pub fn mint_sign_in(data_root: &Path, name: &str, level: &str, client_id: &str) -> Result<String, String> {
    let level = LEVELS.into_iter().find(|l| *l == level).ok_or("level must be read, ask or full")?;
    let _held = FILE.locked();
    let (mut agents, clients) = load(data_root);
    with_uses(&mut agents);
    let token = format!("{TOKEN_PREFIX}{}", random(32));
    let now = Utc::now();
    let expires = now + SIGN_IN_LIFETIME;
    let mut record = Map::new();
    record.insert("id".into(), json!(random(8)));
    record.insert("name".into(), json!(agent_name(name)));
    record.insert("level".into(), json!(level));
    record.insert("kind".into(), json!("oauth"));
    record.insert("tokenHash".into(), json!(sha256_hex(&token)));
    record.insert("createdAt".into(), json!(iso(now)));
    record.insert("expiresAt".into(), json!(iso(expires)));
    record.insert("clientId".into(), json!(client_id));
    agents.retain(|a| a.record.get("clientId").and_then(Value::as_str) != Some(client_id));
    agents.push(Agent { record, created: now, expires: Some(expires) });
    write(data_root, &agents, &clients)?;
    Ok(token)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-outside-{name}-{}", random(6)));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn act_on(root: &Path, v: Value) -> Result<Value, String> {
        act(root, v.as_object().unwrap())
    }

    /// A workspace whose threads.json holds [records].
    fn workspace(root: &Path, records: Value) -> String {
        let ws = root.join("ws");
        fs::create_dir_all(&ws).unwrap();
        crate::threads::seed_threads(&ws, &records.to_string());
        ws.to_string_lossy().into_owned()
    }

    fn started(ws: &str, id: &str, at: DateTime<Utc>) -> Started {
        Started { at, ..Started::new(id, ws, &format!("Thread {id}")) }
    }

    #[test]
    fn an_agent_proposes_only_until_the_operator_lets_it_start() {
        let root = scratch("autonomy");
        let minted = act_on(&root, json!({"action": "mint", "name": "Codex", "level": "full"})).unwrap();
        let id = minted["agents"][0]["id"].as_str().unwrap().to_string();
        let shown = &minted["agents"][0];
        assert_eq!((shown["autonomy"].as_str(), shown["maxRunning"].as_i64(), shown["maxPerDay"].as_i64()), (Some("propose"), Some(2), Some(5)));
        let refused = may_start(&root, &id).unwrap_err();
        assert!(refused.contains("autonomy: propose only") && refused.contains("Settings > Connections > Outside agents"), "{refused}");

        act_on(&root, json!({"action": "setGuardrails", "agentId": id, "autonomy": "start", "maxRunning": 1, "maxPerDay": 3})).unwrap();
        assert!(may_start(&root, &id).is_ok());
        let rails = guardrails(&root, &id);
        assert_eq!((rails.autonomy, rails.max_running, rails.max_per_day), ("start", 1, 3));
        // Out of range, or not an autonomy, is refused and changes nothing.
        assert!(act_on(&root, json!({"action": "setGuardrails", "agentId": id, "maxRunning": 51})).is_err());
        assert!(act_on(&root, json!({"action": "setGuardrails", "agentId": id, "autonomy": "always"})).is_err());
        assert_eq!(guardrails(&root, &id).max_running, 1);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn budgets_count_running_threads_and_todays_starts_and_refusals_give_the_numbers() {
        let root = scratch("budgets");
        let minted = act_on(&root, json!({"action": "mint", "name": "Codex", "level": "full"})).unwrap();
        let id = minted["agents"][0]["id"].as_str().unwrap().to_string();
        act_on(&root, json!({"action": "setGuardrails", "agentId": id, "autonomy": "start", "maxRunning": 2, "maxPerDay": 3})).unwrap();
        let ws = workspace(
            &root,
            json!([
                {"id": "t-1", "title": "a"},
                {"id": "t-2", "title": "b"},
                {"id": "t-3", "title": "c", "finished": "Done"},
                {"id": "t-4", "title": "d", "archivedAt": "2026-12-01T00:00:00Z"}
            ]),
        );
        let now = Utc::now();
        record_start(&root, &id, started(&ws, "t-1", now)).unwrap();
        // A start let through holds its place until it is recorded, or fails.
        let held = may_start(&root, &id).unwrap();
        let racing = may_start(&root, &id).unwrap_err();
        assert!(racing.starts_with("Over budget: 2 of the threads"), "{racing}");
        held.record(started(&ws, "t-2", now)).unwrap();
        let running = may_start(&root, &id).unwrap_err();
        assert!(running.starts_with("Over budget: 2 of the threads") && running.contains("may have 2 running at once"), "{running}");
        act_on(&root, json!({"action": "setGuardrails", "agentId": id, "maxRunning": 3})).unwrap();
        drop(may_start(&root, &id).unwrap());
        assert!(may_start(&root, &id).is_ok(), "a failed start frees its place");
        act_on(&root, json!({"action": "setGuardrails", "agentId": id, "maxRunning": 2})).unwrap();

        // Stopped by the operator's Stop all, a thread no longer counts as running.
        mark_stopped(&root, &id, &["t-2".to_string()]).unwrap();
        assert!(may_start(&root, &id).is_ok());

        // A finished or archived thread does not count against running.
        let rails =
            Guardrails { max_running: 2, max_per_day: 3, autonomy: "start", started: vec![started(&ws, "t-3", now), started(&ws, "t-4", now)] };
        assert_eq!(rails.refusal(0, now), None);
        // Starts on earlier days do not count against today's.
        let yesterday = now - chrono::Duration::days(1);
        let old = Guardrails { started: vec![started(&ws, "t-3", yesterday); 5], ..rails.clone() };
        assert_eq!(old.refusal(0, now), None);
        let today = Guardrails { started: vec![started(&ws, "t-3", now); 3], ..rails };
        assert_eq!(
            today.refusal(0, now).unwrap(),
            "Over budget: this agent has started 3 threads today, and it may start 3 a day. The operator sets this under Settings > Connections > Outside agents."
        );

        // Settings shows the threads it started, newest first, running or not.
        let shown = read(&root);
        let list = shown["agents"][0]["started"].as_array().unwrap().clone();
        let rows: Vec<_> =
            list.iter().map(|s| (s["threadId"].as_str().unwrap(), s["running"].as_bool().unwrap(), s["stopped"].as_bool().unwrap())).collect();
        assert_eq!(rows, [("t-2", false, true), ("t-1", true, false)]);

        // A new turn on a stopped thread makes it count again.
        resumed(&root, "t-2").unwrap();
        assert!(may_start(&root, &id).unwrap_err().starts_with("Over budget: 2 of the threads"));

        // Past the cap, finished threads are trimmed first; a running one is never dropped.
        act_on(&root, json!({"action": "setGuardrails", "agentId": id, "maxRunning": 50, "maxPerDay": 50})).unwrap();
        for _ in 0..STARTED_KEPT {
            record_start(&root, &id, started(&ws, "t-3", now)).unwrap();
        }
        let kept = guardrails(&root, &id).started;
        assert_eq!(kept.len(), STARTED_KEPT);
        assert_eq!(kept.iter().filter(|s| s.running()).count(), 2, "t-1 and t-2 still count");
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_token_is_only_its_hash_and_holds_until_revoked() {
        let root = scratch("token");
        let minted = act(&root, json!({"action": "mint", "name": "Script", "level": "ask"}).as_object().unwrap()).unwrap();
        let token = minted["token"].as_str().unwrap().to_string();
        assert!(token.starts_with("cso_"));
        assert!(!fs::read_to_string(file(&root)).unwrap().contains(&token));
        let agent = check(&root, Some(&token)).unwrap();
        assert_eq!((agent.name.as_str(), agent.level), ("Script", "ask"));
        assert_eq!(check(&root, Some("cso_wrong")), None);
        assert_eq!(check(&root, Some(&token[4..])), None);
        assert_eq!(check(&root, None), None);
        act(&root, json!({"action": "setLevel", "agentId": agent.id, "level": "read"}).as_object().unwrap()).unwrap();
        assert_eq!(check(&root, Some(&token)).unwrap().level, "read");
        act(&root, json!({"action": "revoke", "agentId": agent.id}).as_object().unwrap()).unwrap();
        assert_eq!(check(&root, Some(&token)), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn connecting_antigravity_writes_its_config_and_revoking_takes_it_out() {
        let (root, home) = (scratch("connect"), scratch("connect-home"));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = format!("http://127.0.0.1:{port}/mcp");
        fs::create_dir_all(dir(&root)).unwrap();
        fs::write(dir(&root).join("endpoint.json"), json!({"url": url, "port": port}).to_string()).unwrap();
        let config = antigravity_config(&home);
        fs::create_dir_all(config.parent().unwrap()).unwrap();
        fs::write(&config, r#"{"mcpServers": {"github": {"serverUrl": "https://x"}}, "other": 1}"#).unwrap();
        let connect = || act_in(&root, Some(&home), json!({"action": "connect", "harness": "antigravity", "level": "ask"}).as_object().unwrap());

        let first = connect().unwrap();
        assert_eq!(first["connected"], json!(config.to_string_lossy()));
        assert!(first.get("token").is_none());
        let doc = read_config(&config).unwrap();
        assert_eq!(doc["other"], 1);
        assert_eq!(doc["mcpServers"]["github"]["serverUrl"], "https://x");
        assert_eq!(doc["mcpServers"]["commandslate"]["serverUrl"], json!(url));
        let token = configured_token(&doc).unwrap().to_string();
        assert_eq!(check(&root, Some(&token)).unwrap().level, "ask");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&config).unwrap().permissions().mode() & 0o777, 0o600);
        }

        // Connecting again replaces the entry and the token it held.
        connect().unwrap();
        assert_eq!(check(&root, Some(&token)), None);
        let again = configured_token(&read_config(&config).unwrap()).unwrap().to_string();
        let agents = read(&root)["agents"].as_array().unwrap().clone();
        assert_eq!(agents.len(), 1);

        let id = agents[0]["id"].as_str().unwrap();
        act_in(&root, Some(&home), json!({"action": "revoke", "agentId": id}).as_object().unwrap()).unwrap();
        assert_eq!(check(&root, Some(&again)), None);
        let doc = read_config(&config).unwrap();
        assert!(doc["mcpServers"].get("commandslate").is_none());
        assert_eq!(doc["mcpServers"]["github"]["serverUrl"], "https://x");

        // A file it cannot read is refused and left as it was.
        fs::write(&config, "{ not json").unwrap();
        assert!(connect().unwrap_err().contains("left alone"));
        assert_eq!(fs::read_to_string(&config).unwrap(), "{ not json");
        drop(listener);
        let _ = (fs::remove_dir_all(root), fs::remove_dir_all(home));
    }

    #[test]
    fn a_sign_in_expires_and_a_new_one_replaces_the_clients_last() {
        let root = scratch("oauth");
        let c = register(&root, "Claude\u{7}Code", vec!["http://localhost:5000/callback".into()]);
        assert_eq!(c.name, "Claude Code");
        assert_eq!(client(&root, &c.id), Some(c.clone()));
        let first = mint_sign_in(&root, &c.name, "full", &c.id).unwrap();
        let second = mint_sign_in(&root, &c.name, "read", &c.id).unwrap();
        assert_eq!(check(&root, Some(&first)), None);
        assert_eq!(check(&root, Some(&second)).unwrap().level, "read");
        assert_eq!(read(&root)["agents"].as_array().unwrap().len(), 1);
        // An expired record grants nothing, and a damaged file reads as empty.
        let raw = fs::read_to_string(file(&root)).unwrap().replace("\"expiresAt\": \"", "\"expiresAt\": \"2000");
        fs::write(file(&root), raw).unwrap();
        assert_eq!(check(&root, Some(&second)), None);
        fs::write(file(&root), "{ not json").unwrap();
        assert_eq!(check(&root, Some(&second)), None);
        assert!(mint_sign_in(&root, "x", "admin", &c.id).is_err());
        let _ = fs::remove_dir_all(root);
    }
}
