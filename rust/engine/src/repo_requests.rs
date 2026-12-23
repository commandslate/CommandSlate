// The operator's end of `add_repo_to_thread`: the agent's request in its pane's `repo_request.json`, and what
// came of it written beside it as `repo_request_result.json`, both in the
// `cs-seq` envelope. The asking tool polls for a result whose `requestId`
// matches. `create_project` asks through the same files; its yes makes the
// project here.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::questions::{dart_time_ms, read, text, write_sequenced};
use crate::threads::{self, dart_local_now};

const TIMEOUT_SECONDS: i64 = 600;

const REQUEST: &str = "repo_request.json";
const RESULT: &str = "repo_request_result.json";

/// A request the pane's agent still waits on.
pub struct Request {
    pub id: String,
    /// The repo the relay matched the agent's words to.
    pub repo: String,
    pub linked: bool,
    pub reason: String,
    /// Every repo the thread could take: (path, linked).
    pub candidates: Vec<(String, bool)>,
    /// `create_project`: [repo] names a project to make.
    pub new_project: bool,
    /// A project to make is put on the thread too unless the agent said not.
    pub add_to_thread: bool,
    /// `create_project` with `mod`: the project is a CommandSlate mod, made
    /// in the Mod Space rather than the asking space's root.
    pub is_mod: bool,
    /// [repo] is a folder outside the workspace, named by its absolute
    /// path: it goes on as a folder the operator picks would
    /// (`worktrees::add_picked_folder_to_thread`), made a git repo first
    /// when it is not one, and never linked to the workspace.
    pub anywhere: bool,
    pub asked_ms: i64,
    pub timeout_seconds: i64,
}

impl Request {
    /// The request as the wire carries it.
    pub fn wire(&self) -> Value {
        let candidates: Vec<Value> = self.candidates.iter().map(|(path, linked)| json!({"path": path, "linked": linked})).collect();
        let mut wire = json!({
            "requestId": self.id,
            "repo": self.repo,
            "linked": self.linked,
            "reason": self.reason,
            "candidates": candidates,
            "askedAt": self.asked_ms,
            "timeoutSeconds": self.timeout_seconds,
        });
        if self.new_project {
            wire["newProject"] = true.into();
            wire["addToThread"] = self.add_to_thread.into();
            if self.is_mod {
                wire["mod"] = true.into();
            }
        }
        wire
    }

    /// Whether the agent may be given [path]: the proposal or a candidate.
    /// Nothing else was matched against the workspace.
    pub fn offers(&self, path: &str) -> Option<bool> {
        if path == self.repo {
            return Some(self.linked);
        }
        self.candidates.iter().find(|(p, _)| p == path).map(|(_, linked)| *linked)
    }
}

/// Whether the last request was for a new project and none was made of it
/// (the operator said no, or did not answer).
pub fn project_refused(pane: &Path) -> bool {
    read(&pane.join(REQUEST)).is_some_and(|r| r.get("newProject") == Some(&Value::Bool(true)))
        && read(&pane.join(RESULT)).is_some_and(|r| text(&r, "status") != Some("added"))
}

/// The request the pane's agent is waiting on; None when there is none, it
/// has its result, or its window has closed. A date that cannot be read is a
/// closed window, so a stale file never holds the chat.
pub fn pending(pane: &Path, now_ms: i64) -> Option<Request> {
    let request = read(&pane.join(REQUEST))?;
    let id = text(&request, "requestId")?.to_string();
    let repo = text(&request, "repo")?.to_string();
    let timeout_seconds =
        request.get("timeoutSeconds").and_then(Value::as_f64).filter(|seconds| *seconds > 0.0).map_or(TIMEOUT_SECONDS, |seconds| seconds as i64);
    let asked_ms = dart_time_ms(text(&request, "requestedAtIso")?)?;
    if (now_ms - asked_ms) / 1000 >= timeout_seconds {
        return None;
    }
    let resolved = read(&pane.join(RESULT)).is_some_and(|r| text(&r, "requestId") == Some(&id));
    if resolved {
        return None;
    }
    let candidates = request
        .get("candidates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter_map(|c| Some((text(c, "path")?.to_string(), c.get("linked") == Some(&Value::Bool(true)))))
        .collect();
    Some(Request {
        id,
        repo,
        linked: request.get("linked") == Some(&Value::Bool(true)),
        reason: text(&request, "reason").unwrap_or_default().to_string(),
        candidates,
        new_project: request.get("newProject") == Some(&Value::Bool(true)),
        add_to_thread: request.get("addToThread") != Some(&Value::Bool(false)),
        is_mod: request.get("mod") == Some(&Value::Bool(true)),
        anywhere: request.get("anywhere") == Some(&Value::Bool(true)),
        asked_ms,
        timeout_seconds,
    })
}

/// What came of a request.
#[derive(Default, Clone)]
pub struct Outcome {
    /// added, created (a project made but not put on the thread), declined
    /// or failed.
    pub status: &'static str,
    pub repo: String,
    pub newly_linked: bool,
    pub branch: String,
    pub worktree_path: String,
    /// The agent is relaunched with the repo in reach once its turn ends.
    pub relaunch: bool,
    pub auto_approved: bool,
    /// git init ran in the folder to put it on the thread.
    pub initialised: bool,
    pub detail: Option<String>,
    /// The branch the operator's notice names: the worktree's, else the
    /// thread's. Not written to the result.
    pub notice_branch: String,
    /// A failure came after the project was made, on putting it on the
    /// thread, so the notice is the added repo's. Not written to the result.
    pub failed_to_add: bool,
}

/// Writes [outcome] where the asking tool waits for request [id].
pub fn resolve(pane: &Path, id: &str, outcome: &Outcome, now_ms: i64) -> Result<(), String> {
    let mut body = Map::new();
    body.insert("requestId".into(), json!(id));
    body.insert("status".into(), json!(outcome.status));
    body.insert("repo".into(), json!(outcome.repo));
    if outcome.newly_linked {
        body.insert("newlyLinked".into(), json!(true));
    }
    if !outcome.branch.is_empty() {
        body.insert("branch".into(), json!(outcome.branch));
    }
    if !outcome.worktree_path.is_empty() {
        body.insert("worktreePath".into(), json!(outcome.worktree_path));
    }
    body.insert("next".into(), json!(if outcome.relaunch { "relaunch" } else { "none" }));
    if outcome.auto_approved {
        body.insert("autoApproved".into(), json!(true));
    }
    if outcome.initialised {
        body.insert("initialised".into(), json!(true));
    }
    if let Some(detail) = outcome.detail.as_deref().filter(|d| !d.is_empty()) {
        body.insert("detail".into(), json!(detail));
    }
    body.insert("resolvedAtIso".into(), json!(dart_local_now()));
    write_sequenced(&pane.join(RESULT), body, now_ms)
}

/// [raw] in lower case, accents folded, every run of
/// anything but a-z and 0-9 one dash, none leading or trailing.
pub fn project_folder_name(raw: &str) -> String {
    let mut folded = String::new();
    for c in raw.to_lowercase().chars() {
        match accent_fold(c) {
            Some(plain) => folded.push_str(plain),
            None => folded.push(c),
        }
    }
    let mut name = String::new();
    let mut dash = false;
    for c in folded.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            if dash && !name.is_empty() {
                name.push('-');
            }
            dash = false;
            name.push(c);
        } else {
            dash = true;
        }
    }
    name
}

/// The Latin letters a name is likely to carry.
fn accent_fold(c: char) -> Option<&'static str> {
    Some(match c {
        'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' => "a",
        'æ' => "ae",
        'ç' => "c",
        'è' | 'é' | 'ê' | 'ë' => "e",
        'ì' | 'í' | 'î' | 'ï' => "i",
        'ñ' => "n",
        'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' => "o",
        'œ' => "oe",
        'ù' | 'ú' | 'û' | 'ü' => "u",
        'ý' | 'ÿ' => "y",
        'ß' => "ss",
        _ => return None,
    })
}

/// Why [project_folder_name] is not a usable folder name, in the app's
/// English. Only an empty name or a reserved one can fail it there.
fn folder_name_error(name: &str) -> Option<String> {
    if name.is_empty() {
        return Some("Enter a folder name.".into());
    }
    crate::workspace_folders::reserved(name).then(|| format!("\"{name}\" is a reserved name on Windows - pick another."))
}

/// Where the project [name] is made: the workspace's root (its first folder
/// when it has none), never a worktree. None when the name cannot be one.
pub fn project_path(data_root: &Path, workspace: &Path, name: &str) -> Option<PathBuf> {
    let folder = project_folder_name(name.trim());
    if folder_name_error(&folder).is_some() {
        return None;
    }
    let root = crate::workspaces::facts(data_root, workspace)?.root;
    (!root.is_empty()).then(|| Path::new(&root).join(folder))
}

/// Where the mod [name] is made: its own folder in the Mod Space's root
/// (`mod_space.rs`), whichever space asks for it. None when the name cannot
/// be one or there is no folder to make the Mod Space in.
pub fn mod_project_path(data_root: &Path, name: &str) -> Option<PathBuf> {
    if folder_name_error(&project_folder_name(name.trim())).is_some() {
        return None;
    }
    Some(crate::mod_space::root(data_root)?.join(crate::mod_space::slug(name)))
}

/// Where the project a request names is made: [mod_project_path] for a mod,
/// else [project_path] in the asking space.
pub fn requested_project_path(data_root: &Path, workspace: &Path, request: &Request) -> Option<PathBuf> {
    if request.is_mod {
        mod_project_path(data_root, &request.repo)
    } else {
        project_path(data_root, workspace, &request.repo)
    }
}

const GIT_TIMEOUT: Duration = Duration::from_secs(20);

/// What was decided for a repo got ready for a thread.
struct Prepared {
    /// No commits yet and no `origin` trunk to cut from: worked in the
    /// folder itself.
    in_place: bool,
    /// HEAD's branch, where the first commit lands.
    branch: Option<String>,
}

fn leaf(folder: &str) -> String {
    let slashed = folder.replace('\\', "/");
    slashed.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string()
}

fn same_dir(a: &str, b: &str) -> bool {
    let canonical = |p: &str| fs::canonicalize(p).map_or_else(|_| p.to_string(), |c| c.to_string_lossy().into_owned());
    crate::worktrees::normalize_folder(&canonical(a)) == crate::worktrees::normalize_folder(&canonical(b))
}

/// [folder] made a git repo unless it is one, as `create_project` makes one.
pub(crate) fn make_repo(folder: &str) -> Result<(), String> {
    prepare_repo(folder).map(|_| ())
}

/// Prepares one folder: `git init` where it is no repo, or
/// sits inside another repo that tracks none of its files, then its plan.
/// Nothing is committed. The error is the refusal's `sentence`.
fn prepare_repo(folder: &str) -> Result<Prepared, String> {
    let name = leaf(folder);
    let git = |args: &[&str]| crate::worktrees::git(folder, args, Some(GIT_TIMEOUT));
    let is_repo = || {
        let inside = git(&["rev-parse", "--is-inside-work-tree"]);
        inside.ok && inside.out() == "true"
    };
    let inside_other = is_repo() && {
        let top = git(&["rev-parse", "--show-toplevel"]);
        top.ok && !top.out().is_empty() && !same_dir(top.out(), folder) && {
            let tracked = git(&["ls-files", "--", "."]);
            tracked.ok && tracked.out().is_empty()
        }
    };
    if inside_other || !is_repo() {
        if !Path::new(folder).is_dir() {
            return Err(format!("The folder {name} is not there any more."));
        }
        let init = git(&["init", "--quiet"]);
        if !init.ok {
            return Err(match init.stderr.trim() {
                "" => format!("Could not make {name} a git repository."),
                detail => format!("Could not make {name} a git repository: {detail}."),
            });
        }
    }
    if !is_repo() {
        return Err(format!("Could not make {name} a git repository."));
    }
    let has_commit = git(&["rev-parse", "--verify", "-q", "HEAD"]).ok;
    let symbolic = git(&["symbolic-ref", "--short", "-q", "HEAD"]);
    let branch = (symbolic.ok && !symbolic.out().is_empty()).then(|| symbolic.out().to_string());
    let has_files = !has_commit && {
        let status = git(&["status", "--porcelain", "--untracked-files=normal"]);
        status.ok && !status.out().is_empty()
    };
    let from_origin = !has_commit && !has_files && {
        let refs = git(&["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin"]);
        refs.ok && !refs.out().is_empty()
    };
    Ok(Prepared { in_place: !has_commit && !from_origin, branch })
}

/// [target] linked unless it already is, answered
/// in the workspace's spelling. None when the workspace would not take it.
pub(crate) fn link(data_root: &Path, workspace_dir: &str, workspace: &Path, target: &Path) -> Option<String> {
    let target = target.to_string_lossy().into_owned();
    let key = crate::worktrees::normalize_folder(&target);
    let spelled = |folders: Vec<String>| folders.into_iter().find(|f| crate::worktrees::normalize_folder(f) == key);
    let folders = crate::workspaces::folders(data_root, workspace);
    if let Some(linked) = spelled(folders.clone()) {
        return Some(linked);
    }
    let mut all: Vec<Value> = folders.into_iter().map(Value::String).collect();
    all.push(target.clone().into());
    let change = crate::workspaces::Change { folders: Some(all), ..Default::default() };
    crate::workspaces::update(data_root, workspace_dir, change).ok()?;
    Some(spelled(crate::workspaces::folders(data_root, workspace)).unwrap_or(target))
}

/// The operator's yes to `create_project`: `<root>/<folder name>` made unless it is there, linked to the
/// workspace and made a git repo; with [add_to_thread], put on thread
/// [thread_id] as a linked repo is, worked in place
/// while it has no commits. [relaunch] says the asking chat is relaunched
/// once its turn ends; the line is what it is told then.
pub fn create_project(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    name: &str,
    add_to_thread: bool,
    relaunch: bool,
) -> (Outcome, Option<String>) {
    make_project(data_root, workspace_dir, thread_id, name, false, add_to_thread, relaunch)
}

/// The operator's yes to `create_project` with `mod`: as [create_project],
/// but the folder is the mod's own in the Mod Space (made with its icon the
/// first time, `mod_space.rs`) and listed there, whichever space asked. It
/// is linked to the asking space too, as a thread only works in its own
/// space's folders.
pub fn create_mod_project(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    name: &str,
    add_to_thread: bool,
    relaunch: bool,
) -> (Outcome, Option<String>) {
    make_project(data_root, workspace_dir, thread_id, name, true, add_to_thread, relaunch)
}

/// The mod [name]'s folder in the Mod Space, made a git repo and listed
/// there, the Mod Space made first when there is none.
fn mod_project_dir(data_root: &Path, name: &str) -> Result<PathBuf, String> {
    let (space, _) = crate::mod_space::ensure(data_root).map_err(|(_, why)| why)?;
    let (space, leaf) = crate::mod_space::mod_folder(data_root, &space, name).map_err(|(_, why)| why)?;
    Ok(space.root.join(leaf))
}

fn make_project(
    data_root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    name: &str,
    is_mod: bool,
    add_to_thread: bool,
    relaunch: bool,
) -> (Outcome, Option<String>) {
    let name = name.trim();
    let failed = |repo: &str, detail: String| {
        let outcome = Outcome { status: "failed", repo: repo.into(), detail: Some(detail), ..Outcome::default() };
        (outcome, None)
    };
    let add_failed = |repo: &str, detail: String| {
        let (outcome, line) = failed(repo, detail);
        (Outcome { failed_to_add: true, ..outcome }, line)
    };
    let folder_name = project_folder_name(name);
    if let Some(error) = folder_name_error(&folder_name) {
        return failed(name, error);
    }
    let Ok(ws) = threads::known_workspace(data_root, workspace_dir) else {
        return failed(name, "it could not be made".into());
    };
    let target = if is_mod {
        match mod_project_dir(data_root, name) {
            Ok(dir) => dir,
            Err(why) => return failed(name, format!("the Mod Space could not be made ready: {why}")),
        }
    } else if let Some(scratch) = crate::threads_home::scratch_of(&ws, thread_id) {
        // A thread with no project keeps what it makes in its own folder, so it all moves with it.
        scratch.join(&folder_name)
    } else {
        match project_path(data_root, &ws, name) {
            Some(path) => path,
            None => return failed(name, "it could not be made".into()),
        }
    };
    if !target.is_dir() {
        if let Err(error) = create_dir_as_dart(&target) {
            return failed(name, error);
        }
    }
    let Some(path) = link(data_root, workspace_dir, &ws, &target) else {
        return failed(name, "it could not be added to the workspace".into());
    };
    if !add_to_thread {
        let detail = prepare_repo(&path).err();
        let outcome = Outcome { status: "created", repo: path, newly_linked: true, detail, ..Outcome::default() };
        return (outcome, None);
    }

    let record =
        threads::read_threads(&ws).ok().and_then(|records| records.into_iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id)));
    let Some(record) = record else {
        return add_failed(&path, "the thread is gone".into());
    };
    let key = crate::worktrees::normalize_folder(&path);
    let has_worktree = record
        .get("worktrees")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|w| w.get("folder")?.as_str())
        .any(|f| crate::worktrees::normalize_folder(f) == key);
    let plan = if has_worktree {
        None
    } else {
        match prepare_repo(&path) {
            Ok(plan) => Some(plan),
            Err(sentence) => return add_failed(&path, sentence),
        }
    };
    let in_place = plan.as_ref().is_some_and(|p| p.in_place);
    let added = if in_place {
        crate::worktrees::add_repo_in_place(data_root, workspace_dir, thread_id, &path)
    } else {
        crate::worktrees::add_repo_to_thread(data_root, workspace_dir, thread_id, &path)
    };
    let body = match added {
        Ok(body) => body,
        Err((_, why)) => return add_failed(&path, why),
    };
    let of = |key: &str| body["worktree"][key].as_str().unwrap_or_default().to_string();
    let (branch, worktree_path) = (of("branch"), of("path"));
    let notice_branch = match branch.as_str() {
        "" => crate::worktrees::thread_branch_for(&body["thread"]),
        on => on.to_string(),
    };
    let detail = (in_place && worktree_path.is_empty()).then(|| {
        let branch = plan.as_ref().and_then(|p| p.branch.as_deref()).unwrap_or("(none yet)");
        format!(
            "It has files but no commits yet, so it has no worktree and no new branch: work in the folder \
             itself, at {path}, on its current branch {branch}; its first commit is part of the work."
        )
    });
    let place = match worktree_path.as_str() {
        "" => path.clone(),
        at => format!("{at} on branch {branch}"),
    };
    let line = format!("{} is now on this thread at {place}, continue.", leaf(&path));
    let outcome = Outcome { status: "added", repo: path, branch, worktree_path, relaunch, detail, notice_branch, ..Outcome::default() };
    (outcome, Some(line))
}

/// Makes [target] and its missing parents from the top down; the one that
/// fails is told as `dart_io` words a file system error.
fn create_dir_as_dart(target: &Path) -> Result<(), String> {
    let missing: Vec<&Path> = target.ancestors().take_while(|p| !p.as_os_str().is_empty() && !p.is_dir()).collect();
    for dir in missing.into_iter().rev() {
        if let Err(e) = fs::create_dir(dir) {
            if dir.is_dir() {
                continue;
            }
            return Err(dart_file_system_error("Creation failed", dir, &e));
        }
    }
    Ok(())
}

/// A file system error's text for an OS error, in `dart_io`'s format.
fn dart_file_system_error(message: &str, path: &Path, e: &std::io::Error) -> String {
    let class = match e.kind() {
        std::io::ErrorKind::PermissionDenied => "PathAccessException",
        std::io::ErrorKind::AlreadyExists => "PathExistsException",
        std::io::ErrorKind::NotFound => "PathNotFoundException",
        _ => "FileSystemException",
    };
    let shown = e.to_string();
    let os = match e.raw_os_error() {
        Some(code) => {
            let text = shown.strip_suffix(&format!(" (os error {code})")).unwrap_or(&shown).trim_end();
            format!("OS Error: {text}, errno = {code}")
        }
        None => format!("OS Error: {shown}"),
    };
    format!("{class}: {message}, path = '{}' ({os})", path.display())
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;

    use super::*;

    fn pane(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-repo-requests-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn ask(dir: &Path, id: &str) {
        let body = json!({
            "requestId": id,
            "repo": "/code/api",
            "linked": true,
            "query": "api",
            "reason": "The route lives there",
            "candidates": [{"path": "/code/api", "linked": true}, {"path": "/code/site", "linked": false}],
            "timeoutSeconds": 600,
            "requestedAtIso": dart_local_now(),
        });
        fs::write(dir.join(REQUEST), format!("<!-- cs-seq: 1 -->\n{body}")).unwrap();
    }

    #[test]
    fn a_request_waits_until_its_result_is_written() {
        let dir = pane("waits");
        let now = crate::questions::now_ms();
        assert!(pending(&dir, now).is_none());
        ask(&dir, "arq-1");
        let request = pending(&dir, now).expect("a request");
        assert_eq!(request.repo, "/code/api");
        assert_eq!(request.offers("/code/site"), Some(false));
        assert_eq!(request.offers("/code/elsewhere"), None);
        assert_eq!(request.wire()["candidates"][1]["path"], "/code/site");

        let outcome = Outcome { status: "added", repo: "/code/api".into(), branch: "thread/x".into(), relaunch: true, ..Outcome::default() };
        resolve(&dir, "arq-1", &outcome, now).unwrap();
        assert!(pending(&dir, now).is_none());
        let written = read(&dir.join(RESULT)).unwrap();
        assert_eq!(written["status"], "added");
        assert_eq!(written["next"], "relaunch");
        assert!(written.get("worktreePath").is_none());

        // The next request is its own, whatever the last result said.
        ask(&dir, "arq-2");
        assert_eq!(pending(&dir, now).unwrap().id, "arq-2");
    }

    #[test]
    fn a_request_past_its_window_is_gone() {
        let dir = pane("window");
        ask(&dir, "arq-1");
        let later = crate::questions::now_ms() + 601_000;
        assert!(pending(&dir, later).is_none());
    }
}
