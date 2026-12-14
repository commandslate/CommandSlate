// A project's folder renamed on disk in one go (wsren1): the folder, then
// every place the app keeps its path (the projects' roots and folders, the
// threads' records, the worktree markers, git's worktree links, the trust
// answers and Claude's conversations), so nothing is left pointing at the
// old name. A link is left at the old name for what the app does not know
// about (an open editor, a terminal, another tool's settings).

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::threads;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_UNKNOWN_WORKSPACE};
use crate::workspaces::{self, WsError};
use crate::worktrees::{self, normalize_folder};

/// [text] moved from under [old] to under [new], or None when it is not
/// [old] or in it. It matches in any case only on a disk that ignores case:
/// on Linux `/home/u/Proj` is not in `/home/u/proj`.
pub(crate) fn rebase(text: &str, old: &str, new: &str) -> Option<String> {
    rebase_as(text, old, new, threads::case_insensitive())
}

/// [rebase], matching in any case when [any_case]. The part of [text] past
/// [old] keeps the text's own spelling, which is not ours to re-spell
/// (root CLAUDE.md, paths other tools key by); only a text that was itself a
/// lowercased key and matched [old] in another case comes back lowercased.
fn rebase_as(text: &str, old: &str, new: &str, any_case: bool) -> Option<String> {
    let spelt = text.replace('\\', "/");
    let (old_spelt, new) = (old.replace('\\', "/"), new.replace('\\', "/"));
    let (old_spelt, new) = (old_spelt.trim_end_matches('/'), new.trim_end_matches('/'));
    let (t, o) = (folded(&spelt, any_case), folded(old_spelt, any_case));
    let rest = if t == o {
        String::new()
    } else if t.starts_with(&format!("{}/", o.trim_end_matches('/'))) {
        spelt.trim_end_matches('/').chars().skip(old_spelt.chars().count()).collect()
    } else {
        return None;
    };
    let moved = format!("{new}{rest}");
    let key = folded(&spelt, false) == normalize_folder(&spelt);
    Some(if key && !spelt.starts_with(old_spelt) { normalize_folder(&moved) } else { moved })
}

/// [path] with `/` for separators and no trailing one, lowercased when [any_case].
fn folded(path: &str, any_case: bool) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    if any_case {
        s.to_lowercase()
    } else {
        s
    }
}

/// Every path in [value] under [old] moved under [new], strings and keys
/// alike (a key kept normalized stays so). Answers whether any moved.
pub(crate) fn rebase_value(value: &mut Value, old: &str, new: &str) -> bool {
    rebase_in(value, old, new, true)
}

/// Whether [value] names a path under [old] as it is spelt: a string, not
/// only a lowercased key. Keys are lowercased on every platform, so on a
/// case-sensitive disk one key may stand for `Proj` and `proj` alike.
fn names_path_in(value: &Value, old: &str) -> bool {
    rebase_in(&mut value.clone(), old, "/", false)
}

fn rebase_in(value: &mut Value, old: &str, new: &str, keys: bool) -> bool {
    match value {
        Value::String(text) if text.starts_with('/') || text.contains(":\\") || text.contains(":/") => match rebase(text, old, new) {
            Some(moved) => {
                *text = moved;
                true
            }
            None => false,
        },
        Value::Array(items) => items.iter_mut().fold(false, |any, item| rebase_in(item, old, new, keys) || any),
        Value::Object(fields) => {
            let mut any = false;
            let mut moved = Map::new();
            for (key, mut item) in std::mem::take(fields) {
                any |= rebase_in(&mut item, old, new, keys);
                // A normalized key is lowercased even where case counts, so it matches in any case.
                let normalized = key == normalize_folder(&key);
                let rebased = if !keys {
                    None
                } else if normalized {
                    rebase_as(&key, old, new, true).map(|k| normalize_folder(&k))
                } else {
                    rebase(&key, old, new)
                };
                let key = match rebased {
                    Some(k) => {
                        any = true;
                        k
                    }
                    None => key,
                };
                moved.insert(key, item);
            }
            *fields = moved;
            any
        }
        _ => false,
    }
}

/// A folder name as typed, or why it cannot be one.
fn checked_name(name: &str) -> Result<&str, WsError> {
    let name = name.trim();
    let bad = |why: &str| Err((ERROR_BAD_REQUEST, why.to_string()));
    if name.is_empty() {
        return bad("the folder needs a name");
    }
    if name == "." || name == ".." || name.contains(['/', '\\', '\0', ':']) {
        return bad("a folder name cannot hold / \\ or : or be . or ..");
    }
    if name.len() > 255 {
        return bad("that name is too long for a folder");
    }
    Ok(name)
}

/// What a rename would do: the folder [path] of the workspace at
/// [workspace_dir] (its root or one of its folders) and the path it takes
/// as [name], or why it may not.
pub struct Plan {
    pub old: String,
    pub new: String,
}

pub fn plan(data_root: &Path, workspace_dir: &str, path: &str, name: &str) -> Result<Plan, WsError> {
    let unknown = || (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}"));
    let entries = workspaces::read_entries(data_root)?;
    let entry = entries
        .iter()
        .filter_map(Value::as_object)
        .find(|e| workspaces::workspace_dir_of(data_root, e).is_some_and(|d| threads::same_path(&d.to_string_lossy(), workspace_dir)))
        .ok_or_else(unknown)?;
    let refuse = |why: String| Err((ERROR_BAD_REQUEST, why));
    if crate::threads_home::is_home(entry) {
        return refuse("the Threads home's folder is the app's own and is not renamed".into());
    }
    if let Some(source) = entry.get("mirroredFrom").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        return Err((crate::wire::ERROR_MIRRORED_WORKSPACE, format!("this space is mirrored from {source}, so its folders are renamed there")));
    }
    let root = entry.get("root").and_then(Value::as_str).filter(|r| !r.is_empty());
    let listed = root.into_iter().map(String::from).chain(folders_of(entry)).find(|f| threads::same_path(f, path));
    let Some(old) = listed else {
        return refuse(format!("{path} is not this space's root or one of its folders"));
    };
    let old = old.trim_end_matches(['/', '\\']).to_string();
    let name = checked_name(name)?;
    let meta = fs::symlink_metadata(&old).map_err(|e| (ERROR_BAD_REQUEST, format!("{old}: {e}")))?;
    if meta.file_type().is_symlink() {
        return refuse(format!("{old} is a link; rename the folder it points to"));
    }
    if !meta.is_dir() {
        return refuse(format!("{old} is not a folder"));
    }
    let Some(parent) = Path::new(&old).parent().filter(|p| !p.as_os_str().is_empty()) else {
        return refuse(format!("{old} has no folder above it to be renamed in"));
    };
    // Folders the app itself lives in, and the home folder, stay put.
    if holds_app_data_or_is_home(data_root, &old) {
        return refuse(format!("{old} holds the app's own files or is the home folder, so it is not renamed"));
    }
    let new = parent.join(name).to_string_lossy().into_owned();
    if new == old {
        return refuse("the folder already has that name".into());
    }
    // Only the case changing is the same folder, on a disk that ignores case.
    let same_folder = normalize_folder(&new) == normalize_folder(&old) && threads::case_insensitive();
    if !same_folder && fs::symlink_metadata(&new).is_ok() {
        return refuse(format!("{new} already exists"));
    }
    Ok(Plan { old, new })
}

/// Whether [folder] is the home folder or holds the app's own files (its
/// data or its worktrees): one the app does not rename, nor add unasked.
pub(crate) fn holds_app_data_or_is_home(data_root: &Path, folder: &str) -> bool {
    let own = [data_root.to_string_lossy().into_owned(), worktrees::worktrees_root(data_root)];
    own.iter().any(|o| worktrees::within(o, folder)) || worktrees::home_dir().is_some_and(|h| threads::same_path(&h, folder))
}

fn folders_of(entry: &Map<String, Value>) -> Vec<String> {
    entry.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

/// The threads of every workspace that name a path in [dir], as
/// (workspace, thread id): the ones a rename has to stop and rewrite.
pub fn threads_within(data_root: &Path, dir: &str) -> Vec<(PathBuf, String)> {
    let mut found = Vec::new();
    for ws in threads::workspaces(data_root).unwrap_or_default() {
        let Some(ws) = ws.get("workspaceDir").and_then(Value::as_str).map(PathBuf::from) else { continue };
        for record in threads::read_threads(&ws).unwrap_or_default() {
            if names_path_in(&record, dir) {
                if let Some(id) = record.get("id").and_then(Value::as_str) {
                    found.push((ws.clone(), id.to_string()));
                }
            }
        }
    }
    found
}

/// The rename itself, once [plan] allowed it and whatever ran in the folder
/// has stopped. [display_name] names the workspace too. Answers the
/// workspace as `updateWorkspace` does, with what did not follow the folder
/// (one sentence each): once the folder has moved, the rest is done as far
/// as it goes and the failures are told, not taken as the rename failing.
pub fn rename(data_root: &Path, workspace_dir: &str, plan: &Plan, display_name: Option<String>) -> Result<(Value, Vec<String>), WsError> {
    let Plan { old, new } = plan;
    let failed = |e: std::io::Error| (ERROR_BAD_REQUEST, format!("{old} could not be renamed to {new}: {e}"));
    fs::rename(old, new).map_err(failed)?;
    let mut not_followed = Vec::new();
    let workspace = match rebase_workspaces(data_root, workspace_dir, old, new, display_name, &mut not_followed) {
        Ok(workspace) => workspace,
        Err(why) => {
            // The list could not follow, so the folder goes back rather than be lost to it.
            let _ = fs::rename(new, old);
            return Err(why);
        }
    };
    let worktree_paths = rebase_threads(data_root, old, new, &mut not_followed);
    // Before the link: git takes a link that still reaches the repo as nothing to repair.
    repair_worktrees(data_root, new, &worktree_paths, &mut not_followed);
    if let Err(e) = leave_link(old, new) {
        not_followed.push(format!("No link could be left at {old} for other apps: {e}."));
    }
    if let Err((_, why)) = crate::folder_trust::carry(data_root, old, new) {
        not_followed.push(format!("The folder's trust answers did not follow: {why}."));
    }
    carry_conversations(data_root, old, new, &worktree_paths, &mut not_followed);
    Ok((workspace, not_followed))
}

/// A link at the old name to the new one, unless the name only changed case.
fn leave_link(old: &str, new: &str) -> std::io::Result<()> {
    if normalize_folder(old) == normalize_folder(new) && threads::case_insensitive() {
        return Ok(());
    }
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(new, old);
    #[cfg(windows)]
    let made = std::os::windows::fs::symlink_dir(new, old);
    made
}

/// Each workspace's root and folders under [old] moved under [new]; the one
/// at [workspace_dir] first, as the rename fails with it.
/// Another workspace that could not follow goes in [not_followed].
fn rebase_workspaces(
    data_root: &Path,
    workspace_dir: &str,
    old: &str,
    new: &str,
    display_name: Option<String>,
    not_followed: &mut Vec<String>,
) -> Result<Value, WsError> {
    let entries = workspaces::read_entries(data_root)?;
    let mut changes: Vec<(String, workspaces::Change)> = Vec::new();
    for entry in entries.iter().filter_map(Value::as_object) {
        let Some(dir) = workspaces::workspace_dir_of(data_root, entry).map(|d| d.to_string_lossy().into_owned()) else { continue };
        let main = threads::same_path(&dir, workspace_dir);
        let root = entry.get("root").and_then(Value::as_str).and_then(|r| rebase(r, old, new));
        let folders = folders_of(entry);
        let moved: Vec<Value> = folders.iter().map(|f| Value::String(rebase(f, old, new).unwrap_or_else(|| f.clone()))).collect();
        let folders = moved.iter().zip(&folders).any(|(m, f)| m.as_str() != Some(f.as_str())).then_some(moved);
        if root.is_none() && folders.is_none() && !main {
            continue;
        }
        let display_name = if main { display_name.clone() } else { None };
        let change = workspaces::Change { display_name, folders, root, opened: false };
        if main {
            changes.insert(0, (dir, change));
        } else {
            changes.push((dir, change));
        }
    }
    let mut answered = None;
    for (dir, change) in changes {
        let told = workspaces::update(data_root, &dir, change);
        match told {
            _ if answered.is_none() => answered = Some(told?),
            Err((_, why)) => not_followed.push(format!("The space at {dir} still names the old path: {why}.")),
            Ok(_) => {}
        }
    }
    answered.ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))
}

/// Every thread record naming a path under [old] rewritten under [new], in
/// every workspace, with the markers in its worktrees. Answers the
/// worktree paths the records hold, as they are now. What could not be
/// rewritten goes in [not_followed].
fn rebase_threads(data_root: &Path, old: &str, new: &str, not_followed: &mut Vec<String>) -> Vec<String> {
    let mut paths = Vec::new();
    for (ws, id) in threads_within(data_root, old) {
        let updated = threads::update_thread(&ws, &id, |mut record| {
            rebase_value(&mut record, old, new);
            record
        });
        let record = match updated {
            Ok(record) => record,
            Err((_, why)) => {
                not_followed.push(format!("Thread {id} still names the old path: {why}."));
                continue;
            }
        };
        for key in ["worktrees", "runWorktrees"] {
            for worktree in record.get(key).and_then(Value::as_array).into_iter().flatten() {
                if let Some(path) = worktree.get("path").and_then(Value::as_str) {
                    paths.push(path.to_string());
                }
            }
        }
    }
    paths.sort();
    paths.dedup();
    for path in &paths {
        if let Err(e) = rebase_marker(Path::new(path), old, new) {
            not_followed.push(format!("The worktree at {path} still names the old path in its marker: {e}."));
        }
    }
    paths
}

/// The worktree marker in [dir] naming its repo under [new], when it named one under [old].
fn rebase_marker(dir: &Path, old: &str, new: &str) -> std::io::Result<()> {
    let Some(mut marker) = worktrees::read_marker(dir) else { return Ok(()) };
    if rebase_value(&mut marker, old, new) {
        let text = format!("{}\n", crate::protocol::dart_json_indented(&marker));
        fs::write(dir.join(worktrees::MARKER_FILE), text)?;
    }
    Ok(())
}

/// git's links between each repo now under [new] and its worktrees, set
/// again: the repo's to the worktrees and each worktree's back to it. A
/// repo git could not repair goes in [not_followed].
fn repair_worktrees(data_root: &Path, new: &str, worktree_paths: &[String], not_followed: &mut Vec<String>) {
    let mut repos: Vec<String> = Vec::new();
    if Path::new(new).join(".git").exists() {
        repos.push(new.to_string());
    }
    for entry in workspaces::read_entries(data_root).unwrap_or_default().iter().filter_map(Value::as_object) {
        for folder in folders_of(entry) {
            if worktrees::within(&folder, new) && Path::new(&folder).join(".git").is_dir() && !repos.contains(&folder) {
                repos.push(folder);
            }
        }
    }
    let inside: Vec<&str> = worktree_paths.iter().map(String::as_str).filter(|p| worktrees::within(p, new) && Path::new(p).is_dir()).collect();
    for repo in repos {
        let mut args = vec!["worktree", "repair"];
        args.extend(inside.iter().copied());
        let run = worktrees::git(&repo, &args, None);
        if !run.ok {
            let why = run.stderr.trim();
            not_followed.push(format!("git could not relink the worktrees of {repo}: {why}."));
        }
    }
}

/// Claude's conversations kept under each old path copied to the new one,
/// so a thread resumes there: the folder, the folders in it, and worktrees.
/// One that could not be copied goes in [not_followed].
fn carry_conversations(data_root: &Path, old: &str, new: &str, worktree_paths: &[String], not_followed: &mut Vec<String>) {
    let homes = crate::worktree_move::claude_homes(data_root);
    let mut pairs = vec![(old.to_string(), new.to_string())];
    for entry in workspaces::read_entries(data_root).unwrap_or_default().iter().filter_map(Value::as_object) {
        for folder in folders_of(entry).into_iter().filter(|f| worktrees::within(f, new)) {
            if let Some(was) = rebase(&folder, new, old) {
                pairs.push((was, folder));
            }
        }
    }
    for path in worktree_paths.iter().filter(|p| worktrees::within(p, new)) {
        if let Some(was) = rebase(path, new, old) {
            pairs.push((was, path.clone()));
        }
    }
    for (from, to) in pairs {
        if let Err(e) = crate::worktree_move::carry_claude_project(&from, &to, &homes) {
            not_followed.push(format!("Claude's conversations in {from} were not copied to {to}: {e}."));
        }
    }
}

#[cfg(test)]
mod tests;
