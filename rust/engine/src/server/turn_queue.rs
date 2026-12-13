// A thread's queued turns, held by the engine (queue2): the requests the
// queue box makes (`queueTurn`, `editQueuedTurn`, `moveQueuedTurn`,
// `removeQueuedTurn`, `sendQueuedTurnNow`) and the drain that sends the
// first one as the next turn whenever a turn ends, for every provider,
// whatever window shows the thread or none. The queue is kept on disk
// (`crate::turn_queue`), so an engine that restarts sends what waited.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;
use crate::turn_queue::{self, Change, Queued};

impl Engine {
    /// Whether [target]'s chat is on a turn, or a send to it is on its way,
    /// so a queued turn waits for it to end.
    pub(super) fn on_turn(&self, target: &ChatTarget) -> bool {
        let key = target.session_key();
        if self.wakes.waking(&key) {
            return true;
        }
        let st = self.state.locked();
        let Some(session) = st.by_key.get(&key).and_then(|sid| st.sessions.get(sid)) else {
            return false;
        };
        if !(session.running() && matches!(session.body, Body::Pipe(_))) {
            return false;
        }
        // A Grok chat's process is its turn.
        crate::providers::per_turn(&target.provider) || session.recorder.as_ref().is_some_and(|r| r.turns().open)
    }

    /// Whether any turn waits in [target]'s queue.
    pub(super) fn has_queued(&self, target: &ChatTarget) -> bool {
        !turn_queue::read(&crate::questions::pane_dir(target)).is_empty()
    }

    /// Holds [line] for a chat that is a process per turn and on a turn now,
    /// kept in the transcript as [record] when it goes; false when no turn
    /// runs, so the caller starts one.
    pub(super) fn queue_turn(&self, target: &ChatTarget, record: &str, line: &str) -> bool {
        let pane = crate::questions::pane_dir(target);
        {
            // The queue's lock is held over the check, as the drain holds
            // it, so a line is never queued after its turn's drain.
            let draining = self.turn_queues.locked();
            if self.live_chat(target).is_none() && !draining.contains(&pane) {
                return false;
            }
            if let Err(why) = push_turn(&pane, record, line) {
                log(format!("a line queued for thread {} was not kept: {why}", target.thread_id));
                return false;
            }
        }
        let st = self.state.locked();
        self.announce_chat(&st, &target.thread_id);
        true
    }

    /// Whether a turn for [target] waits for an upgrade (upg1) instead of
    /// starting: one is pending, and the turn would not join a reply in
    /// flight ([now] into an open turn).
    pub(super) fn holds_turn(&self, target: &ChatTarget, now: bool) -> bool {
        self.upgrade_pending() && !(now && self.on_turn(target))
    }

    /// Keeps a turn that would have started [target]'s next one in its
    /// queue while an upgrade waits (upg1): the turns running end, the
    /// engine hands over, and the new one sends it (`resume_queues`).
    pub(super) fn hold_turn(&self, target: &ChatTarget, record: &str, line: &str) -> Result<(), String> {
        let pane = crate::questions::pane_dir(target);
        {
            let _held = self.turn_queues.locked();
            push_turn(&pane, record, line)?;
        }
        log(format!("upg1: a turn for thread {} waits for the upgrade", target.thread_id));
        // A process-per-turn chat has no turn between now and the hand-over.
        self.per_turn_chats.locked().remove(&target.session_key());
        let st = self.state.locked();
        self.announce_chat(&st, &target.thread_id);
        Ok(())
    }

    /// The thread [m] names, its workspace, and the workspace dir as given.
    async fn queue_of(&self, m: &Map<String, Value>) -> Result<(String, PathBuf, ChatTarget), (&'static str, String)> {
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        Ok((given, workspace, target))
    }

    /// `queueTurn`: the operator's message, to go as a turn of its own once
    /// the one running ends; at once when none runs. Replies ok with queuedId.
    pub(super) async fn queue_turn_request(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let queued = self.queue_turn_of(m).await;
        let st = self.state.locked();
        match queued {
            Ok((id, target, idle)) => {
                self.announce_chat(&st, &target.thread_id);
                let mut reply = ok(&rid);
                reply["queuedId"] = json!(id);
                self.reply(&st, cid, reply);
                drop(st);
                if let Some((given, workspace)) = idle {
                    let eng = self.clone();
                    tokio::spawn(async move { eng.drain_queue(&given, &workspace, &target).await });
                }
            }
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    #[allow(clippy::type_complexity)]
    async fn queue_turn_of(&self, m: &Map<String, Value>) -> Result<(String, ChatTarget, Option<(String, PathBuf)>), (&'static str, String)> {
        let turn = Queued::of(turn_queue::new_id(), m);
        if turn.text.is_empty() && turn.attachments.is_empty() {
            return Err((ERROR_CHAT_UNAVAILABLE, "nothing to send".into()));
        }
        let (given, workspace, target) = self.queue_of(m).await?;
        let pane = crate::questions::pane_dir(&target);
        let draining = self.turn_queues.locked();
        let mut queue = turn_queue::read(&pane);
        let id = turn.id.clone();
        queue.push(turn);
        turn_queue::write(&pane, &queue).map_err(|why| (ERROR_CHAT_UNAVAILABLE, why))?;
        let idle = !draining.contains(&pane) && !self.on_turn(&target);
        Ok((id, target, idle.then_some((given, workspace))))
    }

    /// `editQueuedTurn`, `moveQueuedTurn` and `removeQueuedTurn`: the queue
    /// box's changes, by queuedId. Replies ok.
    pub(super) async fn change_queued_turn(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let id = m.get("queuedId").and_then(Value::as_str).unwrap_or_default().to_string();
        let change = match kind {
            "editQueuedTurn" => Change::Edit { id, text: m.get("text").and_then(Value::as_str).unwrap_or_default().to_string() },
            "moveQueuedTurn" => Change::Move { id, to: m.get("to").and_then(Value::as_u64).unwrap_or(0) as usize },
            _ => Change::Remove { id },
        };
        let changed = match self.queue_of(m).await {
            Err(e) => Err(e),
            Ok((given, workspace, target)) => {
                let pane = crate::questions::pane_dir(&target);
                let _held = self.turn_queues.locked();
                let mut queue = turn_queue::read(&pane);
                turn_queue::change(&mut queue, change)
                    .and_then(|()| turn_queue::write(&pane, &queue))
                    .map(|()| (given, workspace, target))
                    .map_err(|why| (ERROR_BAD_REQUEST, why))
            }
        };
        let st = self.state.locked();
        match changed {
            Ok((given, workspace, target)) => {
                self.announce_chat(&st, &target.thread_id);
                self.reply(&st, cid, ok(&rid));
                drop(st);
                // A queue left with no turn running had its first refused:
                // dealt with, it is tried again.
                let eng = self.clone();
                tokio::spawn(async move { eng.drain_queue(&given, &workspace, &target).await });
            }
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    /// `sendQueuedTurnNow`: the queued turn goes now, into the reply in
    /// flight where the provider takes one (as chatTurn's now). Refused, it
    /// goes back first in the queue with the reason, and the reply is the
    /// refusal.
    pub(super) async fn send_queued_turn_now(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let id = m.get("queuedId").and_then(Value::as_str).unwrap_or_default().to_string();
        // An upgrade waiting (upg1): it stays first, and goes first once the new engine is up.
        if self.upgrade_pending() {
            let st = self.state.locked();
            return self.reply(&st, cid, ok(&rid));
        }
        let sent = match self.queue_of(m).await {
            Err(e) => Err(e),
            Ok((given, workspace, target)) => {
                let pane = crate::questions::pane_dir(&target);
                let taken = {
                    let mut draining = self.turn_queues.locked();
                    let mut queue = turn_queue::read(&pane);
                    match queue.iter().position(|q| q.id == id) {
                        Some(at) => {
                            let turn = queue.remove(at);
                            turn_queue::write(&pane, &queue).map(|()| {
                                draining.insert(pane.clone());
                                turn
                            })
                        }
                        None => Err("that message is no longer queued".to_string()),
                    }
                };
                match taken {
                    Err(why) => Err((ERROR_BAD_REQUEST, why)),
                    Ok(turn) => {
                        self.announce_queue(&target);
                        let sent = self.send_queued(&given, &workspace, &target, &turn, true).await;
                        self.settle_queued(&pane, &target, turn, sent.as_ref().err().cloned(), true);
                        match sent {
                            Ok(()) => {
                                let eng = self.clone();
                                tokio::spawn(async move { eng.drain_queue(&given, &workspace, &target).await });
                                Ok(())
                            }
                            Err(why) => Err((ERROR_CHAT_UNAVAILABLE, why)),
                        }
                    }
                }
            }
        };
        let st = self.state.locked();
        match sent {
            Ok(()) => self.reply(&st, cid, ok(&rid)),
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    fn announce_queue(&self, target: &ChatTarget) {
        let st = self.state.locked();
        self.announce_chat(&st, &target.thread_id);
    }

    /// After a try at [turn], which was taken out of the queue (Send now)
    /// when [taken], else left first in it: gone when it was sent, kept
    /// first with [refused] otherwise. The drain's hold on the queue ends.
    fn settle_queued(&self, pane: &Path, target: &ChatTarget, mut turn: Queued, refused: Option<String>, taken: bool) {
        {
            let mut draining = self.turn_queues.locked();
            let mut queue = turn_queue::read(pane);
            match (refused, taken) {
                (None, false) => queue.retain(|q| q.id != turn.id),
                (None, true) => {}
                (Some(why), false) => {
                    if let Some(q) = queue.iter_mut().find(|q| q.id == turn.id) {
                        q.refused = Some(why);
                    }
                }
                (Some(why), true) => {
                    turn.refused = Some(why);
                    queue.insert(0, turn);
                }
            }
            if let Err(why) = turn_queue::write(pane, &queue) {
                log(format!("the queue of thread {} was not kept: {why}", target.thread_id));
            }
            draining.remove(pane);
        }
        self.announce_queue(target);
    }

    /// Sends one queued [turn] as `chatTurn` would, [now] as its now.
    async fn send_queued(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, turn: &Queued, now: bool) -> Result<(), String> {
        let Some(record) = &turn.record else {
            let m = turn.turn_request(given, &target.thread_id, now);
            return self.take_turn(&m, false, None).await.map(|_| ()).map_err(|(_, why)| why);
        };
        // A line taken with its record made already, as the send it came from made it.
        let line = turn.payload.as_deref().unwrap_or(&turn.text);
        if crate::providers::per_turn(&target.provider) {
            if self.live_chat(target).is_some() {
                // Send now joins the turn where the provider does (steer1, Antigravity).
                if now && self.join_live_turn(target, record, line) {
                    return Ok(());
                }
                return Err("the agent is still on a turn".into());
            }
            return self.grok_turn(given, workspace, target, record, line).await;
        }
        let sid = match self.live_chat(target) {
            Some(sid) => sid,
            None => {
                let sid = self.start_chat(workspace, target).await?;
                self.serve_pane(given, workspace, target, &sid);
                sid
            }
        };
        self.deliver_turn(workspace, target, &sid, record, line, now).await
    }

    /// The turns queued for [target], sent first to last, each once the
    /// turn before it has ended: true when one was started. A refused one
    /// stays first with its reason, and the rest wait behind it.
    pub(super) async fn drain_queue(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget) -> bool {
        let pane = crate::questions::pane_dir(target);
        let mut started = false;
        loop {
            // An upgrade waiting (upg1): the new engine drains what is queued.
            if self.upgrade_pending() {
                return started;
            }
            let head = {
                let mut draining = self.turn_queues.locked();
                if !pane.is_dir() || draining.contains(&pane) || self.on_turn(target) {
                    return started;
                }
                let Some(head) = turn_queue::read(&pane).into_iter().next() else {
                    return started;
                };
                draining.insert(pane.clone());
                head
            };
            let sent = self.send_queued(given, workspace, target, &head, false).await;
            if let Err(why) = &sent {
                log(format!("a queued turn for thread {} was not sent: {why}", target.thread_id));
            }
            let refused = sent.err();
            let stop = refused.is_some();
            self.settle_queued(&pane, target, head, refused, false);
            if stop {
                return started;
            }
            started = true;
        }
    }

    /// Sends what waited in every thread's queue when the engine stopped:
    /// the turn it waited on went with it.
    pub(super) async fn resume_queues(self: Arc<Self>) {
        let root = PathBuf::from(&self.config.data_root);
        let waiting = tokio::task::spawn_blocking(move || {
            let mut out = Vec::new();
            for ws in threads::workspaces(&root).unwrap_or_default() {
                let Some(given) = ws.get("workspaceDir").and_then(Value::as_str) else { continue };
                let workspace = PathBuf::from(given);
                for record in threads::read_threads(&workspace).unwrap_or_default() {
                    let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
                    let Ok(target) = threads::resolve_chat(&workspace, id) else { continue };
                    if !turn_queue::read(&crate::questions::pane_dir(&target)).is_empty() {
                        out.push((given.to_string(), workspace.clone(), target));
                    }
                }
            }
            out
        })
        .await
        .unwrap_or_default();
        for (given, workspace, target) in waiting {
            log(format!("sending the turns queued for thread {} before the engine restarted", target.thread_id));
            self.drain_queue(&given, &workspace, &target).await;
        }
    }
}

/// Adds the line [line], kept in the transcript as [record] when it goes,
/// last in the queue at [pane]. The caller holds the queues' lock.
fn push_turn(pane: &Path, record: &str, line: &str) -> Result<(), String> {
    let text = if record.is_empty() { line.to_string() } else { turn_queue::record_text(record) };
    let turn = Queued {
        id: turn_queue::new_id(),
        payload: (text != line).then(|| line.to_string()),
        text,
        record: Some(record.to_string()),
        ..Queued::default()
    };
    let mut queue = turn_queue::read(pane);
    queue.push(turn);
    turn_queue::write(pane, &queue)
}
