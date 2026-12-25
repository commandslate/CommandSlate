//! What the operator brings into a thread's conversation from beside it: a
//! side chat's answer, or a fork's outcome. It is a `brought` record in the
//! transcript, shown at once as a card that names where it came from. The
//! agent is given it ahead of its next turn; nothing here starts one.

use serde_json::{json, Value};

use crate::thread_brief::render;
use crate::transcript::{self, Record, RecordKind};

/// Where what was brought in came from.
#[derive(Clone, Copy, Debug)]
pub enum Source<'a> {
    SideChat { id: &'a str, title: &'a str },
    Fork { thread_id: &'a str, title: &'a str },
}

impl Source<'_> {
    /// The record's `from`, as the chat's card reads it.
    pub fn to_json(&self) -> Value {
        match self {
            Source::SideChat { id, title } => json!({"kind": "side", "id": id, "title": title}),
            Source::Fork { thread_id, title } => json!({"kind": "fork", "threadId": thread_id, "title": title}),
        }
    }
}

/// The transcript line that puts [text] into the conversation.
pub fn record(provider: &str, source: &Source, text: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": crate::threads::dart_utc_now(),
        "provider": provider,
        "kind": "brought",
        "text": text,
        "from": source.to_json(),
    }))
}

/// What was brought in since the agent's last turn began, oldest first: a
/// rewind's hidden records left out.
pub fn pending(transcript_text: &str) -> Vec<Record> {
    pending_in(transcript_text.lines().filter_map(Record::try_parse).collect())
}

/// [pending] of a transcript's records, or of those from the operator's
/// newest turn on ([transcript::since_operator]).
pub fn pending_in(records: Vec<Record>) -> Vec<Record> {
    let hidden = transcript::rewound(&records);
    let starts = transcript::turn_starts(&records);
    let after =
        records.iter().enumerate().rposition(|(i, r)| !hidden[i] && r.kind == RecordKind::Turn && (starts[i] || !r.is_relay())).map_or(0, |i| i + 1);
    records.into_iter().enumerate().skip(after).filter(|(i, r)| !hidden[*i] && r.kind == RecordKind::Brought).map(|(_, r)| r).collect()
}

/// What goes ahead of the agent's next turn for [pending], or None when
/// nothing waits.
pub fn brief(pending: &[Record]) -> Option<String> {
    if pending.is_empty() {
        return None;
    }
    let mut out = render("brought/intro", &[]);
    for r in pending {
        let from = |key: &str| r.from.as_ref().and_then(|f| f.get(key)).and_then(Value::as_str).unwrap_or_default();
        let key = if from("kind") == "fork" { "brought/fork" } else { "brought/side_chat" };
        out.push_str("\n\n");
        out.push_str(&render(key, &[("title", from("title")), ("text", r.text.as_deref().unwrap_or_default().trim())]));
    }
    out.push_str("\n\n");
    out.push_str(&render("brought/outro", &[]));
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thread_chat::user_turn_record;

    fn side(text: &str) -> String {
        record("claude", &Source::SideChat { id: "sc-1", title: "Why two caches?" }, text)
    }

    #[test]
    fn what_was_brought_in_waits_for_the_next_turn_and_goes_once() {
        let mut lines = vec![user_turn_record("claude", "first ask", Some("u-1")), side("One is per thread.")];
        let fork = Source::Fork { thread_id: "t-2", title: "Try sqlite" };
        lines.push(record("claude", &fork, "It works, on its own branch."));
        let text = lines.join("\n");
        let waiting = pending(&text);
        assert_eq!(waiting.len(), 2);
        let brief = brief(&waiting).unwrap();
        assert!(brief.contains("title=\"Why two caches?\""), "{brief}");
        assert!(brief.contains("One is per thread."), "{brief}");
        assert!(brief.contains("<brought from=\"fork\" title=\"Try sqlite\">"), "{brief}");
        assert!(!brief.contains("{{"), "{brief}");
        // The operator's next message carries it; after that nothing waits.
        lines.push(user_turn_record("claude", "second ask", Some("u-2")));
        assert!(pending(&lines.join("\n")).is_empty());
        assert_eq!(super::brief(&[]), None);
    }

    #[test]
    fn a_rewind_takes_what_was_brought_in_after_the_message_with_it() {
        let lines = [
            user_turn_record("claude", "first ask", Some("u-1")),
            user_turn_record("claude", "second ask", Some("u-2")),
            side("Hidden by the rewind."),
            crate::rewind::rewind_record("claude", "u-2"),
            side("Brought in after it."),
        ];
        let waiting = pending(&lines.join("\n"));
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].text.as_deref(), Some("Brought in after it."));
    }

    #[test]
    fn a_brought_record_reads_as_a_card_in_the_chat_and_opens_no_turn() {
        let lines = [
            user_turn_record("claude", "first ask", Some("u-1")),
            r#"{"v":1,"ts":"2026-12-05T10:00:01.000Z","provider":"claude","kind":"turn_end"}"#.to_string(),
            side("One is per thread."),
        ];
        let chat = crate::team::project_desk_chat("claude", &lines.join("\n"), None, Vec::new()).unwrap();
        let card = chat.messages.last().unwrap();
        assert_eq!(card.kind, crate::link_chat::Kind::Relay);
        assert_eq!(card.text, "One is per thread.");
        assert_eq!(chat.extras[&card.id]["brought"], json!({"kind": "side", "id": "sc-1", "title": "Why two caches?"}));
        assert!(!chat.working);
    }
}
