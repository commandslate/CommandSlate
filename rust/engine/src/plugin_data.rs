//! `dataQuery` (dq1): one read-only SQL statement over the operator's own
//! CommandSlate database, for an installed plugin that holds `data: "read"`
//! (the app checks that) to chart and report on. The file is opened read
//! only and `query_only`, a statement that would write is refused before it
//! runs, no other database can be attached, and a statement that runs long
//! is interrupted. Never more than [MAX_ROWS] rows come back.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use rusqlite::limits::Limit;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Map, Value};

pub const MAX_ROWS: usize = 5000;
const MAX_PARAMS: usize = 32;
const TIMEOUT: Duration = Duration::from_secs(5);
/// A text value longer than this is cut, so one column cannot fill the wire.
const MAX_TEXT: usize = 64 * 1024;

/// The reply's `columns`, `rows` and `truncated`, or why there are none.
pub fn query(data_root: &Path, sql: &str, params: &[Value]) -> Result<Map<String, Value>, String> {
    let file = crate::db::path(data_root);
    if !file.is_file() {
        return Err("There is no CommandSlate database here yet.".into());
    }
    if params.len() > MAX_PARAMS {
        return Err(format!("A query takes at most {MAX_PARAMS} parameters."));
    }
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let db = Connection::open_with_flags(file, flags).map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())?;
    db.pragma_update(None, "query_only", true).map_err(|e| e.to_string())?;
    // ATTACH counts as read only to SQLite, and would open any file on disk.
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0).map_err(|e| e.to_string())?;
    run(&db, sql, params)
}

fn run(db: &Connection, sql: &str, params: &[Value]) -> Result<Map<String, Value>, String> {
    // More than one statement is refused by prepare itself.
    let mut statement = db.prepare(sql.trim()).map_err(|e| e.to_string())?;
    // SQLite calls ATTACH and a PRAGMA that sets read only, so the first word
    // decides too; a pragma is read through its table function in a SELECT.
    let first = sql.trim_start().split(|c: char| !c.is_ascii_alphabetic()).next().unwrap_or_default().to_ascii_lowercase();
    if !statement.readonly() || !matches!(first.as_str(), "select" | "with" | "values" | "explain") {
        return Err("Only a statement that reads (SELECT, WITH, VALUES, EXPLAIN) can run.".into());
    }
    let columns: Vec<String> = statement.column_names().into_iter().map(String::from).collect();
    let bound: Vec<rusqlite::types::Value> = params.iter().map(to_sql).collect();
    // A statement still running at the deadline is stopped.
    let done = Arc::new(AtomicBool::new(false));
    let handle = db.get_interrupt_handle();
    let watch = {
        let done = done.clone();
        std::thread::spawn(move || {
            let step = Duration::from_millis(50);
            let mut waited = Duration::ZERO;
            while !done.load(Ordering::SeqCst) && waited < TIMEOUT {
                std::thread::sleep(step);
                waited += step;
            }
            if !done.load(Ordering::SeqCst) {
                handle.interrupt();
            }
        })
    };
    let read = (|| {
        let mut rows = statement.query(rusqlite::params_from_iter(bound.iter())).map_err(|e| e.to_string())?;
        let mut out: Vec<Value> = Vec::new();
        let mut truncated = false;
        while let Some(row) = rows.next().map_err(|e| interrupted(e.to_string()))? {
            if out.len() == MAX_ROWS {
                truncated = true;
                break;
            }
            let cells: Vec<Value> = (0..columns.len()).map(|i| row.get_ref(i).map(to_json).unwrap_or(Value::Null)).collect();
            out.push(Value::Array(cells));
        }
        Ok::<_, String>((out, truncated))
    })();
    done.store(true, Ordering::SeqCst);
    let _ = watch.join();
    let (rows, truncated) = read?;
    let mut reply = Map::new();
    reply.insert("columns".into(), json!(columns));
    reply.insert("rows".into(), Value::Array(rows));
    reply.insert("truncated".into(), json!(truncated));
    Ok(reply)
}

fn interrupted(message: String) -> String {
    if message.contains("interrupt") {
        format!("The query ran longer than {} seconds and was stopped.", TIMEOUT.as_secs())
    } else {
        message
    }
}

fn to_sql(value: &Value) -> rusqlite::types::Value {
    use rusqlite::types::Value as Sql;
    match value {
        Value::Null => Sql::Null,
        Value::Bool(b) => Sql::Integer(i64::from(*b)),
        Value::Number(n) => n.as_i64().map(Sql::Integer).or_else(|| n.as_f64().map(Sql::Real)).unwrap_or(Sql::Null),
        Value::String(s) => Sql::Text(s.clone()),
        other => Sql::Text(other.to_string()),
    }
}

fn to_json(value: ValueRef) -> Value {
    match value {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => json!(i),
        ValueRef::Real(f) => json!(f),
        ValueRef::Text(t) => {
            let text = String::from_utf8_lossy(t);
            match text.char_indices().nth(MAX_TEXT) {
                Some((at, _)) => json!(format!("{}…", &text[..at])),
                None => json!(text),
            }
        }
        // Bytes are not sent; their size is.
        ValueRef::Blob(b) => json!({"blob": b.len()}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(name: &str) -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("cs-plugin-data-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let db = Connection::open(crate::db::path(&root)).unwrap();
        db.execute_batch("CREATE TABLE t (n INTEGER, s TEXT); INSERT INTO t VALUES (1, 'a'), (2, 'b');").unwrap();
        root
    }

    #[test]
    fn a_select_is_answered_with_its_columns_and_rows() {
        let root = store("select");
        let out = query(&root, "SELECT n, s FROM t WHERE n > ?1 ORDER BY n", &[json!(0)]).unwrap();
        assert_eq!(out["columns"], json!(["n", "s"]));
        assert_eq!(out["rows"], json!([[1, "a"], [2, "b"]]));
        assert_eq!(out["truncated"], json!(false));
    }

    #[test]
    fn nothing_that_writes_or_attaches_runs() {
        let root = store("refused");
        for sql in [
            "DELETE FROM t",
            "UPDATE t SET n = 3",
            "INSERT INTO t VALUES (3, 'c')",
            "DROP TABLE t",
            "CREATE TABLE u (x)",
            "ATTACH DATABASE '/tmp/x.db' AS x",
            "SELECT 1; DELETE FROM t",
            "PRAGMA query_only = 0",
        ] {
            assert!(query(&root, sql, &[]).is_err(), "{sql} must be refused");
        }
        assert!(query(&root, "SELECT name FROM pragma_table_info('t')", &[]).is_ok());
        let left = query(&root, "SELECT count(*) FROM t", &[]).unwrap();
        assert_eq!(left["rows"], json!([[2]]));
    }
}
