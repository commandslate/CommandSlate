// Land: threads' branches brought into a base branch (local `main`) as one,
// in each repo. The work happens in an integration worktree cut from the
// base, never in the main checkout: `predict` simulates the merges with
// `merge-tree` and moves no branch, `integrate` merges each branch in turn
// in that worktree and stops at the first conflict, and `advance` moves
// every repo's base to its integration tip only once all of them are ready,
// as a compare-and-swap, rolling back the repos it already moved when one
// fails. `undo` puts the bases back while nothing has landed on top.
//
// Nothing here pushes, forces, skips a hook or touches a dirty checkout.
// Test it only against scratch repos.

use std::path::Path;

use crate::worktrees::{git, Run};

/// One thread's branch to land.
#[derive(Clone, Debug, PartialEq)]
pub struct Source {
    pub thread_id: String,
    pub title: String,
    pub branch: String,
}

/// What merging one source does (predicted) or did.
#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    /// The branch is not in the repo.
    Missing,
    /// The base already has it.
    Nothing,
    /// Merged: its commits the base lacked.
    Merged { commits: i64 },
    /// It conflicts with what is merged before it, in these files.
    Conflict { files: Vec<String> },
}

impl Step {
    pub fn wire(&self) -> &'static str {
        match self {
            Step::Missing => "missing",
            Step::Nothing => "nothing",
            Step::Merged { .. } => "merged",
            Step::Conflict { .. } => "conflict",
        }
    }
}

fn run(dir: &str, args: &[&str]) -> Run {
    git(dir, args, None)
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

fn error(r: &Run) -> String {
    let e = r.stderr.trim();
    if e.is_empty() {
        r.out().to_string()
    } else {
        e.lines().last().unwrap_or(e).to_string()
    }
}

/// The commit [name] names in [dir], or None.
pub fn sha(dir: &str, name: &str) -> Option<String> {
    let r = run(dir, &["rev-parse", "--verify", "--quiet", &format!("{name}^{{commit}}")]);
    (r.ok && !r.out().is_empty()).then(|| r.out().to_string())
}

fn is_ancestor(dir: &str, a: &str, b: &str) -> bool {
    run(dir, &["merge-base", "--is-ancestor", a, b]).ok
}

fn count(dir: &str, range: &str) -> i64 {
    run(dir, &["rev-list", "--count", range]).out().parse().unwrap_or(0)
}

/// The merges of [sources] into [base] in turn, simulated in [dir] without
/// moving any branch: each step against the tip the clean ones before it
/// would leave. A conflict leaves the tip where it was, so the rest are
/// still predicted. Dangling commits it writes are git's to collect.
pub fn predict(dir: &str, base: &str, sources: &[Source]) -> Result<Vec<Step>, String> {
    let mut tip = sha(dir, base).ok_or_else(|| format!("{dir} has no branch {base}."))?;
    let mut out = Vec::new();
    for s in sources {
        let Some(head) = sha(dir, &format!("refs/heads/{}", s.branch)) else {
            out.push(Step::Missing);
            continue;
        };
        if is_ancestor(dir, &head, &tip) {
            out.push(Step::Nothing);
            continue;
        }
        let commits = count(dir, &format!("{tip}..{head}"));
        let tree = run(dir, &["merge-tree", "--write-tree", "--name-only", "--no-messages", &tip, &head]);
        if !tree.ok {
            if tree.stdout.trim().is_empty() {
                return Err(format!("git merge-tree failed in {dir}: {}", error(&tree)));
            }
            out.push(Step::Conflict { files: lines(&tree.stdout).into_iter().skip(1).collect() });
            continue;
        }
        let tree_id = tree.out().lines().next().unwrap_or_default().to_string();
        let message = format!("Merge branch '{}'", s.branch);
        let commit = run(dir, &["commit-tree", &tree_id, "-p", &tip, "-p", &head, "-m", &message]);
        if !commit.ok || commit.out().is_empty() {
            return Err(format!("git commit-tree failed in {dir}: {}", error(&commit)));
        }
        tip = commit.out().to_string();
        out.push(Step::Merged { commits });
    }
    Ok(out)
}

/// Cuts the integration worktree at [path] on a new [branch] from [base]'s
/// tip in repo [dir], and returns that tip: the base's value the land
/// moves from.
pub fn cut(dir: &str, base: &str, branch: &str, path: &Path) -> Result<String, String> {
    let at = sha(dir, &format!("refs/heads/{base}")).ok_or_else(|| format!("{dir} has no branch {base}."))?;
    if sha(dir, &format!("refs/heads/{branch}")).is_some() {
        return Err(format!("A branch {branch} already exists in {dir}."));
    }
    let p = path.to_string_lossy();
    let made = run(dir, &["worktree", "add", "-q", "-b", branch, &p, &at]);
    if !made.ok {
        return Err(format!("Could not cut the integration worktree in {dir}: {}", error(&made)));
    }
    Ok(at)
}

/// Merges [source] into the integration worktree [wt] with a merge commit.
/// A conflict is rolled back and named, so the worktree is clean after
/// every call.
pub fn merge_one(wt: &str, source: &Source) -> Result<Step, String> {
    let Some(head) = sha(wt, &format!("refs/heads/{}", source.branch)) else {
        return Ok(Step::Missing);
    };
    if is_ancestor(wt, &head, "HEAD") {
        return Ok(Step::Nothing);
    }
    let commits = count(wt, &format!("HEAD..{head}"));
    let message = if source.title.is_empty() {
        format!("Merge branch '{}'", source.branch)
    } else {
        format!("Merge branch '{}' ({})", source.branch, source.title)
    };
    let merged = run(wt, &["merge", "--no-ff", "--no-edit", "-m", &message, &source.branch]);
    if merged.ok {
        return Ok(Step::Merged { commits });
    }
    let files = lines(&run(wt, &["diff", "--name-only", "--diff-filter=U"]).stdout);
    let abort = run(wt, &["merge", "--abort"]);
    if !abort.ok {
        return Err(format!("Merging {} conflicted and rolling it back failed in {wt}: {}", source.branch, error(&abort)));
    }
    if files.is_empty() {
        return Err(format!("git merge {} failed in {wt}: {}", source.branch, error(&merged)));
    }
    Ok(Step::Conflict { files })
}

/// Merges [sources] in turn into [wt], stopping at the first conflict:
/// the steps taken, the last being that conflict when there is one.
pub fn integrate(wt: &str, sources: &[Source]) -> Result<Vec<Step>, String> {
    let mut out = Vec::new();
    for s in sources {
        let step = merge_one(wt, s)?;
        let stop = matches!(step, Step::Conflict { .. });
        out.push(step);
        if stop {
            break;
        }
    }
    Ok(out)
}

/// One repo's base to move: from [from] to [to].
#[derive(Clone, Debug)]
pub struct Move {
    pub repo: String,
    /// Any checkout of the repo; the refs are shared.
    pub dir: String,
    pub base: String,
    pub from: String,
    pub to: String,
}

/// The checkout that has [branch] checked out in the repo [dir] is in.
fn checkout_of(dir: &str, branch: &str) -> Option<String> {
    let listed = run(dir, &["worktree", "list", "--porcelain"]);
    let mut path = None;
    let want = format!("branch refs/heads/{branch}");
    for line in listed.stdout.lines() {
        if let Some(p) = line.strip_prefix("worktree ") {
            path = Some(p.to_string());
        } else if line.trim() == want {
            return path;
        }
    }
    None
}

/// Moves [base] from [from] to [to] in [dir]'s repo, only while it is still
/// at [from]. A checked-out base moves by a fast-forward in its checkout,
/// which must be clean; otherwise its ref moves as a compare-and-swap.
fn shift(dir: &str, base: &str, from: &str, to: &str) -> Result<(), String> {
    let now = sha(dir, &format!("refs/heads/{base}"));
    if now.as_deref() != Some(from) {
        return Err(format!("{base} moved while this was being landed; plan the land again."));
    }
    match checkout_of(dir, base) {
        Some(co) => {
            let status = run(&co, &["status", "--porcelain", "--untracked-files=no"]);
            if !status.ok || !status.out().is_empty() {
                return Err(format!("{co} has {base} checked out with uncommitted changes; commit or stash them first."));
            }
            let forward = is_ancestor(dir, from, to);
            let moved = if forward {
                run(&co, &["merge", "--ff-only", "-q", to])
            } else {
                // Only an undo goes backwards: the checkout is clean and at `from`.
                run(&co, &["reset", "--keep", "-q", to])
            };
            if moved.ok {
                Ok(())
            } else {
                Err(format!("Could not move {base} in {co}: {}", error(&moved)))
            }
        }
        None => {
            let r = run(dir, &["update-ref", "-m", "land", &format!("refs/heads/{base}"), to, from]);
            if r.ok {
                Ok(())
            } else {
                Err(format!("Could not move {base} in {dir}: {}", error(&r)))
            }
        }
    }
}

/// Moves every repo's base, all or none: when one fails, the ones already
/// moved go back, and the error names what failed (and any repo that could
/// not go back).
pub fn advance(moves: &[Move]) -> Result<(), String> {
    for m in moves {
        if !is_ancestor(&m.dir, &m.from, &m.to) {
            return Err(format!("In {}, the integration branch does not contain {}; nothing was moved.", m.repo, m.base));
        }
    }
    for (i, m) in moves.iter().enumerate() {
        if let Err(why) = shift(&m.dir, &m.base, &m.from, &m.to) {
            let stuck: Vec<String> = moves[..i]
                .iter()
                .filter_map(|done| shift(&done.dir, &done.base, &done.to, &done.from).err().map(|e| format!("{}: {e}", done.repo)))
                .collect();
            return Err(if stuck.is_empty() {
                format!("{}: {why} Nothing was moved.", m.repo)
            } else {
                format!("{}: {why} Putting back the repos already moved FAILED: {}", m.repo, stuck.join("; "))
            });
        }
    }
    Ok(())
}

/// Puts every base back where [advance] found it, all or none, refused
/// once anything has landed on top of one.
pub fn undo(moves: &[Move]) -> Result<(), String> {
    let back: Vec<Move> = moves.iter().map(|m| Move { from: m.to.clone(), to: m.from.clone(), ..m.clone() }).collect();
    for m in &back {
        if sha(&m.dir, &format!("refs/heads/{}", m.base)).as_deref() != Some(m.from.as_str()) {
            return Err(format!("{} in {} has moved on since the land; it cannot be undone safely.", m.base, m.repo));
        }
    }
    for (i, m) in back.iter().enumerate() {
        if let Err(why) = shift(&m.dir, &m.base, &m.from, &m.to) {
            for done in &back[..i] {
                let _ = shift(&done.dir, &done.base, &done.to, &done.from);
            }
            return Err(format!("{}: {why}", m.repo));
        }
    }
    Ok(())
}

/// Removes the integration worktree and its branch.
pub fn discard(dir: &str, path: &Path, branch: &str) {
    let p = path.to_string_lossy();
    let _ = run(dir, &["worktree", "remove", "--force", &p]);
    let _ = run(dir, &["branch", "-D", branch]);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn sh(dir: &str, args: &[&str]) {
        let r = run(dir, args);
        assert!(r.ok, "git {args:?}: {}", r.stderr);
    }

    fn repo(root: &Path, name: &str) -> String {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        let d = dir.to_string_lossy().into_owned();
        sh(&d, &["init", "-q", "-b", "main"]);
        sh(&d, &["config", "user.email", "t@example.com"]);
        sh(&d, &["config", "user.name", "T"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        sh(&d, &["add", "."]);
        sh(&d, &["commit", "-qm", "init"]);
        d
    }

    /// A branch [name] off main with [file] set to [text].
    fn branch(dir: &str, name: &str, file: &str, text: &str) {
        sh(dir, &["checkout", "-q", "-b", name, "main"]);
        std::fs::write(Path::new(dir).join(file), text).unwrap();
        sh(dir, &["add", "."]);
        sh(dir, &["commit", "-qm", name]);
        sh(dir, &["checkout", "-q", "main"]);
    }

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("cs-land-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn src(branch: &str) -> Source {
        Source { thread_id: format!("t-{branch}"), title: branch.into(), branch: branch.into() }
    }

    #[test]
    fn a_group_lands_in_order_and_a_conflict_stops_it_without_touching_main() {
        let root = scratch("order");
        let dir = repo(&root, "app");
        branch(&dir, "a", "b.txt", "a\n");
        branch(&dir, "b", "c.txt", "b\n");
        branch(&dir, "clash", "b.txt", "other\n");
        let main_at = sha(&dir, "main").unwrap();
        let sources = [src("a"), src("clash"), src("b"), src("gone")];

        let predicted = predict(&dir, "main", &sources).unwrap();
        assert_eq!(predicted[0], Step::Merged { commits: 1 });
        assert_eq!(predicted[1], Step::Conflict { files: vec!["b.txt".into()] });
        assert_eq!(predicted[2], Step::Merged { commits: 1 });
        assert_eq!(predicted[3], Step::Missing);
        assert_eq!(sha(&dir, "main").unwrap(), main_at, "predicting moves nothing");

        let wt = root.join("land-app");
        assert_eq!(cut(&dir, "main", "land/x", &wt).unwrap(), main_at);
        let wt_s = wt.to_string_lossy().into_owned();
        let steps = integrate(&wt_s, &sources).unwrap();
        assert_eq!(steps.len(), 2, "stops at the conflict");
        assert_eq!(steps[1], Step::Conflict { files: vec!["b.txt".into()] });
        assert!(run(&wt_s, &["status", "--porcelain"]).out().is_empty(), "the conflict is rolled back");
        assert_eq!(sha(&dir, "main").unwrap(), main_at);

        // Skipping the conflicting thread, the rest go in.
        let rest = integrate(&wt_s, &[src("b")]).unwrap();
        assert_eq!(rest, vec![Step::Merged { commits: 1 }]);
        discard(&dir, &wt, "land/x");
        assert!(sha(&dir, "refs/heads/land/x").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn main_moves_in_every_repo_or_none_and_comes_back_on_undo() {
        let root = scratch("advance");
        let app = repo(&root, "app");
        let api = repo(&root, "api");
        branch(&app, "f", "b.txt", "app\n");
        branch(&api, "f", "b.txt", "api\n");
        // app: main checked out in the clean main checkout. api: main checked out too.
        let mut moves = Vec::new();
        for (name, dir) in [("app", &app), ("api", &api)] {
            let wt = root.join(format!("land-{name}"));
            let from = cut(dir, "main", "land/y", &wt).unwrap();
            integrate(&wt.to_string_lossy(), &[src("f")]).unwrap();
            let to = sha(dir, "refs/heads/land/y").unwrap();
            moves.push(Move { repo: name.into(), dir: dir.clone(), base: "main".into(), from, to });
        }

        // A dirty main checkout in the second repo: the first is put back.
        std::fs::write(Path::new(&api).join("a.txt"), "dirty\n").unwrap();
        let refused = advance(&moves).unwrap_err();
        assert!(refused.contains("uncommitted changes") && refused.contains("Nothing was moved"), "{refused}");
        assert_eq!(sha(&app, "main").unwrap(), moves[0].from);
        assert_eq!(sha(&api, "main").unwrap(), moves[1].from);
        assert_eq!(std::fs::read_to_string(Path::new(&app).join("a.txt")).unwrap(), "one\n");
        sh(&api, &["checkout", "--", "a.txt"]);

        advance(&moves).unwrap();
        assert_eq!(sha(&app, "main").unwrap(), moves[0].to);
        assert_eq!(sha(&api, "main").unwrap(), moves[1].to);
        assert_eq!(std::fs::read_to_string(Path::new(&app).join("b.txt")).unwrap(), "app\n", "the checkout follows");

        undo(&moves).unwrap();
        assert_eq!(sha(&app, "main").unwrap(), moves[0].from);
        assert!(!Path::new(&app).join("b.txt").exists());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_base_that_moved_meanwhile_is_left_alone() {
        let root = scratch("cas");
        let dir = repo(&root, "app");
        branch(&dir, "f", "b.txt", "f\n");
        branch(&dir, "late", "d.txt", "late\n");
        // main not checked out anywhere: the ref moves by compare-and-swap.
        sh(&dir, &["checkout", "-q", "--detach"]);
        let wt = root.join("land-app");
        let from = cut(&dir, "main", "land/z", &wt).unwrap();
        integrate(&wt.to_string_lossy(), &[src("f")]).unwrap();
        let to = sha(&dir, "refs/heads/land/z").unwrap();
        // Another merge lands on main meanwhile.
        sh(&dir, &["update-ref", "refs/heads/main", "refs/heads/late"]);
        let moved_to = sha(&dir, "main").unwrap();
        let m = Move { repo: "app".into(), dir: dir.clone(), base: "main".into(), from, to };
        let refused = advance(&[m]).unwrap_err();
        assert!(refused.contains("moved while"), "{refused}");
        assert_eq!(sha(&dir, "main").unwrap(), moved_to);
        let _ = std::fs::remove_dir_all(&root);
    }
}
