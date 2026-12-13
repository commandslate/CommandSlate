//! What the engine tells mods as it happens (ttrig1). Two ways:
//!
//! - The tick's ([TOLD]): `thread.created`, `thread.finished`,
//!   `thread.archived`, `pr.opened`, `pr.merged`, `check.failed` and
//!   `check.passed`, from the workspace's threads as one tick sees them
//!   against the last. A thread seen for the first time tells nothing, so
//!   what was so before the engine looked is never news; only a workspace
//!   looked at before tells a new thread as made.
//! - At once ([IMMEDIATE]): `turn.ended`, `thread.needsYou` and
//!   `run.failed`, from where the engine sees them ([tell_now]), since a
//!   notification half a minute late is no use.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

/// A thread or sub-thread was made: `{threadId, title, teammateId?, repos, parentId?, ticket?}`.
pub const THREAD_CREATED: &str = "thread.created";
/// A thread finished or merged: `{threadId, title, teammateId?}`.
pub const THREAD_FINISHED: &str = "thread.finished";
/// A thread was archived or unarchived: `{threadId, title, archived}`.
pub const THREAD_ARCHIVED: &str = "thread.archived";
/// A request opened for a thread: `{threadId, title, requests: [{repo, url}]}`.
pub const PR_OPENED: &str = "pr.opened";
/// A thread's request merged or its branch landed: `{threadId, title, requests: [{repo, url}]}`.
pub const PR_MERGED: &str = "pr.merged";
/// A thread's branch checks turned failed: `{threadId, title, failing: [name]}`.
pub const CHECK_FAILED: &str = "check.failed";
/// A thread's checks turned green after having failed: `{threadId, title, passing: [name]}`.
pub const CHECK_PASSED: &str = "check.passed";
/// A thread's agent ended a turn: `{threadId, title, status: done|failed|stopped}`.
pub const TURN_ENDED: &str = "turn.ended";
/// A thread began waiting on the operator: `{threadId, title, kind, text}`.
pub const THREAD_NEEDS_YOU: &str = "thread.needsYou";
/// A Run Tools target of a thread exited non-zero: `{threadId, title, target, exitCode}`.
pub const RUN_FAILED: &str = "run.failed";

/// The hooks the tick tells; a mod's answer is not read.
pub const TOLD: [&str; 7] = [THREAD_CREATED, THREAD_FINISHED, THREAD_ARCHIVED, PR_OPENED, PR_MERGED, CHECK_FAILED, CHECK_PASSED];
/// The hooks told as they happen; a mod's answer is not read.
pub const IMMEDIATE: [&str; 3] = [TURN_ENDED, THREAD_NEEDS_YOU, RUN_FAILED];

/// One thread as a tick sees it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Mark {
    pub finished: bool,
    pub requests: usize,
    /// Its checks rolled up, when a reading is kept.
    pub check: Option<&'static str>,
    pub archived: bool,
    pub merged: bool,
    /// Its checks failed and have not passed since: a pass is news only then.
    pub failed_since_pass: bool,
}

/// One workspace's threads as the last tick saw them.
#[derive(Debug, Default)]
pub struct Seen {
    /// Looked at before: a thread new to it is a thread made since.
    looked: bool,
    threads: HashMap<String, Mark>,
}

/// One thread now: its mark, and its record for the payloads.
pub struct Now<'a> {
    pub mark: Mark,
    pub record: &'a Value,
    pub failing: Vec<String>,
    /// Its checks' names, for `check.passed`.
    pub passing: Vec<String>,
}

/// What every thread hook says of [record]: its id, title, and the teammate that started it.
pub fn base(record: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("threadId".into(), record.get("id").cloned().unwrap_or(Value::Null));
    out.insert("title".into(), record.get("title").cloned().unwrap_or(json!("")));
    if let Some(id) = record.get("fromTeammate").and_then(|f| f.get("id")).and_then(Value::as_str) {
        out.insert("teammateId".into(), json!(id));
    }
    out
}

fn requests(record: &Value) -> Value {
    record
        .get("requested")
        .and_then(|q| q.get("requests"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|q| json!({"repo": q.get("repo").cloned().unwrap_or(Value::Null), "url": q.get("url").cloned().unwrap_or(Value::Null)}))
        .collect()
}

fn created(record: &Value) -> Value {
    let mut p = base(record);
    let repos: Vec<Value> = record.get("folders").and_then(Value::as_array).cloned().unwrap_or_default();
    p.insert("repos".into(), Value::Array(repos));
    if let Some(parent) = record.get("parentId").and_then(Value::as_str).filter(|p| !p.is_empty()) {
        p.insert("parentId".into(), json!(parent));
    }
    if let Some(ticket) = record.get("ticket").filter(|t| !t.is_null() && t.as_str() != Some("")) {
        p.insert("ticket".into(), ticket.clone());
    }
    Value::Object(p)
}

/// The hooks to tell, with their payloads, for [now] against [seen]; [seen]
/// becomes [now]. A thread no longer there is forgotten.
pub fn changes(seen: &mut Seen, now: &[Now<'_>]) -> Vec<(&'static str, Value)> {
    let mut out = Vec::new();
    let mut next = HashMap::new();
    for t in now {
        let Some(id) = t.record.get("id").and_then(Value::as_str) else { continue };
        let before = seen.threads.get(id);
        match before {
            None if seen.looked => out.push((THREAD_CREATED, created(t.record))),
            None => {}
            Some(before) => {
                if t.mark.archived != before.archived {
                    let mut p = base(t.record);
                    p.insert("archived".into(), json!(t.mark.archived));
                    out.push((THREAD_ARCHIVED, Value::Object(p)));
                }
                if t.mark.finished && !before.finished {
                    out.push((THREAD_FINISHED, Value::Object(base(t.record))));
                }
                if t.mark.requests > before.requests {
                    let mut p = base(t.record);
                    p.insert("requests".into(), requests(t.record));
                    out.push((PR_OPENED, Value::Object(p)));
                }
                if t.mark.merged && !before.merged {
                    let mut p = base(t.record);
                    p.insert("requests".into(), requests(t.record));
                    out.push((PR_MERGED, Value::Object(p)));
                }
                if t.mark.check == Some("failed") && before.check != Some("failed") {
                    let mut p = base(t.record);
                    p.insert("failing".into(), json!(t.failing));
                    out.push((CHECK_FAILED, Value::Object(p)));
                }
                if t.mark.check == Some("passed") && before.check != Some("passed") && before.failed_since_pass {
                    let mut p = base(t.record);
                    p.insert("passing".into(), json!(t.passing));
                    out.push((CHECK_PASSED, Value::Object(p)));
                }
            }
        }
        // An unread check keeps what was seen.
        let mut mark = t.mark.clone();
        if mark.check.is_none() {
            mark.check = before.and_then(|b| b.check);
        }
        mark.failed_since_pass = match mark.check {
            Some("failed") => true,
            Some("passed") => false,
            _ => before.is_some_and(|b| b.failed_since_pass),
        };
        next.insert(id.to_string(), mark);
    }
    seen.threads = next;
    seen.looked = true;
    out
}

/// [record]'s mark, with [check] its rolled-up checks when read.
pub fn mark_of(record: &Value, check: Option<&'static str>) -> Mark {
    let requests = record.get("requested").and_then(|q| q.get("requests")).and_then(Value::as_array).map_or(0, Vec::len);
    let set = |k: &str| record.get(k).is_some_and(|v| !v.is_null() && v.as_str() != Some(""));
    Mark {
        finished: crate::team_automations::thread_event_status(record) == "finished",
        requests,
        check,
        archived: set("archivedAt"),
        merged: set("mergedAt") || record.get("outcome").and_then(Value::as_str) == Some("merged"),
        failed_since_pass: false,
    }
}

/// Tells the mods subscribed to [hook] that it happened to [thread_id] of
/// [workspace], with [extra] beside the thread's id, title and teammate. All
/// of it off the caller's thread, which may hold the engine's locks; nothing
/// at all when no mod listens or the thread is not the workspace's (a
/// teammate's own chat).
pub fn tell_now(workspace: &Path, thread_id: &str, hook: &'static str, extra: Value) {
    let (workspace, thread_id) = (workspace.to_path_buf(), thread_id.to_string());
    std::thread::spawn(move || {
        let root = crate::plugin_hooks::data_root_of(&workspace);
        if crate::plugin_hooks::subscribers(&root, hook).is_empty() {
            return;
        }
        let records = crate::threads::read_threads(&workspace).unwrap_or_default();
        let Some(record) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id.as_str())) else { return };
        let mut payload = base(record);
        if let Value::Object(extra) = extra {
            payload.extend(extra);
        }
        crate::plugin_hooks::tell(&root, hook, &Value::Object(payload), &workspace.to_string_lossy());
    });
}

/// The workspace and thread a thread agent's [pane] (`<thread dir>/panes/<thread id>`) belongs to.
fn pane_thread(pane: &Path) -> Option<(PathBuf, String)> {
    let thread_id = pane.file_name()?.to_string_lossy().into_owned();
    let thread_dir = pane.parent().filter(|p| p.file_name().is_some_and(|n| n == "panes"))?.parent()?;
    let threads = thread_dir.parent().filter(|p| p.file_name().is_some_and(|n| n == "threads"));
    // A thread kept in the workspace's own folder (`dir: "."`) has no threads/ of its own.
    let workspace = threads.and_then(Path::parent).unwrap_or(thread_dir);
    Some((workspace.to_path_buf(), thread_id))
}

/// `thread.needsYou` for the thread whose agent asks from [pane]: [kind]
/// (`question`, `planApproval`, `permission`, `repoRequest`, `confirm`) and
/// the words the operator is shown.
pub fn needs_you(pane: &Path, kind: &str, text: &str) {
    let Some((workspace, thread_id)) = pane_thread(pane) else { return };
    let kind = if kind == "plan-approval" { "planApproval" } else { kind };
    tell_now(&workspace, &thread_id, THREAD_NEEDS_YOU, json!({"kind": kind, "text": text}));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn now<'a>(record: &'a Value, check: Option<&'static str>, failing: &[&str]) -> Now<'a> {
        Now { mark: mark_of(record, check), record, failing: failing.iter().map(|s| s.to_string()).collect(), passing: vec!["lint".into()] }
    }

    fn hooks(told: &[(&'static str, Value)]) -> Vec<&'static str> {
        told.iter().map(|(h, _)| *h).collect()
    }

    #[test]
    fn a_thread_tells_each_change_once_and_nothing_on_first_sight() {
        let mut seen = Seen::default();
        let done = json!({"id": "t-1", "title": "Fix", "mergedAt": "x", "fromTeammate": {"id": "m-1", "name": "Bo"}});
        assert!(changes(&mut seen, &[now(&done, Some("failed"), &[])]).is_empty(), "what was so before it looked");

        let open = json!({"id": "t-2", "title": "Docs", "folders": ["/code/api"], "parentId": "t-1", "ticket": "COM-9"});
        let told = changes(&mut seen, &[now(&done, None, &[]), now(&open, Some("running"), &[])]);
        assert_eq!(hooks(&told), [THREAD_CREATED], "a thread new to a workspace looked at before was made");
        assert_eq!(told[0].1, json!({"threadId": "t-2", "title": "Docs", "repos": ["/code/api"], "parentId": "t-1", "ticket": "COM-9"}));

        let finished = json!({"id": "t-2", "title": "Docs", "finished": "2026-12-08T10:00:00Z",
            "requested": {"requests": [{"repo": "api", "url": "https://x/1", "dir": "/d"}]}});
        let told = changes(&mut seen, &[now(&done, None, &[]), now(&finished, Some("failed"), &["lint"])]);
        assert_eq!(hooks(&told), [THREAD_FINISHED, PR_OPENED, CHECK_FAILED]);
        assert_eq!(told[1].1["requests"], json!([{"repo": "api", "url": "https://x/1"}]));
        assert_eq!(told[2].1["failing"], json!(["lint"]));
        assert!(told[0].1.get("teammateId").is_none());
        assert!(changes(&mut seen, &[now(&finished, None, &[])]).is_empty(), "nothing new, and an unread check is no change");
        assert!(!seen.threads.contains_key("t-1"), "a thread gone is forgotten");
    }

    #[test]
    fn checks_passing_is_news_only_after_a_failure() {
        let mut seen = Seen::default();
        let t = json!({"id": "t-1", "title": "Fix"});
        changes(&mut seen, &[now(&t, Some("running"), &[])]);
        assert!(changes(&mut seen, &[now(&t, Some("passed"), &[])]).is_empty(), "green with no failure before is no news");
        changes(&mut seen, &[now(&t, Some("failed"), &["lint"])]);
        assert!(changes(&mut seen, &[now(&t, Some("running"), &[])]).is_empty());
        assert!(changes(&mut seen, &[now(&t, None, &[])]).is_empty(), "an unread check keeps the failure");
        let told = changes(&mut seen, &[now(&t, Some("passed"), &[])]);
        assert_eq!(hooks(&told), [CHECK_PASSED], "the re-run went green");
        assert_eq!(told[0].1["passing"], json!(["lint"]));
        assert!(changes(&mut seen, &[now(&t, Some("running"), &[])]).is_empty());
        assert!(changes(&mut seen, &[now(&t, Some("passed"), &[])]).is_empty(), "told once per failure");
    }

    #[test]
    fn a_merge_is_told_once_and_archiving_both_ways() {
        let mut seen = Seen::default();
        let open = json!({"id": "t-1", "title": "Fix", "requested": {"requests": [{"repo": "api", "url": "https://x/1"}]}});
        changes(&mut seen, &[now(&open, None, &[])]);
        let merged =
            json!({"id": "t-1", "title": "Fix", "mergedAt": "2026-12-09", "requested": {"requests": [{"repo": "api", "url": "https://x/1"}]}});
        let told = changes(&mut seen, &[now(&merged, None, &[])]);
        assert_eq!(hooks(&told), [THREAD_FINISHED, PR_MERGED]);
        assert_eq!(told[1].1["requests"], json!([{"repo": "api", "url": "https://x/1"}]));
        let landed = json!({"id": "t-1", "title": "Fix", "mergedAt": "2026-12-09", "outcome": "merged", "archivedAt": "2026-12-10"});
        let told = changes(&mut seen, &[now(&landed, None, &[])]);
        assert_eq!(hooks(&told), [THREAD_ARCHIVED], "merged once, never again");
        assert_eq!(told[0].1["archived"], json!(true));
        let back = json!({"id": "t-1", "title": "Fix", "mergedAt": "2026-12-09", "archivedAt": null});
        assert_eq!(changes(&mut seen, &[now(&back, None, &[])])[0].1["archived"], json!(false));
    }

    #[test]
    fn a_pane_names_its_thread_and_workspace() {
        let ws = Path::new("/data/workspaces/ws");
        assert_eq!(pane_thread(&ws.join("threads/t-1/panes/t-1")), Some((ws.to_path_buf(), "t-1".into())));
        assert_eq!(pane_thread(&ws.join("panes/t-2")), Some((ws.to_path_buf(), "t-2".into())), "a thread kept in the workspace's folder");
        assert_eq!(pane_thread(Path::new("/elsewhere/t-3")), None);
    }
}
