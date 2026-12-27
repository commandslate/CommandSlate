// The wake rules, and every thread that is never tidied away.

use std::path::PathBuf;
use std::process::Command;

use super::*;

/// 2026-06-15T12:00:00Z.
const NOW: i64 = 1_781_524_800_000;
const RULES: Rules = Rules { merged: true, quiet_days: Some(30) };

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Scratch {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!("cs-shelf-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        Scratch(dir)
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Space(#[allow(dead_code)] Scratch, PathBuf);

fn space(records: Value) -> Space {
    let dir = Scratch::new();
    let ws = dir.0.join("workspaces").join("board");
    std::fs::create_dir_all(&ws).unwrap();
    threads::seed_threads(&ws, &records.to_string());
    Space(dir, ws)
}

impl Space {
    fn get(&self, id: &str) -> Value {
        threads::read_threads(&self.1).unwrap().into_iter().find(|r| r["id"] == id).unwrap()
    }

    fn put(&self, id: &str, key: &str, value: Value) {
        threads::update_thread(&self.1, id, |mut r| {
            r[key] = value;
            r
        })
        .unwrap();
    }

    fn settle(&self, lives: &Lives, now: i64) -> Vec<(String, &'static str)> {
        settle(&self.1, lives, now).unwrap().into_iter().map(|m| (m.id, m.why)).collect()
    }

    fn snoozed(&self, id: &str) -> bool {
        self.get(id).get(SNOOZED).is_some()
    }

    fn tidied(&self, id: &str) -> bool {
        self.get(id).get(TIDIED).is_some()
    }
}

/// A coordinator `top` with a sub-thread `sub` and that one's `deep`, and a
/// thread of its own `other`, all quiet since the start of the year.
fn team() -> Space {
    let r = |id: &str, parent: Option<&str>| {
        let mut r = json!({"id": id, "title": id, "createdAt": "2026-01-01T00:00:00.000Z"});
        if let Some(parent) = parent {
            r["parentId"] = parent.into();
        }
        r
    };
    space(json!([r("top", None), r("sub", Some("top")), r("deep", Some("sub")), r("other", None)]))
}

fn idle() -> Lives {
    Lives::new()
}

fn waiting(id: &str, on: &[&str]) -> Lives {
    Lives::from([(id.to_string(), Now { working: false, waiting: on.iter().map(|w| w.to_string()).collect() })])
}

fn working(id: &str) -> Lives {
    Lives::from([(id.to_string(), Now { working: true, waiting: Vec::new() })])
}

#[test]
fn a_snooze_ends_at_its_time_and_only_then() {
    let s = team();
    snooze(&s.1, "other", NOW + HOUR_MS, &idle(), NOW).unwrap();
    assert!(s.settle(&idle(), NOW + HOUR_MS - 1).is_empty());
    assert!(s.snoozed("other"));
    // Agents that work or finish out of sight do not end it.
    assert!(s.settle(&working("other"), NOW + 1).is_empty());
    turn_started(&s.1, "other", NOW + 2).unwrap();
    s.put("other", "lastWorkedAt", json!("2026-06-15T12:10:00.000Z"));
    assert!(s.settle(&idle(), NOW + 3).is_empty());
    assert_eq!(s.settle(&idle(), NOW + HOUR_MS), [("other".to_string(), "time")]);
    assert!(!s.snoozed("other"));
    assert_eq!(s.get("other")[RELISTED], json!({"at": NOW + HOUR_MS, "why": "time"}));
    // Once: a clock put back after it does not snooze it again.
    assert!(s.settle(&idle(), NOW).is_empty());
    assert!(!s.snoozed("other"));
}

#[test]
fn a_time_slept_or_shut_down_through_ends_it_late_not_never() {
    let s = team();
    snooze(&s.1, "other", NOW + HOUR_MS, &idle(), NOW).unwrap();
    // Nothing of it is in memory: only the stored record and the clock.
    assert_eq!(s.settle(&idle(), NOW + 9 * DAY_MS), [("other".to_string(), "time")]);
}

#[test]
fn a_clock_put_back_does_not_snooze_for_longer_than_asked() {
    let s = team();
    // Asked while the clock read ten years ahead, which was then put right.
    let ahead = NOW + 3650 * DAY_MS;
    snooze(&s.1, "other", ahead + HOUR_MS, &idle(), ahead).unwrap();
    assert!(s.settle(&idle(), NOW).is_empty());
    assert_eq!(s.get("other")[SNOOZED]["until"], NOW + HOUR_MS);
    assert_eq!(s.settle(&idle(), NOW + HOUR_MS), [("other".to_string(), "time")]);
    // A clock corrected by seconds leaves the time as it was picked.
    snooze(&s.1, "top", NOW + HOUR_MS, &idle(), NOW).unwrap();
    s.settle(&idle(), NOW - 30_000);
    assert_eq!(s.get("top")[SNOOZED]["until"], NOW + HOUR_MS);
}

#[test]
fn something_new_for_the_operator_ends_a_snooze_and_what_waited_does_not() {
    let s = team();
    s.put("other", "needsYou", json!("Pick a rollout"));
    snooze(&s.1, "other", NOW + DAY_MS, &waiting("other", &["q1"]), NOW).unwrap();
    assert!(s.settle(&waiting("other", &["q1"]), NOW + 1).is_empty(), "both already waited");
    assert_eq!(s.settle(&waiting("other", &["q2"]), NOW + 2), [("other".to_string(), "needsYou")], "a question asked since");

    snooze(&s.1, "other", NOW + DAY_MS, &idle(), NOW).unwrap();
    s.put("other", "needsYou", json!("Now this"));
    assert_eq!(s.settle(&idle(), NOW + 3), [("other".to_string(), "needsYou")]);
}

#[test]
fn a_failed_turn_ends_a_snooze_once() {
    let s = team();
    snooze(&s.1, "other", NOW + DAY_MS, &idle(), NOW).unwrap();
    turn_failed(&s.1, "other", NOW + 5).unwrap();
    assert_eq!(s.settle(&idle(), NOW + 6), [("other".to_string(), "failed")]);
    // Snoozed over the failure it shows, it stays until another.
    snooze(&s.1, "other", NOW + DAY_MS, &idle(), NOW + 7).unwrap();
    assert!(s.settle(&idle(), NOW + 8).is_empty());
    turn_failed(&s.1, "other", NOW + 9).unwrap();
    assert_eq!(s.settle(&idle(), NOW + 10), [("other".to_string(), "failed")]);
}

#[test]
fn a_coordinator_and_its_sub_threads_snooze_and_wake_as_one() {
    let s = team();
    // Asked of the deepest, it is the top thread that holds it.
    assert_eq!(snooze(&s.1, "deep", NOW + DAY_MS, &idle(), NOW).unwrap()["id"], "top");
    assert!(s.snoozed("top") && !s.snoozed("deep") && !s.snoozed("other"));
    let mut ids = shelved_ids(&threads::read_threads(&s.1).unwrap());
    ids.sort();
    assert_eq!(ids, ["deep", "sub", "top"]);
    assert_eq!(s.settle(&waiting("deep", &["q1"]), NOW + 1), [("top".to_string(), "needsYou")]);
    // The operator writing to any of them brings them all back.
    snooze(&s.1, "top", NOW + DAY_MS, &idle(), NOW).unwrap();
    assert_eq!(wanted(&s.1, "sub", "replied", NOW + 2).unwrap().as_deref(), Some("top"));
    assert!(!s.snoozed("top"));
}

#[test]
fn a_snooze_is_for_a_time_ahead_and_for_an_open_thread() {
    let s = team();
    assert!(snooze(&s.1, "other", NOW, &idle(), NOW).is_err());
    assert!(snooze(&s.1, "other", NOW + 400 * DAY_MS, &idle(), NOW).is_err());
    s.put("other", "archivedAt", json!("2026-02-01T00:00:00.000"));
    assert!(snooze(&s.1, "other", NOW + HOUR_MS, &idle(), NOW).is_err());
    // One pinned or archived by hand leaves the shelf.
    snooze(&s.1, "top", NOW + HOUR_MS, &idle(), NOW).unwrap();
    assert!(threads::pin_thread(&s.1, "top", true).unwrap().get(SNOOZED).is_none());
    // A mark that cannot be read is over, not forever.
    s.put("sub", "parentId", Value::Null);
    s.put("sub", SNOOZED, json!({"until": "soon"}));
    assert_eq!(s.settle(&idle(), NOW), [("sub".to_string(), "time")]);
}

/// Every member's work, clean and with nothing of its own.
fn clean() -> HashMap<String, Work> {
    ["top", "sub", "deep", "other"].map(|id| (id.to_string(), Work::default())).into()
}

fn landed(id: &str) -> HashMap<String, Work> {
    let mut work = clean();
    work.insert(id.into(), Work { landed: true, ..Work::default() });
    work
}

/// Runs the rules over the space as the engine's pass does.
fn pass(s: &Space, lives: &Lives, work: &HashMap<String, Work>, rules: Rules, now: i64) -> Vec<String> {
    let records = threads::read_threads(&s.1).unwrap();
    let due = candidates(&records, lives, rules, |id| work.get(id).is_some_and(|w| w.landed), now);
    due.into_iter().filter(|ids| tidy(&s.1, &ids[0], lives, work, Some(rules), now).unwrap().is_some()).map(|ids| ids[0].clone()).collect()
}

#[test]
fn a_quiet_family_is_tidied_and_says_why_and_comes_back_on_activity() {
    let s = team();
    // One sub-thread worked last week: the whole family is not quiet yet.
    s.put("deep", "lastWorkedAt", json!("2026-06-08T12:00:00.000Z"));
    assert_eq!(pass(&s, &idle(), &clean(), RULES, NOW), ["other"]);
    assert_eq!(s.get("other")[TIDIED]["why"], "quiet");
    assert_eq!(s.get("other")[TIDIED]["days"], 30);
    assert!(pass(&s, &idle(), &clean(), RULES, NOW + 1).is_empty());
    assert!(s.settle(&idle(), NOW + 2).is_empty(), "it stays while nothing happens");
    // A turn brings it back, and quiet counts from then.
    assert_eq!(turn_started(&s.1, "other", NOW + 3).unwrap(), ["other"]);
    assert!(!s.tidied("other"));
    assert!(pass(&s, &idle(), &clean(), RULES, NOW + 20 * DAY_MS).iter().all(|id| id != "other"));

    assert_eq!(pass(&s, &idle(), &clean(), RULES, NOW + 25 * DAY_MS), ["top"]);
    assert_eq!(s.settle(&working("deep"), NOW + 25 * DAY_MS + 1), [("top".to_string(), "activity")]);
}

#[test]
fn a_merged_family_is_tidied_an_hour_after_and_only_once_for_a_merge() {
    let s = team();
    let rules = Rules { merged: true, quiet_days: None };
    s.put("other", "lastWorkedAt", json!("2026-06-15T11:30:00.000Z"));
    assert!(pass(&s, &idle(), &landed("other"), rules, NOW).is_empty(), "it worked half an hour ago");
    assert_eq!(pass(&s, &idle(), &landed("other"), rules, NOW + HOUR_MS), ["other"]);
    assert_eq!(s.get("other")[TIDIED]["why"], "merged");
    // Put back by hand, the same merge does not take it again; a later one does.
    bring_back(&s.1, "other", TIDIED, NOW + 2 * HOUR_MS).unwrap();
    assert!(pass(&s, &idle(), &landed("other"), rules, NOW + 40 * DAY_MS).is_empty());
    let mut again = landed("other");
    again.get_mut("other").unwrap().landed_at = Some(NOW + 41 * DAY_MS);
    assert_eq!(pass(&s, &idle(), &again, rules, NOW + 42 * DAY_MS), ["other"]);
    // A sub-thread with work still to land keeps the family.
    let mut half = landed("sub");
    half.get_mut("deep").unwrap().unlanded = true;
    assert!(pass(&s, &idle(), &half, rules, NOW).is_empty());
    assert_eq!(pass(&s, &idle(), &landed("sub"), rules, NOW), ["top"]);
    // Switched off, nothing goes.
    let s = team();
    assert!(pass(&s, &idle(), &landed("other"), Rules { merged: false, quiet_days: None }, NOW).is_empty());
}

/// That `other` stays whatever the rules say, asked for by hand too, and so
/// does a family with [mark] on its deepest thread.
fn never(why: &str, mark: impl Fn(&Space, &str), lives: impl Fn(&str) -> Lives, change: impl Fn(&mut Work)) {
    for (id, top) in [("other", "other"), ("deep", "top")] {
        let s = team();
        mark(&s, id);
        let mut work = landed(id);
        change(work.get_mut(id).unwrap());
        let went = pass(&s, &lives(id), &work, RULES, NOW);
        assert!(!went.iter().any(|w| w == top), "{why}: {top} was tidied away");
        // The same facts read only as it is written, after it was picked.
        assert_eq!(tidy(&s.1, id, &lives(id), &work, Some(RULES), NOW).unwrap(), None, "{why}");
        let asked = tidy(&s.1, id, &lives(id), &work, None, NOW).unwrap_err();
        assert_eq!(asked, (ERROR_THREAD_KEPT, why.to_string()));
        assert!(!s.tidied(top));
    }
}

#[test]
fn a_thread_at_work_is_never_tidied() {
    never("working", |_, _| {}, working, |_| {});
    let tree = json!([{"path": "/w", "setupState": "running"}]);
    never("working", |s, id| s.put(id, "worktrees", tree.clone()), |_| idle(), |_| {});
}

#[test]
fn a_thread_waiting_on_the_operator_is_never_tidied() {
    never("waiting", |_, _| {}, |id| waiting(id, &["q1"]), |_| {});
    never("waiting", |s, id| s.put(id, "needsYou", json!("Pick one")), |_| idle(), |_| {});
    never("waiting", |s, id| s.put(id, threads::ATTEMPT_GROUP, json!("a")), |_| idle(), |_| {});
    // A failure nobody has seen to: the rules leave it, the operator may not.
    let s = team();
    turn_failed(&s.1, "other", NOW - 90 * DAY_MS).unwrap();
    assert_eq!(pass(&s, &idle(), &landed("other"), RULES, NOW), ["top"]);
    assert!(tidy(&s.1, "other", &idle(), &clean(), None, NOW).unwrap().is_some());
}

#[test]
fn a_pinned_snoozed_or_watched_thread_is_never_tidied() {
    never("pinned", |s, id| s.put(id, "pinned", json!(true)), |_| idle(), |_| {});
    never("watching", |s, id| s.put(id, crate::pr_watch::WATCH, json!("2026-01-01T00:00:00Z")), |_| idle(), |_| {});
    never("snoozed", |s, id| drop(snooze(&s.1, id, NOW + DAY_MS, &idle(), NOW).unwrap()), |_| idle(), |_| {});
}

#[test]
fn work_only_here_is_never_tidied() {
    never("uncommitted", |_, _| {}, |_| idle(), |w| w.uncommitted = true);
    never("unpushed", |_, _| {}, |_| idle(), |w| w.unpushed = true);
    never("unknown", |_, _| {}, |_| idle(), |w| w.unknown = true);
    // A sub-thread nobody read the work of.
    let s = team();
    let mut work = clean();
    work.remove("deep");
    assert_eq!(tidy(&s.1, "top", &idle(), &work, None, NOW).unwrap_err().1, "unknown");
}

#[test]
fn tidying_changes_nothing_but_where_it_is_listed() {
    let s = team();
    let before = s.get("other");
    tidy(&s.1, "other", &idle(), &clean(), None, NOW).unwrap();
    let mut after = s.get("other");
    assert_eq!(after[TIDIED]["why"], "asked");
    after.as_object_mut().unwrap().shift_remove(TIDIED);
    assert_eq!(after, before);
    // Restored from the Archive or unpinned, an old thread stays a while.
    threads::archive_thread(&s.1, "other", true).unwrap();
    threads::archive_thread(&s.1, "other", false).unwrap();
    let now = crate::questions::now_ms();
    assert!(pass(&s, &idle(), &clean(), RULES, now).iter().all(|id| id != "other"));
}

/// A repo with a bare origin, and a thread's worktree of it on `work`.
struct Repo {
    _dir: Scratch,
    repo: PathBuf,
    tree: PathBuf,
    record: Value,
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn commit(dir: &Path, file: &str) {
    std::fs::write(dir.join(file), file).unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", file]);
}

fn repo() -> Repo {
    let dir = Scratch::new();
    let root = std::fs::canonicalize(&dir.0).unwrap();
    let (origin, repo, tree) = (root.join("origin.git"), root.join("repo"), root.join("tree"));
    git(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
    git(&root, &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
    commit(&repo, "first");
    git(&repo, &["remote", "add", "origin", origin.to_str().unwrap()]);
    git(&repo, &["push", "-q", "-u", "origin", "main"]);
    git(&repo, &["worktree", "add", "-q", "-b", "work", tree.to_str().unwrap()]);
    let folder = repo.to_string_lossy().into_owned();
    let record = json!({"id": "t", "folders": [folder], "worktrees": [{
        "folder": folder, "path": tree, "branch": "work", "baseBranch": "main", "baseCommit": git(&repo, &["rev-parse", "main"]),
    }]});
    Repo { _dir: dir, repo, tree, record }
}

impl Repo {
    fn work(&self) -> Work {
        work_of(&self.record, crate::git::Reads { native: true, local_base: false }, |_| None)
    }
}

#[test]
fn git_says_what_is_only_here() {
    let r = repo();
    assert_eq!(r.work(), Work::default(), "a fresh worktree has nothing of its own");
    std::fs::write(r.tree.join("new"), "x").unwrap();
    assert!(r.work().uncommitted, "an untracked file counts");
    commit(&r.tree, "new");
    assert!(r.work().unpushed && !r.work().uncommitted);
    git(&r.tree, &["push", "-q", "-u", "origin", "work"]);
    let pushed = r.work();
    assert!(!pushed.unpushed && !pushed.landed && pushed.unlanded, "{pushed:?}");
    // Its own branch still holds a commit the checkout has moved off.
    commit(&r.tree, "more");
    git(&r.tree, &["checkout", "-q", "--detach", "origin/main"]);
    assert!(r.work().unpushed);
}

#[test]
fn a_squash_that_took_the_branch_off_origin_has_landed_and_a_local_merge_has_not() {
    let r = repo();
    commit(&r.tree, "a");
    commit(&r.tree, "b");
    // Merged into the local trunk alone, it is still only here.
    git(&r.repo, &["merge", "-q", "--squash", "work"]);
    git(&r.repo, &["commit", "-q", "-m", "squashed"]);
    assert!(r.work().landed && r.work().unpushed, "{:?}", r.work());
    git(&r.repo, &["push", "-q", "origin", "main"]);
    let on_origin = r.work();
    assert!(on_origin.landed && !on_origin.unpushed && !on_origin.unlanded, "{on_origin:?}");
    assert!(on_origin.landed_at.is_some());
}

#[test]
fn a_checkout_that_cannot_be_read_is_not_clean() {
    let r = repo();
    git(&r.repo, &["worktree", "remove", r.tree.to_str().unwrap()]);
    assert!(r.work().unknown);
}
