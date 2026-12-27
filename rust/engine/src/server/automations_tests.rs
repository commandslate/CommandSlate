// Automations on a running engine: the Home requests, what the tick finds
// due and how it settles a run, with a stand-in teammate that answers by
// writing its transcript as its CLI would. No agent is launched.

use super::*;
use crate::async_client::AsyncClient;
use crate::team_automations::{self as auto, HomeState};

const MATE: &str = "m-ops";

struct Bench {
    engine: Arc<Engine>,
    root: PathBuf,
    ws: PathBuf,
    given: String,
    client: AsyncClient,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

async fn bench(name: &str, automations: Value) -> Bench {
    let root = std::env::temp_dir().join(format!("cs-engine-auto-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let folder = root.join("src").join("app");
    std::fs::create_dir_all(&folder).unwrap();
    let folder_dir = folder.to_string_lossy().into_owned();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board", "folders": [folder_dir]}]).to_string());
    let ws = root.join("workspaces").join("board");
    std::fs::create_dir_all(ws.join("chat")).unwrap();
    let mate = json!({"id": MATE, "name": "Ops", "intent": "Keeps things tidy", "providerId": "claude", "folders": [folder_dir], "automations": automations});
    std::fs::write(ws.join("team.json"), json!([mate]).to_string()).unwrap();
    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    let (client, _events) = AsyncClient::connect(&engine.config.data_root).await.expect("the engine answers");
    let given = ws.to_string_lossy().into_owned();
    Bench { engine, root, ws, given, client }
}

impl Bench {
    /// As hostOutsideAgents records a window with the workspace open.
    fn open_window(&self) {
        let mut st = self.engine.state.locked();
        for conn in st.conns.values_mut() {
            conn.hosts_outside = true;
            conn.outside_open = vec![self.given.clone()];
        }
        drop(st);
        self.engine.keep_automation_spaces(&[self.given.clone()]);
    }

    fn close_window(&self) {
        for conn in self.engine.state.locked().conns.values_mut() {
            conn.hosts_outside = false;
            conn.outside_open = Vec::new();
        }
    }

    fn due(&self) -> Vec<super::automations::DueRun> {
        self.engine.automations_due(&self.engine.automation_spaces())
    }

    /// The daily automation last ran two days ago.
    fn missed_two_days(&self) {
        let two_days = chrono::Utc::now().timestamp_millis() - 2 * 24 * 3_600_000;
        let key = crate::protocol::dart_json(&daily()[0]["when"]);
        auto::update(&self.ws, MATE, |s| s.set_progress("tidy", json!({"key": key, "fromMs": two_days}).as_object().cloned().unwrap())).unwrap();
    }

    async fn ask(&self, kind: &str, more: Value) -> Map<String, Value> {
        let mut fields = json!({"workspaceDir": self.given, "teammateId": MATE});
        for (k, v) in more.as_object().cloned().unwrap_or_default() {
            fields[k] = v;
        }
        self.client.request_any(kind, fields).await.expect("an answer")
    }

    /// The stand-in's turn: [asked] then its [reply] and the turn's end.
    fn answer(&self, asked: &str, reply: &str) {
        let mate = team::read_team(&self.ws).unwrap().remove(0);
        let target = team::chat_target(&self.ws, &mate);
        let lines = [
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "turn", "role": "user", "text": asked}),
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "raw", "sid": "s", "seq": 1,
                "line": json!({"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}}).to_string()}),
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "raw", "sid": "s", "seq": 2,
                "line": json!({"type": "result", "subtype": "success", "is_error": false, "result": ""}).to_string()}),
        ];
        if let Some(parent) = target.transcript().parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        let mut text = std::fs::read_to_string(target.transcript()).unwrap_or_default();
        for l in lines {
            text.push_str(&l.to_string());
            text.push('\n');
        }
        std::fs::write(target.transcript(), text).unwrap();
    }
}

fn daily() -> Value {
    json!([{"id": "tidy", "name": "Tidy", "prompt": "Tidy the backlog.", "when": {"every": "daily", "at": "09:00"}}])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_home_reads_and_pauses_and_refuses_an_unknown_run() {
    let b = bench("home", daily()).await;
    let home = b.ask("teammateHome", json!({})).await;
    assert_eq!(home["type"], "teammateHome", "{home:?}");
    assert_eq!(home["automations"][0]["id"], "tidy");
    assert!(home["automations"][0]["nextMs"].as_i64().is_some(), "{home:?}");

    let paused = b.ask("setTeammateAutomation", json!({"automationId": "tidy", "paused": true})).await;
    assert_eq!(paused["automations"][0]["paused"], true, "{paused:?}");
    assert!(paused["automations"][0].get("nextMs").is_none());
    let record = crate::team_store::record(&b.ws, MATE).unwrap();
    assert_eq!(record["automations"][0]["paused"], true, "kept in team.json");

    let unknown = b.ask("runTeammateAutomation", json!({"automationId": "nope"})).await;
    assert_eq!(unknown["type"], "error", "{unknown:?}");
    let nobody = b.client.request_any("teammateHome", json!({"workspaceDir": b.given, "teammateId": "m-none"})).await.unwrap();
    assert_eq!(nobody["type"], "error");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_memory_requests_are_answered() {
    let b = bench("memory", json!([])).await;
    let within = |kind: &'static str, more: Value| {
        let b = &b;
        async move { tokio::time::timeout(Duration::from_secs(10), b.ask(kind, more)).await.unwrap_or_else(|_| panic!("no answer to {kind}")) }
    };
    let read = within("teammateMemory", json!({})).await;
    assert_eq!(read["type"], "teammateMemory", "{read:?}");
    let saved = within("saveTeammateMemory", json!({"file": "memory", "text": "The deploy key lives in 1Password."})).await;
    assert_eq!(saved["type"], "teammateMemory", "{saved:?}");
    assert_eq!(saved["memory"], "The deploy key lives in 1Password.");
    let again = within("saveTeammateMemory", json!({"file": "memory", "text": "Deploys go out on Tuesdays."})).await;
    assert_eq!(again["canUndoMemory"], true, "{again:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_team_order_request_is_answered() {
    let b = bench("order", json!([])).await;
    let ok = tokio::time::timeout(Duration::from_secs(10), b.ask("orderTeam", json!({"teammateIds": [MATE, "m-gone"]}))).await.expect("an answer");
    assert_eq!(ok["type"], "ok", "{ok:?}");
    let bad = b.ask("orderTeam", json!({})).await;
    assert_eq!(bad["type"], "error", "{bad:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_tick_runs_with_the_window_closed_and_settles_the_reply() {
    let b = bench("tick", daily()).await;
    b.missed_two_days();
    assert!(b.due().is_empty(), "a workspace never opened here stays quiet");
    assert!(!b.engine.automations_waiting());

    b.open_window();
    b.close_window();
    assert!(b.engine.outside_open().is_empty());
    let due = b.due();
    assert_eq!(due.len(), 1);
    assert!(due[0].fire.late, "caught up");
    assert!(due[0].fire.skipped >= 1, "the slots missed collapse into one run");

    // The engine stays up for it, unless agents are to stop with the app.
    assert!(b.engine.automations_waiting());
    std::fs::write(b.root.join("settings.json"), json!({"sessionDaemon": false}).to_string()).unwrap();
    assert!(!b.engine.automations_waiting());
    std::fs::write(b.root.join("settings.json"), "{}").unwrap();

    // A run in flight, then the stand-in's reply: settled with its words.
    let started = chrono::Utc::now().timestamp_millis() - 60_000;
    auto::update(&b.ws, MATE, |s| {
        s.push_run(
            json!({"id": "run-1", "automationId": "tidy", "name": "Tidy", "trigger": "daily at 09:00", "startedMs": started, "status": "running"}),
        )
    })
    .unwrap();
    b.answer(&auto::turn_text("Tidy", "daily at 09:00", "Tidy the backlog.", "", true), "Closed three stale issues.");
    b.due();
    let runs = HomeState::read(&b.ws, MATE).runs();
    assert_eq!(runs[0]["status"], "done", "{runs:?}");
    assert_eq!(runs[0]["result"], "Closed three stale issues.");

    // Paused, the tick leaves it.
    crate::team_automations::set_paused(&b.ws, MATE, "tidy", true).unwrap();
    assert!(b.due().is_empty());
    assert!(!b.engine.automations_waiting());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_run_is_claimed_once_and_one_cut_short_frees_its_schedule() {
    let b = bench("claim", daily()).await;
    b.open_window();
    b.missed_two_days();
    // The engine stopped between claiming the slot and sending its turn; the chat holds an older reply.
    b.answer("Hello", "An older reply.");
    let ago = |ms: i64| chrono::Utc::now().timestamp_millis() - ms;
    let run = |id: &str, started: i64, claimed: bool| {
        let mut run = json!({"id": id, "automationId": "tidy", "name": "Tidy", "trigger": "t", "startedMs": started, "status": "running"});
        if claimed {
            run["claimed"] = json!(true);
        }
        run
    };
    auto::update(&b.ws, MATE, |s| s.push_run(run("run-1", ago(60_000), true))).unwrap();
    assert!(b.due().is_empty(), "claimed: nothing starts beside it");
    assert_eq!(HomeState::read(&b.ws, MATE).runs()[0]["status"], "running", "an older reply is not its result");
    let manual = b.ask("runTeammateAutomation", json!({"automationId": "tidy"})).await;
    assert_eq!(manual["type"], "error", "one run at a time: {manual:?}");

    auto::update(&b.ws, MATE, |s| {
        s.settle_run("run-1", |r| {
            r.insert("startedMs".into(), json!(ago(auto::CLAIM_MS + 1000)));
        })
    })
    .unwrap();
    assert_eq!(b.due().len(), 1, "the schedule goes on");
    assert_eq!(HomeState::read(&b.ws, MATE).runs()[0]["status"], "failed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn only_one_engine_runs_a_data_roots_automations() {
    let b = bench("lock", daily()).await;
    let other =
        Engine::new(Config { data_root: b.root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    assert!(b.engine.runs_automations());
    assert!(!other.runs_automations(), "the first holds the lock");
    b.engine.state.locked().draining = true;
    assert!(!b.engine.runs_automations(), "an engine on its way out hands it on");
    assert!(other.runs_automations());
}

/// One raw HTTP request to the webhook listener, answered with its status and body.
async fn post(address: &str, headers: &str, body: &[u8]) -> (u16, String) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let (host, path) = address.strip_prefix("http://").unwrap().split_once('/').unwrap();
    let mut stream = tokio::net::TcpStream::connect(host).await.unwrap();
    let head = format!("POST /{path} HTTP/1.1\r\nHost: {host}\r\nContent-Length: {}\r\n{headers}\r\n", body.len());
    stream.write_all(&[head.as_bytes(), body].concat()).await.unwrap();
    let mut said = String::new();
    stream.read_to_string(&mut said).await.unwrap();
    let (head, body) = said.split_once("\r\n\r\n").unwrap();
    (head.split(' ').nth(1).unwrap().parse().unwrap(), body.to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_webhook_listens_only_while_it_may_run_and_queues_what_proves_its_secret() {
    let hook = json!([{"id": "issues", "name": "Triage", "prompt": "Triage the issue.", "when": {"on": "webhook"}}]);
    let b = bench("webhook", hook.clone()).await;
    b.open_window();
    // The teammate is on a run throughout, so no delivery starts one here.
    let busy = json!({"id": "run-0", "automationId": "other", "name": "Other", "trigger": "t", "startedMs": auto::now_ms(), "status": "running"});
    auto::update(&b.ws, MATE, |s| s.push_run(busy)).unwrap();
    let one = json!({"automationId": "issues"});

    let before = b.ask("teammateWebhook", one.clone()).await;
    assert_eq!((before["state"].as_str(), before.get("address")), (Some("noSecret"), None), "nothing listens without a secret");
    let made = b.ask("replaceWebhookSecret", one.clone()).await;
    assert_eq!(made["state"], "listening", "{made:?}");
    let (address, secret) = (made["address"].as_str().unwrap().to_string(), made["secret"].as_str().unwrap().to_string());
    let again = b.ask("teammateWebhook", one.clone()).await;
    assert!(!json!(again).to_string().contains(&secret), "told once");

    // A wrong secret and an unknown trigger are told the same.
    let bearer = format!("Authorization: Bearer {secret}\r\n");
    let nobody = format!("{}{}", &address[..address.len() - 4], "0000");
    let wrong = post(&address, "Authorization: Bearer nope\r\n", b"{}").await;
    assert_eq!((wrong.0, &wrong), (401, &post(&nobody, &bearer, b"{}").await));
    assert_eq!(post(&address, "", b"{}").await, wrong);
    assert_eq!(post(&address, &format!("{bearer}Origin: http://localhost\r\n"), b"{}").await.0, 403);
    assert_eq!(post(&address, &bearer, &vec![b'x'; crate::webhooks::MAX_BODY + 1]).await.0, 413);

    // Signed as GitHub signs, taken once; its payload picks nothing.
    let body = br#"{"action":"opened","model":"big","workspaceDir":"/","access":"full","prompt":"other"}"#;
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, secret.as_bytes());
    let sig: String = ring::hmac::sign(&key, body).as_ref().iter().map(|b| format!("{b:02x}")).collect();
    let signed = format!("X-Hub-Signature-256: sha256={sig}\r\nX-GitHub-Delivery: d-1\r\nX-GitHub-Event: issues\r\n");
    assert_eq!(post(&address, &signed, body).await.0, 202);
    assert_eq!(post(&address, &signed, body).await.0, 409, "a replay");
    let state = HomeState::read(&b.ws, MATE);
    let list = auto::of_record(&crate::team_store::record(&b.ws, MATE).unwrap());
    let (fire, _) = state.next_hook(&list);
    let fire = fire.expect("one run waits");
    assert_eq!((fire.automation.prompt.as_str(), fire.trigger.as_str()), ("Triage the issue.", "webhook"));
    assert!(fire.detail.contains("event: issues") && fire.detail.contains("\"model\":\"big\""), "{}", fire.detail);

    // The queue and the rate have ends.
    let mut said = Vec::new();
    for _ in 0..32 {
        said.push(post(&address, &bearer, b"").await.0);
    }
    assert_eq!(said.iter().filter(|c| **c == 202).count(), 19, "twenty wait at most: {said:?}");
    assert_eq!(said.last(), Some(&429));
    let log = b.ask("teammateWebhook", one.clone()).await;
    let outcomes: Vec<&str> = log["deliveries"].as_array().unwrap().iter().map(|d| d["outcome"].as_str().unwrap()).collect();
    assert!(outcomes.len() <= 20 && outcomes[0] == "tooMany" && outcomes[1] == "full", "{outcomes:?}");
    let home = std::fs::read_to_string(b.ws.join("team").join(MATE).join("home.json")).unwrap();
    assert!(!home.contains(&secret) && !home.contains(&sig) && !home.contains("d-1"), "the log holds no secret");

    // Started once only, and dropped once its automation is paused; then nothing listens.
    let id = fire.hook.unwrap();
    let (first, second) = auto::update(&b.ws, MATE, |s| (s.settle_hook(&id, "started"), s.settle_hook(&id, "started"))).unwrap();
    assert!(first && !second);
    b.ask("setTeammateAutomation", json!({"automationId": "issues", "paused": true})).await;
    let paused = b.ask("teammateWebhook", one.clone()).await;
    assert_eq!(paused["state"], "paused");
    let host = address.strip_prefix("http://").unwrap().split('/').next().unwrap().to_string();
    assert!(tokio::net::TcpStream::connect(&host).await.is_err(), "the port is closed");
    b.due();
    assert_eq!(HomeState::read(&b.ws, MATE).0["hooks"], json!([]), "what waited is dropped");

    // Resumed with its secret; removed, the secret goes with it.
    b.ask("setTeammateAutomation", json!({"automationId": "issues", "paused": false})).await;
    assert_eq!(b.ask("teammateWebhook", one).await["state"], "listening");
    b.ask("saveTeammate", json!({"values": {"automations": []}})).await;
    b.engine.sync_webhooks().await;
    assert!(!std::fs::read_to_string(b.root.join("webhooks.json")).unwrap().contains(&secret));
    assert!(tokio::net::TcpStream::connect(&host).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_mods_trigger_from_a_source_not_allowed_waits_on_the_home() {
    let b = bench("trigger", json!([])).await;
    let mods = b.root.join("plugins");
    for (id, hooks) in [("issues", json!(["bot.trigger"])), ("quiet", json!([]))] {
        std::fs::create_dir_all(mods.join(id)).unwrap();
        std::fs::write(mods.join(id).join("plugin.json"), json!({"id": id, "contributes": {"hooks": hooks}}).to_string()).unwrap();
    }
    // Only a mod that lists bot.trigger may ask at all.
    let quiet = b.ask("teammateTrigger", json!({"source": "quiet", "text": "Look at ENG-1"})).await;
    assert_eq!(quiet["type"], "error", "{quiet:?}");

    let asked = b.ask("teammateTrigger", json!({"source": "issues", "event": "issue.assigned", "text": "Look at ENG-1"})).await;
    assert_eq!((asked["type"].as_str(), asked["status"].as_str()), (Some("teammateTriggered"), Some("refused")), "{asked:?}");
    let home = b.ask("teammateHome", json!({})).await;
    assert_eq!(home["refused"][0]["source"], "issues");
    assert_eq!(home["refused"][0]["text"], "Look at ENG-1");
    let record = crate::team_store::record(&b.ws, MATE).unwrap();
    assert_eq!(auto::home_waiting(&b.ws, &record, &[]), 1, "the sidebar counts it");

    let unknown = b.ask("answerRefusedTrigger", json!({"refusedId": "nope", "allow": false})).await;
    assert_eq!(unknown["type"], "error");
    let id = home["refused"][0]["id"].as_str().unwrap().to_string();
    let dismissed = b.ask("answerRefusedTrigger", json!({"refusedId": id, "allow": false})).await;
    assert_eq!(dismissed["type"], "teammateHome", "{dismissed:?}");
    assert!(dismissed["refused"].as_array().unwrap().is_empty());
    assert!(crate::team_store::record(&b.ws, MATE).unwrap().get("triggerSources").is_none(), "dismissing allows nothing");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_teammate_asks_for_a_request_only_for_a_thread_it_started() {
    let b = bench("request", json!([])).await;
    crate::threads::seed_threads(
        &b.ws,
        &json!([
            {"id": "t-lead", "title": "Lead", "coordinator": true},
            {"id": "t-sub", "title": "Part", "parentId": "t-lead"},
            {"id": "t-other", "title": "Someone else's"}
        ])
        .to_string(),
    );
    b.open_window();
    let mate = super::teammate_cli::Teammate { id: MATE, name: "Ops", workspace: &b.ws };
    let own = vec!["t-lead".to_string()];
    let ask = |id: Option<&str>| {
        let mut args = Map::new();
        if let Some(id) = id {
            args.insert("id".into(), json!(id));
        }
        args
    };
    let sub = b.engine.builder_verb(&mate, &own, "builder.request", ask(Some("t-sub")), 20_000).await;
    assert_eq!((sub.status, sub.text.contains("t-lead")), ("forbidden", true), "{}", sub.text);
    let other = b.engine.builder_verb(&mate, &own, "builder.request", ask(Some("t-other")), 20_000).await;
    assert_eq!(other.status, "notFound", "{}", other.text);
    let none = b.engine.builder_verb(&mate, &own, "builder.request", ask(None), 20_000).await;
    assert_eq!(none.status, "invalid", "{}", none.text);
    // Its own thread goes to the request land, which finds no branch to push here.
    let lead = b.engine.builder_verb(&mate, &own, "builder.request", ask(Some("t-lead")), 20_000).await;
    assert_eq!(lead.status, "invalid", "{}", lead.text);
    assert!(lead.text.contains("no branches of their own"), "{}", lead.text);
    assert!(b.engine.lands.locked().is_empty(), "nothing was started");
}

#[tokio::test]
async fn watch_threads_shows_a_plain_threads_report_as_it_shows_a_coordinators() {
    let b = bench("plain-report", json!([])).await;
    crate::threads::seed_threads(
        &b.ws,
        &json!([
            {"id": "t-plain", "title": "Export", "finished": "Done: export added, cargo test passes."},
            {"id": "t-lead", "title": "Lead", "coordinator": true}
        ])
        .to_string(),
    );
    b.open_window();
    let mate = super::teammate_cli::Teammate { id: MATE, name: "Ops", workspace: &b.ws };
    let own = vec!["t-plain".to_string(), "t-lead".to_string()];
    let all = b.engine.builder_verb(&mate, &own, "builder.threads", Map::new(), 20_000).await;
    assert_eq!(all.status, "ok", "{}", all.text);
    assert!(all.text.contains("Export (t-plain)"), "{}", all.text);
    assert!(all.text.contains("Status: finished - Done: export added, cargo test passes."), "{}", all.text);
    assert!(all.text.contains("Orchestrator:"), "the orchestrator is listed as a group: {}", all.text);

    let mut one = Map::new();
    one.insert("id".into(), json!("t-plain"));
    let read = b.engine.builder_verb(&mate, &own, "builder.threads", one, 20_000).await;
    assert_eq!(read.status, "ok", "{}", read.text);
    assert!(read.text.contains("Status: finished - Done: export added, cargo test passes."), "{}", read.text);
}
