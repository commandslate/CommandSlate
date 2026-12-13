// Keeps the shared workspace MCP host up:
// starts it detached for a build unless one answers, and restarts it while any
// pane record names that build. The engine learns only the host's port, never
// a pane token.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};

use crate::sync::Locked;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

pub const START_BUDGET: Duration = Duration::from_secs(60);
pub const WATCH_INTERVAL: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HostEndpoint {
    pub port: u16,
    pub pid: i64,
    pub version: String,
}

#[derive(Clone)]
struct Launch {
    command: String,
    args: Vec<String>,
    environment: HashMap<String, String>,
}

pub struct McpHost {
    data_root: String,
    launches: Mutex<HashMap<String, Launch>>,
    /// One start at a time per build; a second ask waits and finds it.
    starting: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    watching: Mutex<bool>,
}

fn registry_dir(data_root: &str) -> PathBuf {
    Path::new(data_root).join("workspace-mcp")
}

/// `host-<version>.json`, the version reduced to safe characters.
pub fn endpoint_path(data_root: &str, version: &str) -> PathBuf {
    let safe: String = version.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' }).collect();
    registry_dir(data_root).join(format!("host-{safe}.json"))
}

pub fn read_endpoint(data_root: &str, version: &str) -> Option<HostEndpoint> {
    let raw = std::fs::read_to_string(endpoint_path(data_root, version)).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    let port = json.get("port")?.as_i64()?;
    let pid = json.get("pid")?.as_i64()?;
    let version = json.get("version")?.as_str()?;
    if !(1..=65535).contains(&port) {
        return None;
    }
    Some(HostEndpoint { port: port as u16, pid, version: version.to_string() })
}

/// Whether a pane record still names `version`'s host. Unreadable answers
/// yes, the safe direction.
pub fn has_sessions_for(data_root: &str, version: &str) -> bool {
    let dir = registry_dir(data_root).join("sessions");
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => return true,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(json) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        if record_host_version(&json) == Some(version) {
            return true;
        }
    }
    false
}

/// The `hostVersion` a pane record must have to be read.
fn record_host_version(json: &Value) -> Option<&str> {
    let env = json.get("environment")?.as_object()?;
    if !env.values().all(Value::is_string) {
        return None;
    }
    json.get("workingDirectory")?.as_str().filter(|cwd| !cwd.is_empty())?;
    if json.get("key").is_some_and(|k| !k.is_null() && !k.is_string()) {
        return None;
    }
    match json.get("hostVersion") {
        None | Some(Value::Null) => Some(""),
        Some(v) => v.as_str(),
    }
}

/// `GET /health` answers 200 with this build's version.
pub async fn healthy(endpoint: &HostEndpoint, timeout: Duration) -> bool {
    tokio::time::timeout(timeout, health_body(endpoint.port))
        .await
        .ok()
        .flatten()
        .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
        .is_some_and(|json| json.get("version").and_then(Value::as_str) == Some(&endpoint.version))
}

async fn health_body(port: u16) -> Option<Vec<u8>> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).await.ok()?;
    stream.write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").await.ok()?;
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).await.ok()?;
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    let body = &raw[split + 4..];
    if !head.starts_with("http/1.1 200") && !head.starts_with("http/1.0 200") {
        return None;
    }
    if head.contains("transfer-encoding: chunked") {
        return dechunk(body);
    }
    Some(body.to_vec())
}

fn dechunk(mut data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let eol = data.windows(2).position(|w| w == b"\r\n")?;
        let size_text = String::from_utf8_lossy(&data[..eol]);
        let size = usize::from_str_radix(size_text.split(';').next()?.trim(), 16).ok()?;
        data = &data[eol + 2..];
        if size == 0 {
            return Some(out);
        }
        if data.len() < size + 2 {
            return None;
        }
        out.extend_from_slice(&data[..size]);
        data = &data[size + 2..];
    }
}

fn log(message: impl AsRef<str>) {
    println!("[engine] {}", message.as_ref());
}

impl McpHost {
    pub fn new(data_root: String) -> Arc<McpHost> {
        Arc::new(McpHost { data_root, launches: Mutex::new(HashMap::new()), starting: Mutex::new(HashMap::new()), watching: Mutex::new(false) })
    }

    /// The host for `version`, started unless one answers; None when it
    /// would not start.
    pub async fn ensure(
        self: &Arc<Self>,
        version: &str,
        command: String,
        args: Vec<String>,
        environment: HashMap<String, String>,
    ) -> Option<HostEndpoint> {
        self.launches.locked().insert(version.to_string(), Launch { command, args, environment });
        self.watch();
        if let Some(existing) = read_endpoint(&self.data_root, version) {
            if healthy(&existing, Duration::from_secs(2)).await {
                return Some(existing);
            }
        }
        self.start(version).await
    }

    fn watch(self: &Arc<Self>) {
        let mut watching = self.watching.locked();
        if *watching {
            return;
        }
        *watching = true;
        let host = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(WATCH_INTERVAL).await;
                host.check().await;
            }
        });
    }

    async fn check(self: &Arc<Self>) {
        let versions: Vec<String> = self.launches.locked().keys().cloned().collect();
        for version in versions {
            if self.is_starting(&version) {
                continue;
            }
            if let Some(endpoint) = read_endpoint(&self.data_root, &version) {
                if healthy(&endpoint, Duration::from_secs(2)).await {
                    continue;
                }
            }
            if !has_sessions_for(&self.data_root, &version) {
                continue;
            }
            log(format!("board MCP host {version} is not answering - restarting it"));
            self.start(&version).await;
        }
    }

    fn gate(&self, version: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.starting.locked().entry(version.to_string()).or_default().clone()
    }

    fn is_starting(&self, version: &str) -> bool {
        self.starting.locked().get(version).is_some_and(|g| g.try_lock().is_err())
    }

    async fn start(self: &Arc<Self>, version: &str) -> Option<HostEndpoint> {
        let gate = self.gate(version);
        let was_starting = gate.try_lock().is_err();
        let _held = gate.lock().await;
        if was_starting {
            // Another ask started it while this one waited.
            if let Some(endpoint) = read_endpoint(&self.data_root, version) {
                if healthy(&endpoint, Duration::from_millis(500)).await {
                    return Some(endpoint);
                }
            }
        }
        self.spawn(version).await
    }

    async fn spawn(&self, version: &str) -> Option<HostEndpoint> {
        let launch = self.launches.locked().get(version).cloned()?;
        let mut cmd = Command::new(&launch.command);
        cmd.args(&launch.args)
            .args(["--serve-http", "--data-root", &self.data_root, "--version", version])
            .envs(&launch.environment)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        // Detached: it outlives the engine, so its panes keep their tools.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const DETACHED_PROCESS: u32 = 0x0000_0008;
            const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
            cmd.creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP);
        }
        match cmd.spawn() {
            Ok(mut child) => {
                // Reaped here, so an exited host leaves no zombie. A helper,
                // which an upgrade (upg1) hands on rather than waits for.
                let pid = child.id() as i64;
                crate::process::note_helper(pid);
                std::thread::spawn(move || {
                    let _ = child.wait();
                    crate::process::forget_helper(pid);
                });
            }
            Err(e) => {
                log(format!("board MCP host {version} did not start: {e}"));
                return None;
            }
        }
        let deadline = Instant::now() + START_BUDGET;
        while Instant::now() < deadline {
            if let Some(endpoint) = read_endpoint(&self.data_root, version) {
                if healthy(&endpoint, Duration::from_millis(500)).await {
                    log(format!("board MCP host {version} answering on {} (pid {})", endpoint.port, endpoint.pid));
                    return Some(endpoint);
                }
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        log(format!("board MCP host {version} never answered"));
        None
    }
}
