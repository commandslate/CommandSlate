// Where the engine listens and the token that lets a client in. Loopback
// TCP: any local process can reach the port, so every `hello` carries a
// 32-byte token from a 0600 file.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde_json::{json, Value};

/// The data root's override, shared with the app.
pub const DATA_DIR_ENV: &str = "COMMANDSLATE_DATA_DIR";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Endpoint {
    pub port: u16,
    pub token: String,
}

fn trimmed(root: &str) -> &str {
    root.trim_end_matches(['/', '\\'])
}

pub fn endpoint_path(root: &str) -> PathBuf {
    PathBuf::from(format!("{}/daemon.endpoint", trimmed(root)))
}

/// Pid and version for diagnostics; holds no secret.
pub fn info_path(root: &str) -> PathBuf {
    PathBuf::from(format!("{}/daemon.json", trimmed(root)))
}

pub fn new_token() -> String {
    let bytes: [u8; 32] = rand::random();
    base64::engine::general_purpose::URL_SAFE.encode(bytes)
}

/// Written then renamed. On POSIX the temp file is created 0600, so the token
/// is never readable by another user, not even before a chmod.
pub fn write_endpoint(root: &str, endpoint: &Endpoint) -> std::io::Result<()> {
    use std::io::Write;
    let path = endpoint_path(root);
    let temp = PathBuf::from(format!("{}.tmp", path.display()));
    let body = crate::protocol::dart_json(&json!({"port": endpoint.port, "token": endpoint.token}));
    // A leftover temp keeps the mode it was made with.
    let _ = fs::remove_file(&temp);
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(&temp)?.write_all(body.as_bytes())?;
    fs::rename(&temp, &path)
}

pub fn read_endpoint(root: &str) -> Option<Endpoint> {
    let raw = fs::read_to_string(endpoint_path(root)).ok()?;
    let value: Value = serde_json::from_str(&raw).ok()?;
    let port = value.get("port")?.as_i64()?;
    let token = value.get("token")?.as_str()?;
    if !(1..=65535).contains(&port) || token.is_empty() {
        return None;
    }
    Some(Endpoint { port: port as u16, token: token.to_string() })
}

pub fn remove_endpoint(root: &str) {
    let path = endpoint_path(root);
    for p in [path.clone(), PathBuf::from(format!("{}.tmp", path.display()))] {
        let _ = fs::remove_file(p);
    }
}

/// Removes the record only while it still names `endpoint`, so an engine that
/// lost a start race never hides the winner.
pub fn remove_endpoint_if_mine(root: &str, endpoint: &Endpoint) {
    if read_endpoint(root).is_some_and(|e| e.port == endpoint.port) {
        remove_endpoint(root);
    }
}

/// Constant-time comparison, for the token check.
pub fn secrets_match(a: &str, b: &str) -> bool {
    let (x, y) = (a.as_bytes(), b.as_bytes());
    let mut diff = x.len() ^ y.len();
    for (p, q) in x.iter().zip(y.iter()) {
        diff |= (p ^ q) as usize;
    }
    diff == 0
}

pub fn ensure_dir(root: &str) -> std::io::Result<()> {
    fs::create_dir_all(Path::new(root))
}
