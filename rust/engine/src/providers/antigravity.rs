//! Google Antigravity (`agy`). A chat turn is an `agy acp` process of its
//! own, as Grok's is a `grok -p` one. The models are `session/new`'s
//! `model` config option, read signed in on 2026-12-06 from `agy` 1.5.25:
//! nothing probes the account's own list, so this one is re-read by hand
//! when Google moves it (it dropped Gemini 3.8 Flash and the Claude 4.6
//! pair inside a week). `agy acp` takes no
//! `--model` or `--effort`: each is set on the session
//! (`session/set_config_option`, `model` and `thought_level`). A model that
//! does not offer a level (xhigh on Gemini 4 Carbon) answers it with an
//! error the turn carries on past.

use super::{Model, Provider, Steer, Turns};

pub const ANTIGRAVITY: Provider = Provider {
    id: "antigravity",
    name: "Google Antigravity",
    binary: "agy",
    steer: Steer::Join,
    turns: Turns::PerTurn,
    models: &[
        // Checked 2026-12-12 against the Antigravity models docs and `agy
        // models` from 1.5.30. Neon is the default for new conversations;
        // Hydrogen stays first as the one on every plan. Hydrogen and Neon
        // think up to xhigh, Carbon and the Claude pair to high.
        Model::main("gemini-4-hydrogen", "Gemini 4 Hydrogen", "Available on every plan, built for agent work"),
        Model::main("gemini-4-neon", "Gemini 4 Neon", "The default for new conversations on paid plans"),
        Model::plain("gemini-4-carbon", "Gemini 4 Carbon", true),
        Model::more("claude-opus-5-5", "Claude Opus 5.5", "Anthropic's, through Antigravity"),
        Model::more("claude-sonnet-5-5", "Claude Sonnet 5.5", "Anthropic's, through Antigravity"),
        Model::plain("gemini-pro-orchestrator-neon", "Orchestrator (Neon)", false),
        Model::plain("gemini-pro-orchestrator", "Orchestrator (Carbon)", false),
        Model::plain("gemini-pro-orchestrator-argon", "Orchestrator (Argon)", false),
    ],
    // `thought_level`'s values, lowest first.
    efforts: &["low", "medium", "high", "xhigh"],
    everyday: None,
    flagships: &[],
    boost: None,
};

/// The model and thinking level a quick call runs on.
pub const QUICK_MODEL: &str = "gemini-4-hydrogen";
pub const QUICK_EFFORT: &str = "low";
