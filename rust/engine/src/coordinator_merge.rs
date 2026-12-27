// A coordinator's group gathers on its own branch: when a sub-thread's turn
// ends, its committed work is merged into the coordinator's branch, in the
// coordinator's worktree of each repo (a plain `git merge --no-ff`: no rebase,
// no squash), so landing the coordinator lands the group as one. A merge that
// would conflict is never started: the sub-thread is sent back, once per
// pair of tips, to merge the coordinator's branch into its own and resolve
// it, and the merge runs again when its next turn ends. Whatever a turn did,
// a sub-thread that ended it without a report has one sent for it, so its
// coordinator is never left waiting in silence.
//
// What happened is kept on the sub-thread's record as `coordinatorMerge`
// (`state`: merged, conflicted, pending or nothing) for the coordinator's
// sub-threads card.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{json, Value};

use crate::link_thread_work::{worktrees_of, Worktree};
use crate::link_thread_writes::in_progress;
use crate::sync::Locked;
use crate::threads;
use crate::worktrees::git;

/// The record key the outcome is kept under.
pub const KEY: &str = "coordinatorMerge";

/// One repo's merge into the coordinator's branch.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Merged now.
    Merged,
    /// The coordinator's branch had it all already.
    In,
    /// The branch has no commits of its own yet.
    Nothing,
    /// Not tried now (a checkout not ready); tried again later.
    Pending,
    /// It would conflict; the coordinator's branch was left alone.
    Conflicted,
    /// git failed; the coordinator's branch was left as it was.
    Failed,
}

impl Outcome {
    pub fn wire(self) -> &'static str {
        match self {
            Outcome::Merged => "merged",
            Outcome::In => "in",
            Outcome::Nothing => "nothing",
            Outcome::Pending => "pending",
            Outcome::Conflicted => "conflicted",
            Outcome::Failed => "failed",
        }
    }
}

#[derive(Clone, Debug)]
pub struct RepoMerge {
    pub repo: String,
    pub branch: String,
    pub into: String,
    pub outcome: Outcome,
    pub message: String,
    /// The files a conflict is in.
    pub files: Vec<String>,
    /// The two tips the merge was tried on, for a conflict's hand-off.
    tips: String,
}

/// A sub-thread's merge into its coordinator's branch, across its repos.
#[derive(Clone, Debug)]
pub struct Gathered {
    pub coordinator: String,
    pub repos: Vec<RepoMerge>,
    /// What the sub-thread is told when a merge conflicts and it has not
    /// been sent back for these tips already.
    pub hand_off: Option<String>,
}

impl Gathered {
    /// The card's word for it: conflicted, pending, merged, or nothing.
    pub fn state(&self) -> &'static str {
        state_of(self.repos.iter().map(|r| r.outcome))
    }

    /// One line for a report: what reached the coordinator's branch.
    pub fn line(&self) -> String {
        let parts: Vec<String> = self.repos.iter().map(|r| r.message.clone()).collect();
        parts.join(" ")
    }
}

/// The group's word for a set of repo outcomes.
pub fn state_of(outcomes: impl IntoIterator<Item = Outcome>) -> &'static str {
    let all: Vec<Outcome> = outcomes.into_iter().collect();
    if all.contains(&Outcome::Conflicted) {
        "conflicted"
    } else if all.iter().any(|o| matches!(o, Outcome::Pending | Outcome::Failed)) {
        "pending"
    } else if all.iter().any(|o| matches!(o, Outcome::Merged | Outcome::In)) {
        "merged"
    } else {
        "nothing"
    }
}

/// One lock per coordinator worktree, so two sub-threads ending at once merge in turn.
fn worktree_lock(path: &str) -> Arc<Mutex<()>> {
    static LOCKS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);
    LOCKS.locked().entry(crate::worktrees::normalize_folder(path)).or_default().clone()
}

fn count(dir: &str, range: &str) -> Option<i64> {
    let r = git(dir, &["rev-list", "--count", range], None);
    r.ok.then(|| r.out().parse().ok()).flatten()
}

fn tip(dir: &str, rev: &str) -> String {
    git(dir, &["rev-parse", rev], None).out().to_string()
}

fn dirty(dir: &str) -> bool {
    let s = git(dir, &["status", "--porcelain", "--untracked-files=no"], None);
    !s.ok || !s.out().is_empty()
}

/// Where coordinator [lead] gathers each repo: its worktrees, and for a
/// repo it works in where it is (one it made, with no worktree) that
/// checkout on the branch it has out.
fn lead_checkouts(lead: &Value) -> Vec<Worktree> {
    let mut all = worktrees_of(lead);
    for given in lead.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        let dir = crate::worktrees::worktree_dir(lead, given);
        let folder = crate::worktrees::normalize_folder(&dir);
        if all.iter().any(|w| w.folder == folder) {
            continue;
        }
        let head = git(&dir, &["symbolic-ref", "--short", "-q", "HEAD"], None);
        let branch = head.out().trim().to_string();
        if head.ok && !branch.is_empty() {
            all.push(Worktree { folder, path: dir.clone(), dir, branch, base_branch: None });
        }
    }
    all
}

fn base_commit(record: &Value, folder: &str) -> Option<String> {
    record.get("worktrees").and_then(Value::as_array)?.iter().find_map(|w| {
        let f = w.get("folder").and_then(Value::as_str)?;
        (crate::worktrees::normalize_folder(&crate::worktrees::worktree_dir(record, f)) == folder)
            .then(|| w.get("baseCommit").and_then(Value::as_str).map(str::to_string))
            .flatten()
    })
}

/// Merges one repo's sub-thread branch ([sub]) into the coordinator's ([lead]).
fn merge_repo(sub: &Worktree, lead: &Worktree, base: Option<&str>, title: &str) -> RepoMerge {
    let dir = crate::worktrees::spelt_on_disk(&sub.dir);
    let repo = Path::new(&dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let (branch, into) = (sub.branch.clone(), lead.branch.clone());
    let out = |outcome, message: String, files: Vec<String>, tips: String| RepoMerge {
        repo: repo.clone(),
        branch: branch.clone(),
        into: into.clone(),
        outcome,
        message,
        files,
        tips,
    };
    if let Some(base) = base {
        if count(&dir, &format!("{base}..{branch}")) == Some(0) {
            return out(Outcome::Nothing, format!("{repo}: {branch} has no commits yet."), Vec::new(), String::new());
        }
    }
    match count(&dir, &format!("{into}..{branch}")) {
        Some(0) => return out(Outcome::In, format!("{repo}: {into} has all of {branch}."), Vec::new(), String::new()),
        Some(_) => {}
        None => return out(Outcome::Failed, format!("{repo}: could not compare {branch} with {into}."), Vec::new(), String::new()),
    }
    if Path::new(&sub.path).is_dir() && dirty(&sub.path) {
        return out(
            Outcome::Pending,
            format!("{repo}: {branch} has uncommitted changes; merged into {into} once they are committed."),
            Vec::new(),
            String::new(),
        );
    }
    let at = lead.path.as_str();
    if !Path::new(at).is_dir() {
        return out(Outcome::Pending, format!("{repo}: the orchestrator's worktree for {into} is missing."), Vec::new(), String::new());
    }
    let lock = worktree_lock(at);
    let _held = lock.locked();
    let head = git(at, &["rev-parse", "--abbrev-ref", "HEAD"], None);
    if !head.ok || head.out() != into {
        return out(Outcome::Pending, format!("{repo}: not merged yet: the orchestrator's worktree is not on {into}."), Vec::new(), String::new());
    }
    if in_progress(at) || dirty(at) {
        return out(
            Outcome::Pending,
            format!("{repo}: not merged yet: the orchestrator's worktree has uncommitted changes or a merge in progress."),
            Vec::new(),
            String::new(),
        );
    }
    let tips = format!("{}:{}", tip(at, &branch), tip(at, &into));
    // Predicted first, so a conflict never touches the coordinator's checkout.
    let tree = git(at, &["merge-tree", "--write-tree", "--name-only", "--no-messages", &into, &branch], None);
    let mut lines = tree.stdout.lines().map(str::trim).filter(|l| !l.is_empty());
    let oid = lines.next().unwrap_or_default();
    let is_oid = oid.len() >= 40 && oid.chars().all(|c| c.is_ascii_hexdigit());
    if !tree.ok {
        if !is_oid {
            return out(Outcome::Failed, format!("{repo}: could not check {branch} against {into}: {}", tree.stderr.trim()), Vec::new(), tips);
        }
        let files: Vec<String> = lines.map(str::to_string).collect();
        let shown = if files.is_empty() { "its files".to_string() } else { files.join(", ") };
        return out(Outcome::Conflicted, format!("{repo}: {branch} conflicts with {into} in {shown}."), files, tips);
    }
    let message = format!("Merge {branch} ({title}) into {into}");
    let merge = git(at, &["merge", "--no-ff", "--no-edit", "-m", &message, &branch], None);
    if !merge.ok {
        let _ = git(at, &["merge", "--abort"], None);
        return out(Outcome::Failed, format!("{repo}: merging {branch} into {into} failed: {}", merge.stderr.trim()), Vec::new(), tips);
    }
    out(Outcome::Merged, format!("{repo}: merged {branch} into {into}."), Vec::new(), tips)
}

/// Merges sub-thread [id]'s branches into its coordinator's, keeping the
/// outcome on its record. None for a thread that is no sub-thread, or whose
/// repos the coordinator does not share.
pub fn merge_into_coordinator(workspace: &Path, id: &str) -> Option<Gathered> {
    let records = threads::read_threads(workspace).ok()?;
    let of = |want: &str| records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(want));
    let sub = of(id)?;
    let parent = sub.get("parentId").and_then(Value::as_str)?;
    let lead = of(parent)?;
    let title = sub.get("title").and_then(Value::as_str).unwrap_or(id);
    let leads = lead_checkouts(lead);
    let mut repos = Vec::new();
    for w in worktrees_of(sub) {
        let Some(l) = leads.iter().find(|l| l.folder == w.folder) else { continue };
        if l.branch == w.branch {
            continue;
        }
        repos.push(merge_repo(&w, l, base_commit(sub, &w.folder).as_deref(), title));
    }
    if repos.is_empty() {
        return None;
    }
    // Sent back once for these tips: a turn that ends with the same conflict reports it instead.
    let conflicted: Vec<&RepoMerge> = repos.iter().filter(|r| r.outcome == Outcome::Conflicted).collect();
    let key = conflicted.iter().map(|r| format!("{}={}", r.repo, r.tips)).collect::<Vec<_>>().join(",");
    let handed_before = sub.get(KEY).and_then(|m| m.get("handedFor")).and_then(Value::as_str).unwrap_or_default();
    let hand_off = (!conflicted.is_empty() && key != handed_before).then(|| hand_off_note(&conflicted));
    let handed_for = if conflicted.is_empty() { String::new() } else { key };
    let gathered = Gathered { coordinator: parent.to_string(), repos, hand_off };
    let note: Vec<Value> = gathered
        .repos
        .iter()
        .map(|r| json!({"repo": r.repo, "branch": r.branch, "into": r.into, "outcome": r.outcome.wire(), "message": r.message, "files": r.files}))
        .collect();
    let state = gathered.state();
    let at = threads::dart_utc_now();
    let _ = threads::update_thread(workspace, id, |r| {
        threads::edited(r, |m| {
            let mut kept = json!({"state": state, "at": at, "repos": note});
            if !handed_for.is_empty() {
                kept["handedFor"] = handed_for.clone().into();
            }
            m.insert(KEY.into(), kept);
        })
    });
    Some(gathered)
}

/// A checkout a finished sub-thread leaves: the repo, the worktree's path and its branch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Leftover {
    pub repo: String,
    pub path: String,
    pub branch: String,
}

/// Whether [report] opens with done, said outright: what ends a sub-thread
/// ([retirable]). A report that opens any other way keeps it.
pub fn said_done(report: &str) -> bool {
    let text = report.trim_start_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    text.chars().take_while(|c| c.is_alphanumeric()).collect::<String>() == "done"
}

/// The checkouts sub-thread [id] leaves when it can be closed for good
/// (sublife1), or None while anything keeps it: it is no sub-thread, has
/// sub-threads of its own, waits on the operator, did not report done, or
/// has a checkout that is not the orchestrator's to gather, has changes not
/// committed (untracked files too), or holds a commit the orchestrator's
/// branch does not. Reads only.
pub fn retirable(workspace: &Path, id: &str) -> Option<Vec<Leftover>> {
    let records = threads::read_threads(workspace).ok()?;
    let of = |want: &str| records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(want));
    let sub = of(id)?;
    let lead = of(sub.get("parentId").and_then(Value::as_str)?)?;
    let has = |key: &str| sub.get(key).is_some_and(|v| !v.is_null() && v.as_str() != Some(""));
    if has("archivedAt") || has("needsYou") || !threads::descendants(&records, id).is_empty() {
        return None;
    }
    if !said_done(sub.get("lastReport").and_then(Value::as_str).unwrap_or_default()) {
        return None;
    }
    let leads = lead_checkouts(lead);
    let mut left = Vec::new();
    for w in worktrees_of(sub) {
        let l = leads.iter().find(|l| l.folder == w.folder)?;
        // It works in the orchestrator's own checkout of this repo: nothing of its own to remove.
        if l.branch == w.branch || l.path == w.path {
            continue;
        }
        let status = git(&w.path, &["status", "--porcelain"], None);
        if !status.ok || !status.out().is_empty() || in_progress(&w.path) {
            return None;
        }
        if !git(&l.path, &["merge-base", "--is-ancestor", &w.branch, &l.branch], None).ok {
            return None;
        }
        left.push(Leftover { repo: w.dir.clone(), path: w.path.clone(), branch: w.branch.clone() });
    }
    Some(left)
}

/// Removes what a closed sub-thread left: each checkout, then its branch,
/// whose every commit is on the orchestrator's. What could not go, by path.
pub fn clear_leftovers(left: &[Leftover]) -> Vec<String> {
    let mut kept = Vec::new();
    for l in left {
        match crate::worktrees::delete_worktree_fast(&l.repo, &l.path) {
            Ok(()) => {
                let gone = git(&l.repo, &["branch", "-D", &l.branch], None);
                if !gone.ok {
                    kept.push(format!("branch {}: {}", l.branch, gone.stderr.trim()));
                }
            }
            Err(why) => kept.push(format!("{}: {why}", l.path)),
        }
    }
    kept
}

fn hand_off_note(conflicted: &[&RepoMerge]) -> String {
    let lines: Vec<String> = conflicted
        .iter()
        .map(|r| {
            let files = if r.files.is_empty() { String::new() } else { format!(" (in {})", r.files.join(", ")) };
            format!("- {}: your branch {} conflicts with the orchestrator's branch {}{files}.", r.repo, r.branch, r.into)
        })
        .collect();
    format!(
        "[board] Your work could not be merged into the orchestrator's branch:\n{}\nIn your worktree of each of those repos, run `git merge {}` (a merge: no rebase, no reset), resolve the conflicts keeping both sides' intent, build and test, and commit the merge. Then report to the orchestrator. The merge into the orchestrator's branch runs again when your turn ends.",
        lines.join("\n"),
        conflicted.first().map(|r| r.into.as_str()).unwrap_or("<orchestrator branch>"),
    )
}

/// What a report says of its outcome, from how it opens (as the card reads it).
pub fn verdict(report: &str) -> &'static str {
    let text = report.trim_start_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    let lead: String = text.chars().take_while(|c| c.is_alphanumeric()).collect();
    match lead.as_str() {
        "done" => "done",
        "blocked" => "blocked",
        "failed" | "failing" | "fail" => "failed",
        _ => "done",
    }
}

/// When [record]'s last report was made, as epoch ms; 0 when never.
pub fn last_report_ms(record: &Value) -> i64 {
    record
        .get("lastReportAt")
        .and_then(Value::as_str)
        .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
        .map_or(0, |at| at.timestamp_millis())
}

/// How a sub-thread's turn ended.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ending {
    /// On its own closing line.
    Ended,
    /// On an error.
    Failed,
    /// Its agent's process went, or the operator stopped it.
    Stopped,
}

/// The report sent for a sub-thread whose turn ended without one. It opens
/// with blocked or failed, so the card and the coordinator read it as
/// waiting on the coordinator, never as done.
pub fn auto_report(id: &str, ending: Ending, gathered: Option<&Gathered>) -> String {
    let opening = match ending {
        Ending::Ended => "Blocked: my turn ended without a report, so CommandSlate sends this for me.",
        Ending::Failed => "Failed: my turn ended on an error before I reported, so CommandSlate sends this for me.",
        Ending::Stopped => "Blocked: my turn was stopped before I reported, so CommandSlate sends this for me.",
    };
    let mut out = format!(
        "{opening}\nRead where I stand with `slatectl thread show {id}`, then answer or redirect me with `slatectl thread send {id} \"...\"`."
    );
    if let Some(g) = gathered {
        out.push_str(&format!("\nBranch: {}", g.line()));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn sh(dir: &Path, args: &[&str]) {
        let r = git(&dir.to_string_lossy(), args, None);
        assert!(r.ok, "git {args:?}: {}", r.stderr);
    }

    fn commit(dir: &Path, file: &str, text: &str) {
        std::fs::write(dir.join(file), text).unwrap();
        sh(dir, &["add", "."]);
        sh(dir, &["commit", "-qm", file]);
    }

    fn rev(dir: &Path, r: &str) -> String {
        git(&dir.to_string_lossy(), &["rev-parse", r], None).out().to_string()
    }

    /// A repo, a coordinator worktree on `feature/lead`, a sub-thread's on
    /// `feature/sub` cut from it, and a workspace with both threads.
    fn scratch(name: &str) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cs-coord-merge-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, lead, sub, ws) = (root.join("app"), root.join("lead"), root.join("sub"), root.join("ws"));
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        sh(&repo, &["config", "user.email", "t@example.com"]);
        sh(&repo, &["config", "user.name", "T"]);
        commit(&repo, "a.txt", "one\n");
        sh(&repo, &["worktree", "add", "-q", "-b", "feature/lead", &lead.to_string_lossy(), "main"]);
        sh(&repo, &["worktree", "add", "-q", "-b", "feature/sub", &sub.to_string_lossy(), "feature/lead"]);
        let at = rev(&repo, "main");
        let records = json!([
            {"id": "t-lead", "title": "Lead", "mode": "chat_only", "coordinator": true, "folders": [repo],
             "worktrees": [{"folder": repo, "path": lead, "branch": "feature/lead", "baseBranch": "main", "baseCommit": at}]},
            {"id": "t-sub", "title": "Sub", "mode": "chat_only", "parentId": "t-lead", "folders": [repo],
             "worktrees": [{"folder": repo, "path": sub, "branch": "feature/sub", "baseBranch": "feature/lead", "baseCommit": at}]}
        ]);
        threads::seed_threads(&ws, &records.to_string());
        (root, repo, lead, sub, ws)
    }

    fn kept(ws: &Path) -> Value {
        threads::read_threads(ws).unwrap().into_iter().find(|r| r["id"] == "t-sub").unwrap()[KEY].clone()
    }

    #[test]
    fn a_sub_threads_commits_merge_into_the_coordinators_branch_with_a_merge_commit() {
        let (root, repo, lead, sub, ws) = scratch("clean");
        // Nothing committed yet: nothing to merge.
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.state(), "nothing");

        commit(&sub, "b.txt", "sub\n");
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.repos[0].outcome, Outcome::Merged, "{}", g.repos[0].message);
        assert_eq!(g.state(), "merged");
        assert!(g.hand_off.is_none());
        assert_eq!(std::fs::read_to_string(lead.join("b.txt")).unwrap(), "sub\n");
        // A merge, not a rebase or squash: the lead's tip has two parents, the sub's tip one of them.
        let parents = git(&lead.to_string_lossy(), &["rev-list", "--parents", "-n", "1", "HEAD"], None).out().to_string();
        assert_eq!(parents.split_whitespace().count(), 3);
        assert!(parents.contains(&rev(&repo, "feature/sub")));
        assert_eq!(kept(&ws)["state"], "merged");

        // Again with nothing new: already in.
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.repos[0].outcome, Outcome::In);
        assert_eq!(g.state(), "merged");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_conflict_leaves_the_coordinator_alone_and_sends_the_sub_thread_back_once_per_tips() {
        let (root, _repo, lead, sub, ws) = scratch("conflict");
        commit(&lead, "a.txt", "lead\n");
        commit(&sub, "a.txt", "sub\n");
        let before = rev(&lead, "HEAD");
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.repos[0].outcome, Outcome::Conflicted, "{}", g.repos[0].message);
        assert_eq!(g.repos[0].files, vec!["a.txt".to_string()]);
        assert_eq!(g.state(), "conflicted");
        let note = g.hand_off.expect("sent back");
        assert!(note.contains("git merge feature/lead"), "{note}");
        assert_eq!(rev(&lead, "HEAD"), before);
        assert!(git(&lead.to_string_lossy(), &["status", "--porcelain"], None).out().is_empty());
        assert_eq!(kept(&ws)["state"], "conflicted");

        // The same conflict again: no second hand-off.
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert!(g.hand_off.is_none());

        // The sub-thread merges the coordinator's branch in and resolves: the next merge goes in.
        let _ = git(&sub.to_string_lossy(), &["merge", "feature/lead"], None);
        std::fs::write(sub.join("a.txt"), "both\n").unwrap();
        sh(&sub, &["add", "."]);
        sh(&sub, &["commit", "-qm", "resolve"]);
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.repos[0].outcome, Outcome::Merged, "{}", g.repos[0].message);
        assert_eq!(std::fs::read_to_string(lead.join("a.txt")).unwrap(), "both\n");
        assert!(kept(&ws).get("handedFor").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_dirty_coordinator_worktree_or_sub_thread_waits() {
        let (root, _repo, lead, sub, ws) = scratch("dirty");
        commit(&sub, "b.txt", "sub\n");
        std::fs::write(lead.join("a.txt"), "editing\n").unwrap();
        let g = merge_into_coordinator(&ws, "t-sub").unwrap();
        assert_eq!(g.repos[0].outcome, Outcome::Pending);
        assert_eq!(g.state(), "pending");
        sh(&lead, &["checkout", "--", "a.txt"]);
        std::fs::write(sub.join("b.txt"), "half done\n").unwrap();
        assert_eq!(merge_into_coordinator(&ws, "t-sub").unwrap().repos[0].outcome, Outcome::Pending);
        assert!(!lead.join("b.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn report(ws: &Path, said: &str) {
        threads::update_thread(ws, "t-sub", |r| {
            threads::edited(r, |m| {
                m.insert("lastReport".into(), said.into());
            })
        })
        .unwrap();
    }

    #[test]
    fn a_sub_thread_is_closed_only_once_it_said_done_with_all_its_work_on_the_coordinators_branch() {
        let (root, repo, lead, sub, ws) = scratch("retire");
        commit(&sub, "b.txt", "sub\n");
        report(&ws, "Blocked: waiting on the schema");
        merge_into_coordinator(&ws, "t-sub").unwrap();
        assert!(retirable(&ws, "t-sub").is_none(), "not done");
        assert!(retirable(&ws, "t-lead").is_none(), "no sub-thread");

        report(&ws, "Done. Built and tested.");
        // A commit the coordinator's branch does not have keeps it.
        commit(&sub, "c.txt", "more\n");
        assert!(retirable(&ws, "t-sub").is_none(), "unmerged commit");
        merge_into_coordinator(&ws, "t-sub").unwrap();
        // So does a file it has not committed, tracked or not.
        std::fs::write(sub.join("notes.txt"), "draft\n").unwrap();
        assert!(retirable(&ws, "t-sub").is_none(), "uncommitted file");
        std::fs::remove_file(sub.join("notes.txt")).unwrap();

        let left = retirable(&ws, "t-sub").expect("done and merged");
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].branch, "feature/sub");
        assert_eq!(clear_leftovers(&left), Vec::<String>::new());
        assert!(!git(&repo.to_string_lossy(), &["rev-parse", "--verify", "-q", "refs/heads/feature/sub"], None).ok, "its branch is gone");
        let listed = git(&repo.to_string_lossy(), &["worktree", "list", "--porcelain"], None).out().to_string();
        assert!(!listed.contains("feature/sub"), "{listed}");
        // Its work stays on the coordinator's branch and checkout.
        assert_eq!(std::fs::read_to_string(lead.join("c.txt")).unwrap().trim(), "more");
        assert!(git(&repo.to_string_lossy(), &["rev-parse", "--verify", "-q", "refs/heads/feature/lead"], None).ok);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_thread_that_is_no_sub_thread_is_left_alone() {
        let (root, _repo, _lead, _sub, ws) = scratch("lead");
        assert!(merge_into_coordinator(&ws, "t-lead").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_report_sent_for_a_silent_turn_never_reads_as_done() {
        for ending in [Ending::Ended, Ending::Failed, Ending::Stopped] {
            let text = auto_report("t-sub", ending, None);
            assert_ne!(verdict(&text), "done", "{text}");
            assert!(text.contains("slatectl thread show t-sub"));
        }
        assert_eq!(verdict("Done. Branch x"), "done");
        assert_eq!(verdict("**Blocked** on y"), "blocked");
        assert_eq!(verdict("failed: z"), "failed");
    }

    #[test]
    fn the_last_report_time_is_read_from_the_record() {
        assert_eq!(last_report_ms(&json!({})), 0);
        assert_eq!(last_report_ms(&json!({"lastReportAt": "2026-01-01T00:00:00.000Z"})), 1_767_225_600_000);
        assert_eq!(last_report_ms(&json!({"lastReportAt": "2026-01-01T00:00:00.000123Z"})), 1_767_225_600_000);
    }

    #[test]
    fn the_group_state_reads_the_worst_repo() {
        use Outcome::*;
        assert_eq!(state_of([Merged, Conflicted]), "conflicted");
        assert_eq!(state_of([Merged, Pending]), "pending");
        assert_eq!(state_of([Merged, Nothing, In]), "merged");
        assert_eq!(state_of([Nothing]), "nothing");
    }
}
