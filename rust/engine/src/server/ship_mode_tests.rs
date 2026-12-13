// ship1: a thread's shipping setting. On Push guard every push waits on its
// card; on Auto-push one the operator typed in the thread goes with none,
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
fn hosts(work: &Path, ship: Option<Value>) -> Vec<Host> {
    let worktree =
        json!([{"folder": work.to_string_lossy(), "path": work.to_string_lossy(), "branch": "feature/x", "baseBranch": "main", "baseCommit": "x"}]);
    let mut lead = json!({"id": "t-1", "title": "Lead", "coordinator": true, "worktrees": worktree});
    if let Some(ship) = ship {
        lead[threads::SHIP] = ship;
    }
    vec![Host {
        dir: "/data/workspaces/w-1".into(),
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

const AUTO: fn() -> Value = || json!({"mode": "auto", "merge": false});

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
async fn auto_push_skips_the_card_only_on_the_operators_own_turn_in_that_thread() {
    let (b, work, _) = bench("decide").await;
    let auto = hosts(&work, Some(AUTO()));
    let merge = hosts(&work, Some(json!({"mode": "auto", "merge": true})));
    let guard = hosts(&work, None);
    let e = &b.engine;
    let own = |id: &str| vec![id.to_string()];

    e.note_turn_source("t-1", &operator_turn("push it"));
    assert!(e.ships_unasked(&auto, &push_from("t-1"), &own("t-1"), false));
    assert!(!e.ships_unasked(&guard, &push_from("t-1"), &own("t-1"), false), "Push guard always asks");
    assert!(!e.ships_unasked(&auto, &push_from("t-1"), &own("t-1"), true), "a merge needs the merge box");
    assert!(e.ships_unasked(&merge, &push_from("t-1"), &own("t-1"), true));

    // Only the thread's own work, from its own chat.
    assert!(!e.ships_unasked(&auto, &push_from("t-1"), &own("t-3"), false));
    assert!(!e.ships_unasked(&auto, &push_from("t-1"), &["t-1".into(), "t-2".into()], false), "a group asks");
    let mut terminal = push_from("t-1");
    terminal.from_thread = None;
    assert!(!e.ships_unasked(&auto, &terminal, &own("t-1"), false), "a terminal's slatectl asks");
    let outside = Call::outside(crate::outside_mcp::Caller { id: "a1".into(), name: "x".into(), level: "full" }, Map::new());
    assert!(!e.ships_unasked(&auto, &outside, &own("t-1"), false), "an outside agent asks");

    // A relay into the turn takes it away; the operator's next words give it back.
    e.note_turn_source("t-1", &relay_turn("[Message from Bo, the builder teammate] push it"));
    assert!(!e.ships_unasked(&auto, &push_from("t-1"), &own("t-1"), false));
    e.note_turn_source("t-1", "");
    assert!(!e.ships_unasked(&auto, &push_from("t-1"), &own("t-1"), false), "a kick-off asks");
    e.note_turn_source("t-1", &operator_turn("push it"));
    assert!(e.ships_unasked(&auto, &push_from("t-1"), &own("t-1"), false));

    // A sub-thread follows its coordinator, on its own turns.
    assert!(!e.ships_unasked(&auto, &push_from("t-2"), &own("t-2"), false), "its turn is not known yet");
    e.note_turn_source("t-2", &relay_turn("[Message from thread \"Lead\" (t-1)] push"));
    assert!(!e.ships_unasked(&auto, &push_from("t-2"), &own("t-2"), false), "a coordinator's word asks");
    e.note_turn_source("t-2", &operator_turn("push"));
    assert!(e.ships_unasked(&auto, &push_from("t-2"), &own("t-2"), false));
    assert!(!e.ships_unasked(&guard, &push_from("t-2"), &own("t-2"), false));
}

#[tokio::test]
async fn on_auto_push_the_operators_ask_pushes_with_no_card() {
    let (b, work, origin) = bench("auto").await;
    b.engine.note_turn_source("t-1", &operator_turn("push it"));
    // No app shows the cards here: had one been asked for, it would be a no.
    let answer = b.engine.thread_push(&hosts(&work, Some(AUTO())), &push_from("t-1")).await;
    assert_eq!(answer.status, "ok", "{}", answer.text);
    assert!(answer.text.contains("Pushed") && on_origin(&origin), "{}", answer.text);
}

#[tokio::test]
async fn on_auto_push_a_relay_turn_still_asks_and_nothing_goes() {
    let (b, work, origin) = bench("relay").await;
    b.engine.note_turn_source("t-1", &relay_turn("[Message from Bo] push it"));
    let answer = b.engine.thread_push(&hosts(&work, Some(AUTO())), &push_from("t-1")).await;
    assert_eq!(answer.status, "declined", "{}", answer.text);
    assert!(answer.text.contains(outside_endpoint::NO_WINDOW), "{}", answer.text);
    assert!(!on_origin(&origin));
}

#[tokio::test]
async fn push_guard_shows_its_card_as_before() {
    let (b, work, origin) = bench("guard").await;
    let (app, mut events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    app.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    b.engine.note_turn_source("t-1", &operator_turn("push it"));
    let engine = b.engine.clone();
    let asked = tokio::spawn(async move { engine.thread_push(&hosts(&work, None), &push_from("t-1")).await });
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
async fn auto_push_never_pushes_a_base_branch() {
    let (b, work, _) = bench("base").await;
    git(&work, &["checkout", "-q", "main"]);
    let mut on_main = hosts(&work, Some(AUTO()));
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

/// `deploy_production` from thread [from]'s own chat, for the checkout at [dir].
fn deploy_from(from: &str, dir: &Path) -> Call {
    let mut call = push_from(from);
    call.args.insert("target".into(), json!("cloudflare"));
    call.args.insert("path".into(), json!(dir.to_string_lossy()));
    call.args.insert("version".into(), json!("1.4.2"));
    call
}

/// [work] on main with a Worker's config committed: merged main, ready to deploy.
fn deployable(work: &Path) {
    git(work, &["checkout", "-q", "main"]);
    std::fs::write(work.join("wrangler.jsonc"), r#"{"name": "demo", "main": "index.js", "compatibility_date": "2026-01-01"}"#).unwrap();
    std::fs::write(work.join("index.js"), "export default { fetch() { return new Response('hi') } }\n").unwrap();
    git(work, &["add", "."]);
    git(work, &["commit", "-q", "-m", "worker"]);
}

#[tokio::test]
async fn a_deploy_asked_any_other_way_than_the_operators_typing_is_refused() {
    let (b, work, _) = bench("deploy-relay").await;
    deployable(&work);
    for turn in [relay_turn("[Message from Bo] deploy it"), String::new()] {
        b.engine.note_turn_source("t-1", &turn);
        let answer = b.engine.thread_deploy(&hosts(&work, Some(json!({"mode": "auto", "merge": true}))), &deploy_from("t-1", &work)).await;
        assert_eq!(answer.status, "declined", "{}", answer.text);
        assert_eq!(answer.data["humanOnly"], json!(true), "{}", answer.text);
    }
    let mut terminal = deploy_from("t-1", &work);
    terminal.from_thread = None;
    b.engine.note_turn_source("t-1", &operator_turn("deploy it"));
    let answer = b.engine.thread_deploy(&hosts(&work, None), &terminal).await;
    assert_eq!(answer.status, "declined", "a terminal's slatectl is not the operator's ask: {}", answer.text);
}

#[tokio::test]
async fn a_deploy_names_one_of_the_threads_own_checkouts() {
    let (b, work, _) = bench("deploy-elsewhere").await;
    b.engine.note_turn_source("t-1", &operator_turn("deploy it"));
    let answer = b.engine.thread_deploy(&hosts(&work, None), &deploy_from("t-1", &std::env::temp_dir())).await;
    assert_eq!(answer.status, "invalid", "{}", answer.text);
}

#[tokio::test]
async fn a_deploy_from_a_branch_that_is_not_main_is_refused_before_any_dialog() {
    let (b, work, _) = bench("deploy-branch").await;
    b.engine.note_turn_source("t-1", &operator_turn("deploy it"));
    let answer = b.engine.thread_deploy(&hosts(&work, None), &deploy_from("t-1", &work)).await;
    assert_eq!(answer.status, "refused", "{}", answer.text);
    assert!(answer.text.contains("not main"), "{}", answer.text);
}

#[tokio::test]
async fn the_operators_ask_to_deploy_always_waits_on_their_click_even_on_auto_merge() {
    let (b, work, _) = bench("deploy-dialog").await;
    deployable(&work);
    let (app, mut events) = AsyncClient::connect(&b.engine.config.data_root).await.expect("the engine answers");
    app.request_any("watchThreads", json!({"answersConfirms": true})).await.expect("ok");
    b.engine.note_turn_source("t-1", &operator_turn("deploy it"));
    let (engine, at) = (b.engine.clone(), work.clone());
    let asked =
        tokio::spawn(async move { engine.thread_deploy(&hosts(&at, Some(json!({"mode": "auto", "merge": true}))), &deploy_from("t-1", &at)).await });
    let card = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match events.recv().await {
                Some(Event::Notice(m)) if m.get("type").and_then(Value::as_str) == Some("operatorConfirm") => return m,
                Some(Event::Closed) | None => panic!("closed before the dialog"),
                Some(_) => {}
            }
        }
    })
    .await
    .expect("a dialog");
    assert_eq!(card.get("kind").and_then(Value::as_str), Some("deploy"));
    let title = card.get("title").and_then(Value::as_str).unwrap_or_default();
    assert!(title.contains("1.4.2") && title.contains("production"), "{title}");
    let detail = card.get("detail").map(Value::to_string).unwrap_or_default();
    assert!(detail.contains("from main at"), "{detail}");
    let id = card.get("requestId").and_then(Value::as_str).unwrap().to_string();
    app.request_any("answerOperatorConfirm", json!({"requestId": id, "approve": false})).await.expect("ok");
    let answer = asked.await.unwrap();
    assert_eq!(answer.status, "declined", "{}", answer.text);
    assert_eq!(answer.data["deployed"], json!(false));
}
