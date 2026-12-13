// The engine's end of Run Tools (runt1): what can run in each of a
// workspace's checkouts, the operator's start, stop, restart and dismiss, and
// the dev servers list of every run on the workspace, the agents' `slatectl`
// runs among them. A run is the same PTY session `slatectl run` starts
// (`cli_serve.rs`), so a client shows its output as a terminal.

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::cli_serve::{Origin, Run};
use super::*;
use crate::{cli_host, run_tools};

/// Why a run request was refused.
type Refusal = (&'static str, String);

impl Engine {
    pub(super) async fn run_tools(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = match kind {
            "runTargets" => self.run_targets(m).await,
            "runList" => self.run_list(m),
            "runStart" => self.run_start(m).await,
            "runStop" | "runRestart" | "runDismiss" => self.run_change(kind, m).await,
            _ => Err((ERROR_BAD_REQUEST, format!("unknown run request {kind}"))),
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The workspace [m] names: as the client gave it, on disk, its
    /// folders, and its threads' records.
    fn run_workspace(&self, m: &Map<String, Value>) -> Result<(String, PathBuf, Vec<String>, Vec<Value>), Refusal> {
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let root = PathBuf::from(&self.config.data_root);
        let ws = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let folders = crate::workspaces::facts(&root, &ws).map(|f| f.folders).unwrap_or_default();
        let records = threads::read_threads(&ws).unwrap_or_default();
        Ok((given, ws, folders, records))
    }

    async fn run_targets(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refusal> {
        let (given, _, folders, records) = self.run_workspace(m)?;
        let checkouts = tokio::task::spawn_blocking(move || {
            run_tools::checkouts(&folders, &records)
                .into_iter()
                .filter(|c| Path::new(&c.path).is_dir())
                .map(|c| {
                    let targets = cli_host::targets(Path::new(&c.path));
                    c.to_json(&targets)
                })
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?;
        Ok(json!({"type": "runTargets", "workspaceDir": given, "checkouts": checkouts}))
    }

    /// The runs on [given] whose terminal is still open, newest last.
    pub(super) fn runs_on(&self, given: &str) -> Vec<Run> {
        let runs = self.cli_runs.locked().clone();
        let st = self.state.locked();
        runs.into_iter().filter(|r| threads::same_path(&r.origin.given, given) && st.sessions.contains_key(&r.sid)).collect()
    }

    /// A run as the dev servers list shows it.
    fn run_row(&self, run: &Run) -> Value {
        let running = self.run_live(&run.sid);
        let mut row = json!({
            "sessionId": run.sid,
            "name": run.name,
            "stack": run.stack,
            "action": run.action,
            "title": if run.action == "exec" { run.name.clone() } else { format!("{}:{}", run.name, run.action) },
            "running": running,
            "dir": run.dir,
            "command": run.command,
            "startedAt": run.started_at,
            "threadId": run.origin.thread_id,
            "byAgent": run.origin.by_agent(),
        });
        // A run the idle stop ended says so instead of an exit code (runlife1).
        self.idle_fields(run, &mut row);
        if let Some(code) = self.run_exit_code(&run.sid).filter(|_| !running && row.get("stoppedBy").is_none()) {
            row["exitCode"] = json!(code);
        }
        if let Some(url) = self.run_output(run, 400).and_then(|t| cli_host::latest_url(&t)) {
            row["url"] = json!(url);
        }
        row
    }

    fn run_list(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refusal> {
        let (given, _, _, records) = self.run_workspace(m)?;
        let rows = self.runs_on(&given).iter().map(|r| self.run_row(r)).collect();
        Ok(json!({"type": "runList", "workspaceDir": given, "groups": run_tools::groups(rows, &records)}))
    }

    async fn run_start(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refusal> {
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
        let (given, ws, folders, records) = self.run_workspace(m)?;
        let checkouts = run_tools::checkouts(&folders, &records);
        let (stack, name, action, dir, command) = if let Some(command) = text("command") {
            let dir = text("dir").ok_or((ERROR_BAD_REQUEST, "dir is missing".to_string()))?;
            if !Path::new(&dir).is_dir() {
                return Err((ERROR_RUN_REFUSED, format!("No such directory: {dir}")));
            }
            let name = text("name").unwrap_or_else(|| command.split_whitespace().next().unwrap_or("run").to_string());
            ("shell", name, "exec".to_string(), dir, command)
        } else {
            let checkout = text("checkout").ok_or((ERROR_BAD_REQUEST, "checkout or command is missing".to_string()))?;
            let listed = checkouts.iter().any(|c| threads::same_path(&c.path, &checkout));
            if !listed {
                return Err((ERROR_RUN_REFUSED, format!("{checkout} is not a checkout of this workspace.")));
            }
            let (stack, project, action) =
                (text("stack").unwrap_or_default(), text("project").unwrap_or_default(), text("action").unwrap_or_default());
            let at = checkout.clone();
            let targets = tokio::task::spawn_blocking(move || cli_host::targets(Path::new(&at))).await.unwrap_or_default();
            let t = run_tools::find(&targets, &stack, &project, &action)
                .ok_or_else(|| (ERROR_RUN_REFUSED, format!("{checkout} has no {project}:{action} to run.")))?;
            (t.stack, t.project.clone(), t.action.clone(), t.dir.clone(), t.command.clone())
        };
        let thread_id = run_tools::thread_of(&checkouts, &dir).and_then(|c| c.thread_id.clone()).or_else(|| text("threadId")).unwrap_or_default();
        let origin = Origin { given, workspace: ws, thread_id, pane: None };
        let run = self
            .start_run(&origin, stack, &name, &action, &dir, &command)
            .map_err(|e| (ERROR_RUN_REFUSED, format!("{name}:{action} did not start. {e}")))?;
        Ok(json!({"type": "runSession", "session": self.run_row(&run)}))
    }

    async fn run_change(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Value, Refusal> {
        let sid = m.get("sessionId").and_then(Value::as_str).unwrap_or_default();
        // Never under the state's lock: `start_run` takes the two the other way.
        let found = self.cli_runs.locked().iter().rev().find(|r| r.sid == sid).cloned();
        let run = found.filter(|r| self.state.locked().sessions.contains_key(&r.sid)).ok_or_else(|| (ERROR_RUN_REFUSED, format!("No run {sid}.")))?;
        match kind {
            "runStop" => {
                self.terminate(&run.sid).await;
                Ok(json!({"type": "runSession", "session": self.run_row(&run)}))
            }
            "runRestart" => {
                self.terminate(&run.sid).await;
                if self.run_live(&run.sid) {
                    return Err((ERROR_RUN_REFUSED, format!("Could not stop {}, so it was not restarted.", run.name)));
                }
                let again = self
                    .start_run(&run.origin, run.stack, &run.name, &run.action, &run.dir, &run.command)
                    .map_err(|e| (ERROR_RUN_REFUSED, format!("{} did not start again. {e}", run.name)))?;
                Ok(json!({"type": "runSession", "session": self.run_row(&again)}))
            }
            _ => {
                if self.run_live(&run.sid) {
                    return Err((ERROR_RUN_REFUSED, format!("{} is still running. Stop it first.", run.name)));
                }
                let row = self.run_row(&run);
                self.dismiss_run(&run);
                Ok(json!({"type": "runSession", "session": row}))
            }
        }
    }
}
