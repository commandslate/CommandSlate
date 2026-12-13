//! One Antigravity turn the engine runs: an `agy acp` process speaking ACP's
//! newline-delimited JSON-RPC, for one prompt, then closed, as a Grok turn
//! is one `grok -p` process.
//!
//!   initialize
//!   session/resume | session/load {sessionId, cwd, mcpServers} | session/new {cwd, mcpServers}
//!   session/set_config_option {sessionId, configId: model | thought_level, value}
//!   session/prompt {sessionId, prompt} -> session/update..., {stopReason, usage}
//!
//! `agy acp` takes no `--model` or `--effort`, so the pick is set on the
//! session; one it refuses (xhigh on a model without it) leaves the
//! session's own, and the turn goes on.
//!
//! The [Driver] holds no pipe: it is handed each stdout line and answers
//! with the lines to write back, whether the transcript keeps the line, and
//! whether the turn is over. A resumed conversation the CLI no longer has
//! starts anew, the briefing ahead of the words; a history `session/load`
//! replays is dropped, since the transcript has it already.
//!
//! Send now joins the turn as another `session/prompt` on the same session
//! ([Driver::join]); the prompts it supersedes answer `end_turn` at once and
//! are dropped, and the turn ends with the last one's answer. Stop is
//! `session/cancel` ([Driver::cancel]), answered `cancelled`.

use serde_json::{json, Value};

use crate::chat::acp::{decode_acp_line, AcpMessage};
use crate::protocol::dart_json;

/// ACP's protocol version this speaks.
const PROTOCOL_VERSION: i64 = 1;

/// What one turn is to send.
#[derive(Clone, Debug, Default)]
pub struct Plan {
    /// The `model` config option's value to set, if any.
    pub model: Option<String>,
    /// The `thought_level` config option's value to set, if any.
    pub effort: Option<String>,
    pub cwd: String,
    /// The thread's other folders, beside [cwd].
    pub others: Vec<String>,
    /// `session/new`'s `mcpServers`.
    pub servers: Vec<Value>,
    /// The conversation to carry on, when the chat's folder has it.
    pub resume: Option<String>,
    /// The operator's words, as a carried-on conversation takes them.
    pub words: String,
    /// The words with the briefing ahead, for a new conversation.
    pub briefed: String,
}

/// What one stdout line comes to.
#[derive(Debug, Default, PartialEq)]
pub struct Step {
    /// Lines to write to the CLI's stdin.
    pub write: Vec<String>,
    /// Whether the transcript keeps the line.
    pub keep: bool,
    /// The turn is over: its answer came, or it failed.
    pub done: bool,
}

#[derive(Debug, PartialEq)]
enum Phase {
    Hello,
    Opening {
        resuming: bool,
        replaying: bool,
    },
    /// Setting the pick; [briefed] is whether the prompt takes the briefing.
    Configuring {
        briefed: bool,
    },
    Prompting,
    Done,
}

pub struct Driver {
    plan: Plan,
    phase: Phase,
    /// The config options still to set, in order.
    pending: Vec<(&'static str, String)>,
    next_id: i64,
    /// The request the phase waits on.
    waiting: i64,
    session: Option<String>,
    /// The `session/prompt`s written and not yet answered, oldest first:
    /// a joined message is one more on the same session (steer1), and the
    /// turn ends with the last one's answer.
    prompts: Vec<i64>,
    /// `session/cancel` was written, so no message joins any more.
    cancelling: bool,
}

impl Driver {
    /// A driver and the `initialize` to write first.
    pub fn start(plan: Plan) -> (Driver, String) {
        let pending = [("model", plan.model.clone()), ("thought_level", plan.effort.clone())]
            .into_iter()
            .filter_map(|(id, value)| Some((id, value.filter(|v| !v.trim().is_empty())?)))
            .rev()
            .collect();
        let mut driver = Driver { plan, phase: Phase::Hello, pending, next_id: 0, waiting: 0, session: None, prompts: Vec::new(), cancelling: false };
        let hello = driver.request(
            "initialize",
            json!({
                "protocolVersion": PROTOCOL_VERSION,
                "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
                "clientInfo": {"name": "commandslate", "version": env!("CARGO_PKG_VERSION")},
            }),
        );
        (driver, hello)
    }

    /// The conversation the turn is on, once the CLI has named or taken it.
    pub fn session(&self) -> Option<&str> {
        self.session.as_deref()
    }

    fn request(&mut self, method: &str, params: Value) -> String {
        self.next_id += 1;
        self.waiting = self.next_id;
        line(&json!({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params}))
    }

    fn new_session(&mut self) -> String {
        self.phase = Phase::Opening { resuming: false, replaying: false };
        let params = crate::antigravity_home::new_session_params(&self.plan.cwd, &self.plan.others, self.plan.servers.clone());
        self.request("session/new", params)
    }

    /// After `initialize`: carry the conversation on where the CLI can.
    fn open(&mut self, hello: &serde_json::Map<String, Value>) -> String {
        let caps = hello.get("agentCapabilities");
        let has = |pointer: &str| caps.and_then(|c| c.pointer(pointer)).is_some_and(|v| !v.is_null() && v != &json!(false));
        let method = if has("/sessionCapabilities/resume") {
            Some(("session/resume", false))
        } else if has("/loadSession") {
            Some(("session/load", true))
        } else {
            None
        };
        match (self.plan.resume.clone(), method) {
            (Some(session), Some((method, replays))) => {
                self.phase = Phase::Opening { resuming: true, replaying: replays };
                self.session = Some(session.clone());
                let mut params = crate::antigravity_home::new_session_params(&self.plan.cwd, &self.plan.others, self.plan.servers.clone());
                params["sessionId"] = json!(session);
                self.request(method, params)
            }
            _ => self.new_session(),
        }
    }

    /// The next config option to set, else the prompt.
    fn configure(&mut self, briefed: bool) -> String {
        let Some((config, value)) = self.pending.pop() else { return self.prompt(briefed) };
        self.phase = Phase::Configuring { briefed };
        let session = self.session.clone().unwrap_or_default();
        self.request("session/set_config_option", json!({"sessionId": session, "configId": config, "value": value}))
    }

    fn prompt(&mut self, briefed: bool) -> String {
        self.phase = Phase::Prompting;
        let text = if briefed { self.plan.briefed.clone() } else { self.plan.words.clone() };
        self.prompt_with(text)
    }

    fn prompt_with(&mut self, text: String) -> String {
        let session = self.session.clone().unwrap_or_default();
        let line = self.request("session/prompt", json!({"sessionId": session, "prompt": [{"type": "text", "text": text}]}));
        self.prompts.push(self.next_id);
        line
    }

    /// The operator's [text] joins the turn in flight (Send now): the lines
    /// to write, or None when the turn is ending and it should be queued.
    /// Before the prompt is written it rides that prompt; once it is, it is
    /// a second `session/prompt` on the same session, which `agy` answers by
    /// closing the first with `end_turn` and taking the words at its next
    /// step.
    pub fn join(&mut self, text: &str) -> Option<Vec<String>> {
        if self.cancelling {
            return None;
        }
        match self.phase {
            Phase::Done => None,
            Phase::Prompting => Some(vec![self.prompt_with(text.to_string())]),
            _ => {
                for words in [&mut self.plan.words, &mut self.plan.briefed] {
                    words.push_str("\n\n");
                    words.push_str(text);
                }
                Some(Vec::new())
            }
        }
    }

    /// The operator stopped the turn: the `session/cancel` to write, which
    /// `agy` answers by closing every prompt with `cancelled`; None before a
    /// prompt is out, when only ending the process stops it.
    pub fn cancel(&mut self) -> Option<String> {
        if self.phase != Phase::Prompting || self.cancelling {
            return None;
        }
        self.cancelling = true;
        let session = self.session.clone().unwrap_or_default();
        Some(line(&json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session}})))
    }

    /// The turn is over: its last prompt was answered, or it failed.
    pub fn done(&self) -> bool {
        self.phase == Phase::Done
    }

    pub fn take(&mut self, line: &[u8]) -> Step {
        let text = String::from_utf8_lossy(line);
        let Some(message) = decode_acp_line(&text).filter(|_| crate::chat::acp::is_json_rpc(&text)) else {
            return Step::default();
        };
        if message.is_request() {
            return Step { write: vec![answer_request(&message)], ..Step::default() };
        }
        if message.is_notification() {
            let replaying = matches!(self.phase, Phase::Opening { replaying: true, .. });
            let update = message.method.as_deref() == Some("session/update");
            return Step { keep: update && !replaying, ..Step::default() };
        }
        if !message.is_response() || self.phase == Phase::Done {
            return Step::default();
        }
        // A prompt a joined one superseded ends with `end_turn` (or an
        // error) while the turn goes on: neither kept nor the turn's end.
        if self.phase == Phase::Prompting {
            let Some(at) = message.id.as_i64().and_then(|id| self.prompts.iter().position(|p| *p == id)) else {
                return Step::default();
            };
            self.prompts.remove(at);
            return if self.prompts.is_empty() { self.finish() } else { Step::default() };
        }
        if message.id.as_i64() != Some(self.waiting) {
            return Step::default();
        }
        let failed = message.error.is_some();
        match self.phase {
            Phase::Hello if failed => self.finish(),
            Phase::Hello => {
                let hello = message.result.clone().unwrap_or_default();
                Step { write: vec![self.open(&hello)], ..Step::default() }
            }
            // The conversation is gone: a new one, briefed.
            Phase::Opening { resuming: true, .. } if failed => {
                self.session = None;
                Step { write: vec![self.new_session()], ..Step::default() }
            }
            Phase::Opening { .. } if failed => self.finish(),
            Phase::Opening { resuming, .. } => {
                let named = message.result.as_ref().and_then(|r| r.get("sessionId")).and_then(Value::as_str);
                if let Some(named) = named.filter(|s| !s.is_empty()) {
                    self.session = Some(named.to_string());
                }
                if self.session.is_none() {
                    return self.finish();
                }
                // A new conversation's answer names it, which the transcript keeps.
                Step { write: vec![self.configure(!resuming)], keep: !resuming, ..Step::default() }
            }
            // A refused pick leaves the session's own; the answers stay out of the transcript.
            Phase::Configuring { briefed } => Step { write: vec![self.configure(briefed)], ..Step::default() },
            Phase::Prompting => self.finish(),
            Phase::Done => Step::default(),
        }
    }

    /// The turn is over on this line, which the transcript keeps.
    fn finish(&mut self) -> Step {
        self.phase = Phase::Done;
        Step { keep: true, done: true, ..Step::default() }
    }
}

/// The CLI asking the client: a permission is granted, as `grok -p
/// --always-approve` grants it (the launch skips asking already); what this
/// client does not offer (files, terminals) is refused.
fn answer_request(message: &AcpMessage) -> String {
    let id = message.id.clone();
    if message.method.as_deref() == Some("session/request_permission") {
        let options = message.params.as_ref().and_then(|p| p.get("options")).and_then(Value::as_array);
        let pick = |kind: &str| options?.iter().find(|o| o.get("kind").and_then(Value::as_str) == Some(kind))?.get("optionId").cloned();
        let chosen = pick("allow_always").or_else(|| pick("allow_once"));
        let outcome = match chosen {
            Some(option) => json!({"outcome": "selected", "optionId": option}),
            None => json!({"outcome": "cancelled"}),
        };
        return line(&json!({"jsonrpc": "2.0", "id": id, "result": {"outcome": outcome}}));
    }
    let method = message.method.clone().unwrap_or_default();
    line(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("{method} is not offered")}}))
}

/// One message as the line written to the CLI.
fn line(message: &Value) -> String {
    format!("{}\n", dart_json(message))
}

/// How long a probe waits on `agy acp` for its commands, start to finish.
const PROBE_FOR: std::time::Duration = std::time::Duration::from_secs(20);
/// How long a probe's `session/close` may take before the process is ended anyway.
const PROBE_CLOSE_FOR: std::time::Duration = std::time::Duration::from_secs(2);

/// The slash commands an Antigravity chat in [cwd] would take, asked of an
/// `agy acp` of its own with no turn: `agy` names them in an
/// `available_commands_update` as soon as a conversation opens, so one is
/// opened with no servers, read, and closed again. None when `agy` did not
/// start, refused, or named none in time. Blocks until then.
pub fn probe_commands(executable: &str, args: &[String], cwd: &str, others: &[String]) -> Option<Vec<String>> {
    use std::io::{BufRead, Write};
    use std::process::{Command, Stdio};

    let mut command = if crate::disclaim::wanted() {
        let path = std::env::var("PATH").ok();
        crate::disclaim::command(crate::disclaim::resolve(executable, path.as_deref(), cwd)?)
    } else {
        Command::new(executable)
    };
    command.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    if !cwd.is_empty() {
        command.current_dir(cwd);
    }
    // Its own group, so ending it reaches what the CLI started.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().ok()?;
    let pid = child.id() as i64;
    let mut input = child.stdin.take()?;
    let output = std::io::BufReader::new(child.stdout.take()?);
    let (tx, lines) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for read in output.lines() {
            let Ok(read) = read else { break };
            if tx.send(read).is_err() {
                break;
            }
        }
    });
    let request = |id: i64, method: &str, params: Value| line(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
    let hello = json!({
        "protocolVersion": PROTOCOL_VERSION,
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "commandslate", "version": env!("CARGO_PKG_VERSION")},
    });
    let mut sent = input.write_all(request(1, "initialize", hello).as_bytes()).is_ok();
    let (mut closes, mut session, mut names) = (false, None::<String>, None::<Vec<String>>);
    let mut until = std::time::Instant::now() + PROBE_FOR;
    while sent {
        let Ok(read) = lines.recv_timeout(until.saturating_duration_since(std::time::Instant::now())) else { break };
        let Some(message) = decode_acp_line(&read).filter(|_| crate::chat::acp::is_json_rpc(&read)) else { continue };
        if message.is_request() {
            sent = input.write_all(answer_request(&message).as_bytes()).is_ok();
        } else if message.is_notification() {
            if names.is_none() {
                names = crate::chat::slash::report_in(&read).map(|report| report.names);
            }
        } else if message.is_response() {
            match message.id.as_i64() {
                Some(1) if message.error.is_none() => {
                    let caps = message.result.as_ref().and_then(|r| r.get("agentCapabilities"));
                    closes = caps.and_then(|c| c.pointer("/sessionCapabilities/close")).is_some_and(|v| !v.is_null() && v != &json!(false));
                    let params = crate::antigravity_home::new_session_params(cwd, others, Vec::new());
                    sent = input.write_all(request(2, "session/new", params).as_bytes()).is_ok();
                }
                Some(2) if message.error.is_none() => {
                    session = message.result.as_ref().and_then(|r| r.get("sessionId")).and_then(Value::as_str).map(str::to_string);
                }
                _ => break,
            }
        }
        // The conversation it opened is closed again, where `agy` closes one; its answer ends the probe.
        if let Some(id) = session.take_if(|_| names.is_some()) {
            if !closes {
                break;
            }
            sent = input.write_all(request(3, "session/close", json!({"sessionId": id})).as_bytes()).is_ok();
            until = std::time::Instant::now() + PROBE_CLOSE_FOR;
        }
    }
    drop(input);
    crate::process::kill_tree(pid, true);
    let _ = child.wait();
    names.filter(|n| !n.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(line: &str) -> Value {
        serde_json::from_str(line).unwrap()
    }

    fn plan(resume: Option<&str>) -> Plan {
        Plan {
            model: None,
            effort: None,
            cwd: "/w".into(),
            others: vec![],
            servers: vec![json!({"name": "commandslate-mcp"})],
            resume: resume.map(String::from),
            words: "hi".into(),
            briefed: "brief\n\nhi".into(),
        }
    }

    fn line(v: Value) -> Vec<u8> {
        v.to_string().into_bytes()
    }

    #[test]
    fn a_new_conversation_is_named_then_prompted_with_the_briefing() {
        let (mut d, hello) = Driver::start(plan(None));
        assert_eq!(sent(&hello)["method"], "initialize");
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {"agentCapabilities": {"loadSession": true}}})));
        let new = sent(&step.write[0]);
        assert_eq!(new["method"], "session/new");
        assert_eq!(new["params"]["mcpServers"][0]["name"], "commandslate-mcp");
        assert!(!step.keep);
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s-1"}})));
        assert!(step.keep, "the answer naming the conversation is kept");
        let prompt = sent(&step.write[0]);
        assert_eq!(prompt["method"], "session/prompt");
        assert_eq!(prompt["params"]["sessionId"], "s-1");
        assert_eq!(prompt["params"]["prompt"][0]["text"], "brief\n\nhi");
        let update = d.take(&line(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s-1"}})));
        assert!(update.keep && !update.done);
        let end = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"}})));
        assert_eq!(end, Step { write: vec![], keep: true, done: true });
        assert_eq!(d.session(), Some("s-1"));
    }

    #[test]
    fn a_recorded_turn_sets_the_model_and_thinking_before_the_prompt() {
        let fixture = include_str!("../tests/fixtures/antigravity_acp_turn.ndjson");
        let picked = Plan { model: Some("gemini-3.8-flash".into()), effort: Some("low".into()), ..plan(None) };
        let (mut d, hello) = Driver::start(picked);
        let mut sent_lines = vec![sent(&hello)];
        let mut kept = 0;
        let mut done = false;
        for answer in fixture.lines().filter(|l| !l.starts_with(">>")) {
            let step = d.take(answer.as_bytes());
            sent_lines.extend(step.write.iter().map(|w| sent(w)));
            kept += step.keep as usize;
            done = step.done;
        }
        let methods: Vec<_> = sent_lines.iter().map(|s| s["method"].as_str().unwrap()).collect();
        assert_eq!(methods, ["initialize", "session/new", "session/set_config_option", "session/set_config_option", "session/prompt"]);
        assert_eq!(sent_lines[2]["params"]["configId"], "model");
        assert_eq!(sent_lines[2]["params"]["value"], "gemini-3.8-flash");
        assert_eq!(sent_lines[3]["params"]["configId"], "thought_level");
        assert_eq!(sent_lines[3]["params"]["value"], "low");
        assert_eq!(sent_lines[4]["params"]["prompt"][0]["text"], "brief\n\nhi");
        assert!(done);
        // Not the hello or the config answers: session/new's, the updates, the prompt's.
        let updates = fixture.lines().filter(|l| l.contains("\"session/update\"")).count();
        assert_eq!(kept, updates + 2);
    }

    #[test]
    fn a_refused_pick_leaves_the_sessions_own() {
        let (mut d, _) = Driver::start(Plan { effort: Some("xhigh".into()), ..plan(None) });
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {}})));
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s"}})));
        assert_eq!(sent(&step.write[0])["params"]["configId"], "thought_level");
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "error": {"code": -32602, "message": "no xhigh"}})));
        assert!(!step.keep && !step.done);
        assert_eq!(sent(&step.write[0])["method"], "session/prompt");
    }

    #[test]
    fn a_resume_skips_the_replay_and_a_lost_one_starts_anew() {
        let (mut d, _) = Driver::start(plan(Some("old")));
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {"agentCapabilities": {"loadSession": true}}})));
        assert_eq!(sent(&step.write[0])["method"], "session/load");
        assert_eq!(sent(&step.write[0])["params"]["sessionId"], "old");
        let replay = d.take(&line(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "old"}})));
        assert!(!replay.keep);
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {}})));
        assert!(!step.keep);
        assert_eq!(sent(&step.write[0])["params"]["prompt"][0]["text"], "hi");

        let (mut d, _) = Driver::start(plan(Some("gone")));
        let caps = json!({"agentCapabilities": {"loadSession": true, "sessionCapabilities": {"resume": {}}}});
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": caps})));
        assert_eq!(sent(&step.write[0])["method"], "session/resume");
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "error": {"code": -32002, "message": "not found"}})));
        assert_eq!(sent(&step.write[0])["method"], "session/new");
        assert!(!step.done);
    }

    #[test]
    fn a_refused_session_ends_the_turn_and_requests_are_answered() {
        let (mut d, _) = Driver::start(plan(None));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {}})));
        let auth = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "error": {"code": -32000, "message": "Authentication required"}})));
        assert!(auth.keep && auth.done);

        let (mut d, _) = Driver::start(plan(None));
        let ask = json!({"jsonrpc": "2.0", "id": 9, "method": "session/request_permission", "params": {
            "options": [{"optionId": "no", "kind": "reject_once"}, {"optionId": "yes", "kind": "allow_once"}]}});
        let step = d.take(&line(ask));
        assert_eq!(sent(&step.write[0])["result"]["outcome"], json!({"outcome": "selected", "optionId": "yes"}));
        let read = d.take(&line(json!({"jsonrpc": "2.0", "id": 10, "method": "fs/read_text_file", "params": {}})));
        assert_eq!(sent(&read.write[0])["error"]["code"], -32601);
        assert_eq!(d.take(b"log noise"), Step::default());
    }

    /// A driver whose first prompt (id 3) is out on session s-1.
    fn prompting() -> Driver {
        let (mut d, _) = Driver::start(plan(None));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {}})));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s-1"}})));
        d
    }

    #[test]
    fn a_joined_message_is_a_second_prompt_and_the_turn_ends_with_its_answer() {
        let mut d = prompting();
        let write = d.join("also this").unwrap();
        let second = sent(&write[0]);
        assert_eq!(second["method"], "session/prompt");
        assert_eq!(second["id"], 4);
        assert_eq!(second["params"]["sessionId"], "s-1");
        assert_eq!(second["params"]["prompt"][0]["text"], "also this");
        // The first prompt closes at once: not kept, not the turn's end, not a failure.
        let first = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"}})));
        assert_eq!(first, Step::default());
        let third = d.join("and this").unwrap();
        assert_eq!(sent(&third[0])["id"], 5);
        let superseded = d.take(&line(json!({"jsonrpc": "2.0", "id": 4, "error": {"code": -32000, "message": "superseded"}})));
        assert_eq!(superseded, Step::default());
        assert!(!d.done());
        let update = d.take(&line(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s-1"}})));
        assert!(update.keep && !update.done);
        let end = d.take(&line(json!({"jsonrpc": "2.0", "id": 5, "result": {"stopReason": "end_turn"}})));
        assert_eq!(end, Step { write: vec![], keep: true, done: true });
        assert!(d.done());
        assert_eq!(d.join("too late"), None);
    }

    #[test]
    fn a_message_joined_before_the_prompt_rides_it() {
        let (mut d, _) = Driver::start(plan(None));
        assert_eq!(d.join("also this"), Some(vec![]));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {}})));
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s-1"}})));
        assert_eq!(sent(&step.write[0])["params"]["prompt"][0]["text"], "brief\n\nhi\n\nalso this");
    }

    #[test]
    fn stop_is_session_cancel_and_its_cancelled_answer_ends_the_turn() {
        let (mut d, _) = Driver::start(plan(None));
        assert_eq!(d.cancel(), None, "before a prompt only ending the process stops it");
        let mut d = prompting();
        d.join("more").unwrap();
        let cancel = sent(&d.cancel().unwrap());
        assert_eq!(cancel["method"], "session/cancel");
        assert_eq!(cancel["params"]["sessionId"], "s-1");
        assert!(cancel.get("id").is_none(), "a notification");
        assert_eq!(d.cancel(), None);
        assert_eq!(d.join("after stop"), None, "a send after stop is queued");
        assert_eq!(d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "cancelled"}}))), Step::default());
        let end = d.take(&line(json!({"jsonrpc": "2.0", "id": 4, "result": {"stopReason": "cancelled"}})));
        assert_eq!(end, Step { write: vec![], keep: true, done: true });
    }
}
