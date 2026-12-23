//! `slate-agent stats [session id]`: where a session's tokens went, read from
//! the transcript Claude Code keeps. No prices: they change, and a
//! subscription does not pay them.

use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::env;
use std::fmt::Write;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

#[derive(Default)]
struct Stats {
    seen: HashSet<String>,
    tool_of: HashMap<String, String>,
    fresh: u64,
    cache_write: u64,
    cache_read: u64,
    output: u64,
    first: u64,
    largest: u64,
    /// Calls and characters returned, by tool.
    tools: HashMap<String, (u64, u64)>,
}

impl Stats {
    /// One transcript. A line that does not read is skipped: the last one may be half written.
    fn read(&mut self, transcript: &str) {
        for line in transcript.lines() {
            let Ok(line) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            let message = &line["message"];
            match line["type"].as_str() {
                Some("assistant") => self.request(message),
                Some("user") => self.results(message),
                _ => {}
            }
        }
    }

    fn request(&mut self, message: &Value) {
        for block in blocks(message).filter(|b| b["type"] == "tool_use") {
            if let (Some(id), Some(name)) = (block["id"].as_str(), block["name"].as_str()) {
                self.tool_of.insert(id.into(), name.into());
            }
        }
        // A reply is written as a line per block, each with the whole reply's usage.
        // `<synthetic>` is Claude Code's own notice, not a request.
        let id = message["id"].as_str().unwrap_or_default();
        if message["model"] == "<synthetic>" || !self.seen.insert(id.into()) {
            return;
        }
        let count = |key: &str| message["usage"][key].as_u64().unwrap_or(0);
        let (fresh, write, read) = (count("input_tokens"), count("cache_creation_input_tokens"), count("cache_read_input_tokens"));
        let context = fresh + write + read;
        if self.first == 0 {
            self.first = context;
        }
        self.largest = self.largest.max(context);
        self.fresh += fresh;
        self.cache_write += write;
        self.cache_read += read;
        self.output += count("output_tokens");
    }

    fn results(&mut self, message: &Value) {
        for block in blocks(message).filter(|b| b["type"] == "tool_result") {
            let id = block["tool_use_id"].as_str().unwrap_or_default();
            let name = self.tool_of.get(id).map_or("unknown", String::as_str);
            let content = &block["content"];
            let chars = match content.as_str() {
                Some(text) => text.chars().count(),
                None => content.as_array().into_iter().flatten().filter_map(|part| part["text"].as_str()).map(|text| text.chars().count()).sum(),
            };
            let tool = self.tools.entry(name.into()).or_default();
            tool.0 += 1;
            tool.1 += chars as u64;
        }
    }

    fn report(&self) -> String {
        let mut out = String::new();
        for (name, value) in [
            ("Requests", self.seen.len() as u64),
            ("First request", self.first),
            ("Largest request", self.largest),
            ("Input, not cached", self.fresh),
            ("Input, cache write", self.cache_write),
            ("Input, cache read", self.cache_read),
            ("Output", self.output),
        ] {
            let _ = writeln!(out, "{name:<20}{:>14}", grouped(value));
        }
        let mut tools: Vec<_> = self.tools.iter().collect();
        tools.sort_by_key(|(name, (_, chars))| (std::cmp::Reverse(*chars), *name));
        if !tools.is_empty() {
            let _ = writeln!(out, "\n{:<40}{:>7}{:>14}", "Tool", "Calls", "Characters");
        }
        for (name, (calls, chars)) in tools {
            let _ = writeln!(out, "{name:<40}{calls:>7}{:>14}", grouped(*chars));
        }
        out
    }
}

fn blocks(message: &Value) -> impl Iterator<Item = &Value> {
    message["content"].as_array().into_iter().flatten()
}

fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
}

fn is_transcript(path: &Path) -> bool {
    path.extension().is_some_and(|e| e == "jsonl")
}

/// The transcript of [session], or of the newest session of this folder.
fn find(session: Option<&str>) -> Result<PathBuf, String> {
    let config =
        env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from).or_else(|| env::home_dir().map(|home| home.join(".claude"))).ok_or("no home folder")?;
    let projects = config.join("projects");
    if let Some(id) = session {
        let name = format!("{id}.jsonl");
        return entries(&projects)
            .flat_map(|project| entries(&project).collect::<Vec<_>>())
            .find(|path| path.file_name().is_some_and(|f| f == name.as_str()))
            .ok_or(format!("no session {id} in {}", projects.display()));
    }
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    // Claude Code names a project's folder by its path, all but letters and digits as `-`.
    let folder: String = cwd.to_string_lossy().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    entries(&projects.join(folder))
        .filter(|path| is_transcript(path))
        .max_by_key(|path| path.metadata().and_then(|m| m.modified()).unwrap_or(SystemTime::UNIX_EPOCH))
        .ok_or("no session in this folder yet: give a session id".into())
}

/// The report on [session], its sub-agents' requests in a table of their own.
pub fn run(session: Option<&str>) -> Result<String, String> {
    let path = find(session)?;
    let read = |path: &Path| fs::read_to_string(path).map_err(|e| format!("could not read {}: {e}", path.display()));
    let mut own = Stats::default();
    own.read(&read(&path)?);
    let mut agents = Stats::default();
    for file in entries(&path.with_extension("").join("subagents")).filter(|p| is_transcript(p)) {
        agents.read(&read(&file)?);
    }
    let id = path.file_stem().unwrap_or_default().to_string_lossy();
    let mut out = format!("Session {id}\n\n{}", own.report());
    if !agents.seen.is_empty() {
        let _ = write!(out, "\nSub-agents\n\n{}", agents.report());
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reply_in_several_lines_counts_once_and_results_go_to_their_tool() {
        let reply = |block: &str| {
            format!(
                r#"{{"type":"assistant","message":{{"id":"m1","model":"x","content":[{block}],"usage":{{"input_tokens":2,"cache_creation_input_tokens":1000,"cache_read_input_tokens":500,"output_tokens":7}}}}}}"#
            )
        };
        let transcript = [
            reply(r#"{"type":"text","text":"hi"}"#),
            reply(r#"{"type":"tool_use","id":"t1","name":"Bash"}"#),
            r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"12345"}]}}"#.into(),
            r#"{"type":"user","message":{"content":"plain words"}}"#.into(),
            r#"{"type":"assistant","mess"#.into(),
        ]
        .join("\n");
        let mut stats = Stats::default();
        stats.read(&transcript);
        assert_eq!((stats.seen.len(), stats.first, stats.output), (1, 1502, 7));
        assert_eq!(stats.tools["Bash"], (1, 5));
        assert!(stats.report().contains("1,502"));
    }
}
