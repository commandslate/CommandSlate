//! Reviewing a PR/MR in the app (prr1), through the operator's signed-in `gh`
//! or `glab`: its files, patches and review threads read for the window, and
//! the kept draft (`pr_review_draft.rs`) posted as one review.
//!
//! Posting writes to a public place under the operator's name, so it happens
//! once or not at all: one at a time a request, only for the draft that was on
//! screen (its rev), only at the commit that was read, and written down before
//! the host is asked. When the host never answered, the next read asks it
//! whether it has the review before anything can be sent again. What people
//! wrote goes to the CLI as JSON on stdin, never through a shell or a flag.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Map, Value};
use sha1::Digest;

use crate::link_thread_writes::Run;
use crate::pr_review_draft::{self as drafts, Changed, Comment, Draft, End};
use crate::ship::{Cli, Host};
use crate::sync::Locked;

const READ_LIMIT: Duration = Duration::from_secs(40);
const WRITE_LIMIT: Duration = Duration::from_secs(60);

/// Pages of a hundred files or threads asked GitHub for, at most.
const PAGES: usize = 30;

/// The most patch text one read carries; past it a file's is read on asking.
const PATCHES_MOST: usize = 8 * 1024 * 1024;

/// The most of one file's patch read with git.
const PATCH_MOST: usize = 4 * 1024 * 1024;

/// Runs the host's CLI with these arguments and this stdin.
pub(crate) type Call<'a> = &'a (dyn Fn(&[String], Option<&str>, Duration) -> Cli + Sync);

/// One PR/MR on its host.
pub(crate) struct Request<'a> {
    pub host: Host,
    pub number: i64,
    pub call: Call<'a>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct File {
    pub path: String,
    pub old_path: Option<String>,
    pub change: &'static str,
    pub added: i64,
    pub removed: i64,
    pub patch: Option<String>,
    pub withheld: bool,
    pub viewed: &'static str,
    pub sign: String,
}

impl File {
    /// Signed by its changes; one without them by [head], so any push may have changed it.
    fn signed(mut self, head: &str) -> File {
        let holds = self.patch.as_deref().unwrap_or(head);
        let what = format!("{}\n{}\n{holds}", self.old_path.as_deref().unwrap_or_default(), self.change);
        self.sign = crate::environments::sha256_hex(what.as_bytes())[..16].to_string();
        self
    }

    fn to_json(&self) -> Value {
        let mut out = json!({
            "path": self.path, "change": self.change, "added": self.added, "removed": self.removed,
            "viewed": if self.viewed.is_empty() { "unviewed" } else { self.viewed }, "sign": self.sign,
        });
        if let Some(old) = &self.old_path {
            out["oldPath"] = json!(old);
        }
        if let Some(patch) = &self.patch {
            out["patch"] = json!(patch);
        }
        if self.withheld {
            out["withheld"] = json!(true);
        }
        out
    }
}

/// Where a request stands: what a review of it is checked against.
#[derive(Clone, Debug, Default)]
pub struct Standing {
    pub title: String,
    pub url: Option<String>,
    pub viewer: String,
    pub head: String,
    /// GitLab's merge base and target tip; on GitHub the target branch's tip is `base`.
    pub base: String,
    pub start: String,
    pub into: String,
    pub verdicts: Vec<(&'static str, Option<&'static str>)>,
    /// GitHub: the newest review's id, so one that lands after is known for new.
    pub last_review: i64,
    /// GitHub: the operator's own reviews among the latest, as (id, state, body).
    mine: Vec<(i64, String, String)>,
    /// GitHub: the request's node id, which its ticks are set by.
    node: String,
}

#[derive(Clone, Debug, Default)]
pub struct Review {
    pub standing: Standing,
    pub files: Vec<File>,
    pub threads: Vec<Value>,
}

/// What a post came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Sent,
    SentNotApproved,
    Moved,
    DraftMoved,
    Busy,
    Unknown,
    Refused,
}

impl Outcome {
    pub fn wire(self) -> &'static str {
        match self {
            Outcome::Sent => "sent",
            Outcome::SentNotApproved => "sentNotApproved",
            Outcome::Moved => "moved",
            Outcome::DraftMoved => "draftMoved",
            Outcome::Busy => "busy",
            Outcome::Unknown => "unknown",
            Outcome::Refused => "refused",
        }
    }
}

pub type Posted = (Outcome, Option<String>);

/// A failed call: refused by the host, so it did nothing, or cut off, so it may have.
#[derive(Debug)]
struct Failure {
    refused: bool,
    why: String,
}

fn args(list: &[&str]) -> Vec<String> {
    list.iter().map(|a| a.to_string()).collect()
}

fn text(v: &Value, key: &str) -> String {
    v.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn number(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn yes(v: &Value, key: &str) -> bool {
    v.get(key) == Some(&json!(true))
}

fn list<'v>(v: &'v Value, key: &str) -> &'v [Value] {
    v.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default()
}

/// `--paginate`'s pages, one array or several one after another, as one list.
fn pages(stdout: &str) -> Option<Vec<Value>> {
    let mut out = Vec::new();
    for page in serde_json::Deserializer::from_str(stdout).into_iter::<Value>() {
        out.extend(page.ok()?.as_array()?.iter().cloned());
    }
    Some(out)
}

/// Why the host refused, in its own words: its JSON answer's message and errors, else the CLI's last line.
fn why(run: &Run) -> String {
    let said = |v: &Value| match v {
        Value::String(s) => s.clone(),
        Value::Array(all) => all.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("; "),
        Value::Object(o) => o.get("message").and_then(Value::as_str).unwrap_or_default().to_string(),
        _ => String::new(),
    };
    let answer = serde_json::Deserializer::from_str(&run.stdout).into_iter::<Value>().next().and_then(Result::ok).unwrap_or(Value::Null);
    let mut parts: Vec<String> = ["message", "error"].iter().filter_map(|k| answer.get(*k)).map(said).collect();
    match answer.get("errors") {
        Some(Value::Array(all)) => parts.extend(all.iter().map(said)),
        Some(other) => parts.push(said(other)),
        None => {}
    }
    parts.retain(|p| !p.trim().is_empty());
    if !parts.is_empty() {
        return parts.join(": ");
    }
    let last = |t: &str| t.lines().map(str::trim).rfind(|l| !l.is_empty()).map(String::from);
    last(&run.stderr).or_else(|| last(&run.stdout)).unwrap_or_else(|| "The host's CLI answered with a failure.".into())
}

static REFUSED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?:HTTP |"status": ?"?)4(\d\d)"#).unwrap());

/// Whether nothing can have been made of what was sent: the host answered with
/// a refusal (a 4xx other than its own timeout), or gh was not signed in (its exit 4).
fn host_refused(run: &Run) -> bool {
    let said = format!("{}\n{}", run.stderr, run.stdout);
    run.code == 4 || REFUSED.captures(&said).is_some_and(|c| &c[1] != "08")
}

const GH_REVIEW: &str = "query($owner:String!,$name:String!,$number:Int!,$files:String,$threads:String){viewer{login}repository(owner:$owner,name:$name){pullRequest(number:$number){id title url state headRefOid baseRefOid baseRefName viewerDidAuthor reviews(last:100){nodes{databaseId state body viewerDidAuthor}} files(first:100,after:$files){pageInfo{hasNextPage endCursor}nodes{path viewerViewedState}} reviewThreads(first:50,after:$threads){pageInfo{hasNextPage endCursor}nodes{isResolved isOutdated path line originalLine diffSide viewerCanReply comments(first:50){nodes{databaseId body createdAt author{login}}}}}}}}";

const GH_VIEWED: [&str; 2] = [
    "mutation($id:ID!,$path:String!){unmarkFileAsViewed(input:{pullRequestId:$id,path:$path}){clientMutationId}}",
    "mutation($id:ID!,$path:String!){markFileAsViewed(input:{pullRequestId:$id,path:$path}){clientMutationId}}",
];

impl Request<'_> {
    fn run(&self, list: &[String], input: Option<&str>, limit: Duration) -> Result<String, Failure> {
        match (self.call)(list, input, limit) {
            Cli::Missing => Err(Failure { refused: true, why: format!("{} is not installed.", self.host.cli()) }),
            Cli::TimedOut => Err(Failure { refused: false, why: format!("{} did not answer within {} s.", self.host.cli(), limit.as_secs()) }),
            Cli::Ran(run) if run.ok() => Ok(run.stdout),
            Cli::Ran(run) => Err(Failure { refused: host_refused(&run), why: why(&run) }),
        }
    }

    fn get(&self, path: &str) -> Result<Value, String> {
        let out = self.run(&args(&["api", path]), None, READ_LIMIT).map_err(|f| f.why)?;
        serde_json::from_str(&out).map_err(|_| "The host's answer could not be read.".to_string())
    }

    fn get_all(&self, path: &str) -> Result<Vec<Value>, String> {
        let out = self.run(&args(&["api", "--paginate", path]), None, READ_LIMIT).map_err(|f| f.why)?;
        pages(&out).ok_or_else(|| "The host's answer could not be read.".to_string())
    }

    /// Posts [body] as JSON on stdin.
    fn post(&self, method: &str, path: &str, body: &Value) -> Result<Value, Failure> {
        let list = args(&["api", "--method", method, path, "-H", "Content-Type: application/json", "--input", "-"]);
        let out = self.run(&list, Some(&body.to_string()), WRITE_LIMIT)?;
        Ok(serde_json::from_str(&out).unwrap_or(Value::Null))
    }

    /// The path of this request, `{owner}/{repo}` and `:fullpath` filled in by the CLI from the checkout.
    fn path(&self, rest: &str) -> String {
        match self.host {
            Host::GitHub => format!("repos/{{owner}}/{{repo}}/pulls/{}{rest}", self.number),
            Host::GitLab => format!("projects/:fullpath/merge_requests/{}{rest}", self.number),
        }
    }

    fn github_page(&self, files: Option<&str>, threads: Option<&str>) -> Result<Value, String> {
        let mut list = args(&["api", "graphql", "-F", "owner={owner}", "-F", "name={repo}", "-F", &format!("number={}", self.number)]);
        list.extend(args(&["-f", &format!("query={GH_REVIEW}")]));
        for (name, cursor) in [("files", files), ("threads", threads)] {
            if let Some(cursor) = cursor {
                list.extend(args(&["-f", &format!("{name}={cursor}")]));
            }
        }
        let out = self.run(&list, None, READ_LIMIT).map_err(|f| f.why)?;
        serde_json::from_str(&out).map_err(|_| "The host's answer could not be read.".to_string())
    }

    /// Where the request stands now.
    pub fn standing(&self) -> Result<Standing, String> {
        match self.host {
            Host::GitHub => github_standing(&self.github_page(None, None)?),
            Host::GitLab => self.gitlab_standing(),
        }
    }

    fn gitlab_standing(&self) -> Result<Standing, String> {
        let mr = self.get(&self.path(""))?;
        let (me, approvals) = std::thread::scope(|s| {
            let me = s.spawn(|| self.get("user"));
            let approvals = self.get(&self.path("/approvals"));
            (me.join().unwrap_or_else(|_| Err("The read stopped.".into())), approvals)
        });
        let viewer = text(&me?, "username");
        let refs = mr
            .get("diff_refs")
            .filter(|r| r.is_object())
            .ok_or("GitLab has not worked out this merge request's changes yet. Try again in a moment.")?;
        let author = mr.get("author").map(|a| text(a, "username")).unwrap_or_default();
        // Asking for changes has no call of its own in GitLab's REST API, so it is not offered.
        let approve = approvals.map_or(Some("notAllowed"), |a| {
            if text(&mr, "state") != "opened" {
                Some("notOpen")
            } else if yes(&a, "user_has_approved") {
                Some("already")
            } else if yes(&a, "user_can_approve") {
                None
            } else if author == viewer {
                Some("own")
            } else {
                Some("notAllowed")
            }
        });
        Ok(Standing {
            title: text(&mr, "title"),
            url: Some(text(&mr, "web_url")).filter(|u| !u.is_empty()),
            viewer,
            head: text(refs, "head_sha"),
            base: text(refs, "base_sha"),
            start: text(refs, "start_sha"),
            into: text(&mr, "target_branch"),
            verdicts: vec![("comment", None), ("approve", approve)],
            ..Standing::default()
        })
    }

    /// The whole request. Its standing is read first: changes that came
    /// between the two reads are then newer than its head, and a submit is
    /// refused for the new commits.
    pub fn read(&self, draft: &Draft) -> Result<Review, String> {
        let mut review = match self.host {
            Host::GitHub => self.read_github()?,
            Host::GitLab => self.read_gitlab(draft)?,
        };
        let mut left = PATCHES_MOST;
        for file in &mut review.files {
            let size = file.patch.as_ref().map_or(0, String::len);
            if size > left {
                (file.patch, file.withheld) = (None, true);
            } else {
                left -= size;
            }
        }
        Ok(review)
    }

    fn read_github(&self) -> Result<Review, String> {
        let first = self.github_page(None, None)?;
        let standing = github_standing(&first)?;
        let (mut viewed, mut threads) = (HashMap::new(), Vec::new());
        let mut page = first;
        let mut cursors: [Option<String>; 2] = [None, None];
        for _ in 0..PAGES {
            let request = page.pointer("/data/repository/pullRequest").cloned().unwrap_or(Value::Null);
            let (files, talks) = (request.get("files").cloned().unwrap_or_default(), request.get("reviewThreads").cloned().unwrap_or_default());
            for file in list(&files, "nodes") {
                viewed.insert(text(file, "path"), text(file, "viewerViewedState"));
            }
            threads.extend(list(&talks, "nodes").iter().filter_map(github_thread));
            let mut more = false;
            for (cursor, part) in cursors.iter_mut().zip([&files, &talks]) {
                let info = part.get("pageInfo").cloned().unwrap_or_default();
                more |= yes(&info, "hasNextPage");
                // The end cursor of a list read through answers with an empty page.
                if let Some(end) = info.get("endCursor").and_then(Value::as_str) {
                    *cursor = Some(end.to_string());
                }
            }
            if !more {
                break;
            }
            page = self.github_page(cursors[0].as_deref(), cursors[1].as_deref())?;
        }
        let files = self.get_all(&self.path("/files?per_page=100"))?.iter().map(|f| github_file(f, &viewed, &standing.head)).collect();
        Ok(Review { standing, files, threads })
    }

    fn read_gitlab(&self, draft: &Draft) -> Result<Review, String> {
        let standing = self.gitlab_standing()?;
        let (diffs, talks) = std::thread::scope(|s| {
            let diffs = s.spawn(|| self.get_all(&self.path("/diffs?per_page=100")));
            let talks = self.get_all(&self.path("/discussions?per_page=100"));
            (diffs.join().unwrap_or_else(|_| Err("The read stopped.".into())), talks)
        });
        let files = diffs?.iter().map(|d| gitlab_file(d, draft, &standing.head)).collect();
        Ok(Review { files, threads: talks?.iter().filter_map(|d| gitlab_thread(d, &standing.head)).collect(), standing })
    }

    /// Ticks or unticks [path] on GitHub.
    pub fn mark_viewed(&self, node: &str, path: &str, viewed: bool) -> Result<(), String> {
        let query = format!("query={}", GH_VIEWED[usize::from(viewed)]);
        let list = args(&["api", "graphql", "-f", &query, "-f", &format!("id={node}"), "-f", &format!("path={path}")]);
        self.run(&list, None, READ_LIMIT).map(|_| ()).map_err(|f| f.why)
    }

    /// Submits the draft kept at [file] as one review: what [submit] in the
    /// server asks, once the operator pressed it on [rev] at [head].
    pub fn submit(&self, file: &Path, verdict: &str, rev: i64, head: &str) -> Posted {
        let Some(_going) = Going::start(file) else { return (Outcome::Busy, None) };
        let refused = |why: String| (Outcome::Refused, Some(why));
        let draft = match drafts::load(file) {
            Ok(draft) => draft,
            Err(e) => return refused(e),
        };
        if draft.sending.is_some() {
            // An earlier one the host never answered for: it is settled first, and what is on screen read again.
            return match self.settle_held(file) {
                Ok(_) => (Outcome::DraftMoved, None),
                Err(e) => (Outcome::Unknown, Some(e)),
            };
        }
        if draft.rev != rev {
            return (Outcome::DraftMoved, None);
        }
        let standing = match self.standing() {
            Ok(standing) => standing,
            Err(e) => return refused(e),
        };
        if standing.head != head {
            return (Outcome::Moved, None);
        }
        match standing.verdicts.iter().find(|(v, _)| *v == verdict) {
            Some((_, None)) => {}
            Some((_, Some(blocked))) => return refused(blocked_words(blocked).into()),
            None => return refused("The host has no such review.".into()),
        }
        // Placed at another commit: what is on screen is not what the lines are now.
        if draft.comments.iter().any(|c| c.head != head) {
            return (Outcome::Moved, None);
        }
        let sent: Vec<Comment> = draft.comments.iter().filter(|c| c.fits).cloned().collect();
        let summary = draft.summary.trim().to_string();
        if summary.is_empty() && (verdict == "requestChanges" || (verdict == "comment" && sent.is_empty())) {
            return refused("Write what this review says first.".into());
        }
        match self.host {
            Host::GitHub => self.submit_github(file, &standing, verdict, &sent, &draft.summary),
            Host::GitLab => self.submit_gitlab(file, &standing, verdict, &sent, &draft.summary),
        }
    }

    fn submit_github(&self, file: &Path, standing: &Standing, verdict: &str, sent: &[Comment], summary: &str) -> Posted {
        let body = github_payload(&standing.head, verdict, sent, summary);
        let state = match verdict {
            "approve" => "APPROVED",
            "requestChanges" => "CHANGES_REQUESTED",
            _ => "COMMENTED",
        };
        let note = json!({"after": standing.last_review, "state": state, "summary": summary, "comments": ids(sent)});
        if let Err(e) = drafts::change(file, |d| d.sending = Some(note)) {
            return (Outcome::Refused, Some(e));
        }
        match self.post("POST", &self.path("/reviews"), &body) {
            Ok(_) => sent_and_kept(finish(file, sent, summary)),
            Err(f) if f.refused => self.not_sent(file, f.why),
            Err(f) => match self.settle_held(file) {
                Ok(true) => (Outcome::Sent, None),
                Ok(false) => (Outcome::Refused, Some(f.why)),
                Err(_) => (Outcome::Unknown, Some(f.why)),
            },
        }
    }

    /// GitLab's review: each comment and the summary as the operator's own
    /// draft notes there, published together, then the approval. Its publish
    /// takes every draft note they have on the request, so one begun on the
    /// website stops this first.
    fn submit_gitlab(&self, file: &Path, standing: &Standing, verdict: &str, sent: &[Comment], summary: &str) -> Posted {
        let mut notes: Vec<Value> = sent.iter().map(|c| json!({"note": c.body, "position": gitlab_position(standing, c)})).collect();
        if !summary.trim().is_empty() {
            notes.push(json!({"note": summary}));
        }
        if !notes.is_empty() {
            match self.get_all(&self.path("/draft_notes?per_page=100")) {
                Ok(there) if there.is_empty() => {}
                Ok(_) => return (Outcome::Refused, Some(blocked_words("unfinishedOnHost").into())),
                Err(e) => return (Outcome::Refused, Some(e)),
            }
            let mut made: Vec<i64> = Vec::new();
            for note in &notes {
                let kept = json!({"notes": made, "summary": summary, "comments": ids(sent)});
                if let Err(e) = drafts::change(file, |d| d.sending = Some(kept)) {
                    self.take_back(&made);
                    return (Outcome::Refused, Some(e));
                }
                match self.post("POST", &self.path("/draft_notes"), note) {
                    Ok(answer) if number(&answer, "id") > 0 => made.push(number(&answer, "id")),
                    Ok(_) => return self.undo_notes(file, &made, "GitLab did not say it kept a comment.".into()),
                    Err(f) => return self.undo_notes(file, &made, f.why),
                }
            }
            let kept = json!({"notes": made, "published": true, "summary": summary, "comments": ids(sent)});
            if let Err(e) = drafts::change(file, |d| d.sending = Some(kept)) {
                self.take_back(&made);
                return (Outcome::Refused, Some(e));
            }
            if let Err(f) = self.post("POST", &self.path("/draft_notes/bulk_publish"), &json!({})) {
                if f.refused {
                    return self.undo_notes(file, &made, f.why);
                }
                match self.settle_held(file) {
                    Ok(true) => {}
                    Ok(false) => return (Outcome::Refused, Some(f.why)),
                    Err(_) => return (Outcome::Unknown, Some(f.why)),
                }
            } else if let Err(e) = finish(file, sent, summary) {
                return (Outcome::Unknown, Some(e));
            }
        }
        if verdict == "approve" {
            // The commit goes along: GitLab refuses an approval of one that is no longer the newest.
            if let Err(f) = self.post("POST", &self.path("/approve"), &json!({"sha": standing.head})) {
                return (if notes.is_empty() { Outcome::Refused } else { Outcome::SentNotApproved }, Some(f.why));
            }
            // A second press on the same screen finds the draft moved on.
            if notes.is_empty() {
                let _ = drafts::change(file, |d| d.rev += 1);
            }
        }
        (Outcome::Sent, None)
    }

    /// Deletes draft notes this submit made; those that would not go are answered.
    fn take_back(&self, notes: &[i64]) -> Vec<i64> {
        let gone = |id: &i64| match self.run(&args(&["api", "--method", "DELETE", &self.path(&format!("/draft_notes/{id}"))]), None, WRITE_LIMIT) {
            Ok(_) => true,
            Err(f) => f.why.contains("404"),
        };
        notes.iter().filter(|id| !gone(id)).copied().collect()
    }

    fn undo_notes(&self, file: &Path, made: &[i64], why: String) -> Posted {
        // Said first: notes found gone later must read as taken back, not as published.
        let unpublished = |d: &mut Draft| {
            if let Some(note) = &mut d.sending {
                note["published"] = json!(false);
            }
        };
        if drafts::change(file, unpublished).is_err() {
            return (Outcome::Unknown, Some(why));
        }
        if self.take_back(made).is_empty() {
            return self.not_sent(file, why);
        }
        (Outcome::Unknown, Some(why))
    }

    fn not_sent(&self, file: &Path, why: String) -> Posted {
        match drafts::change(file, |d| d.sending = None) {
            Ok(_) => (Outcome::Refused, Some(why)),
            Err(e) => (Outcome::Refused, Some(format!("{why} {e}"))),
        }
    }

    /// Finds out what became of a submit the host never answered for: true
    /// when it has the review, whose words then leave the draft; false when it
    /// has not, and the draft is whole. An error leaves it open.
    fn settle_held(&self, file: &Path) -> Result<bool, String> {
        let draft = drafts::load(file)?;
        let Some(note) = &draft.sending else { return Ok(false) };
        let taken = match self.host {
            Host::GitHub => {
                let standing = self.standing()?;
                let (state, body) = (text(note, "state"), text(note, "summary"));
                standing.mine.iter().any(|(id, s, b)| *id > number(note, "after") && *s == state && b.trim() == body.trim())
            }
            Host::GitLab => {
                let ours: Vec<i64> = list(note, "notes").iter().filter_map(Value::as_i64).collect();
                let there: HashSet<i64> = self.get_all(&self.path("/draft_notes?per_page=100"))?.iter().map(|n| number(n, "id")).collect();
                let left: Vec<i64> = ours.iter().filter(|id| there.contains(id)).copied().collect();
                if !left.is_empty() && !self.take_back(&left).is_empty() {
                    return Err("Some comments are still waiting as drafts on GitLab.".into());
                }
                yes(note, "published") && left.is_empty()
            }
        };
        if !taken {
            drafts::change(file, |d| d.sending = None)?;
            return Ok(false);
        }
        let sent: HashSet<&str> = list(note, "comments").iter().filter_map(Value::as_str).collect();
        let comments: Vec<Comment> = draft.comments.iter().filter(|c| sent.contains(c.id.as_str())).cloned().collect();
        finish(file, &comments, &text(note, "summary"))?;
        Ok(true)
    }

    /// [settle_held] for a read: nothing while a submit is on its way.
    pub fn settle(&self, file: &Path) {
        if let Some(_going) = Going::start(file) {
            let _ = self.settle_held(file);
        }
    }

    /// Posts the kept reply to [discussion].
    pub fn reply(&self, file: &Path, discussion: &str, rev: i64) -> Posted {
        let Some(_going) = Going::start(file) else { return (Outcome::Busy, None) };
        let draft = match drafts::load(file) {
            Ok(draft) => draft,
            Err(e) => return (Outcome::Refused, Some(e)),
        };
        if draft.rev != rev {
            return (Outcome::DraftMoved, None);
        }
        let body = draft.replies.get(discussion).and_then(Value::as_str).unwrap_or_default().to_string();
        // The id is part of the address asked for.
        if body.trim().is_empty() || discussion.is_empty() || !discussion.chars().all(|c| c.is_ascii_alphanumeric()) {
            return (Outcome::Refused, Some("Write the reply first.".into()));
        }
        let path = match self.host {
            Host::GitHub => self.path(&format!("/comments/{discussion}/replies")),
            Host::GitLab => self.path(&format!("/discussions/{discussion}/notes")),
        };
        match self.post("POST", &path, &json!({"body": body})) {
            Ok(_) => sent_and_kept(
                drafts::change(file, |d| {
                    if d.replies.get(discussion) == Some(&json!(body)) {
                        d.replies.shift_remove(discussion);
                    }
                })
                .map(|_| ()),
            ),
            Err(f) => (if f.refused { Outcome::Refused } else { Outcome::Unknown }, Some(f.why)),
        }
    }
}

fn ids(comments: &[Comment]) -> Vec<&str> {
    comments.iter().map(|c| c.id.as_str()).collect()
}

/// The host has it. When the draft could not be cleared it is left marked as
/// sending, so the next read asks the host rather than sending it twice.
fn sent_and_kept(cleared: Result<(), String>) -> Posted {
    (Outcome::Sent, cleared.err())
}

/// What went leaves the draft; what was changed meanwhile, or never fitted, stays.
fn finish(file: &Path, sent: &[Comment], summary: &str) -> Result<(), String> {
    drafts::change(file, |d| {
        d.comments.retain(|c| !sent.iter().any(|s| s.id == c.id && s.body == c.body));
        if d.summary == summary {
            d.summary.clear();
        }
        d.sending = None;
        // A review of a verdict alone changes nothing else: a second press must still find the draft moved on.
        d.rev += 1;
    })
    .map(|_| ())
}

/// Holds [file]'s posts to one at a time, in every window.
struct Going(PathBuf);

static GOING: LazyLock<Mutex<HashSet<PathBuf>>> = LazyLock::new(Default::default);

impl Going {
    fn start(file: &Path) -> Option<Going> {
        GOING.locked().insert(file.to_path_buf()).then(|| Going(file.to_path_buf()))
    }
}

impl Drop for Going {
    fn drop(&mut self) {
        GOING.locked().remove(&self.0);
    }
}

fn blocked_words(blocked: &str) -> &'static str {
    match blocked {
        "own" => "This is your own request, so the host does not let you review it this way.",
        "notOpen" => "The request is no longer open.",
        "already" => "You have approved it already.",
        "unfinishedOnHost" => "You have a review begun on the host's website. Submit or discard it there first.",
        _ => "The host does not let you do this here.",
    }
}

fn github_standing(page: &Value) -> Result<Standing, String> {
    let request = page.pointer("/data/repository/pullRequest").filter(|r| r.is_object()).ok_or("The host has no such pull request.")?;
    let (own, open) = (yes(request, "viewerDidAuthor"), text(request, "state") == "OPEN");
    let reviews = request.get("reviews").cloned().unwrap_or_default();
    let mine: Vec<(i64, String, String)> = list(&reviews, "nodes")
        .iter()
        .filter(|r| yes(r, "viewerDidAuthor"))
        .map(|r| (number(r, "databaseId"), text(r, "state"), text(r, "body")))
        .collect();
    // GitHub holds one unfinished review a person, and takes no other while it is there.
    let unfinished = mine.iter().any(|(_, state, _)| state == "PENDING").then_some("unfinishedOnHost");
    let judged = unfinished.or(own.then_some("own")).or((!open).then_some("notOpen"));
    Ok(Standing {
        title: text(request, "title"),
        url: Some(text(request, "url")).filter(|u| !u.is_empty()),
        viewer: page.pointer("/data/viewer/login").and_then(Value::as_str).unwrap_or_default().to_string(),
        head: text(request, "headRefOid"),
        base: text(request, "baseRefOid"),
        start: String::new(),
        into: text(request, "baseRefName"),
        verdicts: vec![("comment", unfinished), ("approve", judged), ("requestChanges", judged)],
        last_review: list(&reviews, "nodes").iter().map(|r| number(r, "databaseId")).max().unwrap_or(0),
        mine,
        node: text(request, "id"),
    })
}

fn github_file(f: &Value, viewed: &HashMap<String, String>, head: &str) -> File {
    let path = text(f, "filename");
    let (added, removed) = (number(f, "additions"), number(f, "deletions"));
    let patch = Some(text(f, "patch")).filter(|p| !p.is_empty());
    File {
        old_path: Some(text(f, "previous_filename")).filter(|p| !p.is_empty()),
        change: match text(f, "status").as_str() {
            "added" | "copied" => "added",
            "removed" => "deleted",
            "renamed" => "renamed",
            _ => "modified",
        },
        added,
        removed,
        withheld: patch.is_none() && added + removed > 0,
        patch,
        viewed: match viewed.get(&path).map(String::as_str) {
            Some("VIEWED") => "viewed",
            Some("DISMISSED") => "changed",
            _ => "unviewed",
        },
        path,
        sign: String::new(),
    }
    .signed(head)
}

fn gitlab_file(d: &Value, draft: &Draft, head: &str) -> File {
    let (path, old) = (text(d, "new_path"), text(d, "old_path"));
    let diff = text(d, "diff");
    let patch = diff.find("@@ ").map(|at| diff[at..].to_string());
    let count = |mark: char| drafts::lines_of(patch.as_deref().unwrap_or_default()).iter().filter(|l| l.kind == mark).count() as i64;
    let mut file = File {
        change: if yes(d, "new_file") {
            "added"
        } else if yes(d, "deleted_file") {
            "deleted"
        } else if yes(d, "renamed_file") {
            "renamed"
        } else {
            "modified"
        },
        old_path: Some(old).filter(|o| !o.is_empty() && *o != path),
        added: count('+'),
        removed: count('-'),
        withheld: patch.is_none() && (yes(d, "too_large") || yes(d, "collapsed")),
        patch,
        path,
        ..File::default()
    }
    .signed(head);
    file.viewed = match draft.viewed.get(&file.path).and_then(Value::as_str) {
        Some(sign) if sign == file.sign => "viewed",
        Some(_) => "changed",
        None => "unviewed",
    };
    file
}

fn said(author: Option<&Value>, name: &str, body: String, at: String) -> Value {
    let author = author.map(|a| text(a, name)).filter(|a| !a.is_empty()).unwrap_or_else(|| "someone".into());
    json!({"author": author, "body": body, "at": at})
}

fn github_thread(t: &Value) -> Option<Value> {
    let comments = t.get("comments").map(|c| list(c, "nodes")).unwrap_or_default();
    let mut out = json!({
        // A reply goes to the thread's first comment, by its number.
        "discussion": number(comments.first()?, "databaseId").to_string(),
        "path": text(t, "path"),
        "side": if text(t, "diffSide") == "LEFT" { "old" } else { "new" },
        "resolved": yes(t, "isResolved"),
        "outdated": yes(t, "isOutdated") || t.get("line").and_then(Value::as_i64).is_none(),
        "canReply": yes(t, "viewerCanReply"),
        "comments": comments.iter().map(|c| said(c.get("author"), "login", text(c, "body"), text(c, "createdAt"))).collect::<Vec<_>>(),
    });
    if let Some(line) = t.get("line").and_then(Value::as_i64).or_else(|| t.get("originalLine").and_then(Value::as_i64)) {
        out["line"] = json!(line);
    }
    Some(out)
}

fn gitlab_thread(d: &Value, head: &str) -> Option<Value> {
    let notes: Vec<&Value> = list(d, "notes").iter().filter(|n| !yes(n, "system")).collect();
    let first = *notes.first()?;
    let position = first.get("position").filter(|p| p.is_object())?;
    let at = |key: &str| position.get(key).and_then(Value::as_i64);
    let old_side = at("new_line").is_none() && at("old_line").is_some();
    let mut out = json!({
        "discussion": text(d, "id"),
        "path": text(position, if old_side && text(position, "new_path").is_empty() { "old_path" } else { "new_path" }),
        "side": if old_side { "old" } else { "new" },
        "resolved": yes(first, "resolved"),
        "outdated": text(position, "head_sha") != head,
        "canReply": true,
        "comments": notes.iter().map(|n| said(n.get("author"), "username", text(n, "body"), text(n, "created_at"))).collect::<Vec<_>>(),
    });
    if let Some(line) = at("new_line").or_else(|| at("old_line")) {
        out["line"] = json!(line);
    }
    Some(out)
}

/// The one review GitHub is posted.
fn github_payload(head: &str, verdict: &str, comments: &[Comment], summary: &str) -> Value {
    let comments: Vec<Value> = comments
        .iter()
        .map(|c| {
            let side = if c.old_side { "LEFT" } else { "RIGHT" };
            let mut out = json!({"path": c.path, "body": c.body, "line": c.line, "side": side});
            if c.start != c.line {
                out["start_line"] = json!(c.start);
                out["start_side"] = json!(side);
            }
            out
        })
        .collect();
    let event = match verdict {
        "approve" => "APPROVE",
        "requestChanges" => "REQUEST_CHANGES",
        _ => "COMMENT",
    };
    let mut out = json!({"commit_id": head, "event": event, "comments": comments});
    if !summary.trim().is_empty() {
        out["body"] = json!(summary);
    }
    out
}

/// Where GitLab is told a comment sits: an added line by its new number, a
/// removed one by its old, an unchanged one by both.
fn gitlab_position(standing: &Standing, c: &Comment) -> Value {
    let mut out = json!({
        "position_type": "text", "base_sha": standing.base, "start_sha": standing.start, "head_sha": standing.head,
        "old_path": c.old_path.as_deref().unwrap_or(&c.path), "new_path": c.path,
    });
    let numbers = |out: &mut Value, end: End, unchanged: bool| {
        if c.old_side || unchanged {
            out["old_line"] = json!(end.old);
        }
        if !c.old_side {
            out["new_line"] = json!(end.new);
        }
    };
    numbers(&mut out, c.to, c.unchanged);
    if c.start != c.line {
        let file: String = sha1::Sha1::digest(c.path.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let end = |end: End, unchanged: bool| {
            let mut out =
                json!({"line_code": format!("{file}_{}_{}", end.old, end.new), "type": if c.old_side || unchanged { "old" } else { "new" }});
            numbers(&mut out, end, unchanged);
            out
        };
        out["line_range"] = json!({"start": end(c.from, c.starts_unchanged), "end": end(c.to, c.unchanged)});
    }
    out
}

/// A request as last read, so a comment is placed and a file loaded without asking the host again.
#[derive(Clone)]
pub struct Kept {
    pub head: String,
    base: String,
    into: String,
    node: String,
    files: Vec<File>,
}

/// The requests read last, by their draft's file.
static KEPT: LazyLock<Mutex<Vec<(PathBuf, Kept)>>> = LazyLock::new(Default::default);
const KEPT_MOST: usize = 6;

fn keep(file: &Path, review: &Review) {
    let s = &review.standing;
    let kept = Kept { head: s.head.clone(), base: s.base.clone(), into: s.into.clone(), node: s.node.clone(), files: review.files.clone() };
    let mut all = KEPT.locked();
    all.retain(|(f, _)| f != file);
    all.push((file.to_path_buf(), kept));
    if all.len() > KEPT_MOST {
        all.remove(0);
    }
}

pub fn kept(file: &Path) -> Option<Kept> {
    KEPT.locked().iter().find(|(f, _)| f == file).map(|(_, k)| k.clone())
}

impl Kept {
    pub fn node(&self) -> &str {
        &self.node
    }

    fn changed(&self) -> Vec<Changed<'_>> {
        self.files.iter().map(|f| Changed { path: &f.path, old_path: f.old_path.as_deref(), patch: f.patch.as_deref() }).collect()
    }

    /// Places [comment] on the changes as they were read.
    pub fn place(&self, comment: &mut Comment) {
        comment.place(&self.changed(), &self.head);
    }
}

/// [request] read for the window at [dir], its draft's comments placed on what it holds now.
pub(crate) fn open(request: &Request, dir: &str, file: &Path) -> Result<(Review, Draft), String> {
    if drafts::load(file)?.sending.is_some() {
        request.settle(file);
    }
    let draft = drafts::load(file)?;
    let mut review = request.read(&draft)?;
    // A withheld file with comments on it is read now, or they would seem to have lost their lines.
    let commented: HashSet<&str> = draft.comments.iter().map(|c| c.path.as_str()).collect();
    let s = review.standing.clone();
    for f in review.files.iter_mut().filter(|f| f.withheld) {
        if !commented.contains(f.path.as_str()) && !f.old_path.as_deref().is_some_and(|o| commented.contains(o)) {
            continue;
        }
        if let Ok((patch, _)) = git_patch(request.host, request.number, dir, (&s.base, &s.head, &s.into), &f.path, f.old_path.as_deref()) {
            f.patch = Some(patch);
            f.withheld = false;
        }
    }
    keep(file, &review);
    let kept = kept(file).ok_or("The read stopped.")?;
    let draft = drafts::change(file, |d| d.comments.iter_mut().for_each(|c| kept.place(c)))?;
    Ok((review, draft))
}

/// One withheld file's patch, read with git and remembered for its comments.
pub fn load_file(host: Host, number: i64, dir: &str, file: &Path, path: &str) -> Result<(String, bool), String> {
    let kept = kept(file).ok_or("Read the pull request again first.")?;
    let changed = kept.files.iter().find(|f| f.path == path).ok_or("The pull request does not change this file.")?;
    let read = git_patch(host, number, dir, (&kept.base, &kept.head, &kept.into), path, changed.old_path.as_deref())?;
    if let Some((_, k)) = KEPT.locked().iter_mut().find(|(f, k)| f == file && k.head == kept.head) {
        if let Some(f) = k.files.iter_mut().find(|f| f.path == path) {
            f.patch = Some(read.0.clone());
        }
    }
    Ok(read)
}

/// `git diff` of one file between the request's commits, fetched (objects
/// only: no ref or FETCH_HEAD moves) when this checkout has not got them.
fn git_patch(
    host: Host,
    number: i64,
    dir: &str,
    (base, head, into): (&str, &str, &str),
    path: &str,
    old: Option<&str>,
) -> Result<(String, bool), String> {
    let git = |list: &[&str]| match crate::ship::cli(dir, "git", &args(list), WRITE_LIMIT) {
        Cli::Ran(run) if run.ok() => Ok(run.stdout),
        Cli::Ran(run) => Err(why(&run)),
        Cli::TimedOut => Err("git did not answer in time.".to_string()),
        Cli::Missing => Err("git is not installed.".to_string()),
    };
    if ![base, head].iter().all(|sha| sha.len() >= 7 && sha.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err("The host did not name the request's commits.".into());
    }
    let here = || [base, head].iter().all(|sha| git(&["cat-file", "-e", &format!("{sha}^{{commit}}")]).is_ok());
    if !here() {
        let request = match host {
            Host::GitHub => format!("refs/pull/{number}/head"),
            Host::GitLab => format!("refs/merge-requests/{number}/head"),
        };
        git(&["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "origin", &request, &format!("refs/heads/{into}")])?;
        if !here() {
            return Err("The request's commits could not be fetched.".into());
        }
    }
    // From where the branch left its target, as the host's own diff is.
    let range = format!("{base}...{head}");
    let mut list = vec!["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "-U3", "-M", &range, "--", path];
    list.extend(old);
    let out = git(&list)?;
    let Some(at) = out.starts_with("@@ ").then_some(0).or_else(|| out.find("\n@@ ").map(|i| i + 1)) else { return Ok((String::new(), false)) };
    let patch = &out[at..];
    if patch.len() <= PATCH_MOST {
        return Ok((patch.to_string(), false));
    }
    let mut end = PATCH_MOST;
    while !patch.is_char_boundary(end) {
        end -= 1;
    }
    Ok((patch[..patch[..end].rfind('\n').unwrap_or(end)].to_string(), true))
}

pub fn to_json(host: Host, number: i64, review: &Review, draft: &Draft, can_submit: bool) -> Value {
    let s = &review.standing;
    let mut out = json!({
        "host": host.wire(), "number": number, "title": s.title, "viewer": s.viewer, "head": s.head,
        "files": review.files.iter().map(File::to_json).collect::<Vec<_>>(),
        "threads": review.threads,
        "verdicts": s.verdicts.iter().map(|(v, blocked)| {
            let mut out = Map::new();
            out.insert("verdict".into(), json!(v));
            if let Some(b) = blocked {
                out.insert("blocked".into(), json!(b));
            }
            Value::Object(out)
        }).collect::<Vec<_>>(),
        "canSubmit": can_submit,
        "draft": draft.to_wire(),
    });
    if let Some(url) = &s.url {
        out["url"] = json!(url);
    }
    out
}

#[cfg(test)]
#[path = "pr_review_tests.rs"]
mod tests;
