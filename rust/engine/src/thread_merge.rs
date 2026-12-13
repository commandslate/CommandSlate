// A thread's base merged
// into its own branch, in each worktree the thread edits. Fast-forward when
// the branch has nothing of its own, else a merge commit; the thread's
// commits are never rewritten. A conflict changes nothing and comes back as
// one instruction for the thread's agent.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Value};

use crate::git::merge_tree_conflicts;
use crate::link_thread_writes::{count, git, in_progress, plural};

/// One repo's outcome.
pub struct RepoResult {
    pub repo: String,
    pub branch: String,
    pub base: String,
    /// `done`, `upToDate`, `skipped`, `failed` or `conflicted`.
    pub outcome: &'static str,
    pub message: String,
    pub commit_count: i64,
    pub fast_forward: bool,
    pub conflict_files: Vec<String>,
}

impl RepoResult {
    pub fn wire(&self) -> Value {
        json!({
            "repo": self.repo,
            "branch": self.branch,
            "base": self.base,
            "outcome": self.outcome,
            "message": self.message,
            "commitCount": self.commit_count,
            "fastForward": self.fast_forward,
            "conflictFiles": self.conflict_files,
        })
    }
}

/// Merges the base into the thread's branch. Refuses on a wrong branch, a merge or rebase in
/// progress, or uncommitted changes. A conflict `merge-tree` finds leaves the
/// worktree untouched; one only the real merge finds is aborted.
pub fn merge_into_branch(dir: &str, branch: &str, source: &str, repo: &str) -> RepoResult {
    let result = |outcome: &'static str, message: String| RepoResult {
        repo: repo.into(),
        branch: branch.into(),
        base: source.into(),
        outcome,
        message,
        commit_count: 0,
        fast_forward: false,
        conflict_files: Vec::new(),
    };
    let head = git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]);
    if !head.ok() {
        return result("skipped", format!("Could not read the {repo} worktree ({}).", head.first_line()));
    }
    if head.out() != branch {
        return result("skipped", format!("The {repo} worktree is on \"{}\", not \"{branch}\".", head.out()));
    }
    let behind = count(dir, &format!("{branch}..{source}"));
    if behind == 0 {
        return result("upToDate", format!("{branch} already has {source}."));
    }
    if in_progress(dir) {
        return result("skipped", format!("A merge or rebase is in progress in the {repo} worktree."));
    }
    let status = git(dir, &["status", "--porcelain"]);
    if !status.ok() || !status.out().is_empty() {
        return result("skipped", format!("The {repo} worktree has uncommitted changes."));
    }
    if count(dir, &format!("{source}..{branch}")) == 0 {
        let ff = git(dir, &["merge", "--ff-only", source]);
        if !ff.ok() {
            return result("failed", format!("Could not fast-forward {branch} to {source} in {repo}: {}", ff.first_line()));
        }
        return RepoResult {
            commit_count: behind,
            fast_forward: true,
            ..result("done", format!("Fast-forwarded {branch} to {source} in {repo} ({}).", plural(behind)))
        };
    }
    let tree = git(dir, &["merge-tree", "--write-tree", branch, source]);
    if let Some(predicted) = merge_tree_conflicts(tree.code, &tree.stdout).filter(|files| !files.is_empty()) {
        return RepoResult {
            conflict_files: predicted,
            ..result("conflicted", format!("Merging {source} into {branch} in {repo} would conflict; nothing was changed."))
        };
    }
    let merged = git(dir, &["merge", "--no-edit", "-m", &format!("Merge {source} into {branch}"), source]);
    if merged.ok() {
        return RepoResult { commit_count: behind, ..result("done", format!("Merged {source} into {branch} in {repo} ({}).", plural(behind))) };
    }
    let unmerged = git(dir, &["diff", "--name-only", "--diff-filter=U"]);
    let conflicts: Vec<String> =
        if unmerged.ok() { unmerged.out().lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect() } else { Vec::new() };
    let abort = git(dir, &["merge", "--abort"]);
    if !abort.ok() {
        return result(
            "failed",
            format!(
                "Merging {source} into {branch} in {repo} stopped and rolling it back FAILED ({}). Finish or abort it in {dir}.",
                abort.first_line()
            ),
        );
    }
    if conflicts.is_empty() {
        return result("failed", format!("Could not merge {source} into {branch} in {repo}: {}", merged.first_line()));
    }
    RepoResult {
        conflict_files: conflicts,
        ..result("conflicted", format!("Merging {source} into {branch} in {repo} conflicted and was rolled back; nothing was changed."))
    }
}

/// What the thread's agent is told to do about a
/// merge that conflicts.
pub fn conflict_instruction(repo: &str, dir: &str, branch: &str, source: &str, files: &[String]) -> String {
    let listed = if files.is_empty() {
        "files git will list when the merge stops".to_string()
    } else {
        files.iter().map(|f| format!("`{f}`")).collect::<Vec<_>>().join(", ")
    };
    format!(
        "The operator asked to merge \"{source}\" into this thread's branch \"{branch}\" in {repo}, and it conflicts in: {listed}. \
         The board changed nothing. In the {repo} worktree ({dir}), on \"{branch}\", run `git merge {source}`, resolve each \
         conflicted file keeping what this thread set out to do as well as what {source} brought, make sure it still builds, \
         then `git add` those files and `git commit --no-edit`. Touch no other files, do not rebase, and do not push or \
         force-push. Report when it is done, or what stopped you."
    )
}

/// What merging each base into [record]'s worktrees came to.
pub struct Report {
    pub results: Vec<RepoResult>,
    /// What to tell the thread's agent about the repos that conflicted.
    pub hand_off: Option<String>,
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

/// The worktrees [record] edits that are still on disk.
fn mergeable(record: &Value) -> Vec<&Value> {
    let roles = record.get("repoRoles").and_then(Value::as_object);
    let read_only = |folder: &str| {
        roles.is_some_and(|roles| roles.iter().any(|(key, role)| crate::git::same_folder(key, folder) && role.as_str() == Some("investigate")))
    };
    record
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|w| !read_only(&text(w, "folder")) && Path::new(&text(w, "path")).is_dir())
        .collect()
}

/// The local branches that can be merged into
/// [record], bases first and then the most recently committed, as the
/// `mergeCandidates` reply lists them. Never one of the thread's own.
pub fn candidates(record: &Value) -> Value {
    let worktrees: Vec<&Value> = record.get("worktrees").and_then(Value::as_array).into_iter().flatten().collect();
    let own: Vec<String> = worktrees.iter().map(|w| text(w, "branch")).collect();
    let bases: Vec<String> = worktrees.iter().map(|w| text(w, "baseBranch")).filter(|b| !b.is_empty()).collect();
    let mut found: Vec<Value> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for worktree in mergeable(record) {
        let format = "--format=%(refname:short)%00%(committerdate:unix)%00%(contents:subject)";
        let refs = git(&text(worktree, "path"), &["for-each-ref", "--sort=-committerdate", format, "refs/heads"]);
        if !refs.ok() {
            continue;
        }
        for line in refs.out().lines() {
            let mut parts = line.split('\0');
            let name = parts.next().unwrap_or_default().trim().to_string();
            if name.is_empty() || own.contains(&name) || seen.contains(&name) {
                continue;
            }
            let mut one = json!({"name": name, "subject": "", "isBase": bases.contains(&name)});
            if let Some(seconds) = parts.next().and_then(|s| s.trim().parse::<i64>().ok()) {
                one["lastCommitAt"] = json!(seconds);
            }
            one["subject"] = json!(parts.next().unwrap_or_default().trim());
            seen.push(name);
            found.push(one);
        }
    }
    // Stable, so each half keeps git's newest-first order.
    found.sort_by_key(|one| one["isBase"] != json!(true));
    json!({"type": "mergeCandidates", "branch": own.first().cloned().unwrap_or_default(), "branches": found})
}

static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b[0-9a-f]{7,40}\b").unwrap());

/// The commits [base] has that [branch] lacks and that the thread's own chat
/// ([said]) names by hash, as `<short> <subject>`: work the thread's agent
/// committed on the base instead of its branch, as `git commit` and
/// `git log` print it into the chat.
pub fn own_commits_on_base(dir: &str, branch: &str, base: &str, said: &str) -> Vec<String> {
    let named: Vec<&str> = HEX.find_iter(said).map(|m| m.as_str()).collect();
    if named.is_empty() {
        return Vec::new();
    }
    let log = git(dir, &["log", "--format=%H%x00%s", &format!("{branch}..{base}")]);
    if !log.ok() {
        return Vec::new();
    }
    log.out()
        .lines()
        .filter_map(|line| line.split_once('\0'))
        .filter(|(sha, _)| named.iter().any(|n| sha.starts_with(n)))
        .map(|(sha, subject)| format!("{} {subject}", &sha[..sha.len().min(9)]))
        .collect()
}

/// What a thread's chats hold, every provider's transcript in one: what
/// `own_commits_on_base` looks for hashes in. Empty when there is none.
pub fn thread_said(workspace: &Path, thread_id: &str) -> String {
    let chat = workspace.join("threads").join(thread_id).join("chat");
    let Ok(entries) = std::fs::read_dir(chat) else {
        return String::new();
    };
    entries
        .flatten()
        .filter(|e| e.path().extension().is_some_and(|x| x == "ndjson"))
        .filter_map(|e| std::fs::read_to_string(e.path()).ok())
        .collect::<Vec<_>>()
        .join("\n")
}

/// `mergeIntoThread`: each worktree the thread edits and that is still on
/// disk takes [source], or with none its own base (the repo's trunk when
/// none is recorded). A repo with no local [source] branch is left out.
///
/// The base merge, with no [source], refuses a repo whose base has commits
/// the thread's own chat ([said]) names: they are its agent's work landed on
/// the base by mistake, and a fast-forward would carry them onto the branch
/// and leave the base looking right. Picking the base as [source] takes them.
pub fn merge_into(record: &Value, source: Option<&str>, said: &str) -> Report {
    let mut results = Vec::new();
    let mut instructions = Vec::new();
    for worktree in mergeable(record) {
        let (folder, path, branch) = (text(worktree, "folder"), text(worktree, "path"), text(worktree, "branch"));
        if let Some(source) = source {
            if !git(&path, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{source}")]).ok() {
                continue;
            }
        }
        let repo = folder.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default().to_string();
        let recorded = text(worktree, "baseBranch");
        let base = match source {
            Some(source) => source.to_string(),
            None if recorded.is_empty() => crate::worktrees::local_trunk(&folder),
            None => recorded,
        };
        if source.is_none() {
            let own = own_commits_on_base(&path, &branch, &base, said);
            if !own.is_empty() {
                results.push(RepoResult {
                    repo: repo.clone(),
                    branch: branch.clone(),
                    base: base.clone(),
                    outcome: "skipped",
                    message: format!(
                        "{base} has {} this thread's chat names as its own ({}), so they look like this thread's work committed on {base} instead of {branch}. Nothing was merged. Move them onto {branch} and off {base}, or merge {base} from \"Merge threads into this\" to take them as they are.",
                        plural(own.len() as i64),
                        own.join("; "),
                    ),
                    commit_count: own.len() as i64,
                    fast_forward: false,
                    conflict_files: Vec::new(),
                });
                continue;
            }
        }
        let result = merge_into_branch(&path, &branch, &base, &repo);
        if result.outcome == "conflicted" {
            instructions.push(conflict_instruction(&repo, &path, &result.branch, &result.base, &result.conflict_files));
        }
        results.push(result);
    }
    Report { results, hand_off: (!instructions.is_empty()).then(|| instructions.join("\n\n")) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn run(dir: &Path, args: &[&str]) {
        let r = git(&dir.to_string_lossy(), args);
        assert!(r.ok(), "git {args:?}: {}", r.error());
    }

    /// A repo on `main` with one commit and a `thread` branch checked out.
    fn repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-thread-merge-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        run(&dir, &["init", "-q", "-b", "main"]);
        run(&dir, &["config", "user.email", "t@example.com"]);
        run(&dir, &["config", "user.name", "T"]);
        run(&dir, &["config", "commit.gpgsign", "false"]);
        fs::write(dir.join("a.txt"), "one\n").unwrap();
        run(&dir, &["add", "."]);
        run(&dir, &["commit", "-q", "-m", "first"]);
        run(&dir, &["checkout", "-q", "-b", "thread"]);
        dir
    }

    fn commit(dir: &Path, branch: &str, file: &str, body: &str) {
        run(dir, &["checkout", "-q", branch]);
        fs::write(dir.join(file), body).unwrap();
        run(dir, &["add", "."]);
        run(dir, &["commit", "-q", "-m", &format!("{branch} {file}")]);
    }

    #[test]
    fn fast_forwards_merges_and_leaves_a_conflict_untouched() {
        let dir = repo("flow");
        let at = dir.to_string_lossy().to_string();
        assert_eq!(merge_into_branch(&at, "thread", "main", "r").outcome, "upToDate");

        commit(&dir, "main", "b.txt", "base\n");
        run(&dir, &["checkout", "-q", "thread"]);
        let ff = merge_into_branch(&at, "thread", "main", "r");
        assert_eq!((ff.outcome, ff.fast_forward, ff.commit_count), ("done", true, 1));

        commit(&dir, "thread", "c.txt", "mine\n");
        commit(&dir, "main", "d.txt", "theirs\n");
        run(&dir, &["checkout", "-q", "thread"]);
        let merged = merge_into_branch(&at, "thread", "main", "r");
        assert_eq!((merged.outcome, merged.fast_forward, merged.commit_count), ("done", false, 1));
        assert!(dir.join("d.txt").exists());

        commit(&dir, "thread", "a.txt", "mine\n");
        commit(&dir, "main", "a.txt", "theirs\n");
        run(&dir, &["checkout", "-q", "thread"]);
        let head = git(&at, &["rev-parse", "HEAD"]).out().to_string();
        let clash = merge_into_branch(&at, "thread", "main", "r");
        assert_eq!(clash.outcome, "conflicted");
        assert_eq!(clash.conflict_files, vec!["a.txt".to_string()]);
        assert_eq!(git(&at, &["rev-parse", "HEAD"]).out(), head);
        assert!(git(&at, &["status", "--porcelain"]).out().is_empty());

        fs::write(dir.join("a.txt"), "dirty\n").unwrap();
        assert_eq!(merge_into_branch(&at, "thread", "main", "r").outcome, "skipped");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_picked_branch_is_offered_and_merged_and_a_missing_one_is_left_out() {
        let dir = repo("pick");
        let at = dir.to_string_lossy().to_string();
        run(&dir, &["branch", "feature/other", "main"]);
        commit(&dir, "feature/other", "o.txt", "other\n");
        run(&dir, &["checkout", "-q", "thread"]);
        let record = json!({"worktrees": [{"folder": at, "path": at, "branch": "thread", "baseBranch": "main"}]});

        let listed = candidates(&record);
        assert_eq!(listed["branch"], "thread");
        let names: Vec<&str> = listed["branches"].as_array().unwrap().iter().map(|b| b["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["main", "feature/other"]);
        assert_eq!(listed["branches"][0]["isBase"], true);
        assert_eq!(listed["branches"][1]["subject"], "feature/other o.txt");

        assert!(merge_into(&record, Some("no-such"), "").results.is_empty());
        let merged = merge_into(&record, Some("feature/other"), "");
        assert_eq!((merged.results[0].outcome, merged.results[0].base.as_str()), ("done", "feature/other"));
        assert!(dir.join("o.txt").exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_base_merge_will_not_carry_the_threads_own_commits_off_the_base() {
        let dir = repo("own");
        let at = dir.to_string_lossy().to_string();
        commit(&dir, "main", "m.txt", "mine on main\n");
        run(&dir, &["checkout", "-q", "thread"]);
        let sha = git(&at, &["rev-parse", "main"]).out().to_string();
        let record = json!({"worktrees": [{"folder": at, "path": at, "branch": "thread", "baseBranch": "main"}]});
        let head = git(&at, &["rev-parse", "HEAD"]).out().to_string();

        // The chat printed the commit as `git commit` / `git log` do.
        let said = format!(r#"{{"text":"{} main m.txt\nShell"}}"#, &sha[..9]);
        let refused = merge_into(&record, None, &said);
        assert_eq!(refused.results[0].outcome, "skipped");
        assert!(refused.results[0].message.contains(&format!("{} main m.txt", &sha[..9])), "{}", refused.results[0].message);
        assert_eq!(git(&at, &["rev-parse", "HEAD"]).out(), head, "nothing was merged");

        // A chat that never named it fast-forwards as before.
        let other = merge_into(&record, None, "deadbeefcafe 1234567 unrelated");
        assert_eq!((other.results[0].outcome, other.results[0].fast_forward), ("done", true));

        // Picking the base by name takes them on purpose.
        run(&dir, &["reset", "-q", "--hard", &head]);
        let picked = merge_into(&record, Some("main"), &said);
        assert_eq!(picked.results[0].outcome, "done");
        let _ = fs::remove_dir_all(&dir);
    }
}
