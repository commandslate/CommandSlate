// An async client of the engine's own wire, as much of it as the
// phone link's chat feed uses: list, attach a pipe session, its lines and
// `exited`, detach, and input. Everything rides the control socket; the
// engine sends a client with no linked data lane its session traffic there.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::sync::Locked;

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::tcp::OwnedWriteHalf;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};

use crate::endpoint::read_endpoint;
use crate::protocol::{control_frame, FrameReader, Line, PROTOCOL_VERSION};
use crate::wire::FRAME_LINES;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// Session traffic, in the order the engine sent it.
#[derive(Debug)]
pub enum Event {
    Lines(String, Vec<Line>),
    Exited(String, Option<i64>),
    /// An unasked notice with a type (a `teamChanged`, say).
    Notice(Map<String, Value>),
    /// The connection ended; nothing more arrives.
    Closed,
}

type Pending = Arc<Mutex<HashMap<i64, oneshot::Sender<Map<String, Value>>>>>;

pub struct AsyncClient {
    writer: tokio::sync::Mutex<OwnedWriteHalf>,
    pending: Pending,
    next_id: AtomicI64,
    closed: Arc<AtomicBool>,
    pub capabilities: Vec<String>,
}

impl AsyncClient {
    /// Connects to the engine published under [data_root] and completes
    /// `hello`, or None when nothing answers.
    pub async fn connect(data_root: &str) -> Option<(AsyncClient, mpsc::UnboundedReceiver<Event>)> {
        let endpoint = read_endpoint(data_root)?;
        let stream = tokio::time::timeout(Duration::from_secs(3), TcpStream::connect(("127.0.0.1", endpoint.port))).await.ok()?.ok()?;
        let (mut read, write) = stream.into_split();
        let pending: Pending = Arc::default();
        let closed = Arc::new(AtomicBool::new(false));
        let (events, rx) = mpsc::unbounded_channel();
        {
            let pending = pending.clone();
            let closed = closed.clone();
            tokio::spawn(async move {
                let mut reader = FrameReader::default();
                let mut buf = vec![0u8; 64 * 1024];
                'read: loop {
                    let n = match read.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => n,
                    };
                    let Ok(frames) = reader.add(&buf[..n]) else {
                        break;
                    };
                    for frame in frames {
                        if frame.kind == FRAME_LINES {
                            if let Some((sid, lines)) = frame.lines_payload() {
                                if events.send(Event::Lines(sid, lines)).is_err() {
                                    break 'read;
                                }
                            }
                            continue;
                        }
                        let Some(m) = frame.json() else { continue };
                        if let Some(id) = m.get("id").and_then(Value::as_i64) {
                            if let Some(tx) = pending.locked().remove(&id) {
                                let _ = tx.send(m);
                                continue;
                            }
                        }
                        match m.get("type").and_then(Value::as_str) {
                            Some("exited") => {
                                let sid = m.get("sessionId").and_then(Value::as_str).unwrap_or("");
                                let code = m.get("exitCode").and_then(Value::as_i64);
                                let _ = events.send(Event::Exited(sid.into(), code));
                            }
                            Some(_) if m.get("id").is_none() => {
                                let _ = events.send(Event::Notice(m));
                            }
                            _ => {}
                        }
                    }
                }
                closed.store(true, Ordering::SeqCst);
                pending.locked().clear();
                let _ = events.send(Event::Closed);
            });
        }
        let client = AsyncClient { writer: tokio::sync::Mutex::new(write), pending, next_id: AtomicI64::new(1), closed, capabilities: Vec::new() };
        let welcome = client.request("hello", json!({"protocolVersion": PROTOCOL_VERSION, "token": endpoint.token})).await?;
        if welcome.get("type").and_then(Value::as_str) != Some("welcome") {
            return None;
        }
        let capabilities = welcome
            .get("capabilities")
            .and_then(Value::as_array)
            .map(|l| l.iter().filter_map(Value::as_str).map(str::to_string).collect())
            .unwrap_or_default();
        Some((AsyncClient { capabilities, ..client }, rx))
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::SeqCst)
    }

    /// Sends a request and waits for the reply with its id; None on an error
    /// reply, a timeout or a closed connection.
    pub async fn request(&self, kind: &str, fields: Value) -> Option<Map<String, Value>> {
        let reply = self.request_any(kind, fields).await?;
        (reply.get("type").and_then(Value::as_str) != Some("error")).then_some(reply)
    }

    /// [request], with an error reply returned rather than dropped, so a
    /// caller can tell a refusal from an engine that is not there.
    pub async fn request_any(&self, kind: &str, fields: Value) -> Option<Map<String, Value>> {
        if self.is_closed() {
            return None;
        }
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        let mut message = Map::new();
        message.insert("type".into(), kind.into());
        message.insert("id".into(), id.into());
        if let Value::Object(extra) = fields {
            message.extend(extra);
        }
        let (tx, rx) = oneshot::channel();
        self.pending.locked().insert(id, tx);
        let wrote = self.writer.lock().await.write_all(&control_frame(&Value::Object(message))).await;
        if wrote.is_err() {
            self.pending.locked().remove(&id);
            return None;
        }
        tokio::time::timeout(REQUEST_TIMEOUT, rx).await.ok()?.ok()
    }
}
