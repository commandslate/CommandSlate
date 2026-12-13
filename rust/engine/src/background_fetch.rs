//! Fetching every linked repo in the background, so nothing goes stale:
//! landed work, a trunk that moved on, a request merged on the host's
//! website. Each pass is `remote_sync`'s sync, so it stays fetch and
//! fast-forward only, run in the project's own checkout (a thread's worktree
//! shares its refs, so it sees the fetch too, and its tree is never touched).
//!
//! A repo with an open thread is fetched every [OPEN_EVERY], any other every
//! [IDLE_EVERY], and only while an app window is connected and Settings > Git's
//! "Fetch in the background" is on (`settings::background_fetch`). A checkout
//! with git part-way through something (`remote_sync::busy`) is skipped and
//! tried again on the next tick. A failed fetch (offline, signed out) waits
//! twice as long each time, up to [MAX_BACKOFF].
//!
//! With Settings > Git's "Keep repos up to date" (`autoSyncRemotes`) off it
//! only fetches: no branch or working tree moves. A sync of the same checkout
//! already running (the app's sweep, a merge's) is waited out to the next
//! tick (`remote_sync::try_hold`), so two fetches never race on its refs.
//!
//! A fetch that moves a thread's own `origin/<base>` names it for a
//! `threadsChanged` notice, and as landed when the engine's landing check
//! (`worktrees::landed_in`: merged, squashed or rebased in) says its work is
//! there, so its request is read again at once rather than when its reading
//! goes stale.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::remote_sync::git;

/// How often the engine looks for a repo due a fetch.
pub const TICK: Duration = Duration::from_secs(60);

/// A repo with an open thread.
pub const OPEN_EVERY: Duration = Duration::from_secs(5 * 60);

/// A repo with none.
pub const IDLE_EVERY: Duration = Duration::from_secs(30 * 60);

/// The longest a failing repo waits between tries.
pub const MAX_BACKOFF: Duration = Duration::from_secs(2 * 60 * 60);

/// How often a repo is fetched: sooner while a thread works in it.
pub fn interval(open_thread: bool) -> Duration {
    if open_thread {
        OPEN_EVERY
    } else {
        IDLE_EVERY
    }
}

/// The wait after [failures] failed fetches in a row: [every] doubled for
/// each, at most [MAX_BACKOFF] (and never less than [every]).
pub fn backoff(every: Duration, failures: u32) -> Duration {
    let doubled = every.saturating_mul(1u32.checked_shl(failures.min(31)).unwrap_or(u32::MAX));
    doubled.min(MAX_BACKOFF).max(every)
}

#[derive(Clone, Copy, Debug)]
struct Slot {
    last: Instant,
    failures: u32,
}

/// When each repo was last tried, and how many tries in a row failed, by
/// its normalized folder.
#[derive(Default)]
pub struct Schedule {
    slots: HashMap<String, Slot>,
    /// (workspace, thread, tip) already told as landed.
    landed: HashSet<(String, String, String)>,
}

/// How a repo's pass ended, for [Schedule::record].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tried {
    Fetched,
    Failed,
    /// Busy, so not tried at all: due again on the next tick.
    Skipped,
}

impl Schedule {
    /// Whether [key] is due: never tried, or its wait is over.
    pub fn due(&self, key: &str, open_thread: bool, now: Instant) -> bool {
        self.slots.get(key).is_none_or(|s| now.saturating_duration_since(s.last) >= backoff(interval(open_thread), s.failures))
    }

    pub fn record(&mut self, key: &str, tried: Tried, now: Instant) {
        match tried {
            Tried::Skipped => {}
            Tried::Fetched => {
                self.slots.insert(key.to_string(), Slot { last: now, failures: 0 });
            }
            Tried::Failed => {
                let failures = self.slots.get(key).map_or(0, |s| s.failures).saturating_add(1);
                self.slots.insert(key.to_string(), Slot { last: now, failures });
            }
        }
    }

    /// Failed tries in a row for [key].
    pub fn failures(&self, key: &str) -> u32 {
        self.slots.get(key).map_or(0, |s| s.failures)
    }
}

/// An open thread's worktree in a repo.
#[derive(Clone, Debug)]
pub struct OpenThread {
    pub workspace: String,
    pub id: String,
    pub branch: String,
    /// Its worktree, where its branch is read.
    pub path: String,
    /// The branch it was cut from and lands on; None is the repo's default.
    pub base: Option<String>,
}

/// One linked repo: the project's own checkout, the workspaces that link it
/// and the open threads with a worktree in it.
#[derive(Clone, Debug)]
pub struct Repo {
    pub key: String,
    pub dir: String,
    pub workspaces: Vec<String>,
    pub threads: Vec<OpenThread>,
}

/// Every workspace's linked repos, each once, with its open threads.
pub fn repos(data_root: &Path) -> Vec<Repo> {
    let mut out: Vec<Repo> = Vec::new();
    for listed in crate::threads::workspaces(data_root).unwrap_or_default() {
        let Some(ws) = listed.get("workspaceDir").and_then(Value::as_str) else { continue };
        let records = crate::threads::read_threads(Path::new(ws)).unwrap_or_default();
        let open: Vec<&Value> = records.iter().filter(|r| r.get("archivedAt").is_none_or(Value::is_null)).collect();
        for folder in crate::workspaces::folders(data_root, Path::new(ws)) {
            let key = crate::worktrees::normalize_folder(&folder);
            let at = match out.iter().position(|r| r.key == key) {
                Some(at) => at,
                None => {
                    out.push(Repo { key: key.clone(), dir: folder.clone(), workspaces: Vec::new(), threads: Vec::new() });
                    out.len() - 1
                }
            };
            let repo = &mut out[at];
            if !repo.workspaces.iter().any(|w| w == ws) {
                repo.workspaces.push(ws.to_string());
            }
            for record in &open {
                let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
                for w in crate::link_thread_work::worktrees_of(record).into_iter().filter(|w| w.folder == key) {
                    repo.threads.push(OpenThread {
                        workspace: ws.to_string(),
                        id: id.to_string(),
                        branch: w.branch,
                        path: w.path,
                        base: w.base_branch,
                    });
                }
            }
        }
    }
    out
}

/// What one repo's pass found.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Pass {
    /// What kept the fetch away: git part-way through something, or
    /// "syncing", another sync of the same checkout running now.
    pub skipped: Option<&'static str>,
    pub failed: Option<String>,
    /// Each base branch whose `origin/<base>` the fetch moved: its name, and
    /// its commit before and after.
    pub moved: Vec<(String, Option<String>, String)>,
    /// (workspace, thread) for a `threadsChanged` notice each: the threads
    /// whose own base moved.
    pub changed: Vec<(String, String)>,
    /// (workspace, thread, branch tip) for each of those whose work has
    /// landed on its base (`worktrees::landed_in`: merged, squashed or
    /// rebased in), for its request to be read now.
    pub landed: Vec<(String, String, String)>,
}

impl Pass {
    pub fn tried(&self) -> Tried {
        if self.skipped.is_some() {
            Tried::Skipped
        } else if self.failed.is_some() {
            Tried::Failed
        } else {
            Tried::Fetched
        }
    }
}

/// `origin/<branch>`'s commit in [dir], when it has one.
fn remote_tip(dir: &Path, branch: &str) -> Option<String> {
    if branch.starts_with('-') {
        return None;
    }
    let at = git(dir, &["rev-parse", "-q", "--verify", &format!("refs/remotes/origin/{branch}^{{commit}}")]);
    (at.ok() && !at.out().is_empty()).then(|| at.out().to_string())
}

/// [branch]'s tip in [dir], when it has one.
fn local_tip(dir: &Path, branch: &str) -> Option<String> {
    if branch.starts_with('-') {
        return None;
    }
    let at = git(dir, &["rev-parse", "-q", "--verify", &format!("refs/heads/{branch}^{{commit}}")]);
    (at.ok() && !at.out().is_empty()).then(|| at.out().to_string())
}

/// One repo's pass: skipped when its checkout is busy or another sync of it
/// runs now, else synced (`remote_sync::sync_held`; with [move_trees] false,
/// "Keep repos up to date" off, fetched only). Each open thread whose own
/// base moved on origin is named, and the ones whose work has landed on it.
pub fn pass(repo: &Repo, move_trees: bool) -> Pass {
    let dir = Path::new(&repo.dir);
    let Some(_turn) = crate::remote_sync::try_hold(dir) else {
        return Pass { skipped: Some("syncing"), ..Pass::default() };
    };
    if let Some(what) = crate::remote_sync::busy(dir) {
        return Pass { skipped: Some(what), ..Pass::default() };
    }
    let default = crate::worktrees::default_branch(&repo.dir);
    let base_of = |t: &OpenThread| t.base.clone().filter(|b| !b.is_empty()).unwrap_or_else(|| default.clone());
    let mut bases: Vec<String> = repo.threads.iter().map(base_of).collect();
    bases.push(default.clone());
    bases.sort();
    bases.dedup();
    let before: Vec<Option<String>> = bases.iter().map(|b| remote_tip(dir, b)).collect();
    let report = crate::remote_sync::sync_held(dir, move_trees);
    let failed = report.get("problems").and_then(Value::as_array).is_some_and(|p| p.iter().any(|x| x == "fetchFailed"));
    if failed {
        let why = report.get("errorText").and_then(Value::as_str).unwrap_or("git fetch failed").to_string();
        return Pass { failed: Some(why), ..Pass::default() };
    }
    let mut out = Pass::default();
    for (base, before) in bases.into_iter().zip(before) {
        if let Some(after) = remote_tip(dir, &base).filter(|a| before.as_deref() != Some(a.as_str())) {
            out.moved.push((base, before, after));
        }
    }
    for t in &repo.threads {
        let base = base_of(t);
        if !out.moved.iter().any(|(b, _, _)| *b == base) {
            continue;
        }
        let named = (t.workspace.clone(), t.id.clone());
        if !out.changed.contains(&named) {
            out.changed.push(named.clone());
        }
        let Some(tip) = local_tip(Path::new(&t.path), &t.branch) else { continue };
        if crate::worktrees::landed_in(&t.path, &t.branch, &base).is_some() && !out.landed.iter().any(|(w, id, _)| (w, id) == (&named.0, &named.1)) {
            out.landed.push((named.0, named.1, tip));
        }
    }
    out
}

/// The repos due now, each passed and recorded on [schedule], in turn. A
/// thread's landing is told once per branch tip, not on every later fetch.
pub fn tick(repos: &[Repo], schedule: &mut Schedule, now: Instant, move_trees: bool) -> Vec<Pass> {
    let mut out = Vec::new();
    for repo in repos {
        if !schedule.due(&repo.key, !repo.threads.is_empty(), now) {
            continue;
        }
        let mut done = pass(repo, move_trees);
        done.landed.retain(|landed| schedule.landed.insert(landed.clone()));
        if let Some(why) = &done.failed {
            let first = why.lines().next().unwrap_or_default();
            eprintln!("background fetch: {} failed ({} in a row): {first}", repo.dir, schedule.failures(&repo.key) + 1);
        }
        schedule.record(&repo.key, done.tried(), Instant::now());
        out.push(done);
    }
    out
}

#[cfg(test)]
#[path = "background_fetch_tests.rs"]
mod tests;
