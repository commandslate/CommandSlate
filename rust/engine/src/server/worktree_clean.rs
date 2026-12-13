// A worktree's build output cleared from the Worktrees dialog (wtm4). With
// `stop` (wtm7) whatever runs in it is stopped first: every session inside
// it (runs, terminals, tasks) with its process tree, and the chat of the
// thread holding it and of that thread's sub-threads, put to sleep with its
// conversation kept, so the thread runs again on its next turn. Nothing is
// cleared until a fresh read finds nothing left running there; a session
// that will not stop refuses the clear and is named. Without `stop` an
// in-use worktree is refused with what runs in it. The cleanup rules clear
// through `worktrees::clear_build_output`, which never stops anything.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::*;

/// How long a stop has to show in the sessions before the clear gives up.
const SETTLE: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 5 });
const SETTLE_TICK: Duration = Duration::from_millis(100);

/// Folders whose sessions a test's stop leaves running: the stand-in for a
/// process that will not die.
#[cfg(test)]
pub(super) static SPARED: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

/// Why a clear was refused, with what runs (or still runs) in the worktree.
type Refusal = (&'static str, String, Vec<worktrees::Running>);

impl Engine {
    /// `clearBuildOutput`: refusals carry `running`, the sessions named; a
    /// clear after a stop carries `stopped`.
    pub(super) async fn clear_build_output(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (workspace, repo, path) = (field("workspaceDir"), field("repo"), field("path"));
        let stop = m.get("stop") == Some(&Value::Bool(true));
        let answer = self.clear_worktree_build(&workspace, &repo, &path, stop).await;
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why, running)) => {
                let mut refused = coded_error(&rid, code, &why);
                if !running.is_empty() {
                    refused["running"] = worktrees::running_json(&running);
                }
                refused
            }
        };
        self.reply(&st, cid, reply);
    }

    /// Clears the build output of [repo]'s worktree at [path], stopping
    /// what runs there first when [stop]. Answers the reply body.
    pub(super) async fn clear_worktree_build(self: &Arc<Self>, workspace: &str, repo: &str, path: &str, stop: bool) -> Result<Value, Refusal> {
        let root = PathBuf::from(&self.config.data_root);
        let found = {
            let (root, workspace, repo, path) = (root.clone(), workspace.to_string(), repo.to_string(), path.to_string());
            tokio::task::spawn_blocking(move || worktrees::clear_target(&root, &workspace, &repo, &path)).await
        };
        let target = found.unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string()))).map_err(|(code, why)| (code, why, Vec::new()))?;
        let running = self.running_in(&root, workspace, &target);
        let mut stopped = Vec::new();
        if !running.is_empty() {
            if !stop {
                return Err((ERROR_WORKTREE_REFUSED, worktrees::running_refusal(path, &running), running));
            }
            log(format!("stopping {} session(s) in {path} to clear its build output", running.len()));
            self.stop_running(&running).await;
            let left = self.settle(&root, workspace, &target).await;
            if !left.is_empty() {
                let names: Vec<&str> = left.iter().map(|r| r.title.as_str()).collect();
                log(format!("not clearing {path}: still running after the stop: {}", names.join(", ")));
                let why = format!("could not stop everything in {path}: {} still running; nothing was cleared", names.join(", "));
                return Err((ERROR_WORKTREE_REFUSED, why, left));
            }
            stopped = running;
        }
        // The last look is taken where the clear runs, so nothing that started meanwhile is cleared under.
        let in_use = self.worktrees_in_use(&root, workspace);
        let (repo, path, workspace) = (repo.to_string(), path.to_string(), workspace.to_string());
        let cleared = tokio::task::spawn_blocking(move || worktrees::clear_build_output(&root, &workspace, &repo, &path, &in_use))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let mut body = cleared.map_err(|(code, why)| (code, why, Vec::new()))?;
        if !stopped.is_empty() {
            body["stopped"] = worktrees::running_json(&stopped);
        }
        Ok(body)
    }

    /// What runs in [target] now.
    fn running_in(&self, root: &Path, workspace: &str, target: &worktrees::ClearTarget) -> Vec<worktrees::Running> {
        self.worktrees_in_use(root, workspace).running_in(&target.path, target.thread.as_ref())
    }

    /// Stops [running]: each chat's turn marked stopped and its question
    /// taken down, then every session ended with its process tree at once.
    /// A chat ends as a quiet one is put to sleep, its conversation kept for
    /// the next turn; the thread, its worktree and its runs' rows stay.
    async fn stop_running(self: &Arc<Self>, running: &[worktrees::Running]) {
        let mut chats: Vec<(ChatTarget, Option<String>)> = Vec::new();
        let mut sids: Vec<String> = Vec::new();
        {
            let mut st = self.state.locked();
            for r in running {
                let Some(session) = st.sessions.get_mut(&r.session_id) else { continue };
                #[cfg(test)]
                if SPARED.locked().iter().any(|dir| threads::same_path(dir, &session.cwd)) {
                    continue;
                }
                if let Some(chat) = session.chat.clone() {
                    if let Some(recorder) = &session.recorder {
                        recorder.stopped();
                    }
                    session.approvals.stop_asking();
                    chats.push((chat, session.teammate_id.clone()));
                }
                sids.push(r.session_id.clone());
            }
        }
        self.stop_sessions(&sids).await;
        let st = self.state.locked();
        for (chat, teammate) in &chats {
            let given = chat.session_key().workspace_dir;
            self.announce_wake(&st, &given, chat, teammate.as_deref(), "asleep", None, json!({"suspended": true}));
            if teammate.is_none() {
                self.announce_chat(&st, &chat.thread_id);
            }
        }
        let runs: Vec<_> = self.cli_runs.locked().iter().filter(|r| sids.contains(&r.sid)).cloned().collect();
        for run in &runs {
            self.announce_runs(&st, run);
        }
    }

    /// Reads what runs in [target] until it is nothing or [SETTLE] runs
    /// out; answers what is left.
    async fn settle(&self, root: &Path, workspace: &str, target: &worktrees::ClearTarget) -> Vec<worktrees::Running> {
        let began = Instant::now();
        loop {
            let left = self.running_in(root, workspace, target);
            if left.is_empty() || began.elapsed() >= SETTLE {
                return left;
            }
            tokio::time::sleep(SETTLE_TICK).await;
        }
    }
}
