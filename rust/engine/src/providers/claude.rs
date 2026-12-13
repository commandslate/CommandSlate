//! Claude Code. Its model ids are aliases the CLI resolves to the newest
//! model of each line, so a new Claude model needs no change here.

use super::{Model, Provider, Steer, Turns};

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
