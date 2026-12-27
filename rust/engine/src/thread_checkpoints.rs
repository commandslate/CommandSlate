//! Checkpoint writing for
//! the chats the engine runs: a checkpoint of every repo on the thread as a
//! turn starts and as it ends, in the same log the app keeps, so either side
//! reads the other's turns. `link_thread_turns.rs` reads it.
//!
//! `<workspaceDir>/checkpoints/<thread>.json` lists the snapshots in order,
//! each repo's checkpoint commit by its dir. A checkpoint is
//! a commit of the working tree minus ignored files
//! (written through a copy of the real index, which is never touched), its
//! first parent the index, its second HEAD, kept by a hidden ref under
//! `refs/commandslate/checkpoints/<thread>/`. Its tree holds committed and
//! uncommitted work alike, so a turn that commits still shows its changes.
//!
//! A checkpoint never stops a turn: a repo git refuses is left out.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Map, Value};

use crate::link_thread_turns::checkpoint_log;
use crate::sync::Locked;

const REF_ROOT: &str = "refs/commandslate/checkpoints";

/// So `commit-tree` works with no git user configured.
const IDENTITY: [(&str, &str); 4] = [
    ("GIT_AUTHOR_NAME", "CommandSlate"),
    ("GIT_AUTHOR_EMAIL", "checkpoints@commandslate.invalid"),
    ("GIT_COMMITTER_NAME", "CommandSlate"),
    ("GIT_COMMITTER_EMAIL", "checkpoints@commandslate.invalid"),
];

// Refs.

/// What a ref name may hold.
fn ref_safe(raw: &str) -> String {
    let cleaned: String = raw.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '-' }).collect();
    let trimmed = cleaned.trim_start_matches(['.', '-']).trim_end_matches('.');
    if trimmed.is_empty() {
        "x".into()
    } else {
        trimmed.replace("..", "-")
    }
}

pub fn ref_prefix(thread_id: &str) -> String {
    format!("{REF_ROOT}/{}", ref_safe(thread_id))
}

pub fn checkpoint_ref(thread_id: &str, name: &str) -> String {
    format!("{}/{}", ref_prefix(thread_id), ref_safe(name))
}

// Git.

pub(crate) struct Run {
    pub(crate) ok: bool,
    /// Stdout trimmed.
    pub(crate) out: String,
    /// Stdout as git wrote it, for `-z` lists.
    pub(crate) raw: String,
}

/// Never fails, a spawn failure is a refusal.
pub(crate) fn git(dir: &str, args: &[&str], env: &[(&str, &str)], stdin: Option<&str>) -> Run {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .envs(env.iter().copied())
        .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000);
    }
    let Ok(mut child) = command.spawn() else {
        return Run { ok: false, out: String::new(), raw: String::new() };
    };
    if let (Some(text), Some(mut input)) = (stdin, child.stdin.take()) {
        use std::io::Write;
        let _ = input.write_all(text.as_bytes());
    }
    match child.wait_with_output() {
        Ok(o) => {
            let raw = String::from_utf8_lossy(&o.stdout).into_owned();
            Run { ok: o.status.success(), out: raw.trim().to_string(), raw }
        }
        Err(_) => Run { ok: false, out: String::new(), raw: String::new() },
    }
}

/// One git job at a time per repo.
pub(crate) fn lane(key: &str) -> Arc<Mutex<()>> {
    static LANES: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    LANES.get_or_init(Default::default).locked().entry(key.to_string()).or_default().clone()
}

pub(crate) fn repo_root(dir: &str) -> Option<String> {
    if !Path::new(dir).is_dir() {
        return None;
    }
    let r = git(dir, &["rev-parse", "--show-toplevel"], &[], None);
    (r.ok && !r.out.is_empty()).then_some(r.out)
}

/// A folder of its own under the system's temp, gone when dropped.
pub(crate) struct Temp(pub(crate) PathBuf);

impl Temp {
    pub(crate) fn new() -> Option<Temp> {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let name = format!("cs-checkpoint-{}-{}-{:08x}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed), rand::random::<u32>());
        let dir = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&dir).ok()?;
        Some(Temp(dir))
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// A checkpoint's commit (empty when none was stored),
/// its tree, the index's tree and HEAD as it stood.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Taken {
    pub(crate) commit: String,
    pub(crate) tree: String,
    pub(crate) index_tree: String,
    pub(crate) head: Option<String>,
}

/// The working tree at [dir] as a checkpoint
/// commit kept by [reference]. None when it is not a repo or git refused.
pub fn snapshot(dir: &str, reference: &str) -> Option<String> {
    let lane = lane(dir);
    let _held = lane.locked();
    let root = repo_root(dir)?;
    take(&root, Some(reference)).map(|t| t.commit)
}

/// The tree [dir]'s working copy holds now, untracked files in, written to
/// its object store and kept under no ref: a running turn's far end.
pub fn current_tree(dir: &str) -> Option<String> {
    let lane = lane(dir);
    let _held = lane.locked();
    let root = repo_root(dir)?;
    take(&root, None).map(|t| t.tree)
}

/// Copies the real index to [to] with its mtime. Git reads an entry whose
/// stat matches as unchanged unless the entry is no older than the index
/// file, when it checks the words; a copy stamped now would pass off an
/// edit made in the second the index was written, at the size it had, as
/// no edit at all.
fn copy_index(from: &Path, to: &Path) {
    if std::fs::copy(from, to).is_err() {
        return;
    }
    if let Ok(at) = std::fs::metadata(from).and_then(|m| m.modified()) {
        let _ = std::fs::File::options().write(true).open(to).and_then(|f| f.set_modified(at));
    }
}

/// Snapshots [root], under its lane: with no [reference] only the trees
/// are written, as a preview takes them.
pub(crate) fn take(root: &str, reference: Option<&str>) -> Option<Taken> {
    let temp = Temp::new()?;
    let head = git(root, &["rev-parse", "--verify", "-q", "HEAD"], &[], None);
    let head = (head.ok && !head.out.is_empty()).then_some(head.out);
    let work = temp.0.join("work").to_string_lossy().into_owned();
    let staged = temp.0.join("staged").to_string_lossy().into_owned();
    // The real index, per worktree, copied for its stat cache.
    let index = git(root, &["rev-parse", "--git-path", "index"], &[], None);
    if index.ok && !index.out.is_empty() {
        let path = PathBuf::from(&index.out);
        let path = if path.is_absolute() { path } else { Path::new(root).join(path) };
        if path.is_file() {
            copy_index(&path, Path::new(&work));
            copy_index(&path, Path::new(&staged));
        }
    }
    // A conflicted index cannot be written as a tree; the working tree stands in.
    let staged_tree = git(root, &["write-tree"], &[("GIT_INDEX_FILE", &staged)], None);
    if !git(root, &["add", "-A", "--", "."], &[("GIT_INDEX_FILE", &work)], None).ok {
        return None;
    }
    let tree = git(root, &["write-tree"], &[("GIT_INDEX_FILE", &work)], None);
    if !tree.ok || tree.out.is_empty() {
        return None;
    }
    let index_tree = if staged_tree.ok && !staged_tree.out.is_empty() { staged_tree.out } else { tree.out.clone() };
    let Some(reference) = reference else {
        return Some(Taken { commit: String::new(), tree: tree.out, index_tree, head });
    };
    let index_commit = git(root, &["commit-tree", &index_tree, "-m", "CommandSlate checkpoint index"], &IDENTITY, None);
    if !index_commit.ok {
        return None;
    }
    let mut args = vec!["commit-tree", tree.out.as_str(), "-p", index_commit.out.as_str()];
    if let Some(head) = &head {
        args.extend(["-p", head.as_str()]);
    }
    args.extend(["-m", "CommandSlate checkpoint"]);
    let commit = git(root, &args, &IDENTITY, None);
    if !commit.ok || commit.out.is_empty() {
        return None;
    }
    if !git(root, &["update-ref", reference, &commit.out], &[], None).ok {
        return None;
    }
    Some(Taken { commit: commit.out, tree: tree.out, index_tree, head })
}

/// Deletes every checkpoint ref [thread_id] made in [dir].
fn prune_refs(dir: &str, thread_id: &str) -> usize {
    let lane = lane(dir);
    let _held = lane.locked();
    let Some(root) = repo_root(dir) else {
        return 0;
    };
    let prefix = format!("{}/", ref_prefix(thread_id));
    let listed = git(&root, &["for-each-ref", "--format=%(refname)", &prefix], &[], None);
    if !listed.ok {
        return 0;
    }
    let refs: Vec<&str> = listed.out.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    if refs.is_empty() {
        return 0;
    }
    let script: String = refs.iter().map(|r| format!("delete {r}\n")).collect();
    if git(&root, &["update-ref", "--stdin"], &[], Some(&script)).ok {
        refs.len()
    } else {
        0
    }
}

// The log.

pub(crate) fn entry(turn: &str, phase: &str, at: &str, repos: &[(String, String)]) -> Value {
    let repos: Map<String, Value> = repos.iter().map(|(dir, commit)| (dir.clone(), commit.clone().into())).collect();
    json!({"turn": turn, "phase": phase, "at": at, "repos": repos})
}

/// Whether a checkpoint entry reads.
fn readable(raw: &Value) -> bool {
    let Some(m) = raw.as_object() else {
        return false;
    };
    m.get("turn").is_some_and(Value::is_string)
        && m.get("phase").and_then(Value::as_str).is_some_and(|p| matches!(p, "start" | "end" | "mark"))
        && m.get("repos").is_some_and(Value::is_object)
}

/// The readable entries; a corrupt log is none.
pub(crate) fn load(file: &Path) -> Vec<Value> {
    std::fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.get("entries").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .into_iter()
        .filter(readable)
        .collect()
}

fn dart_indented(value: &Value) -> String {
    fn write(out: &mut String, value: &Value, depth: usize) {
        let pad = |out: &mut String, depth: usize| {
            out.push('\n');
            out.push_str(&" ".repeat(depth));
        };
        match value {
            Value::Array(items) if !items.is_empty() => {
                out.push('[');
                for (i, item) in items.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    pad(out, depth + 1);
                    write(out, item, depth + 1);
                }
                pad(out, depth);
                out.push(']');
            }
            Value::Object(fields) if !fields.is_empty() => {
                out.push('{');
                for (i, (key, item)) in fields.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    pad(out, depth + 1);
                    out.push_str(&Value::from(key.as_str()).to_string());
                    out.push_str(": ");
                    write(out, item, depth + 1);
                }
                pad(out, depth);
                out.push('}');
            }
            other => out.push_str(&other.to_string()),
        }
    }
    let mut out = String::new();
    write(&mut out, value, 0);
    out
}

/// A same-folder temp file, then a rename.
pub(crate) fn write_atomically(file: &Path, contents: &str) -> std::io::Result<()> {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = file.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp-{}-{}", file.display(), std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    {
        use std::io::Write;
        let mut out = std::fs::File::create(&tmp)?;
        out.write_all(contents.as_bytes())?;
        out.sync_all()?;
    }
    if std::fs::rename(&tmp, file).is_err() {
        if !tmp.exists() {
            return Err(std::io::Error::other("the temp file went"));
        }
        let _ = std::fs::remove_file(file);
        std::fs::rename(&tmp, file)?;
    }
    Ok(())
}

pub(crate) fn save(file: &Path, thread_id: &str, entries: Vec<Value>) {
    let text = dart_indented(&json!({"v": 1, "thread": thread_id, "entries": entries}));
    if let Err(e) = write_atomically(file, &text) {
        println!("[engine] could not save the checkpoints of {thread_id}: {e}");
    }
}

// The turns.

/// A turn the engine has open on a thread, and the repos its start took.
pub(crate) struct Open {
    pub(crate) turn: String,
    pub(crate) dirs: Vec<String>,
}

pub(crate) fn open_turns() -> &'static Mutex<HashMap<PathBuf, Open>> {
    static OPEN: OnceLock<Mutex<HashMap<PathBuf, Open>>> = OnceLock::new();
    OPEN.get_or_init(Default::default)
}

/// Beside the log, the turn the engine has open on it, so an engine that
/// went with a turn open closes it when it starts again ([close_stale]).
fn open_marker(log: &Path) -> PathBuf {
    log.with_extension("open")
}

fn write_marker(log: &Path, thread_id: &str, open: &Open) {
    let text = json!({"thread": thread_id, "turn": open.turn, "dirs": open.dirs}).to_string();
    if let Err(e) = write_atomically(&open_marker(log), &text) {
        println!("[engine] could not keep the open turn of {thread_id}: {e}");
    }
}

fn remove_marker(log: &Path) {
    let _ = std::fs::remove_file(open_marker(log));
}

/// A thread whose checkpoint log was written: (workspace dir, thread id).
pub type Changed = (PathBuf, String);

fn changes() -> &'static tokio::sync::broadcast::Sender<Changed> {
    static TX: OnceLock<tokio::sync::broadcast::Sender<Changed>> = OnceLock::new();
    TX.get_or_init(|| tokio::sync::broadcast::channel(256).0)
}

/// Every write of a checkpoint log from here on (a turn's start or end, a
/// prune), for the `turnsChanged` notice.
pub fn subscribe() -> tokio::sync::broadcast::Receiver<Changed> {
    changes().subscribe()
}

fn changed(workspace_dir: &Path, thread_id: &str) {
    let _ = changes().send((workspace_dir.to_path_buf(), thread_id.to_string()));
}

/// Every repo's checkpoint for [turn]'s [phase], appended to the
/// log unless none was taken.
pub(crate) fn record(workspace_dir: &Path, thread_id: &str, turn: &str, phase: &str, dirs: &[String]) -> Option<Value> {
    let name = format!("{turn}-{phase}");
    let reference = checkpoint_ref(thread_id, &name);
    let mut seen = HashSet::new();
    let taken: Vec<(String, String)> = dirs
        .iter()
        .filter(|d| !d.trim().is_empty() && seen.insert(d.as_str()))
        .filter_map(|dir| Some((dir.clone(), snapshot(dir, &reference)?)))
        .collect();
    if taken.is_empty() {
        return None;
    }
    let file = checkpoint_log(workspace_dir, thread_id);
    let lane = lane(&file.to_string_lossy());
    let _held = lane.locked();
    // Read again under the lane: the app may have written since.
    let mut entries = load(&file);
    let made = entry(turn, phase, &crate::threads::dart_utc_now(), &taken);
    entries.push(made.clone());
    save(&file, thread_id, entries);
    drop(_held);
    changed(workspace_dir, thread_id);
    Some(made)
}

/// Snapshots [dirs] as [turn] starts; called before the turn
/// is sent. A turn still open on the thread is one span with this one, as
/// the app keeps a second start before an end.
pub fn turn_started(workspace_dir: &Path, thread_id: &str, turn: &str, dirs: Vec<String>) {
    let key = checkpoint_log(workspace_dir, thread_id);
    let open = Open { turn: turn.to_string(), dirs: dirs.clone() };
    write_marker(&key, thread_id, &open);
    open_turns().locked().insert(key, open);
    record(workspace_dir, thread_id, turn, "start", &dirs);
}

/// How the id of a turn the agent woke for on its own begins.
pub const WOKE: &str = "wake-";

/// A turn the agent started on its own, with no operator message: Claude
/// Code wakes when a background task it started finishes, and works on.
/// Checkpointed in the repos the log last took, so what it changes gets a
/// span of its own; nothing when a turn is open or the log names no repo.
pub fn turn_woke(workspace_dir: &Path, thread_id: &str) -> bool {
    if turn_open(workspace_dir, thread_id) {
        return false;
    }
    let last = load(&checkpoint_log(workspace_dir, thread_id)).pop();
    let dirs: Vec<String> =
        last.as_ref().and_then(|e| e.get("repos")).and_then(Value::as_object).map(|repos| repos.keys().cloned().collect()).unwrap_or_default();
    if dirs.is_empty() {
        return false;
    }
    turn_started(workspace_dir, thread_id, &format!("{WOKE}{}", new_turn_id()), dirs);
    true
}

/// `turnEnded`: snapshots the open turn's repos as it ends, failed and
/// stopped turns too; its id, or None when no turn was open.
pub fn turn_ended(workspace_dir: &Path, thread_id: &str) -> Option<String> {
    let key = checkpoint_log(workspace_dir, thread_id);
    let open = open_turns().locked().remove(&key)?;
    record(workspace_dir, thread_id, &open.turn, "end", &open.dirs);
    remove_marker(&key);
    Some(open.turn)
}

/// The turns a previous engine left open in [workspace_dir]: its chats went
/// with it, so each is ended now on the tree as it stands. A turn this
/// engine has open is left alone. The thread ids closed.
pub fn close_stale(workspace_dir: &Path) -> Vec<String> {
    let Ok(listed) = std::fs::read_dir(workspace_dir.join("checkpoints")) else {
        return Vec::new();
    };
    let mut closed = Vec::new();
    for marker in listed.flatten().map(|e| e.path()) {
        if marker.extension().and_then(|e| e.to_str()) != Some("open") {
            continue;
        }
        let Some(open) = std::fs::read_to_string(&marker).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            let _ = std::fs::remove_file(&marker);
            continue;
        };
        let text = |key: &str| open.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (thread, turn) = (text("thread"), text("turn"));
        let log = checkpoint_log(workspace_dir, &thread);
        if thread.is_empty() || open_marker(&log) != marker {
            let _ = std::fs::remove_file(&marker);
            continue;
        }
        if open_turns().locked().contains_key(&log) {
            continue;
        }
        let dirs: Vec<String> =
            open.get("dirs").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        // Only a log whose last entry is still that turn's start is ended.
        let last = load(&log).pop();
        let dangling = last
            .as_ref()
            .is_some_and(|e| e.get("phase").and_then(Value::as_str) == Some("start") && e.get("turn").and_then(Value::as_str) == Some(turn.as_str()));
        if dangling {
            record(workspace_dir, &thread, &turn, "end", &dirs);
            closed.push(thread);
        }
        let _ = std::fs::remove_file(&marker);
    }
    closed
}

/// Whether the engine has a turn open on [thread_id].
pub fn turn_open(workspace_dir: &Path, thread_id: &str) -> bool {
    open_turns().locked().contains_key(&checkpoint_log(workspace_dir, thread_id))
}

/// Deletes every checkpoint ref the thread made,
/// in the repos its log names and [extra_dirs], then the log.
pub fn prune(workspace_dir: &Path, thread_id: &str, extra_dirs: &[String]) {
    let file = checkpoint_log(workspace_dir, thread_id);
    open_turns().locked().remove(&file);
    remove_marker(&file);
    let mut dirs: Vec<String> = Vec::new();
    for e in load(&file) {
        if let Some(repos) = e.get("repos").and_then(Value::as_object) {
            dirs.extend(repos.keys().cloned());
        }
    }
    dirs.extend(extra_dirs.iter().cloned());
    let mut seen = HashSet::new();
    for dir in dirs.iter().filter(|d| seen.insert(d.as_str())) {
        prune_refs(dir, thread_id);
    }
    let lane = lane(&file.to_string_lossy());
    let _held = lane.locked();
    if file.exists() {
        if let Err(e) = std::fs::remove_file(&file) {
            println!("[engine] could not delete the checkpoints of {thread_id}: {e}");
        }
    }
    drop(_held);
    changed(workspace_dir, thread_id);
}

// Which chats, and where.

fn record_of(workspace_dir: &Path, thread_id: &str) -> Option<Value> {
    crate::threads::read_threads(workspace_dir).ok()?.into_iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
}

/// Each folder's worktree on the record,
/// else the folder as the workspace spells it. Every repo, read-only ones
/// too.
pub fn repo_dirs(record: &Value, workspace_folders: &[String]) -> Vec<String> {
    let worktrees = record.get("worktrees").and_then(Value::as_array).cloned().unwrap_or_default();
    let field = |w: &Value, key: &str| w.get(key).and_then(Value::as_str).map(str::to_string);
    let mut seen = HashSet::new();
    record
        .get("folders")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|folder| {
            let want = crate::worktrees::normalize_folder(folder);
            // A record's folders are lowercased keys; a worktree's folder keeps the on-disk spelling.
            let worktree = worktrees
                .iter()
                .find(|w| field(w, "folder").is_some_and(|f| crate::worktrees::normalize_folder(&f) == want))
                .and_then(|w| field(w, "path"));
            worktree.unwrap_or_else(|| {
                workspace_folders.iter().find(|f| crate::worktrees::normalize_folder(f) == want).cloned().unwrap_or_else(|| want.clone())
            })
        })
        .filter(|dir| !dir.trim().is_empty() && seen.insert(dir.clone()))
        .collect()
}

/// The repos to checkpoint for [thread_id]'s chat, or None when the thread
/// is gone.
pub fn thread_repo_dirs(data_root: &Path, workspace_dir: &Path, thread_id: &str) -> Option<Vec<String>> {
    let record = record_of(workspace_dir, thread_id)?;
    let folders = crate::workspaces::folders(data_root, workspace_dir);
    Some(repo_dirs(&record, &folders))
}

/// Every dir [thread_id]'s record can have checkpointed, for [prune] when
/// it closes: its folders as the workspace spells them, and its worktrees.
pub fn prune_dirs(record: &Value, workspace_folders: &[String]) -> Vec<String> {
    let mut dirs = repo_dirs(&json!({"folders": record.get("folders").cloned().unwrap_or_default()}), workspace_folders);
    for w in record.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
        if let Some(path) = w.get("path").and_then(Value::as_str) {
            dirs.push(path.to_string());
        }
    }
    dirs
}

/// The id a turn is checkpointed under: the operator message's, which its
/// transcript record carries, else a board turn's own (`board-<uuid>`).
pub fn turn_id_of(record: &str) -> String {
    serde_json::from_str::<Value>(record)
        .ok()
        .and_then(|r| r.get("id").and_then(Value::as_str).map(str::to_string))
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| format!("board-{}", new_turn_id()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::link_thread_turns::{completed_turns, TurnSpan};

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-checkpoints-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(["-c", "user.name=T", "-c", "user.email=t@example.com"]).args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo(dir: &Path) -> String {
        std::fs::create_dir_all(dir).unwrap();
        sh(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.join(".gitignore"), "ignored.txt\n").unwrap();
        sh(dir, &["add", "-A"]);
        sh(dir, &["commit", "-q", "-m", "first"]);
        dir.to_string_lossy().into_owned()
    }

    /// The files a span changed in [dir], as `turns` counts them.
    fn changed(dir: &str, from: &str, to: &str) -> Vec<String> {
        sh(Path::new(dir), &["diff", "--name-only", from, to]).lines().map(str::to_string).collect()
    }

    #[test]
    fn ref_names_are_made_safe_as_the_app_makes_them() {
        assert_eq!(checkpoint_ref("t-1", "abc-start"), "refs/commandslate/checkpoints/t-1/abc-start");
        assert_eq!(ref_safe("a/b c"), "a-b-c");
        assert_eq!(ref_safe("..x..y."), "x-y");
        assert_eq!(ref_safe("-."), "x");
        assert_eq!(turn_id_of(r#"{"kind":"turn","id":"u-1"}"#), "u-1");
        assert!(turn_id_of(r#"{"kind":"turn"}"#).starts_with("board-"));
    }

    #[test]
    fn a_running_turn_reads_to_the_working_tree_and_closes_into_the_same_turn() {
        use crate::link_thread_turns::{find_turn, running_turn};
        let ws = scratch("running");
        let app = repo(&ws.join("app"));
        let thread = "t-1";
        assert!(running_turn(&ws, thread).is_none());

        // A start whose end never came (the engine went away) leads the span.
        turn_started(&ws, thread, "u-lost", vec![app.clone()]);
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        open_turns().locked().remove(&checkpoint_log(&ws, thread));
        turn_started(&ws, thread, "u-now", vec![app.clone()]);
        std::fs::write(Path::new(&app).join("new.txt"), "new\n").unwrap();

        assert!(completed_turns(&ws, thread).is_empty());
        let running = running_turn(&ws, thread).unwrap();
        assert_eq!(running.turns, ["u-lost", "u-now"]);
        assert_eq!(running.id(), "u-now");
        let (dir, from, to) = &running.repos[0];
        assert_eq!(changed(dir, from, to), ["a.txt", "new.txt"]);
        // Only asked for live is it found by id.
        assert!(find_turn(&ws, thread, "u-now", false).is_none());
        assert!(find_turn(&ws, thread, "u-now", true).is_some());

        // Its end is the completed turn of the same id, over the same files.
        turn_ended(&ws, thread);
        assert!(running_turn(&ws, thread).is_none());
        let done = find_turn(&ws, thread, "u-now", false).unwrap();
        let (dir, from, to) = &done.repos[0];
        assert_eq!(changed(dir, from, to), ["a.txt", "new.txt"]);
    }

    #[test]
    fn turns_that_edit_commit_or_change_nothing_across_two_repos() {
        let ws = scratch("turns");
        let (app, api) = (repo(&ws.join("app")), repo(&ws.join("api")));
        let dirs = || vec![app.clone(), api.clone()];
        let thread = "t-1";

        // 1. An uncommitted edit in app, a new file and an ignored one in api.
        turn_started(&ws, thread, "u-edit", dirs());
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        std::fs::write(Path::new(&api).join("new.txt"), "new\n").unwrap();
        std::fs::write(Path::new(&api).join("ignored.txt"), "no\n").unwrap();
        turn_ended(&ws, thread);

        // 2. The agent commits in api; the real index is left alone in app.
        turn_started(&ws, thread, "u-commit", dirs());
        std::fs::write(Path::new(&api).join("a.txt"), "three\n").unwrap();
        sh(Path::new(&api), &["add", "-A"]);
        sh(Path::new(&api), &["commit", "-q", "-m", "agent"]);
        turn_ended(&ws, thread);

        // 3. Nothing.
        turn_started(&ws, thread, "u-none", dirs());
        turn_ended(&ws, thread);

        // An end with no turn open is no entry.
        assert_eq!(turn_ended(&ws, thread), None);

        let spans = completed_turns(&ws, thread);
        let ids: Vec<&str> = spans.iter().map(TurnSpan::id).collect();
        assert_eq!(ids, ["u-edit", "u-commit", "u-none"]);
        let files = |span: &TurnSpan, dir: &str| {
            let (_, from, to) = span.repos.iter().find(|(d, _, _)| d == dir).unwrap();
            changed(dir, from, to)
        };
        assert_eq!(files(&spans[0], &app), ["a.txt"]);
        assert_eq!(files(&spans[0], &api), ["new.txt"]);
        assert_eq!(files(&spans[1], &app), Vec::<String>::new());
        assert_eq!(files(&spans[1], &api), ["a.txt"]);
        assert!(spans[2].repos.iter().all(|(dir, from, to)| changed(dir, from, to).is_empty()));

        // The real index and HEAD are the agent's: app's edit is still unstaged.
        assert_eq!(sh(Path::new(&app), &["status", "--porcelain"]), "M a.txt");
        // A checkpoint's parents are the index and HEAD.
        let (_, _, to) = &spans[1].repos.iter().find(|(d, _, _)| d == &api).unwrap();
        let parents = sh(Path::new(&api), &["show", "-s", "--format=%P", to]);
        assert_eq!(parents.split(' ').nth(1), Some(sh(Path::new(&api), &["rev-parse", "HEAD"]).as_str()));
        let refs = sh(Path::new(&api), &["for-each-ref", "--format=%(refname)", "refs/commandslate/checkpoints/t-1/"]);
        assert!(refs.lines().any(|r| r == "refs/commandslate/checkpoints/t-1/u-commit-end"), "{refs}");

        prune(&ws, thread, &[]);
        assert!(!checkpoint_log(&ws, thread).exists());
        assert_eq!(sh(Path::new(&api), &["for-each-ref", "refs/commandslate/checkpoints/"]), "");
        assert_eq!(sh(Path::new(&app), &["for-each-ref", "refs/commandslate/checkpoints/"]), "");
    }

    #[test]
    fn an_open_turn_reads_live_against_the_working_tree_and_closes_into_a_completed_one() {
        use crate::link_thread_turns::{find_turn, turns_and_running};
        let turns_with_live = |ws: &Path, thread: &str| {
            let (mut spans, running) = turns_and_running(ws, thread, true);
            spans.extend(running);
            spans
        };
        let ws = scratch("live");
        let app = repo(&ws.join("app"));
        let thread = "t-live";
        let mut news = subscribe();
        turn_started(&ws, thread, "u-1", vec![app.clone()]);
        // An edit, a new file and an ignored one, none committed or staged.
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        std::fs::write(Path::new(&app).join("new.txt"), "new\n").unwrap();
        std::fs::write(Path::new(&app).join("ignored.txt"), "no\n").unwrap();
        assert!(completed_turns(&ws, thread).is_empty());
        let spans = turns_with_live(&ws, thread);
        assert_eq!(spans.len(), 1);
        let live = &spans[0];
        assert!(live.live);
        assert_eq!((live.id(), live.ended_at), ("u-1", 0));
        let (dir, from, to) = &live.repos[0];
        assert_eq!(changed(dir, from, to), ["a.txt", "new.txt"]);
        assert!(find_turn(&ws, thread, "u-1", true).is_some_and(|s| s.live));
        assert!(find_turn(&ws, thread, "u-1", false).is_none());
        // The real index is untouched.
        assert_eq!(sh(Path::new(&app), &["status", "--porcelain"]), "M a.txt\n?? new.txt");
        turn_ended(&ws, thread);
        let spans = turns_with_live(&ws, thread);
        assert_eq!(spans.len(), 1);
        assert!(!spans[0].live && spans[0].ended_at > 0);
        // A start nobody has open (a chat that went) is no live turn.
        let log = checkpoint_log(&ws, thread);
        let mut entries = load(&log);
        entries.push(entry("u-2", "start", &crate::threads::dart_utc_now(), &[(app.clone(), from.to_string())]));
        save(&log, thread, entries);
        assert_eq!(turns_with_live(&ws, thread).len(), 1);
        assert!(find_turn(&ws, thread, "u-2", true).is_none());
        // The start and the end were each told.
        let told: Vec<Changed> = std::iter::from_fn(|| news.try_recv().ok()).filter(|(_, t)| t == thread).collect();
        assert_eq!(told.len(), 2);
        assert_eq!(told[0].0, ws);
    }

    #[test]
    fn a_clients_turns_read_leads_with_the_live_turn_lists_failed_repos_and_patches_it() {
        let ws = scratch("frame");
        let (app, api) = (repo(&ws.join("app")), repo(&ws.join("api")));
        let thread = "t-frame";
        crate::threads::seed_threads(&ws, &json!([{"id": thread, "dir": "threads/t-frame", "folders": [app, api]}]).to_string());
        let work = crate::link_thread_work::ThreadWork {
            workspace_dir: Box::new({
                let ws = ws.clone();
                move || Some(ws.clone())
            }),
            record: None,
        };
        // A completed turn whose api end git did not take.
        turn_started(&ws, thread, "u-1", vec![app.clone(), api.clone()]);
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        let log = checkpoint_log(&ws, thread);
        let ended = open_turns().locked().remove(&log).unwrap();
        record(&ws, thread, &ended.turn, "end", std::slice::from_ref(&app));
        remove_marker(&log);
        // The live turn: a new file in api so far.
        turn_started(&ws, thread, "u-2", vec![app.clone(), api.clone()]);
        std::fs::write(Path::new(&api).join("new.txt"), "new\n").unwrap();

        let frame = work.turns("", thread, true);
        let turns = frame["turns"].as_array().unwrap();
        assert_eq!(turns.len(), 2, "{frame}");
        assert_eq!(turns[0]["id"], "u-2");
        assert_eq!(turns[0]["live"], true);
        assert_eq!(turns[0]["number"], 2);
        assert_eq!(turns[0]["endedAt"], 0);
        assert_eq!(turns[0]["repos"], json!([{"name": "api", "files": 1, "added": 1, "removed": 0}]));
        assert_eq!(turns[1]["id"], "u-1");
        assert!(turns[1].get("live").is_none());
        assert_eq!(
            turns[1]["repos"],
            json!([
                {"name": "app", "files": 1, "added": 1, "removed": 1},
                {"name": "api", "files": 0, "added": 0, "removed": 0, "failed": true},
            ])
        );
        // A read that is not live: no live turn, no failed repo.
        let phone = work.turns(&new_turn_id(), thread, false);
        assert_eq!(phone["turns"].as_array().unwrap().len(), 1);
        assert_eq!(phone["turns"][0]["repos"].as_array().unwrap().len(), 1);

        // The live turn's patch and revert work on the working tree.
        let (patch, _) = crate::turn_changes::patch(&ws, thread, "u-2", "api", None, None, false).unwrap();
        assert!(patch.contains("b/new.txt") && patch.contains("+new"), "{patch}");
        assert!(crate::turn_changes::patch(&ws, thread, "u-1", "api", None, None, false).is_err());
        crate::turn_changes::revert_file(&ws, thread, "u-2", "api", "new.txt").unwrap();
        assert!(!Path::new(&api).join("new.txt").exists());
        // Back to no change: the live turn is not listed.
        let turns = work.turns("", thread, true)["turns"].as_array().unwrap().clone();
        assert_eq!(turns.len(), 1);
        assert_eq!(turns[0]["id"], "u-1");
        turn_ended(&ws, thread);
    }

    #[test]
    fn a_repo_one_checkpoint_left_out_reads_as_failed() {
        let ws = scratch("failed");
        let thread = "t-failed";
        let log = checkpoint_log(&ws, thread);
        let at = crate::threads::dart_utc_now();
        let start = [("/work/app".to_string(), "a1".to_string()), ("/work/api".to_string(), "b1".to_string())];
        let end = [("/work/app".to_string(), "a2".to_string()), ("/work/web".to_string(), "c2".to_string())];
        save(&log, thread, vec![entry("u-1", "start", &at, &start), entry("u-1", "end", &at, &end)]);
        let spans = completed_turns(&ws, thread);
        let repos: Vec<(&str, bool)> = spans[0].repos.iter().map(|(d, f, t)| (d.as_str(), TurnSpan::readable(f, t))).collect();
        assert_eq!(repos, [("/work/app", true), ("/work/api", false), ("/work/web", false)]);
    }

    #[test]
    fn a_turn_a_previous_engine_left_open_is_ended_when_the_engine_starts() {
        let ws = scratch("stale");
        let app = repo(&ws.join("app"));
        let thread = "t-stale";
        turn_started(&ws, thread, "u-1", vec![app.clone()]);
        let log = checkpoint_log(&ws, thread);
        assert!(open_marker(&log).exists());
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        // While this engine has it open, it stays open.
        assert!(close_stale(&ws).is_empty());
        // The engine went: its memory of the turn with it.
        open_turns().locked().remove(&log);
        assert_eq!(close_stale(&ws), [thread]);
        assert!(!open_marker(&log).exists());
        let spans = completed_turns(&ws, thread);
        assert_eq!(spans.len(), 1);
        let (dir, from, to) = &spans[0].repos[0];
        assert_eq!(changed(dir, from, to), ["a.txt"]);
        // A turn ended as usual leaves no marker; a second sweep ends nothing.
        turn_started(&ws, thread, "u-2", vec![app.clone()]);
        turn_ended(&ws, thread);
        assert!(!open_marker(&log).exists());
        assert!(close_stale(&ws).is_empty());
        assert_eq!(completed_turns(&ws, thread).len(), 2);
    }

    #[test]
    fn an_edit_that_keeps_the_size_and_stat_of_what_the_index_holds_is_still_seen() {
        let ws = scratch("racy");
        let dir = ws.join("app");
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]);
        // What ctime says is left out, so only the size and mtime tell the edit apart.
        sh(&dir, &["config", "core.trustctime", "false"]);
        let then = std::time::SystemTime::now() - std::time::Duration::from_secs(30);
        let stamp = |path: &Path| std::fs::File::options().write(true).open(path).unwrap().set_modified(then).unwrap();
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        stamp(&dir.join("a.txt"));
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-q", "-m", "first"]);
        // The index is no newer than its entry, so git checks a.txt's words, as it does
        // for an edit in the second the index was written.
        stamp(&dir.join(".git").join("index"));
        std::fs::write(dir.join("a.txt"), "two\n").unwrap();
        stamp(&dir.join("a.txt"));

        let app = dir.to_string_lossy().into_owned();
        let tree = current_tree(&app).unwrap();

        assert_eq!(sh(&dir, &["diff", "--name-only", "HEAD", &tree]), "a.txt");
        assert_eq!(sh(&dir, &["status", "--porcelain"]), "M a.txt");
    }

    #[test]
    fn a_folder_that_is_no_repo_is_left_out_and_none_writes_nothing() {
        let ws = scratch("none");
        let plain = ws.join("plain");
        std::fs::create_dir_all(&plain).unwrap();
        turn_started(&ws, "t-1", "u-1", vec![plain.to_string_lossy().into_owned()]);
        turn_ended(&ws, "t-1");
        assert!(!checkpoint_log(&ws, "t-1").exists());
    }

    #[test]
    fn the_repos_are_each_folders_worktree_else_the_folder() {
        let record = json!({
            "id": "t-1",
            "folders": ["/src/app", "/src/api", "/src/app"],
            "worktrees": [{"folder": "/src/app", "path": "/wt/app-1", "branch": "b"}],
        });
        let folders = vec!["/src/API".to_string()];
        assert_eq!(repo_dirs(&record, &folders), ["/wt/app-1", "/src/API"]);
        assert_eq!(prune_dirs(&record, &folders), ["/src/app", "/src/API", "/wt/app-1"]);
    }

    #[test]
    fn a_worktree_spelt_as_on_disk_is_found_from_the_lowercased_folder() {
        let record = json!({
            "id": "t-1",
            "folders": ["/users/me/developer/app"],
            "worktrees": [{"folder": "/Users/me/Developer/app", "path": "/Users/me/.cs/wt/app-1", "branch": "b"}],
        });
        let folders = vec!["/Users/me/Developer/app".to_string()];
        assert_eq!(repo_dirs(&record, &folders), ["/Users/me/.cs/wt/app-1"]);
    }

    #[test]
    fn a_thread_chats_ending_closes_its_turn_even_when_the_process_dies() {
        use crate::thread_chat::{Conversation, Recorder};
        let ws = scratch("recorder");
        let app = repo(&ws.join("app"));
        let target = crate::threads::ChatTarget { thread_id: "t-1".into(), thread_dir: ws.join("threads").join("t-1"), provider: "claude".into() };
        let wait_for = |n: usize| {
            for _ in 0..200 {
                if completed_turns(&ws, "t-1").len() == n {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            panic!("no end checkpoint");
        };
        let recorder = Recorder::start(ws.clone(), target.clone(), "p1".into(), Conversation::Thread);
        turn_started(&ws, "t-1", "u-1", vec![app.clone()]);
        recorder.turn_started(None);
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        recorder.line(1, br#"{"type":"result","subtype":"success","session_id":"s"}"#);
        wait_for(1);
        // A turn whose process went before it ended closes too.
        turn_started(&ws, "t-1", "u-2", vec![app.clone()]);
        recorder.turn_started(None);
        recorder.exited(1);
        wait_for(2);
        assert!(!turn_open(&ws, "t-1"));
        // A session forgotten mid-turn, its recorder dropped, closes it too.
        let forgotten = Recorder::start(ws.clone(), target.clone(), "p3".into(), Conversation::Thread);
        turn_started(&ws, "t-1", "u-2b", vec![app.clone()]);
        forgotten.turn_started(None);
        drop(forgotten);
        wait_for(3);
        assert!(!turn_open(&ws, "t-1"));

        // A turn the agent wakes for on its own, with no operator message, is a span too.
        std::fs::write(Path::new(&app).join("a.txt"), "three\n").unwrap();
        recorder.line(2, br#"{"type":"system","subtype":"init","session_id":"s"}"#);
        for _ in 0..200 {
            if turn_open(&ws, "t-1") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(turn_open(&ws, "t-1"), "the wake opens a turn");
        std::fs::write(Path::new(&app).join("a.txt"), "four\n").unwrap();
        recorder.line(3, br#"{"type":"result","subtype":"success","session_id":"s"}"#);
        // It carries on the turn before it: still three turns, the last now ending with the wake.
        let mut turns = Vec::new();
        for _ in 0..200 {
            turns = completed_turns(&ws, "t-1");
            if turns.last().is_some_and(|t| t.id().starts_with(WOKE)) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(!turn_open(&ws, "t-1"));
        assert_eq!(
            turns.iter().map(|t| t.turns.clone()).collect::<Vec<_>>().len(),
            3,
            "{:?}",
            turns.iter().map(|t| t.turns.clone()).collect::<Vec<_>>()
        );
        assert_eq!(turns[2].turns.len(), 2, "u-2b and the wake are one span");
        assert!(turns[2].id().starts_with(WOKE));

        // A teammate's chat never closes a thread's turn.
        let teammate = Recorder::start(ws.clone(), target, "p2".into(), Conversation::Teammate("m".into()));
        turn_started(&ws, "t-1", "u-3", vec![app]);
        teammate.turn_started(None);
        teammate.line(1, br#"{"type":"result","subtype":"success","session_id":"s"}"#);
        drop(teammate);
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(turn_open(&ws, "t-1"));
    }
}

/// A v4 uuid.
pub fn new_turn_id() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}
