//! `worktreeUsage` (wtm3): how many worktrees a workspace has besides its
//! repos' main checkouts, and the disk they take, for the count on the
//! Worktrees button and the bottom bar. Nothing is deleted here: the
//! operator decides from the numbers. A folder's size is what it holds on
//! disk (allocated blocks, a hard-linked file once); copy-on-write clones
//! that still share blocks with the main checkout count in full, so the
//! total is what the worktrees would free at most.
//!
//! A measure is kept per workspace and given again while it is fresh and no
//! worktree has been cut, moved or deleted since ([changed]); two asks at
//! once share one walk.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::threads::{self, WriteError};
use crate::wire::ERROR_UNKNOWN_WORKSPACE;

/// How long a measure is given again when nothing changed: builds and
/// installs grow a worktree without telling anyone.
const FRESH: Duration = Duration::from_secs(180);

static GENERATION: AtomicU64 = AtomicU64::new(0);

/// A worktree was cut, moved or deleted somewhere: every kept measure is stale.
pub fn changed() {
    GENERATION.fetch_add(1, Ordering::SeqCst);
}

struct Kept {
    generation: u64,
    at: Instant,
    body: Value,
}

fn kept() -> &'static Mutex<HashMap<String, Kept>> {
    static KEPT: OnceLock<Mutex<HashMap<String, Kept>>> = OnceLock::new();
    KEPT.get_or_init(|| Mutex::new(HashMap::new()))
}

fn walks() -> &'static Mutex<HashMap<String, Arc<Mutex<()>>>> {
    static WALKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();
    WALKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// The bytes the tree at [path] takes on disk, links not followed and a
/// hard-linked file counted once ([seen] across the call).
pub fn disk_bytes(path: &Path) -> u64 {
    split_bytes(path, &HashSet::new()).0
}

/// [disk_bytes] of [path], and of that the bytes under [build] (paths inside
/// [path]), in one walk.
fn split_bytes(path: &Path, build: &HashSet<PathBuf>) -> (u64, u64) {
    let mut seen = HashSet::new();
    let (mut total, mut output) = (0u64, 0u64);
    let mut stack = vec![(path.to_path_buf(), build.contains(path))];
    while let Some((dir, in_build)) = stack.pop() {
        let Ok(meta) = fs::symlink_metadata(&dir) else { continue };
        let bytes = on_disk(&meta, &mut seen);
        total += bytes;
        if in_build {
            output += bytes;
        }
        if !meta.is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            let child = entry.path();
            let child_in_build = in_build || (!build.is_empty() && build.contains(&child));
            if ft.is_dir() {
                stack.push((child, child_in_build));
            } else if let Ok(meta) = entry.metadata() {
                let bytes = on_disk(&meta, &mut seen);
                total += bytes;
                if child_in_build {
                    output += bytes;
                }
            }
        }
    }
    (total, output)
}

/// A worktree's bytes on disk and its build output's
/// ([crate::worktree_build]); none of the second when git cannot list it.
fn measure(path: &str) -> (u64, Option<u64>) {
    let Some(entries) = crate::worktree_build::build_entries(path) else {
        return (disk_bytes(Path::new(path)), None);
    };
    let root = Path::new(path);
    let build: HashSet<PathBuf> = entries.iter().map(|rel| root.join(rel.trim_end_matches('/'))).collect();
    let (total, output) = split_bytes(root, &build);
    (total, Some(output))
}

#[cfg(unix)]
fn on_disk(meta: &fs::Metadata, seen: &mut HashSet<(u64, u64)>) -> u64 {
    use std::os::unix::fs::MetadataExt;
    if meta.nlink() > 1 && !meta.is_dir() && !seen.insert((meta.dev(), meta.ino())) {
        return 0;
    }
    meta.blocks() * 512
}

#[cfg(not(unix))]
fn on_disk(meta: &fs::Metadata, _seen: &mut HashSet<(u64, u64)>) -> u64 {
    if meta.is_dir() {
        0
    } else {
        meta.len()
    }
}

/// `worktreeUsage` for [workspace_dir]: a kept measure while it is fresh,
/// else a new walk of every worktree. [fresh] skips the kept one.
pub fn usage(data_root: &Path, workspace_dir: &str, fresh: bool) -> Result<Value, WriteError> {
    let ws = threads::known_workspace(data_root, workspace_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
    let key = crate::worktrees::normalize_folder(&ws.to_string_lossy());
    let given = |fresh: bool| -> Option<Value> {
        if fresh {
            return None;
        }
        let kept = kept().lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        kept.get(&key).filter(|k| k.generation == GENERATION.load(Ordering::SeqCst) && k.at.elapsed() < FRESH).map(|k| k.body.clone())
    };
    if let Some(body) = given(fresh) {
        return Ok(body);
    }
    let walk = walks().lock().unwrap_or_else(std::sync::PoisonError::into_inner).entry(key.clone()).or_default().clone();
    let started = Instant::now();
    let _walking = walk.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    // Another ask finished a walk while this one waited: its answer is as new.
    {
        let kept = kept().lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(k) = kept.get(&key).filter(|k| k.at >= started && k.generation == GENERATION.load(Ordering::SeqCst)) {
            return Ok(k.body.clone());
        }
    }
    let generation = GENERATION.load(Ordering::SeqCst);
    let listed = crate::worktrees::workspace_worktrees(data_root, &ws);
    let measures = crate::worktrees::par_map(&listed, |w| if w.missing { (0, None) } else { measure(&w.path) });
    let sizes: Vec<u64> = measures.iter().map(|(bytes, _)| *bytes).collect();
    let rows: Vec<Value> = listed
        .iter()
        .zip(&measures)
        .map(|(w, (bytes, build))| {
            let mut row = json!({"repo": w.repo, "path": w.path, "bytes": bytes, "missing": w.missing});
            if let Some(build) = build {
                row["buildBytes"] = json!(build);
            }
            row
        })
        .collect();
    let measured_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as u64);
    let body = json!({
        "type": "worktreeUsage",
        "workspaceDir": ws.to_string_lossy(),
        "count": listed.len(),
        "bytes": sizes.iter().sum::<u64>(),
        "measuredAt": measured_at,
        "worktrees": rows,
    });
    kept().lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(key, Kept { generation, at: Instant::now(), body: body.clone() });
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tree_counts_its_files_once_and_follows_no_link() {
        let base = std::env::temp_dir().join(format!("cs-usage-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let tree = base.join("tree");
        fs::create_dir_all(tree.join("a/b")).unwrap();
        fs::write(tree.join("a/b/big"), vec![7u8; 256 * 1024]).unwrap();
        let alone = disk_bytes(&tree);
        assert!(alone >= 256 * 1024, "{alone}");
        // A hard link to the same file and a link out to a large folder add (almost) nothing.
        let outside = base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("huge"), vec![1u8; 1024 * 1024]).unwrap();
        #[cfg(unix)]
        {
            fs::hard_link(tree.join("a/b/big"), tree.join("a/again")).unwrap();
            std::os::unix::fs::symlink(&outside, tree.join("link")).unwrap();
            let linked = disk_bytes(&tree);
            assert!(linked < alone + 64 * 1024, "{alone} -> {linked}");
        }
        assert_eq!(disk_bytes(&base.join("nothing-here")), 0);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_change_makes_a_kept_measure_stale() {
        let before = GENERATION.load(Ordering::SeqCst);
        changed();
        assert!(GENERATION.load(Ordering::SeqCst) > before);
    }
}
