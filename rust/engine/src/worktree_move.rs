//! `moveWorktrees` (wtm2): every thread checkout outside the configured
//! worktrees root moved under it, as Settings' "Move existing worktrees here"
//! does: `git worktree
//! move`, or across drives a copy, `git worktree repair` and the old folder
//! deleted; the thread's record repointed, and each Claude home's
//! conversation folder for the old path copied to the new one so `--resume`
//! still finds it. A checkout something runs in is skipped, never forced.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::threads::{self, WriteError};
use crate::wire::ERROR_UNKNOWN_WORKSPACE;
use crate::worktrees::{self, first_line, folder_of, git, within};

/// A live session the engine holds, as the move checks it.
pub struct Live {
    pub cwd: String,
    pub label: String,
    /// A PTY: a terminal is open in it, rather than something running.
    pub terminal: bool,
}

/// One checkout's outcome. Codes, not
/// sentences: the client words them.
fn line(title: &str, from: &str) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("threadTitle".into(), json!(title));
    out.insert("from".into(), json!(from));
    out
}

/// Why [path] cannot be moved now: its chat running or a live process in it.
fn busy(path: &str, chat_running: bool, live: &[Live]) -> Option<Map<String, Value>> {
    let mut why = Map::new();
    if chat_running {
        why.insert("skipped".into(), json!("agent"));
        return Some(why);
    }
    let session = live.iter().find(|s| !s.cwd.is_empty() && within(&s.cwd, path))?;
    why.insert("skipped".into(), json!(if session.terminal { "terminal" } else { "session" }));
    why.insert("label".into(), json!(session.label));
    Some(why)
}

/// Moves every thread checkout of the workspace that is not under the root.
/// [chats] are the threads whose chat is running.
pub fn move_all(data_root: &Path, workspace_dir: &str, chats: &[String], live: &[Live]) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    // Refused before any git runs: a move the record cannot follow is lost.
    threads::writable(&ws)?;
    let root = worktrees::worktrees_root(data_root);
    let homes = claude_homes(data_root);
    let records = threads::read_threads(&ws).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let mut lines = Vec::new();
    for record in &records {
        let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
        let title = record.get("title").and_then(Value::as_str).unwrap_or_default();
        let folders: Vec<String> =
            record.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(|f| f.as_str().map(str::to_string)).collect();
        for wt in record.get("worktrees").and_then(Value::as_array).into_iter().flatten() {
            let from = wt.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
            if from.is_empty() || within(&from, &root) || !Path::new(&from).is_dir() {
                continue;
            }
            let mut out = line(title, &from);
            if let Some(why) = busy(&from, chats.iter().any(|c| c == id), live) {
                out.extend(why);
                lines.push(Value::Object(out));
                continue;
            }
            let repo = worktrees::spelt_on_disk(&worktrees::worktree_dir(record, &folder_of(wt)));
            let Some(to) = worktrees::short_worktree_leaf_for(&repo, id, &folders, "", |leaf| worktrees::occupied(&format!("{root}/{leaf}")))
                .map(|leaf| format!("{root}/{leaf}"))
            else {
                out.insert("skipped".into(), json!("noName"));
                lines.push(Value::Object(out));
                continue;
            };
            let from_canonical = crate::folder_trust::canonical(&from);
            let moved = move_worktree(&repo, &from, &to);
            out.insert("to".into(), json!(to));
            let ok = moved.get("status").and_then(Value::as_str) != Some("failed");
            out.extend(moved);
            if ok {
                let (from_path, to_path) = (from.clone(), to.clone());
                let rewritten = threads::update_thread(&ws, id, |r| threads::edited(r, |m| repoint(m, &from_path, &to_path)));
                if let Err((_, why)) = rewritten {
                    out.insert("recordError".into(), json!(why));
                }
                let _ = carry_claude_project(&from_canonical, &crate::folder_trust::canonical(&to), &homes);
            }
            lines.push(Value::Object(out));
        }
    }
    Ok(json!({"type": "worktreesMoved", "lines": lines}))
}

/// The one worktree's path, every
/// other key kept.
fn repoint(record: &mut Map<String, Value>, from: &str, to: &str) {
    for wt in record.get_mut("worktrees").and_then(Value::as_array_mut).into_iter().flatten() {
        if wt.get("path").and_then(Value::as_str) == Some(from) {
            if let Some(wt) = wt.as_object_mut() {
                wt.insert("path".into(), json!(to));
            }
        }
    }
}

/// The status and, when it is not a plain move, a reason
/// code and git's or the file system's own detail.
fn move_worktree(repo: &str, from: &str, to: &str) -> Map<String, Value> {
    let status = |status: &str, reason: Option<&str>, detail: Option<String>| {
        let mut out = Map::new();
        out.insert("status".into(), json!(status));
        if let Some(reason) = reason {
            out.insert("reason".into(), json!(reason));
        }
        if let Some(detail) = detail {
            out.insert("detail".into(), json!(detail));
        }
        out
    };
    let failed = |reason: &str, detail: Option<String>| status("failed", Some(reason), detail);
    if !Path::new(from).is_dir() {
        return failed("missing", None);
    }
    if fs::symlink_metadata(to).is_ok() {
        return failed("occupied", None);
    }
    let parent = Path::new(to).parent().map(Path::to_path_buf).unwrap_or_default();
    if let Err(e) = fs::create_dir_all(&parent) {
        return failed("mkdir", Some(format!("{} - {e}", parent.display())));
    }
    // One worktree change at a time per repo; a held lock file is waited out.
    let _turn = crate::worktree_guard::RepoTurn::take(repo);
    crate::worktree_usage::changed();
    let moved = crate::worktree_guard::git_retrying(repo, &["worktree", "move", from, to]);
    if moved.ok {
        return status("moved", None, None);
    }
    let why = first_line(if moved.stderr.trim().is_empty() { &moved.stdout } else { &moved.stderr });
    if !cross_device(from, to, &why) {
        return failed("git", Some(why));
    }
    if let Err(e) = copy_tree(Path::new(from), Path::new(to), true) {
        let _ = fs::remove_dir_all(to);
        return failed("copy", Some(e.to_string()));
    }
    let repair = git(repo, &["worktree", "repair", to], None);
    let top = git(to, &["rev-parse", "--show-toplevel"], None);
    if !repair.ok || !top.ok || !same_path(top.out(), &crate::folder_trust::canonical(to)) {
        let _ = fs::remove_dir_all(to);
        let _ = git(repo, &["worktree", "repair", from], None);
        return failed("git", Some(first_line(if repair.ok { &top.stderr } else { &repair.stderr })));
    }
    match fs::remove_dir_all(from) {
        Err(e) => status("copiedOldKept", Some("oldKept"), Some(e.to_string())),
        Ok(()) => status("copied", None, None),
    }
}

fn cross_device(from: &str, to: &str, why: &str) -> bool {
    let lower = why.to_lowercase();
    if lower.contains("cross-device") || lower.contains("exdev") {
        return true;
    }
    cfg!(windows) && volume_of(from) != volume_of(to)
}

fn volume_of(path: &str) -> String {
    let s = path.replace('\\', "/").to_lowercase();
    if s.len() >= 2 && s.as_bytes()[1] == b':' {
        return s[..2].to_string();
    }
    if let Some(rest) = s.strip_prefix("//") {
        let parts: Vec<&str> = rest.splitn(3, '/').collect();
        if parts.len() >= 2 {
            return format!("//{}/{}", parts[0], parts[1]);
        }
    }
    s
}

fn same_path(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        let n = s.replace('\\', "/").trim_end_matches('/').to_string();
        if cfg!(target_os = "linux") {
            n
        } else {
            n.to_lowercase()
        }
    };
    norm(a) == norm(b)
}

/// Files, folders and links as they are; with [overwrite]
/// false an existing file is kept.
fn copy_tree(from: &Path, to: &Path, overwrite: bool) -> std::io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let dest = to.join(entry.file_name());
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            if !overwrite && fs::symlink_metadata(&dest).is_ok() {
                continue;
            }
            let target = fs::read_link(entry.path())?;
            link(&target, &dest)?;
        } else if kind.is_dir() {
            copy_tree(&entry.path(), &dest, overwrite)?;
        } else {
            if !overwrite && dest.exists() {
                continue;
            }
            fs::copy(entry.path(), &dest)?;
        }
    }
    Ok(())
}

#[cfg(unix)]
fn link(target: &Path, dest: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(target, dest)
}

#[cfg(windows)]
fn link(target: &Path, dest: &Path) -> std::io::Result<()> {
    std::os::windows::fs::symlink_file(target, dest)
}

/// The account homes, `CLAUDE_CONFIG_DIR` and
/// `~/.claude`.
pub(crate) fn claude_homes(data_root: &Path) -> Vec<PathBuf> {
    let mut homes = crate::folder_trust::slot_config_dirs(data_root);
    if let Some(dir) = std::env::var("CLAUDE_CONFIG_DIR").ok().filter(|d| !d.is_empty()) {
        homes.push(PathBuf::from(dir));
    }
    if let Some(home) = worktrees::home_dir() {
        homes.push(Path::new(&home).join(".claude"));
    }
    homes.dedup();
    homes
}

/// Every character but a letter or digit as a dash.
pub(crate) fn claude_project_key(path: &str) -> String {
    path.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

/// The old path's conversations copied under
/// the new path's key in each home, nothing already there replaced. Every
/// home is tried; the first copy that failed is answered.
pub(crate) fn carry_claude_project(from: &str, to: &str, homes: &[PathBuf]) -> std::io::Result<()> {
    let (from_key, to_key) = (claude_project_key(from), claude_project_key(to));
    if from_key == to_key {
        return Ok(());
    }
    let mut failed = Ok(());
    for home in homes {
        let source = home.join("projects").join(&from_key);
        if source.is_dir() {
            if let Err(e) = copy_tree(&source, &home.join("projects").join(&to_key), false) {
                failed = failed.and(Err(e));
            }
        }
    }
    failed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_key_dashes_everything_but_letters_and_digits() {
        assert_eq!(claude_project_key("/Users/a/.cs/wt/x_1"), "-Users-a--cs-wt-x-1");
    }

    #[test]
    fn a_running_chat_or_session_inside_skips_the_checkout() {
        let live = [Live { cwd: "/r/wt/a/src".into(), label: "dev".into(), terminal: true }];
        assert_eq!(busy("/r/wt/a", true, &[]).unwrap()["skipped"], "agent");
        let why = busy("/r/wt/a", false, &live).unwrap();
        assert_eq!((why["skipped"].as_str(), why["label"].as_str()), (Some("terminal"), Some("dev")));
        assert!(busy("/r/wt/ab", false, &live).is_none());
    }
}
