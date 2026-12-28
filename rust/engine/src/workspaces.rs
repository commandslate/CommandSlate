//! Workspace writes (ws1) and the first run's record (onb1). The list is the store's `workspaces` table (`db.rs`), kept whole:
//! every change rereads it and replaces it in one transaction.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::protocol::{dart_json, dart_json_indented, iso8601_now};
use crate::sync::Locked;
use crate::threads;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE, ERROR_UNKNOWN_WORKSPACE, ERROR_WORKSPACE_EXISTS};

pub type WsError = (&'static str, String);

/// Held across each read-modify-write, so two clients' changes never race.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A workspace definition's keys, in written order.
const ENTRY_KEYS: [&str; 11] = [
    "name",
    "folders",
    "lastOpened",
    "root",
    "boardDirName",
    "autoGitInit",
    "displayName",
    "folderColors",
    "harnessAccountIds",
    "remotes",
    "sharedId",
];

/// Forward slashes, no trailing slash, lowercase.
fn normalize_folder_path(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.to_lowercase()
}

/// Normalized, deduplicated and sorted.
fn normalized_folder_set(folders: &[String]) -> Vec<String> {
    let mut set: Vec<String> = folders.iter().map(|f| normalize_folder_path(f)).collect();
    set.sort();
    set.dedup();
    set
}

/// A path's last part as a lowercase kebab token.
fn kebab_leaf(path: &str) -> String {
    let normalized = normalize_folder_path(path);
    let leaf = normalized.rsplit('/').next().unwrap_or_default();
    let mut out = String::new();
    for c in leaf.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed: String = out.trim_matches('-').chars().take(60).collect();
    if trimmed.is_empty() {
        "workspace".into()
    } else {
        trimmed
    }
}

/// `<root-leaf>-<hash8>`, the hash over the folder set,
/// or over the root when there are no folders, so a root change only
/// relabels a workspace that has folders. The root is hashed under a `root:`
/// prefix, so an empty workspace on R never names the dir of the folder set
/// `[R]`.
pub fn dir_name_for(folders: &[String], root: Option<&str>) -> String {
    let root = root.filter(|r| !r.is_empty());
    let leaf = match root.or(folders.first().map(String::as_str)) {
        Some(source) => kebab_leaf(source),
        None => "workspace".into(),
    };
    let set = normalized_folder_set(folders);
    let joined = if set.is_empty() { root.map(|r| format!("root:{}", normalize_folder_path(r))).unwrap_or_default() } else { set.join("\n") };
    let digest = ::ring::digest::digest(&::ring::digest::SHA256, joined.as_bytes());
    let hex: String = digest.as_ref()[..4].iter().map(|b| format!("{b:02x}")).collect();
    format!("{leaf}-{hex}")
}

/// What makes two names the same workspace.
fn sanitize_name(name: &str) -> String {
    let replaced: String =
        name.trim().chars().map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c < ' ' { '_' } else { c }).collect();
    let spaced = replaced.split_whitespace().collect::<Vec<_>>().join(" ");
    let lowered = spaced.to_lowercase();
    let cut: String = lowered.trim_end_matches([' ', '.']).chars().take(100).collect();
    if cut.is_empty() {
        "workspace".into()
    } else {
        cut
    }
}

/// `Workspace.name`: the first folder's leaf, and how many more there are.
fn name_from_folders(folders: &[String]) -> String {
    let leaf = |path: &str| {
        let p = path.replace('\\', "/");
        let p = p.trim_end_matches('/');
        p.rsplit('/').next().unwrap_or_default().to_string()
    };
    match folders {
        [] => "workspace".into(),
        [only] => leaf(only),
        [first, rest @ ..] => format!("{} +{}", leaf(first), rest.len()),
    }
}

fn label_of(entry: &Map<String, Value>) -> String {
    let name = entry.get("name").and_then(Value::as_str).unwrap_or_default();
    entry.get("displayName").and_then(Value::as_str).map(str::trim).filter(|d| !d.is_empty()).unwrap_or(name).to_string()
}

fn folders_of(entry: &Map<String, Value>) -> Vec<String> {
    entry.get("folders").and_then(Value::as_array).map(|f| f.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default()
}

/// The folders of the workspace whose data is in [workspace_dir], as
/// `workspaces.json` spells them. None when it lists no such workspace.
pub fn folders(data_root: &Path, workspace_dir: &Path) -> Vec<String> {
    read_entries(data_root)
        .unwrap_or_default()
        .iter()
        .filter_map(Value::as_object)
        .find(|entry| entry_dir(data_root, entry).as_deref() == Some(workspace_dir))
        .map(folders_of)
        .unwrap_or_default()
}

/// What a chat's tools are told about the workspace they run in.
pub struct Facts {
    /// Its root folder; its first folder when it has none.
    pub root: String,
    pub folders: Vec<String>,
    /// The name the operator sees.
    pub label: String,
}

/// The workspace whose data is in [workspace_dir], or None when
/// `workspaces.json` lists no such workspace.
pub fn facts(data_root: &Path, workspace_dir: &Path) -> Option<Facts> {
    let entries = read_entries(data_root).ok()?;
    let entry = entries.iter().filter_map(Value::as_object).find(|entry| entry_dir(data_root, entry).as_deref() == Some(workspace_dir))?;
    let folders = folders_of(entry);
    let root = entry
        .get("root")
        .and_then(Value::as_str)
        .filter(|root| !root.is_empty())
        .or(folders.first().map(String::as_str))
        .unwrap_or_default()
        .to_string();
    Some(Facts { root, folders, label: label_of(entry) })
}

/// Every workspace's identity (`name`) and the
/// label it was given, if any; empty when the list cannot be read.
pub fn names(data_root: &Path) -> Vec<(String, Option<String>)> {
    read_entries(data_root)
        .unwrap_or_default()
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|entry| {
            let name = entry.get("name").and_then(Value::as_str).filter(|n| !n.is_empty())?;
            let label = entry.get("displayName").and_then(Value::as_str).map(String::from);
            Some((name.to_string(), label))
        })
        .collect()
}

/// The workspace list's entries as they stand in the store, unknown keys and all.
pub(crate) fn read_entries(data_root: &Path) -> Result<Vec<Value>, WsError> {
    crate::db::read(data_root, crate::db::read_workspaces).map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))
}

/// [entry] with the app's keys in the app's order and any other key after.
fn in_app_order(entry: Map<String, Value>) -> Map<String, Value> {
    let mut rest = entry;
    let mut out = Map::new();
    for key in ENTRY_KEYS {
        if let Some(v) = rest.shift_remove(key) {
            out.insert(key.into(), v);
        }
    }
    out.extend(rest);
    out
}

/// Through a same-directory temp file and a rename: a failed write leaves
/// the old file whole.
pub(crate) fn write_file(file: &Path, text: &str) -> Result<(), WsError> {
    write_bytes(file, text.as_bytes())
}

/// [write_file] for a file that is not text.
pub(crate) fn write_bytes(file: &Path, bytes: &[u8]) -> Result<(), WsError> {
    use std::io::Write;
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let failed = |e: std::io::Error| (ERROR_THREADS_UNREADABLE, format!("{}: {e}", file.display()));
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(failed)?;
    }
    let mut tmp = file.as_os_str().to_owned();
    tmp.push(format!(".tmp-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    let tmp = PathBuf::from(tmp);
    let written = fs::File::create(&tmp).and_then(|mut out| {
        out.write_all(bytes)?;
        out.sync_all()
    });
    if let Err(e) = written.and_then(|()| fs::rename(&tmp, file)) {
        let _ = fs::remove_file(&tmp);
        return Err(failed(e));
    }
    Ok(())
}

fn write_entries(data_root: &Path, entries: Vec<Value>) -> Result<(), WsError> {
    crate::db::write(data_root, |tx| crate::db::put_workspaces(tx, &entries, |e| entry_dir_name(data_root, e)).map_err(|e| e.to_string()))
        .map_err(|e| (ERROR_THREADS_UNREADABLE, e.to_string()))
}

/// Stores [entries], a JSON list, as [data_root]'s whole workspace list, for
/// a test that sets one up.
#[cfg(test)]
pub(crate) fn seed_workspaces(data_root: &Path, entries: &str) {
    let Ok(Value::Array(entries)) = serde_json::from_str::<Value>(entries) else {
        panic!("seed_workspaces takes a JSON list");
    };
    write_entries(data_root, entries).unwrap();
}

/// The name of [entry]'s folder under the workspaces store.
pub(crate) fn entry_dir_name(data_root: &Path, entry: &Map<String, Value>) -> Option<String> {
    entry_dir(data_root, entry).and_then(|d| d.file_name().map(|n| n.to_string_lossy().into_owned()))
}

/// `workspace.json` in the workspace's dir. Best
/// effort, as in the app: nothing reads it to decide anything.
pub fn write_manifest(dir: &Path, label: &str, folders: &[String], root: Option<&str>) {
    let mut manifest = Map::new();
    manifest.insert("version".into(), 1.into());
    manifest.insert("displayName".into(), label.into());
    manifest.insert("folders".into(), json!(normalized_folder_set(folders)));
    if let Some(root) = root.filter(|r| !r.is_empty()) {
        manifest.insert("root".into(), normalize_folder_path(root).into());
    }
    let file = dir.join("workspace.json");
    let classic = fs::read_to_string(&file)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .is_some_and(|v| v.get("mode").and_then(Value::as_str) == Some("classic"));
    if classic {
        manifest.insert("mode".into(), "classic".into());
    }
    if write_file(&file, &dart_json_indented(&Value::Object(manifest))).is_ok() {
        let _ = fs::remove_file(dir.join("board.json"));
    }
}

/// Folder paths a request gave, checked: absolute directories that exist,
/// without a trailing separator, each once. One of [kept], the workspace's
/// already, may be gone from disk: a drive not plugged in must not block a
/// change to the rest. It may be empty; the callers then hold the workspace
/// to a root.
fn checked_folders(given: &[Value], kept: &[String]) -> Result<Vec<String>, WsError> {
    let bad = |m: String| (ERROR_BAD_REQUEST, m);
    let mut out: Vec<String> = Vec::new();
    for item in given {
        let Some(raw) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) else {
            return Err(bad("a folder is not a path".into()));
        };
        let key = normalize_folder_path(raw);
        let path = match kept.iter().find(|f| normalize_folder_path(f) == key) {
            Some(listed) => listed.clone(),
            None => checked_dir(raw)?,
        };
        let key = normalize_folder_path(&path);
        if !out.iter().any(|f| normalize_folder_path(f) == key) {
            out.push(path);
        }
    }
    Ok(out)
}

fn checked_dir(raw: &str) -> Result<String, WsError> {
    let path = Path::new(raw);
    if !path.is_absolute() {
        return Err((ERROR_BAD_REQUEST, format!("{raw} is not an absolute path")));
    }
    if !path.is_dir() {
        return Err((ERROR_BAD_REQUEST, format!("{raw} is not a folder")));
    }
    let mut s = raw.to_string();
    while s.len() > 1 && s.ends_with(['/', '\\']) && Path::new(&s[..s.len() - 1]).is_dir() {
        s.pop();
    }
    Ok(s)
}

/// The dir a `workspaces.json` entry keeps its threads in.
fn entry_dir(data_root: &Path, entry: &Map<String, Value>) -> Option<PathBuf> {
    let name = entry.get("boardDirName").and_then(Value::as_str)?;
    if name.is_empty() || name.contains(['/', '\\']) || name == ".." {
        return None;
    }
    Some(threads::workspaces_data_root(data_root).join(name))
}

/// [workspace], a [describe]d one, with its icon when it has one and the
/// folders of it that are not on disk (link1): what a client is answered
/// with. The engine's own lookups go without, so they do not read every
/// workspace's picture to compare dirs.
pub fn with_icon(mut workspace: Value) -> Value {
    let missing: Vec<Value> = workspace
        .get("folders")
        .and_then(Value::as_array)
        .map(|all| all.iter().filter(|f| f.as_str().is_some_and(|f| !Path::new(f).is_dir())).cloned().collect())
        .unwrap_or_default();
    if let (false, Some(item)) = (missing.is_empty(), workspace.as_object_mut()) {
        item.insert("missing".into(), Value::Array(missing));
    }
    let icon = workspace.get("workspaceDir").and_then(Value::as_str).and_then(|dir| crate::workspace_icon::data_url(Path::new(dir)));
    if let (Some(icon), Some(item)) = (icon, workspace.as_object_mut()) {
        item.insert("icon".into(), icon.into());
    }
    workspace
}

/// The `Workspace` of the wire for [entry], less its icon ([with_icon]).
pub fn describe(data_root: &Path, entry: &Map<String, Value>) -> Option<Value> {
    let dir = entry_dir(data_root, entry)?;
    let mut item = Map::new();
    let name = entry.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).or(dir.file_name().and_then(|n| n.to_str()))?;
    item.insert("name".into(), name.into());
    let label = label_of(entry);
    item.insert("label".into(), if label.is_empty() { name.into() } else { label.into() });
    item.insert("workspaceDir".into(), dir.to_string_lossy().into_owned().into());
    if let Some(root) = entry.get("root").and_then(Value::as_str) {
        item.insert("root".into(), root.into());
    }
    item.insert("folders".into(), json!(folders_of(entry)));
    if let Some(at) = entry.get("lastOpened").and_then(Value::as_str) {
        item.insert("lastOpened".into(), at.into());
    }
    if let Some(shared_id) = entry.get("sharedId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        item.insert("sharedId".into(), shared_id.into());
    }
    if let Some(linked) = entry.get("linkedShares").and_then(Value::as_object).filter(|l| !l.is_empty()) {
        item.insert("linkedIds".into(), json!(linked.keys().collect::<Vec<_>>()));
    }
    if let Some(mirrored_from) = entry.get("mirroredFrom").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        item.insert("mirroredFrom".into(), mirrored_from.into());
        // Its source keeps it off this computer's list until it is used here:
        // a thread of its own here (or threads that cannot be read) always shows it.
        if entry.get("hiddenOnHost").and_then(Value::as_bool) == Some(true) && threads::read_threads(&dir).is_ok_and(|t| t.is_empty()) {
            item.insert("hidden".into(), true.into());
        }
    }
    if let Some(orphaned) = entry.get("orphanedRepos").and_then(Value::as_array) {
        if !orphaned.is_empty() {
            item.insert("orphanedRepos".into(), Value::Array(orphaned.clone()));
        }
    }
    if crate::mod_space::is_mod_space(entry) {
        item.insert("modSpace".into(), true.into());
    }
    if crate::threads_home::is_home(entry) {
        item.insert(crate::threads_home::KEY.into(), true.into());
    }
    Some(Value::Object(item))
}

fn index_of(data_root: &Path, entries: &[Value], workspace_dir: &str) -> Result<usize, WsError> {
    entries
        .iter()
        .position(|e| {
            e.as_object().and_then(|e| entry_dir(data_root, e)).is_some_and(|dir| threads::same_path(&dir.to_string_lossy(), workspace_dir))
        })
        .ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))
}

/// The folder a workspace's new folders are made in: its `root`, when that is
/// a directory.
pub fn root_of(data_root: &Path, workspace_dir: &str) -> Result<PathBuf, WsError> {
    let entries = read_entries(data_root)?;
    let at = index_of(data_root, &entries, workspace_dir)?;
    entries[at]
        .get("root")
        .and_then(Value::as_str)
        .map(PathBuf::from)
        .filter(|root| root.is_absolute() && root.is_dir())
        .ok_or((ERROR_BAD_REQUEST, "the workspace has no root folder".into()))
}

/// `createWorkspace`: a new entry, listed first, with its dir and manifest.
pub fn create(data_root: &Path, name: Option<&str>, folders: &[Value], root: Option<&str>) -> Result<Value, WsError> {
    let folders = checked_folders(folders, &[])?;
    let root = match root.map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => Some(checked_dir(r)?),
        None => None,
    };
    let root =
        root.or_else(|| folders.first().cloned()).ok_or_else(|| (ERROR_BAD_REQUEST, "a workspace with no folders needs a root".to_string()))?;
    let name = match name.map(str::trim).filter(|n| !n.is_empty()) {
        Some(n) => n.to_string(),
        None if folders.is_empty() => name_from_folders(std::slice::from_ref(&root)),
        None => name_from_folders(&folders),
    };
    let _held = WRITES.locked();
    let mut entries = read_entries(data_root)?;
    let set = normalized_folder_set(&folders);
    for entry in entries.iter().filter_map(Value::as_object) {
        let theirs = entry.get("name").and_then(Value::as_str).unwrap_or_default();
        if sanitize_name(theirs) == sanitize_name(&name) {
            return Err((ERROR_WORKSPACE_EXISTS, format!("a workspace is already named {name}")));
        }
        if !set.is_empty() && normalized_folder_set(&folders_of(entry)) == set {
            return Err((ERROR_WORKSPACE_EXISTS, format!("{} already has these folders", label_of(entry))));
        }
    }
    let dir_name = unclaimed_dir_name(&entries, dir_name_for(&folders, Some(&root)));
    let dir = threads::workspaces_data_root(data_root).join(&dir_name);
    fs::create_dir_all(&dir).map_err(|e| (ERROR_BAD_REQUEST, format!("{}: {e}", dir.display())))?;
    let mut entry = Map::new();
    entry.insert("name".into(), name.clone().into());
    entry.insert("folders".into(), json!(folders));
    entry.insert("lastOpened".into(), iso8601_now().into());
    entry.insert("root".into(), root.clone().into());
    entry.insert("boardDirName".into(), dir_name.into());
    write_manifest(&dir, &name, &folders, Some(&root));
    let told = describe(data_root, &entry);
    entries.insert(0, Value::Object(entry));
    write_entries(data_root, entries)?;
    told.map(with_icon).ok_or((ERROR_BAD_REQUEST, "the workspace has no dir".into()))
}

/// [wanted], or `<wanted>-2`, `-3`… when another listed workspace already
/// holds it: two empty workspaces may share a root, and must not share a
/// board. A dir no entry names (a removed workspace's) is reused, so its
/// threads come back.
fn unclaimed_dir_name(entries: &[Value], wanted: String) -> String {
    let claimed = |name: &str| entries.iter().filter_map(Value::as_object).any(|e| e.get("boardDirName").and_then(Value::as_str) == Some(name));
    if !claimed(&wanted) {
        return wanted;
    }
    (2..).map(|n| format!("{wanted}-{n}")).find(|name| !claimed(name)).unwrap_or(wanted)
}

/// What `updateWorkspace` may change; `None` leaves a field as it is.
#[derive(Default)]
pub struct Change {
    pub display_name: Option<String>,
    pub folders: Option<Vec<Value>>,
    pub root: Option<String>,
    pub opened: bool,
}

/// `updateWorkspace`: the entry changed in place. Its dir stays the one it
/// has, as `boardDirName` is the hint that survives a folder edit. Two
/// workspaces may come to list the same folders.
pub fn update(data_root: &Path, workspace_dir: &str, change: Change) -> Result<Value, WsError> {
    let root = match change.root.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        Some(r) => Some(checked_dir(r)?),
        None => None,
    };
    let _held = WRITES.locked();
    let mut entries = read_entries(data_root)?;
    let at = index_of(data_root, &entries, workspace_dir)?;
    let Some(Value::Object(mut entry)) = entries.get(at).cloned() else {
        return Err((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")));
    };
    let folders = match &change.folders {
        Some(given) => Some(checked_folders(given, &folders_of(&entry))?),
        None => None,
    };
    let dir = entry_dir(data_root, &entry).ok_or((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))?;
    if let Some(source) = entry.get("mirroredFrom").and_then(Value::as_str).filter(|s| !s.is_empty()) {
        if folders.is_some() || root.is_some() || change.display_name.is_some() {
            return Err((
                crate::wire::ERROR_MIRRORED_WORKSPACE,
                format!("this space is mirrored from {source} and its definition cannot be edited here"),
            ));
        }
    }
    if let Some(folders) = &folders {
        let has_root = entry.get("root").and_then(Value::as_str).is_some_and(|r| !r.is_empty());
        if folders.is_empty() && root.is_none() && !has_root {
            // The old first folder stays the home, so the board keeps its cwd.
            let Some(first) = folders_of(&entry).into_iter().next() else {
                return Err((ERROR_BAD_REQUEST, "a workspace with no folders needs a root".into()));
            };
            entry.insert("root".into(), first.into());
        }
        entry.insert("folders".into(), json!(folders));
    }
    if let Some(root) = &root {
        entry.insert("root".into(), root.clone().into());
    }
    if let Some(label) = &change.display_name {
        let label = label.trim();
        if label.is_empty() {
            entry.shift_remove("displayName");
        } else {
            entry.insert("displayName".into(), label.into());
        }
    }
    if change.opened {
        entry.insert("lastOpened".into(), iso8601_now().into());
    }
    let entry = in_app_order(entry);
    if folders.is_some() || root.is_some() || change.display_name.is_some() {
        write_manifest(&dir, &label_of(&entry), &folders_of(&entry), entry.get("root").and_then(Value::as_str));
    }
    let told = describe(data_root, &entry);
    entries[at] = Value::Object(entry);
    write_entries(data_root, entries)?;
    told.map(with_icon).ok_or((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))
}

/// `setWorkspaceIcon` and `findWorkspaceIcon`: the icon set from [path],
/// taken off when it is blank, or found in the workspace's projects when
/// there is none to set. Only a file in the workspace's dir changes, so
/// the list is not written.
pub fn change_icon(data_root: &Path, workspace_dir: &str, path: Option<&str>) -> Result<Value, WsError> {
    let unknown = || (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}"));
    let entries = read_entries(data_root)?;
    let at = index_of(data_root, &entries, workspace_dir)?;
    let entry = entries.get(at).and_then(Value::as_object).ok_or_else(unknown)?;
    let dir = entry_dir(data_root, entry).ok_or_else(unknown)?;
    match path.map(str::trim) {
        Some("") => crate::workspace_icon::clear(&dir),
        Some(path) => crate::workspace_icon::set(&dir, Path::new(path))?,
        None => {
            let mut folders = folders_of(entry);
            let root = entry.get("root").and_then(Value::as_str).filter(|r| !r.is_empty());
            // The root holds the projects made in it, and may hold a logo of its own.
            if let Some(root) = root.filter(|root| !folders.iter().any(|f| f == root)) {
                folders.push(root.to_string());
            }
            // The quick call runs in the workspace's agent-chat folder, as the others do: the
            // root is the operator's own project home, whose hooks and instructions it would load.
            let cwd = dir.join("agent-chat");
            let _ = fs::create_dir_all(&cwd);
            crate::workspace_icon::find(data_root, &dir, &folders, &cwd)?;
        }
    }
    describe(data_root, entry).map(with_icon).ok_or_else(unknown)
}

/// Holds the workspace write lock while mutating the stored workspace entries.
pub(crate) fn mutate_entries<T>(data_root: &Path, f: impl FnOnce(&mut Vec<Value>) -> Result<(T, bool), WsError>) -> Result<T, WsError> {
    let _held = WRITES.locked();
    let mut entries = read_entries(data_root)?;
    let (result, changed) = f(&mut entries)?;
    if changed {
        write_entries(data_root, entries)?;
    }
    Ok(result)
}

pub(crate) fn workspace_dir_of(data_root: &Path, entry: &Map<String, Value>) -> Option<PathBuf> {
    entry_dir(data_root, entry)
}

pub(crate) fn allocate_dir_name(entries: &[Value], folders: &[String], root: Option<&str>) -> String {
    unclaimed_dir_name(entries, dir_name_for(folders, root))
}

/// `removeWorkspace`: the entry goes; its dir stays on disk and its threads
/// in the store, so adding it again brings them back.
pub fn remove(data_root: &Path, workspace_dir: &str) -> Result<(), WsError> {
    let _held = WRITES.locked();
    let mut entries = read_entries(data_root)?;
    let at = index_of(data_root, &entries, workspace_dir)?;
    entries.remove(at);
    write_entries(data_root, entries)
}

/// The workspace's own account
/// pick for [provider], or None.
pub fn harness_account_id(data_root: &Path, workspace_dir: &Path, provider: &str) -> Option<String> {
    let entries = read_entries(data_root).ok()?;
    let at = index_of(data_root, &entries, &workspace_dir.to_string_lossy()).ok()?;
    let id = entries[at].get("harnessAccountIds")?.get(provider)?.as_str()?;
    (!id.is_empty()).then(|| id.to_string())
}

/// Rewrites every entry's `harnessAccountIds` through [change]; written
/// only when one changed. The map key goes when it is left empty.
fn change_account_ids(data_root: &Path, only: Option<&Path>, change: impl Fn(&mut Map<String, Value>) -> bool) -> Result<bool, WsError> {
    let _held = WRITES.locked();
    let mut entries = read_entries(data_root)?;
    let only_at = match only {
        Some(dir) => Some(index_of(data_root, &entries, &dir.to_string_lossy())?),
        None => None,
    };
    let mut changed = false;
    for (i, entry) in entries.iter_mut().enumerate() {
        if only_at.is_some_and(|at| at != i) {
            continue;
        }
        let Some(entry) = entry.as_object_mut() else { continue };
        let mut ids = entry.get("harnessAccountIds").and_then(Value::as_object).cloned().unwrap_or_default();
        if !change(&mut ids) {
            continue;
        }
        changed = true;
        if ids.is_empty() {
            entry.shift_remove("harnessAccountIds");
        } else {
            entry.insert("harnessAccountIds".into(), Value::Object(ids));
        }
        *entry = in_app_order(std::mem::take(entry));
    }
    if changed {
        write_entries(data_root, entries)?;
    }
    Ok(changed)
}

/// Pins [slot] (the ambient id included) for
/// [provider] on one workspace; None clears that workspace's pin.
pub fn set_harness_account_id(data_root: &Path, workspace_dir: &Path, provider: &str, slot: Option<&str>) -> Result<bool, WsError> {
    change_account_ids(data_root, Some(workspace_dir), |ids| match slot.filter(|s| !s.is_empty()) {
        Some(slot) if ids.get(provider).and_then(Value::as_str) == Some(slot) => false,
        Some(slot) => {
            ids.insert(provider.into(), slot.into());
            true
        }
        None => ids.shift_remove(provider).is_some(),
    })
}

/// Drops every workspace's pin of a removed slot.
pub fn clear_harness_account(data_root: &Path, provider: &str, slot: &str) -> Result<bool, WsError> {
    change_account_ids(data_root, None, |ids| {
        if ids.get(provider).and_then(Value::as_str) != Some(slot) {
            return false;
        }
        ids.shift_remove(provider);
        true
    })
}

/// Every workspace pinned to [from] now names [to].
pub fn repoint_harness_account(data_root: &Path, provider: &str, from: &str, to: &str) -> Result<bool, WsError> {
    change_account_ids(data_root, None, |ids| {
        if ids.get(provider).and_then(Value::as_str) != Some(from) {
            return false;
        }
        ids.insert(provider.into(), to.into());
        true
    })
}

fn home() -> Option<String> {
    ["HOME", "USERPROFILE"].iter().find_map(|k| std::env::var(k).ok().filter(|v| !v.is_empty()))
}

/// `permissions.json` as the wire's `permissions`: the settled steps, the
/// chosen repos folder, and `recommendedReposFolder` for this machine.
pub fn permissions(data_root: &Path) -> Value {
    let stored = fs::read_to_string(data_root.join("permissions.json")).ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    let mut steps = Map::new();
    if let Some(Value::Object(raw)) = stored.as_ref().and_then(|v| v.get("steps")) {
        for (k, v) in raw {
            if v.is_string() {
                steps.insert(k.clone(), v.clone());
            }
        }
    }
    let recommended = home().map(|h| Path::new(&h).join("Developer").join("Workspaces")).unwrap_or_default();
    let mut out = Map::new();
    out.insert("type".into(), "permissions".into());
    out.insert("steps".into(), Value::Object(steps));
    if let Some(folder) = stored.as_ref().and_then(|v| v.get("reposFolder")).and_then(Value::as_str) {
        out.insert("reposFolder".into(), folder.into());
    }
    out.insert("recommendedReposFolder".into(), recommended.to_string_lossy().into_owned().into());
    out.insert("recommendedExists".into(), recommended.is_dir().into());
    Value::Object(out)
}

/// `settlePermissions`: [outcomes] added to the record, pending ones left
/// out, and the repos folder made and recorded when one is given.
pub fn settle_permissions(data_root: &Path, outcomes: &Map<String, Value>, repos_folder: Option<&str>) -> Result<Value, WsError> {
    const SETTLED: [&str; 4] = ["allowed", "declined", "skipped", "notNeeded"];
    let bad = |m: String| (ERROR_BAD_REQUEST, m);
    for (step, outcome) in outcomes {
        if !outcome.as_str().is_some_and(|o| SETTLED.contains(&o)) {
            return Err(bad(format!("{step} has no settled outcome")));
        }
    }
    let folder = repos_folder.map(str::trim).filter(|f| !f.is_empty());
    if let Some(folder) = folder {
        if !Path::new(folder).is_absolute() {
            return Err(bad(format!("{folder} is not an absolute path")));
        }
        fs::create_dir_all(folder).map_err(|e| bad(format!("{folder}: {e}")))?;
    }
    let _held = WRITES.locked();
    let file = data_root.join("permissions.json");
    let mut record = fs::read_to_string(&file)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default();
    let mut steps = record.get("steps").and_then(Value::as_object).cloned().unwrap_or_default();
    for (step, outcome) in outcomes {
        steps.insert(step.clone(), outcome.clone());
    }
    record.insert("version".into(), 1.into());
    record.insert("steps".into(), Value::Object(steps));
    if let Some(folder) = folder {
        record.insert("reposFolder".into(), folder.into());
    }
    write_file(&file, &dart_json(&Value::Object(record)))?;
    Ok(permissions(data_root))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_dir_name_is_the_root_leaf_and_the_folder_set_hash() {
        // The hash is sha256 over "/a/one\n/b/two": order, case and a trailing
        // slash do not move it, and the root only picks the leaf.
        let a = dir_name_for(&["/A/One".into(), "/b/two/".into()], None);
        let b = dir_name_for(&["/b/two".into(), "/a/one".into()], Some("/a/one"));
        assert_eq!(a, "one-25e3adec");
        assert_eq!(b, "one-25e3adec");
        assert_eq!(dir_name_for(&["/tmp/Dial".into()], None), "dial-42040ab0");
        assert_eq!(dir_name_for(&["/tmp/Dial".into()], Some("/x/My Root!")), "my-root-42040ab0");
    }

    #[test]
    fn a_workspace_may_have_no_folders() {
        let scratch = std::env::temp_dir().join(format!("cs-engine-empty-ws-{}", std::process::id()));
        let _ = fs::remove_dir_all(&scratch);
        let dr = scratch.join("data");
        let make = |p: &Path| {
            fs::create_dir_all(p).unwrap();
            p.to_string_lossy().to_string()
        };
        make(&dr);
        let root_a = make(&scratch.join("one").join("home"));
        let root_b = make(&scratch.join("two"));
        let root_a_elsewhere = make(&scratch.join("three").join("home"));
        let f1 = make(&scratch.join("f1"));

        let refused = create(&dr, Some("A"), &[], None).unwrap_err();
        assert_eq!(refused.0, ERROR_BAD_REQUEST);

        let a = create(&dr, Some("A"), &[], Some(&root_a)).unwrap();
        assert_eq!(a["folders"], json!([]));
        assert_eq!(a["root"], root_a.as_str());
        // Two empty workspaces are told apart by name and root, never as one
        // folder set.
        let b = create(&dr, Some("B"), &[], Some(&root_b)).unwrap();
        assert_ne!(a["workspaceDir"], b["workspaceDir"]);
        let c = create(&dr, Some("C"), &[], Some(&root_a_elsewhere)).unwrap();
        assert_ne!(a["workspaceDir"], c["workspaceDir"]);
        assert!(!dir_name_for(&[], Some(&root_a)).ends_with("-e3b0c442"));
        // An empty workspace on R never names the dir of the folder set [R].
        assert_ne!(dir_name_for(&[], Some(&root_b)), dir_name_for(std::slice::from_ref(&root_b), None));
        let x = create(&dr, Some("X"), &[json!(root_b)], None).unwrap();
        assert_ne!(x["workspaceDir"], b["workspaceDir"]);
        // Two empty workspaces on one root get a board each.
        let a2 = create(&dr, Some("A2"), &[], Some(&root_a)).unwrap();
        assert_eq!(a2["root"], root_a.as_str());
        assert_ne!(a2["workspaceDir"], a["workspaceDir"]);
        assert!(a2["workspaceDir"].as_str().unwrap().ends_with("-2"));

        let d = create(&dr, Some("D"), &[json!(f1)], None).unwrap();
        let dir = d["workspaceDir"].as_str().unwrap().to_string();
        let emptied = update(&dr, &dir, Change { folders: Some(vec![]), ..Default::default() }).unwrap();
        assert_eq!(emptied["folders"], json!([]));
        assert_eq!(emptied["root"], f1.as_str());
        assert_eq!(emptied["workspaceDir"], dir.as_str());
        let _ = fs::remove_dir_all(&scratch);
    }

    #[test]
    fn names_that_differ_only_in_case_and_spacing_are_one_workspace() {
        assert_eq!(sanitize_name("  My  Board. "), sanitize_name("my board"));
        assert_eq!(sanitize_name("a/b"), "a_b");
        assert_eq!(sanitize_name("   "), "workspace");
    }
}
