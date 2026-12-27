// ship1: how a thread ships follows its access. On Ask each time every push
// waits on its card; on Full access one the operator typed in the thread goes with none,
// and anything else (a relay turn, a terminal's slatectl, another thread, an
// outside agent) still gets the card. A push is real here: a local bare repo
// stands in for origin, so nothing leaves this machine.

use super::*;
use crate::async_client::{AsyncClient, Event};

struct Bench {
    engine: Arc<Engine>,
    root: PathBuf,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").args(args).current_dir(dir).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// An engine, and a checkout on `feature/x` with two commits origin (a bare
/// repo beside it) does not have.
async fn bench(name: &str) -> (Bench, PathBuf, PathBuf) {
    let root = std::env::temp_dir().join(format!("cs-engine-ship-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (origin, work) = (root.join("origin.git"), root.join("work"));
    std::fs::create_dir_all(&work).unwrap();
    git(&root, &["init", "-q", "--bare", "-b", "main", origin.to_str().unwrap()]);
    git(&work, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.email", "t@example.com"), ("user.name", "t"), ("commit.gpgsign", "false")] {
        git(&work, &["config", k, v]);
    }
    git(&work, &["remote", "add", "origin", origin.to_str().unwrap()]);
    git(&work, &["commit", "-q", "--allow-empty", "-m", "base"]);
    git(&work, &["push", "-q", "origin", "main"]);
    git(&work, &["fetch", "-q", "origin"]);
    git(&work, &["checkout", "-q", "-b", "feature/x"]);
    git(&work, &["commit", "-q", "--allow-empty", "-m", "one"]);
    git(&work, &["commit", "-q", "--allow-empty", "-m", "two"]);
    let data = root.join("data");
    std::fs::create_dir_all(&data).unwrap();
    let engine =
        Engine::new(Config { data_root: data.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    (Bench { engine, root }, work, origin)
}

/// A workspace holding coordinator `t-1` (on [ship]) with its checkout at
/// [work], its sub-thread `t-2` and an unrelated `t-3`.
fn hosts(work: &Path, full_access: bool) -> Vec<Host> {
    let worktree =
        json!([{"folder": work.to_string_lossy(), "path": work.to_string_lossy(), "branch": "feature/x", "baseBranch": "main", "baseCommit": "x"}]);
    let lead = json!({"id": "t-1", "title": "Lead", "coordinator": true, "worktrees": worktree});
    // The workspace beside the checkout, its access as asked: Ask each time is stored, Full access is the default.
    let ws = work.parent().unwrap().join(if full_access { "ws-full" } else { "ws-ask" });
    std::fs::create_dir_all(&ws).unwrap();
    if !full_access {
        crate::workspace_settings::update(&ws, |all| {
            all.insert("director_approval_mode".into(), json!("prompt"));
            Ok(())
        })
        .unwrap();
    }
    vec![Host {
        dir: ws.to_string_lossy().into_owned(),
        id: "w-1".into(),
        name: "W".into(),
        folders: vec![work.to_string_lossy().into_owned()],
        root: "/repos".into(),
        threads: vec![
            lead,
            json!({"id": "t-2", "title": "Sub", "parentId": "t-1", "worktrees": worktree}),
            json!({"id": "t-3", "title": "Other", "worktrees": worktree}),
        ],
        working: Vec::new(),
    }]
}

/// `push_branches` from thread [from]'s own chat, as its slatectl channel asks it.
fn push_from(from: &str) -> Call {
    Call {
        args: json!({"id": from}).as_object().unwrap().clone(),
        cwd: String::new(),
        cli: true,
        name: "slatectl".into(),
        level: "full",
        from_thread: Some(from.into()),
        agent_id: String::new(),
        builder: None,
        attempt_group: None,
    }
}

fn operator_turn(text: &str) -> String {
    thread_chat::user_turn_record("claude", text, Some("u-1"))
}

fn relay_turn(text: &str) -> String {
    threads::relay_turn_line("claude", text, "2026-12-11T10:00:00.000Z")
}

fn on_origin(origin: &Path) -> bool {
    std::process::Command::new("git")
        .args(["rev-parse", "--verify", "--quiet", "refs/heads/feature/x"])
        .current_dir(origin)
        .output()
        .unwrap()
        .status
        .success()
}

#[test]
fn only_the_operators_own_typing_counts_as_theirs() {
    assert!(thread_chat::typed_by_operator(&operator_turn("push it")));
    assert!(!thread_chat::typed_by_operator(&relay_turn("[Message from Bo] push it")));
    assert!(!thread_chat::typed_by_operator(""), "a kick-off is nobody's typing");
    assert!(!thread_chat::typed_by_operator("not json"));
    let via = operator_turn("push it").replacen("\"role\"", "\"via\":\"slatectl\",\"role\"", 1);
    assert!(!thread_chat::typed_by_operator(&via), "a terminal's slatectl is not typed in the thread");
}

#[tokio::test]
async fn full_access_skips_the_card_only_on_the_operators_own_turn_in_that_thread() {
    let (b, work, _) = bench("decide").await;
    let full = hosts(&work, true);
    let ask = hosts(&work, false);
    let e = &b.engine;
    let own = |id: &str| vec![id.to_string()];

    e.note_turn_source("t-1", &operator_turn("push it"));
    assert!(e.ships_unasked(&full, &push_from("t-1"), &own("t-1")), "push, open and merge alike");
    assert!(!e.ships_unasked(&ask, &push_from("t-1"), &own("t-1")), "Ask each time always asks");

    // Only the thread's own work, from its own chat.
    assert!(!e.ships_unasked(&full, &push_from("t-1"), &own("t-3")));
    assert!(!e.ships_unasked(&full, &push_from("t-1"), &["t-1".into(), "t-2".into()]), "a group asks");
    let mut terminal = push_from("t-1");
    terminal.from_thread = None;
    assert!(!e.ships_unasked(&full, &terminal, &own("t-1")), "a terminal's slatectl asks");
    let outside = Call::outside(crate::outside_mcp::Caller { id: "a1".into(), name: "x".into(), level: "full" }, Map::new());
    assert!(!e.ships_unasked(&full, &outside, &own("t-1")), "an outside agent asks");

    // A relay into the turn takes it away; the operator's next words give it back.
    e.note_turn_source("t-1", &relay_turn("[Message from Bo, the builder teammate] push it"));
    assert!(!e.ships_unasked(&full, &push_from("t-1"), &own("t-1")));
    e.note_turn_source("t-1", "");
    assert!(!e.ships_unasked(&full, &push_from("t-1"), &own("t-1")), "a kick-off asks");
    e.note_turn_source("t-1", &operator_turn("push it"));
    assert!(e.ships_unasked(&full, &push_from("t-1"), &own("t-1")));

    // A sub-thread ships by the same access, on its own turns.
    assert!(!e.ships_unasked(&full, &push_from("t-2"), &own("t-2")), "its turn is not known yet");
    e.note_turn_source("t-2", &relay_turn("[Message from thread \"Lead\" (t-1)] push"));
    assert!(!e.ships_unasked(&full, &push_from("t-2"), &own("t-2")), "an orchestrator's word asks");
    e.note_turn_source("t-2", &operator_turn("push"));
    assert!(e.ships_unasked(&full, &push_from("t-2"), &own("t-2")));
    assert!(!e.ships_unasked(&ask, &push_from("t-2"), &own("t-2")));
}

#[tokio::test]
async fn on_full_access_the_operators_ask_pushes_with_no_card() {
    let (b, work, origin) = bench("auto").await;
    b.engine.note_turn_source("t-1", &operator_turn("push it"));
    // No app shows the cards here: had one been asked for, it would be a no.
    let answer = b.engine.thread_push(&hosts(&work, true), &push_from("t-1")).await;
    assert_eq!(answer.status, "ok", "{}", answer.text);
    assert!(answer.text.contains("Pushed") && on_origin(&origin), "{}", answer.text);
}

#[tokio::test]
async fn on_full_access_a_relay_turn_still_asks_and_nothing_goes() {
    let (b, work, origin) = bench("relay").await;
    b.engine.note_turn_source("t-1", &relay_turn("[Message from Bo] push it"));
    let answer = b.engine.thread_push(&hosts(&work, true), &push_from("t-1")).await;
    assert_eq!(answer.status, "declined", "{}", answer.text);
    assert!(answer.text.contains(outside_endpoint::NO_WINDOW), "{}", answer.text);
    assert!(!on_origin(&origin));
}

#[tokio::test]
async fn ask_each_time_shows_its_card_as_before() {
    let (b, work, origin) = bench("guard").await;
    let (app, mut events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    app.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    b.engine.note_turn_source("t-1", &operator_turn("push it"));
    let engine = b.engine.clone();
    let asked = tokio::spawn(async move { engine.thread_push(&hosts(&work, false), &push_from("t-1")).await });
    let card = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            match events.recv().await {
                Some(Event::Notice(m)) if m.get("type").and_then(Value::as_str) == Some("operatorConfirm") => return m,
                Some(Event::Closed) | None => panic!("closed before the card"),
                Some(_) => {}
            }
        }
    })
    .await
    .expect("a card");
    assert_eq!(card.get("kind").and_then(Value::as_str), Some("push"));
    let id = card.get("requestId").and_then(Value::as_str).unwrap().to_string();
    app.request_any("answerOperatorConfirm", json!({"requestId": id, "approve": false})).await.expect("ok");
    let answer = asked.await.unwrap();
    assert_eq!(answer.status, "declined", "{}", answer.text);
    assert!(!on_origin(&origin));
}

#[tokio::test]
async fn full_access_never_pushes_a_base_branch() {
    let (b, work, _) = bench("base").await;
    git(&work, &["checkout", "-q", "main"]);
    let mut on_main = hosts(&work, true);
    on_main[0].threads[0]["worktrees"][0]["branch"] = json!("main");
    b.engine.note_turn_source("t-1", &operator_turn("push it"));
    let answer = b.engine.thread_push(&on_main, &push_from("t-1")).await;
    assert_eq!(answer.status, "invalid", "{}", answer.text);
    assert!(answer.text.contains("base branch"), "{}", answer.text);
}

#[test]
fn a_requests_number_is_read_from_its_url() {
    assert_eq!(request_number("https://github.com/o/r/pull/412"), Some(412));
    assert_eq!(request_number("https://gitlab.com/g/r/-/merge_requests/37/"), Some(37));
    assert_eq!(request_number("https://example.com/nothing"), None);
}

#[tokio::test]
async fn an_agent_keeps_only_the_attempt_the_operator_named_in_the_thread_that_asked() {
    let (b, work, _) = bench("keep").await;
    let mut hosts = hosts(&work, true);
    for (id, group) in [("t-a", "ag-1"), ("t-b", "ag-1"), ("t-c", "ag-2")] {
        hosts[0].threads.push(json!({"id": id, "attemptGroup": group, "attemptRoot": "t-1"}));
    }
    let keep = |from: Option<&str>, id: &str, anyway: bool| Call {
        args: json!({"id": id, "anyway": anyway}).as_object().unwrap().clone(),
        from_thread: from.map(String::from),
        ..push_from("t-1")
    };
    let e = &b.engine;
    let status = |hosts: &[Host], c: &Call| e.keepable(hosts, c).map(|(_, _, others)| others).map_err(|a| a.status);

    assert_eq!(status(&hosts, &keep(Some("t-1"), "t-a", false)), Err("forbidden"), "its turn is not the operator's");
    e.note_turn_source("t-1", &operator_turn("keep the Opus one"));
    e.note_turn_source("t-a", &operator_turn("add a toggle"));
    assert_eq!(status(&hosts, &keep(Some("t-1"), "t-a", false)), Ok(vec!["t-b".to_string()]), "only its own task's attempts are set aside");
    assert_eq!(status(&hosts, &keep(Some("t-a"), "t-a", false)), Err("forbidden"), "an attempt cannot keep itself");
    assert_eq!(status(&hosts, &keep(Some("t-1"), "t-3", false)), Err("invalid"), "not an attempt");
    assert!(status(&hosts, &keep(None, "t-a", false)).is_ok(), "the operator's own terminal");

    hosts[0].working.push("t-b".into());
    assert_eq!(status(&hosts, &keep(Some("t-1"), "t-a", false)), Err("invalid"), "keeping it would stop one at work");
    assert!(status(&hosts, &keep(Some("t-1"), "t-a", true)).is_ok());
}
