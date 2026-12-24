//! Claude Code. Its model ids are aliases the CLI resolves to the newest
//! model of each line, so a new Claude model needs no change here. The CLI
//! also says which version each line is on, for the picker to show.

use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;

use super::{Model, Provider, Steer, Turns};
use crate::sync::Locked;

pub const CLAUDE: Provider = Provider {
    id: "claude",
    name: "Claude Code",
    binary: "claude",
    steer: Steer::Join,
    turns: Turns::Stdin,
    models: &[
        Model::main("fable", "Fable", "For your toughest challenges"),
        Model::main("opus", "Opus", "For complex work and everyday tasks"),
        Model::main("sonnet", "Sonnet", "Most efficient for simpler tasks"),
        Model::main("haiku", "Haiku", "Fastest for quick answers"),
        // Checked 2026-12-12 against the Claude Code model-config docs. Opus
        // 4.7+ and Sonnet 5+ have a native 1M context, so the [1m] aliases only
        // matter where a provider is still on an older model. opusplan[1m]
        // needs Claude Code 2.1.265+ to set via /model.
        Model::more("best", "Best", "Same as Opus"),
        Model::more("opusplan", "Opus Plan", "Opus to plan, Sonnet to build"),
        Model::more("opusplan[1m]", "Opus Plan 1M", "Opus Plan with a 1M context"),
        Model::more("opus[1m]", "Opus 1M", "1M context on providers with older Opus"),
        Model::more("sonnet[1m]", "Sonnet 1M", "1M context on providers with older Sonnet"),
    ],
    efforts: &["low", "medium", "high", "xhigh", "max"],
    everyday: Some("opus"),
    flagships: &["fable"],
    boost: Some("ultracode"),
};

/// How long the names stand; a CLI update shows after it.
const KEEP: Duration = Duration::from_secs(600);
const TIMEOUT: Duration = Duration::from_secs(4);

/// A model's id and its name with the version.
type Names = Vec<(&'static str, String)>;

/// The last names, and when they were read.
static READ: Mutex<Option<(Instant, Names)>> = Mutex::new(None);

/// The main models by id, named as [exe] names them ("Opus 5.6"). One it does
/// not name is left out, and all are when it does not answer.
pub(super) fn versioned_names(exe: &Path) -> Names {
    let mut read = READ.locked();
    if let Some((at, names)) = &*read {
        if at.elapsed() < KEEP {
            return names.clone();
        }
    }
    let names = parse_names(&ask(exe));
    *read = Some((Instant::now(), names.clone()));
    names
}

/// What the CLI answers to `initialize`, which starts no turn. The operator's
/// settings count, as they can pin a model, but their hooks do not run.
fn ask(exe: &Path) -> String {
    let mut command = Command::new(exe);
    command
        .args(["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"])
        .args(["--strict-mcp-config", "--no-session-persistence", "--setting-sources", "user"])
        .args(["--settings", r#"{"disableAllHooks":true}"#])
        .env("PATH", crate::worktree_setup::shell_path())
        .current_dir(std::env::temp_dir());
    crate::worktree_setup::run_bounded_with(command, &crate::threads::claude_initialize(0), Some(TIMEOUT)).output
}

fn parse_names(output: &str) -> Names {
    let answer = output.lines().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find(|v| v["type"] == "control_response");
    let listed = answer.as_ref().and_then(|v| v["response"]["response"]["models"].as_array());
    // The rest are older versions, which no alias here runs.
    let current: Vec<&str> = listed.into_iter().flatten().filter(|m| m["overflow"] != true).filter_map(|m| m["displayName"].as_str()).collect();
    let versioned = |line: &str| {
        let is_version = |rest: &str| rest.starts_with(|c: char| c.is_ascii_digit()) && !rest.contains(' ');
        current.iter().find(|name| name.strip_prefix(line).and_then(|rest| rest.strip_prefix(' ')).is_some_and(is_version))
    };
    CLAUDE.models.iter().filter(|m| m.primary).filter_map(|m| Some((m.id, versioned(m.name)?.to_string()))).collect()
}
