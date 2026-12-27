// Threads with no project (home1): the engine's end of
// `crate::threads_home`. `ensureThreadsHome` makes the home on the first
// ask; `moveThreadToSpace` moves a thread with no repos between workspaces.

use super::*;

impl Engine {
    pub(super) async fn threads_home(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answered = if kind == "ensureThreadsHome" { self.ensure_threads_home().await } else { self.move_thread_to_space(m).await };
        let st = self.state.locked();
        let reply = match answered {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    async fn ensure_threads_home(self: &Arc<Self>) -> Result<Value, (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let (dir, created) =
            tokio::task::spawn_blocking(move || crate::threads_home::ensure(&root)).await.map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??;
        let dir = dir.to_string_lossy().into_owned();
        if created {
            self.tell_workspaces_changed(&dir);
        }
        Ok(json!({"type": reply::THREADS_HOME, "workspaceDir": dir, "created": created}))
    }

    /// Why [target]'s thread may not move yet though no turn is open: a
    /// message sent to it waits for its chat to wake, or is held while a
    /// repo is put on or taken off it. A move then would end the chat that
    /// message is waiting for.
    pub(super) fn send_waiting(&self, target: &ChatTarget) -> Option<&'static str> {
        if self.repo_changes.locked().contains_key(&target.thread_id) {
            return Some("a repo is being put on or taken off the thread; it moves once that is done");
        }
        self.wakes
            .sends_waiting(&target.session_key())
            .then_some("a message to the thread's agent is waiting for its chat to start; it moves once that turn ends")
    }

    /// `moveThreadToSpace`: its chat, runs and terminals in its folder end
    /// first (a quiet chat only: one on a turn is refused), then the move.
    async fn move_thread_to_space(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, to_dir, id) = (text("workspaceDir"), text("toWorkspaceDir"), text("threadId"));
        let files = crate::threads_home::Files::parse(&text("files"));
        let from = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let to = threads::known_workspace(&root, &to_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let project = crate::workspaces::facts(&root, &to).map(|f| f.label).filter(|l| !l.is_empty()).unwrap_or_else(|| "another project".into());
        // The thread and the sub-threads that go with it: none may be on a turn, and each one's chat ends here.
        let family: Vec<String> = {
            let records = threads::read_threads(&from).unwrap_or_default();
            let subs = threads::descendants(&records, &id).into_iter().filter_map(|(r, _)| r.get("id").and_then(Value::as_str).map(String::from));
            std::iter::once(id.clone()).chain(subs).collect()
        };
        let on_turn = |eng: &Arc<Self>| family.iter().any(|one| threads::resolve_chat(&from, one).is_ok_and(|target| eng.on_a_turn(&from, &target)));
        let waiting =
            |eng: &Arc<Self>| family.iter().find_map(|one| threads::resolve_chat(&from, one).ok().and_then(|target| eng.send_waiting(&target)));
        let running = on_turn(self);
        // Refused before anything stops, when it cannot move at all.
        {
            let (from, to, id) = (from.clone(), to.clone(), id.clone());
            let refused = tokio::task::spawn_blocking(move || {
                // A mirrored space is another computer's to move threads into.
                if let Some(refused) = crate::threads_home::mirrored_refusal(&to) {
                    return Some(refused);
                }
                // Loose folders it made in the home's root become its own before the rule is read (adopt_strays).
                if !running && crate::threads_home::scratch_of(&from, &id).is_some() {
                    if let Err(why) = crate::threads_home::adopt_strays(&from, &id) {
                        return Some((ERROR_BAD_REQUEST, format!("its files could not be gathered into its folder: {why}")));
                    }
                }
                let records = threads::read_threads(&from).unwrap_or_default();
                let record = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str()))?;
                let own = crate::threads_home::scratch_of(&from, &id);
                if let Some(why) = crate::threads_home::why_not_movable(&records, record, own.as_deref()) {
                    return Some((ERROR_BAD_REQUEST, why.to_string()));
                }
                crate::threads_home::files_refusal(&from, &to, &id, record, files)
                    .or_else(|| crate::threads_home::link_refusal(&from, &to, &id, record))
            })
            .await
            .unwrap_or(None);
            if let Some(refused) = refused {
                return Err(refused);
            }
        }
        if running {
            return Err((ERROR_CHAT_UNAVAILABLE, "the thread's agent, or a sub-thread's, is on a turn; it moves once the turn ends".into()));
        }
        if let Some(why) = waiting(self) {
            return Err((ERROR_CHAT_UNAVAILABLE, why.into()));
        }
        // Its quiet chat, and anything else still open in its folders (a home thread's scratch too), end here: they start again from the new one.
        let dirs: Vec<String> =
            family.iter().flat_map(|one| crate::threads_home::work_dirs(&from, one)).map(|d| d.to_string_lossy().into_owned()).collect();
        let sids: Vec<String> = {
            let st = self.state.locked();
            let chats: Vec<String> = family.iter().map(|one| format!("chat:{one}:")).collect();
            let open_in = |cwd: &str| !cwd.is_empty() && dirs.iter().any(|d| worktrees::within(cwd, d));
            st.by_key
                .iter()
                .filter(|(key, _)| chats.iter().any(|chat| key.pane_id.starts_with(chat)))
                .map(|(_, sid)| sid.clone())
                .chain(st.sessions.values().filter(|s| s.running() && open_in(&s.cwd)).map(|s| s.id.clone()))
                .collect()
        };
        // A turn begun while the move was checked is never cut short: it moves once that turn ends.
        if on_turn(self) {
            return Err((ERROR_CHAT_UNAVAILABLE, "the thread's agent, or a sub-thread's, is on a turn; it moves once the turn ends".into()));
        }
        if let Some(why) = waiting(self) {
            return Err((ERROR_CHAT_UNAVAILABLE, why.into()));
        }
        self.end_thread_runs(&from, &family).await;
        for sid in &sids {
            self.terminate(sid).await;
        }
        let moved = {
            let (from, to, id) = (from.clone(), to.clone(), id.clone());
            tokio::task::spawn_blocking(move || crate::threads_home::move_thread(&from, &to, &id, &project, false, files))
                .await
                .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??
        };
        let st = self.state.locked();
        for one in std::iter::once(&id).chain(&moved.followers) {
            self.announce_thread(&st, &dir, one);
            self.announce_thread(&st, &to_dir, one);
        }
        drop(st);
        let mut body = json!({"type": reply::THREAD_MOVED_TO_SPACE, "workspaceDir": dir, "toWorkspaceDir": to_dir, "thread": moved.record});
        if moved.files_at.is_some() || !moved.linked.is_empty() {
            // Its files or folders may have been linked to the project and unlinked from the home.
            self.tell_workspaces_changed(&to_dir);
            self.tell_workspaces_changed(&dir);
        }
        if let Some(at) = moved.files_at {
            body["filesAt"] = at.into();
        }
        if !moved.linked.is_empty() {
            body["linked"] = moved.linked.into();
        }
        Ok(body)
    }
}
