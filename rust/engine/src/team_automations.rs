//! A teammate's automations (tauto1): turns it takes without being asked.
//!
//! Each is a record in its `team.json` entry's `automations`: a name, the
//! prompt its turn carries, and `when` it runs - a schedule (`every` hourly,
//! daily, weekdays or weekly at a local time, or a five-field `cron`) or a
//! local event (`on`: a thread it started finishing or blocking, a failed
//! check on one, a file changing, a mod's `bot.trigger`, or a `webhook`,
//! `crate::webhooks`). `paused` holds one. What has run is kept in `team/<id>/home.json` ([HomeState]): the
//! schedule's last slot, each run and its result, and the triggers refused
//! by who-can-ask. Only the engine writes it.
//!
//! A schedule runs while the engine does, app window or not. A slot missed
//! while the computer was off or asleep runs once when it is back, however
//! many were missed; the first look at a new or changed schedule starts from
//! then, never from the past. Clock changes are [Cron::next_after]'s and
//! [CLOCK_SLACK_MS]'s.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use chrono::{DateTime, Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use serde_json::{json, Map, Value};

use crate::team::{scope_of, HOME_STATE};

/// The events an automation can wait on.
pub const EVENTS: [&str; 6] = ["thread.finished", "thread.blocked", "check.failed", "file.changed", "bot.trigger", crate::webhooks::EVENT];

/// The most runs and refusals a Home keeps.
const KEPT_RUNS: usize = 50;
const KEPT_REFUSED: usize = 30;
const KEPT_ASKS: usize = 10;

/// Webhook deliveries: how many wait for a teammate at once, and per
/// automation the log and the delivery ids remembered.
const WAITING_HOOKS: usize = 20;
const KEPT_DELIVERIES: usize = 20;
const KEPT_SEEN: usize = 500;

/// A run started this long after its slot is a catch-up.
pub const LATE_MS: i64 = 3 * 60_000;

/// How far a schedule's last slot may lie in the future before it counts as a
/// clock that was wrong: within it the schedule waits, so a small correction
/// never runs a slot twice; past it, it starts again from now.
pub const CLOCK_SLACK_MS: i64 = 3_600_000;

/// How long a run may be claimed without its turn being taken, and how long a
/// taken one may show neither work nor reply, before it counts as interrupted
/// (the engine or the computer stopped under it).
pub const CLAIM_MS: i64 = 2 * 60_000;
pub const INTERRUPTED_MS: i64 = 5 * 60_000;

/// A five-field cron spec as sets of the values each field allows.
#[derive(Clone, Debug, PartialEq)]
pub struct Cron {
    minutes: BTreeSet<u32>,
    hours: BTreeSet<u32>,
    days: BTreeSet<u32>,
    months: BTreeSet<u32>,
    weekdays: BTreeSet<u32>,
    any_day: bool,
    any_weekday: bool,
}

fn field(spec: &str, lo: u32, hi: u32, names: &[&str]) -> Result<(BTreeSet<u32>, bool), String> {
    let value = |s: &str| -> Result<u32, String> {
        let s = s.to_ascii_lowercase();
        if let Some(at) = names.iter().position(|n| *n == s) {
            return Ok(at as u32 + lo);
        }
        s.parse::<u32>().map_err(|_| format!("\"{s}\" is not a number"))
    };
    let mut out = BTreeSet::new();
    let star = spec == "*";
    for part in spec.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((r, s)) => (r, s.parse::<u32>().map_err(|_| format!("bad step in \"{part}\""))?),
            None => (part, 1),
        };
        if step == 0 {
            return Err(format!("bad step in \"{part}\""));
        }
        let (a, b) = if range == "*" {
            (lo, hi)
        } else if let Some((a, b)) = range.split_once('-') {
            (value(a)?, value(b)?)
        } else {
            let v = value(range)?;
            (v, if part.contains('/') { hi } else { v })
        };
        if a < lo || b > hi || a > b {
            return Err(format!("\"{part}\" is outside {lo}-{hi}"));
        }
        out.extend((a..=b).step_by(step as usize));
    }
    Ok((out, star))
}

impl Cron {
    pub fn parse(spec: &str) -> Result<Cron, String> {
        let parts: Vec<&str> = spec.split_whitespace().collect();
        if parts.len() != 5 {
            return Err("a cron schedule has five fields: minute hour day month weekday".into());
        }
        const MONTHS: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
        const DAYS: [&str; 7] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
        let (minutes, _) = field(parts[0], 0, 59, &[])?;
        let (hours, _) = field(parts[1], 0, 23, &[])?;
        let (days, any_day) = field(parts[2], 1, 31, &[])?;
        let (months, _) = field(parts[3], 1, 12, &MONTHS)?;
        let (mut weekdays, any_weekday) = field(parts[4], 0, 7, &DAYS)?;
        // Sunday is 0 or 7.
        if weekdays.remove(&7) {
            weekdays.insert(0);
        }
        Ok(Cron { minutes, hours, days, months, weekdays, any_day, any_weekday })
    }

    fn matches(&self, t: &NaiveDateTime) -> bool {
        let day = self.days.contains(&t.day());
        let weekday = self.weekdays.contains(&t.weekday().num_days_from_sunday());
        // As cron has it: with both restricted, either one will do.
        let date = match (self.any_day, self.any_weekday) {
            (true, true) => true,
            (true, false) => weekday,
            (false, true) => day,
            (false, false) => day || weekday,
        };
        self.minutes.contains(&t.minute()) && self.hours.contains(&t.hour()) && self.months.contains(&t.month()) && date
    }

    /// The first minute after [after] it runs at, within a year and a day.
    ///
    /// Where the clocks change, a schedule that names its hours keeps them: a
    /// time the clocks skip runs at the first minute after the gap, and one
    /// they repeat runs the first time only. One for every hour goes by the
    /// hours that pass.
    pub fn next_after<T: TimeZone>(&self, after: &DateTime<T>) -> Option<DateTime<T>> {
        self.next_until(after, None)
    }

    /// [next_after], looking no further than [until].
    fn next_until<T: TimeZone>(&self, after: &DateTime<T>, until: Option<&DateTime<T>>) -> Option<DateTime<T>> {
        let minute = chrono::Duration::minutes(1);
        let named_hours = self.hours.len() < 24;
        // By instants alone: a repeated local time names no single one to set fields on.
        let into = chrono::Duration::seconds(after.second() as i64) + chrono::Duration::nanoseconds(after.nanosecond() as i64);
        let mut t = after.clone() + minute - into;
        let mut before = (t.clone() - minute).naive_local();
        for _ in 0..(367 * 24 * 60) {
            if until.is_some_and(|until| t > *until) {
                return None;
            }
            let local = t.naive_local();
            let skipped = (local - before).num_minutes() - 1;
            if named_hours && (1..=24 * 60).contains(&skipped) && (1..=skipped).any(|n| self.matches(&(before + minute * n as i32))) {
                return Some(t);
            }
            if self.matches(&local) && !(named_hours && is_repeat(&t, &local)) {
                return Some(t);
            }
            before = local;
            t += minute;
        }
        None
    }
}

/// Whether [t], whose local time is [local], is the second time the clocks show it.
fn is_repeat<T: TimeZone>(t: &DateTime<T>, local: &NaiveDateTime) -> bool {
    matches!(t.timezone().from_local_datetime(local), chrono::MappedLocalTime::Ambiguous(first, _) if first != *t)
}

/// What an automation waits for.
#[derive(Clone, Debug, PartialEq)]
pub enum When {
    Schedule { cron: Cron, said: String },
    Event { on: String, filter: Map<String, Value> },
}

/// One automation as its record holds it.
#[derive(Clone, Debug, PartialEq)]
pub struct Automation {
    pub id: String,
    pub name: String,
    pub prompt: String,
    pub when: When,
    pub paused: bool,
    /// The record's `when`, to tell a changed schedule.
    pub key: String,
}

impl Automation {
    /// Whether it waits for a time or an event the engine sees by itself. A
    /// mod's trigger comes from the app, so nothing is waited for without it.
    pub fn waits(&self) -> bool {
        !self.paused && !matches!(&self.when, When::Event { on, .. } if on == "bot.trigger")
    }

    pub fn is_webhook(&self) -> bool {
        matches!(&self.when, When::Event { on, .. } if on == crate::webhooks::EVENT)
    }
}

fn hh_mm(at: &str) -> Result<(u32, u32), String> {
    let at = at.trim();
    let (h, m) = at.split_once(':').unwrap_or(("", at));
    let m: u32 = m.trim().parse().map_err(|_| format!("\"{at}\" is not a time"))?;
    let h: u32 = if h.trim().is_empty() { 0 } else { h.trim().parse().map_err(|_| format!("\"{at}\" is not a time"))? };
    if h > 23 || m > 59 {
        return Err(format!("\"{at}\" is not a time"));
    }
    Ok((h, m))
}

/// [when] as a schedule or an event; refused with why when it is neither.
pub fn parse_when(when: &Value) -> Result<When, String> {
    let m = when.as_object().ok_or("when is an object")?;
    let text = |k: &str| m.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    if let Some(on) = text("on") {
        if !EVENTS.contains(&on) {
            return Err(format!("{on} is not an event; one of {}", EVENTS.join(", ")));
        }
        if on == "file.changed" && text("path").is_none() {
            return Err("file.changed needs a path".into());
        }
        let mut filter = m.clone();
        filter.remove("on");
        return Ok(When::Event { on: on.to_string(), filter });
    }
    if let Some(spec) = text("cron") {
        return Ok(When::Schedule { cron: Cron::parse(spec)?, said: format!("cron {spec}") });
    }
    let every = text("every").ok_or("when needs every, cron or on")?;
    let at = text("at").unwrap_or(if every == "hourly" { "00" } else { "09:00" });
    let (h, mm) = hh_mm(at)?;
    let spec = match every {
        "hourly" => format!("{mm} * * * *"),
        "daily" => format!("{mm} {h} * * *"),
        "weekdays" => format!("{mm} {h} * * 1-5"),
        "weekly" => {
            let day = text("day").unwrap_or("mon").to_ascii_lowercase();
            let day: String = day.chars().take(3).collect();
            format!("{mm} {h} * * {day}")
        }
        other => return Err(format!("{other} is not hourly, daily, weekdays or weekly")),
    };
    let said = match every {
        "hourly" => format!("hourly at :{mm:02}"),
        "weekly" => format!("weekly on {} at {h:02}:{mm:02}", text("day").unwrap_or("mon")),
        other => format!("{other} at {h:02}:{mm:02}"),
    };
    Ok(When::Schedule { cron: Cron::parse(&spec)?, said })
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 40 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// One record of `automations`, checked; the saved shape it is kept in.
pub fn check(raw: &Value) -> Result<Value, String> {
    let m = raw.as_object().ok_or("an automation is an object")?;
    let text = |k: &str| m.get(k).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    let id = text("id");
    if !valid_id(&id) {
        return Err("an automation needs an id of letters, digits, - and _".into());
    }
    let name = text("name");
    if name.is_empty() {
        return Err("an automation needs a name".into());
    }
    let prompt = text("prompt");
    if prompt.is_empty() {
        return Err(format!("{name} needs a prompt"));
    }
    let when = m.get("when").cloned().unwrap_or(Value::Null);
    parse_when(&when).map_err(|why| format!("{name}: {why}"))?;
    let paused = match m.get("paused") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        _ => return Err(format!("{name}: paused is true or false")),
    };
    Ok(json!({"id": id, "name": name, "prompt": prompt, "when": when, "paused": paused}))
}

/// A whole `automations` list, checked, its ids unique.
pub fn check_all(raw: &Value) -> Result<Value, String> {
    let list = raw.as_array().ok_or("automations is a list")?;
    let mut ids = BTreeSet::new();
    let mut out = Vec::new();
    for a in list {
        let a = check(a)?;
        if !ids.insert(a["id"].as_str().unwrap_or_default().to_string()) {
            return Err(format!("two automations share the id {}", a["id"]));
        }
        out.push(a);
    }
    Ok(Value::Array(out))
}

/// The automations a record holds; a damaged one is left out.
pub fn of_record(record: &Map<String, Value>) -> Vec<Automation> {
    let list = record.get("automations").and_then(Value::as_array).cloned().unwrap_or_default();
    list.iter()
        .filter_map(|raw| {
            let a = check(raw).ok()?;
            let when = parse_when(&a["when"]).ok()?;
            Some(Automation {
                id: a["id"].as_str()?.to_string(),
                name: a["name"].as_str()?.to_string(),
                prompt: a["prompt"].as_str()?.to_string(),
                paused: a["paused"].as_bool().unwrap_or(false),
                key: crate::protocol::dart_json(&a["when"]),
                when,
            })
        })
        .collect()
}

/// A slot that is due: the newest one at or before now, and whether the
/// run is late (the app was closed, or busy, at its time).
#[derive(Clone, Debug, PartialEq)]
pub struct Due {
    pub slot_ms: i64,
    pub late: bool,
    /// Slots missed besides this one, which do not run.
    pub skipped: usize,
}

/// Whether [cron] is due at [now]: the first slot after [from_ms] (the last
/// slot run, else when it was first seen) has come. Every slot since then
/// collapses into one run, the newest.
pub fn due<T: TimeZone>(cron: &Cron, from_ms: i64, now: &DateTime<T>) -> Option<Due> {
    let tz = now.timezone();
    // A year of misses says no more than the last one does.
    let from = tz.timestamp_millis_opt(from_ms.max(now.timestamp_millis() - 366 * 24 * 3_600_000)).single()?;
    let first = cron.next_until(&from, Some(now))?;
    let (mut slot, mut skipped) = (first.clone(), 0);
    while let Some(next) = cron.next_until(&slot, Some(now)) {
        slot = next;
        skipped += 1;
    }
    let late = now.timestamp_millis() - first.timestamp_millis() > LATE_MS;
    Some(Due { slot_ms: slot.timestamp_millis(), late, skipped })
}

/// The next time [cron] runs after [now], for the Home's Planned lane.
pub fn next_ms(cron: &Cron, now: &DateTime<Local>) -> Option<i64> {
    cron.next_after(now).map(|t| t.timestamp_millis())
}

// What runs this tick.

/// A thread a teammate started, as an event automation sees it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct SeenThread {
    pub id: String,
    pub title: String,
    /// `finished`, `blocked` or `other`.
    pub status: &'static str,
    /// Its branches' checks rolled up (`ci::State::wire`), when read.
    pub checks: Option<&'static str>,
    /// The names of the checks failing.
    pub failing: Vec<String>,
}

/// What a thread's checks are read on: each worktree's branch, and the
/// branch of each request opened for it.
pub fn thread_ci_targets(record: &Value) -> Vec<crate::ci::Target> {
    let mut targets = Vec::new();
    for w in crate::link_thread_work::worktrees_of(record) {
        let dir = crate::worktrees::spelt_on_disk(&w.dir);
        let repo = Path::new(&dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        targets.push(crate::ci::Target { repo, dir, branch: w.branch, project: false });
    }
    for q in record.get("requested").and_then(|q| q.get("requests")).and_then(Value::as_array).into_iter().flatten() {
        let said = |k: &str| q.get(k).and_then(Value::as_str);
        if let (Some(dir), Some(branch)) = (said("dir"), said("branch")) {
            let repo = said("repo").unwrap_or_default().to_string();
            targets.push(crate::ci::Target { repo, dir: dir.to_string(), branch: branch.to_string(), project: false });
        }
    }
    let mut seen = std::collections::HashSet::new();
    targets.retain(|t| seen.insert((t.dir.clone(), t.branch.clone())));
    targets
}

/// [record]'s status for the thread events: finished once marked so or
/// merged, blocked while it waits on the operator.
pub fn thread_event_status(record: &Value) -> &'static str {
    let said = |k: &str| record.get(k).and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty());
    if said(crate::thread_state::FINISHED) || said("mergedAt") {
        "finished"
    } else if said("needsYou") {
        "blocked"
    } else {
        "other"
    }
}

/// What the world holds now, for [plan].
#[derive(Clone, Debug, Default)]
pub struct Look {
    pub now_ms: i64,
    pub threads: Vec<SeenThread>,
    /// Each watched path's modified time in ms; `None` while it is missing.
    pub files: std::collections::HashMap<String, Option<i64>>,
}

/// An automation that runs now.
#[derive(Clone, Debug, PartialEq)]
pub struct Fire {
    pub automation: Automation,
    /// What started it, in words: the schedule, or the event and its subject.
    pub trigger: String,
    /// What it is about, added under its prompt.
    pub detail: String,
    pub slot_ms: Option<i64>,
    pub late: bool,
    pub skipped: usize,
    /// The webhook delivery it answers, taken off the queue as it starts.
    pub hook: Option<String>,
    /// Its progress once it has run.
    pub progress: Map<String, Value>,
}

/// A rolled-up check state as kept, back as its static word.
fn check_word(said: &str) -> Option<&'static str> {
    ["failed", "running", "pending", "passed", "skipped"].into_iter().find(|w| *w == said)
}

/// The path an automation watches, absolute: relative ones are under [base].
pub fn watched_path(filter: &Map<String, Value>, base: &Path) -> Option<String> {
    let path = filter.get("path").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty())?;
    let path = Path::new(path);
    Some(if path.is_absolute() { path.to_path_buf() } else { base.join(path) }.to_string_lossy().into_owned())
}

/// What runs now of [automations], and the progress kept for those that do
/// not: a new or changed one, or one paused, starts again from now, so what
/// happened before it was looking never runs it. Each automation runs at
/// most once a tick; the events since its last look collapse into it.
pub fn plan(automations: &[Automation], state: &HomeState, look: &Look, base: &Path) -> (Vec<Fire>, Vec<(String, Map<String, Value>)>) {
    let now = Local.timestamp_millis_opt(look.now_ms).single().unwrap_or_else(Local::now);
    let (mut fires, mut quiet) = (Vec::new(), Vec::new());
    for a in automations {
        let old = state.progress(&a.id);
        // Resumed counts as new too, so what passed while paused never runs.
        let was_paused = old.get("paused").and_then(Value::as_bool).unwrap_or(false);
        if a.paused && was_paused {
            continue;
        }
        let fresh = a.paused || was_paused || old.get("key").and_then(Value::as_str) != Some(a.key.as_str());
        let mut progress = Map::new();
        progress.insert("key".into(), json!(a.key));
        if a.paused {
            progress.insert("paused".into(), json!(true));
        }
        match &a.when {
            When::Schedule { cron, said } => {
                let from = old.get("fromMs").and_then(Value::as_i64).filter(|from| !fresh && *from <= look.now_ms + CLOCK_SLACK_MS);
                let Some(from) = from else {
                    progress.insert("fromMs".into(), json!(look.now_ms));
                    quiet.push((a.id.clone(), progress));
                    continue;
                };
                if let Some(d) = due(cron, from, &now) {
                    progress.insert("fromMs".into(), json!(d.slot_ms));
                    fires.push(Fire {
                        automation: a.clone(),
                        trigger: said.clone(),
                        detail: String::new(),
                        slot_ms: Some(d.slot_ms),
                        late: d.late,
                        skipped: d.skipped,
                        hook: None,
                        progress,
                    });
                }
            }
            When::Event { on, filter } if on == "thread.finished" || on == "thread.blocked" => {
                let wanted = if on == "thread.finished" { "finished" } else { "blocked" };
                let only = filter.get("thread").and_then(Value::as_str);
                let seen = old.get("seen").and_then(Value::as_object).cloned().unwrap_or_default();
                let mut now_seen = Map::new();
                let mut hit = Vec::new();
                for t in look.threads.iter().filter(|t| only.is_none_or(|o| o == t.id)) {
                    now_seen.insert(t.id.clone(), json!(t.status));
                    let before = seen.get(&t.id).and_then(Value::as_str);
                    if !fresh && t.status == wanted && before != Some(wanted) {
                        hit.push(t);
                    }
                }
                let changed = seen != now_seen;
                progress.insert("seen".into(), Value::Object(now_seen));
                if hit.is_empty() {
                    if fresh || changed {
                        quiet.push((a.id.clone(), progress));
                    }
                    continue;
                }
                let subject = hit.iter().map(|t| format!("\"{}\" ({})", t.title, t.id)).collect::<Vec<_>>().join(", ");
                fires.push(Fire {
                    automation: a.clone(),
                    trigger: format!("{on}: {subject}"),
                    detail: hit.iter().map(|t| format!("Thread {} \"{}\" is {wanted}.", t.id, t.title)).collect::<Vec<_>>().join("\n"),
                    slot_ms: None,
                    late: false,
                    skipped: 0,
                    hook: None,
                    progress,
                });
            }
            When::Event { on, filter } if on == "check.failed" => {
                let only = filter.get("thread").and_then(Value::as_str);
                let seen = old.get("seen").and_then(Value::as_object).cloned().unwrap_or_default();
                let mut now_seen = Map::new();
                let mut hit = Vec::new();
                for t in look.threads.iter().filter(|t| only.is_none_or(|o| o == t.id)) {
                    // Unread keeps what was seen, so a read that fails is no change.
                    let Some(state) = t.checks.or_else(|| seen.get(&t.id).and_then(Value::as_str).and_then(check_word)) else { continue };
                    now_seen.insert(t.id.clone(), json!(state));
                    if !fresh && t.checks == Some("failed") && seen.get(&t.id).and_then(Value::as_str) != Some("failed") {
                        hit.push(t);
                    }
                }
                let changed = seen != now_seen;
                progress.insert("seen".into(), Value::Object(now_seen));
                if hit.is_empty() {
                    if fresh || changed {
                        quiet.push((a.id.clone(), progress));
                    }
                    continue;
                }
                let subject = hit.iter().map(|t| format!("\"{}\" ({})", t.title, t.id)).collect::<Vec<_>>().join(", ");
                let detail = hit
                    .iter()
                    .map(|t| {
                        format!(
                            "Thread {} \"{}\": checks failed: {}.",
                            t.id,
                            t.title,
                            if t.failing.is_empty() { "see pull_request_failures".into() } else { t.failing.join(", ") }
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                fires.push(Fire {
                    automation: a.clone(),
                    trigger: format!("{on}: {subject}"),
                    detail,
                    slot_ms: None,
                    late: false,
                    skipped: 0,
                    hook: None,
                    progress,
                });
            }
            When::Event { on, filter } if on == "file.changed" => {
                let Some(path) = watched_path(filter, base) else { continue };
                let mtime = look.files.get(&path).cloned().flatten();
                progress.insert("mtime".into(), json!(mtime));
                let before = old.get("mtime").and_then(Value::as_i64);
                if fresh || before == mtime {
                    if fresh || old.get("mtime") != progress.get("mtime") {
                        quiet.push((a.id.clone(), progress));
                    }
                    continue;
                }
                let what = if mtime.is_none() { "was removed" } else { "changed" };
                fires.push(Fire {
                    automation: a.clone(),
                    trigger: format!("{on}: {path}"),
                    detail: format!("{path} {what}."),
                    slot_ms: None,
                    late: false,
                    skipped: 0,
                    hook: None,
                    progress,
                });
            }
            // A mod's trigger and a webhook arrive from outside the tick.
            When::Event { .. } => {
                if fresh {
                    quiet.push((a.id.clone(), progress));
                }
            }
        }
    }
    (fires, quiet)
}

/// What a teammate's Home shows (`teammateHome`): its automations with when
/// each runs next and how it last went, its runs and refused triggers, and
/// the threads it started with their status. [thread_records] are the
/// workspace's threads; one no longer there is left out.
pub fn home_json(record: &Map<String, Value>, state: &HomeState, thread_records: &[Value], now_ms: i64) -> Value {
    let now = Local.timestamp_millis_opt(now_ms).single().unwrap_or_else(Local::now);
    let runs = state.runs();
    let raw = record.get("automations").and_then(Value::as_array).cloned().unwrap_or_default();
    let automations: Vec<Value> = of_record(record)
        .into_iter()
        .map(|a| {
            let mut out = raw.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(a.id.as_str())).cloned().unwrap_or_default();
            if let (When::Schedule { cron, .. }, false) = (&a.when, a.paused) {
                // Due from its last slot, else from now.
                let kept = state.progress(&a.id).get("fromMs").and_then(Value::as_i64);
                let from = kept.filter(|from| *from <= now_ms + CLOCK_SLACK_MS).unwrap_or(now_ms);
                let at = Local.timestamp_millis_opt(from).single().unwrap_or(now);
                if let Some(next) = cron.next_after(&at) {
                    out["nextMs"] = json!(next.timestamp_millis().max(now_ms));
                }
            }
            if let Some(last) = runs.iter().find(|r| r.get("automationId").and_then(Value::as_str) == Some(a.id.as_str())) {
                out["lastRun"] = last.clone();
            }
            out
        })
        .collect();
    let threads: Vec<Value> = record
        .get("threads")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| {
            let id = t.get("threadId").and_then(Value::as_str)?;
            let r = thread_records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(id))?;
            let title =
                r.get("title").and_then(Value::as_str).filter(|s| !s.is_empty()).or_else(|| t.get("title").and_then(Value::as_str)).unwrap_or(id);
            let mut out = json!({"threadId": id, "title": title, "status": thread_event_status(r)});
            if let Some(at) = t.get("startedAt") {
                out["startedAt"] = at.clone();
            }
            if let Some(needs) = r.get("needsYou").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                out["note"] = json!(needs);
            }
            // What its agent said when it filed itself finished: a plain thread's report.
            if let Some(report) = r.get(crate::thread_state::FINISHED).and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                out["report"] = json!(report.trim());
            }
            Some(out)
        })
        .collect();
    json!({"type": "teammateHome", "automations": automations, "runs": runs, "refused": state.refused(), "threads": threads})
}

/// How many things on [record]'s Home wait on the operator besides its chat:
/// the threads it started that are blocked, and the triggers refused.
pub fn home_waiting(workspace_dir: &Path, record: &Map<String, Value>, thread_records: &[Value]) -> usize {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    let blocked = record
        .get("threads")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|t| t.get("threadId").and_then(Value::as_str))
        .filter(|tid| thread_records.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(*tid) && thread_event_status(r) == "blocked"))
        .count();
    let refused = if id.is_empty() { 0 } else { HomeState::read(workspace_dir, id).refused().len() };
    blocked + refused
}

/// The most threads [threads_note] lists.
const NOTE_THREADS: usize = 8;

/// The note ahead of a teammate's turn with the threads it started as they
/// stand, newest first, or None when it has none still there.
pub fn threads_note(record: &Map<String, Value>, thread_records: &[Value]) -> Option<String> {
    let home = home_json(record, &HomeState::default(), thread_records, 0);
    let lines: Vec<String> = home["threads"]
        .as_array()
        .into_iter()
        .flatten()
        .take(NOTE_THREADS)
        .map(|t| {
            let said = |k: &str| t.get(k).and_then(Value::as_str).unwrap_or_default();
            let status = match said("status") {
                "finished" if !said("report").is_empty() => format!("finished: {}", said("report")),
                "finished" => "finished".to_string(),
                "blocked" => format!("blocked: {}", said("note")),
                _ => "working".to_string(),
            };
            format!("- {} \"{}\": {status}", said("threadId"), said("title"))
        })
        .collect();
    if lines.is_empty() {
        return None;
    }
    Some(crate::teammate_chat::render_text(include_str!("../../../prompts/teammates/threads_status.md"), &[("lines", &lines.join("\n"))]))
}

/// The message an automation's turn carries.
pub fn turn_text(name: &str, trigger: &str, prompt: &str, detail: &str, late: bool) -> String {
    let late = if late { " (caught up: it was due while the computer was off or asleep, or the teammate was busy)" } else { "" };
    let detail = if detail.is_empty() { String::new() } else { format!("\n\n{detail}") };
    crate::teammate_chat::render_text(
        include_str!("../../../prompts/teammates/automation_turn.md"),
        &[("name", name), ("trigger", trigger), ("late", late), ("prompt", prompt), ("detail", &detail)],
    )
}

// The Home's state file.

static LOCK: Mutex<()> = Mutex::new(());

fn state_file(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    workspace_dir.join("team").join(teammate_id).join(HOME_STATE)
}

/// `team/<id>/home.json`: per automation its schedule's progress, the runs
/// newest first, and the refused triggers newest first.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct HomeState(pub Map<String, Value>);

impl HomeState {
    pub fn read(workspace_dir: &Path, teammate_id: &str) -> HomeState {
        let raw = fs::read_to_string(state_file(workspace_dir, teammate_id)).unwrap_or_default();
        HomeState(serde_json::from_str::<Value>(&raw).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default())
    }

    fn list(&self, key: &str) -> Vec<Value> {
        self.0.get(key).and_then(Value::as_array).cloned().unwrap_or_default()
    }

    pub fn runs(&self) -> Vec<Value> {
        self.list("runs")
    }

    pub fn refused(&self) -> Vec<Value> {
        self.list("refused")
    }

    /// Automation [id]'s progress: `key` (its `when` as last seen), `fromMs`
    /// (the last slot run, else when it was first seen) and the rest.
    pub fn progress(&self, id: &str) -> Map<String, Value> {
        self.0.get("automations").and_then(|a| a.get(id)).and_then(Value::as_object).cloned().unwrap_or_default()
    }
}

/// Changes [teammate_id]'s Home state with [change], under one lock, and
/// writes it back whole. An outside agent's chat has none.
pub fn update<R>(workspace_dir: &Path, teammate_id: &str, change: impl FnOnce(&mut HomeState) -> R) -> Result<R, String> {
    if scope_of(teammate_id).1.is_some() || teammate_id.contains(['/', '\\']) || teammate_id.contains("..") {
        return Err(format!("no teammate {teammate_id}"));
    }
    let _held = LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut state = HomeState::read(workspace_dir, teammate_id);
    let out = change(&mut state);
    let body = crate::protocol::dart_json_indented(&Value::Object(state.0.clone()));
    crate::workspaces::write_file(&state_file(workspace_dir, teammate_id), &body).map_err(|(_, why)| why)?;
    Ok(out)
}

impl HomeState {
    pub fn set_progress(&mut self, id: &str, progress: Map<String, Value>) {
        let all = self.0.entry("automations").or_insert_with(|| json!({}));
        if let Some(all) = all.as_object_mut() {
            all.insert(id.to_string(), Value::Object(progress));
        }
    }

    /// Drops the progress of automations no longer on the record.
    pub fn keep_only(&mut self, ids: &[&str]) {
        if let Some(all) = self.0.get_mut("automations").and_then(Value::as_object_mut) {
            all.retain(|id, _| ids.contains(&id.as_str()));
        }
        if let Some(all) = self.0.get_mut("webhooks").and_then(Value::as_object_mut) {
            all.retain(|id, _| ids.contains(&id.as_str()));
        }
    }

    fn push(&mut self, key: &str, entry: Value, kept: usize) {
        let mut list = self.list(key);
        list.insert(0, entry);
        list.truncate(kept);
        self.0.insert(key.into(), Value::Array(list));
    }

    pub fn push_run(&mut self, run: Value) {
        self.push("runs", run, KEPT_RUNS);
    }

    /// Changes run [run_id] in place.
    pub fn settle_run(&mut self, run_id: &str, change: impl FnOnce(&mut Map<String, Value>)) {
        let mut list = self.runs();
        if let Some(run) = list.iter_mut().find(|r| r.get("id").and_then(Value::as_str) == Some(run_id)).and_then(Value::as_object_mut) {
            change(run);
        }
        self.0.insert("runs".into(), Value::Array(list));
    }

    /// Whether a run is under way, or claimed: of automation [id], or of any with none named.
    pub fn is_running(&self, id: Option<&str>) -> bool {
        self.runs().iter().any(|r| {
            r.get("status").and_then(Value::as_str) == Some("running")
                && id.is_none_or(|id| r.get("automationId").and_then(Value::as_str) == Some(id))
        })
    }

    pub fn push_refused(&mut self, refused: Value) {
        self.push("refused", refused, KEPT_REFUSED);
    }

    pub fn drop_refused(&mut self, id: &str) {
        let mut list = self.refused();
        list.retain(|r| r.get("id").and_then(Value::as_str) != Some(id));
        self.0.insert("refused".into(), Value::Array(list));
    }

    /// What other teammates sent it that waits for its turn, oldest first (`crate::team_asks`).
    pub fn asks(&self) -> Vec<Value> {
        self.list("asks")
    }

    /// Queues [ask] after the others; past [KEPT_ASKS] the oldest goes.
    pub fn queue_ask(&mut self, ask: Value) {
        let mut list = self.asks();
        list.push(ask);
        let over = list.len().saturating_sub(KEPT_ASKS);
        list.drain(..over);
        self.0.insert("asks".into(), Value::Array(list));
    }

    /// Takes the oldest queued ask off the queue.
    pub fn take_ask(&mut self) -> Option<Value> {
        let mut list = self.asks();
        if list.is_empty() {
            return None;
        }
        let first = list.remove(0);
        self.0.insert("asks".into(), Value::Array(list));
        Some(first)
    }

    // Webhook deliveries (thook1): `hooks` is the queue, oldest first, and
    // `webhooks` each automation's log and the delivery ids it has seen.

    fn webhook(&mut self, automation: &str) -> Option<&mut Map<String, Value>> {
        let all = self.0.entry("webhooks").or_insert_with(|| json!({})).as_object_mut()?;
        all.entry(automation).or_insert_with(|| json!({})).as_object_mut()
    }

    /// Keeps [entry] at the top of [automation]'s log. The same refusal again
    /// is counted on the last line, so nobody can push the rest out with it.
    pub fn note_delivery(&mut self, automation: &str, entry: Map<String, Value>) {
        let Some(hook) = self.webhook(automation) else { return };
        let mut log = hook.get("log").and_then(Value::as_array).cloned().unwrap_or_default();
        let outcome = entry.get("outcome").and_then(Value::as_str).unwrap_or_default().to_string();
        let refusal = !matches!(outcome.as_str(), "waiting" | "started" | "dropped");
        match log.first_mut().and_then(Value::as_object_mut).filter(|top| refusal && top.get("outcome") == entry.get("outcome")) {
            Some(top) => {
                let times = top.get("times").and_then(Value::as_u64).unwrap_or(1);
                top.extend(entry);
                top.insert("times".into(), json!(times + 1));
            }
            None => log.insert(0, Value::Object(entry)),
        }
        log.truncate(KEPT_DELIVERIES);
        hook.insert("log".into(), Value::Array(log));
    }

    pub fn deliveries(&self, automation: &str) -> Vec<Value> {
        let log = self.0.get("webhooks").and_then(|w| w.get(automation)).and_then(|w| w.get("log"));
        log.and_then(Value::as_array).cloned().unwrap_or_default()
    }

    /// Queues [hook] unless its delivery id was seen before or too many wait.
    /// The id is kept with the queue, in one write, so neither is lost alone.
    pub fn queue_hook(&mut self, hook: Hook) -> Taken {
        use sha2::Digest;
        let entry = |outcome| crate::webhooks::log_entry(outcome, hook.event.as_deref(), hook.at_ms);
        let seen_as = hook.delivery.map(|id| {
            let sum = sha2::Sha256::digest(id.as_bytes());
            json!(sum.iter().take(12).map(|b| format!("{b:02x}")).collect::<String>())
        });
        let mut seen = self.webhook(hook.automation).and_then(|w| w.get("seen")).and_then(Value::as_array).cloned().unwrap_or_default();
        if seen_as.as_ref().is_some_and(|id| seen.contains(id)) {
            self.note_delivery(hook.automation, entry("duplicate"));
            return Taken::Duplicate;
        }
        let mut waiting = self.list("hooks");
        if waiting.len() >= WAITING_HOOKS {
            self.note_delivery(hook.automation, entry("full"));
            return Taken::Full;
        }
        let id = fresh_id("hook");
        waiting.push(json!({"id": id, "automationId": hook.automation, "event": hook.event, "body": hook.body, "atMs": hook.at_ms}));
        self.0.insert("hooks".into(), Value::Array(waiting));
        if let (Some(id), Some(webhook)) = (seen_as, self.webhook(hook.automation)) {
            seen.push(id);
            let over = seen.len().saturating_sub(KEPT_SEEN);
            seen.drain(..over);
            webhook.insert("seen".into(), Value::Array(seen));
        }
        let mut entry = entry("waiting");
        entry.insert("id".into(), json!(id));
        self.note_delivery(hook.automation, entry);
        Taken::Queued
    }

    /// Takes delivery [id] off the queue, its log line now [outcome]; false when it is not there.
    pub fn settle_hook(&mut self, id: &str, outcome: &str) -> bool {
        let mut waiting = self.list("hooks");
        let Some(at) = waiting.iter().position(|h| h.get("id").and_then(Value::as_str) == Some(id)) else { return false };
        let hook = waiting.remove(at);
        self.0.insert("hooks".into(), Value::Array(waiting));
        let automation = hook.get("automationId").and_then(Value::as_str).unwrap_or_default();
        let log = self.webhook(automation).and_then(|w| w.get_mut("log")).and_then(Value::as_array_mut);
        if let Some(line) = log.and_then(|l| l.iter_mut().find(|l| l.get("id").and_then(Value::as_str) == Some(id))) {
            line["outcome"] = json!(outcome);
        }
        true
    }

    /// The run the oldest delivery starts, and the deliveries whose automation
    /// is paused, changed or gone, which start nothing.
    pub fn next_hook(&self, automations: &[Automation]) -> (Option<Fire>, Vec<String>) {
        let mut dropped = Vec::new();
        for hook in self.list("hooks") {
            let said = |k: &str| hook.get(k).and_then(Value::as_str);
            let Some(id) = said("id") else { continue };
            let Some(a) = automations.iter().find(|a| Some(a.id.as_str()) == said("automationId") && a.is_webhook() && !a.paused) else {
                dropped.push(id.to_string());
                continue;
            };
            let fire = Fire {
                automation: a.clone(),
                trigger: crate::webhooks::EVENT.into(),
                detail: crate::webhooks::detail(said("event"), said("body").unwrap_or_default()),
                slot_ms: None,
                late: false,
                skipped: 0,
                hook: Some(id.to_string()),
                progress: self.progress(&a.id),
            };
            return (Some(fire), dropped);
        }
        (None, dropped)
    }
}

/// A delivery that proved its secret, to be queued.
pub struct Hook<'a> {
    pub automation: &'a str,
    pub event: Option<String>,
    pub body: &'a str,
    /// The sender's name for it, where it gives one.
    pub delivery: Option<&'a str>,
    pub at_ms: i64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Taken {
    Queued,
    Duplicate,
    Full,
}

/// `triggerSources` checked: mod ids, trimmed, each once.
pub fn check_sources(value: &Value) -> Result<Vec<String>, String> {
    let list = value.as_array().ok_or("triggerSources is a list of mod ids")?;
    let mut out: Vec<String> = Vec::new();
    for v in list {
        let id = v.as_str().map(str::trim).unwrap_or_default();
        if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') || id.starts_with('.')
        {
            return Err(format!("{v} is not a mod id"));
        }
        if !out.iter().any(|o| o == id) {
            out.push(id.to_string());
        }
    }
    Ok(out)
}

/// Whether [source] may ask [record]'s teammate for a turn.
pub fn may_trigger(record: &Map<String, Value>, source: &str) -> bool {
    record.get("triggerSources").and_then(Value::as_array).is_some_and(|l| l.iter().any(|s| s.as_str() == Some(source)))
}

/// The unpaused `bot.trigger` automation of [record] that a trigger from
/// [source] for [event] runs: its `source` and `event`, when set, match.
pub fn trigger_automation(record: &Map<String, Value>, source: &str, event: &str) -> Option<Automation> {
    of_record(record).into_iter().find(|a| match &a.when {
        When::Event { on, filter } if on == "bot.trigger" && !a.paused => {
            let fits = |k: &str, said: &str| filter.get(k).and_then(Value::as_str).map(str::trim).is_none_or(|want| want.is_empty() || want == said);
            fits("source", source) && fits("event", event)
        }
        _ => false,
    })
}

/// The most of a mod's text a trigger keeps.
pub const TRIGGER_TEXT_CHARS: usize = 4000;

/// The run a trigger from [source] starts: its matching automation's, else
/// one of its own named for the source; the mod's [text] goes under it.
pub fn trigger_fire(record: &Map<String, Value>, state: &HomeState, source: &str, event: &str, text: &str) -> Fire {
    let automation = trigger_automation(record, source, event).unwrap_or_else(|| Automation {
        id: format!("mod-{source}"),
        name: format!("Asked by {source}"),
        prompt: String::new(),
        when: When::Event { on: "bot.trigger".into(), filter: Map::new() },
        paused: false,
        key: String::new(),
    });
    let progress = state.progress(&automation.id);
    let trigger = if event.is_empty() { format!("bot.trigger: {source}") } else { format!("bot.trigger: {source} {event}") };
    let detail: String = text.chars().take(TRIGGER_TEXT_CHARS).collect();
    Fire { automation, trigger, detail, slot_ms: None, late: false, skipped: 0, hook: None, progress }
}

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// A fresh id for a run or refusal.
pub fn fresh_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let now = chrono::Utc::now().timestamp_millis();
    format!("{prefix}-{now:x}{:x}", SEQ.fetch_add(1, Ordering::Relaxed))
}

/// Sets [paused] on automation [automation_id] of teammate [teammate_id] in
/// `team.json`. Refused when either is missing.
pub fn set_paused(workspace_dir: &Path, teammate_id: &str, automation_id: &str, paused: bool) -> Result<(), String> {
    let record = crate::team_store::record(workspace_dir, teammate_id).map_err(|(_, why)| why)?;
    let mut list = record.get("automations").and_then(Value::as_array).cloned().unwrap_or_default();
    let a = list
        .iter_mut()
        .find(|a| a.get("id").and_then(Value::as_str) == Some(automation_id))
        .and_then(Value::as_object_mut)
        .ok_or_else(|| format!("no automation {automation_id}"))?;
    a.insert("paused".into(), json!(paused));
    let mut values = Map::new();
    values.insert("automations".into(), Value::Array(list));
    crate::team_store::upsert(workspace_dir, Some(teammate_id), &values).map(|_| ()).map_err(|(_, why)| why)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    fn at(y: i32, mo: u32, d: u32, h: u32, mi: u32) -> DateTime<Utc> {
        Utc.with_ymd_and_hms(y, mo, d, h, mi, 0).unwrap()
    }

    fn cron_of(when: Value) -> Cron {
        match parse_when(&when).unwrap() {
            When::Schedule { cron, .. } => cron,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn schedules_read_as_cron() {
        // 2026-12-07 is a Monday.
        let daily = cron_of(json!({"every": "daily", "at": "09:30"}));
        assert_eq!(daily.next_after(&at(2026, 12, 7, 9, 0)), Some(at(2026, 12, 7, 9, 30)));
        assert_eq!(daily.next_after(&at(2026, 12, 7, 9, 30)), Some(at(2026, 12, 8, 9, 30)));
        let hourly = cron_of(json!({"every": "hourly", "at": ":15"}));
        assert_eq!(hourly.next_after(&at(2026, 12, 7, 9, 20)), Some(at(2026, 12, 7, 10, 15)));
        let weekdays = cron_of(json!({"every": "weekdays", "at": "08:00"}));
        assert_eq!(weekdays.next_after(&at(2026, 12, 11, 9, 0)), Some(at(2026, 12, 14, 8, 0)), "Friday after 8 goes to Monday");
        let weekly = cron_of(json!({"every": "weekly", "day": "Thursday", "at": "17:00"}));
        assert_eq!(weekly.next_after(&at(2026, 12, 7, 0, 0)), Some(at(2026, 12, 10, 17, 0)));
        let cron = cron_of(json!({"cron": "*/20 9-10 * * mon-fri"}));
        assert_eq!(cron.next_after(&at(2026, 12, 7, 10, 41)), Some(at(2026, 12, 8, 9, 0)));
        for bad in [
            json!({"every": "monthly"}),
            json!({"cron": "* * *"}),
            json!({"cron": "61 * * * *"}),
            json!({"every": "daily", "at": "25:00"}),
            json!({"on": "deploy.done"}),
            json!({"on": "file.changed"}),
        ] {
            assert!(parse_when(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_missed_schedule_runs_once_and_late() {
        let daily = cron_of(json!({"every": "daily", "at": "09:00"}));
        let from = at(2026, 12, 7, 9, 0).timestamp_millis();
        // Not yet due.
        assert_eq!(due(&daily, from, &at(2026, 12, 8, 8, 59)), None);
        // On time.
        let on_time = due(&daily, from, &at(2026, 12, 8, 9, 1)).unwrap();
        assert_eq!((on_time.slot_ms, on_time.late, on_time.skipped), (at(2026, 12, 8, 9, 0).timestamp_millis(), false, 0));
        // Closed for three days: one run, for the newest slot, marked late.
        let after = due(&daily, from, &at(2026, 12, 11, 12, 0)).unwrap();
        assert_eq!((after.slot_ms, after.late, after.skipped), (at(2026, 12, 11, 9, 0).timestamp_millis(), true, 3));
        // That slot run, nothing more until the next one.
        assert_eq!(due(&daily, after.slot_ms, &at(2026, 12, 11, 18, 0)), None);
    }

    /// Central Europe in 2027: 02:00 becomes 03:00 on 28 March, 03:00 becomes 02:00 on 31 October.
    #[derive(Clone, Copy, Debug)]
    struct Berlin;

    impl TimeZone for Berlin {
        type Offset = chrono::FixedOffset;
        fn from_offset(_: &chrono::FixedOffset) -> Self {
            Berlin
        }
        fn offset_from_local_date(&self, _: &chrono::NaiveDate) -> chrono::MappedLocalTime<chrono::FixedOffset> {
            unreachable!()
        }
        fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> chrono::MappedLocalTime<chrono::FixedOffset> {
            let hours = [2, 1].map(|h| chrono::FixedOffset::east_opt(h * 3600).unwrap());
            let fits: Vec<_> = hours.into_iter().filter(|o| self.offset_from_utc_datetime(&(*local - *o)) == *o).collect();
            match fits[..] {
                [] => chrono::MappedLocalTime::None,
                [one] => chrono::MappedLocalTime::Single(one),
                _ => chrono::MappedLocalTime::Ambiguous(fits[0], fits[1]),
            }
        }
        fn offset_from_utc_date(&self, _: &chrono::NaiveDate) -> chrono::FixedOffset {
            unreachable!()
        }
        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> chrono::FixedOffset {
            let (from, to) = (at(2027, 3, 28, 1, 0).naive_utc(), at(2027, 10, 31, 1, 0).naive_utc());
            chrono::FixedOffset::east_opt(if *utc >= from && *utc < to { 7200 } else { 3600 }).unwrap()
        }
    }

    /// Every slot of [when] from [from], in UTC, looking every half minute as the tick does.
    fn runs_between(when: Value, from: DateTime<Utc>, to: DateTime<Utc>) -> Vec<DateTime<Utc>> {
        let cron = cron_of(when);
        let (mut last, mut now, mut ran) = (from.timestamp_millis(), from, Vec::new());
        while now < to {
            if let Some(d) = due(&cron, last, &now.with_timezone(&Berlin)) {
                assert_eq!((d.late, d.skipped), (false, 0));
                last = d.slot_ms;
                ran.push(Utc.timestamp_millis_opt(d.slot_ms).unwrap());
            }
            now += chrono::Duration::seconds(30);
        }
        ran
    }

    #[test]
    fn a_time_the_clocks_skip_runs_once_after_the_gap() {
        let night = runs_between(json!({"every": "daily", "at": "02:30"}), at(2027, 3, 27, 12, 0), at(2027, 3, 29, 12, 0));
        assert_eq!(night, [at(2027, 3, 28, 1, 0), at(2027, 3, 29, 0, 30)], "03:00 that night, 02:30 the next");
        let hourly = runs_between(json!({"every": "hourly", "at": ":15"}), at(2027, 3, 28, 0, 0), at(2027, 3, 28, 3, 0));
        assert_eq!(hourly, [at(2027, 3, 28, 0, 15), at(2027, 3, 28, 1, 15), at(2027, 3, 28, 2, 15)]);
    }

    #[test]
    fn a_time_the_clocks_repeat_runs_once() {
        let night = runs_between(json!({"every": "daily", "at": "02:30"}), at(2027, 10, 30, 12, 0), at(2027, 11, 1, 12, 0));
        assert_eq!(night, [at(2027, 10, 31, 0, 30), at(2027, 11, 1, 1, 30)]);
        let hourly = runs_between(json!({"every": "hourly", "at": ":15"}), at(2027, 10, 31, 0, 0), at(2027, 10, 31, 3, 0));
        assert_eq!(hourly.len(), 3, "every hour that passes: {hourly:?}");
    }

    #[test]
    fn a_clock_set_back_neither_reruns_a_slot_nor_stalls_the_schedule() {
        let list = automations(json!([{"id": "d", "name": "Daily", "prompt": "p", "when": {"every": "hourly", "at": ":00"}}]));
        let mut state = HomeState::default();
        let nine = Local.with_ymd_and_hms(2026, 12, 7, 9, 0, 0).unwrap().timestamp_millis();
        let (minute, hour) = (60_000, 3_600_000);
        let look = |now_ms| Look { now_ms, ..Default::default() };
        step(&list, &mut state, &look(nine - 5 * minute));
        assert_eq!(step(&list, &mut state, &look(nine)).len(), 1);
        // Corrected by ten minutes: nine o'clock comes again and does not run again.
        assert!(step(&list, &mut state, &look(nine - 10 * minute)).is_empty());
        assert!(step(&list, &mut state, &look(nine)).is_empty());
        assert_eq!(step(&list, &mut state, &look(nine + hour)).len(), 1);
        // It was days ahead: the schedule starts again from now.
        let back = nine - 72 * hour + 30 * minute;
        assert!(step(&list, &mut state, &look(back)).is_empty());
        assert_eq!(step(&list, &mut state, &look(back + 30 * minute)).len(), 1);
    }

    #[test]
    fn automations_are_checked_before_they_are_kept() {
        let good = json!([{"id": "triage", "name": "Morning triage", "prompt": "Triage new issues.", "when": {"every": "weekdays", "at": "09:00"}},
                          {"id": "on-done", "name": "Review", "prompt": "Review it.", "when": {"on": "thread.finished"}, "paused": true}]);
        let kept = check_all(&good).unwrap();
        assert_eq!(kept[0]["paused"], json!(false));
        assert_eq!(kept[1]["paused"], json!(true));
        for bad in [
            json!([{"id": "a", "name": "A", "prompt": "", "when": {"every": "daily"}}]),
            json!([{"id": "a/b", "name": "A", "prompt": "p", "when": {"every": "daily"}}]),
            json!([{"id": "a", "name": "A", "prompt": "p", "when": {"every": "daily"}}, {"id": "a", "name": "B", "prompt": "p", "when": {"every": "daily"}}]),
            json!([{"id": "a", "name": "A", "prompt": "p", "when": {"every": "daily"}, "paused": "yes"}]),
            json!({"id": "a"}),
        ] {
            assert!(check_all(&bad).is_err(), "{bad}");
        }
        let record = json!({"automations": [good[0].clone(), {"id": "broken"}]});
        let found = of_record(record.as_object().unwrap());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].id, "triage");
    }

    fn automations(list: Value) -> Vec<Automation> {
        of_record(json!({"automations": list}).as_object().unwrap())
    }

    /// Plans with [look], then keeps what it says, as the runner does.
    fn step(list: &[Automation], state: &mut HomeState, look: &Look) -> Vec<Fire> {
        let (fires, quiet) = plan(list, state, look, Path::new("/ws"));
        for (id, p) in quiet {
            state.set_progress(&id, p);
        }
        for f in &fires {
            state.set_progress(&f.automation.id, f.progress.clone());
        }
        fires
    }

    #[test]
    fn a_schedule_starts_from_when_it_is_first_seen_and_pausing_skips_ahead() {
        let mut list = automations(json!([{"id": "d", "name": "Daily", "prompt": "p", "when": {"every": "hourly", "at": ":00"}}]));
        let mut state = HomeState::default();
        let hour = 3_600_000;
        let t0 = Local.with_ymd_and_hms(2026, 12, 7, 9, 30, 0).unwrap().timestamp_millis();
        let look = |ms| Look { now_ms: ms, ..Default::default() };
        assert!(step(&list, &mut state, &look(t0)).is_empty(), "first look never runs");
        assert!(step(&list, &mut state, &look(t0 + 10 * 60_000)).is_empty());
        let fired = step(&list, &mut state, &look(t0 + 31 * 60_000));
        assert_eq!(fired.len(), 1);
        assert!(!fired[0].late, "a minute after its slot is on time");
        assert!(step(&list, &mut state, &look(t0 + hour + 60_000)).is_empty(), "a slot runs once");
        // Paused across three slots: none of them runs on resume.
        list[0].paused = true;
        assert!(step(&list, &mut state, &look(t0 + 2 * hour)).is_empty());
        list[0].paused = false;
        assert!(step(&list, &mut state, &look(t0 + 4 * hour + 60_000)).is_empty());
        assert_eq!(step(&list, &mut state, &look(t0 + 5 * hour)).len(), 1);
    }

    #[test]
    fn thread_and_file_events_fire_on_the_change_only() {
        let list = automations(json!([
            {"id": "done", "name": "Review", "prompt": "Review it.", "when": {"on": "thread.finished"}},
            {"id": "spec", "name": "Spec", "prompt": "Re-read it.", "when": {"on": "file.changed", "path": "SPEC.md"}}
        ]));
        let mut state = HomeState::default();
        let thread = |status| SeenThread { id: "t-1".into(), title: "Fix login".into(), status, ..Default::default() };
        let mut look = Look { now_ms: 1, threads: vec![thread("finished")], ..Default::default() };
        look.files.insert("/ws/SPEC.md".into(), Some(100));
        assert!(step(&list, &mut state, &look).is_empty(), "what was so before it looked never runs it");
        look.threads = vec![thread("other"), SeenThread { id: "t-2".into(), title: "Docs".into(), status: "other", ..Default::default() }];
        assert!(step(&list, &mut state, &look).is_empty());
        look.threads[1].status = "finished";
        look.files.insert("/ws/SPEC.md".into(), Some(200));
        let fired = step(&list, &mut state, &look);
        assert_eq!(fired.len(), 2);
        assert!(fired[0].detail.contains("t-2"), "{}", fired[0].detail);
        assert!(!fired[0].detail.contains("t-1"));
        assert_eq!(fired[1].detail, "/ws/SPEC.md changed.");
        assert!(step(&list, &mut state, &look).is_empty(), "nothing new");
    }

    #[test]
    fn a_failed_check_fires_once_when_it_turns_failed() {
        let list = automations(json!([{"id": "ci", "name": "Fix CI", "prompt": "Find what broke.", "when": {"on": "check.failed"}}]));
        let mut state = HomeState::default();
        let thread = |checks: Option<&'static str>, failing: &[&str]| SeenThread {
            id: "t-1".into(),
            title: "Fix login".into(),
            status: "other",
            checks,
            failing: failing.iter().map(|s| s.to_string()).collect(),
        };
        let mut look = Look { now_ms: 1, threads: vec![thread(Some("failed"), &["lint"])], ..Default::default() };
        assert!(step(&list, &mut state, &look).is_empty(), "failing before it looked never runs it");
        look.threads = vec![thread(Some("running"), &[])];
        assert!(step(&list, &mut state, &look).is_empty());
        look.threads = vec![thread(None, &[])];
        assert!(step(&list, &mut state, &look).is_empty(), "an unread branch is no change");
        look.threads = vec![thread(Some("failed"), &["test", "lint"])];
        let fired = step(&list, &mut state, &look);
        assert_eq!(fired.len(), 1);
        assert_eq!(fired[0].detail, "Thread t-1 \"Fix login\": checks failed: test, lint.");
        assert!(fired[0].trigger.starts_with("check.failed: "), "{}", fired[0].trigger);
        assert!(step(&list, &mut state, &look).is_empty(), "still failing is not new");
    }

    #[test]
    fn a_trigger_runs_its_matching_automation_else_one_named_for_its_source() {
        let record = json!({
            "triggerSources": ["issues"],
            "automations": [
                {"id": "off", "name": "Off", "prompt": "p", "when": {"on": "bot.trigger"}, "paused": true},
                {"id": "assigned", "name": "Pick up", "prompt": "Pick it up.", "when": {"on": "bot.trigger", "source": "issues", "event": "issue.assigned"}}
            ]
        });
        let record = record.as_object().unwrap();
        assert!(may_trigger(record, "issues") && !may_trigger(record, "other"));
        let fire = trigger_fire(record, &HomeState::default(), "issues", "issue.assigned", "ENG-1 is yours");
        assert_eq!((fire.automation.id.as_str(), fire.detail.as_str()), ("assigned", "ENG-1 is yours"));
        assert_eq!(fire.trigger, "bot.trigger: issues issue.assigned");
        let other = trigger_fire(record, &HomeState::default(), "issues", "issue.closed", "x");
        assert_eq!((other.automation.id.as_str(), other.automation.name.as_str()), ("mod-issues", "Asked by issues"));
        assert_eq!(check_sources(&json!([" a ", "a", "b.c"])).unwrap(), ["a", "b.c"]);
        assert!(check_sources(&json!([".hidden"])).is_err() && check_sources(&json!("a")).is_err());
    }

    #[test]
    fn a_threads_checks_are_read_on_its_worktrees_and_requests() {
        let record = json!({"requested": {"requests": [
            {"repo": "api", "dir": "/src/api", "branch": "cs/one"},
            {"repo": "api", "dir": "/src/api", "branch": "cs/one"},
            {"repo": "web", "dir": "/src/web"}
        ]}});
        let targets = thread_ci_targets(&record);
        assert_eq!(targets.len(), 1);
        assert_eq!((targets[0].repo.as_str(), targets[0].branch.as_str()), ("api", "cs/one"));
    }

    #[test]
    fn a_home_shows_next_runs_last_runs_and_live_threads() {
        let record = json!({
            "automations": [
                {"id": "d", "name": "Daily", "prompt": "p", "when": {"every": "daily", "at": "09:00"}},
                {"id": "q", "name": "Quiet", "prompt": "p", "when": {"every": "daily", "at": "09:00"}, "paused": true}
            ],
            "threads": [{"threadId": "t-1", "title": "Old title", "startedAt": "2026-12-01T00:00:00.000Z"}, {"threadId": "t-gone", "title": "Gone"}]
        });
        let mut state = HomeState::default();
        state.push_run(json!({"id": "r1", "automationId": "d", "status": "done", "result": "All quiet."}));
        let now = Local.with_ymd_and_hms(2026, 12, 7, 8, 0, 0).unwrap();
        let threads = vec![json!({"id": "t-1", "title": "Fix login", "needsYou": "Which branch?"})];
        let home = home_json(record.as_object().unwrap(), &state, &threads, now.timestamp_millis());
        assert_eq!(home["automations"][0]["nextMs"], json!(Local.with_ymd_and_hms(2026, 12, 7, 9, 0, 0).unwrap().timestamp_millis()));
        assert_eq!(home["automations"][0]["lastRun"]["result"], "All quiet.");
        assert!(home["automations"][1].get("nextMs").is_none(), "a paused one has no next run");
        assert_eq!(home["threads"].as_array().unwrap().len(), 1);
        assert_eq!(home["threads"][0]["title"], "Fix login");
        assert_eq!(home["threads"][0]["status"], "blocked");
        assert_eq!(home["threads"][0]["note"], "Which branch?");
        let ws = std::env::temp_dir().join(format!("cs-home-waiting-{}", std::process::id()));
        let mut record = record.as_object().cloned().unwrap();
        record.insert("id".into(), json!("mate-w"));
        assert_eq!(home_waiting(&ws, &record, &threads), 1, "the blocked thread");
        update(&ws, "mate-w", |s| s.push_refused(json!({"id": "x", "source": "linear", "atMs": 1}))).unwrap();
        assert_eq!(home_waiting(&ws, &record, &threads), 2, "and the refused trigger");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn a_turn_leads_with_the_threads_the_teammate_started() {
        let threads = vec![
            json!({"id": "t-1", "title": "Fix login", "needsYou": "Which branch?"}),
            json!({"id": "t-2", "title": "Docs", "mergedAt": "2026-12-01"}),
            json!({"id": "t-3", "title": "Tests"}),
            // A plain thread (no coordinator) that filed itself finished with its report.
            json!({"id": "t-4", "title": "Export", "finished": "Done: export added, cargo test passes."}),
        ];
        let record = json!({"threads": [{"threadId": "t-1"}, {"threadId": "t-2"}, {"threadId": "t-3"}, {"threadId": "t-4"}, {"threadId": "t-gone"}]});
        let note = threads_note(record.as_object().unwrap(), &threads).unwrap();
        assert!(note.contains("- t-1 \"Fix login\": blocked: Which branch?"), "{note}");
        assert!(note.contains("- t-2 \"Docs\": finished\n"), "{note}");
        assert!(note.contains("- t-3 \"Tests\": working"), "{note}");
        assert!(note.contains("- t-4 \"Export\": finished: Done: export added, cargo test passes."), "{note}");
        assert!(!note.contains("t-gone") && !note.contains("{{"), "{note}");
        assert_eq!(threads_note(json!({"threads": [{"threadId": "t-gone"}]}).as_object().unwrap(), &threads), None);
    }

    #[test]
    fn an_automation_turn_says_where_it_came_from() {
        let text = turn_text("Morning triage", "weekdays at 09:00", "Triage new issues.", "", true);
        assert!(text.starts_with("[Automation \"Morning triage\" · weekdays at 09:00] (caught up"), "{text}");
        assert!(text.ends_with("Triage new issues."), "{text}");
        assert!(!text.contains("{{"), "{text}");
    }

    #[test]
    fn home_state_keeps_the_newest_runs_and_only_for_the_teammate_itself() {
        let ws = std::env::temp_dir().join(format!("cs-home-state-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        for n in 0..(KEPT_RUNS + 3) {
            update(&ws, "mate-1", |s| s.push_run(json!({"id": format!("r{n}"), "status": "running"}))).unwrap();
        }
        update(&ws, "mate-1", |s| {
            s.settle_run(&format!("r{}", KEPT_RUNS + 2), |r| {
                r.insert("status".into(), json!("done"));
            })
        })
        .unwrap();
        let state = HomeState::read(&ws, "mate-1");
        assert_eq!(state.runs().len(), KEPT_RUNS);
        assert_eq!(state.runs()[0]["status"], json!("done"));
        assert!(update(&ws, "mate-1~agent", |_| ()).is_err());
        assert!(update(&ws, "../x", |_| ()).is_err());
        let _ = fs::remove_dir_all(&ws);
    }
}
