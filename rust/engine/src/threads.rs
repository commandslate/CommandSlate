// Workspaces and threads, kept in the store (`db.rs`) and read for a client
// (thr1). Records pass through untouched, so nothing a newer app writes is
// lost. A client's relay turn is appended to a chat transcript in the
// transcript's own shape, and a created, renamed or archived thread is
// written in the store's.

use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use serde_json::{json, Map, Value};

use crate::protocol::{dart_json, SessionKey};
use crate::sync::Locked;

/// The providers with a headless chat.
pub const CHAT_PROVIDERS: [&str; crate::providers::IDS.len()] = crate::providers::IDS;

/// The phone message prefix's counterpart for a client of the engine.
pub const CLIENT_MESSAGE_PREFIX: &str = "[Message from the operator by engine client]";

/// Whether paths compare case-insensitively, as `SessionKey` keys them.
pub fn case_insensitive() -> bool {
    !cfg!(target_os = "linux")
}

/// `workspaces/`, or an older build's `boards/` when only
/// that is a real directory.
pub(crate) fn workspaces_data_root(data_root: &Path) -> PathBuf {
    let current = data_root.join("workspaces");
    if current.is_dir() {
        return current;
    }
    let legacy = data_root.join("boards");
    let is_link = fs::symlink_metadata(&legacy).is_ok_and(|m| m.file_type().is_symlink());
    if !is_link && legacy.is_dir() {
        return legacy;
    }
    current
}

/// Every workspace in the store's list, with the dir that holds its threads.
pub fn workspaces(data_root: &Path) -> Result<Vec<Value>, String> {
    let entries = crate::workspaces::read_entries(data_root).map_err(|(_, e)| e)?;
    Ok(entries.iter().filter_map(Value::as_object).filter_map(|entry| crate::workspaces::describe(data_root, entry)).collect())
}

pub(crate) fn same_path(a: &str, b: &str) -> bool {
    let ci = case_insensitive();
    SessionKey::normalize_workspace_dir(a, ci) == SessionKey::normalize_workspace_dir(b, ci)
}

/// [workspace_dir] when the workspace list has it: a client reads only those.
pub fn known_workspace(data_root: &Path, workspace_dir: &str) -> Result<PathBuf, String> {
    let listed = workspaces(data_root)?;
    listed
        .iter()
        .filter_map(|w| w.get("workspaceDir").and_then(Value::as_str))
        .find(|dir| same_path(dir, workspace_dir))
        .map(PathBuf::from)
        .ok_or_else(|| format!("no workspace at {workspace_dir}"))
}

/// A record with [folder] as its one repo and no worktree, for the reads a
/// thread's checkouts answer to read a project's main checkout instead. Only
/// a folder the workspace at [workspace] lists, spelled as it lists it.
pub fn folder_record(data_root: &Path, workspace: &Path, folder: &str) -> Result<Value, String> {
    crate::workspaces::folders(data_root, workspace)
        .into_iter()
        .find(|f| same_path(f, folder))
        .map(|f| json!({"folders": [f]}))
        .ok_or_else(|| format!("{folder} is not a folder of this workspace"))
}

/// The workspace's threads as stored, in the list's order. A workspace with
/// none has none; a store that cannot be read is an error.
pub fn read_threads(workspace_dir: &Path) -> Result<Vec<Value>, String> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    Ok(crate::db::read(&root, |db| crate::db::read_threads(db, &workspace))?)
}

/// The workspace's thread list version: it moves on with every write, so a
/// reader that keeps what it read knows when to read again.
pub fn threads_version(workspace_dir: &Path) -> Option<i64> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    crate::db::read(&root, |db| crate::db::threads_version(db, &workspace)).ok()
}

/// `ThreadRecord.toJson`'s key order. A record the engine changes is put back
/// in it; keys a newer app wrote follow, in the order they came.
const RECORD_KEY_ORDER: [&str; 38] = [
    "id",
    "title",
    "dir",
    "origin",
    "folders",
    "parentId",
    "kind",
    "subThreadsOpen",
    "worktrees",
    "runWorktrees",
    "repoAgents",
    "repoRoles",
    "context",
    "attachments",
    "ticket",
    "ticket_url",
    "autostart",
    "autostartDeliveredAt",
    "firstWaitSettledAt",
    "pinned",
    "archivedAt",
    "outcome",
    "mergedAt",
    "firstPromptAt",
    "firstCommitAt",
    "firstPushAt",
    "needsYou",
    "provider",
    "agentProvider",
    "mode",
    "merge_to_main",
    "auto_add_repos",
    "max_sub_agents",
    "createdAt",
    "lastActiveAt",
    "lastWorkedAt",
    "workedMs",
    "tokens",
];

fn in_key_order(record: Map<String, Value>) -> Map<String, Value> {
    let mut rest = record;
    let mut out = Map::new();
    for key in RECORD_KEY_ORDER {
        if let Some(v) = rest.shift_remove(key) {
            out.insert(key.into(), v);
        }
    }
    out.extend(rest);
    out
}

/// Why a thread write was refused, with its wire error code.
pub type WriteError = (&'static str, String);

/// Held across each read-modify-write in this process; the store's write
/// transaction keeps other processes out.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Runs [change] on the workspace's records in one write transaction and
/// stores what it leaves. Nothing is stored when it refuses.
pub(crate) fn change_threads<R>(workspace_dir: &Path, change: impl FnOnce(&mut Vec<Value>) -> Result<R, WriteError>) -> Result<R, WriteError> {
    let _held = WRITES.locked();
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let mut refused = None;
    let out = crate::db::write(&root, |tx| {
        let mut records = crate::db::read_threads(tx, &workspace).map_err(|e| e.to_string())?;
        match change(&mut records) {
            Ok(out) => {
                crate::db::put_threads(tx, &workspace, &records).map_err(|e| e.to_string())?;
                Ok(Some(out))
            }
            Err(e) => {
                refused = Some(e);
                Ok(None)
            }
        }
    })
    .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e.to_string()))?;
    match (out, refused) {
        (Some(out), _) => Ok(out),
        (None, Some(e)) => Err(e),
        (None, None) => Err((crate::wire::ERROR_THREADS_UNREADABLE, "the thread write did not run".into())),
    }
}

/// Whether a thread write would be refused now: asked before slow work whose
/// result is written afterwards, so the work is not done for nothing.
pub fn writable(workspace_dir: &Path) -> Result<(), WriteError> {
    read_threads(workspace_dir).map(|_| ()).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))
}

/// Applies [change] to thread [thread_id]'s row in place without rewriting
/// every thread in the workspace.
fn update_thread_in_place(
    workspace_dir: &Path,
    thread_id: &str,
    bump_version: bool,
    change: impl FnOnce(Value) -> Value,
) -> Result<Value, WriteError> {
    let _held = WRITES.locked();
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let mut missing = false;
    let out = crate::db::write(&root, |tx| {
        let Some(existing) = crate::db::read_thread(tx, &workspace, thread_id).map_err(|e| e.to_string())? else {
            missing = true;
            return Ok(None);
        };
        let next = change(existing);
        crate::db::update_thread_row(tx, &workspace, thread_id, &next, bump_version).map_err(|e| e.to_string())?;
        Ok(Some(next))
    })
    .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e.to_string()))?;
    match out {
        Some(record) => Ok(record),
        None if missing => Err((crate::wire::ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}"))),
        None => Err((crate::wire::ERROR_THREADS_UNREADABLE, "the thread write did not run".into())),
    }
}

/// Applies [change] to thread [thread_id]'s record and writes it back.
pub fn update_thread(workspace_dir: &Path, thread_id: &str, change: impl FnOnce(Value) -> Value) -> Result<Value, WriteError> {
    update_thread_in_place(workspace_dir, thread_id, true, change)
}

fn clean_title(title: &str) -> Result<String, WriteError> {
    let title = title.trim();
    if title.is_empty() {
        return Err((crate::wire::ERROR_BAD_REQUEST, "a thread needs a title".into()));
    }
    Ok(title.to_string())
}

/// [record] changed by [change] and put back in `toJson`'s key order.
pub fn edited(record: Value, change: impl FnOnce(&mut Map<String, Value>)) -> Value {
    let Value::Object(mut map) = record else {
        return record;
    };
    change(&mut map);
    Value::Object(in_key_order(map))
}

/// `ThreadRecord.renamed(title:)` on a stored record; [title] is already
/// trimmed and not blank.
pub fn renamed_record(record: Value, title: &str) -> Value {
    edited(record, |r| {
        r.insert("title".into(), title.into());
        // A title given is the thread's own, whoever gave it.
        r.shift_remove(PROVISIONAL_TITLE);
    })
}

/// `ThreadRecord.withArchived`: archiving at [now] unpins and marks open work
/// abandoned; taking it out reopens abandoned work.
pub fn archived_record(record: Value, archived: bool, now: &str) -> Value {
    edited(record, |r| {
        let outcome = r.get("outcome").and_then(Value::as_str).map(str::to_string);
        if archived {
            r.insert("archivedAt".into(), now.into());
            r.shift_remove("pinned");
            if outcome.is_none() {
                r.insert("outcome".into(), "abandoned".into());
            }
        } else {
            r.shift_remove("archivedAt");
            if outcome.as_deref() == Some("abandoned") {
                r.shift_remove("outcome");
            }
        }
    })
}

/// The id of the thread whose worktrees [record] works in: its parent's for
/// a sub-thread, unless a coordinator started it on worktrees of its own.
pub fn worktree_owner_id(record: &Map<String, Value>) -> Option<&str> {
    if record.get(OWN_WORKTREES) == Some(&Value::Bool(true)) {
        return None;
    }
    record.get("parentId").and_then(Value::as_str)
}

/// Marks a sub-thread a coordinator started: it cuts and works in its own
/// worktrees, branched from the coordinator's.
pub const OWN_WORKTREES: &str = "ownWorktrees";

/// Marks a thread that coordinates sub-threads.
pub const COORDINATOR: &str = "coordinator";

/// Marks a thread the operator made a coordinator mid-thread (setCoordinator)
/// whose running conversation has not been told yet: its next turn carries
/// the coordinator section of the briefing once, and clears it.
pub const COORDINATOR_BRIEF_OWED: &str = "coordinatorBriefOwed";

/// Marks a coordinator that ends by opening a pull request for its group,
/// as a builder teammate's coordinators do, rather than waiting to be asked.
pub const OPENS_REQUEST: &str = "opensRequest";

/// Marks a coordinator started from a new space's composer, which makes the
/// space's repos itself, one per technology, rather than asking for them.
pub const NEW_SPACE: &str = "newSpace";

/// How a new space's coordinator lays out its repos, as the operator picked:
/// `monorepo` or `repos`; absent, it decides.
pub const NEW_SPACE_LAYOUT: &str = "newSpaceLayout";

/// The outside agent whose budgets a thread counts in: the one that started
/// it, or that started its coordinator.
pub const OUTSIDE_AGENT_ID: &str = "outsideAgentId";

/// Marks a thread whose request is a plugin or theme for CommandSlate.
pub const PLUGIN: &str = "plugin";

/// Marks a thread still titled from the first line of its request, which no
/// name will come to replace (one run on another computer, or by an engine
/// that cannot name threads): its agent is asked to name it (`name_thread`).
/// Any rename clears it.
pub const PROVISIONAL_TITLE: &str = "provisionalTitle";

/// The record `ThreadRecord(mode: ThreadMode.chatOnly, ...)` writes for a
/// new thread created at [now].
pub fn new_record(id: &str, title: &str, provider: Option<&str>, folders: &[String], now: &str) -> Value {
    let mut record = Map::new();
    record.insert("id".into(), id.into());
    record.insert("title".into(), title.into());
    record.insert("dir".into(), id.into());
    record.insert("origin".into(), "created".into());
    if !folders.is_empty() {
        record.insert("folders".into(), folders.into());
    }
    if let Some(p) = provider {
        record.insert("provider".into(), p.into());
    }
    record.insert("mode".into(), "chat_only".into());
    record.insert("createdAt".into(), now.into());
    record.insert("lastActiveAt".into(), now.into());
    Value::Object(record)
}

/// [spent_ms] more of
/// working time, and the thread last worked at [now].
pub fn worked_record(record: Value, spent_ms: i64, now: &str) -> Value {
    edited(record, |r| {
        let banked = r.get("workedMs").and_then(Value::as_i64).unwrap_or(0);
        if spent_ms > 0 {
            r.insert("workedMs".into(), (banked + spent_ms).into());
        }
        r.insert("lastActiveAt".into(), now.into());
        r.insert("lastWorkedAt".into(), now.into());
    })
}

/// Banks [spent_ms] of working time on thread [thread_id]'s record without
/// bumping `thread_list_versions` so watched-thread caches stay warm.
pub fn add_worked(workspace_dir: &Path, thread_id: &str, spent_ms: i64) -> Result<Value, WriteError> {
    let now = dart_local_now();
    update_thread_in_place(workspace_dir, thread_id, false, |r| worked_record(r, spent_ms, &now))
}

/// Retitles a thread; the id, and with it every path, stays.
pub fn rename_thread(workspace_dir: &Path, thread_id: &str, title: &str) -> Result<Value, WriteError> {
    let title = clean_title(title)?;
    update_thread(workspace_dir, thread_id, |r| renamed_record(r, &title))
}

/// Moves a thread into the Archive or out of it, its sub-threads at every
/// depth with it (subrm1); a sub-thread's `parentId` stays, so it is still
/// nested when it comes back.
pub fn archive_thread(workspace_dir: &Path, thread_id: &str, archived: bool) -> Result<Value, WriteError> {
    let now = dart_local_now();
    let record = change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        archive_subtree(records, at, archived, &now);
        // shelf1: one brought back is in the list, and stays a while.
        records[at] = crate::thread_shelf::set_down(records[at].take(), !archived, crate::questions::now_ms());
        Ok(records[at].clone())
    })?;
    // tgrp1: an archived thread leaves its group, so it comes back ungrouped.
    if archived {
        if let Err((_, why)) = crate::thread_groups::leave(workspace_dir, &[thread_id.to_string()]) {
            eprintln!("cs-engine: thread {thread_id} stayed in its group: {why}");
        }
    }
    Ok(record)
}

/// Where [thread_id] is in [records], or the unknown thread's refusal.
fn position_of(records: &[Value], thread_id: &str) -> Result<usize, WriteError> {
    records
        .iter()
        .position(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .ok_or_else(|| (crate::wire::ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))
}

/// [archived_record] on the record at [at] and its descendants. Archiving
/// stamps the descendants still in the list with the thread's `archivedAt`
/// (and re-stamps those that went with it before); taking it out brings
/// back the descendants bearing that stamp, so one archived on its own
/// earlier stays in the Archive.
fn archive_subtree(records: &mut [Value], at: usize, archived: bool, now: &str) {
    let stamp_of = |r: &Value| r.get("archivedAt").and_then(Value::as_str).map(str::to_string);
    let stamp = stamp_of(&records[at]);
    let id = records[at].get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    let subtree: std::collections::HashSet<String> =
        descendants(records, &id).into_iter().filter_map(|(r, _)| r.get("id").and_then(Value::as_str).map(str::to_string)).collect();
    for record in records.iter_mut() {
        let in_subtree = record.get("id").and_then(Value::as_str).is_some_and(|id| subtree.contains(id));
        let own = stamp_of(record);
        let went_with_it = own.is_some() && own == stamp;
        let goes = in_subtree && if archived { own.is_none() || went_with_it } else { went_with_it };
        if goes {
            *record = archived_record(record.take(), archived, now);
        }
    }
    records[at] = archived_record(records[at].take(), archived, now);
}

/// [thread_id]'s sub-threads at every depth in [records], each with its
/// depth (1 for a child, 2 for a grandchild), parents before their children
/// and siblings in the list's order. A loop in `parentId`s ends at the first
/// thread seen again.
pub fn descendants<'a>(records: &'a [Value], thread_id: &str) -> Vec<(&'a Value, usize)> {
    let id_of = |r: &'a Value| r.get("id").and_then(Value::as_str);
    let children = |parent: &str, depth: usize| -> Vec<(&'a Value, usize)> {
        let mut kids: Vec<_> = records.iter().filter(|r| r.get("parentId").and_then(Value::as_str) == Some(parent)).map(|r| (r, depth)).collect();
        kids.reverse();
        kids
    };
    let mut seen = std::collections::HashSet::from([thread_id.to_string()]);
    let mut stack = children(thread_id, 1);
    let mut out = Vec::new();
    while let Some((record, depth)) = stack.pop() {
        let Some(id) = id_of(record) else { continue };
        if !seen.insert(id.to_string()) {
            continue;
        }
        out.push((record, depth));
        stack.extend(children(id, depth + 1));
    }
    out
}

/// `ThreadRecord.withPinned`: pinning takes the thread out of the Archive.
pub fn pinned_record(record: Value, pinned: bool) -> Value {
    let archived = record.get("archivedAt").is_some_and(|at| !at.is_null());
    let record = if pinned && archived { archived_record(record, false, "") } else { record };
    edited(record, |r| {
        if pinned {
            r.insert("pinned".into(), true.into());
        } else {
            r.shift_remove("pinned");
        }
    })
}

/// Pins a thread or unpins it. Pinning an archived thread takes it out of
/// the Archive as [archive_thread] does, with the sub-threads that went with it.
pub fn pin_thread(workspace_dir: &Path, thread_id: &str, pinned: bool) -> Result<Value, WriteError> {
    change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        let archived = records[at].get("archivedAt").is_some_and(|at| !at.is_null());
        if pinned && archived {
            archive_subtree(records, at, false, "");
        }
        let record = pinned_record(records[at].take(), pinned);
        // shelf1: pinned, it is wanted in the list; unpinned, quiet counts from now.
        records[at] = crate::thread_shelf::set_down(record, !pinned, crate::questions::now_ms());
        Ok(records[at].clone())
    })
}

/// Marks a thread as one attempt at a task given to several agents at once
/// (try1): every attempt of the task holds the same id, until one is kept.
pub const ATTEMPT_GROUP: &str = "attemptGroup";

/// On an attempt that a thread's chat asked for (try1): that thread's id. Gone with [ATTEMPT_GROUP].
pub const ATTEMPT_ROOT: &str = "attemptRoot";

/// The longest attempt group id taken; a longer one is refused.
pub const ATTEMPT_GROUP_MAX: usize = 64;

/// Keeps [thread_id], one attempt of a task (try1): it becomes an ordinary
/// thread, and every other open attempt of its group is archived as
/// [archive_thread] does, worktrees and branches kept, so any of them can
/// be brought back. Every attempt loses the mark, so one brought back is an
/// ordinary thread too. Answers the kept record and the ids archived.
/// Refused as badRequest for a thread that is no attempt.
pub fn keep_attempt(workspace_dir: &Path, thread_id: &str) -> Result<(Value, Vec<String>), WriteError> {
    let now = dart_local_now();
    let (kept, others) = change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        let Some(group) = records[at].get(ATTEMPT_GROUP).and_then(Value::as_str).map(str::to_string) else {
            return Err((crate::wire::ERROR_BAD_REQUEST, format!("thread {thread_id} is not an attempt")));
        };
        let in_group = |r: &Value| r.get(ATTEMPT_GROUP).and_then(Value::as_str) == Some(group.as_str());
        let open = |r: &Value| r.get("archivedAt").is_none_or(Value::is_null);
        let others: Vec<usize> = (0..records.len()).filter(|&i| i != at && in_group(&records[i]) && open(&records[i])).collect();
        let ids: Vec<String> = others.iter().filter_map(|&i| records[i].get("id").and_then(Value::as_str).map(str::to_string)).collect();
        for &i in &others {
            archive_subtree(records, i, true, &now);
        }
        for record in records.iter_mut().filter(|r| in_group(r)) {
            *record = edited(record.take(), |r| {
                r.shift_remove(ATTEMPT_GROUP);
                r.shift_remove(ATTEMPT_ROOT);
            });
        }
        Ok((records[at].clone(), ids))
    })?;
    // tgrp1: as archive_thread, an archived attempt leaves its group.
    if !others.is_empty() {
        if let Err((_, why)) = crate::thread_groups::leave(workspace_dir, &others) {
            eprintln!("cs-engine: attempts {others:?} stayed in their group: {why}");
        }
    }
    Ok((kept, others))
}

/// The order a coordinator's group lands in, as the operator took it from
/// a land plan's suggestion (olap1); an empty [order] clears it.
pub fn set_land_order(workspace_dir: &Path, thread_id: &str, order: &[String]) -> Result<Value, WriteError> {
    update_thread(workspace_dir, thread_id, |r| {
        edited(r, |r| {
            if order.is_empty() {
                r.shift_remove("landOrder");
            } else {
                r.insert("landOrder".into(), order.into());
            }
        })
    })
}

/// Switches the watch on a thread's PRs/MRs (prw1) on, from now, or off.
/// Switched on again while on, it goes on from where it was.
pub fn watch_requests(workspace_dir: &Path, thread_id: &str, on: bool) -> Result<Value, WriteError> {
    use crate::pr_watch::WATCH;
    update_thread(workspace_dir, thread_id, |r| {
        edited(r, |r| {
            if !on {
                r.shift_remove(WATCH);
            } else if !r.contains_key(WATCH) {
                r.insert(WATCH.into(), dart_utc_now().into());
            }
        })
    })
}

/// Makes top-level thread [thread_id] a coordinator, as the operator asks
/// (setCoordinator, never an agent on its own): the record gets
/// [COORDINATOR], and [COORDINATOR_BRIEF_OWED] so a conversation already
/// running is told at its next turn. A sub-thread and an archived thread are
/// refused; one already a coordinator is left as it is.
pub fn set_coordinator(workspace_dir: &Path, thread_id: &str) -> Result<Value, WriteError> {
    change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        let record = &records[at];
        if record.get("parentId").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
            return Err((crate::wire::ERROR_BAD_REQUEST, format!("{thread_id} is a sub-thread: only a top-level thread can coordinate")));
        }
        if record.get("archivedAt").is_some_and(|at| !at.is_null()) {
            return Err((crate::wire::ERROR_BAD_REQUEST, format!("{thread_id} is archived")));
        }
        if record.get(COORDINATOR) != Some(&Value::Bool(true)) {
            records[at] = edited(records[at].take(), |r| {
                r.insert(COORDINATOR.into(), true.into());
                r.insert(COORDINATOR_BRIEF_OWED.into(), true.into());
            });
        }
        Ok(records[at].clone())
    })
}

/// Whether thread [thread_id] was owed the coordinator section
/// ([COORDINATOR_BRIEF_OWED]), clearing it: true once only.
pub fn take_coordinator_brief(workspace_dir: &Path, thread_id: &str) -> bool {
    take_owed(workspace_dir, thread_id, COORDINATOR_BRIEF_OWED)
}

/// Owes coordinator [thread_id] its section again ([COORDINATOR_BRIEF_OWED]),
/// after one taken to send at once did not reach it: its next turn takes it.
pub fn owe_coordinator_brief(workspace_dir: &Path, thread_id: &str) -> Result<(), WriteError> {
    change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        if records[at].get(COORDINATOR) == Some(&Value::Bool(true)) {
            records[at] = edited(records[at].take(), |r| {
                r.insert(COORDINATOR_BRIEF_OWED.into(), true.into());
            });
        }
        Ok(())
    })
}

/// Whether thread [thread_id]'s record has marker [key], clearing it.
fn take_owed(workspace_dir: &Path, thread_id: &str, key: &str) -> bool {
    let owes = |r: &Value| r.get(key) == Some(&Value::Bool(true));
    let is_it = |r: &Value| r.get("id").and_then(Value::as_str) == Some(thread_id);
    if !read_threads(workspace_dir).unwrap_or_default().iter().any(|r| is_it(r) && owes(r)) {
        return false;
    }
    change_threads(workspace_dir, |records| {
        let at = position_of(records, thread_id)?;
        let owed = owes(&records[at]);
        if owed {
            records[at] = edited(records[at].take(), |r| {
                r.shift_remove(key);
            });
        }
        Ok(owed)
    })
    .unwrap_or(false)
}

/// Moves a thread to [provider]: the record names it, and its transcript
/// becomes the one written last, which is how [resolve_chat] picks a chat.
pub fn set_provider(workspace_dir: &Path, thread_id: &str, provider: &str) -> Result<Value, WriteError> {
    if crate::providers::get(provider).is_none() {
        return Err((crate::wire::ERROR_BAD_REQUEST, format!("no provider {provider}")));
    }
    let record = update_thread(workspace_dir, thread_id, |r| {
        edited(r, |r| {
            r.insert("provider".into(), provider.into());
        })
    })?;
    let target = ChatTarget { thread_id: thread_id.into(), thread_dir: dir_of(workspace_dir, &record), provider: provider.into() };
    let path = target.transcript();
    let touched = path
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|_| fs::OpenOptions::new().create(true).append(true).open(&path))
        .and_then(|file| file.set_modified(SystemTime::now()));
    let unwritten = crate::wire::ERROR_THREADS_UNREADABLE;
    touched.map_err(|e| (unwritten, format!("{}: {e}", path.display())))?;
    Ok(record)
}

/// A thread's own directory, or the workspace's for an adopted one.
pub(crate) fn dir_of(workspace_dir: &Path, record: &Value) -> PathBuf {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    if record.get("dir").and_then(Value::as_str) == Some(".") || !valid_thread_id(id) {
        workspace_dir.to_path_buf()
    } else {
        workspace_dir.join("threads").join(id)
    }
}

/// A thread that left the list: its id, and its directory when that is its
/// own to delete.
pub struct Removed {
    pub id: String,
    pub own_dir: Option<PathBuf>,
}

/// Drops [thread_id]'s
/// record and its sub-threads' at every depth, keeping each in the store's
/// `closed_threads` as it was, open work marked abandoned, so Insights still
/// has its title and parent. Nothing under `threads/` is touched, and a
/// sub-thread's ancestors stay.
pub fn remove_thread(workspace_dir: &Path, thread_id: &str) -> Result<Vec<Removed>, WriteError> {
    let _held = WRITES.locked();
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let id_of = |r: &Value| r.get("id").and_then(Value::as_str).map(str::to_string);
    let now = dart_utc_now();
    let gone = crate::db::write(&root, |tx| {
        let records = crate::db::read_threads(tx, &workspace).map_err(|e| e.to_string())?;
        if !records.iter().any(|r| id_of(r).as_deref() == Some(thread_id)) {
            return Ok(None);
        }
        let mut going: std::collections::HashSet<String> = descendants(&records, thread_id).into_iter().filter_map(|(r, _)| id_of(r)).collect();
        going.insert(thread_id.to_string());
        let goes = |r: &Value| id_of(r).is_some_and(|id| going.contains(&id));
        let (gone, kept): (Vec<Value>, Vec<Value>) = records.into_iter().partition(goes);
        crate::db::put_threads(tx, &workspace, &kept).map_err(|e| e.to_string())?;
        for record in &gone {
            let closed = edited(record.clone(), |r| {
                if r.get("outcome").is_none_or(Value::is_null) {
                    r.insert("outcome".into(), "abandoned".into());
                }
                r.insert("closedAt".into(), now.clone().into());
            });
            crate::db::put_closed_thread(tx, &workspace, &closed, Some(&now)).map_err(|e| e.to_string())?;
        }
        Ok(Some(gone))
    })
    .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e.to_string()))?
    .ok_or_else(|| (crate::wire::ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    // tgrp2: a closed thread leaves its group; a group keeps ids it has no record of, as another computer's.
    if let Err((_, why)) = crate::thread_groups::leave(workspace_dir, &[thread_id.to_string()]) {
        eprintln!("cs-engine: closed thread {thread_id} stayed in its group: {why}");
    }
    Ok(gone
        .iter()
        .map(|record| {
            let dir = dir_of(workspace_dir, record);
            Removed { id: id_of(record).unwrap_or_default(), own_dir: (dir != workspace_dir).then_some(dir) }
        })
        .collect())
}

/// Drops the records of [ids] as if they had never been made: no
/// `closed_threads` entry, so Insights never counts them. For a thread a
/// move to this computer made and then took back (tmove1); [remove_thread]
/// is how a thread the operator closes goes.
pub fn forget_threads(workspace_dir: &Path, ids: &[String]) -> Result<(), WriteError> {
    change_threads(workspace_dir, |records| {
        records.retain(|r| r.get("id").and_then(Value::as_str).is_none_or(|id| !ids.iter().any(|gone| gone == id)));
        Ok(())
    })
}

/// The workspace's closed threads, oldest close first.
pub fn closed_threads(workspace_dir: &Path) -> Vec<Value> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    crate::db::read(&root, |db| crate::db::read_closed_threads(db, &workspace)).unwrap_or_default()
}

/// `t-` and 16 hex digits.
fn new_thread_id() -> String {
    let digits: String = (0..8).map(|_| format!("{:02x}", rand::random::<u8>())).collect();
    format!("t-{digits}")
}

/// A Chat only thread with its own directory, as `ThreadStore` records one:
/// an id no record or `threads/` directory holds, then `threads/<id>/panes`.
/// [folders] are repos it works in where they are, with no worktree cut.
/// [stamp] goes on the record as it is (a teammate's `startedBy` and
/// `fromTeammate`, `team_store::owned_thread_stamp`).
#[allow(clippy::too_many_arguments)]
pub fn create_thread(
    workspace_dir: &Path,
    title: &str,
    provider: Option<&str>,
    folders: &[String],
    coordinator: bool,
    opens_request: bool,
    makes_plugin: bool,
    stamp: &Map<String, Value>,
) -> Result<Value, WriteError> {
    let title = new_thread_title(title, provider)?;
    // Unnamed, it starts on the space's default agent where that can run.
    let provider = provider.or_else(|| crate::workspace_settings::default_agent(workspace_dir, crate::workspace_settings::ready_here));
    let made = change_threads(workspace_dir, |records| {
        let id = unused_id(workspace_dir, records)?;
        let mut record = new_record(&id, &title, provider, folders, &dart_local_now());
        if coordinator {
            record[COORDINATOR] = true.into();
            if opens_request {
                record[OPENS_REQUEST] = true.into();
            }
        }
        if makes_plugin {
            record[PLUGIN] = true.into();
        }
        for (key, value) in stamp {
            record[key.as_str()] = value.clone();
        }
        push_record(workspace_dir, records, record)
    })?;
    if let (Some(id), Some(provider)) = (made.get("id").and_then(Value::as_str), provider) {
        crate::workspace_settings::start_on_default(workspace_dir, id, provider);
    }
    Ok(made)
}

/// A new thread's [title], trimmed, refused when blank or when [provider]
/// is no chat provider: checked before anything the thread needs is made.
pub fn new_thread_title(title: &str, provider: Option<&str>) -> Result<String, WriteError> {
    let title = clean_title(title)?;
    if let Some(p) = provider {
        if crate::providers::get(p).is_none() {
            return Err((crate::wire::ERROR_BAD_REQUEST, format!("no chat provider {p}")));
        }
    }
    Ok(title)
}

fn unused_id(workspace_dir: &Path, records: &[Value]) -> Result<String, WriteError> {
    let threads_dir = workspace_dir.join("threads");
    (0..8)
        .map(|_| new_thread_id())
        .find(|id| !id_taken(&threads_dir, records, id))
        .ok_or_else(|| (crate::wire::ERROR_THREADS_UNREADABLE, "could not mint an unused thread id".to_string()))
}

fn id_taken(threads_dir: &Path, records: &[Value], id: &str) -> bool {
    threads_dir.join(id).exists() || records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(id))
}

/// Makes `threads/<id>/panes` and appends [record] to the list.
fn push_record(workspace_dir: &Path, records: &mut Vec<Value>, record: Value) -> Result<Value, WriteError> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    fs::create_dir_all(workspace_dir.join("threads").join(id).join("panes"))
        .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, format!("thread dir: {e}")))?;
    records.push(record.clone());
    Ok(record)
}

/// An id no record or `threads/` directory
/// holds now, for a create that needs it before the record exists.
pub fn fresh_thread_id(workspace_dir: &Path) -> Result<String, WriteError> {
    let records = read_threads(workspace_dir).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    unused_id(workspace_dir, &records)
}

/// Writes a composed new record, refused when its id was taken meanwhile.
pub fn insert_record(workspace_dir: &Path, record: Value) -> Result<Value, WriteError> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    if !valid_thread_id(&id) {
        return Err((crate::wire::ERROR_BAD_REQUEST, format!("bad thread id {id}")));
    }
    change_threads(workspace_dir, |records| {
        if id_taken(&workspace_dir.join("threads"), records, &id) {
            return Err((crate::wire::ERROR_THREADS_UNREADABLE, format!("thread {id} exists")));
        }
        let record = edited(record, |_| {});
        push_record(workspace_dir, records, record)
    })
}

/// Writes the record of a thread moved here from another workspace of this
/// engine (home1), whose folder is in place already: refused when a record
/// here has its id.
pub fn insert_record_moved(workspace_dir: &Path, record: Value) -> Result<Value, WriteError> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
    if !valid_thread_id(&id) {
        return Err((crate::wire::ERROR_BAD_REQUEST, format!("bad thread id {id}")));
    }
    change_threads(workspace_dir, |records| {
        if records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str())) {
            return Err((crate::wire::ERROR_THREADS_UNREADABLE, format!("thread {id} exists")));
        }
        let record = edited(record, |_| {});
        push_record(workspace_dir, records, record)
    })
}

fn valid_thread_id(id: &str) -> bool {
    !id.is_empty() && id != "." && id != ".." && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Where a thread's chat is, or why a client cannot have it.
#[derive(Debug, Clone)]
pub struct ChatTarget {
    pub thread_id: String,
    pub thread_dir: PathBuf,
    pub provider: String,
}

impl ChatTarget {
    pub fn transcript(&self) -> PathBuf {
        self.thread_dir.join("chat").join(format!("{}-{}.ndjson", self.thread_id, self.provider))
    }

    pub fn session_key(&self) -> SessionKey {
        SessionKey {
            workspace_dir: SessionKey::normalize_workspace_dir(&self.thread_dir.to_string_lossy(), case_insensitive()),
            pane_id: format!("chat:{}:{}", self.thread_id, self.provider),
        }
    }

    pub fn takes_stdin_turns(&self) -> bool {
        crate::providers::get(&self.provider).is_some_and(|p| p.turns == crate::providers::Turns::Stdin)
    }
}

/// Reads the workspace's threads to find [thread_id]'s chat. A caller that
/// holds the record already asks [chat_of_record].
pub fn resolve_chat(workspace_dir: &Path, thread_id: &str) -> Result<ChatTarget, String> {
    if !valid_thread_id(thread_id) {
        return Err(format!("no thread {thread_id}"));
    }
    let records = read_threads(workspace_dir)?;
    let record =
        records.iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id)).ok_or_else(|| format!("no thread {thread_id}"))?;
    chat_of_record(workspace_dir, record)
}

/// The record's dir and provider. Only a record with no provider (one from
/// before providers were recorded) falls back to the provider whose
/// transcript was written last, then to the workspace's default agent.
pub fn chat_of_record(workspace_dir: &Path, record: &Value) -> Result<ChatTarget, String> {
    let thread_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    if !valid_thread_id(thread_id) {
        return Err(format!("no thread {thread_id}"));
    }
    let thread_dir = if record.get("dir").and_then(Value::as_str) == Some(".") {
        workspace_dir.to_path_buf()
    } else {
        workspace_dir.join("threads").join(thread_id)
    };
    // The record's provider is the thread's agent: set_provider, a fork, a
    // move and a teammate switch all write it. A transcript is only read
    // for a record with none, so a chat that started on another harness
    // (a pre-warm racing a provider switch) never takes the thread over.
    if let Some(provider) = record.get("provider").and_then(Value::as_str).filter(|p| crate::providers::known(p)) {
        return Ok(ChatTarget { thread_id: thread_id.into(), thread_dir, provider: provider.into() });
    }
    let mut newest: Option<(SystemTime, &str)> = None;
    for provider in crate::providers::every().map(|p| p.id) {
        let target = ChatTarget { thread_id: thread_id.into(), thread_dir: thread_dir.clone(), provider: provider.into() };
        if let Ok(modified) = fs::metadata(target.transcript()).and_then(|m| m.modified()) {
            if newest.is_none_or(|(t, _)| modified > t) {
                newest = Some((modified, provider));
            }
        }
    }
    let provider = match newest {
        Some((_, p)) => p.to_string(),
        None => crate::workspace_settings::default_agent(workspace_dir, crate::workspace_settings::ready_here).unwrap_or("claude").to_string(),
    };
    Ok(ChatTarget { thread_id: thread_id.into(), thread_dir, provider })
}

/// Kept for the phone link's modules while they are taken out: no app
/// window holds a workspace's threads any more, since the app reads and
/// writes them through the engine.
pub fn app_attached(_workspace_dir: &Path) -> bool {
    false
}

/// Microseconds only when nonzero.
pub fn dart_utc_now() -> String {
    let now = chrono::Utc::now();
    let micros = now.timestamp_subsec_micros();
    let base = now.format("%Y-%m-%dT%H:%M:%S").to_string();
    let (ms, us) = (micros / 1000, micros % 1000);
    if us == 0 {
        format!("{base}.{ms:03}Z")
    } else {
        format!("{base}.{ms:03}{us:03}Z")
    }
}

/// Local time, no offset.
pub fn dart_local_now() -> String {
    let now = chrono::Local::now();
    let micros = now.timestamp_subsec_micros() % 1_000_000;
    let base = now.format("%Y-%m-%dT%H:%M:%S").to_string();
    let (ms, us) = (micros / 1000, micros % 1000);
    if us == 0 {
        format!("{base}.{ms:03}")
    } else {
        format!("{base}.{ms:03}{us:03}")
    }
}

/// A relay turn as a transcript line.
pub fn relay_turn_line(provider: &str, text: &str, ts: &str) -> String {
    dart_json(&json!({
        "v": 1,
        "ts": ts,
        "provider": provider,
        "kind": "turn",
        "role": "relay",
        "text": text,
    }))
}

/// A Claude stream-json user turn.
pub fn claude_user_turn(text: &str) -> String {
    let turn = json!({
        "type": "user",
        "message": {"role": "user", "content": [{"type": "text", "text": text}]},
    });
    format!("{}\n", dart_json(&turn))
}

/// The control request for Claude Code's commands, models, subagents and
/// account. Safe to send at
/// any point and more than once.
pub fn claude_initialize(seq: u64) -> String {
    let request = json!({
        "type": "control_request",
        "request_id": format!("{}{seq}", crate::chat::claude::INITIALIZE_REQUEST_PREFIX),
        "request": {"subtype": "initialize"},
    });
    format!("{}\n", dart_json(&request))
}

/// Appends [line] and a newline to the transcript, creating `chat/` if needed.
pub fn append_record(target: &ChatTarget, line: &str) -> std::io::Result<()> {
    use std::io::Write;
    let path = target.transcript();
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut file = fs::OpenOptions::new().create(true).append(true).open(path)?;
    file.write_all(format!("{line}\n").as_bytes())?;
    let synced = file.sync_data();
    // Whoever watches the chat folds it in now, not on its next poll.
    crate::chat_cache::wake(&target.thread_id);
    synced
}

/// Reads whole lines appended to a transcript since the last read.
pub struct TranscriptTail {
    path: PathBuf,
    pub offset: u64,
}

impl TranscriptTail {
    pub fn new(path: PathBuf, offset: u64) -> Self {
        Self { path, offset }
    }

    /// The records in the lines finished since [offset]. A half-written last
    /// line waits for the next read; a line that is not a JSON object is
    /// skipped. A file shorter
    /// than [offset] was replaced, so it is read again from the start.
    pub fn read_new(&mut self) -> std::io::Result<Vec<Value>> {
        let mut file = match fs::File::open(&self.path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e),
        };
        let len = file.metadata()?.len();
        if len < self.offset {
            self.offset = 0;
        }
        if len == self.offset {
            return Ok(Vec::new());
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = Vec::new();
        file.take(len - self.offset).read_to_end(&mut bytes)?;
        let Some(end) = bytes.iter().rposition(|b| *b == b'\n') else {
            return Ok(Vec::new());
        };
        self.offset += end as u64 + 1;
        Ok(bytes[..end]
            .split(|b| *b == b'\n')
            .filter_map(|line| match serde_json::from_slice::<Value>(line) {
                Ok(v @ Value::Object(_)) => Some(v),
                _ => None,
            })
            .collect())
    }
}

/// Stores [records], a JSON list, as [workspace_dir]'s whole thread list:
/// for a test that sets a workspace up as `threads.json` once set it up.
#[cfg(test)]
pub(crate) fn seed_threads(workspace_dir: &Path, records: &str) {
    let Ok(Value::Array(records)) = serde_json::from_str::<Value>(records) else {
        panic!("seed_threads takes a JSON list");
    };
    change_threads(workspace_dir, |all| {
        *all = records;
        Ok(())
    })
    .unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-threads-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn worked_time_adds_up_on_the_record_in_its_key_order() {
        let ws = scratch("worked");
        seed_threads(&ws, r#"[{"id":"t-1","title":"One","dir":"t-1","createdAt":"2026-01-01T00:00:00.000"}]"#);
        add_worked(&ws, "t-1", 1_500).unwrap();
        let record = add_worked(&ws, "t-1", 2_500).unwrap();
        assert_eq!(record["workedMs"], 4_000);
        assert!(record["lastWorkedAt"].is_string());
        let keys: Vec<&String> = record.as_object().unwrap().keys().collect();
        assert_eq!(keys, ["id", "title", "dir", "createdAt", "lastActiveAt", "lastWorkedAt", "workedMs"]);
        // Nothing spent still marks when it last worked, and adds nothing.
        assert_eq!(worked_record(record, 0, "2026-01-02T00:00:00.000")["workedMs"], 4_000);
    }

    #[test]
    fn removing_a_thread_takes_its_sub_threads_and_keeps_the_rest() {
        let ws = scratch("remove");
        seed_threads(
            &ws,
            r#"[{"id":"t-1","title":"One","dir":"t-1","archivedAt":"2026-01-01T00:00:00.000"},
                {"id":"t-2","title":"Sub","dir":"t-2","parentId":"t-1"},
                {"id":"t-3","title":"Adopted","dir":"."},
                {"id":"t-4","title":"Other","dir":"t-4"}]"#,
        );
        let pinned = pin_thread(&ws, "t-1", true).unwrap();
        assert_eq!(pinned["pinned"], true);
        assert!(pinned.get("archivedAt").is_none());
        assert!(pin_thread(&ws, "t-1", false).unwrap().get("pinned").is_none());

        let removed = remove_thread(&ws, "t-1").unwrap();
        let ids: Vec<&str> = removed.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(ids, ["t-1", "t-2"]);
        assert_eq!(removed[0].own_dir, Some(ws.join("threads").join("t-1")));
        // An adopted thread's directory is the workspace's, never its own.
        assert!(remove_thread(&ws, "t-3").unwrap()[0].own_dir.is_none());
        let left = read_threads(&ws).unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0]["id"], "t-4");
        // Every thread that went is kept closed, sub-threads too, for Insights.
        let closed = closed_threads(&ws);
        let ids: Vec<&str> = closed.iter().filter_map(|r| r["id"].as_str()).collect();
        assert_eq!(ids, ["t-1", "t-2", "t-3"]);
        assert_eq!(closed[0]["outcome"], "abandoned");
        assert!(closed[0]["closedAt"].is_string());
        assert_eq!(closed[1]["parentId"], "t-1");
        assert!(remove_thread(&ws, "t-1").is_err());
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn the_operator_makes_a_top_level_thread_a_coordinator_once() {
        let ws = scratch("set-coordinator");
        seed_threads(
            &ws,
            r#"[{"id":"t-1","title":"Lead","dir":"t-1"},
                {"id":"t-2","title":"Sub","dir":"t-2","parentId":"t-1"},
                {"id":"t-3","title":"Shelved","dir":"t-3","archivedAt":"2026-01-01T00:00:00.000"},
                {"id":"t-4","title":"Made so","dir":"t-4","coordinator":true}]"#,
        );
        let made = set_coordinator(&ws, "t-1").unwrap();
        assert_eq!(made[COORDINATOR], true);
        assert_eq!(made[COORDINATOR_BRIEF_OWED], true);

        // Sub-threads never nest: a sub-thread cannot become a coordinator.
        let (code, why) = set_coordinator(&ws, "t-2").unwrap_err();
        assert_eq!(code, crate::wire::ERROR_BAD_REQUEST);
        assert!(why.contains("sub-thread"), "{why}");
        assert!(set_coordinator(&ws, "t-3").unwrap_err().1.contains("archived"));
        assert_eq!(set_coordinator(&ws, "t-9").unwrap_err().0, crate::wire::ERROR_UNKNOWN_THREAD);
        let left = read_threads(&ws).unwrap();
        assert!(left[1].get(COORDINATOR).is_none() && left[2].get(COORDINATOR).is_none());

        // One already a coordinator is left as it is: no section owed, nothing new.
        let kept = set_coordinator(&ws, "t-4").unwrap();
        assert!(kept.get(COORDINATOR_BRIEF_OWED).is_none());
        let owed = take_coordinator_brief(&ws, "t-1");
        set_coordinator(&ws, "t-1").unwrap();
        assert!(owed);
        assert!(!take_coordinator_brief(&ws, "t-1"), "owed once, and asking again owes nothing more");
        assert!(!take_coordinator_brief(&ws, "t-4"));
        let _ = fs::remove_dir_all(&ws);
    }

    const TREE: &str = r#"[{"id":"t-1","title":"Root","dir":"t-1"},
        {"id":"t-2","title":"Child","dir":"t-2","parentId":"t-1"},
        {"id":"t-3","title":"Grandchild","dir":"t-3","parentId":"t-2"},
        {"id":"t-4","title":"Great-grandchild","dir":"t-4","parentId":"t-3"},
        {"id":"t-5","title":"Second child","dir":"t-5","parentId":"t-1"},
        {"id":"t-6","title":"Other","dir":"t-6"}]"#;

    fn ids(records: &[Value]) -> Vec<&str> {
        records.iter().filter_map(|r| r["id"].as_str()).collect()
    }

    #[test]
    fn descendants_come_parents_first_with_their_depth() {
        let records: Vec<Value> = serde_json::from_str(TREE).unwrap();
        let found: Vec<(&str, usize)> = descendants(&records, "t-1").into_iter().map(|(r, d)| (r["id"].as_str().unwrap(), d)).collect();
        assert_eq!(found, [("t-2", 1), ("t-3", 2), ("t-4", 3), ("t-5", 1)]);
        assert!(descendants(&records, "t-6").is_empty());
        // A parentId loop ends rather than spinning.
        let looped: Vec<Value> = serde_json::from_str(r#"[{"id":"t-a","parentId":"t-b"},{"id":"t-b","parentId":"t-a"}]"#).unwrap();
        let found: Vec<&str> = descendants(&looped, "t-a").into_iter().map(|(r, _)| r["id"].as_str().unwrap()).collect();
        assert_eq!(found, ["t-b"]);
    }

    #[test]
    fn removing_a_root_takes_its_sub_threads_at_every_depth() {
        let ws = scratch("remove-deep");
        seed_threads(&ws, TREE);
        let removed = remove_thread(&ws, "t-1").unwrap();
        let gone: Vec<&str> = removed.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(gone, ["t-1", "t-2", "t-3", "t-4", "t-5"]);
        assert!(removed.iter().all(|r| r.own_dir.is_some()));
        assert_eq!(ids(&read_threads(&ws).unwrap()), ["t-6"]);
        let closed = closed_threads(&ws);
        assert_eq!(ids(&closed), ["t-1", "t-2", "t-3", "t-4", "t-5"]);
        assert!(closed.iter().all(|r| r["outcome"] == "abandoned"));
        assert_eq!(closed[3]["parentId"], "t-3");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn removing_a_sub_thread_takes_only_it_and_its_own_descendants() {
        let ws = scratch("remove-sub");
        seed_threads(&ws, TREE);
        let removed = remove_thread(&ws, "t-2").unwrap();
        let gone: Vec<&str> = removed.iter().map(|r| r.id.as_str()).collect();
        assert_eq!(gone, ["t-2", "t-3", "t-4"]);
        assert_eq!(ids(&read_threads(&ws).unwrap()), ["t-1", "t-5", "t-6"]);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn archiving_a_parent_archives_its_subtree_and_restores_it() {
        let ws = scratch("archive-tree");
        seed_threads(&ws, TREE);
        // t-5 went to the Archive on its own first; t-3 was pinned.
        archive_thread(&ws, "t-5", true).unwrap();
        let own_stamp = read_threads(&ws).unwrap()[4]["archivedAt"].clone();
        pin_thread(&ws, "t-3", true).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));

        let root = archive_thread(&ws, "t-1", true).unwrap();
        let stamp = root["archivedAt"].clone();
        let all = read_threads(&ws).unwrap();
        for at in 0..4 {
            assert_eq!(all[at]["archivedAt"], stamp, "{}", all[at]["id"]);
            assert_eq!(all[at]["parentId"], json!(TREE_PARENTS[at]), "nesting kept");
        }
        assert!(all[2].get("pinned").is_none(), "archiving unpins");
        assert_eq!(all[4]["archivedAt"], own_stamp, "archived on its own, left as it was");
        assert!(all[5].get("archivedAt").is_none());

        let back = archive_thread(&ws, "t-1", false).unwrap();
        assert!(back.get("archivedAt").is_none());
        let all = read_threads(&ws).unwrap();
        for record in &all[..4] {
            assert!(record.get("archivedAt").is_none(), "{}", record["id"]);
            assert!(record.get("outcome").is_none());
        }
        assert_eq!(all[4]["archivedAt"], own_stamp, "still in the Archive");
        let _ = fs::remove_dir_all(&ws);
    }

    const TREE_PARENTS: [Option<&str>; 4] = [None, Some("t-1"), Some("t-2"), Some("t-3")];

    #[test]
    fn archiving_a_sub_thread_takes_only_its_own_subtree() {
        let ws = scratch("archive-sub");
        seed_threads(&ws, TREE);
        archive_thread(&ws, "t-2", true).unwrap();
        let all = read_threads(&ws).unwrap();
        let archived: Vec<&str> = all.iter().filter(|r| r.get("archivedAt").is_some()).filter_map(|r| r["id"].as_str()).collect();
        assert_eq!(archived, ["t-2", "t-3", "t-4"]);
        assert_eq!(all[1]["parentId"], "t-1");
        archive_thread(&ws, "t-3", false).unwrap();
        let all = read_threads(&ws).unwrap();
        let archived: Vec<&str> = all.iter().filter(|r| r.get("archivedAt").is_some()).filter_map(|r| r["id"].as_str()).collect();
        assert_eq!(archived, ["t-2"], "taking a sub-thread out brings its own descendants");
        assert!(archive_thread(&ws, "t-9", true).is_err());
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn keeping_an_attempt_archives_the_others_and_leaves_one_ordinary_thread() {
        let ws = scratch("keep-attempt");
        seed_threads(
            &ws,
            r#"[{"id":"t-1","title":"Task","dir":"t-1","provider":"claude","attemptGroup":"ag-1","attemptRoot":"t-5","worktrees":[{"folder":"/r","path":"/w/1","branch":"thread/t-1"}]},
                {"id":"t-2","title":"Task","dir":"t-2","provider":"codex","attemptGroup":"ag-1","pinned":true,"worktrees":[{"folder":"/r","path":"/w/2","branch":"thread/t-2"}]},
                {"id":"t-3","title":"Task","dir":"t-3","provider":"grok","attemptGroup":"ag-1","archivedAt":"2026-01-01T00:00:00.000","outcome":"abandoned"},
                {"id":"t-4","title":"Other task","dir":"t-4","attemptGroup":"ag-2"},
                {"id":"t-5","title":"Plain","dir":"t-5"}]"#,
        );
        let (kept, archived) = keep_attempt(&ws, "t-1").unwrap();
        assert_eq!(kept["id"], "t-1");
        assert!(kept.get(ATTEMPT_GROUP).is_none() && kept.get(ATTEMPT_ROOT).is_none(), "the kept attempt is an ordinary thread");
        assert!(kept.get("archivedAt").is_none());
        assert_eq!(archived, ["t-2"], "only the open attempts of its own group are archived");

        let all = read_threads(&ws).unwrap();
        let by = |id: &str| all.iter().find(|r| r["id"] == id).unwrap().clone();
        let loser = by("t-2");
        assert!(loser.get("archivedAt").is_some());
        assert_eq!(loser["outcome"], "abandoned");
        assert!(loser.get("pinned").is_none());
        assert!(loser.get(ATTEMPT_GROUP).is_none(), "brought back, it is an ordinary thread");
        // Archiving keeps the work: the worktree and its branch stay on the record.
        assert_eq!(loser["worktrees"][0]["branch"], "thread/t-2");
        assert_eq!(by("t-3")["archivedAt"], "2026-01-01T00:00:00.000", "one archived earlier keeps its stamp");
        assert!(by("t-3").get(ATTEMPT_GROUP).is_none());
        assert_eq!(by("t-4")[ATTEMPT_GROUP], "ag-2", "another task's attempts are untouched");
        assert!(by("t-5").get("archivedAt").is_none());

        // No longer an attempt, and a thread that never was one, are refused.
        assert_eq!(keep_attempt(&ws, "t-1").unwrap_err().0, crate::wire::ERROR_BAD_REQUEST);
        assert_eq!(keep_attempt(&ws, "t-5").unwrap_err().0, crate::wire::ERROR_BAD_REQUEST);
        assert_eq!(keep_attempt(&ws, "t-9").unwrap_err().0, crate::wire::ERROR_UNKNOWN_THREAD);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn pinning_an_archived_parent_brings_its_subtree_back() {
        let ws = scratch("pin-tree");
        seed_threads(&ws, TREE);
        archive_thread(&ws, "t-1", true).unwrap();
        let pinned = pin_thread(&ws, "t-1", true).unwrap();
        assert_eq!(pinned["pinned"], true);
        let all = read_threads(&ws).unwrap();
        assert!(all.iter().all(|r| r.get("archivedAt").is_none()));
        assert!(all[1].get("pinned").is_none(), "only the thread asked is pinned");
        assert!(pin_thread(&ws, "t-9", true).is_err());
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn resolves_a_thread_chat_from_its_record() {
        let root = scratch("resolve");
        let ws = root.join("workspaces").join("demo-1");
        fs::create_dir_all(ws.join("threads/t-1/chat")).unwrap();
        crate::workspaces::seed_workspaces(&root, r#"[{"name":"demo","boardDirName":"demo-1","folders":["/x"]}]"#);
        seed_threads(&ws, r#"[{"id":"t-1","title":"One","dir":"t-1","provider":"codex","extra":{"kept":true}}]"#);
        let listed = workspaces(&root).unwrap();
        assert_eq!(listed[0]["name"], "demo");
        let dir = known_workspace(&root, listed[0]["workspaceDir"].as_str().unwrap()).unwrap();
        assert_eq!(read_threads(&dir).unwrap()[0]["extra"]["kept"], true);
        assert_eq!(resolve_chat(&dir, "t-1").unwrap().provider, "codex");
        // Another harness's newer transcript does not take the thread over.
        fs::write(ws.join("threads/t-1/chat/t-1-claude.ndjson"), "").unwrap();
        let target = resolve_chat(&dir, "t-1").unwrap();
        assert_eq!(target.provider, "codex");
        assert_eq!(target.session_key().pane_id, "chat:t-1:codex");
        assert!(resolve_chat(&dir, "../t-1").is_err());
        assert!(known_workspace(&root, "/elsewhere").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_record_with_no_provider_resolves_to_its_newest_transcript() {
        let ws = scratch("resolve-legacy");
        fs::create_dir_all(ws.join("threads/t-1/chat")).unwrap();
        seed_threads(&ws, r#"[{"id":"t-1","title":"One","dir":"t-1"}]"#);
        fs::write(ws.join("threads/t-1/chat/t-1-codex.ndjson"), "").unwrap();
        assert_eq!(resolve_chat(&ws, "t-1").unwrap().provider, "codex");
        let _ = fs::remove_dir_all(&ws);
    }

    /// The 0.1.4 edge run's grok thread: a pre-warm made claude's chat while
    /// the operator moved the thread to grok, and claude's transcript, being
    /// the newest, then ran every turn and relaunch. The record decides.
    #[test]
    fn a_thread_runs_the_provider_on_its_record_after_a_switch() {
        let ws = scratch("resolve-switch");
        seed_threads(&ws, r#"[{"id":"t-1","title":"One","dir":"t-1","provider":"claude"}]"#);
        assert_eq!(resolve_chat(&ws, "t-1").unwrap().provider, "claude");
        set_provider(&ws, "t-1", "grok").unwrap();
        assert_eq!(resolve_chat(&ws, "t-1").unwrap().provider, "grok");
        // The racing claude chat writes its transcript after the switch.
        std::thread::sleep(std::time::Duration::from_millis(20));
        fs::write(ws.join("threads/t-1/chat/t-1-claude.ndjson"), "{}\n").unwrap();
        let target = resolve_chat(&ws, "t-1").unwrap();
        assert_eq!(target.provider, "grok");
        assert_eq!(target.session_key().pane_id, "chat:t-1:grok");
        // And back: a switch to claude is honoured just the same.
        set_provider(&ws, "t-1", "claude").unwrap();
        assert_eq!(resolve_chat(&ws, "t-1").unwrap().provider, "claude");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn a_folder_record_is_only_for_a_folder_the_workspace_lists() {
        let root = scratch("folder-record");
        fs::create_dir_all(root.join("workspaces").join("demo-1")).unwrap();
        crate::workspaces::seed_workspaces(&root, r#"[{"name":"demo","boardDirName":"demo-1","folders":["/src/app"]}]"#);
        let listed = workspaces(&root).unwrap();
        let ws = known_workspace(&root, listed[0]["workspaceDir"].as_str().unwrap()).unwrap();
        assert_eq!(folder_record(&root, &ws, "/src/app").unwrap(), json!({"folders": ["/src/app"]}));
        assert!(folder_record(&root, &ws, "/src").is_err());
        assert!(folder_record(&root, &ws, "/src/app/..").is_err());
        assert!(folder_record(&root, &ws, "/etc").is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_tail_returns_only_finished_lines() {
        let root = scratch("tail");
        let path = root.join("t.ndjson");
        fs::write(&path, "{\"a\":1}\nnot json\n{\"b\":").unwrap();
        let mut tail = TranscriptTail::new(path.clone(), 0);
        let first = tail.read_new().unwrap();
        assert_eq!(first, vec![json!({"a": 1})]);
        let mut f = fs::OpenOptions::new().append(true).open(&path).unwrap();
        std::io::Write::write_all(&mut f, b"2}\n").unwrap();
        assert_eq!(tail.read_new().unwrap(), vec![json!({"b": 2})]);
        assert!(tail.read_new().unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_relay_turn_is_the_line_dart_writes() {
        assert_eq!(
            relay_turn_line("claude", "hi \"x\"", "2026-11-19T03:45:49.820279Z"),
            r#"{"v":1,"ts":"2026-11-19T03:45:49.820279Z","provider":"claude","kind":"turn","role":"relay","text":"hi \"x\""}"#
        );
        assert!(dart_utc_now().ends_with('Z'));
    }
}
