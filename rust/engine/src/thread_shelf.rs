//! Threads out of the main list (shelf1): snoozed until a time, or tidied
//! away once finished. Both are marks on the record of the top thread, as a
//! pin is, and its sub-threads and the attempts asked for in it go with it.
//! Neither archives: no turn stops, and no chat, worktree or branch changes.
//!
//! A snooze ends at its time, read off the wall clock so a sleeping computer
//! or a restarted engine wakes it late rather than never; when something in
//! the family newly waits on the operator (what already waited as it was
//! snoozed does not count); or when a turn fails. The mark is taken off as it
//! ends, so a clock put back never snoozes it again.
//!
//! Tidying is Settings > Threads' choice: after its pull requests merge, or
//! after so many days quiet. [kept] and [Work::keeps] are what always stays.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::ci::MergeRequest;
use crate::questions::dart_time_ms;
use crate::threads::{self, WriteError};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREAD_KEPT, ERROR_UNKNOWN_THREAD};
use crate::worktrees;

/// `{until, at, over}`: when it comes back and when it was asked (epoch ms),
/// and what already waited on the operator then.
pub const SNOOZED: &str = "snoozed";
/// `{at, why, active, days?, request?}`: when it was tidied away, why, and
/// the last activity its family had then ([last_stamp]).
pub const TIDIED: &str = "tidied";
/// `{at, why}`: when it last came back, which its place in the list counts from.
pub const RELISTED: &str = "relisted";
/// When the operator last said it stays (a restore, an unpin): quiet counts from here.
pub const KEPT_AT: &str = "keptAt";
/// When its last turn failed; gone when the next one starts.
pub const FAILED_AT: &str = "failedAt";

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;

/// The furthest a thread is snoozed.
const SNOOZE_MOST_MS: i64 = 366 * DAY_MS;

/// How far the clock may read before the moment a thread was snoozed without
/// having been put back.
const CLOCK_SLACK_MS: i64 = 2 * 60_000;

/// How long a merged thread stays in the list after its last activity.
pub const MERGED_QUIET_MS: i64 = HOUR_MS;

/// What the running chats and the panes say of one thread.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Now {
    /// On a turn, watching background work, with a turn queued or a goal
    /// under way, being set up, or with a run or terminal in its worktrees.
    pub working: bool,
    /// What waits on the operator, one id each: questions, repo requests, tool approvals.
    pub waiting: Vec<String>,
}

pub type Lives = HashMap<String, Now>;

fn text<'a>(r: &'a Value, key: &str) -> Option<&'a str> {
    r.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn id_of(r: &Value) -> &str {
    text(r, "id").unwrap_or_default()
}

fn marked(r: &Value, key: &str) -> bool {
    r.get(key).is_some_and(|v| !v.is_null())
}

fn open(r: &Value) -> bool {
    !marked(r, "archivedAt")
}

/// The thread [record] rides under in the list: its parent, else the thread
/// whose chat asked for it as an attempt.
fn above(record: &Value) -> Option<&str> {
    text(record, "parentId").or_else(|| text(record, threads::ATTEMPT_ROOT))
}

/// The open thread [thread_id] is listed under, itself when none is. A loop
/// ends at the first thread seen again.
pub fn root_of<'a>(records: &'a [Value], thread_id: &str) -> Option<&'a Value> {
    let find = |id: &str| records.iter().find(|r| id_of(r) == id);
    let mut at = find(thread_id)?;
    let mut seen = HashSet::from([id_of(at)]);
    while let Some(up) = above(at).and_then(find).filter(|up| open(up) == open(at)) {
        if !seen.insert(id_of(up)) {
            break;
        }
        at = up;
    }
    Some(at)
}

/// [root] and every open thread listed under it, itself first.
pub fn family<'a>(records: &'a [Value], root: &'a Value) -> Vec<&'a Value> {
    let mut out = vec![root];
    let mut seen = HashSet::from([id_of(root)]);
    let mut at = 0;
    while let Some(parent) = out.get(at).copied() {
        at += 1;
        for r in records.iter().filter(|r| open(r) && above(r) == Some(id_of(parent))) {
            if seen.insert(id_of(r)) {
                out.push(r);
            }
        }
    }
    out
}

fn roots_with<'a>(records: &'a [Value], key: &'a str) -> impl Iterator<Item = &'a Value> {
    records.iter().filter(move |r| open(r) && marked(r, key))
}

/// Every id whose [Now] [settle] reads: the families that are off the list.
pub fn shelved_ids(records: &[Value]) -> Vec<String> {
    let mut out: Vec<String> = roots_with(records, SNOOZED)
        .chain(roots_with(records, TIDIED))
        .flat_map(|root| family(records, root))
        .map(|r| id_of(r).to_string())
        .collect();
    out.sort();
    out.dedup();
    out
}

/// What waits on the operator in [family], one id each; a failed turn's leads with `failed:`.
fn needs(family: &[&Value], lives: &Lives) -> Vec<String> {
    family
        .iter()
        .flat_map(|r| {
            let id = id_of(r);
            let mut out: Vec<String> = lives.get(id).map(|n| n.waiting.iter().map(|w| format!("waiting:{id}:{w}")).collect()).unwrap_or_default();
            out.extend(text(r, "needsYou").map(|note| format!("needsYou:{id}:{note}")));
            out.extend(r.get(FAILED_AT).and_then(Value::as_i64).map(|at| format!("failed:{id}:{at}")));
            out
        })
        .collect()
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Snooze {
    until: i64,
    at: i64,
    over: Vec<String>,
}

impl Snooze {
    fn of(record: &Value) -> Option<Snooze> {
        let v = record.get(SNOOZED)?.as_object()?;
        let n = |key: &str| v.get(key).and_then(Value::as_i64);
        let over = v.get("over").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
        // One without a time it can read is over, never for good.
        Some(Snooze { until: n("until").unwrap_or(0), at: n("at").unwrap_or(0), over })
    }

    fn to_json(&self) -> Value {
        let mut out = json!({"until": self.until, "at": self.at});
        if !self.over.is_empty() {
            out["over"] = json!(self.over);
        }
        out
    }

    /// Why it ends at [now] with [needs] waiting, if it does.
    fn ends(&self, needs: &[String], now: i64) -> Option<&'static str> {
        let new = || needs.iter().filter(|n| !self.over.contains(n));
        if new().any(|n| n.starts_with("failed:")) {
            return Some("failed");
        }
        if new().next().is_some() {
            return Some("needsYou");
        }
        (now >= self.until).then_some("time")
    }

    /// The same snooze on a clock since put back behind the moment it was
    /// asked: it lasts as long as was asked for from here, not until a date
    /// the wrong clock made.
    fn on_clock(&self, now: i64) -> Option<Snooze> {
        (now + CLOCK_SLACK_MS < self.at).then(|| Snooze { until: now + (self.until - self.at).max(0), at: now, over: self.over.clone() })
    }
}

/// A thread the engine moved between the list and a shelf by itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Moved {
    pub id: String,
    pub title: String,
    /// `tidied` or `list`.
    pub to: &'static str,
    /// Tidied: `merged` or `quiet`. Back: `time`, `needsYou`, `failed` or `activity`.
    pub why: &'static str,
}

impl Moved {
    /// What [record], just tidied by a rule, is told as.
    pub fn tidied(record: &Value) -> Option<Moved> {
        let why = if text(record.get(TIDIED)?, "why") == Some("merged") { "merged" } else { "quiet" };
        Some(moved(record, "tidied", why))
    }

    pub fn to_json(&self) -> Value {
        json!({"threadId": self.id, "title": self.title, "to": self.to, "why": self.why})
    }
}

fn moved(root: &Value, to: &'static str, why: &'static str) -> Moved {
    Moved { id: id_of(root).into(), title: text(root, "title").unwrap_or_default().into(), to, why }
}

/// [r] back in the list, near its top.
fn put_back(r: &mut Map<String, Value>, why: &str, now: i64) {
    r.shift_remove(SNOOZED);
    r.shift_remove(TIDIED);
    r.insert(RELISTED.into(), json!({"at": now, "why": why}));
}

/// Takes the operator's own pin or archive of a thread: it is on no shelf,
/// and one that comes back stays a while.
pub(crate) fn set_down(record: Value, stays: bool, now: i64) -> Value {
    threads::edited(record, |r| {
        r.shift_remove(SNOOZED);
        r.shift_remove(TIDIED);
        if stays {
            r.insert(KEPT_AT.into(), now.into());
        }
    })
}

/// When the family last did anything, or was put in the list.
fn last_activity(family: &[&Value]) -> i64 {
    let time = |r: &Value, key: &str| text(r, key).and_then(dart_time_ms);
    family
        .iter()
        .flat_map(|r| {
            [
                time(r, "lastWorkedAt"),
                time(r, "lastActiveAt"),
                time(r, "createdAt"),
                r.get(KEPT_AT).and_then(Value::as_i64),
                r.get(RELISTED).and_then(|v| v.get("at")).and_then(Value::as_i64),
            ]
        })
        .flatten()
        .max()
        .unwrap_or(0)
}

/// The newest time on the family's records, as written: a zone or clock
/// change moves what a local time reads as, never what it says.
fn last_stamp<'a>(family: &[&'a Value]) -> &'a str {
    family.iter().flat_map(|r| ["lastWorkedAt", "lastActiveAt", "createdAt"].map(|key| text(r, key))).flatten().max().unwrap_or_default()
}

/// What has to change for [root] at [now], as its record is then.
enum Change {
    Back(&'static str),
    Clock(Snooze),
}

fn change(records: &[Value], root: &Value, lives: &Lives, now: i64) -> Option<Change> {
    let family = family(records, root);
    let needs = needs(&family, lives);
    if let Some(snooze) = Snooze::of(root) {
        if let Some(why) = snooze.ends(&needs, now) {
            return Some(Change::Back(why));
        }
        return snooze.on_clock(now).map(Change::Clock);
    }
    let tidied = root.get(TIDIED)?;
    if !needs.is_empty() {
        return Some(Change::Back("needsYou"));
    }
    let busy = family.iter().any(|r| lives.get(id_of(r)).is_some_and(|n| n.working) || r.get("pinned") == Some(&Value::Bool(true)));
    (busy || last_stamp(&family) > text(tidied, "active").unwrap_or_default()).then_some(Change::Back("activity"))
}

/// Puts back every shelved thread of the workspace whose time has come, that
/// newly needs the operator, or that has gone back to work. [lives] covers
/// [shelved_ids]. Nothing is written when nothing changed.
pub fn settle(workspace_dir: &Path, lives: &Lives, now: i64) -> Result<Vec<Moved>, WriteError> {
    let records = threads::read_threads(workspace_dir).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let due = |records: &[Value]| -> Vec<(usize, Change)> {
        let on = |r: &Value| open(r) && (marked(r, SNOOZED) || marked(r, TIDIED));
        (0..records.len()).filter(|&i| on(&records[i])).filter_map(|i| Some((i, change(records, &records[i], lives, now)?))).collect()
    };
    if due(&records).is_empty() {
        return Ok(Vec::new());
    }
    threads::change_threads(workspace_dir, |records| {
        let mut out = Vec::new();
        for (i, change) in due(records) {
            records[i] = threads::edited(records[i].take(), |r| match &change {
                Change::Back(why) => put_back(r, why, now),
                Change::Clock(snooze) => {
                    r.insert(SNOOZED.into(), snooze.to_json());
                }
            });
            if let Change::Back(why) = change {
                out.push(moved(&records[i], "list", why));
            }
        }
        Ok(out)
    })
}

fn root_at(records: &[Value], thread_id: &str) -> Result<usize, WriteError> {
    let root = root_of(records, thread_id).ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    let id = id_of(root);
    Ok(records.iter().position(|r| id_of(r) == id).unwrap_or_default())
}

/// The ids of [thread_id]'s family in the workspace.
pub fn family_ids(workspace_dir: &Path, thread_id: &str) -> Vec<String> {
    let records = threads::read_threads(workspace_dir).unwrap_or_default();
    let Some(root) = root_of(&records, thread_id) else { return Vec::new() };
    family(&records, root).into_iter().map(|r| id_of(r).to_string()).collect()
}

/// Snoozes [thread_id]'s family until [until]; replies its top thread's
/// record. A pin stays for when it comes back.
pub fn snooze(workspace_dir: &Path, thread_id: &str, until: i64, lives: &Lives, now: i64) -> Result<Value, WriteError> {
    if until <= now || until - now > SNOOZE_MOST_MS {
        return Err((ERROR_BAD_REQUEST, "a thread is snoozed until a time in the next year".into()));
    }
    threads::change_threads(workspace_dir, |records| {
        let at = root_at(records, thread_id)?;
        if !open(&records[at]) {
            return Err((ERROR_BAD_REQUEST, "an archived thread cannot be snoozed".into()));
        }
        let over = needs(&family(records, &records[at]), lives);
        records[at] = threads::edited(records[at].take(), |r| {
            r.shift_remove(TIDIED);
            r.insert(SNOOZED.into(), Snooze { until, at: now, over }.to_json());
        });
        Ok(records[at].clone())
    })
}

/// Puts [thread_id]'s family back in the list, whichever of [marks] it is
/// under; None when it is under none.
fn back(workspace_dir: &Path, thread_id: &str, marks: &[&str], why: &str, now: i64) -> Result<Option<Value>, WriteError> {
    let on = |r: &Value| marks.iter().any(|m| marked(r, m));
    let records = threads::read_threads(workspace_dir).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    if !root_of(&records, thread_id).is_some_and(on) {
        return Ok(None);
    }
    threads::change_threads(workspace_dir, |records| {
        let at = root_at(records, thread_id)?;
        if on(&records[at]) {
            records[at] = threads::edited(records[at].take(), |r| put_back(r, why, now));
        }
        Ok(Some(records[at].clone()))
    })
}

/// The operator puts it back, from [mark]'s shelf; replies its top thread's record.
pub fn bring_back(workspace_dir: &Path, thread_id: &str, mark: &str, now: i64) -> Result<Value, WriteError> {
    if let Some(record) = back(workspace_dir, thread_id, &[mark], "asked", now)? {
        return Ok(record);
    }
    let records = threads::read_threads(workspace_dir).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    Ok(records[root_at(&records, thread_id)?].clone())
}

/// The operator wrote to a thread of the family, or its agent asked for them:
/// back in the list, whichever shelf it was on. Whether it was on one.
pub fn wanted(workspace_dir: &Path, thread_id: &str, why: &'static str, now: i64) -> Result<Option<String>, WriteError> {
    Ok(back(workspace_dir, thread_id, &[SNOOZED, TIDIED], why, now)?.map(|r| id_of(&r).to_string()))
}

/// A turn of [thread_id] started: a tidied family is back, a snoozed one
/// works on out of sight, and its last failure is behind it. The threads whose
/// records changed.
pub fn turn_started(workspace_dir: &Path, thread_id: &str, now: i64) -> Result<Vec<String>, WriteError> {
    let mut out: Vec<String> = back(workspace_dir, thread_id, &[TIDIED], "activity", now)?.map(|r| id_of(&r).to_string()).into_iter().collect();
    let failed = threads::read_threads(workspace_dir).is_ok_and(|all| all.iter().any(|r| id_of(r) == thread_id && marked(r, FAILED_AT)));
    if failed {
        threads::update_thread(workspace_dir, thread_id, |r| {
            threads::edited(r, |r| {
                r.shift_remove(FAILED_AT);
            })
        })?;
        out.push(thread_id.to_string());
    }
    Ok(out)
}

/// [thread_id]'s turn ended in a failure the operator has not seen to.
pub fn turn_failed(workspace_dir: &Path, thread_id: &str, now: i64) -> Result<(), WriteError> {
    threads::update_thread(workspace_dir, thread_id, |r| {
        threads::edited(r, |r| {
            r.insert(FAILED_AT.into(), now.into());
        })
    })
    .map(|_| ())
}

/// Settings > Threads' tidying.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rules {
    pub merged: bool,
    /// Days quiet before a thread goes; None is never.
    pub quiet_days: Option<i64>,
}

impl Rules {
    pub fn any_on(&self) -> bool {
        self.merged || self.quiet_days.is_some()
    }
}

/// What git and the hosts say of one thread's checkouts, read now.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Work {
    pub uncommitted: bool,
    /// Commits that are on no remote and have not landed on origin's trunk.
    pub unpushed: bool,
    /// A checkout that is missing or could not be read: never taken for clean.
    pub unknown: bool,
    /// Work of its own that has landed.
    pub landed: bool,
    /// Work of its own that has not, or a request still open.
    pub unlanded: bool,
    /// When it last landed, where the trunk says.
    pub landed_at: Option<i64>,
    /// The merged request, for the words: `{number, url, saysMergeRequest}`.
    pub request: Option<Value>,
}

impl Work {
    /// Why its work keeps it in the list, whatever the rules say.
    fn keeps(&self) -> Option<&'static str> {
        if self.unknown {
            Some("unknown")
        } else if self.uncommitted {
            Some("uncommitted")
        } else if self.unpushed {
            Some("unpushed")
        } else {
            None
        }
    }
}

/// Why [family]'s marks and chats keep it in the list, whatever the rules
/// say; [asked] by the operator, a failure they have seen does not.
fn kept(family: &[&Value], lives: &Lives, asked: bool) -> Option<&'static str> {
    let any = |f: &dyn Fn(&Value) -> bool| family.iter().any(|r| f(r));
    let setting_up = |r: &Value| {
        marked(r, "preparing")
            || r.get("worktrees").and_then(Value::as_array).into_iter().flatten().any(|w| matches!(text(w, "setupState"), Some("queued" | "running")))
    };
    if any(&|r| !open(r)) {
        Some("archived")
    } else if any(&|r| r.get("pinned") == Some(&Value::Bool(true))) {
        Some("pinned")
    } else if any(&|r| marked(r, SNOOZED)) {
        Some("snoozed")
    } else if any(&|r| lives.get(id_of(r)).is_some_and(|n| n.working) || setting_up(r)) {
        Some("working")
    } else if any(&|r| lives.get(id_of(r)).is_some_and(|n| !n.waiting.is_empty()) || marked(r, "needsYou")) {
        Some("waiting")
    } else if any(&|r| marked(r, threads::ATTEMPT_GROUP)) {
        // One of its attempts is still the operator's to pick.
        Some("waiting")
    } else if any(&|r| marked(r, crate::pr_watch::WATCH)) {
        Some("watching")
    } else if !asked && any(&|r| marked(r, FAILED_AT)) {
        Some("waiting")
    } else {
        None
    }
}

/// Whether [rules] take a family last active at [active], and the mark that
/// says why. [work] is every member's.
fn rule(work: &[&Work], root: &Value, active: i64, rules: Rules, now: i64) -> Option<Value> {
    let landed = work.iter().any(|w| w.landed) && !work.iter().any(|w| w.unlanded);
    // One already put back stays for this merge, and goes for the next.
    let back_at = root.get(RELISTED).and_then(|v| v.get("at")).and_then(Value::as_i64).max(root.get(KEPT_AT).and_then(Value::as_i64));
    let newer = back_at.is_none_or(|back| work.iter().filter_map(|w| w.landed_at).max().is_some_and(|at| at > back));
    if rules.merged && landed && newer && now - active >= MERGED_QUIET_MS {
        let mut mark = json!({"at": now, "why": "merged"});
        if let Some(request) = work.iter().find_map(|w| w.request.clone()) {
            mark["request"] = request;
        }
        return Some(mark);
    }
    let days = rules.quiet_days.filter(|days| now - active >= days * DAY_MS)?;
    Some(json!({"at": now, "why": "quiet", "days": days}))
}

/// The families [rules] could take now, before git is read: each member's
/// id, the top thread's first. [merged] is a cheap word on whether a thread's
/// work may have landed.
pub fn candidates(records: &[Value], lives: &Lives, rules: Rules, merged: impl Fn(&str) -> bool, now: i64) -> Vec<Vec<String>> {
    records
        .iter()
        .filter(|r| open(r) && !marked(r, TIDIED) && root_of(records, id_of(r)).is_some_and(|root| id_of(root) == id_of(r)))
        .map(|root| family(records, root))
        .filter(|family| kept(family, lives, false).is_none())
        .filter(|family| {
            let quiet = now - last_activity(family);
            rules.quiet_days.is_some_and(|days| quiet >= days * DAY_MS)
                || rules.merged && quiet >= MERGED_QUIET_MS && family.iter().any(|r| merged(id_of(r)))
        })
        .map(|family| family.into_iter().map(|r| id_of(r).to_string()).collect())
        .collect()
}

/// Tidies [thread_id]'s family away: when [rules] take it, or as the operator
/// asked with None. Everything that keeps a thread is asked again of the
/// records as they are in the write; [work] is read just before, by member.
/// None when the rules do not take it after all; refused as `threadKept`,
/// with the reason as its message, when the operator's own ask cannot go.
pub fn tidy(
    workspace_dir: &Path,
    thread_id: &str,
    lives: &Lives,
    work: &HashMap<String, Work>,
    rules: Option<Rules>,
    now: i64,
) -> Result<Option<Value>, WriteError> {
    let written = threads::change_threads(workspace_dir, |records| {
        let at = root_at(records, thread_id)?;
        let family = family(records, &records[at]);
        // A sub-thread made since its work was read counts as unread.
        let unread = Work { unknown: true, ..Work::default() };
        let works: Vec<&Work> = family.iter().map(|r| work.get(id_of(r)).unwrap_or(&unread)).collect();
        let keeps = kept(&family, lives, rules.is_none()).or_else(|| works.iter().find_map(|w| w.keeps()));
        if let Some(why) = keeps {
            return Err((ERROR_THREAD_KEPT, why.to_string()));
        }
        let mut mark = match rules {
            None => json!({"at": now, "why": "asked"}),
            Some(rules) => rule(&works, &records[at], last_activity(&family), rules, now).ok_or((ERROR_THREAD_KEPT, "notDue".to_string()))?,
        };
        mark["active"] = last_stamp(&family).into();
        records[at] = threads::edited(records[at].take(), |r| {
            r.shift_remove(RELISTED);
            r.insert(TIDIED.into(), mark);
        });
        Ok(records[at].clone())
    });
    match written {
        Err((ERROR_THREAD_KEPT, _)) if rules.is_some() => Ok(None),
        other => other.map(Some),
    }
}

/// Reads [record]'s checkouts: each of its worktrees, and the repo's own
/// checkout where it works in place. Runs git; nothing is fetched or moved.
/// [request] is the PR/MR last read for a checkout's branch, if any.
pub fn work_of(record: &Value, reads: crate::git::Reads, request: impl Fn(&crate::ci::Target) -> Option<MergeRequest>) -> Work {
    let checkouts = crate::git::thread_checkouts(record, reads);
    let targets = crate::thread_list::ci_targets_of(&checkouts);
    let trees: Vec<&Value> = record.get("worktrees").and_then(Value::as_array).into_iter().flatten().collect();
    // A worktree of a folder no longer on the thread is still its work.
    let unread = trees.iter().any(|w| !checkouts.iter().any(|c| text(c, "path").is_some() && text(c, "path") == text(w, "path")));
    let mut out = Work { unknown: unread, ..Work::default() };
    for c in &checkouts {
        let n = |key: &str| c.get(key).and_then(Value::as_i64);
        let (Some(path), Some(changed)) = (text(c, "path").filter(|_| c.get("error").is_none()), n("changed")) else {
            out.unknown = true;
            continue;
        };
        out.uncommitted |= changed > 0;
        let tree = trees.iter().copied().find(|w| text(w, "path") == Some(path));
        let request = targets.iter().find(|t| t.dir == path && t.tag_name().is_none()).and_then(&request);
        let merged = request.as_ref().filter(|r| r.merged);
        match unpushed(path, tree, merged.and_then(|r| r.head.as_deref())) {
            Some(unpushed) => out.unpushed |= unpushed,
            None => out.unknown = true,
        }
        // What landed in a checkout it shares is not this thread's alone.
        if tree.is_none() {
            continue;
        }
        let landing = c.get("landing");
        let has_work = ["ahead", "added", "deleted"].iter().any(|key| n(key).unwrap_or(0) > 0);
        let landed = landing.is_some() || merged.is_some();
        out.landed |= landed;
        out.unlanded |= request.as_ref().is_some_and(|r| !r.merged) || (has_work && !landed);
        out.landed_at = out.landed_at.max(landing.and_then(|l| l.get("at")).and_then(Value::as_i64));
        if let (Some(r), None) = (merged, &out.request) {
            let mut said = Map::new();
            said.insert("saysMergeRequest".into(), r.says_merge_request.into());
            said.extend(r.number.map(|n| ("number".to_string(), json!(n))));
            said.extend(r.url.clone().map(|u| ("url".to_string(), json!(u))));
            out.request = Some(Value::Object(said));
        }
    }
    out
}

/// Whether the checkout at [path] has commits of the thread's own that exist
/// only here: on no remote, not in the merged request's [head], and not
/// already on origin's trunk (squashed or rebased). A repo with no remote is
/// asked of its own trunk. None when git could not say.
fn unpushed(path: &str, tree: Option<&Value>, head: Option<&str>) -> Option<bool> {
    let git = |args: &[&str]| worktrees::git(path, args, None);
    let exists = |rev: &str| git(&["rev-parse", "--verify", "--quiet", &format!("{rev}^{{commit}}")]).ok;
    if !exists("HEAD") {
        // Nothing was ever committed.
        return git(&["symbolic-ref", "--quiet", "HEAD"]).ok.then_some(false);
    }
    let remotes = git(&["for-each-ref", "--count=1", "--format=x", "refs/remotes"]);
    if !remotes.ok {
        return None;
    }
    let trunk = tree.and_then(|t| text(t, "baseBranch")).map(String::from).unwrap_or_else(|| worktrees::default_branch(path));
    let trunk = if remotes.out().is_empty() { format!("refs/heads/{trunk}") } else { format!("refs/remotes/origin/{trunk}") };
    // The branch it was given, too, when the checkout is on another.
    let own = tree.and_then(|t| text(t, "branch")).map(|b| format!("refs/heads/{b}")).filter(|b| exists(b));
    let cut_at = tree.and_then(|t| text(t, "baseCommit")).filter(|c| exists(c));
    for tip in ["HEAD".to_string()].into_iter().chain(own) {
        let mut args = vec!["rev-list", "--count", &tip, "--not", "--remotes"];
        args.extend(cut_at);
        let count = git(&args);
        let count: u64 = count.ok.then(|| count.out().parse().ok()).flatten()?;
        let merged = |head: &str| exists(head) && git(&["merge-base", "--is-ancestor", &tip, head]).ok;
        if count > 0 && !head.is_some_and(merged) && !worktrees::holds_change(path, &tip, &trunk) {
            return Some(true);
        }
    }
    Some(false)
}

#[cfg(test)]
mod tests;
