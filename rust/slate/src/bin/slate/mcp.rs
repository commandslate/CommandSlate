//! MCP servers from a Claude Code `--mcp-config` file, over stdio or HTTP.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};
use ureq::Agent;

use crate::Stop;

const START: Duration = Duration::from_secs(30);
const PROTOCOL: &str = "2025-06-18";

type Waiting = Arc<Mutex<HashMap<u64, Sender<Value>>>>;

enum Link {
    Http { agent: Agent, url: String, headers: Vec<(String, String)>, session: Mutex<Option<String>> },
    Stdio { child: Mutex<Child>, stdin: Arc<Mutex<ChildStdin>>, waiting: Waiting },
}

pub struct Server {
    pub name: String,
    pub tools: Vec<Value>,
    link: Link,
    next: AtomicU64,
}

impl Drop for Server {
    fn drop(&mut self) {
        if let Link::Stdio { child, .. } = &self.link {
            let mut child = child.lock().unwrap();
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// Starts every server of [config] at once; a failure comes with its name.
pub fn connect(config: &Value) -> Vec<(String, Result<Server, String>)> {
    let servers = config["mcpServers"].as_object().cloned();
    let starting: Vec<_> = servers
        .into_iter()
        .flatten()
        .map(|(name, entry)| {
            let named = name.clone();
            (name, thread::spawn(move || Server::start(named, &entry)))
        })
        .collect();
    starting.into_iter().map(|(name, t)| (name, t.join().unwrap_or_else(|_| Err("it crashed".into())))).collect()
}

impl Server {
    fn start(name: String, entry: &Value) -> Result<Self, String> {
        let pairs = |key: &str| -> Vec<(String, String)> {
            let all = entry[key].as_object().into_iter().flatten();
            all.filter_map(|(k, v)| Some((k.clone(), v.as_str()?.into()))).collect()
        };
        let link = if let Some(command) = entry["command"].as_str() {
            let args = entry["args"].as_array().into_iter().flatten().filter_map(Value::as_str);
            let mut child = Command::new(command)
                .args(args)
                .envs(pairs("env"))
                .env_remove("SLATE_API_KEY")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
            let stdin = Arc::new(Mutex::new(child.stdin.take().unwrap()));
            let waiting = Waiting::default();
            let out = BufReader::new(child.stdout.take().unwrap());
            let (answers, replies) = (waiting.clone(), stdin.clone());
            thread::spawn(move || {
                for line in out.lines().map_while(Result::ok) {
                    let Ok(message) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    let id = &message["id"];
                    if message["method"].is_string() {
                        // It asks us something: we only answer a ping.
                        if !id.is_null() {
                            let mut reply = json!({"jsonrpc": "2.0", "id": id});
                            if message["method"] == "ping" {
                                reply["result"] = json!({});
                            } else {
                                reply["error"] = json!({"code": -32601, "message": "not supported"});
                            }
                            let _ = writeln!(replies.lock().unwrap(), "{reply}");
                        }
                    } else if let Some(to) = id.as_u64().and_then(|id| answers.lock().unwrap().remove(&id)) {
                        let _ = to.send(message);
                    }
                }
                // It ended: whoever waits is told by its channel closing.
                answers.lock().unwrap().clear();
            });
            Link::Stdio { child: Mutex::new(child), stdin, waiting }
        } else if let Some(url) = entry["url"].as_str() {
            // shortcut: no old SSE transport and no OAuth, add them when a server needs one.
            if entry["type"] == "sse" {
                return Err("the SSE transport is not supported".into());
            }
            Link::Http {
                agent: Agent::config_builder().http_status_as_error(false).build().into(),
                url: url.into(),
                headers: pairs("headers"),
                session: Mutex::new(None),
            }
        } else {
            return Err("it has no command and no url".into());
        };
        let mut server = Self { name, tools: Vec::new(), link, next: AtomicU64::new(1) };
        let hello = json!({
            "protocolVersion": PROTOCOL,
            "capabilities": {},
            "clientInfo": {"name": "slate", "version": env!("CARGO_PKG_VERSION")},
        });
        server.request(server.id(), "initialize", hello, START)?;
        server.notify("notifications/initialized", json!({}));
        let mut cursor = json!({});
        loop {
            let page = server.request(server.id(), "tools/list", cursor, START)?;
            server.tools.extend(page["tools"].as_array().into_iter().flatten().cloned());
            match page["nextCursor"].as_str() {
                Some(next) => cursor = json!({"cursor": next}),
                None => return Ok(server),
            }
        }
    }

    fn id(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed)
    }

    fn notify(&self, method: &str, params: Value) {
        let message = json!({"jsonrpc": "2.0", "method": method, "params": params});
        match &self.link {
            Link::Stdio { stdin, .. } => {
                let _ = writeln!(stdin.lock().unwrap(), "{message}");
            }
            Link::Http { .. } => {
                let _ = self.post(&message, START);
            }
        }
    }

    fn request(&self, id: u64, method: &str, params: Value, timeout: Duration) -> Result<Value, String> {
        let message = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        let mut answer = match &self.link {
            Link::Stdio { stdin, waiting, .. } => {
                let (send, receive) = mpsc::channel();
                waiting.lock().unwrap().insert(id, send);
                writeln!(stdin.lock().unwrap(), "{message}").map_err(|e| format!("{} ended: {e}", self.name))?;
                let answer = receive.recv_timeout(timeout);
                waiting.lock().unwrap().remove(&id);
                answer.map_err(|_| format!("{} gave no answer to {method}", self.name))?
            }
            Link::Http { .. } => self.post(&message, timeout)?.ok_or_else(|| format!("{} gave no answer to {method}", self.name))?,
        };
        if let Some(why) = answer["error"]["message"].as_str() {
            return Err(why.into());
        }
        Ok(answer["result"].take())
    }

    /// Posts [message]; the answer to it, when it has an id and gets one.
    fn post(&self, message: &Value, timeout: Duration) -> Result<Option<Value>, String> {
        let Link::Http { agent, url, headers, session } = &self.link else { unreachable!() };
        let mut request = agent
            .post(url)
            .config()
            .timeout_global(Some(timeout))
            .build()
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        for (name, value) in headers {
            request = request.header(name, value);
        }
        if message["method"] != "initialize" {
            request = request.header("MCP-Protocol-Version", PROTOCOL);
        }
        if let Some(id) = &*session.lock().unwrap() {
            request = request.header("Mcp-Session-Id", id);
        }
        let answer = request.send(message.to_string()).map_err(|e| e.to_string())?;
        let header = |name: &str| Some(answer.headers().get(name)?.to_str().ok()?.to_string());
        if let Some(id) = header("Mcp-Session-Id") {
            *session.lock().unwrap() = Some(id);
        }
        let status = answer.status();
        let events = header("Content-Type").is_some_and(|t| t.starts_with("text/event-stream"));
        if !status.is_success() {
            return Err(format!("{} answered {}", self.name, status.as_u16()));
        }
        let body = answer.into_body().into_reader();
        if message["id"].is_null() {
            return Ok(None);
        }
        if !events {
            return serde_json::from_reader(body).map(Some).map_err(|e| e.to_string());
        }
        for line in BufReader::new(body).lines() {
            let line = line.map_err(|e| e.to_string())?;
            let data = line.strip_prefix("data:").and_then(|d| serde_json::from_str::<Value>(d).ok());
            if let Some(data) = data.filter(|d| d["id"] == message["id"]) {
                return Ok(Some(data));
            }
        }
        Ok(None)
    }

    /// Calls [tool]; its text, and whether it failed.
    pub fn call(self: &Arc<Self>, tool: &str, arguments: &Value, timeout: Duration, stop: &Stop) -> (String, bool) {
        let id = self.id();
        let params = json!({"name": tool, "arguments": arguments});
        let (send, receive) = mpsc::channel();
        let server = self.clone();
        thread::spawn(move || send.send(server.request(id, "tools/call", params, timeout)));
        let answer = loop {
            if stop.hit() {
                let server = self.clone();
                let why = json!({"requestId": id, "reason": "the user stopped the turn"});
                thread::spawn(move || server.notify("notifications/cancelled", why));
                return ("The user stopped this call.".into(), true);
            }
            match receive.recv_timeout(Duration::from_millis(20)) {
                Ok(answer) => break answer,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(_) => break Err("the call crashed".into()),
            }
        };
        match answer {
            Ok(result) => (text_of(&result), result["isError"] == true),
            Err(why) => (why, true),
        }
    }
}

fn text_of(result: &Value) -> String {
    let parts: Vec<String> = result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|part| match part["type"].as_str() {
            Some("text") => part["text"].as_str().unwrap_or("").into(),
            Some("resource") => part["resource"]["text"].as_str().unwrap_or("").into(),
            // shortcut: pictures are left out, send them on when a model that sees is used here.
            other => format!("[{} not shown]", other.unwrap_or("part")),
        })
        .collect();
    match &result["structuredContent"] {
        Value::Null => parts.join("\n"),
        data if parts.is_empty() => data.to_string(),
        _ => parts.join("\n"),
    }
}
