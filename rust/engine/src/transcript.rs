// A thread chat's transcript records: one JSON object per
// line, version 1, and what a rewind hid. The app writes them, and the
// engine for the chats it runs.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::OnceLock;

use chrono::{Duration, Local, NaiveDate, TimeZone};
use regex::Regex;
use serde_json::{Map, Value};

use crate::chat::dart_trim;
use crate::link_chat_feed::dart_lines;

pub const RECORD_VERSION: i64 = 1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordKind {
    Turn,
    Raw,
    TurnEnd,
    Artifact,
    Rewind,
    RewindUndo,
    /// What the operator brought into the conversation from a side chat or
    /// a fork: shown at once, and given to the agent with its next turn.
    Brought,
    /// Where a fork's own conversation starts: everything before it was
    /// copied from the thread it was forked from.
    Fork,
    /// Where the thread moved to this harness: everything before it was
    /// carried over from the harness it ran on until then.
    Handoff,
}

impl RecordKind {
    pub fn from_wire(v: Option<&Value>) -> Option<RecordKind> {
        Some(match v?.as_str()? {
            "turn" => RecordKind::Turn,
            "raw" => RecordKind::Raw,
            "turn_end" => RecordKind::TurnEnd,
            "artifact" => RecordKind::Artifact,
            "rewind" => RecordKind::Rewind,
            "rewind_undo" => RecordKind::RewindUndo,
            "brought" => RecordKind::Brought,
            "fork" => RecordKind::Fork,
            "handoff" => RecordKind::Handoff,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Record {
    pub kind: RecordKind,
    pub provider: String,
    /// Epoch ms, UTC; 0 when the line had no readable time.
    pub at: i64,
    pub role: Option<String>,
    pub text: Option<String>,
    /// For a raw record, the stdout line verbatim; empty for a cursor-only one.
    pub line: Option<String>,
    pub sid: Option<String>,
    pub seq: Option<i64>,
    /// For a turn its id; for a rewind the turn rewound to.
    pub id: Option<String>,
    /// For a brought or fork record, where it came from: `kind` (`side` or
    /// `fork`), and the thread or side chat with its title.
    pub from: Option<Value>,
    /// For an operator's turn, the other threads it referred to (tref1), as
    /// the wire's `ThreadRef`s.
    pub thread_refs: Vec<Value>,
    /// For a turn the engine sent, the model and reasoning level it went to
    /// the agent on; None for a turn that joined the reply in flight.
    pub on: Option<crate::providers::Pick>,
    /// For a turn's end, the account slot the chat ran on, when it was noted.
    pub account: Option<String>,
}

impl Record {
    pub fn is_relay(&self) -> bool {
        self.role.as_deref() == Some("relay")
    }

    /// None for a line this build does not
    /// understand (a half-written last line after a hard kill).
    pub fn try_parse(json_line: &str) -> Option<Record> {
        if dart_trim(json_line).is_empty() {
            return None;
        }
        let Ok(Value::Object(mut m)) = serde_json::from_str::<Value>(json_line) else {
            return None;
        };
        // Compared as a number: 1.0 is the version too.
        if m.get("v").and_then(Value::as_f64) != Some(RECORD_VERSION as f64) {
            return None;
        }
        let kind = RecordKind::from_wire(m.get("kind"))?;
        // Moved out, not copied: these two are nearly all of a record.
        let mut taken = |k: &str| match m.get_mut(k) {
            Some(Value::String(v)) => Some(std::mem::take(v)),
            _ => None,
        };
        let text = taken("text");
        let line = taken("line");
        let s = |k: &str| m.get(k).and_then(Value::as_str).map(str::to_string);
        if kind == RecordKind::Turn && text.is_none() {
            return None;
        }
        if kind == RecordKind::Raw && line.is_none() {
            return None;
        }
        let id = s("id");
        if kind == RecordKind::Rewind && id.is_none() {
            return None;
        }
        if kind == RecordKind::Artifact && !artifact_has_path(&m) {
            return None;
        }
        let from = m.get("from").filter(|f| f.is_object()).cloned();
        if matches!(kind, RecordKind::Brought | RecordKind::Fork | RecordKind::Handoff) && (text.is_none() || from.is_none()) {
            return None;
        }
        Some(Record {
            kind,
            provider: s("provider").unwrap_or_default(),
            at: dart_value_string(m.get("ts")).and_then(|t| dart_parse_millis(&t)).unwrap_or(0),
            role: s("role"),
            text,
            line,
            sid: s("sid"),
            seq: m.get("seq").and_then(int_of),
            id,
            from,
            thread_refs: if kind == RecordKind::Turn { thread_refs_of(&m) } else { Vec::new() },
            on: if kind == RecordKind::Turn { pick_of(&m) } else { None },
            account: if kind == RecordKind::TurnEnd { s("account").filter(|a| !a.is_empty()) } else { None },
        })
    }
}

/// Under this much text a transcript is parsed on the caller's thread alone.
const PARALLEL_FROM: usize = 1 << 20;
/// The most threads one transcript is parsed on: the engine has other work.
const PARSERS: usize = 4;

/// Every record of [text], in order. A long transcript is parsed on several
/// threads, each given whole lines.
pub fn parse_all(text: &str) -> Vec<Record> {
    let parsers = std::thread::available_parallelism().map_or(1, |n| n.get()).min(PARSERS);
    if text.len() < PARALLEL_FROM || parsers < 2 {
        return parse_lines(text);
    }
    let mut parts = split_at_lines(text, parsers).into_iter();
    let first = parts.next().unwrap_or_default();
    std::thread::scope(|scope| {
        let rest: Vec<_> = parts.map(|part| scope.spawn(move || parse_lines(part))).collect();
        let mut records = parse_lines(first);
        for part in rest {
            records.extend(part.join().unwrap_or_else(|panic| std::panic::resume_unwind(panic)));
        }
        records
    })
}

fn parse_lines(text: &str) -> Vec<Record> {
    dart_lines(text).into_iter().filter_map(Record::try_parse).collect()
}

/// [text] in at most [parts] pieces of about the same size, each but the last
/// ending in a newline.
fn split_at_lines(text: &str, parts: usize) -> Vec<&str> {
    let size = text.len() / parts.max(1) + 1;
    let mut out = Vec::with_capacity(parts);
    let mut rest = text;
    while rest.len() > size {
        let Some(at) = memchr::memchr(b'\n', &rest.as_bytes()[size..]) else { break };
        let (part, after) = rest.split_at(size + at + 1);
        out.push(part);
        rest = after;
    }
    if !rest.is_empty() {
        out.push(rest);
    }
    out
}

/// What [since_operator] reads first from the end of a transcript; each
/// further read doubles it.
const TAIL: u64 = 256 << 10;

/// The records of the transcript at [path] from the operator's newest turn
/// on, read from its end; all of them when it has no such turn. That turn
/// commits any rewind before it and is past any fork or handoff mark before
/// it, so what the next turn carries ahead of it depends on nothing older.
/// None when that does not hold (a rewind, fork or handoff came after it) or
/// the file cannot be read this way: the whole of it has to be.
pub fn since_operator(path: &Path) -> Option<Vec<Record>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    // What is not parsed yet, up to a line already parsed; `from` is where it starts.
    let (mut held, mut from, mut size) = (Vec::new(), len, TAIL);
    let mut newest_first = Vec::new();
    loop {
        let start = from.saturating_sub(size);
        let mut chunk = vec![0; usize::try_from(from - start).ok()?];
        file.seek(SeekFrom::Start(start)).ok()?;
        file.read_exact(&mut chunk).ok()?;
        chunk.append(&mut held);
        held = chunk;
        (from, size) = (start, size * 2);
        // A piece that starts mid-file starts mid-line: that line waits for the next read.
        let whole = if from == 0 {
            0
        } else {
            match memchr::memchr(b'\n', &held) {
                Some(at) => at + 1,
                None => continue,
            }
        };
        for line in std::str::from_utf8(&held[whole..]).ok()?.lines().rev() {
            let Some(record) = Record::try_parse(line) else { continue };
            if matches!(record.kind, RecordKind::Rewind | RecordKind::Fork | RecordKind::Handoff) {
                return None;
            }
            let operators = record.kind == RecordKind::Turn && !record.is_relay();
            newest_first.push(record);
            if operators {
                newest_first.reverse();
                return Some(newest_first);
            }
        }
        if from == 0 {
            newest_first.reverse();
            return Some(newest_first);
        }
        held.truncate(whole);
    }
}

/// A turn's `model` and `effort`, when it names either.
fn pick_of(m: &Map<String, Value>) -> Option<crate::providers::Pick> {
    let named = |key: &str| m.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    let pick = crate::providers::Pick { model: named("model"), effort: named("effort") };
    (!pick.is_empty()).then_some(pick)
}

/// A turn's `threadRefs`, each with the id and title a chip needs; any other
/// entry is left out.
fn thread_refs_of(m: &Map<String, Value>) -> Vec<Value> {
    let named = |r: &&Value| ["threadId", "title"].iter().all(|key| r.get(key).is_some_and(Value::is_string));
    m.get("threadRefs").and_then(Value::as_array).map(|all| all.iter().filter(named).cloned().collect()).unwrap_or_default()
}

/// A JSON number written as an integer.
fn int_of(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) if !n.is_f64() => n.as_i64(),
        _ => None,
    }
}

fn artifact_has_path(m: &Map<String, Value>) -> bool {
    m.get("artifact").and_then(Value::as_object).and_then(|a| a.get("path")).and_then(Value::as_str).is_some_and(|p| !p.is_empty())
}

/// A transcript `ts` value as text, for the kinds a timestamp parse accepts.
pub(crate) fn dart_value_string(v: Option<&Value>) -> Option<String> {
    match v? {
        Value::String(s) => Some(s.clone()),
        Value::Number(n) => Some(n.to_string()),
        _ => None,
    }
}

/// [s] in epoch milliseconds: ISO 8601 with some latitude (a space for `T`, no separators, up to six fraction digits kept),
/// and local time when there is no zone.
pub fn dart_parse_millis(s: &str) -> Option<i64> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(concat!(
            r"^([+-]?[0-9]{4,6})-?([0-9][0-9])-?([0-9][0-9])",
            r"(?:[ T]([0-9][0-9])(?::?([0-9][0-9])(?::?([0-9][0-9])(?:[.,]([0-9]+))?)?)?",
            r"( ?[zZ]| ?([-+])([0-9][0-9])(?::?([0-9][0-9]))?)?)?$",
        ))
        .unwrap()
    });
    let c = re.captures(s)?;
    let num = |i: usize| -> i64 { c.get(i).map_or(0, |m| m.as_str().parse().unwrap_or(0)) };
    let year = num(1);
    let (month, day) = (num(2), num(3));
    let micros_frac = c.get(7).map_or(0, |m| {
        let digits = m.as_str().as_bytes();
        (0..6).fold(0i64, |acc, i| acc * 10 + digits.get(i).map_or(0, |d| i64::from(d - b'0')))
    });
    // Out-of-range parts roll over.
    let months = year * 12 + (month - 1);
    let base = NaiveDate::from_ymd_opt(i32::try_from(months.div_euclid(12)).ok()?, u32::try_from(months.rem_euclid(12) + 1).ok()?, 1)?
        .and_hms_opt(0, 0, 0)?;
    let naive = base
        + Duration::days(day - 1)
        + Duration::hours(num(4))
        + Duration::minutes(num(5))
        + Duration::seconds(num(6))
        + Duration::microseconds(micros_frac);
    let micros = match c.get(8) {
        None => Local.from_local_datetime(&naive).earliest()?.timestamp_micros(),
        Some(_) => {
            let utc = naive.and_utc().timestamp_micros();
            match c.get(9).map(|m| m.as_str()) {
                Some(sign) => {
                    let offset = (num(10) * 60 + num(11)) * 60_000_000;
                    if sign == "-" {
                        utc + offset
                    } else {
                        utc - offset
                    }
                }
                None => utc,
            }
        }
    };
    // Milliseconds floor.
    Some(micros.div_euclid(1000))
}

/// Whether a relay line starts a turn, with no parser: raw output or a boundary follows the
/// relay before the next turn, or it is the last record.
fn relay_starts_turn(records: &[Record], at: usize) -> bool {
    for r in &records[at + 1..] {
        match r.kind {
            RecordKind::Raw if r.line.as_deref().unwrap_or("").is_empty() => continue,
            RecordKind::Raw | RecordKind::TurnEnd => return true,
            RecordKind::Turn => return false,
            RecordKind::Artifact | RecordKind::Rewind | RecordKind::RewindUndo | RecordKind::Brought | RecordKind::Fork | RecordKind::Handoff => {
                continue
            }
        }
    }
    true
}

/// For each record, whether it is a turn that opened an agent
/// turn.
pub fn turn_starts(records: &[Record]) -> Vec<bool> {
    let mut starts = vec![false; records.len()];
    let mut open = false;
    for (i, r) in records.iter().enumerate() {
        match r.kind {
            RecordKind::Turn => {
                if r.is_relay() && !relay_starts_turn(records, i) {
                    continue;
                }
                if !open {
                    starts[i] = true;
                }
                open = true;
            }
            RecordKind::TurnEnd => open = false,
            _ => {}
        }
    }
    starts
}

/// Which records a rewind hid.
/// `rewind_undo` puts back the last; the next turn commits it.
pub fn rewound(records: &[Record]) -> Vec<bool> {
    rewound_with_pending(records).0
}

/// The log ends on a rewind no
/// turn has committed yet.
pub fn pending_rewind(records: &[Record]) -> bool {
    rewound_with_pending(records).1
}

fn rewound_with_pending(records: &[Record]) -> (Vec<bool>, bool) {
    let mut hidden = vec![false; records.len()];
    let starts = turn_starts(records);
    let mut open: Vec<Vec<usize>> = Vec::new();
    for (i, r) in records.iter().enumerate() {
        match r.kind {
            RecordKind::Rewind => {
                let Some(at) = (0..i).rev().find(|&j| {
                    let t = &records[j];
                    !hidden[j] && t.kind == RecordKind::Turn && !t.is_relay() && t.id == r.id
                }) else {
                    continue;
                };
                let mut newly = Vec::new();
                for (k, h) in hidden.iter_mut().enumerate().take(i).skip(at) {
                    if !*h {
                        *h = true;
                        newly.push(k);
                    }
                }
                open.push(newly);
            }
            RecordKind::RewindUndo => {
                if let Some(newly) = open.pop() {
                    for k in newly {
                        hidden[k] = false;
                    }
                }
            }
            RecordKind::Turn if starts[i] || !r.is_relay() => open.clear(),
            _ => {}
        }
    }
    let pending = !open.is_empty();
    (hidden, pending)
}
