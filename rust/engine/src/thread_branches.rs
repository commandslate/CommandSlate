//! `threadBranches` (tbr1): each of a thread's worktree checkouts as git has
//! it now, for a plugin that acts as a thread's work goes on (the Issues plugin's
//! push and merge rules). Read-only git, never prompting; the plugin keeps any
//! memory of earlier reads (heads at start, branches seen on origin) itself.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{json, Value};

/// `git <args>` in [dir]: its exit code and trimmed output. Never prompts.
fn git(dir: &str, args: &[&str]) -> (i32, String) {
    match Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
    {
        Ok(o) => (o.status.code().unwrap_or(-1), String::from_utf8_lossy(&o.stdout).trim().to_string()),
        Err(_) => (-1, String::new()),
    }
}

/// One checkout's state; see `ThreadBranch` in the wire schema.
fn branch_state(dir: &str, branch: &str, base: &str) -> Value {
    let head = {
        let (code, out) = git(dir, &["rev-parse", branch]);
        (code == 0 && !out.is_empty()).then_some(out)
    };
    let remote = format!("refs/remotes/origin/{branch}");
    let on_origin = git(dir, &["rev-parse", "--verify", "--quiet", &remote]).0 == 0;
    let pushed = on_origin && head.as_ref().is_some_and(|h| git(dir, &["merge-base", "--is-ancestor", h, &remote]).0 == 0);
    let bases = [base.to_string(), format!("origin/{base}")];
    let in_base = head.is_some() && bases.iter().any(|b| git(dir, &["merge-base", "--is-ancestor", branch, b]).0 == 0);
    // A squash: merging the branch into the base would leave the base's tree as it is.
    let squashed = head.is_some()
        && bases.iter().any(|b| {
            let (code, merged) = git(dir, &["merge-tree", "--write-tree", b, branch]);
            let (tree_code, tree) = git(dir, &["rev-parse", &format!("{b}^{{tree}}")]);
            code == 0 && tree_code == 0 && !tree.is_empty() && merged.lines().next().map(str::trim) == Some(tree.as_str())
        });
    json!({
        "dir": dir,
        "branch": branch,
        "base": base,
        "head": head,
        "onOrigin": on_origin,
        "pushed": pushed,
        "inBase": in_base,
        "squashedIntoBase": squashed,
    })
}

/// The `repos` of a threadBranches reply: every worktree of [thread_id]
/// with a path, branch and base; none for a thread that is not there.
pub fn repos(workspace_dir: &str, thread_id: &str) -> Vec<Value> {
    let records = crate::threads::read_threads(Path::new(workspace_dir)).unwrap_or_default();
    let Some(record) = records.iter().find(|r| r["id"].as_str() == Some(thread_id)) else { return Vec::new() };
    record["worktrees"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| {
            let text = |key: &str| w[key].as_str().filter(|s| !s.is_empty());
            Some(branch_state(text("path")?, text("branch")?, text("baseBranch")?))
        })
        .collect()
}
