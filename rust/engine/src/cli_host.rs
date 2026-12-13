// `slatectl` for the chats the engine runs: the launcher under the data root, the
// variables a chat is given, the request files taken from its pane's `cli/`,
// and what the run commands need beyond the engine's sessions: the run
// targets in a checkout,
// a terminal's text, and the URL a dev server printed. The engine answers
// only while no app window holds the workspace; `cli-host.lease` tells the
// client it does.

use std::collections::VecDeque;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::slatectl_catalog::{ACK_SUFFIX, DIR_NAME, PANE_DIR_ENV, PANE_ID_ENV, REQUEST_SUFFIX, RESULT_SUFFIX, ROOT_DIR_ENV};

/// Beside `app-attached.lease`: the engine heartbeats it while it answers a
/// workspace's requests, in the same format.
pub const LEASE: &str = "cli-host.lease";

/// `COMMANDSLATE_CLI`: the launcher's own path, for shells that reset PATH.
const EXE_ENV: &str = "COMMANDSLATE_CLI";

/// How much sooner than the CLI's deadline an answer is written, so it is heard.
const ANSWER_MARGIN_MS: i64 = 3000;

/// Requests older than this are orphans, never acted on.
const MAX_AGE_MS: i64 = 10 * 60 * 1000;

/// The launcher directory under [data_root].
pub fn bin_dir(data_root: &Path) -> PathBuf {
    data_root.join("cli-bin")
}

/// Writes `slatectl` (and `slatectl.cmd` on Windows) to run this engine's
/// `cli` mode, when it changed. The launcher a shell should call, or None.
pub fn ensure_launcher(data_root: &Path) -> Option<PathBuf> {
    let engine = std::env::current_exe().ok()?;
    let engine = engine.to_string_lossy().into_owned();
    let dir = bin_dir(data_root);
    fs::create_dir_all(&dir).ok()?;
    let sh = dir.join("slatectl");
    write_if_changed(&sh, &shell_launcher(&engine, cfg!(windows)))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&sh, fs::Permissions::from_mode(0o755)).ok()?;
    }
    if !cfg!(windows) {
        return Some(sh);
    }
    let cmd = dir.join("slatectl.cmd");
    write_if_changed(&cmd, &cmd_launcher(&engine))?;
    Some(cmd)
}

/// On Windows (Git Bash) the path takes forward slashes.
fn shell_launcher(engine: &str, windows: bool) -> String {
    let q = |s: &str| {
        let v = if windows { s.replace('\\', "/") } else { s.to_string() };
        format!("'{}'", v.replace('\'', r"'\''"))
    };
    format!("#!/bin/sh\nif [ ! -e {e} ]; then\n  echo '{gone}' >&2\n  exit 127\nfi\nexec {e} 'cli' \"$@\"\n", e = q(engine), gone = GONE,)
}

fn cmd_launcher(engine: &str) -> String {
    format!(
        "@echo off\r\nif not exist \"{engine}\" (\r\n  echo {GONE} 1>&2\r\n  exit /b 127\r\n)\r\n\"{engine}\" \"cli\" %*\r\nexit /b %ERRORLEVEL%\r\n"
    )
}

const GONE: &str = "slatectl: CommandSlate was moved or removed, so this command cannot \
run. Open CommandSlate once to repair it, or reinstall it.";

fn write_if_changed(file: &Path, content: &str) -> Option<()> {
    if fs::read_to_string(file).is_ok_and(|old| old == content) {
        return Some(());
    }
    fs::write(file, content).ok()
}

/// What a chat's process is given so its shell finds this engine's
/// `slatectl` first and files requests under its own pane: its launch
/// variables, and the launcher's folder ahead of PATH.
pub fn chat_env(data_root: &Path, workspace: &Path, pane_dir: &Path, pane_id: &str) -> Vec<(String, String)> {
    let Some(launcher) = ensure_launcher(data_root) else {
        return Vec::new();
    };
    let _ = fs::create_dir_all(pane_dir.join(DIR_NAME));
    let bin = bin_dir(data_root);
    let path = std::env::var_os("PATH").unwrap_or_default();
    let mut parts = vec![bin];
    parts.extend(std::env::split_paths(&path).filter(|p| p != &bin_dir(data_root)));
    let joined = std::env::join_paths(parts).map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let text = |p: &Path| p.to_string_lossy().into_owned();
    vec![
        (PANE_DIR_ENV.into(), text(pane_dir)),
        (PANE_ID_ENV.into(), pane_id.into()),
        (ROOT_DIR_ENV.into(), text(workspace)),
        (EXE_ENV.into(), text(&launcher)),
        ("PATH".into(), joined),
    ]
}

/// Tells the client the engine answers [workspace]'s requests, at most every
/// five seconds.
pub fn heartbeat(workspace: &Path) {
    let file = workspace.join(LEASE);
    let fresh = fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age.as_secs() < 5);
    if !fresh {
        let body = format!("{}\npid={}\n", crate::threads::dart_utc_now(), std::process::id());
        let _ = fs::write(file, body);
    }
}

/// One `slatectl` request, taken.
#[derive(Clone)]
pub struct Request {
    pub id: String,
    pub command: String,
    pub args: Map<String, Value>,
    pub cwd: String,
    /// When the CLI stops waiting, in ms since the epoch.
    deadline_ms: i64,
    timeout_ms: i64,
}

impl Request {
    pub fn string(&self, name: &str) -> Option<String> {
        self.args.get(name).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
    }

    pub fn flag(&self, name: &str) -> bool {
        self.args.get(name) == Some(&Value::Bool(true))
    }

    pub fn integer(&self, name: &str) -> Option<i64> {
        match self.args.get(name)? {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }
    }

    /// What is left of the CLI's wait, less the margin.
    pub fn answer_budget_ms(&self, now_ms: i64) -> i64 {
        self.deadline_ms - ANSWER_MARGIN_MS - now_ms
    }

    /// `--wait` (or [default_s]) within the CLI's own wait.
    pub fn wait_budget_ms(&self, default_s: i64) -> i64 {
        let asked = self.integer("wait").unwrap_or(default_s) * 1000;
        let ceiling = self.timeout_ms - 5000;
        if ceiling <= 0 {
            return 0;
        }
        asked.min(ceiling).max(0)
    }
}

/// An answer to a CLI request.
pub struct Answer {
    pub status: &'static str,
    pub text: String,
    pub data: Map<String, Value>,
}

impl Answer {
    pub fn ok(text: impl Into<String>, data: Value) -> Answer {
        Answer::of("ok", text, data)
    }

    pub fn of(status: &'static str, text: impl Into<String>, data: Value) -> Answer {
        Answer {
            status,
            text: text.into(),
            data: match data {
                Value::Object(map) => map,
                _ => Map::new(),
            },
        }
    }

    pub fn error(status: &'static str, text: impl Into<String>) -> Answer {
        Answer::of(status, text, Value::Null)
    }
}

/// Every request waiting in [pane_dir]'s `cli/`, claimed one at a time: the ack created exclusively, then the request read and
/// removed. An orphan is dropped unanswered.
pub fn take(pane_dir: &Path, now_ms: i64) -> Vec<Request> {
    let dir = pane_dir.join(DIR_NAME);
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for path in entries.flatten().map(|e| e.path()) {
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        let Some(id) = name.strip_suffix(REQUEST_SUFFIX) else {
            continue;
        };
        if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
            continue;
        }
        let mark = dir.join(format!("{id}{ACK_SUFFIX}"));
        if fs::OpenOptions::new().write(true).create_new(true).open(&mark).is_err() {
            continue;
        }
        let body = fs::read_to_string(&path).ok();
        let _ = fs::remove_file(&path);
        let Some(request) = body.and_then(|b| decode(&b)) else {
            continue;
        };
        let asked = request.deadline_ms - request.timeout_ms;
        if now_ms - asked > MAX_AGE_MS {
            continue;
        }
        out.push(request);
    }
    out
}

/// A timestamp as the CLIs write it: local time with no offset, or UTC
/// with a `Z`.
fn parse_time(text: &str) -> Option<i64> {
    if let Ok(t) = chrono::DateTime::parse_from_rfc3339(text) {
        return Some(t.timestamp_millis());
    }
    let naive = chrono::NaiveDateTime::parse_from_str(text, "%Y-%m-%dT%H:%M:%S%.f").ok()?;
    naive.and_local_timezone(chrono::Local).earliest().map(|t| t.timestamp_millis())
}

fn decode(body: &str) -> Option<Request> {
    let raw: Value = serde_json::from_str(body).ok()?;
    let raw = raw.as_object()?;
    let id = raw.get("requestId")?.as_str().filter(|s| !s.is_empty())?;
    let command = raw.get("command")?.as_str().filter(|s| !s.is_empty())?;
    let timeout_ms = raw.get("timeoutMs").and_then(Value::as_i64).unwrap_or(30_000);
    let asked = raw.get("requestedAt").and_then(Value::as_str).and_then(parse_time).unwrap_or(0);
    Some(Request {
        id: id.into(),
        command: command.into(),
        args: raw.get("args").and_then(Value::as_object).cloned().unwrap_or_default(),
        cwd: raw.get("cwd").and_then(Value::as_str).unwrap_or_default().into(),
        deadline_ms: asked + timeout_ms,
        timeout_ms,
    })
}

/// Writes the answer through a temp file and a rename, so the CLI never
/// reads half of one.
pub fn respond(pane_dir: &Path, request_id: &str, answer: &Answer) {
    let dir = pane_dir.join(DIR_NAME);
    let body = json!({
        "requestId": request_id,
        "ok": answer.status == "ok",
        "status": answer.status,
        "message": answer.text,
        "data": answer.data,
    });
    let file = dir.join(format!("{request_id}{RESULT_SUFFIX}"));
    let tmp = dir.join(format!("{request_id}{RESULT_SUFFIX}.tmp-{}", std::process::id()));
    let written = fs::File::create(&tmp).and_then(|mut f| {
        f.write_all(crate::protocol::dart_json(&body).as_bytes())?;
        f.sync_all()
    });
    if written.is_ok() && fs::rename(&tmp, &file).is_err() {
        let _ = fs::remove_file(&file);
        let _ = fs::rename(&tmp, &file);
    }
}

// ----------------------------------------------------------------- targets

/// One thing `run start` can start.
#[derive(Clone, Debug)]
pub struct Target {
    pub stack: &'static str,
    pub project: String,
    pub action: String,
    pub dir: String,
    pub command: String,
    pub long_running: bool,
    pub is_default: bool,
    pub folder_leaf: String,
}

impl Target {
    pub fn id(&self) -> String {
        format!("{}:{}", self.project, self.action)
    }

    pub fn stack_name(&self) -> &'static str {
        match self.stack {
            "node" => "Node",
            "flutter" => "Flutter",
            "dotnet" => ".NET",
            _ => "Shell",
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id(),
            "stack": self.stack,
            "project": self.project,
            "action": self.action,
            "dir": self.dir,
            "command": self.command,
            "longRunning": self.long_running,
            "default": self.is_default,
        })
    }
}

pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out = out.trim_matches('-').to_string();
    if out.is_empty() {
        "project".into()
    } else {
        out
    }
}

pub fn quote(arg: &str) -> String {
    if cfg!(windows) {
        return if arg.chars().any(|c| c.is_whitespace() || c == '"') { format!("\"{}\"", arg.replace('"', "\\\"")) } else { arg.to_string() };
    }
    if !arg.is_empty() && arg.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c)) {
        return arg.to_string();
    }
    format!("'{}'", arg.replace('\'', r"'\''"))
}

fn in_dir(dir: &str, command: &str) -> String {
    if cfg!(windows) {
        format!("cd /d {} && {command}", quote(dir))
    } else {
        format!("cd {} && {command}", quote(dir))
    }
}

const NODE_SKIP: &[&str] = &["build", "node_modules", "dist", "out", "coverage"];
const FLUTTER_SKIP: &[&str] =
    &["build", ".dart_tool", ".git", "node_modules", ".idea", ".vscode", "ios", "android", "windows", "linux", "macos", "web", ".symlinks"];
const DOTNET_SKIP: &[&str] = &["bin", "obj", "node_modules", "build", "dist", "out"];

/// Every file named by [is_marker] within three levels of [root],
/// breadth-first, never entering a hidden folder or one in [skip].
fn markers(root: &Path, skip: &[&str], is_marker: impl Fn(&str) -> bool) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut frontier = VecDeque::from([(root.to_path_buf(), 0)]);
    while let Some((dir, depth)) = frontier.pop_front() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        let mut children: Vec<_> = entries.flatten().collect();
        children.sort_by_key(|e| e.file_name());
        for entry in children {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                let lower = name.to_lowercase();
                if depth < 3 && !name.starts_with('.') && !skip.contains(&lower.as_str()) {
                    frontier.push_back((entry.path(), depth + 1));
                }
            } else if kind.is_file() && is_marker(&name) {
                found.push(entry.path());
            }
        }
    }
    found
}

/// The run targets for npm scripts, Flutter apps and packages, and .NET
/// projects found in [checkout].
pub fn targets(checkout: &Path) -> Vec<Target> {
    let leaf = checkout.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let mut out = Vec::new();
    for file in markers(checkout, NODE_SKIP, |n| n.eq_ignore_ascii_case("package.json")) {
        let dir = file.parent().unwrap_or(checkout).to_string_lossy().into_owned();
        let parsed: Value = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
        let name =
            parsed.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| leaf_of(&dir));
        let scripts: Vec<String> =
            parsed.get("scripts").and_then(Value::as_object).map(|m| m.keys().filter(|k| !k.is_empty()).cloned().collect()).unwrap_or_default();
        let preferred = if scripts.iter().any(|s| s == "dev") {
            "dev".to_string()
        } else if scripts.iter().any(|s| s == "start") {
            "start".to_string()
        } else {
            scripts.iter().find(|s| long_running_script(s)).cloned().unwrap_or_default()
        };
        for script in &scripts {
            out.push(Target {
                stack: "node",
                project: name.clone(),
                action: script.clone(),
                dir: dir.clone(),
                command: in_dir(&dir, &format!("npm run {}", quote(script))),
                long_running: long_running_script(script),
                is_default: *script == preferred,
                folder_leaf: leaf.clone(),
            });
        }
    }
    for file in markers(checkout, FLUTTER_SKIP, |n| n == "pubspec.yaml") {
        let text = fs::read_to_string(&file).unwrap_or_default();
        if !text.lines().any(|l| l.trim_start().starts_with("sdk: flutter")) {
            continue;
        }
        let dir_path = file.parent().unwrap_or(checkout);
        let dir = dir_path.to_string_lossy().into_owned();
        let name = text
            .lines()
            .find_map(|l| l.strip_prefix("name:"))
            .map(|n| n.trim().trim_matches(['"', '\'']).to_string())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| leaf_of(&dir));
        let runnable = dir_path.join("lib").join("main.dart").is_file();
        let actions = [
            ("pubGet", "flutter pub get"),
            ("upgrade", "flutter pub upgrade"),
            ("analyze", "flutter analyze"),
            ("test", "flutter test"),
            ("run", "flutter run --debug"),
            ("clean", "flutter clean"),
            ("format", "dart format ."),
        ];
        for (action, command) in actions {
            if action == "run" && !runnable {
                continue;
            }
            out.push(Target {
                stack: "flutter",
                project: name.clone(),
                action: action.into(),
                dir: dir.clone(),
                command: in_dir(&dir, command),
                long_running: action == "run",
                is_default: action == "run",
                folder_leaf: leaf.clone(),
            });
        }
    }
    for file in markers(checkout, DOTNET_SKIP, |n| n.to_lowercase().ends_with(".csproj")) {
        let text = fs::read_to_string(&file).unwrap_or_default();
        let runnable = text.contains("<OutputType>Exe") || text.contains("<OutputType>WinExe") || text.contains("Microsoft.NET.Sdk.Web");
        let name = file.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let dir = file.parent().unwrap_or(checkout).to_string_lossy().into_owned();
        let project = quote(&file.to_string_lossy());
        for action in ["restore", "build", "test", "run", "watch", "clean", "format"] {
            let runs = action == "run" || action == "watch";
            if runs && !runnable {
                continue;
            }
            let configured = matches!(action, "build" | "test" | "run" | "watch");
            let verb = if action == "watch" { "watch run".to_string() } else { action.to_string() };
            let command = format!("dotnet {verb} --project {project}{}", if configured { " -c Debug" } else { "" });
            out.push(Target {
                stack: "dotnet",
                project: name.clone(),
                action: action.into(),
                dir: dir.clone(),
                command,
                long_running: runs,
                is_default: action == "run" && runnable,
                folder_leaf: leaf.clone(),
            });
        }
    }
    out
}

fn leaf_of(dir: &str) -> String {
    Path::new(dir).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn long_running_script(name: &str) -> bool {
    let name = name.to_lowercase();
    ["dev", "develop", "watch", "serve", "start"]
        .iter()
        .any(|d| name == *d || name.starts_with(&format!("{d}:")) || name.starts_with(&format!("{d}-")))
}

/// Targets in, above or below [dir].
pub fn near(targets: &[Target], dir: &str) -> Vec<Target> {
    let here = Path::new(dir);
    targets
        .iter()
        .filter(|t| {
            let d = Path::new(&t.dir);
            d == here || here.starts_with(d) || d.starts_with(here)
        })
        .cloned()
        .collect()
}

/// The run target [typed] names, or why none fits.
pub fn resolve(typed: &str, targets: &[Target], here: &str) -> Result<Target, String> {
    let (project_part, action_part) = match typed.rfind(':') {
        Some(i) => (&typed[..i], Some(&typed[i + 1..])),
        None => (typed, None),
    };
    let key = slug(project_part);
    let in_here = project_part.trim() == ".";
    let of_project: Vec<&Target> =
        targets.iter().filter(|t| if in_here { Path::new(&t.dir) == Path::new(here) } else { slug(&t.project) == key }).collect();
    if of_project.is_empty() {
        let mut names: Vec<&str> = targets.iter().map(|t| t.project.as_str()).collect();
        names.sort();
        names.dedup();
        return Err(if in_here {
            format!("Nothing runnable was found in {here}.")
        } else if names.is_empty() {
            "Nothing runnable was found in this checkout.".into()
        } else {
            format!("No project called \"{project_part}\". Projects: {}.", names.join(", "))
        });
    }
    let first = &of_project[0].project;
    let picked: Vec<&Target> = match action_part.filter(|a| !a.is_empty()) {
        None => {
            let picked: Vec<_> = of_project.iter().copied().filter(|t| t.is_default).collect();
            if picked.is_empty() {
                let ids: Vec<String> = of_project.iter().map(|t| t.id()).collect();
                return Err(format!("\"{first}\" has no default action. Pick one: {}.", ids.join(", ")));
            }
            picked
        }
        Some(action) => {
            let a = action.to_lowercase();
            let picked: Vec<_> = of_project.iter().copied().filter(|t| t.action.to_lowercase() == a).collect();
            if picked.is_empty() {
                let actions: Vec<&str> = of_project.iter().map(|t| t.action.as_str()).collect();
                return Err(format!("\"{first}\" has no action \"{action}\". It has: {}.", actions.join(", ")));
            }
            picked
        }
    };
    if picked.len() > 1 {
        let wher: Vec<String> = picked.iter().map(|t| format!("{} in {}", t.stack_name(), t.folder_leaf)).collect();
        return Err(format!("\"{typed}\" matches more than one project ({}). Run it from inside the one you mean.", wher.join("; ")));
    }
    Ok(picked[0].clone())
}

// ----------------------------------------------------------------- output

/// A terminal's bytes as the lines a person reads: escape sequences dropped,
/// a carriage return starting its line over, a backspace taking a character
/// back, and the blank rows at the end gone.
pub fn screen_text(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut lines: Vec<String> = Vec::new();
    let mut line = String::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '\u{1b}' => match chars.next() {
                Some('[') => {
                    // CSI: parameters, then one final byte.
                    for c in chars.by_ref() {
                        if ('@'..='~').contains(&c) {
                            break;
                        }
                    }
                }
                Some(']') | Some('P') | Some('_') | Some('^') => {
                    // OSC and friends end at BEL or ESC \.
                    while let Some(c) = chars.next() {
                        if c == '\u{7}' {
                            break;
                        }
                        if c == '\u{1b}' {
                            chars.next();
                            break;
                        }
                    }
                }
                Some('(') | Some(')') => {
                    chars.next();
                }
                _ => {}
            },
            '\r' => {
                if chars.peek() != Some(&'\n') {
                    line.clear();
                }
            }
            '\n' => lines.push(std::mem::take(&mut line)),
            '\u{8}' => {
                line.pop();
            }
            c if (c as u32) < 0x20 && c != '\t' => {}
            c => line.push(c),
        }
    }
    lines.push(line);
    while lines.last().is_some_and(|l| l.trim().is_empty()) {
        lines.pop();
    }
    lines.iter().map(|l| l.trim_end()).collect::<Vec<_>>().join("\n")
}

/// The last [max] lines of [text].
pub fn last_lines(text: &str, max: usize) -> String {
    let lines: Vec<&str> = text.split('\n').collect();
    lines[lines.len().saturating_sub(max)..].join("\n")
}

/// The newest local URL a dev server printed: `0.0.0.0` and `[::]` mean this machine.
pub fn latest_url(text: &str) -> Option<String> {
    let pattern =
        regex::Regex::new(r"https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[A-Za-z0-9-]+\.local)(?::\d{2,5})?(?:/[^\s'\x22<>)\]]*)?").ok()?;
    let found = pattern.find_iter(text).last()?.as_str();
    let url = found.trim_end_matches(['.', ',', ';']).replace("0.0.0.0", "localhost").replace("[::]", "localhost");
    Some(url)
}

/// What a hot reload or restart sends to a dev server that takes a key,
/// by the command and what it printed: None for one that has no key.
pub fn hot_keys(command: &str, output: &str, restart: bool) -> Option<(&'static str, &'static [u8])> {
    let lower = command.to_lowercase();
    if lower.contains("flutter run") || output.contains("Flutter run key commands") {
        return Some(("flutter run", if restart { b"R" } else { b"r" }));
    }
    if lower.contains("expo") || lower.contains("react-native") || output.contains("Metro") {
        return Some(("Metro", b"r"));
    }
    if lower.contains("dotnet watch") {
        return Some(("dotnet watch", if restart { b"\x12" } else { b"" }));
    }
    None
}
