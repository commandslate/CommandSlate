// Git writes for a client that is the operator's own window: what
// Source Control's buttons run. Only in a checkout
// of a repo some workspace lists, and never a force: no `--force`, no lease,
// no refspec and no `--no-verify` is in any argument list here.

use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{Map, Value};

use crate::threads;

/// What a write answered: whether git took it, and its words.
pub struct Written {
    pub ok: bool,
    pub message: String,
}

struct Run {
    code: i32,
    stdout: String,
    stderr: String,
}

impl Run {
    fn ok(&self) -> bool {
        self.code == 0
    }

    /// Stderr, else stdout.
    fn message(&self) -> String {
        let err = self.stderr.trim();
        if err.is_empty() {
            self.stdout.trim().to_string()
        } else {
            err.to_string()
        }
    }

    fn written(self) -> Written {
        Written { ok: self.ok(), message: self.message() }
    }
}

/// `git <args>` in [dir]. Never prompts: a push that needs a password fails.
fn git(dir: &Path, args: &[&str]) -> Run {
    match Command::new("git").args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).output() {
        Ok(o) => Run {
            code: o.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
        },
        Err(e) => Run { code: -1, stdout: String::new(), stderr: format!("git: {e}") },
    }
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_path_buf())
}

/// The work tree [dir] is in, when its repo is one a workspace lists: the
/// repo itself or any of its linked worktrees.
pub fn checkout(data_root: &Path, dir: &str) -> Result<PathBuf, String> {
    let at = Path::new(dir);
    if !at.is_dir() {
        return Err(format!("no directory {dir}"));
    }
    let top = git(at, &["rev-parse", "--show-toplevel"]);
    let common = git(at, &["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    if !top.ok() || !common.ok() {
        return Err(format!("{dir} is not a git work tree"));
    }
    // A linked worktree's common dir is the main checkout's `.git`.
    let common = real(Path::new(common.stdout.trim()));
    let repo = if common.file_name().is_some_and(|n| n == ".git") { common.parent().map(Path::to_path_buf).unwrap_or(common) } else { common };
    let listed = threads::workspaces(data_root)?.iter().any(|workspace| {
        workspace
            .get("folders")
            .and_then(Value::as_array)
            .is_some_and(|folders| folders.iter().filter_map(Value::as_str).any(|f| real(Path::new(f)) == repo))
    });
    if !listed {
        return Err(format!("{dir} is not a checkout of a repo in a workspace"));
    }
    Ok(PathBuf::from(top.stdout.trim()))
}

/// [path] as a path inside the checkout: relative, and never climbing out.
fn inside(path: &str) -> Result<&str, String> {
    let ok = !path.is_empty() && Path::new(path).components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    if ok {
        Ok(path)
    } else {
        Err(format!("not a path in the checkout: {path}"))
    }
}

fn paths(op: &Map<String, Value>) -> Result<Vec<&str>, String> {
    let listed: Vec<&str> = op.get("paths").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    if listed.is_empty() {
        return Err("paths must name at least one file".into());
    }
    listed.into_iter().map(inside).collect()
}

/// A branch name git would take, and never an option.
fn branch_name<'a>(op: &'a Map<String, Value>, key: &str) -> Result<&'a str, String> {
    let name = op.get(key).and_then(Value::as_str).unwrap_or_default().trim();
    if name.is_empty() || name.starts_with('-') {
        return Err(format!("{key} must name a branch"));
    }
    Ok(name)
}

/// One write in [top], a checkout [checkout] allowed. `Err` is a request
/// this refuses; a git that said no is a `Written` with `ok` false.
pub fn write(top: &Path, op: &Map<String, Value>) -> Result<Written, String> {
    let text = |key: &str| op.get(key).and_then(Value::as_str).unwrap_or_default();
    let with = |head: &[&'static str], tail: &[&str]| {
        let args: Vec<&str> = head.iter().copied().chain(tail.iter().copied()).collect();
        git(top, &args).written()
    };
    Ok(match text("op") {
        "stage" => with(&["add", "--"], &paths(op)?),
        "stageAll" => with(&["add", "-A"], &[]),
        "unstage" => with(&["reset", "-q", "HEAD", "--"], &paths(op)?),
        "unstageAll" => with(&["reset", "-q", "HEAD", "--"], &[]),
        // Worktree only, so a staged version survives.
        "discard" => with(&["checkout", "--"], &paths(op)?),
        "deleteUntracked" => {
            for path in paths(op)? {
                let tracked = git(top, &["ls-files", "--error-unmatch", "--", path]).ok();
                if tracked {
                    return Err(format!("{path} is tracked; discard it instead"));
                }
                let file = top.join(path);
                if file.symlink_metadata().is_ok() {
                    if let Err(e) = std::fs::remove_file(&file) {
                        return Ok(Written { ok: false, message: format!("Could not delete {path}: {e}") });
                    }
                }
            }
            Written { ok: true, message: String::new() }
        }
        "commit" => {
            let message = text("message").trim();
            if message.is_empty() {
                return Err("a commit needs a message".into());
            }
            with(&["commit", "-m"], &[message])
        }
        "fetch" => with(&["fetch", "--prune"], &[]),
        "pull" => with(&["pull", "--ff-only"], &[]),
        "push" => {
            let head = git(top, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
            let upstream = git(top, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]).ok();
            if upstream || !head.ok() {
                with(&["push"], &[])
            } else {
                with(&["push", "--set-upstream", "origin"], &[head.stdout.trim()])
            }
        }
        "switch" => with(&["switch"], &[branch_name(op, "branch")?]),
        "createBranch" => {
            let name = branch_name(op, "branch")?;
            let from = text("from").trim();
            if from.starts_with('-') {
                return Err("from must name a commit".into());
            }
            let tail: Vec<&str> = std::iter::once(name).chain((!from.is_empty()).then_some(from)).collect();
            with(&["switch", "-c"], &tail)
        }
        // A branch at a commit, left unchecked-out.
        "branchAt" => {
            let name = branch_name(op, "branch")?;
            let from = text("from").trim();
            if from.is_empty() || from.starts_with('-') {
                return Err("from must name a commit".into());
            }
            with(&["branch"], &[name, from])
        }
        // A new commit undoing one; a conflict stops it for the conflict view.
        "revert" => {
            let commit = text("commit").trim();
            if commit.is_empty() || commit.starts_with('-') {
                return Err("commit must name a commit".into());
            }
            with(&["revert", "--no-edit"], &[commit])
        }
        "markResolved" => crate::git_conflict::write(top, text("op"), &paths(op)?).expect("a conflict write"),
        "continueMerge" | "abortMerge" => crate::git_conflict::write(top, text("op"), &[]).expect("a conflict write"),
        other => return Err(format!("no git write named {other:?}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn op(value: Value) -> Map<String, Value> {
        value.as_object().cloned().unwrap()
    }

    fn sh(dir: &Path, args: &[&str]) {
        assert!(git(dir, args).ok(), "git {args:?}");
    }

    #[test]
    fn a_path_outside_the_checkout_and_an_option_for_a_branch_are_refused() {
        let top = Path::new(".");
        for bad in ["../x", "/etc/passwd", ""] {
            assert!(write(top, &op(json!({"op": "stage", "paths": [bad]}))).is_err(), "{bad}");
        }
        assert!(write(top, &op(json!({"op": "switch", "branch": "--force"}))).is_err());
        assert!(write(top, &op(json!({"op": "createBranch", "branch": "a", "from": "-f"}))).is_err());
        assert!(write(top, &op(json!({"op": "commit", "message": "  "}))).is_err());
        assert!(write(top, &op(json!({"op": "reset --hard"}))).is_err());
    }

    #[test]
    fn a_change_is_staged_committed_and_an_untracked_file_deleted() {
        let dir = std::env::temp_dir().join(format!("cs-gitw-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]);
        sh(&dir, &["config", "user.email", "t@example.com"]);
        sh(&dir, &["config", "user.name", "T"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        let run = |value: Value| write(&dir, &op(value)).unwrap();
        assert!(run(json!({"op": "stage", "paths": ["a.txt"]})).ok);
        assert!(run(json!({"op": "commit", "message": "first"})).ok);

        std::fs::write(dir.join("a.txt"), "two\n").unwrap();
        std::fs::write(dir.join("new.txt"), "x").unwrap();
        // A tracked file is never deleted as if it were untracked.
        assert!(write(&dir, &op(json!({"op": "deleteUntracked", "paths": ["a.txt"]}))).is_err());
        assert!(run(json!({"op": "deleteUntracked", "paths": ["new.txt"]})).ok);
        assert!(!dir.join("new.txt").exists());
        assert!(run(json!({"op": "discard", "paths": ["a.txt"]})).ok);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\n");

        assert!(run(json!({"op": "createBranch", "branch": "feature/x"})).ok);
        assert_eq!(git(&dir, &["symbolic-ref", "--short", "HEAD"]).stdout.trim(), "feature/x");
        // No remote: the push fails and says so, nothing is forced.
        assert!(!run(json!({"op": "push"})).ok);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
