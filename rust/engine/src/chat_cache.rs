// A thread chat's projection kept between reads, so a long transcript is
// parsed once and then folded only where it grew (`readThreadChat`, the
// watch's pushes, `readThreadChatMessage`, `findInThreadChat`).
//
// Each cache holds its transcript's byte offset (whole lines only), the
// bytes just before it, and the live session's lines it folded ahead of the
// transcript. Anything a fold cannot carry on from - the file shrank or was
// replaced, a rewind or its undo came in, a record landed between live lines
// folded ahead of it, another session or the roots changed - builds it again
// from the whole file, under a new epoch. Within an epoch every message has
// the version it last changed at, so a client that holds version N is sent
// only what moved after it.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::link_chat::{Kind, Message, Root};
use crate::protocol::Line;
use crate::team::{DeskFold, DeskPeek};
use crate::transcript::{Record, RecordKind};

/// A cache no reader has asked for in this long goes; until then [BUDGET]
/// bounds what they all hold.
pub const IDLE: Duration = Duration::from_secs(30 * 60);
/// The most transcripts kept at once; the least recently read go first.
const KEPT: usize = 64;
/// The bytes before the offset compared to tell a grown file from a new one.
const SEAM: u64 = 64;

/// Epochs start from the clock so one engine's never repeat another's: a
/// client keeps an epoch across an engine restart and must not catch up
/// against a different fold that happens to share its number. Kept under
/// 2^53 so JavaScript reads it exactly.
static EPOCHS: AtomicU64 = AtomicU64::new(0);

fn next_epoch() -> u64 {
    let _ = EPOCHS.compare_exchange(0, chrono::Utc::now().timestamp_millis().max(1) as u64 * 1000, Ordering::Relaxed, Ordering::Relaxed);
    EPOCHS.fetch_add(1, Ordering::Relaxed)
}

/// The live session as a fold sees it.
pub struct Live<'a> {
    pub sid: &'a str,
    pub lines: &'a [Line],
    /// The engine writes this session's lines into the transcript itself, a
    /// moment after they come: they are folded from there, not ahead of it.
    pub recorded_here: bool,
}

/// The live session's lines a fold asked for, copied out of its buffer.
pub struct Fetched {
    pub sid: String,
    /// Only the lines after the seq the fold named, and none at all when the
    /// engine records the session itself: a buffer holds megabytes.
    pub lines: Vec<Line>,
    pub recorded_here: bool,
}

impl Fetched {
    pub fn live(&self) -> Live<'_> {
        Live { sid: &self.sid, lines: &self.lines, recorded_here: self.recorded_here }
    }
}

/// How a fold gets the live session's lines: given, for the session's id,
/// the seq after which it needs them (None: all of them), the session as
/// it is now, or None when nothing runs.
pub type Fetch<'a> = dyn Fn(&dyn Fn(&str) -> Option<i64>) -> Option<Fetched> + 'a;

pub struct ChatCache {
    path: PathBuf,
    provider: String,
    roots: Vec<Root>,
    /// Folded as a thread's desk chat is (thoughts and tool output kept), or
    /// as a teammate's.
    full: bool,
    fold: DeskFold,
    offset: u64,
    seam: Vec<u8>,
    file_id: Option<(u64, u64)>,
    mtime: Option<std::time::SystemTime>,
    /// Which build of the projection this is; versions count within it.
    pub epoch: u64,
    pub version: u64,
    /// By message: the version it last changed at.
    changed: Vec<u64>,
    index: HashMap<String, usize>,
    /// Where each turn starts: 0, then every operator or relay message.
    turn_starts: Vec<usize>,
    /// The live session's last line the transcript has.
    recorded: Option<(String, i64)>,
    /// The live session's last line folded ahead of the transcript.
    ahead: Option<(String, i64)>,
    /// The streamed text with no finished message yet, after the fold's own.
    tail: Vec<Message>,
    tail_version: u64,
    /// Messages that went (a streamed tail its finished message replaced), by version.
    removed: Vec<(u64, String)>,
    /// The chat's newest `system/init`, parsed: what chatInfo says of its
    /// session, agents and servers. Its commands are `slash_commands`.
    slash_init_json: Option<Value>,
    /// The slash command names the chat last reported.
    slash_commands: Vec<String>,
    /// `slash_commands` is its session's whole list, which that session's
    /// later `system/init` names do not replace.
    slash_complete: bool,
    /// The session whose report `slash_commands` is.
    slash_session: Option<String>,
    /// The newest account report from Claude Code's `initialize` response.
    account: Option<crate::chat::event::CliAccountInfo>,
    /// The newest todo list reported in the chat.
    todos: Vec<(String, &'static str)>,
    /// About what the messages hold, for the budget all caches share.
    bytes: usize,
    last_used: Instant,
}

fn file_id(meta: &std::fs::Metadata) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((meta.dev(), meta.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        None
    }
}

fn opens_turn(m: &Message) -> bool {
    matches!(m.kind, Kind::User | Kind::Relay)
}

impl ChatCache {
    /// The chat of [path] built from the whole file. None for a provider the
    /// projector has no parser for.
    pub fn build(path: &Path, provider: &str, roots: Vec<Root>, live: Option<&Live<'_>>, now: i64) -> Option<ChatCache> {
        let given = |_: &dyn Fn(&str) -> Option<i64>| {
            live.map(|l| Fetched { sid: l.sid.to_string(), lines: l.lines.to_vec(), recorded_here: l.recorded_here })
        };
        Self::build_as(path, provider, roots, true, &given, now)
    }

    /// [ChatCache::build], asking [fetch] for only the live lines the
    /// transcript does not hold.
    pub fn build_fetching(path: &Path, provider: &str, roots: Vec<Root>, fetch: &Fetch<'_>, now: i64) -> Option<ChatCache> {
        Self::build_as(path, provider, roots, true, fetch, now)
    }

    /// [ChatCache::build_fetching], folded with [full] as [DeskFold::new]
    /// takes it.
    pub fn build_as(path: &Path, provider: &str, roots: Vec<Root>, full: bool, fetch: &Fetch<'_>, now: i64) -> Option<ChatCache> {
        let fold = DeskFold::new(provider, roots.clone(), full, true)?;
        let mut cache = ChatCache {
            path: path.to_path_buf(),
            provider: provider.to_string(),
            roots,
            full,
            fold,
            offset: 0,
            seam: Vec::new(),
            file_id: None,
            mtime: None,
            epoch: next_epoch(),
            version: 1,
            changed: Vec::new(),
            index: HashMap::new(),
            turn_starts: vec![0],
            recorded: None,
            ahead: None,
            tail: Vec::new(),
            tail_version: 1,
            removed: Vec::new(),
            slash_init_json: None,
            slash_commands: Vec::new(),
            slash_complete: false,
            slash_session: None,
            account: None,
            todos: Vec::new(),
            bytes: 0,
            last_used: Instant::now(),
        };
        let bytes = std::fs::read(path).unwrap_or_default();
        let meta = std::fs::metadata(path).ok();
        cache.file_id = meta.as_ref().and_then(file_id);
        cache.mtime = meta.as_ref().and_then(|m| m.modified().ok());
        let whole = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        let text = String::from_utf8_lossy(&bytes[..whole]);
        let records: Vec<Record> = crate::transcript::parse_all(&text);
        // The file's bytes go before the fold grows beside the records.
        drop(text);
        cache.set_offset(&bytes[..whole]);
        drop(bytes);
        let fetched = fetch(&|sid| crate::team::recorded_seq(&records, sid));
        let live = fetched.as_ref().map(Fetched::live);
        if let Some(live) = &live {
            cache.recorded = crate::team::recorded_seq(&records, live.sid).map(|s| (live.sid.to_string(), s));
        }
        // Two passes over the same records that share nothing else, side by side.
        let mut fold = std::mem::replace(&mut cache.fold, DeskFold::new(provider, Vec::new(), full, true)?);
        std::thread::scope(|scope| {
            scope.spawn(|| fold.records(&records));
            cache.note(&records);
        });
        cache.fold = fold;
        drop(records);
        cache.live(live.as_ref(), now);
        cache.index_new(0);
        let _ = cache.fold.take_touched();
        cache.refresh_tail();
        cache.bytes = cache.weigh();
        Some(cache)
    }

    /// About how many bytes the messages hold: their words, diffs and output.
    fn weigh(&self) -> usize {
        let weigh = |m: &Message| 96 + m.id.len() + m.text.len() + m.detail.len() + m.diff.len() + m.result.len();
        self.fold.messages().iter().chain(&self.tail).map(weigh).sum()
    }

    /// The seq after which a fold needs session [sid]'s live lines: what the
    /// transcript or the lines folded ahead already hold. None: all of them.
    fn live_after(&self, sid: &str) -> Option<i64> {
        let recorded = self.recorded.as_ref().filter(|(s, _)| s == sid).map(|(_, q)| *q);
        let ahead = self.ahead.as_ref().filter(|(s, _)| s == sid).map(|(_, q)| *q);
        recorded.max(ahead)
    }

    /// What the reply reads from the records beside the messages.
    fn note(&mut self, records: &[Record]) {
        // A handoff carries everything before it over from other harnesses,
        // an earlier stint on this one among them: what the chat says of its
        // session, commands and account starts over after the newest.
        let stint = records.iter().rposition(|r| r.kind == RecordKind::Handoff).map(|at| at + 1);
        if stint.is_some() {
            self.slash_init_json = None;
            self.slash_commands.clear();
            self.slash_complete = false;
            self.slash_session = None;
            self.account = None;
        }
        let provider = self.provider.clone();
        let own = || {
            records[stint.unwrap_or(0)..]
                .iter()
                .rev()
                .filter(|r| r.provider.is_empty() || r.provider == provider)
                .filter_map(|r| Some((r.sid.as_deref(), r.line.as_deref()?)))
        };
        self.take_reports(own().filter(|(_, l)| crate::chat::slash::reports_commands(l)).map(|(sid, l)| (sid, std::borrow::Cow::Borrowed(l))));
        let account = own()
            .filter(|(_, l)| crate::chat::slash::answers_initialize(l.as_bytes()))
            .find_map(|(_, l)| crate::chat::slash::last_account("", &[l.to_string()]));
        if let Some(account) = account {
            self.account = Some(account);
        }
        let todos = records
            .iter()
            .rev()
            .filter_map(|r| r.line.as_deref())
            .filter(|l| l.contains("TodoWrite") || l.contains("plan") || l.contains("odo"))
            .find_map(|l| {
                let items = crate::chat::slash::last_todos("", &[l.to_string()]);
                (!items.is_empty()).then_some(items)
            });
        if let Some(todos) = todos {
            self.todos = todos;
        }
    }

    /// Takes what [lines], newest first, report of the chat's commands: the
    /// newest `system/init`, and the newest session's whole list. Only a
    /// session that has given no whole list gives a `system/init`'s names
    /// instead, so the list does not move between the two within a session,
    /// and a new session's word replaces the last one's either way. Each line
    /// comes with the session that wrote it.
    fn take_reports<'a>(&mut self, lines: impl Iterator<Item = (Option<&'a str>, std::borrow::Cow<'a, str>)>) {
        let (mut init, mut whole, mut named) = (None, None, None);
        // The session of the newest report: an older one's lists are not the chat's any more.
        let mut newest: Option<Option<String>> = None;
        for (sid, line) in lines {
            let Some(report) = crate::chat::slash::report_in(&line) else {
                continue;
            };
            let same = newest.get_or_insert_with(|| sid.map(str::to_string)).as_deref() == sid;
            if init.is_none() {
                init = report.init;
            }
            if same {
                let held = if report.complete { &mut whole } else { &mut named };
                if held.is_none() {
                    *held = Some(report.names);
                }
            }
            // An older session is read only as far as its `system/init`, for chatInfo.
            if init.is_some() && (whole.is_some() || !same) {
                break;
            }
        }
        let Some(session) = newest else { return };
        if let Some(names) = whole {
            self.slash_commands = names;
            self.slash_complete = true;
        } else if let Some(names) = named.filter(|_| !self.slash_complete || self.slash_session != session) {
            self.slash_commands = names;
            self.slash_complete = false;
        }
        self.slash_session = session;
        if let Some(mut init) = init {
            // One list, wherever it is read from.
            init["slash_commands"] = self.slash_commands.iter().map(String::as_str).collect();
            self.slash_init_json = Some(init);
        } else if let Some(init) = &mut self.slash_init_json {
            init["slash_commands"] = self.slash_commands.iter().map(String::as_str).collect();
        }
    }

    /// The chat's newest `system/init`, its `slash_commands` the list [ChatCache::slash_commands] gives.
    pub fn slash_init_json(&self) -> Option<&Value> {
        self.slash_init_json.as_ref()
    }

    /// The slash command names the chat last reported.
    pub fn slash_commands(&self) -> &[String] {
        &self.slash_commands
    }

    /// Cached account info from Claude Code's newest `initialize` response.
    pub fn account(&self) -> Option<&crate::chat::event::CliAccountInfo> {
        self.account.as_ref()
    }

    /// Cached todo items from the newest plan update.
    pub fn todos(&self) -> &[(String, &'static str)] {
        &self.todos
    }

    fn set_offset(&mut self, consumed: &[u8]) {
        self.offset = consumed.len() as u64;
        let from = consumed.len().saturating_sub(SEAM as usize);
        self.seam = consumed[from..].to_vec();
    }

    /// Live lines past what the transcript holds, unless the engine records them.
    fn live(&mut self, live: Option<&Live<'_>>, now: i64) {
        let Some(live) = live.filter(|l| !l.recorded_here) else {
            return;
        };
        let from = self.live_after(live.sid);
        let last = live.lines.iter().filter(|l| l.stream != 1).map(|l| l.seq).max();
        if last.is_none_or(|seq| from.is_some_and(|f| seq <= f)) {
            return;
        }
        // The session's own report of its slash commands is newer than the transcript's.
        // Only the lines not folded yet are read, each marked one once.
        let unread = || live.lines.iter().rev().filter(|l| l.stream != 1 && from.is_none_or(|f| l.seq > f));
        let reports =
            unread().filter(|l| crate::chat::slash::may_report_commands(&l.bytes)).map(|l| (Some(live.sid), String::from_utf8_lossy(&l.bytes)));
        self.take_reports(reports);
        let account = unread()
            .filter(|l| crate::chat::slash::answers_initialize(&l.bytes))
            .find_map(|l| crate::chat::slash::last_account("", &[String::from_utf8_lossy(&l.bytes).into_owned()]));
        if let Some(account) = account {
            self.account = Some(account);
        }
        let todos = live
            .lines
            .iter()
            .rev()
            .filter(|l| l.stream != 1 && from.is_none_or(|f| l.seq > f))
            .filter(|l| {
                l.bytes.windows(9).any(|w| w == b"TodoWrite") || l.bytes.windows(4).any(|w| w == b"plan") || l.bytes.windows(3).any(|w| w == b"odo")
            })
            .map(|l| String::from_utf8_lossy(&l.bytes))
            .find_map(|l| {
                let items = crate::chat::slash::last_todos("", &[l.to_string()]);
                (!items.is_empty()).then_some(items)
            });
        if let Some(todos) = todos {
            self.todos = todos;
        }
        self.fold.live_lines(live.sid, live.lines, from, now);
        self.ahead = last.map(|seq| (live.sid.to_string(), seq));
    }

    /// Whether the live lines folded ahead are still ahead of the transcript.
    fn ahead_pending(&self) -> bool {
        match (&self.ahead, &self.recorded) {
            (None, _) => false,
            (Some((sid, seq)), Some((rsid, rseq))) => !(sid == rsid && rseq >= seq),
            (Some(_), None) => true,
        }
    }

    fn index_new(&mut self, from: usize) {
        let messages = self.fold.messages();
        for (i, m) in messages.iter().enumerate().skip(from) {
            self.index.insert(m.id.clone(), i);
            self.changed.push(self.version);
            if i > 0 && opens_turn(m) {
                self.turn_starts.push(i);
            }
        }
    }

    fn refresh_tail(&mut self) -> bool {
        let tail = self.fold.tail();
        if tail == self.tail {
            return false;
        }
        for old in &self.tail {
            if !tail.iter().any(|m| m.id == old.id) && !self.index.contains_key(&old.id) {
                self.removed.push((self.version, old.id.clone()));
            }
        }
        self.tail = tail;
        self.tail_version = self.version;
        true
    }

    /// Folds in what the transcript and the live session added since the
    /// last call, building again from the file when that cannot be done.
    /// Whether anything moved.
    pub fn catch_up(&mut self, live: Option<&Live<'_>>, roots: &[Root], now: i64) -> bool {
        self.last_used = Instant::now();
        let grown = if roots == self.roots.as_slice() { self.grow(live, now) } else { None };
        match grown {
            Some(moved) => moved,
            None => {
                let given = |_: &dyn Fn(&str) -> Option<i64>| {
                    live.map(|l| Fetched { sid: l.sid.to_string(), lines: l.lines.to_vec(), recorded_here: l.recorded_here })
                };
                if let Some(fresh) = ChatCache::build_as(&self.path, &self.provider, roots.to_vec(), self.full, &given, now) {
                    *self = fresh;
                }
                true
            }
        }
    }

    /// [ChatCache::catch_up], asking [fetch] for only the live lines past
    /// what is folded; a build again asks it afresh.
    pub fn catch_up_fetching(&mut self, fetch: &Fetch<'_>, roots: &[Root], now: i64) -> bool {
        self.last_used = Instant::now();
        let grown = if roots == self.roots.as_slice() {
            let fetched = fetch(&|sid| self.live_after(sid));
            self.grow(fetched.as_ref().map(Fetched::live).as_ref(), now)
        } else {
            None
        };
        match grown {
            Some(moved) => moved,
            None => {
                if let Some(fresh) = ChatCache::build_as(&self.path, &self.provider, roots.to_vec(), self.full, fetch, now) {
                    *self = fresh;
                }
                true
            }
        }
    }

    /// Whether anything moved; None when the fold cannot carry on from
    /// where it is.
    fn grow(&mut self, live: Option<&Live<'_>>, now: i64) -> Option<bool> {
        let version = self.version;
        let moved = self.grow_into(live, now)?;
        if moved {
            self.bytes = self.weigh();
        } else {
            // Nothing was stamped with the next version.
            self.version = version;
        }
        Some(moved)
    }

    fn grow_into(&mut self, live: Option<&Live<'_>>, now: i64) -> Option<bool> {
        let mut added = Vec::new();
        match std::fs::metadata(&self.path) {
            // No file yet, or still none.
            Err(_) if self.offset == 0 => {}
            Err(_) => return None,
            Ok(meta) => {
                let id = file_id(&meta);
                let mtime = meta.modified().ok();
                if self.offset > 0 && meta.len() == self.offset && id == self.file_id && mtime.is_some() && mtime == self.mtime {
                    // File unchanged: skip open, seam verification, and read.
                } else {
                    let mut file = File::open(&self.path).ok()?;
                    let meta = file.metadata().ok()?;
                    if meta.len() < self.offset || (self.offset > 0 && file_id(&meta) != self.file_id) {
                        return None;
                    }
                    if self.offset > 0 {
                        let at = self.offset - self.seam.len() as u64;
                        let mut seam = vec![0; self.seam.len()];
                        file.seek(SeekFrom::Start(at)).ok()?;
                        file.read_exact(&mut seam).ok()?;
                        if seam != self.seam {
                            return None;
                        }
                    } else {
                        self.file_id = file_id(&meta);
                    }
                    file.seek(SeekFrom::Start(self.offset)).ok()?;
                    file.read_to_end(&mut added).ok()?;
                    self.mtime = meta.modified().ok();
                }
            }
        }
        self.version += 1;
        let whole = added.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
        let before = self.fold.messages().len();
        if whole > 0 {
            let text = String::from_utf8_lossy(&added[..whole]);
            let records: Vec<Record> = crate::transcript::parse_all(&text);
            // A rewind hides, and its undo shows, what was folded already.
            if records.iter().any(|r| matches!(r.kind, RecordKind::Rewind | RecordKind::RewindUndo)) {
                return None;
            }
            self.note(&records);
            for r in &records {
                if let (Some(live), Some(sid), Some(seq)) = (live, &r.sid, r.seq) {
                    if sid == live.sid {
                        let last = self.recorded.as_ref().filter(|(s, _)| s == sid).map(|(_, q)| *q);
                        self.recorded = Some((sid.clone(), last.map_or(seq, |q| q.max(seq))));
                        // Folded already, from the live session ahead of the transcript.
                        if self.ahead.as_ref().is_some_and(|(s, q)| s == sid && seq <= *q) {
                            continue;
                        }
                    }
                }
                // Anything else between live lines folded ahead of it would
                // stand where a fresh read puts it, before them.
                if self.ahead_pending() {
                    return None;
                }
                self.fold.record(r);
            }
            let mut consumed = self.seam.clone();
            consumed.extend_from_slice(&added[..whole]);
            self.offset += whole as u64;
            let from = consumed.len().saturating_sub(SEAM as usize);
            self.seam = consumed[from..].to_vec();
        }
        // Lines folded ahead from a session that is gone, or another one,
        // are not where a fresh read would find them.
        if self.ahead_pending() && live.is_none_or(|l| self.ahead.as_ref().is_some_and(|(s, _)| s != l.sid)) {
            return None;
        }
        if !self.ahead_pending() {
            self.ahead = None;
        }
        self.live(live, now);
        let mut moved = self.fold.messages().len() > before;
        self.index_new(before);
        for id in self.fold.take_touched() {
            if let Some(&i) = self.index.get(&id) {
                self.changed[i] = self.version;
                moved = true;
            }
        }
        moved |= self.refresh_tail();
        Some(moved)
    }

    /// Every message, the fold's then the tail's.
    pub fn len(&self) -> usize {
        self.fold.messages().len() + self.tail.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn message(&self, i: usize) -> Option<&Message> {
        let folded = self.fold.messages();
        folded.get(i).or_else(|| self.tail.get(i - folded.len()))
    }

    pub fn index_of(&self, id: &str) -> Option<usize> {
        self.index.get(id).copied().or_else(|| {
            let at = self.tail.iter().position(|m| m.id == id)?;
            Some(self.fold.messages().len() + at)
        })
    }

    fn changed_at(&self, i: usize) -> u64 {
        self.changed.get(i).copied().unwrap_or(self.tail_version)
    }

    /// Message [i] as `readThreadChat` sends it, its extras beside it; [slim]
    /// leaves out a step's diff and output (`readThreadChatMessage` has them).
    pub fn message_json(&self, i: usize, slim: bool) -> Option<Value> {
        let m = self.message(i)?;
        let mut v = if slim { slim_json(m, self.fold.extras().get(&m.id)) } else { m.to_json() };
        if let (Some(extra), Value::Object(o)) = (self.fold.extras().get(&m.id), &mut v) {
            o.extend(extra.clone());
        }
        Some(v)
    }

    /// Where the newest [turns] turns start.
    pub fn last_turns(&self, turns: usize) -> usize {
        let starts = self.starts();
        starts[starts.len().saturating_sub(turns.max(1))]
    }

    /// The [turns] turns before message [before]: where they start, or None
    /// when there is no such message.
    pub fn turns_before(&self, before: &str, turns: usize) -> Option<usize> {
        let end = self.index_of(before)?;
        let starts = self.starts();
        let k = starts.partition_point(|&s| s < end);
        Some(starts[k.saturating_sub(turns.max(1))].min(end))
    }

    /// Where each turn starts, the tail's too; borrowed unless the tail opens one.
    fn starts(&self) -> std::borrow::Cow<'_, [usize]> {
        if !self.tail.iter().any(opens_turn) {
            return std::borrow::Cow::Borrowed(&self.turn_starts);
        }
        let mut starts = self.turn_starts.clone();
        let folded = self.fold.messages().len();
        for (k, m) in self.tail.iter().enumerate() {
            if opens_turn(m) {
                starts.push(folded + k);
            }
        }
        std::borrow::Cow::Owned(starts)
    }

    /// The messages from [from] on that changed after [version], and those
    /// that went since.
    pub fn since(&self, version: u64, from: usize) -> (Vec<usize>, Vec<String>) {
        let changed = (from..self.len()).filter(|&i| self.changed_at(i) > version).collect();
        let removed = self.removed.iter().filter(|(v, id)| *v > version && self.index_of(id).is_none()).map(|(_, id)| id.clone()).collect();
        (changed, removed)
    }

    /// What [DeskFold::peek] says as of [now].
    pub fn peek(&self, live: bool, now: i64) -> DeskPeek {
        self.fold.peek(live, now)
    }

    pub fn fold(&self) -> &DeskFold {
        &self.fold
    }

    /// The messages whose shown words hold [query], case ignored, and how
    /// often, oldest first: an operator's, a reply's or an error's text, a
    /// step's verb and what it acted on, a thought's first line.
    pub fn find(&self, query: &str, max: usize) -> Vec<(String, usize)> {
        let needle = query.to_lowercase();
        if needle.is_empty() {
            return Vec::new();
        }
        let mut hits = Vec::new();
        for i in 0..self.len() {
            let Some(m) = self.message(i) else { continue };
            let shown = match m.kind {
                Kind::Tool => format!("{} {}", m.text, m.detail),
                Kind::Thinking => m.text.trim().lines().next().unwrap_or("").to_string(),
                _ => m.text.clone(),
            };
            let n = shown.to_lowercase().matches(&needle).count();
            if n > 0 {
                hits.push((m.id.clone(), n));
                if hits.len() >= max {
                    break;
                }
            }
        }
        hits
    }
}

/// A step's tool, bare and lower case.
fn bare_tool(extra: Option<&Map<String, Value>>) -> String {
    let tool = extra.and_then(|e| e.get("tool")).and_then(Value::as_str).unwrap_or("");
    tool.rsplit("__").next().unwrap_or(tool).to_lowercase()
}

/// [m] with a step's diff and output left out, and what its closed row
/// draws in their place: the diff's counts, whether it has output. A
/// sub-agent's or a workflow's step keeps its output, which its card reads.
fn slim_json(m: &Message, extra: Option<&Map<String, Value>>) -> Value {
    if m.kind != Kind::Tool {
        return m.to_json();
    }
    let tool = bare_tool(extra);
    let keeps_result = crate::sub_agents::spawns(&tool) || tool == "workflow";
    let mut v = m.to_json_with(false, keeps_result);
    let Value::Object(o) = &mut v else { return v };
    let mut slim = false;
    if !m.diff.is_empty() {
        let (mut added, mut removed) = (0, 0);
        for line in m.diff.split('\n') {
            if line.starts_with('+') && !line.starts_with("+++") {
                added += 1;
            } else if line.starts_with('-') && !line.starts_with("---") {
                removed += 1;
            }
        }
        o.insert("diffStat".into(), json!({"added": added, "removed": removed}));
        slim = true;
    }
    if !m.result.is_empty() && !keeps_result {
        o.insert("hasResult".into(), json!(true));
        slim = true;
    }
    if slim {
        o.insert("slim".into(), json!(true));
    }
    v
}

type Held = Arc<Mutex<ChatCache>>;

fn held() -> &'static Mutex<HashMap<PathBuf, Held>> {
    static HELD: OnceLock<Mutex<HashMap<PathBuf, Held>>> = OnceLock::new();
    HELD.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Returns an already-open cache for [path] without building a new one.
pub fn peek_open(path: &Path) -> Option<Held> {
    held().lock().unwrap_or_else(|e| e.into_inner()).get(path).cloned()
}

/// The cache of [path], caught up; built on the first ask. None for a
/// provider the projector has no parser for. [fetch] is asked for the live
/// session's lines with the lock of the cache held, never the map's.
pub fn open(path: &Path, provider: &str, roots: Vec<Root>, fetch: &Fetch<'_>, now: i64) -> Option<Held> {
    open_as(path, provider, roots, true, fetch, now)
}

/// [open] for a chat folded with [full] as [DeskFold::new] takes it: false
/// for a teammate's, which shows no thoughts or tool output. Both share
/// [BUDGET].
pub fn open_as(path: &Path, provider: &str, roots: Vec<Root>, full: bool, fetch: &Fetch<'_>, now: i64) -> Option<Held> {
    let found = {
        let mut all = held().lock().unwrap_or_else(|e| e.into_inner());
        // One being read is in use; the map is never held behind a build.
        all.retain(|_, c| c.try_lock().map_or(true, |c| c.last_used.elapsed() < IDLE));
        all.get(path).cloned()
    };
    if let Some(cache) = found {
        let mut c = cache.lock().unwrap_or_else(|e| e.into_inner());
        if c.provider == provider && c.full == full {
            c.catch_up_fetching(fetch, &roots, now);
            drop(c);
            trim(path, BUDGET);
            return Some(cache);
        }
    }
    let built = Arc::new(Mutex::new(ChatCache::build_as(path, provider, roots, full, fetch, now)?));
    held().lock().unwrap_or_else(|e| e.into_inner()).insert(path.to_path_buf(), built.clone());
    trim(path, BUDGET);
    Some(built)
}

/// About how many bytes of messages all caches together keep. A cache
/// that is read is kept whatever it weighs; past this the others go, the
/// least recently read first.
pub const BUDGET: usize = 64 << 20;

/// Lets caches go, the least recently read first, until no more than
/// [KEPT] are kept and they weigh no more than [budget]; [keep] and those
/// being read stay.
fn trim(keep: &Path, budget: usize) {
    trim_in(&mut held().lock().unwrap_or_else(|e| e.into_inner()), keep, budget);
}

fn trim_in(all: &mut HashMap<PathBuf, Held>, keep: &Path, budget: usize) {
    // In use: the newest, and weighed at nothing as nothing lets it go.
    let mut kept: Vec<(PathBuf, Instant, usize)> = all
        .iter()
        .map(|(p, c)| match c.try_lock() {
            Ok(c) if p != keep => (p.clone(), c.last_used, c.bytes),
            Ok(c) => (p.clone(), Instant::now(), c.bytes),
            Err(_) => (p.clone(), Instant::now(), 0),
        })
        .collect();
    kept.sort_by_key(|(_, at, _)| *at);
    let mut weight: usize = kept.iter().map(|(_, _, b)| b).sum();
    let mut count = kept.len();
    for (p, _, bytes) in kept {
        if count <= KEPT && weight <= budget {
            break;
        }
        if p == keep || all.get(&p).is_some_and(|c| c.try_lock().is_err()) {
            continue;
        }
        all.remove(&p);
        weight -= bytes;
        count -= 1;
    }
}

fn wakers() -> &'static Mutex<HashMap<String, tokio::sync::watch::Sender<u64>>> {
    static WAKERS: OnceLock<Mutex<HashMap<String, tokio::sync::watch::Sender<u64>>>> = OnceLock::new();
    WAKERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Tells whoever watches thread [thread_id]'s chat that it moved: a record
/// was written, or what it carries beside the messages changed. From any
/// thread; a watcher busy when it comes still sees it.
pub fn wake(thread_id: &str) {
    let all = wakers().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(tx) = all.get(thread_id) {
        tx.send_modify(|n| *n += 1);
    }
}

/// What a watcher of [thread_id] waits on for [wake].
pub fn woken(thread_id: &str) -> tokio::sync::watch::Receiver<u64> {
    let mut all = wakers().lock().unwrap_or_else(|e| e.into_inner());
    // Senders no one listens to any more go.
    all.retain(|_, tx| tx.receiver_count() > 0);
    all.entry(thread_id.to_string()).or_insert_with(|| tokio::sync::watch::channel(0).0).subscribe()
}

#[cfg(test)]
#[path = "chat_cache_tests.rs"]
mod tests;
