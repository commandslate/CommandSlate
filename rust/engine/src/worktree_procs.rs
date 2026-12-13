//! Processes left running inside a worktree: a dev server, watcher or
//! bundler whose run ended without them, still writing into the folder.
//! A delete that moved the folder aside under one would race it (a bundler
//! makes its cache again while the bytes go), so a delete, an archive and a
//! build clear stop them first: politely, then for good after [GRACE].
//!
//! Only processes the engine started count: its descendants, and whatever
//! carries [MARKER] in its environment, which the engine sets on itself at
//! start so every child inherits it. That finds a run's leftovers however
//! they were orphaned (re-parented to launchd, init, a `systemd --user`
//! subreaper, or left with a dead parent's pid on Windows). Anything the
//! operator started outside the app (a tmux server, `code .`, a `nohup`'d
//! server, a terminal shell `cd`'d into the worktree) lacks it and is never
//! touched; nor is a session the engine tracks, which the callers refuse
//! before reaching here.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

use crate::worktrees::within;

/// Set in the engine's own environment at start (and on every child it
/// gives a fresh environment), so a process carrying it was started by
/// CommandSlate.
pub const MARKER: &str = "COMMANDSLATE_ENGINE_CHILD";

/// How long a stopped process has to exit before it is killed.
const GRACE: Duration = Duration::from_secs(3);

/// How often the exit is checked meanwhile.
const POLL: Duration = Duration::from_millis(150);

/// One process a worktree delete may stop.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proc {
    pub pid: i64,
    pub name: String,
    pub cwd: String,
}

/// Every process the engine may stop, with its working folder: its own
/// descendants and processes carrying [MARKER], never itself or a process
/// it descends from.
/// Empty where the table cannot be read.
pub fn snapshot() -> Vec<Proc> {
    let Ok(mut system) = System::new() else { return Vec::new() };
    let kind = ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always).with_environ(UpdateKind::Always).without_tasks();
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, kind);
    let parents: HashMap<i64, i64> = system.processes().iter().map(|(pid, p)| (pid_of(*pid), p.parent().map_or(0, pid_of))).collect();
    let me = i64::from(std::process::id());
    let mut out: Vec<Proc> = system
        .processes()
        .iter()
        .filter_map(|(pid, p)| {
            let pid = pid_of(*pid);
            let cwd = p.cwd()?.to_string_lossy().into_owned();
            (!cwd.is_empty() && stoppable(pid, me, &parents, marked(p.environ()))).then(|| Proc {
                pid,
                name: p.name().to_string_lossy().into_owned(),
                cwd,
            })
        })
        .collect();
    out.sort_by_key(|p| p.pid);
    out
}

fn pid_of(pid: Pid) -> i64 {
    i64::from(pid.as_u32())
}

/// Whether [environ] carries [MARKER].
fn marked(environ: &[std::ffi::OsString]) -> bool {
    let prefix = format!("{MARKER}=");
    environ.iter().any(|e| e.to_string_lossy().starts_with(&prefix))
}

/// Whether [pid] is one of [me]'s descendants or [marked], and neither
/// [me] nor one of its ancestors. [parents] maps each pid to its parent.
fn stoppable(pid: i64, me: i64, parents: &HashMap<i64, i64>, marked: bool) -> bool {
    if pid <= 1 || pid == me {
        return false;
    }
    // Ancestors of the engine (its app, launchd) are never stopped.
    let mut at = me;
    for _ in 0..64 {
        match parents.get(&at) {
            Some(&parent) if parent == pid => return false,
            Some(&parent) if parent > 0 && parent != at => at = parent,
            _ => break,
        }
    }
    if marked {
        return true;
    }
    let mut at = pid;
    for _ in 0..64 {
        match parents.get(&at) {
            Some(&parent) if parent == me => return true,
            Some(&parent) if parent > 1 && parent != at => at = parent,
            _ => return false,
        }
    }
    false
}

/// Of [all] (a [snapshot]), the processes whose working folder is [dir] or inside it.
pub fn inside<'a>(all: &'a [Proc], dir: &str) -> Vec<&'a Proc> {
    let real = std::fs::canonicalize(dir).map_or_else(|_| dir.to_string(), |p| p.to_string_lossy().into_owned());
    all.iter().filter(|p| within(&p.cwd, dir) || within(&p.cwd, &real)).collect()
}

/// Stops every process [inside] [dir]: a terminate signal, then a kill for
/// whatever has not exited after [GRACE]. Returns how many were stopped.
pub fn stop_inside(dir: &str) -> usize {
    let all = snapshot();
    let targets: Vec<Proc> = inside(&all, dir).into_iter().cloned().collect();
    if targets.is_empty() {
        return 0;
    }
    for p in &targets {
        signal(p.pid, false);
    }
    let deadline = Instant::now() + GRACE;
    let mut left = targets.clone();
    while !left.is_empty() && Instant::now() < deadline {
        std::thread::sleep(POLL);
        left = still_running(&left);
    }
    for p in &left {
        signal(p.pid, true);
    }
    eprintln!("worktrees: stopped {} process(es) left running in {dir}", targets.len());
    targets.len()
}

/// Of [procs], those still running in the same folder: a pid reused since is not one of them.
fn still_running(procs: &[Proc]) -> Vec<Proc> {
    let now = snapshot();
    procs.iter().filter(|p| now.iter().any(|n| n.pid == p.pid && n.cwd == p.cwd)).cloned().collect()
}

#[cfg(unix)]
fn signal(pid: i64, kill: bool) {
    let sig = if kill { libc::SIGKILL } else { libc::SIGTERM };
    unsafe {
        libc::kill(pid as libc::pid_t, sig);
    }
}

#[cfg(windows)]
fn signal(pid: i64, _kill: bool) {
    // Windows has no polite stop for a console process: one forced end of its tree.
    crate::process::kill_tree(pid, true);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_descendants_and_marked_processes_are_stoppable_never_the_engine_or_its_ancestors() {
        // launchd 1 > app 10 > engine 20 > run 30 > vite 31; terminal 40 > shell 41;
        // a run's orphan 50 under launchd, 60 under a systemd --user subreaper 55,
        // 70 with a dead parent; the operator's tmux 80 and `code .` 90 under launchd.
        let parents: HashMap<i64, i64> =
            [(1, 0), (10, 1), (20, 10), (30, 20), (31, 30), (40, 1), (41, 40), (50, 1), (55, 1), (60, 55), (70, 999), (80, 1), (90, 1)]
                .into_iter()
                .collect();
        let marks = [50, 60, 70];
        for pid in [30, 31, 50, 60, 70] {
            assert!(stoppable(pid, 20, &parents, marks.contains(&pid)), "{pid}");
        }
        // The engine, its app, init, another app's child shell and the operator's own orphans stay.
        for pid in [1, 10, 20, 41, 55, 80, 90] {
            assert!(!stoppable(pid, 20, &parents, false), "{pid}");
        }
        // The engine's ancestors stay even should they carry the marker.
        assert!(!stoppable(10, 20, &parents, true));
    }

    #[test]
    fn the_marker_is_read_from_the_environment() {
        assert!(marked(&[format!("{MARKER}=1").into(), "PATH=/bin".into()]));
        assert!(!marked(&["PATH=/bin".into(), format!("X{MARKER}=1").into()]));
    }

    #[cfg(unix)]
    #[test]
    fn a_child_left_running_in_a_folder_is_stopped_and_one_elsewhere_is_not() {
        let base = std::env::temp_dir().join(format!("cs-procs-{}", std::process::id()));
        let (inside_dir, outside_dir) = (base.join("wt"), base.join("other"));
        std::fs::create_dir_all(&inside_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let spawn = |dir: &std::path::Path| std::process::Command::new("sleep").arg("30").current_dir(dir).spawn().unwrap();
        let (mut held, mut free) = (spawn(&inside_dir), spawn(&outside_dir));
        // The table may lag a fresh child by a moment.
        let dir = inside_dir.to_string_lossy().into_owned();
        let deadline = Instant::now() + Duration::from_secs(3);
        while inside(&snapshot(), &dir).is_empty() && Instant::now() < deadline {
            std::thread::sleep(POLL);
        }
        assert_eq!(stop_inside(&dir), 1);
        assert!(held.wait().is_ok());
        assert!(free.try_wait().unwrap().is_none(), "the one elsewhere still runs");
        let _ = free.kill();
        let _ = free.wait();
        let _ = std::fs::remove_dir_all(&base);
    }
}
