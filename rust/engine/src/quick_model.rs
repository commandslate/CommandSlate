//! One quick headless, tool-less call on the operator's own account: on the asked-for harness when it is
//! installed and has a quick model, else the first installed of Claude Code
//! and Codex. The prompt goes on stdin where the
//! harness reads it, since a diff can outgrow Windows' command line.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use regex::Regex;

use crate::chat::grok::parse_streaming_line;
use crate::chat::ChatEvent;
use crate::providers::{self, Provider};

const TIMEOUT: Duration = Duration::from_secs(30);

/// Who runs a quick call when the asked-for harness cannot.
const FALLBACKS: [&str; 2] = ["claude", "codex"];

/// The routing model with nothing picked: the harness's quick tier (Haiku, a
/// mini, a fast model), else for Claude and Codex the lightest model it
/// lists. None when the harness has no quick model.
pub fn quick_model(provider: &Provider) -> Option<&'static str> {
    if provider.id == "antigravity" {
        return Some(providers::antigravity::QUICK_MODEL);
    }
    let quick = Regex::new(r"(?i)haiku|mini|fast|flash").unwrap();
    if let Some(m) = provider.models().iter().find(|m| quick.is_match(m.id)) {
        return Some(m.id);
    }
    if provider.id == "slate" {
        return provider.models().first().map(|m| m.id);
    }
    if provider.id == "grok" {
        return None;
    }
    // The catalogue lists each harness's models most capable first.
    provider.models().iter().rev().find(|m| m.primary).or(provider.models().last()).map(|m| m.id)
}

/// The harness a quick call runs on, its CLI, its model and, when the
/// operator picked one, its reasoning level.
pub struct Pick {
    pub provider: &'static Provider,
    pub cli: PathBuf,
    pub model: Option<String>,
    pub effort: Option<String>,
    /// The variables that put the call on an account; none runs on the system login.
    pub env: Vec<(String, String)>,
}

impl Pick {
    /// This pick on the account [workspace] uses (its space's, else the
    /// default), so a quick call follows the switcher as its chats do.
    pub fn on_account(mut self, data_root: &Path, workspace: Option<&Path>) -> Pick {
        self.env = crate::harness_account_hub::space_environment(data_root, self.provider.id, workspace);
        self
    }
}

/// The quick model's pick: [asked] first, then the fallbacks. Grok needs a
/// model named, and so does Slate; the others fall back to their own.
pub fn pick(asked: Option<&str>) -> Option<Pick> {
    let order = asked.into_iter().chain(FALLBACKS);
    for id in order {
        let Some(provider) = providers::ALL.iter().copied().find(|p| p.id == id) else { continue };
        let Some(cli) = provider.resolve() else { continue };
        let model = quick_model(provider);
        if matches!(id, "grok" | "slate") && model.is_none() {
            continue;
        }
        return Some(Pick { provider, cli, model: model.map(String::from), effort: None, env: Vec::new() });
    }
    None
}

/// The operator's own pick for this writing when its harness is installed,
/// else the quick pick on [asked], so a removed CLI still gets an answer.
pub fn pick_for(chosen: Option<&crate::settings::WriterModel>, asked: Option<&str>) -> Option<Pick> {
    let own = chosen.and_then(|w| {
        // An agent the operator added has no one-shot mode to write in.
        let provider = providers::ALL.into_iter().find(|p| p.id == w.provider)?;
        let cli = provider.resolve()?;
        Some(Pick { provider, cli, model: Some(w.model.clone()), effort: w.effort.clone(), env: Vec::new() })
    });
    own.or_else(|| pick(asked))
}

fn args(pick: &Pick, prompt: &str, output: &Path) -> (Vec<String>, Option<String>) {
    let own = |list: &[&str]| list.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let model = pick.model.as_deref();
    let effort = pick.effort.as_deref();
    match pick.provider.id {
        // Read-only, no repo check, off disk, the last
        // message to a file, at low reasoning unless picked; the prompt from stdin.
        "codex" => {
            let mut a = own(&["exec", "--skip-git-repo-check", "--sandbox", "read-only", "--ephemeral"]);
            if let Some(model) = model {
                let effort = format!("model_reasoning_effort=\"{}\"", effort.unwrap_or("low"));
                a.extend(own(&["--model", model, "-c", &effort]));
            }
            a.extend(["--output-last-message".to_string(), output.to_string_lossy().into_owned(), "-".to_string()]);
            (a, Some(prompt.to_string()))
        }
        // One turn, its events as streaming JSON, nothing approved.
        "grok" => {
            let mut a = own(&["-p", prompt, "--output-format", "streaming-json", "--model", model.unwrap_or_default()]);
            if let Some(effort) = effort {
                a.extend(own(&["--reasoning-effort", effort]));
            }
            (a, None)
        }
        // One print-mode turn as plain text, on the quick model at low
        // thinking unless picked. Print mode denies a tool it would ask about, and nothing
        // here skips asking. `-p` goes last: it takes the next word as the prompt.
        "antigravity" => {
            let mut a = Vec::new();
            if let Some(model) = model {
                a.extend(own(&["--model", model]));
            }
            let effort = effort.unwrap_or(providers::antigravity::QUICK_EFFORT);
            a.extend(own(&["--effort", effort, "--output-format", "text", "-p", prompt]));
            (a, None)
        }
        // Claude's args, with the prompt on stdin.
        _ => {
            let mut a = own(&[
                "-p",
                "--output-format",
                "json",
                "--model",
                model.unwrap_or("haiku"),
                "--max-turns",
                "1",
                "--tools",
                "",
                "--strict-mcp-config",
                "--no-session-persistence",
            ]);
            if let Some(effort) = effort {
                a.extend(own(&["--effort", effort]));
            }
            (a, Some(prompt.to_string()))
        }
    }
}

/// The completed messages, else the streamed pieces.
fn grok_text(stdout: &str) -> Option<String> {
    let (mut whole, mut pieces) = (String::new(), String::new());
    for line in stdout.lines() {
        for event in parse_streaming_line(line, None) {
            match event {
                ChatEvent::AssistantMessage(text) => whole.push_str(&text),
                ChatEvent::AssistantTextDelta(text) => pieces.push_str(&text),
                _ => {}
            }
        }
    }
    let text = if whole.is_empty() { pieces } else { whole };
    (!text.trim().is_empty()).then_some(text)
}

/// [prompt] on [pick] in [cwd]; the reply, or None on a
/// failure or once the timeout passes. Blocks for as long as the call takes.
pub fn run(pick: &Pick, prompt: &str, cwd: &Path, tag: &str) -> Option<String> {
    let micros = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_micros()).unwrap_or(0);
    let output = std::env::temp_dir().join(format!("cs-{tag}-{micros}.txt"));
    let (argv, stdin_text) = args(pick, prompt, &output);
    let mut child = Command::new(&pick.cli)
        .args(&argv)
        .envs(pick.env.iter().map(|(k, v)| (k, v)))
        .current_dir(cwd)
        .stdin(if stdin_text.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    if let (Some(text), Some(mut stdin)) = (stdin_text, child.stdin.take()) {
        // The CLI may exit before it reads stdin; its output is the answer.
        std::thread::spawn(move || {
            let _ = stdin.write_all(text.as_bytes());
        });
    }
    let mut out = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        let _ = out.read_to_string(&mut text);
        text
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < TIMEOUT => std::thread::sleep(Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = std::fs::remove_file(&output);
                return None;
            }
        }
    }
    let stdout = reader.join().unwrap_or_default();
    match pick.provider.id {
        "codex" => {
            let text = std::fs::read_to_string(&output).ok();
            let _ = std::fs::remove_file(&output);
            text
        }
        "grok" => grok_text(&stdout),
        "antigravity" => Some(stdout.trim().to_string()).filter(|text| !text.is_empty()),
        _ => crate::thread_namer::claude_result(&stdout).ok(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_harness_has_a_quick_model_but_grok_needs_one_listed() {
        for provider in providers::ALL {
            let model = quick_model(provider);
            // Slate's are whatever its config has on this machine.
            if !matches!(provider.id, "grok" | "slate") {
                assert!(model.is_some(), "{} has no quick model", provider.id);
            }
            if let Some(id) = model {
                assert!(provider.models().iter().any(|m| m.id == id));
            }
        }
    }

    #[test]
    fn claude_and_codex_take_the_prompt_on_stdin() {
        let claude = providers::ALL.iter().copied().find(|p| p.id == "claude").unwrap();
        let pick = Pick { provider: claude, cli: PathBuf::from("claude"), model: Some("haiku".into()), effort: None, env: Vec::new() };
        let (argv, stdin) = args(&pick, "write it", Path::new("/tmp/out.txt"));
        assert_eq!(stdin.as_deref(), Some("write it"));
        assert!(!argv.iter().any(|a| a == "write it"));
        assert_eq!(argv[..2], ["-p".to_string(), "--output-format".to_string()]);
    }

    #[test]
    fn antigravity_runs_its_quick_model_as_plain_text() {
        let agy = providers::get("antigravity").unwrap();
        assert_eq!(quick_model(agy), Some("gemini-4-hydrogen"));
        let pick = Pick { provider: agy, cli: PathBuf::from("agy"), model: quick_model(agy).map(String::from), effort: None, env: Vec::new() };
        let (argv, stdin) = args(&pick, "name it", Path::new("/tmp/out.txt"));
        assert_eq!(stdin, None);
        assert_eq!(argv, ["--model", "gemini-4-hydrogen", "--effort", "low", "--output-format", "text", "-p", "name it"]);
    }
}
