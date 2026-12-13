// The read's half of the thread context card (ctx1): `readThreadChat`'s
// threadContext, the thread's standing brief as its record holds it (its
// context, attachments, ticket and ticket_url). And the setup card's "Install
// packages" (card1, `installSetupPackages`). The step cards themselves are
// folded in `chat_cards`.

use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::*;

/// The most characters the folded card's one line keeps (`contextSummaryLine`'s maxChars).
const SUMMARY_CHARS: usize = 80;

/// `contextSummaryLine`: the first meaningful line of [context] for the
/// folded card, skipping blank lines and markdown images so a brief opening
/// with a screenshot is not summarised as a path.
pub(crate) fn summary_line(context: &str) -> String {
    for raw in context.split('\n') {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("![") {
            continue;
        }
        // Heading, bullet and quote markers off; the words after are the summary.
        static MARKS: OnceLock<[regex::Regex; 3]> = OnceLock::new();
        let marks = MARKS.get_or_init(|| [r"^#{1,6}\s*", r"^[-*+]\s+", r"^>\s*"].map(|p| regex::Regex::new(p).unwrap()));
        let mut text = line.to_string();
        for mark in marks {
            text = mark.replace(&text, "").into_owned();
        }
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        // A brief is prose, so characters stand in for UTF-16 units.
        let chars: Vec<char> = text.chars().collect();
        if chars.len() <= SUMMARY_CHARS {
            return text.to_string();
        }
        let cut: String = chars[..SUMMARY_CHARS - 1].iter().collect();
        return format!("{}...", cut.trim_end());
    }
    String::new()
}

/// The `threadContext` [record] gives: its prose, attachments and ticket, or
/// None when it has none of them.
pub(crate) fn thread_context(record: &Map<String, Value>) -> Option<Value> {
    let text = |k: &str| record.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let context = text("context").unwrap_or_default();
    let attachments: Vec<&str> = record
        .get("attachments")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .collect();
    let ticket = text("ticket");
    if context.is_empty() && attachments.is_empty() && ticket.is_none() {
        return None;
    }
    let mut c = json!({ "context": context });
    if !context.is_empty() {
        c["summary"] = json!(summary_line(context));
    }
    if !attachments.is_empty() {
        c["attachments"] = json!(attachments);
    }
    if let Some(ticket) = ticket {
        c["ticket"] = json!(ticket);
        if let Some(url) = text("ticket_url") {
            c["ticketUrl"] = json!(url);
        }
    }
    Some(c)
}

/// The workspace [target]'s thread dir is in: the workspace's own, or
/// `threads/<id>` under it (as `chat_workspace` reads it).
fn workspace_of(target: &ChatTarget) -> Option<&Path> {
    if target.thread_dir.ends_with(Path::new("threads").join(&target.thread_id)) {
        target.thread_dir.parent().and_then(Path::parent)
    } else {
        Some(target.thread_dir.as_path())
    }
}

/// [target]'s record in its workspace's thread list.
fn thread_record(target: &ChatTarget) -> Option<Value> {
    let records = threads::read_threads(workspace_of(target)?).ok()?;
    records.into_iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(target.thread_id.as_str()))
}

impl Engine {
    /// `readThreadChat`'s threadContext for [target], from its record, read
    /// again only when the workspace's thread list changed: a watch asks
    /// on every poll.
    pub(super) fn chat_cards_reply(&self, reply: &mut Value, target: &ChatTarget, known_stamp: Option<Option<i64>>) {
        type Seen = HashMap<(PathBuf, String), (Option<i64>, Option<Value>)>;
        static SEEN: OnceLock<Mutex<Seen>> = OnceLock::new();
        let Some(ws) = workspace_of(target) else { return };
        let stamp = known_stamp.unwrap_or_else(|| threads::threads_version(ws));
        let key = (ws.to_path_buf(), target.thread_id.clone());
        let seen = SEEN.get_or_init(Default::default);
        let held = seen.locked().get(&key).filter(|(at, _)| stamp.is_some() && *at == stamp).map(|(_, c)| c.clone());
        let context = held.unwrap_or_else(|| {
            let context = thread_record(target).and_then(|r| r.as_object().and_then(thread_context));
            let mut seen = seen.locked();
            if seen.len() > 64 {
                seen.clear();
            }
            seen.insert(key, (stamp, context.clone()));
            context
        });
        if let Some(context) = context {
            reply["threadContext"] = context;
        }
    }

    /// `installSetupPackages`: a setup card's "Install packages", run in one
    /// of the thread's checkouts. Replies
    /// setupInstalled, its note saying why it did not finish, if it did not.
    pub(super) async fn install_setup_packages(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let dir = m.get("directory").and_then(Value::as_str).unwrap_or_default().to_string();
        let data_root = PathBuf::from(&self.config.data_root);
        let workspace = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let answer = match self.chat_target(m).await {
            Err(e) => Err(e),
            Ok(target) => {
                tokio::task::spawn_blocking(move || {
                    let mut roots: Vec<String> = thread_record(&target)
                        .map(|r| crate::link_chat_feed::browse_roots(&r))
                        .unwrap_or_default()
                        .into_iter()
                        .map(|r| r.dir)
                        .collect();
                    // A thread with no worktrees of its own works in the workspace's folders.
                    roots.extend(crate::link_thread_plan::workspace_folders(&data_root, &workspace).unwrap_or_default());
                    // Only inside one of the thread's own checkouts.
                    let inside = |root: &str| {
                        let (root, dir) = (Path::new(root), Path::new(&dir));
                        match (root.canonicalize(), dir.canonicalize()) {
                            (Ok(r), Ok(d)) => d.starts_with(r),
                            _ => false,
                        }
                    };
                    if dir.is_empty() || !roots.iter().any(|r| inside(r)) {
                        return Err((ERROR_BAD_REQUEST, "that folder is not one of the thread's checkouts".to_string()));
                    }
                    let mut reply = json!({ "type": "setupInstalled" });
                    if let Some(note) = crate::worktree_setup::install_dependencies(&dir) {
                        reply["note"] = json!(note);
                    }
                    Ok(reply)
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_summary_is_the_first_line_with_words() {
        assert_eq!(summary_line("\n![shot](/a.png)\n## Fix the *login* loop\nmore"), "Fix the *login* loop");
        assert_eq!(summary_line("- first item"), "first item");
        assert_eq!(summary_line("> quoted"), "quoted");
        assert_eq!(summary_line("#######seven"), "#seven");
        assert_eq!(summary_line("#\n\nwords"), "words");
        assert_eq!(summary_line(""), "");
        let long = "a".repeat(100);
        assert_eq!(summary_line(&long), format!("{}...", "a".repeat(79)));
    }

    #[test]
    fn the_context_carries_the_brief_its_files_and_its_ticket() {
        let record =
            json!({ "id": "t1", "context": "  # Ship it\nbody ", "attachments": ["/d/a.png"], "ticket": "ENG-4", "ticket_url": "https://x/ENG-4" });
        assert_eq!(
            thread_context(record.as_object().unwrap()),
            Some(
                json!({ "context": "# Ship it\nbody", "summary": "Ship it", "attachments": ["/d/a.png"], "ticket": "ENG-4", "ticketUrl": "https://x/ENG-4" })
            )
        );
        let ticket_only = json!({ "ticket": "ENG-5" });
        assert_eq!(thread_context(ticket_only.as_object().unwrap()), Some(json!({ "context": "", "ticket": "ENG-5" })));
        assert_eq!(thread_context(json!({ "context": "  " }).as_object().unwrap()), None);
    }
}
