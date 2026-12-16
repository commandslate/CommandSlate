// The outside agents loop's rails on a running engine, as an outside agent
// drives it with only the cs_* verbs, the Scoper a stand-in that answers by
// writing the transcript as its CLI would: each agent's chat with a teammate
// is its own, apart from the operator's and other agents'; tool approvals
// stay the operator's; read only cannot ask or start. The loop itself is
// driven end to end against the real app by client/e2e/specs/outside-agents.

use super::*;
use crate::async_client::AsyncClient;
use crate::outside_mcp::Caller;
use crate::teammate_proposals as props;

const SCOPER: &str = "m-scope";

struct Loop {
    engine: Arc<Engine>,
    root: PathBuf,
    ws: PathBuf,
    repo: PathBuf,
    /// The connection that hosts the endpoint with the workspace open.
    _host: AsyncClient,
    agent: Caller,
}

impl Drop for Loop {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn git(dir: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(out.status.success(), "git {args:?}");
}

/// A running engine with one workspace (repo `app`, a Scoper on Claude Code),
/// open in a window that hosts the endpoint, and an approved agent at [level].
async fn a_loop(name: &str, level: &'static str) -> Loop {
    let root = std::env::temp_dir().join(format!("cs-engine-loop-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let repo = root.join("src").join("app");
    std::fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q"]);
    std::fs::write(repo.join("README.md"), "# App\n\nA todo app for teams.\n").unwrap();
    std::fs::write(repo.join("CLAUDE.md"), "Run cargo test before committing.\n").unwrap();
    std::fs::write(repo.join("Cargo.toml"), "[package]\nname = \"app\"\nversion = \"0.1.0\"\n").unwrap();
    git(&repo, &["add", "-A"]);
    git(&repo, &["commit", "-q", "-m", "first"]);
    let repo_dir = repo.to_string_lossy().into_owned();
    crate::workspaces::seed_workspaces(&root, &json!([{"boardDirName": "board", "name": "Board", "folders": [repo_dir]}]).to_string());
    let ws = root.join("workspaces").join("board");
    std::fs::create_dir_all(ws.join("chat")).unwrap();
    std::fs::write(
        ws.join("team.json"),
        json!([{"id": SCOPER, "name": "Sam", "role": "scoper", "intent": "Plans work into threads", "providerId": "claude"}]).to_string(),
    )
    .unwrap();

    let engine =
        Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
    engine.start().await.unwrap();
    let (host, _events) = AsyncClient::connect(&engine.config.data_root).await.expect("the engine answers");
    // As hostOutsideAgents records it, without binding the endpoint's port.
    let given = ws.to_string_lossy().into_owned();
    for _ in 0..100 {
        let hosted = {
            let mut st = engine.state.locked();
            for conn in st.conns.values_mut() {
                conn.hosts_outside = true;
                conn.outside_open = vec![given.clone()];
            }
            !st.conns.is_empty()
        };
        if hosted {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let minted = crate::outside_agents::act(&root, json!({"action": "mint", "name": "Codex", "level": level}).as_object().unwrap()).unwrap();
    let id = minted["agents"][0]["id"].as_str().unwrap().to_string();
    Loop { engine, root, ws, repo, _host: host, agent: Caller { id, name: "Codex".into(), level } }
}

impl Loop {
    async fn call(&self, command: &str, args: Value) -> crate::cli_host::Answer {
        self.call_as(&self.agent, command, args).await
    }

    async fn call_as(&self, agent: &Caller, command: &str, args: Value) -> crate::cli_host::Answer {
        let mut args = args.as_object().cloned().unwrap_or_default();
        args.insert("cwd".into(), json!(self.repo.to_string_lossy()));
        self.engine.outside_thread(agent.clone(), command, args, Duration::from_secs(5)).await
    }

    /// The Scoper as the agent's own chat with it sees it.
    fn agents_scoper(&self) -> team::Teammate {
        team::scoped(&team::read_team(&self.ws).unwrap().remove(0), &self.agent.id)
    }

    fn agents_target(&self) -> ChatTarget {
        team::chat_target(&self.ws, &self.agents_scoper())
    }

    fn operators_target(&self) -> ChatTarget {
        team::chat_target(&self.ws, &team::read_team(&self.ws).unwrap().remove(0))
    }

    /// The stand-in Scoper's turn in the agent's chat: what `teammateTurn`
    /// records for its message, then its reply and the end of the turn, as
    /// its CLI writes them.
    fn scoper_turn(&self, asked: &str, reply: &str) {
        team::keep_scoped_name(&self.ws, SCOPER, &self.agent.id, &self.agent.name);
        Self::write_turn(&self.agents_target(), &format!("{} {asked}", props::outside_turn_prefix(&self.agent.name)), reply);
    }

    fn write_turn(target: &ChatTarget, asked: &str, reply: &str) {
        let lines = [
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "turn", "role": "user", "text": asked}),
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "raw", "sid": "s", "seq": 1,
                "line": json!({"type": "assistant", "message": {"content": [{"type": "text", "text": reply}]}}).to_string()}),
            json!({"v": 1, "ts": iso8601_now(), "provider": "claude", "kind": "raw", "sid": "s", "seq": 2,
                "line": json!({"type": "result", "subtype": "success", "is_error": false, "result": ""}).to_string()}),
        ];
        let mut text = std::fs::read_to_string(target.transcript()).unwrap_or_default();
        for l in lines {
            text.push_str(&l.to_string());
            text.push('\n');
        }
        std::fs::write(target.transcript(), text).unwrap();
    }

    /// A live chat for the agent's Scoper with [tool]'s use waiting on the
    /// operator. Nothing runs: no agent is launched.
    fn scoper_asks_approval(&self, tool: &str) {
        let target = self.agents_target();
        let mut approvals = crate::tool_approvals::Pending::new(false);
        let line = json!({"type": "control_request", "request_id": "r-1", "request": {"subtype": "can_use_tool", "tool_name": tool, "input": {"command": "rm -rf build"}}});
        assert_eq!(approvals.take(line.to_string().as_bytes()), None, "it waits on the operator");
        let (input, _stdin) = crate::process::Input::detached();
        let session = Session {
            id: "s-scope".into(),
            key: target.session_key(),
            label: "scoper".into(),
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
            approvals,
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: None,
            on: None,
            last_active: Instant::now(),
            prewarm_unused: false,
            awaiting_token: None,
            teammate_id: Some(self.agents_scoper().id),
            chat: Some(target.clone()),
            streamed_chars: 0,
            body: Body::Pipe(LineBuffer::default()),
        };
        let mut st = self.engine.state.locked();
        st.by_key.insert(target.session_key(), "s-scope".into());
        st.sessions.insert("s-scope".into(), session);
    }

    fn scoper_approval_answered(&self) {
        let mut st = self.engine.state.locked();
        st.sessions.shift_remove("s-scope");
        st.by_key.retain(|_, sid| sid != "s-scope");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn another_outside_agent_neither_sees_nor_takes_the_firsts_or_the_operators_work() {
    let l = a_loop("apart", "full").await;
    // The operator's own chat ends on a proposal: a card for them.
    let block = "```commandslate-thread\n{\"title\": \"Fix login\", \"repo\": \"app\", \"brief\": \"Fix the login bug.\"}\n```";
    Loop::write_turn(&l.operators_target(), "Plan the login fix.", &format!("Plan:\n\n{block}\n"));
    // The first agent's chat ends on one of its own, with a ticket waiting.
    l.scoper_turn("Plan search.", "```commandslate-thread\n{\"title\": \"Add search\", \"repo\": \"app\", \"brief\": \"Search.\"}\n```\n");
    let ticket = json!({"title": "Search is slow"}).as_object().cloned().unwrap();
    props::capture_ticket(&l.ws, &l.agents_scoper().id, &ticket).unwrap();

    // A second agent has nothing of its own waiting, and sees neither.
    let minted = crate::outside_agents::act(&l.root, json!({"action": "mint", "name": "Cursor", "level": "full"}).as_object().unwrap()).unwrap();
    let cursor = Caller { id: minted["agents"][0]["id"].as_str().unwrap().to_string(), name: "Cursor".into(), level: "full" };
    let shown = l.call_as(&cursor, "team.show", json!({"teammate": SCOPER})).await;
    assert!(shown.data.get("proposal").is_none() && shown.data["transcript"].as_array().unwrap().is_empty(), "{}", shown.text);
    let asked = l.call_as(&cursor, "team.ask", json!({"teammate": SCOPER})).await;
    assert_eq!(asked.status, "invalid", "nothing of its own waits: {}", asked.text);

    // The first agent collects its own, ticket and all; the operator's card still stands.
    let collected = l.call("team.ask", json!({"teammate": SCOPER})).await;
    assert_eq!(collected.data["proposals"][0]["title"], "Add search", "{}", collected.text);
    assert_eq!(collected.data["tickets"][0]["arguments"]["title"], "Search is slow", "{}", collected.text);
    let chat = l.engine.teammate_chat_json("board", &l.ws, SCOPER).unwrap();
    assert_eq!(chat["proposal"]["title"], "Fix login", "{chat}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_tool_approval_stays_with_the_operator_and_the_ask_says_needs_operator() {
    let l = a_loop("approval", "ask").await;
    l.scoper_turn("Plan it.", "Reading.");
    l.scoper_asks_approval("Bash");
    let asked = l.call("team.ask", json!({"teammate": SCOPER})).await;
    assert_eq!(asked.status, "waiting", "{}", asked.text);
    assert_eq!(asked.data["teammateStatus"], "needs_operator");
    assert_eq!(asked.data["pending"], json!(["Allow Bash?"]));
    assert!(asked.text.contains("do not answer for them"), "{}", asked.text);
    // Nothing answered it: it still waits, and the operator sees it beside their chat.
    assert_eq!(l.engine.session_approvals(&l.agents_target()).len(), 1);
    let chat = l.engine.teammate_chat_json("board", &l.ws, SCOPER).unwrap();
    assert_eq!(chat["outsideChats"][0]["waiting"], true, "{chat}");
    let watched = l.call("thread.watch", json!({"teammates": [SCOPER]})).await;
    assert_eq!(watched.data["teammates"][0]["teammateStatus"], "needs_operator", "{}", watched.text);
    // Once the operator has answered, the agent collects the reply.
    l.scoper_approval_answered();
    let collected = l.call("team.ask", json!({"teammate": SCOPER})).await;
    assert_eq!(collected.data["teammateStatus"], "replied", "{}", collected.text);
    assert_eq!(collected.data["reply"], "Reading.");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn read_only_may_learn_and_watch_but_not_ask_a_teammate_or_start() {
    let l = a_loop("read", "read").await;
    assert_eq!(l.call("team.list", json!({})).await.status, "ok");
    assert_eq!(l.call("project.show", json!({"repo": "app", "skipRequests": true})).await.status, "ok");
    for (command, args) in [("team.ask", json!({"teammate": SCOPER, "message": "hi"})), ("thread.start", json!({"message": "x"}))] {
        let refused = l.call(command, args).await;
        assert_eq!(refused.status, "forbidden", "{command}");
        assert!(refused.text.contains("Read only"), "{command}: {}", refused.text);
    }
    // Nothing reached the Scoper.
    assert!(team::scoped_chats(&l.ws, SCOPER).is_empty());
}

/// Trying a task on several models is refused whole, before any thread
/// exists, when one pick cannot run: no half-started task is left behind.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn trying_a_task_on_models_refuses_before_anything_starts() {
    let l = a_loop("try", "full").await;
    let refusals = [
        (json!({"message": "Add dark mode", "models": ["claude:opus"]}), "two to"),
        (json!({"message": "Add dark mode", "models": ["claude:opus", "claude:opus"]}), "named twice"),
        (json!({"message": "Add dark mode", "models": ["claude:opus", "codex:gpt-5.5"], "coordinator": true}), "ordinary thread"),
        (json!({"message": "Add dark mode", "models": ["claude:opus", "codex:gpt-5.5"], "provider": "claude"}), "not in provider"),
        // First, since picks are checked in order against this computer: on
        // a runner without Claude, a later pick would never be reached.
        (json!({"message": "Add dark mode", "models": ["nosuch:model", "claude:opus"]}), "nosuch cannot run"),
    ];
    for (args, says) in refusals {
        let refused = l.call("thread.start", args.clone()).await;
        assert_eq!(refused.status, "invalid", "{args}: {}", refused.text);
        assert!(refused.text.contains(says), "{args}: {}", refused.text);
    }
    assert!(threads::read_threads(&l.ws).unwrap_or_default().is_empty(), "no thread was made");
}
