// Files sent between paired computers (files1): `putFile` and `getFile`,
// the engine's end of `crate::file_transfer`. A checkout is found as
// `threadWork` finds it, so neither reaches past a thread's own folders.

use super::*;
use crate::file_transfer::{self, MAX_PIECE_BYTES};
use crate::link_thread_work::ThreadWork;

/// The checkouts a `threadWork`-shaped request [m] names: a thread's, or
/// with folder a project's main checkout, or with teammateId a teammate's.
pub(super) fn thread_work_of(root: &Path, m: &Map<String, Value>) -> Result<ThreadWork, (&'static str, String)> {
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
    let ws = threads::known_workspace(root, text("workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let (folder, teammate) = (text("folder"), text("teammateId"));
    let record = if !teammate.is_empty() {
        Some(team::deck_record(root, &ws, teammate).map_err(|e| (ERROR_UNKNOWN_TEAMMATE, e))?)
    } else if !folder.is_empty() {
        Some(threads::folder_record(root, &ws, folder).map_err(|e| (ERROR_BAD_REQUEST, e))?)
    } else {
        None
    };
    Ok(ThreadWork { workspace_dir: Box::new(move || Some(ws.clone())), record })
}

fn put_or_get(root: &Path, kind: &str, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
    let offset = m.get("offset").and_then(Value::as_u64).unwrap_or(0);
    let bad = |e: String| (ERROR_BAD_REQUEST, e);
    if kind == "getFile" {
        let work = thread_work_of(root, m)?;
        let (dir, _) = work.root(text("threadId"), text("repo")).ok_or_else(|| bad("no such checkout".into()))?;
        let (size, piece) = file_transfer::get_checkout(&dir, text("path"), offset).map_err(bad)?;
        return Ok(json!({"type": reply::FILE_DATA, "size": size, "offset": offset,
                         "data": base64::engine::general_purpose::STANDARD.encode(piece)}));
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(text("data")).map_err(|_| bad("data is not base64".into()))?;
    if bytes.len() > MAX_PIECE_BYTES {
        return Err(bad(format!("a piece is at most {MAX_PIECE_BYTES} bytes")));
    }
    if text("threadId").is_empty() {
        let ws = threads::known_workspace(root, text("workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let (path, name, size) = file_transfer::put_dropped(&ws, text("name"), offset, &bytes).map_err(bad)?;
        return Ok(json!({"type": reply::FILE_PUT, "path": path.to_string_lossy(), "name": name, "size": size}));
    }
    let work = thread_work_of(root, m)?;
    let (dir, _) = work.root(text("threadId"), text("repo")).ok_or_else(|| bad("no such checkout".into()))?;
    if let Some(expect) = m.get("expect").and_then(Value::as_str) {
        if offset != 0 {
            return Err(bad("a checked save is one piece".into()));
        }
        let size = file_transfer::save_checkout(&dir, text("path"), expect, &bytes).map_err(bad)?;
        return Ok(json!({"type": reply::FILE_PUT, "path": text("path"), "size": size}));
    }
    let replace = m.get("replace").and_then(Value::as_bool) == Some(true);
    let size = file_transfer::put_checkout(&dir, text("path"), replace, offset, &bytes).map_err(bad)?;
    Ok(json!({"type": reply::FILE_PUT, "path": text("path"), "size": size}))
}

impl Engine {
    pub(super) async fn file_transfer(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let (kind, m) = (kind.to_string(), m.clone());
        let done =
            tokio::task::spawn_blocking(move || put_or_get(&root, &kind, &m)).await.unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }
}
