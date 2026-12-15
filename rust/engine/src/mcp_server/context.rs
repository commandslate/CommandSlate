// What a tool call reads about the pane it answers for: the launch variables
// (each with its pre-rename spelling), the launch directory, and the
// workspace directory the pane's files hang off, a relay's included.

use std::collections::HashMap;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::OnceLock;

/// Each variable's name before the rename.
const LEGACY: [(&str, &str); 9] = [
    ("WORKSPACE_ROOT", "BOARD_ROOT"),
    ("WORKSPACE_ROLE", "BOARD_ROLE"),
    ("WORKSPACE_PANE_ID", "BOARD_PANE_ID"),
    ("WORKSPACE_HARNESS", "BOARD_HARNESS"),
    ("WORKSPACE_FOLDERS", "BOARD_FOLDERS"),
    ("WORKSPACE_NAME", "BOARD_WORKSPACE_NAME"),
    ("WORKSPACE_BLENDER_INSTALLED", "BOARD_BLENDER_INSTALLED"),
    ("WORKSPACE_DEPLOY_DISABLED", "BOARD_DEPLOY_DISABLED"),
    ("COMMANDSLATE_WORKSPACE_DIR", "COMMANDSLATE_BOARD_DIR"),
];

/// A teammate's relay server: show_in_chat and the tools installed plugins give it.
pub const TEAMMATE_ROLE: &str = "teammate";

/// The teammate a teammate's relay answers for.
pub const TEAMMATE_ENV: &str = "COMMANDSLATE_TEAMMATE_ID";

/// Set ("1") on the server the engine starts only to check that it answers
/// (`chat_mcp::probe`): it serves no pane, so it never makes a workspace.
pub const PROBE_ENV: &str = "COMMANDSLATE_MCP_PROBE";

/// One pane's view of the world.
pub struct Ctx {
    env: HashMap<String, String>,
    cwd: String,
    root_dir: OnceLock<String>,
    data: OnceLock<PathBuf>,
}

impl Ctx {
    pub fn new(env: HashMap<String, String>, cwd: String) -> Self {
        Self { env, cwd, root_dir: OnceLock::new(), data: OnceLock::new() }
    }

    /// This process's variables and directory.
    pub fn from_process() -> Self {
        let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
        Self::new(std::env::vars().collect(), cwd)
    }

    /// The variable, else its old spelling.
    pub fn env(&self, name: &str) -> Option<&str> {
        let legacy = LEGACY.iter().find(|(now, _)| *now == name).map(|(_, old)| *old);
        self.env.get(name).or_else(|| legacy.and_then(|old| self.env.get(old))).map(String::as_str)
    }

    pub fn workspace_root(&self) -> String {
        self.env("WORKSPACE_ROOT").map(String::from).unwrap_or_else(|| self.cwd.clone())
    }

    pub fn role(&self) -> &str {
        self.env("WORKSPACE_ROLE").unwrap_or("director")
    }

    pub fn is_director(&self) -> bool {
        self.role() == "director"
    }

    pub fn pane_id(&self) -> Option<&str> {
        self.env("WORKSPACE_PANE_ID")
    }

    /// The teammate this pane is, for a teammate's server.
    pub fn teammate_id(&self) -> Option<&str> {
        self.env(TEAMMATE_ENV).filter(|id| !id.is_empty())
    }

    /// Started by the engine only to check that it answers (`PROBE_ENV`).
    pub fn is_probe(&self) -> bool {
        self.env(PROBE_ENV) == Some("1")
    }

    pub fn harness(&self) -> Option<&str> {
        self.env("WORKSPACE_HARNESS")
    }

    /// One per line, the root when unset.
    pub fn folders(&self) -> Vec<String> {
        let raw = self.env("WORKSPACE_FOLDERS").map(String::from).unwrap_or_else(|| self.workspace_root());
        raw.split('\n').map(str::trim).filter(|s| !s.is_empty()).map(String::from).collect()
    }

    /// The launch's `COMMANDSLATE_DATA_DIR`, else the
    /// platform's `commandslate` folder, made when missing (an older
    /// `claudeboard` one renamed into place first).
    pub fn data_root(&self) -> PathBuf {
        self.data.get_or_init(|| store_dir(self.env("COMMANDSLATE_DATA_DIR"))).clone()
    }

    /// The workspace dir, never migrated, so a
    /// legacy dir is used where it is and never renamed.
    pub fn workspace_root_dir(&self) -> &str {
        self.root_dir.get_or_init(|| self.resolve_root_dir())
    }

    /// The engine's own dir for the pane when it names one; guessed from the
    /// folders otherwise, which picks the wrong dir when two workspaces hold
    /// the same folders.
    fn resolve_root_dir(&self) -> String {
        if let Some(dir) = self.env("COMMANDSLATE_WORKSPACE_ROOT_DIR").map(str::trim) {
            if Path::new(dir).is_absolute() && Path::new(dir).is_dir() {
                return dir.to_string();
            }
        }
        let store = workspaces_data_root(&self.data_root());
        let root = self.workspace_root();
        let folders = self.folders();
        let canonical = store.join(crate::workspaces::dir_name_for(&folders, Some(&root)));
        if self.is_probe() {
            // Where its launch would have it, made by nobody: a probe reads only.
            return canonical.to_string_lossy().into_owned();
        }
        let resolved = locate(&store, &canonical, &self.workspace_name(), &folders, &root);
        resolved.to_string_lossy().into_owned()
    }

    /// The launch's name, else the root's leaf.
    pub fn workspace_name(&self) -> String {
        if let Some(name) = self.env("WORKSPACE_NAME") {
            return name.to_string();
        }
        let root = self.workspace_root();
        let leaf = root.rsplit(std::path::MAIN_SEPARATOR).next().unwrap_or_default();
        leaf.rsplit('/').next().unwrap_or_default().to_string()
    }

    /// The pinned thread dir when it is valid, else the root's.
    pub fn workspace_dir(&self) -> String {
        let root = self.workspace_root_dir();
        pinned(root, self.env("COMMANDSLATE_WORKSPACE_DIR")).unwrap_or_else(|| root.to_string())
    }

    pub fn cwd(&self) -> &str {
        &self.cwd
    }

    /// [path] against the launch directory.
    pub fn resolve(&self, path: &str) -> String {
        Path::new(&self.cwd).join(path).to_string_lossy().into_owned()
    }

    pub fn pane_dir(&self, id: &str) -> String {
        format!("{}/panes/{id}", self.workspace_dir())
    }
}

/// An absolute path at or below [root].
fn pinned(root: &str, raw: Option<&str>) -> Option<String> {
    let raw = raw?.trim();
    if raw.is_empty() || !Path::new(raw).is_absolute() {
        return None;
    }
    let pinned = normalize(raw);
    let root = normalize(root);
    (pinned == root || pinned.starts_with(&root)).then(|| pinned.to_string_lossy().into_owned())
}

/// `p.normalize`: `.` and `..` folded, separators collapsed.
fn normalize(path: &str) -> PathBuf {
    let mut out = PathBuf::new();
    for part in Path::new(path).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn normalize_folder_path(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.to_lowercase()
}

pub fn repo_leaf_name(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    match s.rfind('/') {
        Some(i) => s[i + 1..].to_string(),
        None => s,
    }
}

/// `%APPDATA%`, `~/Library/Application Support`, or
/// `$XDG_DATA_HOME` / `~/.local/share`; the cwd when none is set.
fn app_data_base() -> PathBuf {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    let cwd = || std::env::current_dir().unwrap_or_default();
    if cfg!(windows) {
        return var("APPDATA").map(PathBuf::from).unwrap_or_else(cwd);
    }
    if cfg!(target_os = "macos") {
        return var("HOME").map(|h| Path::new(&h).join("Library").join("Application Support")).unwrap_or_else(cwd);
    }
    if let Some(xdg) = var("XDG_DATA_HOME") {
        return PathBuf::from(xdg);
    }
    var("HOME").map(|h| Path::new(&h).join(".local").join("share")).unwrap_or_else(cwd)
}

/// The workspaces store dir for a release build.
fn store_dir(over: Option<&str>) -> PathBuf {
    if let Some(dir) = over.filter(|d| !d.is_empty()) {
        let dir = PathBuf::from(dir);
        if !dir.exists() {
            let _ = fs::create_dir_all(&dir);
        }
        return dir;
    }
    let base = app_data_base();
    let dir = base.join("commandslate");
    if dir.exists() {
        return dir;
    }
    let legacy = base.join("claudeboard");
    if legacy.exists() && fs::rename(&legacy, &dir).is_ok() {
        return dir;
    }
    let _ = fs::create_dir_all(&dir);
    dir
}

/// `workspaces/`, or a `boards/` not yet moved.
fn workspaces_data_root(store: &Path) -> PathBuf {
    let current = store.join("workspaces");
    if current.exists() {
        return current;
    }
    let legacy = store.join("boards");
    if fs::symlink_metadata(&legacy).is_ok_and(|m| m.is_dir()) {
        return legacy;
    }
    current
}

/// The workspace manifest's folders, or None when there is no valid one.
fn manifest_folders(dir: &Path) -> Option<Vec<String>> {
    let current = dir.join("workspace.json");
    let file = if current.exists() || !dir.join("board.json").exists() { current } else { dir.join("board.json") };
    let json: serde_json::Value = serde_json::from_str(&fs::read_to_string(file).ok()?).ok()?;
    let name = json.get("displayName")?.as_str()?;
    let folders = json.get("folders")?.as_array()?;
    (!name.is_empty()).then(|| folders.iter().filter_map(|f| f.as_str().map(String::from)).collect())
}

fn folder_set(folders: &[String]) -> Vec<String> {
    let mut set: Vec<String> = folders.iter().map(|f| normalize_folder_path(f)).collect();
    set.sort();
    set.dedup();
    set
}

fn sanitize_name(name: &str) -> String {
    let replaced: String =
        name.trim().chars().map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c < ' ' { '_' } else { c }).collect();
    let spaced = replaced.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let cut: String = spaced.trim_end_matches([' ', '.']).chars().take(100).collect();
    if cut.is_empty() {
        "workspace".into()
    } else {
        cut
    }
}

/// The workspace dir, never migrated: the canonical dir, a legacy
/// name-keyed one, one whose manifest names this folder set, else a new
/// canonical dir with its manifest.
fn locate(store: &Path, canonical: &Path, name: &str, folders: &[String], root: &str) -> PathBuf {
    if canonical.exists() {
        return canonical.to_path_buf();
    }
    let named = store.join(sanitize_name(name));
    if named != canonical && named.exists() {
        return named;
    }
    if !folders.is_empty() {
        let want = folder_set(folders);
        if let Ok(entries) = fs::read_dir(store) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) {
                    continue;
                }
                if manifest_folders(&path).is_some_and(|f| folder_set(&f) == want) {
                    return path;
                }
            }
        }
    }
    let _ = fs::create_dir_all(canonical);
    crate::workspaces::write_manifest(canonical, name, folders, Some(root));
    canonical.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_workspace_on_the_same_folders_keeps_its_own_dir() {
        let data = std::env::temp_dir().join(format!("cs-ctx-twin-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let store = data.join("workspaces");
        let folders = vec!["/work/app".to_string()];
        let first = store.join(crate::workspaces::dir_name_for(&folders, Some("/work/app")));
        let second = store.join("app-twin");
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        let env = |pinned: Option<&Path>| {
            let mut env = HashMap::from([
                ("COMMANDSLATE_DATA_DIR".to_string(), data.to_string_lossy().into_owned()),
                ("WORKSPACE_ROOT".to_string(), "/work/app".to_string()),
                ("WORKSPACE_FOLDERS".to_string(), "/work/app".to_string()),
                ("WORKSPACE_NAME".to_string(), "app-twin".to_string()),
            ]);
            if let Some(dir) = pinned {
                env.insert("COMMANDSLATE_WORKSPACE_ROOT_DIR".into(), dir.to_string_lossy().into_owned());
            }
            Ctx::new(env, "/work/app".into())
        };
        assert_eq!(env(Some(&second)).workspace_root_dir(), second.to_string_lossy());
        assert_eq!(env(None).workspace_root_dir(), first.to_string_lossy());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_probe_makes_no_workspace_even_run_in_the_apps_data() {
        let data = std::env::temp_dir().join(format!("cs-ctx-probe-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(data.join("workspaces")).unwrap();
        let cwd = data.to_string_lossy().into_owned();
        let ctx = |probe: bool| {
            let mut env = HashMap::from([("COMMANDSLATE_DATA_DIR".to_string(), cwd.clone())]);
            if probe {
                env.insert(PROBE_ENV.into(), "1".into());
            }
            Ctx::new(env, cwd.clone())
        };
        let probe = ctx(true);
        let _ = probe.workspace_root_dir();
        let _ = probe.workspace_dir();
        assert_eq!(fs::read_dir(data.join("workspaces")).unwrap().count(), 0, "a probe wrote a workspace");
        // A pane's server run there would make one: the probe is what keeps it out.
        let _ = ctx(false).workspace_root_dir();
        assert_eq!(fs::read_dir(data.join("workspaces")).unwrap().count(), 1);
        let _ = fs::remove_dir_all(&data);
    }
}
