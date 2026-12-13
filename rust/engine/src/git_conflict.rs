// A merge, rebase, cherry-pick or revert stopped on conflicts (conflict1):
// what is in progress, each unmerged path with its stages, and the writes
// around it (mark resolved, continue, abort). Settling the files themselves
// is the thread agent's job: `agent_instruction` is what it is handed.
// Always probed from git, so one begun in a terminal or by an agent shows
// the same.

use std::path::Path;
use std::process::{Command, Stdio};

use serde_json::{json, Value};

use crate::git_write::Written;

/// What is half-done in a checkout, by the file git keeps for it.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

impl Operation {
    fn wire(self) -> &'static str {
        match self {
            Operation::Merge => "merge",
            Operation::Rebase => "rebase",
            Operation::CherryPick => "cherryPick",
            Operation::Revert => "revert",
        }
    }

    /// The git command that continues or aborts it.
    fn command(self) -> &'static str {
        match self {
            Operation::Merge => "merge",
            Operation::Rebase => "rebase",
            Operation::CherryPick => "cherry-pick",
            Operation::Revert => "revert",
        }
    }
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

    fn written(self) -> Written {
        let err = self.stderr.trim();
        let message = if err.is_empty() { self.stdout.trim().to_string() } else { err.to_string() };
        Written { ok: self.ok(), message }
    }
}

/// `git <args>` in [dir], never prompting and never opening an editor: a
/// continue keeps the message git prepared.
fn git(dir: &Path, args: &[&str]) -> Run {
    match Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_EDITOR", "true")
        .env("GIT_SEQUENCE_EDITOR", "true")
        .stdin(Stdio::null())
        .output()
    {
        Ok(o) => Run {
            code: o.status.code().unwrap_or(-1),
            stdout: String::from_utf8_lossy(&o.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&o.stderr).into_owned(),
        },
        Err(e) => Run { code: -1, stdout: String::new(), stderr: format!("git: {e}") },
    }
}

fn git_path(top: &Path, name: &str) -> Option<std::path::PathBuf> {
    let r = git(top, &["rev-parse", "--git-path", name]);
    let raw = r.stdout.trim();
    if !r.ok() || raw.is_empty() {
        return None;
    }
    let path = Path::new(raw);
    Some(if path.is_absolute() { path.to_path_buf() } else { top.join(path) })
}

fn exists(top: &Path, name: &str) -> bool {
    git_path(top, name).is_some_and(|p| p.exists())
}

fn read(top: &Path, name: &str) -> Option<String> {
    let text = std::fs::read_to_string(git_path(top, name)?).ok()?;
    let text = text.trim();
    (!text.is_empty()).then(|| text.to_string())
}

/// What is in progress in [top], or none. A rebase wins over the
/// cherry-pick it runs each commit as.
pub fn operation(top: &Path) -> Option<Operation> {
    if exists(top, "rebase-merge") || exists(top, "rebase-apply") {
        Some(Operation::Rebase)
    } else if exists(top, "MERGE_HEAD") {
        Some(Operation::Merge)
    } else if exists(top, "CHERRY_PICK_HEAD") {
        Some(Operation::CherryPick)
    } else if exists(top, "REVERT_HEAD") {
        Some(Operation::Revert)
    } else {
        None
    }
}

/// From the stages a path has (1 base, 2 ours, 3 theirs).
pub fn kind(stages: &[u8]) -> &'static str {
    let has = |s: u8| stages.contains(&s);
    match (has(1), has(2), has(3)) {
        (true, true, true) => "bothModified",
        (false, true, true) => "bothAdded",
        (true, false, true) => "deletedByUs",
        (true, true, false) => "deletedByThem",
        _ => "unknown",
    }
}

/// `git ls-files -u -z` as one entry per path, in the
/// order git lists them.
pub fn parse_unmerged(ls_files_z: &str) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = Vec::new();
    for rec in ls_files_z.split('\0') {
        let Some((meta, path)) = rec.split_once('\t') else { continue };
        if path.is_empty() {
            continue;
        }
        let Some(stage) = meta.split(' ').nth(2).and_then(|s| s.parse::<u8>().ok()) else { continue };
        match out.iter_mut().find(|(p, _)| p == path) {
            Some((_, stages)) => {
                if !stages.contains(&stage) {
                    stages.push(stage);
                }
            }
            None => out.push((path.to_string(), vec![stage])),
        }
    }
    out
}

fn unmerged(top: &Path) -> Vec<(String, Vec<u8>)> {
    let r = git(top, &["ls-files", "-u", "-z"]);
    if r.ok() {
        parse_unmerged(&r.stdout)
    } else {
        Vec::new()
    }
}

fn short(top: &Path, rev: &str) -> Option<String> {
    let r = git(top, &["rev-parse", "--short", rev]);
    let out = r.stdout.trim();
    (r.ok() && !out.is_empty()).then(|| out.to_string())
}

fn subject(top: &Path, rev: &str) -> Option<String> {
    let r = git(top, &["log", "-1", "--format=%s", rev, "--"]);
    let out = r.stdout.trim();
    (r.ok() && !out.is_empty()).then(|| out.to_string())
}

fn current_branch(top: &Path) -> Option<String> {
    let r = git(top, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    let out = r.stdout.trim();
    (r.ok() && !out.is_empty()).then(|| out.to_string())
}

/// The names of the two sides as this operation means them. In a rebase,
/// git's "ours" is the branch being rebased onto and "theirs" the commit
/// being replayed.
fn sides(top: &Path, op: Operation) -> (String, String) {
    let head = current_branch(top).or_else(|| short(top, "HEAD")).unwrap_or_else(|| "HEAD".into());
    match op {
        Operation::Merge => {
            let incoming = read(top, "MERGE_MSG")
                .and_then(|msg| {
                    let first = msg.lines().next()?.to_string();
                    let quoted = first.split('\'').nth(1)?.to_string();
                    (!quoted.is_empty()).then_some(quoted)
                })
                .or_else(|| short(top, "MERGE_HEAD"))
                .unwrap_or_else(|| "MERGE_HEAD".into());
            (head, incoming)
        }
        Operation::Rebase => {
            let onto = read(top, "rebase-merge/onto")
                .or_else(|| read(top, "rebase-apply/onto"))
                .and_then(|sha| short(top, &sha))
                .unwrap_or_else(|| head.clone());
            let replaying = short(top, "REBASE_HEAD")
                .map(|sha| match subject(top, "REBASE_HEAD") {
                    Some(s) => format!("{sha} {s}"),
                    None => sha,
                })
                .unwrap_or_else(|| "the commit being replayed".into());
            (onto, replaying)
        }
        Operation::CherryPick => (head, short(top, "CHERRY_PICK_HEAD").unwrap_or_else(|| "CHERRY_PICK_HEAD".into())),
        Operation::Revert => (head, short(top, "REVERT_HEAD").map(|s| format!("revert of {s}")).unwrap_or_else(|| "the revert".into())),
    }
}

/// The rebase's step, as `done/total`, when git keeps one.
fn rebase_step(top: &Path) -> Option<(i64, i64)> {
    let num = |name: &str| read(top, name).and_then(|n| n.parse::<i64>().ok());
    let done = num("rebase-merge/msgnum").or_else(|| num("rebase-apply/next"))?;
    let total = num("rebase-merge/end").or_else(|| num("rebase-apply/last"))?;
    Some((done, total))
}

/// The `mergeState` reply for [top].
pub fn state(top: &Path) -> Value {
    let Some(op) = operation(top) else {
        return json!({"type": "mergeState", "inProgress": false, "files": []});
    };
    let (ours, theirs) = sides(top, op);
    let files: Vec<Value> = unmerged(top)
        .into_iter()
        .map(|(path, mut stages)| {
            stages.sort_unstable();
            json!({"path": path, "kind": kind(&stages), "stages": stages})
        })
        .collect();
    let mut out = json!({
        "type": "mergeState",
        "inProgress": true,
        "operation": op.wire(),
        "ours": ours,
        "theirs": theirs,
        "files": files,
    });
    if let Some((done, total)) = (op == Operation::Rebase).then(|| rebase_step(top)).flatten() {
        out["step"] = json!(done);
        out["steps"] = json!(total);
    }
    out
}

/// One region of a conflict-marked file: lines both sides agree on, or a
/// conflict with each side's lines.
#[derive(Debug, PartialEq)]
pub enum Region {
    Stable(Vec<String>),
    Conflict { ours: Vec<String>, base: Vec<String>, theirs: Vec<String> },
}

fn is_marker(line: &str, marker: &str) -> bool {
    let line = line.strip_suffix('\r').unwrap_or(line);
    line == marker || line.starts_with(&format!("{marker} "))
}

/// Two-way or diff3 markers. An unterminated
/// conflict runs to the end; a lone `=======` stays stable.
pub fn regions(text: &str) -> Vec<Region> {
    const OURS: &str = "<<<<<<<";
    const BASE: &str = "|||||||";
    const SEP: &str = "=======";
    const THEIRS: &str = ">>>>>>>";
    let lines: Vec<&str> = text.split('\n').collect();
    let mut out = Vec::new();
    let mut stable: Vec<String> = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        if !is_marker(lines[i], OURS) {
            stable.push(lines[i].to_string());
            i += 1;
            continue;
        }
        if !stable.is_empty() {
            out.push(Region::Stable(std::mem::take(&mut stable)));
        }
        i += 1;
        let (mut ours, mut base, mut theirs) = (Vec::new(), Vec::new(), Vec::new());
        while i < lines.len() && !is_marker(lines[i], BASE) && !is_marker(lines[i], SEP) {
            ours.push(lines[i].to_string());
            i += 1;
        }
        if i < lines.len() && is_marker(lines[i], BASE) {
            i += 1;
            while i < lines.len() && !is_marker(lines[i], SEP) {
                base.push(lines[i].to_string());
                i += 1;
            }
        }
        if i < lines.len() && is_marker(lines[i], SEP) {
            i += 1;
        }
        while i < lines.len() && !is_marker(lines[i], THEIRS) {
            theirs.push(lines[i].to_string());
            i += 1;
        }
        if i < lines.len() {
            i += 1;
        }
        out.push(Region::Conflict { ours, base, theirs });
    }
    if !stable.is_empty() {
        out.push(Region::Stable(stable));
    }
    out
}

/// Stages [path] as the operator or an agent left it, refused while it
/// still holds a conflict marker.
fn mark_resolved(top: &Path, path: &str) -> Written {
    if let Ok(bytes) = std::fs::read(top.join(path)) {
        let text = String::from_utf8_lossy(&bytes);
        if regions(&text).iter().any(|r| matches!(r, Region::Conflict { .. })) {
            return Written { ok: false, message: format!("{path} still has conflict markers.") };
        }
        return git(top, &["add", "--", path]).written();
    }
    // Gone from the working copy: the deletion is the resolution.
    git(top, &["rm", "-q", "--cached", "--", path]).written()
}

/// One of the conflict writes gitWrite takes; none for another op.
pub fn write(top: &Path, op: &str, paths: &[&str]) -> Option<Written> {
    let each = |settle: &dyn Fn(&str) -> Written| {
        for path in paths {
            let done = settle(path);
            if !done.ok {
                return done;
            }
        }
        Written { ok: true, message: String::new() }
    };
    Some(match op {
        "markResolved" => each(&|p| mark_resolved(top, p)),
        "continueMerge" => {
            let Some(op) = operation(top) else {
                return Some(Written { ok: false, message: "Nothing is in progress to continue.".into() });
            };
            let left = unmerged(top).len();
            if left > 0 {
                return Some(Written { ok: false, message: format!("{left} file(s) still conflict. Settle them first.") });
            }
            match op {
                // A merge's own commit, with the message git prepared.
                Operation::Merge => git(top, &["commit", "--no-edit"]).written(),
                other => git(top, &[other.command(), "--continue"]).written(),
            }
        }
        "abortMerge" => {
            let Some(op) = operation(top) else {
                return Some(Written { ok: false, message: "Nothing is in progress to abort.".into() });
            };
            git(top, &[op.command(), "--abort"]).written()
        }
        _ => return None,
    })
}

/// What a thread's agent is told to do about the conflicts in [top]:
/// finish what is in progress, never abort or force it.
pub fn agent_instruction(top: &Path, repo: &str) -> Option<String> {
    let op = operation(top)?;
    let (ours, theirs) = sides(top, op);
    let files = unmerged(top);
    let listed = if files.is_empty() {
        "no files (all are settled)".to_string()
    } else {
        files.iter().map(|(p, _)| format!("`{p}`")).collect::<Vec<_>>().join(", ")
    };
    let what = match op {
        Operation::Merge => format!("merging \"{theirs}\" into \"{ours}\""),
        Operation::Rebase => format!("rebasing onto {ours}, replaying {theirs}"),
        Operation::CherryPick => format!("cherry-picking {theirs} onto \"{ours}\""),
        Operation::Revert => format!("the {theirs} on \"{ours}\""),
    };
    let finish = match op {
        Operation::Merge => "`git commit --no-edit`".to_string(),
        other => format!("`GIT_EDITOR=true git {} --continue`", other.command()),
    };
    Some(format!(
        "In {repo} ({dir}), {what} stopped on conflicts in: {listed}. Resolve each conflicted file so it keeps what both \
         sides meant, make sure it still builds, `git add` it, then finish with {finish}. Do not abort, do not reset, \
         touch no other files, and do not push or force-push. Report when it is done, or what stopped you.",
        dir = top.display()
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sh(dir: &Path, args: &[&str]) -> Run {
        let r = git(dir, args);
        assert!(r.ok(), "git {args:?}: {}", r.stderr);
        r
    }

    fn repo(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-conflict-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        sh(&dir, &["init", "-q", "-b", "main"]);
        sh(&dir, &["config", "user.email", "t@example.com"]);
        sh(&dir, &["config", "user.name", "T"]);
        sh(&dir, &["config", "commit.gpgsign", "false"]);
        std::fs::write(dir.join("a.txt"), "one\ntwo\nthree\n").unwrap();
        std::fs::write(dir.join("gone.txt"), "x\n").unwrap();
        sh(&dir, &["add", "."]);
        sh(&dir, &["commit", "-q", "-m", "base"]);
        sh(&dir, &["switch", "-q", "-c", "feature"]);
        std::fs::write(dir.join("a.txt"), "one\nTHEIRS\nthree\n").unwrap();
        std::fs::write(dir.join("gone.txt"), "changed\n").unwrap();
        sh(&dir, &["commit", "-q", "-am", "theirs"]);
        sh(&dir, &["switch", "-q", "main"]);
        std::fs::write(dir.join("a.txt"), "one\nOURS\nthree\n").unwrap();
        sh(&dir, &["rm", "-q", "gone.txt"]);
        sh(&dir, &["commit", "-q", "-am", "ours"]);
        assert!(!git(&dir, &["merge", "feature"]).ok());
        dir
    }

    #[test]
    fn regions_read_two_way_and_diff3_markers_and_keep_a_lone_rule() {
        let text = "a\n<<<<<<< HEAD\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> feature\nb\n=======\n";
        let parts = regions(text);
        assert_eq!(parts.len(), 3);
        assert_eq!(parts[1], Region::Conflict { ours: vec!["ours".into()], base: vec!["old".into()], theirs: vec!["theirs".into()] });
        assert_eq!(parts[2], Region::Stable(vec!["b".into(), "=======".into(), "".into()]));
    }

    #[test]
    fn unmerged_paths_group_their_stages_and_name_the_kind() {
        let z = "100644 aaa 1\ta.txt\x00100644 bbb 2\ta.txt\x00100644 ccc 3\ta.txt\x00100644 ddd 1\tb.txt\x00100644 eee 3\tb.txt\0";
        let parsed = parse_unmerged(z);
        assert_eq!(parsed, vec![("a.txt".to_string(), vec![1, 2, 3]), ("b.txt".to_string(), vec![1, 3])]);
        assert_eq!(kind(&parsed[0].1), "bothModified");
        assert_eq!(kind(&parsed[1].1), "deletedByUs");
        assert_eq!(kind(&[2, 3]), "bothAdded");
        assert_eq!(kind(&[1, 2]), "deletedByThem");
    }

    #[test]
    fn a_stopped_merge_reads_its_files_and_continues_once_they_are_resolved() {
        let dir = repo("resolve");
        let st = state(&dir);
        assert_eq!(st["operation"], "merge");
        assert_eq!(st["ours"], "main");
        assert_eq!(st["theirs"], "feature");
        assert_eq!(st["files"].as_array().unwrap().len(), 2);

        assert!(!write(&dir, "continueMerge", &[]).unwrap().ok, "refused with conflicts left");
        // Resolved by hand, as the agent does: edited, and the deletion kept.
        std::fs::write(dir.join("a.txt"), "one\nOURS\nTHEIRS\nthree\n").unwrap();
        assert!(write(&dir, "markResolved", &["a.txt"]).unwrap().ok);
        let _ = std::fs::remove_file(dir.join("gone.txt"));
        assert!(write(&dir, "markResolved", &["gone.txt"]).unwrap().ok);
        assert_eq!(state(&dir)["files"].as_array().unwrap().len(), 0);
        assert!(write(&dir, "continueMerge", &[]).unwrap().ok);
        assert_eq!(state(&dir)["inProgress"], false);
        let parents = sh(&dir, &["log", "-1", "--format=%P"]).stdout;
        assert_eq!(parents.split_whitespace().count(), 2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn abort_and_a_marked_file_with_markers_is_refused_and_side_takes_are_gone() {
        let dir = repo("abort");
        assert!(!write(&dir, "markResolved", &["a.txt"]).unwrap().ok);
        for side in ["takeOurs", "takeTheirs", "takeBoth"] {
            assert!(write(&dir, side, &["a.txt"]).is_none(), "{side} is no conflict write");
        }
        std::fs::write(dir.join("a.txt"), "one\nTHEIRS\nthree\n").unwrap();
        assert!(write(&dir, "markResolved", &["a.txt"]).unwrap().ok);
        assert!(agent_instruction(&dir, "repo").unwrap().contains("`gone.txt`"));
        assert!(write(&dir, "abortMerge", &[]).unwrap().ok);
        assert_eq!(state(&dir)["inProgress"], false);
        assert_eq!(std::fs::read_to_string(dir.join("a.txt")).unwrap(), "one\nOURS\nthree\n");
        assert!(!write(&dir, "abortMerge", &[]).unwrap().ok);
        assert!(write(&dir, "stage", &[]).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_stopped_rebase_names_its_sides_and_continues() {
        let dir = repo("rebase");
        sh(&dir, &["merge", "--abort"]);
        sh(&dir, &["switch", "-q", "feature"]);
        assert!(!git(&dir, &["rebase", "main"]).ok());
        let st = state(&dir);
        assert_eq!(st["operation"], "rebase");
        assert!(st["theirs"].as_str().unwrap().ends_with("theirs"), "{st}");
        assert!(agent_instruction(&dir, "repo").unwrap().contains("rebase --continue"));
        std::fs::write(dir.join("a.txt"), "one\nTHEIRS\nthree\n").unwrap();
        assert!(write(&dir, "markResolved", &["a.txt"]).unwrap().ok);
        std::fs::write(dir.join("gone.txt"), "changed\n").unwrap();
        assert!(write(&dir, "markResolved", &["gone.txt"]).unwrap().ok);
        let done = write(&dir, "continueMerge", &[]).unwrap();
        assert!(done.ok, "{}", done.message);
        assert_eq!(state(&dir)["inProgress"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
