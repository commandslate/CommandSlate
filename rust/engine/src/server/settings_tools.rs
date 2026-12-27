// Settings > Integrations on the engine's wire: the harness sign-ins
// (hauth1), the agent CLI updater (cliup1) over this engine's chats and the
// models on this computer (lmod1), and the ACP agents the operator adds
// (acpa1). Each reads or starts its work off the runtime's threads; the long work goes on
// in the background and a client polls the reply's revision.

use std::sync::{Arc, Weak};

use serde_json::{Map, Value};

use super::*;
use crate::providers::added;

/// Starts [agent] in an empty folder of the engine's own and asks what it offers.
fn look_at(agent: &added::Agent, root: &Path) -> Result<added::Offers, String> {
    let words = added::split(&agent.command)?;
    let (program, args) = words.split_first().ok_or("Type the command that starts the agent.")?;
    let program =
        crate::providers::find_cli(program).ok_or(format!("{program} was not found on this computer. Install it, or give its whole path."))?;
    let folder = root.join("acp-check");
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    crate::antigravity_chat::look(&program.to_string_lossy(), args, &agent.variables(), &folder.to_string_lossy())
}

/// The updater's view of this engine's chats.
struct ChatsHost {
    engine: Weak<Engine>,
    runtime: tokio::runtime::Handle,
}

impl ChatsHost {
    /// The running chat sessions of [provider]'s threads, each with whether a turn is open.
    fn chats(&self, provider: &str) -> Vec<(String, bool)> {
        let Some(engine) = self.engine.upgrade() else { return Vec::new() };
        let suffix = format!(":{provider}");
        let st = engine.state.locked();
        st.by_key
            .iter()
            .filter(|(key, _)| key.pane_id.starts_with("chat:") && key.pane_id.ends_with(&suffix))
            .filter_map(|(_, sid)| st.sessions.get(sid))
            .filter(|s| s.running() && matches!(s.body, Body::Pipe(_)))
            .map(|s| (s.id.clone(), s.recorder.as_ref().is_none_or(|r| r.turns().open)))
            .collect()
    }
}

impl crate::cli_updater::Host for ChatsHost {
    fn busy(&self, provider: &str) -> bool {
        self.chats(provider).iter().any(|(_, open)| *open)
    }

    fn live(&self, provider: &str) -> bool {
        !self.chats(provider).is_empty()
    }

    /// Ends [provider]'s idle chats, so each one's next turn starts it again
    /// on the new CLI, resuming its conversation.
    fn updated(&self, provider: &str) {
        let Some(engine) = self.engine.upgrade() else { return };
        let idle: Vec<String> = self.chats(provider).into_iter().filter(|(_, open)| !open).map(|(sid, _)| sid).collect();
        if idle.is_empty() {
            return;
        }
        self.runtime.spawn(async move {
            for sid in idle {
                let thread = {
                    let st = engine.state.locked();
                    st.sessions.get(&sid).and_then(|s| s.key.pane_id.split(':').nth(1).map(String::from))
                };
                engine.terminate(&sid).await;
                if let Some(thread) = thread {
                    let st = engine.state.locked();
                    engine.announce_chat(&st, &thread);
                }
            }
        });
    }
}

/// How long a moved thread's relaunch waits for its CLI to first speak.
const RELAUNCH_BOOT_WAIT: Duration = Duration::from_secs(10);

/// The account switcher's view of this engine's chats.
struct AccountChats {
    engine: Weak<Engine>,
    runtime: tokio::runtime::Handle,
}

impl crate::harness_account_hub::Host for AccountChats {
    fn chats(&self) -> Vec<(String, bool)> {
        let Some(engine) = self.engine.upgrade() else { return Vec::new() };
        let st = engine.state.locked();
        st.by_key
            .iter()
            .filter(|(key, _)| key.pane_id.starts_with("chat:"))
            .filter_map(|(_, sid)| st.sessions.get(sid))
            .filter(|s| s.running() && matches!(s.body, Body::Pipe(_)))
            .map(|s| (s.id.clone(), s.recorder.as_ref().is_none_or(|r| r.turns().open)))
            .collect()
    }

    /// As the updater's: each chat ends, and its next turn starts it again
    /// on the account in use, resuming its conversation.
    fn restart(&self, sids: Vec<String>) {
        let Some(engine) = self.engine.upgrade() else { return };
        self.runtime.spawn(async move {
            for sid in sids {
                let thread = {
                    let st = engine.state.locked();
                    st.sessions.get(&sid).and_then(|s| s.key.pane_id.split(':').nth(1).map(String::from))
                };
                engine.terminate(&sid).await;
                if let Some(thread) = thread {
                    let st = engine.state.locked();
                    engine.announce_chat(&st, &thread);
                }
            }
        });
    }

    /// Relaunches a moved thread's chat: each chat ends and
    /// starts again at once, so it is on the new account before its next turn.
    /// Called off the runtime's threads, and waits for the starts.
    fn relaunch(&self, sids: Vec<String>) {
        let Some(engine) = self.engine.upgrade() else { return };
        self.runtime.block_on(async move {
            for sid in sids {
                let Some(launched) = crate::harness_account_hub::launched_of(&sid) else { continue };
                let workspace = launched.workspace_dir.clone();
                let target = threads::resolve_chat(&workspace, &launched.thread_id).ok();
                engine.terminate(&sid).await;
                // Another agent's chat, or a window's, starts on its own next turn.
                let restart = target.filter(|t| t.provider == launched.provider);
                if let Some(target) = restart {
                    if let Ok(sid) = engine.start_chat(&workspace, &target).await {
                        engine.serve_pane(&workspace.to_string_lossy(), &workspace, &target, &sid);
                        // Booted once the CLI first speaks, as the boot trace finishes.
                        let key = target.session_key();
                        let deadline = tokio::time::Instant::now() + RELAUNCH_BOOT_WAIT;
                        while tokio::time::Instant::now() < deadline {
                            let spoke = {
                                let st = engine.state.locked();
                                Engine::live_lines(&st, &key).is_none_or(|(_, lines)| lines.iter().any(|l| l.stream != 1))
                            };
                            if spoke {
                                break;
                            }
                            tokio::time::sleep(Duration::from_millis(100)).await;
                        }
                    }
                }
                let st = engine.state.locked();
                engine.announce_chat(&st, &launched.thread_id);
            }
        });
    }
}

impl Engine {
    /// The updater, made on the first ask with its clock started: the first
    /// check fifteen seconds in, then a look every twenty seconds for what is due.
    fn cli_updater(self: &Arc<Self>) -> Arc<crate::cli_updater::Updater> {
        self.cli_updater
            .get_or_init(|| {
                let host = Arc::new(ChatsHost { engine: Arc::downgrade(self), runtime: tokio::runtime::Handle::current() });
                let updater = crate::cli_updater::Updater::new(PathBuf::from(&self.config.data_root), host);
                updater.start();
                updater
            })
            .clone()
    }

    pub(super) async fn settings_tools(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let updater = matches!(kind, "cliUpdates" | "updateCli").then(|| self.cli_updater());
        let (kind, m) = (kind.to_string(), m.clone());
        let done = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            match (kind.as_str(), updater) {
                ("harnessAuth", _) => Ok(crate::harness_auth::reply()),
                ("cliUpdates", Some(updater)) => Ok(updater.reply()),
                ("updateCli", Some(updater)) => {
                    let id = m.get("providerId").and_then(Value::as_str).unwrap_or_default();
                    if !crate::providers::IDS.contains(&id) {
                        return Err(format!("unknown harness {id}"));
                    }
                    updater.update_now(id);
                    Ok(updater.reply())
                }
                ("localModels", _) => Ok(crate::local_models::here().reply()),
                ("localModelAction", _) => {
                    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
                    let models = crate::local_models::here();
                    models.act(text("action"), text("model"))?;
                    Ok(models.reply())
                }
                ("acpAgents", _) => Ok(added::reply()),
                ("acpAgentAction", _) => {
                    let text = |key: &str| m.get(key).and_then(Value::as_str).map(String::from);
                    match text("action").as_deref() {
                        Some("remove") => added::remove(&text("agentId").unwrap_or_default()),
                        Some("save") => {
                            let env = m.get("env").and_then(Value::as_object).into_iter().flatten();
                            let typed = added::Typed {
                                id: text("agentId"),
                                name: text("name").unwrap_or_default(),
                                command: text("command").unwrap_or_default(),
                                env: env.map(|(name, value)| (name.clone(), value.as_str().map(String::from))).collect(),
                            };
                            added::save(typed, look_at)
                        }
                        _ => Err("unknown action".into()),
                    }
                }
                (other, _) => Err(format!("unknown settings tool {other}")),
            }
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The account switcher's hub, made on the first ask.
    fn harness_account_hub(self: &Arc<Self>) -> Arc<crate::harness_account_hub::Hub> {
        self.harness_account_hub
            .get_or_init(|| {
                let host = Arc::new(AccountChats { engine: Arc::downgrade(self), runtime: tokio::runtime::Handle::current() });
                crate::harness_account_hub::Hub::new(PathBuf::from(&self.config.data_root), host)
            })
            .clone()
    }

    /// The bottom bar's account switcher (hacct1): `harnessAccounts` reads
    /// it for the workspace in front (with `refresh`, probing again in the
    /// background), `harnessAccountAction` acts and answers the same view.
    pub(super) async fn harness_accounts(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let hub = self.harness_account_hub();
        let (kind, m) = (kind.to_string(), m.clone());
        let done = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            let workspace = m.get("workspaceDir").and_then(Value::as_str).filter(|d| !d.is_empty()).map(PathBuf::from);
            let thread = m.get("threadId").and_then(Value::as_str).filter(|t| !t.is_empty());
            let mut moved = None;
            if kind == "harnessAccountAction" {
                moved = hub.act(&m)?;
            } else if m.get("refresh").and_then(Value::as_bool).unwrap_or(false) {
                hub.refresh(m.get("providerId").and_then(Value::as_str));
            }
            let mut view = hub.view(workspace.as_deref(), thread);
            if let (Some(moved), Some(view)) = (moved, view.as_object_mut()) {
                view.insert("moved".into(), moved);
            }
            Ok(view)
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// Settings > Outside agents (out1, clipath1): the approved agents and
    /// `slatectl` on the PATH, read and written off the runtime's threads.
    pub(super) async fn outside_tools(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = std::path::PathBuf::from(&self.config.data_root);
        if kind == "outsideAgentAction" && m.get("action").and_then(Value::as_str) == Some("stopStarted") {
            let done = self.stop_started(m.get("agentId").and_then(Value::as_str).unwrap_or_default()).await;
            let st = self.state.locked();
            let reply = match done {
                Ok(v) => with_id(msg(v), &rid),
                Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e),
            };
            self.reply(&st, cid, reply);
            return;
        }
        let (kind, m) = (kind.to_string(), m.clone());
        let done = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            match kind.as_str() {
                "outsideAgents" => Ok(crate::outside_agents::read(&root)),
                "outsideAgentAction" => crate::outside_agents::act(&root, &m),
                "cliPath" => Ok(crate::cli_path::read(&root)),
                _ => {
                    let action = m.get("action").and_then(Value::as_str).unwrap_or_default();
                    let replace = m.get("replaceForeign").and_then(Value::as_bool).unwrap_or(false);
                    crate::cli_path::act(&root, action, replace)
                }
            }
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// Settings > Outside agents' Stop all: every running thread agent
    /// [agent_id] started has its turn stopped, as the operator's Stop does.
    /// A thread whose chat is not running has nothing to stop. Replies the
    /// page as outsideAgents.
    async fn stop_started(self: &Arc<Self>, agent_id: &str) -> Result<Value, String> {
        let root = std::path::PathBuf::from(&self.config.data_root);
        let (r, id) = (root.clone(), agent_id.to_string());
        let running: Vec<crate::outside_agents::Started> = tokio::task::spawn_blocking(move || {
            crate::outside_agents::guardrails(&r, &id).started.into_iter().filter(crate::outside_agents::Started::running).collect()
        })
        .await
        .map_err(|e| e.to_string())?;
        if !running.is_empty() {
            let (client, _events) = crate::async_client::AsyncClient::connect(&self.config.data_root)
                .await
                .ok_or("The engine could not be reached to stop the threads.")?;
            // Stopped, or with no chat running to stop (idle, dormant, or from
            // before a restart), a thread frees the agent's running budget and
            // shows as stopped, until a new turn on it makes it count again.
            // One the engine did not answer for stays counted.
            let mut ids: Vec<String> = Vec::new();
            for s in &running {
                let reply = client.request_any("stopThread", json!({"workspaceDir": s.workspace_dir, "threadId": s.thread_id})).await;
                let stopped = reply.is_some_and(|r| match r.get("type").and_then(Value::as_str) {
                    Some("error") => r.get("code").and_then(Value::as_str) == Some(crate::wire::ERROR_CHAT_UNAVAILABLE),
                    _ => true,
                });
                if stopped {
                    ids.push(s.thread_id.clone());
                }
            }
            let (r, id) = (root.clone(), agent_id.to_string());
            tokio::task::spawn_blocking(move || crate::outside_agents::mark_stopped(&r, &id, &ids)).await.map_err(|e| e.to_string())??;
        }
        tokio::task::spawn_blocking(move || crate::outside_agents::read(&root)).await.map_err(|e| e.to_string())
    }
}
