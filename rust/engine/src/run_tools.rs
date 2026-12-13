// Run Tools across a workspace (runt1): the checkouts a run can start in
// (each repo's main checkout, then each open thread's worktrees), what each
// offers (`cli_host::targets`, the catalog `slatectl run` uses), and the
// dev servers list, every run of the workspace grouped by the thread it was
// started for, the workspace's own first.

use std::path::Path;

use serde_json::{json, Value};

use crate::cli_host::{self, Target};

/// One place a run can start.
#[derive(Clone, Debug, PartialEq)]
pub struct Checkout {
    pub path: String,
    /// The repo's folder name.
    pub repo: String,
    /// The thread whose worktree this is; None for a main checkout.
    pub thread_id: Option<String>,
    pub thread_title: Option<String>,
    pub branch: Option<String>,
}

impl Checkout {
    pub fn to_json(&self, targets: &[Target]) -> Value {
        let mut out = json!({
            "path": self.path,
            "repo": self.repo,
            "targets": targets.iter().map(target_json).collect::<Vec<_>>(),
        });
        for (key, value) in [("threadId", &self.thread_id), ("threadTitle", &self.thread_title), ("branch", &self.branch)] {
            if let Some(v) = value {
                out[key] = json!(v);
            }
        }
        out
    }
}

/// A target as the wire carries it: `Target::to_json` and its stack's name.
pub fn target_json(t: &Target) -> Value {
    let mut v = t.to_json();
    v["stackName"] = json!(t.stack_name());
    v
}

fn leaf(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string())
}

fn text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// A folder as a worktree record names it: forward slashes, lower case.
fn folder_key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// Whether [record] is a thread still open: neither archived nor finished.
fn open(record: &Value) -> bool {
    text(record, "archivedAt").is_none() && text(record, "outcome").is_none()
}

/// The workspace's [folders] as main checkouts, then each open thread's
/// worktrees in the order [records] holds them; a path twice is listed once.
pub fn checkouts(folders: &[String], records: &[Value]) -> Vec<Checkout> {
    let mut out: Vec<Checkout> = Vec::new();
    let mut push = |c: Checkout| {
        if !out.iter().any(|o| crate::threads::same_path(&o.path, &c.path)) {
            out.push(c);
        }
    };
    for folder in folders {
        push(Checkout { path: folder.clone(), repo: leaf(folder), thread_id: None, thread_title: None, branch: None });
    }
    for record in records.iter().filter(|r| open(r)) {
        let Some(id) = text(record, "id") else {
            continue;
        };
        let title = text(record, "title").map(String::from);
        for wt in record.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
            let Some(path) = text(wt, "path") else {
                continue;
            };
            let repo = folders
                .iter()
                .find(|f| text(wt, "folder").is_some_and(|k| folder_key(f) == folder_key(k)))
                .map(|f| leaf(f))
                .unwrap_or_else(|| text(wt, "folder").map(leaf).unwrap_or_else(|| leaf(path)));
            push(Checkout {
                path: path.to_string(),
                repo,
                thread_id: Some(id.to_string()),
                thread_title: title.clone(),
                branch: text(wt, "branch").map(String::from),
            });
        }
    }
    out
}

/// The thread whose checkout holds [dir], from [checkouts].
pub fn thread_of<'a>(checkouts: &'a [Checkout], dir: &str) -> Option<&'a Checkout> {
    checkouts.iter().filter(|c| c.thread_id.is_some() && Path::new(dir).starts_with(&c.path)).max_by_key(|c| c.path.len())
}

/// The target [stack] `project:action` in [targets].
pub fn find<'a>(targets: &'a [Target], stack: &str, project: &str, action: &str) -> Option<&'a Target> {
    targets.iter().find(|t| t.stack == stack && t.project == project && t.action == action)
}

/// A run's pane id: `run-<stack>-<name>-<action>`, then a short mark of the
/// folder it runs in, so one project runs in two checkouts at once.
pub fn pane_id(stack: &str, name: &str, action: &str, dir: &str) -> String {
    let mut hash: u32 = 0x811c_9dc5;
    for b in dir.replace('\\', "/").trim_end_matches('/').to_lowercase().bytes() {
        hash ^= u32::from(b);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    format!("run-{stack}-{}-{}-{:06x}", cli_host::slug(name), cli_host::slug(action), hash & 0xff_ffff)
}

/// The dev servers list's groups: runs started off any thread (the
/// workspace's own) first, then a group per thread in the order its first run
/// started, named by [records]. Within a group, the live runs come first,
/// each kind in start order. [rows] carry `threadId` (empty for none),
/// `running` and `startedAt`.
pub fn groups(rows: Vec<Value>, records: &[Value]) -> Vec<Value> {
    let mut rows = rows;
    rows.sort_by(|a, b| text(a, "startedAt").cmp(&text(b, "startedAt")));
    let known = |id: &str| records.iter().find(|r| text(r, "id") == Some(id));
    let mut order: Vec<Option<String>> = Vec::new();
    let key_of = |row: &Value| text(row, "threadId").filter(|id| known(id).is_some()).map(String::from);
    if rows.iter().any(|r| key_of(r).is_none()) {
        order.push(None);
    }
    for row in &rows {
        let key = key_of(row);
        if key.is_some() && !order.contains(&key) {
            order.push(key);
        }
    }
    order
        .into_iter()
        .map(|key| {
            let mut members: Vec<Value> = rows.iter().filter(|r| key_of(r) == key).cloned().collect();
            members.sort_by_key(|r| !r.get("running").and_then(Value::as_bool).unwrap_or(false));
            let mut group = json!({"sessions": members});
            if let Some(id) = key {
                group["threadId"] = json!(id);
                group["title"] = json!(known(&id).and_then(|r| text(r, "title")).unwrap_or_default());
            }
            group
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn thread(id: &str, title: &str, worktrees: Value) -> Value {
        json!({"id": id, "title": title, "worktrees": worktrees})
    }

    #[test]
    fn checkouts_are_the_repos_then_each_open_threads_worktrees() {
        let folders = vec!["/r/app".to_string(), "/r/api".to_string()];
        let records = vec![
            thread("t1", "Login", json!([{"folder": "/r/app", "path": "/wt/app-1", "branch": "feature/login"}])),
            json!({"id": "t2", "title": "Old", "archivedAt": "2026-01-01", "worktrees": [{"folder": "/r/api", "path": "/wt/api-2", "branch": "b"}]}),
            json!({"id": "t3", "title": "Merged", "outcome": "merged", "worktrees": [{"folder": "/r/api", "path": "/wt/api-3", "branch": "b"}]}),
            thread("t4", "Docs", json!([{"folder": "/r/api", "path": "/wt/api-4", "branch": "docs"}, {"folder": "/r/app", "path": "/r/app"}])),
        ];
        let got = checkouts(&folders, &records);
        let paths: Vec<&str> = got.iter().map(|c| c.path.as_str()).collect();
        assert_eq!(paths, ["/r/app", "/r/api", "/wt/app-1", "/wt/api-4"]);
        assert_eq!(got[2].repo, "app");
        assert_eq!(got[2].thread_id.as_deref(), Some("t1"));
        assert_eq!(got[2].thread_title.as_deref(), Some("Login"));
        assert_eq!(got[2].branch.as_deref(), Some("feature/login"));
        assert_eq!(got[3].repo, "api");
        assert!(got[0].thread_id.is_none());
    }

    #[test]
    fn a_run_belongs_to_the_thread_whose_worktree_holds_it() {
        let got = checkouts(&["/r/app".into()], &[thread("t1", "A", json!([{"folder": "/r/app", "path": "/wt/app-1"}]))]);
        assert_eq!(thread_of(&got, "/wt/app-1/web").and_then(|c| c.thread_id.as_deref()), Some("t1"));
        assert!(thread_of(&got, "/r/app/web").is_none());
    }

    #[test]
    fn one_project_in_two_checkouts_has_two_pane_ids() {
        let a = pane_id("node", "My App", "dev", "/r/app");
        let b = pane_id("node", "My App", "dev", "/wt/app-1");
        assert!(a.starts_with("run-node-my-app-dev-"));
        assert_ne!(a, b);
        assert_eq!(a, pane_id("node", "My App", "dev", "/r/app/"));
    }

    #[test]
    fn groups_put_the_workspaces_runs_first_then_each_threads_live_first() {
        let records = vec![thread("t1", "Login", json!([])), thread("t2", "Docs", json!([]))];
        let row = |id: &str, thread: &str, running: bool, at: &str| json!({"sessionId": id, "threadId": thread, "running": running, "startedAt": at});
        let got = groups(
            vec![
                row("a", "t2", false, "1"),
                row("b", "t1", true, "2"),
                row("c", "", true, "3"),
                row("d", "t2", true, "4"),
                row("e", "gone", true, "5"),
            ],
            &records,
        );
        let ids = |g: &Value| g["sessions"].as_array().unwrap().iter().map(|s| s["sessionId"].as_str().unwrap().to_string()).collect::<Vec<_>>();
        assert_eq!(got.len(), 3);
        assert!(got[0].get("threadId").is_none());
        assert_eq!(ids(&got[0]), ["c", "e"]);
        assert_eq!(got[1]["threadId"], "t2");
        assert_eq!(got[1]["title"], "Docs");
        assert_eq!(ids(&got[1]), ["d", "a"]);
        assert_eq!(got[2]["title"], "Login");
    }

    #[test]
    fn no_runs_is_no_groups() {
        assert!(groups(Vec::new(), &[]).is_empty());
    }
}
