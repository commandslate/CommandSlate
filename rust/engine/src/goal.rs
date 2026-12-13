// A thread's goal: one objective the agent
// works toward across turns until it is complete, blocked, paused or
// cleared. It lives in the pane's `chat_goal.json`, where `update_goal`
// looks for it, and the tool's answer comes back as `goal.flag`. The clock
// runs only while it is pursued.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::protocol::dart_json;
use crate::questions::dart_time_ms;
use crate::thread_brief::render;
use crate::thread_state::{take_flag, Asked};
use crate::threads::dart_local_now;
use crate::workspaces::write_file;

const STORE: &str = "chat_goal.json";
const FLAG: &str = "goal.flag";

/// Prompted turns in a row before the goal pauses for
/// the operator, a guard against an agent that never calls `update_goal`.
pub const MAX_AUTO_TURNS: i64 = 25;

/// The notes the engine writes on a goal, in English as the app saves them.
pub const PAUSED_ON_CLOSE: &str = "Paused when CommandSlate closed";
pub const PAUSED_AFTER_ERROR: &str = "Paused - the last turn ended with an error";

fn paused_after_auto_turns() -> String {
    format!("Paused after {MAX_AUTO_TURNS} turns in a row without you - resume to keep going")
}

#[derive(Clone, Debug, PartialEq)]
pub struct Goal {
    pub objective: String,
    /// pursuing, paused, blocked or complete.
    pub status: String,
    pub started_at: String,
    /// Time pursued before `running_since`.
    pub spent_ms: i64,
    /// When the current stretch of pursuit began; None unless pursuing.
    pub running_since: Option<String>,
    /// Why it is blocked or paused, or the agent's summary once complete.
    pub note: Option<String>,
    /// Turns prompted in a row without the operator speaking.
    pub auto_turns: i64,
}

impl Goal {
    pub fn pursuing(&self) -> bool {
        self.status == "pursuing"
    }

    fn elapsed_ms(&self, now_ms: i64) -> i64 {
        let run = self.running_since.as_deref().and_then(dart_time_ms).map_or(0, |since| now_ms - since);
        self.spent_ms + run.max(0)
    }

    /// `ChatGoal.toJson`, in its key order.
    fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("objective".into(), json!(self.objective));
        out.insert("status".into(), json!(self.status));
        out.insert("startedAt".into(), json!(self.started_at));
        out.insert("spentMs".into(), json!(self.spent_ms));
        if let Some(since) = &self.running_since {
            out.insert("runningSince".into(), json!(since));
        }
        if let Some(note) = &self.note {
            out.insert("note".into(), json!(note));
        }
        out.insert("autoTurns".into(), json!(self.auto_turns));
        Value::Object(out)
    }

    fn from_json(saved: &Value) -> Option<Goal> {
        let text = |key: &str| saved.get(key).and_then(Value::as_str).map(str::to_string);
        let status = text("status").filter(|s| matches!(s.as_str(), "pursuing" | "paused" | "blocked" | "complete"))?;
        let started_at = text("startedAt").filter(|at| dart_time_ms(at).is_some())?;
        let whole = |key: &str| saved.get(key).and_then(Value::as_f64).map_or(0, |n| n as i64);
        Some(Goal {
            objective: text("objective")?,
            status,
            started_at,
            spent_ms: whole("spentMs"),
            running_since: text("runningSince").filter(|at| dart_time_ms(at).is_some()),
            note: text("note"),
            auto_turns: whole("autoTurns"),
        })
    }

    /// The goal as the wire carries it: its clock read at [now_ms].
    pub fn wire(&self, now_ms: i64) -> Value {
        let mut out = json!({
            "objective": self.objective,
            "status": self.status,
            "elapsedMs": self.elapsed_ms(now_ms),
        });
        if let Some(note) = &self.note {
            out["note"] = json!(note);
        }
        out
    }

    /// The clock stops and [note] says why.
    fn stopped(&self, status: &str, note: Option<&str>, now_ms: i64) -> Goal {
        Goal {
            status: status.into(),
            spent_ms: self.elapsed_ms(now_ms),
            running_since: None,
            note: note.map(str::trim).filter(|n| !n.is_empty()).map(str::to_string),
            ..self.clone()
        }
    }
}

fn file(pane: &Path) -> PathBuf {
    pane.join(STORE)
}

/// Cached `(file_len, mtime, write_gen)` -> parsed `Option<Goal>` so hot chat
/// polls do not re-read and re-parse `chat_goal.json` every 30-400 ms.
fn goal_cache() -> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, (Option<(u64, Option<std::time::SystemTime>)>, u64, Option<Goal>)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<PathBuf, (Option<(u64, Option<std::time::SystemTime>)>, u64, Option<Goal>)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

static GOAL_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// The pane's saved goal. A damaged file is no goal.
pub fn read(pane: &Path) -> Option<Goal> {
    let path = file(pane);
    let stamp = fs::metadata(&path).ok().map(|m| (m.len(), m.modified().ok()));
    let gen = GOAL_GEN.load(std::sync::atomic::Ordering::Acquire);
    if let Some((s, g, val)) = goal_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&path) {
        if *s == stamp && *g == gen {
            return val.clone();
        }
    }
    let val =
        stamp.and_then(|_| fs::read_to_string(&path).ok()).and_then(|saved| serde_json::from_str(&saved).ok()).and_then(|v| Goal::from_json(&v));
    let mut cache = goal_cache().lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() > 128 {
        cache.clear();
    }
    cache.insert(path, (stamp, gen, val.clone()));
    val
}

fn save(pane: &Path, goal: Option<&Goal>) {
    match goal {
        Some(goal) => {
            let _ = write_file(&file(pane), &dart_json(&goal.to_json()));
        }
        None => {
            let _ = fs::remove_file(file(pane));
        }
    }
    GOAL_GEN.fetch_add(1, std::sync::atomic::Ordering::Release);
}

/// Sets a new goal, replacing any other.
pub fn start(pane: &Path, objective: &str) -> Goal {
    let now = dart_local_now();
    let goal = Goal {
        objective: objective.trim().into(),
        status: "pursuing".into(),
        started_at: now.clone(),
        spent_ms: 0,
        running_since: Some(now),
        note: None,
        auto_turns: 0,
    };
    save(pane, Some(&goal));
    goal
}

/// Stops the clock and the prompting. False when nothing was pursued.
pub fn pause(pane: &Path, note: Option<&str>, now_ms: i64) -> bool {
    let Some(goal) = read(pane).filter(Goal::pursuing) else {
        return false;
    };
    save(pane, Some(&goal.stopped("paused", note, now_ms)));
    true
}

/// Picks a paused or blocked goal back up; the goal when it was.
pub fn resume(pane: &Path) -> Option<Goal> {
    let goal = read(pane).filter(|g| matches!(g.status.as_str(), "paused" | "blocked"))?;
    let goal = Goal { status: "pursuing".into(), running_since: Some(dart_local_now()), note: None, auto_turns: 0, ..goal };
    save(pane, Some(&goal));
    Some(goal)
}

/// Rewords the goal. The new objective when it changed.
pub fn edit(pane: &Path, objective: &str) -> Option<String> {
    let goal = read(pane)?;
    let text = objective.trim();
    if text.is_empty() || text == goal.objective {
        return None;
    }
    save(pane, Some(&Goal { objective: text.into(), ..goal }));
    Some(text.into())
}

/// Drops the goal. False when there was none.
pub fn clear(pane: &Path) -> bool {
    let had = read(pane).is_some();
    save(pane, None);
    had
}

/// The operator sent a message: a goal blocked on them resumes, and the run
/// of unattended turns starts again. True when the goal changed.
pub fn operator_spoke(pane: &Path) -> bool {
    match read(pane) {
        Some(goal) if goal.status == "blocked" => resume(pane).is_some(),
        Some(goal) if goal.auto_turns != 0 => {
            save(pane, Some(&Goal { auto_turns: 0, ..goal }));
            true
        }
        _ => false,
    }
}

/// `update_goal` from the pane's own agent, read once from its flag: the
/// goal is complete or blocked with the agent's note. True when it applied.
pub fn take_update(pane: &Path, thread_id: &str, now_ms: i64) -> bool {
    let Some(Asked { state, note }) = take_flag(pane, FLAG, thread_id) else {
        return false;
    };
    if !matches!(state.as_str(), "complete" | "blocked") {
        return false;
    }
    let Some(goal) = read(pane).filter(|g| g.status != "complete") else {
        return false;
    };
    save(pane, Some(&goal.stopped(&state, Some(&note), now_ms)));
    true
}

/// What a turn's end means for the goal.
#[derive(Debug, PartialEq)]
pub enum Next {
    /// Nothing is pursued, so nothing is sent.
    Rest,
    /// The goal just paused itself, and why is on it.
    Paused,
    /// Send this to carry on.
    Continue(String),
}

/// Whether a goal continues once a turn has ended and nothing else
/// has the agent: counts the prompt, or pauses after [MAX_AUTO_TURNS] or a
/// turn that [failed].
pub fn after_turn(pane: &Path, failed: bool, now_ms: i64) -> Next {
    let Some(goal) = read(pane).filter(Goal::pursuing) else {
        return Next::Rest;
    };
    let pause = |note: &str| {
        save(pane, Some(&goal.stopped("paused", Some(note), now_ms)));
        Next::Paused
    };
    if failed {
        return pause(PAUSED_AFTER_ERROR);
    }
    if goal.auto_turns >= MAX_AUTO_TURNS {
        return pause(&paused_after_auto_turns());
    }
    let goal = Goal { auto_turns: goal.auto_turns + 1, ..goal };
    save(pane, Some(&goal));
    Next::Continue(continue_prompt(&goal.objective))
}

/// A goal pursued by a chat that is no longer running comes back paused, so
/// its agent does not restart by itself. Credited up to the last save.
pub fn pause_orphan(pane: &Path) -> bool {
    let Some(goal) = read(pane).filter(Goal::pursuing) else {
        return false;
    };
    let saved = fs::metadata(file(pane))
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |since| since.as_millis() as i64);
    save(pane, Some(&goal.stopped("paused", Some(PAUSED_ON_CLOSE), saved)));
    true
}

/// What the agent is sent when the operator sets a goal.
pub fn start_prompt(objective: &str) -> String {
    render("goal/start", &[("objective", objective)])
}

pub fn continue_prompt(objective: &str) -> String {
    render("goal/continue", &[("objective", objective)])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pane(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-goal-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn now() -> i64 {
        chrono::Utc::now().timestamp_millis()
    }

    #[test]
    fn a_goal_is_saved_as_the_app_saves_it_and_its_clock_stops_when_paused() {
        let pane = pane("save");
        let goal = start(&pane, "  Ship the rollout  ");
        assert_eq!(goal.objective, "Ship the rollout");
        let saved = fs::read_to_string(pane.join(STORE)).unwrap();
        assert!(saved.starts_with(r#"{"objective":"Ship the rollout","status":"pursuing","startedAt":""#));
        assert!(saved.ends_with(r#","autoTurns":0}"#));
        assert!(saved.contains(r#""spentMs":0,"runningSince":""#));

        assert!(pause(&pane, None, now() + 5000));
        let paused = read(&pane).unwrap();
        assert_eq!((paused.status.as_str(), paused.running_since.clone(), paused.note.clone()), ("paused", None, None));
        assert!(paused.spent_ms >= 4000, "{}", paused.spent_ms);
        assert_eq!(paused.wire(now() + 60_000)["elapsedMs"], paused.spent_ms);
        assert!(!pause(&pane, None, now()));

        assert!(resume(&pane).is_some_and(|g| g.pursuing()));
        assert!(clear(&pane));
        assert!(read(&pane).is_none() && !clear(&pane));
        let _ = fs::remove_dir_all(&pane);
    }

    #[test]
    fn the_agents_update_closes_the_goal_and_the_operator_reopens_a_blocked_one() {
        let pane = pane("update");
        start(&pane, "Ship it");
        let flag = |status: &str| {
            let body = json!({"ref": "t-1", "status": status, "note": "Need the staging key"});
            fs::write(pane.join(FLAG), body.to_string()).unwrap();
        };
        flag("paused");
        assert!(!take_update(&pane, "t-1", now()));
        flag("blocked");
        assert!(take_update(&pane, "t-1", now()));
        let blocked = read(&pane).unwrap();
        assert_eq!((blocked.status.as_str(), blocked.note.as_deref()), ("blocked", Some("Need the staging key")));
        assert_eq!(after_turn(&pane, false, now()), Next::Rest);

        assert!(operator_spoke(&pane));
        assert!(read(&pane).unwrap().pursuing());
        flag("complete");
        assert!(take_update(&pane, "t-1", now()));
        assert!(resume(&pane).is_none());
        flag("blocked");
        assert!(!take_update(&pane, "t-1", now()));
        let _ = fs::remove_dir_all(&pane);
    }

    #[test]
    fn a_pursued_goal_prompts_after_each_turn_until_its_limit_or_a_failure() {
        let pane = pane("turns");
        start(&pane, "Ship it");
        let Next::Continue(prompt) = after_turn(&pane, false, now()) else {
            panic!("no prompt");
        };
        assert!(prompt.starts_with("[goal] Keep going on the goal:\n\nShip it\n\n"));
        assert_eq!(read(&pane).unwrap().auto_turns, 1);
        assert!(operator_spoke(&pane));
        for _ in 0..MAX_AUTO_TURNS {
            assert!(matches!(after_turn(&pane, false, now()), Next::Continue(_)));
        }
        assert_eq!(after_turn(&pane, false, now()), Next::Paused);
        assert_eq!(read(&pane).unwrap().note, Some(paused_after_auto_turns()));

        resume(&pane);
        assert_eq!(after_turn(&pane, true, now()), Next::Paused);
        assert_eq!(read(&pane).unwrap().note.as_deref(), Some(PAUSED_AFTER_ERROR));
        resume(&pane);
        assert!(pause_orphan(&pane));
        assert_eq!(read(&pane).unwrap().note.as_deref(), Some(PAUSED_ON_CLOSE));
        let _ = fs::remove_dir_all(&pane);
    }
}
