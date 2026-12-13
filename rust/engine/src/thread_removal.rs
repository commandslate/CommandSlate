//! What closing a thread would also close (subrm1): its sub-threads at
//! every depth, parents before their children, and per thread the
//! worktrees it owns that hold work not merged into their base. Reads only:
//! `deleteThread` leaves every one of those worktrees as a leftover, the
//! root's and each sub-thread's alike, so this is what the close dialogs
//! name before the operator confirms.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::threads::{self, WriteError};
use crate::worktrees::{git, has_changes};

/// The `threadRemoval` reply for closing [thread_id] in [ws]. [workspace_dir]
/// is echoed as the client sent it.
pub fn preview(ws: &Path, workspace_dir: &str, thread_id: &str) -> Result<Value, WriteError> {
    let records = threads::read_threads(ws).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let Some(thread) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id)) else {
        return Err((crate::wire::ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")));
    };
    let text = |r: &Value, key: &str| r.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    let sub_threads: Vec<Value> = threads::descendants(&records, thread_id)
        .into_iter()
        .map(|(sub, depth)| {
            json!({
                "id": text(sub, "id"),
                "title": text(sub, "title"),
                "parentId": text(sub, "parentId"),
                "depth": depth,
                "unmerged": unmerged(sub),
            })
        })
        .collect();
    Ok(json!({
        "type": crate::wire::reply::THREAD_REMOVAL,
        "workspaceDir": workspace_dir,
        "threadId": thread_id,
        "unmerged": unmerged(thread),
        "subThreads": sub_threads,
    }))
}

/// [record]'s own worktrees with commits not in their base or uncommitted
/// changes. A sub-thread working in its parent's worktrees owns none: they
/// stay with the parent.
pub fn unmerged(record: &Value) -> Vec<Value> {
    let Some(map) = record.as_object() else { return Vec::new() };
    if threads::worktree_owner_id(map).is_some() {
        return Vec::new();
    }
    map.get("worktrees").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object).filter_map(worktree_work).collect()
}

/// One worktree's [UnmergedWork], when it holds any.
fn worktree_work(w: &Map<String, Value>) -> Option<Value> {
    let text = |key: &str| w.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    let (folder, branch) = (text("folder")?, text("branch")?);
    if !Path::new(folder).is_dir() {
        return None;
    }
    let ahead = [text("baseBranch"), text("baseCommit")]
        .into_iter()
        .flatten()
        .find(|base| git(folder, &["rev-parse", "--verify", "--quiet", &format!("{base}^{{commit}}")], None).ok)
        .and_then(|base| {
            let n = git(folder, &["rev-list", "--count", &format!("{base}..refs/heads/{branch}")], None);
            n.ok.then(|| n.out().parse::<i64>().ok()).flatten()
        })
        .unwrap_or(0);
    let dirty = text("path").is_some_and(|path| Path::new(path).is_dir() && has_changes(path));
    (ahead > 0 || dirty).then(|| {
        let repo =
            Path::new(folder.trim_end_matches(['/', '\\'])).file_name().map_or_else(|| folder.to_string(), |n| n.to_string_lossy().into_owned());
        json!({"repo": repo, "branch": branch, "ahead": ahead, "dirty": dirty})
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    use crate::worktrees::InUse;

    fn git_in(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    fn commit(dir: &Path, file: &str) {
        fs::write(dir.join(file), file).unwrap();
        git_in(dir, &["add", "."]);
        git_in(dir, &["commit", "-q", "-m", file]);
    }

    /// A data root with workspace `demo` over one repo, `app`, and a
    /// thread tree: t-1 (worktree one commit ahead of main), its sub-thread
    /// t-2 on a worktree of its own (clean, nothing ahead, an edit left
    /// uncommitted), t-3 under t-2 working in t-2's worktree, and t-4 under
    /// t-1 on a worktree whose work is all in main.
    fn tree(name: &str) -> (std::path::PathBuf, std::path::PathBuf, String, [String; 3]) {
        let root = std::env::temp_dir().join(format!("cs-engine-subrm-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("app");
        fs::create_dir_all(&repo).unwrap();
        git_in(&repo, &["init", "-q", "-b", "main"]);
        commit(&repo, "base.txt");
        let wt = |n: &str, branch: &str, from: &str| {
            let path = root.join(format!("wt-{n}"));
            git_in(&repo, &["worktree", "add", "-q", "-b", branch, path.to_str().unwrap(), from]);
            path
        };
        let one = wt("1", "feature/one", "main");
        commit(&one, "one.txt");
        let two = wt("2", "feature/two", "feature/one");
        fs::write(two.join("one.txt"), "edited").unwrap();
        let four = wt("4", "feature/four", "main");
        let ws = root.join("workspaces").join("demo-1");
        fs::create_dir_all(&ws).unwrap();
        let folder = repo.to_string_lossy().into_owned();
        crate::workspaces::seed_workspaces(&root, &json!([{"name": "demo", "boardDirName": "demo-1", "folders": [folder]}]).to_string());
        let w =
            |path: &Path, branch: &str, base: &str| json!([{"folder": folder, "path": path.to_string_lossy(), "branch": branch, "baseBranch": base}]);
        let records = json!([
            {"id": "t-1", "title": "Root", "dir": "t-1", "worktrees": w(&one, "feature/one", "main")},
            {"id": "t-2", "title": "Child", "dir": "t-2", "parentId": "t-1", "ownWorktrees": true,
             "worktrees": w(&two, "feature/two", "feature/one")},
            {"id": "t-3", "title": "Grandchild", "dir": "t-3", "parentId": "t-2",
             "worktrees": w(&two, "feature/two", "feature/one")},
            {"id": "t-4", "title": "Landed", "dir": "t-4", "parentId": "t-1", "ownWorktrees": true,
             "worktrees": w(&four, "feature/four", "main")},
            {"id": "t-5", "title": "Other", "dir": "t-5"}
        ]);
        threads::seed_threads(&ws, &records.to_string());
        let paths = [one, two, four].map(|p| p.to_string_lossy().into_owned());
        (root, ws, folder, paths)
    }

    #[test]
    fn the_preview_lists_every_descendant_and_the_work_not_merged() {
        let (root, ws, _, _) = tree("preview");
        let reply = preview(&ws, "/as/sent", "t-1").unwrap();
        assert_eq!(reply["type"], "threadRemoval");
        assert_eq!(reply["workspaceDir"], "/as/sent");
        assert_eq!(reply["threadId"], "t-1");
        assert_eq!(reply["unmerged"], json!([{"repo": "app", "branch": "feature/one", "ahead": 1, "dirty": false}]));
        let subs = reply["subThreads"].as_array().unwrap();
        let shape: Vec<(&str, &str, i64)> =
            subs.iter().map(|s| (s["id"].as_str().unwrap(), s["parentId"].as_str().unwrap(), s["depth"].as_i64().unwrap())).collect();
        assert_eq!(shape, [("t-2", "t-1", 1), ("t-3", "t-2", 2), ("t-4", "t-1", 1)]);
        assert_eq!(subs[0]["title"], "Child");
        assert_eq!(subs[0]["unmerged"], json!([{"repo": "app", "branch": "feature/two", "ahead": 0, "dirty": true}]));
        assert_eq!(subs[1]["unmerged"], json!([]), "it works in its parent's worktree");
        assert_eq!(subs[2]["unmerged"], json!([]), "nothing it has is missing from main");
        // A sub-thread's preview is its own subtree; a leaf has none.
        let sub = preview(&ws, "/as/sent", "t-2").unwrap();
        assert_eq!(sub["subThreads"].as_array().unwrap().len(), 1);
        assert_eq!(preview(&ws, "/as/sent", "t-5").unwrap()["subThreads"], json!([]));
        assert!(preview(&ws, "/as/sent", "t-9").is_err());
        // Reads only.
        assert_eq!(threads::read_threads(&ws).unwrap().len(), 5);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn every_removed_descendants_worktree_is_left_over_as_the_roots_is() {
        let (root, ws, folder, paths) = tree("cleanup");
        let idle = InUse::default();
        let leftover = |path: &str| crate::worktrees::leftover(&root, &ws, &folder, path, &idle);
        for path in &paths {
            assert!(leftover(path).is_err(), "{path} is held while its thread is listed");
        }
        threads::remove_thread(&ws, "t-1").unwrap();
        for path in &paths {
            let (_, entry, thread) = leftover(path).unwrap_or_else(|(_, e)| panic!("{path}: {e}"));
            assert!(thread.is_none());
            // Left as it was: nothing on disk or on the branch went.
            assert!(Path::new(&entry.path).is_dir());
        }
        assert!(Path::new(&paths[1]).join("one.txt").is_file());
        assert_eq!(fs::read_to_string(Path::new(&paths[1]).join("one.txt")).unwrap(), "edited");
        let _ = fs::remove_dir_all(&root);
    }
}
