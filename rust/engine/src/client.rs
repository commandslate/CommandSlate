// A minimal blocking client of the engine's own wire, for the CLI's status,
// stop and drain, for the start-race probe and for `slatectl` and the MCP
// tools to say they left something in a pane.

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::endpoint::{read_endpoint, Endpoint};
use crate::protocol::{control_frame, FrameReader, PROTOCOL_VERSION};

pub struct Client {
    stream: TcpStream,
    reader: FrameReader,
    next_id: i64,
    pub welcome: Map<String, Value>,
}

impl Client {
    /// Connects to the engine published under `data_root` and completes
    /// `hello`, or None when nothing answers.
    pub fn connect_at(data_root: &str, timeout: Duration) -> Option<Client> {
        Client::connect(&read_endpoint(data_root)?, timeout)
    }

    pub fn connect(endpoint: &Endpoint, timeout: Duration) -> Option<Client> {
        let addr = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
        let stream = TcpStream::connect_timeout(&addr, timeout).ok()?;
        stream.set_read_timeout(Some(timeout)).ok()?;
        let mut client = Client { stream, reader: FrameReader::default(), next_id: 1, welcome: Map::new() };
        let welcome = client.request("hello", json!({"protocolVersion": PROTOCOL_VERSION, "token": endpoint.token})).ok()?;
        if welcome.get("type").and_then(Value::as_str) != Some("welcome") {
            return None;
        }
        client.welcome = welcome;
        Some(client)
    }

    /// Sends a request and waits for the reply with its id; other frames
    /// (output, notices) are skipped.
    pub fn request(&mut self, kind: &str, fields: Value) -> std::io::Result<Map<String, Value>> {
        let id = self.next_id;
        self.next_id += 1;
        let mut message = Map::new();
        message.insert("type".into(), kind.into());
        message.insert("id".into(), id.into());
        if let Value::Object(extra) = fields {
            message.extend(extra);
        }
        self.stream.write_all(&control_frame(&Value::Object(message)))?;
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = self.stream.read(&mut buf)?;
            if n == 0 {
                return Err(std::io::ErrorKind::UnexpectedEof.into());
            }
            let frames = self.reader.add(&buf[..n]).map_err(|_| std::io::Error::from(std::io::ErrorKind::InvalidData))?;
            for frame in frames {
                if let Some(reply) = frame.json() {
                    if reply.get("id").and_then(Value::as_i64) == Some(id) {
                        return Ok(reply);
                    }
                }
            }
        }
    }
}

/// How long telling the engine may take before what was left is found by its poll.
const NUDGE_TIMEOUT: Duration = Duration::from_millis(200);

/// Tells the engine on [data_root] that something was just left in a pane
/// for it, so the panes are read now and not at their next poll. Never an
/// error: an engine that cannot be reached, or one without `nudge1`, finds
/// it by polling.
pub fn nudge_panes(data_root: &str) {
    let Some(mut engine) = Client::connect_at(data_root, NUDGE_TIMEOUT) else {
        return;
    };
    let caps = engine.welcome.get("capabilities").and_then(Value::as_array);
    if caps.is_some_and(|caps| caps.iter().any(|cap| cap.as_str() == Some(crate::wire::CAP_PANE_NUDGE))) {
        let _ = engine.request(crate::wire::request::PANE_NUDGE, json!({}));
    }
}
