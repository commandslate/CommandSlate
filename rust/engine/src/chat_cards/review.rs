// ticket_ready_for_review's card: whether it
// needs the operator, the agent's summary, how to test it, and where the
// ticket went.

use serde_json::{json, Map, Value};

pub const TOOL: &str = "ticket_ready_for_review";

/// The answers the card is drawn for: the signal reached the app. Anything
/// else (a refusal) stays a plain step.
const STATUSES: [&str; 7] = ["ok", "ruleOff", "noSuchStatus", "notConnected", "failed", "uncertain", "timeout"];

/// What the call asked: the card's `review` while it runs.
pub fn from_args(args: &Map<String, Value>) -> Value {
    let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let mut r = Map::new();
    if arg("reason") == Some("needs_human") {
        r.insert("needsYou".into(), json!(true));
    }
    for key in ["summary", "howToTest"] {
        if let Some(v) = arg(key) {
            r.insert(key.into(), json!(v));
        }
    }
    Value::Object(r)
}

/// The ready-for-review [result], with what was [asked]: the answered
/// card's `review`, or None for an answer the card is not drawn for.
pub fn answered(mut asked: Map<String, Value>, result: &str) -> Option<Value> {
    let answer: Map<String, Value> = serde_json::from_str(result).ok()?;
    let status = answer.get("status")?.as_str()?;
    if !STATUSES.contains(&status) {
        return None;
    }
    asked.insert("status".into(), json!(status));
    // `'${json['key'] ?? ''}'`: whatever it is, as text.
    let text = |k: &str| match answer.get(k) {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) => Some(v.to_string()),
    };
    if let Some(key) = text("key") {
        asked.insert("ticket".into(), json!(key));
    }
    if let Some(at) = text("ticketStatus") {
        asked.insert("ticketStatus".into(), json!(at));
    }
    if answer.get("moved") == Some(&json!(true)) {
        asked.insert("moved".into(), json!(true));
    }
    Some(Value::Object(asked))
}
