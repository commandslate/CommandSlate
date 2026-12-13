//! Grok. The list is a seed: the app's live `grok models` probe puts the
//! account's own list ahead of it. Its none and minimal efforts are left
//! out, since a chat agent wants reasoning on.

use super::{Model, Provider, Steer, Turns};

pub const GROK: Provider = Provider {
    id: "grok",
    name: "xAI Grok",
    binary: "grok",
    steer: Steer::None { reason: "Grok can not take a message mid-reply yet, so it waits for the reply to end." },
    turns: Turns::PerTurn,
    models: &[
        // Checked 2026-12-12 against xAI's models docs: Grok 4.7 is the
        // newest, and grok-4.3 is still offered with a 1M context.
        Model::main("grok-4.7", "Grok 4.7", "The newest Grok"),
        Model::main("grok-4.6", "Grok 4.6", "Built for long-running agent work"),
        Model::plain("grok-4.5", "Grok 4.5", true),
        Model::more("grok-4.3", "Grok 4.3", "A 1M token context"),
    ],
    efforts: &["low", "medium", "high", "xhigh", "max"],
    everyday: None,
    flagships: &[],
    boost: None,
};
