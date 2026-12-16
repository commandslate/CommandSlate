// Run lifetimes (runlife1) against real PTY runs: a thread's end stops and
// drops its runs, an idle agent run stops by itself while the operator's
// never does, and the agents' run tools reach the engine through the pane's
// `slatectl` channel, kept to their own thread.

use std::collections::HashMap;

use super::cli_serve::{Origin, Run};
use super::*;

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

/// A workspace with threads `t-run` (and its sub-thread `t-sub`) and
/// `t-other`; [idle_minutes] is the setting, None leaves it unset.
async fn board(name: &str, idle_minutes: Option<f64>, idle_shutdown: Duration) -> Board {
    let root = std::env::temp_dir().join(format!("cs-engine-runlife-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let ws = root.join("workspaces").join("board");
    for id in ["t-run", "t-sub", "t-other"] {
        std::fs::create_dir_all(ws.join("threads").join(id).join("panes").join(id)).unwrap();
    }
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board"}]).to_string());
    crate::threads::seed_threads(
        &ws,
        &json!([
            {"id": "t-run", "title": "Run"},
            {"id": "t-sub", "title": "Sub", "parentId": "t-run"},
            {"id": "t-other", "title": "Other"},
        ])
        .to_string(),
    );
    if let Some(minutes) = idle_minutes {
        std::fs::write(root.join("settings.json"), json!({"agentRunIdleMinutes": minutes}).to_string()).unwrap();
    }
    let engine = Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown });
    engine.start().await.unwrap();
    let given = ws.to_string_lossy().into_owned();
    Board { engine, root, ws, given }
}

impl Board {
    fn pane(&self, thread: &str) -> PathBuf {
        self.ws.join("threads").join(thread).join("panes").join(thread)
    }

    /// A run of [command] for [thread], an agent's when [by_agent].
    fn start(&self, thread: &str, name: &str, by_agent: bool, command: &str) -> Run {
        let origin =
            Origin { given: self.given.clone(), workspace: self.ws.clone(), thread_id: thread.into(), pane: by_agent.then(|| self.pane(thread)) };
        let dir = self.root.to_string_lossy().into_owned();
        self.engine.start_run(&origin, "shell", name, "exec", &dir, command).unwrap()
    }

    fn live(&self, run: &Run) -> bool {
        self.engine.run_live(&run.sid)
    }

    fn listed(&self, run: &Run) -> Option<Run> {
        self.engine.cli_runs.locked().iter().find(|r| r.sid == run.sid).cloned()
    }

    fn has_session(&self, run: &Run) -> bool {
        self.engine.state.locked().sessions.contains_key(&run.sid)
    }

    /// Waits up to [ms] for [done].
    async fn until(&self, ms: u64, done: impl Fn() -> bool) -> bool {
        for _ in 0..ms / 20 {
            if done() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        done()
    }
}

const LONG: &str = "sleep 600";

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn archiving_a_thread_stops_and_drops_its_runs_and_its_sub_threads() {
    let b = board("archive", Some(0.0), Duration::from_secs(600)).await;
    let agent = b.start("t-run", "web", true, LONG);
    let hand = b.start("t-run", "api", false, LONG);
    let sub = b.start("t-sub", "sub", true, LONG);
    let other = b.start("t-other", "other", true, LONG);
    assert!(b.live(&agent) && b.live(&hand) && b.live(&sub));

    let m = json!({"type": "archiveThread", "workspaceDir": b.given, "threadId": "t-run", "archived": true});
    b.engine.write_thread(0, "archiveThread", m.as_object().unwrap(), None).await;

    // Behind the reply.
    assert!(b.until(5000, || [&agent, &hand, &sub].iter().all(|r| b.listed(r).is_none())).await, "the archived thread's runs are still listed");
    for run in [&agent, &hand, &sub] {
        assert!(!b.live(run), "{} still runs", run.name);
        assert!(!b.has_session(run) && b.listed(run).is_none(), "{} is still listed", run.name);
    }
    assert!(b.live(&other), "another thread's run was stopped");
    assert_eq!(b.engine.runs_on(&b.given).len(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn keeping_an_attempt_stops_the_runs_of_the_attempts_it_sets_aside() {
    let b = board("keep-attempt", Some(0.0), Duration::from_secs(600)).await;
    crate::threads::seed_threads(
        &b.ws,
        &json!([
            {"id": "t-run", "title": "Task", "attemptGroup": "ag-1"},
            {"id": "t-sub", "title": "Sub", "parentId": "t-run"},
            {"id": "t-other", "title": "Task", "attemptGroup": "ag-1"},
        ])
        .to_string(),
    );
    let aside = b.start("t-run", "web", true, LONG);
    let sub = b.start("t-sub", "sub", true, LONG);
    let kept = b.start("t-other", "other", true, LONG);

    let m = json!({"type": "keepAttempt", "workspaceDir": b.given, "threadId": "t-other"});
    b.engine.write_thread(0, "keepAttempt", m.as_object().unwrap(), None).await;

    assert!(b.until(5000, || [&aside, &sub].iter().all(|r| b.listed(r).is_none())).await, "a set-aside attempt's runs are still listed");
    assert!(!b.live(&aside) && !b.live(&sub));
    assert!(b.live(&kept), "the kept attempt's run was stopped");
    let records = crate::threads::read_threads(&b.ws).unwrap();
    let by = |id: &str| records.iter().find(|r| r["id"] == id).unwrap().clone();
    assert!(by("t-run").get("archivedAt").is_some() && by("t-sub").get("archivedAt").is_some());
    assert!(by("t-other").get("archivedAt").is_none() && by("t-other").get("attemptGroup").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_a_thread_stops_and_drops_its_runs() {
    let b = board("delete", Some(0.0), Duration::from_secs(600)).await;
    let agent = b.start("t-run", "web", true, LONG);
    let hand = b.start("t-run", "api", false, LONG);
    let other = b.start("t-other", "other", false, LONG);

    let m = json!({"type": "deleteThread", "workspaceDir": b.given, "threadId": "t-run"});
    b.engine.delete_thread(0, m.as_object().unwrap(), None).await;

    for run in [&agent, &hand] {
        assert!(!b.live(run) && !b.has_session(run) && b.listed(run).is_none(), "{} survived", run.name);
    }
    assert!(b.live(&other));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_merged_thread_ends_its_runs_and_then_the_engine_idles_out() {
    let b = board("merge", Some(0.0), Duration::from_millis(300)).await;
    let agent = b.start("t-run", "web", true, LONG);
    let hand = b.start("t-run", "api", false, LONG);
    // The land path calls the same teardown with the landed threads.
    assert_eq!(b.engine.end_thread_runs(&b.ws, &["t-run".to_string()]).await, 2);
    assert!(b.listed(&agent).is_none() && b.listed(&hand).is_none());
    assert!(b.engine.state.locked().sessions.is_empty());
    let engine = b.engine.clone();
    assert!(b.until(3000, || engine.state.locked().shut_down).await, "the idle shutdown never fired once the runs were gone");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_idle_agent_run_stops_and_says_so() {
    // 0.005 min: 300 ms.
    let b = board("idle", Some(0.005), Duration::from_secs(600)).await;
    let run = b.start("t-run", "web", true, LONG);
    let row = b.engine.run_json(&run);
    assert!(row.get("idleStopsAt").and_then(Value::as_i64).is_some(), "no countdown: {row}");
    assert!(b.until(3000, || !b.live(&run)).await, "the idle run was never stopped");
    let kept = b.listed(&run).expect("the run is still known for its logs");
    assert_eq!(kept.idle_stopped, Some(300));
    // No window watches, so it is closed too and holds nothing up.
    assert!(b.until(2000, || !b.has_session(&run)).await);
    let row = b.engine.run_json(&kept);
    assert_eq!((row["stoppedBy"].as_str(), row["idleMinutes"].as_i64()), (Some("idle"), Some(1)));
    assert!(b.engine.run_state_text(&kept).starts_with("stopped after 1 min idle"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_agent_using_a_run_or_its_output_keeps_it_up() {
    // 0.01 min: 600 ms.
    let b = board("busy", Some(0.01), Duration::from_secs(600)).await;
    let used = b.start("t-run", "used", true, LONG);
    let chatty = b.start("t-run", "chatty", true, "while true; do echo tick; sleep 0.1; done");
    for _ in 0..8 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        b.engine.touch_run(&used.sid);
    }
    assert!(b.live(&used), "a run the agent kept using was stopped");
    assert!(b.live(&chatty), "a run that kept printing was stopped");
    assert!(b.until(3000, || !b.live(&used)).await, "the run was never stopped once left alone");
    assert!(b.live(&chatty));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_operators_runs_and_a_zero_setting_never_time_out() {
    let b = board("never", Some(0.005), Duration::from_secs(600)).await;
    let hand = b.start("t-run", "hand", false, LONG);
    assert!(b.engine.run_json(&hand).get("idleStopsAt").is_none());
    let off = board("never-off", Some(0.0), Duration::from_secs(600)).await;
    let agent = off.start("t-run", "agent", true, LONG);
    assert!(off.engine.run_json(&agent).get("idleStopsAt").is_none());
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(b.live(&hand), "a hand-started run timed out");
    assert!(off.live(&agent), "a run timed out with the setting at 0");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_the_agent_waits_on_is_never_idle() {
    let b = board("wait", Some(0.005), Duration::from_secs(600)).await;
    let run = b.start("t-run", "build", true, LONG);
    let waiting = b.engine.waiting_on(&run.sid);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert!(b.live(&run), "a run with a wait on it was stopped as idle");
    drop(waiting);
    assert!(b.until(3000, || !b.live(&run)).await, "the run was never stopped once the wait ended");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turning_the_limit_on_gives_a_quiet_run_its_whole_countdown() {
    let b = board("turn-on", Some(0.0), Duration::from_secs(600)).await;
    let run = b.start("t-run", "web", true, LONG);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    // 0.02 min: 1.2 s, less than the run has been quiet.
    std::fs::write(b.root.join("settings.json"), json!({"agentRunIdleMinutes": 0.02}).to_string()).unwrap();
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(b.live(&run), "the run was stopped the moment the limit came on");
    assert!(b.until(4000, || !b.live(&run)).await);
}

/// [command] filed in the `t-run` chat's `slatectl` channel as [ask]s it,
/// with the engine sweeping the chat's pane meanwhile as its chat loop does.
async fn through_pane<T: Send + 'static>(b: &Board, ask: impl FnOnce() -> T + Send + 'static) -> T {
    let asked = tokio::task::spawn_blocking(ask);
    let target = ChatTarget { thread_id: "t-run".into(), thread_dir: b.ws.join("threads").join("t-run"), provider: "claude".into() };
    while !asked.is_finished() {
        b.engine.serve_cli(&b.given, &b.ws, &target).await;
        tokio::time::sleep(Duration::from_millis(30)).await;
    }
    asked.await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn slatectl_run_stop_never_reaches_another_threads_run_of_the_same_name() {
    let b = board("same-name", Some(0.0), Duration::from_secs(600)).await;
    let mine = b.start("t-run", "web", true, "true");
    assert!(b.until(3000, || !b.live(&mine)).await);
    let theirs = b.start("t-other", "web", true, LONG);
    let (root, pane, cwd) = (b.root.clone(), b.pane("t-run").to_string_lossy().into_owned(), b.root.to_string_lossy().into_owned());
    let args = json!({"session": "web"}).as_object().cloned().unwrap();
    let (status, text, _) = through_pane(&b, move || crate::slatectl::ask(&root, &pane, "run.stop", args, &cwd, 20_000)).await;
    assert_eq!((status, text.as_str()), ("ok", "web:exec was not running."));
    assert!(b.live(&theirs), "another thread's run was stopped");
}

/// [tool] called as the `t-run` chat's MCP server would.
async fn call_tool(b: &Board, tool: &str, args: Value) -> (bool, Value) {
    let env: HashMap<String, String> = [
        ("COMMANDSLATE_DATA_DIR".to_string(), b.root.to_string_lossy().into_owned()),
        (crate::slatectl_catalog::PANE_DIR_ENV.to_string(), b.pane("t-run").to_string_lossy().into_owned()),
        ("WORKSPACE_PANE_ID".to_string(), "t-run".to_string()),
    ]
    .into();
    let cwd = b.root.to_string_lossy().into_owned();
    let (name, args) = (tool.to_string(), args.as_object().cloned().unwrap_or_default());
    let reply = through_pane(b, move || {
        let ctx = crate::mcp_server::context::Ctx::new(env, cwd);
        crate::mcp_server::tools::call(&ctx, &name, &args).into_reply()
    })
    .await
    .unwrap();
    let text = reply["content"][0]["text"].as_str().unwrap().to_string();
    (reply["isError"] == json!(false), serde_json::from_str(&text).unwrap_or(json!({"raw": text})))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_run_stops_its_own_threads_runs_and_refuses_anothers() {
    let b = board("tool", Some(0.0), Duration::from_secs(600)).await;
    // The operator asked for it; the agent may still take it down.
    let asked_for = b.start("t-run", "web", false, LONG);
    let other = b.start("t-other", "theirs", true, LONG);

    let (ok, listing) = call_tool(&b, "list_runs", json!({})).await;
    assert!(ok, "{listing}");
    let sessions = listing["data"]["sessions"].as_array().unwrap();
    assert_eq!(sessions.len(), 1, "another thread's run was listed: {listing}");
    assert_eq!(sessions[0]["name"], "web");
    assert!(sessions[0]["memoryBytes"].as_u64().is_some_and(|m| m > 0), "no memory: {listing}");
    assert!(listing["data"]["machine"]["availableBytes"].as_u64().is_some_and(|m| m > 0));
    assert!(listing["summary"].as_str().unwrap().contains("available of"));

    let (ok, refused) = call_tool(&b, "stop_run", json!({"session": "theirs"})).await;
    assert!(!ok && refused["status"] == "invalid", "{refused}");
    assert!(refused["summary"].as_str().unwrap().contains("belongs to another thread"));
    assert!(b.live(&other));

    let (ok, stopped) = call_tool(&b, "stop_run", json!({"session": "web"})).await;
    assert!(ok, "{stopped}");
    assert_eq!(stopped["summary"], "Stopped web:exec.");
    assert!(!b.live(&asked_for));
}

#[test]
fn the_run_tools_are_listed_to_agents() {
    let ctx = crate::mcp_server::context::Ctx::new(HashMap::new(), std::env::temp_dir().to_string_lossy().into_owned());
    let names: Vec<String> = crate::mcp_server::tools::list(&ctx).iter().filter_map(|t| t["name"].as_str().map(String::from)).collect();
    assert!(names.contains(&"list_runs".to_string()) && names.contains(&"stop_run".to_string()), "{names:?}");
}
