// A measured before and after of a worktree's dependency install on a real
// repo: `CS_BENCH_REPO` is a checkout whose `<CS_BENCH_DIR>` (default
// `client`) has an installed `node_modules`. The repo is cloned into
// `CS_BENCH_SCRATCH` (default the temp folder), its installed folder cloned
// in, a worktree cut, and the engine's install timed there, with the disk
// it took. Ignored: run with
//   CS_BENCH_REPO=~/src/command-slate cargo test --test worktree_clone_bench -- --ignored --nocapture

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Instant;

fn git(dir: &Path, args: &[&str]) {
    let ok = Command::new("git").args(args).current_dir(dir).status().expect("git runs").success();
    assert!(ok, "git {args:?}");
}

/// Bytes the volume holding [path] has in use.
#[cfg(unix)]
fn used(path: &Path) -> u64 {
    use std::os::unix::ffi::OsStrExt;
    let c = std::ffi::CString::new(path.as_os_str().as_bytes()).unwrap();
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    assert_eq!(unsafe { libc::statvfs(c.as_ptr(), &mut st) }, 0);
    (st.f_blocks as u64 - st.f_bfree as u64) * st.f_frsize as u64
}

#[cfg(not(unix))]
fn used(_: &Path) -> u64 {
    0
}

/// The engine's install, as a setup card's "Install packages" runs it, in
/// `CS_INSTALL_DIR` (a folder of a linked worktree): cloned from the main
/// checkout when it can be.
#[test]
#[ignore]
fn install_in_a_real_worktree() {
    let Ok(dir) = std::env::var("CS_INSTALL_DIR") else {
        eprintln!("CS_INSTALL_DIR is not set");
        return;
    };
    let started = Instant::now();
    let note = cs_engine::worktree_setup::install_dependencies(&dir);
    println!("{dir}: {:.2} s, note {note:?}", started.elapsed().as_secs_f64());
}

/// Five worktrees of `CS_BENCH_REPO` set up at once through the engine's
/// install (two whose lockfile matches, cloned; three whose lockfile
/// differs, real `npm ci`), on the setup queue capped at `CS_BENCH_CAP`
/// (default 2). Prints the wall time, each worktree's time, the most `npm`
/// processes seen at once and their nice, the disk taken, and how much a
/// normal-priority CPU probe (a stand-in for an agent at work) slowed down.
#[cfg(unix)]
#[test]
#[ignore]
fn five_real_worktrees_at_once_through_the_setup_queue() {
    let Ok(repo) = std::env::var("CS_BENCH_REPO") else {
        eprintln!("CS_BENCH_REPO is not set");
        return;
    };
    let sub = std::env::var("CS_BENCH_DIR").unwrap_or_else(|_| "client".into());
    let cap: usize = std::env::var("CS_BENCH_CAP").ok().and_then(|c| c.parse().ok()).unwrap_or(2);
    let base = std::env::var("CS_BENCH_SCRATCH").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir());
    let root = base.join(format!("cs-queue-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("settings.json"), format!("{{\"setupConcurrency\": {cap}}}")).unwrap();
    cs_engine::setup_queue::set_data_root(&root.to_string_lossy());
    let main = root.join("main");
    git(&root, &["clone", "-q", "--local", "--no-hardlinks", &repo, &main.to_string_lossy()]);
    let installed = Path::new(&repo).join(&sub).join("node_modules");
    cs_engine::cow_clone::clone_tree(&installed, &main.join(&sub).join("node_modules")).expect("this volume clones");
    let mut dirs = Vec::new();
    for i in 0..5 {
        let wt = root.join(format!("wt-{i}"));
        git(&main, &["worktree", "add", "-q", "--detach", &wt.to_string_lossy()]);
        if i >= 2 {
            let lock = wt.join(&sub).join("package-lock.json");
            let mut text = std::fs::read_to_string(&lock).unwrap();
            text.push('\n');
            std::fs::write(&lock, text).unwrap();
        }
        dirs.push(wt.join(&sub));
    }
    let done = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    // The most `npm ci` processes at once (npm retitles itself so), and the lowest nice any had.
    let watcher = {
        let done = done.clone();
        std::thread::spawn(move || {
            let (mut most, mut least_nice) = (0, i32::MAX);
            while !done.load(std::sync::atomic::Ordering::SeqCst) {
                let out = Command::new("ps").args(["-axo", "nice=,args="]).output().unwrap();
                let text = String::from_utf8_lossy(&out.stdout);
                let npm: Vec<i32> = text
                    .lines()
                    .filter_map(|l| {
                        let (nice, args) = l.trim().split_once(' ')?;
                        args.trim().starts_with("npm ci").then(|| nice.parse().ok())?
                    })
                    .collect();
                most = most.max(npm.len());
                least_nice = npm.iter().copied().fold(least_nice, i32::min);
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            (most, least_nice)
        })
    };
    // A stand-in for an agent at work: a fixed piece of CPU work at normal
    // priority, timed again and again; its slowdown is what setup costs it.
    let probe = |stop: std::sync::Arc<std::sync::atomic::AtomicBool>| {
        std::thread::spawn(move || {
            let mut times = Vec::new();
            while !stop.load(std::sync::atomic::Ordering::SeqCst) {
                let t = Instant::now();
                let mut x: u64 = 1;
                for i in 0..30_000_000u64 {
                    x = x.wrapping_mul(6364136223846793005).wrapping_add(i);
                }
                std::hint::black_box(x);
                times.push(t.elapsed().as_secs_f64() * 1000.0);
            }
            times.sort_by(|a, b| a.partial_cmp(b).unwrap());
            times
        })
    };
    let idle_stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let idle = probe(idle_stop.clone());
    std::thread::sleep(std::time::Duration::from_secs(3));
    idle_stop.store(true, std::sync::atomic::Ordering::SeqCst);
    let idle = idle.join().unwrap();
    let busy = probe(done.clone());
    let before = used(&root);
    let started = Instant::now();
    let runs: Vec<_> = dirs
        .iter()
        .enumerate()
        .map(|(i, dir)| {
            let dir = dir.to_string_lossy().into_owned();
            std::thread::spawn(move || {
                let note = cs_engine::worktree_setup::install_dependencies(&dir);
                (i, started.elapsed().as_secs_f64(), note)
            })
        })
        .collect();
    let mut results: Vec<_> = runs.into_iter().map(|r| r.join().unwrap()).collect();
    let wall = started.elapsed().as_secs_f64();
    done.store(true, std::sync::atomic::Ordering::SeqCst);
    let (most, least_nice) = watcher.join().unwrap();
    let busy = busy.join().unwrap();
    let mib = used(&root).saturating_sub(before) as f64 / (1024.0 * 1024.0);
    results.sort_by_key(|r| r.0);
    let at = |t: &[f64], q: f64| t[((t.len() - 1) as f64 * q) as usize];
    println!("cap {cap}: wall {wall:.2} s, most npm ci at once {most} (nice >= {least_nice}), disk {mib:.0} MiB");
    println!(
        "  probe ms: idle median {:.0}; during setup median {:.0}, p90 {:.0}, worst {:.0} ({} runs)",
        at(&idle, 0.5),
        at(&busy, 0.5),
        at(&busy, 0.9),
        busy.last().unwrap(),
        busy.len()
    );
    for (i, secs, note) in &results {
        let how = if *i < 2 { "lockfile matches" } else { "lockfile differs" };
        println!("  wt-{i} ({how}): done at {secs:.2} s, note {note:?}");
        assert!(dirs[*i].join("node_modules").is_dir(), "wt-{i}: {note:?}");
    }
    assert!(most <= cap, "{most} npm ci ran at once with a cap of {cap}");
    for i in 0..5 {
        git(&main, &["worktree", "remove", "--force", &root.join(format!("wt-{i}")).to_string_lossy()]);
    }
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
#[ignore]
fn clone_versus_install_on_a_real_repo() {
    let Ok(repo) = std::env::var("CS_BENCH_REPO") else {
        eprintln!("CS_BENCH_REPO is not set");
        return;
    };
    let sub = std::env::var("CS_BENCH_DIR").unwrap_or_else(|_| "client".into());
    let base = std::env::var("CS_BENCH_SCRATCH").map(PathBuf::from).unwrap_or_else(|_| std::env::temp_dir());
    let root = base.join(format!("cs-clone-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).unwrap();
    let main = root.join("main");
    git(&root, &["clone", "-q", "--local", "--no-hardlinks", &repo, &main.to_string_lossy()]);
    // The main checkout's install, as the operator has it (cloned in, so the bench costs no disk).
    let installed = Path::new(&repo).join(&sub).join("node_modules");
    cs_engine::cow_clone::clone_tree(&installed, &main.join(&sub).join("node_modules")).expect("this volume clones");

    let mut report = Vec::new();
    for (label, prepare) in [("clone (lockfile matches)", None), ("install (lockfile differs)", Some(()))] {
        let wt = root.join(format!("wt-{}", report.len()));
        git(&main, &["worktree", "add", "-q", "--detach", &wt.to_string_lossy()]);
        let dir = wt.join(&sub);
        if prepare.is_some() {
            // One byte more: the same packages, but no longer byte for byte the main checkout's.
            let lock = dir.join("package-lock.json");
            let mut text = std::fs::read_to_string(&lock).unwrap();
            text.push('\n');
            std::fs::write(&lock, text).unwrap();
        }
        let before = used(&root);
        let started = Instant::now();
        let note = cs_engine::worktree_setup::install_dependencies(&dir.to_string_lossy());
        let secs = started.elapsed().as_secs_f64();
        let mib = used(&root).saturating_sub(before) as f64 / (1024.0 * 1024.0);
        assert!(dir.join("node_modules").is_dir(), "{label}: {note:?}");
        report.push(format!("{label}: {secs:.2} s, {mib:.0} MiB, note {note:?}"));
    }
    for line in &report {
        println!("{line}");
    }
    let _ = std::fs::remove_dir_all(&root);
}
