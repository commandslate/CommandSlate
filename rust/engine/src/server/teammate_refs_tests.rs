// A teammate's turn that refers to other threads (tref1), as the teammate
// chat's composer sends it through `teammateTurn`: the transcript keeps the
// references for the chips under the message, and the agent's copy alone
// ends with a pointer to each, naming its state and branches. Nothing runs:
// the teammate's chat is a stand-in session whose stdin the test reads.

use std::sync::mpsc::Receiver;

use super::*;

const MATE: &str = "m-dev";

struct Desk {
    engine: Arc<Engine>,
    root: PathBuf,
    given: String,
    target: ChatTarget,
    stdin: Receiver<Vec<u8>>,
}

impl Drop for Desk {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// A workspace with two threads and a Developer on Claude Code whose chat runs.
fn a_desk(name: &str) -> Desk {
    let root = std::env::temp_dir().join(format!("cs-engine-trefs-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let ws = root.join("workspaces").join("board");
    std::fs::create_dir_all(ws.join("chat")).unwrap();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board"}]).to_string());
    crate::threads::seed_threads(
        &ws,
        &json!([
            {"id": "t-auth", "title": "Fix the login redirect", "folders": ["/code/web"],
             "worktrees": [{"folder": "/code/web", "path": "/wt/web", "branch": "feature/login-redirect", "baseBranch": "main", "provenance": "created"}],
             "finished": "Done"},
            {"id": "t-old", "title": "Old work", "archivedAt": "2026-01-01T00:00:00Z"},
        ])
        .to_string(),
    );
    std::fs::write(
        ws.join("team.json"),
        json!([{"id": MATE, "name": "Dev", "role": "developer", "intent": "Builds", "providerId": "claude"}]).to_string(),
    )
    .unwrap();
    let mate = team::read_team(&ws).unwrap().remove(0);
    let target = team::chat_target(&ws, &mate);
    std::fs::create_dir_all(target.transcript().parent().unwrap()).unwrap();
    std::fs::write(target.transcript(), "").unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    let (input, stdin) = crate::process::Input::detached();
    let session = Session {
        id: "s-dev".into(),
        key: target.session_key(),
        label: "dev".into(),
        started_at: iso8601_now(),
        pid: 0,
        attached: HashSet::new(),
        exit_code: None,
        bytes_in: 0,
        bytes_out: 0,
        flushes: 0,
        input: Some(input),
        fds: Default::default(),
        parked: None,
        exited: watch::channel(false).0,
        reaped: watch::channel(false).0,
        cwd: String::new(),
        recorder: None,
        approvals: crate::tool_approvals::Pending::new(false),
        quiet_turn: false,
        codex: None,
        acp: None,
        briefing: None,
        on: None,
        last_active: Instant::now(),
        prewarm_unused: false,
        awaiting_token: None,
        teammate_id: Some(MATE.into()),
        chat: Some(target.clone()),
        streamed_chars: 0,
        body: Body::Pipe(LineBuffer::default()),
    };
    {
        let mut st = engine.state.locked();
        st.by_key.insert(target.session_key(), "s-dev".into());
        st.sessions.insert("s-dev".into(), session);
    }
    Desk { engine, root, given: ws.to_string_lossy().into_owned(), target, stdin }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_teammate_turn_carries_thread_references_as_pointers_and_chips() {
    let desk = a_desk("turn");
    let m = json!({
        "type": "teammateTurn",
        "workspaceDir": desk.given,
        "teammateId": MATE,
        "text": "Merge these into an integration branch",
        "threadRefs": [{"threadId": "t-auth", "title": "Fix the login redirect"}, {"threadId": "t-gone", "title": "Not here"}],
    });
    desk.engine.teammate_turn(0, m.as_object().unwrap(), None).await;

    let mut written = String::new();
    for _ in 0..300 {
        while let Ok(bytes) = desk.stdin.try_recv() {
            written.push_str(&String::from_utf8_lossy(&bytes));
        }
        if !written.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let line: Value = serde_json::from_str(written.lines().next().expect("the turn reached the chat")).unwrap();
    let sent = line.to_string();
    assert!(sent.contains("Merge these into an integration branch"), "{sent}");
    assert!(sent.contains("Fix the login redirect (t-auth)"), "{sent}");
    assert!(sent.contains("Repo web: branch feature/login-redirect, cut from main"), "{sent}");
    assert!(sent.contains("State: finished (Done)"), "{sent}");
    assert!(!sent.contains("t-gone"), "a thread the workspace does not hold is dropped: {sent}");

    let transcript = std::fs::read_to_string(desk.target.transcript()).unwrap();
    let turn: Value = serde_json::from_str(transcript.lines().find(|l| l.contains("\"role\":\"user\"")).unwrap()).unwrap();
    assert_eq!(turn["text"], "Merge these into an integration branch", "the transcript keeps the words alone");
    assert_eq!(turn["threadRefs"], json!([{"threadId": "t-auth", "title": "Fix the login redirect"}]));
}
