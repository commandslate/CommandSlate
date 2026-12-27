// Ship (ship1): what Source Control's ship button offers for a checkout and
// the steps it runs. GitHub through `gh` and GitLab
// through `glab`; another host has no pull request here yet.
//
// Nothing is forced: a push is `link_thread_writes::push`, a merge is
// `--no-edit` and aborted on a conflict, and a request is only opened after
// the host says none is open.

use std::io::Read;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::link_thread_writes::{count, git, plan_local_merge, plan_push, push, PushGuard, PushOutcome, PushPlan, Run};
use crate::worktrees::default_branch;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Host {
    GitHub,
    GitLab,
}

impl Host {
    pub(crate) fn cli(self) -> &'static str {
        match self {
            Host::GitHub => "gh",
            Host::GitLab => "glab",
        }
    }

    pub(crate) fn wire(self) -> &'static str {
        match self {
            Host::GitHub => "github",
            Host::GitLab => "gitlab",
        }
    }

    fn default_host(self) -> &'static str {
        match self {
            Host::GitHub => "github.com",
            Host::GitLab => "gitlab.com",
        }
    }

    /// `loginCommand`: the sign-in the operator runs in a terminal.
    fn login_command(self, host_name: &str) -> String {
        let named = if host_name.is_empty() { self.default_host() } else { host_name };
        match self {
            Host::GitHub => format!("gh auth login --hostname {named} --web --git-protocol https"),
            Host::GitLab => format!("glab auth login --hostname {named}"),
        }
    }

    fn list_args(self, branch: &str) -> Vec<String> {
        let args: &[&str] = match self {
            Host::GitHub => {
                &["pr", "list", "--head", branch, "--state", "all", "--json", "url,state,isDraft,title,number,mergedAt,headRefOid,baseRefName"]
            }
            Host::GitLab => &["mr", "list", "--source-branch", branch, "--all", "-F", "json"],
        };
        args.iter().map(|a| a.to_string()).collect()
    }

    fn open_args(self, branch: &str, target: &str) -> Vec<String> {
        let args: &[&str] = match self {
            Host::GitHub => &["pr", "list", "--head", branch, "--base", target, "--state", "open", "--json", "url"],
            Host::GitLab => &["mr", "list", "--source-branch", branch, "--target-branch", target, "-F", "json"],
        };
        args.iter().map(|a| a.to_string()).collect()
    }

    fn create_args(self, branch: &str, target: &str, title: &str, body: &str, draft: bool) -> Vec<String> {
        let mut args: Vec<&str> = match self {
            Host::GitHub => vec!["pr", "create", "--head", branch, "--base", target, "--title", title, "--body", body],
            Host::GitLab => vec!["mr", "create", "--source-branch", branch, "--target-branch", target, "--title", title, "--description", body],
        };
        if draft {
            args.push("--draft");
        }
        // Never a prompt: nobody is at this process's terminal.
        if self == Host::GitLab {
            args.push("--yes");
        }
        args.iter().map(|a| a.to_string()).collect()
    }
}

/// The bare host of a remote URL, SSH or HTTPS.
fn remote_host_name(url: &str) -> String {
    let mut host = url.to_string();
    if let Some(at) = url.find("://") {
        host = url[at + 3..].to_string();
        if let Some(at) = host.find('@') {
            host = host[at + 1..].to_string();
        }
        if let Some(slash) = host.find('/') {
            host.truncate(slash);
        }
    } else if let (Some(at), true) = (url.find('@'), url.contains(':')) {
        if let Some(colon) = url[at..].find(':') {
            host = url[at + 1..at + colon].to_string();
        }
    }
    // A port is not part of the name either CLI signs in to.
    if let Some(port) = host.rfind(':') {
        if port > 0 && host[port + 1..].parse::<u32>().is_ok() {
            host.truncate(port);
        }
    }
    host
}

pub(crate) fn host_of(url: &str) -> Option<Host> {
    let lower = remote_host_name(url).to_lowercase();
    if lower.contains("github") {
        Some(Host::GitHub)
    } else if lower.contains("gitlab") {
        Some(Host::GitLab)
    } else {
        None
    }
}

/// Whether [dir]'s origin is a GitLab, whose merge request template is looked for first.
pub(crate) fn origin_is_gitlab(dir: &str) -> bool {
    let origin = git(dir, &["remote", "get-url", "origin"]);
    origin.ok() && host_of(origin.out()) == Some(Host::GitLab)
}

/// The host CLI where a shell would find it, or where its installer puts it.
pub(crate) fn cli_path(name: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) { vec![format!("{name}.exe"), format!("{name}.cmd")] } else { vec![name.to_string()] };
    crate::providers::search_dirs().iter().flat_map(|dir| names.iter().map(move |n| dir.join(n))).find(|p| p.is_file())
}

/// How long a host read (sign-in status, open requests) may take: a CLI
/// whose token check hangs must not hold the ship plan past the client's wait.
const CHECK_LIMIT: Duration = Duration::from_secs(8);
/// Opening a request posts to the host, so it is given longer.
const OPEN_LIMIT: Duration = Duration::from_secs(60);

/// What running the host CLI came to.
pub(crate) enum Cli {
    /// Not installed, or it would not start.
    Missing,
    /// Killed at its limit.
    TimedOut,
    Ran(Run),
}

/// `<cli> <args>` in [dir], killed after [limit].
pub(crate) fn cli(dir: &str, name: &str, args: &[String], limit: Duration) -> Cli {
    cli_given(dir, name, args, None, limit)
}

/// [cli] with [input] on its stdin.
pub(crate) fn cli_given(dir: &str, name: &str, args: &[String], input: Option<&str>, limit: Duration) -> Cli {
    let Some(exe) = cli_path(name) else { return Cli::Missing };
    let child = Command::new(exe)
        .args(args)
        .current_dir(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .stdin(if input.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let Ok(mut child) = child else { return Cli::Missing };
    // Written beside the reads: a CLI that answers before it has read it all would block both.
    if let (Some(text), Some(mut pipe)) = (input.map(String::from), child.stdin.take()) {
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = pipe.write_all(text.as_bytes());
        });
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            String::from_utf8_lossy(&bytes).into_owned()
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) if started.elapsed() >= limit => {
                let _ = child.kill();
                let _ = child.wait();
                // A grandchild can hold the pipes open, so the readers are left behind.
                return Cli::TimedOut;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => break -1,
        }
    };
    Cli::Ran(Run { code, stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default() })
}

/// [cli] for a reader that takes a stopped run as a failed one: None when the
/// CLI is missing, a failed run naming the limit when it timed out.
pub(crate) fn cli_run(dir: &str, name: &str, args: &[String], limit: Duration) -> Option<Run> {
    match cli(dir, name, args, limit) {
        Cli::Missing => None,
        Cli::TimedOut => Some(Run { code: -1, stdout: String::new(), stderr: timed_out(name, limit) }),
        Cli::Ran(run) => Some(run),
    }
}

fn timed_out(name: &str, limit: Duration) -> String {
    format!("{name} did not answer within {} s.", limit.as_secs())
}

fn last_line(text: &str) -> String {
    text.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default().to_string()
}

fn lines(text: &str) -> Vec<String> {
    text.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

pub(crate) fn ref_exists(dir: &str, name: &str) -> bool {
    let run = git(dir, &["rev-parse", "--verify", "--quiet", name]);
    run.ok() && !run.out().is_empty()
}

/// `merge-tree --write-tree`: how many files a merge of [branch] into [base]
/// would conflict in. A probe that did not run counts as a conflict.
fn conflict_files(dir: &str, base: &str, branch: &str) -> usize {
    let tree = git(dir, &["merge-tree", "--write-tree", "--name-only", "--no-messages", base, branch]);
    if tree.ok() {
        return 0;
    }
    lines(&tree.stdout).len().saturating_sub(1).max(1)
}

/// One merge request as the host's CLI lists it, in gh's or glab's names.
pub(crate) struct Request {
    pub(crate) url: String,
    title: String,
    pub(crate) number: Option<i64>,
    pub(crate) open: bool,
    pub(crate) merged: bool,
    draft: bool,
    pub(crate) head: String,
    pub(crate) target: Option<String>,
}

impl Request {
    pub(crate) fn from_json(mr: &Value) -> Request {
        let text = |keys: &[&str]| keys.iter().find_map(|k| mr.get(*k).and_then(Value::as_str)).unwrap_or_default().to_string();
        let state = text(&["state"]).to_lowercase();
        let merged = mr.get("mergedAt").is_some_and(|v| !v.is_null()) || state == "merged";
        Request {
            url: text(&["web_url", "url"]),
            title: text(&["title"]),
            number: ["number", "iid"].iter().find_map(|k| mr.get(*k).and_then(Value::as_i64)),
            open: !merged && (state == "open" || state == "opened"),
            merged,
            draft: mr.get("isDraft") == Some(&json!(true)) || mr.get("draft") == Some(&json!(true)),
            head: text(&["headRefOid", "sha"]),
            target: Some(text(&["baseRefName", "target_branch"])).filter(|t| !t.is_empty()),
        }
    }

    /// One source branch can hold a request per target; an unknown target counts as any.
    fn targets(&self, into: &str) -> bool {
        self.target.as_deref().is_none_or(|t| t == into)
    }

    pub(crate) fn at_head(&self, sha: &str) -> bool {
        if self.head.is_empty() || sha.is_empty() {
            return false;
        }
        if self.head.len() >= 7 && self.head.len() < sha.len() {
            sha.starts_with(&self.head)
        } else {
            self.head == sha
        }
    }

    fn to_json(&self) -> Value {
        json!({"url": self.url, "title": self.title, "number": self.number, "open": self.open, "merged": self.merged, "draft": self.draft})
    }
}

enum Pr {
    Hidden,
    NeedsSetup { problem: &'static str, detail: String },
    View(Request),
    Disabled { block: &'static str, count: usize, detail: String },
    Create { push: bool },
}

struct Assessed {
    pr: Pr,
    host: Option<Host>,
    host_name: String,
    commits: Vec<String>,
    base: String,
}

/// What the pull request action is for [branch] into
/// [into]. The checks that hide it run first, so an empty branch never
/// touches the network.
fn assess(dir: &str, branch: &str, into: &str, default: &str) -> Assessed {
    let origin = git(dir, &["remote", "get-url", "origin"]);
    let url = if origin.ok() { origin.out().to_string() } else { String::new() };
    let host = host_of(&url);
    let host_name = remote_host_name(&url);
    let shaped = |pr, commits: Vec<String>, base: &str| Assessed { pr, host, host_name: host_name.clone(), commits, base: base.to_string() };
    let hidden = || shaped(Pr::Hidden, Vec::new(), into);
    let Some(host) = host else { return hidden() };
    if branch == default || branch == into {
        return hidden();
    }
    // Measured against the remote's copy when there is one, as the host compares.
    let remote_base = format!("origin/{into}");
    let base = if ref_exists(dir, &remote_base) { remote_base.as_str() } else { into };
    if count(dir, &format!("{base}..{branch}")) == 0 {
        return hidden();
    }

    let name = host.cli();
    if cli_path(name).is_none() {
        return shaped(Pr::NeedsSetup { problem: "missing", detail: String::new() }, Vec::new(), base);
    }
    let mut auth = vec!["auth".to_string(), "status".to_string()];
    if !host_name.is_empty() {
        auth.extend(["--hostname".to_string(), host_name.clone()]);
    }
    let failed = |detail: String| shaped(Pr::Disabled { block: "checkFailed", count: 0, detail }, Vec::new(), base);
    match cli(dir, name, &auth, CHECK_LIMIT) {
        Cli::Ran(run) if run.ok() => {}
        Cli::Ran(run) => {
            let detail = last_line(&format!("{}\n{}", run.stderr, run.stdout));
            return shaped(Pr::NeedsSetup { problem: "signedOut", detail }, Vec::new(), base);
        }
        // A hung sign-in check says nothing about the sign-in: the check failed.
        Cli::TimedOut => return failed(timed_out(name, CHECK_LIMIT)),
        Cli::Missing => return shaped(Pr::NeedsSetup { problem: "missing", detail: String::new() }, Vec::new(), base),
    }

    let listing = match cli(dir, name, &host.list_args(branch), CHECK_LIMIT) {
        Cli::Ran(run) => run,
        Cli::TimedOut => return failed(timed_out(name, CHECK_LIMIT)),
        Cli::Missing => return failed(format!("{name} could not run")),
    };
    if !listing.ok() {
        return failed(last_line(&listing.stderr));
    }
    let listed: Vec<Request> = serde_json::from_str::<Value>(&listing.stdout)
        .ok()
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .map(Request::from_json)
        .filter(|mr| mr.targets(into))
        .collect();
    let head = git(dir, &["rev-parse", branch]);
    let head = if head.ok() { head.out().to_string() } else { String::new() };
    // An open one, or one landed or closed at exactly this head: nothing new to propose.
    let standing = listed.iter().position(|mr| mr.open).or_else(|| listed.iter().position(|mr| mr.at_head(&head)));
    if let Some(at) = standing {
        let mr = listed.into_iter().nth(at).unwrap();
        return shaped(Pr::View(mr), Vec::new(), base);
    }

    let log = git(dir, &["log", "--format=%h %s", "--max-count=50", &format!("{base}..{branch}")]);
    let commits = if log.ok() { lines(&log.stdout) } else { Vec::new() };
    let block = |block, count| shaped(Pr::Disabled { block, count, detail: String::new() }, commits.clone(), base);
    let status = git(dir, &["status", "--porcelain"]);
    if status.ok() && !status.out().is_empty() {
        return block("dirtyTree", 0);
    }
    let plan = plan_push(dir, branch, None);
    match &plan.refused {
        Some((PushGuard::NonFastForward, _)) => return block("behindUpstream", 0),
        Some((PushGuard::Other, why)) if why.contains("remotes (") => return block("ambiguousRemote", 0),
        Some((PushGuard::Other, _)) => return hidden(),
        _ => {}
    }
    if !ref_exists(dir, &format!("origin/{into}")) {
        return block("targetNotOnRemote", 0);
    }
    let conflicts = conflict_files(dir, base, branch);
    if conflicts > 0 {
        return block("conflicts", conflicts);
    }
    shaped(Pr::Create { push: plan.refused.is_none() }, commits, base)
}

/// `feature/abc-12-create-pr` reads `ABC-12: Create pr`.
fn humanise(branch: &str) -> String {
    let mut name = branch.rsplit('/').next().unwrap_or(branch).to_string();
    let mut ticket = None;
    let letters = name.chars().take_while(|c| c.is_ascii_alphanumeric()).count();
    if letters > 0 && name.starts_with(|c: char| c.is_ascii_alphabetic()) && name[letters..].starts_with('-') {
        let digits = name[letters + 1..].chars().take_while(char::is_ascii_digit).count();
        if digits > 0 {
            let end = letters + 1 + digits;
            ticket = Some(name[..end].to_uppercase());
            name = name[end..].trim_start_matches(['-', '_']).to_string();
        }
    }
    let spaced: Vec<&str> = name.split(['-', '_']).filter(|p| !p.is_empty()).collect();
    let mut words = spaced.join(" ");
    if let Some(first) = words.chars().next() {
        words = first.to_uppercase().collect::<String>() + &words[first.len_utf8()..];
    }
    match (ticket, words.is_empty()) {
        (None, true) => branch.to_string(),
        (None, false) => words,
        (Some(ticket), true) => ticket,
        (Some(ticket), false) => format!("{ticket}: {words}"),
    }
}

/// One commit gives its own message; several give
/// the readable branch name and a commit list.
fn default_text(dir: &str, base: &str, branch: &str) -> (String, String) {
    let log = git(dir, &["log", "--reverse", "--max-count=50", "--format=%B%x00", &format!("{base}..{branch}")]);
    let messages: Vec<&str> = if log.ok() { log.stdout.split('\0').map(str::trim).filter(|m| !m.is_empty()).collect() } else { Vec::new() };
    if let [only] = messages[..] {
        let mut parts = only.splitn(2, '\n');
        let title = parts.next().unwrap_or_default().trim().to_string();
        return (title, parts.next().unwrap_or_default().trim().to_string());
    }
    let body: Vec<String> =
        messages.iter().filter_map(|m| m.lines().next()).map(str::trim).filter(|s| !s.is_empty()).map(|s| format!("- {s}")).collect();
    (humanise(branch), body.join("\n"))
}

fn item(kind: &str) -> Value {
    json!({"kind": kind, "enabled": true})
}

fn blocked(kind: &str, reason: &str) -> Value {
    json!({"kind": kind, "enabled": false, "reason": {"kind": reason}})
}

fn blocked_with(kind: &str, reason: &str, count: usize, detail: &str) -> Value {
    let mut why = Map::new();
    why.insert("kind".into(), json!(reason));
    if count > 0 {
        why.insert("count".into(), json!(count));
    }
    if !detail.is_empty() {
        why.insert("detail".into(), json!(detail));
    }
    json!({"kind": kind, "enabled": false, "reason": why})
}

fn enabled(item: &Value) -> bool {
    item["enabled"] == json!(true)
}

/// The facts a plan is ordered from, read once.
struct Facts {
    branch: String,
    target: String,
    dirty: usize,
    remotes: Vec<String>,
    upstream: Option<String>,
    ahead: i64,
    behind: i64,
    push: PushPlan,
    ahead_of_target: i64,
    merge_refused: Option<(bool, String)>,
    merge_dir: String,
    conflicts: usize,
    target_push: Option<(PushGuard, String)>,
    assessed: Option<Assessed>,
    /// Whether the host was asked; a local-only plan leaves it unasked.
    host_checked: bool,
}

/// [host] asks the host CLI about a pull request; without it every fact is
/// read from local git and nothing touches the network.
fn facts(dir: &str, target: Option<&str>, host: bool) -> Option<Facts> {
    let head = git(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    let branch = if head.ok() { head.out().to_string() } else { String::new() };
    let default = default_branch(dir);
    let into = target.filter(|t| !t.is_empty()).unwrap_or(&default).to_string();
    let status = git(dir, &["status", "--porcelain"]);
    let dirty = if status.ok() { lines(&status.stdout).len() } else { 0 };
    let remotes = lines(&git(dir, &["remote"]).stdout);
    if branch.is_empty() {
        return None;
    }
    let push = plan_push(dir, &branch, None);
    let upstream = push.upstream.as_ref().map(|(r, b)| format!("{r}/{b}"));
    let (mut ahead, mut behind) = (push.ahead, 0);
    if let Some(up) = &upstream {
        ahead = count(dir, &format!("{up}..{branch}"));
        behind = count(dir, &format!("{branch}..{up}"));
    }
    let mut out = Facts {
        branch: branch.clone(),
        target: into.clone(),
        dirty,
        remotes,
        upstream,
        ahead,
        behind,
        push,
        ahead_of_target: 0,
        merge_refused: None,
        merge_dir: String::new(),
        conflicts: 0,
        target_push: None,
        assessed: None,
        host_checked: host,
    };
    if branch != into {
        out.ahead_of_target = count(dir, &format!("{into}..{branch}"));
        let merge = plan_local_merge(dir, &branch, &into);
        if merge.refused.is_none() {
            // The dry run against the local target, where Push to main merges.
            out.conflicts = conflict_files(dir, &into, &branch);
            let target_push = plan_push(&merge.merge_dir, &into, None);
            // Nothing to push is fine: the target is ahead once the merge lands.
            out.target_push = target_push.refused.filter(|(guard, _)| *guard != PushGuard::NothingToPush);
        }
        out.merge_dir = merge.merge_dir;
        out.merge_refused = merge.refused;
        if host && !out.remotes.is_empty() {
            out.assessed = Some(assess(dir, &branch, &into, &default));
        }
    }
    Some(out)
}

fn pr_item(f: &Facts) -> Value {
    let no = |why: &str| blocked("openPr", why);
    if f.branch == f.target {
        return no("onDefaultBranch");
    }
    if f.remotes.is_empty() {
        return no("noRemote");
    }
    if !f.host_checked {
        return no("hostUnchecked");
    }
    let Some(assessed) = f.assessed.as_ref().filter(|a| a.host.is_some()) else { return no("noHost") };
    match &assessed.pr {
        // An existing request is shown from any state, dirty tree included.
        Pr::View(_) => item("viewPr"),
        Pr::Hidden => no("nothingToShip"),
        _ if f.dirty > 0 => no("uncommitted"),
        Pr::NeedsSetup { .. } => json!({"kind": "openPr", "enabled": true, "setup": true}),
        Pr::Create { .. } => item("openPr"),
        Pr::Disabled { block, count, detail } => {
            let why = match *block {
                "dirtyTree" => "uncommitted",
                "checkFailed" => "prCheckFailed",
                other => other,
            };
            blocked_with("openPr", why, *count, detail)
        }
    }
}

fn push_to_main_item(f: &Facts) -> Value {
    let no = |why: &str| blocked("pushToMain", why);
    if f.branch == f.target {
        return no("onDefaultBranch");
    }
    if f.dirty > 0 {
        return no("uncommitted");
    }
    if f.ahead_of_target == 0 {
        return no("nothingToShip");
    }
    if let Some((nothing, why)) = &f.merge_refused {
        return if *nothing { no("nothingToShip") } else { blocked_with("pushToMain", "mergeGuard", 0, why) };
    }
    if f.conflicts > 0 {
        return blocked_with("pushToMain", "conflicts", f.conflicts, "");
    }
    if f.remotes.is_empty() {
        return no("noRemote");
    }
    match &f.target_push {
        None => item("pushToMain"),
        Some((PushGuard::NonFastForward, _)) => no("targetBehindUpstream"),
        Some((_, why)) if why.contains("remotes (") => no("ambiguousRemote"),
        Some((_, why)) => blocked_with("pushToMain", "mergeGuard", 0, why),
    }
}

fn push_item(f: &Facts) -> Value {
    match &f.push.refused {
        None => item("push"),
        Some((PushGuard::NonFastForward, _)) => blocked("push", "behindUpstream"),
        Some((PushGuard::NothingToPush, _)) => blocked("push", "nothingToPush"),
        Some((PushGuard::Other, _)) if f.remotes.is_empty() => blocked("push", "noRemote"),
        Some((PushGuard::Other, why)) if why.contains("remotes (") => blocked("push", "ambiguousRemote"),
        Some((PushGuard::Other, why)) => blocked_with("push", "mergeGuard", 0, why),
    }
}

fn merge_item(f: &Facts) -> Value {
    if f.branch == f.target {
        return blocked("mergeLocal", "onDefaultBranch");
    }
    match &f.merge_refused {
        Some((true, _)) => blocked("mergeLocal", "nothingToShip"),
        None if f.ahead_of_target == 0 => blocked("mergeLocal", "nothingToShip"),
        Some((false, why)) => blocked_with("mergeLocal", "mergeGuard", 0, why),
        None if f.conflicts > 0 => blocked_with("mergeLocal", "conflicts", f.conflicts, ""),
        None => item("mergeLocal"),
    }
}

/// What the commit box holds, which only the client knows.
pub struct CommitFacts {
    pub staged: bool,
    pub has_message: bool,
}

fn commit_reason(c: &CommitFacts) -> Option<&'static str> {
    if !c.staged {
        Some("nothingStaged")
    } else if !c.has_message {
        Some("noCommitMessage")
    } else {
        None
    }
}

fn commit_item(kind: &str, c: &CommitFacts) -> Value {
    commit_reason(c).map_or_else(|| item(kind), |why| blocked(kind, why))
}

/// Off the target, with a remote on a host that takes pull requests.
fn leads_with_pr(f: &Facts) -> bool {
    f.branch != f.target && !f.remotes.is_empty() && f.assessed.as_ref().is_some_and(|a| a.host.is_some())
}

/// A feature branch on a known host leads with its pull request
/// (the agents write the commits); otherwise the next step, the pull request
/// then Push to main.
fn primary(f: &Facts, commit: Option<&CommitFacts>, pr: &Value, to_main: &Value, push: &Value, merge: &Value) -> Value {
    let up_to_date = || blocked("upToDate", "upToDate");
    // With nothing to ship it falls through to Push or "Up to date".
    if commit.is_none() && leads_with_pr(f) && pr["reason"]["kind"] != json!("nothingToShip") {
        return pr.clone();
    }
    if f.dirty > 0 {
        return match commit {
            Some(c) => commit_item("commit", c),
            None => blocked("commitFirst", "uncommitted"),
        };
    }
    if f.behind > 0 {
        return item("pull");
    }
    if f.branch == f.target {
        let nothing = matches!(f.push.refused, Some((PushGuard::NothingToPush, _)));
        return if !enabled(push) && nothing { up_to_date() } else { push.clone() };
    }
    if pr["kind"] == json!("viewPr") {
        return if enabled(push) { push.clone() } else { pr.clone() };
    }
    // Nothing the target lacks and no request: done, unless unpushed commits remain.
    if f.ahead_of_target == 0 && !enabled(pr) {
        return if enabled(push) && f.ahead > 0 { push.clone() } else { up_to_date() };
    }
    [pr, to_main, push, merge].into_iter().find(|i| enabled(i)).unwrap_or(pr).clone()
}

/// The ship plan for [dir]: the body of a `shipPlan` reply. Without [host]
/// it is local git only, so a diff and a local merge never wait on the
/// network; the pull request step then says the host is unchecked.
pub fn plan(dir: &str, target: Option<&str>, commit: Option<CommitFacts>, host: bool) -> Map<String, Value> {
    let mut out = Map::new();
    let check = item("checkAgain");
    let Some(f) = facts(dir, target, host) else {
        out.insert("primary".into(), blocked("unavailable", "noBranch"));
        out.insert("menu".into(), json!([check]));
        return out;
    };
    let (pr, to_main, push, merge) = (pr_item(&f), push_to_main_item(&f), push_item(&f), merge_item(&f));
    let mut menu = Vec::new();
    if let Some(c) = commit.as_ref().filter(|_| f.dirty > 0) {
        let mut both = commit_item("commitAndPush", c);
        if enabled(&both) && f.remotes.is_empty() {
            both = blocked("commitAndPush", "noRemote");
        }
        menu.push(both);
    }
    // The PR leads a feature branch even when it is behind, so Pull is here.
    if f.behind > 0 {
        menu.push(item("pull"));
    }
    menu.push(pr.clone());
    menu.extend([to_main.clone(), push.clone(), merge.clone(), check]);
    out.insert("primary".into(), primary(&f, commit.as_ref(), &pr, &to_main, &push, &merge));
    out.insert("menu".into(), json!(menu));
    out.insert("branch".into(), json!(f.branch));
    out.insert("target".into(), json!(f.target));
    out.insert("dirty".into(), json!(f.dirty));
    out.insert("ahead".into(), json!(f.ahead));
    out.insert("behind".into(), json!(f.behind));
    out.insert("aheadOfTarget".into(), json!(f.ahead_of_target));
    out.insert("hostChecked".into(), json!(f.host_checked));
    if let Some(up) = &f.upstream {
        out.insert("upstream".into(), json!(up));
    }
    if let Some(assessed) = &f.assessed {
        if let Some(host) = assessed.host {
            out.insert("host".into(), json!(host.wire()));
        }
        match &assessed.pr {
            Pr::View(mr) => {
                out.insert("request".into(), mr.to_json());
            }
            Pr::NeedsSetup { problem, detail } => {
                let host = assessed.host.unwrap_or(Host::GitHub);
                out.insert(
                    "setup".into(),
                    json!({"problem": problem, "cli": host.cli(), "detail": detail, "loginCommand": host.login_command(&assessed.host_name)}),
                );
            }
            Pr::Create { push } => {
                let (title, body) = default_text(dir, &assessed.base, &f.branch);
                out.insert("draft".into(), json!({"title": title, "body": body, "commits": assessed.commits, "pushes": push}));
            }
            _ => {}
        }
    }
    out
}

/// What a ship step answered.
pub struct Shipped {
    pub ok: bool,
    pub message: String,
    pub url: Option<String>,
}

fn said(ok: bool, message: impl Into<String>) -> Shipped {
    Shipped { ok, message: message.into(), url: None }
}

fn pushed(dir: &str, branch: &str) -> Shipped {
    let done = push(dir, branch);
    said(matches!(done.outcome, PushOutcome::Pushed | PushOutcome::NothingToPush), done.message)
}

/// [branch] into [target] where the plan says, never
/// forced; a conflict is rolled back.
fn merge_local(dir: &str, branch: &str, target: &str) -> (Shipped, String) {
    let plan = plan_local_merge(dir, branch, target);
    if let Some((_, why)) = plan.refused {
        return (said(false, why), plan.merge_dir);
    }
    let at = plan.merge_dir.clone();
    let done = |n: i64| format!("Merged {n} commit(s) from \"{branch}\" into \"{target}\".");
    if plan.checked_out {
        let merge = git(&at, &["merge", "--no-edit", branch]);
        if merge.ok() {
            return (said(true, done(plan.commits)), at);
        }
        let conflicts = lines(&git(&at, &["diff", "--name-only", "--diff-filter=U"]).stdout);
        if conflicts.is_empty() {
            return (said(false, format!("git merge failed in {at}: {}", merge.error())), at);
        }
        let abort = git(&at, &["merge", "--abort"]);
        let message = if abort.ok() {
            format!(
                "Merging \"{branch}\" into \"{target}\" conflicted in {} file(s) and was rolled back - nothing was merged.\n\n{}",
                conflicts.len(),
                conflicts.join("\n")
            )
        } else {
            format!("Merging \"{branch}\" into \"{target}\" conflicted and rolling it back FAILED ({}). Finish or abort it in {at}.", abort.error())
        };
        return (said(false, message), at);
    }
    // No checkout holds the target: move its ref, by a merge commit when it is not a fast-forward.
    let target_ref = format!("refs/heads/{target}");
    let old = git(&at, &["rev-parse", "--verify", "--quiet", &target_ref]);
    let tip = git(&at, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{branch}")]);
    if !old.ok() || !tip.ok() || old.out().is_empty() || tip.out().is_empty() {
        return (said(false, format!("git merge failed in {at}: {}", if old.ok() { tip.error() } else { old.error() })), at);
    }
    let (old, tip) = (old.out().to_string(), tip.out().to_string());
    let mut head = tip.clone();
    if !git(&at, &["merge-base", "--is-ancestor", &old, &tip]).ok() {
        let tree = git(&at, &["merge-tree", "--write-tree", "--name-only", "--no-messages", &old, &tip]);
        if tree.code == 1 {
            let conflicts: Vec<String> = lines(&tree.stdout).into_iter().skip(1).collect();
            return (
                said(
                    false,
                    format!(
                        "Merging \"{branch}\" into \"{target}\" conflicted in {} file(s) and was rolled back - nothing was merged.\n\n{}",
                        conflicts.len(),
                        conflicts.join("\n")
                    ),
                ),
                at,
            );
        }
        let tree_id = tree.out().lines().next().unwrap_or_default().trim().to_string();
        if !tree.ok() || tree_id.is_empty() {
            return (said(false, format!("git merge failed in {at}: {}", tree.error())), at);
        }
        let message = format!("Merge branch '{branch}' into {target}");
        let commit = git(&at, &["commit-tree", &tree_id, "-p", &old, "-p", &tip, "-m", &message]);
        if !commit.ok() || commit.out().is_empty() {
            return (said(false, format!("git merge failed in {at}: {}", commit.error())), at);
        }
        head = commit.out().to_string();
    }
    // The old value makes this a compare-and-swap: a ref that moved is left alone.
    let update = git(&at, &["update-ref", "-m", &format!("merge {branch}"), &target_ref, &head, &old]);
    if !update.ok() {
        return (said(false, format!("git merge failed in {at}: {}", update.error())), at);
    }
    (said(true, done(plan.commits)), at)
}

/// Assessed again, pushed when that is planned,
/// and opened only once the host says no request is open.
pub(crate) fn open_request(dir: &str, branch: &str, target: &str, m: &Map<String, Value>) -> Shipped {
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let title = text("title");
    if title.is_empty() {
        return said(false, "A pull request needs a title.");
    }
    let fresh = assess(dir, branch, target, &default_branch(dir));
    let needs_push = match fresh.pr {
        Pr::View(mr) => return Shipped { ok: true, message: "A request for this branch is already open.".into(), url: Some(mr.url) },
        Pr::Create { push } => push,
        Pr::Disabled { detail, .. } | Pr::NeedsSetup { detail, .. } => {
            return said(false, if detail.is_empty() { "The pull request cannot be opened right now; check again.".to_string() } else { detail })
        }
        Pr::Hidden => return said(false, "There is nothing to open a pull request for."),
    };
    let Some(host) = fresh.host else { return said(false, "This remote is not on GitHub or GitLab.") };
    let name = host.cli();
    // A check that fails refuses, rather than risk a second request.
    match cli(dir, name, &host.open_args(branch, target), CHECK_LIMIT) {
        Cli::Ran(run) if run.ok() => {
            let open = serde_json::from_str::<Value>(&run.stdout).ok().and_then(|v| v.as_array().and_then(|a| a.first().cloned()));
            if let Some(first) = open {
                let url = ["web_url", "url"].iter().find_map(|k| first.get(*k).and_then(Value::as_str)).unwrap_or_default();
                return Shipped { ok: true, message: "A request for this branch is already open.".into(), url: Some(url.to_string()) };
            }
        }
        Cli::Ran(run) => return said(false, format!("The check for an open request failed: {}", last_line(&run.stderr))),
        Cli::TimedOut => return said(false, format!("The check for an open request failed: {}", timed_out(name, CHECK_LIMIT))),
        Cli::Missing => return said(false, format!("{name} is not installed.")),
    }
    if needs_push {
        let done = push(dir, branch);
        if !matches!(done.outcome, PushOutcome::Pushed | PushOutcome::NothingToPush) {
            return said(false, done.message);
        }
    }
    let draft = m.get("draft").and_then(Value::as_bool).unwrap_or(false);
    let created = match cli(dir, name, &host.create_args(branch, target, &title, &text("body"), draft), OPEN_LIMIT) {
        Cli::Ran(run) => run,
        // It may have reached the host, so a retry could open a second one.
        Cli::TimedOut => return said(false, format!("{} Check the host for the request before trying again.", timed_out(name, OPEN_LIMIT))),
        Cli::Missing => return said(false, format!("{name} is not installed.")),
    };
    if !created.ok() {
        return said(false, last_line(&format!("{}\n{}", created.stderr, created.stdout)));
    }
    let url = created.stdout.split_whitespace().find(|w| w.starts_with("http://") || w.starts_with("https://")).map(String::from);
    Shipped { ok: true, message: "Opened.".into(), url }
}

/// One ship step in [dir]. `Err` is a request this does not know.
pub fn act(dir: &str, m: &Map<String, Value>) -> Result<Shipped, String> {
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
    let head = git(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if !head.ok() || head.out().is_empty() {
        return Ok(said(false, "This checkout is on no named branch."));
    }
    let branch = head.out().to_string();
    let default = default_branch(dir);
    let target = Some(text("target")).filter(|t| !t.is_empty() && !t.starts_with('-')).unwrap_or(&default).to_string();
    Ok(match text("action") {
        "pull" => {
            let pull = git(dir, &["pull", "--ff-only"]);
            said(pull.ok(), if pull.ok() { pull.out().to_string() } else { pull.error() })
        }
        "push" => pushed(dir, &branch),
        "mergeLocal" => merge_local(dir, &branch, &target).0,
        "pushToMain" => {
            let (merged, at) = merge_local(dir, &branch, &target);
            if !merged.ok {
                return Ok(merged);
            }
            let sent = pushed(&at, &target);
            said(sent.ok, format!("{}\n{}", merged.message, sent.message))
        }
        "openPr" => open_request(dir, &branch, &target, m),
        other => return Err(format!("no ship step named {other:?}")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_remote_names_its_host() {
        assert_eq!(remote_host_name("git@github.com:acme/web.git"), "github.com");
        assert_eq!(remote_host_name("https://user@gitlab.example.com:8443/acme/web.git"), "gitlab.example.com");
        assert_eq!(remote_host_name("ssh://git@gitlab.com:22/acme/web.git"), "gitlab.com");
        assert!(host_of("git@github.com:acme/web.git") == Some(Host::GitHub));
        assert!(host_of("https://gitlab.example.com/a/b") == Some(Host::GitLab));
        assert!(host_of("https://example.com/a/b").is_none());
    }

    #[test]
    fn a_branch_name_reads_as_a_title() {
        assert_eq!(humanise("feature/abc-12-create-pr-button"), "ABC-12: Create pr button");
        assert_eq!(humanise("fix_the_login"), "Fix the login");
        assert_eq!(humanise("abc-7"), "ABC-7");
    }

    fn sh(dir: &str, args: &[&str]) {
        assert!(git(dir, args).ok(), "git {args:?}");
    }

    /// A repo with a bare remote that is on no known host, a commit on main
    /// pushed, and a feature branch one commit ahead.
    fn scratch(name: &str) -> (std::path::PathBuf, String) {
        let root = std::env::temp_dir().join(format!("cs-ship-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let remote = root.join("remote.git");
        let repo = root.join("repo");
        sh(root.to_str().unwrap(), &["init", "-q", "--bare", "-b", "main", remote.to_str().unwrap()]);
        sh(root.to_str().unwrap(), &["init", "-q", "-b", "main", repo.to_str().unwrap()]);
        let dir = repo.to_str().unwrap().to_string();
        sh(&dir, &["config", "user.email", "t@example.com"]);
        sh(&dir, &["config", "user.name", "T"]);
        sh(&dir, &["remote", "add", "origin", remote.to_str().unwrap()]);
        std::fs::write(repo.join("a.txt"), "one\n").unwrap();
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-q", "-m", "first"]);
        sh(&dir, &["push", "-q", "-u", "origin", "main"]);
        sh(&dir, &["switch", "-q", "-c", "feature/x"]);
        std::fs::write(repo.join("b.txt"), "two\n").unwrap();
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-q", "-m", "second"]);
        (root, dir)
    }

    #[test]
    fn a_feature_branch_on_an_unknown_host_leads_with_push_to_main_and_lands_there() {
        let (root, dir) = scratch("main");
        let planned = plan(&dir, None, None, true);
        assert_eq!(planned["branch"], json!("feature/x"));
        assert_eq!(planned["target"], json!("main"));
        assert_eq!(planned["aheadOfTarget"], json!(1));
        let menu = planned["menu"].as_array().unwrap();
        assert_eq!(menu[0], blocked("openPr", "noHost"));
        assert_eq!(planned["primary"], item("pushToMain"));

        // A dirty tree asks for the commit first, with the box's own reason.
        std::fs::write(root.join("repo/c.txt"), "x").unwrap();
        let dirty = plan(&dir, None, Some(CommitFacts { staged: false, has_message: true }), true);
        assert_eq!(dirty["primary"], blocked("commit", "nothingStaged"));
        std::fs::remove_file(root.join("repo/c.txt")).unwrap();

        let mut step = Map::new();
        step.insert("action".into(), json!("pushToMain"));
        let done = act(&dir, &step).unwrap();
        assert!(done.ok, "{}", done.message);
        let remote = root.join("remote.git");
        assert_eq!(git(remote.to_str().unwrap(), &["log", "--format=%s", "-1", "main"]).out(), "second");
        // The target moved without a checkout of it: its ref, compare-and-swapped.
        assert_eq!(count(&dir, "main..feature/x"), 0);
        assert_eq!(plan(&dir, None, None, true)["primary"]["kind"], json!("upToDate"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_conflicting_merge_is_refused_and_leaves_the_target_alone() {
        let (root, dir) = scratch("conflict");
        sh(&dir, &["switch", "-q", "main"]);
        std::fs::write(root.join("repo/b.txt"), "other\n").unwrap();
        sh(&dir, &["add", "-A"]);
        sh(&dir, &["commit", "-q", "-m", "clash"]);
        let before = git(&dir, &["rev-parse", "main"]).out().to_string();
        sh(&dir, &["switch", "-q", "feature/x"]);
        let planned = plan(&dir, None, None, true);
        assert_eq!(planned["menu"][1]["reason"]["kind"], json!("conflicts"));
        let mut step = Map::new();
        step.insert("action".into(), json!("mergeLocal"));
        let done = act(&dir, &step).unwrap();
        assert!(!done.ok);
        assert_eq!(git(&dir, &["rev-parse", "main"]).out(), before);
        assert!(act(&dir, &Map::new()).is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_local_plan_reads_git_only_and_leaves_the_request_unchecked() {
        let (root, dir) = scratch("local");
        // A GitLab remote that does not exist: a host check would have to ask it.
        sh(&dir, &["remote", "set-url", "origin", "git@gitlab.invalid:nobody/nothing.git"]);
        let planned = plan(&dir, None, None, false);
        assert_eq!(planned["target"], json!("main"));
        assert_eq!(planned["aheadOfTarget"], json!(1));
        assert_eq!(planned["hostChecked"], json!(false));
        let menu = planned["menu"].as_array().unwrap();
        assert_eq!(menu[0], blocked("openPr", "hostUnchecked"));
        assert!(menu.contains(&item("mergeLocal")), "{menu:?}");
        assert!(planned.get("host").is_none() && planned.get("setup").is_none());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_host_cli_is_stopped_at_its_limit() {
        // `sleep` stands in for a CLI whose sign-in check hangs.
        if cli_path("sleep").is_none() {
            return;
        }
        let started = Instant::now();
        let ran = cli(".", "sleep", &["5".to_string()], Duration::from_millis(200));
        assert!(matches!(ran, Cli::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
