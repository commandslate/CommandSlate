// A thread runs only the provider on its record. The 0.1.4 real-agent runs
// had a new thread's claude pre-warm race the operator's pick of another
// harness: the claude chat came up under the thread and ran its turns. A
// pre-warm for the provider the thread has left is stopped, never used.

use std::sync::mpsc::Receiver;

use super::*;

struct Board {
    engine: Arc<Engine>,
    root: PathBuf,
    workspace: PathBuf,
    given: String,
    thread_dir: PathBuf,
}

impl Drop for Board {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// A workspace with one new thread made on claude, as the first run makes
/// one before the operator picks a harness.
fn board(name: &str) -> Board {
    let root = std::env::temp_dir().join(format!("cs-engine-provider-race-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let workspace = root.join("workspaces").join("board");
    let thread_dir = workspace.join("threads").join("t-race");
    std::fs::create_dir_all(thread_dir.join("chat")).unwrap();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board"}]).to_string());
    crate::threads::seed_threads(&workspace, &json!([{"id": "t-race", "title": "Race", "dir": "t-race", "provider": "claude"}]).to_string());
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    let given = workspace.to_string_lossy().into_owned();
    Board { engine, root, workspace, given, thread_dir }
}

impl Board {
    fn target(&self, provider: &str) -> ChatTarget {
        ChatTarget { thread_id: "t-race".into(), thread_dir: self.thread_dir.clone(), provider: provider.into() }
    }

    /// A running chat for [provider] put under its key, as `start_launched`
    /// leaves one: its process [pid], its stdin read back from the receiver.
    fn plant(&self, sid: &str, provider: &str, pid: u32, on_a_turn: bool) -> Receiver<Vec<u8>> {
        let target = self.target(provider);
        std::fs::create_dir_all(crate::questions::pane_dir(&target)).unwrap();
        let (input, stdin) = crate::process::Input::detached();
        let recorder = (provider != "grok").then(|| {
            let recorder = thread_chat::Recorder::start(self.workspace.clone(), target.clone(), sid.into(), thread_chat::Conversation::Thread);
            if on_a_turn {
                recorder.turn_started(None);
            }
            recorder
        });
        let session = Session {
            id: sid.into(),
            key: target.session_key(),
            label: format!("{provider} chat"),
            started_at: iso8601_now(),
            pid: pid.into(),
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
            recorder,
            approvals: crate::tool_approvals::Pending::new(false),
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: None,
            on: None,
            last_active: Instant::now(),
            prewarm_unused: !on_a_turn,
            awaiting_token: None,
            teammate_id: None,
            chat: Some(target.clone()),
            streamed_chars: 0,
            body: Body::Pipe(LineBuffer::default()),
        };
        let mut st = self.engine.state.locked();
        st.by_key.insert(target.session_key(), sid.into());
        st.sessions.insert(sid.into(), session);
        stdin
    }

    /// The operator's pick of another harness, as `setThreadProvider` writes it.
    fn switch_to(&self, provider: &str) {
        crate::threads::set_provider(&self.workspace, "t-race", provider).unwrap();
    }
}

/// A process standing in for a pre-warmed CLI, so stopping it is real.
fn stand_in() -> std::process::Child {
    std::process::Command::new("sleep").arg("60").spawn().expect("sleep runs")
}

async fn exits(child: &mut std::process::Child) -> bool {
    for _ in 0..100 {
        if child.try_wait().ok().flatten().is_some() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    false
}

/// The race itself: the claude pre-warm read its target before the switch
/// and came under its key after the switch's sweep. It is stopped and
/// forgotten, and nothing finds it after.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_claude_prewarm_that_comes_up_after_a_switch_to_codex_is_stopped_never_used() {
    let board = board("after-switch");
    let claude = board.target("claude");
    board.switch_to("codex");
    let mut child = stand_in();
    let _stdin = board.plant("s-claude", "claude", child.id(), false);

    let kept = board.engine.stop_if_moved(&board.workspace, &claude, "s-claude".into()).await;

    assert!(kept.is_err(), "a chat on the provider the thread left is refused: {kept:?}");
    assert!(exits(&mut child).await, "the claude process is stopped");
    assert!(board.engine.live_chat(&claude).is_none(), "no send or wake finds it");
    {
        let st = board.engine.state.locked();
        assert!(!st.sessions.contains_key("s-claude"), "the session is forgotten");
        assert!(!st.by_key.contains_key(&claude.session_key()));
    }
    let said = std::fs::read_to_string(board.root.join("diagnostics/diagnostics.log")).unwrap_or_default();
    assert!(said.contains("[chat] thread t-race: its claude chat was stopped as it started, the thread being on codex now"), "{said}");
}

/// A chat on the record's provider is the thread's own: kept.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_on_the_records_provider_is_kept() {
    let board = board("kept");
    board.switch_to("codex");
    let mut child = stand_in();
    let _stdin = board.plant("s-codex", "codex", child.id(), false);

    let kept = board.engine.stop_if_moved(&board.workspace, &board.target("codex"), "s-codex".into()).await;

    assert_eq!(kept.as_deref(), Ok("s-codex"));
    assert!(child.try_wait().unwrap().is_none(), "the codex process runs on");
    assert!(board.engine.live_chat(&board.target("codex")).is_some());
    let _ = child.kill();
    let _ = child.wait();
}

/// The bug as the operator met it: a claude pre-warm still up beside the
/// thread, its transcript newer than the record's switch, and the operator's
/// first message. It goes to the record's provider; claude is sent nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_first_message_after_a_switch_goes_to_the_records_provider_not_a_live_claude_prewarm() {
    let board = board("first-send");
    board.switch_to("grok");
    let claude_stdin = board.plant("s-claude", "claude", 0, false);
    // Claude's transcript written after the switch, as the racing pre-warm's was.
    std::thread::sleep(Duration::from_millis(20));
    std::fs::write(board.target("claude").transcript(), "{}\n").unwrap();
    // Grok on a turn, so the send waits in its queue rather than start a CLI.
    let _grok_stdin = board.plant("s-grok", "grok", 0, true);

    let m = json!({"type": "chatTurn", "workspaceDir": board.given, "threadId": "t-race", "text": "do the work", "clientId": "c-race-1"});
    board.engine.chat_turn(0, m.as_object().unwrap(), None, false).await;

    let grok = board.target("grok");
    for _ in 0..200 {
        if !board.engine.wakes.waking(&grok.session_key()) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let queued: Vec<String> = crate::turn_queue::read(&crate::questions::pane_dir(&grok)).into_iter().map(|q| q.payload.unwrap_or(q.text)).collect();
    assert_eq!(queued, vec!["do the work".to_string()], "the message is grok's");
    assert!(claude_stdin.try_recv().is_err(), "claude is written nothing");
    let claude_said = std::fs::read_to_string(board.target("claude").transcript()).unwrap();
    assert!(!claude_said.contains("do the work"), "claude's transcript has no turn of the operator's");
    // Planted with no process: forget them so the engine kills nothing on drop.
    let mut st = board.engine.state.locked();
    for sid in ["s-claude", "s-grok"] {
        if let Some(s) = st.sessions.get_mut(sid) {
            s.exit_code = Some(0);
        }
    }
}
