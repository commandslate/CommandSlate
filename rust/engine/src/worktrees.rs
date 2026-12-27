// A repo added to a thread, and the worktree cut for it: the thread's branch in a short-named
// checkout under the worktrees root, a marker naming the thread inside it,
// and the worktree filed on the thread's record. Only a repo already linked
// to the workspace and with a commit is added here; linking a folder and the
// new-project step stay with the app. Taking a repo off again, and deleting
// its worktree as the Worktrees panel does, is here too.

use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::threads::{self, WriteError};
use crate::wire::{ERROR_BAD_REQUEST, ERROR_NOT_A_REPO, ERROR_UNKNOWN_THREAD, ERROR_UNKNOWN_WORKSPACE, ERROR_WORKTREE_REFUSED};
use crate::worktree_guard as guard;
use crate::worktree_setup as setup;

const BRANCH_PREFIX: &str = "feature";

const SLUG_MAX: usize = 48;

const SUFFIX_ATTEMPTS: usize = 5;

const SHORT_ID_LENGTH: usize = 7;

const FETCH_TIMEOUT: Duration = Duration::from_secs(15);

pub const MARKER_FILE: &str = ".commandslate-worktree.json";

fn is_alnum(c: char) -> bool {
    c.is_ascii_lowercase() || c.is_ascii_digit()
}

/// Lowercase a-z0-9 runs joined by single hyphens,
/// cut to [SLUG_MAX] without a trailing hyphen.
pub fn slugify_title(title: &str) -> String {
    let mut slug = String::new();
    let mut pending_hyphen = false;
    for c in title.to_lowercase().chars() {
        if is_alnum(c) {
            if pending_hyphen && !slug.is_empty() {
                slug.push('-');
            }
            pending_hyphen = false;
            slug.push(c);
        } else {
            pending_hyphen = true;
        }
    }
    if slug.len() <= SLUG_MAX {
        return slug;
    }
    slug[..SLUG_MAX].trim_end_matches('-').to_string()
}

/// Each `/` segment slugged, empty ones dropped.
pub fn sanitize_branch_name(typed: &str) -> String {
    typed.split('/').map(slugify_title).filter(|s| !s.is_empty()).collect::<Vec<_>>().join("/")
}

/// The branch of the thread's first worktree, else
/// `feature/<slug of its title>` (empty when the title has no letters).
pub fn thread_branch_for(record: &Value) -> String {
    thread_branch_under(record, BRANCH_PREFIX)
}

/// [thread_branch_for] with [prefix] in place of `feature` for a thread not
/// cut yet; a branch already cut is kept whatever the prefix.
fn thread_branch_under(record: &Value, prefix: &str) -> String {
    if let Some(branch) =
        record.get("worktrees").and_then(Value::as_array).and_then(|w| w.first()).and_then(|w| w.get("branch")).and_then(Value::as_str)
    {
        return branch.to_string();
    }
    let slug = slugify_title(record.get("title").and_then(Value::as_str).unwrap_or_default());
    if slug.is_empty() {
        String::new()
    } else {
        format!("{prefix}/{slug}")
    }
}

/// Forward slashes, no trailing slash, lowercase.
pub fn normalize_folder(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.to_lowercase()
}

/// How long a spelling read from the disk is kept before it is read again.
const SPELT_KEPT_FOR: std::time::Duration = std::time::Duration::from_secs(300);
/// The spellings kept at most; past it the cache starts again.
const SPELT_KEPT: usize = 4096;

thread_local! {
    /// The spellings this thread read from the disk, and the folders it listed doing so; for tests.
    static SPELT_READS: std::cell::Cell<(usize, usize)> = const { std::cell::Cell::new((0, 0)) };
}

/// How many spellings this thread read from the disk (not from the cache),
/// and how many folders it listed doing so.
pub fn spelt_reads() -> (usize, usize) {
    SPELT_READS.with(std::cell::Cell::get)
}

fn spelt_read(listed: usize) {
    SPELT_READS.with(|c| {
        let (reads, lists) = c.get();
        c.set((reads + 1, lists + listed));
    });
}

/// [path] with each part as its folder spells it (a lowercased key, on a
/// case-sensitive disk where it is missing and on a case-insensitive one
/// where it resolves under the wrong spelling). [path] as given when a part
/// is missing or ambiguous.
///
/// Cheap, as git polls reach it: the system's own resolver on macOS and
/// Windows (realpath, GetFinalPathNameByHandle), a stat per part elsewhere,
/// and a folder is listed only for a part that is not there as given, never
/// one under a big parent for a path that resolves. Kept for a few minutes.
pub fn spelt_on_disk(path: &str) -> String {
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;
    static KEPT: OnceLock<Mutex<std::collections::HashMap<String, (String, Instant)>>> = OnceLock::new();
    if path.is_empty() {
        return path.to_string();
    }
    let kept = KEPT.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    if let Some((spelt, at)) = kept.lock().unwrap_or_else(|e| e.into_inner()).get(path) {
        if at.elapsed() < SPELT_KEPT_FOR {
            return spelt.clone();
        }
    }
    let spelt = read_spelling(path);
    let mut all = kept.lock().unwrap_or_else(|e| e.into_inner());
    if all.len() >= SPELT_KEPT {
        all.clear();
    }
    all.insert(path.to_string(), (spelt.clone(), Instant::now()));
    spelt
}

fn read_spelling(path: &str) -> String {
    #[cfg(any(target_os = "macos", windows))]
    if let Ok(real) = fs::canonicalize(path) {
        spelt_read(0);
        return spelt_tail(path, &verbatim_off(&real.to_string_lossy()));
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    if Path::new(path).symlink_metadata().is_ok() {
        // A case-sensitive disk: there as given is as spelt.
        spelt_read(0);
        return path.to_string();
    }
    // A part not there as given: only its own folder is listed.
    let mut listed = 0;
    let mut at = std::path::PathBuf::new();
    let mut spelt = None;
    for part in Path::new(path).components() {
        let std::path::Component::Normal(name) = part else {
            at.push(part);
            continue;
        };
        if at.join(name).symlink_metadata().is_ok() {
            at.push(name);
            continue;
        }
        listed += 1;
        let want = name.to_string_lossy().to_lowercase();
        let hits: Vec<_> = fs::read_dir(&at)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .map(|e| e.file_name())
            .filter(|n| n.to_string_lossy().to_lowercase() == want)
            .collect();
        let [hit] = hits.as_slice() else {
            spelt = Some(path.to_string());
            break;
        };
        at.push(hit);
    }
    spelt_read(listed);
    spelt.unwrap_or_else(|| at.to_str().map(str::to_string).unwrap_or_else(|| path.to_string()))
}

/// Windows' resolver answers `\\?\C:\…` or `\\?\UNC\host\…`; the path as a person writes it.
#[cfg(any(target_os = "macos", windows))]
fn verbatim_off(real: &str) -> String {
    if let Some(unc) = real.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    real.strip_prefix(r"\\?\").unwrap_or(real).to_string()
}

/// [given] spelt as [real], the resolver's answer: whole when they are one
/// path but for case; else, where a link on the way led elsewhere (macOS's
/// /var is /private/var), only the parts they end in alike, the rest as given.
#[cfg(any(target_os = "macos", windows))]
fn spelt_tail(given: &str, real: &str) -> String {
    if normalize_folder(given) == normalize_folder(real) {
        return real.to_string();
    }
    let parts = |p: &str| p.split(['/', '\\']).filter(|s| !s.is_empty()).map(str::to_string).collect::<Vec<_>>();
    let (from, to) = (parts(given), parts(real));
    let alike = from.iter().rev().zip(to.iter().rev()).take_while(|(a, b)| a.to_lowercase() == b.to_lowercase()).count();
    if alike == 0 {
        return given.to_string();
    }
    let mut out = given.trim_end_matches(['/', '\\']).to_string();
    for _ in 0..alike {
        let cut = out.rfind(['/', '\\']).unwrap_or(0);
        out.truncate(cut);
    }
    let sep = if given.contains('\\') && !given.contains('/') { "\\" } else { "/" };
    for part in &to[to.len() - alike..] {
        out.push_str(sep);
        out.push_str(part);
    }
    out
}

/// The spelling [record] keeps for [folder], taken from the disk when it went
/// on the thread; None for one put on before it kept spellings.
pub fn spelt_of(record: &Value, folder: &str) -> Option<String> {
    record.get("spelt")?.get(normalize_folder(folder))?.as_str().filter(|s| !s.is_empty()).map(str::to_string)
}

/// A worktree's [stored] folder, or the thread's
/// spelling of it when the record keeps only the lowercased one. Reads no
/// disk; a git call still wants [spelt_on_disk] over it.
pub fn worktree_dir(record: &Value, stored: &str) -> String {
    let stored = stored.trim_end_matches(['/', '\\']);
    let key = normalize_folder(stored);
    if stored != key {
        return stored.to_string();
    }
    record
        .get("folders")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|f| f.trim_end_matches(['/', '\\']))
        .find(|f| normalize_folder(f) == key)
        .unwrap_or(stored)
        .to_string()
}

fn forward_slashes(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s
}

pub(crate) fn leaf_of(path: &str) -> String {
    let s = forward_slashes(path);
    s.rsplit('/').next().unwrap_or_default().to_string()
}

/// An id as lowercase alphanumerics, minus a thread's `t-`.
pub fn id_match_key(id: &str) -> String {
    let lowered = id.to_lowercase();
    let body = lowered.strip_prefix("t-").unwrap_or(&lowered);
    body.chars().filter(|c| is_alnum(*c)).collect()
}

/// The repo leaf's segments and how much of each the token
/// takes, one letter of each, or three of a single segment.
#[derive(Clone)]
struct RepoToken {
    segments: Vec<String>,
    lengths: Vec<usize>,
}

impl RepoToken {
    fn new(repo_path: &str) -> Self {
        let segments: Vec<String> =
            leaf_of(repo_path).to_lowercase().split(|c: char| !is_alnum(c)).filter(|s| !s.is_empty()).map(str::to_string).collect();
        let start = if segments.len() == 1 { 3 } else { 1 };
        let lengths = vec![start; segments.len()];
        RepoToken { segments, lengths }
    }

    fn token(&self) -> String {
        if self.segments.is_empty() {
            return "wt".into();
        }
        self.segments.iter().zip(&self.lengths).map(|(s, &n)| if n >= s.len() { s.as_str() } else { &s[..n] }).collect()
    }

    fn growable_against(&self, rivals: &[&RepoToken]) -> Option<usize> {
        (0..self.segments.len())
            .find(|&i| self.lengths[i] < self.segments[i].len() && rivals.iter().any(|r| i >= r.segments.len() || r.segments[i] != self.segments[i]))
    }
}

/// Keys sharing a token, grouped in the order the token first
/// appears among the sorted keys.
fn clashes(keys: &[String], by_key: &std::collections::HashMap<String, RepoToken>) -> Vec<Vec<String>> {
    let mut groups: Vec<(String, Vec<String>)> = Vec::new();
    for key in keys {
        let token = by_key[key].token();
        match groups.iter_mut().find(|(t, _)| *t == token) {
            Some((_, group)) => group.push(key.clone()),
            None => groups.push((token, vec![key.clone()])),
        }
    }
    groups.into_iter().map(|(_, g)| g).filter(|g| g.len() > 1).collect()
}

/// Each repo's token, unique among [repo_paths] and
/// independent of their order; keyed by [normalize_folder].
pub fn short_repo_tokens_for<'a>(repo_paths: impl IntoIterator<Item = &'a str>) -> std::collections::HashMap<String, String> {
    let mut by_key = std::collections::HashMap::new();
    for path in repo_paths {
        by_key.entry(normalize_folder(path)).or_insert_with(|| RepoToken::new(path));
    }
    let mut keys: Vec<String> = by_key.keys().cloned().collect();
    keys.sort();
    loop {
        let mut grew = false;
        for group in clashes(&keys, &by_key) {
            let mut grows = Vec::new();
            for key in &group {
                let rivals: Vec<&RepoToken> = group.iter().filter(|other| *other != key).map(|other| &by_key[other]).collect();
                if let Some(at) = by_key[key].growable_against(&rivals) {
                    grows.push((key.clone(), at));
                }
            }
            if !grows.is_empty() {
                grew = true;
            }
            for (key, at) in grows {
                by_key.get_mut(&key).unwrap().lengths[at] += 1;
            }
        }
        if !grew {
            break;
        }
    }
    let mut out: std::collections::HashMap<String, String> = keys.iter().map(|k| (k.clone(), by_key[k].token())).collect();
    let mut used: std::collections::HashSet<String> = out.values().cloned().collect();
    for group in clashes(&keys, &by_key) {
        let mut n = 2;
        for key in group.iter().skip(1) {
            let base = out[key].clone();
            while used.contains(&format!("{base}{n}")) {
                n += 1;
            }
            let token = format!("{base}{n}");
            used.insert(token.clone());
            out.insert(key.clone(), token);
            n += 1;
        }
    }
    out
}

/// `<repo token>-<id slice><suffix>`, the slice
/// lengthened past every leaf [occupied] reports; None when all are taken.
pub fn short_worktree_leaf_for(
    repo_path: &str,
    id: &str,
    thread_repo_paths: &[String],
    suffix: &str,
    occupied: impl Fn(&str) -> bool,
) -> Option<String> {
    let full = id_match_key(id);
    if full.is_empty() {
        return None;
    }
    let tokens = short_repo_tokens_for(std::iter::once(repo_path).chain(thread_repo_paths.iter().map(String::as_str)));
    let repo = tokens[&normalize_folder(repo_path)].clone();
    let start = full.len().min(SHORT_ID_LENGTH);
    (start..=full.len()).map(|len| format!("{repo}-{}{suffix}", &full[..len])).find(|leaf| !occupied(leaf))
}

/// `HOME`, or on Windows `USERPROFILE`, then a `HOME` with a
/// drive letter.
pub(crate) fn home_dir() -> Option<String> {
    let keys: &[&str] = if cfg!(windows) { &["USERPROFILE", "HOME"] } else { &["HOME"] };
    keys.iter().find_map(|key| {
        let value = std::env::var(key).ok()?.trim().to_string();
        if value.is_empty() {
            return None;
        }
        let drive = value.len() >= 2 && value.as_bytes()[0].is_ascii_alphabetic() && value.as_bytes()[1] == b':';
        (!cfg!(windows) || drive).then_some(value)
    })
}

/// `worktreesRoot` from the app's `settings.json`
/// under [data_root], else `<home>/.cs/wt`.
pub fn worktrees_root(data_root: &Path) -> String {
    let chosen = fs::read_to_string(data_root.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("worktreesRoot").and_then(Value::as_str).map(str::to_string))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(root) = chosen {
        let mut s = root.replace('\\', "/");
        while s.len() > 1 && s.ends_with('/') && !s.ends_with(":/") {
            s.pop();
        }
        return s;
    }
    let base = home_dir().unwrap_or_else(|| std::env::temp_dir().join("cs").to_string_lossy().into_owned());
    format!("{}/.cs/wt", forward_slashes(&base))
}

/// A file, or a directory with anything in it.
pub fn occupied(path: &str) -> bool {
    let p = Path::new(path);
    if p.is_file() {
        return true;
    }
    if !p.is_dir() {
        return false;
    }
    fs::read_dir(p).map_or(true, |mut d| d.next().is_some())
}

fn suffixed(path: &str, suffix: &str) -> String {
    format!("{}{suffix}", forward_slashes(path))
}

pub(crate) fn parent_dir(path: &str) -> String {
    let s = forward_slashes(path);
    match s.rfind('/') {
        Some(cut) if cut > 0 => s[..cut].to_string(),
        _ => String::new(),
    }
}

/// The `fatal:` or `error:` line git gave, else its first.
pub(crate) fn first_line(text: &str) -> String {
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    lines
        .iter()
        .find(|l| l.starts_with("fatal:") || l.starts_with("error:"))
        .or(lines.first())
        .map_or_else(|| "no detail".to_string(), |l| l.to_string())
}

pub(crate) struct Run {
    pub(crate) ok: bool,
    pub(crate) stdout: String,
    pub(crate) stderr: String,
}

impl Run {
    pub(crate) fn out(&self) -> &str {
        self.stdout.trim()
    }
}

/// git in [dir], never prompting; a spawn failure or [timeout] is a failed run.
pub(crate) fn git(dir: &str, args: &[&str], timeout: Option<Duration>) -> Run {
    let failed = |e: String| Run { ok: false, stdout: String::new(), stderr: e };
    let child = Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => return failed(e.to_string()),
    };
    let (mut out, mut err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
    let reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = out.read_to_end(&mut s);
        s
    });
    let err_reader = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = err.read_to_end(&mut s);
        s
    });
    let started = Instant::now();
    // Without a timeout, block on the exit: a fixed sleep between polls costs
    // every short git call that sleep, and a listing makes hundreds of them.
    let status = match timeout {
        None => child.wait().ok(),
        Some(limit) => {
            let mut pause = Duration::from_millis(1);
            loop {
                match child.try_wait() {
                    Ok(Some(status)) => break Some(status),
                    Ok(None) if started.elapsed() >= limit => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break None;
                    }
                    Ok(None) => {
                        std::thread::sleep(pause);
                        pause = (pause * 2).min(Duration::from_millis(20));
                    }
                    Err(_) => break None,
                }
            }
        }
    };
    let stdout = String::from_utf8_lossy(&reader.join().unwrap_or_default()).into_owned();
    let stderr = String::from_utf8_lossy(&err_reader.join().unwrap_or_default()).into_owned();
    Run { ok: status.is_some_and(|s| s.success()), stdout, stderr }
}

fn ref_exists(dir: &str, r: &str) -> bool {
    let run = git(dir, &["rev-parse", "--verify", "--quiet", r], None);
    run.ok && !run.out().is_empty()
}

/// Whether [branch]'s own work has landed on [trunk] of [repo]: see [landed_in].
pub(crate) fn landed(repo: &str, branch: &str, trunk: &str) -> bool {
    landed_in(repo, branch, trunk).is_some()
}

/// Whether [branch] was ever committed to: its reflog holds a commit, a
/// cherry-pick or a revert made on it. A branch only cut, or fast-forwarded to
/// its trunk while untouched, has nothing of its own to land, though git calls
/// it merged; nor does a merge commit, which only brings the trunk in.
pub(crate) fn had_work(repo: &str, branch: &str) -> bool {
    let log = git(repo, &["reflog", "show", "--format=%gs", &format!("refs/heads/{branch}")], None);
    log.ok
        && log.out().lines().any(|l| {
            l.starts_with("commit:")
                || l.starts_with("commit (amend)")
                || l.starts_with("commit (initial)")
                || l.starts_with("cherry-pick")
                || l.starts_with("revert")
        })
}

/// Whether every change [tip] makes is already in [target]: merged, rebased
/// or squashed in. False for a ref that does not exist.
pub(crate) fn holds_change(repo: &str, tip: &str, target: &str) -> bool {
    if git(repo, &["merge-base", "--is-ancestor", tip, target], None).ok {
        return true;
    }
    let merged = git(repo, &["merge-tree", "--write-tree", target, tip], None);
    let tree = git(repo, &["rev-parse", "--verify", "--quiet", &format!("{target}^{{tree}}")], None);
    merged.ok && tree.ok && merged.out().lines().next() == Some(tree.out())
}

/// Where [branch]'s own work has landed in [repo], when it has: [trunk]
/// locally, then on `origin` as last fetched, then any tag. It needs work of
/// its own ([had_work]), and every change it makes already there: merged,
/// rebased or squashed onto the trunk (merging it in would leave the trunk's
/// tree as it is), or its tip inside a tag. Never fetches. The ref it landed
/// in: `main`, `origin/main` or the tag's name.
pub(crate) fn landed_in(repo: &str, branch: &str, trunk: &str) -> Option<String> {
    let trunk = trunk.strip_prefix("refs/heads/").unwrap_or(trunk);
    if branch == trunk || !had_work(repo, branch) {
        return None;
    }
    let tip = format!("refs/heads/{branch}");
    for (target, name) in [(format!("refs/heads/{trunk}"), trunk.to_string()), (format!("refs/remotes/origin/{trunk}"), format!("origin/{trunk}"))] {
        if !ref_exists(repo, &target) {
            continue;
        }
        if holds_change(repo, &tip, &target) {
            return Some(name);
        }
    }
    let tag = git(repo, &["for-each-ref", "--contains", &tip, "--count=1", "--sort=creatordate", "--format=%(refname:short)", "refs/tags"], None);
    tag.ok.then(|| tag.out().trim().to_string()).filter(|t| !t.is_empty())
}

/// What [landed_in] turns on: the tips of the branch, its trunk here and on
/// `origin`, and every tag. Unchanged, the answer is too.
fn landed_key(repo: &str, branch: &str, trunk: &str) -> Option<String> {
    let trunk = trunk.strip_prefix("refs/heads/").unwrap_or(trunk);
    let refs = git(
        repo,
        &[
            "for-each-ref",
            "--format=%(objectname) %(refname)",
            &format!("refs/heads/{branch}"),
            &format!("refs/heads/{trunk}"),
            &format!("refs/remotes/origin/{trunk}"),
            "refs/tags",
        ],
        None,
    );
    refs.ok.then(|| format!("{repo}\n{branch}\n{trunk}\n{}", refs.out()))
}

/// How many tags a landing lists, oldest first: the release it went out in
/// and the next few.
const LANDING_TAGS: usize = 3;

/// How [branch]'s work landed, once [landed_in] says it did: `in`, the ref it
/// landed in; `commit` / `sha` / `subject` / `at` (epoch ms), the commit that
/// brought it there (the merge commit on the trunk's first-parent line, the
/// branch tip itself when it went in fast-forward or in a tag); and `tags`,
/// the tags holding that commit, oldest first. A squash or a rebase has no
/// merge commit: its commit is the first one on the trunk's line holding the
/// whole change ([squash_commit]), so its release tags show too.
pub(crate) fn landing(repo: &str, branch: &str, trunk: &str) -> Option<Value> {
    let place = landed_in(repo, branch, trunk)?;
    let mut out = json!({"in": place});
    let tip = git(repo, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}^{{commit}}")], None);
    if !tip.ok {
        return Some(out);
    }
    let tip = tip.out().to_string();
    let target = if place.starts_with("origin/") { format!("refs/remotes/{place}") } else { format!("refs/heads/{place}") };
    let commit = if ref_exists(repo, &target) {
        if !git(repo, &["merge-base", "--is-ancestor", &tip, &target], None).ok {
            // Squashed or rebased in: the trunk commit that brought the change, for its tags.
            match squash_commit(repo, &tip, &target) {
                Some(found) => found,
                None => return Some(out),
            }
        } else {
            let line = git(repo, &["rev-list", "--first-parent", "--ancestry-path", &format!("{tip}..{target}")], None);
            match line.out().lines().next_back().filter(|_| line.ok) {
                None => tip.clone(),
                Some(oldest) => {
                    let first_parent = git(repo, &["rev-parse", &format!("{oldest}^1")], None);
                    if first_parent.ok && first_parent.out() == tip {
                        tip.clone()
                    } else {
                        oldest.to_string()
                    }
                }
            }
        }
    } else {
        tip.clone()
    };
    let shown = git(repo, &["log", "-1", "--format=%h%x00%H%x00%s%x00%ct", &commit], None);
    let parts: Vec<&str> = shown.out().splitn(4, '\0').collect();
    if shown.ok && parts.len() == 4 {
        out["commit"] = json!(parts[0]);
        out["sha"] = json!(parts[1]);
        out["subject"] = json!(parts[2]);
        if let Ok(at) = parts[3].trim().parse::<i64>() {
            out["at"] = json!(at * 1000);
        }
    }
    let tags = git(repo, &["for-each-ref", "--contains", &commit, "--sort=creatordate", "--format=%(refname:short)", "refs/tags"], None);
    let tags: Vec<&str> = if tags.ok { tags.out().lines().filter(|t| !t.is_empty()).take(LANDING_TAGS).collect() } else { Vec::new() };
    out["tags"] = json!(tags);
    Some(out)
}

/// How far down the trunk's line [squash_commit] looks for the commit.
const SQUASH_SEARCH: usize = 400;

/// How far [squash_commit] has looked for one tip on one target: what it
/// found, else the target commit it looked up to and how many commits that
/// took, so a later look only reads what the target gained since.
#[derive(Clone)]
struct Searched {
    found: Option<String>,
    upto: String,
    looked: usize,
}

static SQUASHED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<(String, String, String), Searched>>> =
    std::sync::LazyLock::new(Default::default);

/// The commit on [target]'s first-parent line that brought in [tip]'s change
/// without holding [tip] itself (a squash or a rebase): the oldest one after
/// their merge base whose tree already holds every change [tip] makes,
/// merging [tip] into it leaving its tree as it is. A find is kept for good
/// (a trunk commit does not move); a miss is kept with how far it looked, so
/// each trunk commit is tried once, [SQUASH_SEARCH] at most per tip. A git
/// without `merge-tree --write-tree` ends the look at once.
fn squash_commit(repo: &str, tip: &str, target: &str) -> Option<String> {
    let key = (repo.to_string(), tip.to_string(), target.to_string());
    let target_tip = git(repo, &["rev-parse", "--verify", "--quiet", target], None);
    if !target_tip.ok {
        return None;
    }
    let target_tip = target_tip.out().to_string();
    let before = SQUASHED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&key).cloned();
    let from = match &before {
        Some(Searched { found: Some(found), .. }) => return Some(found.clone()),
        Some(s) if s.upto == target_tip || s.looked >= SQUASH_SEARCH => return None,
        Some(s) => s.upto.clone(),
        None => {
            let base = git(repo, &["merge-base", tip, target], None);
            if !base.ok || base.out().is_empty() {
                return None;
            }
            base.out().to_string()
        }
    };
    let mut looked = before.as_ref().map_or(0, |s| s.looked);
    let line = git(repo, &["rev-list", "--first-parent", "--reverse", &format!("{from}..{target_tip}")], None);
    let mut found = None;
    if line.ok {
        for commit in line.out().lines().filter(|l| !l.is_empty()) {
            if looked >= SQUASH_SEARCH {
                break;
            }
            looked += 1;
            let merged = git(repo, &["merge-tree", "--write-tree", commit, tip], None);
            if !merged.ok && merged.out().is_empty() {
                // No tree written at all: this git cannot answer, so stop for this tip.
                looked = SQUASH_SEARCH;
                break;
            }
            let tree = git(repo, &["rev-parse", &format!("{commit}^{{tree}}")], None);
            if merged.ok && tree.ok && merged.out().lines().next() == Some(tree.out()) {
                found = Some(commit.to_string());
                break;
            }
        }
    }
    let mut kept = SQUASHED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if kept.len() > 512 {
        kept.clear();
    }
    kept.insert(key, Searched { found: found.clone(), upto: target_tip, looked });
    found
}

static LANDED: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, Option<Value>>>> = std::sync::LazyLock::new(Default::default);

/// [landing], kept while none of the refs it reads move, so a thread list
/// polling every few seconds runs one `for-each-ref` per repo, not a merge.
pub(crate) fn landing_kept(repo: &str, branch: &str, trunk: &str) -> Option<Value> {
    let Some(key) = landed_key(repo, branch, trunk) else {
        return landing(repo, branch, trunk);
    };
    if let Some(hit) = LANDED.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&key) {
        return hit.clone();
    }
    let answer = landing(repo, branch, trunk);
    let mut kept = LANDED.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if kept.len() > 512 {
        kept.clear();
    }
    kept.insert(key, answer.clone());
    answer
}

/// Where [landing_kept] says the work landed.
#[cfg(test)]
pub(crate) fn landed_in_kept(repo: &str, branch: &str, trunk: &str) -> Option<String> {
    landing_kept(repo, branch, trunk).and_then(|l| l.get("in").and_then(Value::as_str).map(String::from))
}

/// A branch only `origin` has still counts.
fn branch_exists(dir: &str, branch: &str) -> bool {
    ref_exists(dir, &format!("refs/heads/{branch}")) || ref_exists(dir, &format!("refs/remotes/origin/{branch}"))
}

/// `origin/HEAD`, then `main`, `master`, the main
/// checkout's branch, the only local branch, and `main` for the error.
pub(crate) fn default_branch(dir: &str) -> String {
    let head = git(dir, &["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], None);
    if head.ok && !head.out().is_empty() {
        let name = head.out().strip_prefix("origin/").unwrap_or(head.out());
        if !name.is_empty() {
            return name.to_string();
        }
    }
    for candidate in ["main", "master"] {
        if ref_exists(dir, candidate) || ref_exists(dir, &format!("origin/{candidate}")) {
            return candidate.into();
        }
    }
    let list = git(dir, &["worktree", "list", "--porcelain"], None);
    if list.ok {
        let main_head = list.stdout.lines().map(str::trim).take_while(|l| !l.is_empty()).find_map(|l| l.strip_prefix("branch refs/heads/"));
        if let Some(name) = main_head {
            if ref_exists(dir, &format!("refs/heads/{name}")) {
                return name.to_string();
            }
        }
    }
    let heads = git(dir, &["for-each-ref", "--count=2", "--format=%(refname:short)", "refs/heads"], None);
    if heads.ok {
        let names: Vec<&str> = heads.stdout.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        if names.len() == 1 {
            return names[0].to_string();
        }
    }
    "main".into()
}

/// Local `main`, else `master`, else [default_branch].
pub(crate) fn local_trunk(dir: &str) -> String {
    for candidate in ["main", "master"] {
        if ref_exists(dir, &format!("refs/heads/{candidate}")) {
            return candidate.into();
        }
    }
    default_branch(dir)
}

fn base_note(note: &str, trunk: &str) -> String {
    match note {
        "localAhead" => format!("The thread was cut from the local {trunk}, which has commits not pushed to origin yet."),
        _ => format!("The thread was cut from origin/{trunk}: the local {trunk} has diverged from it, and its own commits are not in the thread."),
    }
}

/// Origin's trunk compared with the local one, the local one winning only
/// when it is ahead; fetched first only with [fetch]: without, origin's
/// trunk is as the last fetch left it, so a new thread's checkout is cut at
/// once whatever the network.
fn trunk_base(dir: &str, trunk: &str, fetch: bool) -> (String, Option<&'static str>) {
    if !git(dir, &["remote", "get-url", "origin"], None).ok {
        return (trunk.into(), None);
    }
    // Offline, no access, or too slow: cut from what is already here.
    if fetch {
        git(dir, &["fetch", "--quiet", "--no-tags", "origin", trunk], Some(FETCH_TIMEOUT));
    }
    let remote = format!("refs/remotes/origin/{trunk}");
    let local = format!("refs/heads/{trunk}");
    if !ref_exists(dir, &remote) {
        return (trunk.into(), None);
    }
    if !ref_exists(dir, &local) {
        return (remote, None);
    }
    let is_ancestor = |a: &str, b: &str| git(dir, &["merge-base", "--is-ancestor", a, b], None).ok;
    if is_ancestor(&remote, &local) {
        let same = is_ancestor(&local, &remote);
        return (local, (!same).then_some("localAhead"));
    }
    if is_ancestor(&local, &remote) {
        return (remote, None);
    }
    (remote, Some("diverged"))
}

/// The marker excluded from git, then written. Best effort: a failure never fails the worktree.
pub(crate) fn write_marker(worktree: &str, marker: &Value) {
    let common = git(worktree, &["rev-parse", "--git-common-dir"], None);
    if !common.ok || common.out().is_empty() {
        return;
    }
    let mut dir = common.out().to_string();
    if !Path::new(&dir).is_absolute() && !dir.starts_with('/') {
        dir = format!("{}/{dir}", worktree.replace('\\', "/"));
    }
    let exclude = format!("{dir}/info/exclude");
    let existing = fs::read_to_string(&exclude).unwrap_or_default();
    if !existing.split('\n').any(|l| l.trim() == MARKER_FILE) {
        if fs::create_dir_all(format!("{dir}/info")).is_err() {
            return;
        }
        let newline = if !existing.is_empty() && !existing.ends_with('\n') { "\n" } else { "" };
        let appended = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&exclude)
            .and_then(|mut f| std::io::Write::write_all(&mut f, format!("{newline}{MARKER_FILE}\n").as_bytes()));
        if appended.is_err() {
            return;
        }
    }
    let text = format!("{}\n", crate::protocol::dart_json_indented(marker));
    let _ = fs::write(format!("{worktree}/{MARKER_FILE}"), text);
}

/// A worktree cut, or why not.
pub struct Provisioned {
    pub status: &'static str,
    pub worktree: Option<Value>,
    pub detail: Option<String>,
    pub note: Option<String>,
    pub dirty: bool,
    /// git's lock on the new worktree while it is set up; dropping it unlocks.
    pub preparing: Option<guard::Preparing>,
}

impl Provisioned {
    fn refused(status: &'static str, dirty: bool, detail: Option<String>) -> Self {
        Provisioned { status, worktree: None, detail, note: None, dirty, preparing: None }
    }
}

/// git's own words for a failed run.
fn why_failed(run: &Run) -> String {
    first_line(if run.stderr.trim().is_empty() { &run.stdout } else { &run.stderr })
}

/// Whether a failed `git worktree add` met a branch or path made meanwhile
/// by something else, so the next suffix may do.
fn collided(run: &Run) -> bool {
    run.stderr.contains("already exists")
}

/// `git worktree add` of [path] in repo [dir], locked as being set up:
/// [new_branch] cut at [start], or the existing branch [start] checked out.
/// With [sparse] directories, only those are checked out (cone mode). A git
/// too old for `--reason` adds first and locks after.
pub(crate) fn add_locked(dir: &str, path: &str, new_branch: Option<&str>, start: &str, sparse: &[String]) -> Run {
    let args = |lock: bool| {
        let mut a: Vec<&str> = vec!["worktree", "add"];
        if !sparse.is_empty() {
            a.push("--no-checkout");
        }
        if lock {
            a.extend(["--lock", "--reason", guard::PREPARING_REASON]);
        }
        if let Some(branch) = new_branch {
            // `-b` refuses on an existing branch rather than moving it.
            a.extend(["-b", branch]);
        }
        a.extend([path, start]);
        a
    };
    let mut add = guard::git_retrying(dir, &args(true));
    if !add.ok && (add.stderr.contains("unknown option") || add.stderr.contains("usage: git worktree")) {
        add = guard::git_retrying(dir, &args(false));
        if add.ok {
            let _ = guard::git_retrying(dir, &["worktree", "lock", "--reason", guard::PREPARING_REASON, path]);
        }
    }
    if !add.ok || sparse.is_empty() {
        return add;
    }
    let branch = new_branch.unwrap_or(start);
    let mut set: Vec<&str> = vec!["sparse-checkout", "set", "--cone", "--"];
    set.extend(sparse.iter().map(String::as_str));
    for step in [vec!["sparse-checkout", "init", "--cone"], set, vec!["checkout", "--quiet", branch]] {
        let run = guard::git_retrying(path, &step);
        if !run.ok {
            return run;
        }
    }
    add
}

/// Takes back a failed add: the folder and git's record of it only when git
/// made them (a folder something else put there stays), and a branch it cut
/// that still sits at [base] (no commits of anyone's on it).
pub(crate) fn undo_add(dir: &str, path: &str, new_branch: Option<(&str, &str)>) {
    if let Some(entry) = guard::admin_entry(dir, path) {
        let _ = git(dir, &["worktree", "unlock", path], None);
        delete_dir(Path::new(path));
        guard::forget_entry(dir, path, Some(&entry));
    }
    if let Some((branch, base)) = new_branch {
        let at = git(dir, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")], None);
        if at.ok && at.out() == base {
            let _ = guard::git_retrying(dir, &["branch", "-D", branch]);
        }
    }
}

/// What [provision] is asked to cut.
pub struct Cut<'a> {
    /// The repo as the workspace spells it.
    pub folder: &'a str,
    pub branch: &'a str,
    /// A thread's short worktree path; the ladder suffixes it.
    pub worktree_path: &'a str,
    pub thread_id: &'a str,
    pub thread_title: &'a str,
    pub continue_branch: bool,
    pub from_local_trunk: bool,
    /// A local branch to cut from in place of the trunk: a coordinator's,
    /// so its sub-thread's work merges back into it cleanly.
    pub base_branch: Option<&'a str>,
    /// Fetches origin's trunk before cutting from it; without, the cut is
    /// at once and [catch_up] brings the checkout up to origin after.
    pub fetch_trunk: bool,
    /// The branch is a working name the thread's agent replaces: a new one
    /// is filed with `provisionalBranch`.
    pub provisional: bool,
    pub now: &'a str,
}

/// `ThreadWorktree.toJson`.
fn worktree_json(folder: &str, path: &str, branch: &str, base: Option<(&str, &str)>, now: &str) -> Value {
    let mut w = Map::new();
    // As spelt, as `ThreadWorktree.dir` is written: readers normalize it.
    w.insert("folder".into(), folder.trim_end_matches(['/', '\\']).into());
    w.insert("path".into(), path.into());
    w.insert("branch".into(), branch.into());
    w.insert("provenance".into(), if base.is_some() { "created" } else { "observed" }.into());
    if let Some((base_branch, base_commit)) = base {
        w.insert("baseBranch".into(), base_branch.into());
        w.insert("baseCommit".into(), base_commit.into());
    }
    w.insert("createdAt".into(), now.into());
    Value::Object(w)
}

fn marker(cut: &Cut, branch: &str) -> Value {
    json!({
        "threadId": cut.thread_id,
        "thread": cut.thread_title,
        "branch": branch,
        "repo": cut.folder,
        "createdAt": cut.now,
    })
}

/// Cuts the worktree for a repo with a commit: a new branch from the
/// trunk, or with [Cut::continue_branch] the thread's existing one checked
/// out, each through the suffix ladder.
pub fn provision(cut: &Cut) -> Provisioned {
    let dir = cut.folder;
    let inside = git(dir, &["rev-parse", "--is-inside-work-tree"], None);
    if !inside.ok || inside.out() != "true" {
        return Provisioned::refused("notAGitRepo", false, None);
    }
    let status = git(dir, &["status", "--porcelain"], None);
    let dirty = status.ok && !status.out().is_empty();
    // `.commandslate.json` `worktree.sparse`: only these directories checked out.
    let sparse = setup::SetupConfig::load(dir).sparse;
    let path_for = |attempt: usize| {
        let suffix = if attempt == 0 { String::new() } else { format!("-{}", attempt + 1) };
        (suffix.clone(), suffixed(cut.worktree_path, &suffix))
    };
    // Git makes the leaf but not its parent; the refusal when it cannot be made.
    let make_parent = |path: &str| -> Option<Provisioned> {
        let parent = parent_dir(path);
        if parent.is_empty() {
            return None;
        }
        fs::create_dir_all(&parent).err().map(|e| Provisioned::refused("failed", dirty, Some(format!("could not create {parent} - {e}"))))
    };

    if cut.continue_branch {
        let branch = cut.branch.trim();
        if branch.is_empty() {
            return Provisioned::refused("failed", dirty, Some("no branch name to continue (the name was empty)".into()));
        }
        if !branch_exists(dir, branch) {
            return Provisioned::refused("branchMissing", dirty, None);
        }
        // One cut at a time per repo: the free path is still free when git takes it.
        let turn = guard::RepoTurn::take(dir);
        // If another concurrent cut already checked this branch out into a
        // worktree before we took the repo turn, fall through to cut a
        // suffixed branch instead of failing with "already used by worktree".
        if !branch_checked_out(dir, branch) {
            let Some(path) = (0..=SUFFIX_ATTEMPTS).map(|a| path_for(a).1).find(|p| !cut.worktree_path.is_empty() && !occupied(p)) else {
                return Provisioned::refused("pathExhausted", dirty, None);
            };
            if let Some(refused) = make_parent(&path) {
                return refused;
            }
            let preparing = guard::Preparing::begin(dir, &path);
            let add = add_locked(dir, &path, None, branch, &sparse);
            if !add.ok {
                preparing.abandon();
                undo_add(dir, &path, None);
                return Provisioned::refused("failed", dirty, Some(why_failed(&add)));
            }
            preparing.made();
            drop(turn);
            crate::worktree_usage::changed();
            write_marker(&path, &marker(cut, branch));
            let trunk = default_branch(dir);
            let merge_base = git(dir, &["merge-base", &trunk, branch], None);
            let base_commit = if merge_base.ok { merge_base.out().to_string() } else { String::new() };
            let base = (!base_commit.is_empty()).then_some((trunk.as_str(), base_commit.as_str()));
            return Provisioned {
                status: "continued",
                worktree: Some(worktree_json(dir, &path, branch, base, cut.now)),
                detail: None,
                note: None,
                dirty,
                preparing: Some(preparing),
            };
        }
        drop(turn);
    }

    let resolved = if let Some(base) = cut.base_branch {
        base.to_string()
    } else if cut.from_local_trunk {
        local_trunk(dir)
    } else {
        default_branch(dir)
    };
    let (base_ref, note) =
        if cut.from_local_trunk || cut.base_branch.is_some() { (resolved.clone(), None) } else { trunk_base(dir, &resolved, cut.fetch_trunk) };
    let sha = git(dir, &["rev-parse", "--verify", "--quiet", &base_ref], None);
    if !sha.ok || sha.out().is_empty() {
        return Provisioned::refused(
            "failed",
            dirty,
            Some(
                "could not tell which branch is this repo's trunk: it has no \"main\" or \
                 \"master\", no origin naming one, and more than one branch - name a base \
                 branch for the thread"
                    .into(),
            ),
        );
    }
    let base_commit = sha.out().to_string();
    let wanted = sanitize_branch_name(cut.branch);
    if wanted.is_empty() {
        return Provisioned::refused("failed", dirty, Some("no branch name to create (the name was empty)".into()));
    }
    let (mut branch_taken, mut path_taken) = (false, false);
    // One cut at a time per repo: two threads named alike cannot both pick
    // the same branch or path, and their git runs do not meet on a lock file.
    let turn = guard::RepoTurn::take(dir);
    let mut made = None;
    for attempt in 0..=SUFFIX_ATTEMPTS {
        let (suffix, path) = path_for(attempt);
        let branch = format!("{wanted}{suffix}");
        if branch_exists(dir, &branch) {
            branch_taken = true;
            continue;
        }
        if cut.worktree_path.is_empty() || occupied(&path) {
            path_taken = true;
            continue;
        }
        if let Some(refused) = make_parent(&path) {
            return refused;
        }
        let preparing = guard::Preparing::begin(dir, &path);
        let add = add_locked(dir, &path, Some(&branch), &base_commit, &sparse);
        if add.ok {
            preparing.made();
            made = Some((branch, path, preparing));
            break;
        }
        preparing.abandon();
        undo_add(dir, &path, Some((&branch, &base_commit)));
        // Something outside this engine took the name meanwhile: the next suffix.
        if collided(&add) {
            branch_taken = true;
            continue;
        }
        return Provisioned::refused("failed", dirty, Some(why_failed(&add)));
    }
    drop(turn);
    let Some((branch, path, preparing)) = made else {
        let status = if branch_taken {
            "branchExhausted"
        } else if path_taken {
            "pathExhausted"
        } else {
            "failed"
        };
        return Provisioned::refused(status, dirty, None);
    };
    crate::worktree_usage::changed();
    write_marker(&path, &marker(cut, &branch));
    Provisioned {
        status: if branch == wanted { "created" } else { "createdWithSuffix" },
        worktree: Some(worktree_json(dir, &path, &branch, Some((&resolved, &base_commit)), cut.now)),
        detail: None,
        note: note.map(|n| base_note(n, &resolved)),
        dirty,
        preparing: Some(preparing),
    }
}

/// A refusal's description.
fn refusal_sentence(folder: &str, p: &Provisioned) -> String {
    let leaf = leaf_of(folder);
    match p.status {
        "branchMissing" => format!("{leaf}: that branch is not in this repository, so nothing was created - no new branch was made under its name"),
        "notAGitRepo" => format!("{leaf}: not a git repository"),
        "branchExhausted" => {
            format!("{leaf}: that branch already exists and so do the fallbacks - nothing was created, and the existing branch was left alone")
        }
        "pathExhausted" => format!("{leaf}: the worktree directory already exists - nothing was created"),
        _ => format!("{leaf}: git refused - {}", p.detail.clone().unwrap_or_default()),
    }
}

fn str_list(record: &Value, key: &str) -> Vec<String> {
    record.get(key).and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

fn worktree_for<'a>(record: &'a Value, folder: &str) -> Option<&'a Value> {
    let want = normalize_folder(folder);
    record
        .get("worktrees")
        .and_then(Value::as_array)?
        .iter()
        .find(|w| w.get("folder").and_then(Value::as_str).map(normalize_folder).as_deref() == Some(want.as_str()))
}

/// The repo role stored for [folder] (`repoRoles`), when it is not the
/// default `worktree`.
fn stored_role(record: &Value, folder: &str) -> Option<String> {
    let want = normalize_folder(folder);
    record
        .get("repoRoles")
        .and_then(Value::as_object)?
        .iter()
        .find(|(k, _)| normalize_folder(k) == want)
        .and_then(|(_, v)| v.as_str().map(str::to_string))
}

/// `withFolders` with [folder] added: every folder normalized, deduplicated,
/// in order, and a worktree's folder never dropped.
fn with_folder(record: &mut Map<String, Value>, folder: &str) {
    let as_value = Value::Object(record.clone());
    let mut folders: Vec<String> = Vec::new();
    let worktree_folders: Vec<String> = as_value
        .get("worktrees")
        .and_then(Value::as_array)
        .map(|w| w.iter().filter_map(|w| w.get("folder").and_then(Value::as_str)).map(str::to_string).collect())
        .unwrap_or_default();
    for f in str_list(&as_value, "folders").into_iter().chain([folder.to_string()]).chain(worktree_folders) {
        let f = normalize_folder(&f);
        if !folders.contains(&f) {
            folders.push(f);
        }
    }
    record.insert("folders".into(), folders.into());
    keep_spelling(record, folder);
}

/// Keeps [folder]'s spelling on disk in [record]'s `spelt`, by its folder key,
/// read once as it goes on the thread so no git poll reads it again.
pub fn keep_spelling(record: &mut Map<String, Value>, folder: &str) {
    let spelt = spelt_on_disk(folder);
    let mut all = record.get("spelt").and_then(Value::as_object).cloned().unwrap_or_default();
    all.insert(normalize_folder(folder), spelt.into());
    record.insert("spelt".into(), Value::Object(all));
}

/// The workspace's spelling of [folder], when it is one of its folders.
pub fn workspace_folder(data_root: &Path, workspace_dir: &str, folder: &str) -> Result<String, WriteError> {
    let listed = threads::workspaces(data_root).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let want = normalize_folder(folder);
    listed
        .iter()
        .filter(|w| w.get("workspaceDir").and_then(Value::as_str).map(Path::new) == Some(ws.as_path()))
        .flat_map(|w| str_list(w, "folders"))
        .find(|f| normalize_folder(f) == want)
        .ok_or_else(|| (ERROR_BAD_REQUEST, format!("{folder} is not a folder of this workspace; link it in the app first")))
}

/// [path] without the verbatim prefix Windows' `canonicalize` puts on
/// (`\\?\C:\x` is `C:\x`, `\\?\UNC\server\share` is `\\server\share`), so it
/// is spelt as the app, git and the thread record spell it. Unchanged on
/// macOS and Linux, which never have one.
pub fn without_verbatim_prefix(path: &str) -> String {
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{share}");
    }
    path.strip_prefix(r"\\?\").unwrap_or(path).to_string()
}

/// [path] as it is spelt on disk, symlinks resolved and with no verbatim
/// prefix; as given when it cannot be read (a folder not made yet).
fn on_disk(path: &Path) -> String {
    std::fs::canonicalize(path)
        .map(|p| without_verbatim_prefix(&p.to_string_lossy()))
        .unwrap_or_else(|_| without_verbatim_prefix(&path.to_string_lossy()))
}

/// [folder], a folder the operator picked from anywhere on this machine
/// (anyf1), as it is spelt on disk: a workspace's folder keeps the
/// workspace's spelling. Refused when it is not there; is or is in
/// CommandSlate's own data folder ([data_root], which the engine writes) or
/// the worktrees root (every thread's checkouts, [worktrees_root]); is a
/// repo's `.git` folder or a bare repo, which have no files to work in.
/// One that is not a repo's top folder (in no repo, or a folder inside
/// another repo) is `ERROR_NOT_A_REPO`, which the app answers by offering
/// git init there ([initialise] says yes: it is made a repo of its own).
pub fn picked_folder(data_root: &Path, workspace_dir: &str, folder: &str, initialise: bool) -> Result<String, WriteError> {
    picked_folder_made(data_root, workspace_dir, folder, initialise).map(|(folder, _)| folder)
}

/// [picked_folder], and whether it ran git init there.
fn picked_folder_made(data_root: &Path, workspace_dir: &str, folder: &str, initialise: bool) -> Result<(String, bool), WriteError> {
    if let Ok(listed) = workspace_folder(data_root, workspace_dir, folder) {
        return Ok((listed, false));
    }
    let path = Path::new(folder);
    if !path.is_absolute() || !path.is_dir() {
        return Err((ERROR_BAD_REQUEST, format!("{folder} is not a folder on this computer")));
    }
    let real = std::fs::canonicalize(path).map_err(|e| (ERROR_BAD_REQUEST, format!("{folder} cannot be read: {e}")))?;
    let real = without_verbatim_prefix(&real.to_string_lossy());
    let home = home_dir().map(|h| on_disk(Path::new(&h)));
    let worktrees = on_disk(Path::new(&worktrees_root(data_root)));
    if let Some(why) = off_limits(&real, home.as_deref(), &on_disk(data_root), &worktrees) {
        return Err((ERROR_BAD_REQUEST, why));
    }
    let leaf = Path::new(&real).file_name().map(|n| n.to_string_lossy().to_lowercase());
    let inside = git(&real, &["rev-parse", "--is-inside-git-dir", "--is-bare-repository"], None);
    let says: Vec<&str> = inside.stdout.lines().map(str::trim).collect();
    if leaf.as_deref() == Some(".git") || (inside.ok && says.first() == Some(&"true")) {
        if says.get(1) == Some(&"true") {
            return Err((ERROR_BAD_REQUEST, format!("{real} is a bare git repo, which has no files to work in; choose a checkout of it")));
        }
        return Err((ERROR_BAD_REQUEST, format!("{real} is a repo's .git folder; choose the folder that holds it")));
    }
    // Only git's own "not a git repository" is no repo: a repo git refuses to read (dubious ownership, a bad
    // config or index) says why, and is never offered git init over it.
    let unreadable = |run: &Run| {
        let why = run.stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("git could not read it").trim().to_string();
        (ERROR_BAD_REQUEST, format!("git cannot read {real}: {why}"))
    };
    let no_repo = |run: &Run| run.stderr.contains("not a git repository") && !Path::new(&real).join(".git").exists();
    if !inside.ok {
        if !no_repo(&inside) {
            return Err(unreadable(&inside));
        }
    } else {
        let top = git(&real, &["rev-parse", "--show-toplevel"], None);
        if !top.ok {
            return Err(unreadable(&top));
        }
        if normalize_folder(&on_disk(Path::new(top.stdout.trim()))) == normalize_folder(&real) {
            return Ok((real, false));
        }
    }
    if !initialise {
        return Err((ERROR_NOT_A_REPO, format!("{real} is not a git repo")));
    }
    let init = git(&real, &["init", "-q"], None);
    if !init.ok {
        let why = init.stderr.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("git init failed").trim().to_string();
        return Err((ERROR_BAD_REQUEST, format!("git init in {real} failed: {why}")));
    }
    Ok((real, true))
}

/// Why [real], a folder as spelt on disk, can never go on a thread from the
/// folder dialog, or None. Refused: a filesystem or drive root and the
/// [home] folder itself, which git init would make one repo of everything
/// under them; CommandSlate's own data folder [data] and worktrees root
/// [worktrees] and anything in them, which the engine writes; and any folder
/// that holds either, which a git init would swallow. Every path is
/// compared as [within] does.
pub fn off_limits(real: &str, home: Option<&str>, data: &str, worktrees: &str) -> Option<String> {
    let trimmed = real.trim_end_matches(['/', '\\']);
    if Path::new(real).parent().is_none() || trimmed.is_empty() || (trimmed.len() == 2 && trimmed.ends_with(':')) {
        return Some(format!("{real} is the root of a disk; choose a project folder"));
    }
    if home.is_some_and(|h| normalize_folder(h) == normalize_folder(real)) {
        return Some(format!("{real} is your home folder, which holds everything else; choose a project folder in it"));
    }
    if within(real, data) {
        return Some(format!("{real} is CommandSlate's own data folder, which the app writes to; choose a folder of your own"));
    }
    if within(real, worktrees) {
        return Some(format!("{real} is in CommandSlate's worktrees folder, where threads keep their checkouts; choose the repo itself"));
    }
    if within(data, real) || within(worktrees, real) {
        return Some(format!("{real} holds CommandSlate's own folders, which the app writes to; choose a project folder"));
    }
    None
}

/// Puts [folder], picked from anywhere on this machine ([picked_folder]),
/// on thread [thread_id] as a workspace's repo goes on: a worktree on the
/// thread's branch, or in place while the repo has no commits. The
/// workspace's folders are left as they are. [initialise] is the
/// operator's yes to making a folder that is not a repo's top one a repo.
/// The thread is checked first ([thread_taking_repos]), so a refused add
/// never git-inits anything.
pub fn add_picked_folder_to_thread(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    folder: &str,
    initialise: bool,
    branch_prefix: Option<&str>,
    branch: Option<&str>,
) -> Result<Value, WriteError> {
    thread_taking_repos(data_root, workspace_dir, thread_id)?;
    let (folder, made) = picked_folder_made(data_root, workspace_dir, folder, initialise)?;
    let mut body = add_folder_to_thread(data_root, workspace_dir, thread_id, &folder, branch_prefix, branch, false)?;
    if made {
        // Said back, so whoever asked (an agent, unasked) is told git init ran.
        body["initialised"] = true.into();
    }
    Ok(body)
}

/// Workspace [workspace_dir] and the record of thread [thread_id], when a
/// repo can go on it: the workspace is known and writable here, and the
/// thread is there and no sub-thread, which works in its parent's repos.
fn thread_taking_repos(data_root: &Path, workspace_dir: &str, thread_id: &str) -> Result<(PathBuf, Value), WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    threads::writable(&ws)?;
    let record = threads::read_threads(&ws)
        .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    if record.get("parentId").is_some_and(|p| !p.is_null()) {
        return Err((ERROR_BAD_REQUEST, "a sub-thread works in its parent's repos".into()));
    }
    // Moved to another computer (tmove1): it runs there, and a folder on this one is out of its reach.
    if let Some(moved) = record.get("movedTo").filter(|m| !m.is_null()) {
        let computer = moved.get("computer").and_then(Value::as_str).filter(|c| !c.is_empty()).unwrap_or("another computer");
        return Err((ERROR_BAD_REQUEST, format!("this thread now runs on {computer}, so a folder on this computer cannot go on it; add it there")));
    }
    Ok((ws, record))
}

/// Adds [folder] to thread [thread_id] and cuts its worktree, once the folder is linked. Refused while an app
/// window has the workspace open, and before any git runs. Returns the reply
/// body: the record, and the worktree with how it was cut.
pub fn add_repo_to_thread(data_root: &Path, workspace_dir: &str, thread_id: &str, folder: &str) -> Result<Value, WriteError> {
    add_repo_to_thread_under(data_root, workspace_dir, thread_id, folder, None, None)
}

/// [add_repo_to_thread] with the namer's kind as the prefix of a branch not
/// cut yet (`threadBranchWithinWait`); one not in its kinds is `feature`.
/// [branch], sanitized, names a branch not cut yet outright, as a proposed
/// thread's does.
pub fn add_repo_to_thread_under(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    folder: &str,
    branch_prefix: Option<&str>,
    branch: Option<&str>,
) -> Result<Value, WriteError> {
    add_repo_to_thread_as(data_root, workspace_dir, thread_id, folder, branch_prefix, branch, false)
}

/// [add_repo_to_thread_under]; [quick] for a new thread: a new branch is cut
/// from the trunk as it is here, with no fetch ([catch_up] follows). Either
/// way a thread's first branch, unless [branch] names it, is the working
/// name `thread/<id>`, filed `provisionalBranch` for the thread's agent to
/// name ([name_thread_branch]) once it knows what the work is.
pub fn add_repo_to_thread_as(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    folder: &str,
    branch_prefix: Option<&str>,
    branch: Option<&str>,
    quick: bool,
) -> Result<Value, WriteError> {
    let folder = workspace_folder(data_root, workspace_dir, folder)?;
    add_folder_to_thread(data_root, workspace_dir, thread_id, &folder, branch_prefix, branch, quick)
}

/// [add_repo_to_thread_as] for [folder] as it is already spelt: a
/// workspace's folder, or one the operator picked ([picked_folder]).
fn add_folder_to_thread(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    folder: &str,
    branch_prefix: Option<&str>,
    branch: Option<&str>,
    quick: bool,
) -> Result<Value, WriteError> {
    let named = branch.map(sanitize_branch_name).filter(|b| !b.is_empty());
    let prefix = branch_prefix.filter(|p| crate::thread_namer::KINDS.contains(p)).unwrap_or(BRANCH_PREFIX);
    let folder = folder.to_string();
    let (ws, record) = thread_taking_repos(data_root, workspace_dir, thread_id)?;
    let reply = |record: Value, worktree: Option<Value>, status: &str, extra: Map<String, Value>| {
        let mut body = json!({
            "type": "repoAdded",
            "workspaceDir": ws.to_string_lossy(),
            "thread": record,
            "folder": folder,
            "status": status,
        });
        if let Some(w) = worktree {
            body["worktree"] = w;
        }
        body.as_object_mut().unwrap().extend(extra);
        body
    };
    if let Some(existing) = worktree_for(&record, &folder) {
        let existing = existing.clone();
        return Ok(reply(record, Some(existing), "existing", Map::new()));
    }

    // A stored role other than the default worktree works in the checkout.
    let wants_worktree = stored_role(&record, &folder).is_none_or(|r| r == "worktree");
    if !wants_worktree {
        let updated = threads::update_thread(&ws, thread_id, |r| threads::edited(r, |m| with_folder(m, &folder)))?;
        return Ok(reply(updated, None, "added", Map::new()));
    }
    let head = git(&folder, &["rev-parse", "--verify", "--quiet", "HEAD"], None);
    if !head.ok {
        // An unborn repo has no commit to branch from, so the thread works in its checkout.
        return add_folder_in_place(&ws, thread_id, &folder);
    }

    let mut folders: Vec<String> = str_list(&record, "folders");
    if !folders.iter().any(|f| normalize_folder(f) == normalize_folder(&folder)) {
        folders.push(normalize_folder(&folder));
    }
    let root = worktrees_root(data_root);
    let worktree_path = short_worktree_leaf_for(&folder, thread_id, &folders, "", |leaf| occupied(&format!("{root}/{leaf}")))
        .map(|leaf| format!("{root}/{leaf}"))
        .unwrap_or_default();
    let cut_already = record.get("worktrees").and_then(Value::as_array).is_some_and(|w| !w.is_empty());
    // A thread's first branch is a working name its agent replaces
    // (`name_branch`) unless one was given; every repo added while it is
    // still that name shares it, so all are renamed together.
    let first_provisional = record
        .get("worktrees")
        .and_then(Value::as_array)
        .and_then(|w| w.first())
        .is_some_and(|w| w.get("provisionalBranch") == Some(&Value::Bool(true)));
    let provisional = if cut_already { first_provisional } else { named.is_none() };
    let branch = match named {
        Some(named) if !cut_already => named,
        _ if provisional && !cut_already => provisional_branch(thread_id),
        _ => thread_branch_under(&record, prefix),
    };
    let now = threads::dart_local_now();
    let cut = Cut {
        folder: &folder,
        branch: &branch,
        worktree_path: &worktree_path,
        thread_id,
        thread_title: record.get("title").and_then(Value::as_str).unwrap_or_default(),
        continue_branch: !branch.is_empty() && branch_exists(&folder, &branch) && !branch_checked_out(&folder, &branch),
        from_local_trunk: record.get("mode").and_then(Value::as_str) == Some("chat_only") && record.get("merge_to_main") == Some(&Value::Bool(true)),
        base_branch: None,
        fetch_trunk: !quick,
        provisional,
        now: &now,
    };
    let (updated, worktree, done) = cut_into_thread(data_root, &ws, &record, &cut)?;
    let mut extra = Map::new();
    if done.dirty {
        extra.insert("dirty".into(), true.into());
    }
    if let Some(note) = done.note {
        extra.insert("note".into(), note.into());
    }
    Ok(reply(updated, Some(worktree), done.status, extra))
}

/// Cuts fork [record] a worktree of [folder] from [base_branch], the branch
/// the thread it was forked from works on there: the fork starts from that
/// thread's commits, on a working branch of its own that its agent names.
/// The record with the worktree filed.
pub fn cut_for_fork(data_root: &Path, ws: &Path, record: &Value, folder: &str, base_branch: &str) -> Result<Value, WriteError> {
    let thread_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    let mut folders = str_list(record, "folders");
    if !folders.iter().any(|f| normalize_folder(f) == normalize_folder(folder)) {
        folders.push(normalize_folder(folder));
    }
    let root = worktrees_root(data_root);
    let worktree_path = short_worktree_leaf_for(folder, thread_id, &folders, "", |leaf| occupied(&format!("{root}/{leaf}")))
        .map(|leaf| format!("{root}/{leaf}"))
        .unwrap_or_default();
    let branch = provisional_branch(thread_id);
    let now = threads::dart_local_now();
    let cut = Cut {
        folder,
        branch: &branch,
        worktree_path: &worktree_path,
        thread_id,
        thread_title: record.get("title").and_then(Value::as_str).unwrap_or_default(),
        continue_branch: branch_exists(folder, &branch),
        from_local_trunk: false,
        base_branch: Some(base_branch),
        fetch_trunk: false,
        provisional: true,
        now: &now,
    };
    cut_into_thread(data_root, ws, record, &cut).map(|(updated, _, _)| updated)
}

/// Cuts a worktree of [folder] for thread [record] on [branch], a branch
/// brought from another computer (tmove1) that is in the repo and checked
/// out nowhere: the thread continues it. [provisional] keeps it a working
/// name the thread's agent replaces.
pub fn cut_for_move(data_root: &Path, ws: &Path, record: &Value, folder: &str, branch: &str, provisional: bool) -> Result<Value, WriteError> {
    let thread_id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    let mut folders = str_list(record, "folders");
    if !folders.iter().any(|f| normalize_folder(f) == normalize_folder(folder)) {
        folders.push(normalize_folder(folder));
    }
    let root = worktrees_root(data_root);
    let worktree_path = short_worktree_leaf_for(folder, thread_id, &folders, "", |leaf| occupied(&format!("{root}/{leaf}")))
        .map(|leaf| format!("{root}/{leaf}"))
        .unwrap_or_default();
    let now = threads::dart_local_now();
    let cut = Cut {
        folder,
        branch,
        worktree_path: &worktree_path,
        thread_id,
        thread_title: record.get("title").and_then(Value::as_str).unwrap_or_default(),
        continue_branch: true,
        from_local_trunk: false,
        base_branch: None,
        fetch_trunk: false,
        provisional,
        now: &now,
    };
    cut_into_thread(data_root, ws, record, &cut).map(|(updated, _, _)| updated)
}

/// Cuts [cut]'s worktree for thread [record] in workspace [ws], sets it up
/// and files it on the record: the updated record, the worktree, and how it
/// was cut. A refusal is `ERROR_WORKTREE_REFUSED` with its sentence.
pub fn cut_into_thread(data_root: &Path, ws: &Path, record: &Value, cut: &Cut) -> Result<(Value, Value, Provisioned), WriteError> {
    let folder = cut.folder.to_string();
    let thread_id = cut.thread_id;
    // Ports before the checkout: none any worktree on any workspace holds.
    let config = setup::SetupConfig::load(&folder);
    let taken = setup::taken_ports(&all_records(data_root));
    let ports = setup::allocate_ports(config.ports, &taken, setup::port_is_free);
    let mut done = provision(cut);
    // git holds the new worktree locked until it is set up and filed, when this drops.
    let _preparing = done.preparing.take();
    let Some(mut worktree) = done.worktree.clone() else {
        let why = refusal_sentence(&folder, &done);
        return Err((ERROR_WORKTREE_REFUSED, why));
    };
    let path = worktree["path"].as_str().unwrap_or_default().to_string();
    remember_cut(ws, cut, &path, worktree["branch"].as_str().unwrap_or(cut.branch));
    // Claude keys trust by directory, so the checkout inherits the repo's answer (and only a yes).
    if crate::folder_trust::status_of(data_root, &folder).allows_trust() {
        let _ = crate::folder_trust::inherit_claude_trust(data_root, &folder, &path);
    }
    let mut ports_by_repo: Vec<(String, Vec<u16>)> = record
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|w| {
            let held = w.get("ports").and_then(Value::as_array).into_iter().flatten();
            let ports: Vec<u16> = held.filter_map(|p| u16::try_from(p.as_u64()?).ok()).collect();
            (leaf_of(&folder_of(w)), ports)
        })
        .filter(|(_, p)| !p.is_empty())
        .collect();
    if !ports.is_empty() {
        ports_by_repo.push((leaf_of(&folder), ports.clone()));
    }
    let environment = setup::port_environment(&ports_by_repo, &ports, &config.env);
    // Copies, clones and `.env` at once; installs and setup commands wait
    // their turn on the engine's setup queue, the worktree filed meanwhile
    // as `setupState` queued, then running, with what is `setupPending`.
    let prepared = setup::prepare(&folder, &path, &config, &environment);
    let mut interim = worktree.clone();
    if !ports.is_empty() {
        interim["ports"] = ports.clone().into();
    }
    if cut.provisional {
        interim["provisionalBranch"] = true.into();
    }
    interim["setupPending"] = prepared.pending().into();
    let file_state = |state: &str| {
        let mut w = interim.clone();
        w["setupState"] = state.into();
        if file_worktree(ws, thread_id, w).is_ok() {
            crate::setup_queue::changed(ws, thread_id);
        }
    };
    let note = setup::finish(prepared, &path, &environment, Some(data_root), || file_state("queued"), || file_state("running"));
    if let Some(note) = &note {
        worktree["setupNote"] = note.clone().into();
    }
    if !ports.is_empty() {
        worktree["ports"] = ports.clone().into();
    }
    if cut.provisional {
        worktree["provisionalBranch"] = true.into();
    }
    let updated = file_worktree(ws, thread_id, worktree.clone()).map_err(|(code, e)| {
        // The directory exists but the record does not: say so, delete nothing.
        let path = worktree.get("path").and_then(Value::as_str).unwrap_or_default();
        (code, format!("{path} was created, but the thread could not record it: {e}"))
    })?;
    Ok((updated, worktree, done))
}

/// Files [worktree] on thread [thread_id]: added when the thread has none
/// for its folder, or put in place of one still being set up
/// (`setupState`); one already filed and set up is kept as it is.
fn file_worktree(ws: &Path, thread_id: &str, worktree: Value) -> Result<Value, WriteError> {
    threads::update_thread(ws, thread_id, move |r| {
        threads::edited(r, |m| {
            let folder = folder_of(&worktree);
            with_folder(m, &folder);
            let key = normalize_folder(&folder);
            let mut list = m.get("worktrees").and_then(Value::as_array).cloned().unwrap_or_default();
            match list.iter().position(|w| normalize_folder(&folder_of(w)) == key) {
                None => list.push(worktree),
                Some(at) if list[at].get("setupState").is_some() => list[at] = worktree,
                Some(_) => return,
            }
            m.insert("worktrees".into(), list.into());
        })
    })
}

/// A new thread's working branch, till its agent names it.
pub fn provisional_branch(thread_id: &str) -> String {
    format!("thread/{thread_id}")
}

/// The root files a dependency install is planned from
/// (`worktree_setup::plan_install`): a catch-up that changes one installs again.
const INSTALL_INPUTS: [&str; 6] = ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "pubspec.yaml", "pubspec.lock"];

fn edit_worktree(ws: &Path, thread_id: &str, folder: &str, change: impl Fn(&mut Map<String, Value>) + Send + 'static) -> Result<Value, WriteError> {
    let key = normalize_folder(folder);
    threads::update_thread(ws, thread_id, move |r| {
        threads::edited(r, |m| {
            if let Some(list) = m.get_mut("worktrees").and_then(Value::as_array_mut) {
                for w in list.iter_mut() {
                    if normalize_folder(&folder_of(w)) == key {
                        if let Some(w) = w.as_object_mut() {
                            change(w);
                        }
                    }
                }
            }
        })
    })
}

/// The working branch [record]'s agent has still to name (`name_branch`):
/// its first own worktree's, while that is filed `provisionalBranch`. None
/// for a thread working in its parent's worktrees, whose branch is the
/// parent's to name.
pub fn unnamed_branch(map: &serde_json::Map<String, Value>) -> Option<String> {
    if threads::worktree_owner_id(map).is_some() {
        return None;
    }
    map.get("worktrees")?
        .as_array()?
        .iter()
        .find(|w| w.get("provisionalBranch") == Some(&Value::Bool(true)))?
        .get("branch")?
        .as_str()
        .map(String::from)
}

/// [unnamed_branch] of thread [thread_id] in workspace [ws], as stored now.
pub fn thread_unnamed_branch(ws: &Path, thread_id: &str) -> Option<String> {
    unnamed_branch(thread_record(ws, thread_id)?.as_object()?)
}

fn thread_record(ws: &Path, thread_id: &str) -> Option<Value> {
    threads::read_threads(ws).ok()?.into_iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
}

/// After a quick cut ([Cut::fetch_trunk] off): origin's trunk fetched, and
/// the checkout fast-forwarded to it while it is untouched (still at its
/// base, nothing changed in it), installing again when a root manifest
/// moved. One the agent has begun on is left for it to merge into. The
/// thread's record as it now is, when the checkout moved.
pub fn catch_up(ws: &Path, thread_id: &str, folder: &str) -> Option<Value> {
    let record = thread_record(ws, thread_id)?;
    let w = worktree_for(&record, folder)?.clone();
    let text = |key: &str| w.get(key).and_then(Value::as_str).map(str::to_string).filter(|s| !s.is_empty());
    let (path, trunk, base) = (text("path")?, text("baseBranch")?, text("baseCommit")?);
    let trunk = trunk.strip_prefix("refs/heads/").unwrap_or(&trunk).to_string();
    let (fresh, _) = trunk_base(folder, &trunk, true);
    let sha = git(folder, &["rev-parse", "--verify", "--quiet", &format!("{fresh}^{{commit}}")], None);
    let fresh = sha.out().to_string();
    if !sha.ok || fresh.is_empty() || fresh == base {
        return None;
    }
    let head = git(&path, &["rev-parse", "HEAD"], None);
    let status = git(&path, &["status", "--porcelain", "--untracked-files=normal"], None);
    let untouched = head.ok && head.out() == base && status.ok && status.out().is_empty();
    if !untouched || !git(folder, &["merge-base", "--is-ancestor", &base, &fresh], None).ok {
        return None;
    }
    let changed = git(&path, &["diff", "--name-only", &base, &fresh], None);
    if !git(&path, &["merge", "--ff-only", "--quiet", &fresh], None).ok {
        return None;
    }
    let reinstall = changed.out().lines().any(|f| INSTALL_INPUTS.contains(&f.trim()));
    let note = if reinstall { setup::install_dependencies(&path) } else { None };
    edit_worktree(ws, thread_id, folder, move |w| {
        w.insert("baseCommit".into(), fresh.clone().into());
        if let Some(note) = &note {
            w.insert("setupNote".into(), note.clone().into());
        }
    })
    .ok()
}

/// The kinds an agent-named branch may start with; anything else is `feature`.
const BRANCH_KINDS: [&str; 6] = ["feature", "fix", "hotfix", "chore", "docs", "refactor"];
/// The longest slug after the kind, so a name stays short to read and type.
const NAMED_SLUG_MAX: usize = 40;

/// What an agent asked for, made `<kind>/<slug>`: a known kind kept (else
/// `feature`, with an unknown first segment folded into the slug), the rest
/// one slug of at most [NAMED_SLUG_MAX] that never ends on a hyphen. None
/// when nothing is left to name it with.
pub fn agent_branch_name(name: &str) -> Option<String> {
    let parts: Vec<String> = name.split('/').map(slugify_title).filter(|s| !s.is_empty()).collect();
    let (kind, rest) = match parts.split_first() {
        Some((first, rest)) if !rest.is_empty() && BRANCH_KINDS.contains(&first.as_str()) => (first.as_str(), rest),
        _ => (BRANCH_PREFIX, parts.as_slice()),
    };
    let mut slug = rest.join("-");
    if slug.len() > NAMED_SLUG_MAX {
        slug.truncate(NAMED_SLUG_MAX);
        slug = slug.trim_end_matches('-').to_string();
    }
    (!slug.is_empty()).then(|| format!("{kind}/{slug}"))
}

/// The thread's agent names its branch: every worktree of the thread moved
/// from its working name to [name] (sanitized, `feature/` before a name with
/// no kind), the record and each checkout's marker with it. Refused for a
/// sub-thread, a branch already on origin, or a name taken; a rename git
/// refuses midway is put back. The old name and the new.
pub fn name_thread_branch(ws: &Path, thread_id: &str, name: &str) -> Result<(String, String), String> {
    let wanted = agent_branch_name(name).ok_or_else(|| format!("\"{name}\" has no letters or digits to name a branch with."))?;
    let record = thread_record(ws, thread_id).ok_or_else(|| format!("no thread {thread_id}"))?;
    if record.as_object().and_then(threads::worktree_owner_id).is_some() {
        return Err("a sub-thread works on its parent's branch, which keeps its name.".into());
    }
    // (folder, worktree path, branch, base)
    let trees: Vec<(String, String, String, String)> = record
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|w| {
            let text = |key: &str| w.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            let branch = text("branch");
            (!branch.is_empty()).then(|| (folder_of(w), text("path"), branch, text("baseBranch")))
        })
        .collect();
    let Some(old) = trees.first().map(|t| t.2.clone()) else {
        return Err("this thread has no worktree branch to name.".into());
    };
    // A pushed branch keeps its name, unless its work has landed: then the
    // next change starts on a fresh branch cut from the base, so a merged
    // branch is never reused.
    let mut moves: Vec<(&(String, String, String, String), Option<String>)> = Vec::new();
    for t in trees.iter().filter(|t| t.2 != wanted) {
        let (folder, path, branch, base) = t;
        let leaf = leaf_of(folder);
        if branch_exists(folder, &wanted) {
            return Err(format!("{leaf}: a branch {wanted} exists already; pick another name."));
        }
        let pushed = ref_exists(folder, &format!("refs/remotes/origin/{branch}"))
            || git(folder, &["config", "--get", &format!("branch.{branch}.remote")], None).ok;
        if !pushed {
            moves.push((t, None));
            continue;
        }
        if base.is_empty() || landed_in(folder, branch, base).is_none() {
            return Err(format!("{leaf}: {branch} is on origin already, so it keeps its name until its work lands."));
        }
        let dirty = git(path, &["status", "--porcelain", "--untracked-files=no"], None);
        if !dirty.ok || !dirty.out().trim().is_empty() {
            return Err(format!("{leaf}: {branch} has landed, but its checkout has uncommitted changes; commit or drop them first."));
        }
        let base = base.strip_prefix("refs/heads/").unwrap_or(base);
        let _ = git(folder, &["fetch", "--quiet", "origin", base], None);
        let start = if ref_exists(folder, &format!("refs/remotes/origin/{base}")) { format!("origin/{base}") } else { base.to_string() };
        moves.push((t, Some(start)));
    }
    let mut done: Vec<&(&(String, String, String, String), Option<String>)> = Vec::new();
    let undo = |done: &[&(&(String, String, String, String), Option<String>)]| {
        for ((f, p, b, _), fresh) in done.iter().map(|m| (m.0, &m.1)) {
            if fresh.is_some() {
                git(p, &["switch", "--quiet", b], None);
                git(f, &["branch", "-D", &wanted], None);
            } else {
                git(f, &["branch", "-m", &wanted, b], None);
            }
        }
    };
    for m in &moves {
        let ((folder, path, branch, _), fresh) = (m.0, &m.1);
        let ran = match fresh {
            Some(start) => git(path, &["switch", "--quiet", "--no-track", "-c", &wanted, start], None),
            None => git(folder, &["branch", "-m", branch, &wanted], None),
        };
        if !ran.ok {
            undo(&done);
            let why = if ran.stderr.is_empty() { &ran.stdout } else { &ran.stderr };
            return Err(format!("{}: git refused - {}", leaf_of(folder), first_line(why)));
        }
        done.push(m);
    }
    let title = record.get("title").and_then(Value::as_str).unwrap_or_default();
    for (folder, path, _, _) in &trees {
        rename_in_marker(path, &wanted, title);
        let to = wanted.clone();
        let _ = edit_worktree(ws, thread_id, folder, move |w| {
            w.insert("branch".into(), to.clone().into());
            w.shift_remove("provisionalBranch");
        });
    }
    Ok((old, wanted))
}

/// The checkout's marker with its branch renamed, and its thread title the
/// one the thread has now (a quick cut files its first line). Best effort,
/// as [write_marker] is.
fn rename_in_marker(worktree: &str, branch: &str, title: &str) {
    let file = Path::new(worktree).join(MARKER_FILE);
    let Ok(raw) = fs::read_to_string(&file) else { return };
    let Ok(Value::Object(mut marker)) = serde_json::from_str::<Value>(&raw) else { return };
    marker.insert("branch".into(), branch.into());
    if !title.is_empty() {
        marker.insert("thread".into(), title.into());
    }
    let _ = fs::write(&file, format!("{}\n", crate::protocol::dart_json_indented(&Value::Object(marker))));
}

/// [add_repo_to_thread] for a repo with no commits yet: on the thread as its checkout
/// (`repoRoles`), worked in the folder itself, with no worktree. One write,
/// so the role is never filed without the folder.
pub fn add_repo_in_place(data_root: &Path, workspace_dir: &str, thread_id: &str, folder: &str) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let folder = workspace_folder(data_root, workspace_dir, folder)?;
    add_folder_in_place(&ws, thread_id, &folder)
}

/// [add_repo_in_place] for [folder] as it is already spelt, in known workspace [ws].
fn add_folder_in_place(ws: &Path, thread_id: &str, folder: &str) -> Result<Value, WriteError> {
    let ws = ws.to_path_buf();
    let folder = folder.to_string();
    threads::writable(&ws)?;
    let record = threads::read_threads(&ws)
        .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    if record.get("parentId").is_some_and(|p| !p.is_null()) {
        return Err((ERROR_BAD_REQUEST, "a sub-thread works in its parent's repos".into()));
    }
    let key = normalize_folder(&folder);
    let updated = threads::update_thread(&ws, thread_id, |r| {
        threads::edited(r, |m| {
            with_folder(m, &folder);
            let mut roles = m.get("repoRoles").and_then(Value::as_object).cloned().unwrap_or_default();
            roles.retain(|k, _| normalize_folder(k) != key);
            roles.insert(key.clone(), "checkout".into());
            m.insert("repoRoles".into(), Value::Object(roles));
        })
    })?;
    Ok(json!({
        "type": "repoAdded",
        "workspaceDir": ws.to_string_lossy(),
        "thread": updated,
        "folder": folder,
        "status": "added",
    }))
}

/// Every thread record of every listed workspace; one that cannot be read
/// holds nothing.
fn all_records(data_root: &Path) -> Vec<Value> {
    threads::workspaces(data_root)
        .unwrap_or_default()
        .iter()
        .filter_map(|w| w.get("workspaceDir").and_then(Value::as_str))
        .flat_map(|dir| threads::read_threads(Path::new(dir)).unwrap_or_default())
        .collect()
}

pub(crate) fn folder_of(worktree: &Value) -> String {
    worktree.get("folder").and_then(Value::as_str).unwrap_or_default().to_string()
}

/// `withFolders(folders minus [folder], allowDroppingWorktreeFolders: true)`:
/// every worktree, run worktree, agent and role keyed by a folder the thread
/// no longer has goes with it, and an emptied list or map is omitted as
/// `toJson` omits it.
pub fn without_folder(record: &mut Map<String, Value>, folder: &str) {
    let want = normalize_folder(folder);
    let as_value = Value::Object(record.clone());
    let mut kept: Vec<String> = Vec::new();
    for f in str_list(&as_value, "folders") {
        let f = normalize_folder(&f);
        if f != want && !kept.contains(&f) {
            kept.push(f);
        }
    }
    let keeps = |f: &str| kept.contains(&normalize_folder(f));
    let worktrees: Vec<Value> =
        as_value.get("worktrees").and_then(Value::as_array).into_iter().flatten().filter(|w| keeps(&folder_of(w))).cloned().collect();
    for key in ["runWorktrees", "repoAgents", "repoRoles"] {
        if let Some(Value::Object(map)) = record.get_mut(key) {
            map.retain(|k, _| keeps(k));
            if map.is_empty() {
                record.shift_remove(key);
            }
        }
    }
    if worktrees.is_empty() {
        record.shift_remove("worktrees");
    } else {
        record.insert("worktrees".into(), worktrees.into());
    }
    if kept.is_empty() {
        record.shift_remove("folders");
    } else {
        record.insert("folders".into(), kept.into());
    }
}

/// [path] is [dir] or inside it, compared as the record compares folders.
pub(crate) fn within(path: &str, dir: &str) -> bool {
    let (path, dir) = (normalize_folder(path), normalize_folder(dir));
    path == dir || path.starts_with(&format!("{}/", dir.trim_end_matches('/')))
}

/// Normalized paths `git worktree list` reports for [repo], or None.
fn listed_worktrees(repo: &str) -> Option<Vec<String>> {
    let run = git(repo, &["worktree", "list", "--porcelain"], None);
    run.ok.then(|| run.stdout.lines().filter_map(|l| l.strip_prefix("worktree ")).map(|p| normalize_folder(p.trim())).collect())
}

fn git_lists(repo: &str, path: &str) -> bool {
    // Unknown reads as still there.
    listed_worktrees(repo).is_none_or(|l| l.contains(&normalize_folder(path)))
}

/// [path] as the record compares folders, symlinks resolved when it exists
/// (git lists a worktree by its real path).
pub(crate) fn real_folder(path: &str) -> String {
    let real = fs::canonicalize(path).map_or_else(|_| path.to_string(), |p| p.to_string_lossy().into_owned());
    normalize_folder(&real)
}

/// Whether git lists [path] as a linked worktree of [repo], never its main
/// one. A record is only a pointer: the directory a delete takes must be one
/// git made for this repo.
fn is_linked_worktree_of(repo: &str, path: &str) -> bool {
    let run = git(repo, &["worktree", "list", "--porcelain"], None);
    if !run.ok {
        return false;
    }
    let want = real_folder(path);
    // The first entry is the main checkout.
    run.stdout.lines().filter_map(|l| l.strip_prefix("worktree ")).skip(1).any(|p| real_folder(p.trim()) == want)
}

/// Deletes a directory tree, then again with its permissions opened up.
/// True when it is gone.
pub(crate) fn delete_dir(path: &Path) -> bool {
    if fs::remove_dir_all(path).is_ok() || !path.exists() {
        return true;
    }
    #[cfg(unix)]
    {
        let _ = Command::new("chmod").args(["-R", "u+rwX"]).arg(path).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    #[cfg(windows)]
    {
        let _ = Command::new("attrib").args(["-r", "-s", "-h"]).arg(format!("{}\\*", path.display())).args(["/s", "/d"]).status();
    }
    fs::remove_dir_all(path).is_ok() || !path.exists()
}

/// The background half of a fast delete: [aside], then any `.deleting-`
/// sibling a crashed run left next to [worktree]. What will not delete now
/// is noted for [guard::sweep_pending], which the next listing runs.
fn delete_aside_dirs(repo: String, worktree: String, aside: String) {
    std::thread::spawn(move || {
        let attempt = |p: &Path| {
            if !delete_dir(p) && p.exists() {
                guard::note_pending(&repo, &p.to_string_lossy());
            }
            crate::worktree_usage::changed();
        };
        attempt(Path::new(&aside));
        let parent = Path::new(&worktree).parent().map(Path::to_path_buf);
        for entry in parent.and_then(|p| fs::read_dir(p).ok()).into_iter().flatten().flatten() {
            let p = entry.path();
            let leaf = entry.file_name().to_string_lossy().into_owned();
            if p.is_dir() && p.to_string_lossy() != aside && leaf.contains(".deleting-") {
                attempt(&p);
            }
        }
    });
}

/// Renames the directory aside, drops git's record of this one worktree,
/// and deletes the bytes in the background. A refused rename takes git's
/// forced remove of it, then its `.git` file. Never a repo-wide prune: that
/// would also drop every other worktree whose folder is away for now. A
/// worktree locked by its owner, or one this engine is still setting up, is
/// refused; a lock an engine left half way is undone. The branch is kept.
pub fn delete_worktree_fast(repo: &str, path: &str) -> Result<(), String> {
    let _turn = guard::RepoTurn::take(repo);
    match guard::lock_state(repo, path, guard::lock_reason(repo, path).is_some()) {
        guard::LockState::Foreign(reason) => {
            let why = if reason.is_empty() { String::new() } else { format!(" ({reason})") };
            return Err(format!("{path} is locked{why}; run git worktree unlock on it first if it should go"));
        }
        guard::LockState::Preparing => return Err(format!("{path} is still being set up; try again once it is ready")),
        guard::LockState::Abandoned => {
            let _ = guard::git_retrying(repo, &["worktree", "unlock", path]);
        }
        guard::LockState::Unlocked => {}
    }
    let entry = guard::admin_entry(repo, path);
    let dir = Path::new(path);
    crate::worktree_usage::changed();
    // A dev server or watcher left running would write into the folder while it goes.
    if dir.exists() {
        crate::worktree_procs::stop_inside(path);
    }
    if !dir.exists() {
        return if guard::forget_entry(repo, path, entry.as_deref()) { Ok(()) } else { Err(format!("git's record of {path} could not be removed")) };
    }
    let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let aside = format!("{path}.deleting-{millis}");
    if fs::rename(dir, &aside).is_ok() {
        if !guard::forget_entry(repo, path, entry.as_deref()) {
            let _ = fs::rename(&aside, dir);
            return Err(format!("git's record of {path} could not be removed; nothing was deleted"));
        }
        delete_aside_dirs(repo.into(), path.into(), aside);
        return Ok(());
    }
    // A held directory (Windows): git's own remove of this one, then its record alone.
    let removed = guard::git_retrying(repo, &["worktree", "remove", "--force", path]);
    if !removed.ok && git_lists(repo, path) {
        let _ = fs::remove_file(dir.join(".git"));
        let _ = guard::forget_entry(repo, path, entry.as_deref());
    }
    if git_lists(repo, path) {
        return Err(first_line(&removed.stderr));
    }
    delete_aside_dirs(repo.into(), path.into(), path.into());
    Ok(())
}

/// Uncommitted changes in [path], reading an unreadable status as changed.
pub(crate) fn has_changes(path: &str) -> bool {
    let run = git(path, &["status", "--porcelain"], None);
    !run.ok || !run.out().is_empty()
}

/// Takes [folder] off thread [thread_id]. With [delete_worktree], its worktree is deleted first, and refused
/// when it has changes or one of [live_cwds] is inside it; a failed delete
/// leaves the record as it was. Returns the reply body.
pub fn remove_repo_from_thread(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    folder: &str,
    delete_worktree: bool,
    live_cwds: &[String],
) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    threads::writable(&ws)?;
    let record = threads::read_threads(&ws)
        .map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
        .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
    if record.get("parentId").is_some_and(|p| !p.is_null()) {
        return Err((ERROR_BAD_REQUEST, "a sub-thread works in its parent's repos".into()));
    }
    let want = normalize_folder(folder);
    let worktree = worktree_for(&record, folder).cloned();
    let on_thread = str_list(&record, "folders").iter().any(|f| normalize_folder(f) == want);
    if !on_thread && worktree.is_none() {
        return Err((ERROR_BAD_REQUEST, format!("{folder} is not on this thread")));
    }

    let mut deleted = false;
    if let (true, Some(w)) = (delete_worktree, &worktree) {
        let path = w.get("path").and_then(Value::as_str).unwrap_or_default();
        let repo = spelt_on_disk(&worktree_dir(&record, &folder_of(w)));
        if path.is_empty() || normalize_folder(path) == normalize_folder(&repo) {
            return Err((ERROR_WORKTREE_REFUSED, format!("{path} is not a separate worktree of {repo}")));
        }
        if let Some(cwd) = live_cwds.iter().find(|c| within(c, path)) {
            return Err((ERROR_WORKTREE_REFUSED, format!("a session is running in {cwd}; stop it first")));
        }
        if Path::new(path).exists() && !is_linked_worktree_of(&repo, path) {
            return Err((ERROR_WORKTREE_REFUSED, format!("{path} is not a worktree git lists for {repo}; it was left in place")));
        }
        if Path::new(path).exists() && has_changes(path) {
            return Err((
                ERROR_WORKTREE_REFUSED,
                format!("{path} has uncommitted changes; commit or discard them, or take the repo off without deleting its worktree"),
            ));
        }
        // git status leaves ignored files out: an edited .env or a local database would go unseen.
        if Path::new(path).exists() {
            if let Some(risk) = crate::worktree_risk::at_risk(path, Some(&repo), crate::worktree_risk::DEADLINE) {
                if risk.count > 0 {
                    return Err((ERROR_WORKTREE_REFUSED, risk.sentence(path)));
                }
            }
        }
        delete_worktree_fast(&repo, path).map_err(|e| (ERROR_WORKTREE_REFUSED, e))?;
        deleted = true;
    }

    let spelled = worktree
        .as_ref()
        .map(folder_of)
        .unwrap_or_else(|| str_list(&record, "folders").into_iter().find(|f| normalize_folder(f) == want).unwrap_or_else(|| folder.to_string()));
    let drop = spelled.clone();
    let updated = threads::update_thread(&ws, thread_id, move |r| threads::edited(r, |m| without_folder(m, &drop))).map_err(|(code, e)| {
        if deleted {
            (code, format!("its worktree was deleted, but the thread could not drop the repo: {e}"))
        } else {
            (code, e)
        }
    })?;
    let mut body = json!({
        "type": "repoRemoved",
        "workspaceDir": ws.to_string_lossy(),
        "thread": updated,
        "folder": spelled,
        "deleted": deleted,
    });
    if let Some(w) = worktree {
        body["worktree"] = w;
    }
    Ok(body)
}

// The worktree manager (wtm1).

/// One entry of `git worktree list --porcelain`.
pub(crate) struct Listed {
    pub(crate) path: String,
    pub(crate) branch: Option<String>,
    pub(crate) locked: bool,
    pub(crate) prunable: bool,
}

pub(crate) fn branch_checked_out(repo: &str, branch: &str) -> bool {
    worktree_entries(repo).iter().any(|e| e.branch.as_deref() == Some(branch))
}

pub(crate) fn worktree_entries(repo: &str) -> Vec<Listed> {
    let run = git(repo, &["worktree", "list", "--porcelain"], None);
    let mut out: Vec<Listed> = Vec::new();
    if !run.ok {
        return out;
    }
    for line in run.stdout.lines() {
        if let Some(path) = line.strip_prefix("worktree ") {
            out.push(Listed { path: path.trim().to_string(), branch: None, locked: false, prunable: false });
        } else if let Some(last) = out.last_mut() {
            if let Some(branch) = line.strip_prefix("branch refs/heads/") {
                last.branch = Some(branch.trim().to_string());
            } else if line.starts_with("locked") {
                last.locked = true;
            } else if line.starts_with("prunable") {
                last.prunable = true;
            }
        }
    }
    out
}

/// What is in use right now: the folders running sessions sit in, and the
/// threads whose chat is running (a sub-thread's running chat counts for its
/// parent, whose worktrees it works in). A thread agent's session runs in the
/// thread's own folder, not its worktree, so the cwd alone would miss it.
/// [running] names each session behind [cwds] and [threads], for the
/// manager's rows and a refused build clear.
#[derive(Debug, Default, Clone)]
pub struct InUse {
    pub cwds: Vec<String>,
    pub threads: Vec<String>,
    pub running: Vec<Running>,
}

/// One running session as the Worktrees dialog names it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Running {
    /// "run" (a run or task), "terminal" or "agent" (a chat).
    pub kind: &'static str,
    pub title: String,
    pub session_id: String,
    /// The thread it belongs to, when one does.
    pub thread_id: Option<String>,
    /// The folder it runs in.
    pub cwd: String,
    /// For a chat, the threads whose worktrees it holds: its own and its parent's.
    pub holds: Vec<String>,
}

impl Running {
    pub fn to_json(&self) -> Value {
        let mut out = json!({"kind": self.kind, "title": self.title, "sessionId": self.session_id});
        if let Some(id) = &self.thread_id {
            out["threadId"] = json!(id);
        }
        out
    }
}

impl InUse {
    /// Whether a running session sits in [path], or [thread] (its holder) is running.
    pub(crate) fn holds(&self, path: &str, thread: Option<&Value>) -> bool {
        self.cwds.iter().any(|cwd| within(cwd, path))
            || thread.and_then(|t| t.get("id").and_then(Value::as_str)).is_some_and(|id| self.threads.iter().any(|r| r == id))
    }

    /// What runs in [path] held by [thread]: each session inside it and each
    /// chat holding it, once.
    pub(crate) fn running_in(&self, path: &str, thread: Option<&Value>) -> Vec<Running> {
        let holder = thread.and_then(|t| t.get("id").and_then(Value::as_str));
        let mut out: Vec<Running> = Vec::new();
        for r in &self.running {
            let inside = !r.cwd.is_empty() && within(&r.cwd, path);
            let holding = holder.is_some_and(|id| r.holds.iter().any(|h| h == id));
            if (inside || holding) && !out.iter().any(|o| o.session_id == r.session_id) {
                out.push(r.clone());
            }
        }
        out
    }
}

/// [running] as the wire's list.
pub fn running_json(running: &[Running]) -> Value {
    Value::Array(running.iter().map(Running::to_json).collect())
}

/// The thread holding the worktree at [path], with whether it is archived.
pub(crate) fn holder<'a>(records: &'a [Value], path: &str) -> Option<&'a Value> {
    let want = real_folder(path);
    records.iter().find(|record| {
        record
            .get("worktrees")
            .and_then(Value::as_array)
            .is_some_and(|list| list.iter().filter_map(|w| w.get("path").and_then(Value::as_str)).any(|p| real_folder(p) == want))
    })
}

/// Whether [thread] is still in the list: neither closed (no record) nor archived.
fn is_open(thread: Option<&Value>) -> bool {
    thread.is_some_and(|t| t.get("archivedAt").is_none_or(Value::is_null))
}

/// Why the worktree at [path] is kept, or None when a delete would take it:
/// the checks a delete runs again. A thread holds its worktree only while it
/// is in the list; an archived or closed one lets go. Uncommitted changes do
/// not keep a leftover: the dialog's confirmation names them instead. [linked]
/// is asked only when the earlier checks pass, so a listing that already
/// knows it passes its answer rather than running git again.
pub(crate) fn kept(
    entry: &Listed,
    primary: bool,
    thread: Option<&Value>,
    in_use: &InUse,
    lock: &guard::LockState,
    linked: impl FnOnce() -> bool,
) -> Option<&'static str> {
    if primary {
        return Some("primary");
    }
    if is_open(thread) {
        return Some("thread");
    }
    // Locked by git: by its owner (never undone here) or while this engine sets it up.
    if let Some(why) = lock.kept() {
        return Some(why);
    }
    if in_use.holds(&entry.path, thread) {
        return Some("live");
    }
    if !Path::new(&entry.path).exists() {
        return None;
    }
    (!linked()).then_some("notListed")
}

/// [f] over [items] on a few threads at once, results in [items]' order:
/// each item is a handful of git processes, which mostly wait on the disk.
pub(crate) fn par_map<T: Sync, R: Send>(items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
    let workers = std::thread::available_parallelism().map_or(4, |n| n.get()).clamp(1, 8).min(items.len().max(1));
    let next = std::sync::atomic::AtomicUsize::new(0);
    let mut out: Vec<Option<R>> = std::iter::repeat_with(|| None).take(items.len()).collect();
    let done = std::sync::Mutex::new(&mut out);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let at = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some(item) = items.get(at) else { break };
                let r = f(item);
                done.lock().unwrap_or_else(std::sync::PoisonError::into_inner)[at] = Some(r);
            });
        }
    });
    out.into_iter().map(|r| r.expect("every item is mapped")).collect()
}

/// One row of the `worktrees` reply for [entry], the [at]th checkout git
/// lists for [repo]. [linked] is the real paths of the repo's linked worktrees;
/// [procs] the processes a delete would stop ([crate::worktree_procs::snapshot]).
#[allow(clippy::too_many_arguments)]
fn worktree_row(
    repo: &str,
    trunk: &str,
    at: usize,
    entry: &Listed,
    linked: &[String],
    records: &[Value],
    in_use: &InUse,
    procs: &[crate::worktree_procs::Proc],
) -> Value {
    let primary = at == 0;
    let thread = holder(records, &entry.path);
    let missing = entry.prunable || !Path::new(&entry.path).exists();
    let mut row = Map::new();
    row.insert("repo".into(), json!(repo));
    row.insert("path".into(), json!(entry.path));
    row.insert("primary".into(), json!(primary));
    row.insert("missing".into(), json!(missing));
    row.insert("locked".into(), json!(entry.locked));
    if let Some(branch) = &entry.branch {
        row.insert("branch".into(), json!(branch));
        if !missing {
            let upstream = git(&entry.path, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"], None);
            let base = if upstream.ok { upstream.out().to_string() } else { trunk.to_string() };
            let ahead = git(&entry.path, &["rev-list", "--count", &format!("{base}..{branch}")], None);
            row.insert("upstream".into(), json!(upstream.ok));
            row.insert("unpushed".into(), json!(ahead.out().parse::<i64>().unwrap_or(0)));
            let merged = branch != trunk && git(repo, &["merge-base", "--is-ancestor", branch, trunk], None).ok;
            row.insert("merged".into(), json!(merged));
        }
    }
    let dirty = (!missing).then(|| has_changes(&entry.path));
    if let Some(dirty) = dirty {
        row.insert("dirty".into(), json!(dirty));
    }
    if !primary && !missing {
        if let Some(at) = crate::worktree_build::changed_at(&entry.path) {
            row.insert("changedAt".into(), json!(at));
        }
        // What a delete, archive or build clear would stop first; a live one is refused instead.
        let left: Vec<&str> = crate::worktree_procs::inside(procs, &entry.path).iter().map(|p| p.name.as_str()).collect();
        if !left.is_empty() && !in_use.holds(&entry.path, thread) {
            row.insert("leftRunning".into(), json!(left));
        }
    }
    // The ignored files a delete would lose, which `dirty` does not see.
    if !primary && !missing {
        if let Some(risk) = crate::worktree_risk::at_risk(&entry.path, Some(repo), crate::worktree_risk::DEADLINE) {
            if risk.count > 0 {
                row.insert("atRisk".into(), risk.to_json());
            }
        }
    }
    let lock = if primary { guard::LockState::Unlocked } else { guard::lock_state(repo, &entry.path, entry.locked) };
    match &lock {
        guard::LockState::Foreign(reason) if !reason.is_empty() => {
            row.insert("lockReason".into(), json!(reason));
        }
        guard::LockState::Preparing => {
            row.insert("preparing".into(), json!(true));
        }
        _ => {}
    }
    if let Some(thread) = thread {
        row.insert("threadId".into(), thread.get("id").cloned().unwrap_or(Value::Null));
        row.insert("threadTitle".into(), thread.get("title").cloned().unwrap_or(Value::Null));
    }
    row.insert("live".into(), json!(in_use.holds(&entry.path, thread)));
    let running = in_use.running_in(&entry.path, thread);
    if !running.is_empty() {
        row.insert("running".into(), running_json(&running));
    }
    let is_linked = || !primary && linked.contains(&real_folder(&entry.path));
    if let Some(why) = kept(entry, primary, thread, in_use, &lock, is_linked) {
        row.insert("kept".into(), json!(why));
    }
    Value::Object(row)
}

/// The marker inside [dir], when it holds one.
pub(crate) fn read_marker(dir: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(dir.join(MARKER_FILE)).ok()?).ok()
}

/// A folder under the worktrees root whose marker names one of [repos] but
/// that git lists for none of them: left behind by a delete or a prune that
/// took git's record and not the bytes.
struct Stray {
    repo: String,
    path: String,
    marker: Value,
}

/// The strays of [repos] under the worktrees root; [listed] is the real path
/// of every checkout git lists for them. A folder with its own `.git`
/// directory is a repo, never a stray.
fn stray_folders(data_root: &Path, repos: &[String], listed: &[String]) -> Vec<Stray> {
    let root = worktrees_root(data_root);
    let repos: Vec<(String, String)> = repos.iter().map(|r| (real_folder(r), r.clone())).collect();
    let mut out = Vec::new();
    for entry in fs::read_dir(&root).into_iter().flatten().flatten() {
        let dir = entry.path();
        if !dir.is_dir() || entry.file_name().to_string_lossy().contains(".deleting-") || dir.join(".git").is_dir() {
            continue;
        }
        let Some(marker) = read_marker(&dir) else { continue };
        let Some(named) = marker.get("repo").and_then(Value::as_str).map(real_folder) else { continue };
        let Some((_, repo)) = repos.iter().find(|(real, _)| *real == named) else { continue };
        let path = fs::canonicalize(&dir).map_or_else(|_| dir.to_string_lossy().into_owned(), |p| p.to_string_lossy().into_owned());
        if listed.contains(&real_folder(&path)) {
            continue;
        }
        out.push(Stray { repo: repo.clone(), path, marker });
    }
    out.sort_by(|a, b| a.path.cmp(&b.path));
    out
}

/// The `worktrees` row of a stray: no git to read, so only what its marker
/// and the thread records say.
fn stray_row(stray: &Stray, records: &[Value], in_use: &InUse) -> Value {
    let thread = holder(records, &stray.path);
    let mut row = json!({
        "repo": stray.repo,
        "path": stray.path,
        "primary": false,
        "missing": false,
        "locked": false,
        "stray": true,
        "live": in_use.holds(&stray.path, thread),
    });
    if let Some(branch) = stray.marker.get("branch").and_then(Value::as_str) {
        row["branch"] = branch.into();
    }
    if let Some(t) = thread {
        row["threadId"] = t.get("id").cloned().unwrap_or(Value::Null);
        row["threadTitle"] = t.get("title").cloned().unwrap_or(Value::Null);
    }
    let running = in_use.running_in(&stray.path, thread);
    if !running.is_empty() {
        row["running"] = running_json(&running);
    }
    if is_open(thread) {
        row["kept"] = "thread".into();
    } else if in_use.holds(&stray.path, thread) {
        row["kept"] = "live".into();
    }
    row
}

/// `worktrees`: every checkout of every repo the workspace lists, with what
/// a delete would need to know, and the strays git no longer lists.
pub fn list_worktrees(data_root: &Path, workspace_dir: &str, in_use: &InUse) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let records = threads::read_threads(&ws).unwrap_or_default();
    let repos = crate::workspaces::folders(data_root, &ws);
    // Each repo's trunk and listing once, then every checkout probed in parallel.
    for repo in &repos {
        sweep_behind(repo);
    }
    let listed = par_map(&repos, |repo| {
        let entries = worktree_entries(repo);
        let linked: Vec<String> = entries.iter().skip(1).map(|e| real_folder(&e.path)).collect();
        (default_branch(repo), entries, linked)
    });
    let jobs: Vec<(usize, usize)> = listed.iter().enumerate().flat_map(|(r, (_, entries, _))| (0..entries.len()).map(move |at| (r, at))).collect();
    let procs = crate::worktree_procs::snapshot();
    let mut rows = par_map(&jobs, |&(r, at)| {
        let (trunk, entries, linked) = &listed[r];
        worktree_row(&repos[r], trunk, at, &entries[at], linked, &records, in_use, &procs)
    });
    // Only a repo git answered for: an empty listing (git failed) would make every folder a stray.
    let read: Vec<String> = repos.iter().zip(&listed).filter(|(_, (_, entries, _))| !entries.is_empty()).map(|(r, _)| r.clone()).collect();
    let every: Vec<String> = listed.iter().flat_map(|(_, entries, _)| entries.iter().map(|e| real_folder(&e.path))).collect();
    rows.extend(stray_folders(data_root, &read, &every).iter().map(|s| stray_row(s, &records, in_use)));
    // Best effort: a store that will not take them costs only the next fast open.
    let (root, key) = crate::db::place_of(&ws);
    if let Err(e) = crate::db::put_worktree_rows(&root, &key, &rows) {
        eprintln!("worktrees: could not store the read: {e}");
    }
    let mut reply = json!({"type": "worktrees", "workspaceDir": ws.to_string_lossy(), "worktrees": rows});
    let cleaning = cleaning_up(data_root, &repos);
    if !cleaning.is_empty() {
        reply["cleaningUp"] = json!(cleaning);
    }
    let archived = crate::worktree_archive::of_repos(&ws, &repos);
    if !archived.is_empty() {
        reply["archived"] = json!(archived);
    }
    sweep_root_behind(data_root);
    Ok(reply)
}

/// Finishes, behind the caller, the deletes [repo] noted as not done.
fn sweep_behind(repo: &str) {
    let repo = repo.to_string();
    std::thread::spawn(move || guard::sweep_pending(&repo, delete_dir));
}

/// The folders under the worktrees root a delete moved aside (`.deleting-`)
/// and never finished: an engine stopped half way, before it could note them.
fn deleting_under_root(data_root: &Path) -> Vec<String> {
    let mut out: Vec<String> = fs::read_dir(worktrees_root(data_root))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains(".deleting-") && e.path().is_dir())
        .map(|e| e.path().to_string_lossy().into_owned())
        .collect();
    out.sort();
    out
}

/// Every folder an earlier delete left on disk for [repos]: noted ones and
/// those moved aside under the worktrees root, for the dialog to show
/// while the sweep is at them.
fn cleaning_up(data_root: &Path, repos: &[String]) -> Vec<String> {
    let mut out: Vec<String> = repos.iter().flat_map(|r| guard::pending(r)).chain(deleting_under_root(data_root)).collect();
    out.sort();
    out.dedup_by(|a, b| real_folder(a) == real_folder(b));
    out
}

/// Deletes, behind the caller, what [deleting_under_root] finds, stopping
/// anything still running in it first. One sweep at a time.
fn sweep_root_behind(data_root: &Path) {
    static SWEEPING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    // A fresh one is still being deleted by its own delete.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let left: Vec<String> = deleting_under_root(data_root)
        .into_iter()
        .filter(|p| p.rsplit(".deleting-").next().and_then(|ms| ms.parse::<u128>().ok()).is_none_or(|at| now.saturating_sub(at) > 120_000))
        .collect();
    if left.is_empty() || SWEEPING.swap(true, std::sync::atomic::Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        for path in left {
            crate::worktree_procs::stop_inside(&path);
            if !delete_dir(Path::new(&path)) {
                eprintln!("worktrees: {path} could not be deleted yet; the next listing tries again");
            }
        }
        crate::worktree_usage::changed();
        SWEEPING.store(false, std::sync::atomic::Ordering::SeqCst);
    });
}

/// One worktree a workspace counts: a linked checkout git lists, or a stray.
pub(crate) struct WorkspaceWorktree {
    pub repo: String,
    pub path: String,
    /// Git lists it but its folder is gone.
    pub missing: bool,
}

/// Every worktree of [ws]'s repos but their main checkouts, strays
/// included, as the Worktrees panel lists them. Each repo's folders a
/// delete could not finish are swept first.
pub(crate) fn workspace_worktrees(data_root: &Path, ws: &Path) -> Vec<WorkspaceWorktree> {
    let repos = crate::workspaces::folders(data_root, ws);
    for repo in &repos {
        sweep_behind(repo);
    }
    let listed = par_map(&repos, |repo| worktree_entries(repo));
    let mut out = Vec::new();
    for (repo, entries) in repos.iter().zip(&listed) {
        for e in entries.iter().skip(1) {
            out.push(WorkspaceWorktree { repo: repo.clone(), path: e.path.clone(), missing: e.prunable || !Path::new(&e.path).exists() });
        }
    }
    let read: Vec<String> = repos.iter().zip(&listed).filter(|(_, e)| !e.is_empty()).map(|(r, _)| r.clone()).collect();
    let every: Vec<String> = listed.iter().flat_map(|entries| entries.iter().map(|e| real_folder(&e.path))).collect();
    out.extend(stray_folders(data_root, &read, &every).into_iter().map(|s| WorkspaceWorktree { repo: s.repo, path: s.path, missing: false }));
    out
}

/// `worktrees` with `cached`: the rows the last full read stored, with the
/// worktrees cut and deleted since, and no git run. Rows of a repo no longer
/// on the workspace are left out.
pub fn cached_worktrees(data_root: &Path, workspace_dir: &str) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let repos: Vec<String> = crate::workspaces::folders(data_root, &ws).iter().map(|f| normalize_folder(f)).collect();
    let (root, key) = crate::db::place_of(&ws);
    let rows: Vec<Value> = crate::db::read_worktree_rows(&root, &key)
        .unwrap_or_default()
        .into_iter()
        .filter(|row| row.get("repo").and_then(Value::as_str).is_some_and(|r| repos.contains(&normalize_folder(r))))
        .collect();
    let mut reply = json!({"type": "worktrees", "workspaceDir": ws.to_string_lossy(), "worktrees": rows, "cached": true});
    let archived = crate::worktree_archive::of_repos(&ws, &crate::workspaces::folders(data_root, &ws));
    if !archived.is_empty() {
        reply["archived"] = json!(archived);
    }
    Ok(reply)
}

/// Files a worktree just cut for [cut]'s thread in the stored rows, as the
/// next full read will see it: a thread's, so kept.
fn remember_cut(ws: &Path, cut: &Cut, path: &str, branch: &str) {
    // git lists a worktree by its real path; the stored rows are keyed by it.
    let path = fs::canonicalize(path).map_or_else(|_| path.to_string(), |p| p.to_string_lossy().into_owned());
    let mut row = json!({
        "repo": cut.folder,
        "path": path,
        "primary": false,
        "missing": false,
        "locked": false,
        "branch": branch,
        "dirty": false,
        "live": false,
        "kept": "thread",
        "threadId": cut.thread_id,
    });
    if !cut.thread_title.is_empty() {
        row["threadTitle"] = cut.thread_title.into();
    }
    let (root, key) = crate::db::place_of(ws);
    if let Err(e) = crate::db::put_worktree_row(&root, &key, &row) {
        eprintln!("worktrees: could not store the new worktree: {e}");
    }
}

/// Deletes a stray's bytes: renamed aside and deleted in the background,
/// else in place. git has no record of it to prune.
fn delete_stray(repo: &str, path: &str) -> Result<(), WriteError> {
    crate::worktree_procs::stop_inside(path);
    let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis());
    let aside = format!("{path}.deleting-{millis}");
    if fs::rename(path, &aside).is_ok() {
        delete_aside_dirs(repo.into(), path.into(), aside);
        return Ok(());
    }
    if delete_dir(Path::new(path)) {
        Ok(())
    } else {
        Err((ERROR_WORKTREE_REFUSED, format!("{path} could not be deleted")))
    }
}

/// A worktree a build clear may act on: found and checked for everything
/// but what runs in it. [thread] is the thread holding it.
#[derive(Debug, Clone)]
pub struct ClearTarget {
    pub workspace: PathBuf,
    pub path: String,
    pub thread: Option<Value>,
}

/// The checks `clearBuildOutput` runs before asking what runs in the
/// worktree of [repo] at [path]: refused for a repo the workspace lacks, a
/// path git does not list, the main checkout (the operator's own working
/// folder), a missing folder and one still being set up.
pub fn clear_target(data_root: &Path, workspace_dir: &str, repo: &str, path: &str) -> Result<ClearTarget, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let refuse = |why: String| Err((ERROR_WORKTREE_REFUSED, why));
    let Some(repo) = crate::workspaces::folders(data_root, &ws).into_iter().find(|f| real_folder(f) == real_folder(repo)) else {
        return refuse(format!("{repo} is not a repo of this workspace"));
    };
    let entries = worktree_entries(&repo);
    let want = real_folder(path);
    let Some(at) = entries.iter().position(|e| real_folder(&e.path) == want) else {
        return refuse(format!("{path} is not a worktree git lists for {repo}"));
    };
    let entry = &entries[at];
    if at == 0 {
        return refuse(format!("{path} is the repo's main checkout"));
    }
    if entry.prunable || !Path::new(&entry.path).exists() {
        return refuse(format!("{path} is gone from disk"));
    }
    if matches!(guard::lock_state(&repo, &entry.path, entry.locked), guard::LockState::Preparing) {
        return refuse(format!("{path} is still being set up; try again once it is ready"));
    }
    let records = threads::read_threads(&ws).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let thread = holder(&records, &entry.path).cloned();
    Ok(ClearTarget { workspace: ws, path: entry.path.clone(), thread })
}

/// Why a build clear of [path] is refused while [running] runs in it.
pub fn running_refusal(path: &str, running: &[Running]) -> String {
    if running.is_empty() {
        return format!("a session is running in {path}; stop it first");
    }
    let names: Vec<&str> = running.iter().map(|r| r.title.as_str()).collect();
    format!("still running in {path}: {}; stop it first", names.join(", "))
}

/// `clearBuildOutput`: the build output ([crate::worktree_build]) of the
/// worktree of [repo] at [path] deleted, its source, changes and branch
/// kept. Refused where [clear_target] refuses and for one a session or its
/// thread's chat runs in, where a build may be writing; this never stops
/// anything (the cleanup rules clear through it). Returns the reply body.
pub fn clear_build_output(data_root: &Path, workspace_dir: &str, repo: &str, path: &str, in_use: &InUse) -> Result<Value, WriteError> {
    let target = clear_target(data_root, workspace_dir, repo, path)?;
    if in_use.holds(&target.path, target.thread.as_ref()) {
        let running = in_use.running_in(&target.path, target.thread.as_ref());
        return Err((ERROR_WORKTREE_REFUSED, running_refusal(path, &running)));
    }
    clear_now(&target)
}

/// Deletes [target]'s build output now; the caller has checked nothing runs in it.
pub fn clear_now(target: &ClearTarget) -> Result<Value, WriteError> {
    let path = &target.path;
    let Some(output) = crate::worktree_build::build_entries(path) else {
        return Err((ERROR_WORKTREE_REFUSED, format!("git could not list the ignored files in {path}")));
    };
    // A watcher left running would rebuild what is cleared, or hold it open.
    crate::worktree_procs::stop_inside(path);
    let cleared = crate::worktree_build::clear(Path::new(path), &output);
    crate::worktree_usage::changed();
    let bytes = cleared.map_err(|why| (ERROR_WORKTREE_REFUSED, why))?;
    Ok(json!({"type": "buildOutputCleared", "workspaceDir": target.workspace.to_string_lossy(), "path": path, "bytes": bytes}))
}

/// `deleteWorktree`: a leftover worktree of [repo] at [path], as the manager's
/// Delete takes it. The checks run again here; the branch is kept.
/// A stray folder git no longer lists is deleted as bytes.
pub fn delete_worktree(data_root: &Path, workspace_dir: &str, repo: &str, path: &str, in_use: &InUse) -> Result<(), WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let refuse = |why: String| Err((ERROR_WORKTREE_REFUSED, why));
    let Some(repo) = crate::workspaces::folders(data_root, &ws).into_iter().find(|f| real_folder(f) == real_folder(repo)) else {
        return refuse(format!("{repo} is not a repo of this workspace"));
    };
    let entries = worktree_entries(&repo);
    let want = real_folder(path);
    let records = threads::read_threads(&ws).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let forget = |p: &str| {
        let (root, key) = crate::db::place_of(&ws);
        if let Err(e) = crate::db::forget_worktree_row(&root, &key, p) {
            eprintln!("worktrees: could not drop the deleted worktree's stored row: {e}");
        }
    };
    let Some(at) = entries.iter().position(|e| real_folder(&e.path) == want) else {
        // A stray, when git answered and its marker names this repo.
        let listed: Vec<String> = entries.iter().map(|e| real_folder(&e.path)).collect();
        let stray = (!entries.is_empty())
            .then(|| stray_folders(data_root, std::slice::from_ref(&repo), &listed))
            .into_iter()
            .flatten()
            .find(|s| real_folder(&s.path) == want);
        let Some(stray) = stray else {
            return refuse(format!("{path} is not a worktree git lists for {repo}; it was left in place"));
        };
        let thread = holder(&records, &stray.path);
        if in_use.holds(&stray.path, thread) {
            return refuse(format!("a session is running in {path}; stop it first"));
        }
        if is_open(thread) {
            return refuse(format!("{path} belongs to a thread; take the repo off the thread instead"));
        }
        delete_stray(&repo, &stray.path)?;
        forget(&stray.path);
        return Ok(());
    };
    let entry = &entries[at];
    let thread = holder(&records, &entry.path);
    let linked = || is_linked_worktree_of(&repo, &entry.path);
    let lock = if at == 0 { guard::LockState::Unlocked } else { guard::lock_state(&repo, &entry.path, entry.locked) };
    match kept(entry, at == 0, thread, in_use, &lock, linked) {
        None => {
            delete_worktree_fast(&repo, &entry.path).map_err(|e| (ERROR_WORKTREE_REFUSED, e))?;
            forget(&entry.path);
            Ok(())
        }
        Some(code) => refuse(refusal(code, path, &repo, &lock)),
    }
}

/// Why a delete (or an archive) refuses the worktree at [path], from its [kept] code.
pub(crate) fn refusal(code: &str, path: &str, repo: &str, lock: &guard::LockState) -> String {
    match code {
        "primary" => format!("{path} is the repo's main checkout"),
        "thread" => format!("{path} belongs to a thread; take the repo off the thread instead"),
        "live" => format!("a session is running in {path}; stop it first"),
        "preparing" => format!("{path} is still being set up; try again once it is ready"),
        "locked" => {
            let why = match lock {
                guard::LockState::Foreign(r) if !r.is_empty() => format!(" ({r})"),
                _ => String::new(),
            };
            format!("{path} is locked{why}; run git worktree unlock on it first if it should go")
        }
        _ => format!("{path} is not a worktree git lists for {repo}; it was left in place"),
    }
}

/// A leftover worktree of [ws]'s repo [repo] at [path] that a delete would
/// take now: the workspace's spelling of the repo, git's entry for it and
/// the thread record holding it, if any. Refused, with the delete's reason,
/// for a repo not on the workspace, a path git does not list (a stray
/// included), a missing folder, and whatever [kept] keeps.
pub(crate) fn leftover(data_root: &Path, ws: &Path, repo: &str, path: &str, in_use: &InUse) -> Result<(String, Listed, Option<Value>), WriteError> {
    let refuse = |why: String| Err((ERROR_WORKTREE_REFUSED, why));
    let Some(repo) = crate::workspaces::folders(data_root, ws).into_iter().find(|f| real_folder(f) == real_folder(repo)) else {
        return refuse(format!("{repo} is not a repo of this workspace"));
    };
    let mut entries = worktree_entries(&repo);
    let want = real_folder(path);
    let Some(at) = entries.iter().position(|e| real_folder(&e.path) == want) else {
        return refuse(format!("{path} is not a worktree git lists for {repo}"));
    };
    let entry = entries.swap_remove(at);
    if entry.prunable || !Path::new(&entry.path).exists() {
        return refuse(format!("{path} is gone from disk"));
    }
    let records = threads::read_threads(ws).map_err(|e| (crate::wire::ERROR_THREADS_UNREADABLE, e))?;
    let thread = holder(&records, &entry.path).cloned();
    let lock = if at == 0 { guard::LockState::Unlocked } else { guard::lock_state(&repo, &entry.path, entry.locked) };
    let linked = || at != 0 && is_linked_worktree_of(&repo, &entry.path);
    if let Some(code) = kept(&entry, at == 0, thread.as_ref(), in_use, &lock, linked) {
        return refuse(refusal(code, path, &repo, &lock));
    }
    Ok((repo, entry, thread))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_lands_on_the_trunk_merged_or_squashed_or_in_a_tag_but_a_bare_branch_never_does() {
        let repo = std::env::temp_dir().join(format!("cs-landed-in-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        let sh = |args: &[&str]| {
            let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).current_dir(&repo).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        let commit = |file: &str| {
            fs::write(repo.join(file), file).unwrap();
            sh(&["add", "."]);
            sh(&["commit", "-q", "-m", file]);
        };
        let r = repo.to_str().unwrap();
        sh(&["init", "-q", "-b", "main"]);
        commit("first");

        // Cut and never committed to, then caught up with main: nothing of its own.
        sh(&["branch", "bare"]);
        commit("second");
        sh(&["checkout", "-q", "bare"]);
        sh(&["merge", "-q", "--ff-only", "main"]);
        sh(&["checkout", "-q", "main"]);
        assert_eq!(landed_in(r, "bare", "main"), None, "a branch only fast-forwarded has no work to land");

        // Work merged in.
        sh(&["checkout", "-q", "-b", "merged"]);
        commit("merged.txt");
        assert_eq!(landed_in(r, "merged", "main"), None, "not on main yet");
        sh(&["checkout", "-q", "main"]);
        sh(&["merge", "-q", "--no-ff", "-m", "merge", "merged"]);
        assert_eq!(landed_in(r, "merged", "refs/heads/main").as_deref(), Some("main"));
        let merge = landing(r, "merged", "main").unwrap();
        assert_eq!(merge["subject"], "merge", "the merge commit brought it in: {merge}");
        assert_eq!(merge["tags"], json!([]));
        sh(&["tag", "v1.0.0"]);
        assert_eq!(landing(r, "merged", "main").unwrap()["tags"], json!(["v1.0.0"]), "a release tag over the merge");

        // Work squashed in: a new commit, the same change.
        sh(&["checkout", "-q", "-b", "squashed"]);
        commit("a.txt");
        commit("b.txt");
        sh(&["checkout", "-q", "main"]);
        sh(&["merge", "-q", "--squash", "squashed"]);
        sh(&["commit", "-q", "-m", "squash"]);
        commit("after.txt");
        assert_eq!(landed_in(r, "squashed", "main").as_deref(), Some("main"));
        // A squash has no merge commit: the squash commit is what brought it in, and its release tags show.
        let squash = landing(r, "squashed", "main").unwrap();
        assert_eq!(squash["subject"], "squash", "the squash commit, not a later one: {squash}");
        sh(&["tag", "v1.1.0"]);
        assert_eq!(landing(r, "squashed", "main").unwrap()["tags"], json!(["v1.1.0"]), "the release tag over the squash");

        // Work released in a tag off its own branch, never merged to main.
        sh(&["checkout", "-q", "-b", "release"]);
        commit("hotfix.txt");
        assert_eq!(landed_in(r, "release", "main"), None);
        sh(&["tag", "-a", "v1.0.1", "-m", "v1.0.1"]);
        sh(&["checkout", "-q", "main"]);
        assert_eq!(landed_in(r, "release", "main").as_deref(), Some("v1.0.1"));
        assert_eq!(landed_in_kept(r, "release", "main").as_deref(), Some("v1.0.1"));
        let released = landing_kept(r, "release", "main").unwrap();
        assert_eq!((released["subject"].as_str(), &released["tags"]), (Some("hotfix.txt"), &json!(["v1.0.1"])));

        // More work after it landed is not landed.
        sh(&["checkout", "-q", "release"]);
        commit("more.txt");
        assert_eq!(landed_in_kept(r, "release", "main"), None, "a new commit moves the key");
        let _ = fs::remove_dir_all(&repo);
    }

    #[test]
    fn only_a_thread_on_its_own_worktrees_has_a_branch_to_name() {
        let record = |extra: Value| {
            let mut r = json!({"id": "t-1", "worktrees": [
                {"branch": "thread/t-1", "provisionalBranch": true}
            ]});
            r.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            r
        };
        let unnamed = |r: Value| unnamed_branch(r.as_object().unwrap());
        assert_eq!(unnamed(record(json!({}))).as_deref(), Some("thread/t-1"));
        assert_eq!(unnamed(record(json!({"parentId": "t-0"}))), None);
        let own = record(json!({"parentId": "t-0", "ownWorktrees": true}));
        assert_eq!(unnamed(own).as_deref(), Some("thread/t-1"));
        assert_eq!(unnamed(json!({"worktrees": [{"branch": "feature/x"}]})), None);
    }

    #[test]
    fn an_agent_named_branch_is_one_kind_and_one_short_slug() {
        let named = |s: &str| agent_branch_name(s);
        assert_eq!(named("fix/thread-setup-race").as_deref(), Some("fix/thread-setup-race"));
        assert_eq!(named("Branch naming").as_deref(), Some("feature/branch-naming"));
        assert_eq!(named("bugfix/setup race").as_deref(), Some("feature/bugfix-setup-race"));
        assert_eq!(named("fix/engine/setup/race").as_deref(), Some("fix/engine-setup-race"));
        assert_eq!(named("fix").as_deref(), Some("feature/fix"));
        assert_eq!(named(" / ? "), None);
        let long = named(&format!("chore/{}", "word ".repeat(30))).unwrap();
        assert!(long.len() <= "chore/".len() + NAMED_SLUG_MAX, "{long}");
        assert!(!long.ends_with('-'), "{long}");
    }

    #[test]
    fn only_a_listed_thread_or_a_live_session_keeps_a_leftover() {
        let dir = std::env::temp_dir().join(format!("cs-kept-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.to_string_lossy().into_owned();
        let entry = Listed { path: path.clone(), branch: Some("b".into()), locked: false, prunable: false };
        let open = json!({"id": "t-1", "worktrees": [{"path": path}]});
        let archived = json!({"id": "t-1", "archivedAt": "2026-01-01T00:00:00.000", "worktrees": [{"path": path}]});
        let linked = || true;
        let idle = InUse::default();
        let cwd = InUse { cwds: vec![format!("{path}/sub")], ..InUse::default() };
        let running = InUse { threads: vec!["t-1".into()], ..InUse::default() };

        let free = guard::LockState::Unlocked;
        assert_eq!(kept(&entry, true, None, &idle, &free, linked), Some("primary"));
        assert_eq!(kept(&entry, false, Some(&open), &idle, &free, linked), Some("thread"));
        // An archived thread lets go, as a closed one (no record) does.
        assert_eq!(kept(&entry, false, Some(&archived), &idle, &free, linked), None);
        assert_eq!(kept(&entry, false, None, &idle, &free, linked), None);
        assert_eq!(kept(&entry, false, None, &cwd, &free, linked), Some("live"));
        // A running chat keeps its thread's worktree though its session sits elsewhere.
        assert_eq!(kept(&entry, false, Some(&archived), &running, &free, linked), Some("live"));
        assert_eq!(kept(&entry, false, None, &idle, &free, || false), Some("notListed"));
        // Its owner's lock keeps it; so does this engine setting it up; a lock left half way does not.
        let owners = guard::LockState::Foreign("on a USB drive".into());
        assert_eq!(kept(&entry, false, None, &idle, &owners, linked), Some("locked"));
        assert_eq!(kept(&entry, false, None, &idle, &guard::LockState::Preparing, linked), Some("preparing"));
        assert_eq!(kept(&entry, false, None, &idle, &guard::LockState::Abandoned, linked), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn what_runs_in_a_worktree_is_each_session_inside_it_and_each_chat_holding_it() {
        let running = |kind, sid: &str, cwd: &str, holds: &[&str]| Running {
            kind,
            title: sid.into(),
            session_id: sid.into(),
            thread_id: None,
            cwd: cwd.into(),
            holds: holds.iter().map(|h| h.to_string()).collect(),
        };
        let in_use = InUse {
            running: vec![
                running("run", "dev", "/wt/a/web", &[]),
                running("terminal", "elsewhere", "/wt/b", &[]),
                // A thread's chat runs in its thread folder; a sub-thread's holds its parent's worktrees too.
                running("agent", "chat", "/threads/t-1", &["t-1"]),
                running("agent", "sub", "/threads/t-2", &["t-2", "t-1"]),
                running("agent", "other", "/threads/t-3", &["t-3"]),
            ],
            ..InUse::default()
        };
        let held = json!({"id": "t-1"});
        let ids = |list: Vec<Running>| list.into_iter().map(|r| r.session_id).collect::<Vec<_>>();
        assert_eq!(ids(in_use.running_in("/wt/a", Some(&held))), vec!["dev", "chat", "sub"]);
        assert_eq!(ids(in_use.running_in("/wt/a", None)), vec!["dev"]);
        assert!(in_use.running_in("/wt/c", None).is_empty());
    }

    #[test]
    fn a_marked_folder_git_does_not_list_is_a_stray() {
        let base = std::env::temp_dir().join(format!("cs-stray-{}", std::process::id()));
        let root = base.join("wt");
        let data = base.join("data");
        let repo = base.join("repo");
        for d in [&root, &data, &repo] {
            fs::create_dir_all(d).unwrap();
        }
        fs::write(data.join("settings.json"), json!({"worktreesRoot": root.to_string_lossy()}).to_string()).unwrap();
        let repo_path = repo.to_string_lossy().into_owned();
        let mark = |leaf: &str, repo: &str| {
            let dir = root.join(leaf);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join(MARKER_FILE), json!({"repo": repo, "branch": "feature/x", "threadId": "t-9"}).to_string()).unwrap();
            real_folder(&dir.to_string_lossy())
        };
        let stray = mark("cs-1", &repo_path);
        let listed = mark("cs-2", &repo_path);
        mark("other-1", "/somewhere/else");
        fs::create_dir_all(root.join("cs-3.deleting-1")).unwrap();
        // A repo of its own is never a stray, marker or not.
        mark("cs-4", &repo_path);
        fs::create_dir_all(root.join("cs-4/.git")).unwrap();

        let found = stray_folders(&data, &[repo_path.clone()], &[listed]);
        let paths: Vec<String> = found.iter().map(|s| real_folder(&s.path)).collect();
        assert_eq!(paths, vec![stray.clone()]);

        let open = json!({"id": "t-9", "worktrees": [{"path": stray}]});
        let row = stray_row(&found[0], &[open], &InUse::default());
        assert_eq!(row["stray"], true);
        assert_eq!(row["branch"], "feature/x");
        assert_eq!(row["kept"], "thread");
        let row = stray_row(&found[0], &[], &InUse::default());
        assert!(row.get("kept").is_none());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_branch_has_landed_once_its_own_commits_are_on_the_trunk_or_origins() {
        use std::process::Command;
        let repo = std::env::temp_dir().join(format!("cs-landed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&repo);
        fs::create_dir_all(&repo).unwrap();
        let sh = |args: &[&str]| {
            let out = Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t"]).args(args).current_dir(&repo).output().unwrap();
            assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        };
        let commit = |file: &str, text: &str| {
            fs::write(repo.join(file), text).unwrap();
            sh(&["add", "."]);
            sh(&["commit", "-q", "-m", file]);
        };
        sh(&["init", "-q", "-b", "main"]);
        commit("base.txt", "base");
        // Cut but never committed to: nothing of its own has landed.
        sh(&["branch", "fresh"]);
        // Fast-forwarded into main.
        sh(&["checkout", "-q", "-b", "ff"]);
        commit("ff.txt", "ff");
        sh(&["checkout", "-q", "main"]);
        sh(&["merge", "-q", "--ff-only", "ff"]);
        // Squashed into main, so none of its commits are main's.
        sh(&["checkout", "-q", "-b", "squashed"]);
        commit("s1.txt", "one");
        commit("s2.txt", "two");
        sh(&["checkout", "-q", "main"]);
        commit("other.txt", "main moved on");
        sh(&["merge", "-q", "--squash", "squashed"]);
        sh(&["commit", "-q", "-m", "squash"]);
        // Still open.
        sh(&["checkout", "-q", "-b", "open"]);
        commit("open.txt", "open");
        // Merged on origin only (as last fetched), not into the local main.
        sh(&["checkout", "-q", "-b", "remote", "main"]);
        commit("remote.txt", "remote");
        sh(&["checkout", "-q", "main"]);
        sh(&["update-ref", "refs/remotes/origin/main", "remote"]);

        let dir = repo.to_string_lossy().into_owned();
        let landed = |b: &str| landed(&dir, b, "main");
        assert!(landed("ff"));
        assert!(landed("squashed"));
        assert!(landed("remote"));
        assert!(!landed("fresh"));
        assert!(!landed("open"));
        assert!(!landed("main"));
        assert!(!landed("gone"));
        let _ = fs::remove_dir_all(&repo);
    }
}
