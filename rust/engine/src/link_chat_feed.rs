// A thread's director chat over the phone link, read live and typed into.
//
// Read from the engine's chat pipe session (attached as one more client with
// its own cursor) and the app's transcript, read only. A line in both shares
// one id. The link's cursor is `<workspace dir>/link/cursor.json`, so seqs
// only grow. Message text is never logged.

use std::collections::HashSet;
use std::path::Path;

use serde_json::Value;

use crate::chat::dart_trim;
use crate::link_chat::{Root, Unavailable};
use crate::link_thread_work::{folder_leaf, worktrees_of};
use crate::threads::{read_threads, ChatTarget};
use crate::transcript::{Record, RecordKind};
use crate::worktrees::normalize_folder;

use crate::threads::CHAT_PROVIDERS;
/// A thread naming one is moved to Claude Code.
const REMOVED_HARNESSES: [&str; 4] = ["kimi", "cursor", "opencode", "deepseek"];

/// `LineSplitter.convert`: `\n`, `\r\n` and a lone `\r` end a line.
pub fn dart_lines(text: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'\n' => {
                out.push(&text[start..i]);
                start = i + 1;
            }
            b'\r' => {
                out.push(&text[start..i]);
                if bytes.get(i + 1) == Some(&b'\n') {
                    i += 1;
                }
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if start < text.len() {
        out.push(&text[start..]);
    }
    out
}

// Where a chat is.

#[derive(Clone, Debug)]
pub struct Target {
    pub chat: ChatTarget,
    pub roots: Vec<Root>,
}

/// Each folder's worktree when it is on disk, else the
/// folder, then the worktrees; one per repo name.
pub fn browse_roots(record: &Value) -> Vec<Root> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut add = |dir: &str, folder: &str| {
        let name = folder_leaf(folder);
        if name.is_empty() || !seen.insert(name.to_lowercase()) {
            return;
        }
        out.push(Root { dir: dir.into(), name });
    };
    let worktrees = worktrees_of(record);
    let folders: Vec<&str> =
        record.get("folders").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    for folder in folders {
        let want = normalize_folder(folder);
        let w = worktrees.iter().find(|w| w.folder == want).map(|w| &w.path);
        match w {
            Some(w) if !w.is_empty() && Path::new(w).is_dir() => add(w, folder),
            _ => add(folder, folder),
        }
    }
    for w in &worktrees {
        add(&w.path, &w.folder);
    }
    out
}

/// Where [thread]'s chat is on the workspace at [root], or
/// why the phone cannot have it. Writes nothing.
pub fn resolve_link_chat(root: &Path, thread: &str) -> Result<Target, Unavailable> {
    let records = read_threads(root).map_err(|_| Unavailable::Unavailable)?;
    let record = records
        .iter()
        .filter(|r| {
            let nonempty = |k: &str| r.get(k).and_then(Value::as_str).is_some_and(|s| !s.is_empty());
            nonempty("id") && nonempty("dir")
        })
        .rfind(|r| r.get("id").and_then(Value::as_str) == Some(thread))
        .ok_or(Unavailable::NotFound)?;
    let thread_dir = if record.get("dir").and_then(Value::as_str) == Some(".") { root.to_path_buf() } else { root.join("threads").join(thread) };
    let chat_for = |provider: &str| ChatTarget { thread_id: thread.into(), thread_dir: thread_dir.clone(), provider: provider.into() };
    // The most recently written transcript is the provider in use: a provider
    // switch does not always write the record.
    let mut newest: Option<(std::time::SystemTime, &str)> = None;
    for p in CHAT_PROVIDERS {
        if let Ok(modified) = std::fs::metadata(chat_for(p).transcript()).and_then(|m| m.modified()) {
            if newest.is_none_or(|(t, _)| modified > t) {
                newest = Some((modified, p));
            }
        }
    }
    let provider = match newest {
        Some((_, p)) => p.to_string(),
        None => match record.get("provider").and_then(Value::as_str).map(dart_trim) {
            Some(p) if REMOVED_HARNESSES.contains(&p) => "claude".into(),
            Some(p) => p.to_string(),
            None => "claude".into(),
        },
    };
    if !CHAT_PROVIDERS.contains(&provider.as_str()) {
        return Err(Unavailable::ProviderUnsupported);
    }
    let target = Target { chat: chat_for(&provider), roots: browse_roots(record) };
    if crate::providers::per_turn(&provider) && !has_raw_lines(&target.chat.transcript()) {
        // ACP logs only cursor records (Grok's app, every Antigravity chat),
        // so with no real line there is nothing to parse.
        return Err(Unavailable::ProviderUnsupported);
    }
    Ok(target)
}

fn has_raw_lines(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let text = String::from_utf8_lossy(&bytes);
    dart_lines(&text).into_iter().any(|l| {
        Record::try_parse(l)
            .is_some_and(|r| r.kind == RecordKind::Raw && r.line.as_deref().is_some_and(|line| !line.is_empty() && !line.contains("\"jsonrpc\"")))
    })
}

// The link's own cursor.

// The plugin.

// One subscribed thread.
