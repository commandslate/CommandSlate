//! What a review sends its host, and that a draft is only ever cleared by what the host took.

use super::*;

const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PATCH: &str = "@@ -1,3 +1,4 @@\n one\n-two\n+two!\n+and a half\n three";

/// A stand-in host CLI: answers by [says], and keeps what it was sent.
struct Fake {
    says: Box<dyn Fn(&str, usize) -> Cli + Sync + Send>,
    heard: Mutex<Vec<(String, Option<Value>)>>,
}

fn ran(code: i32, stdout: String, stderr: &str) -> Cli {
    Cli::Ran(Run { code, stdout, stderr: stderr.into() })
}

fn ok(v: Value) -> Cli {
    ran(0, v.to_string(), "")
}

impl Fake {
    /// [says] answers each call by its arguments and how many times a post was made before it.
    fn new(says: impl Fn(&str, usize) -> Cli + Sync + Send + 'static) -> Fake {
        Fake { says: Box::new(says), heard: Mutex::default() }
    }

    fn call(&self, args: &[String], input: Option<&str>) -> Cli {
        let line = args.join(" ");
        let before = self.posts().len();
        self.heard.locked().push((line.clone(), input.map(|i| serde_json::from_str(i).unwrap())));
        (self.says)(&line, before)
    }

    /// Every write: its path and its body.
    fn posts(&self) -> Vec<(String, Value)> {
        let path = |line: &str| line.split(' ').nth(3).unwrap_or_default().to_string();
        self.heard.locked().iter().filter(|(l, _)| l.starts_with("api --method")).map(|(l, b)| (path(l), b.clone().unwrap_or(Value::Null))).collect()
    }
}

fn github_page(head: &str, own: bool, state: &str, reviews: Value) -> Value {
    let none = json!({"pageInfo": {"hasNextPage": false, "endCursor": null}, "nodes": []});
    json!({"data": {"viewer": {"login": "me"}, "repository": {"pullRequest": {
        "id": "PR_1", "title": "Limit", "url": "https://github.com/acme/shop/pull/7", "state": state, "headRefOid": head, "baseRefOid": "b",
        "baseRefName": "main", "viewerDidAuthor": own, "reviews": {"nodes": reviews}, "files": none, "reviewThreads": none,
    }}}})
}

fn comment(id: &str, start: i64, code: &[&str], old_side: bool) -> Comment {
    let side = if old_side { "old" } else { "new" };
    let line = start + code.len() as i64 - 1;
    let wire =
        json!({"id": id, "path": "src/a.rs", "side": side, "startLine": start, "line": line, "code": code, "body": format!("`{id}` $(rm) \"q\"")});
    let mut c = Comment::from_wire(&wire).unwrap();
    c.place(&[Changed { path: "src/a.rs", old_path: None, patch: Some(PATCH) }], HEAD);
    c
}

/// A draft's file, gone with its folder when the test is done.
struct Scratch(PathBuf);

impl std::ops::Deref for Scratch {
    type Target = Path;
    fn deref(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(self.0.parent().unwrap());
    }
}

/// A draft on disk with two comments that fit, one that does not, and a summary; its rev.
fn draft(name: &str) -> (Scratch, i64) {
    let file = std::env::temp_dir().join(format!("cs-pr-review-{}-{name}", std::process::id())).join("draft.json");
    let _ = std::fs::remove_file(&file);
    let kept = drafts::change(&file, |d| {
        d.comments =
            vec![comment("run", 2, &["two!", "and a half"], false), comment("old", 2, &["two"], true), comment("gone", 40, &["elsewhere"], false)];
        d.summary = "Two things.".into();
    })
    .unwrap();
    assert_eq!(kept.comments.iter().map(|c| c.fits).collect::<Vec<_>>(), [true, true, false]);
    (Scratch(file), kept.rev)
}

fn submit(fake: &Fake, host: Host, file: &Path, verdict: &str, rev: i64) -> Posted {
    let call = |a: &[String], i: Option<&str>, _: Duration| fake.call(a, i);
    Request { host, number: 7, call: &call }.submit(file, verdict, rev, HEAD)
}

fn left(file: &Path) -> Vec<String> {
    drafts::load(file).unwrap().comments.into_iter().map(|c| c.id).collect()
}

#[test]
fn github_is_sent_one_review_once_and_what_does_not_fit_stays() {
    let (file, rev) = draft("gh");
    let fake = Fake::new(|line, _| if line.contains("graphql") { ok(github_page(HEAD, false, "OPEN", json!([]))) } else { ok(json!({"id": 5})) });
    assert_eq!(submit(&fake, Host::GitHub, &file, "requestChanges", rev), (Outcome::Sent, None));
    let expected = json!({
        "commit_id": HEAD, "event": "REQUEST_CHANGES", "body": "Two things.",
        "comments": [
            {"path": "src/a.rs", "body": "`run` $(rm) \"q\"", "line": 3, "side": "RIGHT", "start_line": 2, "start_side": "RIGHT"},
            {"path": "src/a.rs", "body": "`old` $(rm) \"q\"", "line": 2, "side": "LEFT"},
        ],
    });
    assert_eq!(fake.posts(), [("repos/{owner}/{repo}/pulls/7/reviews".to_string(), expected)]);
    // What people wrote is on stdin alone.
    assert!(fake.heard.locked().iter().all(|(line, _)| !line.contains("$(rm)") && !line.contains("Two things")));
    let after = drafts::load(&file).unwrap();
    assert_eq!((left(&file), after.summary.as_str(), after.sending), (vec!["gone".to_string()], "", None));

    // The same press again, as a retry or a double click sends it.
    assert_eq!(submit(&fake, Host::GitHub, &file, "requestChanges", rev).0, Outcome::DraftMoved);
    assert_eq!(fake.posts().len(), 1);
}

#[test]
fn a_verdict_alone_is_sent_once_too() {
    let (file, _) = draft("alone");
    let rev = drafts::change(&file, |d| *d = Draft::default()).unwrap().rev;
    let fake = Fake::new(|line, _| if line.contains("graphql") { ok(github_page(HEAD, false, "OPEN", json!([]))) } else { ok(json!({"id": 5})) });
    assert_eq!(submit(&fake, Host::GitHub, &file, "comment", rev).0, Outcome::Refused);
    assert_eq!(submit(&fake, Host::GitHub, &file, "approve", rev).0, Outcome::Sent);
    assert_eq!(submit(&fake, Host::GitHub, &file, "approve", rev).0, Outcome::DraftMoved);
    assert_eq!(fake.posts(), [("repos/{owner}/{repo}/pulls/7/reviews".to_string(), json!({"commit_id": HEAD, "event": "APPROVE", "comments": []}))]);
}

#[test]
fn nothing_is_sent_for_new_commits_an_own_request_or_a_draft_not_on_screen() {
    let (file, rev) = draft("not");
    let moved = Fake::new(|_, _| ok(github_page("bbbb", false, "OPEN", json!([]))));
    assert_eq!(submit(&moved, Host::GitHub, &file, "comment", rev).0, Outcome::Moved);
    let own = Fake::new(|_, _| ok(github_page(HEAD, true, "OPEN", json!([]))));
    for verdict in ["approve", "requestChanges"] {
        assert_eq!(submit(&own, Host::GitHub, &file, verdict, rev).0, Outcome::Refused);
    }
    let begun =
        Fake::new(|_, _| ok(github_page(HEAD, false, "OPEN", json!([{"databaseId": 1, "state": "PENDING", "body": "", "viewerDidAuthor": true}]))));
    assert_eq!(submit(&begun, Host::GitHub, &file, "comment", rev).0, Outcome::Refused);
    assert_eq!(submit(&begun, Host::GitHub, &file, "comment", rev - 1).0, Outcome::DraftMoved);
    let going = Going::start(&file).unwrap();
    assert_eq!(submit(&own, Host::GitHub, &file, "comment", rev).0, Outcome::Busy);
    drop(going);
    assert!([&moved, &own, &begun].iter().all(|f| f.posts().is_empty()));
    assert_eq!((left(&file).len(), drafts::load(&file).unwrap().rev), (3, rev));
}

#[test]
fn a_refused_review_leaves_the_draft_whole() {
    let (file, rev) = draft("refused");
    let fake = Fake::new(|line, _| match line.contains("graphql") {
        true => ok(github_page(HEAD, false, "OPEN", json!([]))),
        false => ran(
            1,
            json!({"message": "Unprocessable Entity", "errors": ["Line could not be resolved"], "status": "422"}).to_string(),
            "gh: Unprocessable Entity (HTTP 422)",
        ),
    });
    assert_eq!(
        submit(&fake, Host::GitHub, &file, "comment", rev),
        (Outcome::Refused, Some("Unprocessable Entity: Line could not be resolved".into()))
    );
    let after = drafts::load(&file).unwrap();
    assert_eq!((left(&file).len(), after.summary.as_str(), after.sending), (3, "Two things.", None));
}

#[test]
fn an_unanswered_review_is_looked_for_before_anything_is_sent_again() {
    // It got there, and only the answer was lost.
    let there = json!([{"databaseId": 90, "state": "COMMENTED", "body": "Two things.", "viewerDidAuthor": true}]);
    let (file, rev) = draft("lost");
    let taken = there.clone();
    let fake = Fake::new(move |line, posts| match line.contains("graphql") {
        true => ok(github_page(HEAD, false, "OPEN", if posts == 0 { json!([]) } else { taken.clone() })),
        false => Cli::TimedOut,
    });
    assert_eq!(submit(&fake, Host::GitHub, &file, "comment", rev).0, Outcome::Sent);
    assert_eq!(left(&file), ["gone"]);

    // Nobody can say: marked, whole, and not sent again until the host has been asked.
    let (file, rev) = draft("unknown");
    let dark = Fake::new(|line, posts| match (line.contains("graphql"), posts) {
        (true, 0) => ok(github_page(HEAD, false, "OPEN", json!([]))),
        _ => Cli::TimedOut,
    });
    assert_eq!(submit(&dark, Host::GitHub, &file, "comment", rev).0, Outcome::Unknown);
    let marked = drafts::load(&file).unwrap();
    assert_eq!((marked.comments.len(), marked.sending.is_some()), (3, true));
    assert_eq!(submit(&dark, Host::GitHub, &file, "comment", marked.rev).0, Outcome::Unknown);
    assert_eq!(dark.posts().len(), 1);

    // An older review that reads the same is not it: the draft is free to send.
    let old = Fake::new(move |_, _| {
        ok(github_page(HEAD, false, "OPEN", json!([{"databaseId": 0, "state": "COMMENTED", "body": "Two things.", "viewerDidAuthor": true}])))
    });
    assert_eq!(submit(&old, Host::GitHub, &file, "comment", marked.rev).0, Outcome::DraftMoved);
    let free = drafts::load(&file).unwrap();
    assert_eq!((free.comments.len(), free.sending, old.posts().len()), (3, None, 0));
}

/// GitLab's side of a submit: [notes] are the draft notes it holds, [post] answers the writes.
fn gitlab(notes: impl Fn(usize) -> Value + Sync + Send + 'static, post: impl Fn(&str, usize) -> Cli + Sync + Send + 'static) -> Fake {
    Fake::new(move |line, posts| {
        if line.starts_with("api --method") {
            return post(line, posts);
        }
        ok(match line {
            "api user" => json!({"username": "me"}),
            l if l.ends_with("/approvals") => json!({"user_can_approve": true, "user_has_approved": false}),
            l if l.contains("/draft_notes") => notes(posts),
            _ => {
                json!({"title": "Limit", "state": "opened", "author": {"username": "sam"}, "diff_refs": {"base_sha": "b", "start_sha": "s", "head_sha": HEAD}})
            }
        })
    })
}

#[test]
fn gitlab_is_sent_draft_notes_published_together_then_the_approval() {
    let (file, rev) = draft("gl");
    let fake = gitlab(|_| json!([]), |_, n| ok(json!({"id": 100 + n})));
    assert_eq!(submit(&fake, Host::GitLab, &file, "approve", rev), (Outcome::Sent, None));
    let mr = "projects/:fullpath/merge_requests/7";
    let sha = "c46b6f3386ba91fc8fcb5f960fd24012ff3c1460";
    let place = json!({"position_type": "text", "base_sha": "b", "start_sha": "s", "head_sha": HEAD, "old_path": "src/a.rs", "new_path": "src/a.rs"});
    let mut run = place.clone();
    run["new_line"] = json!(3);
    let end = |new: i64| json!({"line_code": format!("{sha}_3_{new}"), "type": "new", "new_line": new});
    run["line_range"] = json!({"start": end(2), "end": end(3)});
    let mut old = place;
    old["old_line"] = json!(2);
    let expected = [
        (format!("{mr}/draft_notes"), json!({"note": "`run` $(rm) \"q\"", "position": run})),
        (format!("{mr}/draft_notes"), json!({"note": "`old` $(rm) \"q\"", "position": old})),
        (format!("{mr}/draft_notes"), json!({"note": "Two things."})),
        (format!("{mr}/draft_notes/bulk_publish"), json!({})),
        (format!("{mr}/approve"), json!({"sha": HEAD})),
    ];
    assert_eq!(fake.posts(), expected);
    assert_eq!(left(&file), ["gone"]);
}

#[test]
fn gitlab_notes_that_cannot_all_be_made_are_taken_back() {
    let (file, rev) = draft("gl-back");
    let fake = gitlab(
        |_| json!([]),
        |_, n| {
            if n == 1 {
                ran(1, "{\"message\":\"400 Bad request\"}".into(), "glab: 400 Bad request (HTTP 400)")
            } else {
                ok(json!({"id": 100 + n}))
            }
        },
    );
    assert_eq!(submit(&fake, Host::GitLab, &file, "comment", rev).0, Outcome::Refused);
    let paths: Vec<String> = fake.posts().into_iter().map(|(p, _)| p.rsplit('/').next().unwrap().to_string()).collect();
    assert_eq!(paths, ["draft_notes", "draft_notes", "100"]);
    let after = drafts::load(&file).unwrap();
    assert_eq!((after.comments.len(), after.sending), (3, None));
}

#[test]
fn gitlab_never_publishes_a_review_begun_on_its_website() {
    let (file, rev) = draft("gl-begun");
    let fake = gitlab(|_| json!([{"id": 9, "note": "half a thought"}]), |_, _| ok(json!({})));
    assert_eq!(submit(&fake, Host::GitLab, &file, "comment", rev).0, Outcome::Refused);
    assert!(fake.posts().is_empty());
    assert_eq!(left(&file).len(), 3);
}

#[test]
fn a_reply_goes_once_as_it_was_kept() {
    let (file, _) = draft("reply");
    let rev = drafts::change(&file, |d| {
        d.replies.insert("55".into(), json!("Fixed in `x`"));
    })
    .unwrap()
    .rev;
    let fake = Fake::new(|_, _| ok(json!({"id": 1})));
    let call = |a: &[String], i: Option<&str>, _: Duration| fake.call(a, i);
    let request = Request { host: Host::GitHub, number: 7, call: &call };
    assert_eq!(request.reply(&file, "55", rev).0, Outcome::Sent);
    assert_eq!(request.reply(&file, "55", rev).0, Outcome::DraftMoved);
    assert_eq!(fake.posts(), [("repos/{owner}/{repo}/pulls/7/comments/55/replies".to_string(), json!({"body": "Fixed in `x`"}))]);
    assert_eq!(left(&file).len(), 3);
}

#[test]
fn a_file_that_changed_after_its_tick_is_unviewed() {
    let diff = |text: &str| json!({"new_path": "a", "old_path": "a", "diff": text});
    let sign = gitlab_file(&diff(PATCH), &Draft::default(), "h1").sign;
    let ticked = Draft { viewed: json!({"a": sign}).as_object().unwrap().clone(), ..Draft::default() };
    assert_eq!(gitlab_file(&diff(PATCH), &ticked, "h2").viewed, "viewed");
    assert_eq!(gitlab_file(&diff("@@ -1 +1 @@\n-a\n+b"), &ticked, "h2").viewed, "changed");
    // One GitLab leaves out as too large may have changed with any push.
    let large = json!({"new_path": "a", "old_path": "a", "diff": "", "too_large": true});
    assert_ne!(gitlab_file(&large, &ticked, "h1").sign, gitlab_file(&large, &ticked, "h2").sign);
}
