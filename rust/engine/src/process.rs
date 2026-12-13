// Starting and stopping the engine's children: PTYs over portable-pty and
// pipe sessions over std::process. Each child gets a reader thread per
// stream, a writer thread for its input and a waiter thread, all reporting
// into one channel so its session sees output, EOF and exit in order.
//
// On POSIX the readers and the waiter can park for an upgrade (`carry.rs`),
// and a child an earlier engine started is adopted from its descriptors.

use std::collections::HashMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc as std_mpsc;
use std::sync::Arc;
use std::thread;

use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use tokio::sync::mpsc;

use crate::protocol::{STREAM_STDERR, STREAM_STDOUT};

pub enum ChildEvent {
    Output(u8, Vec<u8>),
    Eof(u8),
    Exit(i64),
    /// The stream's reader stopped for an upgrade; its descriptor is kept.
    Parked(u8),
}

/// What a child's input goes through: a writer thread, and a count of the
/// writes it has not finished, which an upgrade waits on.
#[derive(Clone)]
pub struct Input {
    tx: std_mpsc::Sender<Vec<u8>>,
    state: Arc<InputState>,
}

#[derive(Default)]
struct InputState {
    unwritten: AtomicUsize,
    closed: AtomicBool,
}

impl Input {
    pub fn send(&self, data: Vec<u8>) -> Result<(), std_mpsc::SendError<Vec<u8>>> {
        self.state.unwritten.fetch_add(1, Ordering::SeqCst);
        let sent = self.tx.send(data);
        if sent.is_err() {
            self.state.unwritten.fetch_sub(1, Ordering::SeqCst);
        }
        sent
    }

    /// Writes sent and not yet written; none once the child stopped reading.
    pub fn unwritten(&self) -> usize {
        if self.state.closed.load(Ordering::SeqCst) {
            0
        } else {
            self.state.unwritten.load(Ordering::SeqCst)
        }
    }

    /// The child stopped taking input, so its writer is gone.
    pub fn is_closed(&self) -> bool {
        self.state.closed.load(Ordering::SeqCst)
    }

    /// An input that goes nowhere, and the receiving end for a test to read.
    pub fn detached() -> (Input, std_mpsc::Receiver<Vec<u8>>) {
        let (tx, rx) = std_mpsc::channel();
        (Input { tx, state: Arc::default() }, rx)
    }
}

/// A writer thread over [sink], which gets each write in turn.
fn spawn_writer(mut sink: impl FnMut(&[u8]) -> bool + Send + 'static) -> Input {
    let (tx, inbox) = std_mpsc::channel::<Vec<u8>>();
    let state = Arc::new(InputState::default());
    let shared = state.clone();
    thread::spawn(move || {
        for data in inbox {
            let ok = sink(&data);
            shared.unwritten.fetch_sub(1, Ordering::SeqCst);
            if !ok {
                shared.closed.store(true, Ordering::SeqCst);
                break;
            }
        }
    });
    Input { tx, state }
}

/// The descriptors a child is reached by, -1 for none: what an upgrade
/// hands the next engine. Windows has none to hand.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Fds {
    pub pty: i32,
    pub stdin: i32,
    pub stdout: i32,
    pub stderr: i32,
}

impl Default for Fds {
    fn default() -> Self {
        Fds { pty: -1, stdin: -1, stdout: -1, stderr: -1 }
    }
}

pub struct Started {
    pub pid: i64,
    pub input: Input,
    pub events: mpsc::UnboundedReceiver<ChildEvent>,
    pub fds: Fds,
}

pub struct StartedPty {
    pub started: Started,
    pub master: Master,
}

/// A PTY's master end: the one portable-pty opened, or one an earlier
/// engine handed over.
pub enum Master {
    Opened(Box<dyn MasterPty + Send>),
    #[cfg(unix)]
    Adopted(std::os::fd::OwnedFd),
}

impl Master {
    pub fn resize(&self, cols: u16, rows: u16) {
        match self {
            Master::Opened(m) => {
                let _ = m.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
            }
            #[cfg(unix)]
            Master::Adopted(fd) => {
                use std::os::fd::AsRawFd;
                crate::carry::resize(fd.as_raw_fd(), cols, rows);
            }
        }
    }
}

/// The command line of this computer's own login shell, for `spawn
/// {hostShell}`: a client on another computer names none of its own. The
/// app's login environment ([base_env]) knows `$SHELL` best, then the
/// engine's own; `/bin/sh` where neither does. `COMSPEC` on Windows.
pub fn host_shell_line(base_env: Option<&HashMap<String, String>>) -> String {
    let named = |key: &str| base_env.and_then(|env| env.get(key).cloned()).or_else(|| std::env::var(key).ok()).filter(|s| !s.trim().is_empty());
    if cfg!(windows) {
        return named("COMSPEC").unwrap_or_else(|| "cmd.exe".into());
    }
    format!("{} -l", named("SHELL").unwrap_or_else(|| "/bin/sh".into()))
}

pub struct PtySpec<'a> {
    pub command_line: &'a str,
    pub cwd: &'a str,
    pub cols: u16,
    pub rows: u16,
    pub base_env: Option<&'a HashMap<String, String>>,
    pub extra_env: &'a HashMap<String, String>,
}

/// `<shell> -c <commandLine>`: bash on
/// macOS (it claims the controlling terminal), sh elsewhere.
fn shell_command(command_line: &str) -> CommandBuilder {
    if cfg!(windows) {
        let mut cmd = CommandBuilder::new("cmd.exe");
        cmd.args(["/d", "/c", command_line]);
        cmd
    } else {
        let shell = if cfg!(target_os = "macos") { "/bin/bash" } else { "/bin/sh" };
        let argv = vec![shell.to_string(), "-c".into(), command_line.to_string()];
        // The trampoline execs in place, so the shell keeps the pid and the
        // controlling terminal portable-pty gave it.
        CommandBuilder::from_argv(crate::disclaim::wrap_argv(argv).into_iter().map(Into::into).collect())
    }
}

/// The environment a PTY child gets.
fn pty_env(spec: &PtySpec) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = match spec.base_env {
        Some(base) => base.iter().map(|(k, v)| (k.clone(), v.clone())).collect(),
        None => std::env::vars().collect(),
    };
    for (k, v) in spec.extra_env {
        set_env(&mut env, k, v);
    }
    set_env(&mut env, crate::worktree_procs::MARKER, "1");
    set_env(&mut env, "TERM", "xterm-256color");
    set_env(&mut env, "COLORTERM", "truecolor");
    set_env(&mut env, "CLAUDE_CODE_FORCE_SYNC_OUTPUT", "1");
    let has_locale = ["LC_ALL", "LC_CTYPE", "LANG"].iter().any(|k| env.iter().any(|(key, v)| key == k && !v.is_empty()));
    if !has_locale {
        set_env(&mut env, "LANG", "en_US.UTF-8");
    }
    env
}

fn set_env(env: &mut Vec<(String, String)>, key: &str, value: &str) {
    match env.iter_mut().find(|(k, _)| k == key) {
        Some(entry) => entry.1 = value.to_string(),
        None => env.push((key.to_string(), value.to_string())),
    }
}

pub fn start_pty(spec: PtySpec) -> anyhow::Result<StartedPty> {
    let pair = native_pty_system().openpty(PtySize { rows: spec.rows, cols: spec.cols, pixel_width: 0, pixel_height: 0 })?;
    let mut cmd = shell_command(spec.command_line);
    if !spec.cwd.is_empty() {
        cmd.cwd(spec.cwd);
    }
    cmd.env_clear();
    for (k, v) in pty_env(&spec) {
        cmd.env(k, v);
    }
    let child = pair.slave.spawn_command(cmd)?;
    drop(pair.slave);
    let pid = child.process_id().map_or(-1, |p| p as i64);
    let (tx, events) = mpsc::unbounded_channel();
    let mut fds = Fds::default();

    #[cfg(unix)]
    {
        let master = pair.master.as_raw_fd().ok_or_else(|| anyhow::anyhow!("the PTY has no descriptor"))?;
        fds.pty = master;
        spawn_reader(master, STREAM_STDOUT, false, tx.clone());
        let mut writer = pair.master.take_writer()?;
        let input = spawn_writer(move |data| writer.write_all(data).and_then(|_| writer.flush()).is_ok());
        // portable-pty's handle is not waited on: the waiter reaps the pid.
        drop(child);
        spawn_waiter(pid, tx, crate::carry::pty_code);
        Ok(StartedPty { started: Started { pid, input, events, fds }, master: Master::Opened(pair.master) })
    }
    #[cfg(windows)]
    {
        let mut child = child;
        let mut reader = pair.master.try_clone_reader()?;
        let out = tx.clone();
        thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            while let Ok(n) = std::io::Read::read(&mut reader, &mut buf) {
                if n == 0 || out.send(ChildEvent::Output(STREAM_STDOUT, buf[..n].to_vec())).is_err() {
                    break;
                }
            }
            let _ = out.send(ChildEvent::Eof(STREAM_STDOUT));
        });
        let mut writer = pair.master.take_writer()?;
        let input = spawn_writer(move |data| writer.write_all(data).and_then(|_| writer.flush()).is_ok());
        thread::spawn(move || {
            let code = child.wait().map_or(-1, |s| s.exit_code() as i64);
            let _ = tx.send(ChildEvent::Exit(code));
        });
        Ok(StartedPty { started: Started { pid, input, events, fds }, master: Master::Opened(pair.master) })
    }
}

/// A reader thread on [fd] for [stream]: its output, then its EOF, or
/// `Parked` when an upgrade stops it. [owned]: the reader holds the only
/// descriptor, closed at EOF and kept when parked; otherwise it reads a
/// copy of its own.
#[cfg(unix)]
fn spawn_reader(fd: i32, stream: u8, owned: bool, out: mpsc::UnboundedSender<ChildEvent>) {
    let gate = crate::carry::gate();
    let read_fd = if owned { Some(fd) } else { crate::carry::dup(fd) };
    let Some(read_fd) = read_fd else {
        let _ = out.send(ChildEvent::Eof(stream));
        return;
    };
    thread::spawn(move || {
        let ended = crate::carry::read_until_parked(read_fd, &gate, |bytes| out.send(ChildEvent::Output(stream, bytes.to_vec())).is_ok());
        let parked = ended == crate::carry::Ended::Parked;
        if !parked || !owned {
            unsafe { libc::close(read_fd) };
        }
        let _ = out.send(if parked { ChildEvent::Parked(stream) } else { ChildEvent::Eof(stream) });
    });
}

/// A waiter thread for [pid], which reports its exit by [code] unless an
/// upgrade parks it first.
#[cfg(unix)]
fn spawn_waiter(pid: i64, tx: mpsc::UnboundedSender<ChildEvent>, code: fn(i32) -> i64) {
    let gate = crate::carry::gate();
    thread::spawn(move || {
        crate::carry::wait_until_parked(pid, &gate, |status| {
            let _ = tx.send(ChildEvent::Exit(code(status)));
        });
    });
}

/// A PTY child's reader and waiter, started again on its master [fd]:
/// [exited] is its exit when it was already seen, so no waiter is needed.
#[cfg(unix)]
pub fn resume_pty_events(pid: i64, fd: i32, exited: Option<i64>) -> mpsc::UnboundedReceiver<ChildEvent> {
    let (tx, events) = mpsc::unbounded_channel();
    spawn_reader(fd, STREAM_STDOUT, false, tx.clone());
    resume_waiter(pid, tx, exited, crate::carry::pty_code);
    events
}

/// A pipe child's readers on what is still open of its stdout and stderr
/// (-1 for closed), and its waiter, as [resume_pty_events].
#[cfg(unix)]
pub fn resume_pipe_events(pid: i64, fds: Fds, exited: Option<i64>) -> mpsc::UnboundedReceiver<ChildEvent> {
    let (tx, events) = mpsc::unbounded_channel();
    for (stream, fd) in [(STREAM_STDOUT, fds.stdout), (STREAM_STDERR, fds.stderr)] {
        if fd >= 0 {
            spawn_reader(fd, stream, true, tx.clone());
        }
    }
    resume_waiter(pid, tx, exited, crate::carry::pipe_code);
    events
}

#[cfg(unix)]
fn resume_waiter(pid: i64, tx: mpsc::UnboundedSender<ChildEvent>, exited: Option<i64>, code: fn(i32) -> i64) {
    match exited {
        Some(seen) => {
            let _ = tx.send(ChildEvent::Exit(seen));
        }
        None => spawn_waiter(pid, tx, code),
    }
}

/// A PTY child an earlier engine started, from its master [fd]: its reader,
/// waiter and a writer of its own, as [resume_pty_events].
#[cfg(unix)]
pub fn adopt_pty(pid: i64, fd: i32, exited: Option<i64>) -> StartedPty {
    use std::os::fd::{FromRawFd, OwnedFd};
    crate::carry::set_cloexec(fd, true);
    let events = resume_pty_events(pid, fd, exited);
    let input = match crate::carry::dup(fd) {
        Some(w) => {
            let mut file = unsafe { std::fs::File::from_raw_fd(w) };
            spawn_writer(move |data| file.write_all(data).and_then(|_| file.flush()).is_ok())
        }
        None => spawn_writer(|_| false),
    };
    let fds = Fds { pty: fd, ..Fds::default() };
    StartedPty { started: Started { pid, input, events, fds }, master: Master::Adopted(unsafe { OwnedFd::from_raw_fd(fd) }) }
}

/// A pipe child an earlier engine started, from what is still open of its
/// stdin, stdout and stderr (-1 for closed), as [adopt_pty].
#[cfg(unix)]
pub fn adopt_pipe(pid: i64, fds: Fds, exited: Option<i64>) -> Started {
    use std::os::fd::FromRawFd;
    for fd in [fds.stdin, fds.stdout, fds.stderr] {
        if fd >= 0 {
            crate::carry::set_cloexec(fd, true);
        }
    }
    let events = resume_pipe_events(pid, fds, exited);
    let input = if fds.stdin >= 0 {
        let mut file = unsafe { std::fs::File::from_raw_fd(fds.stdin) };
        spawn_writer(move |data| file.write_all(data).and_then(|_| file.flush()).is_ok())
    } else {
        spawn_writer(|_| false)
    };
    Started { pid, input, events, fds }
}

static HELPERS: std::sync::Mutex<Vec<i64>> = std::sync::Mutex::new(Vec::new());

/// [pid] is a child the engine keeps running for as long as it likes (the
/// board MCP host), not work in flight that an upgrade must wait for.
pub fn note_helper(pid: i64) {
    HELPERS.lock().unwrap_or_else(|e| e.into_inner()).push(pid);
}

pub fn forget_helper(pid: i64) {
    HELPERS.lock().unwrap_or_else(|e| e.into_inner()).retain(|&p| p != pid);
}

pub fn helpers() -> Vec<i64> {
    HELPERS.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

pub struct PipeSpec<'a> {
    pub executable: &'a str,
    pub args: &'a [String],
    pub cwd: &'a str,
    /// When set, the child's whole environment; otherwise the engine's.
    pub env: Option<&'a HashMap<String, String>>,
}

pub fn start_pipe(spec: PipeSpec) -> std::io::Result<Started> {
    let mut cmd = if crate::disclaim::wanted() {
        let path = spec.env.and_then(|e| e.get("PATH")).map(String::as_str);
        let Some(program) = crate::disclaim::resolve(spec.executable, path, spec.cwd) else {
            return Err(std::io::Error::from(std::io::ErrorKind::NotFound));
        };
        crate::disclaim::command(program)
    } else {
        Command::new(spec.executable)
    };
    cmd.args(spec.args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    if !spec.cwd.is_empty() {
        cmd.current_dir(spec.cwd);
    }
    if let Some(env) = spec.env {
        cmd.env_clear().envs(env).env(crate::worktree_procs::MARKER, "1");
    }
    // Its own group, so a tree kill reaches what the CLI started.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    let mut child = cmd.spawn()?;
    let pid = child.id() as i64;
    let (tx, events) = mpsc::unbounded_channel();

    #[cfg(unix)]
    {
        use std::os::fd::{AsRawFd, IntoRawFd};
        let mut fds = Fds::default();
        for (stream, fd) in
            [(STREAM_STDOUT, child.stdout.take().map(IntoRawFd::into_raw_fd)), (STREAM_STDERR, child.stderr.take().map(IntoRawFd::into_raw_fd))]
        {
            match fd {
                Some(fd) => {
                    if stream == STREAM_STDOUT {
                        fds.stdout = fd;
                    } else {
                        fds.stderr = fd;
                    }
                    spawn_reader(fd, stream, true, tx.clone());
                }
                None => {
                    let _ = tx.send(ChildEvent::Eof(stream));
                }
            }
        }
        let input = match child.stdin.take() {
            Some(mut stdin) => {
                fds.stdin = stdin.as_raw_fd();
                // Dropped with the writer, once the sender is gone: EOF.
                spawn_writer(move |data| stdin.write_all(data).and_then(|_| stdin.flush()).is_ok())
            }
            None => spawn_writer(|_| false),
        };
        // std's handle is not waited on: the waiter reaps the pid.
        drop(child);
        spawn_waiter(pid, tx, crate::carry::pipe_code);
        Ok(Started { pid, input, events, fds })
    }
    #[cfg(windows)]
    start_pipe_threads(child, pid, tx, events)
}

#[cfg(windows)]
fn start_pipe_threads(
    mut child: std::process::Child,
    pid: i64,
    tx: mpsc::UnboundedSender<ChildEvent>,
    events: mpsc::UnboundedReceiver<ChildEvent>,
) -> std::io::Result<Started> {
    use std::io::Read;
    for (stream, source) in [
        (STREAM_STDOUT, child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>)),
        (STREAM_STDERR, child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>)),
    ] {
        let out = tx.clone();
        let Some(mut source) = source else {
            let _ = out.send(ChildEvent::Eof(stream));
            continue;
        };
        thread::spawn(move || {
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                match source.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => {
                        if out.send(ChildEvent::Output(stream, buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                }
            }
            let _ = out.send(ChildEvent::Eof(stream));
        });
    }

    // Dropped with the writer, once the sender is gone (closeStdin or the
    // session forgotten): EOF.
    let mut stdin = child.stdin.take();
    let input = spawn_writer(move |data| match stdin.as_mut() {
        Some(pipe) => pipe.write_all(data).and_then(|_| pipe.flush()).is_ok(),
        None => false,
    });

    thread::spawn(move || {
        let code = match child.wait() {
            Ok(status) => exit_code(status),
            Err(_) => -1,
        };
        let _ = tx.send(ChildEvent::Exit(code));
    });

    Ok(Started { pid, input, events, fds: Fds::default() })
}

/// `Process.exitCode`'s convention: the code, or minus the signal.
#[cfg(windows)]
fn exit_code(status: std::process::ExitStatus) -> i64 {
    if let Some(code) = status.code() {
        return code as i64;
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        if let Some(sig) = status.signal() {
            return -(sig as i64);
        }
    }
    -1
}

/// Every process as `(pid, ppid)`, from `ps`. Empty without it (a minimal
/// container), which leaves only the group signal. POSIX only; Windows walks
/// the tree inside `taskkill /T`.
#[cfg(unix)]
pub fn process_table() -> Vec<(i64, i64)> {
    process_table_and_reader().0
}

/// [process_table], and the pid of the `ps` that read it, which is in it.
pub fn process_table_and_reader() -> (Vec<(i64, i64)>, i64) {
    let Ok(child) =
        Command::new("ps").args(["-A", "-o", "pid=", "-o", "ppid="]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
    else {
        return (Vec::new(), -1);
    };
    let reader = child.id() as i64;
    let Ok(out) = child.wait_with_output() else {
        return (Vec::new(), reader);
    };
    if !out.status.success() {
        return (Vec::new(), reader);
    }
    (parse_table(&out.stdout), reader)
}

fn parse_table(out: &[u8]) -> Vec<(i64, i64)> {
    String::from_utf8_lossy(out)
        .lines()
        .filter_map(|line| {
            let mut parts = line.split_whitespace();
            let pid = parts.next()?.parse().ok()?;
            let ppid = parts.next()?.parse().ok()?;
            parts.next().is_none().then_some((pid, ppid))
        })
        .collect()
}

/// Every descendant of `root` in `table`, deepest last.
#[cfg(unix)]
fn descendants_in(table: &[(i64, i64)], root: i64) -> Vec<i64> {
    let mut children: HashMap<i64, Vec<i64>> = HashMap::new();
    for &(pid, ppid) in table {
        if pid != ppid {
            children.entry(ppid).or_default().push(pid);
        }
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::from([root]);
    let mut queue = std::collections::VecDeque::from([root]);
    while let Some(next) = queue.pop_front() {
        for &child in children.get(&next).into_iter().flatten() {
            if seen.insert(child) {
                out.push(child);
                queue.push_back(child);
            }
        }
    }
    out
}

/// Signals a child's tree: on POSIX each descendant by pid, deepest first,
/// then the group, and returns the descendants signalled; on Windows
/// `taskkill /T`. The walk reaches helpers that left the child's group,
/// and runs before the child dies and they are reparented.
pub fn kill_tree(pid: i64, force: bool) -> Vec<i64> {
    if pid <= 0 {
        return Vec::new();
    }
    #[cfg(unix)]
    {
        let signal = if force { libc::SIGKILL } else { libc::SIGTERM };
        let descendants = descendants_in(&process_table(), pid);
        for &child in descendants.iter().rev() {
            unsafe {
                libc::kill(child as libc::pid_t, signal);
            }
        }
        unsafe {
            if libc::kill(-(pid as libc::pid_t), signal) != 0 {
                libc::kill(pid as libc::pid_t, signal);
            }
        }
        descendants
    }
    #[cfg(windows)]
    {
        let mut args = vec!["/T".to_string(), "/PID".to_string(), pid.to_string()];
        if force {
            args.insert(0, "/F".into());
        }
        let _ = Command::new("taskkill").args(args).stdout(Stdio::null()).stderr(Stdio::null()).status();
        Vec::new()
    }
}

/// Of `signalled`, those still alive whose parent is the root, another of
/// them or init, so a reused pid is left alone. POSIX only.
#[cfg(unix)]
pub fn survivors(root: i64, signalled: &[i64]) -> Vec<i64> {
    if signalled.is_empty() {
        return Vec::new();
    }
    process_table()
        .into_iter()
        .filter(|&(pid, ppid)| signalled.contains(&pid) && (ppid == root || ppid == 1 || signalled.contains(&ppid)))
        .map(|(pid, _)| pid)
        .collect()
}

/// SIGKILLs each pid. POSIX only.
#[cfg(unix)]
pub fn kill_pids(pids: &[i64]) {
    for &pid in pids {
        unsafe {
            libc::kill(pid as libc::pid_t, libc::SIGKILL);
        }
    }
}

/// Whether macOS privacy protection (TCC) keeps the engine out of `dir`:
/// EPERM, not EACCES. May block while macOS asks the operator.
pub fn folder_blocked_by_privacy(dir: &str) -> bool {
    if !cfg!(target_os = "macos") || dir.is_empty() {
        return false;
    }
    match std::fs::read_dir(dir) {
        Ok(mut entries) => matches!(entries.next(), Some(Err(e)) if e.raw_os_error() == Some(1)),
        Err(e) => e.raw_os_error() == Some(1),
    }
}

#[cfg(all(test, unix))]
mod host_shell_tests {
    use super::*;

    #[test]
    fn the_apps_login_shell_comes_first_then_a_login_sh() {
        let env = HashMap::from([("SHELL".to_string(), "/usr/bin/fish".to_string())]);
        assert_eq!(host_shell_line(Some(&env)), "/usr/bin/fish -l");
        let blank = HashMap::from([("SHELL".to_string(), " ".to_string())]);
        let fallback = host_shell_line(Some(&blank));
        assert!(fallback.ends_with(" -l") && fallback.len() > 3, "{fallback}");
    }
}
