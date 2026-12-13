// How long a run lives (runlife1). A run the CLI or Run Tools started ends
// with its thread: merging (landing), archiving or deleting the thread stops
// every run of it and drops it from the lists. An agent's run also stops
// once it has sat idle for Settings > Terminal's minutes: no output, no
// typing and no use by its agent. The operator's own runs never time out.
// The run listing agents read carries each run's memory and the machine's,
// read through the resources sampler when asked, never polled.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::cli_serve::Run;
use super::*;

/// The idle watch's longest and shortest look between checks. The longest
/// is also how soon a limit switched on is noticed; tests notice in a second.
const MAX_TICK: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 30 });
const MIN_TICK: Duration = Duration::from_millis(50);

/// A quiet run that wakes after this long is announced, so its row's
/// "stops in" hint is read again.
const STALE_HINT_MS: i64 = 60_000;

impl Engine {
    /// Ends every run of [thread_ids] on [workspace]: a live one stopped,
    /// then each closed and dropped from the runs, so none is left alive or
    /// listed. The one teardown thread merge, archive and delete share.
    /// Answers how many it ended.
    pub(super) async fn end_thread_runs(self: &Arc<Self>, workspace: &Path, thread_ids: &[String]) -> usize {
        // Their agents' watches go too (watch1): a monitor left running is a hidden process.
        let (eng, ws, ids) = (self.clone(), workspace.to_path_buf(), thread_ids.to_vec());
        let _ = tokio::task::spawn_blocking(move || {
            for id in &ids {
                let Ok(target) = threads::resolve_chat(&ws, id) else { continue };
                let stopped = eng.stop_watches(&target);
                if stopped > 0 {
                    log(format!("stopped {stopped} watches with thread {id}"));
                }
            }
        })
        .await;
        let at = workspace.to_string_lossy();
        // Never under the state's lock: `start_run` takes the two the other way.
        let ending: Vec<Run> = self
            .cli_runs
            .locked()
            .iter()
            .filter(|r| !r.origin.thread_id.is_empty() && thread_ids.contains(&r.origin.thread_id))
            .filter(|r| threads::same_path(&r.origin.workspace.to_string_lossy(), &at))
            .cloned()
            .collect();
        if ending.is_empty() {
            return 0;
        }
        let sids: Vec<String> = ending.iter().map(|r| r.sid.clone()).collect();
        self.stop_sessions(&sids).await;
        let mut st = self.state.locked();
        let mut gone: HashSet<String> = HashSet::new();
        for run in &ending {
            if st.sessions.get(&run.sid).is_some_and(Session::running) {
                log(format!("run {} outlived its thread's end: it would not stop", run.sid));
                continue;
            }
            self.forget(&mut st, &run.sid);
            gone.insert(run.sid.clone());
        }
        self.cli_runs.locked().retain(|r| !gone.contains(&r.sid));
        for run in ending.iter().filter(|r| gone.contains(&r.sid)) {
            log(format!("ended run {} with thread {}", run.sid, run.origin.thread_id));
            self.announce_runs(&st, run);
        }
        self.arm_idle(&mut st);
        gone.len()
    }

    /// Stops every session of [sids] with its process tree, all at once
    /// (each kill waits on its own process), returning once each has exited
    /// or its bounded wait ran out. A thread's end and a worktree's build
    /// clear share it.
    pub(super) async fn stop_sessions(self: &Arc<Self>, sids: &[String]) {
        let kills: Vec<_> = sids
            .iter()
            .map(|sid| {
                let (eng, sid) = (self.clone(), sid.clone());
                tokio::spawn(async move { eng.terminate(&sid).await })
            })
            .collect();
        for kill in kills {
            let _ = kill.await;
        }
    }

    /// Closes [run], which has ended: its output kept for `run logs`, its
    /// session forgotten. `slatectl run dismiss`, Run Tools' dismiss and the
    /// idle stop share it.
    pub(super) fn dismiss_run(self: &Arc<Self>, run: &Run) {
        let kept = self.run_output(run, 2000).unwrap_or_default();
        if let Some(r) = self.cli_runs.locked().iter_mut().find(|r| r.sid == run.sid) {
            r.closed_output = Some(kept);
        }
        let mut st = self.state.locked();
        self.forget(&mut st, &run.sid);
        self.announce_runs(&st, run);
        self.arm_idle(&mut st);
    }

    /// The agent used run [sid] (logs, url, reload, wait): its idle clock
    /// starts again.
    pub(super) fn touch_run(&self, sid: &str) {
        self.mark_active(sid, now_ms());
    }

    /// [sid] was active at [now]; once the time its row was last told of
    /// drifts past [STALE_HINT_MS], the clients are told again, so a "stops
    /// in" hint never sticks at its first reading.
    fn mark_active(&self, sid: &str, now: i64) {
        let drifted = {
            let mut runs = self.cli_runs.locked();
            let Some(r) = runs.iter_mut().find(|r| r.sid == sid) else { return };
            r.active_at = r.active_at.max(now);
            let drifted = r.active_at - r.announced_at > STALE_HINT_MS;
            if drifted {
                r.announced_at = r.active_at;
            }
            drifted
        };
        if drifted {
            self.announce_run_sid(sid);
        }
    }

    /// Holds run [sid] active while a `run wait` waits on it: dropped, the
    /// wait is over and the idle clock starts from then.
    pub(super) fn waiting_on(self: &Arc<Self>, sid: &str) -> Waiting {
        if let Some(r) = self.cli_runs.locked().iter_mut().find(|r| r.sid == sid) {
            r.waiters += 1;
        }
        Waiting { eng: self.clone(), sid: sid.to_string() }
    }

    /// The idle limit in force, None when it is off.
    pub(super) fn run_idle_limit(&self) -> Option<Duration> {
        crate::settings::agent_run_idle(Path::new(&self.config.data_root))
    }

    /// When [run] stops if it stays idle (epoch ms): an agent's live run
    /// while the limit is on, else None.
    pub(super) fn idle_stops_at(&self, run: &Run) -> Option<i64> {
        if !run.origin.by_agent() || run.idle_stopped.is_some() || !self.run_live(&run.sid) {
            return None;
        }
        let limit = self.run_idle_limit()?;
        let active_at = self.cli_runs.locked().iter().find(|r| r.sid == run.sid).map_or(run.active_at, |r| r.active_at);
        Some(active_at + limit.as_millis() as i64)
    }

    /// What [run]'s idle stop adds to a row or listing: `idleStopsAt` while
    /// it counts down, `stoppedBy` and `idleMinutes` once it stopped it.
    pub(super) fn idle_fields(&self, run: &Run, into: &mut Value) {
        let stopped = self.cli_runs.locked().iter().find(|r| r.sid == run.sid).and_then(|r| r.idle_stopped).or(run.idle_stopped);
        if let Some(limit) = stopped {
            into["stoppedBy"] = json!("idle");
            into["idleMinutes"] = json!(minutes_of(limit));
        } else if let Some(at) = self.idle_stops_at(run) {
            into["idleStopsAt"] = json!(at);
        }
    }

    /// Watches agent run [sid] until it ends, and stops it once it has been
    /// idle for the setting's minutes. Output and typing are read off the
    /// session's counters at each look, so the PTY's path pays nothing.
    pub(super) fn watch_idle(self: &Arc<Self>, sid: String) {
        let eng = self.clone();
        tokio::spawn(async move {
            let sample = |eng: &Engine| {
                let st = eng.state.locked();
                st.sessions.get(&sid).filter(|s| s.running()).map(|s| (s.bytes_out, s.last_active))
            };
            let Some(mut seen) = sample(&eng) else { return };
            let mut was_limit = eng.run_idle_limit();
            loop {
                tokio::time::sleep(was_limit.map_or(MAX_TICK, |l| (l / 4).clamp(MIN_TICK, MAX_TICK))).await;
                let Some(now_seen) = sample(&eng) else { return };
                let limit = eng.run_idle_limit();
                let now = now_ms();
                let waited_on = eng.cli_runs.locked().iter().find(|r| r.sid == sid).map(|r| r.waiters > 0);
                let Some(waited_on) = waited_on else { return };
                // Output, typing or an agent waiting on it is activity; so is
                // a limit just turned on, so a run quiet while it was off gets
                // its whole countdown.
                if now_seen != seen || waited_on || (was_limit.is_none() && limit.is_some()) {
                    eng.mark_active(&sid, now);
                }
                if limit != was_limit {
                    eng.announce_run_sid(&sid);
                }
                seen = now_seen;
                was_limit = limit;
                let Some(limit) = limit else { continue };
                let active_at = eng.cli_runs.locked().iter().find(|r| r.sid == sid).map_or(now, |r| r.active_at);
                // A run that outlived its stop is watched on, and tried again
                // after another idle spell.
                if now - active_at >= limit.as_millis() as i64 && eng.idle_stop(&sid, limit).await {
                    return;
                }
            }
        });
    }

    /// `runsChanged` for run [sid], when it is still known.
    fn announce_run_sid(&self, sid: &str) {
        let Some(run) = self.cli_runs.locked().iter().find(|r| r.sid == sid).cloned() else { return };
        let st = self.state.locked();
        self.announce_runs(&st, &run);
    }

    /// Stops idle run [sid], marked first so every list reads why. With
    /// "Close agent runs when they exit" on, or no window to show it, it is
    /// closed too, so no ended session holds the engine's idle shutdown up.
    /// False when it outlived the stop: its idle clock starts again.
    async fn idle_stop(self: &Arc<Self>, sid: &str, limit: Duration) -> bool {
        let limit_ms = limit.as_millis() as i64;
        let Some(run) = self.cli_runs.locked().iter_mut().find(|r| r.sid == sid).map(|r| {
            r.idle_stopped = Some(limit_ms);
            r.clone()
        }) else {
            return true;
        };
        log(format!("stopping run {sid}: idle for {} min", minutes_of(limit_ms)));
        self.terminate(sid).await;
        if self.run_live(sid) {
            log(format!("run {sid} outlived its idle stop; it is tried again after another idle spell"));
            if let Some(r) = self.cli_runs.locked().iter_mut().find(|r| r.sid == sid) {
                r.idle_stopped = None;
                r.active_at = now_ms();
            }
            return false;
        }
        let root = Path::new(&self.config.data_root);
        let watched = self.state.locked().conns.values().any(|c| c.watches_threads);
        if crate::settings::closes_agent_runs_on_exit(root) || !watched {
            self.dismiss_run(&run);
        } else {
            self.announce_run_sid(sid);
        }
        true
    }

    /// The memory of each run of [runs] that is live, by session id, and the
    /// machine's, read now through the resources sampler.
    pub(super) async fn runs_memory(&self, runs: &[Run]) -> Option<(HashMap<String, u64>, crate::resources::Memory)> {
        let pids: Vec<(String, u32)> = {
            let st = self.state.locked();
            runs.iter()
                .filter_map(|r| st.sessions.get(&r.sid).filter(|s| s.running()).map(|s| (r.sid.clone(), s.pid)))
                .filter_map(|(sid, pid)| Some((sid, u32::try_from(pid).ok()?)))
                .collect()
        };
        let roots: Vec<u32> = pids.iter().map(|(_, p)| *p).collect();
        let sampler = self.sampler.clone();
        let memory = tokio::task::spawn_blocking(move || sampler.locked().memory(&roots)).await.ok()??;
        let by_run = pids.into_iter().filter_map(|(sid, pid)| Some((sid, *memory.trees.get(&pid)?))).collect();
        Some((by_run, memory))
    }
}

/// [ms] as whole minutes, at least one.
pub(super) fn minutes_of(ms: i64) -> i64 {
    ((ms + 59_999) / 60_000).max(1)
}

/// [bytes] for a person: MB under a gigabyte, else GB to one place.
pub(super) fn bytes_text(bytes: u64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    let mb = bytes as f64 / MB;
    if mb < 1024.0 {
        format!("{} MB", mb.round() as u64)
    } else {
        format!("{:.1} GB", mb / 1024.0)
    }
}

/// A `run wait` under way on a run, from [Engine::waiting_on].
pub(super) struct Waiting {
    eng: Arc<Engine>,
    sid: String,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if let Some(r) = self.eng.cli_runs.locked().iter_mut().find(|r| r.sid == self.sid) {
            r.waiters = r.waiters.saturating_sub(1);
            r.active_at = r.active_at.max(now_ms());
        }
    }
}
