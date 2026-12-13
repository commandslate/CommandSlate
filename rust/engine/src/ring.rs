// A PTY's ring of recent output and the terminal modes a replay must restore.

use std::collections::VecDeque;

use base64::Engine as _;
use serde_json::{json, Value};

use crate::protocol::SESSION_RING_BYTES;

/// A bounded ring of raw output; replayed, it rebuilds the screen.
pub struct SessionRing {
    capacity: usize,
    chunks: VecDeque<Vec<u8>>,
    bytes: usize,
    pub overflowed: bool,
}

impl Default for SessionRing {
    fn default() -> Self {
        SessionRing::new(SESSION_RING_BYTES)
    }
}

impl SessionRing {
    pub fn new(capacity: usize) -> Self {
        SessionRing { capacity, chunks: VecDeque::new(), bytes: 0, overflowed: false }
    }

    /// Bytes [snapshot] returns with `modes` as the restores.
    pub fn len(&self, modes: &[u8]) -> usize {
        self.bytes + if self.overflowed { modes.len() } else { 0 }
    }

    pub fn add(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        self.chunks.push_back(chunk.to_vec());
        self.bytes += chunk.len();
        while self.bytes > self.capacity {
            let Some(first) = self.chunks.front_mut() else {
                break;
            };
            self.overflowed = true;
            if self.bytes - first.len() >= self.capacity {
                self.bytes -= first.len();
                self.chunks.pop_front();
                continue;
            }
            let excess = self.bytes - self.capacity;
            first.drain(..excess);
            self.bytes -= excess;
        }
    }

    /// The whole ring; once its start was dropped, behind the mode restores.
    pub fn snapshot(&self, modes: &[u8]) -> Vec<u8> {
        let preamble: &[u8] = if self.overflowed { modes } else { &[] };
        let mut out = Vec::with_capacity(self.bytes + preamble.len());
        out.extend_from_slice(preamble);
        for chunk in &self.chunks {
            out.extend_from_slice(chunk);
        }
        out
    }

    /// The last `max_bytes` behind the mode restores, and whether that left
    /// part of the ring out.
    pub fn tail(&self, max_bytes: usize, modes: &[u8]) -> (Vec<u8>, bool) {
        if self.bytes <= max_bytes {
            return (self.snapshot(modes), false);
        }
        let mut out = Vec::with_capacity(max_bytes + modes.len());
        out.extend_from_slice(modes);
        let mut skip = self.bytes - max_bytes;
        for chunk in &self.chunks {
            if skip >= chunk.len() {
                skip -= chunk.len();
                continue;
            }
            out.extend_from_slice(&chunk[skip..]);
            skip = 0;
        }
        (out, true)
    }

    /// Its bytes, for an upgrade to hand on.
    pub fn to_json(&self) -> Value {
        let mut all = Vec::with_capacity(self.bytes);
        for chunk in &self.chunks {
            all.extend_from_slice(chunk);
        }
        json!({"bytes": B64.encode(all), "overflowed": self.overflowed})
    }

    pub fn from_json(v: &Value) -> Self {
        let mut ring = SessionRing::default();
        ring.add(&crate::pipe::bytes_of(v.get("bytes")));
        ring.overflowed |= v.get("overflowed") == Some(&Value::Bool(true));
        ring
    }
}

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// DEC private modes worth restoring, screens first: the alternate screen
/// must be up before anything is drawn into it.
const DEC_MODES: [u32; 14] = [1049, 1047, 47, 1, 25, 1000, 1002, 1003, 1004, 1005, 1006, 1007, 1015, 2004];

const ESC: u8 = 0x1b;

/// The terminal modes a program has switched on, read from its raw output.
#[derive(Default)]
pub struct ModeTracker {
    dec: Vec<(u32, bool)>,
    kitty: Vec<i64>,
    pending: Vec<u8>,
}

impl ModeTracker {
    /// What it has seen switched on, for an upgrade to hand on.
    pub fn to_json(&self) -> Value {
        let dec: Vec<Value> = self.dec.iter().map(|(m, on)| json!([m, on])).collect();
        json!({"dec": dec, "kitty": self.kitty, "pending": B64.encode(&self.pending)})
    }

    pub fn from_json(v: &Value) -> Self {
        let list = |k: &str| v.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        ModeTracker {
            dec: list("dec").iter().filter_map(|p| Some((p.get(0)?.as_u64()? as u32, p.get(1)?.as_bool()?))).collect(),
            kitty: list("kitty").iter().filter_map(Value::as_i64).collect(),
            pending: crate::pipe::bytes_of(v.get("pending")),
        }
    }

    pub fn feed(&mut self, bytes: &[u8]) {
        let data: Vec<u8> = if self.pending.is_empty() {
            bytes.to_vec()
        } else {
            let mut joined = std::mem::take(&mut self.pending);
            joined.extend_from_slice(bytes);
            joined
        };
        let mut i = 0;
        while i < data.len() {
            if data[i] != ESC {
                i += 1;
                continue;
            }
            let Some(end) = csi_end(&data, i) else {
                if data.len() - i <= 32 {
                    self.pending.extend_from_slice(&data[i..]);
                }
                return;
            };
            if end > i {
                self.csi(&data, i + 2, end);
                i = end + 1;
            } else {
                i += 1;
            }
        }
    }

    fn set_dec(&mut self, mode: u32, on: bool) {
        match self.dec.iter_mut().find(|(m, _)| *m == mode) {
            Some(entry) => entry.1 = on,
            None => self.dec.push((mode, on)),
        }
    }

    fn csi(&mut self, data: &[u8], from: usize, final_at: usize) {
        let fin = data[final_at];
        let lead = if from < final_at { data[from] } else { 0 };
        // `?`, `>`, `<` and `=`.
        let private = matches!(lead, 0x3c..=0x3f);
        let body = &data[if private { from + 1 } else { from }..final_at];
        let params: Vec<Option<i64>> = String::from_utf8_lossy(body).split(';').map(dart_int_parse).collect();
        if lead == 0x3f && (fin == 0x68 || fin == 0x6c) {
            for mode in params.into_iter().flatten() {
                if mode > 0 && DEC_MODES.contains(&(mode as u32)) {
                    self.set_dec(mode as u32, fin == 0x68);
                }
            }
            return;
        }
        if fin != 0x75 || !matches!(lead, 0x3c..=0x3e) {
            return;
        }
        let first = params.first().copied().flatten();
        match lead {
            0x3e => self.kitty.push(first.unwrap_or(0)),
            0x3c => {
                let n = first.unwrap_or(1);
                let n = if n < 1 { 1 } else { n as usize };
                let keep = self.kitty.len().saturating_sub(n);
                self.kitty.truncate(keep);
            }
            _ => {
                if let Some(last) = self.kitty.last_mut() {
                    let flags = first.unwrap_or(0);
                    let how = if params.len() > 1 { params[1].unwrap_or(1) } else { 1 };
                    *last = match how {
                        2 => *last | flags,
                        3 => *last & !flags,
                        _ => flags,
                    };
                }
            }
        }
    }

    /// The escapes that switch the tracked modes back on.
    pub fn restore(&self) -> Vec<u8> {
        let mut out = String::new();
        for mode in &DEC_MODES {
            if self.dec.iter().any(|(m, on)| m == mode && *on) {
                out.push_str(&format!("\x1b[?{mode}h"));
            }
        }
        for flags in &self.kitty {
            out.push_str(&format!("\x1b[>{flags}u"));
        }
        out.into_bytes()
    }
}

/// `int.tryParse` on a CSI parameter: optional sign, decimal digits.
fn dart_int_parse(s: &str) -> Option<i64> {
    let t = s.trim();
    if t.is_empty() {
        return None;
    }
    t.parse::<i64>().ok()
}

/// The final byte of a CSI at `at`, `at` itself when it is not a CSI, or
/// None when the data ends first.
fn csi_end(data: &[u8], at: usize) -> Option<usize> {
    if at + 1 >= data.len() {
        return None;
    }
    if data[at + 1] != 0x5b {
        return Some(at);
    }
    for (j, &b) in data.iter().enumerate().skip(at + 2) {
        if (0x40..=0x7e).contains(&b) {
            return Some(j);
        }
        if j - at > 32 {
            return Some(at);
        }
    }
    None
}
