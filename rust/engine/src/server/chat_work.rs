// The read's half of the plan, background work and build card (plan1, bgw1,
// build1): what `readThreadChat` adds from the fold's `chat_work::Work` (a
// backgrounded build's output file polled as the app polls it), and
// `stopBackgroundWork` and `backgroundWorkOutput`. Owned by the plan,
// background work and build sub-thread.

use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;
use std::time::SystemTime;

use serde_json::{Map, Value};

use super::*;
use crate::build_run::BuildOutcome;
use crate::chat_work::{operator_stopped, BackgroundRun, Build, Work, WorkStatus};

/// The most of a file the card reads, from its end; the
/// verdict is in the trailer, so a huge log is cut from the front.
const TAIL_BYTES: u64 = 192 * 1024;
/// What `backgroundWorkOutput` sends, from the end.
const OUTPUT_BYTES: u64 = 64 * 1024;
/// The card's lines, from the end, and how long each may be.
const CARD_LINES: usize = 200;
const LINE_CHARS: usize = 2_000;
/// The builds a read carries: the newest, and every one still running.
const READ_BUILDS: usize = 24;
/// Files the reads keep the tail of.
const CACHED_FILES: usize = 128;
/// What a wake carries of a watch's output, from the end.
const WAKE_OUTPUT_BYTES: u64 = 4 * 1024;

/// What one look at a chat's watches found (watch1).
pub(super) struct WatchCheck {
    /// The ids of what still runs.
    pub running: HashSet<String>,
    /// What was seen running and has ended, with its output's last lines.
    pub ended: Vec<(BackgroundRun, String)>,
    /// A sub-agent or a workflow's run is at work: its end is no news of its
    /// own, but the thread list reads it off this chat's kept projection.
    pub agents: bool,
}

/// What a watch's end does (watch1), as the workspace's watch_end_action says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum WatchEnd {
    /// An agentNews for the operator.
    Notify,
    /// A turn for the agent, with the outcome.
    Wake,
    Nothing,
}

/// A harness that starts a turn of its own when its background work ends:
/// Claude Code tells its agent, so the engine must not wake it again.
pub(super) fn wakes_itself(provider: &str) -> bool {
    provider == "claude"
}

/// What [run]'s end does under [action] on [provider]. Only a watch that
/// ran its course counts: one the operator or the agent stopped, or that
/// went with its session, is no news.
pub(super) fn on_watch_end(action: &str, provider: &str, run: &BackgroundRun) -> WatchEnd {
    if !matches!(run.status, WorkStatus::Completed | WorkStatus::Failed) {
        return WatchEnd::Nothing;
    }
    match action {
        "off" => WatchEnd::Nothing,
        "wake" if wakes_itself(provider) => WatchEnd::Nothing,
        "wake" => WatchEnd::Wake,
        _ => WatchEnd::Notify,
    }
}

/// The turn a wake sends (watch1): the outcome, then the output's last lines.
pub(super) fn wake_line(run: &BackgroundRun, tail: &str) -> String {
    let outcome = match (run.status, run.exit_code) {
        (WorkStatus::Failed, Some(code)) => format!("failed with exit code {code}"),
        (WorkStatus::Failed, None) => "failed".to_string(),
        (_, Some(code)) => format!("finished with exit code {code}"),
        _ => "finished".to_string(),
    };
    let what = if run.monitor { "monitor" } else { "background command" };
    let mut line = format!("[Watch ended] Your {what} \"{}\" {outcome}.", run.label);
    let tail = tail.trim_end();
    if !tail.is_empty() {
        line.push_str(&format!(" Its last output:\n```\n{tail}\n```"));
    }
    line
}

/// A file's tail as last read, by path: read again only when it grew or changed.
struct Tail {
    len: u64,
    modified: Option<SystemTime>,
    text: String,
    truncated: bool,
}

fn tails() -> &'static Mutex<HashMap<String, Tail>> {
    static TAILS: OnceLock<Mutex<HashMap<String, Tail>>> = OnceLock::new();
    TAILS.get_or_init(Default::default)
}

/// The last [max] bytes of [path] (from a line's start when cut), whether
/// earlier output was left out, and when it last changed. None when it
/// cannot be read: not created yet, or cleaned up.
fn read_tail(path: &str, max: u64) -> Option<(String, bool, Option<SystemTime>)> {
    let meta = std::fs::metadata(path).ok()?;
    let (len, modified) = (meta.len(), meta.modified().ok());
    let mut cache = tails().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(t) = cache.get(path).filter(|t| t.len == len && t.modified == modified) {
        let (text, truncated) = clip(&t.text, t.truncated, max);
        return Some((text, truncated, modified));
    }
    let mut file = std::fs::File::open(path).ok()?;
    let from = len.saturating_sub(TAIL_BYTES.max(max));
    file.seek(SeekFrom::Start(from)).ok()?;
    let mut bytes = Vec::new();
    file.take(len - from).read_to_end(&mut bytes).ok()?;
    let mut text = String::from_utf8_lossy(&bytes).into_owned();
    if from > 0 {
        if let Some(nl) = text.find('\n') {
            text.drain(..=nl);
        }
    }
    if cache.len() >= CACHED_FILES {
        cache.clear();
    }
    let (out, truncated) = clip(&text, from > 0, max);
    cache.insert(path.to_string(), Tail { len, modified, text, truncated: from > 0 });
    Some((out, truncated, modified))
}

/// [text]'s last [max] bytes, from a line's start.
fn clip(text: &str, truncated: bool, max: u64) -> (String, bool) {
    let max = max as usize;
    if text.len() <= max {
        return (text.to_string(), truncated);
    }
    let mut cut = text.len() - max;
    while !text.is_char_boundary(cut) {
        cut += 1;
    }
    let cut = text[cut..].find('\n').map_or(cut, |nl| cut + nl + 1);
    (text[cut..].to_string(), true)
}

fn millis(t: SystemTime) -> Option<i64> {
    t.duration_since(SystemTime::UNIX_EPOCH).ok().map(|d| d.as_millis() as i64)
}

/// A line as the card shows it: cut, never split inside a character.
fn card_line(line: &str) -> String {
    if line.len() <= LINE_CHARS {
        return line.to_string();
    }
    let mut cut = LINE_CHARS;
    while !line.is_char_boundary(cut) {
        cut -= 1;
    }
    format!("{}…", &line[..cut])
}

/// What an engine run session says of a `slatectl run` card (runcard1).
struct Session {
    /// Its screen's last lines.
    output: String,
    running: bool,
    ended_at: Option<i64>,
    exit_code: Option<i64>,
}

/// [build] as it stands with its run [session]: still running, or ended
/// with the session's code. None when the run is gone (an engine that
/// forgot it), which reads as stopped.
fn with_session(build: &Build, session: Option<&Session>) -> Build {
    let mut build = build.clone();
    match session {
        Some(s) if s.running => {}
        Some(s) => {
            let failed = s.exit_code.is_some_and(|c| c != 0);
            build.task_status = Some(if failed { "failed" } else { "completed" }.into());
            build.task_exit_code = s.exit_code;
            build.task_ended_at = s.ended_at;
        }
        None => build.task_status = Some("stopped".into()),
    }
    build
}

/// [build] as its card reads now (`ChatBuild`).
fn build_json(build: &Build, live: bool, session: Option<&Session>) -> Value {
    let joined;
    let (build, live) = match &build.run.run_session {
        // A run's card follows its session, whatever the chat is doing.
        Some(_) => {
            joined = with_session(build, session);
            (&joined, session.is_some_and(|s| s.running) || live)
        }
        None => (build, live),
    };
    let run = &build.run;
    let session_log = session.map(|s| (s.output.clone(), false, None));
    let log = match &run.run_session {
        Some(_) => session_log,
        None => run.tail_path().and_then(|p| read_tail(p, TAIL_BYTES)),
    };
    // The harness's file when the output was redirected away from it: only its trailer counts.
    let harness = run.log_path.as_ref().and(run.output_path.as_deref()).and_then(|p| read_tail(p, TAIL_BYTES));
    let mut progress = build.progress(log.as_ref().map(|l| l.0.as_str()), harness.as_ref().map(|h| h.0.as_str()), live);
    // A live session is running whatever its output says so far: only its exit gives the verdict.
    if session.is_some_and(|s| s.running) {
        progress.outcome = BuildOutcome::Running;
        progress.exit_code = None;
    }
    let running = progress.outcome == BuildOutcome::Running;
    let mut out = Map::new();
    out.insert("messageId".into(), json!(build.message_id));
    out.insert("label".into(), json!(run.label));
    out.insert("kind".into(), json!(run.kind.name()));
    if let Some(sid) = &run.run_session {
        out.insert("runSession".into(), json!(sid));
        out.insert("command".into(), json!(run.command));
    }
    if build.background() {
        out.insert("background".into(), json!(true));
    }
    out.insert("outcome".into(), json!(progress.outcome.name()));
    if let Some(phase) = progress.phase.filter(|_| running) {
        out.insert("phase".into(), json!(phase));
    }
    if let Some(code) = progress.exit_code {
        out.insert("exitCode".into(), json!(code));
    }
    // The CLI's own count wins when ahead: a card seen after a restart starts late.
    let reported = build.elapsed_seconds.map(|s| now_ms() - s * 1000);
    let started = reported.map_or(build.started_at, |r| r.min(build.started_at));
    out.insert("startedAt".into(), json!(started));
    if !running {
        let ended =
            if build.background() { build.task_ended_at.or_else(|| log.as_ref().and_then(|l| l.2).and_then(millis)) } else { build.resolved_at };
        if let Some(ended) = ended.filter(|e| *e >= build.started_at) {
            out.insert("endedAt".into(), json!(ended));
        }
    }
    let lines = &progress.lines;
    let lines: Vec<String> = lines[lines.len().saturating_sub(CARD_LINES)..].iter().map(|l| card_line(l)).collect();
    if !lines.is_empty() {
        out.insert("lines".into(), json!(lines));
    }
    Value::Object(out)
}

/// [run] as the strip over the composer shows it (`ChatBackgroundWork`).
fn work_json(run: &BackgroundRun) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), json!(run.tool_id));
    out.insert("messageId".into(), json!(run.message_id));
    out.insert("kind".into(), json!(if run.monitor { "monitor" } else { "command" }));
    out.insert("label".into(), json!(run.label));
    if let Some(command) = &run.command {
        out.insert("command".into(), json!(command));
    }
    out.insert("status".into(), json!(run.status.name()));
    if let Some(code) = run.exit_code {
        out.insert("exitCode".into(), json!(code));
    }
    out.insert("startedAt".into(), json!(run.started_at));
    if let Some(ended) = run.ended_at {
        out.insert("endedAt".into(), json!(ended));
    }
    // The operator can always stop a watch: the harness stops its task where it can, else it is noted stopped.
    if run.status == WorkStatus::Running {
        out.insert("canStop".into(), json!(true));
    }
    if run.output_path.is_some() {
        out.insert("hasOutput".into(), json!(true));
    }
    if run.awaited {
        out.insert("awaited".into(), json!(true));
    }
    Value::Object(out)
}

/// What a live chat has running between turns.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Running {
    /// What holds the thread in Working (watch1): the background runs its
    /// agent waits on, and the sub-agents and workflow runs at work.
    pub watching: Option<crate::chat_work::Watching>,
    /// The background runs nobody waits on (a server, a watcher): the row
    /// notes them and a quiet suspend leaves them be, but they are no work.
    pub left_up: Option<crate::chat_work::Watching>,
}

/// All [fold]'s chat has running as session [sid] (watch1): the background
/// commands and monitors, less those the operator stopped, and the
/// sub-agents and workflow runs at work. None when nothing runs.
pub(super) fn still_running(fold: &team::DeskFold, transcript: &std::path::Path, sid: &str) -> Option<Running> {
    if !fold.runs_in(sid) {
        return None;
    }
    let agents = fold.agents_at_work(&crate::workflow_runs::stopped(transcript), now_ms());
    let work = fold.work().stopped_by(&operator_stopped(transcript));
    let running = Running { watching: work.watching(&agents), left_up: work.left_up() };
    Some(running).filter(|r| r.watching.is_some() || r.left_up.is_some())
}

/// What a chat watches (watch1): what is still [running] in it, only while
/// its session is [live] and no turn is [open]. A watch never holds the chat
/// on a turn (its composer stays free), but the thread counts as working for
/// it everywhere its working state is read (the thread list, `thread_status`).
pub(super) fn watching_of(running: Option<crate::chat_work::Watching>, live: bool, open: bool) -> Option<crate::chat_work::Watching> {
    running.filter(|_| live && !open)
}

/// The builds a read carries: the newest [READ_BUILDS] with a card, and
/// every one still running, oldest first.
fn read_builds<'a>(builds: impl Iterator<Item = &'a Build>) -> Vec<&'a Build> {
    let carded: Vec<&Build> = builds.filter(|b| b.has_card()).collect();
    let from = carded.len().saturating_sub(READ_BUILDS);
    carded.iter().enumerate().filter(|(k, b)| *k >= from || (b.result.is_none() && !b.stopped) || b.background()).map(|(_, b)| *b).collect()
}

impl Engine {
    /// The run session [sid] as a card reads it (runcard1), or None once
    /// the engine has no record of it.
    fn run_session_now(&self, sid: &str) -> Option<Session> {
        // Never under the state's lock: `start_run` takes the two the other way.
        let run = self.cli_runs.locked().iter().rev().find(|r| r.sid == sid).cloned()?;
        let running = self.run_live(sid);
        // The idle stop's kill is not the run failing (runlife1).
        let exit_code = run.exit_code.or_else(|| self.run_exit_code(sid)).filter(|_| run.idle_stopped.is_none());
        let output = self.run_output(&run, CARD_LINES).unwrap_or_default();
        Some(Session { output, running, ended_at: run.ended_at, exit_code })
    }

    /// `readThreadChat`'s backgroundWork and builds for [target] as of [now].
    pub(super) fn chat_work_reply(&self, reply: &mut Value, work: &Work, live: bool, now: i64) {
        // A run's process is gone with its session: nothing is left to say it ended.
        let background: Vec<Value> =
            work.background().filter(|r| live || r.status != WorkStatus::Running).filter(|r| r.visible(now)).map(work_json).collect();
        if !background.is_empty() {
            reply["backgroundWork"] = json!(background);
        }
        // Every one the chat keeps, for the deck's Background tasks: what ended stays listed.
        let tasks: Vec<Value> = work
            .background()
            .map(|r| {
                let mut task = work_json(r);
                // Its process went with its session: nothing is left to say it ended.
                if !live && r.status == WorkStatus::Running {
                    task["status"] = json!(WorkStatus::Stopped.name());
                    if let Some(task) = task.as_object_mut() {
                        task.remove("canStop");
                    }
                }
                task
            })
            .collect();
        if !tasks.is_empty() {
            reply["backgroundTasks"] = json!(tasks);
        }
        let builds: Vec<Value> = read_builds(work.builds())
            .into_iter()
            .map(|b| {
                let session = b.run.run_session.as_deref().and_then(|sid| self.run_session_now(sid));
                build_json(b, live, session.as_ref())
            })
            .collect();
        if !builds.is_empty() {
            reply["builds"] = json!(builds);
        }
    }

    /// What each of [targets] whose chat is live has running in the
    /// background (watch1), by thread id, for the thread list. Blocking: it
    /// catches each live chat's cache up. A chat with no live session has
    /// nothing running, so only the few that are up are read.
    pub(super) fn watching_threads(&self, targets: &[ChatTarget]) -> HashMap<String, Running> {
        let live: Vec<(&ChatTarget, String)> = {
            let st = self.state.locked();
            targets.iter().filter_map(|t| Some((t, Self::live_sid(&st, &t.session_key())?.to_string()))).collect()
        };
        live.into_iter()
            .filter_map(|(t, sid)| {
                // Only read already-open caches so thread-list refreshes never
                // force full-transcript parses or evict active chat caches.
                let cache = crate::chat_cache::peek_open(&t.transcript())?;
                let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                still_running(cache.fold(), &t.transcript(), &sid).map(|w| (t.thread_id.clone(), w))
            })
            .collect()
    }

    /// The ids among [records] (of workspace [ws]) whose live chat watches
    /// background work between turns (watch1): working, as a turn is, for the
    /// `threads` reply's working. Blocking, as [Self::watching_threads] is.
    pub(super) fn watching_ids(&self, ws: &std::path::Path, records: &[Value]) -> Vec<String> {
        let targets: Vec<ChatTarget> = records
            .iter()
            .filter(|r| r.get("archivedAt").is_none_or(Value::is_null))
            .filter_map(|r| crate::threads::chat_of_record(ws, r).ok())
            .collect();
        self.watching_threads(&targets).into_iter().filter(|(_, r)| r.watching.is_some()).map(|(id, _)| id).collect()
    }

    /// [target]'s background work as it stands (watch1): the ids still
    /// running, and those of [seen] (last seen running) that have ended
    /// since, with their output's last lines. None when the chat cannot be read.
    pub(super) fn check_watches(&self, target: &ChatTarget, seen: &HashSet<String>) -> Option<WatchCheck> {
        let cache = self.chat_cache_of(target).ok()?;
        let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
        let work = cache.fold().work().stopped_by(&operator_stopped(&target.transcript()));
        let running = work.background().filter(|r| r.status == WorkStatus::Running).map(|r| r.tool_id.clone()).collect();
        let ended = seen
            .iter()
            .filter_map(|id| work.background_run(id))
            .filter(|r| r.status != WorkStatus::Running)
            .map(|r| {
                let tail = r.output_path.as_deref().and_then(|p| read_tail(p, WAKE_OUTPUT_BYTES)).map(|t| t.0).unwrap_or_default();
                (r.clone(), tail)
            })
            .collect();
        let agents = !cache.fold().agents_at_work(&crate::workflow_runs::stopped(&target.transcript()), now_ms()).is_empty();
        Some(WatchCheck { running, ended, agents })
    }

    /// Stops [target]'s running background work where the harness can
    /// (watch1): a live Claude Code chat, each by its task id. Answers how
    /// many it asked to stop.
    pub(super) fn stop_watches(self: &Arc<Self>, target: &ChatTarget) -> usize {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        if target.provider != "claude" || !target.takes_stdin_turns() {
            return 0;
        }
        let Some(sid) = self.live_chat(target) else { return 0 };
        let Some((work, true)) = self.chat_work_of(target) else { return 0 };
        let tasks: Vec<String> = work.background().filter(|r| r.status == WorkStatus::Running).filter_map(|r| r.task_id.clone()).collect();
        let mut st = self.state.locked();
        for task in &tasks {
            let line = crate::workflow_runs::stop_task_line(SEQ.fetch_add(1, Ordering::SeqCst), task);
            self.input(&mut st, &sid, line.as_bytes());
        }
        tasks.len()
    }

    /// The chat's work as folded now, and whether its session is live.
    fn chat_work_of(&self, target: &ChatTarget) -> Option<(crate::chat_work::Work, bool)> {
        let live = {
            let st = self.state.locked();
            Self::live_lines(&st, &target.session_key())
        };
        let text = std::fs::read_to_string(target.transcript()).ok()?;
        let chat = team::project_desk_chat(&target.provider, &text, live.as_ref().map(|(sid, lines)| team::LiveLines { sid, lines }), Vec::new())?;
        let work = chat.work.stopped_by(&operator_stopped(&target.transcript())).into_owned();
        Some((work, live.is_some()))
    }

    /// `stopBackgroundWork` and `backgroundWorkOutput`.
    pub(super) async fn chat_work_request(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let id = m.get("workId").and_then(Value::as_str).unwrap_or_default().to_string();
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let (eng, t) = (self.clone(), target.clone());
        let work = tokio::task::spawn_blocking(move || eng.chat_work_of(&t)).await.ok().flatten();
        let Some((work, live)) = work else {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, "the chat cannot be read"));
            return;
        };
        if kind == "stopBackgroundWork" {
            let Some(run) = work.background_run(&id).filter(|r| r.status == WorkStatus::Running) else {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "no such background work running"));
                return;
            };
            // Noted first: a task the harness cannot stop, or whose end never comes, stops being watched all the same.
            if let Err(e) = crate::chat_work::note_operator_stopped(&target.transcript(), &id, now_ms()) {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, &format!("could not note it stopped: {e}")));
                return;
            }
            let task = run.task_id.clone();
            let sid = self.live_chat(&target).filter(|_| live && target.provider == "claude" && target.takes_stdin_turns());
            let mut st = self.state.locked();
            if let (Some(sid), Some(task)) = (sid, task) {
                let line = crate::workflow_runs::stop_task_line(SEQ.fetch_add(1, Ordering::SeqCst), &task);
                self.input(&mut st, &sid, line.as_bytes());
            }
            self.reply(&st, cid, ok(&rid));
            drop(st);
            crate::chat_cache::wake(&target.thread_id);
            return;
        }
        // A background run's file, else a build's: the work's id, else the step's.
        let (path, running) = if let Some(run) = work.background_run(&id) {
            (run.output_path.clone(), live && run.status == WorkStatus::Running)
        } else if let Some(build) = work.build(&id) {
            let running = build.progress(None, None, live).outcome == BuildOutcome::Running;
            (build.run.tail_path().map(str::to_string), running)
        } else {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, "no such background work"));
            return;
        };
        let read = match path {
            Some(p) => tokio::task::spawn_blocking(move || read_tail(&p, OUTPUT_BYTES)).await.ok().flatten(),
            None => None,
        };
        let (text, truncated) = read.map_or((String::new(), false), |(t, cut, _)| (t, cut));
        let mut out = msg(json!({"type": "backgroundWorkOutput", "workId": id, "output": text, "running": running}));
        if truncated {
            out.insert("truncated".into(), json!(true));
        }
        let st = self.state.locked();
        self.reply(&st, cid, with_id(out, &rid));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_card() -> Build {
        Build {
            message_id: "m".into(),
            monitor: false,
            run: crate::build_run::BuildRun {
                label: "stills".into(),
                kind: crate::build_run::RunKind::Command,
                command: "npm run stills".into(),
                output_path: None,
                log_path: None,
                exit_echo: None,
                exit_code_is_builds: true,
                run_session: Some("s1".into()),
            },
            started_at: 1_000,
            resolved_at: Some(2_000),
            result: Some("Started stills:exec (s1)".into()),
            is_error: false,
            stopped: false,
            live_output: String::new(),
            elapsed_seconds: None,
            task_status: None,
            task_exit_code: None,
            task_ended_at: None,
        }
    }

    #[test]
    fn a_run_card_follows_its_session_not_the_turn() {
        let going = Session { output: "Running 3 tests\n".into(), running: true, ended_at: None, exit_code: None };
        let card = build_json(&run_card(), false, Some(&going));
        assert_eq!(card["outcome"], "running");
        assert_eq!(card["runSession"], "s1");
        assert_eq!(card["command"], "npm run stills");
        let failed = Session { output: "3 failed\n".into(), running: false, ended_at: Some(9_000), exit_code: Some(1) };
        let card = build_json(&run_card(), true, Some(&failed));
        assert_eq!((card["outcome"].as_str(), card["exitCode"].as_i64()), (Some("failed"), Some(1)));
        // A run the engine forgot reads as stopped.
        assert_eq!(build_json(&run_card(), false, None)["outcome"], "stopped");
    }

    #[test]
    fn a_tail_is_cut_at_a_line_and_read_again_only_when_the_file_moves() {
        let dir = std::env::temp_dir().join(format!("cs-chat-work-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("b1.output");
        let p = path.to_string_lossy().to_string();
        std::fs::write(&path, "one\ntwo\nthree\n").unwrap();
        assert_eq!(read_tail(&p, 1024).unwrap().0, "one\ntwo\nthree\n");
        let (text, truncated, _) = read_tail(&p, 8).unwrap();
        assert_eq!((text.as_str(), truncated), ("three\n", true));
        std::fs::write(&path, "one\ntwo\nthree\nfour\n").unwrap();
        assert!(read_tail(&p, 1024).unwrap().0.ends_with("four\n"));
        assert!(read_tail(&dir.join("gone").to_string_lossy(), 10).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_chat_watches_only_while_live_and_off_its_turn() {
        let raw = |seq: i64, line: Value| {
            json!({"v": 1, "ts": "2026-11-19T03:40:00.000Z", "provider": "claude", "kind": "raw", "sid": "s", "seq": seq, "line": line.to_string()})
                .to_string()
        };
        let lines = [
            json!({"v": 1, "ts": "2026-11-19T03:40:00.000Z", "provider": "claude", "kind": "turn", "role": "user", "text": "watch it"}).to_string(),
            raw(
                1,
                json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "t1", "name": "Monitor", "input": {"command": "tail -f deploy.log", "description": "deploy log"}}]}}),
            ),
            raw(2, json!({"type": "system", "subtype": "task_started", "task_id": "m1", "tool_use_id": "t1", "task_type": "local_monitor"})),
            raw(3, json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})),
        ];
        // Left up and not waited on: a quiet suspend leaves it be, but it is no watch.
        let left = crate::team::project_desk_chat("claude", &(lines.join("\n") + "\n"), None, Vec::new()).unwrap();
        assert_eq!(watching_of(left.work.watching(&[]), true, false), None);
        assert_eq!(left.work.left_up().map(|w| w.label), Some("deploy log".into()));
        let mut lines = lines.to_vec();
        let wait = json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "w1", "name": "mcp__commandslate-mcp__wait_for_background", "input": {"tasks": ["m1"]}}]}});
        lines.insert(3, raw(3, wait));
        let chat = crate::team::project_desk_chat("claude", &(lines.join("\n") + "\n"), None, Vec::new()).unwrap();
        assert_eq!(watching_of(chat.work.watching(&[]), true, false).map(|w| w.label), Some("deploy log".into()));
        assert_eq!(watching_of(chat.work.watching(&[]), true, true), None, "a turn open is Working, not Watching");
        assert_eq!(watching_of(chat.work.watching(&[]), false, false), None, "nothing runs once the session is gone");
    }

    #[test]
    fn a_sub_agent_at_work_keeps_its_chat_from_a_quiet_suspend_while_its_process_is_there() {
        let raw = |seq: i64, line: Value| {
            json!({"v": 1, "ts": "2026-11-19T03:40:00.000Z", "provider": "claude", "kind": "raw", "sid": "s", "seq": seq, "line": line.to_string()})
                .to_string()
        };
        let mut lines = vec![
            raw(
                1,
                json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "a1", "name": "Agent", "input": {"description": "Review the diff", "prompt": "go", "run_in_background": true}}]}}),
            ),
            raw(
                2,
                json!({"type": "system", "subtype": "task_started", "task_id": "k1", "run_id": "r1", "tool_use_id": "a1", "description": "Review the diff", "is_backgrounded": true, "task_type": "local_agent"}),
            ),
            raw(3, json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})),
        ];
        let fold = |lines: &[String]| {
            let mut fold = team::DeskFold::new("claude", Vec::new(), true, true).unwrap();
            fold.records(&crate::transcript::parse_all(&(lines.join("\n") + "\n")));
            fold
        };
        let nowhere = std::path::Path::new("no-such-chat.jsonl");
        let blocked = |lines: &[String], sid: &str| {
            let watching = still_running(&fold(lines), nowhere, sid).is_some();
            crate::wake::blocked_reason(crate::wake::Busy { watching, ..Default::default() })
        };
        assert!(blocked(&lines, "s").is_some());
        assert_eq!(blocked(&lines, "s-resumed"), None, "it went with the process that ran it");
        lines.push(raw(4, json!({"type": "system", "subtype": "task_notification", "task_id": "k1", "status": "completed", "summary": ""})));
        assert_eq!(blocked(&lines, "s"), None);
    }

    fn ended(status: WorkStatus, exit_code: Option<i64>) -> BackgroundRun {
        BackgroundRun {
            tool_id: "t1".into(),
            message_id: "m".into(),
            monitor: false,
            label: "deploy log".into(),
            command: Some("tail -f deploy.log".into()),
            started_at: 1_000,
            status,
            exit_code,
            ended_at: Some(2_000),
            task_id: Some("b1".into()),
            output_path: None,
            seen: false,
            awaited: false,
        }
    }

    #[test]
    fn a_watch_s_end_notifies_by_default_and_never_wakes_claude_twice() {
        let done = ended(WorkStatus::Completed, Some(0));
        let failed = ended(WorkStatus::Failed, Some(1));
        assert_eq!(on_watch_end("notify", "claude", &done), WatchEnd::Notify);
        assert_eq!(on_watch_end("", "claude", &failed), WatchEnd::Notify, "notify is the default");
        assert_eq!(on_watch_end("off", "codex", &failed), WatchEnd::Nothing);
        // Claude Code starts a turn of its own when its monitor ends: the engine adds none.
        assert_eq!(on_watch_end("wake", "claude", &failed), WatchEnd::Nothing);
        assert_eq!(on_watch_end("wake", "codex", &done), WatchEnd::Wake);
        // Stopped by the operator or the agent, or gone with its session: no news.
        assert_eq!(on_watch_end("notify", "claude", &ended(WorkStatus::Stopped, None)), WatchEnd::Nothing);
        assert_eq!(on_watch_end("wake", "codex", &ended(WorkStatus::Stopped, None)), WatchEnd::Nothing);
    }

    #[test]
    fn a_wake_says_how_the_watch_ended_and_what_it_last_printed() {
        let line = wake_line(&ended(WorkStatus::Failed, Some(1)), "build ok\nerror: deploy refused\n");
        assert_eq!(line, "[Watch ended] Your background command \"deploy log\" failed with exit code 1. Its last output:\n```\nbuild ok\nerror: deploy refused\n```");
        assert_eq!(wake_line(&ended(WorkStatus::Completed, None), ""), "[Watch ended] Your background command \"deploy log\" finished.");
    }

    #[test]
    fn a_long_line_is_cut_on_a_character() {
        let line = "é".repeat(LINE_CHARS);
        let cut = card_line(&line);
        assert!(cut.ends_with('…') && cut.len() <= LINE_CHARS + 3);
    }
}
