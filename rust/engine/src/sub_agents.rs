// A thread's sub-agents for a client on this machine (`readThreadChat`'s
// `subAgents`): who each is, what it was asked, where it stands,
// and its own chat. The app settles a quiet agent on a timer; a projection
// is a replay, so each item's own time stands in for the clock, and the
// read's time for whatever is still due.

use std::collections::{BTreeSet, HashMap, HashSet};

use indexmap::IndexMap;
use serde_json::{json, Map, Value};

use crate::chat::event::{SubAgentPhase, TodoItem, TodoStatus};
use crate::chat::todo::{parse_claude_todos, parse_codex_todos};
use crate::chat::{line_parser, ChatEvent};
use crate::chat_work::AgentAtWork;
use crate::link_chat::{Message, Projector, Root};
use crate::team::fold_projected;

/// Tool names meaning "this call spawned a sub-agent".
const SPAWNS: [&str; 4] = ["task", "spawn_agent", "spawn_subagent", "agent"];

/// How long a paused agent stays quiet before it reads as finished.
const PAUSE_WINDOW_MS: i64 = 60_000;

/// How long after the turn ends a running agent may stay silent before it
/// settles as unresolved.
const SETTLE_GRACE_MS: i64 = 30_000;

/// Settled agents kept.
const HISTORY: usize = 24;

/// An agent's own chat is cut back to [FEED_TRIM] once past [FEED_CAP].
const FEED_CAP: usize = 600;
const FEED_TRIM: usize = 450;

/// Calls remembered by id, so a spawn the name list misses can be adopted
/// with its arguments.
const CALLS_KEPT: usize = 400;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Status {
    Running,
    /// Its turn ended without an error, but the job may not have: reads as
    /// working until [PAUSE_WINDOW_MS] of silence.
    Paused,
    Finished,
    Failed,
    /// The turn ended while it still ran; not the agent's failure.
    Aborted,
    /// No result ever came, so it is not claimed finished.
    Unresolved,
}

impl Status {
    fn is_running(self) -> bool {
        matches!(self, Status::Running | Status::Paused)
    }

    fn name(self) -> &'static str {
        match self {
            Status::Running => "running",
            Status::Paused => "paused",
            Status::Finished => "finished",
            Status::Failed => "failed",
            Status::Aborted => "aborted",
            Status::Unresolved => "unresolved",
        }
    }
}

#[derive(Clone)]
struct Agent {
    name: Option<String>,
    description: String,
    prompt: Option<String>,
    answer: Option<String>,
    model: Option<String>,
    status: Status,
    /// The spawning step's message, where the card is drawn.
    message_id: Option<String>,
    started_at: Option<i64>,
    ended_at: Option<i64>,
    last_event_at: Option<i64>,
    last_output_at: Option<i64>,
    settle_after: Option<i64>,
    run_id: Option<String>,
    previous_runs: HashSet<String>,
    explicit_lifecycle: bool,
    terminal_run: bool,
    /// Its CLI's lifecycle line last said it works, with nothing since
    /// saying otherwise; no clock settles it.
    wire_working: bool,
    output_available: bool,
    /// A forked command's agent: the session and task its transcript is
    /// filed under, which says what it does while the CLI says nothing.
    forked: Option<(String, String)>,
    /// A forked command's agent started in the turn still open or last
    /// closed: no operator's turn has gone in since.
    in_turn: bool,
    last_activity: Option<String>,
    tool_calls: usize,
    todos: Vec<TodoItem>,
    edited_files: BTreeSet<String>,
    feed: Projector,
    messages: Vec<Message>,
    extras: HashMap<String, Map<String, Value>>,
    steps: HashMap<String, String>,
}

impl Agent {
    /// Its CLI's task while that works: one whose run ended has nothing to stop.
    fn task(&self) -> Option<&str> {
        self.run_id.as_deref().filter(|_| self.wire_working && self.status == Status::Running)
    }
}

/// A forked command's agent as its transcript's reader needs it
/// (`forked_agents`).
pub struct Forked {
    pub id: String,
    /// The session and task its transcript is filed under.
    pub session: String,
    pub task: String,
    pub running: bool,
    /// The CLI has handed none of its lines over yet.
    pub silent: bool,
    /// Started in the turn still open: its output counts as that turn's.
    pub in_turn: bool,
}

#[derive(Clone)]
pub struct SubAgents {
    provider: String,
    roots: Vec<Root>,
    full: bool,
    agents: IndexMap<String, Agent>,
    /// A workflow's agents are on its card, never adopted as sub-agents.
    workflows: HashSet<String>,
    calls: IndexMap<String, (String, Map<String, Value>)>,
    turn_active: bool,
    /// A settle is due at some agent's `settle_after`.
    armed: bool,
}

/// The bare tool name, without an MCP server prefix.
fn bare(name: &str) -> &str {
    name.rsplit("__").next().unwrap_or(name)
}

pub(crate) fn spawns(name: &str) -> bool {
    SPAWNS.contains(&bare(name).to_lowercase().as_str())
}

/// One line, or None.
fn arg(args: &Map<String, Value>, key: &str) -> Option<String> {
    let text = match args.get(key)? {
        Value::Null => return None,
        Value::String(s) => s.clone(),
        v => v.to_string(),
    };
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    (!text.is_empty()).then_some(text)
}

/// `subAgentBrief`: kept whole, line breaks and all, or None.
fn brief(args: &Map<String, Value>, key: &str) -> Option<String> {
    let text = match args.get(key)? {
        Value::Null => return None,
        Value::String(s) => s.trim().to_string(),
        v => v.to_string(),
    };
    (!text.is_empty()).then_some(text)
}

fn clip(text: &str, limit: usize) -> String {
    let trimmed = text.trim();
    match trimmed.char_indices().nth(limit) {
        Some((cut, _)) => format!("{}\n... (clipped)", &trimmed[..cut]),
        None => trimmed.to_string(),
    }
}

/// The first argument that says what a tool was pointed at.
fn tool_target(args: &Map<String, Value>) -> Option<String> {
    for key in ["pattern", "file_path", "path", "query", "command", "url", "description"] {
        let Some(value) = args.get(key).filter(|v| !v.is_null()) else {
            continue;
        };
        let text = match value {
            Value::String(s) => s.trim().to_string(),
            v => v.to_string(),
        };
        if !text.is_empty() {
            return Some(clip(&text, 160));
        }
    }
    None
}

/// A path's last two segments, else the first 48 characters.
fn short_target(target: &str) -> String {
    let single = target.split(['\r', '\n']).next().unwrap_or("").trim();
    let parts: Vec<&str> = single.split(['/', '\\']).filter(|s| !s.is_empty()).collect();
    if parts.len() > 1 && !single.contains(' ') {
        return parts[parts.len() - 2..].join("/");
    }
    clip(single, 48)
}

/// `lastActivity` for a tool call: "Read lib/a.dart", or the bare tool name.
pub(crate) fn tool_activity(name: &str, args: &Map<String, Value>) -> String {
    let bare = bare(name);
    match tool_target(args) {
        Some(target) => format!("{bare} {}", short_target(&target)),
        None => bare.to_string(),
    }
}

/// Its plan, tool count, current activity and edited
/// files.
fn write_event(agent: &mut Agent, inner: &ChatEvent) {
    match inner {
        ChatEvent::PlanUpdated(todos) => agent.todos = todos.clone(),
        ChatEvent::ToolUseStarted { name, args, .. } => {
            let bare = bare(name);
            let codex_plan = bare.to_lowercase().replace('_', "") == "updateplan";
            let written = parse_claude_todos(args).or_else(|| codex_plan.then(|| parse_codex_todos(Some(&Value::Object(args.clone())))).flatten());
            if let Some(todos) = written {
                agent.todos = todos;
            }
            agent.tool_calls += 1;
            agent.last_activity = Some(tool_activity(name, args));
            let lower = bare.to_lowercase();
            let edits = lower.contains("edit") || lower.contains("write") || lower.contains("patch") || lower == "file_change";
            if edits {
                for key in ["file_path", "path", "filePath"] {
                    if let Some(path) = args.get(key).and_then(Value::as_str).filter(|p| !p.is_empty()) {
                        agent.edited_files.insert(path.to_string());
                    }
                }
                if let Some(changes) = args.get("changes").and_then(Value::as_array) {
                    for change in changes {
                        if let Some(path) = change.get("path").and_then(Value::as_str) {
                            agent.edited_files.insert(path.to_string());
                        }
                    }
                }
            }
        }
        _ => {}
    }
}

impl SubAgents {
    /// The harness whose lines come next: a thread handed to another one
    /// keeps the sub-agents the first started.
    pub fn reads(&mut self, provider: &str) {
        self.provider = provider.to_string();
    }

    /// None when [provider] has no chat parser.
    pub fn new(provider: &str, roots: Vec<Root>, full: bool) -> Option<Self> {
        let _ = line_parser(provider)?;
        Some(SubAgents {
            provider: provider.to_string(),
            roots,
            full,
            agents: IndexMap::new(),
            workflows: HashSet::new(),
            calls: IndexMap::new(),
            turn_active: false,
            armed: false,
        })
    }

    /// The operator's turn went in: anything left running from the last
    /// one settles.
    pub fn turn_started(&mut self, at: i64) {
        self.settle_due(at);
        self.cancel_settle();
        self.settle_running(Status::Unresolved, false, at);
        self.turn_active = true;
        for agent in self.agents.values_mut() {
            agent.in_turn = false;
        }
    }

    /// One tapped event of the parent chat at [at]. [spawn_message] finds
    /// the step message a tool call crossed as.
    pub fn event(&mut self, event: &ChatEvent, id: &str, at: i64, spawn_message: impl Fn(&str) -> Option<String>) {
        self.settle_due(at);
        match event {
            ChatEvent::ToolUseStarted { id: tool_id, name, args } => {
                self.remember_call(tool_id, name, args);
                if spawns(name) {
                    self.start(tool_id, args, at, spawn_message(tool_id));
                }
            }
            ChatEvent::ToolResult { id: tool_id, result, is_error, completes_sub_agent: true, .. } => {
                let explicit = self.agents.get(tool_id).is_some_and(|a| a.explicit_lifecycle);
                if !explicit {
                    self.finish(tool_id, result, *is_error, at, &spawn_message);
                }
            }
            ChatEvent::WorkflowRunUpdate(update) => {
                self.workflows.insert(update.id.clone());
            }
            ChatEvent::SubAgentLifecycle { .. } => self.lifecycle(event, at, &spawn_message),
            ChatEvent::SubAgentEvent { parent_tool_use_id, inner } => self.sub_event(parent_tool_use_id, inner, id, at, &spawn_message),
            ChatEvent::TurnComplete { .. } => {
                self.turn_active = false;
                // A CLI run a process per turn takes its agents with it.
                if crate::providers::per_turn(&self.provider) {
                    self.end_wire_working(at);
                }
                self.arm(at);
            }
            ChatEvent::TurnAborted { .. } | ChatEvent::BackendError { is_fatal: true, notice: false, .. } | ChatEvent::AuthRequiredError { .. } => {
                self.turn_active = false;
                self.cancel_settle();
                self.settle_running(Status::Aborted, true, at);
            }
            _ => {}
        }
    }

    fn remember_call(&mut self, id: &str, name: &str, args: &Map<String, Value>) {
        self.calls.insert(id.to_string(), (name.to_string(), args.clone()));
        if self.calls.len() > CALLS_KEPT {
            self.calls.shift_remove_index(0);
        }
    }

    fn start(&mut self, id: &str, args: &Map<String, Value>, at: i64, message_id: Option<String>) {
        if self.agents.contains_key(id) {
            return;
        }
        let Some(parser) = line_parser(&self.provider) else {
            return;
        };
        let mut feed = Projector::new(parser, 0);
        feed.roots = self.roots.clone();
        feed.send_thinking = self.full;
        let description = arg(args, "description").unwrap_or_default();
        let name = arg(args, "subagent_type").or_else(|| (!description.is_empty()).then(|| description.clone()));
        let prompt = ["prompt", "message", "task", "instructions"].iter().find_map(|k| brief(args, k));
        self.agents.insert(
            id.to_string(),
            Agent {
                name,
                description,
                prompt,
                answer: None,
                model: arg(args, "model"),
                status: Status::Running,
                message_id,
                started_at: Some(at),
                ended_at: None,
                last_event_at: Some(at),
                last_output_at: None,
                settle_after: None,
                run_id: None,
                previous_runs: HashSet::new(),
                explicit_lifecycle: false,
                terminal_run: false,
                wire_working: false,
                output_available: args.get("output_available") != Some(&json!(false)),
                forked: args.get("forked").and_then(|f| {
                    let text = |key: &str| f.get(key).and_then(Value::as_str).filter(|t| !t.is_empty()).map(String::from);
                    text("session").zip(text("task"))
                }),
                in_turn: args.contains_key("forked"),
                last_activity: None,
                tool_calls: 0,
                todos: Vec::new(),
                edited_files: BTreeSet::new(),
                feed,
                messages: Vec::new(),
                extras: HashMap::new(),
                steps: HashMap::new(),
            },
        );
        self.trim();
    }

    /// Registers an agent whose spawning call was not recognised as one.
    fn adopt(&mut self, id: &str, at: i64, spawn_message: &impl Fn(&str) -> Option<String>) {
        let args = self.calls.get(id).map(|(_, args)| args.clone()).unwrap_or_default();
        self.start(id, &args, at, spawn_message(id));
    }

    fn lifecycle(&mut self, event: &ChatEvent, at: i64, spawn_message: &impl Fn(&str) -> Option<String>) {
        let ChatEvent::SubAgentLifecycle { id, run_id, phase, starts_run, output_available, result, .. } = event else {
            return;
        };
        if !self.agents.contains_key(id) {
            self.adopt(id, at, spawn_message);
        }
        let armed = self.armed;
        let Some(agent) = self.agents.get_mut(id) else {
            return;
        };
        if agent.previous_runs.contains(run_id) {
            return;
        }
        if agent.terminal_run && agent.run_id.is_none() && *phase == SubAgentPhase::Working {
            return;
        }
        if let Some(current) = agent.run_id.clone().filter(|r| r != run_id) {
            if !starts_run {
                return;
            }
            agent.previous_runs.insert(current);
        }
        let new_run = agent.run_id.as_deref() != Some(run_id.as_str());
        if !new_run && agent.terminal_run {
            return;
        }
        agent.run_id = Some(run_id.clone());
        agent.explicit_lifecycle = true;
        agent.output_available = *output_available;
        agent.last_event_at = Some(at);
        if new_run {
            agent.terminal_run = false;
            agent.started_at = Some(at);
            agent.last_output_at = None;
        }
        if *phase == SubAgentPhase::Working {
            // A run the wire never settled can always be put back to working.
            if new_run || !agent.terminal_run {
                agent.status = Status::Running;
                agent.ended_at = None;
                agent.wire_working = true;
                agent.settle_after = None;
            }
        } else {
            agent.wire_working = false;
            // A completed phase is not a terminal run: a later event may take it back.
            agent.terminal_run = !matches!(phase, SubAgentPhase::Unknown | SubAgentPhase::TurnEnded);
            agent.status = match phase {
                SubAgentPhase::Completed => Status::Finished,
                SubAgentPhase::TurnEnded => Status::Paused,
                SubAgentPhase::Failed => Status::Failed,
                SubAgentPhase::Stopped => Status::Aborted,
                SubAgentPhase::Unknown => Status::Unresolved,
                SubAgentPhase::Working => Status::Running,
            };
            if !agent.status.is_running() {
                agent.ended_at.get_or_insert(at);
            }
            if !result.is_empty() {
                agent.answer = Some(result.clone());
                agent.last_output_at = Some(at);
            }
        }
        touch(agent, armed, at);
        // A pause resolves on its own clock.
        if agent.status == Status::Paused {
            agent.settle_after = Some(at + PAUSE_WINDOW_MS);
            self.arm(at);
        }
    }

    fn sub_event(&mut self, parent: &str, inner: &ChatEvent, id: &str, at: i64, spawn_message: &impl Fn(&str) -> Option<String>) {
        if self.workflows.contains(parent) {
            return;
        }
        if !self.agents.contains_key(parent) {
            self.adopt(parent, at, spawn_message);
        }
        let (armed, full) = (self.armed, self.full);
        let Some(agent) = self.agents.get_mut(parent) else {
            return;
        };
        // An arriving event is proof of life: take back any stop mark the
        // wire did not set.
        if !agent.terminal_run && agent.status != Status::Running {
            agent.status = Status::Running;
            agent.ended_at = None;
        }
        agent.last_event_at = Some(at);
        if matches!(
            inner,
            ChatEvent::AssistantTextDelta(_) | ChatEvent::AssistantMessage(_) | ChatEvent::Thinking { .. } | ChatEvent::ToolResult { .. }
        ) {
            agent.last_output_at = Some(at);
        }
        write_event(agent, inner);
        let out = agent.feed.feed(inner, &format!("{id}:{parent}"), at);
        fold_projected(&mut agent.messages, &mut agent.extras, &mut agent.steps, out, at, full, true);
        if agent.messages.len() > FEED_CAP {
            let drop = agent.messages.len() - FEED_TRIM;
            for m in agent.messages.drain(..drop) {
                agent.extras.remove(&m.id);
            }
        }
        touch(agent, armed, at);
        match inner {
            ChatEvent::ToolUseStarted { id: tool_id, name, args } => {
                self.remember_call(tool_id, name, args);
                if spawns(name) {
                    self.start(tool_id, args, at, None);
                }
            }
            // A nested agent's result arrives addressed to its parent.
            ChatEvent::SubAgentLifecycle { .. } => self.lifecycle(inner, at, spawn_message),
            ChatEvent::ToolResult { id: tool_id, result, is_error, completes_sub_agent: true, .. }
                if self.agents.get(tool_id).is_some_and(|a| !a.explicit_lifecycle) =>
            {
                self.finish(tool_id, result, *is_error, at, spawn_message);
            }
            _ => {}
        }
    }

    /// Settles agent [id] on its spawning call's result.
    fn finish(&mut self, id: &str, result: &str, is_error: bool, at: i64, spawn_message: &impl Fn(&str) -> Option<String>) {
        if !self.agents.contains_key(id) {
            if !self.calls.get(id).is_some_and(|(name, _)| spawns(name)) {
                return;
            }
            self.adopt(id, at, spawn_message);
        }
        let full = self.full;
        let Some(agent) = self.agents.get_mut(id) else {
            return;
        };
        // A result can replace an inferred stop, but cannot rewrite a terminal run.
        if agent.terminal_run {
            return;
        }
        agent.terminal_run = true;
        agent.wire_working = false;
        agent.status = if is_error { Status::Failed } else { Status::Finished };
        if !result.trim().is_empty() {
            agent.answer = Some(result.to_string());
        }
        agent.ended_at.get_or_insert(at);
        close_feed(agent, at, full);
    }

    /// The process that ran the agents is gone, and they with it.
    pub fn process_gone(&mut self, at: i64) {
        self.cancel_settle();
        self.settle_running(Status::Aborted, true, at);
    }

    /// The agents still at work as of [now], as their cards say it
    /// ([SubAgents::finish_read]): one gone quiet past its settling is not.
    pub fn at_work(&self, now: i64) -> impl Iterator<Item = AgentAtWork> + '_ {
        let settled = move |a: &Agent| {
            let due = self.armed && !a.wire_working && a.settle_after.is_some_and(|due| due <= now);
            due && (a.status == Status::Paused || !self.turn_active)
        };
        self.agents.values().filter(move |a| a.status.is_running() && !settled(a)).map(move |a| AgentAtWork {
            label: Some(a.description.clone()).filter(|d| !d.is_empty()).or_else(|| a.name.clone()).unwrap_or_else(|| "sub-agent".into()),
            since: a.started_at.unwrap_or(now),
        })
    }

    /// Ends the agents the CLI last reported working: their process is gone.
    fn end_wire_working(&mut self, at: i64) {
        let full = self.full;
        for agent in self.agents.values_mut().filter(|a| a.wire_working) {
            agent.wire_working = false;
            agent.status = Status::Aborted;
            agent.ended_at.get_or_insert(at);
            close_feed(agent, at, full);
        }
    }

    /// Settles every running agent with [status] (a paused one as
    /// finished); a wire-working one only when its process is gone.
    fn settle_running(&mut self, status: Status, process_gone: bool, at: i64) {
        let full = self.full;
        for agent in self.agents.values_mut() {
            if !agent.status.is_running() || (agent.wire_working && !process_gone) {
                continue;
            }
            agent.wire_working = false;
            agent.status = if agent.status == Status::Paused { Status::Finished } else { status };
            agent.ended_at.get_or_insert(at);
            close_feed(agent, at, full);
        }
    }

    /// Puts each quiet agent on a clock, a running one
    /// only once the turn is over.
    fn arm(&mut self, at: i64) {
        let mut any = false;
        for agent in self.agents.values_mut() {
            if !agent.status.is_running() || agent.wire_working {
                continue;
            }
            if agent.status == Status::Paused {
                agent.settle_after.get_or_insert(at + PAUSE_WINDOW_MS);
            } else if self.turn_active {
                continue;
            } else {
                agent.settle_after.get_or_insert(at + SETTLE_GRACE_MS);
            }
            any = true;
        }
        self.armed = any;
    }

    fn cancel_settle(&mut self) {
        self.armed = false;
        for agent in self.agents.values_mut() {
            agent.settle_after = None;
        }
    }

    /// Settles every agent whose clock ran out by [now].
    fn settle_due(&mut self, now: i64) {
        if !self.armed {
            return;
        }
        let mut moved = false;
        for agent in self.agents.values_mut() {
            if !agent.status.is_running() || agent.wire_working {
                continue;
            }
            let Some(due) = agent.settle_after.filter(|due| *due <= now) else {
                continue;
            };
            if agent.status == Status::Paused {
                agent.status = Status::Finished;
                agent.ended_at.get_or_insert(agent.last_output_at.unwrap_or(due));
                moved = true;
            } else if !self.turn_active {
                agent.status = Status::Unresolved;
                moved = true;
            }
        }
        if moved {
            self.arm(now);
        }
    }

    /// Each forked command's agent (`forked_agents`).
    pub fn forked(&self) -> Vec<Forked> {
        self.agents
            .iter()
            .filter_map(|(id, a)| {
                let (session, task) = a.forked.clone()?;
                Some(Forked { id: id.clone(), session, task, running: a.status.is_running(), silent: a.messages.is_empty(), in_turn: a.in_turn })
            })
            .collect()
    }

    fn trim(&mut self) {
        if self.agents.len() <= HISTORY {
            return;
        }
        let drop = self.agents.len() - HISTORY;
        let settled: Vec<String> = self.agents.iter().filter(|(_, a)| !a.status.is_running()).map(|(id, _)| id.clone()).take(drop).collect();
        for id in settled {
            self.agents.shift_remove(&id);
        }
    }

    /// The Claude Code task agent [id] works as, what `stop_task` names it by.
    pub fn running_task(&self, id: &str) -> Option<String> {
        if self.provider != "claude" {
            return None;
        }
        self.agents.get(id)?.task().map(str::to_string)
    }

    /// [SubAgents::finish_read] on a copy of the agents alone, leaving these
    /// to go on: the calls kept to match results (each with its input) are
    /// not what a read needs, and a watch reads on every poll.
    pub fn read(&self, live: bool, now: i64) -> Vec<Value> {
        let copy = SubAgents {
            provider: self.provider.clone(),
            roots: Vec::new(),
            full: self.full,
            agents: self.agents.clone(),
            workflows: HashSet::new(),
            calls: IndexMap::new(),
            turn_active: self.turn_active,
            armed: self.armed,
        };
        copy.finish_read(live, now)
    }

    /// The agents as of [now], each with its own chat. A chat whose process
    /// is gone took its running agents with it, as a restored transcript
    /// settles them.
    pub fn finish_read(mut self, live: bool, now: i64) -> Vec<Value> {
        if live {
            self.settle_due(now);
        } else {
            self.process_gone(now);
        }
        let full = self.full;
        let stops = live && self.provider == "claude";
        self.agents
            .into_iter()
            .map(|(id, mut agent)| {
                let can_stop = stops && agent.task().is_some();
                if !agent.status.is_running() {
                    close_feed(&mut agent, now, full);
                }
                to_json(&id, agent, can_stop)
            })
            .collect()
    }
}

/// Each child's output pushes its deadline back.
fn touch(agent: &mut Agent, armed: bool, at: i64) {
    if !armed || agent.wire_working {
        return;
    }
    let window = if agent.status == Status::Paused { PAUSE_WINDOW_MS } else { SETTLE_GRACE_MS };
    agent.settle_after = Some(at + window);
}

/// Streamed text the agent never finished, as one message.
fn close_feed(agent: &mut Agent, at: i64, full: bool) {
    let out = agent.feed.flush();
    fold_projected(&mut agent.messages, &mut agent.extras, &mut agent.steps, out, at, full, true);
}

fn to_json(id: &str, agent: Agent, can_stop: bool) -> Value {
    let mut m = Map::new();
    let mut put = |k: &str, v: Value| {
        if !v.is_null() {
            m.insert(k.into(), v);
        }
    };
    put("id", json!(id));
    put("messageId", json!(agent.message_id));
    put("name", json!(agent.name));
    if !agent.description.is_empty() {
        put("description", json!(agent.description));
    }
    put("prompt", json!(agent.prompt));
    put("answer", json!(agent.answer));
    put("model", json!(agent.model));
    put("status", json!(agent.status.name()));
    put("startedAt", json!(agent.started_at));
    put("endedAt", json!(agent.ended_at));
    put("lastOutputAt", json!(agent.last_output_at));
    put("lastEventAt", json!(agent.last_event_at));
    put("outputAvailable", json!(agent.output_available));
    put("lastActivity", json!(agent.last_activity));
    put("toolCalls", json!(agent.tool_calls));
    if can_stop {
        put("canStop", json!(true));
    }
    if !agent.todos.is_empty() {
        let todos: Vec<Value> = agent
            .todos
            .iter()
            .map(|t| {
                let status = match t.status {
                    TodoStatus::Pending => "pending",
                    TodoStatus::InProgress => "inProgress",
                    TodoStatus::Completed => "completed",
                };
                json!({"text": t.text, "status": status})
            })
            .collect();
        put("todos", Value::Array(todos));
    }
    if !agent.edited_files.is_empty() {
        put("editedFiles", json!(agent.edited_files));
    }
    let mut extras = agent.extras;
    let feed: Vec<Value> = agent
        .messages
        .iter()
        .map(|msg| {
            let mut v = msg.to_json();
            if let (Some(obj), Some(extra)) = (v.as_object_mut(), extras.remove(&msg.id)) {
                obj.extend(extra);
            }
            v
        })
        .collect();
    put("feed", Value::Array(feed));
    Value::Object(m)
}
