// Moving a thread to another computer (tmove1): the engine's end of
// `crate::thread_move`. The app runs the move between the two engines; each
// end only plans, commits and packs, pushes (behind the operator's confirm
// card), unpacks, lets go, cancels, or takes back what it made.

use super::*;

type Refused = (&'static str, String);

fn text(m: &Map<String, Value>, key: &str) -> String {
    m.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// A computer's name as the operator knows it, or a stand-in.
fn computer(m: &Map<String, Value>) -> String {
    let named = text(m, "computer");
    if named.trim().is_empty() {
        "another computer".to_string()
    } else {
        named.trim().to_string()
    }
}

/// `[{from, to}]` as (old id, new id) pairs.
fn id_pairs(m: &Map<String, Value>) -> Vec<(String, String)> {
    m.get("ids")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| Some((p.get("from")?.as_str()?.to_string(), p.get("to")?.as_str()?.to_string())))
        .collect()
}

impl Engine {
    pub(super) async fn thread_move(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answered = match kind {
            "planThreadMove" | "prepareThreadMove" => self.plan_or_prepare_move(kind, m).await,
            "readThreadMove" | "putThreadMove" => self.move_piece(kind, m).await,
            "pushThreadMove" => self.push_thread_move(m).await,
            "importThread" => self.import_thread(m).await,
            "finishThreadMove" => self.finish_thread_move(m).await,
            "abortThreadMove" => self.abort_thread_move(m).await,
            _ => self.drop_moved_threads(m).await,
        };
        let st = self.state.locked();
        let reply = match answered {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The workspace [m] names, as the store knows it and as the client spelt it.
    fn move_place(&self, m: &Map<String, Value>) -> Result<(PathBuf, PathBuf, String), Refused> {
        let root = PathBuf::from(&self.config.data_root);
        let dir = text(m, "workspaceDir");
        let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        Ok((root, ws, dir))
    }

    /// Which of [ids] (threads of [ws]) has its agent on a turn now.
    fn on_turns(&self, ws: &Path, ids: &[String]) -> Vec<String> {
        ids.iter().filter(|id| threads::resolve_chat(ws, id).is_ok_and(|target| self.on_a_turn(ws, &target))).cloned().collect()
    }

    /// `planThreadMove` (what would go, or why it cannot) and
    /// `prepareThreadMove` (the WIP commits made, the package packed).
    async fn plan_or_prepare_move(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (root, ws, dir) = self.move_place(m)?;
        let id = text(m, "threadId");
        let group = {
            let (ws, id) = (ws.clone(), id.clone());
            tokio::task::spawn_blocking(move || crate::thread_move::group_ids(&ws, &id)).await.unwrap_or_default()
        };
        let busy = self.on_turns(&ws, &group);
        let running = move |id: &str| busy.iter().any(|b| b == id);
        if kind == "planThreadMove" {
            let plan = tokio::task::spawn_blocking(move || crate::thread_move::plan(&ws, &id, &running).map(|p| p.summary()))
                .await
                .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
            let mut body = json!({"type": reply::THREAD_MOVE_PLAN, "workspaceDir": dir, "threadId": text(m, "threadId")});
            body.as_object_mut().expect("an object").extend(plan);
            return Ok(body);
        }
        let to = computer(m);
        let (ws2, id2) = (ws.clone(), id.clone());
        let prepared = tokio::task::spawn_blocking(move || crate::thread_move::prepare(&root, &ws2, &id2, &to, &running))
            .await
            .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        {
            let st = self.state.locked();
            for moving in prepared.plan.ids() {
                self.announce_thread(&st, &dir, &moving);
            }
        }
        let mut body =
            json!({"type": reply::THREAD_MOVE_PREPARED, "workspaceDir": dir, "threadId": id, "moveId": prepared.move_id, "size": prepared.size});
        body.as_object_mut().expect("an object").extend(prepared.plan.summary());
        Ok(body)
    }

    async fn move_piece(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Value, Refused> {
        let root = PathBuf::from(&self.config.data_root);
        let id = text(m, "moveId");
        let offset = m.get("offset").and_then(Value::as_u64).unwrap_or(0);
        if kind == "readThreadMove" {
            let (bytes, size) = tokio::task::spawn_blocking(move || crate::thread_move::read_piece(&root, &id, offset))
                .await
                .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??;
            return Ok(json!({"type": reply::THREAD_MOVE_PIECE, "data": base64::engine::general_purpose::STANDARD.encode(bytes), "size": size}));
        }
        let data = m.get("data").and_then(Value::as_str).unwrap_or_default();
        let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|_| (ERROR_BAD_REQUEST, "data is not base64".to_string()))?;
        let size = tokio::task::spawn_blocking(move || crate::thread_move::put_piece(&root, &id, offset, &bytes))
            .await
            .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??;
        Ok(json!({"type": reply::THREAD_MOVE_PUT, "size": size}))
    }

    /// `pushThreadMove`: the move's branches to origin, once the operator
    /// says yes on a confirm card (on either computer, cfm2), as every push.
    /// Nothing to push asks nothing.
    async fn push_thread_move(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let root = PathBuf::from(&self.config.data_root);
        let id = text(m, "moveId");
        let to = computer(m);
        let pending = {
            let (root, id) = (root.clone(), id.clone());
            tokio::task::spawn_blocking(move || crate::thread_move::pushes(&root, &id))
                .await
                .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??
        };
        if !pending.is_empty() {
            let title = format!("Push {} branch(es) to origin to move the thread to {to}?", pending.len());
            let mut detail: Vec<String> = pending.iter().map(crate::thread_move::Push::line).collect();
            detail.push("Only the thread's own branches; never a base, never forced. The other computer fetches them from origin.".into());
            if let Err(why) = self.confirm_why("push", &format!("You, moving a thread to {to}"), &title, &detail).await {
                return Err((ERROR_PUSH_DECLINED, format!("{why} Nothing was pushed, and the thread stays where it is.")));
            }
        }
        let pushed = tokio::task::spawn_blocking(move || crate::thread_move::push(&root, &id))
            .await
            .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        Ok(json!({"type": reply::THREAD_MOVE_PUSHED, "pushed": pushed}))
    }

    async fn import_thread(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (root, ws, dir) = self.move_place(m)?;
        let id = text(m, "moveId");
        let from = computer(m);
        let folders: Vec<(String, String)> = m
            .get("folders")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|f| Some((f.get("normalizedUrl")?.as_str()?.to_string(), f.get("folder")?.as_str()?.to_string())))
            .collect();
        let setups = self.setups.clone();
        let imported = tokio::task::spawn_blocking(move || {
            let hold = |thread: &str| -> Box<dyn std::any::Any + Send> { Box::new(setups.hold(thread)) };
            crate::thread_move::import(&root, &ws, &id, &folders, &from, &hold)
        })
        .await
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        for (_, new) in &imported.ids {
            self.announce_thread(&st, &dir, new);
        }
        let ids: Vec<Value> = imported.ids.iter().map(|(from, to)| json!({"from": from, "to": to})).collect();
        Ok(json!({"type": reply::THREADS_MOVED, "workspaceDir": dir, "threads": imported.records, "ids": ids}))
    }

    /// `finishThreadMove`: the threads let go here once they are on the other
    /// computer and origin has every commit; then their chats, runs and
    /// terminals stop and their worktrees go through the manager's delete.
    async fn finish_thread_move(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (root, ws, dir) = self.move_place(m)?;
        let (id, to, ids) = (text(m, "moveId"), computer(m), id_pairs(m));
        let finished = {
            let (root, ws) = (root.clone(), ws.clone());
            tokio::task::spawn_blocking(move || crate::thread_move::finish(&root, &ws, &id, &to, &ids))
                .await
                .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??
        };
        // Their chats end here: the threads go on on the other computer.
        let mut sids: Vec<String> = {
            let st = self.state.locked();
            let chats: Vec<String> = finished.thread_ids.iter().map(|t| format!("chat:{t}:")).collect();
            let sids: Vec<String> =
                st.by_key.iter().filter(|(key, _)| chats.iter().any(|c| key.pane_id.starts_with(c))).map(|(_, sid)| sid.clone()).collect();
            for sid in &sids {
                if let Some(recorder) = st.sessions.get(sid).and_then(|s| s.recorder.as_ref()) {
                    recorder.stopped();
                }
            }
            sids
        };
        self.end_thread_runs(&ws, &finished.thread_ids).await;
        // Terminals and anything else still open in its worktrees.
        {
            let st = self.state.locked();
            for s in st.sessions.values().filter(|s| s.running() && !s.cwd.is_empty()) {
                if finished.worktrees.iter().any(|(_, path)| worktrees::within(&s.cwd, path)) && !sids.contains(&s.id) {
                    sids.push(s.id.clone());
                }
            }
        }
        for sid in &sids {
            self.terminate(sid).await;
        }
        let in_use = self.worktrees_in_use(&root, &dir);
        let mut left = Vec::new();
        for (folder, path) in &finished.worktrees {
            let (root, dir, folder, path, in_use) = (root.clone(), dir.clone(), folder.clone(), path.clone(), in_use.clone());
            let deleted = tokio::task::spawn_blocking(move || worktrees::delete_worktree(&root, &dir, &folder, &path, &in_use)).await;
            match deleted {
                Ok(Ok(())) => {}
                Ok(Err((_, why))) => left.push(why),
                Err(e) => left.push(e.to_string()),
            }
        }
        let st = self.state.locked();
        for t in &finished.thread_ids {
            self.announce_thread(&st, &dir, t);
        }
        Ok(json!({"type": reply::THREAD_MOVE_FINISHED, "workspaceDir": dir, "threads": finished.records, "left": left}))
    }

    /// `abortThreadMove`: the move cancelled here, the thread going on as it was.
    async fn abort_thread_move(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (root, ws, dir) = self.move_place(m)?;
        let id = text(m, "moveId");
        let undone = tokio::task::spawn_blocking(move || crate::thread_move::abort(&root, &ws, &id))
            .await
            .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))??;
        let st = self.state.locked();
        for t in undone.get("threads").and_then(Value::as_array).into_iter().flatten() {
            self.announce_thread(&st, &dir, t.get("id").and_then(Value::as_str).unwrap_or_default());
        }
        let mut body = json!({"type": reply::THREAD_MOVE_ABORTED, "workspaceDir": dir});
        if let (Some(body), Some(undone)) = (body.as_object_mut(), undone.as_object()) {
            body.extend(undone.clone());
        }
        Ok(body)
    }

    /// `dropMovedThreads`: takes back threads a move made here when the
    /// computer they came from could not let go of them.
    async fn drop_moved_threads(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, Refused> {
        let (_, ws, dir) = self.move_place(m)?;
        let ids: Vec<String> =
            m.get("threadIds").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
        let moved_here = {
            let ws = ws.clone();
            let ids = ids.clone();
            tokio::task::spawn_blocking(move || {
                let records = threads::read_threads(&ws).unwrap_or_default();
                ids.iter().all(|id| {
                    records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(id) && r.get("movedFrom").is_some_and(|f| !f.is_null()))
                })
            })
            .await
            .unwrap_or(false)
        };
        if !moved_here {
            return Err((ERROR_BAD_REQUEST, "only a thread a move made here can be taken back".into()));
        }
        let gone = self.on_turns(&ws, &ids);
        if !gone.is_empty() {
            return Err((ERROR_CHAT_UNAVAILABLE, "the moved thread's agent is on a turn here already".into()));
        }
        self.end_thread_runs(&ws, &ids).await;
        let ws2 = ws.clone();
        let ids2 = ids.clone();
        let _ = tokio::task::spawn_blocking(move || crate::thread_move::drop_imported(&ws2, &ids2)).await;
        let st = self.state.locked();
        for t in &ids {
            self.announce_thread(&st, &dir, t);
        }
        Ok(json!({"type": "ok"}))
    }
}
