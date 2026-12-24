//! What the model can do itself: Bash, Read, Edit and Write, named and shaped
//! as Claude Code's, so what draws those draws these.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read as _, Seek, SeekFrom, Write as _};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant, SystemTime};

use serde_json::{Value, json};

use crate::Stop;
use crate::session::{private_dir, random_hex};

/// Characters of a result the model gets: every later request sends them again.
const SHOWN: usize = 10_000;
const READ_LINES: usize = 2_000;
const READ_CHARS: usize = 30_000;
const FILE_MAX: u64 = 50_000_000;

/// When a file was last changed, and its size.
type Stamp = (Option<SystemTime>, u64);

pub struct Tools {
    pub cwd: PathBuf,
    /// The folders it may work in without asking.
    pub roots: Vec<PathBuf>,
    /// Where output too long to show is kept.
    pub output: PathBuf,
    /// The files it has seen, as they were then: it may overwrite those whole.
    seen: HashMap<PathBuf, Stamp>,
}

#[derive(Default)]
pub struct Done {
    pub text: String,
    pub failed: bool,
    /// The edit as Claude Code's `structuredPatch`.
    pub patch: Option<Value>,
}

impl Done {
    pub fn error(text: impl Into<String>) -> Self {
        Self { text: text.into(), failed: true, patch: None }
    }
}

pub fn definitions() -> Vec<Value> {
    let shell = if cfg!(windows) { "PowerShell" } else { "sh" };
    let tool = |name: &str, about: &str, properties: Value, required: Value| {
        json!({"type": "function", "function": {
            "name": name,
            "description": about,
            "parameters": {"type": "object", "properties": properties, "required": required},
        }})
    };
    let path = json!({"type": "string", "description": "Path of the file, absolute or from the working directory"});
    vec![
        tool(
            "Bash",
            &format!("Runs a command in {shell}, in the working directory each time."),
            json!({
                "command": {"type": "string"},
                "description": {"type": "string", "description": "What it does, in a few words"},
                "timeout": {"type": "integer", "description": "Milliseconds, 120000 by default, at most 600000"},
            }),
            json!(["command"]),
        ),
        tool(
            "Read",
            "Reads a text file, its lines numbered.",
            json!({
                "file_path": path,
                "offset": {"type": "integer", "description": "First line to read, from 1"},
                "limit": {"type": "integer", "description": "How many lines"},
            }),
            json!(["file_path"]),
        ),
        tool(
            "Edit",
            "Replaces old_string with new_string in a file. old_string must match the file exactly, without line numbers, and be there once unless replace_all is true.",
            json!({
                "file_path": path,
                "old_string": {"type": "string"},
                "new_string": {"type": "string"},
                "replace_all": {"type": "boolean"},
            }),
            json!(["file_path", "old_string", "new_string"]),
        ),
        tool(
            "Write",
            "Writes a whole file. Read one that is already there first.",
            json!({"file_path": path, "content": {"type": "string"}}),
            json!(["file_path", "content"]),
        ),
    ]
}

/// [path] with every link in it followed, though its end may not be there
/// yet. None when it cannot be told where it leads.
fn real(path: &Path) -> Option<PathBuf> {
    let (mut at, mut rest) = (path.to_path_buf(), Vec::new());
    let found = loop {
        match at.canonicalize() {
            Ok(found) => break found,
            Err(_) if at.is_symlink() => return None,
            Err(_) => {
                rest.push(at.file_name()?.to_os_string());
                at = at.parent()?.to_path_buf();
            }
        }
    };
    Some(rest.iter().rev().fold(found, |p, name| p.join(name)))
}

/// Text cut in its middle to [SHOWN] characters; the note says where all of it is.
pub fn cut(text: &str, note: &str) -> String {
    let count = text.chars().count();
    if count <= SHOWN {
        return text.into();
    }
    let head: String = text.chars().take(SHOWN / 2).collect();
    let tail: String = text.chars().skip(count - SHOWN / 2).collect();
    format!("{head}\n\n[... {} characters left out. {note}]\n\n{tail}", count - SHOWN)
}

/// Stops a command and everything it started.
fn kill(child: &mut std::process::Child) {
    #[cfg(unix)]
    let _ = Command::new("/bin/kill").args(["-KILL", "--", &format!("-{}", child.id())]).stderr(Stdio::null()).status();
    let _ = child.kill();
    let _ = child.wait();
}

/// Runs [command] with [input] on its stdin and all it prints in [file].
/// Its exit code, or why it was stopped.
pub fn shell(command: &str, cwd: &Path, input: &str, file: &Path, timeout: Duration, stop: &Stop) -> Result<i32, String> {
    let out = File::create(file).map_err(|e| e.to_string())?;
    let mut run = if cfg!(windows) {
        let mut run = Command::new("powershell");
        run.args(["-NoProfile", "-NonInteractive", "-Command", command]);
        run
    } else {
        let mut run = Command::new("/bin/sh");
        run.args(["-c", command]);
        run
    };
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut run, 0);
    let mut child = run
        .current_dir(cwd)
        .env_remove("SLATE_API_KEY")
        .stdin(Stdio::piped())
        .stdout(out.try_clone().map_err(|e| e.to_string())?)
        .stderr(out)
        .spawn()
        .map_err(|e| e.to_string())?;
    // Its own thread: a hook that does not read must not outlast its time.
    let (mut stdin, input) = (child.stdin.take().unwrap(), input.to_string());
    thread::spawn(move || stdin.write_all(input.as_bytes()));
    let started = Instant::now();
    let mut nap = Duration::from_millis(2);
    loop {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Ok(status.code().unwrap_or(-1));
        }
        let why = if stop.hit() {
            "The user stopped this command.".into()
        } else if started.elapsed() > timeout {
            format!("Stopped after {} seconds.", timeout.as_secs())
        } else if fs::metadata(file).is_ok_and(|m| m.len() > FILE_MAX) {
            "Stopped: it printed more than 50 MB.".into()
        } else {
            thread::sleep(nap);
            nap = (nap * 2).min(Duration::from_millis(50));
            continue;
        };
        kill(&mut child);
        return Err(why);
    }
}

/// The start and end of [file] as text, without reading a huge one whole.
fn ends_of(file: &Path) -> std::io::Result<String> {
    let mut open = File::open(file)?;
    let size = open.metadata()?.len();
    let part = 4 * SHOWN as u64;
    let mut bytes = Vec::new();
    if size <= 2 * part {
        open.read_to_end(&mut bytes)?;
    } else {
        (&mut open).take(part).read_to_end(&mut bytes)?;
        open.seek(SeekFrom::End(-(part as i64)))?;
        open.read_to_end(&mut bytes)?;
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// The one hunk between two versions of a file, with three lines around it.
fn patch(old: &str, new: &str) -> Option<Value> {
    let (old, new): (Vec<&str>, Vec<&str>) = (old.lines().collect(), new.lines().collect());
    let same = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
    let room = old.len().min(new.len()) - same;
    let tail = old.iter().rev().zip(new.iter().rev()).take(room).take_while(|(a, b)| a == b).count();
    let (from, after) = (same.saturating_sub(3), tail.min(3));
    let (old_end, new_end) = (old.len() - tail, new.len() - tail);
    // shortcut: one hunk, so far-apart replacements show the lines between them.
    if old_end - same + new_end - same > 2_000 {
        return None;
    }
    let mark = |sign: &str, lines: &[&str]| -> Vec<String> { lines.iter().map(|l| format!("{sign}{l}")).collect() };
    let lines =
        [mark(" ", &old[from..same]), mark("-", &old[same..old_end]), mark("+", &new[same..new_end]), mark(" ", &old[old_end..old_end + after])]
            .concat();
    Some(json!({"structuredPatch": [{
        "oldStart": from + 1,
        "oldLines": old_end + after - from,
        "newStart": from + 1,
        "newLines": new_end + after - from,
        "lines": lines,
    }]}))
}

impl Tools {
    pub fn new(cwd: PathBuf, others: &[PathBuf], output: PathBuf) -> Self {
        let roots = std::iter::once(&cwd).chain(others).filter_map(|r| r.canonicalize().ok()).collect();
        Self { cwd, roots, output, seen: HashMap::new() }
    }

    fn path(&self, input: &Value) -> Option<PathBuf> {
        let path = input["file_path"].as_str().filter(|p| !p.is_empty())?;
        Some(self.cwd.join(path))
    }

    /// Whether the file [input] names is in its folders, or is output it was
    /// pointed to. Git's own files are not: a hook there runs as a command.
    pub fn at_home(&self, input: &Value, writes: bool) -> bool {
        let Some(path) = self.path(input).and_then(|p| real(&p)) else {
            return false;
        };
        let git = path.components().any(|c| matches!(c, Component::Normal(n) if n.eq_ignore_ascii_case(".git")));
        let kept = self.output.canonicalize().is_ok_and(|o| path.starts_with(o));
        !(writes && git) && (self.roots.iter().any(|r| path.starts_with(r)) || (kept && !writes))
    }

    pub fn run(&mut self, name: &str, input: &Value, stop: &Stop) -> Done {
        if name == "Bash" {
            return self.bash(input, stop);
        }
        let Some(path) = self.path(input) else {
            return Done::error("file_path is missing.");
        };
        let done = match name {
            "Read" => self.read(&path, input),
            "Edit" => self.edit(&path, input),
            _ => self.write(&path, input),
        };
        done.unwrap_or_else(|why| Done::error(format!("{}: {why}", path.display())))
    }

    fn bash(&self, input: &Value, stop: &Stop) -> Done {
        let Some(command) = input["command"].as_str() else {
            return Done::error("command is missing.");
        };
        if let Err(e) = private_dir(&self.output) {
            return Done::error(format!("Could not make {}: {e}", self.output.display()));
        }
        let millis = input["timeout"].as_u64().unwrap_or(120_000).min(600_000);
        let file = self.output.join(format!("{}.txt", random_hex()));
        let ended = shell(command, &self.cwd, "", &file, Duration::from_millis(millis), stop);
        let size = fs::metadata(&file).map_or(0, |m| m.len());
        let said = ends_of(&file).unwrap_or_default();
        let note = format!("All of it, {size} bytes, is in {}", file.display());
        let mut text = cut(said.trim_end(), &note);
        if said.trim_end().chars().count() <= SHOWN {
            let _ = fs::remove_file(&file);
        }
        let failed = match ended {
            Ok(0) => false,
            Ok(code) => {
                text = format!("Exit code {code}\n{text}");
                true
            }
            Err(why) => {
                text = format!("{text}\n{why}");
                true
            }
        };
        if text.is_empty() {
            text = "(no output)".into();
        }
        Done { text, failed, patch: None }
    }

    fn stamp(path: &Path) -> Option<(PathBuf, Stamp)> {
        let about = fs::metadata(path).ok()?;
        Some((real(path)?, (about.modified().ok(), about.len())))
    }

    fn saw(&mut self, path: &Path) {
        self.seen.extend(Self::stamp(path));
    }

    fn load(path: &Path) -> Result<String, String> {
        let about = fs::metadata(path).map_err(|e| e.to_string())?;
        if !about.is_file() {
            return Err("it is not a file; list a folder with Bash".into());
        }
        if about.len() > FILE_MAX {
            return Err("it is over 50 MB; read a part of it with Bash".into());
        }
        String::from_utf8(fs::read(path).map_err(|e| e.to_string())?).map_err(|_| "it is not a text file".into())
    }

    fn read(&mut self, path: &Path, input: &Value) -> Result<Done, String> {
        // Before it loads, so a change made meanwhile counts as one.
        self.saw(path);
        let text = Self::load(path)?;
        let total = text.lines().count();
        let from = input["offset"].as_u64().unwrap_or(1).max(1) as usize - 1;
        // Small models fill in 0 for what they leave out.
        let limit = input["limit"].as_u64().filter(|l| *l > 0);
        let limit = limit.map_or(READ_LINES, |l| (l as usize).min(READ_LINES));
        let (mut out, mut at) = (String::new(), from);
        for line in text.lines().skip(from).take(limit) {
            let short: String = line.chars().take(2_000).collect();
            out.push_str(&format!("{}\t{short}\n", at + 1));
            at += 1;
            if out.len() > READ_CHARS {
                break;
            }
        }
        if at < total {
            out.push_str(&format!("[Lines {}-{at} of {total}. Read on with offset {}.]", from + 1, at + 1));
        } else if out.is_empty() {
            out = format!("[No lines there: the file has {total}.]");
        }
        Ok(Done { text: out, ..Done::default() })
    }

    fn edit(&mut self, path: &Path, input: &Value) -> Result<Done, String> {
        let text = Self::load(path)?;
        let words = |key: &str| input[key].as_str().map(String::from).ok_or(format!("{key} is missing"));
        let (mut old, mut new) = (words("old_string")?, words("new_string")?);
        if old.is_empty() {
            return Err("old_string is empty; use Write for a whole file".into());
        }
        if text.contains("\r\n") && !(old.contains('\n') && text.contains(&old)) {
            // The model writes \n; the file's own line ends stay.
            (old, new) = (old.replace("\r\n", "\n").replace('\n', "\r\n"), new.replace("\r\n", "\n").replace('\n', "\r\n"));
        }
        let found = text.matches(&old).count();
        if found == 0 {
            return Err("old_string is not in the file. Read the lines again and copy them exactly, without the line numbers".into());
        }
        if found > 1 && input["replace_all"] != true {
            return Err(format!("old_string is there {found} times. Add lines around it to name one, or set replace_all"));
        }
        if old == new {
            return Err("old_string and new_string are the same".into());
        }
        let changed = text.replace(&old, &new);
        fs::write(path, &changed).map_err(|e| e.to_string())?;
        self.saw(path);
        let times = if found > 1 { format!(" in {found} places") } else { String::new() };
        Ok(Done { text: format!("Edited {}{times}.", path.display()), failed: false, patch: patch(&text, &changed) })
    }

    fn write(&mut self, path: &Path, input: &Value) -> Result<Done, String> {
        let content = input["content"].as_str().ok_or("content is missing")?;
        let was = if path.exists() {
            let now = Self::stamp(path);
            match now.as_ref().and_then(|(real, _)| self.seen.get(real)) {
                None => return Err("it is already there. Read it first, or change it with Edit".into()),
                was if was != now.as_ref().map(|(_, stamp)| stamp) => {
                    return Err("it was changed after you read it. Read it again, then write".into());
                }
                _ => {}
            }
            Self::load(path)?
        } else {
            String::new()
        };
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        fs::write(path, content).map_err(|e| e.to_string())?;
        self.saw(path);
        Ok(Done { text: format!("Wrote {}.", path.display()), failed: false, patch: patch(&was, content) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn works_on_files_and_knows_its_own_folders() {
        let dir = std::env::temp_dir().join(format!("slate-tools-{}", random_hex()));
        let home = dir.join("home");
        fs::create_dir_all(home.join(".git")).unwrap();
        fs::write(dir.join("secret"), "x").unwrap();
        fs::write(home.join("a.txt"), "one\r\ntwo\r\none\r\n").unwrap();
        let mut tools = Tools::new(home.clone(), &[], dir.join("out"));
        let stop = Stop::default();

        let edit = |old: &str, new: &str| json!({"file_path": "a.txt", "old_string": old, "new_string": new});
        assert!(tools.run("Edit", &edit("one", "1"), &stop).failed, "there twice");
        let done = tools.run("Edit", &edit("one\ntwo", "1\n2"), &stop);
        assert!(!done.failed, "{}", done.text);
        assert_eq!(fs::read_to_string(home.join("a.txt")).unwrap(), "1\r\n2\r\none\r\n");
        assert!(!tools.run("Edit", &edit("2", "2\n3"), &stop).failed);
        assert_eq!(fs::read_to_string(home.join("a.txt")).unwrap(), "1\r\n2\r\n3\r\none\r\n");
        assert_eq!(done.patch.unwrap()["structuredPatch"][0]["lines"], json!(["-one", "-two", "+1", "+2", " one"]));

        fs::write(home.join("b.txt"), "keep").unwrap();
        let over = json!({"file_path": "b.txt", "content": "new"});
        assert!(tools.run("Write", &over, &stop).failed, "not read yet");
        tools.run("Read", &json!({"file_path": "b.txt"}), &stop);
        assert!(!tools.run("Write", &over, &stop).failed);
        fs::write(home.join("b.txt"), "the user's own").unwrap();
        assert!(tools.run("Write", &over, &stop).failed, "changed since");

        let at = |path: &str| tools.at_home(&json!({"file_path": path}), true);
        assert!(at("new/file.txt") && at("a.txt"));
        assert!(!at("../secret") && !at("new/../../secret") && !at(".git/hooks/pre-commit"));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.join("secret"), home.join("link")).unwrap();
            std::os::unix::fs::symlink(dir.join("not-yet"), home.join("dangling")).unwrap();
            assert!(!at("link") && !at("dangling"));

            let run = |command: &str, timeout: u64| tools.bash(&json!({"command": command, "timeout": timeout}), &stop);
            assert_eq!(run("exit 3", 5_000).text.trim(), "Exit code 3");
            let started = Instant::now();
            assert!(run("sleep 20 & sleep 20", 200).failed);
            assert!(started.elapsed() < Duration::from_secs(5));
            let long = run("seq 1 20000", 5_000).text;
            assert!(long.len() < 11_000 && long.contains("All of it"));
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
