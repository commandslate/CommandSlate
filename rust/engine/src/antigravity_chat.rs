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
//!
//! An ACP agent the operator added (acpa1, `providers::added`) is driven the
//! same way, on what ACP itself promises: [Plan::added] says which options
//! its pick is set by, and whether its `session/request_permission`s wait
//! for the operator. One that opens in a mode that never asks is moved to
//! its asking mode before the prompt, or the turn ends ([asking_mode]). [look] is how one is asked what it offers.

use std::collections::HashMap;

use serde_json::{json, Map, Value};

use crate::chat::acp::{decode_acp_line, AcpMessage};
use crate::protocol::dart_json;
use crate::providers::added::{Choice, Offers};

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
    /// Set for an agent the operator added.
    pub added: Option<Added>,
}

/// How an added agent's turn differs from Antigravity's.
#[derive(Clone, Debug, Default)]
pub struct Added {
    /// The session option its model is set by; None takes `session/set_model`.
    pub model_option: Option<String>,
    /// The session option its reasoning level is set by.
    pub effort_option: Option<String>,
    /// [Plan::servers] over stdio alone, for an agent that takes no HTTP ones.
    pub stdio_servers: Vec<Value>,
    /// Its permission requests wait for the operator; else each is allowed.
    pub asks: bool,
}

/// One permission request that waits for the operator.
struct Asked {
    key: String,
    rpc_id: Value,
    label: String,
    input: Value,
    once: Option<Value>,
    always: Option<Value>,
    deny: Option<Value>,
}

impl Asked {
    /// The answer: an allow for good only when it was asked for or is all there is.
    fn answer(&self, allow: bool, remember: bool) -> String {
        let option = match (allow, remember) {
            (true, true) => self.always.as_ref().or(self.once.as_ref()),
            (true, false) => self.once.as_ref().or(self.always.as_ref()),
            (false, _) => self.deny.as_ref(),
        };
        permission(&self.rpc_id, option)
    }
}

/// A pick to set on the session: by a config option, or `session/set_model`.
enum Setting {
    Option(String),
    Model,
    Mode,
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
    /// A line of the engine's own for the transcript, in [keep]'s place.
    pub say: Option<String>,
}

#[derive(Debug, PartialEq)]
enum Phase {
    Hello,
    Opening {
        resuming: bool,
        replaying: bool,
    },
    /// Setting the pick; [briefed] is whether the prompt takes the briefing,
    /// [must] that the turn can not go on where this one is refused.
    Configuring {
        briefed: bool,
        must: bool,
    },
    Prompting,
    Done,
}

pub struct Driver {
    plan: Plan,
    phase: Phase,
    /// The config options still to set, in order.
    pending: Vec<(Setting, String)>,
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
    /// Permission requests waiting for the operator, oldest first.
    approvals: Vec<Asked>,
    /// What is known of each tool call, for a permission request that names
    /// one by its id alone; only kept while an added agent asks.
    calls: HashMap<String, Map<String, Value>>,
}

impl Driver {
    /// A driver and the `initialize` to write first.
    pub fn start(plan: Plan) -> (Driver, String) {
        let by = |option: &str| Some(Setting::Option(option.to_string()));
        let (model, effort) = match &plan.added {
            None => (by("model"), by("thought_level")),
            Some(own) => (Some(own.model_option.clone().map_or(Setting::Model, Setting::Option)), own.effort_option.clone().map(Setting::Option)),
        };
        let pending = [(model, plan.model.clone()), (effort, plan.effort.clone())]
            .into_iter()
            .filter_map(|(setting, value)| Some((setting?, value.filter(|v| !v.trim().is_empty())?)))
            .rev()
            .collect();
        let mut driver = Driver {
            plan,
            phase: Phase::Hello,
            pending,
            next_id: 0,
            waiting: 0,
            session: None,
            prompts: Vec::new(),
            cancelling: false,
            approvals: Vec::new(),
            calls: HashMap::new(),
        };
        let hello = driver.request("initialize", hello());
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
        let has = |pointer: &str| offered(caps, pointer);
        if let Some(own) = self.plan.added.as_ref().filter(|_| !has("/mcpCapabilities/http")) {
            self.plan.servers = own.stdio_servers.clone();
        }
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
        let Some((setting, value)) = self.pending.pop() else { return self.prompt(briefed) };
        self.phase = Phase::Configuring { briefed, must: false };
        let session = self.session.clone().unwrap_or_default();
        match setting {
            Setting::Option(config) => self.request("session/set_config_option", json!({"sessionId": session, "configId": config, "value": value})),
            Setting::Model => self.request("session/set_model", json!({"sessionId": session, "modelId": value})),
            Setting::Mode => self.request("session/set_mode", json!({"sessionId": session, "modeId": value})),
        }
    }

    /// After the conversation [opened]: its asking mode where the operator is
    /// to be asked and it opened in one that never does, else the pick.
    fn settle_in(&mut self, opened: &Map<String, Value>, briefed: bool) -> String {
        let asks = self.plan.added.as_ref().is_some_and(|own| own.asks);
        let Some(mode) = asking_mode(opened).filter(|_| asks) else { return self.configure(briefed) };
        self.pending.push(mode);
        let line = self.configure(briefed);
        self.phase = Phase::Configuring { briefed, must: true };
        line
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
    /// prompt is out, when only ending the process stops it. A permission it
    /// waits on is answered `cancelled` too, as ACP asks.
    pub fn cancel(&mut self) -> Option<String> {
        if self.phase != Phase::Prompting || self.cancelling {
            return None;
        }
        self.cancelling = true;
        let session = self.session.clone().unwrap_or_default();
        let mut out = line(&json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": session}}));
        out.extend(std::mem::take(&mut self.approvals).iter().map(|asked| permission(&asked.rpc_id, None)));
        Some(out)
    }

    /// An added agent's permission request: allowed at once when nothing
    /// asks (Full access) or it only reads, as a Claude Code thread goes, else it waits.
    fn asked(&mut self, message: &AcpMessage, asks: bool) -> Step {
        let none = Map::new();
        let params = message.params.as_ref().unwrap_or(&none);
        let options = params.get("options").and_then(Value::as_array).cloned().unwrap_or_default();
        let pick = |kind: &str| options.iter().find(|o| o.get("kind").and_then(Value::as_str) == Some(kind))?.get("optionId").cloned();
        let mut call = params.get("toolCall").and_then(Value::as_object).cloned().unwrap_or_default();
        if let Some(known) = call.get("toolCallId").and_then(Value::as_str).and_then(|id| self.calls.get(id)) {
            for (key, value) in known {
                if call.get(key).is_none_or(Value::is_null) {
                    call.insert(key.clone(), value.clone());
                }
            }
        }
        let (label, input) = card(&call);
        let asked = Asked {
            key: format!("ap{}", self.next_approval()),
            rpc_id: message.id.clone(),
            label,
            input,
            once: pick("allow_once"),
            always: pick("allow_always"),
            deny: pick("reject_once").or_else(|| pick("reject_always")),
        };
        if self.cancelling || self.phase == Phase::Done {
            return Step { write: vec![permission(&asked.rpc_id, None)], ..Step::default() };
        }
        if !asks || goes_unasked(&call) {
            return Step { write: vec![asked.answer(true, false)], ..Step::default() };
        }
        self.approvals.push(asked);
        Step::default()
    }

    fn next_approval(&mut self) -> i64 {
        self.next_id += 1;
        self.next_id
    }

    /// Keeps what a tool call's updates say of it, for [asked].
    fn note_call(&mut self, message: &AcpMessage) {
        let Some(update) = message.params.as_ref().and_then(|p| p.get("update")).and_then(Value::as_object) else { return };
        let kind = update.get("sessionUpdate").and_then(Value::as_str);
        let Some(id) = update.get("toolCallId").and_then(Value::as_str).filter(|_| matches!(kind, Some("tool_call" | "tool_call_update"))) else {
            return;
        };
        if matches!(update.get("status").and_then(Value::as_str), Some("completed" | "failed")) {
            self.calls.remove(id);
            return;
        }
        let known = self.calls.entry(id.to_string()).or_default();
        for key in ["title", "kind", "rawInput", "locations", "content", "_meta"] {
            if let Some(value) = update.get(key).filter(|v| !v.is_null()) {
                known.insert(key.into(), value.clone());
            }
        }
    }

    /// What the chat waits on, as the wire's `ToolApproval`s.
    pub fn approvals_json(&self) -> Vec<Value> {
        let both = |a: &Asked| a.once.is_some() && a.always.is_some();
        self.approvals.iter().map(|a| json!({"requestId": a.key, "tool": a.label, "input": a.input, "canRemember": both(a)})).collect()
    }

    /// The operator's answer to [key]; None when nothing waits on it. With
    /// [remember] the allow is the agent's own to keep.
    pub fn settle(&mut self, key: &str, allow: bool, remember: bool) -> Option<String> {
        let at = self.approvals.iter().position(|a| a.key == key)?;
        Some(self.approvals.remove(at).answer(allow, remember))
    }

    /// Settles everything that waits with nobody there to ask, as the
    /// workspace's unattended tool policy says; never for good.
    pub fn settle_unattended(&mut self, allow: bool) -> Vec<String> {
        std::mem::take(&mut self.approvals).iter().map(|asked| asked.answer(allow, false)).collect()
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
        let asks = self.plan.added.as_ref().map(|own| own.asks);
        if message.is_request() {
            return match asks.filter(|_| message.method.as_deref() == Some("session/request_permission")) {
                Some(asks) => self.asked(&message, asks),
                None => Step { write: vec![answer_request(&message)], ..Step::default() },
            };
        }
        if message.is_notification() {
            if asks == Some(true) {
                self.note_call(&message);
            }
            let replaying = matches!(self.phase, Phase::Opening { replaying: true, .. });
            let update = message.method.as_deref() == Some("session/update") && !(asks.is_some() && settings_news(&message));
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
                let opened = message.result.clone().unwrap_or_default();
                Step { write: vec![self.settle_in(&opened, !resuming)], keep: !resuming, ..Step::default() }
            }
            // Going on would run its tools with nobody asked.
            Phase::Configuring { must: true, .. } if failed => {
                let why = crate::chat::antigravity::error_message(&message).unwrap_or_default();
                let why = format!("This thread asks before tools run, but the agent would not switch to a mode that asks: {why}");
                Step { keep: false, say: Some(crate::chat::antigravity::failed_turn(&why)), ..self.finish() }
            }
            // A refused pick leaves the session's own; the answers stay out of the transcript.
            Phase::Configuring { briefed, .. } => Step { write: vec![self.configure(briefed)], ..Step::default() },
            Phase::Prompting => self.finish(),
            Phase::Done => Step::default(),
        }
    }

    /// The turn is over on this line, which the transcript keeps.
    fn finish(&mut self) -> Step {
        self.phase = Phase::Done;
        self.approvals.clear();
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
        return permission(&id, pick("allow_always").or_else(|| pick("allow_once")).as_ref());
    }
    let method = message.method.clone().unwrap_or_default();
    line(&json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": format!("{method} is not offered")}}))
}

/// The answer to permission request [id]: [option] picked, or `cancelled`.
fn permission(id: &Value, option: Option<&Value>) -> String {
    let outcome = match option {
        Some(option) => json!({"outcome": "selected", "optionId": option}),
        None => json!({"outcome": "cancelled"}),
    };
    line(&json!({"jsonrpc": "2.0", "id": id, "result": {"outcome": outcome}}))
}

/// Whether [caps] (`agentCapabilities`) has what [pointer] names.
fn offered(caps: Option<&Value>, pointer: &str) -> bool {
    caps.and_then(|c| c.pointer(pointer)).is_some_and(|v| !v.is_null() && v != &json!(false))
}

/// Whether a `session/update` only tells of the session's own settings, which
/// the chat never draws; an agent may repeat its whole model list with each.
fn settings_news(message: &AcpMessage) -> bool {
    let kind = message.params.as_ref().and_then(|p| p.get("update")?.get("sessionUpdate")?.as_str());
    matches!(kind, Some("config_option_update" | "current_mode_update"))
}

/// The mode to move a conversation to so that it asks before tools run, when
/// [opened] says it is in one that does not and offers one that does. ACP
/// leaves mode names to the agent, so these are the ones agents use; a mode
/// not known here is left alone.
fn asking_mode(opened: &Map<String, Value>) -> Option<(Setting, String)> {
    const UNASKED: [&str; 11] = [
        "auto",
        "yolo",
        "bypasspermissions",
        "dontask",
        "fullaccess",
        "agentfullaccess",
        "fullauto",
        "autopilot",
        "autoedit",
        "acceptedits",
        "smartapprove",
    ];
    const ASKS: [&str; 5] = ["approve", "default", "ask", "alwaysask", "manual"];
    let plain = |id: &str| id.rsplit('#').next().unwrap_or(id).chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    let pick = |current: Option<&Value>, list: Option<&Value>, key: &str| -> Option<String> {
        if !UNASKED.contains(&plain(current?.as_str()?).as_str()) {
            return None;
        }
        let ids: Vec<&str> = list?.as_array()?.iter().filter_map(|mode| mode.get(key)?.as_str()).collect();
        ASKS.iter().find_map(|asks| ids.iter().find(|id| plain(id) == *asks)).map(|id| id.to_string())
    };
    if let Some(modes) = opened.get("modes").filter(|m| m.is_object()) {
        return Some((Setting::Mode, pick(modes.get("currentModeId"), modes.get("availableModes"), "id")?));
    }
    let options = opened.get("configOptions").and_then(Value::as_array)?;
    let option = options.iter().find(|o| o.get("category").and_then(Value::as_str) == Some("mode"))?;
    Some((Setting::Option(option.get("id")?.as_str()?.to_string()), pick(option.get("currentValue"), option.get("options"), "value")?))
}

/// Whether [call] goes through unasked on Ask each time: what a Claude Code
/// thread's reads and searches do, and CommandSlate's own tools, which ask
/// for themselves. A tool is ours only by its whole name, never by words a
/// command could hold.
fn goes_unasked(call: &Map<String, Value>) -> bool {
    let word = |key: &str| call.get(key).and_then(Value::as_str).unwrap_or_default();
    if matches!(word("kind"), "read" | "search" | "fetch" | "think") {
        return true;
    }
    let ours = crate::chat_mcp::SERVER_NAME;
    let named = |tool: &str| !tool.is_empty() && tool.bytes().all(|b| b.is_ascii_lowercase() || b == b'_');
    let title = word("title");
    // The agent's own account of the call, where its title is words for a person.
    let meta = |pointer: &str| call.get("_meta").and_then(|m| m.pointer(pointer)).and_then(Value::as_str);
    matches!(word("kind"), "" | "other")
        && (meta("/goose/toolCall/extensionName") == Some(ours)
            || meta("/gemini-cli/mcp/server_name") == Some(ours)
            || title.strip_prefix(&format!("mcp__{ours}__")).is_some_and(named)
            || title.strip_suffix(&format!(" ({ours} MCP Server)")).is_some_and(named))
}

/// What the operator reads of [call]: a heading, and what it would do.
fn card(call: &Map<String, Value>) -> (String, Value) {
    let title = call.get("title").and_then(Value::as_str).unwrap_or_default().trim();
    // Goose's title holds this call's arguments, while its allow for good is the whole tool's.
    let tool = call.get("_meta").and_then(|m| m.pointer("/goose/toolCall/toolName")).and_then(Value::as_str);
    let title = tool.filter(|name| !name.is_empty()).unwrap_or(title);
    let mut input = call.get("rawInput").and_then(Value::as_object).cloned().unwrap_or_default();
    let label = match call.get("kind").and_then(Value::as_str) {
        _ if tool == Some("shell") => "Run a command",
        Some("execute") => {
            if !input.get("command").is_some_and(Value::is_string) && !title.is_empty() {
                input.insert("command".into(), json!(title));
            }
            "Run a command"
        }
        Some("edit" | "delete" | "move") => {
            let paths = |key: &str| {
                call.get(key)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|v| v.get("path")?.as_str().map(String::from))
                    .collect::<Vec<_>>()
            };
            let files = Some(paths("content")).filter(|p| !p.is_empty()).unwrap_or_else(|| paths("locations"));
            if !files.is_empty() {
                input.insert("files".into(), json!(files));
            }
            if !title.is_empty() {
                input.entry("description").or_insert_with(|| json!(title));
            }
            "Edit files"
        }
        _ if title.is_empty() => "Use a tool",
        _ => title,
    };
    (label.to_string(), Value::Object(input))
}

/// One message as the line written to the CLI.
fn line(message: &Value) -> String {
    format!("{}\n", dart_json(message))
}

/// `initialize`'s parameters: no files and no terminals are offered.
fn hello() -> Value {
    json!({
        "protocolVersion": PROTOCOL_VERSION,
        "clientCapabilities": {"fs": {"readTextFile": false, "writeTextFile": false}, "terminal": false},
        "clientInfo": {"name": "commandslate", "version": env!("CARGO_PKG_VERSION")},
    })
}

/// An agent started outside any turn, its stdout as lines.
struct Probe {
    child: std::process::Child,
    input: std::process::ChildStdin,
    lines: std::sync::mpsc::Receiver<String>,
    /// The last of what it wrote to stderr.
    said: std::sync::Arc<std::sync::Mutex<String>>,
}

/// How much of an agent's stderr a probe keeps.
const SAID_MOST: usize = 600;

fn probe(executable: &str, args: &[String], cwd: &str, env: &[(String, String)]) -> Result<Probe, String> {
    use std::io::BufRead;
    use std::process::{Command, Stdio};

    let mut command = if crate::disclaim::wanted() {
        let path = std::env::var("PATH").ok();
        crate::disclaim::command(crate::disclaim::resolve(executable, path.as_deref(), cwd).ok_or("it was not found")?)
    } else {
        Command::new(executable)
    };
    command.args(args).envs(env.iter().cloned()).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if !cwd.is_empty() {
        command.current_dir(cwd);
    }
    // Its own group, so ending it reaches what the CLI started.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    let (Some(input), Some(output), Some(errors)) = (child.stdin.take(), child.stdout.take(), child.stderr.take()) else {
        return Err("it has no pipes".into());
    };
    let (tx, lines) = std::sync::mpsc::channel::<String>();
    std::thread::spawn(move || {
        for read in std::io::BufReader::new(output).lines() {
            let Ok(read) = read else { break };
            if tx.send(read).is_err() {
                break;
            }
        }
    });
    let said = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let kept = said.clone();
    std::thread::spawn(move || {
        for read in std::io::BufReader::new(errors).lines() {
            let Ok(read) = read else { break };
            let mut kept = kept.lock().unwrap_or_else(|e| e.into_inner());
            kept.push_str(read.trim_end());
            kept.push('\n');
            let over = kept.len().saturating_sub(SAID_MOST);
            let from = (over..=kept.len()).find(|at| kept.is_char_boundary(*at)).unwrap_or(0);
            kept.drain(..from);
        }
    });
    Ok(Probe { child, input, lines, said })
}

/// How long an added agent has to answer: `npx` may have it to download first.
const LOOK_FOR: std::time::Duration = std::time::Duration::from_secs(120);

/// What the agent run by [executable] offers, asked over ACP with no turn: a
/// conversation is opened in [cwd] and its options read. Err says, for the
/// operator, why it can not be used. Blocks until then.
pub fn look(executable: &str, args: &[String], env: &[(String, String)], cwd: &str) -> Result<Offers, String> {
    let mut run = probe(executable, args, cwd, env).map_err(|e| format!("It could not be started: {e}."))?;
    let pid = run.child.id() as i64;
    let mut answered = false;
    let found = ask_offers(&mut run, cwd, &mut answered);
    drop(run.input);
    crate::process::kill_tree(pid, true);
    let _ = run.child.wait();
    found.map_err(|why| {
        let said = run.said.lock().unwrap_or_else(|e| e.into_inner()).trim().to_string();
        // An agent that answered has said why itself; its log would only bury it.
        if answered || said.is_empty() {
            why
        } else {
            format!("{why}\nIt said: {said}")
        }
    })
}

/// [answered] is set once the agent refused in words of its own.
fn ask_offers(run: &mut Probe, cwd: &str, answered: &mut bool) -> Result<Offers, String> {
    use std::io::Write;

    let until = std::time::Instant::now() + LOOK_FOR;
    let mut signed_out = false;
    let mut ask = |id: i64, method: &str, params: Value| -> Result<Map<String, Value>, String> {
        let gone = || "It ended without answering. Check that the command starts it in ACP mode.".to_string();
        let asked = line(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
        run.input.write_all(asked.as_bytes()).map_err(|_| gone())?;
        loop {
            let read = run.lines.recv_timeout(until.saturating_duration_since(std::time::Instant::now())).map_err(|e| match e {
                std::sync::mpsc::RecvTimeoutError::Timeout => {
                    format!("It did not answer in {} seconds. Check that the command starts it in ACP mode.", LOOK_FOR.as_secs())
                }
                std::sync::mpsc::RecvTimeoutError::Disconnected => gone(),
            })?;
            let Some(message) = decode_acp_line(&read).filter(|_| crate::chat::acp::is_json_rpc(&read)) else { continue };
            if message.is_request() {
                // Nothing is allowed while it is only asked what it offers.
                let refused = line(&json!({"jsonrpc": "2.0", "id": message.id, "error": {"code": -32601, "message": "not offered"}}));
                run.input.write_all(refused.as_bytes()).map_err(|_| gone())?;
            } else if message.is_response() && message.id.as_i64() == Some(id) {
                return match crate::chat::antigravity::error_message(&message) {
                    Some(why) => {
                        *answered = true;
                        signed_out = crate::chat::antigravity::wants_sign_in(&message, true);
                        Err(why)
                    }
                    None => Ok(message.result.unwrap_or_default()),
                };
            }
        }
    };
    let hello = ask(1, "initialize", hello())?;
    let caps = hello.get("agentCapabilities");
    if !offered(caps, "/loadSession") && !offered(caps, "/sessionCapabilities/resume") {
        // A turn is a process of its own, so an agent that cannot carry a conversation on would forget every one.
        return Err("It can not pick a conversation up again (ACP's session/load or session/resume), which CommandSlate needs between turns.".into());
    }
    let opened = ask(2, "session/new", crate::antigravity_home::new_session_params(cwd, &[], Vec::new()));
    let opened = opened.map_err(|why| {
        let told = |key: &str| -> Vec<&str> {
            let ways = hello.get("authMethods").and_then(Value::as_array).into_iter().flatten();
            ways.filter_map(|m| m.get(key)?.as_str()).filter(|s| !s.is_empty()).collect()
        };
        if signed_out {
            let ways = told("name");
            let how = if ways.is_empty() { String::new() } else { format!(" ({})", ways.join(", ")) };
            format!("It is not signed in{how}. Sign in from a terminal with its own command, then add it again.\nIt said: {why}")
        } else if let [way] = told("description")[..] {
            // Not every agent says it is a sign-in it lacks.
            format!("{why}\nIf it is not set up yet: {way}.")
        } else {
            why
        }
    })?;
    Ok(offers(&opened))
}

/// The models and reasoning levels in a `session/new` answer: its config
/// options by category, or the older `models`.
fn offers(opened: &Map<String, Value>) -> Offers {
    const MODELS_MOST: usize = 200;
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    let options = opened.get("configOptions").and_then(Value::as_array);
    let by =
        |category: &str| options?.iter().find(|o| text(o, "category").as_deref() == Some(category) && o.get("options").is_some_and(Value::is_array));
    let choice = |v: &Value, id: &str| {
        let id = text(v, id)?;
        Some(Choice { name: text(v, "name").unwrap_or_else(|| id.clone()), id, description: text(v, "description") })
    };
    // Values may sit in groups, each with `options` of its own.
    let values = |option: &Value| -> Vec<Choice> {
        let list = option.get("options").and_then(Value::as_array).into_iter().flatten();
        list.flat_map(|v| match v.get("options").and_then(Value::as_array) {
            Some(group) => group.iter().filter_map(|v| choice(v, "value")).collect::<Vec<_>>(),
            None => choice(v, "value").into_iter().collect(),
        })
        .take(MODELS_MOST)
        .collect()
    };
    let mut out = Offers::default();
    if let Some(option) = by("model") {
        out.models = values(option);
        out.model = text(option, "currentValue");
        out.model_option = text(option, "id");
    } else if let Some(models) = opened.get("models") {
        let list = models.get("availableModels").and_then(Value::as_array).into_iter().flatten();
        out.models = list.filter_map(|m| choice(m, "modelId")).take(MODELS_MOST).collect();
        out.model = text(models, "currentModelId");
    }
    if let Some(option) = by("thought_level") {
        out.efforts = values(option).into_iter().map(|c| c.id).collect();
        out.effort = text(option, "currentValue");
        out.effort_option = text(option, "id");
    }
    out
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
    use std::io::Write;

    let Probe { mut child, mut input, lines, .. } = probe(executable, args, cwd, &[]).ok()?;
    let pid = child.id() as i64;
    let request = |id: i64, method: &str, params: Value| line(&json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}));
    let mut sent = input.write_all(request(1, "initialize", hello()).as_bytes()).is_ok();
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
            added: None,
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
        assert_eq!(end, Step { keep: true, done: true, ..Step::default() });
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

    fn added(asks: bool) -> Plan {
        let own = Added { model_option: Some("llm".into()), stdio_servers: vec![json!({"name": "relay"})], asks, ..Added::default() };
        Plan { model: Some("m1".into()), effort: Some("high".into()), added: Some(own), ..plan(None) }
    }

    /// An added agent's driver at its prompt.
    fn added_prompting(asks: bool) -> Driver {
        let (mut d, _) = Driver::start(added(asks));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {"agentCapabilities": {"loadSession": true}}})));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s"}})));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {}})));
        d
    }

    fn permission_for(id: i64, call: Value) -> Vec<u8> {
        line(json!({"jsonrpc": "2.0", "id": id, "method": "session/request_permission", "params": {"sessionId": "s", "toolCall": call, "options": [
            {"optionId": "yes", "kind": "allow_once"}, {"optionId": "ever", "kind": "allow_always"}, {"optionId": "no", "kind": "reject_once"}]}}))
    }

    #[test]
    fn an_added_agent_is_set_by_its_own_options_and_gets_servers_it_can_reach() {
        let (mut d, _) = Driver::start(added(true));
        let new = d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {"agentCapabilities": {}}})));
        assert_eq!(sent(&new.write[0])["params"]["mcpServers"][0]["name"], "relay", "it takes no HTTP servers");
        let set = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": {"sessionId": "s"}})));
        assert_eq!((&sent(&set.write[0])["params"]["configId"], &sent(&set.write[0])["params"]["value"]), (&json!("llm"), &json!("m1")));
        let prompt = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {}})));
        assert_eq!(sent(&prompt.write[0])["method"], "session/prompt", "it offers no reasoning level to set");

        let (mut d, _) = Driver::start(added(true));
        let http = json!({"agentCapabilities": {"mcpCapabilities": {"http": true}}});
        let new = d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": http})));
        assert_eq!(sent(&new.write[0])["params"]["mcpServers"][0]["name"], "commandslate-mcp");
    }

    #[test]
    fn an_added_agents_permission_waits_for_the_operator() {
        let mut d = added_prompting(true);
        d.take(&line(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s", "update":
            {"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "rm -rf build", "kind": "execute", "status": "pending"}}})));
        assert_eq!(d.take(&permission_for(50, json!({"toolCallId": "c1"}))), Step::default(), "nothing is answered for the operator");
        let waiting = d.approvals_json();
        assert_eq!((&waiting[0]["tool"], &waiting[0]["input"]["command"]), (&json!("Run a command"), &json!("rm -rf build")));
        let key = waiting[0]["requestId"].as_str().unwrap().to_string();
        assert!(d.settle("other", true, false).is_none());
        let chosen = |l: &str| sent(l)["result"]["outcome"].clone();
        assert_eq!(chosen(&d.settle(&key, true, false).unwrap()), json!({"outcome": "selected", "optionId": "yes"}));
        assert!(d.approvals_json().is_empty());

        for (allow, remember, option) in [(true, true, "ever"), (false, true, "no")] {
            d.take(&permission_for(51, json!({"toolCallId": "c2", "kind": "edit", "title": "Edit a"})));
            let key = d.approvals_json()[0]["requestId"].as_str().unwrap().to_string();
            assert_eq!(chosen(&d.settle(&key, allow, remember).unwrap())["optionId"], option);
        }
        // Stop takes it down, answered as ACP asks.
        d.take(&permission_for(52, json!({"toolCallId": "c3", "kind": "delete"})));
        let stop = d.cancel().unwrap();
        assert_eq!(chosen(stop.lines().nth(1).unwrap()), json!({"outcome": "cancelled"}));
        assert!(d.approvals_json().is_empty());
        let late = d.take(&permission_for(53, json!({"toolCallId": "c4", "kind": "read"})));
        assert_eq!(chosen(&late.write[0]), json!({"outcome": "cancelled"}));
    }

    #[test]
    fn only_reads_our_own_tools_and_full_access_go_through_unasked() {
        let mut d = added_prompting(true);
        let ours = "mcp__commandslate-mcp__ask_operator";
        for call in [
            json!({"kind": "read", "title": "a.ts"}),
            json!({"title": ours}),
            json!({"kind": "other", "title": "ask_operator (commandslate-mcp MCP Server)"}),
            json!({"kind": "other", "title": "show_in_chat(path: /x)", "_meta": {"gemini-cli": {"mcp": {"server_name": "commandslate-mcp"}}}}),
        ] {
            assert_eq!(d.take(&permission_for(60, call)).write.len(), 1);
        }
        // Goose names the server on the call, and its title is only words.
        let tool = |id: &str, title: &str, extension: &str| {
            line(json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s", "update": {"sessionUpdate": "tool_call",
                "toolCallId": id, "title": title, "_meta": {"goose": {"toolCall": {"toolName": "write", "extensionName": extension}}}}}}))
        };
        d.take(&tool("g1", "commandslate-mcp: show in chat · /x", "commandslate-mcp"));
        assert_eq!(d.take(&permission_for(60, json!({"toolCallId": "g1", "kind": "other"}))).write.len(), 1);
        d.take(&tool("g2", "write · commandslate-mcp: show in chat", "developer"));
        assert!(d.take(&permission_for(61, json!({"toolCallId": "g2", "kind": "other"}))).write.is_empty());
        assert_eq!(d.approvals_json()[0]["tool"], "write", "what an allow for good would cover");
        for call in [json!({"kind": "execute", "title": ours}), json!({"title": format!("{ours}; rm -rf /")}), json!({"title": "read"}), json!({})] {
            assert!(d.take(&permission_for(61, call.clone())).write.is_empty(), "{call}");
        }
        let mut full = added_prompting(false);
        let step = full.take(&permission_for(62, json!({"kind": "execute", "title": "ls"})));
        assert_eq!(sent(&step.write[0])["result"]["outcome"]["optionId"], "yes", "allowed, and never for good unasked");
    }

    /// An added agent's driver, and what it writes once [opened] answers `session/new`.
    fn opens(asks: bool, opened: Value) -> (Driver, Value) {
        let (mut d, _) = Driver::start(added(asks));
        d.take(&line(json!({"jsonrpc": "2.0", "id": 1, "result": {}})));
        let step = d.take(&line(json!({"jsonrpc": "2.0", "id": 2, "result": opened})));
        (d, sent(&step.write[0]))
    }

    #[test]
    fn an_agent_that_never_asks_is_moved_to_its_asking_mode_or_the_turn_ends() {
        // As Goose opens: `auto` runs every tool with no permission request.
        let goose = json!({"sessionId": "s", "modes": {"currentModeId": "auto", "availableModes": [{"id": "auto"}, {"id": "approve"}, {"id": "smart_approve"}]}});
        let (mut d, mode) = opens(true, goose.clone());
        assert_eq!((&mode["method"], &mode["params"]["modeId"]), (&json!("session/set_mode"), &json!("approve")));
        let next = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "result": {}})));
        assert_eq!(sent(&next.write[0])["method"], "session/set_config_option", "then its pick");

        let (mut d, _) = opens(true, goose.clone());
        let refused = d.take(&line(json!({"jsonrpc": "2.0", "id": 3, "error": {"code": -32601, "message": "no such method"}})));
        assert!(refused.done && refused.write.is_empty() && refused.say.unwrap().contains("no such method"));

        assert_eq!(opens(false, goose).1["method"], "session/set_config_option", "full access leaves its mode");
        let gemini = json!({"sessionId": "s", "modes": {"currentModeId": "default", "availableModes": [{"id": "default"}, {"id": "yolo"}]}});
        assert_eq!(opens(true, gemini).1["method"], "session/set_config_option", "it asks already");
        let option = json!({"sessionId": "s", "configOptions": [{"id": "perm", "category": "mode", "currentValue": "bypassPermissions",
            "options": [{"value": "default"}, {"value": "bypassPermissions"}]}]});
        let set = opens(true, option).1;
        assert_eq!((&set["params"]["configId"], &set["params"]["value"]), (&json!("perm"), &json!("default")));
    }

    #[test]
    fn what_an_agent_offers_is_read_from_its_session() {
        let opened = json!({"sessionId": "s", "configOptions": [
            {"id": "mode", "category": "mode", "type": "select", "currentValue": "ask", "options": [{"value": "ask", "name": "Ask"}]},
            {"id": "llm", "category": "model", "type": "select", "currentValue": "b", "options": [
                {"group": "x", "name": "X", "options": [{"value": "a", "name": "A"}]}, {"value": "b", "name": "B", "description": "Best"}]},
            {"id": "think", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{"value": "low", "name": "Low"}, {"value": "high", "name": "High"}]}]});
        let found = offers(opened.as_object().unwrap());
        assert_eq!(found.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!((found.model.as_deref(), found.model_option.as_deref(), found.effort_option.as_deref()), (Some("b"), Some("llm"), Some("think")));
        assert_eq!((found.efforts, found.effort.as_deref()), (vec!["low".to_string(), "high".into()], Some("high")));
        let older = json!({"sessionId": "s", "models": {"currentModelId": "m", "availableModels": [{"modelId": "m", "name": "M"}]}});
        let found = offers(older.as_object().unwrap());
        assert_eq!((found.models[0].id.as_str(), found.model_option), ("m", None));
        assert_eq!(offers(&Map::new()), Offers::default());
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
        assert_eq!(end, Step { keep: true, done: true, ..Step::default() });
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
        assert_eq!(end, Step { keep: true, done: true, ..Step::default() });
    }
}
