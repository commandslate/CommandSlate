// A project's folder renamed on disk (wsren1): the engine's end of
// `crate::folder_rename`. What works in the folder stops first, as a move
// stops a thread's work: a chat, run or terminal there would go on in a
// folder that is no longer named so.

use super::*;

impl Engine {
    pub(super) async fn rename_workspace_folder(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let answered = self.rename_folder(m).await;
        let st = self.state.locked();
        let reply = match answered {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    async fn rename_folder(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, path, name) = (text("workspaceDir"), text("path"), text("name"));
        let display_name = m.get("displayName").and_then(Value::as_str).map(String::from);
        let (plan, held) = {
            let (root, dir) = (root.clone(), dir.clone());
            tokio::task::spawn_blocking(move || {
                let plan = crate::folder_rename::plan(&root, &dir, &path, &name)?;
                let held = crate::folder_rename::threads_within(&root, &plan.old);
                Ok::<_, (&'static str, String)>((plan, held))
            })
            .await
            .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??
        };
        // A thread there mid-turn is refused before anything stops.
        for (ws, id) in &held {
            if threads::resolve_chat(ws, id).is_ok_and(|target| self.on_a_turn(ws, &target)) {
                return Err((ERROR_CHAT_UNAVAILABLE, "a thread working in this folder is on a turn; rename it once the turn ends".into()));
            }
        }
        let sids: Vec<String> = {
            let st = self.state.locked();
            let chats: Vec<String> = held.iter().map(|(_, id)| format!("chat:{id}:")).collect();
            st.by_key
                .iter()
                .filter(|(key, _)| chats.iter().any(|c| key.pane_id.starts_with(c)))
                .map(|(_, sid)| sid.clone())
                .chain(
                    st.sessions.values().filter(|s| s.running() && !s.cwd.is_empty() && worktrees::within(&s.cwd, &plan.old)).map(|s| s.id.clone()),
                )
                .collect()
        };
        let mut by_workspace: Vec<(PathBuf, Vec<String>)> = Vec::new();
        for (ws, id) in &held {
            match by_workspace.iter_mut().find(|(w, _)| w == ws) {
                Some((_, ids)) => ids.push(id.clone()),
                None => by_workspace.push((ws.clone(), vec![id.clone()])),
            }
        }
        for (ws, ids) in &by_workspace {
            self.end_thread_runs(ws, ids).await;
        }
        for sid in &sids {
            self.terminate(sid).await;
        }
        let (workspace, not_followed) = {
            let (root, dir) = (root.clone(), dir.clone());
            tokio::task::spawn_blocking(move || crate::folder_rename::rename(&root, &dir, &plan, display_name))
                .await
                .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??
        };
        let st = self.state.locked();
        for (ws, id) in &held {
            self.announce_thread(&st, &ws.to_string_lossy(), id);
        }
        drop(st);
        for (ws, _) in &by_workspace {
            self.tell_workspaces_changed(&ws.to_string_lossy());
        }
        self.tell_workspaces_changed(&dir);
        let mut body = json!({"type": reply::WORKSPACE, "workspace": workspace});
        if !not_followed.is_empty() {
            body["notFollowed"] = json!(not_followed);
        }
        Ok(body)
    }
}
