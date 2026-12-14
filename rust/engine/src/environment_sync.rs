//! Space mirroring, auto-clone with progress, and remote thread pre-flight
//! checks (`env1`).
//!
//! - A space's cross-machine identity is its `sharedId` (generated on first share).
//! - A repo's cross-machine identity is its normalized git remote URL, never its path.
//! - Mirroring is one-way in v1: the client is the source of truth; the host
//!   marks the space `mirroredFrom` and refuses local definition edits.
//! - Removing a repo from the source space marks its host clone orphaned without
//!   deleting the clone or threads.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde_json::{json, Map, Value};

use crate::environments::normalize_remote_url;
use crate::protocol::iso8601_now;
use crate::threads;
use crate::wire::{reply, ERROR_BAD_REQUEST, ERROR_MIRRORED_WORKSPACE, ERROR_UNKNOWN_WORKSPACE};
use crate::workspace_folders::{self, CloneOptions, Place};
use crate::workspaces::{self, WsError};

/// A single repo entry in a shareable space definition.
#[derive(Clone, Debug)]
pub struct MirrorRepoDef {
    pub name: String,
    pub remote_url: String,
    pub default_branch: Option<String>,
}

/// Request payload for `mirrorWorkspace`.
#[derive(Clone, Debug)]
pub struct MirrorWorkspaceRequest {
    pub shared_id: String,
    pub name: String,
    pub display_name: Option<String>,
    pub folder_colors: Option<Map<String, Value>>,
    pub source_name: String,
    pub repos: Vec<MirrorRepoDef>,
    pub removed: bool,
    /// The source keeps this space off the host's own list (`hiddenOnHost`):
    /// it has not been used there. A sender that does not say shows it.
    pub hidden: bool,
}

/// Progress update emitted while cloning or fetching a mirrored repo.
#[derive(Clone, Debug)]
pub struct CloneProgressEvent {
    pub workspace_dir: String,
    pub repo: String,
    pub remote_url: String,
    pub phase: &'static str,
    pub percent: Option<u8>,
    pub message: Option<String>,
    pub path: Option<String>,
}

fn git_output(folder: &Path, args: &[&str]) -> Option<String> {
    let out = Command::new("git").args(args).current_dir(folder).env("GIT_TERMINAL_PROMPT", "0").stdin(Stdio::null()).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn primary_remote(folder: &Path) -> Option<(String, String)> {
    if let Some(url) = git_output(folder, &["remote", "get-url", "origin"]) {
        return Some(("origin".into(), url));
    }
    let remotes = git_output(folder, &["remote"])?;
    let first = remotes.lines().next()?.trim().to_string();
    if first.is_empty() {
        return None;
    }
    let url = git_output(folder, &["remote", "get-url", &first])?;
    Some((first, url))
}

fn current_or_default_branch(folder: &Path, remote_name: &str) -> Option<String> {
    if let Some(branch) = git_output(folder, &["symbolic-ref", "--short", "HEAD"]) {
        return Some(branch);
    }
    let sym = format!("refs/remotes/{remote_name}/HEAD");
    if let Some(head) = git_output(folder, &["symbolic-ref", "--short", &sym]) {
        let prefix = format!("{remote_name}/");
        return Some(head.strip_prefix(&prefix).unwrap_or(&head).to_string());
    }
    None
}

fn folder_leaf(path: &str) -> String {
    let trimmed = path.replace('\\', "/");
    let trimmed = trimmed.trim_end_matches('/');
    trimmed.rsplit('/').next().unwrap_or("repo").to_string()
}

fn safe_segment(raw: &str, fallback: &str) -> String {
    let mut out = String::new();
    for c in raw.trim().chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let cleaned = out.trim_matches(['-', '.']);
    if cleaned.is_empty() || workspace_folders::reserved(cleaned) {
        fallback.to_string()
    } else {
        cleaned.chars().take(64).collect()
    }
}

/// Whether the clone at `path` is of the repo `norm` (a normalized remote URL) names.
fn clone_is_of(path: &Path, norm: &str) -> bool {
    primary_remote(path).is_some_and(|(_, url)| normalize_remote_url(&url) == norm)
}

/// Whether a repo `norm` may be cloned at `path`: nothing is there, or its own clone is.
fn path_free_for(path: &Path, norm: &str) -> bool {
    !path.exists() || (path.join(".git").exists() && clone_is_of(path, norm))
}

/// Where the repo `norm` is cloned under `space_root`: its folder name, then
/// its owner and name, then a numbered one, so two repos of one space that
/// share a folder name (`acme/utils`, `other/utils`) never share a clone.
/// `claimed` holds the paths the space's other repos have, by normalized URL.
fn allocate_repo_path(space_root: &Path, name: &str, norm: &str, claimed: &[(String, String)]) -> PathBuf {
    let free = |path: &Path| {
        let taken = claimed.iter().any(|(held, by)| by != norm && threads::same_path(held, &path.to_string_lossy()));
        !taken && path_free_for(path, norm)
    };
    let leaf = safe_segment(name, "repo");
    let plain = space_root.join(&leaf);
    if free(&plain) {
        return plain;
    }
    let mut parts = norm.rsplit('/');
    let (_repo, owner) = (parts.next(), parts.next());
    let stem = match owner.map(|o| safe_segment(o, "")).filter(|o| !o.is_empty()) {
        Some(owner) => format!("{owner}-{leaf}"),
        None => leaf,
    };
    let owned = space_root.join(&stem);
    if free(&owned) {
        return owned;
    }
    (2..).map(|n| space_root.join(format!("{stem}-{n}"))).find(|p| free(p)).unwrap_or(owned)
}

fn new_shared_id() -> String {
    let bytes: [u8; 8] = rand::random();
    let mut hex = String::with_capacity(19);
    hex.push_str("ws-");
    for b in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    hex
}

/// Ensures a local workspace has a stable `sharedId` and returns its shareable
/// definition (repos as remote URLs, never local paths or secrets).
pub fn ensure_shared_id(data_root: &Path, workspace_dir: &str) -> Result<Value, WsError> {
    let (shared_id, name, display_name, folder_colors, folders) = workspaces::mutate_entries(data_root, |entries| {
        let idx = entries
            .iter()
            .position(|e| {
                e.as_object()
                    .and_then(|o| workspaces::workspace_dir_of(data_root, o))
                    .is_some_and(|d| threads::same_path(&d.to_string_lossy(), workspace_dir))
            })
            .ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))?;

        let Some(Value::Object(entry)) = entries.get_mut(idx) else {
            return Err((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")));
        };
        // A mirrored space is another computer's: sharing it onward under the
        // same `sharedId` would let this copy overwrite the original.
        if let Some(source) = entry.get("mirroredFrom").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            return Err((ERROR_MIRRORED_WORKSPACE, format!("this space is mirrored from {source} and can only be shared from there")));
        }
        // Each computer has a Mod Space of its own, rooted where its mods are
        // built: a copy of another's would clash with it, so it is never shared.
        if crate::mod_space::is_mod_space(entry) {
            return Err((ERROR_BAD_REQUEST, "the Mod Space stays on its own computer and is never shared".into()));
        }
        // Threads with no project are this computer's own, as a chat app's are.
        if crate::threads_home::is_home(entry) {
            return Err((ERROR_BAD_REQUEST, "threads with no project stay on their own computer and are never shared".into()));
        }

        let mut changed = false;
        let shared_id = match entry.get("sharedId").and_then(Value::as_str).filter(|s| !s.is_empty()) {
            Some(existing) => existing.to_string(),
            None => {
                let id = new_shared_id();
                entry.insert("sharedId".into(), id.clone().into());
                changed = true;
                id
            }
        };
        let name = entry.get("name").and_then(Value::as_str).unwrap_or("workspace").to_string();
        let display_name = entry.get("displayName").and_then(Value::as_str).map(String::from);
        let folder_colors = entry.get("folderColors").and_then(Value::as_object).cloned();
        let folders: Vec<String> = entry
            .get("folders")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();

        Ok(((shared_id, name, display_name, folder_colors, folders), changed))
    })?;

    let mut repos = Vec::new();
    for folder in &folders {
        let path = Path::new(folder);
        if let Some((remote_name, remote_url)) = primary_remote(path) {
            let mut repo = json!({
                "name": folder_leaf(folder),
                "remoteUrl": remote_url,
            });
            if let Some(branch) = current_or_default_branch(path, &remote_name) {
                repo["defaultBranch"] = json!(branch);
            }
            repos.push(repo);
        }
    }

    let mut out = json!({
        "type": reply::WORKSPACE_SHARE_DEF,
        "workspaceDir": workspace_dir,
        "sharedId": shared_id,
        "name": name,
        "repos": repos,
    });
    if let Some(dn) = display_name {
        out["displayName"] = json!(dn);
    }
    if let Some(fc) = folder_colors {
        out["folderColors"] = Value::Object(fc);
    }
    Ok(out)
}

/// Creates or updates a mirrored workspace on this host by `sharedId` (idempotent).
/// Clones are placed under `<repos_root>/<space>/<repo>`.
pub fn mirror_workspace(data_root: &Path, repos_root: &str, req: &MirrorWorkspaceRequest) -> Result<Value, WsError> {
    if req.shared_id.trim().is_empty() {
        return Err((ERROR_BAD_REQUEST, "missing sharedId".into()));
    }
    // Another computer's Mod Space is never taken in (an older sender may
    // still offer it); taking one away that came before still goes through.
    if !req.removed && req.name.trim().eq_ignore_ascii_case(crate::mod_space::NAME) {
        return Err((ERROR_BAD_REQUEST, "the Mod Space stays on its own computer and is never shared".into()));
    }
    let space_slug = safe_segment(req.display_name.as_deref().unwrap_or(&req.name), "space");
    let default_space_root = PathBuf::from(repos_root).join(&space_slug);

    workspaces::mutate_entries(data_root, |entries| {
        let existing_idx = entries.iter().position(|e| e.get("sharedId").and_then(Value::as_str) == Some(req.shared_id.as_str()));

        // Only a space that was mirrored here is the sender's to rewrite or
        // remove. One with this `sharedId` and no `mirroredFrom` is this
        // computer's own (it shared it): its folders and name stay its own.
        if let Some(idx) = existing_idx {
            let mirrored = entries[idx].get("mirroredFrom").and_then(Value::as_str).is_some_and(|s| !s.is_empty());
            if !mirrored {
                return Err((ERROR_MIRRORED_WORKSPACE, "this space belongs to this computer and cannot be replaced by a mirror of it".into()));
            }
        }

        // Two spaces of one name each get their own folder for their clones.
        let default_space_root = {
            let held = |candidate: &Path| {
                entries.iter().any(|e| {
                    e.get("sharedId").and_then(Value::as_str) != Some(req.shared_id.as_str())
                        && e.get("root").and_then(Value::as_str).is_some_and(|r| threads::same_path(r, &candidate.to_string_lossy()))
                })
            };
            if held(&default_space_root) {
                (2..).map(|n| PathBuf::from(repos_root).join(format!("{space_slug}-{n}"))).find(|p| !held(p)).unwrap_or(default_space_root.clone())
            } else {
                default_space_root.clone()
            }
        };

        if req.removed {
            if let Some(idx) = existing_idx {
                let ws_dir = entries[idx]
                    .as_object()
                    .and_then(|o| workspaces::workspace_dir_of(data_root, o))
                    .map(|p| p.to_string_lossy().into_owned())
                    .unwrap_or_default();
                let root = entries[idx].get("root").and_then(Value::as_str).unwrap_or_default().to_string();
                entries.remove(idx);
                return Ok((
                    json!({
                        "type": reply::WORKSPACE_MIRRORED,
                        "workspaceDir": ws_dir,
                        "sharedId": req.shared_id,
                        "name": req.name,
                        "root": root,
                        "mirroredFrom": req.source_name,
                        "repos": [],
                    }),
                    true,
                ));
            }
            return Ok((
                json!({
                    "type": reply::WORKSPACE_MIRRORED,
                    "workspaceDir": "",
                    "sharedId": req.shared_id,
                    "name": req.name,
                    "root": default_space_root.to_string_lossy(),
                    "mirroredFrom": req.source_name,
                    "repos": [],
                }),
                false,
            ));
        }

        // Preserve the existing host root if already mirrored, so renaming the
        // space does not orphan or move existing clones on disk.
        let space_root = existing_idx
            .and_then(|i| entries[i].get("root").and_then(Value::as_str))
            .filter(|r| !r.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_space_root.clone());

        fs::create_dir_all(&space_root).map_err(|e| (ERROR_BAD_REQUEST, format!("could not create {}: {e}", space_root.display())))?;

        let prev_remotes: Map<String, Value> =
            existing_idx.and_then(|i| entries[i].get("remotes").and_then(Value::as_object)).cloned().unwrap_or_default();

        let mut next_remotes = Map::new();
        let mut active_folders: Vec<String> = Vec::new();
        let mut repo_states: Vec<Value> = Vec::new();
        let mut seen_norm = HashSet::new();
        // Every path a repo of this space has, kept or orphaned: none is given to another repo.
        let mut claimed: Vec<(String, String)> = prev_remotes
            .iter()
            .filter_map(|(norm, meta)| Some((meta.get("path")?.as_str().filter(|p| !p.is_empty())?.to_string(), norm.clone())))
            .collect();

        for repo in &req.repos {
            let norm = normalize_remote_url(&repo.remote_url);
            if !seen_norm.insert(norm.clone()) {
                continue;
            }
            // The path it had, unless another repo's clone is there (two
            // repos of one folder name once shared a path).
            let repo_path = prev_remotes
                .get(&norm)
                .and_then(|v| v.get("path"))
                .and_then(Value::as_str)
                .filter(|p| !p.is_empty())
                .map(PathBuf::from)
                .filter(|p| path_free_for(p, &norm))
                .unwrap_or_else(|| allocate_repo_path(&space_root, &repo.name, &norm, &claimed));

            let path_str = repo_path.to_string_lossy().into_owned();
            claimed.retain(|(_, by)| by != &norm);
            claimed.push((path_str.clone(), norm.clone()));
            let cloned = repo_path.join(".git").exists() && clone_is_of(&repo_path, &norm);
            if cloned {
                active_folders.push(path_str.clone());
            }

            let mut meta = json!({
                "name": repo.name,
                "remoteUrl": repo.remote_url,
                "normalizedUrl": norm,
                "path": path_str,
            });
            if let Some(branch) = &repo.default_branch {
                meta["defaultBranch"] = json!(branch);
            }
            next_remotes.insert(norm.clone(), meta);

            repo_states.push(json!({
                "name": repo.name,
                "remoteUrl": repo.remote_url,
                "normalizedUrl": norm,
                "path": path_str,
                "cloned": cloned,
                "orphaned": false,
            }));
        }

        // Folders of this computer's own linked to the mirror (`linkHostFolder`)
        // are not the sender's: they stay linked while they are still on disk.
        let host_folders = existing_idx.map(|i| kept_host_folders(&entries[i])).unwrap_or_default();
        for folder in &host_folders {
            if !active_folders.iter().any(|f| crate::worktrees::normalize_folder(f) == crate::worktrees::normalize_folder(folder)) {
                active_folders.push(folder.clone());
            }
        }

        // Repos that were previously mirrored in this space but are no longer
        // in the source definition are marked orphaned — never deleted!
        let mut orphaned_paths: Vec<String> = existing_idx
            .and_then(|i| entries[i].get("orphanedRepos").and_then(Value::as_array))
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        // Un-orphan if a repo was re-added.
        let active_path_set: HashSet<String> = repo_states.iter().filter_map(|r| r.get("path").and_then(Value::as_str).map(String::from)).collect();
        orphaned_paths.retain(|p| !active_path_set.contains(p));

        for (old_norm, old_val) in &prev_remotes {
            if !seen_norm.contains(old_norm) {
                let path_str = old_val.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
                let name = old_val.get("name").and_then(Value::as_str).unwrap_or("repo").to_string();
                let remote_url = old_val.get("remoteUrl").and_then(Value::as_str).unwrap_or_default().to_string();
                let cloned = Path::new(&path_str).join(".git").exists();
                if !path_str.is_empty() && !orphaned_paths.contains(&path_str) {
                    orphaned_paths.push(path_str.clone());
                }
                repo_states.push(json!({
                    "name": name,
                    "remoteUrl": remote_url,
                    "normalizedUrl": old_norm,
                    "path": path_str,
                    "cloned": cloned,
                    "orphaned": true,
                }));
            }
        }

        let space_root_str = space_root.to_string_lossy().into_owned();
        let workspace_dir = if let Some(idx) = existing_idx {
            let Some(Value::Object(entry)) = entries.get_mut(idx) else {
                return Err((ERROR_UNKNOWN_WORKSPACE, "corrupt workspace entry".into()));
            };
            entry.insert("name".into(), req.name.clone().into());
            match req.display_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(dn) => {
                    entry.insert("displayName".into(), dn.into());
                }
                None => {
                    entry.shift_remove("displayName");
                }
            }
            if let Some(fc) = &req.folder_colors {
                entry.insert("folderColors".into(), Value::Object(fc.clone()));
            }
            entry.insert("folders".into(), json!(active_folders));
            if host_folders.is_empty() {
                entry.shift_remove("hostFolders");
            } else {
                entry.insert("hostFolders".into(), json!(host_folders));
            }
            entry.insert("root".into(), space_root_str.clone().into());
            entry.insert("remotes".into(), Value::Object(next_remotes));
            entry.insert("sharedId".into(), req.shared_id.clone().into());
            entry.insert("mirroredFrom".into(), req.source_name.clone().into());
            if req.hidden {
                entry.insert("hiddenOnHost".into(), true.into());
            } else {
                entry.shift_remove("hiddenOnHost");
            }
            if orphaned_paths.is_empty() {
                entry.shift_remove("orphanedRepos");
            } else {
                entry.insert("orphanedRepos".into(), json!(orphaned_paths));
            }
            let dir = workspaces::workspace_dir_of(data_root, entry).ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, "workspace has no dir".into()))?;
            let label = req.display_name.as_deref().unwrap_or(&req.name);
            workspaces::write_manifest(&dir, label, &active_folders, Some(&space_root_str));
            dir.to_string_lossy().into_owned()
        } else {
            let dir_name = workspaces::allocate_dir_name(entries, &active_folders, Some(&space_root_str));
            let dir = threads::workspaces_data_root(data_root).join(&dir_name);
            fs::create_dir_all(&dir).map_err(|e| (ERROR_BAD_REQUEST, format!("{}: {e}", dir.display())))?;
            let mut entry = Map::new();
            entry.insert("name".into(), req.name.clone().into());
            entry.insert("folders".into(), json!(active_folders));
            entry.insert("lastOpened".into(), iso8601_now().into());
            entry.insert("root".into(), space_root_str.clone().into());
            entry.insert("boardDirName".into(), dir_name.into());
            if let Some(dn) = req.display_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                entry.insert("displayName".into(), dn.into());
            }
            if let Some(fc) = &req.folder_colors {
                entry.insert("folderColors".into(), Value::Object(fc.clone()));
            }
            entry.insert("remotes".into(), Value::Object(next_remotes));
            entry.insert("sharedId".into(), req.shared_id.clone().into());
            entry.insert("mirroredFrom".into(), req.source_name.clone().into());
            if req.hidden {
                entry.insert("hiddenOnHost".into(), true.into());
            }
            let label = req.display_name.as_deref().unwrap_or(&req.name);
            workspaces::write_manifest(&dir, label, &active_folders, Some(&space_root_str));
            entries.insert(0, Value::Object(entry));
            dir.to_string_lossy().into_owned()
        };

        Ok((
            json!({
                "type": reply::WORKSPACE_MIRRORED,
                "workspaceDir": workspace_dir,
                "sharedId": req.shared_id,
                "name": req.name,
                "root": space_root_str,
                "mirroredFrom": req.source_name,
                "repos": repo_states,
                "hostFolders": host_folders,
            }),
            true,
        ))
    })
}

/// The folders of this computer's own linked to the mirrored space [entry]
/// (`hostFolders`), those still a git checkout on disk.
fn kept_host_folders(entry: &Value) -> Vec<String> {
    entry
        .get("hostFolders")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).filter(|f| Path::new(f).join(".git").exists()).map(String::from).collect())
        .unwrap_or_default()
}

/// Links [folder], a git checkout of this computer's own, to the space
/// mirrored here at [workspace_dir] (`linkHostFolder`), so a thread there can
/// work in a repo the space's source computer does not have. Kept as the
/// mirror's `hostFolders`, which a later `mirrorWorkspace` leaves linked; a
/// space of this computer's own is edited as any other, and is refused.
pub fn link_host_folder(data_root: &Path, workspace_dir: &str, folder: &str) -> Result<Value, WsError> {
    let path = Path::new(folder);
    if !path.is_absolute() || !path.join(".git").exists() {
        return Err((ERROR_BAD_REQUEST, format!("{folder} is not a git checkout on this computer")));
    }
    let folder = folder.trim_end_matches(['/', '\\']).to_string();
    let want = crate::worktrees::normalize_folder(&folder);
    let (dir, label, folders, root, changed) = workspaces::mutate_entries(data_root, |entries| {
        let at = entries
            .iter()
            .position(|e| {
                e.as_object()
                    .and_then(|o| workspaces::workspace_dir_of(data_root, o))
                    .is_some_and(|d| threads::same_path(&d.to_string_lossy(), workspace_dir))
            })
            .ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))?;
        let Some(Value::Object(entry)) = entries.get_mut(at) else {
            return Err((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")));
        };
        if !entry.get("mirroredFrom").and_then(Value::as_str).is_some_and(|s| !s.is_empty()) {
            return Err((ERROR_BAD_REQUEST, "only a space mirrored from another computer links a folder this way".into()));
        }
        let mut folders: Vec<String> = entry
            .get("folders")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        let mut host_folders = kept_host_folders(&Value::Object(entry.clone()));
        let mut changed = false;
        if !folders.iter().any(|f| crate::worktrees::normalize_folder(f) == want) {
            folders.push(folder.clone());
            entry.insert("folders".into(), json!(folders));
            changed = true;
        }
        if !host_folders.iter().any(|f| crate::worktrees::normalize_folder(f) == want) {
            host_folders.push(folder.clone());
            entry.insert("hostFolders".into(), json!(host_folders));
            changed = true;
        }
        let dir = workspaces::workspace_dir_of(data_root, entry).ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, "workspace has no dir".into()))?;
        let label = entry.get("displayName").or_else(|| entry.get("name")).and_then(Value::as_str).unwrap_or("workspace").to_string();
        let root = entry.get("root").and_then(Value::as_str).map(String::from);
        Ok(((dir, label, folders, root, changed), changed))
    })?;
    if changed {
        workspaces::write_manifest(&dir, &label, &folders, root.as_deref());
    }
    Ok(json!({
        "type": reply::HOST_FOLDER_LINKED,
        "workspaceDir": dir.to_string_lossy(),
        "folder": folder,
        "folders": folders,
    }))
}

/// Clones any missing repos (reusing `workspace_folders::clone_with_progress`)
/// and fetches existing clones for a mirrored workspace on this host.
pub fn prepare_mirrored_repos(
    data_root: &Path,
    workspace_dir: &str,
    repo_urls_filter: Option<&[String]>,
    mut emit: impl FnMut(CloneProgressEvent),
) -> Result<Value, WsError> {
    let filter_norms: Option<HashSet<String>> =
        repo_urls_filter.filter(|list| !list.is_empty()).map(|list| list.iter().map(|u| normalize_remote_url(u)).collect());

    // Snapshot remotes from the workspace entry.
    let (space_root, targets) = workspaces::mutate_entries(data_root, |entries| {
        let entry = entries
            .iter()
            .filter_map(Value::as_object)
            .find(|o| workspaces::workspace_dir_of(data_root, o).is_some_and(|d| threads::same_path(&d.to_string_lossy(), workspace_dir)))
            .ok_or_else(|| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {workspace_dir}")))?;

        let root = entry.get("root").and_then(Value::as_str).unwrap_or_default().to_string();
        let remotes = entry.get("remotes").and_then(Value::as_object).cloned().unwrap_or_default();
        let mut list = Vec::new();
        for (norm, meta) in remotes {
            if let Some(allowed) = &filter_norms {
                if !allowed.contains(&norm) {
                    continue;
                }
            }
            let name = meta.get("name").and_then(Value::as_str).unwrap_or("repo").to_string();
            let remote_url = meta.get("remoteUrl").and_then(Value::as_str).unwrap_or_default().to_string();
            let path = meta.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
            if !remote_url.is_empty() && !path.is_empty() {
                list.push((norm, name, remote_url, path));
            }
        }
        Ok(((root, list), false))
    })?;

    if !space_root.is_empty() {
        fs::create_dir_all(&space_root).map_err(|e| (ERROR_BAD_REQUEST, format!("could not create {space_root}: {e}")))?;
    }

    let mut prepared_paths = Vec::new();
    let mut states = Vec::new();
    // The first repo that could not be prepared ends the run, but the ones
    // before it are still linked into the space below.
    let mut failure: Option<WsError> = None;

    for (norm, name, remote_url, path_str) in targets {
        let target_path = PathBuf::from(&path_str);
        let mut fail = |why: WsError, emit: &mut dyn FnMut(CloneProgressEvent)| {
            emit(CloneProgressEvent {
                workspace_dir: workspace_dir.to_string(),
                repo: name.clone(),
                remote_url: remote_url.clone(),
                phase: "error",
                percent: None,
                message: Some(why.1.clone()),
                path: Some(path_str.clone()),
            });
            failure = Some(why);
        };
        if target_path.join(".git").exists() {
            // Never fetch, or start a thread in, a clone of some other repo.
            if !clone_is_of(&target_path, &norm) {
                fail((ERROR_BAD_REQUEST, format!("{path_str} holds a clone of a different repository than {remote_url}")), &mut emit);
                break;
            }
            emit(CloneProgressEvent {
                workspace_dir: workspace_dir.to_string(),
                repo: name.clone(),
                remote_url: remote_url.clone(),
                phase: "fetching",
                percent: Some(0),
                message: None,
                path: Some(path_str.clone()),
            });
            let run = Command::new("git")
                .args(["fetch", "--prune"])
                .current_dir(&target_path)
                .env("GIT_TERMINAL_PROMPT", "0")
                .stdin(Stdio::null())
                .output();
            let fetched = match run {
                Ok(out) if out.status.success() => Ok(()),
                Ok(out) => {
                    let err_msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    Err(if err_msg.is_empty() { format!("git fetch failed for {name}") } else { err_msg })
                }
                Err(e) => Err(format!("git fetch failed for {name}: {e}")),
            };
            if let Err(msg) = fetched {
                fail((ERROR_BAD_REQUEST, msg), &mut emit);
                break;
            }
            emit(CloneProgressEvent {
                workspace_dir: workspace_dir.to_string(),
                repo: name.clone(),
                remote_url: remote_url.clone(),
                phase: "done",
                percent: Some(100),
                message: None,
                path: Some(path_str.clone()),
            });
            prepared_paths.push(path_str.clone());
            states.push(json!({
                "name": name,
                "remoteUrl": remote_url,
                "normalizedUrl": norm,
                "path": path_str,
                "cloned": true,
                "orphaned": false,
            }));
        } else {
            let Some(parent) = target_path.parent() else {
                fail((ERROR_BAD_REQUEST, format!("invalid clone path {path_str}")), &mut emit);
                break;
            };
            if let Err(e) = fs::create_dir_all(parent) {
                fail((ERROR_BAD_REQUEST, format!("could not create {}: {e}", parent.display())), &mut emit);
                break;
            }
            let target_name = target_path.file_name().and_then(|n| n.to_str()).unwrap_or(&name);

            emit(CloneProgressEvent {
                workspace_dir: workspace_dir.to_string(),
                repo: name.clone(),
                remote_url: remote_url.clone(),
                phase: "cloning",
                percent: Some(0),
                message: None,
                path: Some(path_str.clone()),
            });

            let place = Place::Root(parent.to_string_lossy().into_owned());
            let ws_dir_owned = workspace_dir.to_string();
            let repo_name_owned = name.clone();
            let remote_url_owned = remote_url.clone();
            let path_owned = path_str.clone();

            let cloned =
                workspace_folders::clone_with_progress(data_root, &place, &remote_url, Some(target_name), &CloneOptions::default(), true, |pct| {
                    emit(CloneProgressEvent {
                        workspace_dir: ws_dir_owned.clone(),
                        repo: repo_name_owned.clone(),
                        remote_url: remote_url_owned.clone(),
                        phase: "cloning",
                        percent: Some(pct),
                        message: None,
                        path: Some(path_owned.clone()),
                    });
                });

            match cloned {
                Ok(_) => {
                    emit(CloneProgressEvent {
                        workspace_dir: workspace_dir.to_string(),
                        repo: name.clone(),
                        remote_url: remote_url.clone(),
                        phase: "done",
                        percent: Some(100),
                        message: None,
                        path: Some(path_str.clone()),
                    });
                    prepared_paths.push(path_str.clone());
                    states.push(json!({
                        "name": name,
                        "remoteUrl": remote_url,
                        "normalizedUrl": norm,
                        "path": path_str,
                        "cloned": true,
                        "orphaned": false,
                    }));
                }
                Err(why) => {
                    fail(why, &mut emit);
                    break;
                }
            }
        }
    }

    // Update the workspace's folders list so newly cloned repos are linked.
    if !prepared_paths.is_empty() {
        let _ = workspaces::mutate_entries(data_root, |entries| {
            let Some(entry) = entries
                .iter_mut()
                .filter_map(Value::as_object_mut)
                .find(|o| workspaces::workspace_dir_of(data_root, o).is_some_and(|d| threads::same_path(&d.to_string_lossy(), workspace_dir)))
            else {
                return Ok(((), false));
            };
            let mut folders: Vec<String> = entry
                .get("folders")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
                .unwrap_or_default();
            let mut changed = false;
            for p in &prepared_paths {
                if !folders.iter().any(|existing| threads::same_path(existing, p)) {
                    folders.push(p.clone());
                    changed = true;
                }
            }
            if changed {
                entry.insert("folders".into(), json!(folders));
                if let Some(dir) = workspaces::workspace_dir_of(data_root, entry) {
                    let label = entry.get("displayName").or_else(|| entry.get("name")).and_then(Value::as_str).unwrap_or("workspace");
                    workspaces::write_manifest(&dir, label, &folders, entry.get("root").and_then(Value::as_str));
                }
            }
            Ok(((), changed))
        });
    }

    if let Some(why) = failure {
        return Err(why);
    }

    Ok(json!({
        "type": reply::MIRRORED_REPOS_PREPARED,
        "workspaceDir": workspace_dir,
        "repos": states,
    }))
}

/// Pre-flight check on the local machine before starting a thread on a remote
/// environment: ensures every selected repo has a remote and the chosen base
/// branch exists on that remote without local-only commits.
pub fn preflight_remote_thread(folders: &[String], base_branch: Option<&str>) -> Value {
    let mut results = Vec::new();
    let mut all_ok = true;

    for folder in folders {
        let path = Path::new(folder);
        let name = folder_leaf(folder);
        let Some((remote_name, remote_url)) = primary_remote(path) else {
            all_ok = false;
            results.push(json!({
                "name": name,
                "folder": folder,
                "status": "no_remote",
                "message": format!("{name} has no git remote configured"),
            }));
            continue;
        };

        let normalized_url = normalize_remote_url(&remote_url);
        let branch = base_branch
            .map(str::trim)
            .filter(|b| !b.is_empty())
            .map(String::from)
            .or_else(|| current_or_default_branch(path, &remote_name))
            .unwrap_or_else(|| "main".into());

        let remote_ref = format!("refs/remotes/{remote_name}/{branch}");
        let has_remote_ref = git_output(path, &["rev-parse", "--verify", &remote_ref]).is_some();
        if !has_remote_ref {
            all_ok = false;
            results.push(json!({
                "name": name,
                "folder": folder,
                "remoteUrl": remote_url,
                "normalizedUrl": normalized_url,
                "remoteName": remote_name,
                "baseBranch": branch,
                "status": "branch_not_on_remote",
                "message": format!("Branch '{branch}' does not exist on remote '{remote_name}'"),
            }));
            continue;
        }

        let local_ref = format!("refs/heads/{branch}");
        let has_local_ref = git_output(path, &["rev-parse", "--verify", &local_ref]).is_some();
        if has_local_ref {
            let range = format!("{remote_ref}..{local_ref}");
            let ahead: i64 = git_output(path, &["rev-list", "--count", &range]).and_then(|s| s.parse().ok()).unwrap_or(0);
            if ahead > 0 {
                all_ok = false;
                results.push(json!({
                    "name": name,
                    "folder": folder,
                    "remoteUrl": remote_url,
                    "normalizedUrl": normalized_url,
                    "remoteName": remote_name,
                    "baseBranch": branch,
                    "status": "unpushed_commits",
                    "aheadCount": ahead,
                    "message": format!("Branch '{branch}' has {ahead} local commit(s) not pushed to '{remote_name}'"),
                }));
                continue;
            }
        }

        results.push(json!({
            "name": name,
            "folder": folder,
            "remoteUrl": remote_url,
            "normalizedUrl": normalized_url,
            "remoteName": remote_name,
            "baseBranch": branch,
            "status": "ok",
        }));
    }

    json!({
        "type": reply::REMOTE_THREAD_PREFLIGHT,
        "ok": all_ok,
        "repos": results,
    })
}
