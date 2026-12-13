// The deploy base (deploy1): each target (Cloudflare,
// Vercel) claims its repos and ships them with the platform's own CLI,
// signed in with its own login, so the engine holds no token. Previews go
// out from any checkout; production only from the merged main checkout,
// after the operator confirmed the plan, and only when it still names the
// same commit. What shipped is kept in `<workspaceDir>/deploys/deploys.json`,
// the file the agents' deploy tools read, so both see the same list.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::deploy_cloudflare as cloudflare;
use crate::deploy_vercel as vercel;
use crate::protocol::*;

/// A built-in deploy target.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Target {
    Cloudflare,
    Vercel,
}

/// Every target, in the order the panel lists them.
pub const TARGETS: [Target; 2] = [Target::Cloudflare, Target::Vercel];

/// How to find one npm-distributed CLI.
pub struct NodeCli {
    pub package: &'static str,
    pub bin: &'static str,
    pub script: &'static str,
}

impl Target {
    pub fn id(self) -> &'static str {
        match self {
            Target::Cloudflare => "cloudflare",
            Target::Vercel => "vercel",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Target::Cloudflare => "Cloudflare",
            Target::Vercel => "Vercel",
        }
    }

    pub fn version(self) -> &'static str {
        match self {
            Target::Cloudflare => cloudflare::VERSION,
            Target::Vercel => vercel::VERSION,
        }
    }

    pub fn noun(self) -> &'static str {
        match self {
            Target::Cloudflare => "Worker",
            Target::Vercel => "project",
        }
    }

    pub fn cli(self) -> NodeCli {
        match self {
            Target::Cloudflare => NodeCli { package: "wrangler", bin: "wrangler", script: "bin/wrangler.js" },
            Target::Vercel => NodeCli { package: "vercel", bin: "vercel", script: "dist/vc.js" },
        }
    }

    pub(crate) fn by_id(id: &str) -> Option<Target> {
        TARGETS.into_iter().find(|t| t.id() == id)
    }

    pub(crate) fn claims(self, dir: &Path) -> bool {
        match self {
            Target::Cloudflare => cloudflare::Config::find(dir).is_some(),
            Target::Vercel => vercel::claims(dir),
        }
    }

    pub(crate) fn detect(self, dir: &Path) -> Option<Detection> {
        match self {
            Target::Cloudflare => cloudflare::detect(dir),
            Target::Vercel => vercel::detect(dir),
        }
    }

    pub(crate) fn plan_production(self, dir: &Path) -> Plan {
        match self {
            Target::Cloudflare => cloudflare::plan_production(dir),
            Target::Vercel => vercel::plan_production(dir),
        }
    }

    fn secret_scopes(self) -> &'static [&'static str] {
        match self {
            Target::Cloudflare => &[],
            Target::Vercel => &["production", "preview", "development"],
        }
    }

    fn set_up_label(self) -> &'static str {
        match self {
            Target::Cloudflare => "Add wrangler.jsonc",
            Target::Vercel => "Link to a Vercel project",
        }
    }

    fn set_up_explanation(self) -> &'static str {
        match self {
            Target::Cloudflare => {
                "Adds a starter wrangler.jsonc to the checkout for you to review in the diff. A plain website is served as \
                 static files, a Flutter app from build/web. Nothing is created on Cloudflare."
            }
            Target::Vercel => {
                "Runs vercel link --yes in the repo's main checkout. It links to the Vercel project named after the repo, and \
                 CREATES one on your Vercel account if there is none. The link is kept in .vercel/, which vercel adds to \
                 .gitignore. Worktrees use the main checkout's link from then on."
            }
        }
    }

    fn set_up_in_main(self) -> bool {
        self == Target::Vercel
    }

    pub fn locate(self, dir: &Path) -> Option<Cli> {
        locate_node_cli(dir, &self.cli())
    }

    /// The usual CLI failures as the one thing to do.
    pub fn explain(self, text: &str, fallback: &str) -> String {
        let lower = text.to_lowercase();
        if self == Target::Cloudflare && lower.contains("more than one account") {
            return "This login can reach more than one Cloudflare account. Add \"account_id\" to the wrangler config to \
                    pick one."
                .into();
        }
        let bin = self.cli().bin;
        if lower.contains("not logged in")
            || lower.contains("not authenticated")
            || lower.contains("no existing credentials")
            || lower.contains(&format!("{bin} login"))
        {
            return format!("{bin} is not signed in. The operator connects it from the {} deploy panel.", self.label());
        }
        let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let error =
            lines.iter().rev().find(|l| l.starts_with('✘') || l.to_lowercase().contains("error")).or(lines.last()).copied().unwrap_or(fallback);
        let cleaned = regex::Regex::new(r"^(✘\s*)?(\[ERROR\]\s*|Error:\s*)?").unwrap().replace(error, "").to_string();
        format!("{fallback} {cleaned}")
    }
}

/// A target recognised a repo as one of its own.
pub struct Detection {
    pub project: Option<String>,
    pub summary: String,
    pub config_path: Option<String>,
    pub details: Vec<String>,
    pub preview_blocker: Option<String>,
    pub problem: Option<String>,
}

impl Detection {
    fn wire(&self) -> Value {
        let mut out = json!({"summary": self.summary, "details": self.details});
        let mut put = |key: &str, value: &Option<String>| {
            if let Some(v) = value {
                out[key] = json!(v);
            }
        };
        put("project", &self.project);
        put("configPath", &self.config_path);
        put("previewBlocker", &self.preview_blocker);
        put("problem", &self.problem);
        out
    }
}

/// Where a production deploy would run from, shown before it happens.
pub struct Plan {
    pub dir: PathBuf,
    pub what: Option<String>,
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub dirty: bool,
    pub steps: Vec<String>,
    pub refusal: Option<String>,
}

impl Plan {
    fn wire(&self) -> Value {
        let mut out = json!({"dir": self.dir.to_string_lossy(), "dirty": self.dirty, "steps": self.steps});
        for (key, value) in [("what", &self.what), ("branch", &self.branch), ("commit", &self.commit), ("refusal", &self.refusal)] {
            if let Some(v) = value {
                out[key] = json!(v);
            }
        }
        out
    }
}

/// How a deploy, a secret, a sign-in or a set-up came out.
pub struct Outcome {
    pub ok: bool,
    pub message: String,
    pub url: Option<String>,
    pub log: Option<String>,
}

impl Outcome {
    pub fn no(message: impl Into<String>) -> Outcome {
        Outcome { ok: false, message: message.into(), url: None, log: None }
    }

    pub fn yes(message: impl Into<String>) -> Outcome {
        Outcome { ok: true, message: message.into(), url: None, log: None }
    }

    fn wire(&self) -> Value {
        let mut out = json!({"type": "deployed", "ok": self.ok, "message": self.message});
        if let Some(url) = &self.url {
            out["url"] = json!(url);
        }
        if let Some(log) = self.log.as_ref().filter(|_| !self.ok) {
            out["log"] = json!(log);
        }
        out
    }
}

// The CLI.

/// Where a CLI was found, and how to start it.
pub struct Cli {
    pub exe: PathBuf,
    pub prefix: Vec<String>,
    /// `project`, `global` or `npx`.
    pub source: &'static str,
    pub name: &'static str,
}

impl Cli {
    pub(crate) fn describe(&self) -> String {
        match self.source {
            "project" => format!("the project's own {}", self.name),
            "npx" => format!("npx {} (no install found)", self.name),
            _ => format!("{} on PATH", self.name),
        }
    }
}

/// One finished run.
pub struct Run {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    /// ND-JSON records from the CLI's machine-output file, when asked for.
    pub output: Vec<Value>,
}

impl Run {
    pub fn ok(&self) -> bool {
        self.code == 0 && !self.timed_out
    }

    /// stdout and stderr together, colour codes removed.
    pub fn text(&self) -> String {
        strip_ansi(&[self.stdout.trim(), self.stderr.trim()].iter().filter(|s| !s.is_empty()).copied().collect::<Vec<_>>().join("\n"))
    }

    /// The last [n] lines of [text], where a failing CLI explains itself.
    pub fn tail(&self, n: usize) -> String {
        let text = self.text();
        let lines: Vec<&str> = text.split('\n').collect();
        lines[lines.len().saturating_sub(n)..].join("\n")
    }

    /// The machine-output record of [kind], the last one written.
    pub fn record(&self, kind: &str) -> Option<&Value> {
        self.output.iter().rev().find(|r| r.get("type").and_then(Value::as_str) == Some(kind))
    }
}

pub fn strip_ansi(text: &str) -> String {
    regex::Regex::new(r"\x1B\[[0-?]*[ -/]*[@-~]").unwrap().replace_all(text, "").into_owned()
}

/// A program on PATH (or the usual install folders), as the engine finds gh.
pub fn which(name: &str) -> Option<PathBuf> {
    crate::ship::cli_path(name)
}

/// The project's own install up from [dir] and from its
/// main checkout, run by node; then the command on PATH; then `npx --yes`.
pub fn locate_node_cli(dir: &Path, spec: &NodeCli) -> Option<Cli> {
    if let Some(node) = which("node") {
        let mut starts = vec![absolute(dir)];
        if let Some(main) = map_to_main(dir) {
            if !starts.contains(&main) {
                starts.push(main);
            }
        }
        for start in starts {
            for d in start.ancestors() {
                let js = d.join("node_modules").join(spec.package).join(spec.script);
                if js.is_file() {
                    return Some(Cli { exe: node, prefix: vec![js.to_string_lossy().into_owned()], source: "project", name: spec.bin });
                }
            }
        }
    }
    if let Some(global) = which(spec.bin) {
        return Some(Cli { exe: global, prefix: Vec::new(), source: "global", name: spec.bin });
    }
    let npx = which("npx")?;
    Some(Cli { exe: npx, prefix: vec!["--yes".into(), spec.package.into()], source: "npx", name: spec.bin })
}

/// Options for one run.
#[derive(Default)]
pub struct RunOpts<'a> {
    pub timeout: Option<Duration>,
    pub stdin: Option<&'a str>,
    pub env: Vec<(String, String)>,
    /// The env var the CLI writes its ND-JSON output file to.
    pub output_env: Option<&'a str>,
}

/// [exe] with [args] in [dir], waited for up to the timeout
/// (three minutes by default), with no colour. A secret goes on stdin only.
pub fn run(exe: &Path, prefix: &[String], dir: &Path, args: &[String], opts: RunOpts) -> Run {
    let out_dir = opts.output_env.and_then(|_| {
        let d = std::env::temp_dir().join(format!("cs-deploy-{}-{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&d).ok().map(|()| d)
    });
    let out_file = out_dir.as_ref().map(|d| d.join("out.ndjson"));
    let mut cmd = crate::disclaim::command(exe);
    cmd.args(prefix)
        .args(args)
        .current_dir(dir)
        .env("NO_COLOR", "1")
        .env("FORCE_COLOR", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (k, v) in &opts.env {
        cmd.env(k, v);
    }
    if let (Some(var), Some(file)) = (opts.output_env, &out_file) {
        cmd.env(var, file);
    }
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            if let Some(d) = &out_dir {
                let _ = std::fs::remove_dir_all(d);
            }
            return Run {
                code: -1,
                stdout: String::new(),
                stderr: format!("Could not start {}: {e}", exe.display()),
                timed_out: false,
                output: Vec::new(),
            };
        }
    };
    if let Some(mut stdin) = child.stdin.take() {
        if let Some(text) = opts.stdin {
            let _ = stdin.write_all(text.as_bytes());
        }
    }
    let drain = |pipe: Option<Box<dyn Read + Send>>| {
        std::thread::spawn(move || {
            let mut buf = Vec::new();
            if let Some(mut p) = pipe {
                let _ = p.read_to_end(&mut buf);
            }
            String::from_utf8_lossy(&buf).into_owned()
        })
    };
    let out = drain(child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let err = drain(child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>));
    let deadline = Instant::now() + opts.timeout.unwrap_or(Duration::from_secs(180));
    let mut timed_out = false;
    let code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) if Instant::now() >= deadline => {
                timed_out = true;
                let _ = child.kill();
                let _ = child.wait();
                break -1;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => break -1,
        }
    };
    let stdout = out.join().unwrap_or_default();
    let stderr = err.join().unwrap_or_default();
    let output = out_file
        .as_ref()
        .and_then(|f| std::fs::read_to_string(f).ok())
        .map(|text| text.lines().filter_map(|l| serde_json::from_str::<Value>(l.trim()).ok()).filter(Value::is_object).collect())
        .unwrap_or_default();
    if let Some(d) = &out_dir {
        let _ = std::fs::remove_dir_all(d);
    }
    Run { code, stdout, stderr, timed_out, output }
}

pub fn run_cli(cli: &Cli, dir: &Path, args: &[&str], opts: RunOpts) -> Run {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    run(&cli.exe, &cli.prefix, dir, &args, opts)
}

/// One deploy of a checkout at a time, across processes,
/// so the panel and an agent's deploy_preview never build it at once.
pub fn with_lock<T>(dir: &Path, body: impl FnOnce() -> T) -> T {
    let key = absolute(dir).to_string_lossy().to_lowercase();
    let mut h: u32 = 0x811c9dc5;
    for c in key.encode_utf16() {
        h = (h ^ c as u32).wrapping_mul(0x01000193);
    }
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(std::env::temp_dir().join(format!("cs-deploy-{h:x}.lock")));
    // No lock is better than no deploy.
    let locked = file.ok().filter(|f| f.lock().is_ok());
    let out = body();
    if let Some(f) = locked {
        let _ = f.unlock();
    }
    out
}

// Git and the main checkout.

pub fn absolute(dir: &Path) -> PathBuf {
    if dir.is_absolute() {
        dir.to_path_buf()
    } else {
        std::env::current_dir().map(|c| c.join(dir)).unwrap_or_else(|_| dir.to_path_buf())
    }
}

/// Trimmed stdout of `git <args>` in [dir], none on failure or when empty.
pub fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let out = std::process::Command::new("git").args(args).current_dir(dir).env("GIT_OPTIONAL_LOCKS", "0").stdin(Stdio::null()).output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !text.is_empty()).then_some(text)
}

pub fn is_git_root(dir: &Path) -> bool {
    dir.join(".git").exists()
}

/// The main checkout behind [dir], from a linked
/// worktree's `.git` file; [dir]'s own root when already main.
pub fn main_checkout_of(dir: &Path) -> Option<PathBuf> {
    for d in absolute(dir).ancestors() {
        let dot = d.join(".git");
        if dot.is_dir() {
            return Some(d.to_path_buf());
        }
        if dot.is_file() {
            let line = std::fs::read_to_string(&dot).unwrap_or_default();
            if let Some(target) = line.trim().strip_prefix("gitdir:") {
                let target = Path::new(target.trim());
                let target = if target.is_relative() { d.join(target) } else { target.to_path_buf() };
                let parts: Vec<_> = target.components().collect();
                if let Some(i) = parts.iter().rposition(|c| c.as_os_str() == "worktrees") {
                    if i >= 2 && parts[i - 1].as_os_str() == ".git" {
                        return Some(parts[..i - 1].iter().collect());
                    }
                }
            }
            return Some(d.to_path_buf());
        }
    }
    None
}

/// [dir]'s place inside its repo, in the main checkout.
pub fn map_to_main(dir: &Path) -> Option<PathBuf> {
    let main = main_checkout_of(dir)?;
    let dir = absolute(dir);
    let root = dir.ancestors().find(|d| is_git_root(d))?;
    let rel = dir.strip_prefix(root).ok()?;
    Some(if rel.as_os_str().is_empty() { main } else { main.join(rel) })
}

pub fn git_root(dir: &Path) -> Option<PathBuf> {
    absolute(dir).ancestors().find(|d| is_git_root(d)).map(Path::to_path_buf)
}

/// The branch and short commit of the checkout at [dir], and its top.
pub struct Facts {
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub root: Option<String>,
}

pub fn facts(dir: &Path) -> Facts {
    Facts {
        branch: git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]),
        commit: git(dir, &["rev-parse", "--short", "HEAD"]),
        root: git(dir, &["rev-parse", "--show-toplevel"]),
    }
}

/// The main checkout behind [dir] and whether it is on the main branch.
pub struct MainCheckout {
    pub root: PathBuf,
    pub dir: PathBuf,
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub dirty: bool,
    pub refusal: Option<String>,
}

pub fn resolve_main(dir: &Path) -> MainCheckout {
    let (Some(mapped), Some(root)) = (map_to_main(dir), main_checkout_of(dir)) else {
        return MainCheckout {
            root: dir.to_path_buf(),
            dir: dir.to_path_buf(),
            branch: None,
            commit: None,
            dirty: false,
            refusal: Some("This folder is not a git repo, so there is no merged main to deploy from.".into()),
        };
    };
    let branch = git(&root, &["rev-parse", "--abbrev-ref", "HEAD"]);
    let commit = git(&root, &["rev-parse", "--short", "HEAD"]);
    let dirty = git(&root, &["status", "--porcelain", "--untracked-files=no"]).is_some();
    let remote_default = git(&root, &["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).and_then(|r| r.rsplit('/').next().map(String::from));
    let is_main = branch.as_deref().is_some_and(|b| Some(b) == remote_default.as_deref() || ["main", "master", "trunk"].contains(&b));
    let refusal = (!is_main).then(|| {
        format!(
            "The main checkout is on \"{}\", not main. Production only deploys from the merged main branch.",
            branch.as_deref().unwrap_or("a detached HEAD")
        )
    });
    MainCheckout { root, dir: mapped, branch, commit, dirty, refusal }
}

pub const MOVED: &str =
    "The main checkout changed while the confirmation was open. Nothing was deployed; open Deploy again to see what would go out now.";

// The records.

pub fn records_file(workspace: &Path) -> PathBuf {
    workspace.join("deploys").join("deploys.json")
}

/// The log lines kept for one project, which the agents'
/// deploy_logs reads.
pub fn log_file(workspace: &Path, target: &str, project: &str) -> PathBuf {
    let safe: String = project.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect();
    workspace.join("deploys").join("logs").join(format!("{target}-{safe}.log"))
}

pub fn load_records(workspace: &Path) -> (Vec<Value>, Vec<Value>) {
    let raw: Value = std::fs::read_to_string(records_file(workspace)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    let list = |key: &str| -> Vec<Value> {
        raw.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter(|r| r.get("target").is_some_and(Value::is_string) && r.get("project").is_some_and(Value::is_string))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    };
    (list("previews"), list("production"))
}

fn save_records(workspace: &Path, previews: &[Value], production: &[Value]) -> std::io::Result<()> {
    let file = records_file(workspace);
    std::fs::create_dir_all(file.parent().unwrap_or(workspace))?;
    let text = serde_json::to_string_pretty(&json!({"previews": previews, "production": production}))?;
    let tmp = file.with_extension(format!("json.{}.tmp", std::process::id()));
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, &file)
}

/// One preview from a branch, or one production deploy, as `DeployRecord`
/// writes it.
pub struct Record<'a> {
    pub target: Target,
    pub project: &'a str,
    pub repo: String,
    pub repo_path: &'a Path,
    pub branch: Option<&'a str>,
    pub url: Option<&'a str>,
    pub alias_url: Option<&'a str>,
    pub targets: &'a [String],
    pub version_id: Option<&'a str>,
    pub commit: Option<&'a str>,
    pub by: Option<&'a str>,
}

impl Record<'_> {
    fn wire(&self) -> Value {
        let mut out = json!({
            "target": self.target.id(),
            "project": self.project,
            "repo": self.repo,
            "repoPath": self.repo_path.to_string_lossy(),
            "at": chrono::Utc::now().format("%Y-%m-%dT%H:%M:%S%.3fZ").to_string(),
        });
        for (key, value) in [
            ("branch", self.branch),
            ("url", self.url),
            ("aliasUrl", self.alias_url),
            ("versionId", self.version_id),
            ("commit", self.commit),
            ("by", self.by),
        ] {
            if let Some(v) = value {
                out[key] = json!(v);
            }
        }
        if !self.targets.is_empty() {
            out["targets"] = json!(self.targets);
        }
        out["pluginVersion"] = json!(self.target.version());
        out
    }

    /// The branch's stable alias, else production's first
    /// address, else the deployment's own.
    pub fn best_url(&self) -> Option<String> {
        self.alias_url.or(self.targets.first().map(String::as_str)).or(self.url).map(String::from)
    }
}

fn same(a: &Value, b: &Value, keys: &[&str]) -> bool {
    keys.iter().all(|k| a.get(*k) == b.get(*k))
}

/// The branch's latest replaces its last, capped at 200.
pub fn add_preview(workspace: &Path, record: &Record) {
    let (previews, production) = load_records(workspace);
    let new = record.wire();
    let mut next = vec![new.clone()];
    next.extend(previews.into_iter().filter(|old| !same(old, &new, &["target", "project", "branch"])));
    next.truncate(200);
    let _ = save_records(workspace, &next, &production);
}

/// The project's latest replaces its last.
pub fn add_production(workspace: &Path, record: &Record) {
    let (previews, production) = load_records(workspace);
    let new = record.wire();
    let mut next = vec![new.clone()];
    next.extend(production.into_iter().filter(|old| !same(old, &new, &["target", "project"])));
    let _ = save_records(workspace, &previews, &next);
}

pub fn leaf(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned())
}

// The requests.

type Refused = (&'static str, String);

fn text<'a>(m: &'a Map<String, Value>, key: &str) -> &'a str {
    m.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// The target a request names, switched on.
fn target(data_root: &Path, m: &Map<String, Value>) -> Result<Target, Refused> {
    let id = text(m, "target");
    let t = Target::by_id(id).ok_or_else(|| (ERROR_BAD_REQUEST, format!("no deploy target {id:?}")))?;
    if crate::settings::disabled_deploy_plugins(data_root).iter().any(|off| off == t.id()) {
        return Err((ERROR_BAD_REQUEST, format!("the {} plugin is switched off", t.label())));
    }
    Ok(t)
}

/// A checkout of a workspace's repo, as gitWrite takes, or the folder in
/// it the request names.
fn checkout(data_root: &Path, m: &Map<String, Value>) -> Result<PathBuf, Refused> {
    let dir = text(m, "dir");
    crate::git_write::checkout(data_root, dir).map_err(|e| (ERROR_GIT_REFUSED, e))?;
    Ok(PathBuf::from(dir))
}

fn workspace(data_root: &Path, m: &Map<String, Value>) -> Result<PathBuf, Refused> {
    crate::threads::known_workspace(data_root, text(m, "workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))
}

/// One deploy request; the server runs it off the runtime.
pub fn request(data_root: &Path, kind: &str, m: &Map<String, Value>) -> Result<Value, Refused> {
    match kind {
        "deployStatus" => status(data_root, m),
        "deployAccount" => {
            let t = target(data_root, m)?;
            let dir = checkout(data_root, m)?;
            Ok(account(t, &dir))
        }
        "deployPreview" => {
            let (t, dir, ws) = (target(data_root, m)?, checkout(data_root, m)?, workspace(data_root, m)?);
            let Some(cli) = t.locate(&dir) else { return Ok(no_cli(t).wire()) };
            Ok(match t {
                Target::Cloudflare => cloudflare::preview(&cli, &dir, &ws, Some("operator")),
                Target::Vercel => vercel::preview(&cli, &dir, &ws, Some("operator")),
            }
            .wire())
        }
        "deployProduction" => {
            let (t, dir, ws) = (target(data_root, m)?, checkout(data_root, m)?, workspace(data_root, m)?);
            let (commit, branch) = (text(m, "commit"), text(m, "branch"));
            if commit.is_empty() || branch.is_empty() {
                return Err((ERROR_BAD_REQUEST, "production needs the commit and branch the operator confirmed".into()));
            }
            let plan = t.plan_production(&dir);
            let Some(cli) = t.locate(&plan.dir) else { return Ok(no_cli(t).wire()) };
            Ok(match t {
                Target::Cloudflare => cloudflare::deploy_production(&cli, &dir, commit, branch, &ws),
                Target::Vercel => vercel::deploy_production(&cli, &dir, commit, branch, &ws),
            }
            .wire())
        }
        "deployLogs" => {
            let (t, dir, ws) = (target(data_root, m)?, checkout(data_root, m)?, workspace(data_root, m)?);
            Ok(logs(t, &dir, &ws, m))
        }
        "deploySecret" => {
            let (t, dir) = (target(data_root, m)?, checkout(data_root, m)?);
            let (name, value, scope) = (text(m, "name").trim(), text(m, "value"), text(m, "scope"));
            let named = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
            if !named {
                return Err((ERROR_BAD_REQUEST, "a secret's name is letters, digits and underscores".into()));
            }
            if value.is_empty() {
                return Err((ERROR_BAD_REQUEST, "a secret needs a value".into()));
            }
            if !scope.is_empty() && !t.secret_scopes().contains(&scope) {
                return Err((ERROR_BAD_REQUEST, format!("no secret scope {scope:?} on {}", t.label())));
            }
            let Some(cli) = t.locate(&dir) else { return Ok(no_cli(t).wire()) };
            Ok(match t {
                Target::Cloudflare => cloudflare::set_secret(&cli, &dir, name, value),
                Target::Vercel => vercel::set_secret(&cli, &dir, name, value, Some(scope).filter(|s| !s.is_empty())),
            }
            .wire())
        }
        "deploySetUp" => {
            let (t, dir) = (target(data_root, m)?, checkout(data_root, m)?);
            let repo = leaf(&git_root(&dir).unwrap_or_else(|| dir.clone()));
            Ok(match t {
                Target::Cloudflare => cloudflare::set_up(&dir, &repo),
                Target::Vercel => vercel::set_up(&dir),
            }
            .wire())
        }
        "deployLogin" | "deployLogout" => {
            let (t, dir) = (target(data_root, m)?, checkout(data_root, m)?);
            let Some(cli) = t.locate(&dir) else { return Ok(no_cli(t).wire()) };
            let login = kind == "deployLogin";
            // The CLI's own browser sign-in; it returns once the browser is done.
            let r = run_cli(
                &cli,
                &dir,
                &[if login { "login" } else { "logout" }],
                RunOpts { timeout: Some(Duration::from_secs(if login { 300 } else { 60 })), env: quiet_env(t), ..Default::default() },
            );
            Ok(if r.ok() {
                Outcome::yes(if login { format!("{} is signed in.", cli.name) } else { format!("{} is signed out.", cli.name) })
            } else if r.timed_out {
                Outcome::no(format!("{} {} did not finish within the time allowed.", cli.name, if login { "login" } else { "logout" }))
            } else {
                Outcome {
                    log: Some(r.tail(25)),
                    ..Outcome::no(t.explain(&r.text(), if login { "The sign-in failed." } else { "The sign-out failed." }))
                }
            }
            .wire())
        }
        "deployInstall" => {
            let t = target(data_root, m)?;
            let npm = which("npm").ok_or_else(|| (ERROR_BAD_REQUEST, "npm was not found on this computer; install Node.js first".to_string()))?;
            let into_repo = m.get("intoRepo").and_then(Value::as_bool).unwrap_or(false);
            let (dir, args): (PathBuf, Vec<String>) = if into_repo {
                let dir = checkout(data_root, m)?;
                (git_root(&dir).unwrap_or(dir), vec!["install".into(), "--save-dev".into(), t.cli().package.into()])
            } else {
                (std::env::temp_dir(), vec!["install".into(), "-g".into(), t.cli().package.into()])
            };
            let r = run(&npm, &[], &dir, &args, RunOpts { timeout: Some(Duration::from_secs(600)), ..Default::default() });
            Ok(if r.ok() {
                Outcome::yes(format!("{} is installed.", t.cli().bin))
            } else {
                Outcome { log: Some(r.tail(25)), ..Outcome::no(format!("npm {} failed.", args.join(" "))) }
            }
            .wire())
        }
        other => Err((ERROR_BAD_REQUEST, format!("unknown deploy request {other}"))),
    }
}

pub fn quiet_env(t: Target) -> Vec<(String, String)> {
    match t {
        Target::Cloudflare => cloudflare::quiet_env(),
        Target::Vercel => Vec::new(),
    }
}

fn no_cli(t: Target) -> Outcome {
    Outcome::no(format!("{} is not installed (or there is no node to run it). Install it from the {} deploy panel.", t.cli().bin, t.label()))
}

/// `deployStatus`: each target, switched on or not, with the checkouts it
/// claims (what deploys, where production would run from) and those it does
/// not, and what has shipped. No CLI runs, so it answers at once.
fn status(data_root: &Path, m: &Map<String, Value>) -> Result<Value, Refused> {
    let ws = workspace(data_root, m)?;
    let off = crate::settings::disabled_deploy_plugins(data_root);
    let dirs: Vec<PathBuf> =
        m.get("dirs").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(PathBuf::from).collect()).unwrap_or_default();
    let usable: Vec<PathBuf> = dirs.into_iter().filter(|d| crate::git_write::checkout(data_root, &d.to_string_lossy()).is_ok()).collect();
    let (previews, production) = load_records(&ws);
    let node = which("node").is_some();
    let npm = which("npm").is_some();
    let targets: Vec<Value> = TARGETS
        .iter()
        .map(|&t| {
            let enabled = !off.iter().any(|o| o == t.id());
            let mut repos = Vec::new();
            let mut unclaimed = Vec::new();
            let mut projects: Vec<String> = Vec::new();
            for dir in usable.iter().filter(|_| enabled) {
                let f = facts(dir);
                let repo = leaf(&git_root(dir).unwrap_or_else(|| dir.clone()));
                let base = json!({"dir": dir.to_string_lossy(), "repo": repo, "branch": f.branch, "commit": f.commit});
                let detected = t.claims(dir).then(|| t.detect(dir)).flatten();
                match detected {
                    Some(d) => {
                        if let Some(p) = &d.project {
                            if !projects.contains(p) {
                                projects.push(p.clone());
                            }
                        }
                        let mut row = base;
                        row["detection"] = d.wire();
                        row["production"] = t.plan_production(dir).wire();
                        repos.push(row);
                    }
                    None => unclaimed.push(base),
                }
            }
            let mine = |list: &[Value]| -> Vec<Value> {
                list.iter()
                    .filter(|r| r["target"] == t.id() && r["project"].as_str().is_some_and(|p| projects.iter().any(|q| q == p)))
                    .cloned()
                    .collect()
            };
            let cli = usable.first().map(|d| t.locate(d)).unwrap_or_else(|| locate_node_cli(&std::env::temp_dir(), &t.cli()));
            json!({
                "id": t.id(),
                "label": t.label(),
                "version": t.version(),
                "enabled": enabled,
                "noun": t.noun(),
                "bin": t.cli().bin,
                "cli": cli.map(|c| json!({"source": c.source, "describe": c.describe()})),
                "secretScopes": t.secret_scopes(),
                "setUpLabel": t.set_up_label(),
                "setUpExplanation": t.set_up_explanation(),
                "setUpInMainCheckout": t.set_up_in_main(),
                "repos": repos,
                "unclaimed": unclaimed,
                "previews": mine(&previews),
                "production": mine(&production),
            })
        })
        .collect();
    Ok(json!({"type": "deployStatus", "nodeFound": node, "npmFound": npm, "targets": targets}))
}

/// `account`: who the target's CLI is signed in as.
fn account(t: Target, dir: &Path) -> Value {
    let base = json!({"type": "deployAccount", "target": t.id()});
    let merge = |extra: Value| {
        let mut out = base.clone();
        if let (Some(o), Some(e)) = (out.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        out
    };
    let Some(cli) = t.locate(dir) else {
        return merge(json!({"loggedIn": false, "installed": false}));
    };
    let found = match t {
        Target::Cloudflare => cloudflare::account(&cli, dir),
        Target::Vercel => vercel::account(&cli, dir),
    };
    merge(found)
}

/// `deployLogs`: a capture of the project's live logs for a few seconds,
/// added to the log file the agents read.
fn logs(t: Target, dir: &Path, ws: &Path, m: &Map<String, Value>) -> Value {
    let lines_wanted = m.get("lines").and_then(Value::as_u64).unwrap_or(200).clamp(1, 1000) as usize;
    let seconds = m.get("seconds").and_then(Value::as_u64).unwrap_or(10).clamp(2, 60);
    let refuse = |why: String| json!({"type": "deployLogs", "target": t.id(), "ok": false, "error": why, "lines": []});
    let Some(d) = t.detect(dir) else { return refuse(format!("Nothing here deploys with {}.", t.label())) };
    let Some(project) = d.project else {
        return refuse(d.problem.unwrap_or_else(|| format!("No {} to read logs for.", t.noun())));
    };
    let Some(cli) = t.locate(dir) else { return refuse(no_cli(t).message) };
    let (_, production) = load_records(ws);
    let url = production.iter().find(|r| r["target"] == t.id() && r["project"] == project.as_str()).and_then(|r| r["url"].as_str().map(String::from));
    let (at, args, env) = match t {
        Target::Cloudflare => cloudflare::logs_command(dir, &project),
        Target::Vercel => vercel::logs_command(dir, url.as_deref()),
    };
    let captured = capture(&cli, &at, &args, &env, Duration::from_secs(seconds));
    let Some(captured) = captured else { return refuse(format!("Could not start {}.", cli.name)) };
    let file = log_file(ws, t.id(), &project);
    if !captured.is_empty() {
        let mut kept: Vec<String> = std::fs::read_to_string(&file).unwrap_or_default().lines().map(String::from).collect();
        kept.extend(captured.iter().cloned());
        let from = kept.len().saturating_sub(2000);
        if let Some(parent) = file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&file, kept[from..].join("\n") + "\n");
    }
    let from = captured.len().saturating_sub(lines_wanted);
    let mut out = json!({"type": "deployLogs", "target": t.id(), "ok": true, "project": project, "lines": captured[from..]});
    if captured.is_empty() {
        out["note"] = json!("Nothing arrived while listening. Most platforms only log when the app gets a request.");
    }
    out
}

/// A long-lived CLI (a log stream) listened to for [for_], then stopped.
pub(crate) fn capture(cli: &Cli, dir: &Path, args: &[String], env: &[(String, String)], for_: Duration) -> Option<Vec<String>> {
    let mut cmd = crate::disclaim::command(&cli.exe);
    cmd.args(&cli.prefix).args(args).current_dir(dir).env("NO_COLOR", "1").env("FORCE_COLOR", "0");
    for (k, v) in env {
        cmd.env(k, v);
    }
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    let (tx, rx) = std::sync::mpsc::channel::<String>();
    let mut readers = Vec::new();
    let pipes: Vec<Box<dyn Read + Send>> =
        [child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>), child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)]
            .into_iter()
            .flatten()
            .collect();
    for pipe in pipes {
        let tx = tx.clone();
        readers.push(std::thread::spawn(move || {
            use std::io::BufRead;
            for line in std::io::BufReader::new(pipe).lines().map_while(Result::ok) {
                let clean = strip_ansi(&line).trim_end().to_string();
                if !clean.is_empty() && tx.send(clean).is_err() {
                    break;
                }
            }
        }));
    }
    drop(tx);
    let deadline = Instant::now() + for_;
    let mut lines = Vec::new();
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            break;
        }
        match rx.recv_timeout(left.min(Duration::from_millis(200))) {
            Ok(line) => lines.push(line),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if matches!(child.try_wait(), Ok(Some(_))) && readers.iter().all(|r| r.is_finished()) {
                    break;
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    lines.extend(rx.try_iter());
    Some(lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cs-deploy-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_preview_replaces_its_branchs_last_and_production_its_projects() {
        let ws = tmp("records");
        let rec = |branch: &'static str, url: &'static str| Record {
            target: Target::Cloudflare,
            project: "app",
            repo: "app".into(),
            repo_path: Path::new("/r"),
            branch: Some(branch),
            url: Some(url),
            alias_url: None,
            targets: &[],
            version_id: None,
            commit: Some("abc"),
            by: Some("operator"),
        };
        add_preview(&ws, &rec("a", "https://1"));
        add_preview(&ws, &rec("b", "https://2"));
        add_preview(&ws, &rec("a", "https://3"));
        add_production(&ws, &rec("main", "https://p1"));
        add_production(&ws, &rec("main", "https://p2"));
        let (previews, production) = load_records(&ws);
        assert_eq!(previews.len(), 2);
        assert_eq!(previews[0]["url"], "https://3");
        assert_eq!(previews[0]["pluginVersion"], cloudflare::VERSION);
        assert_eq!(production.len(), 1);
        assert_eq!(production[0]["url"], "https://p2");
        assert!(production[0]["at"].as_str().unwrap().ends_with('Z'));
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn failures_read_as_the_one_thing_to_do() {
        let t = Target::Cloudflare;
        assert!(t.explain("You are not authenticated. Please run `wrangler login`.", "x").contains("not signed in"));
        assert_eq!(
            t.explain("building\n✘ [ERROR] Could not resolve \"foo\"\n", "The upload failed."),
            "The upload failed. Could not resolve \"foo\""
        );
        assert!(t.explain("more than one account available", "x").contains("account_id"));
    }

    #[test]
    fn a_worktree_maps_to_its_main_checkout() {
        let d = tmp("main");
        let sh =
            |dir: &Path, args: &[&str]| assert!(std::process::Command::new("git").args(args).current_dir(dir).output().unwrap().status.success());
        sh(&d, &["init", "-q", "-b", "main"]);
        sh(&d, &["-c", "user.email=t@e", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "x"]);
        std::fs::create_dir_all(d.join("apps/api")).unwrap();
        let wt = d.join("wt");
        sh(&d, &["worktree", "add", "-q", "-b", "feature", wt.to_str().unwrap()]);
        std::fs::create_dir_all(wt.join("apps/api")).unwrap();
        let real = |p: PathBuf| p.canonicalize().unwrap();
        assert_eq!(real(main_checkout_of(&wt.join("apps/api")).unwrap()), real(d.clone()));
        assert_eq!(real(map_to_main(&wt.join("apps/api")).unwrap()), real(d.join("apps/api")));
        let main = resolve_main(&wt);
        assert!(main.refusal.is_none(), "{:?}", main.refusal);
        assert_eq!(main.branch.as_deref(), Some("main"));
        sh(&d, &["switch", "-q", "-c", "other"]);
        assert!(resolve_main(&wt).refusal.unwrap().contains("\"other\""));
        let _ = std::fs::remove_dir_all(&d);
    }
}
