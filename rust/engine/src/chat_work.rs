// The agent's own plan as one checklist in the work log, background commands
// and monitors, and the live build card, as a desk chat folds them. The read's half is
// `server/chat_work.rs`.
//
// The desk fold (`team::DeskFold`) hands this what it projects before it is
// folded into messages, and every tapped event after. A hook that changes a
// message already folded (a plan step's checklist) puts its id on
// [touched] so a delta carries it. Owned by the plan, background work and
// build sub-thread.

mod plan;
mod runs;

use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use indexmap::IndexMap;
use serde_json::{json, Map, Value};

use crate::chat::ChatEvent;
use crate::link_chat::{Kind, Message, Projected};

pub use plan::{is_plan_tool, Plan};
pub use runs::{shell_command, unwrap_shell_command, AgentAtWork, Build, Watching, Work as BackgroundRun, WorkStatus};

/// The most builds and background runs a chat keeps; the oldest go first.
const MAX_TRACKED: usize = 64;
/// The most a step's streamed output keeps, from its end.
const LIVE_OUTPUT_MAX: usize = 64 * 1024;

type Extras = HashMap<String, Map<String, Value>>;

/// A call the chat made, as the hooks need it when its result or task comes.
#[derive(Clone, Debug)]
struct Call {
    message_id: String,
    name: String,
    args: Map<String, Value>,
    at: i64,
}

/// What the chat's work log keeps beside its messages: the turn's plan,
/// the background work, the builds.
#[derive(Clone, Debug, Default)]
pub struct Work {
    plan: Plan,
    /// Tool-use id to the call, oldest first.
    calls: IndexMap<String, Arc<Call>>,
    /// By the step each runs in, oldest first.
    builds: IndexMap<String, Build>,
    /// Background commands and monitors by their call's id, oldest first.
    background: IndexMap<String, BackgroundRun>,
    /// The environment a command's paths expand against.
    env: Option<Arc<[(String, String)]>>,
}

/// The background runs the operator stopped by hand (watch1), by call id, with
/// when: kept beside [transcript], since a run whose task the harness cannot
/// stop, or whose end never reached the transcript, would be watched forever.
pub fn operator_stopped(transcript: &Path) -> HashMap<String, i64> {
    let text = std::fs::read_to_string(stopped_file(transcript)).unwrap_or_default();
    text.lines()
        .filter_map(|line| {
            let (id, at) = line.split_once('\t')?;
            Some((id.to_string(), at.parse().ok()?))
        })
        .collect()
}

/// Notes that the operator stopped run [id] at [at], for [operator_stopped].
pub fn note_operator_stopped(transcript: &Path, id: &str, at: i64) -> std::io::Result<()> {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(stopped_file(transcript))?;
    writeln!(file, "{id}\t{at}")
}

fn stopped_file(transcript: &Path) -> PathBuf {
    let mut name = transcript.file_name().unwrap_or_default().to_os_string();
    name.push(".stopped");
    transcript.with_file_name(name)
}

fn touch(touched: &mut Vec<String>, id: &str) {
    if touched.last().map(String::as_str) != Some(id) {
        touched.push(id.to_string());
    }
}

fn cap<V>(map: &mut IndexMap<String, V>) {
    while map.len() > MAX_TRACKED {
        map.shift_remove_index(0);
    }
}

impl Work {
    /// The builds, oldest first.
    pub fn builds(&self) -> impl Iterator<Item = &Build> {
        self.builds.values()
    }

    /// The background commands and monitors, oldest first.
    pub fn background(&self) -> impl Iterator<Item = &BackgroundRun> {
        self.background.values()
    }

    /// The build step [message_id] runs, or the background run it started.
    pub fn build(&self, message_id: &str) -> Option<&Build> {
        self.builds.get(message_id)
    }

    pub fn background_run(&self, id: &str) -> Option<&BackgroundRun> {
        self.background.get(id)
    }

    /// The background work the agent waits on, summed with the [agents] at
    /// work (watch1); None when none runs.
    pub fn watching(&self, agents: &[AgentAtWork]) -> Option<Watching> {
        Watching::of(self.background(), agents)
    }

    /// What runs in the background with nobody waiting on it (a server, a
    /// watcher): noted on the thread's row, never the thread working.
    pub fn left_up(&self) -> Option<Watching> {
        Watching::left_up(self.background())
    }

    /// The agent's `wait_for_background` call: each run [args] names, by its
    /// task id or its call's, is waited on, or with `waiting` false no longer.
    fn wait(&mut self, args: &Map<String, Value>) {
        let waiting = args.get("waiting").and_then(Value::as_bool).unwrap_or(true);
        let named: Vec<&str> = args.get("tasks").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::trim).collect();
        for run in self.background.values_mut() {
            if named.iter().any(|t| run.task_id.as_deref() == Some(*t) || run.tool_id == *t) {
                run.awaited = waiting;
            }
        }
    }

    /// The process that ran the chat is gone, and what it ran with it.
    pub fn process_gone(&mut self, at: i64) {
        for run in self.background.values_mut().filter(|r| r.status == WorkStatus::Running) {
            run.status = WorkStatus::Stopped;
            run.ended_at = Some(at);
        }
    }

    /// This work with the runs the operator stopped ([operator_stopped]) ended
    /// as stopped, as every reader of a watch must see it; borrowed when none is.
    pub fn stopped_by(&self, stopped: &HashMap<String, i64>) -> Cow<'_, Work> {
        let hit = |r: &BackgroundRun| r.status == WorkStatus::Running && stopped.contains_key(&r.tool_id);
        if !self.background.values().any(hit) {
            return Cow::Borrowed(self);
        }
        let mut work = self.clone();
        for run in work.background.values_mut().filter(|r| hit(r)) {
            run.status = WorkStatus::Stopped;
            run.ended_at = stopped.get(&run.tool_id).copied();
        }
        Cow::Owned(work)
    }

    /// The agent's plan as it stands.
    pub fn todos(&self) -> &[crate::chat::event::TodoItem] {
        &self.plan.todos
    }

    /// Shared, not copied: every call and result of a transcript asks for it.
    fn env(&mut self) -> Arc<[(String, String)]> {
        self.env.get_or_insert_with(|| crate::build_run::process_env().into()).clone()
    }

    /// A turn opened by item [item_id] at [at].
    pub fn turn_started(&mut self, _item_id: &str, _at: i64) {
        self.plan.turn_started();
        // What already ended has been seen. It is kept, marked, so a reader
        // that last saw it running still learns how it ended (watch1).
        for w in self.background.values_mut().filter(|w| w.status != WorkStatus::Running) {
            w.seen = true;
        }
    }

    /// What the projector made of one item, before it is folded into
    /// [messages]; [extras] is the desk's by message id.
    pub fn projected(&mut self, out: &[Projected], _messages: &[Message], _extras: &mut Extras, _touched: &mut Vec<String>, _at: i64) {
        for p in out {
            if let Projected::ToolCall { message_id, tool_id, name, args, at } = p {
                let call = Call { message_id: message_id.clone(), name: name.clone(), args: args.clone(), at: *at };
                self.calls.insert(tool_id.clone(), Arc::new(call));
                while self.calls.len() > MAX_TRACKED * 4 {
                    self.calls.shift_remove_index(0);
                }
            }
        }
    }

    /// One event the chat's parser tapped (ShellTaskStarted, ShellTaskEnded,
    /// a Codex or Grok plan update).
    pub fn event(&mut self, event: &ChatEvent, item_id: &str, messages: &mut Vec<Message>, extras: &mut Extras, touched: &mut Vec<String>, at: i64) {
        match event {
            ChatEvent::ToolUseStarted { id, name, args } => self.call(id, name, args, extras, touched),
            ChatEvent::ToolResult { id, result, is_error, tool_use_result, .. } => {
                self.result(id, result, *is_error, tool_use_result.as_ref(), extras, touched, at)
            }
            ChatEvent::ToolProgress { id, output, elapsed_seconds, replace, .. } => {
                let Some(call) = self.calls.get(id) else { return };
                let Some(build) = self.builds.get_mut(&call.message_id) else { return };
                if let Some(output) = output.as_deref().filter(|o| !o.is_empty()) {
                    if *replace {
                        build.live_output = output.to_string();
                    } else {
                        build.live_output.push_str(output);
                    }
                    if build.live_output.len() > LIVE_OUTPUT_MAX {
                        let mut cut = build.live_output.len() - LIVE_OUTPUT_MAX;
                        while !build.live_output.is_char_boundary(cut) {
                            cut += 1;
                        }
                        build.live_output.drain(..cut);
                    }
                }
                if elapsed_seconds.is_some() {
                    build.elapsed_seconds = *elapsed_seconds;
                }
            }
            ChatEvent::ShellTaskStarted { id, task } => self.task_started(id, task),
            ChatEvent::ShellTaskEnded { id, status, exit_code } => {
                if let Some(run) = self.background.get_mut(id) {
                    if run.status == WorkStatus::Running {
                        run.status = WorkStatus::of(status, *exit_code);
                        run.exit_code = *exit_code;
                        run.ended_at = Some(at);
                    }
                }
                if let Some(build) = self.calls.get(id).and_then(|c| self.builds.get_mut(&c.message_id)) {
                    build.task_status = Some(status.clone());
                    build.task_exit_code = *exit_code;
                    build.task_ended_at = Some(at);
                }
            }
            ChatEvent::PlanUpdated(todos) => {
                // A snapshot replaces the task-tool list, so a later TaskUpdate
                // cannot bring the old steps back.
                self.plan.snapshot(todos);
                let step = match self.plan.step.clone() {
                    Some(step) => step,
                    None => {
                        // No plan call to draw it on (Codex, Grok): a step of its own.
                        let id = format!("{item_id}:plan");
                        let seq = messages.last().map_or(0, |m| m.seq);
                        messages.push(Message {
                            id: id.clone(),
                            seq,
                            kind: Kind::Tool,
                            text: "Planned".into(),
                            at,
                            detail: String::new(),
                            diff: String::new(),
                            result: String::new(),
                            result_is_error: false,
                        });
                        extras.entry(id.clone()).or_default().insert("tool".into(), json!("update_plan"));
                        self.plan.step = Some(id.clone());
                        id
                    }
                };
                self.draw_plan(&step, extras, touched);
            }
            ChatEvent::TurnComplete { .. } => self.settle_open(at, false, touched, extras),
            ChatEvent::TurnAborted { .. } | ChatEvent::BackendError { is_fatal: true, notice: false, .. } | ChatEvent::AuthRequiredError { .. } => {
                self.settle_open(at, true, touched, extras)
            }
            _ => {}
        }
    }

    /// The plan as it stands, on the turn's plan step [step].
    fn draw_plan(&self, step: &str, extras: &mut Extras, touched: &mut Vec<String>) {
        extras.entry(step.to_string()).or_default().insert("plan".into(), plan::todo_json(&self.plan.todos));
        touch(touched, step);
    }

    fn call(&mut self, tool_id: &str, name: &str, args: &Map<String, Value>, extras: &mut Extras, touched: &mut Vec<String>) {
        if runs::is_wait(name) {
            self.wait(args);
            return;
        }
        let Some(call) = self.calls.get(tool_id).cloned() else { return };
        // The plan: the turn's first plan step draws it, the rest give it their row.
        let changed = self.plan.on_call(tool_id, name, args);
        if is_plan_tool(name) || changed.is_some() {
            match self.plan.step.clone() {
                None => self.plan.step = Some(call.message_id.clone()),
                Some(step) if step != call.message_id => {
                    extras.entry(call.message_id.clone()).or_default().insert("planUpdate".into(), json!(true));
                    touch(touched, &call.message_id);
                }
                Some(_) => {}
            }
            let step = self.plan.step.clone().unwrap();
            self.draw_plan(&step, extras, touched);
            return;
        }
        // A build gets its live card.
        let env = self.env();
        if let Some(run) = runs::build_run_of(name, args, None, &env) {
            let build = Build {
                message_id: call.message_id.clone(),
                monitor: runs::is_monitor(name),
                run,
                started_at: call.at,
                resolved_at: None,
                result: None,
                is_error: false,
                stopped: false,
                live_output: String::new(),
                elapsed_seconds: None,
                task_status: None,
                task_exit_code: None,
                task_ended_at: None,
            };
            self.builds.insert(call.message_id.clone(), build);
            cap(&mut self.builds);
            extras.entry(call.message_id.clone()).or_default().insert("build".into(), json!(true));
            touch(touched, &call.message_id);
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn result(
        &mut self,
        tool_id: &str,
        result: &str,
        is_error: bool,
        output: Option<&Map<String, Value>>,
        extras: &mut Extras,
        touched: &mut Vec<String>,
        at: i64,
    ) {
        if self.plan.on_result(tool_id, result, is_error, output).is_some() {
            if let Some(step) = self.plan.step.clone() {
                self.draw_plan(&step, extras, touched);
            }
        }
        let Some(call) = self.calls.get(tool_id).cloned() else { return };
        if let Some(run) = self.background.get_mut(tool_id) {
            // The harness's own word for it, when the start gave one, stands.
            run.task_id = runs::task_id_of(result).or(run.task_id.take());
            run.output_path = crate::build_run::background_output_path(Some(result));
        }
        let env = self.env();
        // The result names a backgrounded run's file, which makes any command a card.
        let described = runs::build_run_of(&call.name, &call.args, Some(result), &env);
        let build = match (self.builds.get_mut(&call.message_id), described) {
            (Some(build), Some(run)) => {
                build.run = run;
                build
            }
            (Some(build), None) => build,
            (None, Some(run)) if run.is_background() => {
                self.builds.insert(
                    call.message_id.clone(),
                    Build {
                        message_id: call.message_id.clone(),
                        monitor: runs::is_monitor(&call.name),
                        run,
                        started_at: call.at,
                        resolved_at: None,
                        result: None,
                        is_error: false,
                        stopped: false,
                        live_output: String::new(),
                        elapsed_seconds: None,
                        task_status: None,
                        task_exit_code: None,
                        task_ended_at: None,
                    },
                );
                cap(&mut self.builds);
                self.builds.get_mut(&call.message_id).unwrap()
            }
            (None, _) => return,
        };
        build.result = Some(result.to_string());
        build.is_error = is_error;
        build.resolved_at = Some(at);
        let extra = extras.entry(call.message_id.clone()).or_default();
        if build.has_card() {
            extra.insert("build".into(), json!(true));
        } else {
            extra.remove("build");
        }
        touch(touched, &call.message_id);
    }

    fn task_started(&mut self, tool_id: &str, task: &str) {
        let Some(call) = self.calls.get(tool_id).cloned() else { return };
        if self.background.get(tool_id).is_some_and(|w| w.status == WorkStatus::Running) {
            return;
        }
        let env = self.env();
        let result = self.builds.get(&call.message_id).and_then(|b| b.result.clone());
        self.background.insert(
            tool_id.to_string(),
            BackgroundRun {
                tool_id: tool_id.to_string(),
                message_id: call.message_id.clone(),
                monitor: runs::is_monitor(&call.name),
                label: runs::work_label(&call.name, &call.args, &env),
                command: shell_command(&call.args),
                started_at: call.at,
                status: WorkStatus::Running,
                exit_code: None,
                ended_at: None,
                task_id: Some(task.to_string()).filter(|t| !t.is_empty()).or_else(|| result.as_deref().and_then(runs::task_id_of)),
                output_path: crate::build_run::background_output_path(result.as_deref()),
                seen: false,
                awaited: false,
            },
        );
        cap(&mut self.background);
    }

    /// The turn ended: its steps that never reported back are stopped, and
    /// with [process_gone] so are the background runs.
    fn settle_open(&mut self, at: i64, process_gone: bool, touched: &mut Vec<String>, _extras: &mut Extras) {
        for build in self.builds.values_mut() {
            if build.result.is_none() && !build.stopped && !build.background() {
                build.stopped = true;
                build.resolved_at.get_or_insert(at);
                touch(touched, &build.message_id);
            }
        }
        if !process_gone {
            return;
        }
        for run in self.background.values_mut().filter(|r| r.status == WorkStatus::Running) {
            run.status = WorkStatus::Stopped;
            run.ended_at = Some(at);
            if let Some(build) = self.builds.get_mut(&run.message_id) {
                if build.task_status.is_none() {
                    build.task_status = Some("stopped".into());
                    build.task_ended_at = Some(at);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
