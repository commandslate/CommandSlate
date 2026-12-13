//! A teammate's standing proposal for a client on this machine (tprop1):
//! the thread its latest proposing reply holds and what became of it.
//! Tickets are not here: a teammate proposes one through the Issues plugin's
//! `propose_ticket`, and the plugin shows and files it.
//!
//! What became of one is kept in `team/<id>/proposals.json`, by proposal id,
//! so a dismissed card stays dismissed after a restart. A proposal being
//! acted on is claimed in memory first, so two presses, or two windows,
//! start one thread.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::protocol::dart_json;
use crate::sync::Locked;
use crate::team::{self, ChatView, Teammate, ThreadProposal};
use crate::workspaces::write_file;

/// The most outcomes a teammate's file keeps; older ones fall off.
const KEPT: usize = 100;

fn file(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    workspace_dir.join("team").join(teammate_id).join("proposals.json")
}

/// Now, as the outcomes and the team record write it.
pub fn now_iso() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

/// What became of each of [teammate_id]'s proposals, by id.
pub fn settled(workspace_dir: &Path, teammate_id: &str) -> Map<String, Value> {
    std::fs::read_to_string(file(workspace_dir, teammate_id))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.get("settled").and_then(Value::as_object).cloned())
        .unwrap_or_default()
}

/// Records [outcome] (`dismissed`, `started`) for proposal [id], with what
/// it made.
pub fn settle(workspace_dir: &Path, teammate_id: &str, id: &str, outcome: &str, made: Map<String, Value>) -> Result<(), String> {
    let mut all = settled(workspace_dir, teammate_id);
    let mut entry = made;
    entry.insert("outcome".into(), json!(outcome));
    entry.insert("at".into(), json!(now_iso()));
    all.remove(id);
    all.insert(id.to_string(), Value::Object(entry));
    // Oldest first by `at`, so the cap drops the oldest.
    let mut list: Vec<(String, Value)> = all.into_iter().collect();
    list.sort_by(|a, b| a.1["at"].as_str().cmp(&b.1["at"].as_str()));
    let start = list.len().saturating_sub(KEPT);
    let kept: Map<String, Value> = list.into_iter().skip(start).collect();
    write_file(&file(workspace_dir, teammate_id), &dart_json(&json!({"settled": kept}))).map_err(|(_, e)| e)
}

/// The proposals being acted on now, by workspace, teammate and id.
static CLAIMS: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn claim_key(workspace_dir: &Path, teammate_id: &str, id: &str) -> String {
    format!("{}\n{teammate_id}\n{id}", workspace_dir.to_string_lossy())
}

/// Takes proposal [id] to act on; false when it is already taken.
pub fn claim(workspace_dir: &Path, teammate_id: &str, id: &str) -> bool {
    CLAIMS.locked().get_or_insert_with(HashSet::new).insert(claim_key(workspace_dir, teammate_id, id))
}

pub fn release(workspace_dir: &Path, teammate_id: &str, id: &str) {
    if let Some(claims) = CLAIMS.locked().as_mut() {
        claims.remove(&claim_key(workspace_dir, teammate_id, id));
    }
}

/// Proposal [id] of teammate [teammate_id] is being acted on (claimed, not yet released).
pub fn claimed(workspace_dir: &Path, teammate_id: &str, id: &str) -> bool {
    CLAIMS.locked().as_ref().is_some_and(|c| c.contains(&claim_key(workspace_dir, teammate_id, id)))
}

// An outside agent's own chat with a teammate (`team::scoped_id`). It is
// never the operator's chat, so nothing in it is a card or files anything:
// its thread proposal is settled as `outside` once the agent collects it, a
// `propose_ticket` is kept for the agent rather than filed, and its
// questions are the agent's to answer.

/// Ticket proposals kept in an outside agent's chat, one JSON line each,
/// waiting for the agent: `team/<scoped id>/outside-tickets.jsonl`.
const OUTSIDE_TICKETS: &str = "outside-tickets.jsonl";

/// What an outside agent's message to a teammate starts with, in its chat
/// and transcript, so the teammate and the operator both see who asked and
/// where the reply goes.
pub fn outside_turn_prefix(agent: &str) -> String {
    format!(
        "[Message from {agent}, an outside agent working with the developer. Your reply, any thread proposal and any question go back to {agent}, not to the developer; it answers your questions and decides what to start.]"
    )
}

/// How much of the operator's chat an outside agent's new chat starts with.
const CONTEXT_MAX: usize = 6000;

/// The operator's own chat with the teammate ([messages], as a read shows
/// them), for the first turn of an outside agent's chat with it: its last
/// words, oldest first, capped. None when they never talked.
pub fn operator_context(messages: &[Value]) -> Option<String> {
    let mut kept: Vec<String> = Vec::new();
    let mut used = 0;
    for m in messages.iter().rev() {
        let who = match m.get("kind").and_then(Value::as_str) {
            Some("user") | Some("relay") => "Developer",
            Some("assistant") => "You",
            _ => continue,
        };
        let said = m.get("text").and_then(Value::as_str).unwrap_or_default().trim();
        if said.is_empty() {
            continue;
        }
        let line = format!("{who}: {said}");
        let size = line.chars().count();
        if used + size > CONTEXT_MAX {
            if kept.is_empty() {
                kept.push(format!("{who}: …{}", said.chars().rev().take(CONTEXT_MAX).collect::<Vec<_>>().into_iter().rev().collect::<String>()));
            }
            break;
        }
        used += size;
        kept.push(line);
    }
    if kept.is_empty() {
        return None;
    }
    kept.reverse();
    Some(format!(
        "[For context only: the end of your own chat with the developer, which this chat is apart from. Nothing in it is asked of you here.]\n{}\n[End of context.]",
        kept.join("\n\n")
    ))
}

fn tickets_file(workspace_dir: &Path, chat_id: &str) -> PathBuf {
    workspace_dir.join("team").join(chat_id).join(OUTSIDE_TICKETS)
}

/// The tickets file of [chat_id], open and held under an exclusive lock:
/// the teammate's relay server writes it and the engine takes from it,
/// two processes.
fn locked_tickets(workspace_dir: &Path, chat_id: &str) -> std::io::Result<std::fs::File> {
    let file = tickets_file(workspace_dir, chat_id);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let f = std::fs::OpenOptions::new().read(true).append(true).create(true).open(file)?;
    f.lock()?;
    Ok(f)
}

/// Keeps a ticket the teammate proposed in outside agent chat [chat_id]
/// for the agent's next cs_team_ask; nothing is filed.
pub fn capture_ticket(workspace_dir: &Path, chat_id: &str, arguments: &Map<String, Value>) -> Result<(), String> {
    capture_proposal(workspace_dir, chat_id, "ticket", "", "", arguments)
}

/// Keeps what a plugin tool that proposes [kind] was called with in outside
/// agent chat [chat_id], for the agent's next cs_team_ask; nothing reaches
/// the plugin.
pub fn capture_proposal(
    workspace_dir: &Path,
    chat_id: &str,
    kind: &str,
    plugin: &str,
    tool: &str,
    arguments: &Map<String, Value>,
) -> Result<(), String> {
    use std::io::Write;
    let mut f = locked_tickets(workspace_dir, chat_id).map_err(|e| e.to_string())?;
    let mut line = json!({"kind": kind, "arguments": arguments, "at": now_iso()});
    if !plugin.is_empty() {
        line["plugin"] = json!(plugin);
        line["tool"] = json!(tool);
    }
    f.write_all(format!("{line}\n").as_bytes()).map_err(|e| e.to_string())
}

/// The tickets kept in [chat_id] since the last take, emptied.
pub fn take_tickets(workspace_dir: &Path, chat_id: &str) -> Vec<Value> {
    use std::io::Read;
    if !tickets_file(workspace_dir, chat_id).exists() {
        return Vec::new();
    }
    let Ok(mut f) = locked_tickets(workspace_dir, chat_id) else { return Vec::new() };
    let mut text = String::new();
    if f.read_to_string(&mut text).is_err() || f.set_len(0).is_err() {
        return Vec::new();
    }
    text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()).collect()
}

/// The questions a teammate's reply asks: each numbered `**Qn - title**`
/// round of a deep dive with its options and recommended answer, else the
/// last line of prose when it ends in a question mark.
pub fn questions_in(reply: &str) -> Vec<Value> {
    static Q: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let q = Q.get_or_init(|| regex::Regex::new(r"(?m)^\s*(?:[-*]\s*)?\*\*Q(\d+)\s*[-–—:.]\s*([^*]+?)\*\*\s*:?\s*(.*)$").unwrap());
    let lines: Vec<&str> = reply.lines().collect();
    let mut out = Vec::new();
    let starts: Vec<usize> = (0..lines.len()).filter(|&i| q.is_match(lines[i])).collect();
    for (n, &at) in starts.iter().enumerate() {
        let caps = q.captures(lines[at]).unwrap();
        let end = starts.get(n + 1).copied().unwrap_or(lines.len());
        let mut question = caps[3].trim().to_string();
        let mut recommended = None;
        let mut options: Vec<String> = Vec::new();
        for line in &lines[at + 1..end] {
            let t = line.trim();
            if t.is_empty() {
                continue;
            }
            let lower = t.trim_start_matches(['*', '_']).to_lowercase();
            if lower.starts_with("recommended") {
                let said = t.split_once(':').map(|(_, r)| r).unwrap_or("").trim_matches(['*', '_', ' ']).to_string();
                recommended = Some(said);
            } else if let Some(option) = t.strip_prefix("- ").or_else(|| t.strip_prefix("* ")) {
                options.push(option.trim().to_string());
            } else if recommended.is_none() {
                if !question.is_empty() {
                    question.push(' ');
                }
                question.push_str(t);
            }
        }
        let mut entry = json!({"id": format!("Q{}", &caps[1]), "title": caps[2].trim(), "question": question});
        if !options.is_empty() {
            entry["options"] = json!(options);
        }
        if let Some(r) = recommended.filter(|r| !r.is_empty()) {
            entry["recommended"] = json!(r);
        }
        out.push(entry);
    }
    if out.is_empty() && team::asks_a_question(reply) {
        if let Some(last) = reply.lines().map(str::trim).rfind(|l| !l.is_empty() && !l.starts_with("```")) {
            out.push(json!({"id": "Q1", "question": last.trim_matches(['*', '_'])}));
        }
    }
    out
}

/// The standing proposal in [view]: its id and thread block.
pub struct Standing(String, ThreadProposal);

impl Standing {
    pub fn of(view: &ChatView) -> Option<Standing> {
        view.thread().map(|t| Standing(team::thread_id(&t), t))
    }

    pub fn id(&self) -> &str {
        &self.0
    }

    pub fn thread(&self) -> &ThreadProposal {
        &self.1
    }
}

/// The thread of [t]'s record titled [title], when it started one.
fn started_thread(t: &Teammate, title: &str) -> Option<String> {
    t.threads
        .iter()
        .find(|x| x.get("title").and_then(Value::as_str) == Some(title))
        .and_then(|x| x.get("threadId").and_then(Value::as_str))
        .map(String::from)
}

/// The `proposal` of `teammateChat`: [view]'s standing proposal with what
/// became of it, or None when there is none, it was dismissed, or its
/// thread has started.
pub fn desk_json(workspace_dir: &Path, t: &Teammate, view: &ChatView) -> Option<Value> {
    let standing = Standing::of(view)?;
    let id = standing.id().to_string();
    let done = settled(workspace_dir, &t.id);
    let outcome = done.get(&id);
    let said = |key: &str| outcome.and_then(|o| o.get(key)).and_then(Value::as_str);
    if said("outcome") == Some("dismissed") {
        return None;
    }
    let p = standing.thread();
    let mut m = Map::new();
    m.insert("id".into(), json!(id));
    m.insert("title".into(), json!(p.title));
    m.insert("kind".into(), json!("thread"));
    m.insert("brief".into(), json!(p.brief));
    for (key, value) in [("repo", &p.repo), ("branch", &p.branch)] {
        if !value.is_empty() {
            m.insert(key.into(), json!(value));
        }
    }
    let thread = said("threadId").map(String::from).or_else(|| started_thread(t, &p.title));
    let status = match (claimed(workspace_dir, &t.id, &id), &thread) {
        (true, _) => "working",
        // A started thread's card has done its work.
        (false, Some(_)) => return None,
        (false, None) => "proposed",
    };
    m.insert("status".into(), json!(status));
    Some(Value::Object(m))
}

/// Clears [view]'s standing proposal once it is settled, so the Team's
/// presence stops showing it as waiting.
pub fn forget_settled(workspace_dir: &Path, t: &Teammate, view: &mut ChatView) {
    let Some(standing) = Standing::of(view) else { return };
    let done = settled(workspace_dir, &t.id);
    if done.contains_key(standing.id()) || started_thread(t, &standing.thread().title).is_some() {
        view.forget_proposal();
    }
}

/// The workspace folders [names] mean, in order and
/// each once; a name matches a path or a folder name, in any case.
pub fn resolve_repos(names: &[String], folders: &[String]) -> Vec<String> {
    let key = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let mut kept: Vec<String> = Vec::new();
    for name in names {
        let wanted = key(name.trim());
        if wanted.is_empty() {
            continue;
        }
        let found = folders
            .iter()
            .find(|f| key(f) == wanted)
            .or_else(|| folders.iter().find(|f| crate::link_snapshot::folder_leaf(f).to_lowercase() == wanted));
        if let Some(f) = found {
            if !kept.contains(f) {
                kept.push(f.clone());
            }
        }
    }
    kept
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_claim_is_taken_once_until_released() {
        let ws = Path::new("/ws-claims");
        assert!(claim(ws, "m", "p"));
        assert!(!claim(ws, "m", "p"));
        release(ws, "m", "p");
        assert!(claim(ws, "m", "p"));
        release(ws, "m", "p");
    }

    #[test]
    fn a_dismissed_proposal_stays_dismissed() {
        let ws = std::env::temp_dir().join(format!("cs-props-{}", std::process::id()));
        std::fs::create_dir_all(&ws).unwrap();
        settle(&ws, "m", "t:0:abc", "dismissed", Map::new()).unwrap();
        assert_eq!(settled(&ws, "m")["t:0:abc"]["outcome"], "dismissed");
        let _ = std::fs::remove_dir_all(&ws);
    }

    /// No ticket is lost: what the relay writes while the engine takes is
    /// either taken now or kept for the next take, never both or neither.
    #[test]
    fn tickets_kept_in_an_agents_chat_are_each_taken_once() {
        let ws = std::env::temp_dir().join(format!("cs-props-tickets-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ws);
        let chat = team::scoped_id("m1", "agent1");
        let writers: Vec<_> = (0..4)
            .map(|w| {
                let (ws, chat) = (ws.clone(), chat.clone());
                std::thread::spawn(move || {
                    for n in 0..25 {
                        let args = json!({"title": format!("{w}-{n}")}).as_object().cloned().unwrap();
                        capture_ticket(&ws, &chat, &args).unwrap();
                    }
                })
            })
            .collect();
        let mut taken = Vec::new();
        while writers.iter().any(|w| !w.is_finished()) {
            taken.extend(take_tickets(&ws, &chat));
        }
        for w in writers {
            w.join().unwrap();
        }
        taken.extend(take_tickets(&ws, &chat));
        let mut titles: Vec<String> = taken.iter().map(|t| t["arguments"]["title"].as_str().unwrap().to_string()).collect();
        titles.sort();
        titles.dedup();
        assert_eq!((taken.len(), titles.len()), (100, 100));
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn repos_resolve_by_path_or_folder_name() {
        let folders = vec!["/r/App".to_string(), "/r/site".to_string()];
        assert_eq!(resolve_repos(&["app".into(), "/r/site/".into(), "nope".into(), "APP".into()], &folders), folders);
    }
}
