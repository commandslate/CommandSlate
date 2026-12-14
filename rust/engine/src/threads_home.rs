//! Threads with no project (home1).
//!
//! Every thread lives in a workspace, so a thread started with no project
//! lives in the Threads home: one workspace the engine makes on the first
//! ask (`ensureThreadsHome`), flagged `threadsHome` in `workspaces.json` and
//! listed so. The app never draws it as a project: its threads are the
//! sidebar's Threads section. Its root is a folder under the engine's data,
//! not under the operator's workspaces, since it holds no repos; a thread's
//! scratch is its own folder, as in any space. It is never shared to another
//! computer (`environment_sync`).
//!
//! [move_thread] moves a thread from one workspace to another on this
//! engine (`moveThreadToSpace`): its record, its folder (conversation, panes,
//! shown files), its side chats and its model pick. Only a top-level thread
//! with no repos, worktrees or sub-threads moves: a checkout is another
//! repo's worktree on disk, and moving it would mean moving work the other
//! workspace does not know. Its next turn goes out in a fresh session
//! briefed with the conversation, since its folder, which a harness keys a
//! resume by, moved.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::threads::{self, WriteError};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_CHAT_UNAVAILABLE, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_THREAD, ERROR_WORKSPACE_EXISTS};
use crate::workspaces::{self, WsError};

/// The home's name: its identity in `workspaces.json`, never shown.
pub const NAME: &str = "Threads (no project)";

/// The `workspaces.json` key that marks the home.
pub const KEY: &str = "threadsHome";

/// Its root, under the engine's data. Not translated: it is a path.
const ROOT: &str = "threads-home";

/// Whether the `workspaces.json` [entry] is the Threads home.
pub fn is_home(entry: &Map<String, Value>) -> bool {
    entry.get(KEY).and_then(Value::as_bool) == Some(true)
}

/// The home's workspace dir, when one has been made.
pub fn find(data_root: &Path) -> Option<PathBuf> {
    let entries = workspaces::read_entries(data_root).ok()?;
    let entry = entries.iter().filter_map(Value::as_object).find(|e| is_home(e))?;
    workspaces::workspace_dir_of(data_root, entry)
}

/// The home's workspace dir, made when there is none yet; true when it was
/// made just now.
pub fn ensure(data_root: &Path) -> Result<(PathBuf, bool), WsError> {
    if let Some(dir) = find(data_root) {
        return Ok((dir, false));
    }
    let root = data_root.join(ROOT);
    fs::create_dir_all(&root).map_err(|e| (ERROR_BAD_REQUEST, format!("{}: {e}", root.display())))?;
    let made = workspaces::create(data_root, Some(NAME), &[], Some(&root.to_string_lossy()));
    match made {
        Ok(_) => {}
        // Another ask made it meanwhile.
        Err((code, _)) if code == ERROR_WORKSPACE_EXISTS && find(data_root).is_some() => return Ok((find(data_root).unwrap_or_default(), false)),
        Err(e) => return Err(e),
    }
    workspaces::mutate_entries(data_root, |entries| {
        let entry = entries.iter_mut().filter_map(Value::as_object_mut).find(|e| e.get("name").and_then(Value::as_str) == Some(NAME));
        match entry {
            Some(entry) => {
                entry.insert(KEY.into(), true.into());
                Ok(((), true))
            }
            None => Ok(((), false)),
        }
    })?;
    let dir = find(data_root).ok_or((ERROR_BAD_REQUEST, "the Threads home was made but is not listed".to_string()))?;
    Ok((dir, true))
}

fn refuse(code: &'static str, why: impl Into<String>) -> WriteError {
    (code, why.into())
}

fn has_any(record: &Value, key: &str) -> bool {
    match record.get(key) {
        Some(Value::Array(items)) => !items.is_empty(),
        Some(Value::Object(items)) => !items.is_empty(),
        _ => false,
    }
}

/// Why [record] cannot move to another workspace, or None when it can:
/// the rule the app says before it offers the move.
pub fn why_not_movable(records: &[Value], record: &Value) -> Option<&'static str> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    if record.get("parentId").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
        return Some("a sub-thread moves with its coordinator, not on its own");
    }
    if ["folders", "worktrees", "runWorktrees"].iter().any(|key| has_any(record, key)) {
        return Some("a thread with repos keeps them where they are checked out; only a thread with no repos moves");
    }
    if !threads::descendants(records, id).is_empty() {
        return Some("a thread with sub-threads moves only once they are closed");
    }
    if record.get("dir").and_then(Value::as_str) == Some(".") {
        return Some("this thread is the workspace's own and stays with it");
    }
    if record.get("fromTeammate").and_then(Value::as_str).is_some_and(|t| !t.is_empty()) {
        return Some("a teammate's thread stays in its teammate's workspace");
    }
    None
}

/// What a move took: the record as it is in [to] now.
pub struct Moved {
    pub record: Value,
}

/// Moves thread [thread_id] from workspace [from] to [to], both under this
/// engine's data, [project] being what the operator calls [to]. Refused
/// when [why_not_movable] says so, or when [running] says its agent is on a
/// turn. The folder goes first and comes back when the record write fails.
pub fn move_thread(from: &Path, to: &Path, thread_id: &str, project: &str, running: bool) -> Result<Moved, WriteError> {
    if threads::same_path(&from.to_string_lossy(), &to.to_string_lossy()) {
        return Err(refuse(ERROR_BAD_REQUEST, "the thread is in that workspace already"));
    }
    let (from_root, _) = crate::db::place_of(from);
    let (to_root, _) = crate::db::place_of(to);
    if from_root != to_root {
        return Err(refuse(ERROR_BAD_REQUEST, "both workspaces must be this computer's"));
    }
    let records = threads::read_threads(from).map_err(|e| refuse(ERROR_THREADS_UNREADABLE, e))?;
    let record = records
        .iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .cloned()
        .ok_or_else(|| refuse(ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    if let Some(why) = why_not_movable(&records, &record) {
        return Err(refuse(ERROR_BAD_REQUEST, why));
    }
    if running {
        return Err(refuse(ERROR_CHAT_UNAVAILABLE, "the thread's agent is on a turn; it moves once the turn ends"));
    }
    let old_dir = threads::dir_of(from, &record);
    let new_dir = threads::dir_of(to, &record);
    if new_dir.exists() {
        return Err(refuse(ERROR_BAD_REQUEST, format!("{} is taken in that workspace", thread_id)));
    }
    let side = crate::side_chats::list(from, thread_id, &|_| false).unwrap_or_default();
    let had_dir = old_dir.is_dir();
    if had_dir {
        fs::create_dir_all(to.join("threads")).map_err(|e| refuse(ERROR_THREADS_UNREADABLE, format!("thread dir: {e}")))?;
        fs::rename(&old_dir, &new_dir).map_err(|e| refuse(ERROR_THREADS_UNREADABLE, format!("the thread's folder did not move: {e}")))?;
    }
    // Without its group or pin's place: the other workspace has its own.
    let moving = threads::edited(record, |r| {
        r.shift_remove("pinned");
    });
    let inserted = threads::insert_record_moved(to, moving).and_then(|record| {
        threads::forget_threads(from, &[thread_id.to_string()])?;
        Ok(record)
    });
    let record = match inserted {
        Ok(record) => record,
        Err(e) => {
            if had_dir {
                let _ = fs::rename(&new_dir, &old_dir);
            }
            let _ = threads::forget_threads(to, &[thread_id.to_string()]);
            return Err(e);
        }
    };
    if !side.is_empty() && crate::side_chats::put_carried(to, thread_id, &side).is_ok() {
        let _ = crate::side_chats::remove(from, thread_id, None);
    }
    crate::providers::carry_tuning(from, to, thread_id);
    crate::thread_chat::forget_sessions(from, thread_id);
    if let Err((_, why)) = crate::thread_groups::leave(from, &[thread_id.to_string()]) {
        eprintln!("cs-engine: moved thread {thread_id} stayed in its group: {why}");
    }
    // Its next turn goes out fresh, briefed with the conversation it had.
    if let Some(provider) = record.get("provider").and_then(Value::as_str) {
        let target = threads::ChatTarget { thread_id: thread_id.to_string(), thread_dir: new_dir.clone(), provider: provider.to_string() };
        let transcript = target.transcript();
        if fs::metadata(&transcript).is_ok_and(|m| m.len() > 0) {
            let line = crate::handoff::project_mark(provider, project);
            if let Err(e) = threads::append_record(&target, &line) {
                eprintln!("cs-engine: moved thread {thread_id} has no move mark: {e}");
            }
        }
    }
    Ok(Moved { record })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-home-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_home_is_made_once_flagged_and_rooted_under_the_data() {
        let data = scratch("ensure");
        let (dir, made) = ensure(&data).unwrap();
        assert!(made);
        let (again, made) = ensure(&data).unwrap();
        assert_eq!(again, dir);
        assert!(!made, "made once");
        let entries = workspaces::read_entries(&data).unwrap();
        assert_eq!(entries.len(), 1);
        let entry = entries[0].as_object().unwrap();
        assert!(is_home(entry));
        assert_eq!(entry["root"], json!(data.join(ROOT).to_string_lossy()));
        let listed = workspaces::describe(&data, entry).unwrap();
        assert_eq!(listed[KEY], true, "{listed}");
        assert_eq!(listed["folders"], json!([]));
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_thread_with_no_repos_moves_with_its_folder_and_conversation() {
        let data = scratch("move");
        let (home, _) = ensure(&data).unwrap();
        let project_root = data.join("project-root");
        fs::create_dir_all(&project_root).unwrap();
        let project = workspaces::create(&data, Some("Acme"), &[], Some(&project_root.to_string_lossy())).unwrap();
        let project = PathBuf::from(project["workspaceDir"].as_str().unwrap());

        let made = threads::create_thread(&home, "Plain chat", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        let id = made["id"].as_str().unwrap().to_string();
        let old_dir = home.join("threads").join(&id);
        let target = threads::ChatTarget { thread_id: id.clone(), thread_dir: old_dir.clone(), provider: "claude".into() };
        fs::create_dir_all(target.transcript().parent().unwrap()).unwrap();
        let said = r#"{"v":1,"ts":"2026-01-01T00:00:00.000Z","provider":"claude","kind":"turn","text":"hello"}"#;
        fs::write(target.transcript(), format!("{said}\n")).unwrap();
        fs::write(old_dir.join("notes.md"), "scratch").unwrap();
        fs::write(home.join("director-chat-sessions.json"), json!({format!("{id}::claude"): {"session_id": "s-1"}}).to_string()).unwrap();

        // On a turn, it waits.
        assert!(move_thread(&home, &project, &id, "Acme", true).is_err());

        let moved = move_thread(&home, &project, &id, "Acme", false).unwrap();
        assert_eq!(moved.record["id"], json!(id));
        assert!(threads::read_threads(&home).unwrap().is_empty(), "gone from the home");
        let there = threads::read_threads(&project).unwrap();
        assert_eq!(there.len(), 1);
        assert_eq!(there[0]["title"], "Plain chat");
        let new_dir = project.join("threads").join(&id);
        assert!(!old_dir.exists());
        assert_eq!(fs::read_to_string(new_dir.join("notes.md")).unwrap(), "scratch");
        let transcript = fs::read_to_string(new_dir.join("chat").join(format!("{id}-claude.ndjson"))).unwrap();
        assert!(transcript.starts_with(said), "the conversation came: {transcript}");
        assert!(transcript.contains(r#""project":"Acme""#), "and the mark its next turn starts from: {transcript}");
        let replay = crate::thread_fork::replay_brief("claude", &transcript).unwrap_or_default();
        assert!(replay.contains("into the project Acme"), "{replay}");
        let sessions = fs::read_to_string(home.join("director-chat-sessions.json")).unwrap();
        assert!(!sessions.contains("s-1"), "the old session is let go: {sessions}");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_thread_with_repos_or_sub_threads_does_not_move() {
        let data = scratch("refuse");
        let (home, _) = ensure(&data).unwrap();
        let root = data.join("p");
        fs::create_dir_all(&root).unwrap();
        let project = workspaces::create(&data, Some("P"), &[], Some(&root.to_string_lossy())).unwrap();
        let project = PathBuf::from(project["workspaceDir"].as_str().unwrap());
        threads::seed_threads(
            &home,
            r#"[
              {"id":"t-repos","title":"R","dir":"t-repos","worktrees":[{"path":"/x","folder":"/y"}]},
              {"id":"t-folders","title":"F","dir":"t-folders","folders":["/y"]},
              {"id":"t-coord","title":"C","dir":"t-coord"},
              {"id":"t-sub","title":"S","dir":"t-sub","parentId":"t-coord"}
            ]"#,
        );
        for id in ["t-repos", "t-folders", "t-coord", "t-sub"] {
            let refused = move_thread(&home, &project, id, "P", false);
            assert!(refused.is_err(), "{id} stays");
        }
        assert_eq!(threads::read_threads(&home).unwrap().len(), 4, "nothing moved");
        assert!(threads::read_threads(&project).unwrap().is_empty());
        assert!(move_thread(&home, &home, "t-coord", "P", false).is_err(), "not into its own workspace");
        let _ = fs::remove_dir_all(&data);
    }
}
