//! Moving a thread to another computer (tmove1).
//!
//! Work travels the way every repo does between computers: through its git
//! remote. No repo file crosses the paired connection.
//!
//! The computer the thread leaves ([plan], then [prepare]) takes the thread
//! with its open sub-threads, commits what each of their worktrees has not
//! committed as one clearly named WIP commit on the thread's branch, and
//! packs what the records say, the conversations, the side chats and the
//! files the threads showed. The app carries the package across in pieces
//! ([read_piece], [put_piece]). [push] then pushes each branch to origin,
//! once the operator has said yes on a confirm card (the server's), and
//! checks that origin has the commit.
//!
//! The computer it goes to ([import]) fetches each branch from origin into
//! its own clone, checks it is the commit that was pushed, and makes the
//! threads anew under new ids, each record's `movedFrom` naming the computer
//! and the id it had there, with a worktree cut on each branch and the
//! conversation carried with a mark naming the computer, so the next turn
//! goes out in a fresh session briefed with it. Anything that fails takes
//! back what it made ([drop_imported]).
//!
//! The computer it left lets go only after that ([finish]): it checks again
//! that origin has every commit, files `movedTo` on each record and archives
//! the thread; the server then stops its runs and terminals and deletes its
//! worktrees through the worktree manager's own delete. A move that stops
//! anywhere before that is cancelled ([abort]): the WIP commits are undone
//! (the index as it was) unless they were already pushed, and the thread goes
//! on where it was.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime};

use serde_json::{json, Map, Value};

use crate::mcp_server::chat_files::SHOWN_DIR;
use crate::threads::{self, WriteError};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_CHAT_UNAVAILABLE, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_THREAD, ERROR_WORKTREE_REFUSED};
use crate::worktrees::{self, git};

/// Held while a move begins, ends or is cancelled here: two that begin at once
/// would both find the thread unmarked, and a cancel must not cross a finish.
static TURN: Mutex<()> = Mutex::new(());

fn turn() -> MutexGuard<'static, ()> {
    TURN.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The package format; an import refuses any other.
const VERSION: u64 = 2;

/// The most the shown files carry between them; past it the rest stay behind.
const MAX_SHOWN_BYTES: u64 = 64 * 1024 * 1024;

/// A package or journal not touched within this long is cleared away by the next move.
const STALE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// How long a fetch, push or look at origin may take.
const NET_TIMEOUT: Duration = Duration::from_secs(120);

/// The record key a move under way is filed under on the threads it moves.
pub const MOVING: &str = "moving";

/// The record keys a moved thread does not take with it: what names this
/// computer's places, sessions and threads, and what the move itself sets.
const NOT_CARRIED: [&str; 17] = [
    "id",
    "dir",
    "environmentId",
    "folders",
    "worktrees",
    "runWorktrees",
    "archivedAt",
    "outcome",
    "parentId",
    "movedFrom",
    "movedTo",
    MOVING,
    "tokens",
    "forkedFrom",
    "mergedBackAt",
    "subThreadsOpen",
    "attachments",
];

/// What does not move with a thread, and why, for the operator to read before it goes.
pub const LEFT_BEHIND: [&str; 4] = [
    "Checkpoints: they are commits kept under hidden refs in this computer's clones, never pushed, so rewinding to a turn from before the move is not possible there.",
    "Agent sessions: the next turn starts a fresh session there, briefed with the conversation.",
    "Runs, dev servers and terminals: they are stopped here; start them again there.",
    "Uncommitted changes in a repo the thread works in directly, with no worktree of its own: they stay in this computer's checkout.",
];

fn refuse(why: impl Into<String>) -> WriteError {
    (ERROR_BAD_REQUEST, why.into())
}

fn field<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn unreadable(e: impl ToString) -> WriteError {
    (ERROR_THREADS_UNREADABLE, e.to_string())
}

/// Where packages and journals wait: `<data root>/moves`.
fn moves_dir(data_root: &Path) -> PathBuf {
    data_root.join("moves")
}

/// A move id is ours to have made: letters, digits and dashes.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
}

/// The package of move [move_id]: on the computer it leaves as it is packed, on the other as it is put.
fn package_path(data_root: &Path, move_id: &str) -> Result<PathBuf, WriteError> {
    if !valid_id(move_id) {
        return Err(refuse("not a move this computer knows"));
    }
    Ok(moves_dir(data_root).join(format!("{move_id}.json")))
}

/// What the computer a thread leaves keeps of the move until it is finished or cancelled.
fn journal_path(data_root: &Path, move_id: &str) -> Result<PathBuf, WriteError> {
    package_path(data_root, move_id).map(|p| p.with_extension("journal"))
}

/// A fresh move id.
pub fn fresh_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("mv-{:x}-{}", chrono::Utc::now().timestamp_micros(), NEXT.fetch_add(1, Ordering::SeqCst))
}

/// Clears away packages older than [STALE]: a move the app never finished.
/// A journal is kept: it is what [abort] undoes a move from.
fn clear_stale(data_root: &Path) {
    let Ok(entries) = fs::read_dir(moves_dir(data_root)) else { return };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().is_some_and(|e| e == "journal") {
            continue;
        }
        let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|at| now.duration_since(at).ok()).is_some_and(|age| age > STALE);
        if old {
            let _ = fs::remove_file(path);
        }
    }
}

fn git_ok(dir: &str, args: &[&str]) -> Result<String, String> {
    let run = git(dir, args, None);
    if run.ok {
        Ok(run.out().to_string())
    } else {
        Err(worktrees::first_line(&run.stderr))
    }
}

fn git_net(dir: &str, args: &[&str]) -> Result<String, String> {
    let run = git(dir, args, Some(NET_TIMEOUT));
    if run.ok {
        Ok(run.out().to_string())
    } else {
        Err(worktrees::first_line(&run.stderr))
    }
}

/// The commit origin's branch [branch] is at, asked of origin itself; None when origin has no such branch.
fn origin_at(dir: &str, branch: &str) -> Result<Option<String>, String> {
    let listed = git_net(dir, &["ls-remote", "origin", &format!("refs/heads/{branch}")])?;
    Ok(listed.lines().find_map(|l| l.split_whitespace().next()).map(str::to_string))
}

// ---------------------------------------------------------------------------
// The thread and its sub-threads, as they stand.
// ---------------------------------------------------------------------------

/// One repo a moving thread holds a worktree of.
#[derive(Clone, Debug)]
struct Repo {
    thread_id: String,
    name: String,
    /// The repo's folder here (the clone the worktree is of).
    folder: String,
    /// The worktree.
    path: String,
    remote_url: String,
    normalized_url: String,
    branch: String,
    provisional: bool,
    uncommitted: bool,
}

impl Repo {
    fn summary(&self) -> Value {
        json!({
            "threadId": self.thread_id,
            "name": self.name,
            "folder": self.folder,
            "path": self.path,
            "remoteUrl": self.remote_url,
            "normalizedUrl": self.normalized_url,
            "branch": self.branch,
            "uncommitted": self.uncommitted,
        })
    }
}

/// A repo a moving thread works in where it is, with no worktree of its own.
#[derive(Clone, Debug)]
struct InPlace {
    thread_id: String,
    name: String,
    folder: String,
    remote_url: String,
    normalized_url: String,
}

impl InPlace {
    fn summary(&self) -> Value {
        json!({"threadId": self.thread_id, "name": self.name, "folder": self.folder, "remoteUrl": self.remote_url, "normalizedUrl": self.normalized_url})
    }
}

/// What a move would take: the thread first, then its open sub-threads,
/// parents before their children.
pub struct Plan {
    records: Vec<Value>,
    repos: Vec<Repo>,
    in_place: Vec<InPlace>,
}

impl Plan {
    /// The `threadMovePlan` fields: the threads, the repos with worktrees, those worked in where they are, and what stays.
    pub fn summary(&self) -> Map<String, Value> {
        let threads: Vec<Value> = self
            .records
            .iter()
            .map(|r| json!({"id": field(r, "id"), "title": field(r, "title"), "parentId": r.get("parentId").cloned().unwrap_or(Value::Null)}))
            .collect();
        let mut out = Map::new();
        out.insert("threads".into(), threads.into());
        out.insert("repos".into(), self.repos.iter().map(Repo::summary).collect::<Vec<_>>().into());
        out.insert("inPlace".into(), self.in_place.iter().map(InPlace::summary).collect::<Vec<_>>().into());
        out.insert("leftBehind".into(), LEFT_BEHIND.iter().map(|s| Value::from(*s)).collect::<Vec<_>>().into());
        out
    }

    /// The ids of the threads it moves.
    pub fn ids(&self) -> Vec<String> {
        self.records.iter().map(|r| field(r, "id").to_string()).collect()
    }
}

/// The ids of [thread_id] and its open sub-threads: what a move of it would take.
pub fn group_ids(ws: &Path, thread_id: &str) -> Vec<String> {
    let Ok(records) = threads::read_threads(ws) else { return vec![thread_id.to_string()] };
    let mut ids = vec![thread_id.to_string()];
    ids.extend(threads::descendants(&records, thread_id).into_iter().filter(|(r, _)| open(r)).map(|(r, _)| field(r, "id").to_string()));
    ids
}

fn open(record: &Value) -> bool {
    record.get("archivedAt").is_none_or(Value::is_null)
}

/// Checks one worktree [w] of thread [thread_id] can move: there, of a repo
/// with an origin, on a branch of its own.
fn check_repo(thread_id: &str, w: &Value) -> Result<Repo, WriteError> {
    let folder = worktrees::folder_of(w);
    let path = field(w, "path").to_string();
    let name = worktrees::leaf_of(&folder);
    let refused = |why: String| (ERROR_WORKTREE_REFUSED, format!("{name}: {why}"));
    if path.is_empty() || !Path::new(&path).is_dir() {
        return Err(refused("its worktree is not on this computer any longer".into()));
    }
    let remote_url = git_ok(&path, &["remote", "get-url", "origin"])
        .ok()
        .filter(|u| !u.is_empty())
        .ok_or_else(|| refused("it has no git remote, and a move carries the work through it".into()))?;
    let branch = git_ok(&path, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default();
    if branch.is_empty() {
        return Err(refused("its worktree is on no branch, so there is nothing to push".into()));
    }
    let base = worktrees::default_branch(&path);
    if branch == base || matches!(branch.as_str(), "main" | "master") {
        return Err(refused(format!("its worktree is on {branch}, a base branch; a move pushes only the thread's own")));
    }
    let uncommitted = worktrees::has_changes(&path);
    Ok(Repo {
        thread_id: thread_id.to_string(),
        normalized_url: crate::environments::normalize_remote_url(&remote_url),
        remote_url,
        name,
        folder,
        path,
        provisional: w.get("provisionalBranch").and_then(Value::as_bool).unwrap_or(false) && field(w, "branch") == branch,
        branch,
        uncommitted,
    })
}

/// What moving thread [thread_id] of workspace [ws] would take, or why it
/// cannot go: a sub-thread moves only with its coordinator, an archived
/// thread or one already moving stays, a thread (or sub-thread) on a turn
/// ([running] by id) waits for it, and every repo needs a git remote and
/// its worktree a branch of its own.
pub fn plan(ws: &Path, thread_id: &str, running: &dyn Fn(&str) -> bool) -> Result<Plan, WriteError> {
    let records = threads::read_threads(ws).map_err(unreadable)?;
    let record =
        records.iter().find(|r| field(r, "id") == thread_id).cloned().ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    if let Some(parent) = record.get("parentId").and_then(Value::as_str) {
        let title =
            records.iter().find(|r| field(r, "id") == parent).map(|r| field(r, "title")).filter(|t| !t.is_empty()).unwrap_or("its orchestrator");
        return Err(refuse(format!("a sub-thread moves with its orchestrator: move \"{title}\" instead")));
    }
    if !open(&record) {
        return Err(refuse("an archived thread stays where it is: restore it first"));
    }
    if record.get(MOVING).is_some_and(|m| !m.is_null()) {
        return Err(refuse("this thread is already being moved: finish or cancel that move first"));
    }
    let mut group = vec![record];
    group.extend(threads::descendants(&records, thread_id).into_iter().filter(|(r, _)| open(r)).map(|(r, _)| r.clone()));
    if let Some(busy) = group.iter().find(|r| running(field(r, "id"))) {
        let who = if field(busy, "id") == thread_id {
            "its agent".to_string()
        } else {
            format!("the agent of its sub-thread \"{}\"", field(busy, "title"))
        };
        return Err((ERROR_CHAT_UNAVAILABLE, format!("{who} is on a turn: stop it, or move the thread once the turn has ended")));
    }
    let mut repos: Vec<Repo> = Vec::new();
    let mut in_place = Vec::new();
    for r in &group {
        let id = field(r, "id");
        let own: Vec<Value> = r.get("worktrees").and_then(Value::as_array).cloned().unwrap_or_default();
        let mut cut = Vec::new();
        for w in &own {
            let repo = check_repo(id, w)?;
            cut.push(worktrees::normalize_folder(&repo.folder));
            // A worktree two records name (a sub-thread in its parent's) moves once, with the first.
            if !repos.iter().any(|seen| worktrees::normalize_folder(&seen.path) == worktrees::normalize_folder(&repo.path)) {
                repos.push(repo);
            }
        }
        for folder in r.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
            if cut.contains(&worktrees::normalize_folder(folder)) {
                continue;
            }
            let name = worktrees::leaf_of(folder);
            let remote_url = git_ok(folder, &["remote", "get-url", "origin"]).ok().filter(|u| !u.is_empty()).ok_or_else(|| {
                (ERROR_WORKTREE_REFUSED, format!("{name}: it has no git remote, so the other computer cannot tell which repo it is"))
            })?;
            in_place.push(InPlace {
                thread_id: id.to_string(),
                name,
                folder: folder.to_string(),
                normalized_url: crate::environments::normalize_remote_url(&remote_url),
                remote_url,
            });
        }
    }
    Ok(Plan { records: group, repos, in_place })
}

// ---------------------------------------------------------------------------
// The computer the thread leaves: commit, pack, push.
// ---------------------------------------------------------------------------

/// The subject of the commit a move makes of a worktree's uncommitted changes.
pub fn wip_subject(computer: &str) -> String {
    format!("WIP: uncommitted work, moved to {computer} by CommandSlate")
}

/// Where checkout [path]'s index file is.
fn index_file(path: &str) -> Result<PathBuf, String> {
    let named = git_ok(path, &["rev-parse", "--git-path", "index"])?;
    let p = PathBuf::from(&named);
    Ok(if p.is_absolute() { p } else { Path::new(path).join(p) })
}

/// Commits everything checkout [path] has not committed, tracked or new
/// (what `.gitignore` leaves out stays out), as [message], with no hooks:
/// the commit before it, and its own. The index as it was is kept at
/// [backup] so [undo_wip] can put it back. None when there was nothing.
fn commit_wip(path: &str, message: &str, backup: &Path) -> Result<Option<(String, String)>, String> {
    if !worktrees::has_changes(path) {
        return Ok(None);
    }
    let before = git_ok(path, &["rev-parse", "HEAD"])?;
    let index = index_file(path)?;
    if index.exists() {
        fs::copy(&index, backup).map_err(|e| format!("could not keep its index: {e}"))?;
    }
    let restore = || {
        if backup.exists() {
            let _ = fs::copy(backup, &index);
        }
    };
    if let Err(why) = git_ok(path, &["add", "-A"]) {
        restore();
        return Err(why);
    }
    // Whoever the repo says commits; a repo with nobody set commits as CommandSlate.
    let named = git(path, &["config", "user.email"], None).ok && git(path, &["config", "user.name"], None).ok;
    let mut args: Vec<&str> = Vec::new();
    if !named {
        args.extend(["-c", "user.name=CommandSlate", "-c", "user.email=move@commandslate.invalid"]);
    }
    args.extend(["commit", "--quiet", "--no-verify", "-m", message]);
    if let Err(why) = git_ok(path, &args) {
        restore();
        return Err(why);
    }
    let after = git_ok(path, &["rev-parse", "HEAD"])?;
    Ok(Some((before, after)))
}

/// Takes the WIP commit [after] off checkout [path] again: the branch back
/// at [before], the files untouched, the index as [backup] kept it.
/// Refused when the branch has moved on from [after].
fn undo_wip(path: &str, before: &str, after: &str, backup: &Path) -> Result<(), String> {
    let head = git_ok(path, &["rev-parse", "HEAD"])?;
    if head != after {
        return Err("its branch has moved on since the move began".into());
    }
    git_ok(path, &["reset", "--quiet", "--soft", before])?;
    if backup.exists() {
        let index = index_file(path)?;
        fs::copy(backup, &index).map_err(|e| format!("its index could not be put back: {e}"))?;
    } else {
        git_ok(path, &["reset", "--quiet"])?;
    }
    Ok(())
}

/// The files thread [dir] showed, under its shown folder, base64; the
/// rest stay behind once [MAX_SHOWN_BYTES] is reached.
fn pack_shown(dir: &Path) -> Value {
    use base64::Engine as _;
    let root = dir.join(SHOWN_DIR);
    let mut files = Vec::new();
    let mut total = 0u64;
    let mut stack = vec![root.clone()];
    while let Some(at) = stack.pop() {
        let Ok(entries) = fs::read_dir(&at) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                stack.push(path);
                continue;
            }
            if !kind.is_file() {
                continue;
            }
            let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if total + size > MAX_SHOWN_BYTES {
                continue;
            }
            let (Ok(rel), Ok(bytes)) = (path.strip_prefix(&root), fs::read(&path)) else { continue };
            total += size;
            let rel: Vec<String> = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
            files.push(json!({"path": rel.join("/"), "data": base64::engine::general_purpose::STANDARD.encode(bytes)}));
        }
    }
    json!({"dir": root.to_string_lossy(), "files": files})
}

/// One thread as the package carries it.
fn pack_thread(ws: &Path, record: &Value, repos: &[Value], in_place: &[&InPlace]) -> Value {
    let id = field(record, "id");
    let mut carried = Map::new();
    if let Some(map) = record.as_object() {
        for (key, v) in map {
            if !NOT_CARRIED.contains(&key.as_str()) && !v.is_null() {
                carried.insert(key.clone(), v.clone());
            }
        }
    }
    let target = threads::resolve_chat(ws, id).ok();
    let provider = target.as_ref().map(|t| t.provider.clone()).unwrap_or_else(|| field(record, "provider").to_string());
    let transcript = target.as_ref().and_then(|t| fs::read_to_string(t.transcript()).ok()).unwrap_or_default();
    let shown = target.as_ref().map(|t| pack_shown(&t.thread_dir)).unwrap_or(Value::Null);
    let tuning = crate::providers::get(&provider)
        .map(|p| crate::providers::tuning(ws, id, p))
        .filter(|picked| picked.get("picked") == Some(&Value::Bool(true)))
        .unwrap_or(Value::Null);
    let side_chats = crate::side_chats::list(ws, id, &|_| false).unwrap_or_default();
    json!({
        "threadId": id,
        "parentId": record.get("parentId").cloned().unwrap_or(Value::Null),
        "title": field(record, "title"),
        "provider": provider,
        "carried": carried,
        "tuning": tuning,
        "transcript": transcript,
        "shown": shown,
        "sideChats": side_chats,
        "repos": repos,
        "inPlace": in_place.iter().map(|p| json!({"name": p.name, "remoteUrl": p.remote_url, "normalizedUrl": p.normalized_url})).collect::<Vec<_>>(),
    })
}

/// What [prepare] answers: the move's id, its package's size, and its [Plan].
pub struct Prepared {
    pub move_id: String,
    pub size: u64,
    pub plan: Plan,
}

/// A WIP commit a move made, as its journal keeps it.
fn journal_repo(repo: &Repo, head: &str, wip: Option<(&str, &str)>, backup: Option<&Path>) -> Value {
    json!({
        "threadId": repo.thread_id,
        "name": repo.name,
        "folder": repo.folder,
        "path": repo.path,
        "branch": repo.branch,
        "head": head,
        "before": wip.map(|(b, _)| b),
        "wip": wip.map(|(_, a)| a),
        "index": backup.map(|b| b.to_string_lossy().into_owned()),
    })
}

/// Begins moving thread [thread_id] of workspace [ws] to [computer]: checks
/// it can go ([plan]), commits each worktree's uncommitted changes as a WIP
/// commit, packs the threads, files the journal [abort] undoes it from, and
/// marks each record as moving. A repo that cannot be committed undoes the
/// commits made before it and refuses the whole move.
pub fn prepare(data_root: &Path, ws: &Path, thread_id: &str, computer: &str, running: &dyn Fn(&str) -> bool) -> Result<Prepared, WriteError> {
    let _turn = turn();
    let plan = plan(ws, thread_id, running)?;
    let dir = moves_dir(data_root);
    fs::create_dir_all(&dir).map_err(|e| unreadable(format!("moves: {e}")))?;
    clear_stale(data_root);
    let move_id = fresh_id();
    let message = wip_subject(computer);
    let mut journal_repos = Vec::new();
    let mut packed_repos: Vec<(String, Value)> = Vec::new();
    for (i, repo) in plan.repos.iter().enumerate() {
        let backup = dir.join(format!("{move_id}-{i}.index"));
        let committed = match commit_wip(&repo.path, &message, &backup) {
            Ok(c) => c,
            Err(why) => {
                undo_journal(&journal_repos, false);
                let _ = fs::remove_file(&backup);
                return Err((ERROR_WORKTREE_REFUSED, format!("{}: its uncommitted changes could not be committed: {why}", repo.name)));
            }
        };
        let head = match &committed {
            Some((_, after)) => after.clone(),
            None => git_ok(&repo.path, &["rev-parse", "HEAD"]).map_err(|why| (ERROR_WORKTREE_REFUSED, format!("{}: {why}", repo.name)))?,
        };
        let wip = committed.as_ref().map(|(b, a)| (b.as_str(), a.as_str()));
        journal_repos.push(journal_repo(repo, &head, wip, committed.as_ref().map(|_| backup.as_path())));
        packed_repos.push((
            repo.thread_id.clone(),
            json!({
                "name": repo.name,
                "remoteUrl": repo.remote_url,
                "normalizedUrl": repo.normalized_url,
                "branch": repo.branch,
                "head": head,
                "provisional": repo.provisional,
                "wip": committed.is_some(),
            }),
        ));
    }
    let threads_packed: Vec<Value> = plan
        .records
        .iter()
        .map(|r| {
            let id = field(r, "id");
            let repos: Vec<Value> = packed_repos.iter().filter(|(t, _)| t == id).map(|(_, v)| v.clone()).collect();
            let in_place: Vec<&InPlace> = plan.in_place.iter().filter(|p| p.thread_id == id).collect();
            pack_thread(ws, r, &repos, &in_place)
        })
        .collect();
    let package = json!({"v": VERSION, "moveId": move_id, "to": computer, "threads": threads_packed});
    let journal = json!({
        "v": VERSION,
        "moveId": move_id,
        "workspace": ws.to_string_lossy(),
        "threadId": thread_id,
        "threads": plan.ids(),
        "to": computer,
        "repos": journal_repos,
        "pushed": false,
    });
    let written = (|| -> Result<u64, String> {
        let text = serde_json::to_vec(&package).map_err(|e| e.to_string())?;
        fs::write(package_path(data_root, &move_id).map_err(|e| e.1)?, &text).map_err(|e| e.to_string())?;
        write_journal(data_root, &move_id, &journal)?;
        Ok(text.len() as u64)
    })();
    let size = match written {
        Ok(size) => size,
        Err(why) => {
            undo_journal(&journal_repos, false);
            forget_move(data_root, &move_id, &journal_repos);
            return Err(unreadable(format!("the move's package: {why}")));
        }
    };
    let at = threads::dart_local_now();
    for id in plan.ids() {
        let marked = threads::update_thread(ws, &id, |r| {
            threads::edited(r, |m| {
                m.insert(MOVING.into(), json!({"moveId": move_id, "to": computer, "at": at}));
            })
        });
        if let Err(e) = marked {
            let _ = cancel(data_root, ws, &move_id);
            return Err(e);
        }
    }
    Ok(Prepared { move_id, size, plan })
}

fn write_journal(data_root: &Path, move_id: &str, journal: &Value) -> Result<(), String> {
    let path = journal_path(data_root, move_id).map_err(|e| e.1)?;
    let text = serde_json::to_vec_pretty(journal).map_err(|e| e.to_string())?;
    fs::write(path, text).map_err(|e| e.to_string())
}

fn read_journal(data_root: &Path, move_id: &str) -> Result<Value, WriteError> {
    let path = journal_path(data_root, move_id)?;
    let text = fs::read(&path).map_err(|_| refuse("no move of that id began on this computer, or it is over"))?;
    serde_json::from_slice(&text).map_err(|e| unreadable(format!("the move's journal: {e}")))
}

fn journal_repos(journal: &Value) -> Vec<Value> {
    journal.get("repos").and_then(Value::as_array).cloned().unwrap_or_default()
}

/// Undoes the WIP commits [repos] name, last first; what could not be undone, and why.
/// With [pushed], none is undone: origin has them.
fn undo_journal(repos: &[Value], pushed: bool) -> Vec<String> {
    let mut kept = Vec::new();
    for r in repos.iter().rev() {
        let (Some(before), Some(after)) = (r.get("before").and_then(Value::as_str), r.get("wip").and_then(Value::as_str)) else { continue };
        let name = field(r, "name");
        if pushed {
            kept.push(format!("{name}: the WIP commit {} is on origin now, so it stays on {}", &after[..after.len().min(9)], field(r, "branch")));
            continue;
        }
        let backup = PathBuf::from(field(r, "index"));
        if let Err(why) = undo_wip(field(r, "path"), before, after, &backup) {
            kept.push(format!("{name}: the WIP commit {} stays ({why})", &after[..after.len().min(9)]));
        }
    }
    kept
}

/// Clears away what move [move_id] kept on this computer.
fn forget_move(data_root: &Path, move_id: &str, repos: &[Value]) {
    for r in repos {
        let index = field(r, "index");
        if !index.is_empty() {
            let _ = fs::remove_file(index);
        }
    }
    if let Ok(p) = package_path(data_root, move_id) {
        let _ = fs::remove_file(p);
    }
    if let Ok(p) = journal_path(data_root, move_id) {
        let _ = fs::remove_file(p);
    }
}

/// A branch move [move_id] still has to push: its repo, worktree, branch
/// and commit, and what origin has of the branch now (None: nothing).
#[derive(Debug, Clone)]
pub struct Push {
    pub repo: String,
    pub path: String,
    pub branch: String,
    pub head: String,
    pub on_origin: Option<String>,
}

impl Push {
    /// The confirm card's line for it.
    pub fn line(&self) -> String {
        match &self.on_origin {
            None => format!("{}: pushes {} (new on origin)", self.repo, self.branch),
            Some(_) => format!("{}: pushes {} (fast-forward)", self.repo, self.branch),
        }
    }
}

/// The branches move [move_id] has still to push: each worktree's, unless
/// origin has its commit already. Refused when a worktree's branch has moved
/// on since the move began.
pub fn pushes(data_root: &Path, move_id: &str) -> Result<Vec<Push>, WriteError> {
    let journal = read_journal(data_root, move_id)?;
    let mut out = Vec::new();
    for r in journal_repos(&journal) {
        let (name, path, branch, head) = (field(&r, "name"), field(&r, "path"), field(&r, "branch"), field(&r, "head"));
        let refused = |why: String| (ERROR_WORKTREE_REFUSED, format!("{name}: {why}"));
        let now = git_ok(path, &["rev-parse", "HEAD"]).map_err(refused)?;
        if now != head {
            return Err(refused("its branch has moved on since the move began".into()));
        }
        let on_origin = origin_at(path, branch).map_err(|why| refused(format!("origin could not be reached: {why}")))?;
        if on_origin.as_deref() != Some(head) {
            out.push(Push { repo: name.into(), path: path.into(), branch: branch.into(), head: head.into(), on_origin });
        }
    }
    Ok(out)
}

/// Pushes move [move_id]'s branches to origin (never forced; asked only
/// once the operator said yes), then checks origin has each commit and
/// files the move as pushed. The branches pushed.
pub fn push(data_root: &Path, move_id: &str) -> Result<Vec<String>, WriteError> {
    let mut pushed = Vec::new();
    for p in pushes(data_root, move_id)? {
        let refspec = format!("refs/heads/{0}:refs/heads/{0}", p.branch);
        git_net(&p.path, &["push", "--quiet", "--set-upstream", "origin", &refspec])
            .map_err(|why| (ERROR_WORKTREE_REFUSED, format!("{}: pushing {} failed: {why}", p.repo, p.branch)))?;
        pushed.push(format!("{} {}", p.repo, p.branch));
    }
    landed(data_root, move_id)?;
    let mut journal = read_journal(data_root, move_id)?;
    journal["pushed"] = true.into();
    write_journal(data_root, move_id, &journal).map_err(unreadable)?;
    Ok(pushed)
}

/// Whether origin has every commit move [move_id] carries, asked of origin itself.
fn landed(data_root: &Path, move_id: &str) -> Result<(), WriteError> {
    let journal = read_journal(data_root, move_id)?;
    for r in journal_repos(&journal) {
        let (name, path, branch, head) = (field(&r, "name"), field(&r, "path"), field(&r, "branch"), field(&r, "head"));
        let at = origin_at(path, branch).map_err(|why| (ERROR_WORKTREE_REFUSED, format!("{name}: origin could not be reached: {why}")))?;
        if at.as_deref() != Some(head) {
            return Err((
                ERROR_WORKTREE_REFUSED,
                format!("{name}: origin's {branch} is not at the commit the move carries, so nothing here is let go"),
            ));
        }
    }
    Ok(())
}

/// Whether every worktree still holds what the move carries and nothing newer:
/// the push waits on the operator, work done here meanwhile is not on the other
/// computer, and letting go deletes the worktree.
fn untouched(journal: &Value) -> Result<(), WriteError> {
    for r in journal_repos(journal) {
        let (name, path) = (field(&r, "name"), field(&r, "path"));
        if !Path::new(path).is_dir() {
            continue;
        }
        let at = git_ok(path, &["rev-parse", "HEAD"]).map_err(|why| (ERROR_WORKTREE_REFUSED, format!("{name}: {why}")))?;
        if at != field(&r, "head") || worktrees::has_changes(path) {
            return Err((ERROR_WORKTREE_REFUSED, format!("{name}: its worktree was changed since the move began, so nothing here is let go")));
        }
    }
    Ok(())
}

/// What [finish] leaves for the server: the records as they are now, and the
/// worktrees (repo folder, path) to delete once the threads' sessions are stopped.
pub struct Finished {
    pub records: Vec<Value>,
    pub thread_ids: Vec<String>,
    pub worktrees: Vec<(String, String)>,
}

/// Lets the threads of move [move_id] go once [ids] (old id, new id) say
/// where each is on [computer]: checks again that origin has every commit,
/// files `movedTo` on each record and archives the thread with its
/// sub-threads. Never before the push has landed.
pub fn finish(data_root: &Path, ws: &Path, move_id: &str, computer: &str, ids: &[(String, String)]) -> Result<Finished, WriteError> {
    let _turn = turn();
    let journal = read_journal(data_root, move_id)?;
    if !threads::same_path(field(&journal, "workspace"), &ws.to_string_lossy()) {
        return Err(refuse("that move is of another space"));
    }
    if journal.get("pushed") != Some(&Value::Bool(true)) {
        return Err(refuse("the move's branches are not pushed yet"));
    }
    landed(data_root, move_id)?;
    untouched(&journal)?;
    let moved: Vec<String> =
        journal.get("threads").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
    for id in &moved {
        if !ids.iter().any(|(old, _)| old == id) {
            return Err(refuse(format!("thread {id} was not made on {computer}")));
        }
    }
    let at = threads::dart_local_now();
    for (old, new) in ids.iter().filter(|(old, _)| moved.contains(old)) {
        threads::update_thread(ws, old, |r| {
            threads::edited(r, |m| {
                m.remove(MOVING);
                m.insert("movedTo".into(), json!({"computer": computer, "threadId": new, "at": at}));
            })
        })?;
    }
    let top = field(&journal, "threadId");
    threads::archive_thread(ws, top, true)?;
    let repos = journal_repos(&journal);
    let worktrees = repos.iter().map(|r| (field(r, "folder").to_string(), field(r, "path").to_string())).collect();
    forget_move(data_root, move_id, &repos);
    let records = threads::read_threads(ws).map_err(unreadable)?.into_iter().filter(|r| moved.iter().any(|id| id == field(r, "id"))).collect();
    Ok(Finished { records, thread_ids: moved, worktrees })
}

/// Cancels move [move_id] on the computer the thread was leaving: each WIP
/// commit undone unless it was pushed (the files untouched, the index as it
/// was), each record no longer moving. What could not be undone is said, and
/// the thread goes on here either way. A move with no journal (cleared
/// away) only has its records' marks taken off.
pub fn abort(data_root: &Path, ws: &Path, move_id: &str) -> Result<Value, WriteError> {
    let _turn = turn();
    cancel(data_root, ws, move_id)
}

/// [abort], for one that has the [turn].
fn cancel(data_root: &Path, ws: &Path, move_id: &str) -> Result<Value, WriteError> {
    if !valid_id(move_id) {
        return Err(refuse("not a move this computer knows"));
    }
    let journal = read_journal(data_root, move_id).ok();
    let repos = journal.as_ref().map(journal_repos).unwrap_or_default();
    let pushed = journal.as_ref().is_some_and(|j| j.get("pushed") == Some(&Value::Bool(true)));
    let kept = undo_journal(&repos, pushed);
    let records = threads::read_threads(ws).map_err(unreadable)?;
    let marked: Vec<String> = records
        .iter()
        .filter(|r| r.get(MOVING).and_then(|m| m.get("moveId")).and_then(Value::as_str) == Some(move_id))
        .map(|r| field(r, "id").to_string())
        .collect();
    let mut cleared = Vec::new();
    for id in &marked {
        cleared.push(threads::update_thread(ws, id, |r| threads::edited(r, |m| drop(m.remove(MOVING))))?);
    }
    forget_move(data_root, move_id, &repos);
    let undone: Vec<String> = repos.iter().filter(|r| r.get("wip").is_some_and(Value::is_string)).map(|r| field(r, "name").to_string()).collect();
    Ok(json!({"threads": cleared, "kept": kept, "undone": if pushed { Vec::new() } else { undone }}))
}

// ---------------------------------------------------------------------------
// Between the two: the package in pieces.
// ---------------------------------------------------------------------------

/// A piece of move [move_id]'s package from [offset], at most
/// `file_transfer::MAX_PIECE_BYTES`, and the package's whole size.
pub fn read_piece(data_root: &Path, move_id: &str, offset: u64) -> Result<(Vec<u8>, u64), WriteError> {
    use std::io::{Read, Seek, SeekFrom};
    let path = package_path(data_root, move_id)?;
    let mut file = fs::File::open(&path).map_err(|_| refuse("no such move here: it was finished or cleared away"))?;
    let size = file.metadata().map(|m| m.len()).unwrap_or(0);
    if offset > size {
        return Err(refuse("offset is past the end of the package"));
    }
    file.seek(SeekFrom::Start(offset)).map_err(|e| refuse(e.to_string()))?;
    let mut bytes = Vec::new();
    file.take(crate::file_transfer::MAX_PIECE_BYTES as u64).read_to_end(&mut bytes).map_err(|e| refuse(e.to_string()))?;
    Ok((bytes, size))
}

/// Appends a piece of move [move_id]'s package where the last ended
/// ([offset] 0 starts it afresh); the size so far.
pub fn put_piece(data_root: &Path, move_id: &str, offset: u64, bytes: &[u8]) -> Result<u64, WriteError> {
    use std::io::Write;
    if bytes.len() > crate::file_transfer::MAX_PIECE_BYTES {
        return Err(refuse("a piece is at most 4 MiB"));
    }
    let path = package_path(data_root, move_id)?;
    fs::create_dir_all(moves_dir(data_root)).map_err(|e| refuse(e.to_string()))?;
    if offset == 0 {
        clear_stale(data_root);
        let _ = fs::remove_file(&path);
    }
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    if size != offset {
        return Err(refuse(format!("the package is {size} bytes so far, not {offset}")));
    }
    let mut file = fs::OpenOptions::new().create(true).append(true).open(&path).map_err(|e| refuse(e.to_string()))?;
    file.write_all(bytes).map_err(|e| refuse(e.to_string()))?;
    Ok(size + bytes.len() as u64)
}

// ---------------------------------------------------------------------------
// The computer the thread goes to.
// ---------------------------------------------------------------------------

/// The branch [branch] brought into clone [folder] at [head]: the name it
/// takes there. One there already at [head], or behind it and checked out
/// nowhere, is that name; one that has gone its own way, or is checked out,
/// is left as it is and the work takes the next free `<branch>-moved-N`.
fn settle_branch(folder: &str, branch: &str, head: &str) -> Result<String, String> {
    let local = |name: &str| git_ok(folder, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{name}")]).ok();
    match local(branch) {
        None => {
            git_ok(folder, &["branch", "--no-track", branch, head])?;
            let _ = git(folder, &["branch", "--quiet", &format!("--set-upstream-to=origin/{branch}"), branch], None);
            return Ok(branch.to_string());
        }
        Some(at) if at == head && !worktrees::branch_checked_out(folder, branch) => return Ok(branch.to_string()),
        Some(at) if !worktrees::branch_checked_out(folder, branch) && git(folder, &["merge-base", "--is-ancestor", &at, head], None).ok => {
            git_ok(folder, &["update-ref", &format!("refs/heads/{branch}"), head, &at])?;
            return Ok(branch.to_string());
        }
        Some(_) => {}
    }
    for n in 2..100 {
        let name = format!("{branch}-moved-{n}");
        if local(&name).is_none() {
            git_ok(folder, &["branch", "--no-track", &name, head])?;
            return Ok(name);
        }
    }
    Err(format!("no free name for the branch {branch}"))
}

/// Fetches branch [branch] from origin into clone [folder] and checks it is
/// at [head], the commit the move pushed; the name the branch takes here.
fn bring_repo(folder: &str, branch: &str, head: &str) -> Result<String, String> {
    if branch.is_empty() || head.is_empty() {
        return Err("the package names no branch".into());
    }
    let tracking = format!("refs/remotes/origin/{branch}");
    git_net(folder, &["fetch", "--quiet", "--no-tags", "origin", &format!("+refs/heads/{branch}:{tracking}")])
        .map_err(|why| format!("fetching {branch} from origin failed: {why}"))?;
    let at = git_ok(folder, &["rev-parse", &tracking])?;
    if at != head {
        return Err(format!("origin's {branch} is at {}, not at the commit the move pushed", &at[..at.len().min(9)]));
    }
    settle_branch(folder, branch, head)
}

/// Opens move [move_id]'s package, the whole of it put here.
fn read_package(data_root: &Path, move_id: &str) -> Result<Value, WriteError> {
    let path = package_path(data_root, move_id)?;
    let text = fs::read(&path).map_err(|_| refuse("no such move here: its package was not put"))?;
    let package: Value = serde_json::from_slice(&text).map_err(|e| refuse(format!("the package did not all come: {e}")))?;
    if package.get("v").and_then(Value::as_u64) != Some(VERSION) {
        return Err(refuse("the package is from a CommandSlate that moves threads differently: update both computers"));
    }
    Ok(package)
}

/// The threads a move made here: their records, and each one's id where it
/// came from beside its id here.
pub struct Imported {
    pub records: Vec<Value>,
    pub ids: Vec<(String, String)>,
}

/// Unpacks move [move_id] into new threads of workspace [ws], marked as
/// moved from [computer]. [folders] maps each repo's normalized remote URL to
/// this computer's clone of it. Every branch is fetched from origin and
/// checked before anything is written; then each thread (parents first)
/// gets its record, conversation, side chats and files it showed, and a
/// worktree on each of its branches. Any failure takes back what was made,
/// and the move is refused whole. [hold] is called with each new id before
/// its checkouts are cut.
pub fn import(
    data_root: &Path,
    ws: &Path,
    move_id: &str,
    folders: &[(String, String)],
    computer: &str,
    hold: &dyn Fn(&str) -> Box<dyn std::any::Any + Send>,
) -> Result<Imported, WriteError> {
    let package = read_package(data_root, move_id)?;
    let packed: Vec<Value> = package.get("threads").and_then(Value::as_array).cloned().unwrap_or_default();
    // What the computer it left calls this one, for the chat's mark.
    let here = field(&package, "to").to_string();
    if packed.is_empty() {
        return Err(refuse("the package holds no thread"));
    }
    let folder_of = |url: &str, name: &str| -> Result<String, WriteError> {
        folders
            .iter()
            .find(|(u, _)| u == url)
            .map(|(_, f)| f.clone())
            .ok_or_else(|| (ERROR_WORKTREE_REFUSED, format!("{name}: this computer has no clone of it in the space")))
    };
    // Every branch first: nothing is written until each is here.
    let mut branches: Vec<Vec<(String, String, bool)>> = Vec::new();
    for t in &packed {
        let provider = field(t, "provider");
        if crate::providers::get(provider).is_none() {
            return Err(refuse(format!("this computer has no agent {provider}")));
        }
        let mut brought = Vec::new();
        for repo in t.get("repos").and_then(Value::as_array).into_iter().flatten() {
            let name = field(repo, "name");
            let folder = folder_of(field(repo, "normalizedUrl"), name)?;
            let branch =
                bring_repo(&folder, field(repo, "branch"), field(repo, "head")).map_err(|why| (ERROR_WORKTREE_REFUSED, format!("{name}: {why}")))?;
            brought.push((folder, branch, repo.get("provisional").and_then(Value::as_bool).unwrap_or(false)));
        }
        for p in t.get("inPlace").and_then(Value::as_array).into_iter().flatten() {
            folder_of(field(p, "normalizedUrl"), field(p, "name"))?;
        }
        branches.push(brought);
    }

    let mut ids: Vec<(String, String)> = Vec::new();
    let made = (|| -> Result<Vec<Value>, WriteError> {
        let mut records = Vec::new();
        for (t, brought) in packed.iter().zip(&branches) {
            let old = field(t, "threadId").to_string();
            let id = threads::fresh_thread_id(ws)?;
            ids.push((old.clone(), id.clone()));
            let record = make_thread(ws, t, &id, &ids, folders, computer, &here)?;
            let _hold = (!brought.is_empty()).then(|| hold(&id));
            let mut record = record;
            for (folder, branch, provisional) in brought {
                record = worktrees::cut_for_move(data_root, ws, &record, folder, branch, *provisional)?;
            }
            records.push(record);
        }
        Ok(records)
    })();
    let records = match made {
        Ok(records) => records,
        Err(e) => {
            let new: Vec<String> = ids.iter().map(|(_, n)| n.clone()).collect();
            drop_imported(ws, &new);
            return Err(e);
        }
    };
    // A coordinator's land order names its sub-threads, by their ids here now.
    let mut records = records;
    for record in records.iter_mut() {
        let Some(order) = record.get("landOrder").and_then(Value::as_array).cloned() else { continue };
        let mapped: Vec<Value> =
            order.iter().filter_map(Value::as_str).map(|o| ids.iter().find(|(old, _)| old == o).map_or(o, |(_, n)| n.as_str()).into()).collect();
        let id = field(record, "id").to_string();
        if let Ok(updated) = threads::update_thread(ws, &id, |r| threads::edited(r, |m| drop(m.insert("landOrder".into(), mapped.into())))) {
            *record = updated;
        }
    }
    if let Ok(path) = package_path(data_root, move_id) {
        let _ = fs::remove_file(path);
    }
    Ok(Imported { records, ids })
}

/// Writes packed thread [t] as new thread [id]: its record (its parent's id
/// here from [ids]), its conversation with the mark naming [computer], its
/// tuning, side chats and shown files. No worktree yet.
fn make_thread(
    ws: &Path,
    t: &Value,
    id: &str,
    ids: &[(String, String)],
    folders: &[(String, String)],
    computer: &str,
    here: &str,
) -> Result<Value, WriteError> {
    use base64::Engine as _;
    let provider = field(t, "provider").to_string();
    let now = threads::dart_local_now();
    let title = threads::new_thread_title(field(t, "title"), None)?;
    let in_place: Vec<String> = t
        .get("inPlace")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| folders.iter().find(|(u, _)| u == field(p, "normalizedUrl")).map(|(_, f)| f.clone()))
        .collect();
    let parent = t.get("parentId").and_then(Value::as_str).and_then(|p| ids.iter().find(|(old, _)| old == p)).map(|(_, n)| n.clone());
    let composed = threads::edited(threads::new_record(id, &title, Some(&provider), &in_place, &now), |r| {
        if let Some(carried) = t.get("carried").and_then(Value::as_object) {
            for (key, v) in carried {
                r.insert(key.clone(), v.clone());
            }
        }
        r.insert("title".into(), title.clone().into());
        if let Some(parent) = &parent {
            r.insert("parentId".into(), parent.clone().into());
        }
        r.insert("movedFrom".into(), json!({"computer": computer, "threadId": field(t, "threadId"), "at": now}));
    });
    let record = threads::insert_record(ws, composed)?;
    let target = threads::ChatTarget { thread_id: id.to_string(), thread_dir: threads::dir_of(ws, &record), provider: provider.clone() };
    let mut lines: Vec<String> =
        crate::handoff::moved_transcript(&provider, field(t, "transcript"), computer, here).lines().map(str::to_string).collect();
    if let Some(shown) = t.get("shown").filter(|s| s.is_object()) {
        let ours = target.thread_dir.join(SHOWN_DIR);
        let mut any = false;
        for file in shown.get("files").and_then(Value::as_array).into_iter().flatten() {
            let rel = field(file, "path");
            let safe = !rel.is_empty() && rel.split('/').all(|part| !part.is_empty() && part != "." && part != "..");
            let Some(bytes) = file.get("data").and_then(Value::as_str).and_then(|d| base64::engine::general_purpose::STANDARD.decode(d).ok()) else {
                continue;
            };
            if !safe {
                continue;
            }
            let dest = ours.join(rel);
            if dest.parent().is_some_and(|p| fs::create_dir_all(p).is_ok()) && fs::write(&dest, bytes).is_ok() {
                any = true;
            }
        }
        let theirs = field(shown, "dir");
        if any && !theirs.is_empty() {
            crate::thread_fork::repoint(&mut lines, theirs, &ours.to_string_lossy());
        }
    }
    fs::create_dir_all(target.thread_dir.join("chat"))
        .and_then(|()| fs::write(target.transcript(), format!("{}\n", lines.join("\n"))))
        .map_err(|e| unreadable(format!("the thread's transcript: {e}")))?;
    if let (Some(p), Some(tuning)) = (crate::providers::get(&provider), t.get("tuning").filter(|t| t.is_object())) {
        let pick = |key: &str| tuning.get(key).and_then(Value::as_str);
        let _ = crate::providers::set_tuning(
            ws,
            id,
            p,
            pick("model"),
            pick("effort"),
            Some(tuning.get("boost").is_some_and(|b| b.as_bool() == Some(true))),
        );
    }
    if let Some(chats) = t.get("sideChats").and_then(Value::as_array).filter(|c| !c.is_empty()) {
        crate::side_chats::put_carried(ws, id, chats)?;
    }
    Ok(record)
}

/// Takes back threads [ids] a move made here and could not finish: their
/// worktrees deleted (their branches stay, as origin has them), side chats,
/// folders and records gone, as if never made.
pub fn drop_imported(ws: &Path, ids: &[String]) {
    let records = threads::read_threads(ws).unwrap_or_default();
    for record in records.iter().filter(|r| ids.iter().any(|id| id == field(r, "id"))) {
        for w in record.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
            let (folder, path) = (worktrees::folder_of(w), field(w, "path"));
            if !path.is_empty() {
                if let Err(why) = worktrees::delete_worktree_fast(&folder, path) {
                    eprintln!("cs-engine: a moved thread's worktree {path} was not deleted: {why}");
                }
            }
        }
        let id = field(record, "id");
        let _ = crate::side_chats::remove(ws, id, None);
        let dir = threads::dir_of(ws, record);
        if dir != ws {
            let _ = fs::remove_dir_all(dir);
        }
    }
    if let Err((_, why)) = threads::forget_threads(ws, ids) {
        eprintln!("cs-engine: the moved threads' records were not dropped: {why}");
    }
}

#[cfg(test)]
#[path = "thread_move_tests.rs"]
mod tests;
