// A command that failed only because the checkout is not set up yet:
// packages not fetched, a tool missing, a port taken. Matched conservatively: a false positive hides a
// real failure. The card resolves when a later step
// ran the same command successfully or the missing packages now exist.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    DartPackages,
    NodeModules,
    PythonModule,
    ToolMissing,
    PortInUse,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::DartPackages => "dartPackages",
            Kind::NodeModules => "nodeModules",
            Kind::PythonModule => "pythonModule",
            Kind::ToolMissing => "toolMissing",
            Kind::PortInUse => "portInUse",
        }
    }

    /// Fetching packages fixes it ("Install packages" on the card).
    pub fn is_packages(self) -> bool {
        matches!(self, Kind::DartPackages | Kind::NodeModules)
    }
}

/// `SetupFailure`: its kind, the one thing it names (the tool, module or
/// port), and where the command ran.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Failure {
    pub kind: Kind,
    pub subject: Option<String>,
    pub directory: Option<String>,
}

macro_rules! re {
    ($name:ident, $pattern:expr) => {
        static $name: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
    };
}

// A tool not found, as zsh, bash, dash, cmd and PowerShell word it.
re!(
    TOOL_MISSING,
    r"(?m)command not found: ([^\s'`]+)|([A-Za-z_./~][^\s:'`]*): command not found|^/bin/sh: \d+: ([^\s:]+): not found|'([^']+)' is not recognized as (?:an internal or external command|the name of a cmdlet)"
);
re!(ZSH_TOOL_MISSING, r"command not found: ([^\s'`]+)");
re!(
    DART_PACKAGES,
    r#"(?i)Failed to resolve package URI|Couldn't resolve the package '|package_config\.json[^\n]*(?:not found|does not exist|No such file|cannot be found|could not be found)|(?:not found|does not exist|No such file|missing)[^\n]*package_config\.json|No pubspec\.lock file found|\b(?:run|running)\s+[`"']?(?:flutter|dart) pub get\b"#
);
re!(NODE_MODULE, r#"Cannot find (?:module|package) ['"]([^'"]+)['"]"#);
re!(PYTHON_MODULE, r#"ModuleNotFoundError: No module named ['"]([^'"]+)['"]"#);
re!(PORT_IN_USE, r"(?i)EADDRINUSE|address already in use|port \d+ is (?:already )?in use");
re!(PORT_NUMBER, r"(?i)(?:EADDRINUSE[^\n]*?:|address already in use[^\n]*?:|port\s+)(\d{2,5})\b");
re!(EXIT_CODE, r"^Exit code (-?\d+)");
re!(CD, r#"^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))\s*(?:&&|;)"#);
re!(CD_PREFIX, r#"^cd\s+(?:"[^"]+"|'[^']+'|[^\s;&|]+)\s*(?:&&|;)\s*"#);
re!(ASSIGNMENT, r"^[A-Za-z_][A-Za-z0-9_]*=");
re!(SPACES, r"\s+");
re!(DRIVE, r"^[A-Za-z]:[\\/]");

/// The command a shell step ran: the `command` argument, or the key an
/// adapter spells `commandLine`, with the shell wrapper peeled off, so Codex's `bash -lc 'cd x && npm test'` is
/// `cd x && npm test`.
pub fn shell_command(name: &str, args: &Map<String, Value>) -> Option<String> {
    let command = crate::link_chat::shell_command(name, args).or_else(|| {
        if !crate::link_chat::SHELL_TOOLS.contains(&name.rsplit("__").next()?.trim().to_lowercase().as_str()) {
            return None;
        }
        args.get("commandLine").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
    })?;
    Some(crate::chat_work::unwrap_shell_command(&command))
}

/// The exit code a shell result states on its first line.
pub fn exit_code(result: &str) -> Option<i64> {
    EXIT_CODE.captures(result.trim_start()).and_then(|m| m[1].parse().ok())
}

/// What [command] failing with [exit_code] and
/// [output] was about, or None. With [working_dir], a "not found" project
/// binary in a Node dir with no `node_modules` reads as missing packages.
pub fn classify(command: &str, exit_code: Option<i64>, output: &str, working_dir: Option<&str>, exists: &dyn Fn(&str) -> bool) -> Option<Failure> {
    if exit_code == Some(0) {
        return None;
    }
    let directory = command_directory(command).or_else(|| working_dir.map(str::to_string));
    let failure = |kind: Kind, subject: Option<String>| Some(Failure { kind, subject, directory: directory.clone() });

    if DART_PACKAGES.is_match(output) {
        return failure(Kind::DartPackages, None);
    }
    for m in NODE_MODULE.captures_iter(output) {
        let spec = &m[1];
        if is_relative(spec) {
            continue;
        }
        return failure(Kind::NodeModules, Some(package_name(spec)));
    }
    if let Some(py) = PYTHON_MODULE.captures(output) {
        return failure(Kind::PythonModule, Some(py[1].to_string()));
    }
    if PORT_IN_USE.is_match(output) {
        return failure(Kind::PortInUse, PORT_NUMBER.captures(output).map(|m| m[1].to_string()));
    }
    let missing = TOOL_MISSING.captures(output);
    if missing.is_some() || exit_code == Some(127) {
        // zsh first: the bash-shaped alternative would name the shell.
        let named = ZSH_TOOL_MISSING.captures(output).or(missing);
        let tool = match named {
            None => command_tool(command),
            Some(m) => (1..m.len()).find_map(|g| m.get(g).map(|t| t.as_str()).filter(|t| !t.is_empty())).map(str::to_string),
        };
        let tool = tool.filter(|t| !t.is_empty())?;
        // A project binary missing in a Node project means packages, not a tool.
        if let Some(dir) = &directory {
            if exists(&join(dir, "package.json")) && !exists(&join(dir, "node_modules")) {
                return failure(Kind::NodeModules, Some(tool));
            }
        }
        return failure(Kind::ToolMissing, Some(tool));
    }
    None
}

/// The packages [failure] was missing are there now.
pub fn fixed_on_disk(failure: &Failure, exists: &dyn Fn(&str) -> bool) -> bool {
    let Some(dir) = &failure.directory else { return false };
    match failure.kind {
        Kind::DartPackages => exists(&join(&join(dir, ".dart_tool"), "package_config.json")),
        Kind::NodeModules => exists(&join(dir, "node_modules")),
        _ => false,
    }
}

/// The directory a command's leading `cd` enters.
pub fn command_directory(command: &str) -> Option<String> {
    let m = CD.captures(command)?;
    m.get(1).or(m.get(2)).or(m.get(3)).map(|g| g.as_str().to_string())
}

/// The program a command runs, after any leading `cd ... &&`
/// and `NAME=value` assignments.
pub fn command_tool(command: &str) -> Option<String> {
    let rest = command.trim();
    let rest = CD_PREFIX.find(rest).map_or(rest, |m| &rest[m.end()..]);
    SPACES.split(rest).find(|w| !w.is_empty() && !ASSIGNMENT.is_match(w)).map(str::to_string)
}

/// What makes two runs "the same command".
pub fn normalise(command: &str) -> String {
    SPACES.replace_all(command.trim(), " ").into_owned()
}

/// [command] plausibly fetched [kind]'s packages.
pub fn fetches_packages(kind: Kind, command: &str) -> bool {
    let tool = command_tool(command).unwrap_or_default();
    match kind {
        Kind::DartPackages => tool == "flutter" || tool == "dart",
        Kind::NodeModules => ["npm", "pnpm", "yarn", "bun"].contains(&tool.as_str()),
        _ => false,
    }
}

fn is_relative(spec: &str) -> bool {
    spec.starts_with('.') || spec.starts_with('/') || spec.starts_with('\\') || DRIVE.is_match(spec)
}

/// `@scope/pkg/sub` → `@scope/pkg`, `lodash/fp` → `lodash`.
fn package_name(spec: &str) -> String {
    let parts: Vec<&str> = spec.split('/').collect();
    if spec.starts_with('@') && parts.len() >= 2 {
        return format!("{}/{}", parts[0], parts[1]);
    }
    parts[0].to_string()
}

fn join(dir: &str, leaf: &str) -> String {
    let sep = if (dir.contains('\\') && !dir.contains('/')) || (cfg!(windows) && !dir.contains('/')) { '\\' } else { '/' };
    if dir.ends_with('/') || dir.ends_with('\\') {
        format!("{dir}{leaf}")
    } else {
        format!("{dir}{sep}{leaf}")
    }
}

/// The filesystem, for [classify] and [fixed_on_disk].
pub fn on_disk(path: &str) -> bool {
    Path::new(path).exists()
}

/// The step's setup `card`.
pub fn card(failure: &Failure, resolved: bool, fixed_by: Option<&str>) -> Value {
    let mut s = Map::new();
    s.insert("failure".into(), json!(failure.kind.name()));
    if let Some(v) = &failure.subject {
        s.insert("subject".into(), json!(v));
    }
    if let Some(v) = &failure.directory {
        s.insert("directory".into(), json!(v));
    }
    if resolved {
        s.insert("resolved".into(), json!(true));
    } else if failure.kind.is_packages() && failure.directory.is_some() {
        s.insert("canInstall".into(), json!(true));
    }
    if let Some(v) = fixed_by {
        s.insert("fixedBy".into(), json!(v));
    }
    json!({ "kind": "setup", "setup": s })
}
