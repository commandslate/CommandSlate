// A message's references to other threads (tref1), as the composer's `@`
// picks them: `chatTurn`'s and `queueTurn`'s threadRefs. The agent's copy of
// the message gains a pointer to each and never the thread's history, which
// it reads only when it needs it (`slatectl thread show`). Each pointer names
// the thread's state and the branch it works on in each repo, so an agent can
// merge several into an integration branch or prepare a release without
// looking them up. A thread's turn and a teammate's take them alike. The
// transcript keeps the references on the turn's record, for the chips under
// the message.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::thread_brief::render;

/// The most threads one message refers to.
pub const MAX_REFS: usize = 8;

/// The most characters of a title a pointer or a chip keeps.
const TITLE_CHARS: usize = 120;

/// One thread a message refers to.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ThreadRef {
    pub id: String,
    pub title: String,
    /// The one line its brief folds to; empty with no brief.
    pub summary: String,
    /// Where its work stands, as its record says: merged, abandoned,
    /// needs the operator, finished or open, with its note.
    pub state: String,
    /// Each repo it works in, with the branch it works on there.
    pub repos: Vec<RefRepo>,
    /// tref3: the computer it runs on, when that is not this one; what the
    /// pointer says of it then came with the message (`elsewhere`).
    pub computer: Option<String>,
}

/// A referred thread's repo and the branch it works on in it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RefRepo {
    /// The repo's folder name.
    pub name: String,
    /// None until the thread's checkout of it is cut.
    pub branch: Option<String>,
    /// The branch it was cut from, when the record says.
    pub base: Option<String>,
    /// tref3, a thread on another computer: whether its computer pushed the
    /// branch to origin as the message was sent, and git's reason when not.
    pub pushed: Option<Result<(), String>>,
}

/// The most repos a pointer to a thread on another computer lists.
const MAX_ELSEWHERE_REPOS: usize = 16;

/// A ref's `elsewhere` (tref3) as kept: the computer the thread runs on
/// (none without one, so the ref is dropped as before) and, each fitted to a
/// line, its brief's line, its state and its repos, with whether each branch
/// was pushed.
fn elsewhere_of(e: &Map<String, Value>) -> Option<Value> {
    let text = |v: &Map<String, Value>, key: &str| v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(fitted);
    let computer = text(e, "computer")?;
    let repos: Vec<Value> = e
        .get("repos")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter_map(|r| {
            let mut repo = json!({ "name": leaf(&text(r, "name")?) });
            for key in ["branch", "base", "pushNote"] {
                if let Some(v) = text(r, key) {
                    repo[key] = v.into();
                }
            }
            if let Some(pushed) = r.get("pushed").and_then(Value::as_bool) {
                repo["pushed"] = pushed.into();
            }
            Some(repo)
        })
        .take(MAX_ELSEWHERE_REPOS)
        .collect();
    let mut out = json!({ "computer": computer, "repos": repos });
    for key in ["summary", "state"] {
        if let Some(v) = text(e, key) {
            out[key] = v.into();
        }
    }
    Some(out)
}

/// A thread no record here holds, as its own computer described it in [e] (elsewhere_of's).
fn from_elsewhere(id: String, title: String, e: &Value) -> ThreadRef {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(String::from);
    let repos = e["repos"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|r| RefRepo {
            name: text(r, "name").unwrap_or_default(),
            branch: text(r, "branch"),
            base: text(r, "base"),
            pushed: r.get("pushed").and_then(Value::as_bool).map(|ok| {
                if ok {
                    Ok(())
                } else {
                    Err(text(r, "pushNote").unwrap_or_else(|| "git said no".into()))
                }
            }),
        })
        .collect();
    ThreadRef {
        id,
        title,
        summary: text(e, "summary").unwrap_or_default(),
        state: text(e, "state").unwrap_or_else(|| "open".into()),
        repos,
        computer: text(e, "computer"),
    }
}

/// The last part of a folder path.
fn leaf(path: &str) -> String {
    path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or(path).to_string()
}

/// [record]'s state in a few words, from its record alone (no chat is read):
/// what the sidebar files it under.
fn state_of(record: &Value) -> String {
    let said = |key: &str| record.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(fitted);
    match said("outcome").as_deref() {
        Some("merged") => return "merged".into(),
        Some("abandoned") => return "abandoned".into(),
        _ => {}
    }
    if record.get("mergedAt").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
        return "merged".into();
    }
    if let Some(needs) = said("needsYou") {
        return format!("waiting on the operator ({needs})");
    }
    if let Some(done) = said(crate::thread_state::FINISHED) {
        return format!("finished ({done})");
    }
    "open".into()
}

/// [record]'s repos in its folders' order, each with the branch of its
/// worktree there; a worktree of a repo its folders no longer list follows.
fn repos_of(record: &Value) -> Vec<RefRepo> {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let worktrees: Vec<&Value> = record.get("worktrees").and_then(Value::as_array).into_iter().flatten().collect();
    let key = crate::worktrees::normalize_folder;
    let checkout = |folder: &str| worktrees.iter().find(|w| text(w, "folder").is_some_and(|f| key(&f) == key(folder)));
    let mut out: Vec<RefRepo> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let folders = record.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let extra = worktrees.iter().filter_map(|w| text(w, "folder"));
    for folder in folders.map(String::from).chain(extra) {
        if seen.contains(&key(&folder)) {
            continue;
        }
        seen.push(key(&folder));
        let w = checkout(&folder);
        out.push(RefRepo {
            name: leaf(&folder),
            branch: w.and_then(|w| text(w, "branch")),
            base: w.and_then(|w| text(w, "baseBranch")),
            pushed: None,
        });
    }
    out
}

/// One line, at most [TITLE_CHARS] characters.
fn fitted(title: &str) -> String {
    let flat = title.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.chars().count() <= TITLE_CHARS {
        return flat;
    }
    let cut: String = flat.chars().take(TITLE_CHARS - 3).collect();
    format!("{}...", cut.trim_end())
}

/// The references [m] carries as `threadRefs`, as the wire's `ThreadRef`s:
/// each thread once, in the order picked, [MAX_REFS] at most. An entry with
/// no id is dropped. One on another computer keeps what that computer said
/// of it (`elsewhere`, tref3), so a queued turn still has it when it is sent.
pub fn asked(m: &Map<String, Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for entry in m.get("threadRefs").and_then(Value::as_array).into_iter().flatten() {
        let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default();
        let id = text("threadId");
        if id.is_empty() || out.iter().any(|r| r["threadId"] == id) {
            continue;
        }
        let mut item = json!({ "threadId": id, "title": fitted(text("title")) });
        if let Some(e) = entry.get("elsewhere").and_then(Value::as_object).and_then(elsewhere_of) {
            item["elsewhere"] = e;
        }
        out.push(item);
        if out.len() == MAX_REFS {
            break;
        }
    }
    out
}

/// [asked] as the threads of [records] it names: titled as the record is
/// (the asked title for an untitled one), with its brief's one line. A
/// thread [records] does not hold is taken as its own computer described it
/// (`elsewhere`, tref3); with no such description it is dropped, as is
/// [own], the thread the message goes to.
pub fn resolve(asked: &[Value], own: &str, records: &[Value]) -> Vec<ThreadRef> {
    let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    asked
        .iter()
        .filter_map(|a| {
            let id = text(a, "threadId");
            if id == own {
                return None;
            }
            let Some(record) = records.iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str())) else {
                let elsewhere = a.get("elsewhere").filter(|e| e.is_object())?;
                let title = [text(a, "title"), id.clone()].into_iter().find(|t| !t.is_empty())?;
                return Some(from_elsewhere(id, fitted(&title), elsewhere));
            };
            let title = [text(record, "title"), text(a, "title"), id.clone()].into_iter().find(|t| !t.is_empty())?;
            // The brief's line as the thread's own context card folds to it.
            let summary = record.as_object().and_then(crate::server::chat_cards::thread_context).map(|c| text(&c, "summary")).unwrap_or_default();
            Some(ThreadRef { id, title: fitted(&title), summary, state: state_of(record), repos: repos_of(record), computer: None })
        })
        .collect()
}

/// [asked] resolved against [workspace]'s threads; none when it asks for
/// none, so a plain message reads nothing.
pub fn read(workspace: &Path, own: &str, asked: &[Value]) -> Vec<ThreadRef> {
    if asked.is_empty() {
        return Vec::new();
    }
    resolve(asked, own, &crate::threads::read_threads(workspace).unwrap_or_default())
}

/// [refs] as the transcript's record and a chat read carry them.
pub fn wire(refs: &[ThreadRef]) -> Vec<Value> {
    refs.iter().map(|r| json!({ "threadId": r.id, "title": r.title })).collect()
}

/// One referred thread's entry in the pointer: its line, then its state and
/// a line per repo naming its branch.
fn entry(r: &ThreadRef) -> String {
    let mut lines = vec![if r.summary.is_empty() {
        render("thread-reference/pointer_line_bare", &[("title", r.title.as_str()), ("id", r.id.as_str())])
    } else {
        render("thread-reference/pointer_line", &[("title", r.title.as_str()), ("id", r.id.as_str()), ("summary", r.summary.as_str())])
    }];
    if let Some(computer) = &r.computer {
        lines.push(render("thread-reference/pointer_elsewhere", &[("computer", computer.as_str())]));
    }
    if !r.state.is_empty() {
        lines.push(render("thread-reference/pointer_state", &[("state", r.state.as_str())]));
    }
    if r.repos.is_empty() {
        lines.push(render("thread-reference/pointer_no_repos", &[]));
    }
    for repo in &r.repos {
        lines.push(match (&repo.branch, &repo.base) {
            (Some(branch), Some(base)) => {
                render("thread-reference/pointer_repo_based", &[("repo", repo.name.as_str()), ("branch", branch.as_str()), ("base", base.as_str())])
            }
            (Some(branch), None) => render("thread-reference/pointer_repo", &[("repo", repo.name.as_str()), ("branch", branch.as_str())]),
            (None, _) => render("thread-reference/pointer_repo_bare", &[("repo", repo.name.as_str())]),
        });
        let (Some(computer), Some(branch), Some(pushed)) = (&r.computer, &repo.branch, &repo.pushed) else { continue };
        lines.push(match pushed {
            Ok(()) => render("thread-reference/pointer_pushed", &[("computer", computer.as_str()), ("branch", branch.as_str())]),
            Err(why) => {
                render("thread-reference/pointer_not_pushed", &[("computer", computer.as_str()), ("branch", branch.as_str()), ("why", why.as_str())])
            }
        });
    }
    lines.join("\n")
}

/// The agent's copy of a sent message: [text], then a pointer to each of
/// [refs]. Unchanged with none.
pub fn with_pointers(text: String, refs: &[ThreadRef]) -> String {
    if refs.is_empty() {
        return text;
    }
    let lines: Vec<String> = refs.iter().map(entry).collect();
    let pointer = render("thread-reference/pointer", &[("threads", lines.join("\n").as_str())]);
    format!("{text}\n\n{}", pointer.trim())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(refs: Value) -> Map<String, Value> {
        json!({ "threadRefs": refs }).as_object().unwrap().clone()
    }

    fn records() -> Vec<Value> {
        vec![
            json!({"id": "t-own", "title": "This thread"}),
            json!({
                "id": "t-auth",
                "title": "Fix the login redirect",
                "context": "## Goal\n\nSend a signed-out visitor back to the page they asked for.",
                "folders": ["/code/web", "/code/API"],
                "worktrees": [
                    {"folder": "/code/web", "path": "/wt/web", "branch": "feature/login-redirect", "baseBranch": "main", "provenance": "created"},
                    {"folder": "/code/api", "path": "/wt/api", "branch": "feature/login-redirect", "provenance": "created"},
                ],
                "finished": "Redirect kept across sign-in",
            }),
            json!({"id": "t-bare", "title": "Tidy the sidebar", "folders": ["/code/web"], "needsYou": "Which icon?"}),
            json!({"id": "t-untitled"}),
            json!({"id": "t-merged", "title": "Ship the release", "outcome": "merged", "folders": ["/code/web"], "worktrees": [{"folder": "/code/web", "branch": "release/1.2"}]}),
        ]
    }

    #[test]
    fn a_reference_names_its_state_and_each_repo_s_branch() {
        let all = records();
        let refs = resolve(
            &asked(&request(json!([{"threadId": "t-auth"}, {"threadId": "t-bare"}, {"threadId": "t-merged"}, {"threadId": "t-untitled"}]))),
            "",
            &all,
        );
        assert_eq!(refs[0].state, "finished (Redirect kept across sign-in)");
        assert_eq!(
            refs[0].repos,
            vec![
                RefRepo { name: "web".into(), branch: Some("feature/login-redirect".into()), base: Some("main".into()), pushed: None },
                RefRepo { name: "API".into(), branch: Some("feature/login-redirect".into()), base: None, pushed: None },
            ]
        );
        assert_eq!(refs[1].state, "waiting on the operator (Which icon?)");
        assert_eq!(refs[1].repos, vec![RefRepo { name: "web".into(), branch: None, base: None, pushed: None }]);
        assert_eq!(refs[2].state, "merged");
        assert_eq!(refs[3].state, "open");
        assert!(refs[3].repos.is_empty());
    }

    #[test]
    fn a_request_names_each_thread_once_and_eight_at_most() {
        let many: Vec<Value> = (0..12).map(|i| json!({"threadId": format!("t-{i}"), "title": "T"})).collect();
        assert_eq!(asked(&request(json!(many))).len(), MAX_REFS);
        let twice = asked(&request(json!([
            {"threadId": "t-auth", "title": "Fix the login redirect"},
            {"threadId": "t-auth", "title": "again"},
            {"title": "no id"},
            "t-bare",
        ])));
        assert_eq!(twice, vec![json!({"threadId": "t-auth", "title": "Fix the login redirect"})]);
        assert!(asked(&Map::new()).is_empty());
    }

    #[test]
    fn only_another_thread_of_the_workspace_is_referred_to() {
        let asked = asked(&request(json!([
            {"threadId": "t-own", "title": "This thread"},
            {"threadId": "t-elsewhere", "title": "Another workspace's"},
            {"threadId": "t-auth", "title": "an old name"},
            {"threadId": "t-untitled", "title": "Untitled"},
        ])));
        let refs = resolve(&asked, "t-own", &records());
        let named: Vec<(&str, &str, &str)> = refs.iter().map(|r| (r.id.as_str(), r.title.as_str(), r.summary.as_str())).collect();
        assert_eq!(named, vec![("t-auth", "Fix the login redirect", "Goal"), ("t-untitled", "Untitled", "")]);
        assert_eq!(wire(&refs)[0], json!({"threadId": "t-auth", "title": "Fix the login redirect"}));
    }

    #[test]
    fn the_agent_is_sent_pointers_after_the_words_and_no_history() {
        let refs = resolve(&asked(&request(json!([{"threadId": "t-auth", "title": ""}, {"threadId": "t-bare", "title": ""}]))), "t-own", &records());
        let sent = with_pointers("Do it the way that thread did.".into(), &refs);
        assert!(sent.starts_with("Do it the way that thread did.\n\n[The operator referred to these other threads"));
        assert!(sent.contains("slatectl thread show <id>"));
        assert!(sent.ends_with(
            "- Fix the login redirect (t-auth): Goal\n  State: finished (Redirect kept across sign-in)\n  Repo web: branch feature/login-redirect, cut from main\n  Repo API: branch feature/login-redirect\n- Tidy the sidebar (t-bare)\n  State: waiting on the operator (Which icon?)\n  Repo web: no branch cut yet]"
        ));
        assert!(sent.contains("integration branch"));
        let bare = with_pointers("x".into(), &resolve(&asked(&request(json!([{"threadId": "t-untitled", "title": "Untitled"}]))), "", &records()));
        assert!(bare.ends_with("- Untitled (t-untitled)\n  State: open\n  No repos]"), "{bare}");
        assert!(!sent.contains("{{"));
        assert_eq!(with_pointers("Plain.".into(), &[]), "Plain.");
    }

    #[test]
    fn a_thread_on_another_computer_is_pointed_to_as_its_computer_described_it() {
        let asked = asked(&request(json!([
            {
                "threadId": "t-far",
                "title": "Cache the search index",
                "elsewhere": {
                    "computer": "studio",
                    "summary": "Goal",
                    "state": "finished (Index cached)",
                    "repos": [
                        {"name": "/Users/me/code/web", "branch": "feature/index-cache", "base": "main", "pushed": true},
                        {"name": "api", "branch": "feature/index-cache", "pushed": false, "pushNote": "no upstream access"},
                        {"name": "docs"},
                        {"branch": "no name, dropped"}
                    ]
                }
            },
            {"threadId": "t-vague", "title": "No computer", "elsewhere": {"repos": []}}
        ])));
        // The description rides on the ref, so a queued turn keeps it.
        assert_eq!(asked[0]["elsewhere"]["computer"], "studio");
        assert!(asked[1].get("elsewhere").is_none());

        let refs = resolve(&asked, "t-own", &records());
        assert_eq!(refs.len(), 1, "a ref no record holds and no computer describes is dropped");
        assert_eq!(refs[0].computer.as_deref(), Some("studio"));
        assert_eq!(refs[0].repos.len(), 3);
        assert_eq!(refs[0].repos[0].name, "web");

        let sent = with_pointers("Build on that.".into(), &refs);
        assert!(sent.contains("- Cache the search index (t-far): Goal\n  Runs on studio, another computer"), "{sent}");
        assert!(sent.contains("  Repo web: branch feature/index-cache, cut from main\n    Pushed to origin from studio"));
        assert!(sent.contains("`git fetch origin feature/index-cache`"));
        assert!(sent.contains("    Not pushed from studio (no upstream access)"));
        assert!(sent.contains("  Repo docs: no branch cut yet]"));
        assert!(!sent.contains("{{"));
        // The chip keeps only what it shows.
        assert_eq!(wire(&refs)[0], json!({"threadId": "t-far", "title": "Cache the search index"}));
    }
}
