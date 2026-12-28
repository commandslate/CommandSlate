//! The Mod Space: the one space every mod is built in. None is there until
//! the first mod is asked for (a teammate's `start_thread` with `mod`,
//! `server/cli_threads.rs`); then it is made as "Mod Space", rooted at
//! `Mod Space/` in the folder new workspaces go in (`~/Developer/Workspaces`
//! unless the operator chose another). It keeps no icon file: the list marks
//! it `modSpace` and the app draws its icon in code (`WorkspaceTile.tsx`),
//! unless the operator gives it one of their own. Each mod is a folder of its
//! own under that root and a git repo of its own, listed as one of the
//! space's folders. A plugin installed from a folder there follows it
//! (`client/src/main/plugins/git.ts`); one from elsewhere is told it is not.
//! The app's Plugin start asks for it with `ensureModSpace` (modsp1), so a
//! mod asked for in any space is built here.
//! It is never shared to another computer (`environment_sync`): each has a
//! Mod Space of its own, and a mirror of another's would clash with it.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Map, Value};

use crate::wire::{ERROR_BAD_REQUEST, ERROR_WORKSPACE_EXISTS};
use crate::workspaces::{self, WsError};

/// The space's name, and its root folder's.
pub const NAME: &str = "Mod Space";

/// What a mod's folder is called when nothing names it.
const FALLBACK_SLUG: &str = "mod";

const SLUG_MAX: usize = 40;

/// The Mod Space as `workspaces.json` lists it.
#[derive(Clone, Debug, PartialEq)]
pub struct ModSpace {
    /// The space's own dir under the workspaces store.
    pub workspace_dir: PathBuf,
    /// The folder its mods are made in.
    pub root: PathBuf,
    pub folders: Vec<String>,
}

/// Whether the `workspaces.json` [entry] is the Mod Space.
pub fn is_mod_space(entry: &Map<String, Value>) -> bool {
    entry.get("name").and_then(Value::as_str).is_some_and(|n| n.trim().eq_ignore_ascii_case(NAME))
}

/// The Mod Space, when one has been made.
pub fn find(data_root: &Path) -> Option<ModSpace> {
    let entries = workspaces::read_entries(data_root).ok()?;
    let entry = entries.iter().filter_map(Value::as_object).find(|e| is_mod_space(e))?;
    let workspace_dir = workspaces::workspace_dir_of(data_root, entry)?;
    let folders: Vec<String> =
        entry.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
    let root = entry.get("root").and_then(Value::as_str).filter(|r| !r.is_empty()).map(PathBuf::from)?;
    Some(ModSpace { workspace_dir, root, folders })
}

/// Where the Mod Space's mods are, or would be once it is made.
pub fn root(data_root: &Path) -> Option<PathBuf> {
    find(data_root).map(|s| s.root).or_else(|| default_root(data_root))
}

fn default_root(data_root: &Path) -> Option<PathBuf> {
    crate::workspace_folders::workspaces_root_dir(data_root).map(|r| r.join(NAME))
}

/// The Mod Space, made when there is none yet; true when it was
/// made just now.
pub fn ensure(data_root: &Path) -> Result<(ModSpace, bool), WsError> {
    if let Some(space) = find(data_root) {
        return Ok((space, false));
    }
    let root = default_root(data_root).ok_or((ERROR_BAD_REQUEST, "there is no home folder to make the Mod Space in".to_string()))?;
    ensure_at(data_root, &root)
}

/// [ensure], with its root at [root] when it is made.
pub fn ensure_at(data_root: &Path, root: &Path) -> Result<(ModSpace, bool), WsError> {
    if let Some(space) = find(data_root) {
        return Ok((space, false));
    }
    fs::create_dir_all(root).map_err(|e| (ERROR_BAD_REQUEST, format!("{}: {e}", root.display())))?;
    let made = workspaces::create(data_root, Some(NAME), &[], Some(&root.to_string_lossy()));
    match made {
        Ok(_) => {}
        // Another start made it meanwhile: that one is the Mod Space.
        Err((code, _)) if code == ERROR_WORKSPACE_EXISTS && find(data_root).is_some() => {}
        Err(e) => return Err(e),
    }
    let space = find(data_root).ok_or((ERROR_BAD_REQUEST, "the Mod Space was made but is not listed".to_string()))?;
    Ok((space, made.is_ok()))
}

/// What every Mod Space mark the engine once wrote as the space's `icon.svg`
/// carries, and an icon the operator chose does not.
const OLD_MARK_SIGN: &str = r#"aria-label="Mod Space""#;

/// Takes off a mark the engine wrote as the Mod Space's icon before the app
/// drew it itself, so a Mod Space made then shows the app's. An icon the
/// operator chose is left as it is. True when it took one off.
pub fn drop_old_mark(data_root: &Path) -> bool {
    let Some(space) = find(data_root) else { return false };
    let Ok(icon) = fs::read_to_string(space.workspace_dir.join("icon.svg")) else { return false };
    if !icon.contains(OLD_MARK_SIGN) {
        return false;
    }
    crate::workspace_icon::clear(&space.workspace_dir);
    true
}

/// A mod's folder name from what it is called: lowercase words joined by
/// dashes, as a repo's would be.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
    }
    let cut: String = out.chars().take(SLUG_MAX).collect();
    let cut = cut.trim_matches('-');
    if cut.is_empty() {
        FALLBACK_SLUG.into()
    } else {
        cut.into()
    }
}

/// The folder of the mod called [name] in [space]: made and given a git repo
/// of its own when it is new, and listed as one of the space's folders. The
/// space as it is after, and the folder's name.
pub fn mod_folder(data_root: &Path, space: &ModSpace, name: &str) -> Result<(ModSpace, String), WsError> {
    let leaf = slug(name);
    let folder = space.root.join(&leaf);
    fs::create_dir_all(&folder).map_err(|e| (ERROR_BAD_REQUEST, format!("{}: {e}", folder.display())))?;
    if !folder.join(".git").exists() {
        git_init(&folder)?;
    }
    let path = folder.to_string_lossy().into_owned();
    let listed = space.folders.iter().any(|f| crate::threads::same_path(f, &path));
    if !listed {
        let mut folders: Vec<Value> = space.folders.iter().map(|f| json!(f)).collect();
        folders.push(json!(path));
        let change = workspaces::Change { folders: Some(folders), ..Default::default() };
        workspaces::update(data_root, &space.workspace_dir.to_string_lossy(), change)?;
    }
    let space = find(data_root).ok_or((ERROR_BAD_REQUEST, "the Mod Space is no longer listed".to_string()))?;
    Ok((space, leaf))
}

fn git_init(folder: &Path) -> Result<(), WsError> {
    let done = Command::new("git")
        .args(["init", "--quiet"])
        .current_dir(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .output()
        .map_err(|e| (ERROR_BAD_REQUEST, format!("git could not run: {e}")))?;
    if done.status.success() {
        Ok(())
    } else {
        Err((ERROR_BAD_REQUEST, format!("git init in {}: {}", folder.display(), String::from_utf8_lossy(&done.stderr).trim())))
    }
}

/// Whether [path] is in the Mod Space's root, compared as the disk spells them.
pub fn holds(data_root: &Path, path: &Path) -> bool {
    match (root(data_root).and_then(|r| r.canonicalize().ok()), path.canonicalize()) {
        (Some(root), Ok(path)) => path.starts_with(root),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-mod-space-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("data")).unwrap();
        dir
    }

    #[test]
    fn the_old_mark_is_taken_off_but_an_icon_the_operator_chose_is_kept() {
        let dir = scratch("old-mark");
        let (data, root) = (dir.join("data"), dir.join("Workspaces").join(NAME));
        assert!(!drop_old_mark(&data), "no Mod Space yet");
        let (space, _) = ensure_at(&data, &root).unwrap();
        let icon = space.workspace_dir.join("icon.svg");
        assert!(!drop_old_mark(&data), "no icon to take off");

        let older = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="Mod Space"><rect width="100" height="100"/></svg>"#;
        fs::write(&icon, older).unwrap();
        assert!(drop_old_mark(&data));
        assert!(!icon.exists());
        assert!(crate::workspace_icon::data_url(&space.workspace_dir).is_none());

        let chosen = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="5"/></svg>"#;
        fs::write(&icon, chosen).unwrap();
        assert!(!drop_old_mark(&data));
        assert_eq!(fs::read_to_string(&icon).unwrap(), chosen);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_mod_is_named_as_a_repo_would_be() {
        assert_eq!(slug("Approach"), "approach");
        assert_eq!(slug("  GitLab Pipelines: mod! "), "gitlab-pipelines-mod");
        assert_eq!(slug("gro-theme-mod"), "gro-theme-mod");
        assert_eq!(slug("!!!"), "mod");
        assert!(slug(&"x".repeat(90)).len() <= SLUG_MAX);
    }

    #[test]
    fn the_first_mod_makes_the_mod_space_and_the_next_reuses_it() {
        let dir = scratch("ensure");
        let (data, root) = (dir.join("data"), dir.join("Workspaces").join(NAME));
        assert!(find(&data).is_none());

        let (space, made) = ensure_at(&data, &root).unwrap();
        assert!(made);
        assert_eq!(space.root, root);
        assert!(space.folders.is_empty());
        // No icon file: the app draws the Mod Space's icon itself, from the list's modSpace.
        assert!(crate::workspace_icon::data_url(&space.workspace_dir).is_none());
        let entries = workspaces::read_entries(&data).unwrap();
        let listed = entries.iter().filter_map(Value::as_object).find_map(|e| workspaces::describe(&data, e)).unwrap();
        assert_eq!(listed["modSpace"], true);

        let (again, made_again) = ensure_at(&data, &dir.join("elsewhere")).unwrap();
        assert!(!made_again);
        assert_eq!(again, space);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn each_mod_is_a_folder_and_repo_of_its_own_listed_once() {
        let dir = scratch("folder");
        let (data, root) = (dir.join("data"), dir.join(NAME));
        let (space, _) = ensure_at(&data, &root).unwrap();

        let (space, leaf) = mod_folder(&data, &space, "Approach").unwrap();
        assert_eq!(leaf, "approach");
        assert!(root.join("approach/.git").exists());
        assert_eq!(space.folders, [root.join("approach").to_string_lossy().into_owned()]);

        // Asked for again, the same folder is used and listed once.
        let (space, _) = mod_folder(&data, &space, "approach").unwrap();
        let (space, _) = mod_folder(&data, &space, "Pipelines").unwrap();
        assert_eq!(space.folders.len(), 2);
        let _ = fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod sharing_tests {
    use super::*;
    use crate::environment_sync::{ensure_shared_id, mirror_workspace, MirrorWorkspaceRequest};

    #[test]
    fn the_mod_space_is_never_shared_or_taken_in() {
        let dir = std::env::temp_dir().join(format!("cs-mod-space-share-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let data = dir.join("data");
        fs::create_dir_all(&data).unwrap();
        let (space, _) = ensure_at(&data, &dir.join("Workspaces").join(NAME)).unwrap();
        assert!(ensure_shared_id(&data, &space.workspace_dir.to_string_lossy()).is_err());

        let offer = |removed: bool| MirrorWorkspaceRequest {
            shared_id: "other-computers-mod-space".into(),
            name: NAME.into(),
            display_name: None,
            folder_colors: None,
            source_name: "Laptop".into(),
            repos: Vec::new(),
            removed,
            hidden: false,
            links: false,
            link_only: false,
        };
        let before = workspaces::names(&data).len();
        assert!(mirror_workspace(&data, &dir.join("repos").to_string_lossy(), &offer(false)).is_err());
        assert_eq!(workspaces::names(&data).len(), before, "no mirror was listed");
        let _ = fs::remove_dir_all(&dir);
    }
}
