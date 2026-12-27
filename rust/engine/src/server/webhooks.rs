//! Webhook triggers (thook1) on the running engine: the listener that is up
//! only while a webhook automation could run, what a delivery that proves its
//! secret does (queued on the bot's Home, for the automations tick to start),
//! and the two requests its dialog makes. `crate::webhooks` holds the checks.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;
use crate::team_automations::{self as auto, HomeState, Hook, Taken};
use crate::webhooks::{self as hooks, Reply, Store};

/// The listener, as [Engine::sync_webhooks] last left it.
#[derive(Default)]
pub(super) struct Listening {
    on: Option<(u16, tokio::task::JoinHandle<()>)>,
    /// Another program has the port.
    taken: bool,
}

impl Listening {
    fn port(&self) -> Option<u16> {
        self.on.as_ref().map(|(port, _)| *port)
    }

    fn stop(&mut self) {
        if let Some((_, task)) = self.on.take() {
            task.abort();
        }
        self.taken = false;
    }
}

impl Drop for Listening {
    fn drop(&mut self) {
        self.stop();
    }
}

/// The automation [id] of teammate [teammate] when it is a webhook's.
fn webhook_automation(ws: &Path, teammate: &str, id: &str) -> Option<auto::Automation> {
    let record = crate::team_store::record(ws, teammate).ok()?;
    auto::of_record(&record).into_iter().find(|a| a.id == id && a.is_webhook())
}

impl Engine {
    /// Brings the listener in step with the automations: up while an unpaused
    /// webhook automation with a secret is in a space automations run in, down
    /// otherwise. A trigger whose automation is gone is forgotten.
    pub(super) async fn sync_webhooks(self: &Arc<Self>) {
        let mut listening = self.webhooks.lock().await;
        let eng = self.clone();
        let port = tokio::task::spawn_blocking(move || eng.webhook_port()).await.unwrap_or_default();
        if listening.on.as_ref().is_some_and(|(_, task)| task.is_finished()) || (port.is_some() && listening.port() != port) {
            listening.stop();
        }
        let Some(port) = port else { return listening.stop() };
        if listening.port() == Some(port) {
            return;
        }
        let eng = Arc::downgrade(self);
        let rates: Arc<Mutex<HashMap<String, hooks::Rate>>> = Arc::default();
        let handler: hooks::Handler = Arc::new(move |req| {
            let (eng, rates) = (eng.upgrade(), rates.clone());
            Box::pin(async move {
                let Some(eng) = eng else { return hooks::UNAVAILABLE };
                tokio::task::spawn_blocking(move || eng.take_delivery(&req, &rates)).await.unwrap_or(hooks::UNAVAILABLE)
            })
        });
        match hooks::listen(port, handler).await {
            Ok(task) => {
                log(format!("webhooks: listening on 127.0.0.1:{port}"));
                listening.on = Some((port, task));
                listening.taken = false;
            }
            Err(e) => {
                if !listening.taken {
                    log(format!("webhooks: port {port} is not free: {e}"));
                }
                listening.taken = true;
            }
        }
    }

    /// The port to listen on, or None when nothing could be started by one.
    fn webhook_port(&self) -> Option<u16> {
        let root = PathBuf::from(&self.config.data_root);
        let store = Store::read(&root).map_err(|why| log(format!("webhooks: {why}"))).ok()?;
        if store.triggers.is_empty() {
            return None;
        }
        let swept = hooks::sweep(&root, |t| {
            // Only a team that reads says an automation is gone.
            let ws = Path::new(&t.workspace);
            crate::team_store::records(ws).is_err() || webhook_automation(ws, &t.teammate, &t.automation).is_some()
        });
        if let Err(why) = swept {
            log(format!("webhooks: {why}"));
        }
        if !self.runs_automations() {
            return None;
        }
        let open = self.webhook_spaces();
        let wanted = store.triggers.iter().any(|t| {
            open.contains(&t.workspace) && webhook_automation(Path::new(&t.workspace), &t.teammate, &t.automation).is_some_and(|a| !a.paused)
        });
        store.port.filter(|_| wanted)
    }

    /// The folders of the workspaces automations run in, as triggers name them.
    fn webhook_spaces(&self) -> Vec<String> {
        let root = PathBuf::from(&self.config.data_root);
        let known = |given: &String| threads::known_workspace(&root, given).ok();
        self.automation_spaces().iter().filter_map(known).map(|ws| ws.to_string_lossy().into_owned()).collect()
    }

    /// One request that passed the checks needing no secret. Until it proves
    /// one, it is told nothing but [hooks::REFUSED].
    fn take_delivery(&self, req: &hooks::Request, rates: &Mutex<HashMap<String, hooks::Rate>>) -> Reply {
        let root = PathBuf::from(&self.config.data_root);
        let store = Store::read(&root).unwrap_or_default();
        let (found, proved) = hooks::authorize(&store, req);
        let now = auto::now_ms();
        let Some(t) = found else { return hooks::REFUSED };
        let ws = PathBuf::from(&t.workspace);
        let note = {
            let (ws, t, event) = (ws.clone(), t.clone(), req.event());
            move |outcome: &str| {
                let entry = hooks::log_entry(outcome, event.as_deref(), now);
                if let Err(why) = auto::update(&ws, &t.teammate, |s| s.note_delivery(&t.automation, entry)) {
                    log(format!("webhook for {}: {why}", t.teammate));
                }
            }
        };
        if !proved {
            // Written behind the answer, which so takes no longer than an unknown trigger's.
            std::thread::spawn(move || {
                if webhook_automation(Path::new(&t.workspace), &t.teammate, &t.automation).is_some() {
                    note("badSecret");
                }
            });
            return hooks::REFUSED;
        }
        let Some(a) = webhook_automation(&ws, &t.teammate, &t.automation) else { return hooks::REFUSED };
        if a.paused || !self.runs_automations() || !self.webhook_spaces().contains(&t.workspace) {
            return hooks::UNAVAILABLE;
        }
        if !rates.locked().entry(t.id.clone()).or_default().take(hooks::PER_TRIGGER, std::time::Instant::now()) {
            note("tooMany");
            return hooks::TOO_MANY;
        }
        let hook = Hook { automation: &a.id, event: req.event(), body: &String::from_utf8_lossy(&req.body), delivery: req.delivery(), at_ms: now };
        match auto::update(&ws, &t.teammate, |s| s.queue_hook(hook)) {
            Ok(Taken::Queued) => {
                self.automations_wake.notify_one();
                hooks::QUEUED
            }
            Ok(Taken::Duplicate) => hooks::DUPLICATE,
            Ok(Taken::Full) => hooks::TOO_MANY,
            Err(why) => {
                log(format!("webhook for {}: {why}", t.teammate));
                hooks::UNAVAILABLE
            }
        }
    }

    /// teammateWebhook and replaceWebhookSecret (thook1).
    pub(super) async fn webhook_request(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = self.webhook_answer(kind == "replaceWebhookSecret", m).await;
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    async fn webhook_answer(self: &Arc<Self>, replace: bool, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let (_, ws) = self.team_workspace(m).await?;
        let said = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (teammate, automation) = (said("teammateId"), said("automationId"));
        let root = PathBuf::from(&self.config.data_root);
        let bad = |why: String| (ERROR_BAD_REQUEST, why);
        let (w, t, a) = (ws.clone(), teammate.clone(), automation.clone());
        let found = tokio::task::spawn_blocking(move || crate::team_store::record(&w, &t).map(|_| webhook_automation(&w, &t, &a)));
        let found = found.await.map_err(|e| bad(e.to_string()))??;
        let paused = found.ok_or_else(|| bad(format!("{automation} is no webhook automation")))?.paused;
        let space = ws.to_string_lossy().into_owned();
        let secret = if replace {
            let ours = self.webhooks.lock().await.port().is_some();
            let (r, s, t, a) = (root.clone(), space.clone(), teammate.clone(), automation.clone());
            let made = tokio::task::spawn_blocking(move || hooks::new_secret_for(&r, &s, &t, &a, ours));
            Some(made.await.map_err(|e| bad(e.to_string()))?.map_err(bad)?.1)
        } else {
            None
        };
        self.sync_webhooks().await;
        let (listening, taken) = {
            let now = self.webhooks.lock().await;
            (now.port().is_some(), now.taken)
        };
        let eng = self.clone();
        let read = tokio::task::spawn_blocking(move || {
            let store = Store::read(&root)?;
            let trigger = store.of(&space, &teammate, &automation);
            let state = HomeState::read(&ws, &teammate);
            let mut out = json!({
                "type": "teammateWebhook",
                "automationId": automation,
                "state": match trigger {
                    None => "noSecret",
                    Some(_) if paused => "paused",
                    Some(_) if taken => "portTaken",
                    Some(_) if listening && eng.webhook_spaces().contains(&space) => "listening",
                    Some(_) => "off",
                },
                "deliveries": state.deliveries(&automation),
            });
            if let Some(address) = trigger.and_then(|t| store.address(t)) {
                out["address"] = json!(address);
            }
            Ok::<_, String>(out)
        });
        let mut out = read.await.map_err(|e| bad(e.to_string()))?.map_err(bad)?;
        if let Some(secret) = secret {
            out["secret"] = json!(secret);
        }
        Ok(out)
    }
}
