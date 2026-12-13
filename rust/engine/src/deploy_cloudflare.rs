// The Cloudflare deploy target (deploy1): Workers through
// the operator's own wrangler. A preview is `wrangler versions upload`, a
// version with its own URL and a stable alias per branch that serves no
// production traffic; production is `wrangler deploy` from the merged main
// checkout. Both build first (install, then the build script, wrangler's own
// `build.command` or `flutter build web`) and upload nothing when it fails.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::deploy::{self, Cli, Detection, Outcome, Plan, Record, RunOpts, Target};

pub const VERSION: &str = "1.5.0";

/// The file names wrangler reads, in the order it prefers them.
pub const CONFIG_NAMES: [&str; 3] = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];

/// Quiet, non-interactive wrangler.
pub fn quiet_env() -> Vec<(String, String)> {
    vec![("WRANGLER_SEND_METRICS".into(), "false".into()), ("WRANGLER_HIDE_BANNER".into(), "true".into())]
}

/// One D1 database the Worker binds.
pub struct D1 {
    pub binding: String,
}

/// A repo's wrangler config.
pub struct Config {
    pub path: PathBuf,
    pub raw: Map<String, Value>,
    pub parse_error: Option<String>,
}

impl Config {
    /// The config in [dir] or a folder above it, up to the git root.
    pub fn find(dir: &Path) -> Option<Config> {
        for d in deploy::absolute(dir).ancestors() {
            for name in CONFIG_NAMES {
                let f = d.join(name);
                if f.is_file() {
                    return Some(Config::read(&f));
                }
            }
            if deploy::is_git_root(d) {
                return None;
            }
        }
        None
    }

    pub fn read(file: &Path) -> Config {
        let fail = |why: String| Config { path: file.to_path_buf(), raw: Map::new(), parse_error: Some(why) };
        let source = match std::fs::read_to_string(file) {
            Ok(s) => s,
            Err(e) => return fail(format!("Could not read: {e}")),
        };
        let parsed = if file.extension().is_some_and(|e| e.eq_ignore_ascii_case("toml")) {
            parse_toml(&source).map_err(|e| format!("Not valid TOML: {e}"))
        } else {
            match serde_json::from_str::<Value>(&strip_json_comments(&source)) {
                Ok(Value::Object(m)) => Ok(m),
                Ok(_) => Err("Not a JSON object.".to_string()),
                Err(e) => Err(format!("Not valid JSON: {e}")),
            }
        };
        match parsed {
            Ok(raw) => Config { path: file.to_path_buf(), raw, parse_error: None },
            Err(why) => fail(why),
        }
    }

    pub fn file_name(&self) -> String {
        deploy::leaf(&self.path)
    }

    pub fn directory(&self) -> PathBuf {
        self.path.parent().map(Path::to_path_buf).unwrap_or_default()
    }

    fn string(&self, key: &str) -> Option<String> {
        self.raw.get(key).and_then(Value::as_str).map(String::from)
    }

    fn flag(&self, key: &str) -> Option<bool> {
        self.raw.get(key).and_then(Value::as_bool)
    }

    pub fn name(&self) -> Option<String> {
        self.string("name").filter(|n| !n.is_empty())
    }

    pub fn d1(&self) -> Vec<D1> {
        self.raw
            .get("d1_databases")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|d| d.get("binding")?.as_str()).map(|b| D1 { binding: b.to_string() }).collect())
            .unwrap_or_default()
    }

    fn has_routes(&self) -> bool {
        let route = self.raw.get("route").is_some_and(|r| !r.is_null() && r != "");
        let routes = self.raw.get("routes").and_then(Value::as_array).is_some_and(|r| !r.is_empty());
        route || routes
    }

    /// Why a preview URL cannot work with this config, or none.
    pub fn preview_blocker(&self) -> Option<String> {
        let file = self.file_name();
        if self.flag("preview_urls") == Some(false) {
            return Some(format!("{file} sets preview_urls to false. Set it to true (or remove it) to get a preview URL per version."));
        }
        let workers_dev = self.flag("workers_dev");
        if workers_dev == Some(false) {
            return Some(format!("{file} sets workers_dev to false. Preview URLs live on workers.dev, so that needs to be on too."));
        }
        if workers_dev.is_none() && self.has_routes() {
            return Some(format!(
                "{file} has routes and no \"workers_dev\", so wrangler turns workers.dev off, and preview URLs with it. Add \
                 \"workers_dev\": true and \"preview_urls\": true to keep a preview URL per version beside the routes."
            ));
        }
        None
    }

    fn problem(&self) -> Option<String> {
        self.parse_error
            .as_ref()
            .map(|e| format!("{} could not be read: {e}", self.file_name()))
            .or_else(|| self.name().is_none().then(|| format!("{} has no \"name\".", self.file_name())))
    }
}

/// `//` and `/* */` comments and trailing commas out
/// of JSONC, string contents left alone.
pub fn strip_json_comments(source: &str) -> String {
    let chars: Vec<char> = source.chars().collect();
    let mut out = String::with_capacity(source.len());
    let (mut i, mut in_string, mut pending_comma) = (0, false, false);
    while i < chars.len() {
        let c = chars[i];
        if in_string {
            out.push(c);
            if c == '\\' && i + 1 < chars.len() {
                out.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if c == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'/') {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            i += 2;
            while i < chars.len() && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i = (i + 2).min(chars.len());
            continue;
        }
        if c.is_whitespace() {
            out.push(c);
            i += 1;
            continue;
        }
        if pending_comma {
            if c != '}' && c != ']' {
                out.push(',');
            }
            pending_comma = false;
        }
        if c == ',' {
            pending_comma = true;
            i += 1;
            continue;
        }
        if c == '"' {
            in_string = true;
        }
        out.push(c);
        i += 1;
    }
    if pending_comma {
        out.push(',');
    }
    out
}

/// wrangler.toml as the Map wrangler.json would give; dates stay strings.
pub fn parse_toml(source: &str) -> Result<Map<String, Value>, String> {
    let doc: toml_edit::Document<String> = toml_edit::Document::parse(source.to_string()).map_err(|e| e.to_string())?;
    Ok(toml_table(doc.as_table()))
}

fn toml_table(t: &toml_edit::Table) -> Map<String, Value> {
    t.iter().filter_map(|(k, item)| toml_item(item).map(|v| (k.to_string(), v))).collect()
}

fn toml_item(item: &toml_edit::Item) -> Option<Value> {
    match item {
        toml_edit::Item::None => None,
        toml_edit::Item::Value(v) => Some(toml_value(v)),
        toml_edit::Item::Table(t) => Some(Value::Object(toml_table(t))),
        toml_edit::Item::ArrayOfTables(a) => Some(Value::Array(a.iter().map(|t| Value::Object(toml_table(t))).collect())),
    }
}

fn toml_value(v: &toml_edit::Value) -> Value {
    match v {
        toml_edit::Value::String(s) => json!(s.value()),
        toml_edit::Value::Integer(i) => json!(i.value()),
        toml_edit::Value::Float(f) => json!(f.value()),
        toml_edit::Value::Boolean(b) => json!(b.value()),
        toml_edit::Value::Datetime(d) => json!(d.value().to_string()),
        toml_edit::Value::Array(a) => Value::Array(a.iter().map(toml_value).collect()),
        toml_edit::Value::InlineTable(t) => Value::Object(t.iter().map(|(k, v)| (k.to_string(), toml_value(v))).collect()),
    }
}

// The build.

/// One command a build runs.
pub struct Step {
    pub label: &'static str,
    pub command: &'static str,
    pub args: Vec<String>,
    pub dir: PathBuf,
    pub timeout: Duration,
}

impl Step {
    pub fn display(&self) -> String {
        std::iter::once(self.command.to_string()).chain(self.args.iter().cloned()).collect::<Vec<_>>().join(" ")
    }
}

/// What a deploy of one Worker builds first.
pub struct BuildPlan {
    pub steps: Vec<Step>,
    pub wrangler_build: Option<String>,
    pub refusal: Option<String>,
}

impl BuildPlan {
    pub fn summary(&self) -> String {
        match (self.steps.iter().find(|s| s.label.starts_with("Building")), &self.wrangler_build) {
            (Some(s), _) => format!("Builds with {}", s.display()),
            (None, Some(w)) => format!("Builds with {w} (wrangler)"),
            _ => "No build step; wrangler bundles it".into(),
        }
    }
}

const LOCKFILES: [(&str, &str); 6] = [
    ("pnpm-lock.yaml", "pnpm"),
    ("bun.lock", "bun"),
    ("bun.lockb", "bun"),
    ("yarn.lock", "yarn"),
    ("package-lock.json", "npm"),
    ("npm-shrinkwrap.json", "npm"),
];

fn install_markers(manager: &str) -> &'static [&'static str] {
    match manager {
        "npm" => &[".package-lock.json"],
        "pnpm" => &[".modules.yaml"],
        "yarn" => &[".yarn-state.yml", ".yarn-integrity"],
        _ => &[],
    }
}

fn read_json(file: &Path) -> Option<Map<String, Value>> {
    match serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()? {
        Value::Object(m) => Some(m),
        _ => None,
    }
}

pub fn looks_like_flutter_web(dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(dir.join("pubspec.yaml")) else { return false };
    dir.join("web").is_dir() && (text.contains("sdk: flutter") || text.lines().any(|l| l.trim_start().starts_with("flutter:")))
}

fn needs_install(install_dir: &Path, manager: &str, has_lock: bool) -> bool {
    let modules = install_dir.join("node_modules");
    if !modules.is_dir() {
        return true;
    }
    if !has_lock {
        return false;
    }
    let modified = |p: PathBuf| std::fs::metadata(p).and_then(|m| m.modified()).ok();
    let Some(lock_time) = LOCKFILES.iter().find_map(|(f, _)| modified(install_dir.join(f))) else { return false };
    for marker in install_markers(manager) {
        if let Some(at) = modified(modules.join(marker)) {
            return at < lock_time;
        }
    }
    false
}

fn install_args(manager: &str, dir: &Path, has_lock: bool) -> Vec<String> {
    let args: &[&str] = if !has_lock {
        &["install"]
    } else {
        match manager {
            "npm" => &["ci"],
            "pnpm" | "bun" => &["install", "--frozen-lockfile"],
            "yarn" if dir.join(".yarnrc.yml").exists() => &["install", "--immutable"],
            "yarn" => &["install", "--frozen-lockfile"],
            _ => &["install"],
        }
    };
    args.iter().map(|a| a.to_string()).collect()
}

/// File checks only.
pub fn plan_build(config: &Config) -> BuildPlan {
    let dir = config.directory();
    let wrangler_build =
        config.raw.get("build").and_then(|b| b.get("command")).and_then(Value::as_str).map(str::trim).filter(|c| !c.is_empty()).map(String::from);
    let mut steps = Vec::new();
    if let Some(pkg) = read_json(&dir.join("package.json")) {
        let mut lock: Option<(PathBuf, &'static str)> = None;
        for d in deploy::absolute(&dir).ancestors() {
            if let Some((_, pm)) = LOCKFILES.iter().find(|(f, _)| d.join(f).is_file()) {
                lock = Some((d.to_path_buf(), pm));
                break;
            }
            if deploy::is_git_root(d) {
                break;
            }
        }
        let mut manager = lock.as_ref().map(|(_, pm)| *pm).unwrap_or("npm");
        if let Some(declared) = pkg.get("packageManager").and_then(Value::as_str) {
            let name = declared.split('@').next().unwrap_or_default().trim();
            if let Some(known) = ["npm", "pnpm", "yarn", "bun"].into_iter().find(|k| *k == name) {
                manager = known;
            }
        }
        let install_dir = lock.as_ref().map(|(d, _)| d.clone()).unwrap_or_else(|| dir.clone());
        let has_deps = ["dependencies", "devDependencies"].iter().any(|k| pkg.get(*k).and_then(Value::as_object).is_some_and(|m| !m.is_empty()));
        if has_deps && needs_install(&install_dir, manager, lock.is_some()) {
            steps.push(Step {
                label: "Installing dependencies",
                command: manager,
                args: install_args(manager, &install_dir, lock.is_some()),
                dir: install_dir.clone(),
                timeout: Duration::from_secs(600),
            });
        }
        let scripts = pkg.get("scripts").and_then(Value::as_object).cloned().unwrap_or_default();
        let deploying = regex::Regex::new(r"\bwrangler\s+(deploy|publish|versions\s+(upload|deploy)|pages\s+deploy)\b").unwrap();
        for s in ["prebuild", "build", "postbuild"] {
            if let (None, Some(body)) = (&wrangler_build, scripts.get(s).and_then(Value::as_str)) {
                if deploying.is_match(body) {
                    return BuildPlan {
                        steps,
                        wrangler_build: None,
                        refusal: Some(format!(
                            "package.json's \"{s}\" script deploys by itself (\"{body}\"), so building would ship it before \
                             CommandSlate does. Move the wrangler command out of it into a \"deploy\" script."
                        )),
                    };
                }
            }
        }
        if wrangler_build.is_none() && scripts.get("build").is_some_and(Value::is_string) {
            steps.push(Step {
                label: "Building",
                command: manager,
                args: vec!["run".into(), "build".into()],
                dir: dir.clone(),
                timeout: Duration::from_secs(900),
            });
        }
    }
    let assets = config.raw.get("assets").and_then(|a| a.get("directory")).and_then(Value::as_str).map(|d| d.replace('\\', "/"));
    if wrangler_build.is_none()
        && !steps.iter().any(|s| s.label == "Building")
        && looks_like_flutter_web(&dir)
        && assets.is_some_and(|a| a.contains("build/web"))
    {
        steps.push(Step {
            label: "Building the web version",
            command: "flutter",
            args: vec!["build".into(), "web".into(), "--release".into()],
            dir: dir.clone(),
            timeout: Duration::from_secs(900),
        });
    }
    BuildPlan { steps, wrangler_build, refusal: None }
}

/// How a build went: why it failed and its last lines, and what ran.
pub struct Built {
    pub failed: Option<Outcome>,
    pub ran: Vec<String>,
}

/// The steps in order, stopping at the first failure.
pub fn run_build(plan: &BuildPlan) -> Built {
    if let Some(refusal) = &plan.refusal {
        return Built { failed: Some(Outcome::no(refusal.clone())), ran: Vec::new() };
    }
    let mut ran = Vec::new();
    for step in &plan.steps {
        let Some(exe) = deploy::which(step.command) else {
            return Built {
                failed: Some(Outcome::no(format!(
                    "{} was not found on this computer, so the project could not be built and nothing was deployed.",
                    step.command
                ))),
                ran,
            };
        };
        if ["npm", "npx", "pnpm", "yarn"].contains(&step.command) && deploy::which("node").is_none() {
            return Built {
                failed: Some(Outcome::no(format!(
                    "Node.js was not found on this computer, so {} could not run and nothing was deployed.",
                    step.display()
                ))),
                ran,
            };
        }
        let r = deploy::run(&exe, &[], &step.dir, &step.args, RunOpts { timeout: Some(step.timeout), ..Default::default() });
        ran.push(step.display());
        if !r.ok() {
            let message = if r.timed_out {
                format!("{} did not finish within {} minutes. Nothing was deployed.", step.display(), step.timeout.as_secs() / 60)
            } else {
                format!("{} failed, so nothing was deployed.", step.display())
            };
            return Built { failed: Some(Outcome { log: Some(r.tail(30)), ..Outcome::no(message) }), ran };
        }
    }
    Built { failed: None, ran }
}

fn built_with(ran: &[String]) -> String {
    if ran.is_empty() {
        String::new()
    } else {
        format!(" Built with {} first.", ran.join(", then "))
    }
}

// The target.

pub fn detect(dir: &Path) -> Option<Detection> {
    let config = Config::find(dir)?;
    let name = config.name();
    let mut details = Vec::new();
    if let Some(main) = config.string("main") {
        details.push(main);
    }
    if config.parse_error.is_none() {
        details.push(plan_build(&config).summary());
    }
    let d1 = config.d1();
    if !d1.is_empty() {
        details.push(format!("D1: {}", d1.iter().map(|d| d.binding.as_str()).collect::<Vec<_>>().join(", ")));
    }
    Some(Detection {
        summary: match &name {
            Some(n) => format!("Worker {n} ({})", config.file_name()),
            None => config.file_name(),
        },
        project: name,
        config_path: Some(config.path.to_string_lossy().into_owned()),
        details,
        preview_blocker: config.preview_blocker(),
        problem: config.problem(),
    })
}

/// `whoami --json`, or the text of an older wrangler.
pub fn parse_whoami(r: &deploy::Run) -> Value {
    if let Some(brace) = r.stdout.find('{') {
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&r.stdout[brace..]) {
            let accounts: Vec<String> = m
                .get("accounts")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.get("name")).map(|n| n.as_str().map(String::from).unwrap_or_else(|| n.to_string())).collect())
                .unwrap_or_default();
            let mut out = json!({"loggedIn": m.get("loggedIn") == Some(&Value::Bool(true))});
            if let Some(email) = m.get("email").and_then(Value::as_str) {
                out["who"] = json!(email);
            }
            if !accounts.is_empty() {
                out["detail"] = json!(accounts.join(", "));
            }
            return out;
        }
    }
    let text = r.text();
    let lower = text.to_lowercase();
    if lower.contains("not authenticated") || lower.contains("not logged in") {
        return json!({"loggedIn": false});
    }
    let email = regex::Regex::new(r"(?m)associated with the email\s+(\S+?)\.?\s*$").unwrap().captures(&text).map(|c| c[1].to_string());
    let accounts: Vec<String> =
        regex::Regex::new(r"│\s*(.+?)\s*│\s*([0-9a-f]{32})\s*│").unwrap().captures_iter(&text).map(|c| c[1].to_string()).collect();
    if email.is_some() || !accounts.is_empty() {
        let mut out = json!({"loggedIn": true});
        if let Some(e) = email {
            out["who"] = json!(e);
        }
        if !accounts.is_empty() {
            out["detail"] = json!(accounts.join(", "));
        }
        return out;
    }
    let mut out = json!({"loggedIn": false});
    if !r.ok() {
        out["error"] = json!(r.tail(8));
    }
    out
}

pub fn account(cli: &Cli, dir: &Path) -> Value {
    let opts = || RunOpts { timeout: Some(Duration::from_secs(60)), env: quiet_env(), ..Default::default() };
    let r = deploy::run_cli(cli, dir, &["whoami", "--json"], opts());
    if r.timed_out {
        return json!({"loggedIn": false, "error": "wrangler whoami did not answer within a minute."});
    }
    let parsed = parse_whoami(&r);
    if parsed["loggedIn"] == true || r.ok() {
        return parsed;
    }
    // `--json` is newer than some installs: ask again the old way.
    parse_whoami(&deploy::run_cli(cli, dir, &["whoami"], opts()))
}

/// A DNS label short enough that `<alias>-<worker>`
/// fits in 63 characters.
pub fn preview_alias(branch: &str, worker: &str) -> String {
    let lower = branch.to_lowercase();
    let mut slug = regex::Regex::new("[^a-z0-9]+").unwrap().replace_all(&lower, "-").trim_matches('-').to_string();
    if slug.is_empty() {
        slug = "preview".into();
    }
    if !slug.starts_with(|c: char| c.is_ascii_lowercase()) {
        slug = format!("b-{slug}");
    }
    let room = 63i64 - worker.len() as i64 - 1;
    if room < 1 {
        return String::new();
    }
    if slug.len() > room as usize {
        slug = slug[..room as usize].trim_end_matches('-').to_string();
    }
    slug
}

/// The preview URLs of an install that wrote no output file.
pub fn parse_upload_text(text: &str) -> (Option<String>, Option<String>, Option<String>) {
    let after = |label: &str| regex::Regex::new(&format!(r"(?i){}:\s*(\S+)", regex::escape(label))).unwrap().captures(text).map(|c| c[1].to_string());
    (after("Version Preview URL"), after("Version Preview Alias URL"), after("Worker Version ID"))
}

pub fn preview(cli: &Cli, dir: &Path, ws: &Path, by: Option<&str>) -> Outcome {
    let Some(config) = Config::find(dir) else {
        return Outcome::no(
            "No wrangler.toml, wrangler.json or wrangler.jsonc here. Set one up from the Cloudflare deploy panel, or write \
             one and review it.",
        );
    };
    if let Some(e) = &config.parse_error {
        return Outcome::no(format!("{} could not be read: {e}", config.file_name()));
    }
    let Some(worker) = config.name() else {
        return Outcome::no(format!("{} has no \"name\", so there is no Worker to upload to.", config.file_name()));
    };
    if let Some(blocker) = config.preview_blocker() {
        return Outcome::no(blocker);
    }
    let at = config.directory();
    deploy::with_lock(&at, || {
        let built = run_build(&plan_build(&config));
        if let Some(failed) = built.failed {
            return failed;
        }
        // The install may have just put the project's own wrangler in place.
        let cli = Target::Cloudflare.locate(&at).unwrap_or_else(|| Cli {
            exe: cli.exe.clone(),
            prefix: cli.prefix.clone(),
            source: cli.source,
            name: cli.name,
        });
        let facts = deploy::facts(&at);
        let branch = facts.branch.clone().filter(|b| b != "HEAD");
        let alias = branch.as_deref().map(|b| preview_alias(b, &worker)).unwrap_or_default();
        let message = [branch.clone(), facts.commit.as_ref().map(|c| format!("@ {c}")), Some("(CommandSlate)".into())]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" ");
        let upload = |with_alias: bool| {
            let mut args = vec!["versions", "upload", "--message", message.as_str()];
            if with_alias && !alias.is_empty() {
                args.extend(["--preview-alias", alias.as_str()]);
            }
            deploy::run_cli(
                &cli,
                &at,
                &args,
                RunOpts {
                    timeout: Some(Duration::from_secs(300)),
                    env: quiet_env(),
                    output_env: Some("WRANGLER_OUTPUT_FILE_PATH"),
                    ..Default::default()
                },
            )
        };
        let mut r = upload(true);
        // An older wrangler has no --preview-alias; the version URL still works.
        if !r.ok() && !alias.is_empty() && r.text().to_lowercase().contains("preview-alias") {
            r = upload(false);
        }
        if !r.ok() {
            let message = if r.timed_out {
                "wrangler versions upload timed out.".to_string()
            } else {
                Target::Cloudflare.explain(&r.text(), "The upload failed.")
            };
            return Outcome { log: Some(r.tail(25)), ..Outcome::no(message) };
        }
        let record = r.record("version-upload");
        let field = |key: &str| record.and_then(|rec| rec.get(key)).and_then(Value::as_str).map(String::from);
        let (text_url, text_alias, text_version) = parse_upload_text(&r.text());
        let url = field("preview_url").or(text_url);
        let alias_url = field("preview_alias_url").or(text_alias);
        if url.is_none() && alias_url.is_none() {
            return Outcome {
                log: Some(r.tail(25)),
                ..Outcome::no(format!(
                    "The version uploaded but Cloudflare gave no preview URL. Preview URLs are probably off for this Worker: \
                     turn them on under the Worker's Settings > Domains & Routes in the Cloudflare dashboard, or set \
                     \"preview_urls\": true in {}, then upload again.",
                    config.file_name()
                ))
            };
        }
        let version = field("version_id").or(text_version);
        let repo = deploy::leaf(Path::new(facts.root.as_deref().unwrap_or(&at.to_string_lossy())));
        let rec = Record {
            target: Target::Cloudflare,
            project: &worker,
            repo,
            repo_path: &at,
            branch: facts.branch.as_deref(),
            url: url.as_deref(),
            alias_url: alias_url.as_deref(),
            targets: &[],
            version_id: version.as_deref(),
            commit: facts.commit.as_deref(),
            by,
        };
        deploy::add_preview(ws, &rec);
        let best = rec.best_url();
        Outcome {
            ok: true,
            message: format!(
                "Preview for {} is live at {}.{}",
                facts.branch.as_deref().unwrap_or("this checkout"),
                best.as_deref().unwrap_or_default(),
                built_with(&built.ran)
            ),
            url: best,
            log: None,
        }
    })
}

pub fn plan_production(dir: &Path) -> Plan {
    let main = deploy::resolve_main(dir);
    let config = Config::find(&main.dir);
    let build = config.as_ref().filter(|c| c.parse_error.is_none()).map(plan_build);
    let mut steps: Vec<String> = Vec::new();
    if let Some(b) = &build {
        steps.extend(b.steps.iter().map(Step::display));
        if let Some(w) = &b.wrangler_build {
            steps.push(format!("{w} (wrangler)"));
        }
    }
    steps.push("wrangler deploy".into());
    let refusal = main.refusal.clone().or_else(|| match &config {
        None => Some(format!("The main checkout at {} has no wrangler config yet. Merge the branch that adds it first.", main.root.display())),
        Some(c) => c.problem().or_else(|| build.as_ref().and_then(|b| b.refusal.clone())),
    });
    Plan {
        dir: config.as_ref().map(Config::directory).unwrap_or_else(|| main.dir.clone()),
        what: config.as_ref().and_then(Config::name).map(|n| format!("Worker {n}")),
        branch: main.branch,
        commit: main.commit,
        dirty: main.dirty,
        steps,
        refusal,
    }
}

/// `deployProduction`, only for the [commit] on [branch] the operator
/// confirmed: the plan is read again, and again after the build.
pub fn deploy_production(cli: &Cli, dir: &Path, commit: &str, branch: &str, ws: &Path) -> Outcome {
    let now = plan_production(dir);
    if let Some(r) = now.refusal {
        return Outcome::no(r);
    }
    if now.commit.as_deref() != Some(commit) || now.branch.as_deref() != Some(branch) {
        return Outcome::no(deploy::MOVED);
    }
    let at = now.dir.clone();
    deploy::with_lock(&at, || {
        let Some(config) = Config::find(&at) else { return Outcome::no(deploy::MOVED) };
        let built = run_build(&plan_build(&config));
        if let Some(failed) = built.failed {
            return failed;
        }
        // What goes out must still be the commit the operator confirmed.
        if deploy::facts(&at).commit.as_deref() != Some(commit) {
            return Outcome::no(deploy::MOVED);
        }
        let cli = Target::Cloudflare.locate(&at).unwrap_or_else(|| Cli {
            exe: cli.exe.clone(),
            prefix: cli.prefix.clone(),
            source: cli.source,
            name: cli.name,
        });
        let message = format!("{branch} @ {commit} (CommandSlate)");
        let r = deploy::run_cli(
            &cli,
            &at,
            &["deploy", "--message", &message],
            RunOpts {
                timeout: Some(Duration::from_secs(300)),
                env: quiet_env(),
                output_env: Some("WRANGLER_OUTPUT_FILE_PATH"),
                ..Default::default()
            },
        );
        if !r.ok() {
            let message =
                if r.timed_out { "wrangler deploy timed out.".to_string() } else { Target::Cloudflare.explain(&r.text(), "The deploy failed.") };
            return Outcome { log: Some(r.tail(25)), ..Outcome::no(message) };
        }
        let record = r.record("deploy");
        let mut targets: Vec<String> = record
            .and_then(|rec| rec.get("targets"))
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(|t| if t.starts_with("http") { t.to_string() } else { format!("https://{t}") }).collect())
            .unwrap_or_default();
        if targets.is_empty() {
            for m in regex::Regex::new(r#"https://[^\s"'<>│]+"#).unwrap().find_iter(&r.text()) {
                let u = m.as_str().to_string();
                if !targets.contains(&u) && !u.contains("dash.cloudflare.com") {
                    targets.push(u);
                }
            }
        }
        let name = config.name().unwrap_or_default();
        let version = record.and_then(|rec| rec.get("version_id")).and_then(Value::as_str);
        let rec = Record {
            target: Target::Cloudflare,
            project: &name,
            repo: deploy::leaf(&at),
            repo_path: &at,
            branch: Some(branch),
            url: None,
            alias_url: None,
            targets: &targets,
            version_id: version,
            commit: Some(commit),
            by: Some("operator"),
        };
        deploy::add_production(ws, &rec);
        let said = match targets.first() {
            Some(t) => format!("{name} is live at {t}."),
            None => format!("{name} is deployed."),
        };
        Outcome { ok: true, message: said + &built_with(&built.ran), url: rec.best_url(), log: None }
    })
}

/// The live log stream: `wrangler tail <worker> --format pretty`.
pub fn logs_command(dir: &Path, project: &str) -> (PathBuf, Vec<String>, Vec<(String, String)>) {
    let at = Config::find(dir).map(|c| c.directory()).unwrap_or_else(|| dir.to_path_buf());
    (at, vec!["tail".into(), project.into(), "--format".into(), "pretty".into()], quiet_env())
}

pub fn set_secret(cli: &Cli, dir: &Path, name: &str, value: &str) -> Outcome {
    let at = Config::find(dir).map(|c| c.directory()).unwrap_or_else(|| dir.to_path_buf());
    let r = deploy::run_cli(cli, &at, &["secret", "put", name], RunOpts { stdin: Some(value), env: quiet_env(), ..Default::default() });
    if r.ok() {
        Outcome::yes(format!("{name} is set."))
    } else {
        Outcome::no(Target::Cloudflare.explain(&r.text(), &format!("Could not set {name}.")))
    }
}

/// A Worker name wrangler takes, from a folder name.
pub fn worker_name(folder: &str) -> String {
    let lower = folder.to_lowercase();
    let slug = regex::Regex::new("[^a-z0-9-]+").unwrap().replace_all(&lower, "-");
    let slug = regex::Regex::new("-+").unwrap().replace_all(&slug, "-").trim_matches('-').to_string();
    let name = if slug.is_empty() { "my-worker".to_string() } else { slug };
    name.chars().take(54).collect()
}

fn guess_main(dir: &Path) -> &'static str {
    const CANDIDATES: [&str; 8] =
        ["src/index.ts", "src/index.js", "src/worker.ts", "src/worker.js", "index.ts", "index.js", "worker.ts", "worker.js"];
    CANDIDATES.into_iter().find(|c| dir.join(c).is_file()).unwrap_or("src/index.ts")
}

fn looks_like_static_site(dir: &Path) -> bool {
    dir.join("index.html").is_file() && !dir.join("package.json").exists() && !dir.join(guess_main(dir)).is_file()
}

const ASSETS_IGNORE: [&str; 16] = [
    ".git",
    ".wrangler",
    ".vercel",
    "node_modules",
    "wrangler.jsonc",
    ".assetsignore",
    ".gitignore",
    ".env",
    ".env.*",
    ".dev.vars",
    ".dev.vars.*",
    ".claude",
    ".codex",
    ".mcp.json",
    "CLAUDE.md",
    "AGENTS.md",
];

/// Adds a starter `wrangler.jsonc`, for the operator to review in the diff.
pub fn set_up(dir: &Path, repo: &str) -> Outcome {
    let file = dir.join("wrangler.jsonc");
    if file.exists() {
        return Outcome::no("wrangler.jsonc already exists.");
    }
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let name = worker_name(repo);
    let flutter = looks_like_flutter_web(dir);
    let site = !flutter && looks_like_static_site(dir);
    let body = if flutter || site {
        let directory = if flutter { "./build/web" } else { "." };
        format!(
            "{{\n  // Created by CommandSlate's Cloudflare plugin for a plain website. Every file\n  // in the assets directory is \
             served as-is, except any listed in its\n  // .assetsignore.\n  \"$schema\": \"node_modules/wrangler/config-schema.json\",\n  \
             \"name\": \"{name}\",\n  \"compatibility_date\": \"{date}\",\n  \"workers_dev\": true,\n  \"preview_urls\": true,\n  \
             \"assets\": {{ \"directory\": \"{directory}\" }}\n}}\n"
        )
    } else {
        let main = guess_main(dir);
        format!(
            "{{\n  // Created by CommandSlate's Cloudflare plugin. Edit freely: wrangler reads this\n  // file, CommandSlate only reads \
             the name and the D1 bindings.\n  \"$schema\": \"node_modules/wrangler/config-schema.json\",\n  \"name\": \"{name}\",\n  \
             \"main\": \"{main}\",\n  \"compatibility_date\": \"{date}\",\n  \"workers_dev\": true,\n  // One URL per uploaded \
             version, so every branch gets its own preview.\n  \"preview_urls\": true,\n  \"observability\": {{ \"enabled\": true }}\n\n  \
             // Bindings go here, for example:\n  // \"d1_databases\": [\n  //   {{ \"binding\": \"DB\", \"database_name\": \"my-db\", \
             \"database_id\": \"<id>\" }}\n  // ],\n  // \"kv_namespaces\": [{{ \"binding\": \"KV\", \"id\": \"<id>\" }}],\n  // \
             \"r2_buckets\": [{{ \"binding\": \"BUCKET\", \"bucket_name\": \"my-bucket\" }}]\n}}\n"
        )
    };
    if let Err(e) = std::fs::write(&file, body) {
        return Outcome::no(format!("Could not write wrangler.jsonc: {e}"));
    }
    let ignore = dir.join(".assetsignore");
    if site && !ignore.exists() {
        let _ = std::fs::write(&ignore, ASSETS_IGNORE.join("\n") + "\n");
    }
    Outcome::yes(format!("Wrote wrangler.jsonc in {}. Review it in the diff.", deploy::leaf(dir)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cs-cf-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        std::fs::create_dir_all(d.join(".git")).unwrap();
        d
    }

    #[test]
    fn jsonc_loses_comments_and_trailing_commas_but_not_strings() {
        let src = "{\n // note\n \"a\": \"x // y,}\", /* b */ \"c\": [1, 2,],\n}";
        let v: Value = serde_json::from_str(&strip_json_comments(src)).unwrap();
        assert_eq!(v["a"], "x // y,}");
        assert_eq!(v["c"], json!([1, 2]));
    }

    #[test]
    fn a_toml_config_reads_like_json_and_names_what_blocks_a_preview() {
        let d = tmp("toml");
        std::fs::write(
            d.join("wrangler.toml"),
            "name = \"api\"\nmain = \"src/index.ts\"\ncompatibility_date = 2024-01-01\nroutes = [\"a.com/*\"]\n\n[build]\ncommand = \"make\"\n\n[[d1_databases]]\nbinding = \"DB\"\ndatabase_name = \"db\"\n",
        )
        .unwrap();
        std::fs::create_dir_all(d.join("src")).unwrap();
        let c = Config::find(&d.join("src")).unwrap();
        assert_eq!(c.name().as_deref(), Some("api"));
        assert_eq!(c.d1()[0].binding, "DB");
        assert!(c.preview_blocker().unwrap().contains("workers_dev"));
        let det = detect(&d).unwrap();
        assert_eq!(det.summary, "Worker api (wrangler.toml)");
        assert!(det.details.contains(&"Builds with make (wrangler)".to_string()), "{:?}", det.details);
        assert!(det.details.contains(&"D1: DB".to_string()));
        std::fs::write(d.join("wrangler.toml"), "name = [").unwrap();
        assert!(detect(&d).unwrap().problem.unwrap().contains("could not be read"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_build_installs_then_builds_and_refuses_a_script_that_deploys() {
        let d = tmp("build");
        std::fs::write(d.join("wrangler.json"), "{\"name\": \"w\"}").unwrap();
        std::fs::write(d.join("package-lock.json"), "{}").unwrap();
        std::fs::write(d.join("package.json"), "{\"devDependencies\": {\"x\": \"1\"}, \"scripts\": {\"build\": \"tsc\"}}").unwrap();
        let plan = plan_build(&Config::find(&d).unwrap());
        let shown: Vec<String> = plan.steps.iter().map(Step::display).collect();
        assert_eq!(shown, vec!["npm ci", "npm run build"]);
        std::fs::write(d.join("package.json"), "{\"scripts\": {\"build\": \"tsc && wrangler deploy\"}}").unwrap();
        assert!(plan_build(&Config::find(&d).unwrap()).refusal.unwrap().contains("deploys by itself"));
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn aliases_urls_and_whoami_read_as_the_app_reads_them() {
        assert_eq!(preview_alias("feature/Add-Thing", "api"), "feature-add-thing");
        assert_eq!(preview_alias("123", "api"), "b-123");
        assert_eq!(preview_alias(&"x".repeat(80), "api").len(), 59);
        let (url, alias, version) = parse_upload_text(
            "Worker Version ID: abc-1\nVersion Preview URL: https://abc.w.workers.dev\nVersion Preview Alias URL: https://br-w.workers.dev\n",
        );
        assert_eq!(url.as_deref(), Some("https://abc.w.workers.dev"));
        assert_eq!(alias.as_deref(), Some("https://br-w.workers.dev"));
        assert_eq!(version.as_deref(), Some("abc-1"));
        let run = |stdout: &str, code: i32| deploy::Run { code, stdout: stdout.into(), stderr: String::new(), timed_out: false, output: vec![] };
        let who = parse_whoami(&run("{\"loggedIn\": true, \"email\": \"a@b.c\", \"accounts\": [{\"name\": \"Acme\"}]}", 0));
        assert_eq!(who, json!({"loggedIn": true, "who": "a@b.c", "detail": "Acme"}));
        assert_eq!(parse_whoami(&run("You are not authenticated.", 1))["loggedIn"], false);
        assert_eq!(worker_name("My App!"), "my-app");
    }

    #[test]
    fn set_up_writes_a_starter_config_once() {
        let d = tmp("setup");
        assert!(set_up(&d, "Repo").ok);
        let c = Config::find(&d).unwrap();
        assert!(c.parse_error.is_none(), "{:?}", c.parse_error);
        assert_eq!(c.name().as_deref(), Some("repo"));
        assert!(!set_up(&d, "Repo").ok);
        let _ = std::fs::remove_dir_all(&d);
    }
}
