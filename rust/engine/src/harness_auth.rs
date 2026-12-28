// Which harness CLIs are signed in, for Settings > Integrations, as
// `HarnessAuthService.loadAll` reads it:
// each CLI's own read-only status command, run with the login shell's PATH
// and its home pinned to the operator's real one. Signed in, not signed in
// and could-not-tell stay three states; an unknown is never signed out. A
// credential file is only checked for existence, never opened.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde_json::{json, Map, Value};

/// The sign-in probe's timeout.
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);

/// What Settings needs of a harness beyond the engine's [crate::providers::Provider].
pub struct Harness {
    pub id: &'static str,
    pub config_dir: &'static str,
    /// Claude has none, its accounts pin their own.
    pub home_env: Option<&'static str>,
    pub auth_files: &'static [&'static str],
    pub login_args: &'static [&'static str],
    pub status_args: &'static [&'static str],
}

/// Each harness's sign-in facts, in order.
pub const HARNESSES: [Harness; 5] = [
    Harness {
        id: "claude",
        config_dir: ".claude",
        home_env: None,
        auth_files: &["auth.json"],
        login_args: &["auth", "login"],
        status_args: &["auth", "status"],
    },
    Harness {
        id: "codex",
        config_dir: ".codex",
        home_env: Some("CODEX_HOME"),
        auth_files: &["auth.json", "cap_sid"],
        login_args: &["login"],
        status_args: &["login", "status"],
    },
    Harness {
        id: "grok",
        config_dir: ".grok",
        home_env: Some("GROK_HOME"),
        auth_files: &["auth.json", "mcp_credentials.json"],
        login_args: &["login", "--oauth"],
        status_args: &["models"],
    },
    // `agy models` says "Please sign in" while nobody is; its folder moves
    // by `--gemini-dir`, never a variable. No sign-in file
    // (`antigravity_home::SIGN_IN_FILES`): the token lives in the keyring.
    Harness {
        id: "antigravity",
        config_dir: crate::antigravity_home::CONFIG_DIR,
        home_env: None,
        auth_files: &crate::antigravity_home::SIGN_IN_FILES,
        login_args: &["acp", "--login"],
        status_args: &["models"],
    },
    // Muse Code keeps one sign-in under `~/.config/muse`, which no variable
    // moves. `muse usage` reads the account with no model turn.
    Harness {
        id: "muse",
        config_dir: ".config/muse",
        home_env: None,
        auth_files: &["auth.json"],
        login_args: &["login"],
        status_args: &["usage", "--json"],
    },
];

pub fn harness(id: &str) -> Option<&'static Harness> {
    HARNESSES.iter().find(|h| h.id == id)
}

/// `USERPROFILE` on Windows, `HOME` elsewhere.
pub fn user_home() -> Option<PathBuf> {
    let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
    std::env::var_os(var).filter(|h| !h.is_empty()).map(PathBuf::from)
}

impl Harness {
    /// The real config home every pane's is seeded from.
    pub fn home_path(&self) -> Option<PathBuf> {
        user_home().map(|h| h.join(self.config_dir))
    }

    /// The shell PATH, and the home pinned to the real one.
    pub fn environment(&self) -> Vec<(String, String)> {
        let mut env = vec![("PATH".to_string(), crate::worktree_setup::shell_path().to_string())];
        if let (Some(var), Some(home)) = (self.home_env, self.home_path()) {
            env.push((var.to_string(), home.to_string_lossy().into_owned()));
        }
        env
    }

    /// Its CLI's own sign-in as a line for a terminal's shell. [exe] is named
    /// in full: the engine also finds a CLI in its installer's folder, which
    /// may be on no PATH.
    pub fn sign_in_line(&self, exe: &Path) -> Option<String> {
        if self.login_args.is_empty() {
            return None;
        }
        let exe = crate::cli_host::quote(&exe.to_string_lossy());
        Some(std::iter::once(exe.as_str()).chain(self.login_args.iter().copied()).collect::<Vec<_>>().join(" "))
    }

    fn credential_file_present(&self) -> bool {
        self.home_path().is_some_and(|home| self.auth_files.iter().any(|n| home.join(n).exists()))
    }
}

/// A JSON `loggedIn` wins, then the not-signed-in
/// markers whatever the exit code, then a clean exit.
pub fn classify(exit_code: Option<i32>, output: &str) -> &'static str {
    let trimmed = output.trim();
    if trimmed.starts_with('{') {
        if let Some(logged_in) = serde_json::from_str::<Value>(trimmed).ok().and_then(|v| v.get("loggedIn")?.as_bool()) {
            return if logged_in { "signedIn" } else { "notSignedIn" };
        }
    }
    let lower = output.to_lowercase();
    let marker = ["not signed in", "not logged in", "please login", "please run login", "sign in"];
    if marker.iter().any(|m| lower.contains(m)) {
        return "notSignedIn";
    }
    if exit_code == Some(0) {
        "signedIn"
    } else {
        "unknown"
    }
}

/// An npm CLI is `#!/usr/bin/env node`, and 127 is the
/// shell's "command not found".
pub fn node_missing(exit_code: Option<i32>, output: &str) -> bool {
    if exit_code == Some(127) {
        return true;
    }
    static MARKER: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    MARKER
        .get_or_init(|| {
            regex::Regex::new(r"(?i)env:\s*'?node'?:\s*No such file or directory|'node' is not recognized as an internal or external command")
                .unwrap()
        })
        .is_match(output)
}

/// One harness's row.
fn row(h: &Harness, exe: Option<&Path>) -> Value {
    let provider = crate::providers::get(h.id);
    let mut out = Map::new();
    out.insert("providerId".into(), h.id.into());
    out.insert("displayName".into(), provider.map(|p| p.name).unwrap_or(h.id).into());
    out.insert("binary".into(), provider.map(|p| p.binary).unwrap_or(h.id).into());
    out.insert("installed".into(), exe.is_some().into());
    let (state, reason) = match exe {
        None => ("unknown", Some("notInstalled")),
        Some(_) if h.status_args.is_empty() => ("unknown", Some("noProbe")),
        Some(exe) => {
            let mut command = Command::new(exe);
            command.args(h.status_args).envs(h.environment());
            let run = crate::worktree_setup::run_bounded(command, Some(PROBE_TIMEOUT));
            let exit = if run.timed_out { Some(-1) } else { run.exit_code };
            if node_missing(exit, &run.output) {
                ("unknown", Some("nodeMissing"))
            } else {
                match classify(exit, &run.output) {
                    "unknown" => ("unknown", Some("probeInconclusive")),
                    known => (known, None),
                }
            }
        }
    };
    out.insert("state".into(), state.into());
    if let Some(reason) = reason {
        out.insert("unknownReason".into(), reason.into());
    }
    if let Some(var) = h.home_env {
        out.insert("homeEnvVar".into(), var.into());
    }
    if let Some(home) = h.home_path() {
        out.insert("homePath".into(), home.to_string_lossy().into_owned().into());
    }
    out.insert("credentialFilePresent".into(), h.credential_file_present().into());
    out.insert("canSignIn".into(), (exe.is_some() && !h.login_args.is_empty()).into());
    // Such a harness signs in per account from the
    // switcher, so Settings offers no sign-in that would replace the system one.
    out.insert("accountsWired".into(), (h.id == "claude" || h.home_env.is_some()).into());
    Value::Object(out)
}

/// The `harnessAuth` reply: every harness probed at once.
pub fn reply() -> Value {
    let rows: Vec<Value> = std::thread::scope(|scope| {
        let probes: Vec<_> = HARNESSES
            .iter()
            .map(|h| {
                scope.spawn(move || {
                    let exe = crate::providers::get(h.id).and_then(|p| p.resolve());
                    row(h, exe.as_deref())
                })
            })
            .collect();
        probes.into_iter().map(|p| p.join().unwrap_or(Value::Null)).collect()
    });
    json!({"type": "harnessAuth", "harnesses": rows})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_as_the_app_does() {
        assert_eq!(classify(Some(0), r#"{"loggedIn": false}"#), "notSignedIn");
        assert_eq!(classify(Some(1), r#"{"loggedIn": true}"#), "signedIn");
        assert_eq!(classify(Some(1), "Not logged in. Run codex login."), "notSignedIn");
        assert_eq!(classify(Some(0), "Logged in using ChatGPT"), "signedIn");
        assert_eq!(classify(Some(2), "boom"), "unknown");
        assert!(node_missing(Some(1), "env: node: No such file or directory"));
        assert!(node_missing(Some(127), ""));
    }

    #[cfg(unix)]
    #[test]
    fn a_sign_in_line_names_the_cli_in_full() {
        let codex = harness("codex").unwrap();
        assert_eq!(codex.sign_in_line(Path::new("/Users/me/.npm-global/bin/codex")).unwrap(), "/Users/me/.npm-global/bin/codex login");
        assert_eq!(codex.sign_in_line(Path::new("/Users/my name/bin/codex")).unwrap(), "'/Users/my name/bin/codex' login");
    }
}
