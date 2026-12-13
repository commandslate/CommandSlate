// Putting `slatectl` on the PATH:
// a symlink to the launcher under `<data>/cli-bin` in a folder already on
// the operator's PATH that they can write to, else in ~/.local/bin with the
// PATH line to add, or a `sudo` command for their own terminal. A
// `slatectl` CommandSlate did not make is replaced only when the operator
// said so, a dev build never replaces another build's link, and nothing
// runs with administrator rights. Windows has no install.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

const COMMAND: &str = "slatectl";

/// Where a `sudo` command puts the link for every terminal.
const SYSTEM_DIR: &str = "/usr/local/bin";

/// A debug engine is a dev build.
fn dev_build() -> bool {
    cfg!(debug_assertions)
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).filter(|h| !h.is_empty()).map(PathBuf::from)
}

/// ~/.local/bin, the fallback the install can always write.
fn user_dir() -> Option<PathBuf> {
    home().map(|h| h.join(".local").join("bin"))
}

/// The folders the install may link into, the operator's own first.
fn candidate_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(home) = home() {
        dirs.push(home.join(".local").join("bin"));
        dirs.push(home.join("bin"));
    }
    dirs.push(SYSTEM_DIR.into());
    if cfg!(target_os = "macos") {
        dirs.push("/opt/homebrew/bin".into());
    }
    dirs
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    NotInstalled,
    Installed,
    OtherBuild,
    Foreign,
}

impl State {
    fn wire(self) -> &'static str {
        match self {
            State::NotInstalled => "notInstalled",
            State::Installed => "installed",
            State::OtherBuild => "otherBuild",
            State::Foreign => "foreign",
        }
    }
}

/// A launcher any CommandSlate build writes: `.../cli-bin/slatectl`.
fn is_commandslate_launcher(target: &Path) -> bool {
    target.file_name().and_then(|n| n.to_str()) == Some(COMMAND)
        && target.parent().and_then(Path::file_name).and_then(|n| n.to_str()) == Some("cli-bin")
}

/// `p.normalize`: `.` and `..` folded without touching the disk.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

fn status_at(path: &Path, launcher: &Path) -> (State, Option<PathBuf>) {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return (State::NotInstalled, None);
    };
    if !meta.file_type().is_symlink() {
        return (State::Foreign, Some(path.to_path_buf()));
    }
    let Ok(target) = fs::read_link(path) else {
        return (State::Foreign, Some(path.to_path_buf()));
    };
    let absolute = if target.is_absolute() { normalize(&target) } else { normalize(&path.parent().unwrap_or(Path::new("/")).join(target)) };
    if absolute == normalize(launcher) {
        return (State::Installed, Some(path.to_path_buf()));
    }
    let state = if is_commandslate_launcher(&absolute) { State::OtherBuild } else { State::Foreign };
    (state, Some(path.to_path_buf()))
}

/// The first `slatectl` found in the folders.
fn status(launcher: &Path) -> (State, Option<PathBuf>) {
    for dir in candidate_dirs() {
        let at = status_at(&dir.join(COMMAND), launcher);
        if at.0 != State::NotInstalled {
            return at;
        }
    }
    (State::NotInstalled, None)
}

/// One shell word in single quotes.
fn sq(text: &str) -> String {
    format!("'{}'", text.replace('\'', r"'\''"))
}

fn sudo_link(launcher: &Path, link: &Path) -> String {
    let dir = link.parent().unwrap_or(Path::new("/"));
    format!("sudo mkdir -p {} && sudo ln -sfn {} {}", sq(&dir.to_string_lossy()), sq(&launcher.to_string_lossy()), sq(&link.to_string_lossy()))
}

/// Whether [dir] is on the login shell's PATH: a process started from the
/// Dock has a bare one.
fn on_path(dir: &Path) -> bool {
    let want = normalize(dir);
    crate::providers::search_dirs().iter().any(|d| !d.as_os_str().is_empty() && normalize(d) == want)
}

/// [link] made to point at [target] without a prompt.
#[cfg(unix)]
fn try_link(link: &Path, target: &Path) -> bool {
    let Some(dir) = link.parent() else { return false };
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    if fs::symlink_metadata(link).is_ok() && fs::remove_file(link).is_err() {
        return false;
    }
    std::os::unix::fs::symlink(target, link).is_ok()
}

#[cfg(not(unix))]
fn try_link(_link: &Path, _target: &Path) -> bool {
    false
}

fn path_text(path: &Option<PathBuf>) -> Value {
    path.as_ref().map(|p| json!(p.to_string_lossy())).unwrap_or(Value::Null)
}

/// The `cliPath` reply: whether the install exists here, and the
/// `slatectl` the install manages. [done] adds what an action did.
fn reply(launcher: Option<&Path>, done: Option<Map<String, Value>>) -> Value {
    let available = !cfg!(windows);
    let mut out = Map::new();
    out.insert("type".into(), json!("cliPath"));
    out.insert("available".into(), json!(available));
    match launcher.filter(|_| available) {
        Some(launcher) => {
            let (state, path) = status(launcher);
            out.insert("state".into(), json!(state.wire()));
            out.insert("path".into(), path_text(&path));
        }
        None => {
            out.insert("state".into(), Value::Null);
            out.insert("path".into(), Value::Null);
        }
    }
    if let Some(done) = done {
        out.extend(done);
    }
    Value::Object(out)
}

/// The launcher written, then where `slatectl` is.
pub fn read(data_root: &Path) -> Value {
    let launcher = if cfg!(windows) { None } else { crate::cli_host::ensure_launcher(data_root) };
    reply(launcher.as_deref(), None)
}

fn outcome(name: &str, path: Option<PathBuf>, command: Option<String>) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("outcome".into(), json!(name));
    out.insert("outcomePath".into(), path_text(&path));
    out.insert("command".into(), command.map(Value::from).unwrap_or(Value::Null));
    out
}

/// [replace_foreign] is the operator's answer to
/// "replace the slatectl that is there?".
fn install(launcher: &Path, replace_foreign: bool) -> Map<String, Value> {
    if cfg!(windows) {
        return outcome("unsupported", None, None);
    }
    let candidates = candidate_dirs();
    // A `slatectl` already in one of the folders is where the link goes, so
    // no older one shadows the new one.
    let mut existing: Option<PathBuf> = None;
    for dir in &candidates {
        let (state, path) = status_at(&dir.join(COMMAND), launcher);
        match state {
            State::NotInstalled => continue,
            State::Foreign if !replace_foreign => return outcome("foreignInTheWay", path, None),
            State::OtherBuild if dev_build() => return outcome("otherBuildInTheWay", path, None),
            State::Installed => return outcome("installed", path, None),
            _ => {
                if existing.is_none() {
                    existing = path;
                }
            }
        }
    }
    if let Some(existing) = existing {
        if try_link(&existing, launcher) {
            return outcome("installed", Some(existing), None);
        }
        let command = sudo_link(launcher, &existing);
        return outcome("needsSudo", Some(existing), Some(command));
    }
    for dir in &candidates {
        if !on_path(dir) {
            continue;
        }
        let link = dir.join(COMMAND);
        if try_link(&link, launcher) {
            return outcome("installed", Some(link), None);
        }
    }
    let Some(user) = user_dir() else { return outcome("failed", None, None) };
    let link = user.join(COMMAND);
    if !try_link(&link, launcher) {
        return outcome("failed", None, None);
    }
    let command = sudo_link(launcher, &Path::new(SYSTEM_DIR).join(COMMAND));
    outcome("installedForUser", Some(link), Some(command))
}

/// CommandSlate's links go from every folder; a
/// foreign `slatectl` stays, and another build's link for a dev build. The
/// `sudo` command for any only an administrator can remove.
fn uninstall(launcher: &Path) -> Map<String, Value> {
    let mut stuck = Vec::new();
    for dir in candidate_dirs() {
        let (state, path) = status_at(&dir.join(COMMAND), launcher);
        let ours = state == State::Installed || (state == State::OtherBuild && !dev_build());
        let Some(path) = path.filter(|_| ours) else { continue };
        if fs::remove_file(&path).is_err() {
            stuck.push(sq(&path.to_string_lossy()));
        }
    }
    let mut out = Map::new();
    out.insert("outcome".into(), json!("uninstalled"));
    let command = (!stuck.is_empty()).then(|| format!("sudo rm -f {}", stuck.join(" ")));
    out.insert("command".into(), command.map(Value::from).unwrap_or(Value::Null));
    out
}

/// `cliPathAction`: install or uninstall, then the status again. A launcher
/// that could not be written reads as a failed install.
pub fn act(data_root: &Path, action: &str, replace_foreign: bool) -> Result<Value, String> {
    let launcher = if cfg!(windows) { None } else { crate::cli_host::ensure_launcher(data_root) };
    let done = match (action, launcher.as_deref()) {
        ("install", Some(launcher)) => install(launcher, replace_foreign),
        ("install", None) => outcome("failed", None, None),
        ("uninstall", Some(launcher)) => uninstall(launcher),
        ("uninstall", None) => Map::new(),
        _ => return Err(format!("unknown cliPathAction {action:?}")),
    };
    Ok(reply(launcher.as_deref(), Some(done)))
}
