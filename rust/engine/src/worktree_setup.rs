// A fresh thread worktree set up as the app sets one up after `git worktree
// add`: the files `.worktreeinclude` lists, the
// git-ignored files the repo's `.commandslate.json` `worktree.copy` globs
// match, the dependency install, the thread's ports written into a copied
// `.env`, and the repo's setup commands. Nothing here fails the worktree:
// each problem becomes a sentence of its setup note.
//
// An install whose lockfile is byte for byte the main checkout's, where the
// main checkout has installed it, is met by cloning that `node_modules` (or
// `.dart_tool`) copy-on-write (`cow_clone`): under a second and almost no
// disk. Otherwise, or where the filesystem cannot clone, the install runs,
// preferring the package manager's local cache. Never a plain copy, never a
// link to the main checkout: links and shims in the clone that hold its path
// are pointed at the worktree.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde_json::Value;

const INCLUDE_FILE: &str = ".worktreeinclude";

const CONFIG_FILE: &str = ".commandslate.json";

const MAX_PORTS: i64 = 10;

/// The worktree port range.
const PORT_RANGE: std::ops::RangeInclusive<u16> = 41000..=48999;

const INSTALL_TIMEOUT: Duration = Duration::from_secs(3 * 60);

const SETUP_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub(crate) const DOT_ENV_COMMENT: &str = "# Set by CommandSlate for this thread worktree";

/// Soft variables are only offered; these are the conventional
/// names set for a worktree's own port.
pub(crate) const OWN_PORT_VARIABLES: [&str; 5] = ["PORT", "ASPNETCORE_URLS", "ROCKET_PORT", "SERVER_PORT", "LEPTOS_SITE_ADDR"];

/// What a command run to its end, or not, came to.
pub struct Outcome {
    pub exit_code: Option<i32>,
    pub output: String,
    pub timed_out: bool,
}

impl Outcome {
    pub fn ok(&self) -> bool {
        !self.timed_out && self.exit_code == Some(0)
    }
}

/// Runs [command] to its end or [timeout] (then kills it), stdin closed,
/// stdout then stderr as the output. A spawn failure has no exit code.
pub fn run_bounded(command: Command, timeout: Option<Duration>) -> Outcome {
    run_bounded_with(command, "", timeout)
}

/// [run_bounded] with [input] on stdin, then closed. Written before the output
/// is read, so it has to be short enough for a pipe to hold.
pub fn run_bounded_with(mut command: Command, input: &str, timeout: Option<Duration>) -> Outcome {
    let stdin = if input.is_empty() { Stdio::null() } else { Stdio::piped() };
    let child = command.stdin(stdin).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => return Outcome { exit_code: None, output: e.to_string(), timed_out: false },
    };
    if let Some(mut stdin) = child.stdin.take() {
        // A child that exits without reading it still has its output.
        let _ = stdin.write_all(input.as_bytes());
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut bytes = Vec::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_end(&mut bytes);
            }
            bytes
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if timeout.is_some_and(|t| started.elapsed() >= t) => {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(_) => break None,
        }
    };
    // A killed child's grandchildren can hold the pipes, so a timeout does
    // not wait on them.
    let text = |h: std::thread::JoinHandle<Vec<u8>>| {
        if timed_out && !h.is_finished() {
            return String::new();
        }
        String::from_utf8_lossy(&h.join().unwrap_or_default()).into_owned()
    };
    let output = format!("{}{}", text(out), text(err));
    Outcome { exit_code: if timed_out { None } else { status.and_then(|s| s.code()) }, output, timed_out }
}

fn git_ok(dir: &str, args: &[&str]) -> Outcome {
    let mut command = Command::new("git");
    command.args(args).current_dir(dir).env("GIT_TERMINAL_PROMPT", "0");
    run_bounded(command, None)
}

fn join(root: &str, rel: &str) -> std::path::PathBuf {
    rel.split('/').fold(Path::new(root).to_path_buf(), |p, s| p.join(s))
}

/// Nothing at [path], not even a dangling link.
fn vacant(path: &Path) -> bool {
    fs::symlink_metadata(path).is_err()
}

fn copy_into(from: &Path, to: &Path) -> std::io::Result<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(from, to).map(|_| ())
}

fn is_drive(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

/// Repo-relative paths, nothing that could reach
/// outside the checkout.
pub fn parse_worktree_include(contents: &str) -> Vec<String> {
    contents
        .split('\n')
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .map(|l| {
            let rel = l.replace('\\', "/");
            rel.strip_prefix("./").map(str::to_string).unwrap_or(rel)
        })
        .filter(|rel| !rel.starts_with('/') && !is_drive(rel))
        .filter(|rel| !rel.split('/').any(|s| s == ".."))
        .collect()
}

/// Each file `.worktreeinclude` names that is a
/// file in [source], ignored there, and absent from [worktree].
pub fn copy_worktree_includes(source: &str, worktree: &str) -> Vec<String> {
    let Ok(list) = fs::read_to_string(join(source, INCLUDE_FILE)) else {
        return Vec::new();
    };
    let mut copied = Vec::new();
    for rel in parse_worktree_include(&list) {
        let (from, to) = (join(source, &rel), join(worktree, &rel));
        if !from.exists() || !vacant(&to) {
            continue;
        }
        if !git_ok(source, &["check-ignore", "-q", "--", &rel]).ok() {
            continue;
        }
        if copy_into(&from, &to).is_ok() {
            copied.push(rel);
        }
    }
    copied
}

pub fn copy_glob_is_safe(glob: &str) -> bool {
    let g = glob.trim().replace('\\', "/");
    !(g.is_empty() || g.starts_with('/') || g.starts_with(':') || is_drive(&g)) && !g.split('/').any(|s| s == "..")
}

/// The files under [source] matching [globs] that git
/// ignores, into [worktree] where nothing is yet. Returns the problems.
pub fn copy_ignored_files(source: &str, worktree: &str, globs: &[String]) -> Vec<String> {
    let safe: Vec<String> = globs.iter().filter(|g| copy_glob_is_safe(g)).map(|g| format!(":(glob){}", g.trim().replace('\\', "/"))).collect();
    if safe.is_empty() {
        return Vec::new();
    }
    let mut args = vec!["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--"];
    args.extend(safe.iter().map(String::as_str));
    let listed = git_ok(source, &args);
    // A copy that cannot even be listed is logged only.
    if !listed.ok() {
        return Vec::new();
    }
    let mut problems = Vec::new();
    for rel in listed.output.split('\0') {
        if rel.is_empty() || !copy_glob_is_safe(rel) {
            continue;
        }
        let (from, to) = (join(source, rel), join(worktree, rel));
        let is_file = fs::symlink_metadata(&from).is_ok_and(|m| m.file_type().is_file());
        if !is_file || !vacant(&to) {
            continue;
        }
        if copy_into(&from, &to).is_err() {
            problems.push(format!("{rel} could not be copied from the main checkout"));
        }
    }
    problems
}

/// The repo's `.commandslate.json` `worktree`
/// section, defaults for anything absent or bad.
#[derive(Debug, Clone, PartialEq)]
pub struct SetupConfig {
    pub copy: Vec<String>,
    pub setup: Vec<String>,
    pub ports: usize,
    pub env: Vec<(String, String)>,
    /// `sparse`: the directories a worktree checks out (cone mode); empty
    /// for the whole tree.
    pub sparse: Vec<String>,
}

impl Default for SetupConfig {
    fn default() -> Self {
        SetupConfig { copy: vec![".env*".into()], setup: Vec::new(), ports: 1, env: Vec::new(), sparse: Vec::new() }
    }
}

/// A `sparse` entry as a repo-relative directory, or None when it is empty,
/// absolute or climbs out of the checkout.
pub fn sparse_dir(entry: &str) -> Option<String> {
    let s = entry.trim().replace('\\', "/");
    let s = s.trim_matches('/');
    if s.is_empty() || is_drive(s) || s.split('/').any(|seg| seg == ".." || seg == "." || seg.is_empty()) {
        return None;
    }
    Some(s.to_string())
}

fn env_name(s: &str) -> bool {
    let mut chars = s.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_') && chars.all(|c| c.is_ascii_alphanumeric() || c == '_')
}

/// A JSON number as text.
fn dart_number(n: &serde_json::Number) -> String {
    match (n.as_i64(), n.as_f64()) {
        (Some(i), _) => i.to_string(),
        (None, Some(f)) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{f:.1}"),
        (None, Some(f)) => f.to_string(),
        _ => n.to_string(),
    }
}

impl SetupConfig {
    pub fn from_json(json: &Value) -> Self {
        let Some(map) = json.as_object() else {
            return SetupConfig::default();
        };
        let strings = |key: &str| {
            map.get(key)
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).collect::<Vec<_>>())
        };
        let ports = match map.get("ports") {
            Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|f| f.trunc() as i64)).unwrap_or(1).clamp(0, MAX_PORTS) as usize,
            _ => 1,
        };
        let env = map
            .get("env")
            .and_then(Value::as_object)
            .map(|e| {
                e.iter()
                    .filter(|(k, _)| env_name(k))
                    .filter_map(|(k, v)| match v {
                        Value::String(s) => Some((k.clone(), s.clone())),
                        Value::Number(n) => Some((k.clone(), dart_number(n))),
                        _ => None,
                    })
                    .collect()
            })
            .unwrap_or_default();
        SetupConfig {
            copy: strings("copy").unwrap_or_else(|| vec![".env*".into()]),
            setup: strings("setup").unwrap_or_default(),
            ports,
            env,
            sparse: {
                let mut dirs: Vec<String> = strings("sparse").unwrap_or_default().iter().filter_map(|s| sparse_dir(s)).collect();
                dirs.dedup();
                dirs
            },
        }
    }

    /// The project's worktree setup for
    /// a main checkout; a missing or damaged file reads as the defaults.
    pub fn load(repo: &str) -> Self {
        fs::read_to_string(Path::new(repo).join(CONFIG_FILE))
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .and_then(|v| v.get("worktree").cloned())
            .map(|w| SetupConfig::from_json(&w))
            .unwrap_or_default()
    }
}

/// Binds [addr] and lets it go. On Windows it never listens: listening on the
/// wildcard address makes the firewall ask about every newly built exe.
fn try_bind(addr: SocketAddr) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        let socket = if addr.is_ipv4() { tokio::net::TcpSocket::new_v4() } else { tokio::net::TcpSocket::new_v6() }?;
        socket.bind(addr)
    }
    #[cfg(not(windows))]
    std::net::TcpListener::bind(addr).map(drop)
}

/// Bindable on IPv4 loopback and wildcard, and on IPv6
/// loopback where the machine has IPv6.
pub fn port_is_free(port: u16) -> bool {
    let v4 = [Ipv4Addr::LOCALHOST, Ipv4Addr::UNSPECIFIED].into_iter().all(|ip| try_bind(SocketAddr::from((ip, port))).is_ok());
    if !v4 {
        return false;
    }
    match try_bind(SocketAddr::from((Ipv6Addr::LOCALHOST, port))) {
        Ok(_) => true,
        // No IPv6 on this machine says nothing about the port.
        Err(e) => !matches!(e.kind(), std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied),
    }
}

/// [count] ports from the range, ascending, none in
/// [taken] and each free now; fewer when the range runs out.
pub fn allocate_ports(count: usize, taken: &HashSet<u16>, is_free: impl Fn(u16) -> bool) -> Vec<u16> {
    PORT_RANGE.filter(|p| !taken.contains(p)).filter(|p| is_free(*p)).take(count).collect()
}

/// Every port a worktree on [records] holds.
pub fn taken_ports<'a>(records: impl IntoIterator<Item = &'a Value>) -> HashSet<u16> {
    records
        .into_iter()
        .filter_map(|r| r.get("worktrees").and_then(Value::as_array))
        .flatten()
        .filter_map(|w| w.get("ports").and_then(Value::as_array))
        .flatten()
        .filter_map(|p| p.as_u64())
        .filter_map(|p| u16::try_from(p).ok())
        .collect()
}

pub fn env_token(repo: &str) -> String {
    let mut out = String::new();
    let mut gap = false;
    for c in repo.to_uppercase().chars() {
        if c.is_ascii_uppercase() || c.is_ascii_digit() {
            if gap {
                out.push('_');
            }
            gap = false;
            out.push(c);
        } else {
            gap = true;
        }
    }
    let token = out.trim_matches('_');
    if token.is_empty() {
        "REPO".into()
    } else {
        token.into()
    }
}

/// None when a placeholder names a port nobody holds.
pub fn fill_template(template: &str, own: &[u16], by_repo: &HashMap<String, Vec<u16>>) -> Option<String> {
    let mut out = String::new();
    let mut rest = template;
    while let Some(at) = rest.find('{') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        let Some(end) = tail.find('}') else {
            out.push_str(tail);
            rest = "";
            break;
        };
        let inner = &tail[1..end];
        let (kind, repo) = match inner.split_once(':') {
            Some((k, r)) => (k, Some(r)),
            None => (inner, None),
        };
        let known = matches!(kind, "port" | "ports" | "url") && repo.is_none_or(|r| !r.is_empty());
        if !known {
            out.push('{');
            rest = &tail[1..];
            continue;
        }
        let empty = Vec::new();
        let ports = match repo {
            None => own,
            Some(r) => by_repo.get(&r.trim().to_lowercase()).unwrap_or(&empty).as_slice(),
        };
        if ports.is_empty() {
            return None;
        }
        out.push_str(&match kind {
            "ports" => ports.iter().map(u16::to_string).collect::<Vec<_>>().join(","),
            "url" => format!("http://localhost:{}", ports[0]),
            _ => ports[0].to_string(),
        });
        rest = &tail[end + 1..];
    }
    out.push_str(rest);
    Some(out)
}

/// A worktree's port variables, in the order they are set.
pub fn port_environment(ports_by_repo: &[(String, Vec<u16>)], own: &[u16], templates: &[(String, String)]) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = Vec::new();
    let set = |env: &mut Vec<(String, String)>, k: String, v: String| match env.iter_mut().find(|(key, _)| *key == k) {
        Some(slot) => slot.1 = v,
        None => env.push((k, v)),
    };
    let mut by_repo = HashMap::new();
    for (repo, ports) in ports_by_repo {
        let Some(first) = ports.first() else { continue };
        by_repo.insert(repo.to_lowercase(), ports.clone());
        let token = env_token(repo);
        set(&mut env, format!("COMMANDSLATE_PORT_{token}"), first.to_string());
        set(&mut env, format!("COMMANDSLATE_URL_{token}"), format!("http://localhost:{first}"));
    }
    if let Some(port) = own.first() {
        set(&mut env, "COMMANDSLATE_PORT".into(), port.to_string());
        let all = own.iter().map(u16::to_string).collect::<Vec<_>>().join(",");
        set(&mut env, "COMMANDSLATE_PORTS".into(), all);
        for name in OWN_PORT_VARIABLES {
            let value = match name {
                "ASPNETCORE_URLS" => format!("http://localhost:{port}"),
                "LEPTOS_SITE_ADDR" => format!("127.0.0.1:{port}"),
                _ => port.to_string(),
            };
            set(&mut env, name.into(), value);
        }
    }
    for (key, template) in templates {
        if let Some(value) = fill_template(template, own, &by_repo) {
            set(&mut env, key.clone(), value);
        }
    }
    env
}

fn dot_env_value(value: &str) -> String {
    let plain = value.chars().all(|c| c.is_ascii_alphanumeric() || "_./:@,+-".contains(c));
    if plain {
        value.into()
    } else {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

/// The key a `.env` line sets (`KEY=` or `export KEY=`), and its `export `.
pub(crate) fn dot_env_key(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_start();
    let (export, rest) = match trimmed.strip_prefix("export") {
        Some(after) if after.starts_with(char::is_whitespace) => {
            let body = after.trim_start();
            (&trimmed[..trimmed.len() - body.len()], body)
        }
        _ => ("", trimmed),
    };
    let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || c == '_')).unwrap_or(rest.len());
    let key = &rest[..end];
    if !env_name(key) || !rest[end..].trim_start().starts_with('=') {
        return None;
    }
    Some((export, key))
}

/// Each value set on its existing line, the rest appended
/// under [DOT_ENV_COMMENT].
pub fn upsert_dot_env(contents: &str, values: &[(String, String)]) -> String {
    if values.is_empty() {
        return contents.into();
    }
    let mut lines: Vec<String> = if contents.is_empty() { Vec::new() } else { contents.split('\n').map(str::to_string).collect() };
    if contents.ends_with('\n') {
        lines.pop();
    }
    let mut pending: Vec<(String, String)> = values.to_vec();
    for line in lines.iter_mut() {
        let Some((export, key)) = dot_env_key(line).map(|(e, k)| (e.to_string(), k.to_string())) else {
            continue;
        };
        let Some(at) = pending.iter().position(|(k, _)| *k == key) else {
            continue;
        };
        let (key, value) = pending.remove(at);
        // `export` and its spacing kept as written; the indent is not.
        *line = format!("{export}{key}={}", dot_env_value(&value));
    }
    if !pending.is_empty() {
        if lines.last().is_some_and(|l| !l.trim().is_empty()) {
            lines.push(String::new());
        }
        if !lines.iter().any(|l| l == DOT_ENV_COMMENT) {
            lines.push(DOT_ENV_COMMENT.into());
        }
        for (k, v) in pending {
            lines.push(format!("{k}={}", dot_env_value(&v)));
        }
    }
    format!("{}\n", lines.join("\n"))
}

/// [values] into the worktree's `.env` when it is a
/// git-ignored copy; a tracked or missing one is left alone.
fn write_dot_env(worktree: &str, values: &[(String, String)]) -> Option<String> {
    if values.is_empty() {
        return None;
    }
    let file = Path::new(worktree).join(".env");
    if !file.exists() || !git_ok(worktree, &["check-ignore", "-q", "--", ".env"]).ok() {
        return None;
    }
    let failed = || Some("the thread's ports could not be written into .env".to_string());
    let Ok(before) = fs::read_to_string(&file) else {
        return failed();
    };
    let after = upsert_dot_env(&before, values);
    if after != before && fs::write(&file, after).is_err() {
        return failed();
    }
    None
}

/// How long a shell is given to print its PATH.
const SHELL_PATH_WAIT: Duration = Duration::from_secs(5);

/// Around the PATH a shell prints, since a profile may print before it.
const PATH_MARKS: (&str, &str) = ("<<cs-path:", ":cs-path>>");

/// The PATH between the marks in what a shell [printed].
fn marked_path(printed: &str) -> Option<&str> {
    let (open, close) = PATH_MARKS;
    let start = printed.rfind(open)? + open.len();
    let end = printed[start..].find(close)?;
    Some(&printed[start..start + end])
}

/// The PATH `$SHELL <flags>` ends up with, or None when it prints none in
/// time. Read as it comes, never to the pipe's end: a profile can leave a
/// background job holding the pipe open.
fn path_of_shell(shell: &str, flags: &str) -> Option<String> {
    let (open, close) = PATH_MARKS;
    let print = format!("printf '{open}%s{close}' \"$PATH\"");
    let mut child =
        Command::new(shell).args([flags, print.as_str()]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    let (found, path) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut printed = Vec::new();
        let mut chunk = [0u8; 4096];
        while let Ok(n @ 1..) = stdout.read(&mut chunk) {
            printed.extend_from_slice(&chunk[..n]);
            if let Some(path) = marked_path(&String::from_utf8_lossy(&printed)) {
                let _ = found.send(path.to_string());
                return;
            }
        }
    });
    let path = path.recv_timeout(SHELL_PATH_WAIT).ok();
    if path.is_some() {
        // The PATH is the last thing asked of it: a moment to leave, then it is stopped.
        let leaving = Instant::now();
        while leaving.elapsed() < Duration::from_millis(500) && matches!(child.try_wait(), Ok(None)) {
            std::thread::sleep(Duration::from_millis(10));
        }
        let _ = child.kill();
    } else {
        // A profile that never got there goes with whatever it is waiting on.
        crate::process::kill_tree(i64::from(child.id()), true);
    }
    let _ = child.wait();
    path
}

/// The operator's shell PATH ahead of the engine's own: an engine started from a GUI has
/// a bare PATH. The interactive login shell's comes first: it is the one a terminal shows,
/// and where a `.zshrc` or `.bashrc` puts a version manager's or a global install's folder.
/// The login shell's alone stands in when that profile prints none in time. Asked once.
pub fn shell_path() -> &'static str {
    static PATH: OnceLock<String> = OnceLock::new();
    PATH.get_or_init(|| {
        let own = std::env::var("PATH").unwrap_or_default();
        if cfg!(windows) {
            return own;
        }
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
        // Both at once, so a profile that never answers costs one wait.
        let (interactive, login) = std::thread::scope(|scope| {
            let interactive = scope.spawn(|| path_of_shell(&shell, "-ilc"));
            let login = path_of_shell(&shell, "-lc");
            (interactive.join().ok().flatten(), login)
        });
        let mut dirs: Vec<&str> = Vec::new();
        let shells = [interactive.as_deref(), login.as_deref()];
        for dir in shells.into_iter().flatten().chain([own.as_str()]).flat_map(|path| path.split(':')) {
            if !dir.is_empty() && !dirs.contains(&dir) {
                dirs.push(dir);
            }
        }
        dirs.join(":")
    })
}

/// [tool] on [shell_path].
fn resolve(tool: &str) -> Option<std::path::PathBuf> {
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat", ""] } else { &[""] };
    std::env::split_paths(shell_path()).find_map(|dir| exts.iter().map(|ext| dir.join(format!("{tool}{ext}"))).find(|p| p.is_file()))
}

/// Where an install's result can come from instead: the main checkout's
/// [installed] folder, cloned copy-on-write while [lockfile] is byte for
/// byte the main checkout's and the folder is newer than it ([marker], a
/// file the package manager rewrites on each install, dated after the
/// lockfile).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CloneSource {
    pub lockfile: &'static str,
    pub installed: &'static str,
    /// Inside [installed]; empty for the folder itself.
    pub marker: &'static str,
}

/// One install a folder's files ask for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallStep {
    /// The folder it runs in, relative to the checkout: empty for its root.
    pub dir: String,
    pub tool: String,
    pub args: Vec<String>,
    pub clone: Option<CloneSource>,
    /// Why it is wanted: "client/package-lock.json is here".
    pub reason: String,
    /// Its tool is on PATH. Without it the step can still be met by a clone.
    pub tool_found: bool,
}

impl InstallStep {
    /// The note's sentence when it could be neither cloned nor run.
    pub fn missing_tool(&self) -> String {
        format!("{}, but {} is not on PATH, so `{}` was not run", self.reason, self.tool, self.display())
    }

    pub fn display(&self) -> String {
        std::iter::once(self.tool.as_str()).chain(self.args.iter().map(String::as_str)).collect::<Vec<_>>().join(" ")
    }

    /// " in client/", or nothing at the root.
    fn place(&self) -> String {
        if self.dir.is_empty() {
            String::new()
        } else {
            format!(" in {}/", self.dir)
        }
    }
}

const NPM: CloneSource = CloneSource { lockfile: "package-lock.json", installed: "node_modules", marker: ".package-lock.json" };
const PNPM: CloneSource = CloneSource { lockfile: "pnpm-lock.yaml", installed: "node_modules", marker: ".modules.yaml" };
const YARN: CloneSource = CloneSource { lockfile: "yarn.lock", installed: "node_modules", marker: ".yarn-integrity" };
const YARN_BERRY: CloneSource = CloneSource { lockfile: "yarn.lock", installed: "node_modules", marker: ".yarn-state.yml" };
const PUB: CloneSource = CloneSource { lockfile: "pubspec.lock", installed: ".dart_tool", marker: "package_config.json" };

/// Yarn 2 and later (`.yarnrc.yml`, or `packageManager` naming one), which
/// takes `--immutable` and caches offline by itself.
fn yarn_berry(dir: &Path) -> bool {
    if dir.join(".yarnrc.yml").exists() {
        return true;
    }
    let manager = fs::read_to_string(dir.join("package.json"))
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("packageManager").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    manager.strip_prefix("yarn@").and_then(|v| v.split('.').next()).and_then(|major| major.parse::<u32>().ok()).is_some_and(|major| major >= 2)
}

/// The steps [rel]'s files (under checkout [root]) ask for, and a sentence
/// for each whose tool is missing. The JavaScript installs prefer the
/// package manager's local cache: the network only for what it lacks.
pub fn plan_install_in(root: &str, rel: &str, on_path: impl Fn(&str) -> bool) -> Vec<InstallStep> {
    let dir = join(root, rel);
    let mut steps = Vec::new();
    let mut want = |tool: &str, args: &[&str], file: &str, clone: Option<CloneSource>| {
        let at = if rel.is_empty() { String::new() } else { format!("{rel}/") };
        steps.push(InstallStep {
            dir: rel.to_string(),
            tool: tool.to_string(),
            args: args.iter().map(|a| a.to_string()).collect(),
            clone,
            reason: format!("{at}{file} is here"),
            tool_found: on_path(tool),
        });
    };
    let has = |leaf: &str| dir.join(leaf).exists();
    if has("pubspec.yaml") {
        let pubspec = fs::read_to_string(dir.join("pubspec.yaml")).unwrap_or_default();
        let flutter = pubspec.lines().any(|l| {
            let t = l.trim_end();
            l.starts_with(char::is_whitespace) && t.trim_start().strip_prefix("sdk:").is_some_and(|v| v.trim() == "flutter")
        });
        want(if flutter { "flutter" } else { "dart" }, &["pub", "get"], "pubspec.yaml", Some(PUB));
    }
    if has("pnpm-lock.yaml") {
        want("pnpm", &["install", "--frozen-lockfile", "--prefer-offline"], "pnpm-lock.yaml", Some(PNPM));
    } else if has("yarn.lock") {
        if yarn_berry(&dir) {
            want("yarn", &["install", "--immutable"], "yarn.lock", Some(YARN_BERRY));
        } else {
            want("yarn", &["install", "--frozen-lockfile", "--prefer-offline"], "yarn.lock", Some(YARN));
        }
    } else if has("package-lock.json") {
        want("npm", &["ci", "--prefer-offline", "--no-audit", "--no-fund"], "package-lock.json", Some(NPM));
    }
    steps
}

/// [plan_install_in] at the checkout's root.
pub fn plan_install(dir: &str, on_path: impl Fn(&str) -> bool) -> Vec<InstallStep> {
    plan_install_in(dir, "", on_path)
}

/// Caches a cloned `node_modules` may hold that are keyed to the checkout
/// they were made in (absolute paths, its build state): dropped from the
/// clone, rebuilt on the next run.
const NODE_CACHES: [&str; 3] = [".cache", ".vite", ".vite-temp"];

/// What a cloned `.dart_tool` keeps: the package resolution. Build caches
/// (`flutter_build`, `build`, ...) hold the source checkout's paths and go.
const DART_TOOL_KEEPS: [&str; 4] = ["package_config.json", "package_graph.json", "version", "pub"];

/// A file under 64 KiB that names [from] (followed by a separator) names
/// [to] there instead: package-manager shims (pnpm's `.bin` scripts set an
/// absolute `NODE_PATH`) and resolution files.
fn repoint(file: &Path, from: &[String], to: &str) {
    let small = fs::symlink_metadata(file).is_ok_and(|m| m.is_file() && m.len() < 64 * 1024);
    let Some(text) = small.then(|| fs::read_to_string(file).ok()).flatten() else { return };
    let mut out = text.clone();
    for root in from.iter().filter(|r| !r.is_empty() && r.as_str() != to) {
        for (root, to) in spellings(root).iter().zip(spellings(to)) {
            for sep in ['/', '\\'] {
                out = out.replace(&format!("{root}{sep}"), &format!("{to}{sep}"));
            }
        }
    }
    if out != text {
        let _ = fs::write(file, out);
    }
}

/// The ways a package manager writes the folder [root], in a fixed order.
#[cfg(not(windows))]
fn spellings(root: &str) -> Vec<String> {
    vec![root.to_string()]
}

/// The ways a package manager writes the folder [root], in a fixed order:
/// `C:\a`, `C:/a`, `C:\\a` in JSON, and in a pnpm `sh` shim `/mnt/c/a` (once
/// `/proc/cygdrive/c/a`).
#[cfg(windows)]
fn spellings(root: &str) -> Vec<String> {
    let back = root.strip_prefix(r"\\?\").unwrap_or(root).replace('/', "\\");
    let forward = back.replace('\\', "/");
    let mut all = vec![back.replace('\\', r"\\"), back, forward.clone()];
    if let Some((drive, rest)) = forward.split_once(':') {
        all.extend(["/mnt/", "/proc/cygdrive/"].map(|mount| format!("{mount}{}{rest}", drive.to_lowercase())));
    }
    all
}

/// The shims in every `.bin` under [dir], links not followed, pointed from
/// [roots] at [to].
#[cfg(windows)]
fn repoint_shims(dir: &Path, roots: &[String], to: &str) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let path = entry.path();
        if entry.file_name() != ".bin" {
            repoint_shims(&path, roots, to);
            continue;
        }
        for shim in fs::read_dir(&path).into_iter().flatten().flatten() {
            repoint(&shim.path(), roots, to);
        }
    }
}

/// A fresh clone of [source]'s folder at [target], made the worktree's own:
/// its checkout-keyed caches dropped, the main checkout's path in its shims
/// pointed at the worktree, and a Dart resolution dated now (so `flutter`
/// does not take a pubspec newer than it as a reason to resolve again).
fn tidy_clone(target: &Path, source: CloneSource, main_root: &str, worktree_root: &str) {
    let mut roots = vec![main_root.to_string()];
    if let Ok(canonical) = fs::canonicalize(main_root) {
        roots.push(canonical.to_string_lossy().into_owned());
    }
    if source.installed == ".dart_tool" {
        for entry in fs::read_dir(target).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if !DART_TOOL_KEEPS.contains(&name.as_str()) {
                let path = entry.path();
                let _ = if path.is_dir() { fs::remove_dir_all(&path) } else { fs::remove_file(&path) };
            }
        }
        let config = target.join("package_config.json");
        repoint(&config, &roots, worktree_root);
        if let Ok(file) = fs::File::options().write(true).open(&config) {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
        return;
    }
    for cache in NODE_CACHES {
        let _ = fs::remove_dir_all(target.join(cache));
    }
    repoint(&target.join(".modules.yaml"), &roots, worktree_root);
    for entry in fs::read_dir(target.join(".bin")).into_iter().flatten().flatten() {
        repoint(&entry.path(), &roots, worktree_root);
    }
    // pnpm's packages have shims of their own, which on Windows find what
    // they run through an absolute NODE_PATH.
    #[cfg(windows)]
    repoint_shims(&target.join(".pnpm"), &roots, worktree_root);
}

/// npm's record of what it installed (`node_modules/.package-lock.json`)
/// agrees with the lockfile [lock]: every package it holds at the version,
/// integrity and source the lockfile has, and every one it lacks optional
/// (another platform's build).
fn npm_tree_matches(lock: &Value, hidden: &Value) -> bool {
    let (Some(want), Some(have)) = (lock.get("packages").and_then(Value::as_object), hidden.get("packages").and_then(Value::as_object)) else {
        return false;
    };
    let same = |a: &Value, b: &Value| ["version", "integrity", "resolved"].iter().all(|k| a.get(*k) == b.get(*k));
    have.iter().all(|(k, v)| want.get(k).is_some_and(|w| same(w, v)))
        && want.iter().filter(|(k, _)| !k.is_empty() && !have.contains_key(*k)).all(|(_, v)| v.get("optional") == Some(&Value::Bool(true)))
}

/// The main checkout's installed folder (in [main], the folder the lockfile
/// is in) is what its lockfile says: its install marker dated after the
/// lockfile, or, as git rewrites a lockfile it checks out unchanged, the
/// package manager's own record of the install matching it (npm's hidden
/// lockfile, pnpm's copy of the lockfile). Anything else is taken as stale.
fn install_matches_lock(source: CloneSource, main: &Path) -> bool {
    let (installed, lockfile) = (main.join(source.installed), main.join(source.lockfile));
    let marker = if source.marker.is_empty() { installed.clone() } else { installed.join(source.marker) };
    let dated = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    if let (Some(done), Some(locked)) = (dated(&marker), dated(&lockfile)) {
        if done >= locked {
            return true;
        }
    }
    let json = |p: &Path| fs::read_to_string(p).ok().and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
    match source {
        NPM => matches!((json(&lockfile), json(&marker)), (Some(lock), Some(hidden)) if npm_tree_matches(&lock, &hidden)),
        PNPM => matches!((fs::read(&lockfile), fs::read(installed.join(".pnpm").join("lock.yaml"))), (Ok(a), Ok(b)) if a == b),
        _ => false,
    }
}

/// [step]'s folder cloned from the main checkout at [main_root] into the
/// worktree at [worktree_root], or why it was not.
pub fn clone_installed(main_root: &str, worktree_root: &str, step: &InstallStep) -> Result<(), String> {
    let Some(source) = step.clone else { return Err("it has nothing to clone".into()) };
    let (main, here) = (join(main_root, &step.dir), join(worktree_root, &step.dir));
    let (from, to) = (main.join(source.installed), here.join(source.installed));
    let same = |a: &Path, b: &Path| matches!((fs::canonicalize(a), fs::canonicalize(b)), (Ok(a), Ok(b)) if a == b);
    if same(&main, &here) {
        return Err("it is the main checkout".into());
    }
    if !vacant(&to) {
        return Err(format!("{} is already there", source.installed));
    }
    if !fs::symlink_metadata(&from).is_ok_and(|m| m.is_dir()) {
        return Err(format!("the main checkout has no {}", source.installed));
    }
    let lock = |dir: &Path| fs::read(dir.join(source.lockfile)).ok();
    match (lock(&main), lock(&here)) {
        (Some(a), Some(b)) if a == b => {}
        (_, None) => return Err(format!("{} is not in the worktree", source.lockfile)),
        (None, _) => return Err(format!("the main checkout has no {}", source.lockfile)),
        _ => return Err(format!("{} differs from the main checkout's", source.lockfile)),
    }
    if !install_matches_lock(source, &main) {
        return Err(format!("the main checkout's {} is not installed from its {}", source.installed, source.lockfile));
    }
    crate::cow_clone::clone_in_checkout(&from, &to, Path::new(main_root), Path::new(worktree_root)).map_err(|e| match e {
        crate::cow_clone::CloneError::Unsupported(why) | crate::cow_clone::CloneError::Failed(why) => why,
    })?;
    tidy_clone(&to, source, main_root, worktree_root);
    Ok(())
}

fn last_line(output: &str) -> String {
    let line = output.lines().map(str::trim).rfind(|l| !l.is_empty()).unwrap_or_default();
    if line.chars().count() > 200 {
        format!("{}…", line.chars().take(200).collect::<String>())
    } else {
        line.into()
    }
}

fn because(output: &str) -> String {
    let why = last_line(output);
    if why.is_empty() {
        String::new()
    } else {
        format!(" ({why})")
    }
}

/// How one install step was met.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Installed {
    /// Its folder cloned copy-on-write from the main checkout.
    Cloned,
    /// The install ran and finished; why no clone, when one was looked for.
    Ran { no_clone: Option<String> },
    /// The install ran and did not finish: the sentence for the note.
    Failed(String),
    /// No clone, and its tool is not on PATH: the sentence for the note.
    Missing(String),
}

/// [step] met in the worktree at [worktree_root]: cloned from the main
/// checkout at [main_root] when it can be, else installed.
pub fn install_step(main_root: Option<&str>, worktree_root: &str, step: &InstallStep) -> Installed {
    let no_clone = match (main_root, step.clone) {
        (Some(main), Some(_)) => match clone_installed(main, worktree_root, step) {
            Ok(()) => return Installed::Cloned,
            Err(why) => Some(why),
        },
        _ => None,
    };
    if !step.tool_found {
        return Installed::Missing(step.missing_tool());
    }
    match run_install(worktree_root, step) {
        None => Installed::Ran { no_clone },
        Some(sentence) => Installed::Failed(sentence),
    }
}

/// [step]'s install run in the worktree at [worktree_root], at lowered
/// priority; the note's sentence when it did not finish.
pub fn run_install(worktree_root: &str, step: &InstallStep) -> Option<String> {
    let display = step.display();
    let mut command = crate::disclaim::command(resolve(&step.tool).unwrap_or_else(|| step.tool.clone().into()));
    command.args(&step.args).current_dir(join(worktree_root, &step.dir)).env("PATH", shell_path());
    crate::setup_queue::lower_priority(&mut command);
    let run = run_bounded(command, Some(INSTALL_TIMEOUT));
    if run.ok() {
        return None;
    }
    let place = step.place();
    Some(if run.timed_out {
        format!("`{display}`{place} was stopped after {} minutes", INSTALL_TIMEOUT.as_secs() / 60)
    } else if run.exit_code.is_none() {
        format!("`{display}`{place} could not start{}", because(&run.output))
    } else {
        format!("`{display}`{place} failed with exit {}{}", run.exit_code.unwrap(), because(&run.output))
    })
}

/// The installs of [dirs] (relative to the worktree at [worktree_root])
/// that clones from the main checkout at [main_root] met, done now: the
/// steps left to run, and a sentence for each that needs a tool not on PATH.
pub fn clone_dirs(main_root: Option<&str>, worktree_root: &str, dirs: &[String]) -> (Vec<InstallStep>, Vec<String>) {
    let mut left = Vec::new();
    let mut missing = Vec::new();
    for rel in dirs {
        for step in plan_install_in(worktree_root, rel, |tool| resolve(tool).is_some()) {
            let what = format!("{}{}", step.display(), step.place());
            let no_clone = match (main_root, step.clone) {
                (Some(main), Some(source)) => match clone_installed(main, worktree_root, &step) {
                    Ok(()) => {
                        println!("[engine] setup {worktree_root}: cloned {} for `{what}`", source.installed);
                        continue;
                    }
                    Err(why) => Some(why),
                },
                _ => None,
            };
            if let Some(why) = no_clone {
                println!("[engine] setup {worktree_root}: no clone for `{what}`: {why}");
            }
            if step.tool_found {
                left.push(step);
            } else {
                missing.push(step.missing_tool());
            }
        }
    }
    (left, missing)
}

/// The dependencies of [dirs] (relative to the worktree at [worktree_root])
/// installed: cloned from the main checkout at [main_root] where they can
/// be, the rest run as one job on the setup queue. The note, or None when
/// everything was met.
pub fn install_dirs(main_root: Option<&str>, worktree_root: &str, dirs: &[String]) -> Option<String> {
    let (left, missing) = clone_dirs(main_root, worktree_root, dirs);
    let failed: Vec<String> = if left.is_empty() {
        Vec::new()
    } else {
        let cap = || crate::setup_queue::cap(None);
        crate::setup_queue::global().run(cap, || {}, || left.iter().filter_map(|step| run_install(worktree_root, step)).collect())
    };
    let note: Vec<String> = failed.into_iter().chain(missing).collect();
    (!note.is_empty()).then(|| note.join("; "))
}

/// The main checkout of the worktree [dir] is in, and that worktree's root,
/// from git; None when [dir] is not in a linked worktree.
pub fn main_checkout_of(dir: &str) -> Option<(String, String)> {
    let asked = git_ok(dir, &["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
    if !asked.ok() {
        return None;
    }
    let mut lines = asked.output.lines().map(str::trim);
    let (top, common) = (lines.next()?.to_string(), lines.next()?);
    let common = Path::new(common);
    if common.file_name()? != ".git" {
        return None;
    }
    let main = common.parent()?.to_string_lossy().into_owned();
    let same = matches!((fs::canonicalize(&main), fs::canonicalize(&top)), (Ok(a), Ok(b)) if a == b);
    (!same).then_some((main, top))
}

/// Installs [dir]'s dependencies, cloned from the main checkout when [dir]
/// is in a linked worktree and they can be; its note, or None when
/// everything ran.
pub fn install_dependencies(dir: &str) -> Option<String> {
    if let Some((main, top)) = main_checkout_of(dir) {
        let rel = match (fs::canonicalize(dir), fs::canonicalize(&top)) {
            (Ok(d), Ok(t)) => d.strip_prefix(&t).ok().map(|r| r.to_string_lossy().replace('\\', "/")),
            _ => None,
        };
        if let Some(rel) = rel {
            return install_dirs(Some(&main), &top, &[rel]);
        }
    }
    install_dirs(None, dir, &[String::new()])
}

/// A login `$SHELL -lc` on macOS and Linux,
/// PowerShell on Windows.
pub(crate) fn shell_command(command: &str) -> Command {
    if cfg!(windows) {
        let shell = if resolve("pwsh").is_some() { "pwsh" } else { "powershell" };
        let mut c = Command::new(shell);
        c.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        c
    } else {
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/sh".into());
        let mut c = crate::disclaim::command(shell);
        c.args(["-lc", command]);
        c
    }
}

/// Every command, in order, even after one
/// fails; a sentence per failure.
pub fn run_setup_commands(worktree: &str, commands: &[String], environment: &[(String, String)]) -> Vec<String> {
    let mut problems = Vec::new();
    for command in commands {
        let mut c = shell_command(command);
        c.current_dir(worktree).env("PATH", shell_path());
        for (k, v) in environment {
            c.env(k, v);
        }
        crate::setup_queue::lower_priority(&mut c);
        let run = run_bounded(c, Some(SETUP_TIMEOUT));
        if run.ok() {
            continue;
        }
        problems.push(if run.timed_out {
            format!("the setup command `{command}` was stopped after {} minutes", SETUP_TIMEOUT.as_secs() / 60)
        } else if run.exit_code.is_none() {
            format!("the setup command `{command}` could not start{}", because(&run.output))
        } else {
            format!("the setup command `{command}` failed with exit {}{}", run.exit_code.unwrap(), because(&run.output))
        });
    }
    problems
}

/// A worktree's setup once its cheap part is done: what is left for the
/// setup queue, and what the note says so far.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prepared {
    /// The installs no clone met, whose tools are on PATH.
    pub installs: Vec<InstallStep>,
    /// The repo's setup commands.
    pub commands: Vec<String>,
    /// The installs that need a tool not on PATH, as the note's sentences.
    missing: Vec<String>,
    /// The copies and `.env` write that failed.
    problems: Vec<String>,
}

impl Prepared {
    /// Nothing is left to queue.
    pub fn done(&self) -> bool {
        self.installs.is_empty() && self.commands.is_empty()
    }

    /// What is left, in the words the briefing and the hover card use.
    pub fn pending(&self) -> Vec<String> {
        let installs = self.installs.iter().map(|s| format!("`{}`{}", s.display(), s.place()));
        installs.chain(self.commands.iter().map(|c| format!("the setup command `{c}`"))).collect()
    }
}

/// The cheap part of a worktree's provisioning once the checkout exists, at
/// once: copies, the clones of installed folders, `.env`. [environment] is
/// the thread's port variables for this worktree.
pub fn prepare(folder: &str, worktree: &str, config: &SetupConfig, environment: &[(String, String)]) -> Prepared {
    // Before anything runs there, so a build already sees the per-machine files.
    copy_worktree_includes(folder, worktree);
    let mut problems = copy_ignored_files(folder, worktree, &config.copy);
    let (installs, missing) = clone_dirs(Some(folder), worktree, &[String::new()]);
    let templated: Vec<(String, String)> = config.env.iter().filter_map(|(k, _)| environment.iter().find(|(e, _)| e == k).cloned()).collect();
    problems.extend(write_dot_env(worktree, &templated));
    Prepared { installs, commands: config.setup.clone(), missing, problems }
}

/// The rest of [prepared]: its installs then its setup commands, as one job
/// on the setup queue (capped by [data_root]'s setting). [queued] runs if
/// the job has to wait its turn, [started] when it begins; neither runs when
/// nothing was left. Returns the setup note, or None.
pub fn finish(
    prepared: Prepared,
    worktree: &str,
    environment: &[(String, String)],
    data_root: Option<&Path>,
    queued: impl FnOnce(),
    started: impl FnOnce(),
) -> Option<String> {
    let (failed, commands_failed) = if prepared.done() {
        (Vec::new(), Vec::new())
    } else {
        crate::setup_queue::global().run(
            || crate::setup_queue::cap(data_root),
            queued,
            || {
                started();
                let failed: Vec<String> = prepared.installs.iter().filter_map(|step| run_install(worktree, step)).collect();
                (failed, run_setup_commands(worktree, &prepared.commands, environment))
            },
        )
    };
    let install: Vec<String> = failed.into_iter().chain(prepared.missing).collect();
    let install = (!install.is_empty()).then(|| install.join("; "));
    let note: Vec<String> = install.into_iter().chain(prepared.problems).chain(commands_failed).collect();
    (!note.is_empty()).then(|| note.join("; "))
}

/// The whole of a worktree's provisioning once the checkout exists: copies,
/// install, `.env`, setup commands. Returns the setup note, or None.
pub fn set_up(folder: &str, worktree: &str, config: &SetupConfig, environment: &[(String, String)]) -> Option<String> {
    let prepared = prepare(folder, worktree, config, environment);
    finish(prepared, worktree, environment, None, || {}, || {})
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;
    use std::time::SystemTime;

    struct Dir(PathBuf);
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn scratch(name: &str) -> Dir {
        let dir = std::env::temp_dir().join(format!("cs-setup-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        Dir(dir)
    }

    fn put(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().into_owned()
    }

    /// Whether this temp folder's filesystem clones copy-on-write.
    fn clones_here(dir: &Path) -> bool {
        put(&dir.join("probe-src").join("f"), "x");
        let ok = crate::cow_clone::clone_tree(&dir.join("probe-src"), &dir.join("probe-dst")).is_ok();
        let _ = fs::remove_dir_all(dir.join("probe-src"));
        let _ = fs::remove_dir_all(dir.join("probe-dst"));
        ok
    }

    /// A main checkout and a worktree of it, both with [lock] as their npm
    /// lockfile, the main one installed after it.
    fn npm_pair(dir: &Path, lock: &str) -> (PathBuf, PathBuf) {
        let (main, wt) = (dir.join("main"), dir.join("wt"));
        for d in [&main, &wt] {
            put(&d.join("package-lock.json"), lock);
        }
        let nm = main.join("node_modules");
        put(&nm.join("left-pad").join("index.js"), "module.exports = 1;\n");
        put(&nm.join(".vite").join("deps").join("_metadata.json"), &format!("{{\"root\":\"{}\"}}", s(&main)));
        put(&nm.join(".bin").join("pnpm-shim"), &format!("export NODE_PATH=\"{}/node_modules/.pnpm/node_modules\"\n", s(&main)));
        put(&nm.join(".package-lock.json"), lock);
        (main, wt)
    }

    #[test]
    fn javascript_installs_prefer_the_cache_and_say_what_they_could_clone() {
        let dir = scratch("plan");
        let d = &dir.0;
        put(&d.join("package-lock.json"), "{}");
        let steps = plan_install(&s(d), |_| true);
        assert_eq!(steps.len(), 1);
        assert_eq!(steps[0].display(), "npm ci --prefer-offline --no-audit --no-fund");
        assert_eq!(steps[0].clone, Some(NPM));
        put(&d.join("pnpm-lock.yaml"), "");
        assert_eq!(plan_install(&s(d), |_| true)[0].display(), "pnpm install --frozen-lockfile --prefer-offline");
        fs::remove_file(d.join("pnpm-lock.yaml")).unwrap();
        put(&d.join("yarn.lock"), "");
        assert_eq!(plan_install(&s(d), |_| true)[0].display(), "yarn install --frozen-lockfile --prefer-offline");
        put(&d.join(".yarnrc.yml"), "nodeLinker: node-modules\n");
        let berry = &plan_install(&s(d), |_| true)[0];
        assert_eq!((berry.display().as_str(), berry.clone), ("yarn install --immutable", Some(YARN_BERRY)));
    }

    #[test]
    fn a_missing_tool_reads_as_before() {
        let dir = scratch("missing");
        put(&dir.0.join("package-lock.json"), "{}");
        let step = &plan_install(&s(&dir.0), |_| false)[0];
        assert!(!step.tool_found);
        assert_eq!(
            step.missing_tool(),
            "package-lock.json is here, but npm is not on PATH, so `npm ci --prefer-offline --no-audit --no-fund` was not run"
        );
        let sub = &plan_install_in(&s(&dir.0), "client", |_| false);
        assert!(sub.is_empty(), "no lockfile in client/");
    }

    #[test]
    fn a_matching_lockfile_clones_node_modules_and_makes_it_the_worktrees_own() {
        let dir = scratch("clone");
        if !clones_here(&dir.0) {
            eprintln!("skipped: this filesystem has no copy-on-write clones");
            return;
        }
        let (main, wt) = npm_pair(&dir.0, "{\"lockfileVersion\":3}");
        let step = plan_install(&s(&wt), |_| false).remove(0);
        // Met with no npm on PATH at all: nothing was installed.
        assert_eq!(install_step(Some(&s(&main)), &s(&wt), &step), Installed::Cloned);
        let nm = wt.join("node_modules");
        assert!(!fs::symlink_metadata(&nm).unwrap().file_type().is_symlink(), "a clone, never a link");
        assert_eq!(fs::read_to_string(nm.join("left-pad").join("index.js")).unwrap(), "module.exports = 1;\n");
        assert!(!nm.join(".vite").exists(), "a checkout-keyed cache is dropped");
        assert!(main.join("node_modules").join(".vite").exists(), "from the clone only");
        assert_eq!(
            fs::read_to_string(nm.join(".bin").join("pnpm-shim")).unwrap(),
            format!("export NODE_PATH=\"{}/node_modules/.pnpm/node_modules\"\n", s(&wt))
        );
        assert!(fs::read_to_string(main.join("node_modules").join(".bin").join("pnpm-shim")).unwrap().contains(&s(&main)));
    }

    #[test]
    fn no_clone_when_the_lockfiles_differ_the_main_is_stale_or_has_nothing() {
        let dir = scratch("noclone");
        let (main, wt) = npm_pair(&dir.0, "{\"a\":1}");
        let step = plan_install(&s(&wt), |_| true).remove(0);
        put(&wt.join("package-lock.json"), "{\"a\":2}");
        assert_eq!(clone_installed(&s(&main), &s(&wt), &step), Err("package-lock.json differs from the main checkout's".into()));
        put(&wt.join("package-lock.json"), "{\"a\":1}");
        // The main checkout pulled a lockfile after its last install.
        let marker = main.join("node_modules").join(".package-lock.json");
        let old = SystemTime::now() - Duration::from_secs(3600);
        fs::File::options().write(true).open(&marker).unwrap().set_modified(old).unwrap();
        assert_eq!(
            clone_installed(&s(&main), &s(&wt), &step),
            Err("the main checkout's node_modules is not installed from its package-lock.json".into())
        );
        fs::remove_dir_all(main.join("node_modules")).unwrap();
        assert_eq!(clone_installed(&s(&main), &s(&wt), &step), Err("the main checkout has no node_modules".into()));
        assert!(!wt.join("node_modules").exists());
    }

    #[test]
    fn an_older_install_counts_when_the_package_managers_record_matches_the_lockfile() {
        let lock = json!({"packages": {
            "": {"name": "web"},
            "node_modules/a": {"version": "1.0.0", "integrity": "sha512-a", "resolved": "https://r/a"},
            "node_modules/@esbuild/win32-x64": {"version": "0.1.0", "optional": true},
        }});
        let mut hidden = json!({"packages": {
            "node_modules/a": {"version": "1.0.0", "integrity": "sha512-a", "resolved": "https://r/a"},
        }});
        assert!(npm_tree_matches(&lock, &hidden), "another platform's optional build is not installed");
        hidden["packages"]["node_modules/a"]["version"] = json!("0.9.0");
        assert!(!npm_tree_matches(&lock, &hidden));
        let mut lacks = lock.clone();
        lacks["packages"]["node_modules/b"] = json!({"version": "2.0.0"});
        hidden["packages"]["node_modules/a"]["version"] = json!("1.0.0");
        assert!(!npm_tree_matches(&lacks, &hidden), "a required package is missing");

        // git checked the lockfile out again after the install, unchanged.
        let dir = scratch("redated");
        let (main, _) = npm_pair(&dir.0, &lock.to_string());
        put(&main.join("node_modules").join(".package-lock.json"), &hidden.to_string());
        let old = SystemTime::now() - Duration::from_secs(3600);
        let marker = main.join("node_modules").join(".package-lock.json");
        fs::File::options().write(true).open(&marker).unwrap().set_modified(old).unwrap();
        assert!(install_matches_lock(NPM, &main));
        put(&main.join("node_modules").join(".pnpm").join("lock.yaml"), "lockfileVersion: 9\n");
        put(&main.join("pnpm-lock.yaml"), "lockfileVersion: 9\n");
        let modules = main.join("node_modules").join(".modules.yaml");
        put(&modules, "");
        fs::File::options().write(true).open(&modules).unwrap().set_modified(old).unwrap();
        assert!(install_matches_lock(PNPM, &main));
    }

    #[test]
    fn an_installed_folder_already_there_is_left_for_the_install() {
        let dir = scratch("there");
        let (main, wt) = npm_pair(&dir.0, "{}");
        put(&wt.join("node_modules").join("mine"), "keep");
        let step = plan_install(&s(&wt), |_| true).remove(0);
        assert_eq!(clone_installed(&s(&main), &s(&wt), &step), Err("node_modules is already there".into()));
        assert!(wt.join("node_modules").join("mine").exists());
    }

    #[test]
    fn a_cloned_dart_tool_keeps_only_its_resolution_dated_now() {
        let dir = scratch("dart");
        if !clones_here(&dir.0) {
            return;
        }
        let (main, wt) = (dir.0.join("main"), dir.0.join("wt"));
        for d in [&main, &wt] {
            put(&d.join("pubspec.yaml"), "name: app\n");
            put(&d.join("pubspec.lock"), "packages: {}\n");
        }
        let tool = main.join(".dart_tool");
        put(&tool.join("package_config.json"), &format!("{{\"rootUri\":\"file://{}/packages/core\"}}", s(&main)));
        put(&tool.join("flutter_build").join("dart_plugin_registrant.dart"), &s(&main));
        put(&tool.join("pub").join("bin").join("x"), "");
        let step = plan_install(&s(&wt), |_| true).remove(0);
        let before = SystemTime::now() - Duration::from_secs(1);
        assert_eq!(clone_installed(&s(&main), &s(&wt), &step), Ok(()));
        let cloned = wt.join(".dart_tool");
        assert!(!cloned.join("flutter_build").exists());
        assert!(cloned.join("pub").join("bin").join("x").exists());
        let config = cloned.join("package_config.json");
        assert_eq!(fs::read_to_string(&config).unwrap(), format!("{{\"rootUri\":\"file://{}/packages/core\"}}", s(&wt)));
        assert!(fs::metadata(&config).unwrap().modified().unwrap() >= before);
    }

    #[test]
    fn a_repointed_path_must_end_at_a_separator() {
        let dir = scratch("repoint");
        let file = dir.0.join("shim");
        put(&file, "/a/app/x /a/app-site/y");
        repoint(&file, &["/a/app".into()], "/wt/app");
        assert_eq!(fs::read_to_string(&file).unwrap(), "/wt/app/x /a/app-site/y");
    }
}
