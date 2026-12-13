// The operator's end of `ask_operator`:
// the agent's question in its pane's `question.json`, and the answer written
// beside it as `answer.json`, both in the `cs-seq` envelope. The asking tool
// polls for an answer whose `requestId` matches.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use chrono::TimeZone;
use regex::Regex;
use serde_json::{json, Map, Value};

use crate::protocol::dart_json;
use crate::threads::{dart_local_now, ChatTarget};
use crate::workspaces::write_file;

const TIMEOUT_SECONDS: i64 = 600;

static SEQ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^<!--\s*cs-seq:\s*(\d+)\s*-->\s*").unwrap());

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// The pane a thread's agent asks from: `panes/<thread id>` in its directory.
pub fn pane_dir(target: &ChatTarget) -> PathBuf {
    target.thread_dir.join("panes").join(&target.thread_id)
}

/// A file's sequence, when it has one, and its body.
fn sequenced(content: &str) -> (Option<u64>, &str) {
    match SEQ.captures(content) {
        Some(found) => (found[1].parse().ok(), content[found[0].len()..].trim()),
        None => (None, content.trim()),
    }
}

pub(crate) fn read(file: &Path) -> Option<Map<String, Value>> {
    let content = fs::read_to_string(file).ok()?;
    match serde_json::from_str(sequenced(&content).1).ok()? {
        Value::Object(body) => Some(body),
        _ => None,
    }
}

pub(crate) fn text<'a>(of: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    of.get(key).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty())
}

/// An ISO 8601 time in epoch milliseconds: local time unless it ends in `Z`.
pub fn dart_time_ms(iso: &str) -> Option<i64> {
    let (naive, utc) = match iso.strip_suffix('Z') {
        Some(rest) => (rest, true),
        None => (iso, false),
    };
    let at = chrono::NaiveDateTime::parse_from_str(naive, "%Y-%m-%dT%H:%M:%S%.f").ok()?;
    if utc {
        return Some(at.and_utc().timestamp_millis());
    }
    chrono::Local.from_local_datetime(&at).earliest().map(|local| local.timestamp_millis())
}

/// The question the pane's agent is waiting on, as the wire carries it; None
/// when there is none, it is answered, or its window has closed. A date that
/// cannot be read is a closed window, so a stale file never holds the chat.
pub fn pending(pane: &Path, now_ms: i64) -> Option<Value> {
    let question = read(&pane.join("question.json"))?;
    let request = text(&question, "requestId")?;
    let words = text(&question, "question")?;
    let timeout =
        question.get("timeoutSeconds").and_then(Value::as_f64).filter(|seconds| *seconds > 0.0).map_or(TIMEOUT_SECONDS, |seconds| seconds as i64);
    let asked = dart_time_ms(text(&question, "askedAtIso")?)?;
    if (now_ms - asked) / 1000 >= timeout {
        return None;
    }
    let answered = read(&pane.join("answer.json")).is_some_and(|answer| text(&answer, "requestId") == Some(request));
    if answered {
        return None;
    }
    let options: Vec<Value> = question
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter_map(|option| {
            let mut out = Map::new();
            out.insert("label".into(), json!(text(option, "label")?));
            if let Some(description) = text(option, "description") {
                out.insert("description".into(), json!(description));
            }
            Some(Value::Object(out))
        })
        .collect();
    Some(json!({
        "requestId": request,
        "question": words,
        "multi": question.get("mode").and_then(Value::as_str) == Some("multi"),
        "options": options,
        "allowFreeText": question.get("allowFreeText") != Some(&Value::Bool(false)),
        "kind": text(&question, "kind").unwrap_or("question"),
        "askedAt": asked,
        "timeoutSeconds": timeout,
    }))
}

/// Whether [request] went unanswered until its window closed, with its kind:
/// Why a question expired. None while it waits, once it is answered,
/// or when the pane has moved on to another question.
pub fn expired(pane: &Path, request: &str, now_ms: i64) -> Option<String> {
    let question = read(&pane.join("question.json"))?;
    if text(&question, "requestId") != Some(request) || pending(pane, now_ms).is_some() {
        return None;
    }
    let answered = read(&pane.join("answer.json")).is_some_and(|answer| text(&answer, "requestId") == Some(request));
    (!answered).then(|| text(&question, "kind").unwrap_or("question").to_string())
}

/// Writes the operator's answer to [request]. Refused unless that question
/// is the one waiting: an answer to an old one would be read by nobody.
pub fn answer(pane: &Path, request: &str, dismissed: bool, selected: &[String], free_text: &str, now_ms: i64) -> Result<(), String> {
    let waiting = pending(pane, now_ms);
    let current = waiting.as_ref().and_then(|q| q.get("requestId")).and_then(Value::as_str);
    if current != Some(request) {
        return Err("that question is no longer waiting".into());
    }
    let mut body = Map::new();
    body.insert("requestId".into(), json!(request));
    body.insert("status".into(), json!(if dismissed { "dismissed" } else { "answered" }));
    body.insert("selected".into(), json!(if dismissed { &[] } else { selected }));
    if !dismissed && !free_text.trim().is_empty() {
        body.insert("freeText".into(), json!(free_text.trim()));
    }
    body.insert("answeredAtIso".into(), json!(dart_local_now()));
    write_sequenced(&pane.join("answer.json"), body, now_ms)
}

/// One choice of a question.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Choice {
    pub label: String,
    pub description: Option<String>,
}

impl Choice {
    pub fn new(label: &str, description: Option<&str>) -> Self {
        Self { label: label.into(), description: description.map(String::from) }
    }
}

/// Puts [question] up in [pane] and returns its
/// request id, `q-<seq>` from the same sequence as its envelope.
pub fn ask(pane: &Path, question: &str, multi: bool, choices: &[Choice], timeout_seconds: i64, kind: &str, now_ms: i64) -> Result<String, String> {
    fs::create_dir_all(pane).map_err(|e| e.to_string())?;
    let file = pane.join("question.json");
    let seq = next_seq(&file, now_ms);
    let request = format!("q-{seq}");
    let options: Vec<Value> = choices
        .iter()
        .map(|c| match c.description.as_deref().filter(|d| !d.is_empty()) {
            Some(d) => json!({"label": c.label, "description": d}),
            None => json!({"label": c.label}),
        })
        .collect();
    let body = json!({
        "requestId": request,
        "question": question,
        "mode": if multi { "multi" } else { "single" },
        "options": options,
        "allowFreeText": true,
        "timeoutSeconds": timeout_seconds,
        "askedAtIso": dart_local_now(),
        "kind": kind,
    });
    let payload = format!("<!-- cs-seq: {seq} -->\n{}", dart_json(&body));
    write_file(&file, &payload).map_err(|(_, why)| why)?;
    crate::mod_events::needs_you(pane, kind, question);
    Ok(request)
}

/// The id of the question [pane] waits on, if any.
pub fn pending_request(pane: &Path, now_ms: i64) -> Option<String> {
    Some(pending(pane, now_ms)?.get("requestId")?.as_str()?.to_string())
}

/// How the operator settled a question.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    Answered { selected: Vec<String>, free_text: Option<String> },
    Dismissed,
    Timeout,
    Busy,
}

/// The answer to [request] once one is written; None while none is.
pub fn answered(pane: &Path, request: &str) -> Option<Answer> {
    let body = read(&pane.join("answer.json"))?;
    if text(&body, "requestId") != Some(request) {
        return None;
    }
    Some(match text(&body, "status")? {
        "answered" => Answer::Answered {
            selected: body.get("selected").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect(),
            free_text: text(&body, "freeText").map(String::from),
        },
        "dismissed" => Answer::Dismissed,
        "busy" => Answer::Busy,
        _ => Answer::Timeout,
    })
}

/// One past the file's own, or a clock nonce when
/// unreadable.
fn next_seq(file: &Path, now_ms: i64) -> u64 {
    match fs::read_to_string(file) {
        Ok(was) => sequenced(&was).0.unwrap_or(0) + 1,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => 1,
        Err(_) => now_ms.max(0) as u64,
    }
}

/// Writes [body] to [file] in the `cs-seq` envelope, numbered by [next_seq].
pub(crate) fn write_sequenced(file: &Path, body: Map<String, Value>, now_ms: i64) -> Result<(), String> {
    let seq = next_seq(file, now_ms);
    let payload = format!("<!-- cs-seq: {seq} -->\n{}", dart_json(&Value::Object(body)));
    write_file(file, &payload).map_err(|(_, why)| why)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-questions-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ask(pane: &Path, request: &str, asked: &str) {
        let body = json!({
            "requestId": request,
            "question": "Which one?",
            "mode": "multi",
            "options": [{"label": "A", "description": "the first"}, {"label": " "}, {"label": "B"}],
            "allowFreeText": true,
            "timeoutSeconds": 600,
            "askedAtIso": asked,
            "kind": "question",
        });
        fs::write(pane.join("question.json"), format!("<!-- cs-seq: 4 -->\n{body}")).unwrap();
    }

    #[test]
    fn a_question_has_expired_only_once_its_window_closes_unanswered() {
        let pane = pane("expired");
        let now = chrono::Utc::now().timestamp_millis();
        ask(&pane, "q-7", &dart_local_now());
        assert_eq!(expired(&pane, "q-7", now), None, "still waiting");
        let later = now + 601_000;
        assert_eq!(expired(&pane, "q-7", later).as_deref(), Some("question"));
        assert_eq!(expired(&pane, "q-6", later), None, "the pane moved on to another question");

        ask(&pane, "q-8", &dart_local_now());
        answer(&pane, "q-8", false, &["A".into()], "", now).unwrap();
        assert_eq!(expired(&pane, "q-8", later), None, "answered in time");
    }

    #[test]
    fn a_question_waits_until_it_is_answered_and_the_answer_names_it() {
        let pane = pane("answer");
        let now = chrono::Utc::now().timestamp_millis();
        ask(&pane, "q-4", &dart_local_now());
        let waiting = pending(&pane, now).unwrap();
        assert_eq!(waiting["requestId"], "q-4");
        assert_eq!(waiting["multi"], true);
        assert_eq!(waiting["options"], json!([{"label": "A", "description": "the first"}, {"label": "B"}]));

        assert!(answer(&pane, "q-3", false, &["A".into()], "", now).is_err());
        answer(&pane, "q-4", false, &["A".into(), "B".into()], " both ", now).unwrap();
        let written = fs::read_to_string(pane.join("answer.json")).unwrap();
        assert!(written.starts_with("<!-- cs-seq: 1 -->\n{"));
        let body = read(&pane.join("answer.json")).unwrap();
        assert_eq!(body["status"], "answered");
        assert_eq!(body["selected"], json!(["A", "B"]));
        assert_eq!(body["freeText"], "both");
        assert!(pending(&pane, now).is_none());
        assert!(answer(&pane, "q-4", true, &[], "", now).is_err());
        let _ = fs::remove_dir_all(&pane);
    }

    #[test]
    fn a_question_past_its_window_or_with_no_readable_date_is_not_waiting() {
        let pane = pane("stale");
        let now = chrono::Utc::now().timestamp_millis();
        ask(&pane, "q-4", "2020-01-01T10:00:00.000");
        assert!(pending(&pane, now).is_none());
        ask(&pane, "q-4", "soon");
        assert!(pending(&pane, now).is_none());
        ask(&pane, "q-4", &dart_local_now());
        assert!(pending(&pane, now + 601_000).is_none());
        let _ = fs::remove_dir_all(&pane);
    }

    #[test]
    fn a_dismissal_carries_no_choice() {
        let pane = pane("dismiss");
        let now = chrono::Utc::now().timestamp_millis();
        ask(&pane, "q-9", &dart_local_now());
        answer(&pane, "q-9", true, &["A".into()], "ignored", now).unwrap();
        let body = read(&pane.join("answer.json")).unwrap();
        assert_eq!(body["status"], "dismissed");
        assert_eq!(body["selected"], json!([]));
        assert!(body.get("freeText").is_none());
        let _ = fs::remove_dir_all(&pane);
    }
}
