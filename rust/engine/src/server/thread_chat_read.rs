// A thread's chat for a client on this machine (tchat1, tchat2), read from
// its kept projection (`chat_cache`): `readThreadChat` (the newest messages,
// or the newest turns and older pages of turns, or what moved since a
// version), `readThreadChatMessage` (one step in full), `findInThreadChat`,
// and the updates a `watchThread` with `chat` pushes as the chat moves.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;
use crate::chat_cache::{self, ChatCache};

/// Turns a paged read sends when the client names none: about two screens
/// of a long thread, its steps folded.
pub(super) const THREAD_CHAT_TURNS: usize = 3;
const THREAD_CHAT_MAX_TURNS: usize = 200;
/// The most messages one find answers with.
const FIND_MAX: usize = 2000;
/// How long a woken chat watch waits for the burst it is part of.
const WAKE_SETTLE: Duration = Duration::from_millis(30);

/// What a `readThreadChat` asks for.
#[derive(Clone, Debug, Default)]
pub(super) struct ChatAsk {
    /// The newest this many messages, in full (the first shape).
    limit: usize,
    /// The newest this many turns, their steps slim (tchat2).
    turns: Option<usize>,
    /// The turns before this message: an older page.
    before: Option<String>,
    /// What moved after this version of this epoch.
    since: Option<(u64, u64)>,
    /// The operator messages the asker already holds as checkpointed (a
    /// watch's own count): an update marks the others only, not all of them
    /// again on every poll.
    marked: Option<HashSet<String>>,
}

impl ChatAsk {
    pub(super) fn of(m: &Map<String, Value>) -> ChatAsk {
        let num = |k: &str| m.get(k).and_then(Value::as_u64);
        let turns = num("turns").map(|n| (n as usize).clamp(1, THREAD_CHAT_MAX_TURNS));
        let before = m.get("before").and_then(Value::as_str).map(str::to_string);
        let since = num("epoch").zip(num("version"));
        ChatAsk {
            limit: num("limit").map_or(THREAD_CHAT_MESSAGES, |n| (n as usize).clamp(1, THREAD_CHAT_MAX_MESSAGES)),
            turns: turns.or_else(|| (before.is_some() || since.is_some()).then_some(THREAD_CHAT_TURNS)),
            before,
            since,
            marked: None,
        }
    }

    fn paged(&self) -> bool {
        self.turns.is_some()
    }
}

/// The keys of a chat's reply that are not its messages, which an update
/// carries only when they moved.
const META: [&str; 22] = [
    "watching",
    "queued",
    "live",
    "working",
    "waking",
    "approvals",
    "turns",
    "turnCount",
    "turnOutputTokens",
    "usageLimit",
    "subAgents",
    "workflowRuns",
    "question",
    "rewind",
    "slashCommands",
    "repoRequest",
    "goal",
    "notices",
    "backgroundWork",
    "backgroundTasks",
    "builds",
    "threadContext",
];

impl Engine {
    /// `readThreadChat` (tchat1, tchat2).
    pub(super) async fn read_thread_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let ask = ChatAsk::of(m);
        let answer = match self.chat_target(m).await {
            Err(e) => Err(e),
            Ok(target) => {
                let eng = self.clone();
                tokio::task::spawn_blocking(move || eng.thread_chat_json(&given, &target, &ask))
                    .await
                    .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The chat's kept projection, caught up with its transcript and live
    /// session.
    pub(super) fn chat_cache_of(&self, target: &ChatTarget) -> Result<Arc<Mutex<ChatCache>>, (&'static str, String)> {
        self.chat_cache_of_stamped(target).map(|(cache, _)| cache)
    }

    fn chat_cache_of_stamped(&self, target: &ChatTarget) -> Result<(Arc<Mutex<ChatCache>>, Option<i64>), (&'static str, String)> {
        let key = target.session_key();
        // Only the lines the fold has not seen leave the session's buffer, and
        // none of a chat the engine records: they reach the fold from the transcript.
        let fetch = |after: &dyn Fn(&str) -> Option<i64>| {
            let st = self.state.locked();
            let sid = st.by_key.get(&key)?;
            let s = st.sessions.get(sid)?;
            let Body::Pipe(buffer) = &s.body else { return None };
            if !s.running() {
                return None;
            }
            let recorded_here = s.recorder.is_some();
            let lines = if recorded_here {
                Vec::new()
            } else {
                let from = after(sid).unwrap_or(0);
                buffer.since(from).into_iter().filter(|l| l.stream != 1).collect()
            };
            Some(chat_cache::Fetched { sid: sid.clone(), lines, recorded_here })
        };
        let stamp = Self::chat_workspace(target).and_then(threads::threads_version);
        let roots = self.chat_roots_with_stamp(target, stamp);
        let cache = chat_cache::open(&target.transcript(), &target.provider, roots, &fetch, now_ms()).ok_or_else(|| {
            let why = format!("no parser for a {} chat", target.provider);
            (ERROR_CHAT_UNAVAILABLE, why)
        })?;
        Ok((cache, stamp))
    }

    /// The workspace a thread dir is in: the workspace's own, or `threads/<id>` under it.
    fn chat_workspace(target: &ChatTarget) -> Option<&Path> {
        if target.thread_dir.ends_with(Path::new("threads").join(&target.thread_id)) {
            target.thread_dir.parent().and_then(Path::parent)
        } else {
            Some(target.thread_dir.as_path())
        }
    }

    /// The thread's roots from its record, read again only when the
    /// workspace's `threads.json` changed: a watch asks on every poll.
    fn chat_roots_with_stamp(&self, target: &ChatTarget, stamp: Option<i64>) -> Vec<crate::link_chat::Root> {
        type Seen = HashMap<(PathBuf, String), (Option<i64>, Vec<crate::link_chat::Root>)>;
        static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
        let Some(ws) = Self::chat_workspace(target) else { return Vec::new() };
        let key = (ws.to_path_buf(), target.thread_id.clone());
        let seen = SEEN.get_or_init(Default::default);
        if let Some((at, roots)) = seen.locked().get(&key) {
            if stamp.is_some() && *at == stamp {
                return roots.clone();
            }
        }
        let roots = threads::read_threads(ws)
            .ok()
            .and_then(|records| records.into_iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(target.thread_id.as_str())))
            .map(|record| crate::link_chat_feed::browse_roots(&record))
            .unwrap_or_default();
        let mut seen = seen.locked();
        // A thread is read again after it is closed only rarely: forget the rest.
        if seen.len() > 64 {
            seen.clear();
        }
        seen.insert(key, (stamp, roots.clone()));
        roots
    }

    pub(super) fn thread_chat_json(&self, given: &str, target: &ChatTarget, ask: &ChatAsk) -> Result<Value, (&'static str, String)> {
        let (cache, stamp) = self.chat_cache_of_stamped(target)?;
        self.read_forked(&cache);
        let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
        Ok(self.chat_reply_stamped(given, target, &cache, ask, None, Some(stamp)))
    }

    /// Reads the transcripts of the chat's forked commands
    /// (`forked_agents::refresh`) for the reply that follows. The chat's
    /// lock is held only to list them, never across the files.
    fn read_forked(&self, cache: &Mutex<ChatCache>) {
        let forked = cache.lock().unwrap_or_else(|e| e.into_inner()).fold().forked_agents();
        if forked.is_empty() {
            return;
        }
        let homes = || crate::worktree_move::claude_homes(Path::new(&self.config.data_root));
        crate::forked_agents::refresh(&forked, &homes);
    }

    /// The reply to [ask] from [cache]. With [from], the oldest message the
    /// client holds, an update's turns and agents reach back to it.
    #[cfg(test)]
    fn chat_reply(&self, given: &str, target: &ChatTarget, cache: &ChatCache, ask: &ChatAsk, from: Option<usize>) -> Value {
        self.chat_reply_stamped(given, target, cache, ask, from, None)
    }

    fn chat_reply_stamped(
        &self,
        given: &str,
        target: &ChatTarget,
        cache: &ChatCache,
        ask: &ChatAsk,
        from: Option<usize>,
        threads_stamp: Option<Option<i64>>,
    ) -> Value {
        let (live, approvals, streamed) = {
            let st = self.state.locked();
            let key = target.session_key();
            // A chat the engine records keeps its deltas out of the
            // transcript: the incremental counter is updated in pipe_lines
            // so reading it here is O(1).
            let streamed = st
                .by_key
                .get(&key)
                .and_then(|sid| st.sessions.get(sid))
                .filter(|s| s.running() && s.recorder.is_some() && target.provider == "claude")
                .map(|s| s.streamed_chars);
            let approvals = st
                .by_key
                .get(&key)
                .and_then(|sid| st.sessions.get(sid))
                .filter(|s| s.running())
                .map_or_else(|| json!([]), |s| Value::Array(s.waiting_approvals()));
            (Self::live_sid(&st, &key).map(str::to_string), approvals, streamed)
        };
        let ws = Self::chat_workspace(target);
        let now = now_ms();
        // Whether what it left running is this process's, not one's before it.
        let here = live.as_deref().is_some_and(|sid| cache.fold().runs_in(sid));
        let mut peek = cache.peek(here, now);
        // A forked command's agent says nothing over the wire while it
        // works: its transcript does, as `read_forked` last read it.
        let forked = cache.fold().forked_agents();
        let forked_output = if forked.is_empty() { 0 } else { crate::forked_agents::apply(&mut peek.sub_agents, &forked) };
        let stopped = crate::workflow_runs::stopped(&target.transcript());
        let runs = cache.fold().workflows().finish_read(here, &stopped, now);
        // A turn whose closing line is in is still working until its end
        // checkpoint is written, so the read of its changes that follows finds them.
        let checkpointing = live.is_some() && ws.is_some_and(|ws| crate::thread_checkpoints::turn_open(ws, &target.thread_id)) && {
            let st = self.state.locked();
            st.by_key
                .get(&target.session_key())
                .and_then(|sid| st.sessions.get(sid))
                .and_then(|s| s.recorder.as_ref())
                .is_some_and(|r| r.turns().open)
        };
        let working = peek.working || checkpointing;
        let len = cache.len();
        // Which messages go, and from where the window the client holds starts.
        let delta = ask.since.filter(|(epoch, _)| *epoch == cache.epoch);
        let (shown, start, end, removed): (Vec<usize>, usize, usize, Vec<String>) = if let Some((_, version)) = delta {
            let start = from.unwrap_or_else(|| cache.last_turns(ask.turns.unwrap_or(THREAD_CHAT_TURNS)));
            let (changed, removed) = cache.since(version, 0);
            (changed, start, len, removed)
        } else if let Some(before) = &ask.before {
            let end = cache.index_of(before).unwrap_or(0);
            let start = cache.turns_before(before, ask.turns.unwrap_or(THREAD_CHAT_TURNS)).unwrap_or(0);
            ((start..end).collect(), start, end, Vec::new())
        } else if let Some(turns) = ask.turns {
            let start = cache.last_turns(turns);
            ((start..len).collect(), start, len, Vec::new())
        } else {
            let start = len.saturating_sub(ask.limit);
            ((start..len).collect(), start, len, Vec::new())
        };
        // Which operator messages a code rewind can go back to, and the bar a rewind left.
        let (checkpointed, rewind) = ws.map_or_else(Default::default, |ws| {
            (crate::rewind::checkpointed_turns(ws, &target.thread_id), crate::rewind::notice(ws, &target.thread_id))
        });
        let mut shown_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let messages: Vec<Value> = shown
            .iter()
            .filter_map(|&i| cache.message_json(i, ask.paged()))
            .map(|mut v| {
                let has = v.get("turnId").and_then(Value::as_str).is_some_and(|t| checkpointed.contains(t));
                if has {
                    v["checkpoint"] = json!(true);
                }
                if let Some(id) = v.get("id").and_then(Value::as_str) {
                    shown_ids.insert(id.to_string());
                }
                v
            })
            .collect();
        // An update also marks the operator messages whose checkpoint came since.
        let mut messages = messages;
        if delta.is_some() {
            for i in start..len {
                let Some(m) = cache.message(i) else { continue };
                if m.kind != crate::link_chat::Kind::User || shown_ids.contains(&m.id) || ask.marked.as_ref().is_some_and(|held| held.contains(&m.id))
                {
                    continue;
                }
                let turn = cache.fold().extras().get(&m.id).and_then(|e| e.get("turnId")).and_then(Value::as_str);
                if turn.is_some_and(|t| checkpointed.contains(t)) && !shown_ids.contains(&m.id) {
                    if let Some(mut v) = cache.message_json(i, true) {
                        v["checkpoint"] = json!(true);
                        messages.push(v);
                    }
                }
            }
            messages.sort_by_key(|v| v.get("id").and_then(Value::as_str).and_then(|id| cache.index_of(id)));
        }
        // The turns the window reaches back to, and a few before.
        let from_at = cache.message(start).map_or(0, |m| m.at);
        let turns: Vec<&Value> = cache
            .fold()
            .turns()
            .iter()
            .filter(|t| t.get("endedAt").and_then(Value::as_i64).unwrap_or(0) >= from_at)
            .filter(|t| end >= len || t.get("endedAt").and_then(Value::as_i64).unwrap_or(0) <= cache.message(end).map_or(i64::MAX, |m| m.at))
            .collect();
        let question = crate::questions::pending(&crate::questions::pane_dir(target), now);
        let mut reply = json!({
            "type": "threadChat",
            "workspaceDir": given,
            "threadId": target.thread_id,
            "provider": target.provider,
            "live": live.is_some(),
            // A turn the last process left open is not running: nothing is there to end it.
            "working": working && live.is_some(),
            "messages": messages,
            "more": start > 0,
            "approvals": approvals,
            "turns": turns,
            "turnCount": cache.fold().turns().len(),
            "waking": self.wakes.waking(&target.session_key()),
        });
        if ask.paged() {
            reply["epoch"] = json!(cache.epoch);
            reply["version"] = json!(cache.version);
            if let Some(m) = cache.message(start) {
                reply["cursor"] = json!(m.id);
            }
            if delta.is_some() {
                reply["delta"] = json!(true);
                if !removed.is_empty() {
                    reply["removed"] = json!(removed);
                }
            }
        }
        let tokens = match streamed {
            Some(chars) if peek.working => cache.fold().turn_tokens_streaming(chars),
            _ => peek.turn_output_tokens,
        };
        // What this turn's forks wrote counts as the turn's, working or
        // done: the count never falls while the turn is open.
        let tokens = match forked_output {
            n if n > 0 && peek.working => Some(tokens.unwrap_or(0) + n),
            _ => tokens,
        };
        if let Some(n) = tokens.filter(|_| live.is_some()) {
            reply["turnOutputTokens"] = json!(n);
        }
        // `limitReached`: a reached limit not yet reset, and not cleared by a move since.
        let cleared = crate::harness_account_hub::chat_limit_cleared_at(&target.thread_id);
        if let Some((info, at)) = cache.fold().usage_limit() {
            let reached = info.status == crate::chat::event::UsageLimitStatus::Reached
                && info.resets_at.is_none_or(|r| r > now)
                && cleared.is_none_or(|c| *at > c);
            if reached {
                reply["usageLimit"] = crate::harness_account_hub::limit_json(info);
            }
        }
        // The agents spawned by a message the client holds, and any still working.
        let held = |id: &str| cache.index_of(id).is_some_and(|i| i >= start && i < end);
        let agents: Vec<&Value> = peek
            .sub_agents
            .iter()
            .filter(|a| {
                let spawned_here = a.get("messageId").and_then(Value::as_str).is_some_and(held);
                let working = matches!(a.get("status").and_then(Value::as_str), Some("running" | "paused"));
                spawned_here || working
            })
            .collect();
        if !agents.is_empty() {
            reply["subAgents"] = json!(agents);
        }
        // Every run, so the Workflows tab lists them all whatever the chat shows.
        if !runs.is_empty() {
            reply["workflowRuns"] = json!(runs);
        }
        if let Some(question) = question {
            reply["question"] = question;
        }
        if let Some(rewind) = rewind {
            reply["rewind"] = rewind.to_json();
        }
        if matches!(target.provider.as_str(), "claude" | "slate") || crate::providers::acp(&target.provider) {
            // What a probe read ahead of an Antigravity chat's turn stands until that turn reports.
            let probed = self.probed_commands(target);
            let commands = probed.as_deref().unwrap_or(cache.slash_commands());
            if !commands.is_empty() {
                reply["slashCommands"] = json!(commands);
            }
        }
        let pane = crate::questions::pane_dir(target);
        // A repo for the thread is added by the engine without asking while
        // the chat's watcher runs (serve_repo_request), so it is put to the
        // operator only when nothing runs to add it: the agent's process went,
        // or the engine restarted, before it was. A project to make always is.
        let unserved = live.is_none() && !self.per_turn_chats.locked().contains(&target.session_key());
        if let Some(request) = crate::repo_requests::pending(&pane, now).filter(|r| r.new_project || unserved) {
            let mut wire = request.wire();
            // A project to make: where it would be made, and whether a
            // folder is already there to be linked as it is.
            let data_root = Path::new(&self.config.data_root);
            let made = threads::known_workspace(data_root, given)
                .ok()
                .filter(|_| request.new_project)
                .and_then(|ws| crate::repo_requests::requested_project_path(data_root, &ws, &request));
            if let Some(path) = made {
                wire["path"] = path.to_string_lossy().into_owned().into();
                wire["exists"] = path.is_dir().into();
            }
            reply["repoRequest"] = wire;
        }
        // A goal no chat pursues was left behind by the process that did.
        if live.is_none() && !self.per_turn_chats.locked().contains(&target.session_key()) {
            crate::goal::pause_orphan(&pane);
        }
        if let Some(goal) = crate::goal::read(&pane) {
            reply["goal"] = goal.wire(now);
        }
        // queue2: every window shows the one queue.
        let queued = crate::turn_queue::read(&pane);
        if !queued.is_empty() {
            reply["queued"] = queued.iter().map(crate::turn_queue::Queued::wire).collect();
        }
        // The chat cards' keys (ulim1, note1, bgw1, build1, ctx1).
        self.chat_notices_reply(&mut reply, target, cache.fold(), live.is_some(), now);
        let work = cache.fold().work().stopped_by(&crate::chat_work::operator_stopped(&target.transcript()));
        self.chat_work_reply(&mut reply, &work, here, now);
        let running = work.watching(&cache.fold().agents_at_work(&stopped, now));
        if let Some(watching) = super::chat_work::watching_of(running, here, working) {
            reply["watching"] = watching.to_json();
        }
        self.chat_cards_reply(&mut reply, target, threads_stamp);
        reply
    }

    /// `readThreadChatMessage` (tchat2): one message in full, a step's diff
    /// and output with it, as a slim read leaves them out.
    pub(super) async fn read_thread_chat_message(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let id = m.get("messageId").and_then(Value::as_str).unwrap_or_default().to_string();
        let answer = match self.chat_target(m).await {
            Err(e) => Err(e),
            Ok(target) => {
                let eng = self.clone();
                tokio::task::spawn_blocking(move || {
                    let cache = eng.chat_cache_of(&target)?;
                    let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                    let message = cache.index_of(&id).and_then(|i| cache.message_json(i, false));
                    message
                        .map(|message| json!({"type": "threadChatMessage", "threadId": target.thread_id, "message": message}))
                        .ok_or((ERROR_BAD_REQUEST, format!("no message {id} in the chat")))
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `findInThreadChat` (tchat2): every message whose shown words hold the
    /// query, loaded by the client or not, oldest first.
    pub(super) async fn find_in_thread_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let query = m.get("query").and_then(Value::as_str).unwrap_or_default().to_string();
        let answer = match self.chat_target(m).await {
            Err(e) => Err(e),
            Ok(target) => {
                let eng = self.clone();
                tokio::task::spawn_blocking(move || {
                    let cache = eng.chat_cache_of(&target)?;
                    let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                    let hits: Vec<Value> = cache.find(&query, FIND_MAX).into_iter().map(|(id, count)| json!({"id": id, "count": count})).collect();
                    Ok(json!({"type": "threadChatFound", "threadId": target.thread_id, "query": query, "hits": hits, "epoch": cache.epoch}))
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// A `watchThread` with `chat`: the chat as `threadChatUpdate` notices
    /// while connection [cid] watches it under [generation]. The first is the
    /// whole read, or what moved since the `epoch` and `version` the client
    /// still holds; each after it carries the messages that moved and the
    /// keys beside them that changed. It wakes on every record written and
    /// on what the chat carries beside its messages, and looks every poll
    /// for what is written elsewhere (a workflow's files, an app's transcript).
    pub(super) fn watch_chat(self: &Arc<Self>, cid: u64, given: String, target: ChatTarget, generation: u64, m: &Map<String, Value>) {
        let mut ask = ChatAsk::of(m);
        ask.turns.get_or_insert(THREAD_CHAT_TURNS);
        let eng = self.clone();
        let mut woken = chat_cache::woken(&target.thread_id);
        tokio::spawn(async move {
            // What the client was last sent: the epoch and version, the
            // oldest message its window holds, and each key beside the messages.
            let mut sent: Option<(u64, u64)> = ask.since;
            let mut from: Option<String> = None;
            let mut meta: Map<String, Value> = Map::new();
            // The operator messages it holds as checkpointed.
            let mut marked: HashSet<String> = HashSet::new();
            loop {
                let current = {
                    let st = eng.state.locked();
                    st.conns.get(&cid).and_then(|c| c.thread_watches.get(&target.thread_id)) == Some(&generation)
                };
                if !current {
                    return;
                }
                let (e, t, g) = (eng.clone(), target.clone(), given.clone());
                // What the client holds goes to the read and comes back as it
                // is now, never copied.
                let (mut ask_now, from_now, held) =
                    (ChatAsk { since: sent, marked: Some(std::mem::take(&mut marked)), ..ask.clone() }, from.clone(), std::mem::take(&mut meta));
                let built = tokio::task::spawn_blocking(move || {
                    let (cache, stamp) = match e.chat_cache_of_stamped(&t) {
                        Ok(pair) => pair,
                        Err(_) => return Err((held, ask_now.marked.unwrap_or_default())),
                    };
                    e.read_forked(&cache);
                    let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                    let start = from_now.as_deref().and_then(|id| cache.index_of(id));
                    let reply = e.chat_reply_stamped(&g, &t, &cache, &ask_now, start, Some(stamp));
                    let mut marked = ask_now.marked.take().unwrap_or_default();
                    note_marked(&reply, &mut marked);
                    Ok((update_of(reply, held, ask_now.since), marked))
                })
                .await;
                let built = match built {
                    Ok(Ok((built, now_marked))) => {
                        marked = now_marked;
                        Some(built)
                    }
                    Ok(Err((held, still_marked))) => {
                        meta = held;
                        marked = still_marked;
                        None
                    }
                    // The read panicked: what the client holds is unknown, so the next is whole.
                    Err(_) => {
                        sent = None;
                        None
                    }
                };
                if let Some((notice, now_meta, at)) = built {
                    if from.is_none() || notice.get("full").is_some() {
                        from = notice.get("cursor").and_then(Value::as_str).map(str::to_string);
                    }
                    meta = now_meta;
                    sent = Some(at);
                    if !notice.is_null() {
                        let st = eng.state.locked();
                        if st.conns.get(&cid).and_then(|c| c.thread_watches.get(&target.thread_id)) != Some(&generation) {
                            return;
                        }
                        eng.reply(&st, cid, notice);
                    }
                }
                // A record or a change beside the messages, else the poll.
                tokio::select! {
                    _ = woken.changed() => tokio::time::sleep(WAKE_SETTLE).await,
                    _ = tokio::time::sleep(THREAD_WATCH_POLL) => {}
                }
            }
        });
    }
}

/// Adds the operator messages [reply] marks as checkpointed to those the
/// client [marked] holds so; a whole read starts the count again.
fn note_marked(reply: &Value, marked: &mut HashSet<String>) {
    if reply.get("delta").is_none() {
        marked.clear();
    }
    for m in reply.get("messages").and_then(Value::as_array).into_iter().flatten() {
        if m.get("checkpoint").and_then(Value::as_bool) == Some(true) {
            if let Some(id) = m.get("id").and_then(Value::as_str) {
                marked.insert(id.to_string());
            }
        }
    }
}

/// The `threadChatUpdate` for [reply] given what the client holds: Null when
/// nothing moved. With the keys beside the messages as now, and the epoch
/// and version it brings the client to.
fn update_of(reply: Value, held: Map<String, Value>, since: Option<(u64, u64)>) -> (Value, Map<String, Value>, (u64, u64)) {
    let Value::Object(mut r) = reply else { return (Value::Null, held, since.unwrap_or_default()) };
    let epoch = r.get("epoch").and_then(Value::as_u64).unwrap_or(0);
    let version = r.get("version").and_then(Value::as_u64).unwrap_or(0);
    let full = r.remove("delta").is_none();
    r.insert("type".into(), json!("threadChatUpdate"));
    let mut now = Map::new();
    if full {
        for key in META {
            if let Some(v) = r.get(key) {
                now.insert(key.into(), v.clone());
            }
        }
        r.insert("full".into(), json!(true));
        return (Value::Object(r), now, (epoch, version));
    }
    // A delta: the messages that moved, and the keys that changed. Each key
    // moves to what the client holds; only one that changed is copied back.
    let moved = r.get("messages").and_then(Value::as_array).is_some_and(|m| !m.is_empty()) || r.contains_key("removed");
    let mut changed = false;
    for key in META {
        match r.remove(key) {
            Some(v) => {
                if held.get(key) != Some(&v) {
                    r.insert(key.into(), v.clone());
                    changed = true;
                }
                now.insert(key.into(), v);
            }
            None if held.contains_key(key) => {
                r.insert(key.into(), Value::Null);
                changed = true;
            }
            None => {}
        }
    }
    for key in ["more", "cursor", "workspaceDir", "provider"] {
        r.remove(key);
    }
    if !moved && !changed && since.is_some_and(|s| s == (epoch, version)) {
        return (Value::Null, now, (epoch, version));
    }
    (Value::Object(r), now, (epoch, version))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(sid: &str, seq: i64, v: Value) -> String {
        json!({"v": 1, "ts": "2026-11-19T03:46:00.000Z", "provider": "claude", "kind": "raw", "sid": sid, "seq": seq, "line": v.to_string()})
            .to_string()
            + "\n"
    }

    fn turn(text: &str, at: u32) -> String {
        json!({"v": 1, "ts": format!("2026-11-19T03:45:{at:02}.000Z"), "provider": "claude", "kind": "turn", "role": "user", "text": text, "id": format!("turn-{at}")}).to_string() + "\n"
    }

    fn append(path: &Path, text: &str) {
        use std::io::Write;
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        f.write_all(text.as_bytes()).unwrap();
    }

    /// A client's copy, kept by updates as the desktop's store keeps it.
    fn apply(copy: &mut Map<String, Value>, update: &Value) {
        let u = update.as_object().unwrap();
        if u.get("full") == Some(&json!(true)) {
            *copy = u.clone();
            return;
        }
        let messages = copy.get_mut("messages").and_then(Value::as_array_mut).unwrap();
        if let Some(Value::Array(gone)) = u.get("removed") {
            messages.retain(|m| !gone.contains(&m["id"]));
        }
        for m in u["messages"].as_array().unwrap() {
            match messages.iter().position(|o| o["id"] == m["id"]) {
                Some(at) => messages[at] = m.clone(),
                None => messages.push(m.clone()),
            }
        }
        for key in META {
            match u.get(key) {
                Some(Value::Null) => {
                    copy.remove(key);
                }
                Some(v) => {
                    copy.insert(key.into(), v.clone());
                }
                None => {}
            }
        }
        copy.insert("version".into(), u["version"].clone());
    }

    /// A live pipe session on [target] whose buffer holds [lines], as a chat
    /// the engine did not start (nothing records it here).
    fn live_session(engine: &Engine, target: &ChatTarget, sid: &str, lines: &[String]) {
        let mut buffer = LineBuffer::default();
        for l in lines {
            buffer.add(0, l.trim_end().as_bytes().to_vec());
        }
        let session = Session {
            id: sid.into(),
            key: target.session_key(),
            label: "claude chat".into(),
            started_at: iso8601_now(),
            pid: 0,
            attached: HashSet::new(),
            exit_code: None,
            bytes_in: 0,
            bytes_out: 0,
            flushes: 0,
            input: None,
            fds: Default::default(),
            parked: None,
            exited: watch::channel(false).0,
            reaped: watch::channel(false).0,
            cwd: String::new(),
            recorder: None,
            approvals: crate::tool_approvals::Pending::new(false),
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: None,
            on: None,
            last_active: Instant::now(),
            prewarm_unused: false,
            awaiting_token: None,
            teammate_id: None,
            chat: Some(target.clone()),
            streamed_chars: 0,
            body: Body::Pipe(buffer),
        };
        let mut st = engine.state.locked();
        st.by_key.insert(target.session_key(), sid.into());
        st.sessions.insert(sid.into(), session);
    }

    /// The raw lines a live session printed for [turns] turns of [steps]
    /// steps, each with [out] bytes of output; seq from 1.
    fn long_thread(turns: usize, steps: usize, out: usize) -> Vec<String> {
        let big = "x".repeat(out);
        let mut lines = Vec::new();
        for t in 0..turns {
            for s in 0..steps {
                let id = format!("tu-{t}-{s}");
                lines.push(json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "Bash", "input": {"command": "ls"}}]}}).to_string());
                lines.push(
                    json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": big, "is_error": false}]}})
                        .to_string(),
                );
            }
            lines.push(json!({"type": "assistant", "message": {"content": [{"type": "text", "text": format!("Done {t}.")}]}}).to_string());
            lines.push(json!({"type": "result", "subtype": "success", "is_error": false, "result": ""}).to_string());
        }
        lines
    }

    /// What a long live thread costs the engine: the cache it keeps, and
    /// each quiet watch poll. Prints the numbers; asserts only the bounds
    /// that keep a poll cheap.
    #[test]
    fn a_quiet_poll_of_a_long_live_thread_copies_next_to_nothing() {
        use crate::alloc_count::measure;
        let root = std::env::temp_dir().join(format!("cs-chat-cost-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let engine =
            Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
        let target = ChatTarget { thread_id: "t-cost".into(), thread_dir: root.join("threads").join("t-cost"), provider: "claude".into() };
        let path = target.transcript();
        let raw = long_thread(300, 20, 1500);
        // Every turn's lines are in the transcript; the session's buffer has
        // the newest 8 MiB of them and a reply still streaming.
        let mut text = String::new();
        let start = chrono::DateTime::parse_from_rfc3339("2026-11-19T00:00:00Z").unwrap();
        let ts = |n: usize| (start + chrono::Duration::seconds(n as i64)).format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string();
        for (i, l) in raw.iter().enumerate() {
            if i % 42 == 0 {
                let t = json!({"v": 1, "ts": ts(2 * i), "provider": "claude", "kind": "turn", "role": "user", "text": format!("part {}", i / 42), "id": format!("turn-{i}")});
                text.push_str(&(t.to_string() + "\n"));
            }
            let r = json!({"v": 1, "ts": ts(2 * i + 1), "provider": "claude", "kind": "raw", "sid": "s", "seq": i + 1, "line": l});
            text.push_str(&(r.to_string() + "\n"));
        }
        append(&path, &text);
        let mut buffered = raw.clone();
        buffered.push(
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Still going"}}})
                .to_string(),
        );
        live_session(&engine, &target, "s", &buffered);

        let (_, built) = measure(|| engine.chat_cache_of(&target).unwrap());
        let ask = ChatAsk { turns: Some(3), ..ChatAsk::default() };
        let poll = |since: Option<(u64, u64)>, meta: Map<String, Value>| {
            let cache = engine.chat_cache_of(&target).unwrap();
            let cache = cache.lock().unwrap();
            let reply = engine.chat_reply("ws", &target, &cache, &ChatAsk { since, ..ask.clone() }, None);
            update_of(reply, meta, since)
        };
        let (first, mut meta, mut at) = poll(None, Map::new());
        assert!(!first.is_null());
        const POLLS: u64 = 20;
        let started = Instant::now();
        let (_, polls) = measure(|| {
            for _ in 0..POLLS {
                let (quiet, m, now) = poll(Some(at), std::mem::take(&mut meta));
                assert!(quiet.is_null(), "{quiet}");
                (meta, at) = (m, now);
            }
        });
        let took = started.elapsed() / POLLS as u32;
        let (cache, fold) = measure(|| engine.chat_cache_of(&target).unwrap());
        let cache = cache.lock().unwrap();
        let (reply, read) = measure(|| engine.chat_reply("ws", &target, &cache, &ChatAsk { since: Some(at), ..ask.clone() }, None));
        println!("catch-up {fold:?}; reply {read:?}; turns sent {}", reply["turns"].as_array().map_or(0, Vec::len));
        drop(cache);
        println!(
            "transcript {} KiB; cache built: {} allocs, {} KiB allocated, {} KiB at most, {} KiB held; quiet poll: {} allocs, {} KiB allocated, {took:?}",
            text.len() / 1024,
            built.allocs,
            built.bytes / 1024,
            built.peak / 1024,
            built.live / 1024,
            polls.allocs / POLLS,
            polls.bytes / POLLS / 1024,
        );
        // A quiet poll copies neither the session's buffer nor the transcript.
        assert!(polls.bytes / POLLS < 256 * 1024, "a quiet poll allocates {} KiB", polls.bytes / POLLS / 1024);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_first_read_and_its_updates_make_a_fresh_read_and_an_update_is_small() {
        let root = std::env::temp_dir().join(format!("cs-chat-push-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let engine =
            Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
        let target = ChatTarget { thread_id: "t-push".into(), thread_dir: root.join("threads").join("t-push"), provider: "claude".into() };
        let path = target.transcript();
        let big = "x".repeat(1500);
        let mut seq = 0;
        let mut next = || {
            seq += 1;
            seq
        };
        for t in 0..6 {
            append(&path, &turn(&format!("part {t}"), t));
            for s in 0..20 {
                let id = format!("tu-{t}-{s}");
                append(
                    &path,
                    &line(
                        "s",
                        next(),
                        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "Bash", "input": {"command": "ls"}}]}}),
                    ),
                );
                append(
                    &path,
                    &line(
                        "s",
                        next(),
                        json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": big, "is_error": false}]}}),
                    ),
                );
            }
            append(&path, &line("s", next(), json!({"type": "assistant", "message": {"content": [{"type": "text", "text": format!("Done {t}.")}]}})));
            append(&path, &line("s", next(), json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})));
        }
        let ask = ChatAsk { turns: Some(2), ..ChatAsk::default() };
        let read = |ask: &ChatAsk| {
            let cache = engine.chat_cache_of(&target).unwrap();
            let cache = cache.lock().unwrap();
            engine.chat_reply("ws", &target, &cache, ask, None)
        };
        let (first, mut meta, mut at) = update_of(read(&ask), Map::new(), None);
        let full_bytes = first.to_string().len();
        let mut copy = first.as_object().unwrap().clone();
        assert_eq!(copy["messages"].as_array().unwrap().iter().filter(|m| m["kind"] == "user").count(), 2);
        // Slim: the steps' output stays in the engine.
        assert!(full_bytes < 15_000, "first read {full_bytes} bytes");

        // Nothing moved: nothing goes.
        let (quiet, _, _) = update_of(read(&ChatAsk { since: Some(at), ..ask.clone() }), meta.clone(), Some(at));
        assert!(quiet.is_null(), "{quiet}");

        // A turn's checkpoint comes: its operator message goes marked, once, and the polls after it are quiet again.
        let log = crate::link_thread_turns::checkpoint_log(&root, "t-push");
        std::fs::create_dir_all(log.parent().unwrap()).unwrap();
        std::fs::write(&log, json!({"entries": [{"turn": "turn-5", "phase": "start", "repos": {}}]}).to_string()).unwrap();
        let mut marked = HashSet::new();
        let reply = read(&ChatAsk { since: Some(at), marked: Some(marked.clone()), ..ask.clone() });
        note_marked(&reply, &mut marked);
        let (update, _, _) = update_of(reply, meta.clone(), Some(at));
        let sent = update["messages"].as_array().unwrap();
        assert_eq!(sent.len(), 1, "{update}");
        assert_eq!((&sent[0]["kind"], &sent[0]["checkpoint"]), (&json!("user"), &json!(true)));
        apply(&mut copy, &update);
        let (quiet, _, _) = update_of(read(&ChatAsk { since: Some(at), marked: Some(marked), ..ask.clone() }), meta.clone(), Some(at));
        assert!(quiet.is_null(), "a held checkpoint goes again on every poll: {quiet}");

        // A new turn streams in, a step runs and gets its result.
        let mut biggest = 0;
        let lines = [
            turn("part 6", 6),
            line(
                "s",
                next(),
                json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Look"}}}),
            ),
            line(
                "s",
                next(),
                json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "ing."}}}),
            ),
            line("s", next(), json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Looking."}]}})),
            line(
                "s",
                next(),
                json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "tu-new", "name": "Bash", "input": {"command": "make"}}]}}),
            ),
            line(
                "s",
                next(),
                json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "tu-new", "content": big, "is_error": false}]}}),
            ),
            line("s", next(), json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})),
        ];
        for l in &lines {
            append(&path, l);
            let (update, m, now) = update_of(read(&ChatAsk { since: Some(at), ..ask.clone() }), std::mem::take(&mut meta), Some(at));
            assert!(!update.is_null(), "a line moved the chat");
            biggest = biggest.max(update.to_string().len());
            apply(&mut copy, &update);
            (meta, at) = (m, now);
        }
        assert!(biggest < 2048, "an update is {biggest} bytes");
        // What the updates made is what a fresh read of the same turns says.
        let fresh = read(&ChatAsk { turns: Some(3), ..ChatAsk::default() });
        assert_eq!(copy["messages"], fresh["messages"]);
        for key in META {
            assert_eq!(copy.get(key), fresh.get(key), "{key}");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    /// A repo asked for is added by the chat's watcher, so its card is shown
    /// only when no chat runs to add it; a project to make always is.
    #[test]
    fn a_repo_request_nothing_runs_to_add_is_put_to_the_operator() {
        let root = std::env::temp_dir().join(format!("cs-chat-repo-ask-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let engine =
            Engine::new(Config { data_root: root.to_string_lossy().into_owned(), version: "test".into(), idle_shutdown: Duration::from_secs(600) });
        let target = ChatTarget { thread_id: "t-ask".into(), thread_dir: root.join("threads").join("t-ask"), provider: "claude".into() };
        append(&target.transcript(), &turn("add the api", 1));
        let pane = crate::questions::pane_dir(&target);
        let ask = |new_project: bool| {
            let body = json!({
                "requestId": if new_project { "rr-project" } else { "rr-repo" },
                "repo": "api",
                "linked": true,
                "reason": "the route lives there",
                "newProject": new_project,
                "timeoutSeconds": 600,
                "requestedAtIso": threads::dart_local_now(),
            });
            std::fs::create_dir_all(&pane).unwrap();
            std::fs::write(pane.join("repo_request.json"), format!("<!-- cs-seq: 1 -->\n{body}")).unwrap();
        };
        let shown = || {
            let cache = engine.chat_cache_of(&target).unwrap();
            let cache = cache.lock().unwrap();
            let reply = engine.chat_reply("ws", &target, &cache, &ChatAsk::default(), None);
            reply.get("repoRequest").and_then(|r| r["requestId"].as_str()).map(String::from)
        };
        ask(false);
        assert_eq!(shown().as_deref(), Some("rr-repo"), "no chat runs to add it");
        live_session(&engine, &target, "s", &[]);
        assert_eq!(shown(), None, "the running chat's watcher adds it");
        ask(true);
        assert_eq!(shown().as_deref(), Some("rr-project"), "a project always waits for the operator");
        let _ = std::fs::remove_dir_all(&root);
    }
}
