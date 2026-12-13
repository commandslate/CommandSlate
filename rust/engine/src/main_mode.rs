// Main mode (`merge_to_main`): after each turn of a thread started with it,
// the thread's commits are merged into its base in each repo's main checkout,
// locally, through `link_thread_writes::merge_to_base` (which syncs the
// branch from the base first). The operator opts in per thread when
// starting it, so this is their ask. One merge runs per repo at a time.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{json, Value};

use crate::link_thread_work::worktrees_of;
use crate::link_thread_writes::{merge_to_base, MergeOutcome};
use crate::sync::Locked;
use crate::threads;

/// One repo's merge after a turn.
pub struct Merged {
    pub repo: String,
    pub outcome: MergeOutcome,
    pub message: String,
}

/// Whether [record] is a thread that merges to main after each turn.
pub fn merges_to_main(record: &Value) -> bool {
    record.get("merge_to_main").and_then(Value::as_bool) == Some(true)
}

/// One lock per repo, so two threads' merges into the same base go in turn.
fn repo_lock(folder: &str) -> Arc<Mutex<()>> {
    static LOCKS: LazyLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = LazyLock::new(Mutex::default);
    LOCKS.locked().entry(crate::worktrees::normalize_folder(folder)).or_default().clone()
}

/// Merges thread [id]'s branches into their bases, for a thread in main
/// mode; nothing for any other.
pub fn after_turn(workspace: &Path, id: &str) -> Vec<Merged> {
    let Ok(records) = threads::read_threads(workspace) else { return Vec::new() };
    let Some(record) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(id)) else {
        return Vec::new();
    };
    if !merges_to_main(record) {
        return Vec::new();
    }
    let roles = record.get("repoRoles").cloned().unwrap_or(Value::Null);
    let mut out = Vec::new();
    for w in worktrees_of(record) {
        if roles.get(&w.folder).and_then(Value::as_str) == Some("investigate") {
            continue;
        }
        let dir = crate::worktrees::spelt_on_disk(&w.dir);
        if !Path::new(&dir).is_dir() || !Path::new(&w.path).is_dir() {
            continue;
        }
        let Some(base) = w.base_branch.clone().filter(|b| !b.is_empty()) else { continue };
        let repo = Path::new(&dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let lock = repo_lock(&dir);
        let _held = lock.locked();
        let (outcome, message, _) = merge_to_base(&dir, &w, &base, &repo);
        out.push(Merged { repo, outcome, message });
    }
    if out.iter().any(|m| m.outcome != MergeOutcome::UpToDate) {
        let note: Vec<Value> = out.iter().map(|m| json!({"repo": m.repo, "outcome": m.outcome.wire(), "message": m.message})).collect();
        let at = threads::dart_utc_now();
        let _ = threads::update_thread(workspace, id, |r| {
            threads::edited(r, |m| {
                m.insert("mainModeMerged".into(), json!({"at": at, "repos": note}));
            })
        });
    }
    out
}

/// What the thread's agent is told when a merge could not go in, or None
/// when every repo merged or had nothing to merge.
pub fn hand_off(merged: &[Merged]) -> Option<String> {
    let stuck: Vec<&Merged> = merged.iter().filter(|m| m.outcome == MergeOutcome::Conflicted).collect();
    if stuck.is_empty() {
        return None;
    }
    let lines: Vec<String> = stuck.iter().map(|m| format!("- {}", m.message)).collect();
    Some(format!(
        "[board] Main mode could not merge this turn's work:\n{}\nIn each of those worktrees, rebase your branch onto the base, resolve the conflicts, build, and commit. The merge runs again when your turn ends.",
        lines.join("\n")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::worktrees::git;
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

    /// A repo on main, a thread worktree on `feature/t`, and a workspace
    /// whose one thread works there in main mode.
    fn scratch(name: &str) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cs-main-mode-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, wt, ws) = (root.join("app"), root.join("wt"), root.join("ws"));
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&ws).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        sh(&repo, &["config", "user.email", "t@example.com"]);
        sh(&repo, &["config", "user.name", "T"]);
        commit(&repo, "a.txt", "one\n");
        sh(&repo, &["worktree", "add", "-q", "-b", "feature/t", &wt.to_string_lossy(), "main"]);
        let at = git(&repo.to_string_lossy(), &["rev-parse", "main"], None).out().to_string();
        let record = json!([{"id": "t-1", "title": "T", "mode": "chat_only", "merge_to_main": true,
            "folders": [repo], "worktrees": [{"folder": repo, "path": wt, "branch": "feature/t", "baseBranch": "main", "baseCommit": at}]}]);
        threads::seed_threads(&ws, &record.to_string());
        (root, repo, wt, ws)
    }

    #[test]
    fn a_turns_commits_land_on_main_and_a_conflict_goes_back_to_the_agent() {
        let (root, repo, wt, ws) = scratch("turn");
        commit(&wt, "b.txt", "thread\n");
        let merged = after_turn(&ws, "t-1");
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].outcome, MergeOutcome::Done, "{}", merged[0].message);
        assert_eq!(std::fs::read_to_string(repo.join("b.txt")).unwrap(), "thread\n");
        assert!(hand_off(&merged).is_none());
        let record = &threads::read_threads(&ws).unwrap()[0];
        assert_eq!(record["mainModeMerged"]["repos"][0]["outcome"], "done");

        // main moves on under the thread in the same file: the next merge conflicts and main is left as it was.
        commit(&repo, "b.txt", "main\n");
        commit(&wt, "b.txt", "thread again\n");
        let main_at = git(&repo.to_string_lossy(), &["rev-parse", "main"], None).out().to_string();
        let merged = after_turn(&ws, "t-1");
        assert_eq!(merged[0].outcome, MergeOutcome::Conflicted, "{}", merged[0].message);
        assert_eq!(git(&repo.to_string_lossy(), &["rev-parse", "main"], None).out(), main_at);
        assert!(git(&repo.to_string_lossy(), &["status", "--porcelain"], None).out().is_empty());
        assert!(hand_off(&merged).unwrap().starts_with("[board] Main mode could not merge"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_thread_not_in_main_mode_is_left_alone() {
        let (root, repo, wt, ws) = scratch("off");
        threads::update_thread(&ws, "t-1", |mut r| {
            r["merge_to_main"] = false.into();
            r
        })
        .unwrap();
        commit(&wt, "b.txt", "thread\n");
        assert!(after_turn(&ws, "t-1").is_empty());
        assert!(!repo.join("b.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}
