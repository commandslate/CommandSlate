//! The idea box's router (route1): one throwaway headless `claude -p` call (read-only tools, no
//! MCP, no session kept) picks which of the workspace's projects a request
//! belongs in, then names and briefs its thread. Each folder goes with a
//! cheap look: its package name, top level and README head.
//!
//! NEVER LOGGED: the request or the brief.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Value};

/// At or above it the router's pick starts the
/// thread; below it the operator picks.
pub const CONFIDENT: f64 = 0.75;

const TIMEOUT: Duration = Duration::from_secs(180);

const MAX_ENTRIES: usize = 40;
const README_CHARS: usize = 700;

const INTRO: &str = include_str!("../../../prompts/project-router/intro.md");
const TAGGED_ONE: &str = include_str!("../../../prompts/project-router/tagged_one.md");
const TAGGED_MANY: &str = include_str!("../../../prompts/project-router/tagged_many.md");
const REQUEST: &str = include_str!("../../../prompts/project-router/request.md");
const REPLY_FORMAT: &str = include_str!("../../../prompts/project-router/reply_format.md");

/// The file less its one closing newline.
fn template(raw: &str) -> String {
    let unix = raw.replace("\r\n", "\n");
    unix.strip_suffix('\n').unwrap_or(&unix).to_string()
}

/// What the router is told about one linked folder.
#[derive(Debug, Default, PartialEq)]
pub struct Folder {
    pub name: String,
    pub path: String,
    pub package: Option<String>,
    /// Its top level, folders with a trailing `/`.
    pub entries: Vec<String>,
    pub readme: String,
}

fn head(path: &Path, chars: usize) -> String {
    let Ok(text) = std::fs::read_to_string(path) else { return String::new() };
    let cut: String = text.chars().take(chars).collect();
    let cut = if text.chars().count() > chars { format!("{cut}…") } else { cut };
    cut.trim().to_string()
}

static JSON_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""name"\s*:\s*"([^"]+)""#).unwrap());
static YAML_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^name:\s*([^\s#]+)").unwrap());
static TOML_NAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?m)^name\s*=\s*["']([^"']+)["']"#).unwrap());
static GO_MODULE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^module\s+(\S+)").unwrap());

fn manifest_name(path: &Path, lower: &str) -> Option<String> {
    let pattern: &Regex = match lower {
        "package.json" => &JSON_NAME,
        "pubspec.yaml" => &YAML_NAME,
        "cargo.toml" | "pyproject.toml" => &TOML_NAME,
        "go.mod" => &GO_MODULE,
        _ => return None,
    };
    let text = head(path, 4000);
    pattern.captures(&text).map(|c| c[1].to_string())
}

/// The cheap look at [path]. A folder that cannot be
/// read is described by its name alone.
pub fn describe(path: &str) -> Folder {
    let dir = Path::new(path);
    let mut folder = Folder {
        name: dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string()),
        path: path.to_string(),
        ..Folder::default()
    };
    let Ok(read) = std::fs::read_dir(dir) else { return folder };
    let mut children: Vec<_> = read.flatten().collect();
    children.sort_by_key(|c| c.file_name().to_string_lossy().to_lowercase());
    for child in children {
        let leaf = child.file_name().to_string_lossy().into_owned();
        if leaf.starts_with('.') && leaf != ".github" && leaf != ".gitlab-ci.yml" {
            continue;
        }
        // Not followed: a link reads as what it is.
        let is_dir = child.file_type().is_ok_and(|t| t.is_dir());
        if folder.entries.len() < MAX_ENTRIES {
            folder.entries.push(if is_dir { format!("{leaf}/") } else { leaf.clone() });
        }
        if child.file_type().is_ok_and(|t| t.is_file()) {
            let lower = leaf.to_lowercase();
            if folder.readme.is_empty() && lower.starts_with("readme") {
                folder.readme = head(&child.path(), README_CHARS);
            }
            if folder.package.is_none() {
                folder.package = manifest_name(&child.path(), &lower);
            }
        }
    }
    folder
}

/// [request] as the operator typed it, and [folders]
/// to choose among. [tagged]: [folders] is only the `@`-named projects.
pub fn prompt(request: &str, folders: &[Folder], tagged: bool) -> String {
    let mut b = format!("{}\n", template(INTRO));
    for (i, f) in folders.iter().enumerate() {
        b.push_str(&format!("{}. {}\n", i + 1, f.name));
        b.push_str(&format!("   path: {}\n", f.path));
        if let Some(package) = &f.package {
            b.push_str(&format!("   package: {package}\n"));
        }
        if !f.entries.is_empty() {
            b.push_str(&format!("   top level: {}\n", f.entries.join(", ")));
        }
        if !f.readme.is_empty() {
            b.push_str(&format!("   README:\n      {}\n", f.readme.replace('\n', "\n      ")));
        }
    }
    if tagged && folders.len() == 1 {
        b.push_str(&format!("\n{}\n", template(TAGGED_ONE)));
    } else if tagged {
        b.push_str(&format!("\n{}\n", template(TAGGED_MANY)));
    }
    b.push_str(&format!("\n{}\n\n", template(REQUEST).replace("{{request}}", request.trim())));
    b.push_str(&format!("{}\n", template(REPLY_FORMAT).replace("{{confident}}", &format!("{CONFIDENT}"))));
    b
}

/// The `claude` argv for one routing call.
pub fn claude_args(prompt: &str, folders: &[String]) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--output-format",
        "json",
        // Quick, and good enough to read a README and name a project.
        "--model",
        "sonnet",
        "--max-turns",
        "12",
        // No MCP servers at all: not the board's, not the operator's.
        "--strict-mcp-config",
        // Reading only, allowed up front: nobody answers a prompt headless.
        "--tools",
        "Read,Grep,Glob",
        "--allowedTools",
        "Read,Grep,Glob",
        "--permission-mode",
        "default",
        // Thrown away after: no session on disk to resume or to list.
        "--no-session-persistence",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if !folders.is_empty() {
        a.push("--add-dir".into());
        a.extend(folders.iter().cloned());
    }
    // The prompt is positional; `--` stops the variadic `--add-dir` eating it.
    a.push("--".into());
    a.push(prompt.into());
    a
}

#[derive(Debug, Clone, PartialEq)]
pub struct Candidate {
    pub repo: String,
    pub reason: String,
}

/// The router's answer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Route {
    /// As the router named it; empty when no project fits.
    pub repo: String,
    pub confidence: f64,
    pub title: String,
    pub branch: String,
    pub brief: String,
    pub reason: String,
    pub candidates: Vec<Candidate>,
    /// The other projects the same change needs edits in; never [repo].
    pub also: Vec<String>,
}

fn field(m: &serde_json::Map<String, Value>, key: &str) -> String {
    match m.get(key) {
        Some(Value::String(s)) => s.trim().to_string(),
        Some(Value::Null) | None => String::new(),
        Some(other) => other.to_string().trim().to_string(),
    }
}

/// The route in the router's reply, or None when it
/// holds none. A code fence or a sentence around the object is forgiven.
pub fn parse_route(text: &str) -> Option<Route> {
    let start = text.find('{')?;
    let end = text.rfind('}')?;
    if end <= start {
        return None;
    }
    let Value::Object(json) = serde_json::from_str::<Value>(&text[start..=end]).ok()? else { return None };
    let title = field(&json, "title");
    if title.is_empty() {
        return None;
    }
    let confidence = match json.get("confidence") {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(0.0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0.0),
        _ => 0.0,
    };
    let candidates = json
        .get("candidates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .map(|c| Candidate { repo: field(c, "repo"), reason: field(c, "reason") })
        .filter(|c| !c.repo.is_empty())
        .collect();
    let also = json
        .get("also")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|a| !a.is_empty())
        .map(str::to_string)
        .collect();
    Some(Route {
        repo: field(&json, "repo"),
        confidence: if confidence.is_nan() { 0.0 } else { confidence.clamp(0.0, 1.0) },
        title,
        branch: field(&json, "branch"),
        brief: field(&json, "brief"),
        reason: field(&json, "reason"),
        candidates,
        also,
    })
}

/// The folder key paths are compared by: forward slashes, lowercase, no
/// trailing slash.
fn key(path: &str) -> String {
    path.replace('\\', "/").trim_end_matches('/').to_lowercase()
}

/// The linked folder [name] names, by folder name or path,
/// in any case; never by index.
pub fn resolve(name: &str, linked: &[String]) -> Option<String> {
    let name = name.trim();
    if name.is_empty() || name.parse::<i64>().is_ok() {
        return None;
    }
    let wanted = key(name);
    linked.iter().find(|f| key(f) == wanted).or_else(|| linked.iter().find(|f| key(f).rsplit('/').next() == Some(wanted.as_str()))).cloned()
}

/// Start in a project, or put the options to the
/// operator (best first; empty means every project).
#[derive(Debug, PartialEq)]
pub enum Decision {
    Start(String),
    Pick(Vec<(String, String)>),
}

/// One [tagged] project always wins; several start in
/// the router's pick among them, else the first.
pub fn decide(route: &Route, linked: &[String], tagged: &[String]) -> Decision {
    let picked = if route.repo.is_empty() { None } else { resolve(&route.repo, linked) };
    if let Some(first) = tagged.first() {
        let among = picked.filter(|p| tagged.len() > 1 && tagged.contains(p));
        return Decision::Start(among.unwrap_or_else(|| first.clone()));
    }
    if let Some(path) = &picked {
        if route.confidence >= CONFIDENT {
            return Decision::Start(path.clone());
        }
    }
    let mut options: Vec<(String, String)> = Vec::new();
    if let Some(path) = picked {
        options.push((path, route.reason.clone()));
    }
    for c in &route.candidates {
        let Some(path) = resolve(&c.repo, linked) else { continue };
        if options.iter().any(|(p, _)| *p == path) {
            continue;
        }
        options.push((path, c.reason.clone()));
    }
    Decision::Pick(options)
}

/// The other projects a started route joins: what the router said the change
/// needs as well, and the rest of [tagged]; never [start].
pub fn joined(route: &Route, linked: &[String], tagged: &[String], start: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let named = route.also.iter().filter_map(|a| resolve(a, linked));
    for path in named.chain(tagged.iter().cloned()) {
        if path != start && !out.contains(&path) {
            out.push(path);
        }
    }
    out
}

/// The routes running, by the client's id for each, so Stop can end one.
static RUNNING: LazyLock<Mutex<HashMap<String, u32>>> = LazyLock::new(Default::default);

/// Ends the route [id] names, if it is still running.
pub fn stop(id: &str) -> bool {
    let pid = RUNNING.lock().unwrap().remove(id);
    if let Some(pid) = pid {
        crate::process::kill_tree(pid as i64, true);
    }
    pid.is_some()
}

/// The routing call for [request] over [folders] in
/// [cwd]; the route, or why there is none. Blocks for as long as the call
/// takes, at most three minutes. [id] registers it for [stop]. [account]
/// puts it on the space's account.
pub fn run(request: &str, folders: &[String], tagged: bool, cwd: &Path, id: Option<&str>, account: &[(String, String)]) -> Result<Route, String> {
    let cli: PathBuf = crate::providers::get("claude").and_then(|p| p.resolve()).ok_or("routing needs Claude Code on this computer")?;
    let described: Vec<Folder> = folders.iter().map(|f| describe(f)).collect();
    let argv = claude_args(&prompt(request, &described, tagged), folders);
    let mut child = Command::new(&cli)
        .args(&argv)
        .envs(account.iter().map(|(k, v)| (k, v)))
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    // Closed at once: a CLI given an open stdin that is no terminal waits on it.
    drop(child.stdin.take());
    if let Some(id) = id {
        RUNNING.lock().unwrap().insert(id.to_string(), child.id());
    }
    let read = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(mut pipe) = pipe {
                let _ = pipe.read_to_string(&mut text);
            }
            text
        })
    };
    let out = read(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = read(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let started = Instant::now();
    let mut timed_out = false;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code(),
            Ok(None) if started.elapsed() < TIMEOUT => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                timed_out = true;
                crate::process::kill_tree(child.id() as i64, true);
                let _ = child.kill();
                break child.wait().ok().and_then(|s| s.code());
            }
        }
    };
    // Gone from the list means Stop ended it.
    let stopped = id.is_some_and(|id| RUNNING.lock().unwrap().remove(id).is_none());
    let (stdout, stderr) = (out.join().unwrap_or_default(), err.join().unwrap_or_default());
    if stopped {
        return Err("stopped".into());
    }
    if timed_out {
        return Err("the router took too long".into());
    }
    let result = crate::thread_namer::claude_result(&stdout);
    if let Some(route) = result.as_ref().ok().and_then(|text| parse_route(text)) {
        return Ok(route);
    }
    let why = match result {
        Err(why) if !why.is_empty() => why,
        _ => stderr.trim().to_string(),
    };
    Err(if why.is_empty() { format!("exit code {}, no route in the reply", code.map_or("?".into(), |c| c.to_string())) } else { why })
}

/// The `projectRoute` reply's body for [route] over [linked], as the hub
/// takes it: where it starts and who joins, or the options to pick from.
pub fn reply(route: &Route, linked: &[String], tagged: &[String]) -> Value {
    let mut body = json!({
        "title": route.title,
        "brief": route.brief,
        // A branch git would refuse is dropped, and the thread's own is cut.
        "branch": if crate::link_thread_create::branch_ok(&route.branch) { route.branch.as_str() } else { "" },
    });
    match decide(route, linked, tagged) {
        Decision::Start(path) => {
            body["also"] = json!(joined(route, linked, tagged, &path));
            body["start"] = json!(path);
        }
        Decision::Pick(options) => {
            body["noMatch"] = json!(options.is_empty());
            let offered: Vec<(String, String)> =
                if options.is_empty() { linked.iter().map(|p| (p.clone(), String::new())).collect() } else { options };
            body["options"] = offered.into_iter().map(|(path, reason)| json!({"path": path, "reason": reason})).collect();
        }
    }
    body
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linked() -> Vec<String> {
        vec!["/ws/acme-api".into(), "/ws/acme-web".into(), "/ws/Docs Site".into()]
    }

    #[test]
    fn a_reply_is_read_through_its_fence_and_its_dressing() {
        let text = "Here it is:\n```json\n{\"repo\":\"acme-api\",\"confidence\":\"0.9\",\"title\":\" Rate limits \",\
                    \"candidates\":[{\"repo\":\"acme-web\",\"reason\":\"the UI\"},{\"repo\":\"\"}],\"also\":[\" acme-web \",\"\",3]}\n```";
        let route = parse_route(text).unwrap();
        assert_eq!(route.repo, "acme-api");
        assert_eq!(route.confidence, 0.9);
        assert_eq!(route.title, "Rate limits");
        assert_eq!(route.candidates, vec![Candidate { repo: "acme-web".into(), reason: "the UI".into() }]);
        assert_eq!(route.also, vec!["acme-web".to_string()]);
        assert_eq!(parse_route("{\"repo\":\"x\"}"), None);
        assert_eq!(parse_route("no json"), None);
        assert_eq!(parse_route("{\"title\":\"t\",\"confidence\":7}").unwrap().confidence, 1.0);
    }

    #[test]
    fn a_confident_pick_starts_and_an_unsure_one_is_put_to_the_operator() {
        let sure = Route { repo: "ACME-API".into(), confidence: 0.8, title: "t".into(), ..Route::default() };
        assert_eq!(decide(&sure, &linked(), &[]), Decision::Start("/ws/acme-api".into()));
        let unsure = Route {
            confidence: 0.5,
            reason: "the API".into(),
            candidates: vec![
                Candidate { repo: "acme-api".into(), reason: "dup".into() },
                Candidate { repo: "/ws/Docs Site".into(), reason: "docs".into() },
                Candidate { repo: "2".into(), reason: "an index".into() },
                Candidate { repo: "elsewhere".into(), reason: "not linked".into() },
            ],
            ..sure.clone()
        };
        assert_eq!(
            decide(&unsure, &linked(), &[]),
            Decision::Pick(vec![("/ws/acme-api".into(), "the API".into()), ("/ws/Docs Site".into(), "docs".into())])
        );
        let none = Route { repo: String::new(), confidence: 1.0, ..Route::default() };
        assert_eq!(decide(&none, &linked(), &[]), Decision::Pick(vec![]));
    }

    #[test]
    fn tags_win_and_the_routers_pick_among_them_leads() {
        let route = Route { repo: "acme-web".into(), confidence: 0.1, also: vec!["Docs Site".into()], ..Route::default() };
        let tagged = vec!["/ws/acme-api".to_string(), "/ws/acme-web".to_string()];
        assert_eq!(decide(&route, &linked(), &tagged), Decision::Start("/ws/acme-web".into()));
        assert_eq!(decide(&route, &linked(), &tagged[..1]), Decision::Start("/ws/acme-api".into()));
        assert_eq!(joined(&route, &linked(), &tagged, "/ws/acme-web"), vec!["/ws/Docs Site".to_string(), "/ws/acme-api".into()]);
    }

    #[test]
    fn the_reply_offers_every_project_when_nothing_fits() {
        let route = Route { title: "t".into(), branch: "feature/../x".into(), ..Route::default() };
        let body = reply(&route, &linked(), &[]);
        assert_eq!(body["branch"], "");
        assert_eq!(body["noMatch"], true);
        assert_eq!(body["options"].as_array().unwrap().len(), 3);
        assert!(body.get("newFolder").is_none());
        assert!(body.get("start").is_none());
    }

    #[test]
    fn the_prompt_carries_each_folders_look_and_the_tag_note() {
        let dir = std::env::temp_dir().join(format!("cs-router-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("src")).unwrap();
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        std::fs::write(dir.join("package.json"), "{\"name\": \"acme-web\"}").unwrap();
        std::fs::write(dir.join("README.md"), "# Acme\nThe shop.\n").unwrap();
        let folder = describe(&dir.to_string_lossy());
        assert_eq!(folder.package.as_deref(), Some("acme-web"));
        assert_eq!(folder.entries, vec!["package.json", "README.md", "src/"]);
        let text = prompt(" add a cart ", &[folder], true);
        assert!(text.contains("   package: acme-web\n"));
        assert!(text.contains("   README:\n      # Acme\n      The shop.\n"));
        assert!(text.contains("tagged this project"));
        assert!(text.contains("<<<\nadd a cart\n>>>"));
        assert!(text.contains("Under 0.75 when"));
        let _ = std::fs::remove_dir_all(&dir);
        let args = claude_args("p", &["/a".into()]);
        assert_eq!(&args[args.len() - 4..], ["--add-dir", "/a", "--", "p"]);
    }
}
