//! Archived worktrees (wtm5): a leftover's checkout deleted while its
//! branch and a record stay, so it can be put back at the same path later
//! with its setup run again. Gentler than a delete for parked work: the
//! folder's disk comes back, nothing on the branch is lost, and the way
//! back is one click.
//!
//! Only a worktree a delete would take is archived (never a main checkout,
//! an open thread's, a locked or live one), and only a clean one on a
//! branch: uncommitted changes would not survive. The records live in the
//! workspace folder's `archived-worktrees.json`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Value};

use crate::sync::Locked;
use crate::threads::{self, WriteError};
use crate::wire::{ERROR_UNKNOWN_WORKSPACE, ERROR_WORKTREE_REFUSED};
use crate::worktree_guard as guard;
use crate::worktree_setup as setup;
use crate::worktrees::{self, first_line, git, normalize_folder, real_folder, InUse};

const FILE: &str = "archived-worktrees.json";

/// Held across each read-modify-write of a workspace's records.
static WRITES: Mutex<()> = Mutex::new(());

fn file(ws: &Path) -> PathBuf {
    ws.join(FILE)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// The archived worktrees of [ws], newest last; none when the file is missing or damaged.
pub fn read(ws: &Path) -> Vec<Value> {
    fs::read_to_string(file(ws))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
}

fn write(ws: &Path, list: &[Value]) -> Result<(), WriteError> {
    let text = serde_json::to_string_pretty(list).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, format!("{FILE}: {e}")))?;
    crate::workspaces::write_file(&file(ws), &text)
}

/// Whether [record] is the archived worktree of [repo] at [path].
fn names(record: &Value, repo: &str, path: &str) -> bool {
    let field = |k: &str| record.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    real_folder(&field("repo")) == real_folder(repo) && normalize_folder(&field("path")) == normalize_folder(path)
}

/// The records of [ws] whose repo is one of [repos], for the `worktrees` reply.
pub fn of_repos(ws: &Path, repos: &[String]) -> Vec<Value> {
    let repos: Vec<String> = repos.iter().map(|r| real_folder(r)).collect();
    read(ws).into_iter().filter(|r| r.get("repo").and_then(Value::as_str).is_some_and(|repo| repos.contains(&real_folder(repo)))).collect()
}

/// `archiveWorktree`: the leftover worktree of [repo] at [path] deleted and
/// recorded, its branch kept. Refused as a delete refuses it, and for one
/// with no branch or with uncommitted changes. Returns the reply body.
pub fn archive(data_root: &Path, workspace_dir: &str, repo: &str, path: &str, in_use: &InUse) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let record = archive_in(data_root, &ws, repo, path, in_use)?;
    Ok(json!({"type": "worktreeArchived", "workspaceDir": ws.to_string_lossy(), "archived": record}))
}

/// [archive] for the known workspace [ws]: the record kept.
pub(crate) fn archive_in(data_root: &Path, ws: &Path, repo: &str, path: &str, in_use: &InUse) -> Result<Value, WriteError> {
    let refuse = |why: String| Err((ERROR_WORKTREE_REFUSED, why));
    let (repo, entry, thread) = worktrees::leftover(data_root, ws, repo, path, in_use)?;
    let Some(branch) = entry.branch.clone() else {
        return refuse(format!("{path} is on no branch, so there is nothing to keep; delete it instead"));
    };
    if worktrees::has_changes(&entry.path) {
        return refuse(format!("{path} has uncommitted changes, which an archive would lose; commit or stash them first"));
    }
    let head = git(&entry.path, &["rev-parse", "HEAD"], None);
    let mut record = json!({
        "repo": repo,
        "path": entry.path,
        "branch": branch,
        "head": if head.ok { head.out() } else { "" },
        "archivedAt": now_ms(),
    });
    if let Some(t) = &thread {
        record["threadId"] = t.get("id").cloned().unwrap_or(Value::Null);
        record["threadTitle"] = t.get("title").cloned().unwrap_or(Value::Null);
    }
    if let Some(marker) = worktrees::read_marker(Path::new(&entry.path)) {
        record["marker"] = marker;
    }
    worktrees::delete_worktree_fast(&repo, &entry.path).map_err(|e| (ERROR_WORKTREE_REFUSED, e))?;
    let (root, key) = crate::db::place_of(ws);
    if let Err(e) = crate::db::forget_worktree_row(&root, &key, &entry.path) {
        eprintln!("worktrees: could not drop the archived worktree's stored row: {e}");
    }
    let _held = WRITES.locked();
    let mut list = read(ws);
    list.retain(|r| !names(r, &repo, &entry.path));
    list.push(record.clone());
    write(ws, &list)
        .map_err(|(code, e)| (code, format!("{path} was deleted, but its archive record could not be kept ({e}); its branch {branch} stays")))?;
    Ok(record)
}

/// `restoreWorktree`: the archived worktree of [repo] at [path] checked out
/// again at its path on its branch (made again from the recorded commit if
/// the branch went), its record dropped. Its setup (copies, install, setup
/// commands) runs behind the reply, the worktree reading as preparing
/// meanwhile. Returns the reply body.
pub fn restore(data_root: &Path, workspace_dir: &str, repo: &str, path: &str) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let refuse = |why: String| Err((ERROR_WORKTREE_REFUSED, why));
    let Some(record) = read(&ws).into_iter().find(|r| names(r, repo, path)) else {
        return refuse(format!("no worktree is archived at {path}"));
    };
    let field = |k: &str| record.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
    let (branch, head, path) = (field("branch"), field("head"), field("path"));
    let Some(repo) = crate::workspaces::folders(data_root, &ws).into_iter().find(|f| real_folder(f) == real_folder(&field("repo"))) else {
        return refuse(format!("{} is no longer a repo of this workspace", field("repo")));
    };
    // Everything from here runs in the repo's turn, so two restores of the
    // same record (a double click, two windows) cannot both pass the checks:
    // the second finds the record gone or the path taken, and never reaches
    // the undo below, which would take the first one's checkout.
    let turn = guard::RepoTurn::take(&repo);
    if !read(&ws).iter().any(|r| names(r, &repo, &path)) {
        return refuse(format!("{path} was restored or forgotten meanwhile"));
    }
    if worktrees::occupied(&path) || guard::admin_entry(&repo, &path).is_some() {
        return refuse(format!("{path} is taken now; move what is there first"));
    }
    // The branch went since: made again where it was, and taken back out
    // should the restore fail after all.
    let mut remade: Option<(&str, &str)> = None;
    if !git(&repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")], None).ok {
        if head.is_empty() || !git(&repo, &["branch", &branch, &head], None).ok {
            return refuse(format!("its branch {branch} is gone, and so is the commit it was on"));
        }
        remade = Some((&branch, &head));
    }
    let parent = worktrees::parent_dir(&path);
    if !parent.is_empty() {
        if let Err(e) = fs::create_dir_all(&parent) {
            worktrees::undo_add(&repo, &path, remade);
            return refuse(format!("could not create {parent} - {e}"));
        }
    }
    let config = setup::SetupConfig::load(&repo);
    let preparing = guard::Preparing::begin(&repo, &path);
    let add = worktrees::add_locked(&repo, &path, None, &branch, &config.sparse);
    if !add.ok {
        preparing.abandon();
        // Safe: git had no entry at the path before this add, checked in the turn.
        worktrees::undo_add(&repo, &path, remade);
        let why = first_line(if add.stderr.trim().is_empty() { &add.stdout } else { &add.stderr });
        return refuse(format!("{path} could not be checked out again: {why}"));
    }
    preparing.made();
    let marker = record.get("marker").cloned().unwrap_or_else(|| json!({"branch": branch, "repo": repo, "createdAt": now_ms()}));
    worktrees::write_marker(&path, &marker);
    {
        let _held = WRITES.locked();
        let mut list = read(&ws);
        list.retain(|r| !names(r, &repo, &path));
        if let Err((_, e)) = write(&ws, &list) {
            eprintln!("worktrees: {path} is back, but its archive record could not be dropped: {e}");
        }
    }
    drop(turn);
    crate::worktree_usage::changed();
    let (r, p) = (repo.clone(), path.clone());
    std::thread::spawn(move || {
        if let Some(note) = setup::set_up(&r, &p, &config, &[]) {
            eprintln!("worktrees: setting up the restored {p}: {note}");
        }
        // Unlocks it: ready.
        drop(preparing);
        crate::worktree_usage::changed();
    });
    Ok(json!({"type": "worktreeRestored", "workspaceDir": ws.to_string_lossy(), "path": path, "branch": branch}))
}

/// `forgetArchivedWorktree`: the record of the archived worktree of [repo]
/// at [path] dropped. Its branch stays in the repo.
pub fn forget(data_root: &Path, workspace_dir: &str, repo: &str, path: &str) -> Result<(), WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let _held = WRITES.locked();
    let mut list = read(&ws);
    let before = list.len();
    list.retain(|r| !names(r, repo, path));
    if list.len() == before {
        return Err((ERROR_WORKTREE_REFUSED, format!("no worktree is archived at {path}")));
    }
    write(&ws, &list)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn archiving_takes_the_folder_keeps_the_branch_and_restoring_puts_it_back() {
        let base = std::env::temp_dir().join(format!("cs-archive-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (data_root, repo, wt) = (base.join("data"), base.join("repo"), base.join("wt/feature"));
        let ws = threads::workspaces_data_root(&data_root).join("demo-1");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&ws).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join("a.txt"), "a").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
        fs::create_dir_all(wt.parent().unwrap()).unwrap();
        sh(&repo, &["worktree", "add", "-q", "-b", "feature", wt.to_str().unwrap()]);
        let repo_s = repo.to_string_lossy().into_owned();
        let wt_s = fs::canonicalize(&wt).unwrap().to_string_lossy().into_owned();

        // A dirty one is refused; a clean one goes, its branch kept.
        fs::write(wt.join("b.txt"), "b").unwrap();
        crate::workspaces::seed_workspaces(&data_root, &json!([{"name": "demo", "boardDirName": "demo-1", "folders": [repo_s]}]).to_string());
        let refused = archive_in(&data_root, &ws, &repo_s, &wt_s, &InUse::default()).unwrap_err();
        assert!(refused.1.contains("uncommitted"), "{}", refused.1);
        fs::remove_file(wt.join("b.txt")).unwrap();
        let record = archive_in(&data_root, &ws, &repo_s, &wt_s, &InUse::default()).unwrap();
        assert_eq!(record["branch"], "feature");
        assert!(!wt.exists());
        assert!(git(&repo_s, &["rev-parse", "--verify", "refs/heads/feature"], None).ok);
        assert_eq!(read(&ws).len(), 1);

        // Restored at its path on its branch, the record gone.
        let ws_s = ws.to_string_lossy().into_owned();
        restore(&data_root, &ws_s, &repo_s, &wt_s).unwrap();
        assert!(wt.join("a.txt").exists());
        assert_eq!(git(&wt_s, &["branch", "--show-current"], None).out(), "feature");
        assert!(read(&ws).is_empty());

        // Archived again with its branch deleted, then restored twice at once:
        // one restores (making the branch again), the other is refused and
        // leaves the first one's checkout alone.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
        while guard::is_preparing(&wt_s) && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        archive_in(&data_root, &ws, &repo_s, &wt_s, &InUse::default()).unwrap();
        sh(&repo, &["branch", "-D", "feature"]);
        let both: Vec<_> = (0..2)
            .map(|_| {
                let (d, w, r, p) = (data_root.clone(), ws_s.clone(), repo_s.clone(), wt_s.clone());
                std::thread::spawn(move || restore(&d, &w, &r, &p))
            })
            .collect();
        let outcomes: Vec<_> = both.into_iter().map(|t| t.join().unwrap()).collect();
        assert_eq!(outcomes.iter().filter(|o| o.is_ok()).count(), 1, "{outcomes:?}");
        assert!(wt.join("a.txt").exists());
        assert_eq!(git(&wt_s, &["branch", "--show-current"], None).out(), "feature");
        assert!(guard::admin_entry(&repo_s, &wt_s).is_some());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_failed_restore_takes_back_the_branch_it_made_again() {
        let base = std::env::temp_dir().join(format!("cs-archive-fail-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (data_root, repo) = (base.join("data"), base.join("repo"));
        let ws = threads::workspaces_data_root(&data_root).join("demo-1");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&ws).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join("a.txt"), "a").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
        let repo_s = fs::canonicalize(&repo).unwrap().to_string_lossy().into_owned();
        let head = git(&repo_s, &["rev-parse", "HEAD"], None).out().to_string();
        crate::workspaces::seed_workspaces(&data_root, &json!([{"name": "demo", "boardDirName": "demo-1", "folders": [repo_s]}]).to_string());
        // Its parent is a file, so the folder cannot be made.
        fs::write(base.join("blocker"), "x").unwrap();
        let path = base.join("blocker/wt").to_string_lossy().into_owned();
        write(&ws, &[json!({"repo": repo_s, "path": path, "branch": "gone", "head": head, "archivedAt": 0})]).unwrap();
        assert!(restore(&data_root, &ws.to_string_lossy(), &repo_s, &path).is_err());
        assert!(!git(&repo_s, &["rev-parse", "--verify", "--quiet", "refs/heads/gone"], None).ok, "the branch made again is taken back");
        assert_eq!(read(&ws).len(), 1, "the record stays");
        let _ = fs::remove_dir_all(&base);
    }
}
