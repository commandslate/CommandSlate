// A sub-thread's turn end, for its coordinator (`crate::coordinator_merge`):
// its committed work merged into the coordinator's branch, a merge that
// would conflict sent back to it to resolve, and a report sent for it to
// the coordinator whenever it ended the turn without one (an error, a stop,
// a process gone, or just no `thread send`), so no coordinator is left
// waiting on a sub-thread that has stopped.

use std::sync::Arc;

use serde_json::Value;

use super::*;
use crate::coordinator_merge::{self as cm, Ending};

impl Engine {
    /// Thread [target]'s turn, started at [started_ms] (epoch ms), ended as
    /// [ending]. Nothing for a thread that is no sub-thread. True when the
    /// sub-thread was sent back with a conflict, which is its next turn.
    pub(super) async fn sub_thread_turn_ended(
        self: &Arc<Self>,
        given: &str,
        workspace: &Path,
        target: &ChatTarget,
        started_ms: i64,
        ending: Ending,
    ) -> bool {
        let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
        let found = tokio::task::spawn_blocking(move || {
            let records = threads::read_threads(&ws).ok()?;
            let sub = records.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str()))?;
            let lead = sub.get("parentId").and_then(Value::as_str)?.to_string();
            let title = sub.get("title").and_then(Value::as_str).unwrap_or(&id).to_string();
            let reported = cm::last_report_ms(&sub) >= started_ms;
            let said = sub.get("lastReport").and_then(Value::as_str).unwrap_or_default();
            // Work goes in from a turn that ended well, unless it reported itself blocked or failed.
            let merge = ending == Ending::Ended && (!reported || cm::verdict(said) == "done");
            let gathered = if merge { cm::merge_into_coordinator(&ws, &id) } else { None };
            Some((lead, title, reported, gathered))
        })
        .await
        .ok()
        .flatten();
        let Some((lead, title, reported, gathered)) = found else { return false };
        let id = target.thread_id.as_str();
        if gathered.is_some() {
            let st = self.state.locked();
            self.announce_thread(&st, given, id);
        }
        if let Some(note) = gathered.as_ref().and_then(|g| g.hand_off.clone()) {
            match self.deliver_line(given, id, &note, false, false).await {
                Ok(_) => return true,
                Err(why) => log(format!("sub-thread {id} was not sent back with its conflict: {why}")),
            }
        }
        if reported {
            return false;
        }
        let report = cm::auto_report(id, ending, gathered.as_ref());
        if let Err(why) = self.send_report_for(given, id, &title, &lead, &report).await {
            log(format!("a report for sub-thread {id} did not reach {lead}: {why}"));
        }
        false
    }

    /// The group's work not yet on coordinator [lead]'s branch merged now,
    /// for sub-threads [subs] that are not on a turn: before a land plan,
    /// so a merge that waited on the coordinator's checkout goes in.
    pub(super) async fn gather_into_coordinator(self: &Arc<Self>, given: &str, subs: Vec<String>) {
        let Ok(workspace) = threads::known_workspace(Path::new(&self.config.data_root), given) else { return };
        for id in subs {
            let ws = workspace.clone();
            let sub = id.clone();
            let merged = tokio::task::spawn_blocking(move || cm::merge_into_coordinator(&ws, &sub)).await.ok().flatten();
            if let Some(note) = merged.and_then(|g| g.hand_off) {
                if let Err(why) = self.deliver_line(given, &id, &note, false, false).await {
                    log(format!("sub-thread {id} was not sent back with its conflict: {why}"));
                }
            }
            let st = self.state.locked();
            self.announce_thread(&st, given, &id);
        }
    }
}
