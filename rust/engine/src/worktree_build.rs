//! A worktree's build output, whatever the language: the git-ignored entries
//! that sit in a folder an install or build makes again (`node_modules`,
//! `target`, `build`, `dist`, `obj`, `.venv`, `.dart_tool`...). Git decides
//! what is ignored and [worktree_risk]'s list what is rebuilt, so an ignored
//! file outside those folders (an edited `.env`, a local database, keys) is
//! never output, nor anything git tracks inside one. IDE settings are left
//! too: they are the operator's, not a build's.
//!
//! [worktree_risk]: crate::worktree_risk

use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::worktree_risk::REGENERABLE_DIRS;
use crate::worktrees::git;

/// Regenerable, but the operator's own: never cleared.
const KEPT_DIRS: [&str; 2] = [".idea", ".vs"];

/// Paths a change time is read from at most.
const MAX_CHANGED: usize = 5_000;

/// Whether a worktree-relative path lies in a folder a build makes again.
pub fn in_build_dir(rel: &str) -> bool {
    let segments: Vec<&str> = rel.split('/').filter(|s| !s.is_empty()).collect();
    !segments.iter().any(|s| KEPT_DIRS.contains(s)) && segments.iter().any(|s| REGENERABLE_DIRS.contains(s))
}

/// The build output in [worktree], worktree-relative as git lists it (a
/// wholly ignored folder once, with a trailing `/`). None when git cannot
/// list the ignored files.
pub fn build_entries(worktree: &str) -> Option<Vec<String>> {
    let run = git(worktree, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory", "--no-empty-directory"], None);
    if !run.ok {
        return None;
    }
    let root = Path::new(worktree);
    let mut out = Vec::new();
    for rel in run.stdout.split('\0').filter(|rel| !rel.is_empty()) {
        if in_build_dir(rel) {
            out.push(rel.to_string());
        } else if rel.ends_with('/') && !rel.split('/').any(|s| KEPT_DIRS.contains(&s)) {
            // A folder git collapsed because all of it is ignored: its build folders are output.
            collapsed(root, rel, MAX_DEPTH, &mut out);
        }
    }
    out.sort_unstable();
    Some(out)
}

/// How deep a collapsed ignored folder is searched for build folders.
const MAX_DEPTH: usize = 6;

/// The build folders inside [rel], an ignored folder of [root].
fn collapsed(root: &Path, rel: &str, depth: usize, out: &mut Vec<String>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = fs::read_dir(root.join(rel.trim_end_matches('/'))) else { return };
    for entry in entries.flatten() {
        // Links are not followed.
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let child = format!("{rel}{name}/");
        if KEPT_DIRS.contains(&name.as_str()) {
            continue;
        }
        if REGENERABLE_DIRS.contains(&name.as_str()) {
            out.push(child);
        } else {
            collapsed(root, &child, depth - 1, out);
        }
    }
}

/// Deletes [entries] (from [build_entries]) under [worktree]; a link is
/// removed, never followed. Returns the bytes they held, or the first entry
/// that could not go, after trying the rest.
pub fn clear(worktree: &Path, entries: &[String]) -> Result<u64, String> {
    let mut freed = 0u64;
    let mut failed: Option<String> = None;
    for rel in entries {
        let rel = rel.trim_end_matches('/');
        if rel.is_empty() || rel.split('/').any(|s| s == "..") {
            continue;
        }
        let at = worktree.join(rel);
        let Ok(meta) = fs::symlink_metadata(&at) else { continue };
        let bytes = if meta.is_dir() { crate::worktree_usage::disk_bytes(&at) } else { 0 };
        let removed = if meta.is_dir() { fs::remove_dir_all(&at) } else { fs::remove_file(&at) };
        match removed {
            Ok(()) => freed += if meta.is_dir() { bytes } else { on_disk(&meta) },
            Err(e) => {
                failed.get_or_insert_with(|| format!("{rel} could not be deleted: {e}"));
            }
        }
    }
    failed.map_or(Ok(freed), Err)
}

#[cfg(unix)]
fn on_disk(meta: &fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt;
    meta.blocks() * 512
}

#[cfg(not(unix))]
fn on_disk(meta: &fs::Metadata) -> u64 {
    meta.len()
}

fn millis(meta: &fs::Metadata) -> Option<u64> {
    Some(meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// Unix milliseconds of [worktree]'s last change: the newer of its last
/// commit and its newest changed or untracked file. Ignored files (build
/// output among them) do not count; a deleted file counts as its folder's
/// change. None when git answers neither.
pub fn changed_at(worktree: &str) -> Option<u64> {
    let head = git(worktree, &["log", "-1", "--format=%ct"], None);
    let committed = head.ok.then(|| head.out().parse::<u64>().ok()).flatten().map(|s| s * 1000);
    let status = git(worktree, &["status", "--porcelain=v1", "-z", "--untracked-files=all"], None);
    let root = Path::new(worktree);
    let mut newest: Option<u64> = None;
    if status.ok {
        let mut fields = status.stdout.split('\0').filter(|f| !f.is_empty());
        let mut seen = 0;
        while let Some(field) = fields.next() {
            if seen >= MAX_CHANGED {
                break;
            }
            seen += 1;
            let (code, rel) = (field.get(..2).unwrap_or_default(), field.get(3..).unwrap_or_default());
            // A rename or copy names its source next.
            if code.contains('R') || code.contains('C') {
                fields.next();
            }
            let at = root.join(rel);
            let meta = fs::symlink_metadata(&at).or_else(|_| fs::metadata(at.parent().unwrap_or(root)));
            if let Some(ms) = meta.ok().as_ref().and_then(millis) {
                newest = Some(newest.map_or(ms, |n| n.max(ms)));
            }
        }
    }
    match (committed, newest) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn sh(dir: &Path, args: &[&str]) {
        let out = Command::new("git").args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    }

    #[test]
    fn build_folders_of_any_language_are_output_and_nothing_else() {
        for rel in [
            "node_modules/",
            "client/node_modules/",
            "rust/engine/target/",
            "App/bin/",
            "App/obj/",
            ".venv/",
            "app/.dart_tool/",
            "build/",
            "dist/x.js",
        ] {
            assert!(in_build_dir(rel), "{rel}");
        }
        for rel in [".env", "data/dev.sqlite", "keys/id", ".idea/", ".idea/build/", ".vs/x", ".commandslate-worktree.json"] {
            assert!(!in_build_dir(rel), "{rel}");
        }
    }

    #[test]
    fn clearing_takes_ignored_build_folders_and_leaves_source_and_other_ignored_files() {
        let base = std::env::temp_dir().join(format!("cs-build-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(repo.join("build")).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        // A tracked file inside a folder named like output stays.
        fs::write(repo.join("build/script.sh"), "echo").unwrap();
        fs::write(repo.join(".gitignore"), ".env\nnode_modules/\ntarget/\nbuild/out/\n*.sqlite\n").unwrap();
        sh(&repo, &["add", "."]);
        sh(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"]);
        fs::create_dir_all(repo.join("node_modules/a")).unwrap();
        fs::write(repo.join("node_modules/a/i.js"), vec![1u8; 64 * 1024]).unwrap();
        fs::create_dir_all(repo.join("crate/target/debug")).unwrap();
        fs::write(repo.join("crate/target/debug/bin"), vec![2u8; 64 * 1024]).unwrap();
        fs::create_dir_all(repo.join("build/out")).unwrap();
        fs::write(repo.join("build/out/x.o"), "o").unwrap();
        fs::write(repo.join(".env"), "KEY=1").unwrap();
        fs::write(repo.join("dev.sqlite"), "db").unwrap();
        fs::write(repo.join("draft.txt"), "untracked").unwrap();

        let w = repo.to_string_lossy().into_owned();
        let found = build_entries(&w).unwrap();
        assert_eq!(found, vec!["build/out/".to_string(), "crate/target/".to_string(), "node_modules/".to_string()]);
        let freed = clear(&repo, &found).unwrap();
        assert!(freed >= 128 * 1024, "{freed}");
        for gone in ["node_modules", "crate/target", "build/out"] {
            assert!(!repo.join(gone).exists(), "{gone}");
        }
        for kept in ["build/script.sh", ".env", "dev.sqlite", "draft.txt", "crate"] {
            assert!(repo.join(kept).exists(), "{kept}");
        }
        assert_eq!(build_entries(&w).unwrap(), Vec::<String>::new());
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn a_change_is_the_newer_of_the_last_commit_and_the_newest_changed_file() {
        let base = std::env::temp_dir().join(format!("cs-changed-{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let repo = base.join("repo");
        fs::create_dir_all(&repo).unwrap();
        sh(&repo, &["init", "-q", "-b", "main"]);
        fs::write(repo.join(".gitignore"), "target/\n").unwrap();
        sh(&repo, &["add", "."]);
        let old = "2020-01-01T00:00:00Z";
        let out = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first"])
            .env("GIT_COMMITTER_DATE", old)
            .env("GIT_AUTHOR_DATE", old)
            .current_dir(&repo)
            .output()
            .unwrap();
        assert!(out.status.success());
        let w = repo.to_string_lossy().into_owned();
        assert_eq!(changed_at(&w), Some(1_577_836_800_000));
        // Build output does not count as a change; an untracked file does.
        fs::create_dir_all(repo.join("target")).unwrap();
        fs::write(repo.join("target/x"), "x").unwrap();
        assert_eq!(changed_at(&w), Some(1_577_836_800_000));
        fs::write(repo.join("new.txt"), "n").unwrap();
        assert!(changed_at(&w).unwrap() > 1_700_000_000_000);
        let _ = fs::remove_dir_all(&base);
    }
}
