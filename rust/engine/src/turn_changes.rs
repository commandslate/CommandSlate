//! A turn's changes for a client on this machine, read and reverted: a
//! completed turn's, or the live turn's against the working tree as it
//! stands. The phone's reads stay in `link_thread_turns.rs`, scrubbed and
//! capped for the relay; these answer with git's own text.

use std::path::{Path, PathBuf};

use crate::link_thread_turns::{find_turn, parse_name_status, repo_name, Change, TurnSpan};
use crate::link_thread_work::{find_record, fit_relative_path};
use crate::link_thread_writes::git;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_GIT_REFUSED, ERROR_UNKNOWN_THREAD};

/// A patch over this is cut at a file's start.
const MAX_PATCH_BYTES: usize = 3 * 1024 * 1024;

type Refused = (&'static str, String);

/// One repo's half of a turn: its checkout and the two checkpoint commits.
struct Span {
    dir: String,
    from: String,
    to: String,
}

/// [live] lets [turn] be the running one, read to the working tree now.
fn span(workspace: &Path, thread: &str, turn: &str, repo: &str, live: bool) -> Result<Span, Refused> {
    let record = find_record(workspace, thread).ok_or((ERROR_UNKNOWN_THREAD, format!("no thread {thread}")))?;
    let wanted = repo.trim().to_lowercase();
    let (dir, from, to) = find_turn(workspace, thread, turn, live)
        .and_then(|s| s.repos.into_iter().find(|(dir, _, _)| repo_name(&record, dir).to_lowercase() == wanted))
        .ok_or((ERROR_BAD_REQUEST, format!("turn {turn} did not change {repo}")))?;
    if !TurnSpan::readable(&from, &to) {
        return Err((ERROR_GIT_REFUSED, format!("git could not read turn {turn} in {repo}")));
    }
    Ok(Span { dir, from, to })
}

/// A path git is given after `--`: relative, inside the checkout.
fn relative(path: &str) -> Result<String, Refused> {
    fit_relative_path(path).filter(|p| !p.is_empty()).ok_or((ERROR_BAD_REQUEST, "not a path inside the checkout".into()))
}

/// The turn's patch in one repo, or one file of it, and whether files were
/// left out.
pub fn patch(
    workspace: &Path,
    thread: &str,
    turn: &str,
    repo: &str,
    path: Option<&str>,
    old_path: Option<&str>,
    hide_whitespace: bool,
) -> Result<(String, bool), Refused> {
    // A turn's patch is also read while it runs; only a finished turn is reverted.
    let span = span(workspace, thread, turn, repo, true)?;
    let mut args = vec!["diff", "-M", "--no-color"];
    if hide_whitespace {
        args.push("-w");
    }
    args.extend([span.from.as_str(), span.to.as_str()]);
    let paths: Vec<String> = [path, old_path].into_iter().flatten().map(relative).collect::<Result<_, _>>()?;
    if !paths.is_empty() {
        args.push("--");
        args.extend(paths.iter().map(String::as_str));
    }
    let run = git(&span.dir, &args);
    if !run.ok() {
        return Err((ERROR_GIT_REFUSED, run.error()));
    }
    Ok(cut(run.stdout))
}

/// A patch over the cap ends before the file that crosses it.
fn cut(mut patch: String) -> (String, bool) {
    const FILE: &str = "\ndiff --git ";
    if patch.len() <= MAX_PATCH_BYTES {
        return (patch, false);
    }
    let mut end = MAX_PATCH_BYTES;
    while !patch.is_char_boundary(end) {
        end -= 1;
    }
    let keep = patch[..end].rfind(FILE).map_or(0, |at| at + 1);
    patch.truncate(keep);
    (patch, true)
}

/// Puts one file's working copy back to the turn's start. Only a file the
/// turn changed is touched, so the path is one git itself named.
pub fn revert_file(workspace: &Path, thread: &str, turn: &str, repo: &str, path: &str) -> Result<(), Refused> {
    // The running turn's file goes back to its start as well (turn1).
    let span = span(workspace, thread, turn, repo, true)?;
    let path = relative(path)?;
    let listed = git(&span.dir, &["diff", "--name-status", "-M", &span.from, &span.to]);
    if !listed.ok() {
        return Err((ERROR_GIT_REFUSED, listed.error()));
    }
    let (change, _, old_path) = listed
        .stdout
        .lines()
        .filter_map(parse_name_status)
        .find(|(_, p, _)| *p == path)
        .ok_or((ERROR_BAD_REQUEST, format!("turn {turn} did not change {path}")))?;
    let restore = match change {
        Change::Added | Change::Copied => None,
        Change::Renamed => old_path,
        _ => Some(path.clone()),
    };
    if let Some(restore) = restore {
        let source = format!("--source={}", span.from);
        let run = git(&span.dir, &["restore", &source, "--worktree", "--", &restore]);
        if !run.ok() {
            return Err((ERROR_GIT_REFUSED, run.error()));
        }
    }
    if matches!(change, Change::Added | Change::Copied | Change::Renamed) {
        let mut file = PathBuf::from(&span.dir);
        file.extend(path.split('/'));
        if file.is_file() {
            std::fs::remove_file(&file).map_err(|e| (ERROR_GIT_REFUSED, e.to_string()))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_patch_over_the_cap_ends_before_the_file_that_crosses_it() {
        let file = |name: &str, lines: usize| format!("diff --git a/{name} b/{name}\n{}", "+line\n".repeat(lines));
        let small = file("a.txt", 3);
        let (kept, truncated) = cut(format!("{small}{}", file("b.txt", MAX_PATCH_BYTES / 6 + 1)));
        assert!(truncated);
        assert_eq!(kept, small);
        let (whole, truncated) = cut(small.clone());
        assert!(!truncated);
        assert_eq!(whole, small);
    }
}
