//! A conversation, kept as JSON lines in `~/.slate/sessions/<id>.jsonl`: one
//! message a line, or `{"reset": [...]}` where a summary replaced them all.

use std::fs::{self, File, OpenOptions};
use std::hash::{BuildHasher, RandomState};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

pub struct Session {
    pub id: String,
    pub messages: Vec<Value>,
    file: Option<File>,
}

/// Random letters: `RandomState` seeds itself from the system.
pub fn random_hex() -> String {
    format!("{:016x}", RandomState::new().hash_one(std::process::id()))
}

fn new_id() -> String {
    let hex = random_hex() + &random_hex();
    format!("{}-{}-4{}-a{}-{}", &hex[..8], &hex[8..12], &hex[13..16], &hex[17..20], &hex[20..])
}

/// Makes [dir] for this user alone: conversations hold source and output.
pub fn private_dir(dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

impl Session {
    /// Opens [resume], or a new one. [home] is None for one nobody keeps.
    pub fn open(home: Option<&Path>, resume: Option<&str>) -> Result<Self, String> {
        let id = resume.map_or_else(new_id, String::from);
        let gone = || format!("No conversation found with session ID: {id}");
        if !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(gone());
        }
        let Some(home) = home else {
            return Ok(Self { id, messages: Vec::new(), file: None });
        };
        let path: PathBuf = home.join("sessions").join(format!("{id}.jsonl"));
        let text = match resume {
            Some(_) => fs::read(&path).map_err(|_| gone())?,
            None => Vec::new(),
        };
        private_dir(home).and_then(|()| private_dir(&home.join("sessions"))).map_err(|e| format!("Could not make {}: {e}", home.display()))?;
        let file = OpenOptions::new().create(true).append(true).open(&path).map_err(|e| format!("Could not open {}: {e}", path.display()))?;
        // A crash can cut the last line anywhere, inside a letter too.
        let mut session = Self { id, messages: read(&String::from_utf8_lossy(&text)), file: Some(file) };
        if text.last().is_some_and(|end| *end != b'\n')
            && let Some(file) = &mut session.file
        {
            // Else the next message joins the cut line, and is lost with it.
            file.write_all(b"\n").map_err(|e| format!("Could not write {}: {e}", path.display()))?;
        }
        session.close_calls();
        Ok(session)
    }

    fn write(&mut self, line: &Value) {
        if let Some(file) = &mut self.file
            && let Err(e) = file.write_all(format!("{line}\n").as_bytes())
        {
            eprintln!("slate: could not save the conversation: {e}");
        }
    }

    pub fn push(&mut self, message: Value) {
        self.write(&message);
        self.messages.push(message);
    }

    pub fn reset(&mut self, messages: Vec<Value>) {
        self.write(&json!({"reset": messages}));
        self.messages = messages;
    }

    /// Answers the calls a stop or a crash left open: an endpoint refuses a
    /// conversation with a call that has no result.
    pub fn close_calls(&mut self) {
        let Some(at) = self.messages.iter().rposition(|m| m["role"] != "tool") else {
            return;
        };
        let ids = self.messages[at]["tool_calls"].as_array().cloned();
        for call in ids.into_iter().flatten() {
            let id = call["id"].clone();
            if !self.messages[at..].iter().any(|m| m["tool_call_id"] == id) {
                self.push(json!({"role": "tool", "tool_call_id": id, "content": "No result: the turn ended first. It may have run in part."}));
            }
        }
    }
}

/// A line cut short by a crash is left out.
fn read(text: &str) -> Vec<Value> {
    let mut messages = Vec::new();
    for mut line in text.lines().filter_map(|l| serde_json::from_str::<Value>(l).ok()) {
        match line.get_mut("reset") {
            Some(Value::Array(all)) => messages = std::mem::take(all),
            _ => messages.push(line),
        }
    }
    messages
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resumes_after_a_summary_and_a_crash_and_closes_open_calls() {
        let home = std::env::temp_dir().join(format!("slate-session-{}", random_hex()));
        let mut session = Session::open(Some(&home), None).unwrap();
        session.push(json!({"role": "user", "content": "old"}));
        session.reset(vec![json!({"role": "user", "content": "summary"})]);
        session.push(json!({"role": "assistant", "tool_calls": [{"id": "a"}, {"id": "b"}]}));
        session.push(json!({"role": "tool", "tool_call_id": "a", "content": "done"}));
        let id = session.id.clone();
        drop(session);
        let file = home.join("sessions").join(format!("{id}.jsonl"));
        let cut = [&fs::read(&file).unwrap()[..], b"{\"role\":\"user\",\"content\":\"caf\xc3"].concat();
        fs::write(&file, cut).unwrap();

        // Twice: what the first adds after the cut line is there for the second.
        Session::open(Some(&home), Some(&id)).unwrap();
        let again = Session::open(Some(&home), Some(&id)).unwrap();
        assert_eq!(again.messages.len(), 4);
        assert_eq!(again.messages[0]["content"], "summary");
        assert_eq!(again.messages[3]["tool_call_id"], "b");
        assert!(Session::open(Some(&home), Some("../x")).is_err());
        assert!(Session::open(Some(&home), Some("none")).is_err());
        fs::remove_dir_all(home).unwrap();
    }
}
