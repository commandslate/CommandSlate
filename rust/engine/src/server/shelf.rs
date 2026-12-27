//! Snoozed and tidied threads (`thread_shelf`, shelf1) over the running
//! engine: the clock that ends a snooze and tidies, what the chats say, and
//! the operator's `snoozeThread` and `tidyThread`.
//!
//! The clock looks at every workspace, whether or not a window hosts it, at
//! least every [LOOK] and once as the engine starts. It waits in short steps
//! and reads the wall clock each time, never one long timer: a timer stands
//! still while the computer sleeps, and knows nothing of a clock that moved.

use super::*;
use crate::thread_shelf::{self as shelf, Lives, Moved, Now};

const LOOK: Duration = Duration::from_secs(20);

/// Threads are weighed for tidying this often, the first time once the
/// engine has settled and a window has had its lists read.
const TIDY_EVERY: Duration = Duration::from_secs(10 * 60);
const TIDY_FIRST: Duration = Duration::from_secs(2 * 60);

fn reads(root: &Path, ws: &Path) -> git::Reads {
    git::Reads { native: crate::settings::native_git_probes(root), local_base: crate::workspace_settings::diff_base_local(ws) }
}

pub(super) fn workspace_dirs(root: &Path) -> Vec<PathBuf> {
    let listed = threads::workspaces(root).unwrap_or_default();
    listed.iter().filter_map(|w| w.get("workspaceDir").and_then(Value::as_str)).map(PathBuf::from).collect()
}

impl Engine {
    pub(super) fn run_shelf(self: &Arc<Self>) {
        let eng = self.clone();
        tokio::spawn(async move {
            let mut done = eng.done.subscribe();
            // Workspaces last seen with nothing shelved, by the version of their records.
            let mut empty: HashMap<PathBuf, i64> = HashMap::new();
            let mut tidy_at = Instant::now() + TIDY_FIRST;
            let mut looks = 0u32;
            while !*done.borrow() {
                // Finished sub-threads whose turn end did not close them (an engine restart, a merge that waited), every third look.
                looks += 1;
                if looks % 3 == 0 {
                    eng.sweep_finished_sub_threads().await;
                }
                let tidies = Instant::now() >= tidy_at;
                let looking = eng.clone();
                let known = std::mem::take(&mut empty);
                empty = tokio::task::spawn_blocking(move || looking.shelf_tick(known, tidies)).await.unwrap_or_default();
                if tidies {
                    tidy_at = Instant::now() + TIDY_EVERY;
                }
                tokio::select! {
                    _ = tokio::time::sleep(LOOK) => {}
                    _ = done.changed() => {}
                }
            }
        });
    }

    /// One look at every workspace; those with nothing shelved, for the next.
    fn shelf_tick(&self, mut empty: HashMap<PathBuf, i64>, tidies: bool) -> HashMap<PathBuf, i64> {
        let root = PathBuf::from(&self.config.data_root);
        let rules = crate::settings::tidy_rules(&root);
        let mut next = HashMap::new();
        for ws in workspace_dirs(&root) {
            let version = threads::threads_version(&ws);
            if version.is_some() && empty.remove(&ws) == version {
                next.extend(version.map(|v| (ws.clone(), v)));
            } else if self.shelf_settle(&ws) {
                next.extend(version.map(|v| (ws.clone(), v)));
            }
            if tidies && rules.any_on() {
                self.shelf_tidy(&root, &ws, rules);
            }
        }
        next
    }

    /// Ends what is over in [ws]; whether nothing is shelved there.
    fn shelf_settle(&self, ws: &Path) -> bool {
        let Ok(records) = threads::read_threads(ws) else { return false };
        let ids = shelf::shelved_ids(&records);
        if ids.is_empty() {
            return true;
        }
        let lives = self.shelf_lives(ws, &records, &ids);
        match shelf::settle(ws, &lives, now_ms()) {
            Ok(moved) => self.tell_shelved(ws, &moved),
            Err((_, why)) => log(format!("snoozed threads in {}: {why}", ws.display())),
        }
        false
    }

    /// Tidies away what [rules] take in [ws].
    pub(super) fn shelf_tidy(&self, root: &Path, ws: &Path, rules: shelf::Rules) {
        let Ok(records) = threads::read_threads(ws) else { return };
        let all: Vec<String> = records.iter().filter_map(|r| r.get("id").and_then(Value::as_str)).map(str::to_string).collect();
        let lives = self.shelf_lives(ws, &records, &all);
        let given = ws.to_string_lossy().into_owned();
        let due = shelf::candidates(&records, &lives, rules, |id| crate::thread_list::looks_merged(&given, id), now_ms());
        let mut moved = Vec::new();
        for ids in due {
            let work = shelf_work(root, ws, &records, &ids);
            // Asked again after git: a turn may have started meanwhile.
            let lives = self.shelf_lives(ws, &records, &ids);
            match shelf::tidy(ws, &ids[0], &lives, &work, Some(rules), now_ms()) {
                Ok(Some(record)) => moved.extend(Moved::tidied(&record)),
                Ok(None) => {}
                Err((_, why)) => log(format!("thread {} was not tidied away: {why}", ids[0])),
            }
        }
        if !moved.is_empty() {
            self.tell_shelved(ws, &moved);
            // One that started as its mark was written comes straight back.
            self.shelf_settle(ws);
        }
    }

    /// What the running chats and the panes say of [ids] among [records].
    /// Blocking, and never under the state's lock.
    fn shelf_lives(&self, ws: &Path, records: &[Value], ids: &[String]) -> Lives {
        let wanted: HashSet<&str> = ids.iter().map(String::as_str).collect();
        let named: Vec<(&Value, ChatTarget)> = records
            .iter()
            .filter(|r| r.get("id").and_then(Value::as_str).is_some_and(|id| wanted.contains(id)))
            .filter_map(|r| Some((r, threads::chat_of_record(ws, r).ok()?)))
            .collect();
        let targets: Vec<ChatTarget> = named.iter().map(|(_, t)| t.clone()).collect();
        let watching = self.watching_threads(&targets);
        let runs = self.threads_running_work();
        // The folders terminals and runs sit in: whatever they do, they do there.
        let (on_turn, cwds) = {
            let st = self.state.locked();
            let ours = st.sessions.values().filter(|s| s.running() && s.chat.is_none() && !s.cwd.is_empty());
            let cwds: Vec<String> = ours.filter(|s| !s.key.pane_id.starts_with("chat:")).map(|s| s.cwd.clone()).collect();
            (working_threads(&st, records), cwds)
        };
        let now = now_ms();
        named
            .iter()
            .map(|(record, target)| {
                let id = &target.thread_id;
                let pane = crate::questions::pane_dir(target);
                let started_here = || {
                    let trees = record.get("worktrees").and_then(Value::as_array).into_iter().flatten();
                    trees.filter_map(|w| w.get("path").and_then(Value::as_str)).any(|p| cwds.iter().any(|cwd| worktrees::within(cwd, p)))
                };
                let working = on_turn.contains(id)
                    || runs.contains(id)
                    || watching.contains_key(id)
                    || self.on_turn(target)
                    || self.has_queued(target)
                    || self.setups.busy(id)
                    || crate::goal::read(&pane).is_some_and(|g| g.pursuing())
                    || started_here();
                let mut waiting: Vec<String> = Vec::new();
                waiting.extend(crate::questions::pending(&pane, now).and_then(|q| q.get("requestId")?.as_str().map(String::from)));
                waiting.extend(crate::repo_requests::pending(&pane, now).map(|r| r.id));
                let st = self.state.locked();
                let session = st.by_key.get(&target.session_key()).and_then(|sid| st.sessions.get(sid)).filter(|s| s.running());
                let asked = session.map(|s| s.waiting_approvals()).unwrap_or_default();
                waiting.extend(asked.iter().filter_map(|a| a.get("requestId")?.as_str()).map(String::from));
                (id.clone(), Now { working, waiting })
            })
            .collect()
    }

    /// Tells the apps what moved: their lists read again, and a word on it.
    fn tell_shelved(&self, ws: &Path, moved: &[Moved]) {
        if moved.is_empty() {
            return;
        }
        let dir = ws.to_string_lossy();
        for m in moved {
            log(format!("thread {} moved to {}: {}", m.id, m.to, m.why));
        }
        let notice = json!({"type": "threadsShelved", "workspaceDir": dir, "moved": moved.iter().map(Moved::to_json).collect::<Vec<_>>()});
        let st = self.state.locked();
        for m in moved {
            self.announce_thread(&st, &dir, &m.id);
        }
        for conn in st.conns.values().filter(|c| c.watches_threads) {
            conn.control(notice.clone());
        }
    }

    /// Thread [id] newly waits on the operator, or its turn [failed]: a
    /// snooze it ends, ends now.
    pub(super) async fn shelf_look(self: &Arc<Self>, ws: &Path, id: &str, failed: bool) {
        let (eng, ws, id) = (self.clone(), ws.to_path_buf(), id.to_string());
        let _ = tokio::task::spawn_blocking(move || {
            if failed {
                if let Err((_, why)) = shelf::turn_failed(&ws, &id, now_ms()) {
                    log(format!("thread {id}'s failure was not kept: {why}"));
                }
            }
            eng.shelf_settle(&ws);
        })
        .await;
    }

    /// The operator wrote to [id], or its agent asked for them: its family is
    /// in the list again, whichever shelf it was on.
    pub(super) async fn shelf_wanted(&self, given: &str, ws: &Path, id: &str, why: &'static str) {
        let (ws, id) = (ws.to_path_buf(), id.to_string());
        if let Ok(Ok(Some(root))) = tokio::task::spawn_blocking(move || shelf::wanted(&ws, &id, why, now_ms())).await {
            self.announce_thread(&self.state.locked(), given, &root);
        }
    }

    /// A turn of [id] started, whoever sent it.
    pub(super) async fn shelf_turn_started(&self, ws: &Path, id: &str) {
        let given = ws.to_string_lossy().into_owned();
        let (ws, id) = (ws.to_path_buf(), id.to_string());
        if let Ok(Ok(changed)) = tokio::task::spawn_blocking(move || shelf::turn_started(&ws, &id, now_ms())).await {
            let st = self.state.locked();
            for id in changed {
                self.announce_thread(&st, &given, &id);
            }
        }
    }

    /// `snoozeThread` and `tidyThread`, as the operator asked.
    pub(super) async fn shelve_thread(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let (eng, kind, m) = (self.clone(), kind.to_string(), m.clone());
        let written = tokio::task::spawn_blocking(move || eng.shelve(&kind, &m)).await;
        let st = self.state.locked();
        let reply = match written.unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string()))) {
            Ok((dir, record)) => {
                self.announce_thread(&st, &dir, record.get("id").and_then(Value::as_str).unwrap_or_default());
                with_id(msg(json!({"type": "thread", "workspaceDir": dir, "thread": record})), &rid)
            }
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    pub(super) fn shelve(&self, kind: &str, m: &Map<String, Value>) -> Result<(String, Value), threads::WriteError> {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default();
        let (dir, id) = (field("workspaceDir").to_string(), field("threadId"));
        let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let bad = |why: &str| (ERROR_BAD_REQUEST, why.to_string());
        let ids = shelf::family_ids(&ws, id);
        let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
        let record = if kind == "snoozeThread" {
            match m.get("until") {
                Some(Value::Null) => shelf::bring_back(&ws, id, shelf::SNOOZED, now_ms()),
                Some(at) if at.is_i64() => {
                    let lives = self.shelf_lives(&ws, &records, &ids);
                    shelf::snooze(&ws, id, at.as_i64().unwrap_or(0), &lives, now_ms())
                }
                _ => Err(bad("until must be a time in epoch milliseconds, or null")),
            }
        } else {
            match m.get("tidied").and_then(Value::as_bool) {
                Some(false) => shelf::bring_back(&ws, id, shelf::TIDIED, now_ms()),
                Some(true) => {
                    let work = shelf_work(&root, &ws, &records, &ids);
                    let lives = self.shelf_lives(&ws, &records, &ids);
                    shelf::tidy(&ws, id, &lives, &work, None, now_ms())?.ok_or_else(|| bad("the thread was not tidied away"))
                }
                None => Err(bad("tidied must be true or false")),
            }
        }?;
        Ok((dir, record))
    }
}

/// Each of [ids]' checkouts read now, with the requests as last read.
fn shelf_work(root: &Path, ws: &Path, records: &[Value], ids: &[String]) -> HashMap<String, shelf::Work> {
    let reads = reads(root, ws);
    records
        .iter()
        .filter_map(|r| Some((r.get("id")?.as_str()?.to_string(), r)))
        .filter(|(id, _)| ids.contains(id))
        .map(|(id, r)| (id, shelf::work_of(r, reads, |target| crate::ci::kept(target)?.merge_request)))
        .collect()
}
