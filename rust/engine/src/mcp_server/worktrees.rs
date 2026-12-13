// `list_worktrees` and `register_worktree`: the repo's worktrees with each
// one's git state (never a removal verdict), and a worker's own checkout recorded once git
// lists it and no other thread or pane holds it.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::context::{normalize_folder_path, Ctx};
use super::tools::{error_json, json_out, read_state, records, Answer};
use crate::protocol::{dart_json, dart_json_indented};
use crate::threads::dart_local_now;
use crate::worktrees::{default_branch, git};

const SHORT_ID: usize = 7;

/// A `git worktree list --porcelain` entry.
struct Tree {
    path: String,
    branch: String,
}

fn parse_worktrees(porcelain: &str) -> Vec<Tree> {
    let mut out = Vec::new();
    let (mut path, mut branch): (Option<String>, String) = (None, String::new());
    let flush = |path: &mut Option<String>, branch: &mut String, out: &mut Vec<Tree>| {
        if let Some(p) = path.take() {
            out.push(Tree { path: p, branch: std::mem::take(branch) });
        }
        branch.clear();
    };
    for raw in porcelain.split('\n') {
        let line = raw.trim();
        if line.is_empty() {
            flush(&mut path, &mut branch, &mut out);
        } else if let Some(p) = line.strip_prefix("worktree ") {
            flush(&mut path, &mut branch, &mut out);
            path = Some(p.trim().to_string());
        } else if let Some(r) = line.strip_prefix("branch ") {
            let r = r.trim();
            branch = r.strip_prefix("refs/heads/").unwrap_or(r).to_string();
        } else if line == "detached" {
            branch.clear();
        }
    }
    flush(&mut path, &mut branch, &mut out);
    out
}

/// None when git could not list them.
fn worktrees_of(root: &str) -> Option<Vec<Tree>> {
    let run = git_c(root, &["worktree", "list", "--porcelain"]);
    run.ok.then(|| parse_worktrees(&run.stdout))
}

/// Run from anywhere, aimed at [dir].
fn git_c(dir: &str, args: &[&str]) -> crate::worktrees::Run {
    let mut all = vec!["-C", dir];
    all.extend_from_slice(args);
    git(".", &all, None)
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.replace('\\', "/").trim_end_matches('/').to_lowercase();
    norm(a) == norm(b)
}

fn path_leaf(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    if s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    match s.rfind('/') {
        Some(i) => s[i + 1..].to_string(),
        None => s,
    }
}

/// [token] bounded by non-alphanumerics.
fn contains_token(haystack: &str, token: &str) -> bool {
    if token.is_empty() {
        return false;
    }
    let (h, t) = (haystack.as_bytes(), token.as_bytes());
    let alnum = |c: u8| c.is_ascii_alphanumeric();
    let mut from = 0;
    while let Some(i) = haystack[from..].find(token).map(|i| i + from) {
        let end = i + t.len();
        if (i == 0 || !alnum(h[i - 1])) && (end == h.len() || !alnum(h[end])) {
            return true;
        }
        from = i + 1;
        while from < haystack.len() && !haystack.is_char_boundary(from) {
            from += 1;
        }
    }
    false
}

fn id_match_key(id: &str) -> String {
    let lowered = id.to_lowercase();
    let body = lowered.strip_prefix("t-").unwrap_or(&lowered);
    body.chars().filter(|c| c.is_ascii_digit() || c.is_ascii_lowercase()).collect()
}

fn short_leaf_token(leaf: &str) -> Option<String> {
    let normalized = leaf.to_lowercase();
    let parts: Vec<&str> = normalized.split('-').collect();
    if parts.len() < 2 || parts.len() > 3 {
        return None;
    }
    let digits = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit());
    let alnum = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase());
    if parts.len() == 3 && !digits(parts[2]) {
        return None;
    }
    let (repo, token) = (parts[0], parts[1]);
    if token.encode_utf16().count() < SHORT_ID || !alnum(repo) || !alnum(token) {
        return None;
    }
    Some(token.to_string())
}

/// Matches one tree to a worker, with no thread and no roster.
fn matches_worker(tree: &Tree, worker: &str) -> bool {
    let id = worker.to_lowercase();
    if tree.branch.to_lowercase() == format!("board/{id}") {
        return true;
    }
    let leaf = path_leaf(&tree.path);
    if contains_token(&leaf.to_lowercase(), &id) || contains_token(&tree.branch.to_lowercase(), &id) {
        return true;
    }
    short_leaf_token(&leaf).is_some_and(|token| {
        let key = id_match_key(worker);
        !key.is_empty() && key.starts_with(&token)
    })
}

/// `paneIds`, then the `workers` an older file lists.
fn live_pane_ids(state: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(map) = state.as_object() else { return out };
    let ids = map.get("paneIds").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let workers = map.get("workers").and_then(Value::as_array).into_iter().flatten().filter_map(|w| w.get("id").and_then(Value::as_str));
    for id in ids.chain(workers) {
        if !out.iter().any(|o| o == id) {
            out.push(id.to_string());
        }
    }
    out
}

/// The registered worktree's path, when it reads.
fn registered_path(pane_dir: &str) -> Option<String> {
    let raw = fs::read_to_string(format!("{pane_dir}/worktree.json")).ok()?;
    let v: Value = serde_json::from_str(&raw).ok()?;
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    text("paneId")?;
    text("path").map(String::from)
}

fn push_state(dir: &str) -> (bool, i64, i64) {
    let ahead = git_c(dir, &["rev-list", "--count", "@{upstream}..HEAD"]);
    if !ahead.ok {
        return (false, 0, 0);
    }
    let n = ahead.stdout.trim().parse().unwrap_or(0);
    let behind = git_c(dir, &["rev-list", "--count", "HEAD..@{upstream}"]);
    let b = if behind.ok { behind.stdout.trim().parse().unwrap_or(0) } else { 0 };
    (true, n, b)
}

/// Any change record in `status -z`.
fn dirty(dir: &str) -> bool {
    let run = git_c(dir, &["status", "--porcelain=v1", "-z"]);
    run.ok && run.stdout.split('\0').any(|r| !r.is_empty() && !r.starts_with("## ") && r.chars().count() >= 3)
}

/// What the agents are told about removing a worktree: it is the operator's call.
const KEPT_NOTE: &str = "Worktrees are never removed automatically, after a merge, a push or otherwise. The operator deletes them from the Worktrees panel; do not delete one yourself.";

pub fn list_worktrees(ctx: &Ctx, _args: &Map<String, Value>) -> Answer {
    let mut panes: Vec<(String, String)> = Vec::new();
    if let Ok(text) = read_state(ctx) {
        if let Ok(state) = serde_json::from_str::<Value>(&text) {
            for id in live_pane_ids(&state) {
                let reg = registered_path(&ctx.pane_dir(&id)).unwrap_or_default();
                panes.push((id, reg));
            }
        }
    }

    let root = ctx.workspace_root();
    let trees = worktrees_of(&root).unwrap_or_default();
    let trunk = default_branch(&root);
    let mut entries = Vec::new();
    for tree in &trees {
        let is_primary = same_path(&tree.path, &root);
        let mut worker: Option<String> = None;
        for (id, reg) in &panes {
            if !reg.is_empty() && same_path(reg, &tree.path) {
                worker = Some(id.clone());
                break;
            }
            if worker.is_none() && matches_worker(&Tree { path: tree.path.clone(), branch: tree.branch.clone() }, id) {
                worker = Some(id.clone());
            }
        }
        let branch = &tree.branch;
        let (has_upstream, unpushed, behind) = push_state(&tree.path);
        let is_dirty = dirty(&tree.path);
        let merged = !branch.is_empty() && *branch != trunk && git(&tree.path, &["merge-base", "--is-ancestor", branch, &trunk], None).ok;
        entries.push(json!({
            "path": tree.path,
            "branch": if branch.is_empty() { Value::Null } else { json!(branch) },
            "isPrimary": is_primary,
            "dirty": is_dirty,
            "hasUpstream": has_upstream,
            "unpushedCommits": unpushed,
            "behindUpstream": behind,
            "mergedToMain": merged,
            "attachedPane": worker.map_or(Value::Null, |id| json!({"id": id})),
        }));
    }
    Answer::Text(dart_json_indented(&json!({
        "worktrees": entries,
        "note": KEPT_NOTE,
    })))
}

/// Why [pane] may
/// not register [path], if it may not.
fn refusal(ctx: &Ctx, pane: &str, path: &str) -> Option<String> {
    let root = ctx.workspace_root_dir();
    let own = ctx.workspace_dir();
    let leaf = |dir: &str| normalize_folder_path(dir).rsplit('/').next().unwrap_or_default().to_string();
    let records = records(root);
    let own_thread = if normalize_folder_path(&own) == normalize_folder_path(root) {
        records
            .iter()
            .find(|r| r.get("origin").and_then(Value::as_str) == Some("adopted-board"))
            .and_then(|r| r.get("id").and_then(Value::as_str))
            .map(String::from)
    } else {
        Some(leaf(&own))
    };
    let mut dirs = vec![root.to_string()];
    if let Ok(entries) = fs::read_dir(format!("{root}/threads")) {
        for e in entries.flatten() {
            if e.file_type().is_ok_and(|t| t.is_dir()) {
                dirs.push(format!("{root}/threads/{}", e.file_name().to_string_lossy()));
            }
        }
    }
    let mut others: Vec<(String, String)> = Vec::new();
    for dir in &dirs {
        let (data_root, workspace, thread) = crate::db::board_place(Path::new(dir));
        let written = crate::db::open_existing(&data_root).and_then(|_| crate::db::board_state(&data_root, &workspace, &thread));
        let Some(state) = written.and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            continue;
        };
        let is_own = normalize_folder_path(dir) == normalize_folder_path(&own);
        for id in live_pane_ids(&state) {
            if is_own && id == pane {
                continue;
            }
            let Some(reg) = registered_path(&format!("{dir}/panes/{id}")) else { continue };
            let key = if is_own { id } else { format!("{}/{id}", leaf(dir)) };
            match others.iter_mut().find(|(k, _)| *k == key) {
                Some(slot) => slot.1 = reg,
                None => others.push((key, reg)),
            }
        }
    }
    let want = normalize_folder_path(path);
    let main = Path::new(&format!("{path}{}.git", std::path::MAIN_SEPARATOR)).is_dir();
    if main || ctx.folders().iter().any(|f| normalize_folder_path(f) == want) {
        return Some(format!(
            "\"{path}\" is a MAIN checkout - the operator's own working tree, not a worktree of yours. Nothing was recorded. Work in your own worktree (your task or bootstrap names it) and register that."
        ));
    }
    for r in &records {
        let id = r.get("id").and_then(Value::as_str).unwrap_or_default();
        if Some(id) == own_thread.as_deref() {
            continue;
        }
        let title = r.get("title").and_then(Value::as_str).filter(|t| !t.is_empty()).unwrap_or(id);
        let mut seen = Vec::new();
        for w in r.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
            let text = |k: &str| w.get(k).and_then(Value::as_str).filter(|s| !s.is_empty());
            let (Some(folder), Some(wpath), Some(_)) = (text("folder"), text("path"), text("branch")) else { continue };
            if seen.contains(&folder) {
                continue;
            }
            seen.push(folder);
            if normalize_folder_path(wpath) == want {
                return Some(format!(
                    "\"{path}\" belongs to another thread (\"{title}\") - it is that thread's prepared checkout. Nothing was recorded. Do not work there; use your own worktree."
                ));
            }
        }
    }
    for (key, value) in &others {
        if key == pane {
            continue;
        }
        if normalize_folder_path(value) == want {
            return Some(format!(
                "\"{path}\" is already registered by pane \"{key}\". Nothing was recorded. Two panes in one checkout edit each other's work - tell the operator instead of sharing it."
            ));
        }
    }
    None
}

pub fn register_worktree(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    let Some(id) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let path = match super::tools::opt_str(args, "path") {
        Ok(p) => p.map(|s| super::tools::dart_trim(s).to_string()),
        Err(e) => return Answer::Thrown(e),
    };
    let Some(path) = path.filter(|p| !p.is_empty()) else {
        return Answer::Text(error_json("path is required - the worktree directory you created."));
    };
    // Relative to the pane's launch directory.
    let path = if Path::new(&path).is_absolute() { path } else { ctx.resolve(&path) };
    let arg = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    if !Path::new(&path).is_dir() {
        return Answer::Text(error_json(&format!(
            "No directory at \"{path}\". Register the path `git worktree add` actually created, after it succeeds."
        )));
    }
    let repo_root = arg("repo_root").or_else(|| arg("folder")).unwrap_or_else(|| ctx.workspace_root());
    let Some(trees) = worktrees_of(&repo_root) else {
        return Answer::Text(error_json(&format!(
            "Could not read the worktrees of \"{repo_root}\" (git worktree list failed), so this registration cannot be verified. Nothing was recorded - check the repo is readable and try again."
        )));
    };
    let key = |s: &str| {
        let mut s = s.replace('\\', "/").to_lowercase();
        while s.len() > 1 && s.ends_with('/') {
            s.pop();
        }
        s
    };
    let wanted = key(&path);
    let Some(listed) = trees.iter().rev().find(|t| key(&t.path) == wanted) else {
        return Answer::Text(error_json(&format!(
            "\"{path}\" is not a worktree of \"{repo_root}\" - git does not list it. Nothing was recorded. Check you passed the path you created, and that repo_root names the repo you ran `git worktree add` from."
        )));
    };
    if let Some(why) = refusal(ctx, id, &listed.path) {
        return Answer::Text(error_json(&why));
    }
    let branch = arg("branch").or_else(|| (!listed.branch.is_empty()).then(|| listed.branch.clone()));
    let folder = arg("folder").unwrap_or_else(|| repo_root.clone());
    let dir = ctx.pane_dir(id);
    let mut reg = Map::new();
    reg.insert("paneId".into(), json!(id));
    reg.insert("path".into(), json!(listed.path));
    if let Some(b) = branch.as_ref().filter(|b| !b.is_empty()) {
        reg.insert("branch".into(), json!(b));
    }
    if !repo_root.is_empty() {
        reg.insert("repoRoot".into(), json!(repo_root));
    }
    if !folder.is_empty() {
        reg.insert("folder".into(), json!(folder));
    }
    reg.insert("registeredAt".into(), json!(dart_local_now()));
    if let Err(e) = super::dart_io::create_dir(Path::new(&dir)) {
        return Answer::Thrown(e);
    }
    let file = format!("{dir}/worktree.json");
    if let Err(e) = super::dart_io::write(Path::new(&file), json_out(Value::Object(reg)).as_bytes()) {
        return Answer::Text(error_json(&format!("Could not record the registration: {e}")));
    }
    let mut flag = Map::new();
    flag.insert("ref".into(), json!(id));
    flag.insert("worktree".into(), json!(listed.path));
    if let Some(b) = &branch {
        flag.insert("branch".into(), json!(b));
    }
    flag.insert("folder".into(), json!(folder));
    flag.insert("registered".into(), json!(true));
    let _ = fs::write(format!("{dir}/facets.flag"), dart_json(&Value::Object(flag)));
    let on = branch.as_ref().map_or(String::new(), |b| format!(" on {b}"));
    Answer::Text(json_out(json!({
        "registered": true,
        "workerId": id,
        "worktree": listed.path,
        "branch": branch,
        "repoRoot": repo_root,
        "verified": true,
        "summary": format!("Registered \"{}\"{on} as {id}'s checkout. Verified against git worktree list. The board will show this instead of guessing from your pane id, and it survives a board restart.", listed.path),
    })))
}
