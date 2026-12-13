//! Read-only git commands answered in-process, byte for byte as the CLI
//! prints them. Not `sync`: each call runs on the bridge's Rust thread pool,
//! so the calling isolate never blocks on it.

use anyhow::Result;

/// What `git` would have printed and exited with.
pub struct ReadOutput {
    pub exit_code: i32,
    pub stdout: Vec<u8>,
    pub stderr: String,
}

/// One command's tally since start (or the last [reset_read_stats]).
pub struct ReadStat {
    pub command: String,
    /// Answered in-process.
    pub served: u32,
    /// An argument shape this layer leaves to git.
    pub unsupported: u32,
    /// Failed here, so git ran instead.
    pub failed: u32,
}

/// `git <args>` run in [dir], or None when it is not a read this layer
/// answers. An error also means: run git.
pub fn git_read(dir: String, args: Vec<String>) -> Result<Option<ReadOutput>> {
    let Some(command) = crate::read::command_of(&args) else {
        return Ok(None);
    };
    let outcome = crate::read::run(&dir, &args);
    crate::read::record(command, &outcome);
    Ok(outcome?.map(|o| ReadOutput { exit_code: o.code, stdout: o.stdout, stderr: o.stderr }))
}

pub fn read_stats() -> Vec<ReadStat> {
    let clamp = |n: u64| n.min(u32::MAX as u64) as u32;
    crate::read::snapshot()
        .into_iter()
        .map(|(command, c)| ReadStat { command, served: clamp(c.served), unsupported: clamp(c.unsupported), failed: clamp(c.failed) })
        .collect()
}

pub fn reset_read_stats() {
    crate::read::reset();
}
