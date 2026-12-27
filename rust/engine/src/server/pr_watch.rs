//! When a watched thread's requests are looked at, and how it is woken (prw1);
//! `crate::pr_watch` holds what counts as news. The automations tick asks for
//! a round, so nothing is read unless a window hosts the workspace. A thread
//! on a turn is left until the turn is over: what happened meanwhile is news
//! then, told together.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::Value;

use super::*;
use crate::pr_watch::{self, Look, Seen, WATCH};
use crate::pull_requests::Place;

/// How long between looks at a thread, and the most it grows to while its host cannot be read.
const EVERY_MS: i64 = 2 * 60_000;
const EVERY_MOST_MS: i64 = 30 * 60_000;

/// When a thread is next looked at, and how many looks in a row have failed.
#[derive(Clone, Copy, Default)]
struct Pace {
    due: i64,
    failures: u32,
}

static PACES: LazyLock<Mutex<HashMap<(String, String), Pace>>> = LazyLock::new(Default::default);
static ROUND: AtomicBool = AtomicBool::new(false);

/// Lets the next round start, however this one ended.
struct Round;

impl Drop for Round {
    fn drop(&mut self) {
        ROUND.store(false, Ordering::SeqCst);
    }
}

fn after(failures: u32) -> i64 {
    (EVERY_MS << failures.min(4)).min(EVERY_MOST_MS)
}

fn since_of(record: &Value) -> Option<String> {
    let archived = record.get("archivedAt").is_some_and(|at| !at.is_null());
    record.get(WATCH).and_then(Value::as_str).filter(|_| !archived).map(String::from)
}

/// A thread due a look.
struct Due {
    given: String,
    ws: PathBuf,
    record: Value,
    since: String,
    target: ChatTarget,
}

impl Engine {
    /// One round over the watched threads of the workspaces [open], behind the
    /// tick: a slow host never holds up what else the tick does.
    pub(super) fn watch_requests(self: &Arc<Self>, open: Vec<String>) {
        if ROUND.swap(true, Ordering::SeqCst) {
            return;
        }
        let round = Round;
        let eng = self.clone();
        tokio::spawn(async move {
            let _round = round;
            let finder = eng.clone();
            let due = tokio::task::spawn_blocking(move || finder.watches_due(&open)).await.unwrap_or_default();
            for thread in due {
                eng.watch_thread_requests(thread).await;
            }
        });
    }

    fn watches_due(&self, open: &[String]) -> Vec<Due> {
        let root = PathBuf::from(&self.config.data_root);
        let now = chrono::Utc::now().timestamp_millis();
        let mut out = Vec::new();
        for given in open {
            let Ok(ws) = threads::known_workspace(&root, given) else { continue };
            for record in threads::read_threads(&ws).unwrap_or_default() {
                let (Some(since), Some(id)) = (since_of(&record), record.get("id").and_then(Value::as_str)) else { continue };
                let paced = PACES.locked().get(&(given.clone(), id.to_string())).copied().unwrap_or_default();
                if paced.due > now {
                    continue;
                }
                let Ok(target) = threads::resolve_chat(&ws, id) else { continue };
                if self.on_turn(&target) || self.has_queued(&target) {
                    continue;
                }
                out.push(Due { given: given.clone(), ws: ws.clone(), record, since, target });
            }
        }
        out
    }

    async fn watch_thread_requests(self: &Arc<Self>, due: Due) {
        let Due { given, ws, record, since, target } = due;
        let id = target.thread_id.clone();
        let (w, dir, s) = (ws.clone(), target.thread_dir.clone(), since.clone());
        let looked = tokio::task::spawn_blocking(move || {
            let places: Vec<Place> = crate::team_automations::thread_ci_targets(&record)
                .into_iter()
                .map(|t| Place { repo: t.repo, dir: t.dir, branch: Some(t.branch) })
                .collect();
            let seen = Seen::read(&dir, &s);
            let look = pr_watch::look(&places, crate::ci::configured_host(&w), &seen, chrono::Utc::now().timestamp_millis());
            (seen, look)
        })
        .await;
        let Ok((seen, look)) = looked else { return };
        // The look can take a minute: a watch switched off, or on afresh, meanwhile has no use for it.
        let (w, i) = (ws.clone(), id.clone());
        let still = tokio::task::spawn_blocking(move || {
            threads::read_threads(&w).unwrap_or_default().iter().find(|r| r["id"] == i.as_str()).and_then(since_of)
        })
        .await;
        if still.ok().flatten().as_deref() != Some(since.as_str()) {
            return;
        }
        let failed = match self.settle_look(&given, &ws, &target, &seen, &look).await {
            Ok(()) => look.failed,
            Err(why) => {
                log(format!("thread {id} was not told what changed on its requests: {why}"));
                true
            }
        };
        let mut paces = PACES.locked();
        let pace = paces.entry((given, id)).or_default();
        pace.failures = if failed { pace.failures + 1 } else { 0 };
        pace.due = chrono::Utc::now().timestamp_millis() + after(pace.failures);
    }

    /// Wakes the thread with [look]'s note, then keeps what it saw: a note
    /// that did not arrive is told at the next look.
    async fn settle_look(self: &Arc<Self>, given: &str, ws: &Path, target: &ChatTarget, seen: &Seen, look: &Look) -> Result<(), String> {
        if let Some(note) = &look.note {
            self.deliver_line(given, &target.thread_id, note, false, false).await?;
            log(format!("thread {} told what changed on its requests", target.thread_id));
        }
        if look.next != *seen {
            let (dir, next) = (target.thread_dir.clone(), look.next.clone());
            tokio::task::spawn_blocking(move || next.write(&dir)).await.map_err(|e| e.to_string())??;
        }
        if look.over {
            let (w, id) = (ws.to_path_buf(), target.thread_id.clone());
            let off = tokio::task::spawn_blocking(move || threads::watch_requests(&w, &id, false)).await.map_err(|e| e.to_string())?;
            off.map_err(|(_, why)| why)?;
            self.announce_thread(&self.state.locked(), given, &target.thread_id);
        }
        Ok(())
    }
}

/// Looked at on the next tick: [thread_id]'s watch was just switched on.
pub(super) fn look_soon(given: &str, thread_id: &str) {
    PACES.locked().remove(&(given.to_string(), thread_id.to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_slow_down_while_a_host_cannot_be_read() {
        assert_eq!((after(0), after(1), after(3), after(40)), (EVERY_MS, 2 * EVERY_MS, 8 * EVERY_MS, EVERY_MOST_MS));
    }

    #[test]
    fn an_archived_thread_is_not_watched() {
        assert!(since_of(&json!({"prWatch": "x"})).is_some());
        assert!(since_of(&json!({"prWatch": "x", "archivedAt": "y"})).is_none());
        assert!(since_of(&json!({})).is_none());
    }
}
