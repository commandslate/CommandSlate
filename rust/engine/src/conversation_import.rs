//! Conversations the operator had in Claude Code or Codex outside this app,
//! brought in as threads (convi1).
//!
//! Each CLI keeps a session as a file in its own home. An import reads that
//! file and writes a transcript of its own from it: the operator's messages,
//! the replies and the steps, then a `handoff` mark, so the first turn here
//! goes out in a fresh session briefed with the conversation. The CLI's file
//! is only ever read, and its session goes on as it was.

use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde_json::{json, Map, Value};

use crate::threads::{self, WriteError};
use crate::transcript::dart_parse_millis;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE};

/// How much of a file's start is read for its folder and first message.
const HEAD_LINES: usize = 120;
const HEAD_BYTES: u64 = 2 << 20;
/// How much of its end is read for the title the CLI gave it.
const TAIL_BYTES: u64 = 64 << 10;
/// The most conversations one list holds.
const MOST: usize = 500;
const TITLE_CHARS: usize = 80;

type Object = Map<String, Value>;

/// The homes the CLIs keep their sessions in.
pub struct Homes {
    pub claude: Vec<PathBuf>,
    pub codex: Vec<PathBuf>,
}

impl Homes {
    pub fn ambient() -> Homes {
        Homes { claude: crate::skills::ambient_claude_homes(), codex: crate::skills::ambient_codex_homes() }
    }
}

/// One session file, and when it was last written.
struct Found {
    provider: &'static str,
    session: String,
    path: PathBuf,
    modified: i64,
}

fn entries(dir: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
}

fn found(provider: &'static str, path: PathBuf) -> Option<Found> {
    if path.extension().is_none_or(|e| e != "jsonl") {
        return None;
    }
    let session = path.file_stem()?.to_str()?.to_string();
    let meta = fs::metadata(&path).ok().filter(|m| m.is_file())?;
    let modified = meta.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as i64;
    Some(Found { provider, session, path, modified })
}

/// Every session file in [homes], newest first.
fn session_files(homes: &Homes) -> Vec<Found> {
    let mut out: Vec<Found> = Vec::new();
    for home in &homes.claude {
        out.extend(entries(&home.join("projects")).flat_map(|p| entries(&p)).filter_map(|p| found("claude", p)));
    }
    for home in &homes.codex {
        let days = entries(&home.join("sessions")).flat_map(|y| entries(&y)).flat_map(|m| entries(&m)).flat_map(|d| entries(&d));
        out.extend(days.chain(entries(&home.join("archived_sessions"))).filter_map(|p| found("codex", p)));
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.session.cmp(&b.session)));
    let mut seen = HashSet::new();
    out.retain(|f| seen.insert((f.provider, f.session.clone())));
    out
}

fn text<'a>(o: &'a Object, key: &str) -> &'a str {
    o.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn flag(o: &Object, key: &str) -> bool {
    o.get(key) == Some(&Value::Bool(true))
}

fn object_of(line: &str) -> Option<Object> {
    match serde_json::from_str(line) {
        Ok(Value::Object(o)) => Some(o),
        _ => None,
    }
}

/// What a session file says of itself at its start.
struct Head {
    cwd: String,
    first: String,
}

/// None for a session no person held: one a program ran (this app's own
/// among them), a sub-agent's, or one with no message in it.
fn head(f: &Found) -> Option<Head> {
    let lines = BufReader::new(File::open(&f.path).ok()?.take(HEAD_BYTES)).lines().take(HEAD_LINES).map_while(Result::ok);
    let (mut cwd, mut first) = (String::new(), String::new());
    for line in lines {
        let Some(o) = object_of(&line) else { continue };
        if f.provider == "claude" {
            if text(&o, "entrypoint").starts_with("sdk") || flag(&o, "isSidechain") {
                return None;
            }
            if cwd.is_empty() {
                cwd = text(&o, "cwd").to_string();
            }
            if first.is_empty() {
                first = claude_prompt(&o).map(|p| p.text).unwrap_or_default();
            }
        } else {
            let Some(payload) = o.get("payload").and_then(Value::as_object) else { continue };
            if text(&o, "type") == "session_meta" {
                let source = payload.get("source");
                let by_program = source.is_some_and(Value::is_object) || matches!(source.and_then(Value::as_str), Some("exec" | "mcp"));
                if by_program || text(payload, "originator") == "commandslate" {
                    return None;
                }
                cwd = text(payload, "cwd").to_string();
            }
            if first.is_empty() {
                first = codex_prompt(payload).unwrap_or_default();
            }
        }
        if !cwd.is_empty() && !first.is_empty() {
            break;
        }
    }
    (!first.is_empty()).then_some(Head { cwd, first })
}

/// The name Claude Code last gave a session, or the operator did.
fn claude_title(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    file.seek(SeekFrom::Start(size.saturating_sub(TAIL_BYTES))).ok()?;
    let mut bytes = Vec::new();
    file.take(TAIL_BYTES).read_to_end(&mut bytes).ok()?;
    let tail = String::from_utf8_lossy(&bytes);
    let last = |kind: &str, key: &str| {
        let of_kind = tail.lines().rev().filter(|l| l.contains(kind)).filter_map(object_of).find(|o| text(o, "type") == kind)?;
        Some(text(&of_kind, key).trim().to_string()).filter(|t| !t.is_empty())
    };
    last("custom-title", "customTitle").or_else(|| last("ai-title", "aiTitle"))
}

/// [words] as a title: one line, cut to a length a row can hold.
fn one_line(words: &str) -> String {
    let line = words.split_whitespace().collect::<Vec<_>>().join(" ");
    if line.chars().count() <= TITLE_CHARS {
        return line;
    }
    format!("{}…", line.chars().take(TITLE_CHARS - 1).collect::<String>().trim_end())
}

fn title_of(f: &Found, head: &Head) -> String {
    let given = if f.provider == "claude" { claude_title(&f.path) } else { None };
    one_line(given.as_deref().unwrap_or(&head.first))
}

/// The one of [folders] that [cwd] is, or is inside; the deepest when several are.
fn folder_for<'a>(folders: &'a [String], cwd: &str) -> Option<&'a String> {
    if cwd.is_empty() {
        return None;
    }
    let inside = |f: &&String| Path::new(cwd).ancestors().any(|a| !a.as_os_str().is_empty() && threads::same_path(&a.to_string_lossy(), f));
    folders.iter().filter(inside).max_by_key(|f| f.len())
}

/// The threads already made from a session, by provider and session.
fn imported(data_root: &Path) -> HashMap<(String, String), Value> {
    let mut out = HashMap::new();
    for workspace in threads::workspaces(data_root).unwrap_or_default() {
        let Some(dir) = workspace.get("workspaceDir").and_then(Value::as_str) else { continue };
        for record in threads::read_threads(Path::new(dir)).unwrap_or_default() {
            let Some(from) = record.get("importedFrom").and_then(Value::as_object) else { continue };
            let key = (text(from, "provider").to_string(), text(from, "session").to_string());
            out.insert(key, json!({"workspaceDir": dir, "threadId": record.get("id")}));
        }
    }
    out
}

/// The conversations that can be brought into the space at [ws], newest
/// first, and how many more there are. Those held in one of its folders come
/// before any other is left out.
pub fn list(data_root: &Path, ws: &Path, homes: &Homes) -> (Vec<Value>, usize) {
    let folders = crate::workspaces::folders(data_root, ws);
    let known = imported(data_root);
    let mut rows: Vec<(Found, Head, Option<String>)> = session_files(homes)
        .into_iter()
        .filter_map(|f| {
            let head = head(&f)?;
            let folder = folder_for(&folders, &head.cwd).cloned();
            Some((f, head, folder))
        })
        .collect();
    let more = rows.len().saturating_sub(MOST);
    if more > 0 {
        rows.sort_by_key(|(f, _, folder)| (folder.is_none(), -f.modified));
        rows.truncate(MOST);
        rows.sort_by_key(|(f, _, _)| -f.modified);
    }
    let rows = rows
        .into_iter()
        .map(|(f, head, folder)| {
            let mut row = json!({
                "provider": f.provider,
                "session": f.session,
                "title": title_of(&f, &head),
                "cwd": head.cwd,
                "at": f.modified,
            });
            if let Some(folder) = folder {
                row["folder"] = folder.into();
            }
            if let Some(thread) = known.get(&(f.provider.to_string(), f.session.clone())) {
                row["imported"] = thread.clone();
            }
            row
        })
        .collect();
    (rows, more)
}

/// One piece of a conversation, in the order it was said.
enum Piece {
    /// The operator's message. A [command] with no answer is left out:
    /// most only change the CLI itself.
    Prompt { at: String, text: String, command: bool },
    /// A line as the harness's own stdout has it, for its parser.
    Line { at: String, line: Value },
}

struct Prompt {
    text: String,
    command: bool,
}

/// [text] without what stands between each `<tag>` and its end.
fn without(text: &str, tag: &str) -> String {
    let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
    let mut out = String::new();
    let mut rest = text;
    while let Some(start) = rest.find(&open) {
        let Some(end) = rest[start..].find(&close) else { break };
        out.push_str(&rest[..start]);
        rest = &rest[start + end + close.len()..];
    }
    out + rest
}

fn between<'a>(text: &'a str, tag: &str) -> Option<&'a str> {
    let (open, close) = (format!("<{tag}>"), format!("</{tag}>"));
    let from = text.find(&open)? + open.len();
    Some(text[from..from + text[from..].find(&close)?].trim())
}

/// The operator's own words in what Claude Code filed as their message.
fn claude_words(said: &str) -> Option<Prompt> {
    if let Some(name) = between(said, "command-name") {
        let args = between(said, "command-args").unwrap_or_default();
        return Some(Prompt { text: format!("/{} {args}", name.trim_start_matches('/')).trim().to_string(), command: true });
    }
    let said = ["system-reminder", "ide_opened_file", "ide_selection"].iter().fold(said.to_string(), |s, tag| without(&s, tag));
    let said = said.trim();
    const NOT_SAID: [&str; 7] = [
        "<local-command",
        "<bash-input>",
        "<bash-stdout>",
        "<bash-stderr>",
        "<task-notification>",
        "[Request interrupted",
        "Caveat: The messages below",
    ];
    if said.is_empty() || NOT_SAID.iter().any(|p| said.starts_with(p)) {
        return None;
    }
    Some(Prompt { text: said.to_string(), command: false })
}

/// Text of a message's content, its pictures as a word; None for a tool's result.
fn claude_content(content: &Value) -> Option<String> {
    let blocks = match content {
        Value::String(s) => return Some(s.clone()),
        Value::Array(blocks) => blocks,
        _ => return None,
    };
    let mut parts = Vec::new();
    for block in blocks.iter().filter_map(Value::as_object) {
        match text(block, "type") {
            "tool_result" => return None,
            "text" => parts.push(text(block, "text")),
            "image" => parts.push("[image]"),
            _ => {}
        }
    }
    Some(parts.join("\n"))
}

/// The operator's message a session line holds, if it holds one: typed at
/// the prompt, or queued while the agent worked.
fn claude_prompt(o: &Object) -> Option<Prompt> {
    let by_other = |o: &Object| o.get("origin").and_then(|v| v.get("kind")).and_then(Value::as_str).is_some_and(|k| k != "human");
    match text(o, "type") {
        "user" if !flag(o, "isMeta") && !flag(o, "isCompactSummary") && !flag(o, "isSidechain") && !by_other(o) => {
            claude_words(&claude_content(o.get("message")?.get("content")?)?)
        }
        "attachment" if !flag(o, "isSidechain") => {
            let queued = o.get("attachment")?.as_object()?;
            let typed = text(queued, "type") == "queued_command" && matches!(text(queued, "commandMode"), "" | "prompt") && !by_other(queued);
            if !typed || flag(queued, "isMeta") {
                return None;
            }
            claude_words(&claude_content(queued.get("prompt")?)?)
        }
        _ => None,
    }
}

/// [value] without the bytes of pictures and the whole files an edit keeps
/// a copy of, which no reader here draws.
fn slim(value: &mut Value) {
    match value {
        Value::Object(o) => {
            o.remove("originalFile");
            if text(o, "type") == "base64" {
                o.insert("data".into(), "".into());
            }
            if o.contains_key("base64") {
                o.insert("base64".into(), "".into());
            }
            o.values_mut().for_each(slim);
        }
        Value::Array(list) => list.iter_mut().for_each(slim),
        _ => {}
    }
}

/// An assistant's or a tool result's session line as the CLI prints it.
fn claude_line(mut o: Object) -> Option<Value> {
    let kind = text(&o, "type").to_string();
    let content = o.get_mut("message")?.get_mut("content")?.take();
    if !matches!(kind.as_str(), "assistant" | "user") || !content.is_array() {
        return None;
    }
    let mut line = json!({"type": kind, "message": {"role": kind, "content": content}});
    if let Some(output) = o.remove("toolUseResult").filter(|v| !v.is_null()) {
        line["tool_use_result"] = output;
    }
    slim(&mut line);
    Some(line)
}

/// A Claude Code session's conversation as it ends: a message taken back by
/// a rewind is left out with what it led to.
fn read_claude(lines: impl Iterator<Item = String>) -> Vec<Piece> {
    struct Entry {
        uuid: String,
        parent: Option<String>,
        /// Whether the newest entry of these leads back through the rest.
        said: bool,
        piece: Option<Piece>,
    }
    let mut entries: Vec<Entry> = Vec::new();
    let mut at_of: HashMap<String, usize> = HashMap::new();
    for line in lines {
        let Some(o) = object_of(&line) else { continue };
        let uuid = text(&o, "uuid").to_string();
        if uuid.is_empty() || flag(&o, "isSidechain") || at_of.contains_key(&uuid) {
            continue;
        }
        // A compacted conversation goes on from the message its boundary names.
        let parent = ["parentUuid", "logicalParentUuid"].iter().map(|k| text(&o, k)).find(|p| !p.is_empty()).map(str::to_string);
        // One whose parent is not in the file goes on from the line before it.
        let parent = parent.map(|p| if at_of.contains_key(&p) { p } else { entries.last().map(|e| e.uuid.clone()).unwrap_or_default() });
        let at = text(&o, "timestamp").to_string();
        let said = matches!(text(&o, "type"), "user" | "assistant");
        let piece = match claude_prompt(&o) {
            Some(p) => Some(Piece::Prompt { at, text: p.text, command: p.command }),
            None if said => claude_line(o).map(|line| Piece::Line { at, line }),
            None => None,
        };
        at_of.insert(uuid.clone(), entries.len());
        entries.push(Entry { uuid, parent, said, piece });
    }

    let mut kept: HashSet<usize> = HashSet::new();
    let mut next = entries.iter().rposition(|e| e.said);
    while let Some(i) = next.filter(|i| kept.insert(*i)) {
        next = entries[i].parent.as_ref().and_then(|p| at_of.get(p)).copied();
    }
    // Steps taken side by side branch off the path; they belong to the message that led to them.
    let mut prompt_of: Vec<Option<usize>> = Vec::with_capacity(entries.len());
    for (i, e) in entries.iter().enumerate() {
        let led = match e.piece {
            Some(Piece::Prompt { .. }) => Some(i),
            _ => e.parent.as_ref().and_then(|p| at_of.get(p)).filter(|p| **p < i).and_then(|p| prompt_of[*p]),
        };
        prompt_of.push(led);
    }
    entries.into_iter().enumerate().filter(|(i, _)| prompt_of[*i].is_some_and(|p| kept.contains(&p))).filter_map(|(_, e)| e.piece).collect()
}

fn joined(content: Option<&Value>) -> String {
    let parts = content.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object);
    parts
        .map(|p| if text(p, "type").contains("image") { "[image]" } else { text(p, "text") })
        .filter(|t| !t.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

/// A finished item of a Codex event.
fn codex_item(payload: &Object) -> Option<&Object> {
    (text(payload, "type") == "item_completed").then(|| payload.get("item").and_then(Value::as_object)).flatten()
}

/// The operator's message a Codex event holds: an item where the version
/// that wrote it had them, else an event of its own.
fn codex_prompt(payload: &Object) -> Option<String> {
    let said = match codex_item(payload) {
        Some(item) if text(item, "type") == "UserMessage" => joined(item.get("content")),
        None if text(payload, "type") == "user_message" => text(payload, "message").to_string(),
        _ => return None,
    };
    Some(said.trim().to_string()).filter(|s| !s.is_empty())
}

/// The command a person would have typed: the script a shell was given.
fn command_line(command: Option<&Value>) -> String {
    let parts: Vec<&str> = match command {
        Some(Value::String(s)) => return s.clone(),
        Some(Value::Array(list)) => list.iter().filter_map(Value::as_str).collect(),
        _ => return String::new(),
    };
    match parts[..] {
        [_, "-lc" | "-c" | "-Command", script] => script.to_string(),
        _ => parts.join(" "),
    }
}

/// [item] as the app-server's notices of it, started then finished.
fn codex_steps(item: Value) -> Vec<Value> {
    ["item/started", "item/completed"].iter().map(|method| json!({"method": method, "params": {"item": item}})).collect()
}

fn codex_says(id: &str, said: &str) -> Vec<Value> {
    vec![json!({"method": "item/completed", "params": {"item": {"type": "agentMessage", "id": id, "text": said}}})]
}

/// The lines an item of the conversation reads as; none for one the chat does not draw.
fn codex_lines(item: &Object) -> Vec<Value> {
    let id = text(item, "id");
    let field = |key: &str| item.get(key).cloned().unwrap_or(Value::Null);
    match text(item, "type") {
        "AgentMessage" => {
            let said = joined(item.get("content"));
            if said.is_empty() {
                Vec::new()
            } else {
                codex_says(id, &said)
            }
        }
        "CommandExecution" => codex_steps(json!({
            "type": "commandExecution", "id": id, "command": command_line(item.get("command")),
            "aggregatedOutput": field("aggregated_output"), "exitCode": field("exit_code"), "status": field("status"),
        })),
        "McpToolCall" => codex_steps(json!({
            "type": "mcpToolCall", "id": id, "server": field("server"), "tool": field("tool"),
            "arguments": field("arguments"), "result": field("result"), "error": field("error"), "status": field("status"),
        })),
        "FileChange" => {
            let changes: Vec<Value> = item
                .get("changes")
                .and_then(Value::as_object)
                .into_iter()
                .flatten()
                .map(|(path, c)| {
                    let kind = c.get("type").cloned().unwrap_or("update".into());
                    json!({"path": path, "kind": {"type": kind}, "diff": c.get("unified_diff").or(c.get("content")).cloned().unwrap_or(Value::Null)})
                })
                .collect();
            codex_steps(json!({"type": "fileChange", "id": id, "changes": changes, "status": field("status")}))
        }
        _ => Vec::new(),
    }
}

/// A Codex session's conversation. A version that filed no items is read
/// from its message events and the shell calls sent to the model.
fn read_codex(lines: impl Iterator<Item = String>) -> Vec<Piece> {
    let (mut items, mut events) = (Vec::new(), Vec::new());
    let mut by_items = false;
    let mut calls: HashMap<String, String> = HashMap::new();
    for line in lines {
        let Some(o) = object_of(&line) else { continue };
        let Some(payload) = o.get("payload").and_then(Value::as_object) else { continue };
        let at = text(&o, "timestamp").to_string();
        let add = |to: &mut Vec<Piece>, lines: Vec<Value>| to.extend(lines.into_iter().map(|line| Piece::Line { at: at.clone(), line }));
        if let Some(said) = codex_prompt(payload) {
            let item = codex_item(payload).is_some();
            by_items |= item;
            if item { &mut items } else { &mut events }.push(Piece::Prompt { at, text: said, command: false });
            continue;
        }
        if let Some(item) = codex_item(payload) {
            add(&mut items, codex_lines(item));
            continue;
        }
        match text(payload, "type") {
            "agent_message" if text(&o, "type") == "event_msg" => add(&mut events, codex_says("", text(payload, "message"))),
            "function_call" => {
                let args = object_of(text(payload, "arguments")).unwrap_or_default();
                let command = command_line(args.get("command").or(args.get("cmd")));
                if !command.is_empty() {
                    calls.insert(text(payload, "call_id").to_string(), command);
                }
            }
            "function_call_output" => {
                let id = text(payload, "call_id");
                let Some(command) = calls.remove(id) else { continue };
                let raw = payload.get("output").and_then(Value::as_str).map(str::to_string).unwrap_or_else(|| joined(payload.get("output")));
                let output = object_of(&raw).and_then(|o| Some(o.get("output")?.as_str()?.to_string())).unwrap_or(raw);
                add(
                    &mut events,
                    codex_steps(json!({"type": "commandExecution", "id": id, "command": command, "aggregatedOutput": output, "status": "completed"})),
                );
            }
            "thread_rolled_back" => {
                let turns = payload.get("num_turns").and_then(Value::as_u64).unwrap_or(0) as usize;
                take_back(&mut items, turns);
                take_back(&mut events, turns);
            }
            _ => {}
        }
    }
    if by_items {
        items
    } else {
        events
    }
}

/// Drops the last [turns] messages of the operator's and what followed them.
fn take_back(pieces: &mut Vec<Piece>, turns: usize) {
    let starts: Vec<usize> = pieces.iter().enumerate().filter(|(_, p)| matches!(p, Piece::Prompt { .. })).map(|(i, _)| i).collect();
    if turns > 0 && !starts.is_empty() {
        pieces.truncate(starts[starts.len().saturating_sub(turns)]);
    }
}

/// [pieces] as a transcript of [provider]'s: each message opens a turn, and
/// every turn is closed. None when the operator said nothing in them.
fn transcript(provider: &str, pieces: Vec<Piece>) -> Option<Vec<String>> {
    let record = |at: &str, kind: &str, more: Value| {
        let mut o = json!({"v": 1, "ts": at, "provider": provider, "kind": kind});
        for (k, v) in more.as_object().into_iter().flatten() {
            o[k] = v.clone();
        }
        crate::protocol::dart_json(&o)
    };
    let mut out: Vec<String> = Vec::new();
    // Set while a turn is open: when its last piece was.
    let mut open: Option<String> = None;
    let mut pieces = pieces.into_iter().peekable();
    while let Some(piece) = pieces.next() {
        match piece {
            Piece::Prompt { at, text, command } => {
                if command && !matches!(pieces.peek(), Some(Piece::Line { .. })) {
                    continue;
                }
                if let Some(ended) = open.replace(at.clone()) {
                    out.push(record(&ended, "turn_end", json!({})));
                }
                out.push(record(&at, "turn", json!({"role": "user", "text": text, "id": crate::thread_checkpoints::new_turn_id()})));
            }
            // What stands before the first message answers nothing.
            Piece::Line { at, line } if open.is_some() => {
                out.push(record(&at, "raw", json!({"line": crate::protocol::dart_json(&line)})));
                open = Some(at);
            }
            Piece::Line { .. } => {}
        }
    }
    out.push(record(&open?, "turn_end", json!({})));
    Some(out)
}

/// The mark an imported thread's own turns start from: the same harness
/// either side, on a fresh session. [cwd] is the folder it was held in.
fn mark(provider: &str, cwd: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "handoff",
        "text": format!("Imported from {}", crate::handoff::name(provider)),
        "from": {"from": provider, "to": provider, "imported": true, "cwd": cwd},
    }))
}

/// A transcript's time as a thread's record has it.
fn record_time(ms: i64) -> Option<String> {
    let at = chrono::DateTime::from_timestamp_millis(ms)?.with_timezone(&chrono::Local);
    Some(at.format("%Y-%m-%dT%H:%M:%S%.3f").to_string())
}

fn time_of(line: Option<&String>) -> Option<String> {
    let o = object_of(line?)?;
    record_time(dart_parse_millis(text(&o, "ts"))?)
}

/// Makes a thread of [session] in the space at [ws] and answers its record.
/// It works in the space's folder the session was held in, if there is one,
/// and is dated as the conversation was. [session] is only ever looked up
/// among the files [homes] hold.
pub fn import(data_root: &Path, ws: &Path, homes: &Homes, provider: &str, session: &str) -> Result<Value, WriteError> {
    let gone = || (ERROR_BAD_REQUEST, "that conversation is no longer there".to_string());
    let file = session_files(homes).into_iter().find(|f| f.provider == provider && f.session == session).ok_or_else(gone)?;
    let head = head(&file).ok_or_else(gone)?;
    let unread = |e: std::io::Error| (ERROR_THREADS_UNREADABLE, format!("the conversation could not be read: {e}"));
    let mut reader = BufReader::new(File::open(&file.path).map_err(unread)?);
    let mut failed = None;
    let lines = std::iter::from_fn(|| {
        let mut bytes = Vec::new();
        match reader.read_until(b'\n', &mut bytes) {
            Ok(0) => None,
            Ok(_) => Some(String::from_utf8_lossy(&bytes).into_owned()),
            Err(e) => {
                failed = Some(e);
                None
            }
        }
    });
    let pieces = if file.provider == "claude" { read_claude(lines) } else { read_codex(lines) };
    if let Some(e) = failed {
        return Err(unread(e));
    }
    let mut lines = transcript(file.provider, pieces).ok_or((ERROR_BAD_REQUEST, "there is no message in that conversation".to_string()))?;
    let now = threads::dart_local_now();
    let began = time_of(lines.first()).unwrap_or_else(|| now.clone());
    let ended = time_of(lines.last()).unwrap_or_else(|| now.clone());
    lines.push(mark(file.provider, &head.cwd));

    let title = threads::new_thread_title(&title_of(&file, &head), Some(file.provider))?;
    let folder: Vec<String> = folder_for(&crate::workspaces::folders(data_root, ws), &head.cwd).cloned().into_iter().collect();
    let id = threads::fresh_thread_id(ws)?;
    let composed = threads::edited(threads::new_record(&id, &title, Some(file.provider), &folder, &began), |r| {
        r.insert("lastActiveAt".into(), ended.into());
        r.insert("importedFrom".into(), json!({"provider": file.provider, "session": file.session, "at": now}));
    });
    let record = threads::insert_record(ws, composed)?;
    let target = threads::ChatTarget { thread_id: id.clone(), thread_dir: threads::dir_of(ws, &record), provider: file.provider.to_string() };
    let written = fs::create_dir_all(target.thread_dir.join("chat")).and_then(|()| fs::write(target.transcript(), format!("{}\n", lines.join("\n"))));
    if let Err(e) = written {
        let _ = threads::remove_thread(ws, &id);
        return Err((ERROR_THREADS_UNREADABLE, format!("the thread's transcript: {e}")));
    }
    Ok(record)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(uuid: &str, parent: Value, words: &str) -> String {
        json!({"type": "user", "uuid": uuid, "parentUuid": parent, "timestamp": "2026-03-01T10:00:00.000Z", "cwd": "/w/app/api", "entrypoint": "cli",
            "message": {"role": "user", "content": words}})
        .to_string()
    }

    fn answered(uuid: &str, parent: &str, content: Value) -> String {
        json!({"type": "assistant", "uuid": uuid, "parentUuid": parent, "timestamp": "2026-03-01T10:00:05.000Z", "message": {"role": "assistant", "content": content}})
            .to_string()
    }

    fn talk(provider: &str, pieces: Vec<Piece>) -> Vec<(crate::link_chat::Kind, String)> {
        let text = transcript(provider, pieces).expect("a conversation").join("\n");
        let chat = crate::team::project_desk_chat(provider, &text, None, Vec::new()).expect("a chat");
        chat.messages
            .into_iter()
            .map(|m| (m.kind, m.text))
            .filter(|(k, _)| matches!(k, crate::link_chat::Kind::User | crate::link_chat::Kind::Assistant))
            .collect()
    }

    #[test]
    fn a_claude_session_reads_as_it_ended() {
        use crate::link_chat::Kind::{Assistant, User};
        let lines = [
            said("a", Value::Null, "Fix the cache<system-reminder>quiet</system-reminder>"),
            answered("b", "a", json!([{"type": "tool_use", "id": "t1", "name": "Read", "input": {}}])),
            answered("b2", "b", json!([{"type": "tool_use", "id": "t2", "name": "Read", "input": {}}])),
            json!({"type": "user", "uuid": "c", "parentUuid": "b", "message": {"content": [{"type": "tool_result", "tool_use_id": "t1", "content": "x"}]}}).to_string(),
            json!({"type": "user", "uuid": "c2", "parentUuid": "b2", "message": {"content": [{"type": "tool_result", "tool_use_id": "t2", "content": "y"}]}}).to_string(),
            answered("d", "c2", json!([{"type": "text", "text": "Fixed."}])),
            // Taken back by a rewind.
            said("e", json!("d"), "Now break it"),
            answered("f", "e", json!([{"type": "text", "text": "Broken."}])),
            json!({"type": "system", "subtype": "compact_boundary", "uuid": "g", "parentUuid": null, "logicalParentUuid": "d"}).to_string(),
            json!({"type": "user", "uuid": "h", "parentUuid": "g", "isCompactSummary": true, "message": {"content": "A summary"}}).to_string(),
            said("i", json!("h"), "<command-name>/clear</command-name><command-args></command-args>"),
            said("j", json!("i"), "<command-name>/review</command-name>\n<command-args>12</command-args>"),
            answered("k", "j", json!([{"type": "text", "text": "Reviewed."}])),
        ];
        let pieces = read_claude(lines.into_iter());
        let results = pieces.iter().filter(|p| matches!(p, Piece::Line { line, .. } if line["type"] == "user")).count();
        assert_eq!(results, 2, "side-by-side steps are all kept");
        let expected = [(User, "Fix the cache"), (Assistant, "Fixed."), (User, "/review 12"), (Assistant, "Reviewed.")];
        assert_eq!(talk("claude", pieces), expected.map(|(k, t)| (k, t.to_string())));
    }

    #[test]
    fn a_codex_session_reads_from_items_or_from_events() {
        use crate::link_chat::Kind::{Assistant, User};
        let event = |payload: Value| json!({"timestamp": "2026-03-01T10:00:00.000Z", "type": "event_msg", "payload": payload}).to_string();
        let item = |item: Value| event(json!({"type": "item_completed", "item": item}));
        let items = [
            item(json!({"type": "UserMessage", "id": "1", "content": [{"type": "text", "text": "Run the tests"}]})),
            item(
                json!({"type": "CommandExecution", "id": "2", "command": ["/bin/zsh", "-lc", "npm test"], "aggregated_output": "ok", "exit_code": 0, "status": "completed"}),
            ),
            item(json!({"type": "AgentMessage", "id": "3", "content": [{"type": "Text", "text": "They pass."}]})),
        ];
        let expected = [(User, "Run the tests".to_string()), (Assistant, "They pass.".to_string())];
        assert_eq!(talk("codex", read_codex(items.into_iter())), expected);
        let events = [
            event(json!({"type": "user_message", "message": "Run the tests"})),
            event(json!({"type": "agent_message", "message": "They pass."})),
            event(json!({"type": "user_message", "message": "Never mind"})),
            event(json!({"type": "thread_rolled_back", "num_turns": 1})),
        ];
        assert_eq!(talk("codex", read_codex(events.into_iter())), expected);
    }

    #[test]
    fn an_import_leaves_the_session_alone_and_briefs_a_fresh_one() {
        let root = std::env::temp_dir().join(format!("cs-conversation-import-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let home = root.join("home");
        let project = home.join("projects/-w-app");
        fs::create_dir_all(&project).expect("made");
        let file = project.join("s-1.jsonl");
        let body = [said("a", Value::Null, "Fix the cache"), answered("b", "a", json!([{"type": "text", "text": "Fixed."}]))].join("\n");
        fs::write(&file, &body).expect("written");
        fs::write(project.join("s-2.jsonl"), body.replace("\"cli\"", "\"sdk-cli\"")).expect("written");
        let homes = Homes { claude: vec![home], codex: Vec::new() };
        let ws = root.join("ws");
        fs::create_dir_all(&ws).expect("made");

        let (rows, _) = list(&root, &ws, &homes);
        assert_eq!(rows.iter().map(|r| r["session"].as_str().unwrap()).collect::<Vec<_>>(), ["s-1"], "not one a program ran");
        assert!(import(&root, &ws, &homes, "claude", "../s-1").is_err());
        let record = import(&root, &ws, &homes, "claude", "s-1").expect("imported");
        assert_eq!(record["title"], "Fix the cache");
        assert_eq!(fs::read_to_string(&file).expect("there"), body);

        let target = threads::resolve_chat(&ws, record["id"].as_str().unwrap()).expect("a chat");
        let text = fs::read_to_string(target.transcript()).expect("a transcript");
        let brief = crate::thread_fork::replay_brief("claude", &text).expect("a brief");
        assert!(brief.contains("Fix the cache") && brief.contains("Fixed.") && brief.contains("/w/app/api"), "{brief}");
        assert_eq!(crate::thread_chat::stored_session(&ws, &target), None);
    }
}
