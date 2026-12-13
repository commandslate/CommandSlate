// A forked command's agent, read from its own transcript. A slash command
// Claude Code runs in a fork (`/code-review`) is announced by one
// `task_started` line, then the CLI says nothing until the command is over
// and hands every line of it over at once. The agent's transcript is written
// as it works (`<config home>/projects/<project>/<session>/subagents/
// agent-<task>.jsonl`), so a read takes from it what the CLI has not said
// yet: what the agent is doing, its own chat and the tokens it has used.
//
// A transcript grows to megabytes and a watched chat is read every poll, so
// the file is read in [refresh], which holds no chat's lock and reads a
// growing file only every so often, and a chat's read takes what was last
// read from memory ([apply]).

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::sub_agents::Forked;
use crate::workflow_runs::{fold_facts, transcript_detail, Facts};

/// The newest messages of a transcript a read sends as the agent's chat.
const FEED_KEPT: usize = 450;

/// How long a transcript not found yet is left before it is looked for again.
const LOOK_AGAIN: Duration = Duration::from_secs(2);

/// The least time between two reads of a transcript still being written.
const READ_AGAIN: Duration = Duration::from_secs(2);

/// How many times as long as a read took a growing transcript is left
/// alone after it, so a long one costs a small share of a core however
/// long it gets.
const REST_PER_READ: u32 = 10;

/// Transcripts whose place or reading is kept before all are dropped.
const KEPT: usize = 256;

/// What a transcript said when it was last read.
struct Reading {
    /// The file's length then.
    len: u64,
    /// No sooner than this is a still growing file read again.
    again: Instant,
    /// Read after its agent had ended and found unchanged since: final.
    settled: bool,
    facts: Facts,
    /// Its chat, the newest [FEED_KEPT] messages, and how many tools it
    /// called; None when it was read with the CLI's own lines already in.
    chat: Option<(Value, usize)>,
}

/// Each fork's [Reading], by its session and task.
static READINGS: Mutex<Option<HashMap<String, Reading>>> = Mutex::new(None);

fn key(fork: &Forked) -> String {
    format!("{}/{}", fork.session, fork.task)
}

/// Reads the transcript of each of [forked] that has moved since it was
/// last read, for [apply] to take from. [homes] lists the config homes a
/// transcript may be under, asked only when one has to be looked for. This
/// reads files: call it with no chat's lock held.
pub fn refresh(forked: &[Forked], homes: &dyn Fn() -> Vec<PathBuf>) {
    for fork in forked {
        let key = key(fork);
        let had = {
            let held = READINGS.lock().unwrap_or_else(|e| e.into_inner());
            held.as_ref().and_then(|m| m.get(&key)).map(|r| (r.len, r.again, r.settled, r.chat.is_some()))
        };
        if had.is_some_and(|(_, _, settled, _)| settled) {
            continue;
        }
        let Some(path) = transcript(&fork.session, &fork.task, fork.running, homes) else { continue };
        let Some(len) = fs::metadata(&path).ok().map(|m| m.len()) else { continue };
        if let Some((seen, again, _, chat)) = had {
            // Unchanged, and nothing more is wanted of it than was read.
            if seen == len && (chat || !fork.silent) {
                if !fork.running {
                    settle(&key);
                }
                continue;
            }
            if Instant::now() < again {
                continue;
            }
        }
        let began = Instant::now();
        let Ok(text) = fs::read_to_string(&path) else { continue };
        let facts = fold_facts(&text);
        // Its lines came over the wire: the chat folded from them stands.
        let chat = fork.silent.then(|| chat(&text, &fork.task)).flatten();
        let rest = (began.elapsed() * REST_PER_READ).max(READ_AGAIN);
        let reading = Reading { len: text.len() as u64, again: Instant::now() + rest, settled: false, facts, chat };
        let mut held = READINGS.lock().unwrap_or_else(|e| e.into_inner());
        let map = held.get_or_insert_with(HashMap::new);
        if map.len() >= KEPT {
            map.clear();
        }
        map.insert(key, reading);
    }
}

fn settle(key: &str) {
    let mut held = READINGS.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(reading) = held.as_mut().and_then(|m| m.get_mut(key)) {
        reading.settled = true;
    }
}

/// Adds to each of [agents] that is one of [forked] what its transcript
/// said when [refresh] last read it: its tokens and model, and, until the
/// CLI has handed its lines over, what it is doing and its chat so far.
/// The output tokens of those started in the turn still open, which the
/// turn's own count never saw. Reads no file.
pub fn apply(agents: &mut [Value], forked: &[Forked]) -> i64 {
    let held = READINGS.lock().unwrap_or_else(|e| e.into_inner());
    let Some(readings) = held.as_ref() else { return 0 };
    let mut output = 0;
    for fork in forked {
        let Some(reading) = readings.get(&key(fork)) else { continue };
        let facts = &reading.facts;
        if fork.in_turn {
            output += facts.output;
        }
        let Some(agent) = agents.iter_mut().filter_map(Value::as_object_mut).find(|a| a.get("id").and_then(Value::as_str) == Some(fork.id.as_str()))
        else {
            continue;
        };
        if facts.tokens > 0 {
            agent.insert("tokens".into(), json!(facts.tokens));
        }
        if let Some(model) = facts.model.as_ref().filter(|_| !agent.contains_key("model")) {
            agent.insert("model".into(), json!(model));
        }
        let silent = agent.get("feed").and_then(Value::as_array).is_none_or(Vec::is_empty);
        let Some((feed, tools)) = reading.chat.as_ref().filter(|_| silent) else { continue };
        agent.insert("feed".into(), feed.clone());
        agent.insert("toolCalls".into(), json!(tools));
        if let Some(doing) = &facts.activity {
            agent.insert("lastActivity".into(), json!(doing));
        }
        if let Some(at) = facts.last_at {
            agent.insert("lastOutputAt".into(), json!(at));
            agent.insert("lastEventAt".into(), json!(at));
        }
    }
    output
}

/// Whether [name] is safe as one segment of a path.
fn segment(name: &str) -> bool {
    !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Where a transcript is, or when it was last looked for in vain (None:
/// never again, as its agent had ended).
type Place = Result<PathBuf, Option<Instant>>;

/// Each task's [Place].
static PLACES: Mutex<Option<HashMap<String, Place>>> = Mutex::new(None);

/// The transcript of [task] in [session], under whichever project of
/// whichever home holds it. One not written yet is looked for again while
/// its agent is [running]; an ended agent's is looked for once.
fn transcript(session: &str, task: &str, running: bool, homes: &dyn Fn() -> Vec<PathBuf>) -> Option<PathBuf> {
    if !segment(session) || !segment(task) {
        return None;
    }
    {
        let held = PLACES.lock().unwrap_or_else(|e| e.into_inner());
        match held.as_ref().and_then(|m| m.get(task)) {
            Some(Ok(path)) => return Some(path.clone()),
            Some(Err(None)) => return None,
            Some(Err(Some(looked))) if running && looked.elapsed() < LOOK_AGAIN => return None,
            _ => {}
        }
    }
    let found = homes().iter().find_map(|home| find(home, session, task));
    let mut held = PLACES.lock().unwrap_or_else(|e| e.into_inner());
    let map = held.get_or_insert_with(HashMap::new);
    if map.len() >= KEPT {
        map.clear();
    }
    let kept = found.clone().ok_or_else(|| running.then(Instant::now));
    map.insert(task.to_string(), kept);
    found
}

fn find(home: &Path, session: &str, task: &str) -> Option<PathBuf> {
    let file = Path::new(session).join("subagents").join(format!("agent-{task}.jsonl"));
    fs::read_dir(home.join("projects")).into_iter().flatten().flatten().map(|project| project.path().join(&file)).find(|path| path.is_file())
}

/// A transcript's [text] as chat messages, the newest [FEED_KEPT], and how
/// many tools it called.
fn chat(text: &str, task: &str) -> Option<(Value, usize)> {
    let mut detail = transcript_detail(text, task)?;
    let mut feed = detail.get_mut("feed").map(Value::take)?;
    let messages = feed.as_array_mut()?;
    let tools = messages.iter().filter(|m| m.get("kind").and_then(Value::as_str) == Some("tool")).count();
    if messages.len() > FEED_KEPT {
        messages.drain(..messages.len() - FEED_KEPT);
    }
    Some((feed, tools))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_that_is_not_one_path_segment_is_never_looked_for() {
        let homes = || -> Vec<PathBuf> { panic!("looked") };
        let fork = |session: &str, task: &str| Forked {
            id: format!("forked-task-{task}"),
            session: session.into(),
            task: task.into(),
            running: true,
            silent: true,
            in_turn: true,
        };
        refresh(&[fork("../elsewhere", "x"), fork("s1", "../../x"), fork("s1", "a/b")], &homes);
    }
}
