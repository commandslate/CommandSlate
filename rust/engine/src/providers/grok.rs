//! Grok. The list is fixed here; `grok models` says which of them an account
//! can run. Its none and minimal efforts are left
//! out, since a chat agent wants reasoning on.

use super::{Model, Provider, Steer, Turns};

pub const GROK: Provider = Provider {
    id: "grok",
    name: "xAI Grok",
    binary: "grok",
    steer: Steer::None { reason: "Grok can not take a message mid-reply yet, so it waits for the reply to end." },
    turns: Turns::PerTurn,
    models: &[
        // Checked 2027-01-01 against xAI's models docs. Grok 5 is a limited
        // beta under the id grok-5-beta, and has no xhigh effort, which this
        // list cannot say per model. grok-4.3 still has a 1M context.
        Model::main("grok-5-beta", "Grok 5 Beta", "The newest Grok, for accounts with beta access"),
        Model::main("grok-4.7", "Grok 4.7", "The newest Grok open to everyone"),
        Model::main("grok-4.6", "Grok 4.6", "Built for long-running agent work"),
        Model::plain("grok-4.5", "Grok 4.5", true),
        Model::more("grok-4.3", "Grok 4.3", "A 1M token context"),
    ],
    efforts: &["low", "medium", "high", "xhigh", "max"],
    // Not the beta, which most accounts can not run.
    everyday: Some("grok-4.7"),
    flagships: &[],
    boost: None,
};
