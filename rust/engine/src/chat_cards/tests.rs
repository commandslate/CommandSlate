use std::collections::HashMap;

use serde_json::{json, Map, Value};

use super::*;
use crate::link_chat::Projected;

fn args(v: Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap()
}

fn card(extra: &Map<String, Value>) -> Option<&Value> {
    extra.get("card")
}

#[test]
fn other_tools_get_no_card() {
    let mut extra = Map::new();
    call(&mut extra, "Read", &args(json!({ "file_path": "a" })));
    result(&mut extra, "Created \"A\" (id a1)");
    assert!(extra.is_empty());
}

// --- ready for review ---

#[test]
fn a_ready_signal_carries_what_was_asked_and_where_the_ticket_went() {
    let mut extra = Map::new();
    let a = args(
        json!({ "reason": "needs_human", "summary": " Fixed the **login** loop. ", "howToTest": "1. Sign in\n2. Sign out", "ticketId": "ENG-4" }),
    );
    call(&mut extra, "mcp__commandslate-mcp__ticket_ready_for_review", &a);
    assert_eq!(
        card(&extra),
        Some(
            &json!({ "kind": "readyForReview", "running": true, "review": { "needsYou": true, "summary": "Fixed the **login** loop.", "howToTest": "1. Sign in\n2. Sign out" } })
        )
    );
    result(&mut extra, r#"{"status":"ok","key":"ENG-4","ticketStatus":"In Review","moved":true}"#);
    assert_eq!(
        card(&extra),
        Some(&json!({ "kind": "readyForReview", "review": {
            "needsYou": true, "summary": "Fixed the **login** loop.", "howToTest": "1. Sign in\n2. Sign out",
            "status": "ok", "ticket": "ENG-4", "ticketStatus": "In Review", "moved": true
        } }))
    );
}

#[test]
fn a_ready_signal_the_tracker_missed_still_draws_its_card() {
    let mut extra = Map::new();
    call(&mut extra, "ticket_ready_for_review", &args(json!({ "reason": "done" })));
    result(&mut extra, r#"{"status":"notConnected","key":7}"#);
    let review = &card(&extra).unwrap()["review"];
    assert_eq!(review["status"], json!("notConnected"));
    assert_eq!(review["ticket"], json!("7"));
    assert!(review.get("needsYou").is_none());
}

#[test]
fn a_refused_ready_signal_stays_a_plain_step() {
    for answer in ["`reason` is \"done\" or \"needs_human\".", r#"{"status":"refused"}"#, r#"{"key":"A-1"}"#] {
        let mut extra = Map::new();
        call(&mut extra, "ticket_ready_for_review", &Map::new());
        result(&mut extra, answer);
        assert!(card(&extra).is_none(), "{answer}");
    }
}

// --- setup ---

fn none(_: &str) -> bool {
    false
}

#[test]
fn setup_failures_are_classified_as_flutter_classifies_them() {
    use setup::{classify, Kind};
    let c = |cmd: &str, out: &str| classify(cmd, setup::exit_code(out), out, Some("/work/app"), &none);
    let f = c("cd /repo && dart test", "Exit code 1\nFailed to resolve package URI package:foo/foo.dart").unwrap();
    assert_eq!((f.kind, f.directory.as_deref()), (Kind::DartPackages, Some("/repo")));
    let f = c("node x.js", "Error: Cannot find module '@scope/pkg/sub'").unwrap();
    assert_eq!((f.kind, f.subject.as_deref(), f.directory.as_deref()), (Kind::NodeModules, Some("@scope/pkg"), Some("/work/app")));
    assert!(c("node x.js", "Error: Cannot find module './local'").is_none());
    let f = c("python a.py", "ModuleNotFoundError: No module named 'requests'").unwrap();
    assert_eq!((f.kind, f.subject.as_deref()), (Kind::PythonModule, Some("requests")));
    let f = c("npm run dev", "Error: listen EADDRINUSE: address already in use :::3000").unwrap();
    assert_eq!((f.kind, f.subject.as_deref()), (Kind::PortInUse, Some("3000")));
    let f = c("pnpm i", "Exit code 127\nzsh: command not found: pnpm").unwrap();
    assert_eq!((f.kind, f.subject.as_deref()), (Kind::ToolMissing, Some("pnpm")));
    let f = c("FOO=1 cargo build", "Exit code 127\n").unwrap();
    assert_eq!((f.kind, f.subject.as_deref()), (Kind::ToolMissing, Some("cargo")));
    let f = c("x", "/bin/sh: 1: vite: not found").unwrap();
    assert_eq!(f.subject.as_deref(), Some("vite"));
    assert!(c("cargo test", "Exit code 101\ntest failed").is_none());
    assert!(classify("ls", Some(0), "command not found: x", None, &none).is_none());
}

#[test]
fn a_missing_project_binary_in_a_node_checkout_is_packages() {
    let exists = |p: &str| p == "/app/package.json";
    let f = setup::classify("cd /app && vite", None, "bash: vite: command not found", None, &exists).unwrap();
    assert_eq!((f.kind, f.subject.as_deref()), (setup::Kind::NodeModules, Some("vite")));
}

fn shell(id: &str, tool: &str, command: &str) -> Projected {
    Projected::ToolCall { message_id: id.into(), tool_id: tool.into(), name: "Bash".into(), args: args(json!({ "command": command })), at: 0 }
}

fn answer(id: &str, tool: &str, text: &str, is_error: bool) -> Vec<Projected> {
    vec![
        Projected::ToolResult { tool_id: tool.into(), result: text.into() },
        Projected::ToolOutput { message_id: id.into(), result: text.into(), is_error },
    ]
}

#[test]
fn a_setup_step_resolves_when_the_same_command_works_later() {
    let mut cards = Cards::new(&[]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    cards.projected_with(&[shell("m1", "t1", "cd /app && npm test")], &mut extras, &mut touched, &none);
    cards.projected_with(&answer("m1", "t1", "Exit code 1\nError: Cannot find module 'vitest'", true), &mut extras, &mut touched, &none);
    assert_eq!(
        extras["m1"]["card"],
        json!({ "kind": "setup", "setup": { "failure": "nodeModules", "subject": "vitest", "directory": "/app", "canInstall": true } })
    );
    cards.projected_with(&[shell("m2", "t2", "cd /app &&   npm test")], &mut extras, &mut touched, &none);
    cards.projected_with(&answer("m2", "t2", "ok", false), &mut extras, &mut touched, &none);
    assert_eq!(
        extras["m1"]["card"],
        json!({ "kind": "setup", "setup": { "failure": "nodeModules", "subject": "vitest", "directory": "/app", "resolved": true, "fixedBy": "cd /app &&   npm test" } })
    );
    assert_eq!(touched, vec!["m1".to_string()]);
    assert!(!extras.contains_key("m2"));
}

#[test]
fn a_codex_command_is_read_inside_its_shell_wrapper() {
    let mut cards = Cards::new(&[]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    cards.projected_with(&[shell("m1", "t1", "/bin/bash -lc 'cd /app && npm test'")], &mut extras, &mut touched, &none);
    cards.projected_with(&answer("m1", "t1", "Exit code 1\nError: Cannot find module 'is-number'", true), &mut extras, &mut touched, &none);
    assert_eq!(
        extras["m1"]["card"],
        json!({ "kind": "setup", "setup": { "failure": "nodeModules", "subject": "is-number", "directory": "/app", "canInstall": true } })
    );
}

#[test]
fn a_setup_step_resolves_once_its_packages_are_on_disk_naming_what_fetched_them() {
    let mut cards = Cards::new(&[Root { dir: "/app".into(), name: "app".into() }]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    cards.projected_with(&[shell("m1", "t1", "dart test")], &mut extras, &mut touched, &none);
    cards.projected_with(
        &answer("m1", "t1", "No pubspec.lock file found, please run \"dart pub get\" first.", true),
        &mut extras,
        &mut touched,
        &none,
    );
    assert_eq!(extras["m1"]["card"]["setup"]["directory"], json!("/app"));
    let fetched = |p: &str| p == "/app/.dart_tool/package_config.json";
    cards.projected_with(&[shell("m2", "t2", "flutter pub get")], &mut extras, &mut touched, &fetched);
    cards.projected_with(&answer("m2", "t2", "Got dependencies!", false), &mut extras, &mut touched, &fetched);
    assert_eq!(extras["m1"]["card"]["setup"]["resolved"], json!(true));
    assert_eq!(extras["m1"]["card"]["setup"]["fixedBy"], json!("flutter pub get"));
}

#[test]
fn a_setup_failure_already_fixed_on_disk_reads_resolved() {
    let mut cards = Cards::new(&[]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    let there = |_: &str| true;
    cards.projected_with(&[shell("m1", "t1", "cd /app && npm test")], &mut extras, &mut touched, &there);
    cards.projected_with(&answer("m1", "t1", "Cannot find module 'vitest'", true), &mut extras, &mut touched, &there);
    assert_eq!(
        extras["m1"]["card"],
        json!({ "kind": "setup", "setup": { "failure": "nodeModules", "subject": "vitest", "directory": "/app", "resolved": true } })
    );
}

#[test]
fn an_ordinary_failure_gets_no_card() {
    let mut cards = Cards::new(&[]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    cards.projected_with(&[shell("m1", "t1", "cargo test")], &mut extras, &mut touched, &none);
    cards.projected_with(&answer("m1", "t1", "Exit code 101\nassertion failed", true), &mut extras, &mut touched, &none);
    assert!(extras.get("m1").is_none_or(|e| e.get("card").is_none()));
}

#[test]
fn the_turn_s_end_drops_a_card_still_running() {
    let mut cards = Cards::new(&[]);
    let mut extras: HashMap<String, Map<String, Value>> = HashMap::new();
    let mut touched = Vec::new();
    let made = Projected::ToolCall { message_id: "m1".into(), tool_id: "t1".into(), name: "ticket_ready_for_review".into(), args: Map::new(), at: 0 };
    cards.projected_with(&[made], &mut extras, &mut touched, &none);
    // As fold_projected does after.
    call(extras.entry("m1".into()).or_default(), "ticket_ready_for_review", &Map::new());
    assert!(running(&extras["m1"]));
    cards.event(&ChatEvent::TurnAborted { reason: None }, &mut extras, &mut touched);
    assert!(extras["m1"].get("card").is_none());
    assert_eq!(touched, vec!["m1".to_string()]);
}
