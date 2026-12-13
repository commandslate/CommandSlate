//! Side chats: questions asked beside a thread's conversation (`/side`,
//! `/btw`), each answered by a fork of the session that the conversation
//! never sees (`side_question`). A side chat keeps its exchanges in the
//! store, so it is still there after a reload or a restart, until the
//! operator removes it; what they choose from it is brought into the thread
//! as a `brought` record.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::threads::WriteError;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE};

/// A side chat's title is its first question, to this many characters.
const TITLE_CHARS: usize = 80;

fn unreadable(e: impl ToString) -> WriteError {
    (ERROR_THREADS_UNREADABLE, e.to_string())
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn exchanges(chat: &Value) -> &[Value] {
    chat.get("exchanges").and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

/// [thread_id]'s side chats, oldest first. An exchange still filed as
/// running whose answer nothing is writing ([answering] by its `sideId`) was
/// cut off by a restart: it reads as stopped.
pub fn list(workspace_dir: &Path, thread_id: &str, answering: &dyn Fn(&str) -> bool) -> Result<Vec<Value>, WriteError> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let mut chats = crate::db::read(&root, |db| crate::db::read_side_chats(db, &workspace, thread_id)).map_err(unreadable)?;
    for chat in &mut chats {
        settle(chat, answering);
    }
    Ok(chats)
}

fn settle(chat: &mut Value, answering: &dyn Fn(&str) -> bool) {
    let Some(all) = chat.get_mut("exchanges").and_then(Value::as_array_mut) else { return };
    for exchange in all {
        if text(exchange, "state") == "running" && !answering(text(exchange, "sideId")) {
            exchange["state"] = "stopped".into();
        }
    }
}

/// Reads one side chat, changes it and stores what [change] leaves, in one
/// write transaction. [change] is given None when the chat is not there.
fn update<R>(
    workspace_dir: &Path,
    thread_id: &str,
    chat_id: &str,
    change: impl FnOnce(Option<Value>) -> Result<(Value, R), WriteError>,
) -> Result<(Value, R), WriteError> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let mut refused = None;
    let done = crate::db::write(&root, |tx| {
        let found = crate::db::read_side_chats(tx, &workspace, thread_id).map_err(|e| e.to_string())?.into_iter().find(|c| text(c, "id") == chat_id);
        match change(found) {
            Ok((chat, out)) => {
                crate::db::put_side_chat(tx, &workspace, thread_id, &chat).map_err(|e| e.to_string())?;
                Ok(Some((chat, out)))
            }
            Err(why) => {
                refused = Some(why);
                Ok(None)
            }
        }
    })
    .map_err(unreadable)?;
    match (done, refused) {
        (Some(done), _) => Ok(done),
        (None, Some(why)) => Err(why),
        (None, None) => Err(unreadable("the side chat was not stored")),
    }
}

fn no_chat(chat_id: &str) -> WriteError {
    (ERROR_BAD_REQUEST, format!("no side chat {chat_id}"))
}

/// A question filed on a side chat, before its answer starts.
pub struct Asked {
    pub chat: Value,
    pub exchange_id: String,
    /// The chat's answered exchanges, which the follow-up carries.
    pub earlier: Vec<(String, String)>,
}

/// A new side chat's title: its first question's words cut short, or the
/// names of its files when it was asked with files alone.
fn title_of(question: &str) -> String {
    let words = crate::link_thread_turns::turn_text(question);
    let said = if words.trim().is_empty() {
        let paths = question.rsplit_once(": ").map_or(question, |(_, paths)| paths);
        let names: Vec<_> = paths.split(", ").filter_map(|p| Path::new(p).file_name()).map(|n| n.to_string_lossy()).collect();
        names.join(", ")
    } else {
        words
    };
    said.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(TITLE_CHARS).collect()
}

/// Files [question] as a running exchange named [side_id] on [chat_id], or
/// on a new side chat when there is none. Refused while the chat's last
/// question is still being answered.
pub fn ask(
    workspace_dir: &Path,
    thread_id: &str,
    chat_id: Option<&str>,
    question: &str,
    side_id: &str,
    answering: &dyn Fn(&str) -> bool,
) -> Result<Asked, WriteError> {
    ask_referring(workspace_dir, thread_id, chat_id, question, side_id, &[], answering)
}

/// [ask] for a question that refers to other threads (tref2): the
/// exchange keeps [refs], the wire's `ThreadRef`s, for the chips under it.
pub fn ask_referring(
    workspace_dir: &Path,
    thread_id: &str,
    chat_id: Option<&str>,
    question: &str,
    side_id: &str,
    refs: &[Value],
    answering: &dyn Fn(&str) -> bool,
) -> Result<Asked, WriteError> {
    let now = crate::threads::dart_utc_now();
    let id = chat_id.map_or_else(|| format!("sc-{:x}", chrono::Utc::now().timestamp_micros()), str::to_string);
    let (chat, (exchange_id, earlier)) = update(workspace_dir, thread_id, &id, |found| {
        let mut chat = match (found, chat_id) {
            (Some(chat), _) => chat,
            (None, Some(_)) => return Err(no_chat(&id)),
            (None, None) => {
                let title = title_of(question);
                json!({"id": id, "title": title, "createdAt": now, "updatedAt": now, "exchanges": []})
            }
        };
        settle(&mut chat, answering);
        if exchanges(&chat).iter().any(|e| text(e, "state") == "running") {
            return Err((ERROR_BAD_REQUEST, "the side chat is still answering: stop it first".into()));
        }
        let earlier = exchanges(&chat)
            .iter()
            .filter(|e| !text(e, "answer").trim().is_empty())
            .map(|e| (text(e, "question").to_string(), text(e, "answer").to_string()))
            .collect();
        let exchange_id = format!("x-{}", exchanges(&chat).len() + 1);
        let mut exchange = json!({"id": exchange_id, "question": question, "answer": "", "state": "running", "at": now, "sideId": side_id});
        if !refs.is_empty() {
            exchange["threadRefs"] = json!(refs);
        }
        chat["exchanges"].as_array_mut().expect("a side chat has exchanges").push(exchange);
        chat["updatedAt"] = now.clone().into();
        Ok((chat, (exchange_id, earlier)))
    })?;
    Ok(Asked { chat, exchange_id, earlier })
}

/// Files how the exchange named [side_id] ended: its [state] (`answered`,
/// `failed` or `stopped`), what was said, and why it failed. None when the
/// chat was removed meanwhile.
pub fn settle_exchange(workspace_dir: &Path, thread_id: &str, chat_id: &str, side_id: &str, state: &str, answer: &str, error: &str) -> Option<Value> {
    update(workspace_dir, thread_id, chat_id, |found| {
        let mut chat = found.ok_or_else(|| no_chat(chat_id))?;
        let all = chat.get_mut("exchanges").and_then(Value::as_array_mut).ok_or_else(|| no_chat(chat_id))?;
        let exchange = all.iter_mut().find(|e| text(e, "sideId") == side_id).ok_or_else(|| no_chat(chat_id))?;
        let fields = exchange.as_object_mut().ok_or_else(|| no_chat(chat_id))?;
        fields.insert("state".into(), state.into());
        fields.insert("answer".into(), answer.into());
        fields.remove("sideId");
        if state == "failed" {
            fields.insert("error".into(), error.into());
        }
        chat["updatedAt"] = crate::threads::dart_utc_now().into();
        Ok((chat, ()))
    })
    .ok()
    .map(|(chat, ())| chat)
}

/// Removes [chat_id], or with None every side chat of the thread.
pub fn remove(workspace_dir: &Path, thread_id: &str, chat_id: Option<&str>) -> Result<usize, WriteError> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    crate::db::write(&root, |tx| crate::db::delete_side_chats(tx, &workspace, thread_id, chat_id).map_err(|e| e.to_string())).map_err(unreadable)
}

/// What bringing [chat] into the thread adds to the conversation: the
/// question and answer of [exchange_id], or of the last answered one, or
/// with [full] every answered exchange. None when nothing was answered.
pub fn text_to_bring(chat: &Value, exchange_id: Option<&str>, full: bool) -> Option<String> {
    let answered: Vec<&Value> = exchanges(chat).iter().filter(|e| !text(e, "answer").trim().is_empty()).collect();
    let chosen: Vec<&Value> = match (full, exchange_id) {
        (true, _) => answered,
        (false, Some(id)) => answered.into_iter().filter(|e| text(e, "id") == id).collect(),
        (false, None) => answered.into_iter().next_back().into_iter().collect(),
    };
    if chosen.is_empty() {
        return None;
    }
    let parts: Vec<String> = chosen
        .iter()
        .map(|e| {
            // The question as a quote, so it reads apart from its answer.
            let quoted: Vec<String> = text(e, "question").trim().lines().map(|l| format!("> {l}")).collect();
            format!("{}\n\n{}", quoted.join("\n"), text(e, "answer").trim())
        })
        .collect();
    Some(parts.join("\n\n"))
}

/// Files [chats], side chats a thread had on another computer (tmove1), on
/// thread [thread_id] here as they were. An exchange still running there is
/// filed stopped: nothing here is answering it.
pub fn put_carried(workspace_dir: &Path, thread_id: &str, chats: &[Value]) -> Result<(), WriteError> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    crate::db::write(&root, |tx| {
        for chat in chats {
            let mut chat = chat.clone();
            settle(&mut chat, &|_| false);
            crate::db::put_side_chat(tx, &workspace, thread_id, &chat).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
    .map_err(unreadable)
}

/// Marks [chat_id] as brought into the thread now, and answers it.
pub fn mark_brought(workspace_dir: &Path, thread_id: &str, chat_id: &str) -> Result<Value, WriteError> {
    update(workspace_dir, thread_id, chat_id, |found| {
        let mut chat = found.ok_or_else(|| no_chat(chat_id))?;
        let now = crate::threads::dart_utc_now();
        let fields: &mut Map<String, Value> = chat.as_object_mut().ok_or_else(|| no_chat(chat_id))?;
        fields.insert("broughtAt".into(), now.into());
        Ok((chat, ()))
    })
    .map(|(chat, ())| chat)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-side-chats-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_side_chat_keeps_its_exchanges_and_a_follow_up_carries_the_answered_ones() {
        let ws = scratch("exchanges");
        let live = |id: &str| id == "side-1" || id == "side-2";
        let first = ask(&ws, "t-1", None, "  Why two\ncaches? ", "side-1", &live).unwrap();
        assert_eq!(first.chat["title"], "Why two caches?");
        assert_eq!(first.exchange_id, "x-1");
        assert!(first.earlier.is_empty());
        let id = first.chat["id"].as_str().unwrap().to_string();
        // One question at a time.
        assert!(ask(&ws, "t-1", Some(&id), "And?", "side-2", &live).is_err());
        let settled = settle_exchange(&ws, "t-1", &id, "side-1", "answered", "One is per thread.", "").unwrap();
        assert_eq!(settled["exchanges"][0]["state"], "answered");
        assert_eq!(settled["exchanges"][0].get("sideId"), None);

        let second = ask(&ws, "t-1", Some(&id), "And the other?", "side-2", &live).unwrap();
        assert_eq!(second.earlier, [("  Why two\ncaches? ".to_string(), "One is per thread.".to_string())]);
        settle_exchange(&ws, "t-1", &id, "side-2", "failed", "", "exit code 1").unwrap();

        // A question that refers to another thread keeps the reference for its chip (tref2).
        let refs = [json!({"threadId": "t-2", "title": "Fix the login redirect"})];
        let third = ask_referring(&ws, "t-1", Some(&id), "Like that one?", "side-3", &refs, &live).unwrap();
        assert_eq!(third.chat["exchanges"][2]["threadRefs"], json!(refs));
        assert_eq!(third.chat["exchanges"][1].get("threadRefs"), None);
        settle_exchange(&ws, "t-1", &id, "side-3", "answered", "Yes.", "").unwrap();

        // Read again from the store, as after a restart.
        let chats = list(&ws, "t-1", &|_| false).unwrap();
        assert_eq!(chats.len(), 1);
        assert_eq!(chats[0]["exchanges"][1]["error"], "exit code 1");
        assert!(list(&ws, "t-2", &|_| false).unwrap().is_empty());
        assert!(ask(&ws, "t-1", Some("sc-none"), "Hello?", "side-3", &live).is_err());

        assert_eq!(remove(&ws, "t-1", Some(&id)).unwrap(), 1);
        assert!(list(&ws, "t-1", &|_| false).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn a_side_chat_is_titled_by_its_words_or_else_its_files() {
        assert_eq!(title_of("Why is this red? — Attached file(s): /ws/dropped/shot.png"), "Why is this red?");
        assert_eq!(title_of("Attached file(s): /ws/dropped/shot.png, /ws/dropped/log.txt"), "shot.png, log.txt");
        assert_eq!(title_of("x".repeat(200).as_str()).chars().count(), TITLE_CHARS);
    }

    #[test]
    fn an_answer_a_restart_cut_off_reads_as_stopped_and_can_be_asked_again() {
        let ws = scratch("restart");
        let asked = ask(&ws, "t-1", None, "Why?", "side-1", &|_| true).unwrap();
        let id = asked.chat["id"].as_str().unwrap().to_string();
        assert_eq!(list(&ws, "t-1", &|_| true).unwrap()[0]["exchanges"][0]["state"], "running");
        // The engine that was answering is gone: nothing writes side-1 now.
        assert_eq!(list(&ws, "t-1", &|_| false).unwrap()[0]["exchanges"][0]["state"], "stopped");
        let again = ask(&ws, "t-1", Some(&id), "Why, again?", "side-1", &|_| false).unwrap();
        assert_eq!(again.exchange_id, "x-2");
        assert_eq!(again.chat["exchanges"][0]["state"], "stopped");
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn bringing_takes_the_last_answer_one_exchange_or_all_of_them() {
        let chat = json!({"id": "sc-1", "title": "Why?", "exchanges": [
            {"id": "x-1", "question": "Why two caches?", "answer": "One is per thread.", "state": "answered"},
            {"id": "x-2", "question": "Never mind", "answer": "", "state": "stopped"},
            {"id": "x-3", "question": "Which is\nbigger?", "answer": "The shared one.\n", "state": "answered"},
        ]});
        assert_eq!(text_to_bring(&chat, None, false).unwrap(), "> Which is\n> bigger?\n\nThe shared one.");
        assert_eq!(text_to_bring(&chat, Some("x-1"), false).unwrap(), "> Why two caches?\n\nOne is per thread.");
        assert_eq!(text_to_bring(&chat, Some("x-2"), false), None);
        let all = text_to_bring(&chat, None, true).unwrap();
        assert_eq!(all, "> Why two caches?\n\nOne is per thread.\n\n> Which is\n> bigger?\n\nThe shared one.");
        assert_eq!(text_to_bring(&json!({"id": "sc-2", "exchanges": []}), None, true), None);
    }

    #[test]
    fn a_side_chat_brought_into_the_thread_says_when() {
        let ws = scratch("brought");
        let asked = ask(&ws, "t-1", None, "Why?", "side-1", &|_| true).unwrap();
        let id = asked.chat["id"].as_str().unwrap().to_string();
        assert!(mark_brought(&ws, "t-1", &id).unwrap()["broughtAt"].is_string());
        assert!(mark_brought(&ws, "t-1", "sc-none").is_err());
        let _ = std::fs::remove_dir_all(&ws);
    }
}
