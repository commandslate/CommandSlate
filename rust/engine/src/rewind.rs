//! Rewind on a Chat only thread the engine runs: code back to a turn's start checkpoint, the conversation
//! back to before the operator's message, or both. A code rewind writes
//! files only: never a branch move, reset or history rewrite, and commits
//! made since stay.
//!
//! The conversation half is a `rewind` record in the transcript (a
//! `rewind_undo` puts it back). It is committed when the next turn goes
//! out: the chat is ended and its conversation id dropped, and the turn
//! carries the `rewind/replay` brief, the replay path the app falls back
//! to when the CLI cannot rewind itself.
//!
//! The undo and the bar's words are kept here, in memory, until the next
//! turn.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};

use crate::link_thread_turns::checkpoint_log;
use crate::sync::Locked;
use crate::thread_checkpoints::{self as cp, git, lane, repo_root, take, Taken, Temp};
use crate::transcript::{self, Record, RecordKind};

/// `RewindMode`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Both,
    Conversation,
    Code,
}

impl Mode {
    pub fn from_wire(v: Option<&str>) -> Option<Mode> {
        Some(match v? {
            "both" => Mode::Both,
            "conversation" => Mode::Conversation,
            "code" => Mode::Code,
            _ => return None,
        })
    }

    pub fn wire(self) -> &'static str {
        match self {
            Mode::Both => "both",
            Mode::Conversation => "conversation",
            Mode::Code => "code",
        }
    }

    pub fn restores_code(self) -> bool {
        self != Mode::Conversation
    }

    pub fn rewinds_conversation(self) -> bool {
        self != Mode::Code
    }
}

// Git: read, changed paths, preview and restore.

#[derive(Clone, Debug, Default)]
pub struct Preview {
    pub changed: Vec<String>,
    /// None when HEAD moved to a commit that does not descend from the
    /// checkpoint's (a branch switch or reset).
    pub commits_since: Option<u64>,
    pub head_moved: bool,
    pub commit_subjects: Vec<String>,
}

fn read(root: &str, commit: &str) -> Option<Taken> {
    let r = git(root, &["show", "-s", "--format=%T %P", commit], &[], None);
    if !r.ok {
        return None;
    }
    let parts: Vec<&str> = r.out.split(' ').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    let index = git(root, &["rev-parse", &format!("{}^{{tree}}", parts[1])], &[], None);
    Some(Taken {
        commit: commit.to_string(),
        tree: parts[0].to_string(),
        index_tree: if index.ok { index.out } else { parts[0].to_string() },
        head: parts.get(2).map(|h| h.to_string()),
    })
}

fn changed_between(root: &str, a: &str, b: &str) -> Vec<String> {
    if a == b {
        return Vec::new();
    }
    let (a, b) = (format!("{a}^{{tree}}"), format!("{b}^{{tree}}"));
    let r = git(root, &["diff", "--no-renames", "--name-only", "-z", &a, &b], &[], None);
    if !r.ok {
        return Vec::new();
    }
    r.raw.split('\0').filter(|s| !s.is_empty()).map(str::to_string).collect()
}

fn preview_against(root: &str, checkpoint: &Taken, now: &Taken) -> Preview {
    let changed = changed_between(root, &now.tree, &checkpoint.tree);
    let (then, head) = (checkpoint.head.as_deref(), now.head.as_deref());
    if then == head {
        return Preview { changed, commits_since: Some(0), ..Preview::default() };
    }
    let moved = |changed| Preview { changed, head_moved: true, ..Preview::default() };
    let Some(head) = head else {
        return moved(changed);
    };
    let descends = then.is_none_or(|then| git(root, &["merge-base", "--is-ancestor", then, head], &[], None).ok);
    if !descends {
        return moved(changed);
    }
    let range = then.map_or_else(|| head.to_string(), |then| format!("{then}..{head}"));
    let count = git(root, &["rev-list", "--count", &range], &[], None);
    let log = git(root, &["log", "--format=%h %s", "-n", "5", &range], &[], None);
    Preview {
        changed,
        commits_since: count.out.parse().ok(),
        head_moved: true,
        commit_subjects: if log.ok { log.out.lines().filter(|l| !l.trim().is_empty()).map(str::to_string).collect() } else { Vec::new() },
    }
}

/// What a restore did, and the state it replaced.
struct Done {
    written: usize,
    deleted: usize,
    failed: Vec<String>,
    before: Taken,
}

/// The working tree at [dir] back to [checkpoint],
/// every file that differs written and the ones it did not have deleted,
/// ignored files left alone. Index entries go back only when HEAD has not
/// moved. [undo_ref] first keeps the state being replaced.
fn restore_repo(dir: &str, checkpoint: &Taken, undo_ref: Option<&str>) -> Option<Done> {
    let lane = lane(dir);
    let _held = lane.locked();
    let root = repo_root(dir)?;
    let before = take(&root, undo_ref)?;
    let preview = preview_against(&root, checkpoint, &before);
    let (from, to) = (format!("{}^{{tree}}", before.tree), format!("{}^{{tree}}", checkpoint.tree));
    let diff = git(&root, &["diff", "--no-renames", "--name-status", "-z", &from, &to], &[], None);
    if !diff.ok {
        return None;
    }
    let (mut write, mut delete) = (Vec::new(), Vec::new());
    let fields: Vec<&str> = diff.raw.split('\0').collect();
    for pair in fields.chunks(2) {
        let [status, path] = pair else { continue };
        if status.is_empty() || path.is_empty() {
            continue;
        }
        if status.starts_with('D') {
            delete.push(path.to_string());
        } else {
            write.push(path.to_string());
        }
    }
    let mut failed = Vec::new();
    // Deleted first, so a path changing between file and directory is clear.
    for path in &delete {
        let file = Path::new(&root).join(path);
        let gone = match std::fs::symlink_metadata(&file) {
            Ok(_) => std::fs::remove_file(&file).is_ok(),
            Err(_) => true,
        };
        if !gone {
            failed.push(path.clone());
        }
        if let Some(parent) = file.parent() {
            prune_empty_parents(Path::new(&root), parent);
        }
    }
    if !write.is_empty() {
        let temp = Temp::new()?;
        let index = temp.0.join("index").to_string_lossy().into_owned();
        let env = [("GIT_INDEX_FILE", index.as_str())];
        if !git(&root, &["read-tree", &checkpoint.tree], &env, None).ok {
            return None;
        }
        // A directory where a file goes back was made by the turn, so it is gone.
        let list = format!("{}\0", write.join("\0"));
        if !git(&root, &["checkout-index", "-f", "-z", "--stdin"], &env, Some(&list)).ok {
            return None;
        }
    }
    if !preview.head_moved && !(write.is_empty() && delete.is_empty()) {
        let paths: HashSet<&str> = write.iter().chain(&delete).map(String::as_str).collect();
        restore_index_entries(&root, &checkpoint.index_tree, &paths);
    }
    Some(Done { written: write.len(), deleted: delete.len(), failed, before })
}

/// The real index's entries for [paths] set to
/// [index_tree]'s, the ones it lacks removed; nothing else changes.
fn restore_index_entries(root: &str, index_tree: &str, paths: &HashSet<&str>) -> bool {
    let listed = git(root, &["ls-tree", "-r", "-z", index_tree], &[], None);
    if !listed.ok {
        return false;
    }
    let mut entries: HashMap<&str, String> = HashMap::new();
    for record in listed.raw.split('\0') {
        let Some((meta, path)) = record.split_once('\t') else { continue };
        if !paths.contains(path) {
            continue;
        }
        let meta: Vec<&str> = meta.split(' ').collect();
        if meta.len() < 3 {
            continue;
        }
        entries.insert(path, format!("{} {}", meta[0], meta[2]));
    }
    let mut lines = String::new();
    for path in paths {
        let entry = entries.get(path).cloned().unwrap_or_else(|| format!("0 {}", "0".repeat(40)));
        lines.push_str(&format!("{entry}\t{path}\0"));
    }
    git(root, &["update-index", "-z", "--index-info"], &[], Some(&lines)).ok
}

/// Directories the restore emptied, up to (never
/// including) [root].
fn prune_empty_parents(root: &Path, dir: &Path) {
    let mut current = dir.to_path_buf();
    while current.starts_with(root) && current != root {
        let empty = std::fs::read_dir(&current).is_ok_and(|mut d| d.next().is_none());
        if !empty || std::fs::remove_dir(&current).is_err() {
            return;
        }
        let Some(parent) = current.parent() else { return };
        current = parent.to_path_buf();
    }
}

// The plan.

#[derive(Clone, Debug)]
pub struct RepoPlan {
    pub dir: String,
    pub name: String,
    checkpoint: Taken,
    pub preview: Preview,
    /// Files changed between turns since the checkpoint that the restore
    /// would overwrite.
    pub hand_edited: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub turn: String,
    pub repos: Vec<RepoPlan>,
}

impl Plan {
    pub fn file_count(&self) -> usize {
        self.repos.iter().map(|r| r.preview.changed.len()).sum()
    }

    pub fn commits_made(&self) -> bool {
        self.repos.iter().any(|r| r.preview.head_moved)
    }

    pub fn commit_count(&self) -> u64 {
        self.repos.iter().map(|r| r.preview.commits_since.unwrap_or(0)).sum()
    }

    /// `repo/path` when the thread has more than one repo.
    pub fn hand_edited(&self) -> Vec<String> {
        let many = self.repos.len() > 1;
        self.repos.iter().flat_map(|r| r.hand_edited.iter().map(move |p| if many { format!("{}/{p}", r.name) } else { p.clone() })).collect()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "turnId": self.turn,
            "files": self.file_count(),
            "commitsMade": self.commits_made(),
            "commitCount": self.commit_count(),
            // Whether every repo's count is known: HEAD moved off the line otherwise.
            "commitsCounted": self.repos.iter().all(|r| r.preview.commits_since.is_some()),
            "handEdited": self.hand_edited(),
            "repos": self.repos.iter().map(|r| json!({
                "name": r.name,
                "files": r.preview.changed.len(),
                "commitSubjects": r.preview.commit_subjects,
            })).collect::<Vec<_>>(),
        })
    }
}

fn leaf(dir: &str) -> String {
    dir.split(['/', '\\']).rfind(|s| !s.is_empty()).unwrap_or(dir).to_string()
}

fn field<'a>(entry: &'a Value, key: &str) -> &'a str {
    entry.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn start_of(entries: &[Value], turn: &str) -> Option<usize> {
    entries.iter().position(|e| field(e, "turn") == turn && field(e, "phase") == "start")
}

/// The turns with a start checkpoint, for marking the messages they began.
pub fn checkpointed_turns(workspace_dir: &Path, thread_id: &str) -> HashSet<String> {
    type Cache = std::collections::HashMap<PathBuf, (Option<(u64, Option<std::time::SystemTime>)>, HashSet<String>)>;
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Cache>> = std::sync::OnceLock::new();
    let path = checkpoint_log(workspace_dir, thread_id);
    let stamp = std::fs::metadata(&path).ok().map(|m| (m.len(), m.modified().ok()));
    let cache = CACHE.get_or_init(Default::default);
    if let Some((s, turns)) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&path) {
        if *s == stamp {
            return turns.clone();
        }
    }
    let turns: HashSet<String> = if stamp.is_some() {
        cp::load(&path).iter().filter(|e| field(e, "phase") == "start").map(|e| field(e, "turn").to_string()).collect()
    } else {
        HashSet::new()
    };
    let mut guard = cache.lock().unwrap_or_else(|e| e.into_inner());
    if guard.len() > 128 {
        guard.clear();
    }
    guard.insert(path, (stamp, turns.clone()));
    turns
}

/// The files changed since the thread's last turn started, `repo/path`
/// when it has more than one repo; empty with no checkpoint.
pub fn last_turn_files(workspace_dir: &Path, thread_id: &str) -> Vec<String> {
    let entries = cp::load(&checkpoint_log(workspace_dir, thread_id));
    let Some(turn) = entries.iter().rev().find(|e| field(e, "phase") == "start").map(|e| field(e, "turn").to_string()) else {
        return Vec::new();
    };
    let Some(plan) = plan(workspace_dir, thread_id, &turn) else { return Vec::new() };
    let many = plan.repos.len() > 1;
    plan.repos.iter().flat_map(|r| r.preview.changed.iter().map(move |p| if many { format!("{}/{p}", r.name) } else { p.clone() })).collect()
}

/// Files [dir] changed between turns after the entry at [from].
fn hand_edits(root: &str, dir: &str, entries: &[Value], from: usize, turn_open: bool) -> Vec<String> {
    let mut found: HashSet<String> = HashSet::new();
    let mut known_end: Option<String> = None;
    for e in &entries[from + 1..] {
        let Some(commit) = e.get("repos").and_then(|r| r.get(dir)).and_then(Value::as_str) else {
            known_end = None;
            continue;
        };
        match field(e, "phase") {
            "start" => {
                if let Some(end) = &known_end {
                    found.extend(changed_between(root, end, commit));
                }
                known_end = None;
            }
            "end" => known_end = Some(commit.to_string()),
            _ => {
                if let Some(end) = &known_end {
                    found.extend(changed_between(root, end, commit));
                }
                known_end = Some(commit.to_string());
            }
        }
    }
    // Up to now, unless a turn is running: its edits are the agent's.
    if let (Some(end), false) = (&known_end, turn_open) {
        let now = {
            let lane = lane(dir);
            let _held = lane.locked();
            take(root, None)
        };
        if let Some(now) = now {
            found.extend(changed_between(root, end, &now.tree));
        }
    }
    let mut found: Vec<String> = found.into_iter().collect();
    found.sort();
    found
}

/// What a code rewind to just before [turn] would do, or None when the turn
/// has no start checkpoint.
pub fn plan(workspace_dir: &Path, thread_id: &str, turn: &str) -> Option<Plan> {
    let entries = cp::load(&checkpoint_log(workspace_dir, thread_id));
    let at = start_of(&entries, turn)?;
    let open = cp::turn_open(workspace_dir, thread_id);
    let mut repos = Vec::new();
    let start = entries[at].get("repos").and_then(Value::as_object).cloned().unwrap_or_default();
    for (dir, commit) in start {
        let Some(commit) = commit.as_str() else { continue };
        let Some(root) = repo_root(&dir) else { continue };
        let Some(checkpoint) = read(&root, commit) else { continue };
        let now = {
            let lane = lane(&dir);
            let _held = lane.locked();
            take(&root, None)
        };
        let Some(now) = now else { continue };
        let preview = preview_against(&root, &checkpoint, &now);
        let changed: HashSet<&String> = preview.changed.iter().collect();
        let hand_edited = hand_edits(&root, &dir, &entries, at, open).into_iter().filter(|p| changed.contains(p)).collect();
        repos.push(RepoPlan { name: leaf(&dir), dir, checkpoint, preview, hand_edited });
    }
    Some(Plan { turn: turn.to_string(), repos })
}

// Restore and undo.

#[derive(Clone, Debug)]
struct CodeUndo {
    before: Vec<(String, Taken)>,
    cut: Vec<Value>,
    mark: Option<Value>,
}

/// `RewindNotice`: what the bar says, and what Undo puts back.
#[derive(Clone, Debug)]
pub struct Notice {
    pub mode: Mode,
    pub files: usize,
    pub commits_kept: bool,
    pub commit_count: u64,
    pub failed_repos: Vec<String>,
    code: Option<CodeUndo>,
    conversation: bool,
}

impl Notice {
    pub fn to_json(&self) -> Value {
        json!({
            "mode": self.mode.wire(),
            "files": self.files,
            "commitsKept": self.commits_kept,
            "commitCount": self.commit_count,
            "failedRepos": self.failed_repos,
            "canUndo": true,
        })
    }
}

fn notices() -> &'static Mutex<HashMap<PathBuf, Notice>> {
    static NOTICES: OnceLock<Mutex<HashMap<PathBuf, Notice>>> = OnceLock::new();
    NOTICES.get_or_init(Default::default)
}

/// The bar a rewind left on [thread_id], until the next turn goes out.
pub fn notice(workspace_dir: &Path, thread_id: &str) -> Option<Notice> {
    notices().locked().get(&checkpoint_log(workspace_dir, thread_id)).cloned()
}

/// The bar closed (its ×, or the next message): from here the rewind stays.
pub fn dismiss(workspace_dir: &Path, thread_id: &str) {
    notices().locked().remove(&checkpoint_log(workspace_dir, thread_id));
}

/// What the restore did, for the bar.
pub struct Restored {
    pub files: usize,
    pub commits_kept: bool,
    pub failed_repos: Vec<String>,
    undo: CodeUndo,
}

/// Every repo back to [plan]'s checkpoint, the
/// later turns out of the log (an undo puts them back) and a mark of the
/// state left, so a later rewind can tell hand edits from it.
pub fn restore(workspace_dir: &Path, thread_id: &str, plan: &Plan) -> Restored {
    let stamp = chrono::Utc::now().timestamp_micros();
    let undo_ref = cp::checkpoint_ref(thread_id, &format!("undo-{stamp}"));
    let (mut before, mut failed, mut files) = (Vec::new(), Vec::new(), 0);
    for repo in &plan.repos {
        match restore_repo(&repo.dir, &repo.checkpoint, Some(&undo_ref)) {
            None => failed.push(repo.name.clone()),
            Some(done) => {
                files += done.written + done.deleted;
                if !done.failed.is_empty() {
                    failed.push(repo.name.clone());
                }
                before.push((repo.dir.clone(), done.before));
            }
        }
    }
    let file = checkpoint_log(workspace_dir, thread_id);
    let cut = {
        let lane = lane(&file.to_string_lossy());
        let _held = lane.locked();
        let mut entries = cp::load(&file);
        let cut = match start_of(&entries, &plan.turn) {
            Some(at) => entries.split_off(at + 1),
            None => Vec::new(),
        };
        cp::save(&file, thread_id, entries);
        cut
    };
    cp::open_turns().locked().remove(&file);
    let dirs: Vec<String> = plan.repos.iter().map(|r| r.dir.clone()).collect();
    let mark = cp::record(workspace_dir, thread_id, &format!("rewind-{stamp}"), "mark", &dirs);
    Restored { files, commits_kept: plan.commits_made(), failed_repos: failed, undo: CodeUndo { before, cut, mark } }
}

/// False when a repo could not be put back.
fn undo_code(workspace_dir: &Path, thread_id: &str, undo: &CodeUndo) -> bool {
    let mut ok = true;
    for (dir, state) in &undo.before {
        if restore_repo(dir, state, None).is_none() {
            ok = false;
        }
    }
    let file = checkpoint_log(workspace_dir, thread_id);
    let lane = lane(&file.to_string_lossy());
    let _held = lane.locked();
    let mut entries = cp::load(&file);
    if let Some(mark) = &undo.mark {
        if let Some(at) = entries.iter().rposition(|e| e == mark) {
            entries.remove(at);
        }
    }
    entries.extend(undo.cut.iter().cloned());
    cp::save(&file, thread_id, entries);
    ok
}

// The conversation.

fn records(transcript_text: &str) -> Vec<Record> {
    transcript_text.lines().filter_map(Record::try_parse).collect()
}

/// The operator's turn [turn] as the chat shows it, when a rewind can go
/// back to it: not hidden by an earlier rewind, and not a relay.
pub fn rewindable_text(transcript_text: &str, turn: &str) -> Option<String> {
    let records = records(transcript_text);
    let hidden = transcript::rewound(&records);
    records
        .iter()
        .zip(&hidden)
        .rev()
        .find(|(r, h)| !**h && r.kind == RecordKind::Turn && !r.is_relay() && r.id.as_deref() == Some(turn))
        .and_then(|(r, _)| r.text.clone())
}

pub fn rewind_record(provider: &str, turn: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": crate::threads::dart_utc_now(),
        "provider": provider,
        "kind": "rewind",
        "id": turn,
    }))
}

pub fn rewind_undo_record(provider: &str) -> String {
    crate::protocol::dart_json(&json!({
        "v": 1,
        "ts": crate::threads::dart_utc_now(),
        "provider": provider,
        "kind": "rewind_undo",
    }))
}

pub(crate) const REPLAY_MAX_CHARS: usize = 24000;

/// A hand-off transcript of (role, text) turns.
pub(crate) fn hand_off_transcript(turns: &[(&str, &str)], max_chars: usize) -> String {
    let mut buf = String::new();
    for (role, text) in turns {
        let text = text.trim();
        if text.is_empty() {
            continue;
        }
        if !buf.is_empty() {
            buf.push('\n');
        }
        buf.push_str(&format!("{role}:\n{text}\n"));
    }
    // Trims the transcript's tail, in UTF-16 units.
    let trimmed = buf.trim();
    let units: Vec<u16> = trimmed.encode_utf16().collect();
    if units.len() <= max_chars {
        return trimmed.to_string();
    }
    String::from_utf16_lossy(&units[units.len() - max_chars..])
}

/// The chat as it now reads, as a hand-off transcript for a fresh session:
/// empty when nothing was said.
pub(crate) fn replay_transcript(provider: &str, transcript_text: &str) -> String {
    let Some(chat) = crate::team::project_desk_chat(provider, transcript_text, None, Vec::new()) else {
        return String::new();
    };
    let turns: Vec<(&str, &str)> = chat
        .messages
        .iter()
        .filter_map(|m| {
            let extra = |key: &str| chat.extras.get(&m.id).is_some_and(|e| e.contains_key(key));
            let role = match m.kind {
                crate::link_chat::Kind::User => "Operator",
                // A fork's starting mark is the board's note to the operator.
                crate::link_chat::Kind::Relay if extra("forkedFrom") || extra("handoff") => return None,
                crate::link_chat::Kind::Relay if extra("brought") => "Brought in by the operator",
                crate::link_chat::Kind::Relay => "Board",
                crate::link_chat::Kind::Assistant => "You",
                _ => return None,
            };
            Some((role, m.text.as_str()))
        })
        .collect();
    hand_off_transcript(&turns, REPLAY_MAX_CHARS)
}

/// The rewind replay brief for the chat as it now reads: None when the
/// rewind went back to the first message.
pub fn replay_brief(provider: &str, transcript_text: &str) -> Option<String> {
    let transcript = replay_transcript(provider, transcript_text);
    if transcript.is_empty() {
        return None;
    }
    Some(crate::thread_brief::render("rewind/replay", &[("transcript", &transcript)]))
}

/// Whether [transcript_text] ends on a rewind no turn has committed yet.
pub fn pending(transcript_text: &str) -> bool {
    transcript::pending_rewind(&records(transcript_text))
}

/// What the next turn carries ahead of its own words.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Ahead {
    /// The conversation ends on a rewind this turn commits.
    pub rewound: bool,
    /// The briefs, in the order they go.
    pub briefs: Vec<String>,
}

/// What the next turn of the [provider] chat at [path] carries: the replay a
/// rewind or a fork's first turn needs, and what the operator brought in.
/// Read from the end of the transcript, and whole only when a rewind, fork or
/// handoff is waiting on the turn.
pub fn ahead(provider: &str, path: &Path) -> Ahead {
    if let Some(records) = transcript::since_operator(path) {
        let briefs = crate::brought::brief(&crate::brought::pending_in(records)).into_iter().collect();
        return Ahead { rewound: false, briefs };
    }
    ahead_of(provider, &std::fs::read_to_string(path).unwrap_or_default())
}

fn ahead_of(provider: &str, transcript_text: &str) -> Ahead {
    if pending(transcript_text) {
        // The replay reads the conversation as it stands, what was brought in with it.
        return Ahead { rewound: true, briefs: replay_brief(provider, transcript_text).into_iter().collect() };
    }
    let replay = crate::thread_fork::replay_brief(provider, transcript_text);
    let brought = crate::brought::brief(&crate::brought::pending(transcript_text));
    Ahead { rewound: false, briefs: replay.into_iter().chain(brought).collect() }
}

// The whole rewind.

/// Why a rewind was not done, worded for the operator.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    NoCheckpoint,
    NotRewindable,
    Transcript(String),
}

/// Rewinds [target]'s code and/or conversation to just before [turn]. The
/// caller has checked no turn is running. Returns the bar and the message's
/// words to put back in the composer (the conversation half only).
pub fn rewind(workspace_dir: &Path, target: &crate::threads::ChatTarget, turn: &str, mode: Mode) -> Result<(Notice, Option<String>), Refusal> {
    let thread_id = &target.thread_id;
    let text = std::fs::read_to_string(target.transcript()).unwrap_or_default();
    let words = if mode.rewinds_conversation() { Some(rewindable_text(&text, turn).ok_or(Refusal::NotRewindable)?) } else { None };
    let restored = if mode.restores_code() {
        let plan = plan(workspace_dir, thread_id, turn).ok_or(Refusal::NoCheckpoint)?;
        Some((restore(workspace_dir, thread_id, &plan), plan.commit_count()))
    } else {
        None
    };
    if words.is_some() {
        crate::threads::append_record(target, &rewind_record(&target.provider, turn)).map_err(|e| Refusal::Transcript(e.to_string()))?;
    }
    let notice = Notice {
        mode,
        files: restored.as_ref().map_or(0, |(r, _)| r.files),
        commits_kept: restored.as_ref().is_some_and(|(r, _)| r.commits_kept),
        commit_count: restored.as_ref().map_or(0, |(_, n)| *n),
        failed_repos: restored.as_ref().map(|(r, _)| r.failed_repos.clone()).unwrap_or_default(),
        code: restored.map(|(r, _)| r.undo),
        conversation: words.is_some(),
    };
    notices().locked().insert(checkpoint_log(workspace_dir, thread_id), notice.clone());
    Ok((notice, words))
}

/// The bar's Undo: the code put back and the conversation's rewind undone.
/// None when there is nothing to undo; false when a repo could not be put back.
pub fn undo(workspace_dir: &Path, target: &crate::threads::ChatTarget) -> Option<bool> {
    let notice = notices().locked().remove(&checkpoint_log(workspace_dir, &target.thread_id))?;
    let mut ok = true;
    if let Some(code) = &notice.code {
        ok = undo_code(workspace_dir, &target.thread_id, code);
    }
    if notice.conversation && crate::threads::append_record(target, &rewind_undo_record(&target.provider)).is_err() {
        ok = false;
    }
    Some(ok)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::threads::ChatTarget;
    use std::process::Command;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-rewind-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sh(dir: &Path, args: &[&str]) -> String {
        let out = Command::new("git").args(["-c", "user.name=T", "-c", "user.email=t@example.com"]).args(args).current_dir(dir).output().unwrap();
        assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    }

    fn repo(dir: &Path) -> String {
        std::fs::create_dir_all(dir).unwrap();
        sh(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        sh(dir, &["add", "-A"]);
        sh(dir, &["commit", "-q", "-m", "first"]);
        dir.to_string_lossy().into_owned()
    }

    fn target(ws: &Path) -> ChatTarget {
        ChatTarget { thread_id: "t-1".into(), thread_dir: ws.join("threads").join("t-1"), provider: "claude".into() }
    }

    fn turn(target: &ChatTarget, id: &str, text: &str) {
        crate::threads::append_record(target, &crate::thread_chat::user_turn_record("claude", text, Some(id))).unwrap();
    }

    /// The tail read gives the next turn what a read of the whole transcript
    /// would, whatever order the records came in and however long they are.
    #[test]
    fn what_a_turn_carries_is_the_same_read_from_the_end_as_whole() {
        let ws = scratch("ahead");
        std::fs::create_dir_all(&ws).unwrap();
        let path = ws.join("chat.ndjson");
        let side = crate::brought::Source::SideChat { id: "s-1", title: "Side" };
        let raw = |n: usize| json!({"v": 1, "provider": "claude", "kind": "raw", "line": "é".repeat(n)}).to_string();
        let mut seed = 7u64;
        let mut pick = |n: u64| {
            seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (seed >> 33) % n
        };
        let (mut rewound, mut carried, mut from_the_end) = (0, 0, 0);
        for round in 0..400 {
            let mut text = String::new();
            for i in 0..pick(14) {
                let line = match pick(12) {
                    0..=2 => crate::thread_chat::user_turn_record("claude", &format!("ask {i}"), Some(&format!("u-{}", pick(4)))),
                    3 => crate::threads::relay_turn_line("claude", "relayed", "2026-12-05T10:00:00.000Z"),
                    4 => json!({"v": 1, "provider": "claude", "kind": "turn_end"}).to_string(),
                    5 => rewind_record("claude", &format!("u-{}", pick(4))),
                    6 => rewind_undo_record("claude"),
                    7 | 8 => crate::brought::record("claude", &side, &format!("answer {i}")),
                    9 if pick(3) == 0 => crate::thread_fork::marker("claude", "t-0", "Parent", "u-1"),
                    // Some past the first read from the end, some past the second.
                    10 if round % 8 == 0 => raw(150_000 * (1 + pick(3) as usize)),
                    _ => raw(20),
                };
                text.push_str(&line);
                text.push_str(if pick(5) == 0 { "\r\n" } else { "\n" });
            }
            if pick(4) == 0 {
                text.push_str("{\"v\":1,\"kind\":\"turn\",\"te");
            }
            std::fs::write(&path, &text).unwrap();
            let whole = ahead_of("claude", &text);
            assert_eq!(ahead("claude", &path), whole, "{}", text.chars().take(4000).collect::<String>());
            rewound += usize::from(whole.rewound);
            carried += usize::from(!whole.briefs.is_empty());
            from_the_end += usize::from(transcript::since_operator(&path).is_some());
        }
        assert!(rewound > 10 && carried > 50 && from_the_end > 100, "{rewound} {carried} {from_the_end}");
        assert_eq!(ahead("claude", &ws.join("none.ndjson")), Ahead::default());
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn code_goes_back_to_the_turns_start_and_undo_puts_it_back() {
        let ws = scratch("code");
        let app = repo(&ws.join("app"));
        let read = |p: &str| std::fs::read_to_string(Path::new(&app).join(p)).ok();

        cp::turn_started(&ws, "t-1", "u-1", vec![app.clone()]);
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        std::fs::create_dir_all(Path::new(&app).join("new/deep")).unwrap();
        std::fs::write(Path::new(&app).join("new/deep/b.txt"), "b\n").unwrap();
        cp::turn_ended(&ws, "t-1");
        // The operator's own edit between turns.
        std::fs::write(Path::new(&app).join("a.txt"), "by hand\n").unwrap();

        let plan = plan(&ws, "t-1", "u-1").unwrap();
        assert_eq!(plan.file_count(), 2);
        assert_eq!(plan.hand_edited(), ["a.txt"]);
        assert!(!plan.commits_made());

        let t = target(&ws);
        let (notice, words) = rewind(&ws, &t, "u-1", Mode::Code).unwrap();
        assert_eq!(words, None);
        assert_eq!(notice.files, 2);
        assert_eq!(read("a.txt").as_deref(), Some("one\n"));
        assert!(!Path::new(&app).join("new").exists());
        assert_eq!(sh(Path::new(&app), &["status", "--porcelain"]), "");
        // The turn left the log; a mark stands after its start.
        let phases: Vec<String> = cp::load(&checkpoint_log(&ws, "t-1")).iter().map(|e| field(e, "phase").to_string()).collect();
        assert_eq!(phases, ["start", "mark"]);

        assert_eq!(undo(&ws, &t), Some(true));
        assert_eq!(read("a.txt").as_deref(), Some("by hand\n"));
        assert_eq!(read("new/deep/b.txt").as_deref(), Some("b\n"));
        let phases: Vec<String> = cp::load(&checkpoint_log(&ws, "t-1")).iter().map(|e| field(e, "phase").to_string()).collect();
        assert_eq!(phases, ["start", "end"]);
        assert_eq!(undo(&ws, &t), None);
    }

    #[test]
    fn commits_since_stay_and_are_counted() {
        let ws = scratch("commits");
        let app = repo(&ws.join("app"));
        cp::turn_started(&ws, "t-1", "u-1", vec![app.clone()]);
        std::fs::write(Path::new(&app).join("a.txt"), "two\n").unwrap();
        sh(Path::new(&app), &["commit", "-qam", "agent"]);
        cp::turn_ended(&ws, "t-1");
        let plan = plan(&ws, "t-1", "u-1").unwrap();
        assert!(plan.commits_made());
        assert_eq!(plan.commit_count(), 1);
        let head = sh(Path::new(&app), &["rev-parse", "HEAD"]);
        let t = target(&ws);
        rewind(&ws, &t, "u-1", Mode::Code).unwrap();
        // The branch stays; the file is back, as an uncommitted change.
        assert_eq!(sh(Path::new(&app), &["rev-parse", "HEAD"]), head);
        assert_eq!(std::fs::read_to_string(Path::new(&app).join("a.txt")).unwrap(), "one\n");
        assert_eq!(sh(Path::new(&app), &["status", "--porcelain"]), "M a.txt");
    }

    #[test]
    fn the_conversation_hides_from_the_message_and_a_turn_commits_it() {
        let ws = scratch("conversation");
        let t = target(&ws);
        turn(&t, "u-1", "first ask");
        turn(&t, "u-2", "second ask");
        let text = || std::fs::read_to_string(t.transcript()).unwrap();
        assert_eq!(rewind(&ws, &t, "u-9", Mode::Conversation).unwrap_err(), Refusal::NotRewindable);
        // No checkpoint: code is refused, before anything is written.
        assert_eq!(rewind(&ws, &t, "u-2", Mode::Both).unwrap_err(), Refusal::NoCheckpoint);
        assert!(!pending(&text()));

        let (notice, words) = rewind(&ws, &t, "u-2", Mode::Conversation).unwrap();
        assert_eq!(words.as_deref(), Some("second ask"));
        assert!(notice.conversation);
        assert!(pending(&text()));
        assert_eq!(rewindable_text(&text(), "u-2"), None);
        let brief = replay_brief("claude", &text()).unwrap();
        assert!(brief.contains("Operator:\nfirst ask"), "{brief}");
        assert!(!brief.contains("second ask"), "{brief}");

        assert_eq!(undo(&ws, &t), Some(true));
        assert!(!pending(&text()));
        assert_eq!(rewindable_text(&text(), "u-2").as_deref(), Some("second ask"));

        rewind(&ws, &t, "u-1", Mode::Conversation).unwrap();
        assert!(pending(&text()));
        // Back to the first message: nothing to replay.
        assert_eq!(replay_brief("claude", &text()), None);
        turn(&t, "u-3", "again");
        assert!(!pending(&text()));
    }
}
