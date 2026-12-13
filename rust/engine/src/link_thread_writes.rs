// The phone's two writes on a thread's repo: merge the thread's branch into
// its base in the main checkout, and push the branch.
//
// Both refuse rather than force. The merge syncs the branch onto the base
// first, refuses a dirty or wrong-branch main checkout, and aborts a conflict.
// The push is `git push [--set-upstream] <remote> <branch>` and nothing else:
// no force, lease, refspec or `--no-verify`, and a branch behind its upstream
// is reported, never pushed. The argument lists are built here and nowhere
// else, which is what keeps those promises.

use std::process::{Command, Stdio};
use std::sync::OnceLock;

use regex::Regex;

use crate::chat::dart_trim;
use crate::link_snapshot::JS_WS_CLASS;
use crate::link_thread_work::{ThreadWork, Worktree};

// Git, writes included.

pub(crate) struct Run {
    pub(crate) code: i32,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
}

impl Run {
    pub(crate) fn ok(&self) -> bool {
        self.code == 0
    }

    pub(crate) fn out(&self) -> &str {
        dart_trim(&self.stdout)
    }

    /// Stderr's first line, else stdout's.
    pub(crate) fn first_line(&self) -> String {
        let text = if dart_trim(&self.stderr).is_empty() { dart_trim(&self.stdout) } else { dart_trim(&self.stderr) };
        text.split('\n').next().unwrap_or("").to_string()
    }

    /// stderr, else stdout, trimmed.
    pub(crate) fn error(&self) -> String {
        if dart_trim(&self.stderr).is_empty() {
            dart_trim(&self.stdout).into()
        } else {
            dart_trim(&self.stderr).into()
        }
    }
}

/// `git <args>` in [dir]. Never prompts: a push that needs a password fails.
pub(crate) fn git(dir: &str, args: &[&str]) -> Run {
    match Command::new("git").args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).output() {
        Ok(o) => Run {
            code: o.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
        },
        Err(e) => Run { code: -1, stdout: String::new(), stderr: format!("git: {e}") },
    }
}

pub(crate) fn count(dir: &str, range: &str) -> i64 {
    let r = git(dir, &["rev-list", "--count", range]);
    if r.ok() {
        r.out().parse().unwrap_or(0)
    } else {
        0
    }
}

/// Whether a merge, rebase, cherry-pick or revert is half-done in [dir].
pub(crate) fn in_progress(dir: &str) -> bool {
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"].iter().any(|name| {
        let probe = git(dir, &["rev-parse", "--verify", "--quiet", name]);
        probe.ok() && !probe.out().is_empty()
    })
}

fn local_branch_exists(dir: &str, branch: &str) -> bool {
    let r = git(dir, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]);
    r.ok() && !r.out().is_empty()
}

pub(crate) fn plural(n: i64) -> String {
    if n == 1 {
        "1 commit".into()
    } else {
        format!("{n} commits")
    }
}

// The merge.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MergeOutcome {
    Done,
    UpToDate,
    Skipped,
    Conflicted,
    Failed,
}

impl MergeOutcome {
    pub(crate) fn wire(self) -> &'static str {
        match self {
            MergeOutcome::Done => "done",
            MergeOutcome::UpToDate => "up_to_date",
            MergeOutcome::Skipped => "skipped",
            MergeOutcome::Conflicted => "conflicted",
            MergeOutcome::Failed => "failed",
        }
    }
}

/// Fast-forward, else rebase in a clean
/// worktree; a conflicted rebase is aborted.
fn sync_from_base(w: &Worktree, base: &str, repo: &str) -> (MergeOutcome, String) {
    use MergeOutcome::*;
    let (dir, branch) = (w.path.as_str(), w.branch.as_str());
    let head = git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !head.ok() {
        return (Skipped, format!("Could not read the worktree for {repo} ({}) - not synced with {base}.", head.first_line()));
    }
    if head.out() != branch {
        return (Skipped, format!("The {repo} worktree is on \"{}\", not \"{branch}\" - not synced with {base}.", head.out()));
    }
    let behind = count(dir, &format!("{branch}..{base}"));
    if behind == 0 {
        return (UpToDate, format!("{branch} already has {base}."));
    }
    if in_progress(dir) {
        return (Skipped, format!("A merge or rebase is in progress in the {repo} worktree - not synced with {base}."));
    }
    if count(dir, &format!("{base}..{branch}")) == 0 {
        let ff = git(dir, &["merge", "--ff-only", base]);
        if ff.ok() {
            return (Done, format!("Fast-forwarded {branch} to {base} in {repo} ({}).", plural(behind)));
        }
        return (Skipped, format!("Could not fast-forward {branch} to {base} in {repo}: {}", ff.first_line()));
    }
    let status = git(dir, &["status", "--porcelain"]);
    if !status.ok() || !status.out().is_empty() {
        return (
            Skipped,
            format!("{base} has {} that {branch} lacks in {repo}, but the worktree has uncommitted changes, so it was not rebased.", plural(behind)),
        );
    }
    let rebase = git(dir, &["rebase", base]);
    if rebase.ok() {
        return (Done, format!("Rebased {branch} onto {base} in {repo} ({} brought in).", plural(behind)));
    }
    let abort = git(dir, &["rebase", "--abort"]);
    let message = if abort.ok() {
        format!("Rebasing {branch} onto {base} in {repo} conflicted and was rolled back - nothing was resolved.")
    } else {
        format!(
            "Rebasing {branch} onto {base} in {repo} conflicted and rolling it back FAILED ({}). Finish or abort it in {dir}.",
            abort.first_line()
        )
    };
    (Conflicted, message)
}

/// A local merge plan: where the merge runs and what it brings, or
/// why it is refused.
pub(crate) struct MergePlan {
    pub(crate) merge_dir: String,
    pub(crate) checked_out: bool,
    pub(crate) commits: i64,
    pub(crate) refused: Option<(bool, String)>,
}

/// Plans a local merge into a named target. A refusal carries whether it was
/// "nothing to merge" and the sentence.
pub(crate) fn plan_local_merge(checkout: &str, branch: &str, target: &str) -> MergePlan {
    let refuse = |nothing: bool, why: String| MergePlan { merge_dir: String::new(), checked_out: false, commits: 0, refused: Some((nothing, why)) };
    let root = git(checkout, &["rev-parse", "--show-toplevel"]);
    if !root.ok() || root.out().is_empty() {
        return refuse(false, format!("{checkout} is not a git repository, so there is nothing to merge."));
    }
    let repo_root = root.out().to_string();
    if dart_trim(branch).is_empty() {
        return refuse(false, "This pane is on no named branch, so there is nothing to merge.".into());
    }
    if branch == target {
        return refuse(false, format!("This pane is already on \"{target}\" - a branch cannot be merged into itself."));
    }
    if !local_branch_exists(checkout, branch) {
        return refuse(false, format!("Local branch \"{branch}\" does not exist in {repo_root}, so there is nothing to merge."));
    }
    if !local_branch_exists(checkout, target) {
        return refuse(
            false,
            format!("Local branch \"{target}\" does not exist in {repo_root}. This action merges into a LOCAL branch and will not create one."),
        );
    }
    let worktrees = worktree_list(checkout);
    let holder = worktrees.iter().find(|(_, b, prunable)| b.as_deref() == Some(target) && !prunable);
    let merge_dir = holder.or(worktrees.first()).map(|(p, _, _)| p.clone()).unwrap_or(repo_root);
    let commits = || {
        let log = git(&merge_dir, &["log", "--format=%h %s", &format!("{target}..{branch}")]);
        if !log.ok() {
            return 0;
        }
        log.stdout.split('\n').filter(|l| !dart_trim(l).is_empty()).count() as i64
    };
    let nothing = || format!("\"{target}\" already contains everything on \"{branch}\" - there is nothing to merge.");
    let plan = |checked_out, commits| MergePlan { merge_dir: merge_dir.clone(), checked_out, commits, refused: None };
    if holder.is_none() {
        let n = commits();
        return if n == 0 { refuse(true, nothing()) } else { plan(false, n) };
    }
    if in_progress(&merge_dir) {
        return refuse(false, format!("A merge or rebase is already in progress in {merge_dir}. Finish or abort it first."));
    }
    let status = git(&merge_dir, &["status", "--porcelain"]);
    if !status.ok() {
        return refuse(false, format!("git status failed in {merge_dir}: {}", dart_trim(&status.stderr)));
    }
    if !status.out().is_empty() {
        let dirty = status.stdout.split('\n').filter(|l| !dart_trim(l).is_empty()).count();
        return refuse(
            false,
            format!(
                "The checkout holding \"{target}\" ({merge_dir}) has {dirty} uncommitted change(s). A merge here could bury someone else's work, so nothing was done. Commit or stash them first."
            ),
        );
    }
    let n = commits();
    if n == 0 {
        return refuse(true, nothing());
    }
    plan(true, n)
}

/// `_worktrees`: every worktree, main checkout first, as (path, branch,
/// prunable).
fn worktree_list(dir: &str) -> Vec<(String, Option<String>, bool)> {
    let r = git(dir, &["worktree", "list", "--porcelain"]);
    if !r.ok() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut current: Option<(String, Option<String>, bool)> = None;
    for raw in r.stdout.split('\n') {
        let line = dart_trim(raw);
        if let Some(path) = line.strip_prefix("worktree ") {
            out.extend(current.take());
            current = Some((dart_trim(path).into(), None, false));
        } else if let Some(b) = line.strip_prefix("branch refs/heads/") {
            if let Some(c) = current.as_mut() {
                c.1 = Some(dart_trim(b).into());
            }
        } else if line == "prunable" || line.starts_with("prunable ") {
            if let Some(c) = current.as_mut() {
                c.2 = true;
            }
        }
    }
    out.extend(current);
    out
}

/// [w]'s branch into [base] in [folder], the main
/// checkout, which must be on [base] and clean. The outcome, its sentence
/// and the commits it brought.
pub fn merge_to_base(folder: &str, w: &Worktree, base: &str, repo: &str) -> (MergeOutcome, String, i64) {
    use MergeOutcome::*;
    let branch = w.branch.as_str();
    let say = |o, m: String| (o, m, 0);
    if count(folder, &format!("{base}..{branch}")) == 0 {
        return say(UpToDate, format!("{base} already has {branch}."));
    }
    let head = git(folder, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !head.ok() || head.out() != base {
        let on = if head.ok() { head.out() } else { "unknown" };
        return say(Skipped, format!("Not merged into {base} in {repo}: the main checkout is on \"{on}\", not \"{base}\"."));
    }
    if in_progress(folder) {
        return say(Skipped, format!("Not merged into {base} in {repo}: a merge or rebase is in progress in the main checkout."));
    }
    let status = git(folder, &["status", "--porcelain"]);
    if !status.ok() || !status.out().is_empty() {
        return say(Skipped, format!("Not merged into {base} in {repo}: the main checkout has uncommitted changes."));
    }
    // Re-sync first: another thread may have merged since this turn began.
    let (synced, why) = sync_from_base(w, base, repo);
    if synced == Conflicted {
        return say(Conflicted, format!("Not merged into {base} in {repo}: {why}"));
    }
    let plan = plan_local_merge(folder, branch, base);
    if let Some((nothing, why)) = plan.refused {
        return if nothing {
            say(UpToDate, format!("{base} already has {branch}."))
        } else {
            say(Skipped, format!("Not merged into {base} in {repo}: {why}"))
        };
    }
    // The guards again, then the merge.
    let fresh = plan_local_merge(&plan.merge_dir, branch, base);
    if let Some((_, why)) = fresh.refused {
        return say(Skipped, format!("Not merged into {base} in {repo}: {why}"));
    }
    if !fresh.checked_out {
        // The main checkout was just seen on the base, so a worktree holds
        // it; the ref-only merge is never reached from here.
        return say(Skipped, format!("Not merged into {base} in {repo}: {base} is not checked out."));
    }
    let dir = fresh.merge_dir.as_str();
    let message = format!("Merge {branch} into {base}");
    // `--no-edit` only: no `--no-verify`, no `-X` strategy, no force.
    let merge = git(dir, &["merge", "--no-edit", "-m", &message, branch]);
    if merge.ok() {
        if merge.stdout.contains("Already up to date") {
            return say(UpToDate, format!("{base} already has {branch}."));
        }
        return (Done, format!("Merged {branch} into {base} in {repo} ({}).", plural(plan.commits)), plan.commits);
    }
    let unmerged = git(dir, &["diff", "--name-only", "--diff-filter=U"]);
    let conflicts: Vec<&str> = unmerged.stdout.split('\n').map(dart_trim).filter(|l| !l.is_empty()).collect();
    if conflicts.is_empty() {
        return say(Failed, format!("git merge failed in {dir}: {}", merge.error()));
    }
    let abort = git(dir, &["merge", "--abort"]);
    let after = if abort.ok() { "rolled back".to_string() } else { format!("NOT rolled back - finish or abort it in {folder}") };
    say(Conflicted, format!("Merging {branch} into {base} in {repo} conflicted ({}) and was {after}.", conflicts.join(", ")))
}

// The push.

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PushOutcome {
    Pushed,
    NothingToPush,
    Blocked,
    Rejected,
    Failed,
}

impl PushOutcome {}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum PushGuard {
    Other,
    NothingToPush,
    NonFastForward,
}

/// `PushPlan`.
pub(crate) struct PushPlan {
    pub(crate) remote: Option<String>,
    pub(crate) upstream: Option<(String, String)>,
    pub(crate) ahead: i64,
    pub(crate) refused: Option<(PushGuard, String)>,
}

/// Where a push of [branch] would go, or why it would not.
pub(crate) fn plan_push(dir: &str, branch: &str, preferred: Option<&str>) -> PushPlan {
    let refuse = |guard, why: String, remote: Option<String>| PushPlan { remote, upstream: None, ahead: 0, refused: Some((guard, why)) };
    if dart_trim(branch).is_empty() {
        return refuse(PushGuard::Other, "This pane is on no named branch, so there is nothing to push.".into(), None);
    }
    if !local_branch_exists(dir, branch) {
        return refuse(PushGuard::Other, format!("Local branch \"{branch}\" does not exist, so there is nothing to push."), None);
    }
    let listed = git(dir, &["remote"]);
    let remotes: Vec<String> =
        if listed.ok() { listed.stdout.split('\n').map(dart_trim).filter(|l| !l.is_empty()).map(String::from).collect() } else { Vec::new() };
    if remotes.is_empty() {
        return refuse(
            PushGuard::Other,
            "This repository has no remote configured, so there is nowhere to push. Add one with `git remote add` and try again.".into(),
            None,
        );
    }
    // An existing upstream wins: it is where the operator's own `git push` goes.
    let up = git(dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", &format!("{branch}@{{upstream}}")]);
    let upstream = (up.ok() && up.out().contains('/'))
        .then(|| remotes.iter().find_map(|r| up.out().strip_prefix(&format!("{r}/")).map(|b| (r.clone(), b.to_string()))))
        .flatten();
    let remote = match &upstream {
        Some((r, _)) => r.clone(),
        None => match preferred.filter(|p| remotes.iter().any(|r| r == p)) {
            Some(p) => p.to_string(),
            None if remotes.len() == 1 => remotes[0].clone(),
            None => {
                return refuse(
                    PushGuard::Other,
                    format!(
                        "This repository has {} remotes ({}) and \"{branch}\" has no upstream. Pick which remote to push to.",
                        remotes.len(),
                        remotes.join(", ")
                    ),
                    None,
                );
            }
        },
    };
    let mut ahead = 0;
    if let Some((ur, ub)) = &upstream {
        let counts = git(dir, &["rev-list", "--left-right", "--count", &format!("{branch}...{ur}/{ub}")]);
        let mut behind = 0;
        if counts.ok() {
            static WS: OnceLock<Regex> = OnceLock::new();
            let ws = WS.get_or_init(|| Regex::new(&format!("[{JS_WS_CLASS}]+")).unwrap());
            let parts: Vec<&str> = ws.split(counts.out()).collect();
            if parts.len() >= 2 {
                ahead = parts[0].parse().unwrap_or(0);
                behind = parts[1].parse().unwrap_or(0);
            }
        }
        if behind > 0 {
            return refuse(
                PushGuard::NonFastForward,
                format!(
                    "\"{branch}\" is {behind} commit(s) behind {ur}/{ub}, so this push would be rejected as non-fast-forward. Fetch and integrate those commits yourself, then push again. Nothing here will force the push."
                ),
                Some(remote),
            );
        }
        if ahead == 0 {
            return refuse(
                PushGuard::NothingToPush,
                format!("{ur}/{ub} already has every commit on \"{branch}\" - there is nothing to push."),
                Some(remote),
            );
        }
    }
    PushPlan { remote: Some(remote), upstream, ahead, refused: None }
}

/// What a push answered: outcome, sentence, remote and whether it set the
/// upstream.
pub struct Pushed {
    pub outcome: PushOutcome,
    pub message: String,
}

/// Plans the push, then pushes, planning again first.
pub fn push(dir: &str, branch: &str) -> Pushed {
    let first = plan_push(dir, branch, None);
    let fresh = plan_push(dir, branch, first.remote.as_deref());
    if let Some((guard, why)) = fresh.refused {
        return Pushed {
            outcome: match guard {
                PushGuard::NonFastForward => PushOutcome::Rejected,
                PushGuard::NothingToPush => PushOutcome::NothingToPush,
                PushGuard::Other => PushOutcome::Blocked,
            },
            message: why,
        };
    }
    let remote = fresh.remote.unwrap_or_default();
    let set_upstream = fresh.upstream.is_none();
    let mut args = vec!["push"];
    if set_upstream {
        args.push("--set-upstream");
    }
    args.extend([remote.as_str(), branch]);
    let result = git(dir, &args);
    let answer = |outcome, message| Pushed { outcome, message };
    if result.ok() {
        let message = if set_upstream {
            format!("Pushed \"{branch}\" to {remote} and set {remote}/{branch} as its upstream.")
        } else {
            let to = fresh.upstream.as_ref().map_or(branch, |(_, b)| b.as_str());
            format!("Pushed {} commit(s) from \"{branch}\" to {remote}/{to}.", fresh.ahead)
        };
        return answer(PushOutcome::Pushed, message);
    }
    let text = format!("{}\n{}", result.stderr, result.stdout).to_lowercase();
    let non_ff = text.contains("non-fast-forward") || text.contains("fetch first") || (text.contains("[rejected]") && text.contains("behind"));
    if non_ff {
        return answer(
            PushOutcome::Rejected,
            format!(
                "{remote} rejected the push to \"{branch}\" because it is not a fast-forward - the remote has commits yours does not. Fetch and integrate them yourself, then push again. Nothing was pushed and nothing will be forced.\n\n{}",
                dart_trim(&result.stderr)
            ),
        );
    }
    answer(PushOutcome::Failed, format!("git push failed: {}", result.error()))
}

// The frames.

impl ThreadWork {}

// The checks, as the relay checks them.
