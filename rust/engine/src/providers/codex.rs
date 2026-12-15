//! Codex. It cannot list its models headless, so this list is the only
//! source. Efforts are its `model_reasoning_effort` values.

use super::{Model, Provider, Steer, Turns};

pub const CODEX: Provider = Provider {
    id: "codex",
    name: "OpenAI Codex",
    binary: "codex",
    steer: Steer::Native,
    turns: Turns::PerTurn,
    models: &[
        // Checked 2026-12-16 against the Codex models docs. GPT-6.3 Astra
        // needs Codex CLI 0.177.1+, GPT-6.2 0.166.0+, GPT-6.1 Terra 0.159.0+.
        // GPT-5.6 Sol and Terra left the picker on 2026-12-02 (their threads
        // move to GPT-6.2 Sol and GPT-6.1 Terra from 2026-12-23), and
        // gpt-6-sol and gpt-5.6-luna are no longer listed. GPT-6.1 Terra and
        // GPT-6 Luna left Recommended for Additional on 2026-12-16. GPT-6 Luna
        // has no ultra effort, which this list cannot say per model.
        Model::main("gpt-6.3-astra", "GPT-6.3 Astra", "Most capable, for the hardest end-to-end work"),
        Model::main("gpt-6.2-sol", "GPT-6.2 Sol", "For everyday coding, writing and planning"),
        Model::more("gpt-6.1-terra", "GPT-6.1 Terra", "Fast and efficient, for everyday writing and visual work"),
        Model::more("gpt-6-luna", "GPT-6 Luna", "Most efficient, for focused high-volume tasks"),
        Model::more("gpt-6.2-astra", "GPT-6.2 Astra", "Earlier Astra, for complex coding and research"),
        Model::more("gpt-6-astra", "GPT-6 Astra", "Previous generation"),
        Model::more("gpt-6.1-sol", "GPT-6.1 Sol", "Earlier Sol, for long-running work"),
    ],
    efforts: &["low", "medium", "high", "xhigh", "max", "ultra"],
    everyday: Some("gpt-6.2-sol"),
    flagships: &["astra"],
    boost: Some("fast"),
};
