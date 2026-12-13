//! One teammate asking another for a turn (`message_teammate`, through the
//! asker's channel as `builder.ask`), and the answer going back
//! (`crate::team_asks` holds the rules). A free teammate takes the ask at
//! once; a busy one keeps it on its Home state, and the automations tick
//! hands it over once its turn is over. Each ask's turn is kept on the
//! teammate's Home as a run, and settling that run queues the answer.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;
use crate::async_client::AsyncClient;
use crate::cli_host::Answer;
use crate::team_asks;
use crate::team_automations::{self as auto, HomeState};

impl Engine {
    /// `builder.ask` from teammate [asker_id]: started now, queued, or refused with why.
    pub(super) async fn teammate_ask(self: &Arc<Self>, workspace: &Path, asker_id: &str, args: &Map<String, Value>) -> Answer {
        let said = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
        let (named, message, reason) = (said("teammate"), said("message"), said("reason"));
        let want_reply = args.get("reply").and_then(Value::as_bool) != Some(false);
        let take_over = args.get("takeOver").and_then(Value::as_bool) == Some(true);
        if named.is_empty() || message.is_empty() || reason.is_empty() {
            return Answer::error("bad_request", "Name the teammate, say what you are handing it (message) and why it is theirs (reason).");
        }
        let (eng, ws, asker) = (self.clone(), workspace.to_path_buf(), asker_id.to_string());
        let planned = tokio::task::spawn_blocking(move || -> Result<(String, String, Value, bool), String> {
            let team = crate::team_store::records(&ws).map_err(|(_, why)| why)?;
            let from = team_asks::find(&team, &asker).ok_or("Only a teammate on the team asks another.")?.clone();
            let Some(to) = team_asks::find(&team, &named).cloned() else {
                return Err(format!("There is no teammate \"{named}\". {}", team_asks::others(&team, &asker)));
            };
            let to_id = to.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let to_name = to.get("name").and_then(Value::as_str).unwrap_or(&to_id).to_string();
            let (from_state, to_state) = (HomeState::read(&ws, &asker), HomeState::read(&ws, &to_id));
            if let Some(why) = team_asks::refused(&from, &to, &from_state, &to_state) {
                return Err(why);
            }
            let ask = team_asks::ask(&from, &from_state, &message, &reason, want_reply, take_over);
            let free = eng.mate_free(&ws, &to_id);
            if !free {
                auto::update(&ws, &to_id, |s| s.queue_ask(ask.clone()))?;
            }
            Ok((to_id, to_name, ask, free))
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let (to_id, to_name, ask, free) = match planned {
            Ok(planned) => planned,
            Err(why) => return Answer::error("forbidden", why),
        };
        let back = if want_reply { " Its answer comes back to you as a turn." } else { "" };
        if !free {
            log(format!("ask from {asker_id} for {to_id}: queued"));
            return Answer::ok(
                format!("{to_name} is busy; your ask waits and runs when its turn is over.{back}"),
                json!({"status": "queued", "teammate": to_id}),
            );
        }
        let Some((client, _events)) = AsyncClient::connect(&self.config.data_root).await else {
            return Answer::error("unavailable", crate::slatectl_catalog::APP_NOT_OPEN);
        };
        match self.send_ask(&client, workspace, &to_id, &ask).await {
            Ok(()) => Answer::ok(format!("Asked {to_name}.{back}"), json!({"status": "started", "teammate": to_id})),
            Err(why) => Answer::error("refused", format!("{to_name} could not take it: {why}")),
        }
    }

    /// Starts [ask]'s turn in [teammate]'s chat and keeps it on its Home as a run.
    async fn send_ask(self: &Arc<Self>, client: &AsyncClient, ws: &Path, teammate: &str, ask: &Value) -> Result<(), String> {
        let given = ws.to_string_lossy().into_owned();
        let reply =
            client.request_any("teammateTurn", json!({"workspaceDir": given, "teammateId": teammate, "text": team_asks::turn_text(ask)})).await;
        match &reply {
            Some(r) if r.get("type").and_then(Value::as_str) != Some("error") => {}
            Some(r) => return Err(r.get("message").and_then(Value::as_str).unwrap_or("refused").to_string()),
            None => return Err("The engine did not answer.".to_string()),
        }
        let entry = team_asks::run_entry(ask, now_ms());
        let (ws, who) = (ws.to_path_buf(), teammate.to_string());
        tokio::task::spawn_blocking(move || auto::update(&ws, &who, |s| s.push_run(entry))).await.map_err(|e| e.to_string())??;
        log(format!("ask for {teammate}: started"));
        Ok(())
    }

    /// Hands each free teammate in the workspaces [open] the oldest ask waiting for it.
    pub(super) async fn deliver_asks(self: &Arc<Self>, open: &[String]) {
        let (eng, root, open) = (self.clone(), PathBuf::from(&self.config.data_root), open.to_vec());
        let due = tokio::task::spawn_blocking(move || {
            let mut due: Vec<(PathBuf, String, Value)> = Vec::new();
            for given in &open {
                let Ok(ws) = threads::known_workspace(&root, given) else { continue };
                for record in crate::team_store::records(&ws).unwrap_or_default() {
                    let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
                    if HomeState::read(&ws, id).asks().is_empty() || !eng.mate_free(&ws, id) {
                        continue;
                    }
                    if let Ok(Some(ask)) = auto::update(&ws, id, |s| s.take_ask()) {
                        due.push((ws.clone(), id.to_string(), ask));
                    }
                }
            }
            due
        })
        .await
        .unwrap_or_default();
        if due.is_empty() {
            return;
        }
        let Some((client, _events)) = AsyncClient::connect(&self.config.data_root).await else { return };
        for (ws, id, ask) in due {
            if let Err(why) = self.send_ask(&client, &ws, &id, &ask).await {
                log(format!("ask for {id} not started: {why}"));
            }
        }
    }
}

/// Queues the answer to each of [runs], [answerer]'s ask runs that just
/// settled with [reply], for the teammate that asked.
pub(super) fn queue_answers(ws: &Path, answerer: &str, runs: &[Value], reply: &str, failed: bool) {
    let Ok(record) = crate::team_store::record(ws, answerer) else { return };
    for run in runs {
        if let Some((asker, answer)) = team_asks::answer(run, &record, reply, failed) {
            if let Err(why) = auto::update(ws, &asker, |s| s.queue_ask(answer)) {
                log(format!("answer from {answerer} for {asker}: {why}"));
            }
        }
    }
}
