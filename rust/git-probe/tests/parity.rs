//! Parity between the in-process answers (`api::read::git_read` and the
//! `api::probe` functions) and the git CLI, on real repositories built in a
//! scratch directory. Every answered shape must print the same stdout bytes
//! and stderr and exit with the same code as `git`; the shapes left to git
//! must stay unanswered. Needs `git` on PATH.

use std::cell::{Cell, RefCell};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Once;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use git_probe::api::probe::{self, Untracked};
use git_probe::api::read::{git_read, read_stats};

// ------------------------------------------------------------ environment --

static ENV: Once = Once::new();

/// One environment for git and gix alike: no user or system config, English
/// messages, a fixed identity. Every test calls this before anything else, so
/// no thread reads the environment while it changes.
fn isolate_env() {
    ENV.call_once(|| {
        // gix reads `$HOME/.gitconfig` and `$XDG_CONFIG_HOME/git/config`
        // rather than `GIT_CONFIG_GLOBAL`, so both point somewhere empty.
        let nowhere = std::env::temp_dir().join(format!("git-probe-parity-no-home-{}", std::process::id()));
        for var in [
            "GIT_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_COMMON_DIR",
            "GIT_OBJECT_DIRECTORY",
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            "GIT_CEILING_DIRECTORIES",
            "GIT_CONFIG",
            "GIT_CONFIG_PARAMETERS",
            "GIT_CONFIG_COUNT",
            "GIT_AUTHOR_DATE",
            "GIT_COMMITTER_DATE",
            "LANGUAGE",
            "LC_MESSAGES",
            "LANG",
        ] {
            std::env::remove_var(var);
        }
        for (var, value) in [
            ("HOME", nowhere.to_str().unwrap()),
            ("XDG_CONFIG_HOME", nowhere.to_str().unwrap()),
            ("GIT_CONFIG_GLOBAL", "/dev/null"),
            ("GIT_CONFIG_NOSYSTEM", "1"),
            ("GIT_AUTHOR_NAME", "probe"),
            ("GIT_AUTHOR_EMAIL", "probe@test"),
            ("GIT_COMMITTER_NAME", "probe"),
            ("GIT_COMMITTER_EMAIL", "probe@test"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("LC_ALL", "C"),
            ("TZ", "UTC"),
        ] {
            std::env::set_var(var, value);
        }
    });
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_secs() as i64
}

// ---------------------------------------------------------------- scratch --

/// A temp directory of repositories, removed on drop, with a clock that dates
/// every commit git makes in it and a list of the mismatches found so far.
struct Scratch {
    root: PathBuf,
    clock: Cell<i64>,
    failures: RefCell<Vec<String>>,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

impl Scratch {
    fn new() -> Self {
        isolate_env();
        static N: AtomicU32 = AtomicU32::new(0);
        let root = std::env::temp_dir().join(format!("git-probe-parity-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        // Resolve symlinks (macOS's /var is one), as git prints real paths.
        let root = fs::canonicalize(&root).unwrap();
        Scratch { root, clock: Cell::new(1_700_000_000), failures: RefCell::new(Vec::new()) }
    }

    fn path(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    fn fail(&self, message: String) {
        self.failures.borrow_mut().push(message);
    }

    /// Panics with every mismatch recorded.
    fn finish(self) {
        let failures = self.failures.take();
        if !failures.is_empty() {
            panic!("{} parity failure(s):\n\n{}", failures.len(), failures.join("\n\n"));
        }
    }

    /// `git <args>` in [dir], as a reader would run it: no date overrides.
    fn run(&self, dir: &Path, args: &[&str]) -> Output {
        Command::new("git").args(args).current_dir(dir).env("HOME", &self.root).output().expect("git runs")
    }

    /// `git <args>` in [dir] dated [when], whatever it exits with.
    fn run_at(&self, dir: &Path, args: &[&str], when: &str) -> Output {
        Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("HOME", &self.root)
            .env("GIT_AUTHOR_DATE", when)
            .env("GIT_COMMITTER_DATE", when)
            .output()
            .expect("git runs")
    }

    /// `git <args>` in [dir] at the next tick of the clock, whatever it
    /// exits with.
    fn try_git(&self, dir: &Path, args: &[&str]) -> Output {
        let when = self.clock.get();
        self.clock.set(when + 60);
        self.run_at(dir, args, &format!("{when} +0000"))
    }

    /// `git <args>` in [dir], which must succeed; its stdout.
    fn git(&self, dir: &Path, args: &[&str]) -> String {
        let out = self.try_git(dir, args);
        assert!(out.status.success(), "git {} failed in {}: {}", args.join(" "), dir.display(), String::from_utf8_lossy(&out.stderr));
        String::from_utf8(out.stdout).unwrap()
    }

    fn init(&self, dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        self.git(dir, &["init", "-q", "-b", "main"]);
        for (k, v) in [
            ("user.email", "probe@test"),
            ("user.name", "probe"),
            ("core.autocrlf", "false"),
            ("commit.gpgsign", "false"),
            ("protocol.file.allow", "always"),
        ] {
            self.git(dir, &["config", k, v]);
        }
    }

    fn commit_all(&self, dir: &Path, message: &str) {
        self.git(dir, &["add", "-A"]);
        self.git(dir, &["commit", "-q", "-m", message]);
    }

    // ------------------------------------------------------------- reads --

    /// `git <args>` in [dir] from the CLI and from the read layer, which must
    /// answer it with the same bytes, stderr and exit code.
    fn expect_read(&self, dir: &Path, args: &[&str]) {
        let what = format!("git {} in {}", args.join(" "), self.rel(dir));
        let cli = self.run(dir, args);
        let native = match git_read(owned(dir), args.iter().map(|a| a.to_string()).collect()) {
            Ok(Some(native)) => native,
            Ok(None) => return self.fail(format!("{what} was not answered in-process")),
            Err(e) => return self.fail(format!("{what} failed in-process: {e:#}")),
        };
        let cli_code = cli.status.code().unwrap_or(-1);
        let cli_err = String::from_utf8_lossy(&cli.stderr).into_owned();
        if native.exit_code != cli_code || native.stdout != cli.stdout || native.stderr != cli_err {
            self.fail(format!(
                "{what}\n  git:      exit {cli_code}, stdout {:?}, stderr {cli_err:?}\n  \
                 native:   exit {}, stdout {:?}, stderr {:?}",
                String::from_utf8_lossy(&cli.stdout),
                native.exit_code,
                String::from_utf8_lossy(&native.stdout),
                native.stderr,
            ));
        }
    }

    fn expect_reads(&self, dir: &Path, calls: &[&[&str]]) {
        for args in calls {
            self.expect_read(dir, args);
        }
    }

    /// The read layer leaves `git <args>` to git.
    fn expect_unanswered(&self, dir: &Path, args: &[&str]) {
        let what = format!("git {} in {}", args.join(" "), self.rel(dir));
        match git_read(owned(dir), args.iter().map(|a| a.to_string()).collect()) {
            Ok(None) => {}
            Ok(Some(_)) => self.fail(format!("{what} should be left to git")),
            Err(e) => self.fail(format!("{what} should be left to git, but failed: {e:#}")),
        }
    }

    fn rel(&self, dir: &Path) -> String {
        match dir.strip_prefix(&self.root) {
            Ok(rel) if rel.as_os_str().is_empty() => ".".into(),
            Ok(rel) => rel.display().to_string(),
            Err(_) => dir.display().to_string(),
        }
    }

    // ------------------------------------------------------------ probes --

    /// `git diff --numstat -M <range>` summed as the probes sum it (binary
    /// files count nothing), or None when git fails.
    fn cli_numstat(&self, dir: &Path, range: &[&str]) -> Option<(u32, u32)> {
        let mut args = vec!["diff", "--numstat", "-M"];
        args.extend_from_slice(range);
        let out = self.run(dir, &args);
        if !out.status.success() {
            return None;
        }
        let (mut added, mut deleted) = (0, 0);
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let mut cols = line.splitn(3, '\t');
            let (Some(a), Some(d)) = (cols.next(), cols.next()) else {
                continue;
            };
            added += a.parse::<u32>().unwrap_or(0);
            deleted += d.parse::<u32>().unwrap_or(0);
        }
        Some((added, deleted))
    }

    fn expect_numstat(&self, dir: &Path, base: &str, worktree: bool, range: &[&str]) {
        let what = format!("numstat {base}{} in {}", if worktree { " (worktree)" } else { "...HEAD" }, self.rel(dir));
        let native = probe::numstat(owned(dir), base.into(), "HEAD".into(), worktree).map(|t| (t.added, t.deleted)).map_err(|e| format!("{e:#}"));
        let cli = self.cli_numstat(dir, range);
        if native.as_ref().ok() != cli.as_ref() {
            self.fail(format!("{what}\n  git:    {cli:?}\n  native: {native:?}"));
        }
    }

    /// `git rev-list --count --left-right @{u}...HEAD` as (has upstream,
    /// ahead, behind); a failing `@{u}` is no upstream.
    fn cli_ahead_behind(&self, dir: &Path) -> (bool, u32, u32) {
        let out = self.run(dir, &["rev-list", "--count", "--left-right", "@{u}...HEAD"]);
        if !out.status.success() {
            return (false, 0, 0);
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let mut cols = text.split_whitespace().map(|n| n.parse::<u32>().unwrap());
        let behind = cols.next().unwrap();
        let ahead = cols.next().unwrap();
        (true, ahead, behind)
    }

    fn expect_rev_exists(&self, dir: &Path, spec: &str) {
        let out = self.run(dir, &["rev-parse", "--verify", "--quiet", spec]);
        let cli = out.status.success() && !out.stdout.is_empty();
        match probe::rev_exists(owned(dir), spec.into()) {
            Ok(native) if native == cli => {}
            native => self.fail(format!("rev_exists {spec} in {}\n  git:    {cli}\n  native: {native:?}", self.rel(dir))),
        }
    }

    fn expect_is_ancestor(&self, dir: &Path, ancestor: &str, descendant: &str, expected: bool) {
        let cli = self.run(dir, &["merge-base", "--is-ancestor", ancestor, descendant]).status.success();
        let native = probe::is_ancestor(owned(dir), ancestor.into(), descendant.into());
        if cli != expected || native.as_ref().ok() != Some(&cli) {
            self.fail(format!(
                "is_ancestor {ancestor} {descendant} in {}\n  expected: {expected}\n  \
                 git:      {cli}\n  native:   {native:?}",
                self.rel(dir)
            ));
        }
    }

    /// The `git status --porcelain=v1 -z` the probes print without a header
    /// and with `status.showUntrackedFiles` as configured: empty is clean.
    fn native_dirty(&self, dir: &Path) -> bool {
        !probe::status_porcelain(owned(dir), Untracked::AsConfigured, false).unwrap().unwrap().is_empty()
    }

    /// Every probe, CLI against in-process, on [dir] as it stands.
    fn expect_parity(&self, dir: &Path, base_ref: Option<&str>, worktree_numstat: bool) {
        let where_ = self.rel(dir);
        let statuses: [(Untracked, bool, &[&str]); 4] = [
            (Untracked::All, true, &["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all"]),
            (Untracked::AsConfigured, true, &["status", "--porcelain=v1", "--branch", "-z"]),
            (Untracked::AsConfigured, false, &["status", "--porcelain=v1", "-z"]),
            (Untracked::Normal, false, &["status", "--porcelain=v1", "-z", "--untracked-files=normal"]),
        ];
        for (untracked, branch, argv) in statuses {
            let cli = self.run(dir, argv);
            let cli = cli.status.success().then(|| String::from_utf8_lossy(&cli.stdout).into_owned());
            let native = probe::status_porcelain(owned(dir), untracked, branch).map_err(|e| format!("{e:#}"));
            if native.as_ref().ok() != Some(&cli) {
                self.fail(format!(
                    "status_porcelain {untracked:?} branch={branch} ({}) in {where_}\n  \
                     git:    {cli:?}\n  native: {native:?}",
                    argv.join(" ")
                ));
            }
        }

        if worktree_numstat {
            self.expect_numstat(dir, "HEAD", true, &["HEAD"]);
        }
        if let Some(base) = base_ref {
            self.expect_numstat(dir, base, false, &[&format!("{base}...HEAD")]);
            if worktree_numstat {
                self.expect_numstat(dir, base, true, &[base]);
            }
            self.expect_rev_exists(dir, base);
        }

        let cli = self.cli_ahead_behind(dir);
        match probe::ahead_behind(owned(dir)) {
            Ok(ab) if (ab.has_upstream, ab.ahead, ab.behind) == cli => {}
            native => self.fail(format!("ahead_behind in {where_}\n  git:    {cli:?}\n  native: {native:?}")),
        }

        let out = self.run(dir, &["rev-parse", "--path-format=absolute", "--git-common-dir"]);
        let cli = out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string());
        match probe::common_dir(owned(dir)) {
            Ok(native) if native == cli => {}
            native => self.fail(format!("common_dir in {where_}\n  git:    {cli:?}\n  native: {native:?}")),
        }
        self.expect_rev_exists(dir, "HEAD");
        self.expect_rev_exists(dir, "@{u}");
    }
}

fn owned(dir: &Path) -> String {
    dir.to_str().unwrap().to_string()
}

fn write(dir: &Path, rel: &str, content: impl AsRef<[u8]>) {
    let path = dir.join(rel);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, content).unwrap();
}

fn lines(n: usize, prefix: &str) -> String {
    (1..=n).map(|i| format!("{prefix} {i}\n")).collect()
}

fn set_mtime(path: &Path, ago: Duration) {
    fs::File::options().write(true).open(path).unwrap().set_modified(SystemTime::now() - ago).unwrap();
}

// ----------------------------------------------------------------- probes --

#[test]
fn untracked_files_gitignore_and_quoted_paths() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, ".gitignore", "*.log\nbuild/\n");
    write(&repo, "src/a.txt", lines(20, "line"));
    write(&repo, "keep.txt", "keep\n");
    write(&repo, "old_name.txt", lines(10, "line"));
    s.commit_all(&repo, "init");

    write(&repo, "top.log", "ignored\n");
    write(&repo, "build/out.bin", "ignored dir\n");
    write(&repo, "only_ignored/x.log", "a dir holding only ignored files\n");
    write(&repo, "newdir/one.txt", "1\n");
    write(&repo, "newdir/deeper/two.txt", "2\n");
    write(&repo, "src/new.txt", "untracked beside tracked\n");
    write(&repo, "with space.txt", "space\n");
    write(&repo, "ünïcode.txt", "utf8\n");
    fs::create_dir(repo.join("empty")).unwrap();
    write(&repo, "src/a.txt", format!("{}line 21\n", lines(20, "line")));
    write(&repo, "staged.txt", "staged\n");
    s.git(&repo, &["add", "staged.txt"]);
    write(&repo, "staged.txt", "staged\nthen edited\n");
    fs::remove_file(repo.join("keep.txt")).unwrap();
    s.git(&repo, &["mv", "old_name.txt", "new_name.txt"]);

    s.expect_parity(&repo, None, true);
    s.finish();
}

#[test]
fn a_directory_of_only_ignored_files_and_empty_directories() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, ".gitignore", ".build/\n");
    write(&repo, "a.txt", "a\n");
    s.commit_all(&repo, "init");

    // Git lists nothing here, so the checkout must not read as dirty.
    write(&repo, "leftover/.build/out.bin", "ignored\n");
    fs::create_dir_all(repo.join("leftover/Tests/Snapshots")).unwrap();
    s.expect_parity(&repo, None, true);
    assert!(!s.native_dirty(&repo), "only ignored files read as dirty");

    // One real file deep inside makes the whole directory untracked again.
    write(&repo, "leftover/Tests/Snapshots/shot.png", "png\n");
    s.expect_parity(&repo, None, true);
    assert!(s.native_dirty(&repo), "an untracked file reads as clean");
    s.finish();
}

#[test]
fn core_autocrlf() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    s.git(&repo, &["config", "core.autocrlf", "true"]);
    write(&repo, "lf.txt", "a\nb\n");
    write(&repo, "crlf.txt", "a\r\nb\r\n");
    s.commit_all(&repo, "init");
    s.expect_parity(&repo, None, true);

    // Line ending changes only: clean under autocrlf, as git says.
    write(&repo, "lf.txt", "a\r\nb\r\n");
    s.expect_parity(&repo, None, true);

    write(&repo, "crlf.txt", "a\r\nb\r\nc\r\n");
    write(&repo, "added.txt", "x\r\ny\r\n");
    s.git(&repo, &["add", "added.txt"]);
    s.expect_parity(&repo, None, true);

    s.git(&repo, &["config", "core.autocrlf", "false"]);
    s.expect_parity(&repo, None, true);
    s.finish();
}

#[test]
fn a_linked_worktree() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "a.txt", lines(10, "line"));
    s.commit_all(&repo, "init");
    let linked = s.path("linked");
    s.git(&repo, &["worktree", "add", "-q", "-b", "feature", linked.to_str().unwrap()]);

    write(&linked, "a.txt", format!("{}more\n", lines(10, "line")));
    s.commit_all(&linked, "feature work");
    write(&linked, "b.txt", "uncommitted\n");
    write(&linked, "a.txt", format!("{}changed\nmore\n", lines(9, "line")));

    s.expect_parity(&linked, Some("main"), true);
    s.expect_parity(&repo, None, true);

    // Merged into main: the worktree manager's "merged" fact turns true.
    s.commit_all(&linked, "finish");
    s.git(&repo, &["merge", "-q", "--no-edit", "feature"]);
    s.expect_parity(&linked, None, true);
    s.expect_is_ancestor(&linked, "feature", "main", true);
    s.expect_is_ancestor(&linked, "main", "nope", false);
    s.finish();
}

#[test]
fn a_submodule() {
    let s = Scratch::new();
    let sub = s.path("sub");
    s.init(&sub);
    write(&sub, "s.txt", "sub\n");
    s.commit_all(&sub, "sub init");

    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "a.txt", "a\n");
    s.commit_all(&repo, "init");
    s.git(&repo, &["-c", "protocol.file.allow=always", "submodule", "add", "-q", sub.to_str().unwrap(), "plugin"]);
    s.git(&repo, &["commit", "-q", "-m", "add submodule"]);
    let inner = repo.join("plugin");
    for (k, v) in [("user.email", "probe@test"), ("user.name", "probe"), ("commit.gpgsign", "false")] {
        s.git(&inner, &["config", k, v]);
    }
    s.expect_parity(&repo, None, true);

    // Its HEAD moves.
    write(&inner, "s.txt", "sub\nmoved\n");
    s.commit_all(&inner, "inner commit");
    s.expect_parity(&repo, None, true);

    // And then it also has uncommitted work.
    write(&inner, "s.txt", "sub\nmoved\ndirty\n");
    s.expect_parity(&repo, None, true);
    s.finish();
}

#[test]
fn renames_under_m() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "docs/guide.md", lines(40, "guide"));
    write(&repo, "src/core.dart", lines(30, "core"));
    write(&repo, "notes.txt", lines(12, "note"));
    s.commit_all(&repo, "init");
    s.git(&repo, &["checkout", "-q", "-b", "feature"]);

    // Committed: a rename with an edit.
    s.git(&repo, &["mv", "docs/guide.md", "docs/handbook.md"]);
    write(&repo, "docs/handbook.md", format!("{}appendix\n", lines(40, "guide")));
    s.commit_all(&repo, "rename guide");

    // Staged: a pure rename.
    s.git(&repo, &["mv", "notes.txt", "NOTES.txt"]);
    // Uncommitted: a rename with an edit, the old path deleted in the tree.
    s.git(&repo, &["mv", "src/core.dart", "src/kernel.dart"]);
    write(&repo, "src/kernel.dart", format!("{}changed\n", lines(29, "core")));

    s.expect_parity(&repo, Some("main"), true);
    s.finish();
}

#[test]
fn status_show_untracked_files() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "a.txt", "a\n");
    s.commit_all(&repo, "init");
    write(&repo, "newdir/one.txt", "1\n");
    write(&repo, "newdir/two.txt", "2\n");
    write(&repo, "loose.txt", "loose\n");
    for mode in ["no", "normal", "all", "false"] {
        s.git(&repo, &["config", "status.showUntrackedFiles", mode]);
        // Probes that pass no --untracked-files follow the setting; the
        // others do not. Both kinds are in here.
        s.expect_parity(&repo, None, true);
    }
    // Clean apart from untracked files: "dirty" depends on the setting.
    s.git(&repo, &["config", "status.showUntrackedFiles", "no"]);
    assert!(!s.native_dirty(&repo), "hidden untracked files read as dirty");
    s.finish();
}

#[test]
fn detached_head() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "a.txt", "a\n");
    s.commit_all(&repo, "one");
    write(&repo, "a.txt", "a\nb\n");
    s.commit_all(&repo, "two");
    s.git(&repo, &["checkout", "-q", "--detach", "HEAD~1"]);
    write(&repo, "a.txt", "changed\n");
    s.expect_parity(&repo, Some("main"), true);
    s.finish();
}

#[test]
fn unborn_branch() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "staged.txt", "s\n");
    s.git(&repo, &["add", "staged.txt"]);
    write(&repo, "untracked.txt", "u\n");
    // `git diff HEAD` has no HEAD to read: nothing to compare there.
    s.expect_parity(&repo, None, false);
    s.finish();
}

#[test]
fn upstreams_none_ahead_and_behind_gone() {
    let s = Scratch::new();
    let origin = s.path("origin");
    s.init(&origin);
    write(&origin, "a.txt", lines(5, "line"));
    s.commit_all(&origin, "init");

    let repo = s.path("clone");
    s.git(&s.root, &["clone", "-q", origin.to_str().unwrap(), repo.to_str().unwrap()]);
    for (k, v) in [("user.email", "probe@test"), ("user.name", "probe"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] {
        s.git(&repo, &["config", k, v]);
    }
    s.expect_parity(&repo, Some("origin/main"), true);

    // No upstream at all.
    s.git(&repo, &["checkout", "-q", "-b", "loose"]);
    write(&repo, "b.txt", "b\n");
    s.commit_all(&repo, "loose work");
    s.expect_parity(&repo, Some("main"), true);

    // Ahead 2, behind 1.
    s.git(&repo, &["checkout", "-q", "main"]);
    write(&repo, "c.txt", "c\n");
    s.commit_all(&repo, "local 1");
    write(&repo, "d.txt", "d\n");
    s.commit_all(&repo, "local 2");
    write(&origin, "a.txt", format!("{}upstream\n", lines(5, "line")));
    s.commit_all(&origin, "upstream 1");
    s.git(&repo, &["fetch", "-q"]);
    s.expect_parity(&repo, Some("origin/main"), true);
    let ab = probe::ahead_behind(owned(&repo)).unwrap();
    assert_eq!((ab.has_upstream, ab.ahead, ab.behind), (true, 2, 1));

    // Upstream configured but its ref is gone.
    s.git(&repo, &["checkout", "-q", "-b", "tracked", "--track", "origin/main"]);
    s.git(&repo, &["update-ref", "-d", "refs/remotes/origin/main"]);
    s.expect_parity(&repo, None, true);
    s.finish();
}

#[test]
fn a_merge_conflict() {
    let s = Scratch::new();
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, "a.txt", lines(30, "line"));
    write(&repo, "gone.txt", lines(10, "line"));
    write(&repo, "keep.txt", lines(5, "line"));
    s.commit_all(&repo, "base");
    s.git(&repo, &["checkout", "-q", "-b", "other"]);
    write(&repo, "a.txt", lines(30, "line").replacen("line 5\n", "five other\n", 1));
    fs::remove_file(repo.join("gone.txt")).unwrap();
    write(&repo, "both.txt", "theirs\n");
    s.commit_all(&repo, "other");
    s.git(&repo, &["checkout", "-q", "main"]);
    write(&repo, "a.txt", lines(30, "line").replacen("line 5\n", "five main\n", 1));
    write(&repo, "gone.txt", format!("{}edited here\n", lines(10, "line")));
    write(&repo, "both.txt", "ours\n");
    write(&repo, "keep.txt", format!("{}kept\n", lines(5, "line")));
    s.commit_all(&repo, "main");
    s.try_git(&repo, &["merge", "other"]);

    // Mid-merge: content (UU), add/add (AA) and modify/delete conflicts,
    // with the conflict markers on disk.
    s.expect_parity(&repo, Some("main~1"), true);

    // Half resolved: one file fixed by hand and staged, one still marked.
    write(&repo, "a.txt", "resolved\n");
    s.git(&repo, &["add", "a.txt"]);
    s.expect_parity(&repo, Some("main~1"), true);
    s.finish();
}

#[test]
fn not_a_repository() {
    let s = Scratch::new();
    let plain = s.path("plain");
    fs::create_dir(&plain).unwrap();
    for untracked in [Untracked::All, Untracked::Normal, Untracked::AsConfigured] {
        for branch in [false, true] {
            assert_eq!(probe::status_porcelain(owned(&plain), untracked, branch).unwrap(), None);
        }
    }
    assert_eq!(probe::common_dir(owned(&plain)).unwrap(), None);
    s.finish();
}

// ----------------------------------------------------- index write-back --

/// Content unchanged, stat stale: what `git diff-files` (which never
/// refreshes) reports as modified until something rewrites the index.
fn stat_dirty(s: &Scratch, repo: &Path) -> String {
    s.git(repo, &["diff-files", "--name-only"]).trim().to_string()
}

fn stale_repo(s: &Scratch) -> PathBuf {
    let repo = s.path("repo");
    s.init(&repo);
    for i in 0..5 {
        write(&repo, &format!("f{i}.txt"), lines(3, "line"));
    }
    s.commit_all(&repo, "init");
    for i in 0..5 {
        set_mtime(&repo.join(format!("f{i}.txt")), Duration::from_secs(3600));
    }
    assert!(!stat_dirty(s, &repo).is_empty());
    repo
}

#[test]
fn index_write_back_refreshes_stale_stat_info_like_git_status_does() {
    let s = Scratch::new();
    let repo = stale_repo(&s);
    let status = probe::status_porcelain(owned(&repo), Untracked::All, true).unwrap().unwrap();
    assert_eq!(status, "## main\0", "stale stat info read as changes");
    assert_eq!(stat_dirty(&s, &repo), "", "the index was not refreshed");
    // And the index is still one git reads happily.
    s.git(&repo, &["fsck", "--no-progress", "--cache"]);
    let cli = s.git(&repo, &["status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all"]);
    assert_eq!(cli, status);
    s.finish();
}

#[test]
fn index_write_back_leaves_the_index_alone_while_index_lock_is_held() {
    let s = Scratch::new();
    let repo = stale_repo(&s);
    let lock = repo.join(".git/index.lock");
    fs::write(&lock, "").unwrap();
    let index = repo.join(".git/index");
    let before = fs::read(&index).unwrap();
    probe::status_porcelain(owned(&repo), Untracked::All, true).unwrap();
    assert_eq!(fs::read(&index).unwrap(), before, "the index was rewritten");
    assert!(lock.exists(), "someone else's lock was removed");
    fs::remove_file(&lock).unwrap();
    s.finish();
}

#[test]
fn index_write_back_never_strips_an_untracked_cache_it_cannot_write() {
    let s = Scratch::new();
    let repo = stale_repo(&s);
    s.git(&repo, &["config", "core.untrackedCache", "true"]);
    s.git(&repo, &["update-index", "--untracked-cache"]);
    s.git(&repo, &["status", "--porcelain"]);
    let index = repo.join(".git/index");
    for i in 0..5 {
        set_mtime(&repo.join(format!("f{i}.txt")), Duration::from_secs(7200));
    }
    let before = fs::read(&index).unwrap();
    assert!(before.windows(4).any(|w| w == b"UNTR"), "git wrote no untracked cache");
    probe::status_porcelain(owned(&repo), Untracked::All, true).unwrap();
    assert_eq!(fs::read(&index).unwrap(), before, "the index was rewritten");
    s.finish();
}

// ---------------------------------------------------- git reads in-process --

/// A repository with history, a remote, a tag, a second branch and a dirty
/// working tree of every kind: the base every read test starts from.
fn reads_repo(s: &Scratch) -> PathBuf {
    let origin = s.path("origin.git");
    let repo = s.path("repo");
    s.init(&repo);
    write(&repo, ".gitignore", "*.log\nbuild/\nnode_modules/\n.env\n");
    write(&repo, "src/a.txt", lines(20, "line"));
    write(&repo, "with space.txt", "space\n");
    write(&repo, "ünïcode.txt", "utf8\n");
    s.commit_all(&repo, "one");
    write(&repo, "src/b.txt", lines(5, "line"));
    s.commit_all(&repo, "two");
    s.git(&s.root, &["init", "-q", "--bare", origin.to_str().unwrap()]);
    s.git(&repo, &["remote", "add", "origin", origin.to_str().unwrap()]);
    s.git(&repo, &["push", "-q", "-u", "origin", "main"]);
    s.git(&origin, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    s.git(&repo, &["remote", "set-head", "origin", "main"]);
    s.git(&repo, &["tag", "v1"]);
    s.git(&repo, &["branch", "feature"]);
    write(&repo, "src/c.txt", "three\n");
    s.commit_all(&repo, "three");
    s.git(&repo, &["checkout", "-q", "feature"]);
    write(&repo, "src/f.txt", "feature\n");
    s.commit_all(&repo, "feature work");
    s.git(&repo, &["checkout", "-q", "main"]);

    write(&repo, "top.log", "ignored\n");
    write(&repo, ".env", "SECRET=1\n");
    write(&repo, "build/out.bin", "ignored dir\n");
    write(&repo, "node_modules/pkg/index.js", "x\n");
    write(&repo, "newdir/one.txt", "1\n");
    write(&repo, "newdir/deeper/two.txt", "2\n");
    write(&repo, "untracked ü.txt", "u\n");
    write(&repo, "src/a.txt", format!("{}line 21\n", lines(20, "line")));
    write(&repo, "staged.txt", "staged\n");
    s.git(&repo, &["add", "staged.txt"]);
    repo
}

#[test]
fn reads_rev_parse() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    s.expect_reads(
        &repo,
        &[
            &["rev-parse", "--is-inside-work-tree"],
            &["rev-parse", "--show-toplevel"],
            &["rev-parse", "--git-dir"],
            &["rev-parse", "--git-common-dir"],
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            &["rev-parse", "HEAD"],
            &["rev-parse", "HEAD", "--"],
            &["rev-parse", "HEAD~1", "v1", "feature"],
            &["rev-parse", "--short", "HEAD"],
            &["rev-parse", "--short=10", "HEAD"],
            &["rev-parse", "--verify", "HEAD"],
            &["rev-parse", "--verify", "--quiet", "HEAD"],
            &["rev-parse", "--verify", "-q", "nope"],
            &["rev-parse", "--verify", "nope"],
            &["rev-parse", "--verify", "--quiet", "refs/heads/feature"],
            &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
            &["rev-parse", "HEAD^{tree}"],
            &["rev-parse", "--verify", "HEAD^{commit}"],
            &["rev-parse", "--abbrev-ref", "HEAD"],
            &["rev-parse", "--abbrev-ref", "main@{upstream}"],
            &["rev-parse", "--abbrev-ref", "@{u}"],
            &["rev-parse", "--abbrev-ref", "feature@{u}"],
            &["rev-parse", "--symbolic-full-name", "@{u}"],
            &["rev-parse", "--abbrev-ref", "refs/heads/feature"],
            &["rev-parse", "@{u}"],
            &["rev-list", "--count", "@{u}..HEAD"],
        ],
    );
    let src = repo.join("src");
    s.expect_reads(&src, &[&["rev-parse", "--is-inside-work-tree"], &["rev-parse", "--show-toplevel"], &["rev-parse", "--git-dir"]]);
    let repo_arg = repo.to_str().unwrap();
    s.expect_reads(
        &s.root,
        &[
            &["-C", repo_arg, "rev-parse", "--abbrev-ref", "HEAD"],
            &["-C", "repo", "-C", "src", "rev-parse", "--show-toplevel"],
            &["-C", repo_arg, "status", "--porcelain=v1", "-z"],
        ],
    );
    // git echoes an unknown revision before failing: left to git.
    s.expect_unanswered(&repo, &["rev-parse", "nope"]);

    let plain = s.path("plain");
    fs::create_dir(&plain).unwrap();
    s.expect_read(&plain, &["rev-parse", "--is-inside-work-tree"]);
    s.expect_read(&plain, &["rev-parse", "--show-toplevel"]);
    s.finish();
}

#[test]
fn reads_symbolic_ref_rev_list_and_merge_base() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    s.expect_reads(
        &repo,
        &[
            &["symbolic-ref", "HEAD"],
            &["symbolic-ref", "--short", "HEAD"],
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            &["symbolic-ref", "refs/remotes/origin/HEAD"],
            &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
            &["symbolic-ref", "refs/remotes/upstream/HEAD"],
            &["symbolic-ref", "-q", "refs/remotes/upstream/HEAD"],
            &["rev-list", "--count", "HEAD"],
            &["rev-list", "--count", "main..feature"],
            &["rev-list", "--count", "feature..main"],
            &["rev-list", "--count", "@{u}..HEAD"],
            &["rev-list", "--count", "HEAD..@{upstream}"],
            &["rev-list", "--count", "--left-right", "main...feature"],
            &["rev-list", "--left-right", "--count", "@{u}...HEAD"],
            &["rev-list", "--count", "main...feature"],
            &["rev-list", "--count", "nope..HEAD"],
            &["rev-list", "--count", "feature@{u}..feature"],
            &["merge-base", "main", "feature"],
            &["merge-base", "--is-ancestor", "v1", "main"],
            &["merge-base", "--is-ancestor", "feature", "main"],
            &["merge-base", "--is-ancestor", "nope", "main"],
        ],
    );
    s.git(&repo, &["checkout", "-q", "--detach", "HEAD"]);
    s.expect_reads(
        &repo,
        &[
            &["symbolic-ref", "HEAD"],
            &["symbolic-ref", "-q", "HEAD"],
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            &["rev-parse", "--abbrev-ref", "HEAD"],
            &["rev-parse", "--symbolic-full-name", "HEAD"],
        ],
    );
    // A second name writes the ref.
    s.expect_unanswered(&repo, &["symbolic-ref", "HEAD", "refs/heads/main"]);
    s.finish();
}

#[test]
fn reads_status_in_its_porcelain_and_short_forms() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    s.git(&repo, &["mv", "with space.txt", "renamed space.txt"]);
    s.expect_reads(
        &repo,
        &[
            &["status", "--porcelain"],
            &["status", "--porcelain=v1"],
            &["status", "--porcelain", "-z"],
            &["status", "--porcelain=v1", "-z"],
            &["status", "--porcelain=v1", "--branch", "-z"],
            &["status", "--porcelain", "--branch"],
            &["status", "--porcelain", "--untracked-files=no"],
            &["status", "--porcelain", "--untracked-files=normal"],
            &["status", "--porcelain", "--untracked-files=all"],
            &["status", "--porcelain", "-uno"],
            &["status", "--short"],
            &["status", "-z"],
        ],
    );
    s.git(&repo, &["config", "core.quotePath", "false"]);
    s.expect_read(&repo, &["status", "--porcelain"]);
    // The long form is for people.
    s.expect_unanswered(&repo, &["status"]);
    s.finish();
}

#[test]
fn reads_remote_ls_files_check_ignore_and_show() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    s.git(&repo, &["remote", "add", "backup", "git@example.com:me/r.git"]);
    s.expect_reads(
        &repo,
        &[
            &["remote"],
            &["remote", "-v"],
            &["remote", "get-url", "origin"],
            &["remote", "get-url", "backup"],
            &["remote", "get-url", "nope"],
            &["ls-files"],
            &["ls-files", "-z"],
            &["ls-files", "--", "."],
            &["ls-files", "--", "src"],
            &["ls-files", "--others", "--exclude-standard"],
            &["ls-files", "--others", "--exclude-standard", "-z"],
            &["ls-files", "--others", "--exclude-standard", "--", "newdir"],
            &["ls-files", "--others", "--ignored", "--exclude-standard"],
            &["ls-files", "-u", "-z"],
            &["check-ignore", "-q", "--", ".env"],
            &["check-ignore", "-q", "--", "src/a.txt"],
            &["check-ignore", "-q", "--", "node_modules"],
            &["check-ignore", "-q", "--", "build/out.bin"],
            &["check-ignore", "-q", "--", "missing.log"],
            &["check-ignore", "--", "top.log", "src/a.txt", "node_modules"],
            &["show", "HEAD:src/a.txt"],
            &["show", "v1:src/a.txt"],
            &["show", ":staged.txt"],
            &["show", "HEAD:ünïcode.txt"],
        ],
    );
    s.git(&repo, &["config", "url.https://x/.insteadOf", "git@example.com:"]);
    s.expect_unanswered(&repo, &["remote", "get-url", "backup"]);
    s.finish();
}

#[test]
fn reads_a_linked_worktree_and_an_unborn_branch() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    let linked = s.path("linked");
    s.git(&repo, &["worktree", "add", "-q", linked.to_str().unwrap(), "feature"]);
    s.expect_reads(
        &linked,
        &[
            &["rev-parse", "--show-toplevel"],
            &["rev-parse", "--git-dir"],
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            &["rev-parse", "--abbrev-ref", "HEAD"],
            &["symbolic-ref", "--short", "HEAD"],
            &["status", "--porcelain=v1", "--branch", "-z"],
            &["rev-list", "--count", "main..HEAD"],
        ],
    );

    let unborn = s.path("unborn");
    s.init(&unborn);
    write(&unborn, "a.txt", "a\n");
    s.expect_reads(
        &unborn,
        &[
            &["symbolic-ref", "--short", "HEAD"],
            &["rev-parse", "--verify", "--quiet", "HEAD"],
            &["rev-parse", "--verify", "-q", "HEAD"],
            &["status", "--porcelain=v1", "--branch", "-z"],
            &["ls-files", "--others", "--exclude-standard"],
        ],
    );
    s.finish();
}

#[test]
fn reads_a_merge_conflict() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    write(&repo, "src/a.txt", "main side\n");
    s.git(&repo, &["reset", "-q", "staged.txt"]);
    fs::remove_file(repo.join("staged.txt")).unwrap();
    s.commit_all(&repo, "main edit");
    s.git(&repo, &["checkout", "-q", "feature"]);
    write(&repo, "src/a.txt", "feature side\n");
    s.commit_all(&repo, "feature edit");
    s.try_git(&repo, &["merge", "main"]);
    s.expect_reads(
        &repo,
        &[
            &["ls-files", "-u", "-z"],
            &["ls-files"],
            &["status", "--porcelain"],
            &["rev-parse", "-q", "--verify", "MERGE_HEAD"],
            &["show", ":2:src/a.txt"],
            &["show", ":3:src/a.txt"],
        ],
    );
    s.finish();
}

#[test]
fn reads_diff_between_trees_the_index_and_the_working_tree() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    // A branch whose commit renames, edits, deletes, adds a binary and flips
    // a mode, so every status letter and the rename scores show.
    s.git(&repo, &["stash", "-q", "--include-untracked"]);
    s.git(&repo, &["checkout", "-q", "-b", "turn"]);
    let body: String = (0..40).map(|i| if i % 10 == 0 { format!("function block{i}() {{\n") } else { format!("  step {i};\n") }).collect();
    write(&repo, "src/long.js", &body);
    write(&repo, "tail.txt", "one\ntwo");
    write(&repo, "docs/guide.md", lines(30, "line"));
    write(&repo, "bin.dat", "a\0b");
    s.commit_all(&repo, "base");
    let from = s.git(&repo, &["rev-parse", "HEAD"]).trim().to_string();

    s.git(&repo, &["mv", "docs/guide.md", "docs/manual.md"]);
    write(&repo, "docs/manual.md", format!("{}one more\n", lines(30, "line")));
    fs::create_dir(repo.join("lib")).unwrap();
    s.git(&repo, &["mv", "src/b.txt", "lib/b.txt"]);
    s.git(&repo, &["mv", "with space.txt", "moved space.txt"]);
    write(&repo, "src/long.js", body.replace("step 25;", "step twenty-five;").replace("step 3;", "step three;"));
    write(&repo, "tail.txt", "one\ntwo\nthree");
    write(&repo, "bin.dat", "a\0c");
    write(&repo, "ünïcode.txt", "utf8 edited\n");
    fs::remove_file(repo.join("src/c.txt")).unwrap();
    write(&repo, "added.txt", "new\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let a = repo.join("src/a.txt");
        let mode = fs::metadata(&a).unwrap().permissions().mode();
        fs::set_permissions(&a, fs::Permissions::from_mode(mode | 0o111)).unwrap();
    }
    s.commit_all(&repo, "turn");
    let to = s.git(&repo, &["rev-parse", "HEAD"]).trim().to_string();
    let (from, to) = (from.as_str(), to.as_str());
    let from_tree = format!("{from}^{{tree}}");
    let to_tree = format!("{to}^{{tree}}");
    let range = format!("{from}..{to}");

    s.expect_reads(
        &repo,
        &[
            &["diff", "--numstat", "-M", from, to],
            &["diff", "--name-status", "-M", from, to],
            &["diff", "--name-only", from, to],
            &["diff", "--no-renames", "--name-only", "-z", &from_tree, &to_tree],
            &["diff", "--no-color", "--name-status", "-z", "-M", from, to],
            &["diff", "--no-color", "--numstat", "-z", "-M", from, to],
            &["diff", "--numstat", "--no-renames", from, to],
            &["diff", "--numstat", "-M90%", from, to],
            &["diff", "--shortstat", from, to],
            &["diff", "--no-ext-diff", "--shortstat", "main", "turn"],
            &["diff", "--quiet", from, to],
            &["diff", "--quiet", to, to],
            &["diff", "-M", "--unified=3", "--no-color", from, to],
            &["diff", "-M", "--no-color", from, to],
            &["diff", "-M", "--unified=1", "--no-color", from, to],
            &["diff", "-U0", "--no-color", from, to],
            &["diff", "-M", "--unified=3", "--no-color", from, to, "--", "docs/manual.md", "docs/guide.md"],
            &["diff", "-M", "--no-color", from, to, "--", "src/long.js"],
            &["diff", "--numstat", "-M", &range],
            &["diff", "--name-status", "-M", "main...turn"],
            &["diff", "--name-only", "main...turn"],
            &["diff", "--numstat", "nope", to],
            &["diff", "-U10", "--no-color", from, to, "--", "src/long.js"],
        ],
    );

    // Several near-identical sources and destinations, and CRLF text: the
    // rename matrix has to pick the same pairs and scores git does.
    let shared = |tag: &str| -> String {
        let mut out: String = (0..12).map(|i| format!("shared line {i}\r\n")).collect();
        out.push_str(&format!("{tag}\r\n"));
        out
    };
    for n in ["x1", "x2", "x3"] {
        write(&repo, &format!("pool/{n}.txt"), shared(n));
    }
    s.commit_all(&repo, "pool");
    let before = s.git(&repo, &["rev-parse", "HEAD"]).trim().to_string();
    for n in ["x1", "x2", "x3"] {
        fs::remove_file(repo.join(format!("pool/{n}.txt"))).unwrap();
    }
    write(&repo, "moved/y1.txt", shared("x2 edited"));
    write(&repo, "moved/y2.txt", format!("{}extra\r\n", shared("x1")));
    write(&repo, "moved/x3.txt", shared("x3").replace("line 5", "L5"));
    s.commit_all(&repo, "scatter");
    let before = before.as_str();
    s.expect_reads(
        &repo,
        &[
            &["diff", "--name-status", "-M", before, "HEAD"],
            &["diff", "--numstat", "-M", before, "HEAD"],
            &["diff", "--numstat", "-M95%", before, "HEAD"],
            &["diff", "-M", "--no-color", before, "HEAD"],
        ],
    );

    // Working tree and index against HEAD.
    s.git(&repo, &["checkout", "-q", "main"]);
    s.git(&repo, &["stash", "pop", "-q"]);
    write(&repo, "src/b.txt", format!("{}more\n", lines(5, "line")));
    s.expect_reads(
        &repo,
        &[
            &["diff", "--numstat"],
            &["diff", "--no-color", "--", "src/a.txt"],
            &["diff", "--cached", "--no-color", "--", "staged.txt"],
            &["diff", "--cached"],
            &["diff", "--staged", "--name-status"],
            &["diff", "--numstat", "HEAD"],
            &["diff", "--shortstat", "HEAD"],
            &["diff", "--name-only", "--diff-filter=U"],
            &["diff", "--numstat", "--no-index", "--", "/dev/null", "newdir/one.txt"],
            &["diff", "--numstat", "--no-index", "--", "/dev/null", "untracked ü.txt"],
        ],
    );
    // Shapes for people, or that need git's machinery, are left to it.
    s.expect_unanswered(&repo, &["diff", "--stat"]);
    s.expect_unanswered(&repo, &["diff", "--color-words"]);
    s.git(&repo, &["config", "diff.algorithm", "patience"]);
    s.expect_unanswered(&repo, &["diff", "--numstat"]);
    s.finish();
}

#[test]
fn reads_log_show_for_each_ref_branch_and_worktree_list() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    // Commits at times relative to one fixed "now", several in the same
    // second, one skewed older than its parent, and merges, so both walk
    // orders are tested on their tie-breaks and relative dates read as
    // days, hours and years.
    let now = now_secs();
    let at = |message: &str, seconds_ago: i64| {
        write(&repo, &format!("hist/{message}.txt"), format!("{message}\n"));
        s.git(&repo, &["add", "-A"]);
        let when = format!("{} +0130", now - seconds_ago);
        let body = format!("{message}\n\nBody of {message}.\n");
        let out = s.run_at(&repo, &["commit", "-q", "-m", &body], &when);
        assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    };

    s.git(&repo, &["stash", "-q", "--include-untracked"]);
    let base = format!("^{}", s.git(&repo, &["rev-parse", "HEAD"]).trim());
    let base = base.as_str();
    at("m1", 86400 * 40);
    s.git(&repo, &["checkout", "-q", "-b", "side"]);
    at("s1", 86400 * 30);
    at("s2", 86400 * 30);
    at("s3", 86400 * 30);
    s.git(&repo, &["checkout", "-q", "main"]);
    at("m2", 86400 * 30);
    at("m3", 86400 * 31);
    let merge_at = format!("{} +0000", now - 86400 * 29);
    let merged = s.run_at(&repo, &["merge", "-q", "--no-ff", "-m", "merge side", "side"], &merge_at);
    assert!(merged.status.success(), "{}", String::from_utf8_lossy(&merged.stderr));
    s.git(&repo, &["checkout", "-q", "-b", "later"]);
    at("l1", 3600 * 5);
    s.git(&repo, &["checkout", "-q", "main"]);
    at("m4", 400 * 86400);
    s.git(&repo, &["tag", "-a", "-m", "release", "v2"]);
    s.git(&repo, &["update-ref", "refs/stash-like/x", "HEAD~1"]);

    let graph = "%H\x1f%h\x1f%P\x1f%s\x1f%an\x1f%ar\x1f%aI\x1f%D\x1f%b\x1e";
    let pretty_graph = format!("--pretty=format:{graph}");
    let branch_format = "--format=%(HEAD)\x1f%(refname:short)\x1f%(upstream:short)\x1f\
                         %(upstream:track)\x1f%(committerdate:unix)\x1e";
    s.expect_reads(
        &repo,
        &[
            &["log", "-n", "30", "--pretty=format:%h\x1f%s\x1f%an\x1f%ar\x1e", base],
            &["log", "-n", "3", "--skip=2", "--pretty=format:%h %s"],
            &["log", "-n", "60", "--topo-order", "--decorate=full", &pretty_graph, base, "--"],
            &["log", "-n", "4", "--skip=3", "--topo-order", "--decorate=full", &pretty_graph, "main", "later", "side", base, "--"],
            &["log", "--topo-order", "--format=%h %p", "side", "later"],
            &["log", "--format=%h %s", "main..later"],
            &["log", "--format=%h %s", "feature..main"],
            &["log", "--format=%aI", "side..refs/heads/later"],
            &["log", "-1", "--format=%B", "HEAD~1^2"],
            &["log", "-1", "--format=%h|%s|%ct|%an"],
            &["log", "--format=%d|%D|%ai|%ci|%cr|%t|%T|%ae|%ce", "-3"],
            &["log", "--format=%x00%h%n%%", "-2"],
            &["show", "-s", "--format=%T %P", "HEAD"],
            &["show", "-s", "--format=%T %P", "HEAD^1"],
            &["for-each-ref", "--format=%(refname)"],
            &["for-each-ref", "--count=1", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags"],
            &["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin"],
            &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%00%(committerdate:unix)%00%(contents:subject)", "refs/heads"],
            &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes/origin"],
            &["for-each-ref", "--format=%(refname:strip=2)", "--contains", "HEAD~2", "refs/heads/main", "refs/heads/side", "refs/heads/later"],
            &["for-each-ref", "--format=%(refname:short) %(objectname:short) %(objecttype) %(HEAD)", "refs/tags", "refs/remotes"],
            &[
                "for-each-ref",
                "--format=%(refname:lstrip=1)|%(upstream)|%(upstream:short)|\
                 %(upstream:track)|%(upstream:trackshort)",
                "refs/heads",
            ],
            &["branch", branch_format],
            &["branch", "-r"],
            &["branch", "-r", "--contains", "HEAD~3"],
            &["worktree", "list", "--porcelain"],
            &["rev-list", "--left-right", "--count", "main...side", "--"],
            &["rev-parse", "main", "side", "--"],
        ],
    );
    s.git(&repo, &["fetch", "-q", "origin"]);
    s.git(&repo, &["branch", "-u", "origin/main", "side"]);
    let linked = s.path("linked wt");
    let det = s.path("det");
    s.git(&repo, &["worktree", "add", "-q", linked.to_str().unwrap(), "later"]);
    s.git(&repo, &["worktree", "add", "-q", "--detach", det.to_str().unwrap()]);
    s.git(&repo, &["worktree", "lock", "--reason", "on usb", det.to_str().unwrap()]);
    s.expect_reads(
        &repo,
        &[
            &["for-each-ref", "--format=%(refname:short)|%(upstream:track)|%(upstream:trackshort)", "refs/heads"],
            &["worktree", "list", "--porcelain"],
        ],
    );
    s.expect_reads(
        &linked,
        &[&["worktree", "list", "--porcelain"], &["log", "-2", "--decorate=full", "--format=%D"], &["branch", "--format=%(HEAD)%(refname:short)"]],
    );
    // Shapes for people, or that need git's machinery, are left to it.
    s.expect_unanswered(&repo, &["log", "--oneline"]);
    s.expect_unanswered(&repo, &["log", "--format=%h", "--", "hist"]);
    s.expect_unanswered(&repo, &["branch"]);
    s.expect_unanswered(&repo, &["branch", "new-one"]);
    s.git(&repo, &["checkout", "-q", "--detach"]);
    s.expect_unanswered(&repo, &["branch", "--format=%(refname)"]);
    s.finish();
}

#[test]
fn reads_counts_what_it_answered() {
    let s = Scratch::new();
    let repo = reads_repo(&s);
    s.expect_read(&repo, &["rev-parse", "HEAD"]);
    let served = read_stats().into_iter().find(|stat| stat.command == "rev-parse").map_or(0, |stat| stat.served);
    assert!(served > 0, "rev-parse answered but not counted");
    s.finish();
}
