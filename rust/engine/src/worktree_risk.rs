//! What deleting a worktree would lose that `git status` does not show:
//! the git-ignored files in it (an edited `.env`, a local database, keys)
//! that the main checkout has no identical copy of. Output that a fresh
//! checkout rebuilds (`node_modules`, `target`, `dist`, caches) is never at
//! risk, nor a file this engine copied in unchanged, nor a `.env` that
//! differs from the main checkout's only in the port lines written for the
//! thread. The check runs on a budget: what it could not finish says so.

use std::fs;
use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::worktree_setup::{dot_env_key, SetupConfig, DOT_ENV_COMMENT, OWN_PORT_VARIABLES};
use crate::worktrees::{git, MARKER_FILE};

/// How long one worktree's check may take.
pub const DEADLINE: Duration = Duration::from_secs(6);
/// Files and folders looked at inside ignored folders.
const MAX_VISITED: usize = 2_000;
/// Bytes compared with the main checkout's copies, in all.
const MAX_COMPARED_BYTES: u64 = 64 * 1024 * 1024;
/// A file larger than this is compared by size alone.
const MAX_COMPARED_FILE_BYTES: u64 = 8 * 1024 * 1024;
/// At-risk paths named in a reply.
pub const MAX_NAMED: usize = 50;

/// Folders a fresh checkout's install or build makes again.
pub(crate) const REGENERABLE_DIRS: [&str; 41] = [
    "node_modules",
    "bower_components",
    ".pnpm-store",
    ".yarn",
    ".npm",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".angular",
    ".expo",
    ".output",
    ".vite",
    ".turbo",
    ".parcel-cache",
    ".cache",
    "target",
    ".gradle",
    ".dart_tool",
    "Pods",
    "vendor",
    "_build",
    ".terraform",
    "DerivedData",
    ".build",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".tox",
    "coverage",
    ".nyc_output",
    "bin",
    "obj",
    ".idea",
    ".vs",
    ".eslintcache",
];
const DISPOSABLE_FILES: [&str; 5] = [".DS_Store", "Thumbs.db", "desktop.ini", ".eslintcache", MARKER_FILE];
const DISPOSABLE_SUFFIXES: [&str; 5] = [".pyc", ".pyo", ".tsbuildinfo", ".log", ".swp"];

/// The ignored files a delete would lose.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AtRisk {
    /// How many files (a folder too large to read counts once).
    pub count: usize,
    /// Worktree-relative, at most [MAX_NAMED].
    pub paths: Vec<String>,
    /// False when the budget or deadline cut the check short: there may be more.
    pub complete: bool,
}

impl AtRisk {
    pub fn to_json(&self) -> Value {
        json!({"count": self.count, "paths": self.paths, "complete": self.complete})
    }

    /// The sentence a refused delete gives.
    pub fn sentence(&self, path: &str) -> String {
        let named: Vec<&str> = self.paths.iter().take(3).map(String::as_str).collect();
        let more = self.count.saturating_sub(named.len());
        let tail = if more > 0 { format!(" and {more} more") } else { String::new() };
        format!(
            "{path} has git-ignored files the main checkout has no copy of ({}{tail}); deleting it would lose them. Copy them out, or take the repo off without deleting its worktree",
            named.join(", ")
        )
    }

    fn add(&mut self, rel: &str) {
        self.count += 1;
        if self.paths.len() < MAX_NAMED {
            self.paths.push(rel.to_string());
        }
    }
}

/// Whether a worktree-relative path is output a checkout makes again, or junk.
pub fn regenerable(rel: &str) -> bool {
    let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    let Some(name) = segments.last() else { return true };
    if segments.iter().any(|s| REGENERABLE_DIRS.contains(s)) {
        return true;
    }
    DISPOSABLE_FILES.contains(name) || DISPOSABLE_SUFFIXES.iter().any(|s| name.ends_with(s))
}

struct Budget {
    started: Instant,
    deadline: Duration,
    visited: usize,
    compared: u64,
}

impl Budget {
    fn spent(&self) -> bool {
        self.visited >= MAX_VISITED || self.started.elapsed() >= self.deadline
    }
}

/// The keys this engine writes into a worktree's `.env`.
fn managed_key(key: &str, config_keys: &[String]) -> bool {
    key.starts_with("COMMANDSLATE_") || OWN_PORT_VARIABLES.contains(&key) || config_keys.iter().any(|k| k == key)
}

/// A `.env`'s lines with the ones this engine writes taken out.
fn env_lines<'a>(text: &'a str, config_keys: &[String]) -> Vec<&'a str> {
    text.lines()
        .map(str::trim_end)
        .filter(|l| !l.trim().is_empty() && *l != DOT_ENV_COMMENT)
        .filter(|l| dot_env_key(l).is_none_or(|(_, key)| !managed_key(key, config_keys)))
        .collect()
}

fn is_env_file(name: &str) -> bool {
    name == ".env" || name.starts_with(".env.")
}

/// Whether the worktree's file [ours] is the main checkout's [theirs] again.
fn same_file(ours: &Path, theirs: &Path, config_keys: &[String], budget: &mut Budget) -> Option<bool> {
    let (Ok(a), Ok(b)) = (fs::metadata(ours), fs::metadata(theirs)) else {
        return Some(false);
    };
    if !b.is_file() {
        return Some(false);
    }
    let name = ours.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if is_env_file(&name) && a.len() <= MAX_COMPARED_FILE_BYTES && b.len() <= MAX_COMPARED_FILE_BYTES {
        budget.compared += a.len() + b.len();
        let (Ok(x), Ok(y)) = (fs::read_to_string(ours), fs::read_to_string(theirs)) else {
            return Some(false);
        };
        return Some(env_lines(&x, config_keys) == env_lines(&y, config_keys));
    }
    if a.len() != b.len() {
        return Some(false);
    }
    if a.len() > MAX_COMPARED_FILE_BYTES || budget.compared + a.len() * 2 > MAX_COMPARED_BYTES {
        // Same size and too big to read: cannot tell.
        return None;
    }
    budget.compared += a.len() * 2;
    let read = |p: &Path| -> Option<Vec<u8>> {
        let mut buf = Vec::with_capacity(a.len() as usize);
        fs::File::open(p).ok()?.read_to_end(&mut buf).ok()?;
        Some(buf)
    };
    Some(read(ours)? == read(theirs)?)
}

/// One ignored entry, a file or (with a trailing `/`) a folder git collapsed.
fn check(worktree: &Path, main: Option<&Path>, rel: &str, keys: &[String], budget: &mut Budget, out: &mut AtRisk) {
    if regenerable(rel) {
        return;
    }
    if budget.spent() {
        out.complete = false;
        return;
    }
    budget.visited += 1;
    let trimmed = rel.trim_end_matches('/');
    let ours = worktree.join(trimmed);
    let Ok(meta) = fs::symlink_metadata(&ours) else { return };
    // A link holds nothing of its own.
    if meta.file_type().is_symlink() {
        return;
    }
    if meta.is_dir() {
        let Ok(entries) = fs::read_dir(&ours) else {
            out.add(rel);
            return;
        };
        let mut children: Vec<String> = entries
            .flatten()
            .map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                let dir = e.file_type().is_ok_and(|t| t.is_dir());
                format!("{trimmed}/{name}{}", if dir { "/" } else { "" })
            })
            .collect();
        children.sort();
        for child in children {
            check(worktree, main, &child, keys, budget, out);
            if !out.complete {
                return;
            }
        }
        return;
    }
    match main.map(|m| same_file(&ours, &m.join(trimmed), keys, budget)) {
        Some(Some(true)) => {}
        Some(None) => {
            out.add(trimmed);
            out.complete = false;
        }
        _ => out.add(trimmed),
    }
}

/// The ignored files in [worktree] that [main] (the repo's main checkout)
/// has no identical copy of; with no main checkout, every one not
/// regenerable. None when git cannot list them.
pub fn at_risk(worktree: &str, main: Option<&str>, deadline: Duration) -> Option<AtRisk> {
    let run =
        git(worktree, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory"], Some(deadline));
    if !run.ok {
        return None;
    }
    let keys: Vec<String> = main.map(|m| SetupConfig::load(m).env.into_iter().map(|(k, _)| k).collect()).unwrap_or_default();
    let mut out = AtRisk { complete: true, ..AtRisk::default() };
    let mut budget = Budget { started: Instant::now(), deadline, visited: 0, compared: 0 };
    let mut entries: Vec<&str> = run.stdout.split('\0').filter(|s| !s.is_empty()).collect();
    entries.sort_unstable();
    let (root, main) = (Path::new(worktree), main.map(Path::new));
    for rel in entries {
        check(root, main, rel, &keys, &mut budget, &mut out);
        if !out.complete && budget.spent() {
            break;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn regenerable_output_and_junk_are_never_at_risk() {
        assert!(regenerable("node_modules/"));
        assert!(regenerable("packages/app/node_modules/x/index.js"));
        assert!(regenerable("rust/target/"));
        assert!(regenerable("a/.DS_Store"));
        assert!(regenerable("server.log"));
        assert!(regenerable(MARKER_FILE));
        assert!(!regenerable(".env"));
        assert!(!regenerable("data/dev.sqlite"));
    }

    #[test]
    fn port_lines_this_engine_wrote_do_not_make_an_env_differ() {
        let main = "API_KEY=abc\nPORT=3000\n";
        let ours = format!("API_KEY=abc\nPORT=41008\n\n{DOT_ENV_COMMENT}\nCOMMANDSLATE_PORT=41008\nMY_URL=http://localhost:41008\n");
        let keys = vec!["MY_URL".to_string()];
        assert_eq!(env_lines(&ours, &keys), env_lines(main, &keys));
        let edited = ours.replace("API_KEY=abc", "API_KEY=changed");
        assert_ne!(env_lines(&edited, &keys), env_lines(main, &keys));
    }

    #[test]
    fn only_ignored_files_the_main_checkout_lacks_are_at_risk() {
        let base = std::env::temp_dir().join(format!("cs-risk-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join(".gitignore"), ".env\n*.sqlite\nnode_modules/\nkeys/\ncopied.txt\n").unwrap();
        sh(&repo, &["add", ".gitignore"]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
        fs::write(repo.join(".env"), "API_KEY=abc\n").unwrap();
        fs::write(repo.join("copied.txt"), "same").unwrap();
        let wt = base.join("wt");
        sh(&repo, &["worktree", "add", "-q", "-b", "w", &wt.to_string_lossy()]);
        // Copied in unchanged, with ports written: not at risk.
        fs::write(wt.join(".env"), format!("API_KEY=abc\n{DOT_ENV_COMMENT}\nCOMMANDSLATE_PORT=41000\n")).unwrap();
        fs::write(wt.join("copied.txt"), "same").unwrap();
        fs::create_dir_all(wt.join("node_modules/x")).unwrap();
        fs::write(wt.join("node_modules/x/i.js"), "x").unwrap();
        // The worktree's own: at risk.
        fs::write(wt.join("dev.sqlite"), "db").unwrap();
        fs::create_dir_all(wt.join("keys")).unwrap();
        fs::write(wt.join("keys/id"), "secret").unwrap();

        let (w, r) = (wt.to_string_lossy().into_owned(), repo.to_string_lossy().into_owned());
        let found = at_risk(&w, Some(&r), DEADLINE).unwrap();
        assert!(found.complete);
        assert_eq!(found.paths, vec!["dev.sqlite".to_string(), "keys/id".to_string()]);

        fs::write(wt.join(".env"), "API_KEY=mine\n").unwrap();
        let found = at_risk(&w, Some(&r), DEADLINE).unwrap();
        assert_eq!(found.count, 3);
        assert!(found.paths.contains(&".env".to_string()));
        let _ = fs::remove_dir_all(&base);
    }
}
