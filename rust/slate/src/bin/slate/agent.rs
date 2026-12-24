//! The loop: ask the model, run the tools it calls, and again until it calls
//! none. What happens goes out as Claude Code's `stream-json` lines.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

use crate::api::{Api, Asked, Fail, Reply, Said, Usage};
use crate::mcp::Server;
use crate::session::{Session, random_hex};
use crate::tools::{Done, Tools, cut, definitions, shell};
use crate::{In, Input, Stop, Wire};

const SYSTEM: &str = include_str!("system.txt");
/// The window of a model nobody gave a figure for.
const WINDOW: u64 = 128_000;
/// The part of the window a conversation may fill before it is summarised.
const FULL: f64 = 0.8;
/// The same call with the same result, so many times in a row, ends the turn.
const REPEATS: usize = 5;
/// How often one turn is sent on for what it left undone.
const FINISH_CHECKS: usize = 3;
const FINISH: &str = "[An automatic check, not the user] Before you finish, this is still open:";
/// Characters of one project's AGENTS.md or CLAUDE.md.
const NOTES_MAX: usize = 20_000;

const SUMMARISE: &str = "The conversation is about to be replaced by your summary of it, so that it fits. \
Call no tool. Write what you need to go on: what the user asked for, in their words where it matters; \
what was decided and why; which files were read and changed, with paths; commands run and what came out; \
what failed; and what is left to do. Leave out what no longer matters.";
/// What a summarised conversation starts with, around the summary and the user's last message.
const SUMMARY: &str = "Your summary of the conversation until now:\n\n";
const LAST: &str = "\n\nThe user's last message was:\n\n";
const GO_ON: &str = "\n\nGo on from there. Do not do again what is done.";
const CUT: &str = "[An automatic check, not the user] Your reply was cut off at the output limit. Go on exactly where it stopped.";

#[derive(Clone, Copy, PartialEq)]
pub enum Mode {
    /// Asks before it changes a file or runs a command.
    Ask,
    /// Changes files in its own folders unasked.
    AcceptEdits,
    Bypass,
}

pub struct Agent {
    pub api: Api,
    pub model: String,
    /// Sent as `reasoning_effort`, which not every model takes.
    pub effort: Option<String>,
    /// The window from the config; else the model's server is asked.
    pub window: Option<u64>,
    /// The config's window, which stands whatever the model.
    pub set_window: Option<u64>,
    /// The most replies one turn may take.
    pub max_steps: Option<usize>,
    pub system: String,
    pub session: Session,
    pub tools: Tools,
    pub definitions: Vec<Value>,
    pub servers: Vec<Arc<Server>>,
    /// Each configured server and `connected` or `failed`.
    pub server_states: Vec<Value>,
    pub mode: Mode,
    /// Tools that never ask.
    pub allowed: BTreeSet<String>,
    /// Tools that never run, whatever the mode; `mcp__server` is all of its.
    pub denied: BTreeSet<String>,
    /// Asks over the pipe; without it, what needs asking is refused.
    pub asks: bool,
    pub hooks: Vec<Value>,
    /// Run before a turn that used tools ends; each may keep it going.
    pub stop_hooks: Vec<Value>,
    /// The steps of the plan last shown that are not completed.
    pub open_plan: Vec<String>,
    /// A tool said to end the turn: CommandSlate starts the agent again.
    pub leaving: bool,
    pub mcp_timeout: Duration,
    pub wire: Wire,
    pub input: Input,
    /// Tokens in the conversation at the last reply, and its length then.
    pub filled: (u64, usize),
}

/// CommandSlate's tools for the steps most threads take. The model gets these
/// in full: a small one does not look up a tool it knows only by name.
const EVERYDAY: [&str; 7] = ["name_thread", "name_branch", "create_project", "add_repo_to_thread", "update_plan", "ask_operator", "show_in_chat"];

/// The definitions the model gets: its own tools, the everyday ones, and two
/// that reach every other MCP tool, so a server with a hundred does not cost
/// their schemas each time.
pub fn tool_definitions(servers: &[Arc<Server>]) -> Vec<Value> {
    let mut all = definitions();
    for name in EVERYDAY {
        if let Some(tool) = servers.iter().flat_map(|s| &s.tools).find(|t| t["name"] == name) {
            all.push(json!({"type": "function", "function": {
                "name": name, "description": tool["description"], "parameters": tool["inputSchema"],
            }}));
        }
    }
    if servers.iter().any(|s| !s.tools.is_empty()) {
        all.push(json!({"type": "function", "function": {
            "name": "find_tools",
            "description": "Shows what the extra tools listed in your instructions do and the arguments they take. Use it before call_tool.",
            "parameters": {"type": "object", "properties": {
                "names": {"type": "array", "items": {"type": "string"}},
            }, "required": ["names"]},
        }}));
        all.push(json!({"type": "function", "function": {
            "name": "call_tool",
            "description": "Calls one of the extra tools listed in your instructions.",
            "parameters": {"type": "object", "properties": {
                "name": {"type": "string"},
                "arguments": {"type": "object", "additionalProperties": true},
            }, "required": ["name", "arguments"]},
        }}));
    }
    all
}

/// The tool and the arguments a `call_tool` means. Some models write the
/// arguments as text, or put the whole call inside `arguments`.
fn asked_for(mut call: Value) -> (String, Value) {
    let key = if call["arguments"].is_null() { "parameters" } else { "arguments" };
    let input = match call[key].take() {
        Value::String(text) => serde_json::from_str(&text).unwrap_or(json!({})),
        Value::Null => json!({}),
        input => input,
    };
    match call["name"].as_str() {
        Some(name) => (name.into(), input),
        None if input["name"].is_string() && (input["arguments"].is_object() || input["parameters"].is_object()) => asked_for(input),
        None => (String::new(), input),
    }
}

/// What to tell a model that left out an argument [schema] requires: the
/// arguments there are, so its next try is not a guess.
fn lacks(schema: &Value, input: &Value) -> Option<String> {
    let required = schema["required"].as_array()?;
    let missing: Vec<&str> = required.iter().filter_map(Value::as_str).filter(|key| input.get(key).is_none()).collect();
    (!missing.is_empty()).then(|| format!("Not called: {} is missing. The arguments are {}", missing.join(", "), schema["properties"]))
}

/// The instructions: the same at every request, so the model's server can
/// keep them cached.
pub fn system_prompt(tools: &Tools, servers: &[Arc<Server>], brief: Option<&str>) -> String {
    let mut out = format!("{SYSTEM}\n# Here\n- Working directory: {}\n- System: {}\n", tools.cwd.display(), std::env::consts::OS);
    for root in tools.roots.iter().skip(1) {
        out.push_str(&format!("- Also yours to work in: {}\n", root.display()));
    }
    for server in servers.iter().filter(|s| !s.tools.is_empty()) {
        let names: Vec<&str> = server.tools.iter().filter_map(|t| t["name"].as_str()).filter(|n| !EVERYDAY.contains(n)).collect();
        out.push_str(&format!("\n# Extra tools from {}, through find_tools and call_tool\n{}\n", server.name, names.join(", ")));
    }
    if let Some(brief) = brief {
        out.push_str(&format!("\n{brief}\n"));
    }
    for (path, text) in notes(&tools.roots) {
        out.push_str(&format!("\n# The project's notes, {}\n{text}\n", path.display()));
    }
    out
}

/// AGENTS.md, else CLAUDE.md, of each folder and those above it in its repo.
fn notes(roots: &[PathBuf]) -> Vec<(PathBuf, String)> {
    let mut found: Vec<(PathBuf, String)> = Vec::new();
    for root in roots {
        let top = root.ancestors().position(|d| d.join(".git").exists());
        for dir in root.ancestors().take(top.unwrap_or(0) + 1) {
            let read = |name: &str| {
                let path = dir.join(name);
                fs::read_to_string(&path).ok().map(|text| (path, text))
            };
            if let Some((path, text)) = read("AGENTS.md").or_else(|| read("CLAUDE.md"))
                && !found.iter().any(|(p, _)| *p == path)
            {
                found.push((path, text.chars().take(NOTES_MAX).collect()));
            }
        }
    }
    found
}

/// What a tool call comes to once its name and arguments are read.
struct Call {
    id: String,
    /// The name the user sees and allows: `Bash`, `mcp__server__tool`.
    name: String,
    input: Value,
    /// Why it cannot run.
    wrong: Option<String>,
    server: Option<(Arc<Server>, String)>,
}

impl Agent {
    /// Every result line has the same start.
    fn result(&self, started: Instant, steps: usize, used: Usage, end: Result<String, End>) {
        let mut line = json!({
            "type": "result",
            "subtype": "success",
            "is_error": false,
            "duration_ms": started.elapsed().as_millis() as u64,
            "num_turns": steps,
            "session_id": self.session.id,
            "usage": usage_json(used),
            "modelUsage": {self.model.clone(): {
                "inputTokens": used.prompt.saturating_sub(used.cached),
                "cacheReadInputTokens": used.cached,
                "outputTokens": used.output,
                "contextWindow": self.window.unwrap_or(WINDOW),
            }},
        });
        match end {
            Ok(text) => line["result"] = json!(text),
            Err(end) => {
                line["subtype"] = json!("error_during_execution");
                line["is_error"] = json!(true);
                let why = match end {
                    End::Stopped => {
                        line["terminal_reason"] = json!("aborted_by_user");
                        "The user stopped the turn.".into()
                    }
                    End::Failed(why) => why,
                };
                line["errors"] = json!([why]);
                line["result"] = json!(why);
            }
        }
        self.wire.line(line);
    }

    /// One turn of the user's, to its result line. Whether it went well.
    pub fn turn(&mut self, text: &str, stop: &Stop) -> bool {
        let started = Instant::now();
        if let Some(command) = text.trim().strip_prefix('/')
            && self.command(command, started, stop)
        {
            return true;
        }
        let mut names: Vec<&str> =
            self.definitions.iter().filter_map(|d| d["function"]["name"].as_str()).filter(|n| !["find_tools", "call_tool"].contains(n)).collect();
        names.sort_unstable();
        self.wire.line(json!({
            "type": "system",
            "subtype": "init",
            "session_id": self.session.id,
            "model": self.model,
            "cwd": self.tools.cwd,
            "tools": names,
            "mcp_servers": self.server_states,
            "slash_commands": COMMANDS,
        }));
        self.session.push(json!({"role": "user", "content": text}));
        let mut used = Usage::default();
        let mut steps = 0;
        (self.open_plan, self.leaving) = (Vec::new(), false);
        let end = self.work(stop, &mut used, &mut steps);
        if matches!(end, Err(End::Stopped)) {
            // Said before the stop, so it is not a turn of its own.
            while let Some(text) = self.input.before(stop) {
                self.session.push(json!({"role": "user", "content": text}));
            }
        }
        self.session.close_calls();
        let good = end.is_ok();
        self.result(started, steps, used, end);
        good
    }

    /// A command of our own; false when [text] is not one.
    fn command(&mut self, text: &str, started: Instant, stop: &Stop) -> bool {
        let (name, value) = text.split_once(' ').unwrap_or((text, ""));
        let mut used = Usage::default();
        let said = match name {
            "model" if !value.trim().is_empty() => {
                self.model = value.trim().into();
                self.window = self.set_window;
                Ok(format!("Set model to {}", self.model))
            }
            "model" => Ok(format!("The model is {}", self.model)),
            "effort" if !value.trim().is_empty() => {
                self.effort = Some(value.trim().into());
                Ok(format!("Set effort to {}", value.trim()))
            }
            "effort" => Ok(format!("The effort is {}", self.effort.as_deref().unwrap_or("the model's own"))),
            "compact" => self.compact(stop, &mut used, "manual").map(|()| "Summarised the conversation.".to_string()),
            _ => return false,
        };
        if let Ok(text) = &said {
            let mut line = self.message(vec![json!({"type": "text", "text": text})], used);
            line["local_command_run"] = json!({"command": name});
            self.wire.line(line);
        }
        if name != "compact" {
            self.wire.line(json!({
                "type": "result", "subtype": "success", "is_error": false, "num_turns": 0,
                "result": said.unwrap_or_default(), "local_command": name,
                "session_id": self.session.id,
            }));
        } else {
            self.result(started, 0, used, said);
        }
        true
    }

    fn message(&self, content: Vec<Value>, used: Usage) -> Value {
        json!({
            "type": "assistant",
            "message": {
                "id": format!("msg_{}", random_hex()),
                "type": "message",
                "role": "assistant",
                "model": self.model,
                "content": content,
                "usage": usage_json(used),
            },
            "parent_tool_use_id": null,
            "session_id": self.session.id,
        })
    }

    fn work(&mut self, stop: &Stop, total: &mut Usage, steps: &mut usize) -> Result<String, End> {
        let began = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
        let mut last = (String::new(), String::new(), 0);
        let (mut said, mut told) = (String::new(), Vec::new());
        // Replies in a row that were cut off.
        let mut cuts = 0;
        if self.window.is_none() {
            // A local model that is loaded already: its server cuts what is too long without a word.
            self.window = self.api.loaded_window(&self.model);
        }
        loop {
            while let Some(text) = self.input.joined(stop) {
                self.session.push(json!({"role": "user", "content": text}));
            }
            let window = self.window.unwrap_or(WINDOW);
            let full = (window as f64 * FULL) as u64;
            if self.base() > full {
                return Err(End::Failed(format!(
                    "The model's window of {window} tokens is too small: the instructions and tools alone take about {}. Give it a larger one, with OLLAMA_CONTEXT_LENGTH for Ollama or context_window in ~/.slate/config.json.",
                    self.base()
                )));
            }
            if self.size() > full {
                self.compact(stop, total, "auto")?;
            }
            let reply = match self.ask(stop, false) {
                Err(Fail::TooLong(_)) => {
                    self.compact(stop, total, "auto")?;
                    self.ask(stop, false)
                }
                other => other,
            };
            let reply = match reply {
                Ok(reply) => reply,
                Err(fail) => return Err(self.failed(fail)),
            };
            *steps += 1;
            add(total, reply.usage);
            let calls: Vec<Call> = reply.calls.iter().map(|asked| self.read_call(asked, reply.cut)).collect();
            self.keep(&reply, &calls);
            let last_step = self.max_steps.is_some_and(|most| *steps >= most);
            if calls.is_empty() {
                if self.input.waits(stop) {
                    continue;
                }
                let silent = reply.text.trim().is_empty();
                if cuts > 0 {
                    said.push_str(&reply.text);
                } else if !silent {
                    said = reply.text;
                }
                if last_step {
                    return Ok(said);
                }
                if reply.cut && !silent && cuts < FINISH_CHECKS {
                    cuts += 1;
                    self.session.push(json!({"role": "user", "content": CUT}));
                    continue;
                }
                cuts = 0;
                // One reply and no tool: a talk, with nothing to finish.
                let left = if silent || *steps > 1 { self.unfinished(silent, began, stop) } else { None };
                match left.filter(|left| told.len() < FINISH_CHECKS && !told.contains(left)) {
                    Some(left) => {
                        self.session.push(json!({"role": "user", "content": format!("{FINISH}\n{left}")}));
                        told.push(left);
                        continue;
                    }
                    None => return Ok(said),
                }
            }
            cuts = 0;
            for (call, asked) in calls.iter().zip(&reply.calls) {
                if stop.hit() {
                    return Err(End::Stopped);
                }
                let done = self.run(call, stop);
                self.finish(call, &done);
                self.note(call, &done);
                let same = (format!("{} {}", asked.name, asked.args), done.text);
                last = if (&last.0, &last.1) == (&same.0, &same.1) { (same.0, same.1, last.2 + 1) } else { (same.0, same.1, 1) };
                if last.2 >= REPEATS {
                    return Err(End::Failed(format!(
                        "Stopped: the model made the same {} call {REPEATS} times in a row and got the same result.",
                        call.name
                    )));
                }
            }
            if stop.hit() {
                return Err(End::Stopped);
            }
            if last_step {
                return Err(End::Failed(format!("Stopped after {steps} replies, the most --max-turns allows.")));
            }
        }
    }

    /// What a call leaves for the check at the turn's end.
    fn note(&mut self, call: &Call, done: &Done) {
        let Some((_, tool)) = call.server.as_ref().filter(|_| !done.failed) else {
            return;
        };
        if tool == "update_plan" {
            let steps = call.input["plan"].as_array().into_iter().flatten();
            self.open_plan = steps.filter(|s| s["status"] != "completed").filter_map(|s| s["step"].as_str().map(String::from)).collect();
        }
        self.leaving |= serde_json::from_str::<Value>(&done.text).is_ok_and(|said| said["next"] == "relaunch");
    }

    /// What the turn has still to do before it may end.
    fn unfinished(&self, silent: bool, began: u64, stop: &Stop) -> Option<String> {
        if self.leaving {
            return None;
        }
        let mut left = Vec::new();
        if !self.open_plan.is_empty() {
            left.push(format!("Your plan has open steps: {}. Do them, then call `update_plan`.", self.open_plan.join("; ")));
        }
        let input = json!({
            "hook_event_name": "Stop",
            "session_id": self.session.id,
            "cwd": self.tools.cwd,
            "turn_started_ms": began,
        });
        for hook in self.stop_hooks.iter().flat_map(|entry| entry["hooks"].as_array().into_iter().flatten()) {
            let (code, said, answer) = self.run_hook(hook, &input, stop);
            if code == Some(2) {
                left.push(said);
            } else if answer["decision"] == "block" {
                left.extend(answer["reason"].as_str().map(String::from));
            }
        }
        if silent {
            left.push("Your last reply was empty. Go on with the task, or tell the user the outcome.".into());
        }
        (!left.is_empty()).then(|| left.iter().map(|l| format!("- {}", l.trim().replace('\n', "\n- "))).collect::<Vec<_>>().join("\n"))
    }

    /// Runs one hook's command on [input]: its exit code, its output, and
    /// the JSON on its last line that has some.
    fn run_hook(&self, hook: &Value, input: &Value, stop: &Stop) -> (Option<i32>, String, Value) {
        let Some(command) = hook["command"].as_str() else {
            return (None, String::new(), Value::Null);
        };
        let file = std::env::temp_dir().join(format!("slate-hook-{}", random_hex()));
        let timeout = Duration::from_secs(hook["timeout"].as_u64().unwrap_or(60));
        let ended = shell(command, &self.tools.cwd, &input.to_string(), &file, timeout, stop);
        let said = fs::read_to_string(&file).unwrap_or_default();
        let _ = fs::remove_file(&file);
        let answer = said.lines().rev().find_map(|l| serde_json::from_str::<Value>(l).ok());
        (ended.ok(), said, answer.unwrap_or(Value::Null))
    }

    /// Tokens every request takes before its first message, at about four characters each.
    fn base(&self) -> u64 {
        (self.system.len() + json!(self.definitions).to_string().len()) as u64 / 4
    }

    /// Tokens the next request takes: counted at the last reply, and about
    /// four characters each for what came since.
    fn size(&self) -> u64 {
        let (counted, until) = self.filled;
        let since = self.session.messages.iter().skip(until);
        let more: usize = since.map(|m| m.to_string().len()).sum();
        let counted = if counted == 0 { self.base() } else { counted };
        counted + more as u64 / 4
    }

    /// One request. [quiet] keeps the words off the wire, for a summary.
    fn ask(&mut self, stop: &Stop, quiet: bool) -> Result<Reply, Fail> {
        let mut messages = vec![json!({"role": "system", "content": self.system})];
        messages.extend(self.session.messages.iter().cloned());
        let mut body = json!({
            "model": self.model,
            "messages": messages,
            "stream": true,
            "stream_options": {"include_usage": true},
        });
        if let Some(effort) = &self.effort {
            body["reasoning_effort"] = json!(effort);
        }
        if !self.definitions.is_empty() {
            body["tools"] = json!(self.definitions);
        }
        let (wire, id) = (&self.wire, self.session.id.clone());
        let event = |event: Value| {
            if wire.partial && !quiet {
                wire.line(json!({"type": "stream_event", "event": event, "session_id": id, "parent_tool_use_id": null}));
            }
        };
        event(json!({"type": "message_start", "message": {"usage": {"output_tokens": 0}}}));
        let delta = |delta: Value| event(json!({"type": "content_block_delta", "index": 0, "delta": delta}));
        let reply = self.api.stream(&body, stop, &mut |said| match said {
            Said::Text(text) => delta(json!({"type": "text_delta", "text": text})),
            Said::Thinking(text) => delta(json!({"type": "thinking_delta", "thinking": text})),
            Said::Retry(why, attempt) => wire.line(json!({
                "type": "system", "subtype": "api_retry", "error": why,
                "attempt": attempt, "max_retries": 3, "session_id": id,
            })),
        })?;
        event(json!({"type": "message_delta", "usage": {"output_tokens": reply.usage.output}}));
        event(json!({"type": "message_stop"}));
        if self.window.is_none() {
            let window = self.api.loaded_window(&self.model).or_else(|| self.api.listed_window(&self.model));
            self.window = Some(window.unwrap_or(WINDOW));
        }
        Ok(reply)
    }

    /// What a failed request leaves: the words said before a stop are kept.
    fn failed(&mut self, fail: Fail) -> End {
        match fail {
            Fail::Stopped(said) => {
                if !said.is_empty() {
                    self.wire.line(self.message(vec![json!({"type": "text", "text": said})], Usage::default()));
                    self.session.push(json!({"role": "assistant", "content": said}));
                }
                End::Stopped
            }
            Fail::TooLong(why) | Fail::Other(why) => End::Failed(why),
        }
    }

    /// Puts [reply] on the wire and in the conversation.
    fn keep(&mut self, reply: &Reply, calls: &[Call]) {
        let mut content = Vec::new();
        for (kind, text) in [("thinking", &reply.thinking), ("text", &reply.text)] {
            if !text.is_empty() {
                content.push(json!({"type": kind, kind: text}));
            }
        }
        for call in calls {
            content.push(json!({"type": "tool_use", "id": call.id, "name": call.name, "input": call.input}));
        }
        self.wire.line(self.message(content, reply.usage));
        let mut message = json!({"role": "assistant", "content": reply.text});
        if !calls.is_empty() {
            let made = calls.iter().zip(&reply.calls).map(|(call, asked)| {
                // Arguments that are no JSON would be refused at every later request.
                let args = serde_json::from_str::<Value>(&asked.args).map_or("{}", |_| &asked.args);
                let mut made = json!({"id": call.id, "type": "function", "function": {"name": asked.name, "arguments": args}});
                if !asked.extra.is_null() {
                    made["extra_content"] = asked.extra.clone();
                }
                made
            });
            message["tool_calls"] = made.collect();
            // A model that reasons between its calls needs that again; DeepSeek refuses the call without it.
            if !reply.thinking.is_empty() {
                message[reply.thinking_key] = json!(reply.thinking);
            }
        }
        self.session.push(message);
        if reply.usage.prompt > 0 {
            self.filled = (reply.usage.prompt + reply.usage.output, self.session.messages.len());
        }
    }

    fn find(&self, name: &str) -> Option<(Arc<Server>, String)> {
        self.servers.iter().find_map(|server| {
            let prefix = format!("mcp__{}__", server.name);
            let bare = name.strip_prefix(&prefix).unwrap_or(name);
            let has = server.tools.iter().any(|t| t["name"] == bare);
            has.then(|| (server.clone(), bare.to_string()))
        })
    }

    /// Reads [asked], of a reply that was [cut] off or not.
    fn read_call(&self, asked: &Asked, cut: bool) -> Call {
        // Our own id: some servers number each reply's calls from 0 again.
        let id = format!("call_{}", random_hex());
        let name = asked.name.as_str();
        let args = if asked.args.trim().is_empty() { "{}" } else { &asked.args };
        let mut call = Call { id, name: name.into(), input: json!({}), wrong: None, server: None };
        match serde_json::from_str::<Value>(args) {
            Ok(input) if input.is_object() => call.input = input,
            _ => {
                let why = if cut {
                    "Not run: your reply was cut off at the output limit in the middle of this call. Do it in smaller parts, such as a short Write and then Edits."
                } else {
                    "The arguments are not a JSON object."
                };
                call.wrong = Some(why.into());
                return call;
            }
        }
        let own = !EVERYDAY.contains(&name) && self.definitions.iter().any(|d| d["function"]["name"] == name);
        if own && name != "call_tool" {
            return call;
        }
        let asked = if own {
            let (asked, input) = asked_for(call.input.take());
            call.input = input;
            if asked == "find_tools" {
                call.name = asked;
                return call;
            }
            asked
        } else {
            name.to_string()
        };
        match self.find(&asked) {
            Some((server, tool)) => {
                let about = server.tools.iter().find(|t| t["name"] == tool.as_str());
                call.wrong = about.and_then(|t| lacks(&t["inputSchema"], &call.input));
                call.name = format!("mcp__{}__{tool}", server.name);
                call.server = Some((server, tool));
            }
            None => call.wrong = Some(format!("There is no tool named {asked:?}.")),
        }
        call
    }

    fn run(&mut self, call: &Call, stop: &Stop) -> Done {
        if let Some(why) = &call.wrong {
            return Done::error(why);
        }
        let named = |rule: &String| call.name == *rule || (rule.starts_with("mcp__") && call.name.starts_with(&format!("{rule}__")));
        if self.denied.iter().any(named) {
            return Done::error(format!("{} is switched off here.", call.name));
        }
        if call.name == "find_tools" {
            return self.describe(&call.input);
        }
        let mut input = call.input.clone();
        if let Some(why) = self.hook(call, stop) {
            return Done::error(why);
        }
        if !self.goes_through(call) {
            match self.approve(call, stop) {
                Ok(changed) => input = changed,
                Err(why) => return Done::error(why),
            }
        }
        match &call.server {
            Some((server, tool)) => {
                let (text, failed) = server.call(tool, &input, self.mcp_timeout, stop);
                Done { text: cut(&text, "Ask for less at a time."), failed, patch: None }
            }
            None => self.tools.run(&call.name, &input, stop),
        }
    }

    fn describe(&self, input: &Value) -> Done {
        let names = input["names"].as_array().cloned().unwrap_or_default();
        let found: Vec<String> = names
            .iter()
            .filter_map(Value::as_str)
            .map(|name| match self.find(name) {
                Some((server, tool)) => {
                    let about = server.tools.iter().find(|t| t["name"] == tool.as_str());
                    let about = about.unwrap_or(&Value::Null);
                    json!({"name": tool, "description": about["description"], "arguments": about["inputSchema"]}).to_string()
                }
                None => format!("There is no tool named {name:?}."),
            })
            .collect();
        if found.is_empty() {
            return Done::error("names is missing.");
        }
        Done { text: found.join("\n"), ..Done::default() }
    }

    fn goes_through(&self, call: &Call) -> bool {
        if self.mode == Mode::Bypass || self.allowed.contains(&call.name) {
            return true;
        }
        match call.name.as_str() {
            "Read" => self.tools.at_home(&call.input, false),
            "Edit" | "Write" => self.mode == Mode::AcceptEdits && self.tools.at_home(&call.input, true),
            _ => false,
        }
    }

    /// Asks the user over the pipe: the input to run with, or why not.
    fn approve(&self, call: &Call, stop: &Stop) -> Result<Value, String> {
        if !self.asks {
            return Err(format!(
                "{} needs the user's approval and nobody is here to give it. Run slate with --permission-mode acceptEdits or bypassPermissions to allow it.",
                call.name
            ));
        }
        let id = format!("ask-{}", random_hex());
        self.wire.line(json!({
            "type": "control_request",
            "request_id": id,
            "request": {"subtype": "can_use_tool", "tool_name": call.name, "input": call.input, "tool_use_id": call.id},
        }));
        loop {
            if let Some(answer) = self.input.answer(&id) {
                if answer["behavior"] == "allow" {
                    let changed = answer.get("updatedInput").filter(|i| i.is_object());
                    return Ok(changed.unwrap_or(&call.input).clone());
                }
                let why = answer["message"].as_str().unwrap_or("The user said no to this call.");
                return Err(why.into());
            }
            if stop.hit() || self.input.closed() {
                self.wire.line(json!({"type": "control_cancel_request", "request_id": id}));
                return Err("The user stopped the turn before they answered.".into());
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    /// Claude Code's PreToolUse command hooks: why one refuses the call.
    fn hook(&self, call: &Call, stop: &Stop) -> Option<String> {
        let applies = |matcher: &str| {
            // shortcut: names split by |, not a full pattern, extend it when a hook needs one.
            matches!(matcher, "" | "*") || matcher.split('|').any(|m| m == call.name)
        };
        for entry in &self.hooks {
            if !applies(entry["matcher"].as_str().unwrap_or("")) {
                continue;
            }
            for hook in entry["hooks"].as_array().into_iter().flatten() {
                let input = json!({
                    "hook_event_name": "PreToolUse",
                    "session_id": self.session.id,
                    "cwd": self.tools.cwd,
                    "tool_name": call.name,
                    "tool_input": call.input,
                });
                let (code, said, answer) = self.run_hook(hook, &input, stop);
                if code == Some(2) {
                    return Some(said);
                }
                let answer = &answer["hookSpecificOutput"];
                if answer["permissionDecision"] == "deny" {
                    let why = answer["permissionDecisionReason"].as_str();
                    return Some(why.unwrap_or("A hook refused this call.").into());
                }
            }
        }
        None
    }

    fn finish(&mut self, call: &Call, done: &Done) {
        let mut line = json!({
            "type": "user",
            "message": {"role": "user", "content": [{
                "type": "tool_result", "tool_use_id": call.id, "content": done.text, "is_error": done.failed,
            }]},
            "parent_tool_use_id": null,
            "session_id": self.session.id,
        });
        if let Some(patch) = &done.patch {
            line["tool_use_result"] = patch.clone();
        }
        self.wire.line(line);
        self.session.push(json!({"role": "tool", "tool_call_id": call.id, "content": done.text}));
    }

    /// Replaces the conversation by the model's own summary of it and the
    /// user's last words.
    fn compact(&mut self, stop: &Stop, total: &mut Usage, trigger: &str) -> Result<(), End> {
        let before = self.size();
        let whole = self.session.messages.clone();
        let request = json!({"role": "user", "content": SUMMARISE});
        self.session.messages.push(request.clone());
        let mut reply = self.ask(stop, true);
        while matches!(reply, Err(Fail::TooLong(_))) && shorten(&mut self.session.messages) {
            reply = self.ask(stop, true);
        }
        self.session.messages = whole;
        let reply = reply.map_err(|fail| match fail {
            Fail::Stopped(_) => End::Stopped,
            Fail::TooLong(why) | Fail::Other(why) => End::Failed(format!("Could not summarise the conversation: {why}")),
        })?;
        add(total, reply.usage);
        if reply.text.trim().is_empty() {
            return Err(End::Failed("Could not summarise the conversation: the model wrote nothing.".into()));
        }
        let text = format!("{SUMMARY}{}{LAST}{}{GO_ON}", reply.text, cut(last_asked(&self.session.messages), "It was longer."));
        self.session.reset(vec![json!({"role": "user", "content": text})]);
        self.filled = (0, 0);
        self.wire.line(json!({
            "type": "system", "subtype": "compact_boundary", "session_id": self.session.id,
            "compact_metadata": {"trigger": trigger, "pre_tokens": before},
        }));
        Ok(())
    }
}

/// The user's own last message: not one of our checks, and out of the summary
/// that holds it when none came since.
fn last_asked(messages: &[Value]) -> &str {
    let mut said = messages.iter().rev().filter(|m| m["role"] == "user").filter_map(|m| m["content"].as_str());
    let last = said.find(|text| !text.starts_with(FINISH) && *text != CUT).unwrap_or("");
    let kept = last.strip_prefix(SUMMARY).and_then(|text| text.rsplit_once(LAST)?.1.strip_suffix(GO_ON));
    kept.unwrap_or(last)
}

/// Makes [messages], a request for a summary at their end, shorter: the long
/// results, arguments and texts first, then the older half of them. False
/// when there is nothing more to leave out.
fn shorten(messages: &mut Vec<Value>) -> bool {
    let mut shorter = false;
    for message in messages.iter_mut() {
        let result = message["role"] == "tool";
        if let Some(text) = message["content"].as_str() {
            let short = match text.chars().count() {
                n if result && n > 1_000 => Some(format!("{}\n[the rest was left out]", text.chars().take(500).collect::<String>())),
                n if n > 12_000 => Some(cut(text, "They did not fit.")),
                _ => None,
            };
            if let Some(short) = short {
                message["content"] = json!(short);
                shorter = true;
            }
        }
        for call in message.get_mut("tool_calls").and_then(Value::as_array_mut).into_iter().flatten() {
            if call["function"]["arguments"].as_str().is_some_and(|a| a.len() > 1_000) {
                call["function"]["arguments"] = json!(r#"{"left_out":"too long"}"#);
                shorter = true;
            }
        }
    }
    if shorter {
        return true;
    }
    // A result may not stand without the call before it.
    let end = messages.len() - 1;
    let from = (end.div_ceil(2)..end).find(|i| messages[*i]["role"] != "tool");
    match from {
        Some(from) if from > 0 => {
            messages.drain(..from);
            true
        }
        _ => false,
    }
}

pub const COMMANDS: [&str; 3] = ["compact", "effort", "model"];

pub enum End {
    Stopped,
    Failed(String),
}

fn add(total: &mut Usage, more: Usage) {
    total.prompt += more.prompt;
    total.cached += more.cached;
    total.output += more.output;
}

/// Claude Code's figures: its input leaves out what came from the cache.
fn usage_json(used: Usage) -> Value {
    json!({
        "input_tokens": used.prompt.saturating_sub(used.cached),
        "cache_read_input_tokens": used.cached,
        "cache_creation_input_tokens": 0,
        "output_tokens": used.output,
    })
}

/// The folder outputs of [session] are kept in.
pub fn output_dir(home: &Path, session: &str) -> PathBuf {
    home.join("output").join(session)
}

/// The queue's messages, by when they came.
pub fn text_of(message: &Value) -> String {
    match &message["message"]["content"] {
        Value::String(text) => text.clone(),
        parts => {
            let parts = parts.as_array().into_iter().flatten();
            parts.filter_map(|p| p["text"].as_str()).collect::<Vec<_>>().join("\n")
        }
    }
}

impl Input {
    /// The next message that joins the turn [stop] belongs to.
    fn joined(&self, stop: &Stop) -> Option<String> {
        self.take(|said| said.at == stop.at && !stop.hit() && !said.text.starts_with('/'))
    }

    /// A message from before the stop that ended the turn.
    fn before(&self, stop: &Stop) -> Option<String> {
        self.take(|said| said.at <= stop.at)
    }

    fn waits(&self, stop: &Stop) -> bool {
        let queue = self.queue.lock().unwrap();
        matches!(queue.front(), Some(In { at, text }) if *at == stop.at && !text.starts_with('/'))
    }

    fn take(&self, wanted: impl Fn(&In) -> bool) -> Option<String> {
        let mut queue = self.queue.lock().unwrap();
        queue.front().is_some_and(wanted).then(|| queue.pop_front().unwrap().text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_put_wrong_is_understood_or_told_what_it_lacks() {
        let right = ("name_branch".to_string(), json!({"name": "fix/a"}));
        for call in [
            json!({"name": "name_branch", "arguments": {"name": "fix/a"}}),
            json!({"name": "name_branch", "arguments": "{\"name\":\"fix/a\"}"}),
            json!({"arguments": {"name": "name_branch", "arguments": {"name": "fix/a"}}}),
            json!({"arguments": {"name": "name_branch", "parameters": {"name": "fix/a"}}}),
        ] {
            assert_eq!(asked_for(call), right);
        }
        let schema = json!({"properties": {"name": {"type": "string"}}, "required": ["name"]});
        let told = lacks(&schema, &json!({"branch": "fix/a"})).unwrap();
        assert!(told.contains("name is missing") && told.contains(r#"{"name":{"type":"string"}}"#));
        assert_eq!(lacks(&schema, &json!({"name": "fix/a"})), None);
        assert_eq!(lacks(&json!({}), &json!({})), None);
    }
}
