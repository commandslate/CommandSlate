// `addRepoToThread` on real repos in a scratch data root: the worktree is cut
// as the app cuts it, filed on the record, and a refusal leaves the thread as
// it was.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use cs_engine::worktrees::{
    add_picked_folder_to_thread, add_repo_to_thread, add_repo_to_thread_as, catch_up, name_thread_branch, remove_repo_from_thread, MARKER_FILE,
};
use serde_json::{json, Value};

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

struct Scratch {
    root: PathBuf,
    workspace: PathBuf,
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A data root with one workspace listing [repos] (each made with a commit
/// unless its name starts with `empty`) and one thread.
fn scratch(name: &str, repos: &[&str], thread: Value) -> Scratch {
    let root = std::env::temp_dir().join(format!("cs-engine-addrepo-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    let data = root.join("data");
    let workspace = data.join("workspaces").join("demo-1");
    fs::create_dir_all(&workspace).unwrap();
    let mut folders = Vec::new();
    for repo in repos {
        let dir = root.join("src").join(repo);
        fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        if !repo.starts_with("empty") {
            fs::write(dir.join("README"), "hi\n").unwrap();
            git(&dir, &["add", "."]);
            git(&dir, &["commit", "-q", "-m", "first"]);
        }
        folders.push(dir.to_string_lossy().into_owned());
    }
    seed_workspaces(&data, json!([{"name": "demo", "boardDirName": "demo-1", "folders": folders}]));
    fs::write(data.join("settings.json"), json!({"worktreesRoot": root.join("wt").to_string_lossy()}).to_string()).unwrap();
    seed_threads(&workspace, json!([thread]));
    Scratch { root, workspace }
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

fn thread(title: &str) -> Value {
    json!({"id": "t-122d962f533e30e2", "title": title, "dir": "t-122d962f533e30e2", "origin": "created", "mode": "chat"})
}

fn add(s: &Scratch, repo: &str) -> Result<Value, (&'static str, String)> {
    let folder = s.root.join("src").join(repo);
    add_repo_to_thread(&s.root.join("data"), &s.workspace.to_string_lossy(), "t-122d962f533e30e2", &folder.to_string_lossy())
}

fn remove(s: &Scratch, repo: &str, delete: bool, live: &[String]) -> Result<Value, (&'static str, String)> {
    let folder = s.root.join("src").join(repo);
    remove_repo_from_thread(&s.root.join("data"), &s.workspace.to_string_lossy(), "t-122d962f533e30e2", &folder.to_string_lossy(), delete, live)
}

fn stored(s: &Scratch) -> Value {
    Value::Array(cs_engine::threads::read_threads(&s.workspace).unwrap())
}

#[test]
fn cuts_the_thread_branch_into_a_short_worktree_and_files_it() {
    let s = scratch("cut", &["command-slate"], thread("Ship the engine"));
    let reply = add(&s, "command-slate").expect("added");
    assert_eq!(reply["type"], "repoAdded");
    assert_eq!(reply["status"], "created");
    let w = &reply["worktree"];
    let path = w["path"].as_str().unwrap();
    assert!(path.ends_with("/wt/cs-122d962"), "{path}");
    // A working name till the thread's agent names it (`name_branch`).
    assert_eq!(w["branch"], "thread/t-122d962f533e30e2");
    assert_eq!(w["provisionalBranch"], true);
    assert_eq!(w["provenance"], "created");
    assert_eq!(w["baseBranch"], "main");
    let repo = s.root.join("src/command-slate");
    assert_eq!(w["baseCommit"].as_str().unwrap(), git(&repo, &["rev-parse", "HEAD"]));
    assert_eq!(git(Path::new(path), &["rev-parse", "--abbrev-ref", "HEAD"]), "thread/t-122d962f533e30e2");

    let marker: Value = serde_json::from_str(&fs::read_to_string(Path::new(path).join(MARKER_FILE)).unwrap()).unwrap();
    assert_eq!(marker["threadId"], "t-122d962f533e30e2");
    assert_eq!(marker["thread"], "Ship the engine");
    let exclude = fs::read_to_string(repo.join(".git/info/exclude")).unwrap();
    assert!(exclude.lines().any(|l| l == MARKER_FILE));
    assert_eq!(git(Path::new(path), &["status", "--porcelain"]), "");

    let record = &stored(&s)[0];
    let folder = repo.to_string_lossy().to_lowercase();
    assert_eq!(record["folders"], json!([folder]));
    assert_eq!(record["worktrees"][0], *w);
    let keys: Vec<&String> = record.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["id", "title", "dir", "origin", "folders", "worktrees", "mode", "spelt"]);
    // The folder as it is spelt on disk, read once as it went on.
    assert_eq!(record["spelt"][&folder], json!(repo.to_string_lossy()));

    let again = add(&s, "command-slate").expect("asked again");
    assert_eq!(again["status"], "existing");
    assert_eq!(stored(&s)[0]["worktrees"].as_array().unwrap().len(), 1);
}

#[test]
fn a_second_repo_continues_the_thread_branch() {
    let s = scratch("ladder", &["app", "site"], thread("Ship it"));
    let site = s.root.join("src/site");
    git(&site, &["branch", "other"]);
    assert_eq!(add(&s, "app").unwrap()["status"], "created");

    // The thread's branch already exists in site: it is checked out, not copied.
    git(&site, &["branch", "thread/t-122d962f533e30e2"]);
    let reply = add(&s, "site").unwrap();
    assert_eq!(reply["status"], "continued");
    assert_eq!(reply["worktree"]["branch"], "thread/t-122d962f533e30e2");
    // Still the working name, so it is renamed with the first repo's.
    assert_eq!(reply["worktree"]["provisionalBranch"], true);
    let record = &stored(&s)[0];
    assert_eq!(record["folders"].as_array().unwrap().len(), 2);
    assert_eq!(record["worktrees"].as_array().unwrap().len(), 2);
}

#[test]
fn a_taken_directory_lengthens_the_id_and_an_origin_branch_is_continued() {
    let s = scratch("taken", &["app"], thread("Ship it"));
    let taken = s.root.join("wt/app-122d962");
    fs::create_dir_all(&taken).unwrap();
    fs::write(taken.join("x"), "").unwrap();
    let app = s.root.join("src/app");
    let head = git(&app, &["rev-parse", "HEAD"]);
    git(&app, &["remote", "add", "origin", &app.to_string_lossy()]);
    git(&app, &["update-ref", "refs/remotes/origin/thread/t-122d962f533e30e2", &head]);
    let reply = add(&s, "app").unwrap();
    assert_eq!(reply["status"], "continued", "a branch only origin has is still the thread's");
    assert_eq!(reply["worktree"]["branch"], "thread/t-122d962f533e30e2");
    assert!(reply["worktree"]["path"].as_str().unwrap().ends_with("/wt/app-122d962f"));
}

#[test]
fn an_unlinked_folder_is_refused_and_the_thread_is_left_alone() {
    let s = scratch("refused", &["app"], thread("Ship it"));
    let before = stored(&s);
    let (code, _) = add(&s, "not-linked").unwrap_err();
    assert_eq!(code, "badRequest");
    assert_eq!(stored(&s), before);
}

#[test]
fn taking_a_repo_off_keeps_or_deletes_its_worktree_and_keeps_the_branch() {
    let s = scratch("remove", &["app", "site"], thread("Ship it"));
    let app = s.root.join("src/app");
    let app_wt = add(&s, "app").unwrap()["worktree"]["path"].as_str().unwrap().to_string();
    let site_wt = add(&s, "site").unwrap()["worktree"]["path"].as_str().unwrap().to_string();

    // Without deleteWorktree the checkout stays.
    let reply = remove(&s, "site", false, &[]).expect("removed");
    assert_eq!(reply["type"], "repoRemoved");
    assert_eq!(reply["deleted"], false);
    assert_eq!(reply["worktree"]["path"], site_wt.as_str());
    assert!(Path::new(&site_wt).exists());
    let record = &stored(&s)[0];
    assert_eq!(record["folders"].as_array().unwrap().len(), 1);
    assert_eq!(record["worktrees"].as_array().unwrap().len(), 1);

    // A live session or a change in it refuses the delete and keeps the repo.
    let before = stored(&s);
    let live = vec![format!("{app_wt}/lib")];
    let (code, why) = remove(&s, "app", true, &live).unwrap_err();
    assert_eq!(code, "worktreeRefused", "{why}");
    fs::write(Path::new(&app_wt).join("draft.txt"), "wip\n").unwrap();
    let (code, why) = remove(&s, "app", true, &[]).unwrap_err();
    assert_eq!(code, "worktreeRefused");
    assert!(why.contains("uncommitted"), "{why}");
    assert_eq!(stored(&s), before);
    assert!(Path::new(&app_wt).join("draft.txt").exists());

    fs::remove_file(Path::new(&app_wt).join("draft.txt")).unwrap();
    let reply = remove(&s, "app", true, &[]).expect("deleted");
    assert_eq!(reply["deleted"], true);
    assert!(!Path::new(&app_wt).exists());
    let list = git(&app, &["worktree", "list", "--porcelain"]);
    assert!(!list.contains(&app_wt), "{list}");
    assert_eq!(git(&app, &["branch", "--list", "thread/t-122d962f533e30e2"]), "thread/t-122d962f533e30e2");
    let record = &stored(&s)[0];
    assert!(record.get("folders").is_none(), "{record}");
    assert!(record.get("worktrees").is_none(), "{record}");

    let (code, _) = remove(&s, "app", false, &[]).unwrap_err();
    assert_eq!(code, "badRequest", "a repo not on the thread");
}

#[test]
fn a_record_pointing_at_a_directory_git_did_not_make_is_never_deleted() {
    let s = scratch("stray", &["app", "site"], thread("Ship it"));
    let (app, site) = (s.root.join("src/app"), s.root.join("src/site"));
    let mut record = thread("Ship it");
    record["folders"] = json!([app.to_string_lossy().to_lowercase()]);
    record["worktrees"] = json!([{
        "folder": app.to_string_lossy(),
        "path": site.to_string_lossy(),
        "branch": "feature/ship-it",
    }]);
    seed_threads(&s.workspace, json!([record]));
    let before = stored(&s);

    let (code, why) = remove(&s, "app", true, &[]).unwrap_err();
    assert_eq!(code, "worktreeRefused", "{why}");
    assert!(site.join("README").exists(), "another repo's checkout stays");
    assert_eq!(stored(&s), before);
}

#[test]
fn the_worktree_is_set_up_with_copies_ports_env_and_setup_commands() {
    let s = scratch("setup", &["api"], thread("Ship it"));
    let api = s.root.join("src/api");
    fs::write(api.join(".gitignore"), ".env\nlocal.cfg\nport.txt\n.commandslate.json\n").unwrap();
    git(&api, &["add", ".gitignore"]);
    git(&api, &["commit", "-q", "-m", "ignore"]);
    fs::write(api.join(".worktreeinclude"), "local.cfg\nREADME\n").unwrap();
    fs::write(api.join("local.cfg"), "signing=me\n").unwrap();
    fs::write(api.join(".env"), "PORT=3000\nNAME=api\n").unwrap();
    fs::write(
        api.join(".commandslate.json"),
        json!({"worktree": {
            "ports": 2,
            "env": {"API_URL": "{url}/v1"},
            "setup": ["printf %s \"$COMMANDSLATE_PORTS\" > port.txt", "exit 3"],
        }})
        .to_string(),
    )
    .unwrap();

    let reply = add(&s, "api").expect("added");
    let w = &reply["worktree"];
    let path = Path::new(w["path"].as_str().unwrap());
    let ports: Vec<u64> = w["ports"].as_array().unwrap().iter().map(|p| p.as_u64().unwrap()).collect();
    assert_eq!(ports.len(), 2);
    assert!(ports.iter().all(|p| (41000..=48999).contains(p)));
    let (first, second) = (ports[0], ports[1]);

    assert_eq!(fs::read_to_string(path.join("local.cfg")).unwrap(), "signing=me\n");
    assert_eq!(
        fs::read_to_string(path.join(".env")).unwrap(),
        format!("PORT=3000\nNAME=api\n\n# Set by CommandSlate for this thread worktree\nAPI_URL=http://localhost:{first}/v1\n")
    );
    assert_eq!(fs::read_to_string(path.join("port.txt")).unwrap(), format!("{first},{second}"));
    assert_eq!(w["setupNote"], "the setup command `exit 3` failed with exit 3");
    assert_eq!(stored(&s)[0]["worktrees"][0], *w);
    let keys: Vec<&String> = w.as_object().unwrap().keys().collect();
    assert_eq!(keys, ["folder", "path", "branch", "provenance", "baseBranch", "baseCommit", "createdAt", "setupNote", "ports", "provisionalBranch"]);
}

const ID: &str = "t-122d962f533e30e2";

fn quick(s: &Scratch, repo: &str) -> Value {
    let folder = s.root.join("src").join(repo);
    add_repo_to_thread_as(&s.root.join("data"), &s.workspace.to_string_lossy(), ID, &folder.to_string_lossy(), None, None, true).expect("cut")
}

fn worktree_of(s: &Scratch, n: usize) -> Value {
    stored(s)[0]["worktrees"][n].clone()
}

#[test]
fn a_new_threads_quick_cut_is_on_a_working_branch_until_its_agent_names_it() {
    let s = scratch("quick", &["api", "site"], thread("Fix the setup race"));
    quick(&s, "api");
    quick(&s, "site");
    for n in 0..2 {
        let w = worktree_of(&s, n);
        assert_eq!(w["branch"], format!("thread/{ID}"));
        assert_eq!(w["provisionalBranch"], true);
    }

    let (old, new) = name_thread_branch(&s.workspace, ID, "Fix/Thread setup race").expect("named");
    assert_eq!((old.as_str(), new.as_str()), (format!("thread/{ID}").as_str(), "fix/thread-setup-race"));
    for n in 0..2 {
        let w = worktree_of(&s, n);
        assert_eq!(w["branch"], "fix/thread-setup-race");
        assert!(w.get("provisionalBranch").is_none(), "named: no longer a working name");
        let path = PathBuf::from(w["path"].as_str().unwrap());
        assert_eq!(git(&path, &["branch", "--show-current"]), "fix/thread-setup-race");
        let marker: Value = serde_json::from_str(&fs::read_to_string(path.join(MARKER_FILE)).unwrap()).unwrap();
        assert_eq!(marker["branch"], "fix/thread-setup-race");
    }
    // A name with no kind is a feature.
    let (_, again) = name_thread_branch(&s.workspace, ID, "setup race").expect("renamed");
    assert_eq!(again, "feature/setup-race");
}

#[test]
fn naming_is_refused_for_a_taken_name_or_a_pushed_branch_and_renames_nothing() {
    let s = scratch("name-refused", &["api", "site"], thread("Fix the setup race"));
    quick(&s, "api");
    quick(&s, "site");
    let site = s.root.join("src").join("site");
    git(&site, &["branch", "fix/taken"]);
    let why = name_thread_branch(&s.workspace, ID, "fix/taken").unwrap_err();
    assert!(why.contains("exists already"), "{why}");
    let api = s.root.join("src").join("api");
    let api_wt = PathBuf::from(worktree_of(&s, 0)["path"].as_str().unwrap());
    assert_eq!(git(&api_wt, &["branch", "--show-current"]), format!("thread/{ID}"), "the first repo was left alone");

    git(&api, &["config", &format!("branch.thread/{ID}.remote"), "origin"]);
    let why = name_thread_branch(&s.workspace, ID, "fix/other").unwrap_err();
    assert!(why.contains("on origin already"), "{why}");
    assert_eq!(worktree_of(&s, 1)["branch"], format!("thread/{ID}"));
}

#[test]
fn a_pushed_branch_whose_work_landed_starts_the_next_change_on_a_fresh_branch() {
    let s = scratch("name-fresh", &["api"], thread("Fix the setup race"));
    quick(&s, "api");
    name_thread_branch(&s.workspace, ID, "fix/setup-race").expect("named");
    let api = s.root.join("src").join("api");
    let wt = PathBuf::from(worktree_of(&s, 0)["path"].as_str().unwrap());
    fs::write(wt.join("fix.txt"), "fix\n").unwrap();
    git(&wt, &["add", "fix.txt"]);
    git(&wt, &["commit", "-q", "-m", "fix"]);
    git(&api, &["config", "branch.fix/setup-race.remote", "origin"]);

    let why = name_thread_branch(&s.workspace, ID, "feature/next").unwrap_err();
    assert!(why.contains("until its work lands"), "{why}");

    git(&api, &["merge", "-q", "--no-ff", "-m", "merge fix", "fix/setup-race"]);
    let (old, new) = name_thread_branch(&s.workspace, ID, "feature/next").expect("fresh");
    assert_eq!((old.as_str(), new.as_str()), ("fix/setup-race", "feature/next"));
    assert_eq!(git(&wt, &["branch", "--show-current"]), "feature/next");
    assert_eq!(git(&wt, &["rev-parse", "HEAD"]), git(&api, &["rev-parse", "main"]), "cut from the base");
    assert_eq!(worktree_of(&s, 0)["branch"], "feature/next");
    assert!(git(&api, &["branch", "--list", "fix/setup-race"]).contains("fix/setup-race"), "the landed branch is kept");
}

#[test]
fn a_quick_cut_catches_up_with_origin_only_while_untouched() {
    let s = scratch("catch-up", &["api"], thread("Fix the setup race"));
    let api = s.root.join("src").join("api");
    // origin is a bare clone that moves on after the clone's last fetch.
    let origin = s.root.join("origin.git");
    git(&s.root, &["clone", "-q", "--bare", &api.to_string_lossy(), &origin.to_string_lossy()]);
    git(&api, &["remote", "add", "origin", &origin.to_string_lossy()]);
    git(&api, &["fetch", "-q", "origin"]);
    let pusher = s.root.join("pusher");
    git(&s.root, &["clone", "-q", &origin.to_string_lossy(), &pusher.to_string_lossy()]);
    fs::write(pusher.join("NEWS"), "landed\n").unwrap();
    git(&pusher, &["add", "."]);
    git(&pusher, &["commit", "-q", "-m", "landed"]);
    git(&pusher, &["push", "-q", "origin", "HEAD:main"]);

    quick(&s, "api");
    let w = worktree_of(&s, 0);
    let path = PathBuf::from(w["path"].as_str().unwrap());
    assert!(!path.join("NEWS").exists(), "cut at once, from what was here");

    let folder = api.to_string_lossy().into_owned();
    assert!(catch_up(&s.workspace, ID, &folder).is_some(), "untouched: brought up to origin");
    assert!(path.join("NEWS").exists());
    assert_eq!(worktree_of(&s, 0)["baseCommit"].as_str().unwrap(), git(&path, &["rev-parse", "HEAD"]));
    assert!(catch_up(&s.workspace, ID, &folder).is_none(), "already there");

    // Once the agent has begun, origin moving on is its to merge.
    fs::write(pusher.join("MORE"), "x\n").unwrap();
    git(&pusher, &["add", "."]);
    git(&pusher, &["commit", "-q", "-m", "more"]);
    git(&pusher, &["push", "-q", "origin", "HEAD:main"]);
    fs::write(path.join("work.txt"), "mine\n").unwrap();
    assert!(catch_up(&s.workspace, ID, &folder).is_none(), "touched: left alone");
    assert!(!path.join("MORE").exists());
}

/// A repo whose `package-lock.json` is committed and whose main checkout has
/// installed it (a package, a `.bin` link, a Vite cache), with
/// `node_modules` ignored.
fn installed_web(s: &Scratch) -> PathBuf {
    let web = s.root.join("src/web");
    let lock = r#"{"name":"web","lockfileVersion":3,"requires":true,"packages":{"":{"name":"web"}}}"#;
    fs::write(web.join(".gitignore"), "node_modules/\n").unwrap();
    fs::write(web.join("package.json"), r#"{"name":"web","private":true}"#).unwrap();
    fs::write(web.join("package-lock.json"), lock).unwrap();
    git(&web, &["add", "."]);
    git(&web, &["commit", "-q", "-m", "deps"]);
    let nm = web.join("node_modules");
    fs::create_dir_all(nm.join("left-pad/bin")).unwrap();
    fs::create_dir_all(nm.join(".vite/deps")).unwrap();
    fs::write(nm.join("left-pad/index.js"), "module.exports = 1;\n").unwrap();
    fs::write(nm.join("left-pad/bin/cli.js"), "#!/usr/bin/env node\n").unwrap();
    fs::write(nm.join(".vite/deps/_metadata.json"), "{}").unwrap();
    #[cfg(unix)]
    {
        fs::create_dir_all(nm.join(".bin")).unwrap();
        std::os::unix::fs::symlink("../left-pad/bin/cli.js", nm.join(".bin/left-pad")).unwrap();
    }
    fs::write(nm.join(".package-lock.json"), lock).unwrap();
    web
}

/// Whether the scratch folder's filesystem clones copy-on-write.
fn clones_under(dir: &Path) -> bool {
    let (a, b) = (dir.join("cow-probe-a"), dir.join("cow-probe-b"));
    fs::create_dir_all(&a).unwrap();
    fs::write(a.join("f"), "x").unwrap();
    let ok = cs_engine::cow_clone::clone_tree(&a, &b).is_ok();
    let _ = fs::remove_dir_all(&a);
    let _ = fs::remove_dir_all(&b);
    ok
}

#[test]
fn a_worktree_whose_lockfile_matches_gets_node_modules_cloned_not_installed() {
    let s = scratch("cow", &["web"], thread("Ship it"));
    let web = installed_web(&s);
    if !clones_under(&s.root) {
        eprintln!("skipped: no copy-on-write clones under {}", s.root.display());
        return;
    }
    let reply = add(&s, "web").expect("added");
    let w = &reply["worktree"];
    assert!(w.get("setupNote").is_none(), "{w}");
    let nm = PathBuf::from(w["path"].as_str().unwrap()).join("node_modules");
    assert!(fs::symlink_metadata(&nm).unwrap().is_dir(), "a folder of its own, never a link");
    assert_eq!(fs::read_to_string(nm.join("left-pad/index.js")).unwrap(), "module.exports = 1;\n");
    #[cfg(unix)]
    assert_eq!(fs::read_link(nm.join(".bin/left-pad")).unwrap(), Path::new("../left-pad/bin/cli.js"));
    assert!(!nm.join(".vite").exists(), "the cache keyed to the main checkout stays behind");
    // The worktree's copy is its own: a change there leaves the main checkout's.
    fs::write(nm.join("left-pad/index.js"), "patched").unwrap();
    assert_eq!(fs::read_to_string(web.join("node_modules/left-pad/index.js")).unwrap(), "module.exports = 1;\n");
}

#[test]
fn a_worktree_whose_lockfile_differs_installs_instead() {
    let s = scratch("cow-differs", &["web"], thread("Ship it"));
    let web = installed_web(&s);
    // The main checkout's lockfile moved on and is not committed.
    fs::write(
        web.join("package-lock.json"),
        r#"{"name":"web","lockfileVersion":3,"requires":true,"packages":{"":{"name":"web","version":"2.0.0"}}}"#,
    )
    .unwrap();
    let reply = add(&s, "web").expect("added");
    let w = &reply["worktree"];
    let nm = PathBuf::from(w["path"].as_str().unwrap()).join("node_modules");
    assert!(!nm.join("left-pad").exists(), "nothing cloned from a different lockfile");
    // npm ran (a lockfile with no packages installs nothing), or the note says why not.
    match w.get("setupNote").and_then(Value::as_str) {
        None => {}
        Some(note) => assert!(note.contains("npm ci --prefer-offline"), "{note}"),
    }
}

#[cfg(unix)]
#[test]
fn five_threads_started_at_once_never_run_more_setup_jobs_than_the_cap() {
    let shared = std::env::temp_dir().join(format!("cs-engine-queue-{}", std::process::id()));
    let _ = fs::remove_dir_all(&shared);
    fs::create_dir_all(shared.join("running")).unwrap();
    let (running, most) = (shared.join("running"), shared.join("seen"));
    // Each setup command counts the others running beside it.
    let command = format!("touch '{r}/'$$; ls '{r}' | wc -l >> '{m}'; sleep 0.4; rm '{r}/'$$", r = running.display(), m = most.display());
    let scratches: Vec<Scratch> = (0..5)
        .map(|i| {
            let s = scratch(&format!("queue{i}"), &["api"], thread("Ship it"));
            let api = s.root.join("src/api");
            fs::write(api.join(".commandslate.json"), json!({"worktree": {"ports": 0, "setup": [command]}}).to_string()).unwrap();
            fs::write(
                s.root.join("data/settings.json"),
                json!({"worktreesRoot": s.root.join("wt").to_string_lossy(), "setupConcurrency": 2}).to_string(),
            )
            .unwrap();
            s
        })
        .collect();
    let scratches = std::sync::Arc::new(scratches);
    let cuts: Vec<_> = (0..5)
        .map(|i| {
            let scratches = scratches.clone();
            std::thread::spawn(move || add(&scratches[i], "api").expect("added"))
        })
        .collect();
    // Meanwhile the records say which are waiting their turn.
    let mut states = std::collections::HashSet::new();
    while !cuts.iter().all(|c| c.is_finished()) {
        for s in scratches.iter() {
            if let Some(state) = stored(s)[0]["worktrees"][0]["setupState"].as_str() {
                states.insert(state.to_string());
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    for cut in cuts {
        let reply = cut.join().unwrap();
        let w = &reply["worktree"];
        assert!(w.get("setupNote").is_none(), "{w}");
        assert!(w.get("setupState").is_none() && w.get("setupPending").is_none(), "{w}");
    }
    for s in scratches.iter() {
        let filed = &stored(s)[0]["worktrees"];
        assert_eq!(filed.as_array().unwrap().len(), 1, "filed once: {filed}");
        assert!(filed[0].get("setupState").is_none(), "{filed}");
    }
    let seen: Vec<usize> = fs::read_to_string(&most).unwrap().split_whitespace().map(|n| n.parse().unwrap()).collect();
    assert_eq!(seen.len(), 5);
    assert!(seen.iter().all(|n| *n <= 2), "more than two at once: {seen:?}");
    assert!(states.contains("queued"), "a thread waiting its turn said so: {states:?}");
    let _ = fs::remove_dir_all(&shared);
}

#[test]
fn an_unborn_repo_is_added_in_place_without_a_worktree() {
    let s = scratch("unborn", &["empty-helicopter-game"], thread("Build helicopter game"));
    let unborn = s.root.join("src").join("empty-helicopter-game");

    let reply = quick(&s, "empty-helicopter-game");
    assert_eq!(reply["status"], "added");
    assert!(reply.get("worktree").is_none());

    let rec = &stored(&s)[0];
    let key = cs_engine::worktrees::normalize_folder(&unborn.to_string_lossy());
    assert_eq!(rec["folders"], json!([key.clone()]));
    assert!(rec.get("worktrees").is_none());
    assert_eq!(rec["repoRoles"], json!({key: "checkout"}));

    // Adding an unborn repo to an existing thread also adds it in place.
    let s2 = scratch("unborn-add", &["empty-two"], thread("Ship it"));
    let unborn2 = s2.root.join("src").join("empty-two");
    let reply2 = add(&s2, "empty-two").expect("added in place");
    assert_eq!(reply2["status"], "added");
    assert!(reply2.get("worktree").is_none());
    let key2 = cs_engine::worktrees::normalize_folder(&unborn2.to_string_lossy());
    assert_eq!(stored(&s2)[0]["repoRoles"], json!({key2: "checkout"}));
}

#[test]
fn a_cut_is_unlocked_once_set_up_and_deleting_it_leaves_other_worktrees_registered() {
    let s = scratch("unlock", &["app"], thread("Lock"));
    let repo = s.root.join("src/app");
    let reply = add(&s, "app").unwrap();
    let path = reply["worktree"]["path"].as_str().unwrap().to_string();
    let list = git(&repo, &["worktree", "list", "--porcelain"]);
    assert!(!list.contains("locked"), "{list}");

    // The operator's own worktree, its folder away for now (an unplugged drive).
    let own = s.root.join("own");
    git(&repo, &["worktree", "add", "-q", "-b", "own", &own.to_string_lossy()]);
    let away = s.root.join("own-away");
    fs::rename(&own, &away).unwrap();
    remove(&s, "app", true, &[]).expect("removed");
    fs::rename(&away, &own).unwrap();
    let list = git(&repo, &["worktree", "list", "--porcelain"]);
    assert!(list.contains("branch refs/heads/own"), "a delete dropped another worktree's record: {list}");
    assert!(!list.contains(&format!("branch refs/heads/{}", reply["worktree"]["branch"].as_str().unwrap())), "{list}");
    assert!(!Path::new(&path).exists() || fs::read_dir(&path).map_or(true, |mut d| d.next().is_none()));
}

#[test]
fn deleting_refuses_ignored_files_the_main_checkout_has_no_copy_of() {
    let s = scratch("risk", &["app"], thread("Risk"));
    let repo = s.root.join("src/app");
    fs::write(repo.join(".gitignore"), "*.sqlite\nnode_modules/\n").unwrap();
    git(&repo, &["add", ".gitignore"]);
    git(&repo, &["commit", "-q", "-m", "ignore"]);
    let reply = add(&s, "app").unwrap();
    let path = PathBuf::from(reply["worktree"]["path"].as_str().unwrap());
    fs::create_dir_all(path.join("node_modules/x")).unwrap();
    fs::write(path.join("node_modules/x/i.js"), "rebuilt by an install").unwrap();
    fs::write(path.join("dev.sqlite"), "the thread's own data").unwrap();
    let (_, why) = remove(&s, "app", true, &[]).expect_err("refused");
    assert!(why.contains("dev.sqlite"), "{why}");
    assert!(path.join("dev.sqlite").exists());
    fs::remove_file(path.join("dev.sqlite")).unwrap();
    remove(&s, "app", true, &[]).expect("only regenerable files left");
}

#[test]
fn a_sparse_setting_checks_out_only_its_directories() {
    let s = scratch("sparse", &["mono"], thread("Sparse"));
    let repo = s.root.join("src/mono");
    for (dir, file) in [("apps/web", "index.ts"), ("apps/ios", "main.swift")] {
        fs::create_dir_all(repo.join(dir)).unwrap();
        fs::write(repo.join(dir).join(file), "x\n").unwrap();
    }
    fs::write(repo.join(".commandslate.json"), json!({"worktree": {"sparse": ["apps/web", "../escape", ""]}}).to_string()).unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-q", "-m", "mono"]);
    let reply = add(&s, "mono").unwrap();
    let path = PathBuf::from(reply["worktree"]["path"].as_str().unwrap());
    assert!(path.join("apps/web/index.ts").exists());
    assert!(path.join("README").exists(), "cone mode keeps the top level");
    assert!(!path.join("apps/ios").exists());
    assert_eq!(git(&path, &["status", "--porcelain"]), "");
    let list = git(&repo, &["worktree", "list", "--porcelain"]);
    assert!(!list.contains("locked"), "{list}");
}

#[test]
fn threads_cut_at_once_with_one_branch_name_each_get_their_own() {
    let s = scratch("race", &["app"], thread("Race"));
    let ids: Vec<String> = (0..4).map(|i| format!("t-{i}aaaaaaaaaaaaaa{i}")).collect();
    seed_threads(
        &s.workspace,
        Value::Array(ids.iter().map(|id| json!({"id": id, "title": "Race", "dir": id, "origin": "created", "mode": "chat"})).collect()),
    );
    let folder = s.root.join("src/app").to_string_lossy().into_owned();
    let (data, ws) = (s.root.join("data"), s.workspace.to_string_lossy().into_owned());
    let statuses: Vec<String> = std::thread::scope(|scope| {
        let runs: Vec<_> = ids
            .iter()
            .map(|id| {
                let (data, ws, folder) = (&data, &ws, &folder);
                scope.spawn(move || {
                    add_repo_to_thread_as(data, ws, id, folder, None, Some("feature/same"), false)
                        .map(|r| format!("{} {}", r["status"].as_str().unwrap(), r["worktree"]["branch"].as_str().unwrap()))
                        .unwrap_or_else(|(code, why)| format!("{code}: {why}"))
                })
            })
            .collect();
        runs.into_iter().map(|r| r.join().unwrap()).collect()
    });
    let mut branches: Vec<&str> = statuses.iter().map(|s| s.rsplit(' ').next().unwrap()).collect();
    branches.sort();
    assert_eq!(branches, ["feature/same", "feature/same-2", "feature/same-3", "feature/same-4"], "{statuses:?}");
}

// ---- a folder the operator picked from anywhere (anyf1)

fn pick(s: &Scratch, folder: &Path) -> Result<Value, (&'static str, String)> {
    pick_as(s, folder, false)
}

/// [pick] with the operator's yes ([initialise]) to making it a repo.
fn pick_as(s: &Scratch, folder: &Path, initialise: bool) -> Result<Value, (&'static str, String)> {
    let (data, ws) = (s.root.join("data"), s.workspace.to_string_lossy().into_owned());
    add_picked_folder_to_thread(&data, &ws, "t-122d962f533e30e2", &folder.to_string_lossy(), initialise, None, None)
}

/// A git repo with one commit at [dir], outside every workspace.
fn outside_repo(dir: &Path) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q"]);
    fs::write(dir.join("README"), "hi\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-q", "-m", "first"]);
    fs::canonicalize(dir).unwrap()
}

#[test]
fn a_picked_repo_outside_the_workspace_gets_a_worktree_and_the_workspace_is_left_alone() {
    let s = scratch("pick-outside", &["app"], thread("Ship it"));
    let repo = outside_repo(&s.root.join("elsewhere").join("tools"));
    let before = cs_engine::threads::workspaces(&s.root.join("data")).unwrap();

    let reply = pick(&s, &repo).expect("picked");
    assert_eq!(reply["status"], "created");
    assert_eq!(reply["folder"], repo.to_string_lossy().as_ref());
    let path = reply["worktree"]["path"].as_str().unwrap();
    assert_eq!(git(Path::new(path), &["rev-parse", "--abbrev-ref", "HEAD"]), "thread/t-122d962f533e30e2");
    let rec = &stored(&s)[0];
    assert_eq!(rec["folders"], json!([cs_engine::worktrees::normalize_folder(&repo.to_string_lossy())]));
    // Not linked to the space: it is the thread's alone.
    assert_eq!(cs_engine::threads::workspaces(&s.root.join("data")).unwrap(), before);

    // It comes off as any repo does.
    let off =
        remove_repo_from_thread(&s.root.join("data"), &s.workspace.to_string_lossy(), "t-122d962f533e30e2", &repo.to_string_lossy(), false, &[]);
    assert!(off.is_ok(), "{off:?}");
    assert!(stored(&s)[0]["folders"].as_array().is_none_or(|f| f.is_empty()));
}

#[test]
fn a_picked_workspace_folder_goes_on_as_the_workspace_spells_it() {
    let s = scratch("pick-listed", &["app"], thread("Ship it"));
    let reply = pick(&s, &s.root.join("src").join("app")).expect("picked");
    assert_eq!(reply["folder"], s.root.join("src").join("app").to_string_lossy().as_ref());
    assert_eq!(reply["status"], "created");
}

#[test]
fn a_picked_folder_that_is_no_repo_is_refused_as_not_a_repo_and_nothing_changes() {
    let s = scratch("pick-plain", &["app"], thread("Ship it"));
    let plain = s.root.join("elsewhere").join("notes");
    fs::create_dir_all(&plain).unwrap();
    let before = stored(&s);
    let (code, why) = pick(&s, &plain).unwrap_err();
    assert_eq!(code, "notARepo", "{why}");
    assert_eq!(stored(&s), before);

    assert!(!plain.join(".git").exists(), "nothing is initialised without a yes");

    // The operator's yes: git init runs there, and it goes on in place, as it has no commit to branch from.
    let reply = pick_as(&s, &plain, true).expect("picked once a repo");
    assert_eq!(reply["status"], "added");
    assert!(reply.get("worktree").is_none());
    assert!(plain.join(".git").is_dir());
    // Said back, as an agent that asked for the folder is told git init ran.
    assert_eq!(reply["initialised"], true);
}

#[test]
fn a_folder_that_is_a_repo_already_is_not_said_to_be_initialised() {
    let s = scratch("pick-said", &["app"], thread("Ship it"));
    let repo = outside_repo(&s.root.join("elsewhere").join("api"));
    let reply = pick_as(&s, &repo, true).expect("added");
    assert!(reply["worktree"]["path"].is_string(), "a worktree of the repo: {reply}");
    assert!(reply.get("initialised").is_none(), "{reply}");
}

#[test]
fn a_thread_that_moved_to_another_computer_takes_no_folder_and_nothing_is_initialised() {
    let mut moved = thread("Ship it");
    moved["movedTo"] = json!({"computer": "Desk Linux", "threadId": "t-9999999999999999"});
    let s = scratch("pick-moved", &["app"], moved);
    let plain = s.root.join("elsewhere").join("notes");
    fs::create_dir_all(&plain).unwrap();
    let before = stored(&s);
    let (code, why) = pick_as(&s, &plain, true).unwrap_err();
    assert_eq!(code, "badRequest");
    assert!(why.contains("runs on Desk Linux"), "{why}");
    assert!(!plain.join(".git").exists(), "refused before anything on disk changed");
    assert_eq!(stored(&s), before);
}

#[test]
fn an_agents_request_for_a_folder_elsewhere_is_read_and_answered_as_one() {
    use cs_engine::repo_requests::{pending, resolve, Outcome};
    let pane = std::env::temp_dir().join(format!("cs-engine-anywhere-request-{}", std::process::id()));
    let _ = fs::remove_dir_all(&pane);
    fs::create_dir_all(&pane).unwrap();
    let asked = cs_engine::threads::dart_local_now();
    let request = json!({"seq": 1, "requestId": "arq-1", "repo": "/elsewhere/notes", "linked": false, "anywhere": true,
        "candidates": [], "reason": "notes", "timeoutSeconds": 60, "requestedAtIso": asked});
    fs::write(pane.join("repo_request.json"), request.to_string()).unwrap();
    let now = chrono::Local::now().timestamp_millis();
    let got = pending(&pane, now).expect("waiting");
    assert!(got.anywhere);
    assert!(got.candidates.is_empty(), "only the folder named goes on");
    let outcome = Outcome { status: "added", repo: "/elsewhere/notes".into(), auto_approved: true, initialised: true, ..Default::default() };
    resolve(&pane, "arq-1", &outcome, now).unwrap();
    // Its sequence line first, then the body.
    let file = fs::read_to_string(pane.join("repo_request_result.json")).unwrap();
    let written: Value = serde_json::from_str(file.split_once('\n').map_or(file.as_str(), |(_, body)| body)).unwrap();
    assert_eq!(written["initialised"], true);
    let _ = fs::remove_dir_all(&pane);
}

#[test]
fn a_folder_inside_another_repo_is_offered_git_init_and_becomes_a_repo_of_its_own() {
    // As ~ being a dotfiles repo: a folder in it that is no repo's top is not that repo.
    let s = scratch("pick-inner", &["app"], thread("Ship it"));
    let repo = outside_repo(&s.root.join("elsewhere").join("dotfiles"));
    let inner = repo.join("projects").join("notes");
    fs::create_dir_all(&inner).unwrap();
    let (code, why) = pick(&s, &inner).unwrap_err();
    assert_eq!(code, "notARepo", "{why}");

    let reply = pick_as(&s, &inner, true).expect("made its own repo");
    assert_eq!(reply["folder"], inner.to_string_lossy().as_ref());
    assert_eq!(fs::canonicalize(git(&inner, &["rev-parse", "--show-toplevel"])).unwrap(), inner);
}

#[test]
fn a_dot_git_folder_or_a_bare_repo_is_refused_and_never_initialised() {
    let s = scratch("pick-gitdir", &["app"], thread("Ship it"));
    let repo = outside_repo(&s.root.join("elsewhere").join("tools"));
    for (folder, says) in [(repo.join(".git"), ".git folder"), (repo.join(".git").join("refs"), ".git folder")] {
        let (code, why) = pick_as(&s, &folder, true).unwrap_err();
        assert_eq!(code, "badRequest", "{why}");
        assert!(why.contains(says), "{why}");
    }
    let bare = s.root.join("elsewhere").join("tools.git");
    git(&s.root.join("elsewhere"), &["clone", "-q", "--bare", &repo.to_string_lossy(), &bare.to_string_lossy()]);
    let (code, why) = pick_as(&s, &bare, true).unwrap_err();
    assert_eq!(code, "badRequest", "{why}");
    assert!(why.contains("bare git repo"), "{why}");
    assert!(!bare.join(".git").exists(), "a bare repo is never initialised over");
    assert_eq!(stored(&s)[0].get("folders"), None);
}

#[test]
fn the_worktrees_root_and_any_threads_checkout_in_it_are_refused() {
    let s = scratch("pick-wt", &["app"], thread("Ship it"));
    // Another thread's checkout: a worktree of it would be tied to that thread's life.
    let checkout = add(&s, "app").expect("cut")["worktree"]["path"].as_str().unwrap().to_string();
    for folder in [s.root.join("wt"), PathBuf::from(&checkout)] {
        let (code, why) = pick_as(&s, &folder, true).unwrap_err();
        assert_eq!(code, "badRequest", "{why}");
        assert!(why.contains("worktrees folder"), "{why}");
    }
}

#[test]
fn a_windows_verbatim_prefix_is_dropped() {
    use cs_engine::worktrees::without_verbatim_prefix as plain;
    assert_eq!(plain(r"\\?\C:\Users\k\code\api"), r"C:\Users\k\code\api");
    assert_eq!(plain(r"\\?\UNC\server\share\api"), r"\\server\share\api");
    assert_eq!(plain(r"C:\Users\k\code\api"), r"C:\Users\k\code\api");
    assert_eq!(plain("/Users/k/code/api"), "/Users/k/code/api");
}

#[test]
fn a_disk_root_the_home_folder_and_any_folder_holding_commandslates_own_are_off_limits() {
    use cs_engine::worktrees::off_limits;
    let (home, data, wt) = ("/Users/k", "/Users/k/Library/Application Support/commandslate", "/Users/k/.cs/wt");
    for root in ["/", r"C:\", "C:"] {
        assert!(off_limits(root, Some(home), data, wt).is_some_and(|w| w.contains("root of a disk")), "{root}");
    }
    assert!(off_limits(home, Some(home), data, wt).is_some_and(|w| w.contains("home folder")));
    // Ancestors of the data folder or the worktrees root: a git init there would swallow them.
    for holder in ["/Users/k/Library", "/Users/k/Library/Application Support", "/Users/k/.cs"] {
        assert!(off_limits(holder, Some(home), data, wt).is_some_and(|w| w.contains("holds CommandSlate's own folders")), "{holder}");
    }
    assert!(off_limits(&format!("{data}/plugins"), Some(home), data, wt).is_some_and(|w| w.contains("own data folder")));
    assert!(off_limits(&format!("{wt}/cs-1234567"), Some(home), data, wt).is_some_and(|w| w.contains("worktrees folder")));
    // A project folder anywhere else, the home folder's own included, is fine.
    for fine in ["/Users/k/Developer/app", "/Users/k/.config", "/opt/src/tools", "/Users/kate"] {
        assert_eq!(off_limits(fine, Some(home), data, wt), None, "{fine}");
    }
    assert_eq!(off_limits("/Users/k/Developer/app", None, data, wt), None);
}

#[test]
fn a_folder_holding_the_data_folder_and_worktrees_root_is_never_initialised() {
    // The scratch root holds both, as ~ holds ~/Library/... and ~/.cs/wt.
    let s = scratch("pick-ancestor", &["app"], thread("Ship it"));
    let (code, why) = pick_as(&s, &s.root, true).unwrap_err();
    assert_eq!(code, "badRequest", "{why}");
    assert!(why.contains("holds CommandSlate's own folders"), "{why}");
    assert!(!s.root.join(".git").exists());
}

#[test]
fn a_refused_thread_leaves_the_folder_untouched_even_with_a_yes() {
    let s = scratch(
        "pick-order",
        &["app"],
        json!({"id": "t-122d962f533e30e2", "title": "Sub", "dir": "t-122d962f533e30e2", "parentId": "t-0000000000000000"}),
    );
    let plain = s.root.join("elsewhere").join("notes");
    fs::create_dir_all(&plain).unwrap();
    let (code, why) = pick_as(&s, &plain, true).unwrap_err();
    assert_eq!(code, "badRequest");
    assert!(why.contains("sub-thread"), "{why}");
    assert!(!plain.join(".git").exists(), "nothing was initialised for a refused add");

    // An unknown thread is refused before the folder is looked at too, notARepo included.
    let (data, ws) = (s.root.join("data"), s.workspace.to_string_lossy().into_owned());
    for yes in [false, true] {
        let (code, _) = add_picked_folder_to_thread(&data, &ws, "t-ffffffffffffffff", &plain.to_string_lossy(), yes, None, None).unwrap_err();
        assert_eq!(code, "unknownThread");
    }
    assert!(!plain.join(".git").exists());
}

#[test]
fn a_repo_git_cannot_read_says_why_and_is_never_offered_git_init() {
    // As dubious ownership or a broken index would: git refuses the repo, which is not "no repo".
    let s = scratch("pick-unreadable", &["app"], thread("Ship it"));
    let repo = outside_repo(&s.root.join("elsewhere").join("broken"));
    fs::write(repo.join(".git").join("config"), "[core\nthis is not config\n").unwrap();
    for yes in [false, true] {
        let (code, why) = pick_as(&s, &repo, yes).unwrap_err();
        assert_eq!(code, "badRequest", "{why}");
        assert!(why.contains("git cannot read"), "{why}");
    }
    assert_eq!(stored(&s)[0].get("folders"), None);
}

#[test]
fn a_missing_or_relative_folder_is_refused() {
    let s = scratch("pick-missing", &["app"], thread("Ship it"));
    let (code, _) = pick(&s, &s.root.join("not-there")).unwrap_err();
    assert_eq!(code, "badRequest");
    let (code, _) = pick(&s, Path::new("relative/path")).unwrap_err();
    assert_eq!(code, "badRequest");
}

#[test]
fn commandslates_own_data_folder_and_anything_in_it_is_refused() {
    let s = scratch("pick-data", &["app"], thread("Ship it"));
    let data = s.root.join("data");
    // Even a repo there: the engine writes to that folder.
    let inside = outside_repo(&data.join("plugins").join("mine"));
    let before = stored(&s);
    for folder in [data.clone(), inside] {
        let (code, why) = pick_as(&s, &folder, true).unwrap_err();
        assert_eq!(code, "badRequest");
        assert!(why.contains("CommandSlate's own data folder"), "{why}");
    }
    assert_eq!(stored(&s), before);
}

#[test]
fn a_repo_anywhere_but_the_data_folder_is_accepted_as_spelt_on_disk() {
    // No home or root check, so a repo beside the data folder goes on.
    let s = scratch("pick-beside", &["app"], thread("Ship it"));
    let home = outside_repo(&s.root.join("beside-data"));
    let reply = cs_engine::worktrees::picked_folder(&s.root.join("data"), &s.workspace.to_string_lossy(), &home.to_string_lossy(), false);
    assert_eq!(reply.unwrap(), home.to_string_lossy());
}
