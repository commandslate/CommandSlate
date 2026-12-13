use super::*;
use std::path::PathBuf;
use std::process::Command;

const MIN: Duration = Duration::from_secs(60);

// ---------------------------------------------------------------- schedule

#[test]
fn a_repo_with_an_open_thread_is_fetched_every_five_minutes_and_any_other_every_thirty() {
    assert_eq!(interval(true), 5 * MIN);
    assert_eq!(interval(false), 30 * MIN);
    let (mut s, t0) = (Schedule::default(), Instant::now());
    assert!(s.due("a", true, t0) && s.due("a", false, t0), "never tried is due at once");
    s.record("a", Tried::Fetched, t0);
    assert!(!s.due("a", true, t0 + 4 * MIN));
    assert!(s.due("a", true, t0 + 5 * MIN), "open thread: five minutes");
    assert!(!s.due("a", false, t0 + 29 * MIN));
    assert!(s.due("a", false, t0 + 30 * MIN), "no open thread: thirty minutes");
    assert!(s.due("b", false, t0 + MIN), "each repo keeps its own clock");
}

#[test]
fn a_failed_fetch_backs_off_doubling_up_to_a_cap_and_a_success_resets_it() {
    assert_eq!(backoff(5 * MIN, 0), 5 * MIN);
    assert_eq!(backoff(5 * MIN, 1), 10 * MIN);
    assert_eq!(backoff(5 * MIN, 2), 20 * MIN);
    assert_eq!(backoff(5 * MIN, 10), MAX_BACKOFF);
    assert_eq!(backoff(5 * MIN, u32::MAX), MAX_BACKOFF, "no overflow");
    assert_eq!(backoff(MAX_BACKOFF * 2, 3), MAX_BACKOFF * 2, "never sooner than the interval");

    let (mut s, t0) = (Schedule::default(), Instant::now());
    s.record("a", Tried::Failed, t0);
    assert_eq!(s.failures("a"), 1);
    assert!(!s.due("a", true, t0 + 5 * MIN), "one failure: ten minutes");
    assert!(s.due("a", true, t0 + 10 * MIN));
    let t1 = t0 + 10 * MIN;
    s.record("a", Tried::Failed, t1);
    assert!(!s.due("a", true, t1 + 19 * MIN), "two failures: twenty minutes");
    assert!(s.due("a", true, t1 + 20 * MIN));
    let t2 = t1 + 20 * MIN;
    s.record("a", Tried::Fetched, t2);
    assert_eq!(s.failures("a"), 0);
    assert!(s.due("a", true, t2 + 5 * MIN), "back to five minutes");
}

#[test]
fn a_skipped_repo_stays_due() {
    let (mut s, t0) = (Schedule::default(), Instant::now());
    s.record("a", Tried::Skipped, t0);
    assert!(s.due("a", true, t0), "busy is no try: the next tick tries again");
    s.record("a", Tried::Fetched, t0);
    s.record("a", Tried::Skipped, t0 + 6 * MIN);
    assert!(s.due("a", true, t0 + 6 * MIN));
}

// ---------------------------------------------------------------- repos

/// A bare origin, the project's checkout of it and a second clone that
/// pushes, under a fresh temp folder.
struct Repos {
    root: PathBuf,
    here: PathBuf,
    there: PathBuf,
}

impl Drop for Repos {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn repos(tag: &str) -> Repos {
    let root = std::env::temp_dir().join(format!("cs-bgfetch-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let (origin, here, there) = (root.join("origin.git"), root.join("here"), root.join("there"));
    run(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
    run(&root, &["clone", "-q", origin.to_str().unwrap(), here.to_str().unwrap()]);
    write(&here, "base.txt", "base\n");
    commit(&here, "base");
    run(&here, &["push", "-q", "-u", "origin", "HEAD:main"]);
    run(&root, &["clone", "-q", origin.to_str().unwrap(), there.to_str().unwrap()]);
    Repos { root, here, there }
}

fn run(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?} in {}: {}", dir.display(), String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn write(dir: &Path, name: &str, text: &str) {
    std::fs::write(dir.join(name), text).unwrap();
}

fn commit(dir: &Path, message: &str) {
    run(dir, &["add", "."]);
    run(dir, &["commit", "-q", "-m", message]);
}

/// A commit on origin's main, pushed from the other clone.
fn push_upstream(r: &Repos, name: &str) {
    run(&r.there, &["pull", "-q", "--ff-only"]);
    write(&r.there, name, "theirs\n");
    commit(&r.there, name);
    run(&r.there, &["push", "-q", "origin", "HEAD:main"]);
}

fn origin_main(dir: &Path) -> String {
    run(dir, &["rev-parse", "refs/remotes/origin/main"])
}

/// [r] as a linked repo with one open thread on [branch] in a worktree.
fn linked(r: &Repos, branch: &str) -> Repo {
    let path = r.root.join(format!("wt-{branch}"));
    run(&r.here, &["worktree", "add", "-q", "-b", branch, path.to_str().unwrap()]);
    Repo {
        key: crate::worktrees::normalize_folder(&r.here.to_string_lossy()),
        dir: r.here.to_string_lossy().into_owned(),
        workspaces: vec!["/ws".into()],
        threads: vec![OpenThread {
            workspace: "/ws".into(),
            id: "t1".into(),
            branch: branch.into(),
            path: path.to_string_lossy().into_owned(),
            base: None,
        }],
    }
}

/// A pass over a busy checkout fetches nothing and leaves the tree exactly
/// as it was: HEAD, the files and the marker git left.
fn assert_left_alone(r: &Repos, repo: &Repo, expect: &str, marker: &Path) {
    push_upstream(r, "upstream.txt");
    let (head, seen) = (run(&r.here, &["rev-parse", "HEAD"]), origin_main(&r.here));
    let done = pass(repo, true);
    assert_eq!(done.skipped, Some(expect));
    assert_eq!(done.tried(), Tried::Skipped);
    assert!(done.changed.is_empty() && done.landed.is_empty());
    assert_eq!(run(&r.here, &["rev-parse", "HEAD"]), head, "HEAD not moved");
    assert_eq!(origin_main(&r.here), seen, "not even fetched");
    assert!(!r.here.join("upstream.txt").exists(), "no file pulled in");
    assert!(marker.exists(), "git's own marker left where it was");
}

#[test]
fn a_checkout_mid_rebase_is_never_touched() {
    let r = repos("rebase");
    let repo = linked(&r, "feat");
    let marker = PathBuf::from(run(&r.here, &["rev-parse", "--absolute-git-dir"])).join("rebase-merge");
    std::fs::create_dir_all(&marker).unwrap();
    assert_eq!(crate::remote_sync::busy(&r.here), Some("rebase"));
    assert_left_alone(&r, &repo, "rebase", &marker);
    // rebase-apply (git am, an old-style rebase) too.
    std::fs::remove_dir_all(&marker).unwrap();
    let apply = marker.with_file_name("rebase-apply");
    std::fs::create_dir_all(&apply).unwrap();
    assert_eq!(crate::remote_sync::busy(&r.here), Some("rebase"));
}

#[test]
fn a_checkout_mid_merge_is_never_touched() {
    let r = repos("merge");
    let repo = linked(&r, "feat");
    let head = run(&r.here, &["rev-parse", "HEAD"]);
    let marker = PathBuf::from(run(&r.here, &["rev-parse", "--absolute-git-dir"])).join("MERGE_HEAD");
    std::fs::write(&marker, format!("{head}\n")).unwrap();
    assert_eq!(crate::remote_sync::busy(&r.here), Some("merge"));
    assert_left_alone(&r, &repo, "merge", &marker);
}

#[test]
fn a_checkout_with_a_cherry_pick_or_revert_open_is_never_touched() {
    let r = repos("pick");
    let repo = linked(&r, "feat");
    let head = run(&r.here, &["rev-parse", "HEAD"]);
    let git_dir = PathBuf::from(run(&r.here, &["rev-parse", "--absolute-git-dir"]));
    std::fs::write(git_dir.join("REVERT_HEAD"), format!("{head}\n")).unwrap();
    assert_eq!(crate::remote_sync::busy(&r.here), Some("revert"));
    std::fs::remove_file(git_dir.join("REVERT_HEAD")).unwrap();
    let marker = git_dir.join("CHERRY_PICK_HEAD");
    std::fs::write(&marker, format!("{head}\n")).unwrap();
    assert_left_alone(&r, &repo, "cherry-pick", &marker);
}

#[test]
fn a_checkout_whose_index_is_locked_is_never_touched() {
    let r = repos("lock");
    let repo = linked(&r, "feat");
    let marker = PathBuf::from(run(&r.here, &["rev-parse", "--absolute-git-dir"])).join("index.lock");
    std::fs::write(&marker, "").unwrap();
    assert_eq!(crate::remote_sync::busy(&r.here), Some("index.lock"));
    assert_left_alone(&r, &repo, "index.lock", &marker);
}

#[test]
fn a_worktree_reads_its_own_markers_not_another_checkouts() {
    let r = repos("wt");
    let repo = linked(&r, "feat");
    let wt = PathBuf::from(&repo.threads[0].path);
    let wt_git = PathBuf::from(run(&wt, &["rev-parse", "--absolute-git-dir"]));
    std::fs::write(wt_git.join("index.lock"), "").unwrap();
    assert_eq!(crate::remote_sync::busy(&wt), Some("index.lock"));
    assert_eq!(crate::remote_sync::busy(&r.here), None, "the project's checkout is idle");
}

#[test]
fn an_idle_checkout_is_not_busy() {
    let r = repos("idle");
    assert_eq!(crate::remote_sync::busy(&r.here), None);
    assert_eq!(crate::remote_sync::busy(&r.root), None, "not a repo: nothing to protect");
}

// ---------------------------------------------------------------- passes

fn named(ids: &[&str]) -> Vec<(String, String)> {
    ids.iter().map(|id| ("/ws".to_string(), id.to_string())).collect()
}

fn landed_ids(done: &Pass) -> Vec<&str> {
    done.landed.iter().map(|(_, id, _)| id.as_str()).collect()
}

#[test]
fn threads_are_named_only_when_the_fetch_moved_origin_trunk() {
    let r = repos("moved");
    let repo = linked(&r, "feat");

    let done = pass(&repo, true);
    assert_eq!(done, Pass::default(), "nothing new upstream: no notice");

    // Another branch moving is not the trunk moving.
    write(&r.there, "side.txt", "side\n");
    commit(&r.there, "side");
    run(&r.there, &["push", "-q", "origin", "HEAD:side"]);
    run(&r.there, &["reset", "-q", "--hard", "HEAD~1"]);
    let done = pass(&repo, true);
    assert!(done.failed.is_none());
    assert!(done.moved.is_empty() && done.changed.is_empty(), "{done:?}");
    assert!(run(&r.here, &["branch", "-r"]).contains("origin/side"), "it was fetched all the same");

    let before = origin_main(&r.here);
    push_upstream(&r, "upstream.txt");
    let done = pass(&repo, true);
    let after = origin_main(&r.here);
    assert_ne!(before, after);
    assert_eq!(done.moved, [("main".to_string(), Some(before), after)]);
    assert_eq!(done.changed, named(&["t1"]));
    assert!(done.landed.is_empty(), "the thread's work is not in the trunk");
    assert!(r.here.join("upstream.txt").exists(), "the clean checkout fast-forwarded, as sync does");

    assert_eq!(pass(&repo, true), Pass::default(), "fetched again with nothing new: no notice");
}

#[test]
fn with_keep_repos_up_to_date_off_it_only_fetches() {
    let r = repos("fetchonly");
    let repo = linked(&r, "feat");
    let head = run(&r.here, &["rev-parse", "HEAD"]);
    let local_main = run(&r.here, &["rev-parse", "refs/heads/main"]);
    push_upstream(&r, "upstream.txt");

    let done = pass(&repo, false);
    assert!(done.failed.is_none() && done.skipped.is_none(), "{done:?}");
    assert_eq!(done.changed, named(&["t1"]), "the move is still told");
    assert_ne!(origin_main(&r.here), local_main, "fetched");
    assert_eq!(run(&r.here, &["rev-parse", "HEAD"]), head, "HEAD not moved");
    assert_eq!(run(&r.here, &["rev-parse", "refs/heads/main"]), local_main, "the trunk not moved");
    assert!(!r.here.join("upstream.txt").exists(), "no file pulled into the working tree");
    assert_eq!(run(&r.here, &["status", "--porcelain", "--untracked-files=no"]), "", "the tree as it was");
}

#[test]
fn a_thread_merged_on_the_hosts_website_is_spotted_as_landed() {
    let r = repos("landed");
    let mut repo = linked(&r, "feat");
    let wt = PathBuf::from(&repo.threads[0].path);
    write(&wt, "feat.txt", "feat\n");
    commit(&wt, "feat");
    run(&wt, &["push", "-q", "origin", "feat"]);
    // A second thread whose work is not merged.
    let other = linked(&r, "other");
    let owt = PathBuf::from(&other.threads[0].path);
    write(&owt, "other.txt", "other\n");
    commit(&owt, "other");
    repo.threads.push(OpenThread { id: "t2".into(), ..other.threads[0].clone() });

    // The website's merge button: a merge commit on main.
    run(&r.there, &["fetch", "-q", "origin"]);
    run(&r.there, &["merge", "-q", "--no-ff", "-m", "Merge feat", "origin/feat"]);
    run(&r.there, &["push", "-q", "origin", "HEAD:main"]);

    let done = pass(&repo, true);
    assert_eq!(landed_ids(&done), ["t1"]);
    assert_eq!(done.changed.len(), 2, "both threads' rows are told");
    assert!(pass(&repo, true).landed.is_empty(), "said once, not on every fetch");
}

#[test]
fn a_squash_merge_on_the_website_counts_as_landed() {
    let r = repos("squash");
    let repo = linked(&r, "feat");
    let wt = PathBuf::from(&repo.threads[0].path);
    write(&wt, "a.txt", "a\n");
    commit(&wt, "a");
    write(&wt, "b.txt", "b\n");
    commit(&wt, "b");
    run(&wt, &["push", "-q", "origin", "feat"]);

    // Squash and merge: one new commit on main, the branch's tip in none of its history.
    run(&r.there, &["fetch", "-q", "origin"]);
    run(&r.there, &["merge", "-q", "--squash", "origin/feat"]);
    run(&r.there, &["commit", "-q", "-m", "feat (#1)"]);
    run(&r.there, &["push", "-q", "origin", "HEAD:main"]);

    // Fetch only, so the local trunk cannot be what says it landed.
    let done = pass(&repo, false);
    assert_eq!(landed_ids(&done), ["t1"], "{done:?}");
}

#[test]
fn each_thread_is_named_when_its_own_base_moves() {
    let r = repos("bases");
    run(&r.here, &["push", "-q", "origin", "HEAD:develop"]);
    let mut repo = linked(&r, "on-develop");
    repo.threads[0].base = Some("develop".into());
    let other = linked(&r, "on-main");
    repo.threads.push(OpenThread { id: "t2".into(), ..other.threads[0].clone() });

    // develop moves; main does not.
    run(&r.there, &["fetch", "-q", "origin"]);
    run(&r.there, &["checkout", "-q", "-b", "develop", "origin/develop"]);
    write(&r.there, "dev.txt", "dev\n");
    commit(&r.there, "dev");
    run(&r.there, &["push", "-q", "origin", "develop"]);
    let done = pass(&repo, true);
    assert_eq!(done.moved.iter().map(|(b, _, _)| b.as_str()).collect::<Vec<_>>(), ["develop"]);
    assert_eq!(done.changed, named(&["t1"]), "only the thread on develop");

    // A thread on develop whose work lands there is spotted too.
    let wt = PathBuf::from(&repo.threads[0].path);
    write(&wt, "mine.txt", "mine\n");
    commit(&wt, "mine");
    run(&wt, &["push", "-q", "origin", "on-develop"]);
    run(&r.there, &["fetch", "-q", "origin"]);
    run(&r.there, &["merge", "-q", "--no-ff", "-m", "Merge on-develop", "origin/on-develop"]);
    run(&r.there, &["push", "-q", "origin", "develop"]);
    let done = pass(&repo, true);
    assert_eq!(done.changed, named(&["t1"]));
    assert_eq!(landed_ids(&done), ["t1"]);

    // main moves; develop does not.
    run(&r.there, &["checkout", "-q", "main"]);
    push_upstream(&r, "upstream.txt");
    let done = pass(&repo, true);
    assert_eq!(done.changed, named(&["t2"]), "only the thread on main");
    assert!(done.landed.is_empty());
}

#[test]
fn a_checkout_another_sync_holds_is_left_to_the_next_tick_and_syncs_wait_their_turn() {
    let r = repos("held");
    let repo = linked(&r, "feat");
    let held = crate::remote_sync::try_hold(&r.here).expect("free");
    assert!(crate::remote_sync::try_hold(&r.here).is_none(), "one at a time");
    let done = pass(&repo, true);
    assert_eq!(done.skipped, Some("syncing"));
    assert_eq!(done.tried(), Tried::Skipped, "no failure, so no backoff");

    // The app's own sync waits instead of racing the fetch for the ref locks.
    let here = r.here.clone();
    let waiting = std::thread::spawn(move || crate::remote_sync::sync(&here));
    std::thread::sleep(Duration::from_millis(300));
    assert!(!waiting.is_finished(), "waits while the checkout is held");
    drop(held);
    let report = waiting.join().unwrap();
    assert_eq!(report["problems"], serde_json::json!([]), "{report}");
    assert!(crate::remote_sync::try_hold(&r.here).is_some(), "let go once done");
}

#[test]
fn a_failed_fetch_is_reported_and_backs_the_repo_off() {
    let r = repos("offline");
    let repo = linked(&r, "feat");
    run(&r.here, &["remote", "set-url", "origin", r.root.join("gone.git").to_str().unwrap()]);
    let done = pass(&repo, true);
    assert!(done.failed.is_some(), "{done:?}");
    assert_eq!(done.tried(), Tried::Failed);
    assert!(done.changed.is_empty());

    let (mut s, t0) = (Schedule::default(), Instant::now());
    assert_eq!(tick(std::slice::from_ref(&repo), &mut s, t0, true).len(), 1);
    assert_eq!(s.failures(&repo.key), 1);
    assert!(tick(std::slice::from_ref(&repo), &mut s, Instant::now() + 5 * MIN, true).is_empty(), "backed off past five minutes");
    assert_eq!(tick(std::slice::from_ref(&repo), &mut s, Instant::now() + 11 * MIN, true).len(), 1, "tried again at ten");
    assert_eq!(s.failures(&repo.key), 2);
}

#[test]
fn a_tick_passes_only_the_repos_due() {
    let r = repos("tick");
    let repo = linked(&r, "feat");
    let (mut s, t0) = (Schedule::default(), Instant::now());
    assert_eq!(tick(std::slice::from_ref(&repo), &mut s, t0, true).len(), 1);
    assert!(tick(std::slice::from_ref(&repo), &mut s, Instant::now() + MIN, true).is_empty(), "fetched a minute ago");
    assert_eq!(tick(std::slice::from_ref(&repo), &mut s, Instant::now() + 5 * MIN, true).len(), 1);
}
