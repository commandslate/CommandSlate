// CommandSlate's tool server (`cs-engine mcp`, `mcp_server.rs`) for a chat
// the engine runs:
// the variables its tools read, a record under
// `workspace-mcp/sessions/` naming them by a token only the CLI holds, and
// the server entry each harness is given. The shared host when it answers,
// else a stdio relay of the chat's own, since a CLI never retries a server
// that was down when it started.

use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde_json::{json, Map, Value};

use crate::protocol::{dart_json, dart_json_indented};
use crate::threads::ChatTarget;
use crate::workspaces::{self, write_file};

/// It namespaces every pane's tools.
pub const SERVER_NAME: &str = "commandslate-mcp";

/// The variable a Codex chat reads its token from, so it is on no command line.
pub const TOKEN_VARIABLE: &str = "COMMANDSLATE_MCP_TOKEN";

const QUESTION_SECONDS: i64 = 600;

/// A harness's own tool timeout outlasts a question's.
const MARGIN_SECONDS: i64 = 120;

/// How the tool server is started: this engine's `mcp`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerLaunch {
    pub command: String,
    pub args: Vec<String>,
}

/// This engine's own `mcp`, which serves the tools, the shared host and
/// the hooks. Err says why there is none (the engine cannot name its own
/// executable).
pub fn locate(_data_root: &Path) -> Result<ServerLaunch, String> {
    let exe = std::env::current_exe().map_err(|e| format!("the engine cannot find its own executable: {e}"))?;
    engine_from(&exe).map(|engine| launch_of(&engine))
}

fn engine_name() -> &'static str {
    if cfg!(windows) {
        "cs-engine.exe"
    } else {
        "cs-engine"
    }
}

/// [exe] when it is the engine, else the engine beside it or above it (a
/// test binary's `target/debug/deps` sits under the engine's folder).
fn engine_from(exe: &Path) -> Result<PathBuf, String> {
    if exe.file_name().is_some_and(|n| n == engine_name()) {
        return Ok(exe.to_path_buf());
    }
    exe.ancestors()
        .skip(1)
        .take(3)
        .map(|dir| dir.join(engine_name()))
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| format!("no {} was found beside {}", engine_name(), exe.to_string_lossy()))
}

/// `<engine> mcp`.
pub fn launch_of(engine: &Path) -> ServerLaunch {
    ServerLaunch { command: engine.to_string_lossy().into_owned(), args: vec!["mcp".into()] }
}

/// How long a probe waits for `tools/list`.
fn probe_budget(_launch: &ServerLaunch) -> std::time::Duration {
    std::time::Duration::from_secs(20)
}

/// Starts [launch], says MCP `initialize` and asks `tools/list`: Ok with how
/// many tools it lists, else why it could not. The server is told it is a
/// probe (`PROBE_ENV`), so it serves no pane and makes no workspace.
fn probe(launch: &ServerLaunch, cwd: &Path, budget: std::time::Duration) -> Result<usize, String> {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::process::{Command, Stdio};
    use std::sync::mpsc;
    let mut child = Command::new(&launch.command)
        .args(&launch.args)
        .env(crate::mcp_server::context::PROBE_ENV, "1")
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("{} could not be started: {e}", launch.command))?;
    let (lines, read) = mpsc::channel::<String>();
    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Err("it has no stdout".into());
    };
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if lines.send(line).is_err() {
                break;
            }
        }
    });
    // Its last words, without waiting on a pipe a child of its own may hold open.
    let said = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
    let (finished, done) = mpsc::channel::<()>();
    if let Some(stderr) = child.stderr.take() {
        let said = said.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr.take(64 * 1024)).lines().map_while(Result::ok) {
                if !line.trim().is_empty() {
                    *said.lock().unwrap_or_else(|e| e.into_inner()) = line;
                }
            }
            let _ = finished.send(());
        });
    }
    let hello = [
        json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
            "protocolVersion": "2025-06-18", "capabilities": {},
            "clientInfo": {"name": "cs-engine-check", "version": "1"}}}),
        json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
        json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
    ];
    let mut stdin = child.stdin.take();
    if let Some(input) = stdin.as_mut() {
        for message in &hello {
            let _ = writeln!(input, "{message}");
        }
        let _ = input.flush();
    }
    let deadline = std::time::Instant::now() + budget;
    let outcome = loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        match read.recv_timeout(left) {
            Ok(line) => {
                let Ok(reply) = serde_json::from_str::<Value>(&line) else { continue };
                if reply.get("id") != Some(&json!(2)) {
                    continue;
                }
                break match reply.pointer("/result/tools").and_then(Value::as_array) {
                    Some(tools) if !tools.is_empty() => Ok(tools.len()),
                    Some(_) => Err("it lists no tools".to_string()),
                    None => Err(format!("tools/list failed: {line}")),
                };
            }
            Err(mpsc::RecvTimeoutError::Timeout) => break Err(format!("it did not answer tools/list within {} s", budget.as_secs())),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                // Its stdout closed; it may still be running (a server that
                // shut its stdout and hangs), so the wait is bounded too.
                let code = wait_until(&mut child, deadline).and_then(|s| s.code());
                let code = code.map_or("a signal".to_string(), |c| format!("exit code {c}"));
                break Err(format!("it exited at once ({code})"));
            }
        }
    };
    drop(stdin);
    let _ = child.kill();
    let _ = child.wait();
    outcome.map_err(|why| {
        let _ = done.recv_timeout(std::time::Duration::from_secs(1));
        let last = said.lock().unwrap_or_else(|e| e.into_inner()).trim().to_string();
        let last: String = last.chars().take(300).collect();
        if last.is_empty() {
            why
        } else {
            format!("{why}: {last}")
        }
    })
}

/// [child]'s exit, waited for no later than [deadline] (and a moment past
/// it): None when it is still running then.
fn wait_until(child: &mut std::process::Child, deadline: std::time::Instant) -> Option<std::process::ExitStatus> {
    let deadline = deadline.max(std::time::Instant::now() + std::time::Duration::from_millis(500));
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Some(status),
            Ok(None) if std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(20)),
            _ => return None,
        }
    }
}

/// How long a failed check is kept before the next chat probes again: a
/// probe that timed out on a busy machine must not leave every chat of the
/// engine's run without tools.
const FAILED_CHECK_KEPT: std::time::Duration = std::time::Duration::from_secs(60);

type Checked = std::collections::HashMap<String, (std::time::Instant, Result<(), String>)>;

/// What [check] found for each launch, by [build_version]'s parts, and when.
fn checked() -> &'static std::sync::Mutex<Checked> {
    static CHECKED: std::sync::OnceLock<std::sync::Mutex<Checked>> = std::sync::OnceLock::new();
    CHECKED.get_or_init(Default::default)
}

/// Whether [launch] starts a server that answers: probed once per launch
/// (a rebuilt exe or an edited script is a new one) and kept for the
/// engine's run, a failure for `FAILED_CHECK_KEPT`. Callers wait on one
/// probe rather than start their own. It runs in the system's temp folder,
/// never the app's data, which a server reads as a workspace's root.
pub fn check(launch: &ServerLaunch) -> Result<(), String> {
    check_with(launch, FAILED_CHECK_KEPT, |launch| probe(launch, &std::env::temp_dir(), probe_budget(launch)).map(|_| ()))
}

fn check_with(launch: &ServerLaunch, failure_kept: std::time::Duration, run: impl FnOnce(&ServerLaunch) -> Result<(), String>) -> Result<(), String> {
    static PROBING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let key = build_version("check", launch);
    let _probing = PROBING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, found)) = checked().lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        if found.is_ok() || at.elapsed() < failure_kept {
            return found.clone();
        }
    }
    let found = run(launch).map_err(|why| {
        let what = if launch.args.is_empty() { launch.command.clone() } else { launch.args.join(" ") };
        format!("The tool server ({what}) {why}")
    });
    checked().lock().unwrap_or_else(|e| e.into_inner()).insert(key, (std::time::Instant::now(), found.clone()));
    found
}

/// [locate] and [check] together: a launch known to answer, or why not.
pub fn working(data_root: &Path) -> Result<ServerLaunch, String> {
    let launch = locate(data_root)?;
    check(&launch)?;
    Ok(launch)
}

/// The transcript line every chat parser reads as the error card that says
/// the tools are missing (`chat::line_parser`).
pub const NOTICE_TYPE: &str = "commandslate_notice";

/// The words the operator sees for [why].
pub fn notice_text(why: &str) -> String {
    format!("CommandSlate tools are unavailable: {why}. This chat has no ask_operator, show_in_chat or run tools.")
}

/// `<data>/diagnostics/diagnostics.log`, in the app's entry form.
fn diagnose(data_root: &Path, text: &str) {
    diagnose_as(data_root, "mcp", text);
}

/// An entry under [tag] in `<data>/diagnostics/diagnostics.log`, which
/// outlives the engine's stdout (the daemon's goes nowhere).
pub(crate) fn diagnose_as(data_root: &Path, tag: &str, text: &str) {
    use std::io::Write;
    let dir = data_root.join("diagnostics");
    let _ = fs::create_dir_all(&dir);
    let at = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.6f");
    if let Ok(mut file) = fs::OpenOptions::new().create(true).append(true).open(dir.join("diagnostics.log")) {
        let _ = write!(file, "{at}  [{tag}] {text}\n\n");
    }
}

/// Says, once per chat and reason in this engine run, that [target]'s chat
/// starts without its tool server: into Diagnostics, the engine's log, and
/// the chat itself as an error card.
pub fn unavailable(data_root: &Path, target: &ChatTarget, why: &str) {
    static TOLD: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> = std::sync::OnceLock::new();
    let told = TOLD.get_or_init(Default::default);
    let mut told = told.lock().unwrap_or_else(|e| e.into_inner());
    if told.insert(format!("why\n{why}")) {
        diagnose(data_root, &format!("CommandSlate tools are unavailable: {why}"));
        println!("[engine] CommandSlate tools are unavailable: {why}");
    }
    if !told.insert(format!("{}\n{why}", key(target))) {
        return;
    }
    let line = dart_json(&json!({"type": NOTICE_TYPE, "message": notice_text(why)}));
    let record = json!({
        "v": 1,
        "ts": crate::threads::dart_utc_now(),
        "provider": target.provider,
        "kind": "raw",
        "line": line,
    });
    let _ = crate::threads::append_record(target, &dart_json(&record));
}

/// The teammate MCP config for teammate [teammate_id]'s Claude chat: the
/// server as role `teammate`, with show_in_chat for its own chat, written
/// to [file].
pub fn teammate_config(
    file: &Path,
    launch: &ServerLaunch,
    data_root: &Path,
    workspace_dir: &Path,
    teammate_id: &str,
    workspace_folders: &[String],
) -> Result<String, String> {
    let env = teammate_environment(data_root, workspace_dir, teammate_id, workspace_folders);
    let config = json!({"mcpServers": {SERVER_NAME: stdio_entry(launch, &env)}});
    write_file(file, &dart_json_indented(&config)).map_err(|(_, why)| why)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(file, fs::Permissions::from_mode(0o600));
    }
    Ok(file.to_string_lossy().into_owned())
}

/// The teammate server of [teammate_config] as a relay of the chat's
/// own, for a harness that takes its servers in its own shape (Codex's
/// `-c`, Grok's home, Antigravity's `session/new`).
pub fn teammate_server(launch: &ServerLaunch, data_root: &Path, workspace_dir: &Path, teammate_id: &str, workspace_folders: &[String]) -> Server {
    let environment = teammate_environment(data_root, workspace_dir, teammate_id, workspace_folders);
    Server::Relay { launch: launch.clone(), environment }
}

/// What the teammate server is started with.
fn teammate_environment(data_root: &Path, workspace_dir: &Path, teammate_id: &str, workspace_folders: &[String]) -> Map<String, Value> {
    let mut env = Map::new();
    let mut set = |key: &str, value: String| {
        env.insert(key.into(), Value::String(value));
    };
    set("WORKSPACE_ROLE", crate::mcp_server::context::TEAMMATE_ROLE.into());
    set("COMMANDSLATE_DATA_DIR", data_root.to_string_lossy().into_owned());
    set(crate::mcp_server::chat_files::TEAMMATE_WORKSPACE_ENV, workspace_dir.to_string_lossy().into_owned());
    // The pull request reads take the workspace's repos and host settings from it.
    set("COMMANDSLATE_WORKSPACE_ROOT_DIR", workspace_dir.to_string_lossy().into_owned());
    set(crate::mcp_server::context::TEAMMATE_ENV, teammate_id.into());
    set("WORKSPACE_FOLDERS", workspace_folders.join("\n"));
    // The teammate's own `slatectl` channel, which a builder's tools ask.
    set(crate::slatectl_catalog::PANE_DIR_ENV, crate::team::pane_dir(workspace_dir, teammate_id).to_string_lossy().into_owned());
    env
}

fn sha256_hex(text: &str) -> String {
    ring::digest::digest(&ring::digest::SHA256, text.as_bytes()).as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The engine's version plus where the
/// server comes from and when it was built, so a rebuilt engine never shares
/// a host running other code.
pub fn build_version(app_version: &str, launch: &ServerLaunch) -> String {
    let stamp = fs::metadata(&launch.command)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|since| since.as_millis().to_string())
        .unwrap_or_default();
    let id = sha256_hex(&format!("{}\n{}\n{stamp}\n", launch.command, launch.args.join("\n")));
    format!("{app_version}-{}", &id[..10])
}

/// What a thread's chat tells its tools: the variables the app gives a
/// thread agent's pane, and the directory relative paths resolve against.
pub fn environment(data_root: &Path, workspace_dir: &Path, target: &ChatTarget) -> Map<String, Value> {
    let facts = workspaces::facts(data_root, workspace_dir);
    let (root, folders) = match facts {
        Some(f) => (f.root, f.folders),
        None => (String::new(), Vec::new()),
    };
    let name = workspace_dir.file_name().map(|n| n.to_string_lossy().into_owned());
    let mut env = Map::new();
    let mut set = |key: &str, value: String| {
        env.insert(key.into(), Value::String(value));
    };
    set("WORKSPACE_ROOT", root);
    set("WORKSPACE_ROLE", "director".into());
    set("WORKSPACE_PANE_ID", target.thread_id.clone());
    set("WORKSPACE_HARNESS", target.provider.clone());
    set("WORKSPACE_FOLDERS", folders.join("\n"));
    set("WORKSPACE_NAME", name.unwrap_or_default());
    set("COMMANDSLATE_DATA_DIR", data_root.to_string_lossy().into_owned());
    set("COMMANDSLATE_WORKSPACE_DIR", target.thread_dir.to_string_lossy().into_owned());
    // The tool server's plugins and notes go here; guessed from the
    // folders, a second workspace on the same folders would get the first's.
    set("COMMANDSLATE_WORKSPACE_ROOT_DIR", workspace_dir.to_string_lossy().into_owned());
    // Only the React client has the engine run its chats (chatTurn), and
    // The tool server leaves the page feedback tools out for it.
    set("COMMANDSLATE_CLIENT", "react".into());
    // The tool server withholds a switched-off
    // target's deploy tools, and reads a missing variable as all on.
    let off = crate::settings::disabled_deploy_plugins(data_root);
    if !off.is_empty() {
        set("WORKSPACE_DEPLOY_DISABLED", off.join(","));
    }
    env
}

fn sessions_dir(data_root: &Path) -> PathBuf {
    data_root.join("workspace-mcp").join("sessions")
}

/// `<workspaceDir>#<paneId>`: the app's name for the pane, on its record.
pub fn key(target: &ChatTarget) -> String {
    format!("{}#{}", target.thread_dir.to_string_lossy(), target.thread_id)
}

/// 32 random bytes, base64url, unpadded.
fn mint_token() -> String {
    let bytes: [u8; 32] = rand::random();
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Every record [key] was given goes, so an old token opens nothing.
pub fn revoke(data_root: &Path, key: &str) {
    let Ok(entries) = fs::read_dir(sessions_dir(data_root)) else {
        return;
    };
    for path in entries.flatten().map(|entry| entry.path()) {
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let named = fs::read_to_string(&path)
            .ok()
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .is_some_and(|record| record.get("key").and_then(Value::as_str) == Some(key));
        if named {
            let _ = fs::remove_file(&path);
        }
    }
}

/// Binds a new token to the chat's record and returns it. The record's file
/// is named by the token's hash, so the folder never holds a usable token.
pub fn register(
    data_root: &Path,
    target: &ChatTarget,
    environment: &Map<String, Value>,
    working_directory: &str,
    host_version: &str,
) -> Result<String, String> {
    let dir = sessions_dir(data_root);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
    }
    let key = key(target);
    revoke(data_root, &key);
    let token = mint_token();
    let record = json!({
        "environment": environment,
        "workingDirectory": working_directory,
        "key": key,
        "hostVersion": host_version,
        "mintedAt": chrono::Utc::now().timestamp_millis(),
    });
    let file = dir.join(format!("{}.json", sha256_hex(&token)));
    write_file(&file, &dart_json(&record)).map_err(|(_, why)| why)?;
    Ok(token)
}

/// Streamable HTTP with the token as a bearer.
fn http_entry(port: u16, token: &str) -> Value {
    json!({
        "type": "http",
        "url": format!("http://127.0.0.1:{port}/mcp"),
        "headers": {"Authorization": format!("Bearer {token}")},
    })
}

fn stdio_entry(launch: &ServerLaunch, environment: &Map<String, Value>) -> Value {
    json!({"command": launch.command, "args": launch.args, "env": environment})
}

/// How a chat reaches the tool server.
#[derive(Clone)]
pub enum Server {
    /// The shared host on [port], with the chat's [token].
    Host { port: u16, token: String },
    /// A relay of the chat's own.
    Relay { launch: ServerLaunch, environment: Map<String, Value> },
}

/// The longest a tool may take, in seconds: an operator question, and a margin.
pub fn tool_seconds(workspace_dir: &Path) -> i64 {
    crate::workspace_settings::question_timeout_seconds(workspace_dir).unwrap_or(QUESTION_SECONDS) + MARGIN_SECONDS
}

/// Claude Code's `--mcp-config` file, `<workspaceDir>/mcp/<paneId>.json`.
/// It holds the token, so only its owner reads it. The operator's [own]
/// servers go beside it.
pub fn claude_config(target: &ChatTarget, server: Option<&Server>, own: &[crate::mcp_servers::Own]) -> Result<String, String> {
    let mut servers = Map::new();
    for entry in own {
        servers.insert(entry.id.clone(), entry.config.clone());
    }
    if let Some(server) = server {
        let entry = match server {
            Server::Host { port, token } => http_entry(*port, token),
            Server::Relay { launch, environment } => stdio_entry(launch, environment),
        };
        servers.insert(SERVER_NAME.into(), entry);
    }
    let file = target.thread_dir.join("mcp").join(format!("{}.json", target.thread_id));
    let config = json!({"mcpServers": servers});
    write_file(&file, &dart_json_indented(&config)).map_err(|(_, why)| why)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&file, fs::Permissions::from_mode(0o600));
    }
    Ok(file.to_string_lossy().into_owned())
}

/// A TOML basic string.
pub fn toml_str(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Codex's `mcp_servers` entry as a config override, and the variables the
/// process needs for it. The token rides in a variable, never in the argv.
pub fn codex_config(server: &Server, tool_seconds: i64) -> (Vec<String>, Vec<(String, String)>) {
    let (table, env) = match server {
        Server::Host { port, token } => (
            format!("url = {}, bearer_token_env_var = {}", toml_str(&format!("http://127.0.0.1:{port}/mcp")), toml_str(TOKEN_VARIABLE)),
            vec![(TOKEN_VARIABLE.to_string(), token.clone())],
        ),
        Server::Relay { launch, environment } => {
            let args: Vec<String> = launch.args.iter().map(|arg| toml_str(arg)).collect();
            let env: Vec<String> =
                environment.iter().map(|(key, value)| format!("{key} = {}", toml_str(value.as_str().unwrap_or_default()))).collect();
            (format!("command = {}, args = [{}], env = {{ {} }}", toml_str(&launch.command), args.join(", "), env.join(", ")), Vec::new())
        }
    };
    // CommandSlate gates its own tools (`tools.rs`); left to Codex, a tool
    // with no read-only hint (`name_branch`) needs an approval that the
    // `never` policy of full access refuses outright.
    let entry = format!("mcp_servers.{SERVER_NAME}={{ {table}, tool_timeout_sec = {tool_seconds}, default_tools_approval_mode = \"approve\" }}");
    (vec!["-c".into(), entry], env)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(dir: &Path) -> ChatTarget {
        ChatTarget { thread_id: "t-1".into(), thread_dir: dir.to_path_buf(), provider: "claude".into() }
    }

    #[test]
    fn a_new_token_replaces_the_chats_old_record_and_is_never_on_disk_by_name() {
        let root = std::env::temp_dir().join(format!("cs-chat-mcp-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let target = target(&root.join("ws"));
        let env = Map::new();
        let first = register(&root, &target, &env, "/work", "1-abc").unwrap();
        let second = register(&root, &target, &env, "/work", "1-abc").unwrap();
        assert_ne!(first, second);
        let files: Vec<String> =
            fs::read_dir(sessions_dir(&root)).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(files, vec![format!("{}.json", sha256_hex(&second))]);
        assert!(!files[0].contains(&second));
        revoke(&root, &key(&target));
        assert_eq!(fs::read_dir(sessions_dir(&root)).unwrap().count(), 0);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_codex_host_entry_keeps_the_token_out_of_the_argv() {
        let server = Server::Host { port: 4100, token: "secret-token".into() };
        let (args, env) = codex_config(&server, 720);
        assert!(!args.join(" ").contains("secret-token"));
        assert_eq!(env, vec![(TOKEN_VARIABLE.to_string(), "secret-token".to_string())]);
        assert!(args[1].starts_with("mcp_servers.commandslate-mcp={ url = \"http://127.0.0.1:4100/mcp\""));
        assert!(args[1].ends_with(", default_tools_approval_mode = \"approve\" }"), "{}", args[1]);
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-chat-mcp-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_tool_server_is_the_engines_own_mcp() {
        let launch = launch_of(Path::new("/app/cs-engine"));
        assert_eq!(launch, ServerLaunch { command: "/app/cs-engine".into(), args: vec!["mcp".into()] });
        assert!(build_version("0.1.13", &launch).starts_with("0.1.13-"));
    }

    #[cfg(unix)]
    fn fake_server(dir: &Path, body: &str) -> ServerLaunch {
        use std::os::unix::fs::PermissionsExt;
        let file = dir.join("fake-mcp.sh");
        fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        ServerLaunch { command: file.to_string_lossy().into_owned(), args: Vec::new() }
    }

    #[cfg(unix)]
    #[test]
    fn a_server_that_exits_at_once_fails_its_check_with_its_last_words() {
        let dir = scratch("dies");
        let launch = fake_server(&dir, "echo 'Unable to find impellerc' >&2\nexit 255");
        let why = probe(&launch, &dir, std::time::Duration::from_secs(10)).unwrap_err();
        assert!(why.contains("exited at once (exit code 255)"), "{why}");
        assert!(why.contains("Unable to find impellerc"), "{why}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_server_that_lists_its_tools_passes_and_a_silent_one_times_out() {
        let dir = scratch("answers");
        let answers = fake_server(
            &dir,
            r#"read a; read b; read c
echo '{"jsonrpc":"2.0","id":1,"result":{}}'
echo '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"ask_operator"},{"name":"show_in_chat"}]}}'
cat >/dev/null"#,
        );
        assert_eq!(probe(&answers, &dir, std::time::Duration::from_secs(10)), Ok(2));
        let silent = fake_server(&dir, "sleep 30");
        let why = probe(&silent, &dir, std::time::Duration::from_millis(300)).unwrap_err();
        assert!(why.contains("did not answer"), "{why}");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_launch_is_checked_once_and_its_failure_kept() {
        let launch = ServerLaunch { command: "/nowhere/cs-check-once".into(), args: vec!["a".into()] };
        let mut runs = 0;
        let kept = std::time::Duration::from_secs(60);
        let first = check_with(&launch, kept, |_| {
            runs += 1;
            Err("exited at once".into())
        });
        let again = check_with(&launch, kept, |_| panic!("checked twice"));
        assert_eq!(runs, 1);
        assert_eq!(first, again);
        assert!(first.unwrap_err().starts_with("The tool server (a) exited at once"));
    }

    #[test]
    fn a_failed_check_is_probed_again_once_it_has_been_kept_long_enough_and_a_pass_is_kept() {
        let launch = ServerLaunch { command: "/nowhere/cs-check-again".into(), args: vec!["b".into()] };
        let stale = std::time::Duration::ZERO;
        assert!(check_with(&launch, stale, |_| Err("timed out".into())).is_err());
        // The next chat probes again, and a server that answers now is used.
        assert_eq!(check_with(&launch, stale, |_| Ok(())), Ok(()));
        assert_eq!(check_with(&launch, stale, |_| panic!("a pass is kept")), Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn a_server_that_shuts_its_stdout_and_hangs_does_not_hold_the_check() {
        let dir = scratch("probe-hang");
        let hangs = fake_server(&dir, "exec 1>&-\nexec sleep 30\n");
        let began = std::time::Instant::now();
        let why = probe(&hangs, &dir, std::time::Duration::from_millis(300)).unwrap_err();
        assert!(why.contains("exited at once"), "{why}");
        assert!(began.elapsed() < std::time::Duration::from_secs(10), "{:?}", began.elapsed());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unavailable_server_is_a_notice_in_the_chat_once() {
        let root = scratch("notice");
        let target = target(&root.join("ws"));
        unavailable(&root, &target, "it exited at once");
        unavailable(&root, &target, "it exited at once");
        let transcript = fs::read_to_string(target.transcript()).unwrap();
        assert_eq!(transcript.lines().count(), 1);
        let record = crate::transcript::Record::try_parse(transcript.lines().next().unwrap()).unwrap();
        let mut parse = crate::chat::line_parser("claude").unwrap();
        let events = parse(record.line.as_deref().unwrap());
        assert!(matches!(&events[..], [crate::chat::ChatEvent::BackendError { message, is_fatal: true, .. }]
            if message.starts_with("CommandSlate tools are unavailable: it exited at once")));
        for provider in ["codex", "grok", "antigravity"] {
            let mut parse = crate::chat::line_parser(provider).unwrap();
            assert_eq!(parse(record.line.as_deref().unwrap()).len(), 1, "{provider}");
        }
        let log = fs::read_to_string(root.join("diagnostics/diagnostics.log")).unwrap();
        assert!(log.contains("[mcp] CommandSlate tools are unavailable: it exited at once"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_toml_string_escapes_what_would_end_it() {
        assert_eq!(toml_str("a\"b\\c\nd"), r#""a\"b\\c\nd""#);
    }
}
