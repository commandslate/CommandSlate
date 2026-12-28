// The chat parsers: each harness's output lines into `ChatEvent`s.

pub mod acp;
pub mod antigravity;
pub mod claude;
pub mod cli_error;
pub mod codex;
pub mod event;
pub mod grok;
pub mod slash;
pub mod todo;
pub mod usage_limit;
pub mod workflow;

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

pub use event::ChatEvent;

/// One raw CLI stdout line into its events, keeping state across lines.
pub type ChatLineParser = Box<dyn FnMut(&str) -> Vec<ChatEvent> + Send>;

/// A fresh parser for [provider], or None with no
/// headless chat backend.
pub fn line_parser(provider: &str) -> Option<ChatLineParser> {
    let mut parse = harness_parser(provider)?;
    Some(Box::new(move |line| engine_notice(line).unwrap_or_else(|| parse(line))))
}

/// A line the engine wrote into the transcript itself (`chat_mcp::unavailable`):
/// an error card the operator sees, whichever harness the chat runs.
fn engine_notice(line: &str) -> Option<Vec<ChatEvent>> {
    if !line.contains(crate::chat_mcp::NOTICE_TYPE) {
        return None;
    }
    let parsed: Value = serde_json::from_str(line).ok()?;
    if parsed.get("type")?.as_str()? != crate::chat_mcp::NOTICE_TYPE {
        return None;
    }
    let message = parsed.get("message")?.as_str()?.to_string();
    Some(vec![ChatEvent::BackendError {
        message,
        // Fatal so the chat shows it: a non-fatal error folds away once the turn has replies.
        is_fatal: true,
        retryable: false,
        notice: false,
        host_lost: false,
        lost_mid_turn: false,
    }])
}

fn harness_parser(provider: &str) -> Option<ChatLineParser> {
    match provider {
        // Slate speaks Claude Code's stream-json.
        "claude" | "slate" => {
            let mut tasks = claude::TaskTracker::new();
            Some(Box::new(move |l| claude::parse_line(l, Some(&mut tasks))))
        }
        "codex" => {
            let mut p = codex::LineParser::new();
            Some(Box::new(move |l| p.parse_line(l)))
        }
        "grok" => {
            let mut p = grok::LineParser::new();
            Some(Box::new(move |l| p.parse_line(l)))
        }
        "antigravity" => {
            let mut p = antigravity::LineParser::new();
            Some(Box::new(move |l| p.parse_line(l)))
        }
        // Muse Code speaks plain ACP, as an added agent does.
        added if added == "muse" || crate::providers::added::shaped(added) => {
            let mut p = antigravity::LineParser::added();
            Some(Box::new(move |l| p.parse_line(l)))
        }
        _ => None,
    }
}

/// Trims the JavaScript whitespace set, the BOM included.
pub fn dart_trim(s: &str) -> &str {
    s.trim_matches(|c: char| {
        matches!(c,
            '\t'..='\r' | ' ' | '\u{85}' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
            | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    })
}

/// A character in JavaScript's `\s` set.
pub fn is_js_space(c: char) -> bool {
    matches!(c,
        '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// `replaceAll(RegExp(r'\s+'), ' ')`.
pub fn collapse_js_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut run = false;
    for c in s.chars() {
        if is_js_space(c) {
            if !run {
                out.push(' ');
            }
            run = true;
        } else {
            out.push(c);
            run = false;
        }
    }
    out
}

/// A decoded JSON value as text: a string bare, anything else as written.
pub fn dart_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => dart_num_string(n),
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(a) => format!("[{}]", a.iter().map(dart_to_string).collect::<Vec<_>>().join(", ")),
        Value::Object(m) => format!("{{{}}}", m.iter().map(|(k, v)| format!("{k}: {}", dart_to_string(v))).collect::<Vec<_>>().join(", ")),
    }
}

/// `'$value'` for a map entry that may be missing (`null`).
pub fn dart_string_of(v: Option<&Value>) -> String {
    v.map_or_else(|| "null".into(), dart_to_string)
}

/// The first [units] UTF-16 code units of [s] (`substring(0, units)`), never
/// splitting a character.
pub fn utf16_prefix(s: &str, units: usize) -> &str {
    let mut seen = 0;
    for (at, c) in s.char_indices() {
        seen += c.len_utf16();
        if seen > units {
            return &s[..at];
        }
    }
    s
}

/// A JSON string, or None.
pub fn str_of(v: Option<&Value>) -> Option<&str> {
    v.and_then(Value::as_str)
}

/// A non-empty JSON string, or None.
pub fn non_empty(v: Option<&Value>) -> Option<&str> {
    str_of(v).filter(|s| !s.is_empty())
}

/// `num.toInt()`: a JSON number truncated toward zero.
pub fn num_to_int(v: Option<&Value>) -> Option<i64> {
    let n = v?;
    if let Some(i) = n.as_i64() {
        return Some(i);
    }
    if let Some(u) = n.as_u64() {
        return Some(u as i64);
    }
    n.as_f64().map(|f| f.trunc() as i64)
}

/// A JSON number as `$num` writes it: an int as is, a double with its point.
pub fn dart_num_string(n: &serde_json::Number) -> String {
    if n.is_i64() || n.is_u64() {
        return n.to_string();
    }
    let f = n.as_f64().unwrap_or(0.0);
    let s = format!("{f}");
    if s.contains('.') || s.contains('e') || s.contains("inf") || s.contains("NaN") {
        s
    } else {
        format!("{s}.0")
    }
}

/// Narrow, since a match tears the session down.
pub fn looks_like_auth_required(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)authentication required|auth[._-]?required|login[._-]required|requires login|not signed in|not logged in|sign[- ]in required|please (run )?/?login|invalid api key|authentication_failed",
        )
        .unwrap()
    })
    .is_match(text)
}

/// Narrow, since a match discards a resumable id.
pub fn looks_like_session_not_found(text: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)no conversation found with session id|no (rollout|session|thread|conversation) found|(session|thread|conversation)( id)?( \S+)? not found|unknown (session|thread|conversation)( id)?",
        )
        .unwrap()
    })
    .is_match(text)
}
