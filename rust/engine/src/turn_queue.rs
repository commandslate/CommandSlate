// A thread's queued turns (queue2): what the operator sent while its agent
// was on a turn, oldest first, each to go as a turn of its own once the one
// before it ends. They live in the pane's `queued_turns.json`, written
// through a temp file and a rename, so they outlast a reload, a closed
// window and an engine restart, and every window reads the same queue.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::protocol::dart_json;
use crate::workspaces::write_file;

const STORE: &str = "queued_turns.json";

/// One queued turn, as the operator's composer sent it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Queued {
    pub id: String,
    /// What the operator typed, which the transcript keeps.
    pub text: String,
    pub attachments: Vec<String>,
    /// A Codex command the turn stands for, as `chatTurn` takes it.
    pub command: Option<String>,
    pub focus: Option<String>,
    /// What the agent is sent in place of text.
    pub payload: Option<String>,
    pub research: bool,
    /// Diagram mode: the agent is asked to draw it and show it in the chat.
    pub diagram: bool,
    /// The other threads it refers to (tref1), as the wire's `ThreadRef`s.
    pub thread_refs: Vec<Value>,
    /// A transcript record made already, for a line queued behind a Grok
    /// turn by a send that was taken before the queue was the engine's.
    pub record: Option<String>,
    /// Why the last try to send it was refused, until it is tried again.
    pub refused: Option<String>,
}

impl Queued {
    /// The queued turn [m] asks for (`queueTurn`'s fields), under [id].
    pub fn of(id: String, m: &Map<String, Value>) -> Queued {
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(str::to_string);
        Queued {
            id,
            text: text("text").unwrap_or_default().trim().to_string(),
            attachments: m
                .get("attachments")
                .and_then(Value::as_array)
                .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default(),
            command: text("command"),
            focus: text("focus"),
            payload: text("payload"),
            research: m.get("research").and_then(Value::as_bool) == Some(true),
            diagram: m.get("diagram").and_then(Value::as_bool) == Some(true),
            thread_refs: crate::thread_refs::asked(m),
            record: None,
            refused: None,
        }
    }

    /// Whether the queue box may change its words: not a command, a custom
    /// prompt (whose payload is not the words shown) or a slash command.
    pub fn editable(&self) -> bool {
        self.command.is_none() && self.payload.is_none() && !self.text.starts_with('/')
    }

    /// The `chatTurn` request that sends it.
    pub fn turn_request(&self, given: &str, thread_id: &str, now: bool) -> Map<String, Value> {
        let mut m = Map::new();
        m.insert("workspaceDir".into(), json!(given));
        m.insert("threadId".into(), json!(thread_id));
        m.insert("text".into(), json!(self.text));
        m.insert("attachments".into(), json!(self.attachments));
        for (key, value) in [("command", &self.command), ("focus", &self.focus), ("payload", &self.payload)] {
            if let Some(value) = value {
                m.insert(key.into(), json!(value));
            }
        }
        if self.research {
            m.insert("research".into(), json!(true));
        }
        if self.diagram {
            m.insert("diagram".into(), json!(true));
        }
        if !self.thread_refs.is_empty() {
            m.insert("threadRefs".into(), json!(self.thread_refs));
        }
        if now {
            m.insert("now".into(), json!(true));
        }
        m
    }

    /// As a chat read carries it: the queue box's `QueuedTurn`.
    pub fn wire(&self) -> Value {
        let mut out = json!({"id": self.id, "text": self.text, "files": self.attachments});
        for (key, value) in [("command", &self.command), ("focus", &self.focus), ("payload", &self.payload), ("refused", &self.refused)] {
            if let Some(value) = value {
                out[key] = json!(value);
            }
        }
        if self.research {
            out["research"] = json!(true);
        }
        if self.diagram {
            out["diagram"] = json!(true);
        }
        if !self.thread_refs.is_empty() {
            out["threadRefs"] = json!(self.thread_refs);
        }
        out
    }

    fn stored(&self) -> Value {
        let mut out = self.wire();
        if let Value::Object(fields) = &mut out {
            let files = fields.remove("files").unwrap_or_else(|| json!([]));
            fields.insert("attachments".into(), files);
        }
        if let Some(record) = &self.record {
            out["record"] = json!(record);
        }
        out
    }

    fn read(v: &Value) -> Option<Queued> {
        let text = |key: &str| v.get(key).and_then(Value::as_str).map(str::to_string);
        Some(Queued {
            id: text("id")?,
            text: text("text").unwrap_or_default(),
            attachments: v
                .get("attachments")
                .and_then(Value::as_array)
                .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default(),
            command: text("command"),
            focus: text("focus"),
            payload: text("payload"),
            research: v.get("research").and_then(Value::as_bool) == Some(true),
            diagram: v.get("diagram").and_then(Value::as_bool) == Some(true),
            thread_refs: v.as_object().map(crate::thread_refs::asked).unwrap_or_default(),
            record: text("record"),
            refused: text("refused"),
        })
    }
}

/// A new queued turn's id.
pub fn new_id() -> String {
    format!("q-{}", crate::thread_checkpoints::new_turn_id())
}

fn store(pane: &Path) -> PathBuf {
    pane.join(STORE)
}

fn queue_cache() -> &'static std::sync::Mutex<std::collections::HashMap<PathBuf, (Option<(u64, Option<std::time::SystemTime>)>, u64, Vec<Queued>)>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<PathBuf, (Option<(u64, Option<std::time::SystemTime>)>, u64, Vec<Queued>)>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

static QUEUE_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// [pane]'s queued turns, oldest first; none when the file is missing or
/// unreadable.
pub fn read(pane: &Path) -> Vec<Queued> {
    let path = store(pane);
    let stamp = fs::metadata(&path).ok().map(|m| (m.len(), m.modified().ok()));
    let gen = QUEUE_GEN.load(std::sync::atomic::Ordering::Acquire);
    if let Some((s, g, val)) = queue_cache().lock().unwrap_or_else(|e| e.into_inner()).get(&path) {
        if *s == stamp && *g == gen {
            return val.clone();
        }
    }
    let val = if stamp.is_some() {
        fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| match v {
                Value::Array(all) => Some(all.iter().filter_map(Queued::read).collect()),
                _ => None,
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let mut cache = queue_cache().lock().unwrap_or_else(|e| e.into_inner());
    if cache.len() > 128 {
        cache.clear();
    }
    cache.insert(path, (stamp, gen, val.clone()));
    val
}

/// Keeps [queue] as [pane]'s, the file gone when it is empty.
pub fn write(pane: &Path, queue: &[Queued]) -> Result<(), String> {
    let file = store(pane);
    let res = if queue.is_empty() {
        match fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", file.display())),
            _ => Ok(()),
        }
    } else {
        let all = Value::Array(queue.iter().map(Queued::stored).collect());
        write_file(&file, &dart_json(&all)).map_err(|(_, why)| why)
    };
    QUEUE_GEN.fetch_add(1, std::sync::atomic::Ordering::Release);
    res
}

/// What the queue box asked to change.
pub enum Change {
    Edit { id: String, text: String },
    Move { id: String, to: usize },
    Remove { id: String },
}

/// [queue] with [change] made: an edit that empties a turn with no files
/// removes it. Err when the turn is gone or may not be edited.
pub fn change(queue: &mut Vec<Queued>, change: Change) -> Result<(), String> {
    let at = |queue: &[Queued], id: &str| queue.iter().position(|q| q.id == id).ok_or_else(|| "that message is no longer queued".to_string());
    match change {
        Change::Edit { id, text } => {
            let i = at(queue, &id)?;
            if !queue[i].editable() {
                return Err("that message is a command, so its words are not edited".into());
            }
            let words = text.trim().to_string();
            if words.is_empty() && queue[i].attachments.is_empty() {
                queue.remove(i);
                return Ok(());
            }
            let turn = &mut queue[i];
            turn.text = words;
            // A record made already holds the old words.
            turn.record = None;
            turn.refused = None;
        }
        Change::Move { id, to } => {
            let from = at(queue, &id)?;
            let turn = queue.remove(from);
            let to = to.min(queue.len());
            queue.insert(to, turn);
        }
        Change::Remove { id } => {
            let i = at(queue, &id)?;
            queue.remove(i);
        }
    }
    Ok(())
}

/// The words a transcript [record] keeps, for a line queued with one.
pub fn record_text(record: &str) -> String {
    serde_json::from_str::<Value>(record).ok().and_then(|v| v.get("text").and_then(Value::as_str).map(str::to_string)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn turn(id: &str, text: &str) -> Queued {
        Queued { id: id.into(), text: text.into(), ..Queued::default() }
    }

    #[test]
    fn a_queue_is_kept_whole_in_order_and_its_file_goes_once_it_is_empty() {
        let dir = std::env::temp_dir().join(format!("cs-turn-queue-{}", new_id()));
        let mut first = turn("a", "first");
        first.attachments = vec!["/tmp/x.png".into()];
        first.research = true;
        let mut second = turn("b", "/review");
        second.command = Some("review".into());
        second.focus = Some("the diff".into());
        second.refused = Some("the agent is still on a turn".into());
        let mut third = turn("c", "third");
        third.diagram = true;
        third.thread_refs = vec![json!({"threadId": "t-1", "title": "Fix the login redirect"})];
        third.record = Some(r#"{"text":"third"}"#.into());
        write(&dir, &[first.clone(), second.clone(), third.clone()]).unwrap();

        assert_eq!(read(&dir), vec![first, second, third]);
        write(&dir, &[]).unwrap();
        assert!(!dir.join(STORE).exists());
        assert!(read(&dir).is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_queue_box_edits_moves_and_removes_by_id() {
        let mut q = vec![turn("a", "one"), turn("b", "two"), turn("c", "three")];
        change(&mut q, Change::Move { id: "c".into(), to: 0 }).unwrap();
        assert_eq!(q.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["c", "a", "b"]);
        change(&mut q, Change::Move { id: "c".into(), to: 99 }).unwrap();
        assert_eq!(q.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
        q[0].refused = Some("no".into());
        change(&mut q, Change::Edit { id: "a".into(), text: " uno ".into() }).unwrap();
        assert_eq!((q[0].text.as_str(), q[0].refused.clone()), ("uno", None));
        change(&mut q, Change::Edit { id: "b".into(), text: "  ".into() }).unwrap();
        change(&mut q, Change::Remove { id: "a".into() }).unwrap();
        assert_eq!(q.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(), ["c"]);
        assert!(change(&mut q, Change::Remove { id: "a".into() }).is_err());
        let mut command = turn("d", "/init");
        command.command = Some("init".into());
        q.push(command);
        assert!(change(&mut q, Change::Edit { id: "d".into(), text: "x".into() }).is_err());
    }
}
