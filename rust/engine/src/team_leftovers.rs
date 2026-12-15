//! What a teammate leaves on disk (tleft1): its folder under the workspace's
//! `team/` (scratch, memory, sessions), one more per outside agent's chat
//! with it (`team/<id>~<agent>`), and its agent homes
//! (`agent-homes/<provider>/team-<id>`). A removed teammate's go with it,
//! and a workspace is swept of the ones no record names.
//!
//! Only `team.json` says who is on the team, so a sweep that cannot read it
//! deletes nothing: a missing or damaged file must never cost a teammate its
//! memory.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

use crate::team::{chat_instance_id, scope_of, team_file};

/// What every teammate's id starts with (`team_store::fresh_id`). A sweep
/// leaves any other name under `team/` alone: `groups`, `presence.json`,
/// whatever a newer app keeps there.
const MATE: &str = "mate-";

/// Every teammate's folder under [workspace_dir], with the id of the
/// teammate it belongs to.
fn folders(workspace_dir: &Path) -> Vec<(String, PathBuf)> {
    // A link is never followed: only a real folder here is a teammate's.
    let dirs = |parent: &Path| -> Vec<(String, PathBuf)> {
        std::fs::read_dir(parent)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
            .map(|e| (e.file_name().to_string_lossy().into_owned(), e.path()))
            .collect()
    };
    let mate = |chat: &str| scope_of(chat).0.to_string();
    let mut found: Vec<(String, PathBuf)> = dirs(&workspace_dir.join("team")).into_iter().map(|(name, path)| (mate(&name), path)).collect();
    let prefix = chat_instance_id("");
    for (_, provider) in dirs(&workspace_dir.join("agent-homes")) {
        for (name, path) in dirs(&provider) {
            if let Some(chat) = name.strip_prefix(&prefix) {
                found.push((mate(chat), path));
            }
        }
    }
    found
}

fn delete(found: impl Iterator<Item = PathBuf>) -> usize {
    found.filter(|p| crate::worktrees::delete_dir(p)).count()
}

/// Deletes removed teammate [teammate_id]'s folders. Returns how many went.
pub fn clear(workspace_dir: &Path, teammate_id: &str) -> usize {
    if teammate_id.is_empty() {
        return 0;
    }
    delete(folders(workspace_dir).into_iter().filter(|(mate, _)| mate == teammate_id).map(|(_, path)| path))
}

/// Deletes the folders of teammates no record of `team.json` names. The
/// folders are listed before the team is read: a teammate's record is
/// written before its folder is made, so one added meanwhile is on the
/// team as read. Returns how many went.
pub fn sweep(workspace_dir: &Path) -> usize {
    if !team_file(workspace_dir).exists() {
        return 0;
    }
    let found: Vec<(String, PathBuf)> = folders(workspace_dir).into_iter().filter(|(mate, _)| mate.starts_with(MATE)).collect();
    if found.is_empty() {
        return 0;
    }
    let Ok(records) = crate::team_store::records(workspace_dir) else {
        return 0;
    };
    let on_team: HashSet<&str> = records.iter().filter_map(|r| r.get("id").and_then(Value::as_str)).collect();
    delete(found.into_iter().filter(|(mate, _)| !on_team.contains(mate.as_str())).map(|(_, path)| path))
}

/// Sweeps [workspace_dir] in the background, once in this engine's run.
pub fn sweep_once(workspace_dir: &Path) {
    static SWEPT: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let first = SWEPT.get_or_init(Default::default).lock().is_ok_and(|mut swept| swept.insert(workspace_dir.to_path_buf()));
    if first {
        let dir = workspace_dir.to_path_buf();
        std::thread::spawn(move || sweep(&dir));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-team-leftovers-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        /// A file at [path] under the workspace, its folders made.
        fn file(&self, path: &str) -> PathBuf {
            let file = self.0.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "x").unwrap();
            file
        }

        fn team(&self, ids: &[&str]) {
            let records: Vec<Value> = ids.iter().map(|id| serde_json::json!({"id": id, "name": id})).collect();
            std::fs::write(team_file(&self.0), serde_json::json!({"version": 1, "teammates": records}).to_string()).unwrap();
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    /// Every kind of thing a workspace keeps beside its teammates' folders.
    fn others(ws: &Scratch) -> Vec<PathBuf> {
        vec![
            ws.file("team/presence.json"),
            ws.file("team/groups/group-1.json"),
            ws.file("agent-homes/codex/_shared-state/logs.sqlite"),
            ws.file("agent-homes/grok/agent-chat/config.toml"),
            ws.file("agent-homes/claude/t-1/settings.json"),
            ws.file("chat/team-mate-gone-claude.ndjson"),
            ws.file("threads/t-1/chat/t-1-claude.ndjson"),
        ]
    }

    #[test]
    fn a_removed_teammates_folders_go_and_nothing_elses() {
        let ws = Scratch::new("clear");
        ws.team(&["mate-kept"]);
        let kept = [
            ws.file("team/mate-kept/MEMORY.md"),
            ws.file("team/mate-kept/scratch/notes.txt"),
            ws.file("team/mate-kept~agent-1/sessions.json"),
            ws.file("agent-homes/codex/team-mate-kept/config.toml"),
            // Another teammate whose id only starts the same.
            ws.file("team/mate-gone2/MEMORY.md"),
        ];
        let gone = [
            ws.file("team/mate-gone/MEMORY.md"),
            ws.file("team/mate-gone/scratch/repo/build/out.bin"),
            ws.file("team/mate-gone~agent-1/scratch/a.txt"),
            ws.file("agent-homes/codex/team-mate-gone/config.toml"),
            ws.file("agent-homes/antigravity/team-mate-gone~agent-1/state.db"),
        ];
        let others = others(&ws);

        assert_eq!(clear(&ws.0, "mate-gone"), 4);

        for file in &gone {
            assert!(!file.exists(), "{} is still there", file.display());
        }
        for file in kept.iter().chain(&others) {
            assert!(file.exists(), "{} was deleted", file.display());
        }
        assert_eq!(clear(&ws.0, ""), 0);
        assert!(kept[0].exists());
    }

    #[test]
    fn a_sweep_takes_only_the_folders_no_record_names() {
        let ws = Scratch::new("sweep");
        ws.team(&["mate-kept", "mate-also"]);
        let kept = [
            ws.file("team/mate-kept/MEMORY.md"),
            ws.file("team/mate-kept~agent-1/sessions.json"),
            ws.file("team/mate-also/scratch/work.txt"),
            ws.file("agent-homes/codex/team-mate-kept/config.toml"),
            // Not a teammate's id, so not this sweep's to judge.
            ws.file("team/tm-1/MEMORY.md"),
            ws.file("agent-homes/codex/team-tm-1/config.toml"),
        ];
        let gone = [
            ws.file("team/mate-gone/MEMORY.md"),
            ws.file("team/mate-gone/scratch/repo/build/out.bin"),
            ws.file("team/mate-gone~agent-1/scratch/a.txt"),
            ws.file("agent-homes/grok/team-mate-gone/config.toml"),
        ];
        let others = others(&ws);

        assert_eq!(sweep(&ws.0), 3);

        for file in &gone {
            assert!(!file.exists(), "{} is still there", file.display());
        }
        for file in kept.iter().chain(&others) {
            assert!(file.exists(), "{} was deleted", file.display());
        }
        assert_eq!(sweep(&ws.0), 0);
    }

    #[test]
    fn a_team_that_cannot_be_read_is_never_swept() {
        for (name, team) in
            [("missing", None), ("damaged", Some("{\"version\":1,\"teammates\":[{\"id\":\"mate-")), ("no-list", Some("{\"version\":1}"))]
        {
            let ws = Scratch::new(name);
            if let Some(text) = team {
                std::fs::write(team_file(&ws.0), text).unwrap();
            }
            let memory = ws.file("team/mate-1/MEMORY.md");
            let home = ws.file("agent-homes/codex/team-mate-1/config.toml");
            assert_eq!(sweep(&ws.0), 0, "{name}");
            assert!(memory.exists() && home.exists(), "{name}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_a_folder_is_not_followed() {
        let ws = Scratch::new("link");
        ws.team(&[]);
        let outside = Scratch::new("link-outside");
        let precious = outside.file("precious.txt");
        std::fs::create_dir_all(ws.0.join("team")).unwrap();
        std::os::unix::fs::symlink(&outside.0, ws.0.join("team").join("mate-linked")).unwrap();

        assert_eq!(sweep(&ws.0), 0);
        assert_eq!(clear(&ws.0, "mate-linked"), 0);
        assert!(precious.exists());
    }
}
