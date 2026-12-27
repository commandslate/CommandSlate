// What was said in every thread, for a search across them (msrch1): the
// operator's words and the agents' replies, not their steps. The text is
// read off each thread's transcript into `<data root>/message-search.sqlite`,
// a copy that can be deleted at any time: a transcript is read again once its
// size or time moved, and a thread that is gone takes its words with it.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde_json::{json, Value};

use crate::chat_cache::ChatCache;
use crate::content_search::{find_lowercase, matched_len};
use crate::link_chat::{Kind, Root};
use crate::threads;

const FILE_NAME: &str = "message-search.sqlite";
/// The shape of the tables; another number starts the file over.
const SHAPE: i64 = 1;
/// A query shorter than this would match nearly every message.
pub const MIN_QUERY_CHARS: usize = 3;
const MAX_HITS: usize = 40;
/// One thread's share, so a long one cannot take every row.
const MAX_PER_THREAD: usize = 3;
/// A shown line is cut to about this many characters, the match near its start.
const LEAD_CHARS: usize = 30;
const LINE_CHARS: usize = 160;
/// A big transcript still being written is read again no more often than this.
const REREAD: Duration = Duration::from_secs(20);
const BIG_BYTES: i64 = 4 << 20;

/// How many transcripts the pass under way has left to read.
static LEFT: AtomicUsize = AtomicUsize::new(0);
/// One pass at a time.
static PASS: Mutex<()> = Mutex::new(());

pub fn left() -> usize {
    LEFT.load(Ordering::Relaxed)
}

/// A thread's transcript as it stands on disk.
struct Source {
    workspace: String,
    thread: String,
    path: PathBuf,
    provider: String,
    roots: Vec<Root>,
    size: i64,
    modified: i64,
}

/// Every thread's transcript, and the workspaces that could not be read,
/// whose words are kept as they are.
fn sources(data_root: &Path) -> Result<(Vec<Source>, HashSet<String>), String> {
    let (mut out, mut unread) = (Vec::new(), HashSet::new());
    for workspace in threads::workspaces(data_root)? {
        let Some(dir) = workspace.get("workspaceDir").and_then(Value::as_str) else { continue };
        let Ok(records) = threads::read_threads(Path::new(dir)) else {
            unread.insert(dir.to_string());
            continue;
        };
        for record in records {
            let Ok(target) = threads::chat_of_record(Path::new(dir), &record) else { continue };
            let path = target.transcript();
            let Ok(meta) = fs::metadata(&path) else { continue };
            let modified = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64);
            out.push(Source {
                workspace: dir.to_string(),
                thread: target.thread_id,
                path,
                provider: target.provider,
                roots: crate::link_chat_feed::browse_roots(&record),
                size: meta.len() as i64,
                modified,
            });
        }
    }
    Ok((out, unread))
}

fn open(data_root: &Path) -> Result<Connection, String> {
    let file = data_root.join(FILE_NAME);
    connect(&file).or_else(|_| {
        // A damaged copy is made again: nothing is only here.
        for end in ["", "-wal", "-shm"] {
            let _ = fs::remove_file(data_root.join(format!("{FILE_NAME}{end}")));
        }
        connect(&file).map_err(|e| format!("{FILE_NAME}: {e}"))
    })
}

fn connect(file: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open(file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(file, fs::Permissions::from_mode(0o600));
    }
    db.busy_timeout(Duration::from_secs(5))?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "OFF")?;
    // A deleted thread's words are written over, not left in a free page.
    db.pragma_update(None, "secure_delete", "ON")?;
    if db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? != SHAPE {
        db.execute_batch(&format!(
            "BEGIN IMMEDIATE;
             DROP TABLE IF EXISTS messages;
             DROP TABLE IF EXISTS transcripts;
             CREATE TABLE transcripts (
               id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, workspace TEXT NOT NULL,
               thread TEXT NOT NULL, size INTEGER NOT NULL, modified INTEGER NOT NULL, read_at INTEGER NOT NULL);
             CREATE TABLE messages (
               transcript INTEGER NOT NULL, message TEXT NOT NULL, mine INTEGER NOT NULL, at INTEGER NOT NULL, text TEXT NOT NULL);
             CREATE INDEX messages_by_transcript ON messages (transcript);
             CREATE INDEX messages_by_time ON messages (at);
             PRAGMA user_version = {SHAPE};
             COMMIT;"
        ))?;
    }
    Ok(db)
}

/// Brings the copy up to date with the transcripts; nothing while a pass is under way, which [left] tells.
pub fn sync(data_root: &Path) -> Result<(), String> {
    let Ok(_pass) = PASS.try_lock() else { return Ok(()) };
    let (sources, unread) = sources(data_root)?;
    let mut db = open(data_root)?;
    let done = sync_with(&mut db, &sources, &unread, crate::questions::now_ms()).map_err(|e| format!("{FILE_NAME}: {e}"));
    LEFT.store(0, Ordering::Relaxed);
    done
}

fn sync_with(db: &mut Connection, sources: &[Source], unread: &HashSet<String>, now: i64) -> rusqlite::Result<()> {
    type Row = (i64, String, i64, i64, i64);
    let held: HashMap<String, Row> = db
        .prepare("SELECT path, id, workspace, size, modified, read_at FROM transcripts")?
        .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))))?
        .collect::<rusqlite::Result<_>>()?;
    let here: HashSet<String> = sources.iter().map(|s| s.path.to_string_lossy().into_owned()).collect();
    let gone: Vec<i64> = held.iter().filter(|(path, row)| !here.contains(*path) && !unread.contains(&row.1)).map(|(_, row)| row.0).collect();
    if !gone.is_empty() {
        let tx = db.transaction()?;
        for id in gone {
            tx.execute("DELETE FROM messages WHERE transcript = ?1", [id])?;
            tx.execute("DELETE FROM transcripts WHERE id = ?1", [id])?;
        }
        tx.commit()?;
    }
    let mut stale: Vec<&Source> = sources
        .iter()
        .filter(|s| match held.get(s.path.to_string_lossy().as_ref()) {
            Some((_, _, size, modified, _)) if (*size, *modified) == (s.size, s.modified) => false,
            Some((_, _, size, _, read_at)) => *size < BIG_BYTES || now - read_at >= REREAD.as_millis() as i64,
            None => true,
        })
        .collect();
    // The threads worked in lately can be found first.
    stale.sort_by_key(|s| std::cmp::Reverse(s.modified));
    for (done, source) in stale.iter().enumerate() {
        LEFT.store(stale.len() - done, Ordering::Relaxed);
        let messages = ChatCache::build(&source.path, &source.provider, source.roots.clone(), None, now);
        let tx = db.transaction()?;
        let path = source.path.to_string_lossy();
        tx.execute("DELETE FROM messages WHERE transcript IN (SELECT id FROM transcripts WHERE path = ?1)", [path.as_ref()])?;
        tx.execute(
            "INSERT INTO transcripts (path, workspace, thread, size, modified, read_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT (path) DO UPDATE SET workspace = ?2, thread = ?3, size = ?4, modified = ?5, read_at = ?6",
            params![path, source.workspace, source.thread, source.size, source.modified, now],
        )?;
        if let Some(chat) = messages {
            let id: i64 = tx.query_row("SELECT id FROM transcripts WHERE path = ?1", [path.as_ref()], |r| r.get(0))?;
            let mut put = tx.prepare("INSERT INTO messages (transcript, message, mine, at, text) VALUES (?1, ?2, ?3, ?4, ?5)")?;
            for m in (0..chat.len()).filter_map(|i| chat.message(i)) {
                let mine = matches!(m.kind, Kind::User | Kind::Relay);
                if (mine || m.kind == Kind::Assistant) && !m.text.trim().is_empty() {
                    put.execute(params![id, m.id, mine, m.at, m.text])?;
                }
            }
        }
        tx.commit()?;
    }
    Ok(())
}

/// The newest messages holding [query], case ignored: its words together, or
/// each somewhere in the message. Only those of [workspace] when one is given.
pub fn search(data_root: &Path, query: &str, workspace: Option<&str>) -> Result<Value, String> {
    let phrase = query.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let hits = if phrase.chars().count() < MIN_QUERY_CHARS {
        Vec::new()
    } else {
        let db = open(data_root)?;
        found(&db, &phrase, workspace).map_err(|e| format!("{FILE_NAME}: {e}"))?
    };
    Ok(json!({"type": "messagesFound", "query": query, "hits": hits, "left": left()}))
}

fn found(db: &Connection, phrase: &str, workspace: Option<&str>) -> rusqlite::Result<Vec<Value>> {
    let words: Vec<&str> = phrase.split(' ').collect();
    // The longest word is the rarest: the match to show where they are apart.
    let longest = words.iter().copied().max_by_key(|w| w.chars().count()).unwrap_or(phrase);
    let mut per_thread: HashMap<String, usize> = HashMap::new();
    let mut hits = Vec::new();
    let mut read = db.prepare(
        "SELECT t.workspace, t.thread, m.message, m.mine, m.at, m.text FROM messages m JOIN transcripts t ON t.id = m.transcript
         WHERE ?1 IS NULL OR t.workspace = ?1 ORDER BY m.at DESC",
    )?;
    let mut rows = read.query([workspace])?;
    let started = Instant::now();
    while let Some(row) = rows.next()? {
        let text = row.get_ref(5)?.as_str()?;
        let low = text.to_lowercase();
        if !words.iter().all(|w| low.contains(w)) {
            continue;
        }
        let thread: String = row.get(1)?;
        let taken = per_thread.entry(thread.clone()).or_default();
        if *taken >= MAX_PER_THREAD {
            continue;
        }
        let Some((find, at)) = [phrase, longest].into_iter().find_map(|w| Some((w, find_lowercase(text, w)?))) else { continue };
        *taken += 1;
        let (line, start, end) = shown(text, at, matched_len(text, at, find, false));
        hits.push(json!({
            "workspaceDir": row.get::<_, String>(0)?,
            "threadId": thread,
            "messageId": row.get::<_, String>(2)?,
            "mine": row.get::<_, bool>(3)?,
            "at": row.get::<_, i64>(4)?,
            "text": line,
            "start": start,
            "end": end,
            "find": find,
        }));
        if hits.len() >= MAX_HITS || started.elapsed() > Duration::from_secs(5) {
            break;
        }
    }
    Ok(hits)
}

/// [text] around its match as one line, and the match's UTF-16 offsets in it.
fn shown(text: &str, at: usize, len: usize) -> (String, usize, usize) {
    let flat = |s: &str| s.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).collect::<String>();
    let from = text[..at].char_indices().rev().nth(LEAD_CHARS - 1).map_or(0, |(i, _)| i);
    let mut lead = flat(&text[from..at]).trim_start().to_string();
    if from > 0 {
        lead.insert(0, '…');
    }
    let hit = flat(&text[at..at + len]);
    let rest = &text[at + len..];
    let end = rest.char_indices().nth(LINE_CHARS).map_or(rest.len(), |(i, _)| i);
    let start = lead.encode_utf16().count();
    let stop = start + hit.encode_utf16().count();
    (format!("{lead}{hit}{}", flat(&rest[..end]).trim_end()), start, stop)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn source(dir: &Path, thread: &str, said: &[&str]) -> Source {
        let path = dir.join(format!("{thread}.ndjson"));
        let lines: Vec<String> = said
            .iter()
            .enumerate()
            .map(|(i, text)| {
                json!({"v": 1, "kind": "turn", "provider": "claude", "at": format!("2026-01-0{}T00:00:00.000Z", i + 1), "role": "user", "text": text, "id": format!("{thread}-{i}")}).to_string()
            })
            .collect();
        fs::write(&path, lines.join("\n") + "\n").unwrap();
        let size = fs::metadata(&path).unwrap().len() as i64;
        Source { workspace: "/w".into(), thread: thread.into(), path, provider: "claude".into(), roots: Vec::new(), size, modified: size }
    }

    #[test]
    fn words_are_found_across_threads_and_a_thread_that_is_gone_takes_its_words_with_it() {
        let dir = std::env::temp_dir().join(format!("cs-message-search-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let mut db = open(&dir).unwrap();
        let a = source(&dir, "t-a", &["Move the Rate Limiter\nto Redis", "nothing here"]);
        let b = source(&dir, "t-b", &["the limiter has a rate"]);
        let none = HashSet::new();
        sync_with(&mut db, &[a, b], &none, 1).unwrap();

        let hits = found(&db, "rate limiter", None).unwrap();
        assert_eq!(hits.len(), 2);
        let phrase = hits.iter().find(|h| h["threadId"] == "t-a").unwrap();
        assert_eq!((phrase["text"].as_str(), phrase["find"].as_str()), (Some("Move the Rate Limiter to Redis"), Some("rate limiter")));
        assert_eq!((phrase["start"].as_u64(), phrase["end"].as_u64()), (Some(9), Some(21)));
        assert_eq!(hits.iter().find(|h| h["threadId"] == "t-b").unwrap()["find"], "limiter");
        assert!(found(&db, "rate limiter", Some("/other")).unwrap().is_empty());

        // A workspace that could not be read keeps its words; one that could loses what is gone.
        sync_with(&mut db, &[], &HashSet::from(["/w".to_string()]), 2).unwrap();
        assert_eq!(found(&db, "limiter", None).unwrap().len(), 2);
        sync_with(&mut db, &[], &none, 3).unwrap();
        let rows: i64 = db.query_row("SELECT count(*) FROM messages", [], |r| r.get(0)).unwrap();
        assert_eq!(rows, 0);
        fs::remove_dir_all(&dir).unwrap();
    }
}
