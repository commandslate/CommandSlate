//! Slate, our own agent: the `slate` CLI, which runs any model behind an
//! OpenAI-compatible API and speaks Claude Code's stream-json. Its models are
//! its config's, so they are read from the CLI and not listed here.

use std::path::Path;
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use super::{Model, Provider, Steer, Turns};
use crate::sync::Locked;

pub const SLATE: Provider = Provider {
    id: "slate",
    name: "Slate",
    binary: "slate",
    steer: Steer::Join,
    turns: Turns::Stdin,
    models: &[],
    efforts: &[],
    everyday: None,
    flagships: &[],
    boost: None,
};

/// How long a list stands. A model installed meanwhile shows after it.
const KEEP: Duration = Duration::from_secs(30);
const TIMEOUT: Duration = Duration::from_secs(4);
/// How many are in the main list; a hosted API can have hundreds.
const MAIN: usize = 12;

/// The last list, and when it was read.
static READ: Mutex<Option<(Instant, &'static [Model])>> = Mutex::new(None);

/// Has the next ask read the list again: a model came or went.
pub(crate) fn forget() {
    *READ.locked() = None;
}

/// The models `slate models` lists; none while its server is not there.
pub(super) fn models() -> &'static [Model] {
    let mut read = READ.locked();
    if let Some((at, models)) = *read {
        if at.elapsed() < KEEP {
            return models;
        }
    }
    let ids = SLATE.resolve().map(|exe| list(&exe)).unwrap_or_default();
    let was = read.map_or(&[][..], |(_, models)| models);
    // Kept for good, as every other provider's are, so only a changed list takes memory.
    let same = was.iter().map(|m| m.id).eq(ids.iter().map(String::as_str));
    let models = if same { was } else { leak(ids) };
    *read = Some((Instant::now(), models));
    models
}

fn leak(ids: Vec<String>) -> &'static [Model] {
    let models = ids.into_iter().enumerate().map(|(i, id)| {
        let id: &'static str = id.leak();
        Model::plain(id, id, i < MAIN)
    });
    models.collect::<Vec<_>>().leak()
}

fn list(exe: &Path) -> Vec<String> {
    let mut command = Command::new(exe);
    command.arg("models");
    let out = crate::worktree_setup::run_bounded(command, Some(TIMEOUT));
    if out.exit_code != Some(0) {
        return Vec::new();
    }
    out.output.lines().find_map(|line| serde_json::from_str(line).ok()).unwrap_or_default()
}
