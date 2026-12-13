//! One queue, engine-wide, for the worktree setup work that costs: the
//! dependency installs a copy-on-write clone could not meet, and the repos'
//! setup commands. Each worktree's work is one job: its installs, then its
//! setup commands, in one slot, since the commands tend to need the
//! packages. At most [cap] jobs run at once, across every thread and repo,
//! first come first served, and their processes run at lowered priority, so
//! starting many threads never starves the agents already at work. Clones,
//! file copies and `.env` writes are cheap and never wait here.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::Duration;

use serde_json::Value;

use crate::sync::Locked;

/// The settings.json key of the cap: a whole number of jobs, or absent or 0
/// for [auto_cap].
pub const SETTING: &str = "setupConcurrency";

/// The highest cap a setting can ask for.
const MAX_CAP: usize = 64;

#[derive(Default)]
struct Lanes {
    running: usize,
    /// The tickets waiting, oldest first.
    waiting: VecDeque<u64>,
    next: u64,
}

pub struct Queue {
    lanes: Mutex<Lanes>,
    turn: Condvar,
}

impl Default for Queue {
    fn default() -> Self {
        Self::new()
    }
}

/// A job's place among the running; giving it up lets the next one start.
struct Slot<'a>(&'a Queue);

impl Drop for Slot<'_> {
    fn drop(&mut self) {
        self.0.lanes.locked().running -= 1;
        self.0.turn.notify_all();
    }
}

impl Queue {
    pub const fn new() -> Self {
        Queue { lanes: Mutex::new(Lanes { running: 0, waiting: VecDeque::new(), next: 0 }), turn: Condvar::new() }
    }

    /// Runs [job] once fewer than [cap] jobs run and every job queued before
    /// it has started. [queued] runs once, before the wait, only when the
    /// job has to wait. The cap is asked again on each wake, so a changed
    /// setting applies to jobs still waiting.
    pub fn run<T>(&self, cap: impl Fn() -> usize, queued: impl FnOnce(), job: impl FnOnce() -> T) -> T {
        let _slot = self.take(cap, queued);
        job()
    }

    fn take(&self, cap: impl Fn() -> usize, queued: impl FnOnce()) -> Slot<'_> {
        let mut queued = Some(queued);
        let mut lanes = self.lanes.locked();
        let ticket = lanes.next;
        lanes.next += 1;
        lanes.waiting.push_back(ticket);
        loop {
            if lanes.waiting.front() == Some(&ticket) && lanes.running < cap().max(1) {
                lanes.waiting.pop_front();
                lanes.running += 1;
                // The next in line may fit too.
                self.turn.notify_all();
                return Slot(self);
            }
            if let Some(say) = queued.take() {
                drop(lanes);
                say();
                lanes = self.lanes.locked();
                continue;
            }
            // Woken by a slot coming free, or each second to see a new cap.
            lanes = self.turn.wait_timeout(lanes, Duration::from_secs(1)).unwrap_or_else(|e| e.into_inner()).0;
        }
    }

    /// Jobs running now, and jobs waiting.
    pub fn load(&self) -> (usize, usize) {
        let lanes = self.lanes.locked();
        (lanes.running, lanes.waiting.len())
    }
}

/// The engine's one queue.
pub fn global() -> &'static Queue {
    static QUEUE: Queue = Queue::new();
    &QUEUE
}

static DATA_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// Where the cap is read from when a caller names no data root; set once by `serve`.
pub fn set_data_root(root: &str) {
    if !root.is_empty() {
        let _ = DATA_ROOT.set(PathBuf::from(root));
    }
}

/// Half the machine's cores, and never fewer than 2.
pub fn auto_cap() -> usize {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    (cores / 2).max(2)
}

/// [SETTING] as a cap: a positive number (at most [MAX_CAP]), else None.
pub fn setting_cap(value: Option<&Value>) -> Option<usize> {
    let n = value?.as_f64().filter(|n| n.is_finite())?.trunc();
    (n >= 1.0).then(|| (n as usize).min(MAX_CAP))
}

/// How many setup jobs may run at once: [SETTING] in [data_root]'s
/// settings.json (else the one `serve` set), else [auto_cap]. Read on each
/// ask, so a change applies without a restart.
pub fn cap(data_root: Option<&Path>) -> usize {
    let root = data_root.or(DATA_ROOT.get().map(PathBuf::as_path));
    let stored = root.and_then(|r| std::fs::read_to_string(r.join("settings.json")).ok()).and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    setting_cap(stored.as_ref().and_then(|v| v.get(SETTING))).unwrap_or_else(auto_cap)
}

/// [command] to run at lowered priority: nice 10 on macOS and Linux, below
/// normal on Windows. What it starts inherits it.
pub fn lower_priority(command: &mut Command) {
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        // SAFETY: setpriority is async-signal-safe and touches only this process.
        unsafe {
            command.pre_exec(|| {
                libc::setpriority(libc::PRIO_PROCESS as _, 0, 10);
                Ok(())
            });
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
        command.creation_flags(BELOW_NORMAL_PRIORITY_CLASS);
    }
}

/// A thread whose worktree setup moved on (queued, running): (workspace dir, thread id).
pub type Changed = (PathBuf, String);

fn changes() -> &'static tokio::sync::broadcast::Sender<Changed> {
    static TX: OnceLock<tokio::sync::broadcast::Sender<Changed>> = OnceLock::new();
    TX.get_or_init(|| tokio::sync::broadcast::channel(256).0)
}

/// Every setup state written to a thread's record from here on, for `threadsChanged`.
pub fn subscribe() -> tokio::sync::broadcast::Receiver<Changed> {
    changes().subscribe()
}

pub fn changed(workspace_dir: &Path, thread_id: &str) {
    let _ = changes().send((workspace_dir.to_path_buf(), thread_id.to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn five_threads_at_once_never_run_more_jobs_than_the_cap() {
        let queue = Arc::new(Queue::new());
        let (now, most, waited) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)), Arc::new(AtomicUsize::new(0)));
        let threads: Vec<_> = (0..5)
            .map(|_| {
                let (queue, now, most, waited) = (queue.clone(), now.clone(), most.clone(), waited.clone());
                std::thread::spawn(move || {
                    queue.run(
                        || 2,
                        || {
                            waited.fetch_add(1, Ordering::SeqCst);
                        },
                        || {
                            let running = now.fetch_add(1, Ordering::SeqCst) + 1;
                            most.fetch_max(running, Ordering::SeqCst);
                            std::thread::sleep(Duration::from_millis(60));
                            now.fetch_sub(1, Ordering::SeqCst);
                        },
                    )
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(most.load(Ordering::SeqCst), 2);
        assert!(waited.load(Ordering::SeqCst) >= 3, "the three past the cap said they were queued");
        assert_eq!(queue.load(), (0, 0));
    }

    #[test]
    fn jobs_start_in_the_order_they_were_queued() {
        let queue = Arc::new(Queue::new());
        let order = Arc::new(Mutex::new(Vec::new()));
        let first = {
            let (queue, order) = (queue.clone(), order.clone());
            std::thread::spawn(move || {
                queue.run(
                    || 1,
                    || {},
                    || {
                        std::thread::sleep(Duration::from_millis(80));
                        order.locked().push(0);
                    },
                )
            })
        };
        std::thread::sleep(Duration::from_millis(20));
        let rest: Vec<_> = (1..4)
            .map(|i| {
                let (queue, order) = (queue.clone(), order.clone());
                let t = std::thread::spawn(move || queue.run(|| 1, || {}, || order.locked().push(i)));
                std::thread::sleep(Duration::from_millis(20));
                t
            })
            .collect();
        first.join().unwrap();
        for t in rest {
            t.join().unwrap();
        }
        assert_eq!(*order.locked(), vec![0, 1, 2, 3]);
    }

    #[test]
    fn a_job_that_panics_gives_its_slot_back() {
        let queue = Queue::new();
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| queue.run(|| 1, || {}, || panic!("boom"))));
        assert_eq!(queue.run(|| 1, || panic!("not queued"), || 7), 7);
    }

    #[test]
    fn the_cap_is_the_setting_else_half_the_cores_and_at_least_two() {
        assert_eq!(setting_cap(Some(&Value::from(3))), Some(3));
        assert_eq!(setting_cap(Some(&Value::from(2.9))), Some(2));
        assert_eq!(setting_cap(Some(&Value::from(500))), Some(MAX_CAP));
        assert_eq!(setting_cap(Some(&Value::from(0))), None);
        assert_eq!(setting_cap(Some(&Value::from("4"))), None);
        assert_eq!(setting_cap(None), None);
        assert!(auto_cap() >= 2);
        let dir = std::env::temp_dir().join(format!("cs-setup-cap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("settings.json"), r#"{"setupConcurrency": 1}"#).unwrap();
        assert_eq!(cap(Some(&dir)), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_lowered_command_runs_niced() {
        let mut command = Command::new("sh");
        command.args(["-c", "ps -o nice= -p $$"]);
        lower_priority(&mut command);
        let out = command.output().unwrap();
        let nice: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
        assert!(nice >= 10, "nice {nice}");
    }
}
