// The plan, builds and background runs as a desk chat folds them from a
// transcript, through `team::project_desk_chat`, for each harness.

use serde_json::{json, Value};

use crate::build_run::BuildOutcome;
use crate::chat::event::TodoStatus;
use crate::team::{project_desk_chat, DeskChat};

use super::WorkStatus;

/// A transcript on [provider]: each turn's text, then its raw CLI lines.
fn transcript(provider: &str, turns: &[(&str, Vec<Value>)]) -> String {
    let mut out = String::new();
    let mut seq = 0;
    for (k, (user, lines)) in turns.iter().enumerate() {
        let ts = format!("2026-11-19T03:4{k}:00.000Z");
        out.push_str(&json!({"v": 1, "ts": ts, "provider": provider, "kind": "turn", "role": "user", "text": user}).to_string());
        out.push('\n');
        for line in lines {
            seq += 1;
            let ts = format!("2026-11-19T03:4{k}:{:02}.000Z", seq % 60);
            out.push_str(
                &json!({"v": 1, "ts": ts, "provider": provider, "kind": "raw", "sid": "s", "seq": seq, "line": line.to_string()}).to_string(),
            );
            out.push('\n');
        }
    }
    out
}

fn tool_use(id: &str, name: &str, input: Value) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": name, "input": input}]}})
}

fn tool_result(id: &str, content: &str, is_error: bool) -> Value {
    json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": content, "is_error": is_error}]}})
}

fn done() -> Value {
    json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})
}

fn chat(provider: &str, turns: &[(&str, Vec<Value>)]) -> DeskChat {
    project_desk_chat(provider, &transcript(provider, turns), None, Vec::new()).unwrap()
}

/// The step message for tool [name]'s [n]th call.
fn steps<'a>(chat: &'a DeskChat, tool: &str) -> Vec<&'a crate::link_chat::Message> {
    chat.messages.iter().filter(|m| chat.extras.get(&m.id).and_then(|e| e.get("tool")).and_then(Value::as_str) == Some(tool)).collect()
}

fn extra<'a>(chat: &'a DeskChat, id: &str, key: &str) -> Option<&'a Value> {
    chat.extras.get(id).and_then(|e| e.get(key))
}

fn todo_write(id: &str, todos: Value) -> Value {
    tool_use(id, "TodoWrite", json!({"todos": todos}))
}

#[test]
fn claude_s_todo_writes_are_one_checklist_on_the_turn_s_first_plan_step() {
    let c = chat(
        "claude",
        &[(
            "go",
            vec![
                todo_write(
                    "w1",
                    json!([{"content": "Read", "status": "in_progress", "activeForm": "Reading"}, {"content": "Write", "status": "pending"}]),
                ),
                tool_result("w1", "ok", false),
                todo_write(
                    "w2",
                    json!([{"content": "Read", "status": "completed"}, {"content": "Write", "status": "in_progress", "activeForm": "Writing"}]),
                ),
                tool_result("w2", "ok", false),
                done(),
            ],
        )],
    );
    let plans = steps(&c, "TodoWrite");
    assert_eq!(plans.len(), 2);
    let first = &plans[0].id;
    assert_eq!(extra(&c, first, "plan"), Some(&json!([{"text": "Read", "status": "completed"}, {"text": "Writing", "status": "inProgress"}])));
    assert_eq!(extra(&c, &plans[1].id, "planUpdate"), Some(&json!(true)));
    assert!(extra(&c, &plans[1].id, "plan").is_none());
}

#[test]
fn each_turn_draws_the_plan_as_it_left_it() {
    let c = chat(
        "claude",
        &[
            ("one", vec![todo_write("w1", json!([{"content": "A", "status": "in_progress"}])), done()]),
            ("two", vec![todo_write("w2", json!([{"content": "A", "status": "completed"}])), done()]),
        ],
    );
    let plans = steps(&c, "TodoWrite");
    assert_eq!(extra(&c, &plans[0].id, "plan"), Some(&json!([{"text": "A", "status": "inProgress"}])));
    assert_eq!(extra(&c, &plans[1].id, "plan"), Some(&json!([{"text": "A", "status": "completed"}])));
    assert!(extra(&c, &plans[1].id, "planUpdate").is_none());
}

#[test]
fn claude_s_task_tools_keep_the_plan_by_the_ids_the_cli_gives() {
    let c = chat(
        "claude",
        &[(
            "go",
            vec![
                tool_use("c1", "TaskCreate", json!({"subject": "Parse", "activeForm": "Parsing"})),
                tool_result("c1", "Task #4 created successfully: Parse", false),
                tool_use("c2", "TaskCreate", json!({"subject": "Test"})),
                tool_result("c2", "Task #5 created successfully: Test", false),
                tool_use("u1", "TaskUpdate", json!({"taskId": "4", "status": "in_progress"})),
                tool_result("u1", "Updated task #4", false),
                done(),
            ],
        )],
    );
    let creates = steps(&c, "TaskCreate");
    assert_eq!(extra(&c, &creates[0].id, "plan"), Some(&json!([{"text": "Parsing", "status": "inProgress"}, {"text": "Test", "status": "pending"}])));
    assert_eq!(extra(&c, &creates[1].id, "planUpdate"), Some(&json!(true)));
    assert_eq!(extra(&c, &steps(&c, "TaskUpdate")[0].id, "planUpdate"), Some(&json!(true)));
}

#[test]
fn a_codex_plan_update_gets_a_step_of_its_own_updated_in_place() {
    let plan = |status: &str| json!({"type": "item.completed", "item": {"id": "p", "type": "todo_list", "items": [{"text": "Look", "completed": true}, {"text": "Fix", "completed": status == "done"}]}});
    let c =
        chat("codex", &[("go", vec![json!({"type": "turn.started"}), plan("open"), plan("done"), json!({"type": "turn.completed", "usage": {}})])]);
    let made: Vec<_> = c.messages.iter().filter(|m| m.id.ends_with(":plan")).collect();
    assert_eq!(made.len(), 1, "{:?}", c.messages);
    assert_eq!(extra(&c, &made[0].id, "tool"), Some(&json!("update_plan")));
    assert_eq!(extra(&c, &made[0].id, "plan"), Some(&json!([{"text": "Look", "status": "completed"}, {"text": "Fix", "status": "completed"}])));
    assert_eq!(c.work.todos().len(), 2);
    assert_eq!(c.work.todos()[1].status, TodoStatus::Completed);
}

#[test]
fn a_grok_plan_line_is_the_checklist() {
    let line = json!({"type": "plan", "entries": [{"content": "Look", "status": "in_progress"}]});
    let c = chat("grok", &[("go", vec![line])]);
    let made: Vec<_> = c.messages.iter().filter(|m| m.id.ends_with(":plan")).collect();
    assert_eq!(made.len(), 1, "{:?}", c.messages);
    assert_eq!(extra(&c, &made[0].id, "plan"), Some(&json!([{"text": "Look", "status": "inProgress"}])));
}

#[test]
fn a_foreground_build_is_a_card_until_it_fails() {
    let c = chat(
        "claude",
        &[(
            "go",
            vec![
                tool_use("b1", "Bash", json!({"command": "cargo build"})),
                tool_result("b1", "   Compiling x\n    Finished dev", false),
                tool_use("b2", "Bash", json!({"command": "cargo test"})),
                tool_result("b2", "Exit code 101\nerror: test failed", true),
                tool_use("b3", "Bash", json!({"command": "ls"})),
                tool_result("b3", "a b", false),
                done(),
            ],
        )],
    );
    let bash = steps(&c, "Bash");
    assert_eq!(extra(&c, &bash[0].id, "build"), Some(&json!(true)));
    let built = c.work.build(&bash[0].id).unwrap();
    assert_eq!(built.progress(None, None, true).outcome, BuildOutcome::Succeeded);
    // A failed foreground run folds back among the commands, red.
    assert!(extra(&c, &bash[1].id, "build").is_none());
    assert!(extra(&c, &bash[2].id, "build").is_none());
    assert!(c.work.build(&bash[2].id).is_none());
}

#[test]
fn a_build_the_turn_ended_on_is_stopped() {
    let c = chat("claude", &[("go", vec![tool_use("b1", "Bash", json!({"command": "npm run build"})), done()])]);
    let b = c.work.build(&steps(&c, "Bash")[0].id).unwrap();
    assert!(b.stopped);
    assert_eq!(b.progress(None, None, true).outcome, BuildOutcome::Stopped);
}

#[test]
fn a_background_command_runs_from_its_task_s_start_to_its_end() {
    let started = json!({"type": "system", "subtype": "task_started", "task_id": "b1", "tool_use_id": "t1", "task_type": "local_bash", "description": "dev server"});
    let ended = json!({"type": "system", "subtype": "task_notification", "task_id": "b1", "status": "completed", "summary": "Background command finished with exit code 3"});
    let call = tool_use("t1", "Bash", json!({"command": "npm run dev", "run_in_background": true, "description": "Start the dev server"}));
    let result = tool_result("t1", "Command running in background with ID: b1. Output is being written to: /tmp/claude/tasks/b1.output", false);
    let running = chat("claude", &[("go", vec![call.clone(), result.clone(), started.clone(), done()])]);
    let work: Vec<_> = running.work.background().collect();
    assert_eq!(work.len(), 1);
    assert_eq!(work[0].label, "Start the dev server");
    assert_eq!(work[0].status, WorkStatus::Running, "it outlives its turn");
    assert_eq!(work[0].task_id.as_deref(), Some("b1"));
    assert_eq!(work[0].output_path.as_deref(), Some("/tmp/claude/tasks/b1.output"));
    // Its step's card is a background one, followed through its file.
    let step = &steps(&running, "Bash")[0].id;
    assert!(running.work.build(step).unwrap().background());

    let over = chat("claude", &[("go", vec![call, result, started, done(), ended])]);
    let work: Vec<_> = over.work.background().collect();
    assert_eq!((work[0].status, work[0].exit_code), (WorkStatus::Failed, Some(3)));
    // The next turn has seen it end.
    let mut turns = vec![("go", vec![])];
    turns[0].1 = vec![
        tool_use("t1", "Bash", json!({"command": "sleep 1", "run_in_background": true})),
        tool_result("t1", "Command running in background with ID: b1.", false),
        json!({"type": "system", "subtype": "task_started", "task_id": "b1", "tool_use_id": "t1", "task_type": "local_bash"}),
        json!({"type": "system", "subtype": "task_notification", "task_id": "b1", "status": "completed", "summary": "exit code 0"}),
        done(),
    ];
    turns.push(("next", vec![done()]));
    let seen = chat("claude", &turns);
    let work: Vec<_> = seen.work.background().collect();
    assert!(work[0].seen, "kept so a reader that saw it running learns how it ended");
    assert!(!work[0].visible(i64::MAX / 2) && !work[0].visible(work[0].ended_at.unwrap()));
}

/// A monitor nobody waits on: started, and left up.
fn left_monitor(id: &str, task: &str, label: &str) -> Vec<Value> {
    vec![
        tool_use(id, "Monitor", json!({"command": "tail -f deploy.log", "description": label})),
        tool_result(id, &format!("Monitor started with ID: {task}."), false),
        json!({"type": "system", "subtype": "task_started", "task_id": task, "tool_use_id": id, "task_type": "local_monitor", "description": label}),
    ]
}

/// The agent's word that it waits on [tasks], or with [waiting] false no longer.
fn wait_for(id: &str, tasks: &[&str], waiting: bool) -> Value {
    tool_use(id, "mcp__commandslate-mcp__wait_for_background", json!({"tasks": tasks, "waiting": waiting}))
}

/// A monitor its agent said it waits on.
fn monitor(id: &str, task: &str, label: &str) -> Vec<Value> {
    let mut lines = left_monitor(id, task, label);
    lines.push(wait_for(&format!("w-{id}"), &[task], true));
    lines
}

#[test]
fn only_a_run_its_agent_waits_on_is_watching_and_the_rest_are_left_up() {
    // A dev server and a test run, both in the background: only the agent knows which it waits on.
    let mut lines = left_monitor("t1", "m1", "npm run dev");
    lines.extend(left_monitor("t2", "m2", "cargo test"));
    lines.push(done());
    let neither = chat("claude", &[("go", lines.clone())]);
    assert_eq!(neither.work.watching(&[]), None, "a run nobody waits on is never the thread working");
    assert_eq!(neither.work.left_up().map(|w| (w.count, w.label)), Some((2, "npm run dev".into())));

    lines.insert(lines.len() - 1, wait_for("w1", &["m2", "no-such-task"], true));
    let one = chat("claude", &[("go", lines.clone())]);
    assert_eq!(one.work.watching(&[]).map(|w| (w.count, w.label)), Some((1, "cargo test".into())));
    assert_eq!(one.work.left_up().map(|w| (w.count, w.label)), Some((1, "npm run dev".into())));
    assert!(one.work.background_run("t2").unwrap().awaited && !one.work.background_run("t1").unwrap().awaited);

    // By its call's id too, and taken back with `waiting: false`.
    lines.insert(lines.len() - 1, wait_for("w2", &["t2"], false));
    let back = chat("claude", &[("go", lines.clone())]);
    assert_eq!(back.work.watching(&[]), None);
    assert_eq!(back.work.left_up().map(|w| w.count), Some(2));

    // What ended is neither.
    lines.extend([task_end("m1", "stopped", ""), task_end("m2", "completed", "exit code 0")]);
    let over = chat("claude", &[("go", lines)]);
    assert_eq!((over.work.watching(&[]), over.work.left_up()), (None, None));
}

fn task_end(task: &str, status: &str, summary: &str) -> Value {
    json!({"type": "system", "subtype": "task_notification", "task_id": task, "status": status, "summary": summary})
}

#[test]
fn a_running_monitor_is_watching_after_its_turn_and_not_once_it_ends() {
    let mut lines = monitor("t1", "m1", "deploy log");
    lines.push(done());
    let watching = chat("claude", &[("watch it", lines.clone())]).work.watching(&[]).unwrap();
    assert_eq!((watching.count, watching.label.as_str()), (1, "deploy log"));
    lines.push(task_end("m1", "completed", "exit code 0"));
    let over = chat("claude", &[("watch it", lines.clone())]);
    assert_eq!(over.work.watching(&[]), None);
    let run = over.work.background().next().unwrap();
    assert_eq!((run.status, run.exit_code), (WorkStatus::Completed, Some(0)));
    // Stopped by the operator: not watching either.
    let mut stopped = monitor("t1", "m1", "deploy log");
    stopped.extend([done(), task_end("m1", "stopped", "")]);
    let stopped = chat("claude", &[("watch it", stopped)]);
    assert_eq!(stopped.work.watching(&[]), None);
    assert_eq!(stopped.work.background().next().unwrap().status, WorkStatus::Stopped);
}

#[test]
fn several_watches_count_and_the_longest_running_names_them() {
    let mut lines = monitor("t1", "m1", "deploy log");
    lines.extend(monitor("t2", "m2", "test watcher"));
    lines.push(done());
    let watching = chat("claude", &[("watch both", lines.clone())]).work.watching(&[]).unwrap();
    assert_eq!((watching.count, watching.label.as_str()), (2, "deploy log"));
    // One ends: one left, the other's name.
    lines.push(task_end("m1", "failed", "exit code 1"));
    let one = chat("claude", &[("watch both", lines)]);
    let watching = one.work.watching(&[]).unwrap();
    assert_eq!((watching.count, watching.label.as_str()), (1, "test watcher"));
    // A failure stays shown past the next turn, until the operator dismisses it.
    let failed = one.work.background().find(|r| r.status == WorkStatus::Failed).unwrap();
    assert!(failed.visible(i64::MAX / 2));
}

#[test]
fn a_watch_the_operator_stopped_ends_though_its_task_never_reports() {
    let mut lines = monitor("t1", "m1", "play-check");
    lines.extend(monitor("t2", "m2", "deploy log"));
    lines.push(done());
    let watched = chat("claude", &[("watch it", lines)]);
    let dir = std::env::temp_dir().join(format!("cs-stopped-work-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let transcript = dir.join("chat.jsonl");
    assert!(super::operator_stopped(&transcript).is_empty(), "nothing noted yet");
    assert!(matches!(watched.work.stopped_by(&super::operator_stopped(&transcript)), std::borrow::Cow::Borrowed(_)));

    super::note_operator_stopped(&transcript, "t1", 5_000).unwrap();
    let stopped = super::operator_stopped(&transcript);
    let work = watched.work.stopped_by(&stopped);
    let run = work.background_run("t1").unwrap();
    assert_eq!((run.status, run.ended_at), (WorkStatus::Stopped, Some(5_000)));
    let watching = work.watching(&[]).unwrap();
    assert_eq!((watching.count, watching.label.as_str()), (1, "deploy log"));

    super::note_operator_stopped(&transcript, "t2", 6_000).unwrap();
    assert_eq!(watched.work.stopped_by(&super::operator_stopped(&transcript)).watching(&[]), None);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A background sub-agent's call and its CLI's word that it works.
fn background_agent(id: &str, task: &str, asked: &str) -> Vec<Value> {
    let started = json!({"type": "system", "subtype": "task_started", "task_id": task, "run_id": "r1", "tool_use_id": id,
        "description": asked, "is_backgrounded": true, "task_type": "local_agent"});
    let call = tool_use(id, "Agent", json!({"description": asked, "prompt": "go", "run_in_background": true}));
    vec![call, started, tool_result(id, "Async agent launched successfully.", false)]
}

/// The fold of [turns], as the engine keeps a live chat's.
fn fold(turns: &[(&str, Vec<Value>)]) -> crate::team::DeskFold {
    let mut fold = crate::team::DeskFold::new("claude", Vec::new(), true, true).unwrap();
    fold.records(&crate::transcript::parse_all(&transcript("claude", turns)));
    fold
}

/// Long after every line of a test's transcript: any settling clock has run out.
const LATER: i64 = i64::MAX / 2;

fn at_work(fold: &crate::team::DeskFold, now: i64) -> Option<(usize, usize, String)> {
    fold.work().watching(&fold.agents_at_work(&Default::default(), now)).map(|w| (w.count, w.agents, w.label))
}

#[test]
fn a_background_sub_agent_is_at_work_after_its_turn_until_its_cli_says_it_ended() {
    let mut lines = background_agent("a1", "k1", "Review the diff");
    lines.push(done());
    // However long it says nothing: its CLI last said it works.
    assert_eq!(at_work(&fold(&[("review", lines.clone())]), LATER), Some((1, 1, "Review the diff".into())));
    for status in ["completed", "failed", "stopped"] {
        let mut ended = lines.clone();
        ended.push(task_end("k1", status, ""));
        assert_eq!(at_work(&fold(&[("review", ended)]), LATER), None, "{status}");
    }
    // Beside a monitor: both count, and the longest running names them.
    let mut both = monitor("t1", "m1", "deploy log");
    both.extend(lines);
    assert_eq!(at_work(&fold(&[("both", both)]), LATER), Some((2, 1, "deploy log".into())));
}

#[test]
fn a_sub_agent_no_cli_vouches_for_stops_counting_once_it_is_quiet() {
    let lines = vec![tool_use("a1", "Agent", json!({"description": "Look around", "prompt": "go"})), done()];
    let fold = fold(&[("look", lines)]);
    let turn_over = fold.turns().last().unwrap()["endedAt"].as_i64().unwrap();
    assert_eq!(at_work(&fold, turn_over + 1_000).map(|w| w.1), Some(1), "its card reads working for the moment");
    assert_eq!(at_work(&fold, LATER), None);
}

#[test]
fn what_a_process_left_running_goes_with_it() {
    let mut lines = background_agent("a1", "k1", "Review the diff");
    lines.extend(monitor("t1", "m1", "deploy log"));
    lines.push(done());
    let mut fold = fold(&[("review", lines)]);
    assert!(fold.runs_in("s") && !fold.runs_in("s2"));
    assert_eq!(at_work(&fold, LATER).unwrap().0, 2);
    // The chat resumed in another process: nothing tells of the first one's work again.
    let next =
        json!({"v": 1, "ts": "2026-11-19T04:00:00.000Z", "provider": "claude", "kind": "raw", "sid": "s2", "seq": 1, "line": done().to_string()});
    fold.records(&crate::transcript::parse_all(&format!("{next}\n")));
    assert!(fold.runs_in("s2"));
    assert_eq!(at_work(&fold, LATER), None);
    assert_eq!(fold.peek(true, LATER).sub_agents[0]["status"], "aborted");
    assert_eq!(fold.work().background().next().unwrap().status, WorkStatus::Stopped);
}
