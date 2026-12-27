//! A PR/MR's conversation (pr2): its comments, reviews and comments on lines
//! of the diff, read through the operator's signed-in `gh` or `glab`,
//! read-only. Nothing is kept: each read is the host's answer now. What
//! people wrote is shown to the operator as text and handed to agents as
//! untrusted text, never as instructions.

use serde_json::{json, Value};

use crate::ci;
use crate::link_thread_writes::Run;
use crate::pull_requests::host_at;
use crate::ship::Host;

/// The most comments one read returns: the latest ones.
pub const MOST: usize = 200;

/// The most characters of one comment's body.
pub const BODY_MOST: usize = 4000;

/// One thing said on a PR/MR.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Comment {
    pub author: String,
    pub body: String,
    /// When it was said, as the host wrote it (RFC 3339).
    pub at: String,
    /// `comment` (the conversation), `review` (a review's verdict) or `line` (on a line of the diff).
    pub kind: &'static str,
    /// A review's verdict: approved, changes_requested, commented or dismissed.
    pub verdict: Option<String>,
    pub path: Option<String>,
    pub line: Option<i64>,
    pub url: Option<String>,
    /// A GitLab thread that can be resolved: whether it is.
    pub resolved: Option<bool>,
    /// Whether the repo trusts who said it: an owner, member or collaborator,
    /// or an app installed on it. GitHub says so on most comments; None is
    /// not known (see [from_insider]).
    pub insider: Option<bool>,
    /// GitLab's own number for who said it, to ask what they may do.
    pub author_id: Option<i64>,
}

impl Comment {
    pub fn to_json(&self) -> Value {
        let mut out = json!({"author": self.author, "body": self.body, "at": self.at, "kind": self.kind});
        for (key, value) in [("verdict", &self.verdict), ("path", &self.path), ("url", &self.url)] {
            if let Some(value) = value {
                out[key] = json!(value);
            }
        }
        if let Some(line) = self.line {
            out["line"] = json!(line);
        }
        if let Some(resolved) = self.resolved {
            out["resolved"] = json!(resolved);
        }
        out
    }
}

fn text(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// [body] cut to [BODY_MOST] characters, marked when it was.
fn capped(body: &str) -> String {
    let body = body.replace("\r\n", "\n");
    let body = body.trim();
    match body.char_indices().nth(BODY_MOST) {
        Some((at, _)) => format!("{}\n[…cut]", &body[..at]),
        None => body.to_string(),
    }
}

fn login(v: Option<&Value>) -> String {
    let who = v.and_then(|a| text(a.get("login")).or_else(|| text(a.get("username"))).or_else(|| text(a.get("name"))));
    who.unwrap_or_else(|| "someone".into())
}

/// GitHub's word on what the author is to the repo, under [key].
fn insider(c: &Value, key: &str) -> Option<bool> {
    text(c.get(key)).map(|a| matches!(a.as_str(), "OWNER" | "MEMBER" | "COLLABORATOR"))
}

/// `gh pr view N --json comments,reviews`: the conversation and the reviews.
/// A review that said nothing beyond "commented" is left out: its words are
/// on its lines.
pub fn from_gh_view(stdout: &str) -> Vec<Comment> {
    let Ok(view) = serde_json::from_str::<Value>(stdout) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for c in view.get("comments").and_then(Value::as_array).into_iter().flatten() {
        let Some(body) = text(c.get("body")) else { continue };
        out.push(Comment {
            author: login(c.get("author")),
            body: capped(&body),
            at: text(c.get("createdAt")).unwrap_or_default(),
            kind: "comment",
            verdict: None,
            path: None,
            line: None,
            url: text(c.get("url")),
            resolved: None,
            insider: insider(c, "authorAssociation"),
            author_id: None,
        });
    }
    for r in view.get("reviews").and_then(Value::as_array).into_iter().flatten() {
        let verdict = text(r.get("state")).map(|s| s.to_lowercase());
        let body = text(r.get("body"));
        if body.is_none() && matches!(verdict.as_deref(), None | Some("commented") | Some("pending")) {
            continue;
        }
        out.push(Comment {
            author: login(r.get("author")),
            body: body.as_deref().map(capped).unwrap_or_default(),
            at: text(r.get("submittedAt")).unwrap_or_default(),
            kind: "review",
            verdict,
            path: None,
            line: None,
            url: None,
            resolved: None,
            insider: insider(r, "authorAssociation"),
            author_id: None,
        });
    }
    out
}

/// `gh api repos/{owner}/{repo}/pulls/N/comments`: the comments on lines.
pub fn from_gh_line_comments(stdout: &str) -> Vec<Comment> {
    let Ok(Value::Array(all)) = serde_json::from_str::<Value>(stdout) else {
        return Vec::new();
    };
    all.iter()
        .filter_map(|c| {
            let body = text(c.get("body"))?;
            Some(Comment {
                author: login(c.get("user")),
                body: capped(&body),
                at: text(c.get("created_at")).unwrap_or_default(),
                kind: "line",
                verdict: None,
                path: text(c.get("path")),
                line: c.get("line").and_then(Value::as_i64).or_else(|| c.get("original_line").and_then(Value::as_i64)),
                url: text(c.get("html_url")),
                resolved: None,
                insider: if c.get("user").and_then(|u| u.get("type")) == Some(&json!("Bot")) { Some(true) } else { insider(c, "author_association") },
                author_id: None,
            })
        })
        .collect()
}

/// `glab api projects/:fullpath/merge_requests/N/notes`: what people said,
/// without GitLab's own notes ("added 1 commit").
pub fn from_glab_notes(stdout: &str) -> Vec<Comment> {
    let Ok(Value::Array(all)) = serde_json::from_str::<Value>(stdout) else {
        return Vec::new();
    };
    all.iter()
        .filter(|n| n.get("system").and_then(Value::as_bool) != Some(true))
        .filter_map(|n| {
            let body = text(n.get("body"))?;
            let position = n.get("position");
            let path = position.and_then(|p| text(p.get("new_path")).or_else(|| text(p.get("old_path"))));
            let line = position.and_then(|p| p.get("new_line").and_then(Value::as_i64).or_else(|| p.get("old_line").and_then(Value::as_i64)));
            let resolvable = n.get("resolvable").and_then(Value::as_bool) == Some(true);
            Some(Comment {
                author: login(n.get("author")),
                body: capped(&body),
                at: text(n.get("created_at")).unwrap_or_default(),
                kind: if path.is_some() { "line" } else { "comment" },
                verdict: None,
                path,
                line,
                url: None,
                resolved: resolvable.then(|| n.get("resolved").and_then(Value::as_bool) == Some(true)),
                insider: None,
                author_id: n.get("author").and_then(|a| a.get("id")).and_then(Value::as_i64),
            })
        })
        .collect()
}

/// Oldest first, the latest [MOST] of them.
fn in_order(mut all: Vec<Comment>) -> Vec<Comment> {
    all.sort_by(|a, b| a.at.cmp(&b.at));
    let cut = all.len().saturating_sub(MOST);
    all.split_off(cut)
}

/// The last line a failed CLI said.
fn said(run: &Run) -> String {
    let line = |t: &str| t.lines().map(str::trim).rfind(|l| !l.is_empty()).map(String::from);
    line(&run.stderr).or_else(|| line(&run.stdout)).unwrap_or_else(|| "The host's CLI answered with a failure.".into())
}

/// What was said on PR/MR [number] of [dir]'s repo, oldest first, or why it
/// could not be read.
pub fn read(dir: &str, configured: Option<Host>, number: i64) -> Result<Vec<Comment>, String> {
    if number < 1 {
        return Err("A pull request's number is 1 or more.".into());
    }
    let host = host_at(dir, configured).ok_or("The remote is not on GitHub or GitLab.")?;
    let n = number.to_string();
    let missing = || format!("{} is not installed.", host.cli());
    match host {
        Host::GitHub => {
            let view = ci::cli(dir, "gh", &ci::args(&["pr", "view", &n, "--json", "comments,reviews"])).ok_or_else(missing)?;
            if !view.ok() {
                return Err(said(&view));
            }
            let mut all = from_gh_view(&view.stdout);
            // `{owner}/{repo}` is filled in by gh from the checkout's remote.
            let path = format!("repos/{{owner}}/{{repo}}/pulls/{n}/comments?per_page=100");
            let lines = ci::cli(dir, "gh", &ci::args(&["api", &path])).ok_or_else(missing)?;
            if !lines.ok() {
                return Err(said(&lines));
            }
            all.extend(from_gh_line_comments(&lines.stdout));
            Ok(in_order(all))
        }
        Host::GitLab => {
            let path = format!("projects/:fullpath/merge_requests/{n}/notes?per_page=100&sort=asc");
            let notes = ci::cli(dir, "glab", &ci::args(&["api", &path])).ok_or_else(missing)?;
            if !notes.ok() {
                return Err(said(&notes));
            }
            Ok(in_order(from_glab_notes(&notes.stdout)))
        }
    }
}

/// The login the operator's CLI is signed in with, which is the agents' too.
pub fn own_login(dir: &str, configured: Option<Host>) -> Result<String, String> {
    let host = host_at(dir, configured).ok_or("The remote is not on GitHub or GitLab.")?;
    let run = ci::cli(dir, host.cli(), &ci::args(&["api", "user"])).ok_or_else(|| format!("{} is not installed.", host.cli()))?;
    if !run.ok() {
        return Err(said(&run));
    }
    let me = serde_json::from_str::<Value>(&run.stdout).ok().and_then(|u| text(u.get("login")).or_else(|| text(u.get("username"))));
    me.ok_or_else(|| "The host did not say who is signed in.".into())
}

/// GitLab's Developer, the least role that may push to a project.
const GITLAB_DEVELOPER: i64 = 30;

/// Whether the repo trusts who said [c] ([Comment::insider]), GitLab asked
/// for the author's role. Anyone it does not vouch for is a stranger.
pub fn from_insider(dir: &str, c: &Comment) -> Result<bool, String> {
    let (None, Some(id)) = (c.insider, c.author_id) else { return Ok(c.insider == Some(true)) };
    let run = ci::cli(dir, "glab", &ci::args(&["api", &format!("projects/:fullpath/members/all/{id}")])).ok_or("glab is not installed.")?;
    if !run.ok() {
        let why = format!("{} {}", run.stdout, run.stderr);
        return if why.contains("404") { Ok(false) } else { Err(said(&run)) };
    }
    let role = serde_json::from_str::<Value>(&run.stdout).ok().and_then(|m| m.get("access_level").and_then(Value::as_i64));
    Ok(role.is_some_and(|r| r >= GITLAB_DEVELOPER))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_github_conversation_keeps_what_was_said_and_the_verdicts() {
        let view = r#"{"comments":[{"author":{"login":"ana"},"body":"Looks fine.","createdAt":"2026-12-10T10:00:00Z","url":"https://github.com/o/r/pull/1#issuecomment-1"},{"author":{"login":"bo"},"body":"  ","createdAt":"2026-12-10T10:01:00Z"}],
            "reviews":[{"author":{"login":"cy"},"body":"","state":"COMMENTED","submittedAt":"2026-12-10T10:02:00Z"},
                       {"author":{"login":"cy"},"body":"","state":"APPROVED","submittedAt":"2026-12-10T10:03:00Z"},
                       {"author":{"login":"di"},"body":"Rename it.","state":"CHANGES_REQUESTED","submittedAt":"2026-12-10T09:00:00Z"}]}"#;
        let all = from_gh_view(view);
        assert_eq!(all.len(), 3, "{all:?}");
        assert_eq!((all[0].author.as_str(), all[0].kind, all[0].url.is_some()), ("ana", "comment", true));
        assert_eq!((all[1].verdict.as_deref(), all[1].body.as_str()), (Some("approved"), ""));
        assert_eq!((all[2].verdict.as_deref(), all[2].body.as_str()), (Some("changes_requested"), "Rename it."));
        let ordered = in_order(all);
        assert_eq!(ordered[0].author, "di");
    }

    #[test]
    fn a_github_line_comment_names_its_file_and_line() {
        let lines = r#"[{"user":{"login":"ana"},"body":"Off by one?","created_at":"2026-12-10T10:00:00Z","path":"src/a.rs","line":null,"original_line":12,"html_url":"https://github.com/o/r/pull/1#discussion_r1"}]"#;
        let all = from_gh_line_comments(lines);
        assert_eq!((all[0].kind, all[0].path.as_deref(), all[0].line), ("line", Some("src/a.rs"), Some(12)));
        assert!(from_gh_line_comments("not json").is_empty());
    }

    #[test]
    fn gitlabs_own_notes_are_left_out_and_threads_say_if_resolved() {
        let notes = r#"[{"author":{"username":"ana"},"body":"added 1 commit","system":true,"created_at":"2026-12-10T10:00:00Z"},
            {"author":{"username":"bo"},"body":"Why this?","system":false,"type":"DiffNote","resolvable":true,"resolved":false,"created_at":"2026-12-10T10:01:00Z","position":{"new_path":"a.py","new_line":3}},
            {"author":{"username":"cy"},"body":"Thanks","system":false,"type":null,"resolvable":false,"created_at":"2026-12-10T10:02:00Z"}]"#;
        let all = from_glab_notes(notes);
        assert_eq!(all.len(), 2);
        assert_eq!((all[0].kind, all[0].path.as_deref(), all[0].line, all[0].resolved), ("line", Some("a.py"), Some(3), Some(false)));
        assert_eq!((all[1].kind, all[1].resolved), ("comment", None));
    }

    #[test]
    fn a_long_body_is_cut_and_only_the_latest_are_kept() {
        let long = "x".repeat(BODY_MOST + 10);
        assert!(capped(&long).ends_with("[…cut]"));
        assert_eq!(capped(&long).chars().count(), BODY_MOST + "\n[…cut]".chars().count());
        let many: Vec<Comment> = (0..MOST + 5)
            .map(|i| Comment {
                author: "a".into(),
                body: "b".into(),
                at: format!("2026-12-10T10:{:02}:{:02}Z", i / 60, i % 60),
                kind: "comment",
                verdict: None,
                path: None,
                line: None,
                url: None,
                resolved: None,
                insider: None,
                author_id: None,
            })
            .collect();
        let kept = in_order(many);
        assert_eq!((kept.len(), kept[0].at.as_str()), (MOST, "2026-12-10T10:00:05Z"));
    }
}
