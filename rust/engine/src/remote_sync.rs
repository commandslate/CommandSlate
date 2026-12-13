//! Keeping a checkout in step with its remote: fetch, read the
//! facts, and do only what is safe: fast-forward the
//! checked-out branch on a clean tree with nothing local on top, and move a
//! trunk that is not checked out by fast-forward only (`git fetch <remote>
//! <branch>:<trunk>`). Everything else is a problem for the operator; this
//! never merges, rebases or forces.

use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const TIMEOUT: Duration = Duration::from_secs(5 * 60);

const STATUS_LINE_CAP: usize = 40;

pub(crate) struct Run {
    code: i32,
    stdout: String,
    stderr: String,
}

impl Run {
    pub(crate) fn ok(&self) -> bool {
        self.code == 0
    }

    pub(crate) fn out(&self) -> &str {
        self.stdout.trim()
    }

    /// Git's error, else its output, else the fallback and code.
    fn words(&self, fallback: &str) -> String {
        let err = self.stderr.trim();
        if !err.is_empty() {
            return err.to_string();
        }
        if !self.out().is_empty() {
            return self.out().to_string();
        }
        format!("{fallback} (exit {})", self.code)
    }
}

/// Git in [dir] with the background environment, bounded.
pub(crate) fn git(dir: &Path, args: &[&str]) -> Run {
    let spawned = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(e) => return Run { code: 128, stdout: String::new(), stderr: e.to_string() },
    };
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(128),
            Ok(None) if started.elapsed() >= TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Run { code: 124, stdout: String::new(), stderr: "git timed out".into() };
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(e) => return Run { code: 128, stdout: String::new(), stderr: e.to_string() },
        }
    };
    Run { code, stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default() }
}

#[derive(Default)]
struct Facts {
    is_repo: bool,
    has_remote: bool,
    fetch_error: Option<String>,
    branch: Option<String>,
    upstream: Option<String>,
    upstream_gone: bool,
    ahead: i64,
    behind: i64,
    dirty: bool,
    operation_in_progress: bool,
    trunk: Option<String>,
    trunk_upstream: Option<String>,
    trunk_ahead: i64,
    trunk_behind: i64,
}

impl Facts {
    fn trunk_is_current(&self) -> bool {
        self.trunk.is_some() && self.trunk == self.branch
    }
}

#[derive(Default)]
struct Decision {
    pull: bool,
    update_trunk: bool,
    problems: Vec<&'static str>,
}

/// Fast-forward only, on a clean tree, with nothing local
/// the remote lacks. A dirty tree is reported even when git could manage it.
fn decide(f: &Facts) -> Decision {
    if !f.is_repo || !f.has_remote {
        return Decision::default();
    }
    if f.fetch_error.is_some() {
        return Decision { problems: vec!["fetchFailed"], ..Decision::default() };
    }
    let mut problems = Vec::new();
    let mut pull = false;
    if f.operation_in_progress {
        problems.push("operationInProgress");
    } else if f.branch.is_some() && f.upstream.is_some() {
        if f.upstream_gone {
            problems.push("upstreamGone");
        } else if f.behind > 0 && f.ahead > 0 {
            problems.push("diverged");
        } else if f.behind > 0 && f.dirty {
            problems.push("dirtyBlocksPull");
        } else if f.behind > 0 {
            pull = true;
        }
    }
    // No upstream or a detached HEAD is not a problem: unpushed work is normal.
    let mut update_trunk = false;
    if !f.trunk_is_current() && f.trunk.is_some() && f.trunk_upstream.is_some() {
        if f.trunk_behind > 0 && f.trunk_ahead > 0 {
            problems.push("trunkDiverged");
        } else if f.trunk_behind > 0 && !f.operation_in_progress {
            update_trunk = true;
        }
    }
    Decision { pull, update_trunk, problems }
}

/// `git status --porcelain=v2 --branch`'s header.
/// An upstream without `branch.ab` is gone; any non-`#` line is a change.
fn read_header(stdout: &str, f: &mut Facts) {
    let mut saw_ab = false;
    for raw in stdout.replace("\r\n", "\n").split('\n') {
        let line = raw.trim_end();
        if line.is_empty() {
            continue;
        }
        if !line.starts_with("# ") {
            f.dirty = true;
            continue;
        }
        if let Some(name) = line.strip_prefix("# branch.head ") {
            let name = name.trim();
            f.branch = (name != "(detached)" && !name.is_empty()).then(|| name.to_string());
        } else if let Some(name) = line.strip_prefix("# branch.upstream ") {
            let name = name.trim();
            f.upstream = (!name.is_empty()).then(|| name.to_string());
        } else if let Some(counts) = line.strip_prefix("# branch.ab ") {
            saw_ab = true;
            let mut parts = counts.split_whitespace();
            let ahead = parts.next().and_then(|p| p.strip_prefix('+')).and_then(|n| n.parse().ok());
            let behind = parts.next().and_then(|p| p.strip_prefix('-')).and_then(|n| n.parse().ok());
            if let (Some(ahead), Some(behind)) = (ahead, behind) {
                f.ahead = ahead;
                f.behind = behind;
            }
        }
    }
    f.upstream_gone = f.upstream.is_some() && !saw_ab;
}

/// A merge, rebase, cherry-pick or revert is open.
fn operation_in_progress(dir: &Path) -> bool {
    if git(dir, &["rev-parse", "-q", "--verify", "MERGE_HEAD"]).ok() {
        return true;
    }
    let paths = git(
        dir,
        &["rev-parse", "--git-path", "rebase-merge", "--git-path", "rebase-apply", "--git-path", "CHERRY_PICK_HEAD", "--git-path", "REVERT_HEAD"],
    );
    if !paths.ok() {
        return false;
    }
    paths.stdout.lines().map(str::trim).filter(|p| !p.is_empty()).any(|p| dir.join(p).symlink_metadata().is_ok())
}

/// What git has part-way through in [dir]'s own checkout, by the file it
/// leaves: a rebase, a merge, a cherry-pick, a revert, or another git
/// writing its index (`index.lock`). None when the checkout is idle, or when
/// git cannot say where its files are (not a repo: nothing to protect).
/// A background sync leaves a checkout that answers anything here alone.
pub fn busy(dir: &Path) -> Option<&'static str> {
    const MARKS: [(&str, &str); 6] = [
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
        ("index.lock", "index.lock"),
    ];
    let mut args = vec!["rev-parse"];
    for (path, _) in MARKS {
        args.extend(["--git-path", path]);
    }
    let paths = git(dir, &args);
    if !paths.ok() {
        return None;
    }
    // Relative to [dir] unless git answers an absolute path, which join keeps.
    paths.stdout.lines().map(str::trim).zip(MARKS).find(|(p, _)| !p.is_empty() && dir.join(p).symlink_metadata().is_ok()).map(|(_, (_, what))| what)
}

fn read_facts(dir: &Path, fetch_error: Option<String>) -> Facts {
    let mut f = Facts { is_repo: true, has_remote: true, fetch_error, ..Facts::default() };
    let status = git(dir, &["status", "--porcelain=v2", "--branch"]);
    read_header(if status.ok() { &status.stdout } else { "" }, &mut f);
    f.operation_in_progress = operation_in_progress(dir);
    let trunk = crate::worktrees::default_branch(&dir.to_string_lossy());
    let local = git(dir, &["rev-parse", "-q", "--verify", &format!("refs/heads/{trunk}")]);
    if local.ok() {
        let up = git(dir, &["rev-parse", "--abbrev-ref", &format!("{trunk}@{{upstream}}")]);
        if up.ok() && !up.out().is_empty() {
            let upstream = up.out().to_string();
            let counts = git(dir, &["rev-list", "--left-right", "--count", &format!("{trunk}...{upstream}")]);
            if counts.ok() {
                let parts: Vec<&str> = counts.out().split_whitespace().collect();
                if parts.len() >= 2 {
                    f.trunk_ahead = parts[0].parse().unwrap_or(0);
                    f.trunk_behind = parts[1].parse().unwrap_or(0);
                }
            }
            f.trunk_upstream = Some(upstream);
        }
        f.trunk = Some(trunk);
    }
    f
}

/// `git status --short` lines, capped.
fn status_short(dir: &Path) -> Vec<String> {
    let run = git(dir, &["status", "--short"]);
    if !run.ok() {
        return Vec::new();
    }
    run.stdout.lines().filter(|l| !l.trim().is_empty()).map(|l| l.trim_end().to_string()).take(STATUS_LINE_CAP).collect()
}

#[derive(Default)]
struct Done {
    pulled: bool,
    trunk_updated: bool,
    pull_problem: Option<&'static str>,
    trunk_problem: Option<&'static str>,
    error_text: Option<String>,
    status_lines: Vec<String>,
}

fn report(root: &Path, f: &Facts, d: &Decision, done: Done) -> Value {
    let problems: Vec<&str> = d.problems.iter().copied().chain(done.pull_problem).chain(done.trunk_problem).collect();
    json!({
        "type": "remoteSynced",
        "root": root.to_string_lossy(),
        "isRepo": f.is_repo,
        "hasRemote": f.has_remote,
        "branch": f.branch,
        "upstream": f.upstream,
        "ahead": f.ahead,
        "behind": f.behind,
        "dirty": f.dirty,
        "trunk": f.trunk,
        "trunkUpstream": f.trunk_upstream,
        "trunkAhead": f.trunk_ahead,
        "trunkBehind": f.trunk_behind,
        "pulled": done.pulled,
        "trunkUpdated": done.trunk_updated,
        "problems": problems,
        "errorText": done.error_text,
        "statusLines": done.status_lines,
    })
}

/// The checkouts a sync, settle or rebase is running in now, by their
/// canonical folder: two fetches in one repo at once fail on its ref locks.
static HELD: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
static RELEASED: std::sync::Condvar = std::sync::Condvar::new();

/// [root]'s turn to sync, until dropped (`hold`, `try_hold`).
pub struct Held(String);

impl Drop for Held {
    fn drop(&mut self) {
        let mut held = HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        held.retain(|k| k != &self.0);
        RELEASED.notify_all();
    }
}

fn held_key(root: &Path) -> String {
    let real = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    crate::worktrees::normalize_folder(&real.to_string_lossy())
}

/// Waits for any other sync of [root] to end, then holds it.
pub fn hold(root: &Path) -> Held {
    let key = held_key(root);
    let mut held = HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    while held.contains(&key) {
        held = RELEASED.wait(held).unwrap_or_else(std::sync::PoisonError::into_inner);
    }
    held.push(key.clone());
    Held(key)
}

/// Holds [root] when nothing else syncs it now, else None: for a background
/// sync, which would rather wait for its next turn.
pub fn try_hold(root: &Path) -> Option<Held> {
    let key = held_key(root);
    let mut held = HELD.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if held.contains(&key) {
        return None;
    }
    held.push(key.clone());
    Some(Held(key))
}

/// `syncRepoRemote`: fetches [root], decides, acts and answers the report.
/// An unreadable repo reports as not a repo; it never fails. Waits its turn
/// behind any other sync of the same checkout.
pub fn sync(root: &Path) -> Value {
    let _turn = hold(root);
    sync_held(root, true)
}

/// [sync] with nothing moved: fetch and read the facts only, for an operator
/// who keeps "Keep repos up to date" off. No working tree or branch changes.
pub fn fetch_only(root: &Path) -> Value {
    let _turn = hold(root);
    sync_held(root, false)
}

/// [sync] for a caller already holding [root]'s turn; [move_trees] false
/// fetches and reports, never pulling or moving the trunk.
pub fn sync_held(root: &Path, move_trees: bool) -> Value {
    let inside = git(root, &["rev-parse", "--is-inside-work-tree"]);
    if !inside.ok() || inside.out() != "true" {
        let f = Facts::default();
        return report(root, &f, &decide(&f), Done::default());
    }
    let remotes = git(root, &["remote"]);
    let has_remote = remotes.ok() && remotes.stdout.lines().any(|l| !l.trim().is_empty());
    if !has_remote {
        let f = Facts { is_repo: true, ..Facts::default() };
        return report(root, &f, &decide(&f), Done::default());
    }
    let fetch = git(root, &["fetch", "--prune"]);
    if !fetch.ok() {
        let f = read_facts(root, Some(fetch.words("git fetch failed")));
        let error_text = f.fetch_error.clone();
        return report(root, &f, &decide(&f), Done { error_text, ..Done::default() });
    }
    let mut f = read_facts(root, None);
    let d = decide(&f);
    let mut done = Done { status_lines: if f.dirty { status_short(root) } else { Vec::new() }, ..Done::default() };
    if !move_trees || (!d.pull && !d.update_trunk) {
        return report(root, &f, &d, done);
    }
    let mut errors = Vec::new();
    if d.pull {
        let pull = git(root, &["pull", "--ff-only"]);
        if pull.ok() {
            done.pulled = true;
        } else {
            done.pull_problem = Some("pullFailed");
            errors.push(pull.words("git pull --ff-only failed"));
        }
    }
    if d.update_trunk {
        let (trunk, upstream) = (f.trunk.clone().unwrap_or_default(), f.trunk_upstream.clone().unwrap_or_default());
        // A remote name cannot hold a slash, so the first one splits it.
        let (remote, branch) = match upstream.split_once('/') {
            Some((remote, branch)) if !remote.is_empty() => (remote.to_string(), branch.to_string()),
            _ => ("origin".to_string(), trunk.clone()),
        };
        // A branch or trunk that reads as an option is never passed on.
        if remote.starts_with('-') || branch.starts_with('-') || trunk.starts_with('-') {
            done.trunk_problem = Some("trunkUpdateFailed");
            errors.push(format!("git fetch {remote} failed (exit 128)"));
        } else {
            let update = git(root, &["fetch", &remote, &format!("{branch}:{trunk}")]);
            if update.ok() {
                done.trunk_updated = true;
            } else {
                done.trunk_problem = Some("trunkUpdateFailed");
                errors.push(update.words(&format!("git fetch {remote} failed")));
            }
        }
    }
    // Read again so the counts say where the repo is now.
    if done.pulled || done.trunk_updated {
        f = read_facts(root, None);
    }
    done.error_text = (!errors.is_empty()).then(|| errors.join("\n"));
    report(root, &f, &d, done)
}

/// How [settle] or [rebase] left a diverged branch.
pub struct Settled {
    pub ok: bool,
    /// Whether the branch now sits on its upstream with nothing of its own.
    pub settled: bool,
    /// A settle that left the branch because it has work its upstream lacks:
    /// the one case a rebase can help.
    pub rebasable: bool,
    pub message: String,
}

impl Settled {
    fn refused(message: String) -> Settled {
        Settled { ok: false, settled: false, rebasable: false, message }
    }
}

/// The checked-out branch of [root] when it has diverged from its upstream
/// with no tracked file changed and nothing part-way through: its name, its
/// upstream and the old tip, or why it cannot be touched. Untracked files
/// stay where they are: a reset --keep or a rebase leaves them, and stops
/// rather than overwrite one.
fn diverged_branch(root: &Path) -> Result<(String, String, String), String> {
    let f = read_facts(root, None);
    let branch = f.branch.clone().ok_or("The checkout is on no branch.")?;
    let upstream = f.upstream.clone().ok_or_else(|| format!("{branch} has no upstream."))?;
    let tracked = git(root, &["status", "--porcelain", "--untracked-files=no"]);
    if !tracked.ok() || !tracked.out().is_empty() {
        return Err(format!("{branch} has uncommitted changes; commit or stash them first."));
    }
    if f.operation_in_progress {
        return Err("A merge, rebase, cherry-pick or revert is part-way through.".into());
    }
    if f.ahead == 0 || f.behind == 0 {
        return Err(format!("{branch} has not diverged from {upstream}."));
    }
    let tip = git(root, &["rev-parse", "HEAD"]);
    if !tip.ok() {
        return Err(tip.words("git rev-parse failed"));
    }
    Ok((branch, upstream, tip.out().to_string()))
}

/// The old tip kept under `refs/commandslate/backup/`, so a settle or a
/// rebase can always be undone by hand.
fn back_up(root: &Path, branch: &str, tip: &str) -> Result<String, String> {
    let name = format!("refs/commandslate/backup/{branch}-{}", chrono::Utc::now().format("%Y%m%d%H%M%S"));
    let kept = git(root, &["update-ref", &name, tip]);
    if kept.ok() {
        Ok(name)
    } else {
        Err(kept.words("git update-ref failed"))
    }
}

/// `settleDiverged`: a diverged branch moved to its upstream only when that
/// loses nothing, every change of its own commits already upstream (a squash
/// merge of them, say), checked by merging it into the upstream leaving the
/// upstream's tree as it is. The old tip is backed up first. Otherwise it
/// is left as it was, settled false, for a rebase or the operator. Only the
/// repo's trunk is ever moved: any other branch is the operator's to settle.
pub fn settle(root: &Path) -> Settled {
    let _turn = hold(root);
    let (branch, upstream, tip) = match diverged_branch(root) {
        Ok(found) => found,
        Err(message) => return Settled::refused(message),
    };
    if read_facts(root, None).trunk.as_deref() != Some(branch.as_str()) {
        return Settled::refused(format!("{branch} is not the trunk, so it is left for you."));
    }
    let merged = git(root, &["merge-tree", "--write-tree", &upstream, "HEAD"]);
    let tree = git(root, &["rev-parse", &format!("{upstream}^{{tree}}")]);
    let lossless = merged.ok() && tree.ok() && merged.out().lines().next() == Some(tree.out());
    if !lossless {
        return Settled {
            ok: true,
            settled: false,
            rebasable: true,
            message: format!("{branch} has changes of its own that {upstream} lacks; rebase it onto {upstream}."),
        };
    }
    let backup = match back_up(root, &branch, &tip) {
        Ok(name) => name,
        Err(message) => return Settled::refused(message),
    };
    let moved = git(root, &["reset", "--keep", &upstream]);
    if !moved.ok() {
        git(root, &["update-ref", "-d", &backup]);
        return Settled::refused(moved.words("git reset --keep failed"));
    }
    Settled {
        ok: true,
        settled: true,
        rebasable: false,
        message: format!("{branch} moved to {upstream}: its own commits were already there. The old tip is {backup}."),
    }
}

/// Whether a rebase is part-way through in [root].
fn rebasing(root: &Path) -> bool {
    ["rebase-merge", "rebase-apply"].iter().any(|dir| {
        let at = git(root, &["rev-parse", "--git-path", dir]);
        at.ok() && root.join(at.out()).exists()
    })
}

/// `rebaseOnUpstream`: a diverged branch's own commits replayed onto its
/// upstream, merges kept as merges (`--rebase-merges`), the old tip backed
/// up first. A conflict, or any other stop, aborts the rebase, so the branch
/// is left exactly as it was and the operator decides; a branch that did not
/// move drops its backup.
pub fn rebase(root: &Path) -> Settled {
    let _turn = hold(root);
    let (branch, upstream, tip) = match diverged_branch(root) {
        Ok(found) => found,
        Err(message) => return Settled::refused(message),
    };
    let backup = match back_up(root, &branch, &tip) {
        Ok(name) => name,
        Err(message) => return Settled::refused(message),
    };
    let rebased = git(root, &["-c", "core.editor=true", "rebase", "--rebase-merges", &upstream]);
    if rebased.ok() {
        return Settled { ok: true, settled: true, rebasable: false, message: format!("{branch} rebased onto {upstream}. The old tip is {backup}.") };
    }
    let why = rebased.words("git rebase failed");
    if rebasing(root) {
        git(root, &["rebase", "--abort"]);
    }
    let now = git(root, &["rev-parse", "HEAD"]);
    if now.ok() && now.out() == tip {
        git(root, &["update-ref", "-d", &backup]);
    }
    Settled::refused(format!("Rebasing {branch} onto {upstream} stopped, so it was undone and {branch} is as it was. {why}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A clone of a bare origin, both under a fresh temp folder: (root, clone, a second clone that pushes).
    fn repos(tag: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cs-settle-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let (origin, here, there) = (root.join("origin.git"), root.join("here"), root.join("there"));
        run(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
        run(&root, &["clone", "-q", origin.to_str().unwrap(), here.to_str().unwrap()]);
        write(&here, "base.txt", "base\n");
        commit(&here, "base");
        run(&here, &["push", "-q", "origin", "HEAD:main"]);
        run(&here, &["branch", "-q", "--set-upstream-to=origin/main"]);
        // The rebase commits through the engine's own git, which reads the repo's identity.
        run(&here, &["config", "user.name", "t"]);
        run(&here, &["config", "user.email", "t@t"]);
        run(&here, &["config", "commit.gpgsign", "false"]);
        run(&root, &["clone", "-q", origin.to_str().unwrap(), there.to_str().unwrap()]);
        (root, here, there)
    }

    fn run(dir: &Path, args: &[&str]) {
        let ok = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?} in {}", dir.display());
    }

    fn write(dir: &Path, name: &str, text: &str) {
        std::fs::write(dir.join(name), text).unwrap();
    }

    fn commit(dir: &Path, message: &str) {
        run(dir, &["add", "."]);
        run(dir, &["commit", "-q", "-m", message]);
    }

    fn head(dir: &Path) -> String {
        git(dir, &["rev-parse", "HEAD"]).out().to_string()
    }

    #[test]
    fn a_main_whose_own_commits_were_squashed_upstream_moves_to_it_and_keeps_a_backup() {
        let (root, here, there) = repos("squash");
        // Here: two commits on main. There: the same change as one squash, plus another.
        write(&here, "a.txt", "a\n");
        commit(&here, "a");
        write(&here, "b.txt", "b\n");
        commit(&here, "b");
        let old = head(&here);
        write(&there, "a.txt", "a\n");
        write(&there, "b.txt", "b\n");
        commit(&there, "squash");
        write(&there, "c.txt", "c\n");
        commit(&there, "c");
        run(&there, &["push", "-q", "origin", "HEAD:main"]);
        run(&here, &["fetch", "-q"]);

        let done = settle(&here);
        assert!(done.ok && done.settled, "{}", done.message);
        assert_eq!(head(&here), head(&there));
        let backups = git(&here, &["for-each-ref", "--format=%(objectname)", "refs/commandslate/backup"]);
        assert_eq!(backups.out(), old, "the old tip is kept");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_main_with_work_upstream_lacks_is_not_moved_and_a_rebase_replays_it() {
        let (root, here, there) = repos("own");
        write(&here, "mine.txt", "mine\n");
        commit(&here, "mine");
        write(&there, "theirs.txt", "theirs\n");
        commit(&there, "theirs");
        run(&there, &["push", "-q", "origin", "HEAD:main"]);
        run(&here, &["fetch", "-q"]);
        let before = head(&here);

        let done = settle(&here);
        assert!(!done.settled, "{}", done.message);
        assert_eq!(head(&here), before, "nothing moved");

        let done = rebase(&here);
        assert!(done.ok && done.settled, "{}", done.message);
        assert!(here.join("mine.txt").exists() && here.join("theirs.txt").exists());
        assert_eq!(git(&here, &["rev-list", "--count", "origin/main..HEAD"]).out(), "1", "its own commit on top");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_rebase_that_conflicts_is_undone() {
        let (root, here, there) = repos("conflict");
        write(&here, "base.txt", "mine\n");
        commit(&here, "mine");
        write(&there, "base.txt", "theirs\n");
        commit(&there, "theirs");
        run(&there, &["push", "-q", "origin", "HEAD:main"]);
        run(&here, &["fetch", "-q"]);
        let before = head(&here);

        let done = rebase(&here);
        assert!(!done.ok && !done.settled, "{}", done.message);
        assert_eq!(head(&here), before, "left as it was");
        assert!(!read_facts(&here, None).operation_in_progress, "no rebase left part-way");
        let _ = std::fs::remove_dir_all(&root);
    }
}
