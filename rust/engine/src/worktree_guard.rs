//! The guards around git's own worktree bookkeeping, so that cutting,
//! moving and deleting worktrees never costs work that is not theirs:
//!
//! - one worktree change at a time per repo ([RepoTurn]), so two threads
//!   cut at once cannot pick the same branch or path, nor trip over each
//!   other's `config.lock`;
//! - a git call retried while another git process holds a lock file
//!   ([git_retrying]), the one failure that is only a matter of waiting;
//! - a worktree locked by git while it is being set up ([Preparing]), so a
//!   `git worktree prune` anywhere cannot drop it and a delete leaves it be;
//! - a delete that drops only its own worktree's entry under
//!   `.git/worktrees` ([forget_entry]), never a repo-wide prune, which would
//!   also drop every other worktree whose folder is away for now (an
//!   unplugged drive, a folder being moved);
//! - the folders a delete could not finish, swept again later
//!   ([sweep_pending]).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

use crate::worktrees::{git, normalize_folder, Run};

/// The reason a worktree CommandSlate is still setting up is locked with.
pub const PREPARING_REASON: &str = "CommandSlate is preparing this worktree";

/// The file, in the repo's common git dir, naming the folders a delete
/// could not remove yet.
pub const PENDING_SWEEP_FILE: &str = "commandslate-pending-sweep.txt";

/// The waits before each retry of a git call that met a held lock file.
const CONTENTION_RETRY: [Duration; 4] =
    [Duration::from_millis(50), Duration::from_millis(150), Duration::from_millis(400), Duration::from_millis(1000)];

/// The repo's common git dir, absolute: where `worktrees/`, `config` and the
/// refs live, shared by every worktree of it. None when git cannot say.
pub fn common_dir(dir: &str) -> Option<PathBuf> {
    let run = git(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"], None);
    let out = if run.ok && !run.out().is_empty() {
        run.out().to_string()
    } else {
        // Older git: the path may be relative to [dir].
        let run = git(dir, &["rev-parse", "--git-common-dir"], None);
        if !run.ok || run.out().is_empty() {
            return None;
        }
        run.out().to_string()
    };
    let path = PathBuf::from(&out);
    let path = if path.is_absolute() { path } else { Path::new(dir).join(path) };
    Some(fs::canonicalize(&path).unwrap_or(path))
}

/// The repo [dir] belongs to as one key: its common git dir, else the folder.
fn repo_key(dir: &str) -> String {
    common_dir(dir).map_or_else(|| normalize_folder(dir), |p| normalize_folder(&p.to_string_lossy()))
}

fn turns() -> &'static (Mutex<HashSet<String>>, Condvar) {
    static TURNS: OnceLock<(Mutex<HashSet<String>>, Condvar)> = OnceLock::new();
    TURNS.get_or_init(|| (Mutex::new(HashSet::new()), Condvar::new()))
}

/// A repo's turn at changing its worktrees: held, no other cut, move or
/// delete of a worktree of the same repo runs in this engine. Given up on drop.
pub struct RepoTurn {
    key: String,
}

impl RepoTurn {
    /// Waits for the turn of the repo [dir] belongs to (any of its checkouts).
    pub fn take(dir: &str) -> RepoTurn {
        let key = repo_key(dir);
        let (held, freed) = turns();
        let mut held = held.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        while held.contains(&key) {
            held = freed.wait(held).unwrap_or_else(std::sync::PoisonError::into_inner);
        }
        held.insert(key.clone());
        RepoTurn { key }
    }
}

impl Drop for RepoTurn {
    fn drop(&mut self) {
        let (held, freed) = turns();
        held.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&self.key);
        freed.notify_all();
    }
}

/// Whether git failed only because another git process held a lock file,
/// which passes. A ref that moved under a compare-and-swap is not this.
pub fn contended(stderr: &str) -> bool {
    stderr.lines().any(|line| {
        let l = line.to_ascii_lowercase();
        (l.contains(".lock") && l.contains("file exists")) || l.contains("could not lock config file")
    })
}

/// git in [dir], run again after a pause while it fails on a held lock file.
pub(crate) fn git_retrying(dir: &str, args: &[&str]) -> Run {
    let mut run = git(dir, args, None);
    for pause in CONTENTION_RETRY {
        if run.ok || !contended(&run.stderr) {
            break;
        }
        std::thread::sleep(pause);
        run = git(dir, args, None);
    }
    run
}

// The worktrees this engine is setting up now.

fn preparing() -> &'static Mutex<HashSet<String>> {
    static PREPARING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    PREPARING.get_or_init(|| Mutex::new(HashSet::new()))
}

/// [path] with its links resolved as git records it, through the nearest
/// parent that exists when the folder itself is gone (`/var` is a link on macOS).
fn real_key(path: &str) -> String {
    let p = Path::new(path);
    let real = fs::canonicalize(p).ok().or_else(|| {
        let mut tail = Vec::new();
        let mut at = p;
        while let Some(parent) = at.parent() {
            tail.push(at.file_name()?.to_os_string());
            if let Ok(real) = fs::canonicalize(parent) {
                return Some(tail.iter().rev().fold(real, |acc, part| acc.join(part)));
            }
            at = parent;
        }
        None
    });
    normalize_folder(&real.map_or_else(|| path.to_string(), |p| p.to_string_lossy().into_owned()))
}

/// Whether this engine is setting up the worktree at [path] right now.
pub fn is_preparing(path: &str) -> bool {
    let set = preparing().lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    set.contains(&real_key(path)) || set.contains(&normalize_folder(path))
}

/// A worktree being set up: git holds it locked with [PREPARING_REASON]
/// until this is dropped, which unlocks it. One left locked by an engine
/// that stopped half way reads as abandoned ([LockState::Abandoned]).
pub struct Preparing {
    repo: String,
    path: String,
}

impl Preparing {
    /// Notes [path] as being set up before git makes it, so a listing in
    /// between reads its lock as this engine's.
    pub fn begin(repo: &str, path: &str) -> Preparing {
        preparing().lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(normalize_folder(path));
        Preparing { repo: repo.to_string(), path: path.to_string() }
    }

    /// Once git has made it: its real path noted too.
    pub fn made(&self) {
        preparing().lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(real_key(&self.path));
    }

    /// Gives the lock up without unlocking: for a worktree that was never made.
    pub fn abandon(self) {
        self.forget();
        std::mem::forget(self);
    }

    fn forget(&self) {
        let mut set = preparing().lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        set.remove(&normalize_folder(&self.path));
        set.remove(&real_key(&self.path));
    }
}

impl Drop for Preparing {
    fn drop(&mut self) {
        // Only the lock this engine took: an operator's own lock stays. No
        // repo turn: a caller may drop this while holding one.
        if lock_reason(&self.repo, &self.path).is_some_and(|r| r == PREPARING_REASON) {
            let _ = git_retrying(&self.repo, &["worktree", "unlock", &self.path]);
        }
        self.forget();
    }
}

/// How a listed worktree is locked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LockState {
    Unlocked,
    /// This engine is setting it up now.
    Preparing,
    /// Locked as being set up by an engine that is no longer at it: a crash
    /// or a stop half way. Safe to unlock.
    Abandoned,
    /// Locked by someone else (the operator, another tool), with the reason given.
    Foreign(String),
}

impl LockState {
    /// The `kept` code a delete refuses this lock with, if any.
    pub fn kept(&self) -> Option<&'static str> {
        match self {
            LockState::Unlocked | LockState::Abandoned => None,
            LockState::Preparing => Some("preparing"),
            LockState::Foreign(_) => Some("locked"),
        }
    }
}

/// The admin entry under `<common>/worktrees/` whose `gitdir` points at the
/// worktree at [path] (which need not exist any more).
pub fn admin_entry(repo: &str, path: &str) -> Option<PathBuf> {
    // A worktree still there names its own entry.
    if Path::new(path).join(".git").is_file() {
        let run = git(path, &["rev-parse", "--path-format=absolute", "--git-dir"], None);
        if run.ok && !run.out().is_empty() {
            let dir = PathBuf::from(run.out());
            if is_entry_of(repo, &dir) {
                return Some(dir);
            }
        }
    }
    let worktrees = common_dir(repo)?.join("worktrees");
    let want = [normalize_folder(path), real_key(path)];
    fs::read_dir(worktrees).ok()?.flatten().map(|e| e.path()).find(|entry| {
        let Ok(text) = fs::read_to_string(entry.join("gitdir")) else { return false };
        let gitdir = text.trim();
        let checkout = gitdir.strip_suffix("/.git").or_else(|| gitdir.strip_suffix("\\.git")).unwrap_or(gitdir);
        let checkout = if Path::new(checkout).is_absolute() {
            checkout.to_string()
        } else {
            // worktree.useRelativePaths: relative to the entry.
            entry.join(checkout).to_string_lossy().into_owned()
        };
        want.contains(&normalize_folder(&checkout)) || want.contains(&real_key(&checkout))
    })
}

/// Whether [dir] is an entry directly under [repo]'s `<common>/worktrees/`.
fn is_entry_of(repo: &str, dir: &Path) -> bool {
    let Some(common) = common_dir(repo) else { return false };
    let dir = fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    dir.parent().is_some_and(|p| p == common.join("worktrees")) && dir.file_name().is_some()
}

/// The reason the worktree at [path] is locked with, `Some("")` for a lock
/// with none, None when it is not locked.
pub fn lock_reason(repo: &str, path: &str) -> Option<String> {
    let entry = admin_entry(repo, path)?;
    fs::read_to_string(entry.join("locked")).ok().map(|r| r.trim().to_string())
}

/// How the worktree at [path] of [repo] is locked, given git's porcelain
/// [locked] flag (read again here only when it is set).
pub fn lock_state(repo: &str, path: &str, locked: bool) -> LockState {
    if !locked {
        return if is_preparing(path) { LockState::Preparing } else { LockState::Unlocked };
    }
    match lock_reason(repo, path) {
        None => LockState::Unlocked,
        Some(r) if r == PREPARING_REASON => {
            if is_preparing(path) {
                LockState::Preparing
            } else {
                LockState::Abandoned
            }
        }
        Some(r) => LockState::Foreign(r),
    }
}

/// Drops git's record of the one worktree that was at [path], as
/// `git worktree prune` would for it alone; every other entry is left as
/// it is. True when no entry for it is left.
pub fn forget_entry(repo: &str, path: &str, entry: Option<&Path>) -> bool {
    let entry = entry.map(Path::to_path_buf).or_else(|| admin_entry(repo, path));
    let Some(entry) = entry else { return true };
    if !is_entry_of(repo, &entry) {
        return false;
    }
    if fs::remove_dir_all(&entry).is_err() && entry.exists() {
        return false;
    }
    true
}

// Folders a delete could not remove at once.

fn pending_file(repo: &str) -> Option<PathBuf> {
    common_dir(repo).map(|c| c.join(PENDING_SWEEP_FILE))
}

/// The folders [note_pending] left for [repo] that are still on disk.
pub fn pending(repo: &str) -> Vec<String> {
    let Some(file) = pending_file(repo) else { return Vec::new() };
    fs::read_to_string(file).unwrap_or_default().lines().map(str::trim).filter(|l| !l.is_empty() && Path::new(l).exists()).map(String::from).collect()
}

/// Notes [path] for [sweep_pending] to delete later.
pub fn note_pending(repo: &str, path: &str) {
    let Some(file) = pending_file(repo) else { return };
    let existing = fs::read_to_string(&file).unwrap_or_default();
    let mut lines: Vec<&str> = existing.lines().filter(|l| !l.trim().is_empty()).collect();
    if lines.iter().any(|l| normalize_folder(l.trim()) == normalize_folder(path)) {
        return;
    }
    lines.push(path);
    let _ = fs::write(file, format!("{}\n", lines.join("\n")));
}

/// Deletes what [note_pending] left for [repo]: each folder git does not
/// list as a worktree now (one cut again at the same path is kept), the
/// rest noted again. [delete] removes a folder and says whether it went.
pub fn sweep_pending(repo: &str, delete: impl Fn(&Path) -> bool) {
    let Some(file) = pending_file(repo) else { return };
    let Ok(text) = fs::read_to_string(&file) else { return };
    let listed: Vec<String> = {
        let run = git(repo, &["worktree", "list", "--porcelain"], None);
        if !run.ok {
            return;
        }
        run.stdout.lines().filter_map(|l| l.strip_prefix("worktree ")).map(|p| real_key(p.trim())).collect()
    };
    let main = real_key(repo);
    let mut left = Vec::new();
    for line in text.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let key = real_key(line);
        let path = Path::new(line);
        if !path.exists() {
            continue;
        }
        // Never a listed checkout, the main one, or a repo of its own.
        if listed.contains(&key) || key == main || path.join(".git").is_dir() {
            continue;
        }
        if !delete(path) {
            left.push(line.to_string());
        }
    }
    if left.is_empty() {
        let _ = fs::remove_file(&file);
    } else {
        let _ = fs::write(&file, format!("{}\n", left.join("\n")));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn repo(name: &str) -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("cs-guard-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]);
        (base, repo)
    }

    #[test]
    fn only_a_held_lock_file_is_contention() {
        assert!(contended("fatal: Unable to create '/r/.git/index.lock': File exists.\n"));
        assert!(contended("error: could not lock config file .git/config: File exists"));
        assert!(!contended("error: cannot lock ref 'refs/heads/x': is at 1 but expected 2"));
        assert!(!contended("fatal: a branch named 'x' already exists"));
    }

    #[test]
    fn forgetting_one_worktree_leaves_the_others_whose_folders_are_away() {
        let (base, repo) = repo("forget");
        let r = repo.to_string_lossy().into_owned();
        let (a, b) = (base.join("a"), base.join("b"));
        sh(&repo, &["worktree", "add", "-q", "-b", "a", &a.to_string_lossy()]);
        sh(&repo, &["worktree", "add", "-q", "-b", "b", &b.to_string_lossy()]);
        // Both folders away: a prune would drop both entries.
        let (a_away, b_away) = (base.join("a-away"), base.join("b-away"));
        fs::rename(&a, &a_away).unwrap();
        fs::rename(&b, &b_away).unwrap();
        let entry = admin_entry(&r, &a.to_string_lossy());
        assert!(entry.is_some());
        assert!(forget_entry(&r, &a.to_string_lossy(), entry.as_deref()));
        fs::rename(&b_away, &b).unwrap();
        let list =
            String::from_utf8(Command::new("git").args(["worktree", "list", "--porcelain"]).current_dir(&repo).output().unwrap().stdout).unwrap();
        assert!(!list.contains("/a\n"), "{list}");
        assert!(list.contains(&format!("worktree {}", fs::canonicalize(&b).unwrap().to_string_lossy())), "{list}");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_preparing_lock_reads_as_ours_while_set_up_and_abandoned_after() {
        let (base, repo) = repo("lock");
        let r = repo.to_string_lossy().into_owned();
        let wt = base.join("wt").to_string_lossy().into_owned();
        let prep = Preparing::begin(&r, &wt);
        sh(&repo, &["worktree", "add", "-q", "--lock", "--reason", PREPARING_REASON, "-b", "w", &wt]);
        prep.made();
        assert_eq!(lock_state(&r, &wt, true), LockState::Preparing);
        drop(prep);
        assert_eq!(lock_reason(&r, &wt), None);
        assert_eq!(lock_state(&r, &wt, false), LockState::Unlocked);
        // An engine that stopped half way left its lock.
        sh(&repo, &["worktree", "lock", "--reason", PREPARING_REASON, &wt]);
        assert_eq!(lock_state(&r, &wt, true), LockState::Abandoned);
        sh(&repo, &["worktree", "unlock", &wt]);
        sh(&repo, &["worktree", "lock", "--reason", "on my USB drive", &wt]);
        assert_eq!(lock_state(&r, &wt, true), LockState::Foreign("on my USB drive".into()));
        assert_eq!(lock_state(&r, &wt, true).kept(), Some("locked"));
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_pending_sweep_deletes_only_folders_git_does_not_list() {
        let (base, repo) = repo("sweep");
        let r = repo.to_string_lossy().into_owned();
        let gone = base.join("wt.deleting-1");
        fs::create_dir_all(gone.join("x")).unwrap();
        let live = base.join("live");
        sh(&repo, &["worktree", "add", "-q", "-b", "live", &live.to_string_lossy()]);
        note_pending(&r, &gone.to_string_lossy());
        note_pending(&r, &live.to_string_lossy());
        note_pending(&r, &r);
        sweep_pending(&r, |p| fs::remove_dir_all(p).is_ok());
        assert!(!gone.exists());
        assert!(live.exists() && repo.exists());
        assert!(!pending_file(&r).unwrap().exists());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn one_repo_turn_at_a_time() {
        let (base, repo) = repo("turn");
        let r = repo.to_string_lossy().into_owned();
        let order = std::sync::Arc::new(Mutex::new(Vec::new()));
        let first = RepoTurn::take(&r);
        let (r2, o2) = (r.clone(), order.clone());
        let waiter = std::thread::spawn(move || {
            let _t = RepoTurn::take(&r2);
            o2.lock().unwrap().push("second");
        });
        std::thread::sleep(Duration::from_millis(100));
        order.lock().unwrap().push("first");
        drop(first);
        waiter.join().unwrap();
        assert_eq!(*order.lock().unwrap(), vec!["first", "second"]);
        let _ = fs::remove_dir_all(&base);
    }
}
