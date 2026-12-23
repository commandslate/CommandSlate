// Keeps the agent CLIs (claude, codex, grok, agy) current, as `AgentCliUpdater`
// does: reads each one's version,
// asks whether a newer one exists, and updates it only while none of its
// chats is working (on Windows, while none runs at all, since a running exe
// cannot be replaced). While `agentCliAutoUpdate` in settings.json is not
// false it checks each CLI once a day, on a schedule kept in
// `<data>/cli-updates.json` so a restart neither repeats a check nor loses
// one that is due; a check that fails for the network, a timeout or a busy
// file comes back sooner, backing off from fifteen minutes. "Update now"
// works either way. A chat of a CLI whose files are being replaced waits
// for that to end before it starts (`replacing`), so it never runs a half-
// written install. Every process runs hidden with stdin closed, under a timeout.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::sync::Locked;
use crate::worktree_setup::{run_bounded, shell_path, Outcome};

const CHECK_INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);
const IDLE_RETRY: Duration = Duration::from_secs(20);
const FIRST_DELAY: Duration = Duration::from_secs(15);
const VERSION_TIMEOUT: Duration = Duration::from_secs(20);
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
const UPDATE_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// The first retry after a transient failure; each one after doubles, up to [CHECK_INTERVAL].
const RETRY_FIRST: Duration = Duration::from_secs(15 * 60);
/// Where the automatic schedule is kept, under the data root.
const SCHEDULE_FILE: &str = "cli-updates.json";

/// When one CLI's next automatic check is due, and how many transient failures came before it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Due {
    next_ms: i64,
    misses: u32,
}

/// A failure worth trying again soon: it may pass on its own.
fn transient(kind: &str) -> bool {
    matches!(kind, "network" | "timedOut" | "filesInUse")
}

/// The wait before the next try after [misses] transient failures in a row.
fn backoff(misses: u32) -> Duration {
    let doubled = RETRY_FIRST.saturating_mul(1u32 << misses.saturating_sub(1).min(16));
    doubled.min(CHECK_INTERVAL)
}

/// [due] after an attempt that ended in [status] at [now_ms].
fn next_due(due: Due, status: &Status, now_ms: i64) -> Due {
    match &status.failure {
        Some(f) if status.phase == "failed" && transient(f.kind) => {
            let misses = due.misses + 1;
            Due { next_ms: now_ms + backoff(misses).as_millis() as i64, misses }
        }
        // A CLI installed later is found without waiting a day.
        _ if status.phase == "notInstalled" => Due { next_ms: now_ms + RETRY_FIRST.as_millis() as i64, misses: 0 },
        _ => Due { next_ms: now_ms + CHECK_INTERVAL.as_millis() as i64, misses: 0 },
    }
}

fn read_schedule(data_root: &Path) -> HashMap<String, Due> {
    let Some(Value::Object(all)) = std::fs::read_to_string(data_root.join(SCHEDULE_FILE)).ok().and_then(|t| serde_json::from_str(&t).ok()) else {
        return HashMap::new();
    };
    all.into_iter()
        .filter_map(|(id, v)| {
            let next_ms = v.get("nextCheckMs")?.as_i64()?;
            let misses = v.get("misses").and_then(Value::as_u64).unwrap_or(0) as u32;
            Some((id, Due { next_ms, misses }))
        })
        .collect()
}

fn write_schedule(data_root: &Path, schedule: &HashMap<String, Due>) {
    let all: Map<String, Value> = schedule.iter().map(|(id, d)| (id.clone(), json!({ "nextCheckMs": d.next_ms, "misses": d.misses }))).collect();
    let file = data_root.join(SCHEDULE_FILE);
    let tmp = data_root.join(format!("{SCHEDULE_FILE}.tmp-{}", std::process::id()));
    if std::fs::write(&tmp, Value::Object(all).to_string()).and_then(|()| std::fs::rename(&tmp, &file)).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

/// A dotted version, `1.2.3` or `1.2.3-alpha.2`, compared numerically.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliVersion {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Option<String>,
}

impl CliVersion {
    /// The first version in the text not glued to a
    /// word or a dot before it.
    pub fn parse(text: &str) -> Option<CliVersion> {
        static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
        let re = RE.get_or_init(|| regex::Regex::new(r"v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z][0-9A-Za-z.-]*))?").unwrap());
        let mut at = 0;
        while let Some(caps) = re.captures_at(text, at) {
            let whole = caps.get(0).unwrap();
            let before = text[..whole.start()].chars().next_back();
            if before.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '.') {
                at = whole.start() + 1;
                continue;
            }
            return Some(CliVersion {
                major: caps[1].parse().ok()?,
                minor: caps[2].parse().ok()?,
                patch: caps[3].parse().ok()?,
                pre: caps.get(4).map(|m| m.as_str().to_string()),
            });
        }
        None
    }
}

impl std::fmt::Display for CliVersion {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match &self.pre {
            None => write!(f, "{}.{}.{}", self.major, self.minor, self.patch),
            Some(pre) => write!(f, "{}.{}.{}-{pre}", self.major, self.minor, self.patch),
        }
    }
}

impl PartialOrd for CliVersion {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for CliVersion {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        use std::cmp::Ordering::*;
        let base = (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch));
        if base != Equal {
            return base;
        }
        match (&self.pre, &other.pre) {
            (None, None) => Equal,
            (None, Some(_)) => Greater,
            (Some(_), None) => Less,
            (Some(x), Some(y)) => {
                let (xs, ys): (Vec<&str>, Vec<&str>) = (x.split('.').collect(), y.split('.').collect());
                for (a, b) in xs.iter().zip(ys.iter()) {
                    let c = match (a.parse::<u64>(), b.parse::<u64>()) {
                        (Ok(a), Ok(b)) => a.cmp(&b),
                        _ => a.cmp(b),
                    };
                    if c != Equal {
                        return c;
                    }
                }
                xs.len().cmp(&ys.len())
            }
        }
    }
}

/// A failed update, by kind.
#[derive(Clone, Debug)]
pub struct Failure {
    pub kind: &'static str,
    pub exit_code: Option<i32>,
    pub detail: Option<String>,
    pub command: Option<String>,
}

impl Failure {
    fn new(kind: &'static str) -> Self {
        Failure { kind, exit_code: None, detail: None, command: None }
    }

    fn json(&self) -> Value {
        let mut out = Map::new();
        out.insert("kind".into(), self.kind.into());
        if let Some(code) = self.exit_code {
            out.insert("exitCode".into(), code.into());
        }
        if let Some(detail) = &self.detail {
            out.insert("detail".into(), detail.clone().into());
        }
        if let Some(command) = &self.command {
            out.insert("command".into(), command.clone().into());
        }
        Value::Object(out)
    }
}

fn marker(pattern: &str) -> regex::Regex {
    regex::Regex::new(&format!("(?i){pattern}")).unwrap()
}

struct Markers {
    permission: regex::Regex,
    network: regex::Regex,
    busy: regex::Regex,
    node: regex::Regex,
    ansi: regex::Regex,
}

fn markers() -> &'static Markers {
    static M: std::sync::OnceLock<Markers> = std::sync::OnceLock::new();
    M.get_or_init(|| Markers {
        permission: marker(
            r"\bEACCES\b|\bEPERM\b|permission denied|operation not permitted|access is denied|requires? (root|sudo|administrator)",
        ),
        network: marker(
            r"\bENOTFOUND\b|\bECONNRESET\b|\bECONNREFUSED\b|\bETIMEDOUT\b|\bEAI_AGAIN\b|getaddrinfo|could not resolve host|network (is )?unreachable|failed to fetch|unable to connect|connection (refused|reset|timed out)",
        ),
        busy: marker(r"\bEBUSY\b|resource busy|being used by another process|text file busy"),
        node: marker(r"env: node: No such file|node: (command )?not found|'node' is not recognized"),
        ansi: regex::Regex::new(r"\x1B\[[0-?]*[ -/]*[@-~]").unwrap(),
    })
}

/// One finished CLI run.
struct Run {
    exit_code: Option<i32>,
    output: String,
    timed_out: bool,
    start_error: Option<String>,
}

impl Run {
    fn ok(&self) -> bool {
        self.exit_code == Some(0) && !self.timed_out && self.start_error.is_none()
    }

    fn last_line(&self) -> Option<String> {
        self.output.lines().map(str::trim).rfind(|l| !l.is_empty()).map(String::from)
    }
}

fn tail(text: &str) -> Option<String> {
    let lines: Vec<&str> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).collect();
    if lines.is_empty() {
        return None;
    }
    Some(lines[lines.len().saturating_sub(6)..].join("\n"))
}

fn classify(run: &Run, command: &str) -> Option<Failure> {
    let with = |kind| Failure { kind, exit_code: None, detail: None, command: Some(command.to_string()) };
    if let Some(e) = &run.start_error {
        return Some(Failure { detail: Some(e.clone()), ..with("startFailed") });
    }
    if run.timed_out {
        return Some(Failure { detail: run.last_line(), ..with("timedOut") });
    }
    if run.ok() {
        return None;
    }
    let m = markers();
    let text = &run.output;
    let kind = if m.node.is_match(text) || run.exit_code == Some(127) {
        "nodeMissing"
    } else if m.permission.is_match(text) {
        "permission"
    } else if m.busy.is_match(text) {
        "filesInUse"
    } else if m.network.is_match(text) {
        "network"
    } else {
        "exitCode"
    };
    Some(Failure { exit_code: run.exit_code, detail: tail(text), ..with(kind) })
}

/// Hidden, stdin closed, the login shell's PATH with the
/// published toolchains after it.
fn run(exe: &Path, args: &[&str], timeout: Duration) -> Run {
    let mut command = Command::new(exe);
    command.args(args).env("PATH", crate::worktree_setup::shell_path());
    let Outcome { exit_code, output, timed_out } = run_bounded(command, Some(timeout));
    // A spawn failure has no exit code and carries its error as the output.
    let start_error = (exit_code.is_none() && !timed_out).then(|| output.clone());
    let output = markers().ansi.replace_all(&output, "").replace('\r', "");
    Run { exit_code, output, timed_out, start_error }
}

/// The CLIs with an update command of their own. Slate has none.
const UPDATED: [&str; 4] = ["claude", "codex", "grok", "antigravity"];

/// The update phases' wire names.
#[derive(Clone, Debug, Default)]
pub struct Status {
    pub phase: &'static str,
    pub version: Option<CliVersion>,
    pub latest: Option<CliVersion>,
    pub checked_at_ms: Option<i64>,
    pub updated_from: Option<CliVersion>,
    pub failure: Option<Failure>,
}

impl Status {
    fn json(&self, id: &str) -> Value {
        let mut out = Map::new();
        out.insert("providerId".into(), id.into());
        out.insert("phase".into(), (if self.phase.is_empty() { "idle" } else { self.phase }).into());
        if let Some(v) = &self.version {
            out.insert("version".into(), v.to_string().into());
        }
        if let Some(v) = &self.latest {
            out.insert("latest".into(), v.to_string().into());
        }
        if let Some(at) = self.checked_at_ms {
            out.insert("checkedAtMs".into(), at.into());
        }
        if let Some(v) = &self.updated_from {
            out.insert("updatedFrom".into(), v.to_string().into());
        }
        if let Some(f) = &self.failure {
            out.insert("failure".into(), f.json());
        }
        Value::Object(out)
    }
}

/// What the engine tells the updater about its chats of one CLI.
pub trait Host: Send + Sync {
    /// Whether a chat of [provider] is on a turn.
    fn busy(&self, provider: &str) -> bool;
    /// Whether a chat of [provider] runs at all.
    fn live(&self, provider: &str) -> bool;
    /// [provider] was updated: its idle chats restart on the new one.
    fn updated(&self, provider: &str);
}

/// No `available` means only the CLI's own update can tell.
struct Latest {
    latest: Option<CliVersion>,
    available: Option<bool>,
    failure: Option<Failure>,
}

impl Latest {
    fn unknown() -> Self {
        Latest { latest: None, available: None, failure: None }
    }
}

/// `grok update --check --json`, or its plain line.
fn parse_grok_check(output: &str, current: &CliVersion) -> Latest {
    if let (Some(start), Some(end)) = (output.find('{'), output.rfind('}')) {
        if end > start {
            if let Ok(Value::Object(json)) = serde_json::from_str::<Value>(&output[start..=end]) {
                if let Some(error) = json.get("error").and_then(Value::as_str).filter(|e| !e.trim().is_empty()) {
                    let kind = if markers().network.is_match(error) { "network" } else { "exitCode" };
                    return Latest {
                        latest: None,
                        available: None,
                        failure: Some(Failure {
                            kind,
                            exit_code: None,
                            detail: Some(error.to_string()),
                            command: Some("grok update --check".into()),
                        }),
                    };
                }
                let latest = json.get("latestVersion").map(|v| match v {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                });
                let latest = latest.as_deref().and_then(CliVersion::parse);
                let available = json.get("updateAvailable").and_then(Value::as_bool).or_else(|| latest.as_ref().map(|l| l > current));
                return Latest { latest, available, failure: None };
            }
        }
    }
    let arrow = regex::Regex::new(r"->\s*(\S+)").unwrap();
    if let Some(latest) = arrow.captures(output).and_then(|c| CliVersion::parse(&c[1])) {
        let available = Some(&latest > current);
        return Latest { latest: Some(latest), available, failure: None };
    }
    if marker("up to date|latest version").is_match(output) {
        return Latest { latest: None, available: Some(false), failure: None };
    }
    Latest::unknown()
}

/// The `brew` of the prefix a CLI lives in,
/// and its cask or formula name.
fn homebrew(exe: &Path) -> Option<(PathBuf, Vec<String>)> {
    if cfg!(windows) {
        return None;
    }
    let real = std::fs::canonicalize(exe).ok()?;
    let parts: Vec<_> = real.components().collect();
    for i in 1..parts.len().saturating_sub(1) {
        let name = parts[i].as_os_str().to_string_lossy();
        let cask = name == "Caskroom";
        if !cask && name != "Cellar" {
            continue;
        }
        let prefix: PathBuf = parts[..i].iter().collect();
        let brew = prefix.join("bin").join("brew");
        if !brew.is_file() {
            return None;
        }
        let token = parts[i + 1].as_os_str().to_string_lossy().into_owned();
        let mut args = vec!["upgrade".to_string()];
        if cask {
            args.push("--cask".into());
        }
        args.push(token);
        return Some((brew, args));
    }
    None
}

/// Whether the codex at [exe] is an npm (or pnpm, bun) global install.
fn npm_codex(exe: &Path) -> bool {
    let marker = Path::new("node_modules").join("@openai").join("codex");
    let real = std::fs::canonicalize(exe).unwrap_or_else(|_| exe.to_path_buf());
    if real.to_string_lossy().contains(&*marker.to_string_lossy()) {
        return true;
    }
    exe.parent().is_some_and(|dir| dir.join(&marker).is_dir())
}

fn on_shell_path(tool: &str) -> Option<PathBuf> {
    let names: Vec<String> =
        if cfg!(windows) { [".exe", ".cmd", ".bat", ""].iter().map(|e| format!("{tool}{e}")).collect() } else { vec![tool.into()] };
    std::env::split_paths(shell_path()).find_map(|dir| names.iter().map(|n| dir.join(n)).find(|p| p.is_file()))
}

/// The npm beside the node PATH finds, so it installs where that node runs.
fn npm_beside_node() -> Option<PathBuf> {
    if let Some(node) = on_shell_path("node") {
        let names: &[&str] = if cfg!(windows) { &["npm.cmd", "npm"] } else { &["npm"] };
        if let Some(npm) = node.parent().and_then(|dir| names.iter().map(|n| dir.join(n)).find(|p| p.is_file())) {
            return Some(npm);
        }
    }
    on_shell_path("npm")
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn file_name(exe: &Path) -> String {
    exe.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

pub struct Updater {
    data_root: PathBuf,
    host: Arc<dyn Host>,
    statuses: Mutex<HashMap<String, Status>>,
    /// Each CLI's next automatic check, as [SCHEDULE_FILE] keeps it.
    schedule: Mutex<HashMap<String, Due>>,
    in_flight: Mutex<HashSet<String>>,
    /// The CLIs whose update command is running now.
    replacing: Mutex<HashSet<String>>,
    /// Updates waiting for idle; true when the operator asked for it.
    waiting: Mutex<HashMap<String, bool>>,
    was_enabled: AtomicBool,
    /// Bumped on every status change, so a poller knows to redraw.
    revision: std::sync::atomic::AtomicU64,
}

fn resolve(id: &str) -> Option<PathBuf> {
    crate::providers::get(id).and_then(|p| p.resolve())
}

impl Updater {
    /// A CLI is being updated, which an upgrade (upg1) waits for.
    pub fn busy(&self) -> bool {
        !self.in_flight.locked().is_empty()
    }

    /// [id]'s files are being replaced: a new chat of it waits to start.
    pub fn replacing(&self, id: &str) -> bool {
        self.replacing.locked().contains(id)
    }

    pub fn new(data_root: PathBuf, host: Arc<dyn Host>) -> Arc<Self> {
        Arc::new(Updater {
            schedule: Mutex::new(read_schedule(&data_root)),
            data_root,
            host,
            statuses: Mutex::default(),
            in_flight: Mutex::default(),
            replacing: Mutex::default(),
            waiting: Mutex::default(),
            was_enabled: AtomicBool::new(true),
            revision: Default::default(),
        })
    }

    /// The operator's switch: `agentCliAutoUpdate != false`.
    pub fn enabled(&self) -> bool {
        crate::settings::agent_cli_auto_update(&self.data_root)
    }

    /// Checks after [FIRST_DELAY], then wakes every [IDLE_RETRY] to run what
    /// is due and retry what waits for idle.
    pub fn start(self: &Arc<Self>) {
        let me = self.clone();
        std::thread::Builder::new()
            .name("cli-updater".into())
            .spawn(move || {
                std::thread::sleep(FIRST_DELAY);
                loop {
                    me.tick();
                    me.retry_waiting();
                    std::thread::sleep(IDLE_RETRY);
                }
            })
            .ok();
    }

    fn status_of(&self, id: &str) -> Status {
        self.statuses.locked().get(id).cloned().unwrap_or_default()
    }

    fn set(&self, id: &str, status: Status) {
        self.statuses.locked().insert(id.to_string(), status);
        self.revision.fetch_add(1, Ordering::Relaxed);
    }

    /// The `cliUpdates` reply.
    pub fn reply(&self) -> Value {
        let statuses = self.statuses.locked();
        let list: Vec<Value> = UPDATED.iter().map(|id| statuses.get(*id).cloned().unwrap_or_default().json(id)).collect();
        json!({
            "type": "cliUpdates",
            "enabled": self.enabled(),
            "waitsForClosedSessions": cfg!(windows),
            "revision": self.revision.load(Ordering::Relaxed),
            "statuses": list,
        })
    }

    /// `tick`: every automatic check that is due, while the switch is on.
    fn tick(self: &Arc<Self>) {
        let enabled = self.enabled();
        if self.was_enabled.swap(enabled, Ordering::Relaxed) && !enabled {
            // An automatic update still waiting must not fire once the switch is off.
            let mut waiting = self.waiting.locked();
            waiting.retain(|_, manual| *manual);
            let mut statuses = self.statuses.locked();
            for (id, status) in statuses.iter_mut() {
                if status.phase == "waitingForIdle" && !waiting.contains_key(id) {
                    status.phase = "idle";
                }
            }
            self.revision.fetch_add(1, Ordering::Relaxed);
        }
        if !enabled {
            return;
        }
        let now = now_ms();
        let due: Vec<&str> = UPDATED.iter().copied().filter(|id| self.schedule.locked().get(*id).is_none_or(|due| due.next_ms <= now)).collect();
        std::thread::scope(|scope| {
            for id in due {
                scope.spawn(move || self.check_and_update(id, false));
            }
        });
    }

    /// "Update now": checks and updates [id], waiting for its chats to go idle.
    pub fn update_now(self: &Arc<Self>, id: &str) {
        if !UPDATED.contains(&id) {
            return;
        }
        let (me, id) = (self.clone(), id.to_string());
        std::thread::spawn(move || me.check_and_update(&id, true));
    }

    fn can_update_now(&self, id: &str) -> bool {
        !self.host.busy(id) && !(cfg!(windows) && self.host.live(id))
    }

    /// A turn ending lets a waiting update through, each on its own thread
    /// so a slow install holds up neither the others nor the clock.
    fn retry_waiting(self: &Arc<Self>) {
        let ids: Vec<String> = self.waiting.locked().keys().cloned().collect();
        for id in ids {
            if !self.can_update_now(&id) || !self.in_flight.locked().insert(id.clone()) {
                continue;
            }
            self.waiting.locked().remove(&id);
            let me = self.clone();
            std::thread::spawn(move || {
                me.install(&id);
                me.reschedule(&id);
                me.in_flight.locked().remove(&id);
            });
        }
    }

    fn check_and_update(self: &Arc<Self>, id: &str, manual: bool) {
        if !self.in_flight.locked().insert(id.to_string()) {
            return;
        }
        if !manual {
            // Put off at once, so the next tick does not start it again meanwhile.
            self.schedule.locked().entry(id.to_string()).or_default().next_ms = now_ms() + CHECK_INTERVAL.as_millis() as i64;
        }
        self.checked(id, manual);
        self.reschedule(id);
        self.in_flight.locked().remove(id);
    }

    /// The next automatic check after an attempt, by how it ended; kept on disk.
    fn reschedule(&self, id: &str) {
        let status = self.status_of(id);
        let mut schedule = self.schedule.locked();
        let due = schedule.get(id).copied().unwrap_or_default();
        schedule.insert(id.to_string(), next_due(due, &status, now_ms()));
        write_schedule(&self.data_root, &schedule);
    }

    fn checked(self: &Arc<Self>, id: &str, manual: bool) {
        let Some(exe) = resolve(id) else {
            return self.set(id, Status { phase: "notInstalled", ..Default::default() });
        };
        self.set(id, Status { phase: "checking", failure: None, ..self.status_of(id) });
        let (version, version_failure) = read_version(&exe);
        let Some(version) = version else {
            return self.fail(id, None, version_failure);
        };
        let check = check_latest(id, &exe, &version);
        let checked = Status { version: Some(version), latest: check.latest.clone(), checked_at_ms: Some(now_ms()), ..self.status_of(id) };
        if let Some(failure) = check.failure {
            return self.set(id, Status { phase: "failed", failure: Some(failure), ..checked });
        }
        if check.available == Some(false) {
            return self.set(id, Status { phase: "upToDate", ..checked });
        }
        if !self.can_update_now(id) {
            self.set(id, Status { phase: "waitingForIdle", ..checked });
            let mut waiting = self.waiting.locked();
            let asked = manual || waiting.get(id).copied().unwrap_or(false);
            waiting.insert(id.to_string(), asked);
            return;
        }
        self.statuses.locked().insert(id.to_string(), checked);
        self.waiting.locked().remove(id);
        self.install(id);
    }

    fn install(self: &Arc<Self>, id: &str) {
        let before = self.status_of(id);
        let Some(exe) = resolve(id) else {
            return self.set(id, Status { phase: "notInstalled", ..Default::default() });
        };
        let known_newer = before.latest.is_some();
        let phase = if known_newer { "updating" } else { "checking" };
        self.set(id, Status { phase, failure: None, ..before.clone() });
        self.replacing.locked().insert(id.to_string());
        let failed = run_update(id, &exe);
        let exe = resolve(id).unwrap_or(exe);
        let (after, version_failure) = read_version(&exe);
        // An update that left the CLI unable to start, failed or not: npm Codex
        // goes back to what worked, before a chat may start it again.
        let restored = match (&after, &before.version) {
            (None, Some(old)) if id == "codex" && codex_roll_back(&exe, old) => Some(old.clone()),
            _ => None,
        };
        self.replacing.locked().remove(id);
        let noted = |f: Failure| match &restored {
            Some(old) => Failure { detail: Some(format!("{} Put {old} back.", f.detail.as_deref().unwrap_or_default()).trim().to_string()), ..f },
            None => f,
        };
        if let Some(failure) = failed {
            return self.fail(id, before.version.clone(), Some(noted(failure)));
        }
        let Some(after) = after else {
            return self.fail(id, before.version.clone(), Some(noted(version_failure.unwrap_or_else(|| Failure::new("versionUnreadable")))));
        };
        let now = Some(now_ms());
        match &before.version {
            Some(old) if after <= *old => {
                if known_newer {
                    let f = Failure { detail: Some(after.to_string()), ..Failure::new("versionUnchanged") };
                    return self.fail(id, Some(after), Some(f));
                }
                self.set(id, Status { phase: "upToDate", version: Some(after), checked_at_ms: now, ..before });
            }
            old => {
                let updated_from = old.clone();
                self.set(id, Status { phase: "updated", version: Some(after), updated_from, checked_at_ms: now, latest: None, ..before });
                self.host.updated(id);
            }
        }
    }

    fn fail(&self, id: &str, version: Option<CliVersion>, failure: Option<Failure>) {
        let failure = failure.unwrap_or_else(|| Failure::new("versionUnreadable"));
        let status = Status { phase: "failed", version, checked_at_ms: Some(now_ms()), failure: Some(failure), ..self.status_of(id) };
        self.set(id, status);
    }
}

fn read_version(exe: &Path) -> (Option<CliVersion>, Option<Failure>) {
    let r = run(exe, &["--version"], VERSION_TIMEOUT);
    let failure = classify(&r, &format!("{} --version", file_name(exe)));
    let version = if r.ok() { CliVersion::parse(&r.output) } else { None };
    let failure = failure.or_else(|| version.is_none().then(|| Failure { detail: tail(&r.output), ..Failure::new("versionUnreadable") }));
    (version, failure)
}

fn check_latest(id: &str, exe: &Path, current: &CliVersion) -> Latest {
    match id {
        "grok" => {
            let r = run(exe, &["update", "--check", "--json"], CHECK_TIMEOUT);
            if let Some(failure) = classify(&r, "grok update --check") {
                return Latest { failure: Some(failure), ..Latest::unknown() };
            }
            parse_grok_check(&r.output, current)
        }
        "codex" => {
            // A brew or standalone install: `codex update` checks for itself.
            let Some(npm) = npm_codex(exe).then(npm_beside_node).flatten() else {
                return Latest::unknown();
            };
            let r = run(&npm, &["view", "@openai/codex", "version"], CHECK_TIMEOUT);
            if let Some(failure) = classify(&r, "npm view @openai/codex version") {
                return Latest { failure: Some(failure), ..Latest::unknown() };
            }
            match CliVersion::parse(&r.output) {
                // A release whose build for this machine is not on npm yet installs without
                // its binary, so it waits until it is.
                Some(latest) if &latest > current => match codex_build_published(&npm, &latest) {
                    Ok(true) => Latest { available: Some(true), latest: Some(latest), failure: None },
                    Ok(false) => Latest { available: Some(false), latest: None, failure: None },
                    Err(failure) => Latest { failure: Some(failure), ..Latest::unknown() },
                },
                Some(latest) => Latest { available: Some(&latest > current), latest: Some(latest), failure: None },
                None => Latest::unknown(),
            }
        }
        // Claude and Antigravity have no check-only command; `claude update`
        // and `agy update` check for themselves.
        _ => Latest::unknown(),
    }
}

/// The npm version suffix of this machine's Codex build, as the package's
/// optional dependencies name it: `darwin-arm64`, `linux-x64`, `win32-x64`.
fn codex_platform() -> Option<String> {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => "win32",
        _ => return None,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return None,
    };
    Some(format!("{os}-{arch}"))
}

/// Whether npm has Codex [version]'s build for this machine: false only on
/// npm's 404, so a failed read retries rather than passing for "not yet".
/// A platform with no build name counts as there, so it still updates.
fn codex_build_published(npm: &Path, version: &CliVersion) -> Result<bool, Failure> {
    let Some(platform) = codex_platform() else { return Ok(true) };
    let package = format!("@openai/codex@{version}-{platform}");
    let r = run(npm, &["view", &package, "version"], CHECK_TIMEOUT);
    if !r.ok() && r.output.contains("E404") {
        return Ok(false);
    }
    classify(&r, &format!("npm view {package} version")).map_or(Ok(true), Err)
}

/// Puts npm Codex [old] back after an update left a CLI that cannot say its
/// version. True when the old one answers again.
fn codex_roll_back(exe: &Path, old: &CliVersion) -> bool {
    let Some(npm) = npm_codex(exe).then(npm_beside_node).flatten() else { return false };
    run(&npm, &["install", "-g", &format!("@openai/codex@{old}")], UPDATE_TIMEOUT).ok() && read_version(exe).0.as_ref() == Some(old)
}

/// Homebrew's upgrade for a brew install, else the CLI's own
/// updater; codex falls back to npm when its own update fails to run.
fn run_update(id: &str, exe: &Path) -> Option<Failure> {
    if let Some((brew, args)) = homebrew(exe) {
        let shown = format!("brew {}", args.join(" "));
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        return classify(&run(&brew, &args, UPDATE_TIMEOUT), &shown);
    }
    let binary = crate::providers::get(id).map(|p| p.binary).unwrap_or(id);
    let own = classify(&run(exe, &["update"], UPDATE_TIMEOUT), &format!("{binary} update"));
    if id != "codex" {
        return own;
    }
    let own = own?;
    let npm = npm_codex(exe).then(npm_beside_node).flatten();
    match npm {
        Some(npm) if matches!(own.kind, "exitCode" | "startFailed") => {
            classify(&run(&npm, &["install", "-g", "@openai/codex@latest"], UPDATE_TIMEOUT), "npm install -g @openai/codex@latest")
        }
        _ => Some(own),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(text: &str) -> CliVersion {
        CliVersion::parse(text).unwrap()
    }

    #[test]
    fn versions_parse_and_order_as_the_app_does() {
        assert_eq!(v("2.1.323 (Claude Code)").to_string(), "2.1.323");
        assert_eq!(v("codex-cli 0.169.0").to_string(), "0.169.0");
        assert_eq!(v("grok 1.0.62 (abc) [stable]").to_string(), "1.0.62");
        assert_eq!(v("1.5.20").to_string(), "1.5.20");
        assert!(CliVersion::parse("a1.2.3").is_none());
        assert!(v("1.2.3") > v("1.2.3-alpha.2"));
        assert!(v("1.2.3-alpha.10") > v("1.2.3-alpha.2"));
        assert!(v("1.10.0") > v("1.9.9"));
    }

    #[test]
    fn grok_check_reads_json_and_text() {
        let current = v("1.0.62");
        let json = parse_grok_check(r#"{"latestVersion":"1.0.77","updateAvailable":true}"#, &current);
        assert_eq!(json.latest.unwrap().to_string(), "1.0.77");
        assert_eq!(json.available, Some(true));
        let text = parse_grok_check("available: 1.0.62 -> 1.0.77", &current);
        assert_eq!(text.available, Some(true));
        assert_eq!(parse_grok_check("You are up to date", &current).available, Some(false));
        assert!(parse_grok_check(r#"{"error":"getaddrinfo ENOTFOUND"}"#, &current).failure.is_some_and(|f| f.kind == "network"));
    }

    fn failed(kind: &'static str) -> Status {
        Status { phase: "failed", failure: Some(Failure::new(kind)), ..Status::default() }
    }

    #[test]
    fn a_transient_failure_backs_off_and_anything_else_waits_a_day() {
        let (day, first) = (CHECK_INTERVAL.as_millis() as i64, RETRY_FIRST.as_millis() as i64);
        let once = next_due(Due::default(), &failed("network"), 0);
        assert_eq!(once, Due { next_ms: first, misses: 1 });
        let twice = next_due(once, &failed("timedOut"), 0);
        assert_eq!(twice, Due { next_ms: 2 * first, misses: 2 });
        let many = (0..20).fold(Due::default(), |d, _| next_due(d, &failed("filesInUse"), 0));
        assert_eq!(many.next_ms, day, "never longer than the daily check");
        assert_eq!(next_due(many, &Status { phase: "upToDate", ..Status::default() }, 0), Due { next_ms: day, misses: 0 });
        assert_eq!(next_due(Due::default(), &failed("permission"), 0).next_ms, day, "retrying sooner would not help");
        assert_eq!(next_due(Due::default(), &Status { phase: "notInstalled", ..Status::default() }, 0).next_ms, first);
    }

    #[test]
    fn codex_builds_are_named_as_npm_names_them() {
        let platform = codex_platform();
        if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
            assert_eq!(platform.as_deref(), Some("darwin-arm64"));
        }
        if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
            assert_eq!(platform.as_deref(), Some("linux-x64"));
        }
        assert_eq!(format!("@openai/codex@{}-darwin-arm64", v("0.177.0")), "@openai/codex@0.177.0-darwin-arm64");
    }

    #[cfg(unix)]
    #[test]
    fn only_npms_404_reads_as_a_build_not_published_yet() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!("cs-codex-build-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let npm = dir.join("npm");
        let says = |script: &str| {
            std::fs::write(&npm, format!("#!/bin/sh\n{script}\n")).unwrap();
            std::fs::set_permissions(&npm, std::fs::Permissions::from_mode(0o755)).unwrap();
            codex_build_published(&npm, &v("0.177.0"))
        };
        assert!(matches!(says("echo 0.177.0-darwin-arm64"), Ok(true)));
        assert!(matches!(says("echo 'npm error code E404' >&2; exit 1"), Ok(false)));
        assert!(says("echo 'npm error code ETIMEDOUT' >&2; exit 1").is_err(), "a failed read is not a missing build");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_schedule_survives_a_restart() {
        let root = std::env::temp_dir().join(format!("cs-cli-updates-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        assert!(read_schedule(&root).is_empty());
        let kept = HashMap::from([("claude".to_string(), Due { next_ms: 1_700_000_000_000, misses: 2 })]);
        write_schedule(&root, &kept);
        assert_eq!(read_schedule(&root), kept);
        std::fs::write(root.join(SCHEDULE_FILE), "not json").unwrap();
        assert!(read_schedule(&root).is_empty(), "a damaged file checks everything again");
        let _ = std::fs::remove_dir_all(&root);
    }
}
