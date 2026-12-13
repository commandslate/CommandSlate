// Moving a thread between two engines (tmove1), each with its own data root
// and space, as the app runs it: plan, prepare (the WIP commit), the package
// in pieces, the push behind a confirm card answered by a watching app, the
// import on the other engine, and the one left archived with its worktree
// deleted. Origin is a local bare repo: nothing is pushed anywhere real.

use super::*;
use crate::async_client::{AsyncClient, Event};

const WHO: [(&str, &str); 4] = [("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "t"), ("GIT_COMMITTER_EMAIL", "t@t")];

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").args(args).current_dir(dir).envs(WHO).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// One computer: an engine, its space, and its clone of the repo.
struct Computer {
    engine: Arc<Engine>,
    given: String,
    clone: PathBuf,
}

impl Drop for Computer {
    fn drop(&mut self) {
        let mut st = self.engine.state.locked();
        self.engine.finish(&mut st, true);
    }
}

async fn computer(root: &Path, name: &str, origin: &Path) -> Computer {
    let data = root.join(format!("data-{name}"));
    let ws = data.join("workspaces").join("board");
    std::fs::create_dir_all(&ws).unwrap();
    let clone = root.join(format!("clone-{name}"));
    sh(root, &["clone", "--quiet", &origin.to_string_lossy(), &clone.to_string_lossy()]);
    sh(&clone, &["config", "user.name", "t"]);
    sh(&clone, &["config", "user.email", "t@t"]);
    crate::workspaces::seed_workspaces(&data, &json!([{"boardDirName": "board", "name": "Board", "folders": [clone.to_string_lossy()]}]).to_string());
    crate::threads::seed_threads(&ws, "[]");
    std::fs::write(data.join("settings.json"), json!({"worktreesRoot": root.join(format!("wt-{name}")).to_string_lossy()}).to_string()).unwrap();
    let engine =
        Engine::new(Config { data_root: data.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    Computer { engine, given: ws.to_string_lossy().into_owned(), clone }
}

/// An origin with one commit on main.
fn origin(root: &Path) -> PathBuf {
    let origin = root.join("origin.git");
    std::fs::create_dir_all(&origin).unwrap();
    sh(&origin, &["init", "--quiet", "--bare", "-b", "main"]);
    let seed = root.join("seed");
    std::fs::create_dir_all(&seed).unwrap();
    sh(&seed, &["init", "--quiet", "-b", "main"]);
    std::fs::write(seed.join("a.txt"), "one\n").unwrap();
    sh(&seed, &["add", "."]);
    sh(&seed, &["commit", "--quiet", "-m", "one"]);
    sh(&seed, &["remote", "add", "origin", &origin.to_string_lossy()]);
    sh(&seed, &["push", "--quiet", "origin", "main"]);
    origin
}

/// A thread on [c] with a worktree on feature/move, a commit and a draft not committed.
fn thread_on(root: &Path, c: &Computer) -> (String, PathBuf) {
    let tree = root.join("tree-a");
    sh(&c.clone, &["worktree", "add", "--quiet", "-b", "feature/move", &tree.to_string_lossy()]);
    std::fs::write(tree.join("b.txt"), "b\n").unwrap();
    sh(&tree, &["add", "."]);
    sh(&tree, &["commit", "--quiet", "-m", "b"]);
    std::fs::write(tree.join("draft.txt"), "draft\n").unwrap();
    let ws = PathBuf::from(&c.given);
    let id = threads::fresh_thread_id(&ws).unwrap();
    let w = json!({"folder": c.clone.to_string_lossy(), "path": tree.to_string_lossy(), "branch": "feature/move"});
    let record = threads::edited(
        threads::new_record(&id, "Move me", Some("claude"), &[c.clone.to_string_lossy().into_owned()], &threads::dart_local_now()),
        |r| {
            r.insert("worktrees".into(), json!([w]));
        },
    );
    threads::insert_record(&ws, record).unwrap();
    (id, tree)
}

async fn notice(events: &mut tokio::sync::mpsc::UnboundedReceiver<Event>, kind: &str) -> Map<String, Value> {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match events.recv().await {
                Some(Event::Notice(m)) if m.get("type").and_then(Value::as_str) == Some(kind) => return m,
                Some(Event::Closed) | None => panic!("closed before {kind}"),
                Some(_) => {}
            }
        }
    })
    .await
    .unwrap_or_else(|_| panic!("no {kind}"))
}

fn scratch(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("cs-engine-tmove-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    root
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_thread_moves_between_two_engines_through_origin_behind_a_confirm_card() {
    let root = scratch("whole");
    let origin = origin(&root);
    let (a, b) = (computer(&root, "a", &origin).await, computer(&root, "b", &origin).await);
    let (id, tree) = thread_on(&root, &a);
    let (app_a, mut events_a) = AsyncClient::connect(&a.engine.config.data_root).await.expect("A answers");
    let app_a = Arc::new(app_a);
    app_a.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    let (app_b, _events_b) = AsyncClient::connect(&b.engine.config.data_root).await.expect("B answers");

    let plan = app_a.request("planThreadMove", json!({"workspaceDir": a.given, "threadId": id})).await.expect("a plan");
    assert_eq!(plan["repos"][0]["uncommitted"], true);
    assert_eq!(plan["repos"][0]["branch"], "feature/move");

    let prepared =
        app_a.request("prepareThreadMove", json!({"workspaceDir": a.given, "threadId": id, "computer": "Linux box"})).await.expect("prepared");
    let move_id = prepared["moveId"].as_str().unwrap().to_string();
    assert_eq!(sh(&tree, &["log", "-1", "--format=%s"]), crate::thread_move::wip_subject("Linux box"));

    // The package crosses in pieces.
    let mut offset = 0u64;
    loop {
        let piece = app_a.request("readThreadMove", json!({"moveId": move_id, "offset": offset})).await.expect("a piece");
        let put = app_b.request("putThreadMove", json!({"moveId": move_id, "offset": offset, "data": piece["data"]})).await.expect("put");
        offset = put["size"].as_u64().unwrap();
        if offset >= piece["size"].as_u64().unwrap() {
            break;
        }
    }

    // The push waits on the card; the operator says yes.
    let pushing = {
        let app = app_a.clone();
        let move_id = move_id.clone();
        tokio::spawn(async move { app.request_any("pushThreadMove", json!({"moveId": move_id, "computer": "Linux box"})).await })
    };
    let card = notice(&mut events_a, "operatorConfirm").await;
    assert_eq!(card["kind"], "push");
    assert!(card["detail"][0].as_str().unwrap().contains("feature/move"));
    app_a.request_any("answerOperatorConfirm", json!({"requestId": card["requestId"], "approve": true})).await.expect("ok");
    let pushed = pushing.await.unwrap().expect("pushed");
    assert_eq!(pushed["type"], "threadMovePushed", "{pushed:?}");
    assert_eq!(sh(&origin, &["rev-parse", "refs/heads/feature/move"]), sh(&tree, &["rev-parse", "HEAD"]));

    let url = crate::environments::normalize_remote_url(&origin.to_string_lossy());
    let moved = app_b
        .request("importThread", json!({"workspaceDir": b.given, "moveId": move_id, "computer": "Desk Mac", "folders": [{"normalizedUrl": url, "folder": b.clone.to_string_lossy()}]}))
        .await
        .expect("imported");
    let new_id = moved["ids"][0]["to"].as_str().unwrap().to_string();
    let new_tree = PathBuf::from(moved["threads"][0]["worktrees"][0]["path"].as_str().unwrap());
    assert_eq!(std::fs::read_to_string(new_tree.join("draft.txt")).unwrap(), "draft\n");
    assert_eq!(moved["threads"][0]["movedFrom"]["computer"], "Desk Mac");

    let finished = app_a
        .request("finishThreadMove", json!({"workspaceDir": a.given, "moveId": move_id, "computer": "Linux box", "ids": moved["ids"]}))
        .await
        .expect("finished");
    assert_eq!(finished["left"], json!([]), "{finished:?}");
    assert_eq!(finished["threads"][0]["movedTo"]["threadId"], new_id.as_str());
    assert!(finished["threads"][0]["archivedAt"].is_string());
    // The worktree went through the manager's delete once origin had the work.
    for _ in 0..50 {
        if !tree.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!sh(&a.clone, &["worktree", "list", "--porcelain"]).contains("tree-a"));
    drop((a, b));
    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_push_the_operator_declines_moves_nothing_and_the_thread_goes_on_as_it_was() {
    let root = scratch("declined");
    let origin = origin(&root);
    let a = computer(&root, "a", &origin).await;
    let (id, tree) = thread_on(&root, &a);
    let head = sh(&tree, &["rev-parse", "HEAD"]);
    let (app, mut events) = AsyncClient::connect(&a.engine.config.data_root).await.expect("A answers");
    let app = Arc::new(app);
    app.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    let prepared = app.request("prepareThreadMove", json!({"workspaceDir": a.given, "threadId": id, "computer": "B"})).await.expect("prepared");
    let move_id = prepared["moveId"].as_str().unwrap().to_string();

    let pushing = {
        let app = app.clone();
        let move_id = move_id.clone();
        tokio::spawn(async move { app.request_any("pushThreadMove", json!({"moveId": move_id})).await })
    };
    let card = notice(&mut events, "operatorConfirm").await;
    app.request_any("answerOperatorConfirm", json!({"requestId": card["requestId"], "approve": false})).await.expect("ok");
    let refused = pushing.await.unwrap().expect("an answer");
    assert_eq!(refused["code"], crate::wire::ERROR_PUSH_DECLINED, "{refused:?}");
    assert!(sh(&origin, &["for-each-ref", "refs/heads/feature"]).is_empty());

    let aborted = app.request("abortThreadMove", json!({"workspaceDir": a.given, "moveId": move_id})).await.expect("aborted");
    assert_eq!(aborted["kept"], json!([]));
    assert_eq!(sh(&tree, &["rev-parse", "HEAD"]), head);
    assert_eq!(sh(&tree, &["status", "--porcelain"]), "?? draft.txt");
    assert!(aborted["threads"][0].get("moving").is_none());
    drop(a);
    let _ = std::fs::remove_dir_all(&root);
}
