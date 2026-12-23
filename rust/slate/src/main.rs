//! Starts the installed, unmodified `claude` with documented options that
//! make each request smaller. Sign-in, sessions and output are its own.

mod stats;

use std::env;
use std::ffi::{OsStr, OsString};
use std::path::PathBuf;
use std::process::{Command, ExitCode};

const SYSTEM: &str = include_str!("system.txt");

/// The tools whose descriptions are sent in full with each request, about
/// 5,000 tokens. The others are small or load on demand, so they stay.
/// Off with them: workflows ("ultracode") and self-paced `/loop`.
const HEAVY_TOOLS: &str = "Workflow,ScheduleWakeup,ReportFindings,ListAgents";

/// Set only when the environment does not have it already.
const ENV: [(&str, &str); 3] = [
    // The commit how-to and the git status snapshot.
    ("CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS", "1"),
    // Characters for the skills list.
    ("SLASH_COMMAND_TOOL_CHAR_BUDGET", "4000"),
    // Characters of a command's output, which every later request sends again.
    // Past it Claude gets a preview and the path of a file with all of it.
    ("BASH_MAX_OUTPUT_LENGTH", "10000"),
];

/// `claude`'s own commands: these take none of the options below.
/// shortcut: a fixed list, add a command here when `claude --help` gains one.
const COMMANDS: [&str; 23] = [
    "accept-program",
    "agents",
    "attach",
    "auth",
    "auto-mode",
    "doctor",
    "gateway",
    "import",
    "install",
    "kill",
    "logs",
    "mcp",
    "plugin",
    "plugins",
    "purge",
    "respawn",
    "rm",
    "setup-token",
    "stop",
    "ultrareview",
    "update",
    "upgrade",
    "remote-control",
];

/// The options to put before the caller's [args]: each one the caller did not
/// choose for themselves. `--name=value`, so a list never takes the next word.
fn lean(args: &[OsString], model_in_env: bool) -> Vec<String> {
    let words: Vec<&str> = args.iter().map_while(|a| (a != "--").then(|| a.to_str().unwrap_or(""))).collect();
    if words.first().is_some_and(|w| COMMANDS.contains(w)) {
        return Vec::new();
    }
    let given = |flags: &[&str]| words.iter().any(|w| flags.contains(&w.split('=').next().unwrap_or(w)));
    let mut out = Vec::new();
    if !given(&["--system-prompt", "--system-prompt-file", "--agent"]) {
        out.push(format!("--system-prompt={SYSTEM}"));
    }
    if !given(&["--tools", "--disallowedTools", "--disallowed-tools"]) {
        out.push(format!("--disallowedTools={HEAVY_TOOLS}"));
    }
    // A resumed conversation keeps the model it was on.
    if !model_in_env && !given(&["--model", "--agent", "--resume", "-r", "--continue", "-c"]) {
        out.push("--model=fable".into());
    }
    out
}

/// PATH, then the folders its installers use, which a process started from the Dock lacks.
fn find_claude() -> Option<PathBuf> {
    // shortcut: on Windows only claude.exe, add npm's claude.cmd when someone needs it.
    let name = if cfg!(windows) { "claude.exe" } else { "claude" };
    let mut dirs: Vec<PathBuf> = env::var_os("PATH").map(|p| env::split_paths(&p).collect()).unwrap_or_default();
    if let Some(home) = env::home_dir() {
        dirs.extend([".local/bin", ".claude/local", ".bun/bin", ".npm-global/bin"].map(|d| home.join(d)));
    }
    if cfg!(unix) {
        dirs.extend(["/opt/homebrew/bin", "/usr/local/bin"].map(PathBuf::from));
    }
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}

/// Becomes the command, so stdin, signals and the exit code are its own.
#[cfg(unix)]
fn run(mut command: Command) -> std::io::Result<ExitCode> {
    use std::os::unix::process::CommandExt;
    Err(command.exec())
}

#[cfg(not(unix))]
fn run(mut command: Command) -> std::io::Result<ExitCode> {
    std::process::exit(command.status()?.code().unwrap_or(1))
}

fn main() -> ExitCode {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    if args.first().is_some_and(|a| a == "stats") {
        return match stats::run(args.get(1).and_then(|a| a.to_str())) {
            Ok(report) => {
                print!("{report}");
                ExitCode::SUCCESS
            }
            Err(why) => {
                eprintln!("slate-agent: {why}");
                ExitCode::FAILURE
            }
        };
    }
    let Some(claude) = find_claude() else {
        eprintln!("slate-agent: Claude Code is not installed. See https://code.claude.com/docs/en/setup");
        return ExitCode::from(127);
    };
    let mut command = Command::new(&claude);
    command.args(lean(&args, env::var_os("ANTHROPIC_MODEL").is_some())).args(&args);
    command.envs(ENV.iter().filter(|(k, _)| env::var_os(k).is_none()).map(|(k, v)| (OsStr::new(k), OsStr::new(v))));
    run(command).unwrap_or_else(|e| {
        eprintln!("slate-agent: could not start {}: {e}", claude.display());
        ExitCode::from(126)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flags(args: &[&str]) -> Vec<String> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        lean(&args, false).iter().map(|a| a.split('=').next().unwrap().to_string()).collect()
    }

    #[test]
    fn adds_only_what_the_caller_did_not_choose() {
        let all = ["--system-prompt", "--disallowedTools", "--model"];
        assert_eq!(flags(&["-p", "fix it"]), all);
        assert_eq!(flags(&["--model=opus", "--tools", "Read"]), all[..1]);
        assert_eq!(flags(&["-p", "--resume", "id"]), all[..2], "a resume keeps its model");
        assert_eq!(flags(&["-p", "--", "--tools"]), all, "words after -- are the prompt");
        assert!(flags(&["auth", "status"]).is_empty(), "claude's own commands go through as they are");
    }
}
