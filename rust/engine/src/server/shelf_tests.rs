// Snoozed and tidied threads (shelf1) over a real engine: a snooze that ran
// out while no engine ran, and what a thread is doing keeping it in the list.

use super::*;
use crate::thread_shelf::{Rules, SNOOZED, TIDIED};

const RULES: Rules = Rules { merged: true, quiet_days: Some(30) };

struct Board {
    engine: Arc<Engine>,
    root: PathBuf,
    ws: PathBuf,
    given: String,
}

impl Drop for Board {
    fn drop(&mut self) {
        {
            let mut st = self.engine.state.locked();
            self.engine.finish(&mut st, true);
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// An engine over one workspace with [records], each quiet for years.
async fn board(name: &str, mut records: Value) -> Board {
    let root = std::env::temp_dir().join(format!("cs-engine-shelf-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let ws = root.join("workspaces").join("board");
    for r in records.as_array_mut().unwrap() {
        r["createdAt"] = json!("2020-01-01T00:00:00.000Z");
        std::fs::create_dir_all(ws.join("threads").join(r["id"].as_str().unwrap())).unwrap();
    }
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board", "folders": [], "root": root}]).to_string());
    threads::seed_threads(&ws, &records.to_string());
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    let given = ws.to_string_lossy().into_owned();
    Board { engine, root, ws, given }
}

impl Board {
    fn has(&self, id: &str, mark: &str) -> bool {
        threads::read_threads(&self.ws).unwrap().iter().any(|r| r["id"] == id && r.get(mark).is_some())
    }

    fn pane(&self, id: &str) -> PathBuf {
        let pane = crate::questions::pane_dir(&threads::resolve_chat(&self.ws, id).unwrap());
        std::fs::create_dir_all(&pane).unwrap();
        pane
    }

    async fn tidy(&self) {
        let (eng, root, ws) = (self.engine.clone(), self.root.clone(), self.ws.clone());
        tokio::task::spawn_blocking(move || eng.shelf_tidy(&root, &ws, RULES)).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_snooze_that_ran_out_with_no_engine_up_ends_as_one_starts() {
    let now = now_ms();
    let b = board(
        "restart",
        json!([
            {"id": "t-due", "title": "Due", SNOOZED: {"until": now - 3_600_000, "at": now - 7_200_000}},
            {"id": "t-later", "title": "Later", SNOOZED: {"until": now + 3_600_000, "at": now - 7_200_000}},
        ]),
    )
    .await;
    for _ in 0..100 {
        if !b.has("t-due", SNOOZED) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(!b.has("t-due", SNOOZED));
    assert!(b.has("t-later", SNOOZED), "the other holds across the restart");
}

#[tokio::test(flavor = "multi_thread")]
async fn what_a_thread_is_doing_keeps_it_in_the_list() {
    let tree = std::env::temp_dir().join(format!("cs-engine-shelf-tree-{}", std::process::id()));
    std::fs::create_dir_all(&tree).unwrap();
    let b = board(
        "doing",
        json!([
            {"id": "t-idle", "title": "Idle"},
            {"id": "t-asks", "title": "Asks"},
            {"id": "t-goal", "title": "Goal"},
            {"id": "t-queue", "title": "Queue"},
            {"id": "t-setup", "title": "Setup"},
            {"id": "t-shell", "title": "Shell", "worktrees": [{"path": tree, "folder": tree}]},
        ]),
    )
    .await;
    crate::questions::ask(&b.pane("t-asks"), "Which one?", false, &[], 600, "question", now_ms()).unwrap();
    crate::goal::start(&b.pane("t-goal"), "Ship it");
    let queued = json!({"text": "next"});
    crate::turn_queue::write(&b.pane("t-queue"), &[crate::turn_queue::Queued::of("q1".into(), queued.as_object().unwrap())]).unwrap();
    let _hold = b.engine.setups.hold("t-setup");
    let term = json!({"key": {"boardDir": b.given, "paneId": "term-1"}, "workingDirectory": tree, "label": "shell", "commandLine": "sleep 600"});
    b.engine.spawn(0, false, term.as_object().unwrap(), None).await;

    b.tidy().await;
    assert!(b.has("t-idle", TIDIED));
    for id in ["t-asks", "t-goal", "t-queue", "t-setup", "t-shell"] {
        assert!(!b.has(id, TIDIED), "{id} was tidied away");
    }
    // The terminal's thread is kept for the terminal, before git is asked anything.
    let ask = |id: &str| json!({"workspaceDir": b.given, "threadId": id, "tidied": true});
    let eng = b.engine.clone();
    let m = ask("t-shell");
    let refused = tokio::task::spawn_blocking(move || eng.shelve("tidyThread", m.as_object().unwrap())).await.unwrap().unwrap_err();
    assert_eq!(refused, (crate::wire::ERROR_THREAD_KEPT, "working".to_string()));

    // A turn brings the idle one back.
    b.engine.shelf_turn_started(&b.ws, "t-idle").await;
    assert!(!b.has("t-idle", TIDIED));
    let _ = std::fs::remove_dir_all(&tree);
}
