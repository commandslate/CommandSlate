//! A thread handed from one harness to another keeps its conversation.
//!
//! Each harness writes its own transcript, so a move used to open on an empty
//! chat. The conversation is carried instead: the transcript the thread is
//! moving to becomes the one it is leaving, then a `handoff` record, the mark
//! its own turns start from. Every line keeps the provider that wrote it, and
//! is read by that harness's parser. The first turn after the mark goes out
//! in a fresh session with the `handoff/replay` brief, as a fork's does.

use std::collections::HashSet;
use std::io::Write;

use serde_json::{json, Value};

use crate::threads::{self, ChatTarget};
use crate::transcript::{Record, RecordKind};

/// A harness as a person names it.
pub fn name(provider: &str) -> &str {
    crate::providers::get(provider).map_or(provider, |p| p.name)
}

/// The harness whose transcript [text] is, when a conversation was carried
/// into it: the one its newest `handoff` mark moved the thread to.
pub fn owner(text: &str) -> Option<String> {
    if !text.contains(r#""kind":"handoff""#) {
        return None;
    }
    text.lines().rev().filter_map(Record::try_parse).find(|r| r.kind == RecordKind::Handoff).map(|r| r.provider)
}

/// [text] without the lines other harnesses wrote, for a reader of what
/// this transcript's own harness last said about itself.
pub fn own_lines(text: &str) -> std::borrow::Cow<'_, str> {
    let Some(owner) = owner(text) else {
        return text.into();
    };
    let own = |line: &&str| Record::try_parse(line).is_some_and(|r| r.provider == owner);
    text.lines().filter(own).collect::<Vec<_>>().join("\n").into()
}

/// One transcript line as another harness's transcript keeps it: a raw line
/// loses its place in the engine session that wrote it, and one that only
/// held that place is dropped. Two copies of a line come out the same.
fn carried(line: &str) -> Option<(String, Record)> {
    let record = Record::try_parse(line)?;
    if record.kind != RecordKind::Raw {
        return Some((line.to_string(), record));
    }
    if record.line.as_deref().unwrap_or_default().is_empty() {
        return None;
    }
    if record.sid.is_none() && record.seq.is_none() {
        return Some((line.to_string(), record));
    }
    let mut value: Value = serde_json::from_str(line).ok()?;
    let fields = value.as_object_mut()?;
    fields.remove("sid");
    fields.remove("seq");
    Some((crate::protocol::dart_json(&value), record))
}

fn mark(from: &str, to: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": to,
        "kind": "handoff",
        "text": format!("Moved from {} to {}", name(from), name(to)),
        "from": {"from": from, "to": to},
    }))
}

/// The mark a thread moved here from the computer named [computer] (tmove1)
/// opens its own turns from: the same harness either side, so its words
/// name the computers, [here] being what that one calls this one (empty
/// when it is not known).
fn computer_mark(provider: &str, computer: &str, here: &str) -> String {
    let mut from = json!({"from": provider, "to": provider, "computer": computer});
    let text = if here.is_empty() {
        format!("Moved from {computer}")
    } else {
        from["toComputer"] = json!(here);
        format!("Moved from {computer} to {here}")
    };
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "handoff",
        "text": text,
        "from": from,
    }))
}

/// The mark a thread moved into the project [project] (home1) opens its own
/// turns from: the same harness either side, on a fresh session, since its
/// folder moved and the harness keys a resume by the folder. [files] says
/// where the thread's own files are now, for its brief; None when they went
/// with its folder.
pub fn project_mark(provider: &str, project: &str, files: Option<&str>) -> String {
    let mut from = json!({"from": provider, "to": provider, "project": project});
    if let Some(files) = files {
        from["files"] = files.into();
    }
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "handoff",
        "text": format!("Moved to {project}"),
        "from": from,
    }))
}

/// What a move's brief says of the thread's files when they went with its folder.
pub const FOLDER_MOVED: &str =
    "The thread's own folder moved with it, so paths in the conversation that point into its old folder now live under the new one.";

/// The transcript a thread moved here from another computer (tmove1) opens
/// on: [text], the transcript it had there, each line as [carried] keeps it,
/// a turn the move cut short closed, then the mark naming [computer] and
/// [here], this computer as that one knows it. Its first turn here goes out
/// in a fresh session briefed with the conversation.
pub fn moved_transcript(provider: &str, text: &str, computer: &str, here: &str) -> String {
    let lines: Vec<(String, Record)> = text.lines().filter_map(carried).collect();
    let mut out: Vec<String> = lines.iter().map(|(line, _)| line.clone()).collect();
    let open = lines.iter().fold(false, |open, (_, r)| match r.kind {
        RecordKind::Turn => true,
        RecordKind::TurnEnd => false,
        _ => open,
    });
    if open {
        out.push(crate::protocol::dart_json(&json!({"v": 1, "ts": threads::dart_utc_now(), "provider": provider, "kind": "turn_end"})));
    }
    out.push(computer_mark(provider, computer, here));
    out.join("\n") + "\n"
}

/// The transcript [to] opens on after the thread moves there from [from],
/// given what each holds: None when nothing was said on [from], or when what
/// was said is already where it ends ([to]'s own, with nothing after it).
///
/// What [to] held from an earlier stay is in [from]'s already when the thread
/// was carried each time; a line only [to] has (a thread moved before
/// conversations were carried) is kept, in the order the lines were written.
pub fn carried_transcript(from: &str, from_text: &str, to: &str, to_text: &str) -> Option<String> {
    let mut lines: Vec<(String, Record)> = from_text.lines().filter_map(carried).collect();
    // A move the operator made and left without a word is no part of the conversation.
    while lines.last().is_some_and(|(_, r)| r.kind == RecordKind::Handoff) {
        lines.pop();
    }
    if !lines.iter().any(|(_, r)| r.kind == RecordKind::Turn) {
        return None;
    }
    if lines.last().is_some_and(|(_, r)| r.provider == to) {
        return None;
    }
    let have: HashSet<&str> = lines.iter().map(|(line, _)| line.as_str()).collect();
    let own: Vec<(String, Record)> =
        to_text.lines().filter_map(carried).filter(|(line, r)| r.kind != RecordKind::Handoff && !have.contains(line.as_str())).collect();
    if !own.is_empty() {
        lines.extend(own);
        lines.sort_by_key(|(_, r)| r.at);
    }
    let mut out: Vec<String> = lines.iter().map(|(line, _)| line.clone()).collect();
    // A turn the move cut short is closed, so the chat does not read as working.
    let open = lines.iter().fold(false, |open, (_, r)| match r.kind {
        RecordKind::Turn => true,
        RecordKind::TurnEnd => false,
        _ => open,
    });
    if open {
        out.push(crate::protocol::dart_json(&json!({"v": 1, "ts": threads::dart_utc_now(), "provider": from, "kind": "turn_end"})));
    }
    out.push(mark(from, to));
    Some(out.join("\n") + "\n")
}

/// Carries the conversation from [from]'s transcript into [to]'s. True when
/// [to] now opens on it, and so starts in a fresh session.
pub fn carry(from: &ChatTarget, to: &ChatTarget) -> std::io::Result<bool> {
    let read = |target: &ChatTarget| std::fs::read_to_string(target.transcript()).unwrap_or_default();
    let Some(text) = carried_transcript(&from.provider, &read(from), &to.provider, &read(to)) else {
        return Ok(false);
    };
    let path = to.transcript();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension(format!("ndjson.tmp-{}", std::process::id()));
    let mut file = std::fs::File::create(&tmp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    std::fs::rename(&tmp, &path)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(provider: &str, ts: &str, text: &str) -> String {
        json!({"v": 1, "ts": ts, "provider": provider, "kind": "turn", "role": "user", "text": text, "id": text}).to_string()
    }

    fn raw(provider: &str, ts: &str, line: &str, seq: i64) -> String {
        json!({"v": 1, "ts": ts, "provider": provider, "kind": "raw", "line": line, "sid": "s", "seq": seq}).to_string()
    }

    fn end(provider: &str, ts: &str) -> String {
        json!({"v": 1, "ts": ts, "provider": provider, "kind": "turn_end"}).to_string()
    }

    const GROK_SAID: &str = r#"{"type":"text","data":"From Grok."}"#;
    const GROK_END: &str = r#"{"type":"end","stopReason":"end_turn","sessionId":"g"}"#;

    fn on_grok() -> String {
        [
            turn("grok", "2026-12-06T10:00:00.000Z", "first"),
            raw("grok", "2026-12-06T10:00:01.000Z", GROK_SAID, 1),
            raw("grok", "2026-12-06T10:00:02.000Z", GROK_END, 2),
            end("grok", "2026-12-06T10:00:03.000Z"),
        ]
        .join("\n")
    }

    fn said(provider: &str, text: &str) -> Vec<(crate::link_chat::Kind, String)> {
        let chat = crate::team::project_desk_chat(provider, text, None, Vec::new()).unwrap();
        chat.messages.iter().map(|m| (m.kind, m.text.clone())).collect()
    }

    #[test]
    fn a_move_carries_every_message_and_briefs_the_next_agent_once() {
        use crate::link_chat::Kind;
        let claude = carried_transcript("grok", &on_grok(), "claude", "").unwrap();
        // Grok's lines read as Grok wrote them, in Claude's transcript.
        let messages = said("claude", &claude);
        assert!(messages.contains(&(Kind::User, "first".into())));
        assert!(messages.contains(&(Kind::Assistant, "From Grok.".into())));
        assert!(matches!(messages.last(), Some((Kind::Relay, text)) if text == "Moved from xAI Grok to Claude Code"));
        let brief = crate::thread_fork::replay_brief("claude", &claude).unwrap();
        assert!(brief.contains("from xAI Grok to you, Claude Code") && brief.contains("From Grok."));
        // Once a turn has gone out, the conversation is the session's own.
        let next = format!("{claude}{}\n", turn("claude", "2026-12-06T11:00:00.000Z", "second"));
        assert_eq!(crate::thread_fork::replay_brief("claude", &next), None);
    }

    #[test]
    fn moving_back_keeps_both_stays_and_nothing_twice() {
        use crate::link_chat::Kind;
        let claude = carried_transcript("grok", &on_grok(), "claude", "").unwrap();
        let claude = format!(
            "{claude}{}\n{}\n{}\n",
            turn("claude", "2026-12-06T11:00:00.000Z", "second"),
            raw("claude", "2026-12-06T11:00:01.000Z", r#"{"type":"assistant","message":{"content":[{"type":"text","text":"From Claude."}]}}"#, 1),
            end("claude", "2026-12-06T11:00:02.000Z"),
        );
        // Grok still holds its first stay: the carried copy is not added to it.
        let grok = carried_transcript("claude", &claude, "grok", &on_grok()).unwrap();
        let messages = said("grok", &grok);
        let count = |kind: Kind, text: &str| messages.iter().filter(|m| **m == (kind, text.to_string())).count();
        assert_eq!((count(Kind::User, "first"), count(Kind::Assistant, "From Grok.")), (1, 1));
        assert_eq!((count(Kind::User, "second"), count(Kind::Assistant, "From Claude.")), (1, 1));
        assert!(crate::thread_fork::replay_brief("grok", &grok).unwrap().contains("From Claude."));
        // What the transcript says of its own harness leaves Claude's lines out.
        assert_eq!(owner(&grok).as_deref(), Some("grok"));
        let own = own_lines(&grok);
        assert!(own.contains("From Grok.") && !own.contains("From Claude."));
    }

    #[test]
    fn a_thread_moved_from_another_computer_carries_its_conversation_and_names_the_computer() {
        use crate::link_chat::Kind;
        let open = [turn("grok", "2026-12-06T10:00:00.000Z", "first"), raw("grok", "2026-12-06T10:00:01.000Z", GROK_SAID, 1)].join("\n");
        let moved = moved_transcript("grok", &open, "Studio Mac", "Linux box");
        // The engine session that wrote a raw line is not this computer's.
        assert!(!moved.contains(r#""sid""#));
        let kinds: Vec<RecordKind> = moved.lines().filter_map(Record::try_parse).map(|r| r.kind).collect();
        assert_eq!(kinds, [RecordKind::Turn, RecordKind::Raw, RecordKind::TurnEnd, RecordKind::Handoff]);
        assert!(moved.contains(r#""toComputer":"Linux box""#));
        let messages = said("grok", &moved);
        assert!(messages.contains(&(Kind::Assistant, "From Grok.".into())));
        assert!(matches!(messages.last(), Some((Kind::Relay, text)) if text == "Moved from Studio Mac to Linux box"));
        // A mark that does not know this computer's name names the other one only.
        assert!(moved_transcript("grok", &open, "Studio Mac", "").contains(r#""text":"Moved from Studio Mac""#));
        let brief = crate::thread_fork::replay_brief("grok", &moved).unwrap();
        assert!(brief.contains("from Studio Mac to this computer") && brief.contains("From Grok."));
    }

    #[test]
    fn nothing_said_or_nothing_new_carries_nothing() {
        assert_eq!(carried_transcript("grok", "", "claude", ""), None);
        // There and straight back: Grok's transcript already ends the conversation.
        let claude = carried_transcript("grok", &on_grok(), "claude", "").unwrap();
        assert_eq!(carried_transcript("claude", &claude, "grok", &on_grok()), None);
    }

    #[test]
    fn a_turn_the_move_cut_short_is_closed_and_a_harnesss_own_older_lines_are_kept() {
        let open = [turn("grok", "2026-12-06T10:00:00.000Z", "first"), raw("grok", "2026-12-06T10:00:01.000Z", GROK_SAID, 1)].join("\n");
        let older = [turn("claude", "2026-12-05T09:00:00.000Z", "before"), end("claude", "2026-12-05T09:00:01.000Z")].join("\n");
        let claude = carried_transcript("grok", &open, "claude", &older).unwrap();
        let kinds: Vec<RecordKind> = claude.lines().filter_map(Record::try_parse).map(|r| r.kind).collect();
        assert_eq!(kinds, [RecordKind::Turn, RecordKind::TurnEnd, RecordKind::Turn, RecordKind::Raw, RecordKind::TurnEnd, RecordKind::Handoff]);
        assert!(!crate::team::project_desk_chat("claude", &claude, None, Vec::new()).unwrap().working);
    }
}
