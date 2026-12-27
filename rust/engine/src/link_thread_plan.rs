// A phone's New thread on this computer: what the form may
// offer (`thread.options`), and a shape-checked `thread.create` turned into a
// record, its worktrees and a started chat.
//
// Always chat only with no sub-agents, on the harness the phone picked
// (pinned on the record). Only names cross the link: a folder is its leaf,
// a checked-out branch is `inUse`, never a path. Blocking: git runs here.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::link_thread_create::{HARNESS_MODELS_MAX, OPTIONS_MAX_HARNESSES};
use crate::threads;
use crate::worktrees::{self, git, normalize_folder, Cut};

/// Created, or failed with a `LinkThreadResultCode`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outcome {
    /// None when created; else `unavailable`, `invalid` or `failed`.
    pub code: Option<&'static str>,
    pub thread_id: String,
    pub title: String,
    /// The thread's repos by name, for a notice.
    pub folder_name: String,
    /// One plain sentence, never a path. On a created thread, what did not go
    /// to plan.
    pub error: Option<String>,
}

impl Outcome {
    pub fn created(thread_id: &str, title: &str, folder_name: &str, error: Option<String>) -> Outcome {
        Outcome { code: None, thread_id: thread_id.into(), title: title.into(), folder_name: folder_name.into(), error }
    }

    pub fn failed(code: &'static str, error: &str) -> Outcome {
        Outcome { code: Some(code), thread_id: String::new(), title: String::new(), folder_name: String::new(), error: Some(error.into()) }
    }

    pub fn is_created(&self) -> bool {
        self.code.is_none()
    }
}

/// A bare model id is Claude's.
pub const DEFAULT_HARNESS: &str = "claude";

pub const NO_WORKSPACE: &str = "Open a workspace in CommandSlate on your computer to start a thread.";
pub const NEEDS_AGENT: &str = "Chat-only threads need Claude, Codex, Grok or Antigravity on this computer.";
pub const UNKNOWN_FOLDER: &str = "That folder is not on the board on your computer.";
const NO_CHANGEABLE_REPO: &str = "Pick at least one repo the agent can change.";
const UNKNOWN_MODEL: &str = "That harness does not offer that model on this computer.";
const NOT_CREATED: &str = "CommandSlate could not create the thread.";
const NOT_STARTED: &str = "The thread was saved on your computer, but it could not be started.";

/// What this computer offers: which harnesses can run a chat-only thread,
/// their models, and whether a worktree path is taken. Injected for a test.
pub struct Env {
    pub ready: Box<dyn Fn(&str) -> bool + Send + Sync>,
    pub models_for: Box<dyn Fn(&str) -> Vec<String> + Send + Sync>,
    pub occupied: Box<dyn Fn(&str) -> bool + Send + Sync>,
}

impl Env {
    /// The machine as it is: a harness is ready when Chat only runs it and
    /// its CLI is installed.
    pub fn live() -> Env {
        fn ready(id: &str) -> bool {
            crate::providers::get(id).is_some_and(|p| p.installed())
        }
        Env {
            ready: Box::new(ready),
            models_for: Box::new(|id| {
                if !ready(id) {
                    return Vec::new();
                }
                crate::providers::get(id).map(|p| p.models().iter().take(HARNESS_MODELS_MAX).map(|m| m.id.to_string()).collect()).unwrap_or_default()
            }),
            occupied: Box::new(worktrees::occupied),
        }
    }
}

fn text<'a>(request: &'a Value, key: &str) -> Option<&'a str> {
    request.get(key).and_then(Value::as_str)
}

/// `<harness>:<model>` split back; an unknown
/// prefix is Claude with the whole id.
pub fn harness_model(wire: Option<&str>) -> (String, Option<String>) {
    let t = wire.map(str::trim).unwrap_or("");
    if t.is_empty() {
        return (DEFAULT_HARNESS.into(), None);
    }
    let Some(cut) = t.find(':').filter(|c| *c > 0) else {
        return (DEFAULT_HARNESS.into(), Some(t.into()));
    };
    let (head, tail) = (&t[..cut], t[cut + 1..].trim());
    if crate::providers::get(head).is_none() || tail.is_empty() {
        return (DEFAULT_HARNESS.into(), Some(t.into()));
    }
    (head.into(), Some(tail.into()))
}

/// With `harness` set, `model` is read within it.
pub fn choice(request: &Value) -> (String, Option<String>) {
    let picked = text(request, "harness").map(str::trim).unwrap_or("");
    if picked.is_empty() {
        return harness_model(text(request, "model"));
    }
    let model = text(request, "model").map(str::trim).unwrap_or("");
    (picked.into(), (!model.is_empty()).then(|| model.to_string()))
}

/// [request] with the space's default agent as its harness when it names
/// neither a harness nor a model and that agent can run here; otherwise as
/// it came, so a request's own pick always wins.
fn with_space_default(request: &Value, workspace: &Path, env: &Env) -> Value {
    let named = |key: &str| text(request, key).is_some_and(|t| !t.trim().is_empty());
    let mut out = request.clone();
    if named("harness") || named("model") {
        return out;
    }
    if let (Some(agent), Some(map)) = (crate::workspace_settings::default_agent(workspace, |id| (env.ready)(id)), out.as_object_mut()) {
        map.insert("harness".into(), agent.into());
    }
    out
}

/// The new thread [id]'s model: the request's own, else the space's
/// default model and level for its agent.
fn start_on(workspace: &Path, id: &str, planned: &Planned) {
    match (&planned.model, crate::providers::get(&planned.provider)) {
        (Some(model), Some(p)) => {
            let _ = crate::providers::set_tuning(workspace, id, p, Some(model), None, None);
        }
        (None, Some(_)) => crate::workspace_settings::start_on_default(workspace, id, &planned.provider),
        _ => {}
    }
}

pub fn leaf_of(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.rsplit('/').next().unwrap_or("").to_string()
}

/// Exact first, then ignoring case; a name two folders
/// share resolves to neither.
pub fn folder_for_name(name: &str, folders: &[String]) -> Option<String> {
    let exact: Vec<&String> = folders.iter().filter(|p| leaf_of(p) == name).collect();
    match exact.len() {
        1 => return Some(exact[0].clone()),
        0 => {}
        _ => return None,
    }
    let lower = name.to_lowercase();
    let loose: Vec<&String> = folders.iter().filter(|p| leaf_of(p).to_lowercase() == lower).collect();
    (loose.len() == 1).then(|| loose[0].clone())
}

fn repos(request: &Value) -> Vec<&Map<String, Value>> {
    request.get("repos").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_object).collect()).unwrap_or_default()
}

/// The folders of the workspace at [workspace_dir], as it lists them.
pub fn workspace_folders(data_root: &Path, workspace_dir: &str) -> Option<Vec<String>> {
    let ws = threads::known_workspace(data_root, workspace_dir).ok()?;
    let listed = threads::workspaces(data_root).ok()?;
    let entry = listed.iter().find(|w| w.get("workspaceDir").and_then(Value::as_str).map(Path::new) == Some(ws.as_path()))?;
    Some(entry.get("folders").and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(String::from).collect()).unwrap_or_default())
}

/// The folders a sub-thread of [coordinator] may work in: the coordinator's
/// own, one from outside the workspace's projects included, then [listed]
/// (the workspace's). A listed folder that shares its name with one of the
/// coordinator's gives way, so the name means the coordinator's repo.
pub fn sub_thread_folders(coordinator: &Value, listed: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in coordinator.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        // The record keeps a lowercased key; git needs the folder as it is spelt.
        let key = normalize_folder(f);
        let folder = listed
            .iter()
            .find(|l| normalize_folder(l) == key)
            .cloned()
            .or_else(|| worktrees::spelt_of(coordinator, f))
            .unwrap_or_else(|| worktrees::spelt_on_disk(f));
        if !out.contains(&folder) {
            out.push(folder);
        }
    }
    let taken: HashSet<String> = out.iter().map(|f| leaf_of(f).to_lowercase()).collect();
    out.extend(listed.iter().filter(|f| !taken.contains(&leaf_of(f).to_lowercase())).cloned());
    out
}

// Git facts.

/// Is it a repo, has it a commit, HEAD's branch.
pub fn repo_facts(dir: &str) -> (bool, bool, Option<String>) {
    let inside = git(dir, &["rev-parse", "--is-inside-work-tree"], None);
    let is_repo = inside.ok && inside.out() == "true";
    if !is_repo {
        return (false, false, None);
    }
    let has_commit = git(dir, &["rev-parse", "--verify", "-q", "HEAD"], None).ok;
    let symbolic = git(dir, &["symbolic-ref", "--short", "-q", "HEAD"], None);
    let branch = (symbolic.ok && !symbolic.out().is_empty()).then(|| symbolic.out().to_string());
    (true, has_commit, branch)
}

#[derive(Clone, Debug)]
pub struct Continuable {
    pub name: String,
    pub available: bool,
}

impl Continuable {}

fn ref_names(dir: &str, refs: &str) -> Vec<String> {
    let r = git(dir, &["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", refs], None);
    if !r.ok {
        return Vec::new();
    }
    r.stdout.lines().map(str::trim).filter(|l| !l.is_empty()).map(String::from).collect()
}

/// Local and `origin` branches, deduped, most
/// recently committed first with the default branch leading, each with
/// whether a worktree has it checked out.
pub fn continuable_branches(dir: &str, limit: usize) -> Vec<Continuable> {
    let default = worktrees::default_branch(dir);
    let locals = ref_names(dir, "refs/heads");
    let remotes: Vec<String> = ref_names(dir, "refs/remotes/origin")
        .into_iter()
        .map(|n| n.strip_prefix("origin/").map(String::from).unwrap_or(n))
        .filter(|n| !n.is_empty() && n != "HEAD")
        .collect();
    let mut seen = HashSet::new();
    let ordered: Vec<String> = locals.iter().chain(remotes.iter()).filter(|n| seen.insert((*n).clone())).cloned().collect();
    if ordered.is_empty() {
        return Vec::new();
    }
    let (first, rest): (Vec<String>, Vec<String>) = ordered.into_iter().partition(|n| *n == default);
    let taken = checked_out(dir);
    first.into_iter().chain(rest).take(limit).map(|name| Continuable { available: !taken.contains(&name), name }).collect()
}

fn checked_out(dir: &str) -> HashSet<String> {
    let r = git(dir, &["worktree", "list", "--porcelain"], None);
    if !r.ok {
        return HashSet::new();
    }
    let mut out = HashSet::new();
    let mut current = false;
    for line in r.stdout.lines().map(str::trim) {
        if line.starts_with("worktree ") {
            current = true;
            continue;
        }
        if let Some(name) = line.strip_prefix("branch ").and_then(|r| r.trim().strip_prefix("refs/heads/")) {
            if current {
                out.insert(name.to_string());
            }
        }
    }
    out
}

// thread.create.

/// The result of a phone's create-thread request.
#[derive(Clone, Debug)]
pub struct Planned {
    pub title: String,
    /// The chosen repos in workspace order.
    pub folders: Vec<String>,
    pub context: Option<String>,
    pub ticket: Option<String>,
    pub ticket_url: Option<String>,
    pub autostart: &'static str,
    pub provider: String,
    pub model: Option<String>,
    pub merge_to_main: bool,
    pub provision_worktrees: bool,
    pub branch_by_folder: HashMap<String, String>,
    pub path_by_folder: HashMap<String, String>,
    pub continued: HashSet<String>,
    pub role_by_folder: HashMap<String, String>,
    /// The branch a repo's worktree is cut from when not the trunk.
    pub base_by_folder: HashMap<String, String>,
}

fn no(code: &'static str, error: &str) -> Outcome {
    Outcome::failed(code, error)
}

/// `<root>/<short-repo>-<short-id>`, or empty
/// when every candidate is taken.
fn worktree_path(root: &str, repo: &str, thread_id: &str, chosen: &[String], env: &Env) -> String {
    worktrees::short_worktree_leaf_for(repo, thread_id, chosen, "", |leaf| (env.occupied)(&format!("{root}/{leaf}")))
        .map(|leaf| format!("{root}/{leaf}"))
        .unwrap_or_default()
}

fn row_error(branch: &str, path: &str, others: &[(&String, &String)], env: &Env) -> Option<String> {
    if branch.is_empty() {
        return Some("Needs a branch name.".into());
    }
    let dir = path.trim();
    if dir.is_empty() {
        return Some("Needs a worktree path.".into());
    }
    for (repo, other) in others {
        if other.trim().to_lowercase() == dir.to_lowercase() {
            return Some(format!("{} already uses this worktree directory.", leaf_of(repo)));
        }
    }
    (env.occupied)(dir).then(|| "That path already exists and is not empty.".into())
}

fn branch_name(prefix: &str, slug: &str) -> String {
    let (p, s) = (prefix.trim(), slug.trim());
    if s.is_empty() {
        String::new()
    } else if p.is_empty() {
        s.to_string()
    } else {
        format!("{p}/{s}")
    }
}

/// [request] as thread [thread_id]'s plan, or why not.
pub fn plan(request: &Value, folders: &[String], thread_id: &str, root: &str, env: &Env) -> Result<Planned, Outcome> {
    // A harness this computer cannot run is refused, not demoted to Claude.
    let (provider, model) = choice(request);
    if !(env.ready)(&provider) {
        return Err(no("unavailable", NEEDS_AGENT));
    }
    // A model the chosen harness does not offer is refused, not swapped.
    if let Some(m) = &model {
        let offered = (env.models_for)(&provider);
        if !offered.is_empty() && !offered.contains(m) {
            return Err(no("invalid", UNKNOWN_MODEL));
        }
    }
    let asked = repos(request);
    let mut repo_by_path: HashMap<String, &Map<String, Value>> = HashMap::new();
    for repo in &asked {
        let name = repo.get("folder").and_then(Value::as_str).unwrap_or("");
        let Some(path) = folder_for_name(name, folders) else {
            return Err(no("invalid", UNKNOWN_FOLDER));
        };
        repo_by_path.insert(path, repo);
    }
    if repo_by_path.len() != asked.len() {
        return Err(no("invalid", "Each repo can only be picked once."));
    }
    let chosen: Vec<String> = folders.iter().filter(|p| repo_by_path.contains_key(*p)).cloned().collect();
    let role_by_folder: HashMap<String, String> =
        chosen.iter().map(|p| (p.clone(), repo_by_path[p].get("role").and_then(Value::as_str).unwrap_or("worktree").to_string())).collect();
    if role_by_folder.values().all(|r| r == "investigate") {
        return Err(no("invalid", NO_CHANGEABLE_REPO));
    }

    // The prefix and slug as the dialog composes them; the slug follows the
    // title unless one was sent.
    let title = text(request, "title").unwrap_or("").to_string();
    let prefix = worktrees::sanitize_branch_name(text(request, "branchPrefix").unwrap_or(""));
    let slug = worktrees::slugify_title(text(request, "slug").unwrap_or(&title));
    let shared = branch_name(&prefix, &slug);
    let create_worktrees = request.get("createWorktrees") == Some(&Value::Bool(true));
    let worktree_folders: Vec<String> =
        if create_worktrees { chosen.iter().filter(|p| role_by_folder[*p] == "worktree").cloned().collect() } else { Vec::new() };
    let mut branch_by_folder = HashMap::new();
    let mut path_by_folder = HashMap::new();
    let mut continued = HashSet::new();
    let mut base_by_folder = HashMap::new();
    for p in &worktree_folders {
        let repo = repo_by_path[p];
        if let Some(base) = repo.get("baseBranch").and_then(Value::as_str).filter(|b| !b.trim().is_empty()) {
            base_by_folder.insert(p.clone(), base.trim().to_string());
        }
        let typed = repo.get("branch").and_then(Value::as_str);
        let continues = repo.get("continueBranch") == Some(&Value::Bool(true));
        // A continued branch is git's own spelling, untouched; a new one is sanitized.
        let branch = match (continues, typed) {
            (true, Some(b)) => b.to_string(),
            _ => worktrees::sanitize_branch_name(typed.unwrap_or(&shared)),
        };
        branch_by_folder.insert(p.clone(), branch);
        path_by_folder.insert(p.clone(), worktree_path(root, p, thread_id, &chosen, env));
        if continues {
            continued.insert(p.clone());
        }
    }

    // The dialog's row checks on every worktree repo.
    for p in &worktree_folders {
        let others: Vec<(&String, &String)> = worktree_folders.iter().filter(|o| *o != p).map(|o| (o, &path_by_folder[o])).collect();
        if let Some(error) = row_error(&branch_by_folder[p], &path_by_folder[p], &others, env) {
            return Err(no("invalid", &error));
        }
    }
    for p in worktree_folders.iter().filter(|p| continued.contains(*p)) {
        let branch = &branch_by_folder[p];
        let listed = continuable_branches(p, 1000);
        let Some(found) = listed.iter().find(|b| &b.name == branch) else {
            return Err(no("invalid", "That branch is not in that repo."));
        };
        if !found.available {
            return Err(no("invalid", "That branch is already checked out somewhere else on your computer."));
        }
    }

    let ticket = text(request, "ticket").map(String::from);
    Ok(Planned {
        title,
        folders: chosen,
        context: text(request, "context").map(String::from),
        ticket_url: ticket.as_ref().and(text(request, "ticketUrl").map(String::from)),
        ticket,
        autostart: match text(request, "firstTurn") {
            Some("discuss") => "discuss",
            Some("auto") => "auto",
            _ => "off",
        },
        provider,
        model,
        merge_to_main: request.get("mergeToMain") == Some(&Value::Bool(true)),
        provision_worktrees: !worktree_folders.is_empty(),
        branch_by_folder,
        path_by_folder,
        continued,
        role_by_folder,
        base_by_folder,
    })
}

/// A folder that is not a repo yet, or a new folder
/// inside a repo that tracks none of its files, is made one. The folders
/// worked in place (no history), or the sentence that refuses them.
pub fn prepare_repos(folders: &[String]) -> Result<HashSet<String>, String> {
    let mut seen = HashSet::new();
    let mut in_place = HashSet::new();
    for folder in folders {
        if !seen.insert(normalize_folder(folder)) {
            continue;
        }
        let leaf = leaf_of(folder);
        let inside = new_folder_inside_repo(folder);
        if inside.is_some() || !is_repo(folder) {
            if !Path::new(folder).is_dir() {
                return Err(format!("The folder {leaf} is not there any more."));
            }
            let init = git(folder, &["init", "--quiet"], None);
            if !init.ok {
                let detail = init.stderr.trim();
                return Err(if detail.is_empty() {
                    format!("Could not make {leaf} a git repository.")
                } else {
                    format!("Could not make {leaf} a git repository: {detail}.")
                });
            }
        }
        let (repo, has_commit, _) = repo_facts(folder);
        if !repo {
            return Err(format!("Could not make {leaf} a git repository."));
        }
        if has_commit {
            continue;
        }
        let status = git(folder, &["status", "--porcelain", "--untracked-files=normal"], None);
        let has_files = status.ok && !status.out().is_empty();
        let origin = git(folder, &["for-each-ref", "--count=1", "--format=%(refname)", "refs/remotes/origin"], None);
        let from_origin = !has_files && origin.ok && !origin.out().is_empty();
        if !from_origin {
            in_place.insert(folder.clone());
        }
    }
    Ok(in_place)
}

fn is_repo(dir: &str) -> bool {
    let inside = git(dir, &["rev-parse", "--is-inside-work-tree"], None);
    inside.ok && inside.out() == "true"
}

/// The top of the repo [folder] sits in, when it is
/// not that top and none of its files are tracked there.
fn new_folder_inside_repo(folder: &str) -> Option<String> {
    if !is_repo(folder) {
        return None;
    }
    let top = git(folder, &["rev-parse", "--show-toplevel"], None);
    if !top.ok || top.out().is_empty() {
        return None;
    }
    let canonical = |p: &str| std::fs::canonicalize(p).map(|c| normalize_folder(&c.to_string_lossy())).unwrap_or_else(|_| normalize_folder(p));
    if canonical(top.out()) == canonical(folder) {
        return None;
    }
    let tracked = git(folder, &["ls-files", "--", "."], None);
    if !tracked.ok || !tracked.out().is_empty() {
        return None;
    }
    Some(top.out().to_string())
}

/// The create-thread plan for Chat only: an in-place repo loses its branch
/// and worktree and becomes a checkout; Main mode goes with the last worktree.
pub fn work_in_place(mut planned: Planned, in_place: &HashSet<String>) -> Planned {
    if in_place.is_empty() {
        return planned;
    }
    planned.branch_by_folder.retain(|f, _| !in_place.contains(f));
    planned.path_by_folder.retain(|f, _| !in_place.contains(f));
    planned.continued.retain(|f| !in_place.contains(f));
    for f in in_place {
        if let Some(role) = planned.role_by_folder.get_mut(f) {
            if role != "investigate" {
                *role = "checkout".into();
            }
        }
    }
    let any_branch = !planned.branch_by_folder.is_empty();
    planned.merge_to_main &= any_branch;
    planned.provision_worktrees &= any_branch;
    planned
}

/// Only non-default roles are stored, so a
/// repo whose provisioning fails reads as its existing checkout.
pub fn compose_record(id: &str, planned: &Planned, now: &str) -> Value {
    let mut r = Map::new();
    r.insert("id".into(), id.into());
    r.insert("title".into(), planned.title.clone().into());
    r.insert("dir".into(), id.into());
    r.insert("origin".into(), "created".into());
    let folders: Vec<String> = planned.folders.iter().map(|f| normalize_folder(f)).collect();
    if !folders.is_empty() {
        r.insert("folders".into(), folders.into());
    }
    let roles: Map<String, Value> = planned
        .folders
        .iter()
        .filter_map(|f| {
            let role = planned.role_by_folder.get(f)?;
            (role != "worktree").then(|| (normalize_folder(f), Value::from(role.as_str())))
        })
        .collect();
    if !roles.is_empty() {
        r.insert("repoRoles".into(), Value::Object(roles));
    }
    if let Some(c) = &planned.context {
        r.insert("context".into(), c.clone().into());
    }
    if let Some(t) = &planned.ticket {
        r.insert("ticket".into(), t.clone().into());
    }
    if let Some(u) = &planned.ticket_url {
        r.insert("ticket_url".into(), u.clone().into());
    }
    if planned.autostart != "off" {
        r.insert("autostart".into(), planned.autostart.into());
    }
    r.insert("provider".into(), planned.provider.clone().into());
    r.insert("mode".into(), "chat_only".into());
    if planned.merge_to_main {
        r.insert("merge_to_main".into(), true.into());
    }
    r.insert("createdAt".into(), now.into());
    r.insert("lastActiveAt".into(), now.into());
    Value::Object(r)
}

/// A phone's thread made: its answer, and when it started, where it is and
/// whether its first turn goes at once.
pub struct Made {
    pub outcome: Outcome,
    pub kickoff: bool,
}

/// [create] with [stamp]'s keys on the record from the start: who started
/// it (`startedBy`) and `askEachTime`, which an outside agent's start sets
/// and a phone's request never carries.
pub fn create_stamped(data_root: &Path, workspace_dir: &str, request: &Value, env: &Env, written: &dyn Fn(&str), stamp: &Map<String, Value>) -> Made {
    let made = |outcome: Outcome| Made { outcome, kickoff: false };
    let (Ok(ws), Some(folders)) = (threads::known_workspace(data_root, workspace_dir), workspace_folders(data_root, workspace_dir)) else {
        return made(no("unavailable", NO_WORKSPACE));
    };
    let folders = match stamp.get("parentId").and_then(Value::as_str) {
        None => folders,
        Some(parent) => {
            let records = threads::read_threads(&ws).unwrap_or_default();
            match records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(parent)) {
                Some(coordinator) => sub_thread_folders(coordinator, &folders),
                None => return made(no("failed", NOT_CREATED)),
            }
        }
    };
    let request = &with_space_default(request, &ws, env);
    if !(env.ready)(&choice(request).0) {
        return made(no("unavailable", NEEDS_AGENT));
    }
    let Ok(id) = threads::fresh_thread_id(&ws) else {
        return made(no("failed", NOT_CREATED));
    };
    let root = worktrees::worktrees_root(data_root);
    let planned = match plan(request, &folders, &id, &root, env) {
        Ok(p) => p,
        Err(refused) => return made(refused),
    };
    let planned = match prepare_repos(&planned.folders) {
        Ok(in_place) => work_in_place(planned, &in_place),
        Err(sentence) => return made(no("failed", &sentence)),
    };
    let now = threads::dart_local_now();
    let mut composed = compose_record(&id, &planned, &now);
    if let Some(r) = composed.as_object_mut() {
        r.extend(stamp.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    let Ok(mut record) = threads::insert_record(&ws, composed) else {
        return made(no("failed", NOT_CREATED));
    };
    written(&id);
    start_on(&ws, &id, &planned);
    let mut failed: Vec<String> = Vec::new();
    let mut cut_any = false;
    if planned.provision_worktrees {
        for folder in planned.folders.iter().filter(|f| planned.branch_by_folder.contains_key(*f)) {
            let cut = Cut {
                folder,
                branch: &planned.branch_by_folder[folder],
                worktree_path: &planned.path_by_folder[folder],
                thread_id: &id,
                thread_title: &planned.title,
                continue_branch: planned.continued.contains(folder),
                from_local_trunk: planned.merge_to_main,
                base_branch: planned.base_by_folder.get(folder).map(String::as_str),
                fetch_trunk: true,
                provisional: false,
                now: &now,
            };
            match worktrees::cut_into_thread(data_root, &ws, &record, &cut) {
                Ok((updated, _, _)) => {
                    record = updated;
                    cut_any = true;
                }
                Err(_) => failed.push(leaf_of(folder)),
            }
        }
    }
    // Start only if the agent has somewhere to work: a checkout repo, or a
    // worktree that was actually cut.
    let starts = planned.role_by_folder.values().any(|r| r == "checkout") || !planned.provision_worktrees || cut_any;
    if !starts {
        return made(no("invalid", NO_CHANGEABLE_REPO));
    }
    if threads::resolve_chat(&ws, &id).is_err() {
        return made(no("failed", NOT_STARTED));
    }
    let names: Vec<String> = planned.folders.iter().map(|f| leaf_of(f)).collect();
    let error = (!failed.is_empty()).then(|| format!("The worktree could not be prepared in {}.", failed.join(", ")));
    Made { outcome: Outcome::created(&id, &planned.title, &names.join(", "), error), kickoff: planned.autostart != "off" }
}

/// A start in a workspace with no projects, a Chat only
/// thread with no repo whose agent works in its own thread folder, as the
/// idea box's "No project" starts one. [create] needs a repo, so this keeps
/// its harness and model rules and builds the record itself.
pub fn create_chat_only(
    data_root: &Path,
    workspace_dir: &str,
    request: &Value,
    env: &Env,
    written: &dyn Fn(&str),
    stamp: &Map<String, Value>,
) -> Made {
    let made = |outcome: Outcome| Made { outcome, kickoff: false };
    let Ok(ws) = threads::known_workspace(data_root, workspace_dir) else {
        return made(no("unavailable", "Open a workspace in CommandSlate to start a thread."));
    };
    let request = &with_space_default(request, &ws, env);
    let (provider, model) = choice(request);
    if !(env.ready)(&provider) {
        return made(no("unavailable", NEEDS_AGENT));
    }
    if let Some(m) = &model {
        let offered = (env.models_for)(&provider);
        if !offered.is_empty() && !offered.contains(m) {
            return made(no("invalid", UNKNOWN_MODEL));
        }
    }
    let Ok(id) = threads::fresh_thread_id(&ws) else {
        return made(no("failed", NOT_CREATED));
    };
    let planned = Planned {
        title: text(request, "title").unwrap_or("").to_string(),
        folders: Vec::new(),
        context: text(request, "context").map(String::from),
        ticket: None,
        ticket_url: None,
        autostart: if text(request, "firstTurn") == Some("discuss") { "discuss" } else { "auto" },
        provider,
        model,
        merge_to_main: false,
        provision_worktrees: false,
        branch_by_folder: HashMap::new(),
        path_by_folder: HashMap::new(),
        continued: HashSet::new(),
        role_by_folder: HashMap::new(),
        base_by_folder: HashMap::new(),
    };
    let mut composed = compose_record(&id, &planned, &threads::dart_local_now());
    if let Some(r) = composed.as_object_mut() {
        r.extend(stamp.iter().map(|(k, v)| (k.clone(), v.clone())));
    }
    if threads::insert_record(&ws, composed).is_err() {
        return made(no("failed", NOT_CREATED));
    }
    written(&id);
    start_on(&ws, &id, &planned);
    if threads::resolve_chat(&ws, &id).is_err() {
        return made(no("failed", "CommandSlate could not start the thread."));
    }
    Made { outcome: Outcome::created(&id, &planned.title, "", None), kickoff: true }
}

// thread.options.

/// One harness as the phone's sheet reads it.
struct HarnessRow {
    id: &'static str,
    label: &'static str,
    available: bool,
    default: bool,
    models: Vec<Value>,
}

/// The harness rows as `cs_capabilities` lists them: id, name, whether it
/// can run here, whether it is the default, and its model ids. [workspace],
/// where there is one, may name the default.
pub fn harness_options(env: &Env, workspace: Option<&Path>) -> Vec<Value> {
    let preferred = workspace.and_then(|w| crate::workspace_settings::default_agent(w, |id| (env.ready)(id)));
    harness_rows(env, preferred)
        .into_iter()
        .map(|h| {
            let models: Vec<Value> = h.models.iter().filter_map(|m| m.get("id").cloned()).collect();
            json!({"id": h.id, "name": h.label, "available": h.available, "default": h.default, "models": models})
        })
        .collect()
}

/// Claude first, then the other Chat only harnesses; the default is
/// [preferred] (the space's, when it can run), else the first that can
/// run, else Claude.
fn harness_rows(env: &Env, preferred: Option<&str>) -> Vec<HarnessRow> {
    let ids: Vec<&'static str> =
        std::iter::once(DEFAULT_HARNESS).chain(crate::providers::every().map(|p| p.id).filter(|id| *id != DEFAULT_HARNESS)).collect();
    let usable = crate::workspace_settings::usable_agent(preferred, |id| (env.ready)(id));
    let default = usable.or_else(|| ids.iter().copied().find(|id| (env.ready)(id))).unwrap_or(DEFAULT_HARNESS);
    ids.into_iter()
        .take(OPTIONS_MAX_HARNESSES)
        .filter_map(|id| {
            let p = crate::providers::get(id)?;
            Some(HarnessRow {
                id: p.id,
                label: p.name,
                available: (env.ready)(id),
                default: id == default,
                models: (env.models_for)(id).into_iter().take(HARNESS_MODELS_MAX).map(|m| json!({"id": m, "label": m})).collect(),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn env(ready: &'static [&'static str]) -> Env {
        Env {
            ready: Box::new(move |id| ready.contains(&id)),
            models_for: Box::new(move |id| {
                if !ready.contains(&id) {
                    return Vec::new();
                }
                match id {
                    "claude" => vec!["opus".into(), "sonnet".into()],
                    "codex" => vec!["gpt-5".into()],
                    _ => vec!["grok-4".into()],
                }
            }),
            occupied: Box::new(|_| false),
        }
    }

    fn sh(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(dir)
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@t")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@t")
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?}");
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-phone-plan-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn repo(dir: &Path) -> String {
        std::fs::create_dir_all(dir).unwrap();
        sh(dir, &["init", "--quiet", "-b", "main"]);
        sh(dir, &["commit", "--allow-empty", "-q", "-m", "one"]);
        dir.to_string_lossy().into_owned()
    }

    #[test]
    fn a_folder_name_is_exact_first_then_loose_and_never_ambiguous() {
        let all = vec!["/w/App".to_string(), "/x/app".to_string(), "/w/api".to_string()];
        assert_eq!(folder_for_name("App", &all).as_deref(), Some("/w/App"));
        assert_eq!(folder_for_name("API", &all).as_deref(), Some("/w/api"));
        assert_eq!(folder_for_name("APP", &all), None);
    }

    #[test]
    fn the_harness_rides_the_model_id() {
        assert_eq!(harness_model(Some("codex:gpt-5")), ("codex".into(), Some("gpt-5".into())));
        assert_eq!(harness_model(Some("opus")), ("claude".into(), Some("opus".into())));
        assert_eq!(harness_model(Some("nope:x")), ("claude".into(), Some("nope:x".into())));
        assert_eq!(harness_model(None), ("claude".into(), None));
        assert_eq!(choice(&json!({"harness": "grok", "model": " "})), ("grok".into(), None));
    }

    #[test]
    fn the_default_harness_follows_the_space_while_it_can_run() {
        let default_of = |e: &Env, preferred: Option<&str>| harness_rows(e, preferred).into_iter().find(|h| h.default).map(|h| h.id);
        // Unset: Claude, else the first that can run.
        assert_eq!(default_of(&env(&["claude", "codex"]), None), Some("claude"));
        assert_eq!(default_of(&env(&["codex"]), None), Some("codex"));
        // Set: the space's agent.
        assert_eq!(default_of(&env(&["claude", "codex"]), Some("codex")), Some("codex"));
        // Set to one that cannot run here: as if unset.
        assert_eq!(default_of(&env(&["claude"]), Some("codex")), Some("claude"));

        let dir = scratch("space-default");
        let e = env(&["claude", "codex"]);
        let filled = |r: Value| choice(&with_space_default(&r, &dir, &e));
        assert_eq!(filled(json!({"title": "x"})).0, "claude");
        crate::workspace_settings::write(&dir, json!({"default_agent": "codex"}).as_object().unwrap()).unwrap();
        assert_eq!(filled(json!({"title": "x"})).0, "codex");
        // A request's own pick wins.
        assert_eq!(filled(json!({"harness": "claude"})).0, "claude");
        assert_eq!(filled(json!({"model": "opus"})), ("claude".into(), Some("opus".into())));
        assert_eq!(choice(&with_space_default(&json!({}), &dir, &env(&["claude"]))).0, "claude");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_plan_refuses_as_the_app_does() {
        let folders = vec!["/w/app".to_string(), "/w/docs".to_string()];
        let e = env(&["claude"]);
        let base =
            json!({"title": "Fix login", "branchPrefix": "feature", "createWorktrees": true, "repos": [{"folder": "app", "role": "worktree"}]});
        let refused = |r: Value| plan(&r, &folders, "t-0123456789abcdef", "/root", &e).unwrap_err();
        let mut r = base.clone();
        r["harness"] = json!("codex");
        assert_eq!(refused(r).code, Some("unavailable"));
        let mut r = base.clone();
        r["model"] = json!("haiku");
        assert_eq!(refused(r).error.as_deref(), Some(UNKNOWN_MODEL));
        let mut r = base.clone();
        r["repos"] = json!([{"folder": "docs", "role": "investigate"}]);
        assert_eq!(refused(r).error.as_deref(), Some(NO_CHANGEABLE_REPO));
        let mut r = base.clone();
        r["repos"] = json!([{"folder": "nope", "role": "worktree"}]);
        assert_eq!(refused(r).error.as_deref(), Some(UNKNOWN_FOLDER));
        let p = plan(&base, &folders, "t-0123456789abcdef", "/root", &e).unwrap();
        assert_eq!(p.branch_by_folder["/w/app"], "feature/fix-login");
        assert_eq!(p.path_by_folder["/w/app"], "/root/app-0123456");
        assert!(p.provision_worktrees);
        let busy = Env { occupied: Box::new(|p| p == "/root/app-0123456" || p == "/root/app-01234567"), ..env(&["claude"]) };
        let p = plan(&base, &folders, "t-0123456789abcdef", "/root", &busy).unwrap();
        assert_eq!(p.path_by_folder["/w/app"], "/root/app-012345678");
    }

    #[test]
    fn a_continued_branch_must_exist_and_be_free() {
        let dir = scratch("continue");
        let app = repo(&dir.join("app"));
        sh(Path::new(&app), &["branch", "feature/old"]);
        let folders = vec![app.clone()];
        let e = env(&["claude"]);
        let ask = |branch: &str| {
            json!({"title": "T", "branchPrefix": "feature", "createWorktrees": true,
                   "repos": [{"folder": "app", "role": "worktree", "branch": branch, "continueBranch": true}]})
        };
        assert!(plan(&ask("feature/old"), &folders, "t-0123456789abcdef", "/root", &e).is_ok());
        let missing = plan(&ask("feature/gone"), &folders, "t-0123456789abcdef", "/root", &e).unwrap_err();
        assert_eq!(missing.error.as_deref(), Some("That branch is not in that repo."));
        let in_use = plan(&ask("main"), &folders, "t-0123456789abcdef", "/root", &e).unwrap_err();
        assert_eq!(in_use.error.as_deref(), Some("That branch is already checked out somewhere else on your computer."));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_empty_folder_is_made_a_repo_and_worked_in_place() {
        let dir = scratch("inplace");
        let fresh = dir.join("fresh");
        std::fs::create_dir_all(&fresh).unwrap();
        std::fs::write(fresh.join("notes.txt"), "x").unwrap();
        let fresh = fresh.to_string_lossy().into_owned();
        let app = repo(&dir.join("app"));
        let in_place = prepare_repos(&[fresh.clone(), app.clone()]).unwrap();
        assert!(in_place.contains(&fresh) && !in_place.contains(&app));
        assert!(is_repo(&fresh));
        let r = json!({"title": "T", "branchPrefix": "feature", "createWorktrees": true, "mergeToMain": true,
                       "repos": [{"folder": "fresh", "role": "worktree"}]});
        let p = plan(&r, std::slice::from_ref(&fresh), "t-0123456789abcdef", "/root", &env(&["claude"])).unwrap();
        let p = work_in_place(p, &in_place);
        assert_eq!(p.role_by_folder[&fresh], "checkout");
        assert!(!p.provision_worktrees && !p.merge_to_main);
        let record = compose_record("t-1", &p, "now");
        assert_eq!(record["repoRoles"][normalize_folder(&fresh)], "checkout");
        assert!(record.get("merge_to_main").is_none());
        assert_eq!(record["mode"], "chat_only");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// A thread with no project can still have a repo on it: a sub-thread
    /// gets a worktree of that repo cut from the coordinator's branch, and
    /// its commits merge back.
    #[test]
    fn a_sub_thread_of_a_projectless_coordinator_works_in_its_repo_and_merges_back() {
        let data = scratch("projectless-sub");
        std::fs::write(data.join("settings.json"), json!({"worktreesRoot": data.join("wt")}).to_string()).unwrap();
        // Records keep folders lowercased, which a case-sensitive disk does not resolve.
        let app = repo(&data.join("Code").join("App"));
        let lead = data.join("lead");
        sh(Path::new(&app), &["worktree", "add", "-q", "-b", "feature/lead", &lead.to_string_lossy()]);
        sh(&lead, &["commit", "--allow-empty", "-q", "-m", "lead work"]);
        let (home, _) = crate::threads_home::ensure_at(&data, &data.join("scratch")).unwrap();
        let home_s = home.to_string_lossy().into_owned();
        assert_eq!(workspace_folders(&data, &home_s), Some(Vec::new()));
        let coordinator = json!({"id": "t-lead", "title": "Lead", "dir": "t-lead", "mode": "chat_only", "coordinator": true,
            "folders": [normalize_folder(&app)],
            "worktrees": [{"folder": normalize_folder(&app), "path": lead, "branch": "feature/lead", "baseBranch": "main"}]});
        threads::seed_threads(&home, &json!([coordinator]).to_string());

        let request = json!({"title": "Sub", "context": "Do it", "createWorktrees": true, "branchPrefix": "feature",
            "repos": [{"folder": "App", "role": "worktree", "baseBranch": "feature/lead"}]});
        let stamp = json!({"parentId": "t-lead"}).as_object().unwrap().clone();
        let made = create_stamped(&data, &home_s, &request, &env(&["claude"]), &|_| {}, &stamp);
        assert!(made.outcome.is_created() && made.outcome.error.is_none(), "{:?}", made.outcome.error);

        let records = threads::read_threads(&home).unwrap();
        let sub = records.iter().find(|r| r["parentId"] == "t-lead").unwrap();
        let worktree = Path::new(sub["worktrees"][0]["path"].as_str().unwrap());
        let head = |dir: &Path| git(&dir.to_string_lossy(), &["rev-parse", "HEAD"], None).out().to_string();
        assert_eq!(head(worktree), head(&lead), "cut from the orchestrator's branch");

        sh(worktree, &["commit", "--allow-empty", "-q", "-m", "sub work"]);
        let merged = crate::coordinator_merge::merge_into_coordinator(&home, sub["id"].as_str().unwrap()).unwrap();
        assert_eq!(merged.state(), "merged");

        // The same start with no coordinator reaches no repo the space does not list.
        let alone = create_stamped(&data, &home_s, &request, &env(&["claude"]), &|_| {}, &Map::new());
        assert!(!alone.outcome.is_created());
        let _ = std::fs::remove_dir_all(&data);
    }

    #[test]
    fn a_sub_threads_folders_are_its_coordinators_first() {
        let listed = vec!["/w/App".to_string(), "/w/api".to_string()];
        let lead = json!({"folders": ["/x/app"], "spelt": {"/x/app": "/x/App"}});
        assert_eq!(sub_thread_folders(&lead, &listed), ["/x/App", "/w/api"], "a name both have is the orchestrator's");
        assert_eq!(sub_thread_folders(&json!({"folders": ["/w/app"]}), &listed), ["/w/App", "/w/api"], "spelt as listed");
        assert_eq!(sub_thread_folders(&json!({}), &listed), listed);
    }
}
