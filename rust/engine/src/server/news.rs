// Agent news (news1): what a chat the engine runs has for the operator, for
// a client's notifications. One watcher per chat session reads the
// session's turns and what it waits on, and tells every connection that
// asked (`watchAgentNews`) as `agentNews`. Whether and how the operator
// hears of it is the client's: its settings, its focus, what is on screen.

use std::sync::Arc;
use std::time::Instant;

use serde_json::json;

use super::*;
use crate::chat_work::{BackgroundRun, WorkStatus};

/// What one read of a chat found.
#[derive(Clone, Copy, Default, PartialEq, Debug)]
pub(super) struct Reading {
    pub open: bool,
    pub ended: u64,
    pub failed: bool,
    /// Questions and tool approvals waiting on the operator.
    pub waiting: usize,
}

/// One piece of news.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum News {
    Finished,
    Failed,
    NeedsYou,
}

impl News {
    fn kind(self) -> &'static str {
        match self {
            News::Finished => "finished",
            News::Failed => "failed",
            News::NeedsYou => "needsYou",
        }
    }
}

/// The news between two readings: a turn that ended, then anything newly
/// waiting. A chat that waits on more than it did needs the operator again.
pub(super) fn between(before: Reading, now: Reading) -> Vec<News> {
    let mut out = Vec::new();
    if now.ended > before.ended && !now.open {
        out.push(if now.failed { News::Failed } else { News::Finished });
    }
    if now.waiting > before.waiting {
        out.push(News::NeedsYou);
    }
    out
}

/// Whether [id]'s approvals wait for the operator however long nobody
/// watches: a teammate's while an automation of it runs, and those of a
/// thread a teammate started. Neither is allowed, nor refused, by the
/// workspace's `unattended_tool_policy`: an automation has the access it was
/// given and no more.
fn waits_for_operator(ws: &Path, id: &str, teammate: bool) -> bool {
    if teammate {
        return crate::team_automations::HomeState::read(ws, id).is_running(None);
    }
    threads::read_threads(ws).is_ok_and(|all| {
        all.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(id) && r.get("fromTeammate").and_then(Value::as_object).is_some())
    })
}

/// How long no window may watch before a tool approval is settled by the
/// workspace's `unattended_tool_policy`, so a window reloading is not
/// taken for the operator leaving.
const UNATTENDED_AFTER: std::time::Duration = std::time::Duration::from_secs(5);

impl Engine {
    /// Does what the workspace's watch_end_action says for each of [ended]
    /// (watch1): news for the operator, louder for a failure, or a turn
    /// for an agent whose harness does not wake it itself. A wake for
    /// several goes once, with each outcome in it.
    async fn watches_ended(self: &Arc<Self>, workspace: &Path, dir: &str, target: &ChatTarget, ended: Vec<(BackgroundRun, String)>) {
        let ws = workspace.to_path_buf();
        let action = tokio::task::spawn_blocking(move || crate::workspace_settings::watch_end_action(&ws)).await.unwrap_or("notify");
        let mut wake = Vec::new();
        for (run, tail) in &ended {
            match chat_work::on_watch_end(action, &target.provider, run) {
                chat_work::WatchEnd::Nothing => {}
                chat_work::WatchEnd::Wake => wake.push(chat_work::wake_line(run, tail)),
                chat_work::WatchEnd::Notify => {
                    let kind = if run.status == WorkStatus::Failed { "watchFailed" } else { "watchEnded" };
                    let mut notice = json!({
                        "type": "agentNews",
                        "workspaceDir": dir,
                        "threadId": target.thread_id,
                        "kind": kind,
                        "label": run.label,
                    });
                    if let Some(code) = run.exit_code {
                        notice["exitCode"] = json!(code);
                    }
                    let st = self.state.locked();
                    for conn in st.conns.values().filter(|c| c.watches_news) {
                        conn.control(notice.clone());
                    }
                }
            }
        }
        if !wake.is_empty() {
            if let Err(e) = self.deliver_line(dir, &target.thread_id, &wake.join("\n\n"), false, false).await {
                log(format!("could not wake {} for its ended watch: {e}", target.thread_id));
            }
        }
    }

    /// Follows [sid] while it runs. A tool approval it waits on with no
    /// operator's window watching (`watchAgentNews`) is settled at once by
    /// the workspace's `unattended_tool_policy`, as CommandSlateMCP's
    /// `approve_tool_use` settles one with no `app-attached.lease`. [teammate] is the teammate's id for a
    /// teammate's chat, which is what the news names in place of a thread.
    pub(super) fn watch_news(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, teammate: Option<String>, sid: &str) {
        let (eng, sid) = (self.clone(), sid.to_string());
        let workspace_dir = workspace.to_string_lossy().into_owned();
        let workspace_path = workspace.to_path_buf();
        let pane = crate::questions::pane_dir(target);
        let id = teammate.clone().unwrap_or_else(|| target.thread_id.clone());
        let target = target.clone();
        tokio::spawn(async move {
            let mut before = Reading::default();
            // When the running turn was first seen open.
            let mut started: Option<Instant> = None;
            // Since when no operator's window has been watching.
            let mut alone_since: Option<Instant> = None;
            // The question last seen waiting, to tell when it runs out.
            let mut waiting_on: Option<String> = None;
            // The background work last seen running (watch1), and the turns
            // ended when it was last looked for: it starts on a turn, so it
            // is looked for when one ends, then on every poll while any runs.
            let mut watched: HashSet<String> = HashSet::new();
            let mut watch_looked_at: Option<u64> = None;
            let mut agents_at_work = false;
            loop {
                let read = {
                    let mut st = eng.state.locked();
                    st.sessions.get_mut(&sid).map(|s| {
                        let turns = s.recorder.as_ref().map(|r| r.turns()).unwrap_or_default();
                        let approvals = s.waiting_approvals().len();
                        // The engine's own turn is quiet until it ends.
                        let quiet = s.quiet_turn;
                        if quiet && turns.ended > before.ended && !turns.open {
                            s.quiet_turn = false;
                        }
                        (s.running(), turns, approvals, quiet)
                    })
                };
                let Some((running, turns, mut approvals, quiet)) = read else { return };
                let windowed = {
                    let st = eng.state.locked();
                    st.conns.values().any(|c| c.watches_news && !c.closed)
                };
                if windowed {
                    alone_since = None;
                } else if alone_since.is_none() {
                    alone_since = Some(Instant::now());
                }
                if approvals > 0 && alone_since.is_some_and(|at| at.elapsed() >= UNATTENDED_AFTER) {
                    let (dir, who, mate) = (workspace_path.clone(), id.clone(), teammate.is_some());
                    let allow = tokio::task::spawn_blocking(move || {
                        (!waits_for_operator(&dir, &who, mate)).then(|| crate::workspace_settings::unattended_allows(&dir))
                    })
                    .await
                    .unwrap_or(None);
                    if let Some(allow) = allow {
                        let mut st = eng.state.locked();
                        let lines = st.sessions.get_mut(&sid).map_or_else(Vec::new, |s| s.settle_unattended(allow));
                        log(format!("settled {} tool approvals for {sid} with no window open (allow: {allow})", lines.len()));
                        for line in &lines {
                            eng.input(&mut st, &sid, line.as_bytes());
                        }
                        approvals = 0;
                    } else {
                        // Looked at again only every few seconds while it waits.
                        alone_since = Some(Instant::now());
                    }
                }
                // A teammate asks nothing through the pane's question file.
                let asking = if teammate.is_none() {
                    let dir = pane.clone();
                    let seen = waiting_on.take();
                    let root = PathBuf::from(&eng.config.data_root);
                    let workspace = workspace_path.clone();
                    let thread = id.clone();
                    tokio::task::spawn_blocking(move || {
                        let now =
                            crate::questions::pending(&dir, now_ms()).and_then(|q| q.get("requestId").and_then(Value::as_str).map(String::from));
                        // The question seen last went unanswered until its window closed.
                        if let Some(seen) = seen.filter(|seen| now.as_deref() != Some(seen.as_str())) {
                            if let Some(kind) = crate::questions::expired(&dir, &seen, now_ms()) {
                                crate::event_log::record_decision(&root, &workspace, &seen, &thread, "expired", Some(&kind));
                            }
                        }
                        now
                    })
                    .await
                    .unwrap_or(None)
                } else {
                    None
                };
                let asked = asking.is_some();
                waiting_on = asking;
                // Only a failure the app announces reads as one; any other ending is finished.
                let now = Reading { open: turns.open, ended: turns.ended, failed: turns.alarmed, waiting: approvals + usize::from(asked) };
                if now.open && started.is_none() {
                    started = Some(Instant::now());
                }
                let mut news = between(before, now);
                if quiet {
                    news.retain(|n| *n == News::NeedsYou);
                }
                // shelf1: what needs the operator ends a snooze now, not at the next
                // tick. Any failed turn does, those the app does not announce too.
                let broke = turns.broke && !now.open && now.ended > before.ended;
                if teammate.is_none() && (broke || news.contains(&News::NeedsYou)) {
                    eng.shelf_look(&workspace_path, &id, broke).await;
                }
                if !news.is_empty() {
                    let turn_ms = started.map(|at| at.elapsed().as_millis() as u64);
                    let st = eng.state.locked();
                    for each in news {
                        let mut notice = json!({
                            "type": "agentNews",
                            "workspaceDir": workspace_dir,
                            "threadId": id,
                            "kind": each.kind(),
                        });
                        if teammate.is_some() {
                            notice["teammate"] = json!(true);
                        }
                        if each != News::NeedsYou {
                            if let Some(ms) = turn_ms {
                                notice["turnMs"] = json!(ms);
                            }
                        }
                        for conn in st.conns.values().filter(|c| c.watches_news) {
                            conn.control(notice.clone());
                        }
                    }
                }
                if teammate.is_none() && running && (!watched.is_empty() || agents_at_work || (!now.open && watch_looked_at != Some(now.ended))) {
                    watch_looked_at = Some(now.ended);
                    let (e, t, seen) = (eng.clone(), target.clone(), watched.clone());
                    let check = tokio::task::spawn_blocking(move || e.check_watches(&t, &seen)).await.ok().flatten();
                    if let Some(check) = check {
                        watched = check.running;
                        agents_at_work = check.agents;
                        if !check.ended.is_empty() {
                            eng.watches_ended(&workspace_path, &workspace_dir, &target, check.ended).await;
                        }
                    }
                }
                if now.ended != before.ended && !now.open {
                    started = None;
                }
                before = now;
                if !running {
                    return;
                }
                tokio::time::sleep(PANE_POLL).await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_turn_ending_is_news_once_and_a_failure_says_so() {
        let open = Reading { open: true, ended: 0, ..Default::default() };
        assert!(between(Reading::default(), open).is_empty());
        let done = Reading { open: false, ended: 1, ..Default::default() };
        assert_eq!(between(open, done), vec![News::Finished]);
        assert!(between(done, done).is_empty());
        let failed = Reading { ended: 2, failed: true, ..Default::default() };
        assert_eq!(between(done, failed), vec![News::Failed]);
    }

    #[test]
    fn an_automations_approvals_wait_for_the_operator_whatever_the_policy() {
        let ws = std::env::temp_dir().join(format!("cs-news-waits-{}", std::process::id())).join("workspaces").join("board");
        std::fs::create_dir_all(&ws).unwrap();
        crate::threads::seed_threads(&ws, r#"[{"id": "t-mine"}, {"id": "t-mates", "fromTeammate": {"id": "m-1", "name": "Ops"}}]"#);
        assert!(!waits_for_operator(&ws, "m-1", true), "a turn the operator asked for follows the policy");
        crate::team_automations::update(&ws, "m-1", |s| s.push_run(json!({"id": "r", "status": "running"}))).unwrap();
        assert!(waits_for_operator(&ws, "m-1", true));
        assert!(waits_for_operator(&ws, "t-mates", false));
        assert!(!waits_for_operator(&ws, "t-mine", false));
        let _ = std::fs::remove_dir_all(ws.parent().unwrap().parent().unwrap());
    }

    #[test]
    fn something_new_to_answer_needs_the_operator_and_an_answer_does_not() {
        let asking = Reading { open: true, waiting: 1, ..Default::default() };
        assert_eq!(between(Reading { open: true, ..Default::default() }, asking), vec![News::NeedsYou]);
        assert!(between(asking, Reading { open: true, ..Default::default() }).is_empty());
        let more = Reading { waiting: 2, ..asking };
        assert_eq!(between(asking, more), vec![News::NeedsYou]);
    }
}
