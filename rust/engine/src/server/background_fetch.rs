//! The engine's background fetch (`crate::background_fetch`) on its clock:
//! a tick a minute while an app window is connected and Settings > Git's
//! "Fetch in the background" is on, fetching only while "Keep repos up to
//! date" is off. A fetch that moved threads' own base reads their git again
//! and sends one `threadsChanged` with `git` per workspace naming them, so
//! their rows update; a thread whose work has landed on its base (merged on
//! the host's website, say) has its request read now, not when its reading
//! goes stale (`ci::SETTLED_MS`), so it reads as landed and the apps hear of it.

use std::sync::{Arc, Mutex};

use super::*;
use crate::background_fetch::{self as bg, Schedule};

impl Engine {
    pub(super) fn run_background_fetch(self: &Arc<Self>) {
        let eng = self.clone();
        let schedule = Arc::new(Mutex::new(Schedule::default()));
        tokio::spawn(async move {
            let mut done = eng.done.subscribe();
            loop {
                tokio::select! {
                    _ = tokio::time::sleep(bg::TICK) => {}
                    _ = done.changed() => {}
                }
                if *done.borrow() {
                    break;
                }
                if !eng.app_window_connected() {
                    continue;
                }
                let (root, schedule) = (PathBuf::from(&eng.config.data_root), schedule.clone());
                let told = tokio::task::spawn_blocking(move || background_fetch_tick(&root, &schedule)).await.unwrap_or_default();
                let st = eng.state.locked();
                for (workspace, threads) in told {
                    let Some(first) = threads.first() else { continue };
                    // As the git watcher sends it (`announce_git`): the rows move, no record was written.
                    let event = json!({
                        "type": "threadsChanged",
                        "workspaceDir": workspace,
                        "threadId": first,
                        "threadIds": threads,
                        "git": true,
                    });
                    for conn in st.conns.values().filter(|c| c.watches_threads) {
                        conn.control(event.clone());
                    }
                }
            }
        });
    }

    /// Whether an app window is connected: one that watches the threads.
    fn app_window_connected(&self) -> bool {
        self.state.locked().conns.values().any(|c| c.authenticated && c.watches_threads)
    }
}

/// One tick: the due repos fetched, the threads whose base moved read again
/// (the landed ones' requests too), and those threads returned by workspace.
fn background_fetch_tick(root: &Path, schedule: &Mutex<Schedule>) -> Vec<(String, Vec<String>)> {
    if !crate::settings::background_fetch(root) {
        return Vec::new();
    }
    let repos = bg::repos(root);
    let move_trees = crate::settings::auto_sync_remotes(root);
    let passes = bg::tick(&repos, &mut schedule.locked(), Instant::now(), move_trees);
    let mut told: Vec<(String, Vec<String>)> = Vec::new();
    for (workspace, thread) in passes.iter().flat_map(|p| p.changed.iter()) {
        match told.iter_mut().find(|(w, _)| w == workspace) {
            Some((_, threads)) if threads.contains(thread) => {}
            Some((_, threads)) => threads.push(thread.clone()),
            None => told.push((workspace.clone(), vec![thread.clone()])),
        }
    }
    let landed: Vec<&(String, String, String)> = passes.iter().flat_map(|p| p.landed.iter()).collect();
    for (given, ids) in &told {
        let Ok(ws) = threads::known_workspace(root, given) else { continue };
        let records = threads::read_threads(&ws).unwrap_or_default();
        let ws_text = ws.to_string_lossy().to_string();
        let mine: Vec<Value> =
            records.into_iter().filter(|r| r.get("id").and_then(Value::as_str).is_some_and(|id| ids.iter().any(|t| t == id))).collect();
        // The rows' counts (behind, landed) as the fetch left them.
        let reads = git::Reads { native: crate::settings::native_git_probes(root), local_base: crate::workspace_settings::diff_base_local(&ws) };
        crate::thread_list::read_git(&ws_text, &mine, reads);
        let host = crate::ci::configured_host(&ws);
        for thread in landed.iter().filter(|l| &l.0 == given).map(|l| &l.1) {
            let targets = crate::thread_list::ci_targets(&ws_text, thread);
            crate::ci::read_due(&crate::ci::take_due(&targets, true, now_ms()), host);
        }
    }
    told
}
