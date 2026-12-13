// A fork of a thread that holds a worktree, on a real repo in a scratch data
// root: the fork gets a checkout of its own, cut from the thread's branch as
// it is committed, and the thread's own checkout and branch are left alone.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use cs_engine::thread_fork;
use cs_engine::threads;
use cs_engine::worktrees::add_repo_to_thread;
use serde_json::{json, Value};

const PARENT: &str = "t-122d962f533e30e2";

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

struct Scratch {
    root: PathBuf,
    workspace: PathBuf,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A data root with one workspace listing repo `app`, and one Chat only
/// thread whose conversation has one finished turn.
fn scratch(name: &str) -> Scratch {
    let root = std::env::temp_dir().join(format!("cs-engine-fork-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let data = root.join("data");
    let workspace = data.join("workspaces").join("demo-1");
    fs::create_dir_all(&workspace).unwrap();
    let repo = root.join("src").join("app");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    fs::write(repo.join("README"), "hi\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "first"]);
    let entries = vec![json!({"name": "demo", "boardDirName": "demo-1", "folders": [repo.to_string_lossy()]})];
    cs_engine::db::write(&data, |tx| {
        let folder = |e: &serde_json::Map<String, Value>| e.get("boardDirName").and_then(Value::as_str).map(str::to_string);
        cs_engine::db::put_workspaces(tx, &entries, folder).map_err(|e| e.to_string())
    })
    .unwrap();
    fs::write(data.join("settings.json"), json!({"worktreesRoot": root.join("wt").to_string_lossy()}).to_string()).unwrap();
    let thread = json!({"id": PARENT, "title": "Fix the cache", "dir": PARENT, "origin": "created", "provider": "claude", "mode": "chat_only"});
    let (store, key) = cs_engine::db::place_of(&workspace);
    cs_engine::db::write(&store, |tx| cs_engine::db::put_threads(tx, &key, &[thread]).map_err(|e| e.to_string())).unwrap();
    let target = threads::resolve_chat(&workspace, PARENT).unwrap();
    for line in [
        cs_engine::thread_chat::user_turn_record("claude", "first ask", Some("u-1")),
        json!({"v": 1, "ts": "2026-12-05T10:00:02.000Z", "provider": "claude", "kind": "turn_end"}).to_string(),
    ] {
        threads::append_record(&target, &line).unwrap();
    }
    Scratch { root, workspace }
}

#[test]
fn a_fork_works_in_a_checkout_of_its_own_cut_from_the_threads_branch() {
    let s = scratch("worktree");
    let data = s.root.join("data");
    let repo = s.root.join("src/app");
    let added = add_repo_to_thread(&data, &s.workspace.to_string_lossy(), PARENT, &repo.to_string_lossy()).expect("added");
    let parent_path = PathBuf::from(added["worktree"]["path"].as_str().unwrap());
    let parent_branch = added["worktree"]["branch"].as_str().unwrap().to_string();
    // The thread's agent committed on its branch, and left a file uncommitted.
    fs::write(parent_path.join("cache.txt"), "per thread\n").unwrap();
    git(&parent_path, &["add", "."]);
    git(&parent_path, &["commit", "-q", "-m", "cache"]);
    fs::write(parent_path.join("draft.txt"), "not yet\n").unwrap();
    let parent_head = git(&parent_path, &["rev-parse", "HEAD"]);

    let started = thread_fork::start(&s.workspace, PARENT, "u-1", Some("Try sqlite"), false).expect("forked");
    assert_eq!(started.repos.len(), 1);
    let (fork, refused) = thread_fork::cut_worktrees(&data, &s.workspace, started);
    assert_eq!(refused, None);
    let id = fork["id"].as_str().unwrap();
    let w = &fork["worktrees"][0];
    let path = PathBuf::from(w["path"].as_str().unwrap());
    assert_ne!(path, parent_path);
    assert_eq!(w["branch"], format!("thread/{id}"));
    assert_eq!(w["provisionalBranch"], true);
    assert_eq!(w["baseBranch"], json!(parent_branch));
    assert_eq!(w["baseCommit"], json!(parent_head));
    // What the thread committed is there; what it had not committed is not.
    assert_eq!(fs::read_to_string(path.join("cache.txt")).unwrap(), "per thread\n");
    assert!(!path.join("draft.txt").exists());
    assert_eq!(git(&path, &["rev-parse", "--abbrev-ref", "HEAD"]), format!("thread/{id}"));

    // The thread it came from is as it was.
    assert_eq!(git(&parent_path, &["rev-parse", "--abbrev-ref", "HEAD"]), parent_branch);
    assert_eq!(git(&parent_path, &["rev-parse", "HEAD"]), parent_head);
    assert!(parent_path.join("draft.txt").exists());
    let stored = threads::read_threads(&s.workspace).unwrap();
    assert_eq!(stored.len(), 2);
    assert_eq!(stored[0]["worktrees"].as_array().unwrap().len(), 1);
    assert_eq!(stored[1], fork);
}

#[test]
fn a_branch_that_is_gone_leaves_the_fork_with_its_conversation_and_says_why() {
    let s = scratch("gone");
    let data = s.root.join("data");
    let repo = s.root.join("src/app");
    let folder = repo.to_string_lossy().into_owned();
    threads::update_thread(&s.workspace, PARENT, |r| {
        threads::edited(r, |m| {
            m.insert("folders".into(), json!([folder]));
            m.insert("worktrees".into(), json!([{"folder": folder, "path": "/nowhere", "branch": "feature/deleted"}]));
        })
    })
    .unwrap();
    let started = thread_fork::start(&s.workspace, PARENT, "u-1", None, false).expect("forked");
    let (fork, refused) = thread_fork::cut_worktrees(&data, &s.workspace, started);
    assert!(refused.is_some_and(|why| why.contains("app")));
    assert_eq!(fork["forkedFrom"]["threadId"], PARENT);
    assert!(fork.get("worktrees").is_none());
    let target = threads::resolve_chat(&s.workspace, fork["id"].as_str().unwrap()).unwrap();
    assert!(fs::read_to_string(target.transcript()).unwrap().contains("first ask"));
}
