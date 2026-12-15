//! Each open thread's checkouts watched at their `.git`: HEAD, the index and
//! the refs (a worktree's own git dir, plus its repo's common dir for
//! `refs/` and `packed-refs`). A commit, a switch, a stage or a fetch there
//! rereads that thread's git counts and tells the app (`threadsChanged` with
//! `git`), about 300ms after the last write of a burst, so the list moves at
//! once rather than at the app's 15-second poll, which stays as the fallback.
//!
//! The set of watched places follows the threads: it is read again when a
//! thread record is written (`poke`) and every half minute, so a checkout
//! that comes or goes is watched or let go.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use notify::{RecursiveMode, Watcher};
use serde_json::Value;

use crate::sync::Locked;

/// How long a checkout's git must be quiet before it is read: a commit or a
/// rebase writes many files in a burst, read once after it.
pub const QUIET: Duration = Duration::from_millis(300);
/// The longest a thread waits while writes keep coming (a long rebase), so it
/// is still read now and then.
pub const MOST: Duration = Duration::from_secs(2);
/// How often the watched set is read again with nothing poking it.
const RESYNC_EVERY: Duration = Duration::from_secs(30);
/// How long pokes are gathered before the set is read again.
const RESYNC_QUIET: Duration = Duration::from_millis(500);

/// A thread, by its workspace dir (as the workspace list spells it) and id.
pub type Key = (String, String);

/// Coalesces bursts of notes per key: a key is due once it has been quiet for
/// [QUIET], or [MOST] after its first note however busy it stays.
pub struct Debounce<K> {
    pending: HashMap<K, (Instant, Instant)>,
    quiet: Duration,
    most: Duration,
}

impl<K: std::hash::Hash + Eq + Clone + Ord> Debounce<K> {
    pub fn new(quiet: Duration, most: Duration) -> Self {
        Debounce { pending: HashMap::new(), quiet, most }
    }

    /// [key] changed at [now].
    pub fn note(&mut self, key: K, now: Instant) {
        self.pending.entry(key).and_modify(|(_, last)| *last = now).or_insert((now, now));
    }

    fn due_at(&self, first: Instant, last: Instant) -> Instant {
        (last + self.quiet).min(first + self.most)
    }

    /// Takes the keys due at [now], in order.
    pub fn take_due(&mut self, now: Instant) -> Vec<K> {
        let mut due: Vec<K> = self.pending.iter().filter(|(_, (first, last))| self.due_at(*first, *last) <= now).map(|(k, _)| k.clone()).collect();
        due.sort();
        for key in &due {
            self.pending.remove(key);
        }
        due
    }

    /// When the next key falls due, if any waits.
    pub fn next_due(&self) -> Option<Instant> {
        self.pending.values().map(|(first, last)| self.due_at(*first, *last)).min()
    }
}

/// Where a checkout keeps its git: its own git dir (HEAD, index) and the
/// repo's common dir (refs, packed-refs), the same for a plain checkout.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Places {
    pub git_dir: PathBuf,
    pub common: PathBuf,
}

/// [checkout]'s git places, resolved as the OS reports events on them; none
/// when it is not a git checkout.
pub fn places(checkout: &Path) -> Option<Places> {
    let dot = checkout.join(".git");
    let meta = std::fs::metadata(&dot).ok()?;
    let git_dir = if meta.is_dir() {
        dot
    } else {
        // A worktree's `.git` file: `gitdir: <path>`, relative to the checkout when not absolute.
        let text = std::fs::read_to_string(&dot).ok()?;
        let named = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim();
        checkout.join(named)
    };
    let git_dir = std::fs::canonicalize(&git_dir).ok()?;
    let common = match std::fs::read_to_string(git_dir.join("commondir")) {
        Ok(text) => std::fs::canonicalize(git_dir.join(text.trim())).ok()?,
        Err(_) => git_dir.clone(),
    };
    Some(Places { git_dir, common })
}

/// The threads behind each watched git place.
#[derive(Default, Debug, PartialEq, Eq)]
pub struct WatchSet {
    by_git_dir: HashMap<PathBuf, BTreeSet<Key>>,
    by_common: HashMap<PathBuf, BTreeSet<Key>>,
}

/// Files in a git dir whose change moves what a thread's row says.
const GIT_DIR_FILES: [&str; 3] = ["HEAD", "index", "packed-refs"];

impl WatchSet {
    pub fn add(&mut self, key: Key, places: &Places) {
        self.by_git_dir.entry(places.git_dir.clone()).or_default().insert(key.clone());
        self.by_common.entry(places.common.clone()).or_default().insert(key);
    }

    /// The dirs to watch: each git dir and common dir on its own (not
    /// recursive, so `objects/` is never walked), and each common dir's
    /// `refs/`, recursively.
    pub fn targets(&self) -> BTreeSet<(PathBuf, bool)> {
        let mut out = BTreeSet::new();
        for dir in self.by_git_dir.keys() {
            out.insert((dir.clone(), false));
        }
        for common in self.by_common.keys() {
            out.insert((common.clone(), false));
            out.insert((common.join("refs"), true));
        }
        out
    }

    /// The threads a write at [path] moves: HEAD or the index of a git dir
    /// moves its threads; a ref (not its lock) or packed-refs moves every
    /// thread of that repo, as a base branch moving moves them all.
    pub fn owners(&self, path: &Path) -> BTreeSet<Key> {
        let mut out = BTreeSet::new();
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or_default();
        if name.ends_with(".lock") {
            return out;
        }
        if let Some(parent) = path.parent() {
            if GIT_DIR_FILES.contains(&name) {
                if let Some(keys) = self.by_git_dir.get(parent) {
                    out.extend(keys.iter().cloned());
                }
            }
            if name == "packed-refs" {
                if let Some(keys) = self.by_common.get(parent) {
                    out.extend(keys.iter().cloned());
                }
            }
        }
        for (common, keys) in &self.by_common {
            if path.starts_with(common.join("refs")) {
                out.extend(keys.iter().cloned());
            }
        }
        out
    }
}

/// The open threads with worktrees in every listed workspace, each at the
/// checkouts its rows are read from (as `git::thread_checkouts` picks them).
pub fn desired(data_root: &Path) -> WatchSet {
    let mut set = WatchSet::default();
    let listed = crate::threads::workspaces(data_root).unwrap_or_default();
    for ws in listed.iter().filter_map(|w| w.get("workspaceDir").and_then(Value::as_str)) {
        let Ok(records) = crate::threads::read_threads(Path::new(ws)) else { continue };
        for record in records.iter().filter(|r| open_with_worktrees(r)) {
            let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
            let worktrees = record.get("worktrees").and_then(Value::as_array).cloned().unwrap_or_default();
            let folders = record.get("folders").and_then(Value::as_array).cloned().unwrap_or_default();
            for folder in folders.iter().filter_map(Value::as_str) {
                let (_, path) = crate::git::checkout_place(record, folder, &worktrees);
                if let Some(places) = places(Path::new(&path)) {
                    set.add((ws.to_string(), id.to_string()), &places);
                }
            }
        }
    }
    set
}

/// Not archived, not moved away, and has a worktree: the threads whose rows carry git counts.
fn open_with_worktrees(record: &Value) -> bool {
    record.get("archivedAt").is_none_or(Value::is_null)
        && record.get("movedTo").is_none_or(Value::is_null)
        && record.get("worktrees").and_then(Value::as_array).is_some_and(|w| !w.is_empty())
}

enum Msg {
    Changed(PathBuf),
    Resync,
}

fn inbox() -> &'static Mutex<Option<Sender<Msg>>> {
    static TX: OnceLock<Mutex<Option<Sender<Msg>>>> = OnceLock::new();
    TX.get_or_init(Default::default)
}

/// A thread record was written: the watched set is read again shortly, so
/// a worktree just made or removed is watched or let go.
pub fn poke() {
    if let Some(tx) = inbox().locked().as_ref() {
        let _ = tx.send(Msg::Resync);
    }
}

/// The threads of a workspace whose git was just reread: (workspace dir, thread ids).
pub type Changed = (String, Vec<String>);

fn changes() -> &'static tokio::sync::broadcast::Sender<Changed> {
    static TX: OnceLock<tokio::sync::broadcast::Sender<Changed>> = OnceLock::new();
    TX.get_or_init(|| tokio::sync::broadcast::channel(256).0)
}

/// Every reread the watcher makes from here on, for `threadsChanged`.
pub fn subscribe() -> tokio::sync::broadcast::Receiver<Changed> {
    changes().subscribe()
}

/// Starts watching on its own thread, once. Without a watcher (the OS
/// refused one) nothing is watched and the app's poll carries on alone.
pub fn start(data_root: PathBuf) {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let (tx, rx) = mpsc::channel::<Msg>();
    let events = tx.clone();
    let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        if let Ok(event) = res {
            for path in event.paths {
                let _ = events.send(Msg::Changed(path));
            }
        }
    });
    let mut watcher = match watcher {
        Ok(w) => w,
        Err(e) => {
            eprintln!("[cs-engine] git watch: no file watcher ({e}); the list keeps to its poll");
            return;
        }
    };
    *inbox().locked() = Some(tx);
    let _ = std::thread::Builder::new().name("git-watch".into()).spawn(move || {
        let mut set = WatchSet::default();
        let mut watched = Watched::new();
        let mut debounce = Debounce::new(QUIET, MOST);
        let mut resync_at = Some(Instant::now());
        let mut last_resync = Instant::now();
        loop {
            let now = Instant::now();
            if resync_at.is_some_and(|at| at <= now) || now.duration_since(last_resync) >= RESYNC_EVERY {
                set = desired(&data_root);
                watched = rewatch(&mut watcher, &watched, set.targets());
                resync_at = None;
                last_resync = now;
            }
            let due = debounce.take_due(now);
            if !due.is_empty() {
                reread(&data_root, &due);
            }
            let wake = [debounce.next_due(), resync_at, Some(last_resync + RESYNC_EVERY)].into_iter().flatten().min();
            let wait = wake.map_or(RESYNC_EVERY, |at| at.saturating_duration_since(Instant::now()));
            match rx.recv_timeout(wait) {
                Ok(Msg::Changed(path)) => {
                    let at = Instant::now();
                    // A watched dir itself moved (removed, made again): its watch is placed again shortly.
                    if watched.keys().any(|(root, _)| *root == path) {
                        resync_at.get_or_insert_with(|| at + RESYNC_QUIET);
                    }
                    for key in set.owners(&path) {
                        debounce.note(key, at);
                    }
                }
                Ok(Msg::Resync) => {
                    resync_at.get_or_insert_with(|| Instant::now() + RESYNC_QUIET);
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
    });
}

/// A watched dir, as it is placed: its path and whether it is watched recursively.
type Target = (PathBuf, bool);

/// What is watched, each dir with the identity it had when its watch was placed.
type Watched = BTreeMap<Target, Option<DirId>>;

/// Which dir a path is: its device and inode, so a dir deleted and made again
/// at the same path (a worktree removed and re-added) reads as another one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct DirId(u64, u64);

#[cfg(unix)]
fn dir_id(path: &Path) -> Option<DirId> {
    use std::os::unix::fs::MetadataExt;
    std::fs::metadata(path).ok().map(|m| DirId(m.dev(), m.ino()))
}

#[cfg(not(unix))]
fn dir_id(path: &Path) -> Option<DirId> {
    path.is_dir().then_some(DirId(0, 0))
}

/// What places and lets go of watches: the OS watcher, or a test's record.
trait Watches {
    fn place(&mut self, path: &Path, recursive: bool) -> bool;
    fn let_go(&mut self, path: &Path);
}

impl<W: Watcher> Watches for W {
    fn place(&mut self, path: &Path, recursive: bool) -> bool {
        self.watch(path, if recursive { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive }).is_ok()
    }

    fn let_go(&mut self, path: &Path) {
        let _ = self.unwatch(path);
    }
}

/// Watches [want], letting go of what [had] has that it does not; what is
/// watched now. A dir already watched keeps its watch only while it is the
/// same dir: one deleted and made again (inotify dropped its watch with it)
/// is watched afresh. A place that cannot be watched (a repo with no `refs/`
/// yet) is left out and tried at the next resync.
fn rewatch(watcher: &mut impl Watches, had: &Watched, want: BTreeSet<Target>) -> Watched {
    for (path, _) in had.keys().filter(|t| !want.contains(*t)) {
        watcher.let_go(path);
    }
    let mut now = Watched::new();
    for target in want {
        let id = dir_id(&target.0);
        match had.get(&target) {
            Some(was) if id.is_some() && *was == id => {
                now.insert(target, id);
                continue;
            }
            Some(_) => watcher.let_go(&target.0),
            None => {}
        }
        if id.is_some() && watcher.place(&target.0, target.1) {
            now.insert(target, id);
        }
    }
    now
}

/// Rereads the git counts of [due]'s threads, a workspace at a time, then
/// announces each workspace's threads.
fn reread(data_root: &Path, due: &[Key]) {
    let mut by_ws: HashMap<&str, Vec<&str>> = HashMap::new();
    for (ws, id) in due {
        by_ws.entry(ws.as_str()).or_default().push(id.as_str());
    }
    for (ws, ids) in by_ws {
        let Ok(records) = crate::threads::read_threads(Path::new(ws)) else { continue };
        let mine: Vec<Value> = records.into_iter().filter(|r| r.get("id").and_then(Value::as_str).is_some_and(|id| ids.contains(&id))).collect();
        if mine.is_empty() {
            continue;
        }
        let reads = crate::git::Reads {
            native: crate::settings::native_git_probes(data_root),
            local_base: crate::workspace_settings::diff_base_local(Path::new(ws)),
        };
        crate::thread_list::read_git(ws, &mine, reads);
        let _ = changes().send((ws.to_string(), ids.iter().map(|s| s.to_string()).collect()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn key(ws: &str, id: &str) -> Key {
        (ws.to_string(), id.to_string())
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-git-watch-{name}-{}-{}", std::process::id(), crate::questions::now_ms()));
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn a_burst_of_writes_is_read_once_after_it_goes_quiet() {
        let t0 = Instant::now();
        let ms = |n: u64| t0 + Duration::from_millis(n);
        let mut d = Debounce::new(QUIET, MOST);
        for at in [0, 50, 100, 150] {
            d.note(key("ws", "a"), ms(at));
        }
        assert!(d.take_due(ms(300)).is_empty(), "still inside the quiet window of the last write");
        assert_eq!(d.next_due(), Some(ms(450)));
        assert_eq!(d.take_due(ms(450)), vec![key("ws", "a")]);
        assert!(d.take_due(ms(5_000)).is_empty(), "taken once");
        assert_eq!(d.next_due(), None);
    }

    #[test]
    fn writes_that_never_stop_are_still_read_at_the_most() {
        let t0 = Instant::now();
        let mut d = Debounce::new(QUIET, MOST);
        let mut at = 0;
        let mut taken = Vec::new();
        while at <= 2_500 {
            let now = t0 + Duration::from_millis(at);
            d.note(key("ws", "a"), now);
            taken.extend(d.take_due(now).into_iter().map(|_| at));
            at += 100;
        }
        assert_eq!(taken, vec![2_000], "one read at two seconds, though the writes went on");
    }

    #[test]
    fn threads_fall_due_on_their_own_and_come_out_in_order() {
        let t0 = Instant::now();
        let mut d = Debounce::new(QUIET, MOST);
        d.note(key("ws", "b"), t0);
        d.note(key("ws", "a"), t0);
        d.note(key("ws", "c"), t0 + Duration::from_millis(200));
        assert_eq!(d.take_due(t0 + QUIET), vec![key("ws", "a"), key("ws", "b")]);
        assert_eq!(d.take_due(t0 + Duration::from_millis(500)), vec![key("ws", "c")]);
    }

    #[test]
    fn a_plain_checkout_and_a_worktree_resolve_to_their_git_places() {
        let root = scratch("places");
        let repo = root.join("repo");
        let common = repo.join(".git");
        fs::create_dir_all(common.join("refs/heads")).unwrap();
        fs::create_dir_all(common.join("worktrees/wt")).unwrap();
        fs::write(common.join("worktrees/wt/commondir"), "../..\n").unwrap();
        let wt = root.join("wt");
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", common.join("worktrees/wt").display())).unwrap();

        assert_eq!(places(&repo), Some(Places { git_dir: common.clone(), common: common.clone() }));
        assert_eq!(places(&wt), Some(Places { git_dir: common.join("worktrees/wt"), common: common.clone() }));
        assert_eq!(places(&root.join("not-a-repo")), None);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_write_moves_the_threads_it_touches_and_nothing_else() {
        let common = PathBuf::from("/r/.git");
        let wt_a = Places { git_dir: common.join("worktrees/a"), common: common.clone() };
        let wt_b = Places { git_dir: common.join("worktrees/b"), common: common.clone() };
        let other = Places { git_dir: PathBuf::from("/o/.git"), common: PathBuf::from("/o/.git") };
        let mut set = WatchSet::default();
        set.add(key("ws", "a"), &wt_a);
        set.add(key("ws", "b"), &wt_b);
        set.add(key("ws", "o"), &other);

        let one = |id: &str| BTreeSet::from([key("ws", id)]);
        assert_eq!(set.owners(&common.join("worktrees/a/HEAD")), one("a"));
        assert_eq!(set.owners(&common.join("worktrees/b/index")), one("b"));
        // A ref or packed-refs moves every thread of that repo.
        assert_eq!(set.owners(&common.join("refs/heads/main")), BTreeSet::from([key("ws", "a"), key("ws", "b")]));
        assert_eq!(set.owners(&common.join("packed-refs")), BTreeSet::from([key("ws", "a"), key("ws", "b")]));
        assert_eq!(set.owners(Path::new("/o/.git/HEAD")), one("o"));
        // Locks, objects and the fetch's scratch files move nothing.
        assert!(set.owners(&common.join("worktrees/a/index.lock")).is_empty());
        assert!(set.owners(&common.join("refs/heads/main.lock")).is_empty());
        assert!(set.owners(&common.join("objects/ab/cdef")).is_empty());
        assert!(set.owners(&common.join("FETCH_HEAD")).is_empty());

        let targets = set.targets();
        assert!(targets.contains(&(common.join("worktrees/a"), false)));
        assert!(targets.contains(&(common.clone(), false)));
        assert!(targets.contains(&(common.join("refs"), true)));
        assert!(!targets.iter().any(|(p, _)| p.ends_with("objects")));
    }

    /// Records each watch placed and let go, as inotify would be asked.
    #[derive(Default)]
    struct Record {
        placed: Vec<PathBuf>,
        let_go: Vec<PathBuf>,
    }

    impl Watches for Record {
        fn place(&mut self, path: &Path, _recursive: bool) -> bool {
            self.placed.push(path.to_path_buf());
            true
        }

        fn let_go(&mut self, path: &Path) {
            self.let_go.push(path.to_path_buf());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_worktree_removed_and_added_again_at_the_same_path_is_watched_again() {
        let root = scratch("readd");
        let dir = root.join("worktrees/wt");
        fs::create_dir_all(&dir).unwrap();
        let want = || BTreeSet::from([(dir.clone(), false)]);
        let mut rec = Record::default();

        let watched = rewatch(&mut rec, &Watched::new(), want());
        assert_eq!(rec.placed, vec![dir.clone()]);
        // A resync with the same dir keeps its watch.
        let watched = rewatch(&mut rec, &watched, want());
        assert_eq!(rec.placed.len(), 1, "the same dir is not watched twice");

        // Removed and added again within one resync: inotify dropped the old watch with the dir.
        fs::remove_dir_all(&dir).unwrap();
        let keep_inode_busy = root.join("worktrees/other");
        fs::create_dir_all(&keep_inode_busy).unwrap();
        fs::create_dir_all(&dir).unwrap();
        let watched = rewatch(&mut rec, &watched, want());
        assert_eq!(rec.placed, vec![dir.clone(), dir.clone()], "the new dir is watched afresh");
        assert_eq!(rec.let_go, vec![dir.clone()], "the stale watch is let go first");
        assert!(watched.contains_key(&(dir.clone(), false)));

        // Gone at resync: not watched, and watched again once it is back.
        fs::remove_dir_all(&dir).unwrap();
        let watched = rewatch(&mut rec, &watched, want());
        assert!(watched.is_empty());
        fs::create_dir_all(&dir).unwrap();
        let watched = rewatch(&mut rec, &watched, want());
        assert_eq!(rec.placed.len(), 3);
        assert!(watched.contains_key(&(dir.clone(), false)));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn a_commit_in_a_real_repo_is_seen_and_coalesced() {
        use std::process::Command;
        let root = scratch("live");
        let git = |args: &[&str]| assert!(Command::new("git").args(args).current_dir(&root).output().unwrap().status.success(), "git {args:?}");
        git(&["init", "-q", "-b", "main"]);
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "one"]);
        let mut set = WatchSet::default();
        set.add(key("ws", "a"), &places(&root).unwrap());

        let (tx, rx) = mpsc::channel();
        let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(event) = res {
                for path in event.paths {
                    let _ = tx.send(path);
                }
            }
        })
        .unwrap();
        let watched = rewatch(&mut watcher, &Watched::new(), set.targets());
        assert_eq!(watched.keys().cloned().collect::<BTreeSet<_>>(), set.targets());
        // FSEvents starts reporting a moment after the watch is placed.
        std::thread::sleep(Duration::from_millis(300));
        git(&["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "two"]);

        let mut d = Debounce::new(QUIET, MOST);
        let until = Instant::now() + Duration::from_secs(5);
        let mut taken = Vec::new();
        while Instant::now() < until && taken.is_empty() {
            if let Ok(path) = rx.recv_timeout(Duration::from_millis(50)) {
                for k in set.owners(&path) {
                    d.note(k, Instant::now());
                }
            }
            taken = d.take_due(Instant::now());
        }
        assert_eq!(taken, vec![key("ws", "a")], "the commit's ref write is seen, once");
        drop(watcher);
        let _ = fs::remove_dir_all(root);
    }
}
