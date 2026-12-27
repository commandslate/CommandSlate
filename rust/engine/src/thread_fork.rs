//! Forks: a new thread whose conversation is another's up to one of its
//! finished turns, and the way its outcome is carried back.
//!
//! The fork's transcript is a copy of the conversation to that turn, then a
//! `fork` record: the mark its own conversation starts from. Its first turn
//! goes out in a fresh session with the `fork/replay` brief, as a rewind's
//! does. A repo the thread it came from holds a worktree of is cut a
//! worktree of its own, from that thread's branch as it is committed now.
//!
//! Merging back carries words, never files: the fork's summary becomes a
//! `brought` record in the thread it came from. The branch is merged apart
//! from this, by the operator.

use std::path::Path;

use serde_json::{json, Value};

use crate::brought::{self, Source};
use crate::mcp_server::chat_files::SHOWN_DIR;
use crate::threads::{self, WriteError};
use crate::transcript::{self, Record, RecordKind};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_CHAT_UNAVAILABLE, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_THREAD};

/// Why a conversation cannot be forked at a turn.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    /// No message of the operator's has that id, or a rewind took it.
    NotInConversation,
    /// The turn it began has not ended.
    StillRunning,
}

impl Refusal {
    pub fn sentence(&self) -> &'static str {
        match self {
            Refusal::NotInConversation => "that message is not in the conversation",
            Refusal::StillRunning => "the agent is still on that turn: fork once it has finished, or stop it first",
        }
    }
}

/// The transcript lines of the conversation up to the end of the turn the
/// operator's message [turn] began: what a rewind hid is left out, and so
/// are the rewinds. With no end recorded the turn was cut short, and the
/// conversation as it stands is taken, unless the agent is [running].
pub fn cut(transcript_text: &str, turn: &str, running: bool) -> Result<Vec<String>, Refusal> {
    let lines: Vec<(&str, Record)> = transcript_text.lines().filter_map(|l| Record::try_parse(l).map(|r| (l, r))).collect();
    let records: Vec<Record> = lines.iter().map(|(_, r)| r.clone()).collect();
    let hidden = transcript::rewound(&records);
    let at = (0..records.len())
        .rev()
        .find(|&i| {
            let r = &records[i];
            !hidden[i] && r.kind == RecordKind::Turn && !r.is_relay() && r.id.as_deref() == Some(turn)
        })
        .ok_or(Refusal::NotInConversation)?;
    let end = match (at..records.len()).find(|&i| !hidden[i] && records[i].kind == RecordKind::TurnEnd) {
        // What the turn left behind it goes too: its last lines and artifacts.
        Some(ended) => {
            (ended + 1..records.len()).find(|&i| !matches!(records[i].kind, RecordKind::Raw | RecordKind::Artifact)).unwrap_or(records.len())
        }
        None if running => return Err(Refusal::StillRunning),
        None => records.len(),
    };
    Ok(lines[..end]
        .iter()
        .enumerate()
        .filter(|(i, (_, r))| !hidden[*i] && !matches!(r.kind, RecordKind::Rewind | RecordKind::RewindUndo))
        .filter_map(|(_, (line, r))| copied(line, r))
        .collect())
}

/// One line as the fork keeps it. A raw line loses its place in the engine
/// session that wrote it, which is not the fork's; one that only held that
/// place is dropped.
fn copied(line: &str, r: &Record) -> Option<String> {
    if r.kind != RecordKind::Raw {
        return Some(line.to_string());
    }
    if r.line.as_deref().unwrap_or_default().is_empty() {
        return None;
    }
    if r.sid.is_none() && r.seq.is_none() {
        return Some(line.to_string());
    }
    let mut value: Value = serde_json::from_str(line).ok()?;
    let fields = value.as_object_mut()?;
    fields.remove("sid");
    fields.remove("seq");
    Some(crate::protocol::dart_json(&value))
}

/// The record a fork's own conversation starts from. Its words are what a
/// reader with no card for it shows.
pub fn marker(provider: &str, parent_id: &str, parent_title: &str, turn: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "fork",
        "text": format!("Forked from {parent_title}"),
        "from": {"kind": "fork", "threadId": parent_id, "title": parent_title, "turnId": turn},
    }))
}

/// The replay brief a fork's first turn carries: None once a turn has gone
/// out since the mark, when the transcript has none, or when nothing was
/// said before it.
pub fn replay_brief(provider: &str, transcript_text: &str) -> Option<String> {
    let lines: Vec<(&str, Record)> = transcript_text.lines().filter_map(|l| Record::try_parse(l).map(|r| (l, r))).collect();
    let records: Vec<Record> = lines.iter().map(|(_, r)| r.clone()).collect();
    let hidden = transcript::rewound(&records);
    let starts = transcript::turn_starts(&records);
    // A thread handed to another harness starts there the same way, from its own mark.
    let mark = (0..records.len()).rev().find(|&i| !hidden[i] && matches!(records[i].kind, RecordKind::Fork | RecordKind::Handoff))?;
    let went_out = (mark + 1..records.len()).any(|i| {
        let r = &records[i];
        !hidden[i] && r.kind == RecordKind::Turn && (starts[i] || !r.is_relay())
    });
    if went_out {
        return None;
    }
    let before: Vec<&str> = lines[..mark].iter().map(|(line, _)| *line).collect();
    let transcript = crate::rewind::replay_transcript(provider, &before.join("\n"));
    if transcript.is_empty() {
        return None;
    }
    let named = |key: &str| records[mark].from.as_ref().and_then(|f| f.get(key)).and_then(Value::as_str).unwrap_or_default();
    if records[mark].kind == RecordKind::Handoff {
        // Brought in from the CLI itself (convi1): the brief says where it was held.
        if records[mark].from.as_ref().and_then(|f| f.get("imported")) == Some(&Value::Bool(true)) {
            let held = Some(named("cwd")).filter(|c| !c.is_empty()).map(|c| format!(", in {c}")).unwrap_or_default();
            let agent = crate::handoff::name(provider);
            return Some(crate::thread_brief::render("import/replay", &[("agent", agent), ("where", &held), ("transcript", &transcript)]));
        }
        // A move between computers (tmove1) keeps the harness: the brief names the computer.
        let computer = named("computer");
        if !computer.is_empty() {
            return Some(crate::thread_brief::render("move/replay", &[("computer", computer), ("transcript", &transcript)]));
        }
        // A move into a project (home1) keeps the harness and the computer: the brief names the project.
        let project = named("project");
        if !project.is_empty() {
            let files = Some(named("files")).filter(|f| !f.is_empty()).unwrap_or(crate::handoff::FOLDER_MOVED);
            return Some(crate::thread_brief::render("move/project", &[("project", project), ("files", files), ("transcript", &transcript)]));
        }
        let (from, to) = (crate::handoff::name(named("from")), crate::handoff::name(named("to")));
        return Some(crate::thread_brief::render("handoff/replay", &[("from", from), ("to", to), ("transcript", &transcript)]));
    }
    let title = named("title");
    Some(crate::thread_brief::render("fork/replay", &[("title", title), ("transcript", &transcript)]))
}

/// What a fork came to, for the summary a merge back offers: the agent's
/// last message since the fork began, or nothing.
pub fn outcome(provider: &str, transcript_text: &str) -> String {
    let Some(chat) = crate::team::project_desk_chat(provider, transcript_text, None, Vec::new()) else {
        return String::new();
    };
    let began = chat.messages.iter().rposition(|m| chat.extras.get(&m.id).is_some_and(|e| e.contains_key("forkedFrom")));
    chat.messages[began.map_or(0, |i| i + 1)..]
        .iter()
        .rev()
        .find(|m| m.kind == crate::link_chat::Kind::Assistant && !m.text.trim().is_empty())
        .map(|m| m.text.trim().to_string())
        .unwrap_or_default()
}

fn field<'a>(record: &'a Value, key: &str) -> &'a str {
    record.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn record_of(ws: &Path, thread_id: &str) -> Result<Value, WriteError> {
    threads::read_threads(ws)
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e))?
        .into_iter()
        .rev()
        .find(|r| field(r, "id") == thread_id)
        .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))
}

/// What the fork takes from the record of the thread it came from: how its
/// agents work, never its ticket, its state or its sub-threads.
pub(crate) const CARRIED: [&str; 7] = ["agentProvider", "repoRoles", "repoAgents", "context", "merge_to_main", "auto_add_repos", "max_sub_agents"];

/// A fork just written, its worktrees still to cut.
#[derive(Debug)]
pub struct Started {
    pub record: Value,
    /// Each repo the thread it came from holds a worktree of, with the
    /// branch that worktree is on.
    pub repos: Vec<(String, String)>,
}

/// Writes the fork of thread [parent_id] at [turn]: its record, which
/// names where it came from, and its transcript. [title] names it; without
/// one it takes the title of the thread it came from. Refused for a
/// sub-thread, which works in its parent's worktrees.
pub fn start(ws: &Path, parent_id: &str, turn: &str, title: Option<&str>, running: bool) -> Result<Started, WriteError> {
    let parent = record_of(ws, parent_id)?;
    if parent.get("parentId").is_some_and(|p| !p.is_null()) {
        return Err((ERROR_BAD_REQUEST, "a sub-thread cannot be forked: fork the thread it belongs to".into()));
    }
    let target = threads::resolve_chat(ws, parent_id).map_err(|e| (ERROR_CHAT_UNAVAILABLE, e))?;
    let text = std::fs::read_to_string(target.transcript()).unwrap_or_default();
    let mut lines = cut(&text, turn, running).map_err(|why| match why {
        Refusal::NotInConversation => (ERROR_BAD_REQUEST, why.sentence().to_string()),
        Refusal::StillRunning => (ERROR_CHAT_UNAVAILABLE, why.sentence().to_string()),
    })?;
    let parent_title = field(&parent, "title");
    let title = threads::new_thread_title(title.map(str::trim).filter(|t| !t.is_empty()).unwrap_or(parent_title), None)?;
    lines.push(marker(&target.provider, parent_id, parent_title, turn));

    let repos: Vec<(String, String)> = parent
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|w| (crate::worktrees::folder_of(w), field(w, "branch").to_string()))
        .filter(|(folder, _)| !folder.is_empty())
        .collect();
    let cut_here = |folder: &str| repos.iter().any(|(f, _)| crate::worktrees::normalize_folder(f) == crate::worktrees::normalize_folder(folder));
    // The repos it works in where they are stay shared; the rest are cut.
    let in_place: Vec<String> = parent
        .get("folders")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|f| !cut_here(f))
        .map(str::to_string)
        .collect();
    let id = threads::fresh_thread_id(ws)?;
    let now = threads::dart_local_now();
    let composed = threads::edited(threads::new_record(&id, &title, Some(&target.provider), &in_place, &now), |r| {
        for key in CARRIED {
            if let Some(v) = parent.get(key).filter(|v| !v.is_null()) {
                r.insert(key.into(), v.clone());
            }
        }
        r.insert("forkedFrom".into(), json!({"threadId": parent_id, "title": parent_title, "turnId": turn, "at": now}));
    });
    let record = threads::insert_record(ws, composed)?;
    let fork = threads::ChatTarget { thread_id: id.clone(), thread_dir: threads::dir_of(ws, &record), provider: target.provider.clone() };
    carry_shown(&target.thread_dir, &fork.thread_dir, &mut lines);
    let written =
        std::fs::create_dir_all(fork.thread_dir.join("chat")).and_then(|()| std::fs::write(fork.transcript(), format!("{}\n", lines.join("\n"))));
    if let Err(e) = written {
        // A fork with no conversation is no fork: its record goes again.
        let _ = threads::remove_thread(ws, &id);
        return Err((ERROR_THREADS_UNREADABLE, format!("the fork's transcript: {e}")));
    }
    // What the thread it came from runs on, when the operator picked it.
    if let Some(provider) = crate::providers::get(&target.provider) {
        let picked = crate::providers::tuning(ws, parent_id, provider);
        if picked.get("picked") == Some(&Value::Bool(true)) {
            let pick = |key: &str| picked.get(key).and_then(Value::as_str);
            let _ = crate::providers::set_tuning(ws, &id, provider, pick("model"), pick("effort"), Some(pick("boost").is_some()));
        }
    }
    Ok(Started { record, repos })
}

/// The files the conversation showed (`show_in_chat`) go with it: a copy in
/// the fork's own folder, and its cards pointed at that copy, so they
/// outlive the thread they came from. Left as they are when the copy fails.
fn carry_shown(from: &Path, to: &Path, lines: &mut [String]) {
    let (theirs, ours) = (from.join(SHOWN_DIR), to.join(SHOWN_DIR));
    if !theirs.is_dir() || copy_files(&theirs, &ours).is_err() {
        return;
    }
    repoint(lines, &theirs.to_string_lossy(), &ours.to_string_lossy());
}

/// Every mention of the folder [old] in [lines] made [new]: a path is spelt
/// as it is in a line, and escaped once more for each JSON string it sits inside.
pub(crate) fn repoint(lines: &mut [String], old: &str, new: &str) {
    let escaped = |s: &str| serde_json::to_string(s).map(|q| q[1..q.len() - 1].to_string()).unwrap_or_else(|_| s.to_string());
    let (mut old, mut new) = (old.to_string(), new.to_string());
    for _ in 0..4 {
        for line in lines.iter_mut().filter(|line| line.contains(&old)) {
            *line = line.replace(&old, &new);
        }
        let (deeper_old, deeper_new) = (escaped(&old), escaped(&new));
        if deeper_old == old {
            break;
        }
        (old, new) = (deeper_old, deeper_new);
    }
}

fn copy_files(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_files(&entry.path(), &dest)?;
        } else {
            std::fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

/// Cuts [started]'s worktrees, each from the branch of the thread it came
/// from. The record as it now stands, and why the first that could not be
/// cut was refused (the rest are not tried).
pub fn cut_worktrees(data_root: &Path, ws: &Path, started: Started) -> (Value, Option<String>) {
    let mut record = started.record;
    for (folder, branch) in &started.repos {
        match crate::worktrees::cut_for_fork(data_root, ws, &record, folder, branch) {
            Ok(updated) => record = updated,
            Err((_, why)) => return (record, Some(why)),
        }
    }
    (record, None)
}

/// A summary put into the thread a fork came from.
#[derive(Debug)]
pub struct Merged {
    pub parent_id: String,
    /// The fork's record, saying when it was merged back.
    pub record: Value,
}

/// Merges fork [fork_id] back: [summary] goes into the conversation of the
/// thread it came from, as brought in from the fork. No file or branch is
/// touched. Refused when that thread is gone.
pub fn merge_back(ws: &Path, fork_id: &str, summary: &str) -> Result<Merged, WriteError> {
    let fork = record_of(ws, fork_id)?;
    let parent_id = fork
        .get("forkedFrom")
        .and_then(|f| f.get("threadId"))
        .and_then(Value::as_str)
        .ok_or((ERROR_BAD_REQUEST, "this thread is not a fork".to_string()))?
        .to_string();
    let summary = summary.trim();
    if summary.is_empty() {
        return Err((ERROR_BAD_REQUEST, "a merge back needs a summary".into()));
    }
    let parent = threads::resolve_chat(ws, &parent_id).map_err(|_| (ERROR_UNKNOWN_THREAD, "the thread this was forked from is gone".to_string()))?;
    let source = Source::Fork { thread_id: fork_id, title: field(&fork, "title") };
    threads::append_record(&parent, &brought::record(&parent.provider, &source, summary))
        .map_err(|e| (ERROR_CHAT_UNAVAILABLE, format!("transcript: {e}")))?;
    let now = threads::dart_local_now();
    let record = threads::update_thread(ws, fork_id, |r| {
        threads::edited(r, |m| {
            m.insert("mergedBackAt".into(), now.into());
        })
    })?;
    Ok(Merged { parent_id, record })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::thread_chat::user_turn_record;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-fork-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn said(text: &str, cursor: Option<i64>) -> String {
        let line = json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}).to_string();
        let mut record = json!({"v": 1, "ts": "2026-12-05T10:00:01.000Z", "provider": "claude", "kind": "raw", "line": line});
        if let Some(seq) = cursor {
            record["sid"] = "s-9".into();
            record["seq"] = seq.into();
        }
        record.to_string()
    }

    fn ended() -> String {
        json!({"v": 1, "ts": "2026-12-05T10:00:02.000Z", "provider": "claude", "kind": "turn_end"}).to_string()
    }

    /// Two finished turns and a third still open.
    fn conversation() -> Vec<String> {
        vec![
            user_turn_record("claude", "first ask", Some("u-1")),
            said("first answer", Some(1)),
            ended(),
            user_turn_record("claude", "second ask", Some("u-2")),
            said("second answer", Some(2)),
            ended(),
            user_turn_record("claude", "third ask", Some("u-3")),
            said("third, so far", Some(3)),
        ]
    }

    #[test]
    fn a_fork_takes_the_conversation_up_to_the_end_of_the_turn() {
        let text = conversation().join("\n");
        let lines = cut(&text, "u-1", true).unwrap();
        let kinds: Vec<RecordKind> = lines.iter().map(|l| Record::try_parse(l).unwrap().kind).collect();
        assert_eq!(kinds, [RecordKind::Turn, RecordKind::Raw, RecordKind::TurnEnd]);
        // The answer no longer points into the engine session that wrote it.
        let answer = Record::try_parse(&lines[1]).unwrap();
        assert_eq!((answer.sid, answer.seq), (None, None));
        assert!(answer.line.unwrap().contains("first answer"));
        assert_eq!(cut(&text, "u-2", true).unwrap().len(), 6);
    }

    #[test]
    fn a_running_turn_is_refused_and_one_cut_short_is_taken_as_it_stands() {
        let text = conversation().join("\n");
        assert_eq!(cut(&text, "u-3", true).unwrap_err(), Refusal::StillRunning);
        assert_eq!(cut(&text, "u-3", false).unwrap().len(), 8);
        assert_eq!(cut(&text, "u-9", false).unwrap_err(), Refusal::NotInConversation);
    }

    #[test]
    fn what_a_rewind_hid_is_not_forked() {
        let mut lines = conversation();
        lines.push(ended());
        lines.push(crate::rewind::rewind_record("claude", "u-2"));
        lines.push(user_turn_record("claude", "another second ask", Some("u-4")));
        lines.push(said("another answer", None));
        lines.push(ended());
        let text = lines.join("\n");
        assert_eq!(cut(&text, "u-2", false).unwrap_err(), Refusal::NotInConversation);
        let forked = cut(&text, "u-4", false).unwrap().join("\n");
        assert!(forked.contains("first answer") && forked.contains("another answer"), "{forked}");
        assert!(!forked.contains("second answer") && !forked.contains("\"rewind\""), "{forked}");
    }

    #[test]
    fn a_forks_first_turn_replays_the_conversation_once() {
        let mut lines = cut(&conversation().join("\n"), "u-1", true).unwrap();
        assert_eq!(replay_brief("claude", &lines.join("\n")), None);
        lines.push(marker("claude", "t-1", "Fix the cache", "u-1"));
        let brief = replay_brief("claude", &lines.join("\n")).unwrap();
        assert!(brief.contains("a fork of \"Fix the cache\""), "{brief}");
        assert!(brief.contains("Operator:\nfirst ask") && brief.contains("You:\nfirst answer"), "{brief}");
        assert!(!brief.contains("Forked from") && !brief.contains("{{"), "{brief}");
        lines.push(user_turn_record("claude", "go another way", Some("u-5")));
        assert_eq!(replay_brief("claude", &lines.join("\n")), None);
    }

    #[test]
    fn the_mark_reads_as_a_card_and_the_outcome_is_what_the_fork_said_last() {
        let mut lines = cut(&conversation().join("\n"), "u-1", true).unwrap();
        lines.push(marker("claude", "t-1", "Fix the cache", "u-1"));
        let chat = crate::team::project_desk_chat("claude", &lines.join("\n"), None, Vec::new()).unwrap();
        let mark = chat.messages.last().unwrap();
        assert_eq!(mark.text, "Forked from Fix the cache");
        assert_eq!(chat.extras[&mark.id]["forkedFrom"]["threadId"], "t-1");
        assert!(!chat.working);
        // Nothing of its own yet: the copied answer is not its outcome.
        assert_eq!(outcome("claude", &lines.join("\n")), "");
        lines.push(user_turn_record("claude", "go another way", Some("u-5")));
        lines.push(said("It works with sqlite.", None));
        lines.push(ended());
        assert_eq!(outcome("claude", &lines.join("\n")), "It works with sqlite.");
    }

    fn thread(ws: &Path, title: &str, lines: &[String]) -> String {
        let record = threads::create_thread(ws, title, Some("claude"), &[], false, false, false, &Default::default()).unwrap();
        let id = field(&record, "id").to_string();
        let target = threads::resolve_chat(ws, &id).unwrap();
        for line in lines {
            threads::append_record(&target, line).unwrap();
        }
        id
    }

    #[test]
    fn a_fork_is_a_thread_of_its_own_that_names_where_it_came_from() {
        let ws = scratch("thread");
        let parent = thread(&ws, "Fix the cache", &conversation());
        threads::update_thread(&ws, &parent, |r| {
            threads::edited(r, |m| {
                m.insert("ticket".into(), "TEC-1".into());
                m.insert("max_sub_agents".into(), 2.into());
            })
        })
        .unwrap();
        assert_eq!(start(&ws, &parent, "u-3", None, true).unwrap_err().0, ERROR_CHAT_UNAVAILABLE);
        assert_eq!(start(&ws, &parent, "u-9", None, false).unwrap_err().0, ERROR_BAD_REQUEST);

        let started = start(&ws, &parent, "u-2", Some("  Try sqlite "), true).unwrap();
        assert!(started.repos.is_empty());
        let fork = started.record;
        let id = field(&fork, "id");
        assert_ne!(id, parent);
        assert_eq!(field(&fork, "title"), "Try sqlite");
        assert_eq!(fork["forkedFrom"]["threadId"], json!(parent));
        assert_eq!(fork["forkedFrom"]["title"], "Fix the cache");
        assert_eq!(fork["forkedFrom"]["turnId"], "u-2");
        assert_eq!(fork["max_sub_agents"], 2);
        // No sub-thread of the thread it came from, and none of its ticket.
        assert_eq!((fork.get("parentId"), fork.get("ticket")), (None, None));
        let stored = record_of(&ws, id).unwrap();
        assert_eq!(stored, fork);

        // Its history is the parent's up to the turn, then the mark.
        let target = threads::resolve_chat(&ws, id).unwrap();
        let text = std::fs::read_to_string(target.transcript()).unwrap();
        let records: Vec<Record> = text.lines().filter_map(Record::try_parse).collect();
        assert_eq!(records.len(), 7);
        assert_eq!(records[3].text.as_deref(), Some("second ask"));
        assert_eq!(records[6].kind, RecordKind::Fork);
        assert!(!text.contains("third ask"));
        // The parent's own transcript is as it was.
        let parent_text = std::fs::read_to_string(threads::resolve_chat(&ws, &parent).unwrap().transcript()).unwrap();
        assert_eq!(parent_text.lines().count(), 8);
        assert_eq!(field(&start(&ws, &parent, "u-1", None, true).unwrap().record, "title"), "Fix the cache");
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn a_fork_keeps_its_own_copy_of_the_files_the_conversation_showed() {
        let ws = scratch("shown");
        let parent = thread(&ws, "Settings page", &conversation());
        let theirs = threads::resolve_chat(&ws, &parent).unwrap().thread_dir.join(SHOWN_DIR);
        std::fs::create_dir_all(theirs.join("Mock")).unwrap();
        std::fs::write(theirs.join("Mock").join("mock.html"), "<p>mock</p>").unwrap();
        // As a step's result holds it: a path in JSON, in a line, in a record.
        let stored = theirs.join("Mock").join("mock.html");
        let result = json!({"shown": true, "title": "Mock", "storedAt": stored.to_string_lossy()}).to_string();
        let mut told = conversation();
        told.insert(2, said(&result, Some(4)));
        std::fs::write(threads::resolve_chat(&ws, &parent).unwrap().transcript(), format!("{}\n", told.join("\n"))).unwrap();

        let fork = start(&ws, &parent, "u-1", None, false).unwrap().record;
        let target = threads::resolve_chat(&ws, field(&fork, "id")).unwrap();
        let ours = target.thread_dir.join(SHOWN_DIR).join("Mock").join("mock.html");
        assert_eq!(std::fs::read_to_string(&ours).unwrap(), "<p>mock</p>");
        let text = std::fs::read_to_string(target.transcript()).unwrap();
        let line = text.lines().filter_map(Record::try_parse).find_map(|r| r.line.filter(|l| l.contains("storedAt"))).unwrap();
        let said: Value = serde_json::from_str(&line).unwrap();
        let result: Value = serde_json::from_str(said["message"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(result["storedAt"], json!(ours.to_string_lossy()));
        // The thread it came from keeps its own.
        assert!(stored.exists());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn merging_back_brings_the_summary_into_the_thread_it_came_from() {
        let ws = scratch("merge");
        let parent = thread(&ws, "Fix the cache", &conversation());
        let fork = start(&ws, &parent, "u-1", Some("Try sqlite"), true).unwrap().record;
        let id = field(&fork, "id").to_string();
        assert_eq!(merge_back(&ws, &parent, "It works.").unwrap_err().1, "this thread is not a fork");
        assert_eq!(merge_back(&ws, &id, "  ").unwrap_err().0, ERROR_BAD_REQUEST);

        let merged = merge_back(&ws, &id, " It works with sqlite. ").unwrap();
        assert_eq!(merged.parent_id, parent);
        assert!(merged.record["mergedBackAt"].is_string());
        let parent_text = std::fs::read_to_string(threads::resolve_chat(&ws, &parent).unwrap().transcript()).unwrap();
        let waiting = brought::pending(&parent_text);
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].text.as_deref(), Some("It works with sqlite."));
        assert_eq!(waiting[0].from, Some(json!({"kind": "fork", "threadId": id, "title": "Try sqlite"})));
        // The fork's own conversation is not touched.
        let fork_text = std::fs::read_to_string(threads::resolve_chat(&ws, &id).unwrap().transcript()).unwrap();
        assert!(brought::pending(&fork_text).is_empty());

        threads::remove_thread(&ws, &parent).unwrap();
        assert_eq!(merge_back(&ws, &id, "Again.").unwrap_err().0, ERROR_UNKNOWN_THREAD);
        let _ = std::fs::remove_dir_all(&ws);
    }
}
