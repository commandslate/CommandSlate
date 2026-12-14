// Git for a client (git1): reads answered by the app's own in-process layer
// (rust/git-probe), byte for byte as the CLI prints them, and each of a
// thread's checkouts summed up. Nothing here writes to a repository.

use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{LazyLock, Mutex};

use serde_json::{json, Map, Value};

use git_probe::api::probe::{self, Untracked};
use git_probe::api::read::git_read;

/// What `git <args>` printed and exited with, and whether git ran for it.
pub struct GitOutput {
    pub exit_code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub in_process: bool,
}

/// Commands that only ever read, whatever their arguments, so the CLI may
/// answer a shape the in-process layer leaves to it. `branch`, `worktree`,
/// `remote` and `symbolic-ref` also write with other arguments, so they are
/// answered in-process or not at all.
const CLI_READS: [&str; 10] = ["rev-parse", "rev-list", "merge-base", "status", "ls-files", "check-ignore", "show", "diff", "log", "for-each-ref"];

/// Each command's in-process reads since the engine started, for Settings > Diagnostics: `stats`' `gitReads`.
pub fn read_stats() -> Vec<Value> {
    git_probe::api::read::read_stats()
        .into_iter()
        .map(|s| json!({"command": s.command, "served": s.served, "unsupported": s.unsupported, "failed": s.failed}))
        .collect()
}

/// `git <args>` in [dir], when [args] is a read. Refused (`Err`) for anything
/// else, including `--output`, which writes a file.
pub fn read(dir: &str, args: &[String]) -> Result<GitOutput, String> {
    read_with(dir, args, true)
}

/// [read], with [native] false (Settings' "Git reads in-process" off) the
/// CLI answering every command that only ever reads. The rest stay
/// in-process, the only way they are answered without the risk of a write.
pub fn read_with(dir: &str, args: &[String], native: bool) -> Result<GitOutput, String> {
    let Some(command) = git_probe::read_command(args) else {
        return Err(format!("not a git read: {}", args.join(" ")));
    };
    if args.iter().any(|a| a.starts_with("--output")) {
        return Err("--output writes a file".into());
    }
    let in_process = native || !CLI_READS.contains(&command);
    if let Some(out) = in_process.then(|| git_read(dir.to_string(), args.to_vec()).ok().flatten()).flatten() {
        return Ok(GitOutput { exit_code: out.exit_code, stdout: out.stdout, stderr: out.stderr, in_process: true });
    }
    if !CLI_READS.contains(&command) {
        return Err(format!("git {command} with these arguments may write; only its read shapes are answered"));
    }
    let out = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("git: {e}"))?;
    Ok(GitOutput {
        exit_code: out.status.code().unwrap_or(-1),
        stdout: out.stdout,
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        in_process: false,
    })
}

/// The branch in a `## ` porcelain header: before `...` and ` [`, or what
/// follows `No commits yet on `; None for a detached HEAD.
fn branch_of(header: &str) -> Option<String> {
    if let Some(rest) = header.strip_prefix("No commits yet on ") {
        return Some(rest.to_string());
    }
    if header.starts_with("HEAD (no branch)") {
        return None;
    }
    let end = header.find("...").or_else(|| header.find(" [")).unwrap_or(header.len());
    Some(header[..end].to_string())
}

/// Changed paths in `status --porcelain=v1 -z` records after the header; a
/// rename or copy carries its old path as one more field.
fn changed_count(fields: &[&str]) -> usize {
    let mut count = 0;
    let mut i = 0;
    while i < fields.len() {
        let field = fields[i];
        if field.is_empty() {
            i += 1;
            continue;
        }
        count += 1;
        let x = field.as_bytes()[0];
        i += if x == b'R' || x == b'C' { 2 } else { 1 };
    }
    count
}

/// `git <args>` by the machine's own git, when it exits 0; how a summary
/// reads with Settings' "Git reads in-process" off.
fn cli_stdout(path: &str, args: &[&str]) -> Option<String> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    let out = read_with(path, &args, false).ok()?;
    (out.exit_code == 0).then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

/// `status --porcelain=v1 -b -z`, in-process when [native], else by git.
fn porcelain(path: &str, native: bool) -> Result<Option<String>, String> {
    if native {
        return probe::status_porcelain(path.to_string(), Untracked::Normal, true).map_err(|e| e.to_string());
    }
    if cli_stdout(path, &["rev-parse", "--is-inside-work-tree"]).is_none_or(|inside| inside.trim() != "true") {
        return Ok(None);
    }
    cli_stdout(path, &["status", "--porcelain=v1", "-z", "--branch", "--untracked-files=normal"])
        .map(Some)
        .ok_or_else(|| "git status failed".to_string())
}

/// Whether HEAD has an upstream, and how far ahead of and behind it it is.
fn upstream_distance(path: &str, native: bool) -> Option<(bool, u64, u64)> {
    if native {
        return probe::ahead_behind(path.to_string()).ok().map(|ab| (ab.has_upstream, ab.ahead as u64, ab.behind as u64));
    }
    let Some(counts) = cli_stdout(path, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]) else {
        return Some((false, 0, 0));
    };
    let mut parts = counts.split_whitespace().filter_map(|n| n.parse::<u64>().ok());
    let (behind, ahead) = (parts.next()?, parts.next()?);
    Some((true, ahead, behind))
}

/// The lines `base...HEAD` changes (`git diff --numstat -M`), binaries
/// counting nothing.
fn lines_since(path: &str, base: &str, native: bool) -> Option<(u64, u64)> {
    if native {
        return probe::numstat(path.into(), base.into(), "HEAD".into(), false).ok().map(|lines| (lines.added as u64, lines.deleted as u64));
    }
    let out = cli_stdout(path, &["diff", "--numstat", "-M", &format!("{base}...HEAD")])?;
    let mut totals = (0, 0);
    for line in out.lines() {
        let mut cols = line.split('\t');
        let (Some(added), Some(deleted)) = (cols.next(), cols.next()) else { continue };
        totals.0 += added.parse::<u64>().unwrap_or(0);
        totals.1 += deleted.parse::<u64>().unwrap_or(0);
    }
    Some(totals)
}

/// How a thread's checkouts are read: in-process or by git (Settings' "Git
/// reads in-process"), and whether its lines count from the local base
/// branch rather than origin's (the workspace's Diff base).
#[derive(Clone, Copy, Debug, Default)]
pub struct Reads {
    pub native: bool,
    pub local_base: bool,
}

/// What a branch's lines count from against [target].
/// Remote is `origin/<target>` where that ref exists, else `<target>`;
/// local is `<target>` where it exists, else `origin/<target>`. Nothing
/// fetches.
fn diff_ref_for(path: &str, target: &str, reads: Reads) -> String {
    let exists = |name: &str| {
        let args = ["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")].map(String::from);
        read_with(path, &args, reads.native).is_ok_and(|out| out.exit_code == 0)
    };
    let remote = format!("origin/{target}");
    if reads.local_base {
        if exists(target) {
            return target.to_string();
        }
        return if exists(&remote) { remote } else { target.to_string() };
    }
    if exists(&remote) {
        remote
    } else {
        target.to_string()
    }
}

/// One checkout's branch, upstream distance and changed paths; with
/// [native] false (Settings' "Git reads in-process" off) read by the
/// machine's own git.
pub fn checkout_summary(path: &str, native: bool) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("path".into(), path.into());
    let status = match porcelain(path, native) {
        Ok(Some(s)) => s,
        Ok(None) => {
            out.insert("error".into(), "not a git work tree".into());
            return out;
        }
        Err(e) => {
            out.insert("error".into(), e.into());
            return out;
        }
    };
    let fields: Vec<&str> = status.split('\0').collect();
    let header = fields.first().and_then(|h| h.strip_prefix("## ")).unwrap_or_default();
    out.insert("branch".into(), branch_of(header).map_or(Value::Null, Value::from));
    if let Some((upstream, ahead, behind)) = upstream_distance(path, native) {
        out.insert("upstream".into(), upstream.into());
        out.insert("ahead".into(), ahead.into());
        out.insert("behind".into(), behind.into());
    }
    out.insert("changed".into(), changed_count(&fields[1..]).into());
    out
}

/// Memoized base-comparison metrics keyed by `(head_oid, diff_base_oid, base_head_oid)`.
/// Avoids re-running `numstat`, `rev-list`, and `merge-tree --write-tree` (which
/// writes loose objects into `.git/objects`) when neither OID has changed.
#[derive(Clone, Debug)]
struct BaseComparison {
    lines: Option<(u64, u64)>,
    behind_base: Option<u64>,
    conflict_files: Option<Vec<String>>,
}

type BaseCacheKey = (String, Option<String>, Option<String>);
static BASE_CACHE: LazyLock<Mutex<HashMap<BaseCacheKey, BaseComparison>>> = LazyLock::new(Default::default);

const MAX_PARALLEL_WORKTREES: usize = 6;

/// Where a thread works in [folder]: its worktree there, with that worktree's
/// path, else the folder itself as spelt on disk.
///
/// Polled: the spelling is the one [record] kept when the folder went on the
/// thread; one put on before it kept them is read once, cheaply, and cached.
pub fn checkout_place<'a>(record: &Value, folder: &str, worktrees: &'a [Value]) -> (Option<&'a Value>, String) {
    // The record keeps its folders lowercased
    // and its worktrees' as spelt, so they pair by that key; on a
    // case-sensitive disk an exact match would find no worktree.
    let key = crate::worktrees::normalize_folder(folder);
    let worktree = worktrees.iter().find(|w| {
        w.get("path").and_then(Value::as_str).is_some()
            && w.get("folder").and_then(Value::as_str).is_some_and(|of| same_folder(of, folder) || crate::worktrees::normalize_folder(of) == key)
    });
    let path = match worktree.and_then(|w| w.get("path").and_then(Value::as_str)) {
        Some(path) => path.to_string(),
        None => crate::worktrees::spelt_of(record, folder).unwrap_or_else(|| crate::worktrees::spelt_on_disk(folder)),
    };
    (worktree, path)
}

fn one_checkout(record: &Value, folder: &str, worktrees: &[Value], reads: Reads) -> Value {
    let (worktree, path) = checkout_place(record, folder, worktrees);
    let path = path.as_str();
    let mut summary = if Path::new(path).is_dir() {
        if reads.native {
            native_checkout_with_base(path, worktree, reads)
        } else {
            let mut summary = checkout_summary(path, false);
            if let Some(worktree) = worktree.filter(|_| !summary.contains_key("error")) {
                work_against_base(path, worktree, reads, &mut summary);
            }
            summary
        }
    } else {
        let mut m = Map::new();
        m.insert("path".into(), path.into());
        m.insert("error".into(), "missing".into());
        m
    };
    // Its own work already on its base branch, here or on origin, or in a tag.
    if let Some(w) = worktree.filter(|_| !summary.contains_key("error")) {
        let text = |key: &str| w.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
        if let (Some(branch), Some(base)) = (text("branch"), text("baseBranch")) {
            if let Some(landing) = crate::worktrees::landing_kept(path, branch, base) {
                if let Some(place) = landing.get("in").and_then(Value::as_str) {
                    summary.insert("landedIn".into(), place.into());
                }
                // Landed, its lines and commits are the base's now: a squash or a
                // rebase leaves them counted against it, so every view of the
                // thread (row, card, repo strip, hub) would keep showing them.
                if summary.get("changed").and_then(Value::as_u64).unwrap_or(0) == 0 {
                    for key in ["added", "deleted", "ahead"] {
                        if summary.contains_key(key) {
                            summary.insert(key.into(), 0.into());
                        }
                    }
                }
                summary.insert("landing".into(), landing);
            }
        }
    }
    // The record keeps its folders lowercased on a case-insensitive disk; the
    // name shown is the repo's as spelt on disk, as the record kept it, else
    // as the worktree's folder or the main checkout's path has it, read
    // once and cached for a record that kept none. Nothing listed per poll.
    let spelt = crate::worktrees::spelt_of(record, folder).unwrap_or_else(|| match worktree.and_then(|w| w.get("folder").and_then(Value::as_str)) {
        Some(of) => crate::worktrees::spelt_on_disk(of),
        None => path.to_string(),
    });
    let name = Path::new(&spelt).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| folder.to_string());
    summary.insert("name".into(), name.into());
    summary.insert("folder".into(), folder.into());
    summary.insert("worktree".into(), worktree.is_some().into());
    json!(summary)
}

/// Native single-open `gix` checkout summary + memoized base comparison.
fn native_checkout_with_base(path: &str, worktree: Option<&Value>, reads: Reads) -> Map<String, Value> {
    let text = |key: &str| worktree.and_then(|w| w.get(key)).and_then(Value::as_str).filter(|s| !s.is_empty());
    let base_branch = text("baseBranch");
    let base_commit = text("baseCommit");
    let branch_differs_base = base_branch.filter(|b| Some(*b) != text("branch"));
    let mut out = Map::new();
    out.insert("path".into(), path.into());
    let probed = match probe::checkout_summary(path.to_string(), base_branch.map(str::to_string), base_commit.map(str::to_string), reads.local_base) {
        Ok(Some(p)) => p,
        Ok(None) => {
            out.insert("error".into(), "not a git work tree".into());
            return out;
        }
        Err(e) => {
            out.insert("error".into(), e.to_string().into());
            return out;
        }
    };
    out.insert("branch".into(), probed.branch.map_or(Value::Null, Value::from));
    out.insert("upstream".into(), probed.has_upstream.into());
    out.insert("ahead".into(), (probed.ahead as u64).into());
    out.insert("behind".into(), (probed.behind as u64).into());
    out.insert("changed".into(), probed.changed.into());

    if worktree.is_none() {
        return out;
    }
    let Some(head_oid) = probed.head_oid else {
        return out;
    };
    let diff_base_oid = probed.diff_base_oid;
    let base_head_oid = branch_differs_base.and(probed.base_head_oid);
    if diff_base_oid.is_none() && base_head_oid.is_none() {
        return out;
    }

    let cache_key = (head_oid.clone(), diff_base_oid.clone(), base_head_oid.clone());
    let cached = BASE_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(&cache_key).cloned();
    let cmp = match cached {
        Some(hit) => hit,
        None => {
            let metrics = probe::base_metrics(path.to_string(), head_oid.clone(), diff_base_oid.clone(), base_head_oid.clone()).ok();
            let lines = diff_base_oid.as_ref().and_then(|_| metrics.map(|m| (m.added as u64, m.deleted as u64)));
            let behind_base = match (&base_head_oid, metrics) {
                (Some(base_head), Some(m)) if base_head != &head_oid => Some(m.behind_base as u64),
                _ => None,
            };
            let conflict_files = match (&base_head_oid, behind_base) {
                (Some(base_head), Some(behind)) if behind > 0 => run_merge_tree_conflicts(path, base_head, &head_oid),
                _ => None,
            };
            let computed = BaseComparison { lines, behind_base, conflict_files };
            let mut guard = BASE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            if guard.len() > 512 {
                guard.clear();
            }
            guard.insert(cache_key, computed.clone());
            computed
        }
    };

    if let Some((added, deleted)) = cmp.lines {
        out.insert("added".into(), added.into());
        out.insert("deleted".into(), deleted.into());
    }
    if let (Some(base), Some(behind)) = (branch_differs_base, cmp.behind_base) {
        out.insert("base".into(), base.into());
        out.insert("behindBase".into(), behind.into());
        if let Some(files) = cmp.conflict_files {
            out.insert("conflictFiles".into(), files.into());
        }
    }
    out
}

fn run_merge_tree_conflicts(path: &str, base_head: &str, head: &str) -> Option<Vec<String>> {
    let output = Command::new("git")
        .args(["merge-tree", "--write-tree", base_head, head])
        .current_dir(path)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .ok()?;
    let code = output.status.code().unwrap_or(-1);
    let stdout = String::from_utf8_lossy(&output.stdout);
    merge_tree_conflicts(code, &stdout)
}

/// Each repo on [record] with the checkout the thread works in: its own
/// worktree when it has one, else the repo's main checkout. [reads] is how
/// git is read and which base the lines count from.
pub fn thread_checkouts(record: &Value, reads: Reads) -> Vec<Value> {
    // A thread that merges to main counts from the local trunk, whatever the workspace says.
    let merges_to_main = crate::main_mode::merges_to_main(record);
    let reads = Reads { local_base: reads.local_base || merges_to_main, ..reads };
    let folders: Vec<&str> =
        record.get("folders").and_then(Value::as_array).map(|arr| arr.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    let worktrees = record.get("worktrees").and_then(Value::as_array).cloned().unwrap_or_default();
    if folders.len() <= 1 {
        return folders.into_iter().map(|f| one_checkout(record, f, &worktrees, reads)).collect();
    }
    let workers = folders.len().min(MAX_PARALLEL_WORKTREES);
    let next = AtomicUsize::new(0);
    let results: Vec<Mutex<Option<Value>>> = (0..folders.len()).map(|_| Mutex::new(None)).collect();
    std::thread::scope(|s| {
        for _ in 0..workers {
            s.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::Relaxed);
                if i >= folders.len() {
                    break;
                }
                let val = one_checkout(record, folders[i], &worktrees, reads);
                *results[i].lock().unwrap_or_else(|e| e.into_inner()) = Some(val);
            });
        }
    });
    results.into_iter().filter_map(|m| m.into_inner().unwrap_or_else(|e| e.into_inner())).collect()
}

/// A thread worktree against the base it was cut from: the lines its commits
/// change, how far the base has moved on, and the files merging it would
/// conflict in. The base branch comes first, so the lines read zero once the
/// work lands where a frozen commit would not; the lines count from that
/// branch as Settings' Diff base says.
fn work_against_base(path: &str, worktree: &Value, reads: Reads, out: &mut Map<String, Value>) {
    let text = |key: &str| worktree.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    let base = text("baseBranch");
    let diff_ref = base.map(|target| diff_ref_for(path, target, reads));
    if let Some(from) = diff_ref.as_deref().or(text("baseCommit")) {
        if let Some((added, deleted)) = lines_since(path, from, reads.native) {
            out.insert("added".into(), added.into());
            out.insert("deleted".into(), deleted.into());
        }
    }
    // A branch is never its own base.
    let Some(base) = base.filter(|b| Some(*b) != text("branch")) else {
        return;
    };
    let git = |args: &[&str]| {
        Command::new("git")
            .args(args)
            .current_dir(path)
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::null())
            .output()
            .ok()
            .map(|o| (o.status.code().unwrap_or(-1), String::from_utf8_lossy(&o.stdout).into_owned()))
    };
    let Some((0, heads)) = git(&["rev-parse", "HEAD", &format!("{base}^{{commit}}")]) else {
        return;
    };
    let heads: Vec<&str> = heads.lines().map(str::trim).collect();
    let [head, base_head] = heads[..] else {
        return;
    };
    if head == base_head {
        return;
    }
    // Memoize by (head, base_head) in the CLI fallback path too so repeated
    // polls never re-run rev-list or merge-tree --write-tree on unchanged OIDs.
    let cache_key = (head.to_string(), None, Some(base_head.to_string()));
    let cached = BASE_CACHE.lock().unwrap_or_else(|e| e.into_inner()).get(&cache_key).cloned();
    let (behind, conflict_files) = match cached {
        Some(hit) => (hit.behind_base.unwrap_or(0), hit.conflict_files),
        None => {
            let behind = git(&["rev-list", "--count", &format!("{head}..{base_head}")])
                .filter(|(code, _)| *code == 0)
                .and_then(|(_, count)| count.trim().parse::<u64>().ok())
                .unwrap_or(0);
            let conflict_files = if behind > 0 { run_merge_tree_conflicts(path, base_head, head) } else { None };
            let mut guard = BASE_CACHE.lock().unwrap_or_else(|e| e.into_inner());
            if guard.len() > 512 {
                guard.clear();
            }
            guard.insert(cache_key, BaseComparison { lines: None, behind_base: Some(behind), conflict_files: conflict_files.clone() });
            (behind, conflict_files)
        }
    };
    out.insert("base".into(), base.into());
    out.insert("behindBase".into(), behind.into());
    if let Some(files) = conflict_files {
        out.insert("conflictFiles".into(), files.into());
    }
}

/// The paths `merge-tree --write-tree` names as
/// conflicted, each once however many stages it has. Empty when clean, None
/// when it could not run.
pub(crate) fn merge_tree_conflicts(code: i32, stdout: &str) -> Option<Vec<String>> {
    match code {
        0 => Some(Vec::new()),
        1 => {
            let mut files: Vec<String> = Vec::new();
            // The first stanza after the tree id is `<mode> <oid> <stage>\t<path>`.
            for line in stdout.lines().skip(1).take_while(|l| !l.trim().is_empty()) {
                if let Some((_, file)) = line.split_once('\t') {
                    let file = file.trim().to_string();
                    if !files.contains(&file) {
                        files.push(file);
                    }
                }
            }
            Some(files)
        }
        _ => None,
    }
}

/// Worktrees are keyed lowercased off Linux.
pub(crate) fn same_folder(a: &str, b: &str) -> bool {
    let trim = |s: &str| s.trim_end_matches(['/', '\\']).replace('\\', "/");
    if crate::threads::case_insensitive() {
        trim(a).to_lowercase() == trim(b).to_lowercase()
    } else {
        trim(a) == trim(b)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_branch_from_a_porcelain_header() {
        assert_eq!(branch_of("main...origin/main [ahead 1]").as_deref(), Some("main"));
        assert_eq!(branch_of("feature/x").as_deref(), Some("feature/x"));
        assert_eq!(branch_of("No commits yet on main").as_deref(), Some("main"));
        assert_eq!(branch_of("HEAD (no branch)"), None);
    }

    #[test]
    fn counts_a_rename_once() {
        assert_eq!(changed_count(&[" M a.txt", "R  new.txt", "old.txt", "?? b", ""]), 3);
    }

    #[test]
    fn a_lowercased_folder_finds_its_worktree_and_its_spelling_on_disk() {
        let root = std::env::temp_dir().join(format!("cs-git-case-{}", std::process::id()));
        let repo = root.join("Mixed/Repo");
        let wt = root.join("wt");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        let (repo, wt) = (repo.to_string_lossy().into_owned(), wt.to_string_lossy().into_owned());
        let key = crate::worktrees::normalize_folder(&repo);
        let reads = Reads { native: false, local_base: false };

        let with = json!({"folders": [key], "worktrees": [{"folder": repo, "path": wt}]});
        let [checkout] = thread_checkouts(&with, reads).try_into().unwrap();
        assert_eq!(checkout["path"], json!(wt));
        assert_eq!(checkout["worktree"], json!(true));
        assert_ne!(checkout["error"], json!("missing"));

        let without = json!({"folders": [key]});
        let [checkout] = thread_checkouts(&without, reads).try_into().unwrap();
        assert_eq!(checkout["path"], json!(repo));
        assert_ne!(checkout["error"], json!("missing"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// The git poll reads every thread's checkouts every few seconds: it lists
    /// no folder, however big the repo's parent, and reads a spelling from the
    /// disk at most once for a record that kept none.
    #[test]
    fn the_checkouts_poll_lists_no_folder_and_reads_a_spelling_at_most_once() {
        let root = std::env::temp_dir().join(format!("cs-git-poll-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let big = root.join("Big");
        let repo = big.join("MyProject");
        std::fs::create_dir_all(&repo).unwrap();
        // A parent like ~/Downloads, or a $TMPDIR the edge run filled.
        for i in 0..5000 {
            std::fs::write(big.join(format!("f{i}")), "").unwrap();
        }
        let repo = repo.to_string_lossy().into_owned();
        let key = crate::worktrees::normalize_folder(&repo);
        let reads = Reads { native: false, local_base: false };

        // Kept as it went on the thread: the record's spelling, nothing read again.
        let mut kept = Map::new();
        kept.insert("folders".into(), json!([key]));
        crate::worktrees::keep_spelling(&mut kept, &key);
        assert_eq!(kept["spelt"][&key], json!(repo), "the spelling read once as the folder goes on");
        let kept = Value::Object(kept);
        let before = crate::worktrees::spelt_reads();
        let started = std::time::Instant::now();
        for _ in 0..50 {
            let [checkout] = thread_checkouts(&kept, reads).try_into().unwrap();
            assert_eq!(checkout["name"], json!("MyProject"));
            assert_eq!(checkout["path"], json!(repo));
        }
        assert_eq!(crate::worktrees::spelt_reads(), before, "no spelling read, no folder listed, per poll");

        // Put on before records kept spellings: read once, then from the cache.
        let other = big.join("OtherRepo");
        std::fs::create_dir_all(&other).unwrap();
        let old = json!({"folders": [crate::worktrees::normalize_folder(&other.to_string_lossy())]});
        let before = crate::worktrees::spelt_reads();
        for _ in 0..50 {
            let [checkout] = thread_checkouts(&old, reads).try_into().unwrap();
            assert_eq!(checkout["name"], json!("OtherRepo"));
        }
        let after = crate::worktrees::spelt_reads();
        assert_eq!(after.0 - before.0, 1, "read once for fifty polls");
        if cfg!(any(target_os = "macos", windows)) {
            assert_eq!(after.1, before.1, "the system's resolver lists nothing");
        } else {
            assert!(after.1 - before.1 <= 2, "only the parts missing as given are listed: {after:?} {before:?}");
        }
        assert!(started.elapsed() < std::time::Duration::from_secs(20), "a hundred polls took {:?}", started.elapsed());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_checkout_is_named_as_its_repo_is_spelt_on_disk_not_as_the_record_keeps_it() {
        let root = std::env::temp_dir().join(format!("cs-git-name-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let repo = root.join("Code/MyProject");
        let wt = root.join("wt/myproject-x");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        let (repo, wt) = (repo.to_string_lossy().into_owned(), wt.to_string_lossy().into_owned());
        let key = crate::worktrees::normalize_folder(&repo);
        let reads = Reads { native: false, local_base: false };
        let named = |record: Value| {
            let [checkout] = thread_checkouts(&record, reads).try_into().unwrap();
            (checkout["name"].clone(), checkout["folder"].clone())
        };

        // In place, as a folder added through Add folder that has no commit yet.
        assert_eq!(named(json!({"folders": [key]})), (json!("MyProject"), json!(key)), "the key stays the record's");
        // In its worktree, whose leaf is not the repo's.
        assert_eq!(named(json!({"folders": [key], "worktrees": [{"folder": repo, "path": wt}]})).0, json!("MyProject"));
        // A worktree that kept the folder as the record spells it.
        assert_eq!(named(json!({"folders": [key], "worktrees": [{"folder": key, "path": wt}]})).0, json!("MyProject"));
        // Gone from the disk: named as the record has it.
        let gone = format!("{}/Gone", root.to_string_lossy());
        assert_eq!(named(json!({"folders": [gone]})).0, json!("Gone"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_squash_merged_worktree_counts_no_lines_or_commits_of_its_own() {
        let root = std::env::temp_dir().join(format!("cs-git-squash-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (repo, wt) = (root.join("repo"), root.join("wt"));
        std::fs::create_dir_all(&repo).unwrap();
        let sh = |dir: &std::path::Path, args: &[&str]| {
            let ok = Command::new("git")
                .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"])
                .args(args)
                .current_dir(dir)
                .output()
                .unwrap()
                .status
                .success();
            assert!(ok, "git {args:?}");
        };
        let write = |dir: &std::path::Path, name: &str| std::fs::write(dir.join(name), format!("{name}\n")).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        write(&repo, "base.txt");
        sh(&repo, &["add", "."]);
        sh(&repo, &["commit", "-q", "-m", "base"]);
        sh(&repo, &["worktree", "add", "-q", "-b", "fix/x", wt.to_str().unwrap()]);
        for name in ["a.txt", "b.txt"] {
            write(&wt, name);
            sh(&wt, &["add", "."]);
            sh(&wt, &["commit", "-q", "-m", name]);
        }
        let (repo_s, wt_s) = (repo.to_string_lossy().into_owned(), wt.to_string_lossy().into_owned());
        let record = json!({"folders": [repo_s], "worktrees": [{"folder": repo_s, "path": wt_s, "branch": "fix/x", "baseBranch": "main"}]});
        let reads = Reads { native: false, local_base: true };

        let [before] = thread_checkouts(&record, reads).try_into().unwrap();
        assert_eq!(before["added"], json!(2), "its own lines before it lands: {before}");

        sh(&repo, &["merge", "-q", "--squash", "fix/x"]);
        sh(&repo, &["commit", "-q", "-m", "squash"]);
        let [after] = thread_checkouts(&record, reads).try_into().unwrap();
        assert_eq!(after["landedIn"], json!("main"), "{after}");
        assert_eq!((after["added"].clone(), after["deleted"].clone()), (json!(0), json!(0)), "{after}");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn refuses_a_write() {
        let args = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
        assert!(read(".", &args("commit -m x")).is_err());
        assert!(read(".", &args("-c core.pager=x log")).is_err());
        assert!(read(".", &args("diff --output=/tmp/x")).is_err());
        assert!(read(".", &args("branch -D main")).is_err());
    }
}
