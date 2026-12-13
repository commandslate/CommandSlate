// The phone's turn diffs: a Chat only thread's completed turns from its
// checkpoint log, and what one of them changed in one repo, tree to tree
// between the checkpoints taken as it started and ended.
//
// Reads only, and the log and transcript are the app's files, so they answer
// with the app shut. Repos are named by folder leaf, file paths are relative
// to the checkout, and every line is scrubbed.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

use crate::sync::Locked;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::chat::dart_trim;
use crate::link_chat::paths;
use crate::link_chat_feed::resolve_link_chat;
use crate::link_snapshot::{looks_like_absolute_path, scrub_absolute_paths, JS_WS_CLASS};
use crate::link_thread_work::{
    bytes, cut, fit_relative_path, fit_repo_name, folder_leaf, git, head, worktrees_of, Code, ThreadWork, DIFF_FRAME_MAX_BYTES, MAX_DIFF_FILE_CHARS,
    MAX_DIFF_LINE_CHARS, MAX_DIFF_TOTAL_CHARS,
};
use crate::transcript::{dart_parse_millis, dart_value_string, Record, RecordKind};

/// Completed turns one `thread.turns.result` lists, newest first.
pub const MAX_TURNS: usize = 60;
pub const MAX_TURN_PROMPT_CHARS: usize = 300;
pub const MAX_TURN_DIFF_FILES: usize = 40;
pub const TURNS_FRAME_MAX_BYTES: usize = 60 * 1024;

/// The default diff caps with the link's file count.
const MAX_FILE_LINES: i64 = 2000;
const MAX_SUMMARY_FILES: usize = 400;

// The checkpoint log.

pub fn checkpoint_log(workspace_dir: &Path, thread_id: &str) -> PathBuf {
    let name: String = thread_id.chars().map(|c| if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') { c } else { '_' }).collect();
    workspace_dir.join("checkpoints").join(format!("{name}.json"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Start,
    End,
    Mark,
}

struct Entry {
    turn: String,
    phase: Phase,
    at: i64,
    /// By repo dir, in the log's order.
    repos: Vec<(String, String)>,
}

/// An unreadable time is now.
fn entry_of(raw: &Value) -> Option<Entry> {
    let m = raw.as_object()?;
    let turn = m.get("turn")?.as_str()?.to_string();
    let phase = match m.get("phase")?.as_str()? {
        "start" => Phase::Start,
        "end" => Phase::End,
        "mark" => Phase::Mark,
        _ => return None,
    };
    let repos = m.get("repos")?.as_object()?.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect();
    let at = dart_value_string(m.get("at")).and_then(|t| dart_parse_millis(&t)).unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    Some(Entry { turn, phase, at, repos })
}

/// `TurnSpan`: the turn ids started in it, the last naming it.
pub struct TurnSpan {
    pub turns: Vec<String>,
    /// When its first start was checkpointed, epoch ms.
    pub started_at: i64,
    /// 0 for the live turn.
    pub ended_at: i64,
    /// By repo dir: (from, to). An empty side is a checkpoint git did not
    /// take, so the span does not read ([TurnSpan::readable]).
    pub repos: Vec<(String, String, String)>,
    /// The thread's open turn, its span ending on the working tree.
    pub live: bool,
}

impl TurnSpan {
    pub fn id(&self) -> &str {
        self.turns.last().map(String::as_str).unwrap_or("")
    }

    /// Whether every turn in it is one the agent woke for on its own.
    fn woke(&self) -> bool {
        !self.turns.is_empty() && self.turns.iter().all(|t| t.starts_with(crate::thread_checkpoints::WOKE))
    }

    /// [after] joined on: each repo from this span's start to [after]'s end.
    fn absorb(&mut self, after: TurnSpan) {
        for (dir, from, to) in after.repos {
            match self.repos.iter_mut().find(|(d, _, _)| *d == dir) {
                Some(repo) => repo.2 = to,
                None => self.repos.push((dir, from, to)),
            }
        }
        self.turns.extend(after.turns);
        self.ended_at = after.ended_at;
    }

    /// Whether both ends of a repo's span are there to read.
    pub fn readable(from: &str, to: &str) -> bool {
        !from.is_empty() && !to.is_empty()
    }
}

/// Each span from the first start after the previous end
/// to the next end. A mark ends a span without listing it; a log that does
/// not read is no turns.
#[cfg(test)]
pub fn completed_turns(workspace_dir: &Path, thread_id: &str) -> Vec<TurnSpan> {
    read_spans(workspace_dir, thread_id).0
}

/// The turn still running on [thread_id]: from the first start after the last
/// end to the repos' working trees now, `ended_at` 0. None when the log has no
/// open start, or no turn is open on the thread.
#[cfg(test)]
pub fn running_turn(workspace_dir: &Path, thread_id: &str) -> Option<TurnSpan> {
    running_of(workspace_dir, thread_id, read_spans(workspace_dir, thread_id).1)
}

/// The completed turns and, when [live], the running one, from one read of the log.
pub fn turns_and_running(workspace_dir: &Path, thread_id: &str, live: bool) -> (Vec<TurnSpan>, Option<TurnSpan>) {
    let (spans, open) = read_spans(workspace_dir, thread_id);
    (spans, running_of(workspace_dir, thread_id, open.filter(|_| live)))
}

/// The open span as a turn to the working trees now, while a turn is open
/// on the thread (the engine's, or an attached app window's): a start a
/// chat that went left behind is no running turn. A repo whose tree git
/// would not write has an empty far end ([TurnSpan::readable]). Each tree
/// is written to its repo's objects, so only an open span asked for is.
fn running_of(workspace_dir: &Path, thread_id: &str, open: Option<(Vec<String>, Entry)>) -> Option<TurnSpan> {
    let (turns, first) = open?;
    if first.repos.is_empty() {
        return None;
    }
    let running = crate::thread_checkpoints::turn_open(workspace_dir, thread_id) || crate::threads::app_attached(workspace_dir);
    if !running {
        return None;
    }
    let started_at = first.at;
    let repos = first
        .repos
        .into_iter()
        .map(|(dir, from)| {
            let to = crate::thread_checkpoints::current_tree(&dir).unwrap_or_default();
            (dir, from, to)
        })
        .collect();
    Some(TurnSpan { turns, started_at, ended_at: 0, repos, live: true })
}

/// A completed turn by [turn], or, when [live], the running one by its id.
pub fn find_turn(workspace_dir: &Path, thread_id: &str, turn: &str, live: bool) -> Option<TurnSpan> {
    let (spans, open) = read_spans(workspace_dir, thread_id);
    if let Some(span) = spans.into_iter().find(|s| s.id() == turn) {
        return Some(span);
    }
    // Another turn's open span is not snapshotted for nothing.
    let open = open.filter(|(turns, _)| live && turns.last().map(String::as_str) == Some(turn));
    running_of(workspace_dir, thread_id, open)
}

/// The log's completed spans, and the open one's turn ids and first start.
fn read_spans(workspace_dir: &Path, thread_id: &str) -> (Vec<TurnSpan>, Option<(Vec<String>, Entry)>) {
    let Ok(text) = std::fs::read_to_string(checkpoint_log(workspace_dir, thread_id)) else {
        return (Vec::new(), None);
    };
    let Ok(decoded) = serde_json::from_str::<Value>(&text) else {
        return (Vec::new(), None);
    };
    let Some(list) = decoded.get("entries").and_then(Value::as_array) else {
        return (Vec::new(), None);
    };
    let mut spans: Vec<TurnSpan> = Vec::new();
    let mut first: Option<Entry> = None;
    let mut ids = Vec::new();
    // Whether the last span may take a woken turn after it: a mark (a rewind) parts them.
    let mut joinable = false;
    for e in list.iter().filter_map(entry_of) {
        match e.phase {
            Phase::Start => {
                ids.push(e.turn.clone());
                if first.is_none() {
                    first = Some(e);
                }
            }
            Phase::End => {
                if let Some(from) = &first {
                    // A repo either checkpoint left out is one git could not read.
                    let mut repos: Vec<(String, String, String)> = from
                        .repos
                        .iter()
                        .map(|(dir, start)| {
                            let to = e.repos.iter().find(|(d, _)| d == dir).map(|(_, to)| to.clone());
                            (dir.clone(), start.clone(), to.unwrap_or_default())
                        })
                        .collect();
                    for (dir, to) in &e.repos {
                        if !from.repos.iter().any(|(d, _)| d == dir) {
                            repos.push((dir.clone(), String::new(), to.clone()));
                        }
                    }
                    let span = TurnSpan { turns: std::mem::take(&mut ids), started_at: from.at, ended_at: e.at, repos, live: false };
                    // A turn the agent woke for on its own carries on the work of the turn
                    // before it: one span from that turn's start to its own end.
                    match spans.last_mut().filter(|_| joinable && span.woke()) {
                        Some(before) => before.absorb(span),
                        None => spans.push(span),
                    }
                    joinable = true;
                }
                first = None;
                ids.clear();
            }
            Phase::Mark => {
                first = None;
                ids.clear();
                joinable = false;
            }
        }
    }
    (spans, first.map(|f| (ids, f)))
}

// The prompts.

/// The words without a trailing
/// `Attached file(s): ` line of absolute paths.
pub fn turn_text(raw: &str) -> String {
    const MARKER: &str = "Attached file(s): ";
    const JOINER: &str = " — ";
    static ABSOLUTE: OnceLock<Regex> = OnceLock::new();
    let absolute = ABSOLUTE.get_or_init(|| Regex::new(r"^([A-Za-z]:[\\/]|\\\\|/)").unwrap());
    let Some(at) = raw.rfind(MARKER) else {
        return raw.into();
    };
    let tail = &raw[at + MARKER.len()..];
    if dart_trim(tail).is_empty() {
        return raw.into();
    }
    let mut paths: Vec<String> = Vec::new();
    for segment in tail.split(", ") {
        if absolute.is_match(segment) {
            paths.push(segment.into());
        } else if let Some(last) = paths.last_mut() {
            last.push_str(", ");
            last.push_str(segment);
        } else {
            return raw.into();
        }
    }
    if paths.is_empty() || paths.iter().any(|p| dart_trim(p).is_empty()) {
        return raw.into();
    }
    let head = &raw[..at];
    dart_trim(head.strip_suffix(JOINER).unwrap_or(head)).into()
}

/// The operator's message for each turn id, first record wins.
fn prompts(workspace_dir: &Path, thread_id: &str) -> Arc<HashMap<String, String>> {
    match resolve_link_chat(workspace_dir, thread_id) {
        Ok(target) => prompts_of(&target.chat.transcript()),
        Err(_) => Arc::default(),
    }
}

/// One transcript line's prompt into [out], unless its turn has one.
fn add_prompt(line: &[u8], out: &mut HashMap<String, String>) {
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let line = match std::str::from_utf8(line) {
        Ok(line) => std::borrow::Cow::Borrowed(line),
        Err(_) => String::from_utf8_lossy(line),
    };
    if !line.contains(r#""kind":"turn""#) {
        return;
    }
    let Some(r) = Record::try_parse(&line).filter(|r| r.kind == RecordKind::Turn) else {
        return;
    };
    let (Some(id), Some(text)) = (r.id, r.text) else {
        return;
    };
    if dart_trim(&text).is_empty() {
        return;
    }
    out.entry(id).or_insert_with(|| turn_text(&text));
}

/// A transcript's prompts as far as its last whole line, so the next read
/// takes only what was appended since.
#[derive(Default)]
struct PromptTail {
    /// Read to here: the end of the last whole line.
    offset: u64,
    /// The bytes just before [offset], which tell a file appended to from
    /// one rewritten (a rewind) to at least that length.
    seam: Vec<u8>,
    prompts: Arc<HashMap<String, String>>,
    /// When it was last read, for the eviction of the oldest.
    used: u64,
}

/// The transcripts whose prompts are kept: Turn diffs reads one or two at a time.
const PROMPT_TAILS: usize = 16;
/// How much of a kept transcript is compared before reading on from it.
const PROMPT_SEAM: u64 = 64;

fn prompt_tails() -> &'static Mutex<HashMap<PathBuf, PromptTail>> {
    static TAILS: OnceLock<Mutex<HashMap<PathBuf, PromptTail>>> = OnceLock::new();
    TAILS.get_or_init(Default::default)
}

/// [path]'s prompts, read on from where the last read stopped. The desktop
/// asks for the turns on every new message and every few seconds while one
/// runs, and a long chat's transcript is tens of megabytes.
fn prompts_of(path: &Path) -> Arc<HashMap<String, String>> {
    use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
    static USES: AtomicU64 = AtomicU64::new(0);
    let kept = prompt_tails().locked().remove(path);
    let Ok(mut file) = std::fs::File::open(path) else {
        return Arc::default();
    };
    let Ok(len) = file.metadata().map(|m| m.len()) else {
        return Arc::default();
    };
    let mut seam = vec![0; PROMPT_SEAM as usize];
    let mut same = |file: &mut std::fs::File, tail: &PromptTail| {
        let from = tail.offset - tail.seam.len() as u64;
        let seam = &mut seam[..tail.seam.len()];
        tail.offset <= len && file.seek(SeekFrom::Start(from)).is_ok() && file.read_exact(seam).is_ok() && *seam == tail.seam[..]
    };
    let mut tail = kept.filter(|t| same(&mut file, t)).unwrap_or_default();
    if file.seek(SeekFrom::Start(tail.offset)).is_err() {
        return Arc::default();
    }
    let mut reader = BufReader::with_capacity(256 * 1024, file.take(len - tail.offset));
    let (mut line, mut partial) = (Vec::new(), None);
    let seam_len = PROMPT_SEAM as usize;
    loop {
        line.clear();
        match reader.read_until(b'\n', &mut line) {
            Ok(0) => break,
            Ok(n) if line.ends_with(b"\n") => {
                add_prompt(&line[..n - 1], Arc::make_mut(&mut tail.prompts));
                tail.offset += n as u64;
                // The seam rolls on: the last bytes read, across short lines.
                if n >= seam_len {
                    tail.seam.clear();
                    tail.seam.extend_from_slice(&line[n - seam_len..]);
                } else {
                    tail.seam.extend_from_slice(&line);
                    let over = tail.seam.len().saturating_sub(seam_len);
                    tail.seam.drain(..over);
                }
            }
            // A line still being written counts now, and is read again once whole.
            Ok(_) => {
                partial = Some(std::mem::take(&mut line));
                break;
            }
            Err(_) => return Arc::default(),
        }
    }
    let prompts = match partial {
        Some(rest) => {
            let mut with = (*tail.prompts).clone();
            add_prompt(&rest, &mut with);
            Arc::new(with)
        }
        None => tail.prompts.clone(),
    };
    tail.used = USES.fetch_add(1, Ordering::Relaxed);
    let mut tails = prompt_tails().locked();
    if tails.len() >= PROMPT_TAILS {
        if let Some(oldest) = tails.iter().min_by_key(|(_, t)| t.used).map(|(p, _)| p.clone()) {
            tails.remove(&oldest);
        }
    }
    tails.insert(path.to_path_buf(), tail);
    prompts
}

/// The relay's absolute-path pattern for one line.
fn relay_line_path_like() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        let source = r#"(^|[\s"'(=])([A-Za-z]:[\\/]|~[\\/]|\\\\[A-Za-z0-9]|/(Users|home|root|mnt|media|var|etc|opt|srv|tmp|Volumes)/)"#;
        Regex::new(&source.replace(r"\s", JS_WS_CLASS)).unwrap()
    })
}

/// One line, scrubbed, or None when a path would survive.
fn fit_prompt(raw: Option<&str>) -> Option<String> {
    static SPACES: OnceLock<Regex> = OnceLock::new();
    let spaces = SPACES.get_or_init(|| Regex::new(&format!("[{JS_WS_CLASS}]+")).unwrap());
    let text = scrub_absolute_paths(dart_trim(&spaces.replace_all(raw?, " ")));
    if text.is_empty() || looks_like_absolute_path(&text) || relay_line_path_like().is_match(&text) {
        return None;
    }
    Some(cut(&text, MAX_TURN_PROMPT_CHARS))
}

fn turn_id_pattern() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$").unwrap())
}

fn fit_turn_id(raw: &str) -> String {
    if turn_id_pattern().is_match(raw) {
        raw.into()
    } else {
        "turn".into()
    }
}

/// Whether [a] and [b] are one directory, case folded where the platform's
/// file system folds it.
fn same_dir(a: &str, b: &str) -> bool {
    let (x, y) = (paths::normalize(a), paths::normalize(b));
    if cfg!(any(windows, target_os = "macos")) {
        x.to_lowercase() == y.to_lowercase()
    } else {
        x == y
    }
}

/// A checkpointed dir's repo; a worktree's leaf is not the repo's.
pub(crate) fn repo_name(record: &Value, dir: &str) -> String {
    worktrees_of(record).iter().find(|w| same_dir(&w.path, dir)).map(|w| folder_leaf(&w.folder)).unwrap_or_else(|| fit_repo_name(dir))
}

// The diff.

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Change {
    Added,
    Modified,
    Deleted,
    Renamed,
    Copied,
    TypeChanged,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LineKind {
    Context,
    Add,
    Remove,
}

#[derive(Clone)]
struct DiffLine {
    kind: LineKind,
    text: String,
}

type Hunk = Vec<DiffLine>;

fn unquote(s: &str) -> String {
    if s.len() >= 2 && s.starts_with('"') && s.ends_with('"') {
        s[1..s.len() - 1].replace("\\\"", "\"")
    } else {
        s.into()
    }
}

/// Counts (None for a binary) and the b-side path.
fn parse_numstat(line: &str) -> Option<(Option<i64>, Option<i64>, String)> {
    let parts: Vec<&str> = line.split('\t').collect();
    if parts.len() < 3 {
        return None;
    }
    let added = dart_trim(parts[0]).parse().ok();
    let deleted = dart_trim(parts[1]).parse().ok();
    let mut p = dart_trim(&parts[2..].join("\t")).to_string();
    if let Some(arrow) = p.find(" => ") {
        match (p.find('{'), p.find('}')) {
            (Some(brace), Some(close)) => {
                let inner = &p[brace + 1..close];
                let sides: Vec<&str> = inner.split(" => ").collect();
                let side = if sides.len() > 1 { sides[1] } else { inner };
                p = format!("{}{side}{}", &p[..brace], &p[close + 1..]);
            }
            _ => p = dart_trim(&p[arrow + 4..]).to_string(),
        }
    }
    Some((added, deleted, unquote(&p)))
}

/// The change and, for a rename or copy, the a-side.
pub(crate) fn parse_name_status(line: &str) -> Option<(Change, String, Option<String>)> {
    let parts: Vec<&str> = line.split('\t').collect();
    if parts.len() < 2 {
        return None;
    }
    let code = dart_trim(parts[0]);
    let change = match code.chars().next()? {
        'A' => Change::Added,
        'D' => Change::Deleted,
        'R' => Change::Renamed,
        'C' => Change::Copied,
        'T' => Change::TypeChanged,
        _ => Change::Modified,
    };
    if matches!(change, Change::Renamed | Change::Copied) && parts.len() >= 3 {
        return Some((change, unquote(dart_trim(parts[2])), Some(unquote(dart_trim(parts[1])))));
    }
    Some((change, unquote(dart_trim(parts[1])), None))
}

/// The b-side of `diff --git a/<old> b/<new>`.
fn header_path(line: &str) -> String {
    let rest = &line["diff --git ".len()..];
    match rest.rfind(" b/") {
        Some(b) => unquote(dart_trim(&rest[b + 3..])),
        None => dart_trim(rest).into(),
    }
}

/// A unified diff, kept to what the phone reads: each file's path and its
/// hunks' lines.
fn parse_unified_diff(raw: &str) -> Vec<(String, Vec<Hunk>)> {
    static HUNK: OnceLock<Regex> = OnceLock::new();
    let hunk_header = HUNK.get_or_init(|| Regex::new(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@").unwrap());
    let mut out = Vec::new();
    let mut path: Option<String> = None;
    let mut hunks: Vec<Hunk> = Vec::new();
    let mut hunk: Option<Hunk> = None;
    let close_file = |path: &mut Option<String>, hunks: &mut Vec<Hunk>, hunk: &mut Option<Hunk>, out: &mut Vec<_>| {
        hunks.extend(hunk.take());
        if let Some(p) = path.take() {
            out.push((p, std::mem::take(hunks)));
        }
        hunks.clear();
    };
    for line in raw.split('\n') {
        if line.starts_with("diff --git ") {
            close_file(&mut path, &mut hunks, &mut hunk, &mut out);
            path = Some(header_path(line));
            continue;
        }
        if path.is_none() {
            continue;
        }
        let headers = ["new file mode", "deleted file mode", "old mode", "new mode", "similarity index ", "Binary files", "GIT binary patch"];
        if headers.iter().any(|h| line.starts_with(h)) {
            continue;
        }
        if let Some(to) = line.strip_prefix("rename to ").or_else(|| line.strip_prefix("copy to ")) {
            path = Some(dart_trim(to).into());
            continue;
        }
        if line.starts_with("rename from ") || line.starts_with("copy from ") {
            continue;
        }
        if hunk_header.is_match(line) {
            hunks.extend(hunk.take());
            hunk = Some(Vec::new());
            continue;
        }
        let Some(lines) = hunk.as_mut() else {
            continue;
        };
        if line.starts_with('\\') {
            continue;
        }
        let (kind, text) = if let Some(t) = line.strip_prefix('+') {
            (LineKind::Add, t)
        } else if let Some(t) = line.strip_prefix('-') {
            (LineKind::Remove, t)
        } else if let Some(t) = line.strip_prefix(' ') {
            (LineKind::Context, t)
        } else if line.is_empty() {
            (LineKind::Context, "")
        } else {
            continue;
        };
        lines.push(DiffLine { kind, text: text.into() });
    }
    close_file(&mut path, &mut hunks, &mut hunk, &mut out);
    out
}

struct DiffFile {
    path: String,
    old_path: Option<String>,
    change: Change,
    added: Option<i64>,
    deleted: Option<i64>,
    binary: bool,
    hunks: Vec<Hunk>,
    hunks_not_loaded: bool,
}

impl DiffFile {
    fn churn(&self) -> i64 {
        self.added.unwrap_or(0) + self.deleted.unwrap_or(0)
    }
}

/// The files from [from] to [to] sorted by path, the
/// smallest textual ones with their hunks, and how many were left out. Err
/// when git could not diff the two.
fn build_turn_diff(dir: &str, from: &str, to: &str) -> Result<(Vec<DiffFile>, usize), ()> {
    let numstat = git(dir, &["diff", "--numstat", "-M", from, to]);
    let name_status = git(dir, &["diff", "--name-status", "-M", from, to]);
    if !numstat.ok || !name_status.ok {
        return Err(());
    }
    let mut order: Vec<String> = Vec::new();
    let mut counts: HashMap<String, (Option<i64>, Option<i64>)> = HashMap::new();
    for line in numstat.out.split('\n') {
        let Some((a, d, path)) = parse_numstat(line) else {
            continue;
        };
        if !counts.contains_key(&path) {
            order.push(path.clone());
        }
        counts.insert(path, (a, d));
    }
    let mut types: HashMap<String, (Change, Option<String>)> = HashMap::new();
    let mut type_order: Vec<String> = Vec::new();
    for line in name_status.out.split('\n') {
        let Some((change, path, old)) = parse_name_status(line) else {
            continue;
        };
        if !types.contains_key(&path) {
            type_order.push(path.clone());
        }
        types.insert(path, (change, old));
    }
    for p in type_order {
        if !counts.contains_key(&p) {
            order.push(p);
        }
    }
    if order.is_empty() {
        return Ok((Vec::new(), 0));
    }
    let churn = |p: &str| counts.get(p).map_or(0, |(a, d)| a.unwrap_or(0) + d.unwrap_or(0));
    let textual_ok = |p: &str| counts.get(p).is_some_and(|(a, _)| a.is_some());
    let mut textual: Vec<&String> = order.iter().filter(|p| textual_ok(p) && churn(p) > 0).collect();
    textual.sort_by_key(|p| churn(p));
    let mut wanted: Vec<String> = Vec::new();
    for p in textual {
        if wanted.len() >= MAX_TURN_DIFF_FILES {
            break;
        }
        if churn(p) <= MAX_FILE_LINES {
            wanted.push(p.clone());
        }
    }

    let mut hunks_by_path: HashMap<String, Vec<Hunk>> = HashMap::new();
    if !wanted.is_empty() {
        // A rename is fetched by both paths, or git's rename pairing breaks.
        let mut spec: Vec<String> = Vec::new();
        for p in &wanted {
            spec.push(p.clone());
            if let Some(old) = types.get(p).and_then(|(_, o)| o.clone()) {
                spec.push(old);
            }
        }
        let mut args = vec!["diff", "-M", "--unified=3", "--no-color", from, to, "--"];
        args.extend(spec.iter().map(String::as_str));
        let patch = git(dir, &args);
        if patch.ok {
            for (path, hunks) in parse_unified_diff(&patch.out) {
                if !hunks.is_empty() {
                    hunks_by_path.insert(path, hunks);
                }
            }
        }
    }

    let mut files: Vec<DiffFile> = order
        .iter()
        .map(|p| {
            let (added, deleted) = counts.get(p).copied().unwrap_or((None, None));
            let hunks = hunks_by_path.remove(p);
            DiffFile {
                path: p.clone(),
                old_path: types.get(p).and_then(|(_, o)| o.clone()),
                change: types.get(p).map_or(Change::Modified, |(c, _)| *c),
                added,
                deleted,
                binary: counts.contains_key(p) && added.is_none(),
                hunks_not_loaded: hunks.is_none() && added.is_some() && churn(p) > 0,
                hunks: hunks.unwrap_or_default(),
            }
        })
        .collect();

    // A file it loaded is never the one dropped.
    files.sort_by_key(|f| std::cmp::Reverse(f.churn()));
    let mut omitted = 0;
    if files.len() > MAX_SUMMARY_FILES {
        let keep: HashSet<&String> = wanted.iter().collect();
        let (mut head, tail): (Vec<DiffFile>, Vec<DiffFile>) = files.into_iter().partition(|f| keep.contains(&f.path));
        let room = MAX_SUMMARY_FILES.saturating_sub(head.len());
        omitted = tail.len() - room.min(tail.len());
        head.extend(tail.into_iter().take(room));
        files = head;
    }
    files.sort_by(|a, b| a.path.encode_utf16().cmp(b.path.encode_utf16()));
    Ok((files, omitted))
}

/// `+`, `-` and two spaces of context, `  …` between
/// hunks, every line scrubbed and cut. True when lines were left out.
fn hunks_text(hunks: &[Hunk]) -> (String, bool) {
    let u16 = |s: &str| s.encode_utf16().count();
    let mut lines: Vec<String> = Vec::new();
    let mut chars = 0;
    let mut cut = false;
    'outer: for (i, hunk) in hunks.iter().enumerate() {
        if i > 0 {
            const GAP: &str = "  …";
            if chars + u16(GAP) + 1 > MAX_DIFF_FILE_CHARS {
                cut = true;
                break;
            }
            lines.push(GAP.into());
            chars += u16(GAP) + 1;
        }
        for l in hunk {
            let marker = match l.kind {
                LineKind::Add => "+",
                LineKind::Remove => "-",
                LineKind::Context => "  ",
            };
            let mut body = scrub_absolute_paths(&l.text.replace('\t', "  "));
            if looks_like_absolute_path(&body) || relay_line_path_like().is_match(&format!("{marker}{body}")) {
                body = "…".into();
            }
            let mut line = format!("{marker}{body}");
            if u16(&line) > MAX_DIFF_LINE_CHARS {
                line = format!("{}…", take(&line, MAX_DIFF_LINE_CHARS - 1));
            }
            if chars + u16(&line) + 1 > MAX_DIFF_FILE_CHARS {
                cut = true;
                break 'outer;
            }
            chars += u16(&line) + 1;
            lines.push(line);
        }
    }
    (lines.join("\n"), cut)
}

/// The first [n] UTF-16 units of [s], on a char boundary.
fn take(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

// The frames.

pub fn turns_frame(id: &str, ok: bool, code: Option<Code>, turns: &[Value], truncated: bool) -> Value {
    let mut m = head("thread.turns.result", id, ok, code);
    m.insert("turns".into(), Value::Array(turns.to_vec()));
    m.insert("truncated".into(), truncated.into());
    Value::Object(m)
}

pub fn turn_diff_frame(id: &str, ok: bool, code: Option<Code>, turn: &str, repo: &str, files: &[Value], truncated: bool) -> Value {
    let mut m = head("thread.turn.diff.result", id, ok, code);
    m.insert("turn".into(), turn.into());
    m.insert("repo".into(), repo.into());
    m.insert("files".into(), Value::Array(files.to_vec()));
    m.insert("truncated".into(), truncated.into());
    Value::Object(m)
}

/// Files, added and removed.
type Counts = (i64, i64, i64);

/// A turn's counts per repo, by `dir from to`: checkpoint commits never
/// change, so neither does the answer.
fn turn_counts(dir: &str, from: &str, to: &str) -> Option<Counts> {
    static KNOWN: OnceLock<Mutex<HashMap<String, Counts>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    let key = format!("{dir} {from} {to}");
    if let Some(c) = known.locked().get(&key) {
        return Some(*c);
    }
    let r = git(dir, &["diff", "--numstat", "-M", from, to]);
    if !r.ok {
        return None;
    }
    let mut c = (0, 0, 0);
    for line in r.out.split('\n') {
        if let Some((a, d, _)) = parse_numstat(line) {
            c.0 += 1;
            c.1 += a.unwrap_or(0);
            c.2 += d.unwrap_or(0);
        }
    }
    let mut known = known.locked();
    if known.len() > 4096 {
        known.clear();
    }
    known.insert(key, c);
    Some(c)
}

impl ThreadWork {
    /// `turns`: the thread's completed turns that changed a file, newest
    /// first; the oldest go first when the list will not fit the frame.
    /// [local] is a client on this machine's read (threadWork), never the
    /// phone's: led by the running turn once it has changed a file (`live`,
    /// and `running` as before, `endedAt` 0, to the working trees now), and
    /// a repo git could not read is listed `failed`, its counts 0.
    pub fn turns(&self, id: &str, thread: &str, local: bool) -> Value {
        let dir = (self.workspace_dir)().filter(|d| !d.as_os_str().is_empty());
        let (Some(dir), Some(record)) = (dir, self.record(thread)) else {
            return turns_frame(id, false, Some(Code::NotFound), &[], false);
        };
        let (mut spans, running) = turns_and_running(&dir, thread, local);
        spans.extend(running);
        let prompts = prompts(&dir, thread);
        let mut turns: Vec<Value> = Vec::new();
        let mut truncated = false;
        for (i, span) in spans.iter().enumerate().rev() {
            if turns.len() >= MAX_TURNS {
                truncated = true;
                break;
            }
            let mut repos = Vec::new();
            for (repo_dir, from, to) in &span.repos {
                let counts = TurnSpan::readable(from, to).then(|| turn_counts(repo_dir, from, to)).flatten();
                let Some((files, added, removed)) = counts else {
                    if local {
                        repos.push(json!({
                            "name": repo_name(&record, repo_dir),
                            "files": 0,
                            "added": 0,
                            "removed": 0,
                            "failed": true,
                        }));
                        if repos.len() >= 16 {
                            break;
                        }
                    }
                    continue;
                };
                if files == 0 {
                    continue;
                }
                repos.push(json!({
                    "name": repo_name(&record, repo_dir),
                    "files": files,
                    "added": added,
                    "removed": removed,
                }));
                if repos.len() >= 16 {
                    break;
                }
            }
            if repos.is_empty() {
                continue;
            }
            let prompt = fit_prompt(span.turns.iter().find_map(|t| prompts.get(t)).map(String::as_str));
            let mut turn = Map::new();
            turn.insert("id".into(), span.id().into());
            turn.insert("number".into(), (i + 1).into());
            if let Some(p) = prompt {
                turn.insert("prompt".into(), p.into());
            }
            turn.insert("startedAt".into(), span.started_at.into());
            turn.insert("endedAt".into(), span.ended_at.into());
            turn.insert("repos".into(), repos.into());
            if span.live {
                turn.insert("live".into(), true.into());
                turn.insert("running".into(), true.into());
            }
            turns.push(Value::Object(turn));
        }
        // Sized from each turn's length, so a long list is not written out
        // again for every turn it drops: a frame is its empty self, the
        // turns, and a comma between each two.
        let sizes: Vec<usize> = turns.iter().map(bytes).collect();
        let empty = |truncated| bytes(&turns_frame(id, true, None, &[], truncated));
        let (mut fits, mut total) = (turns.len(), sizes.iter().sum::<usize>());
        while fits > 0 && empty(truncated) + total + fits - 1 > TURNS_FRAME_MAX_BYTES {
            fits -= 1;
            total -= sizes[fits];
            truncated = true;
        }
        turns.truncate(fits);
        // The sum is exact; this only guards it.
        while !turns.is_empty() && bytes(&turns_frame(id, true, None, &turns, truncated)) > TURNS_FRAME_MAX_BYTES {
            turns.pop();
            truncated = true;
        }
        turns_frame(id, true, None, &turns, truncated)
    }

    /// `turnDiff`: what [turn] changed in [repo], with three lines of context.
    pub fn turn_diff(&self, id: &str, thread: &str, turn: &str, repo: &str) -> Value {
        let miss = |code| turn_diff_frame(id, false, Some(code), &fit_turn_id(turn), &fit_repo_name(repo), &[], false);
        let dir = (self.workspace_dir)().filter(|d| !d.as_os_str().is_empty());
        let (Some(dir), Some(record)) = (dir, self.record(thread)) else {
            return miss(Code::NotFound);
        };
        let Some(span) = find_turn(&dir, thread, turn, true) else {
            return miss(Code::NotFound);
        };
        let wanted = dart_trim(repo).to_lowercase();
        let Some((repo_dir, from, to)) = span.repos.iter().find(|(d, _, _)| repo_name(&record, d).to_lowercase() == wanted) else {
            return miss(Code::NotFound);
        };
        // A repo one checkpoint left out is not in the turn.
        if !TurnSpan::readable(from, to) {
            return miss(Code::NotFound);
        }
        let name = repo_name(&record, repo_dir);
        let Ok((payload, omitted)) = build_turn_diff(repo_dir, from, to) else {
            return miss(Code::Failed);
        };
        let mut files: Vec<Value> = Vec::new();
        let mut total = 0;
        let mut truncated = omitted > 0;
        for f in &payload {
            if files.len() >= MAX_TURN_DIFF_FILES {
                truncated = true;
                break;
            }
            let Some(path) = fit_relative_path(&f.path) else {
                continue;
            };
            let mut file = Map::new();
            file.insert("path".into(), path.into());
            if let Some(old) = f.old_path.as_deref().and_then(fit_relative_path) {
                file.insert("oldPath".into(), old.into());
            }
            let change = match f.change {
                Change::Added | Change::Copied => "added",
                Change::Deleted => "deleted",
                Change::Renamed => "renamed",
                Change::Modified | Change::TypeChanged => "modified",
            };
            file.insert("change".into(), change.into());
            file.insert("added".into(), f.added.unwrap_or(0).into());
            file.insert("removed".into(), f.deleted.unwrap_or(0).into());
            if f.binary {
                file.insert("binary".into(), true.into());
            }
            if f.hunks_not_loaded {
                truncated = true;
            }
            let (text, cut) = hunks_text(&f.hunks);
            if !text.is_empty() {
                let n = text.encode_utf16().count();
                if total + n <= MAX_DIFF_TOTAL_CHARS {
                    file.insert("hunks".into(), text.into());
                    total += n;
                    truncated |= cut;
                } else {
                    truncated = true;
                }
            }
            files.push(Value::Object(file));
        }
        let frame = |files: &[Value], t| turn_diff_frame(id, true, None, span.id(), &name, files, t);
        // Long lines cost more bytes than characters: drop the largest hunks
        // until the frame fits.
        while bytes(&frame(&files, truncated)) > DIFF_FRAME_MAX_BYTES {
            let mut biggest: Option<(usize, usize)> = None;
            for (i, f) in files.iter().enumerate() {
                if let Some(h) = f.get("hunks").and_then(Value::as_str) {
                    let n = h.encode_utf16().count();
                    if biggest.is_none_or(|(_, b)| n > b) {
                        biggest = Some((i, n));
                    }
                }
            }
            let Some((i, _)) = biggest else { break };
            files[i].as_object_mut().unwrap().remove("hunks");
            truncated = true;
        }
        frame(&files, truncated)
    }
}

// The checks, as the relay checks them.

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn turn(id: &str, text: &str) -> String {
        format!("{}\n", crate::thread_chat::user_turn_record("claude", text, Some(id)))
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-turn-prompts-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("t-claude.ndjson")
    }

    fn append(path: &Path, text: &str) {
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        f.write_all(text.as_bytes()).unwrap();
    }

    fn sorted(map: &HashMap<String, String>) -> Vec<(String, String)> {
        let mut all: Vec<_> = map.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
        all.sort();
        all
    }

    #[test]
    fn prompts_read_on_from_the_last_read_and_count_a_line_still_being_written() {
        let path = scratch("append");
        append(&path, &turn("a", "first"));
        append(&path, "{\"kind\":\"raw\",\"line\":\"x\"}\n");
        assert_eq!(sorted(&prompts_of(&path)), vec![("a".into(), "first".into())]);
        // A half-written line is read now and again once whole, never twice over.
        let whole = turn("b", "second");
        let (head, rest) = whole.split_at(whole.len() - 1);
        append(&path, head);
        assert_eq!(sorted(&prompts_of(&path)).len(), 2);
        append(&path, rest);
        append(&path, &turn("a", "a later record loses"));
        let read = prompts_of(&path);
        assert_eq!(read.get("a").map(String::as_str), Some("first"));
        assert_eq!(read.get("b").map(String::as_str), Some("second"));
        assert_eq!(read.len(), 2);
    }

    #[test]
    fn a_rewritten_transcript_is_read_again_from_the_start() {
        let path = scratch("rewrite");
        append(&path, &turn("a", "kept"));
        append(&path, &turn("b", "rewound away"));
        assert_eq!(prompts_of(&path).len(), 2);
        // A rewind writes it shorter; another of the same length is rewritten too.
        std::fs::write(&path, turn("a", "kept")).unwrap();
        assert_eq!(sorted(&prompts_of(&path)), vec![("a".into(), "kept".into())]);
        std::fs::write(&path, format!("{}{}", turn("c", "kept"), turn("d", "rewound away"))).unwrap();
        assert_eq!(sorted(&prompts_of(&path)), vec![("c".into(), "kept".into()), ("d".into(), "rewound away".into())]);
        std::fs::remove_file(&path).unwrap();
        assert!(prompts_of(&path).is_empty());
    }

    #[test]
    fn the_kept_transcripts_are_capped() {
        for n in 0..PROMPT_TAILS + 4 {
            let path = scratch(&format!("cap{n}"));
            append(&path, &turn("a", "words"));
            prompts_of(&path);
        }
        assert!(prompt_tails().locked().len() <= PROMPT_TAILS);
    }
}
