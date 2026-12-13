//! `git <read command>` answered in-process: each supported argv shape prints
//! exactly what the CLI prints, with the same exit code. Anything outside the
//! shapes a module knows is `Ok(None)`, and the caller runs git instead, so
//! an unrecognised flag can never be answered wrongly. Writes are never here.

/// The value, or `return Ok(None)`: an argument this layer cannot read
/// leaves the call to git.
macro_rules! or_none {
    ($e:expr) => {
        match $e {
            Some(v) => v,
            None => return Ok(None),
        }
    };
}

mod diff;
mod files;
mod log;
mod quote;
mod refs;
mod revs;
mod status;

use anyhow::Result;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// What one git process would have produced.
pub(crate) struct Out {
    pub(crate) code: i32,
    pub(crate) stdout: Vec<u8>,
    pub(crate) stderr: String,
}

impl Out {
    pub(crate) fn ok(stdout: impl Into<Vec<u8>>) -> Self {
        Out { code: 0, stdout: stdout.into(), stderr: String::new() }
    }

    pub(crate) fn fail(code: i32, stderr: impl Into<String>) -> Self {
        Out { code, stdout: Vec::new(), stderr: stderr.into() }
    }
}

/// The repository a call runs in, and where in it the call was made.
pub(crate) struct Ctx {
    pub(crate) repo: gix::Repository,
    /// The work tree root, symlinks resolved.
    pub(crate) top: PathBuf,
    /// The calling directory, symlinks resolved.
    pub(crate) cwd: PathBuf,
}

impl Ctx {
    /// Whether the call was made at the work tree root, where git prints
    /// root-relative paths unchanged.
    pub(crate) fn at_top(&self) -> bool {
        self.cwd == self.top
    }
}

pub(crate) enum Opened {
    Repo(Ctx),
    /// Certainly outside any repository: git's own exit 128 and message.
    NotRepo(String),
    /// Somewhere this layer does not model (inside `.git`, a bare repository,
    /// a missing directory): leave it to git.
    Unknown,
}

const NOT_A_REPO: &str = "fatal: not a git repository (or any of the parent directories): .git\n";

/// What git prints when discovery from [cwd] finds no repository. Unless
/// `GIT_DISCOVERY_ACROSS_FILESYSTEM` is set, git stops at the first ancestor
/// on another device and names it.
fn not_a_repo_message(cwd: &Path) -> String {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if let Ok(dev) = std::fs::metadata(cwd).map(|m| m.dev()) {
            for parent in cwd.ancestors().skip(1) {
                match std::fs::metadata(parent) {
                    Ok(m) if m.dev() != dev => {
                        return format!(
                            "fatal: not a git repository (or any parent up to mount point {})\n\
                             Stopping at filesystem boundary \
                             (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).\n",
                            parent.display()
                        );
                    }
                    Ok(_) => {}
                    Err(_) => break,
                }
            }
        }
    }
    NOT_A_REPO.to_string()
}

pub(crate) fn open_ctx(dir: &str) -> Opened {
    let path = Path::new(dir);
    if !path.is_dir() || std::env::var_os("GIT_DIR").is_some() || std::env::var_os("GIT_DISCOVERY_ACROSS_FILESYSTEM").is_some() {
        return Opened::Unknown;
    }
    let Ok(cwd) = gix::path::realpath(path) else {
        return Opened::Unknown;
    };
    let repo = match gix::discover(&cwd) {
        Ok(repo) => repo,
        // Only "no `.git` anywhere above" is certain; anything else may be
        // a repository gix will not open and git will.
        Err(_) if cwd.ancestors().all(|a| !a.join(".git").exists()) && !cwd.join("HEAD").exists() => {
            return Opened::NotRepo(not_a_repo_message(&cwd))
        }
        Err(_) => return Opened::Unknown,
    };
    let Some(workdir) = repo.workdir() else {
        return Opened::Unknown;
    };
    let (Ok(top), Ok(git_dir)) = (gix::path::realpath(workdir), gix::path::realpath(repo.git_dir())) else {
        return Opened::Unknown;
    };
    if cwd.starts_with(&git_dir) || !cwd.starts_with(&top) {
        return Opened::Unknown;
    }
    Opened::Repo(Ctx { repo, top, cwd })
}

type Read = fn(&Ctx, &[String]) -> Result<Option<Out>>;

/// Every command this layer reads; any other (every write among them) goes
/// straight to git without opening the repository.
const READS: &[(&str, Read)] = &[
    ("rev-parse", revs::rev_parse),
    ("symbolic-ref", revs::symbolic_ref),
    ("rev-list", revs::rev_list),
    ("merge-base", revs::merge_base),
    ("status", status::status),
    ("remote", files::remote),
    ("ls-files", files::ls_files),
    ("check-ignore", files::check_ignore),
    ("show", files::show),
    ("diff", diff::diff),
    ("log", log::log),
    ("for-each-ref", refs::for_each_ref),
    ("branch", refs::branch),
    ("worktree", refs::worktree),
];

/// The directory a call runs in after its `-C <path>` options (each relative
/// to the one before, as git applies them), and the rest of [args].
fn after_dash_c<'a>(dir: &str, mut args: &'a [String]) -> (PathBuf, &'a [String]) {
    let mut dir = PathBuf::from(dir);
    while let [flag, path, rest @ ..] = args {
        if flag != "-C" {
            break;
        }
        dir = dir.join(path);
        args = rest;
    }
    (dir, args)
}

/// The read command [args] runs, if it is one this layer knows.
pub(crate) fn command_of(args: &[String]) -> Option<&'static str> {
    let (_, args) = after_dash_c("", args);
    let first = args.first()?;
    READS.iter().find(|(name, _)| name == first).map(|(name, _)| *name)
}

/// Runs one read, or None when [args] is not a shape this layer answers.
pub(crate) fn run(dir: &str, args: &[String]) -> Result<Option<Out>> {
    let (dir, args) = after_dash_c(dir, args);
    let Some((_, read)) = args.first().and_then(|first| READS.iter().find(|(name, _)| name == first)) else {
        return Ok(None);
    };
    let ctx = match open_ctx(&dir.to_string_lossy()) {
        Opened::Repo(ctx) => ctx,
        Opened::NotRepo(message) => return Ok(Some(Out::fail(128, message))),
        Opened::Unknown => return Ok(None),
    };
    read(&ctx, &args[1..])
}

// ------------------------------------------------------------------ stats --

/// How often each command was answered in-process, left to git as an unknown
/// shape, or failed here and so went to git anyway. Process-wide: every
/// isolate's calls land in the same library.
#[derive(Default, Clone, Copy)]
pub(crate) struct Counts {
    pub(crate) served: u64,
    pub(crate) unsupported: u64,
    pub(crate) failed: u64,
}

static STATS: Mutex<BTreeMap<String, Counts>> = Mutex::new(BTreeMap::new());

pub(crate) fn record(command: &str, outcome: &Result<Option<Out>>) {
    let Ok(mut stats) = STATS.lock() else { return };
    let counts = stats.entry(command.to_string()).or_default();
    match outcome {
        Ok(Some(_)) => counts.served += 1,
        Ok(None) => counts.unsupported += 1,
        Err(_) => counts.failed += 1,
    }
}

pub(crate) fn snapshot() -> Vec<(String, Counts)> {
    STATS.lock().map(|s| s.iter().map(|(k, v)| (k.clone(), *v)).collect()).unwrap_or_default()
}

pub(crate) fn reset() {
    if let Ok(mut s) = STATS.lock() {
        s.clear();
    }
}

/// `core.quotePath`, on unless set false.
pub(crate) fn quote_path_config(repo: &gix::Repository) -> bool {
    repo.config_snapshot().boolean("core.quotePath").unwrap_or(true)
}
