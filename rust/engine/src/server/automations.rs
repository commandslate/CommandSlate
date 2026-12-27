//! Runs teammates' automations (`team_automations`), app window or not: a
//! tick every half minute reads the team of each workspace open in the app
//! (or that was when its last window closed), starts what is due as a turn in
//! the teammate's own chat, and settles the runs it started once their reply
//! is in. A teammate at work, or waiting on the operator, is left to the next
//! tick. An engine with an automation to wait for does not idle out
//! ([Engine::automations_waiting]), and only the one holding the data root's
//! automations lock runs any.
//!
//! While a window is open the same tick tells subscribed mods what changed in
//! the threads (`mod_events`) and starts the round over threads whose pull
//! requests are watched (`pr_watch`). A mod's trigger (`teammateTrigger`) runs
//! as a run of its own.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::async_client::AsyncClient;
use crate::mod_events;
use crate::team_automations::{self as auto, now_ms, Fire, HomeState, Look, SeenThread};

const TICK: Duration = Duration::from_secs(30);

/// How long a run just started has to show as working before it is settled.
const SETTLE_GRACE_MS: i64 = 20_000;

/// The most of a run's reply its Home keeps.
const RESULT_CHARS: usize = 600;

/// The lock one engine per data root holds while it runs automations.
const LOCK_FILE: &str = "automations.lock";

/// The workspaces last open in the app's window, for when none is.
const SPACES_FILE: &str = "automation-spaces.json";

/// What a run cut short says on the Home.
const NEVER_STARTED: &str = "CommandSlate stopped before this run began.";
const INTERRUPTED: &str = "The run was interrupted before it replied: CommandSlate, its agent or the computer stopped.";

/// An automation to start: where, for whom, and why.
pub(super) struct DueRun {
    given: String,
    ws: PathBuf,
    teammate: String,
    pub(super) fire: Fire,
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
            eng.sync_webhooks().await;
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(TICK) => {}
                    // A webhook came in, or an automation changed.
                    _ = eng.automations_wake.notified() => {}
                    _ = done.changed() => {}
                }
                if *done.borrow() {
                    break;
                }
                eng.sync_webhooks().await;
                eng.automations_tick().await;
            }
        });
    }

    /// Keeps [open], the workspaces a window has open, for when it closes.
    pub(super) fn keep_automation_spaces(&self, open: &[String]) {
        let file = Path::new(&self.config.data_root).join(SPACES_FILE);
        let body = json!(open).to_string();
        if std::fs::read_to_string(&file).is_ok_and(|old| old == body) {
            return;
        }
        if let Err((_, why)) = crate::workspaces::write_file(&file, &body) {
            log(format!("the open workspaces were not kept: {why}"));
        }
    }

    /// The workspaces automations run in: those open in the app, else those
    /// open when its last window closed. One the operator put away stays quiet.
    pub(super) fn automation_spaces(&self) -> Vec<String> {
        let open = self.outside_open();
        if !open.is_empty() {
            return open;
        }
        let kept = std::fs::read_to_string(Path::new(&self.config.data_root).join(SPACES_FILE)).unwrap_or_default();
        serde_json::from_str(&kept).unwrap_or_default()
    }

    /// Whether this engine is the one that runs this data root's automations:
    /// it holds the lock file, which the system lets go when a process ends
    /// (or execs an upgrade, whose engine takes it again). One that is
    /// stopping hands it on.
    pub(super) fn runs_automations(&self) -> bool {
        let leaving = {
            let st = self.state.locked();
            st.draining || st.shut_down
        };
        let mut held = self.automations_lock.locked();
        if leaving {
            *held = None;
            return false;
        }
        if held.is_some() {
            return true;
        }
        let path = Path::new(&self.config.data_root).join(LOCK_FILE);
        let locked = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(&path).map_err(|e| e.to_string());
        match locked.and_then(|file| file.try_lock().map(|()| file).map_err(|e| e.to_string())) {
            Ok(file) => *held = Some(file),
            Err(why) => log(format!("automations are left to another engine: {why}")),
        }
        held.is_some()
    }

    /// Whether an automation waits for its time or its event, so this engine
    /// stays up with no window: never while agents are to stop with the app
    /// (`sessionDaemon` off).
    pub(super) fn automations_waiting(&self) -> bool {
        let root = PathBuf::from(&self.config.data_root);
        crate::settings::keeps_agents_running(&root)
            && self.runs_automations()
            && self.automation_spaces().iter().filter_map(|given| threads::known_workspace(&root, given).ok()).any(|ws| {
                let records = crate::team_store::records(&ws).unwrap_or_default();
                records.iter().filter_map(Value::as_object).any(|record| {
                    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
                    auto::of_record(record).iter().any(auto::Automation::waits) || HomeState::read(&ws, id).is_running(None)
                })
            })
    }

    async fn automations_tick(self: &Arc<Self>) {
        let windowed = self.outside_open();
        if !windowed.is_empty() {
            self.watch_requests(windowed.clone());
            let eng = self.clone();
            tokio::task::spawn_blocking(move || eng.tell_mods(&windowed));
        }
        let eng = self.clone();
        let open =
            tokio::task::spawn_blocking(move || if eng.runs_automations() { eng.automation_spaces() } else { Vec::new() }).await.unwrap_or_default();
        if open.is_empty() {
            return;
        }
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
                let (hook, dropped) = state.next_hook(&list);
                if !dropped.is_empty() {
                    let kept = auto::update(&ws, id, |s| dropped.iter().filter(|h| s.settle_hook(h, "dropped")).count());
                    if let Err(why) = kept {
                        log(format!("webhooks of {id}: {why}"));
                    }
                }
                // One a tick: the next waits until this one's turn is over.
                if let Some(fire) = fires.into_iter().next().or(hook) {
                    if self.mate_free(&ws, id) && !HomeState::read(&ws, id).is_running(None) {
                        out.push(DueRun { given: given.clone(), ws: ws.clone(), teammate: id.to_string(), fire });
                    }
                }
            }
        }
        out
    }

    /// Settles teammate [id]'s running runs whose turn is over: done with
    /// its reply, or failed with its error. One the engine or the computer
    /// stopped under is failed, so it never holds its schedule up.
    fn settle_automation_runs(&self, ws: &Path, id: &str, state: &HomeState, now: i64) {
        let age = |r: &Value| now - r.get("startedMs").and_then(Value::as_i64).unwrap_or(0);
        let (claimed, taken): (Vec<Value>, Vec<Value>) = state
            .runs()
            .into_iter()
            .filter(|r| r.get("status").and_then(Value::as_str) == Some("running"))
            .partition(|r| r.get("claimed").and_then(Value::as_bool) == Some(true));
        // Claimed and never sent: what the chat holds is another turn's.
        let lost: Vec<Value> = claimed.into_iter().filter(|r| age(r).abs() > auto::CLAIM_MS).collect();
        self.settle_runs(ws, id, &lost, "failed", NEVER_STARTED, now);
        let mut settling: Vec<Value> = taken.into_iter().filter(|r| age(r).abs() > SETTLE_GRACE_MS).collect();
        if settling.is_empty() {
            return;
        }
        let Ok(mate) = self.mate_now(ws, id) else { return };
        if mate.working {
            return;
        }
        if !mate.answered() {
            settling.retain(|r| age(r).abs() > auto::INTERRUPTED_MS);
            return self.settle_runs(ws, id, &settling, "failed", INTERRUPTED, now);
        }
        let (status, result) = match &mate.errored {
            Some(why) => ("failed", why.clone()),
            None => ("done", mate.turn_reply()),
        };
        self.settle_runs(ws, id, &settling, status, &result, now);
    }

    /// Keeps [settling], teammate [id]'s runs, as over with [result].
    fn settle_runs(&self, ws: &Path, id: &str, settling: &[Value], status: &str, result: &str, now: i64) {
        let running: Vec<String> = settling.iter().filter_map(|r| r.get("id").and_then(Value::as_str).map(String::from)).collect();
        if running.is_empty() {
            return;
        }
        // A teammate's ask gets the whole reply back; the Home keeps the start of it.
        super::teammate_asks::queue_answers(ws, id, settling, result, status == "failed");
        let result: String = result.trim().chars().take(RESULT_CHARS).collect();
        let settled = auto::update(ws, id, |s| {
            for run_id in &running {
                s.settle_run(run_id, |r| {
                    r.insert("status".into(), json!(status));
                    r.remove("claimed");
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
                    eng.automations_wake.notify_one();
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
                        hook: None,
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

    /// Sends [run]'s turn and keeps it on the teammate's Home. The run and
    /// its slot are claimed there first, so an engine stopped half way never
    /// starts it twice, and one automation never has two runs at once. A
    /// refused turn is kept as a failed run, and its slot counts as run.
    pub(super) async fn start_automation(self: &Arc<Self>, client: &AsyncClient, run: DueRun) -> Result<String, String> {
        let DueRun { given, ws, teammate, fire } = run;
        let a = &fire.automation;
        let text = auto::turn_text(&a.name, &fire.trigger, &a.prompt, &fire.detail, fire.late);
        let run_id = auto::fresh_id("run");
        let mut entry = json!({
            "id": run_id,
            "automationId": a.id,
            "name": a.name,
            "trigger": fire.trigger,
            "startedMs": now_ms(),
            "status": "running",
            "claimed": true,
            "late": fire.late,
        });
        if let Some(slot) = fire.slot_ms {
            entry["slotMs"] = json!(slot);
        }
        if fire.skipped > 0 {
            entry["skipped"] = json!(fire.skipped);
        }
        let (aid, progress, who, dir, hook) = (a.id.clone(), fire.progress.clone(), teammate.clone(), ws.clone(), fire.hook.clone());
        let claimed = tokio::task::spawn_blocking(move || {
            auto::update(&dir, &who, |s| {
                if s.is_running(Some(&aid)) || hook.is_some_and(|h| !s.settle_hook(&h, "started")) {
                    return false;
                }
                s.push_run(entry);
                s.set_progress(&aid, progress);
                true
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        if !claimed {
            return Err(format!("{} is still on its last run.", a.name));
        }
        let reply = client.request_any("teammateTurn", json!({"workspaceDir": given, "teammateId": teammate, "text": text})).await;
        let refused = match &reply {
            Some(r) if r.get("type").and_then(Value::as_str) != Some("error") => None,
            Some(r) => Some(r.get("message").and_then(Value::as_str).unwrap_or("refused").to_string()),
            None => Some("The engine did not answer.".to_string()),
        };
        let (rid, who, why) = (run_id.clone(), teammate.clone(), refused.clone());
        tokio::task::spawn_blocking(move || {
            auto::update(&ws, &who, |s| {
                s.settle_run(&rid, |r| {
                    r.remove("claimed");
                    r.insert("startedMs".into(), json!(now_ms()));
                    if let Some(why) = why {
                        r.insert("status".into(), json!("failed"));
                        r.insert("endedMs".into(), json!(now_ms()));
                        r.insert("result".into(), json!(why));
                    }
                })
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
