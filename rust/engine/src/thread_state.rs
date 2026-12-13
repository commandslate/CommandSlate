// `set_thread_state` from a thread's own agent, as the workspace applies
// it: the tool leaves `thread-state.flag` in the agent's pane, and the
// thread is filed under Needs you with its note, or pinned as finished.

use std::fs;
use std::path::Path;

use serde_json::{Map, Value};

use crate::threads::{self, WriteError};

const FLAG: &str = "thread-state.flag";

/// What the agent asked for: `needs_you` or `finished`, and its one line.
#[derive(Debug, PartialEq)]
pub struct Asked {
    pub state: String,
    pub note: String,
}

/// A status flag, for the pane's own agent only: its `ref` is the thread.
fn parse(content: &str, thread_id: &str) -> Option<Asked> {
    let flag: Map<String, Value> = serde_json::from_str(content).ok()?;
    let field = |key: &str| flag.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default();
    if field("ref") != thread_id || field("status").is_empty() {
        return None;
    }
    Some(Asked { state: field("status").into(), note: field("note").into() })
}

/// Takes the status flag [name] out of [pane]: it is read once, whatever
/// it holds.
pub fn take_flag(pane: &Path, name: &str, thread_id: &str) -> Option<Asked> {
    let file = pane.join(name);
    let content = fs::read_to_string(&file).ok()?;
    let _ = fs::remove_file(&file);
    parse(&content, thread_id)
}

pub fn take(pane: &Path, thread_id: &str) -> Option<Asked> {
    take_flag(pane, FLAG, thread_id)
}

/// The record key holding what the agent said when it filed the thread as
/// finished: kept until the thread gets new work, so a reader can tell a
/// finished thread from one the operator merely pinned.
pub const FINISHED: &str = "finished";

fn with_needs_you(record: Value, note: Option<&str>) -> Value {
    threads::edited(record, |r| match note {
        Some(note) => {
            r.insert("needsYou".into(), note.into());
            r.shift_remove(FINISHED);
        }
        None => {
            r.shift_remove("needsYou");
        }
    })
}

/// [record] as [asked] leaves it; None for a state nobody knows.
fn applied(record: Value, asked: &Asked) -> Option<Value> {
    match asked.state.as_str() {
        "needs_you" => Some(with_needs_you(record, Some(&asked.note))),
        "finished" => {
            let done = threads::edited(with_needs_you(record, None), |r| {
                r.insert(FINISHED.into(), asked.note.clone().into());
            });
            Some(threads::pinned_record(done, true))
        }
        _ => None,
    }
}

/// A new turn went to the thread: what its agent last filed as finished no
/// longer stands. True when a note was cleared.
pub fn resumed(workspace_dir: &Path, thread_id: &str) -> Result<bool, WriteError> {
    let finished = threads::read_threads(workspace_dir)
        .is_ok_and(|records| records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(thread_id) && r.get(FINISHED).is_some()));
    if !finished {
        return Ok(false);
    }
    threads::update_thread(workspace_dir, thread_id, |record| {
        threads::edited(record, |r| {
            r.shift_remove(FINISHED);
        })
    })?;
    Ok(true)
}

/// Files the thread as its agent asked. False when the state is unknown.
pub fn apply(workspace_dir: &Path, thread_id: &str, asked: &Asked) -> Result<bool, WriteError> {
    if !matches!(asked.state.as_str(), "needs_you" | "finished") {
        return Ok(false);
    }
    threads::update_thread(workspace_dir, thread_id, |record| applied(record.clone(), asked).unwrap_or(record))?;
    Ok(true)
}

/// The operator wrote to the thread: whatever its agent waited on has its
/// answer. True when a note was cleared.
pub fn answered(workspace_dir: &Path, thread_id: &str) -> Result<bool, WriteError> {
    let waiting = threads::read_threads(workspace_dir)
        .is_ok_and(|records| records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(thread_id) && r.get("needsYou").is_some()));
    if !waiting {
        return Ok(false);
    }
    threads::update_thread(workspace_dir, thread_id, |record| with_needs_you(record, None))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_flag_is_the_threads_own_and_is_read_once() {
        let pane = std::env::temp_dir().join(format!("cs-thread-state-{}", std::process::id()));
        fs::create_dir_all(&pane).unwrap();
        let flag = json!({"ref": "t-1", "status": " needs_you ", "note": " Pick a rollout "}).to_string();
        fs::write(pane.join(FLAG), &flag).unwrap();
        assert_eq!(take(&pane, "t-2"), None);
        assert!(!pane.join(FLAG).exists());
        fs::write(pane.join(FLAG), &flag).unwrap();
        let asked = take(&pane, "t-1").unwrap();
        assert_eq!(asked, Asked { state: "needs_you".into(), note: "Pick a rollout".into() });
        assert_eq!(take(&pane, "t-1"), None);
        let _ = fs::remove_dir_all(&pane);
    }

    #[test]
    fn needs_you_keeps_the_note_and_finished_pins_and_clears_it() {
        let record = json!({"id": "t-1", "title": "A", "archivedAt": "2026-01-01T00:00:00.000Z"});
        let asked = |state: &str| Asked { state: state.into(), note: "Pick one".into() };
        let waiting = applied(record, &asked("needs_you")).unwrap();
        assert_eq!(waiting["needsYou"], "Pick one");
        let done = applied(waiting.clone(), &asked("finished")).unwrap();
        assert!(done.get("needsYou").is_none());
        assert_eq!(done["pinned"], true);
        assert_eq!(done[FINISHED], "Pick one");
        assert!(done.get("archivedAt").is_none());
        // Asking the operator again takes the finished note away.
        assert!(applied(done, &asked("needs_you")).unwrap().get(FINISHED).is_none());
        assert!(applied(waiting, &asked("paused")).is_none());
    }
}
