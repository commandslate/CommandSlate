//! The thread list's facts for a client of the engine (tlist1): each open
//! thread's group, what it waits on, its git counts, plugins' badges, model and
//! status line, over the chats the engine runs. Git is read in the
//! background and kept; a read answers from what is kept.

use std::collections::{HashMap, HashSet};
use std::sync::{LazyLock, Mutex};

use serde_json::{json, Map, Value};

use crate::chat_work::Watching;
use crate::sync::Locked;

pub const WORKING_HOLD_MS: i64 = 6_000;

const RECENT_MS: i64 = 24 * 60 * 60 * 1000;

/// How long a thread's git counts are kept before the next read probes again.
pub const GIT_FRESH_MS: i64 = 20_000;

/// In display order, with Archived after.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Group {
    NeedsYou,
    Working,
    InReview,
    Pinned,
    Recent,
    WithChanges,
    Idle,
    Archived,
}

impl Group {
    pub fn wire(self) -> &'static str {
        match self {
            Group::NeedsYou => "needsYou",
            Group::Working => "working",
            Group::InReview => "inReview",
            Group::Pinned => "pinned",
            Group::Recent => "recent",
            Group::WithChanges => "withChanges",
            Group::Idle => "idle",
            Group::Archived => "archived",
        }
    }
}

/// What the running chats say of one thread.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Live {
    /// Its chat is on a turn.
    pub working: bool,
    /// Its chat waits on a tool approval.
    pub approval: bool,
    /// Its chat has a conversation and no session up: the next message wakes it.
    pub asleep: bool,
}

/// A thread's worktrees summed as the row counts them:
/// work adds up, a distance is the furthest of them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Git {
    pub changed: i64,
    pub added: i64,
    pub deleted: i64,
    pub ahead: i64,
    pub behind: i64,
    pub base: Option<String>,
    pub behind_base: i64,
    pub conflict_files: Vec<String>,
    /// Where its work landed (`main`, `origin/main`, a tag), once every
    /// worktree with work of its own has landed and nothing is left uncommitted.
    pub landed_in: Vec<String>,
    /// How each worktree's work landed (`worktrees::landing`), with its repo:
    /// the merge commit and the tags holding it.
    pub landings: Vec<Value>,
}

impl Git {
    /// From `git::thread_checkouts`: only the thread's own worktrees, since
    /// what changed in a main checkout is not that thread's alone.
    pub fn of(checkouts: &[Value]) -> Git {
        let own: Vec<&Value> =
            checkouts.iter().filter(|c| c.get("worktree").and_then(Value::as_bool) == Some(true) && c.get("error").is_none()).collect();
        let n = |c: &Value, key: &str| c.get(key).and_then(Value::as_i64).unwrap_or(0);
        let sum = |key: &str| own.iter().map(|c| n(c, key)).sum::<i64>();
        let worst = |key: &str| own.iter().map(|c| n(c, key)).max().unwrap_or(0);
        let furthest = own.iter().filter(|c| c.get("base").and_then(Value::as_str).is_some_and(|b| !b.is_empty())).max_by_key(|c| n(c, "behindBase"));
        Git {
            changed: sum("changed"),
            added: sum("added"),
            deleted: sum("deleted"),
            ahead: worst("ahead"),
            behind: worst("behind"),
            base: furthest.and_then(|c| c.get("base")?.as_str()).map(String::from),
            behind_base: furthest.map_or(0, |c| n(c, "behindBase")),
            conflict_files: own
                .iter()
                .filter(|c| c.get("base").is_some())
                .flat_map(|c| c.get("conflictFiles").and_then(Value::as_array).cloned().unwrap_or_default())
                .filter_map(|f| f.as_str().map(String::from))
                .collect(),
            landed_in: landed_in(&own),
            landings: own
                .iter()
                .filter_map(|c| {
                    let mut landing = c.get("landing")?.clone();
                    if let Some(folder) = c.get("folder").and_then(Value::as_str) {
                        landing["repo"] = json!(crate::link_snapshot::folder_leaf(folder));
                    }
                    if let Some(path) = c.get("path").and_then(Value::as_str) {
                        landing["dir"] = json!(path);
                    }
                    Some(landing)
                })
                .collect(),
        }
    }

    pub fn landed(&self) -> bool {
        !self.landed_in.is_empty()
    }

    /// Lines its commits change with nothing left
    /// uncommitted, or commits ahead.
    fn unmerged(&self) -> bool {
        if self.landed() {
            return false;
        }
        self.ahead > 0 || (self.changed == 0 && (self.added > 0 || self.deleted > 0))
    }

    pub fn has_changes(&self) -> bool {
        self.changed > 0 || self.unmerged()
    }

    fn to_json(&self) -> Value {
        let mut out = json!({
            "changed": self.changed,
            "added": self.added,
            "deleted": self.deleted,
            "ahead": self.ahead,
            "behind": self.behind,
            "behindBase": self.behind_base,
            "conflictFiles": self.conflict_files,
        });
        if let Some(base) = &self.base {
            out["base"] = json!(base);
        }
        if self.landed() {
            out["landed"] = json!(true);
            out["landedIn"] = json!(self.landed_in);
            if !self.landings.is_empty() {
                out["landings"] = json!(self.landings);
            }
        }
        out
    }
}

/// Where [own] worktrees' work landed, each place once: empty unless one
/// landed, none has uncommitted files, and every other one has no work of
/// its own (no commits ahead, no lines against its base).
fn landed_in(own: &[&Value]) -> Vec<String> {
    let n = |c: &Value, key: &str| c.get(key).and_then(Value::as_i64).unwrap_or(0);
    let place = |c: &Value| c.get("landedIn").and_then(Value::as_str).map(String::from);
    let mut out: Vec<String> = Vec::new();
    for c in own {
        if n(c, "changed") > 0 {
            return Vec::new();
        }
        match place(c) {
            Some(p) => {
                if !out.contains(&p) {
                    out.push(p);
                }
            }
            None if n(c, "ahead") > 0 || n(c, "added") > 0 || n(c, "deleted") > 0 => return Vec::new(),
            None => {}
        }
    }
    out
}

/// `threadActivityOf`. [lost_working_at] is when the thread was last seen
/// working; [touched_at] when it last worked.
#[allow(clippy::too_many_arguments)]
pub fn activity_of(
    working: bool,
    waiting_on_you: bool,
    has_changes: bool,
    pinned: bool,
    asked_for_you: bool,
    in_review: bool,
    last_working_at: Option<i64>,
    touched_at: Option<i64>,
    now: i64,
) -> Group {
    if working || waiting_on_you {
        return Group::Working;
    }
    if last_working_at.is_some_and(|at| now - at < WORKING_HOLD_MS) {
        return Group::Working;
    }
    if asked_for_you {
        return Group::NeedsYou;
    }
    if in_review {
        return Group::InReview;
    }
    if pinned {
        return Group::Pinned;
    }
    if touched_at.is_some_and(|at| now - at < RECENT_MS) {
        return Group::Recent;
    }
    if has_changes {
        return Group::WithChanges;
    }
    Group::Idle
}

/// `threadRowStatus`: the first that applies. What needs the operator beats
/// git state; the base-branch words need a known base to name. PRs/MRs never
/// say a row's word: a thread spans repos, so the hover card lists them.
pub fn status_of(needs_you: Option<&str>, questions: i64, waiting_on_you: bool, git: Option<&Git>, merged: bool, worked_ms: i64) -> Value {
    if questions > 0 {
        return json!({"kind": "questions", "count": questions});
    }
    if waiting_on_you {
        return json!({"kind": "waiting"});
    }
    if let Some(text) = needs_you {
        return json!({"kind": "needsYou", "text": text});
    }
    // Its work already on its base (or in a tag): behind or conflicting no longer matters.
    if git.is_some_and(Git::landed) {
        return json!({"kind": "merged"});
    }
    if let Some(git) = git {
        if let Some(base) = &git.base {
            if !git.conflict_files.is_empty() {
                return json!({"kind": "conflicts", "base": base, "files": git.conflict_files});
            }
            if git.behind_base > 0 {
                return json!({"kind": "behindBase", "base": base, "count": git.behind_base});
            }
        }
    }
    // Ready needs lines against the base too: commits ahead of the upstream
    // whose work is already on the base (main merged in after the branch
    // landed) are nothing left to merge.
    if let Some(git) = git {
        if git.ahead > 0 && git.changed == 0 && (git.added > 0 || git.deleted > 0) {
            return json!({"kind": "ready", "ahead": git.ahead});
        }
    }
    if merged {
        return json!({"kind": "merged"});
    }
    json!({"kind": "worked", "millis": worked_ms})
}

/// And when each thread came under Working, per
/// workspace: one for every client, so all read a pausing thread alike.
#[derive(Default)]
pub struct Hold {
    last_working: HashMap<String, i64>,
    working_since: HashMap<String, i64>,
}

impl Hold {
    fn observe(&mut self, id: &str, working: bool, now: i64) -> Option<i64> {
        if working {
            self.last_working.insert(id.to_string(), now);
        }
        self.last_working.get(id).copied()
    }

    fn retain(&mut self, ids: &HashSet<&str>) {
        self.last_working.retain(|id, _| ids.contains(id.as_str()));
        self.working_since.retain(|id, _| ids.contains(id.as_str()));
    }
}

static HOLDS: LazyLock<Mutex<HashMap<String, Hold>>> = LazyLock::new(Default::default);

/// Each thread's kept git counts and when they were read, by workspace and
/// thread.
static GIT: LazyLock<Mutex<HashMap<(String, String), (Git, i64)>>> = LazyLock::new(Default::default);

/// How long a working thread's counts are kept: its agent is changing them.
pub const GIT_FRESH_WORKING_MS: i64 = 5_000;

/// The threads whose git is being read now, so two lists do not read it twice.
static READING: LazyLock<Mutex<HashSet<(String, String)>>> = LazyLock::new(Default::default);

/// Keeps [git] for [thread], read at [at].
pub fn keep_git(workspace: &str, thread: &str, git: Git, at: i64) {
    let key = (workspace.to_string(), thread.to_string());
    READING.locked().remove(&key);
    GIT.locked().insert(key, (git, at));
}

/// Each thread's repos on a named branch, from its last git read, for CI.
static CI_TARGETS: LazyLock<Mutex<HashMap<(String, String), Vec<crate::ci::Target>>>> = LazyLock::new(Default::default);

/// Each repo on a named branch, its worktree or the main
/// checkout it works in; whether the branch is pushed is CI's to find out.
pub fn ci_targets_of(checkouts: &[Value]) -> Vec<crate::ci::Target> {
    checkouts
        .iter()
        .filter(|c| c.get("error").is_none())
        .flat_map(|c| {
            let branch = c.get("branch").and_then(Value::as_str).filter(|b| !b.is_empty());
            let (Some(branch), Some(folder), Some(dir)) = (branch, c.get("folder").and_then(Value::as_str), c.get("path").and_then(Value::as_str))
            else {
                return Vec::new();
            };
            let repo = crate::link_snapshot::folder_leaf(folder);
            let mut out = vec![crate::ci::Target { repo: repo.clone(), dir: dir.to_string(), branch: branch.to_string(), project: false }];
            // The tags its landed work went out in, for their release pipelines.
            let tags = c.get("landing").and_then(|l| l.get("tags")).and_then(Value::as_array).cloned().unwrap_or_default();
            out.extend(tags.iter().filter_map(Value::as_str).map(|tag| crate::ci::Target::tag(&repo, dir, tag)));
            out
        })
        .collect()
}

/// [thread]'s CI targets as its last git read found them.
pub fn ci_targets(workspace: &str, thread: &str) -> Vec<crate::ci::Target> {
    CI_TARGETS.locked().get(&(workspace.to_string(), thread.to_string())).cloned().unwrap_or_default()
}

/// Every open thread's CI targets in [workspace].
pub fn all_ci_targets(workspace: &str, records: &[Value]) -> Vec<crate::ci::Target> {
    let kept = CI_TARGETS.locked();
    records
        .iter()
        .filter(|r| r.get("archivedAt").is_none_or(Value::is_null))
        .filter_map(|r| kept.get(&(workspace.to_string(), text(r, "id")?.to_string())))
        .flatten()
        .cloned()
        .collect()
}

/// Reads [due]'s worktrees with a bounded worker pool, as `take_due_git` took
/// them, and keeps the counts and the CI targets.
pub fn read_git(workspace: &str, due: &[Value], reads: crate::git::Reads) {
    if due.len() <= 1 {
        for record in due {
            let id = text(record, "id").unwrap_or_default();
            let checkouts = crate::git::thread_checkouts(record, reads);
            CI_TARGETS.locked().insert((workspace.to_string(), id.to_string()), ci_targets_of(&checkouts));
            keep_git(workspace, id, Git::of(&checkouts), crate::questions::now_ms());
        }
        return;
    }
    const MAX_WORKERS: usize = 6;
    let workers = due.len().min(MAX_WORKERS);
    let next = std::sync::atomic::AtomicUsize::new(0);
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                if i >= due.len() {
                    break;
                }
                let record = &due[i];
                let id = text(record, "id").unwrap_or_default();
                let checkouts = crate::git::thread_checkouts(record, reads);
                CI_TARGETS.locked().insert((workspace.to_string(), id.to_string()), ci_targets_of(&checkouts));
                keep_git(workspace, id, Git::of(&checkouts), crate::questions::now_ms());
            });
        }
    });
}

/// Takes the open threads with worktrees whose counts are missing or stale,
/// marking them as being read: [working] ones go stale sooner, and a
/// thread's hold counts as working, so the turn's last changes are read.
/// [all] takes every one, for a read that must see a write just made.
pub fn take_due_git(workspace: &str, records: &[Value], working: &HashSet<String>, all: bool, now: i64) -> Vec<Value> {
    let last_working = HOLDS.locked().get(workspace).map(|h| h.last_working.clone()).unwrap_or_default();
    let held = |id: &str| last_working.get(id).is_some_and(|at| now - at < WORKING_HOLD_MS * 2);
    let kept = GIT.locked();
    let mut reading = READING.locked();
    records
        .iter()
        .filter(|r| r.get("archivedAt").is_none_or(Value::is_null))
        .filter(|r| r.get("worktrees").and_then(Value::as_array).is_some_and(|w| !w.is_empty()))
        .filter(|r| {
            let id = text(r, "id").unwrap_or_default();
            let fresh = if working.contains(id) || held(id) { GIT_FRESH_WORKING_MS } else { GIT_FRESH_MS };
            let key = (workspace.to_string(), id.to_string());
            let due = all || (!reading.contains(&key) && kept.get(&key).is_none_or(|(_, at)| now - at >= fresh));
            due && (reading.insert(key) || all)
        })
        .cloned()
        .collect()
}

/// What the list reads besides the records.
#[derive(Default)]
pub struct Inputs {
    /// By thread id.
    pub live: HashMap<String, Live>,
    /// Questions waiting per thread: an agent's question or a repo it asked for.
    pub questions: HashMap<String, i64>,
    /// The lines plugins put on each thread's row (`plugin_published::thread_badges`).
    pub badges: HashMap<String, Vec<Value>>,
    /// Each thread's CI as `ci::summary` gives it, when it has any.
    pub ci: HashMap<String, Value>,
    /// The model each thread's pick names, `{provider, model, effort, boost}`.
    pub tuning: HashMap<String, Value>,
    /// The threads whose chat has had something said in it.
    pub said: HashSet<String>,
    /// What each thread whose chat is live waits on in the background
    /// (watch1): the runs its agent said it waits on, its sub-agents and
    /// workflow runs. A thread on a turn is Working instead.
    pub watching: HashMap<String, Watching>,
    /// The background runs of each live chat that nobody waits on (a server,
    /// a watcher): noted on the row, never the thread working.
    pub left_up: HashMap<String, Watching>,
}

fn text<'a>(r: &'a Value, key: &str) -> Option<&'a str> {
    r.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// An ISO time as epoch milliseconds, local unless it ends in `Z`.
fn time_of(r: &Value, key: &str) -> Option<i64> {
    crate::questions::dart_time_ms(text(r, key)?)
}

/// When it last came back from being snoozed or tidied away (shelf1).
fn relisted_at(r: &Value) -> Option<i64> {
    r.get(crate::thread_shelf::RELISTED)?.get("at")?.as_i64()
}

/// Whether [thread]'s work looks landed from what is kept: its git counts or
/// a request last read as merged. A hint, to be read again before acting on it.
pub fn looks_merged(workspace: &str, thread: &str) -> bool {
    let landed = GIT.locked().get(&(workspace.to_string(), thread.to_string())).is_some_and(|(git, _)| git.landed());
    landed || ci_targets(workspace, thread).iter().any(|t| crate::ci::kept(t).and_then(|r| r.merge_request).is_some_and(|m| m.merged))
}

/// The list for [workspace]: one row per thread, in the sidebar's order
/// (group, then newest first; a working thread by when it came under
/// Working, so the newest arrival tops it). Archived rows come last.
pub fn rows(workspace: &str, records: &[Value], inputs: &Inputs, now: i64) -> Vec<Value> {
    let in_review: HashSet<&str> = records
        .iter()
        .filter(|r| text(r, "kind") == Some("review"))
        .filter(|r| r.get("archivedAt").is_none_or(Value::is_null))
        .filter_map(|r| text(r, "parentId"))
        .collect();
    // A coordinator works while any of its open sub-threads does.
    let coordinators: HashSet<&str> =
        records.iter().filter(|r| r.get(crate::threads::COORDINATOR) == Some(&Value::Bool(true))).filter_map(|r| text(r, "id")).collect();
    let team_working: HashSet<&str> = records
        .iter()
        .filter(|r| r.get("archivedAt").is_none_or(Value::is_null))
        .filter(|r| text(r, "id").and_then(|id| inputs.live.get(id)).is_some_and(|l| l.working))
        .filter_map(|r| text(r, "parentId"))
        .filter(|parent| coordinators.contains(parent))
        .collect();
    let git = GIT.locked().clone();
    let mut holds = HOLDS.locked();
    let hold = holds.entry(workspace.to_string()).or_default();
    let ids: HashSet<&str> = records.iter().filter_map(|r| text(r, "id")).collect();
    hold.retain(&ids);
    let mut out: Vec<(Group, i64, Value)> = Vec::new();
    for record in records {
        let Some(id) = text(record, "id") else { continue };
        let mut live = inputs.live.get(id).copied().unwrap_or_default();
        live.working |= team_working.contains(id);
        let questions = inputs.questions.get(id).copied().unwrap_or(0);
        let waiting_on_you = live.approval || questions > 0;
        let kept = git.get(&(workspace.to_string(), id.to_string())).map(|(git, _)| git.clone());
        let has_changes = kept.as_ref().is_some_and(Git::has_changes);
        let badges = inputs.badges.get(id);
        // A plugin that knows the work landed (a squash merge on the forge, say) says so on its badge.
        let merged = badges.into_iter().flatten().any(|b| b.get("merged") == Some(&Value::Bool(true)));
        let needs_you = text(record, "needsYou");
        let reviewed = in_review.contains(id);
        let archived = record.get("archivedAt").is_some_and(|a| !a.is_null());
        // What it waits on in the background, once no turn runs (watch1): a
        // watch is the thread still working, so it counts as Working everywhere.
        let watching = inputs.watching.get(id).filter(|_| !live.working && !archived);
        let working = live.working || watching.is_some();
        let last_working_at = hold.observe(id, working, now);
        let touched_at =
            [last_working_at, time_of(record, "lastWorkedAt").or(time_of(record, "lastActiveAt")), time_of(record, "createdAt"), relisted_at(record)]
                .into_iter()
                .flatten()
                .max();
        let group = if archived {
            Group::Archived
        } else {
            activity_of(
                working,
                waiting_on_you,
                has_changes,
                record.get("pinned").and_then(Value::as_bool) == Some(true),
                needs_you.is_some(),
                reviewed,
                last_working_at,
                touched_at,
                now,
            )
        };
        if group == Group::Working {
            hold.working_since.entry(id.to_string()).or_insert(now);
        } else {
            hold.working_since.remove(id);
        }
        let recency = match group {
            Group::Working => hold.working_since.get(id).copied().or(touched_at),
            Group::Archived => time_of(record, "archivedAt"),
            _ => touched_at,
        }
        .unwrap_or(0);
        let worked = record.get("workedMs").and_then(Value::as_i64).unwrap_or(0);
        let mut row = Map::new();
        row.insert("id".into(), json!(id));
        row.insert("group".into(), json!(group.wire()));
        let held = last_working_at.is_some_and(|at| now - at < WORKING_HOLD_MS);
        row.insert("working".into(), json!(working || held));
        // What it watches rides along with working, so the row can say so.
        if let Some(w) = watching {
            row.insert("watching".into(), w.to_json());
        }
        // What it left running with nobody waiting on it: a note, whatever the thread is doing.
        if let Some(up) = inputs.left_up.get(id).filter(|_| !archived) {
            row.insert("leftUp".into(), up.to_json());
        }
        row.insert("waitingOnYou".into(), json!(waiting_on_you));
        if live.asleep && !live.working && !archived {
            row.insert("asleep".into(), json!(true));
        }
        row.insert("questions".into(), json!(questions));
        row.insert("hasChanges".into(), json!(has_changes));
        row.insert("merged".into(), json!(merged || kept.as_ref().is_some_and(Git::landed)));
        row.insert("inReview".into(), json!(reviewed));
        if let Some(ci) = inputs.ci.get(id) {
            row.insert("ci".into(), ci.clone());
        }
        let mut status = status_of(needs_you, questions, waiting_on_you, kept.as_ref(), merged, worked);
        // The running turn is banked each minute, so what it adds counts from the last bank.
        if let (Some(since), true) = (hold.working_since.get(id), live.working && status["kind"] == "worked") {
            let banked = time_of(record, "lastWorkedAt").unwrap_or(0);
            status["since"] = json!((*since).max(banked));
        }
        row.insert("status".into(), status);
        if let Some(git) = &kept {
            let mut git = git.to_json();
            // Each landing's tags with their release pipelines as last read.
            if let Some(landings) = git.get_mut("landings").and_then(Value::as_array_mut) {
                for landing in landings {
                    let (repo, dir) = (text(landing, "repo").unwrap_or_default().to_string(), text(landing, "dir").unwrap_or_default().to_string());
                    let tags: Vec<String> =
                        landing.get("tags").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
                    let pipelines: Vec<Value> = tags
                        .iter()
                        .filter_map(|tag| {
                            let mut p = crate::ci::tag_pipeline(&repo, &dir, tag)?;
                            p["tag"] = json!(tag);
                            Some(p)
                        })
                        .collect();
                    if !pipelines.is_empty() {
                        landing["pipelines"] = json!(pipelines);
                    }
                }
            }
            // Other open threads it meets (the overlap radar), thread against thread.
            if let Some((overlaps, checked_at)) = crate::overlap::of(workspace, id).filter(|_| !archived) {
                git["overlaps"] = json!(overlaps.iter().map(crate::overlap::Overlap::to_json).collect::<Vec<_>>());
                git["overlapsCheckedAt"] = json!(checked_at);
            }
            row.insert("git".into(), git);
        }
        if let Some(badges) = badges {
            row.insert("badges".into(), json!(badges));
        }
        if let Some(model) = inputs.tuning.get(id).filter(|m| m.is_object()) {
            row.insert("model".into(), model.clone());
        }
        out.push((group, recency, Value::Object(row)));
    }
    out.sort_by(|a, b| a.0.cmp(&b.0).then(b.1.cmp(&a.1)));
    out.into_iter().map(|(_, _, row)| row).collect()
}

/// The soonest moment a hold in [workspace] runs out, so a client knows
/// when to read again without a change of its own; None when none is held.
pub fn next_regroup(workspace: &str, now: i64) -> Option<i64> {
    let holds = HOLDS.locked();
    holds.get(workspace)?.last_working.values().map(|at| at + WORKING_HOLD_MS).filter(|ends| *ends > now).min()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, extra: Value) -> Value {
        let mut r =
            json!({"id": id, "title": id, "createdAt": "2026-01-01T00:00:00.000Z", "worktrees": [{"folder": "/r", "path": "/w", "branch": "b"}]});
        for (k, v) in extra.as_object().unwrap() {
            r[k] = v.clone();
        }
        r
    }

    #[test]
    fn the_group_is_what_the_thread_is_doing() {
        let now = 1_000_000_000;
        assert_eq!(activity_of(true, false, false, false, true, false, None, None, now), Group::Working);
        assert_eq!(activity_of(false, true, false, false, false, false, None, None, now), Group::Working, "blocked is live work");
        assert_eq!(activity_of(false, false, false, false, false, false, Some(now - 5_000), None, now), Group::Working, "held");
        assert_eq!(activity_of(false, false, false, false, true, false, Some(now - 7_000), None, now), Group::NeedsYou);
        assert_eq!(activity_of(false, false, true, true, false, true, None, None, now), Group::InReview);
        assert_eq!(activity_of(false, false, true, true, false, false, None, None, now), Group::Pinned);
        assert_eq!(activity_of(false, false, true, false, false, false, None, Some(now - 1000), now), Group::Recent);
        assert_eq!(activity_of(false, false, true, false, false, false, None, Some(now - RECENT_MS), now), Group::WithChanges);
        assert_eq!(activity_of(false, false, false, false, false, false, None, None, now), Group::Idle);
    }

    #[test]
    fn worktrees_add_up_and_distances_are_the_furthest() {
        let git = Git::of(&[
            json!({"worktree": true, "changed": 2, "added": 10, "deleted": 1, "ahead": 1, "behind": 0, "base": "main", "behindBase": 3, "conflictFiles": ["a.rs"]}),
            json!({"worktree": true, "changed": 1, "added": 5, "deleted": 0, "ahead": 4, "behind": 2, "base": "main", "behindBase": 1}),
            json!({"worktree": false, "changed": 9, "added": 99}),
            json!({"worktree": true, "error": "missing"}),
        ]);
        assert_eq!(
            git,
            Git {
                changed: 3,
                added: 15,
                deleted: 1,
                ahead: 4,
                behind: 2,
                base: Some("main".into()),
                behind_base: 3,
                conflict_files: vec!["a.rs".into()],
                landed_in: vec![],
                landings: vec![],
            }
        );
        assert!(git.has_changes());
        assert!(Git { added: 3, ..Git::default() }.has_changes(), "committed lines not merged");
        assert!(!Git::default().has_changes());
    }

    #[test]
    fn a_landing_carries_its_repo_and_its_tags_become_pipeline_targets() {
        let landing = json!({"in": "origin/main", "commit": "e1f1c58", "tags": ["v0.4.25-stable"]});
        let checkout = json!({"worktree": true, "folder": "/ws/command-slate", "path": "/wt/cs", "branch": "feature/x", "ahead": 1, "landedIn": "origin/main", "landing": landing});
        let git = Git::of(std::slice::from_ref(&checkout));
        assert_eq!(git.to_json()["landings"][0]["repo"], "command-slate");
        assert_eq!(git.to_json()["landings"][0]["dir"], "/wt/cs");
        let targets = ci_targets_of(&[checkout]);
        assert_eq!(targets.iter().map(|t| t.branch.as_str()).collect::<Vec<_>>(), ["feature/x", "refs/tags/v0.4.25-stable"]);
        assert_eq!(targets[1].tag_name(), Some("v0.4.25-stable"));
    }

    #[test]
    fn a_thread_lands_when_every_worktree_with_work_has_landed() {
        let landed =
            json!({"worktree": true, "base": "main", "ahead": 2, "added": 9, "behindBase": 4, "conflictFiles": ["a.rs"], "landedIn": "origin/main"});
        let untouched = json!({"worktree": true, "base": "main"});
        let git = Git::of(&[landed.clone(), untouched.clone(), json!({"worktree": true, "landedIn": "v2"})]);
        assert_eq!(git.landed_in, vec!["origin/main".to_string(), "v2".into()]);
        assert!(!git.has_changes(), "landed work is nothing left to merge");
        let status = status_of(None, 0, false, Some(&git), false, 0);
        assert_eq!(status, json!({"kind": "merged"}), "landed beats behind and conflicting");
        assert_eq!(git.to_json()["landedIn"], json!(["origin/main", "v2"]));
        assert_eq!(status_of(None, 0, true, Some(&git), false, 0)["kind"], "waiting", "what waits on the operator still comes first");

        let open = json!({"worktree": true, "base": "main", "ahead": 1, "added": 3});
        assert!(!Git::of(&[landed.clone(), open]).landed(), "another repo's work is still to land");
        let dirty = json!({"worktree": true, "changed": 1, "landedIn": "main"});
        assert!(!Git::of(&[dirty]).landed(), "uncommitted files are new work");
        assert!(!Git::of(&[untouched]).landed());
        assert!(Git::of(&[untouched_main(), landed]).landed(), "a main checkout is never the thread's alone");
    }

    fn untouched_main() -> Value {
        json!({"worktree": false, "changed": 5, "ahead": 3})
    }

    #[test]
    fn the_status_line_says_the_first_that_applies() {
        let git = Git { ahead: 2, added: 5, base: Some("main".into()), behind_base: 1, ..Git::default() };
        assert_eq!(status_of(Some("Pick one"), 0, false, Some(&git), false, 0)["kind"], "needsYou");
        assert_eq!(status_of(None, 2, true, Some(&git), false, 0), json!({"kind": "questions", "count": 2}));
        assert_eq!(status_of(None, 0, true, Some(&git), false, 0), json!({"kind": "waiting"}));
        assert_eq!(status_of(None, 0, false, Some(&git), false, 0), json!({"kind": "behindBase", "base": "main", "count": 1}));
        let ready = Git { behind_base: 0, ..git.clone() };
        assert_eq!(status_of(None, 0, false, Some(&ready), true, 0), json!({"kind": "ready", "ahead": 2}));
        assert_eq!(status_of(None, 0, false, None, true, 0), json!({"kind": "merged"}));
        // Merged, then main merged in: ahead of its upstream, nothing against the base.
        let landed = Git { ahead: 4, base: Some("main".into()), ..Git::default() };
        assert_eq!(status_of(None, 0, false, Some(&landed), true, 0), json!({"kind": "merged"}));
        assert_eq!(status_of(None, 0, false, Some(&landed), false, 42), json!({"kind": "worked", "millis": 42}));
        assert_eq!(status_of(None, 0, false, None, false, 42), json!({"kind": "worked", "millis": 42}));
    }

    #[test]
    fn git_is_read_when_missing_or_stale_and_once_at_a_time() {
        let ws = "/ws-due-test";
        let now = 10_000_000;
        let records = vec![record("a", json!({})), record("b", json!({})), record("plain", json!({"worktrees": []}))];
        let ids = |due: &[Value]| due.iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        let none = HashSet::new();
        assert_eq!(ids(&take_due_git(ws, &records, &none, false, now)), ["a", "b"], "a thread in the main checkouts has none of its own");
        assert!(take_due_git(ws, &records, &none, false, now).is_empty(), "being read");
        keep_git(ws, "a", Git::default(), now);
        keep_git(ws, "b", Git::default(), now);
        assert!(take_due_git(ws, &records, &none, false, now + GIT_FRESH_WORKING_MS).is_empty());
        let working = HashSet::from(["b".to_string()]);
        assert_eq!(ids(&take_due_git(ws, &records, &working, false, now + GIT_FRESH_WORKING_MS)), ["b"], "a working thread goes stale sooner");
        assert_eq!(ids(&take_due_git(ws, &records, &none, false, now + GIT_FRESH_MS)), ["a"]);
        assert_eq!(ids(&take_due_git(ws, &records, &none, true, now)), ["a", "b"], "fresh reads every one");
    }

    #[test]
    fn rows_come_in_the_sidebars_order_with_their_facts() {
        let ws = "/ws-rows-test";
        let now = crate::questions::now_ms();
        let records = vec![
            record("idle", json!({})),
            record("changes", json!({})),
            record("asked", json!({"needsYou": "Which one?"})),
            record("live", json!({})),
            record("review", json!({"kind": "review", "parentId": "changes"})),
            record("gone", json!({"archivedAt": "2026-01-02T00:00:00.000Z"})),
            record("ticketed", json!({"pinned": true})),
        ];
        keep_git(ws, "changes", Git { changed: 1, ..Git::default() }, now);
        let mut inputs = Inputs::default();
        inputs.live.insert("live".into(), Live { working: true, approval: false, asleep: true });
        inputs.live.insert("idle".into(), Live { asleep: true, ..Live::default() });
        inputs.questions.insert("live".into(), 1);
        inputs.tuning.insert("live".into(), json!({"provider": "claude", "model": "opus", "effort": "high"}));
        inputs.badges.insert("ticketed".into(), vec![json!({"plugin": "issues", "label": "ENG-1", "text": "Fix it", "merged": true})]);
        let rows = rows(ws, &records, &inputs, now);
        let order: Vec<(&str, &str)> = rows.iter().map(|r| (r["id"].as_str().unwrap(), r["group"].as_str().unwrap())).collect();
        assert_eq!(
            order,
            [
                ("asked", "needsYou"),
                ("live", "working"),
                ("changes", "inReview"),
                ("ticketed", "pinned"),
                ("idle", "idle"),
                ("review", "idle"),
                ("gone", "archived"),
            ]
        );
        let live = &rows[1];
        assert_eq!(live["waitingOnYou"], true);
        // Asleep is a quiet chat's word: never a working thread's.
        assert_eq!(live.get("asleep"), None);
        assert_eq!(rows.iter().find(|r| r["id"] == "idle").unwrap()["asleep"], true);
        assert_eq!(live["status"], json!({"kind": "questions", "count": 1}));
        assert_eq!(live["model"], json!({"provider": "claude", "model": "opus", "effort": "high"}));
        let ticketed = rows.iter().find(|r| r["id"] == "ticketed").unwrap();
        assert_eq!(ticketed["badges"][0]["text"], "Fix it");
        assert_eq!(ticketed["merged"], true);
        assert_eq!(ticketed["status"]["kind"], "merged");
        assert_eq!(rows.iter().find(|r| r["id"] == "changes").unwrap()["git"]["changed"], 1);

        // Its turn over, the live thread stays under Working for the hold.
        inputs.live.clear();
        inputs.questions.clear();
        let again = super::rows(ws, &records, &inputs, now + 1_000);
        assert_eq!(again[1]["id"], "live");
        assert_eq!(again[1]["group"], "working");
        assert!(next_regroup(ws, now + 1_000).is_some());
        let later = super::rows(ws, &records, &inputs, now + WORKING_HOLD_MS + 1);
        assert_ne!(later.iter().find(|r| r["id"] == "live").unwrap()["group"], "working");
    }

    #[test]
    fn a_coordinator_works_while_a_sub_thread_does() {
        let ws = "/ws-coordinator-test";
        let now = crate::questions::now_ms();
        let records = vec![
            record("lead", json!({"coordinator": true})),
            record("a", json!({"parentId": "lead", "ownWorktrees": true})),
            record("b", json!({"parentId": "lead", "ownWorktrees": true})),
            record("plain", json!({})),
            record("review", json!({"kind": "review", "parentId": "plain"})),
        ];
        let row = |rows: &[Value], id: &str| rows.iter().find(|r| r["id"] == id).unwrap().clone();
        let mut inputs = Inputs::default();
        inputs.live.insert("b".into(), Live { working: true, ..Live::default() });
        inputs.live.insert("review".into(), Live { working: true, ..Live::default() });
        let rows = rows(ws, &records, &inputs, now);
        assert_eq!(row(&rows, "lead")["group"], "working");
        assert_eq!(row(&rows, "lead")["working"], true);
        assert_eq!(row(&rows, "a")["working"], false);
        // Only a coordinator takes on its children's turns.
        assert_ne!(row(&rows, "plain")["group"], "working");

        // When the last one stops, the coordinator holds Working as any thread does, then leaves it.
        inputs.live.clear();
        assert_eq!(row(&super::rows(ws, &records, &inputs, now + 1_000), "lead")["group"], "working");
        assert_ne!(row(&super::rows(ws, &records, &inputs, now + WORKING_HOLD_MS + 1), "lead")["group"], "working");
    }

    #[test]
    fn a_thread_made_a_coordinator_works_while_its_sub_thread_does() {
        let dir = std::env::temp_dir().join(format!("cs-engine-converted-coordinator-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        crate::threads::seed_threads(
            &dir,
            r#"[{"id":"t-lead","title":"Lead","dir":"t-lead","createdAt":"2026-01-01T00:00:00.000Z"},
                {"id":"t-sub","title":"Sub","dir":"t-sub","parentId":"t-lead","ownWorktrees":true,"createdAt":"2026-01-01T00:00:00.000Z"}]"#,
        );
        let ws = "/ws-converted-coordinator-test";
        let now = crate::questions::now_ms();
        let mut inputs = Inputs::default();
        inputs.live.insert("t-sub".into(), Live { working: true, ..Live::default() });
        let lead = |records: &[Value]| rows(ws, records, &inputs, now).into_iter().find(|r| r["id"] == "t-lead").unwrap();
        // Before the operator converts it, a plain parent does not take on its sub-thread's turn.
        assert_ne!(lead(&crate::threads::read_threads(&dir).unwrap())["group"], "working");
        crate::threads::set_coordinator(&dir, "t-lead").unwrap();
        let converted = lead(&crate::threads::read_threads(&dir).unwrap());
        assert_eq!(converted["group"], "working");
        assert_eq!(converted["working"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn watch(count: usize, label: &str, since: i64) -> Watching {
        Watching { count, agents: 0, label: label.into(), since }
    }

    #[test]
    fn what_a_thread_left_up_is_noted_and_never_working() {
        let ws = "/ws-left-up-test";
        let now = crate::questions::now_ms();
        let records = vec![record("server", json!({})), record("turning", json!({}))];
        let row = |rows: &[Value], id: &str| rows.iter().find(|r| r["id"] == id).unwrap().clone();
        let mut inputs = Inputs::default();
        inputs.left_up.insert("server".into(), watch(1, "npm run dev", now - 3_600_000));
        inputs.live.insert("turning".into(), Live { working: true, ..Live::default() });
        inputs.left_up.insert("turning".into(), watch(2, "storybook", now));
        let rows = super::rows(ws, &records, &inputs, now);
        let server = row(&rows, "server");
        assert_eq!((server["working"].clone(), server["leftUp"]["label"].clone()), (json!(false), json!("npm run dev")));
        assert_ne!(server["group"], "working");
        assert!(server.get("watching").is_none());
        // On a turn it is working for the turn, and the note rides along.
        assert_eq!((row(&rows, "turning")["group"].clone(), row(&rows, "turning")["leftUp"]["count"].clone()), (json!("working"), json!(2)));
    }

    #[test]
    fn a_thread_that_watches_is_working_and_says_what_it_watches() {
        let ws = "/ws-watching-test";
        let now = crate::questions::now_ms();
        let records = vec![record("quiet", json!({})), record("watcher", json!({})), record("turning", json!({})), record("asked", json!({}))];
        let row = |rows: &[Value], id: &str| rows.iter().find(|r| r["id"] == id).unwrap().clone();
        let mut inputs = Inputs::default();
        inputs.watching.insert("watcher".into(), watch(1, "deploy log", now - 240_000));
        // On a turn: Working for the turn, and the turn is what the row says.
        inputs.live.insert("turning".into(), Live { working: true, ..Live::default() });
        inputs.watching.insert("turning".into(), watch(1, "tail", now));
        // Waiting on the operator wins over the watch.
        inputs.questions.insert("asked".into(), 1);
        inputs.watching.insert("asked".into(), watch(2, "logs", now));
        let rows = rows(ws, &records, &inputs, now);
        let order: Vec<(&str, &str)> = rows.iter().map(|r| (r["id"].as_str().unwrap(), r["group"].as_str().unwrap())).collect();
        assert_eq!(order, [("watcher", "working"), ("turning", "working"), ("asked", "working"), ("quiet", "idle")]);
        let watcher = row(&rows, "watcher");
        assert_eq!(watcher["working"], true, "a watch spins the row");
        assert_eq!(watcher["watching"], json!({"count": 1, "label": "deploy log", "since": now - 240_000}));
        assert_eq!(watcher["status"]["kind"], "worked");
        assert_eq!(watcher["status"].get("since"), None, "a watch banks no turn time");
        assert_eq!(row(&rows, "turning").get("watching"), None);
        assert_eq!(row(&rows, "turning")["status"]["kind"], "worked");
        let asked = row(&rows, "asked");
        assert_eq!(asked["status"]["kind"], "questions");
        assert_eq!(asked["watching"]["count"], 2);

        // Its turn just ended and it watches: still Working.
        inputs.live.clear();
        let after = super::rows(ws, &records, &inputs, now + 1_000);
        assert_eq!(row(&after, "turning")["group"], "working");
        assert_eq!(row(&after, "turning")["working"], true);
        assert_eq!(row(&after, "turning")["watching"]["label"], "tail");
        // The watch over, it is a thread like any other: the hold after it, then with the recent.
        inputs.watching.clear();
        let held = super::rows(ws, &records, &inputs, now + 2_000);
        assert_eq!(row(&held, "watcher")["group"], "working");
        assert_eq!(row(&held, "watcher").get("watching"), None);
        let over = super::rows(ws, &records, &inputs, now + 2_000 + WORKING_HOLD_MS);
        assert_eq!(row(&over, "watcher")["group"], "recent");
        assert_eq!(row(&over, "watcher")["working"], false);
        assert_eq!(row(&over, "watcher")["status"]["kind"], "worked");
    }
}
