//! A teammate's memory (tmem1): two plain markdown files in its folder,
//! `team/<id>/SOUL.md` (what it is for, in its own words) and
//! `team/<id>/MEMORY.md` (what a later chat needs to know). Both go into its
//! brief when a chat starts; the teammate changes them with the `remember`
//! tool and the operator reads and edits them on its Home.
//!
//! Every write keeps the text it replaced under `team/<id>/memory-history/`,
//! newest last, so a change (the teammate's, the operator's or a tidy-up) is
//! one undo away. An outside agent's chat with a teammate shares the
//! teammate's memory but never writes it.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::team::scope_of;

/// The two files.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Which {
    Soul,
    Memory,
}

impl Which {
    pub fn parse(name: &str) -> Option<Which> {
        match name.trim().to_ascii_lowercase().as_str() {
            "soul" | "soul.md" => Some(Which::Soul),
            "memory" | "memory.md" => Some(Which::Memory),
            _ => None,
        }
    }

    pub fn file_name(self) -> &'static str {
        match self {
            Which::Soul => "SOUL.md",
            Which::Memory => "MEMORY.md",
        }
    }

    fn key(self) -> &'static str {
        match self {
            Which::Soul => "soul",
            Which::Memory => "memory",
        }
    }
}

/// The most a file may hold. A brief carries it whole, so it is kept short.
pub const MAX_CHARS: usize = 16_000;

/// How many earlier versions of each file are kept for undo.
const HISTORY_KEPT: usize = 20;

const HISTORY_DIR: &str = "memory-history";

/// What a brief is given: each file's path and text.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Memory {
    pub soul_path: String,
    pub soul: String,
    pub memory_path: String,
    pub memory: String,
}

/// Whether [id] names a folder of its own under `team/`: no separator, no
/// parent step, nothing a file name cannot hold.
fn safe_id(id: &str) -> bool {
    !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']) && !id.contains("..")
}

/// The teammate a chat id belongs to: an outside agent's chat is its teammate's.
fn owner(chat_id: &str) -> Result<&str, String> {
    let mate = scope_of(chat_id).0;
    if safe_id(mate) {
        Ok(mate)
    } else {
        Err(format!("no teammate {chat_id}"))
    }
}

fn mate_dir(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    workspace_dir.join("team").join(teammate_id)
}

/// Where [which] of chat [chat_id]'s teammate is kept.
pub fn path(workspace_dir: &Path, chat_id: &str, which: Which) -> Result<PathBuf, String> {
    Ok(mate_dir(workspace_dir, owner(chat_id)?).join(which.file_name()))
}

fn read_one(file: &Path) -> String {
    let text = fs::read_to_string(file).unwrap_or_default().replace("\r\n", "\n");
    cut(text.trim_end())
}

/// [text] at most [MAX_CHARS] characters, cut on a character boundary.
fn cut(text: &str) -> String {
    match text.char_indices().nth(MAX_CHARS) {
        Some((at, _)) => text[..at].to_string(),
        None => text.to_string(),
    }
}

/// Both files of chat [chat_id]'s teammate, empty where missing.
pub fn read(workspace_dir: &Path, chat_id: &str) -> Result<Memory, String> {
    let soul = path(workspace_dir, chat_id, Which::Soul)?;
    let memory = path(workspace_dir, chat_id, Which::Memory)?;
    Ok(Memory {
        soul: read_one(&soul),
        memory: read_one(&memory),
        soul_path: soul.to_string_lossy().into_owned(),
        memory_path: memory.to_string_lossy().into_owned(),
    })
}

fn history_dir(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    mate_dir(workspace_dir, teammate_id).join(HISTORY_DIR)
}

/// The kept versions of [which], oldest first.
fn history(workspace_dir: &Path, teammate_id: &str, which: Which) -> Vec<PathBuf> {
    let prefix = format!("{}.", which.key());
    let Ok(dir) = fs::read_dir(history_dir(workspace_dir, teammate_id)) else { return Vec::new() };
    let mut kept: Vec<(u128, PathBuf)> = dir
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let stamp = name.strip_prefix(&prefix)?.strip_suffix(".md")?.parse::<u128>().ok()?;
            Some((stamp, e.path()))
        })
        .collect();
    kept.sort_by_key(|(stamp, _)| *stamp);
    kept.into_iter().map(|(_, p)| p).collect()
}

fn now_nanos() -> u128 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0)
}

/// Writes [text] as [which] for teammate [chat_id], keeping what it replaced.
/// Refused for an outside agent's chat, and for text past [MAX_CHARS].
pub fn write(workspace_dir: &Path, chat_id: &str, which: Which, text: &str) -> Result<(), String> {
    if scope_of(chat_id).1.is_some() {
        return Err("An outside agent's chat reads the teammate's memory but does not change it.".into());
    }
    let text = text.replace("\r\n", "\n");
    let text = text.trim_end();
    if text.chars().count() > MAX_CHARS {
        return Err(format!("{} would be over {MAX_CHARS} characters; tidy it and write it shorter.", which.file_name()));
    }
    let mate = owner(chat_id)?;
    let file = path(workspace_dir, chat_id, which)?;
    let before = fs::read_to_string(&file).ok();
    if before.as_deref().map(str::trim_end) == Some(text) {
        return Ok(());
    }
    if let Some(before) = before {
        let dir = history_dir(workspace_dir, mate);
        fs::create_dir_all(&dir).map_err(|e| format!("memory history: {e}"))?;
        let kept = dir.join(format!("{}.{}.md", which.key(), now_nanos()));
        fs::write(&kept, before).map_err(|e| format!("memory history: {e}"))?;
        let all = history(workspace_dir, mate, which);
        for old in all.iter().take(all.len().saturating_sub(HISTORY_KEPT)) {
            let _ = fs::remove_file(old);
        }
    }
    let body = if text.is_empty() { String::new() } else { format!("{text}\n") };
    crate::workspaces::write_file(&file, &body).map_err(|(_, why)| why)
}

/// Adds [text] to the end of [which], as its own paragraph.
pub fn append(workspace_dir: &Path, chat_id: &str, which: Which, text: &str) -> Result<(), String> {
    let had = read(workspace_dir, chat_id)?;
    let current = if which == Which::Soul { had.soul } else { had.memory };
    let added = text.trim();
    if added.is_empty() {
        return Err("Nothing to add.".into());
    }
    let next = if current.is_empty() { added.to_string() } else { format!("{current}\n\n{added}") };
    write(workspace_dir, chat_id, which, &next)
}

/// Puts back the version of [which] before the last change. False when there
/// is none to put back.
pub fn undo(workspace_dir: &Path, chat_id: &str, which: Which) -> Result<bool, String> {
    if scope_of(chat_id).1.is_some() {
        return Err("An outside agent's chat does not change the teammate's memory.".into());
    }
    let mate = owner(chat_id)?;
    let Some(last) = history(workspace_dir, mate, which).pop() else { return Ok(false) };
    let text = fs::read_to_string(&last).map_err(|e| format!("memory history: {e}"))?;
    let file = path(workspace_dir, chat_id, which)?;
    crate::workspaces::write_file(&file, &text).map_err(|(_, why)| why)?;
    let _ = fs::remove_file(&last);
    Ok(true)
}

/// What the operator's Home reads: each file's text and path and whether a
/// change can be undone.
pub fn json_of(workspace_dir: &Path, chat_id: &str) -> Result<Value, String> {
    let m = read(workspace_dir, chat_id)?;
    let mate = owner(chat_id)?;
    let undoable = |which| !history(workspace_dir, mate, which).is_empty();
    Ok(json!({
        "soul": m.soul,
        "soulPath": m.soul_path,
        "memory": m.memory,
        "memoryPath": m.memory_path,
        "canUndoSoul": undoable(Which::Soul),
        "canUndoMemory": undoable(Which::Memory),
    }))
}

/// The files a Team watch stamps, so an edit moves the teammate's Home.
pub fn watched(workspace_dir: &Path, teammate_id: &str) -> [PathBuf; 2] {
    let dir = mate_dir(workspace_dir, teammate_id);
    [dir.join(Which::Soul.file_name()), dir.join(Which::Memory.file_name())]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-team-memory-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_teammate_writes_its_memory_and_one_undo_puts_it_back() {
        let ws = workspace("undo");
        assert_eq!(read(&ws, "mate-1").unwrap().memory, "");
        append(&ws, "mate-1", Which::Memory, "The API lives in api/.").unwrap();
        append(&ws, "mate-1", Which::Memory, "Tests run with cargo test.").unwrap();
        assert_eq!(read(&ws, "mate-1").unwrap().memory, "The API lives in api/.\n\nTests run with cargo test.");
        write(&ws, "mate-1", Which::Soul, "I review the engine.").unwrap();
        assert!(Path::new(&read(&ws, "mate-1").unwrap().soul_path).ends_with("team/mate-1/SOUL.md"));

        assert!(undo(&ws, "mate-1", Which::Memory).unwrap());
        assert_eq!(read(&ws, "mate-1").unwrap().memory, "The API lives in api/.");
        // The first write replaced nothing, so there is nothing more to undo.
        assert!(!undo(&ws, "mate-1", Which::Memory).unwrap());
        assert!(!undo(&ws, "mate-1", Which::Soul).unwrap());
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn an_outside_agents_chat_reads_the_teammates_memory_and_never_writes_it() {
        let ws = workspace("scoped");
        write(&ws, "mate-1", Which::Memory, "Kept.").unwrap();
        assert_eq!(read(&ws, "mate-1~agent-7").unwrap().memory, "Kept.");
        assert!(write(&ws, "mate-1~agent-7", Which::Memory, "Changed.").is_err());
        assert!(append(&ws, "mate-1~agent-7", Which::Soul, "Changed.").is_err());
        assert!(undo(&ws, "mate-1~agent-7", Which::Memory).is_err());
        assert_eq!(read(&ws, "mate-1").unwrap().memory, "Kept.");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn memory_stays_in_the_teammates_own_folder_and_within_its_size() {
        let ws = workspace("fence");
        for id in ["../x", "a/b", "a\\b", "..", ""] {
            assert!(write(&ws, id, Which::Memory, "x").is_err(), "{id}");
            assert!(read(&ws, id).is_err(), "{id}");
        }
        let long = "x".repeat(MAX_CHARS + 1);
        assert!(write(&ws, "mate-1", Which::Memory, &long).is_err());
        assert_eq!(read(&ws, "mate-1").unwrap().memory, "");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn history_keeps_only_the_latest_versions() {
        let ws = workspace("kept");
        for n in 0..(HISTORY_KEPT + 5) {
            write(&ws, "mate-1", Which::Memory, &format!("v{n}")).unwrap();
        }
        assert_eq!(history(&ws, "mate-1", Which::Memory).len(), HISTORY_KEPT);
        let _ = fs::remove_dir_all(&ws);
    }
}
