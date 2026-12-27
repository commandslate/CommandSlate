//! The store: one SQLite database, `commandslate.sqlite` under the data root,
//! in WAL mode, owned by the engine. It holds the workspace list, every
//! workspace's threads, the threads closed out of them, each thread's board
//! state and the usage Insights reads off chat transcripts. Every process of
//! this build (the engine, `cs-engine mcp`, `slatectl`, the hooks) opens it
//! the same way, and SQLite's own locking keeps their writes apart. A process
//! keeps the connections it has opened for its next reads and writes ([IDLE]).
//!
//! Tables and columns are named for a person opening the file in a SQLite
//! browser. A record the app knows more about than these columns (a thread,
//! a workspace) is also kept whole as JSON in its `record` column, which is
//! what is read back, so a key a newer app writes is never lost; the other
//! columns are copies for reading and querying.
//!
//! `store_info` holds the schema's version. A file an older build made is
//! moved up through [MIGRATIONS] on its first open; one a newer build made is
//! refused, so this build never writes over columns it does not know.

use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde_json::{Map, Value};

use crate::sync::Locked;

/// The database's file name under the data root.
pub const FILE_NAME: &str = "commandslate.sqlite";

/// The schema this build reads and writes: one more than [MIGRATIONS] holds.
const SCHEMA_VERSION: i64 = 1;

/// The statements that move a file up one version: entry `n` takes version
/// `n + 1` to `n + 2`. [SCHEMA] is always the newest shape, for a new file;
/// a change to it that an existing file needs goes here too, with the bump.
const MIGRATIONS: [&str; 0] = [];

const _: () = assert!(MIGRATIONS.len() as i64 == SCHEMA_VERSION - 1);

/// Why the store could not be used.
#[derive(Debug)]
pub enum Error {
    /// Another process held the write lock for the whole wait; a retry may pass.
    Busy(rusqlite::Error),
    /// SQLite refused: an unreadable file, a full disk, a damaged row.
    Sqlite(rusqlite::Error),
    /// A newer build made the file, at this schema version.
    Newer(i64),
    /// The data root's folder could not be made.
    Folder(std::io::Error),
    /// What a write's own work refused with, in its words.
    Work(String),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Busy(e) | Error::Sqlite(e) => write!(f, "{FILE_NAME}: {e}"),
            Error::Newer(found) => write!(f, "{FILE_NAME}: made by a newer CommandSlate (store version {found}, this one reads {SCHEMA_VERSION})"),
            Error::Folder(e) => write!(f, "{FILE_NAME}: its folder could not be made: {e}"),
            Error::Work(e) => f.write_str(e),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Busy(e) | Error::Sqlite(e) => Some(e),
            Error::Folder(e) => Some(e),
            Error::Newer(_) | Error::Work(_) => None,
        }
    }
}

impl From<rusqlite::Error> for Error {
    fn from(e: rusqlite::Error) -> Self {
        use rusqlite::ErrorCode::{DatabaseBusy, DatabaseLocked};
        match e.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => Error::Busy(e),
            _ => Error::Sqlite(e),
        }
    }
}

impl From<Error> for String {
    fn from(e: Error) -> Self {
        e.to_string()
    }
}

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS store_info (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- The workspaces in the sidebar, in their order.
CREATE TABLE IF NOT EXISTS workspaces (
  position       INTEGER PRIMARY KEY,
  name           TEXT NOT NULL,
  display_name   TEXT,
  -- The folder under the data root's workspaces/ that holds its files.
  data_folder    TEXT,
  root_folder    TEXT,
  -- The repos and folders it works in, as a JSON list.
  folders        TEXT NOT NULL,
  last_opened_at TEXT,
  record         TEXT NOT NULL
);

-- Every open thread of every workspace, in the order the list shows them.
CREATE TABLE IF NOT EXISTS threads (
  workspace      TEXT NOT NULL,
  position       INTEGER NOT NULL,
  id             TEXT NOT NULL,
  title          TEXT NOT NULL,
  parent_id      TEXT,
  provider       TEXT,
  mode           TEXT,
  pinned         INTEGER NOT NULL DEFAULT 0,
  archived_at    TEXT,
  outcome        TEXT,
  created_at     TEXT,
  last_active_at TEXT,
  worked_ms      INTEGER,
  record         TEXT NOT NULL,
  PRIMARY KEY (workspace, id)
);
CREATE INDEX IF NOT EXISTS threads_in_order ON threads (workspace, position);

-- A change count per workspace's thread list, so a reader can tell it moved.
CREATE TABLE IF NOT EXISTS thread_list_versions (
  workspace TEXT PRIMARY KEY,
  version   INTEGER NOT NULL
);

-- Threads deleted from a workspace, as they were when they went.
CREATE TABLE IF NOT EXISTS closed_threads (
  workspace  TEXT NOT NULL,
  id         TEXT NOT NULL,
  title      TEXT NOT NULL,
  parent_id  TEXT,
  provider   TEXT,
  outcome    TEXT,
  created_at TEXT,
  closed_at  TEXT,
  worked_ms  INTEGER,
  record     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS closed_threads_by_workspace ON closed_threads (workspace);

-- What a thread's agent reads from get_workspace_state: its board snapshot
-- as JSON and the same as markdown. thread_id is empty for a workspace's
-- root board.
CREATE TABLE IF NOT EXISTS thread_board_state (
  workspace      TEXT NOT NULL,
  thread_id      TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  state_json     TEXT NOT NULL,
  state_markdown TEXT,
  PRIMARY KEY (workspace, thread_id)
);

-- Each chat transcript Insights has read, and how far.
CREATE TABLE IF NOT EXISTS usage_transcripts (
  transcript_path TEXT PRIMARY KEY,
  workspace       TEXT NOT NULL,
  thread_id       TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL,
  modified_ms     INTEGER NOT NULL,
  -- Starts again at a higher number when a transcript is rewritten shorter.
  generation      INTEGER NOT NULL
);

-- One row per chat turn that reported usage: tokens, and cost when the
-- harness gave one (NULL, never zero, when it did not).
CREATE TABLE IF NOT EXISTS usage_turns (
  transcript_path    TEXT NOT NULL,
  generation         INTEGER NOT NULL,
  turn_number        INTEGER NOT NULL,
  workspace          TEXT NOT NULL,
  thread_id          TEXT NOT NULL,
  at_ms              INTEGER NOT NULL,
  local_day          TEXT,
  model              TEXT NOT NULL,
  input_tokens       INTEGER NOT NULL,
  output_tokens      INTEGER NOT NULL,
  cache_read_tokens  INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL,
  cost_usd           REAL,
  PRIMARY KEY (transcript_path, generation, turn_number)
);
CREATE INDEX IF NOT EXISTS usage_turns_by_thread ON usage_turns (workspace, thread_id);

-- The account slot a usage turn ran on, for the turns whose transcript says.
-- A new table only, as worktree_rows is.
CREATE TABLE IF NOT EXISTS usage_turn_accounts (
  transcript_path TEXT NOT NULL,
  generation      INTEGER NOT NULL,
  turn_number     INTEGER NOT NULL,
  account         TEXT NOT NULL,
  PRIMARY KEY (transcript_path, generation, turn_number)
);

-- The Worktrees dialog's last full read of a workspace, so it opens at once
-- while git is asked again; a worktree cut since is added, one deleted taken
-- out. A new table only: an older build that does not know it reads the file.
CREATE TABLE IF NOT EXISTS worktree_rows (
  workspace  TEXT NOT NULL,
  path       TEXT NOT NULL,
  repo       TEXT NOT NULL,
  position   INTEGER NOT NULL,
  checked_at TEXT NOT NULL,
  -- The dialog's row, as the worktrees reply carries it.
  row        TEXT NOT NULL,
  PRIMARY KEY (workspace, path)
);

-- A thread's side chats: questions asked beside its conversation, never part
-- of it, each with its answers. A new table only, as worktree_rows is.
CREATE TABLE IF NOT EXISTS side_chats (
  workspace  TEXT NOT NULL,
  thread_id  TEXT NOT NULL,
  id         TEXT NOT NULL,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  -- The chat whole: its exchanges, and when it was brought into the thread.
  record     TEXT NOT NULL,
  PRIMARY KEY (workspace, thread_id, id)
);
";

/// The data roots this process has set up, so the schema is checked once per
/// process.
static READY: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);

/// The database's path under [data_root].
pub fn path(data_root: &Path) -> PathBuf {
    data_root.join(FILE_NAME)
}

/// A new connection to [data_root]'s database, its schema checked on the
/// first open in this process. It is the caller's alone, and closes with it.
pub fn open(data_root: &Path) -> Result<Connection, Error> {
    // A file gone since it was set up (a folder removed and made again) is set up anew.
    let fresh = !READY.locked().get_or_insert_with(HashSet::new).contains(data_root) || !path(data_root).is_file();
    let db = connect(data_root)?;
    if fresh {
        prepare(&db)?;
        READY.locked().get_or_insert_with(HashSet::new).insert(data_root.to_path_buf());
    }
    Ok(db)
}

fn connect(data_root: &Path) -> Result<Connection, Error> {
    fs::create_dir_all(data_root).map_err(Error::Folder)?;
    let db = Connection::open(path(data_root))?;
    db.busy_timeout(Duration::from_secs(10))?;
    db.pragma_update(None, "journal_mode", "WAL")?;
    db.pragma_update(None, "synchronous", "NORMAL")?;
    Ok(db)
}

/// Makes the tables and brings an older file up to [SCHEMA_VERSION], in one
/// write transaction so two processes starting together do it once.
fn prepare(db: &Connection) -> Result<(), Error> {
    let tx = Transaction::new_unchecked(db, TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA)?;
    let found = tx
        .query_row("SELECT value FROM store_info WHERE key = 'schema_version'", [], |r| r.get::<_, String>(0))
        .optional()?
        .and_then(|v| v.parse::<i64>().ok());
    // A file with tables and no version is one this build just made.
    let found = found.unwrap_or(SCHEMA_VERSION);
    if found > SCHEMA_VERSION {
        return Err(Error::Newer(found));
    }
    let done = usize::try_from(found - 1).unwrap_or(0);
    for step in MIGRATIONS.iter().skip(done) {
        tx.execute_batch(step)?;
    }
    tx.execute("INSERT OR REPLACE INTO store_info (key, value) VALUES ('schema_version', ?1)", [SCHEMA_VERSION.to_string()])?;
    tx.commit()?;
    Ok(())
}

/// A connection to [data_root]'s database only when one is there: for a
/// reader that looks through data roots it does not own, which must never
/// make a store or import one's files.
pub fn open_existing(data_root: &Path) -> Option<Connection> {
    let file = path(data_root);
    if !file.is_file() {
        return None;
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let db = Connection::open_with_flags(file, flags).ok()?;
    db.busy_timeout(Duration::from_secs(10)).ok()?;
    Some(db)
}

/// How many connections are kept between calls, over every data root.
const KEPT: usize = 8;

/// How long a connection nobody has used is kept.
const KEPT_FOR: Duration = Duration::from_secs(60);

/// A connection waiting for the next read or write of its data root.
struct Idle {
    root: PathBuf,
    /// The file it holds open.
    file: FileId,
    db: Connection,
    since: Instant,
}

/// The connections kept between calls, the latest used last. Opening one
/// costs hundreds of times what a small read does, and closing the last one
/// rewrites the log's files, so [read] and [write] take one from here and
/// hand it back. A caller that finds none opens its own, so none ever waits
/// on another's.
static IDLE: Mutex<Vec<Idle>> = Mutex::new(Vec::new());

/// Which file on disk a path names: its device and inode.
type FileId = (u64, u64);

/// The database file [data_root] names now, when a connection to it may be
/// kept.
#[cfg(unix)]
fn file_id(data_root: &Path) -> Option<FileId> {
    use std::os::unix::fs::MetadataExt;
    let meta = fs::metadata(path(data_root)).ok()?;
    meta.is_file().then(|| (meta.dev(), meta.ino()))
}

/// Windows keeps none: an open file there cannot be removed, nor its folder,
/// so a kept connection would stop a workspace's folder being deleted.
#[cfg(not(unix))]
fn file_id(_data_root: &Path) -> Option<FileId> {
    None
}

/// A connection to [data_root]'s database, kept or new, with the file it may
/// be kept for.
fn take(data_root: &Path) -> Result<(Connection, Option<FileId>), Error> {
    let file = file_id(data_root);
    // What went closes after the lock is let go.
    let mut gone = Vec::new();
    let kept = {
        let mut idle = IDLE.locked();
        // A folder removed and made again has a new file under the old name:
        // a connection to the one that went would read and write nothing
        // anyone sees, so it is dropped and never used.
        let mut at = 0;
        while at < idle.len() {
            if idle[at].root == data_root && Some(idle[at].file) != file {
                gone.push(idle.remove(at));
            } else {
                at += 1;
            }
        }
        idle.iter().rposition(|k| k.root == data_root).map(|at| idle.remove(at))
    };
    drop(gone);
    if let Some(kept) = kept {
        return Ok((kept.db, Some(kept.file)));
    }
    let db = open(data_root)?;
    // Kept only when the name held one file all through the open, so the
    // file noted is the one opened. A file this call made is kept next time.
    Ok((db, file.filter(|_| file_id(data_root) == file)))
}

/// Hands [db] back for the next call, unless it is mid-transaction or was
/// not opened to be kept.
fn keep(data_root: &Path, file: Option<FileId>, db: Connection) {
    let Some(file) = file else { return };
    if !db.is_autocommit() {
        return;
    }
    let now = Instant::now();
    let _dropped = {
        let mut idle = IDLE.locked();
        idle.push(Idle { root: data_root.to_path_buf(), file, db, since: now });
        let stale = idle.iter().take_while(|k| now.duration_since(k.since) > KEPT_FOR).count();
        let over = idle.len().saturating_sub(KEPT);
        idle.drain(..stale.max(over)).collect::<Vec<_>>()
    };
}

/// Runs [work] in a write transaction, taken before anything is read so a
/// read-modify-write never races another process's.
pub fn write<R>(data_root: &Path, work: impl FnOnce(&Transaction) -> Result<R, String>) -> Result<R, Error> {
    let (mut db, file) = take(data_root)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let out = work(&tx).map_err(Error::Work)?;
    tx.commit()?;
    keep(data_root, file, db);
    Ok(out)
}

/// Runs a passive WAL checkpoint on every kept idle connection, for graceful
/// shutdown.
pub fn checkpoint_all() {
    let mut idle = IDLE.locked();
    for entry in idle.iter_mut() {
        let _ = entry.db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()));
    }
}

/// Runs [work] on a connection for reading.
pub fn read<R>(data_root: &Path, work: impl FnOnce(&Connection) -> rusqlite::Result<R>) -> Result<R, Error> {
    let (db, file) = take(data_root)?;
    let out = work(&db)?;
    keep(data_root, file, db);
    Ok(out)
}

/// Where a workspace's rows are: the data root whose database holds them and
/// the workspace's key there, the name of its folder under `workspaces/`. A
/// folder anywhere else keeps a database of its own, keyed by an empty name.
pub fn place_of(workspace_dir: &Path) -> (PathBuf, String) {
    static CACHE: std::sync::LazyLock<std::sync::RwLock<std::collections::HashMap<PathBuf, (PathBuf, String)>>> =
        std::sync::LazyLock::new(Default::default);
    if let Ok(map) = CACHE.read() {
        if let Some(hit) = map.get(workspace_dir) {
            return hit.clone();
        }
    }
    let parent = workspace_dir.parent();
    let under_store = parent
        .and_then(Path::file_name)
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.eq_ignore_ascii_case("workspaces") || n.eq_ignore_ascii_case("boards"));
    let result = match (under_store, parent.and_then(Path::parent), workspace_dir.file_name()) {
        (true, Some(root), Some(leaf)) => (root.to_path_buf(), spelt_on_disk(workspace_dir, &leaf.to_string_lossy())),
        _ => (workspace_dir.to_path_buf(), String::new()),
    };
    if workspace_dir.exists() {
        if let Ok(mut map) = CACHE.write() {
            if map.len() > 256 {
                map.clear();
            }
            map.insert(workspace_dir.to_path_buf(), result.clone());
        }
    }
    result
}

/// [leaf] as the disk spells it. macOS and Windows open a folder under any
/// casing, and the rows are keyed by one, so a re-cased path must find them.
/// A folder that is not there, or a link to one named otherwise, keeps [leaf].
fn spelt_on_disk(dir: &Path, leaf: &str) -> String {
    fs::canonicalize(dir)
        .ok()
        .and_then(|real| real.file_name().map(|n| n.to_string_lossy().into_owned()))
        .filter(|real| real.to_lowercase() == leaf.to_lowercase())
        .unwrap_or_else(|| leaf.to_string())
}

// ---- rows

/// A stored record. One that is not JSON is an error and never skipped: a
/// list read without it would be written back without it.
fn record_of(text: &str) -> rusqlite::Result<Value> {
    serde_json::from_str(text).map_err(|e| rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e)))
}

/// A stored thread, which is always an object.
fn thread_of(text: &str) -> rusqlite::Result<Value> {
    match record_of(text)? {
        v @ Value::Object(_) => Ok(v),
        _ => Err(rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, "a thread record is not an object".into())),
    }
}

/// A row's place in its list, as SQLite stores it.
fn position(at: usize) -> i64 {
    i64::try_from(at).unwrap_or(i64::MAX)
}

fn text_of<'a>(record: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    record.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

/// A workspace list as it is stored.
pub fn read_workspaces(db: &Connection) -> rusqlite::Result<Vec<Value>> {
    let mut q = db.prepare("SELECT record FROM workspaces ORDER BY position")?;
    let rows = q.query_map([], |r| r.get::<_, String>(0))?;
    rows.map(|row| record_of(&row?)).collect()
}

/// Replaces the workspace list with [entries], in their order. [data_folder]
/// names the folder each entry's files are in.
pub fn put_workspaces(tx: &Transaction, entries: &[Value], data_folder: impl Fn(&Map<String, Value>) -> Option<String>) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM workspaces", [])?;
    let mut put = tx.prepare(
        "INSERT INTO workspaces (position, name, display_name, data_folder, root_folder, folders, last_opened_at, record)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
    )?;
    for (at, entry) in entries.iter().enumerate() {
        let empty = Map::new();
        let e = entry.as_object().unwrap_or(&empty);
        let folders = e.get("folders").cloned().unwrap_or(Value::Array(Vec::new()));
        put.execute(params![
            position(at),
            text_of(e, "name").unwrap_or_default(),
            text_of(e, "displayName"),
            data_folder(e),
            text_of(e, "root"),
            folders.to_string(),
            text_of(e, "lastOpened"),
            entry.to_string(),
        ])?;
    }
    Ok(())
}

/// [workspace]'s threads as stored, in their order.
pub fn read_threads(db: &Connection, workspace: &str) -> rusqlite::Result<Vec<Value>> {
    let mut q = db.prepare("SELECT record FROM threads WHERE workspace = ?1 ORDER BY position")?;
    let rows = q.query_map([workspace], |r| r.get::<_, String>(0))?;
    rows.map(|row| thread_of(&row?)).collect()
}

/// One thread's stored record, or None when it is not in [workspace].
pub fn read_thread(db: &Connection, workspace: &str, thread_id: &str) -> rusqlite::Result<Option<Value>> {
    db.query_row("SELECT record FROM threads WHERE workspace = ?1 AND id = ?2", params![workspace, thread_id], |r| r.get::<_, String>(0))
        .optional()?
        .map(|text| thread_of(&text))
        .transpose()
}

/// Updates one thread's row in place without rewriting every thread in
/// [workspace]. Bumps `thread_list_versions` only when [bump_version] is true.
pub fn update_thread_row(tx: &Transaction, workspace: &str, thread_id: &str, record: &Value, bump_version: bool) -> rusqlite::Result<bool> {
    let empty = Map::new();
    let r = record.as_object().unwrap_or(&empty);
    let updated = tx.execute(
        "UPDATE threads SET title = ?3, parent_id = ?4, provider = ?5, mode = ?6, pinned = ?7,
           archived_at = ?8, outcome = ?9, created_at = ?10, last_active_at = ?11, worked_ms = ?12, record = ?13
         WHERE workspace = ?1 AND id = ?2",
        params![
            workspace,
            thread_id,
            r.get("title").and_then(Value::as_str).unwrap_or_default(),
            text_of(r, "parentId"),
            text_of(r, "provider"),
            text_of(r, "mode"),
            r.get("pinned") == Some(&Value::Bool(true)),
            text_of(r, "archivedAt"),
            text_of(r, "outcome"),
            text_of(r, "createdAt"),
            text_of(r, "lastActiveAt"),
            r.get("workedMs").and_then(Value::as_i64),
            record.to_string(),
        ],
    )?;
    if updated > 0 && bump_version {
        tx.execute(
            "INSERT INTO thread_list_versions (workspace, version) VALUES (?1, 1)
             ON CONFLICT(workspace) DO UPDATE SET version = version + 1",
            [workspace],
        )?;
    }
    Ok(updated > 0)
}

/// Replaces [workspace]'s threads with [records], in their order, and moves
/// its list's version on. A record without an id is not kept.
pub fn put_threads(tx: &Transaction, workspace: &str, records: &[Value]) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM threads WHERE workspace = ?1", [workspace])?;
    let mut put = tx.prepare(
        "INSERT OR REPLACE INTO threads (workspace, position, id, title, parent_id, provider, mode, pinned,
           archived_at, outcome, created_at, last_active_at, worked_ms, record)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
    )?;
    for (at, record) in records.iter().enumerate() {
        let Some(r) = record.as_object() else { continue };
        let Some(id) = text_of(r, "id") else { continue };
        put.execute(params![
            workspace,
            position(at),
            id,
            r.get("title").and_then(Value::as_str).unwrap_or_default(),
            text_of(r, "parentId"),
            text_of(r, "provider"),
            text_of(r, "mode"),
            r.get("pinned") == Some(&Value::Bool(true)),
            text_of(r, "archivedAt"),
            text_of(r, "outcome"),
            text_of(r, "createdAt"),
            text_of(r, "lastActiveAt"),
            r.get("workedMs").and_then(Value::as_i64),
            record.to_string(),
        ])?;
    }
    tx.execute(
        "INSERT INTO thread_list_versions (workspace, version) VALUES (?1, 1)
         ON CONFLICT(workspace) DO UPDATE SET version = version + 1",
        [workspace],
    )?;
    Ok(())
}

/// [workspace]'s thread list version: it moves on with every write.
pub fn threads_version(db: &Connection, workspace: &str) -> rusqlite::Result<i64> {
    db.query_row("SELECT version FROM thread_list_versions WHERE workspace = ?1", [workspace], |r| r.get(0)).optional().map(Option::unwrap_or_default)
}

/// Keeps [record], a thread that left [workspace]'s list, closed at [closed_at].
pub fn put_closed_thread(tx: &Transaction, workspace: &str, record: &Value, closed_at: Option<&str>) -> rusqlite::Result<()> {
    let empty = Map::new();
    let r = record.as_object().unwrap_or(&empty);
    tx.execute(
        "INSERT INTO closed_threads (workspace, id, title, parent_id, provider, outcome, created_at, closed_at, worked_ms, record)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            workspace,
            text_of(r, "id").unwrap_or_default(),
            r.get("title").and_then(Value::as_str).unwrap_or_default(),
            text_of(r, "parentId"),
            text_of(r, "provider"),
            text_of(r, "outcome"),
            text_of(r, "createdAt"),
            closed_at.or(text_of(r, "closedAt")),
            r.get("workedMs").and_then(Value::as_i64),
            record.to_string(),
        ],
    )?;
    Ok(())
}

/// [workspace]'s closed threads, oldest close first.
pub fn read_closed_threads(db: &Connection, workspace: &str) -> rusqlite::Result<Vec<Value>> {
    let mut q = db.prepare("SELECT record FROM closed_threads WHERE workspace = ?1 ORDER BY rowid")?;
    let rows = q.query_map([workspace], |r| r.get::<_, String>(0))?;
    rows.map(|row| thread_of(&row?)).collect()
}

/// Writes a thread's board state.
pub fn put_board_state(data_root: &Path, workspace: &str, thread_id: &str, json: &str, markdown: &str) -> Result<(), String> {
    write(data_root, |tx| {
        tx.execute(
            "INSERT INTO thread_board_state (workspace, thread_id, updated_at, state_json, state_markdown)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(workspace, thread_id) DO UPDATE SET updated_at = ?3, state_json = ?4, state_markdown = ?5",
            params![workspace, thread_id, crate::threads::dart_local_now(), json, markdown],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
    .map_err(String::from)
}

/// The board state a thread's agent reads, as JSON text, if one was written.
pub fn board_state(data_root: &Path, workspace: &str, thread_id: &str) -> Option<String> {
    read(data_root, |db| {
        db.query_row("SELECT state_json FROM thread_board_state WHERE workspace = ?1 AND thread_id = ?2", [workspace, thread_id], |r| {
            r.get::<_, String>(0)
        })
        .optional()
    })
    .ok()
    .flatten()
}

/// Every thread of [workspace] with a board state written.
pub fn board_state_threads(data_root: &Path, workspace: &str) -> Vec<String> {
    read(data_root, |db| {
        let mut q = db.prepare("SELECT thread_id FROM thread_board_state WHERE workspace = ?1")?;
        let rows = q.query_map([workspace], |r| r.get::<_, String>(0))?;
        rows.collect()
    })
    .unwrap_or_default()
}

/// The board state's key for [dir], a thread's own directory or a
/// workspace's (its root board): the data root, the workspace and the thread.
pub fn board_place(dir: &Path) -> (PathBuf, String, String) {
    let parent = dir.parent();
    if parent.and_then(Path::file_name).is_some_and(|n| n == "threads") {
        if let (Some(ws), Some(id)) = (parent.and_then(Path::parent), dir.file_name()) {
            let (root, workspace) = place_of(ws);
            return (root, workspace, id.to_string_lossy().into_owned());
        }
    }
    let (root, workspace) = place_of(dir);
    (root, workspace, String::new())
}

// ---- a thread's side chats

/// [thread_id]'s side chats, oldest first.
pub fn read_side_chats(db: &Connection, workspace: &str, thread_id: &str) -> rusqlite::Result<Vec<Value>> {
    let mut q = db.prepare("SELECT record FROM side_chats WHERE workspace = ?1 AND thread_id = ?2 ORDER BY created_at, rowid")?;
    let rows = q.query_map([workspace, thread_id], |r| r.get::<_, String>(0))?;
    rows.map(|row| record_of(&row?)).collect()
}

/// Stores one side chat whole, over the one with its id.
pub fn put_side_chat(tx: &Transaction, workspace: &str, thread_id: &str, chat: &Value) -> rusqlite::Result<()> {
    let text = |key: &str| chat.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
    tx.execute(
        "INSERT INTO side_chats (workspace, thread_id, id, title, created_at, updated_at, record)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(workspace, thread_id, id) DO UPDATE SET title = ?4, updated_at = ?6, record = ?7",
        params![workspace, thread_id, text("id"), text("title"), text("createdAt"), text("updatedAt"), chat.to_string()],
    )?;
    Ok(())
}

/// Drops one side chat, or with no [id] every one of the thread's; how many went.
pub fn delete_side_chats(tx: &Transaction, workspace: &str, thread_id: &str, id: Option<&str>) -> rusqlite::Result<usize> {
    match id {
        Some(id) => tx.execute("DELETE FROM side_chats WHERE workspace = ?1 AND thread_id = ?2 AND id = ?3", [workspace, thread_id, id]),
        None => tx.execute("DELETE FROM side_chats WHERE workspace = ?1 AND thread_id = ?2", [workspace, thread_id]),
    }
}

// ---- the Worktrees dialog's last read

/// [workspace]'s worktree rows as last stored, in their order.
pub fn read_worktree_rows(data_root: &Path, workspace: &str) -> Result<Vec<Value>, Error> {
    read(data_root, |db| {
        let mut q = db.prepare("SELECT row FROM worktree_rows WHERE workspace = ?1 ORDER BY position")?;
        let rows = q.query_map([workspace], |r| r.get::<_, String>(0))?;
        rows.map(|row| record_of(&row?)).collect()
    })
}

/// Replaces [workspace]'s worktree rows with a full read's [rows].
pub fn put_worktree_rows(data_root: &Path, workspace: &str, rows: &[Value]) -> Result<(), Error> {
    let at = crate::threads::dart_local_now();
    write(data_root, |tx| {
        let run = || -> rusqlite::Result<()> {
            tx.execute("DELETE FROM worktree_rows WHERE workspace = ?1", [workspace])?;
            let mut put = tx.prepare(
                "INSERT OR REPLACE INTO worktree_rows (workspace, path, repo, position, checked_at, row)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?;
            for (n, row) in rows.iter().enumerate() {
                let field = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or_default();
                put.execute(params![workspace, field("path"), field("repo"), position(n), at, row.to_string()])?;
            }
            Ok(())
        };
        run().map_err(|e| e.to_string())
    })
}

/// Files one worktree's [row] for [workspace]: in its place when stored,
/// else after the rest.
pub fn put_worktree_row(data_root: &Path, workspace: &str, row: &Value) -> Result<(), Error> {
    let field = |k: &str| row.get(k).and_then(Value::as_str).unwrap_or_default();
    let at = crate::threads::dart_local_now();
    write(data_root, |tx| {
        tx.execute(
            "INSERT INTO worktree_rows (workspace, path, repo, position, checked_at, row)
             VALUES (?1, ?2, ?3,
               (SELECT COALESCE(MAX(position), -1) + 1 FROM worktree_rows WHERE workspace = ?1), ?4, ?5)
             ON CONFLICT(workspace, path) DO UPDATE SET repo = ?3, checked_at = ?4, row = ?5",
            params![workspace, field("path"), field("repo"), at, row.to_string()],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
}

/// Takes the worktree at [path] out of [workspace]'s stored rows.
pub fn forget_worktree_row(data_root: &Path, workspace: &str, path: &str) -> Result<(), Error> {
    write(data_root, |tx| {
        tx.execute("DELETE FROM worktree_rows WHERE workspace = ?1 AND path = ?2", [workspace, path]).map(|_| ()).map_err(|e| e.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-db-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn records_come_back_whole_and_in_order() {
        let root = scratch("records");
        let threads =
            vec![json!({"id": "t-1", "title": "One", "pinned": true, "newKey": {"a": 1}}), json!({"id": "t-2", "title": "Sub", "parentId": "t-1"})];
        write(&root, |tx| put_threads(tx, "demo-1", &threads).map_err(|e| e.to_string())).unwrap();
        assert_eq!(read(&root, |db| read_threads(db, "demo-1")).unwrap(), threads);
        assert_eq!(read(&root, |db| threads_version(db, "demo-1")).unwrap(), 1);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn side_chats_are_kept_per_thread_and_go_with_it() {
        let root = scratch("side-chats");
        let chat = |id: &str, at: &str| json!({"id": id, "title": "Why?", "createdAt": at, "updatedAt": at, "exchanges": [{"id": "x-1", "question": "Why?", "answer": "Because."}]});
        let put = |thread: &str, chat: &Value| write(&root, |tx| put_side_chat(tx, "w-1", thread, chat).map_err(|e| e.to_string())).unwrap();
        put("t-1", &chat("sc-b", "2026-12-05T10:00:01"));
        put("t-1", &chat("sc-a", "2026-12-05T10:00:00"));
        put("t-2", &chat("sc-c", "2026-12-05T10:00:02"));
        let ids = |thread: &str| -> Vec<Value> {
            read(&root, |db| read_side_chats(db, "w-1", thread)).unwrap().into_iter().map(|c| c["id"].clone()).collect()
        };
        assert_eq!(ids("t-1"), [json!("sc-a"), json!("sc-b")]);
        // A chat written again replaces itself, whole.
        let mut later = chat("sc-a", "2026-12-05T10:00:00");
        later["broughtAt"] = json!("2026-12-05T11:00:00");
        put("t-1", &later);
        assert_eq!(read(&root, |db| read_side_chats(db, "w-1", "t-1")).unwrap()[0], later);
        assert_eq!(write(&root, |tx| delete_side_chats(tx, "w-1", "t-1", Some("sc-b")).map_err(|e| e.to_string())).unwrap(), 1);
        assert_eq!(ids("t-1"), [json!("sc-a")]);
        assert_eq!(write(&root, |tx| delete_side_chats(tx, "w-1", "t-1", None).map_err(|e| e.to_string())).unwrap(), 1);
        assert!(ids("t-1").is_empty());
        assert_eq!(ids("t-2"), [json!("sc-c")]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_store_made_before_side_chats_gains_the_table_on_its_next_open() {
        let root = scratch("before-side-chats");
        let db = connect(&root).unwrap();
        prepare(&db).unwrap();
        db.execute("DROP TABLE side_chats", []).unwrap();
        prepare(&db).unwrap();
        assert!(read_side_chats(&db, "w-1", "t-1").unwrap().is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_record_that_does_not_read_is_an_error_not_a_shorter_list() {
        let root = scratch("damaged");
        write(&root, |tx| put_threads(tx, "w-1", &[json!({"id": "t-1", "title": "Kept"})]).map_err(|e| e.to_string())).unwrap();
        let db = open(&root).unwrap();
        db.execute("UPDATE threads SET record = '{' WHERE id = 't-1'", []).unwrap();
        assert!(matches!(read(&root, |db| read_threads(db, "w-1")), Err(Error::Sqlite(_))));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_store_a_newer_build_made_is_refused() {
        let root = scratch("newer");
        let db = connect(&root).unwrap();
        prepare(&db).unwrap();
        db.execute("UPDATE store_info SET value = ?1 WHERE key = 'schema_version'", [(SCHEMA_VERSION + 1).to_string()]).unwrap();
        assert!(matches!(prepare(&db), Err(Error::Newer(v)) if v == SCHEMA_VERSION + 1));
        // And nothing it holds was touched.
        let kept: String = db.query_row("SELECT value FROM store_info WHERE key = 'schema_version'", [], |r| r.get(0)).unwrap();
        assert_eq!(kept, (SCHEMA_VERSION + 1).to_string());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_store_removed_and_made_again_is_the_one_read_and_written() {
        let root = scratch("replaced");
        let put = |title: &str| write(&root, |tx| put_threads(tx, "w-1", &[json!({"id": "t-1", "title": title})]).map_err(|e| e.to_string()));
        let titles = |db: &Connection| -> Vec<Value> { read_threads(db, "w-1").unwrap().into_iter().map(|t| t["title"].clone()).collect() };
        put("Old").unwrap();
        assert_eq!(read(&root, |db| Ok(titles(db))).unwrap(), [json!("Old")]);
        // The folder goes while this process still holds a connection to its file.
        fs::remove_dir_all(&root).unwrap();
        assert!(read(&root, |db| Ok(titles(db))).unwrap().is_empty());
        put("New").unwrap();
        assert_eq!(read(&root, |db| Ok(titles(db))).unwrap(), [json!("New")]);
        // And it is in the file on disk, for any other process.
        assert_eq!(titles(&Connection::open(path(&root)).unwrap()), [json!("New")]);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn checkpoint_all_flushes_writes_into_the_database_file() {
        let root = scratch("whole");
        let put = |title: &str| write(&root, |tx| put_threads(tx, "w-1", &[json!({"id": "t-1", "title": title})]).map_err(|e| e.to_string()));
        // An earlier write leaves a connection held as the next is made.
        put("Earlier").unwrap();
        put("Kept").unwrap();
        // Graceful shutdown / idle checkpoint moves WAL frames into the main file.
        checkpoint_all();
        // The file alone, without its log, as a copy or a moved folder may carry it.
        let alone = scratch("whole-copy");
        fs::copy(path(&root), path(&alone)).unwrap();
        let db = Connection::open(path(&alone)).unwrap();
        assert_eq!(read_threads(&db, "w-1").unwrap(), [json!({"id": "t-1", "title": "Kept"})]);
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&alone);
    }

    #[test]
    fn a_workspace_folder_maps_to_its_data_root() {
        let (root, ws) = place_of(Path::new("/data/workspaces/demo-1"));
        assert_eq!((root.as_path(), ws.as_str()), (Path::new("/data"), "demo-1"));
        let (root, ws, thread) = board_place(Path::new("/data/boards/demo-1/threads/t-1"));
        assert_eq!((root.as_path(), ws.as_str(), thread.as_str()), (Path::new("/data"), "demo-1", "t-1"));
        let (root, ws) = place_of(Path::new("/tmp/scratch"));
        assert_eq!((root.as_path(), ws.as_str()), (Path::new("/tmp/scratch"), ""));
    }
}
