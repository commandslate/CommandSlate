// The outside MCP endpoint: MCP
// streamable HTTP on 127.0.0.1, run here while a client hosts it, since the
// desktop client's threads and the approval prompt are this engine's.
// Stateless (no `Mcp-Session-Id`). Each call runs as the agent its bearer
// token names, at that agent's level as `agents.json` holds it now, so a
// revoke or a level change holds from the next call.
//
// Sign-in is the MCP authorization flow: protected-resource and
// authorization-server metadata, dynamic client registration and PKCE (S256
// only). The authorize page asks the operator in the app and finishes when
// they answer. Separate from the per-pane workspace MCP host and its tokens.
//
// NEVER LOGGED: a token, a code, a verifier or a request body.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use chrono::{DateTime, Utc};
use futures_util::future::BoxFuture;
use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;

use crate::cli_host::Answer;
use crate::outside_agents as store;
use crate::sync::Locked;

/// Tried first, so the URL in another tool's config
/// survives a restart. Taken, the last published port is tried, then any.
pub const PORT: u16 = 47615;

const MCP_PATH: &str = "/mcp";

/// The name an agent's config gives this server.
const SERVER_NAME: &str = "commandslate";

/// A request body larger than this is refused.
const MAX_BODY: usize = 1024 * 1024;
const MAX_HEAD: usize = 64 * 1024;

/// How long a connection may sit with nothing read, so silent peers cannot
/// hold connections open.
const IDLE: Duration = Duration::from_secs(120);

/// How long an authorize page waits for the operator, and a code lives.
const APPROVAL_WINDOW: Duration = Duration::from_secs(10 * 60);
const CODE_LIFETIME: chrono::Duration = chrono::Duration::minutes(5);

/// Without a `timeout`, a wait answers within this: under the 60 s a client
/// gives a tool call by default.
const DEFAULT_WAIT: Duration = Duration::from_secs(50);
const MAX_WAIT: Duration = Duration::from_secs(10 * 60);

const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// What the operator is asked when an agent signs in for the first time.
#[derive(Debug, Clone)]
pub struct Ask {
    /// As the client named itself; shown, never trusted.
    pub client_name: String,
    /// Where the browser goes back to, e.g. `http://localhost:53123`.
    pub callback: String,
}

/// The level the operator picked (read, ask or full), or None for a refusal.
pub type Approve = Arc<dyn Fn(Ask) -> BoxFuture<'static, Option<&'static str>> + Send + Sync>;

/// Who is asking: an approved agent at its level now.
#[derive(Debug, Clone)]
pub struct Caller {
    /// The agent's id in `agents.json`: what its guardrails and the threads
    /// it started are kept under.
    pub id: String,
    pub name: String,
    pub level: &'static str,
}

/// Runs one verb (its `slatectl` command id) for a caller within a budget.
pub type Call = Arc<dyn Fn(Caller, &'static str, Map<String, Value>, Duration) -> BoxFuture<'static, Answer> + Send + Sync>;

/// The MCP tool, the `slatectl` command and whether it
/// changes a thread.
pub const VERBS: [(&str, &str, bool); 21] = [
    ("cs_capabilities", "thread.capabilities", false),
    ("cs_project_read", "project.show", false),
    ("cs_team_list", "team.list", false),
    ("cs_team_read", "team.show", false),
    ("cs_team_ask", "team.ask", true),
    ("cs_watch", "thread.watch", false),
    ("cs_thread_list", "thread.list", false),
    ("cs_thread_search", "thread.search", false),
    ("cs_thread_read", "thread.show", false),
    ("cs_thread_wait", "thread.wait", false),
    ("cs_group_read", "thread.group", false),
    ("cs_thread_start", "thread.start", true),
    ("cs_thread_send", "thread.send", true),
    ("cs_thread_stop", "thread.stop", true),
    ("cs_land_plan", "thread.land.plan", false),
    ("cs_land_read", "thread.land.show", false),
    ("cs_land_start", "thread.land", true),
    ("cs_land_answer", "thread.land.answer", true),
    ("cs_release_read", "thread.release.show", false),
    ("cs_request_open", "thread.request.open", true),
    ("cs_request_read", "thread.request.show", false),
];

/// Where the endpoint is published: `<data>/outside-agents/endpoint.json`.
pub fn endpoint_file(data_root: &Path) -> PathBuf {
    data_root.join("outside-agents").join("endpoint.json")
}

struct Pending {
    /// Set once the operator answers.
    redirect: Option<String>,
    expires: DateTime<Utc>,
}

struct Code {
    client_id: String,
    client_name: String,
    redirect_uri: String,
    challenge: String,
    level: &'static str,
    expires: DateTime<Utc>,
}

pub struct Endpoint {
    data_root: PathBuf,
    version: String,
    approve: Approve,
    call: Call,
    port: u16,
    pending: Mutex<HashMap<String, Pending>>,
    codes: Mutex<HashMap<String, Code>>,
    stopped: Notify,
}

impl Endpoint {
    /// Binds and publishes the endpoint. A failure to bind any port is the
    /// error; nothing is published then.
    pub async fn start(data_root: &Path, version: &str, approve: Approve, call: Call) -> io::Result<Arc<Endpoint>> {
        Self::start_at(data_root, version, approve, call, PORT).await
    }

    /// [start], trying [first] before the published port and any free one.
    async fn start_at(data_root: &Path, version: &str, approve: Approve, call: Call, first: u16) -> io::Result<Arc<Endpoint>> {
        let file = endpoint_file(data_root);
        let mut ports = vec![first];
        if let Some(published) = published_port(&file).filter(|p| *p != PORT) {
            ports.push(published);
        }
        ports.push(0);
        let mut bound = None;
        for port in ports {
            match TcpListener::bind(("127.0.0.1", port)).await {
                Ok(listener) => {
                    bound = Some(listener);
                    break;
                }
                Err(e) if port == 0 => return Err(e),
                Err(_) => {}
            }
        }
        let listener = bound.ok_or_else(|| io::Error::other("no port"))?;
        let port = listener.local_addr()?.port();
        let endpoint = Arc::new(Endpoint {
            data_root: data_root.to_path_buf(),
            version: version.to_string(),
            approve,
            call,
            port,
            pending: Mutex::new(HashMap::new()),
            codes: Mutex::new(HashMap::new()),
            stopped: Notify::new(),
        });
        let serving = endpoint.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else { continue };
                        let one = serving.clone();
                        tokio::spawn(async move { one.serve(stream).await });
                    }
                    _ = serving.stopped.notified() => break,
                }
            }
        });
        endpoint.publish();
        println!("[engine] outside MCP endpoint listening on {port}");
        Ok(endpoint)
    }

    pub fn port(&self) -> u16 {
        self.port
    }

    /// `http://127.0.0.1:<port>/mcp`.
    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}{MCP_PATH}", self.port)
    }

    /// Stops listening, and unpublishes the endpoint while the file is ours.
    pub fn stop(&self) {
        let file = endpoint_file(&self.data_root);
        if published_port(&file) == Some(self.port) {
            // Left behind, it names a closed port; the next start overwrites it.
            let _ = std::fs::remove_file(&file);
        }
        self.stopped.notify_one();
    }

    fn publish(&self) {
        let file = endpoint_file(&self.data_root);
        let body = json!({"url": self.url(), "port": self.port, "pid": std::process::id(), "version": self.version}).to_string();
        let temp = PathBuf::from(format!("{}.tmp", file.to_string_lossy()));
        let written = file
            .parent()
            .map_or(Ok(()), std::fs::create_dir_all)
            .and_then(|_| std::fs::write(&temp, body))
            .and_then(|_| std::fs::rename(&temp, &file));
        if let Err(e) = written {
            println!("[engine] could not publish the outside endpoint: {e}");
        }
    }

    // Routing

    async fn serve(self: Arc<Self>, mut stream: TcpStream) {
        let Ok(mut req) = read_head(&mut stream).await else {
            return status(&mut stream, 400).await;
        };
        // DNS rebinding: a page on another name may not reach this port.
        let Some(base) = self.base(req.header("host")) else {
            return status(&mut stream, 421).await;
        };
        if let Some(origin) = req.header("origin") {
            if !parse_url(origin).is_some_and(|u| is_loopback(&u.host)) {
                return status(&mut stream, 403).await;
            }
        }
        let path = req.path.clone();
        if path.starts_with("/.well-known/oauth-protected-resource") {
            let body = json!({
                "resource": format!("{base}{MCP_PATH}"),
                "authorization_servers": [base],
                "bearer_methods_supported": ["header"],
                "resource_name": "CommandSlate",
            });
            return send_json(&mut stream, 200, &body, &[]).await;
        }
        if path.starts_with("/.well-known/oauth-authorization-server") || path.starts_with("/.well-known/openid-configuration") {
            let body = json!({
                "issuer": base,
                "authorization_endpoint": format!("{base}/authorize"),
                "token_endpoint": format!("{base}/token"),
                "registration_endpoint": format!("{base}/register"),
                "response_types_supported": ["code"],
                "grant_types_supported": ["authorization_code"],
                "code_challenge_methods_supported": ["S256"],
                "token_endpoint_auth_methods_supported": ["none"],
            });
            return send_json(&mut stream, 200, &body, &[]).await;
        }
        match (req.method.as_str(), path.as_str()) {
            ("POST", "/register") => self.register(&mut stream, &mut req).await,
            ("GET", "/authorize") => self.authorize(&mut stream, &req).await,
            ("GET", "/authorize/poll") => self.poll(&mut stream, &req).await,
            ("POST", "/token") => self.token(&mut stream, &mut req).await,
            (_, MCP_PATH) => self.mcp(&mut stream, &mut req, &base).await,
            _ => status(&mut stream, 404).await,
        }
    }

    /// `http://<host>:<port>` as the client reached it, or None when the Host
    /// header is not a loopback name for this port.
    fn base(&self, host: Option<&str>) -> Option<String> {
        let url = parse_url(&format!("http://{}", host?))?;
        if !is_loopback(&url.host) || url.port.is_some_and(|p| p != self.port) {
            return None;
        }
        let shown = if url.host.contains(':') { format!("[{}]", url.host) } else { url.host };
        Some(format!("http://{shown}:{}", self.port))
    }

    // OAuth

    async fn register(&self, stream: &mut TcpStream, req: &mut Head) {
        // Too large reads as no body: refused below as invalid metadata.
        let body = read_body(stream, req).await.unwrap_or_default();
        let raw: Option<Value> = serde_json::from_slice(&body).ok();
        let Some(raw) = raw.as_ref().and_then(Value::as_object) else {
            return send_json(stream, 400, &oauth_error("invalid_client_metadata", None), &[]).await;
        };
        let uris = raw.get("redirect_uris").and_then(Value::as_array);
        let fine = uris.is_some_and(|u| !u.is_empty() && u.len() <= 8 && u.iter().all(|x| x.as_str().is_some_and(loopback_redirect)));
        if !fine {
            let why = "Only http redirects to this computer (localhost) are allowed.";
            return send_json(stream, 400, &oauth_error("invalid_redirect_uri", Some(why)), &[]).await;
        }
        let uris: Vec<String> = uris.into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
        let name = match raw.get("client_name") {
            Some(Value::String(s)) => s.clone(),
            None | Some(Value::Null) => String::new(),
            Some(other) => other.to_string(),
        };
        let (root, display) = (self.data_root.clone(), store::display_name(&name));
        let Ok(client) = tokio::task::spawn_blocking(move || store::register(&root, &display, uris)).await else {
            return status(stream, 500).await;
        };
        let body = json!({
            "client_id": client.id,
            "client_name": client.name,
            "redirect_uris": client.redirect_uris,
            "grant_types": ["authorization_code"],
            "response_types": ["code"],
            "token_endpoint_auth_method": "none",
            "client_id_issued_at": client.registered_at.timestamp(),
        });
        send_json(stream, 201, &body, &[]).await;
    }

    async fn authorize(self: &Arc<Self>, stream: &mut TcpStream, req: &Head) {
        let q = req.query();
        let get = |k: &str| q.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
        let redirect_uri = get("redirect_uri").unwrap_or_default();
        let (root, id) = (self.data_root.clone(), get("client_id").unwrap_or_default());
        let client = tokio::task::spawn_blocking(move || store::client(&root, &id)).await.ok().flatten();
        // An unknown client or redirect is never sent back anywhere.
        let Some(client) = client.filter(|c| redirect_matches(&redirect_uri, &c.redirect_uris)) else {
            let page = page("This sign-in link is not valid", "Start the sign-in again from the app that asked for it.", "", "");
            return send_page(stream, 400, &page, "").await;
        };
        let state = get("state");
        let back = {
            let (redirect_uri, state) = (redirect_uri.clone(), state.clone());
            move |params: &[(&str, &str)]| with_query(&redirect_uri, params, state.as_deref())
        };
        let challenge = get("code_challenge").unwrap_or_default();
        if get("response_type").as_deref() != Some("code")
            || get("code_challenge_method").as_deref() != Some("S256")
            || challenge.chars().count() < 43
        {
            let to = back(&[("error", "invalid_request"), ("error_description", "PKCE with S256 is required.")]);
            return redirect(stream, &to).await;
        }
        self.sweep();
        let request = store::random_id(24);
        self.pending.locked().insert(
            request.clone(),
            Pending { redirect: None, expires: Utc::now() + chrono::Duration::from_std(APPROVAL_WINDOW).unwrap_or_default() },
        );
        let callback = parse_url(&redirect_uri).map(|u| u.origin()).unwrap_or_default();
        let ask = Ask { client_name: client.name.clone(), callback };
        let message =
            format!("{} wants to use your threads. Switch to CommandSlate and choose what it may do. This page finishes on its own.", client.name);
        let (me, request_id) = (self.clone(), request.clone());
        tokio::spawn(async move {
            let level = tokio::time::timeout(APPROVAL_WINDOW, (me.approve)(ask)).await.ok().flatten();
            let to = match level {
                None => back(&[("error", "access_denied"), ("error_description", "The operator did not allow it.")]),
                Some(level) => {
                    let code = store::random_id(32);
                    me.codes.locked().insert(
                        code.clone(),
                        Code {
                            client_id: client.id.clone(),
                            client_name: client.name.clone(),
                            redirect_uri: redirect_uri.clone(),
                            challenge,
                            level,
                            expires: Utc::now() + CODE_LIFETIME,
                        },
                    );
                    back(&[("code", &code)])
                }
            };
            if let Some(p) = me.pending.locked().get_mut(&request_id) {
                p.redirect = Some(to);
            }
        });
        let nonce = store::random_id(16);
        let script = format!(
            "<script nonce=\"{nonce}\">\n(function poll(){{fetch('/authorize/poll?request={}',{{cache:'no-store'}})\n.then(function(r){{return r.json()}}).then(function(j){{\nif(j.done){{document.getElementById('t').textContent='Done';document.getElementById('m').textContent='You can close this tab.';location.replace(j.redirect);}}\nelse{{setTimeout(poll,1000);}}}}).catch(function(){{setTimeout(poll,2000);}});}})();\n</script>",
            encode_component(&request)
        );
        let body = page("Approve in CommandSlate", &message, &script, &nonce);
        send_page(stream, 200, &body, &nonce).await;
    }

    async fn poll(&self, stream: &mut TcpStream, req: &Head) {
        let q = req.query();
        let id = q.iter().find(|(k, _)| k == "request").map(|(_, v)| v.clone()).unwrap_or_default();
        let answer = {
            let mut pending = self.pending.locked();
            match pending.get(&id).map(|p| p.redirect.clone()) {
                None => None,
                Some(None) => Some(None),
                Some(Some(to)) => {
                    pending.remove(&id);
                    Some(Some(to))
                }
            }
        };
        match answer {
            None => send_json(stream, 404, &json!({"done": false}), &[]).await,
            Some(None) => send_json(stream, 200, &json!({"done": false}), &[]).await,
            Some(Some(to)) => send_json(stream, 200, &json!({"done": true, "redirect": to}), &[]).await,
        }
    }

    async fn token(&self, stream: &mut TcpStream, req: &mut Head) {
        let body = read_body(stream, req).await.unwrap_or_default();
        let form = split_query(&String::from_utf8_lossy(&body));
        let get = |k: &str| form.iter().find(|(key, _)| key == k).map(|(_, v)| v.clone());
        if get("grant_type").as_deref() != Some("authorization_code") {
            return send_json(stream, 400, &oauth_error("unsupported_grant_type", None), &[]).await;
        }
        self.sweep();
        // Single use: a code is gone the moment it is presented, right or wrong.
        let code = self.codes.locked().remove(&get("code").unwrap_or_default());
        let verifier = get("code_verifier").unwrap_or_default();
        let Some(code) = code.filter(|c| {
            Some(&c.client_id) == get("client_id").as_ref()
                && Some(&c.redirect_uri) == get("redirect_uri").as_ref()
                && verifier.chars().count() >= 43
                && challenge_s256(&verifier) == c.challenge
        }) else {
            return send_json(stream, 400, &oauth_error("invalid_grant", None), &[]).await;
        };
        let root = self.data_root.clone();
        let minted = tokio::task::spawn_blocking(move || store::mint_sign_in(&root, &code.client_name, code.level, &code.client_id))
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
        let Ok(token) = minted else {
            return status(stream, 500).await;
        };
        let body = json!({"access_token": token, "token_type": "Bearer", "expires_in": store::SIGN_IN_LIFETIME.num_seconds()});
        send_json(stream, 200, &body, &[("cache-control", "no-store")]).await;
    }

    fn sweep(&self) {
        let now = Utc::now();
        self.pending.locked().retain(|_, p| now <= p.expires + chrono::Duration::minutes(1));
        self.codes.locked().retain(|_, c| now <= c.expires);
    }

    // MCP

    async fn mcp(&self, stream: &mut TcpStream, req: &mut Head, base: &str) {
        let token = bearer(req.header("authorization")).map(String::from);
        let root = self.data_root.clone();
        let agent = tokio::task::spawn_blocking(move || store::check(&root, token.as_deref())).await.ok().flatten();
        let Some(agent) = agent else {
            let challenge = format!("Bearer resource_metadata=\"{base}/.well-known/oauth-protected-resource\"");
            return respond(stream, 401, None, &[("www-authenticate", &challenge)]).await;
        };
        if req.method != "POST" {
            return respond(stream, 405, None, &[("allow", "POST")]).await;
        }
        let Some(body) = read_body(stream, req).await else {
            return status(stream, 413).await;
        };
        let Ok(decoded) = serde_json::from_str::<Value>(&String::from_utf8_lossy(&body)) else {
            return send_json(stream, 400, &rpc_error(Value::Null, -32700, "Parse error"), &[]).await;
        };
        let caller = Caller { id: agent.id, name: agent.name, level: agent.level };
        let batch = decoded.is_array();
        let messages: Vec<Value> = match decoded {
            Value::Array(all) => all,
            one => vec![one],
        };
        let replies: Vec<Value> =
            futures_util::future::join_all(messages.into_iter().filter_map(|m| m.as_object().cloned()).map(|m| self.dispatch(caller.clone(), m)))
                .await
                .into_iter()
                .flatten()
                .collect();
        match (replies.len(), batch) {
            (0, _) => status(stream, 202).await,
            (_, true) => send_json(stream, 200, &Value::Array(replies), &[]).await,
            _ => send_json(stream, 200, &replies[0], &[]).await,
        }
    }

    async fn dispatch(&self, caller: Caller, m: Map<String, Value>) -> Option<Value> {
        let id = m.get("id").filter(|v| !v.is_null())?.clone();
        let params = m.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
        let method = m.get("method").cloned().unwrap_or(Value::Null);
        Some(match method.as_str() {
            Some("initialize") => {
                let asked = params.get("protocolVersion").and_then(Value::as_str);
                let version = asked.filter(|v| PROTOCOL_VERSIONS.contains(v)).unwrap_or(PROTOCOL_VERSIONS[0]);
                rpc_result(
                    id,
                    json!({
                        "protocolVersion": version,
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": SERVER_NAME, "version": self.version},
                        "instructions": prompt("instructions"),
                    }),
                )
            }
            Some("ping") => rpc_result(id, json!({})),
            Some("tools/list") => rpc_result(id, json!({"tools": tool_schemas()})),
            Some("tools/call") => {
                let name = match params.get("name") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => other.to_string(),
                    None => "null".into(),
                };
                let Some((_, command, _)) = VERBS.iter().find(|(tool, _, _)| *tool == name) else {
                    return Some(rpc_error(id, -32602, &format!("Unknown tool: {name}")));
                };
                let args = params.get("arguments").and_then(Value::as_object).cloned().unwrap_or_default();
                let budget = args
                    .get("timeout")
                    .and_then(Value::as_f64)
                    .filter(|s| *s > 0.0)
                    .map_or(DEFAULT_WAIT, |s| Duration::from_secs(s.trunc() as u64))
                    .min(MAX_WAIT);
                let answer = (self.call)(caller, command, args, budget).await;
                let status = mcp_status(answer.status);
                // `status` is how the call went, always: a thread's own status
                // is `threadStatus` and a teammate's `teammateStatus`.
                let mut structured = answer.data;
                structured.insert("status".into(), json!(status));
                rpc_result(
                    id,
                    json!({
                        "content": [{"type": "text", "text": answer.text}],
                        "structuredContent": structured,
                        "isError": !matches!(status, "ok" | "waitingOnYou" | "timeout"),
                    }),
                )
            }
            _ => {
                let shown = match &method {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                rpc_error(id, -32601, &format!("Method not found: {shown}"))
            }
        })
    }
}

/// The wire name for a `slatectl` answer's status.
fn mcp_status(status: &str) -> &str {
    match status {
        "waiting" => "waitingOnYou",
        other => other,
    }
}

fn published_port(file: &Path) -> Option<u16> {
    let raw: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    u16::try_from(raw.get("port")?.as_u64()?).ok()
}

fn is_loopback(host: &str) -> bool {
    matches!(host, "localhost" | "127.0.0.1" | "::1" | "[::1]")
}

/// A URL as `Uri.tryParse` splits the parts these checks read.
#[derive(Debug, PartialEq)]
struct Url {
    scheme: String,
    host: String,
    port: Option<u16>,
    path: String,
    query: Option<String>,
    fragment: Option<String>,
}

impl Url {
    /// `scheme://authority`, as the approval prompt names the callback.
    fn origin(&self) -> String {
        let host = if self.host.contains(':') { format!("[{}]", self.host) } else { self.host.clone() };
        match self.port {
            Some(p) => format!("{}://{host}:{p}", self.scheme),
            None => format!("{}://{host}", self.scheme),
        }
    }
}

fn parse_url(raw: &str) -> Option<Url> {
    let (scheme, rest) = raw.split_once("://")?;
    if scheme.is_empty() || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
        return None;
    }
    let (rest, fragment) = match rest.split_once('#') {
        Some((r, f)) => (r, Some(f.to_string())),
        None => (rest, None),
    };
    let (rest, query) = match rest.split_once('?') {
        Some((r, q)) => (r, Some(q.to_string())),
        None => (rest, None),
    };
    let (authority, path) = match rest.find('/') {
        Some(at) => (&rest[..at], rest[at..].to_string()),
        None => (rest, String::new()),
    };
    if authority.contains('@') {
        return None;
    }
    let (host, port) = if let Some(inner) = authority.strip_prefix('[') {
        let (host, after) = inner.split_once(']')?;
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':')?.parse::<u16>().ok()?),
        };
        (host.to_string(), port)
    } else {
        match authority.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), Some(p.parse::<u16>().ok()?)),
            None => (authority.to_string(), None),
        }
    };
    if host.is_empty() || host.chars().any(|c| c.is_whitespace() || c == '%') {
        return None;
    }
    Some(Url { scheme: scheme.to_ascii_lowercase(), host: host.to_ascii_lowercase(), port, path, query, fragment })
}

/// A redirect URI a client may register, http on a
/// loopback name with no fragment. Whitespace and control characters are
/// refused anywhere, since the URI goes back out in a `location:` header.
fn loopback_redirect(raw: &str) -> bool {
    !raw.chars().any(|c| c.is_whitespace() || c.is_control())
        && parse_url(raw).is_some_and(|u| u.scheme == "http" && is_loopback(&u.host) && u.fragment.as_deref().is_none_or(str::is_empty))
}

/// [asked] is one registered exactly, or on a loopback
/// name with only the port changed, since a CLI picks a free port per
/// sign-in (RFC 8252).
fn redirect_matches(asked: &str, registered: &[String]) -> bool {
    if registered.iter().any(|r| r == asked) {
        return true;
    }
    let Some(a) = parse_url(asked).filter(|_| loopback_redirect(asked)) else {
        return false;
    };
    registered.iter().filter_map(|r| parse_url(r)).any(|b| b.scheme == a.scheme && b.host == a.host && b.path == a.path)
}

/// [redirect_uri] with its own query, then [params], then `state`.
fn with_query(redirect_uri: &str, params: &[(&str, &str)], state: Option<&str>) -> String {
    let (head, fragment) = match redirect_uri.split_once('#') {
        Some((h, f)) => (h, Some(f)),
        None => (redirect_uri, None),
    };
    let (base, query) = head.split_once('?').unwrap_or((head, ""));
    let mut all: Vec<(String, String)> = split_query(query);
    let mut put = |k: &str, v: &str| match all.iter_mut().find(|(key, _)| key == k) {
        Some(slot) => slot.1 = v.to_string(),
        None => all.push((k.to_string(), v.to_string())),
    };
    for (k, v) in params {
        put(k, v);
    }
    if let Some(state) = state {
        put("state", state);
    }
    let encoded: Vec<String> = all.iter().map(|(k, v)| format!("{}={}", encode_component(k), encode_component(v))).collect();
    let mut out = format!("{base}?{}", encoded.join("&"));
    if let Some(f) = fragment {
        out.push('#');
        out.push_str(f);
    }
    out
}

/// `Uri.splitQueryString`: each pair decoded, `+` as a space; a repeated
/// key keeps its first place and its last value.
fn split_query(query: &str) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let (k, v) = (decode_component(k), decode_component(v));
        match out.iter_mut().find(|(key, _)| *key == k) {
            Some(slot) => slot.1 = v,
            None => out.push((k, v)),
        }
    }
    out
}

fn decode_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => out.push(b' '),
            b'%' if i + 2 < bytes.len() => {
                match std::str::from_utf8(&bytes[i + 1..i + 3]).ok().and_then(|h| u8::from_str_radix(h, 16).ok()).ok_or(()) {
                    Ok(b) => {
                        out.push(b);
                        i += 2;
                    }
                    Err(_) => out.push(b'%'),
                }
            }
            b => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `Uri.encodeQueryComponent`: unreserved kept, a space as `+`.
fn encode_component(value: &str) -> String {
    let mut out = String::new();
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => out.push(byte as char),
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

/// RFC 7636 section 4.2.
fn challenge_s256(verifier: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, verifier.as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(digest.as_ref())
}

/// `Bearer <token>`, the word in any case, one token.
fn bearer(authorization: Option<&str>) -> Option<&str> {
    let raw = authorization?;
    let (word, rest) = raw.split_at_checked(6)?;
    if !word.eq_ignore_ascii_case("bearer") || !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let token = rest.trim();
    (!token.is_empty() && !token.contains(char::is_whitespace)).then_some(token)
}

fn oauth_error(code: &str, why: Option<&str>) -> Value {
    let mut out = json!({"error": code});
    if let Some(why) = why {
        out["error_description"] = json!(why);
    }
    out
}

fn rpc_result(id: Value, result: Value) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "result": result})
}

fn rpc_error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

macro_rules! outside_prompt {
    ($key:literal) => {
        include_str!(concat!("../../../prompts/outside-agents/", $key, ".md"))
    };
}

/// One of `prompts/outside-agents/`, as the generated constant
/// holds it.
fn prompt(key: &str) -> &'static str {
    match key {
        "instructions" => outside_prompt!("instructions"),
        "cs_capabilities" => outside_prompt!("cs_capabilities"),
        "cs_project_read" => outside_prompt!("cs_project_read"),
        "cs_team_list" => outside_prompt!("cs_team_list"),
        "cs_team_read" => outside_prompt!("cs_team_read"),
        "cs_team_ask" => outside_prompt!("cs_team_ask"),
        "cs_watch" => outside_prompt!("cs_watch"),
        "cs_thread_list" => outside_prompt!("cs_thread_list"),
        "cs_thread_search" => outside_prompt!("cs_thread_search"),
        "cs_thread_read" => outside_prompt!("cs_thread_read"),
        "cs_thread_wait" => outside_prompt!("cs_thread_wait"),
        "cs_group_read" => outside_prompt!("cs_group_read"),
        "cs_land_plan" => outside_prompt!("cs_land_plan"),
        "cs_land_read" => outside_prompt!("cs_land_read"),
        "cs_land_start" => outside_prompt!("cs_land_start"),
        "cs_land_answer" => outside_prompt!("cs_land_answer"),
        "cs_release_read" => outside_prompt!("cs_release_read"),
        "cs_request_open" => outside_prompt!("cs_request_open"),
        "cs_request_read" => outside_prompt!("cs_request_read"),
        "cs_thread_start" => outside_prompt!("cs_thread_start"),
        "cs_thread_send" => outside_prompt!("cs_thread_send"),
        "cs_thread_stop" => outside_prompt!("cs_thread_stop"),
        _ => "",
    }
    .trim()
}

/// One tool per verb.
pub fn tool_schemas() -> Vec<Value> {
    VERBS
        .iter()
        .map(|(tool, _, write)| {
            json!({
                "name": tool,
                "description": prompt(tool),
                "inputSchema": input_schema(tool),
                "annotations": {"readOnlyHint": !write, "destructiveHint": false, "openWorldHint": false},
            })
        })
        .collect()
}

fn input_schema(tool: &str) -> Value {
    let id = json!({"type": "string", "description": "The thread id as cs_thread_list gives it, its exact title, or \".\" for the thread whose worktree cwd is in."});
    let cwd = json!({"type": "string", "description": "The absolute folder you are working in. CommandSlate uses it to find the workspace, repo or thread you mean."});
    let workspace = json!({"type": "string", "description": "Only this workspace (its id or name, or \".\" for cwd's)."});
    let wait = json!({"type": "boolean", "description": "Also wait for the reply, as cs_thread_wait does."});
    let timeout = json!({"type": "integer", "description": "Seconds to wait, at most 600 (default 50)."});
    let obj = |props: Value, required: &[&str]| {
        let mut out = json!({"type": "object", "properties": props});
        if !required.is_empty() {
            out["required"] = json!(required);
        }
        out
    };
    match tool {
        "cs_capabilities" => obj(json!({"cwd": cwd}), &[]),
        "cs_project_read" => obj(
            json!({
                "workspace": {"type": "string", "description": "The workspace id or name, from cs_capabilities. Left out, the one cwd is in, or the only one open."},
                "repo": {"type": "string", "description": "One repo by name: its description, README and agent instructions, stack, run/build/test targets, branches, open requests with checks and recent threads. Left out, every repo of the workspace in brief."},
                "skipRequests": {"type": "boolean", "description": "Leave out open requests (they ask the host's CLI, which can be slow)."},
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_team_list" => obj(json!({"workspace": workspace, "cwd": cwd}), &[]),
        "cs_team_read" => obj(
            json!({
                "teammate": {"type": "string", "description": "The teammate's id, name or role, from cs_team_list."},
                "lines": {"type": "integer", "description": "How many lines of chat to return (default 40)."},
                "workspace": workspace,
                "cwd": cwd,
            }),
            &["teammate"],
        ),
        "cs_team_ask" => obj(
            json!({
                "teammate": {"type": "string", "description": "The teammate's id, name or role, from cs_team_list (default: the Scoper)."},
                "message": {"type": "string", "description": "What to ask or tell it, or the answers to its questions. Left out, wait on for the reply to your last message."},
                "timeout": timeout,
                "workspace": workspace,
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_watch" => obj(
            json!({
                "ids": {"type": "array", "items": {"type": "string"}, "description": "The threads to watch, by id."},
                "teammates": {"type": "array", "items": {"type": "string"}, "description": "Teammates to watch too, by id, name or role."},
                "timeout": timeout,
                "workspace": workspace,
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_thread_list" => obj(
            json!({
                "workspace": workspace,
                "all": {"type": "boolean", "description": "Include archived threads."},
                "parent": {"type": "string", "description": "Only the sub-threads of this orchestrator thread, by id."},
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_thread_search" => {
            obj(json!({"query": {"type": "string", "description": "The text to look for."}, "workspace": workspace, "cwd": cwd}), &["query"])
        }
        "cs_thread_read" => {
            obj(json!({"id": id, "lines": {"type": "integer", "description": "How many lines of chat to return (default 40)."}, "cwd": cwd}), &["id"])
        }
        "cs_thread_wait" => obj(json!({"id": id, "timeout": timeout, "cwd": cwd}), &["id"]),
        "cs_land_plan" | "cs_land_start" => {
            let mut props = json!({
                "id": {"type": "string", "description": "One thread to land, or an orchestrator: it lands with all its sub-threads."},
                "threads": {"type": "array", "items": {"type": "string"}, "description": "Several threads to land as one, in this order (ids or exact titles). Use this or id."},
                "into": {"type": "string", "description": "The base branch to land into in every repo. Left out, each thread's own base (a group's is its orchestrator's), else main or master."},
                "release": {"type": "boolean", "description": "Release as well as land, by each repo's release profile (cs_release_read): prepare and tag locally, then publish once the operator confirms. Only when the operator asked to release."},
                "cwd": cwd,
            });
            if tool == "cs_land_start" {
                props["wait"] = json!({"type": "boolean", "description": "Wait until the land settles or waits on the operator (default true)."});
                props["timeout"] = timeout.clone();
            }
            obj(props, &[])
        }
        "cs_land_read" => obj(
            json!({"landId": {"type": "string", "description": "The land's id, from cs_land_start."}, "wait": wait, "timeout": timeout, "cwd": cwd}),
            &["landId"],
        ),
        "cs_land_answer" => obj(
            json!({
                "landId": {"type": "string", "description": "The land's id."},
                "action": {"type": "string", "enum": ["retry", "skip", "hand_off", "abort", "undo", "publish"], "description": "retry: integrate again from scratch. skip: leave thread out and retry. hand_off: send thread its conflict to resolve (then retry). abort: drop the land; the base was never moved. undo: put a landed base back, while nothing landed on top. publish: ask the operator again to run a landed release's publish steps."},
                "thread": {"type": "string", "description": "For skip and hand_off: the thread's id."},
                "wait": wait,
                "timeout": timeout,
                "cwd": cwd,
            }),
            &["landId", "action"],
        ),
        "cs_release_read" => obj(
            json!({
                "id": {"type": "string", "description": "A thread or an orchestrator: the repos it works in."},
                "threads": {"type": "array", "items": {"type": "string"}, "description": "Several threads: the repos they work in."},
                "into": {"type": "string", "description": "The base branch whose profile is read (default: as cs_land_plan picks it)."},
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_request_open" => obj(
            json!({
                "id": {"type": "string", "description": "One thread (a request from its own branch), or an orchestrator (one request per repo for the whole group)."},
                "threads": {"type": "array", "items": {"type": "string"}, "description": "Several threads in one request per repo, merged in this order."},
                "into": {"type": "string", "description": "The branch the request targets. Left out, each thread's own base, else main or master."},
                "repo": {"type": "string", "description": "Only this repo (by name). Left out, every repo the threads changed."},
                "title": {"type": "string", "description": "The request's title. Left out, the thread's (or orchestrator's) title."},
                "body": {"type": "string", "description": "The request's description. Left out, the threads' reports."},
                "draft": {"type": "boolean", "description": "Open it as a draft."},
                "wait": {"type": "boolean", "description": "Wait until it is open or waits on the operator (default true)."},
                "timeout": timeout,
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_request_read" => obj(
            json!({
                "id": {"type": "string", "description": "A thread or an orchestrator (the whole group)."},
                "threads": {"type": "array", "items": {"type": "string"}, "description": "Several threads."},
                "cwd": cwd,
            }),
            &[],
        ),
        "cs_group_read" => obj(
            json!({"id": {"type": "string", "description": "The orchestrator's id or exact title, or one of its sub-threads' (which reads the group it is in)."}, "cwd": cwd}),
            &["id"],
        ),
        "cs_thread_start" => obj(
            json!({
                "workspace": {"type": "string", "description": "The workspace id or name, from cs_capabilities. Left out, the one cwd is in, or the only one open."},
                "message": {"type": "string", "description": "The first message: what the thread is to do. Left out, the brief."},
                "brief": {"type": "string", "description": "A teammate proposal's brief, as cs_team_ask returned it. It is the first message when message is left out."},
                "repo": {"type": "array", "items": {"type": "string"}, "description": "The repos it works in, by name from cs_capabilities, or [\"all\"]. Left out, the repo cwd is in, or the workspace's only one."},
                "branch": {"type": "string", "description": "The branch to work on in each repo (a proposal's branch). Left out, one is named for it."},
                "fromTeammate": {"type": "string", "description": "The teammate whose proposal this is (its id or name): the thread is kept as its."},
                "cwd": cwd,
                "title": {"type": "string", "description": "A title; named for you when left out."},
                "provider": {"type": "string", "description": "The provider id, from cs_capabilities."},
                "model": {"type": "string", "description": "A model the provider lists."},
                "models": {"type": "array", "items": {"type": "string"}, "description": "Try the task on two to four models at once, each as provider:model from cs_capabilities: one thread each, on its own branch, shown to the operator as one task to compare and keep one of. Not with provider, model, parent or orchestrator."},
                "options": {"type": "object", "additionalProperties": {"type": "string"}, "description": "Start options by name, from cs_capabilities."},
                "coordinator": {"type": "boolean", "description": "Make it an orchestrator: its agent splits the work into sub-threads, follows them and gathers their branches into its own."},
                "parent": {"type": "string", "description": "Start it as a sub-thread of this orchestrator thread (its id), on worktrees cut from the orchestrator's branches. Its workspace and repos are the orchestrator's unless repo narrows them."},
                "wait": wait,
                "timeout": timeout,
            }),
            &[],
        ),
        "cs_thread_send" => obj(
            json!({"id": id, "message": {"type": "string", "description": "The message."}, "wait": wait, "timeout": timeout, "cwd": cwd}),
            &["id", "message"],
        ),
        _ => obj(json!({"id": id, "cwd": cwd}), &["id"]),
    }
}

// HTTP

struct Head {
    method: String,
    /// Without the query.
    path: String,
    raw_query: String,
    headers: Vec<(String, String)>,
    /// What came in after the head.
    rest: Vec<u8>,
}

impl Head {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }

    fn query(&self) -> Vec<(String, String)> {
        split_query(&self.raw_query)
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// One read, or None when it fails or [IDLE] passes with nothing.
async fn read_some(stream: &mut TcpStream, chunk: &mut [u8]) -> Option<usize> {
    tokio::time::timeout(IDLE, stream.read(chunk)).await.ok()?.ok()
}

async fn read_head(stream: &mut TcpStream) -> Result<Head, ()> {
    let mut data = Vec::new();
    let mut chunk = [0u8; 16 * 1024];
    let end = loop {
        if let Some(end) = find(&data, b"\r\n\r\n") {
            break end;
        }
        if data.len() > MAX_HEAD {
            return Err(());
        }
        let n = read_some(stream, &mut chunk).await.ok_or(())?;
        if n == 0 {
            return Err(());
        }
        data.extend_from_slice(&chunk[..n]);
    };
    let head = String::from_utf8_lossy(&data[..end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let method = first.next().unwrap_or("").to_string();
    let target = first.next().unwrap_or("").to_string();
    let (path, raw_query) = match target.split_once('?') {
        Some((p, q)) => (p.to_string(), q.to_string()),
        None => (target, String::new()),
    };
    let headers = lines.filter_map(|line| line.split_once(':')).map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_string())).collect();
    Ok(Head { method, path, raw_query, headers, rest: data[end + 4..].to_vec() })
}

/// The body, or None when it is larger than [MAX_BODY] or cut off.
async fn read_body(stream: &mut TcpStream, head: &mut Head) -> Option<Vec<u8>> {
    let mut chunk = [0u8; 16 * 1024];
    let chunked = head.header("transfer-encoding").is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));
    let mut rest = std::mem::take(&mut head.rest);
    if chunked {
        loop {
            match dechunk(&rest) {
                Ok(Some(body)) => return Some(body),
                Ok(None) if rest.len() <= MAX_BODY * 2 => {}
                _ => return None,
            }
            let n = read_some(stream, &mut chunk).await?;
            if n == 0 {
                return None;
            }
            rest.extend_from_slice(&chunk[..n]);
        }
    }
    let length = head.header("content-length").and_then(|v| v.parse::<usize>().ok()).unwrap_or(0);
    if length > MAX_BODY {
        return None;
    }
    while rest.len() < length {
        let n = read_some(stream, &mut chunk).await?;
        if n == 0 {
            return None;
        }
        rest.extend_from_slice(&chunk[..n]);
    }
    rest.truncate(length);
    Some(rest)
}

/// A chunked body once it is whole: Ok(None) while more is to come.
fn dechunk(data: &[u8]) -> Result<Option<Vec<u8>>, ()> {
    let mut out = Vec::new();
    let mut at = 0;
    loop {
        let Some(end) = find(&data[at..], b"\r\n") else { return Ok(None) };
        let line = std::str::from_utf8(&data[at..at + end]).map_err(|_| ())?;
        let size = usize::from_str_radix(line.split(';').next().unwrap_or("").trim(), 16).map_err(|_| ())?;
        at += end + 2;
        if size == 0 {
            return Ok(find(&data[at..], b"\r\n").map(|_| out));
        }
        if out.len() + size > MAX_BODY {
            return Err(());
        }
        if data.len() < at + size + 2 {
            return Ok(None);
        }
        out.extend_from_slice(&data[at..at + size]);
        at += size + 2;
    }
}

fn reason(code: u16) -> &'static str {
    ureq::http::StatusCode::from_u16(code).ok().and_then(|s| s.canonical_reason()).unwrap_or("")
}

/// One response, then the connection closes. [body] is its type and bytes.
async fn respond(stream: &mut TcpStream, code: u16, body: Option<(&str, &str)>, headers: &[(&str, &str)]) {
    let mut text = format!("HTTP/1.1 {code} {}\r\n", reason(code));
    for (k, v) in headers {
        text.push_str(&format!("{k}: {v}\r\n"));
    }
    let (kind, bytes) = body.unwrap_or(("", ""));
    if !kind.is_empty() {
        text.push_str(&format!("content-type: {kind}\r\n"));
    }
    text.push_str(&format!("content-length: {}\r\nconnection: close\r\n\r\n{bytes}", bytes.len()));
    let _ = stream.write_all(text.as_bytes()).await;
    let _ = stream.shutdown().await;
    // A body left unread would turn the close into a reset that can cut
    // the answer off, so what is still coming is read and dropped first.
    let mut sink = [0u8; 16 * 1024];
    let mut left = MAX_BODY;
    while left > 0 {
        match tokio::time::timeout(Duration::from_millis(500), stream.read(&mut sink)).await {
            Ok(Ok(n)) if n > 0 => left = left.saturating_sub(n),
            _ => break,
        }
    }
}

async fn status(stream: &mut TcpStream, code: u16) {
    respond(stream, code, None, &[]).await;
}

async fn send_json(stream: &mut TcpStream, code: u16, body: &Value, headers: &[(&str, &str)]) {
    respond(stream, code, Some(("application/json; charset=utf-8", &body.to_string())), headers).await;
}

async fn redirect(stream: &mut TcpStream, to: &str) {
    respond(stream, 302, None, &[("location", to)]).await;
}

async fn send_page(stream: &mut TcpStream, code: u16, body: &str, nonce: &str) {
    let policy = format!("default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-{nonce}'; connect-src 'self'; frame-ancestors 'none'");
    let headers = [("cache-control", "no-store"), ("x-frame-options", "DENY"), ("content-security-policy", policy.as_str())];
    respond(stream, code, Some(("text/html; charset=utf-8", body)), &headers).await;
}

/// HTML escaping of `&`, `<`, `>`, `"`, `'` and `/`.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '/' => out.push_str("&#47;"),
            c => out.push(c),
        }
    }
    out
}

fn page(title: &str, message: &str, script: &str, _nonce: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>CommandSlate</title>\n<style>body{{font:15px/1.5 -apple-system,system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1.5rem;color:#222}}h1{{font-size:1.25rem}}p{{color:#555}}@media(prefers-color-scheme:dark){{body{{background:#151515;color:#eee}}p{{color:#aaa}}}}</style>\n</head><body><h1 id=\"t\">{}</h1><p id=\"m\">{}</p>{script}</body></html>",
        escape(title),
        escape(message)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_loopback_http_redirects_register_and_only_the_port_may_change() {
        assert!(loopback_redirect("http://localhost:5000/callback"));
        assert!(loopback_redirect("http://127.0.0.1/cb"));
        assert!(loopback_redirect("http://[::1]:9/cb"));
        assert!(!loopback_redirect("https://localhost/cb"));
        assert!(!loopback_redirect("http://evil.example/cb"));
        assert!(!loopback_redirect("http://localhost.evil.example/cb"));
        assert!(!loopback_redirect("http://user@localhost/cb"));
        assert!(!loopback_redirect("http://localhost/cb#frag"));
        assert!(!loopback_redirect("http://localhost/cb\r\nset-cookie: a=b"));
        assert!(!loopback_redirect("http://localhost/c b"));
        let registered = vec!["http://localhost:5000/callback".to_string()];
        assert!(redirect_matches("http://localhost:5000/callback", &registered));
        assert!(redirect_matches("http://localhost:6111/callback", &registered));
        assert!(!redirect_matches("http://localhost:6111/other", &registered));
        assert!(!redirect_matches("http://127.0.0.1:5000/callback", &registered));
        assert!(!redirect_matches("https://localhost:5000/callback", &registered));
    }

    #[test]
    fn a_bearer_is_one_token_after_the_word() {
        assert_eq!(bearer(Some("Bearer cso_abc")), Some("cso_abc"));
        assert_eq!(bearer(Some("bearer   cso_abc  ")), Some("cso_abc"));
        assert_eq!(bearer(Some("Bearer cso_a b")), None);
        assert_eq!(bearer(Some("Bearercso_a")), None);
        assert_eq!(bearer(Some("Basic cso_a")), None);
        assert_eq!(bearer(None), None);
    }

    #[test]
    fn the_redirect_back_keeps_its_query_and_carries_state() {
        let to = with_query("http://localhost:5000/cb?x=1", &[("code", "a b")], Some("s/1"));
        assert_eq!(to, "http://localhost:5000/cb?x=1&code=a+b&state=s%2F1");
        assert_eq!(split_query("a=1&b=%2F+x&a=2"), vec![("a".into(), "2".into()), ("b".into(), "/ x".into())]);
        assert_eq!(decode_component("100%"), "100%");
        assert_eq!(parse_url("http://localhost:5000/cb").unwrap().origin(), "http://localhost:5000");
    }

    /// One request to the endpoint: its status, headers (lowercased) and body.
    async fn http(port: u16, raw: String) -> (u16, String, String) {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(raw.as_bytes()).await.unwrap();
        let mut out = Vec::new();
        s.read_to_end(&mut out).await.unwrap();
        let text = String::from_utf8_lossy(&out).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
        let code = head.split(' ').nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
        (code, head.to_ascii_lowercase(), body.to_string())
    }

    fn request(method: &str, target: &str, host: &str, extra: &str, body: &str) -> String {
        format!("{method} {target} HTTP/1.1\r\nhost: {host}\r\n{extra}content-length: {}\r\n\r\n{body}", body.len())
    }

    #[tokio::test]
    async fn a_sign_in_runs_end_to_end_and_nothing_else_gets_in() {
        let root = std::env::temp_dir().join(format!("cs-outside-mcp-{}", store::random_id(6)));
        let asked: Arc<Mutex<Vec<Ask>>> = Arc::default();
        let seen = asked.clone();
        let approve: Approve = Arc::new(move |ask| {
            let level = if ask.client_name == "Refused" { None } else { Some("read") };
            seen.locked().push(ask);
            Box::pin(async move { level })
        });
        let call: Call = Arc::new(|caller, command, _args, _budget| {
            Box::pin(async move { Answer::ok(format!("{} ran {command}", caller.name), json!({"level": caller.level})) })
        });
        let endpoint = Endpoint::start_at(&root, "9.9.9", approve, call, 0).await.unwrap();
        let port = endpoint.port();
        let host = format!("127.0.0.1:{port}");
        assert_eq!(published_port(&endpoint_file(&root)), Some(port));

        // Another name, another port or a foreign page never reach it.
        assert_eq!(http(port, request("GET", "/.well-known/oauth-protected-resource", "evil.example", "", "")).await.0, 421);
        assert_eq!(http(port, request("GET", "/.well-known/oauth-protected-resource", "localhost:1", "", "")).await.0, 421);
        let foreign = "origin: https://evil.example\r\n";
        assert_eq!(http(port, request("GET", "/.well-known/oauth-protected-resource", &host, foreign, "")).await.0, 403);
        let (code, _, body) = http(port, request("GET", "/.well-known/oauth-authorization-server", &host, "", "")).await;
        assert_eq!(code, 200);
        assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["code_challenge_methods_supported"], json!(["S256"]));

        // No token, a wrong one, or a token-shaped guess: 401 with the metadata pointer.
        let (code, head, _) = http(port, request("POST", "/mcp", &host, "", "{}")).await;
        assert_eq!(code, 401);
        assert!(
            head.contains(&format!("www-authenticate: bearer resource_metadata=\"http://127.0.0.1:{port}/.well-known/oauth-protected-resource\""))
        );
        let guess = "authorization: Bearer cso_0000000000000000000000000000000000000000000\r\n";
        assert_eq!(http(port, request("POST", "/mcp", &host, guess, "{}")).await.0, 401);

        // Only loopback http redirects register.
        let remote = r#"{"client_name":"X","redirect_uris":["https://evil.example/cb"]}"#;
        let (code, _, body) = http(port, request("POST", "/register", &host, "", remote)).await;
        assert_eq!((code, body.contains("invalid_redirect_uri")), (400, true));
        let (code, _, body) = http(port, request("POST", "/register", &host, "", "not json")).await;
        assert_eq!((code, body.contains("invalid_client_metadata")), (400, true));
        let good = r#"{"client_name":"Claude Code","redirect_uris":["http://localhost:5000/callback"]}"#;
        let (code, _, body) = http(port, request("POST", "/register", &host, "", good)).await;
        assert_eq!(code, 201);
        let client_id = serde_json::from_str::<Value>(&body).unwrap()["client_id"].as_str().unwrap().to_string();
        assert!(client_id.starts_with("csc_"));

        // An unregistered redirect is never sent back anywhere; no PKCE goes back as an error.
        let bad = format!("/authorize?client_id={client_id}&redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fother&response_type=code&code_challenge_method=S256&code_challenge={}", "a".repeat(43));
        assert_eq!(http(port, request("GET", &bad, &host, "", "")).await.0, 400);
        let plain = format!("/authorize?client_id={client_id}&redirect_uri=http%3A%2F%2Flocalhost%3A5000%2Fcallback&response_type=code&code_challenge_method=plain&code_challenge={}", "a".repeat(43));
        let (code, head, _) = http(port, request("GET", &plain, &host, "", "")).await;
        assert_eq!(code, 302);
        assert!(head.contains("location: http://localhost:5000/callback?error=invalid_request"));

        // The operator allows it at Read only; the page finishes with a code.
        let verifier = "v".repeat(50);
        let challenge = challenge_s256(&verifier);
        let ask = format!("/authorize?client_id={client_id}&redirect_uri=http%3A%2F%2Flocalhost%3A6111%2Fcallback&response_type=code&code_challenge_method=S256&code_challenge={challenge}&state=xyz");
        let (code, head, page) = http(port, request("GET", &ask, &host, "", "")).await;
        assert_eq!(code, 200);
        assert!(head.contains("x-frame-options: deny") && head.contains("cache-control: no-store"));
        assert!(page.contains("Claude Code wants to use your threads."));
        assert_eq!(asked.locked()[0].callback, "http://localhost:6111");
        let request_id = page.split("request=").nth(1).unwrap().split('\'').next().unwrap().to_string();
        let poll = format!("/authorize/poll?request={request_id}");
        let mut done = Value::Null;
        for _ in 0..50 {
            let (_, _, body) = http(port, request("GET", &poll, &host, "", "")).await;
            done = serde_json::from_str(&body).unwrap();
            if done["done"] == true {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let back = done["redirect"].as_str().unwrap().to_string();
        assert!(back.starts_with("http://localhost:6111/callback?code=") && back.ends_with("&state=xyz"));
        let code_value = back.split("code=").nth(1).unwrap().split('&').next().unwrap().to_string();

        // A wrong verifier spends the code.
        let form = |v: &str| {
            format!("grant_type=authorization_code&code={code_value}&client_id={client_id}&redirect_uri=http%3A%2F%2Flocalhost%3A6111%2Fcallback&code_verifier={v}")
        };
        let (code, _, body) = http(port, request("POST", "/token", &host, "", &form(&"w".repeat(50)))).await;
        assert_eq!((code, body.contains("invalid_grant")), (400, true));
        let (code, _, _) = http(port, request("POST", "/token", &host, "", &form(&verifier))).await;
        assert_eq!(code, 400);

        // Again, right this time.
        let (_, _, page) = http(port, request("GET", &ask, &host, "", "")).await;
        let request_id = page.split("request=").nth(1).unwrap().split('\'').next().unwrap().to_string();
        let poll = format!("/authorize/poll?request={request_id}");
        let mut back = String::new();
        for _ in 0..50 {
            let (_, _, body) = http(port, request("GET", &poll, &host, "", "")).await;
            let v: Value = serde_json::from_str(&body).unwrap();
            if v["done"] == true {
                back = v["redirect"].as_str().unwrap().to_string();
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let code_value = back.split("code=").nth(1).unwrap().split('&').next().unwrap().to_string();
        let form = format!("grant_type=authorization_code&code={code_value}&client_id={client_id}&redirect_uri=http%3A%2F%2Flocalhost%3A6111%2Fcallback&code_verifier={verifier}");
        let (code, head, body) = http(port, request("POST", "/token", &host, "", &form)).await;
        assert_eq!(code, 200);
        assert!(head.contains("cache-control: no-store"));
        let token = serde_json::from_str::<Value>(&body).unwrap()["access_token"].as_str().unwrap().to_string();
        assert!(token.starts_with("cso_"));

        // The token runs the tools as that agent, at its level now.
        let auth = format!("authorization: Bearer {token}\r\n");
        assert_eq!(http(port, request("GET", "/mcp", &host, &auth, "")).await.0, 405);
        let init = r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}"#;
        let (_, _, body) = http(port, request("POST", "/mcp", &host, &auth, init)).await;
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!((v["result"]["protocolVersion"].as_str(), v["result"]["serverInfo"]["version"].as_str()), (Some("2025-06-18"), Some("9.9.9")));
        let batch = r#"[{"jsonrpc":"2.0","method":"notifications/initialized"},{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"cs_thread_list","arguments":{}}},{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"nope"}}]"#;
        let (_, _, body) = http(port, request("POST", "/mcp", &host, &auth, batch)).await;
        let v: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(v.as_array().unwrap().len(), 2);
        let listed = v.as_array().unwrap().iter().find(|r| r["id"] == 2).unwrap();
        assert_eq!(listed["result"]["content"][0]["text"], "Claude Code ran thread.list");
        assert_eq!(listed["result"]["structuredContent"]["level"], "read");
        assert_eq!(v.as_array().unwrap().iter().find(|r| r["id"] == 3).unwrap()["error"]["code"], -32602);
        let note = r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#;
        assert_eq!(http(port, request("POST", "/mcp", &host, &auth, note)).await.0, 202);
        let (code, _, body) = http(port, request("POST", "/mcp", &host, &auth, "{")).await;
        assert_eq!((code, body.contains("-32700")), (400, true));

        // Revoked, it is out at once.
        let agents = store::read(&root);
        let id = agents["agents"][0]["id"].as_str().unwrap().to_string();
        store::act(&root, json!({"action": "revoke", "agentId": id}).as_object().unwrap()).unwrap();
        assert_eq!(http(port, request("POST", "/mcp", &host, &auth, init)).await.0, 401);

        // A refusal goes back as access_denied.
        let refused = r#"{"client_name":"Refused","redirect_uris":["http://127.0.0.1:7000/cb"]}"#;
        let (_, _, body) = http(port, request("POST", "/register", &host, "", refused)).await;
        let other = serde_json::from_str::<Value>(&body).unwrap()["client_id"].as_str().unwrap().to_string();
        let ask = format!("/authorize?client_id={other}&redirect_uri=http%3A%2F%2F127.0.0.1%3A7000%2Fcb&response_type=code&code_challenge_method=S256&code_challenge={challenge}");
        let (_, _, page) = http(port, request("GET", &ask, &host, "", "")).await;
        let request_id = page.split("request=").nth(1).unwrap().split('\'').next().unwrap().to_string();
        let mut back = String::new();
        for _ in 0..50 {
            let (_, _, body) = http(port, request("GET", &format!("/authorize/poll?request={request_id}"), &host, "", "")).await;
            let v: Value = serde_json::from_str(&body).unwrap();
            if v["done"] == true {
                back = v["redirect"].as_str().unwrap().to_string();
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(back.starts_with("http://127.0.0.1:7000/cb?error=access_denied"));

        endpoint.stop();
        assert_eq!(published_port(&endpoint_file(&root)), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn every_verb_has_its_prompt_and_schema() {
        let tools = tool_schemas();
        assert_eq!(tools.len(), 21);
        assert_eq!(tools[0]["name"], "cs_capabilities");
        for t in &tools {
            assert!(!t["description"].as_str().unwrap().is_empty());
            assert_eq!(t["inputSchema"]["type"], "object");
        }
        let read_only = |name: &str| tools.iter().find(|t| t["name"] == name).unwrap()["annotations"]["readOnlyHint"].clone();
        assert_eq!(read_only("cs_thread_start"), false);
        assert_eq!(read_only("cs_capabilities"), true);
        assert_eq!(read_only("cs_group_read"), true);
        // The loop's verbs: reading is read; asking a teammate is a turn.
        for tool in ["cs_project_read", "cs_team_list", "cs_team_read", "cs_watch"] {
            assert_eq!(read_only(tool), true, "{tool}");
        }
        assert_eq!(read_only("cs_team_ask"), false);
        let props = |name: &str| tools.iter().find(|t| t["name"] == name).unwrap()["inputSchema"]["properties"].clone();
        for key in ["brief", "branch", "fromTeammate", "title", "repo"] {
            assert!(props("cs_thread_start").get(key).is_some(), "{key}");
        }
        assert!(props("cs_watch").get("ids").is_some() && props("cs_team_ask").get("message").is_some());
        assert!(prompt("instructions").starts_with("CommandSlate is the operator's desktop workspace."));
    }
}
