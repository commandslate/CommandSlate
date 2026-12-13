// Overlap radar: live threads compared with each other, not only with their
// base. Per repo, each active thread's committed changes against its merge
// base with its base branch are a file set; two threads whose sets meet
// overlap, and `merge-tree --write-tree` on their heads says whether that
// overlap merges clean or conflicts. A land group's order with the fewest
// predicted conflicts is searched for greedily, `land::predict` judging.
//
// Committed state only (v1): uncommitted edits are not seen. The base moving
// by itself (outside pushes) is never a warning here; it only re-reads the
// sets, so a thread that landed stops overlapping. Nothing here writes a
// ref, a worktree or a file: merge-tree and predict leave only dangling
// objects, git's to collect. Test it only against scratch repos.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use crate::land::{self, Source, Step};
use crate::sync::Locked;
use crate::worktrees::{git, Run};

/// How often a list read may look at the branch heads again.
pub const POLL_MS: i64 = 3_000;

/// How long the heads must hold still before the radar recomputes, so a
/// burst of commits is one recompute.
pub const DEBOUNCE_MS: i64 = 1_500;

/// The most threads the order search takes; a bigger group keeps its order.
pub const ORDER_CAP: usize = 8;

/// One thread's branch in one repo.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Lane {
    pub thread_id: String,
    /// The repo's main checkout: refs are shared, so any checkout serves.
    pub dir: String,
    pub branch: String,
    pub base: String,
}

/// Clean when the two branches merge without a conflict, else the files.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Kind {
    Overlap,
    Conflict,
}

impl Kind {
    pub fn wire(self) -> &'static str {
        match self {
            Kind::Overlap => "overlap",
            Kind::Conflict => "conflict",
        }
    }
}

/// Another thread this one meets: the files both change (an overlap) or
/// the files merging them would conflict in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Overlap {
    pub thread_id: String,
    pub kind: Kind,
    pub files: Vec<String>,
}

impl Overlap {
    pub fn to_json(&self) -> Value {
        json!({"threadId": self.thread_id, "kind": self.kind.wire(), "files": self.files})
    }
}

/// Files no overlap is told of: lockfiles and generated output, which
/// every branch touches and a re-run regenerates. The default for now;
/// Settings may edit it later.
#[derive(Clone, Debug)]
pub struct Ignore {
    pub names: Vec<String>,
    pub suffixes: Vec<String>,
    pub dirs: Vec<String>,
}

impl Default for Ignore {
    fn default() -> Self {
        let v = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect();
        Ignore {
            names: v(&[
                "Cargo.lock",
                "package-lock.json",
                "npm-shrinkwrap.json",
                "yarn.lock",
                "pnpm-lock.yaml",
                "bun.lock",
                "bun.lockb",
                "Gemfile.lock",
                "poetry.lock",
                "Pipfile.lock",
                "uv.lock",
                "composer.lock",
                "go.sum",
                "pubspec.lock",
                "Podfile.lock",
                "flake.lock",
                "packages.lock.json",
            ]),
            suffixes: v(&[".min.js", ".min.css", ".js.map", ".css.map", ".g.dart", ".freezed.dart", ".pb.go", ".g.cs", ".designer.cs", ".snap"]),
            dirs: v(&["generated", "__generated__", "__snapshots__"]),
        }
    }
}

impl Ignore {
    pub fn skips(&self, path: &str) -> bool {
        let mut parts: Vec<&str> = path.split('/').collect();
        let name = parts.pop().unwrap_or_default();
        self.names.iter().any(|n| n == name)
            || self.suffixes.iter().any(|s| name.ends_with(s.as_str()))
            || parts.iter().any(|d| self.dirs.iter().any(|x| x == d))
    }
}

/// How long one of the radar's git calls may take: one that hangs (a slow
/// network mount) fails instead of holding the workspace's radar.
const GIT_TIMEOUT: Duration = Duration::from_secs(30);

fn run(dir: &str, args: &[&str]) -> Run {
    git(dir, args, Some(GIT_TIMEOUT))
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

/// Each open thread's branch in each repo it has a worktree in, with the
/// base it was cut from (main, else master, when the record names none).
pub fn lanes_of(records: &[Value]) -> Vec<Lane> {
    let mut out = Vec::new();
    for r in records.iter().filter(|r| r.get("archivedAt").is_none_or(Value::is_null)) {
        let Some(id) = r.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else { continue };
        for w in crate::link_thread_work::worktrees_of(r) {
            let dir = crate::worktrees::spelt_on_disk(&w.dir);
            let base = match w.base_branch.filter(|b| *b != w.branch) {
                Some(b) => b,
                None if land::sha(&dir, "refs/heads/main").is_some() => "main".into(),
                None if land::sha(&dir, "refs/heads/master").is_some() => "master".into(),
                None => continue,
            };
            out.push(Lane { thread_id: id.to_string(), dir, branch: w.branch, base });
        }
    }
    out
}

/// What the radar keys a recompute on: each lane's head and its base's head
/// (None when the branch is gone). A landed thread changes its base's head,
/// so its overlaps clear.
pub type Heads = BTreeMap<(String, String), (Option<String>, Option<String>)>;

/// The heads of [lanes], one `for-each-ref` per repo.
pub fn read_heads(lanes: &[Lane]) -> Heads {
    let mut refs: HashMap<&str, HashMap<String, String>> = HashMap::new();
    for l in lanes {
        refs.entry(l.dir.as_str()).or_insert_with(|| {
            run(&l.dir, &["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads/"])
                .stdout
                .lines()
                .filter_map(|line| {
                    let (sha, name) = line.trim().split_once(' ')?;
                    Some((name.strip_prefix("refs/heads/")?.to_string(), sha.to_string()))
                })
                .collect()
        });
    }
    lanes
        .iter()
        .map(|l| {
            let of = &refs[l.dir.as_str()];
            ((l.thread_id.clone(), l.dir.clone()), (of.get(&l.branch).cloned(), of.get(&l.base).cloned()))
        })
        .collect()
}

/// The radar of one workspace: what it last saw and computed, and the
/// caches that make a recompute cheap.
#[derive(Default)]
pub struct Radar {
    seen: Heads,
    seen_at: i64,
    computed: Option<Heads>,
    /// Committed files by (repo, base head, branch head).
    sets: HashMap<(String, String, String), Vec<String>>,
    /// merge-tree's conflicted files by (repo, head, head), heads in order;
    /// None when it could not run.
    pairs: HashMap<(String, String, String), Vec<String>>,
    /// Each thread's overlaps, as last computed.
    pub result: HashMap<String, Vec<Overlap>>,
    pub checked_at: Option<i64>,
    /// How many merge-trees ran, for the cache's tests.
    pub merge_trees: usize,
    /// How many recomputes ran, for the debounce's tests.
    pub computes: usize,
}

impl Radar {
    /// Whether [heads] call for a recompute at [now]: they differ from the
    /// last computed and have held still for [DEBOUNCE_MS]; the first ever
    /// computes at once.
    pub fn due(&mut self, heads: &Heads, now: i64) -> bool {
        if self.computed.is_none() {
            return true;
        }
        if *heads != self.seen {
            self.seen = heads.clone();
            self.seen_at = now;
        }
        self.computed.as_ref() != Some(heads) && now - self.seen_at >= DEBOUNCE_MS
    }

    /// The files [lane] has committed since its merge base with its base.
    fn set_of(&mut self, lane: &Lane, head: &str, base: &str) -> Vec<String> {
        let key = (lane.dir.clone(), base.to_string(), head.to_string());
        if let Some(set) = self.sets.get(&key) {
            return set.clone();
        }
        let mb = run(&lane.dir, &["merge-base", base, head]);
        let set = if mb.ok && !mb.out().is_empty() {
            let mut files = lines(&run(&lane.dir, &["diff", "--name-only", "--no-renames", mb.out(), head]).stdout);
            files.sort();
            files
        } else {
            Vec::new()
        };
        self.sets.insert(key, set.clone());
        set
    }

    /// merge-tree of two heads, cached by the pair. None when it could not
    /// run (an old git, a timeout): not cached, so the next recompute tries again.
    fn conflicts_of(&mut self, dir: &str, a: &str, b: &str) -> Option<Vec<String>> {
        let (lo, hi) = if a <= b { (a, b) } else { (b, a) };
        let key = (dir.to_string(), lo.to_string(), hi.to_string());
        if let Some(found) = self.pairs.get(&key) {
            return Some(found.clone());
        }
        self.merge_trees += 1;
        let r = run(dir, &["merge-tree", "--write-tree", lo, hi]);
        let code = if r.ok {
            0
        } else if r.stdout.trim().is_empty() {
            -1
        } else {
            1
        };
        let found = crate::git::merge_tree_conflicts(code, &r.stdout)?;
        self.pairs.insert(key, found.clone());
        Some(found)
    }

    /// Recomputes every pair of [lanes] in the same repo at [heads].
    pub fn compute(&mut self, lanes: &[Lane], heads: &Heads, ignore: &Ignore, now: i64) {
        self.computes += 1;
        let mut found: HashMap<String, BTreeMap<String, (Kind, Vec<String>)>> = HashMap::new();
        // Per repo: each lane with its head and its file set.
        type Seen<'l> = (&'l Lane, String, Vec<String>);
        let mut by_repo: BTreeMap<&str, Vec<Seen>> = BTreeMap::new();
        for l in lanes {
            let Some((Some(head), Some(base))) = heads.get(&(l.thread_id.clone(), l.dir.clone())) else { continue };
            let set: Vec<String> = self.set_of(l, head, base).into_iter().filter(|f| !ignore.skips(f)).collect();
            if !set.is_empty() {
                by_repo.entry(l.dir.as_str()).or_default().push((l, head.clone(), set));
            }
        }
        for (dir, lanes) in &by_repo {
            for (i, (a, a_head, a_set)) in lanes.iter().enumerate() {
                for (b, b_head, b_set) in &lanes[i + 1..] {
                    if a.thread_id == b.thread_id || a_head == b_head {
                        continue;
                    }
                    let theirs: HashSet<&String> = b_set.iter().collect();
                    let shared: Vec<String> = a_set.iter().filter(|f| theirs.contains(f)).cloned().collect();
                    if shared.is_empty() {
                        continue;
                    }
                    // One already holds the other's work: merging them is a fast-forward.
                    if run(dir, &["merge-base", "--is-ancestor", a_head, b_head]).ok || run(dir, &["merge-base", "--is-ancestor", b_head, a_head]).ok
                    {
                        continue;
                    }
                    // A merge that could not be tried is left out rather than called clean.
                    let Some(conflicted) = self.conflicts_of(dir, a_head, b_head) else { continue };
                    let conflicted: Vec<String> = conflicted.into_iter().filter(|f| !ignore.skips(f)).collect();
                    let (kind, files) = if conflicted.is_empty() { (Kind::Overlap, shared) } else { (Kind::Conflict, conflicted) };
                    for (me, other) in [(a, b), (b, a)] {
                        let entry = found.entry(me.thread_id.clone()).or_default().entry(other.thread_id.clone()).or_insert((kind, Vec::new()));
                        if kind > entry.0 {
                            *entry = (kind, Vec::new());
                        }
                        if kind == entry.0 {
                            for f in &files {
                                if !entry.1.contains(f) {
                                    entry.1.push(f.clone());
                                }
                            }
                        }
                    }
                }
            }
        }
        self.result = found
            .into_iter()
            .map(|(id, others)| {
                let mut list: Vec<Overlap> = others.into_iter().map(|(thread_id, (kind, files))| Overlap { thread_id, kind, files }).collect();
                // Conflicts first, then by thread.
                list.sort_by(|x, y| y.kind.cmp(&x.kind).then(x.thread_id.cmp(&y.thread_id)));
                (id, list)
            })
            .collect();
        self.checked_at = Some(now);
        self.computed = Some(heads.clone());
        // Keep the caches to what the heads still name.
        let live: HashSet<&String> = heads.values().flat_map(|(h, b)| [h.as_ref(), b.as_ref()]).flatten().collect();
        self.sets.retain(|(_, b, h), _| live.contains(b) && live.contains(h));
        self.pairs.retain(|(_, a, b), _| live.contains(a) && live.contains(b));
    }
}

/// What a list read shows of one workspace: each thread's overlaps and when
/// they were checked.
#[derive(Clone, Default)]
struct Snapshot {
    result: HashMap<String, Vec<Overlap>>,
    checked_at: Option<i64>,
}

static RADARS: LazyLock<Mutex<HashMap<String, Radar>>> = LazyLock::new(Default::default);
static SNAPSHOTS: LazyLock<Mutex<HashMap<String, Snapshot>>> = LazyLock::new(Default::default);
/// When each workspace's heads were last looked at, and which are being read now.
static POLLED: LazyLock<Mutex<HashMap<String, i64>>> = LazyLock::new(Default::default);
static BUSY: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// Looks at [workspace]'s branch heads, at most every [POLL_MS], and
/// recomputes once they have held still. Blocking: call it off the UI path.
pub fn refresh(workspace: &str, records: &[Value], now: i64) {
    {
        let mut polled = POLLED.locked();
        if polled.get(workspace).is_some_and(|at| now - at < POLL_MS) {
            return;
        }
        if !BUSY.locked().insert(workspace.to_string()) {
            return;
        }
        polled.insert(workspace.to_string(), now);
    }
    // Whatever happens below (a panic included), the radar goes back and the workspace is free again.
    let mut held = Held { workspace, radar: Some(RADARS.locked().remove(workspace).unwrap_or_default()) };
    let radar = held.radar.as_mut().expect("held until dropped");
    let lanes = lanes_of(records);
    let heads = read_heads(&lanes);
    if radar.due(&heads, now) {
        radar.compute(&lanes, &heads, &Ignore::default(), now);
        SNAPSHOTS.locked().insert(workspace.to_string(), Snapshot { result: radar.result.clone(), checked_at: radar.checked_at });
    }
}

/// A workspace's radar taken out for a refresh: put back, and the workspace
/// marked free, when dropped.
struct Held<'a> {
    workspace: &'a str,
    radar: Option<Radar>,
}

impl Drop for Held<'_> {
    fn drop(&mut self) {
        if let Some(radar) = self.radar.take() {
            RADARS.locked().insert(self.workspace.to_string(), radar);
        }
        BUSY.locked().remove(self.workspace);
    }
}

/// [thread]'s overlaps in [workspace] as last computed, and when; None
/// before the first.
pub fn of(workspace: &str, thread: &str) -> Option<(Vec<Overlap>, i64)> {
    let snaps = SNAPSHOTS.locked();
    let snap = snaps.get(workspace)?;
    Some((snap.result.get(thread).cloned().unwrap_or_default(), snap.checked_at?))
}

/// One repo of a land group: where, into what, and its branches.
pub struct Group<'a> {
    pub dir: &'a str,
    pub base: &'a str,
    pub sources: &'a [Source],
}

/// The order a land plan suggests: its thread ids, the conflicts predicted
/// for it and for the given order, and whether the group was over the cap.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Suggestion {
    pub order: Vec<String>,
    pub conflicts: usize,
    pub given_conflicts: usize,
    pub capped: bool,
}

impl Suggestion {
    /// It differs from the given order.
    pub fn differs(&self, given: &[String]) -> bool {
        self.order != given
    }

    pub fn to_json(&self, given: &[String]) -> Value {
        json!({"threadIds": self.order, "conflicts": self.conflicts, "givenConflicts": self.given_conflicts,
            "capped": self.capped, "changed": self.differs(given)})
    }

    /// One line for the plan's text.
    pub fn text(&self, given: &[String]) -> String {
        if self.capped {
            format!("Suggested order: the given one; over {ORDER_CAP} threads the order is not searched.")
        } else if self.differs(given) {
            format!(
                "Suggested order (fewest predicted conflicts, {} instead of {}): {}. Advisory; land in this order by naming the threads in it.",
                self.conflicts,
                self.given_conflicts,
                self.order.join(", ")
            )
        } else {
            format!("Suggested order: the given one; no order predicts fewer conflicts ({}).", self.conflicts)
        }
    }
}

/// The conflicts [land::predict] counts landing [order]'s threads, in
/// that order, in every repo of [groups].
fn conflicts(groups: &[Group], order: &[String]) -> Result<usize, String> {
    let mut total = 0;
    for g in groups {
        let sources: Vec<Source> = order.iter().filter_map(|id| g.sources.iter().find(|s| s.thread_id == *id).cloned()).collect();
        if sources.is_empty() {
            continue;
        }
        total += land::predict(g.dir, g.base, &sources)?.iter().filter(|s| matches!(s, Step::Conflict { .. })).count();
    }
    Ok(total)
}

/// The order of [given]'s threads with the fewest predicted conflicts,
/// found greedily: each next thread is the one whose landing adds the
/// fewest, the given order breaking ties. [first] is held first wherever
/// the given order puts it (a coordinator's own branch, which a land always
/// takes first). [known] is the given order's count when the caller has
/// predicted it already. Kept to the given order when it does no better,
/// and for a group over [ORDER_CAP].
///
/// The search stops as soon as it cannot win: a given order with no
/// conflicts is already best, a thread that adds none is taken without
/// trying the rest, and a prefix as bad as the given order ends it.
pub fn suggest_order(groups: &[Group], given: &[String], known: Option<usize>, first: Option<&str>) -> Result<Suggestion, String> {
    let given_conflicts = match known {
        Some(n) => n,
        None => conflicts(groups, given)?,
    };
    let keep = |capped| Suggestion { order: given.to_vec(), conflicts: given_conflicts, given_conflicts, capped };
    if given.len() > ORDER_CAP {
        return Ok(keep(true));
    }
    if given_conflicts == 0 {
        return Ok(keep(false));
    }
    let mut chosen: Vec<String> = Vec::new();
    let mut rest: Vec<String> = given.to_vec();
    if let Some(at) = first.and_then(|f| rest.iter().position(|id| id == f)) {
        chosen.push(rest.remove(at));
    }
    let mut so_far = if chosen.is_empty() { 0 } else { conflicts(groups, &chosen)? };
    while !rest.is_empty() {
        if so_far >= given_conflicts {
            return Ok(keep(false));
        }
        let mut best: Option<(usize, usize)> = None;
        for (i, id) in rest.iter().enumerate() {
            let mut trial = chosen.clone();
            trial.push(id.clone());
            let n = conflicts(groups, &trial)?;
            if best.is_none_or(|(_, b)| n < b) {
                best = Some((i, n));
            }
            // Adds nothing: no other can do better here.
            if n == so_far {
                break;
            }
        }
        let (i, n) = best.unwrap_or((0, so_far));
        chosen.push(rest.remove(i));
        so_far = n;
    }
    Ok(if so_far < given_conflicts { Suggestion { order: chosen, conflicts: so_far, given_conflicts, capped: false } } else { keep(false) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};
    use std::time::{Duration, Instant};

    fn sh(dir: &str, args: &[&str]) {
        let r = run(dir, args);
        assert!(r.ok, "git {args:?}: {}", r.stderr);
    }

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("cs-overlap-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn repo(root: &Path) -> String {
        let dir = root.join("app");
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_string_lossy().into_owned();
        sh(&d, &["init", "-q", "-b", "main"]);
        sh(&d, &["config", "user.email", "t@example.com"]);
        sh(&d, &["config", "user.name", "T"]);
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\nfour\nfive\n").unwrap();
        std::fs::write(dir.join("Cargo.lock"), "lock\n").unwrap();
        sh(&d, &["add", "."]);
        sh(&d, &["commit", "-qm", "init"]);
        d
    }

    /// A branch [name] off [from] with each file set to its text.
    fn branch(dir: &str, name: &str, from: &str, files: &[(&str, &str)]) {
        sh(dir, &["checkout", "-q", "-b", name, from]);
        for (f, text) in files {
            std::fs::write(Path::new(dir).join(f), text).unwrap();
        }
        sh(dir, &["add", "."]);
        sh(dir, &["commit", "-qm", name]);
        sh(dir, &["checkout", "-q", "main"]);
    }

    fn lane(dir: &str, id: &str) -> Lane {
        Lane { thread_id: id.into(), dir: dir.into(), branch: id.into(), base: "main".into() }
    }

    fn radar_of(lanes: &[Lane]) -> Radar {
        let mut r = Radar::default();
        r.compute(lanes, &read_heads(lanes), &Ignore::default(), 1);
        r
    }

    #[test]
    fn disjoint_threads_do_not_overlap_nor_does_a_shared_lockfile() {
        let root = scratch("disjoint");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("b.txt", "a\n"), ("Cargo.lock", "a\n")]);
        branch(&dir, "b", "main", &[("c.txt", "b\n"), ("Cargo.lock", "b\n")]);
        let r = radar_of(&[lane(&dir, "a"), lane(&dir, "b")]);
        assert!(r.result.is_empty(), "{:?}", r.result);
        assert_eq!(r.merge_trees, 0, "merge-tree runs only for overlapping pairs");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_same_file_changed_apart_is_a_clean_overlap() {
        let root = scratch("clean");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "ONE\ntwo\nthree\nfour\nfive\n")]);
        branch(&dir, "b", "main", &[("a.txt", "one\ntwo\nthree\nfour\nFIVE\n")]);
        let r = radar_of(&[lane(&dir, "a"), lane(&dir, "b")]);
        assert_eq!(r.result["a"], vec![Overlap { thread_id: "b".into(), kind: Kind::Overlap, files: vec!["a.txt".into()] }]);
        assert_eq!(r.result["b"][0].thread_id, "a");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_same_lines_changed_both_ways_is_a_conflict() {
        let root = scratch("conflict");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "A\n"), ("x.txt", "a\n")]);
        branch(&dir, "b", "main", &[("a.txt", "B\n"), ("x.txt", "a\n")]);
        let r = radar_of(&[lane(&dir, "a"), lane(&dir, "b")]);
        assert_eq!(r.result["a"], vec![Overlap { thread_id: "b".into(), kind: Kind::Conflict, files: vec!["a.txt".into()] }]);
        assert_eq!(r.result["b"][0].kind, Kind::Conflict);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_missing_branch_is_left_out() {
        let root = scratch("missing");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "A\n")]);
        let lanes = [lane(&dir, "a"), lane(&dir, "gone")];
        let heads = read_heads(&lanes);
        assert_eq!(heads[&("gone".to_string(), dir.clone())].0, None);
        let r = radar_of(&lanes);
        assert!(r.result.is_empty());
        let given = vec!["a".to_string(), "gone".to_string()];
        let sources = [
            Source { thread_id: "a".into(), title: "a".into(), branch: "a".into() },
            Source { thread_id: "gone".into(), title: "gone".into(), branch: "gone".into() },
        ];
        let s = suggest_order(&[Group { dir: &dir, base: "main", sources: &sources }], &given, None, None).unwrap();
        assert_eq!(s.order, given);
        assert_eq!(s.conflicts, 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_landed_thread_stops_overlapping() {
        let root = scratch("landed");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "ONE\ntwo\nthree\nfour\nfive\n")]);
        branch(&dir, "b", "main", &[("a.txt", "one\ntwo\nthree\nfour\nFIVE\n")]);
        let lanes = [lane(&dir, "a"), lane(&dir, "b")];
        let mut r = radar_of(&lanes);
        assert!(!r.result.is_empty());
        sh(&dir, &["merge", "-q", "--no-ff", "--no-edit", "a"]);
        let heads = read_heads(&lanes);
        r.compute(&lanes, &heads, &Ignore::default(), 2);
        assert!(r.result.is_empty(), "{:?}", r.result);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn pairs_are_cached_by_head_and_recomputes_wait_for_quiet_heads() {
        let root = scratch("cache");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "A\n")]);
        branch(&dir, "b", "main", &[("a.txt", "B\n")]);
        let lanes = [lane(&dir, "a"), lane(&dir, "b")];
        let mut r = Radar::default();
        let h1 = read_heads(&lanes);
        assert!(r.due(&h1, 0), "the first look computes at once");
        r.compute(&lanes, &h1, &Ignore::default(), 0);
        assert_eq!(r.merge_trees, 1);
        assert!(!r.due(&h1, 10_000), "unchanged heads never recompute");
        // Same heads computed again: the pair is not merged again.
        r.compute(&lanes, &h1, &Ignore::default(), 1);
        assert_eq!(r.merge_trees, 1, "cached by the head pair");

        // A new commit on b: not before the heads hold still.
        branch(&dir, "b2", "b", &[("c.txt", "c\n")]);
        sh(&dir, &["branch", "-f", "b", "b2"]);
        let h2 = read_heads(&lanes);
        assert!(!r.due(&h2, 20_000));
        assert!(!r.due(&h2, 20_000 + DEBOUNCE_MS - 1));
        // It moves again meanwhile: the wait starts over.
        branch(&dir, "b3", "b", &[("d.txt", "d\n")]);
        sh(&dir, &["branch", "-f", "b", "b3"]);
        let h3 = read_heads(&lanes);
        assert!(!r.due(&h3, 20_000 + DEBOUNCE_MS));
        assert!(r.due(&h3, 20_000 + 2 * DEBOUNCE_MS));
        r.compute(&lanes, &h3, &Ignore::default(), 20_000 + 2 * DEBOUNCE_MS);
        assert_eq!(r.merge_trees, 2);
        assert_eq!(r.checked_at, Some(20_000 + 2 * DEBOUNCE_MS));
        let _ = std::fs::remove_dir_all(&root);
    }

    fn src(id: &str) -> Source {
        Source { thread_id: id.into(), title: id.into(), branch: id.into() }
    }

    #[test]
    fn the_order_with_fewer_conflicts_is_suggested() {
        // a was cut before main moved and conflicts with it; b merged a in and
        // resolved it. a then b conflicts; b then a lands both clean.
        let root = scratch("order");
        let dir = repo(&root);
        branch(&dir, "a", "main", &[("a.txt", "A\n")]);
        std::fs::write(Path::new(&dir).join("a.txt"), "MAIN\n").unwrap();
        sh(&dir, &["commit", "-qam", "main moves"]);
        sh(&dir, &["checkout", "-q", "-b", "b", "main"]);
        let _ = run(&dir, &["merge", "-q", "--no-edit", "a"]);
        std::fs::write(Path::new(&dir).join("a.txt"), "A and MAIN\n").unwrap();
        sh(&dir, &["commit", "-qam", "b resolves a"]);
        sh(&dir, &["checkout", "-q", "main"]);

        let sources = [src("a"), src("b")];
        let groups = [Group { dir: &dir, base: "main", sources: &sources }];
        let ab = vec!["a".to_string(), "b".to_string()];
        let ba = vec!["b".to_string(), "a".to_string()];
        assert_eq!(conflicts(&groups, &ab).unwrap(), 1);
        assert_eq!(conflicts(&groups, &ba).unwrap(), 0);
        let s = suggest_order(&groups, &ab, None, None).unwrap();
        assert_eq!(s, Suggestion { order: ba.clone(), conflicts: 0, given_conflicts: 1, capped: false });
        assert!(s.differs(&ab));
        assert!(s.text(&ab).contains("fewest predicted conflicts"));
        // Already the best: kept.
        assert!(!suggest_order(&groups, &ba, None, None).unwrap().differs(&ba));
        // The lead held first: nothing better.
        assert_eq!(suggest_order(&groups, &ab, None, Some("a")).unwrap().order, ab);
        // A count the caller already has is trusted: none given, nothing searched.
        let s = suggest_order(&groups, &ab, Some(0), None).unwrap();
        assert_eq!((s.order, s.given_conflicts), (ab.clone(), 0));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_group_over_the_cap_keeps_its_order_quickly() {
        let root = scratch("cap");
        let dir = repo(&root);
        let ids: Vec<String> = (0..20).map(|i| format!("t{i:02}")).collect();
        for id in &ids {
            // Every one conflicts with every other.
            branch(&dir, id, "main", &[("a.txt", &format!("{id}\n"))]);
        }
        let sources: Vec<Source> = ids.iter().map(|id| src(id)).collect();
        let groups = [Group { dir: &dir, base: "main", sources: &sources }];
        let mut given = ids.clone();
        given.reverse();
        let started = Instant::now();
        let s = suggest_order(&groups, &given, None, None).unwrap();
        assert!(s.capped);
        assert_eq!(s.order, given);
        assert_eq!(s.conflicts, 19);
        assert!(started.elapsed() < Duration::from_secs(30), "one predict, not a search");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn lockfiles_and_generated_output_are_ignored() {
        let i = Ignore::default();
        assert!(i.skips("Cargo.lock"));
        assert!(i.skips("client/package-lock.json"));
        assert!(i.skips("src/api/generated/types.ts"));
        assert!(i.skips("lib/model.g.dart"));
        assert!(!i.skips("src/lock.rs"));
        assert!(!i.skips("generated.md"));
    }
}
