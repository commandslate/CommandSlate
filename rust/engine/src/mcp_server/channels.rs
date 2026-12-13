// The asking side of the pane file channels the blocking tools use: a request in the
// `cs-seq` envelope, its id from the same sequence, and the answer polled
// for every half second until it names that id or the wait runs out.

use std::fs;
use std::path::Path;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{Map, Value};

use crate::protocol::dart_json;
use crate::questions::dart_time_ms;

const POLL: Duration = Duration::from_millis(500);

static SEQ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^<!--\s*cs-seq:\s*(\d+)\s*-->\s*").unwrap());

/// A `cs-seq` file's body, decoded as an object.
pub fn read_body(file: &Path) -> Option<Map<String, Value>> {
    let content = fs::read_to_string(file).ok()?;
    let body = match SEQ.find(&content) {
        Some(found) => content[found.end()..].trim(),
        None => content.trim(),
    };
    match serde_json::from_str(body).ok()? {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

/// One past the file's own (0 when it has none), or a
/// clock nonce when it cannot be read.
pub fn next_seq(file: &Path) -> u64 {
    if !file.exists() {
        return 1;
    }
    match fs::read_to_string(file) {
        Ok(text) => SEQ.captures(&text).and_then(|c| c[1].parse::<u64>().ok()).unwrap_or(0) + 1,
        Err(_) => chrono::Utc::now().timestamp_millis().max(0) as u64,
    }
}

/// The `cs-seq` envelope written in place. Err is `dart_io`'s error text.
pub fn write(file: &Path, seq: u64, body: &Value) -> Result<(), String> {
    if let Some(parent) = file.parent() {
        super::dart_io::create_dir(parent)?;
    }
    super::dart_io::write(file, format!("<!-- cs-seq: {seq} -->\n{}", dart_json(body)).as_bytes())
}

/// A string field as `str()` reads it in the channels: the string, else ''.
pub fn str_of<'a>(map: &'a Map<String, Value>, key: &str) -> &'a str {
    map.get(key).and_then(Value::as_str).unwrap_or("")
}

/// `timeout is num && timeout > 0 ? timeout.toInt() : default`.
pub fn timeout_of(map: &Map<String, Value>, default: i64) -> i64 {
    map.get("timeoutSeconds").and_then(Value::as_f64).filter(|t| *t > 0.0).map_or(default, |t| t as i64)
}

/// Whether it was asked under [timeout] whole seconds ago.
pub fn open_at(iso: &str, timeout: i64) -> bool {
    match dart_time_ms(iso) {
        Some(at) =>
        // `inSeconds` truncates toward zero.
        {
            (chrono::Utc::now().timestamp_millis() - at) / 1000 < timeout
        }
        None => false,
    }
}

/// A request file's id, when it is one and still open: [valid] says
/// whether its fields decode with the expected types.
pub fn open_request(file: &Path, valid: impl Fn(&Map<String, Value>) -> bool, at_key: &str) -> Option<(String, Map<String, Value>)> {
    let body = read_body(file)?;
    if !valid(&body) {
        return None;
    }
    let id = str_of(&body, "requestId").trim().to_string();
    let open = open_at(str_of(&body, at_key), timeout_of(&body, 600));
    open.then_some((id, body))
}

/// The answer file's id, when its body decodes: [statuses] are the wire
/// names it accepts. [trimmed] is whether the class trims the id.
pub fn answer_id(file: &Path, statuses: &[&str], trimmed: bool) -> Option<(String, Map<String, Value>)> {
    let body = read_body(file)?;
    let id = body.get("requestId").and_then(Value::as_str)?;
    let id = if trimmed { id.trim() } else { id };
    let status = body.get("status").and_then(Value::as_str)?;
    (!id.is_empty() && statuses.contains(&status)).then(|| (id.to_string(), body.clone()))
}

/// `pendingRequestId`: the open request's id unless its answer is written.
pub fn pending(
    request: &Path,
    answer: &Path,
    valid: impl Fn(&Map<String, Value>) -> bool,
    at_key: &str,
    statuses: &[&str],
    trimmed: bool,
) -> Option<String> {
    let (id, _) = open_request(request, valid, at_key)?;
    match answer_id(answer, statuses, trimmed) {
        Some((answered, _)) if answered == id => None,
        _ => Some(id),
    }
}

/// Waits for the answer naming [id] once it is written,
/// None when [timeout] passes or [abort] says to stop looking.
pub fn wait(answer: &Path, id: &str, statuses: &[&str], trimmed: bool, timeout: Duration, abort: impl Fn() -> bool) -> Option<Map<String, Value>> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some((found, body)) = answer_id(answer, statuses, trimmed) {
            if found == id {
                return Some(body);
            }
        }
        if abort() {
            break;
        }
        std::thread::sleep(POLL);
    }
    None
}

/// The asked wait, clamped to the ceiling.
pub fn effective_timeout(requested: Option<i64>, ceiling: i64) -> i64 {
    let ceiling = ceiling.max(1);
    match requested {
        Some(r) if r >= 1 => r.min(ceiling),
        _ => ceiling,
    }
}
