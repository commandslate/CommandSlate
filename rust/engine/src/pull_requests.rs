//! Pull requests (pr1): a repo's PRs/MRs with the checks on each one's head,
//! read through the operator's signed-in `gh` or `glab`, read-only. A place
//! with a branch lists what came from that branch, open or landed (a
//! thread's); one without lists the repo's open ones (a project's). Nothing
//! is kept: each list is the host's answer now. A job's log is read by the
//! URL its check carries, as CI's failures are (`ci.rs`).

use std::collections::HashSet;

use serde_json::{json, Value};

use crate::ci::{self, Check};
use crate::link_thread_writes::git;
use crate::ship::{host_of, Host};

/// How many of a repo's open PRs/MRs are listed.
pub const REPO_LIMIT: usize = 30;

/// How many of one branch's are: its open one and the ones that landed before.
pub const BRANCH_LIMIT: usize = 10;

/// How many GitLab pipelines are read at once.
const SIDE_BY_SIDE: usize = 6;

/// How many lines of a job's log the panel shows.
pub const LOG_LINES: usize = 200;

/// The most lines of a log an agent may ask for.
pub const LOG_LINES_MOST: usize = 400;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Standing {
    Open,
    Merged,
    Closed,
}

impl Standing {
    pub fn wire(self) -> &'static str {
        match self {
            Standing::Open => "open",
            Standing::Merged => "merged",
            Standing::Closed => "closed",
        }
    }
}

/// One PR/MR as its host lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PullRequest {
    pub number: Option<i64>,
    pub title: String,
    pub url: Option<String>,
    pub standing: Standing,
    pub draft: bool,
    pub says_merge_request: bool,
    pub author: Option<String>,
    /// The branch it comes from.
    pub branch: String,
    pub into: Option<String>,
    /// Epoch milliseconds.
    pub updated_at: Option<i64>,
    /// GitHub's review decision, in the wire's words.
    pub review: Option<&'static str>,
    /// Whether it conflicts with its target branch; None while the host works that out.
    pub conflicted: Option<bool>,
    pub checks: Vec<Check>,
    /// Checks on the target branch (`into`) after a merged request landed.
    pub target_checks: Vec<Check>,
}

impl PullRequest {
    /// One entry of `gh pr list --json` or `glab mr list -F json`. GitLab's
    /// list carries no pipeline, so its checks are read after.
    pub fn from_host(host: Host, entry: &Value) -> PullRequest {
        let text = |keys: &[&str]| keys.iter().find_map(|k| ci::text(entry, k));
        let state = text(&["state"]).unwrap_or_default().to_lowercase();
        let merged = entry.get("mergedAt").is_some_and(|v| !v.is_null()) || entry.get("merged_at").is_some_and(|v| !v.is_null()) || state == "merged";
        let standing = if merged {
            Standing::Merged
        } else if state == "open" || state == "opened" {
            Standing::Open
        } else {
            Standing::Closed
        };
        let review = match text(&["reviewDecision"]).unwrap_or_default().as_str() {
            "APPROVED" => Some("approved"),
            "CHANGES_REQUESTED" => Some("changesRequested"),
            "REVIEW_REQUIRED" => Some("reviewRequired"),
            _ => None,
        };
        let author = entry.get("author").and_then(|a| ci::text(a, "login").or_else(|| ci::text(a, "username")));
        PullRequest {
            number: ["number", "iid"].iter().find_map(|k| entry.get(*k).and_then(Value::as_i64)),
            title: text(&["title"]).unwrap_or_default(),
            url: text(&["url", "web_url"]),
            standing,
            draft: entry.get("isDraft") == Some(&json!(true)) || entry.get("draft") == Some(&json!(true)),
            says_merge_request: host == Host::GitLab,
            author,
            branch: text(&["headRefName", "source_branch"]).unwrap_or_default(),
            into: text(&["baseRefName", "target_branch"]),
            updated_at: ci::time(entry, "updatedAt").or_else(|| ci::time(entry, "updated_at")),
            review,
            conflicted: match text(&["mergeable"]).as_deref() {
                Some("CONFLICTING") => Some(true),
                Some("MERGEABLE") => Some(false),
                _ => entry.get("has_conflicts").and_then(Value::as_bool),
            },
            checks: ci::from_gh_rollup(entry.get("statusCheckRollup").unwrap_or(&Value::Null)),
            target_checks: Vec::new(),
        }
    }

    /// "PR #7" or "MR !12", as an agent's answer names it.
    pub fn reference(&self) -> String {
        let (kind, mark) = if self.says_merge_request { ("MR", "!") } else { ("PR", "#") };
        self.number.map_or(kind.to_string(), |n| format!("{kind} {mark}{n}"))
    }

    pub fn to_json(&self) -> Value {
        let mut out = json!({
            "title": self.title,
            "state": self.standing.wire(),
            "draft": self.draft,
            "saysMergeRequest": self.says_merge_request,
            "branch": self.branch,
            "checks": self.checks.iter().map(Check::to_json).collect::<Vec<_>>(),
        });
        if let Some(n) = self.number {
            out["number"] = json!(n);
        }
        if let Some(url) = &self.url {
            out["url"] = json!(url);
        }
        if let Some(author) = &self.author {
            out["author"] = json!(author);
        }
        if let Some(into) = &self.into {
            out["into"] = json!(into);
        }
        if let Some(at) = self.updated_at {
            out["updatedAt"] = json!(at);
        }
        if let Some(review) = self.review {
            out["review"] = json!(review);
        }
        if let Some(state) = ci::roll_up(&self.checks) {
            out["checksState"] = json!(state.wire());
        }
        if !self.target_checks.is_empty() {
            out["targetChecks"] = json!(self.target_checks.iter().map(Check::to_json).collect::<Vec<_>>());
            if let Some(state) = ci::roll_up(&self.target_checks) {
                out["targetChecksState"] = json!(state.wire());
            }
        }
        out
    }
}

/// Why a repo lists none.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Note {
    #[default]
    None,
    SignedOut,
    NoCli,
    Unsupported,
    Unpushed,
    Failed,
}

impl Note {
    pub fn wire(self) -> &'static str {
        match self {
            Note::None => "none",
            Note::SignedOut => "signedOut",
            Note::NoCli => "noCli",
            Note::Unsupported => "unsupported",
            Note::Unpushed => "unpushed",
            Note::Failed => "failed",
        }
    }
}

/// Where a list is read: a checkout, and the branch whose PRs/MRs are wanted
/// (a thread's), or none for every open one of the repo (a project's).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub repo: String,
    pub dir: String,
    pub branch: Option<String>,
}

/// One repo's answer.
#[derive(Clone, Debug)]
pub struct Listing {
    pub place: Place,
    pub host: Option<Host>,
    pub note: Note,
    /// What the host's CLI said, when [note] is Failed.
    pub error: Option<String>,
    pub requests: Vec<PullRequest>,
}

impl Listing {
    fn none(place: &Place, host: Option<Host>, note: Note) -> Listing {
        Listing { place: place.clone(), host, note, error: None, requests: Vec::new() }
    }

    pub fn to_json(&self) -> Value {
        let mut out = json!({
            "repo": self.place.repo,
            "dir": self.place.dir,
            "note": self.note.wire(),
            "requests": self.requests.iter().map(PullRequest::to_json).collect::<Vec<_>>(),
        });
        if let Some(branch) = &self.place.branch {
            out["branch"] = json!(branch);
        }
        if let Some(host) = self.host {
            out["host"] = json!(host.wire());
        }
        if let Some(error) = &self.error {
            out["error"] = json!(error);
        }
        out
    }
}

/// The host [dir]'s origin is on, else the workspace's configured one.
pub fn host_at(dir: &str, configured: Option<Host>) -> Option<Host> {
    let origin = git(dir, &["remote", "get-url", "origin"]);
    (if origin.ok() { host_of(origin.out()) } else { None }).or(configured)
}

/// The address of [dir]'s origin.
pub fn origin_of(dir: &str) -> Option<String> {
    let origin = git(dir, &["remote", "get-url", "origin"]);
    origin.ok().then(|| origin.out().to_string())
}

/// The arguments that list [place]'s PRs/MRs.
pub fn list_args(host: Host, branch: Option<&str>) -> Vec<String> {
    const GH_FIELDS: &str =
        "number,title,url,state,isDraft,author,headRefName,baseRefName,updatedAt,mergedAt,mergeable,reviewDecision,statusCheckRollup";
    match (host, branch) {
        (Host::GitHub, Some(branch)) => {
            ci::args(&["pr", "list", "--head", branch, "--state", "all", "--limit", &BRANCH_LIMIT.to_string(), "--json", GH_FIELDS])
        }
        (Host::GitHub, None) => ci::args(&["pr", "list", "--state", "open", "--limit", &REPO_LIMIT.to_string(), "--json", GH_FIELDS]),
        (Host::GitLab, Some(branch)) => {
            ci::args(&["mr", "list", "--source-branch", branch, "--all", "--per-page", &BRANCH_LIMIT.to_string(), "-F", "json"])
        }
        (Host::GitLab, None) => ci::args(&["mr", "list", "--per-page", &REPO_LIMIT.to_string(), "-F", "json"]),
    }
}

/// The last line a failed CLI said, for the panel.
fn said(stdout: &str, stderr: &str) -> String {
    let line = |text: &str| text.lines().map(str::trim).rfind(|l| !l.is_empty()).map(String::from);
    line(stderr).or_else(|| line(stdout)).unwrap_or_else(|| "The host's CLI answered with a failure.".into())
}

/// Reads the latest checks on [branch] from [host].
fn read_branch_checks(dir: &str, host: Host, branch: &str) -> Vec<Check> {
    match host {
        Host::GitLab => ci::cli(dir, "glab", &ci::args(&["ci", "get", "--branch", branch, "-F", "json"]))
            .filter(|r| r.ok())
            .map(|r| ci::from_glab_pipeline(&r.stdout))
            .unwrap_or_default(),
        Host::GitHub => ci::cli(
            dir,
            "gh",
            &ci::args(&[
                "run",
                "list",
                "--branch",
                branch,
                "--limit",
                "20",
                "--json",
                "name,workflowName,status,conclusion,url,startedAt,updatedAt,headSha",
            ]),
        )
        .filter(|r| r.ok())
        .map(|r| ci::from_gh_runs(&r.stdout))
        .unwrap_or_default(),
    }
}

/// Where an MR's pipeline is looked for, in order. A merge request pipeline
/// runs on `refs/merge-requests/<n>/head`, not on the branch, and `glab`
/// asked for the branch gives up once a second MR (an older, merged one)
/// came from it; a project on branch pipelines has them on the branch.
fn gitlab_check_refs(number: Option<i64>, branch: &str) -> Vec<String> {
    number.map(|n| format!("refs/merge-requests/{n}/head")).into_iter().chain(std::iter::once(branch.to_string())).collect()
}

/// Each open GitLab MR's pipeline, a few at a time: its list names none.
fn read_gitlab_checks(dir: &str, requests: &mut [PullRequest]) {
    let open: Vec<usize> =
        requests.iter().enumerate().filter(|(_, r)| r.standing == Standing::Open && !r.branch.is_empty()).map(|(i, _)| i).collect();
    for batch in open.chunks(SIDE_BY_SIDE) {
        let read: Vec<(usize, Vec<Check>)> = std::thread::scope(|scope| {
            let reads: Vec<_> = batch
                .iter()
                .map(|&i| {
                    let refs = gitlab_check_refs(requests[i].number, &requests[i].branch);
                    scope.spawn(move || {
                        let checks = refs.iter().map(|r| read_branch_checks(dir, Host::GitLab, r)).find(|c| !c.is_empty()).unwrap_or_default();
                        (i, checks)
                    })
                })
                .collect();
            reads.into_iter().filter_map(|r| r.join().ok()).collect()
        });
        for (i, checks) in read {
            requests[i].checks = checks;
        }
    }
}

/// Target branch checks (e.g. `staging`) for merged requests: newest merged
/// request per unique target branch gets that branch's latest checks.
fn read_target_checks(dir: &str, host: Host, requests: &mut [PullRequest]) {
    let mut seen: HashSet<&str> = HashSet::new();
    let merged: Vec<(usize, String)> = requests
        .iter()
        .enumerate()
        .filter_map(|(i, r)| {
            if r.standing != Standing::Merged {
                return None;
            }
            let into = r.into.as_deref().filter(|b| !b.is_empty())?;
            seen.insert(into).then(|| (i, into.to_string()))
        })
        .collect();
    for batch in merged.chunks(SIDE_BY_SIDE) {
        let read: Vec<(usize, Vec<Check>)> = std::thread::scope(|scope| {
            let reads: Vec<_> = batch
                .iter()
                .map(|(i, branch)| {
                    let i = *i;
                    let branch = branch.as_str();
                    scope.spawn(move || (i, read_branch_checks(dir, host, branch)))
                })
                .collect();
            reads.into_iter().filter_map(|r| r.join().ok()).collect()
        });
        for (i, checks) in read {
            requests[i].target_checks = checks;
        }
    }
}

/// [place] read from its host now.
pub fn read(place: &Place, configured: Option<Host>) -> Listing {
    let dir = place.dir.as_str();
    if let Some(branch) = &place.branch {
        // A branch origin never had has no PR/MR: say so without asking the host.
        let pushed = git(dir, &["rev-parse", "--verify", "--quiet", &format!("refs/remotes/origin/{branch}")]).ok()
            || git(dir, &["config", "--get", &format!("branch.{branch}.merge")]).ok();
        if !pushed {
            return Listing::none(place, None, Note::Unpushed);
        }
    }
    let Some(host) = host_at(dir, configured) else { return Listing::none(place, None, Note::Unsupported) };
    let Some(run) = ci::cli(dir, host.cli(), &list_args(host, place.branch.as_deref())) else {
        return Listing::none(place, Some(host), Note::NoCli);
    };
    if !run.ok() {
        if ci::says_signed_out(&format!("{} {}", run.stdout, run.stderr)) {
            return Listing::none(place, Some(host), Note::SignedOut);
        }
        return Listing { error: Some(said(&run.stdout, &run.stderr)), ..Listing::none(place, Some(host), Note::Failed) };
    }
    let entries = serde_json::from_str::<Value>(&run.stdout).ok().and_then(|v| v.as_array().cloned()).unwrap_or_default();
    let mut requests: Vec<PullRequest> = entries.iter().filter(|e| e.is_object()).map(|e| PullRequest::from_host(host, e)).collect();
    if host == Host::GitLab {
        read_gitlab_checks(dir, &mut requests);
    }
    read_target_checks(dir, host, &mut requests);
    // The host lists newest first; the open one leads what landed before it.
    requests.sort_by_key(|r| r.standing != Standing::Open);
    Listing { place: place.clone(), host: Some(host), note: Note::None, error: None, requests }
}

/// Every one of [places], read side by side, in their order.
pub fn read_all(places: &[Place], configured: Option<Host>) -> Vec<Listing> {
    std::thread::scope(|scope| {
        let reads: Vec<_> = places.iter().map(|place| scope.spawn(move || read(place, configured))).collect();
        reads
            .into_iter()
            .zip(places)
            .map(|(read, place)| {
                read.join().unwrap_or_else(|_| Listing { error: Some("The read stopped.".into()), ..Listing::none(place, None, Note::Failed) })
            })
            .collect()
    })
}

/// The CLI command that prints the log of the job [url] names: its failed
/// steps alone when [failed] (GitHub), else all of it.
pub fn log_command(host: Host, url: &str, failed: bool) -> Option<Vec<String>> {
    let check = Check {
        name: String::new(),
        state: ci::State::Failed,
        url: Some(url.to_string()),
        started_at: None,
        finished_at: None,
        allowed_to_fail: false,
    };
    let mut command = ci::log_command(host, &check)?;
    if !failed {
        for arg in command.iter_mut().filter(|a| *a == "--log-failed") {
            *arg = "--log".into();
        }
    }
    Some(command)
}

/// The last [lines] of the log of the job [url] names in [dir]'s repo, or
/// why it could not be read.
pub fn read_log(dir: &str, configured: Option<Host>, url: &str, failed: bool, lines: usize) -> Result<String, String> {
    let host = host_at(dir, configured).ok_or("The remote is not on GitHub or GitLab.")?;
    let command = log_command(host, url, failed).ok_or("This check's link names no job the host's CLI can read. Open it in the browser.")?;
    let run = ci::cli(dir, &command[0], &command[1..]).ok_or_else(|| format!("{} is not installed.", host.cli()))?;
    if !run.ok() {
        return Err(said(&run.stdout, &run.stderr));
    }
    let tail = ci::log_tail(&run.stdout, lines.clamp(1, LOG_LINES_MOST));
    if tail.is_empty() {
        return Err("The log is empty: the job may not have started.".into());
    }
    Ok(tail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_gitlab_mr_reads_its_own_pipeline_ref_before_its_branch() {
        assert_eq!(gitlab_check_refs(Some(39), "docs/x"), ["refs/merge-requests/39/head", "docs/x"]);
        assert_eq!(gitlab_check_refs(None, "docs/x"), ["docs/x"]);
    }

    #[test]
    fn a_github_entry_reads_with_its_checks_and_review() {
        let entry = json!({
            "number": 7, "title": "Rate limit", "url": "https://github.com/o/r/pull/7", "state": "OPEN", "isDraft": true,
            "author": {"login": "sam"}, "headRefName": "feature/x", "baseRefName": "main", "updatedAt": "2026-01-01T00:00:00Z",
            "reviewDecision": "CHANGES_REQUESTED",
            "statusCheckRollup": [{"__typename": "CheckRun", "name": "test", "status": "COMPLETED", "conclusion": "FAILURE"}],
        });
        let pr = PullRequest::from_host(Host::GitHub, &entry);
        assert_eq!((pr.number, pr.standing, pr.draft, pr.review), (Some(7), Standing::Open, true, Some("changesRequested")));
        assert_eq!((pr.author.as_deref(), pr.branch.as_str(), pr.into.as_deref()), (Some("sam"), "feature/x", Some("main")));
        assert_eq!(pr.reference(), "PR #7");
        let wire = pr.to_json();
        assert_eq!((wire["state"].as_str(), wire["checksState"].as_str()), (Some("open"), Some("failed")));
        let merged = PullRequest::from_host(Host::GitHub, &json!({"state": "MERGED", "mergedAt": "2026-01-01T00:00:00Z"}));
        assert_eq!(merged.standing, Standing::Merged);
    }

    #[test]
    fn a_gitlab_entry_reads_in_its_own_names() {
        let entry = json!({
            "iid": 12, "title": "Fix", "web_url": "https://gitlab.com/o/r/-/merge_requests/12", "state": "opened", "draft": false,
            "author": {"username": "kit"}, "source_branch": "fix/y", "target_branch": "main", "updated_at": "2026-01-01T00:00:00.000Z",
        });
        let mr = PullRequest::from_host(Host::GitLab, &entry);
        assert_eq!((mr.number, mr.standing, mr.says_merge_request), (Some(12), Standing::Open, true));
        assert_eq!((mr.author.as_deref(), mr.branch.as_str(), mr.reference().as_str()), (Some("kit"), "fix/y", "MR !12"));
        assert!(mr.checks.is_empty() && mr.to_json().get("checksState").is_none());
        assert_eq!(PullRequest::from_host(Host::GitLab, &json!({"state": "closed"})).standing, Standing::Closed);
    }

    #[test]
    fn a_log_is_read_whole_unless_the_job_failed() {
        let job = "https://github.com/o/r/actions/runs/7/job/9";
        assert_eq!(log_command(Host::GitHub, job, true).unwrap(), ["gh", "run", "view", "--job", "9", "--log-failed"]);
        assert_eq!(log_command(Host::GitHub, job, false).unwrap(), ["gh", "run", "view", "--job", "9", "--log"]);
        assert_eq!(log_command(Host::GitLab, "https://gitlab.com/o/r/-/jobs/42", false).unwrap(), ["glab", "ci", "trace", "42"]);
        assert_eq!(log_command(Host::GitHub, "https://ci.example/1; rm -rf /", true), None);
    }

    #[test]
    fn a_branch_lists_every_state_and_a_repo_its_open_ones() {
        assert!(list_args(Host::GitHub, Some("b")).join(" ").starts_with("pr list --head b --state all"));
        assert!(list_args(Host::GitHub, None).join(" ").starts_with("pr list --state open --limit 30"));
        assert!(list_args(Host::GitLab, Some("b")).join(" ").starts_with("mr list --source-branch b --all"));
        assert_eq!(list_args(Host::GitLab, None).join(" "), "mr list --per-page 30 -F json");
    }
}
