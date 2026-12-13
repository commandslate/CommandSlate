// Side chats and forks (side1): a thread's side chats read, asked, removed
// and brought into its conversation, and a thread forked at a turn and
// merged back. The rules are `side_chats`, `thread_fork` and `brought`;
// here they meet the running chats and the connections.

use std::sync::Arc;

use serde_json::{Map, Value};

use super::*;

type Refused = (&'static str, String);

/// The chat's own launch, for a fork of its session that answers beside it,
/// and the session it forks.
pub(super) fn side_launch(root: &Path, ws: &Path, target: &ChatTarget) -> Result<(thread_chat::Launch, String), String> {
    let session = thread_chat::stored_session(ws, target).ok_or("this chat has no session yet")?;
    let prefs = crate::settings::claude_prefs(root);
    // The fork answers from the conversation; it is not given the chat's MCP relay.
    let launch = thread_chat::launch(root, ws, target, &prefs, &thread_chat::Wired::default())?;
    Ok((launch, session))
}

impl Engine {
    /// `sideChatsChanged` to every connection that watches threads or
    /// [thread_id]: its side chats are to be read again.
    pub(super) fn announce_side_chats(&self, st: &State, workspace_dir: &str, thread_id: &str) {
        let notice = json!({"type": "sideChatsChanged", "workspaceDir": workspace_dir, "threadId": thread_id});
        for conn in st.conns.values().filter(|c| c.watches_threads || c.thread_watches.contains_key(thread_id)) {
            conn.control(notice.clone());
        }
    }

    pub(super) async fn side_or_fork(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answered = match kind {
            "sideChats" => self.side_chats(m).await,
            "askSideChat" => self.ask_side_chat(cid, m).await,
            "removeSideChat" => self.remove_side_chat(m).await,
            "bringSideChat" => self.bring_side_chat(m).await,
            "forkThread" => self.fork_thread(m).await,
            "forkSummary" => self.fork_summary(m).await,
            _ => self.merge_back_fork(m).await,
        };
        let st = self.state.locked();
        let reply = match answered {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The thread [m] names, its workspace as the store knows it and as the
    /// client spelt it.
    async fn side_place(&self, m: &Map<String, Value>) -> Result<(PathBuf, String, ChatTarget), Refused> {
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        Ok((ws, dir, target))
    }

    /// The thread's side chats as they stand, an answer no process is
    /// writing any longer read as stopped.
    fn read_side_chats(self: &Arc<Self>, ws: &Path, thread_id: &str) -> Result<Vec<Value>, Refused> {
        let answering = |id: &str| self.side_questions.locked().contains_key(id);
        crate::side_chats::list(ws, thread_id, &answering)
    }

    async fn side_chats(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (ws, dir, target) = self.side_place(m).await?;
        let (eng, id) = (self.clone(), target.thread_id.clone());
        let chats =
            tokio::task::spawn_blocking(move || eng.read_side_chats(&ws, &id)).await.map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        Ok(json!({"type": "sideChats", "workspaceDir": dir, "threadId": target.thread_id, "chats": chats}))
    }

    /// askSideChat: files the question on its side chat (a new one with no
    /// `sideChatId`) and starts the fork that answers it. What it says goes
    /// to connection [cid] as sideQuestionChanged; its end is filed too.
    async fn ask_side_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>) -> Result<Value, Refused> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let (ws, dir, target) = self.side_place(m).await?;
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let words = text("question").unwrap_or_default();
        let files: Vec<String> = m
            .get("attachments")
            .and_then(Value::as_array)
            .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        if target.provider != "claude" || (words.is_empty() && files.is_empty()) {
            return Err((ERROR_BAD_REQUEST, "a side question is asked of a Claude chat, in words or files".into()));
        }
        let command = text("command");
        let chat_id = text("sideChatId");
        // tref2: the other threads the question refers to; a command takes none.
        let refer = if command.is_some() { Vec::new() } else { crate::thread_refs::asked(m) };
        let own = target.thread_id.clone();
        // Unlike `side-N`, not a name an earlier engine can have left on an exchange.
        let side = format!("side-{:x}-{}", chrono::Utc::now().timestamp_micros(), NEXT.fetch_add(1, Ordering::SeqCst));
        let root = PathBuf::from(&self.config.data_root);
        let (eng, w, t, id) = (self.clone(), ws.clone(), target.clone(), side.clone());
        let (launch, asked) = tokio::task::spawn_blocking(move || {
            let (mut launch, session) = side_launch(&root, &w, &t).map_err(|e| (ERROR_CHAT_UNAVAILABLE, e))?;
            // Its files are copied where the chat reads them and named on the question, as a turn's are.
            let question = thread_chat::turn_text(&words, &thread_chat::attach(&w, &files));
            if question.is_empty() {
                return Err((ERROR_BAD_REQUEST, "none of the attached files could be read".into()));
            }
            // Named as answering before it is filed, so no read finds it stopped.
            eng.side_questions.locked().insert(id.clone(), SideQuestion::default());
            let answering = |side: &str| eng.side_questions.locked().contains_key(side);
            let refs = crate::thread_refs::read(&w, &own, &refer);
            let asked =
                crate::side_chats::ask_referring(&w, &t.thread_id, chat_id.as_deref(), &question, &id, &crate::thread_refs::wire(&refs), &answering)
                    .inspect_err(|_| {
                        eng.side_questions.locked().remove(&id);
                    })?;
            // A referred thread is a pointer on the fork's copy of the question, never its history.
            let question = crate::thread_refs::with_pointers(question, &refs);
            // The thread's skills are read only for a question that can name one.
            let skills = if command.is_some() || crate::skills::mentions_any(&question) {
                crate::skills::scan(&thread_chat::skill_places(&root, &w, &t))
            } else {
                Vec::new()
            };
            let prompt = crate::side_question::composed_prompt(&question, &asked.earlier, command.as_deref(), &skills);
            launch.args = crate::side_question::args(&launch.args, &session, prompt);
            Ok::<_, Refused>((launch, asked))
        })
        .await
        .map_err(|e| (ERROR_CHAT_UNAVAILABLE, e.to_string()))??;
        let chat_id = asked.chat.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let kept = KeptSide { workspace: ws, workspace_dir: dir.clone(), thread_id: target.thread_id.clone(), chat_id };
        let (eng, id) = (self.clone(), side.clone());
        tokio::task::spawn_blocking(move || eng.run_side_question(cid, &id, launch, Some(kept)));
        let st = self.state.locked();
        self.announce_side_chats(&st, &dir, &target.thread_id);
        Ok(json!({"type": "sideChatAsked", "sideId": side, "exchangeId": asked.exchange_id, "chat": asked.chat}))
    }

    /// removeSideChat: an answer still being written is stopped first.
    async fn remove_side_chat(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (ws, dir, target) = self.side_place(m).await?;
        let chat_id = m.get("sideChatId").and_then(Value::as_str).unwrap_or_default().to_string();
        let (eng, id) = (self.clone(), target.thread_id.clone());
        tokio::task::spawn_blocking(move || {
            let chats = eng.read_side_chats(&ws, &id)?;
            let running: Vec<String> = chats
                .iter()
                .filter(|c| c.get("id").and_then(Value::as_str) == Some(chat_id.as_str()))
                .flat_map(|c| c.get("exchanges").and_then(Value::as_array).into_iter().flatten())
                .filter_map(|e| e.get("sideId").and_then(Value::as_str).map(str::to_string))
                .collect();
            for side in running {
                let pid = eng.side_questions.locked().get_mut(&side).and_then(|q| {
                    q.stopped = true;
                    q.pid
                });
                if let Some(pid) = pid {
                    process::kill_tree(pid, false);
                }
            }
            crate::side_chats::remove(&ws, &id, Some(&chat_id))
        })
        .await
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        self.announce_side_chats(&st, &dir, &target.thread_id);
        Ok(json!({"type": "ok"}))
    }

    /// bringSideChat: what the operator chose from a side chat goes into the
    /// thread's conversation as a brought record. No turn is started: the
    /// agent is given it with its next one.
    async fn bring_side_chat(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (ws, dir, target) = self.side_place(m).await?;
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(str::to_string);
        let (chat_id, exchange) = (text("sideChatId").unwrap_or_default(), text("exchangeId"));
        let full = m.get("full").and_then(Value::as_bool) == Some(true);
        let (eng, t) = (self.clone(), target.clone());
        tokio::task::spawn_blocking(move || {
            let chats = eng.read_side_chats(&ws, &t.thread_id)?;
            let chat = chats
                .iter()
                .find(|c| c.get("id").and_then(Value::as_str) == Some(chat_id.as_str()))
                .ok_or_else(|| (ERROR_BAD_REQUEST, format!("no side chat {chat_id}")))?;
            let words = crate::side_chats::text_to_bring(chat, exchange.as_deref(), full)
                .ok_or((ERROR_BAD_REQUEST, "the side chat has no answer to bring in yet".to_string()))?;
            let title = chat.get("title").and_then(Value::as_str).unwrap_or_default();
            let source = crate::brought::Source::SideChat { id: &chat_id, title };
            threads::append_record(&t, &crate::brought::record(&t.provider, &source, &words))
                .map_err(|e| (ERROR_CHAT_UNAVAILABLE, format!("transcript: {e}")))?;
            crate::side_chats::mark_brought(&ws, &t.thread_id, &chat_id).map(|_| ())
        })
        .await
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        self.announce_chat(&st, &target.thread_id);
        self.announce_side_chats(&st, &dir, &target.thread_id);
        Ok(json!({"type": "ok"}))
    }

    /// Whether [target]'s agent is on a turn, here or as its checkpoints say.
    pub(super) fn on_a_turn(&self, ws: &Path, target: &ChatTarget) -> bool {
        self.live_chat(target).is_some_and(|sid| {
            let st = self.state.locked();
            st.sessions.get(&sid).and_then(|s| s.recorder.as_ref()).is_some_and(|r| r.turns().open)
        }) || crate::thread_checkpoints::turn_open(ws, &target.thread_id)
    }

    /// forkThread: a new thread whose conversation is this one's up to the
    /// turn `turnId` began, with a worktree of its own for each repo this
    /// one holds a worktree of. Answered as createThread is.
    async fn fork_thread(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (ws, dir, target) = self.side_place(m).await?;
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (turn, title) = (text("turnId"), text("title"));
        let running = self.on_a_turn(&ws, &target);
        let root = PathBuf::from(&self.config.data_root);
        let setups = self.setups.clone();
        let parent = target.thread_id.clone();
        let (record, refused) = tokio::task::spawn_blocking(move || {
            let started = crate::thread_fork::start(&ws, &parent, &turn, Some(&title), running)?;
            // Held while its checkouts are cut: a chat that starts meanwhile waits for them.
            let id = started.record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let _hold = (!started.repos.is_empty()).then(|| setups.hold(&id));
            Ok::<_, Refused>(crate::thread_fork::cut_worktrees(&root, &ws, started))
        })
        .await
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        self.announce_thread(&st, &dir, record.get("id").and_then(Value::as_str).unwrap_or_default());
        let mut body = json!({"type": "thread", "workspaceDir": dir, "thread": record});
        if let Some(why) = refused {
            body["setupRefused"] = why.into();
        }
        Ok(body)
    }

    /// forkSummary: what a merge back of fork `threadId` would offer to post,
    /// for the operator to edit.
    async fn fork_summary(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (_, _, target) = self.side_place(m).await?;
        let summary = tokio::task::spawn_blocking(move || {
            let text = std::fs::read_to_string(target.transcript()).unwrap_or_default();
            crate::thread_fork::outcome(&target.provider, &text)
        })
        .await
        .map_err(|e| (ERROR_CHAT_UNAVAILABLE, e.to_string()))?;
        Ok(json!({"type": "forkSummary", "summary": summary}))
    }

    /// mergeBackFork: the summary goes into the conversation of the thread
    /// the fork came from. No turn is started there, and no branch merged.
    async fn merge_back_fork(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (ws, dir, target) = self.side_place(m).await?;
        let summary = m.get("summary").and_then(Value::as_str).unwrap_or_default().to_string();
        let fork = target.thread_id.clone();
        let merged = tokio::task::spawn_blocking(move || crate::thread_fork::merge_back(&ws, &fork, &summary))
            .await
            .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        self.announce_chat(&st, &merged.parent_id);
        self.announce_thread(&st, &dir, &target.thread_id);
        Ok(json!({"type": "thread", "workspaceDir": dir, "thread": merged.record}))
    }
}
