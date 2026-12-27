//! Reviewing a PR/MR in the app (prr1); the work is in `crate::pr_review`.
//! Submitting and replying post under the operator's name, so they answer only
//! a client on this computer: a paired device may read and draft, and no agent
//! tool or CLI command reaches them.

use super::*;
use crate::pr_review::{self, Outcome, Request};
use crate::pr_review_draft::{self as drafts, Comment};

const ELSEWHERE: &str = "Reviews are submitted only on the computer the thread is on.";

fn sent(outcome: Outcome, error: Option<String>, file: Option<&Path>) -> Value {
    let mut out = json!({"type": "pullRequestSent", "outcome": outcome.wire()});
    if let Some(error) = error {
        out["error"] = json!(error);
    }
    if let Some(Ok(draft)) = file.map(drafts::load) {
        out["draft"] = draft.to_wire();
    }
    out
}

fn or_error(kind: &str, answer: Result<Value, String>) -> Value {
    let mut out = answer.unwrap_or_else(|error| json!({"error": error}));
    out["type"] = json!(kind);
    out
}

impl Engine {
    pub(super) async fn pull_request_review(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let here = {
            let st = self.state.locked();
            st.conns.get(&cid).is_some_and(|c| !matches!(c.origin, ConnOrigin::Lan { .. }))
        };
        let (root, kind, m) = (PathBuf::from(&self.config.data_root), kind.to_string(), m.clone());
        let answer = tokio::task::spawn_blocking(move || review_answer(&root, &kind, &m, here))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }
}

fn review_answer(root: &Path, kind: &str, m: &Map<String, Value>, here: bool) -> Result<Value, (&'static str, String)> {
    let posts = matches!(kind, "submitPullRequestReview" | "replyPullRequest");
    if posts && !here {
        return Ok(sent(Outcome::Refused, Some(ELSEWHERE.into()), None));
    }
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
    let ws = threads::known_workspace(root, text("workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let (repo, number) = (text("repo"), m.get("number").and_then(Value::as_i64).unwrap_or(0));
    if number < 1 {
        return Err((ERROR_BAD_REQUEST, "no such pull request".into()));
    }
    let places = request_places(root, &ws, text("threadId"), text("folder"))?;
    let dir = places.into_iter().find(|p| p.repo == repo).ok_or_else(|| (ERROR_BAD_REQUEST, format!("no repo {repo} here")))?.dir;
    let host = crate::pull_requests::host_at(&dir, crate::ci::configured_host(&ws))
        .ok_or_else(|| (ERROR_BAD_REQUEST, "This repo's origin is neither GitHub nor GitLab.".to_string()))?;
    let origin = crate::pull_requests::origin_of(&dir).unwrap_or_else(|| dir.clone());
    let file = drafts::file_of(&ws, repo, &origin, number);
    let call = |args: &[String], input: Option<&str>, limit: Duration| crate::ship::cli_given(&dir, host.cli(), args, input, limit);
    let request = Request { host, number, call: &call };

    Ok(match kind {
        "pullRequestReview" => or_error(
            kind,
            pr_review::open(&request, &dir, &file).map(|(review, draft)| json!({"review": pr_review::to_json(host, number, &review, &draft, here)})),
        ),
        "pullRequestFile" => or_error(
            kind,
            pr_review::load_file(host, number, &dir, &file, text("path")).map(|(patch, cut)| {
                let mut out = json!({"patch": patch});
                if cut {
                    out["cut"] = json!(true);
                }
                out
            }),
        ),
        "pullRequestDraft" => or_error(kind, change_draft(&file, m).map(|d| json!({"draft": d.to_wire()}))),
        "pullRequestViewed" => {
            let viewed = m.get("viewed") == Some(&Value::Bool(true));
            or_error("pullRequestDraft", tick(&request, &file, text("path"), text("sign"), viewed).map(|d| json!({"draft": d.to_wire()})))
        }
        "submitPullRequestReview" => {
            let (outcome, error) = request.submit(&file, text("verdict"), m.get("rev").and_then(Value::as_i64).unwrap_or(-1), text("head"));
            sent(outcome, error, Some(&file))
        }
        _ => {
            let (outcome, error) = request.reply(&file, text("discussion"), m.get("rev").and_then(Value::as_i64).unwrap_or(-1));
            sent(outcome, error, Some(&file))
        }
    })
}

fn change_draft(file: &Path, m: &Map<String, Value>) -> Result<drafts::Draft, String> {
    let put = match m.get("put") {
        Some(put) => {
            let mut comment = Comment::from_wire(put)?;
            // Never read since the engine started: a submit then asks for the request to be read again.
            if let Some(kept) = pr_review::kept(file) {
                kept.place(&mut comment);
            }
            Some(comment)
        }
        None => None,
    };
    drafts::change(file, |d| {
        if let Some(comment) = put {
            match d.comments.iter_mut().find(|c| c.id == comment.id) {
                Some(was) => *was = comment,
                None => d.comments.push(comment),
            }
        }
        if let Some(id) = m.get("remove").and_then(Value::as_str) {
            d.comments.retain(|c| c.id != id);
        }
        if let Some(summary) = m.get("summary").and_then(Value::as_str) {
            d.summary = summary.to_string();
        }
        if let Some(reply) = m.get("reply") {
            let part = |key: &str| reply.get(key).and_then(Value::as_str).unwrap_or_default();
            if part("body").trim().is_empty() {
                d.replies.shift_remove(part("discussion"));
            } else {
                d.replies.insert(part("discussion").to_string(), json!(part("body")));
            }
        }
    })
}

fn tick(request: &Request, file: &Path, path: &str, sign: &str, viewed: bool) -> Result<drafts::Draft, String> {
    if request.host == crate::ship::Host::GitHub {
        let kept = pr_review::kept(file).ok_or("Read the pull request again first.")?;
        request.mark_viewed(kept.node(), path, viewed)?;
        return drafts::load(file);
    }
    drafts::change(file, |d| {
        if viewed {
            d.viewed.insert(path.to_string(), json!(sign));
        } else {
            d.viewed.shift_remove(path);
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_paired_device_posts_nothing() {
        for kind in ["submitPullRequestReview", "replyPullRequest"] {
            let answer = review_answer(Path::new("/nowhere"), kind, &Map::new(), false).unwrap();
            assert_eq!((&answer["outcome"], &answer["error"]), (&json!("refused"), &json!(ELSEWHERE)));
        }
    }
}
