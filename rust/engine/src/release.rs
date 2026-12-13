// Release profiles: what releasing a repo means, for a land with `release`
// (cs_land_start, `thread land --release`) and for cs_release_read.
//
// A repo says it in `.commandslate/release.toml`, committed:
//
//   checks = ["cargo test"]                  # every land, before main moves
//   prepare = ["npm version patch --no-git-tag-version"]   # local: bump, changelog
//   version_from = "package.json"            # package.json, Cargo.toml or a VERSION file
//   tag = "v{version}"                       # local tag on the landed commit
//   publish = ["git push origin {base} {tag}", "npm publish"]   # outward
//
// The workspace's settings.json can override a repo's profile whole, under
// `release_profiles.<repo name>`, with the same keys.
//
// The profile is read from the base branch as committed, never from the
// branches being landed, so a thread cannot change what its own land runs.
// Checks and prepare run in the land's integration worktree; publish runs
// in a clean detached checkout of the landed commit, and only after the
// operator's yes in the app. Nothing here decides to run any of it.

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::worktree_setup::{run_bounded, shell_command};
use crate::worktrees::git;

/// The repo's own profile, relative to its root.
pub const FILE: &str = ".commandslate/release.toml";

/// The workspace settings key holding per-repo overrides.
pub const OVERRIDE_KEY: &str = "release_profiles";

/// How long one release command may run.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30 * 60);

const KEYS: [&str; 5] = ["checks", "prepare", "version_from", "tag", "publish"];

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Profile {
    /// Where it was read: [FILE] or the workspace settings.
    pub source: String,
    pub checks: Vec<String>,
    pub prepare: Vec<String>,
    pub version_from: Option<String>,
    pub tag: Option<String>,
    pub publish: Vec<String>,
}

impl Profile {
    fn from_map(map: &Map<String, Value>, source: &str) -> Result<Profile, String> {
        if let Some(bad) = map.keys().find(|k| !KEYS.contains(&k.as_str())) {
            return Err(format!("{source}: unknown key \"{bad}\" (known: {}).", KEYS.join(", ")));
        }
        let list = |key: &str| -> Result<Vec<String>, String> {
            match map.get(key) {
                None => Ok(Vec::new()),
                Some(Value::String(one)) => Ok(vec![one.clone()]),
                Some(Value::Array(items)) => {
                    items.iter().map(|v| v.as_str().map(String::from).ok_or_else(|| format!("{source}: {key} holds a non-text item."))).collect()
                }
                Some(_) => Err(format!("{source}: {key} must be a list of commands.")),
            }
        };
        let word = |key: &str| -> Result<Option<String>, String> {
            match map.get(key) {
                None => Ok(None),
                Some(Value::String(s)) if !s.trim().is_empty() => Ok(Some(s.trim().to_string())),
                Some(_) => Err(format!("{source}: {key} must be text.")),
            }
        };
        let p = Profile {
            source: source.to_string(),
            checks: list("checks")?,
            prepare: list("prepare")?,
            version_from: word("version_from")?,
            tag: word("tag")?,
            publish: list("publish")?,
        };
        if p.tag.as_deref().is_some_and(|t| t.contains("{version}")) && p.version_from.is_none() {
            return Err(format!("{source}: tag uses {{version}}, so version_from must name where the version is."));
        }
        Ok(p)
    }

    /// Whether a release does anything beyond the checks.
    pub fn releases(&self) -> bool {
        !self.prepare.is_empty() || self.tag.is_some() || !self.publish.is_empty()
    }

    pub fn wire(&self) -> Value {
        json!({
            "source": self.source,
            "checks": self.checks,
            "prepare": self.prepare,
            "versionFrom": self.version_from,
            "tag": self.tag,
            "publish": self.publish,
        })
    }
}

/// Repo [repo]'s profile: the workspace's override, else [FILE] as committed
/// on [base] in [dir]. None when neither says anything.
pub fn profile(dir: &str, base: &str, repo: &str, workspace: &Path) -> Result<Option<Profile>, String> {
    let overrides = crate::workspace_settings::stored_key(workspace, OVERRIDE_KEY).map_err(|(_, why)| why)?;
    if let Some(Value::Object(one)) = overrides.as_ref().and_then(|o| o.get(repo)) {
        return Profile::from_map(one, &format!("workspace settings {OVERRIDE_KEY}.{repo}")).map(Some);
    }
    let shown = git(dir, &["show", &format!("{base}:{FILE}")], None);
    if !shown.ok {
        return Ok(None);
    }
    let map = crate::mcp_server::toml_lite::parse(shown.out()).map_err(|why| format!("{FILE} on {base}: {why}"))?;
    Profile::from_map(&map, &format!("{FILE} on {base}")).map(Some)
}

/// The version [from] names in checkout [dir]: package.json's `version`,
/// Cargo.toml's `[package] version` (or `[workspace.package]`), else the
/// file's first line.
pub fn version(dir: &Path, from: &str) -> Result<String, String> {
    let file = dir.join(from);
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("version_from {from}: {e}"))?;
    let name = Path::new(from).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let found = if name == "package.json" {
        serde_json::from_str::<Value>(&raw).ok().and_then(|v| v.get("version")?.as_str().map(String::from))
    } else if name == "Cargo.toml" {
        crate::mcp_server::toml_lite::parse(&raw).ok().and_then(|m| {
            let of = |v: Option<&Value>| v.and_then(|p| p.get("version")).and_then(Value::as_str).map(String::from);
            of(m.get("package")).or_else(|| of(m.get("workspace").and_then(|w| w.get("package"))))
        })
    } else {
        raw.lines().next().map(|l| l.trim().to_string()).filter(|l| !l.is_empty())
    };
    found.ok_or_else(|| format!("version_from {from}: no version in it."))
}

/// [text] with `{version}`, `{tag}` and `{base}` filled in.
pub fn fill(text: &str, version: Option<&str>, tag: Option<&str>, base: &str) -> String {
    text.replace("{version}", version.unwrap_or("")).replace("{tag}", tag.unwrap_or("")).replace("{base}", base)
}

/// Runs [commands] in [dir] in order, stopping at the first failure. Err
/// names the command and the end of its output.
pub fn run_all(dir: &Path, commands: &[String]) -> Result<(), String> {
    for command in commands {
        let mut c = shell_command(command);
        c.current_dir(dir).env("PATH", crate::worktree_setup::shell_path());
        let run = run_bounded(c, Some(COMMAND_TIMEOUT));
        if run.ok() {
            continue;
        }
        let tail: Vec<&str> = run.output.lines().rev().take(15).collect::<Vec<_>>().into_iter().rev().collect();
        let how = if run.timed_out {
            format!("was stopped after {} minutes", COMMAND_TIMEOUT.as_secs() / 60)
        } else {
            match run.exit_code {
                Some(code) => format!("failed (exit {code})"),
                None => "could not start".into(),
            }
        };
        return Err(format!("`{command}` {how}:\n{}", tail.join("\n")));
    }
    Ok(())
}

/// What [dir] (a repo's checkout) shows about how it is released, for a
/// repo with no profile: the signs found, and a release.toml to start from.
pub fn detect(dir: &Path) -> (Vec<String>, String) {
    let mut signs = Vec::new();
    let mut checks: Vec<String> = Vec::new();
    let mut prepare: Vec<String> = Vec::new();
    let mut publish: Vec<String> = Vec::new();
    let mut version_from: Option<&str> = None;
    let exists = |p: &str| dir.join(p).exists();
    let read = |p: &str| std::fs::read_to_string(dir.join(p)).unwrap_or_default();

    if let Ok(pkg) = serde_json::from_str::<Value>(&read("package.json")) {
        let scripts = pkg.get("scripts").and_then(Value::as_object).cloned().unwrap_or_default();
        let dev = |name: &str| ["dependencies", "devDependencies"].iter().any(|k| pkg.get(k).and_then(|d| d.get(name)).is_some());
        if scripts.contains_key("test") {
            signs.push("package.json has a test script.".into());
            // A land's worktree is fresh: nothing is installed in it.
            checks.push(if exists("package-lock.json") { "npm ci && npm test" } else { "npm install && npm test" }.into());
        }
        if exists(".changeset") {
            signs.push("Changesets (.changeset/) version and publish it.".into());
            prepare.push("npx changeset version".into());
            publish.push("npx changeset publish".into());
        } else if dev("semantic-release") || ["release.config.js", ".releaserc", ".releaserc.json", ".releaserc.yml"].iter().any(|f| exists(f)) {
            signs.push("semantic-release decides the version and publishes from CI or a run.".into());
            publish.push("npx semantic-release".into());
        } else if scripts.contains_key("release") {
            signs.push("package.json has a release script.".into());
            publish.push("npm run release".into());
        } else if pkg.get("private") != Some(&Value::Bool(true)) && pkg.get("version").is_some() {
            signs.push("package.json is a publishable package.".into());
            prepare.push("npm version patch --no-git-tag-version".into());
            publish.push("npm publish".into());
        }
        if pkg.get("version").is_some() {
            version_from.get_or_insert("package.json");
        }
    }
    if exists("Cargo.toml") {
        signs.push("Cargo.toml: a Rust crate or workspace.".into());
        checks.push("cargo test".into());
        version_from.get_or_insert("Cargo.toml");
    }
    if [".goreleaser.yml", ".goreleaser.yaml", "goreleaser.yml", "goreleaser.yaml"].iter().any(|f| exists(f)) {
        signs.push("GoReleaser builds and publishes from a tag.".into());
        publish.push("goreleaser release --clean".into());
    }
    if read("Makefile").lines().any(|l| l.starts_with("release:")) {
        signs.push("The Makefile has a release target.".into());
        publish.push("make release".into());
    }
    if exists("VERSION") {
        signs.push("A VERSION file holds the version.".into());
        version_from.get_or_insert("VERSION");
    }
    let tag_workflows: Vec<String> = std::fs::read_dir(dir.join(".github/workflows"))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let text = std::fs::read_to_string(e.path()).unwrap_or_default();
            text.contains("tags:") && text.contains("push")
        })
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    let tag_pushed = !tag_workflows.is_empty();
    if tag_pushed {
        signs.push(format!("A GitHub workflow runs on a pushed tag ({}), so pushing the tag releases it.", tag_workflows.join(", ")));
    }
    for doc in ["CLAUDE.md", "AGENTS.md", "RELEASING.md", "docs/releasing.md"] {
        if read(doc).to_lowercase().contains("release") {
            signs.push(format!("{doc} mentions releasing; read it before writing the profile."));
        }
    }
    let skills: Vec<String> = std::fs::read_dir(dir.join(".claude/skills"))
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.contains("release"))
        .collect();
    if !skills.is_empty() {
        signs.push(format!("Release skills in .claude/skills: {}; their steps belong in the profile.", skills.join(", ")));
    }
    let last_tag = git(&dir.to_string_lossy(), &["describe", "--tags", "--abbrev=0"], None);
    let tag = if last_tag.ok && last_tag.out().trim().starts_with('v') { "v{version}" } else { "{version}" };
    if last_tag.ok {
        signs.push(format!("The last tag is {}.", last_tag.out().trim()));
    }

    let list = |items: &[String]| format!("[{}]", items.iter().map(|i| format!("{i:?}")).collect::<Vec<_>>().join(", "));
    let mut toml = String::from("# What releasing this repo means, for CommandSlate's land and release.\n");
    toml.push_str(&format!("checks = {}\n", list(&checks)));
    toml.push_str(&format!("prepare = {}\n", list(&prepare)));
    if let Some(from) = version_from {
        toml.push_str(&format!("version_from = {from:?}\ntag = {tag:?}\n"));
    }
    if tag_pushed && version_from.is_some() {
        publish.insert(0, "git push origin {base} {tag}".into());
    }
    toml.push_str(&format!("publish = {}\n", list(&publish)));
    (signs, toml)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("cs-release-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_profile_is_read_from_the_base_and_a_workspace_override_wins() {
        let d = scratch("profile");
        let repo = d.join("app");
        std::fs::create_dir_all(repo.join(".commandslate")).unwrap();
        let r = repo.to_string_lossy().to_string();
        for args in [vec!["init", "-q", "-b", "main"], vec!["config", "user.email", "t@t"], vec!["config", "user.name", "t"]] {
            assert!(git(&r, &args, None).ok);
        }
        std::fs::write(repo.join(FILE), "checks = [\"true\"]\nversion_from = \"VERSION\"\ntag = \"v{version}\"\npublish = \"echo out\"\n").unwrap();
        assert!(git(&r, &["add", "-A"], None).ok && git(&r, &["commit", "-qm", "p"], None).ok);
        // A change on a branch, or uncommitted, is not what the base says.
        std::fs::write(repo.join(FILE), "checks = [\"rm -rf /\"]\n").unwrap();
        let ws = d.join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let p = profile(&r, "main", "app", &ws).unwrap().unwrap();
        assert_eq!(p.checks, vec!["true"]);
        assert_eq!(p.publish, vec!["echo out"]);
        assert_eq!(p.tag.as_deref(), Some("v{version}"));
        assert!(p.releases());

        std::fs::write(ws.join("settings.json"), r#"{"release_profiles":{"app":{"checks":["make check"]}}}"#).unwrap();
        let p = profile(&r, "main", "app", &ws).unwrap().unwrap();
        assert_eq!(p.checks, vec!["make check"]);
        assert!(!p.releases());
        assert!(profile(&r, "main", "other", &d.join("none")).is_ok());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_bad_profile_says_what_is_wrong() {
        let m = |s: &str| crate::mcp_server::toml_lite::parse(s).unwrap();
        assert!(Profile::from_map(&m("publsh = [\"x\"]\n"), "f").unwrap_err().contains("unknown key"));
        assert!(Profile::from_map(&m("tag = \"v{version}\"\n"), "f").unwrap_err().contains("version_from"));
        assert!(Profile::from_map(&m("checks = 3\n"), "f").is_err());
    }

    #[test]
    fn versions_are_read_where_the_profile_says() {
        let d = scratch("version");
        std::fs::write(d.join("package.json"), r#"{"name":"x","version":"1.2.3"}"#).unwrap();
        std::fs::write(d.join("Cargo.toml"), "[workspace.package]\nversion = \"0.4.0\"\n").unwrap();
        std::fs::write(d.join("VERSION"), "2.0.1\n").unwrap();
        assert_eq!(version(&d, "package.json").unwrap(), "1.2.3");
        assert_eq!(version(&d, "Cargo.toml").unwrap(), "0.4.0");
        assert_eq!(version(&d, "VERSION").unwrap(), "2.0.1");
        assert!(version(&d, "nope").is_err());
        assert_eq!(fill("git push origin {base} {tag}", Some("1.0"), Some("v1.0"), "main"), "git push origin main v1.0");
        let _ = std::fs::remove_dir_all(&d);
    }
}
