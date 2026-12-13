//! The operator's own groups of threads in a space's list (tgrp1): named
//! headings such as "Upcoming" or "Current" the sidebar draws between the
//! pinned threads and the rest, in the operator's order. They are kept in the
//! space's own `thread-groups.json`, beside its `settings.json`, so they go
//! wherever the space goes.
//!
//! A group holds top-level threads only: a sub-thread rides under its parent,
//! so moving one moves its top-level thread. A thread is in one group at most.
//! Archiving a thread takes it out of its group (`leave`, from
//! `threads::archive_thread`), so it comes back from the Archive ungrouped,
//! and closing one takes it out for good (`threads::remove_thread`).
//!
//! A space's threads can run on several computers (env1), and its groups hold
//! them all (tgrp2): an id this engine has no record of is another
//! computer's thread and is kept as it is, while a read drops, quietly, the
//! ids of its own threads that are archived or not at the top. Each copy
//! carries `updatedAt`, milliseconds since the epoch, moved forward on every
//! write; the app keeps the copies on each computer in step with
//! `putThreadGroups`, the newest copy written over the older ones.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_THREAD};
use crate::workspaces::{write_file, WsError};

/// The longest name a group takes, in characters.
pub const NAME_MAX: usize = 60;

/// Held across each read-modify-write, so two clients' changes never race.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// One group as stored: its id, its name and its threads' ids in the order they joined.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub threads: Vec<String>,
}

/// The stored groups and when they were last written.
struct Stored {
    groups: Vec<Group>,
    /// Milliseconds since the epoch; 0 for a space with no file.
    updated_at: u64,
}

fn file(workspace: &Path) -> PathBuf {
    workspace.join("thread-groups.json")
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

/// The stored groups, in the operator's order. A missing file is none; a
/// damaged one is an error, so a write never replaces every group with one.
/// A file written before `updatedAt` was kept is as new as its last change.
fn stored(workspace: &Path) -> Result<Stored, WsError> {
    let file = file(workspace);
    if !file.exists() {
        return Ok(Stored { groups: Vec::new(), updated_at: 0 });
    }
    let unreadable = |why: String| (ERROR_THREADS_UNREADABLE, format!("thread-groups.json: {why}"));
    let raw = fs::read_to_string(&file).map_err(|e| unreadable(e.to_string()))?;
    let value: Value = serde_json::from_str(&raw).map_err(|e| unreadable(format!("damaged: {e}")))?;
    let list = value.get("groups").and_then(Value::as_array).ok_or_else(|| unreadable("no groups list".into()))?;
    let updated_at = value.get("updatedAt").and_then(Value::as_u64).unwrap_or_else(|| {
        let modified = fs::metadata(&file).and_then(|m| m.modified()).ok();
        modified.and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
    });
    Ok(Stored { groups: parse_groups(list, "threads"), updated_at })
}

/// Groups as a list of `{id, name, [key]: [ids]}` gives them; one with no id is skipped.
fn parse_groups(list: &[Value], key: &str) -> Vec<Group> {
    list.iter()
        .filter_map(|g| {
            let id = g.get("id")?.as_str()?.to_string();
            let name = g.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            let threads = g.get(key).and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
            Some(Group { id, name, threads })
        })
        .collect()
}

fn to_json(groups: &[Group], key: &str) -> Value {
    Value::Array(groups.iter().map(|g| json!({"id": g.id, "name": g.name, key: g.threads})).collect())
}

fn write(workspace: &Path, groups: &[Group], updated_at: u64) -> Result<(), WsError> {
    let text = serde_json::to_string_pretty(&json!({"updatedAt": updated_at, "groups": to_json(groups, "threads")}))
        .map_err(|e| (ERROR_THREADS_UNREADABLE, format!("thread-groups.json: {e}")))?;
    write_file(&file(workspace), &text)
}

/// A read-modify-write of the stored groups under the write lock; nothing is
/// written when [change] refuses or changes nothing. The stamp moves past
/// the stored one even when this computer's clock is behind the one that wrote it.
fn update(workspace: &Path, change: impl FnOnce(&mut Vec<Group>) -> Result<(), WsError>) -> Result<(), WsError> {
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let Stored { mut groups, updated_at } = stored(workspace)?;
    let before = groups.clone();
    change(&mut groups)?;
    if groups == before {
        return Ok(());
    }
    write(workspace, &groups, now_ms().max(updated_at + 1))
}

/// Each id among [records] (open or archived), and each open thread's
/// top-level thread (itself for one at the top).
fn known_and_open_tops(records: &[Value]) -> (std::collections::HashSet<String>, std::collections::HashMap<String, String>) {
    let open = |r: &Value| r.get("archivedAt").is_none_or(Value::is_null);
    let by_id: std::collections::HashMap<&str, &Value> = records.iter().filter_map(|r| Some((r.get("id")?.as_str()?, r))).collect();
    let mut out = std::collections::HashMap::new();
    for record in records.iter().filter(|r| open(r)) {
        let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
        let mut top = id;
        let mut seen = std::collections::HashSet::from([id]);
        while let Some(parent) = by_id.get(top).and_then(|r| r.get("parentId")).and_then(Value::as_str) {
            if !by_id.contains_key(parent) || !seen.insert(parent) {
                break;
            }
            top = parent;
        }
        if by_id.get(top).is_some_and(|r| open(r)) {
            out.insert(id.to_string(), top.to_string());
        }
    }
    (by_id.keys().map(|id| id.to_string()).collect(), out)
}

/// [groups] with only the ids of open top-level threads among [records]
/// left, and the ids [records] has never heard of: another computer's threads.
pub fn pruned(mut groups: Vec<Group>, records: &[Value]) -> Vec<Group> {
    let (known, tops) = known_and_open_tops(records);
    for group in &mut groups {
        group.threads.retain(|id| !known.contains(id) || tops.get(id) == Some(id));
    }
    groups
}

/// The `threadGroups` reply: the space's groups in the operator's order, each
/// with its open threads, and when they were last written; [created] names a group just made.
fn reply(workspace: &Path, created: Option<&str>) -> Result<Value, WsError> {
    let records = crate::threads::read_threads(workspace).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
    let Stored { groups, updated_at } = stored(workspace)?;
    let groups = pruned(groups, &records);
    let mut body = json!({"type": "threadGroups", "groups": to_json(&groups, "threadIds"), "updatedAt": updated_at});
    if let Some(id) = created {
        body["created"] = id.into();
    }
    Ok(body)
}

/// `threadGroups`: the space's groups as they stand.
pub fn read(workspace: &Path) -> Result<Value, WsError> {
    reply(workspace, None)
}

/// A group's name as kept: trimmed, one line, at most [NAME_MAX] characters; an empty one is refused.
fn clean_name(name: &str) -> Result<String, WsError> {
    let one_line: String = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = one_line.chars().take(NAME_MAX).collect();
    let cut = cut.trim().to_string();
    if cut.is_empty() {
        return Err((ERROR_BAD_REQUEST, "a group needs a name".into()));
    }
    Ok(cut)
}

/// `g-` and 12 hex digits.
fn new_id(groups: &[Group]) -> String {
    loop {
        let digits: String = (0..6).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
        let id = format!("g-{digits}");
        if !groups.iter().any(|g| g.id == id) {
            return id;
        }
    }
}

fn position(groups: &[Group], group_id: &str) -> Result<usize, WsError> {
    groups.iter().position(|g| g.id == group_id).ok_or_else(|| (ERROR_BAD_REQUEST, format!("no group {group_id}")))
}

/// The top-level thread [thread_id] belongs under: itself, or a sub-thread's
/// top. Archived, or unknown here and not said to be [elsewhere] (on another
/// computer, where it is a top-level thread), refused.
fn top_of(workspace: &Path, thread_id: &str, elsewhere: bool) -> Result<String, WsError> {
    let records = crate::threads::read_threads(workspace).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
    let (known, mut tops) = known_and_open_tops(&records);
    if let Some(top) = tops.remove(thread_id) {
        return Ok(top);
    }
    if elsewhere && !known.contains(thread_id) && !thread_id.trim().is_empty() {
        return Ok(thread_id.to_string());
    }
    Err((ERROR_UNKNOWN_THREAD, format!("no open thread {thread_id}")))
}

/// `createThreadGroup`: a new group named [name], last in the order, with
/// [thread_id] moved into it when given ([elsewhere] as for set_thread).
pub fn create(workspace: &Path, name: &str, thread_id: Option<&str>, elsewhere: bool) -> Result<Value, WsError> {
    let name = clean_name(name)?;
    let top = thread_id.map(|id| top_of(workspace, id, elsewhere)).transpose()?;
    let mut made = String::new();
    update(workspace, |groups| {
        made = new_id(groups);
        let threads = match &top {
            Some(top) => {
                groups.iter_mut().for_each(|g| g.threads.retain(|t| t != top));
                vec![top.clone()]
            }
            None => Vec::new(),
        };
        groups.push(Group { id: made.clone(), name, threads });
        Ok(())
    })?;
    reply(workspace, Some(&made))
}

/// `renameThreadGroup`.
pub fn rename(workspace: &Path, group_id: &str, name: &str) -> Result<Value, WsError> {
    let name = clean_name(name)?;
    update(workspace, |groups| {
        let at = position(groups, group_id)?;
        groups[at].name = name;
        Ok(())
    })?;
    read(workspace)
}

/// `deleteThreadGroup`: the group goes and its threads are ungrouped again. One already gone is no error.
pub fn delete(workspace: &Path, group_id: &str) -> Result<Value, WsError> {
    update(workspace, |groups| {
        groups.retain(|g| g.id != group_id);
        Ok(())
    })?;
    read(workspace)
}

/// `moveThreadGroup`: the group to place [index] in the order, clamped to the list.
pub fn move_to(workspace: &Path, group_id: &str, index: usize) -> Result<Value, WsError> {
    update(workspace, |groups| {
        let at = position(groups, group_id)?;
        let group = groups.remove(at);
        groups.insert(index.min(groups.len()), group);
        Ok(())
    })?;
    read(workspace)
}

/// `setThreadGroup`: [thread_id]'s top-level thread into group [group_id],
/// out of any other; None takes it out of every group. [elsewhere] says the
/// thread runs on another computer of the space, so no record of it here is
/// no refusal.
pub fn set_thread(workspace: &Path, thread_id: &str, group_id: Option<&str>, elsewhere: bool) -> Result<Value, WsError> {
    let top = top_of(workspace, thread_id, elsewhere)?;
    update(workspace, |groups| {
        let to = group_id.map(|id| position(groups, id)).transpose()?;
        for (at, group) in groups.iter_mut().enumerate() {
            if Some(at) == to {
                if !group.threads.contains(&top) {
                    group.threads.push(top.clone());
                }
            } else {
                group.threads.retain(|t| *t != top);
            }
        }
        Ok(())
    })?;
    read(workspace)
}

/// `putThreadGroups`: another computer's copy of the space's groups, as its
/// `threadGroups` gave them ([list], each `{id, name, threadIds}`), written
/// over this one when [updated_at] is newer than the stored stamp, and kept
/// with that stamp so the copies agree. Names are cleaned as a create's; a
/// group with no id, one whose id came before, or one with no name is
/// refused, and a thread is kept in the first group naming it. The reply,
/// and whether anything was written.
pub fn put(workspace: &Path, list: &[Value], updated_at: u64) -> Result<(Value, bool), WsError> {
    let mut groups = Vec::new();
    for (at, raw) in list.iter().enumerate() {
        let id = raw.get("id").and_then(Value::as_str).map(str::trim).unwrap_or_default();
        if id.is_empty() {
            return Err((ERROR_BAD_REQUEST, format!("group {at} has no id")));
        }
        if groups.iter().any(|g: &Group| g.id == id) {
            return Err((ERROR_BAD_REQUEST, format!("group {id} is named twice")));
        }
        let name = clean_name(raw.get("name").and_then(Value::as_str).unwrap_or_default())?;
        let threads = raw.get("threadIds").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
        let mut kept: Vec<String> = Vec::new();
        for thread in threads {
            let placed = kept.iter().any(|t| t == thread) || groups.iter().any(|g: &Group| g.threads.iter().any(|t| t == thread));
            if !placed && !thread.trim().is_empty() {
                kept.push(thread.to_string());
            }
        }
        groups.push(Group { id: id.to_string(), name, threads: kept });
    }
    let wrote = {
        let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
        let now = stored(workspace)?;
        let newer = updated_at > now.updated_at;
        if newer {
            write(workspace, &groups, updated_at)?;
        }
        newer
    };
    Ok((read(workspace)?, wrote))
}

/// Takes [thread_ids] out of every group, as archiving does; whether any was in one.
/// A space with no groups is left untouched.
pub fn leave(workspace: &Path, thread_ids: &[String]) -> Result<bool, WsError> {
    if !file(workspace).exists() {
        return Ok(false);
    }
    let mut left = false;
    update(workspace, |groups| {
        for group in groups.iter_mut() {
            let before = group.threads.len();
            group.threads.retain(|t| !thread_ids.contains(t));
            left |= group.threads.len() != before;
        }
        Ok(())
    })?;
    Ok(left)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-tgroups-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn with_threads(dir: &Path, records: Value) {
        crate::threads::seed_threads(dir, &records.to_string());
    }

    fn names(reply: &Value) -> Vec<String> {
        reply["groups"].as_array().unwrap().iter().map(|g| g["name"].as_str().unwrap().to_string()).collect()
    }

    fn ids_in(reply: &Value, at: usize) -> Vec<String> {
        reply["groups"][at]["threadIds"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect()
    }

    fn stamp(reply: &Value) -> u64 {
        reply["updatedAt"].as_u64().unwrap()
    }

    #[test]
    fn a_space_with_no_file_has_no_groups_and_archiving_writes_none() {
        let dir = scratch("none");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}]));
        assert_eq!(read(&dir).unwrap()["groups"], json!([]));
        assert_eq!(stamp(&read(&dir).unwrap()), 0);
        assert!(!leave(&dir, &["t-1".into()]).unwrap());
        assert!(!file(&dir).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn groups_are_made_named_reordered_renamed_and_deleted() {
        let dir = scratch("crud");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}, {"id": "t-2", "title": "b"}]));
        let made = create(&dir, "  Upcoming \n work ", None, false).unwrap();
        assert_eq!(names(&made), ["Upcoming work"]);
        let upcoming = made["created"].as_str().unwrap().to_string();
        assert!(upcoming.starts_with("g-"));
        let current = create(&dir, "Current", Some("t-2"), false).unwrap()["created"].as_str().unwrap().to_string();
        assert_eq!(ids_in(&read(&dir).unwrap(), 1), ["t-2"]);

        let moved = move_to(&dir, &current, 0).unwrap();
        assert_eq!(names(&moved), ["Current", "Upcoming work"]);
        // Past the end goes last.
        assert_eq!(names(&move_to(&dir, &current, 9).unwrap()), ["Upcoming work", "Current"]);

        assert_eq!(names(&rename(&dir, &upcoming, "Next").unwrap()), ["Next", "Current"]);
        assert!(rename(&dir, &upcoming, "   ").is_err());
        assert!(create(&dir, "", None, false).is_err());
        assert_eq!(clean_name(&"x".repeat(80)).unwrap().len(), NAME_MAX);

        // Deleting a group sends its threads back to the list: no group holds them.
        let left = delete(&dir, &current).unwrap();
        assert_eq!(names(&left), ["Next"]);
        assert!(ids_in(&left, 0).is_empty());
        assert!(delete(&dir, "g-gone").is_ok());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_thread_is_in_one_group_and_a_sub_thread_moves_its_parent() {
        let dir = scratch("move");
        with_threads(
            &dir,
            json!([
                {"id": "t-1", "title": "parent"},
                {"id": "t-2", "title": "child", "parentId": "t-1"},
                {"id": "t-3", "title": "grandchild", "parentId": "t-2"},
                {"id": "t-4", "title": "other"}
            ]),
        );
        let a = create(&dir, "A", None, false).unwrap()["created"].as_str().unwrap().to_string();
        let b = create(&dir, "B", None, false).unwrap()["created"].as_str().unwrap().to_string();
        set_thread(&dir, "t-3", Some(&a), false).unwrap();
        let now = set_thread(&dir, "t-4", Some(&a), false).unwrap();
        assert_eq!(ids_in(&now, 0), ["t-1", "t-4"]);
        // Into B: out of A.
        let now = set_thread(&dir, "t-1", Some(&b), false).unwrap();
        assert_eq!(ids_in(&now, 0), ["t-4"]);
        assert_eq!(ids_in(&now, 1), ["t-1"]);
        // Out of every group.
        let now = set_thread(&dir, "t-1", None, false).unwrap();
        assert!(ids_in(&now, 1).is_empty());
        assert!(set_thread(&dir, "t-nope", Some(&a), false).is_err());
        assert!(set_thread(&dir, "t-4", Some("g-nope"), false).is_err());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn another_computers_thread_joins_a_group_and_stays_in_it() {
        let dir = scratch("elsewhere");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}, {"id": "t-2", "title": "old", "archivedAt": "2026-01-01T00:00:00Z"}]));
        let a = create(&dir, "A", Some("t-far"), true).unwrap()["created"].as_str().unwrap().to_string();
        assert_eq!(ids_in(&read(&dir).unwrap(), 0), ["t-far"]);
        let now = set_thread(&dir, "t-1", Some(&a), false).unwrap();
        assert_eq!(ids_in(&now, 0), ["t-far", "t-1"]);
        // Said to be elsewhere, this computer's own archived thread is still refused.
        assert!(set_thread(&dir, "t-2", Some(&a), true).is_err());
        let now = set_thread(&dir, "t-far", None, true).unwrap();
        assert_eq!(ids_in(&now, 0), ["t-1"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_archived_thread_leaves_its_group_and_comes_back_ungrouped() {
        let dir = scratch("archive");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}, {"id": "t-2", "title": "b"}]));
        let a = create(&dir, "A", Some("t-1"), false).unwrap()["created"].as_str().unwrap().to_string();
        set_thread(&dir, "t-2", Some(&a), false).unwrap();
        crate::threads::archive_thread(&dir, "t-1", true).unwrap();
        assert_eq!(stored(&dir).unwrap().groups[0].threads, ["t-2"]);
        crate::threads::archive_thread(&dir, "t-1", false).unwrap();
        assert_eq!(ids_in(&read(&dir).unwrap(), 0), ["t-2"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_closed_thread_leaves_its_group() {
        let dir = scratch("closed");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}, {"id": "t-2", "title": "b"}]));
        let a = create(&dir, "A", Some("t-1"), false).unwrap()["created"].as_str().unwrap().to_string();
        set_thread(&dir, "t-2", Some(&a), false).unwrap();
        crate::threads::remove_thread(&dir, "t-1").unwrap();
        assert_eq!(stored(&dir).unwrap().groups[0].threads, ["t-2"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_read_drops_its_own_threads_that_are_archived_or_not_at_the_top() {
        let dir = scratch("prune");
        with_threads(
            &dir,
            json!([
                {"id": "t-1", "title": "a"},
                {"id": "t-2", "title": "b", "parentId": "t-1"},
                {"id": "t-3", "title": "c", "archivedAt": "2026-01-01T00:00:00Z"}
            ]),
        );
        fs::write(file(&dir), r#"{"groups":[{"id":"g-1","name":"A","threads":["t-1","t-far","t-2","t-3"]}]}"#).unwrap();
        // t-far is no thread of this computer's: another one's, so it stays.
        assert_eq!(ids_in(&read(&dir).unwrap(), 0), ["t-1", "t-far"]);
        // A file from before updatedAt is as new as its last change.
        assert!(stamp(&read(&dir).unwrap()) > 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_newer_copy_is_put_over_an_older_one_and_never_the_other_way() {
        let dir = scratch("put");
        with_threads(&dir, json!([{"id": "t-1", "title": "a"}]));
        let mine = create(&dir, "Mine", Some("t-1"), false).unwrap();
        let at = stamp(&mine);
        assert!(at > 0);

        let theirs = json!([
            {"id": "g-a", "name": "  Theirs ", "threadIds": ["t-far", "t-1"]},
            {"id": "g-b", "name": "Next", "threadIds": ["t-1", "t-other"]}
        ]);
        // Older or as old: kept as it is.
        let (kept, wrote) = put(&dir, theirs.as_array().unwrap(), at).unwrap();
        assert!(!wrote);
        assert_eq!(names(&kept), ["Mine"]);

        let (now, wrote) = put(&dir, theirs.as_array().unwrap(), at + 10).unwrap();
        assert!(wrote);
        assert_eq!(names(&now), ["Theirs", "Next"]);
        assert_eq!(stamp(&now), at + 10);
        // A thread named by two groups stays in the first.
        assert_eq!(ids_in(&now, 0), ["t-far", "t-1"]);
        assert_eq!(ids_in(&now, 1), ["t-other"]);

        // A write here afterwards is newer than the copy it took, whatever this clock says.
        let renamed = rename(&dir, "g-b", "Later").unwrap();
        assert!(stamp(&renamed) > at + 10);

        // A bad copy is refused and nothing changes.
        assert!(put(&dir, json!([{"id": "", "name": "x"}]).as_array().unwrap(), u64::MAX).is_err());
        assert!(put(&dir, json!([{"id": "g-a", "name": "x"}, {"id": "g-a", "name": "y"}]).as_array().unwrap(), u64::MAX).is_err());
        assert!(put(&dir, json!([{"id": "g-a", "name": " "}]).as_array().unwrap(), u64::MAX).is_err());
        assert_eq!(names(&read(&dir).unwrap()), ["Theirs", "Later"]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_damaged_file_is_refused_and_left_as_it_is() {
        let dir = scratch("damaged");
        with_threads(&dir, json!([]));
        fs::write(file(&dir), "{nope").unwrap();
        assert!(read(&dir).is_err());
        assert!(create(&dir, "A", None, false).is_err());
        assert!(put(&dir, &[], u64::MAX).is_err());
        assert_eq!(fs::read_to_string(file(&dir)).unwrap(), "{nope");
        let _ = fs::remove_dir_all(&dir);
    }
}
