//! A space's worktree cleanup rules (wtm6), off until switched on:
//!
//! - clear builds: the build output of a worktree nothing runs in, thread
//!   worktrees included (an install or build makes it again), once its
//!   branch's work has landed on the trunk (locally or on origin, merged,
//!   rebased or squashed) with nothing uncommitted and an hour quiet, or
//!   once it has not changed for N days (0: only once landed);
//! - tidy merged: a leftover (no open thread, nothing running) whose branch
//!   is merged, with nothing uncommitted, unpushed or only in its ignored
//!   files, unchanged for N days, archived (branch kept, restorable) or
//!   deleted.
//!
//! Repos can be skipped. The rules run hourly from the engine and on Run
//! now; a preview lists what would go. Every action goes through the same
//! checks as the Worktrees dialog's buttons, run again at the time. Each run
//! that did something is logged with the bytes it reclaimed. Rules and log
//! live in the space's `worktree-cleanup.json`.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::sync::Locked;
use crate::threads::{self, WriteError};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_UNKNOWN_WORKSPACE};
use crate::worktrees::{self, real_folder, InUse};

const FILE: &str = "worktree-cleanup.json";

/// Runs kept in the log.
const KEPT_RUNS: usize = 30;

const DAY_MS: i64 = 86_400_000;

/// Held across each read-modify-write of a space's file, and across a run,
/// so two runs never act on the same worktree.
static WRITES: Mutex<()> = Mutex::new(());
static RUNS: Mutex<()> = Mutex::new(());

/// What tidy merged does to a match.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tidy {
    Archive,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rules {
    pub clear_builds: bool,
    pub clear_days: i64,
    pub tidy_merged: bool,
    pub tidy_days: i64,
    pub tidy: Tidy,
    pub skip_repos: Vec<String>,
}

impl Default for Rules {
    fn default() -> Self {
        Rules { clear_builds: false, clear_days: 3, tidy_merged: false, tidy_days: 14, tidy: Tidy::Archive, skip_repos: Vec::new() }
    }
}

/// Days a rule waits at least and at most. Clear builds also takes 0: only once landed.
const DAYS: std::ops::RangeInclusive<i64> = 1..=365;

/// How long a landed worktree stays quiet before its builds go, so a thread
/// picked up again right after its merge keeps them.
const LANDED_QUIET_MS: i64 = 3_600_000;

impl Rules {
    /// [value] (as stored or as a client sends it) over the defaults: a missing
    /// or unusable field keeps its default, days are held to [DAYS].
    pub fn from_json(value: &Value) -> Rules {
        let d = Rules::default();
        let rule = |k: &str| value.get(k).cloned().unwrap_or(Value::Null);
        let (clear, tidy) = (rule("clearBuilds"), rule("tidyMerged"));
        let on = |r: &Value| r.get("on").and_then(Value::as_bool);
        let days = |r: &Value| r.get("days").and_then(Value::as_i64).map(|n| n.clamp(*DAYS.start(), *DAYS.end()));
        let clear_days = clear.get("days").and_then(Value::as_i64).map(|n| n.clamp(0, *DAYS.end()));
        Rules {
            clear_builds: on(&clear).unwrap_or(d.clear_builds),
            clear_days: clear_days.unwrap_or(d.clear_days),
            tidy_merged: on(&tidy).unwrap_or(d.tidy_merged),
            tidy_days: days(&tidy).unwrap_or(d.tidy_days),
            tidy: match tidy.get("action").and_then(Value::as_str) {
                Some("delete") => Tidy::Delete,
                _ => Tidy::Archive,
            },
            skip_repos: value
                .get("skipRepos")
                .and_then(Value::as_array)
                .map(|l| l.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default(),
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "clearBuilds": {"on": self.clear_builds, "days": self.clear_days},
            "tidyMerged": {"on": self.tidy_merged, "days": self.tidy_days, "action": if self.tidy == Tidy::Delete { "delete" } else { "archive" }},
            "skipRepos": self.skip_repos,
        })
    }

    pub fn any_on(&self) -> bool {
        self.clear_builds || self.tidy_merged
    }

    fn skips(&self, repo: &str) -> bool {
        let repo = real_folder(repo);
        self.skip_repos.iter().any(|s| real_folder(s) == repo)
    }
}

fn file(ws: &Path) -> PathBuf {
    ws.join(FILE)
}

fn stored(ws: &Path) -> Map<String, Value> {
    fs::read_to_string(file(ws)).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn store(ws: &Path, all: &Map<String, Value>) -> Result<(), WriteError> {
    let text = serde_json::to_string_pretty(all).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, format!("{FILE}: {e}")))?;
    crate::workspaces::write_file(&file(ws), &text)
}

/// [ws]'s rules.
pub fn rules(ws: &Path) -> Rules {
    Rules::from_json(stored(ws).get("rules").unwrap_or(&Value::Null))
}

/// [ws]'s logged runs, newest first.
pub fn activity(ws: &Path) -> Vec<Value> {
    stored(ws).get("activity").and_then(Value::as_array).cloned().unwrap_or_default()
}

fn set_rules(ws: &Path, rules: &Rules) -> Result<(), WriteError> {
    let _held = WRITES.locked();
    let mut all = stored(ws);
    all.insert("rules".into(), rules.to_json());
    store(ws, &all)
}

fn log_run(ws: &Path, run: &Value) -> Result<(), WriteError> {
    let _held = WRITES.locked();
    let mut all = stored(ws);
    let mut list = all.get("activity").and_then(Value::as_array).cloned().unwrap_or_default();
    list.insert(0, run.clone());
    list.truncate(KEPT_RUNS);
    all.insert("activity".into(), list.into());
    store(ws, &all)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64)
}

/// What [rules] would do to a `worktrees` [row], given its build output's
/// size [build] and [now]: "clearBuilds", "archive", "delete" or nothing.
/// Tidy merged goes first: a worktree it takes needs no clear. A row's
/// `landed` is set by [plan] ([worktrees::landed]).
pub fn action_for(rules: &Rules, row: &Value, build: Option<u64>, now: i64) -> Option<&'static str> {
    action_and_why(rules, row, build, now).map(|(action, _)| action)
}

/// [action_for] with why: "landed" or "idle".
fn action_and_why(rules: &Rules, row: &Value, build: Option<u64>, now: i64) -> Option<(&'static str, &'static str)> {
    let flag = |k: &str| row.get(k).and_then(Value::as_bool).unwrap_or(false);
    if flag("primary") || flag("missing") || flag("stray") || flag("live") || flag("preparing") {
        return None;
    }
    let repo = row.get("repo").and_then(Value::as_str).unwrap_or_default();
    if rules.skips(repo) {
        return None;
    }
    // A worktree git cannot date never counts as idle. Idle runs from its
    // last use ([used_at], set by [plan]), not only its last commit: a fresh
    // cut from an old trunk, or a thread chatting without committing, is not idle.
    let changed = row.get("changedAt").and_then(Value::as_i64)?;
    let changed = row.get("usedAt").and_then(Value::as_i64).map_or(changed, |used| used.max(changed));
    let idle_for = |days: i64| now - changed >= days * DAY_MS;
    let leftover = row.get("kept").is_none_or(Value::is_null);
    let clean = !flag("dirty") && row.get("atRisk").is_none_or(Value::is_null) && row.get("unpushed").and_then(Value::as_i64).unwrap_or(0) == 0;
    if rules.tidy_merged && leftover && clean && flag("merged") && row.get("branch").is_some_and(Value::is_string) && idle_for(rules.tidy_days) {
        return Some((if rules.tidy == Tidy::Delete { "delete" } else { "archive" }, "idle"));
    }
    if !rules.clear_builds || build.unwrap_or(0) == 0 {
        return None;
    }
    // Its work is on the trunk and nothing new is under way: the build is done with.
    if flag("landed") && !flag("dirty") && now - changed >= LANDED_QUIET_MS {
        return Some(("clearBuilds", "landed"));
    }
    if rules.clear_days > 0 && idle_for(rules.clear_days) {
        return Some(("clearBuilds", "idle"));
    }
    None
}

fn mtime_ms(path: &Path) -> Option<i64> {
    let at = fs::symlink_metadata(path).ok()?.modified().ok()?;
    Some(at.duration_since(std::time::UNIX_EPOCH).ok()?.as_millis() as i64)
}

fn time_ms(value: Option<&Value>) -> Option<i64> {
    match value? {
        Value::Number(n) => n.as_i64(),
        Value::String(text) => chrono::DateTime::parse_from_rfc3339(text).ok().map(|t| t.timestamp_millis()),
        _ => None,
    }
}

/// When the worktree at [path] was last used, as far as can be told without
/// reading its build output: when it was made (its marker, its `.git` file),
/// git's last checkout or commit in it (its admin HEAD), its top folder
/// changing (an install making node_modules), and its thread's last
/// activity in [records]. The index is left out: a `git status` rewrites it.
fn used_at(path: &str, records: &[Value]) -> Option<i64> {
    let dir = Path::new(path);
    let dot_git = dir.join(".git");
    let admin = fs::read_to_string(&dot_git).ok().and_then(|text| {
        let gitdir = text.lines().find_map(|l| l.strip_prefix("gitdir:"))?.trim().to_string();
        let gitdir = PathBuf::from(gitdir);
        Some(if gitdir.is_absolute() { gitdir } else { dir.join(gitdir) })
    });
    let thread = worktrees::holder(records, path);
    [
        worktrees::read_marker(dir).and_then(|m| time_ms(m.get("createdAt"))),
        mtime_ms(dir),
        mtime_ms(&dot_git),
        admin.and_then(|a| mtime_ms(&a.join("HEAD"))),
        thread.and_then(|t| time_ms(t.get("lastActiveAt"))),
        thread.and_then(|t| time_ms(t.get("lastWorkedAt"))),
    ]
    .into_iter()
    .flatten()
    .max()
}

/// What [rules] would do in [ws] now, one match per worktree.
fn plan(data_root: &Path, ws: &Path, rules: &Rules, in_use: &InUse) -> Result<Vec<Value>, WriteError> {
    let dir = ws.to_string_lossy().into_owned();
    if !rules.any_on() {
        return Ok(Vec::new());
    }
    let listing = worktrees::list_worktrees(data_root, &dir, in_use)?;
    let usage = crate::worktree_usage::usage(data_root, &dir, false).unwrap_or(Value::Null);
    let sizes = |path: &str, key: &str| {
        usage
            .get("worktrees")
            .and_then(Value::as_array)
            .and_then(|l| l.iter().find(|w| w.get("path").and_then(Value::as_str) == Some(path)))
            .and_then(|w| w.get(key).and_then(Value::as_u64))
    };
    let records = threads::read_threads(ws).unwrap_or_default();
    let now = now_ms();
    let mut trunks: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let mut out = Vec::new();
    for row in listing.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
        let path = row.get("path").and_then(Value::as_str).unwrap_or_default();
        let build = sizes(path, "buildBytes");
        let mut row = row.clone();
        if let Some(used) = used_at(path, &records) {
            row["usedAt"] = used.into();
        }
        // Only asked of a worktree the clear could take: it runs git a few times.
        let flag = |k: &str| row.get(k).and_then(Value::as_bool).unwrap_or(false);
        let candidate =
            rules.clear_builds && build.unwrap_or(0) > 0 && !["primary", "missing", "stray", "live", "preparing", "dirty"].iter().any(|k| flag(k));
        let text = |k: &str| row.get(k).and_then(Value::as_str).map(str::to_string);
        if let (true, Some(repo), Some(branch)) = (candidate, text("repo"), text("branch")) {
            let trunk = trunks.entry(repo.clone()).or_insert_with(|| worktrees::default_branch(&repo));
            row["landed"] = worktrees::landed(&repo, &branch, trunk).into();
        }
        let Some((action, why)) = action_and_why(rules, &row, build, now) else { continue };
        let bytes = if action == "clearBuilds" { build } else { sizes(path, "bytes") };
        let mut m = json!({"repo": row["repo"], "path": path, "action": action, "why": why});
        // Shown as when it last changed: its last use, the newer of the two.
        if let (Some(used), Some(changed)) = (row.get("usedAt").and_then(Value::as_i64), row.get("changedAt").and_then(Value::as_i64)) {
            row["changedAt"] = used.max(changed).into();
        }
        for key in ["branch", "changedAt", "threadTitle"] {
            if let Some(v) = row.get(key).filter(|v| !v.is_null()) {
                m[key] = v.clone();
            }
        }
        if let Some(bytes) = bytes {
            m["bytes"] = bytes.into();
        }
        out.push(m);
    }
    Ok(out)
}

/// Carries out [matches] in [ws], each through the dialog's own checks run
/// again now; returns the run as logged (each item with its error, if any).
fn carry_out(data_root: &Path, ws: &Path, matches: Vec<Value>, in_use: &InUse, trigger: &str) -> Value {
    let dir = ws.to_string_lossy().into_owned();
    let mut freed = 0u64;
    let items: Vec<Value> = matches
        .into_iter()
        .map(|mut m| {
            let field = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
            let (repo, path, action) = (field("repo"), field("path"), field("action"));
            let done: Result<u64, String> = match action.as_str() {
                "clearBuilds" => worktrees::clear_build_output(data_root, &dir, &repo, &path, in_use)
                    .map(|r| r.get("bytes").and_then(Value::as_u64).unwrap_or(0))
                    .map_err(|(_, e)| e),
                "archive" => crate::worktree_archive::archive_in(data_root, ws, &repo, &path, in_use)
                    .map(|_| m.get("bytes").and_then(Value::as_u64).unwrap_or(0))
                    .map_err(|(_, e)| e),
                "delete" => worktrees::delete_worktree(data_root, &dir, &repo, &path, in_use)
                    .map(|()| m.get("bytes").and_then(Value::as_u64).unwrap_or(0))
                    .map_err(|(_, e)| e),
                other => Err(format!("{other} is not a cleanup action")),
            };
            match done {
                Ok(bytes) => {
                    freed += bytes;
                    m["bytes"] = bytes.into();
                }
                Err(why) => {
                    m["error"] = why.into();
                    m.as_object_mut().map(|o| o.remove("bytes"));
                }
            }
            m
        })
        .collect();
    json!({"at": now_ms(), "trigger": trigger, "items": items, "bytes": freed})
}

/// Runs [ws]'s rules now as [trigger] ("manual" or "scheduled"): the run,
/// logged when it acted on anything.
pub fn run_rules(data_root: &Path, ws: &Path, in_use: &InUse, trigger: &str) -> Result<Value, WriteError> {
    let _one = RUNS.locked();
    let rules = rules(ws);
    let matches = plan(data_root, ws, &rules, in_use)?;
    let run = carry_out(data_root, ws, matches, in_use, trigger);
    if run.get("items").and_then(Value::as_array).is_some_and(|l| !l.is_empty()) {
        if let Err((_, e)) = log_run(ws, &run) {
            eprintln!("worktrees: could not log the cleanup run: {e}");
        }
    }
    Ok(run)
}

/// `worktreeCleanup`: [op] on the space at [workspace_dir]: "read" (rules
/// and log), "preview" (what the rules would do now), "run" (do it now) or
/// "setRules" (store [new_rules]). Returns the reply body.
pub fn request(data_root: &Path, workspace_dir: &str, op: &str, new_rules: Option<&Value>, in_use: &InUse) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let mut reply = json!({"type": "worktreeCleanup", "workspaceDir": ws.to_string_lossy()});
    match op {
        "read" => {}
        "preview" => reply["matches"] = plan(data_root, &ws, &rules(&ws), in_use)?.into(),
        "run" => reply["ran"] = run_rules(data_root, &ws, in_use, "manual")?,
        "setRules" => {
            let Some(value) = new_rules.filter(|v| v.is_object()) else {
                return Err((ERROR_BAD_REQUEST, "setRules needs rules".into()));
            };
            set_rules(&ws, &Rules::from_json(value))?;
        }
        other => return Err((ERROR_BAD_REQUEST, format!("{other} is not a worktreeCleanup op"))),
    }
    reply["rules"] = rules(&ws).to_json();
    reply["activity"] = activity(&ws).into();
    Ok(reply)
}

/// The spaces whose rules are on, for the engine's hourly run.
pub fn spaces_with_rules(data_root: &Path) -> Vec<PathBuf> {
    threads::workspaces(data_root)
        .unwrap_or_default()
        .iter()
        .filter_map(|w| w.get("workspaceDir").and_then(Value::as_str).map(PathBuf::from))
        .filter(|ws| rules(ws).any_on())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 100 * DAY_MS;

    fn row(extra: Value) -> Value {
        let mut r = json!({"repo": "/r/app", "path": "/wt/a", "primary": false, "missing": false, "locked": false, "live": false, "branch": "feature", "merged": true, "dirty": false, "unpushed": 0, "changedAt": NOW - 30 * DAY_MS});
        r.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        r
    }

    fn on() -> Rules {
        Rules { clear_builds: true, tidy_merged: true, ..Rules::default() }
    }

    #[test]
    fn a_run_archives_a_merged_idle_leftover_clears_an_unmerged_ones_build_and_logs_it() {
        use std::process::Command;
        let sh = |dir: &Path, args: &[&str]| {
            let old = "2020-01-01T00:00:00Z";
            let out = Command::new("git").args(args).current_dir(dir).env("GIT_COMMITTER_DATE", old).env("GIT_AUTHOR_DATE", old).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        let base = std::env::temp_dir().join(format!("cs-cleanup-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let (data_root, repo) = (base.join("data"), base.join("repo"));
        let ws = threads::workspaces_data_root(&data_root).join("demo-1");
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&ws).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join(".gitignore"), "node_modules/\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
        let (merged, open) = (base.join("wt/merged"), base.join("wt/open"));
        fs::create_dir_all(base.join("wt")).unwrap();
        sh(&repo, &["worktree", "add", "-q", "-b", "merged", merged.to_str().unwrap()]);
        sh(&repo, &["worktree", "add", "-q", "-b", "open", open.to_str().unwrap()]);
        fs::write(open.join("work.txt"), "w").unwrap();
        sh(&open, &["add", "."]);
        sh(&open, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "work"]);
        fs::create_dir_all(open.join("node_modules/x")).unwrap();
        fs::write(open.join("node_modules/x/i.js"), vec![1u8; 32 * 1024]).unwrap();
        // Fresh checkouts count as just used: nothing happens to them yet.
        let repo_s = repo.to_string_lossy().into_owned();
        crate::workspaces::seed_workspaces(&data_root, &json!([{"name": "demo", "boardDirName": "demo-1", "folders": [repo_s]}]).to_string());
        set_rules(&ws, &on()).unwrap();
        let run = run_rules(&data_root, &ws, &InUse::default(), "manual").unwrap();
        assert!(run["items"].as_array().unwrap().is_empty(), "fresh checkouts of an old trunk are not idle: {run}");
        set_rules(&ws, &Rules::default()).unwrap();
        // Now age them: their folders, .git files and git's admin entries untouched for years.
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_577_836_800);
        for wt in [&merged, &open] {
            let admin = repo.join(".git/worktrees").join(wt.file_name().unwrap());
            for p in [wt.to_path_buf(), wt.join(".git"), admin.join("HEAD")] {
                fs::File::open(&p).unwrap().set_modified(old).unwrap();
            }
        }
        crate::workspaces::seed_workspaces(&data_root, &json!([{"name": "demo", "boardDirName": "demo-1", "folders": [repo_s]}]).to_string());

        // Off: nothing happens.
        let run = run_rules(&data_root, &ws, &InUse::default(), "manual").unwrap();
        assert!(run["items"].as_array().unwrap().is_empty());
        set_rules(&ws, &on()).unwrap();
        // In use, they are skipped and nothing is stopped; even a clear the
        // rules were handed is refused rather than stopping what runs there.
        let open_s = worktrees::real_folder(&open.to_string_lossy());
        let busy = InUse { cwds: vec![worktrees::real_folder(&merged.to_string_lossy()), open_s.clone()], ..InUse::default() };
        let run = run_rules(&data_root, &ws, &busy, "manual").unwrap();
        assert!(run["items"].as_array().unwrap().is_empty(), "an in-use worktree was acted on: {run}");
        let forced = carry_out(&data_root, &ws, vec![json!({"repo": repo_s, "path": open_s, "action": "clearBuilds"})], &busy, "manual");
        assert!(forced["items"][0]["error"].as_str().is_some_and(|e| e.contains("stop it first")), "{forced}");
        assert!(open.join("node_modules").exists() && merged.exists());
        let run = run_rules(&data_root, &ws, &InUse::default(), "manual").unwrap();
        let items = run["items"].as_array().unwrap();
        let by = |leaf: &str| items.iter().find(|i| i["path"].as_str().unwrap().ends_with(leaf)).unwrap_or_else(|| panic!("{leaf} in {items:?}"));
        assert_eq!(by("/merged")["action"], "archive");
        assert_eq!(by("/open")["action"], "clearBuilds");
        assert!(items.iter().all(|i| i.get("error").is_none()), "{items:?}");
        assert!(!merged.exists());
        assert!(!open.join("node_modules").exists() && open.join("work.txt").exists());
        assert_eq!(crate::worktree_archive::read(&ws).len(), 1);
        assert_eq!(activity(&ws).len(), 1);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rules_are_off_until_switched_on_and_days_are_held_in_range() {
        assert!(!Rules::default().any_on());
        let r = Rules::from_json(&json!({"clearBuilds": {"on": true, "days": -4}, "tidyMerged": {"days": 0, "action": "delete"}}));
        assert!(r.clear_builds && !r.tidy_merged);
        // Clear builds takes 0 (only once landed); tidy waits a day at least.
        assert_eq!((r.clear_days, r.tidy_days, r.tidy), (0, 1, Tidy::Delete));
        assert_eq!(Rules::from_json(&r.to_json()), r);
        assert_eq!(Rules::from_json(&json!({"clearBuilds": {"days": 9999}})).clear_days, 365);
        assert_eq!(Rules::default().clear_days, 3);
    }

    #[test]
    fn a_landed_branchs_build_goes_after_an_hour_quiet_unless_new_work_is_under_way() {
        let hour = LANDED_QUIET_MS;
        // Not merged in git's sense (squashed), so tidy leaves it: only its build goes.
        let landed = |extra: Value| {
            let mut r = row(json!({"merged": false, "landed": true, "changedAt": NOW - 2 * hour}));
            r.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            r
        };
        assert_eq!(action_and_why(&on(), &landed(json!({})), Some(10), NOW), Some(("clearBuilds", "landed")));
        assert_eq!(action_for(&on(), &landed(json!({"changedAt": NOW - hour / 2})), Some(10), NOW), None);
        assert_eq!(action_for(&on(), &landed(json!({"usedAt": NOW - hour / 2})), Some(10), NOW), None);
        assert_eq!(action_for(&on(), &landed(json!({"dirty": true})), Some(10), NOW), None);
        assert_eq!(action_for(&on(), &landed(json!({})), None, NOW), None);
        assert_eq!(action_for(&on(), &landed(json!({"live": true})), Some(10), NOW), None);
        let landed_only = Rules { clear_days: 0, ..on() };
        assert_eq!(action_for(&landed_only, &landed(json!({})), Some(10), NOW), Some("clearBuilds"));
        // Days 0: an idle branch that has not landed keeps its build however old.
        let open = row(json!({"merged": false, "changedAt": NOW - 90 * DAY_MS}));
        assert_eq!(action_for(&landed_only, &open, Some(10), NOW), None);
        assert_eq!(action_and_why(&on(), &open, Some(10), NOW), Some(("clearBuilds", "idle")));
    }

    #[test]
    fn a_merged_clean_idle_leftover_is_tidied_before_its_build_is_cleared() {
        assert_eq!(action_for(&on(), &row(json!({})), Some(10), NOW), Some("archive"));
        let delete = Rules { tidy: Tidy::Delete, ..on() };
        assert_eq!(action_for(&delete, &row(json!({})), Some(10), NOW), Some("delete"));
    }

    #[test]
    fn work_that_lives_only_here_is_never_tidied_only_its_build_cleared() {
        for extra in
            [json!({"dirty": true}), json!({"unpushed": 2}), json!({"merged": false}), json!({"atRisk": {"count": 1}}), json!({"kept": "thread"})]
        {
            assert_eq!(action_for(&on(), &row(extra.clone()), Some(10), NOW), Some("clearBuilds"), "{extra}");
            assert_eq!(action_for(&on(), &row(extra.clone()), None, NOW), None, "{extra}");
        }
    }

    #[test]
    fn a_recent_live_skipped_or_undated_worktree_is_left_alone() {
        let recent = row(json!({"changedAt": NOW - DAY_MS}));
        assert_eq!(action_for(&on(), &recent, Some(10), NOW), None);
        for extra in [json!({"live": true}), json!({"preparing": true}), json!({"primary": true}), json!({"stray": true}), json!({"changedAt": null})]
        {
            assert_eq!(action_for(&on(), &row(extra.clone()), Some(10), NOW), None, "{extra}");
        }
        // Recently used (just cut, or its thread active) though its last commit is old.
        assert_eq!(action_for(&on(), &row(json!({"usedAt": NOW - DAY_MS})), Some(10), NOW), None);
        assert_eq!(action_for(&on(), &row(json!({"usedAt": NOW - 40 * DAY_MS})), Some(10), NOW), Some("archive"));
        let skipping = Rules { skip_repos: vec!["/r/app".into()], ..on() };
        assert_eq!(action_for(&skipping, &row(json!({})), Some(10), NOW), None);
        assert_eq!(action_for(&Rules::default(), &row(json!({})), Some(10), NOW), None);
    }
}
