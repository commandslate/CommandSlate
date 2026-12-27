// The pure half of the chat's notices and limit card (`chat_notices.rs`):
// workspace tools, MCP sign-in, the card's phases, `claude mcp list` and the
// CLI login's outcome.

use super::*;
use crate::chat::event::{McpServerReport, UsageLimitInfo, UsageLimitStatus};
use crate::chat::ChatEvent;
use crate::link_chat::{Kind, Message};

fn server(name: &str, status: Option<&str>) -> McpServerReport {
    McpServerReport { name: name.into(), status: status.map(Into::into) }
}

fn ids(list: &[&str]) -> HashSet<String> {
    list.iter().map(|s| s.to_string()).collect()
}

fn reached(resets_at: Option<i64>) -> UsageLimitInfo {
    UsageLimitInfo {
        status: UsageLimitStatus::Reached,
        resets_at,
        window: Some("five_hour".into()),
        utilization: None,
        message: Some("You've hit your limit".into()),
        grace_active: false,
    }
}

fn message(id: &str, kind: Kind, at: i64) -> Message {
    Message {
        id: id.into(),
        seq: 0,
        kind,
        text: String::new(),
        at,
        detail: String::new(),
        diff: String::new(),
        result: String::new(),
        result_is_error: false,
    }
}

fn view(info: &UsageLimitInfo) -> LimitView<'_> {
    LimitView { info, at: 1_000, cleared: None, now: 2_000, settled: None, waiting: None, user_after: false, message_id: Some("m1") }
}

// ------------------------------------------------------------ the roster

#[test]
fn the_roster_stands_where_its_session_first_reported_it() {
    let mut n = Notices::default();
    assert!(n.roster().is_none());
    let start = |session: &str, status: &str| ChatEvent::SessionStarted {
        session_id: session.into(),
        model: None,
        mcp_servers: Some(vec![server("sentry", Some(status))]),
    };
    n.event(&start("s1", "needs-auth"), "i1", 100);
    n.event(&start("s1", "connected"), "i2", 200);
    let r = n.roster().unwrap();
    assert_eq!((r.session.as_str(), r.at), ("s1", 100));
    assert_eq!(r.servers[0].status.as_deref(), Some("connected"));

    // A new session starts its own.
    n.event(&start("s2", "failed"), "i3", 300);
    assert_eq!(n.roster().unwrap().at, 300);

    // A roster after the start goes with the session.
    n.event(&ChatEvent::McpServersReported(vec![server("sentry", None)]), "i4", 400);
    let r = n.roster().unwrap();
    assert_eq!((r.session.as_str(), r.at, r.servers[0].status.clone()), ("s2", 300, None));
}

#[test]
fn a_session_without_a_roster_keeps_the_last_one() {
    let mut n = Notices::default();
    n.event(&ChatEvent::SessionStarted { session_id: "s1".into(), model: None, mcp_servers: None }, "i", 10);
    assert!(n.roster().is_none());
}

// ------------------------------------------------------------ workspace tools

#[test]
fn workspace_tools_reads_the_relay_off_the_roster() {
    let relay = crate::chat_mcp::SERVER_NAME;
    assert_eq!(workspace_tools(&[server(relay, Some("connected"))]), ToolsState::Available);
    assert_eq!(workspace_tools(&[server(relay, None)]), ToolsState::Available);
    assert_eq!(workspace_tools(&[server(relay, Some("Connected "))]), ToolsState::Available);
    assert_eq!(workspace_tools(&[server(relay, Some("failed"))]), ToolsState::Failed(Some("failed".into())));
    assert_eq!(workspace_tools(&[server("sentry", None)]), ToolsState::Absent);
    assert_eq!(workspace_tools(&[]), ToolsState::Absent);
}

#[test]
fn the_tools_notice_says_how_the_relay_was_wired() {
    let diag = Diagnosis { source: "bundledExe", command: Some("/opt/cs/mcp".into()), config_path: Some("/t/mcp/t1.json".into()) };
    assert!(workspace_tools_notice(&ToolsState::Available, &diag, None).is_none());
    let n = workspace_tools_notice(&ToolsState::Failed(Some("failed".into())), &diag, Some("m3")).unwrap();
    assert_eq!(
        n,
        json!({
            "id": "workspace-tools", "kind": "workspaceTools", "state": "failed", "source": "bundledExe",
            "reportedStatus": "failed", "command": "/opt/cs/mcp", "configPath": "/t/mcp/t1.json", "messageId": "m3",
        })
    );
    let absent = workspace_tools_notice(&ToolsState::Absent, &Diagnosis::default(), None).unwrap();
    assert_eq!(absent, json!({"id": "workspace-tools", "kind": "workspaceTools", "state": "absent", "source": "notFound"}));
}

// ------------------------------------------------------------ MCP sign-in

#[test]
fn names_read_as_flutter_labels_them() {
    assert_eq!(server_label("plugin:sentry:sentry"), "Sentry");
    assert_eq!(server_label("linear"), "linear");
    assert_eq!(server_label("plugin:x:"), "plugin:x:");
    assert_eq!(workspace_id_for_server("plugin:Cloudflare:Cloudflare"), "cloudflare");
    assert_eq!(workspace_id_for_server("figma"), "figma");
}

#[test]
fn only_claude_and_codex_sign_in_themselves() {
    assert!(cli_can_sign_in("claude", "sentry"));
    assert!(!cli_can_sign_in("claude", "claude.ai Gmail"));
    assert!(cli_can_sign_in("codex", "claude.ai Gmail"));
    assert!(!cli_can_sign_in("grok", "sentry"));
}

#[test]
fn mcp_auth_drops_what_the_notice_cannot_act_on() {
    let servers = [
        server(crate::chat_mcp::SERVER_NAME, Some("failed")),
        server("connected-one", Some("connected")),
        server("still-starting", Some("pending")),
        server("plugin:cloudflare:cloudflare", Some("needs-auth")),
        server("claude.ai Gmail", Some("needs-auth")),
        server("broken-elsewhere", Some("failed")),
        server("ours-broken", Some("failed")),
        server("sentry", Some("needs-auth")),
    ];
    // "sentry" is the operator's own, loaded by the CLI: not turned on here, so not asked about.
    let rows = mcp_auth(&servers, &ids(&["cloudflare", "ours-broken", "ours-signed-out"]));
    assert_eq!(rows, vec![AuthRow { name: "ours-broken".into(), needs_auth: false, managed: true }]);
    assert!(!rows[0].can_sign_in());
    let rows =
        mcp_auth(&[server("ours-signed-out", Some("needs-auth")), server("plugin:sentry:sentry", Some("needs-auth"))], &ids(&["ours-signed-out"]));
    assert_eq!(rows, vec![AuthRow { name: "ours-signed-out".into(), needs_auth: true, managed: true }]);
    assert!(rows[0].can_sign_in());
}

#[test]
fn only_managed_servers_are_listed_on_any_agent() {
    let servers = [server("sentry", Some("needs-auth")), server("ours", Some("needs-auth"))];
    let rows = mcp_auth(&servers, &ids(&["ours"]));
    assert_eq!(rows, vec![AuthRow { name: "ours".into(), needs_auth: true, managed: true }]);
}

#[test]
fn the_sign_in_notice_is_one_card_of_rows() {
    let rows = [
        AuthRow { name: "plugin:sentry:sentry".into(), needs_auth: true, managed: true },
        AuthRow { name: "ours".into(), needs_auth: false, managed: true },
    ];
    assert!(mcp_notice(&[], |_| None, None).is_none());
    let state = |name: &str| (name == "plugin:sentry:sentry").then(|| SignIn { phase: "waiting", message: Some("Finish".into()) });
    let n = mcp_notice(&rows, state, Some("m2")).unwrap();
    assert_eq!(
        n,
        json!({
            "id": "mcp-sign-in", "kind": "mcpSignIn", "messageId": "m2",
            "servers": [
                {"name": "plugin:sentry:sentry", "label": "Sentry", "needsAuth": true, "managed": true, "canSignIn": true,
                 "signIn": {"phase": "waiting", "message": "Finish"}},
                {"name": "ours", "label": "ours", "needsAuth": false, "managed": true, "canSignIn": false},
            ],
        })
    );
}

#[test]
fn a_sign_in_is_busy_until_it_ends() {
    for (phase, busy) in [("asking", true), ("opening", true), ("waiting", true), ("connected", false), ("failed", false), ("unavailable", false)] {
        assert_eq!(SignIn { phase, message: None }.busy(), busy, "{phase}");
    }
}

#[test]
fn a_notice_stands_after_the_last_message_before_it() {
    let messages = [message("a", Kind::User, 10), message("b", Kind::Assistant, 20), message("c", Kind::Assistant, 30)];
    assert_eq!(message_before(&messages, 25), Some("b"));
    assert_eq!(message_before(&messages, 30), Some("c"));
    assert_eq!(message_before(&messages, 5), None);
}

// ------------------------------------------------------------ the limit card

#[test]
fn only_a_reached_limit_has_a_card() {
    let mut info = reached(Some(5_000));
    info.status = UsageLimitStatus::Warning;
    assert!(limit_wire(&view(&info)).is_none());
}

#[test]
fn a_reached_limit_opens_the_card() {
    let info = reached(Some(5_000));
    let card = limit_wire(&view(&info)).unwrap();
    assert_eq!(card["status"], "reached");
    assert_eq!(card["phase"], "open");
    assert_eq!(card["resetsAt"], 5_000);
    assert_eq!(card["window"], "five_hour");
    assert_eq!(card["message"], "You've hit your limit");
    assert_eq!(card["messageId"], "m1");
    assert!(card.get("resumeAt").is_none());
}

#[test]
fn a_running_wait_reads_as_waiting_with_its_time() {
    let info = reached(Some(5_000));
    let card = limit_wire(&LimitView { waiting: Some(25_000), ..view(&info) }).unwrap();
    assert_eq!(card["phase"], "waiting");
    assert_eq!(card["resumeAt"], 25_000);
}

#[test]
fn a_settled_card_keeps_its_line_for_good() {
    let info = reached(Some(5_000));
    for phase in [Phase::Resumed, Phase::Switched] {
        let settled = Some(Settled { limit_at: 1_000, phase });
        // Even moved, reset and written past.
        let v = LimitView { settled, cleared: Some(1_500), now: 9_000, user_after: true, ..view(&info) };
        assert_eq!(limit_wire(&v).unwrap()["phase"], phase.name());
    }
    // One for an older limit does not settle this one.
    let v = LimitView { settled: Some(Settled { limit_at: 500, phase: Phase::Resumed }), ..view(&info) };
    assert_eq!(limit_wire(&v).unwrap()["phase"], "open");
}

#[test]
fn a_move_without_carrying_on_takes_the_card_away() {
    let info = reached(Some(5_000));
    assert!(limit_wire(&LimitView { cleared: Some(1_500), ..view(&info) }).is_none());
    // A move before this limit does not.
    assert_eq!(limit_wire(&LimitView { cleared: Some(500), ..view(&info) }).unwrap()["phase"], "open");
}

#[test]
fn past_the_reset_the_card_stays_until_the_operator_writes() {
    let info = reached(Some(1_500));
    assert_eq!(limit_wire(&view(&info)).unwrap()["phase"], "open");
    assert!(limit_wire(&LimitView { user_after: true, ..view(&info) }).is_none());
    // While the limit is in force, writing does not close it.
    let info = reached(Some(5_000));
    assert_eq!(limit_wire(&LimitView { user_after: true, ..view(&info) }).unwrap()["phase"], "open");
    // No reset time: in force until it settles.
    let info = reached(None);
    assert_eq!(limit_wire(&LimitView { user_after: true, ..view(&info) }).unwrap()["phase"], "open");
}

#[test]
fn the_operator_wrote_only_when_a_user_message_comes_after() {
    let messages = [message("a", Kind::User, 10), message("b", Kind::Assistant, 30)];
    assert!(!user_after(&messages, 20));
    assert!(user_after(&messages, 5));
    let messages = [message("a", Kind::Assistant, 10), message("b", Kind::User, 30)];
    assert!(user_after(&messages, 20));
}

#[test]
fn the_wait_runs_to_the_reset_and_its_grace() {
    assert_eq!(resume_at(&reached(Some(5_000)), 2_000), Some(5_000 + RESUME_GRACE_MS));
    assert_eq!(resume_at(&reached(Some(1_000)), 2_000), None);
    assert_eq!(resume_at(&reached(None), 2_000), None);
}

#[test]
fn a_settled_card_is_kept_in_the_pane() {
    let pane = std::env::temp_dir().join(format!("cs-notices-{}", std::process::id()));
    let _ = fs::remove_dir_all(&pane);
    assert!(read_settled(&pane).is_none());
    write_settled(&pane, Settled { limit_at: 42, phase: Phase::Switched }).unwrap();
    assert_eq!(read_settled(&pane), Some(Settled { limit_at: 42, phase: Phase::Switched }));
    // Only a settled phase is ever read back.
    crate::workspaces::write_file(&pane.join("usage-limit-card.json"), r#"{"limitAt":1,"phase":"open"}"#).unwrap();
    assert!(read_settled(&pane).is_none());
    let _ = fs::remove_dir_all(&pane);
}

#[test]
fn the_continue_line_is_flutters() {
    assert!(CONTINUE_LINE.starts_with("[board] The usage limit that stopped your last turn no longer applies"));
    assert!(CONTINUE_LINE.ends_with("Carry on from exactly where you stopped."));
}

// ------------------------------------------------------------ the CLI's sign-in

#[cfg(not(windows))]
#[test]
fn the_login_runs_the_cli_in_place() {
    assert_eq!(login_command_line("/usr/bin/claude", "sentry"), "exec /usr/bin/claude mcp login sentry");
    let line = login_command_line("/opt/my apps/claude", "plugin:figma:figma");
    assert!(line.starts_with("exec '/opt/my apps/claude' mcp login "), "{line}");
}

#[test]
fn a_login_signed_in_when_it_says_so() {
    assert!(login_succeeded(0, ""));
    assert!(login_succeeded(1, "… Authenticated with sentry."));
    assert!(login_succeeded(-1, "Successfully logged in"));
    assert!(!login_succeeded(1, "Error: cancelled"));
}

#[test]
fn claude_mcp_list_gives_its_web_servers() {
    let output = "Checking MCP server health...\n\
        \n\
        sentry: https://mcp.sentry.dev/mcp (HTTP) - ! Needs authentication\n\
        plugin:figma:figma: https://mcp.figma.com/mcp (HTTP) - ✓ Connected\n\
        local: node server.js - ✓ Connected\n\
        claude.ai Gmail: https://gmail.mcp.claude.com/mcp - ! Needs authentication\n\
        old: http://localhost:3000/sse (SSE) - ✗ Failed to connect\n";
    assert_eq!(
        parse_claude_mcp_list(output),
        vec![
            ("sentry".to_string(), "https://mcp.sentry.dev/mcp".to_string()),
            ("plugin:figma:figma".to_string(), "https://mcp.figma.com/mcp".to_string()),
            ("old".to_string(), "http://localhost:3000/sse".to_string()),
        ]
    );
    assert!(same_url("https://a.dev/mcp/", "https://a.dev/mcp"));
    assert!(!same_url("https://a.dev/mcp", "https://b.dev/mcp"));
}
