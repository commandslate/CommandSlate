//! A Codex chat the engine runs: one long-lived `codex app-server` speaking
//! newline-delimited JSON-RPC.
//!
//!   initialize / initialized
//!   thread/resume {threadId, cwd} | thread/start {cwd}
//!   turn/start {threadId, input, model?, effort?} -> item/*, turn/completed
//!   turn/interrupt {threadId, turnId}
//!
//! The [Driver] holds no pipe: it is handed each stdout line and each thing
//! the operator does, and answers with the lines to write back.

use std::collections::{HashMap, VecDeque};

use serde_json::{json, Map, Value};

use crate::protocol::dart_json;

/// Notifications nothing here reads.
const OPT_OUT: [&str; 12] = [
    "item/commandExecution/terminalInteraction",
    "item/fileChange/outputDelta",
    "turn/diff/updated",
    "thread/compacted",
    "command/exec/outputDelta",
    "process/outputDelta",
    "item/reasoning/textDelta",
    "thread/realtime/outputAudio/delta",
    "thread/realtime/transcript/delta",
    "thread/realtime/item/transcript/delta",
    "fs/changed",
    "fuzzyFileSearch/sessionUpdated",
];

/// The notifications a transcript keeps.
const CONVERSATION: [&str; 15] = [
    "thread/started",
    "turn/started",
    "turn/completed",
    "turn/plan/updated",
    "thread/tokenUsage/updated",
    "item/started",
    "item/completed",
    "item/agentMessage/delta",
    "item/reasoning/summaryTextDelta",
    "item/reasoning/summaryPartAdded",
    "error",
    "warning",
    "configWarning",
    "deprecationNotice",
    "model/rerouted",
];

/// What the server is told when the operator says no.
const DECLINED: &str = "The operator declined this.";

/// What one stdout line means to the transcript.
pub struct Logged {
    pub keep: bool,
    /// The thread the handshake's answer names.
    pub thread: Option<String>,
    /// A `turn/completed`, and the thread it is on when the line says.
    pub turn_completed: Option<Option<String>>,
}

pub fn logged(line: &str) -> Logged {
    let none = Logged { keep: false, thread: None, turn_completed: None };
    let Ok(Value::Object(msg)) = serde_json::from_str::<Value>(line.trim()) else {
        return none;
    };
    if let Some(method) = msg.get("method").and_then(Value::as_str) {
        if msg.get("id").is_some_and(|id| !id.is_null()) {
            return none;
        }
        let on = msg.get("params").and_then(|p| p.get("threadId")).and_then(Value::as_str);
        return Logged {
            keep: CONVERSATION.contains(&method),
            thread: None,
            turn_completed: (method == "turn/completed").then(|| on.map(String::from)),
        };
    }
    let thread = msg
        .get("result")
        .and_then(|r| r.get("thread"))
        .filter(|t| t.is_object())
        .map(|t| t.get("id").and_then(Value::as_str).unwrap_or_default().to_string());
    Logged { keep: thread.is_some(), thread: thread.filter(|id| !id.is_empty()), turn_completed: None }
}

/// A turn that failed before the server could say so, as the line the
/// server ends a failed turn with: the chat reads it as any other.
pub fn failed_turn(thread: Option<&str>, why: &str) -> String {
    let mut params = Map::new();
    if let Some(thread) = thread {
        params.insert("threadId".into(), json!(thread));
    }
    params.insert("turn".into(), json!({"status": "failed", "error": {"message": why}}));
    dart_json(&json!({"jsonrpc": "2.0", "method": "turn/completed", "params": params}))
}

/// The approval requests the operator can answer: the words for each, and
/// whether it offers an allow for the rest of the session.
fn approval_kind(method: &str) -> Option<(&'static str, bool)> {
    match method {
        "item/commandExecution/requestApproval" | "execCommandApproval" => Some(("Run a command", true)),
        "item/fileChange/requestApproval" | "applyPatchApproval" => Some(("Edit files", true)),
        "item/permissions/requestApproval" => Some(("Grant extra access", false)),
        _ => None,
    }
}

/// The reply body differs per method.
fn approval_reply(method: &str, allow: bool, remember: bool) -> Value {
    match method {
        "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
            let decision = match (allow, remember) {
                (true, true) => "acceptForSession",
                (true, false) => "accept",
                _ => "decline",
            };
            json!({"decision": decision})
        }
        "execCommandApproval" | "applyPatchApproval" => match (allow, remember) {
            (true, true) => json!({"decision": "approved_for_session"}),
            (true, false) => json!({"decision": "approved"}),
            _ => json!({"decision": {"denied": {"rejection": DECLINED}}}),
        },
        // No grant: refused, or allowed for the turn as requested, never widened.
        _ => json!({"permissions": {}}),
    }
}

/// One request the server waits on the operator for.
struct Asked {
    key: String,
    rpc_id: Value,
    method: String,
    label: &'static str,
    can_remember: bool,
    input: Value,
    reason: Option<String>,
}

/// The operator's words for a turn, and what it runs on.
pub struct Turn {
    pub text: String,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The conversation is compacted in place of a turn; the text is unused.
    pub compact: bool,
}

/// Where the answer to an [Driver::ask] goes.
pub type Answer = tokio::sync::oneshot::Sender<Result<Value, String>>;

enum Stage {
    Initializing(i64),
    Resuming(i64),
    Starting(i64),
    Ready,
    Failed,
}

/// What the driver wants done after a line or an action.
#[derive(Default)]
pub struct Step {
    /// Lines for the server's stdin, each ending in a newline.
    pub write: Vec<String>,
    /// Lines for the transcript that the server never printed.
    pub record: Vec<String>,
    /// The handshake failed: the server is of no use and should go.
    pub failed: bool,
}

pub struct Driver {
    next_id: i64,
    stage: Stage,
    cwd: String,
    resume: Option<String>,
    /// "Ask each time": the server asks before commands and edits.
    ask: bool,
    thread: Option<String>,
    turn: Option<String>,
    turn_request: Option<i64>,
    turn_open: bool,
    /// Stop was pressed before the turn had an id to stop.
    stop_wanted: bool,
    /// Turns waiting for the handshake, or for the turn in flight.
    waiting: VecDeque<Turn>,
    /// Turns sent into the one in flight, by request id, until the server takes them.
    steers: HashMap<i64, Turn>,
    approvals: Vec<Asked>,
    /// Questions asked of the server outside any turn, by request id.
    asked: HashMap<i64, Answer>,
}

impl Driver {
    /// A driver for a server just started in [cwd], and its first line.
    pub fn start(cwd: String, resume: Option<String>, ask: bool) -> (Driver, String) {
        let mut driver = Driver {
            next_id: 0,
            stage: Stage::Failed,
            cwd,
            resume,
            ask,
            thread: None,
            turn: None,
            turn_request: None,
            turn_open: false,
            stop_wanted: false,
            waiting: VecDeque::new(),
            steers: HashMap::new(),
            approvals: Vec::new(),
            asked: HashMap::new(),
        };
        let mut capabilities = json!({"optOutNotificationMethods": OPT_OUT});
        // The granular approval policy needs the experimental API.
        if ask {
            capabilities["experimentalApi"] = json!(true);
        }
        let (id, line) = driver.request(
            "initialize",
            json!({
                "clientInfo": {"name": "commandslate", "title": "CommandSlate", "version": "1"},
                "capabilities": capabilities,
            }),
        );
        driver.stage = Stage::Initializing(id);
        (driver, line)
    }

    fn request(&mut self, method: &str, params: Value) -> (i64, String) {
        self.next_id += 1;
        let mut message = json!({"jsonrpc": "2.0", "id": self.next_id, "method": method});
        // A method that takes nothing is sent with no params at all.
        if !params.is_null() {
            message["params"] = params;
        }
        (self.next_id, format!("{}\n", dart_json(&message)))
    }

    fn answer(id: &Value, result: Value) -> String {
        format!("{}\n", dart_json(&json!({"jsonrpc": "2.0", "id": id, "result": result})))
    }

    /// Full access asks nothing. Asking uses the granular policy: before
    /// sandboxed commands and edits, and when a tool asks to escalate.
    fn approval_policy(&self) -> Value {
        if !self.ask {
            return json!("never");
        }
        json!({"granular": {
            "sandbox_approval": true,
            "request_permissions": true,
            "rules": true,
            "mcp_elicitations": false,
            "skill_approval": false,
        }})
    }

    fn open_thread(&mut self) -> String {
        let policy = self.approval_policy();
        match self.resume.take() {
            Some(thread) => {
                let params = json!({
                    "threadId": thread,
                    "cwd": self.cwd,
                    "excludeTurns": true,
                    "approvalPolicy": policy,
                });
                let (id, line) = self.request("thread/resume", params);
                self.stage = Stage::Resuming(id);
                line
            }
            None => {
                let params = json!({"cwd": self.cwd, "approvalPolicy": policy});
                let (id, line) = self.request("thread/start", params);
                self.stage = Stage::Starting(id);
                line
            }
        }
    }

    /// The operator's turn: started now, or once the server is ready for it.
    pub fn turn(&mut self, turn: Turn) -> Step {
        let mut step = Step::default();
        if matches!(self.stage, Stage::Ready) && !self.turn_open {
            step.write.push(self.start_turn(turn));
        } else {
            self.waiting.push_back(turn);
        }
        step
    }

    /// The operator's turn sent into the turn in flight (`turn/steer`).
    /// With no turn to join, or
    /// one stopping, it is an ordinary turn; a steer the server refuses waits
    /// for the next turn.
    pub fn steer(&mut self, turn: Turn) -> Step {
        let joinable = matches!(self.stage, Stage::Ready) && self.turn_open && !self.stop_wanted && !turn.compact;
        let (Some(thread), Some(current)) = (self.thread.clone(), self.turn.clone().filter(|_| joinable)) else {
            return self.turn(turn);
        };
        let input = json!([{"type": "text", "text": turn.text, "text_elements": []}]);
        let params = json!({"threadId": thread, "expectedTurnId": current, "input": input});
        let (id, line) = self.request("turn/steer", params);
        self.steers.insert(id, turn);
        Step { write: vec![line], ..Step::default() }
    }

    /// The thread the server has open, once the handshake named it.
    pub fn thread(&self) -> Option<&str> {
        self.thread.as_deref()
    }

    /// A question for the server outside any turn, answered to [reply]. None
    /// before the handshake is over: there is nobody to ask yet.
    pub fn ask(&mut self, method: &str, params: Value, reply: Answer) -> Option<String> {
        if !matches!(self.stage, Stage::Ready) {
            return None;
        }
        let (id, line) = self.request(method, params);
        self.asked.insert(id, reply);
        Some(line)
    }

    fn start_turn(&mut self, turn: Turn) -> String {
        let mut params = Map::new();
        params.insert("threadId".into(), json!(self.thread));
        if !turn.compact {
            let input = json!([{"type": "text", "text": turn.text, "text_elements": []}]);
            params.insert("input".into(), input);
            for (key, value) in [("model", turn.model), ("effort", turn.effort)] {
                if let Some(value) = value.filter(|v| !v.is_empty()) {
                    params.insert(key.into(), json!(value));
                }
            }
        }
        // Compaction runs as a turn of its own: the same started and completed lines close it.
        let method = if turn.compact { "thread/compact/start" } else { "turn/start" };
        let (id, line) = self.request(method, Value::Object(params));
        self.turn_request = Some(id);
        self.turn_open = true;
        self.turn = None;
        self.stop_wanted = false;
        line
    }

    /// Stops the turn in flight, once: the server ends it with `turn/completed`.
    pub fn interrupt(&mut self) -> Step {
        let mut step = Step::default();
        if !self.turn_open || self.stop_wanted {
            return step;
        }
        self.stop_wanted = true;
        step.write.extend(self.interrupt_line());
        step
    }

    /// None until `turn/start` has answered with the turn's id.
    fn interrupt_line(&mut self) -> Option<String> {
        let (thread, turn) = (self.thread.clone()?, self.turn.clone()?);
        let params = json!({"threadId": thread, "turnId": turn});
        Some(self.request("turn/interrupt", params).1)
    }

    fn close_turn(&mut self, step: &mut Step) {
        self.turn_open = false;
        self.turn = None;
        self.turn_request = None;
        self.stop_wanted = false;
        self.approvals.clear();
        if let Some(next) = self.waiting.pop_front() {
            step.write.push(self.start_turn(next));
        }
    }

    fn fail(&mut self, step: &mut Step, why: &str) {
        self.stage = Stage::Failed;
        self.waiting.clear();
        self.steers.clear();
        self.turn_open = false;
        step.record.push(failed_turn(self.thread.as_deref(), why));
        step.failed = true;
    }

    /// Takes one stdout line of the server.
    pub fn take(&mut self, line: &[u8]) -> Step {
        let mut step = Step::default();
        let parsed = std::str::from_utf8(line).ok().and_then(|text| serde_json::from_str::<Value>(text.trim()).ok());
        let Some(Value::Object(msg)) = parsed else {
            return step;
        };
        let id = msg.get("id").filter(|id| !id.is_null());
        let empty = Map::new();
        let params = msg.get("params").and_then(Value::as_object).unwrap_or(&empty);
        match (msg.get("method").and_then(Value::as_str), id) {
            (Some(method), Some(id)) => step.write.extend(self.server_request(id, method, params)),
            (Some(method), None) => self.notification(&mut step, method, params),
            (None, Some(id)) => {
                let error = msg.get("error").filter(|e| !e.is_null()).map(|e| {
                    let words = e.get("message").and_then(Value::as_str).unwrap_or_default();
                    if words.is_empty() {
                        "codex error".to_string()
                    } else {
                        words.to_string()
                    }
                });
                let result = msg.get("result").cloned().unwrap_or(Value::Null);
                if let Some(id) = id.as_i64() {
                    self.response(&mut step, id, error.map_or(Ok(result), Err));
                }
            }
            (None, None) => {}
        }
        step
    }

    fn response(&mut self, step: &mut Step, id: i64, answer: Result<Value, String>) {
        match self.stage {
            Stage::Initializing(asked) if asked == id => match answer {
                Ok(_) => {
                    let ready = json!({"jsonrpc": "2.0", "method": "initialized"});
                    step.write.push(format!("{}\n", dart_json(&ready)));
                    step.write.push(self.open_thread());
                }
                Err(why) => self.fail(step, &why),
            },
            // A conversation the server no longer has is replaced by a new one.
            Stage::Resuming(asked) if asked == id && answer.is_err() => {
                step.write.push(self.open_thread());
            }
            Stage::Resuming(asked) | Stage::Starting(asked) if asked == id => {
                let thread = answer.as_ref().ok().and_then(|result| result.get("thread")?.get("id")?.as_str().filter(|id| !id.is_empty()));
                match (thread, &answer) {
                    (Some(thread), _) => {
                        self.thread = Some(thread.to_string());
                        self.stage = Stage::Ready;
                        if let Some(first) = self.waiting.pop_front() {
                            step.write.push(self.start_turn(first));
                        }
                    }
                    (None, Err(why)) => self.fail(step, &why.clone()),
                    (None, Ok(_)) => self.fail(step, "the app-server named no thread"),
                }
            }
            _ if self.steers.contains_key(&id) => {
                let turn = self.steers.remove(&id);
                // Not taken: it waits for the next turn, or starts one if this one ended.
                if let (Err(_), Some(turn)) = (answer, turn) {
                    let next = self.turn(turn);
                    step.write.extend(next.write);
                }
            }
            _ if self.turn_request == Some(id) => {
                self.turn_request = None;
                match answer {
                    Ok(result) => {
                        let turn = result.get("turn").and_then(|t| t.get("id"));
                        if let (None, Some(turn)) = (&self.turn, turn.and_then(Value::as_str)) {
                            self.turn = Some(turn.to_string());
                        }
                        if self.stop_wanted {
                            step.write.extend(self.interrupt_line());
                        }
                    }
                    Err(why) => {
                        step.record.push(failed_turn(self.thread.as_deref(), &why));
                        self.close_turn(step);
                    }
                }
            }
            _ => {
                if let Some(reply) = self.asked.remove(&id) {
                    let _ = reply.send(answer);
                }
            }
        }
    }

    fn notification(&mut self, step: &mut Step, method: &str, params: &Map<String, Value>) {
        if method == "serverRequest/resolved" {
            if let Some(rpc_id) = params.get("requestId") {
                self.approvals.retain(|a| a.rpc_id != *rpc_id);
            }
            return;
        }
        let on = params.get("threadId").and_then(Value::as_str);
        if on.is_some() && on != self.thread.as_deref() {
            return;
        }
        match method {
            "turn/started" => {
                let turn = params.get("turn").and_then(|t| t.get("id")).and_then(Value::as_str);
                if let Some(turn) = turn {
                    self.turn = Some(turn.to_string());
                }
                self.turn_open = true;
                if self.stop_wanted && self.turn_request.is_none() {
                    step.write.extend(self.interrupt_line());
                }
            }
            "turn/completed" => self.close_turn(step),
            _ => {}
        }
    }

    /// Answers a server request so it never waits. When asking, an approval
    /// waits for the operator; otherwise it fails closed. Anything else is refused.
    fn server_request(&mut self, id: &Value, method: &str, params: &Map<String, Value>) -> Option<String> {
        if let Some((label, can_remember)) = approval_kind(method) {
            if !self.ask {
                return Some(Self::answer(id, approval_reply(method, false, false)));
            }
            self.next_id += 1;
            let mut input = Map::new();
            for key in ["command", "cwd", "grantRoot"] {
                match params.get(key) {
                    Some(Value::String(s)) if !s.is_empty() => {
                        input.insert(key.into(), json!(s));
                    }
                    Some(Value::Array(parts)) if !parts.is_empty() => {
                        let words: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
                        input.insert(key.into(), json!(words.join(" ")));
                    }
                    _ => {}
                }
            }
            self.approvals.push(Asked {
                key: format!("ap{}", self.next_id),
                rpc_id: id.clone(),
                method: method.to_string(),
                label,
                can_remember,
                input: Value::Object(input),
                reason: params.get("reason").and_then(Value::as_str).filter(|r| !r.is_empty()).map(String::from),
            });
            return None;
        }
        Some(match method {
            "item/tool/requestUserInput" => Self::answer(id, json!({"answers": {}})),
            "mcpServer/elicitation/request" => Self::answer(id, json!({"action": "cancel"})),
            _ => {
                let error = json!({"code": -32601, "message": "not supported by CommandSlate"});
                format!("{}\n", dart_json(&json!({"jsonrpc": "2.0", "id": id, "error": error})))
            }
        })
    }

    /// What the chat waits on, as the wire's `ToolApproval`s.
    pub fn approvals_json(&self) -> Vec<Value> {
        self.approvals
            .iter()
            .map(|a| {
                let mut out = json!({
                    "requestId": a.key,
                    "tool": a.label,
                    "input": a.input,
                    "canRemember": a.can_remember,
                });
                if let Some(reason) = &a.reason {
                    out["reason"] = json!(reason);
                }
                out
            })
            .collect()
    }

    /// The operator's answer to [key]; None when nothing waits on it. With
    /// [remember] an allow lasts the session, which is the server's to keep.
    pub fn settle(&mut self, key: &str, allow: bool, remember: bool) -> Option<String> {
        let at = self.approvals.iter().position(|a| a.key == key)?;
        let asked = self.approvals.remove(at);
        let reply = approval_reply(&asked.method, allow, remember && asked.can_remember);
        Some(Self::answer(&asked.rpc_id, reply))
    }

    /// Settles everything that waits with nobody there to ask, allowed or
    /// declined as the workspace's unattended tool policy says; never for
    /// the session.
    pub fn settle_unattended(&mut self, allow: bool) -> Vec<String> {
        std::mem::take(&mut self.approvals).iter().map(|asked| Self::answer(&asked.rpc_id, approval_reply(&asked.method, allow, false))).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sent(line: &str) -> Value {
        serde_json::from_str(line).unwrap()
    }

    fn turn(text: &str) -> Turn {
        Turn { text: text.into(), model: Some("gpt-6.1-sol".into()), effort: None, compact: false }
    }

    /// A driver past its handshake on thread `th1`.
    fn ready(ask: bool) -> Driver {
        let (mut driver, _) = Driver::start("/repo".into(), None, ask);
        driver.take(br#"{"id":1,"result":{}}"#);
        driver.take(br#"{"id":2,"result":{"thread":{"id":"th1"}}}"#);
        driver
    }

    #[test]
    fn a_turn_sent_before_the_handshake_ends_starts_when_the_thread_is_named() {
        let (mut driver, first) = Driver::start("/repo".into(), Some("old".into()), false);
        assert_eq!(sent(&first)["method"], "initialize");
        assert!(driver.turn(turn("hello")).write.is_empty());
        let step = driver.take(br#"{"id":1,"result":{}}"#);
        assert_eq!(sent(&step.write[0])["method"], "initialized");
        let resume = sent(&step.write[1]);
        assert_eq!(resume["method"], "thread/resume");
        assert_eq!(resume["params"]["threadId"], "old");
        assert_eq!(resume["params"]["approvalPolicy"], "never");
        // The server no longer has it: a new thread, not a failure.
        let step = driver.take(br#"{"id":2,"error":{"message":"no rollout found"}}"#);
        assert_eq!(sent(&step.write[0])["method"], "thread/start");
        assert!(!step.failed);
        let step = driver.take(br#"{"id":3,"result":{"thread":{"id":"th1"}}}"#);
        let start = sent(&step.write[0]);
        assert_eq!(start["method"], "turn/start");
        assert_eq!(start["params"]["threadId"], "th1");
        assert_eq!(start["params"]["input"][0]["text"], "hello");
        assert_eq!(start["params"]["model"], "gpt-6.1-sol");
        assert!(start["params"].get("effort").is_none());
    }

    #[test]
    fn a_stop_waits_for_the_turns_id_and_a_finished_turn_starts_the_next() {
        let mut driver = ready(false);
        assert_eq!(driver.turn(turn("one")).write.len(), 1);
        assert!(driver.turn(turn("two")).write.is_empty());
        assert!(driver.interrupt().write.is_empty());
        let step = driver.take(br#"{"id":3,"result":{"turn":{"id":"tu1"}}}"#);
        let stop = sent(&step.write[0]);
        assert_eq!(stop["method"], "turn/interrupt");
        assert_eq!(stop["params"]["turnId"], "tu1");
        // Another thread's turn ending is not this one's.
        let other = br#"{"method":"turn/completed","params":{"threadId":"child","turn":{}}}"#;
        assert!(driver.take(other).write.is_empty());
        let done = br#"{"method":"turn/completed","params":{"threadId":"th1","turn":{"id":"tu1"}}}"#;
        let step = driver.take(done);
        assert_eq!(sent(&step.write[0])["params"]["input"][0]["text"], "two");
    }

    #[test]
    fn send_now_steers_the_turn_in_flight_and_a_refused_steer_waits() {
        let mut driver = ready(false);
        // No turn to join yet: an ordinary turn.
        assert_eq!(sent(&driver.steer(turn("one")).write[0])["method"], "turn/start");
        driver.take(br#"{"id":3,"result":{"turn":{"id":"tu1"}}}"#);
        let steer = sent(&driver.steer(turn("two")).write[0]);
        assert_eq!(steer["method"], "turn/steer");
        assert_eq!(steer["params"]["expectedTurnId"], "tu1");
        assert_eq!(steer["params"]["input"][0]["text"], "two");
        // Taken: nothing waits.
        assert!(driver.take(br#"{"id":4,"result":{}}"#).write.is_empty());
        assert!(driver.steer(turn("three")).write.len() == 1);
        // Refused: it goes after the turn, as a turn of its own.
        assert!(driver.take(br#"{"id":5,"error":{"message":"turn changed"}}"#).write.is_empty());
        let done = br#"{"method":"turn/completed","params":{"threadId":"th1","turn":{"id":"tu1"}}}"#;
        let next = sent(&driver.take(done).write[0]);
        assert_eq!(next["method"], "turn/start");
        assert_eq!(next["params"]["input"][0]["text"], "three");
    }

    #[test]
    fn a_failed_handshake_is_a_failed_turn_in_the_transcript() {
        let (mut driver, _) = Driver::start("/repo".into(), None, false);
        driver.turn(turn("hello"));
        let step = driver.take(br#"{"id":1,"error":{"message":"not signed in"}}"#);
        assert!(step.failed);
        let line = sent(&step.record[0]);
        assert_eq!(line["params"]["turn"]["error"]["message"], "not signed in");
        assert_eq!(logged(&step.record[0]).turn_completed, Some(None));
    }

    #[test]
    fn an_approval_waits_only_when_asking_and_is_answered_in_its_methods_shape() {
        let ask =
            br#"{"id":"r7","method":"item/commandExecution/requestApproval","params":{"command":["rm","-rf","x"],"reason":"outside the sandbox"}}"#;
        let mut quiet = ready(false);
        let declined = sent(&quiet.take(ask).write[0]);
        assert_eq!(declined["id"], "r7");
        assert_eq!(declined["result"]["decision"], "decline");
        assert!(quiet.approvals_json().is_empty());

        let mut asking = ready(true);
        assert!(asking.take(ask).write.is_empty());
        let waiting = asking.approvals_json();
        assert_eq!(waiting[0]["tool"], "Run a command");
        assert_eq!(waiting[0]["input"]["command"], "rm -rf x");
        assert_eq!(waiting[0]["reason"], "outside the sandbox");
        let key = waiting[0]["requestId"].as_str().unwrap().to_string();
        let allowed = sent(&asking.settle(&key, true, true).unwrap());
        assert_eq!(allowed["id"], "r7");
        assert_eq!(allowed["result"]["decision"], "acceptForSession");
        assert!(asking.settle(&key, true, false).is_none());

        let old = br#"{"id":9,"method":"applyPatchApproval","params":{}}"#;
        asking.take(old);
        let key = asking.approvals_json()[0]["requestId"].as_str().unwrap().to_string();
        let denied = sent(&asking.settle(&key, false, false).unwrap());
        assert_eq!(denied["result"]["decision"]["denied"]["rejection"], DECLINED);
        let unknown = sent(&asking.take(br#"{"id":10,"method":"fs/readFile","params":{}}"#).write[0]);
        assert_eq!(unknown["error"]["code"], -32601);
    }

    #[test]
    fn only_the_conversation_is_kept_and_the_handshake_names_the_thread() {
        assert!(!logged(r#"{"method":"account/updated","params":{}}"#).keep);
        assert!(!logged(r#"{"id":1,"result":{}}"#).keep);
        assert!(!logged(r#"{"id":4,"method":"execCommandApproval","params":{}}"#).keep);
        let named = logged(r#"{"id":2,"result":{"thread":{"id":"th1"}}}"#);
        assert!(named.keep);
        assert_eq!(named.thread.as_deref(), Some("th1"));
        let done = logged(r#"{"method":"turn/completed","params":{"threadId":"th1"}}"#);
        assert!(done.keep);
        assert_eq!(done.turn_completed, Some(Some("th1".to_string())));
    }
}
