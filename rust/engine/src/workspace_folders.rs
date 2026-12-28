//! New folders for a workspace (wsf1), made inside its root: an empty one by name, or a repo cloned from
//! its link. The machine's own git does the signing in; no credential passes
//! through here.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{json, Value};

use crate::wire::ERROR_BAD_REQUEST;
use crate::workspaces::{root_of, WsError};
use crate::worktree_setup::run_bounded;

const RESERVED: [&str; 4] = ["con", "prn", "aux", "nul"];

fn refused(why: impl Into<String>) -> WsError {
    (ERROR_BAD_REQUEST, why.into())
}

pub(crate) fn reserved(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let numbered = |stem: &str| name.strip_prefix(stem).is_some_and(|n| n.len() == 1 && n.chars().all(|c| c.is_ascii_digit()));
    RESERVED.contains(&name.as_str()) || numbered("com") || numbered("lpt")
}

/// What a new folder may be called.
fn new_folder_name(name: &str) -> Result<&str, WsError> {
    let ok = !name.is_empty()
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
        && !reserved(name);
    if ok {
        Ok(name)
    } else {
        Err(refused(format!("{name:?} is not a folder name: lowercase letters, digits and single dashes only")))
    }
}

/// A cloned repo keeps its own name, so this is looser than a new folder's:
/// one path segment that is neither hidden nor an option to git.
fn clone_folder_name(name: &str) -> Result<&str, WsError> {
    let ok = !name.is_empty()
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && !name.starts_with(['.', '-'])
        && !name.ends_with('.')
        && !reserved(name);
    if ok {
        Ok(name)
    } else {
        Err(refused(format!("{name:?} is not a folder name")))
    }
}

/// The link as `git clone` takes it. Only transports that reach a repo are
/// let through, so a link can never be read as an option or run a command.
fn clone_url(raw: &str) -> Result<String, WsError> {
    let url = raw.trim().trim_end_matches('/');
    let not_a_link = || refused("that is not a link git can clone");
    if url.is_empty() || url.starts_with('-') || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(not_a_link());
    }
    if let Some((scheme, rest)) = url.split_once("://") {
        let known = ["https", "http", "ssh", "git"].contains(&scheme.to_ascii_lowercase().as_str());
        let host = rest.split('/').next().unwrap_or_default();
        if !known || host.is_empty() || host.starts_with('-') || !rest.contains('/') {
            return Err(not_a_link());
        }
        return Ok(url.to_string());
    }
    // scp-style: user@host:owner/repo.
    let scp = url.split_once(':').is_some_and(|(at, path)| {
        let host_ok = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'));
        at.split_once('@').is_some_and(|(user, host)| host_ok(user) && host_ok(host)) && !path.is_empty() && !path.starts_with('/')
    });
    if scp {
        Ok(url.to_string())
    } else {
        Err(not_a_link())
    }
}

/// The repo's name from its link: the last segment without `.git`.
fn name_from(url: &str) -> &str {
    let last = url.rsplit(['/', ':']).next().unwrap_or_default();
    last.strip_suffix(".git").unwrap_or(last)
}

fn told(path: &Path) -> Value {
    json!({"type": "folder", "path": path.to_string_lossy()})
}

/// Where a folder is made, cloned or listed: a workspace's root, or a root
/// named outright while a new workspace is being chosen and none exists yet.
pub enum Place {
    Workspace(String),
    Root(String),
}

impl Place {
    /// `root` when the request names one, else its `workspaceDir`.
    pub fn of(workspace_dir: Option<String>, root: Option<String>) -> Self {
        match root.filter(|r| !r.trim().is_empty()) {
            Some(root) => Place::Root(root),
            None => Place::Workspace(workspace_dir.unwrap_or_default()),
        }
    }

    fn dir(&self, data_root: &Path) -> Result<PathBuf, WsError> {
        match self {
            Place::Workspace(dir) => root_of(data_root, dir),
            Place::Root(root) => {
                let path = PathBuf::from(root);
                if path.is_absolute() && path.is_dir() {
                    Ok(path)
                } else {
                    Err(refused(format!("{root} is not a folder")))
                }
            }
        }
    }

    /// A workspace's folders keep the strict rule; a new workspace or
    /// project chosen at first run takes any name the file system can hold.
    fn new_name<'a>(&self, name: &'a str) -> Result<&'a str, WsError> {
        match self {
            Place::Workspace(_) => new_folder_name(name),
            Place::Root(_) => any_folder_name(name),
        }
    }
}

/// A name every platform's file system can hold.
/// A leading dot is refused too, as a hidden folder is never listed.
fn any_folder_name(name: &str) -> Result<&str, WsError> {
    let ok = !name.is_empty()
        && !name.chars().any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !name.starts_with('.')
        && !name.ends_with(['.', ' '])
        && !reserved(name.split('.').next().unwrap_or(name));
    if ok {
        Ok(name)
    } else {
        Err(refused(format!("{name:?} is not a folder name")))
    }
}

/// `createFolder`: `<root>/<name>`, made when it is not there yet.
pub fn create(data_root: &Path, place: &Place, name: &str) -> Result<Value, WsError> {
    let target = place.dir(data_root)?.join(place.new_name(name.trim())?);
    if target.exists() && !target.is_dir() {
        return Err(refused(format!("{} is a file", target.display())));
    }
    fs::create_dir_all(&target).map_err(|e| refused(format!("{}: {e}", target.display())))?;
    Ok(told(&target))
}

/// How a clone is cut.
#[derive(Default)]
pub struct CloneOptions {
    pub branch: Option<String>,
    /// `--depth 1`, with `--shallow-submodules` when submodules come too.
    pub shallow: bool,
    pub submodules: bool,
}

impl CloneOptions {
    /// The branch is joined to its flag (`--branch=x`), so it can never read
    /// as one.
    fn args(&self) -> Result<Vec<String>, WsError> {
        let mut args = Vec::new();
        if let Some(branch) = self.branch.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
            if branch.starts_with('-') || branch.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err(refused(format!("{branch:?} is not a branch name")));
            }
            args.push(format!("--branch={branch}"));
        }
        if self.shallow {
            args.extend(["--depth".into(), "1".into()]);
        }
        if self.submodules {
            args.push("--recurse-submodules".into());
            if self.shallow {
                args.push("--shallow-submodules".into());
            }
        }
        Ok(args)
    }
}

/// `cloneRepo`: the repo cloned into `<root>/<name>`. A failed clone leaves
/// nothing behind.
pub fn clone(data_root: &Path, place: &Place, url: &str, name: Option<&str>, options: &CloneOptions) -> Result<Value, WsError> {
    clone_with_progress(data_root, place, url, name, options, false, |_| {})
}

/// Clones a repo into `<root>/<name>`, streaming `git clone --progress`
/// percentages to `on_progress`. When `allow_local_file` is true, `file://`
/// URLs (for LAN/local test remotes) are accepted alongside https/http/ssh/git/scp.
pub fn clone_with_progress(
    data_root: &Path,
    place: &Place,
    url: &str,
    name: Option<&str>,
    options: &CloneOptions,
    allow_local_file: bool,
    mut on_progress: impl FnMut(u8),
) -> Result<Value, WsError> {
    let url = if allow_local_file && url.trim().starts_with("file://") {
        let u = url.trim().trim_end_matches('/');
        if u.chars().any(|c| c.is_whitespace() || c.is_control()) {
            return Err(refused("that is not a link git can clone"));
        }
        u.to_string()
    } else {
        clone_url(url)?
    };
    let flags = options.args()?;
    let name = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(name) => name,
        None => name_from(&url),
    };
    let root = place.dir(data_root)?;
    let target: PathBuf = root.join(clone_folder_name(name)?);
    if target.exists() {
        return Err(refused(format!("{name} is already in {}", root.display())));
    }
    let mut child = Command::new("git")
        .arg("clone")
        .arg("--progress")
        .args(&flags)
        .arg("--")
        .arg(&url)
        .arg(&target)
        .current_dir(&root)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| refused(format!("git: {e}")))?;

    let mut last_lines = Vec::<String>::new();
    let mut last_pct: Option<u8> = None;
    if let Some(mut stderr) = child.stderr.take() {
        use std::io::Read as _;
        let mut buf = [0u8; 4096];
        let mut pending = String::new();
        while let Ok(n) = stderr.read(&mut buf) {
            if n == 0 {
                break;
            }
            pending.push_str(&String::from_utf8_lossy(&buf[..n]));
            while let Some(pos) = pending.find(['\r', '\n']) {
                let line = pending[..pos].trim().to_string();
                pending.drain(..=pos);
                if !line.is_empty() {
                    if let Some(pct) = parse_git_progress_percent(&line) {
                        if last_pct != Some(pct) {
                            last_pct = Some(pct);
                            on_progress(pct);
                        }
                    }
                    last_lines.push(line);
                    if last_lines.len() > 20 {
                        last_lines.remove(0);
                    }
                }
            }
        }
        let tail = pending.trim().to_string();
        if !tail.is_empty() {
            last_lines.push(tail);
        }
    }
    let status = child.wait().map_err(|e| refused(format!("git: {e}")))?;
    if status.success() {
        return Ok(told(&target));
    }
    let _ = fs::remove_dir_all(&target);
    Err(refused(why_not_cloned(&last_lines)))
}

/// What git gave as its reason: its last `fatal:` line, as the advice it may
/// print after one ("... and the repository exists.") says nothing alone.
fn why_not_cloned(lines: &[String]) -> String {
    let said = |l: &&String| l.starts_with("fatal:");
    lines.iter().rev().find(said).or(lines.last()).cloned().unwrap_or_else(|| "git clone failed".into())
}

/// `moveFolderIn`: the folder at [from] moved into the root under its own
/// name, so a project made anywhere can join a space. Paths are compared
/// resolved, so a symlink or a mis-cased spelling cannot slip past a check;
/// the answer is spelled from the root as the request gave it.
pub fn move_in(data_root: &Path, place: &Place, from: &str) -> Result<Value, WsError> {
    let root = place.dir(data_root)?;
    let given = PathBuf::from(from.trim());
    if !given.is_absolute() || !given.is_dir() {
        return Err(refused(format!("{} is not a folder", given.display())));
    }
    let real = |p: &Path| fs::canonicalize(p).map_err(|e| refused(format!("{}: {e}", p.display())));
    let source = real(&given)?;
    let real_root = real(&root)?;
    if source.parent() == Some(real_root.as_path()) {
        return Ok(told(&root.join(source.file_name().unwrap_or_default())));
    }
    let Some(name) = source.file_name().filter(|_| source.parent().is_some()) else {
        return Err(refused(format!("{} is the top of a disk", source.display())));
    };
    let home = crate::skills::home_dir().and_then(|h| fs::canonicalize(h).ok());
    if home.as_deref() == Some(source.as_path()) {
        return Err(refused("the home folder cannot be moved into a space"));
    }
    if real_root.starts_with(&source) {
        return Err(refused(format!("{} holds {}, so it cannot move into it", source.display(), root.display())));
    }
    if fs::canonicalize(data_root).is_ok_and(|d| d.starts_with(&source)) {
        return Err(refused(format!("{} holds CommandSlate's own data", source.display())));
    }
    // A linked worktree's or submodule's .git is a file naming its repo, which a move would leave pointing at nothing.
    if source.join(".git").is_file() {
        return Err(refused(format!("{} is a git worktree or submodule; move its main repo instead", source.display())));
    }
    let target = root.join(name);
    if fs::symlink_metadata(&target).is_ok() {
        return Err(refused(format!("{} is already in {}", name.to_string_lossy(), root.display())));
    }
    match fs::rename(&source, &target) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::CrossesDevices => {
            // Nothing is deleted until the whole copy is in place, and only a target this made is cleared.
            fs::create_dir(&target).map_err(|e| refused(format!("{}: {e}", target.display())))?;
            if let Err(e) = copy_into(&source, &target) {
                let _ = fs::remove_dir_all(&target);
                return Err(refused(format!("could not copy {} into {}: {e}", source.display(), root.display())));
            }
            // The copy is whole, so a source that will not go is only left behind, never lost.
            let _ = fs::remove_dir_all(&source);
        }
        Err(e) => return Err(refused(format!("could not move {}: {e}", source.display()))),
    }
    Ok(told(&target))
}

/// The git repos directly inside [folder], by name.
fn repos_in(data_root: &Path, folder: &Path) -> Vec<String> {
    listed(data_root, folder, &[])
        .unwrap_or_default()
        .iter()
        .filter(|f| f["git"] == true)
        .filter_map(|f| f["path"].as_str().map(str::to_string))
        .collect()
}

/// `linkFolders`: [folders], from anywhere on this machine, on workspace
/// [workspace_dir]'s list, each left where it is. Every pick goes through
/// the thread picker's guards ([crate::worktrees::picked_folder]). One that
/// is no repo adds the repos directly inside it, or with none is told back
/// in `notRepos`, unless [initialise] makes it one. All are checked before
/// any is initialised or added. [replaces] leaves the list, and the first
/// folder added takes its place.
pub fn link(data_root: &Path, workspace_dir: &str, folders: &[String], initialise: bool, replaces: Option<&str>) -> Result<Value, WsError> {
    use crate::worktrees::picked_folder;
    let dir = crate::threads::known_workspace(data_root, workspace_dir).map_err(|e| (crate::wire::ERROR_UNKNOWN_WORKSPACE, e))?;
    let current = crate::workspaces::folders(data_root, &dir);
    let place = replaces.and_then(|old| current.iter().position(|f| folder_key(f) == folder_key(old)));
    if replaces.is_some() && place.is_none() {
        return Err(refused("that folder is not one of the project's"));
    }
    let mut list: Vec<String> = current.iter().enumerate().filter(|(i, _)| Some(*i) != place).map(|(_, f)| f.clone()).collect();
    let (mut added, mut not_repos): (Vec<String>, Vec<String>) = (Vec::new(), Vec::new());
    for folder in folders {
        let folder = folder.trim();
        let (found, bare) = match picked_folder(data_root, workspace_dir, folder, false) {
            Ok(path) => (vec![path], false),
            Err((code, _)) if code == crate::wire::ERROR_NOT_A_REPO => {
                let real = fs::canonicalize(folder).map_err(|e| refused(format!("{folder}: {e}")))?;
                let real = PathBuf::from(crate::worktrees::without_verbatim_prefix(&real.to_string_lossy()));
                let inside = repos_in(data_root, &real);
                if inside.is_empty() {
                    (vec![real.to_string_lossy().into_owned()], true)
                } else {
                    (inside, false)
                }
            }
            Err(e) => return Err(e),
        };
        for path in found {
            if list.iter().chain(&added).chain(&not_repos).any(|f| folder_key(f) == folder_key(&path)) {
                continue;
            }
            // Threads, agents and mentions name a repo by its folder's name.
            let name = crate::worktrees::leaf_of(&path);
            if let Some(same) = list.iter().chain(&added).chain(&not_repos).find(|f| crate::worktrees::leaf_of(f).eq_ignore_ascii_case(&name)) {
                return Err(refused(format!("the project already has a folder named {name}, at {same}; rename one of them to have both")));
            }
            if bare { &mut not_repos } else { &mut added }.push(path);
        }
    }
    if initialise {
        for folder in std::mem::take(&mut not_repos) {
            added.push(picked_folder(data_root, workspace_dir, &folder, true)?);
        }
    }
    let at = place.unwrap_or(list.len());
    if added.is_empty() {
        list = current;
    } else {
        list.splice(at..at, added.iter().cloned());
    }
    let change = crate::workspaces::Change { folders: Some(list.into_iter().map(Value::from).collect()), ..Default::default() };
    let workspace = crate::workspaces::update(data_root, workspace_dir, change)?;
    Ok(json!({"type": "foldersLinked", "workspace": workspace, "added": added, "notRepos": not_repos}))
}

/// What is in [from] copied into the empty folder [to]: symlinks stay links,
/// and files and folders keep their permissions.
fn copy_into(from: &Path, to: &Path) -> std::io::Result<()> {
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let (src, dst) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            copy_link(&src, &dst)?;
        } else if kind.is_dir() {
            fs::create_dir(&dst)?;
            copy_into(&src, &dst)?;
        } else {
            fs::copy(&src, &dst)?;
        }
    }
    // Last, so a read-only folder is still written into first.
    fs::set_permissions(to, fs::metadata(from)?.permissions())?;
    Ok(())
}

#[cfg(unix)]
fn copy_link(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(fs::read_link(src)?, dst)
}

/// Windows tells a directory link from a file link, so the link's own kind is kept.
#[cfg(windows)]
fn copy_link(src: &Path, dst: &Path) -> std::io::Result<()> {
    let link = fs::read_link(src)?;
    if fs::metadata(src).is_ok_and(|m| m.is_dir()) {
        std::os::windows::fs::symlink_dir(link, dst)
    } else {
        std::os::windows::fs::symlink_file(link, dst)
    }
}

fn parse_git_progress_percent(line: &str) -> Option<u8> {
    let pct_idx = line.find('%')?;
    let prefix = line[..pct_idx].trim_end();
    let digits_start = prefix.rfind(|c: char| !c.is_ascii_digit()).map_or(0, |i| i + 1);
    let num: u8 = prefix[digits_start..].parse().ok()?;
    Some(num.min(100))
}

/// The folder key the workspace compares paths by: forward slashes,
/// lowercase, no trailing slash.
fn folder_key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// `rootFolders`: every folder directly under the workspace's root, each
/// saying whether the workspace already lists it and whether it is a git
/// repo. Folders from anywhere else join with [link].
pub fn root_folders(data_root: &Path, place: &Place) -> Result<Value, WsError> {
    let root = place.dir(data_root)?;
    let linked: Vec<String> = match place {
        Place::Workspace(dir) => crate::workspaces::folders(data_root, Path::new(dir)).iter().map(|f| folder_key(f)).collect(),
        Place::Root(_) => Vec::new(),
    };
    let folders = listed(data_root, &root, &linked)?;
    Ok(json!({"type": "rootFolders", "root": root.to_string_lossy(), "folders": folders}))
}

/// The folders under [root] a person would pick, by name: hidden ones and
/// the worktrees collection are left out.
fn listed(data_root: &Path, root: &Path, linked: &[String]) -> Result<Vec<Value>, WsError> {
    let worktrees = folder_key(&crate::worktrees::worktrees_root(data_root));
    let entries = fs::read_dir(root).map_err(|e| refused(format!("{}: {e}", root.display())))?;
    let mut folders: Vec<(String, Value)> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let path = e.path();
            let shown = path.to_string_lossy().into_owned();
            if name.starts_with('.') || name.eq_ignore_ascii_case("_worktrees") || folder_key(&shown) == worktrees {
                return None;
            }
            Some((
                name.to_lowercase(),
                json!({
                    "path": shown,
                    "name": name,
                    "linked": linked.contains(&folder_key(&shown)),
                    "git": path.join(".git").exists(),
                }),
            ))
        })
        .collect();
    folders.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(folders.into_iter().map(|(_, f)| f).collect())
}

/// The folder whose subfolders are the workspaces a
/// new one is chosen from. `workspacesRoot` in settings.json when it is set,
/// else `Developer/Workspaces` in the home folder, falling back to a
/// `Workspaces` already there (and on Windows a `Documents/Workspaces`). Not
/// Documents for a new one: iCloud and OneDrive sync it, which churns `.git`
/// and can leave files in the cloud only, and macOS guards it behind a prompt.
fn workspaces_root_path(data_root: &Path) -> Option<(PathBuf, bool)> {
    let chosen = crate::settings::read(data_root)["values"]["workspacesRoot"]
        .as_str()
        .map(str::trim)
        .filter(|r| Path::new(r).is_absolute())
        .map(PathBuf::from);
    if let Some(root) = chosen {
        return Some((root, true));
    }
    let home = PathBuf::from(crate::worktrees::home_dir()?);
    Some((default_workspaces_root(&home, cfg!(windows)), false))
}

/// The folder new workspaces are made in ([workspaces_root_path]), whether
/// or not it is there yet.
pub(crate) fn workspaces_root_dir(data_root: &Path) -> Option<PathBuf> {
    workspaces_root_path(data_root).map(|(root, _)| root)
}

/// The default under [home]: `Developer/Workspaces`, unless only an older
/// default is there already, which stays where its workspaces are.
fn default_workspaces_root(home: &Path, windows: bool) -> PathBuf {
    let recommended = home.join("Developer").join("Workspaces");
    if recommended.is_dir() {
        return recommended;
    }
    let mut legacy = vec![home.join("Workspaces")];
    if windows {
        legacy.insert(0, home.join("Documents").join("Workspaces"));
    }
    legacy.into_iter().find(|p| p.is_dir()).unwrap_or(recommended)
}

/// `workspacesRoot`: that folder, whether it is there, and its workspaces.
/// With `create` it is made first, the one thing this writes.
pub fn workspaces_root(data_root: &Path, create: bool) -> Result<Value, WsError> {
    let (root, custom) = workspaces_root_path(data_root).ok_or_else(|| refused("there is no home folder"))?;
    if create {
        fs::create_dir_all(&root).map_err(|e| refused(format!("{}: {e}", root.display())))?;
    }
    let exists = root.is_dir();
    let folders = if exists { listed(data_root, &root, &[])? } else { Vec::new() };
    Ok(json!({
        "type": "workspacesRoot",
        "root": root.to_string_lossy(),
        "custom": custom,
        "exists": exists,
        "folders": folders,
    }))
}

/// The Default space's folder, under the workspaces root. Not translated: it
/// is a path other tools see.
const DEFAULT_SPACE_FOLDER: &str = "default-space";

/// `firstRunDefaultSpaceHost`: on first run only (no workspace saved, and
/// none made this way before), `<workspaces root>/default-space` is made
/// (reused when it is there) and saved as the home of a workspace named
/// [name] with no projects: its root and the director's cwd, not one of its
/// folders, and not git-initialised, since its projects are made inside it as
/// repos of their own. A new operator so starts on a board rather than the
/// picker. Null otherwise, so deleting it brings the picker back.
///
/// Kept for older clients only: a current client never asks, and a fresh
/// install names its first space on the welcome instead. Nothing here runs
/// unless asked, so the engine itself never makes one.
pub fn default_space(data_root: &Path, name: &str) -> Result<Value, WsError> {
    let none = || json!({"type": "defaultSpace", "workspace": null});
    if !crate::workspaces::names(data_root).is_empty() || crate::settings::default_space_created(data_root) {
        return Ok(none());
    }
    let Some((root, _)) = workspaces_root_path(data_root) else { return Ok(none()) };
    let folder = root.join(DEFAULT_SPACE_FOLDER);
    if fs::create_dir_all(&folder).is_err() {
        return Ok(none());
    }
    let path = folder.to_string_lossy().to_string();
    let workspace = crate::workspaces::create(data_root, Some(name), &[], Some(&path))?;
    crate::settings::set_default_space_created(data_root)?;
    Ok(json!({"type": "defaultSpace", "workspace": workspace}))
}

/// Initialises git for each folder: `git init` where it is not already
/// inside a work tree. Each answers alone; one that fails says why.
pub fn init_repos(folders: &[Value]) -> Value {
    let results: Vec<Value> = folders
        .iter()
        .filter_map(Value::as_str)
        .map(|folder| {
            let path = Path::new(folder);
            if !path.is_absolute() || !path.is_dir() {
                return json!({"path": folder, "initialized": false, "error": "the folder is not there"});
            }
            let mut probe = Command::new("git");
            probe.args(["rev-parse", "--is-inside-work-tree"]).current_dir(path);
            quiet(&mut probe);
            let inside = run_bounded(probe, Some(PROBE_TIMEOUT));
            if inside.exit_code == Some(0) && inside.output.trim() == "true" {
                return json!({"path": folder, "initialized": false});
            }
            let mut init = Command::new("git");
            init.args(["init", "-q"]).current_dir(path);
            quiet(&mut init);
            let done = run_bounded(init, Some(PROBE_TIMEOUT));
            if done.exit_code == Some(0) {
                json!({"path": folder, "initialized": true})
            } else {
                let why = done.output.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("git init failed");
                json!({"path": folder, "initialized": false, "error": why.trim()})
            }
        })
        .collect();
    json!({"type": "initRepos", "folders": results})
}

/// A probe never prompts: not git, not a credential helper, not gh or glab.
fn quiet(command: &mut Command) {
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GLAB_CHECK_UPDATE", "false")
        .env("NO_COLOR", "1");
}

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// One host CLI that can list the operator's repos.
struct HostCli {
    host: &'static str,
    cli: &'static str,
    list: &'static str,
    full_name: &'static str,
    https: &'static str,
    ssh: &'static str,
    updated: &'static str,
}

/// GitHub: owned, collaborator and org repos, most recently pushed first.
/// GitLab: member projects, most recently active first. One page of 100 each.
const HOST_CLIS: [HostCli; 2] = [
    HostCli {
        host: "github",
        cli: "gh",
        list: "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member",
        full_name: "full_name",
        https: "clone_url",
        ssh: "ssh_url",
        updated: "pushed_at",
    },
    HostCli {
        host: "gitlab",
        cli: "glab",
        list: "projects?membership=true&order_by=last_activity_at&per_page=100&simple=true",
        full_name: "path_with_namespace",
        https: "http_url_to_repo",
        ssh: "ssh_url_to_repo",
        updated: "last_activity_at",
    },
];

/// The first JSON value in a run's output; stderr follows stdout there.
fn first_json(output: &str) -> Option<Value> {
    serde_json::Deserializer::from_str(output).into_iter::<Value>().next()?.ok()
}

fn host_repo(cli: &HostCli, entry: &Value) -> Option<Value> {
    let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
    let private = if cli.host == "github" {
        entry.get("private") == Some(&Value::Bool(true))
    } else {
        // Some GitLab versions leave `visibility` out of the simple view; unknown is not private.
        text("visibility").is_some_and(|v| v != "public")
    };
    Some(json!({
        "fullName": text(cli.full_name)?,
        "description": text("description"),
        "private": private,
        "httpsUrl": text(cli.https)?,
        "sshUrl": text(cli.ssh)?,
        "updatedAt": text(cli.updated),
    }))
}

/// What one CLI lists, or None when it is not installed or not signed in.
/// The CLI calls its host's API itself, so no token passes through here.
fn host_source(cli: &HostCli) -> Option<Value> {
    let exe = crate::ship::cli_path(cli.cli)?;
    let run = |args: &[&str]| {
        let mut command = Command::new(&exe);
        command.args(args);
        quiet(&mut command);
        run_bounded(command, Some(PROBE_TIMEOUT))
    };
    if !run(&["auth", "status"]).ok() {
        return None;
    }
    let (list, protocol) = std::thread::scope(|s| {
        let list = s.spawn(|| run(&["api", cli.list]));
        let protocol = run(&["config", "get", "git_protocol"]);
        (list.join().ok(), protocol)
    });
    let prefer_ssh = protocol.ok() && protocol.output.trim() == "ssh";
    let (repos, error) = match list {
        None => (Vec::new(), Some(format!("{} api failed", cli.cli))),
        Some(list) if list.timed_out => (Vec::new(), Some(format!("{} api timed out", cli.cli))),
        // The CLI's own words; neither prints the token in an error.
        Some(list) if !list.ok() => {
            let last = list.output.lines().rev().map(str::trim).find(|l| !l.is_empty());
            (Vec::new(), Some(last.map_or_else(|| format!("{} api failed", cli.cli), String::from)))
        }
        Some(list) => match first_json(&list.output) {
            Some(Value::Array(entries)) => (entries.iter().filter_map(|e| host_repo(cli, e)).collect(), None),
            _ => (Vec::new(), Some(format!("could not read {}'s answer", cli.cli))),
        },
    };
    Some(json!({"host": cli.host, "cli": cli.cli, "preferSsh": prefer_ssh, "repos": repos, "error": error}))
}

/// `hostRepos`: the repos each signed-in `gh` and `glab` can see, so a repo
/// is cloned without its link. One failing source carries its error and
/// never hides the other.
pub fn host_repos() -> Value {
    let sources: Vec<Value> = std::thread::scope(|s| {
        let asked: Vec<_> = HOST_CLIS.iter().map(|cli| s.spawn(move || host_source(cli))).collect();
        asked.into_iter().filter_map(|a| a.join().ok().flatten()).collect()
    });
    json!({"type": "hostRepos", "sources": sources})
}

/// `remoteBranches`: a link's branches and its default, from `git ls-remote
/// --symref`, signing in as a clone does. A failure is an answer with its
/// error, so the branch list never stands in a clone's way.
pub fn remote_branches(url: &str) -> Result<Value, WsError> {
    let url = clone_url(url)?;
    let mut command = Command::new("git");
    command.args(["ls-remote", "--symref", "--"]).arg(&url).args(["HEAD", "refs/heads/*"]);
    quiet(&mut command);
    let run = run_bounded(command, Some(PROBE_TIMEOUT));
    if !run.ok() {
        let error = if run.timed_out {
            "git ls-remote timed out".to_string()
        } else {
            run.output.lines().rev().map(str::trim).find(|l| !l.is_empty()).unwrap_or("git ls-remote failed").to_string()
        };
        return Ok(json!({"type": "remoteBranches", "branches": [], "error": error}));
    }
    let mut default = None;
    let mut branches = Vec::new();
    for line in run.output.lines() {
        if let Some(head) = line.strip_prefix("ref: refs/heads/").and_then(|r| r.strip_suffix("\tHEAD")) {
            default = Some(head.to_string());
        } else if let Some((_, name)) = line.split_once("\trefs/heads/") {
            branches.push(name.to_string());
        }
    }
    // The default first, then the rest as git listed them.
    if let Some(at) = default.as_ref().and_then(|d| branches.iter().position(|b| b == d)) {
        let head = branches.remove(at);
        branches.insert(0, head);
    }
    Ok(json!({"type": "remoteBranches", "branches": branches, "defaultBranch": default}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_link_is_never_an_option_or_a_command() {
        for bad in ["", "--upload-pack=x", "ext::sh -c x", "ext::sh", "file:///etc", "https://-x/y", "a b", "/tmp/repo"] {
            assert!(clone_url(bad).is_err(), "{bad}");
        }
        for good in ["https://example.com/o/r.git", "ssh://git@example.com/o/r", "git@example.com:o/r.git"] {
            assert!(clone_url(good).is_ok(), "{good}");
        }
        assert_eq!(name_from("git@example.com:o/r.git"), "r");
        assert_eq!(name_from("https://example.com/o/my-repo"), "my-repo");
    }

    #[test]
    fn the_default_root_is_developer_unless_an_older_one_holds_the_workspaces() {
        let home = std::env::temp_dir().join(format!("cs-ws-root-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        std::fs::create_dir_all(&home).unwrap();
        let developer = home.join("Developer").join("Workspaces");
        assert_eq!(default_workspaces_root(&home, true), developer);
        std::fs::create_dir_all(home.join("Documents").join("Workspaces")).unwrap();
        assert_eq!(default_workspaces_root(&home, true), home.join("Documents").join("Workspaces"));
        assert_eq!(default_workspaces_root(&home, false), developer);
        std::fs::create_dir_all(&developer).unwrap();
        assert_eq!(default_workspaces_root(&home, true), developer);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn folders_from_anywhere_join_where_they_are_and_a_refusal_adds_none() {
        let scratch = std::env::temp_dir().join(format!("cs-engine-link-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let (data, root) = (scratch.join("data"), scratch.join("space"));
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&root).unwrap();
        let scratch = fs::canonicalize(&scratch).unwrap();
        let folder = |path: &str, git: bool| {
            let dir = scratch.join(path);
            fs::create_dir_all(&dir).unwrap();
            if git {
                assert!(Command::new("git").args(["init", "-q"]).current_dir(&dir).status().unwrap().success());
            }
            dir.to_string_lossy().into_owned()
        };
        let (api, web, plain) = (folder("code/api", true), folder("work/web", true), folder("work/notes", false));
        let (many_a, many_b) = (folder("many/a", true), folder("many/b", true));
        let other_api = folder("old/api", true);
        let space = |name: &str| {
            let made = crate::workspaces::create(&data, Some(name), &[], Some(&root.to_string_lossy())).unwrap();
            made["workspaceDir"].as_str().unwrap().to_string()
        };
        let (one, two) = (space("One"), space("Two"));
        let add = |dir: &str, folders: &[&str], initialise: bool, replaces: Option<&str>| {
            link(&data, dir, &folders.iter().map(|f| f.to_string()).collect::<Vec<_>>(), initialise, replaces)
        };
        let listed = |dir: &str| crate::workspaces::folders(&data, Path::new(dir));

        let told = add(&one, &[&api, &plain], false, None).unwrap();
        assert_eq!((&told["added"], &told["notRepos"]), (&json!([api]), &json!([plain])));
        assert!(Path::new(&api).join(".git").is_dir() && !root.join("api").exists(), "left where it was");
        assert!(!Path::new(&plain).join(".git").exists(), "no git without a yes");
        // The yes, and a folder of repos, which adds the repos in it.
        add(&one, &[&plain], true, None).unwrap();
        add(&one, &[&scratch.join("many").to_string_lossy()], false, None).unwrap();
        assert_eq!(listed(&one), [&api, &plain, &many_a, &many_b].map(String::clone));

        // A name already taken, and the app's own folders, refuse the whole pick; one there already changes nothing.
        for bad in [other_api.as_str(), &data.to_string_lossy(), "/", "nowhere"] {
            assert!(add(&one, &[&web, bad], false, None).is_err(), "{bad}");
        }
        assert_eq!(add(&one, &[&api], false, None).unwrap()["added"], json!([]));
        assert_eq!(listed(&one).len(), 4);

        // The same folder may be in two projects.
        add(&two, &[&api], false, None).unwrap();
        assert_eq!(listed(&two), [api.clone()]);

        // Gone from disk, a folder is said to be missing, blocks no other change, and gives its place to where it went.
        let moved = scratch.join("moved").join("api");
        fs::create_dir_all(moved.parent().unwrap()).unwrap();
        fs::rename(&api, &moved).unwrap();
        assert_eq!(add(&one, &[&web], false, None).unwrap()["workspace"]["missing"], json!([api]));
        let moved = moved.to_string_lossy().into_owned();
        let told = add(&one, &[&moved], false, Some(&api)).unwrap();
        assert!(told["workspace"].get("missing").is_none());
        assert_eq!(listed(&one)[0], moved);
        let _ = fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_folder_moved_in_arrives_whole_and_a_refused_one_is_untouched() {
        let scratch = std::env::temp_dir().join(format!("cs-engine-move-in-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let (data, root, elsewhere) = (scratch.join("data"), scratch.join("space"), scratch.join("elsewhere"));
        for dir in [&data, &root, &elsewhere] {
            fs::create_dir_all(dir).unwrap();
        }
        let place = Place::Root(root.to_string_lossy().into_owned());
        let project = elsewhere.join("My App");
        fs::create_dir_all(project.join("src")).unwrap();
        fs::write(project.join("src").join("main.ts"), "hi").unwrap();

        let moved = move_in(&data, &place, &project.to_string_lossy()).unwrap();
        let target = root.join("My App");
        assert_eq!(moved["path"], target.to_string_lossy().as_ref());
        assert_eq!(fs::read_to_string(target.join("src").join("main.ts")).unwrap(), "hi");
        assert!(!project.exists());
        // Already in the root: answered as it is.
        assert_eq!(move_in(&data, &place, &target.to_string_lossy()).unwrap()["path"], moved["path"]);

        // A name already taken, a folder holding the root, and a worktree are refused and left where they are.
        let clash = elsewhere.join("My App");
        fs::create_dir_all(&clash).unwrap();
        fs::write(clash.join("keep"), "x").unwrap();
        assert!(move_in(&data, &place, &clash.to_string_lossy()).is_err());
        assert_eq!(fs::read_to_string(clash.join("keep")).unwrap(), "x");
        assert!(move_in(&data, &place, &scratch.to_string_lossy()).is_err());
        assert!(move_in(&data, &place, &data.to_string_lossy()).is_err());
        assert!(data.is_dir());
        let worktree = elsewhere.join("wt");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), "gitdir: /somewhere").unwrap();
        assert!(move_in(&data, &place, &worktree.to_string_lossy()).is_err());
        assert!(worktree.join(".git").is_file());
        assert!(move_in(&data, &place, "relative/path").is_err());

        // The copy a move across disks makes is the same tree.
        let copy = scratch.join("copy");
        fs::create_dir(&copy).unwrap();
        copy_into(&target, &copy).unwrap();
        assert_eq!(fs::read_to_string(copy.join("src").join("main.ts")).unwrap(), "hi");
        let _ = fs::remove_dir_all(&scratch);
    }

    #[test]
    fn a_folder_name_stays_inside_the_root() {
        for bad in ["", "..", "a/b", "a\\b", ".git", "-x", "My-Folder", "a--b", "nul", "com1"] {
            assert!(new_folder_name(bad).is_err(), "{bad}");
        }
        for bad in ["", "..", "a/b", ".hidden", "-x", "nul"] {
            assert!(clone_folder_name(bad).is_err(), "{bad}");
        }
        assert!(new_folder_name("flags-api2").is_ok());
        assert!(clone_folder_name("Flags_API.v2").is_ok());
    }

    #[test]
    fn the_default_space_is_made_once_and_only_on_first_run() {
        let scratch = std::env::temp_dir().join(format!("cs-engine-default-space-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let (data, root) = (scratch.join("data"), scratch.join("Workspaces"));
        fs::create_dir_all(&data).unwrap();
        let settings = json!({"workspacesRoot": root.to_string_lossy(), "kept": 1});
        fs::write(data.join("settings.json"), settings.to_string()).unwrap();

        let made = default_space(&data, "Default space").unwrap();
        let workspace = &made["workspace"];
        assert_eq!(workspace["name"], "Default space", "{made}");
        let folder = root.join(DEFAULT_SPACE_FOLDER);
        let home = folder.to_string_lossy().to_string();
        // Its home, not a project, and not a repo.
        assert_eq!(workspace["folders"], json!([]), "{made}");
        assert_eq!(workspace["root"], home.as_str());
        assert!(folder.is_dir() && !folder.join(".git").exists());
        let stored: Value = serde_json::from_str(&fs::read_to_string(data.join("settings.json")).unwrap()).unwrap();
        assert_eq!(stored["defaultSpaceCreated"], true);
        assert_eq!(stored["kept"], 1);
        let entry = |data: &Path| -> Value { crate::workspaces::read_entries(data).unwrap()[0].clone() };
        let board = entry(&data)["boardDirName"].clone();
        assert_eq!(entry(&data)["folders"], json!([]));

        // A project made in the home, linked, then dropped again: the home and
        // the board dir stay.
        let dir = workspace["workspaceDir"].as_str().unwrap().to_string();
        let made = create(&data, &Place::Workspace(dir.clone()), "proj").unwrap();
        let proj = made["path"].as_str().unwrap().to_string();
        assert_eq!(Path::new(&proj).parent(), Some(folder.as_path()));
        let linked =
            crate::workspaces::update(&data, &dir, crate::workspaces::Change { folders: Some(vec![json!(proj)]), ..Default::default() }).unwrap();
        assert_eq!(linked["folders"], json!([proj]));
        let emptied = crate::workspaces::update(&data, &dir, crate::workspaces::Change { folders: Some(vec![]), ..Default::default() }).unwrap();
        assert_eq!(emptied["folders"], json!([]));
        assert_eq!(emptied["root"], home.as_str());
        assert_eq!(emptied["workspaceDir"], dir.as_str());
        assert_eq!(entry(&data)["boardDirName"], board);

        // A workspace saved: no second space.
        assert!(default_space(&data, "Default space").unwrap()["workspace"].is_null());
        // Deleted, the picker comes back: it is never made again.
        crate::db::write(&data, |tx| tx.execute("DELETE FROM workspaces", []).map(|_| ()).map_err(|e| e.to_string())).unwrap();
        assert!(default_space(&data, "Default space").unwrap()["workspace"].is_null());
        let _ = fs::remove_dir_all(&scratch);
    }
}
