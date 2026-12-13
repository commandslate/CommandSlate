// What `create_project` does on a scratch root: the folder made in the workspace root, a git repo, linked in
// `workspaces.json`, and on the thread when asked, in place while it has no
// commits and in a worktree once it has.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use cs_engine::repo_requests::{create_project, pending, project_folder_name, resolve};
use serde_json::{json, Value};

const THREAD: &str = "t-5a1e0c3d9b7f2e41";

fn git(dir: &Path, args: &[&str]) -> String {
    let out = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main"])
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git runs");
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn committed(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    fs::write(dir.join("README"), "hi\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", "first"]);
}

struct Scratch {
    root: PathBuf,
    data: PathBuf,
    workspace: PathBuf,
    code: PathBuf,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A data root with one workspace whose root is `code/`, linking `code/api`
/// (committed), and one thread in [mode] on [folders].
fn scratch(name: &str, mode: &str, folders: &[&str]) -> Scratch {
    let root = std::env::temp_dir().join(format!("cs-engine-newproject-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let data = root.join("data");
    let workspace = data.join("workspaces").join("demo-1");
    let code = root.join("code");
    fs::create_dir_all(&workspace).unwrap();
    committed(&code.join("api"));
    let api = code.join("api").to_string_lossy().into_owned();
    seed_workspaces(&data, json!([{"name": "demo", "boardDirName": "demo-1", "root": code.to_string_lossy(), "folders": [api]}]));
    fs::write(data.join("settings.json"), json!({"worktreesRoot": root.join("wt").to_string_lossy()}).to_string()).unwrap();
    let folders: Vec<String> = folders.iter().map(|f| code.join(f).to_string_lossy().into_owned()).collect();
    let mut thread = json!({"id": THREAD, "title": "Make the site", "dir": THREAD, "origin": "created", "mode": mode});
    if !folders.is_empty() {
        thread["folders"] = json!(folders);
    }
    seed_threads(&workspace, json!([thread]));
    Scratch { root, data, workspace, code }
}

/// Stores a workspace list and a workspace's thread list, where the engine reads them.
fn seed_workspaces(data: &Path, entries: Value) {
    let entries = entries.as_array().cloned().unwrap();
    cs_engine::db::write(data, |tx| {
        let folder = |e: &serde_json::Map<String, Value>| e.get("boardDirName").and_then(Value::as_str).map(str::to_string);
        cs_engine::db::put_workspaces(tx, &entries, folder).map_err(|e| e.to_string())
    })
    .unwrap();
}

fn seed_threads(workspace: &Path, records: Value) {
    let records = records.as_array().cloned().unwrap();
    let (data, key) = cs_engine::db::place_of(workspace);
    cs_engine::db::write(&data, |tx| cs_engine::db::put_threads(tx, &key, &records).map_err(|e| e.to_string())).unwrap();
}

fn make(s: &Scratch, name: &str, add: bool) -> (cs_engine::repo_requests::Outcome, Option<String>) {
    create_project(&s.data, &s.workspace.to_string_lossy(), THREAD, name, add, true)
}

fn linked(s: &Scratch) -> Vec<String> {
    let listed = cs_engine::threads::workspaces(&s.data).unwrap();
    listed[0]["folders"].as_array().unwrap().iter().map(|f| f.as_str().unwrap().to_string()).collect()
}

fn record(s: &Scratch) -> Value {
    cs_engine::threads::read_threads(&s.workspace).unwrap()[0].clone()
}

fn is_repo(dir: &Path) -> bool {
    git(dir, &["rev-parse", "--show-toplevel"]) == fs::canonicalize(dir).unwrap().to_string_lossy()
}

#[test]
fn a_name_becomes_a_folder_in_the_house_style() {
    assert_eq!(project_folder_name("My Café App!"), "my-cafe-app");
    assert_eq!(project_folder_name("--Straße__Œuvre--"), "strasse-oeuvre");
    assert_eq!(project_folder_name("landing-page"), "landing-page");
    assert_eq!(project_folder_name("!!!"), "");
}

#[test]
fn create_and_add_makes_links_inits_and_works_in_place() {
    let s = scratch("add", "chat_only", &[]);
    let (outcome, line) = make(&s, "Landing Page", true);
    let path = s.code.join("landing-page");
    let spelled = path.to_string_lossy().into_owned();
    assert_eq!(outcome.status, "added", "{:?}", outcome.detail);
    assert_eq!(outcome.repo, spelled);
    assert!(path.is_dir());
    assert!(is_repo(&path), "git init ran");
    assert_eq!(linked(&s), [s.code.join("api").to_string_lossy().into_owned(), spelled.clone()]);
    // Linked before it was added, so the add itself links nothing.
    assert!(!outcome.newly_linked);
    assert!(outcome.branch.is_empty() && outcome.worktree_path.is_empty());
    // The notice names the thread's branch.
    assert_eq!(outcome.notice_branch, "feature/make-the-site");
    let branch = git(&path, &["symbolic-ref", "--short", "HEAD"]);
    assert_eq!(
        outcome.detail.as_deref(),
        Some(
            format!(
                "It has files but no commits yet, so it has no worktree and no new branch: work in the folder \
                 itself, at {spelled}, on its current branch {branch}; its first commit is part of the work."
            )
            .as_str()
        )
    );
    assert!(outcome.relaunch);
    assert_eq!(line.as_deref(), Some(format!("landing-page is now on this thread at {spelled}, continue.").as_str()));

    let thread = record(&s);
    let key = spelled.to_lowercase();
    assert_eq!(thread["folders"], json!([key]));
    assert_eq!(thread["repoRoles"], json!({key.clone(): "checkout"}));
    assert!(thread.get("worktrees").is_none());
}

#[test]
fn create_only_links_and_inits_but_leaves_the_thread() {
    let s = scratch("only", "chat_only", &[]);
    let (outcome, line) = make(&s, "notes", false);
    let path = s.code.join("notes");
    assert_eq!(outcome.status, "created");
    assert_eq!(outcome.repo, path.to_string_lossy());
    assert!(outcome.newly_linked);
    assert!(outcome.detail.is_none());
    assert!(!outcome.relaunch && line.is_none());
    assert!(is_repo(&path));
    assert!(linked(&s).contains(&path.to_string_lossy().into_owned()));
    assert!(record(&s).get("folders").is_none());
}

#[test]
fn an_existing_folder_with_history_is_taken_as_it_is_and_gets_a_worktree() {
    let s = scratch("existing", "chat_only", &[]);
    let path = s.code.join("site");
    committed(&path);
    let head = git(&path, &["rev-parse", "HEAD"]);
    let (outcome, line) = make(&s, "site", true);
    assert_eq!(outcome.status, "added", "{:?}", outcome.detail);
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), head, "nothing in it changed");
    assert_eq!(outcome.branch, "thread/t-5a1e0c3d9b7f2e41");
    assert_eq!(outcome.notice_branch, outcome.branch);
    let cut = Path::new(&outcome.worktree_path);
    assert!(cut.starts_with(s.root.join("wt")) && cut.is_dir(), "{}", outcome.worktree_path);
    assert_eq!(git(cut, &["rev-parse", "--abbrev-ref", "HEAD"]), "thread/t-5a1e0c3d9b7f2e41");
    assert!(outcome.detail.is_none());
    let at = format!("{} on branch thread/t-5a1e0c3d9b7f2e41", outcome.worktree_path);
    assert_eq!(line.as_deref(), Some(format!("site is now on this thread at {at}, continue.").as_str()));
    let thread = record(&s);
    assert_eq!(thread["worktrees"][0]["path"], outcome.worktree_path.as_str());
    assert!(thread.get("repoRoles").is_none());
}

#[test]
fn a_folder_inside_a_repo_that_tracks_none_of_it_becomes_its_own() {
    let s = scratch("nested", "chat_only", &[]);
    committed(&s.code);
    let (outcome, _) = make(&s, "tools", true);
    assert_eq!(outcome.status, "added", "{:?}", outcome.detail);
    assert!(is_repo(&s.code.join("tools")));
}

#[test]
fn a_name_that_cannot_be_a_folder_fails_and_makes_nothing() {
    let s = scratch("names", "chat_only", &[]);
    let (outcome, _) = make(&s, "  !!!  ", true);
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.repo, "!!!");
    assert_eq!(outcome.detail.as_deref(), Some("Enter a folder name."));
    assert!(!outcome.failed_to_add);
    let (outcome, _) = make(&s, "CON", true);
    assert_eq!(outcome.detail.as_deref(), Some("\"con\" is a reserved name on Windows - pick another."));
    assert!(!s.code.join("con").exists());
    assert_eq!(linked(&s).len(), 1);
}

#[cfg(unix)]
#[test]
fn a_root_that_cannot_be_written_fails_as_dart_reports_it() {
    use std::os::unix::fs::PermissionsExt;
    // Root writes through a read-only folder, so the refusal cannot happen.
    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let s = scratch("readonly", "chat_only", &[]);
    fs::set_permissions(&s.code, fs::Permissions::from_mode(0o555)).unwrap();
    let (outcome, _) = make(&s, "web", true);
    fs::set_permissions(&s.code, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(outcome.status, "failed");
    assert_eq!(outcome.repo, "web");
    assert!(!outcome.failed_to_add);
    let target = s.code.join("web");
    assert_eq!(
        outcome.detail.as_deref(),
        Some(format!("PathAccessException: Creation failed, path = '{}' (OS Error: Permission denied, errno = 13)", target.display()).as_str())
    );
    assert_eq!(linked(&s).len(), 1);
}

#[test]
fn the_request_carries_its_project_and_takes_its_result() {
    let s = scratch("pane", "chat_only", &[]);
    let pane = s.workspace.join("threads").join(THREAD).join("panes").join(THREAD);
    fs::create_dir_all(&pane).unwrap();
    let asked = json!({
        "requestId": "arq-9",
        "repo": "landing-page",
        "linked": false,
        "query": "landing-page",
        "reason": "A new site",
        "candidates": [],
        "newProject": true,
        "addToThread": false,
        "timeoutSeconds": 600,
        "requestedAtIso": cs_engine::threads::dart_local_now(),
    });
    fs::write(pane.join("repo_request.json"), format!("<!-- cs-seq: 1 -->\n{asked}")).unwrap();
    let now = cs_engine::questions::now_ms();
    let request = pending(&pane, now).expect("waiting");
    assert!(request.new_project && !request.add_to_thread);
    let wire = request.wire();
    assert_eq!(wire["newProject"], true);
    assert_eq!(wire["addToThread"], false);

    let (outcome, _) = make(&s, &request.repo, request.add_to_thread);
    resolve(&pane, &request.id, &outcome, now).unwrap();
    assert!(pending(&pane, now).is_none());
    let raw = fs::read_to_string(pane.join("repo_request_result.json")).unwrap();
    let result: Value = serde_json::from_str(raw.lines().skip(1).collect::<String>().as_str()).unwrap();
    assert_eq!(result["status"], "created");
    assert_eq!(result["newlyLinked"], true);
    assert_eq!(result["next"], "none");
}

/// The folders of the space listed as [name].
fn folders_of_space(s: &Scratch, name: &str) -> Vec<String> {
    let listed = cs_engine::threads::workspaces(&s.data).unwrap();
    let space = listed.iter().find(|w| w["name"] == name).unwrap_or_else(|| panic!("no space {name}: {listed:?}"));
    space["folders"].as_array().unwrap().iter().map(|f| f.as_str().unwrap().to_string()).collect()
}

#[test]
fn a_mod_is_made_in_the_mod_space_not_the_asking_space() {
    let s = scratch("mod", "chat_only", &[]);
    let mods = s.root.join("Workspaces").join(cs_engine::mod_space::NAME);
    cs_engine::mod_space::ensure_at(&s.data, &mods).unwrap();
    let pane = s.workspace.join("threads").join(THREAD).join("panes").join(THREAD);
    fs::create_dir_all(&pane).unwrap();
    let asked = json!({
        "requestId": "arq-3",
        "repo": "pipelines-plugin",
        "linked": false,
        "reason": "A deck widget for pipelines",
        "candidates": [],
        "newProject": true,
        "mod": true,
        "timeoutSeconds": 600,
        "requestedAtIso": cs_engine::threads::dart_local_now(),
    });
    fs::write(pane.join("repo_request.json"), format!("<!-- cs-seq: 1 -->\n{asked}")).unwrap();
    let request = pending(&pane, cs_engine::questions::now_ms()).expect("waiting");
    assert!(request.is_mod);
    assert_eq!(request.wire()["mod"], true);
    let path = mods.join("pipelines-plugin");
    assert_eq!(cs_engine::repo_requests::requested_project_path(&s.data, &s.workspace, &request), Some(path.clone()));

    let (outcome, _) = cs_engine::repo_requests::create_mod_project(&s.data, &s.workspace.to_string_lossy(), THREAD, &request.repo, true, true);
    assert_eq!(outcome.status, "added", "{:?}", outcome.detail);
    let spelled = path.to_string_lossy().into_owned();
    assert_eq!(outcome.repo, spelled);
    assert!(is_repo(&path));
    assert!(!s.code.join("pipelines-plugin").exists(), "nothing is made in the asking space's root");
    // Listed in the Mod Space, and in the asking space so its thread can work in it.
    assert_eq!(folders_of_space(&s, cs_engine::mod_space::NAME), std::slice::from_ref(&spelled));
    assert!(folders_of_space(&s, "demo").contains(&spelled));
    assert_eq!(record(&s)["folders"], json!([spelled.to_lowercase()]));
}

#[test]
fn a_mod_makes_the_mod_space_when_there_is_none() {
    let s = scratch("mod-first", "chat_only", &[]);
    fs::write(
        s.data.join("settings.json"),
        json!({"worktreesRoot": s.root.join("wt").to_string_lossy(), "workspacesRoot": s.root.join("Workspaces").to_string_lossy()}).to_string(),
    )
    .unwrap();
    assert!(cs_engine::mod_space::find(&s.data).is_none());
    let (outcome, _) = cs_engine::repo_requests::create_mod_project(&s.data, &s.workspace.to_string_lossy(), THREAD, "theme-mod", false, false);
    assert_eq!(outcome.status, "created", "{:?}", outcome.detail);
    let space = cs_engine::mod_space::find(&s.data).expect("the Mod Space was made");
    assert!(Path::new(&outcome.repo).starts_with(&space.root));
    assert!(!space.workspace_dir.join("icon.svg").exists(), "no icon file: the app draws the Mod Space's wrench");
}
