//! Meta's Muse Code (`muse`). A chat turn is a `muse acp` process of its own,
//! driven as an added ACP agent's is (`antigravity_chat`, with `Plan.added`):
//! its permission requests are answered here, and its sign-in is the CLI's
//! own, in the operator's home.
//!
//! Meta documents the model ids and the reasoning levels, and not which
//! session options set them, so those are asked of the CLI itself ([offers])
//! the first time a turn needs them.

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
        // From Meta's Muse Code and Model API docs, read 2026-12-28.
        Model::main("muse-spark-1.2", "Muse Spark 1.2", "Muse Code's default"),
        Model::main("muse-spark-1.3", "Muse Spark 1.3", "The newest Muse Spark"),
        Model::plain("muse-spark-1.1", "Muse Spark 1.1", false),
    ],
    // `--reasoning-effort`'s values, lowest first. `none` is refused by
    // Meta's own models and `ultra` is made up by the CLI's terminal UI.
    efforts: &["minimal", "low", "medium", "high", "xhigh", "max"],
    everyday: Some("muse-spark-1.2"),
    flagships: &[],
    boost: None,
};

/// The arguments that start it as an ACP agent on stdio.
pub const ACP_ARGS: [&str; 1] = ["acp"];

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
        assert_eq!(offered(Some("muse-spark-9".into()), &listed), None);
        assert_eq!(offered(Some("muse-spark-9".into()), &[]), Some("muse-spark-9".into()));
        assert_eq!(offered(None, &listed), None);
    }
}
