//! Threads with no project (home1).
//!
//! Every thread lives in a workspace, so a thread started with no project
//! lives in the Threads home: one workspace the engine makes on the first
//! ask (`ensureThreadsHome`), flagged `threadsHome` in `workspaces.json` and
//! listed so. The app never draws it as a project: its threads are the
//! sidebar's Threads section. Its root is `~/.cs/scratch`, beside the
//! worktrees ([scratch_root]), and each of its threads works in a folder of
//! its own there ([scratch_of]) rather than in the app's data, so the
//! operator finds a chat's files. It is never shared to another computer
//! (`environment_sync`).
//!
//! [move_thread] moves a thread from one workspace to another on this
//! engine (`moveThreadToSpace`): its record, its folder (conversation, panes,
//! shown files), its side chats and its model pick. Only a top-level thread
//! with no repos, worktrees or sub-threads moves: a checkout is another
//! repo's worktree on disk, and moving it would mean moving work the other
//! workspace does not know. A thread with no project is the exception: the
//! repos it made in its own folder, in place, are its files. It leaves the
//! home only once it has made something, and its files then go into the
//! project ([Files::Move]: a folder of the project's root, made a git repo,
//! linked and on the thread) or stay where they are ([Files::Reference]).
//! Its next turn goes out in a fresh session briefed with the conversation,
//! and where its files are, since its folder, which a harness keys a resume
//! by, moved.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::threads::{self, WriteError};
use crate::wire::{
    ERROR_BAD_REQUEST, ERROR_CHAT_UNAVAILABLE, ERROR_FILES_CHOICE, ERROR_MIRRORED_WORKSPACE, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_THREAD,
    ERROR_WORKSPACE_EXISTS,
};
use crate::workspaces::{self, WsError};

/// The home's name: its identity in `workspaces.json`, never shown.
pub const NAME: &str = "Threads (no project)";

/// The `workspaces.json` key that marks the home.
pub const KEY: &str = "threadsHome";

/// Its root under the engine's data, when the worktrees root has no parent
/// to sit beside. Not translated: it is a path.
const ROOT: &str = "threads-home";

/// The folder beside the worktrees root its threads work in.
const SCRATCH: &str = "scratch";

/// Where threads with no project keep their work: `scratch` beside the
/// worktrees root (`~/.cs/scratch` beside `~/.cs/wt`), so the operator
/// finds a chat's files where they find its checkouts, and never under the
/// app's own data.
pub fn scratch_root(data_root: &Path) -> PathBuf {
    let worktrees = PathBuf::from(crate::worktrees::worktrees_root(data_root));
    worktrees.parent().filter(|p| !p.as_os_str().is_empty()).map(|p| p.join(SCRATCH)).unwrap_or_else(|| data_root.join(ROOT))
}

/// The folder thread [thread_id] works in when [workspace_dir] is the
/// Threads home: `<home root>/<thread id>`, outside the app's data. None for
/// a project's thread, which works in its own folder.
pub fn scratch_of(workspace_dir: &Path, thread_id: &str) -> Option<PathBuf> {
    if thread_id.is_empty() {
        return None;
    }
    Some(home_root(workspace_dir)?.join(thread_id))
}

/// The root the home's threads work in, when [workspace_dir] is the Threads
/// home; None for any other workspace. Reads `workspaces.json`, so a listing
/// asks once and joins each thread's id itself.
fn home_root(workspace_dir: &Path) -> Option<PathBuf> {
    let data_root = crate::plugin_hooks::data_root_of(workspace_dir);
    let home = find(&data_root)?;
    if !threads::same_path(&home.to_string_lossy(), &workspace_dir.to_string_lossy()) {
        return None;
    }
    workspaces::root_of(&data_root, &home.to_string_lossy()).ok()
}

/// The folders thread [thread_id] of [workspace_dir] works in, where its
/// terminals and runs are: its folder under `threads`, and in the home its
/// [scratch_of] too. What is open in them ends before the thread moves.
pub fn work_dirs(workspace_dir: &Path, thread_id: &str) -> Vec<PathBuf> {
    let own = workspace_dir.join("threads").join(thread_id);
    std::iter::once(own).chain(scratch_of(workspace_dir, thread_id)).collect()
}

/// Moves what is in [from] into [to] (made if missing), one entry at a time
/// so a folder already there keeps what it has; an entry whose name is
/// taken stays where it is. [from] goes once it is empty. Answers each entry
/// that moved, where it was and where it is.
fn carry_files(from: &Path, to: &Path) -> Vec<(PathBuf, PathBuf)> {
    let mut moved = Vec::new();
    let Ok(entries) = fs::read_dir(from) else { return moved };
    if fs::create_dir_all(to).is_err() {
        return moved;
    }
    for entry in entries.flatten() {
        let there = to.join(entry.file_name());
        if !there.exists() {
            match fs::rename(entry.path(), &there) {
                Ok(()) => moved.push((entry.path(), there)),
                Err(e) => eprintln!("cs-engine: {} did not move to {}: {e}", entry.path().display(), there.display()),
            }
        }
    }
    let _ = fs::remove_dir(from);
    moved
}

/// Every path the engine keeps under each moved folder (`old`, `new`) put
/// under where it is now, as a folder rename does (`folder_rename`):
/// workspaces' roots and folders, thread records (folders, repoRoles,
/// worktrees) and their worktrees' markers, git's links from a moved repo to
/// its worktrees, folder trust and Claude's conversations.
fn rebase_moved(data_root: &Path, moved: &[(PathBuf, PathBuf)]) {
    use crate::folder_rename::{rebase, rebase_value, threads_within};
    if moved.is_empty() {
        return;
    }
    let pairs: Vec<(String, String)> =
        moved.iter().map(|(old, new)| (old.to_string_lossy().into_owned(), new.to_string_lossy().into_owned())).collect();
    let moved_path = |path: &str| pairs.iter().find_map(|(old, new)| rebase(path, old, new));
    for entry in workspaces::read_entries(data_root).unwrap_or_default().iter().filter_map(Value::as_object) {
        let Some(dir) = workspaces::workspace_dir_of(data_root, entry) else { continue };
        let root = entry.get("root").and_then(Value::as_str).and_then(moved_path);
        let folders = folders_of(&Value::Object(entry.clone()));
        let rebased: Vec<Value> = folders.iter().map(|f| Value::String(moved_path(f).unwrap_or_else(|| f.clone()))).collect();
        let folders = rebased.iter().zip(&folders).any(|(n, o)| n.as_str() != Some(o.as_str())).then_some(rebased);
        if root.is_some() || folders.is_some() {
            let change = workspaces::Change { root, folders, ..Default::default() };
            if let Err((_, why)) = workspaces::update(data_root, &dir.to_string_lossy(), change) {
                eprintln!("cs-engine: {} still lists the old Threads home's paths: {why}", dir.display());
            }
        }
    }
    // Each worktree a record names, with the repo it is of.
    let mut worktrees: Vec<(String, String)> = Vec::new();
    for (old, new) in &pairs {
        for (ws, id) in threads_within(data_root, old) {
            let updated = threads::update_thread(&ws, &id, |mut record| {
                rebase_value(&mut record, old, new);
                record
            });
            let Ok(record) = updated else { continue };
            for key in ["worktrees", "runWorktrees"] {
                for worktree in record.get(key).and_then(Value::as_array).into_iter().flatten() {
                    let text = |field: &str| worktree.get(field).and_then(Value::as_str).unwrap_or_default().to_string();
                    worktrees.push((text("path"), text("folder")));
                }
            }
        }
    }
    worktrees.sort();
    worktrees.dedup();
    for (path, repo) in worktrees.iter().filter(|(path, _)| !path.is_empty()) {
        let dir = Path::new(path);
        if let Some(mut marker) = crate::worktrees::read_marker(dir) {
            if pairs.iter().fold(false, |any, (old, new)| rebase_value(&mut marker, old, new) || any) {
                let text = format!("{}\n", crate::protocol::dart_json_indented(&marker));
                let _ = fs::write(dir.join(crate::worktrees::MARKER_FILE), text);
            }
        }
        // A repo that moved: git's links between it and the worktree set again.
        if dir.is_dir() && Path::new(repo).join(".git").is_dir() && pairs.iter().any(|(_, new)| crate::worktrees::within(repo, new)) {
            let _ = crate::worktrees::git(repo, &["worktree", "repair", path], None);
        }
    }
    let homes = crate::worktree_move::claude_homes(data_root);
    for (old, new) in &pairs {
        let _ = crate::folder_trust::carry(data_root, old, new);
        crate::worktree_move::carry_claude_project(old, new, &homes);
    }
}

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
    ensure_at(data_root, &scratch_root(data_root))
}

/// [ensure] with its root at [root].
pub fn ensure_at(data_root: &Path, root: &Path) -> Result<(PathBuf, bool), WsError> {
    if let Some(dir) = find(data_root) {
        rehome(data_root, &dir, root);
        return Ok((dir, false));
    }
    let root = root.to_path_buf();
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

/// At the engine's start: a home still in the app's data moves to the scratch root ([rehome]).
pub fn settle(data_root: &Path) {
    if let Some(dir) = find(data_root) {
        rehome(data_root, &dir, &scratch_root(data_root));
    }
}

/// A home made before its root left the app's data (`<data>/threads-home`)
/// moves to [root], its threads' files with it, so every home ends up where
/// the operator looks. Best effort: a home that cannot move stays working where it is.
fn rehome(data_root: &Path, dir: &Path, root: &Path) {
    let old = data_root.join(ROOT);
    let dir = dir.to_string_lossy();
    let Ok(now) = workspaces::root_of(data_root, &dir) else { return };
    let (now, old_s, root_s) = (now.to_string_lossy(), old.to_string_lossy(), root.to_string_lossy());
    if !threads::same_path(&now, &old_s) || threads::same_path(&now, &root_s) || fs::create_dir_all(root).is_err() {
        return;
    }
    let change = workspaces::Change { root: Some(root.to_string_lossy().into_owned()), ..Default::default() };
    if workspaces::update(data_root, &dir, change).is_ok() {
        // What moved is listed where it is now, so no record or launch points at a missing folder.
        let moved = carry_files(&old, root);
        rebase_moved(data_root, &moved);
    }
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

fn folders_of(record: &Value) -> Vec<String> {
    record.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

/// Whether [dir] holds anything.
fn has_files(dir: &Path) -> bool {
    fs::read_dir(dir).is_ok_and(|mut entries| entries.next().is_some())
}

/// The folders [record] lists that sit loose in the home's root, or its old
/// root in the app's data, rather than in its own folder (made before each
/// thread had one), no other thread listing them: its own files all the same.
fn strays(home: &Path, records: &[Value], record: &Value) -> Vec<PathBuf> {
    match home_root(home) {
        Some(root) => strays_in(&home_roots(home, &root), records, record),
        None => Vec::new(),
    }
}

/// The folders a home thread's strays sit loose in: the home's [root], and
/// its old root in the app's data, where what could not follow when the
/// home moved out (rehome) stayed.
fn home_roots(home: &Path, root: &Path) -> [String; 2] {
    let old_root = crate::plugin_hooks::data_root_of(home).join(ROOT);
    [root.to_string_lossy().into_owned(), old_root.to_string_lossy().into_owned()]
}

/// [strays] with the home's [roots] read already.
fn strays_in(roots: &[String; 2], records: &[Value], record: &Value) -> Vec<PathBuf> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    if id.is_empty() {
        return Vec::new();
    }
    let ids: Vec<&str> = records.iter().filter_map(|r| r.get("id").and_then(Value::as_str)).collect();
    let listed_elsewhere = |folder: &str| {
        records
            .iter()
            .filter(|r| r.get("id").and_then(Value::as_str) != Some(id))
            .any(|r| folders_of(r).iter().any(|f| threads::same_path(f, folder)))
    };
    folders_of(record)
        .into_iter()
        .filter(|f| {
            let path = Path::new(f);
            let loose = path.parent().is_some_and(|p| roots.iter().any(|r| threads::same_path(&p.to_string_lossy(), r)));
            let named_for_a_thread = path.file_name().is_some_and(|n| ids.contains(&n.to_string_lossy().as_ref()));
            loose && !named_for_a_thread && path.is_dir() && !listed_elsewhere(f)
        })
        .map(PathBuf::from)
        .collect()
}

/// Puts home thread [thread_id]'s loose folders ([strays]) into its own
/// folder, its record and the home's folders following, so it moves as a
/// thread that made them there would. Answers how many moved.
pub fn adopt_strays(home: &Path, thread_id: &str) -> Result<usize, String> {
    let records = threads::read_threads(home)?;
    let Some(record) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id)) else { return Ok(0) };
    let loose = strays(home, &records, record);
    let Some(own) = scratch_of(home, thread_id).filter(|_| !loose.is_empty()) else { return Ok(0) };
    fs::create_dir_all(&own).map_err(|e| format!("{}: {e}", own.display()))?;
    let mut moved: Vec<(PathBuf, PathBuf)> = Vec::new();
    for old in loose {
        let dest = free(own.join(old.file_name().unwrap_or_default()));
        fs::rename(&old, &dest).map_err(|e| format!("{} did not move to {}: {e}", old.display(), dest.display()))?;
        moved.push((old, dest));
    }
    let rebase = |folder: &str| moved.iter().fold(folder.to_string(), |f, (old, dest)| rebased(&f, old, dest));
    threads::update_thread(home, thread_id, |r| {
        threads::edited(r, |m| {
            let folders: Vec<Value> = folders_of(&Value::Object(m.clone())).iter().map(|f| Value::String(rebase(f))).collect();
            m.insert("folders".into(), folders.into());
            let mut roles = Map::new();
            for (key, role) in m.get("repoRoles").and_then(Value::as_object).cloned().unwrap_or_default() {
                roles.insert(crate::worktrees::normalize_folder(&rebase(&key)), role);
            }
            m.insert("repoRoles".into(), Value::Object(roles));
        })
    })
    .map_err(|(_, why)| why)?;
    let data_root = crate::plugin_hooks::data_root_of(home);
    let home_folders = workspaces::folders(&data_root, home);
    let rebased_home: Vec<Value> = home_folders.iter().map(|f| Value::String(rebase(f))).collect();
    if rebased_home.iter().zip(&home_folders).any(|(new, old)| new.as_str() != Some(old.as_str())) {
        let change = workspaces::Change { folders: Some(rebased_home), ..Default::default() };
        let _ = workspaces::update(&data_root, &home.to_string_lossy(), change);
    }
    Ok(moved.len())
}

/// [records] as the threads reply serves them: in the home, each says
/// whether it has made anything yet (`ownFiles`), so the app offers the move
/// into a project only then. Other workspaces' records go as they are.
pub fn with_own_files(workspace: &Path, records: Vec<Value>) -> Vec<Value> {
    // workspaces.json read once for the listing, not per thread.
    let Some(root) = home_root(workspace) else { return records };
    let roots = home_roots(workspace, &root);
    let all = records.clone();
    records
        .into_iter()
        .map(|mut record| {
            let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let made = (!id.is_empty() && has_files(&root.join(&id))) || !strays_in(&roots, &all, &record).is_empty();
            if let Some(fields) = record.as_object_mut() {
                fields.insert("ownFiles".into(), made.into());
            }
            record
        })
        .collect()
}

/// What becomes of a thread's own files when it leaves the Threads home.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Files {
    /// Into a folder of the project's root, made a git repo, linked and on the thread.
    Move,
    /// Left where they are; the agent is told where.
    Reference,
}

impl Files {
    pub fn parse(given: &str) -> Option<Files> {
        match given {
            "move" => Some(Files::Move),
            "reference" => Some(Files::Reference),
            _ => None,
        }
    }
}

/// Why [record] cannot move to another workspace, or None when it can:
/// the rule the app says before it offers the move. [own] is the thread's
/// own folder when it has no project: repos it made there, in place, move.
pub fn why_not_movable(records: &[Value], record: &Value, own: Option<&Path>) -> Option<&'static str> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    if record.get("parentId").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
        return Some("a sub-thread moves with its coordinator, not on its own");
    }
    let own_only = |folders: Vec<String>| {
        let own = own.map(|o| o.to_string_lossy().into_owned());
        folders.iter().all(|f| own.as_deref().is_some_and(|o| crate::worktrees::within(f, o)))
    };
    if ["worktrees", "runWorktrees"].iter().any(|key| has_any(record, key)) || !own_only(folders_of(record)) {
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

/// What a move took: the record as it is in [to] now, and where the
/// thread's own files are when it left the home with some.
pub struct Moved {
    pub record: Value,
    pub files_at: Option<String>,
}

/// [base], or `base-2`, `base-3`… the first not taken.
fn free(base: PathBuf) -> PathBuf {
    if !base.exists() {
        return base;
    }
    let name = base.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    (2..).map(|n| base.with_file_name(format!("{name}-{n}"))).find(|p| !p.exists()).unwrap_or(base)
}

/// [folder] with [old] at its start put as [new], or as it is when outside
/// [old]. [old] is matched as the folders are compared (normalized), but the
/// rest below it keeps [folder]'s own spelling, so `…/Game` stays `Game`.
fn rebased(folder: &str, old: &Path, new: &Path) -> String {
    let old = old.to_string_lossy();
    if !crate::worktrees::within(folder, &old) {
        return folder.to_string();
    }
    let spelt = folder.replace('\\', "/");
    let old_spelt = old.replace('\\', "/");
    let old_len = old_spelt.trim_end_matches('/').chars().count();
    let rest: String = spelt.trim_end_matches('/').chars().skip(old_len).collect();
    format!("{}{rest}", new.to_string_lossy())
}

/// Puts home thread [thread_id]'s own files ([own]) in the project [to], now
/// that its record is there: the one repo it made, as it is, else all of
/// them in a folder named for the thread, made a git repo. That folder is
/// linked to the project, unlinked from [from], and on the thread in place
/// of the old paths. Answers where they went. Fails only while they are
/// still in [own]: once moved, what goes wrong after (a git repo not made, a
/// link refused) is said in [Carried::trouble] and the rest still done.
fn carry_into_project(from: &Path, to: &Path, thread_id: &str, own: &Path, record: &Value) -> Result<Carried, String> {
    let data_root = crate::plugin_hooks::data_root_of(to);
    let entries: Vec<PathBuf> = fs::read_dir(own).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).collect();
    let one_repo = match entries.as_slice() {
        [only] if only.join(".git").exists() => Some(only.clone()),
        _ => None,
    };
    let titled = record.get("title").and_then(Value::as_str).filter(|_| record.get("provisionalTitle") != Some(&Value::Bool(true)));
    let name = match &one_repo {
        Some(repo) => repo.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        None => titled.filter(|t| !t.trim().is_empty()).unwrap_or(thread_id).to_string(),
    };
    let base = crate::repo_requests::project_path(&data_root, to, &name).ok_or("the project has no root folder to put them in")?;
    let dest = free(base);
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    let old = one_repo.clone().unwrap_or_else(|| own.to_path_buf());
    fs::rename(&old, &dest).map_err(|e| format!("{} did not move to {}: {e}", old.display(), dest.display()))?;
    let _ = fs::remove_dir(own);
    let dest_s = dest.to_string_lossy().into_owned();
    // Moved now: from here on the files are at dest whatever else fails.
    let mut trouble = Vec::new();
    if let Err(why) = crate::repo_requests::make_repo(&dest_s) {
        trouble.push(format!("it was not made a git repo: {why}"));
    }
    // The project knows the folder; the home forgets what left it.
    let (to_s, from_s) = (to.to_string_lossy().into_owned(), from.to_string_lossy().into_owned());
    let mut folders: Vec<String> = folders_of(record).iter().map(|f| rebased(f, &old, &dest)).collect();
    if !folders.iter().any(|f| crate::worktrees::within(&dest_s, f) || crate::worktrees::within(f, &dest_s)) {
        folders.insert(0, dest_s.clone());
    }
    for folder in &folders {
        if crate::repo_requests::link(&data_root, &to_s, to, Path::new(folder)).is_none() {
            trouble.push(format!("{folder} could not be linked to the project"));
        }
    }
    let own_s = own.to_string_lossy().into_owned();
    let home_folders = workspaces::folders(&data_root, from);
    let kept: Vec<Value> = home_folders.iter().filter(|f| !crate::worktrees::within(f, &own_s)).cloned().map(Value::String).collect();
    if kept.len() != home_folders.len() {
        let _ = workspaces::update(&data_root, &from_s, workspaces::Change { folders: Some(kept), ..Default::default() });
    }
    let updated = threads::update_thread(to, thread_id, |r| {
        threads::edited(r, |m| {
            m.insert("folders".into(), folders.iter().cloned().map(Value::String).collect::<Vec<_>>().into());
            let mut roles = Map::new();
            for (key, role) in m.get("repoRoles").and_then(Value::as_object).cloned().unwrap_or_default() {
                roles.insert(crate::worktrees::normalize_folder(&rebased(&key, &old, &dest)), role);
            }
            roles.entry(crate::worktrees::normalize_folder(&dest_s)).or_insert_with(|| "checkout".into());
            m.insert("repoRoles".into(), Value::Object(roles));
        })
    })
    .map_err(|(_, why)| trouble.push(format!("the thread still lists its old paths: {why}")))
    .ok();
    Ok(Carried { dest, record: updated, trouble })
}

/// Where [carry_into_project] put a thread's files: [dest], the record as it
/// is now (None when it could not be updated), and what went wrong after
/// the files moved.
struct Carried {
    dest: PathBuf,
    record: Option<Value>,
    trouble: Vec<String>,
}

/// The refusal when the workspace [to] is mirrored from another computer:
/// its threads and folders are that computer's, so nothing moves into it.
pub fn mirrored_refusal(to: &Path) -> Option<WriteError> {
    let data_root = crate::plugin_hooks::data_root_of(to);
    let entries = workspaces::read_entries(&data_root).ok()?;
    let entry = entries
        .iter()
        .filter_map(Value::as_object)
        .find(|e| workspaces::workspace_dir_of(&data_root, e).is_some_and(|d| threads::same_path(&d.to_string_lossy(), &to.to_string_lossy())))?;
    let source = entry.get("mirroredFrom").and_then(Value::as_str).filter(|s| !s.is_empty())?;
    Some(refuse(ERROR_MIRRORED_WORKSPACE, format!("that space is mirrored from {source}, so threads move into it there")))
}

/// Why thread [thread_id] cannot leave the home [from] for the project [to]
/// as [files] says, or None when it can (or is not leaving the home): one
/// with nothing made yet stays, and one with files waits to be told what
/// becomes of them (filesChoice).
pub fn files_refusal(from: &Path, to: &Path, thread_id: &str, files: Option<Files>) -> Option<WriteError> {
    let own = scratch_of(from, thread_id).filter(|_| scratch_of(to, thread_id).is_none())?;
    if !has_files(&own) {
        return Some(refuse(
            ERROR_BAD_REQUEST,
            "a thread with nothing made yet stays in Threads; it moves into a project once it has files or a repo",
        ));
    }
    files.is_none().then(|| refuse(ERROR_FILES_CHOICE, "the thread has files of its own: move them into the project, or leave them where they are"))
}

/// Moves thread [thread_id] from workspace [from] to [to], both under this
/// engine's data, [project] being what the operator calls [to]. Refused
/// when [why_not_movable] says so, or when [running] says its agent is on a
/// turn. Out of the home, a thread with nothing made stays, and one with
/// files moves only with [files] saying what becomes of them. The folder
/// goes first and comes back when the record write fails.
pub fn move_thread(from: &Path, to: &Path, thread_id: &str, project: &str, running: bool, files: Option<Files>) -> Result<Moved, WriteError> {
    if threads::same_path(&from.to_string_lossy(), &to.to_string_lossy()) {
        return Err(refuse(ERROR_BAD_REQUEST, "the thread is in that workspace already"));
    }
    let (from_root, _) = crate::db::place_of(from);
    let (to_root, _) = crate::db::place_of(to);
    if from_root != to_root {
        return Err(refuse(ERROR_BAD_REQUEST, "both workspaces must be this computer's"));
    }
    if let Some(refused) = mirrored_refusal(to) {
        return Err(refused);
    }
    // What it made loose in the home's root goes into its own folder first, so it moves as its own.
    if !running && scratch_of(from, thread_id).is_some() {
        if let Err(why) = adopt_strays(from, thread_id) {
            return Err(refuse(ERROR_BAD_REQUEST, format!("its files could not be gathered into its folder: {why}")));
        }
    }
    let records = threads::read_threads(from).map_err(|e| refuse(ERROR_THREADS_UNREADABLE, e))?;
    let record = records
        .iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .cloned()
        .ok_or_else(|| refuse(ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    // A thread with no project works outside its folder (scratch_of): its files go with it either way.
    let (scratch_from, scratch_to) = (scratch_of(from, thread_id), scratch_of(to, thread_id));
    if let Some(why) = why_not_movable(&records, &record, scratch_from.as_deref()) {
        return Err(refuse(ERROR_BAD_REQUEST, why));
    }
    if running {
        return Err(refuse(ERROR_CHAT_UNAVAILABLE, "the thread's agent is on a turn; it moves once the turn ends"));
    }
    if let Some(refused) = files_refusal(from, to, thread_id, files) {
        return Err(refused);
    }
    let leaving = match (&scratch_from, &scratch_to) {
        (Some(own), None) => Some(own.clone()),
        _ => None,
    };
    let choice = leaving.as_ref().and(files);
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
    let mut record = match inserted {
        Ok(record) => record,
        Err(e) => {
            if had_dir {
                let _ = fs::rename(&new_dir, &old_dir);
            }
            let _ = threads::forget_threads(to, &[thread_id.to_string()]);
            return Err(e);
        }
    };
    // Out of the home, its files go into the project or stay where they are, as asked; the brief says which.
    let mut files_at = None;
    let mut note = None;
    match (leaving, choice) {
        (Some(own), Some(Files::Move)) => match carry_into_project(from, to, thread_id, &own, &record) {
            Ok(Carried { dest, record: updated, trouble }) => {
                if let Some(updated) = updated {
                    record = updated;
                }
                let mut said = format!(
                    "Its files moved to {}, a git repo of the project on this thread: paths in the conversation that point into its old folder ({}) now live there.",
                    dest.display(),
                    own.display()
                );
                if !trouble.is_empty() {
                    eprintln!("cs-engine: moved thread {thread_id}'s files to {}, but {}", dest.display(), trouble.join("; "));
                    said.push_str(&format!(" Not all of it went through: {}.", trouble.join("; ")));
                }
                note = Some(said);
                files_at = Some(dest.to_string_lossy().into_owned());
            }
            Err(why) => {
                eprintln!("cs-engine: moved thread {thread_id}'s files stayed in {}: {why}", own.display());
                note = Some(format!("Its files stayed in {}, outside the project: they could not be moved ({why}).", own.display()));
                files_at = Some(own.to_string_lossy().into_owned());
            }
        },
        (Some(own), _) => {
            // The repos it made there stay on the thread, so the project knows them too.
            let (data_root, to_s) = (crate::plugin_hooks::data_root_of(to), to.to_string_lossy().into_owned());
            for folder in folders_of(&record) {
                let _ = crate::repo_requests::link(&data_root, &to_s, to, Path::new(&folder));
            }
            note = Some(format!(
                "Its files stayed in {}, outside the project: read them there, and copy into the project what it needs.",
                own.display()
            ));
            files_at = Some(own.to_string_lossy().into_owned());
        }
        // Between projects its work is in the thread's scratch; into the home, that scratch is its work.
        _ => {
            let files_from = scratch_from.unwrap_or_else(|| new_dir.join(SCRATCH));
            let files_to = scratch_to.unwrap_or_else(|| new_dir.join(SCRATCH));
            if files_from != files_to {
                carry_files(&files_from, &files_to);
            }
        }
    }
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
            let line = crate::handoff::project_mark(provider, project, note.as_deref());
            if let Err(e) = threads::append_record(&target, &line) {
                eprintln!("cs-engine: moved thread {thread_id} has no move mark: {e}");
            }
        }
    }
    Ok(Moved { record, files_at })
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

    /// The home made with its root in [data] rather than the operator's `~/.cs/scratch`.
    fn home_in(data: &Path) -> PathBuf {
        ensure_at(data, &data.join("scratch-root")).unwrap().0
    }

    #[test]
    fn scratch_sits_beside_the_worktrees_root() {
        let data = scratch("scratch-root");
        fs::write(data.join("settings.json"), json!({"worktreesRoot": "/Volumes/fast/.cs/wt"}).to_string()).unwrap();
        assert_eq!(scratch_root(&data), PathBuf::from("/Volumes/fast/.cs/scratch"));
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_home_left_in_the_app_data_moves_to_the_scratch_root_with_its_files() {
        let data = scratch("rehome");
        let (dir, _) = ensure_at(&data, &data.join(ROOT)).unwrap();
        let old = data.join(ROOT).join("t-1");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("plan.md"), "plan").unwrap();
        let root = data.join("scratch-root");
        let (again, made) = ensure_at(&data, &root).unwrap();
        assert_eq!((again, made), (dir.clone(), false));
        assert_eq!(scratch_of(&dir, "t-1"), Some(root.join("t-1")));
        assert_eq!(fs::read_to_string(root.join("t-1/plan.md")).unwrap(), "plan");
        assert!(!data.join(ROOT).exists(), "the old root is gone once empty");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_home_moved_out_of_the_app_data_lists_its_threads_files_where_they_are_now() {
        let data = scratch("rehome-paths");
        let (dir, _) = ensure_at(&data, &data.join(ROOT)).unwrap();
        let made = threads::create_thread(&dir, "Arcade", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        let id = made["id"].as_str().unwrap().to_string();
        let repo = data.join(ROOT).join(&id).join("Game");
        fs::create_dir_all(&repo).unwrap();
        let repo_s = repo.to_string_lossy().into_owned();
        crate::repo_requests::make_repo(&repo_s).unwrap();
        let git = |at: &str, args: &[&str]| crate::worktrees::git(at, args, None);
        assert!(git(&repo_s, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "--allow-empty", "-qm", "init"]).ok);
        let wt = data.join("wt").join("game-1");
        let wt_s = wt.to_string_lossy().into_owned();
        assert!(git(&repo_s, &["worktree", "add", "-q", &wt_s]).ok);
        crate::repo_requests::link(&data, &dir.to_string_lossy(), &dir, &repo).unwrap();
        threads::update_thread(&dir, &id, |r| {
            threads::edited(r, |m| {
                m.insert("folders".into(), json!([repo_s]));
                m.insert("repoRoles".into(), json!({crate::worktrees::normalize_folder(&repo_s): "checkout"}));
                m.insert("worktrees".into(), json!([{"path": wt_s, "folder": repo_s}]));
            })
        })
        .unwrap();

        let root = data.join("scratch-root");
        ensure_at(&data, &root).unwrap();
        let now = root.join(&id).join("Game");
        let now_s = now.to_string_lossy().into_owned();
        assert!(now.join(".git").is_dir() && !repo.exists());
        let record = threads::read_threads(&dir).unwrap().into_iter().find(|r| r["id"] == json!(id)).unwrap();
        assert_eq!(record["folders"], json!([now_s]));
        assert_eq!(record["repoRoles"], json!({crate::worktrees::normalize_folder(&now_s): "checkout"}));
        assert_eq!(record["worktrees"][0]["folder"], json!(now_s));
        assert_eq!(workspaces::folders(&data, &dir), vec![now_s.clone()], "the home lists it where it is");
        let top = git(&wt_s, &["rev-parse", "--git-common-dir"]);
        assert!(top.ok, "its worktree still reaches the repo");
        assert!(crate::worktrees::within(&crate::folder_trust::canonical(top.out()), &crate::folder_trust::canonical(&now_s)), "{}", top.out());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn the_home_is_made_once_flagged_and_rooted_in_scratch() {
        let data = scratch("ensure");
        let root = data.join("scratch-root");
        let (dir, made) = ensure_at(&data, &root).unwrap();
        assert!(made);
        assert!(root.is_dir());
        let (again, made) = ensure_at(&data, &root).unwrap();
        assert_eq!(again, dir);
        assert!(!made, "made once");
        let entries = workspaces::read_entries(&data).unwrap();
        assert_eq!(entries.len(), 1);
        let entry = entries[0].as_object().unwrap();
        assert!(is_home(entry));
        assert_eq!(entry["root"], json!(root.to_string_lossy()));
        assert_eq!(scratch_of(&dir, "t-1"), Some(root.join("t-1")), "its threads work in the scratch root");
        let listed = workspaces::describe(&data, entry).unwrap();
        assert_eq!(listed[KEY], true, "{listed}");
        assert_eq!(listed["folders"], json!([]));
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_thread_with_no_repos_moves_with_its_folder_and_conversation() {
        let data = scratch("move");
        let home = home_in(&data);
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
        // What its agent wrote where it works, outside the app's data.
        let works_in = scratch_of(&home, &id).unwrap();
        assert!(!works_in.starts_with(&home), "{}", works_in.display());
        fs::create_dir_all(&works_in).unwrap();
        fs::write(works_in.join("plan.md"), "the plan").unwrap();
        fs::write(home.join("director-chat-sessions.json"), json!({format!("{id}::claude"): {"session_id": "s-1"}}).to_string()).unwrap();

        // On a turn, it waits; with files of its own, it waits to be told what becomes of them.
        assert!(move_thread(&home, &project, &id, "Acme", true, Some(Files::Move)).is_err());
        let asked = move_thread(&home, &project, &id, "Acme", false, None).err().unwrap();
        assert_eq!(asked.0, ERROR_FILES_CHOICE, "{}", asked.1);
        assert_eq!(threads::read_threads(&home).unwrap().len(), 1, "nothing moved");

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).unwrap();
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
        // Its loose files go into a folder of the project's root named for it, made a git repo, linked and on the thread.
        let dest = project_root.join("plain-chat");
        assert_eq!(moved.files_at.as_deref(), Some(dest.to_string_lossy().as_ref()));
        assert_eq!(fs::read_to_string(dest.join("plan.md")).unwrap(), "the plan");
        assert!(dest.join(".git").exists(), "made a git repo");
        assert_eq!(there[0]["folders"], json!([dest.to_string_lossy()]));
        assert!(workspaces::folders(&data, &project).iter().any(|f| threads::same_path(f, &dest.to_string_lossy())), "linked to the project");
        assert!(!works_in.exists(), "and leaves the scratch root");
        assert!(replay.contains(&format!("Its files moved to {}", dest.display())), "{replay}");
        let _ = fs::remove_dir_all(&data);
    }

    /// A home and a project rooted in [data], and a thread of the home named [title].
    fn home_project_thread(data: &Path, title: &str) -> (PathBuf, PathBuf, PathBuf, String) {
        let home = home_in(data);
        let root = data.join("project-root");
        fs::create_dir_all(&root).unwrap();
        let project = workspaces::create(data, Some("Acme"), &[], Some(&root.to_string_lossy())).unwrap();
        let project = PathBuf::from(project["workspaceDir"].as_str().unwrap());
        let made = threads::create_thread(&home, title, Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        (home, project, root, made["id"].as_str().unwrap().to_string())
    }

    #[test]
    fn a_thread_with_nothing_made_stays_in_threads() {
        let data = scratch("nothing-made");
        let (home, project, _, id) = home_project_thread(&data, "Just a chat");
        let refused = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).err().unwrap();
        assert_eq!(refused.0, ERROR_BAD_REQUEST);
        assert!(refused.1.contains("nothing made yet"), "{}", refused.1);
        assert_eq!(threads::read_threads(&home).unwrap().len(), 1);
        // The threads reply says so, and says when it has made something.
        let served = |ws: &Path| with_own_files(ws, threads::read_threads(ws).unwrap());
        assert_eq!(served(&home)[0]["ownFiles"], json!(false));
        let own = scratch_of(&home, &id).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("idea.md"), "idea").unwrap();
        assert_eq!(served(&home)[0]["ownFiles"], json!(true));
        let elsewhere = threads::create_thread(&project, "P", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        assert!(served(&project).iter().all(|r| r.get("ownFiles").is_none()), "{elsewhere}");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn the_one_repo_a_thread_made_moves_into_the_project_as_it_is() {
        let data = scratch("one-repo");
        let (home, project, root, id) = home_project_thread(&data, "Arcade");
        let own = scratch_of(&home, &id).unwrap();
        let repo = own.join("starlight-dodge");
        fs::create_dir_all(&repo).unwrap();
        crate::repo_requests::make_repo(&repo.to_string_lossy()).unwrap();
        fs::write(repo.join("game.js"), "play").unwrap();
        let repo_s = repo.to_string_lossy().into_owned();
        crate::repo_requests::link(&data, &home.to_string_lossy(), &home, &repo).unwrap();
        threads::update_thread(&home, &id, |r| {
            threads::edited(r, |m| {
                m.insert("folders".into(), json!([repo_s]));
                m.insert("repoRoles".into(), json!({crate::worktrees::normalize_folder(&repo_s): "checkout"}));
            })
        })
        .unwrap();
        // The repo it made in its own folder does not hold it in the home.
        let records = threads::read_threads(&home).unwrap();
        assert_eq!(why_not_movable(&records, &records[0], Some(&own)), None);
        assert!(why_not_movable(&records, &records[0], None).is_some(), "a project's repos still do");

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).unwrap();
        let dest = root.join("starlight-dodge");
        assert_eq!(fs::read_to_string(dest.join("game.js")).unwrap(), "play");
        assert_eq!(moved.record["folders"], json!([dest.to_string_lossy()]));
        assert_eq!(moved.record["repoRoles"], json!({crate::worktrees::normalize_folder(&dest.to_string_lossy()): "checkout"}));
        assert!(workspaces::folders(&data, &home).is_empty(), "the home lets it go");
        assert!(workspaces::folders(&data, &project).iter().any(|f| threads::same_path(f, &dest.to_string_lossy())));
        assert!(!own.exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn one_listing_reads_the_home_s_root_once_and_flags_each_thread_s_own_files() {
        let data = scratch("listing");
        let (home, project, _, plain) = home_project_thread(&data, "Plain");
        let root = home_root(&home).unwrap();
        assert_eq!(scratch_of(&home, &plain), Some(root.join(&plain)));
        assert_eq!(home_root(&project), None, "a project is no home");
        let made = |title: &str| {
            let made = threads::create_thread(&home, title, Some("claude"), &[], false, false, false, &Map::new()).unwrap();
            made["id"].as_str().unwrap().to_string()
        };
        let (own, loose) = (made("Own"), made("Loose"));
        fs::create_dir_all(root.join(&own)).unwrap();
        fs::write(root.join(&own).join("plan.md"), "plan").unwrap();
        let stray = root.join("left-loose");
        fs::create_dir_all(&stray).unwrap();
        let stray_s = stray.to_string_lossy().into_owned();
        threads::update_thread(&home, &loose, |r| threads::edited(r, |m| drop(m.insert("folders".into(), json!([stray_s]))))).unwrap();
        let served = with_own_files(&home, threads::read_threads(&home).unwrap());
        let flag = |id: &str| served.iter().find(|r| r["id"] == json!(id)).unwrap()["ownFiles"].clone();
        assert_eq!((flag(&plain), flag(&own), flag(&loose)), (json!(false), json!(true), json!(true)));
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn nothing_moves_into_a_mirrored_space() {
        let data = scratch("mirrored");
        let (home, project, root, id) = home_project_thread(&data, "Notes");
        let own = scratch_of(&home, &id).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("plan.md"), "the plan").unwrap();
        assert!(mirrored_refusal(&project).is_none());
        workspaces::mutate_entries(&data, |entries| {
            for entry in entries.iter_mut().filter_map(Value::as_object_mut).filter(|e| !is_home(e)) {
                entry.insert("mirroredFrom".into(), "Other Mac".into());
            }
            Ok(((), true))
        })
        .unwrap();
        assert_eq!(mirrored_refusal(&project).map(|r| r.0), Some(ERROR_MIRRORED_WORKSPACE));
        assert!(mirrored_refusal(&home).is_none(), "the home is this computer's");

        let refused = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).err().unwrap();
        assert_eq!(refused.0, ERROR_MIRRORED_WORKSPACE, "{}", refused.1);
        assert_eq!(threads::read_threads(&home).unwrap().len(), 1, "it stays");
        assert!(threads::read_threads(&project).unwrap().is_empty());
        assert_eq!(fs::read_to_string(own.join("plan.md")).unwrap(), "the plan");
        assert!(fs::read_dir(&root).unwrap().next().is_none(), "nothing put in its root");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_home_thread_works_in_its_scratch_as_well_as_its_folder() {
        let data = scratch("work-dirs");
        let (home, project, _, id) = home_project_thread(&data, "Arcade");
        let dirs = work_dirs(&home, &id);
        assert_eq!(dirs, vec![home.join("threads").join(&id), scratch_of(&home, &id).unwrap()], "its terminals there end before it moves");
        assert_eq!(work_dirs(&project, "t-1"), vec![project.join("threads").join("t-1")], "a project's thread works in its folder");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_path_below_the_moved_folder_keeps_its_own_spelling() {
        let (old, new) = (Path::new("/Users/K/.cs/scratch/t-1"), Path::new("/Work/Acme/Thread-Title"));
        assert_eq!(rebased("/Users/K/.cs/scratch/t-1/Game", old, new), "/Work/Acme/Thread-Title/Game");
        assert_eq!(rebased("/users/k/.cs/scratch/t-1/My Notes/", old, new), "/Work/Acme/Thread-Title/My Notes", "matched normalized");
        assert_eq!(rebased("/Users/K/.cs/scratch/t-1", old, new), "/Work/Acme/Thread-Title");
        assert_eq!(rebased("/Users/K/.cs/scratch/t-10/Game", old, new), "/Users/K/.cs/scratch/t-10/Game", "outside it");
    }

    #[test]
    fn several_folders_a_thread_made_move_under_their_own_names() {
        let data = scratch("several");
        let (home, project, root, id) = home_project_thread(&data, "Arcade");
        let own = scratch_of(&home, &id).unwrap();
        let (game, notes) = (own.join("Game"), own.join("Notes"));
        for dir in [&game, &notes] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("readme.md"), "hi").unwrap();
        }
        let listed = json!([game.to_string_lossy(), notes.to_string_lossy()]);
        threads::update_thread(&home, &id, |r| threads::edited(r, |m| drop(m.insert("folders".into(), listed.clone())))).unwrap();

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).unwrap();
        let dest = root.join("arcade");
        let (game, notes) = (dest.join("Game"), dest.join("Notes"));
        assert!(game.is_dir() && notes.is_dir());
        let folders: Vec<String> = folders_of(&moved.record);
        assert!(folders.contains(&game.to_string_lossy().into_owned()), "{folders:?}");
        assert!(folders.contains(&notes.to_string_lossy().into_owned()), "{folders:?}");
        assert!(folders.iter().all(|f| Path::new(f).is_dir()), "every folder on the thread is there: {folders:?}");
        let linked = workspaces::folders(&data, &project);
        assert!(linked.contains(&game.to_string_lossy().into_owned()), "{linked:?}");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn files_that_moved_are_reported_where_they_went_when_the_link_fails() {
        let data = scratch("link-fails");
        let (home, project, root, id) = home_project_thread(&data, "Notes");
        let own = scratch_of(&home, &id).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("plan.md"), "the plan").unwrap();
        let target = threads::ChatTarget { thread_id: id.clone(), thread_dir: home.join("threads").join(&id), provider: "claude".into() };
        fs::create_dir_all(target.transcript().parent().unwrap()).unwrap();
        fs::write(target.transcript(), "{\"v\":1,\"ts\":\"2026-01-01T00:00:00.000Z\",\"provider\":\"claude\",\"kind\":\"turn\",\"text\":\"hi\"}\n")
            .unwrap();
        // Another space has the one folder the project would have once linked: the link after the files moved is refused.
        let taken = root.join("notes").to_string_lossy().into_owned();
        workspaces::mutate_entries(&data, |entries| {
            entries.push(json!({"name": "Taken", "folders": [taken]}));
            Ok(((), true))
        })
        .unwrap();

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).unwrap();
        let dest = root.join("notes");
        assert_eq!(fs::read_to_string(dest.join("plan.md")).unwrap(), "the plan");
        assert!(!own.exists());
        assert_eq!(moved.files_at.as_deref(), Some(dest.to_string_lossy().as_ref()), "where the files are, not the old folder");
        assert_eq!(moved.record["folders"], json!([dest.to_string_lossy()]), "the thread follows them");
        let transcript = fs::read_to_string(project.join("threads").join(&id).join("chat").join(format!("{id}-claude.ndjson"))).unwrap();
        let replay = crate::thread_fork::replay_brief("claude", &transcript).unwrap_or_default();
        assert!(replay.contains(&format!("Its files moved to {}", dest.display())), "{replay}");
        assert!(replay.contains("could not be linked"), "{replay}");
        assert!(!replay.contains("stayed in"), "{replay}");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_repo_made_loose_in_the_home_s_root_is_the_thread_s_own_and_moves() {
        let data = scratch("stray");
        let (home, project, root, id) = home_project_thread(&data, "Arcade");
        let own = scratch_of(&home, &id).unwrap();
        // Made before each thread had a folder: straight in the home's root.
        let repo = own.parent().unwrap().join("starlight-dodge");
        fs::create_dir_all(&repo).unwrap();
        crate::repo_requests::make_repo(&repo.to_string_lossy()).unwrap();
        fs::write(repo.join("game.js"), "play").unwrap();
        let repo_s = repo.to_string_lossy().into_owned();
        crate::repo_requests::link(&data, &home.to_string_lossy(), &home, &repo).unwrap();
        threads::update_thread(&home, &id, |r| {
            threads::edited(r, |m| {
                m.insert("folders".into(), json!([repo_s]));
                m.insert("repoRoles".into(), json!({crate::worktrees::normalize_folder(&repo_s): "checkout"}));
            })
        })
        .unwrap();
        let served = with_own_files(&home, threads::read_threads(&home).unwrap());
        assert_eq!(served[0]["ownFiles"], json!(true), "offered the move");

        // Gathered into its own folder, record and home following, then moved as its own repo.
        assert_eq!(adopt_strays(&home, &id).unwrap(), 1);
        let gathered = own.join("starlight-dodge");
        assert_eq!(fs::read_to_string(gathered.join("game.js")).unwrap(), "play");
        let records = threads::read_threads(&home).unwrap();
        assert_eq!(records[0]["folders"], json!([gathered.to_string_lossy()]));
        assert!(workspaces::folders(&data, &home).iter().any(|f| threads::same_path(f, &gathered.to_string_lossy())));
        assert_eq!(why_not_movable(&records, &records[0], Some(&own)), None);
        assert_eq!(adopt_strays(&home, &id).unwrap(), 0, "once");

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Move)).unwrap();
        let dest = root.join("starlight-dodge");
        assert_eq!(fs::read_to_string(dest.join("game.js")).unwrap(), "play");
        assert_eq!(moved.record["folders"], json!([dest.to_string_lossy()]));
        assert!(!repo.exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_folder_left_in_the_home_s_old_root_is_gathered_too() {
        let data = scratch("stray-old-root");
        let (home, _, _, id) = home_project_thread(&data, "Arcade");
        // Left in the app's data when the home moved out, its name taken in the new root.
        let left = data.join(ROOT).join("starlight-dodge");
        fs::create_dir_all(&left).unwrap();
        fs::write(left.join("game.js"), "play").unwrap();
        let left_s = left.to_string_lossy().into_owned();
        threads::update_thread(&home, &id, |r| threads::edited(r, |m| drop(m.insert("folders".into(), json!([left_s]))))).unwrap();
        assert_eq!(with_own_files(&home, threads::read_threads(&home).unwrap())[0]["ownFiles"], json!(true));
        assert_eq!(adopt_strays(&home, &id).unwrap(), 1);
        let own = scratch_of(&home, &id).unwrap();
        assert_eq!(fs::read_to_string(own.join("starlight-dodge").join("game.js")).unwrap(), "play");
        assert!(!left.exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_loose_folder_another_thread_lists_is_not_taken() {
        let data = scratch("stray-shared");
        let (home, _, _, id) = home_project_thread(&data, "Arcade");
        let other = threads::create_thread(&home, "Other", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        let other = other["id"].as_str().unwrap().to_string();
        let shared = scratch_of(&home, &id).unwrap().parent().unwrap().join("shared");
        fs::create_dir_all(&shared).unwrap();
        let shared_s = shared.to_string_lossy().into_owned();
        for thread in [&id, &other] {
            threads::update_thread(&home, thread, |r| threads::edited(r, |m| drop(m.insert("folders".into(), json!([shared_s]))))).unwrap();
        }
        assert_eq!(adopt_strays(&home, &id).unwrap(), 0);
        assert!(shared.exists());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn referenced_files_stay_where_they_are_and_the_brief_says_where() {
        let data = scratch("reference");
        let (home, project, root, id) = home_project_thread(&data, "Notes");
        let own = scratch_of(&home, &id).unwrap();
        fs::create_dir_all(&own).unwrap();
        fs::write(own.join("plan.md"), "the plan").unwrap();
        let target = threads::ChatTarget { thread_id: id.clone(), thread_dir: home.join("threads").join(&id), provider: "claude".into() };
        fs::create_dir_all(target.transcript().parent().unwrap()).unwrap();
        fs::write(target.transcript(), "{\"v\":1,\"ts\":\"2026-01-01T00:00:00.000Z\",\"provider\":\"claude\",\"kind\":\"turn\",\"text\":\"hi\"}\n")
            .unwrap();

        let moved = move_thread(&home, &project, &id, "Acme", false, Some(Files::Reference)).unwrap();
        assert_eq!(moved.files_at.as_deref(), Some(own.to_string_lossy().as_ref()));
        assert_eq!(fs::read_to_string(own.join("plan.md")).unwrap(), "the plan", "left where it was");
        assert!(fs::read_dir(&root).unwrap().next().is_none(), "nothing put in the project");
        let transcript = fs::read_to_string(project.join("threads").join(&id).join("chat").join(format!("{id}-claude.ndjson"))).unwrap();
        let replay = crate::thread_fork::replay_brief("claude", &transcript).unwrap_or_default();
        assert!(replay.contains(&format!("Its files stayed in {}", own.display())), "{replay}");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_project_thread_s_scratch_is_its_work_in_the_home() {
        let data = scratch("into-home");
        let (home, project, _, _) = home_project_thread(&data, "Unused");
        let made = threads::create_thread(&project, "Side idea", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        let id = made["id"].as_str().unwrap().to_string();
        let scratch_dir = project.join("threads").join(&id).join(SCRATCH);
        fs::create_dir_all(&scratch_dir).unwrap();
        fs::write(scratch_dir.join("plan.md"), "the plan").unwrap();
        let moved = move_thread(&project, &home, &id, "Threads", false, None).unwrap();
        assert_eq!(moved.files_at, None);
        assert_eq!(fs::read_to_string(scratch_of(&home, &id).unwrap().join("plan.md")).unwrap(), "the plan");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_thread_with_repos_or_sub_threads_does_not_move() {
        let data = scratch("refuse");
        let home = home_in(&data);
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
            let refused = move_thread(&home, &project, id, "P", false, Some(Files::Move));
            assert!(refused.is_err(), "{id} stays");
        }
        assert_eq!(threads::read_threads(&home).unwrap().len(), 4, "nothing moved");
        assert!(threads::read_threads(&project).unwrap().is_empty());
        assert!(move_thread(&home, &home, "t-coord", "P", false, None).is_err(), "not into its own workspace");
        let _ = fs::remove_dir_all(&data);
    }
}
