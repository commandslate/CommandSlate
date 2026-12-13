// What lets a session's child outlive the engine's own program. An upgrade
// (upg1, `server/upgrade.rs`) execs the new engine in place: the pid stays,
// so every child stays the engine's own and keeps its descriptors, which
// the new program takes back. Only the threads that read, write and wait on
// a child do not survive an exec, so each can be told to stop ("park")
// first without losing a byte or an exit:
//
// - a reader stops between reads, leaving what it has not read in the
//   kernel for the new engine;
// - a waiter never reaps a child once parking has begun, so its exit is
//   the new engine's to see; one reaping as parking begins is counted, and
//   the exec waits for it to report.
//
// A gate is one generation of that: an upgrade that does not go ahead opens
// a fresh one for the threads it starts again.

#![cfg(unix)]

use std::os::fd::RawFd;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::sync::Locked;

pub struct Gate {
    parking: AtomicBool,
    reaping: AtomicUsize,
    /// A pipe written once parking begins, which every reader polls with
    /// its own descriptor; never drained, so it stays readable.
    wake: [RawFd; 2],
}

impl Drop for Gate {
    fn drop(&mut self) {
        unsafe {
            libc::close(self.wake[0]);
            libc::close(self.wake[1]);
        }
    }
}

impl Gate {
    fn new() -> Gate {
        let mut fds = [-1; 2];
        unsafe {
            if libc::pipe(fds.as_mut_ptr()) == 0 {
                for fd in fds {
                    set_cloexec(fd, true);
                }
            }
        }
        Gate { parking: AtomicBool::new(false), reaping: AtomicUsize::new(0), wake: fds }
    }

    pub fn parking(&self) -> bool {
        self.parking.load(Ordering::SeqCst)
    }

    /// No waiter is between a reap and its report.
    pub fn settled(&self) -> bool {
        self.reaping.load(Ordering::SeqCst) == 0
    }
}

static CURRENT: Mutex<Option<Arc<Gate>>> = Mutex::new(None);

/// The gate a thread started now answers to.
pub fn gate() -> Arc<Gate> {
    CURRENT.locked().get_or_insert_with(|| Arc::new(Gate::new())).clone()
}

/// Tells every reader and waiter to park; returns their gate.
pub fn park_all() -> Arc<Gate> {
    let gate = gate();
    gate.parking.store(true, Ordering::SeqCst);
    unsafe {
        libc::write(gate.wake[1], [1u8].as_ptr().cast(), 1);
    }
    gate
}

/// A fresh gate for the threads started after an upgrade that did not go
/// ahead; the parked ones are gone with the old.
pub fn reopen() {
    *CURRENT.locked() = Some(Arc::new(Gate::new()));
}

/// How a reader ended.
#[derive(Debug, PartialEq, Eq)]
pub enum Ended {
    Eof,
    Parked,
}

/// Reads [fd] into [deliver] until EOF (an error counts, as a PTY's EIO
/// after its child is gone does), [deliver] returning false, or [gate]
/// parking. Parked, what was not read stays in the kernel.
pub fn read_until_parked(fd: RawFd, gate: &Gate, mut deliver: impl FnMut(&[u8]) -> bool) -> Ended {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let mut polled = [libc::pollfd { fd, events: libc::POLLIN, revents: 0 }, libc::pollfd { fd: gate.wake[0], events: libc::POLLIN, revents: 0 }];
        let r = unsafe { libc::poll(polled.as_mut_ptr(), 2, -1) };
        if r < 0 {
            if interrupted() {
                continue;
            }
            return Ended::Eof;
        }
        // Parking wins over more output, so a chatty child cannot hold it off.
        if gate.parking() {
            return Ended::Parked;
        }
        if polled[0].revents == 0 {
            continue;
        }
        let n = unsafe { libc::read(fd, buf.as_mut_ptr().cast(), buf.len()) };
        if n > 0 {
            if !deliver(&buf[..n as usize]) {
                return Ended::Eof;
            }
        } else if n == 0 || !(interrupted() || would_block()) {
            return Ended::Eof;
        }
    }
}

/// Waits for [pid] to exit and hands its raw wait status to [report],
/// unless [gate] parks first: then None, and the child is left unreaped for
/// the next engine. A child that is not ours to wait for reports -1.
pub fn wait_until_parked(pid: i64, gate: &Gate, report: impl FnOnce(i32)) -> Option<()> {
    let pid = pid as libc::pid_t;
    loop {
        // Counted from before the check, so an exec never misses a reap.
        if !blocked_until_exit(pid) {
            gate.reaping.fetch_add(1, Ordering::SeqCst);
            let status = reap(pid);
            report(status.unwrap_or(-1));
            gate.reaping.fetch_sub(1, Ordering::SeqCst);
            return Some(());
        }
        gate.reaping.fetch_add(1, Ordering::SeqCst);
        if gate.parking() {
            gate.reaping.fetch_sub(1, Ordering::SeqCst);
            return None;
        }
        let mut status = 0;
        let r = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
        if r == pid || (r < 0 && !interrupted()) {
            report(if r == pid { status } else { -1 });
            gate.reaping.fetch_sub(1, Ordering::SeqCst);
            return Some(());
        }
        gate.reaping.fetch_sub(1, Ordering::SeqCst);
        if !cfg!(target_os = "linux") {
            std::thread::sleep(POLL);
        }
    }
}

/// How often a waiter looks where it cannot block until the exit.
const POLL: Duration = Duration::from_millis(100);

/// Linux: blocks until [pid] has exited, leaving it to reap (`WNOWAIT`), and
/// returns true; false when it cannot wait so (not our child). Elsewhere
/// true at once, and the caller polls.
fn blocked_until_exit(pid: libc::pid_t) -> bool {
    #[cfg(target_os = "linux")]
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let r = unsafe { libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT) };
        if r == 0 {
            return true;
        }
        if !interrupted() {
            return false;
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = pid;
        true
    }
}

fn reap(pid: libc::pid_t) -> Option<i32> {
    let mut status = 0;
    loop {
        let r = unsafe { libc::waitpid(pid, &mut status, 0) };
        if r == pid {
            return Some(status);
        }
        if r < 0 && !interrupted() {
            return None;
        }
    }
}

/// A PTY's wait status: the code, or 128
/// plus the signal.
pub fn pty_code(status: i32) -> i64 {
    if status < 0 {
        return -1;
    }
    let sig = status & 0x7f;
    if sig == 0 {
        ((status >> 8) & 0xff) as i64
    } else {
        128 + sig as i64
    }
}

/// A wait status as `Process.exitCode` reports a pipe's: the code, or minus
/// the signal.
pub fn pipe_code(status: i32) -> i64 {
    if status < 0 {
        return -1;
    }
    let sig = status & 0x7f;
    if sig == 0 {
        ((status >> 8) & 0xff) as i64
    } else {
        -(sig as i64)
    }
}

/// Whether [fd] closes on exec; false keeps it for the next engine.
pub fn set_cloexec(fd: RawFd, on: bool) -> bool {
    unsafe {
        let flags = libc::fcntl(fd, libc::F_GETFD);
        if flags < 0 {
            return false;
        }
        let flags = if on { flags | libc::FD_CLOEXEC } else { flags & !libc::FD_CLOEXEC };
        libc::fcntl(fd, libc::F_SETFD, flags) == 0
    }
}

/// A new descriptor for [fd]'s file, closed on exec.
pub fn dup(fd: RawFd) -> Option<RawFd> {
    let new = unsafe { libc::fcntl(fd, libc::F_DUPFD_CLOEXEC, 0) };
    (new >= 0).then_some(new)
}

/// Sets a PTY master's window size.
pub fn resize(fd: RawFd, cols: u16, rows: u16) -> bool {
    let size = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
    unsafe { libc::ioctl(fd, libc::TIOCSWINSZ, &size) == 0 }
}

/// Whether [fd] is open.
pub fn is_open(fd: RawFd) -> bool {
    unsafe { libc::fcntl(fd, libc::F_GETFD) >= 0 }
}

fn interrupted() -> bool {
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EINTR)
}

fn would_block() -> bool {
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EAGAIN)
}

/// The engine's direct children, from the process table, less the `ps`
/// that read it.
pub fn children() -> Vec<i64> {
    let me = std::process::id() as i64;
    let (table, reader) = crate::process::process_table_and_reader();
    table.into_iter().filter(|&(pid, ppid)| ppid == me && pid != reader).map(|(pid, _)| pid).collect()
}

/// Reaps [pid], a child an earlier engine left that this one does not run
/// as a session, when it exits, so it leaves no zombie; then [then].
pub fn reap_when_done(pid: i64, then: impl FnOnce() + Send + 'static) {
    std::thread::spawn(move || {
        let _ = reap(pid as libc::pid_t);
        then();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn a_wait_status_reads_as_each_kind_of_session_reports_it() {
        assert_eq!(pty_code(3 << 8), 3);
        assert_eq!(pty_code(9), 137);
        assert_eq!(pipe_code(9), -9);
        assert_eq!(pipe_code(-1), -1);
    }

    #[test]
    fn a_parked_reader_leaves_unread_output_in_the_pipe() {
        let gate = Gate::new();
        let mut fds = [-1; 2];
        assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
        unsafe { libc::write(fds[1], b"first".as_ptr().cast(), 5) };
        let mut got = Vec::new();
        // One read, then park as if an upgrade began.
        let ended = read_until_parked(fds[0], &gate, |b| {
            got.extend_from_slice(b);
            gate.parking.store(true, Ordering::SeqCst);
            unsafe { libc::write(gate.wake[1], [1u8].as_ptr().cast(), 1) };
            unsafe { libc::write(fds[1], b"second".as_ptr().cast(), 6) };
            true
        });
        assert_eq!(ended, Ended::Parked);
        assert_eq!(got, b"first");
        // The next engine's reader gets the rest.
        let fresh = Gate::new();
        let mut rest = Vec::new();
        unsafe { libc::close(fds[1]) };
        assert_eq!(
            read_until_parked(fds[0], &fresh, |b| {
                rest.extend_from_slice(b);
                true
            }),
            Ended::Eof
        );
        assert_eq!(rest, b"second");
        unsafe { libc::close(fds[0]) };
    }

    #[test]
    fn a_parked_waiter_leaves_the_exit_for_the_next_engine() {
        let gate = Gate::new();
        let child = Command::new("sh").args(["-c", "exit 7"]).stdin(Stdio::null()).spawn().unwrap();
        let pid = child.id() as i64;
        gate.parking.store(true, Ordering::SeqCst);
        let mut reported = None;
        assert_eq!(wait_until_parked(pid, &gate, |s| reported = Some(s)), None);
        assert_eq!(reported, None);
        assert!(gate.settled());
        // Unreaped, so the next one sees the exit.
        let fresh = Gate::new();
        assert_eq!(wait_until_parked(pid, &fresh, |s| reported = Some(s)), Some(()));
        assert_eq!(reported.map(pipe_code), Some(7));
    }
}
