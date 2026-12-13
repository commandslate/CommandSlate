// The session wire.
// A frame is a type byte, a 4-byte big-endian length, then the payload:
// 0 control (JSON), 1 output, 2 input (raw bytes with a length-prefixed
// session id), 3 pipe lines.

use serde_json::{Map, Value};

pub use crate::wire::*;

pub const REPLAY_RESET: [u8; 2] = [0x1b, 0x63];

/// The largest frame a peer may send before it has proved the token: a
/// `hello` is a few hundred bytes, so a stranger cannot make the engine
/// buffer [MAX_FRAME_BYTES] per socket.
pub const PRE_AUTH_MAX_FRAME_BYTES: usize = 64 * 1024;

pub fn pipe_line_dropped_marker(bytes: usize) -> String {
    format!(r#"{{"type":"commandslate_daemon","notice":"line_dropped","bytes":{bytes}}}"#)
}

/// One numbered pipe line; `seq` starts at 1 and rises across both streams.
/// Its bytes are shared: the session's buffer, a fold's fetch and an
/// attach's catch-up hold the one copy.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Line {
    pub seq: i64,
    pub stream: u8,
    pub bytes: std::sync::Arc<[u8]>,
}

fn encode(kind: u8, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(5 + payload.len());
    out.push(kind);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(payload);
    out
}

pub fn control_frame(message: &Value) -> Vec<u8> {
    encode(FRAME_CONTROL, dart_json(message).as_bytes())
}

/// A raw session frame; the id is prefixed with one length byte. Ids are
/// minted here and never pass 255 bytes.
pub fn session_frame(kind: u8, session_id: &str, data: &[u8]) -> Vec<u8> {
    let id = session_id.as_bytes();
    let mut payload = Vec::with_capacity(1 + id.len() + data.len());
    payload.push(id.len() as u8);
    payload.extend_from_slice(id);
    payload.extend_from_slice(data);
    encode(kind, &payload)
}

/// `lines` as [FRAME_LINES] frames split under [MAX_FRAME_BYTES].
pub fn lines_frames(session_id: &str, lines: &[Line]) -> Vec<Vec<u8>> {
    lines_frames_with_budget(session_id, lines, MAX_FRAME_BYTES - 1024)
}

pub fn lines_frames_with_budget(session_id: &str, lines: &[Line], budget: usize) -> Vec<Vec<u8>> {
    const PER_LINE: usize = 8 + 1 + 4;
    let id = session_id.as_bytes();
    let mut frames = Vec::new();
    let mut start = 0;
    while start < lines.len() {
        let mut size = 1 + id.len();
        let mut end = start;
        while end < lines.len() {
            let next = PER_LINE + lines[end].bytes.len();
            if end > start && size + next > budget {
                break;
            }
            size += next;
            end += 1;
        }
        let mut payload = Vec::with_capacity(size);
        payload.push(id.len() as u8);
        payload.extend_from_slice(id);
        for line in &lines[start..end] {
            payload.extend_from_slice(&line.seq.to_be_bytes());
            payload.push(line.stream);
            payload.extend_from_slice(&(line.bytes.len() as u32).to_be_bytes());
            payload.extend_from_slice(&line.bytes);
        }
        frames.push(encode(FRAME_LINES, &payload));
        start = end;
    }
    frames
}

#[derive(Clone, Debug)]
pub struct Frame {
    pub kind: u8,
    pub payload: Vec<u8>,
}

impl Frame {
    pub fn json(&self) -> Option<Map<String, Value>> {
        if self.kind != FRAME_CONTROL {
            return None;
        }
        match serde_json::from_slice::<Value>(&self.payload) {
            Ok(Value::Object(map)) => Some(map),
            _ => None,
        }
    }

    pub fn session_payload(&self) -> Option<(String, &[u8])> {
        let id_len = *self.payload.first()? as usize;
        if self.payload.len() < 1 + id_len {
            return None;
        }
        let id = String::from_utf8_lossy(&self.payload[1..1 + id_len]).into_owned();
        Some((id, &self.payload[1 + id_len..]))
    }

    pub fn lines_payload(&self) -> Option<(String, Vec<Line>)> {
        let (id, data) = self.session_payload()?;
        let mut out = Vec::new();
        let mut at = 0;
        while at < data.len() {
            if data.len() - at < 13 {
                return None;
            }
            let seq = i64::from_be_bytes(data[at..at + 8].try_into().ok()?);
            let stream = data[at + 8];
            let len = u32::from_be_bytes(data[at + 9..at + 13].try_into().ok()?) as usize;
            at += 13;
            if data.len() - at < len {
                return None;
            }
            out.push(Line { seq, stream, bytes: data[at..at + len].into() });
            at += len;
        }
        Some((id, out))
    }
}

/// Reassembles frames from a byte stream that splits them anywhere.
pub struct FrameReader {
    buffer: Vec<u8>,
    start: usize,
    limit: usize,
}

impl Default for FrameReader {
    fn default() -> Self {
        FrameReader::with_limit(MAX_FRAME_BYTES)
    }
}

#[derive(Debug)]
pub struct FrameTooLarge(pub usize);

impl FrameReader {
    /// A reader that refuses any frame longer than [limit].
    pub fn with_limit(limit: usize) -> Self {
        FrameReader { buffer: Vec::new(), start: 0, limit }
    }

    /// Changes the cap for the frames not yet taken, so the frame after a
    /// `hello` in the same chunk is held to the cap set once it is accepted.
    pub fn set_limit(&mut self, limit: usize) {
        self.limit = limit;
    }

    pub fn add(&mut self, chunk: &[u8]) -> Result<Vec<Frame>, FrameTooLarge> {
        self.push(chunk);
        let mut frames = Vec::new();
        while let Some(frame) = self.next_frame()? {
            frames.push(frame);
        }
        Ok(frames)
    }

    pub fn push(&mut self, chunk: &[u8]) {
        if self.start > self.buffer.len() / 2 {
            self.buffer.drain(..self.start);
            self.start = 0;
        }
        self.buffer.extend_from_slice(chunk);
    }

    /// The next whole frame pushed, or None until more bytes come.
    pub fn next_frame(&mut self) -> Result<Option<Frame>, FrameTooLarge> {
        let s = self.start;
        if self.buffer.len() - s < 5 {
            return Ok(None);
        }
        let len = u32::from_be_bytes(self.buffer[s + 1..s + 5].try_into().unwrap()) as usize;
        if len > self.limit {
            return Err(FrameTooLarge(len));
        }
        if self.buffer.len() - s < 5 + len {
            return Ok(None);
        }
        let frame = Frame { kind: self.buffer[s], payload: self.buffer[s + 5..s + 5 + len].to_vec() };
        self.start = s + 5 + len;
        if self.start == self.buffer.len() {
            self.buffer.clear();
            self.start = 0;
        }
        Ok(Some(frame))
    }
}

/// A session's durable identity: workspace directory plus pane id.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct SessionKey {
    pub workspace_dir: String,
    pub pane_id: String,
}

impl SessionKey {
    /// Forward slashes, no trailing
    /// slash, lowercased only on a case-insensitive file system.
    pub fn normalize_workspace_dir(path: &str, case_insensitive: bool) -> String {
        let out = path.replace('\\', "/");
        let out = out.trim_end_matches('/');
        if case_insensitive {
            out.to_lowercase()
        } else {
            out.to_string()
        }
    }

    pub fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("boardDir".into(), Value::from(self.workspace_dir.clone()));
        map.insert("paneId".into(), Value::from(self.pane_id.clone()));
        Value::Object(map)
    }

    pub fn try_decode(raw: Option<&Value>) -> Option<SessionKey> {
        let raw = raw?.as_object()?;
        let board = raw.get("boardDir")?.as_str()?;
        let pane = raw.get("paneId")?.as_str()?;
        if board.is_empty() || pane.is_empty() {
            return None;
        }
        Some(SessionKey { workspace_dir: board.into(), pane_id: pane.into() })
    }
}

impl std::fmt::Display for SessionKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}#{}", self.workspace_dir, self.pane_id)
    }
}

/// A session's info, in wire key order.
pub struct SessionInfo<'a> {
    pub session_id: &'a str,
    pub key: &'a SessionKey,
    pub pid: i64,
    pub running: bool,
    pub buffered_bytes: usize,
    pub started_at: &'a str,
    pub label: &'a str,
    pub exit_code: Option<i64>,
    pub attached: bool,
    pub kind: &'a str,
}

impl SessionInfo<'_> {
    pub fn to_json(&self) -> Map<String, Value> {
        let mut map = Map::new();
        map.insert("sessionId".into(), self.session_id.into());
        map.insert("key".into(), self.key.to_json());
        map.insert("pid".into(), self.pid.into());
        map.insert("running".into(), self.running.into());
        map.insert("bufferedBytes".into(), self.buffered_bytes.into());
        map.insert("startedAt".into(), self.started_at.into());
        map.insert("label".into(), self.label.into());
        if let Some(code) = self.exit_code {
            map.insert("exitCode".into(), code.into());
        }
        map.insert("attached".into(), self.attached.into());
        map.insert("kind".into(), self.kind.into());
        map
    }

    /// The info plus size, folder and thread.
    pub fn pty_json(&self, cols: u16, rows: u16, cwd: &str, thread: &str) -> Map<String, Value> {
        let mut map = self.to_json();
        map.insert("cols".into(), cols.into());
        map.insert("rows".into(), rows.into());
        if !cwd.is_empty() {
            map.insert("cwd".into(), cwd.into());
        }
        if !thread.is_empty() {
            map.insert("thread".into(), thread.into());
        }
        map
    }
}

/// Local time, no offset, microseconds.
pub fn iso8601_now() -> String {
    chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.6f").to_string()
}

pub(crate) fn radix36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap()
}

/// A short session id, unique within one engine.
pub fn new_session_id(counter: u64) -> String {
    let micros = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_micros() as u64).unwrap_or(0);
    let stamp = radix36(micros);
    format!("s{}{}", radix36(counter), &stamp[stamp.len().saturating_sub(5)..])
}

/// A pipe session's id: a random suffix, so a restarted engine's ids never
/// match an old `(id, seq)` cursor.
pub fn new_pipe_session_id(counter: u64) -> String {
    let suffix: String = (0..4).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
    format!("p{}{}", &new_session_id(counter)[1..], suffix)
}

/// Compact JSON for a value: no whitespace, keys in insertion order,
/// and only `"`, `\` and control characters escaped.
pub fn dart_json(value: &Value) -> String {
    let mut out = String::new();
    write_json(value, &mut out);
    out
}

fn write_json(value: &Value, out: &mut String) {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => match n.as_f64().filter(|_| n.is_f64()) {
            Some(x) => out.push_str(&dart_double(x)),
            None => out.push_str(&n.to_string()),
        },
        Value::String(s) => write_string(s, out),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Value::Object(map) => {
            out.push('{');
            for (i, (k, v)) in map.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_string(k, out);
                out.push(':');
                write_json(v, out);
            }
            out.push('}');
        }
    }
}

/// `double.toString`: the shortest digits that read back, `.0` on a whole
/// number, and an exponent below 1e-6 or from 1e21.
pub fn dart_double(x: f64) -> String {
    let sign = if x.is_sign_negative() { "-" } else { "" };
    let sci = format!("{:e}", x.abs());
    let (mantissa, exp) = sci.split_once('e').unwrap_or((&sci, "0"));
    let digits: String = mantissa.chars().filter(|c| *c != '.').collect();
    let n = exp.parse::<i64>().unwrap_or(0) + 1;
    let k = digits.len() as i64;
    let body = if k <= n && n <= 21 {
        format!("{digits}{}.0", "0".repeat((n - k) as usize))
    } else if 0 < n && n <= 21 {
        format!("{}.{}", &digits[..n as usize], &digits[n as usize..])
    } else if -6 < n && n <= 0 {
        format!("0.{}{digits}", "0".repeat((-n) as usize))
    } else {
        let e = n - 1;
        let rest = if k > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        format!("{}{rest}e{}{}", &digits[..1], if e < 0 { "-" } else { "+" }, e.abs())
    };
    format!("{sign}{body}")
}

/// JSON indented by two spaces: as [dart_json], with each list
/// item and map entry on its own line, `"key": value`, and `[]`/`{}` empty.
pub fn dart_json_indented(value: &Value) -> String {
    let mut out = String::new();
    write_indented(value, 0, &mut out);
    out
}

fn write_indented(value: &Value, depth: usize, out: &mut String) {
    let pad = |out: &mut String, depth: usize| out.push_str(&"  ".repeat(depth));
    match value {
        Value::Array(items) if !items.is_empty() => {
            out.push_str("[\n");
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                pad(out, depth + 1);
                write_indented(item, depth + 1, out);
            }
            out.push('\n');
            pad(out, depth);
            out.push(']');
        }
        Value::Object(map) if !map.is_empty() => {
            out.push_str("{\n");
            for (i, (k, v)) in map.iter().enumerate() {
                if i > 0 {
                    out.push_str(",\n");
                }
                pad(out, depth + 1);
                write_string(k, out);
                out.push_str(": ");
                write_indented(v, depth + 1, out);
            }
            out.push('\n');
            pad(out, depth);
            out.push('}');
        }
        other => write_json(other, out),
    }
}

fn write_string(s: &str, out: &mut String) {
    out.push('"');
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
}
