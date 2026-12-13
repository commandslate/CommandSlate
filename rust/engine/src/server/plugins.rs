// The engine's end of user plugins (plugin1, crate::user_plugins): the list, one plugin
// for its panel, the operator's switch, delete and typing, the watch that
// tells a client its workspace's plugins/ moved, and an action in a panel
// delivered to the thread that made the plugin as a chat turn.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use serde_json::{json, Map, Value};

use super::*;
use crate::user_plugins::{self, ActionRefusal, SaveDataError};

/// How often a watched plugins/ folder is looked at.
const PLUGINS_POLL: Duration = Duration::from_secs(1);

type Refusal = (&'static str, String);

impl Engine {
    pub(super) async fn user_plugins(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let root = PathBuf::from(&self.config.data_root);
        if kind == "watchPlugins" {
            let dir = given.clone();
            let checked = if dir.is_empty() {
                Ok(None)
            } else {
                tokio::task::spawn_blocking(move || threads::known_workspace(&root, &dir).map(|_| Some(dir)))
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()))
            };
            let mut st = self.state.locked();
            let reply = match checked {
                Ok(watch) => {
                    if let Some(conn) = st.conns.get_mut(&cid) {
                        conn.plugins_watch = watch;
                    }
                    ok(&rid)
                }
                Err(e) => coded_error(&rid, ERROR_UNKNOWN_WORKSPACE, &e),
            };
            self.reply(&st, cid, reply);
            return;
        }
        if kind == "pluginAction" {
            return self.plugin_action(cid, given, m, rid).await;
        }
        let (kind, m) = (kind.to_string(), m.clone());
        let done = tokio::task::spawn_blocking(move || -> Result<Value, Refusal> {
            let ws = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let plugin_id = m.get("pluginId").and_then(Value::as_str).unwrap_or_default();
            if !user_plugins::is_plugin_id(plugin_id) && kind != "plugins" {
                return Err((ERROR_UNKNOWN_PLUGIN, format!("{plugin_id:?} is not a plugin id")));
            }
            let listed = |ws: &Path| json!({"type": "plugins", "workspaceDir": given, "plugins": user_plugins::list(ws)});
            match kind.as_str() {
                "plugins" => Ok(listed(&ws)),
                "plugin" => match user_plugins::get(&ws, plugin_id) {
                    Some(plugin_) => Ok(json!({"type": "plugin", "workspaceDir": given, "plugin": plugin_})),
                    None => Err((ERROR_UNKNOWN_PLUGIN, format!("no plugin {plugin_id} in this workspace, or its file is broken"))),
                },
                "setPluginEnabled" => {
                    let Some(on) = m.get("enabled").and_then(Value::as_bool) else {
                        return Err((ERROR_BAD_REQUEST, "enabled is missing".into()));
                    };
                    user_plugins::set_enabled(&ws, plugin_id, on).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
                    Ok(listed(&ws))
                }
                "deletePlugin" => {
                    user_plugins::delete(&ws, plugin_id).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
                    Ok(listed(&ws))
                }
                "savePluginData" => {
                    let Some(revision) = m.get("revision").and_then(Value::as_u64) else {
                        return Err((ERROR_BAD_REQUEST, "revision is missing".into()));
                    };
                    let data = m.get("dataModel").filter(|d| d.is_object()).cloned();
                    let Some(data) = data else {
                        return Err((ERROR_BAD_REQUEST, "dataModel must be an object".into()));
                    };
                    match user_plugins::save_data(&ws, plugin_id, revision, data) {
                        Ok(next) => Ok(json!({"type": "pluginSaved", "workspaceDir": given, "pluginId": plugin_id, "revision": next})),
                        Err(SaveDataError::Conflict(now)) => Ok(json!({
                            "type": "error",
                            "code": ERROR_PLUGIN_CONFLICT,
                            "message": format!("plugin {plugin_id} is at revision {now}, not {revision}"),
                            "currentRevision": now,
                        })),
                        Err(SaveDataError::Unknown) => {
                            Err((ERROR_UNKNOWN_PLUGIN, format!("no plugin {plugin_id} in this workspace, or its file is broken")))
                        }
                        Err(SaveDataError::TooBig) => Err((ERROR_BAD_REQUEST, "the data model is over a limit".into())),
                        Err(SaveDataError::Write(e)) => Err((ERROR_THREADS_UNREADABLE, e)),
                    }
                }
                _ => Err((ERROR_BAD_REQUEST, format!("no plugin request {kind}"))),
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `pluginAction`: checked, then handed to `chatTurn` for the maker's
    /// thread, whose refusals pass through unchanged.
    async fn plugin_action(self: &Arc<Self>, cid: u64, given: String, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let plugin_id = m.get("pluginId").and_then(Value::as_str).unwrap_or_default().to_string();
        let action = m.get("action").cloned().unwrap_or(Value::Null);
        let data = m.get("dataModel").cloned().unwrap_or(Value::Null);
        let dir = given.clone();
        let prepared = tokio::task::spawn_blocking(move || -> Result<Option<(String, String)>, Refusal> {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            match user_plugins::prepare_action(&ws, &plugin_id, &action, &data) {
                Ok(turn) => Ok(Some(turn)),
                Err(ActionRefusal::Dropped) => Ok(None),
                Err(ActionRefusal::UnknownPlugin) => {
                    Err((ERROR_UNKNOWN_PLUGIN, format!("no plugin {plugin_id} in this workspace, or its file is broken")))
                }
                Err(ActionRefusal::BadRequest(e)) => Err((ERROR_BAD_REQUEST, e)),
                Err(ActionRefusal::UnknownThread(e)) => Err((ERROR_UNKNOWN_THREAD, e)),
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())));
        let (owner, line) = match prepared {
            Ok(Some(turn)) => turn,
            Ok(None) => {
                let st = self.state.locked();
                return self.reply(&st, cid, ok(&rid));
            }
            Err((code, e)) => {
                let st = self.state.locked();
                return self.reply(&st, cid, coded_error(&rid, code, &e));
            }
        };
        let mut turn = Map::new();
        turn.insert("workspaceDir".into(), json!(given));
        turn.insert("threadId".into(), json!(owner));
        turn.insert("text".into(), json!(line));
        self.chat_turn(cid, &turn, rid, true).await;
    }

    /// Tells each `watchPlugins` connection when its workspace's plugins/ moves,
    /// a look a second for as long as the engine runs. The first look at a
    /// newly watched folder is reported too: the client read the list when
    /// it asked, and a write between that read and this look would
    /// otherwise become the baseline unseen.
    pub(super) fn watch_user_plugins(self: &Arc<Self>) {
        let eng = self.clone();
        tokio::spawn(async move {
            let mut last: HashMap<String, Vec<(String, u64, SystemTime)>> = HashMap::new();
            loop {
                tokio::time::sleep(PLUGINS_POLL).await;
                if *eng.done.borrow() {
                    break;
                }
                let watched: Vec<String> = {
                    let st = eng.state.locked();
                    let mut dirs: Vec<String> = st.conns.values().filter(|c| !c.closed).filter_map(|c| c.plugins_watch.clone()).collect();
                    dirs.sort();
                    dirs.dedup();
                    dirs
                };
                last.retain(|dir, _| watched.contains(dir));
                if watched.is_empty() {
                    continue;
                }
                let dirs = watched.clone();
                let now = tokio::task::spawn_blocking(move || {
                    dirs.into_iter()
                        .map(|d| {
                            let sig = user_plugins::signature(Path::new(&d));
                            (d, sig)
                        })
                        .collect::<Vec<_>>()
                })
                .await
                .unwrap_or_default();
                let mut moved = Vec::new();
                for (dir, sig) in now {
                    match last.insert(dir.clone(), sig.clone()) {
                        Some(before) if before == sig => {}
                        _ => moved.push(dir),
                    }
                }
                if moved.is_empty() {
                    continue;
                }
                let st = eng.state.locked();
                for conn in st.conns.values() {
                    if let Some(dir) = conn.plugins_watch.as_ref().filter(|d| moved.contains(d)) {
                        conn.control(json!({"type": "pluginsChanged", "workspaceDir": dir}));
                    }
                }
            }
        });
    }
}
