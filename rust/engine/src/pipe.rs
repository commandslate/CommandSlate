// A pipe session's line handling.

use std::collections::VecDeque;

use base64::Engine as _;
use serde_json::{json, Value};

use crate::protocol::{pipe_line_dropped_marker, Line, PIPE_BUFFER_BYTES, PIPE_MAX_LINE_BYTES};

/// Splits a byte stream on `\n`; a line past the limit becomes the
/// dropped-line marker, so no frame passes the frame limit.
pub struct LineSplitter {
    max_line_bytes: usize,
    partial: Vec<u8>,
    dropping: usize,
}

impl Default for LineSplitter {
    fn default() -> Self {
        LineSplitter::new(PIPE_MAX_LINE_BYTES)
    }
}

impl LineSplitter {
    pub fn new(max_line_bytes: usize) -> Self {
        LineSplitter { max_line_bytes, partial: Vec::new(), dropping: 0 }
    }

    pub fn add(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        let mut out = Vec::new();
        let mut start = 0;
        while let Some(at) = bytes[start..].iter().position(|&b| b == b'\n') {
            self.append(&bytes[start..start + at]);
            out.push(self.take());
            start += at + 1;
        }
        if start < bytes.len() {
            self.append(&bytes[start..]);
        }
        out
    }

    pub fn flush(&mut self) -> Option<Vec<u8>> {
        if self.dropping == 0 && self.partial.is_empty() {
            return None;
        }
        Some(self.take())
    }

    /// The line it is part way through, for an upgrade to hand on.
    pub fn to_json(&self) -> Value {
        json!({"partial": B64.encode(&self.partial), "dropping": self.dropping})
    }

    pub fn from_json(v: &Value) -> Self {
        LineSplitter {
            partial: bytes_of(v.get("partial")),
            dropping: v.get("dropping").and_then(Value::as_u64).unwrap_or(0) as usize,
            ..Default::default()
        }
    }

    fn append(&mut self, segment: &[u8]) {
        if self.dropping > 0 {
            self.dropping += segment.len();
            return;
        }
        if self.partial.len() + segment.len() > self.max_line_bytes {
            self.dropping = self.partial.len() + segment.len();
            self.partial.clear();
            return;
        }
        self.partial.extend_from_slice(segment);
    }

    fn take(&mut self) -> Vec<u8> {
        if self.dropping > 0 {
            let marker = pipe_line_dropped_marker(self.dropping).into_bytes();
            self.dropping = 0;
            return marker;
        }
        std::mem::take(&mut self.partial)
    }
}

/// The numbered lines kept for a re-attaching app.
pub struct LineBuffer {
    capacity: usize,
    lines: VecDeque<Line>,
    bytes: usize,
    next_seq: i64,
}

pub const LINE_OVERHEAD: usize = 16;

impl Default for LineBuffer {
    fn default() -> Self {
        LineBuffer::new(PIPE_BUFFER_BYTES)
    }
}

impl LineBuffer {
    pub fn new(capacity: usize) -> Self {
        LineBuffer { capacity, lines: VecDeque::new(), bytes: 0, next_seq: 1 }
    }

    pub fn last_seq(&self) -> i64 {
        self.next_seq - 1
    }

    pub fn oldest_seq(&self) -> i64 {
        self.lines.front().map_or(self.next_seq, |l| l.seq)
    }

    pub fn bytes(&self) -> usize {
        self.bytes
    }

    pub fn add(&mut self, stream: u8, bytes: Vec<u8>) -> Line {
        let line = Line { seq: self.next_seq, stream, bytes: bytes.into() };
        self.next_seq += 1;
        self.bytes += line.bytes.len() + LINE_OVERHEAD;
        self.lines.push_back(line.clone());
        while self.bytes > self.capacity && self.lines.len() > 1 {
            let dropped = self.lines.pop_front().unwrap();
            self.bytes -= dropped.bytes.len() + LINE_OVERHEAD;
        }
        line
    }

    pub fn since(&self, since_seq: i64) -> Vec<Line> {
        self.lines.iter().filter(|l| l.seq > since_seq).cloned().collect()
    }

    /// The lines kept, the newest first.
    pub fn newest_first(&self) -> impl Iterator<Item = &Line> {
        self.lines.iter().rev()
    }

    /// Lets go of every line kept, numbering on from where it was: an
    /// attach after this is told of the gap.
    pub fn release(&mut self) {
        self.lines = VecDeque::new();
        self.bytes = 0;
    }

    pub fn gap_since(&self, since_seq: i64) -> bool {
        self.last_seq() > since_seq && self.oldest_seq() > since_seq + 1
    }

    /// Its lines and numbering, for an upgrade to hand on.
    pub fn to_json(&self) -> Value {
        let lines: Vec<Value> = self.lines.iter().map(|l| json!([l.seq, l.stream, B64.encode(&l.bytes)])).collect();
        json!({"nextSeq": self.next_seq, "lines": lines})
    }

    pub fn from_json(v: &Value) -> Self {
        let mut buffer = LineBuffer::default();
        for l in v.get("lines").and_then(Value::as_array).into_iter().flatten() {
            let (Some(seq), Some(stream)) = (l.get(0).and_then(Value::as_i64), l.get(1).and_then(Value::as_u64)) else {
                continue;
            };
            buffer.next_seq = seq;
            buffer.add(stream as u8, bytes_of(l.get(2)));
        }
        buffer.next_seq = v.get("nextSeq").and_then(Value::as_i64).unwrap_or(buffer.next_seq).max(buffer.next_seq);
        buffer
    }
}

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

/// A base64 string's bytes; none for anything else.
pub fn bytes_of(v: Option<&Value>) -> Vec<u8> {
    v.and_then(Value::as_str).and_then(|s| B64.decode(s).ok()).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_released_buffer_keeps_its_numbering_and_reports_the_gap() {
        let mut buffer = LineBuffer::default();
        for n in 0..3 {
            buffer.add(0, format!("line {n}").into_bytes());
        }
        buffer.release();
        assert_eq!(buffer.bytes(), 0);
        assert_eq!(buffer.last_seq(), 3);
        assert!(buffer.since(0).is_empty());
        assert!(buffer.gap_since(0));
        assert!(!buffer.gap_since(3));
        assert_eq!(buffer.add(0, b"next".to_vec()).seq, 4);
    }

    #[test]
    fn a_handed_on_buffer_and_splitter_carry_on_where_they_were() {
        let mut buffer = LineBuffer::default();
        buffer.add(0, b"one".to_vec());
        buffer.add(1, b"two".to_vec());
        let again = LineBuffer::from_json(&buffer.to_json());
        let lines: Vec<(i64, u8, Vec<u8>)> = again.since(0).iter().map(|l| (l.seq, l.stream, l.bytes.to_vec())).collect();
        assert_eq!(lines, [(1, 0, b"one".to_vec()), (2, 1, b"two".to_vec())]);
        let mut released = LineBuffer::default();
        released.add(0, b"gone".to_vec());
        released.release();
        assert_eq!(LineBuffer::from_json(&released.to_json()).last_seq(), 1);
        let mut splitter = LineSplitter::default();
        assert!(splitter.add(b"half a li").is_empty());
        let mut again = LineSplitter::from_json(&splitter.to_json());
        assert_eq!(again.add(b"ne\n"), [b"half a line".to_vec()]);
    }
}
