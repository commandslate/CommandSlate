// Sends to a chat through `chatTurn` as a client makes them (wake1), against
// a chat whose turn is running: a Grok chat's, whose process reads no stdin,
// and a send made again under its client id.

use std::sync::atomic::AtomicI64;
use std::sync::mpsc::Receiver;

use super::*;

struct Board {
    engine: Arc<Engine>,
    root: PathBuf,
    given: String,
    target: ChatTarget,
    /// What the running turn's process was written on its stdin.
    stdin: Receiver<Vec<u8>>,
}

impl Drop for Board {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// A workspace with one thread whose Grok chat is on a turn.
fn grok_on_a_turn(name: &str) -> Board {
    on_a_turn(name, "grok")
}

/// A workspace with one thread whose [provider] chat is on a turn: a
/// Claude one has its turns recorded, so a result line ends one.
fn on_a_turn(name: &str, provider: &str) -> Board {
    let root = std::env::temp_dir().join(format!("cs-engine-wake-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let workspace = root.join("workspaces").join("board");
    let thread_dir = workspace.join("threads").join("t-wake");
    std::fs::create_dir_all(thread_dir.join("chat")).unwrap();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board"}]).to_string());
    crate::threads::seed_threads(&workspace, &json!([{"id": "t-wake", "title": "Wake"}]).to_string());
    let target = ChatTarget { thread_id: "t-wake".into(), thread_dir, provider: provider.into() };
    std::fs::create_dir_all(crate::questions::pane_dir(&target)).unwrap();
    std::fs::write(target.transcript(), "").unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    let (input, stdin) = crate::process::Input::detached();
    let session = Session {
        id: "s-turn".into(),
        key: target.session_key(),
        label: "grok chat".into(),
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
        recorder: matches!(provider, "claude" | "antigravity" | "codex").then(|| {
            let recorder = thread_chat::Recorder::start(workspace.clone(), target.clone(), "s-turn".into(), thread_chat::Conversation::Thread);
            recorder.turn_started(None);
            recorder
        }),
        approvals: crate::tool_approvals::Pending::new(false),
        quiet_turn: false,
        codex: None,
        acp: (provider == "antigravity").then(acp_prompting),
        briefing: None,
        on: None,
        last_active: Instant::now(),
        prewarm_unused: false,
        awaiting_token: None,
        teammate_id: None,
        chat: Some(target.clone()),
        streamed_chars: 0,
        body: Body::Pipe(LineBuffer::default()),
    };
    {
        let mut st = engine.state.locked();
        st.by_key.insert(target.session_key(), "s-turn".into());
        st.sessions.insert("s-turn".into(), session);
    }
    let given = workspace.to_string_lossy().into_owned();
    Board { engine, root, given, target, stdin }
}

impl Board {
    async fn send(&self, text: &str, client_id: &str) {
        let m = json!({"type": "chatTurn", "workspaceDir": self.given, "threadId": "t-wake", "text": text, "clientId": client_id});
        self.engine.chat_turn(0, m.as_object().unwrap(), None, false).await;
    }

    /// The lines queued behind the running turn, once the wakes in flight are done.
    async fn queued(&self) -> Vec<String> {
        for _ in 0..200 {
            if !self.engine.wakes.waking(&self.target.session_key()) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let pane = crate::questions::pane_dir(&self.target);
        crate::turn_queue::read(&pane).into_iter().map(|q| q.payload.unwrap_or(q.text)).collect()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_send_to_a_grok_chat_on_a_turn_waits_for_the_next_turn_not_the_running_ones_stdin() {
    let board = grok_on_a_turn("grok");
    board.send("and then this", "c-grok-1").await;

    assert_eq!(board.queued().await, vec!["and then this".to_string()]);
    assert!(board.stdin.try_recv().is_err(), "nothing is written to the running turn");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_send_made_again_under_its_client_id_is_not_sent_twice() {
    let board = grok_on_a_turn("repeat");
    board.send("only once", "c-repeat-1").await;
    // A Retry after the connection came back, under the same id.
    board.send("only once", "c-repeat-1").await;
    board.send("only once", "c-repeat-1").await;
    // Another message is its own send.
    board.send("a second message", "c-repeat-2").await;

    assert_eq!(board.queued().await, vec!["only once".to_string(), "a second message".to_string()]);
    assert!(board.stdin.try_recv().is_err(), "nothing is written to the running turn");
}

impl Board {
    /// `queueTurn`, as the queue box sends it while the agent works.
    async fn queue(&self, extra: Value) {
        let mut m = json!({"type": "queueTurn", "workspaceDir": self.given, "threadId": "t-wake"});
        if let (Value::Object(into), Value::Object(more)) = (&mut m, extra) {
            into.extend(more);
        }
        self.engine.queue_turn_request(0, m.as_object().unwrap(), None).await;
    }

    /// The chat's running turn ends, as its result line ends it: Claude's
    /// `result`, Codex's `turn/completed`.
    async fn end_turn(&self) {
        static SEQ: AtomicI64 = AtomicI64::new(1);
        {
            let st = self.engine.state.locked();
            let recorder = st.sessions["s-turn"].recorder.as_ref().unwrap();
            let line = match self.target.provider.as_str() {
                "codex" => json!({"jsonrpc": "2.0", "method": "turn/completed", "params": {"turn": {"status": "completed"}}}),
                _ => json!({"type": "result", "subtype": "success", "is_error": false, "result": "done", "session_id": "conv-1"}),
            };
            recorder.line(SEQ.fetch_add(1, Ordering::SeqCst), line.to_string().as_bytes());
        }
        // A chat being relaunched reads as on a turn until it is up again; its own turn is what ends here.
        let relaunching = || self.engine.wakes.waking(&self.target.session_key()) && !self.engine.turn_open("s-turn");
        for _ in 0..300 {
            if !self.engine.on_turn(&self.target) || relaunching() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("the turn did not end");
    }

    /// What a turn's ending does: the queue's first turn goes.
    async fn drain(&self) -> bool {
        self.engine.drain_queue(&self.given, Path::new(&self.given), &self.target).await
    }

    /// The words of every turn written to the chat's stdin so far.
    fn written(&self) -> Vec<String> {
        self.stdin
            .try_iter()
            .filter_map(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .filter_map(|v| v["message"]["content"][0]["text"].as_str().map(str::to_string))
            .collect()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn queued_turns_are_kept_on_disk_and_go_one_turn_each_in_order_as_turns_end() {
    let board = on_a_turn("queue2", "claude");
    board.queue(json!({"text": "first"})).await;
    board.queue(json!({"text": "second"})).await;
    board.queue(json!({"text": "third"})).await;
    let pane = crate::questions::pane_dir(&board.target);
    let id_of = |text: &str| crate::turn_queue::read(&pane).into_iter().find(|q| q.text == text).unwrap().id;
    // The queue box moved the third first and dropped the second.
    let m = json!({"workspaceDir": board.given, "threadId": "t-wake", "queuedId": id_of("third"), "to": 0});
    board.engine.change_queued_turn(0, "moveQueuedTurn", m.as_object().unwrap(), None).await;
    let m = json!({"workspaceDir": board.given, "threadId": "t-wake", "queuedId": id_of("second")});
    board.engine.change_queued_turn(0, "removeQueuedTurn", m.as_object().unwrap(), None).await;
    board.queue(json!({"text": "fourth"})).await;

    assert!(board.written().is_empty(), "nothing goes while the turn runs");
    // What an engine that restarts finds, in the order it goes.
    let kept: Vec<String> = crate::turn_queue::read(&pane).into_iter().map(|q| q.text).collect();
    assert_eq!(kept, ["third", "first", "fourth"]);

    for (turn, left) in [("third", 2), ("first", 1), ("fourth", 0)] {
        board.end_turn().await;
        assert!(board.drain().await);
        assert_eq!(board.written(), [turn], "one turn each, oldest first");
        assert_eq!(crate::turn_queue::read(&pane).len(), left);
        assert!(board.engine.on_turn(&board.target), "the queued turn is the one running");
        // A second look while it runs sends nothing more.
        assert!(!board.drain().await);
    }
    assert!(!pane.join("queued_turns.json").exists());
}

/// A repo taken off (or put on) a thread mid-turn ends no turn: the chat is
/// relaunched with the change only once its turn is over, the relay held
/// behind the turn. The 0.1.4 run's Codex turn was killed
/// (exit -9) by a kill the app sent right after a folder went on; with the
/// kill gone, Codex's app-server, long-lived as Claude's chat is, kept the
/// folders it was launched with until the engine relaunched it too.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repo_change_mid_turn_kills_no_claude_turn_and_relaunches_the_chat_once_it_ends() {
    repo_change_mid_turn("claude").await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repo_change_mid_turn_kills_no_codex_turn_and_relaunches_its_app_server_once_it_ends() {
    repo_change_mid_turn("codex").await;
}

/// A chat that is a process per turn launches each turn with the repos as
/// they are: a repo change relaunches nothing, and its turn runs on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repo_change_relaunches_no_chat_that_is_a_process_per_turn() {
    let board = on_a_turn("repo-grok", "grok");
    let ws = board.root.join("workspaces").join("board");
    let repo = board.root.join("repo").to_string_lossy().into_owned();
    crate::threads::seed_threads(&ws, &json!([{"id": "t-wake", "title": "Wake", "folders": [repo]}]).to_string());
    let m = json!({"workspaceDir": board.given, "threadId": "t-wake", "folder": repo});
    board.engine.remove_repo(0, m.as_object().unwrap(), None).await;
    tokio::time::sleep(Duration::from_millis(1000)).await;
    assert!(board.engine.state.locked().sessions["s-turn"].running(), "its turn's process is not ended");
    assert!(!board.engine.wakes.waking(&board.target.session_key()), "nothing is relaunched");
}

async fn repo_change_mid_turn(provider: &str) {
    let board = on_a_turn(&format!("repo-mid-turn-{provider}"), provider);
    let ws = board.root.join("workspaces").join("board");
    let repo = board.root.join("repo").to_string_lossy().into_owned();
    crate::threads::seed_threads(&ws, &json!([{"id": "t-wake", "title": "Wake", "folders": [repo]}]).to_string());
    let key = board.target.session_key();

    let m = json!({"workspaceDir": board.given, "threadId": "t-wake", "folder": repo});
    board.engine.remove_repo(0, m.as_object().unwrap(), None).await;
    let off = crate::threads::read_threads(&ws).unwrap();
    assert!(off[0]["folders"].as_array().is_none_or(|f| f.is_empty()), "the repo came off: {off:?}");

    // Longer than terminate's SIGTERM grace, after which it sends SIGKILL.
    tokio::time::sleep(Duration::from_millis(1000)).await;
    {
        let st = board.engine.state.locked();
        assert!(st.sessions["s-turn"].running(), "the turn's process is not ended");
    }
    assert!(board.engine.on_turn(&board.target), "the turn is still running");
    assert!(board.engine.wakes.held(&key), "the relaunch waits for the turn");
    assert!(board.written().is_empty(), "the relay is not written into the running turn");

    // Messages sent quickly after the change, however many: each waits for
    // the chat started again, behind the relay, none in the chat to be ended.
    for (i, text) in ["first", "second", "third"].into_iter().enumerate() {
        board.send(text, &format!("c-mid-{provider}-{i}")).await;
    }
    let waiting = |board: &Board| {
        board.engine.wakes.peek(&key, |s| match &s.turn {
            WakeTurn::Thread { text, .. } => text.clone(),
            WakeTurn::Teammate { sent, .. } => sent.clone(),
        })
    };
    let held = waiting(&board);
    assert_eq!(held.len(), 4, "{held:?}");
    assert!(held[0].contains("took") && held[0].contains("off this thread"), "the relay first: {held:?}");
    assert_eq!(held[1..], ["first", "second", "third"]);
    assert!(board.written().is_empty(), "no send is written into the running turn");
    let transcript = std::fs::read_to_string(board.target.transcript()).unwrap_or_default();
    assert!(!transcript.contains("\"first\""), "no send is kept ahead of the relay");

    // Once it ends, the relaunch begins, carrying the change and the sends, in order.
    board.end_turn().await;
    for _ in 0..300 {
        if !board.engine.wakes.held(&key) {
            assert!(board.engine.wakes.waking(&key), "the relaunch is in flight");
            assert!(board.written().is_empty(), "nothing went to the chat it ends");
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the chat was not relaunched once its turn ended");
}

/// A repo change while a launch is in flight (a pre-warm, or a send's) and
/// two quick sends after it: the launch hands over only what was sent to it
/// before, and both sends wait behind the relay for the chat started again.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sends_made_while_a_launch_is_in_flight_after_a_repo_change_wait_for_the_chat_started_again() {
    let board = on_a_turn("repo-in-flight", "claude");
    board.end_turn().await;
    let key = board.target.session_key();
    assert!(board.engine.wakes.begin_prewarm(&key, 2), "a launch in flight");
    board.engine.relaunch_with_repo(
        &board.given,
        &board.root.join("workspaces").join("board"),
        &board.target,
        "s-turn".into(),
        "The operator put repo on this thread.".into(),
    );
    assert!(board.engine.wakes.held(&key), "the relaunch waits for the launch");
    board.send("one", "c-flight-1").await;
    board.send("two", "c-flight-2").await;
    let texts = board.engine.wakes.peek(&key, |s| match &s.turn {
        WakeTurn::Thread { text, .. } => text.clone(),
        WakeTurn::Teammate { sent, .. } => sent.clone(),
    });
    assert_eq!(texts, ["The operator put repo on this thread.", "one", "two"]);
    // The launch in flight is done and hands over nothing of theirs.
    assert_eq!(board.engine.wakes.next(&key).map(|b| b.len()), None);
    for _ in 0..300 {
        if !board.engine.wakes.held(&key) {
            assert!(board.written().is_empty(), "nothing went to the chat it ends");
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the relaunch did not begin once the launch was done");
}

/// Codex's timing: its app-server chat is idle, and the operator's sends
/// reach the engine while Add folder is still putting the folder on, before
/// the change asks for its relaunch. Each waits from the moment the change
/// was asked for, and the relay goes ahead of them all.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sends_made_before_a_repo_change_asks_for_its_relaunch_wait_behind_its_relay_on_codex() {
    let board = on_a_turn("repo-early-codex", "codex");
    board.end_turn().await;
    let key = board.target.session_key();
    assert!(!board.engine.on_turn(&board.target), "the chat is idle, as codex's is between turns");
    // As the dispatcher takes it, before the add is spawned.
    let changing = board.engine.begin_repo_change("t-wake");
    board.send("one", "c-early-1").await;
    board.send("two", "c-early-2").await;
    let waiting = |board: &Board| {
        board.engine.wakes.peek(&key, |s| match &s.turn {
            WakeTurn::Thread { text, .. } => text.clone(),
            WakeTurn::Teammate { sent, .. } => sent.clone(),
        })
    };
    assert_eq!(waiting(&board), ["one", "two"]);
    assert!(board.engine.wakes.held(&key), "both are held for the change");
    assert!(board.written().is_empty(), "neither went to the chat the change may end");
    // The folder is on: the change asks for the relaunch, then replies.
    board.engine.relaunch_with_repo(
        &board.given,
        &board.root.join("workspaces").join("board"),
        &board.target,
        "s-turn".into(),
        "The operator put repo on this thread.".into(),
    );
    assert_eq!(waiting(&board), ["The operator put repo on this thread.", "one", "two"]);
    drop(changing);
    // A send after the reply goes behind them.
    board.send("three", "c-early-3").await;
    for _ in 0..300 {
        if !board.engine.wakes.held(&key) {
            let texts = waiting(&board);
            assert_eq!(texts.first().map(String::as_str), Some("The operator put repo on this thread."), "{texts:?}");
            assert!(board.written().is_empty(), "nothing went to the chat it ends");
            let transcript = std::fs::read_to_string(board.target.transcript()).unwrap_or_default();
            assert!(!transcript.contains("\"one\""), "no send is kept ahead of the relay");
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the relaunch did not begin");
}

/// A repo change that relaunches nothing (it failed, or the folder was on
/// already) lets the sends it held go to the chat as any send.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sends_held_for_a_repo_change_that_relaunches_nothing_go_to_the_chat() {
    let board = on_a_turn("repo-none", "claude");
    board.end_turn().await;
    let key = board.target.session_key();
    let changing = board.engine.begin_repo_change("t-wake");
    board.send("still here", "c-none-1").await;
    assert!(board.engine.wakes.held(&key), "held while the change is under way");
    assert!(board.written().is_empty());
    drop(changing);
    let mut written = Vec::new();
    for _ in 0..300 {
        written.extend(board.written());
        if !written.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(written, ["still here"]);
    assert!(!board.engine.wakes.held(&key), "nothing is held once the change is over");
}

/// Sends a woken chat is handed go one turn each: the next is written only
/// once the turn before it ends, so Claude Code never answers them as one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn sends_handed_to_a_woken_chat_go_one_turn_each() {
    let board = on_a_turn("woken-one-each", "claude");
    board.end_turn().await;
    let changing = board.engine.begin_repo_change("t-wake");
    board.send("alpha", "c-each-1").await;
    board.send("bravo", "c-each-2").await;
    drop(changing);
    let mut written = Vec::new();
    for _ in 0..300 {
        written.extend(board.written());
        if !written.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    tokio::time::sleep(Duration::from_millis(500)).await;
    written.extend(board.written());
    assert_eq!(written, ["alpha"], "bravo waits for alpha's turn");
    board.end_turn().await;
    for _ in 0..300 {
        written.extend(board.written());
        if written.len() > 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(written, ["alpha", "bravo"]);
}

/// A process-per-turn chat with a conversation to resume was briefed only as
/// it began: a repo change is told to it as a turn of its own, which ends no
/// process, and a send made during the change goes after it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_repo_change_is_told_to_a_process_per_turn_chat_ahead_of_the_sends_made_meanwhile() {
    let board = grok_on_a_turn("repo-grok-told");
    let ws = board.root.join("workspaces").join("board");
    let repo = board.root.join("repo").to_string_lossy().into_owned();
    crate::threads::seed_threads(&ws, &json!([{"id": "t-wake", "title": "Wake", "folders": [repo]}]).to_string());
    thread_chat::store_session(&ws, &board.target, Some("conv-1"));
    let changing = board.engine.begin_repo_change("t-wake");
    board.send("and then this", "c-grok-told").await;
    assert!(board.engine.wakes.held(&board.target.session_key()), "held for the change");
    let m = json!({"workspaceDir": board.given, "threadId": "t-wake", "folder": repo});
    board.engine.remove_repo(0, m.as_object().unwrap(), None).await;
    drop(changing);
    let queued = board.queued().await;
    assert_eq!(queued.len(), 2, "{queued:?}");
    assert!(queued[0].contains("took repo off this thread"), "the relay first: {queued:?}");
    assert_eq!(queued[1], "and then this");
    assert!(board.engine.state.locked().sessions["s-turn"].running(), "its turn's process is not ended");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_teammate_turn_waits_for_another_agents_turn_and_for_the_chat_a_changed_pick_is_ending() {
    use crate::teammate_chat::chat_on;
    let board = on_a_turn("tbar1", "claude");
    let ws = board.root.join("workspaces").join("board");
    let (claude, codex) = (chat_on(&ws, "m-1", "claude"), chat_on(&ws, "m-1", "codex"));
    // The running turn is teammate m-1's, on Claude Code.
    board.engine.state.locked().by_key.insert(claude.session_key(), "s-turn".into());
    let engine = &board.engine;

    // Its record moved to Codex mid-turn: the chat still reads as the turn running, and a Codex turn waits.
    assert_eq!(engine.teammate_shown(&ws, "m-1", codex.clone()).provider, "claude");
    assert!(engine.teammate_unsettled(&ws, "m-1", &codex));
    // On the same agent a turn joins the one running, until a changed pick retires the chat.
    assert!(!engine.teammate_unsettled(&ws, "m-1", &claude));
    engine.retired.locked().insert("s-turn".into());
    assert!(engine.teammate_unsettled(&ws, "m-1", &claude));
    assert!(!engine.end_retired(&claude, "s-turn").await, "a retired chat is not ended mid-turn");
    assert!(engine.retired.locked().contains("s-turn"));

    board.end_turn().await;
    assert_eq!(engine.teammate_shown(&ws, "m-1", codex.clone()).provider, "codex");
    assert!(engine.teammate_unsettled(&ws, "m-1", &codex), "it takes no turn until it is ended");
    engine.retired.locked().clear();
    assert!(!engine.teammate_unsettled(&ws, "m-1", &codex));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pick_changed_between_turns_reaches_a_running_claude_chat_ahead_of_the_next_turn() {
    let board = on_a_turn("switch", "claude");
    board.end_turn().await;
    let ws = board.root.join("workspaces").join("board");
    {
        // Started on Opus at medium, by a CLI that takes both commands as turns.
        let mut st = board.engine.state.locked();
        let session = st.sessions.get_mut("s-turn").unwrap();
        session.on = Some(crate::providers::Pick { model: Some("opus".into()), effort: Some("medium".into()) });
        let init = json!({"type": "system", "subtype": "init", "slash_commands": ["compact", "model", "effort"]});
        if let Body::Pipe(said) = &mut session.body {
            said.add(1, init.to_string().into_bytes());
        }
    }
    let picked = json!({"t-wake": {"provider": "claude", "model": "sonnet", "effort": "high"}});
    std::fs::write(ws.join("pane-tuning.json"), picked.to_string()).unwrap();
    let ends = || std::fs::read_to_string(board.target.transcript()).unwrap().matches(r#""kind":"turn_end""#).count();
    let ended = ends();

    board.send("go on", "c-switch-1").await;
    let mut written = Vec::new();
    for _ in 0..300 {
        written.extend(board.written());
        if written.len() >= 3 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(written, ["/model sonnet", "/effort high", "go on"]);
    let transcript = std::fs::read_to_string(board.target.transcript()).unwrap();
    let turn: Value = serde_json::from_str(transcript.lines().find(|l| l.contains("go on")).unwrap()).unwrap();
    assert_eq!((turn["model"].as_str(), turn["effort"].as_str()), (Some("sonnet"), Some("high")));

    // The commands' answers end no turn: only the reply's result does.
    {
        let st = board.engine.state.locked();
        let recorder = st.sessions["s-turn"].recorder.as_ref().unwrap();
        for (seq, command) in [(9001, "model"), (9002, "effort")] {
            let line = json!({"type": "result", "subtype": "success", "is_error": false, "num_turns": 0, "result": "", "local_command": command});
            recorder.line(seq, line.to_string().as_bytes());
        }
    }
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(board.engine.on_turn(&board.target), "the turn is still the operator's");
    board.end_turn().await;
    assert_eq!(ends(), ended + 1);

    // On the pick now, the next turn goes alone.
    board.send("and on", "c-switch-2").await;
    for _ in 0..300 {
        written = board.written();
        if !written.is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(written, ["and on"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_queued_turn_that_is_refused_stays_first_with_the_reason() {
    let board = on_a_turn("queue2-refused", "claude");
    board.queue(json!({"text": "/nope", "command": "nope"})).await;
    board.queue(json!({"text": "after it"})).await;
    board.end_turn().await;

    assert!(!board.drain().await);
    let queue = crate::turn_queue::read(&crate::questions::pane_dir(&board.target));
    assert_eq!(queue.iter().map(|q| q.text.as_str()).collect::<Vec<_>>(), ["/nope", "after it"]);
    assert_eq!(queue[0].refused.as_deref(), Some("no command nope"));
    assert!(board.written().is_empty(), "the rest wait behind it");
}

// Send now by the provider's steer (steer1): Antigravity joins its `agy acp`
// turn as a second `session/prompt`, Grok queues, and Stop is session/cancel.

/// An `agy acp` turn's driver with its first prompt (id 3) out on session agy-1.
fn acp_prompting() -> crate::antigravity_chat::Driver {
    let plan = crate::antigravity_chat::Plan { cwd: "/w".into(), words: "start".into(), briefed: "start".into(), ..Default::default() };
    let (mut driver, _) = crate::antigravity_chat::Driver::start(plan);
    driver.take(json!({"jsonrpc": "2.0", "id": 1, "result": {}}).to_string().as_bytes());
    let step = driver.take(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "agy-1"}}).to_string().as_bytes());
    assert_eq!(serde_json::from_str::<Value>(&step.write[0]).unwrap()["id"], 3);
    driver
}

impl Board {
    /// `chatTurn` with now, as the queue box's Send now makes it.
    async fn send_now(&self, text: &str, client_id: &str) {
        let m = json!({"type": "chatTurn", "workspaceDir": self.given, "threadId": "t-wake", "text": text, "clientId": client_id, "now": true});
        self.engine.chat_turn(0, m.as_object().unwrap(), None, false).await;
        self.queued().await;
    }

    /// The JSON-RPC messages written to the `agy acp` turn's stdin so far.
    fn acp_written(&self) -> Vec<Value> {
        self.stdin.try_iter().filter_map(|bytes| serde_json::from_slice::<Value>(&bytes).ok()).collect()
    }

    /// [line] on the `agy acp` turn's stdout.
    fn agy_says(&self, line: Value) {
        self.engine.pipe_lines("s-turn", STREAM_STDOUT, vec![line.to_string().into_bytes()]);
    }

    /// Whether the recorder holds the turn open, once it has read what it was given.
    async fn turn_open(&self, want: bool) -> bool {
        for _ in 0..300 {
            let open = self.engine.state.locked().sessions["s-turn"].recorder.as_ref().unwrap().turns().open;
            if open == want {
                return open;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        !want
    }

    fn transcript(&self) -> String {
        std::fs::read_to_string(self.target.transcript()).unwrap()
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_now_joins_an_antigravity_turn_as_a_second_prompt_and_the_turn_ends_with_its_answer() {
    let board = on_a_turn("steer-agy", "antigravity");
    board.send_now("also look at the tests", "c-agy-1").await;

    assert!(board.queued().await.is_empty(), "joined, not queued");
    let written = board.acp_written();
    assert_eq!(written.len(), 1);
    assert_eq!(written[0]["method"], "session/prompt");
    assert_eq!(written[0]["id"], 4);
    assert_eq!(written[0]["params"]["sessionId"], "agy-1");
    assert_eq!(written[0]["params"]["prompt"][0]["text"], "also look at the tests");
    assert!(board.transcript().contains("also look at the tests"), "the transcript keeps the operator's message");

    // agy closes the first prompt at once: the turn goes on, and nothing failed.
    board.agy_says(json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"}}));
    board.agy_says(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "agy-1", "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "on it"}}}}));
    assert!(board.turn_open(true).await, "a superseded prompt's end_turn does not end the turn");
    assert!(!board.transcript().contains("\"id\\\":3"), "nor is it kept");
    assert!(board.engine.on_turn(&board.target));

    board.agy_says(json!({"jsonrpc": "2.0", "id": 4, "result": {"stopReason": "end_turn"}}));
    assert!(!board.turn_open(false).await, "the last prompt's answer ends the turn");
    let failed = board.engine.state.locked().sessions["s-turn"].recorder.as_ref().unwrap().turns().failed;
    assert!(!failed);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_now_to_an_antigravity_turn_whose_stdin_is_gone_is_queued() {
    let mut board = on_a_turn("steer-agy-gone", "antigravity");
    // The process stopped reading: its pipe's other end is gone.
    board.stdin = crate::process::Input::detached().1;
    board.send_now("are you there", "c-agy-gone").await;

    assert_eq!(board.queued().await, vec!["are you there".to_string()]);
    assert!(!board.transcript().contains("are you there"), "kept for when it goes");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn send_now_to_a_grok_turn_still_queues() {
    let board = grok_on_a_turn("steer-grok");
    board.send_now("when you are done", "c-grok-now").await;

    assert_eq!(board.queued().await, vec!["when you are done".to_string()]);
    assert!(board.stdin.try_recv().is_err(), "nothing is written to the running turn");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_an_antigravity_turn_sends_session_cancel_and_records_its_cancelled_answer() {
    let board = on_a_turn("steer-agy-stop", "antigravity");
    let m = json!({"type": "stopThread", "workspaceDir": board.given, "threadId": "t-wake"});
    board.engine.stop_thread(0, m.as_object().unwrap(), None).await;

    let written = board.acp_written();
    assert_eq!(written.len(), 1);
    assert_eq!(written[0]["method"], "session/cancel");
    assert_eq!(written[0]["params"]["sessionId"], "agy-1");
    assert!(board.engine.state.locked().sessions["s-turn"].running(), "the process is not ended");

    board.agy_says(json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "cancelled"}}));
    assert!(!board.turn_open(false).await);
    let transcript = board.transcript();
    assert!(transcript.contains(r#"\"stopReason\":\"cancelled\""#), "agy's own stop is recorded");
    assert!(!transcript.contains(r#"\"id\":null"#), "not the stand-in line a killed turn gets");
}
