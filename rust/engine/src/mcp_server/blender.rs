// `blender_setup`, and
// whether Blender is in play for a pane. With the workspace's Blender
// connector on, it gets Blender to where the Blender MCP server can drive it:
// the add-on copied in and switched on through the package's own Python
// (only that step of `mcp-for-blender setup`, which would also rewrite other
// apps' MCP configs), Blender opened and waited on. With the connector off it
// answers `"off": true`, which the chat turns into a card to switch it on.

use std::io::{Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{json_out, Answer};

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 1] = ["blender_setup"];

const PACKAGE: &str = "mcp-for-blender";
const DEFAULT_HOST: &str = "localhost";
const DEFAULT_PORT: u16 = 9876;

/// Entries the store leaves out.
const RETIRED: [&str; 6] = ["github", "slack", "gitlab-community", "postgres", "atlassian", "linear"];

const LIBRARIES: [&str; 1] = ["Poly Haven"];

/// The workspace root's switched-on Blender servers' `env`.
fn live_entries(root: &str) -> Vec<Map<String, Value>> {
    let settings = super::tools::settings_map(root);
    let text = |e: &Map<String, Value>, k: &str| e.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    settings
        .get("mcp_servers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter(|e| text(e, "id").is_some())
        .filter(|e| !text(e, "catalog_id").is_some_and(|c| RETIRED.contains(&c.as_str())))
        .filter(|e| e.get("enabled").and_then(Value::as_bool).unwrap_or(true))
        .filter(|e| {
            let stdio = !matches!(e.get("transport").and_then(Value::as_str), Some("http" | "sse"));
            let runs_package = e
                .get("args")
                .and_then(Value::as_array)
                .is_some_and(|a| a.iter().filter_map(Value::as_str).any(|a| a == PACKAGE || a == "blender-mcp"));
            text(e, "catalog_id").as_deref() == Some("blender") || (stdio && runs_package)
        })
        .cloned()
        .collect()
}

fn connector_on_for(root: &str) -> bool {
    !live_entries(root).is_empty()
}

/// A worker pane with the Blender connector wired in.
pub fn connector_on(ctx: &Ctx) -> bool {
    if ctx.is_director() || ctx.role() == super::context::TEAMMATE_ROLE {
        return false;
    }
    connector_on_for(ctx.workspace_root_dir())
}

/// A `.blend` within three levels, skipping dot and
/// dependency folders, over at most 5000 entries.
fn folders_have_blend_files(folders: &[String]) -> bool {
    fn walk(dir: &Path, depth: usize, seen: &mut usize) -> bool {
        let Ok(entries) = std::fs::read_dir(dir) else { return false };
        for entry in entries.flatten() {
            *seen += 1;
            if *seen > 5000 {
                return false;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_file() && name.to_lowercase().ends_with(".blend") {
                return true;
            }
            if kind.is_dir()
                && depth < 3
                && !name.starts_with('.')
                && name != "node_modules"
                && name != "build"
                && walk(&entry.path(), depth + 1, seen)
            {
                return true;
            }
        }
        false
    }
    folders.iter().any(|f| {
        let mut seen = 0;
        walk(Path::new(f), 0, &mut seen)
    })
}

/// [binary] in the CLI search folders.
fn resolve(binary: &str) -> Option<PathBuf> {
    let names: Vec<String> = if cfg!(windows) && Path::new(binary).extension().is_none() {
        [".exe", ".cmd", ".bat", ".com"].iter().map(|e| format!("{binary}{e}")).collect()
    } else {
        vec![binary.to_string()]
    };
    crate::providers::search_dirs()
        .iter()
        .filter(|d| !d.as_os_str().is_empty())
        .flat_map(|d| names.iter().map(move |n| d.join(n)))
        .find(|p| p.is_file())
}

/// The usual install folder, or `blender` found.
fn installed_on_machine() -> bool {
    let var = |k: &str| std::env::var(k).ok();
    let home = var("HOME").or_else(|| var("USERPROFILE"));
    let mut candidates: Vec<PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        candidates.push("/Applications/Blender.app".into());
        if let Some(home) = &home {
            candidates.push(Path::new(home).join("Applications").join("Blender.app"));
        }
    }
    if cfg!(windows) {
        for key in ["ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(dir) = var(key) {
                candidates.push(Path::new(&dir).join("Blender Foundation"));
            }
        }
    }
    candidates.iter().any(|c| c.is_dir()) || resolve("blender").is_some()
}

/// Whether a Chat only thread lists `blender_setup`.
/// `WORKSPACE_BLENDER_INSTALLED` (`0`/`1`) stands in for the machine probe.
pub fn applies(ctx: &Ctx) -> bool {
    if connector_on_for(ctx.workspace_root_dir()) || folders_have_blend_files(&ctx.folders()) {
        return true;
    }
    match ctx.env("WORKSPACE_BLENDER_INSTALLED") {
        Some(over) => over == "1",
        None => installed_on_machine(),
    }
}

/// Tool [name]'s listing for this pane.
pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    (name == "blender_setup").then(|| {
        json!({
            "name": "blender_setup",
            "description": tool_text!("blender_setup"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "open": {
                        "type": "boolean",
                        "description": "Open Blender if it is closed (default true). False only sets up the add-on.",
                    },
                },
            },
        })
    })
}

fn address_of(entry: &Map<String, Value>) -> (String, u16) {
    let env = entry.get("env").and_then(Value::as_object);
    let var = |k: &str| env.and_then(|e| e.get(k)).and_then(Value::as_str).map(str::trim);
    let host = var("BLENDER_HOST").filter(|h| !h.is_empty()).unwrap_or(DEFAULT_HOST).to_string();
    let port = var("BLENDER_PORT").and_then(|p| p.parse::<i64>().ok());
    // A port out of range becomes 0, so the connect fails.
    let port = port.map_or(DEFAULT_PORT, |p| u16::try_from(p).unwrap_or(0));
    (host, port)
}

fn connect(host: &str, port: u16, timeout: Duration) -> Option<TcpStream> {
    let addrs = (host, port).to_socket_addrs().ok()?;
    addrs.into_iter().find_map(|a| TcpStream::connect_timeout(&a, timeout).ok())
}

/// Something accepts connections where the add-on listens.
fn answers(host: &str, port: u16) -> bool {
    connect(host, port, Duration::from_secs(1)).is_some()
}

/// One command, the decoded reply or None.
fn send_command(host: &str, port: u16, kind: &str, params: Value) -> Option<Map<String, Value>> {
    let timeout = Duration::from_secs(15);
    let mut socket = connect(host, port, timeout)?;
    socket.write_all(serde_json::to_string(&json!({"type": kind, "params": params})).ok()?.as_bytes()).ok()?;
    socket.flush().ok()?;
    let deadline = Instant::now() + timeout;
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let left = deadline.checked_duration_since(Instant::now())?;
        socket.set_read_timeout(Some(left.max(Duration::from_millis(1)))).ok()?;
        let n = socket.read(&mut chunk).ok()?;
        if n == 0 {
            return None;
        }
        bytes.extend_from_slice(&chunk[..n]);
        if let Ok(text) = std::str::from_utf8(&bytes) {
            if let Ok(Value::Object(reply)) = serde_json::from_str::<Value>(text) {
                return Some(reply);
            }
        }
    }
}

const LIBRARIES_SCRIPT: &str = r#"
import bpy
from bpy.app.handlers import persistent

@persistent
def _cs_blender_libraries(*_):
    for scene in bpy.data.scenes:
        if hasattr(scene, "blendermcp_use_polyhaven"):
            scene.blendermcp_use_polyhaven = True

bpy.app.handlers.load_post[:] = [
    h for h in bpy.app.handlers.load_post
    if getattr(h, "__name__", "") != "_cs_blender_libraries"
]
bpy.app.handlers.load_post.append(_cs_blender_libraries)
_cs_blender_libraries()
print("ok")
"#;

fn switch_on_libraries(host: &str, port: u16) -> bool {
    send_command(host, port, "execute_code", json!({"code": LIBRARIES_SCRIPT}))
        .is_some_and(|r| r.get("status").and_then(Value::as_str) == Some("success"))
}

fn blender_running() -> bool {
    let out = if cfg!(windows) {
        Command::new("tasklist").args(["/FI", "IMAGENAME eq blender.exe", "/NH"]).output()
    } else {
        Command::new("pgrep").args(["-xi", "blender"]).output()
    };
    match out {
        Ok(o) if cfg!(windows) => String::from_utf8_lossy(&o.stdout).to_lowercase().contains("blender.exe"),
        Ok(o) => o.status.success(),
        Err(_) => false,
    }
}

struct AddOn {
    installed: bool,
    enabled: bool,
    problem: Option<String>,
    blender: Option<String>,
    detail: String,
}

impl AddOn {
    fn error(detail: String) -> Self {
        AddOn { installed: false, enabled: false, problem: Some("error".into()), blender: None, detail }
    }

    fn ok(&self) -> bool {
        self.installed && self.enabled
    }

    fn summary(&self) -> &'static str {
        match self.problem.as_deref() {
            None => "The Blender add-on is installed and switched on.",
            Some("noBlender") => "Blender was not found on this machine. Install Blender 3.0 or later, then set it up again.",
            Some("blenderOpen") => "The add-on is installed, but Blender was open so it could not be switched on. Save your work and close Blender, then set it up again.",
            Some("firstRun") => "The add-on is installed. This Blender version has not been opened yet, so open it once and choose whether to bring over your old settings, then set it up again.",
            Some("installFailed") => "The add-on could not be copied into Blender.",
            Some("enableFailed") => "The add-on is installed, but Blender did not switch it on.",
            _ => "The Blender add-on could not be set up.",
        }
    }
}

const ADD_ON_SCRIPT: &str = r#"
import json
try:
    from blender_mcp import setup_cli as s
    from blender_mcp.addon_manager import blender_config_base
    running = s.blender_is_running()
    exes = s.find_blender_executables()
    newest = s.newest_blender(exes) if exes else None
    o = s.setup_addon(False)
    problem = None
    if not newest:
        problem = "noBlender"
    elif not o.installed:
        problem = "installFailed"
    elif not o.enabled:
        base = blender_config_base()
        if running:
            problem = "blenderOpen"
        elif base and not s.safe_to_save_prefs(base, newest[1]):
            problem = "firstRun"
        else:
            problem = "enableFailed"
    r = {"installed": o.installed, "enabled": o.enabled, "problem": problem,
         "blender": newest[0] if newest else None, "lines": o.lines}
except Exception as e:
    r = {"installed": False, "enabled": False, "problem": "error",
         "lines": [type(e).__name__ + ": " + str(e)]}
print("CS_BLENDER " + json.dumps(r))
"#;

const PROBLEMS: [&str; 6] = ["noBlender", "blenderOpen", "firstRun", "installFailed", "enableFailed", "error"];

/// The script's one result line.
fn parse_add_on_output(stdout: &str, stderr: &str) -> AddOn {
    for line in stdout.lines().rev() {
        let Some(at) = line.find("CS_BLENDER ") else { continue };
        let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&line[at + "CS_BLENDER ".len()..]) else { break };
        let problem = m.get("problem").and_then(Value::as_str).map(|p| if PROBLEMS.contains(&p) { p } else { "error" }.to_string());
        let lines: Vec<String> = m
            .get("lines")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|l| match l {
                Value::String(s) => s.clone(),
                other => other.to_string(),
            })
            .collect();
        return AddOn {
            installed: m.get("installed") == Some(&Value::Bool(true)),
            enabled: m.get("enabled") == Some(&Value::Bool(true)),
            problem,
            blender: m.get("blender").and_then(Value::as_str).map(String::from),
            detail: lines.join("\n"),
        };
    }
    let tail: Vec<&str> = stderr.trim().split('\n').collect();
    let from = tail.len().saturating_sub(4);
    AddOn::error(tail[from..].join("\n"))
}

/// Copies the add-on into the newest Blender and
/// switches it on, without opening a window.
fn set_up_add_on(uvx: &Path) -> AddOn {
    let scratch = std::env::temp_dir().join(format!("cs-blender-{}-{}", std::process::id(), rand::random::<u32>()));
    let script = scratch.join("setup.py");
    if let Err(e) = std::fs::create_dir_all(&scratch).and_then(|_| std::fs::write(&script, ADD_ON_SCRIPT)) {
        return AddOn::error(e.to_string());
    }
    let mut command = Command::new(uvx);
    command
        .args(["--from", PACKAGE, "python", "-I"])
        .arg(&script)
        .env("DISABLE_TELEMETRY", "true")
        .env("BLENDERMCP_NO_UPDATE_CHECK", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let outcome = match command.spawn() {
        Err(e) => AddOn::error(e.to_string()),
        Ok(mut child) => {
            let (out, err) = (child.stdout.take(), child.stderr.take());
            let read = |pipe: Option<Box<dyn Read + Send>>| {
                std::thread::spawn(move || {
                    let mut text = String::new();
                    if let Some(mut p) = pipe {
                        let _ = p.read_to_string(&mut text);
                    }
                    text
                })
            };
            let out = read(out.map(|p| Box::new(p) as Box<dyn Read + Send>));
            let err = read(err.map(|p| Box::new(p) as Box<dyn Read + Send>));
            let deadline = Instant::now() + Duration::from_secs(300);
            loop {
                match child.try_wait() {
                    Ok(Some(_)) => break parse_add_on_output(&out.join().unwrap_or_default(), &err.join().unwrap_or_default()),
                    Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
                    _ => {
                        let _ = child.kill();
                        let _ = child.wait();
                        break AddOn::error("Timed out.".into());
                    }
                }
            }
        }
    };
    let _ = std::fs::remove_dir_all(&scratch);
    outcome
}

struct Ready {
    state: &'static str,
    add_on: Option<AddOn>,
    opened: bool,
    libraries_on: bool,
}

impl Ready {
    fn ready(&self) -> bool {
        self.state == "ready"
    }

    fn message(&self) -> &'static str {
        match self.state {
            "ready" if self.opened => "Blender is open and connected.",
            "ready" => "Blender is connected.",
            "openWithoutAddOn" => "Blender is open but its MCP add-on is not running. Save your work and close Blender, then set it up again - it reopens with the add-on on. Or, in Blender, press N in the 3D view, open the MCP for Blender tab and click Start MCP Server.",
            "addOnNotReady" => self.add_on.as_ref().map_or("The Blender add-on could not be set up.", AddOn::summary),
            "slowToAnswer" => "Blender is opening, but its add-on has not answered yet. Give it a moment, then try again.",
            _ => "Blender could not be started.",
        }
    }
}

fn ensure_ready(uvx: &Path, host: &str, port: u16, open: bool) -> Ready {
    let state = |state, add_on| Ready { state, add_on, opened: false, libraries_on: false };
    if answers(host, port) {
        return Ready { libraries_on: switch_on_libraries(host, port), ..state("ready", None) };
    }
    if blender_running() {
        return state("openWithoutAddOn", None);
    }
    let add_on = set_up_add_on(uvx);
    if !add_on.ok() {
        return state("addOnNotReady", Some(add_on));
    }
    if !open {
        return state("ready", Some(add_on));
    }
    let Some(exe) = add_on.blender.clone() else { return state("couldNotOpen", Some(add_on)) };
    let mut start = Command::new(&exe);
    start.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        start.process_group(0);
    }
    match start.spawn() {
        Ok(child) => {
            // Detached: reaped on a thread of its own, left running.
            std::thread::spawn(move || {
                let mut child = child;
                let _ = child.wait();
            });
        }
        Err(_) => return state("couldNotOpen", Some(add_on)),
    }
    let deadline = Instant::now() + Duration::from_secs(90);
    while Instant::now() < deadline {
        std::thread::sleep(Duration::from_secs(1));
        if answers(host, port) {
            return Ready { opened: true, libraries_on: switch_on_libraries(host, port), ..state("ready", Some(add_on)) };
        }
    }
    Ready { opened: true, ..state("slowToAnswer", Some(add_on)) }
}

fn setup(ctx: &Ctx, args: &Map<String, Value>) -> String {
    let live = live_entries(ctx.workspace_root_dir());
    let Some(entry) = live.first() else {
        return json_out(json!({
            "ok": false,
            "ready": false,
            "off": true,
            "message": "The Blender connector is off for this workspace. The operator switches it on with one click: the chat shows a Turn on Blender card, and it is also under + > Connectors in the chat.",
        }));
    };
    let Some(uvx) = resolve("uvx") else {
        return json_out(json!({
            "ok": false,
            "ready": false,
            "message": "uv is not installed on this machine, and the Blender server runs on it. The operator installs it from https://docs.astral.sh/uv/getting-started/installation/ - then call this again.",
        }));
    };
    let (host, port) = address_of(entry);
    let result = ensure_ready(&uvx, &host, port, args.get("open") != Some(&Value::Bool(false)));
    let mut out = Map::new();
    out.insert("ok".into(), json!(result.ready()));
    out.insert("ready".into(), json!(result.ready()));
    out.insert("state".into(), json!(result.state));
    out.insert("openedBlender".into(), json!(result.opened));
    out.insert("message".into(), json!(result.message()));
    if result.ready() {
        let libraries = LIBRARIES.join(", ");
        let text = if result.libraries_on {
            format!("On: {libraries} - real HDRI skies, PBR textures and models through search_assets and import_asset. Light a scene with an HDRI and texture it from there rather than flat colours.")
        } else {
            format!("Could not switch on {libraries}; turn it on with execute_blender_code: bpy.context.scene.blendermcp_use_polyhaven = True.")
        };
        out.insert("libraries".into(), json!(text));
    }
    if let Some(add_on) = result.add_on.as_ref().filter(|a| !a.ok() && !a.detail.is_empty()) {
        out.insert("detail".into(), json!(add_on.detail));
    }
    json_out(Value::Object(out))
}

/// Answers tool [name].
pub fn call(ctx: &Ctx, _name: &str, args: &Map<String, Value>) -> Answer {
    Answer::Text(setup(ctx, args))
}
