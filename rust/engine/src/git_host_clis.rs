//! `gitHostClis`: whether each Git host's own CLI is installed and signed in,
//! for Settings > Connections. GitHub (`gh`), GitLab (`glab`) and Gitea
//! (`gt`): only hosts whose CLI covers pull requests, their diffs and
//! comments, reviews, CI runs, logs and reruns. Every probe only reads:
//! nothing here signs in, installs or prompts.

use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};

use crate::link_thread_writes::Run;

/// Long enough for a slow keyring or a cold start.
const LIMIT: Duration = Duration::from_secs(12);

/// The hosts in the order Settings lists them.
const HOSTS: [(&str, &str); 3] = [("github", "gh"), ("gitlab", "glab"), ("gitea", "gt")];

/// Where a probe runs: the home folder, so no repo's config is read.
fn cwd() -> String {
    crate::skills::home_dir().unwrap_or_else(std::env::temp_dir).to_string_lossy().into_owned()
}

fn run(cli: &str, args: &[&str]) -> Option<Run> {
    let args: Vec<String> = args.iter().map(|a| a.to_string()).collect();
    crate::ship::cli_run(&cwd(), cli, &args, LIMIT)
}

fn first_line(text: &str) -> Option<String> {
    text.lines().map(str::trim).find(|l| !l.is_empty()).map(String::from)
}

static LOGGED_IN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"Logged in to (\S+) (?:account|as) ([^\s(]+)").unwrap());

/// The first signed-in account `gh auth status` or `glab auth status` names,
/// as `name on host`. Both print it on stdout or stderr, by version.
fn account_of(run: &Run) -> Option<String> {
    let text = format!("{}\n{}", run.stdout, run.stderr);
    LOGGED_IN.captures(&text).map(|c| format!("{} on {}", &c[2], &c[1]))
}

/// One host's answer. [state] is `missing`, `signedOut` or `ready`.
fn host(id: &str, cli: &str, state: &str, version: Option<String>, account: Option<String>) -> Value {
    json!({"id": id, "cli": cli, "state": state, "version": version, "account": account})
}

/// gh and glab: installed when `--version` runs, ready when `auth status` passes.
fn forge(id: &str, cli: &str) -> Value {
    let Some(version) = run(cli, &["--version"]).filter(Run::ok) else { return host(id, cli, "missing", None, None) };
    let version = first_line(&version.stdout);
    match run(cli, &["auth", "status"]) {
        Some(status) if status.ok() => host(id, cli, "ready", version, account_of(&status)),
        _ => host(id, cli, "signedOut", version, None),
    }
}

/// Gitea through `gt` (tea's successor): `gt auth status --json` exits 0
/// either way and lists the accounts it holds, `[]` when there are none.
fn gitea() -> Value {
    let Some(version) = run("gt", &["--version"]).filter(Run::ok) else { return host("gitea", "gt", "missing", None, None) };
    let version = first_line(&version.stdout);
    let status = run("gt", &["auth", "status", "--json", "host,user,active,credential_available"]).filter(Run::ok);
    match status.and_then(|r| gt_account(r.out())) {
        Some(account) => host("gitea", "gt", "ready", version, Some(account)),
        None => host("gitea", "gt", "signedOut", version, None),
    }
}

/// The account `gt auth status --json` would use, as `user on host`: the
/// active one with a credential, else the first with one.
fn gt_account(json: &str) -> Option<String> {
    let accounts: Vec<Value> = serde_json::from_str(json).ok()?;
    let usable: Vec<&Value> = accounts.iter().filter(|a| a["credential_available"].as_bool() == Some(true)).collect();
    let chosen = usable.iter().find(|a| a["active"].as_bool() == Some(true)).or(usable.first())?;
    let (user, at) = (chosen["user"].as_str().unwrap_or_default(), chosen["host"].as_str().unwrap_or_default());
    match (user.is_empty(), at.is_empty()) {
        (false, false) => Some(format!("{user} on {at}")),
        (false, true) => Some(user.to_string()),
        _ => Some(at.to_string()),
    }
}

/// Git itself: installed, and the name and email it commits as. On macOS
/// `/usr/bin/git` is a stub that opens Apple's installer when the command
/// line tools are missing, so it is only run once `xcode-select -p` finds them.
fn git() -> Value {
    let stub = cfg!(target_os = "macos") && crate::ship::cli_path("git").is_some_and(|p| p.starts_with("/usr/bin"));
    let tools = !stub || run("xcode-select", &["-p"]).is_some_and(|r| r.ok());
    let version = tools.then(|| run("git", &["--version"])).flatten().filter(Run::ok).and_then(|r| first_line(&r.stdout));
    let Some(version) = version else { return json!({"state": "missing", "version": null, "name": null, "email": null}) };
    let setting = |key: &str| run("git", &["config", "--global", "--get", key]).filter(Run::ok).and_then(|r| first_line(&r.stdout));
    let (name, email) = (setting("user.name"), setting("user.email"));
    let state = if name.is_some() && email.is_some() { "ready" } else { "unnamed" };
    json!({"state": state, "version": version, "name": name, "email": email})
}

/// Git, then every host, probed side by side.
pub fn git_host_clis() -> Value {
    let (git, hosts): (Value, Vec<Value>) = std::thread::scope(|s| {
        let git = s.spawn(git);
        let asked: Vec<_> = HOSTS
            .iter()
            .map(|(id, cli)| {
                s.spawn(move || match *id {
                    "gitea" => gitea(),
                    _ => forge(id, cli),
                })
            })
            .collect();
        let hosts = asked.into_iter().zip(HOSTS).map(|(a, (id, cli))| a.join().unwrap_or_else(|_| host(id, cli, "missing", None, None))).collect();
        let git = git.join().unwrap_or_else(|_| json!({"state": "missing", "version": null, "name": null, "email": null}));
        (git, hosts)
    });
    json!({"type": "gitHostClis", "git": git, "hosts": hosts})
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ran(stdout: &str, stderr: &str) -> Run {
        Run { code: 0, stdout: stdout.into(), stderr: stderr.into() }
    }

    #[test]
    fn gh_and_glab_name_the_signed_in_account() {
        let gh = ran("github.com\n  ✓ Logged in to github.com account octocat (keyring)\n", "");
        assert_eq!(account_of(&gh).as_deref(), Some("octocat on github.com"));
        let glab = ran("", "gitlab.com\n  ✓ Logged in to gitlab.com as kieran (/Users/k/.config/glab-cli/config.yml)\n");
        assert_eq!(account_of(&glab).as_deref(), Some("kieran on gitlab.com"));
        assert_eq!(account_of(&ran("", "You are not logged into any GitHub hosts.")), None);
    }

    #[test]
    fn gt_names_the_active_account_that_has_a_credential() {
        let two = r#"[{"host":"gitea.com","user":"old","active":false,"credential_available":true},
                      {"host":"git.example.org","user":"sample","active":true,"credential_available":true}]"#;
        assert_eq!(gt_account(two).as_deref(), Some("sample on git.example.org"));
        let lost = r#"[{"host":"gitea.com","user":"sample","active":true,"credential_available":false}]"#;
        assert_eq!(gt_account(lost), None);
        assert_eq!(gt_account("[]"), None);
        assert_eq!(gt_account("not json"), None);
    }
}
