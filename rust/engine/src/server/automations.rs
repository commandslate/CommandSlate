//! Runs teammates' automations (`team_automations`) while an app window is
//! open: a tick every half minute reads each open workspace's team, starts
//! what is due as a turn in the teammate's own chat, and settles the runs it
//! started once their reply is in. A teammate at work, or waiting on the
//! operator, is left to the next tick. The same tick tells subscribed mods
//! what changed in the threads (`mod_events`), and a mod's trigger
//! (`teammateTrigger`) runs as a run of its own. It also starts the round
//! over threads whose pull requests are watched (`pr_watch`).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::async_client::AsyncClient;
use crate::mod_events;
use crate::team_automations::{self as auto, Fire, HomeState, Look, SeenThread};

const TICK: Duration = Duration::from_secs(30);

/// How long a run just started has to show as working before it is settled.
const SETTLE_GRACE_MS: i64 = 20_000;

/// The most of a run's reply its Home keeps.
const RESULT_CHARS: usize = 600;

/// An automation to start: where, for whom, and why.
pub(super) struct DueRun {
    given: String,
    ws: PathBuf,
    teammate: String,
    pub(super) fire: Fire,
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn mtime_ms(path: &str) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    Some(chrono::DateTime::<chrono::Utc>::from(modified).timestamp_millis())
}

/// [record]'s checks rolled up, and the names of those failing: the branches
/// due a read are read now (`ci::take_due` paces it), the rest as kept.
fn thread_checks(record: &Value, configured: Option<crate::ship::Host>, now: i64) -> (Option<&'static str>, Vec<String>) {
    let targets = auto::thread_ci_targets(record);
    crate::ci::read_due(&crate::ci::take_due(&targets, false, now), configured);
    let readings: Vec<crate::ci::Reading> = targets.iter().filter_map(crate::ci::kept).collect();
    let checks: Vec<&crate::ci::Check> = readings.iter().flat_map(|r| r.checks.iter()).collect();
    let failing = checks.iter().filter(|c| c.failure()).map(|c| c.name.clone()).collect();
    (crate::ci::roll_up(checks.iter().copied()).map(|s| s.wire()), failing)
}

/// Each open workspace's threads as the last tick saw them, for the mods.
static MOD_SEEN: std::sync::LazyLock<std::sync::Mutex<HashMap<String, mod_events::Seen>>> = std::sync::LazyLock::new(Default::default);

impl Engine {
    /// Tells the mods that subscribe what changed in the workspaces [open]
    /// since the last tick; the checks are the kept readings, never read here.
    pub(super) fn tell_mods(&self, open: &[String]) {
        let root = PathBuf::from(&self.config.data_root);
        if mod_events::TOLD.iter().all(|h| crate::plugin_hooks::subscribers(&root, h).is_empty()) {
            // Forgotten while nobody listens, so a mod switched on later hears only what changes after.
            MOD_SEEN.lock().unwrap_or_else(|e| e.into_inner()).clear();
            return;
        }
        for given in open {
            let Ok(ws) = threads::known_workspace(&root, given) else { continue };
            let records = threads::read_threads(&ws).unwrap_or_default();
            let now: Vec<mod_events::Now<'_>> = records
                .iter()
                .map(|r| {
                    let readings: Vec<crate::ci::Reading> = auto::thread_ci_targets(r).iter().filter_map(crate::ci::kept).collect();
                    let checks: Vec<&crate::ci::Check> = readings.iter().flat_map(|x| x.checks.iter()).collect();
                    let failing = checks.iter().filter(|c| c.failure()).map(|c| c.name.clone()).collect();
                    let passing = checks.iter().map(|c| c.name.clone()).collect();
                    let check = crate::ci::roll_up(checks.iter().copied()).map(|s| s.wire());
                    mod_events::Now { mark: mod_events::mark_of(r, check), record: r, failing, passing }
                })
                .collect();
            let told = {
                let mut seen = MOD_SEEN.lock().unwrap_or_else(|e| e.into_inner());
                mod_events::changes(seen.entry(given.clone()).or_default(), &now)
            };
            for (hook, payload) in told {
                crate::plugin_hooks::tell(&root, hook, &payload, given);
            }
        }
    }

    /// Starts the tick; it ends with the engine.
    pub(super) fn run_automations(self: &Arc<Self>) {
        let eng = self.clone();
        tokio::spawn(async move {
            let mut done = eng.done.subscribe();
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(TICK) => {}
                    _ = done.changed() => {}
                }
                if *done.borrow() {
                    break;
                }
                eng.automations_tick().await;
            }
        });
    }

    async fn automations_tick(self: &Arc<Self>) {
        // Only while a window hosts the workspace: closed, nothing runs.
        let open = self.outside_open();
        if open.is_empty() {
            return;
        }
        self.watch_requests(open.clone());
        let eng = self.clone();
        let told = open.clone();
        tokio::task::spawn_blocking(move || eng.tell_mods(&told));
        let eng = self.clone();
        let asked = open.clone();
        let due = tokio::task::spawn_blocking(move || eng.automations_due(&open)).await.unwrap_or_default();
        // After due runs are settled, so an answer queued just now goes out on this tick.
        self.deliver_asks(&asked).await;
        if due.is_empty() {
            return;
        }
        let Some((client, _events)) = AsyncClient::connect(&self.config.data_root).await else {
            return;
        };
        for run in due {
            if let Err(why) = self.start_automation(&client, run).await {
                log(format!("automation not started: {why}"));
            }
        }
    }

    /// Whether teammate [id] can take a turn now: not at work, and nothing
    /// of its waits on the operator.
    pub(super) fn mate_free(&self, ws: &Path, id: &str) -> bool {
        self.mate_now(ws, id).is_ok_and(|now| !now.working && now.approvals.is_empty())
    }

    /// What is due in the workspaces [open], at most one a teammate; what is
    /// seen but not run is kept as it is planned.
    pub(super) fn automations_due(&self, open: &[String]) -> Vec<DueRun> {
        let root = PathBuf::from(&self.config.data_root);
        let now = now_ms();
        let mut out = Vec::new();
        for given in open {
            let Ok(ws) = threads::known_workspace(&root, given) else { continue };
            let records = crate::team_store::records(&ws).unwrap_or_default();
            let mut thread_records: Option<Vec<Value>> = None;
            for record in records.iter().filter_map(Value::as_object) {
                let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
                let state = HomeState::read(&ws, id);
                self.settle_automation_runs(&ws, id, &state, now);
                let list = auto::of_record(record);
                if list.is_empty() && state.0.get("automations").is_none() {
                    continue;
                }
                let base = record
                    .get("folders")
                    .and_then(Value::as_array)
                    .and_then(|f| f.first())
                    .and_then(Value::as_str)
                    .map(PathBuf::from)
                    .unwrap_or_else(|| ws.clone());
                let all = thread_records.get_or_insert_with(|| threads::read_threads(&ws).unwrap_or_default());
                let mine = record.get("threads").and_then(Value::as_array).cloned().unwrap_or_default();
                let wants_checks = list.iter().any(|a| matches!(&a.when, auto::When::Event { on, .. } if on == "check.failed"));
                let configured = wants_checks.then(|| crate::ci::configured_host(&ws)).flatten();
                let seen = mine
                    .iter()
                    .filter_map(|t| {
                        let tid = t.get("threadId").and_then(Value::as_str)?;
                        let r = all.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(tid))?;
                        let title = t.get("title").and_then(Value::as_str).unwrap_or(tid).to_string();
                        let mut seen = SeenThread { id: tid.to_string(), title, status: auto::thread_event_status(r), ..Default::default() };
                        if wants_checks {
                            (seen.checks, seen.failing) = thread_checks(r, configured, now);
                        }
                        Some(seen)
                    })
                    .collect();
                let mut look = Look { now_ms: now, threads: seen, ..Default::default() };
                for a in &list {
                    if let auto::When::Event { on, filter } = &a.when {
                        if on == "file.changed" {
                            if let Some(path) = auto::watched_path(filter, &base) {
                                let m = mtime_ms(&path);
                                look.files.insert(path, m);
                            }
                        }
                    }
                }
                let (fires, quiet) = auto::plan(&list, &state, &look, &base);
                let ids: Vec<&str> = list.iter().map(|a| a.id.as_str()).collect();
                if !quiet.is_empty()
                    || state.0.get("automations").and_then(Value::as_object).is_some_and(|m| m.keys().any(|k| !ids.contains(&k.as_str())))
                {
                    let kept = auto::update(&ws, id, |s| {
                        for (aid, progress) in quiet {
                            s.set_progress(&aid, progress);
                        }
                        s.keep_only(&ids);
                    });
                    if let Err(why) = kept {
                        log(format!("automations of {id}: {why}"));
                    }
                }
                // One a tick: the next waits until this one's turn is over.
                if let Some(fire) = fires.into_iter().next() {
                    if self.mate_free(&ws, id) {
                        out.push(DueRun { given: given.clone(), ws: ws.clone(), teammate: id.to_string(), fire });
                    }
                }
            }
        }
        out
    }

    /// Settles teammate [id]'s running runs whose turn is over: done with
    /// its reply, or failed with its error.
    fn settle_automation_runs(&self, ws: &Path, id: &str, state: &HomeState, now: i64) {
        let settling: Vec<Value> = state
            .runs()
            .into_iter()
            .filter(|r| r.get("status").and_then(Value::as_str) == Some("running"))
            .filter(|r| now - r.get("startedMs").and_then(Value::as_i64).unwrap_or(0) > SETTLE_GRACE_MS)
            .collect();
        let running: Vec<String> = settling.iter().filter_map(|r| r.get("id").and_then(Value::as_str).map(String::from)).collect();
        if running.is_empty() {
            return;
        }
        let Ok(mate) = self.mate_now(ws, id) else { return };
        if mate.working || !mate.answered() {
            return;
        }
        let (status, result) = match &mate.errored {
            Some(why) => ("failed", why.clone()),
            None => ("done", mate.turn_reply()),
        };
        // A teammate's ask gets the whole reply back; the Home keeps the start of it.
        super::teammate_asks::queue_answers(ws, id, &settling, &result, status == "failed");
        let result: String = result.trim().chars().take(RESULT_CHARS).collect();
        let settled = auto::update(ws, id, |s| {
            for run_id in &running {
                s.settle_run(run_id, |r| {
                    r.insert("status".into(), json!(status));
                    r.insert("endedMs".into(), json!(now));
                    r.insert("result".into(), json!(result));
                });
            }
        });
        if let Err(why) = settled {
            log(format!("automation runs of {id}: {why}"));
        }
    }

    /// teammateHome, setTeammateAutomation and runTeammateAutomation
    /// (tauto1): each replies with the teammate's Home as it is after.
    pub(super) async fn home_request(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = if kind == "teammateTrigger" { self.trigger_answer(m).await } else { self.home_answer(kind, m).await };
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    /// teammateTrigger: a mod's ask for a turn, run when its source may ask
    /// and kept on the Home as refused when not.
    async fn trigger_answer(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let (given, ws) = self.team_workspace(m).await?;
        let said = |k: &str| m.get(k).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
        let (teammate, source, event, text) = (said("teammateId"), said("source"), said("event"), said("text"));
        if teammate.is_empty() || source.is_empty() || text.is_empty() {
            return Err((ERROR_BAD_REQUEST, "teammateId, source and text are needed".into()));
        }
        let root = PathBuf::from(&self.config.data_root);
        if !crate::plugin_hooks::subscribed(&root, &source, crate::plugin_hooks::BOT_TRIGGER) {
            return Err((ERROR_BAD_REQUEST, format!("{source} is no mod that is on and lists bot.trigger in contributes.hooks")));
        }
        let (eng, w, t) = (self.clone(), ws.clone(), teammate.clone());
        let fire = tokio::task::spawn_blocking(move || -> Result<Option<Fire>, (&'static str, String)> {
            let record = crate::team_store::record(&w, &t).map_err(|_| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {t}")))?;
            if !auto::may_trigger(&record, &source) {
                let kept: String = text.chars().take(auto::TRIGGER_TEXT_CHARS).collect();
                let refused = json!({"id": auto::fresh_id("ref"), "source": source, "event": event, "text": kept, "atMs": now_ms()});
                auto::update(&w, &t, |s| s.push_refused(refused)).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                log(format!("trigger from {source} for {t}: refused"));
                return Ok(None);
            }
            if !eng.mate_free(&w, &t) {
                return Err((
                    ERROR_TEAMMATE_BUSY,
                    format!("{} is busy. Ask again once its turn is over.", record.get("name").and_then(Value::as_str).unwrap_or(&t)),
                ));
            }
            Ok(Some(auto::trigger_fire(&record, &HomeState::read(&w, &t), &source, &event, &text)))
        })
        .await
        .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??;
        let Some(fire) = fire else {
            return Ok(json!({"type": "teammateTriggered", "status": "refused"}));
        };
        let (client, _events) =
            AsyncClient::connect(&self.config.data_root).await.ok_or((ERROR_BAD_REQUEST, "The engine could not be reached.".to_string()))?;
        let run_id = self.start_automation(&client, DueRun { given, ws, teammate, fire }).await.map_err(|e| (ERROR_BAD_REQUEST, e))?;
        Ok(json!({"type": "teammateTriggered", "status": "started", "runId": run_id}))
    }

    async fn home_answer(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let (given, ws) = self.team_workspace(m).await?;
        let teammate = m
            .get("teammateId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or((ERROR_BAD_REQUEST, "teammateId is missing".to_string()))?
            .to_string();
        let automation = m.get("automationId").and_then(Value::as_str).unwrap_or_default().to_string();
        let (eng, w, t, a, kind_owned, paused) =
            (self.clone(), ws.clone(), teammate.clone(), automation.clone(), kind.to_string(), m.get("paused").and_then(Value::as_bool));
        let refused_id = m.get("refusedId").and_then(Value::as_str).unwrap_or_default().to_string();
        let allow = m.get("allow").and_then(Value::as_bool) == Some(true);
        let due = tokio::task::spawn_blocking(move || -> Result<Option<Fire>, (&'static str, String)> {
            let record = crate::team_store::record(&w, &t)?;
            match kind_owned.as_str() {
                "setTeammateAutomation" => {
                    let paused = paused.ok_or((ERROR_BAD_REQUEST, "paused is missing".to_string()))?;
                    auto::set_paused(&w, &t, &a, paused).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                    Ok(None)
                }
                "runTeammateAutomation" => {
                    let found = auto::of_record(&record).into_iter().find(|x| x.id == a).ok_or((ERROR_BAD_REQUEST, format!("no automation {a}")))?;
                    if !eng.mate_free(&w, &t) {
                        return Err((
                            ERROR_TEAMMATE_BUSY,
                            format!("{} is busy. Run it again once its turn is over.", record.get("name").and_then(Value::as_str).unwrap_or(&t)),
                        ));
                    }
                    // Run now leaves the schedule where it was.
                    let progress = HomeState::read(&w, &t).progress(&a);
                    Ok(Some(Fire {
                        automation: found,
                        trigger: "run now".into(),
                        detail: String::new(),
                        slot_ms: None,
                        late: false,
                        skipped: 0,
                        progress,
                    }))
                }
                "answerRefusedTrigger" => {
                    let state = HomeState::read(&w, &t);
                    let item = state.refused().into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(refused_id.as_str()));
                    let item = item.ok_or((ERROR_BAD_REQUEST, format!("no refused trigger {refused_id}")))?;
                    let said = |k: &str| item.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
                    let fire = if allow {
                        // A busy teammate keeps it, for the operator to allow again.
                        if !eng.mate_free(&w, &t) {
                            return Err((
                                ERROR_TEAMMATE_BUSY,
                                format!(
                                    "{} is busy. Allow it again once its turn is over.",
                                    record.get("name").and_then(Value::as_str).unwrap_or(&t)
                                ),
                            ));
                        }
                        let source = said("source");
                        let mut sources: Vec<Value> = record.get("triggerSources").and_then(Value::as_array).cloned().unwrap_or_default();
                        sources.push(json!(source));
                        let mut values = Map::new();
                        values.insert("triggerSources".into(), Value::Array(sources));
                        crate::team_store::upsert(&w, Some(&t), &values)?;
                        let record = crate::team_store::record(&w, &t)?;
                        Some(auto::trigger_fire(&record, &state, &source, &said("event"), &said("text")))
                    } else {
                        None
                    };
                    auto::update(&w, &t, |s| s.drop_refused(&refused_id)).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                    Ok(fire)
                }
                _ => Ok(None),
            }
        })
        .await
        .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))??;
        if let Some(fire) = due {
            let (client, _events) =
                AsyncClient::connect(&self.config.data_root).await.ok_or((ERROR_BAD_REQUEST, "The engine could not be reached.".to_string()))?;
            self.start_automation(&client, DueRun { given, ws: ws.clone(), teammate: teammate.clone(), fire })
                .await
                .map_err(|e| (ERROR_BAD_REQUEST, e))?;
        }
        tokio::task::spawn_blocking(move || {
            let record = crate::team_store::record(&ws, &teammate)?;
            let threads = threads::read_threads(&ws).unwrap_or_default();
            Ok(auto::home_json(&record, &HomeState::read(&ws, &teammate), &threads, now_ms()))
        })
        .await
        .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?
    }

    /// Sends [run]'s turn and keeps it on the teammate's Home. A refused
    /// turn is kept as a failed run, and its slot counts as run.
    pub(super) async fn start_automation(self: &Arc<Self>, client: &AsyncClient, run: DueRun) -> Result<String, String> {
        let DueRun { given, ws, teammate, fire } = run;
        let a = &fire.automation;
        let text = auto::turn_text(&a.name, &fire.trigger, &a.prompt, &fire.detail, fire.late);
        let reply = client.request_any("teammateTurn", json!({"workspaceDir": given, "teammateId": teammate, "text": text})).await;
        let refused = match &reply {
            Some(r) if r.get("type").and_then(Value::as_str) != Some("error") => None,
            Some(r) => Some(r.get("message").and_then(Value::as_str).unwrap_or("refused").to_string()),
            None => Some("The engine did not answer.".to_string()),
        };
        let run_id = auto::fresh_id("run");
        let mut entry = json!({
            "id": run_id,
            "automationId": a.id,
            "name": a.name,
            "trigger": fire.trigger,
            "startedMs": now_ms(),
            "status": if refused.is_some() { "failed" } else { "running" },
            "late": fire.late,
        });
        if let Some(slot) = fire.slot_ms {
            entry["slotMs"] = json!(slot);
        }
        if fire.skipped > 0 {
            entry["skipped"] = json!(fire.skipped);
        }
        if let Some(why) = &refused {
            entry["result"] = json!(why);
        }
        let (aid, progress, who) = (a.id.clone(), fire.progress.clone(), teammate.clone());
        tokio::task::spawn_blocking(move || {
            auto::update(&ws, &who, |s| {
                s.push_run(entry);
                s.set_progress(&aid, progress);
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        log(format!("automation {} of {teammate}: {}", a.id, refused.as_deref().unwrap_or("started")));
        match refused {
            Some(why) => Err(why),
            None => Ok(run_id),
        }
    }
}
