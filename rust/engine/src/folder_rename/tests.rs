use super::*;
use serde_json::json;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cs-engine-rename-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn git(dir: &Path, args: &[&str]) {
    let run = worktrees::git(&dir.to_string_lossy(), args, None);
    assert!(run.ok, "git {args:?}: {}", run.stderr);
}

fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn a_path_in_the_folder_moves_with_it_and_keeps_its_spelling() {
    assert_eq!(rebase("/w/Games", "/w/Games", "/w/Arcade").as_deref(), Some("/w/Arcade"));
    assert_eq!(rebase("/w/Games/", "/w/Games", "/w/Arcade").as_deref(), Some("/w/Arcade"));
    assert_eq!(rebase("/w/Games/Dodge/src", "/w/Games", "/w/Arcade").as_deref(), Some("/w/Arcade/Dodge/src"));
    // A lowercased key stays lowercased.
    assert_eq!(rebase_as("/w/games/dodge", "/w/Games", "/w/Arcade", true).as_deref(), Some("/w/arcade/dodge"));
    assert_eq!(rebase("/w/GamesOld/x", "/w/Games", "/w/Arcade"), None, "a sibling with the same start is not in it");
    assert_eq!(rebase("/w", "/w/Games", "/w/Arcade"), None);
}

#[test]
fn a_path_spelt_in_another_case_keeps_its_own_spelling() {
    // macOS: the list has /Users/Me/Code/App and the root spelt /Users/me/Code is renamed.
    let moved = rebase_as("/Users/Me/Code/App", "/Users/me/Code", "/Users/me/Code2", true);
    assert_eq!(moved.as_deref(), Some("/Users/me/Code2/App"), "not lowercased");
    assert_eq!(rebase_as("/USERS/ME/CODE", "/Users/me/Code", "/Users/me/Code2", true).as_deref(), Some("/Users/me/Code2"));
    // Only a lowercased key comes back lowercased.
    let key = rebase_as("/users/me/code/app", "/Users/me/Code", "/Users/me/Code2", true);
    assert_eq!(key.as_deref(), Some("/users/me/code2/app"));
}

#[test]
fn where_case_counts_a_folder_spelt_otherwise_is_another_folder() {
    // Linux: renaming proj leaves Proj and what is in it alone.
    assert_eq!(rebase_as("/home/u/Proj", "/home/u/proj", "/home/u/proj2", false), None);
    assert_eq!(rebase_as("/home/u/Proj/src", "/home/u/proj", "/home/u/proj2", false), None);
    assert_eq!(rebase_as("/home/u/proj/src", "/home/u/proj", "/home/u/proj2", false).as_deref(), Some("/home/u/proj2/src"));
    assert_eq!(rebase("/home/u/Proj/src", "/home/u/proj", "/home/u/proj2").is_some(), threads::case_insensitive());
    // Keys are lowercased everywhere, so a key still follows its folder.
    let mut record = json!({"folders": ["/home/u/Proj/app"], "repoRoles": {"/home/u/proj/app": "checkout"}});
    assert!(rebase_value(&mut record, "/home/u/Proj", "/home/u/Proj2"));
    assert_eq!(record["folders"], json!(["/home/u/Proj2/app"]));
    assert_eq!(record["repoRoles"], json!({"/home/u/proj2/app": "checkout"}));
    // But a key alone does not say a thread is in the folder: only a path spelt so does.
    let other = json!({"folders": ["/home/u/Proj/app"], "repoRoles": {"/home/u/proj/app": "checkout"}});
    assert!(names_path_in(&other, "/home/u/Proj"));
    let keys_only = json!({"repoRoles": {"/home/u/proj/app": "checkout"}});
    assert!(!names_path_in(&keys_only, "/home/u/Proj"));
    let lower = json!({"folders": ["/home/u/proj/app"]});
    assert_eq!(names_path_in(&lower, "/home/u/Proj"), threads::case_insensitive());
}

#[test]
fn every_path_in_a_record_moves_keys_too() {
    let mut record = json!({
        "id": "t-1",
        "title": "/w/Games is where it is",
        "folders": ["/w/Games/dodge", "/elsewhere/x"],
        "repoRoles": {"/w/games/dodge": "checkout", "/elsewhere/x": "checkout"},
        "worktrees": [{"folder": "/w/Games/dodge", "path": "/wt/dodge-t1", "branch": "b"}],
    });
    assert!(rebase_value(&mut record, "/w/Games", "/w/Arcade"));
    assert_eq!(record["folders"], json!(["/w/Arcade/dodge", "/elsewhere/x"]));
    assert_eq!(record["repoRoles"], json!({"/w/arcade/dodge": "checkout", "/elsewhere/x": "checkout"}));
    assert_eq!(record["worktrees"][0]["folder"], "/w/Arcade/dodge");
    assert_eq!(record["worktrees"][0]["path"], "/wt/dodge-t1", "a worktree elsewhere stays");
    assert_eq!(record["title"], "/w/Games is where it is", "words that are not a path stay");
    let mut other = json!({"folders": ["/elsewhere/x"]});
    assert!(!rebase_value(&mut other, "/w/Games", "/w/Arcade"));
}

#[test]
fn a_bad_taken_or_unlisted_name_is_refused() {
    let data = scratch("refused");
    let root = data.join("projects").join("Games");
    fs::create_dir_all(root.join("dodge")).unwrap();
    fs::create_dir_all(data.join("projects").join("Taken")).unwrap();
    let ws = workspaces::create(&data, Some("Games"), &[json!(s(&root.join("dodge")))], Some(&s(&root))).unwrap();
    let dir = ws["workspaceDir"].as_str().unwrap().to_string();
    let refused = |path: &Path, name: &str| plan(&data, &dir, &s(path), name).err().map(|(_, why)| why).unwrap_or_default();
    assert!(refused(&root, "a/b").contains("cannot hold"));
    assert!(refused(&root, "..").contains("cannot hold"));
    assert!(refused(&root, "  ").contains("needs a name"));
    assert!(refused(&root, "Taken").contains("already exists"));
    assert!(refused(&root, "Games").contains("already has that name"));
    assert!(refused(&data.join("projects"), "Other").contains("not this space's root"));
    let planned = plan(&data, &dir, &s(&root), " Arcade ").unwrap();
    assert_eq!((planned.old, planned.new), (s(&root), s(&data.join("projects").join("Arcade"))));
    // One of its folders may be renamed too.
    assert!(plan(&data, &dir, &s(&root.join("dodge")), "starlight").is_ok());
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn the_threads_home_and_a_folder_holding_the_app_s_data_are_not_renamed() {
    let data = scratch("own");
    let (home, _) = crate::threads_home::ensure_at(&data, &data.join("scratch-root")).unwrap();
    let why = plan(&data, &s(&home), &s(&data.join("scratch-root")), "x").err().unwrap().1;
    assert!(why.contains("Threads home"), "{why}");
    // A project rooted above the app's data.
    let outer = data.parent().unwrap().join(format!("cs-engine-rename-outer-{}", std::process::id()));
    let _ = fs::remove_dir_all(&outer);
    let inner = outer.join("data");
    fs::create_dir_all(&inner).unwrap();
    let ws = workspaces::create(&inner, Some("Outer"), &[], Some(&s(&outer))).unwrap();
    let why = plan(&inner, ws["workspaceDir"].as_str().unwrap(), &s(&outer), "elsewhere").err().unwrap().1;
    assert!(why.contains("app's own files"), "{why}");
    // The same guard keeps a repo request from adding such a folder unasked.
    assert!(holds_app_data_or_is_home(&inner, &s(&outer)));
    assert!(holds_app_data_or_is_home(&inner, &s(&inner)));
    assert!(!holds_app_data_or_is_home(&inner, &s(&inner.join("projects").join("app"))));
    if let Some(home) = worktrees::home_dir() {
        assert!(holds_app_data_or_is_home(&inner, &home));
    }
    let _ = fs::remove_dir_all(&outer);
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_root_renamed_takes_its_projects_threads_and_worktrees_along() {
    let data = scratch("whole");
    let projects = data.join("projects");
    let root = projects.join("Games");
    let repo = root.join("dodge");
    fs::create_dir_all(&repo).unwrap();
    git(&repo, &["init", "-q", "-b", "main"]);
    fs::write(repo.join("game.js"), "play").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "first"]);
    // A worktree of the repo outside it, as the app cuts them, with its marker.
    let wt = data.join("wt").join("dodge-t1");
    git(&repo, &["worktree", "add", "-q", "-b", "t1", &s(&wt)]);
    worktrees::write_marker(&s(&wt), &json!({"repo": s(&repo), "thread": "t-1"}));

    let ws = workspaces::create(&data, Some("Games"), &[json!(s(&repo))], Some(&s(&root))).unwrap();
    let dir = PathBuf::from(ws["workspaceDir"].as_str().unwrap());
    // Another project lists the same repo.
    let other_root = data.join("other");
    fs::create_dir_all(&other_root).unwrap();
    let other = workspaces::create(&data, Some("Other"), &[json!(s(&repo)), json!(s(&other_root))], Some(&s(&other_root))).unwrap();
    let other_dir = PathBuf::from(other["workspaceDir"].as_str().unwrap());

    let made = threads::create_thread(&dir, "Dodge", Some("claude"), &[s(&repo)], false, false, false, &Map::new()).unwrap();
    let id = made["id"].as_str().unwrap().to_string();
    threads::update_thread(&dir, &id, |r| {
        threads::edited(r, |m| {
            m.insert("repoRoles".into(), json!({normalize_folder(&s(&repo)): "checkout"}));
            m.insert("worktrees".into(), json!([{"folder": s(&repo), "path": s(&wt), "branch": "t1"}]));
        })
    })
    .unwrap();
    let untouched = threads::create_thread(&other_dir, "Elsewhere", Some("claude"), &[s(&other_root)], false, false, false, &Map::new()).unwrap();
    assert_eq!(threads_within(&data, &s(&root)), vec![(dir.clone(), id.clone())]);

    let planned = plan(&data, &s(&dir), &s(&root), "Arcade").unwrap();
    let (told, not_followed) = rename(&data, &s(&dir), &planned, Some("Arcade".into())).unwrap();
    assert!(not_followed.is_empty(), "{not_followed:?}");
    let new_root = projects.join("Arcade");
    let new_repo = new_root.join("dodge");

    // The folder moved, a link left at the old name.
    assert_eq!(fs::read_to_string(new_repo.join("game.js")).unwrap(), "play");
    assert!(fs::symlink_metadata(&root).unwrap().file_type().is_symlink());
    assert_eq!(fs::read_to_string(repo.join("game.js")).unwrap(), "play", "the old path still reaches it");

    // The project and the other one that lists the repo follow.
    assert_eq!(told["root"], json!(s(&new_root)), "{told}");
    assert_eq!(told["label"], "Arcade", "{told}");
    assert_eq!(workspaces::folders(&data, &dir), vec![s(&new_repo)]);
    assert_eq!(workspaces::folders(&data, &other_dir), vec![s(&new_repo), s(&other_root)]);

    // The thread's record, keys and all, and its worktree's marker.
    let record = threads::read_threads(&dir).unwrap().into_iter().find(|r| r["id"] == json!(id)).unwrap();
    assert_eq!(record["folders"], json!([s(&new_repo)]));
    assert_eq!(record["repoRoles"], json!({normalize_folder(&s(&new_repo)): "checkout"}));
    assert_eq!(record["worktrees"][0]["folder"], json!(s(&new_repo)));
    assert_eq!(worktrees::read_marker(&wt).unwrap()["repo"], json!(s(&new_repo)));
    let other_record = threads::read_threads(&other_dir).unwrap();
    assert_eq!(other_record[0]["folders"], untouched["folders"], "a thread elsewhere is left");

    // git's links go both ways again, through the new name.
    let gitdir = fs::read_to_string(wt.join(".git")).unwrap();
    assert!(gitdir.contains("Arcade"), "the worktree points at the new name: {gitdir}");
    let listed = worktrees::git(&s(&new_repo), &["worktree", "list", "--porcelain"], None);
    assert!(listed.stdout.contains(&s(&wt)) || listed.stdout.contains("dodge-t1"), "{}", listed.stdout);
    let status = worktrees::git(&s(&wt), &["status", "--porcelain"], None);
    assert!(status.ok, "{}", status.stderr);
    let _ = fs::remove_dir_all(&data);
}

#[cfg(unix)]
#[test]
fn what_does_not_follow_a_moved_folder_is_told_not_dropped() {
    use std::os::unix::fs::PermissionsExt;
    let data = scratch("partial");
    let root = data.join("projects").join("Games");
    let repo = root.join("dodge");
    fs::create_dir_all(&repo).unwrap();
    let ws = workspaces::create(&data, Some("Games"), &[json!(s(&repo))], Some(&s(&root))).unwrap();
    let dir = PathBuf::from(ws["workspaceDir"].as_str().unwrap());
    // A worktree whose marker cannot be written.
    let wt = data.join("wt").join("dodge-t1");
    fs::create_dir_all(&wt).unwrap();
    let marker = wt.join(worktrees::MARKER_FILE);
    fs::write(&marker, json!({"repo": s(&repo), "thread": "t-1"}).to_string()).unwrap();
    fs::set_permissions(&marker, fs::Permissions::from_mode(0o444)).unwrap();
    if fs::OpenOptions::new().write(true).open(&marker).is_ok() {
        // Root writes a read-only file, so nothing would fail.
        let _ = fs::remove_dir_all(&data);
        return;
    }
    let made = threads::create_thread(&dir, "Dodge", Some("claude"), &[s(&repo)], false, false, false, &Map::new()).unwrap();
    let id = made["id"].as_str().unwrap().to_string();
    threads::update_thread(&dir, &id, |r| {
        threads::edited(r, |m| {
            m.insert("worktrees".into(), json!([{"folder": s(&repo), "path": s(&wt), "branch": "t1"}]));
        })
    })
    .unwrap();

    let planned = plan(&data, &s(&dir), &s(&root), "Arcade").unwrap();
    let (told, not_followed) = rename(&data, &s(&dir), &planned, None).unwrap();
    // The folder moved and the rest followed as far as it could.
    assert_eq!(told["root"], json!(s(&data.join("projects").join("Arcade"))), "{told}");
    assert_eq!(not_followed.len(), 1, "{not_followed:?}");
    assert!(not_followed[0].contains(&s(&wt)) && not_followed[0].contains("marker"), "{not_followed:?}");
    fs::set_permissions(&marker, fs::Permissions::from_mode(0o644)).unwrap();
    let _ = fs::remove_dir_all(&data);
}

#[test]
fn a_trust_answer_carries_to_the_new_name() {
    let data = scratch("trust");
    let old = data.join("Games");
    fs::create_dir_all(old.join("dodge")).unwrap();
    crate::folder_trust::set(&data, &s(&old.join("dodge")), true).unwrap();
    let new = data.join("Arcade");
    fs::rename(&old, &new).unwrap();
    leave_link(&s(&old), &s(&new)).unwrap();
    crate::folder_trust::carry(&data, &s(&old), &s(&new)).unwrap();
    let listed = crate::folder_trust::list(&data, Vec::new()).to_string();
    let real_new = crate::folder_trust::canonical(&s(&new));
    assert!(listed.contains(&format!("{real_new}/dodge")), "{listed}");
    assert!(listed.contains(&s(&old.join("dodge"))), "the old answer stays, as the link does: {listed}");
    let _ = fs::remove_dir_all(&data);
}
