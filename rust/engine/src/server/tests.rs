// The session host's rails against a hostile or broken peer: a panic while
// the shared state is held, and frame sizes before and after `hello`.

use std::io::{Read as _, Write as _};
use std::net::TcpStream;

use super::*;

struct Running {
    engine: Arc<Engine>,
    endpoint: Endpoint,
    root: PathBuf,
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

async fn running(name: &str) -> Running {
    let root = std::env::temp_dir().join(format!("cs-engine-rails-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    let endpoint = engine.endpoint().unwrap();
    Running { engine, endpoint, root }
}

fn dial(port: u16) -> TcpStream {
    let s = TcpStream::connect(("127.0.0.1", port)).unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    s
}

/// The next frame, or None once the engine has closed the socket.
fn next(s: &mut TcpStream, reader: &mut FrameReader) -> Option<Frame> {
    let mut buf = [0u8; 64 * 1024];
    loop {
        if let Some(frame) = reader.next_frame().unwrap() {
            return Some(frame);
        }
        match s.read(&mut buf) {
            Ok(0) => return None,
            Ok(n) => reader.push(&buf[..n]),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => return None,
            Err(e) => panic!("no frame and no close: {e}"),
        }
    }
}

fn reply(s: &mut TcpStream, reader: &mut FrameReader) -> Map<String, Value> {
    next(s, reader).and_then(|f| f.json()).expect("a control reply")
}

fn hello(token: &str) -> Vec<u8> {
    control_frame(&json!({"type": "hello", "id": 1, "protocolVersion": PROTOCOL_VERSION, "token": token}))
}

/// Over the pre-auth cap but well under [MAX_FRAME_BYTES], so only the
/// pre-auth cap refuses it.
const OVERSIZED: usize = 1024 * 1024;

/// A frame header naming [OVERSIZED] bytes, with only a little of the
/// payload after it: the cap must refuse it on the length alone, where an
/// uncapped reader would wait for the rest.
fn oversized_header(kind: u8) -> Vec<u8> {
    const { assert!(OVERSIZED > PRE_AUTH_MAX_FRAME_BYTES && OVERSIZED < MAX_FRAME_BYTES) };
    let mut out = vec![kind];
    out.extend_from_slice(&(OVERSIZED as u32).to_be_bytes());
    out.extend_from_slice(&[b' '; 1024]);
    out
}

/// A `list` request padded out to about [bytes].
fn big_list(id: i64, bytes: usize) -> Vec<u8> {
    control_frame(&json!({"type": "list", "id": id, "pad": "x".repeat(bytes)}))
}

fn closed_without_reply(s: &mut TcpStream) -> bool {
    next(s, &mut FrameReader::default()).is_none()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_panic_holding_the_state_leaves_later_requests_answered() {
    let r = running("poison").await;
    let engine = r.engine.clone();
    let _ = std::thread::spawn(move || {
        let _held = engine.state.locked();
        panic!("a request panics while it holds the state");
    })
    .join();
    assert!(r.engine.state.is_poisoned());

    let token = r.endpoint.token.clone();
    let port = r.endpoint.port;
    tokio::task::spawn_blocking(move || {
        let mut s = dial(port);
        let mut reader = FrameReader::default();
        s.write_all(&hello(&token)).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "welcome");
        s.write_all(&control_frame(&json!({"type": "list", "id": 2}))).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "sessions");
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_queue_requests_reach_their_handlers_over_the_socket() {
    let r = running("queue2").await;
    let token = r.endpoint.token.clone();
    let port = r.endpoint.port;
    tokio::task::spawn_blocking(move || {
        let mut s = dial(port);
        let mut reader = FrameReader::default();
        s.write_all(&hello(&token)).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "welcome");
        for (id, kind) in ["queueTurn", "editQueuedTurn", "moveQueuedTurn", "removeQueuedTurn", "sendQueuedTurnNow"].into_iter().enumerate() {
            let ask = json!({"type": kind, "id": id + 2, "workspaceDir": "/nowhere", "threadId": "t-0000000000000000", "text": "x", "queuedId": "q", "to": 0});
            s.write_all(&control_frame(&ask)).unwrap();
            let answer = reply(&mut s, &mut reader);
            // Its handler's refusal, not the router's "unknown request".
            assert_eq!(answer["code"], ERROR_UNKNOWN_WORKSPACE, "{kind}: {answer:?}");
        }
    })
    .await
    .unwrap();
}

/// An app update with this same engine (equal build ids) relabels it, so
/// the next welcome says the new version; anything else is refused and the
/// app upgrades as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn relabel_takes_only_this_builds_own_id() {
    let r = running("relabel").await;
    let ask = |version: &str, build: &str| msg(json!({"version": version, "buildId": build}));
    let rid = Some(json!(1));
    let refused = |answer: Value| answer["code"] == ERROR_RELABEL_REFUSED;

    // A local or dirty build has no id: never relabeled.
    assert!(refused(r.engine.relabel_as(None, &ask("0.6.0", "abc"), &rid)));
    // Another build's id.
    assert!(refused(r.engine.relabel_as(Some("abc"), &ask("0.6.0", "def"), &rid)));
    // An upgrade already waiting goes ahead instead.
    r.engine.set_upgrade_pending(true);
    assert!(refused(r.engine.relabel_as(Some("abc"), &ask("0.6.0", "abc"), &rid)));
    r.engine.set_upgrade_pending(false);
    assert_eq!(r.engine.version(), "test", "a refusal leaves the version");

    let answer = r.engine.relabel_as(Some("abc"), &ask("0.6.0", "abc"), &rid);
    assert_eq!((answer["type"].as_str(), answer["state"].as_str(), answer["from"].as_str()), (Some("ok"), Some("relabeled"), Some("test")));
    assert_eq!(r.engine.relabel_as(Some("abc"), &ask("0.6.0", "abc"), &rid)["state"], "current");

    // What a reconnecting app reads, and the request's route over the socket
    // (refused here: a test build has no id of its own).
    let (token, port) = (r.endpoint.token.clone(), r.endpoint.port);
    tokio::task::spawn_blocking(move || {
        let mut s = dial(port);
        let mut reader = FrameReader::default();
        s.write_all(&hello(&token)).unwrap();
        let welcome = reply(&mut s, &mut reader);
        assert_eq!(welcome["daemonVersion"], "0.6.0");
        assert!(welcome.get("buildId").is_none(), "a local build reports no id");
        s.write_all(&control_frame(&json!({"type": "relabel", "id": 2, "version": "0.7.0", "buildId": "abc"}))).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["code"], ERROR_RELABEL_REFUSED);
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_frame_over_the_pre_auth_cap_is_refused_on_the_control_socket() {
    let r = running("control-cap").await;
    let port = r.endpoint.port;
    tokio::task::spawn_blocking(move || {
        let mut s = dial(port);
        s.write_all(&oversized_header(FRAME_CONTROL)).unwrap();
        assert!(closed_without_reply(&mut s));
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_frame_over_the_pre_auth_cap_is_refused_on_the_data_socket() {
    let r = running("data-cap").await;
    let port = r.engine.data_port.load(Ordering::Relaxed);
    tokio::task::spawn_blocking(move || {
        // A bad hello under the cap is told why; one over it is cut off.
        let mut s = dial(port);
        s.write_all(&control_frame(&json!({"type": "hello", "token": "no", "link": 0}))).unwrap();
        let said = reply(&mut s, &mut FrameReader::default());
        assert_eq!(said["message"], "not authenticated");

        let mut s = dial(port);
        s.write_all(&oversized_header(FRAME_CONTROL)).unwrap();
        assert!(closed_without_reply(&mut s));
    })
    .await
    .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_large_frame_after_hello_is_accepted_on_both_sockets() {
    let r = running("after-auth").await;
    let token = r.endpoint.token.clone();
    let port = r.endpoint.port;
    let data_port = r.engine.data_port.load(Ordering::Relaxed);
    tokio::task::spawn_blocking(move || {
        // The hello and a 1 MiB request in one write: the cap is lifted
        // before the second frame is read.
        let mut s = dial(port);
        let mut reader = FrameReader::default();
        let mut both = hello(&token);
        both.extend(big_list(2, 1024 * 1024));
        s.write_all(&both).unwrap();
        let welcome = reply(&mut s, &mut reader);
        assert_eq!(welcome["type"], "welcome");
        assert_eq!(reply(&mut s, &mut reader)["type"], "sessions");

        let cid = welcome["connection"].as_u64().unwrap();
        let mut d = dial(data_port);
        let mut data_reader = FrameReader::default();
        d.write_all(&control_frame(&json!({"type": "hello", "id": 3, "token": token, "link": cid}))).unwrap();
        assert_eq!(reply(&mut d, &mut data_reader)["type"], "ok");
        d.write_all(&session_frame(FRAME_INPUT, "none", &vec![b'k'; 1024 * 1024])).unwrap();

        // Still linked: the control socket answers, and the data socket has
        // not been closed.
        s.write_all(&control_frame(&json!({"type": "list", "id": 4}))).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "sessions");
        d.set_read_timeout(Some(Duration::from_millis(300))).unwrap();
        let mut byte = [0u8; 1];
        let err = d.read(&mut byte).expect_err("the data socket stays open");
        assert!(matches!(err.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut));
    })
    .await
    .unwrap();
}

/// A stand-in Claude Code: each user turn on stdin writes `turn<n>.txt` into
/// `$REPO`, slowly, then ends with a result line.
#[cfg(unix)]
const FAKE_CLAUDE: &str = r#"n=0
while IFS= read -r line; do
  case "$line" in
    *'"type":"user"'*)
      n=$((n+1))
      sleep 0.3
      echo "turn $n" > "$REPO/turn$n.txt"
      sleep 0.3
      printf '%s\n' '{"type":"result","subtype":"success","session_id":"s"}'
      ;;
  esac
done"#;

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_turn_the_engine_sends_has_a_span_of_its_own() {
    use crate::link_thread_turns::completed_turns;
    let run = running("turn-spans").await;
    let git = |dir: &Path, args: &[&str]| {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(dir)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}");
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    let ws = run.root.join("workspaces").join("w");
    let repo = run.root.join("repo");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    std::fs::write(repo.join("a.txt"), "one\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "first"]);
    let repo_dir = repo.to_string_lossy().into_owned();
    threads::seed_threads(&ws, &json!([{"id": "t-1", "folders": [repo_dir]}]).to_string());
    let target = ChatTarget { thread_id: "t-1".into(), thread_dir: ws.join("threads").join("t-1"), provider: "claude".into() };
    let launch = thread_chat::Launch {
        executable: "sh".into(),
        args: vec!["-c".into(), FAKE_CLAUDE.into()],
        cwd: repo_dir.clone(),
        env: vec![("REPO".into(), repo_dir.clone())],
        briefing: None,
        account: None,
        on: None,
    };
    std::fs::create_dir_all(crate::questions::pane_dir(&target)).unwrap();
    let sid = run.engine.start_launched(&ws, &target, launch, thread_chat::Conversation::Thread).unwrap();
    // The pane's watcher drains the queue as each turn ends.
    run.engine.serve_pane(&ws.to_string_lossy(), &ws, &target, &sid);
    let turn = |id: &str| thread_chat::user_turn_record("claude", id, Some(id));
    let wait_for = |n: usize| {
        let ws = ws.clone();
        async move {
            for _ in 0..200 {
                if completed_turns(&ws, "t-1").len() == n {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            panic!("not {n} turns: {}", completed_turns(&ws, "t-1").len());
        }
    };
    // The second goes in while the first runs: it is queued, and has its own span.
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-1"), "one").await.unwrap();
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-2"), "two").await.unwrap();
    assert!(run.engine.has_queued(&target));
    wait_for(2).await;
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-3"), "three").await.unwrap();
    wait_for(3).await;
    let spans = completed_turns(&ws, "t-1");
    let ids: Vec<&str> = spans.iter().map(|s| s.id()).collect();
    assert_eq!(ids, ["u-1", "u-2", "u-3"]);
    for (i, span) in spans.iter().enumerate() {
        let (dir, from, to) = &span.repos[0];
        let files = git(Path::new(dir), &["diff", "--name-only", from, to]);
        assert_eq!(files, format!("turn{}.txt", i + 1), "turn {}", i + 1);
    }
    run.engine.terminate(&sid).await;
}

/// While an upgrade waits (upg1), a turn that would start is kept in the
/// queue instead, and nothing drains it; once the upgrade is over (on the
/// new engine, or given up) it goes, whole and in order.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_sent_while_an_upgrade_waits_is_held_then_sent() {
    use crate::link_thread_turns::completed_turns;
    let run = running("upgrade-hold").await;
    let ws = run.root.join("workspaces").join("w");
    let repo = run.root.join("repo");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["commit", "-q", "--allow-empty", "-m", "first"]] {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}");
    }
    let repo_dir = repo.to_string_lossy().into_owned();
    threads::seed_threads(&ws, &json!([{"id": "t-1", "folders": [repo_dir]}]).to_string());
    let target = ChatTarget { thread_id: "t-1".into(), thread_dir: ws.join("threads").join("t-1"), provider: "claude".into() };
    let launch = thread_chat::Launch {
        executable: "sh".into(),
        args: vec!["-c".into(), FAKE_CLAUDE.into()],
        cwd: repo_dir.clone(),
        env: vec![("REPO".into(), repo_dir.clone())],
        briefing: None,
        account: None,
        on: None,
    };
    std::fs::create_dir_all(crate::questions::pane_dir(&target)).unwrap();
    let sid = run.engine.start_launched(&ws, &target, launch, thread_chat::Conversation::Thread).unwrap();
    run.engine.serve_pane(&ws.to_string_lossy(), &ws, &target, &sid);
    let turn = |id: &str| thread_chat::user_turn_record("claude", id, Some(id));

    run.engine.set_upgrade_pending(true);
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-1"), "one").await.unwrap();
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-2"), "two").await.unwrap();
    assert!(run.engine.has_queued(&target), "held in the queue");
    assert!(!run.engine.on_turn(&target), "no turn started");
    assert!(!run.engine.drain_queue(&ws.to_string_lossy(), &ws, &target).await, "nothing drains while it waits");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!repo.join("turn1.txt").exists(), "the chat was sent a turn");

    // As `resume_queues` does for each registered workspace's threads.
    run.engine.set_upgrade_pending(false);
    assert!(run.engine.drain_queue(&ws.to_string_lossy(), &ws, &target).await);
    for _ in 0..200 {
        if completed_turns(&ws, "t-1").len() == 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let ids: Vec<String> = completed_turns(&ws, "t-1").iter().map(|s| s.id().to_string()).collect();
    assert_eq!(ids, ["u-1", "u-2"]);
    assert!(!run.engine.has_queued(&target));
    run.engine.terminate(&sid).await;
}

/// A coordinator's message to a busy sub-thread joins the turn it is on
/// instead of waiting in the queue for it to end.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_sent_now_joins_the_turn_running_unqueued() {
    let run = running("join-now").await;
    let ws = run.root.join("workspaces").join("w");
    let repo = run.root.join("repo");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&repo).unwrap();
    for args in [&["init", "-q", "-b", "main"][..], &["commit", "-q", "--allow-empty", "-m", "first"]] {
        let out = std::process::Command::new("git")
            .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success(), "git {args:?}");
    }
    let repo_dir = repo.to_string_lossy().into_owned();
    threads::seed_threads(&ws, &json!([{"id": "t-1", "folders": [repo_dir]}]).to_string());
    let target = ChatTarget { thread_id: "t-1".into(), thread_dir: ws.join("threads").join("t-1"), provider: "claude".into() };
    let launch = thread_chat::Launch {
        executable: "sh".into(),
        args: vec!["-c".into(), FAKE_CLAUDE.into()],
        cwd: repo_dir.clone(),
        env: vec![("REPO".into(), repo_dir.clone())],
        briefing: None,
        account: None,
        on: None,
    };
    std::fs::create_dir_all(crate::questions::pane_dir(&target)).unwrap();
    let sid = run.engine.start_launched(&ws, &target, launch, thread_chat::Conversation::Thread).unwrap();
    run.engine.serve_pane(&ws.to_string_lossy(), &ws, &target, &sid);
    let turn = |id: &str| thread_chat::user_turn_record("claude", id, Some(id));
    run.engine.queue_or_deliver(&ws, &target, &sid, &turn("u-1"), "one").await.unwrap();
    assert!(run.engine.on_turn(&target));
    let queued = run.engine.join_or_deliver(&ws, &target, &sid, &turn("u-2"), "two").await.unwrap();
    assert!(!queued);
    assert!(!run.engine.has_queued(&target));
    // The chat had it on its stdin while the first turn ran.
    for _ in 0..100 {
        if repo.join("turn2.txt").exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(repo.join("turn2.txt").exists(), "the second line never reached the chat");
    run.engine.terminate(&sid).await;
}

fn browser_call(id: &str) -> crate::browser_relay::ControlRequest {
    crate::browser_relay::ControlRequest {
        request_id: id.into(),
        action: "snapshot".into(),
        params: json!({"maxItems": 40}).as_object().unwrap().clone(),
        timeout_seconds: 20,
    }
}

fn browser_result(pane: &Path) -> Option<Value> {
    let content = std::fs::read_to_string(pane.join(crate::browser_relay::CONTROL_RESULT_FILE)).ok()?;
    let body = content.strip_prefix("<!-- cs-seq: 1 -->\n").expect("the first cs-seq envelope");
    Some(serde_json::from_str(body).unwrap())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_browser_call_with_no_window_is_answered_unavailable_at_once() {
    let r = running("browser-alone").await;
    let pane = r.root.join("panes").join("t-1");
    r.engine.relay_browser_control("/ws", "t-1", &pane, browser_call("bc-3")).await;
    let answer = browser_result(&pane).expect("answered without waiting on a window");
    assert_eq!(answer["requestId"], "bc-3");
    assert_eq!(answer["status"], "unavailable");
    assert!(answer["message"].as_str().is_some_and(|m| m.contains("No CommandSlate window")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_browser_call_goes_to_a_threads_watcher_which_answers_it() {
    let r = running("browser-window").await;
    let (token, port) = (r.endpoint.token.clone(), r.endpoint.port);
    let mut s = tokio::task::spawn_blocking(move || {
        let mut s = dial(port);
        let mut reader = FrameReader::default();
        s.write_all(&hello(&token)).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "welcome");
        s.write_all(&control_frame(&json!({"type": "watchThreads", "id": 2}))).unwrap();
        assert_eq!(reply(&mut s, &mut reader)["type"], "ok");
        s
    })
    .await
    .unwrap();
    let pane = r.root.join("panes").join("t-1");
    r.engine.relay_browser_control("/ws", "t-1", &pane, browser_call("bc-4")).await;
    assert!(browser_result(&pane).is_none(), "the window answers it, not the engine");
    tokio::task::spawn_blocking(move || {
        let mut reader = FrameReader::default();
        let notice = reply(&mut s, &mut reader);
        assert_eq!(
            Value::Object(notice),
            json!({
                "type": "browserControl",
                "workspaceDir": "/ws",
                "threadId": "t-1",
                "request": {"requestId": "bc-4", "action": "snapshot", "params": {"maxItems": 40}, "timeoutSeconds": 20},
            })
        );
        // The answer reaches its handler, which refuses a workspace it does not know.
        let answer = json!({"type": "browserControlResult", "id": 3, "workspaceDir": "/nowhere", "threadId": "t-1", "result": {"requestId": "bc-4", "status": "ok"}});
        s.write_all(&control_frame(&answer)).unwrap();
        // A watcher is sent other notices too: the answer is the frame that carries the ask's id.
        let refused = loop {
            let got = reply(&mut s, &mut reader);
            if got.get("id") == Some(&json!(3)) {
                break got;
            }
        };
        assert_eq!(refused.get("code"), Some(&json!(ERROR_UNKNOWN_WORKSPACE)), "{refused:?}");
    })
    .await
    .unwrap();
}
