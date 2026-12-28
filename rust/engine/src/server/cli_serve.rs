// The engine's end of `slatectl` (cli1), for the chats it runs: each running
// chat's pane is swept for requests, and each is answered. A run is a PTY session of the
// engine's, keyed on the workspace, so a client shows it as a terminal and
// it outlives the chat; the browser preview is the client's, asked for with
// `previewRequest`.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::cli_host::{self, Answer, Request, Target};

/// One run the CLI started.
#[derive(Clone)]
pub(super) struct Run {
    pub(super) sid: String,
    pub(super) origin: Origin,
    pub(super) name: String,
    pub(super) action: String,
    pub(super) stack: &'static str,
    pub(super) dir: String,
    pub(super) command: String,
    pub(super) started_at: String,
    /// Its output once its terminal was closed, for `run logs`.
    pub(super) closed_output: Option<String>,
    /// When it exited (epoch ms) and its exit code, kept past its session
    /// for the chat's run card (runcard1).
    pub(super) ended_at: Option<i64>,
    pub(super) exit_code: Option<i64>,
    /// When it last printed, was typed into or was used by its agent (epoch
    /// ms), for the idle stop (runlife1).
    pub(super) active_at: i64,
    /// The idle limit (ms) it was stopped at, when the idle stop ended it.
    pub(super) idle_stopped: Option<i64>,
    /// The `active_at` the clients were last told of, so a row's "stops in"
    /// is announced again once it drifts. Not handed on.
    pub(super) announced_at: i64,
    /// `run wait` calls waiting on it now: it is never idle while one is.
    pub(super) waiters: u32,
    /// The engine is stopping it, so its exit is no failure. Not handed on.
    pub(super) stopping: bool,
}

/// Who a run was started for: the workspace as the client names it, the
/// thread (empty for none), and the agent's pane, None for the operator's.
#[derive(Clone)]
pub(super) struct Origin {
    pub(super) given: String,
    pub(super) workspace: PathBuf,
    pub(super) thread_id: String,
    pub(super) pane: Option<PathBuf>,
}

impl Origin {
    pub(super) fn by_agent(&self) -> bool {
        self.pane.is_some()
    }
}

impl Run {
    /// What an upgrade (upg1) hands the next engine.
    pub(super) fn to_json(&self) -> Value {
        json!({
            "sid": self.sid,
            "given": self.origin.given,
            "workspace": self.origin.workspace.to_string_lossy(),
            "threadId": self.origin.thread_id,
            "pane": self.origin.pane.as_ref().map(|p| p.to_string_lossy().into_owned()),
            "name": self.name,
            "action": self.action,
            "stack": self.stack,
            "dir": self.dir,
            "command": self.command,
            "startedAt": self.started_at,
            "closedOutput": self.closed_output,
            "endedAt": self.ended_at,
            "exitCode": self.exit_code,
            "activeAt": self.active_at,
            "idleStopped": self.idle_stopped,
        })
    }

    pub(super) fn from_json(v: &Value) -> Option<Run> {
        let text = |k: &str| v.get(k).and_then(Value::as_str).map(String::from);
        Some(Run {
            sid: text("sid")?,
            origin: Origin {
                given: text("given")?,
                workspace: PathBuf::from(text("workspace")?),
                thread_id: text("threadId").unwrap_or_default(),
                pane: text("pane").map(PathBuf::from),
            },
            name: text("name")?,
            action: text("action")?,
            // A handful of names, so leaking each one handed on costs nothing.
            stack: Box::leak(text("stack").unwrap_or_default().into_boxed_str()),
            dir: text("dir").unwrap_or_default(),
            command: text("command").unwrap_or_default(),
            started_at: text("startedAt").unwrap_or_default(),
            closed_output: text("closedOutput"),
            ended_at: v.get("endedAt").and_then(Value::as_i64),
            exit_code: v.get("exitCode").and_then(Value::as_i64),
            active_at: v.get("activeAt").and_then(Value::as_i64).unwrap_or_else(now_ms),
            idle_stopped: v.get("idleStopped").and_then(Value::as_i64),
            announced_at: 0,
            waiters: 0,
            stopping: false,
        })
    }
}

/// Who asked, resolved once.
struct Call {
    given: String,
    workspace: PathBuf,
    pane: PathBuf,
    thread_id: String,
    request: Request,
}

impl Call {
    fn origin(&self) -> Origin {
        Origin { given: self.given.clone(), workspace: self.workspace.clone(), thread_id: self.thread_id.clone(), pane: Some(self.pane.clone()) }
    }
}

const RUN_COLS: u16 = 120;
const RUN_ROWS: u16 = 32;
/// How long a new run is watched for the local URL it prints.
const URL_WATCH_MS: i64 = 10 * 60 * 1000;

impl Engine {
    /// Takes [target]'s waiting requests and answers each in its own task,
    /// unless an app window holds the workspace and answers them itself.
    pub(super) async fn serve_cli(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget) {
        let (ws, pane) = (workspace.to_path_buf(), crate::questions::pane_dir(target));
        let taken = tokio::task::spawn_blocking(move || {
            cli_host::heartbeat(&ws);
            cli_host::take(&pane, now_ms())
        })
        .await
        .unwrap_or_default();
        for request in taken {
            let call = Call {
                given: given.to_string(),
                workspace: workspace.to_path_buf(),
                pane: crate::questions::pane_dir(target),
                thread_id: target.thread_id.clone(),
                request,
            };
            let eng = self.clone();
            tokio::spawn(async move {
                let budget = call.request.answer_budget_ms(now_ms());
                if budget <= 0 {
                    return;
                }
                let command = call.request.command.replace('.', " ");
                let answer = tokio::time::timeout(Duration::from_millis(budget as u64), eng.answer_cli(&call))
                    .await
                    .unwrap_or_else(|_| {
                        Answer::error(
                            "timeout",
                            format!(
                                "`slatectl {command}` was still going after {}s, which is as long as this call waits. It carries on in CommandSlate; check on it with `slatectl status` or `slatectl run list`.",
                                budget / 1000
                            ),
                        )
                    });
                let (pane, id) = (call.pane.clone(), call.request.id.clone());
                let _ = tokio::task::spawn_blocking(move || cli_host::respond(&pane, &id, &answer)).await;
            });
        }
    }

    async fn answer_cli(self: &Arc<Self>, call: &Call) -> Answer {
        // The agent at work on a run: its idle clock starts again (runlife1).
        let typed = match call.request.command.as_str() {
            "run.logs" | "run.url" | "run.reload" | "run.hot-restart" | "run.wait" => call.request.string("session"),
            "browser.open" => call.request.string("run"),
            _ => None,
        };
        if let Some(run) = typed.and_then(|t| self.find_run_for(call, &t)) {
            self.touch_run(&run.sid);
        }
        match call.request.command.as_str() {
            "status" => self.cli_status(call),
            "run.list" => self.cli_run_list(call).await,
            "run.start" => self.cli_run_start(call).await,
            "run.exec" => self.cli_run_exec(call).await,
            "run.stop" => self.cli_run_stop(call).await,
            "run.dismiss" => self.cli_run_dismiss(call),
            "run.restart" => self.cli_run_restart(call).await,
            "run.reload" => self.cli_hot(call, false).await,
            "run.hot-restart" => self.cli_hot(call, true).await,
            "run.logs" => self.cli_run_logs(call),
            "run.wait" => self.cli_run_wait(call).await,
            "run.url" => self.cli_run_url(call).await,
            "browser.open" => self.cli_browser_open(call).await,
            "browser.close" => self.cli_preview(call, None, None),
            other if other.starts_with("thread.") || other.starts_with("team.") || other.starts_with("project.") => {
                self.cli_thread(&call.thread_id, &call.request).await
            }
            other => Answer::error("invalid", format!("This CommandSlate does not know \"{other}\". It may be older than the CLI; update the app.")),
        }
    }

    pub(crate) fn thread_roots(&self, workspace: &Path, thread_id: &str) -> Vec<PathBuf> {
        thread_roots_in(Path::new(&self.config.data_root), workspace, thread_id)
    }

    /// The worktree or folder holding the caller's cwd,
    /// else the thread's first worktree, its first folder, the workspace's
    /// first folder.
    fn cli_checkout(&self, call: &Call) -> Option<String> {
        let record =
            threads::read_threads(&call.workspace).ok()?.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(call.thread_id.as_str()));
        let strings = |v: Option<&Value>, field: Option<&str>| -> Vec<String> {
            v.and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|e| match field {
                            Some(f) => e.get(f).and_then(Value::as_str),
                            None => e.as_str(),
                        })
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default()
        };
        let worktrees = strings(record.as_ref().and_then(|r| r.get("worktrees")), Some("path"));
        let folders = strings(record.as_ref().and_then(|r| r.get("folders")), None);
        let root = PathBuf::from(&self.config.data_root);
        let workspace_folders = crate::workspaces::facts(&root, &call.workspace).map(|f| f.folders).unwrap_or_default();
        let cwd = Path::new(&call.request.cwd);
        let best = worktrees
            .iter()
            .chain(&folders)
            .chain(&workspace_folders)
            .filter(|c| !call.request.cwd.is_empty() && cwd.starts_with(c))
            .max_by_key(|c| c.len());
        best.or(worktrees.first()).or(folders.first()).or(workspace_folders.first()).cloned()
    }

    fn cli_status(&self, call: &Call) -> Answer {
        let checkout = self.cli_checkout(call);
        let record = threads::read_threads(&call.workspace)
            .ok()
            .and_then(|all| all.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(call.thread_id.as_str())));
        let title = record.as_ref().and_then(|r| r.get("title")).and_then(Value::as_str).unwrap_or_default().to_string();
        let mode = record.as_ref().and_then(|r| r.get("mode")).and_then(Value::as_str).unwrap_or("chat").to_string();
        let runs = self.cli_runs.locked().clone();
        let live = runs.iter().filter(|r| self.run_live(&r.sid)).count();
        let text = format!(
            "CommandSlate {}\nPane:     {} ({})\nThread:   {} ({}, {})\nCheckout: {}\nRuns:     {live} live of {}",
            self.version(),
            title,
            call.thread_id,
            title,
            call.thread_id,
            mode,
            checkout.as_deref().unwrap_or("(none)"),
            runs.len(),
        );
        Answer::ok(
            text,
            json!({
                "app": {"version": self.version(), "workspaceDir": call.given},
                "pane": {"id": call.thread_id, "label": title},
                "thread": {"id": call.thread_id, "title": title, "mode": mode, "onScreen": false},
                "checkout": checkout,
                "repo": checkout,
                "onScreenThreadId": null,
                "runs": {"live": live, "total": runs.len()},
                "preview": {"open": false},
            }),
        )
    }

    pub(super) fn run_live(&self, sid: &str) -> bool {
        self.state.locked().sessions.get(sid).is_some_and(Session::running)
    }

    /// The threads an agent's run keeps working (runcard1): a run it started
    /// that is still going and will end of itself. A dev server, a watcher or
    /// anything that has printed a local URL stays up by design, so it never
    /// holds its thread in Working.
    pub(super) fn threads_running_work(&self) -> HashSet<String> {
        // Never under the state's lock: `start_run` takes the two the other way.
        let runs = self.cli_runs.locked().clone();
        runs.iter()
            .filter(|r| r.origin.by_agent() && !r.origin.thread_id.is_empty() && r.ended_at.is_none())
            .filter(|r| counts_as_work(&r.action, &r.command))
            .filter(|r| self.run_live(&r.sid))
            .filter(|r| self.run_output(r, 400).and_then(|t| cli_host::latest_url(&t)).is_none())
            .map(|r| r.origin.thread_id.clone())
            .collect()
    }

    pub(super) fn run_exit_code(&self, sid: &str) -> Option<i64> {
        self.state.locked().sessions.get(sid).and_then(|s| s.exit_code)
    }

    pub(super) fn run_json(&self, run: &Run) -> Value {
        let state = if self.run_live(&run.sid) {
            "running"
        } else if run.closed_output.is_some() {
            "closed"
        } else {
            "exited"
        };
        let mut out = json!({
            "id": run.sid,
            "name": run.name,
            "stack": run.stack,
            "action": run.action,
            "state": state,
            "exitCode": self.run_exit_code(&run.sid),
            "paneId": run.sid,
            "dir": run.dir,
            "command": run.command,
            "startedAt": run.started_at,
            "threadId": run.origin.thread_id,
            "byAgent": run.origin.by_agent(),
        });
        self.idle_fields(run, &mut out);
        out
    }

    /// [run]'s state as `run list` words it.
    pub(super) fn run_state_text(&self, run: &Run) -> String {
        let mut facts = serde_json::json!({});
        self.idle_fields(run, &mut facts);
        if let Some(minutes) = facts.get("idleMinutes").and_then(Value::as_i64) {
            return format!("stopped after {minutes} min idle");
        }
        if !self.run_live(&run.sid) {
            return format!("exited {}", self.run_exit_code(&run.sid).map_or("?".into(), |c| c.to_string()));
        }
        match facts.get("idleStopsAt").and_then(Value::as_i64) {
            Some(at) => format!("running (stops in {} min if idle)", super::run_lifetime::minutes_of((at - now_ms()).max(0))),
            None => "running".to_string(),
        }
    }

    fn run_title(run: &Run) -> String {
        format!("{}:{}", run.name, run.action)
    }

    /// The last [max] lines [run] printed, or None once its terminal is gone.
    pub(super) fn run_output(&self, run: &Run, max: usize) -> Option<String> {
        if let Some(kept) = &run.closed_output {
            return Some(cli_host::last_lines(kept, max));
        }
        let bytes = {
            let st = self.state.locked();
            match &st.sessions.get(&run.sid)?.body {
                Body::Pty(p) => p.ring.snapshot(&p.modes.restore()),
                Body::Pipe(_) => return None,
            }
        };
        Some(cli_host::last_lines(&cli_host::screen_text(&bytes), max))
    }

    /// By id, `name` or `name:action`, a live one first,
    /// then the newest.
    fn find_run(&self, typed: &str) -> Option<Run> {
        self.find_run_among(typed, |_| true)
    }

    /// The runs of [call]'s own thread, on its workspace.
    fn own_thread(call: &Call) -> impl Fn(&Run) -> bool + '_ {
        let at = call.workspace.to_string_lossy().into_owned();
        move |r: &Run| {
            !call.thread_id.is_empty() && r.origin.thread_id == call.thread_id && threads::same_path(&r.origin.workspace.to_string_lossy(), &at)
        }
    }

    /// [find_run] for a call, which an agent's chat always makes: its own
    /// thread's run of that name first, even an ended one, so a name two
    /// threads share never reaches the other's.
    fn find_run_for(&self, call: &Call, typed: &str) -> Option<Run> {
        self.find_run_among(typed, Self::own_thread(call)).or_else(|| self.find_run(typed))
    }

    /// [find_run_for], kept to the call's own thread for what ends a run
    /// (stop, dismiss, restart) and for the agents' run tools (`ownThread`):
    /// a run of another thread is refused by name.
    fn find_call_run(&self, call: &Call, typed: &str) -> Result<Run, Answer> {
        let strict = call.request.flag("ownThread") || matches!(call.request.command.as_str(), "run.stop" | "run.dismiss" | "run.restart");
        if let Some(run) = self.find_run_among(typed, Self::own_thread(call)) {
            return Ok(run);
        }
        if !strict {
            return self.find_run(typed).ok_or_else(|| self.no_run(typed));
        }
        if let Some(other) = self.find_run(typed) {
            return Err(Answer::of(
                "invalid",
                format!(
                    "{} belongs to another thread, so it was not touched. An agent stops only its own thread's runs; the operator can stop it in Run Tools.",
                    Self::run_title(&other)
                ),
                json!({"session": {"id": other.sid, "name": other.name, "threadId": other.origin.thread_id}}),
            ));
        }
        let mine: Vec<Run> = self.cli_runs.locked().iter().filter(|r| Self::own_thread(call)(r)).cloned().collect();
        let mut names: Vec<String> = mine.iter().map(Self::run_title).collect();
        names.sort();
        names.dedup();
        Err(Answer::error(
            "notFound",
            if names.is_empty() {
                format!("No run \"{typed}\": this thread has no runs.")
            } else {
                format!("No run \"{typed}\" in this thread. Its runs: {}.", names.join(", "))
            },
        ))
    }

    fn find_run_among(&self, typed: &str, keep: impl Fn(&Run) -> bool) -> Option<Run> {
        let runs: Vec<Run> = self.cli_runs.locked().iter().filter(|r| keep(r)).cloned().collect();
        if let Some(run) = runs.iter().rev().find(|r| r.sid == typed) {
            return Some(run.clone());
        }
        let (name, action) = match typed.rfind(':') {
            Some(i) => (&typed[..i], Some(typed[i + 1..].to_lowercase())),
            None => (typed, None),
        };
        let key = cli_host::slug(name);
        let hits: Vec<&Run> =
            runs.iter().rev().filter(|r| cli_host::slug(&r.name) == key && action.as_ref().is_none_or(|a| r.action.to_lowercase() == *a)).collect();
        hits.iter().find(|r| self.run_live(&r.sid)).or(hits.first()).map(|r| (*r).clone())
    }

    fn no_run(&self, typed: &str) -> Answer {
        let mut names: Vec<String> = self.cli_runs.locked().iter().map(Self::run_title).collect();
        names.dedup();
        Answer::error(
            "notFound",
            if names.is_empty() {
                "No run sessions yet. Start one with `slatectl run start`.".to_string()
            } else {
                format!("No session \"{typed}\". Sessions: {}.", names.join(", "))
            },
        )
    }

    async fn cli_run_list(self: &Arc<Self>, call: &Call) -> Answer {
        let checkout = self.cli_checkout(call);
        let dir = checkout.clone();
        let targets =
            tokio::task::spawn_blocking(move || dir.map(|d| cli_host::targets(Path::new(&d))).unwrap_or_default()).await.unwrap_or_default();
        let mut text = format!("Checkout: {}\n", checkout.as_deref().unwrap_or("(none)"));
        if targets.is_empty() {
            text.push_str("No run targets found here.\n");
        } else {
            text.push_str("Targets:\n");
            let mut projects: Vec<(String, Vec<&Target>)> = Vec::new();
            for t in &targets {
                let key = format!("{} {}", t.stack_name(), t.project);
                match projects.iter_mut().find(|(k, _)| *k == key) {
                    Some((_, list)) => list.push(t),
                    None => projects.push((key, vec![t])),
                }
            }
            for (key, list) in projects {
                let actions: Vec<String> = list.iter().map(|t| if t.is_default { format!("{}*", t.action) } else { t.action.clone() }).collect();
                text.push_str(&format!("  {key}: {}\n", actions.join(", ")));
            }
            text.push_str("  (* = default; start one with `slatectl run start <project>`)\n");
        }
        // The agents' run tools see their own thread's runs only.
        let own = call.request.flag("ownThread");
        let runs: Vec<Run> = self.cli_runs.locked().iter().filter(|r| !own || Self::own_thread(call)(r)).cloned().collect();
        let memory = self.runs_memory(&runs).await;
        text.push_str(if runs.is_empty() { "Sessions: none" } else { "Sessions:" });
        let mut sessions = Vec::new();
        for run in &runs {
            let mut row = self.run_json(run);
            let used = memory.as_ref().and_then(|(by_run, _)| by_run.get(&run.sid).copied());
            let mem = match used {
                Some(bytes) => {
                    row["memoryBytes"] = json!(bytes);
                    format!("  {}", super::run_lifetime::bytes_text(bytes))
                }
                None => String::new(),
            };
            text.push_str(&format!("\n  {}  {}{mem}  ({})", Self::run_title(run), self.run_state_text(run), run.sid));
            sessions.push(row);
        }
        let mut data = json!({
            "checkout": checkout,
            "targets": targets.iter().map(Target::to_json).collect::<Vec<_>>(),
            "sessions": sessions,
        });
        if let Some((_, m)) = &memory {
            text.push_str(&format!(
                "\nMemory: {} available of {} on this computer; the engine itself uses {}.",
                super::run_lifetime::bytes_text(m.available),
                super::run_lifetime::bytes_text(m.total),
                super::run_lifetime::bytes_text(m.engine),
            ));
            data["machine"] = json!({
                "totalBytes": m.total,
                "availableBytes": m.available,
                "usedBytes": m.total.saturating_sub(m.available),
                "engineBytes": m.engine,
            });
        }
        if let Some(limit) = self.run_idle_limit() {
            data["idleMinutes"] = json!(super::run_lifetime::minutes_of(limit.as_millis() as i64));
        }
        Answer::ok(text.trim_end(), data)
    }

    async fn cli_run_start(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("target").unwrap_or_default();
        let Some(checkout) = self.cli_checkout(call) else {
            return Answer::error("unavailable", "This pane is in no checkout.");
        };
        let dir = checkout.clone();
        let all = tokio::task::spawn_blocking(move || cli_host::targets(Path::new(&dir))).await.unwrap_or_default();
        let here = if call.request.cwd.is_empty() { checkout.clone() } else { call.request.cwd.clone() };
        let found = match cli_host::resolve(&typed, &cli_host::near(&all, &call.request.cwd), &here) {
            Ok(target) => Ok(target),
            Err(_) => cli_host::resolve(&typed, &all, &here),
        };
        match found {
            Ok(t) => self.cli_start(call, t.stack, &t.project, &t.action, &t.dir, &t.command).await,
            Err(message) => Answer::error("notFound", message),
        }
    }

    async fn cli_run_exec(self: &Arc<Self>, call: &Call) -> Answer {
        let Some(command) = call.request.string("command") else {
            return Answer::error("invalid", "Give it a command to run.");
        };
        let dir = match call.request.string("cwd") {
            Some(typed) if Path::new(&typed).is_absolute() => Some(typed),
            Some(typed) => Some(Path::new(&call.request.cwd).join(typed).to_string_lossy().into_owned()),
            None if !call.request.cwd.is_empty() => Some(call.request.cwd.clone()),
            None => self.cli_checkout(call),
        };
        let Some(dir) = dir.filter(|d| Path::new(d).is_dir()) else {
            return Answer::error("invalid", format!("No such directory: {}", call.request.cwd));
        };
        let name = call.request.string("name").unwrap_or_else(|| command.split_whitespace().next().unwrap_or("run").to_string());
        self.cli_start(call, "shell", &name, "exec", &dir, &command).await
    }

    /// Starts a run as a PTY session on the workspace, then `--open`s it.
    async fn cli_start(self: &Arc<Self>, call: &Call, stack: &'static str, name: &str, action: &str, dir: &str, command: &str) -> Answer {
        let run = match self.start_run(&call.origin(), stack, name, action, dir, command) {
            Ok(run) => run,
            Err(message) => return Answer::error("failed", format!("{name}:{action} did not start. {message}")),
        };
        let title = Self::run_title(&run);
        let mut data = json!({"session": self.run_json(&run)});
        let mut lines = vec![format!("Started {title} ({})", run.sid), format!("Command: {}", run.command)];
        if call.request.flag("open") {
            let opened = self.open_run_url(call, &run).await;
            if let Value::Object(more) = Value::Object(opened.data.clone()) {
                data.as_object_mut().unwrap().extend(more);
            }
            if opened.status != "ok" {
                lines.push(opened.text);
                return Answer::of(opened.status, lines.join("\n"), data);
            }
            lines.push(opened.text);
        }
        Answer::ok(lines.join("\n"), data)
    }

    /// A run of [command] in [dir] as a PTY session on [origin]'s workspace.
    /// An agent's has its pane's `slatectl` on its PATH; the operator's, the
    /// engine's own environment.
    pub(super) fn start_run(
        self: &Arc<Self>,
        origin: &Origin,
        stack: &'static str,
        name: &str,
        action: &str,
        dir: &str,
        command: &str,
    ) -> Result<Run, String> {
        let key = SessionKey { workspace_dir: origin.given.clone(), pane_id: crate::run_tools::pane_id(stack, name, action, dir) };
        let root = PathBuf::from(&self.config.data_root);
        // The base environment is the app's, whose PATH is bare when it was started from the Dock.
        let mut extra: HashMap<String, String> = std::env::var("PATH").map(|path| ("PATH".into(), path)).into_iter().collect();
        if let Some(pane) = &origin.pane {
            extra.extend(cli_host::chat_env(&root, &origin.workspace, pane, &origin.thread_id));
        }
        let label = if action == "exec" { name.to_string() } else { format!("{name}:{action}") };
        let mut st = self.state.locked();
        if st.draining {
            return Err("The engine is shutting down.".into());
        }
        if let Some(existing) = st.by_key.get(&key).cloned() {
            if st.sessions.get(&existing).is_some_and(Session::running) {
                return Err(if origin.by_agent() {
                    format!("It is running already ({existing}); `slatectl run restart {name}:{action}` starts it again.")
                } else {
                    format!("It is running already ({existing}).")
                });
            }
            self.forget(&mut st, &existing);
        }
        let spec = PtySpec { command_line: command, cwd: dir, cols: RUN_COLS, rows: RUN_ROWS, base_env: st.base_env.as_ref(), extra_env: &extra };
        let pty = process::start_pty(spec).map_err(|e| e.to_string())?;
        st.session_counter += 1;
        let sid = new_session_id(st.session_counter - 1);
        let (exited, _) = watch::channel(false);
        let (reaped, _) = watch::channel(false);
        let waiting = exited.subscribe();
        let session = Session {
            id: sid.clone(),
            key: key.clone(),
            label,
            started_at: iso8601_now(),
            pid: pty.started.pid,
            attached: HashSet::new(),
            exit_code: None,
            bytes_in: 0,
            bytes_out: 0,
            flushes: 0,
            input: Some(pty.started.input),
            fds: pty.started.fds,
            parked: None,
            exited,
            reaped,
            cwd: dir.to_string(),
            recorder: None,
            approvals: Default::default(),
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: None,
            on: None,
            last_active: Instant::now(),
            prewarm_unused: false,
            awaiting_token: None,
            teammate_id: None,
            chat: None,
            streamed_chars: 0,
            body: Body::Pty(Box::new(PtyBody {
                master: pty.master,
                ring: SessionRing::default(),
                modes: ModeTracker::default(),
                cols: RUN_COLS,
                rows: RUN_ROWS,
                cwd: dir.to_string(),
                thread: origin.thread_id.clone(),
            })),
        };
        st.sessions.insert(sid.clone(), session);
        st.by_key.insert(key.clone(), sid.clone());
        log(format!("spawned run {sid} for {key}"));
        let run = Run {
            sid: sid.clone(),
            origin: origin.clone(),
            name: name.to_string(),
            action: action.to_string(),
            stack,
            dir: dir.to_string(),
            command: command.to_string(),
            started_at: iso8601_now(),
            closed_output: None,
            ended_at: None,
            exit_code: None,
            active_at: now_ms(),
            idle_stopped: None,
            announced_at: now_ms(),
            waiters: 0,
            stopping: false,
        };
        self.cli_runs.locked().push(run.clone());
        self.announce_runs(&st, &run);
        self.arm_idle(&mut st);
        drop(st);
        tokio::spawn(self.clone().run_session(sid.clone(), false, pty.started.events));
        self.announce_run_end(&run, waiting);
        // Only an agent's run stops when idle; the operator's lives until
        // they stop it or its thread ends (runlife1).
        if origin.by_agent() {
            self.watch_idle(sid);
        }
        // And so does the local URL it prints, the first time it prints one.
        let (eng, serving) = (self.clone(), run.clone());
        tokio::spawn(async move {
            if eng.await_run_url(&serving, URL_WATCH_MS).await.is_some() {
                let st = eng.state.locked();
                eng.announce_runs(&st, &serving);
            }
        });
        Ok(run)
    }

    /// Its end shows in the client's list too: [waiting] is its session's
    /// `exited`.
    pub(super) fn announce_run_end(self: &Arc<Self>, run: &Run, mut waiting: watch::Receiver<bool>) {
        let (eng, done) = (self.clone(), run.clone());
        tokio::spawn(async move {
            let _ = waiting.wait_for(|gone| *gone).await;
            // Its end kept on the run, past its session (runcard1). The state's
            // lock before the runs', as `start_run` takes them.
            let st = eng.state.locked();
            let code = st.sessions.get(&done.sid).and_then(|s| s.exit_code);
            let mut failed = None;
            if let Some(r) = eng.cli_runs.locked().iter_mut().find(|r| r.sid == done.sid) {
                r.ended_at.get_or_insert_with(now_ms);
                r.exit_code = r.exit_code.or(code);
                failed = r.exit_code.filter(|c| *c != 0 && !r.stopping && r.idle_stopped.is_none());
            }
            // A thread's run that failed on its own, not one stopped, is news to the mods at once.
            if let Some(code) = failed.filter(|_| !done.origin.thread_id.is_empty()) {
                let target = json!({"target": done.name, "exitCode": code});
                crate::mod_events::tell_now(&done.origin.workspace, &done.origin.thread_id, crate::mod_events::RUN_FAILED, target);
            }
            eng.announce_runs(&st, &done);
            // The thread's chat carries the run's card and its working state.
            if !done.origin.thread_id.is_empty() {
                eng.announce_chat(&st, &done.origin.thread_id);
            }
        });
    }

    /// `runsChanged`: a client lists the run among its terminals.
    pub(super) fn announce_runs(&self, st: &State, run: &Run) {
        let event = json!({
            "type": "runsChanged",
            "workspaceDir": run.origin.given,
            "threadId": run.origin.thread_id,
            "sessionId": run.sid,
            "byAgent": run.origin.by_agent(),
        });
        for conn in st.conns.values().filter(|c| c.watches_threads) {
            conn.control(event.clone());
        }
    }

    async fn cli_run_stop(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let run = match self.find_call_run(call, &typed) {
            Ok(run) => run,
            Err(refused) => return refused,
        };
        let title = Self::run_title(&run);
        if !self.run_live(&run.sid) {
            return Answer::ok(format!("{title} was not running."), json!({"session": self.run_json(&run)}));
        }
        self.terminate(&run.sid).await;
        if self.run_live(&run.sid) {
            return Answer::of("failed", format!("Could not stop {title}: it is still running."), json!({"session": self.run_json(&run)}));
        }
        Answer::ok(format!("Stopped {title}."), json!({"session": self.run_json(&run)}))
    }

    fn cli_run_dismiss(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let run = match self.find_call_run(call, &typed) {
            Ok(run) => run,
            Err(refused) => return refused,
        };
        let title = Self::run_title(&run);
        if run.closed_output.is_some() {
            return Answer::ok(format!("{title} was closed already."), json!({"session": self.run_json(&run)}));
        }
        if self.run_live(&run.sid) {
            return Answer::of(
                "invalid",
                format!("{title} is still running. Stop it first with `slatectl run stop {typed}`."),
                json!({"session": self.run_json(&run)}),
            );
        }
        self.dismiss_run(&run);
        Answer::ok(format!("Closed {title}."), json!({"session": self.run_json(&run)}))
    }

    async fn cli_run_restart(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let run = match self.find_call_run(call, &typed) {
            Ok(run) => run,
            Err(refused) => return refused,
        };
        if self.run_live(&run.sid) {
            self.terminate(&run.sid).await;
            if self.run_live(&run.sid) {
                return Answer::error("failed", format!("Could not stop {}, so it was not restarted.", Self::run_title(&run)));
            }
        }
        self.cli_start(call, run.stack, &run.name, &run.action, &run.dir, &run.command).await
    }

    /// Presses a dev server's reload key (`r`, or `R` to restart) and answers
    /// with what it printed after.
    async fn cli_hot(self: &Arc<Self>, call: &Call, restart: bool) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let Some(run) = self.find_run_for(call, &typed) else {
            return self.no_run(&typed);
        };
        let title = Self::run_title(&run);
        let label = if restart { "hot restart" } else { "hot reload" };
        let data = json!({"session": self.run_json(&run)});
        if !self.run_live(&run.sid) {
            return Answer::of("unavailable", format!("{title} is not running. Start it with `slatectl run restart {typed}`."), data);
        }
        let before = self.run_output(&run, 2000).unwrap_or_default();
        let Some((tool, keys)) = cli_host::hot_keys(&run.command, &before, restart) else {
            return Answer::of(
                "unavailable",
                format!(
                    "{title} has no {label} key to press. slatectl knows flutter run, Metro (Expo, React Native) and dotnet watch; most other dev servers (Vite, Next.js, Django...) reload on save by themselves. Nothing was sent. `slatectl run restart {typed}` restarts it."
                ),
                data,
            );
        };
        if keys.is_empty() {
            return Answer::ok(format!("{tool} reloads on save by itself, so nothing was sent."), data);
        }
        let sent = {
            let st = self.state.locked();
            st.sessions.get(&run.sid).and_then(|s| s.input.as_ref()).is_some_and(|input| input.send(keys.to_vec()).is_ok())
        };
        if !sent {
            return Answer::of("unavailable", format!("Could not type into {title}: its terminal has no live process."), data);
        }
        let seen = before.lines().count();
        let deadline = now_ms() + call.request.wait_budget_ms(60).min(15_000);
        let mut after = String::new();
        while now_ms() < deadline && self.run_live(&run.sid) {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let now = self.run_output(&run, 2000).unwrap_or_default();
            let new: Vec<&str> = now.lines().skip(seen.saturating_sub(1)).collect();
            let joined = new.join("\n");
            if joined == after && !after.trim().is_empty() {
                break;
            }
            after = joined;
        }
        let text = after.trim();
        Answer::ok(
            if text.is_empty() { format!("Sent the {label} key to {title}.") } else { format!("Sent the {label} key to {title}:\n{text}") },
            data,
        )
    }

    fn cli_run_logs(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let Some(run) = self.find_run_for(call, &typed) else {
            return self.no_run(&typed);
        };
        let lines = call.request.integer("lines").unwrap_or(80).clamp(1, 2000) as usize;
        let Some(text) = self.run_output(&run, lines) else {
            return Answer::of(
                "unavailable",
                format!("The terminal for {} is closed, so its output is gone.", Self::run_title(&run)),
                json!({"session": self.run_json(&run)}),
            );
        };
        let trimmed = text.trim_end().to_string();
        Answer::ok(
            if trimmed.is_empty() { "(no output yet)".to_string() } else { trimmed.clone() },
            json!({"session": self.run_json(&run), "output": trimmed}),
        )
    }

    async fn cli_run_wait(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let Some(run) = self.find_run_for(call, &typed) else {
            return self.no_run(&typed);
        };
        // Never idle while the agent waits on it (runlife1).
        let _waiting = self.waiting_on(&run.sid);
        let lines = call.request.integer("lines").unwrap_or(40).clamp(1, 2000) as usize;
        let budget = call.request.wait_budget_ms(60);
        let deadline = now_ms() + budget;
        while self.run_live(&run.sid) && now_ms() < deadline {
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let tail = self.run_output(&run, lines).unwrap_or_default().trim_end().to_string();
        let title = Self::run_title(&run);
        let data = json!({"session": self.run_json(&run), "output": tail});
        if self.run_live(&run.sid) {
            return Answer::of("timeout", format!("{title} is still running after {}s.", budget / 1000), data);
        }
        let code = self.run_exit_code(&run.sid);
        let head = match code {
            Some(code) => format!("{title} exited {code}."),
            None => format!("{title} exited, but its exit code could not be read. Judge it by the output above."),
        };
        let text = if tail.is_empty() { head } else { format!("{tail}\n{head}") };
        Answer::of(if code == Some(0) { "ok" } else { "failed" }, text, data)
    }

    pub(super) async fn await_run_url(self: &Arc<Self>, run: &Run, budget_ms: i64) -> Option<String> {
        let deadline = now_ms() + budget_ms;
        loop {
            if let Some(url) = self.run_output(run, 400).and_then(|t| cli_host::latest_url(&t)) {
                return Some(url);
            }
            if !self.run_live(&run.sid) || now_ms() >= deadline {
                return None;
            }
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
    }

    async fn cli_run_url(self: &Arc<Self>, call: &Call) -> Answer {
        let typed = call.request.string("session").unwrap_or_default();
        let Some(run) = self.find_run_for(call, &typed) else {
            return self.no_run(&typed);
        };
        match self.await_run_url(&run, call.request.wait_budget_ms(60)).await {
            Some(url) => Answer::ok(url.clone(), json!({"url": url, "session": self.run_json(&run)})),
            None => Answer::of(
                "notFound",
                if self.run_live(&run.sid) {
                    format!("{} has not printed a local URL yet.", run.name)
                } else {
                    format!("{} is not running and printed no local URL.", run.name)
                },
                json!({"session": self.run_json(&run)}),
            ),
        }
    }

    async fn open_run_url(self: &Arc<Self>, call: &Call, run: &Run) -> Answer {
        let budget = call.request.wait_budget_ms(60);
        match self.await_run_url(run, budget).await {
            Some(url) => self.cli_preview(call, Some(url), call.request.string("note")),
            None if self.run_live(&run.sid) => Answer::error(
                "timeout",
                format!(
                    "No local URL from {} within {}s, so nothing was opened. Try `slatectl run url {} --wait 120`.",
                    run.name,
                    budget / 1000,
                    run.name
                ),
            ),
            None => Answer::error("failed", format!("{} stopped before it printed a URL. See `slatectl run logs {}`.", run.name, run.name)),
        }
    }

    async fn cli_browser_open(self: &Arc<Self>, call: &Call) -> Answer {
        if let Some(typed) = call.request.string("run") {
            let Some(run) = self.find_run_for(call, &typed) else {
                return self.no_run(&typed);
            };
            return self.open_run_url(call, &run).await;
        }
        let Some(typed) = call.request.string("url") else {
            return Answer::error("invalid", "Give a URL, or --run <session>.");
        };
        // A page file the agent made, from its thread's own folders.
        if crate::browser_relay::names_a_file(&typed) {
            return match crate::browser_relay::page_file_url(
                &typed,
                Path::new(&call.request.cwd),
                &self.thread_roots(&call.workspace, &call.thread_id),
            ) {
                Ok(url) => self.cli_preview(call, Some(url), call.request.string("note")),
                Err(why) => Answer::error("invalid", format!("\"{typed}\": {why}")),
            };
        }
        // A bare `localhost:3000` is what people type; it means http.
        let url = if typed.contains("://") { typed.clone() } else { format!("http://{typed}") };
        let scheme_ok = url.starts_with("http://") || url.starts_with("https://");
        let host = url.split("://").nth(1).unwrap_or_default().split(['/', ':', '?', '#']).next().unwrap_or_default();
        if !scheme_ok || host.is_empty() {
            return Answer::error("invalid", format!("\"{typed}\" is not an http(s) URL."));
        }
        self.cli_preview(call, Some(url), call.request.string("note"))
    }

    /// `previewRequest` to every client window: open [url] in the thread's
    /// browser preview, or close it.
    fn cli_preview(&self, call: &Call, url: Option<String>, note: Option<String>) -> Answer {
        let st = self.state.locked();
        let watchers: Vec<_> = st.conns.values().filter(|c| c.watches_threads).collect();
        if watchers.is_empty() {
            return Answer::error("unavailable", "No CommandSlate window is open to show the browser preview.");
        }
        let event = json!({
            "type": "previewRequest",
            "workspaceDir": call.given,
            "threadId": call.thread_id,
            "url": url,
            "note": note,
        });
        for conn in watchers {
            conn.control(event.clone());
        }
        match url {
            Some(url) => Answer::ok(
                format!("Opened {url} in the browser preview."),
                json!({"url": url, "finalUrl": url, "title": null, "loaded": false, "onScreen": false, "threadId": call.thread_id}),
            ),
            None => Answer::ok("Closed the browser preview.", Value::Null),
        }
    }
}

/// Whether a run with [action] (`exec` for a bare command) running [command]
/// ends of itself, so its thread is working while it goes (runcard1). A
/// server, a watcher or a follow never ends, so it does not count.
fn counts_as_work(action: &str, command: &str) -> bool {
    const STAYS_UP: [&str; 9] = ["dev", "serve", "server", "start", "preview", "watch", "storybook", "run", "open"];
    let action = action.to_lowercase();
    if action != "exec" {
        return !STAYS_UP.contains(&action.as_str());
    }
    let words: Vec<String> = command.split(|c: char| c.is_whitespace() || matches!(c, ':' | '/' | '.')).map(str::to_lowercase).collect();
    let stays_up =
        |w: &String| matches!(w.as_str(), "dev" | "serve" | "server" | "preview" | "storybook" | "--watch" | "-w" | "watch" | "-f" | "--follow");
    !words.iter().any(stays_up)
}

#[cfg(test)]
mod tests {
    use super::counts_as_work;

    #[test]
    fn builds_and_tests_count_as_work() {
        assert!(counts_as_work("exec", "npm run stills"));
        assert!(counts_as_work("exec", "cargo test -p cs-engine"));
        assert!(counts_as_work("build", "npm run build"));
        assert!(counts_as_work("test", "npm test"));
    }

    #[test]
    fn servers_and_watchers_do_not() {
        assert!(!counts_as_work("dev", "npm run dev"));
        assert!(!counts_as_work("start", "npm start"));
        assert!(!counts_as_work("exec", "npm run dev"));
        assert!(!counts_as_work("exec", "vite preview"));
        assert!(!counts_as_work("exec", "tsc --watch"));
        assert!(!counts_as_work("exec", "tail -f engine.log"));
        assert!(!counts_as_work("exec", "npm run storybook"));
        assert!(!counts_as_work("exec", "python -m http.server"));
    }
}

/// Every folder that is [thread_id]'s to work in: where it works (its own
/// directory, and its scratch folder with no project), its worktrees, its
/// folders and the workspace's.
pub(crate) fn thread_roots_in(data_root: &Path, workspace: &Path, thread_id: &str) -> Vec<PathBuf> {
    let record =
        threads::read_threads(workspace).ok().and_then(|all| all.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id)));
    let list = |key: &str, field: Option<&str>| -> Vec<PathBuf> {
        record
            .as_ref()
            .and_then(|r| r.get(key))
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|e| field.map_or(e.as_str(), |f| e.get(f).and_then(Value::as_str))).map(PathBuf::from).collect())
            .unwrap_or_default()
    };
    // Scratch first: a relative path is most likely what the agent just wrote there.
    let mut roots: Vec<PathBuf> = crate::threads_home::work_dirs(workspace, thread_id).into_iter().rev().collect();
    roots.extend(list("worktrees", Some("path")));
    roots.extend(list("folders", None));
    roots.extend(crate::workspaces::facts(data_root, workspace).map(|f| f.folders).unwrap_or_default().into_iter().map(PathBuf::from));
    roots
}
