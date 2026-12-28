use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cs-thread-move-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

const WHO: [(&str, &str); 4] = [("GIT_AUTHOR_NAME", "t"), ("GIT_AUTHOR_EMAIL", "t@t"), ("GIT_COMMITTER_NAME", "t"), ("GIT_COMMITTER_EMAIL", "t@t")];

fn sh(dir: &Path, args: &[&str]) -> String {
    let out = std::process::Command::new("git").args(args).current_dir(dir).envs(WHO).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

/// An origin (a local bare repo: nothing is pushed anywhere real) with one
/// commit on main, and a clone of it on each computer.
fn repos(root: &Path, name: &str) -> (PathBuf, PathBuf, PathBuf) {
    let origin = root.join(format!("{name}.git"));
    fs::create_dir_all(&origin).unwrap();
    sh(&origin, &["init", "--quiet", "--bare", "-b", "main"]);
    let seed = root.join(format!("seed-{name}"));
    fs::create_dir_all(&seed).unwrap();
    sh(&seed, &["init", "--quiet", "-b", "main"]);
    fs::write(seed.join("a.txt"), "one\n").unwrap();
    sh(&seed, &["add", "."]);
    sh(&seed, &["commit", "--quiet", "-m", "one"]);
    sh(&seed, &["remote", "add", "origin", &origin.to_string_lossy()]);
    sh(&seed, &["push", "--quiet", "origin", "main"]);
    let (here, there) = (root.join(format!("a-{name}")), root.join(format!("b-{name}")));
    for clone in [&here, &there] {
        sh(root, &["clone", "--quiet", &origin.to_string_lossy(), &clone.to_string_lossy()]);
        sh(clone, &["config", "user.name", "t"]);
        sh(clone, &["config", "user.email", "t@t"]);
    }
    (origin, here, there)
}

/// A computer: its data root (worktrees under it) and a space.
struct Side {
    data: PathBuf,
    ws: PathBuf,
}

fn side(root: &Path, name: &str) -> Side {
    let data = root.join(format!("data-{name}"));
    let ws = root.join(format!("ws-{name}"));
    fs::create_dir_all(&ws).unwrap();
    fs::create_dir_all(&data).unwrap();
    let wt = root.join(format!("wt-{name}"));
    fs::write(data.join("settings.json"), json!({"worktreesRoot": wt.to_string_lossy()}).to_string()).unwrap();
    Side { data, ws }
}

/// A thread on [s] with a worktree of [clone] on [branch], one commit on it,
/// and its record; [extra] goes on the record.
fn thread_with_worktree(root: &Path, s: &Side, clone: &Path, branch: &str, title: &str, extra: Value) -> (String, PathBuf) {
    let tree = root.join(format!("tree-{}", branch.replace('/', "-")));
    sh(clone, &["worktree", "add", "--quiet", "-b", branch, &tree.to_string_lossy()]);
    fs::write(tree.join(format!("{}.txt", branch.replace('/', "-"))), "committed\n").unwrap();
    sh(&tree, &["add", "."]);
    sh(&tree, &["commit", "--quiet", "-m", "work"]);
    let id = threads::fresh_thread_id(&s.ws).unwrap();
    let now = threads::dart_local_now();
    let worktree = json!({"folder": clone.to_string_lossy(), "path": tree.to_string_lossy(), "branch": branch});
    let record = threads::edited(threads::new_record(&id, title, Some("claude"), &[clone.to_string_lossy().into_owned()], &now), |r| {
        r.insert("worktrees".into(), json!([worktree]));
        if let Some(more) = extra.as_object() {
            for (k, v) in more {
                r.insert(k.clone(), v.clone());
            }
        }
    });
    threads::insert_record(&s.ws, record).unwrap();
    (id, tree)
}

fn say(s: &Side, id: &str, text: &str) {
    let chat = threads::resolve_chat(&s.ws, id).unwrap();
    fs::create_dir_all(chat.transcript().parent().unwrap()).unwrap();
    let said = json!({"v": 1, "ts": "2026-12-06T10:00:00.000Z", "provider": "claude", "kind": "turn", "role": "user", "text": text, "id": "u1"});
    fs::write(chat.transcript(), format!("{said}\n")).unwrap();
}

fn carry(from: &Side, to: &Side, move_id: &str) {
    let mut offset = 0;
    loop {
        let (bytes, size) = read_piece(&from.data, move_id, offset).unwrap();
        offset = put_piece(&to.data, move_id, offset, &bytes).unwrap();
        if offset >= size {
            break;
        }
    }
}

fn record(s: &Side, id: &str) -> Value {
    threads::read_threads(&s.ws).unwrap().into_iter().find(|r| field(r, "id") == id).unwrap()
}

fn idle(_: &str) -> bool {
    false
}

fn no_hold(_: &str) -> Box<dyn std::any::Any + Send> {
    Box::new(())
}

#[test]
fn a_coordinator_moves_with_its_sub_threads_their_branches_and_uncommitted_work() {
    let root = scratch("whole");
    let (origin, here, there) = repos(&root, "app");
    let (a, b) = (side(&root, "a"), side(&root, "b"));

    // A coordinator on feature/lead with a staged and an untracked change, and a
    // sub-thread on worktrees of its own with a change not committed.
    let (lead, lead_tree) =
        thread_with_worktree(&root, &a, &here, "feature/lead", "Lead the work", json!({"coordinator": true, "pinned": true, "ticket": "GA-7"}));
    fs::write(lead_tree.join("staged.txt"), "staged\n").unwrap();
    sh(&lead_tree, &["add", "staged.txt"]);
    fs::write(lead_tree.join("draft.txt"), "draft\n").unwrap();
    let (sub, sub_tree) = thread_with_worktree(&root, &a, &here, "feature/sub", "Do a part", json!({"parentId": lead, "ownWorktrees": true}));
    fs::write(sub_tree.join("sub-draft.txt"), "sub draft\n").unwrap();
    threads::update_thread(&a.ws, &lead, |r| threads::edited(r, |m| drop(m.insert("landOrder".into(), json!([sub]))))).unwrap();
    say(&a, &lead, "lead it");
    say(&a, &sub, "do the part");
    crate::side_chats::put_carried(&a.ws, &lead, &[json!({"id": "sc-1", "title": "Why?", "createdAt": "x", "updatedAt": "x", "exchanges": [{"id": "x-1", "question": "Why?", "answer": "Because.", "state": "answered"}]})]).unwrap();

    // The plan names both threads, both worktrees, and what stays behind.
    let plan_now = plan(&a.ws, &lead, &idle).unwrap();
    assert_eq!(plan_now.ids(), [lead.clone(), sub.clone()]);
    let summary = plan_now.summary();
    assert_eq!(summary["repos"].as_array().unwrap().len(), 2);
    assert!(summary["repos"].as_array().unwrap().iter().all(|r| r["uncommitted"] == true));
    assert!(!summary["leftBehind"].as_array().unwrap().is_empty());

    // A: the uncommitted work becomes a WIP commit on each branch, and the records say they are moving.
    let prepared = prepare(&a.data, &a.ws, &lead, "Studio Mac", &idle).unwrap();
    assert_eq!(sh(&lead_tree, &["log", "-1", "--format=%s"]), wip_subject("Studio Mac"));
    assert_eq!(sh(&lead_tree, &["status", "--porcelain"]), "");
    assert_eq!(record(&a, &lead)[MOVING]["moveId"], prepared.move_id.as_str());
    assert_eq!(record(&a, &sub)[MOVING]["moveId"], prepared.move_id.as_str());
    // A second move of the same thread waits for this one.
    assert!(plan(&a.ws, &lead, &idle).is_err());

    // The package crosses; the branches go through origin.
    carry(&a, &b, &prepared.move_id);
    let to_push = pushes(&a.data, &prepared.move_id).unwrap();
    assert_eq!(to_push.len(), 2);
    assert!(to_push.iter().all(|p| p.on_origin.is_none()));
    let pushed = push(&a.data, &prepared.move_id).unwrap();
    assert_eq!(pushed.len(), 2);
    let lead_head = sh(&lead_tree, &["rev-parse", "HEAD"]);
    assert_eq!(sh(&origin, &["rev-parse", "refs/heads/feature/lead"]), lead_head);
    assert!(pushes(&a.data, &prepared.move_id).unwrap().is_empty());

    // B: fetched from origin, a worktree on each branch, records linked back.
    let url = crate::environments::normalize_remote_url(&origin.to_string_lossy());
    let folders = vec![(url, there.to_string_lossy().into_owned())];
    let imported = import(&b.data, &b.ws, &prepared.move_id, &folders, "Desk Linux", &no_hold).unwrap();
    assert_eq!(imported.records.len(), 2);
    let (new_lead, new_sub) = (imported.ids[0].1.clone(), imported.ids[1].1.clone());
    assert_eq!(imported.ids[0].0, lead);
    let lead_there = record(&b, &new_lead);
    assert_eq!(lead_there["movedFrom"]["computer"], "Desk Linux");
    assert_eq!(lead_there["movedFrom"]["threadId"], lead.as_str());
    assert_eq!(lead_there["title"], "Lead the work");
    assert_eq!(lead_there["pinned"], true);
    assert_eq!(lead_there["ticket"], "GA-7");
    assert_eq!(lead_there["coordinator"], true);
    assert_eq!(lead_there["landOrder"], json!([new_sub]));
    assert!(lead_there.get(MOVING).is_none());
    let sub_there = record(&b, &new_sub);
    assert_eq!(sub_there["parentId"], new_lead.as_str());
    assert_eq!(sub_there["ownWorktrees"], true);
    let w = &lead_there["worktrees"][0];
    assert_eq!(field(w, "branch"), "feature/lead");
    let new_tree = PathBuf::from(field(w, "path"));
    assert_eq!(fs::read_to_string(new_tree.join("draft.txt")).unwrap(), "draft\n");
    assert_eq!(fs::read_to_string(new_tree.join("staged.txt")).unwrap(), "staged\n");
    assert_eq!(sh(&new_tree, &["rev-parse", "HEAD"]), lead_head);
    let sub_tree_there = PathBuf::from(field(&sub_there["worktrees"][0], "path"));
    assert_eq!(fs::read_to_string(sub_tree_there.join("sub-draft.txt")).unwrap(), "sub draft\n");
    // The conversation came, marked with where from; the side chat too.
    let text = fs::read_to_string(threads::resolve_chat(&b.ws, &new_lead).unwrap().transcript()).unwrap();
    assert!(text.contains("lead it") && text.contains("Moved from Desk Linux"));
    let chats = crate::side_chats::list(&b.ws, &new_lead, &|_| false).unwrap();
    assert_eq!(chats[0]["exchanges"][0]["answer"], "Because.");
    assert!(!b.data.join("moves").join(format!("{}.json", prepared.move_id)).exists());

    // A lets go: archived as moved, pointing at B, its worktrees handed to the cleanup.
    let finished = finish(&a.data, &a.ws, &prepared.move_id, "Desk Linux", &imported.ids).unwrap();
    assert_eq!(finished.thread_ids, [lead.clone(), sub.clone()]);
    assert_eq!(finished.worktrees.len(), 2);
    let left = record(&a, &lead);
    assert!(left.get("archivedAt").is_some_and(|a| !a.is_null()));
    assert_eq!(left["movedTo"]["threadId"], new_lead.as_str());
    assert_eq!(left["movedTo"]["computer"], "Desk Linux");
    assert!(left.get(MOVING).is_none());
    assert_eq!(record(&a, &sub)["movedTo"]["threadId"], new_sub.as_str());
    assert!(record(&a, &sub).get("archivedAt").is_some_and(|a| !a.is_null()));
    assert!(read_journal(&a.data, &prepared.move_id).is_err());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cancelling_before_the_push_takes_the_wip_commit_back_with_the_index_as_it_was() {
    let root = scratch("abort");
    let (origin, here, _) = repos(&root, "app");
    let a = side(&root, "a");
    let (id, tree) = thread_with_worktree(&root, &a, &here, "feature/x", "X", json!({}));
    let head = sh(&tree, &["rev-parse", "HEAD"]);
    fs::write(tree.join("staged.txt"), "s\n").unwrap();
    sh(&tree, &["add", "staged.txt"]);
    fs::write(tree.join("loose.txt"), "l\n").unwrap();
    let status = sh(&tree, &["status", "--porcelain"]);

    let prepared = prepare(&a.data, &a.ws, &id, "Elsewhere", &idle).unwrap();
    assert_ne!(sh(&tree, &["rev-parse", "HEAD"]), head);
    let undone = abort(&a.data, &a.ws, &prepared.move_id).unwrap();
    assert_eq!(undone["undone"], json!(["a-app"]));
    assert_eq!(undone["kept"], json!([]));
    assert_eq!(sh(&tree, &["rev-parse", "HEAD"]), head);
    assert_eq!(sh(&tree, &["status", "--porcelain"]), status);
    assert!(record(&a, &id).get(MOVING).is_none());
    assert!(record(&a, &id).get("archivedAt").is_none_or(Value::is_null));
    // Nothing reached origin.
    assert!(sh(&origin, &["for-each-ref", "refs/heads/feature"]).is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn cancelling_after_the_push_keeps_the_commit_origin_has() {
    let root = scratch("abort-pushed");
    let (_, here, _) = repos(&root, "app");
    let a = side(&root, "a");
    let (id, tree) = thread_with_worktree(&root, &a, &here, "feature/y", "Y", json!({}));
    fs::write(tree.join("loose.txt"), "l\n").unwrap();
    let prepared = prepare(&a.data, &a.ws, &id, "Elsewhere", &idle).unwrap();
    push(&a.data, &prepared.move_id).unwrap();
    let wip = sh(&tree, &["rev-parse", "HEAD"]);
    let undone = abort(&a.data, &a.ws, &prepared.move_id).unwrap();
    assert_eq!(undone["undone"], json!([]));
    assert!(undone["kept"][0].as_str().unwrap().contains("on origin"));
    assert_eq!(sh(&tree, &["rev-parse", "HEAD"]), wip);
    assert!(record(&a, &id).get(MOVING).is_none());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn an_import_before_the_push_landed_makes_nothing_and_the_source_goes_on() {
    let root = scratch("unpushed");
    let (origin, here, there) = repos(&root, "app");
    let (a, b) = (side(&root, "a"), side(&root, "b"));
    let (id, tree) = thread_with_worktree(&root, &a, &here, "feature/z", "Z", json!({}));
    fs::write(tree.join("loose.txt"), "l\n").unwrap();
    let prepared = prepare(&a.data, &a.ws, &id, "B", &idle).unwrap();
    carry(&a, &b, &prepared.move_id);
    let url = crate::environments::normalize_remote_url(&origin.to_string_lossy());
    let folders = vec![(url, there.to_string_lossy().into_owned())];
    // Not pushed: origin has no such branch.
    assert!(import(&b.data, &b.ws, &prepared.move_id, &folders, "A", &no_hold).is_err());
    assert!(threads::read_threads(&b.ws).unwrap().is_empty());
    // Finishing is refused too: nothing here is let go before the push.
    assert!(finish(&a.data, &a.ws, &prepared.move_id, "B", &[(id.clone(), "t-x".into())]).is_err());
    assert!(record(&a, &id).get("archivedAt").is_none_or(Value::is_null));
    abort(&a.data, &a.ws, &prepared.move_id).unwrap();
    assert_eq!(fs::read_to_string(tree.join("loose.txt")).unwrap(), "l\n");
    assert_eq!(sh(&tree, &["status", "--porcelain"]), "?? loose.txt");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn two_moves_begun_at_once_are_one_move() {
    let root = scratch("race");
    let (_, here, _) = repos(&root, "app");
    let a = side(&root, "a");
    let (id, tree) = thread_with_worktree(&root, &a, &here, "feature/r", "R", json!({}));
    fs::write(tree.join("loose.txt"), "l\n").unwrap();
    let begun: Vec<_> = std::thread::scope(|s| {
        let both: Vec<_> = (0..2).map(|_| s.spawn(|| prepare(&a.data, &a.ws, &id, "B", &idle))).collect();
        both.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let (won, lost): (Vec<_>, Vec<_>) = begun.into_iter().partition(Result::is_ok);
    assert_eq!((won.len(), lost.len()), (1, 1));
    assert!(lost[0].as_ref().err().unwrap().1.contains("already being moved"));
    let move_id = &won[0].as_ref().ok().unwrap().move_id;
    assert_eq!(record(&a, &id)[MOVING]["moveId"], move_id.as_str());
    abort(&a.data, &a.ws, move_id).unwrap();
    assert_eq!(sh(&tree, &["status", "--porcelain"]), "?? loose.txt");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_worktree_worked_on_since_the_move_began_is_not_let_go() {
    let root = scratch("newer");
    let (_, here, _) = repos(&root, "app");
    let a = side(&root, "a");
    let (id, tree) = thread_with_worktree(&root, &a, &here, "feature/w", "W", json!({}));
    let prepared = prepare(&a.data, &a.ws, &id, "B", &idle).unwrap();
    push(&a.data, &prepared.move_id).unwrap();
    let ids = [(id.clone(), "t-x".to_string())];
    let refused = || finish(&a.data, &a.ws, &prepared.move_id, "B", &ids).err().unwrap().1;
    // Not committed, then committed: neither is on the other computer.
    fs::write(tree.join("later.txt"), "later\n").unwrap();
    assert!(refused().contains("changed since the move began"));
    sh(&tree, &["add", "."]);
    sh(&tree, &["commit", "--quiet", "-m", "later"]);
    assert!(refused().contains("changed since the move began"));
    assert!(open(&record(&a, &id)));
    assert_eq!(fs::read_to_string(tree.join("later.txt")).unwrap(), "later\n");
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn an_import_with_a_repo_it_has_no_clone_of_takes_back_what_it_made() {
    let root = scratch("partial");
    let (origin, here, there) = repos(&root, "app");
    let (_, here2, _) = repos(&root, "lib");
    let (a, b) = (side(&root, "a"), side(&root, "b"));
    let (lead, _) = thread_with_worktree(&root, &a, &here, "feature/one", "One", json!({"coordinator": true}));
    let (_sub, _) = thread_with_worktree(&root, &a, &here2, "feature/two", "Two", json!({"parentId": lead, "ownWorktrees": true}));
    let prepared = prepare(&a.data, &a.ws, &lead, "B", &idle).unwrap();
    push(&a.data, &prepared.move_id).unwrap();
    carry(&a, &b, &prepared.move_id);
    // Only app is cloned on B.
    let url = crate::environments::normalize_remote_url(&origin.to_string_lossy());
    let folders = vec![(url, there.to_string_lossy().into_owned())];
    let refused = import(&b.data, &b.ws, &prepared.move_id, &folders, "A", &no_hold).err().unwrap();
    assert!(refused.1.contains("lib"), "{}", refused.1);
    assert!(threads::read_threads(&b.ws).unwrap().is_empty());
    assert!(sh(&there, &["worktree", "list", "--porcelain"]).lines().filter(|l| l.starts_with("worktree ")).count() == 1);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn dropping_an_import_takes_its_threads_and_worktrees_away() {
    let root = scratch("drop");
    let (origin, here, there) = repos(&root, "app");
    let (a, b) = (side(&root, "a"), side(&root, "b"));
    let (id, _) = thread_with_worktree(&root, &a, &here, "feature/d", "D", json!({}));
    let prepared = prepare(&a.data, &a.ws, &id, "B", &idle).unwrap();
    push(&a.data, &prepared.move_id).unwrap();
    carry(&a, &b, &prepared.move_id);
    let url = crate::environments::normalize_remote_url(&origin.to_string_lossy());
    let imported = import(&b.data, &b.ws, &prepared.move_id, &[(url, there.to_string_lossy().into_owned())], "A", &no_hold).unwrap();
    let path = field(&imported.records[0]["worktrees"][0], "path").to_string();
    drop_imported(&b.ws, &[imported.ids[0].1.clone()]);
    assert!(threads::read_threads(&b.ws).unwrap().is_empty());
    assert!(!Path::new(&path).exists());
    assert!(threads::closed_threads(&b.ws).is_empty());
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn what_cannot_move_is_refused_with_why() {
    let root = scratch("refused");
    let (_, here, _) = repos(&root, "app");
    let a = side(&root, "a");
    let (lead, _) = thread_with_worktree(&root, &a, &here, "feature/l", "Lead", json!({"coordinator": true}));
    let (sub, _) = thread_with_worktree(&root, &a, &here, "feature/s", "Sub", json!({"parentId": lead, "ownWorktrees": true}));
    // A sub-thread alone.
    let why = plan(&a.ws, &sub, &idle).err().unwrap().1;
    assert!(why.contains("moves with its orchestrator") && why.contains("Lead"), "{why}");
    // A thread (or one of its sub-threads) on a turn.
    let busy = |id: &str| id == sub;
    let refused = plan(&a.ws, &lead, &busy).err().unwrap();
    assert_eq!(refused.0, ERROR_CHAT_UNAVAILABLE);
    assert!(refused.1.contains("Sub"));
    // A repo with no remote.
    let bare = root.join("no-remote");
    fs::create_dir_all(&bare).unwrap();
    sh(&bare, &["init", "--quiet", "-b", "main"]);
    fs::write(bare.join("a"), "a").unwrap();
    sh(&bare, &["add", "."]);
    sh(&bare, &["commit", "--quiet", "-m", "a"]);
    let (lone, _) = thread_with_worktree(&root, &a, &bare, "feature/n", "Lone", json!({}));
    assert!(plan(&a.ws, &lone, &idle).err().unwrap().1.contains("no git remote"));
    // Archived.
    threads::archive_thread(&a.ws, &lead, true).unwrap();
    assert!(plan(&a.ws, &lead, &idle).err().unwrap().1.contains("archived"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn a_branch_that_went_its_own_way_is_kept_and_the_work_takes_another_name() {
    let root = scratch("settle");
    let (_, here, _) = repos(&root, "app");
    let folder = here.to_string_lossy().into_owned();
    let main = sh(&here, &["rev-parse", "HEAD"]);
    sh(&here, &["branch", "fix/y", &main]);
    fs::write(here.join("d.txt"), "d\n").unwrap();
    sh(&here, &["add", "."]);
    sh(&here, &["commit", "--quiet", "-m", "d"]);
    let ahead = sh(&here, &["rev-parse", "HEAD"]);
    sh(&here, &["switch", "--quiet", "--detach", &main]);
    // Behind and free: fast-forwarded.
    assert_eq!(settle_branch(&folder, "fix/y", &ahead).unwrap(), "fix/y");
    assert_eq!(sh(&here, &["rev-parse", "fix/y"]), ahead);
    // Gone its own way: kept, and the work gets a name of its own.
    assert_eq!(settle_branch(&folder, "fix/y", &main).unwrap(), "fix/y-moved-2");
    assert_eq!(sh(&here, &["rev-parse", "fix/y"]), ahead);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn pieces_go_on_in_order_and_ids_are_checked() {
    let root = scratch("pieces");
    assert_eq!(put_piece(&root, "mv-1", 0, b"abc").unwrap(), 3);
    assert!(put_piece(&root, "mv-1", 1, b"x").is_err());
    assert_eq!(put_piece(&root, "mv-1", 3, b"de").unwrap(), 5);
    assert_eq!(read_piece(&root, "mv-1", 1).unwrap(), (b"bcde".to_vec(), 5));
    assert!(put_piece(&root, "../x", 0, b"a").is_err());
    assert!(read_piece(&root, "mv-2", 0).is_err());
    let _ = fs::remove_dir_all(&root);
}
