// A worktree's build clear (wtm4, wtm7) against real runs and terminals in
// a real git worktree: refused with what runs there unless told to stop it,
// everything stopped and checked before a byte goes, and nothing cleared
// when something will not stop.

use std::process::Command;

use super::cli_serve::{Origin, Run};
use super::*;

struct Board {
    engine: Arc<Engine>,
    root: PathBuf,
    ws: PathBuf,
    given: String,
    repo: String,
    wt: PathBuf,
}

impl Drop for Board {
    fn drop(&mut self) {
        worktree_clean::SPARED.locked().retain(|d| !threads::same_path(d, &self.wt.to_string_lossy()));
        {
            let mut st = self.engine.state.locked();
            self.engine.finish(&mut st, true);
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

/// A workspace whose repo has a worktree held by thread `t-wt`, with a
/// source file and 64 KB of node_modules in it.
async fn board(name: &str) -> Board {
    let root = std::env::temp_dir().join(format!("cs-engine-clean-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let ws = root.join("workspaces").join("board");
    let (repo, wt) = (root.join("repo"), root.join("wt").join("feature"));
    std::fs::create_dir_all(ws.join("threads").join("t-wt")).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    std::fs::create_dir_all(root.join("wt")).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join(".gitignore"), "node_modules/\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
    git(&repo, &["worktree", "add", "-q", "-b", "feature", wt.to_str().unwrap()]);
    std::fs::write(wt.join("app.js"), "source").unwrap();
    std::fs::create_dir_all(wt.join("node_modules/x")).unwrap();
    std::fs::write(wt.join("node_modules/x/i.js"), vec![1u8; 64 * 1024]).unwrap();
    let repo_s = repo.to_string_lossy().into_owned();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board", "folders": [repo_s]}]).to_string());
    let wt_s = wt.to_string_lossy().into_owned();
    crate::threads::seed_threads(&ws, &json!([{"id": "t-wt", "title": "Feature", "worktrees": [{"path": wt_s, "repo": repo_s}]}]).to_string());
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    let given = ws.to_string_lossy().into_owned();
    Board { engine, root, ws, given, repo: repo_s, wt }
}

impl Board {
    /// The operator's run of `sleep 600` named [name] in the worktree.
    fn run(&self, name: &str) -> Run {
        let origin = Origin { given: self.given.clone(), workspace: self.ws.clone(), thread_id: "t-wt".into(), pane: None };
        self.engine.start_run(&origin, "shell", name, "exec", &self.wt.to_string_lossy(), "sleep 600").unwrap()
    }

    /// A terminal opened in the worktree, kept alive by `sleep 600`; its
    /// session id. Without a command line it would run `sh -c null`, which
    /// exits 127 at once and races the clear.
    async fn terminal(&self) -> String {
        let m = json!({"key": {"boardDir": self.given, "paneId": "term-1"}, "workingDirectory": self.wt.to_string_lossy(), "label": "shell", "commandLine": "sleep 600"});
        self.engine.spawn(0, false, m.as_object().unwrap(), None).await;
        let st = self.engine.state.locked();
        st.sessions.values().find(|s| s.key.pane_id == "term-1").map(|s| s.id.clone()).expect("the terminal started")
    }

    fn live(&self, sid: &str) -> bool {
        self.engine.run_live(sid)
    }

    async fn clear(&self, stop: bool) -> Result<Value, (&'static str, String, Vec<worktrees::Running>)> {
        self.engine.clear_worktree_build(&self.given, &self.repo, &self.wt.to_string_lossy(), stop).await
    }

    fn built(&self) -> bool {
        self.wt.join("node_modules").exists()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_stop_a_worktree_in_use_is_refused_naming_what_runs() {
    let b = board("refuse").await;
    let dev = b.run("dev server");
    let term = b.terminal().await;

    let (code, why, running) = b.clear(false).await.expect_err("an in-use worktree was cleared");
    assert_eq!(code, ERROR_WORKTREE_REFUSED);
    assert!(why.contains("dev server"), "{why}");
    let mut seen: Vec<(&str, &str)> = running.iter().map(|r| (r.kind, r.session_id.as_str())).collect();
    seen.sort();
    let mut want = vec![("run", dev.sid.as_str()), ("terminal", term.as_str())];
    want.sort();
    assert_eq!(seen, want);
    assert_eq!(running.iter().find(|r| r.kind == "run").unwrap().thread_id.as_deref(), Some("t-wt"));
    assert!(b.live(&dev.sid) && b.live(&term), "a refusal stopped something");
    assert!(b.built(), "a refusal cleared the build output");

    // The rows the dialog reads name the same sessions.
    let (root, given) = (PathBuf::from(&b.engine.config.data_root), b.given.clone());
    let in_use = b.engine.worktrees_in_use(&root, &given);
    let rows = worktrees::list_worktrees(&root, &given, &in_use).unwrap();
    let want = worktrees::real_folder(&b.wt.to_string_lossy());
    let row =
        rows["worktrees"].as_array().unwrap().iter().find(|r| r["path"].as_str().is_some_and(|p| worktrees::real_folder(p) == want)).unwrap().clone();
    assert_eq!(row["live"], true);
    assert_eq!(row["running"].as_array().map(Vec::len), Some(2), "{row}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_ends_everything_in_the_worktree_then_clears_and_keeps_the_rest() {
    let b = board("stop").await;
    let dev = b.run("dev server");
    let tests = b.run("tests");
    let term = b.terminal().await;

    let body = b.clear(true).await.expect("stop and clear");
    assert!(body["bytes"].as_u64().unwrap() >= 64 * 1024, "{body}");
    assert_eq!(body["stopped"].as_array().map(Vec::len), Some(3), "{body}");
    for sid in [&dev.sid, &tests.sid, &term] {
        assert!(!b.live(sid), "{sid} still runs");
    }
    assert!(!b.built(), "the build output is still there");
    assert!(b.wt.join("app.js").exists(), "source went with the build output");
    // The thread, its worktree record and its runs' rows stay.
    let records = threads::read_threads(&b.ws).unwrap();
    assert!(records.iter().any(|r| r["id"] == "t-wt" && r["worktrees"].as_array().is_some_and(|w| !w.is_empty())));
    assert!(b.engine.cli_runs.locked().iter().any(|r| r.sid == dev.sid), "the stopped run's row was dropped");
    // Quiet now, a plain clear goes through.
    assert!(b.clear(false).await.is_ok());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_that_will_not_stop_refuses_the_clear_and_clears_nothing() {
    let b = board("stuck").await;
    let dev = b.run("dev server");
    worktree_clean::SPARED.locked().push(b.wt.to_string_lossy().into_owned());

    let (code, why, left) = b.clear(true).await.expect_err("cleared under a live session");
    assert_eq!(code, ERROR_WORKTREE_REFUSED);
    assert!(why.contains("dev server") && why.contains("nothing was cleared"), "{why}");
    assert_eq!(left.iter().map(|r| r.session_id.as_str()).collect::<Vec<_>>(), vec![dev.sid.as_str()]);
    assert!(b.built(), "the build output went though a session still ran");
    assert!(b.live(&dev.sid));
}
