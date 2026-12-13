// Spots an agent starting a dev server in its own shell: the `--server-hook` runs each shell
// command past [command_in], and a match is denied with the `slatectl` line
// to run instead, so the server lands in Run Tools where the operator sees
// and stops it. Only commands that start something long-running match.

use std::path::{Path, MAIN_SEPARATOR};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::Value;

/// A shell command that starts a server, and what to run instead.
pub struct Found {
    pub segment: String,
    pub suggestion: String,
}

const PACKAGE_MANAGERS: [&str; 4] = ["npm", "pnpm", "yarn", "bun"];

/// Package-manager subcommands that are not script names (`yarn install`).
const PM_BUILTINS: &[&str] = &[
    "install",
    "i",
    "add",
    "remove",
    "rm",
    "uninstall",
    "ci",
    "update",
    "up",
    "upgrade",
    "init",
    "create",
    "exec",
    "dlx",
    "x",
    "link",
    "unlink",
    "list",
    "ls",
    "outdated",
    "audit",
    "publish",
    "pack",
    "why",
    "info",
    "view",
    "config",
    "cache",
    "test",
    "t",
    "build",
    "lint",
    "version",
    "help",
    "login",
    "logout",
    "whoami",
    "prune",
    "rebuild",
    "dedupe",
    "patch",
    "workspace",
    "workspaces",
    "set",
    "import",
    "node",
    "global",
];

/// `<tool> <verb>` pairs that start a server; a None verb is the tool alone.
fn server_verbs(tool: &str) -> Option<&'static [Option<&'static str>]> {
    Some(match tool {
        "astro" => &[Some("dev"), Some("preview")],
        "next" => &[Some("dev"), Some("start")],
        "nuxt" | "nuxi" => &[Some("dev"), Some("preview")],
        "vite" => &[None, Some("dev"), Some("serve"), Some("preview")],
        "remix" => &[Some("dev")],
        "webpack" => &[Some("serve")],
        "webpack-dev-server" | "start-storybook" | "serve" | "http-server" | "live-server" | "nodemon" | "uvicorn" | "gunicorn" => &[None],
        "storybook" => &[Some("dev")],
        "ng" => &[Some("serve")],
        "svelte-kit" => &[Some("dev"), Some("preview")],
        "wrangler" => &[Some("dev")],
        "expo" => &[Some("start")],
        "eleventy" => &[Some("--serve")],
        "hugo" => &[Some("server"), Some("serve")],
        "jekyll" => &[Some("serve")],
        "flutter" => &[Some("run")],
        "dotnet" => &[Some("run"), Some("watch")],
        "flask" => &[Some("run")],
        "rails" => &[Some("s"), Some("server")],
        "mix" => &[Some("phx.server")],
        _ => return None,
    })
}

/// Wrappers that run the next word as the tool.
const RUNNERS: [&str; 8] = ["npx", "bunx", "pnpx", "nohup", "exec", "time", "start", "call"];

/// Two-word wrappers that run the rest in a project's environment.
fn pair_runner(word: &str) -> Option<&'static str> {
    match word {
        "uv" | "poetry" | "pdm" | "pipenv" => Some("run"),
        "bundle" => Some("exec"),
        _ => None,
    }
}

static SUBSHELL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[()`{}]|\$\(").unwrap());
static ASSIGNS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(^|\s)[A-Za-z_][A-Za-z0-9_]*=|\$env:").unwrap());
static SEGMENTS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&&|\|\||;|\||\n").unwrap());
static UNKNOWN_DIR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[$~*?%]").unwrap());
static WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""([^"]*)"|'([^']*)'|(\S+)"#).unwrap());
static GROUPING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[({]+|[)}]+$").unwrap());
static ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z_][A-Za-z0-9_]*=").unwrap());

// ---- package:path, for the host platform

fn is_sep(c: char) -> bool {
    c == '/' || (cfg!(windows) && c == '\\')
}

fn is_absolute(path: &str) -> bool {
    Path::new(path).is_absolute() || path.starts_with('/') || (cfg!(windows) && path.starts_with('\\'))
}

fn join(a: &str, b: &str) -> String {
    if a.is_empty() {
        return b.to_string();
    }
    if a.ends_with(is_sep) {
        format!("{a}{b}")
    } else {
        format!("{a}{MAIN_SEPARATOR}{b}")
    }
}

/// `p.normalize`.
fn normalize(path: &str) -> String {
    let absolute = path.starts_with(is_sep);
    let mut out: Vec<&str> = Vec::new();
    for part in path.split(is_sep) {
        match part {
            "" | "." => {}
            ".." => {
                if out.last().is_some_and(|l| *l != "..") {
                    out.pop();
                } else if !absolute {
                    out.push("..");
                }
            }
            part => out.push(part),
        }
    }
    let sep = MAIN_SEPARATOR.to_string();
    let body = out.join(&sep);
    match (absolute, body.is_empty()) {
        (true, _) => format!("{sep}{body}"),
        (false, true) => ".".into(),
        (false, false) => body,
    }
}

/// `p.dirname`.
fn dirname(path: &str) -> String {
    let trimmed = path.trim_end_matches(is_sep);
    if trimmed.is_empty() {
        return if path.is_empty() { ".".into() } else { path[..1].to_string() };
    }
    match trimmed.rfind(is_sep) {
        None => ".".into(),
        Some(at) => {
            let head = trimmed[..at].trim_end_matches(is_sep);
            if head.is_empty() {
                trimmed[..1].to_string()
            } else {
                head.to_string()
            }
        }
    }
}

/// `p.basename`.
fn basename(path: &str) -> String {
    let trimmed = path.trim_end_matches(is_sep);
    trimmed.rsplit(is_sep).next().unwrap_or_default().to_string()
}

fn read_file(path: &str) -> Option<String> {
    let p = Path::new(path);
    if p.is_file() {
        std::fs::read_to_string(p).ok()
    } else {
        None
    }
}

fn list_dir(path: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(path) else { return Vec::new() };
    entries.flatten().filter(|e| e.path().is_file()).map(|e| join(path, &e.file_name().to_string_lossy())).collect()
}

// ---- the match

/// What was matched: an npm script by name, or a tool invocation.
#[derive(Clone)]
struct Hit {
    script: Option<String>,
    tool: Option<String>,
    verb: Option<String>,
}

impl Hit {
    fn script(s: &str) -> Hit {
        Hit { script: Some(s.into()), tool: None, verb: None }
    }
    fn tool(t: &str, v: Option<&str>) -> Hit {
        Hit { script: None, tool: Some(t.into()), verb: v.map(String::from) }
    }
}

/// The first part of [command] that starts a dev
/// server. [cwd] locates `package.json` and the project a `dotnet run` builds.
pub fn command_in(command: &str, cwd: Option<&str>) -> Option<Found> {
    if command.contains("slatectl") {
        return None;
    }
    let mut dir = cwd.map(String::from);
    // Whether [dir] is certainly where the next segment runs.
    let mut dir_known = cwd.is_some() && !SUBSHELL.is_match(command) && !ASSIGNS.is_match(command);
    for raw in SEGMENTS.split(command) {
        let segment = raw.trim();
        if segment.is_empty() {
            continue;
        }
        let words = words(segment);
        if words.is_empty() {
            continue;
        }
        if words[0] == "cd" || words[0] == "pushd" || words[0] == "Set-Location" {
            let target = (words.len() > 1).then(|| words[words.len() - 1].clone());
            if let Some(target) = target.as_deref().filter(|t| *t != "/d") {
                dir = Some(match &dir {
                    Some(d) if !is_absolute(target) => join(d, target),
                    _ => target.to_string(),
                });
            }
            if target.as_deref().is_none_or(|t| t == "/d" || t == "-" || UNKNOWN_DIR.is_match(t)) {
                dir_known = false;
            }
            continue;
        }
        if words[0] == "popd" {
            dir_known = false;
        }
        let Some(hit) = matched(&words) else { continue };
        if hit.tool.as_deref() == Some("dotnet") && hit.verb.as_deref() == Some("run") && dir_known && dotnet_run_is_one_shot(&words, dir.as_deref())
        {
            continue;
        }
        let suggestion = suggest(&hit, segment, &words, dir.as_deref(), cwd, dir_known);
        return Some(Found { segment: segment.to_string(), suggestion });
    }
    None
}

fn words(segment: &str) -> Vec<String> {
    let mut words: Vec<String> =
        WORD.captures_iter(segment).map(|c| c.get(1).or_else(|| c.get(2)).or_else(|| c.get(3)).map_or("", |m| m.as_str()).to_string()).collect();
    // `(cd web && dotnet run)`, `{ npm run dev; }`: the grouping is not a word.
    for w in words.iter_mut() {
        *w = GROUPING.replace_all(w, "").into_owned();
    }
    words.retain(|w| !w.is_empty());
    // Leading `FOO=bar` assignments and wrapper words are not the command.
    let mut i = 0;
    while i < words.len() {
        let w = words[i].to_lowercase();
        if i + 1 < words.len() && pair_runner(&w) == Some(words[i + 1].as_str()) {
            i += 2;
        } else if ASSIGNMENT.is_match(&words[i]) || RUNNERS.contains(&w.as_str()) || w == "&" {
            i += 1;
        } else {
            break;
        }
    }
    words.split_off(i).into_iter().filter(|w| w != "&").collect()
}

fn asks_for_help(words: &[String]) -> bool {
    words.iter().any(|w| matches!(w.to_lowercase().as_str(), "--help" | "-h" | "--version" | "-v" | "stop" | "kill" | "build"))
}

fn matched(words: &[String]) -> Option<Hit> {
    if asks_for_help(words) {
        return None;
    }
    let first = tool_name(&words[0]);
    let w = |i: usize| words.get(i).map(String::as_str);

    if PACKAGE_MANAGERS.contains(&first.as_str()) && words.len() > 1 {
        let sub = words[1].as_str();
        if sub == "start" {
            return Some(Hit::script("start"));
        }
        if sub == "run" || sub == "run-script" {
            return w(2).filter(|s| is_server_script(s)).map(Hit::script);
        }
        if (first == "pnpm" && (sub == "dlx" || sub == "exec")) || (first == "yarn" && sub == "dlx") {
            return if words.len() > 2 { matched(&words[2..]) } else { None };
        }
        // `yarn dev`, `pnpm dev`, `bun dev` run the script directly.
        if first != "npm" && !PM_BUILTINS.contains(&sub) && is_server_script(sub) {
            return Some(Hit::script(sub));
        }
        return None;
    }
    let python = matches!(first.as_str(), "python" | "python3" | "py");
    if python && words.len() > 2 && w(1) == Some("-m") && w(2) == Some("http.server") {
        return Some(Hit::tool("http.server", None));
    }
    if python && words.len() > 2 && words[1].ends_with("manage.py") && w(2) == Some("runserver") {
        return Some(Hit::tool("django", Some("runserver")));
    }
    if first == "php" && w(1) == Some("-S") {
        return Some(Hit::tool("php", Some("-S")));
    }
    if first == "php" && words.len() > 2 && tool_name(&words[1]) == "artisan" && w(2) == Some("serve") {
        return Some(Hit::tool("artisan", Some("serve")));
    }
    if first == "go" && w(1) == Some("run") {
        // `go run gen.go` and `go run tool@v1` are one-shot generators.
        if words.iter().skip(2).filter(|a| !a.starts_with('-')).any(|a| a.ends_with(".go") || a.contains('@')) {
            return None;
        }
        return Some(Hit::tool("go", Some("run")));
    }
    if (first == "docker" && words.len() > 2 && w(1) == Some("compose") && w(2) == Some("up")) || (first == "docker-compose" && w(1) == Some("up")) {
        return Some(Hit::tool("compose", Some("up")));
    }
    let verbs = server_verbs(&first)?;
    let verb = w(1).filter(|v| !v.starts_with('-'));
    if verbs.contains(&verb) {
        return Some(Hit::tool(&first, verb));
    }
    // A tool that serves on its own takes any argument (`npx serve dist`).
    if verbs.contains(&None) {
        return Some(Hit::tool(&first, None));
    }
    if verbs.contains(&Some("--serve")) && words.iter().any(|w| w == "--serve") {
        return Some(Hit::tool(&first, Some("--serve")));
    }
    None
}

static IMPORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<import\b").unwrap());

/// Fail-closed, one-shot only when the project and
/// every MSBuild file that could add to it are read and none keeps running.
fn dotnet_run_is_one_shot(words: &[String], dir: Option<&str>) -> bool {
    let Some(project) = dotnet_project_file(words, dir) else { return false };
    let Some(text) = read_file(&project) else { return false };
    if keeps_running(&text) || IMPORT.is_match(&text) {
        return false;
    }
    // MSBuild folds these in from the project's folder and every ancestor.
    let mut folder = dirname(&normalize(&project));
    loop {
        for name in ["Directory.Build.props", "Directory.Build.targets", "Directory.Packages.props"] {
            if let Some(extra) = read_file(&join(&folder, name)) {
                if keeps_running(&extra) || IMPORT.is_match(&extra) {
                    return false;
                }
            }
        }
        let parent = dirname(&folder);
        if parent == folder {
            break;
        }
        folder = parent;
    }
    true
}

const PROJECT_EXTENSIONS: [&str; 3] = [".csproj", ".fsproj", ".vbproj"];

/// `dotnet run` options that take the next word as their value.
const VALUE_OPTIONS: [&str; 16] = [
    "-c",
    "--configuration",
    "-f",
    "--framework",
    "-r",
    "--runtime",
    "-a",
    "--arch",
    "--os",
    "-lp",
    "--launch-profile",
    "-v",
    "--verbosity",
    "-e",
    "--environment",
    "--artifacts-path",
];

fn is_project(path: &str) -> bool {
    let lower = path.to_lowercase();
    PROJECT_EXTENSIONS.iter().any(|e| lower.ends_with(e))
}

/// `--project`/`-p`, else the one project file in [dir].
fn dotnet_project_file(words: &[String], dir: Option<&str>) -> Option<String> {
    let mut given: Option<String> = None;
    let mut project_options = 0;
    // Only `dotnet run`'s own options: what follows `--` is the program's.
    let end = words.iter().position(|w| w == "--").unwrap_or(words.len());
    let mut i = 2;
    while i < end {
        let w = &words[i];
        let lower = w.to_lowercase();
        // An MSBuild property can redirect what is imported; not followed.
        if lower.starts_with("-p:") || lower.starts_with("/p:") || lower.starts_with("--property") {
            return None;
        }
        if lower == "--project" || lower == "-p" {
            if i + 1 >= end || words[i + 1].contains('=') {
                return None;
            }
            i += 1;
            given = Some(words[i].clone());
            project_options += 1;
        } else if lower.starts_with("--project=") || lower.starts_with("--project:") {
            given = Some(w.get("--project=".len()..).unwrap_or_default().to_string());
            project_options += 1;
        } else if VALUE_OPTIONS.contains(&lower.as_str()) {
            if i + 1 >= end {
                return None;
            }
            i += 1;
        } else if !w.starts_with('-') {
            return None;
        }
        i += 1;
    }
    if project_options > 1 {
        return None;
    }
    if let Some(given) = given {
        let path = if is_absolute(&given) { given } else { join(dir?, &given) };
        if is_project(&path) {
            return Some(path);
        }
        return sole_project_in(&path);
    }
    sole_project_in(dir?)
}

fn sole_project_in(dir: &str) -> Option<String> {
    let projects: Vec<String> = list_dir(dir).into_iter().filter(|f| is_project(f)).collect();
    match projects.as_slice() {
        [only] => Some(only.clone()),
        _ => None,
    }
}

static WINEXE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<outputtype>\s*winexe\s*</outputtype>").unwrap());
static UI_HOST: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<(isaspirehost|usewpf|usewindowsforms|usemaui)>\s*true\s*<").unwrap());
static SDKS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    ["Microsoft.NET.Sdk.Web", "Microsoft.NET.Sdk.Worker", "Microsoft.NET.Sdk.BlazorWebAssembly", "Aspire.AppHost.Sdk"]
        .iter()
        .map(|sdk| Regex::new(&format!(r#"["'/]{}["'/]"#, regex::escape(&sdk.to_lowercase()))).unwrap())
        .collect()
});

/// The marks of a project that keeps running. Broad on purpose.
fn keeps_running(csproj: &str) -> bool {
    let t = csproj.to_lowercase();
    SDKS.iter().any(|r| r.is_match(&t))
        || t.contains("microsoft.aspnetcore")
        || t.contains("microsoft.extensions.hosting")
        || t.contains("microsoft.owin")
        || WINEXE.is_match(&t)
        || UI_HOST.is_match(&t)
}

/// `node_modules/.bin/vite`, `vite.cmd`, `C:\...\astro.exe` are all the tool.
fn tool_name(word: &str) -> String {
    let mut name = word.replace('\\', "/").rsplit('/').next().unwrap_or_default().to_lowercase();
    for ext in [".cmd", ".exe", ".ps1", ".bat"] {
        if let Some(stem) = name.strip_suffix(ext) {
            name = stem.to_string();
        }
    }
    name
}

/// The run discovery's daemon-script rule.
fn is_server_script(name: &str) -> bool {
    let n = name.to_lowercase();
    ["dev", "develop", "watch", "serve", "start"].iter().any(|d| n == *d || n.starts_with(&format!("{d}:")) || n.starts_with(&format!("{d}-")))
        || n == "storybook"
        || n.starts_with("storybook:")
        || n == "preview"
}

/// The run tool target a matched command is, as its action
/// id and the files any of which mark its project folder.
fn built_in_target(hit: &Hit, words: &[String]) -> Option<(&'static str, &'static [&'static str])> {
    let args: Vec<&String> = words.iter().skip(2).filter(|w| !w.starts_with('-')).collect();
    match hit.tool.as_deref()? {
        "django" => Some(("runserver", &["manage.py"])),
        "rails" => Some(("server", &["bin/rails"])),
        "artisan" => Some(("serve", &["artisan"])),
        "mix" => Some(("server", &["mix.exs"])),
        // Only the module's own main package is its `run` target.
        "go" if args.is_empty() || (args.len() == 1 && args[0] == ".") => Some(("run", &["go.mod"])),
        // A named service or another compose file is not the folder's `up`.
        "compose"
            if !words.iter().any(|w| w == "-f" || w.starts_with("--file") || w == "--project-directory")
                && words.iter().skip(if words[0] == "docker" { 3 } else { 2 }).all(|w| w.starts_with('-')) =>
        {
            Some(("up", &["compose.yaml", "compose.yml", "docker-compose.yml", "docker-compose.yaml"]))
        }
        _ => None,
    }
}

fn suggest(hit: &Hit, segment: &str, words: &[String], dir: Option<&str>, cwd: Option<&str>, dir_known: bool) -> String {
    if let (Some((action, markers)), Some(dir)) = (built_in_target(hit, words), dir) {
        if dir_known && markers.iter().any(|m| read_file(&join(dir, m)).is_some()) {
            // `.` is the project in the folder `slatectl` runs from.
            let start = format!("slatectl run start .:{action} --open");
            let here = cwd.is_some_and(|c| normalize(dir) == normalize(c));
            let quoted = if dir.contains(' ') { format!("\"{dir}\"") } else { dir.to_string() };
            return if here { start } else { format!("cd {quoted} && {start}") };
        }
    }
    if let Some((name, scripts)) = dir.and_then(package) {
        let mut script = hit.script.clone();
        if script.is_none() {
            if let Some(tool) = &hit.tool {
                // `npx astro dev` is usually the project's own `dev` script.
                let want = match &hit.verb {
                    Some(v) => format!("{tool} {v}"),
                    None => tool.clone(),
                };
                script = scripts.iter().find(|(_, body)| body.contains(&want)).map(|(k, _)| k.clone());
            }
        }
        if let Some(script) = script.filter(|s| scripts.iter().any(|(k, _)| k == s)) {
            return format!("slatectl run start {name}:{script} --open");
        }
    }
    let name = hit.script.as_deref().or(hit.tool.as_deref()).unwrap_or("server");
    let quoted = segment.replace('"', "\\\"");
    format!("slatectl run exec \"{quoted}\" --name {name} --open")
}

/// A folder's `package.json`: its name (the folder's when unnamed) and scripts.
fn package(dir: &str) -> Option<(String, Vec<(String, String)>)> {
    let json: Value = serde_json::from_str(&read_file(&join(dir, "package.json"))?).ok()?;
    let json = json.as_object()?;
    let name = json.get("name").and_then(Value::as_str).filter(|n| !n.is_empty()).map(String::from).unwrap_or_else(|| basename(dir));
    let scripts = json
        .get("scripts")
        .and_then(Value::as_object)
        .map(|s| s.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect())
        .unwrap_or_default();
    Some((name, scripts))
}

pub fn deny_reason(found: &Found) -> String {
    format!(
        "CommandSlate: `{}` starts a server, and servers run as the board's run sessions, not in your shell, so the operator sees them in Run Tools and can stop them. Run this instead:\n\n    {}\n\n(`--open` opens it in the browser preview once it is up. `slatectl run list` shows everything that can run here; `slatectl run logs|url|stop <name>` manage it afterwards.)",
        found.segment, found.suggestion
    )
}
