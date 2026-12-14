//! Folder trust (trust1): one answer per folder in the data
//! root's `folder_trust.json`, an answer for a linked worktree filed against
//! its main checkout. A no, or a forgotten answer, also takes back the Claude
//! CLI's own yes (`hasTrustDialogAccepted`) for the folder, its subfolders and
//! worktrees in every Claude config: the operator's and each account slot's.

use std::fs;
use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Map, Value};

use crate::protocol::dart_json_indented;
use crate::workspaces::{write_file, WsError};

const FILE: &str = "folder_trust.json";

/// Held across each read-modify-write of the trust file.
static WRITES: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn file(data_root: &Path) -> PathBuf {
    data_root.join(FILE)
}

/// The real on-disk spelling, else as given.
pub fn canonical(path: &str) -> String {
    fs::canonicalize(path).ok().and_then(|p| p.to_str().map(str::to_string)).unwrap_or_else(|| path.to_string())
}

/// Separators unified and case folded where the
/// file system ignores case.
pub fn key_of(path: &str) -> String {
    let mut key = if cfg!(windows) { path.replace('\\', "/") } else { path.to_string() };
    while key.len() > 1 && key.ends_with('/') {
        key.pop();
    }
    if cfg!(any(windows, target_os = "macos")) {
        key.to_lowercase()
    } else {
        key
    }
}

/// The main checkout of the linked worktree holding
/// [path], read from the `.git` file rather than git.
pub fn main_checkout_of(path: &str) -> Option<String> {
    let mut dir = std::path::absolute(path).ok()?;
    for _ in 0..64 {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return None;
        }
        if dot_git.is_file() {
            let text = fs::read_to_string(&dot_git).ok()?;
            let line = text.lines().find(|l| l.starts_with("gitdir:"))?;
            let mut gitdir = PathBuf::from(line["gitdir:".len()..].trim());
            if !gitdir.is_absolute() {
                gitdir = dir.join(gitdir);
            }
            let normal = gitdir.to_string_lossy().replace('\\', "/");
            let at = normal.rfind("/.git/worktrees/").filter(|at| *at > 0)?;
            let main = &normal[..at];
            return Some(if cfg!(windows) { main.replace('/', "\\") } else { main.to_string() });
        }
        if !dir.pop() {
            return None;
        }
    }
    None
}

/// The stored answers, sorted by path. A damaged file reads as none, so
/// folders are asked about again.
fn entries(data_root: &Path) -> Vec<Map<String, Value>> {
    let Ok(text) = fs::read_to_string(file(data_root)) else {
        return Vec::new();
    };
    let Ok(Value::Object(root)) = serde_json::from_str::<Value>(&text) else {
        return Vec::new();
    };
    let mut by_key: Vec<(String, Map<String, Value>)> = Vec::new();
    for raw in root.get("folders").and_then(Value::as_array).into_iter().flatten() {
        let Some(entry) = raw.as_object() else { continue };
        let Some(path) = entry.get("path").and_then(Value::as_str).filter(|p| !p.is_empty()) else {
            continue;
        };
        let Some(trusted) = entry.get("trusted").and_then(Value::as_bool) else { continue };
        let decided = entry
            .get("decidedAt")
            .and_then(Value::as_str)
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.with_timezone(&Utc))
            .unwrap_or(chrono::DateTime::<Utc>::UNIX_EPOCH);
        let source = entry.get("source").and_then(Value::as_str).unwrap_or("operator");
        let mut clean = Map::new();
        clean.insert("path".into(), json!(path));
        clean.insert("trusted".into(), json!(trusted));
        clean.insert("decidedAt".into(), json!(iso(decided)));
        clean.insert("source".into(), json!(source));
        let key = key_of(path);
        by_key.retain(|(k, _)| *k != key);
        by_key.push((key, clean));
    }
    let mut all: Vec<Map<String, Value>> = by_key.into_iter().map(|(_, e)| e).collect();
    all.sort_by(|a, b| path_of(a).cmp(path_of(b)));
    all
}

fn path_of(entry: &Map<String, Value>) -> &str {
    entry.get("path").and_then(Value::as_str).unwrap_or("")
}

/// Microseconds, `Z`.
fn iso(at: chrono::DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Micros, true)
}

fn save(data_root: &Path, entries: &[Map<String, Value>]) -> Result<(), WsError> {
    let folders: Vec<Value> = entries.iter().cloned().map(Value::Object).collect();
    write_file(&file(data_root), &dart_json_indented(&json!({"version": 1, "folders": folders})))
}

/// After a folder's rename (wsren1): each answer for [old] or a folder in it
/// is given again for the same place under [new], so nothing is asked twice.
/// The old answers stay, as a link is left at the old path.
pub(crate) fn carry(data_root: &Path, old: &str, new: &str) -> Result<(), WsError> {
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = entries(data_root);
    // Answers are kept by real path: the old one is real through its parent, as a link is left at it now.
    let real_old = Path::new(old).parent().zip(Path::new(old).file_name()).map(|(p, n)| Path::new(&canonical(&p.to_string_lossy())).join(n));
    let real_old = real_old.map_or_else(|| old.to_string(), |p| p.to_string_lossy().into_owned());
    let real_new = canonical(new);
    let carried: Vec<Map<String, Value>> = all
        .iter()
        .filter_map(|e| {
            let path =
                crate::folder_rename::rebase(path_of(e), old, new).or_else(|| crate::folder_rename::rebase(path_of(e), &real_old, &real_new))?;
            let mut copy = e.clone();
            copy.insert("path".into(), json!(path));
            Some(copy)
        })
        .filter(|c| !all.iter().any(|e| key_of(path_of(e)) == key_of(path_of(c))))
        .collect();
    if carried.is_empty() {
        return Ok(());
    }
    all.extend(carried);
    all.sort_by(|a, b| path_of(a).cmp(path_of(b)));
    save(data_root, &all)
}

/// The answers as a client lists them.
pub fn list(data_root: &Path, failures: Vec<String>) -> Value {
    let folders: Vec<Value> = entries(data_root).into_iter().map(Value::Object).collect();
    json!({"type": "folderTrust", "entries": folders, "failures": failures})
}

/// The answer for [path], filed against the main
/// checkout when it is a linked worktree.
fn record(data_root: &Path, path: &str, trusted: bool, source: &str) -> Result<(), WsError> {
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let canon = canonical(path);
    let owner = main_checkout_of(&canon).map(|m| canonical(&m)).unwrap_or(canon);
    let key = key_of(&owner);
    let mut all = entries(data_root);
    all.retain(|e| key_of(path_of(e)) != key);
    let mut entry = Map::new();
    entry.insert("path".into(), json!(owner));
    entry.insert("trusted".into(), json!(trusted));
    entry.insert("decidedAt".into(), json!(iso(Utc::now())));
    entry.insert("source".into(), json!(source));
    all.push(entry);
    all.sort_by(|a, b| path_of(a).cmp(path_of(b)));
    save(data_root, &all)
}

/// Drops the answer for exactly [path].
fn forget(data_root: &Path, path: &str) -> Result<(), WsError> {
    let _held = WRITES.lock().unwrap_or_else(|e| e.into_inner());
    let key = key_of(&canonical(path));
    let mut all = entries(data_root);
    let before = all.len();
    all.retain(|e| key_of(path_of(e)) != key);
    if all.len() == before {
        return Ok(());
    }
    save(data_root, &all)
}

/// `setFolderTrust`: records the answer; a no also takes back Claude's yes.
/// Replies with the list and the configs that could not be updated.
pub fn set(data_root: &Path, path: &str, trusted: bool) -> Result<Value, WsError> {
    record(data_root, path, trusted, "operator")?;
    let failures = if trusted { Vec::new() } else { untrust_in_claude(data_root, path) };
    Ok(list(data_root, failures))
}

/// `forgetFolderTrust`: drops the answer so it is asked again, and clears
/// Claude's yes too, since an unanswered folder the CLI trusts counts as
/// trusted.
pub fn forget_answer(data_root: &Path, path: &str) -> Result<Value, WsError> {
    forget(data_root, path)?;
    let failures = untrust_in_claude(data_root, path);
    Ok(list(data_root, failures))
}

/// Project files that make an agent run things
/// unasked (hooks, pre-approved tools, MCP servers).
const AGENT_SETTINGS_FILES: [&str; 4] = [".claude/settings.json", ".claude/settings.local.json", ".mcp.json", ".codex/config.toml"];

/// The agent settings files [folder] holds.
pub fn agent_settings_in(folder: &str) -> Vec<String> {
    AGENT_SETTINGS_FILES.iter().filter(|relative| Path::new(folder).join(relative).is_file()).map(|relative| relative.to_string()).collect()
}

/// Where a folder stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    /// Trusted by the operator, or by the Claude CLI before this record existed.
    Trusted,
    NotTrusted,
    Undecided,
    /// Nothing in it makes an agent run anything; launches treat it as trusted.
    NoAgentSettings,
}

impl Status {
    /// Whether a launch may answer a CLI's trust gate for it.
    pub fn allows_trust(self) -> bool {
        matches!(self, Status::Trusted | Status::NoAgentSettings)
    }
}

/// The answer for [path], an enclosing folder, or a linked
/// worktree's main checkout.
fn decision_for(all: &[Map<String, Value>], path: &str) -> Option<bool> {
    let nearest = |canon: &str| {
        let mut key = key_of(canon);
        loop {
            let hit = all.iter().find(|e| key_of(path_of(e)) == key);
            if let Some(hit) = hit {
                return hit.get("trusted").and_then(Value::as_bool);
            }
            let cut = key.rfind('/').filter(|at| *at > 0)?;
            key.truncate(cut);
        }
    };
    let canon = canonical(path);
    nearest(&canon).or_else(|| nearest(&canonical(&main_checkout_of(&canon)?)))
}

/// Whether trust is recorded in the operator's own Claude
/// config: a yes under any spelling of [path] the CLI may have keyed.
fn claude_trusts(data_root: &Path, path: &str) -> bool {
    let Some(config) = claude_configs(data_root).into_iter().next() else { return false };
    let parsed = fs::read_to_string(config).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let Some(projects) = parsed.as_ref().and_then(|c| c.get("projects")?.as_object().cloned()) else {
        return false;
    };
    let mut stripped = path.to_string();
    while stripped.len() > 1 && (stripped.ends_with('/') || (cfg!(windows) && stripped.ends_with('\\'))) {
        stripped.pop();
    }
    let mut keys = vec![path.to_string(), stripped, canonical(path)];
    if cfg!(windows) {
        let both: Vec<String> = keys.iter().flat_map(|k| [k.replace('\\', "/"), k.replace('/', "\\")]).collect();
        keys.extend(both);
    }
    keys.iter().any(|key| projects.get(key).and_then(|e| e.get("hasTrustDialogAccepted")) == Some(&Value::Bool(true)))
}

/// A folder's trust status, the CLI's own trust included: a
/// folder the Claude CLI already trusts is recorded as trusted, source
/// `claude`.
pub fn status_of(data_root: &Path, path: &str) -> Status {
    if let Some(trusted) = decision_for(&entries(data_root), path) {
        return if trusted { Status::Trusted } else { Status::NotTrusted };
    }
    let canon = canonical(path);
    if agent_settings_in(&canon).is_empty() {
        return Status::NoAgentSettings;
    }
    let main = main_checkout_of(&canon);
    let owner = main.as_deref().map(canonical).unwrap_or_else(|| canon.clone());
    if claude_trusts(data_root, &owner) || (main.is_some() && claude_trusts(data_root, &canon)) {
        let _ = record(data_root, &owner, true, "claude");
        return Status::Trusted;
    }
    Status::Undecided
}

/// The trust pass over [paths]: each undecided one's owner once,
/// in order, with the agent settings files that make it worth asking.
pub fn questions(data_root: &Path, paths: &[String]) -> Value {
    let mut seen = Vec::new();
    let mut out = Vec::new();
    for path in paths {
        let owner = owner_of(path);
        let key = key_of(&owner);
        if seen.contains(&key) || status_of(data_root, path) != Status::Undecided {
            continue;
        }
        seen.push(key);
        out.push(json!({"path": owner, "settingsFiles": agent_settings_in(&canonical(path))}));
    }
    json!({"type": "folderTrustQuestions", "questions": out})
}

/// Where each of [paths] stands, for the trust shield beside a project and
/// the dialog it opens: the folder its answer is filed against, its status
/// and the agent settings files found in it.
pub fn statuses(data_root: &Path, paths: &[String]) -> Value {
    let folders: Vec<Value> = paths
        .iter()
        .map(|path| {
            let status = match status_of(data_root, path) {
                Status::Trusted => "trusted",
                Status::NotTrusted => "notTrusted",
                Status::Undecided => "undecided",
                Status::NoAgentSettings => "noAgentSettings",
            };
            json!({
                "path": path,
                "owner": owner_of(path),
                "status": status,
                "settingsFiles": agent_settings_in(&canonical(path)),
            })
        })
        .collect();
    json!({"type": "folderTrustStatus", "folders": folders})
}

/// The folder an answer for [path] is filed against,
/// its main checkout when it is a linked worktree.
pub fn owner_of(path: &str) -> String {
    let canon = canonical(path);
    main_checkout_of(&canon).map(|m| canonical(&m)).unwrap_or(canon)
}

/// Every Claude trust config: the operator's own, then each
/// account slot's that is not the ambient one.
fn claude_configs(data_root: &Path) -> Vec<PathBuf> {
    let mut configs = Vec::new();
    match std::env::var("CLAUDE_CONFIG_DIR").ok().filter(|d| !d.trim().is_empty()) {
        Some(dir) => configs.push(Path::new(dir.trim()).join(".claude.json")),
        None => {
            // USERPROFILE before HOME: a Windows shell can export a POSIX-shaped HOME.
            let home = ["USERPROFILE", "HOME", "HOMEPATH"].iter().find_map(|v| std::env::var(v).ok().filter(|h| !h.trim().is_empty()));
            if let Some(home) = home {
                configs.push(Path::new(home.trim()).join(".claude.json"));
            }
        }
    }
    for dir in slot_config_dirs(data_root) {
        let config = dir.join(".claude.json");
        if !configs.contains(&config) {
            configs.push(config);
        }
    }
    configs
}

/// Each Claude account slot's config dir: the registry's stored one, else
/// the slot's own folder, then any slot folder the registry does not name.
pub(crate) fn slot_config_dirs(data_root: &Path) -> Vec<PathBuf> {
    let accounts = data_root.join("harness-accounts");
    let slots_root = accounts.join("claude");
    let registry = fs::read_to_string(accounts.join("accounts.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let mut seen = Vec::new();
    let mut dirs = Vec::new();
    let listed = registry.as_ref().and_then(|r| r.get("claude")?.get("slots")?.as_array().cloned());
    for slot in listed.into_iter().flatten() {
        let Some(id) = slot.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()) else {
            continue;
        };
        if seen.iter().any(|s: &String| s == id) {
            continue;
        }
        seen.push(id.to_string());
        let dir = slot.get("configDir").and_then(Value::as_str).filter(|d| !d.is_empty()).map(PathBuf::from).unwrap_or_else(|| slots_root.join(id));
        dirs.push(dir);
    }
    let pattern = regex::Regex::new(r"^acct-[0-9a-f]{8}(-[0-9a-f]+)?$").expect("slot id pattern");
    let mut orphans: Vec<PathBuf> = fs::read_dir(&slots_root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_string();
            (pattern.is_match(&id) && !seen.contains(&id)).then(|| e.path())
        })
        .collect();
    orphans.sort();
    dirs.extend(orphans);
    dirs
}

/// Claude keys trust by directory, so
/// a fresh worktree [to] of [from] gets the repo's yes, and only a yes, in
/// the operator's own Claude config. Returns why it was not, if it was not.
pub fn inherit_claude_trust(data_root: &Path, from: &str, to: &str) -> Option<String> {
    let Some(config) = claude_configs(data_root).into_iter().next() else {
        return Some(format!("Could not find the Claude CLI's config, so {to} was not trusted."));
    };
    if !claude_trusts(data_root, from) {
        return Some(format!("{from} is not trusted in the Claude CLI, so {to} was not trusted either."));
    }
    if !Path::new(to).is_dir() {
        return Some(format!("{to} does not exist, so it was not trusted."));
    }
    if claude_trusts(data_root, to) {
        return None;
    }
    trust(&config, to)
}

/// `hasTrustDialogAccepted` true for [path]
/// under each spelling the config already keys it by, else its canonical
/// one (every separator spelling on Windows). Every other key is kept.
fn trust(config: &Path, path: &str) -> Option<String> {
    let shown = config.display();
    let mut root = if config.is_file() {
        let parsed = fs::read_to_string(config).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
        match parsed {
            Some(Value::Object(root)) => root,
            _ => return Some(format!("{shown} could not be read as JSON, so it was left untouched.")),
        }
    } else {
        Map::new()
    };
    let mut projects = match root.remove("projects") {
        Some(Value::Object(projects)) => projects,
        _ => Map::new(),
    };
    let spellings = |p: &str| -> Vec<String> {
        if cfg!(windows) {
            vec![p.to_string(), p.replace('\\', "/"), p.replace('/', "\\")]
        } else {
            vec![p.to_string()]
        }
    };
    let mut stripped = path.to_string();
    while stripped.len() > 1 && (stripped.ends_with('/') || (cfg!(windows) && stripped.ends_with('\\'))) {
        stripped.pop();
    }
    let canon = canonical(path);
    let mut keys: Vec<String> =
        [path.to_string(), stripped, canon.clone()].iter().flat_map(|k| spellings(k)).filter(|k| projects.contains_key(k)).collect();
    if cfg!(windows) {
        keys.extend(spellings(&canon));
    } else if keys.is_empty() {
        keys.push(canon);
    }
    keys.dedup();
    for key in keys {
        let mut entry = match projects.remove(&key) {
            Some(Value::Object(entry)) => entry,
            _ => Map::new(),
        };
        entry.insert("hasTrustDialogAccepted".into(), Value::Bool(true));
        projects.insert(key, Value::Object(entry));
    }
    root.insert("projects".into(), Value::Object(projects));
    let text = dart_json_indented(&Value::Object(root));
    let mut tmp = config.as_os_str().to_owned();
    tmp.push(format!(".commandslate-{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    match fs::write(&tmp, text).and_then(|()| fs::rename(&tmp, config)) {
        Ok(()) => None,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Some(format!("Could not write {shown}: {e}"))
        }
    }
}

fn untrust_in_claude(data_root: &Path, path: &str) -> Vec<String> {
    claude_configs(data_root).iter().filter_map(|config| untrust(config, path)).collect()
}

/// Sets `hasTrustDialogAccepted` false
/// on every `projects` entry the root covers (itself, a subfolder, or a
/// worktree whose main checkout it is). Every other key is kept as read.
/// Returns why the config could not be updated, if it could not.
fn untrust(config: &Path, path: &str) -> Option<String> {
    if !config.is_file() {
        return None;
    }
    let shown = config.display();
    let parsed = fs::read_to_string(config).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let Some(Value::Object(mut root)) = parsed else {
        return Some(format!("{shown} could not be read as JSON, so it was left untouched."));
    };
    let Some(Value::Object(projects)) = root.get_mut("projects") else {
        return None;
    };
    let root_key = key_of(&canonical(path));
    let covers = |key: &str| {
        let k = key_of(key);
        if k == root_key || k.starts_with(&format!("{root_key}/")) {
            return true;
        }
        main_checkout_of(key).is_some_and(|main| key_of(&canonical(&main)) == root_key)
    };
    let mut changed = false;
    for (key, entry) in projects.iter_mut() {
        let Some(entry) = entry.as_object_mut() else { continue };
        if entry.get("hasTrustDialogAccepted") != Some(&Value::Bool(true)) || !covers(key) {
            continue;
        }
        entry.insert("hasTrustDialogAccepted".into(), Value::Bool(false));
        changed = true;
    }
    if !changed {
        return None;
    }
    let text = dart_json_indented(&Value::Object(root));
    let mut tmp = config.as_os_str().to_owned();
    tmp.push(format!(".commandslate-{}.tmp", std::process::id()));
    let tmp = PathBuf::from(tmp);
    let written = fs::write(&tmp, text).and_then(|()| fs::rename(&tmp, config));
    match written {
        Ok(()) => None,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            Some(format!("Could not write {shown}: {e}"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-engine-trust-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(fs::canonicalize(&dir).unwrap())
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_worktree_answer_files_against_its_main_checkout_and_forget_drops_it() {
        let s = Scratch::new("record");
        let data = s.0.join("data");
        let main = s.0.join("Repo");
        let wt = s.0.join("wt");
        fs::create_dir_all(main.join(".git/worktrees/wt")).unwrap();
        fs::create_dir_all(&wt).unwrap();
        fs::write(wt.join(".git"), format!("gitdir: {}\n", main.join(".git/worktrees/wt").display())).unwrap();

        record(&data, wt.to_str().unwrap(), false, "operator").unwrap();
        let listed = entries(&data);
        assert_eq!(listed.len(), 1);
        assert_eq!(path_of(&listed[0]), main.to_str().unwrap());
        assert_eq!(listed[0]["trusted"], false);
        assert_eq!(listed[0]["source"], "operator");

        record(&data, main.to_str().unwrap(), true, "operator").unwrap();
        assert_eq!(entries(&data).len(), 1);
        forget(&data, main.to_str().unwrap()).unwrap();
        assert!(entries(&data).is_empty());
    }

    #[test]
    fn untrust_takes_back_the_root_its_subfolders_and_keeps_the_rest() {
        let s = Scratch::new("untrust");
        let root = s.0.join("proj");
        fs::create_dir_all(root.join("sub")).unwrap();
        let config = s.0.join(".claude.json");
        let r = root.to_str().unwrap();
        fs::write(
            &config,
            json!({
                "userID": "x",
                "projects": {
                    r: {"hasTrustDialogAccepted": true, "allowedTools": []},
                    format!("{r}/sub"): {"hasTrustDialogAccepted": true},
                    "/elsewhere": {"hasTrustDialogAccepted": true}
                }
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(untrust(&config, r), None);
        let after: Value = serde_json::from_str(&fs::read_to_string(&config).unwrap()).unwrap();
        assert_eq!(after["projects"][r]["hasTrustDialogAccepted"], false);
        assert_eq!(after["projects"][r]["allowedTools"], json!([]));
        assert_eq!(after["projects"][format!("{r}/sub")]["hasTrustDialogAccepted"], false);
        assert_eq!(after["projects"]["/elsewhere"]["hasTrustDialogAccepted"], true);
        assert_eq!(after["userID"], "x");

        fs::write(&config, "{ damaged").unwrap();
        assert!(untrust(&config, r).is_some());
        assert_eq!(fs::read_to_string(&config).unwrap(), "{ damaged");
    }

    #[test]
    fn trust_flags_the_worktree_and_keeps_every_other_key() {
        let s = Scratch::new("trust");
        let wt = s.0.join("wt");
        fs::create_dir_all(&wt).unwrap();
        let config = s.0.join(".claude.json");
        let w = canonical(wt.to_str().unwrap());
        fs::write(
            &config,
            json!({"userID": "x", "projects": {"/elsewhere": {"hasTrustDialogAccepted": false, "allowedTools": ["Bash"]}}}).to_string(),
        )
        .unwrap();
        assert_eq!(trust(&config, wt.to_str().unwrap()), None);
        let after: Value = serde_json::from_str(&fs::read_to_string(&config).unwrap()).unwrap();
        assert_eq!(after["projects"][&w]["hasTrustDialogAccepted"], true);
        assert_eq!(after["projects"]["/elsewhere"], json!({"hasTrustDialogAccepted": false, "allowedTools": ["Bash"]}));
        assert_eq!(after["userID"], "x");

        // A spelling already keyed keeps its other fields.
        fs::write(&config, json!({"projects": {&w: {"hasTrustDialogAccepted": false, "allowedTools": []}}}).to_string()).unwrap();
        assert_eq!(trust(&config, &w), None);
        let after: Value = serde_json::from_str(&fs::read_to_string(&config).unwrap()).unwrap();
        assert_eq!(after["projects"][&w], json!({"hasTrustDialogAccepted": true, "allowedTools": []}));

        fs::write(&config, "{ damaged").unwrap();
        assert!(trust(&config, &w).is_some());
        assert_eq!(fs::read_to_string(&config).unwrap(), "{ damaged");
    }
}
