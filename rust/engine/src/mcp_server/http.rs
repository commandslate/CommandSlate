// `cs-engine mcp --serve-http --data-root <dir> --version <v>`: the shared
// host. MCP streamable HTTP on
// loopback, stateless (no `Mcp-Session-Id`, so a restarted host is the same
// host to every CLI), one bearer token per pane. A token names a record in
// `<data>/workspace-mcp/sessions/<sha256(token)>.json` that the engine writes
// (`chat_mcp::register`); each request runs as that pane, on a thread of its
// own, so a slow tool in one pane never holds up another's call. The
// endpoint file and `/health` are what `mcp_host.rs` watches.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::context::Ctx;

/// A request body larger than this is refused; a tool call is a few KB.
const MAX_BODY: usize = 8 * 1024 * 1024;

/// How long a host with no registered pane and no traffic stays up.
const IDLE_EXIT: Duration = Duration::from_secs(30 * 60);

struct Host {
    registry: PathBuf,
    version: String,
    last_request: Mutex<Instant>,
    /// Token id to the record it was read as and the pane's context, so what
    /// a session caches outlives a single call.
    sessions: Mutex<HashMap<String, (String, Arc<Ctx>)>>,
}

fn sha256_hex(text: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, text.as_bytes()).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

fn endpoint_file(registry: &Path, version: &str) -> PathBuf {
    let safe: String = version.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' }).collect();
    registry.join(format!("host-{safe}.json"))
}

/// (port, pid).
fn read_endpoint(registry: &Path, version: &str) -> Option<(u16, i64)> {
    let json: Value = serde_json::from_str(&std::fs::read_to_string(endpoint_file(registry, version)).ok()?).ok()?;
    let port = json.get("port")?.as_i64().filter(|p| (1..=65535).contains(p))?;
    let pid = json.get("pid")?.as_i64()?;
    json.get("version")?.as_str()?;
    Some((port as u16, pid))
}

fn write_endpoint(registry: &Path, version: &str, port: u16) -> std::io::Result<()> {
    std::fs::create_dir_all(registry)?;
    let path = endpoint_file(registry, version);
    let temp = PathBuf::from(format!("{}.{}.tmp", path.display(), std::process::id()));
    let body = json!({"port": port, "pid": std::process::id(), "version": version});
    std::fs::write(&temp, crate::protocol::dart_json(&body))?;
    std::fs::rename(&temp, &path)
}

/// `GET /health` answers 200 with [version].
fn healthy(port: u16, version: &str, timeout: Duration) -> bool {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let Ok(mut stream) = TcpStream::connect_timeout(&addr, timeout) else { return false };
    let _ = stream.set_read_timeout(Some(timeout));
    let _ = stream.set_write_timeout(Some(timeout));
    if stream.write_all(b"GET /health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n").is_err() {
        return false;
    }
    let mut raw = Vec::new();
    let _ = stream.read_to_end(&mut raw);
    let Some(split) = raw.windows(4).position(|w| w == b"\r\n\r\n") else { return false };
    let head = String::from_utf8_lossy(&raw[..split]).to_ascii_lowercase();
    if !head.starts_with("http/1.1 200") && !head.starts_with("http/1.0 200") {
        return false;
    }
    let body = &raw[split + 4..];
    let body = if head.contains("transfer-encoding: chunked") { dechunk(body).unwrap_or_default() } else { body.to_vec() };
    serde_json::from_slice::<Value>(&body).ok().is_some_and(|j| j.get("version").and_then(Value::as_str) == Some(version))
}

fn dechunk(mut data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let eol = data.windows(2).position(|w| w == b"\r\n")?;
        let size = usize::from_str_radix(String::from_utf8_lossy(&data[..eol]).split(';').next()?.trim(), 16).ok()?;
        data = &data[eol + 2..];
        if size == 0 {
            return Some(out);
        }
        out.extend_from_slice(data.get(..size)?);
        data = data.get(size + 2..)?;
    }
}

/// Whether a record still names [version]. Unreadable
/// answers yes, the safe direction.
fn has_sessions_for(registry: &Path, version: &str) -> bool {
    let entries = match std::fs::read_dir(registry.join("sessions")) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return false,
        Err(_) => return true,
    };
    entries.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "json")).any(|e| {
        std::fs::read_to_string(e.path())
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|json| record(&json))
            .is_some_and(|(_, _, host)| host == version)
    })
}

/// (environment, workingDirectory, hostVersion).
fn record(json: &Value) -> Option<(Map<String, Value>, String, String)> {
    let env = json.get("environment")?.as_object()?;
    if !env.values().all(Value::is_string) {
        return None;
    }
    let cwd = json.get("workingDirectory")?.as_str().filter(|c| !c.is_empty())?;
    let text = |key: &str| match json.get(key) {
        None | Some(Value::Null) => Some(String::new()),
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => None,
    };
    text("key")?;
    Some((env.clone(), cwd.to_string(), text("hostVersion")?))
}

impl Host {
    /// The pane [authorization] names, over the host's own
    /// environment as a stdio relay inherits the app's and adds the pane's.
    fn session_for(&self, authorization: Option<&str>) -> Option<Arc<Ctx>> {
        let auth = authorization?;
        let rest = auth.strip_prefix("Bearer")?;
        if !rest.starts_with(char::is_whitespace) {
            return None;
        }
        let token = rest.trim();
        if token.is_empty() || token.contains(char::is_whitespace) {
            return None;
        }
        let id = sha256_hex(token);
        let raw = std::fs::read_to_string(self.registry.join("sessions").join(format!("{id}.json"))).ok();
        let parsed = raw.as_ref().and_then(|r| serde_json::from_str::<Value>(r).ok());
        let mut sessions = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let Some((env, cwd, host)) = parsed.as_ref().and_then(record) else {
            sessions.remove(&id);
            return None;
        };
        let stamp = format!(
            "{cwd}\n{host}\n{}\n{}",
            crate::protocol::dart_json(&Value::Object(env.clone())),
            parsed.as_ref().and_then(|p| p.get("key")).map(crate::protocol::dart_json).unwrap_or_default()
        );
        if let Some((seen, ctx)) = sessions.get(&id) {
            if *seen == stamp {
                return Some(ctx.clone());
            }
        }
        let mut vars: HashMap<String, String> = std::env::vars().collect();
        for (k, v) in env {
            vars.insert(k, v.as_str().unwrap_or_default().to_string());
        }
        let ctx = Arc::new(Ctx::new(vars, cwd));
        sessions.insert(id, (stamp, ctx.clone()));
        Some(ctx)
    }
}

/// One parsed HTTP request.
struct Request {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Option<Vec<u8>>,
    close: bool,
}

/// Reads one request; None at the end of the connection. A body over
/// [MAX_BODY] comes back as `body: None`.
fn read_request(reader: &mut BufReader<TcpStream>) -> Option<Request> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        if !line.trim().is_empty() {
            break;
        }
    }
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let target = parts.next()?.to_string();
    let http10 = parts.next().is_some_and(|v| v.eq_ignore_ascii_case("HTTP/1.0"));
    let mut headers = HashMap::new();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h).ok()? == 0 {
            return None;
        }
        let h = h.trim_end_matches(['\r', '\n']);
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let path = target.split('?').next().unwrap_or_default().to_string();
    let connection = headers.get("connection").map(|c| c.to_ascii_lowercase()).unwrap_or_default();
    let close = connection.contains("close") || (http10 && !connection.contains("keep-alive"));
    let chunked = headers.get("transfer-encoding").is_some_and(|t| t.to_ascii_lowercase().contains("chunked"));
    let body = if chunked {
        let mut out = Vec::new();
        loop {
            let mut size = String::new();
            reader.read_line(&mut size).ok()?;
            let n = usize::from_str_radix(size.split(';').next()?.trim(), 16).ok()?;
            if n == 0 {
                let mut end = String::new();
                while reader.read_line(&mut end).ok()? > 2 {
                    end.clear();
                }
                break;
            }
            if out.len() + n > MAX_BODY {
                return Some(Request { method, path, headers, body: None, close: true });
            }
            let mut chunk = vec![0; n + 2];
            reader.read_exact(&mut chunk).ok()?;
            out.extend_from_slice(&chunk[..n]);
        }
        Some(out)
    } else {
        let n: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        if n > MAX_BODY {
            return Some(Request { method, path, headers, body: None, close: true });
        }
        let mut body = vec![0; n];
        reader.read_exact(&mut body).ok()?;
        Some(body)
    };
    Some(Request { method, path, headers, body, close })
}

fn reason(code: u16) -> &'static str {
    match code {
        200 => "OK",
        202 => "Accepted",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        413 => "Request Entity Too Large",
        _ => "Internal Server Error",
    }
}

fn respond(stream: &mut TcpStream, code: u16, extra: &[(&str, &str)], body: Option<&Value>, close: bool) -> bool {
    let body = body.map(|b| serde_json::to_string(b).unwrap_or_default());
    let mut head = format!("HTTP/1.1 {code} {}\r\n", reason(code));
    if body.is_some() {
        head.push_str("content-type: application/json; charset=utf-8\r\n");
    }
    for (k, v) in extra {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str(&format!("content-length: {}\r\n", body.as_ref().map_or(0, String::len)));
    if close {
        head.push_str("connection: close\r\n");
    }
    head.push_str("\r\n");
    let mut out = head.into_bytes();
    if let Some(body) = body {
        out.extend_from_slice(body.as_bytes());
    }
    stream.write_all(&out).and_then(|_| stream.flush()).is_ok()
}

fn loopback_origin(origin: &str) -> bool {
    let rest = origin.split_once("://").map_or(origin, |(_, r)| r);
    let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let authority = authority.rsplit_once('@').map_or(authority, |(_, a)| a);
    let host = if authority.starts_with('[') {
        authority.split(']').next().map(|h| format!("{h}]")).unwrap_or_default()
    } else {
        authority.split(':').next().unwrap_or_default().to_string()
    };
    let host = host.to_ascii_lowercase();
    matches!(host.as_str(), "localhost" | "127.0.0.1" | "[::1]" | "::1")
}

/// Serves one request: the status, extra headers and body.
fn answer(host: &Host, req: &Request) -> (u16, Vec<(&'static str, &'static str)>, Option<Value>) {
    if req.path == "/health" && req.method == "GET" {
        return (200, vec![], Some(json!({"version": host.version, "pid": std::process::id()})));
    }
    if req.path != "/mcp" {
        return (404, vec![], None);
    }
    // A browser page may not drive a pane's tools (DNS rebinding).
    if req.headers.get("origin").is_some_and(|o| !loopback_origin(o)) {
        return (403, vec![], None);
    }
    let Some(ctx) = host.session_for(req.headers.get("authorization").map(String::as_str)) else {
        return (401, vec![("www-authenticate", "Bearer")], None);
    };
    *host.last_request.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    if req.method != "POST" {
        // Stateless: no server-initiated stream to open or session to end.
        return (405, vec![("allow", "POST")], None);
    }
    let Some(body) = &req.body else { return (413, vec![], None) };
    let Ok(decoded) = serde_json::from_str::<Value>(&String::from_utf8_lossy(body)) else {
        return (400, vec![], Some(json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "Parse error"}})));
    };
    let batch = decoded.is_array();
    let messages: Vec<Value> = match decoded {
        Value::Array(items) => items,
        other => vec![other],
    };
    let running: Vec<_> = messages
        .into_iter()
        .filter_map(|m| match m {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .map(|m| {
            let ctx = ctx.clone();
            std::thread::spawn(move || super::handle(&ctx, &m))
        })
        .collect();
    let replies: Vec<Value> = running.into_iter().filter_map(|t| t.join().ok().flatten()).collect();
    if replies.is_empty() {
        return (202, vec![], None);
    }
    let body = if batch { Value::Array(replies) } else { replies.into_iter().next().unwrap_or(Value::Null) };
    (200, vec![], Some(body))
}

fn connection(host: Arc<Host>, stream: TcpStream) {
    let Ok(read) = stream.try_clone() else { return };
    let mut reader = BufReader::new(read);
    let mut stream = stream;
    while let Some(req) = read_request(&mut reader) {
        let (code, extra, body) = answer(&host, &req);
        let close = req.close || req.body.is_none();
        if !respond(&mut stream, code, &extra, body.as_ref(), close) || close {
            break;
        }
    }
}

/// Binds [preferred] when free, else any port: a restarted host takes the
/// port its predecessor published, since the running CLIs hold that URL.
fn bind(preferred: Option<u16>) -> std::io::Result<TcpListener> {
    if let Some(port) = preferred {
        if let Ok(listener) = TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
            return Ok(listener);
        }
    }
    TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
}

/// Serves every registered pane until idle.
pub fn serve(args: &[String]) -> i32 {
    let (Some(data_root), Some(version)) = (super::arg_value(args, "--data-root"), super::arg_value(args, "--version")) else {
        eprintln!("--serve-http needs --data-root and --version");
        return 2;
    };
    let registry = Path::new(data_root).join("workspace-mcp");
    let existing = read_endpoint(&registry, version);
    if let Some((port, pid)) = existing {
        if pid != std::process::id() as i64 && healthy(port, version, Duration::from_secs(2)) {
            eprintln!("[workspace-mcp] a host for {version} already answers on {port}");
            return 0;
        }
    }
    let listener = match bind(existing.map(|(port, _)| port)) {
        Ok(l) => l,
        Err(e) => {
            eprintln!("[workspace-mcp] could not listen: {e}");
            return 1;
        }
    };
    let Ok(port) = listener.local_addr().map(|a| a.port()) else { return 1 };
    if let Err(e) = write_endpoint(&registry, version, port) {
        eprintln!("[workspace-mcp] could not publish the endpoint: {e}");
        return 1;
    }
    let host = Arc::new(Host {
        registry: registry.clone(),
        version: version.to_string(),
        last_request: Mutex::new(Instant::now()),
        sessions: Mutex::new(HashMap::new()),
    });
    eprintln!("[workspace-mcp] board MCP host {version} listening on {port}");
    {
        let host = host.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(Duration::from_secs(60));
            let idle = host.last_request.lock().unwrap_or_else(|e| e.into_inner()).elapsed() >= IDLE_EXIT;
            if idle && !has_sessions_for(&host.registry, &host.version) {
                eprintln!("[workspace-mcp] no panes registered and no traffic; exiting");
                if read_endpoint(&host.registry, &host.version).is_some_and(|(p, _)| p == port) {
                    let _ = std::fs::remove_file(endpoint_file(&host.registry, &host.version));
                }
                std::process::exit(0);
            }
        });
    }
    for stream in listener.incoming().flatten() {
        let host = host.clone();
        std::thread::spawn(move || connection(host, stream));
    }
    0
}
