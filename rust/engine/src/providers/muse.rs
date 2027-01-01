//! Meta's Muse Code (`muse`). A chat turn is a `muse acp` process of its own,
//! driven as an added ACP agent's is (`antigravity_chat`, with `Plan.added`):
//! its permission requests are answered here, and its sign-in is the CLI's
//! own, in the operator's `~/.config/muse`.
//!
//! Read from `muse` 1.5.5 on 2026-12-28. `session/new` offers the models as
//! the `model` config option and the approval modes as `mode`; it offers no
//! reasoning level, which is the host setting `reasoning_effort` (`-c`),
//! fixed for the process. The list below is what that answer held; a turn
//! asks again ([offers]) so a model Meta has since dropped is not sent.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::added::Offers;
use super::{Model, Provider, Steer, Turns};
use crate::sync::Locked;

pub const MUSE: Provider = Provider {
    id: "muse",
    name: "Meta Muse Code",
    binary: "muse",
    steer: Steer::None { reason: "Muse Code can not take a message mid-reply yet, so it waits for the reply to end." },
    turns: Turns::PerTurn,
    models: &[
        Model::main("muse-wonder-1.0", "Muse Wonder 1.0", "Muse Code's default"),
        // On the Power and Maximum Usage plans only, so not in every answer.
        Model::more("muse-wonder-full-1.0", "Muse Wonder Full 1.0", "Needs a Power or Maximum Usage plan"),
        Model::main("muse-ember-1.1", "Muse Ember 1.1", "The newer Ember"),
        Model::plain("muse-ember-1.0", "Muse Ember 1.0", false),
        Model::main("muse-spark-1.3", "Muse Spark 1.3", "The newer Spark"),
        Model::plain("muse-spark-1.2", "Muse Spark 1.2", false),
    ],
    // `reasoning_effort`'s served tiers (`muse model-profile`), lowest first.
    efforts: &["minimal", "low", "medium", "high", "xhigh", "max"],
    everyday: Some("muse-wonder-1.0"),
    flagships: &[],
    boost: None,
};

/// The arguments that start it as an ACP agent on stdio.
pub const ACP_ARGS: [&str; 1] = ["acp"];

/// [ACP_ARGS] for one turn. The reasoning level is a host setting, a JSON
/// string. On full access the shell runs unsandboxed, as the other agents'
/// does; a thread that asks before tools keeps Muse Code's own sandbox.
pub fn turn_args(effort: Option<&str>, asks: bool) -> Vec<String> {
    let mut args: Vec<String> = ACP_ARGS.iter().map(|a| a.to_string()).collect();
    if let Some(effort) = effort.filter(|e| MUSE.efforts.contains(e)) {
        args.extend(["-c".to_string(), format!("reasoning_effort=\"{effort}\"")]);
    }
    if !asks {
        args.push("--disable-sandbox".to_string());
    }
    args
}

/// The program a turn starts. On Windows `muse` is a `.cmd` that hands on to
/// PowerShell, which drops the quotes a `-c` value needs, so the binary it
/// would run (`.muse-version` names it) is started itself.
pub fn runner(resolved: &Path) -> std::path::PathBuf {
    let direct = || {
        let dir = resolved.parent()?;
        let version = std::fs::read_to_string(dir.join(".muse-version")).ok()?;
        Some(dir.join(format!("muse-bin-{}.exe", version.trim()))).filter(|exe| exe.is_file())
    };
    let launcher = resolved.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd"));
    launcher.then(direct).flatten().unwrap_or_else(|| resolved.to_path_buf())
}

/// How long an answer stands, and how soon a failed ask is tried again: a
/// signed-out or missing CLI answers nothing, and each ask is a process.
const KEEP: Duration = Duration::from_secs(60 * 60);
const RETRY: Duration = Duration::from_secs(5 * 60);

static ASKED: Mutex<Option<(Instant, Option<Offers>)>> = Mutex::new(None);

/// What `muse acp` says it offers, asked once and kept; None while it does
/// not answer. [ask] runs the CLI in [folder]. Blocks while it asks.
pub fn offers(executable: &str, folder: &Path, ask: impl FnOnce(&str, &[String], &str) -> Result<Offers, String>) -> Option<Offers> {
    let mut asked = ASKED.locked();
    if let Some((at, kept)) = asked.as_ref() {
        let fresh = if kept.is_some() { KEEP } else { RETRY };
        if at.elapsed() < fresh {
            return kept.clone();
        }
    }
    let args: Vec<String> = ACP_ARGS.iter().map(|a| a.to_string()).collect();
    let found = std::fs::create_dir_all(folder).ok().and_then(|()| ask(executable, &args, &folder.to_string_lossy()).ok());
    *asked = Some((Instant::now(), found.clone()));
    found
}

/// The pick to send: [picked] when the CLI lists it, or lists nothing to
/// check against.
pub fn offered(picked: Option<String>, listed: &[String]) -> Option<String> {
    picked.filter(|p| listed.is_empty() || listed.iter().any(|l| l == p))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pick_the_cli_does_not_list_is_not_sent() {
        let listed = vec!["muse-spark-1.2".to_string()];
        assert_eq!(offered(Some("muse-spark-1.2".into()), &listed), Some("muse-spark-1.2".into()));
        assert!(MUSE.models.iter().any(|m| Some(m.id) == MUSE.everyday));
        assert_eq!(offered(Some("muse-spark-9".into()), &listed), None);
        assert_eq!(offered(Some("muse-spark-9".into()), &[]), Some("muse-spark-9".into()));
        assert_eq!(offered(None, &listed), None);
    }

    #[test]
    fn a_turn_sets_a_known_level_and_keeps_the_sandbox_only_where_the_thread_asks() {
        assert_eq!(turn_args(Some("high"), true), ["acp", "-c", "reasoning_effort=\"high\""]);
        assert_eq!(turn_args(None, false), ["acp", "--disable-sandbox"]);
        assert_eq!(turn_args(Some("\"; rm"), true), ["acp"]);
    }
}
