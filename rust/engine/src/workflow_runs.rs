// A thread's Claude Code `Workflow` runs for a client on this machine
// (`readThreadChat`'s `workflowRuns`): each run folded
// from the CLI's `WorkflowRunUpdate`s, then from the run's own files
// (`journal.jsonl`, one `agent-<id>.jsonl` per agent, and the output file
// once it settles). A projection is a replay, so the files are read whole at
// each read; what an agent's transcript adds up to is kept by its length.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use indexmap::IndexMap;
use serde_json::{json, Map, Value};

use crate::chat::claude;
use crate::chat::event::{run_status_name, WorkflowAgentReport, WorkflowAgentState, WorkflowRunStatus, WorkflowRunUpdate};
use crate::chat::workflow::{parse_progress, result_text};
use crate::chat::{line_parser, ChatEvent};
use crate::chat_work::AgentAtWork;
use crate::link_chat::{Item, Message, Projector};
use crate::team::fold_projected;

/// One agent the run's script started (`WorkflowAgentVM`).
#[derive(Clone, Default)]
struct Agent {
    label: String,
    index: Option<i64>,
    /// Names its transcript, `agent-<agentId>.jsonl`; None while queued.
    agent_id: Option<String>,
    phase: Option<String>,
    state: Option<WorkflowAgentState>,
    activity: Option<String>,
    result: Option<String>,
    result_value: Option<Value>,
    error: Option<String>,
    tools_used: Vec<String>,
    tokens: i64,
    model: Option<String>,
    first_at: Option<i64>,
    last_at: Option<i64>,
}

impl Agent {
    fn state(&self) -> WorkflowAgentState {
        self.state.unwrap_or(WorkflowAgentState::Queued)
    }
}

/// One `Workflow` call's run, keyed by the call's id (`WorkflowRunVM`).
#[derive(Clone)]
struct Run {
    message_id: Option<String>,
    task_id: Option<String>,
    run_id: Option<String>,
    name: Option<String>,
    summary: Option<String>,
    transcript_dir: Option<String>,
    output_file: Option<String>,
    detail: Option<String>,
    result: Option<String>,
    result_value: Option<Value>,
    status: WorkflowRunStatus,
    started_at: i64,
    ended_at: Option<i64>,
    duration_ms: Option<i64>,
    phases: Vec<String>,
    agents: Vec<Agent>,
    logs: Vec<String>,
}

impl Run {
    fn new(started_at: i64, message_id: Option<String>) -> Self {
        Self {
            message_id,
            task_id: None,
            run_id: None,
            name: None,
            summary: None,
            transcript_dir: None,
            output_file: None,
            detail: None,
            result: None,
            result_value: None,
            status: WorkflowRunStatus::Running,
            started_at,
            ended_at: None,
            duration_ms: None,
            phases: Vec::new(),
            agents: Vec::new(),
            logs: Vec::new(),
        }
    }

    fn running(&self) -> bool {
        self.status == WorkflowRunStatus::Running
    }

    /// `apply`: a settled run stays settled; only a new call starts another.
    fn apply(&mut self, u: &WorkflowRunUpdate, at: i64) {
        let keep = |mine: &mut Option<String>, theirs: &Option<String>| {
            if theirs.is_some() {
                mine.clone_from(theirs);
            }
        };
        keep(&mut self.task_id, &u.task_id);
        keep(&mut self.run_id, &u.run_id);
        keep(&mut self.name, &u.name);
        keep(&mut self.summary, &u.summary);
        keep(&mut self.transcript_dir, &u.transcript_dir);
        keep(&mut self.output_file, &u.output_file);
        if u.duration_ms.is_some() {
            self.duration_ms = u.duration_ms;
        }
        for phase in u.phases.iter().flatten() {
            self.add_phase(phase);
        }
        for agent in u.agents.iter().flatten() {
            self.report(agent, false);
        }
        if let Some(logs) = &u.logs {
            self.logs.clone_from(logs);
        }
        let Some(next) = u.status else { return };
        if !self.running() && next == WorkflowRunStatus::Running {
            return;
        }
        self.settle(next, u.detail.clone(), at);
    }

    fn settle(&mut self, status: WorkflowRunStatus, detail: Option<String>, at: i64) {
        self.status = status;
        if detail.is_some() {
            self.detail = detail;
        }
        if !self.running() {
            self.ended_at.get_or_insert(at);
        }
    }

    fn add_phase(&mut self, title: &str) {
        if !self.phases.iter().any(|p| p == title) {
            self.phases.push(title.to_string());
        }
    }

    /// One `journal.jsonl` entry; an unknown type is skipped.
    fn apply_journal(&mut self, entry: &Map<String, Value>) {
        let text = |key: &str| entry.get(key).and_then(Value::as_str).map(String::from);
        let agent_id = text("agentId").filter(|id| !id.is_empty());
        match entry.get("type").and_then(Value::as_str) {
            Some("started") => {
                let r = WorkflowAgentReport {
                    agent_id,
                    label: text("label"),
                    phase: text("phase"),
                    state: Some(WorkflowAgentState::Running),
                    ..Default::default()
                };
                self.report(&r, true);
            }
            Some("result") => {
                if agent_id.is_none() {
                    return;
                }
                let r = WorkflowAgentReport {
                    agent_id,
                    state: Some(WorkflowAgentState::Done),
                    result: result_text(entry.get("result")),
                    ..Default::default()
                };
                let at = self.report(&r, true);
                let agent = &mut self.agents[at];
                agent.result_value = entry.get("result").cloned();
                if let Some(tools) = entry.get("toolsUsed").and_then(Value::as_array) {
                    agent.tools_used = tools.iter().filter_map(Value::as_str).filter(|t| !t.is_empty()).map(String::from).collect();
                }
            }
            // A call that failed before it started names no agent to mark.
            Some("failed") if agent_id.is_some() => {
                let r = WorkflowAgentReport { agent_id, state: Some(WorkflowAgentState::Failed), ..Default::default() };
                self.report(&r, true);
            }
            _ => {}
        }
    }

    /// `report`: the journal only moves an agent forward and holds its full
    /// result; a progress report's state wins (a retried agent starts again)
    /// but its clipped result and tool line only fill gaps. The agent's index.
    fn report(&mut self, r: &WorkflowAgentReport, from_journal: bool) -> usize {
        let at = self.agent_for(r);
        if let Some(phase) = &r.phase {
            self.add_phase(phase);
        }
        let agent = &mut self.agents[at];
        if r.index.is_some() {
            agent.index = r.index;
        }
        if r.agent_id.is_some() {
            agent.agent_id.clone_from(&r.agent_id);
        }
        if let Some(label) = &r.label {
            agent.label.clone_from(label);
        }
        if r.phase.is_some() {
            agent.phase.clone_from(&r.phase);
        }
        if let Some(state) = r.state {
            if !from_journal {
                agent.state = Some(state);
            } else if state == WorkflowAgentState::Running {
                if agent.state() == WorkflowAgentState::Queued {
                    agent.state = Some(state);
                }
            } else if agent.state() != WorkflowAgentState::Done {
                agent.state = Some(state);
            }
        }
        if r.result.is_some() && (from_journal || agent.result.is_none()) {
            agent.result.clone_from(&r.result);
        }
        if r.activity.is_some() && agent.activity.is_none() {
            agent.activity.clone_from(&r.activity);
        }
        if r.error.is_some() {
            agent.error.clone_from(&r.error);
        }
        at
    }

    /// By agent id, then index, then a queued agent of the same
    /// label (a journal line has no index); else a new one.
    fn agent_for(&mut self, r: &WorkflowAgentReport) -> usize {
        if let Some(id) = &r.agent_id {
            if let Some(at) = self.agents.iter().position(|a| a.agent_id.as_ref() == Some(id)) {
                return at;
            }
        }
        if let Some(index) = r.index {
            if let Some(at) = self.agents.iter().position(|a| a.index == Some(index)) {
                return at;
            }
        }
        if let Some(label) = &r.label {
            let same = |a: &Agent| &a.label == label && a.phase == r.phase && (a.agent_id.is_none() || r.agent_id.is_none());
            if let Some(at) = self.agents.iter().position(same) {
                return at;
            }
        }
        let label = r.label.clone().or_else(|| r.agent_id.clone()).unwrap_or_else(|| format!("#{}", r.index.unwrap_or(self.agents.len() as i64 + 1)));
        self.agents.push(Agent { label, index: r.index, agent_id: r.agent_id.clone(), phase: r.phase.clone(), ..Default::default() });
        let fresh = self.agents.len() - 1;
        if r.index.is_some() && self.agents.iter().all(|a| a.index.is_some()) {
            self.agents.sort_by_key(|a| a.index);
            return self.agents.iter().position(|a| a.index == r.index).unwrap_or(fresh);
        }
        fresh
    }

    /// What the run's files say: the journal, each agent's transcript and,
    /// once settled, the output file's result and roster.
    fn read_files(&mut self) {
        let Some(dir) = self.transcript_dir.clone().map(PathBuf::from) else {
            return self.read_output();
        };
        for entry in read_jsonl(&dir.join("journal.jsonl")) {
            if let Value::Object(entry) = entry {
                self.apply_journal(&entry);
            }
        }
        let running = self.running();
        for agent in &mut self.agents {
            let Some(id) = &agent.agent_id else { continue };
            let Some(facts) = agent_facts(&dir.join(format!("agent-{id}.jsonl"))) else {
                continue;
            };
            agent.tokens = facts.tokens;
            if facts.model.is_some() {
                agent.model = facts.model;
            }
            agent.first_at = facts.first_at;
            agent.last_at = facts.last_at;
            if running && agent.state() == WorkflowAgentState::Running && facts.activity.is_some() {
                agent.activity = facts.activity;
            }
        }
        self.read_output();
    }

    /// A settled run's output.
    fn read_output(&mut self) {
        if self.running() {
            return;
        }
        let Some(path) = &self.output_file else { return };
        let Some(Value::Object(out)) = fs::read_to_string(path).ok().and_then(|t| serde_json::from_str(&t).ok()) else {
            return;
        };
        let roster = parse_progress(out.get("workflowProgress"));
        for phase in &roster.phases {
            self.add_phase(phase);
        }
        for agent in &roster.agents {
            self.report(agent, false);
        }
        if !roster.logs.is_empty() {
            self.logs = roster.logs;
        }
        if let Some(text) = result_text(out.get("result")) {
            self.result = Some(text);
        }
        if let Some(value) = out.get("result").filter(|v| !v.is_null()) {
            self.result_value = Some(value.clone());
        }
    }

    fn to_json(&self, id: &str, can_stop: bool) -> Value {
        let mut m = Map::new();
        let mut put = |k: &str, v: Value| {
            if !v.is_null() {
                m.insert(k.into(), v);
            }
        };
        put("id", json!(id));
        put("messageId", json!(self.message_id));
        put("taskId", json!(self.task_id));
        put("runId", json!(self.run_id));
        put("name", json!(self.name));
        put("summary", json!(self.summary));
        put("status", json!(run_status_name(self.status)));
        put("detail", json!(self.detail));
        put("result", json!(self.result));
        put("resultValue", self.result_value.clone().unwrap_or(Value::Null));
        put("startedAt", json!(self.started_at));
        put("endedAt", json!(self.ended_at));
        put("durationMs", json!(self.duration_ms));
        put("phases", json!(self.phases));
        put("logs", json!(self.logs));
        put("totalTokens", json!(self.agents.iter().map(|a| a.tokens).sum::<i64>()));
        put("canStop", json!(can_stop && self.running() && self.task_id.is_some()));
        put("hasFiles", json!(self.transcript_dir.is_some()));
        let agents: Vec<Value> = self.agents.iter().map(agent_json).collect();
        put("agents", Value::Array(agents));
        Value::Object(m)
    }
}

fn agent_json(a: &Agent) -> Value {
    let mut m = Map::new();
    let mut put = |k: &str, v: Value| {
        if !v.is_null() {
            m.insert(k.into(), v);
        }
    };
    put("label", json!(a.label));
    put("index", json!(a.index));
    put("agentId", json!(a.agent_id));
    put("phase", json!(a.phase));
    put("state", json!(agent_state_name(a.state())));
    put("activity", json!(a.activity));
    put("result", json!(a.result));
    put("resultValue", a.result_value.clone().unwrap_or(Value::Null));
    put("error", json!(a.error));
    if !a.tools_used.is_empty() {
        put("toolsUsed", json!(a.tools_used));
    }
    put("tokens", json!(a.tokens));
    put("model", json!(a.model));
    put("firstAt", json!(a.first_at));
    put("lastAt", json!(a.last_at));
    Value::Object(m)
}

fn agent_state_name(s: WorkflowAgentState) -> &'static str {
    match s {
        WorkflowAgentState::Queued => "queued",
        WorkflowAgentState::Running => "running",
        WorkflowAgentState::Done => "done",
        WorkflowAgentState::Failed => "failed",
    }
}

/// The runs a chat's events launched, in the order they were launched.
#[derive(Clone, Default)]
pub struct WorkflowRuns {
    runs: IndexMap<String, Run>,
}

impl WorkflowRuns {
    /// Applies a workflow run; [spawn_message] names the message of the call
    /// that launched a run, for its card.
    pub fn event(&mut self, event: &ChatEvent, at: i64, spawn_message: impl Fn(&str) -> Option<String>) {
        let ChatEvent::WorkflowRunUpdate(u) = event else { return };
        let run = self.runs.entry(u.id.clone()).or_insert_with(|| Run::new(at, spawn_message(&u.id)));
        run.apply(u, at);
    }

    /// The runs as of [now], their files read. A chat whose process is gone
    /// took its working runs with it; a
    /// run asked to stop reads as stopped at once ([stopped]).
    pub fn finish_read(mut self, live: bool, stopped: &HashSet<String>, now: i64) -> Vec<Value> {
        for (id, run) in &mut self.runs {
            if run.running() && (!live || stopped.contains(id)) {
                run.settle(WorkflowRunStatus::Stopped, None, now);
            }
            run.read_files();
        }
        self.runs.iter().map(|(id, run)| run.to_json(id, live)).collect()
    }

    /// The process that ran them is gone, and they with it.
    pub fn process_gone(&mut self, at: i64) {
        for run in self.runs.values_mut().filter(|r| r.running()) {
            run.settle(WorkflowRunStatus::Stopped, None, at);
        }
    }

    /// The runs still at work, less those asked to stop ([stopped]).
    pub fn at_work<'a>(&'a self, stopped: &'a HashSet<String>) -> impl Iterator<Item = AgentAtWork> + 'a {
        self.runs.iter().filter(|(id, r)| r.running() && !stopped.contains(*id)).map(|(_, r)| AgentAtWork {
            label: r.name.clone().or_else(|| r.summary.clone()).unwrap_or_else(|| "workflow".into()),
            since: r.started_at,
        })
    }

    /// The transcript dir of run [id], for an agent's drill-in.
    pub fn dir_of(&self, id: &str) -> Option<PathBuf> {
        self.runs.get(id)?.transcript_dir.as_ref().map(PathBuf::from)
    }

    /// The task id of run [id] while it works, for `stop_task`.
    pub fn running_task(&self, id: &str) -> Option<String> {
        self.runs.get(id).filter(|r| r.running()).and_then(|r| r.task_id.clone())
    }
}

/// Runs asked to stop, by the chat's transcript, until the CLI says so itself.
static STOPPED: Mutex<Option<HashMap<PathBuf, HashSet<String>>>> = Mutex::new(None);

pub fn mark_stopped(transcript: &Path, run: &str) {
    let mut held = STOPPED.lock().unwrap_or_else(|e| e.into_inner());
    held.get_or_insert_with(HashMap::new).entry(transcript.to_path_buf()).or_default().insert(run.to_string());
}

pub fn stopped(transcript: &Path) -> HashSet<String> {
    let held = STOPPED.lock().unwrap_or_else(|e| e.into_inner());
    held.as_ref().and_then(|m| m.get(transcript)).cloned().unwrap_or_default()
}

/// `stop_task` for [task], on the interrupt's channel. The CLI answers
/// success even for a task that has already ended.
pub fn stop_task_line(seq: u64, task: &str) -> String {
    let line = json!({
        "type": "control_request",
        "request_id": format!("stop-{seq}"),
        "request": {"subtype": "stop_task", "task_id": task},
    });
    format!("{line}\n")
}

/// What an agent's transcript adds up to.
#[derive(Clone, Default)]
pub(crate) struct Facts {
    pub tokens: i64,
    /// The output tokens among [Facts::tokens].
    pub output: i64,
    pub model: Option<String>,
    pub first_at: Option<i64>,
    pub last_at: Option<i64>,
    pub activity: Option<String>,
}

/// Each transcript's facts by its length, so an unchanged file is not read again.
static FACTS: Mutex<Option<HashMap<PathBuf, (u64, Facts)>>> = Mutex::new(None);

/// Transcripts whose facts are kept before the oldest go.
const FACTS_KEPT: usize = 256;

fn agent_facts(path: &Path) -> Option<Facts> {
    let len = fs::metadata(path).ok()?.len();
    {
        let held = FACTS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((seen, facts)) = held.as_ref().and_then(|m| m.get(path)) {
            if *seen == len {
                return Some(facts.clone());
            }
        }
    }
    let facts = fold_facts(&fs::read_to_string(path).ok()?);
    let mut held = FACTS.lock().unwrap_or_else(|e| e.into_inner());
    let map = held.get_or_insert_with(HashMap::new);
    if map.len() >= FACTS_KEPT {
        map.clear();
    }
    map.insert(path.to_path_buf(), (len, facts.clone()));
    Some(facts)
}

/// An agent's tail folded over a whole transcript: tokens counted once per
/// message id (its content blocks come as lines of their own, each
/// repeating its usage), the model, the stamps and the newest step.
pub(crate) fn fold_facts(text: &str) -> Facts {
    let mut facts = Facts::default();
    // Each message's tokens, and the output among them.
    let mut by_message: HashMap<String, (i64, i64)> = HashMap::new();
    let mut unkeyed = (0, 0);
    for line in text.lines() {
        let Some(Value::Object(obj)) = decode(line) else { continue };
        if let Some(at) = obj.get("timestamp").and_then(Value::as_str).and_then(stamp) {
            facts.first_at = Some(facts.first_at.map_or(at, |f| f.min(at)));
            facts.last_at = Some(facts.last_at.map_or(at, |l| l.max(at)));
        }
        if obj.get("type").and_then(Value::as_str) != Some("assistant") {
            continue;
        }
        if let Some(message) = obj.get("message").and_then(Value::as_object) {
            if let Some(model) = message.get("model").and_then(Value::as_str) {
                if !model.is_empty() && !model.starts_with('<') {
                    facts.model = Some(model.to_string());
                }
            }
            let used = usage_tokens(message.get("usage"), &USAGE_KEYS);
            let output = usage_tokens(message.get("usage"), &["output_tokens"]);
            match message.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) {
                Some(id) => {
                    let had = by_message.entry(id.to_string()).or_insert((0, 0));
                    *had = (had.0.max(used), had.1.max(output));
                }
                None => unkeyed = (unkeyed.0 + used, unkeyed.1 + output),
            }
        }
        if let Some(now) = agent_activity(&obj) {
            facts.activity = Some(now);
        }
    }
    facts.tokens = unkeyed.0 + by_message.values().map(|m| m.0).sum::<i64>();
    facts.output = unkeyed.1 + by_message.values().map(|m| m.1).sum::<i64>();
    facts
}

/// Input, both cache kinds and output.
const USAGE_KEYS: [&str; 4] = ["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"];

/// What [usage] counts under [keys], summed.
fn usage_tokens(usage: Option<&Value>, keys: &[&str]) -> i64 {
    let Some(usage) = usage.and_then(Value::as_object) else { return 0 };
    keys.iter().filter_map(|k| usage.get(*k).and_then(Value::as_f64)).map(|n| n as i64).sum()
}

/// Its last tool call ("Read a.dart"), else its
/// text's first line.
fn agent_activity(line: &Map<String, Value>) -> Option<String> {
    for event in claude::parse_object(line, None).iter().rev() {
        match event {
            ChatEvent::ToolUseStarted { name, args, .. } => {
                return Some(crate::sub_agents::tool_activity(name, args));
            }
            ChatEvent::AssistantMessage(text) => {
                let first = text.split('\n').map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
                if first.is_empty() {
                    continue;
                }
                return Some(match first.char_indices().nth(160) {
                    Some((cut, _)) => format!("{}…", &first[..cut]),
                    None => first.to_string(),
                });
            }
            _ => continue,
        }
    }
    None
}

/// `workflowAgentPrompt`: the task from the first user message, the
/// harness's preamble and the indent it puts on every line taken off.
pub fn agent_prompt(message: &str) -> Option<String> {
    const MARKER: &str = "The computed task text follows:";
    let mut text = message.to_string();
    if let Some(at) = text.find(MARKER) {
        let rest = &text[at + MARKER.len()..];
        let mut lines: Vec<&str> = rest.split('\n').collect();
        if lines.first().is_some_and(|l| l.trim().is_empty()) {
            lines.remove(0);
        }
        text = lines.iter().map(|l| l.strip_prefix("  ").unwrap_or(l)).collect::<Vec<_>>().join("\n");
    }
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// A workflow agent's transcript for a client: agent [agent_id]'s task and
/// its transcript as chat messages, through the chat's own projector, and
/// the file's size; None when it cannot be read.
pub fn agent_detail(dir: &Path, agent_id: &str) -> Option<Value> {
    if agent_id.is_empty() || agent_id.contains(['/', '\\']) || agent_id.contains("..") {
        return None;
    }
    let path = dir.join(format!("agent-{agent_id}.jsonl"));
    transcript_detail(&fs::read_to_string(&path).ok()?, agent_id)
}

/// [agent_detail] of a transcript already read: [text], agent [agent_id]'s.
pub(crate) fn transcript_detail(text: &str, agent_id: &str) -> Option<Value> {
    let mut projector = Projector::new(line_parser("claude")?, 0);
    projector.send_thinking = true;
    let mut messages: Vec<Message> = Vec::new();
    let mut extras = HashMap::new();
    let mut steps = HashMap::new();
    let mut prompt = None;
    let mut seen_user = false;
    let mut last = 0;
    for (n, line) in text.lines().enumerate() {
        let Some(Value::Object(obj)) = decode(line) else { continue };
        if !seen_user && obj.get("type").and_then(Value::as_str) == Some("user") {
            seen_user = true;
            // The task is shown on its own, not as a turn of the transcript.
            prompt = user_text(obj.get("message")).and_then(|t| agent_prompt(&t));
            continue;
        }
        let at = obj.get("timestamp").and_then(Value::as_str).and_then(stamp).unwrap_or(last);
        last = at;
        let out = projector.add(&Item::Line { id: format!("w:{agent_id}:{n}"), at, line: line.to_string() });
        fold_projected(&mut messages, &mut extras, &mut steps, out, at, true, true);
    }
    let out = projector.flush();
    fold_projected(&mut messages, &mut extras, &mut steps, out, last, true, true);
    let feed: Vec<Value> = messages
        .iter()
        .map(|msg| {
            let mut v = msg.to_json();
            if let (Some(obj), Some(extra)) = (v.as_object_mut(), extras.remove(&msg.id)) {
                obj.extend(extra);
            }
            v
        })
        .collect();
    Some(json!({"prompt": prompt, "feed": feed, "size": text.len()}))
}

/// A message's string content, or its text blocks joined.
fn user_text(message: Option<&Value>) -> Option<String> {
    match message?.get("content")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(blocks) => {
            let parts: Vec<&str> = blocks
                .iter()
                .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
                .filter_map(|b| b.get("text").and_then(Value::as_str))
                .collect();
            (!parts.is_empty()).then(|| parts.join("\n"))
        }
        _ => None,
    }
}

fn read_jsonl(path: &Path) -> Vec<Value> {
    let Ok(text) = fs::read_to_string(path) else { return Vec::new() };
    // A last line with no newline yet is still being written.
    let whole = text.rfind('\n').map_or("", |cut| &text[..cut]);
    whole.lines().filter_map(decode).collect()
}

fn decode(line: &str) -> Option<Value> {
    let line = line.trim();
    if line.is_empty() {
        return None;
    }
    serde_json::from_str::<Value>(line).ok().filter(Value::is_object)
}

fn stamp(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|t| t.timestamp_millis())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn update(id: &str) -> WorkflowRunUpdate {
        WorkflowRunUpdate { id: id.into(), ..Default::default() }
    }

    #[test]
    fn a_run_folds_its_reports_and_files_and_stays_settled() {
        let dir = std::env::temp_dir().join(format!("cs-engine-workflow-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let journal = [
            json!({"type": "started", "agentId": "a1", "label": "scan", "phase": "Look"}),
            json!({"type": "result", "agentId": "a1", "result": {"found": 2}, "toolsUsed": ["Read", ""]}),
        ];
        let lines: Vec<String> = journal.iter().map(Value::to_string).collect();
        fs::write(dir.join("journal.jsonl"), lines.join("\n") + "\n").unwrap();
        let transcript = [
            json!({"type": "user", "timestamp": "2026-11-27T10:00:00Z", "message": {"content": "Preamble.\nThe computed task text follows:\n\n  Scan it.\n  Twice."}}),
            json!({"type": "assistant", "timestamp": "2026-11-27T10:00:05Z", "message": {"id": "m1", "model": "claude-x", "usage": {"input_tokens": 10, "output_tokens": 5}, "content": [{"type": "text", "text": "Looking"}]}}),
            json!({"type": "assistant", "timestamp": "2026-11-27T10:00:09Z", "message": {"id": "m1", "model": "claude-x", "usage": {"input_tokens": 10, "output_tokens": 7}, "content": [{"type": "tool_use", "id": "t1", "name": "Read", "input": {"file_path": "/r/lib/a.dart"}}]}}),
        ];
        let lines: Vec<String> = transcript.iter().map(Value::to_string).collect();
        fs::write(dir.join("agent-a1.jsonl"), lines.join("\n") + "\n").unwrap();

        let mut runs = WorkflowRuns::default();
        let first = WorkflowRunUpdate {
            task_id: Some("task-1".into()),
            name: Some("review".into()),
            transcript_dir: Some(dir.to_string_lossy().into()),
            status: Some(WorkflowRunStatus::Running),
            phases: Some(vec!["Look".into()]),
            ..update("call-1")
        };
        runs.event(&ChatEvent::WorkflowRunUpdate(first), 100, |_| Some("msg-1".into()));
        let read = WorkflowRuns { runs: std::mem::take(&mut runs.runs) }.finish_read(true, &HashSet::new(), 200);
        let run = &read[0];
        assert_eq!(run["status"], "running");
        assert_eq!(run["messageId"], "msg-1");
        assert_eq!(run["canStop"], true);
        let agent = &run["agents"][0];
        assert_eq!(agent["label"], "scan");
        assert_eq!(agent["state"], "done");
        assert_eq!(agent["resultValue"]["found"], 2);
        assert_eq!(agent["toolsUsed"], json!(["Read"]));
        assert_eq!(agent["tokens"], 17, "a message's lines count once, at its largest");
        assert_eq!(agent["model"], "claude-x");

        // A settled run stays settled; one whose process is gone stops.
        let mut runs = WorkflowRuns::default();
        let done = WorkflowRunUpdate { status: Some(WorkflowRunStatus::Completed), ..update("call-2") };
        runs.event(&ChatEvent::WorkflowRunUpdate(done), 100, |_| None);
        let again = WorkflowRunUpdate { status: Some(WorkflowRunStatus::Running), ..update("call-2") };
        runs.event(&ChatEvent::WorkflowRunUpdate(again), 150, |_| None);
        let working = WorkflowRunUpdate { status: Some(WorkflowRunStatus::Running), ..update("call-3") };
        runs.event(&ChatEvent::WorkflowRunUpdate(working), 160, |_| None);
        let read = runs.finish_read(false, &HashSet::new(), 300);
        assert_eq!(read[0]["status"], "completed");
        assert_eq!(read[0]["endedAt"], 100);
        assert_eq!(read[1]["status"], "stopped");
        assert_eq!(read[1]["canStop"], false);

        let detail = agent_detail(&dir, "a1").unwrap();
        assert_eq!(detail["prompt"], "Scan it.\nTwice.");
        assert!(!detail["feed"].as_array().unwrap().is_empty(), "{detail}");
        assert!(agent_detail(&dir, "../a1").is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_prompt_without_a_marker_is_the_message_trimmed() {
        assert_eq!(agent_prompt("  Do it.  ").as_deref(), Some("Do it."));
        assert_eq!(agent_prompt("   "), None);
    }
}
