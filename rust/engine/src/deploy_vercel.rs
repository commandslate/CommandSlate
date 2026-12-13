// The Vercel deploy target (deploy1): the operator's own
// vercel CLI. A preview is `vercel deploy`, production `vercel deploy --prod`
// from the merged main checkout. A worktree has no `.vercel/project.json`
// (git-ignored), so it borrows the main checkout's link through
// VERCEL_ORG_ID and VERCEL_PROJECT_ID; nothing is written in the worktree.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};

use crate::deploy::{self, Cli, Detection, Outcome, Plan, Record, RunOpts, Target};

pub const VERSION: &str = "1.0.0";

/// Which Vercel project a folder deploys to.
pub struct Link {
    pub project_id: String,
    pub org_id: String,
    pub project_name: Option<String>,
    /// Where vercel runs: the folder holding `.vercel/`, or its counterpart
    /// in the worktree for a borrowed link.
    pub folder: PathBuf,
    pub borrowed: bool,
}

impl Link {
    fn env(&self) -> Vec<(String, String)> {
        if self.borrowed {
            vec![("VERCEL_ORG_ID".into(), self.org_id.clone()), ("VERCEL_PROJECT_ID".into(), self.project_id.clone())]
        } else {
            Vec::new()
        }
    }

    fn name(&self) -> String {
        self.project_name.clone().unwrap_or_else(|| self.project_id.clone())
    }

    /// The link in [dir] or above it up to the git root; failing that, the
    /// main checkout's, mapped back into [dir]'s checkout.
    pub fn find(dir: &Path) -> Option<Link> {
        if let Some(local) = find_in(dir) {
            return Some(local);
        }
        let main_dir = deploy::map_to_main(dir)?;
        if main_dir == deploy::absolute(dir) {
            return None;
        }
        let from_main = find_in(&main_dir)?;
        let main_root = deploy::main_checkout_of(dir)?;
        let rel = from_main.folder.strip_prefix(&main_root).ok()?.to_path_buf();
        let here = deploy::git_root(dir).unwrap_or_else(|| dir.to_path_buf());
        Some(Link { folder: if rel.as_os_str().is_empty() { here } else { here.join(rel) }, borrowed: true, ..from_main })
    }
}

pub fn parse_link(source: &str, folder: &Path) -> Option<Link> {
    let v: Value = serde_json::from_str(source).ok()?;
    Some(Link {
        project_id: v.get("projectId")?.as_str()?.to_string(),
        org_id: v.get("orgId")?.as_str()?.to_string(),
        project_name: v.get("projectName").and_then(Value::as_str).map(String::from),
        folder: folder.to_path_buf(),
        borrowed: false,
    })
}

fn find_in(dir: &Path) -> Option<Link> {
    for d in deploy::absolute(dir).ancestors() {
        let f = d.join(".vercel").join("project.json");
        if f.is_file() {
            return parse_link(&std::fs::read_to_string(f).ok()?, d);
        }
        if deploy::is_git_root(d) {
            return None;
        }
    }
    None
}

fn find_vercel_json(dir: &Path) -> Option<PathBuf> {
    for d in deploy::absolute(dir).ancestors() {
        let f = d.join("vercel.json");
        if f.is_file() {
            return Some(f);
        }
        if deploy::is_git_root(d) {
            return None;
        }
    }
    None
}

pub fn claims(dir: &Path) -> bool {
    Link::find(dir).is_some() || find_vercel_json(dir).is_some()
}

pub fn detect(dir: &Path) -> Option<Detection> {
    let link = Link::find(dir);
    let json_file = find_vercel_json(dir);
    if link.is_none() && json_file.is_none() {
        return None;
    }
    let json_name = json_file
        .as_ref()
        .and_then(|f| serde_json::from_str::<Value>(&std::fs::read_to_string(f).ok()?).ok())
        .and_then(|v| v.get("name")?.as_str().map(String::from));
    let name = link.as_ref().and_then(|l| l.project_name.clone()).or(json_name).or_else(|| link.as_ref().map(|l| l.project_id.clone()));
    let mut details = Vec::new();
    if link.as_ref().is_some_and(|l| l.borrowed) {
        details.push("Link borrowed from main checkout".to_string());
    }
    if let Some(f) = &json_file {
        details.push(deploy::leaf(f));
    }
    Some(Detection {
        project: link.as_ref().and(name.clone()),
        summary: match &link {
            None => "vercel.json, not linked yet".into(),
            Some(l) => format!("Project {}", name.unwrap_or_else(|| l.project_id.clone())),
        },
        config_path: json_file.map(|f| f.to_string_lossy().into_owned()),
        details,
        preview_blocker: None,
        problem: link.is_none().then(|| "Not linked to a Vercel project yet. Link it from the Vercel deploy panel.".into()),
    })
}

/// `whoami --format json`, or the bare username.
pub fn parse_whoami(r: &deploy::Run) -> Value {
    if r.timed_out {
        return json!({"loggedIn": false, "error": "vercel whoami did not answer within a minute."});
    }
    let out = deploy::strip_ansi(&r.stdout).trim().to_string();
    if let Some(brace) = out.find('{') {
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(&out[brace..]) {
            if m.get("loggedIn") == Some(&Value::Bool(false)) {
                return json!({"loggedIn": false});
            }
            let user = m.get("user").filter(|u| u.is_object()).cloned().unwrap_or_else(|| Value::Object(m.clone()));
            let who = ["email", "username", "name"].iter().find_map(|k| user.get(*k).and_then(Value::as_str)).unwrap_or_default().trim().to_string();
            if r.ok() || m.get("loggedIn") == Some(&Value::Bool(true)) {
                let mut found = json!({"loggedIn": true});
                if !who.is_empty() {
                    found["who"] = json!(who);
                }
                if let Some(team) = m.get("team").filter(|t| t.is_object()) {
                    if let Some(t) = team.get("name").or(team.get("slug")).and_then(Value::as_str) {
                        found["detail"] = json!(t);
                    }
                }
                return found;
            }
        }
    }
    if !r.ok() {
        let lower = r.text().to_lowercase();
        let signed_out = ["credentials", "login", "not logged", "loggedin"].iter().any(|w| lower.contains(w));
        let mut found = json!({"loggedIn": false});
        if !signed_out {
            found["error"] = json!(r.tail(6));
        }
        return found;
    }
    match out.lines().map(str::trim).rfind(|l| !l.is_empty()) {
        Some(who) => json!({"loggedIn": true, "who": who}),
        None => json!({"loggedIn": false}),
    }
}

pub fn account(cli: &Cli, dir: &Path) -> Value {
    let opts = || RunOpts { timeout: Some(Duration::from_secs(60)), ..Default::default() };
    let r = deploy::run_cli(cli, dir, &["whoami", "--format", "json"], opts());
    let parsed = parse_whoami(&r);
    if parsed["loggedIn"] == true || r.timed_out {
        return parsed;
    }
    let lower = r.text().to_lowercase();
    if lower.contains("unknown") || lower.contains("unexpected") {
        return parse_whoami(&deploy::run_cli(cli, dir, &["whoami"], opts()));
    }
    parsed
}

/// The last https line `vercel deploy` prints.
pub fn deployment_url(stdout: &str) -> Option<String> {
    let re = regex::Regex::new(r"https://\S+").unwrap();
    deploy::strip_ansi(stdout).lines().filter_map(|l| re.find(l.trim()).map(|m| m.as_str().to_string())).next_back()
}

/// The addresses `--prod` reports on stderr.
pub fn production_aliases(stderr: &str) -> Vec<String> {
    let re = regex::Regex::new(r"(?i)(?:Aliased|Production)[^:]*:\s*(https://[^\s\[]+)").unwrap();
    let mut out: Vec<String> = Vec::new();
    for line in deploy::strip_ansi(stderr).lines() {
        if let Some(c) = re.captures(line) {
            let u = c[1].to_string();
            if !out.contains(&u) {
                out.push(u);
            }
        }
    }
    out
}

const NOT_LINKED: &str = "This repo is not linked to a Vercel project. Link it from the Vercel deploy panel.";

pub fn preview(cli: &Cli, dir: &Path, ws: &Path, by: Option<&str>) -> Outcome {
    let Some(link) = Link::find(dir) else { return Outcome::no(NOT_LINKED) };
    let facts = deploy::facts(&link.folder);
    let meta = facts.branch.as_ref().map(|b| format!("commandslateBranch={b}"));
    let mut args = vec!["deploy"];
    if let Some(m) = &meta {
        args.extend(["--meta", m.as_str()]);
    }
    let r = deploy::run_cli(cli, &link.folder, &args, RunOpts { timeout: Some(Duration::from_secs(900)), env: link.env(), ..Default::default() });
    let url = deployment_url(&r.stdout);
    let Some(url) = url.filter(|_| r.ok()) else {
        let message =
            if r.timed_out { "vercel deploy timed out.".to_string() } else { Target::Vercel.explain(&r.text(), "The preview deploy failed.") };
        return Outcome { log: Some(r.tail(25)), ..Outcome::no(message) };
    };
    let name = link.name();
    let repo = deploy::leaf(Path::new(facts.root.as_deref().unwrap_or(&link.folder.to_string_lossy())));
    deploy::add_preview(
        ws,
        &Record {
            target: Target::Vercel,
            project: &name,
            repo,
            repo_path: &link.folder,
            branch: facts.branch.as_deref(),
            url: Some(&url),
            alias_url: None,
            targets: &[],
            version_id: None,
            commit: facts.commit.as_deref(),
            by,
        },
    );
    Outcome {
        ok: true,
        message: format!("Preview for {} is live at {url}.", facts.branch.as_deref().unwrap_or("this checkout")),
        url: Some(url),
        log: None,
    }
}

pub fn plan_production(dir: &Path) -> Plan {
    let main = deploy::resolve_main(dir);
    let link = Link::find(&main.dir);
    let refusal = main.refusal.clone().or_else(|| {
        link.is_none().then(|| {
            format!("The main checkout at {} is not linked to a Vercel project. Link it from the Vercel deploy panel first.", main.root.display())
        })
    });
    Plan {
        dir: link.as_ref().map(|l| l.folder.clone()).unwrap_or_else(|| main.dir.clone()),
        what: link.as_ref().map(|l| format!("Vercel project {}", l.name())),
        branch: main.branch,
        commit: main.commit,
        dirty: main.dirty,
        steps: vec!["vercel deploy --prod".into()],
        refusal,
    }
}

pub fn deploy_production(cli: &Cli, dir: &Path, commit: &str, branch: &str, ws: &Path) -> Outcome {
    let now = plan_production(dir);
    if let Some(r) = now.refusal {
        return Outcome::no(r);
    }
    if now.commit.as_deref() != Some(commit) || now.branch.as_deref() != Some(branch) {
        return Outcome::no(deploy::MOVED);
    }
    let Some(link) = Link::find(&now.dir) else { return Outcome::no(NOT_LINKED) };
    let r = deploy::run_cli(
        cli,
        &link.folder,
        &["deploy", "--prod"],
        RunOpts { timeout: Some(Duration::from_secs(1200)), env: link.env(), ..Default::default() },
    );
    let url = deployment_url(&r.stdout);
    let Some(url) = url.filter(|_| r.ok()) else {
        let message = if r.timed_out {
            "vercel deploy --prod timed out.".to_string()
        } else {
            Target::Vercel.explain(&r.text(), "The production deploy failed.")
        };
        return Outcome { log: Some(r.tail(25)), ..Outcome::no(message) };
    };
    let aliases = production_aliases(&r.stderr);
    let name = link.name();
    let rec = Record {
        target: Target::Vercel,
        project: &name,
        repo: deploy::leaf(&now.dir),
        repo_path: &link.folder,
        branch: Some(branch),
        url: Some(&url),
        alias_url: None,
        targets: &aliases,
        version_id: None,
        commit: Some(commit),
        by: Some("operator"),
    };
    deploy::add_production(ws, &rec);
    let best = rec.best_url();
    Outcome {
        ok: true,
        message: format!("{} is live at {}.", link.project_name.as_deref().unwrap_or("The project"), best.as_deref().unwrap_or(&url)),
        url: best,
        log: None,
    }
}

/// `vercel logs <url>` for the latest production deploy, else `--follow`.
pub fn logs_command(dir: &Path, url: Option<&str>) -> (PathBuf, Vec<String>, Vec<(String, String)>) {
    let link = Link::find(dir);
    let args = match url {
        Some(u) => vec!["logs".into(), u.into()],
        None => vec!["logs".into(), "--follow".into()],
    };
    let env = link.as_ref().map(Link::env).unwrap_or_default();
    (link.map(|l| l.folder).unwrap_or_else(|| dir.to_path_buf()), args, env)
}

pub fn set_secret(cli: &Cli, dir: &Path, name: &str, value: &str, scope: Option<&str>) -> Outcome {
    let Some(link) = Link::find(dir) else { return Outcome::no(NOT_LINKED) };
    let env = scope.unwrap_or("production");
    let run = |verb: &str| {
        deploy::run_cli(cli, &link.folder, &["env", verb, name, env, "--yes"], RunOpts { stdin: Some(value), env: link.env(), ..Default::default() })
    };
    let mut r = run("add");
    // `env add` refuses a name that exists; a new value means replace it.
    if !r.ok() && r.text().to_lowercase().contains("already exists") {
        r = run("update");
    }
    if r.ok() {
        Outcome::yes(format!("{name} is set for {env}. It applies to the next deployment."))
    } else {
        Outcome::no(Target::Vercel.explain(&r.text(), &format!("Could not set {name}.")))
    }
}

/// `vercel link --yes` in the main checkout.
pub fn set_up(dir: &Path) -> Outcome {
    let main = deploy::map_to_main(dir).unwrap_or_else(|| dir.to_path_buf());
    let Some(cli) = Target::Vercel.locate(&main) else {
        return Outcome::no("The vercel CLI is not installed (or there is no node to run it). Install it from the Vercel deploy panel.");
    };
    let r = deploy::run_cli(&cli, &main, &["link", "--yes"], RunOpts { timeout: Some(Duration::from_secs(180)), ..Default::default() });
    if !r.ok() {
        return Outcome { log: Some(r.tail(25)), ..Outcome::no(Target::Vercel.explain(&r.text(), "vercel link failed.")) };
    }
    match Link::find(&main) {
        None => Outcome::yes("vercel link finished, but no .vercel/project.json appeared."),
        Some(l) => Outcome::yes(format!("Linked {} to Vercel project {}.", deploy::leaf(&main), l.name())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls_and_aliases_come_off_the_cli_output() {
        assert_eq!(deployment_url("Vercel CLI 39\nhttps://a-1.vercel.app\n").as_deref(), Some("https://a-1.vercel.app"));
        assert_eq!(
            production_aliases("Production: https://a-1.vercel.app [2s]\nAliased: https://a.vercel.app [1s]\n"),
            vec!["https://a-1.vercel.app", "https://a.vercel.app"]
        );
    }

    #[test]
    fn whoami_reads_json_text_and_a_signed_out_cli() {
        let run = |stdout: &str, stderr: &str, code: i32| deploy::Run {
            code,
            stdout: stdout.into(),
            stderr: stderr.into(),
            timed_out: false,
            output: vec![],
        };
        assert_eq!(
            parse_whoami(&run("{\"user\": {\"email\": \"a@b.c\"}, \"team\": {\"slug\": \"acme\"}}", "", 0)),
            json!({"loggedIn": true, "who": "a@b.c", "detail": "acme"})
        );
        assert_eq!(parse_whoami(&run("{\"loggedIn\": false}", "", 1)), json!({"loggedIn": false}));
        assert_eq!(parse_whoami(&run("", "Error: No existing credentials found. Please run `vercel login`", 1)), json!({"loggedIn": false}));
        assert_eq!(parse_whoami(&run("Vercel CLI\nkieran\n", "", 0))["who"], "kieran");
    }

    #[test]
    fn a_worktree_borrows_the_main_checkouts_link() {
        let d = std::env::temp_dir().join(format!("cs-vercel-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(d.join(".git")).unwrap();
        std::fs::create_dir_all(d.join(".git/worktrees/wt")).unwrap();
        std::fs::create_dir_all(d.join("web/.vercel")).unwrap();
        std::fs::write(d.join("web/.vercel/project.json"), "{\"projectId\": \"prj\", \"orgId\": \"org\", \"projectName\": \"site\"}").unwrap();
        let wt = d.join("wt");
        std::fs::create_dir_all(wt.join("web")).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}", d.join(".git/worktrees/wt").display())).unwrap();
        let link = Link::find(&wt.join("web")).unwrap();
        assert!(link.borrowed);
        assert_eq!(link.folder, wt.join("web"));
        assert_eq!(link.env()[1], ("VERCEL_PROJECT_ID".to_string(), "prj".to_string()));
        assert_eq!(detect(&wt.join("web")).unwrap().summary, "Project site");
        assert!(!claims(&wt));
        let _ = std::fs::remove_dir_all(&d);
    }
}
