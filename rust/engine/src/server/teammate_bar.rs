//! The bar under a teammate's composer (tbar1): a changed agent, model or
//! reasoning acted on, a turn held until the chat that pick ended is over
//! and no other agent is on a turn, the conversation handed over to an
//! agent that missed part of it, and the conversation started over.

use super::*;
use crate::teammate_chat::{chat_on, HARNESSES};

/// What a teammate's chat is launched on: its agent, model and reasoning.
fn pick_of(record: &Map<String, Value>) -> [String; 3] {
    ["providerId", "model", "effort"].map(|key| record.get(key).and_then(Value::as_str).unwrap_or_default().to_string())
}

impl Engine {
    /// saveTeammate: the record written, then a changed agent, model or
    /// reasoning acted on before the reply, so a turn sent on it finds the
    /// chat already marked.
    pub(super) async fn save_teammate(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(String::from);
        let (dir, id) = (text("workspaceDir").unwrap_or_default(), text("teammateId"));
        let values = m.get("values").and_then(Value::as_object).cloned().unwrap_or_default();
        let full_access = values.get("access").and_then(Value::as_str).map(|a| a == "full");
        let (root, given, mate) = (PathBuf::from(&self.config.data_root), dir.clone(), id.clone());
        let done = tokio::task::spawn_blocking(move || {
            let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
            let pick = |id: &str| crate::team_store::record(&workspace, id).ok().map(|r| pick_of(&r));
            let before = id.as_deref().and_then(&pick);
            let saved = crate::team_store::upsert(&workspace, id.as_deref(), &values)?;
            let changed = before.is_some() && before != id.as_deref().and_then(&pick);
            Ok((saved, workspace, changed))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        if let (Ok((_, workspace, true)), Some(id)) = (&done, &mate) {
            self.retire_teammate_chats(&given, workspace, id);
        }
        if done.is_ok() {
            self.automations_wake.notify_one();
        }
        // Access is the running chat's at once: no need to end it.
        if let (Ok((_, workspace, _)), Some(id), Some(on)) = (&done, &mate, full_access) {
            self.set_teammate_access(workspace, id, on);
        }
        let st = self.state.locked();
        let reply = match done {
            Ok((saved, _, _)) => with_id(msg(saved), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// Teammate [id]'s running chats, on every agent.
    pub(super) fn teammate_chats(&self, workspace: &Path, id: &str) -> Vec<(ChatTarget, String)> {
        let st = self.state.locked();
        HARNESSES
            .iter()
            .filter_map(|provider| {
                let chat = chat_on(workspace, id, provider);
                let sid = Self::live_sid(&st, &chat.session_key())?.to_string();
                Some((chat, sid))
            })
            .collect()
    }

    /// Whether running chat [sid] is on a turn; a process per turn is its turn.
    fn teammate_on_turn(&self, chat: &ChatTarget, sid: &str) -> bool {
        crate::providers::per_turn(&chat.provider) || self.turn_open(sid)
    }

    /// Whether chat [sid] is one a changed pick ends once its turn has.
    fn is_retired(&self, sid: &str) -> bool {
        self.retired.locked().contains(sid)
    }

    /// The chat teammate [id] reads as and is stopped on: [target], its
    /// record's agent, unless another agent is still on a turn, which stays
    /// the chat until that ends.
    pub(super) fn teammate_shown(&self, workspace: &Path, id: &str, target: ChatTarget) -> ChatTarget {
        self.teammate_chats(workspace, id)
            .into_iter()
            .find(|(chat, sid)| chat.provider != target.provider && self.teammate_on_turn(chat, sid))
            .map_or(target, |(chat, _)| chat)
    }

    /// Whether a turn to [target] has to wait ([settle_teammate]).
    pub(super) fn teammate_unsettled(&self, workspace: &Path, id: &str, target: &ChatTarget) -> bool {
        self.teammate_chats(workspace, id)
            .iter()
            .any(|(chat, sid)| self.is_retired(sid) || (chat.provider != target.provider && self.teammate_on_turn(chat, sid)))
    }

    /// Whether any of teammate [id]'s chats is on a turn.
    pub(super) fn teammate_working(&self, workspace: &Path, id: &str) -> bool {
        self.teammate_chats(workspace, id).iter().any(|(chat, sid)| self.teammate_on_turn(chat, sid))
    }

    /// Waits until a turn to [target] may go in: every chat of teammate
    /// [id] that a changed pick retired has ended, once its turn has, and
    /// no other agent is on a turn. Nothing is written to a retired chat,
    /// so none is ended with a turn just sent to it.
    pub(super) async fn settle_teammate(&self, workspace: &Path, id: &str, target: &ChatTarget) {
        loop {
            let mut waiting = false;
            for (chat, sid) in self.teammate_chats(workspace, id) {
                let retired = self.is_retired(&sid);
                if self.teammate_on_turn(&chat, &sid) {
                    waiting |= retired || chat.provider != target.provider;
                } else if retired {
                    self.end_retired(&chat, &sid).await;
                }
            }
            if !waiting {
                return;
            }
            tokio::time::sleep(PANE_POLL).await;
        }
    }

    /// Puts teammate [id]'s running chats on full access or back on asking;
    /// turned on, what they wait on goes through.
    fn set_teammate_access(self: &Arc<Self>, workspace: &Path, id: &str, on: bool) {
        let chats = self.teammate_chats(workspace, id);
        let mut st = self.state.locked();
        for (_, sid) in chats {
            let lines = st.sessions.get_mut(&sid).map(|s| s.approvals.set_full_access(on)).unwrap_or_default();
            for line in lines {
                self.input(&mut st, &sid, line.as_bytes());
            }
        }
    }

    /// removeTeammate: the record taken out, the teammate's chats ended,
    /// then its folders deleted in the background. A folder that will not
    /// go now is the next run's sweep's.
    pub(super) async fn remove_teammate(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(String::from);
        let (root, dir, id) = (PathBuf::from(&self.config.data_root), text("workspaceDir").unwrap_or_default(), text("teammateId"));
        let done = tokio::task::spawn_blocking(move || {
            let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
            let id = id.ok_or((ERROR_BAD_REQUEST, "teammateId is missing".to_string()))?;
            crate::team_store::remove(&workspace, &id)?;
            Ok((workspace, id))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        if let Ok((workspace, id)) = &done {
            // Off the team, so no new launch starts; one in flight is waited out.
            while HARNESSES.iter().any(|p| self.wakes.waking(&chat_on(workspace, id, p).session_key())) {
                tokio::time::sleep(PANE_POLL).await;
            }
            for (_, sid) in self.teammate_chats(workspace, id) {
                {
                    // Stopped by the operator: its ending is no failure to record.
                    let st = self.state.locked();
                    if let Some(recorder) = st.sessions.get(&sid).and_then(|s| s.recorder.as_ref()) {
                        recorder.stopped();
                    }
                }
                self.terminate(&sid).await;
                self.retired.locked().remove(&sid);
            }
            let (workspace, id) = (workspace.clone(), id.clone());
            std::thread::spawn(move || crate::team_leftovers::clear(&workspace, &id));
        }
        let st = self.state.locked();
        let reply = match done {
            Ok(_) => with_id(msg(json!({"type": "ok"})), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// Ends the chats of teammate [id] that stay up between turns, each
    /// once the turn it is on has ended, so its next turn starts one on its
    /// record as it now reads, resuming the conversation on the same agent.
    /// A process per turn reads the record every turn.
    fn retire_teammate_chats(self: &Arc<Self>, given: &str, workspace: &Path, id: &str) {
        for provider in HARNESSES.into_iter().filter(|p| !crate::providers::per_turn(p)) {
            let chat = chat_on(workspace, id, provider);
            let key = chat.session_key();
            let live = self.live_chat(&chat);
            if let Some(sid) = &live {
                self.retired.locked().insert(sid.clone());
            } else if !self.wakes.waking(&key) {
                continue;
            }
            let (eng, given, ws, id) = (self.clone(), given.to_string(), workspace.to_path_buf(), id.to_string());
            tokio::spawn(async move {
                let sid = match live {
                    Some(sid) => sid,
                    None => {
                        // A launch in flight started on the record as it was.
                        while eng.wakes.waking(&key) {
                            tokio::time::sleep(PANE_POLL).await;
                        }
                        let Some(sid) = eng.live_chat(&chat) else { return };
                        eng.retired.locked().insert(sid.clone());
                        sid
                    }
                };
                while eng.turn_open(&sid) {
                    tokio::time::sleep(PANE_POLL).await;
                }
                let ended = eng.end_retired(&chat, &sid).await;
                // A turn waiting on this says how its own wake goes.
                let waking = HARNESSES.iter().any(|p| eng.wakes.waking(&chat_on(&ws, &id, p).session_key()));
                if ended && !waking {
                    let st = eng.state.locked();
                    eng.announce_wake(&st, &given, &chat, Some(&id), "asleep", None, json!({}));
                }
            });
        }
    }

    /// Ends retired chat [sid] unless a turn runs on it; whether it did.
    pub(super) async fn end_retired(&self, chat: &ChatTarget, sid: &str) -> bool {
        if !self.is_retired(sid) || self.turn_open(sid) {
            return false;
        }
        log(format!("tbar1: ending chat {sid} for {}: its teammate's pick changed", chat.session_key()));
        self.terminate(sid).await;
        self.retired.locked().remove(sid)
    }

    /// [sent] as a turn to [target] carries it (tbar1): behind the
    /// hand-over brief when its agent missed part of the conversation. Read
    /// before the turn's own record is written; the transcript keeps the
    /// words alone.
    pub(super) async fn handed_over(&self, workspace: &Path, id: &str, target: &ChatTarget, sent: &str) -> String {
        let (ws, id, provider) = (workspace.to_path_buf(), id.to_string(), target.provider.clone());
        let brief = tokio::task::spawn_blocking(move || crate::teammate_chat::hand_over_to(&ws, &id, &provider));
        match brief.await.ok().flatten() {
            Some(brief) => format!("{brief}\n\n{sent}"),
            None => sent.to_string(),
        }
    }

    /// clearTeammateChat: the teammate's chat ended on every agent, a turn
    /// in flight with it, then its conversation emptied and forgotten.
    pub(super) async fn clear_teammate_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let (given, ws) = match self.team_workspace(m).await {
            Ok(found) => found,
            Err((code, e)) => return refuse(self, code, e),
        };
        let id = m.get("teammateId").and_then(Value::as_str).unwrap_or_default().to_string();
        let (eng, w, mate) = (self.clone(), ws.clone(), id.clone());
        let found = tokio::task::spawn_blocking(move || {
            let roster = team::read_team(&w).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
            let t = roster.iter().find(|t| t.id == mate).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {mate}")))?;
            // The proposal still waiting goes with the transcript it stands
            // in, and a claim on it is let go. Nothing is filed as dismissed:
            // its id is what it says, and the same thread proposed again shows.
            let target = team::chat_target(&w, t);
            let shown = eng.teammate_shown(&w, &t.id, target.clone());
            let standing = eng.teammate_view(t, &shown).1.as_ref().and_then(crate::teammate_proposals::Standing::of);
            if let Some(standing) = standing {
                crate::teammate_proposals::release(&w, &t.id, standing.id());
            }
            Ok(target)
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())));
        let target = match found {
            Ok(target) => target,
            Err((code, e)) => return refuse(self, code, e),
        };
        // A launch in flight would resume the conversation being forgotten.
        while HARNESSES.iter().any(|p| self.wakes.waking(&chat_on(&ws, &id, p).session_key())) {
            tokio::time::sleep(PANE_POLL).await;
        }
        for (_, sid) in self.teammate_chats(&ws, &id) {
            {
                // Stopped by the operator: its ending is no failure to record.
                let st = self.state.locked();
                if let Some(recorder) = st.sessions.get(&sid).and_then(|s| s.recorder.as_ref()) {
                    recorder.stopped();
                }
            }
            self.terminate(&sid).await;
            self.retired.locked().remove(&sid);
        }
        let (w, mate) = (ws.clone(), id.clone());
        let cleared = tokio::task::spawn_blocking(move || crate::teammate_chat::clear(&w, &mate)).await.unwrap_or_else(|e| Err(e.to_string()));
        if let Err(why) = cleared {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        crate::chat_cache::wake(&target.thread_id);
        let st = self.state.locked();
        self.announce_wake(&st, &given, &target, Some(&id), "asleep", None, json!({}));
        self.reply(&st, cid, ok(&rid));
    }
}
