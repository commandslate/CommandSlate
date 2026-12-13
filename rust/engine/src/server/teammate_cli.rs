// A teammate chat's own `slatectl` channel (`team::pane_dir`), where its
// `watch_threads`, `message_thread` and `start_thread` ask
// (`mcp_server/builder.rs`). It answers only `builder.threads`,
// `builder.message` and `builder.start`, for a teammate of any role, only
// about the threads it started (its record's `threads`) and their
// sub-threads, and starts one only when its threads start straight away;
// anything else it refuses. A teammate's chat is given no `slatectl`, so
// nothing else files here.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::*;
use crate::cli_host::{self, Answer, Request};

impl Engine {
    /// Answers teammate [teammate_id]'s channel while its session [sid] runs.
    pub(super) fn serve_teammate_cli(self: &Arc<Self>, workspace: &Path, teammate_id: &str, sid: &str) {
        let (eng, workspace, pane) = (self.clone(), workspace.to_path_buf(), crate::team::pane_dir(workspace, teammate_id));
        let (mate, sid) = (teammate_id.to_string(), sid.to_string());
        tokio::spawn(async move {
            let mut nudged = eng.pane_nudges.subscribe();
            loop {
                let running = eng.state.locked().sessions.get(&sid).is_some_and(Session::running);
                if !running {
                    return;
                }
                let (dir, ws) = (pane.clone(), workspace.clone());
                let taken = tokio::task::spawn_blocking(move || {
                    cli_host::heartbeat(&ws);
                    cli_host::take(&dir, now_ms())
                })
                .await
                .unwrap_or_default();
                for request in taken {
                    let (eng, workspace, pane, mate) = (eng.clone(), workspace.clone(), pane.clone(), mate.clone());
                    tokio::spawn(async move {
                        let budget = request.answer_budget_ms(now_ms());
                        if budget <= 0 {
                            return;
                        }
                        let answer =
                            tokio::time::timeout(Duration::from_millis(budget as u64), eng.answer_builder(&workspace, &mate, &request, budget))
                                .await
                                .unwrap_or_else(|_| Answer::error("timeout", format!("CommandSlate was still answering after {}s.", budget / 1000)));
                        let id = request.id.clone();
                        let _ = tokio::task::spawn_blocking(move || cli_host::respond(&pane, &id, &answer)).await;
                    });
                }
                tokio::select! {
                    _ = tokio::time::sleep(PANE_POLL) => {}
                    _ = nudged.changed() => {}
                }
            }
        });
    }

    async fn answer_builder(self: &Arc<Self>, workspace: &Path, teammate_id: &str, request: &Request, budget: i64) -> Answer {
        if request.command == "builder.ask" {
            return self.teammate_ask(workspace, teammate_id, &request.args).await;
        }
        if !matches!(request.command.as_str(), "builder.threads" | "builder.message" | "builder.start" | "builder.request") {
            return Answer::error("forbidden", format!("A teammate's channel does not take \"{}\".", request.command));
        }
        let (ws, id) = (PathBuf::from(workspace), teammate_id.to_string());
        let mate = tokio::task::spawn_blocking(move || crate::team::read_team(&ws).ok()?.into_iter().find(|t| t.id == id)).await.ok().flatten();
        let Some(mate) = mate else {
            return Answer::error("forbidden", "Only a teammate on the team starts, watches and messages its threads.");
        };
        if request.command == "builder.start" {
            if let Some(why) = start_refused(&mate.thread_start) {
                return Answer::error("forbidden", why);
            }
        }
        let own = own_threads(&mate.threads);
        let who = Teammate { id: &mate.id, name: &mate.name, workspace };
        self.builder_verb(&who, &own, &request.command, request.args.clone(), budget - 1000).await
    }
}

/// The teammate a thread tool is for.
pub(super) struct Teammate<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub workspace: &'a Path,
}

/// Why a teammate whose threads start as [thread_start] may not start one
/// itself, or None when it may: only one whose threads start straight away.
fn start_refused(thread_start: &str) -> Option<&'static str> {
    match thread_start {
        "auto" => None,
        "never" => Some("You do not start threads. Say the work needs one, and the developer will start it."),
        _ => Some("Your threads wait for the developer's yes: end your reply with the thread block instead, and they start it from the card."),
    }
}

/// The ids of the threads a teammate's record says it started, as kept.
fn own_threads(threads: &[Value]) -> Vec<String> {
    threads.iter().filter_map(|t| t.get("threadId").and_then(Value::as_str)).filter(|id| !id.is_empty()).map(String::from).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_builder_owns_the_threads_its_record_keeps() {
        let kept = [json!({"threadId": "t-2", "title": "b"}), json!({"title": "no id"}), json!({"threadId": ""}), json!({"threadId": "t-1"})];
        assert_eq!(own_threads(&kept), ["t-2", "t-1"]);
    }

    #[test]
    fn a_teammate_starts_a_thread_itself_only_when_its_threads_start_straight_away() {
        assert_eq!(start_refused("auto"), None);
        assert!(start_refused("propose").is_some_and(|why| why.contains("thread block")));
        assert!(start_refused("never").is_some());
    }
}
