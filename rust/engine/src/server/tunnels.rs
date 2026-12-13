// Tunnels (tun1): a client's connection to one of this computer's loopback
// ports, so a dev server a thread runs here opens in a paired computer's
// Browser. `openTunnel {port}` connects to 127.0.0.1 (or ::1) and answers a
// tunnel id; the socket's bytes go to the asking connection as output
// frames under that id, and input frames under it go to the socket (empty
// input ends what is sent). The tunnel closes with `closeTunnel`, when the
// port's server closes it (told as `tunnelClosed`), or with the connection.
//
// A paired computer may already run any command here as this user, so a
// tunnel gives it nothing new; it never reaches past loopback.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;

use super::*;

const PREFIX: &str = "tun-";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const READ_BYTES: usize = 64 * 1024;

static NEXT: AtomicU64 = AtomicU64::new(1);

/// Whether a session id in an input frame names a tunnel.
pub(super) fn is_tunnel(id: &str) -> bool {
    id.starts_with(PREFIX)
}

struct Tunnel {
    cid: u64,
    to_socket: mpsc::UnboundedSender<Vec<u8>>,
    tasks: [tokio::task::AbortHandle; 2],
}

#[derive(Default)]
pub(super) struct Tunnels {
    open: HashMap<String, Tunnel>,
}

impl Tunnels {
    fn take(&mut self, id: &str) -> Option<Tunnel> {
        let tunnel = self.open.remove(id)?;
        for task in &tunnel.tasks {
            task.abort();
        }
        Some(tunnel)
    }
}

async fn connect(port: u16) -> std::io::Result<TcpStream> {
    let v4 = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(("127.0.0.1", port))).await;
    match v4 {
        Ok(Ok(stream)) => Ok(stream),
        _ => tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect(("::1", port)))
            .await
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::TimedOut, "timed out"))?,
    }
}

impl Engine {
    pub(super) async fn tunnel_request(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let reply = if kind == "closeTunnel" {
            let id = m.get("tunnelId").and_then(Value::as_str).unwrap_or_default();
            let mut tunnels = self.tunnels.locked();
            if tunnels.open.get(id).is_some_and(|t| t.cid == cid) {
                tunnels.take(id);
            }
            with_id(msg(json!({"type": "ok"})), &rid)
        } else {
            match m.get("port").and_then(Value::as_u64).and_then(|p| u16::try_from(p).ok()).filter(|p| *p > 0) {
                None => coded_error(&rid, ERROR_BAD_REQUEST, "port is 1 to 65535"),
                Some(port) => match connect(port).await {
                    Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &format!("nothing answers on port {port}: {e}")),
                    Ok(stream) => {
                        let id = self.open_tunnel(cid, stream);
                        with_id(msg(json!({"type": reply::TUNNEL_OPENED, "tunnelId": id, "port": port})), &rid)
                    }
                },
            }
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    fn open_tunnel(self: &Arc<Self>, cid: u64, stream: TcpStream) -> String {
        let id = format!("{PREFIX}{}", NEXT.fetch_add(1, Ordering::Relaxed));
        let _ = stream.set_nodelay(true);
        let (mut read, mut write) = stream.into_split();
        let (to_socket, mut from_client) = mpsc::unbounded_channel::<Vec<u8>>();
        let writer = tokio::spawn(async move {
            while let Some(bytes) = from_client.recv().await {
                if bytes.is_empty() {
                    let _ = write.shutdown().await;
                    continue;
                }
                if write.write_all(&bytes).await.is_err() {
                    break;
                }
            }
        });
        let (eng, tid) = (self.clone(), id.clone());
        let reader = tokio::spawn(async move {
            let mut buf = vec![0u8; READ_BYTES];
            loop {
                let n = match read.read(&mut buf).await {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let st = eng.state.locked();
                let Some(conn) = st.conns.get(&cid) else {
                    break;
                };
                conn.send(session_frame(FRAME_OUTPUT, &tid, &buf[..n]));
            }
            // The server closed it: the client is told, and the tunnel goes.
            let owned = eng.tunnels.locked().open.remove(&tid).is_some();
            if owned {
                let st = eng.state.locked();
                if let Some(conn) = st.conns.get(&cid) {
                    conn.control(Value::Object(msg(json!({"type": reply::TUNNEL_CLOSED, "tunnelId": tid}))));
                }
            }
        });
        let tunnel = Tunnel { cid, to_socket, tasks: [writer.abort_handle(), reader.abort_handle()] };
        self.tunnels.locked().open.insert(id.clone(), tunnel);
        id
    }

    /// An input frame for a tunnel: its bytes to the socket, from the connection that opened it only.
    pub(super) fn tunnel_input(&self, cid: u64, id: &str, data: &[u8]) {
        let tunnels = self.tunnels.locked();
        if let Some(t) = tunnels.open.get(id).filter(|t| t.cid == cid) {
            let _ = t.to_socket.send(data.to_vec());
        }
    }

    /// A connection went: so do its tunnels.
    pub(super) fn close_tunnels_of(&self, cid: u64) {
        let mut tunnels = self.tunnels.locked();
        let theirs: Vec<String> = tunnels.open.iter().filter(|(_, t)| t.cid == cid).map(|(id, _)| id.clone()).collect();
        for id in theirs {
            tunnels.take(&id);
        }
    }
}
