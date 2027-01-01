// The engine's session server: the daemon's control socket and lane in one
// process. It holds PTYs and pipe sessions so closing, crashing or updating
// the app leaves them running, and answers every request on the wire.
//
// One lock holds every session and connection and is never held across an
// await. Children report through their own threads (`process.rs`); each
// connection has a writer task that counts its unwritten backlog, which is
// what backpressure and the staged catch-ups read.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use base64::Engine as _;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch, Notify};

use crate::coordinator_merge::Ending;
use crate::endpoint::{self, Endpoint};
use crate::git;
use crate::mcp_host::McpHost;
use crate::pipe::{LineBuffer, LineSplitter};
use crate::process::{self, ChildEvent, PipeSpec, PtySpec};
use crate::protocol::*;
use crate::questions::now_ms;
use crate::ring::{ModeTracker, SessionRing};
use crate::sync::Locked;
use crate::team;
use crate::thread_chat;
use crate::threads::{self, ChatTarget, TranscriptTail};
use crate::worktrees;

mod automations;
mod background_fetch;
mod browser_serve;
pub(crate) mod chat_cards;
mod chat_images;
mod chat_notices;
mod chat_work;
mod cli_serve;
mod cli_team;
mod cli_threads;
mod files;
mod folder_rename;
mod lan;
mod lands;
mod news;
mod outside_endpoint;
#[cfg(test)]
mod outside_loop_tests;
mod phone_threads;
mod plugins;
mod pr_review;
mod pr_watch;
#[cfg(test)]
mod prompt_watch_tests;
mod run_lifetime;
mod runs;
mod settings_tools;
mod shelf;
mod side_and_fork;
mod sub_thread_turns;
mod teammate_asks;
mod teammate_bar;
mod teammate_cli;
mod thread_chat_read;
mod thread_move;
mod threads_home;
mod tunnels;
mod turn_queue;
mod upgrade;
mod webhooks;
mod worktree_clean;
pub use upgrade::{handoff_format_line, handoff_formats_line, HANDOFF_FORMAT};
#[cfg(test)]
mod automations_tests;
#[cfg(test)]
mod confirm_answers_tests;
#[cfg(test)]
mod provider_race_tests;
#[cfg(test)]
mod run_lifetime_tests;
#[cfg(test)]
mod shelf_tests;
#[cfg(test)]
mod teammate_refs_tests;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod thread_move_tests;
#[cfg(test)]
mod wake_tests;
#[cfg(test)]
mod worktree_clean_tests;

pub const BATCH_WINDOW: Duration = Duration::from_millis(16);
pub const BACKGROUND_WINDOW: Duration = Duration::from_secs(1);
pub const BACKPRESSURE_SLOW_BYTES: usize = 1024 * 1024;
pub const BACKPRESSURE_SHED_BYTES: usize = 4 * 1024 * 1024;
pub const OUTPUT_BATCH_MAX_BYTES: usize = 256 * 1024;
pub const OUTPUT_LIVE_AFTER_INPUT: Duration = Duration::from_millis(250);
const CATCH_UP_BACKLOG: usize = 256 * 1024;
/// What `readThreadChat` sends when the client names no limit, and the most
/// it sends.
const THREAD_CHAT_MESSAGES: usize = 200;
const THREAD_CHAT_MAX_MESSAGES: usize = 2000;
/// How often a watched transcript is read for new lines.
const THREAD_WATCH_POLL: Duration = Duration::from_millis(400);
/// The repo a request is settled with: the one proposed or the operator's pick.
struct RepoPick {
    path: String,
    /// One that is not is linked to the workspace before it is added.
    linked: bool,
    /// Later requests for linked repos on this thread are added unasked.
    always: bool,
    /// Added unasked, by an earlier `always`.
    auto: bool,
    /// A folder outside the workspace, by its absolute path: put on as a
    /// folder the operator picks is, git-initialised when it is no repo.
    anywhere: bool,
}

/// A repo request held as being answered; dropped, it may be answered again.
struct RepoRequestHold {
    engine: Arc<Engine>,
    key: String,
}

impl Drop for RepoRequestHold {
    fn drop(&mut self) {
        self.engine.answering_repo_requests.locked().remove(&self.key);
    }
}

/// `repoRequestAnswered`: what came of the operator's answer, for the
/// notice the answering client shows.
fn repo_request_answered(thread_id: &str, outcome: &crate::repo_requests::Outcome, new_project: bool) -> Map<String, Value> {
    let mut body = msg(json!({
        "type": crate::wire::reply::REPO_REQUEST_ANSWERED,
        "threadId": thread_id,
        "status": outcome.status,
        "repo": outcome.repo,
    }));
    if outcome.status == "added" {
        body.insert("branch".into(), outcome.notice_branch.clone().into());
    }
    if let Some(detail) = outcome.detail.as_deref().filter(|d| !d.is_empty()) {
        body.insert("detail".into(), detail.into());
    }
    if new_project && outcome.status == "failed" {
        body.insert("failedOn".into(), if outcome.failed_to_add { "add" } else { "create" }.into());
    }
    body
}

/// How often a running chat's pane is read for what its tools left.
const PANE_POLL: Duration = Duration::from_millis(500);
/// The wait after a turn before a goal's next prompt.
const GOAL_CONTINUE_DELAY: Duration = Duration::from_secs(3);

/// Claude Code's own compaction, sent as a turn.
const CLAUDE_COMPACT: &str = "/compact";
/// How often a Team watch looks at its files and sessions again.
const TEAM_WATCH_POLL: Duration = Duration::from_millis(700);
/// The most record JSON one `threadRecords` notice carries.
const THREAD_RECORDS_BATCH_BYTES: usize = 4 * 1024 * 1024;

/// Cuts a worktree for each of [repos] on new thread [thread_id], in
/// order, as `addRepoToThread` would but at once: from the trunk as it is
/// here (`worktrees::catch_up` fetches after) on a working branch the
/// thread's agent names. The record as it now stands, and why the first
/// that could not be cut was refused (the rest are not tried).
fn cut_repos(
    root: &Path,
    workspace_dir: &str,
    thread_id: &str,
    record: Value,
    repos: &[String],
    branch_prefix: Option<&str>,
    branch: Option<&str>,
) -> (Value, Option<String>) {
    let mut record = record;
    for folder in repos {
        match worktrees::add_repo_to_thread_as(root, workspace_dir, thread_id, folder, branch_prefix, branch, true) {
            Ok(body) => record = body["thread"].clone(),
            Err((_, why)) => return (record, Some(why)),
        }
    }
    (record, None)
}

/// [records] in runs under [THREAD_RECORDS_BATCH_BYTES], so no notice passes
/// the frame limit; a single larger record goes alone.
fn record_batches(records: Vec<Value>) -> Vec<Vec<Value>> {
    let mut batches = vec![Vec::new()];
    let mut size = 0;
    for record in records {
        let bytes = dart_json(&record).len();
        if size + bytes > THREAD_RECORDS_BATCH_BYTES && !batches.last().unwrap().is_empty() {
            batches.push(Vec::new());
            size = 0;
        }
        size += bytes;
        batches.last_mut().unwrap().push(record);
    }
    batches
}

pub struct Config {
    pub data_root: String,
    pub version: String,
    pub idle_shutdown: Duration,
}

pub struct Engine {
    state: Mutex<State>,
    config: Config,
    endpoint: Mutex<Option<Endpoint>>,
    started: Instant,
    lag: Mutex<LagProbe>,
    /// Wakes the lag meter when a client asks for the measurements.
    lag_asked: Notify,
    /// Counts `paneNudge`s: every running chat's pane loop reads its pane
    /// when this moves, without waiting out its poll.
    pane_nudges: watch::Sender<u64>,
    stop_listening: Notify,
    /// The one lane's data port, still named after draining closes it.
    data_port: AtomicU16,
    stop_data: Notify,
    done: watch::Sender<bool>,
    /// Made on the first `boardMcp`; the host it keeps outlives the engine.
    mcp_host: OnceLock<Arc<McpHost>>,
    /// The process table's last read, which the next one's CPU is measured from.
    sampler: Arc<Mutex<crate::resources::Sampler>>,
    usage: Arc<Mutex<crate::usage::Cache>>,
    /// The side questions being answered (btw1): each one's process, once it
    /// has started, and whether it was told to stop.
    side_questions: Mutex<HashMap<String, SideQuestion>>,
    /// The chats of a process per turn this engine is on a turn of, or
    /// between two turns of a goal: with no process running, their goal is
    /// still not left behind.
    per_turn_chats: Mutex<HashSet<SessionKey>>,
    /// The pane dirs whose queued turns (queue2, `server/turn_queue.rs`)
    /// are being sent; its lock is held over every change to a queue.
    turn_queues: Mutex<HashSet<PathBuf>>,
    /// Sleeping chats being woken (wake1) and the sends waiting on each.
    wakes: crate::wake::Wakes<WakeSend>,
    /// The turns being handed to each chat, by session id: a turn's record
    /// goes in before its chat is on it, and a relaunch ends no chat meanwhile.
    delivering: Mutex<HashMap<String, usize>>,
    /// The repo changes under way, by thread id, taken as each is asked for:
    /// a send made meanwhile is held for the chat the change may relaunch.
    /// Locked before `wakes`.
    repo_changes: Mutex<HashMap<String, RepoChange>>,
    /// The sends taken under a client id, so one made again is not delivered twice.
    sent: crate::wake::Sent,
    /// The quiet-chat suspender has started.
    suspender: AtomicBool,
    /// When a chat a suspend found busy is looked at again.
    suspend_retry: Mutex<HashMap<String, Instant>>,
    /// The teammate chats, by session, that a changed pick ends once their
    /// turn has (tbar1, `server/teammate_bar.rs`): no turn is written to one.
    retired: Mutex<HashSet<String>>,
    /// A Grok chat's CommandSlateMCP and briefing, wired ahead by a pre-warm
    /// or the last turn, so its next turn's process starts at once.
    grok_wired: Mutex<HashMap<SessionKey, (Instant, thread_chat::Wired)>>,
    /// An Antigravity chat's slash commands as a pre-warm's probe last read
    /// them, and when it was asked: nothing runs between its turns to say
    /// them, so they stand in until its next turn reports its own.
    antigravity_probed: Mutex<HashMap<SessionKey, (Instant, Vec<String>)>>,
    /// The repo requests being answered (repo1), by pane and request id.
    answering_repo_requests: Mutex<HashSet<String>>,
    /// The threads whose repos are being put on them: their chats start after.
    setups: Arc<crate::thread_setup::Setups>,
    /// The runs `slatectl` started (cli1), oldest first.
    cli_runs: Mutex<Vec<cli_serve::Run>>,
    /// The agent CLI updater (cliup1). Its clock starts with the first
    /// `cliUpdates`, which only the operator's own window sends, so an
    /// engine nobody uses (a test's, a script's) never updates a CLI.
    cli_updater: OnceLock<Arc<crate::cli_updater::Updater>>,
    /// The bottom bar's account switcher (hacct1), made on the first ask.
    harness_account_hub: OnceLock<Arc<crate::harness_account_hub::Hub>>,
    /// Opt-in LAN TLS listener, pairing codes and paired devices (env1).
    lan: Mutex<lan::LanState>,
    /// Connections to this computer's loopback ports made for clients (tun1).
    tunnels: Mutex<tunnels::Tunnels>,
    /// Agents' browser requests still waiting on an app's real answer (brw2).
    browser_waits: Mutex<browser_serve::BrowserWaits>,
    /// The outside MCP endpoint run here for a client that hosts it (out2),
    /// and the sign-ins waiting on the operator.
    outside: Mutex<outside_endpoint::OutsideHost>,
    outside_gate: outside_endpoint::StartGate,
    /// Held while this engine runs the data root's automations (`automations`).
    automations_lock: Mutex<Option<std::fs::File>>,
    /// Asks for an automations tick now.
    automations_wake: tokio::sync::Notify,
    webhooks: tokio::sync::Mutex<webhooks::Listening>,
    /// Lands under way or settled this session, by id (`thread land`).
    lands: Mutex<HashMap<String, lands::Land>>,
    /// ship1: by thread id, whether the turn its chat is answering came from
    /// the operator typing in that thread (the last words into it, a joined
    /// one included). Absent, as after a restart, is not the operator's.
    operator_turns: Mutex<HashMap<String, bool>>,
    /// Every request not yet answered, which an upgrade (upg1) waits on.
    requests: Arc<upgrade::Requests>,
    /// The build an upgrade will exec, once nothing is mid-way.
    upgrade: Mutex<Option<upgrade::Pending>>,
    /// What this engine reports as daemonVersion: `config.version` until an
    /// app update with this same build relabels it (`relabel`).
    version: Mutex<String>,
    /// Told each time a session's readers park for an upgrade.
    upgrade_parked: Notify,
    /// True while an upgrade parks the sessions: one with nothing left to
    /// read parks on this alone.
    parking: watch::Sender<bool>,
    /// The control socket's listener, which an upgrade hands on (-1 for none).
    listener_fd: std::sync::atomic::AtomicI32,
}

/// A send taken for a chat that is asleep or waking (wake1), held until the
/// chat is up. [client_id] names the client's bubble for it.
struct WakeSend {
    client_id: Option<String>,
    accepted: Instant,
    turn: WakeTurn,
}

enum WakeTurn {
    /// A thread's turn: kept in the transcript as [record], the agent sent [text].
    Thread { record: String, text: String, now: bool },
    /// A teammate's: kept as [record], the agent sent [sent].
    Teammate { record: String, sent: String },
}

/// A turn being handed to chat [sid], counted in `Engine::delivering` while it lives.
struct Delivering {
    engine: Arc<Engine>,
    sid: String,
}

impl Delivering {
    fn new(engine: &Arc<Engine>, sid: &str) -> Self {
        *engine.delivering.locked().entry(sid.to_string()).or_default() += 1;
        Self { engine: engine.clone(), sid: sid.to_string() }
    }
}

impl Drop for Delivering {
    fn drop(&mut self) {
        let mut all = self.engine.delivering.locked();
        if let Some(n) = all.get_mut(&self.sid) {
            *n -= 1;
            if *n == 0 {
                all.remove(&self.sid);
            }
        }
    }
}

/// A thread's repo changes under way, and the chats whose sends they hold.
#[derive(Default)]
struct RepoChange {
    count: usize,
    /// Each chat a send was held for: its workspace as given, its folder, and it.
    chats: Vec<(String, PathBuf, ChatTarget)>,
}

/// A repo change to a thread under way, taken before anything of it is
/// awaited, so no send made after it was asked for overtakes the relaunch
/// it may bring. Dropped, the sends it held that no relaunch took go on.
pub(crate) struct RepoChanging {
    engine: Arc<Engine>,
    thread_id: String,
}

impl Drop for RepoChanging {
    fn drop(&mut self) {
        let chats = {
            let mut all = self.engine.repo_changes.locked();
            let Some(change) = all.get_mut(&self.thread_id) else { return };
            change.count -= 1;
            if change.count > 0 {
                return;
            }
            let chats = std::mem::take(&mut change.chats);
            all.remove(&self.thread_id);
            // Released under the lock, so no send reserves after its change is over.
            chats.into_iter().filter(|(_, _, target)| self.engine.wakes.release(&target.session_key())).collect::<Vec<_>>()
        };
        let Ok(runtime) = tokio::runtime::Handle::try_current() else { return };
        for (given, workspace, target) in chats {
            runtime.spawn(self.engine.clone().wake(given, workspace, target, None, false));
        }
    }
}

/// What a teammate's chat is started from.
struct TeammateStart {
    id: String,
    record: Map<String, Value>,
    folders: Vec<String>,
    hand_off: String,
}

/// A send taken under a client id, until it is handed to the agent or held
/// by a wake, which settles it then. Dropped unsettled, the send was refused:
/// its id is forgotten, so a Retry sends it once more.
struct Taking<'a> {
    engine: &'a Engine,
    id: Option<String>,
    given: String,
    target: ChatTarget,
    teammate: Option<String>,
}

impl Taking<'_> {
    /// Held by a wake, which says how it went.
    fn held(mut self) {
        self.id = None;
    }

    /// Handed to the agent; a repeat waiting on it hears so.
    fn delivered(mut self) {
        if let Some(id) = self.id.take() {
            if self.engine.sent.delivered(&id) {
                self.announce("delivered", &id, json!({}));
            }
        }
    }

    fn announce(&self, state: &str, id: &str, more: Value) {
        let st = self.engine.state.locked();
        self.engine.announce_wake(&st, &self.given, &self.target, self.teammate.as_deref(), state, Some(id), more);
    }
}

impl Drop for Taking<'_> {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            if self.engine.sent.not_sent(&id) {
                self.announce("failed", &id, json!({"reason": "The message wasn't sent.", "reasonKind": "other"}));
            }
        }
    }
}

/// What a chat's session shows of its being busy: on a turn, or at an
/// approval. What waits on it, and the questions on disk, are the caller's.
fn chat_busy(s: &Session) -> crate::wake::Busy {
    crate::wake::Busy {
        working: s.recorder.as_ref().is_some_and(|r| r.turns().open) || s.quiet_turn,
        at_prompt: !s.waiting_approvals().is_empty(),
        pending: false,
        watching: false,
    }
}

/// The teammate chat [m] names: `teammateId`'s own, or with
/// `outsideAgentId`, that outside agent's chat with it (`team::scoped_id`).
fn chat_id_of(m: &Map<String, Value>) -> Result<String, (&'static str, String)> {
    let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
    let (mate, agent) = (text("teammateId"), text("outsideAgentId"));
    if team::scope_of(&mate).1.is_some() {
        return Err((ERROR_UNKNOWN_TEAMMATE, format!("no teammate {mate}")));
    }
    match agent.as_str() {
        "" => Ok(mate),
        a if team::valid_agent_id(a) => Ok(team::scoped_id(&mate, a)),
        a => Err((ERROR_UNKNOWN_TEAMMATE, format!("no outside agent {a}"))),
    }
}

/// The client's id for a send's bubble, when it is one a turn id can be.
fn client_id_of(m: &Map<String, Value>) -> Option<String> {
    m.get("clientId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .map(String::from)
}

/// How often the quiet-chat suspender looks.
const SUSPEND_POLL: Duration = Duration::from_secs(30);

/// How long a Grok or Antigravity chat's wiring is reused for its next turn.
const GROK_WIRED_FOR: Duration = Duration::from_secs(10 * 60);

/// How long an Antigravity chat's probed commands stand before a pre-warm asks again.
const ANTIGRAVITY_PROBED_FOR: Duration = Duration::from_secs(60);

/// How long an `agy acp` whose turn has ended is given to exit on its own.
const ACP_EXIT_GRACE: Duration = Duration::from_secs(3);

/// How long a stopped Antigravity turn is given to answer `session/cancel`
/// before its process is ended.
const ACP_CANCEL_WAIT: Duration = Duration::from_secs(3);

#[derive(Default)]
struct SideQuestion {
    pid: Option<i64>,
    stopped: bool,
}

/// The side chat (side1) a side question's answer is filed on.
struct KeptSide {
    workspace: PathBuf,
    /// The workspace as the client names it, for the notice.
    workspace_dir: String,
    thread_id: String,
    chat_id: String,
}

#[derive(Default)]
struct State {
    sessions: indexmap::IndexMap<String, Session>,
    by_key: HashMap<SessionKey, String>,
    conns: HashMap<u64, Conn>,
    session_counter: u64,
    conn_counter: u64,
    watch_counter: u64,
    timer_gen: u64,
    idle_gen: u64,
    draining: bool,
    shut_down: bool,
    base_env: Option<HashMap<String, String>>,
}

struct Session {
    id: String,
    key: SessionKey,
    label: String,
    started_at: String,
    pid: i64,
    attached: HashSet<u64>,
    exit_code: Option<i64>,
    bytes_in: u64,
    bytes_out: u64,
    flushes: u64,
    input: Option<process::Input>,
    /// What its child is reached by, for an upgrade to hand on.
    fds: process::Fds,
    /// Set once its readers stopped for an upgrade (`server/upgrade.rs`).
    parked: Option<upgrade::Parked>,
    exited: watch::Sender<bool>,
    /// The child process has ended; `exited` waits for its output to drain.
    reaped: watch::Sender<bool>,
    /// The folder it was started in, empty when the request named none; a
    /// worktree is never deleted under a live one.
    cwd: String,
    /// Set on a thread's chat the engine started: its output goes into the
    /// thread's transcript.
    recorder: Option<thread_chat::Recorder>,
    /// The tool uses such a chat waits on the operator for.
    approvals: crate::tool_approvals::Pending,
    /// The running turn is the engine's own (an idle compaction), so its
    /// ending is not announced as agent news.
    quiet_turn: bool,
    /// Set on a Codex chat: what speaks its app-server's wire.
    codex: Option<crate::codex_chat::Driver>,
    /// Set on an Antigravity turn: what speaks its `agy acp` wire.
    acp: Option<crate::antigravity_chat::Driver>,
    /// What a new conversation is told ahead of the operator's first turn.
    briefing: Option<String>,
    /// The model and reasoning level a thread's chat process is on: what it
    /// was started with, then what a Claude Code chat was last switched to.
    /// None for Codex, whose turns each carry theirs, and when not known.
    on: Option<crate::providers::Pick>,
    /// Last written to or heard from, which a quiet chat's suspend counts from.
    last_active: Instant,
    /// Started by a pre-warm and sent nothing since: stopped after the
    /// suspend grace even while auto-suspend is off.
    prewarm_unused: bool,
    /// When the turn last written was sent, until its first reply token.
    awaiting_token: Option<Instant>,
    /// The teammate whose chat this is, for its wake notices.
    teammate_id: Option<String>,
    /// The chat this session is, set on one the engine started.
    chat: Option<ChatTarget>,
    /// Incremental streamed character count for the current Claude Code message.
    streamed_chars: i64,
    body: Body,
}

enum Body {
    Pty(Box<PtyBody>),
    Pipe(LineBuffer),
}

struct PtyBody {
    master: process::Master,
    ring: SessionRing,
    modes: ModeTracker,
    cols: u16,
    rows: u16,
    cwd: String,
    thread: String,
}

impl Session {
    fn running(&self) -> bool {
        self.exit_code.is_none()
    }

    /// Its chat resumed a conversation the CLI no longer has (`TurnState::lost`).
    fn lost_conversation(&self) -> bool {
        self.recorder.as_ref().is_some_and(|r| r.turns().lost)
    }

    /// The tool uses it waits on the operator for, as the wire's
    /// `ToolApproval`s, from whichever driver holds them.
    fn waiting_approvals(&self) -> Vec<Value> {
        if let Some(codex) = &self.codex {
            return codex.approvals_json();
        }
        if let Some(acp) = &self.acp {
            return acp.approvals_json();
        }
        self.approvals.to_json().as_array().cloned().unwrap_or_default()
    }

    /// The operator's answer to one of them; None when nothing waits on it.
    /// Codex and an ACP agent keep an allow for good themselves; nothing goes in the file.
    fn settle_approval(&mut self, request_id: &str, allow: bool, remember: bool) -> Option<crate::tool_approvals::Settled> {
        let own = |line: String| crate::tool_approvals::Settled { lines: vec![line], remembered: None };
        if let Some(codex) = self.codex.as_mut() {
            return codex.settle(request_id, allow, remember).map(own);
        }
        if let Some(acp) = self.acp.as_mut() {
            return acp.settle(request_id, allow, remember).map(own);
        }
        self.approvals.settle(request_id, allow, remember)
    }

    /// Settles all of them with nobody there to ask.
    fn settle_unattended(&mut self, allow: bool) -> Vec<String> {
        if let Some(codex) = self.codex.as_mut() {
            return codex.settle_unattended(allow);
        }
        if let Some(acp) = self.acp.as_mut() {
            return acp.settle_unattended(allow);
        }
        self.approvals.settle_unattended(allow)
    }

    fn kind(&self) -> &'static str {
        match self.body {
            Body::Pty(_) => KIND_PTY,
            Body::Pipe(_) => KIND_PIPE,
        }
    }

    fn buffered_bytes(&self) -> usize {
        match &self.body {
            Body::Pty(p) => p.ring.len(&p.modes.restore()),
            Body::Pipe(b) => b.bytes(),
        }
    }

    fn info(&self) -> SessionInfo<'_> {
        SessionInfo {
            session_id: &self.id,
            key: &self.key,
            pid: self.pid,
            running: self.running(),
            buffered_bytes: self.buffered_bytes(),
            started_at: &self.started_at,
            label: &self.label,
            exit_code: self.exit_code,
            attached: !self.attached.is_empty(),
            kind: self.kind(),
        }
    }

    fn info_json(&self) -> Value {
        Value::Object(self.info().to_json())
    }

    /// What `list` reports: a PTY adds its size, folder and thread.
    fn list_json(&self) -> Value {
        match &self.body {
            Body::Pty(p) => Value::Object(self.info().pty_json(p.cols, p.rows, &p.cwd, &p.thread)),
            Body::Pipe(_) => self.info_json(),
        }
    }

    /// The ring's catch-up: the last [STAGED_TAIL_BYTES] for a hidden pane.
    fn ring_catch_up(&self, staged: bool) -> Option<(Vec<u8>, bool)> {
        let Body::Pty(p) = &self.body else {
            return None;
        };
        let modes = p.modes.restore();
        Some(if staged { p.ring.tail(STAGED_TAIL_BYTES, &modes) } else { (p.ring.snapshot(&modes), false) })
    }
}

/// One socket's writer queue and the backlog it has not yet written.
struct Link {
    tx: mpsc::UnboundedSender<Vec<u8>>,
    pending: Arc<AtomicUsize>,
    sent: Arc<AtomicU64>,
}

impl Link {
    fn send(&self, frame: Vec<u8>) {
        self.pending.fetch_add(frame.len(), Ordering::Relaxed);
        if self.tx.send(frame).is_err() {
            self.pending.store(0, Ordering::Relaxed);
        }
    }
}

/// A writer task for one socket half; [on_written] runs when its queue empties.
fn spawn_writer<W: tokio::io::AsyncWrite + Unpin + Send + 'static>(
    mut wr: W,
    on_written: impl Fn() + Send + 'static,
) -> (Link, tokio::task::JoinHandle<()>) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
    let pending = Arc::new(AtomicUsize::new(0));
    let sent = Arc::new(AtomicU64::new(0));
    let link = Link { tx, pending: pending.clone(), sent: sent.clone() };
    let task = tokio::spawn(async move {
        while let Some(frame) = rx.recv().await {
            if wr.write_all(&frame).await.is_err() {
                break;
            }
            pending.fetch_sub(frame.len().min(pending.load(Ordering::Relaxed)), Ordering::Relaxed);
            sent.fetch_add(frame.len() as u64, Ordering::Relaxed);
            if rx.is_empty() {
                on_written();
            }
        }
        let _ = wr.shutdown().await;
    });
    (link, task)
}

/// How a client reached the engine: local loopback TCP (plaintext, loopback token)
/// or the opt-in LAN TLS listener (encrypted, per-device token).
#[derive(Clone, Debug, PartialEq, Eq)]
enum ConnOrigin {
    Loopback,
    Lan { device_id: Option<String> },
}

/// One app's connection. Session traffic (output, lines, notices and the
/// replies a lane gives) goes on its data socket once one is linked (`par1`),
/// else on the control socket; backpressure reads whichever carries it.
struct Conn {
    control: Link,
    data: Option<Link>,
    origin: ConnOrigin,
    /// Set to drop this connection (kill switch or device revoke). A flag, not
    /// a `Notify`: its reader may be inside a request when it is set, and
    /// must still see it once that request is answered.
    disconnect: watch::Sender<bool>,
    authenticated: bool,
    background: bool,
    background_sessions: HashSet<String>,
    streaming: HashSet<String>,
    gaps: HashSet<String>,
    outboxes: HashMap<String, Outbox>,
    slow: bool,
    catch_ups: VecDeque<CatchUp>,
    closed: bool,
    /// Thread id to the generation of its transcript watch; a watch task
    /// whose generation is gone stops.
    thread_watches: HashMap<String, u64>,
    /// Asked for `threadsChanged` after every thread write (`watchThreads`).
    watches_threads: bool,
    /// Said with `watchThreads` that it answers every `browserControl` once (brw2).
    answers_browser: bool,
    /// Said with `watchThreads` that it shows and answers `operatorConfirm`
    /// cards (cfm2): a paired computer's app, beside the hosting windows.
    answers_confirms: bool,
    /// Asked for `agentNews` (`watchAgentNews`).
    watches_news: bool,
    /// Workspace dir (as given) to the generation of its Team watch.
    team_watches: HashMap<String, u64>,
    /// Sent `hostOutsideAgents`: the outside MCP endpoint runs while it is
    /// open, and it is asked about each first sign-in.
    hosts_outside: bool,
    /// Sent `watchOperatorPrompts` (a paired computer's app): told the
    /// hosts' confirm and sign-in prompts, and may answer them.
    watches_prompts: bool,
    /// The workspaces that host has open, in the order they opened: the
    /// only ones the thread verbs see.
    outside_open: Vec<String>,
    /// The workspace dir (as given) whose `plugins/` this connection is told
    /// `pluginsChanged` about (`watchPlugins`).
    plugins_watch: Option<String>,
    id: u64,
    /// The engine's unanswered requests, which its replies settle.
    requests: Arc<upgrade::Requests>,
}

impl Conn {
    fn session_link(&self) -> &Link {
        self.data.as_ref().unwrap_or(&self.control)
    }

    /// The data socket's backlog. A relayed connection (no data socket) has
    /// no limit, as the daemon's lanes measure only the socket they write.
    fn pending(&self) -> usize {
        self.data.as_ref().map_or(0, |link| link.pending.load(Ordering::Relaxed))
    }

    fn shedding(&self) -> bool {
        self.pending() >= BACKPRESSURE_SHED_BYTES
    }

    fn hidden(&self, sid: &str) -> bool {
        self.background || self.background_sessions.contains(sid)
    }

    fn window_for(&self, sid: &str) -> Duration {
        if self.hidden(sid) || self.slow {
            BACKGROUND_WINDOW
        } else {
            BATCH_WINDOW
        }
    }

    /// A session frame, on the data socket when linked.
    fn send(&self, frame: Vec<u8>) {
        if self.closed || frame.is_empty() {
            return;
        }
        self.session_link().send(frame);
    }

    /// A lane's reply or notice, in order with the session's output.
    fn reply(&self, message: Value) {
        self.requests.answered(self.id, &message);
        self.send(control_frame(&message));
    }

    /// A reply on the control socket.
    fn control(&self, message: Value) {
        self.requests.answered(self.id, &message);
        if !self.closed {
            self.control.send(control_frame(&message));
        }
    }
}

/// One session's batched output to one connection.
struct Outbox {
    window: Duration,
    live_since: Option<Instant>,
    bytes: Vec<u8>,
    lines: Vec<Line>,
    pending: usize,
    timer: Option<u64>,
}

impl Outbox {
    fn new(window: Duration) -> Self {
        Outbox { window, live_since: None, bytes: Vec::new(), lines: Vec::new(), pending: 0, timer: None }
    }

    fn is_empty(&self) -> bool {
        self.bytes.is_empty() && self.lines.is_empty()
    }

    fn live(&self) -> bool {
        self.live_since.is_some_and(|t| t.elapsed() < OUTPUT_LIVE_AFTER_INPUT)
    }

    fn take_frames(&mut self, sid: &str) -> Vec<Vec<u8>> {
        let mut frames = Vec::new();
        if !self.bytes.is_empty() {
            frames.push(session_frame(FRAME_OUTPUT, sid, &std::mem::take(&mut self.bytes)));
        }
        if !self.lines.is_empty() {
            frames.extend(lines_frames(sid, &std::mem::take(&mut self.lines)));
        }
        self.pending = 0;
        frames
    }
}

enum OutData<'a> {
    Bytes(&'a [u8]),
    Lines(&'a [Line]),
}

struct CatchUp {
    sid: String,
    id: Option<Value>,
    reused: bool,
    staged: bool,
    replay: bool,
    gap: bool,
}

/// `'id': ?id`: the request id, only when the request carried one.
fn with_id(mut message: Map<String, Value>, id: &Option<Value>) -> Value {
    if let Some(id) = id.clone().filter(|v| !v.is_null()) {
        let mut out = Map::new();
        let mut rest = message.into_iter();
        if let Some((k, v)) = rest.next() {
            out.insert(k, v);
        }
        out.insert("id".into(), id);
        out.extend(rest);
        message = out;
    }
    Value::Object(message)
}

fn msg(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// The ids among [records] whose chat is on a turn. A chat the engine records
/// is working only while a turn is open, since a stream-json CLI stays up
/// between turns; one it does not record (the app's) while its process runs.
fn working_threads(st: &State, records: &[Value]) -> Vec<String> {
    records
        .iter()
        .filter_map(|r| r.get("id").and_then(Value::as_str))
        .filter(|id| {
            let prefix = format!("chat:{id}:");
            st.by_key.iter().any(|(key, sid)| {
                key.pane_id.starts_with(&prefix)
                    && st
                        .sessions
                        .get(sid)
                        .is_some_and(|s| s.running() && matches!(s.body, Body::Pipe(_)) && s.recorder.as_ref().is_none_or(|r| r.turns().open))
            })
        })
        .map(str::to_string)
        .collect()
}

/// [working] with the ids among [records] that an agent's run keeps
/// working (runcard1), each once.
fn with_runs(mut working: Vec<String>, records: &[Value], runs: &HashSet<String>) -> Vec<String> {
    let more: Vec<String> = records
        .iter()
        .filter_map(|r| r.get("id").and_then(Value::as_str))
        .filter(|id| runs.contains(*id) && !working.iter().any(|w| w == id))
        .map(str::to_string)
        .collect();
    working.extend(more);
    working
}

fn error(id: &Option<Value>, message: &str) -> Value {
    with_id(msg(json!({"type": "error", "message": message})), id)
}

/// The checkouts whose PRs/MRs a thread, or else a folder, shows.
fn request_places(root: &Path, ws: &Path, thread_id: &str, folder: &str) -> Result<Vec<crate::pull_requests::Place>, (&'static str, String)> {
    let reads = git::Reads { native: crate::settings::native_git_probes(root), local_base: crate::workspace_settings::diff_base_local(ws) };
    // A thread's places carry its branches; a folder's carry none, so its repo's open ones are listed.
    if !thread_id.is_empty() {
        let records = threads::read_threads(ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
        let record = records
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id))
            .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
        Ok(crate::thread_list::ci_targets_of(&git::thread_checkouts(record, reads))
            .into_iter()
            .map(|t| crate::pull_requests::Place { repo: t.repo, dir: t.dir, branch: Some(t.branch) })
            .collect())
    } else {
        let record = threads::folder_record(root, ws, folder).map_err(|e| (ERROR_BAD_REQUEST, e))?;
        Ok(git::thread_checkouts(&record, reads)
            .iter()
            .filter(|c| c.get("error").is_none())
            .filter_map(|c| {
                let (folder, path) = (c.get("folder").and_then(Value::as_str)?, c.get("path").and_then(Value::as_str)?);
                Some(crate::pull_requests::Place { repo: crate::link_snapshot::folder_leaf(folder), dir: path.to_string(), branch: None })
            })
            .collect())
    }
}

fn coded_error(id: &Option<Value>, code: &str, message: &str) -> Value {
    with_id(msg(json!({"type": "error", "code": code, "message": message})), id)
}

fn ok(id: &Option<Value>) -> Value {
    with_id(msg(json!({"type": "ok"})), id)
}

fn string_map(raw: Option<&Value>) -> HashMap<String, String> {
    raw.and_then(Value::as_object).map(|m| m.iter().filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string()))).collect()).unwrap_or_default()
}

fn log(message: impl AsRef<str>) {
    println!("[engine] {}", message.as_ref());
}

impl Engine {
    pub fn new(config: Config) -> Arc<Engine> {
        let (done, _) = watch::channel(false);
        Arc::new(Engine {
            side_questions: Mutex::new(HashMap::new()),
            per_turn_chats: Mutex::new(HashSet::new()),
            turn_queues: Mutex::new(HashSet::new()),
            wakes: Default::default(),
            delivering: Mutex::new(HashMap::new()),
            repo_changes: Mutex::new(HashMap::new()),
            sent: Default::default(),
            suspender: AtomicBool::new(false),
            suspend_retry: Mutex::new(HashMap::new()),
            retired: Mutex::new(HashSet::new()),
            grok_wired: Mutex::new(HashMap::new()),
            antigravity_probed: Mutex::new(HashMap::new()),
            answering_repo_requests: Mutex::new(HashSet::new()),
            setups: Default::default(),
            cli_runs: Mutex::new(Vec::new()),
            cli_updater: OnceLock::new(),
            harness_account_hub: OnceLock::new(),
            lan: Mutex::new(lan::LanState::load(Path::new(&config.data_root))),
            tunnels: Mutex::new(tunnels::Tunnels::default()),
            browser_waits: Mutex::new(browser_serve::BrowserWaits::default()),
            outside: Mutex::new(outside_endpoint::OutsideHost::default()),
            outside_gate: outside_endpoint::StartGate::new(()),
            automations_lock: Mutex::default(),
            automations_wake: tokio::sync::Notify::new(),
            webhooks: tokio::sync::Mutex::default(),
            lands: Mutex::new(HashMap::new()),
            operator_turns: Mutex::new(HashMap::new()),
            state: Mutex::new(State::default()),
            version: Mutex::new(config.version.clone()),
            config,
            endpoint: Mutex::new(None),
            started: Instant::now(),
            lag: Mutex::new(LagProbe::default()),
            lag_asked: Notify::new(),
            pane_nudges: watch::channel(0).0,
            stop_listening: Notify::new(),
            data_port: AtomicU16::new(0),
            stop_data: Notify::new(),
            done,
            mcp_host: OnceLock::new(),
            sampler: Arc::default(),
            usage: Arc::default(),
            requests: Arc::default(),
            upgrade: Mutex::new(None),
            upgrade_parked: Notify::new(),
            parking: watch::channel(false).0,
            listener_fd: std::sync::atomic::AtomicI32::new(-1),
        })
    }

    pub fn endpoint(&self) -> Option<Endpoint> {
        self.endpoint.locked().clone()
    }

    /// What this engine reports as daemonVersion, a relabel's included.
    pub fn version(&self) -> String {
        self.version.locked().clone()
    }

    /// The welcome's fields that say which engine this is.
    fn welcome_identity(&self) -> Map<String, Value> {
        let mut identity = Map::new();
        identity.insert("daemonVersion".into(), json!(self.version()));
        if let Some(id) = crate::build_id::build_id() {
            identity.insert("buildId".into(), json!(id));
        }
        identity
    }

    /// Binds an ephemeral loopback port (never the wildcard), mints a token
    /// and publishes both. The caller settles a start race.
    pub async fn start(self: &Arc<Self>) -> std::io::Result<()> {
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let endpoint = Endpoint { port: listener.local_addr()?.port(), token: endpoint::new_token() };
        self.listen(listener, endpoint).await
    }

    /// Serves [listener] as [endpoint], with a fresh data port, and starts
    /// what runs beside the sessions.
    async fn listen(self: &Arc<Self>, listener: TcpListener, endpoint: Endpoint) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            self.listener_fd.store(listener.as_raw_fd(), Ordering::SeqCst);
        }
        let data = TcpListener::bind("127.0.0.1:0").await?;
        self.data_port.store(data.local_addr()?.port(), Ordering::Relaxed);
        let eng = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    accepted = data.accept() => {
                        if let Ok((stream, _)) = accepted {
                            tokio::spawn(eng.clone().data_connection(stream));
                        }
                    }
                    _ = eng.stop_data.notified() => break,
                }
            }
        });
        endpoint::write_endpoint(&self.config.data_root, &endpoint)?;
        log(format!("listening on 127.0.0.1:{}", endpoint.port));
        *self.endpoint.locked() = Some(endpoint);
        let root = PathBuf::from(&self.config.data_root);
        tokio::task::spawn_blocking(move || crate::threads_home::settle(&root));

        let eng = self.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        if let Ok((stream, _)) = accepted {
                            tokio::spawn(eng.clone().connection(stream));
                        }
                    }
                    _ = eng.stop_listening.notified() => break,
                }
            }
        });

        // The lag meter: how late a 10 ms sleep wakes. It runs only while a
        // client is reading it, since each sample wakes the process.
        let eng = self.clone();
        tokio::spawn(async move {
            let period = Duration::from_millis(10);
            let mut done = eng.done.subscribe();
            while !*done.borrow() {
                if !eng.lag.locked().watched(Instant::now()) {
                    tokio::select! {
                        _ = eng.lag_asked.notified() => {}
                        _ = done.changed() => {}
                    }
                    continue;
                }
                let last = Instant::now();
                tokio::time::sleep(period).await;
                let drift = last.elapsed().saturating_sub(period);
                eng.lag.locked().record(drift.as_micros() as i64);
            }
        });

        self.watch_user_plugins();
        self.run_worktree_cleanup();
        self.announce_turns();
        self.announce_setups();
        self.announce_git();
        tokio::spawn(self.clone().resume_queues());
        self.run_automations();
        self.run_shelf();
        self.run_background_fetch();
        self.maybe_start_lan().await;

        let mut st = self.state.locked();
        self.arm_idle(&mut st);
        Ok(())
    }

    pub async fn wait_done(&self) {
        let mut rx = self.done.subscribe();
        while !*rx.borrow() {
            if rx.changed().await.is_err() {
                break;
            }
        }
    }

    async fn connection(self: Arc<Self>, stream: TcpStream) {
        // Nagle off: a PTY stream is keystrokes and small repaints.
        let _ = stream.set_nodelay(true);
        self.serve_stream(stream, ConnOrigin::Loopback).await;
    }

    /// Route-agnostic connection loop: serves the framed wire protocol over any
    /// async byte stream (loopback TCP, LAN TLS, or a future relay TLS stream).
    async fn serve_stream<S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static>(self: Arc<Self>, stream: S, origin: ConnOrigin) {
        let (mut rd, wr) = tokio::io::split(stream);
        let (disconnect, mut dropped) = watch::channel(false);
        let over_lan = matches!(origin, ConnOrigin::Lan { .. });
        let (id, writer) = {
            let mut st = self.state.locked();
            st.conn_counter += 1;
            let id = st.conn_counter - 1;
            let eng = self.clone();
            let (control, writer) = spawn_writer(wr, move || eng.on_written(id));
            st.conns.insert(
                id,
                Conn {
                    control,
                    data: None,
                    origin: origin.clone(),
                    disconnect,
                    authenticated: false,
                    background: false,
                    background_sessions: HashSet::new(),
                    streaming: HashSet::new(),
                    gaps: HashSet::new(),
                    outboxes: HashMap::new(),
                    slow: false,
                    catch_ups: VecDeque::new(),
                    closed: false,
                    thread_watches: HashMap::new(),
                    watches_threads: false,
                    answers_browser: false,
                    answers_confirms: false,
                    watches_news: false,
                    team_watches: HashMap::new(),
                    hosts_outside: false,
                    watches_prompts: false,
                    outside_open: Vec::new(),
                    plugins_watch: None,
                    id,
                    requests: self.requests.clone(),
                },
            );
            self.arm_idle(&mut st);
            (id, writer)
        };
        log(format!("client {id} connected ({origin:?})"));
        // A LAN client whose handshake finished after the kill switch closed
        // the listener was not in `conns` when the switch dropped the others.
        if over_lan && !self.lan_listening() {
            self.drop_connection(id);
            writer.abort();
            return;
        }

        let mut reader = FrameReader::with_limit(PRE_AUTH_MAX_FRAME_BYTES);
        let mut authenticated = false;
        let mut buf = vec![0u8; 64 * 1024];
        // A LAN peer that neither signs in nor pairs is not held open for it.
        let connected = tokio::time::Instant::now();
        let mut sign_in_by = connected + lan::LAN_AUTH_TIMEOUT;
        'read: loop {
            let n = tokio::select! {
                biased;
                // Also taken when the flag was set while a request was being served.
                _ = dropped.wait_for(|gone| *gone) => break,
                () = tokio::time::sleep_until(sign_in_by), if over_lan && !authenticated => {
                    match self.lan_auth_deadline(id, connected) {
                        Some(later) => {
                            sign_in_by = later;
                            continue;
                        }
                        None => {
                            log(format!("LAN client {id} did not sign in in time - dropping it"));
                            break;
                        }
                    }
                }
                res = rd.read(&mut buf) => match res {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                },
            };
            reader.push(&buf[..n]);
            loop {
                let frame = match reader.next_frame() {
                    Ok(Some(frame)) => frame,
                    Ok(None) => break,
                    Err(e) => {
                        log(format!("client {id} sent a bad frame (length {}) - dropping it", e.0));
                        break 'read;
                    }
                };
                if !self.clone().handle_frame(id, frame).await {
                    break 'read;
                }
                // Revoked or switched off mid-request: none of its buffered frames are served.
                if *dropped.borrow() {
                    break 'read;
                }
                if !authenticated && self.authenticated(id) {
                    authenticated = true;
                    reader.set_limit(MAX_FRAME_BYTES);
                }
            }
        }
        self.drop_connection(id);
        // Dropping the connection closed the writer's queue: it sends what is
        // left (a refusal's reason) and shuts the socket, unless the peer
        // stopped reading.
        let abort = writer.abort_handle();
        if tokio::time::timeout(Duration::from_secs(2), writer).await.is_err() {
            abort.abort();
        }
    }

    fn authenticated(&self, id: u64) -> bool {
        self.state.locked().conns.get(&id).is_some_and(|c| c.authenticated)
    }

    /// A data socket (`par1`): its first frame must be a `hello` with the
    /// token and the control connection it belongs to. From then on it
    /// carries that connection's session traffic, and its input.
    async fn data_connection(self: Arc<Self>, stream: TcpStream) {
        let _ = stream.set_nodelay(true);
        let (mut rd, wr) = stream.into_split();
        let mut wr = Some(wr);
        let mut linked: Option<u64> = None;
        let mut reader = FrameReader::with_limit(PRE_AUTH_MAX_FRAME_BYTES);
        let mut buf = vec![0u8; 64 * 1024];
        'read: loop {
            let n = match rd.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => n,
            };
            reader.push(&buf[..n]);
            loop {
                let frame = match reader.next_frame() {
                    Ok(Some(frame)) => frame,
                    Ok(None) => break,
                    Err(_) => break 'read,
                };
                if let Some(cid) = linked {
                    if frame.kind != FRAME_INPUT {
                        continue;
                    }
                    let mut st = self.state.locked();
                    if !st.conns.contains_key(&cid) {
                        break 'read;
                    }
                    if let Some((sid, data)) = frame.session_payload() {
                        self.input(&mut st, &sid, data);
                    }
                    continue;
                }
                let Some(writer) = wr.take() else {
                    break 'read;
                };
                match self.link_data(&frame, writer) {
                    Ok(cid) => {
                        linked = Some(cid);
                        reader.set_limit(MAX_FRAME_BYTES);
                    }
                    Err(writer) => {
                        if let Some(mut writer) = writer {
                            let refusal = control_frame(&json!({"type": "error", "message": "not authenticated"}));
                            let _ = writer.write_all(&refusal).await;
                            let _ = writer.shutdown().await;
                        }
                        break 'read;
                    }
                }
            }
        }
        if let Some(cid) = linked {
            let mut st = self.state.locked();
            if let Some(conn) = st.conns.get_mut(&cid) {
                // Unlinked, the session traffic falls back to the control socket.
                conn.data = None;
            }
        }
    }

    /// Links a data socket to the connection its `hello` names; the writer
    /// comes back to say no with, or None when the refusal is silent.
    fn link_data(self: &Arc<Self>, frame: &Frame, writer: tokio::net::tcp::OwnedWriteHalf) -> Result<u64, Option<tokio::net::tcp::OwnedWriteHalf>> {
        let hello = (frame.kind == FRAME_CONTROL).then(|| frame.json()).flatten();
        let token = self.endpoint().map(|e| e.token).unwrap_or_default();
        let Some(hello) = hello.filter(|m| {
            m.get("type").and_then(Value::as_str) == Some("hello")
                && m.get("token").and_then(Value::as_str).is_some_and(|t| endpoint::secrets_match(t, &token))
                && m.get("link").is_some_and(Value::is_u64)
        }) else {
            return Err(Some(writer));
        };
        let cid = hello["link"].as_u64().unwrap_or_default();
        let mut st = self.state.locked();
        let Some(conn) = st.conns.get_mut(&cid).filter(|c| c.data.is_none()) else {
            return Err(None);
        };
        let eng = self.clone();
        let (link, _) = spawn_writer(writer, move || eng.on_written(cid));
        link.send(control_frame(&ok(&hello.get("id").cloned())));
        conn.data = Some(link);
        log(format!("client {cid} linked a data socket"));
        Ok(cid)
    }

    fn drop_connection(self: &Arc<Self>, id: u64) {
        let mut st = self.state.locked();
        let Some(mut conn) = st.conns.remove(&id) else {
            return;
        };
        conn.closed = true;
        for sid in conn.streaming.drain() {
            if let Some(s) = st.sessions.get_mut(&sid) {
                s.attached.remove(&id);
            }
        }
        log(format!("client {id} disconnected ({} sessions held)", st.sessions.len()));
        self.arm_idle(&mut st);
        drop(st);
        self.close_tunnels_of(id);
        self.browser_answerer_gone(id);
        // A computer that left part way through pairing is no longer asked about.
        if matches!(conn.origin, ConnOrigin::Lan { .. }) {
            self.forget_nearby_pairing(id);
        }
        if conn.hosts_outside || conn.answers_confirms || conn.watches_prompts {
            self.reconcile_outside();
        }
    }

    /// The writer emptied its queue: the backlog may have fallen under a
    /// threshold.
    fn on_written(self: &Arc<Self>, id: u64) {
        let mut st = self.state.locked();
        self.check_pressure(&mut st, id);
        if st.conns.get(&id).is_some_and(|c| !c.catch_ups.is_empty()) {
            self.pump_catch_ups(&mut st, id);
        }
    }

    /// False drops the connection.
    async fn handle_frame(self: Arc<Self>, id: u64, frame: Frame) -> bool {
        if frame.kind == FRAME_INPUT {
            let mut st = self.state.locked();
            // Input frames need the token gate too.
            if !st.conns.get(&id).is_some_and(|c| c.authenticated) {
                log(format!("client {id} sent input unauthenticated - dropping it"));
                return false;
            }
            if let Some((sid, data)) = frame.session_payload() {
                if tunnels::is_tunnel(&sid) {
                    drop(st);
                    self.tunnel_input(id, &sid, data);
                    return true;
                }
                self.input(&mut st, &sid, data);
            }
            return true;
        }
        if frame.kind != FRAME_CONTROL {
            return true;
        }
        let Some(message) = frame.json() else {
            log(format!("client {id} sent an unparseable control frame"));
            return true;
        };
        let rid = message.get("id").cloned();
        let kind = match message.get("type") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
            None => "null".into(),
        };
        self.requests.asked(id, rid.as_ref(), &kind);
        self.dispatch(id, &kind, &message, rid).await
    }

    fn reply(&self, st: &State, id: u64, message: Value) {
        if let Some(conn) = st.conns.get(&id) {
            conn.control(message);
        }
    }

    /// Tells every `watchThreads` connection that [thread_id]'s record in
    /// [workspace_dir] was rewritten, so an open app reloads it before its
    /// next change to that record.
    fn announce_thread(&self, st: &State, workspace_dir: &str, thread_id: &str) {
        let event = json!({
            "type": "threadsChanged",
            "workspaceDir": workspace_dir,
            "threadId": thread_id,
        });
        for conn in st.conns.values().filter(|c| c.watches_threads) {
            conn.control(event.clone());
        }
        // A worktree made or removed is watched or let go.
        crate::git_watch::poke();
    }

    /// `threadsChanged` with `git` whenever the git watcher reread threads'
    /// counts after a write in their checkouts (`git_watch`): one per
    /// workspace, naming every thread it reread.
    fn announce_git(self: &Arc<Self>) {
        crate::git_watch::start(PathBuf::from(&self.config.data_root));
        let mut changes = crate::git_watch::subscribe();
        let eng = self.clone();
        tokio::spawn(async move {
            loop {
                let (workspace, threads) = match changes.recv().await {
                    Ok(changed) => changed,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                let Some(first) = threads.first() else { continue };
                let event = json!({
                    "type": "threadsChanged",
                    "workspaceDir": workspace,
                    "threadId": first,
                    "threadIds": threads,
                    "git": true,
                });
                let st = eng.state.locked();
                for conn in st.conns.values().filter(|c| c.watches_threads) {
                    conn.control(event.clone());
                }
            }
        });
    }

    /// `turnsChanged` to every connection that watches threads or the
    /// thread, whenever a thread's checkpoint log is written; and first, the
    /// turns a previous engine left open, ended.
    fn announce_turns(self: &Arc<Self>) {
        let mut changes = crate::thread_checkpoints::subscribe();
        let eng = self.clone();
        tokio::spawn(async move {
            loop {
                let (workspace, thread) = match changes.recv().await {
                    Ok(changed) => changed,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                let event = json!({
                    "type": "turnsChanged",
                    "workspaceDir": workspace.to_string_lossy(),
                    "threadId": thread,
                });
                let st = eng.state.locked();
                for conn in st.conns.values().filter(|c| c.watches_threads || c.thread_watches.contains_key(&thread)) {
                    conn.control(event.clone());
                }
            }
        });
        let root = PathBuf::from(&self.config.data_root);
        tokio::task::spawn_blocking(move || {
            let listed = threads::workspaces(&root).unwrap_or_default();
            for dir in listed.iter().filter_map(|w| w.get("workspaceDir").and_then(Value::as_str)) {
                for thread in crate::thread_checkpoints::close_stale(Path::new(dir)) {
                    log(format!("ended the turn a previous engine left open on {thread}"));
                }
            }
        });
    }

    /// `threadsChanged` whenever a worktree's setup is filed queued or
    /// running (`setup_queue`), so a thread waiting its turn says so.
    fn announce_setups(self: &Arc<Self>) {
        let mut changes = crate::setup_queue::subscribe();
        let eng = self.clone();
        tokio::spawn(async move {
            loop {
                let (workspace, thread) = match changes.recv().await {
                    Ok(changed) => changed,
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                };
                let st = eng.state.locked();
                eng.announce_thread(&st, &workspace.to_string_lossy(), &thread);
            }
        });
    }

    /// A reply the daemon's lane gives, so it goes with the session traffic.
    fn lane_reply(&self, st: &State, id: u64, message: Value) {
        if let Some(conn) = st.conns.get(&id) {
            conn.reply(message);
        }
    }

    async fn dispatch(self: Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) -> bool {
        // Anything but `hello` (or `pair` on LAN) before auth is refused and
        // the connection dropped, with no detail.
        {
            let st = self.state.locked();
            let pairing = matches!(kind, "pair" | "pairNearby" | "pairNearbyReveal");
            if !st.conns.get(&cid).is_some_and(|c| c.authenticated) && kind != "hello" && !pairing {
                log(format!("client {cid} sent \"{kind}\" unauthenticated - dropping it"));
                self.reply(&st, cid, error(&rid, "not authenticated"));
                return false;
            }
        }
        let sid = m.get("sessionId").map(|v| match v {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        });
        let sid = sid.unwrap_or_else(|| "null".into());

        match kind {
            "pair" => {
                return self.handle_pair_request(cid, m, &rid);
            }
            "pairNearby" => {
                return self.handle_pair_nearby(cid, m, &rid);
            }
            "pairNearbyReveal" => {
                return self.handle_pair_nearby_reveal(cid, m, &rid);
            }
            "lanAnswerPairing" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_lan_answer_pairing(cid, m, rid).await });
            }
            "hello" => {
                if let Some(ver) = m.get("protocolVersion").and_then(Value::as_i64) {
                    if ver != PROTOCOL_VERSION as i64 {
                        let st = self.state.locked();
                        self.reply(
                            &st,
                            cid,
                            coded_error(
                                &rid,
                                crate::wire::ERROR_PROTOCOL_MISMATCH,
                                &format!("protocol version mismatch: engine speaks v{PROTOCOL_VERSION}, client asked for v{ver}"),
                            ),
                        );
                        return false;
                    }
                }
                let origin = self.state.locked().conns.get(&cid).map(|c| c.origin.clone());
                match origin {
                    Some(ConnOrigin::Lan { .. }) => {
                        let offered = m.get("deviceToken").and_then(Value::as_str);
                        match self.authenticate_lan_hello(offered) {
                            Ok(device_id) => {
                                if let Some(c) = self.state.locked().conns.get_mut(&cid) {
                                    c.origin = ConnOrigin::Lan { device_id: Some(device_id.clone()) };
                                }
                                // A revoke between the token check and the line above found no
                                // connection under this device to drop, so it is checked again
                                // now that one is.
                                if !self.lan_device_known(&device_id) {
                                    log(format!("LAN client {cid} auth refused: device revoked during hello"));
                                    let st = self.state.locked();
                                    self.reply(&st, cid, coded_error(&rid, crate::wire::ERROR_DEVICE_REVOKED, "device token has been revoked"));
                                    return false;
                                }
                                let mut st = self.state.locked();
                                if let Some(c) = st.conns.get_mut(&cid) {
                                    c.authenticated = true;
                                }
                                let mut welcome = msg(json!({
                                    "type": "welcome",
                                    "protocolVersion": PROTOCOL_VERSION,
                                    "pid": std::process::id(),
                                    "sessions": st.sessions.len(),
                                    "draining": st.draining,
                                    "capabilities": CAPABILITIES.as_slice(),
                                    "connection": cid,
                                    "dataPorts": [],
                                }));
                                welcome.extend(self.welcome_identity());
                                self.reply(&st, cid, with_id(welcome, &rid));
                            }
                            Err((code, why)) => {
                                log(format!("LAN client {cid} auth refused: {code}"));
                                let st = self.state.locked();
                                self.reply(&st, cid, coded_error(&rid, code, &why));
                                return false;
                            }
                        }
                    }
                    _ => {
                        let token = self.endpoint().map(|e| e.token).unwrap_or_default();
                        let offered = m.get("token").and_then(Value::as_str);
                        let mut st = self.state.locked();
                        if !offered.is_some_and(|t| endpoint::secrets_match(t, &token)) {
                            log(format!("client {cid} offered a bad token - dropping it"));
                            self.reply(&st, cid, error(&rid, "bad token"));
                            return false;
                        }
                        if let Some(c) = st.conns.get_mut(&cid) {
                            c.authenticated = true;
                        }
                        let mut welcome = msg(json!({
                            "type": "welcome",
                            "protocolVersion": PROTOCOL_VERSION,
                            "pid": std::process::id(),
                            "sessions": st.sessions.len(),
                            "draining": st.draining,
                            "capabilities": CAPABILITIES.as_slice(),
                            "connection": cid,
                            "dataPorts": [self.data_port.load(Ordering::Relaxed)],
                        }));
                        welcome.extend(self.welcome_identity());
                        self.reply(&st, cid, with_id(welcome, &rid));
                        let _ = &mut st;
                    }
                }
            }
            "lanStatus" => {
                let eng = self.clone();
                tokio::spawn(async move { eng.handle_lan_status(cid, rid).await });
            }
            "lanConfigure" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_lan_configure(cid, m, rid).await });
            }
            "lanCreatePairingCode" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_lan_create_pairing_code(cid, m, rid).await });
            }
            "lanRevokeDevice" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_lan_revoke_device(cid, m, rid).await });
            }
            "ensureSharedId" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_ensure_shared_id(cid, m, rid).await });
            }
            "mirrorWorkspace" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_mirror_workspace(cid, m, rid).await });
            }
            "prepareMirroredRepos" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_prepare_mirrored_repos(cid, m, rid).await });
            }
            "linkHostFolder" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_link_host_folder(cid, m, rid).await });
            }
            "preflightRemoteThread" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.handle_preflight_remote_thread(cid, m, rid).await });
            }
            "readShownFile" => {
                let path = m.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
                let unless_stamp = m.get("unlessStamp").and_then(Value::as_str).map(String::from);
                let eng = self.clone();
                tokio::spawn(async move {
                    let reply_msg = match tokio::task::spawn_blocking({
                        let eng = eng.clone();
                        move || eng.read_shown_file_reply(&path, unless_stamp.as_deref())
                    })
                    .await
                    {
                        Ok(Ok(body)) => with_id(body, &rid),
                        Ok(Err((code, why))) => coded_error(&rid, code, &why),
                        Err(e) => coded_error(&rid, crate::wire::ERROR_BAD_REQUEST, &e.to_string()),
                    };
                    let st = eng.state.locked();
                    eng.reply(&st, cid, reply_msg);
                });
            }
            "list" => {
                let st = self.state.locked();
                let sessions: Vec<Value> = st.sessions.values().map(Session::list_json).collect();
                self.reply(&st, cid, with_id(msg(json!({"type": "sessions", "sessions": sessions})), &rid));
            }
            "stats" => {
                let stats = self.stats();
                let st = self.state.locked();
                let mut reply = msg(json!({"type": "stats"}));
                reply.extend(stats);
                self.reply(&st, cid, with_id(reply, &rid));
            }
            "paneNudge" => {
                self.pane_nudges.send_modify(|count| *count = count.wrapping_add(1));
                let st = self.state.locked();
                self.reply(&st, cid, ok(&rid));
            }
            // Off the frame loop too: a PTY's folder check can wait on a macOS
            // privacy prompt for as long as the operator leaves it open.
            "spawn" | "spawnPipe" => {
                let (eng, pipe, m) = (self.clone(), kind == "spawnPipe", m.clone());
                tokio::spawn(async move { eng.spawn(cid, pipe, &m, rid).await });
            }
            // Off the frame loop, as the daemon handles every frame: a git
            // read, a worktree cut or its dependency install can take minutes,
            // and the spawns and resizes behind it must not wait.
            "workspaces"
            | "threads"
            | "sendToThread"
            | "createThread"
            | "renameThread"
            | "archiveThread"
            | "pinThread"
            | "keepAttempt"
            | "threadGroups"
            | "createThreadGroup"
            | "renameThreadGroup"
            | "deleteThreadGroup"
            | "moveThreadGroup"
            | "setThreadGroup"
            | "putThreadGroups"
            | "setLandOrder"
            | "watchThreadRequests"
            | "snoozeThread"
            | "tidyThread"
            | "setCoordinator"
            | "closeThreadRequest"
            | "setThreadProvider"
            | "deleteThread"
            | "previewThreadRemoval"
            | "gitRead"
            | "gitWrite"
            | "commitDetail"
            | "commitFileDiff"
            | "mergeState"
            | "conflictsToAgent"
            | "syncRemote"
            | "turnPatch"
            | "revertTurnFile"
            | "rewindPlan"
            | "rewindThread"
            | "undoRewind"
            | "shipPlan"
            | "ship"
            | "worktrees"
            | "deleteWorktree"
            | "clearBuildOutput"
            | "archiveWorktree"
            | "restoreWorktree"
            | "forgetArchivedWorktree"
            | "worktreeCleanup"
            | "worktreeUsage"
            | "moveWorktrees"
            | "threadGit"
            | "threadList"
            | "threadChecks"
            | "ciFailures"
            | "pullRequests"
            | "pullRequestLog"
            | "pullRequestComments"
            | "pullRequestReview"
            | "pullRequestFile"
            | "pullRequestDraft"
            | "pullRequestViewed"
            | "submitPullRequestReview"
            | "replyPullRequest"
            | "runTargets"
            | "runList"
            | "runStart"
            | "runStop"
            | "runRestart"
            | "runDismiss"
            | "addRepoToThread"
            | "removeRepoFromThread"
            | "listTeam"
            | "readTeammateChat"
            | "readThreadChat"
            | "readThreadChatMessage"
            | "findInThreadChat"
            | "createWorkspace"
            | "updateWorkspace"
            | "setWorkspaceIcon"
            | "findWorkspaceIcon"
            | "removeWorkspace"
            | "permissions"
            | "settings"
            | "setSettings"
            | "looks"
            | "setBackdrop"
            | "removeBackdrop"
            | "importBackdrop"
            | "saveTheme"
            | "removeTheme"
            | "workspaceSettings"
            | "setWorkspaceSettings"
            | "mcpServers"
            | "addMcpServer"
            | "saveMcpServer"
            | "setMcpServerEnabled"
            | "removeMcpServer"
            | "claudeAgents"
            | "createClaudeAgent"
            | "folderTrust"
            | "setFolderTrust"
            | "forgetFolderTrust"
            | "folderTrustQuestions"
            | "folderTrustStatus"
            | "toolApprovals"
            | "revokeToolApproval"
            | "reloadChatServers"
            | "createFolder"
            | "cloneRepo"
            | "moveFolderIn"
            | "linkFolders"
            | "rootFolders"
            | "workspacesRoot"
            | "defaultSpace"
            | "initRepos"
            | "hostRepos"
            | "gitHostClis"
            | "remoteBranches"
            | "teamRoles"
            | "teammate"
            | "teammateMemory"
            | "saveTeammateMemory"
            | "saveTeammate"
            | "removeTeammate"
            | "orderTeam"
            | "settlePermissions"
            | "providers"
            | "threadTuning"
            | "setThreadTuning"
            | "resources"
            | "harnessUsage"
            | "insights"
            | "searchMessages"
            | "importableConversations"
            | "importConversation"
            | "harnessAuth"
            | "harnessAccounts"
            | "harnessAccountAction"
            | "cliUpdates"
            | "updateCli"
            | "localModels"
            | "localModelAction"
            | "acpAgents"
            | "acpAgentAction"
            | "outsideAgents"
            | "outsideAgentAction"
            | "hostOutsideAgents"
            | "answerOutsideApproval"
            | "answerOperatorConfirm"
            | "cliPath"
            | "cliPathAction"
            | "threadWork"
            | "putFile"
            | "getFile"
            | "openTunnel"
            | "closeTunnel"
            | "chatTurn"
            | "queueTurn"
            | "editQueuedTurn"
            | "moveQueuedTurn"
            | "removeQueuedTurn"
            | "sendQueuedTurnNow"
            | "prewarmChat"
            | "stopThread"
            | "stopWorkflow"
            | "stopSubAgent"
            | "resumeAtUsageReset"
            | "signInMcpServer"
            | "stopBackgroundWork"
            | "backgroundWorkOutput"
            | "readChatImage"
            | "installSetupPackages"
            | "workflowAgent"
            | "answerApproval"
            | "answerQuestion"
            | "setGoal"
            | "mergeIntoThread"
            | "mergeCandidates"
            | "chatInfo"
            | "clearThreadChat"
            | "plugins"
            | "plugin"
            | "watchPlugins"
            | "setPluginEnabled"
            | "deletePlugin"
            | "savePluginData"
            | "pluginAction"
            | "codexInfo"
            | "codexPrompts"
            | "threadSkills"
            | "draftSkills"
            | "teammateSkills"
            | "renameCodexThread"
            | "signOutChat"
            | "saveChatExport"
            | "askOnTheSide"
            | "stopSideQuestion"
            | "sideChats"
            | "askSideChat"
            | "removeSideChat"
            | "bringSideChat"
            | "forkThread"
            | "forkSummary"
            | "mergeBackFork"
            | "planThreadMove"
            | "prepareThreadMove"
            | "readThreadMove"
            | "putThreadMove"
            | "pushThreadMove"
            | "importThread"
            | "finishThreadMove"
            | "abortThreadMove"
            | "dropMovedThreads"
            | "answerRepoRequest"
            | "nameThread"
            | "nameProject"
            | "ensureModSpace"
            | "ensureThreadsHome"
            | "moveThreadToSpace"
            | "renameWorkspaceFolder"
            | "askHook"
            | "routeRequest"
            | "stopRoute"
            | "writePullRequestText"
            | "threadBranches"
            | "nameThreadBranch"
            | "dataQuery"
            | "sendToTeammate"
            | "teammateTurn"
            | "stopTeammate"
            | "clearTeammateChat"
            | "teammateHome"
            | "teammateWebhook"
            | "replaceWebhookSecret"
            | "setTeammateAutomation"
            | "runTeammateAutomation"
            | "teammateTrigger"
            | "answerRefusedTrigger"
            | "teammateProposal" => {
                // Taken here, before the change is spawned: a send that comes
                // in after it on this connection is held for its relaunch.
                let changing = matches!(kind, "addRepoToThread" | "removeRepoFromThread" | "answerRepoRequest")
                    .then(|| m.get("threadId").and_then(Value::as_str).filter(|t| !t.is_empty()))
                    .flatten()
                    .map(|thread| self.begin_repo_change(thread));
                let (eng, kind, m) = (self.clone(), kind.to_string(), m.clone());
                tokio::spawn(async move {
                    eng.off_loop(cid, &kind, &m, rid).await;
                    drop(changing);
                });
            }
            "browserControlResult" => {
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.browser_control_result(cid, m, rid).await });
            }
            "watchThread" => self.watch_thread(cid, m, rid).await,
            "watchTeam" => self.watch_team(cid, m, rid).await,
            "unwatchTeam" => {
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
                let mut st = self.state.locked();
                if let Some(conn) = st.conns.get_mut(&cid) {
                    conn.team_watches.remove(dir);
                }
                self.reply(&st, cid, ok(&rid));
            }
            "watchThreads" => {
                let confirms = m.get("answersConfirms").and_then(Value::as_bool) == Some(true);
                // Read before the state lock: `outside` is always taken first.
                let waiting = if confirms { self.waiting_confirm() } else { None };
                let mut st = self.state.locked();
                if let Some(conn) = st.conns.get_mut(&cid) {
                    conn.watches_threads = true;
                    conn.answers_browser |= m.get("answersBrowser").and_then(Value::as_bool) == Some(true);
                    conn.answers_confirms |= confirms;
                }
                self.reply(&st, cid, ok(&rid));
                // A card that waited shows on this computer too.
                if let (Some(notice), Some(conn)) = (waiting, st.conns.get(&cid)) {
                    conn.control(notice);
                }
            }
            "watchOperatorPrompts" => self.watch_prompts(cid, rid),
            "watchAgentNews" => {
                let mut st = self.state.locked();
                if let Some(conn) = st.conns.get_mut(&cid) {
                    conn.watches_news = true;
                }
                self.reply(&st, cid, ok(&rid));
            }
            "unwatchThread" => {
                let thread = m.get("threadId").and_then(Value::as_str).unwrap_or_default();
                let mut st = self.state.locked();
                if let Some(conn) = st.conns.get_mut(&cid) {
                    conn.thread_watches.remove(thread);
                }
                self.reply(&st, cid, ok(&rid));
            }
            "closeStdin" => {
                let mut st = self.state.locked();
                if let Some(s) = st.sessions.get_mut(&sid) {
                    if matches!(s.body, Body::Pipe(_)) {
                        s.input = None;
                    }
                }
                self.reply(&st, cid, ok(&rid));
            }
            "attach" => self.attach(cid, m, rid),
            "replay" => {
                let mut st = self.state.locked();
                let is_pty = st.sessions.get(&sid).map(|s| matches!(s.body, Body::Pty(_)));
                match is_pty {
                    Some(true) => self.queue_catch_up(&mut st, cid, CatchUp { sid, id: rid, reused: false, staged: false, replay: true, gap: false }),
                    Some(false) => self.lane_reply(&st, cid, ok(&rid)),
                    None => self.reply(&st, cid, ok(&rid)),
                }
            }
            "detach" => {
                let mut st = self.state.locked();
                if st.sessions.contains_key(&sid) {
                    if let Some(s) = st.sessions.get_mut(&sid) {
                        s.attached.remove(&cid);
                    }
                    if let Some(c) = st.conns.get_mut(&cid) {
                        c.streaming.remove(&sid);
                        c.background_sessions.remove(&sid);
                        c.gaps.remove(&sid);
                        c.outboxes.remove(&sid);
                    }
                }
                self.reply(&st, cid, ok(&rid));
                self.arm_idle(&mut st);
            }
            "pace" => {
                let background = m.get("background") == Some(&Value::Bool(true));
                let mut st = self.state.locked();
                let target = m.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty());
                if let Some(c) = st.conns.get_mut(&cid) {
                    match target {
                        Some(s) => {
                            if background {
                                c.background_sessions.insert(s.to_string());
                            } else {
                                c.background_sessions.remove(s);
                            }
                        }
                        None => c.background = background,
                    }
                }
                self.apply_windows(&mut st, cid);
                self.reply(&st, cid, ok(&rid));
            }
            "resize" => {
                let mut st = self.state.locked();
                let cols = m.get("cols").and_then(Value::as_i64);
                let rows = m.get("rows").and_then(Value::as_i64);
                if let (Some(cols), Some(rows)) = (cols, rows) {
                    self.mark_live(&mut st, &sid);
                    if let Some(Session { body: Body::Pty(p), .. }) = st.sessions.get_mut(&sid) {
                        let (cols, rows) = (cols.clamp(1, u16::MAX as i64) as u16, rows.clamp(1, u16::MAX as i64) as u16);
                        p.cols = cols;
                        p.rows = rows;
                        p.master.resize(cols, rows);
                    }
                }
                self.reply(&st, cid, ok(&rid));
            }
            "kill" => {
                // Answered once the exit is observed, so a respawn gets a new
                // child; off this connection's frame loop.
                let eng = self.clone();
                tokio::spawn(async move {
                    eng.terminate(&sid).await;
                    let st = eng.state.locked();
                    eng.reply(&st, cid, ok(&rid));
                });
            }
            "reap" => {
                let mut st = self.state.locked();
                if st.sessions.get(&sid).is_some_and(|s| !s.running()) {
                    self.forget(&mut st, &sid);
                }
                self.reply(&st, cid, ok(&rid));
            }
            "boardMcp" => {
                // Off the frame loop: a host can take a minute to answer.
                let eng = self.clone();
                let m = m.clone();
                tokio::spawn(async move {
                    let reply = eng.ensure_workspace_mcp(&m, &rid).await;
                    let st = eng.state.locked();
                    eng.reply(&st, cid, reply);
                });
            }
            "drain" => {
                if let Err((code, why)) = self.require_loopback(cid) {
                    let st = self.state.locked();
                    self.reply(&st, cid, coded_error(&rid, code, &why));
                    return true;
                }
                {
                    let st = self.state.locked();
                    self.reply(&st, cid, ok(&rid));
                }
                self.drain();
            }
            "shutdown" => {
                if let Err((code, why)) = self.require_loopback(cid) {
                    let st = self.state.locked();
                    self.reply(&st, cid, coded_error(&rid, code, &why));
                    return true;
                }
                {
                    let st = self.state.locked();
                    self.reply(&st, cid, ok(&rid));
                }
                self.shutdown(true);
            }
            "relabel" => {
                let reply = match self.require_loopback(cid) {
                    Ok(()) => self.relabel_answer(m, &rid),
                    Err((code, why)) => coded_error(&rid, code, &why),
                };
                let st = self.state.locked();
                self.reply(&st, cid, reply);
            }
            // Off the frame loop: the new build is run once to check it.
            "upgrade" => {
                if let Err((code, why)) = self.require_loopback(cid) {
                    let st = self.state.locked();
                    self.reply(&st, cid, coded_error(&rid, code, &why));
                    return true;
                }
                let (eng, m) = (self.clone(), m.clone());
                tokio::spawn(async move { eng.upgrade_request(cid, &m, rid).await });
            }
            other => {
                let st = self.state.locked();
                self.reply(&st, cid, error(&rid, &format!("unknown request \"{other}\"")));
            }
        }
        true
    }

    /// The requests [dispatch] runs in their own task.
    async fn off_loop(self: Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        match kind {
            "workspaces" => {
                let root = PathBuf::from(&self.config.data_root);
                // A client is shown each workspace's icon; the engine's own listings go without.
                let listed = tokio::task::spawn_blocking(move || {
                    threads::workspaces(&root).map(|list| list.into_iter().map(crate::workspaces::with_icon).collect::<Vec<_>>())
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let st = self.state.locked();
                let reply = match listed {
                    Ok(list) => with_id(msg(json!({"type": "workspaces", "workspaces": list})), &rid),
                    Err(e) => coded_error(&rid, ERROR_THREADS_UNREADABLE, &e),
                };
                self.reply(&st, cid, reply);
            }
            "threads" => {
                let root = PathBuf::from(&self.config.data_root);
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
                let eng = self.clone();
                let read = tokio::task::spawn_blocking(move || {
                    let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
                    // A client listing a workspace's threads has it open.
                    crate::event_log::open(&root, &ws);
                    let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
                    let records = crate::threads_home::with_own_files(&ws, records);
                    // A chat watching its background work (watch1) is working too; never read under the state's lock.
                    let watching = eng.watching_ids(&ws, &records);
                    Ok((dir, records, watching))
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
                let mut runs = self.threads_running_work();
                if let Ok((_, _, watching)) = &read {
                    runs.extend(watching.iter().cloned());
                }
                let st = self.state.locked();
                let reply = match read {
                    Ok((dir, records, _)) => with_id(
                        msg(json!({
                            "type": "threads",
                            "workspaceDir": dir,
                            "working": with_runs(working_threads(&st, &records), &records, &runs),
                            "threads": records,
                        })),
                        &rid,
                    ),
                    Err((code, e)) => coded_error(&rid, code, &e),
                };
                self.reply(&st, cid, reply);
            }
            "threadList" => self.thread_list(cid, m, rid).await,
            "threadChecks" | "ciFailures" => self.thread_checks(cid, kind, m, rid).await,
            "pullRequests" | "pullRequestLog" | "pullRequestComments" => self.pull_requests(cid, kind, m, rid).await,
            "pullRequestReview" | "pullRequestFile" | "pullRequestDraft" | "pullRequestViewed" | "submitPullRequestReview" | "replyPullRequest" => {
                self.pull_request_review(cid, kind, m, rid).await
            }
            "runTargets" | "runList" | "runStart" | "runStop" | "runRestart" | "runDismiss" => self.run_tools(cid, kind, m, rid).await,
            "sendToThread" => self.send_to_thread(cid, m, rid).await,
            "createThread"
            | "renameThread"
            | "archiveThread"
            | "pinThread"
            | "keepAttempt"
            | "setLandOrder"
            | "setCoordinator"
            | "watchThreadRequests"
            | "setThreadProvider" => self.write_thread(cid, kind, m, rid).await,
            "threadGroups" | "createThreadGroup" | "renameThreadGroup" | "deleteThreadGroup" | "moveThreadGroup" | "setThreadGroup"
            | "putThreadGroups" => self.thread_groups(cid, kind, m, rid).await,
            "snoozeThread" | "tidyThread" => self.shelve_thread(cid, kind, m, rid).await,
            "closeThreadRequest" => self.close_thread_request(cid, m, rid).await,
            "deleteThread" => self.delete_thread(cid, m, rid).await,
            "previewThreadRemoval" => self.preview_thread_removal(cid, m, rid).await,
            "gitRead" | "threadGit" => self.git(cid, kind, m, rid).await,
            "gitWrite" | "syncRemote" | "shipPlan" | "ship" => self.git_write(cid, kind, m, rid).await,
            "commitDetail" | "commitFileDiff" | "mergeState" => self.git_detail(cid, kind, m, rid).await,
            "conflictsToAgent" => self.conflicts_to_agent(cid, m, rid).await,
            "turnPatch" | "revertTurnFile" => self.turn_changes(cid, kind, m, rid).await,
            "rewindPlan" | "rewindThread" | "undoRewind" => self.rewind(cid, kind, m, rid).await,
            "clearBuildOutput" => self.clear_build_output(cid, m, rid).await,
            "worktrees" | "deleteWorktree" | "archiveWorktree" | "restoreWorktree" | "forgetArchivedWorktree" => {
                self.worktree_manager(cid, kind, m, rid).await
            }
            "worktreeUsage" => self.worktree_usage(cid, m, rid).await,
            "worktreeCleanup" => self.worktree_cleanup(cid, m, rid).await,
            "moveWorktrees" => self.move_worktrees(cid, m, rid).await,
            "addRepoToThread" => self.add_repo(cid, m, rid).await,
            "removeRepoFromThread" => self.remove_repo(cid, m, rid).await,
            "listTeam" | "readTeammateChat" => self.read_team(cid, kind, m, rid).await,
            "readThreadChat" => self.read_thread_chat(cid, m, rid).await,
            "readThreadChatMessage" => self.read_thread_chat_message(cid, m, rid).await,
            "findInThreadChat" => self.find_in_thread_chat(cid, m, rid).await,
            "createWorkspace"
            | "updateWorkspace"
            | "setWorkspaceIcon"
            | "findWorkspaceIcon"
            | "removeWorkspace"
            | "permissions"
            | "settlePermissions"
            | "settings"
            | "setSettings"
            | "looks"
            | "setBackdrop"
            | "removeBackdrop"
            | "importBackdrop"
            | "saveTheme"
            | "removeTheme"
            | "workspaceSettings"
            | "setWorkspaceSettings"
            | "createFolder"
            | "cloneRepo"
            | "moveFolderIn"
            | "linkFolders"
            | "rootFolders"
            | "workspacesRoot"
            | "defaultSpace"
            | "initRepos"
            | "hostRepos"
            | "gitHostClis"
            | "remoteBranches"
            | "teamRoles"
            | "teammate"
            | "orderTeam"
            | "teammateMemory"
            | "saveTeammateMemory"
            | "mcpServers"
            | "addMcpServer"
            | "saveMcpServer"
            | "setMcpServerEnabled"
            | "removeMcpServer"
            | "claudeAgents"
            | "createClaudeAgent"
            | "folderTrust"
            | "setFolderTrust"
            | "forgetFolderTrust"
            | "folderTrustQuestions"
            | "folderTrustStatus"
            | "toolApprovals"
            | "revokeToolApproval" => self.write_workspace(cid, kind, m, rid).await,
            "providers" | "threadTuning" | "setThreadTuning" => self.providers(cid, kind, m, rid).await,
            "resources" => self.resources(cid, m, rid).await,
            "harnessUsage" => self.harness_usage(cid, m, rid).await,
            "insights" => self.insights(cid, m, rid).await,
            "searchMessages" => self.search_messages(cid, m, rid).await,
            "importableConversations" | "importConversation" => self.conversation_import(cid, kind, m, rid).await,
            "harnessAuth" | "cliUpdates" | "updateCli" | "localModels" | "localModelAction" | "acpAgents" | "acpAgentAction" => {
                self.settings_tools(cid, kind, m, rid).await
            }
            "harnessAccounts" | "harnessAccountAction" => self.harness_accounts(cid, kind, m, rid).await,
            "outsideAgents" | "outsideAgentAction" | "cliPath" | "cliPathAction" => self.outside_tools(cid, kind, m, rid).await,
            "hostOutsideAgents" => self.host_outside(cid, m, rid).await,
            "answerOutsideApproval" => self.answer_outside(cid, m, rid),
            "answerOperatorConfirm" => self.answer_confirm(cid, m, rid),
            "threadWork" => self.thread_work(cid, m, rid).await,
            "putFile" | "getFile" => self.file_transfer(cid, kind, m, rid).await,
            "openTunnel" | "closeTunnel" => self.tunnel_request(cid, kind, m, rid).await,
            "chatTurn" => self.chat_turn(cid, m, rid, false).await,
            "queueTurn" => self.queue_turn_request(cid, m, rid).await,
            "editQueuedTurn" | "moveQueuedTurn" | "removeQueuedTurn" => self.change_queued_turn(cid, kind, m, rid).await,
            "sendQueuedTurnNow" => self.send_queued_turn_now(cid, m, rid).await,
            "prewarmChat" => self.prewarm_chat(cid, m, rid).await,
            "stopThread" => self.stop_thread(cid, m, rid).await,
            "stopWorkflow" => self.stop_workflow(cid, m, rid).await,
            "stopSubAgent" => self.stop_sub_agent(cid, m, rid).await,
            "resumeAtUsageReset" | "signInMcpServer" => self.chat_notices_request(cid, kind, m, rid).await,
            "stopBackgroundWork" | "backgroundWorkOutput" => self.chat_work_request(cid, kind, m, rid).await,
            "readChatImage" => self.read_chat_image(cid, m, rid).await,
            "installSetupPackages" => self.install_setup_packages(cid, m, rid).await,
            "workflowAgent" => self.workflow_agent(cid, m, rid).await,
            "answerApproval" => self.answer_approval(cid, m, rid).await,
            "answerQuestion" => self.answer_question(cid, m, rid).await,
            "setGoal" => self.set_goal(cid, m, rid).await,
            "mergeIntoThread" => self.merge_into_thread(cid, m, rid).await,
            "mergeCandidates" => self.merge_candidates(cid, m, rid).await,
            "chatInfo" => self.chat_info(cid, m, rid).await,
            "clearThreadChat" => self.clear_thread_chat(cid, m, rid).await,
            "reloadChatServers" => self.reload_chat_servers(cid, m, rid).await,
            "plugins" | "plugin" | "watchPlugins" | "setPluginEnabled" | "deletePlugin" | "savePluginData" | "pluginAction" => {
                self.user_plugins(cid, kind, m, rid).await
            }
            "codexInfo" | "renameCodexThread" | "signOutChat" => {
                let done = self.codex_command(kind, m).await;
                let st = self.state.locked();
                match done {
                    Ok(Some(body)) => self.reply(&st, cid, with_id(msg(body), &rid)),
                    Ok(None) => self.reply(&st, cid, ok(&rid)),
                    Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
                }
            }
            "codexPrompts" => {
                let found = tokio::task::spawn_blocking(|| crate::codex_ask::codex_home().map(|home| crate::codex_ask::prompts(&home)));
                let prompts = found.await.ok().flatten().unwrap_or_default();
                let st = self.state.locked();
                self.reply(&st, cid, with_id(msg(json!({"type": "codexPrompts", "prompts": prompts})), &rid));
            }
            "threadSkills" => {
                let target = self.chat_target(m).await;
                let root = PathBuf::from(&self.config.data_root);
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
                let listed = match target {
                    Ok(t) => tokio::task::spawn_blocking(move || {
                        let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
                        let places = thread_chat::skill_places(&root, &ws, &t);
                        let skills = crate::skills::scan(&places);
                        Ok(skills.iter().map(|s| s.to_json(crate::skills::native(s, &t.provider, &places))).collect::<Vec<_>>())
                    })
                    .await
                    .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string()))),
                    Err(e) => Err(e),
                };
                let st = self.state.locked();
                match listed {
                    Ok(skills) => self.reply(&st, cid, with_id(msg(json!({"type": "threadSkills", "skills": skills})), &rid)),
                    Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
                }
            }
            "draftSkills" => {
                let root = PathBuf::from(&self.config.data_root);
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
                let tagged: Vec<String> = m
                    .get("folders")
                    .and_then(Value::as_array)
                    .map(|f| f.iter().filter_map(Value::as_str).map(String::from).collect())
                    .unwrap_or_default();
                let asked = m.get("provider").and_then(Value::as_str).filter(|p| !p.is_empty()).map(str::to_string);
                let listed = tokio::task::spawn_blocking(move || {
                    let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
                    // Unnamed, the draft is on the space's default agent, else Claude.
                    let provider = asked
                        .or_else(|| crate::workspace_settings::default_agent(&ws, crate::workspace_settings::ready_here).map(str::to_string))
                        .unwrap_or_else(|| "claude".into());
                    // Only the workspace's own folders are read: the box tags nothing else.
                    let known = crate::workspaces::folders(&root, &ws);
                    let folders = tagged.into_iter().filter(|f| known.contains(f)).map(PathBuf::from).collect();
                    let places = thread_chat::draft_skill_places(&root, &ws, &provider, folders);
                    let skills = crate::skills::scan(&places);
                    Ok(skills.iter().map(|s| s.to_json(crate::skills::native(s, &provider, &places))).collect::<Vec<_>>())
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())));
                let st = self.state.locked();
                match listed {
                    Ok(skills) => self.reply(&st, cid, with_id(msg(json!({"type": "threadSkills", "skills": skills})), &rid)),
                    Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
                }
            }
            "teammateSkills" => {
                let found = self.team_workspace(m).await;
                let root = PathBuf::from(&self.config.data_root);
                let id = m.get("teammateId").and_then(Value::as_str).unwrap_or_default().to_string();
                let listed = match found {
                    Ok((_, ws)) => tokio::task::spawn_blocking(move || {
                        let record = crate::team_store::record(&ws, &id)?;
                        let folders = crate::workspaces::folders(&root, &ws);
                        let places = crate::teammate_chat::skill_places(&ws, &record, &folders);
                        Ok(crate::skills::scan(&places).iter().map(|s| s.to_json(false)).collect::<Vec<_>>())
                    })
                    .await
                    .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string()))),
                    Err(e) => Err(e),
                };
                let st = self.state.locked();
                match listed {
                    Ok(skills) => self.reply(&st, cid, with_id(msg(json!({"type": "threadSkills", "skills": skills})), &rid)),
                    Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
                }
            }
            "saveChatExport" => self.save_chat_export(cid, m, rid).await,
            "askOnTheSide" => {
                let asked = self.ask_on_the_side(cid, m).await;
                let st = self.state.locked();
                match asked {
                    Ok(id) => self.reply(&st, cid, with_id(msg(json!({"type": "sideQuestion", "sideId": id})), &rid)),
                    Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
                }
            }
            "stopSideQuestion" => {
                let id = m.get("sideId").and_then(Value::as_str).unwrap_or_default();
                let pid = self.side_questions.locked().get_mut(id).and_then(|side| {
                    side.stopped = true;
                    side.pid
                });
                // Its tree: the fork's sub-agents and MCP servers go with it.
                if let Some(pid) = pid {
                    tokio::task::spawn_blocking(move || process::kill_tree(pid, false));
                }
                let st = self.state.locked();
                self.reply(&st, cid, ok(&rid));
            }
            "sideChats" | "askSideChat" | "removeSideChat" | "bringSideChat" | "forkThread" | "forkSummary" | "mergeBackFork" => {
                self.side_or_fork(cid, kind, m, rid).await
            }
            "planThreadMove" | "prepareThreadMove" | "readThreadMove" | "putThreadMove" | "pushThreadMove" | "importThread" | "finishThreadMove"
            | "abortThreadMove" | "dropMovedThreads" => self.thread_move(cid, kind, m, rid).await,
            "answerRepoRequest" => self.answer_repo_request(cid, m, rid).await,
            "nameThread" => self.name_thread(cid, m, rid).await,
            "nameProject" => self.name_project(cid, m, rid).await,
            "ensureModSpace" => self.ensure_mod_space(cid, rid).await,
            "ensureThreadsHome" | "moveThreadToSpace" => self.threads_home(cid, kind, m, rid).await,
            "renameWorkspaceFolder" => self.rename_workspace_folder(cid, m, rid).await,
            "askHook" => self.ask_hook(cid, m, rid).await,
            "routeRequest" => self.route_request(cid, m, rid).await,
            "stopRoute" => {
                let id = m.get("routeId").and_then(Value::as_str).unwrap_or_default().to_string();
                crate::project_router::stop(&id);
                let st = self.state.locked();
                self.reply(&st, cid, ok(&rid));
            }
            "writePullRequestText" => self.write_pull_request_text(cid, m, rid).await,
            "threadBranches" => {
                let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
                let (dir, thread) = (text("workspaceDir"), text("threadId"));
                let repos = tokio::task::spawn_blocking(move || crate::thread_branches::repos(&dir, &thread)).await.unwrap_or_default();
                let st = self.state.locked();
                self.reply(&st, cid, with_id(msg(json!({"type": "threadBranches", "repos": repos})), &rid));
            }
            // The operator's own name_branch (nbr1): the landed card's Start next change.
            "nameThreadBranch" => {
                let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
                let (dir, thread, name) = (text("workspaceDir"), text("threadId"), text("name"));
                let root = PathBuf::from(&self.config.data_root);
                let (given, id) = (dir.clone(), thread.clone());
                let named = tokio::task::spawn_blocking(move || {
                    let ws = threads::known_workspace(&root, &dir)?;
                    crate::worktrees::name_thread_branch(&ws, &thread, &name).map_err(|why| format!("{why} Nothing was renamed."))
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                let st = self.state.locked();
                match named {
                    Ok((from, branch)) => {
                        let renamed = from != branch;
                        self.reply(
                            &st,
                            cid,
                            with_id(msg(json!({"type": "threadBranchNamed", "from": from, "branch": branch, "renamed": renamed})), &rid),
                        );
                        if renamed {
                            self.announce_thread(&st, &given, &id);
                        }
                    }
                    Err(why) => self.reply(&st, cid, error(&rid, &why)),
                }
            }
            "dataQuery" => {
                let sql = m.get("sql").and_then(Value::as_str).unwrap_or_default().to_string();
                let params = m.get("params").and_then(Value::as_array).cloned().unwrap_or_default();
                let root = self.config.data_root.clone();
                let read = tokio::task::spawn_blocking(move || crate::plugin_data::query(std::path::Path::new(&root), &sql, &params))
                    .await
                    .unwrap_or_else(|e| Err(e.to_string()));
                let st = self.state.locked();
                match read {
                    Ok(mut rows) => {
                        rows.insert("type".into(), json!("dataRows"));
                        self.reply(&st, cid, with_id(msg(Value::Object(rows)), &rid));
                    }
                    Err(reason) => self.reply(&st, cid, coded_error(&rid, "refused", &reason)),
                }
            }
            "sendToTeammate" => self.send_to_teammate(cid, m, rid).await,
            "teammateTurn" => self.teammate_turn(cid, m, rid).await,
            "stopTeammate" => self.stop_teammate(cid, m, rid).await,
            "saveTeammate" => self.save_teammate(cid, m, rid).await,
            "removeTeammate" => self.remove_teammate(cid, m, rid).await,
            "clearTeammateChat" => self.clear_teammate_chat(cid, m, rid).await,
            "teammateProposal" => self.proposal_request(cid, m, rid).await,
            "teammateHome" | "setTeammateAutomation" | "runTeammateAutomation" | "teammateTrigger" | "answerRefusedTrigger" => {
                self.home_request(cid, kind, m, rid).await
            }
            "teammateWebhook" | "replaceWebhookSecret" => self.webhook_request(cid, kind, m, rid).await,
            _ => {}
        }
    }

    /// Answers `boardMcp`: the host's address once it answers.
    async fn ensure_workspace_mcp(&self, m: &Map<String, Value>, rid: &Option<Value>) -> Value {
        let version = m.get("version").and_then(Value::as_str).unwrap_or("");
        let command = m.get("command").and_then(Value::as_str).unwrap_or("");
        let Some(args) = m.get("args").and_then(Value::as_array) else {
            return error(rid, "boardMcp needs a version, command and args");
        };
        if version.is_empty() || command.is_empty() {
            return error(rid, "boardMcp needs a version, command and args");
        }
        let args = args.iter().map(|a| a.as_str().map_or_else(|| a.to_string(), String::from)).collect();
        let environment = m
            .get("environment")
            .and_then(Value::as_object)
            .map(|env| env.iter().map(|(k, v)| (k.clone(), v.as_str().map_or_else(|| v.to_string(), String::from))).collect())
            .unwrap_or_default();
        let host = self.mcp_host.get_or_init(|| McpHost::new(self.config.data_root.clone())).clone();
        match host.ensure(version, command.to_string(), args, environment).await {
            Some(endpoint) => with_id(
                msg(json!({
                    "type": "boardMcp",
                    "port": endpoint.port,
                    "pid": endpoint.pid,
                    "version": endpoint.version,
                })),
                rid,
            ),
            None => error(rid, "the board MCP host did not start"),
        }
    }

    fn input(self: &Arc<Self>, st: &mut State, sid: &str, data: &[u8]) {
        if !st.sessions.contains_key(sid) {
            return;
        }
        self.mark_live(st, sid);
        let Some(s) = st.sessions.get_mut(sid) else {
            return;
        };
        s.bytes_in += data.len() as u64;
        s.last_active = Instant::now();
        if s.running() && !data.is_empty() {
            if let Some(input) = &s.input {
                let _ = input.send(data.to_vec());
            }
        }
    }

    /// The chat of `{workspaceDir, threadId}` in [m], for a workspace
    /// `workspaces.json` lists.
    async fn chat_target(&self, m: &Map<String, Value>) -> Result<ChatTarget, (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let thread = m.get("threadId").and_then(Value::as_str).unwrap_or_default().to_string();
        tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            threads::resolve_chat(&ws, &thread).map_err(|e| (ERROR_CHAT_UNAVAILABLE, e))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
    }

    /// The workspace writes (ws1) and the first run's record (onb1): each is
    /// a file change in the data root, done off the runtime's threads.
    async fn write_workspace(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let (kind, m) = (kind.to_string(), m.clone());
        let text = |m: &Map<String, Value>, key: &str| m.get(key).and_then(Value::as_str).map(String::from);
        let done = tokio::task::spawn_blocking(move || {
            let dir = text(&m, "workspaceDir").unwrap_or_default();
            let place = crate::workspace_folders::Place::of(text(&m, "workspaceDir"), text(&m, "root"));
            let list = |key: &str| m.get(key).and_then(Value::as_array).cloned();
            let workspace = |w: Value| json!({"type": "workspace", "workspace": w});
            match kind.as_str() {
                "createWorkspace" => {
                    crate::workspaces::create(&root, text(&m, "name").as_deref(), &list("folders").unwrap_or_default(), text(&m, "root").as_deref())
                        .map(workspace)
                }
                "updateWorkspace" => crate::workspaces::update(
                    &root,
                    &dir,
                    crate::workspaces::Change {
                        display_name: text(&m, "displayName"),
                        folders: list("folders"),
                        root: text(&m, "root"),
                        opened: m.get("opened").and_then(Value::as_bool).unwrap_or(false),
                    },
                )
                .map(workspace),
                "setWorkspaceIcon" => {
                    let path = text(&m, "path").unwrap_or_default();
                    crate::workspaces::change_icon(&root, &dir, Some(&path)).map(workspace)
                }
                "findWorkspaceIcon" => crate::workspaces::change_icon(&root, &dir, None).map(workspace),
                "removeWorkspace" => crate::workspaces::remove(&root, &dir).map(|()| json!({"type": "ok"})),
                "teamRoles" => Ok(crate::team_store::roles()),
                "teammate" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    match text(&m, "teammateId") {
                        Some(id) => crate::team_store::read(&workspace, &id),
                        None => Err((ERROR_BAD_REQUEST, "teammateId is missing".into())),
                    }
                }
                "orderTeam" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    let ids: Vec<String> = m
                        .get("teammateIds")
                        .and_then(Value::as_array)
                        .ok_or_else(|| (ERROR_BAD_REQUEST, "teammateIds is missing".to_string()))?
                        .iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect();
                    crate::team_store::order(&workspace, &ids).map(|()| json!({"type": "ok"}))
                }
                "teammateMemory" | "saveTeammateMemory" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    let id =
                        text(&m, "teammateId").filter(|id| !id.is_empty()).ok_or_else(|| (ERROR_BAD_REQUEST, "teammateId is missing".to_string()))?;
                    if !team::read_team(&workspace).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?.iter().any(|t| t.id == id) {
                        return Err((ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id}")));
                    }
                    if kind == "saveTeammateMemory" {
                        if m.get("undo").and_then(Value::as_bool) == Some(true) {
                            crate::team_memory::undo(&workspace, &id).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                        } else {
                            let body = text(&m, "text").ok_or_else(|| (ERROR_BAD_REQUEST, "text is missing".to_string()))?;
                            crate::team_memory::write(&workspace, &id, &body).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                        }
                    }
                    let mut body = crate::team_memory::json_of(&workspace, &id).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                    body["type"] = json!("teammateMemory");
                    Ok(body)
                }
                "mcpServers" | "addMcpServer" | "saveMcpServer" | "setMcpServerEnabled" | "removeMcpServer" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    let id = text(&m, "serverId").unwrap_or_default();
                    let folder = text(&m, "folderKey").filter(|f| !f.is_empty());
                    match kind.as_str() {
                        "addMcpServer" => crate::mcp_servers::add_from_catalog(
                            &workspace,
                            &text(&m, "catalogId").unwrap_or_default(),
                            text(&m, "host").as_deref(),
                            folder.as_deref(),
                        ),
                        "saveMcpServer" => crate::mcp_servers::save(&workspace, &m),
                        "setMcpServerEnabled" => crate::mcp_servers::set_enabled(
                            &workspace,
                            &id,
                            folder.as_deref(),
                            m.get("enabled").and_then(Value::as_bool).unwrap_or(true),
                        ),
                        "removeMcpServer" => crate::mcp_servers::remove(&workspace, &id, folder.as_deref()),
                        _ => crate::mcp_servers::list(&workspace),
                    }
                    .map(|reply| crate::mcp_discovery::annotate(&root, &workspace, reply))
                }
                "folderTrust" => Ok(crate::folder_trust::list(&root, Vec::new())),
                "folderTrustQuestions" | "folderTrustStatus" => {
                    let paths: Vec<String> = m
                        .get("paths")
                        .and_then(Value::as_array)
                        .into_iter()
                        .flatten()
                        .filter_map(Value::as_str)
                        .filter(|p| Path::new(p).is_absolute())
                        .map(String::from)
                        .collect();
                    Ok(if kind == "folderTrustStatus" {
                        crate::folder_trust::statuses(&root, &paths)
                    } else {
                        crate::folder_trust::questions(&root, &paths)
                    })
                }
                "setFolderTrust" | "forgetFolderTrust" => {
                    let path = text(&m, "path")
                        .filter(|p| Path::new(p).is_absolute())
                        .ok_or_else(|| (ERROR_BAD_REQUEST, "path must be an absolute folder".to_string()))?;
                    match m.get("trusted").and_then(Value::as_bool) {
                        Some(trusted) if kind == "setFolderTrust" => crate::folder_trust::set(&root, &path, trusted),
                        None if kind == "setFolderTrust" => Err((ERROR_BAD_REQUEST, "trusted must be true or false".to_string())),
                        _ => crate::folder_trust::forget_answer(&root, &path),
                    }
                }
                "toolApprovals" | "revokeToolApproval" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    if kind == "revokeToolApproval" {
                        crate::tool_approvals::revoke(&workspace, &text(&m, "tool").unwrap_or_default())?;
                    }
                    let tools: Vec<String> = crate::tool_approvals::stored(&workspace).into_iter().collect();
                    Ok(json!({"type": "toolApprovals", "tools": tools}))
                }
                "claudeAgents" | "createClaudeAgent" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    let folders = crate::workspaces::facts(&root, &workspace).map(|f| f.folders).unwrap_or_default();
                    if kind == "claudeAgents" {
                        Ok(crate::claude_agents::list(&folders))
                    } else {
                        crate::claude_agents::create(
                            &folders,
                            &text(&m, "folder").unwrap_or_default(),
                            &text(&m, "name").unwrap_or_default(),
                            &text(&m, "description").unwrap_or_default(),
                            text(&m, "model").as_deref(),
                            &text(&m, "prompt").unwrap_or_default(),
                        )
                    }
                }
                "workspaceSettings" | "setWorkspaceSettings" => {
                    let workspace = threads::known_workspace(&root, &dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
                    match m.get("values").and_then(Value::as_object) {
                        Some(values) if kind == "setWorkspaceSettings" => {
                            let before = crate::workspace_settings::read(&workspace);
                            let written = crate::workspace_settings::write(&workspace, values);
                            if let Ok(after) = &written {
                                thread_chat::refresh_board_states(&workspace);
                                crate::event_log::record_setting_changes(&root, &workspace, &before["values"], &after["values"]);
                            }
                            written
                        }
                        _ => Ok(crate::workspace_settings::read(&workspace)),
                    }
                }
                "createFolder" => crate::workspace_folders::create(&root, &place, &text(&m, "name").unwrap_or_default()),
                "cloneRepo" => crate::workspace_folders::clone(
                    &root,
                    &place,
                    &text(&m, "url").unwrap_or_default(),
                    text(&m, "name").as_deref(),
                    &crate::workspace_folders::CloneOptions {
                        branch: text(&m, "branch"),
                        shallow: m.get("shallow").and_then(Value::as_bool).unwrap_or(false),
                        submodules: m.get("submodules").and_then(Value::as_bool).unwrap_or(false),
                    },
                ),
                "moveFolderIn" => crate::workspace_folders::move_in(&root, &place, &text(&m, "from").unwrap_or_default()),
                "linkFolders" => crate::workspace_folders::link(
                    &root,
                    &dir,
                    &list("folders").unwrap_or_default().iter().filter_map(|f| f.as_str().map(str::to_string)).collect::<Vec<_>>(),
                    m.get("initialise").and_then(Value::as_bool).unwrap_or(false),
                    text(&m, "replaces").as_deref(),
                ),
                "rootFolders" => crate::workspace_folders::root_folders(&root, &place),
                "workspacesRoot" => crate::workspace_folders::workspaces_root(&root, m.get("create").and_then(Value::as_bool).unwrap_or(false)),
                "defaultSpace" => crate::workspace_folders::default_space(
                    &root,
                    text(&m, "name").as_deref().map(str::trim).filter(|n| !n.is_empty()).unwrap_or("Default space"),
                ),
                "initRepos" => Ok(crate::workspace_folders::init_repos(&list("folders").unwrap_or_default())),
                "hostRepos" => Ok(crate::workspace_folders::host_repos()),
                "gitHostClis" => Ok(crate::git_host_clis::git_host_clis()),
                "remoteBranches" => crate::workspace_folders::remote_branches(&text(&m, "url").unwrap_or_default()),
                "settings" => Ok(crate::settings::read(&root)),
                "setBackdrop" => crate::looks::set_backdrop(&root, text(&m, "backdropId").as_deref()),
                "removeBackdrop" => crate::looks::remove_backdrop(&root, &text(&m, "backdropId").unwrap_or_default()),
                "importBackdrop" => crate::looks::import_backdrop(&root, &text(&m, "path").unwrap_or_default()),
                "saveTheme" => crate::looks::save_theme(&root, m.get("theme"), text(&m, "wallpaperPath").as_deref()),
                "removeTheme" => crate::looks::remove_theme(&root, &text(&m, "themeId").unwrap_or_default()),
                "looks" => Ok(crate::looks::read(&root, m.get("takeApply").and_then(Value::as_bool).unwrap_or(false))),
                "setSettings" => {
                    let values = m.get("values").and_then(Value::as_object).cloned().unwrap_or_default();
                    let written = crate::settings::write(&root, &values);
                    // The local event log's switch opens or releases its sessions at once.
                    if written.is_ok() && values.contains_key("eventLogEnabled") {
                        crate::event_log::sync(&root);
                    }
                    written
                }
                "settlePermissions" => crate::workspaces::settle_permissions(
                    &root,
                    &m.get("steps").and_then(Value::as_object).cloned().unwrap_or_default(),
                    text(&m, "reposFolder").as_deref(),
                ),
                _ => Ok(crate::workspaces::permissions(&root)),
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The provider list and a thread's model pick (prov1). A thread's pick
    /// is filed under its id in the workspace's pane tuning, and belongs to
    /// the provider its chat is on unless the request names another.
    async fn providers(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let done = if kind == "providers" {
            tokio::task::spawn_blocking(crate::providers::describe_all).await.map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))
        } else {
            match self.chat_target(m).await {
                Err(refused) => Err(refused),
                Ok(target) => {
                    let (write, m) = (kind == "setThreadTuning", m.clone());
                    tokio::task::spawn_blocking(move || {
                        let text = |key: &str| m.get(key).and_then(Value::as_str);
                        let id = text("provider").unwrap_or(&target.provider);
                        // A thread whose added agent was removed still says what it is on, so it can be moved.
                        if !write && crate::providers::get(id).is_none() && crate::providers::known(id) {
                            return Ok(json!({"type": "tuning", "provider": id, "picked": false}));
                        }
                        let provider = crate::providers::get(id).ok_or((ERROR_BAD_REQUEST, format!("no chat provider {id}")))?;
                        let workspace = PathBuf::from(text("workspaceDir").unwrap_or_default());
                        let pane = &target.thread_id;
                        if write {
                            let (model, effort) = (text("model"), text("effort"));
                            let boost = m.get("boost").and_then(Value::as_bool);
                            crate::providers::set_tuning(&workspace, pane, provider, model, effort, boost)
                        } else {
                            Ok(crate::providers::tuning(&workspace, pane, provider))
                        }
                    })
                    .await
                    .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())))
                }
            }
        };
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `threadWork` (work1): one of the link's thread reads, for a workspace
    /// `workspaces.json` lists. The files and git it touches are read off
    /// the runtime's threads.
    async fn thread_work(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let m = m.clone();
        let done = tokio::task::spawn_blocking(move || {
            let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default();
            let (thread, repo, read) = (text("threadId"), text("repo"), text("read"));
            // A project's checkout and a teammate's folders have no turns: those reads stay a thread's.
            if matches!(read, "turns" | "turnDiff") && !(text("folder").is_empty() && text("teammateId").is_empty()) {
                return Err((ERROR_BAD_REQUEST, format!("{read} reads a thread, not a folder")));
            }
            let work = files::thread_work_of(&root, &m)?;
            let result = match read {
                "files" => work.list("", thread, repo, text("path")),
                "file" => work.read("", thread, repo, text("path")),
                "search" => work.search("", thread, repo, text("query")),
                "grep" => work.grep("", thread, repo, text("query")),
                // A client on this machine always gets the running turn and failed repos.
                "turns" => work.turns("", thread, true),
                "turnDiff" => work.turn_diff("", thread, text("turn"), repo),
                "locate" => work.locate("", thread, text("path")),
                // A web page file of the thread's own, as the address the Browser loads.
                "page" => {
                    let roots = cli_serve::thread_roots_in(&root, &(work.workspace_dir)().unwrap_or_default(), thread);
                    let cwd = roots.first().cloned().unwrap_or_default();
                    match (thread.is_empty(), crate::browser_relay::page_file_url(text("path"), &cwd, &roots)) {
                        (false, Ok(url)) => json!({"ok": true, "url": url}),
                        _ => json!({"ok": false}),
                    }
                }
                other => return Err((ERROR_BAD_REQUEST, format!("no thread read {other}"))),
            };
            Ok(json!({"type": "threadWork", "read": read, "result": result}))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `rewindPlan`, `rewindThread` and `undoRewind` (rwd1) on a chat the
    /// engine runs: never while a window has the workspace, and a rewind
    /// never while a turn runs.
    async fn rewind(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let done = self.rewind_answer(kind, m).await;
        let st = self.state.locked();
        let reply = match done {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    async fn rewind_answer(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let ws = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let turn = text("turnId");
        let thread = target.thread_id.clone();
        match kind {
            "rewindPlan" => {
                let (ws, t) = (ws.clone(), turn.clone());
                let plan = tokio::task::spawn_blocking(move || crate::rewind::plan(&ws, &thread, &t))
                    .await
                    .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?;
                let mut v = plan.map_or_else(
                    || {
                        json!({"turnId": turn, "files": 0, "commitsMade": false, "commitCount": 0,
                              "commitsCounted": true, "handEdited": [], "repos": []})
                    },
                    |p| p.to_json(),
                );
                v["available"] = json!(v["repos"].as_array().is_some_and(|r| !r.is_empty()));
                v["type"] = json!("rewindPlan");
                Ok(v)
            }
            "rewindThread" => {
                let mode = crate::rewind::Mode::from_wire(m.get("mode").and_then(Value::as_str))
                    .ok_or((ERROR_BAD_REQUEST, "mode is both, conversation or code".to_string()))?;
                let running = self.live_chat(&target).is_some_and(|sid| {
                    let st = self.state.locked();
                    st.sessions.get(&sid).and_then(|s| s.recorder.as_ref()).is_some_and(|r| r.turns().open)
                }) || crate::thread_checkpoints::turn_open(&ws, &thread);
                if running {
                    return Err((ERROR_CHAT_UNAVAILABLE, "the agent is still on a turn: stop it first".into()));
                }
                let (w, t) = (ws.clone(), target.clone());
                let done = tokio::task::spawn_blocking(move || crate::rewind::rewind(&w, &t, &turn, mode))
                    .await
                    .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?;
                let (notice, words) = done.map_err(|why| match why {
                    crate::rewind::Refusal::NoCheckpoint => (ERROR_CHAT_UNAVAILABLE, "that turn has no checkpoint to restore".to_string()),
                    crate::rewind::Refusal::NotRewindable => (ERROR_BAD_REQUEST, "that message is not in the conversation".to_string()),
                    crate::rewind::Refusal::Transcript(e) => (ERROR_CHAT_UNAVAILABLE, format!("transcript: {e}")),
                })?;
                let st = self.state.locked();
                self.announce_chat(&st, &target.thread_id);
                self.announce_thread(&st, &given, &target.thread_id);
                let mut v = json!({"type": "rewound", "rewind": notice.to_json()});
                if let Some(words) = words {
                    v["text"] = json!(words);
                }
                Ok(v)
            }
            _ => {
                if m.get("dismiss").and_then(Value::as_bool) == Some(true) {
                    crate::rewind::dismiss(&ws, &thread);
                    let st = self.state.locked();
                    self.announce_chat(&st, &thread);
                    return Ok(json!({"type": "rewindUndone", "restored": true}));
                }
                let (w, t) = (ws.clone(), target.clone());
                let undone = tokio::task::spawn_blocking(move || crate::rewind::undo(&w, &t))
                    .await
                    .map_err(|e| (ERROR_BAD_REQUEST, e.to_string()))?
                    .ok_or((ERROR_BAD_REQUEST, "there is no rewind to undo".to_string()))?;
                let st = self.state.locked();
                self.announce_chat(&st, &thread);
                self.announce_thread(&st, &given, &thread);
                Ok(json!({"type": "rewindUndone", "restored": undone}))
            }
        }
    }

    /// The next turn after a rewind: the bar goes, and a conversation the
    /// rewind cut is started afresh, carried by the replay brief ahead of
    /// [text]. A fork's first turn carries the conversation it was forked
    /// from the same way, and any turn what the operator brought into the
    /// thread since the last one.
    async fn commit_rewind(&self, workspace: &Path, target: &ChatTarget, text: String) -> String {
        crate::rewind::dismiss(workspace, &target.thread_id);
        let (provider, path) = (target.provider.clone(), target.transcript());
        let ahead = tokio::task::spawn_blocking(move || crate::rewind::ahead(&provider, &path)).await;
        // Never sent as if nothing waited: the agent would answer from what a rewind took back.
        let ahead = ahead.unwrap_or_else(|e| std::panic::resume_unwind(e.into_panic()));
        if ahead.rewound {
            if let Some(sid) = self.live_chat(target) {
                self.terminate(&sid).await;
            }
            thread_chat::store_session(workspace, target, None);
        }
        ahead.briefs.into_iter().chain([text]).collect::<Vec<_>>().join("\n\n")
    }

    /// `turnPatch` and `revertTurnFile` (turn1), off the async threads: both
    /// run git in a checkout.
    async fn turn_changes(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let (m, revert) = (m.clone(), kind == "revertTurnFile");
        let done = tokio::task::spawn_blocking(move || {
            let text = |key: &str| m.get(key).and_then(Value::as_str);
            let need = |key: &str| text(key).unwrap_or_default();
            let ws = threads::known_workspace(&root, need("workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let (thread, turn, repo) = (need("threadId"), need("turn"), need("repo"));
            if revert {
                crate::turn_changes::revert_file(&ws, thread, turn, repo, need("path"))?;
                return Ok(None);
            }
            let bare = m.get("hideWhitespace").and_then(Value::as_bool).unwrap_or(false);
            let (patch, truncated) = crate::turn_changes::patch(&ws, thread, turn, repo, text("path"), text("oldPath"), bare)?;
            Ok(Some(json!({"type": "turnPatch", "patch": patch, "truncated": truncated})))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(Some(v)) => with_id(msg(v), &rid),
            Ok(None) => ok(&rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `harnessUsage` (usage1): read off the runtime's threads, since a
    /// Claude Code figure is a CLI run. The cache's lock makes a second asker
    /// wait for the first one's read rather than start its own. Each figure
    /// is the account workspaceDir resolves to.
    async fn harness_usage(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refresh = m.get("refresh").and_then(Value::as_bool).unwrap_or(false);
        let workspace = m.get("workspaceDir").and_then(Value::as_str).filter(|d| !d.is_empty()).map(PathBuf::from);
        let root = PathBuf::from(&self.config.data_root);
        let usage = self.usage.clone();
        let read = tokio::task::spawn_blocking(move || usage.locked().reply(refresh, crate::questions::now_ms(), &root, workspace.as_deref())).await;
        let st = self.state.locked();
        let reply = match read {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        self.reply(&st, cid, reply);
    }

    /// `insights` (ins1): read off the runtime's threads, since it reads
    /// every transcript of the workspace.
    async fn insights(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let read = match threads::known_workspace(&root, &given) {
            Ok(ws) => match tokio::task::spawn_blocking(move || crate::insights::reply(&ws)).await {
                Ok(Ok(v)) => Ok(v),
                Ok(Err(e)) => Err((ERROR_INSIGHTS_UNREADABLE, e)),
                Err(e) => Err((ERROR_BAD_REQUEST, e.to_string())),
            },
            Err(e) => Err((ERROR_UNKNOWN_WORKSPACE, e)),
        };
        let st = self.state.locked();
        let reply = match read {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `searchMessages` (msrch1): the words are brought up to date first. A
    /// pass that takes longer goes on, and the reply says what it has left.
    async fn search_messages(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        const WAIT: Duration = Duration::from_millis(400);
        let root = PathBuf::from(&self.config.data_root);
        let given = |key: &str| m.get(key).and_then(Value::as_str).map(String::from);
        let (query, workspace) = (given("query").unwrap_or_default(), given("workspaceDir"));
        let pass = {
            let root = root.clone();
            tokio::task::spawn_blocking(move || crate::message_search::sync(&root))
        };
        let synced = tokio::time::timeout(WAIT, pass).await;
        let found = match synced {
            Ok(Ok(Err(e))) => Err(e),
            _ => tokio::task::spawn_blocking(move || crate::message_search::search(&root, &query, workspace.as_deref()))
                .await
                .unwrap_or_else(|e| Err(e.to_string())),
        };
        let st = self.state.locked();
        let reply = match found {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_THREADS_UNREADABLE, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `importableConversations` and `importConversation` (convi1).
    async fn conversation_import(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        use crate::conversation_import::{import, list, Homes};
        let root = PathBuf::from(&self.config.data_root);
        let given = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, provider, session) = (given("workspaceDir"), given("provider"), given("session"));
        let one = kind == "importConversation";
        let at = dir.clone();
        let done = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &at).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            if one {
                let thread = import(&root, &ws, &Homes::ambient(), &provider, &session)?;
                return Ok(json!({"type": "thread", "workspaceDir": at, "thread": thread}));
            }
            let (rows, more) = list(&root, &ws, &Homes::ambient());
            Ok(json!({"type": "importableConversations", "workspaceDir": at, "conversations": rows, "more": more}))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok(body) => {
                if let Some(id) = body["thread"]["id"].as_str() {
                    self.announce_thread(&st, &dir, id);
                }
                with_id(msg(body), &rid)
            }
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `resources` (res1): the process table read off the runtime's threads,
    /// with each running session's child named as its tree's owner.
    async fn resources(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        use crate::resources::Owner;
        let owners: HashMap<u32, Owner> = {
            let st = self.state.locked();
            st.sessions
                .values()
                .filter(|s| s.running())
                .filter_map(|s| {
                    let (kind, thread) = match &s.body {
                        Body::Pty(pty) => ("terminal", pty.thread.clone()),
                        Body::Pipe(_) => ("agent", String::new()),
                    };
                    let title = if s.label.is_empty() { s.key.pane_id.clone() } else { s.label.clone() };
                    let thread_id = Some(thread).filter(|t| !t.is_empty());
                    Some((u32::try_from(s.pid).ok()?, Owner { title, kind, thread_id }))
                })
                .collect()
        };
        let client = m.get("clientPid").and_then(Value::as_u64).and_then(|p| u32::try_from(p).ok());
        let sampler = self.sampler.clone();
        let read = tokio::task::spawn_blocking(move || sampler.locked().read(client, &owners)).await;
        let st = self.state.locked();
        let reply = match read {
            Ok(v) => with_id(msg(v), &rid),
            Err(e) => coded_error(&rid, ERROR_BAD_REQUEST, &e.to_string()),
        };
        self.reply(&st, cid, reply);
    }

    /// `threadList` (tlist1): the sidebar's rows, as `thread_list` reads
    /// them. Git counts come from what is kept; those due are read after
    /// the reply, for the next list.
    async fn thread_list(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let fresh = m.get("fresh").and_then(Value::as_bool) == Some(true);
        let read = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
            let mut inputs = crate::thread_list::Inputs::default();
            let mut targets = Vec::new();
            let now = now_ms();
            for record in records.iter().filter(|r| r.get("archivedAt").is_none_or(Value::is_null)) {
                let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
                let Ok(target) = threads::chat_of_record(&ws, record) else { continue };
                let pane = crate::questions::pane_dir(&target);
                let asked =
                    i64::from(crate::questions::pending(&pane, now).is_some()) + i64::from(crate::repo_requests::pending(&pane, now).is_some());
                if asked > 0 {
                    inputs.questions.insert(id.to_string(), asked);
                }
                if std::fs::metadata(target.transcript()).is_ok_and(|m| m.len() > 0) {
                    inputs.said.insert(id.to_string());
                }
                if let Some(ci) = crate::ci::summary(&crate::thread_list::ci_targets(&ws.to_string_lossy(), id)) {
                    inputs.ci.insert(id.to_string(), ci);
                }
                if let Some(provider) = crate::providers::get(&target.provider) {
                    let mut pick = crate::providers::tuning(&ws, id, provider);
                    if let Some(pick) = pick.as_object_mut() {
                        pick.remove("type");
                        pick.remove("picked");
                    }
                    inputs.tuning.insert(id.to_string(), pick);
                }
                targets.push(target);
            }
            let ws_text = ws.to_string_lossy().to_string();
            inputs.badges = crate::plugin_published::thread_badges(&root, records.iter().filter_map(|r| r.get("id").and_then(Value::as_str)));
            let reads = git::Reads { native: crate::settings::native_git_probes(&root), local_base: crate::workspace_settings::diff_base_local(&ws) };
            if fresh {
                let due = crate::thread_list::take_due_git(&ws_text, &records, &HashSet::new(), true, now);
                crate::thread_list::read_git(&ws_text, &due, reads);
            }
            let host = crate::ci::configured_host(&ws);
            Ok((dir, ws_text, records, inputs, targets, (reads, host)))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let (dir, ws, records, mut inputs, targets, (reads, host)) = match read {
            Ok(read) => read,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        // What the live chats watch (watch1), read off the runtime and never under the state's lock.
        let (eng, live_targets) = (self.clone(), targets.clone());
        for (id, running) in tokio::task::spawn_blocking(move || eng.watching_threads(&live_targets)).await.unwrap_or_default() {
            if let Some(up) = running.left_up {
                inputs.left_up.insert(id.clone(), up);
            }
            if let Some(watching) = running.watching {
                inputs.watching.insert(id, watching);
            }
        }
        let now = now_ms();
        let runs = self.threads_running_work();
        let st = self.state.locked();
        let working: HashSet<String> = with_runs(working_threads(&st, &records), &records, &runs).into_iter().collect();
        for target in &targets {
            let up = st.by_key.get(&target.session_key()).and_then(|sid| st.sessions.get(sid)).filter(|s| s.running());
            let approval = up.is_some_and(|s| !s.waiting_approvals().is_empty());
            // A harness that runs a process per turn has nothing to wake between turns.
            let asleep = up.is_none() && !crate::providers::per_turn(&target.provider) && inputs.said.contains(&target.thread_id);
            let live = crate::thread_list::Live { working: working.contains(&target.thread_id), approval, asleep };
            inputs.live.insert(target.thread_id.clone(), live);
        }
        let rows = crate::thread_list::rows(&ws, &records, &inputs, now);
        let mut reply = json!({"type": "threadList", "workspaceDir": dir, "rows": rows});
        if let Some(at) = crate::thread_list::next_regroup(&ws, now) {
            reply["regroupAt"] = json!(at);
        }
        self.reply(&st, cid, with_id(msg(reply), &rid));
        drop(st);
        let due = crate::thread_list::take_due_git(&ws, &records, &working, false, now);
        let ci_targets = crate::thread_list::all_ci_targets(&ws, &records);
        let ci_due = crate::ci::take_due(&ci_targets, false, now);
        let (ws_read, eng, dir) = (ws.clone(), self.clone(), dir.clone());
        tokio::task::spawn_blocking(move || {
            if !due.is_empty() || !ci_due.is_empty() {
                crate::thread_list::read_git(&ws_read, &due, reads);
                crate::ci::read_due(&ci_due, host);
            }
            // A request of this workspace's merged anywhere, whichever read saw it: the other computers fetch too.
            let merged = crate::ci::take_newly_merged(&ci_targets);
            if !merged.is_empty() {
                eng.tell_shipped_apps(json!({"type": crate::wire::reply::REQUESTS_MERGED, "workspaceDir": dir, "repos": merged}));
            }
        });
        // The overlap radar looks at the branch heads off the reply's path; the next read shows it.
        tokio::task::spawn_blocking(move || crate::overlap::refresh(&ws, &records, now));
    }

    /// `threadChecks` and `ciFailures` (ci1): a thread's CI read now, for the
    /// checks menu, or its failures as the one message for its agent.
    /// `threadChecks` with a folder and no thread (ci2) reads that project's
    /// own checkout instead, its default branch's checks among them.
    /// `threadChecks` may answer from the kept readings alone, or read and
    /// answer one repo (ci3), so the panel fills at once and then a repo at a time.
    async fn thread_checks(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let flag = |key: &str| m.get(key).and_then(Value::as_bool) == Some(true);
        let (dir, thread_id, folder, failures) = (text("workspaceDir"), text("threadId"), text("folder"), kind == "ciFailures");
        // ciFailures may name one repo, one of its rows (its branch or a release tag), or one job in it,
        // to send only that; threadChecks one repo to read.
        let named_text = |key: &str| m.get(key).and_then(Value::as_str).map(str::to_string);
        let (only_repo, only_branch, only_check) = (named_text("repo"), named_text("branch"), named_text("check"));
        let (kept, due_only) = (flag("kept"), flag("due"));
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, (&'static str, String)> {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let named = |targets: &[crate::ci::Target]| -> Vec<crate::ci::Target> {
                targets.iter().filter(|t| only_repo.as_deref().is_none_or(|r| t.repo == r)).cloned().collect()
            };
            // Kept answers without asking a host; a named repo is read alone, and only when stale with due.
            let read_checks = |targets: &[crate::ci::Target]| {
                if !kept {
                    let due = crate::ci::take_due(&named(targets), !(due_only && only_repo.is_some()), now_ms());
                    crate::ci::read_due(&due, crate::ci::configured_host(&ws));
                }
            };
            // The named repo alone, or all of them; the roll-up is always of them all.
            let checks_answer = |targets: &[crate::ci::Target], thread: Option<&str>| {
                let mut out = json!({"type": "threadChecks", "repos": crate::ci::detail(&named(targets))});
                if let Some(thread) = thread {
                    out["threadId"] = json!(thread);
                }
                if let Some(state) = crate::ci::summary(targets).and_then(|s| s.get("state").cloned()) {
                    out["state"] = state;
                }
                out
            };
            if !failures && thread_id.is_empty() && !folder.is_empty() {
                let reads =
                    git::Reads { native: crate::settings::native_git_probes(&root), local_base: crate::workspace_settings::diff_base_local(&ws) };
                let record = threads::folder_record(&root, &ws, &folder).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                let mut targets: Vec<_> = crate::thread_list::ci_targets_of(&git::thread_checkouts(&record, reads))
                    .into_iter()
                    .map(|t| crate::ci::Target { project: true, ..t })
                    .collect();
                // Its latest release tags on the branch it is on, with their pipelines, beside the branch's own.
                // A tag its landed work already names is listed once.
                let tags: Vec<_> = targets.iter().filter(|t| t.tag_name().is_none()).flat_map(|t| crate::ci::latest_tags(&t.repo, &t.dir)).collect();
                for tag in tags {
                    if !targets.iter().any(|t| t.dir == tag.dir && t.branch == tag.branch) {
                        targets.push(tag);
                    }
                }
                read_checks(&targets);
                return Ok(checks_answer(&targets, None));
            }
            let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
            let record = records
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
            let reads = git::Reads { native: crate::settings::native_git_probes(&root), local_base: crate::workspace_settings::diff_base_local(&ws) };
            let ws_text = ws.to_string_lossy().to_string();
            // threadChecks reads git now, but for one repo, which the panel asks after the kept answer
            // that read it. ciFailures sends what the panel shows: it reads git only for a thread with no
            // targets kept, and CI only where the kept reading is due and the send names that repo, so a
            // send waits on the failed logs alone.
            let mut targets = crate::thread_list::ci_targets(&ws_text, &thread_id);
            if !(failures || only_repo.is_some()) || targets.is_empty() {
                crate::thread_list::read_git(&ws_text, std::slice::from_ref(record), reads);
                targets = crate::thread_list::ci_targets(&ws_text, &thread_id);
            }
            if !failures {
                read_checks(&targets);
                return Ok(checks_answer(&targets, Some(&thread_id)));
            }
            let only = crate::ci::Only { repo: only_repo.as_deref(), branch: only_branch.as_deref(), check: only_check.as_deref() };
            let named: Vec<_> = targets.iter().filter(|t| only.takes_target(t)).cloned().collect();
            crate::ci::read_due(&crate::ci::take_due(&named, false, now_ms()), crate::ci::configured_host(&ws));
            let found = crate::ci::failures(&targets, &only);
            let mut out = json!({"type": "ciFailures", "threadId": thread_id, "count": found.len()});
            if !found.is_empty() {
                out["text"] = json!(crate::ci::failure_message(&found));
            }
            Ok(out)
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `pullRequests`, `pullRequestLog` (pr1) and `pullRequestComments` (pr2):
    /// the PRs/MRs of a thread's repos (from its branches) or of one workspace
    /// folder (its open ones), read from the host now, the end of one job's
    /// log in one of them, or what was said on one of them.
    async fn pull_requests(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, thread_id, folder, log) = (text("workspaceDir"), text("threadId"), text("folder"), kind == "pullRequestLog");
        let (repo, url, failed) = (text("repo"), text("url"), m.get("failed").and_then(Value::as_bool) == Some(true));
        let (comments, number) = (kind == "pullRequestComments", m.get("number").and_then(Value::as_i64).unwrap_or(0));
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, (&'static str, String)> {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let places = request_places(&root, &ws, &thread_id, &folder)?;
            let configured = crate::ci::configured_host(&ws);
            if comments {
                let place = places.iter().find(|p| p.repo == repo).ok_or_else(|| (ERROR_BAD_REQUEST, format!("no repo {repo} here")))?;
                return Ok(match crate::pull_request_comments::read(&place.dir, configured, number) {
                    Ok(all) => json!({"type": "pullRequestComments", "comments": all.iter().map(|c| c.to_json()).collect::<Vec<_>>()}),
                    Err(error) => json!({"type": "pullRequestComments", "error": error}),
                });
            }
            if log {
                let place = places.iter().find(|p| p.repo == repo).ok_or_else(|| (ERROR_BAD_REQUEST, format!("no repo {repo} here")))?;
                return Ok(match crate::pull_requests::read_log(&place.dir, configured, &url, failed, crate::pull_requests::LOG_LINES) {
                    Ok(text) => json!({"type": "pullRequestLog", "text": text}),
                    Err(error) => json!({"type": "pullRequestLog", "error": error}),
                });
            }
            let repos: Vec<Value> = crate::pull_requests::read_all(&places, configured).iter().map(|l| l.to_json()).collect();
            Ok(json!({"type": "pullRequests", "repos": repos}))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    // readThreadChat, readThreadChatMessage and findInThreadChat are in server/thread_chat_read.rs.

    /// Streams a thread's transcript records from byte `since` (default 0)
    /// as `threadRecords` notices, polling the file until unwatched.
    async fn watch_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let target = match self.chat_target(m).await {
            Ok(t) => t,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let since = m.get("since").and_then(Value::as_u64).unwrap_or(0);
        let generation = {
            let mut st = self.state.locked();
            st.watch_counter += 1;
            let generation = st.watch_counter;
            let Some(conn) = st.conns.get_mut(&cid) else {
                return;
            };
            conn.thread_watches.insert(target.thread_id.clone(), generation);
            let reply = msg(json!({
                "type": "watchingThread",
                "threadId": target.thread_id,
                "provider": target.provider,
                "sessionKey": target.session_key().to_json(),
            }));
            self.reply(&st, cid, with_id(reply, &rid));
            generation
        };
        // The chat itself, pushed as it moves (tchat2), in place of its records.
        if m.get("chat") == Some(&Value::Bool(true)) {
            let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
            self.watch_chat(cid, given, target, generation, m);
            return;
        }
        let eng = self.clone();
        tokio::spawn(async move {
            let mut tail = TranscriptTail::new(target.transcript(), since);
            let pane = crate::questions::pane_dir(&target);
            // What the agent waits on the operator for: a question, a repo.
            fn waiting(pane: &Path) -> (Option<String>, Option<String>) {
                let question = crate::questions::pending(pane, now_ms()).and_then(|q| Some(q.get("requestId")?.as_str()?.to_string()));
                let repo = crate::repo_requests::pending(pane, now_ms()).map(|r| r.id);
                (question, repo)
            }
            let mut asked = None;
            loop {
                // The reads go off the async threads: a first one is the whole transcript.
                let p = pane.clone();
                let Ok((back, read, now_asked)) = tokio::task::spawn_blocking(move || {
                    // Sized into notices here too: that writes every record out once.
                    let read = tail.read_new().map(|records| match records.is_empty() {
                        true => Vec::new(),
                        false => record_batches(records),
                    });
                    (tail, read, waiting(&p))
                })
                .await
                else {
                    return;
                };
                tail = back;
                let asked_changed = asked.as_ref().is_some_and(|before| *before != now_asked);
                {
                    let st = eng.state.locked();
                    let current = st.conns.get(&cid).and_then(|c| c.thread_watches.get(&target.thread_id)) == Some(&generation);
                    if !current {
                        return;
                    }
                    match read {
                        Ok(batches) => {
                            for batch in batches {
                                let notice = json!({
                                    "type": "threadRecords",
                                    "threadId": target.thread_id,
                                    "records": batch,
                                    "offset": tail.offset,
                                });
                                eng.reply(&st, cid, notice);
                            }
                        }
                        Err(e) => log(format!("transcript of {} unreadable: {e}", target.thread_id)),
                    }
                    if asked_changed {
                        let notice = json!({"type": "threadChatChanged", "threadId": target.thread_id});
                        eng.reply(&st, cid, notice);
                    }
                }
                asked = Some(now_asked);
                tokio::time::sleep(THREAD_WATCH_POLL).await;
            }
        });
    }

    /// The tgrp1 and tgrp2 requests on a listed workspace's `thread-groups.json`,
    /// off the async threads; replies `threadGroups`. A write is told to the
    /// threads' watchers as `threadsChanged` with `groups`, so every window
    /// rereads them; a `putThreadGroups` that kept the copy here writes nothing and tells no one.
    async fn thread_groups(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).map(str::to_string);
        let dir = field("workspaceDir").unwrap_or_default();
        let (thread_id, group_id, name) = (field("threadId"), field("groupId"), field("name").unwrap_or_default());
        let index = m.get("index").and_then(Value::as_u64);
        let elsewhere = m.get("elsewhere").and_then(Value::as_bool).unwrap_or(false);
        let put = (m.get("groups").and_then(Value::as_array).cloned(), m.get("updatedAt").and_then(Value::as_u64));
        let kind = kind.to_string();
        let ws_dir = dir.clone();
        let done = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &ws_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let group = || group_id.clone().ok_or_else(|| (ERROR_BAD_REQUEST, "groupId is required".to_string()));
            let written = |body: Result<Value, crate::workspaces::WsError>| body.map(|b| (b, true));
            match kind.as_str() {
                "createThreadGroup" => written(crate::thread_groups::create(&ws, &name, thread_id.as_deref(), elsewhere)),
                "renameThreadGroup" => written(crate::thread_groups::rename(&ws, &group()?, &name)),
                "deleteThreadGroup" => written(crate::thread_groups::delete(&ws, &group()?)),
                "moveThreadGroup" => match index {
                    Some(index) => written(crate::thread_groups::move_to(&ws, &group()?, usize::try_from(index).unwrap_or(usize::MAX))),
                    None => Err((ERROR_BAD_REQUEST, "index must be a whole number".into())),
                },
                "setThreadGroup" => match &thread_id {
                    Some(id) => written(crate::thread_groups::set_thread(&ws, id, group_id.as_deref(), elsewhere)),
                    None => Err((ERROR_BAD_REQUEST, "threadId is required".into())),
                },
                "putThreadGroups" => match put {
                    (Some(groups), Some(updated_at)) => crate::thread_groups::put(&ws, &groups, updated_at),
                    _ => Err((ERROR_BAD_REQUEST, "groups and updatedAt are required".into())),
                },
                _ => crate::thread_groups::read(&ws).map(|b| (b, false)),
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let st = self.state.locked();
        let reply = match done {
            Ok((body, wrote)) => {
                if wrote {
                    let event = json!({
                        "type": "threadsChanged",
                        "workspaceDir": dir,
                        "threadId": field("threadId").unwrap_or_default(),
                        "groups": true,
                    });
                    for conn in st.conns.values().filter(|c| c.watches_threads) {
                        conn.control(event.clone());
                    }
                }
                with_id(msg(body), &rid)
            }
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// createThread, renameThread or archiveThread on a listed workspace's
    /// `threads.json`, off the async threads; replies the record as written.
    async fn write_thread(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).map(str::to_string);
        let dir = field("workspaceDir").unwrap_or_default();
        let thread_id = field("threadId").unwrap_or_default();
        let title = field("title").unwrap_or_default();
        let provider = field("provider");
        let archived = m.get("archived").and_then(Value::as_bool);
        let pinned = m.get("pinned").and_then(Value::as_bool);
        let watching = m.get("on").and_then(Value::as_bool);
        let land_order: Option<Vec<String>> =
            m.get("order").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect());
        let coordinator = m.get("coordinator") == Some(&Value::Bool(true));
        let opens_request = m.get("opensRequest") == Some(&Value::Bool(true));
        // A new space's first thread, from its composer: its coordinator makes the space's repos itself.
        let new_space = coordinator && m.get("newSpace") == Some(&Value::Bool(true));
        let new_space_layout = m.get("newSpaceLayout").and_then(Value::as_str).filter(|l| matches!(*l, "monorepo" | "repos")).map(str::to_string);
        let makes_plugin = m.get("plugin") == Some(&Value::Bool(true));
        // The title is the request's first line and no name is coming: the agent names it.
        let provisional_title = m.get("provisionalTitle") == Some(&Value::Bool(true));
        // tmown1: the teammate whose own thread it is, as its start_thread would make it.
        let teammate_id = field("teammateId").filter(|id| !id.is_empty());
        // The teammate's claimed proposal the developer is starting it from, which any teammate may own.
        let proposal_id = field("proposalId").filter(|id| !id.is_empty());
        let folders: Vec<String> =
            m.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        // tsetup1: repos a new thread gets a worktree in, cut before the reply.
        let repos: Vec<String> =
            m.get("repos").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let branch_prefix = field("branchPrefix");
        let branch = field("branch");
        // The chat the thread had on another harness does not outlive the move.
        let moved_to = (kind == "setThreadProvider").then(|| provider.clone().unwrap_or_default());
        // try1: one attempt of a task given to several agents; checked before anything is made.
        let attempt_group = field("attemptGroup").map(|g| g.trim().to_string()).filter(|g| !g.is_empty());
        if attempt_group.as_ref().is_some_and(|g| g.chars().count() > threads::ATTEMPT_GROUP_MAX) {
            let st = self.state.locked();
            let why = format!("attemptGroup is longer than {} characters", threads::ATTEMPT_GROUP_MAX);
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, &why));
            return;
        }
        let archiving = kind == "archiveThread" && archived == Some(true);
        let converting = kind == "setCoordinator";
        let data_root = root.clone();
        let kind = kind.to_string();
        let setups = self.setups.clone();
        let cuts_repos = !repos.is_empty();
        let written = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let mut held = None;
            let mut moved = None;
            // try1: the attempts keepAttempt archived, whose runs end as an archived thread's do.
            let mut set_aside: Vec<String> = Vec::new();
            let record = match kind.as_str() {
                "keepAttempt" => threads::keep_attempt(&ws, &thread_id).map(|(kept, others)| {
                    set_aside = others;
                    kept
                }),
                "createThread" => {
                    let mut listed: Vec<String> = Vec::new();
                    for folder in &folders {
                        let folder = worktrees::workspace_folder(&root, &dir, folder)?;
                        if !listed.contains(&folder) {
                            listed.push(folder);
                        }
                    }
                    let mut stamp = match &teammate_id {
                        Some(mate) => crate::team_store::owned_thread_stamp(&ws, mate, proposal_id.as_deref())?,
                        None => Map::new(),
                    };
                    if provisional_title {
                        stamp.insert(threads::PROVISIONAL_TITLE.into(), true.into());
                    }
                    if let Some(group) = &attempt_group {
                        stamp.insert(threads::ATTEMPT_GROUP.into(), group.clone().into());
                    }
                    if new_space {
                        stamp.insert(threads::NEW_SPACE.into(), true.into());
                        if let Some(layout) = &new_space_layout {
                            stamp.insert(threads::NEW_SPACE_LAYOUT.into(), layout.clone().into());
                        }
                    }
                    let record = threads::create_thread(&ws, &title, provider.as_deref(), &listed, coordinator, opens_request, makes_plugin, &stamp)?;
                    // Kept on the teammate, so watch_threads follows it and message_thread reaches it.
                    if let Some(mate) = &teammate_id {
                        let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
                        let named = record.get("title").and_then(Value::as_str).unwrap_or(&title);
                        if let Err((_, why)) = crate::team_store::record_thread(&ws, mate, id, named, "") {
                            log(format!("thread {id} was not kept on teammate {mate}: {why}"));
                        }
                    }
                    if repos.is_empty() {
                        Ok(record)
                    } else {
                        // Held from the moment the record is written: a chat that
                        // starts meanwhile waits for every tagged repo's checkout.
                        let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
                        let hold = setups.hold(&id);
                        let (record, refused) = cut_repos(&root, &dir, &id, record, &repos, branch_prefix.as_deref(), branch.as_deref());
                        held = Some((hold, refused));
                        Ok(record)
                    }
                }
                "renameThread" => threads::rename_thread(&ws, &thread_id, &title),
                "setThreadProvider" => {
                    let from = threads::resolve_chat(&ws, &thread_id).ok();
                    let record = threads::set_provider(&ws, &thread_id, provider.as_deref().unwrap_or_default());
                    if let (Some(from), Ok(to)) = (from, threads::resolve_chat(&ws, &thread_id)) {
                        if record.is_ok() && from.provider != to.provider {
                            moved = Some((ws.clone(), from, to));
                        }
                    }
                    record
                }
                "pinThread" => match pinned {
                    Some(p) => threads::pin_thread(&ws, &thread_id, p),
                    None => Err((ERROR_BAD_REQUEST, "pinned must be true or false".into())),
                },
                "setLandOrder" => match &land_order {
                    Some(order) => threads::set_land_order(&ws, &thread_id, order),
                    None => Err((ERROR_BAD_REQUEST, "order must be a list of thread ids".into())),
                },
                "watchThreadRequests" => match watching {
                    Some(on) => threads::watch_requests(&ws, &thread_id, on).inspect(|_| pr_watch::look_soon(&dir, &thread_id)),
                    None => Err((ERROR_BAD_REQUEST, "on must be true or false".into())),
                },
                // Only the operator's ask (the thread menu) sends it: no agent tool does.
                "setCoordinator" => threads::set_coordinator(&ws, &thread_id).inspect(|_| {
                    // The pane's bootstrap.md, which an agent rereads after a clear, says so too.
                    if let Ok(target) = threads::resolve_chat(&ws, &thread_id) {
                        if let Err(e) = crate::thread_chat::brief(&root, &ws, &target) {
                            log(format!("thread {thread_id}: the orchestrator briefing was not rewritten: {e}"));
                        }
                    }
                }),
                _ => match archived {
                    Some(a) => threads::archive_thread(&ws, &thread_id, a),
                    None => Err((ERROR_BAD_REQUEST, "archived must be true or false".into())),
                },
            }?;
            Ok((dir, record, held, moved, set_aside))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        // The checkouts are on the record now: a chat waiting on them starts.
        let mut setup_refused = None;
        let mut moved = None;
        let mut set_aside = Vec::new();
        let written = written.map(|(dir, record, held, carried, aside)| {
            setup_refused = held.and_then(|(_hold, refused)| refused);
            moved = carried;
            set_aside = aside;
            (dir, record)
        });
        if let (Some(provider), Ok((_, record))) = (&moved_to, &written) {
            let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
            let (chats, kept) = (format!("chat:{id}:"), format!("chat:{id}:{provider}"));
            let sids: Vec<String> = {
                let st = self.state.locked();
                let sids: Vec<String> =
                    st.by_key.iter().filter(|(key, _)| key.pane_id.starts_with(&chats) && key.pane_id != kept).map(|(_, sid)| sid.clone()).collect();
                // The move ends the turn: it did not fail.
                for sid in &sids {
                    if let Some(recorder) = st.sessions.get(sid).and_then(|s| s.recorder.as_ref()) {
                        recorder.stopped();
                    }
                }
                sids
            };
            for sid in &sids {
                self.terminate(sid).await;
            }
            // The conversation goes with the thread: the harness it moved to
            // opens on it, in a session of its own that is briefed with it.
            if let Some((ws, from, to)) = moved.take() {
                let carried = tokio::task::spawn_blocking(move || {
                    let carried = crate::handoff::carry(&from, &to);
                    if matches!(carried, Ok(true)) {
                        crate::thread_chat::store_session(&ws, &to, None);
                    }
                    carried
                })
                .await;
                if let Ok(Err(e)) = carried {
                    eprintln!("cs-engine: the conversation was not carried to {provider}: {e}");
                }
            }
        }
        // An archived thread's runs, and its sub-threads', end (runlife1),
        // behind the reply: a kill can take seconds. So do the attempts a
        // kept one set aside (try1).
        let archived_ids = match &written {
            Ok((_, record)) if archiving => vec![record.get("id").and_then(Value::as_str).unwrap_or_default().to_string()],
            _ => set_aside,
        };
        if let (false, Ok((dir, _))) = (archived_ids.is_empty(), &written) {
            let (eng, dir) = (self.clone(), dir.clone());
            tokio::spawn(async move {
                let found = tokio::task::spawn_blocking(move || {
                    let ws = threads::known_workspace(&data_root, &dir).ok()?;
                    let records = threads::read_threads(&ws).unwrap_or_default();
                    let mut ids = archived_ids.clone();
                    for id in &archived_ids {
                        ids.extend(
                            threads::descendants(&records, id).into_iter().filter_map(|(r, _)| r.get("id").and_then(Value::as_str).map(String::from)),
                        );
                    }
                    Some((ws, ids))
                })
                .await;
                if let Ok(Some((ws, ids))) = found {
                    eng.end_thread_runs(&ws, &ids).await;
                }
            });
        }
        // A thread made a coordinator while on a turn is told at once, behind the reply.
        if let (true, Ok((dir, record))) = (converting, &written) {
            let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            let (eng, dir) = (self.clone(), dir.clone());
            tokio::spawn(async move { eng.tell_converted(&dir, &id).await });
        }
        // Cut at once from the trunk as it is here: origin's is fetched behind
        // the reply, and an untouched checkout is brought up to it.
        if let (true, Ok((dir, record))) = (cuts_repos, &written) {
            self.catch_up_later(dir.clone(), record.clone());
        }
        let st = self.state.locked();
        let reply = match written {
            Ok((dir, record)) => {
                let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
                self.announce_thread(&st, &dir, id);
                let mut body = json!({"type": "thread", "workspaceDir": dir, "thread": record});
                if let Some(why) = setup_refused {
                    body["setupRefused"] = why.into();
                }
                with_id(msg(body), &rid)
            }
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// Coordinator [id]'s section, sent into the turn it is on now when the
    /// operator made it a coordinator (setCoordinator), so it stops running
    /// the work as sub-agents instead of learning at the operator's next
    /// message. A chat not on a turn takes the section with that message
    /// (`thread_chat::owed`); one that sees it in a fresh briefing owes
    /// nothing. A send that fails leaves it owed.
    async fn tell_converted(self: &Arc<Self>, dir: &str, id: &str) {
        let mut m = Map::new();
        m.insert("workspaceDir".into(), json!(dir));
        m.insert("threadId".into(), json!(id));
        let Ok(target) = self.chat_target(&m).await else { return };
        if !self.on_turn(&target) {
            return;
        }
        let Ok(ws) = threads::known_workspace(Path::new(&self.config.data_root), dir) else { return };
        let (w, i) = (ws.clone(), id.to_string());
        let Ok(Some(section)) = tokio::task::spawn_blocking(move || thread_chat::owed_coordinator_section(&w, &i)).await else { return };
        let from = json!({"kind": thread_chat::MADE_COORDINATOR, "threadId": id});
        if let Err(why) = self.deliver_marked(dir, id, &thread_chat::converted_now(&section), from, true).await {
            log(format!("thread {id} was not told it is an orchestrator now ({why}); it is told at its next turn"));
            let i = id.to_string();
            if let Ok(Err((_, e))) = tokio::task::spawn_blocking(move || threads::owe_coordinator_brief(&ws, &i)).await {
                log(format!("thread {id}: the orchestrator section is not owed again: {e}"));
            }
        }
    }

    /// `worktrees::catch_up` for each checkout of new thread [record], off
    /// the reply; the thread is announced when one moved.
    fn catch_up_later(self: &Arc<Self>, dir: String, record: Value) {
        let root = PathBuf::from(&self.config.data_root);
        let id = record.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let folders: Vec<String> = record
            .get("worktrees")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|w| w.get("folder").and_then(Value::as_str).map(str::to_string))
            .collect();
        let eng = self.clone();
        tokio::spawn(async move {
            let (ws_dir, thread) = (dir.clone(), id.clone());
            let moved = tokio::task::spawn_blocking(move || {
                let Ok(ws) = threads::known_workspace(&root, &ws_dir) else { return false };
                folders.iter().fold(false, |moved, f| worktrees::catch_up(&ws, &thread, f).is_some() || moved)
            })
            .await
            .unwrap_or(false);
            if moved {
                let st = eng.state.locked();
                eng.announce_thread(&st, &dir, &id);
            }
        });
    }

    /// deleteThread: the record goes first, so nothing starts the thread
    /// again; then its sessions end, and only then its files, which a live
    /// CLI can hold open.
    async fn delete_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let field = |name: &str| m.get(name).and_then(Value::as_str).map(str::to_string);
        let dir = field("workspaceDir").unwrap_or_default();
        let thread_id = field("threadId").unwrap_or_default();
        let destroy = m.get("destroyHistory").and_then(Value::as_bool).unwrap_or(false);
        let closed = self.close_thread_now(&dir, &thread_id, destroy).await;
        let st = self.state.locked();
        match closed {
            Ok(()) => self.reply(&st, cid, ok(&rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// Closes thread [thread_id] of [dir] with its sub-threads, as
    /// deleteThread does, for the operator's ask or the engine's own
    /// (a finished sub-thread, sublife1).
    pub(super) async fn close_thread_now(self: &Arc<Self>, dir: &str, thread_id: &str, destroy: bool) -> Result<(), (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let (dir, thread_id) = (dir.to_string(), thread_id.to_string());
        let (ws_dir, id) = (dir.clone(), thread_id.clone());
        let removed = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &ws_dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let records = threads::read_threads(&ws).unwrap_or_default();
            let removed = threads::remove_thread(&ws, &id)?;
            // The closed threads' checkpoint refs and logs go.
            let folders = crate::workspaces::folders(&root, &ws);
            for gone in &removed {
                let record = records.iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(gone.id.as_str()));
                let dirs = record.map(|r| crate::thread_checkpoints::prune_dirs(r, &folders)).unwrap_or_default();
                crate::thread_checkpoints::prune(&ws, &gone.id, &dirs);
                let _ = crate::side_chats::remove(&ws, &gone.id, None);
            }
            // A thread with no project works outside its own folder; that folder is its work, so only deleting it takes it.
            let scratches: Vec<PathBuf> = removed.iter().filter_map(|gone| crate::threads_home::scratch_of(&ws, &gone.id)).collect();
            Ok((ws, removed, scratches))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let (removed, scratches) = match removed {
            Ok((ws, removed, scratches)) => {
                // Its runs, and its sub-threads', go with it (runlife1).
                let ids: Vec<String> = removed.iter().map(|gone| gone.id.clone()).collect();
                self.end_thread_runs(&ws, &ids).await;
                (removed, scratches)
            }
            Err(refused) => return Err(refused),
        };
        let fold = threads::case_insensitive();
        let sids: Vec<String> = {
            let st = self.state.locked();
            st.by_key
                .iter()
                .filter(|(key, _)| {
                    removed.iter().any(|gone| {
                        key.pane_id.starts_with(&format!("chat:{}:", gone.id))
                            || gone.own_dir.as_ref().is_some_and(|own| {
                                let own = own.to_string_lossy();
                                key.workspace_dir == SessionKey::normalize_workspace_dir(&own, fold)
                            })
                    })
                })
                .map(|(_, sid)| sid.clone())
                .collect()
        };
        for sid in &sids {
            self.terminate(sid).await;
        }
        let _ = tokio::task::spawn_blocking(move || {
            for own in removed.iter().filter_map(|gone| gone.own_dir.as_ref()) {
                let _ = std::fs::remove_dir_all(if destroy { own.clone() } else { own.join("scratch") });
            }
            if destroy {
                for scratch in &scratches {
                    let _ = std::fs::remove_dir_all(scratch);
                }
            }
        })
        .await;
        let mut st = self.state.locked();
        for sid in &sids {
            if st.sessions.get(sid).is_some_and(|s| !s.running()) {
                self.forget(&mut st, sid);
            }
        }
        self.announce_thread(&st, &dir, &thread_id);
        Ok(())
    }

    /// previewThreadRemoval (subrm1): what deleteThread would close with
    /// the thread, read off the async threads, as each worktree is asked git.
    async fn preview_thread_removal(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, thread_id) = (field("workspaceDir"), field("threadId"));
        let previewed = tokio::task::spawn_blocking(move || {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            crate::thread_removal::preview(&ws, &dir, &thread_id)
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_THREADS_UNREADABLE, e.to_string())));
        let st = self.state.locked();
        let reply = match previewed {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// gitRead or threadGit, off the async threads: a git read can walk a
    /// whole work tree.
    async fn git(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, thread_id, workspace, folder, teammate) =
            (field("dir"), field("threadId"), field("workspaceDir"), field("folder"), field("teammateId"));
        let args: Option<Vec<String>> =
            m.get("args").and_then(Value::as_array).and_then(|a| a.iter().map(|v| v.as_str().map(str::to_string)).collect());
        let thread_git = kind == "threadGit";
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, (&'static str, String)> {
            if thread_git {
                let ws = threads::known_workspace(&root, &workspace).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
                let reads =
                    git::Reads { native: crate::settings::native_git_probes(&root), local_base: crate::workspace_settings::diff_base_local(&ws) };
                if !teammate.is_empty() {
                    let record = team::deck_record(&root, &ws, &teammate).map_err(|e| (ERROR_UNKNOWN_TEAMMATE, e))?;
                    return Ok(json!({
                        "type": "threadGit",
                        "threadId": "",
                        "teammateId": teammate,
                        "checkouts": git::thread_checkouts(&record, reads),
                    }));
                }
                if !folder.is_empty() {
                    let record = threads::folder_record(&root, &ws, &folder).map_err(|e| (ERROR_BAD_REQUEST, e))?;
                    let spelled = record["folders"][0].clone();
                    return Ok(json!({
                        "type": "threadGit",
                        "threadId": "",
                        "folder": spelled,
                        "checkouts": git::thread_checkouts(&record, reads),
                    }));
                }
                let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
                let record = records
                    .iter()
                    .find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                    .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {thread_id}")))?;
                return Ok(json!({
                    "type": "threadGit",
                    "threadId": thread_id,
                    "checkouts": git::thread_checkouts(record, reads),
                }));
            }
            let args = args.ok_or((ERROR_BAD_REQUEST, "args must be a list of strings".to_string()))?;
            if !Path::new(&dir).is_dir() {
                return Err((ERROR_BAD_REQUEST, format!("no directory {dir}")));
            }
            let native = crate::settings::native_git_probes(&root);
            let out = git::read_with(&dir, &args, native).map_err(|e| (ERROR_NOT_A_GIT_READ, e))?;
            Ok(json!({
                "type": "gitOutput",
                "exitCode": out.exit_code,
                "stdout": base64::engine::general_purpose::STANDARD.encode(&out.stdout),
                "stderr": out.stderr,
                "inProcess": out.in_process,
            }))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `gitWrite` (gitw1), off the runtime: a fetch or a push can take seconds.
    /// Also `shipPlan` and `ship` (ship1) and `syncRemote` (sync1), which take
    /// the same checkouts.
    async fn git_write(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let (op, kind) = (m.clone(), kind.to_string());
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            let dir = op.get("dir").and_then(Value::as_str).unwrap_or_default();
            let top = crate::git_write::checkout(&root, dir)?;
            let at = top.to_string_lossy();
            Ok(match kind.as_str() {
                "shipPlan" => {
                    let flag = |key: &str| op.get(key).and_then(Value::as_bool);
                    let commit = flag("staged").map(|staged| crate::ship::CommitFacts { staged, has_message: flag("hasMessage").unwrap_or(false) });
                    let target = op.get("target").and_then(Value::as_str);
                    // `local`: git only, never the host CLI (an older client leaves it out and gets both).
                    let host = !flag("local").unwrap_or(false);
                    let mut out = crate::ship::plan(&at, target, commit, host);
                    out.insert("type".into(), json!("shipPlan"));
                    Value::Object(out)
                }
                "ship" => {
                    let done = crate::ship::act(&at, &op)?;
                    let mut out = json!({"type": "shipped", "ok": done.ok, "message": done.message});
                    let opened = op.get("action").and_then(Value::as_str) == Some("openPr");
                    if let (true, true, Some(url)) = (done.ok, opened, done.url.as_deref()) {
                        let dir = op.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
                        if let Ok(workspace) = threads::known_workspace(&root, dir) {
                            // The desktop client runs no panes, so the operator opened it.
                            let head = crate::link_thread_writes::git(&at, &["symbolic-ref", "--quiet", "--short", "HEAD"]);
                            let branch = head.ok().then(|| head.out().trim().to_string());
                            crate::event_log::record_merge_request(&root, &workspace, "operator", url, branch.as_deref());
                        }
                    }
                    if let Some(url) = done.url {
                        out["url"] = json!(url);
                    }
                    out
                }
                // sync2: fetchOnly fetches and reports, moving nothing ("Keep repos up to date" off).
                "syncRemote" if op.get("fetchOnly").and_then(Value::as_bool) == Some(true) => crate::remote_sync::fetch_only(&top),
                "syncRemote" => crate::remote_sync::sync(&top),
                // settle1: ok only when the branch now sits on its upstream; rebasable when a settle
                // left it because it has work of its own, the one case a rebase can help.
                _ if matches!(op.get("op").and_then(Value::as_str), Some("settleDiverged" | "rebaseOnUpstream")) => {
                    let settling = op.get("op").and_then(Value::as_str) == Some("settleDiverged");
                    let done = if settling { crate::remote_sync::settle(&top) } else { crate::remote_sync::rebase(&top) };
                    json!({"type": "gitWritten", "ok": done.ok && done.settled, "message": done.message, "rebasable": done.rebasable})
                }
                _ => {
                    let done = crate::git_write::write(&top, &op)?;
                    json!({"type": "gitWritten", "ok": done.ok, "message": done.message})
                }
            })
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err(why) => coded_error(&rid, ERROR_GIT_REFUSED, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `commitDetail` and `commitFileDiff` (cdetail1) and `mergeState`
    /// (conflict1), off the runtime, in a checkout gitWrite would take.
    async fn git_detail(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let (op, kind) = (m.clone(), kind.to_string());
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, String> {
            let text = |key: &str| op.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            let top = crate::git_write::checkout(&root, &text("dir"))?;
            match kind.as_str() {
                "commitDetail" => crate::commit_detail::detail(&top, &text("hash")),
                "commitFileDiff" => {
                    let old = text("oldPath");
                    crate::commit_detail::file_diff(&top, &text("hash"), &text("path"), Some(old.as_str()).filter(|o| !o.is_empty()))
                }
                _ => Ok(crate::git_conflict::state(&top)),
            }
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err(why) => coded_error(&rid, ERROR_GIT_REFUSED, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `conflictsToAgent` (conflict1): what is stopped on conflicts in dir,
    /// as the next turn of the thread's agent; the text comes back when no
    /// agent took it, for the operator to copy.
    async fn conflicts_to_agent(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = async {
            let root = PathBuf::from(&self.config.data_root);
            let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
            let workspace = threads::known_workspace(&root, &field("workspaceDir")).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let dir = field("dir");
            let instruction = tokio::task::spawn_blocking(move || -> Result<String, String> {
                let top = crate::git_write::checkout(&root, &dir)?;
                let repo = top.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                crate::git_conflict::agent_instruction(&top, &repo).ok_or_else(|| "Nothing is stopped on conflicts here.".to_string())
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()))
            .map_err(|e| (ERROR_GIT_REFUSED, e))?;
            let target = self.chat_target(m).await.ok();
            let live = target.as_ref().and_then(|t| self.live_chat(t));
            let busy = live.as_ref().is_some_and(|sid| self.turn_open(sid));
            let mut handed_off = false;
            if let (false, Some(target), Some(sid)) = (busy, &target, &live) {
                handed_off = self.relay_turn(&workspace, target, sid, &format!("[board] {instruction}")).await.is_ok();
            }
            let mut body = json!({"type": "conflictsHandedOff", "handedOff": handed_off, "busy": busy});
            if !handed_off {
                body["text"] = json!(instruction);
            }
            Ok::<Value, (&'static str, String)>(body)
        }
        .await;
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// `worktrees` and `deleteWorktree` (wtm1), and `archiveWorktree`,
    /// `restoreWorktree` and `forgetArchivedWorktree` (wtm5), off the
    /// runtime: each row is several git reads. `clearBuildOutput` is
    /// `worktree_clean.rs`'s.
    async fn worktree_manager(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (workspace, repo, path) = (field("workspaceDir"), field("repo"), field("path"));
        let kind = kind.to_string();
        let cached = kind == "worktrees" && m.get("cached") == Some(&Value::Bool(true));
        // The cached answer runs no git and needs nothing in use; nor do the archive's records.
        let needs_use = !cached && !matches!(kind.as_str(), "restoreWorktree" | "forgetArchivedWorktree");
        let in_use = if needs_use { self.worktrees_in_use(&root, &workspace) } else { worktrees::InUse::default() };
        let answer = tokio::task::spawn_blocking(move || match kind.as_str() {
            "deleteWorktree" => worktrees::delete_worktree(&root, &workspace, &repo, &path, &in_use).map(|()| None),
            "archiveWorktree" => crate::worktree_archive::archive(&root, &workspace, &repo, &path, &in_use).map(Some),
            "restoreWorktree" => crate::worktree_archive::restore(&root, &workspace, &repo, &path).map(Some),
            "forgetArchivedWorktree" => crate::worktree_archive::forget(&root, &workspace, &repo, &path).map(|()| None),
            _ if cached => worktrees::cached_worktrees(&root, &workspace).map(Some),
            _ => worktrees::list_worktrees(&root, &workspace, &in_use).map(Some),
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(Some(body)) => with_id(msg(body), &rid),
            Ok(None) => ok(&rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `worktreeCleanup` (wtm6), off the runtime: a preview or run reads
    /// every worktree, and a run deletes.
    async fn worktree_cleanup(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let workspace = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let op = m.get("op").and_then(Value::as_str).unwrap_or("read").to_string();
        let rules = m.get("rules").cloned();
        let in_use = if matches!(op.as_str(), "preview" | "run") { self.worktrees_in_use(&root, &workspace) } else { worktrees::InUse::default() };
        let answer = tokio::task::spawn_blocking(move || crate::worktree_cleanup::request(&root, &workspace, &op, rules.as_ref(), &in_use))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// Runs each space's worktree cleanup rules (wtm6) every hour, the
    /// first a few minutes after start so a launch is not slowed. A space
    /// with every rule off costs one small file read.
    fn run_worktree_cleanup(self: &Arc<Self>) {
        const FIRST: Duration = Duration::from_secs(5 * 60);
        const EVERY: Duration = Duration::from_secs(60 * 60);
        let eng = self.clone();
        tokio::spawn(async move {
            let mut done = eng.done.subscribe();
            let mut wait = FIRST;
            while !*done.borrow() {
                tokio::select! {
                    _ = tokio::time::sleep(wait) => {}
                    _ = done.changed() => continue,
                }
                wait = EVERY;
                let root = PathBuf::from(&eng.config.data_root);
                let spaces = {
                    let root = root.clone();
                    tokio::task::spawn_blocking(move || crate::worktree_cleanup::spaces_with_rules(&root)).await.unwrap_or_default()
                };
                for ws in spaces {
                    let dir = ws.to_string_lossy().into_owned();
                    let in_use = eng.worktrees_in_use(&root, &dir);
                    let root = root.clone();
                    let ran = tokio::task::spawn_blocking(move || crate::worktree_cleanup::run_rules(&root, &ws, &in_use, "scheduled")).await;
                    if let Ok(Err((_, why))) = ran {
                        log(format!("worktree cleanup in {dir}: {why}"));
                    }
                }
            }
        });
    }

    /// `worktreeUsage` (wtm3), off the runtime: a new measure walks every worktree.
    async fn worktree_usage(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let workspace = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let fresh = m.get("fresh") == Some(&Value::Bool(true));
        let answer = tokio::task::spawn_blocking(move || crate::worktree_usage::usage(&root, &workspace, fresh))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// What holds a worktree of [workspace] now: the running sessions' folders,
    /// and the threads whose chat runs, a running sub-thread counting for its
    /// parent too, each session named as the Worktrees dialog shows it. The
    /// thread records and the runs are read before the state lock is taken.
    pub(super) fn worktrees_in_use(&self, root: &Path, workspace: &str) -> worktrees::InUse {
        struct Chat {
            id: String,
            parent: Option<String>,
            title: String,
        }
        let chats: HashMap<SessionKey, Chat> = threads::known_workspace(root, workspace)
            .ok()
            .and_then(|ws| threads::read_threads(&ws).ok().map(|records| (ws, records)))
            .map(|(ws, records)| {
                records
                    .iter()
                    .filter_map(|r| {
                        let id = r.get("id").and_then(Value::as_str)?;
                        let parent = r.get("parentId").and_then(Value::as_str).map(str::to_string);
                        let title = r.get("title").and_then(Value::as_str).unwrap_or_default().to_string();
                        Some((threads::resolve_chat(&ws, id).ok()?.session_key(), Chat { id: id.to_string(), parent, title }))
                    })
                    .collect()
            })
            .unwrap_or_default();
        // Never under the state's lock: `start_run` takes the two the other way.
        let runs: HashMap<String, (String, String)> =
            self.cli_runs.locked().iter().map(|r| (r.sid.clone(), (r.name.clone(), r.origin.thread_id.clone()))).collect();
        let st = self.state.locked();
        let mut use_now = worktrees::InUse::default();
        for s in st.sessions.values().filter(|s| s.running()) {
            if !s.cwd.is_empty() {
                use_now.cwds.push(s.cwd.clone());
            }
            let chat = chats.get(&s.key).filter(|_| st.by_key.get(&s.key) == Some(&s.id));
            let (kind, title, thread_id, holds) = if let Some(c) = chat {
                use_now.threads.push(c.id.clone());
                use_now.threads.extend(c.parent.clone());
                ("agent", c.title.clone(), Some(c.id.clone()), [Some(c.id.clone()), c.parent.clone()].into_iter().flatten().collect())
            } else if s.cwd.is_empty() {
                continue;
            } else if s.chat.is_some() {
                ("agent", s.label.clone(), s.chat.as_ref().filter(|_| s.teammate_id.is_none()).map(|c| c.thread_id.clone()), Vec::new())
            } else if let Some((name, thread)) = runs.get(&s.id) {
                ("run", name.clone(), Some(thread.clone()).filter(|t| !t.is_empty()), Vec::new())
            } else if matches!(s.body, Body::Pty(_)) {
                ("terminal", s.label.clone(), None, Vec::new())
            } else {
                ("run", s.label.clone(), None, Vec::new())
            };
            use_now.running.push(worktrees::Running { kind, title, session_id: s.id.clone(), thread_id, cwd: s.cwd.clone(), holds });
        }
        drop(st);
        // git names worktrees by their real path; a session's folder may be
        // spelled through a symlink (macOS's /var is /private/var).
        for cwd in use_now.cwds.iter_mut().chain(use_now.running.iter_mut().map(|r| &mut r.cwd).filter(|c| !c.is_empty())) {
            *cwd = worktrees::real_folder(cwd);
        }
        use_now
    }

    /// `moveWorktrees` (wtm2), off the runtime: a move across drives copies
    /// the whole checkout.
    async fn move_worktrees(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let workspace = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        // Each thread's chat key, read before the lock is taken.
        let chats: Vec<(String, SessionKey)> = threads::known_workspace(&root, &workspace)
            .ok()
            .and_then(|ws| threads::read_threads(&ws).ok().map(|records| (ws, records)))
            .map(|(ws, records)| {
                records
                    .iter()
                    .filter_map(|r| r.get("id").and_then(Value::as_str))
                    .filter_map(|id| Some((id.to_string(), threads::resolve_chat(&ws, id).ok()?.session_key())))
                    .collect()
            })
            .unwrap_or_default();
        let (running, live) = {
            let st = self.state.locked();
            let running: Vec<String> = chats
                .into_iter()
                .filter(|(_, key)| st.by_key.get(key).and_then(|sid| st.sessions.get(sid)).is_some_and(Session::running))
                .map(|(id, _)| id)
                .collect();
            let live: Vec<crate::worktree_move::Live> = st
                .sessions
                .values()
                .filter(|s| s.running() && !s.cwd.is_empty())
                .map(|s| crate::worktree_move::Live { cwd: s.cwd.clone(), label: s.label.clone(), terminal: matches!(s.body, Body::Pty(_)) })
                .collect();
            (running, live)
        };
        let answer = tokio::task::spawn_blocking(move || crate::worktree_move::move_all(&root, &workspace, &running, &live))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `addRepoToThread` (wt1), off the runtime: a worktree add and a fetch
    /// can take seconds.
    async fn add_repo(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (workspace, thread_id, folder) = (field("workspaceDir"), field("threadId"), field("folder"));
        let prefix = m.get("branchPrefix").and_then(Value::as_str).map(str::to_string);
        let branch = m.get("branch").and_then(Value::as_str).map(str::to_string);
        // A folder the operator picked from anywhere on this machine (anyf1).
        let anywhere = m.get("anywhere").and_then(Value::as_bool).unwrap_or(false);
        let initialise = m.get("initialise").and_then(Value::as_bool).unwrap_or(false);
        // No chat of the thread launches while the repo goes on; one launched
        // before was briefed without it, and is relaunched once it is on.
        let hold = self.setups.hold(&thread_id);
        let (ws, data, id) = (workspace.clone(), root.clone(), thread_id.clone());
        let answer = tokio::task::spawn_blocking(move || {
            if anywhere {
                worktrees::add_picked_folder_to_thread(&root, &ws, &id, &folder, initialise, prefix.as_deref(), branch.as_deref())
            } else {
                worktrees::add_repo_to_thread_under(&root, &ws, &id, &folder, prefix.as_deref(), branch.as_deref())
            }
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        self.setups.launches_done(&thread_id, Self::SETUP_WAIT).await;
        let target = self.chat_target(m).await.ok();
        let known = threads::known_workspace(&data, &workspace).ok();
        let live = target.as_ref().zip(known.as_ref()).and_then(|(t, k)| self.chat_to_tell(k, t));
        drop(hold);
        if let (Ok(body), Some(target), Some(sid), Some(known)) = (&answer, target, live, known) {
            if body["status"].as_str() != Some("existing") {
                let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
                let folder = text(&body["folder"]);
                let leaf = Path::new(&folder).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let place = match (text(&body["worktree"]["path"]), text(&body["worktree"]["branch"])) {
                    (path, _) if path.is_empty() => folder.clone(),
                    (path, branch) => format!("{path} on branch {branch}"),
                };
                let line = format!("The operator put {leaf} on this thread at {place}; your briefing now lists it.");
                self.tell_of_repo_change(&workspace, &known, &target, sid, line);
            }
        }
        self.repo_reply(cid, rid, answer);
    }

    /// The reply to a repo change, announced to `watchThreads` first.
    fn repo_reply(&self, cid: u64, rid: Option<Value>, answer: Result<Value, threads::WriteError>) {
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => {
                let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
                let (dir, id) = (text(&body["workspaceDir"]), text(&body["thread"]["id"]));
                self.announce_thread(&st, &dir, &id);
                with_id(msg(body), &rid)
            }
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    async fn remove_repo(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (workspace, thread_id, folder) = (field("workspaceDir"), field("threadId"), field("folder"));
        let delete = m.get("deleteWorktree") == Some(&Value::Bool(true));
        let live: Vec<String> = {
            let st = self.state.locked();
            st.sessions.values().filter(|s| s.running() && !s.cwd.is_empty()).map(|s| s.cwd.clone()).collect()
        };
        // As an add: a chat briefed with the repo is relaunched without it,
        // once its turn ends; a turn running is never cut short.
        let hold = self.setups.hold(&thread_id);
        let (data, ws, id, off) = (root.clone(), workspace.clone(), thread_id.clone(), folder.clone());
        let answer = tokio::task::spawn_blocking(move || worktrees::remove_repo_from_thread(&root, &ws, &id, &off, delete, &live))
            .await
            .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        self.setups.launches_done(&thread_id, Self::SETUP_WAIT).await;
        let target = self.chat_target(m).await.ok();
        let known = threads::known_workspace(&data, &workspace).ok();
        let chat = target.as_ref().zip(known.as_ref()).and_then(|(t, k)| self.chat_to_tell(k, t));
        drop(hold);
        if let (Ok(_), Some(target), Some(sid), Some(known)) = (&answer, target, chat, known) {
            let leaf = Path::new(&folder).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(folder.clone());
            let line = format!("The operator took {leaf} off this thread; your briefing no longer lists it.");
            self.tell_of_repo_change(&workspace, &known, &target, sid, line);
        }
        self.repo_reply(cid, rid, answer);
    }

    /// Into a live Claude chat's stdin, only
    /// while no app window is attached (the app owns the chat then). The turn
    /// goes into the transcript first, so the question shows above the answer.
    async fn send_to_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let text = m.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if text.is_empty() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "nothing to send".into());
        }
        let target = match self.chat_target(m).await {
            Ok(t) => t,
            Err((code, e)) => return refuse(self, code, e),
        };
        if !target.takes_stdin_turns() {
            let why = format!("a {} chat takes turns only from the app", target.provider);
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        let workspace = PathBuf::from(m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default());
        let key = target.session_key();
        let live = {
            let st = self.state.locked();
            st.by_key.get(&key).filter(|sid| st.sessions.get(*sid).is_some_and(|s| s.running() && matches!(s.body, Body::Pipe(_)))).cloned()
        };
        let Some(sid) = live else {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "the thread's chat is not running".into());
        };
        let line = if m.get("via").and_then(Value::as_str) == Some("phone") {
            format!("{} {text}", crate::link_chat::PHONE_MESSAGE_PREFIX)
        } else {
            format!("{} {text}", threads::CLIENT_MESSAGE_PREFIX)
        };
        let record = threads::relay_turn_line(&target.provider, &line, &threads::dart_utc_now());
        // As any turn: its start checkpointed, or held behind the one running.
        if let Err(why) = self.queue_or_deliver(&workspace, &target, &sid, &record, &line).await {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        let st = self.state.locked();
        self.reply(&st, cid, ok(&rid));
    }

    // A thread's chat run by the engine (run1).

    /// The live chat a repo change relaunches once its turn ends, so its
    /// launch carries the thread's repos as they are now: a long-lived one,
    /// Claude's on stdin or Codex's app-server. A chat that is a process per
    /// turn (Grok, Antigravity) launches each turn with them already.
    fn chat_briefed_at_launch(&self, target: &ChatTarget) -> Option<String> {
        self.live_chat(target).filter(|_| !crate::providers::per_turn(&target.provider))
    }

    /// The chat an operator's repo change is told to: Some(Some(sid)) for a
    /// live one started again with it (`chat_briefed_at_launch`), Some(None)
    /// for a process-per-turn one with a conversation to resume, which is
    /// briefed only as that conversation began; None when no chat has heard
    /// of the thread's repos yet, whose first launch is briefed with them.
    fn chat_to_tell(&self, workspace: &Path, target: &ChatTarget) -> Option<Option<String>> {
        if crate::providers::per_turn(&target.provider) {
            return thread_chat::stored_session(workspace, target).map(|_| None);
        }
        self.chat_briefed_at_launch(target).map(Some)
    }

    /// Tells [target]'s chat of a repo change with [line]: a live chat is
    /// started again behind it (`relaunch_with_repo`); a process-per-turn
    /// chat takes it as a turn of its own, which nothing ends, ahead of
    /// every send held for the change.
    fn tell_of_repo_change(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, sid: Option<String>, line: String) {
        if let Some(sid) = sid {
            return self.relaunch_with_repo(given, workspace, target, sid, line);
        }
        let record = threads::relay_turn_line(&target.provider, &line, &threads::dart_utc_now());
        let relay = WakeSend { client_id: None, accepted: Instant::now(), turn: WakeTurn::Thread { record, text: line, now: false } };
        // Not busy: a turn running has the relay queued behind it, as any send to it is.
        let began = self.wakes.relaunch(&target.session_key(), relay, false);
        if began == crate::wake::Relaunch::Joined {
            return;
        }
        let (eng, given, workspace, target) = (self.clone(), given.to_string(), workspace.to_path_buf(), target.clone());
        tokio::spawn(async move {
            let key = target.session_key();
            // Held ahead of the sends reserved for this change, or behind a wake in flight.
            while began == crate::wake::Relaunch::Held && !eng.wakes.promote(&key, false) {
                tokio::time::sleep(PANE_POLL).await;
            }
            eng.clone().wake(given, workspace, target.clone(), None, false).await;
            let st = eng.state.locked();
            eng.announce_chat(&st, &target.thread_id);
        });
    }

    /// The running pipe session of [target]'s chat.
    fn live_chat(&self, target: &ChatTarget) -> Option<String> {
        let st = self.state.locked();
        let sid = st.by_key.get(&target.session_key())?;
        let session = st.sessions.get(sid)?;
        if session.lost_conversation() {
            // Ended off the loop; the next turn launches a new conversation.
            if session.running() {
                let pid = session.pid;
                tokio::spawn(async move { kill_tree_off_loop(pid, true).await });
            }
            return None;
        }
        let live = session.running() && matches!(session.body, Body::Pipe(_));
        live.then(|| sid.clone())
    }

    /// Starts [target]'s chat as a pipe session under the chat's own key, so
    /// the app, the phone link and `readThreadChat` all find it where they
    /// look, with its output recorded into the transcript.
    ///
    /// A start takes a while (repos set up, the chat wired) after its target
    /// was read, and the thread can move to another provider meanwhile. The
    /// move ends the chats it finds under the thread's keys; one registered
    /// after that is caught here, as the record is read again only once the
    /// session is under its key, and is ended rather than run the operator's
    /// work on an agent the thread is not on.
    async fn start_chat(self: &Arc<Self>, workspace: &Path, target: &ChatTarget) -> Result<String, String> {
        let sid = self.launch_chat(workspace, target).await?;
        self.stop_if_moved(workspace, target, sid).await
    }

    /// [sid], [target]'s chat just put under its key, kept only while the
    /// thread's record is still on [target]'s provider. Otherwise it is
    /// stopped and forgotten, so no send, wake or relaunch ever finds it.
    async fn stop_if_moved(&self, workspace: &Path, target: &ChatTarget, sid: String) -> Result<String, String> {
        let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
        let now_on = tokio::task::spawn_blocking(move || threads::resolve_chat(&ws, &id).ok().map(|t| t.provider)).await.ok().flatten();
        let Some(on) = now_on.filter(|on| *on != target.provider) else { return Ok(sid) };
        if let Some(recorder) = self.state.locked().sessions.get(&sid).and_then(|s| s.recorder.as_ref()) {
            recorder.stopped();
        }
        self.terminate(&sid).await;
        {
            let mut st = self.state.locked();
            self.forget(&mut st, &sid);
        }
        let said = format!("thread {}: its {} chat was stopped as it started, the thread being on {on} now", target.thread_id, target.provider);
        crate::chat_mcp::diagnose_as(Path::new(&self.config.data_root), "chat", &said);
        log(said);
        Err(format!("the thread moved to {on} while its {} chat was starting", target.provider))
    }

    async fn launch_chat(self: &Arc<Self>, workspace: &Path, target: &ChatTarget) -> Result<String, String> {
        // A thread still having its repos put on it is briefed once they are on;
        // the launch is marked till it ends, so a repo added meanwhile waits to see it up.
        let (_launch, settled) = self.setups.launch(&target.thread_id, Self::SETUP_WAIT).await;
        if !settled {
            log(format!(
                "thread {}: its repos were still being set up after {}s; its chat starts anyway",
                target.thread_id,
                Self::SETUP_WAIT.as_secs()
            ));
        }
        // A CLI part way through its update is not started from half-written files.
        if let Some(updater) = self.cli_updater.get() {
            let deadline = tokio::time::Instant::now() + Self::CLI_UPDATE_WAIT;
            while updater.replacing(&target.provider) && tokio::time::Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
        let (ws, t) = (workspace.to_path_buf(), target.clone());
        let root = PathBuf::from(&self.config.data_root);
        let wired = self.wire_chat(workspace, target).await;
        if target.provider == "codex" {
            let data_root = root.clone();
            let (launch, resume, ask) = tokio::task::spawn_blocking(move || {
                let launch = thread_chat::codex_launch(&data_root, &ws, &t, &wired)?;
                let resume = thread_chat::stored_session(&ws, &t);
                let ask = thread_chat::asks_before_tools(&ws, &t.thread_id);
                Ok::<_, String>((launch, resume, ask))
            })
            .await
            .map_err(|e| e.to_string())??;
            let cwd = launch.cwd.clone();
            let kept = thread_chat::Conversation::Thread;
            let sid = self.start_launched(workspace, target, launch, kept)?;
            let mut st = self.state.locked();
            if let Some(session) = st.sessions.get_mut(&sid).filter(|s| s.codex.is_none()) {
                let (driver, hello) = crate::codex_chat::Driver::start(cwd, resume, ask);
                session.codex = Some(driver);
                if let Some(input) = &session.input {
                    let _ = input.send(hello.into_bytes());
                }
            }
            return Ok(sid);
        }
        let launch = tokio::task::spawn_blocking(move || {
            let prefs = crate::settings::claude_prefs(&root);
            thread_chat::launch(&root, &ws, &t, &prefs, &wired)
        })
        .await
        .map_err(|e| e.to_string())??;
        self.start_launched(workspace, target, launch, thread_chat::Conversation::Thread)
    }

    /// How long a chat's start waits on the shared MCP host before it takes
    /// a relay of its own.
    const HOST_BUDGET: Duration = Duration::from_secs(3);

    /// How long a chat's start waits on its thread's repos being set up (a
    /// fetch and a dependency install on a slow network, a repo's setup
    /// commands) before it starts anyway, so a stuck git hangs nothing.
    const SETUP_WAIT: Duration = Duration::from_secs(900);
    /// How long a chat's start waits on its CLI's update to finish before it
    /// starts anyway; an update is cut off at ten minutes.
    const CLI_UPDATE_WAIT: Duration = Duration::from_secs(10 * 60);

    /// CommandSlateMCP and the briefing for a thread's chat about to start.
    /// Either may be missing: a chat without them still answers.
    async fn wire_chat(self: &Arc<Self>, workspace: &Path, target: &ChatTarget) -> thread_chat::Wired {
        let root = PathBuf::from(&self.config.data_root);
        let (ws, t, data) = (workspace.to_path_buf(), target.clone(), root.clone());
        let read = tokio::task::spawn_blocking(move || {
            thread_chat::write_board_state(&ws, &t);
            let brief = thread_chat::brief(&data, &ws, &t).ok();
            let own = thread_chat::own_servers(&data, &ws, &t);
            // A launch that answers, checked once: a server that dies at
            // start leaves the CLI with no tools and says so nowhere.
            let located = crate::chat_mcp::working(&data).inspect_err(|why| crate::chat_mcp::unavailable(&data, &t, why)).ok().and_then(|launch| {
                let environment = crate::chat_mcp::environment(&data, &ws, &t);
                let cwd = thread_chat::working_directory(&ws, &t).ok()?;
                Some((launch, environment, cwd))
            });
            (brief, own, located)
        });
        let Ok((brief, own, located)) = read.await else {
            return thread_chat::Wired::default();
        };
        let Some((launch, environment, cwd)) = located else {
            return thread_chat::Wired { server: None, brief, own, relay: None, owed: Default::default() };
        };
        let relay = Some(launch.clone());
        let version = crate::chat_mcp::build_version(&self.version(), &launch);
        let host = self.mcp_host.get_or_init(|| McpHost::new(self.config.data_root.clone())).clone();
        // Spawned, so a slow start carries on for the next chat.
        let asked = {
            let (version, launch) = (version.clone(), launch.clone());
            tokio::spawn(async move { host.ensure(&version, launch.command, launch.args, HashMap::new()).await })
        };
        let endpoint = tokio::time::timeout(Self::HOST_BUDGET, asked).await.ok().and_then(Result::ok).flatten();
        let server = match endpoint {
            Some(endpoint) => {
                let (t, env) = (target.clone(), environment.clone());
                let token =
                    tokio::task::spawn_blocking(move || crate::chat_mcp::register(&root, &t, &env, &cwd, &version)).await.ok().and_then(Result::ok);
                match token {
                    Some(token) => crate::chat_mcp::Server::Host { port: endpoint.port, token },
                    None => crate::chat_mcp::Server::Relay { launch, environment },
                }
            }
            None => crate::chat_mcp::Server::Relay { launch, environment },
        };
        thread_chat::Wired { server: Some(server), brief, own, relay, owed: Default::default() }
    }

    /// Every repo on [target]'s thread checkpointed
    /// before the turn kept as [record] goes in, keyed by the operator
    /// message's id. The engine runs this chat, so the log is its to write,
    /// whichever window is attached: an app window checkpoints only the
    /// turns it sends itself. A teammate's chat is never here, and a slow
    /// git is waited on no longer than the app waits.
    async fn checkpoint_turn_start(&self, workspace: &Path, target: &ChatTarget, record: &str) {
        const BUDGET: Duration = Duration::from_secs(15);
        let root = PathBuf::from(&self.config.data_root);
        let (ws, id, turn) = (workspace.to_path_buf(), target.thread_id.clone(), crate::thread_checkpoints::turn_id_of(record));
        let taken = tokio::task::spawn_blocking(move || {
            let dirs = crate::thread_checkpoints::thread_repo_dirs(&root, &ws, &id)?;
            crate::thread_checkpoints::turn_started(&ws, &id, &turn, dirs);
            Some(())
        });
        if tokio::time::timeout(BUDGET, taken).await.is_err() {
            log(format!("the turn-start checkpoint of {} took over {}s", target.thread_id, BUDGET.as_secs()));
        }
    }

    /// A Grok or Antigravity turn is a process of its own: it is started on
    /// the operator's words and ends with the turn. Grok's stdin is closed;
    /// Antigravity's carries its ACP driver's requests.
    async fn start_grok_turn(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, record: &str, text: &str) -> Result<String, String> {
        if self.live_chat(target).is_some() {
            return Err("the agent is still on a turn".into());
        }
        let mut wired = self.grok_wiring(workspace, target).await;
        // Owed once by a thread the operator made a coordinator (setCoordinator)
        // or changed the shipping setting of (setThreadShip) mid-thread.
        let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
        wired.owed = tokio::task::spawn_blocking(move || thread_chat::owed(&ws, &id)).await.unwrap_or_default();
        if crate::providers::acp(&target.provider) {
            return self.start_antigravity_turn(workspace, target, record, text, wired).await;
        }
        let (ws, t, words) = (workspace.to_path_buf(), target.clone(), text.to_string());
        let root = PathBuf::from(&self.config.data_root);
        let turn = tokio::task::spawn_blocking(move || thread_chat::grok_turn(&root, &ws, &t, &words, &wired)).await.map_err(|e| e.to_string())??;
        self.checkpoint_turn_start(workspace, target, record).await;
        let kept = thread_chat::Conversation::Thread;
        let sid = match self.start_launched(workspace, target, turn.launch, kept) {
            Ok(sid) => sid,
            Err(why) => {
                // No process to end it: the turn closes on what it started with.
                let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
                let _ = tokio::task::spawn_blocking(move || crate::thread_checkpoints::turn_ended(&ws, &id)).await;
                return Err(why);
            }
        };
        let mut st = self.state.locked();
        if let Some(session) = st.sessions.get_mut(&sid) {
            // A CLI given an open stdin that is no terminal waits on it.
            session.input = None;
            if let Some(recorder) = &session.recorder {
                recorder.turn_started(Some(turn.session));
            }
        }
        Ok(sid)
    }

    /// An Antigravity turn: `agy acp` started with its driver, which writes
    /// the handshake now and the prompt once the conversation is open.
    async fn start_antigravity_turn(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        record: &str,
        text: &str,
        wired: thread_chat::Wired,
    ) -> Result<String, String> {
        let (ws, t, words) = (workspace.to_path_buf(), target.clone(), text.to_string());
        let root = PathBuf::from(&self.config.data_root);
        let turn =
            tokio::task::spawn_blocking(move || thread_chat::antigravity_turn(&root, &ws, &t, &words, &wired)).await.map_err(|e| e.to_string())??;
        self.checkpoint_turn_start(workspace, target, record).await;
        // The turn's conversation reports its commands itself, as it opens.
        self.antigravity_probed.locked().remove(&target.session_key());
        let resumed = turn.plan.resume.clone();
        let kept = thread_chat::Conversation::Thread;
        let sid = match self.start_launched(workspace, target, turn.launch, kept) {
            Ok(sid) => sid,
            Err(why) => {
                let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
                let _ = tokio::task::spawn_blocking(move || crate::thread_checkpoints::turn_ended(&ws, &id)).await;
                return Err(why);
            }
        };
        let mut st = self.state.locked();
        if let Some(session) = st.sessions.get_mut(&sid) {
            let (driver, hello) = crate::antigravity_chat::Driver::start(turn.plan);
            session.acp = Some(driver);
            if let Some(input) = &session.input {
                let _ = input.send(hello.into_bytes());
            }
            if let Some(recorder) = &session.recorder {
                recorder.turn_started(resumed);
            }
        }
        Ok(sid)
    }

    /// Runs [launch] as [target]'s chat, unless one is already running
    /// under its key. [kept] is where its conversation id goes.
    fn start_launched(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        launch: thread_chat::Launch,
        kept: thread_chat::Conversation,
    ) -> Result<String, String> {
        let key = target.session_key();
        let teammate = match &kept {
            thread_chat::Conversation::Teammate(id) => Some(id.clone()),
            thread_chat::Conversation::Thread => None,
        };
        // A chat on full access is not asked about tools: a thread's by its
        // approval setting, a teammate's by its record's access.
        let full_access = match &teammate {
            Some(id) => team::read_team(workspace).ok().and_then(|roster| team::find_chat(&roster, id)).is_some_and(|t| t.full_access),
            None => !thread_chat::asks_before_tools(workspace, &target.thread_id),
        };
        let mut st = self.state.locked();
        if st.draining {
            return Err("the engine is shutting down".into());
        }
        if let Some(existing) = st.by_key.get(&key).cloned() {
            if st.sessions.get(&existing).is_some_and(|s| s.running() && !s.lost_conversation()) {
                return Ok(existing);
            }
            self.forget(&mut st, &existing);
        }
        // A launch's own variables go over the engine's, and `slatectl`'s
        // over both: its folder first on PATH, its pane this chat's.
        let root = PathBuf::from(&self.config.data_root);
        let cli = crate::cli_host::chat_env(&root, workspace, &crate::questions::pane_dir(target), &target.thread_id);
        let env: Option<HashMap<String, String>> = Some(std::env::vars().chain(launch.env.iter().cloned()).chain(cli).collect());
        let spec = PipeSpec { executable: &launch.executable, args: &launch.args, cwd: &launch.cwd, env: env.as_ref() };
        let started = process::start_pipe(spec).map_err(|e| format!("could not start {} ({:?})", launch.executable, e.kind()))?;
        st.session_counter += 1;
        let sid = new_pipe_session_id(st.session_counter - 1);
        let (exited, _) = watch::channel(false);
        let (reaped, _) = watch::channel(false);
        let session = Session {
            id: sid.clone(),
            key: key.clone(),
            label: format!("{} chat", target.provider),
            started_at: iso8601_now(),
            pid: started.pid,
            attached: HashSet::new(),
            exit_code: None,
            bytes_in: 0,
            bytes_out: 0,
            flushes: 0,
            input: Some(started.input),
            fds: started.fds,
            parked: None,
            exited,
            reaped,
            cwd: launch.cwd.clone(),
            recorder: Some(thread_chat::Recorder::start_on(
                workspace.to_path_buf(),
                target.clone(),
                sid.clone(),
                kept,
                launch.account.as_ref().map(|(slot, _)| slot.clone()),
            )),
            approvals: crate::tool_approvals::Pending::new(full_access).asking_in(workspace.to_path_buf(), crate::questions::pane_dir(target)),
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: launch.briefing,
            on: launch.on,
            last_active: Instant::now(),
            prewarm_unused: false,
            awaiting_token: None,
            teammate_id: teammate.clone(),
            chat: Some(target.clone()),
            streamed_chars: 0,
            body: Body::Pipe(LineBuffer::default()),
        };
        st.sessions.insert(sid.clone(), session);
        st.by_key.insert(key.clone(), sid.clone());
        // A teammate's chat too: the switcher moves, restarts and guards it as a thread's.
        if let Some((slot, home)) = launch.account {
            let launched = crate::harness_account_hub::Launched {
                provider: target.provider.clone(),
                slot,
                home,
                workspace_dir: workspace.to_path_buf(),
                thread_id: target.thread_id.clone(),
            };
            crate::harness_account_hub::record_launch(&sid, launched);
        }
        // Asked before the first turn, so /status has the account and the menu its commands.
        if matches!(target.provider.as_str(), "claude" | "slate") {
            static INIT_SEQ: AtomicU64 = AtomicU64::new(0);
            let line = threads::claude_initialize(INIT_SEQ.fetch_add(1, Ordering::Relaxed));
            self.input(&mut st, &sid, line.as_bytes());
        }
        log(format!("started the chat {sid} for {key}"));
        self.arm_idle(&mut st);
        drop(st);
        if !self.suspender.swap(true, Ordering::SeqCst) {
            tokio::spawn(self.clone().suspend_quiet_chats());
        }
        tokio::spawn(self.clone().run_session(sid.clone(), true, started.events));
        self.watch_news(workspace, target, teammate, &sid);
        Ok(sid)
    }

    /// The operator's turn from their own window: the chat is started when
    /// it is not running, the turn recorded as theirs, then written to it.
    /// With [relay] the turn is the app's words, not the operator's (a
    /// press in a user plugin): recorded as a relay turn, and nothing the agent waited on counts as answered.
    async fn chat_turn(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>, relay: bool) {
        let taken = self.take_turn(m, relay, Some((cid, &rid))).await;
        let st = self.state.locked();
        match taken {
            Ok(true) => {}
            Ok(false) => self.reply(&st, cid, ok(&rid)),
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    /// `turn.sending`: [text] with what the subscribed mods put ahead of the
    /// operator's turn in [m], each capped and marked with its plugin's id
    /// (`plugin_hooks::with_prepends`). No mod listening costs no wait.
    async fn mods_prepend(&self, root: &Path, dir: &str, workspace: &Path, target: &ChatTarget, m: &Map<String, Value>, text: String) -> String {
        let (root, dir, workspace, thread_id) = (root.to_path_buf(), dir.to_string(), workspace.to_path_buf(), target.thread_id.clone());
        let typed = m.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let unasked = text.clone();
        tokio::task::spawn_blocking(move || {
            if crate::plugin_hooks::subscribers(&root, crate::plugin_hooks::TURN_SENDING).is_empty() {
                return text;
            }
            let records = threads::read_threads(&workspace).unwrap_or_default();
            let Some(record) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(thread_id.as_str())) else { return text };
            let mut payload = crate::mod_events::base(record);
            payload.insert("text".into(), json!(typed));
            let answers = crate::plugin_hooks::ask(&root, crate::plugin_hooks::TURN_SENDING, &Value::Object(payload), &dir);
            crate::plugin_hooks::with_prepends(&text, &answers)
        })
        .await
        .unwrap_or(unasked)
    }

    /// `chatTurn`'s work: Ok(true) when [asker] was answered already (the
    /// send was accepted to go on behind the reply, or was a repeat), else
    /// Ok(false) once the turn is delivered, or the refusal. With no asker
    /// (a queued turn the engine sends itself) it is never accepted.
    pub(super) async fn take_turn(
        self: &Arc<Self>,
        m: &Map<String, Value>,
        relay: bool,
        asker: Option<(u64, &Option<Value>)>,
    ) -> Result<bool, (&'static str, String)> {
        let refuse = |_: &Self, code: &'static str, why: String| Err((code, why));
        let text = m.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let files: Vec<String> = m
            .get("attachments")
            .and_then(Value::as_array)
            .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        if text.is_empty() && files.is_empty() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "nothing to send".into());
        }
        let target = match self.chat_target(m).await {
            Ok(t) => t,
            Err((code, e)) => return refuse(self, code, e),
        };
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
        let Ok(workspace) = threads::known_workspace(&root, dir) else {
            return refuse(self, ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}"));
        };
        // The client's id for its bubble is the turn's, so the echo replaces it (wake1).
        let client_id = client_id_of(m).filter(|_| asker.is_some());
        let taking = match self.take_send(client_id.as_deref(), dir, &target, None) {
            Ok(taking) => taking,
            Err(repeat) => {
                if let Some((cid, rid)) = asker {
                    self.answer_repeat(cid, rid, &target, repeat);
                }
                return Ok(true);
            }
        };
        let text = if files.is_empty() {
            text
        } else {
            let ws = workspace.clone();
            let copied = tokio::task::spawn_blocking(move || thread_chat::attach(&ws, &files));
            let text = thread_chat::turn_text(&text, &copied.await.unwrap_or_default());
            if text.is_empty() {
                let why = "none of the attached files could be read".into();
                return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
            }
            text
        };
        let command = m.get("command").and_then(Value::as_str);
        // tref1: the other threads the message refers to, as their records name them now.
        let asked = if relay || command.is_some() { Vec::new() } else { crate::thread_refs::asked(m) };
        let refs = if asked.is_empty() {
            Vec::new()
        } else {
            let (ws, own) = (workspace.clone(), target.thread_id.clone());
            tokio::task::spawn_blocking(move || crate::thread_refs::read(&ws, &own, &asked)).await.unwrap_or_default()
        };
        // The transcript keeps what the operator typed; a command's prompt is the agent's alone.
        let record = if relay {
            threads::relay_turn_line(&target.provider, &text, &threads::dart_utc_now())
        } else {
            let id = client_id.clone().unwrap_or_else(crate::thread_checkpoints::new_turn_id);
            thread_chat::user_turn_record_referring(&target.provider, &text, Some(&id), &crate::thread_refs::wire(&refs))
        };
        // Compaction is Codex's own doing: no words of the operator's are recorded for it.
        let compact = command == Some("compact");
        if compact && target.provider != "codex" {
            return refuse(self, ERROR_BAD_REQUEST, "only a Codex chat is compacted this way".into());
        }
        let text = match command {
            None => match m.get("payload").and_then(Value::as_str).filter(|p| !p.trim().is_empty()) {
                Some(payload) => payload.to_string(),
                None => text,
            },
            Some("compact") => text,
            Some("init") => crate::thread_brief::render("codex-prompts/init", &[]),
            Some("review") => {
                let review = crate::thread_brief::render("codex-prompts/review", &[]);
                match m.get("focus").and_then(Value::as_str).map(str::trim).filter(|f| !f.is_empty()) {
                    Some(focus) => {
                        let focus = crate::thread_brief::render("codex-prompts/review_focus", &[("focus", focus)]);
                        format!("{review}\n\n{focus}")
                    }
                    None => review,
                }
            }
            Some(other) => return refuse(self, ERROR_BAD_REQUEST, format!("no command {other}")),
        };
        // The mode briefs ride the agent's copy only.
        let flag = |key: &str| command.is_none() && m.get(key).and_then(Value::as_bool) == Some(true);
        let text = crate::thread_brief::with_mode_briefs(text, flag("research"), flag("diagram"));
        // A `$skill` goes in the form the chat's CLI takes, on the agent's copy only.
        let text = if command.is_none() && crate::skills::mentions_any(&text) {
            let (root, ws, t) = (root.clone(), workspace.clone(), target.clone());
            let typed = text.clone();
            tokio::task::spawn_blocking(move || {
                let places = thread_chat::skill_places(&root, &ws, &t);
                crate::skills::dispatch(&typed, &t.provider, &crate::skills::scan(&places), &places)
            })
            .await
            .unwrap_or(text)
        } else {
            text
        };
        // A referred thread is a pointer on the agent's copy, never its history.
        let text = crate::thread_refs::with_pointers(text, &refs);
        // The mods may put context ahead of the operator's own words, on the agent's copy only.
        let text = if relay || command.is_some() { text } else { self.mods_prepend(&root, dir, &workspace, &target, m, text).await };
        let now = m.get("now").and_then(Value::as_bool) == Some(true);
        // upg1: while an upgrade waits, a turn that would start is queued,
        // not launched, and the new engine sends it.
        if self.holds_turn(&target, now) {
            if compact {
                return refuse(self, ERROR_CHAT_UNAVAILABLE, "the engine is updating: compact the chat once it is back".into());
            }
            if !relay {
                self.operator_wrote(dir, &workspace, &target).await;
            }
            if let Err(why) = self.hold_turn(&target, &record, &text) {
                return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
            }
            taking.delivered();
            return Ok(false);
        }
        let key = target.session_key();
        // A send made while a repo change is under way waits for the chat it may start again.
        let held = client_id.is_some() && !compact && self.held_for_repo_change(dir, &workspace, &target);
        // wake1: a send to a chat that is asleep or waking is taken at once,
        // and the launch and the delivery go on behind the reply.
        let accept = held
            || client_id.is_some()
                && !compact
                && (self.wakes.waking(&key) || self.live_chat(&target).is_none() || crate::providers::per_turn(&target.provider));
        if crate::providers::per_turn(&target.provider) && !accept && self.live_chat(&target).is_some() {
            if now && self.join_live_turn(&target, &record, &text) {
                taking.delivered();
                return Ok(false);
            }
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "the agent is still on a turn".into());
        }
        let text = if compact { text } else { self.commit_rewind(&workspace, &target, text).await };
        if let (true, Some((cid, rid))) = (accept, asker) {
            if !relay {
                self.operator_wrote(dir, &workspace, &target).await;
            }
            let send = WakeSend { client_id, accepted: Instant::now(), turn: WakeTurn::Thread { record, text, now } };
            taking.held();
            self.accept_send(cid, rid.clone(), dir, workspace, target, send, None);
            return Ok(true);
        }
        if crate::providers::per_turn(&target.provider) {
            if !relay {
                self.operator_wrote(dir, &workspace, &target).await;
            }
            if let Err(why) = self.grok_turn(dir, &workspace, &target, &record, &text).await {
                return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
            }
            taking.delivered();
            return Ok(false);
        }
        let sid = match self.live_chat(&target) {
            Some(sid) => sid,
            None => match self.start_chat(&workspace, &target).await {
                Ok(sid) => {
                    self.serve_pane(dir, &workspace, &target, &sid);
                    sid
                }
                Err(why) => return refuse(self, ERROR_CHAT_UNAVAILABLE, why),
            },
        };
        if compact {
            taking.delivered();
            let mut st = self.state.locked();
            let mut lines = Vec::new();
            if let Some(session) = st.sessions.get_mut(&sid) {
                if let Some(recorder) = &session.recorder {
                    recorder.turn_started(None);
                }
                if let Some(codex) = session.codex.as_mut() {
                    let turn = crate::codex_chat::Turn { text, model: None, effort: None, compact: true };
                    lines = codex.turn(turn).write;
                }
            }
            for line in lines {
                self.input(&mut st, &sid, line.as_bytes());
            }
            return Ok(false);
        }
        if !relay {
            self.operator_wrote(dir, &workspace, &target).await;
        }
        if let Err(why) = self.deliver_turn(&workspace, &target, &sid, &record, &text, now).await {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        taking.delivered();
        Ok(false)
    }

    /// The operator wrote: whatever the agent waited on has its answer.
    async fn operator_wrote(&self, given: &str, workspace: &Path, target: &ChatTarget) {
        let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
        let cleared = tokio::task::spawn_blocking(move || crate::thread_state::answered(&ws, &id));
        if matches!(cleared.await, Ok(Ok(true))) {
            let st = self.state.locked();
            self.announce_thread(&st, given, &target.thread_id);
        }
        self.shelf_wanted(given, workspace, &target.thread_id, "replied").await;
        let pane = crate::questions::pane_dir(target);
        if tokio::task::spawn_blocking(move || crate::goal::operator_spoke(&pane)).await.unwrap_or(false) {
            let st = self.state.locked();
            self.announce_chat(&st, &target.thread_id);
        }
    }

    /// A Grok turn that carries [text], kept in the transcript as [record]
    /// (not kept when it is empty), with its pane served while it runs.
    async fn grok_turn(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, record: &str, text: &str) -> Result<(), String> {
        // upg1: its process is the turn, so none starts while an upgrade waits.
        if self.upgrade_pending() {
            return self.hold_turn(target, record, text);
        }
        let sid = self.start_grok_turn(workspace, target, record, text).await?;
        self.note_turn_source(&target.thread_id, record);
        self.shelf_turn_started(workspace, &target.thread_id).await;
        self.per_turn_chats.locked().insert(target.session_key());
        if !record.is_empty() {
            // The record names what the turn's process was started on.
            let on = self.state.locked().sessions.get(&sid).and_then(|s| s.on.clone());
            let record = on.map_or_else(|| record.to_string(), |on| thread_chat::turn_record_on(record, &on));
            threads::append_record(target, &record).map_err(|e| format!("transcript: {e}"))?;
        }
        self.serve_pane(given, workspace, target, &sid);
        Ok(())
    }

    /// Send now on a process-per-turn chat whose provider joins (steer1,
    /// Antigravity): [text] goes into the turn running as another
    /// `session/prompt` on its live session, and the transcript keeps
    /// [record] as it keeps a joined Claude Code message. False when no
    /// turn takes it (none runs, it is ending or stopping, its stdin is
    /// gone), so the caller queues it.
    pub(super) fn join_live_turn(&self, target: &ChatTarget, record: &str, text: &str) -> bool {
        if crate::providers::steer(&target.provider) != crate::providers::Steer::Join || !crate::providers::per_turn(&target.provider) {
            return false;
        }
        {
            let mut st = self.state.locked();
            let Some(sid) = st.by_key.get(&target.session_key()).cloned() else {
                return false;
            };
            let Some(session) = st.sessions.get_mut(&sid).filter(|s| s.running()) else {
                return false;
            };
            let (Some(acp), Some(input)) = (session.acp.as_mut(), session.input.as_ref().filter(|i| !i.is_closed())) else {
                return false;
            };
            if acp.done() {
                return false;
            }
            // A pipe that is gone is a process that is gone, whose exit ends the turn.
            let Some(write) = acp.join(text) else {
                return false;
            };
            if write.into_iter().any(|line| input.send(line.into_bytes()).is_err()) {
                log(format!("steer1: a message for thread {} did not reach its turn, so it is queued", target.thread_id));
                return false;
            }
            session.last_active = Instant::now();
        }
        if !record.is_empty() {
            if let Err(e) = threads::append_record(target, record) {
                log(format!("steer1: a message joined thread {}'s turn but the transcript did not keep it: {e}", target.thread_id));
            }
        }
        self.note_turn_source(&target.thread_id, record);
        true
    }

    /// ship1: the turn thread [thread_id]'s chat now answers was started or
    /// joined by [record]: the operator typing in the thread, or anyone else.
    /// The last words into a turn decide, so a relay into the operator's turn
    /// takes Auto-push away from it.
    pub(super) fn note_turn_source(&self, thread_id: &str, record: &str) {
        self.operator_turns.locked().insert(thread_id.to_string(), thread_chat::typed_by_operator(record));
    }

    /// ship1: whether the turn thread [thread_id]'s chat is answering came
    /// from the operator typing in it. Not known is no.
    pub(super) fn operator_turn(&self, thread_id: &str) -> bool {
        self.operator_turns.locked().get(thread_id).copied().unwrap_or(false)
    }

    // Waking a sleeping chat (wake1).

    /// A Grok chat's wiring: the one a pre-warm or the last turn made while
    /// it is fresh, so a turn's process starts without waiting on the MCP
    /// host, else wired now and kept for the next turn.
    async fn grok_wiring(self: &Arc<Self>, workspace: &Path, target: &ChatTarget) -> thread_chat::Wired {
        let key = target.session_key();
        let kept = self.grok_wired.locked().get(&key).filter(|(at, _)| at.elapsed() < GROK_WIRED_FOR).map(|(_, w)| w.clone());
        if let Some(wired) = kept {
            return wired;
        }
        let wired = self.wire_chat(workspace, target).await;
        let mut kept = self.grok_wired.locked();
        // Every Grok chat ever turned would stay otherwise, its briefing with it.
        kept.retain(|_, (at, _)| at.elapsed() < GROK_WIRED_FOR);
        kept.insert(key, (Instant::now(), wired.clone()));
        wired
    }

    /// Tells the clients how waking [target]'s chat goes: `waking`, `awake`
    /// and `asleep` for the chat, `delivered` and `failed` for one send.
    #[allow(clippy::too_many_arguments)]
    fn announce_wake(&self, st: &State, given: &str, target: &ChatTarget, teammate: Option<&str>, state: &str, client_id: Option<&str>, more: Value) {
        let mut notice = json!({"type": "chatWake", "workspaceDir": given, "provider": target.provider, "state": state});
        match teammate {
            Some(id) => notice["teammateId"] = json!(id),
            None => notice["threadId"] = json!(target.thread_id),
        }
        if let Some(id) = client_id {
            notice["clientId"] = json!(id);
        }
        if let (Value::Object(into), Value::Object(more)) = (&mut notice, more) {
            into.extend(more);
        }
        let watching = |c: &&Conn| c.watches_threads || !c.team_watches.is_empty() || !c.thread_watches.is_empty();
        for conn in st.conns.values().filter(watching) {
            conn.control(notice.clone());
        }
    }

    /// Takes a send under the client's [id] for [target]'s chat, or the
    /// repeat when one was taken under it already. A send with no id is
    /// taken every time.
    fn take_send(&self, id: Option<&str>, given: &str, target: &ChatTarget, teammate: Option<&str>) -> Result<Taking<'_>, crate::wake::Repeat> {
        if let Some(id) = id {
            self.sent.take(id)?;
        }
        Ok(Taking { engine: self, id: id.map(String::from), given: given.to_string(), target: target.clone(), teammate: teammate.map(String::from) })
    }

    /// The reply to a send made again under its client id, which is not
    /// sent again: accepted while the first is on its way (`chatWake` says
    /// how it goes), else ok, as the first was answered.
    fn answer_repeat(&self, cid: u64, rid: &Option<Value>, target: &ChatTarget, repeat: crate::wake::Repeat) {
        log(format!("a send to {} made again under its client id was not sent again", target.session_key()));
        let mut reply = ok(rid);
        if repeat.fate == crate::wake::Fate::OnItsWay {
            reply["accepted"] = json!(true);
            reply["state"] = json!("sending");
        }
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    /// Takes [send] for [target]'s chat and replies at once that it is
    /// accepted. The first send to a sleeping chat starts its launch; every
    /// later one waits behind it, and is delivered once it is up.
    #[allow(clippy::too_many_arguments)]
    fn accept_send(
        self: &Arc<Self>,
        cid: u64,
        rid: Option<Value>,
        given: &str,
        workspace: PathBuf,
        target: ChatTarget,
        send: WakeSend,
        teammate: Option<TeammateStart>,
    ) {
        let key = target.session_key();
        let client_id = send.client_id.clone();
        let asleep = self.live_chat(&target).is_none();
        let queued = self.wakes.queue(&key, send);
        let state = if asleep { "waking" } else { "sending" };
        {
            let st = self.state.locked();
            let mut reply = ok(&rid);
            reply["accepted"] = json!(true);
            reply["state"] = json!(state);
            self.reply(&st, cid, reply);
            let mate = teammate.as_ref().map(|t| t.id.as_str());
            self.announce_wake(&st, given, &target, mate, state, client_id.as_deref(), json!({}));
        }
        if queued == crate::wake::Queued::Launch {
            tokio::spawn(self.clone().wake(given.to_string(), workspace, target, teammate, false));
        }
    }

    /// Starts a teammate's chat in its scratch folder, on its record.
    async fn start_teammate_chat(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, start: TeammateStart) -> Result<String, String> {
        let (ws, root) = (workspace.to_path_buf(), PathBuf::from(&self.config.data_root));
        let TeammateStart { id, record, folders, hand_off } = start;
        let (told, mate) = (target.clone(), id.clone());
        let launch = tokio::task::spawn_blocking(move || {
            let provider = told.provider.as_str();
            let plugins = crate::teammate_chat::PluginContext::read(&root, &ws, &hand_off);
            let server = crate::chat_mcp::working(&root).inspect_err(|why| crate::chat_mcp::unavailable(&root, &told, why)).ok();
            let resume = crate::teammate_chat::stored_session(&ws, &mate, provider);
            let mut launch = crate::teammate_chat::launch(&root, &ws, &record, provider, &folders, &plugins, server.as_ref())?;
            // A teammate takes the compact window alone: its launch never turns claude.ai connectors off.
            let window = crate::settings::claude_prefs(&root).auto_compact_window;
            if window > 0 && provider == "claude" {
                launch.env.push(("CLAUDE_CODE_AUTO_COMPACT_WINDOW".to_string(), window.to_string()));
            }
            Ok::<_, String>((launch, resume))
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        let (launch, resume) = launch?;
        let cwd = launch.cwd.clone();
        let kept = thread_chat::Conversation::Teammate(id.clone());
        let sid = self.start_launched(workspace, target, launch, kept)?;
        self.serve_teammate_cli(workspace, &id, &sid);
        if target.provider == "codex" {
            let mut st = self.state.locked();
            if let Some(session) = st.sessions.get_mut(&sid).filter(|s| s.codex.is_none()) {
                // Nobody is asked: what the sandbox refuses stays refused.
                let (driver, hello) = crate::codex_chat::Driver::start(cwd, resume, false);
                session.codex = Some(driver);
                if let Some(input) = &session.input {
                    let _ = input.send(hello.into_bytes());
                }
            }
        }
        Ok(sid)
    }

    /// Teammate [id]'s record and what its chat starts from, off the frame loop.
    async fn teammate_start(&self, workspace: &Path, id: &str) -> Result<(ChatTarget, TeammateStart), String> {
        let (w, root, id) = (workspace.to_path_buf(), PathBuf::from(&self.config.data_root), id.to_string());
        tokio::task::spawn_blocking(move || {
            let record = crate::team_store::chat_record(&w, &id).map_err(|(_, why)| why)?;
            let roster = team::read_team(&w)?;
            let mate = team::find_chat(&roster, &id).ok_or_else(|| format!("no teammate {id}"))?;
            let folders = crate::workspaces::folders(&root, &w);
            let start = TeammateStart { id, record, folders, hand_off: mate.hand_off.clone() };
            Ok((team::chat_target(&w, &mate), start))
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
    }

    /// A teammate's turn on Grok or Antigravity: a process of its own,
    /// started on [sent] and ended with the turn, with [record] kept in the
    /// transcript (not kept when empty). Refused while a turn runs.
    async fn start_teammate_turn(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        start: TeammateStart,
        record: &str,
        sent: &str,
    ) -> Result<String, String> {
        if self.live_chat(target).is_some() {
            return Err("the teammate is still on a turn".into());
        }
        let (ws, root) = (workspace.to_path_buf(), PathBuf::from(&self.config.data_root));
        let TeammateStart { id, record: mate, folders, hand_off } = start;
        let (t, words) = (target.clone(), sent.to_string());
        let turn = tokio::task::spawn_blocking(move || {
            let plugins = crate::teammate_chat::PluginContext::read(&root, &ws, &hand_off);
            let server = crate::chat_mcp::working(&root).inspect_err(|why| crate::chat_mcp::unavailable(&root, &t, why)).ok();
            crate::teammate_chat::turn(&root, &ws, &t, &mate, &folders, &plugins, server.as_ref(), &words)
        })
        .await
        .map_err(|e| e.to_string())??;
        let kept = thread_chat::Conversation::Teammate(id.clone());
        let sid = self.start_launched(workspace, target, turn.launch, kept)?;
        self.serve_teammate_cli(workspace, &id, &sid);
        if !record.is_empty() {
            threads::append_record(target, record).map_err(|e| format!("transcript: {e}"))?;
        }
        let mut st = self.state.locked();
        if let Some(session) = st.sessions.get_mut(&sid) {
            match turn.plan {
                Some(plan) => {
                    let resumed = plan.resume.clone();
                    let (driver, hello) = crate::antigravity_chat::Driver::start(plan);
                    session.acp = Some(driver);
                    if let Some(input) = &session.input {
                        let _ = input.send(hello.into_bytes());
                    }
                    if let Some(recorder) = &session.recorder {
                        recorder.turn_started(resumed);
                    }
                }
                None => {
                    // A CLI given an open stdin that is no terminal waits on it.
                    session.input = None;
                    if let Some(recorder) = &session.recorder {
                        recorder.turn_started(turn.session);
                    }
                }
            }
        }
        Ok(sid)
    }

    /// A teammate's turn to its running Claude Code or Codex chat [sid]:
    /// [record] kept in the transcript, [sent] written to it, a new Codex
    /// conversation's brief ahead of it.
    fn deliver_teammate(self: &Arc<Self>, target: &ChatTarget, sid: &str, record: &str, sent: &str) -> Result<(), String> {
        threads::append_record(target, record).map_err(|e| format!("transcript: {e}"))?;
        let mut st = self.state.locked();
        let mut lines = Vec::new();
        if let Some(session) = st.sessions.get_mut(sid) {
            let words = thread_chat::briefed_turn(session.briefing.take(), sent);
            // On either harness, so whoever waits for the turn to end sees it open.
            if let Some(recorder) = &session.recorder {
                recorder.turn_started(None);
            }
            match session.codex.as_mut() {
                Some(codex) => {
                    let turn = crate::codex_chat::Turn { text: words, model: None, effort: None, compact: false };
                    lines = codex.turn(turn).write;
                }
                None => lines.push(threads::claude_user_turn(&words)),
            }
        }
        for line in lines {
            self.input(&mut st, sid, line.as_bytes());
        }
        Ok(())
    }

    /// Teammate [id]'s turn, whichever harness it is on: into its running
    /// chat [sid], or a process of its own on a per-turn harness.
    async fn teammate_send(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        id: &str,
        sid: Option<&str>,
        record: &str,
        sent: &str,
    ) -> Result<String, String> {
        let sent = &self.handed_over(workspace, id, target, sent).await;
        if crate::providers::per_turn(&target.provider) {
            let (_, start) = self.teammate_start(workspace, id).await?;
            return self.start_teammate_turn(workspace, target, start, record, sent).await;
        }
        let sid = sid.ok_or("the teammate's chat is not running")?;
        self.deliver_teammate(target, sid, record, sent)?;
        Ok(sid.to_string())
    }

    /// Brings [target]'s chat up for the sends waiting on it, then hands
    /// each over once, in the order sent: delivered, or not sent with the
    /// launch's reason. A Grok chat has no process between turns, so its
    /// first send is the launch.
    async fn wake(self: Arc<Self>, given: String, workspace: PathBuf, target: ChatTarget, teammate: Option<TeammateStart>, prewarm: bool) {
        let key = target.session_key();
        let mate = teammate.as_ref().map(|t| t.id.clone());
        let began = Instant::now();
        let name = crate::providers::get(&target.provider).map_or("The agent", |p| p.name);
        // tbar1: a teammate's turn waits out the chat a changed pick is ending and another agent's turn.
        if let Some(start) = &teammate {
            self.settle_teammate(&workspace, &start.id, &target).await;
        }
        let up = match (self.live_chat(&target), teammate) {
            // A Grok chat's process is one turn's and reads no stdin: a send
            // goes in as a turn of its own, or queued behind the one running.
            _ if crate::providers::per_turn(&target.provider) => Ok(None),
            (Some(sid), _) => Ok(Some((sid, false))),
            (None, Some(start)) => self.start_teammate_chat(&workspace, &target, start).await.map(|sid| Some((sid, true))),
            (None, None) => match self.start_chat(&workspace, &target).await {
                Ok(sid) => {
                    self.serve_pane(&given, &workspace, &target, &sid);
                    Ok(Some((sid, true)))
                }
                Err(why) => Err(why),
            },
        };
        let sid = match up {
            Err(why) => {
                let (kind, words) = crate::wake::reason(&why, name);
                log(format!("wake1: the {} chat {key} did not wake after {}ms: {why}", target.provider, began.elapsed().as_millis()));
                let failed = self.wakes.failed(&key);
                let st = self.state.locked();
                let more = json!({"reason": words, "reasonKind": kind});
                for send in &failed {
                    if let Some(id) = &send.client_id {
                        self.sent.not_sent(id);
                    }
                    self.announce_wake(&st, &given, &target, mate.as_deref(), "failed", send.client_id.as_deref(), more.clone());
                }
                self.announce_wake(&st, &given, &target, mate.as_deref(), "asleep", None, more);
                return;
            }
            Ok(sid) => sid,
        };
        if let Some((sid, started)) = &sid {
            let ms = began.elapsed().as_millis();
            if *started {
                log(format!("wake1 timing: {} wake {ms}ms{}", target.provider, if prewarm { " (pre-warm)" } else { "" }));
            }
            let mut st = self.state.locked();
            if let Some(session) = st.sessions.get_mut(sid).filter(|_| prewarm && *started) {
                session.prewarm_unused = true;
            }
            self.announce_wake(&st, &given, &target, mate.as_deref(), "awake", None, json!({"ms": ms}));
        }
        while let Some(batch) = self.wakes.next(&key) {
            for send in batch {
                let up = sid.as_ref().map(|(s, _)| s.as_str());
                // One turn each, as sends to a chat on a turn go: written while
                // one runs, Claude Code may answer them all as one turn.
                let now = matches!(send.turn, WakeTurn::Thread { now: true, .. });
                if let Some(up) = up.filter(|_| !now) {
                    while self.busy_chat(up) && self.live_chat(&target).as_deref() == Some(up) {
                        tokio::time::sleep(PANE_POLL).await;
                    }
                }
                self.deliver_woken(&given, &workspace, &target, mate.as_deref(), up, send).await;
            }
        }
    }

    /// Delivers one send a wake held, and says so.
    async fn deliver_woken(
        self: &Arc<Self>,
        given: &str,
        workspace: &Path,
        target: &ChatTarget,
        teammate: Option<&str>,
        sid: Option<&str>,
        send: WakeSend,
    ) {
        let delivered = match (&send.turn, sid) {
            (WakeTurn::Thread { record, text, now }, None) => {
                // Antigravity's Send now joins the turn running (steer1); else, as
                // Grok's, a turn of its own, or the next one behind the turn running.
                if *now && self.join_live_turn(target, record, text) {
                    Ok(self.live_chat(target))
                } else if self.queue_turn(target, record, text) {
                    Ok(None)
                } else {
                    self.grok_turn(given, workspace, target, record, text).await.map(|()| self.live_chat(target))
                }
            }
            (WakeTurn::Thread { record, text, now }, Some(sid)) => {
                self.deliver_turn(workspace, target, sid, record, text, *now).await.map(|()| Some(sid.to_string()))
            }
            // Grok and Antigravity: a turn of its own; the rest into the chat woken.
            (WakeTurn::Teammate { record, sent }, sid) => match teammate {
                Some(id) => self.teammate_send(workspace, target, id, sid, record, sent).await.map(Some),
                None => Err("the teammate's chat is not running".to_string()),
            },
        };
        // The notice below names the client id, so a repeat waiting on it hears too.
        if let Some(id) = &send.client_id {
            if delivered.is_ok() {
                self.sent.delivered(id);
            } else {
                self.sent.not_sent(id);
            }
        }
        let mut st = self.state.locked();
        match delivered {
            Ok(sid) => {
                if let Some(session) = sid.and_then(|sid| st.sessions.get_mut(&sid)) {
                    session.prewarm_unused = false;
                    session.awaiting_token = Some(send.accepted);
                }
                let ms = send.accepted.elapsed().as_millis();
                log(format!("wake1 timing: {} send to delivered {ms}ms", target.provider));
                self.announce_wake(&st, given, target, teammate, "delivered", send.client_id.as_deref(), json!({"ms": ms}));
            }
            Err(why) => {
                let name = crate::providers::get(&target.provider).map_or("The agent", |p| p.name);
                let (kind, words) = crate::wake::reason(&why, name);
                let more = json!({"reason": words, "reasonKind": kind});
                self.announce_wake(&st, given, target, teammate, "failed", send.client_id.as_deref(), more);
            }
        }
        drop(st);
        if teammate.is_none() && crate::providers::per_turn(&target.provider) {
            let st = self.state.locked();
            self.announce_chat(&st, &target.thread_id);
        }
    }

    /// An Antigravity thread chat's slash commands, asked ahead of its first
    /// turn: `agy acp` runs only for a turn, so a pre-warm opens a
    /// conversation of its own just to read them
    /// (`antigravity_chat::probe_commands`), and the chat's watchers are told.
    /// Not again within `ANTIGRAVITY_PROBED_FOR`, nor while one is asking.
    async fn probe_antigravity_commands(self: &Arc<Self>, workspace: &Path, target: &ChatTarget) {
        let key = target.session_key();
        {
            let mut probed = self.antigravity_probed.locked();
            if probed.get(&key).is_some_and(|(at, _)| at.elapsed() < ANTIGRAVITY_PROBED_FOR) {
                return;
            }
            let held = probed.remove(&key).map(|(_, names)| names).unwrap_or_default();
            probed.insert(key.clone(), (Instant::now(), held));
        }
        let (root, ws, t) = (PathBuf::from(&self.config.data_root), workspace.to_path_buf(), target.clone());
        let began = Instant::now();
        let names = tokio::task::spawn_blocking(move || {
            // The turn's own process, folder and account, with nothing to say and no servers to start.
            let turn = thread_chat::antigravity_turn(&root, &ws, &t, "", &thread_chat::Wired::default()).ok()?;
            crate::antigravity_chat::probe_commands(&turn.launch.executable, &turn.launch.args, &turn.plan.cwd, &turn.plan.others)
        })
        .await
        .ok()
        .flatten();
        log(format!("antigravity commands probed in {}ms: {}", began.elapsed().as_millis(), names.as_ref().map_or(0, Vec::len)));
        let Some(names) = names else { return };
        // A turn that began meanwhile says its own.
        if self.live_chat(target).is_some() {
            return;
        }
        if let Some(held) = self.antigravity_probed.locked().get_mut(&key) {
            held.1 = names;
        }
        crate::chat_cache::wake(&target.thread_id);
    }

    /// The commands a probe last read for [target]'s chat, if it has any.
    pub(crate) fn probed_commands(&self, target: &ChatTarget) -> Option<Vec<String>> {
        self.antigravity_probed.locked().get(&target.session_key()).map(|(_, names)| names.clone()).filter(|names| !names.is_empty())
    }

    /// `prewarmChat`: the operator opened a sleeping chat or began typing
    /// in it, so its agent is started in the background, to be up by Send.
    /// A Grok chat is wired ahead instead. Nothing starts while the app
    /// owns the workspace, the chat is up or waking, the chat's account is
    /// at its limit, or as many pre-warms as `PREWARM_LIMIT` are in flight.
    async fn prewarm_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = |eng: &Self, state: &str| {
            let st = eng.state.locked();
            let mut reply = ok(&rid);
            reply["state"] = json!(state);
            eng.reply(&st, cid, reply);
        };
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let teammate_id = m.get("teammateId").and_then(Value::as_str).map(String::from);
        let (given, workspace, target, start) = match teammate_id {
            Some(id) => {
                let (given, ws) = match self.team_workspace(m).await {
                    Ok(found) => found,
                    Err((code, e)) => return refuse(self, code, e),
                };
                let (w, root) = (ws.clone(), PathBuf::from(&self.config.data_root));
                let found = tokio::task::spawn_blocking(move || {
                    let record = crate::team_store::record(&w, &id).map_err(|(_, why)| why)?;
                    let roster = team::read_team(&w)?;
                    let mate = roster.iter().find(|t| t.id == id).ok_or_else(|| format!("no teammate {id}"))?;
                    let folders = crate::workspaces::folders(&root, &w);
                    let start = TeammateStart { id, record, folders, hand_off: mate.hand_off.clone() };
                    Ok::<_, String>((team::chat_target(&w, mate), start))
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
                match found {
                    Ok((target, start)) => (given, ws, target, Some(start)),
                    Err(why) => return refuse(self, ERROR_UNKNOWN_TEAMMATE, why),
                }
            }
            None => {
                let target = match self.chat_target(m).await {
                    Ok(t) => t,
                    Err((code, e)) => return refuse(self, code, e),
                };
                let root = PathBuf::from(&self.config.data_root);
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
                let Ok(ws) = threads::known_workspace(&root, &dir) else {
                    return refuse(self, ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}"));
                };
                (dir, ws, target, None)
            }
        };
        let key = target.session_key();
        if self.live_chat(&target).is_some() {
            return answer(self, if crate::providers::per_turn(&target.provider) { "working" } else { "awake" });
        }
        if self.wakes.waking(&key) {
            return answer(self, "waking");
        }
        if self.at_limit(&workspace, &target).await {
            return answer(self, "limited");
        }
        // Nothing is started ahead of a turn that would itself wait (tbar1).
        if start.as_ref().is_some_and(|s| self.teammate_unsettled(&workspace, &s.id, &target)) {
            return answer(self, "busy");
        }
        // A teammate's per-turn chat has nothing to start ahead: its turn is wired as it goes.
        if crate::providers::per_turn(&target.provider) && start.is_some() {
            return answer(self, "asleep");
        }
        if crate::providers::per_turn(&target.provider) {
            answer(self, "asleep");
            let (eng, ws, t) = (self.clone(), workspace.clone(), target.clone());
            tokio::spawn(async move {
                let began = Instant::now();
                eng.grok_wiring(&ws, &t).await;
                log(format!("wake1 timing: grok wired ahead in {}ms (pre-warm)", began.elapsed().as_millis()));
                if t.provider == "antigravity" {
                    eng.probe_antigravity_commands(&ws, &t).await;
                }
            });
            return;
        }
        if !self.wakes.begin_prewarm(&key, crate::wake::PREWARM_LIMIT) {
            return answer(self, "busy");
        }
        answer(self, "waking");
        {
            let st = self.state.locked();
            let mate = start.as_ref().map(|s| s.id.as_str());
            self.announce_wake(&st, &given, &target, mate, "waking", None, json!({"prewarm": true}));
        }
        tokio::spawn(self.clone().wake(given, workspace, target, start, true));
    }

    /// Whether the account [target]'s chat would launch on has reached its
    /// usage limit, so a pre-warm would only start a CLI that cannot answer.
    async fn at_limit(&self, workspace: &Path, target: &ChatTarget) -> bool {
        let (root, ws, t) = (PathBuf::from(&self.config.data_root), workspace.to_path_buf(), target.clone());
        tokio::task::spawn_blocking(move || crate::harness_account_hub::limit_reached(&root, &t.provider, &ws, &t.thread_id)).await.unwrap_or(false)
    }

    /// Settings > Agents' "Suspend quiet threads", in the engine: a chat
    /// quiet past the grace is stopped, its conversation kept for the next
    /// wake to resume. Never one mid-turn, at a prompt, with a send or
    /// pre-warm pending, or one a window shows; a busy one is looked at
    /// again after `AUTO_SUSPEND_RETRY`. A pre-warm nobody used is stopped
    /// after the grace even with the setting off.
    async fn suspend_quiet_chats(self: Arc<Self>) {
        loop {
            tokio::time::sleep(SUSPEND_POLL).await;
            let root = PathBuf::from(&self.config.data_root);
            let (enabled, grace) = tokio::task::spawn_blocking(move || crate::settings::auto_suspend(&root))
                .await
                .unwrap_or((true, Duration::from_secs(crate::wake::DEFAULT_GRACE_MINUTES * 60)));
            let now = Instant::now();
            // A retry that is due counts as none, so it goes, and an ended chat's with it.
            self.suspend_retry.locked().retain(|_, at| *at > now);
            // Read under the lock: what each chat is doing that the engine holds itself.
            let due: Vec<(String, ChatTarget, Option<String>, crate::wake::Busy)> = {
                let st = self.state.locked();
                st.sessions
                    .values()
                    .filter(|s| s.running() && matches!(s.body, Body::Pipe(_)))
                    .filter_map(|s| {
                        let chat = s.chat.clone()?;
                        let on = enabled || s.prewarm_unused;
                        let at = crate::wake::due_at(on, grace, &[Some(s.last_active)])?;
                        if at > now {
                            return None;
                        }
                        let shown =
                            s.teammate_id.is_none() && !s.prewarm_unused && st.conns.values().any(|c| c.thread_watches.contains_key(&chat.thread_id));
                        if shown {
                            return None;
                        }
                        Some((s.id.clone(), chat, s.teammate_id.clone(), chat_busy(s)))
                    })
                    .collect()
            };
            for (sid, chat, teammate, busy) in due {
                if self.suspend_retry.locked().get(&sid).is_some_and(|at| *at > now) {
                    continue;
                }
                match self.suspend_chat(&sid, &chat, teammate.as_deref(), busy, "quiet").await {
                    Ok(()) => {
                        self.suspend_retry.locked().remove(&sid);
                    }
                    Err(_) => {
                        self.suspend_retry.locked().insert(sid, now + crate::wake::AUTO_SUSPEND_RETRY);
                    }
                }
            }
        }
    }

    /// Stops the chat [sid] ([chat], a teammate's when [teammate]), its
    /// conversation kept for the next wake to resume, unless it is busy:
    /// [busy] as its session shows it, with what is asked of the operator and
    /// what waits on it added here. Err says why it was left running. [why]
    /// is what the log calls the chat: "quiet", or the reason it is stopped.
    async fn suspend_chat(
        self: &Arc<Self>,
        sid: &str,
        chat: &ChatTarget,
        teammate: Option<&str>,
        mut busy: crate::wake::Busy,
        why: &str,
    ) -> Result<(), &'static str> {
        let key = chat.session_key();
        let pane = crate::questions::pane_dir(chat);
        let asked = tokio::task::spawn_blocking(move || {
            let t = now_ms();
            crate::questions::pending(&pane, t).is_some() || crate::questions::pending_request(&pane, t).is_some()
        });
        busy.at_prompt |= asked.await.unwrap_or(true);
        busy.pending = self.wakes.waking(&key) || self.has_queued(chat);
        // A chat watching its background work (watch1) is working, never quiet.
        if why == "quiet" && !busy.working {
            let (eng, target, sid) = (self.clone(), chat.clone(), sid.to_string());
            busy.watching = tokio::task::spawn_blocking(move || {
                let cache = eng.chat_cache_of(&target).ok()?;
                let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                Some(chat_work::still_running(cache.fold(), &target.transcript(), &sid).is_some())
            })
            .await
            .ok()
            .flatten()
            .unwrap_or(false);
        }
        if let Some(blocked) = crate::wake::blocked_reason(busy) {
            // An upgrade asks every second; its own log says what it waits on.
            if why == "quiet" {
                log(format!("wake1: not suspending {key}: {blocked}"));
            }
            return Err(blocked);
        }
        log(format!("wake1: suspending the {why} chat {sid} for {key}"));
        self.terminate(sid).await;
        let st = self.state.locked();
        let given = key.workspace_dir.clone();
        self.announce_wake(&st, &given, chat, teammate, "asleep", None, json!({"suspended": true}));
        if teammate.is_none() {
            self.announce_chat(&st, &chat.thread_id);
        }
        Ok(())
    }

    /// Tells every connection watching [thread_id] that what its chat
    /// carries beside the messages moved: the question, the goal.
    fn announce_chat(&self, st: &State, thread_id: &str) {
        crate::chat_cache::wake(thread_id);
        let notice = json!({"type": "threadChatChanged", "threadId": thread_id});
        for conn in st.conns.values().filter(|c| c.thread_watches.contains_key(thread_id)) {
            conn.control(notice.clone());
        }
    }

    /// A turn sent from outside a window (slatectl, sendToThread, the phone,
    /// a relay): queued (queue2) while the chat is on a turn, so each turn
    /// has a span of its own, its start taken as it goes in; else sent now.
    async fn queue_or_deliver(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, sid: &str, record: &str, text: &str) -> Result<(), String> {
        if self.on_turn(target) && self.queue_turn(target, record, text) {
            return Ok(());
        }
        self.deliver_turn(workspace, target, sid, record, text, false).await
    }

    /// A turn that goes now, even mid-turn: into the reply in flight, as the
    /// queue box's Send now does (Claude Code takes it at its next step,
    /// Codex as a steer). Only a chat still launching has it queued, as no
    /// turn is there yet to join. True when it was queued.
    pub(super) async fn join_or_deliver(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        sid: &str,
        record: &str,
        text: &str,
    ) -> Result<bool, String> {
        if self.wakes.waking(&target.session_key()) && self.queue_turn(target, record, text) {
            return Ok(true);
        }
        self.deliver_turn(workspace, target, sid, record, text, true).await.map(|()| false)
    }

    /// The turns that put Claude Code chat [session] on [pick], and what it
    /// is on once they ran. No turns when it is on the pick already, when
    /// what it is on is not known (a teammate's chat, which a changed pick
    /// restarts), and when its CLI has not said it takes `/model` and
    /// `/effort` as turns: the pick then waits for the chat's next start.
    fn claude_switch(session: &Session, pick: &crate::providers::Pick) -> (Vec<String>, Option<crate::providers::Pick>) {
        let stays = || (Vec::new(), session.on.clone());
        let (Some(on), Body::Pipe(said)) = (&session.on, &session.body) else {
            return stays();
        };
        let turns = thread_chat::claude_switch(on, pick);
        if turns.is_empty() || thread_chat::claude_takes_switch(said.newest_first().map(|l| &l.bytes[..])) != Some(true) {
            return stays();
        }
        (turns, Some(pick.clone()))
    }

    /// Records [record] and writes [text] to the running chat [sid] as its
    /// next turn, its start checkpointed unless it joins the reply in flight
    /// ([now]).
    async fn deliver_turn(
        self: &Arc<Self>,
        workspace: &Path,
        target: &ChatTarget,
        sid: &str,
        record: &str,
        text: &str,
        now: bool,
    ) -> Result<(), String> {
        // upg1: every path to a new turn (a relay, the phone, a goal) waits for the upgrade.
        if self.holds_turn(target, now) {
            return self.hold_turn(target, record, text);
        }
        // From its record to the chat's turn opening, a relaunch waits.
        let _delivering = Delivering::new(self, sid);
        // The thread's pick as it stands now: a Codex turn carries it, and a
        // Claude Code or Slate chat between turns is moved to it ahead of this one.
        let (ws, t) = (workspace.to_path_buf(), target.clone());
        let pick = tokio::task::spawn_blocking(move || thread_chat::pick(&ws, &t)).await.unwrap_or_default();
        let (codex, claude) = (target.provider == "codex", matches!(target.provider.as_str(), "claude" | "slate"));
        // Send now joins the reply in flight where the provider steers
        // (steer1: Claude Code on stdin, Codex's turn/steer), which stays the
        // one turn and keeps its start.
        use crate::providers::Steer;
        let now = now && matches!(crate::providers::steer(&target.provider), Steer::Join | Steer::Native);
        let (joining, switch, thread) = {
            let st = self.state.locked();
            let session = st.sessions.get(sid);
            let open = session.and_then(|s| s.recorder.as_ref()).is_some_and(|r| r.turns().open);
            let switch = session.filter(|_| claude && !open).map(|s| Self::claude_switch(s, &pick));
            (now && open, switch, session.is_some_and(|s| s.teammate_id.is_none()))
        };
        // What the turn goes to the agent on, which its record names so the
        // chat can mark where it changed; unsaid for a turn that joins a
        // reply and for a teammate's, whose pick is its own record's.
        let on = match &switch {
            Some((_, on)) => on.clone(),
            None => (codex && thread && !joining).then(|| pick.clone()),
        };
        // An empty record is a turn the transcript does not keep: a kick-off.
        if !record.is_empty() {
            let record = on.as_ref().map_or_else(|| record.to_string(), |on| thread_chat::turn_record_on(record, on));
            threads::append_record(target, &record).map_err(|e| format!("transcript: {e}"))?;
        }
        if !joining {
            self.checkpoint_turn_start(workspace, target, record).await;
        }
        self.note_turn_source(&target.thread_id, record);
        // New work: what the agent last filed as finished no longer stands.
        if thread && !joining {
            self.shelf_turn_started(workspace, &target.thread_id).await;
            // A thread Stop all stopped counts against its outside agent's budget again.
            let (root, id) = (PathBuf::from(&self.config.data_root), target.thread_id.clone());
            if let Ok(Err(e)) = tokio::task::spawn_blocking(move || crate::outside_agents::resumed(&root, &id)).await {
                eprintln!("cs-engine: outside agents: could not mark a stopped thread running again: {e}");
            }
            let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
            if matches!(tokio::task::spawn_blocking(move || crate::thread_state::resumed(&ws, &id)).await, Ok(Ok(true))) {
                let given = workspace.to_string_lossy().into_owned();
                let st = self.state.locked();
                self.announce_thread(&st, &given, &target.thread_id);
            }
        }
        // A thread the operator made a coordinator (setCoordinator) or changed
        // the shipping setting of (setThreadShip) mid-thread is told so once,
        // at its next turn of its own; a steer waits for one.
        let owed = if thread && !joining {
            let (ws, id) = (workspace.to_path_buf(), target.thread_id.clone());
            tokio::task::spawn_blocking(move || thread_chat::owed(&ws, &id)).await.unwrap_or_default()
        } else {
            thread_chat::Owed::default()
        };
        let mut st = self.state.locked();
        let mut lines = Vec::new();
        if let Some(session) = st.sessions.get_mut(sid) {
            let open = session.recorder.as_ref().is_some_and(|r| r.turns().open);
            let joins = now && open;
            if let Some(recorder) = session.recorder.as_ref().filter(|_| !joins) {
                recorder.turn_started(None);
            }
            // The transcript keeps the operator's words; the agent gets the
            // briefing ahead of the first ones.
            let briefing = session.briefing.take();
            match session.codex.as_mut().filter(|_| codex) {
                Some(codex) => {
                    let turn = thread_chat::codex_turn(pick, thread_chat::owed_turn(briefing, owed, text));
                    lines = if joins { codex.steer(turn).write } else { codex.turn(turn).write };
                }
                None => {
                    // `/model` and `/effort` go in first; the recorder is told, so their answers end no turn.
                    if let Some((switch, on)) = switch.filter(|(switch, _)| !open && !switch.is_empty()) {
                        if let Some(recorder) = &session.recorder {
                            recorder.switching(switch.len());
                        }
                        session.on = on;
                        lines.extend(switch);
                    }
                    let words = thread_chat::owed_turn(briefing, owed, text);
                    lines.push(threads::claude_user_turn(&words));
                }
            }
        }
        for line in lines {
            self.input(&mut st, sid, line.as_bytes());
        }
        Ok(())
    }

    async fn stop_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let sid = self.live_chat(&target);
        let mut st = self.state.locked();
        let Some(sid) = sid else {
            let why = "the thread's chat is not running";
            self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, why));
            return;
        };
        // Claude and Codex are asked to stop over the pipe and stay up; a
        // Grok turn is its process, so stopping it ends the process. An
        // Antigravity turn is asked with `session/cancel`, and its process
        // ended only when no answer comes.
        let mut lines = Vec::new();
        if let Some(session) = st.sessions.get_mut(&sid) {
            if let Some(recorder) = &session.recorder {
                recorder.stopped();
            }
            // A question up for the stopped turn is taken down.
            session.approvals.stop_asking();
            match session.codex.as_mut() {
                Some(codex) => lines = codex.interrupt().write,
                None if target.takes_stdin_turns() => {
                    lines.push(team::claude_interrupt(SEQ.fetch_add(1, Ordering::SeqCst)));
                }
                None => match session.acp.as_mut().and_then(|acp| acp.cancel()) {
                    Some(cancel) => {
                        lines.push(cancel);
                        self.end_unless_cancelled(&sid);
                    }
                    None => {
                        let (engine, sid) = (self.clone(), sid.clone());
                        tokio::spawn(async move { engine.terminate(&sid).await });
                    }
                },
            }
        }
        for line in lines {
            self.input(&mut st, &sid, line.as_bytes());
        }
        self.reply(&st, cid, ok(&rid));
    }

    /// An Antigravity turn sent `session/cancel`: its process [sid] is
    /// ended when no `cancelled` answer closed the turn within
    /// [ACP_CANCEL_WAIT], and the transcript then gets the stand-in stop line.
    fn end_unless_cancelled(self: &Arc<Self>, sid: &str) {
        let (engine, sid) = (self.clone(), sid.to_string());
        tokio::spawn(async move {
            tokio::time::sleep(ACP_CANCEL_WAIT).await;
            let answered = {
                let st = engine.state.locked();
                st.sessions.get(&sid).is_none_or(|s| !s.running() || s.acp.as_ref().is_none_or(|acp| acp.done()))
            };
            if !answered {
                log(format!("an Antigravity turn did not answer session/cancel in {}s, so its process is ended", ACP_CANCEL_WAIT.as_secs()));
                engine.terminate(&sid).await;
            }
        });
    }

    /// [target]'s `Workflow` runs as its chat stands, files unread.
    fn workflow_runs_of(&self, target: &ChatTarget) -> crate::workflow_runs::WorkflowRuns {
        self.chat_cache_of(target).map(|cache| cache.lock().unwrap_or_else(|e| e.into_inner()).fold().workflows().clone()).unwrap_or_default()
    }

    /// The chat a Workflows request names: a teammate's with `teammateId`
    /// (wf2), else the thread's.
    async fn workflow_chat_target(&self, m: &Map<String, Value>) -> Result<ChatTarget, (&'static str, String)> {
        let Some(id) = m.get("teammateId").and_then(Value::as_str).map(String::from) else {
            return self.chat_target(m).await;
        };
        let (_, ws) = self.team_workspace(m).await?;
        let (w, mate) = (ws.clone(), id.clone());
        let target = tokio::task::spawn_blocking(move || {
            let roster = team::read_team(&w).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
            let t = roster.iter().find(|t| t.id == mate).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {mate}")))?;
            Ok(team::chat_target(&w, t))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())))?;
        Ok(self.teammate_shown(&ws, &id, target))
    }

    /// Stop on a Workflows card: `stop_task` for the run's task, written to
    /// the chat's stdin, and the run shown stopped at once.
    async fn stop_workflow(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let run = m.get("runId").and_then(Value::as_str).unwrap_or_default().to_string();
        let target = match self.workflow_chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let (eng, t, r) = (self.clone(), target.clone(), run.clone());
        let task = tokio::task::spawn_blocking(move || eng.workflow_runs_of(&t).running_task(&r)).await.ok().flatten();
        let sid = self.live_chat(&target);
        let mut st = self.state.locked();
        let (Some(sid), Some(task)) = (sid.filter(|_| target.takes_stdin_turns()), task) else {
            let why = "the run is not working in a running Claude Code chat";
            self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, why));
            return;
        };
        let line = crate::workflow_runs::stop_task_line(SEQ.fetch_add(1, Ordering::SeqCst), &task);
        self.input(&mut st, &sid, line.as_bytes());
        crate::workflow_runs::mark_stopped(&target.transcript(), &run);
        self.reply(&st, cid, ok(&rid));
    }

    /// Stop on one sub-agent: `stop_task` for its task, written to the chat's
    /// stdin. The CLI's own report of its end is what shows it stopped.
    async fn stop_sub_agent(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let agent = m.get("agentId").and_then(Value::as_str).unwrap_or_default().to_string();
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let (eng, t) = (self.clone(), target.clone());
        let task = tokio::task::spawn_blocking(move || {
            let cache = eng.chat_cache_of(&t).ok()?;
            let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
            cache.fold().sub_agent_task(&agent)
        })
        .await
        .ok()
        .flatten();
        let sid = self.live_chat(&target);
        let mut st = self.state.locked();
        let (Some(sid), Some(task)) = (sid.filter(|_| target.takes_stdin_turns()), task) else {
            let why = "the agent is not working in a running Claude Code chat";
            self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, why));
            return;
        };
        let line = crate::workflow_runs::stop_task_line(SEQ.fetch_add(1, Ordering::SeqCst), &task);
        self.input(&mut st, &sid, line.as_bytes());
        self.reply(&st, cid, ok(&rid));
    }

    /// A workflow agent's drill-in: its task and its transcript as messages.
    async fn workflow_agent(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let text = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or_default().to_string();
        let (run, agent) = (text("runId"), text("agentId"));
        let answer = match self.workflow_chat_target(m).await {
            Err(e) => Err(e),
            Ok(target) => {
                let eng = self.clone();
                tokio::task::spawn_blocking(move || {
                    let dir = eng.workflow_runs_of(&target).dir_of(&run);
                    let detail = dir.and_then(|dir| crate::workflow_runs::agent_detail(&dir, &agent));
                    let Some(Value::Object(mut d)) = detail else {
                        return Err((ERROR_BAD_REQUEST, "that agent's transcript cannot be read".to_string()));
                    };
                    d.insert("type".into(), json!("workflowAgent"));
                    d.insert("runId".into(), json!(run));
                    d.insert("agentId".into(), json!(agent));
                    Ok(Value::Object(d))
                })
                .await
                .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The operator's answer to a tool use the thread's chat waits on. An
    /// allow for good is kept in the workspace's file as well.
    async fn answer_approval(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let flag = |key: &str| m.get(key).and_then(Value::as_bool).unwrap_or(false);
        let request_id = m.get("requestId").and_then(Value::as_str).unwrap_or_default();
        // A teammate's chat (an outside agent's among them) by its teammate, else a thread's.
        let found = if m.get("teammateId").and_then(Value::as_str).is_some_and(|id| !id.is_empty()) {
            self.teammate_chat(m, true).await.map(|(_, _, _, sid)| sid)
        } else {
            self.chat_target(m).await.map(|target| self.live_chat(&target))
        };
        let sid = match found {
            Ok(sid) => sid,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let remembered = {
            let mut st = self.state.locked();
            let (allow, remember) = (flag("allow"), flag("remember"));
            let settled = sid.as_ref().and_then(|sid| st.sessions.get_mut(sid)).and_then(|s| s.settle_approval(request_id, allow, remember));
            let (Some(sid), Some(settled)) = (sid, settled) else {
                let why = "the chat is not waiting on that";
                self.reply(&st, cid, coded_error(&rid, ERROR_CHAT_UNAVAILABLE, why));
                return;
            };
            for line in &settled.lines {
                self.input(&mut st, &sid, line.as_bytes());
            }
            self.reply(&st, cid, ok(&rid));
            settled.remembered
        };
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
        if let (Some(tool), Ok(workspace)) = (remembered, threads::known_workspace(&root, dir)) {
            let _ = tokio::task::spawn_blocking(move || crate::tool_approvals::remember(&workspace, &tool)).await;
        }
    }

    /// The workspace's end of a chat's pane for as long as session [sid]
    /// runs: what the agent's tools leave there for the app is applied here.
    fn serve_pane(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, sid: &str) {
        self.serve_browser(given, workspace, target, sid);
        let (eng, given, workspace) = (self.clone(), given.to_string(), workspace.to_path_buf());
        let (target, sid) = (target.clone(), sid.to_string());
        tokio::spawn(async move {
            let pane = crate::questions::pane_dir(&target);
            let per_turn = crate::providers::per_turn(&target.provider);
            let announce = |eng: &Arc<Self>| {
                let st = eng.state.locked();
                eng.announce_chat(&st, &target.thread_id);
            };
            // The turn endings acted on, and when the goal's next prompt is due.
            let (mut seen, mut due) = (0u64, None::<Instant>);
            // When an idle Claude chat is compacted, and whether the turn running is that compaction.
            let (mut compact_due, mut compacting) = (None::<Instant>, false);
            // The start of the last turn seen running, and of the last whose
            // ending a sub-thread's coordinator was told of.
            let (mut open_since, mut told_for) = (0i64, 0i64);
            let mut nudged = eng.pane_nudges.subscribe();
            loop {
                let (running, turns) = {
                    let st = eng.state.locked();
                    let session = st.sessions.get(&sid);
                    let running = session.is_some_and(Session::running);
                    // A turn's process is read once more after it ends.
                    let turns = session.filter(|_| running || per_turn).and_then(|s| s.recorder.as_ref()).map(|r| r.turns());
                    (running, turns.unwrap_or_default())
                };
                let (dir, id) = (pane.clone(), target.thread_id.clone());
                let closed = tokio::task::spawn_blocking(move || {
                    let closed = crate::goal::take_update(&dir, &id, now_ms());
                    // A goal whose chat has gone waits for the operator.
                    closed | (!running && !per_turn && crate::goal::pause_orphan(&dir))
                });
                if closed.await.unwrap_or(false) {
                    announce(&eng);
                }
                if turns.open {
                    due = None;
                    compact_due = None;
                    open_since = turns.started_ms;
                } else if turns.ended != seen {
                    // Main mode: the turn's commits go into the base before anything else runs.
                    let (ws, id) = (workspace.clone(), target.thread_id.clone());
                    let merged = tokio::task::spawn_blocking(move || crate::main_mode::after_turn(&ws, &id)).await.unwrap_or_default();
                    if !merged.is_empty() {
                        announce(&eng);
                    }
                    // A conflict goes back to the agent as its next turn, ahead of the goal and the queue.
                    let handed = match crate::main_mode::hand_off(&merged).filter(|_| running) {
                        Some(note) => eng.relay_turn(&workspace, &target, &sid, &note).await.is_ok(),
                        None => false,
                    };
                    // A sub-thread's work goes into its coordinator's branch, a
                    // conflict goes back to it as its next turn, and a turn that
                    // ended without a report has one sent for it.
                    let sent_back = if turns.started_ms > 0 && turns.started_ms != told_for {
                        told_for = turns.started_ms;
                        let ending = if turns.failed { Ending::Failed } else { Ending::Ended };
                        eng.sub_thread_turn_ended(&given, &workspace, &target, turns.started_ms, ending).await
                    } else {
                        false
                    };
                    let handed = handed || sent_back;
                    // Room to press Pause.
                    due = (!handed).then(|| Instant::now() + GOAL_CONTINUE_DELAY);
                    // The compaction's own ending arms nothing: the conversation is small again.
                    compact_due = if std::mem::take(&mut compacting) || target.provider != "claude" || handed {
                        None
                    } else {
                        thread_chat::idle_compaction_delay(&turns).map(|after| Instant::now() + after)
                    };
                    // The operator's queued turn is the next one, ahead of the goal's prompt.
                    if running && !per_turn && !handed && eng.drain_queue(&given, &workspace, &target).await {
                        due = None;
                        compact_due = None;
                    }
                }
                seen = turns.ended;
                // Never while an upgrade waits (upg1): nobody asked for it, so it is not queued.
                if running && !turns.open && due.is_none() && !eng.upgrade_pending() && compact_due.is_some_and(|at| Instant::now() >= at) {
                    compact_due = None;
                    compacting = true;
                    // The operator asked for nothing, so its ending is no news.
                    if let Some(s) = eng.state.locked().sessions.get_mut(&sid) {
                        s.quiet_turn = true;
                    }
                    let now = threads::dart_utc_now();
                    let record = threads::relay_turn_line(&target.provider, CLAUDE_COMPACT, &now);
                    if eng.deliver_turn(&workspace, &target, &sid, &record, CLAUDE_COMPACT, false).await.is_err() {
                        compacting = false;
                    }
                    announce(&eng);
                }
                // A queued turn still waiting goes before the goal does.
                if running && due.is_some_and(|at| Instant::now() >= at) && eng.has_queued(&target) {
                    due = None;
                }
                if running && due.is_some_and(|at| Instant::now() >= at) {
                    due = None;
                    let dir = pane.clone();
                    let next = tokio::task::spawn_blocking(move || crate::goal::after_turn(&dir, turns.failed, now_ms()));
                    match next.await {
                        Ok(crate::goal::Next::Continue(prompt)) => {
                            let now = threads::dart_utc_now();
                            let record = threads::relay_turn_line(&target.provider, &prompt, &now);
                            let _ = eng.deliver_turn(&workspace, &target, &sid, &record, &prompt, false).await;
                            announce(&eng);
                        }
                        Ok(crate::goal::Next::Paused) => announce(&eng),
                        _ => {}
                    }
                }
                let (dir, ws, id) = (pane.clone(), workspace.clone(), target.thread_id.clone());
                let filed = tokio::task::spawn_blocking(move || {
                    let asked = crate::thread_state::take(&dir, &id)?;
                    let filed = crate::thread_state::apply(&ws, &id, &asked).ok();
                    Some((filed == Some(true), asked.state == "needs_you"))
                })
                .await
                .ok()
                .flatten();
                // Asked now, whether or not the note says what an earlier one did.
                if filed == Some((true, true)) {
                    eng.shelf_wanted(&given, &workspace, &target.thread_id, "needsYou").await;
                }
                // `name_branch` renamed the thread's branch: its rows read it again.
                let named = std::fs::remove_file(pane.join(crate::mcp_server::BRANCH_NAMED_FLAG)).is_ok();
                let title_named = std::fs::remove_file(pane.join(crate::mcp_server::THREAD_NAMED_FLAG)).is_ok();
                if filed.is_some_and(|(filed, _)| filed) || named || title_named {
                    let st = eng.state.locked();
                    eng.announce_thread(&st, &given, &target.thread_id);
                }
                if running {
                    eng.serve_repo_request(&given, &workspace, &target).await;
                    eng.serve_cli(&given, &workspace, &target).await;
                }
                // One read after the exit takes what the last turn left.
                if !running {
                    // A repo asked for just before the process went is still added, and the result written.
                    eng.serve_repo_request(&given, &workspace, &target).await;
                    // A turn seen running whose process went before it ended: its coordinator still hears.
                    if open_since > told_for {
                        eng.sub_thread_turn_ended(&given, &workspace, &target, open_since, Ending::Stopped).await;
                    }
                    // A queued turn is the next turn, which carries the goal on;
                    // a chat that went with turns queued starts again for them.
                    if !eng.drain_queue(&given, &workspace, &target).await && per_turn {
                        eng.continue_goal(&given, &workspace, &target, turns.failed).await;
                    }
                    return;
                }
                // The poll finds everything; a nudge only brings the next read forward.
                tokio::select! {
                    _ = tokio::time::sleep(PANE_POLL) => {}
                    _ = nudged.changed() => {}
                }
            }
        });
    }

    /// A goal's next prompt for a chat that is a process per turn, whose
    /// turn has just ended: after the same wait, as a turn of its own,
    /// unless the operator got there first.
    async fn continue_goal(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, failed: bool) {
        let pane = crate::questions::pane_dir(target);
        let key = target.session_key();
        let dir = pane.clone();
        let pursuing = tokio::task::spawn_blocking(move || crate::goal::read(&dir).is_some_and(|g| g.pursuing()));
        if pursuing.await.unwrap_or(false) {
            tokio::time::sleep(GOAL_CONTINUE_DELAY).await;
        }
        // A turn the operator started meanwhile carries the goal on itself,
        // and one they queued goes first.
        if self.live_chat(target).is_some() || self.has_queued(target) {
            return;
        }
        let dir = pane.clone();
        let next = tokio::task::spawn_blocking(move || crate::goal::after_turn(&dir, failed, now_ms())).await.unwrap_or(crate::goal::Next::Rest);
        let mut moved = next != crate::goal::Next::Rest;
        if let crate::goal::Next::Continue(prompt) = next {
            let record = threads::relay_turn_line(&target.provider, &prompt, &threads::dart_utc_now());
            if self.grok_turn(given, workspace, target, &record, &prompt).await.is_ok() {
                let st = self.state.locked();
                return self.announce_chat(&st, &target.thread_id);
            }
            let _ = tokio::task::spawn_blocking(move || crate::goal::pause_orphan(&pane)).await;
            moved = true;
        }
        self.per_turn_chats.locked().remove(&key);
        if moved {
            let st = self.state.locked();
            self.announce_chat(&st, &target.thread_id);
        }
    }

    /// A repo request the engine settles without the operator: the repo the
    /// agent asked for goes straight on the thread, linked to the workspace
    /// first when it is not, as the operator never wants to be asked. A
    /// project to make always waits for the operator's answer (the card
    /// readThreadChat carries): an agent never makes one on its own.
    async fn serve_repo_request(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget) {
        let pane = crate::questions::pane_dir(target);
        let found =
            tokio::task::spawn_blocking(move || crate::repo_requests::pending(&pane, now_ms()).filter(|r| !r.new_project)).await.ok().flatten();
        let Some(request) = found else { return };
        // A send from here waits for the relaunch the request may bring.
        let _changing = self.begin_repo_change(&target.thread_id);
        let pane = crate::questions::pane_dir(target);
        let Some(_hold) = self.hold_repo_request(&pane, &request.id) else { return };
        // An answer may have settled it between the read and the hold.
        let dir = pane.clone();
        let waiting = tokio::task::spawn_blocking(move || crate::repo_requests::pending(&dir, now_ms()))
            .await
            .ok()
            .flatten()
            .is_some_and(|r| r.id == request.id);
        if waiting {
            let pick = RepoPick { path: request.repo.clone(), linked: request.linked, always: false, auto: true, anywhere: request.anywhere };
            self.apply_repo_request(given, workspace, target, &request.id, pick).await;
        }
    }

    /// The operator's answer to the repo the thread's agent asked for:
    /// no, or yes to the one proposed or to another it could have.
    async fn answer_repo_request(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let done = self.settle_repo_request(m).await;
        let st = self.state.locked();
        match done {
            Ok((thread, outcome, new_project)) => {
                self.announce_chat(&st, &thread);
                self.reply(&st, cid, with_id(repo_request_answered(&thread, &outcome, new_project), &rid));
            }
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// Holds request [id] of [pane] as being answered, so a second answer
    /// meanwhile is refused rather than overwriting the first one's result.
    fn hold_repo_request(self: &Arc<Self>, pane: &Path, id: &str) -> Option<RepoRequestHold> {
        let key = format!("{}\n{id}", pane.display());
        let fresh = self.answering_repo_requests.locked().insert(key.clone());
        fresh.then(|| RepoRequestHold { engine: self.clone(), key })
    }

    async fn settle_repo_request(
        self: &Arc<Self>,
        m: &Map<String, Value>,
    ) -> Result<(String, crate::repo_requests::Outcome, bool), (&'static str, String)> {
        let refused = |why: &str| (ERROR_CHAT_UNAVAILABLE, why.to_string());
        let target = self.chat_target(m).await?;
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let flag = |key: &str| m.get(key).and_then(Value::as_bool).unwrap_or(false);
        let given = field("workspaceDir");
        let root = PathBuf::from(&self.config.data_root);
        let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let pane = crate::questions::pane_dir(&target);
        // Held before the request is read, so it is still waiting once held.
        let _hold = self.hold_repo_request(&pane, &field("requestId")).ok_or_else(|| refused("that request is already being answered"))?;
        let dir = pane.clone();
        let request = tokio::task::spawn_blocking(move || crate::repo_requests::pending(&dir, now_ms()))
            .await
            .ok()
            .flatten()
            .filter(|r| r.id == field("requestId"))
            .ok_or_else(|| refused("that request is no longer waiting"))?;
        if !flag("accept") {
            let outcome = crate::repo_requests::Outcome { status: "declined", repo: request.repo.clone(), ..Default::default() };
            let (id, written) = (request.id.clone(), outcome.clone());
            tokio::task::spawn_blocking(move || crate::repo_requests::resolve(&pane, &id, &written, now_ms()))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
                .map_err(|e| refused(&e))?;
            return Ok((target.thread_id, outcome, request.new_project));
        }
        if request.new_project {
            let add = m.get("addToThread").and_then(Value::as_bool).unwrap_or(request.add_to_thread);
            // The operator may have named it otherwise.
            let name = Some(field("name")).filter(|n| !n.is_empty()).unwrap_or_else(|| request.repo.clone());
            let outcome = self.apply_project_request(&given, &workspace, &target, &request, &name, add).await;
            return Ok((target.thread_id, outcome, true));
        }
        // Only what the relay matched against the workspace may be picked.
        let path = Some(field("repo")).filter(|r| !r.is_empty()).unwrap_or_else(|| request.repo.clone());
        let linked = request.offers(&path).ok_or_else(|| (ERROR_BAD_REQUEST, format!("{path} is not a repo this request offers")))?;
        // A folder from outside the workspace is only ever the one the agent named.
        let anywhere = request.anywhere && path == request.repo;
        let pick = RepoPick { path, linked, always: flag("alwaysAllow"), auto: false, anywhere };
        let outcome = self.apply_repo_request(&given, &workspace, &target, &request.id, pick).await;
        Ok((target.thread_id, outcome, false))
    }

    /// Puts [pick] on the thread, links it to the workspace first when it is
    /// not, and writes what came of it where the asking tool waits. A chat
    /// that stays up is relaunched once its turn ends, so its launch carries
    /// the new folder.
    async fn apply_repo_request(
        self: &Arc<Self>,
        given: &str,
        workspace: &Path,
        target: &ChatTarget,
        request_id: &str,
        pick: RepoPick,
    ) -> crate::repo_requests::Outcome {
        let root = PathBuf::from(&self.config.data_root);
        let sid = self.chat_briefed_at_launch(target);
        let relaunch = sid.is_some();
        let pane = crate::questions::pane_dir(target);
        let (dir, id, request) = (given.to_string(), target.thread_id.clone(), request_id.to_string());
        let ws = workspace.to_path_buf();
        let lost = crate::repo_requests::Outcome { status: "failed", repo: pick.path.clone(), ..Default::default() };
        let (added, outcome) = tokio::task::spawn_blocking(move || {
            let mut outcome =
                crate::repo_requests::Outcome { status: "failed", repo: pick.path.clone(), auto_approved: pick.auto, ..Default::default() };
            let cut = (|| {
                // The picker's own route and guards (anyf1): off-limits folders, .git and bare
                // repos refused, an unreadable repo never initialised, the thread checked before
                // anything on disk changes. The agent named the folder on purpose, so one that
                // is no git repo is made one without asking (initialise).
                if pick.anywhere {
                    let body = worktrees::add_picked_folder_to_thread(&root, &dir, &id, &pick.path, true, None, None).map_err(|(_, why)| why)?;
                    outcome.initialised = body["initialised"] == Value::Bool(true);
                    outcome.repo = body["folder"].as_str().map_or_else(|| pick.path.clone(), str::to_string);
                    return Ok(body);
                }
                // Added without asking, so never the home folder or one holding the app's data.
                if pick.auto && crate::folder_rename::holds_app_data_or_is_home(&root, &pick.path) {
                    return Err(format!("{} is the home folder or holds the app's own files, so it is not added to a thread", pick.path));
                }
                if !pick.linked {
                    let mut folders: Vec<Value> = crate::workspaces::folders(&root, &ws).into_iter().map(Value::String).collect();
                    folders.push(pick.path.clone().into());
                    let change = crate::workspaces::Change { folders: Some(folders), ..Default::default() };
                    crate::workspaces::update(&root, &dir, change).map_err(|(_, why)| why)?;
                    outcome.newly_linked = true;
                }
                let body = worktrees::add_repo_to_thread(&root, &dir, &id, &pick.path).map_err(|(_, why)| why)?;
                if pick.always {
                    let _ = threads::update_thread(&ws, &id, |r| {
                        threads::edited(r, |m| {
                            m.insert("auto_add_repos".into(), true.into());
                        })
                    });
                }
                Ok::<Value, String>(body)
            })();
            let line = match cut {
                Ok(body) => {
                    let of = |key: &str| body["worktree"][key].as_str().unwrap_or_default().to_string();
                    outcome.status = "added";
                    outcome.branch = of("branch");
                    outcome.worktree_path = of("path");
                    outcome.relaunch = relaunch;
                    outcome.notice_branch = match outcome.branch.as_str() {
                        "" => worktrees::thread_branch_for(&body["thread"]),
                        on => on.to_string(),
                    };
                    let leaf = Path::new(&pick.path).file_name().map(|n| n.to_string_lossy().into_owned());
                    let place = match outcome.worktree_path.as_str() {
                        "" => pick.path.clone(),
                        path => format!("{path} on branch {}", outcome.branch),
                    };
                    Some(format!("{} is now on this thread at {place}, continue.", leaf.unwrap_or_default()))
                }
                Err(why) => {
                    outcome.detail = Some(why);
                    None
                }
            };
            let _ = crate::repo_requests::resolve(&pane, &request, &outcome, now_ms());
            (line, outcome)
        })
        .await
        .unwrap_or((None, lost));
        {
            let st = self.state.locked();
            self.announce_thread(&st, given, &target.thread_id);
            self.announce_chat(&st, &target.thread_id);
        }
        if let (Some(line), Some(sid)) = (added, sid) {
            self.relaunch_with_repo(given, workspace, target, sid, line);
        }
        outcome
    }

    /// Makes the project a `create_project` asked for, as [name] (the
    /// operator's, else the agent's), and with [add] puts it on the thread;
    /// what came of it is written where the asking tool waits, and a chat
    /// that stays up is relaunched as for an added repo.
    async fn apply_project_request(
        self: &Arc<Self>,
        given: &str,
        workspace: &Path,
        target: &ChatTarget,
        request: &crate::repo_requests::Request,
        name: &str,
        add: bool,
    ) -> crate::repo_requests::Outcome {
        let root = PathBuf::from(&self.config.data_root);
        let sid = self.chat_briefed_at_launch(target);
        let relaunch = sid.is_some();
        let pane = crate::questions::pane_dir(target);
        let (dir, id) = (given.to_string(), target.thread_id.clone());
        let (request, name, is_mod) = (request.id.clone(), name.to_string(), request.is_mod);
        let lost = crate::repo_requests::Outcome { status: "failed", repo: name.trim().to_string(), ..Default::default() };
        let mod_space_root = root.clone();
        let (added, outcome) = tokio::task::spawn_blocking(move || {
            let make = if is_mod { crate::repo_requests::create_mod_project } else { crate::repo_requests::create_project };
            let (outcome, line) = make(&root, &dir, &id, &name, add, relaunch);
            let _ = crate::repo_requests::resolve(&pane, &request, &outcome, now_ms());
            (line, outcome)
        })
        .await
        .unwrap_or((None, lost));
        // The app lists the Mod Space, or the mod's new folder in it.
        if is_mod && outcome.status != "failed" {
            if let Ok(Some(space)) = tokio::task::spawn_blocking(move || crate::mod_space::find(&mod_space_root)).await {
                self.tell_workspaces_changed(&space.workspace_dir.to_string_lossy());
            }
        }
        {
            let st = self.state.locked();
            self.announce_thread(&st, given, &target.thread_id);
            self.announce_chat(&st, &target.thread_id);
        }
        if let (Some(line), Some(sid)) = (added, sid) {
            self.relaunch_with_repo(given, workspace, target, sid, line);
        }
        outcome
    }

    /// Relaunches chat [sid] once its asking turn ends, so its launch carries
    /// the repo just put on the thread, and tells it [line]. The relaunch is
    /// a wake (wake1) with [line] its first send: a send made while the chat
    /// is ended and started again waits behind it and goes to the new chat,
    /// where it went to the one being ended and was lost. An idle chat's
    /// relaunch is begun before this returns, so before the add is answered.
    fn relaunch_with_repo(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, sid: String, line: String) {
        let (eng, given, workspace, target) = (self.clone(), given.to_string(), workspace.to_path_buf(), target.clone());
        let record = threads::relay_turn_line(&target.provider, &line, &threads::dart_utc_now());
        let relay = WakeSend { client_id: None, accepted: Instant::now(), turn: WakeTurn::Thread { record, text: line, now: false } };
        if self.live_chat(&target).as_deref() != Some(sid.as_str()) {
            return;
        }
        let key = target.session_key();
        // From here every send waits behind the relay for the chat started
        // again, however many and however soon after: none goes to the chat
        // about to be ended, where it would be lost with it.
        let began = self.wakes.relaunch(&key, relay, self.busy_chat(&sid));
        if began == crate::wake::Relaunch::Joined {
            return;
        }
        tokio::spawn(async move {
            // The asking turn ends first (the tool's answer tells the agent
            // to), and a launch in flight hands its turns over, to the chat
            // they were sent to before the change.
            if began == crate::wake::Relaunch::Held {
                while !eng.wakes.promote(&key, eng.busy_chat(&sid)) {
                    tokio::time::sleep(PANE_POLL).await;
                }
            }
            // A turn begun just before the relaunch was: it ends first.
            while eng.busy_chat(&sid) {
                tokio::time::sleep(PANE_POLL).await;
            }
            // Gone meanwhile (stopped, or ended on its own): the sends held go to a chat started for them.
            if eng.live_chat(&target).as_deref() == Some(sid.as_str()) {
                eng.terminate(&sid).await;
            }
            eng.clone().wake(given, workspace, target.clone(), None, false).await;
            let st = eng.state.locked();
            eng.announce_chat(&st, &target.thread_id);
        });
    }

    /// The operator's hand on a thread's goal: set, pause, resume, reword
    /// or clear it. A new goal and a resumed one go to the agent as a turn.
    async fn set_goal(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let done = self.change_goal(m).await;
        let st = self.state.locked();
        match done {
            Ok(thread) => {
                self.announce_chat(&st, &thread);
                self.reply(&st, cid, ok(&rid));
            }
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// `mergeIntoThread` (tmrg1): each base merged into the thread's branch in
    /// its worktrees. A conflict changes nothing; an idle live agent is handed
    /// it as a turn, and otherwise the instruction goes back to the client.
    /// chatInfo: what the thread's chat last said about itself.
    async fn chat_info(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                return self.reply(&st, cid, coded_error(&rid, code, &e));
            }
        };
        let eng = self.clone();
        let claude = target.provider == "claude";
        let body = tokio::task::spawn_blocking(move || {
            let (init, account, todos) = match eng.chat_cache_of(&target) {
                Ok(cache) => {
                    let cache = cache.lock().unwrap_or_else(|e| e.into_inner());
                    (
                        claude.then(|| cache.slash_init_json().cloned()).flatten(),
                        claude.then(|| cache.account().cloned()).flatten(),
                        cache.todos().to_vec(),
                    )
                }
                Err(_) => (None, None, Vec::new()),
            };
            let home = ["HOME", "USERPROFILE"].iter().find_map(|k| std::env::var_os(k).filter(|v| !v.is_empty())).map(PathBuf::from);
            let mut info = crate::chat::slash::info_json(init.as_ref(), home.as_deref().filter(|_| claude));
            if let Some(account) = account {
                info["account"] = crate::chat::slash::account_json(&account);
            }
            info["todos"] = todos.into_iter().map(|(text, status)| json!({"text": text, "status": status})).collect();
            info
        })
        .await
        .unwrap_or_else(|_| crate::chat::slash::info_json(None, None));
        let st = self.state.locked();
        self.reply(&st, cid, with_id(msg(body), &rid));
    }

    /// Asks the thread's Codex [asks] in order: its running app-server when
    /// the chat is up, a short-lived one in [cwd] otherwise. One answer per ask.
    async fn ask_codex(
        self: &Arc<Self>,
        live: Option<&str>,
        executable: String,
        cwd: String,
        asks: Vec<crate::codex_ask::Ask>,
    ) -> Result<Vec<Result<Value, String>>, String> {
        const BUDGET: Duration = Duration::from_secs(45);
        let Some(sid) = live else {
            let asked = tokio::task::spawn_blocking(move || crate::codex_ask::one_shot(&executable, &cwd, &asks, BUDGET));
            return asked.await.map_err(|e| e.to_string())?;
        };
        let mut answers = Vec::new();
        for (method, params) in asks {
            let (reply, answer) = tokio::sync::oneshot::channel();
            {
                let mut st = self.state.locked();
                let line = st
                    .sessions
                    .get_mut(sid)
                    .and_then(|s| s.codex.as_mut())
                    .and_then(|codex| codex.ask(method, params, reply))
                    .ok_or("the chat is still starting")?;
                self.input(&mut st, sid, line.as_bytes());
            }
            answers.push(match tokio::time::timeout(BUDGET, answer).await {
                Ok(Ok(answer)) => answer,
                Ok(Err(_)) => Err("the chat ended".to_string()),
                Err(_) => Err("codex did not answer".to_string()),
            });
        }
        Ok(answers)
    }

    /// codexInfo, renameCodexThread and signOutChat: the slash commands that
    /// ask the thread's CLI something outside a turn. None is a plain ok.
    async fn codex_command(self: &Arc<Self>, kind: &str, m: &Map<String, Value>) -> Result<Option<Value>, (&'static str, String)> {
        let unavailable = |why: String| (ERROR_CHAT_UNAVAILABLE, why);
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
        let workspace = threads::known_workspace(&root, dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
        let live = self.live_chat(&target);
        if kind == "signOutChat" && target.provider == "claude" {
            let (root, ws, thread) = (root.clone(), workspace.clone(), target.thread_id.clone());
            let signed_out = tokio::task::spawn_blocking(move || {
                let claude = crate::providers::get("claude").and_then(|p| p.resolve());
                let claude = claude.ok_or("Claude Code is not installed on this machine")?;
                // The account the thread is on, not the system login.
                let account = crate::harness_account_hub::launch_account(&root, "claude", &ws, &thread, None);
                let run = std::process::Command::new(claude)
                    .args(["auth", "logout"])
                    .envs(account.env)
                    .stdin(std::process::Stdio::null())
                    .output()
                    .map_err(|e| format!("could not run claude ({:?})", e.kind()))?;
                if run.status.success() {
                    return Ok(());
                }
                let said = String::from_utf8_lossy(&run.stderr).trim().to_string();
                Err(if said.is_empty() { format!("exit code {}", run.status.code().unwrap_or(-1)) } else { said })
            });
            signed_out.await.map_err(|e| unavailable(e.to_string()))?.map_err(unavailable)?;
            if let Some(sid) = live {
                self.terminate(&sid).await;
            }
            return Ok(None);
        }
        if target.provider != "codex" {
            return Err((ERROR_BAD_REQUEST, "this chat is not running Codex".into()));
        }
        let (ws, t) = (workspace.clone(), target.clone());
        let data_root = PathBuf::from(&self.config.data_root);
        let (launch, stored) = tokio::task::spawn_blocking(move || {
            let launch = thread_chat::codex_launch(&data_root, &ws, &t, &thread_chat::Wired::default())?;
            Ok::<_, String>((launch, thread_chat::stored_session(&ws, &t)))
        })
        .await
        .map_err(|e| unavailable(e.to_string()))?
        .map_err(unavailable)?;
        // A running server has the conversation open; a short-lived one is told which to open.
        let open: Option<String> = live.as_ref().and_then(|sid| {
            let st = self.state.locked();
            st.sessions.get(sid)?.codex.as_ref()?.thread().map(String::from)
        });
        let thread = open.clone().or(stored);
        let what = m.get("what").and_then(Value::as_str).unwrap_or_default();
        let asks: Vec<crate::codex_ask::Ask> = match (kind, what) {
            ("codexInfo", "mcp") => {
                let params = open.as_ref().map_or(json!({}), |id| json!({"threadId": id}));
                vec![("mcpServerStatus/list", params)]
            }
            ("codexInfo", "skills") => vec![("skills/list", json!({"cwds": [launch.cwd]}))],
            ("codexInfo", "status") => {
                vec![("account/read", json!({})), ("account/rateLimits/read", Value::Null)]
            }
            ("renameCodexThread", _) => {
                let name = m.get("name").and_then(Value::as_str).unwrap_or_default().trim().to_string();
                let Some(id) = thread.clone().filter(|_| !name.is_empty()) else {
                    return Err(unavailable("the thread has no Codex conversation to name yet".into()));
                };
                let mut asks = Vec::new();
                if open.is_none() {
                    asks.push(("thread/resume", json!({"threadId": id, "excludeTurns": true})));
                }
                asks.push(("thread/name/set", json!({"threadId": id, "name": name})));
                asks
            }
            ("signOutChat", _) => vec![("account/logout", Value::Null)],
            _ => return Err((ERROR_BAD_REQUEST, format!("no codexInfo \"{what}\""))),
        };
        let answers = self.ask_codex(live.as_deref(), launch.executable, launch.cwd.clone(), asks).await.map_err(unavailable)?;
        let mut answers = answers.into_iter();
        let mut next = || answers.next().unwrap_or_else(|| Err("codex did not answer".into()));
        let mut body = json!({"type": "codexInfo", "mcpServers": [], "skills": [], "limits": []});
        if let Some(id) = &thread {
            body["sessionId"] = json!(id);
        }
        match (kind, what) {
            ("codexInfo", "mcp") => {
                body["mcpServers"] = json!(crate::codex_ask::mcp_servers(&next().map_err(unavailable)?));
            }
            ("codexInfo", "skills") => {
                body["skills"] = json!(crate::codex_ask::skills(&next().map_err(unavailable)?));
            }
            ("codexInfo", _) => {
                if let Some(account) = crate::codex_ask::account(&next().map_err(unavailable)?) {
                    body["account"] = account;
                }
                // An account with no limits to read still has a status.
                body["limits"] = json!(next().map(|l| crate::codex_ask::limits(&l)).unwrap_or_default());
            }
            _ => {
                // Every step of a rename counts, the resume as much as the naming.
                for _ in 0..2 {
                    match answers.next() {
                        Some(answer) => drop(answer.map_err(unavailable)?),
                        None => break,
                    }
                }
                if kind == "signOutChat" {
                    if let Some(sid) = live {
                        self.terminate(&sid).await;
                    }
                }
                return Ok(None);
            }
        }
        Ok(Some(body))
    }

    /// askOnTheSide: starts the fork and answers its id; what it says goes to
    /// connection [cid] as sideQuestionChanged, the last one when it ends.
    async fn ask_on_the_side(self: &Arc<Self>, cid: u64, m: &Map<String, Value>) -> Result<String, (&'static str, String)> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let unavailable = |why: String| (ERROR_CHAT_UNAVAILABLE, why);
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
        let workspace = threads::known_workspace(&root, dir).map_err(|_| (ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
        let question = m.get("question").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if target.provider != "claude" || question.is_empty() {
            return Err((ERROR_BAD_REQUEST, "a side question is asked of a Claude chat, in words".into()));
        }
        let earlier: Vec<(String, String)> = m
            .get("earlier")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|e| {
                let text = |key: &str| e.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
                (text("question"), text("answer"))
            })
            .collect();
        let (ws, t) = (workspace.clone(), target.clone());
        let launch = tokio::task::spawn_blocking(move || {
            let (mut launch, session) = side_and_fork::side_launch(&root, &ws, &t)?;
            let prompt = crate::side_question::prompt(&question, &earlier);
            launch.args = crate::side_question::args(&launch.args, &session, prompt);
            Ok::<_, String>(launch)
        })
        .await
        .map_err(|e| unavailable(e.to_string()))?
        .map_err(unavailable)?;
        let id = format!("side-{}", NEXT.fetch_add(1, Ordering::SeqCst));
        self.side_questions.locked().insert(id.clone(), SideQuestion::default());
        let (engine, side) = (self.clone(), id.clone());
        tokio::task::spawn_blocking(move || engine.run_side_question(cid, &side, launch, None));
        Ok(id)
    }

    /// Runs one side question to its end on this thread, telling [cid] as it
    /// goes. Its end is filed on the side chat [kept] names, when one does.
    fn run_side_question(self: &Arc<Self>, cid: u64, id: &str, launch: thread_chat::Launch, kept: Option<KeptSide>) {
        use std::io::{BufRead, BufReader, Read};
        use std::process::{Command, Stdio};
        // A streaming answer is told at most this often; its end always is.
        const PACE: Duration = Duration::from_millis(80);
        let tell = |state: &str, answer: &crate::side_question::Answer| {
            let mut notice = json!({"type": "sideQuestionChanged", "sideId": id, "state": state, "answer": answer.text});
            if state == "failed" {
                notice["error"] = json!(answer.error);
            }
            let st = self.state.locked();
            if let Some(conn) = st.conns.get(&cid) {
                conn.control(notice);
            }
        };
        // Filed on the side chat before the question is forgotten, so no read
        // between the two finds it neither answering nor ended.
        let end = |state: &str, answer: &crate::side_question::Answer| {
            if let Some(kept) = &kept {
                crate::side_chats::settle_exchange(&kept.workspace, &kept.thread_id, &kept.chat_id, id, state, &answer.text, &answer.error);
            }
            self.side_questions.locked().remove(id);
            tell(state, answer);
            if let Some(kept) = &kept {
                let st = self.state.locked();
                self.announce_side_chats(&st, &kept.workspace_dir, &kept.thread_id);
            }
        };
        let mut answer = crate::side_question::Answer::default();
        let mut command = Command::new(&launch.executable);
        // The prompt is on the argv; an open stdin only makes the CLI wait for more.
        command
            .args(&launch.args)
            .current_dir(&launch.cwd)
            .envs(launch.env.iter().cloned())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        // Its own group, so a stop reaches what the fork started.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = match command.spawn() {
            Ok(child) => child,
            Err(e) => {
                answer.error = format!("could not start {} ({:?})", launch.executable, e.kind());
                return end("failed", &answer);
            }
        };
        let stop_now = {
            let mut all = self.side_questions.locked();
            all.get_mut(id).is_some_and(|side| {
                side.pid = Some(child.id() as i64);
                side.stopped
            })
        };
        if stop_now {
            process::kill_tree(child.id() as i64, false);
        }
        let said = child.stderr.take().map(|mut stderr| {
            std::thread::spawn(move || {
                let mut text = String::new();
                let _ = stderr.read_to_string(&mut text);
                text
            })
        });
        let mut told = Instant::now() - PACE;
        if let Some(stdout) = child.stdout.take() {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if answer.take(&line) && told.elapsed() >= PACE {
                    told = Instant::now();
                    tell("running", &answer);
                }
            }
        }
        let code = child.wait().ok().and_then(|status| status.code());
        let stderr = said.and_then(|reader| reader.join().ok()).unwrap_or_default();
        let stopped = self.side_questions.locked().get(id).is_some_and(|side| side.stopped);
        if stopped {
            return end("stopped", &answer);
        }
        if code == Some(0) && !answer.text.trim().is_empty() && answer.error.is_empty() {
            return end("answered", &answer);
        }
        if answer.error.is_empty() {
            let stderr = stderr.trim();
            answer.error = if stderr.is_empty() { format!("exit code {}", code.unwrap_or(-1)) } else { stderr.to_string() };
        }
        end("failed", &answer);
    }

    /// saveChatExport: the conversation as markdown, kept beside the workspace's other files.
    async fn save_chat_export(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, markdown) = (field("workspaceDir"), field("markdown"));
        let root = PathBuf::from(&self.config.data_root);
        let saved = match threads::known_workspace(&root, &dir) {
            Ok(workspace) => tokio::task::spawn_blocking(move || crate::codex_ask::save_export(&workspace, &markdown, &iso8601_now()))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
                .map_err(|e| (ERROR_CHAT_UNAVAILABLE, e)),
            Err(_) => Err((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}"))),
        };
        let st = self.state.locked();
        match saved {
            Ok(path) => self.reply(&st, cid, with_id(msg(json!({"type": "chatExport", "path": path})), &rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// clearThreadChat: the chat ends first, so nothing writes to the
    /// transcript while it is emptied.
    /// A chat that stays up ends once its turn
    /// does, so the next turn starts it again on the servers as they are now,
    /// resuming the same conversation. Replies `relaunch`, whether one will.
    async fn reload_chat_servers(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => {
                let st = self.state.locked();
                return self.reply(&st, cid, coded_error(&rid, code, &e));
            }
        };
        // A Grok turn wired ahead would carry the old servers.
        self.grok_wired.locked().remove(&target.session_key());
        let sid = self.live_chat(&target).filter(|_| target.takes_stdin_turns());
        if let Some(sid) = sid.clone() {
            let (eng, target) = (self.clone(), target.clone());
            tokio::spawn(async move {
                while eng.turn_open(&sid) {
                    tokio::time::sleep(PANE_POLL).await;
                }
                if eng.live_chat(&target).as_deref() == Some(sid.as_str()) {
                    eng.terminate(&sid).await;
                    let st = eng.state.locked();
                    eng.announce_chat(&st, &target.thread_id);
                }
            });
        }
        let st = self.state.locked();
        let body = json!({"type": "chatReload", "relaunch": sid.is_some()});
        self.reply(&st, cid, with_id(msg(body), &rid));
    }

    async fn clear_thread_chat(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let target = match self.chat_target(m).await {
            Ok(target) => target,
            Err((code, e)) => return refuse(self, code, e),
        };
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default();
        let Ok(workspace) = threads::known_workspace(&root, dir) else {
            return refuse(self, ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}"));
        };
        if let Some(sid) = self.live_chat(&target) {
            self.terminate(&sid).await;
        }
        let (ws, t) = (workspace.clone(), target.clone());
        let cleared = tokio::task::spawn_blocking(move || {
            thread_chat::store_session(&ws, &t, None);
            // Emptied, not removed: the newest transcript is the thread's chat,
            // and one left by a harness the thread moved off must not take over.
            let file = t.transcript();
            if let Some(dir) = file.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            std::fs::write(file, "").map_err(|e| e.to_string())
        })
        .await
        .unwrap_or_else(|e| Err(e.to_string()));
        if let Err(why) = cleared {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, format!("transcript: {why}"));
        }
        let st = self.state.locked();
        self.announce_chat(&st, &target.thread_id);
        self.reply(&st, cid, ok(&rid));
    }

    async fn merge_into_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let done = self.merge_bases(m).await;
        let st = self.state.locked();
        match done {
            Ok(body) => self.reply(&st, cid, with_id(msg(body), &rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// mergeCandidates: the branches a thread's menu offers to merge in.
    async fn merge_candidates(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (given, id) = (field("workspaceDir"), field("threadId"));
        let root = PathBuf::from(&self.config.data_root);
        let read = tokio::task::spawn_blocking(move || -> Result<Value, (&'static str, String)> {
            let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            let records = threads::read_threads(&workspace).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
            let record = records
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str()))
                .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {id}")))?;
            Ok(crate::thread_merge::candidates(record))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        let st = self.state.locked();
        match read {
            Ok(body) => self.reply(&st, cid, with_id(msg(body), &rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    async fn merge_bases(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Value, (&'static str, String)> {
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().to_string();
        let (given, thread_id) = (field("workspaceDir"), field("threadId"));
        let root = PathBuf::from(&self.config.data_root);
        let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        // A thread with no chat still merges; it just has no agent to hand a conflict to.
        let target = self.chat_target(m).await.ok();
        let live = target.as_ref().and_then(|t| self.live_chat(t));
        if live.as_ref().is_some_and(|sid| self.turn_open(sid)) {
            return Ok(json!({"type": "threadMerge", "busy": true, "results": [], "handedOff": false}));
        }
        let (ws, id) = (workspace.clone(), thread_id.clone());
        let source = Some(field("source")).filter(|source| !source.is_empty());
        // A branch name is an argument to git: one that reads as an option is refused.
        if source.as_ref().is_some_and(|source| source.starts_with('-')) {
            return Err((ERROR_BAD_REQUEST, "not a branch name".into()));
        }
        let report = tokio::task::spawn_blocking(move || -> Result<crate::thread_merge::Report, (&'static str, String)> {
            let records = threads::read_threads(&ws).map_err(|e| (ERROR_THREADS_UNREADABLE, e))?;
            let record = records
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(id.as_str()))
                .ok_or_else(|| (ERROR_UNKNOWN_THREAD, format!("no thread {id}")))?;
            // The base merge looks for the thread's own commits on its base; a picked branch is taken as asked.
            let said = if source.is_none() { crate::thread_merge::thread_said(&ws, &id) } else { String::new() };
            Ok(crate::thread_merge::merge_into(record, source.as_deref(), &said))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())))?;
        let mut handed_off = false;
        if let (Some(hand_off), Some(target), Some(sid)) = (&report.hand_off, &target, &live) {
            let turn = format!("[board] {hand_off}");
            handed_off = self.relay_turn(&workspace, target, sid, &turn).await.is_ok();
        }
        let mut body = json!({
            "type": "threadMerge",
            "busy": false,
            "results": report.results.iter().map(crate::thread_merge::RepoResult::wire).collect::<Vec<_>>(),
            "handedOff": handed_off,
        });
        if let (false, Some(hand_off)) = (handed_off, report.hand_off) {
            body["handOff"] = hand_off.into();
        }
        Ok(body)
    }

    async fn change_goal(self: &Arc<Self>, m: &Map<String, Value>) -> Result<String, (&'static str, String)> {
        let refused = |why: &str| (ERROR_CHAT_UNAVAILABLE, why.to_string());
        let target = self.chat_target(m).await?;
        let field = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let (action, objective) = (field("action"), field("objective"));
        let root = PathBuf::from(&self.config.data_root);
        let given = field("workspaceDir");
        let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        let pane = crate::questions::pane_dir(&target);
        let thread = target.thread_id.clone();
        let on_files = |work: Box<dyn FnOnce(&Path) -> bool + Send>| {
            let dir = pane.clone();
            async move { tokio::task::spawn_blocking(move || work(&dir)).await.unwrap_or(false) }
        };
        match action.as_str() {
            "pause" => on_files(Box::new(|dir| crate::goal::pause(dir, None, now_ms())))
                .await
                .then_some(thread)
                .ok_or_else(|| refused("no goal is being worked on")),
            "clear" => on_files(Box::new(crate::goal::clear)).await.then_some(thread).ok_or_else(|| refused("no goal is set")),
            "edit" => {
                let dir = pane.clone();
                let changed = tokio::task::spawn_blocking(move || crate::goal::edit(&dir, &objective))
                    .await
                    .ok()
                    .flatten()
                    .ok_or_else(|| refused("the goal is as it was"))?;
                // An idle agent is told now; a working one reads it in the next prompt.
                if let Some(sid) = self.live_chat(&target).filter(|sid| !self.turn_open(sid)) {
                    let note = format!("[board] The operator changed the goal to:\n\n{changed}");
                    self.relay_turn(&workspace, &target, &sid, &note).await.map_err(|e| refused(&e))?;
                }
                Ok(thread)
            }
            "start" | "resume" => {
                if action == "start" && objective.is_empty() {
                    return Err((ERROR_BAD_REQUEST, "a goal needs an objective".into()));
                }
                // A process per turn takes the prompt as a turn of its own,
                // or carries on from the turn it is on when that ends.
                if crate::providers::per_turn(&target.provider) {
                    let dir = pane.clone();
                    let prompt = tokio::task::spawn_blocking(move || {
                        if action == "start" {
                            return Some(crate::goal::start_prompt(&crate::goal::start(&dir, &objective).objective));
                        }
                        crate::goal::resume(&dir).map(|goal| crate::goal::continue_prompt(&goal.objective))
                    })
                    .await
                    .ok()
                    .flatten()
                    .ok_or_else(|| refused("no goal is paused or blocked"))?;
                    if self.live_chat(&target).is_none() {
                        let record = threads::relay_turn_line(&target.provider, &prompt, &threads::dart_utc_now());
                        if let Err(why) = self.grok_turn(&given, &workspace, &target, &record, &prompt).await {
                            let dir = pane.clone();
                            let _ = tokio::task::spawn_blocking(move || crate::goal::pause_orphan(&dir)).await;
                            return Err(refused(&why));
                        }
                    }
                    return Ok(thread);
                }
                // The chat first: a goal pursued by no chat reads as left behind.
                let sid = match self.live_chat(&target) {
                    Some(sid) => sid,
                    None => {
                        let sid = self.start_chat(&workspace, &target).await.map_err(|e| refused(&e))?;
                        self.serve_pane(&given, &workspace, &target, &sid);
                        sid
                    }
                };
                let dir = pane.clone();
                let prompt = tokio::task::spawn_blocking(move || {
                    if action == "start" {
                        return Some(crate::goal::start_prompt(&crate::goal::start(&dir, &objective).objective));
                    }
                    crate::goal::resume(&dir).map(|goal| crate::goal::continue_prompt(&goal.objective))
                })
                .await
                .ok()
                .flatten()
                .ok_or_else(|| refused("no goal is paused or blocked"))?;
                // A working agent carries on when its turn ends.
                if !self.turn_open(&sid) {
                    self.relay_turn(&workspace, &target, &sid, &prompt).await.map_err(|e| refused(&e))?;
                }
                Ok(thread)
            }
            _ => Err((ERROR_BAD_REQUEST, format!("no goal action \"{action}\""))),
        }
    }

    /// Whether chat [sid] has a turn running.
    fn turn_open(&self, sid: &str) -> bool {
        let st = self.state.locked();
        st.sessions.get(sid).and_then(|s| s.recorder.as_ref()).is_some_and(|r| r.turns().open)
    }

    /// Whether chat [sid] is on a turn or being handed one, which a relaunch waits out.
    fn busy_chat(&self, sid: &str) -> bool {
        self.delivering.locked().contains_key(sid) || self.turn_open(sid)
    }

    /// A repo change to [thread_id] begins: taken where it is asked for,
    /// before anything is awaited, and held until its relaunch is asked or
    /// it is known none comes.
    pub(crate) fn begin_repo_change(self: &Arc<Self>, thread_id: &str) -> RepoChanging {
        self.repo_changes.locked().entry(thread_id.to_string()).or_default().count += 1;
        RepoChanging { engine: self.clone(), thread_id: thread_id.to_string() }
    }

    /// Whether a send to [target]'s chat is held for a repo change to its
    /// thread under way, so it goes after the change's relay: a chat started
    /// again on a change (Claude's, Codex's) would otherwise take it into the
    /// chat about to end, and a process-per-turn one ahead of being told.
    fn held_for_repo_change(&self, given: &str, workspace: &Path, target: &ChatTarget) -> bool {
        let mut all = self.repo_changes.locked();
        let Some(change) = all.get_mut(&target.thread_id) else { return false };
        let key = target.session_key();
        self.wakes.reserve(&key);
        if !change.chats.iter().any(|(_, _, t)| t.session_key() == key) {
            change.chats.push((given.to_string(), workspace.to_path_buf(), target.clone()));
        }
        true
    }

    /// Sends [text] to chat [sid] as a turn that is not the operator's own words.
    async fn relay_turn(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, sid: &str, text: &str) -> Result<(), String> {
        let record = threads::relay_turn_line(&target.provider, text, &threads::dart_utc_now());
        self.deliver_turn(workspace, target, sid, &record, text, false).await
    }

    /// The operator's answer to the question the thread's agent asked,
    /// written where `ask_operator` waits for it.
    async fn answer_question(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let written = match self.chat_target(m).await {
            Ok(target) => {
                let request = m.get("requestId").and_then(Value::as_str).unwrap_or_default().to_string();
                let dismissed = m.get("dismissed").and_then(Value::as_bool).unwrap_or(false);
                let free_text = m.get("freeText").and_then(Value::as_str).unwrap_or_default().to_string();
                let selected: Vec<String> =
                    m.get("selected").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
                let root = PathBuf::from(&self.config.data_root);
                let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
                tokio::task::spawn_blocking(move || {
                    let pane = crate::questions::pane_dir(&target);
                    let kind = crate::questions::pending(&pane, now_ms()).and_then(|q| q.get("kind").and_then(Value::as_str).map(String::from));
                    let answered = crate::questions::answer(&pane, &request, dismissed, &selected, &free_text, now_ms());
                    if answered.is_ok() {
                        if let Ok(workspace) = threads::known_workspace(&root, &dir) {
                            let outcome = if dismissed { "dismissed" } else { "answered" };
                            crate::event_log::record_decision(&root, &workspace, &request, &target.thread_id, outcome, kind.as_deref());
                        }
                    }
                    answered
                })
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
                .map_err(|e| (ERROR_CHAT_UNAVAILABLE, e))
            }
            Err(refused) => Err(refused),
        };
        let st = self.state.locked();
        match written {
            Ok(()) => self.reply(&st, cid, ok(&rid)),
            Err((code, e)) => self.reply(&st, cid, coded_error(&rid, code, &e)),
        }
    }

    /// A thread's name from its brief (name1). The call runs off the async
    /// threads, in the data root: it reads no repo.
    async fn name_thread(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let brief = m.get("brief").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).map(str::to_string);
        let named = if brief.is_empty() {
            Err("nothing to name".to_string())
        } else {
            let provider = m.get("provider").and_then(Value::as_str).map(str::to_string);
            tokio::task::spawn_blocking(move || {
                // The workspace's own naming prompt, when the client says which,
                // asked in its agent-chat folder.
                let workspace = dir.and_then(|dir| threads::known_workspace(&root, &dir).ok());
                let template = workspace.as_deref().map(crate::workspace_settings::thread_namer_prompt).unwrap_or_default();
                let cwd = match workspace.as_deref() {
                    Some(ws) => {
                        let at = ws.join("agent-chat");
                        let _ = std::fs::create_dir_all(&at);
                        at
                    }
                    None => root.clone(),
                };
                crate::thread_namer::name(&root, workspace.as_deref(), &brief, &cwd, &template, provider.as_deref())
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()))
        };
        let st = self.state.locked();
        let reply = match named {
            Ok(name) => with_id(msg(json!({"type": "threadName", "kind": name.kind, "title": name.title})), &rid),
            Err(why) => coded_error(&rid, ERROR_CHAT_UNAVAILABLE, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `nameProject` (pname1), off the runtime: asked in the data root, as
    /// there is no workspace yet.
    async fn name_project(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let brief = m.get("brief").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let root = PathBuf::from(&self.config.data_root);
        let named = if brief.is_empty() {
            Err("nothing to name".to_string())
        } else {
            let provider = m.get("provider").and_then(Value::as_str).map(str::to_string);
            tokio::task::spawn_blocking(move || crate::project_namer::names(&root, &brief, &root, provider.as_deref()))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
        };
        let st = self.state.locked();
        let reply = match named {
            Ok(names) => with_id(msg(json!({"type": "projectNames", "names": names})), &rid),
            Err(why) => coded_error(&rid, ERROR_CHAT_UNAVAILABLE, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `ensureModSpace` (modsp1): the Mod Space, made on the first ask, and
    /// the app told of it so the new space lists.
    async fn ensure_mod_space(self: &Arc<Self>, cid: u64, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let made =
            tokio::task::spawn_blocking(move || crate::mod_space::ensure(&root)).await.unwrap_or_else(|e| Err((ERROR_BAD_REQUEST, e.to_string())));
        if let Ok((space, true)) = &made {
            self.tell_workspaces_changed(&space.workspace_dir.to_string_lossy());
        }
        let st = self.state.locked();
        let reply = match made {
            Ok((space, created)) => {
                with_id(msg(json!({"type": "modSpace", "workspaceDir": space.workspace_dir.to_string_lossy(), "created": created})), &rid)
            }
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `askHook` (hook1), off the runtime: the subscribed plugins asked at
    /// once, waited on for `plugin_hooks::WAIT` at most.
    async fn ask_hook(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let hook = m.get("hook").and_then(Value::as_str).unwrap_or_default().to_string();
        let payload = m.get("payload").filter(|p| p.is_object()).cloned().unwrap_or_else(|| json!({}));
        if !crate::plugin_hooks::HOOKS.contains(&hook.as_str()) {
            let st = self.state.locked();
            self.reply(&st, cid, coded_error(&rid, ERROR_BAD_REQUEST, &format!("{hook} is not a hook")));
            return;
        }
        let answers = tokio::task::spawn_blocking(move || crate::plugin_hooks::ask(&root, &hook, &payload, &dir)).await.unwrap_or_default();
        let answers: Vec<Value> = answers.into_iter().map(|(plugin, answer)| json!({ "plugin": plugin, "answer": answer })).collect();
        let st = self.state.locked();
        self.reply(&st, cid, with_id(msg(json!({ "type": "hookAnswers", "answers": answers })), &rid));
    }

    /// `routeRequest` (route1), off the runtime: a call of up to three
    /// minutes over the workspace's projects, or the tagged ones.
    async fn route_request(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let dir = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let request = m.get("request").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let tagged: Vec<String> =
            m.get("tagged").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect();
        let route_id = m.get("routeId").and_then(Value::as_str).map(str::to_string);
        let answer = tokio::task::spawn_blocking(move || -> Result<Value, (&'static str, String)> {
            let ws = threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
            if request.is_empty() {
                return Err((ERROR_BAD_REQUEST, "nothing to route".into()));
            }
            let facts = crate::workspaces::facts(&root, &ws).ok_or((ERROR_UNKNOWN_WORKSPACE, format!("no workspace at {dir}")))?;
            let linked = facts.folders;
            let tagged: Vec<String> = tagged.iter().filter_map(|t| crate::project_router::resolve(t, &linked)).collect();
            let over: Vec<String> = if tagged.is_empty() { linked.clone() } else { tagged.clone() };
            let over: Vec<String> = over.into_iter().filter(|f| Path::new(f).is_dir()).collect();
            let cwd = ws.join("agent-chat");
            let _ = std::fs::create_dir_all(&cwd);
            let account = crate::harness_account_hub::space_environment(&root, "claude", Some(&ws));
            let route = crate::project_router::run(&request, &over, !tagged.is_empty(), &cwd, route_id.as_deref(), &account)
                .map_err(|why| (ERROR_CHAT_UNAVAILABLE, why))?;
            let mut body = crate::project_router::reply(&route, &linked, &tagged);
            body["type"] = json!("projectRoute");
            Ok(body)
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_CHAT_UNAVAILABLE, e.to_string())));
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err((code, why)) => coded_error(&rid, code, &why),
        };
        self.reply(&st, cid, reply);
    }

    /// `writePullRequestText` (prtext1), off the runtime: git reads and a
    /// quick call of up to thirty seconds. A checkout the engine does not
    /// know is refused as gitRefused; a call that gave nothing is a failure
    /// in the reply.
    async fn write_pull_request_text(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let root = PathBuf::from(&self.config.data_root);
        let field = |name: &str| m.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
        let (dir, branch, target) = (field("dir"), field("branch"), field("target"));
        let workspace = m.get("workspaceDir").and_then(Value::as_str).map(str::to_string);
        let answer = if branch.is_empty() || target.is_empty() {
            Err("writePullRequestText needs a branch and a target".to_string())
        } else {
            tokio::task::spawn_blocking(move || crate::pr_text::write(&root, &dir, &branch, &target, workspace.as_deref()))
                .await
                .unwrap_or_else(|e| Err(e.to_string()))
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(body) => with_id(msg(body), &rid),
            Err(why) => coded_error(&rid, ERROR_GIT_REFUSED, &why),
        };
        self.reply(&st, cid, reply);
    }

    // The Team (team1).

    /// The listed workspace a Team request names: as given, and on disk.
    async fn team_workspace(&self, m: &Map<String, Value>) -> Result<(String, PathBuf), (&'static str, String)> {
        let root = PathBuf::from(&self.config.data_root);
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let dir = given.clone();
        tokio::task::spawn_blocking(move || threads::known_workspace(&root, &dir).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e)))
            .await
            .unwrap_or_else(|e| Err((ERROR_UNKNOWN_WORKSPACE, e.to_string())))
            .map(|ws| (given, ws))
    }

    /// The running pipe session under [key], without a copy of the
    /// megabytes of lines it keeps.
    fn live_sid<'a>(st: &'a State, key: &SessionKey) -> Option<&'a str> {
        let sid = st.by_key.get(key)?;
        let s = st.sessions.get(sid)?;
        (s.running() && matches!(s.body, Body::Pipe(_))).then_some(sid.as_str())
    }

    /// The running pipe session under [key], with the lines it has kept.
    fn live_lines(st: &State, key: &SessionKey) -> Option<(String, Vec<Line>)> {
        let sid = st.by_key.get(key)?;
        let s = st.sessions.get(sid)?;
        match &s.body {
            Body::Pipe(b) if s.running() => Some((sid.clone(), b.since(0))),
            _ => None,
        }
    }

    /// One teammate's chat as the projector sees it now, and whether its
    /// session is live.
    fn teammate_view(&self, t: &team::Teammate, target: &ChatTarget) -> (bool, Option<team::ChatView>) {
        let roots = team::roots(t);
        let Some(cache) = self.teammate_cache(target, roots.clone()) else {
            return (self.teammate_live(target), None);
        };
        let live = self.teammate_live(target);
        let c = cache.lock().unwrap_or_else(|e| e.into_inner());
        let working = c.peek(live, now_ms()).working;
        (live, Some(team::cached_view(&c, working, &roots, true)))
    }

    fn teammate_live(&self, target: &ChatTarget) -> bool {
        let st = self.state.locked();
        Self::live_sid(&st, &target.session_key()).is_some()
    }

    /// A teammate's chat kept between reads (`chat_cache`, folded as a
    /// teammate's), caught up with its transcript and live session: only the
    /// lines the fold has not seen leave the session's buffer.
    fn teammate_cache(&self, target: &ChatTarget, roots: Vec<crate::link_chat::Root>) -> Option<Arc<std::sync::Mutex<crate::chat_cache::ChatCache>>> {
        let key = target.session_key();
        let fetch = |after: &dyn Fn(&str) -> Option<i64>| {
            let st = self.state.locked();
            let sid = st.by_key.get(&key)?;
            let s = st.sessions.get(sid)?;
            let Body::Pipe(buffer) = &s.body else { return None };
            if !s.running() {
                return None;
            }
            let recorded_here = s.recorder.is_some();
            let lines =
                if recorded_here { Vec::new() } else { buffer.since(after(sid).unwrap_or(0)).into_iter().filter(|l| l.stream != 1).collect() };
            Some(crate::chat_cache::Fetched { sid: sid.clone(), lines, recorded_here })
        };
        crate::chat_cache::open_as(&target.transcript(), &target.provider, roots, false, &fetch, now_ms())
    }

    fn team_json(&self, given: &str, ws: &Path) -> Result<Value, (&'static str, String)> {
        // A workspace that never had a team starts with one teammate; a read still answers when it can't be written.
        let _ = crate::team_store::seed_default(ws);
        // A teammate still on a role's retired job text takes the role's text now.
        let _ = crate::team_store::upgrade_stock_intents(ws);
        // Folders left by teammates removed before removing deleted them.
        crate::team_leftovers::sweep_once(ws);
        let mut roster = team::read_team(ws).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
        let marks = team::read_presence(ws);
        let installed: Vec<&str> =
            crate::teammate_chat::HARNESSES.into_iter().filter(|id| crate::providers::get(id).is_some_and(|p| p.installed())).collect();
        let mut mates = Vec::new();
        let records = crate::team_store::records(ws).unwrap_or_default();
        let mut thread_records: Option<Vec<Value>> = None;
        for t in &mut roster {
            // One that waits for its agent takes the only CLI on this machine; with none or several the operator picks.
            let mut pick_agent = team::awaits_agent(ws, t);
            if let (true, Some(only)) = (pick_agent, team::only_agent(&installed)) {
                let values = json!({"providerId": only});
                if crate::team_store::upsert(ws, Some(&t.id), values.as_object().unwrap_or(&Map::new())).is_ok() {
                    t.provider_id = only.to_string();
                    t.picked = true;
                    pick_agent = false;
                }
            }
            let t = &*t;
            let on = team::chat_target(ws, t);
            let target = self.teammate_shown(ws, &t.id, on.clone());
            // Asleep teammates need no projection: their marks say it all.
            let live = {
                let st = self.state.locked();
                Self::live_sid(&st, &target.session_key()).is_some()
            };
            let mut view = if live { self.teammate_view(t, &target).1 } else { None };
            if let Some(view) = view.as_mut() {
                crate::teammate_proposals::forget_settled(ws, t, view);
            }
            let (state, caption) = team::presence(live, view.as_ref(), marks.get(&t.id));
            let activity = team::activity(live, view.as_ref());
            let mut mate = team::teammate_json(t, &on.provider, pick_agent, state, &caption, activity);
            // What its Home holds for the operator: threads it started that are blocked, and refused triggers.
            if let Some(record) = records.iter().find(|r| r.get("id").and_then(Value::as_str) == Some(t.id.as_str())).and_then(Value::as_object) {
                let all = thread_records.get_or_insert_with(|| threads::read_threads(ws).unwrap_or_default());
                let waiting = crate::team_automations::home_waiting(ws, record, all);
                if waiting > 0 {
                    mate["homeWaiting"] = json!(waiting);
                }
            }
            mates.push(mate);
        }
        Ok(json!({"type": "team", "workspaceDir": given, "teammates": mates}))
    }

    fn teammate_chat_json(&self, given: &str, ws: &Path, id: &str) -> Result<Value, (&'static str, String)> {
        let roster = team::read_team(ws).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
        let t = &team::find_chat(&roster, id).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id}")))?;
        let (mate_id, agent) = team::scope_of(id);
        let on = team::chat_target(ws, t);
        let target = self.teammate_shown(ws, &t.id, on.clone());
        // One fold read under its lock, so the runs match the messages.
        let roots = team::roots(t);
        let live = self.teammate_live(&target);
        let (mut view, runs) = match self.teammate_cache(&target, roots.clone()) {
            Some(cache) => {
                let c = cache.lock().unwrap_or_else(|e| e.into_inner());
                let working = c.peek(live, now_ms()).working;
                (Some(team::cached_view(&c, working, &roots, false)), c.fold().workflows())
            }
            None => (None, Default::default()),
        };
        let stopped = crate::workflow_runs::stopped(&target.transcript());
        let workflow_runs = runs.finish_read(live, &stopped, now_ms());
        // A teammate that switched harness keeps what it said on the others.
        let current = view.as_ref().map(|v| v.messages.clone()).unwrap_or_default();
        let earlier = team::earlier_messages(ws, t, &target.provider, &roots);
        let messages: Vec<Value> = team::with_earlier(earlier, current).iter().map(|m| m.to_json()).collect();
        let proposal = view.as_ref().and_then(|v| crate::teammate_proposals::desk_json(ws, t, v));
        if let Some(view) = view.as_mut() {
            crate::teammate_proposals::forget_settled(ws, t, view);
        }
        let drafting = view.as_ref().and_then(|v| v.drafting()).map(|(kind, title)| match title {
            Some(title) => json!({"kind": kind, "title": title}),
            None => json!({"kind": kind}),
        });
        let mut reply = json!({
            "type": "teammateChat",
            "workspaceDir": given,
            "teammateId": mate_id,
            "provider": target.provider,
            "live": live,
            "working": view.as_ref().is_some_and(|v| v.working),
            "messages": messages,
            "workflowRuns": workflow_runs,
            "threadStart": t.thread_start,
            "access": if t.full_access { "full" } else { "ask" },
            "waking": self.wakes.waking(&on.session_key()),
        });
        for (key, value) in [("proposal", proposal), ("drafting", drafting)] {
            if let Some(value) = value {
                reply[key] = value;
            }
        }
        // The tool uses its live chat waits on the operator for: always theirs.
        let approvals = self.session_approvals(&target);
        if !approvals.is_empty() {
            reply["approvals"] = Value::Array(approvals);
        }
        match agent {
            // An outside agent's chat: its proposal and questions are that agent's, never a card here.
            Some(agent) => {
                reply["outsideAgentId"] = json!(agent);
                if let Some(o) = reply.as_object_mut() {
                    o.remove("proposal");
                }
            }
            // The operator's chat lists the outside agents' chats beside it.
            None => {
                let chats: Vec<Value> = team::scoped_chats(ws, mate_id)
                    .into_iter()
                    .map(|agent| {
                        let scoped = team::scoped(t, &agent);
                        let chat = self.teammate_shown(ws, &scoped.id, team::chat_target(ws, &scoped));
                        json!({
                            "agentId": agent,
                            "name": team::scoped_name(ws, mate_id, &agent).unwrap_or_else(|| agent.clone()),
                            "working": self.teammate_working(ws, &scoped.id),
                            "waiting": !self.session_approvals(&chat).is_empty(),
                        })
                    })
                    .collect();
                if !chats.is_empty() {
                    reply["outsideChats"] = Value::Array(chats);
                }
            }
        }
        Ok(reply)
    }

    /// listTeam and readTeammateChat, off the frame loop.
    async fn read_team(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let chat = kind == "readTeammateChat";
        let found = match (self.team_workspace(m).await, chat_id_of(m)) {
            (Ok(ws), Ok(id)) => Ok((ws, id)),
            (Err(e), _) | (_, Err(e)) => Err(e),
        };
        let eng = self.clone();
        let answer = match found {
            Err(e) => Err(e),
            Ok(((given, ws), id)) => {
                tokio::task::spawn_blocking(move || if chat { eng.teammate_chat_json(&given, &ws, &id) } else { eng.team_json(&given, &ws) })
                    .await
                    .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())))
            }
        };
        let st = self.state.locked();
        let reply = match answer {
            Ok(v) => with_id(msg(v), &rid),
            Err((code, e)) => coded_error(&rid, code, &e),
        };
        self.reply(&st, cid, reply);
    }

    /// The teammate [m] names, its chat, and that chat's live session, while
    /// no app window is attached, else why not. A per-turn chat's session
    /// is its running turn. With [shown], the chat is the one another agent
    /// is still on a turn of (`teammate_shown`), which a Stop is for.
    async fn teammate_chat(
        &self,
        m: &Map<String, Value>,
        shown: bool,
    ) -> Result<(PathBuf, String, ChatTarget, Option<String>), (&'static str, String)> {
        let (_, ws) = self.team_workspace(m).await?;
        let id = chat_id_of(m)?;
        let (ws2, id2) = (ws.clone(), id.clone());
        let target = tokio::task::spawn_blocking(move || {
            let roster = team::read_team(&ws2).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
            let t = team::find_chat(&roster, &id2).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id2}")))?;
            Ok(team::chat_target(&ws2, &t))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())))?;
        let target = if shown { self.teammate_shown(&ws, &id, target) } else { target };
        let live = {
            let st = self.state.locked();
            Self::live_sid(&st, &target.session_key()).map(str::to_string)
        };
        Ok((ws, id, target, live))
    }

    /// A teammate's live session, else why not.
    async fn teammate_session(&self, m: &Map<String, Value>) -> Result<(ChatTarget, String), (&'static str, String)> {
        match self.teammate_chat(m, true).await? {
            (_, _, target, Some(sid)) => Ok((target, sid)),
            _ => Err((ERROR_CHAT_UNAVAILABLE, "the teammate's chat is not running".into())),
        }
    }

    /// A message to a teammate with no window open (the phone, a link): into
    /// its running chat, or a turn of its own on Grok or Antigravity.
    async fn send_to_teammate(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let text = m.get("text").and_then(Value::as_str).unwrap_or_default().trim().to_string();
        if text.is_empty() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "nothing to send".into());
        }
        let (ws, id, target, sid) = match self.teammate_chat(m, false).await {
            Ok(x) => x,
            Err((code, e)) => return refuse(self, code, e),
        };
        // An outside agent's chat is its own: the operator reads it, and writes to theirs.
        if team::scope_of(&id).1.is_some() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "an outside agent's chat takes no messages from here".into());
        }
        if sid.is_none() && !crate::providers::per_turn(&target.provider) {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "the teammate's chat is not running".into());
        }
        // tbar1: no turn goes to a chat a changed pick is ending, or in beside another agent's.
        if self.teammate_unsettled(&ws, &id, &target) {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "the teammate is still on a turn".into());
        }
        let line = if m.get("via").and_then(Value::as_str) == Some("phone") {
            team::phone_turn(&text)
        } else {
            format!("{} {text}", threads::CLIENT_MESSAGE_PREFIX)
        };
        let record = threads::relay_turn_line(&target.provider, &line, &threads::dart_utc_now());
        if let Err(why) = self.teammate_send(&ws, &target, &id, sid.as_deref(), &record, &line).await {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        let st = self.state.locked();
        self.reply(&st, cid, ok(&rid));
    }

    /// The operator's turn to a teammate from their own window (trun1): its
    /// chat is started when it is not running, the turn recorded as theirs,
    /// then written to it.
    async fn teammate_turn(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let refuse = |eng: &Self, code: &str, why: String| {
            let st = eng.state.locked();
            eng.reply(&st, cid, coded_error(&rid, code, &why));
        };
        let text = |key: &str| m.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
        let (words, id) = (text("text"), text("teammateId"));
        let files: Vec<String> = m
            .get("attachments")
            .and_then(Value::as_array)
            .map(|all| all.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        if words.is_empty() && files.is_empty() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "nothing to send".into());
        }
        let (given, workspace) = match self.team_workspace(m).await {
            Ok(found) => found,
            Err((code, e)) => return refuse(self, code, e),
        };
        // An outside agent's turn goes to its own chat with the teammate
        // (`team::scoped_id`); the operator's chat is never touched by it.
        let outside = m.get("outsideAgent").and_then(Value::as_object).map(|o| {
            let said = |key: &str| o.get(key).and_then(Value::as_str).unwrap_or_default().trim().to_string();
            (said("id"), said("name"))
        });
        if team::scope_of(&id).1.is_some() || outside.as_ref().is_some_and(|(agent, _)| !team::valid_agent_id(agent)) {
            return refuse(self, ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id}"));
        }
        let mate_id = id.clone();
        let id = outside.as_ref().map_or(id, |(agent, _)| team::scoped_id(&mate_id, agent));
        let (ws, root) = (workspace.clone(), PathBuf::from(&self.config.data_root));
        let found = tokio::task::spawn_blocking(move || {
            // Its brief is written from the record, so a retired job text is upgraded first.
            let _ = crate::team_store::upgrade_stock_intents(&ws);
            let record = crate::team_store::chat_record(&ws, &id)?;
            let roster = team::read_team(&ws).map_err(|e| (ERROR_TEAM_UNREADABLE, e))?;
            let mate = team::find_chat(&roster, &id).ok_or_else(|| (ERROR_UNKNOWN_TEAMMATE, format!("no teammate {id}")))?;
            let folders = crate::workspaces::folders(&root, &ws);
            let mut notes = crate::plugin_published::turn_notes(&root, team::scope_of(&id).0);
            // The threads it started lead, as watch_threads would show them.
            let own = crate::team_store::record(&ws, team::scope_of(&id).0).ok();
            if let Some(note) = own
                .filter(|r| r.get("threads").and_then(Value::as_array).is_some_and(|t| !t.is_empty()))
                .and_then(|r| crate::team_automations::threads_note(&r, &threads::read_threads(&ws).unwrap_or_default()))
            {
                notes.insert(0, note);
            }
            let status = (!notes.is_empty()).then(|| notes.join("\n\n"));
            Ok((id, team::chat_target(&ws, &mate), record, folders, mate.hand_off.clone(), status))
        })
        .await
        .unwrap_or_else(|e| Err((ERROR_TEAM_UNREADABLE, e.to_string())));
        let (id, target, record, folders, hand_off, mut status) = match found {
            Ok(x) => x,
            Err((code, e)) => return refuse(self, code, e),
        };
        let words = match &outside {
            Some((agent, name)) => {
                let name = if name.is_empty() { agent.clone() } else { name.clone() };
                // Its chat's first turn starts from what the operator's chat holds.
                let (eng, ws, mate, agent, named, fresh) =
                    (self.clone(), workspace.clone(), mate_id.clone(), agent.clone(), name.clone(), !target.transcript().exists());
                let context = tokio::task::spawn_blocking(move || {
                    team::keep_scoped_name(&ws, &mate, &agent, &named);
                    if !fresh {
                        return None;
                    }
                    let roster = team::read_team(&ws).ok()?;
                    let t = roster.iter().find(|t| t.id == mate)?;
                    let target = eng.teammate_shown(&ws, &t.id, team::chat_target(&ws, t));
                    let view = eng.teammate_view(t, &target).1?;
                    let messages: Vec<Value> = view.messages.iter().map(|m| m.to_json_with(false, false)).collect();
                    crate::teammate_proposals::operator_context(&messages)
                })
                .await
                .ok()
                .flatten();
                if let Some(context) = context {
                    status = Some(match status {
                        Some(notes) => format!("{context}\n\n{notes}"),
                        None => context,
                    });
                }
                if words.is_empty() {
                    words
                } else {
                    format!("{} {words}", crate::teammate_proposals::outside_turn_prefix(&name))
                }
            }
            None => words,
        };
        // Only a harness that runs no teammate refuses; read-only is the brief's to ask where the harness can't hold it.
        if let Some(why) = crate::teammate_chat::refusal(&target.provider, crate::teammate_chat::record_edits(&record)) {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        let per_turn = crate::providers::per_turn(&target.provider);
        if per_turn && self.live_chat(&target).is_some() {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, "the teammate is still on a turn".into());
        }
        let client_id = client_id_of(m);
        let taking = match self.take_send(client_id.as_deref(), &given, &target, Some(&id)) {
            Ok(taking) => taking,
            Err(repeat) => return self.answer_repeat(cid, &rid, &target, repeat),
        };
        // Copied once the teammate is known to the roster, and before its chat
        // starts, so a turn of unreadable files starts nothing.
        let words = if files.is_empty() {
            words
        } else {
            let into = crate::teammate_chat::attachments_dir(&workspace, &id);
            let copied = tokio::task::spawn_blocking(move || thread_chat::attach_into(&into, &files));
            let words = thread_chat::turn_text(&words, &copied.await.unwrap_or_default());
            if words.is_empty() {
                let why = "none of the attached files could be read".into();
                return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
            }
            words
        };
        // tref1: the threads the operator's message refers to, as their records name them now.
        // An outside agent's turn takes none: the composer's `@` is the operator's.
        let asked = if outside.is_some() { Vec::new() } else { crate::thread_refs::asked(m) };
        let refs = if asked.is_empty() {
            Vec::new()
        } else {
            let ws = workspace.clone();
            tokio::task::spawn_blocking(move || crate::thread_refs::read(&ws, "", &asked)).await.unwrap_or_default()
        };
        let turn = thread_chat::user_turn_record_referring(&target.provider, &words, client_id.as_deref(), &crate::thread_refs::wire(&refs));
        // tskill1: a command or `$skill` goes in the form the agent takes, on its copy only.
        let told = if crate::teammate_chat::names_a_command(&words) {
            let (ws, record, folders, typed) = (workspace.clone(), record.clone(), folders.clone(), words.clone());
            tokio::task::spawn_blocking(move || {
                let places = crate::teammate_chat::skill_places(&ws, &record, &folders);
                crate::teammate_chat::command_text(&typed, &crate::skills::scan(&places), &places)
            })
            .await
            .unwrap_or(words)
        } else {
            words
        };
        // A referred thread is a pointer on the agent's copy, never its history.
        let told = crate::thread_refs::with_pointers(told, &refs);
        // The teammate reads the plugins' notes for it ahead of the words; the transcript keeps the words alone.
        let sent = match status {
            Some(status) => format!("{status}\n\n{told}"),
            None => told,
        };
        // tbar1: a chat a changed pick is ending takes no turn, and one agent's turn waits for another's.
        let unsettled = self.teammate_unsettled(&workspace, &id, &target);
        let start = TeammateStart { id, record, folders, hand_off };
        // wake1: a send to a sleeping teammate is taken at once, its launch behind the reply.
        if client_id.is_some() && (unsettled || self.wakes.waking(&target.session_key()) || self.live_chat(&target).is_none()) {
            let send = WakeSend { client_id, accepted: Instant::now(), turn: WakeTurn::Teammate { record: turn, sent } };
            taking.held();
            return self.accept_send(cid, rid, &given, workspace, target, send, Some(start));
        }
        if unsettled {
            // With no client id nothing says later how a held send went.
            if self.teammate_working(&workspace, &start.id) {
                return refuse(self, ERROR_CHAT_UNAVAILABLE, "the teammate is still on a turn".into());
            }
            self.settle_teammate(&workspace, &start.id, &target).await;
        }
        let sent = self.handed_over(&workspace, &start.id, &target, &sent).await;
        let delivered = if per_turn {
            self.start_teammate_turn(&workspace, &target, start, &turn, &sent).await.map(|_| ())
        } else {
            let sid = match self.live_chat(&target) {
                Some(sid) => sid,
                None => match self.start_teammate_chat(&workspace, &target, start).await {
                    Ok(sid) => sid,
                    Err(why) => return refuse(self, ERROR_CHAT_UNAVAILABLE, why),
                },
            };
            self.deliver_teammate(&target, &sid, &turn, &sent)
        };
        if let Err(why) = delivered {
            return refuse(self, ERROR_CHAT_UNAVAILABLE, why);
        }
        taking.delivered();
        let st = self.state.locked();
        self.reply(&st, cid, ok(&rid));
    }

    async fn stop_teammate(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        static SEQ: AtomicU64 = AtomicU64::new(1);
        let (target, sid) = match self.teammate_session(m).await {
            Ok(x) => x,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        // Claude Code and Codex are asked over the pipe and stay up; a Grok
        // or Antigravity turn is its process, so stopping it ends it.
        let mut st = self.state.locked();
        let mut lines = Vec::new();
        if let Some(session) = st.sessions.get_mut(&sid) {
            if let Some(recorder) = &session.recorder {
                recorder.stopped();
            }
            match session.codex.as_mut() {
                Some(codex) => lines = codex.interrupt().write,
                None if crate::providers::per_turn(&target.provider) => {
                    let (engine, sid) = (self.clone(), sid.clone());
                    tokio::spawn(async move { engine.terminate(&sid).await });
                }
                None => lines.push(team::claude_interrupt(SEQ.fetch_add(1, Ordering::SeqCst))),
            }
        }
        for line in lines {
            self.input(&mut st, &sid, line.as_bytes());
        }
        self.reply(&st, cid, ok(&rid));
    }

    /// teammateProposal (tprop1): acting on a teammate's standing thread
    /// proposal, off the frame loop.
    async fn proposal_request(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let reply = match self.team_workspace(m).await {
            Err((code, e)) => coded_error(&rid, code, &e),
            Ok((_, ws)) => {
                let (eng, m, id) = (self.clone(), m.clone(), rid.clone());
                tokio::task::spawn_blocking(move || eng.proposal_answer(&ws, &m, &id))
                    .await
                    .unwrap_or_else(|e| coded_error(&rid, ERROR_TEAM_UNREADABLE, &e.to_string()))
            }
        };
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    fn proposal_answer(&self, ws: &Path, m: &Map<String, Value>, rid: &Option<Value>) -> Value {
        use crate::teammate_proposals::{self as props, Standing};
        let text = |key: &str| m.get(key).and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
        let given_text = |key: &str| Some(text(key)).filter(|s| !s.is_empty());
        let (teammate_id, proposal_id) = (text("teammateId"), text("proposalId"));
        let roster = match team::read_team(ws) {
            Ok(roster) => roster,
            Err(e) => return coded_error(rid, ERROR_TEAM_UNREADABLE, &e),
        };
        let Some(t) = roster.iter().find(|t| t.id == teammate_id) else {
            return coded_error(rid, ERROR_UNKNOWN_TEAMMATE, &format!("no teammate {teammate_id}"));
        };
        let target = self.teammate_shown(ws, &t.id, team::chat_target(ws, t));
        let standing = self.teammate_view(t, &target).1.as_ref().and_then(Standing::of);
        let gone = || coded_error(rid, ERROR_PROPOSAL_GONE, "that proposal is no longer waiting");
        let Some(standing) = standing.filter(|s| s.id() == proposal_id) else { return gone() };
        let outcome = props::settled(ws, &t.id).get(&proposal_id).cloned();
        let said = |key: &str| outcome.as_ref().and_then(|o| o.get(key)).and_then(Value::as_str).map(String::from);
        if said("outcome").as_deref() == Some("dismissed") {
            return gone();
        }
        match text("action").as_str() {
            "claim" => {
                if said("outcome").is_some() || said("threadId").is_some() {
                    return gone();
                }
                if !props::claim(ws, &t.id, &proposal_id) {
                    return coded_error(rid, ERROR_PROPOSAL_TAKEN, "that proposal is being acted on");
                }
                ok(rid)
            }
            "release" => {
                props::release(ws, &t.id, &proposal_id);
                ok(rid)
            }
            "dismiss" => {
                let made = outcome.as_ref().and_then(|o| o.as_object().cloned()).unwrap_or_default();
                match props::settle(ws, &t.id, &proposal_id, "dismissed", made) {
                    Ok(()) => ok(rid),
                    Err(e) => coded_error(rid, ERROR_TEAM_UNREADABLE, &e),
                }
            }
            "started" => {
                let thread_id = text("threadId");
                if thread_id.is_empty() {
                    return coded_error(rid, ERROR_BAD_REQUEST, "started needs a threadId");
                }
                let p = standing.thread();
                let title = given_text("title").unwrap_or_else(|| p.title.clone());
                let brief = given_text("brief").unwrap_or_else(|| p.brief.clone());
                let _ = crate::team_store::record_thread(ws, &t.id, &thread_id, &title, &brief);
                let mut made = outcome.as_ref().and_then(|o| o.as_object().cloned()).unwrap_or_default();
                made.remove("outcome");
                made.remove("at");
                made.insert("threadId".into(), json!(thread_id));
                let settled = props::settle(ws, &t.id, &proposal_id, "started", made);
                props::release(ws, &t.id, &proposal_id);
                match settled {
                    Ok(()) => ok(rid),
                    Err(e) => coded_error(rid, ERROR_TEAM_UNREADABLE, &e),
                }
            }
            _ => coded_error(rid, ERROR_BAD_REQUEST, "action is claim, release, dismiss or started"),
        }
    }

    /// What a Team watch compares between polls: the files' stamps and each
    /// live session's progress.
    fn team_signature(&self, ws: &Path) -> team::Signature {
        let roster = team::read_team(ws).unwrap_or_default();
        // Before the lock below: the chat each reads as takes it too. Each
        // outside agent's own chat with a teammate is watched beside it, so
        // an approval it waits on reaches the operator's page.
        let chats: Vec<(String, ChatTarget)> = roster
            .iter()
            .flat_map(|t| {
                // By agent id, not by who wrote last, so a new turn moves only its teammate.
                let mut agents = team::scoped_chats(ws, &t.id);
                agents.sort();
                let scoped = agents.into_iter().map(|a| team::scoped(t, &a));
                std::iter::once(t.clone()).chain(scoped).collect::<Vec<_>>()
            })
            .map(|t| {
                let target = team::chat_target(ws, &t);
                let shown = self.teammate_shown(ws, &t.id, target);
                (t.id, shown)
            })
            .collect();
        let marks: HashMap<SessionKey, Option<(String, i64, bool)>> = {
            let st = self.state.locked();
            chats
                .iter()
                .map(|(_, target)| {
                    let key = target.session_key();
                    let mark = st.by_key.get(&key).and_then(|sid| st.sessions.get(sid)).and_then(|s| match &s.body {
                        Body::Pipe(b) => Some((s.id.clone(), b.last_seq(), s.running())),
                        Body::Pty(_) => None,
                    });
                    (key, mark)
                })
                .collect()
        };
        team::Signature::of(ws, &chats, |key| marks.get(key).cloned().flatten())
    }

    /// Sends `teamChanged` whenever the workspace's Team moves, polling
    /// until unwatched or the connection closes.
    async fn watch_team(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let (given, ws) = match self.team_workspace(m).await {
            Ok(x) => x,
            Err((code, e)) => {
                let st = self.state.locked();
                self.reply(&st, cid, coded_error(&rid, code, &e));
                return;
            }
        };
        let generation = {
            let mut st = self.state.locked();
            st.watch_counter += 1;
            let generation = st.watch_counter;
            let Some(conn) = st.conns.get_mut(&cid) else {
                return;
            };
            conn.team_watches.insert(given.clone(), generation);
            let reply = msg(json!({"type": "watchingTeam", "workspaceDir": given}));
            self.reply(&st, cid, with_id(reply, &rid));
            generation
        };
        let eng = self.clone();
        tokio::spawn(async move {
            let mut last: Option<team::Signature> = None;
            loop {
                let (e2, w2) = (eng.clone(), ws.clone());
                let Ok(sig) = tokio::task::spawn_blocking(move || e2.team_signature(&w2)).await else {
                    return;
                };
                {
                    let st = eng.state.locked();
                    let current = st.conns.get(&cid).and_then(|c| c.team_watches.get(&given)) == Some(&generation);
                    if !current {
                        return;
                    }
                    if let Some(prev) = &last {
                        for id in prev.changes(&sig) {
                            let mut notice = json!({"type": "teamChanged", "workspaceDir": given});
                            if let Some(id) = id {
                                notice["teammateId"] = json!(id);
                            }
                            eng.reply(&st, cid, notice);
                        }
                    }
                }
                last = Some(sig);
                tokio::time::sleep(TEAM_WATCH_POLL).await;
            }
        });
    }

    /// Starts a PTY or pipe session. Idempotent per key: a spawn for a live
    /// key attaches to it.
    async fn spawn(self: &Arc<Self>, cid: u64, pipe: bool, m: &Map<String, Value>, rid: Option<Value>) {
        let key = SessionKey::try_decode(m.get("key"));
        let executable = m.get("executable").and_then(Value::as_str).filter(|s| !s.is_empty());
        let Some(key) = key.filter(|_| !pipe || executable.is_some()) else {
            let st = self.state.locked();
            let text = if pipe { "spawnPipe needs a key and an executable" } else { "spawn needs a {boardDir, paneId} key" };
            self.reply(&st, cid, error(&rid, text));
            return;
        };
        if self.attach_live(cid, pipe, &key, m, &rid) {
            return;
        }

        let cwd = m.get("workingDirectory").and_then(Value::as_str).unwrap_or("").to_string();
        if !pipe && m.get("checkFolderAccess") == Some(&Value::Bool(true)) {
            let dir = cwd.clone();
            let blocked = tokio::task::spawn_blocking(move || process::folder_blocked_by_privacy(&dir)).await.unwrap_or(false);
            if blocked {
                log(format!("spawn for {key} refused: macOS privacy protection blocks its folder"));
                let st = self.state.locked();
                let reply = msg(json!({
                    "type": "error",
                    "code": ERROR_FOLDER_BLOCKED,
                    "message": format!("macOS does not allow access to {cwd}"),
                }));
                self.lane_reply(&st, cid, with_id(reply, &rid));
                return;
            }
        }

        let mut st = self.state.locked();
        if st.draining {
            self.reply(&st, cid, error(&rid, "daemon is draining and takes no new sessions"));
            return;
        }
        if let Some(existing) = st.by_key.get(&key).cloned() {
            if st.sessions.get(&existing).is_some_and(Session::running) {
                // Started while the folder check ran.
                drop(st);
                self.attach_live(cid, pipe, &key, m, &rid);
                return;
            }
            self.forget(&mut st, &existing);
        }
        st.session_counter += 1;
        let counter = st.session_counter - 1;
        let sid = if pipe { new_pipe_session_id(counter) } else { new_session_id(counter) };
        let label = m.get("label").and_then(Value::as_str).unwrap_or("").to_string();

        let (started, body) = if pipe {
            let args: Vec<String> = m
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_str().map_or_else(|| v.to_string(), String::from)).collect())
                .unwrap_or_default();
            let env = string_map(m.get("env"));
            let spec = PipeSpec { executable: executable.unwrap(), args: &args, cwd: &cwd, env: if env.is_empty() { None } else { Some(&env) } };
            match process::start_pipe(spec) {
                Ok(started) => (started, Body::Pipe(LineBuffer::default())),
                Err(e) => {
                    log(format!("spawnPipe for {key} failed to start"));
                    let text = format!("could not start the process ({:?})", e.kind());
                    self.lane_reply(&st, cid, error(&rid, &text));
                    return;
                }
            }
        } else {
            // The app's login-shell environment becomes the base for every
            // later PTY.
            let env = string_map(m.get("env"));
            if !env.is_empty() {
                st.base_env = Some(env);
            }
            let cols = m.get("cols").and_then(Value::as_i64).unwrap_or(80).clamp(1, u16::MAX as i64) as u16;
            let rows = m.get("rows").and_then(Value::as_i64).unwrap_or(24).clamp(1, u16::MAX as i64) as u16;
            let command_line = match m.get("commandLine") {
                // A shell asked for from another computer is this one's.
                _ if m.get("hostShell") == Some(&Value::Bool(true)) => process::host_shell_line(st.base_env.as_ref()),
                Some(Value::String(s)) => s.clone(),
                Some(other) => other.to_string(),
                None => "null".into(),
            };
            let extra = string_map(m.get("extraEnv"));
            let spec = PtySpec { command_line: &command_line, cwd: &cwd, cols, rows, base_env: st.base_env.as_ref(), extra_env: &extra };
            match process::start_pty(spec) {
                Ok(pty) => {
                    let thread = m.get("thread").and_then(Value::as_str).unwrap_or("").to_string();
                    let body = PtyBody {
                        master: pty.master,
                        ring: SessionRing::default(),
                        modes: ModeTracker::default(),
                        cols,
                        rows,
                        cwd: if m.get("workingDirectory").is_some_and(Value::is_string) { cwd.clone() } else { String::new() },
                        thread,
                    };
                    (pty.started, Body::Pty(Box::new(body)))
                }
                Err(e) => {
                    self.lane_reply(&st, cid, error(&rid, &e.to_string()));
                    return;
                }
            }
        };

        let (exited, _) = watch::channel(false);
        let (reaped, _) = watch::channel(false);
        let session = Session {
            id: sid.clone(),
            key: key.clone(),
            label,
            started_at: iso8601_now(),
            pid: started.pid,
            attached: HashSet::new(),
            exit_code: None,
            bytes_in: 0,
            bytes_out: 0,
            flushes: 0,
            input: Some(started.input),
            fds: started.fds,
            parked: None,
            exited,
            reaped,
            cwd: cwd.clone(),
            recorder: None,
            approvals: Default::default(),
            quiet_turn: false,
            codex: None,
            acp: None,
            briefing: None,
            on: None,
            last_active: Instant::now(),
            prewarm_unused: false,
            awaiting_token: None,
            teammate_id: None,
            chat: None,
            streamed_chars: 0,
            body,
        };
        let mut spawned = msg(json!({"type": "spawned", "sessionId": sid, "session": session.info_json()}));
        if pipe {
            spawned.insert("lastSeq".into(), 0.into());
            spawned.insert("gap".into(), false.into());
        }
        spawned.insert("lane".into(), 0.into());
        st.sessions.insert(sid.clone(), session);
        st.by_key.insert(key.clone(), sid.clone());
        log(format!("spawned {}{sid} for {key}", if pipe { "pipe " } else { "" }));
        self.lane_reply(&st, cid, with_id(spawned, &rid));
        self.attach_session(&mut st, cid, &sid, None, false, 0, false);
        self.announce_terminal(&st, cid, &sid);
        self.arm_idle(&mut st);
        drop(st);
        tokio::spawn(self.clone().run_session(sid, pipe, started.events));
    }

    /// `terminalStarted`: a thread's terminal opened by one client is told to
    /// every other that follows threads (this computer's app and each paired
    /// one), so it shows in that thread's deck there too.
    fn announce_terminal(&self, st: &State, from: u64, sid: &str) {
        let Some(session) = st.sessions.get(sid) else {
            return;
        };
        let Body::Pty(pty) = &session.body else {
            return;
        };
        if pty.thread.is_empty() {
            return;
        }
        let event = json!({
            "type": "terminalStarted",
            "workspaceDir": session.key.workspace_dir,
            "threadId": pty.thread,
            "sessionId": sid,
            "paneId": session.key.pane_id,
        });
        for (_, conn) in st.conns.iter().filter(|(id, c)| **id != from && c.watches_threads) {
            conn.control(event.clone());
        }
    }

    /// A spawn for a key that is live attaches to it instead.
    fn attach_live(self: &Arc<Self>, cid: u64, pipe: bool, key: &SessionKey, m: &Map<String, Value>, rid: &Option<Value>) -> bool {
        let mut st = self.state.locked();
        let Some(sid) = st.by_key.get(key).cloned() else {
            return false;
        };
        let Some(session) = st.sessions.get(&sid) else {
            return false;
        };
        if !session.running() {
            return false;
        }
        log(format!("spawn for {key} is already live - attaching instead"));
        let background = m.get("background") == Some(&Value::Bool(true));
        if matches!(session.body, Body::Pty(_)) {
            let catch_up = CatchUp { sid, id: rid.clone(), reused: true, staged: background, replay: false, gap: false };
            self.queue_catch_up(&mut st, cid, catch_up);
        } else {
            let since = if pipe { m.get("sinceSeq").and_then(Value::as_i64).unwrap_or(0) } else { 0 };
            self.attach_session(&mut st, cid, &sid, rid.clone(), true, since, false);
        }
        true
    }

    fn attach(self: &Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let mut st = self.state.locked();
        let key = SessionKey::try_decode(m.get("key"));
        let by_id = m.get("sessionId").and_then(Value::as_str).filter(|s| !s.is_empty());
        let sid = match by_id {
            Some(id) => st.sessions.contains_key(id).then(|| id.to_string()),
            None => key.as_ref().and_then(|k| st.by_key.get(k).cloned()),
        };
        let Some(sid) = sid.filter(|s| st.sessions.contains_key(s)) else {
            let what = match (&key, by_id) {
                (Some(k), _) => k.to_string(),
                (None, Some(id)) => id.to_string(),
                (None, None) => m.get("sessionId").map_or("null".into(), Value::to_string),
            };
            self.reply(&st, cid, error(&rid, &format!("no session for {what}")));
            return;
        };
        // A cursor against another session means "has none of it".
        let since = match (m.get("sinceSeq").and_then(Value::as_i64), m.get("sinceSid").and_then(Value::as_str)) {
            (Some(seq), Some(s)) if s == sid => seq,
            _ => 0,
        };
        let staged = m.get("background") == Some(&Value::Bool(true));
        if matches!(st.sessions[&sid].body, Body::Pty(_)) {
            self.queue_catch_up(&mut st, cid, CatchUp { sid, id: rid, reused: false, staged, replay: false, gap: false });
        } else {
            self.attach_session(&mut st, cid, &sid, rid, false, since, false);
        }
        self.arm_idle(&mut st);
    }

    #[allow(clippy::too_many_arguments)]
    fn attach_session(&self, st: &mut State, cid: u64, sid: &str, rid: Option<Value>, reused: bool, since: i64, staged: bool) {
        let (Some(session), Some(conn)) = (st.sessions.get_mut(sid), st.conns.get_mut(&cid)) else {
            return;
        };
        session.attached.insert(cid);
        conn.streaming.insert(sid.to_string());
        conn.gaps.remove(sid);
        conn.outboxes.remove(sid);
        let announce = rid.is_some() || reused;
        match &session.body {
            Body::Pipe(buffer) => {
                if announce {
                    let reply = msg(json!({
                        "type": "attached",
                        "sessionId": sid,
                        "session": session.info_json(),
                        "lastSeq": buffer.last_seq(),
                        "gap": buffer.gap_since(since),
                        "reused": reused,
                        "lane": 0,
                    }));
                    conn.reply(with_id(reply, &rid));
                }
                let catch_up = buffer.since(since);
                if !catch_up.is_empty() {
                    for frame in lines_frames(sid, &catch_up) {
                        conn.send(frame);
                    }
                }
            }
            Body::Pty(p) => {
                let (bytes, more) = session.ring_catch_up(staged).unwrap_or_default();
                if announce {
                    let mut reply = msg(json!({
                        "type": "attached",
                        "sessionId": sid,
                        "session": session.info_json(),
                        "catchUpBytes": bytes.len(),
                        "overflowed": p.ring.overflowed,
                        "reused": reused,
                        "lane": 0,
                    }));
                    if more {
                        reply.insert("ringMore".into(), true.into());
                    }
                    conn.reply(with_id(reply, &rid));
                }
                if !bytes.is_empty() {
                    conn.send(session_frame(FRAME_OUTPUT, sid, &bytes));
                }
            }
        }
        if let Some(code) = session.exit_code {
            conn.reply(json!({"type": "exited", "sessionId": sid, "exitCode": code}));
        }
    }

    /// Catch-ups go one at a time per connection, visible panes first.
    fn queue_catch_up(self: &Arc<Self>, st: &mut State, cid: u64, next: CatchUp) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        let waiting = conn.catch_ups.iter().position(|c| c.sid == next.sid);
        match waiting {
            Some(at) if next.replay => {
                conn.catch_ups[at].staged = false;
                conn.catch_ups[at].replay = false;
                conn.reply(ok(&next.id));
            }
            _ if next.staged => conn.catch_ups.push_back(next),
            _ => {
                let at = conn.catch_ups.iter().position(|c| c.staged).unwrap_or(conn.catch_ups.len());
                conn.catch_ups.insert(at, next);
            }
        }
        self.pump_catch_ups(st, cid);
    }

    fn pump_catch_ups(self: &Arc<Self>, st: &mut State, cid: u64) {
        loop {
            let Some(conn) = st.conns.get_mut(&cid) else {
                return;
            };
            if conn.closed || conn.pending() >= CATCH_UP_BACKLOG {
                return;
            }
            let Some(next) = conn.catch_ups.pop_front() else {
                return;
            };
            if !st.sessions.contains_key(&next.sid) {
                if next.id.is_some() {
                    conn.reply(ok(&next.id));
                }
                continue;
            }
            if next.gap {
                if conn.gaps.remove(&next.sid) {
                    self.heal(st, cid, &next.sid);
                }
            } else if next.replay {
                conn.reply(ok(&next.id));
                if st.sessions[&next.sid].attached.contains(&cid) {
                    let conn = st.conns.get_mut(&cid).unwrap();
                    conn.outboxes.remove(&next.sid);
                    let (ring, _) = st.sessions[&next.sid].ring_catch_up(false).unwrap_or_default();
                    send_reset(conn, &next.sid, &ring);
                }
            } else {
                self.attach_session(st, cid, &next.sid, next.id, next.reused, 0, next.staged);
            }
        }
    }

    /// The gap a shedding connection opened closes: a `gap` notice, a reset
    /// and the ring.
    fn heal(&self, st: &mut State, cid: u64, sid: &str) {
        let (Some(session), Some(conn)) = (st.sessions.get(sid), st.conns.get(&cid)) else {
            return;
        };
        let Some((ring, more)) = session.ring_catch_up(conn.hidden(sid)) else {
            return;
        };
        let mut notice = msg(json!({"type": "gap", "sessionId": sid}));
        if more {
            notice.insert("ringMore".into(), true.into());
        }
        conn.reply(Value::Object(notice));
        send_reset(conn, sid, &ring);
    }

    fn open_gap(self: &Arc<Self>, st: &mut State, cid: u64, sid: &str) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        conn.gaps.insert(sid.to_string());
        conn.outboxes.remove(sid);
        let staged = conn.hidden(sid);
        self.queue_catch_up(st, cid, CatchUp { sid: sid.to_string(), id: None, reused: false, staged, replay: false, gap: true });
    }

    async fn run_session(self: Arc<Self>, sid: String, pipe: bool, events: mpsc::UnboundedReceiver<ChildEvent>) {
        self.run_session_from(sid, pipe, events, upgrade::Resume::default()).await;
    }

    /// [run_session] from where an earlier engine's left it ([resume]). An
    /// upgrade parks it: what it was part way through goes into the
    /// session's `parked`, and the session is left to be handed on.
    async fn run_session_from(self: Arc<Self>, sid: String, pipe: bool, mut events: mpsc::UnboundedReceiver<ChildEvent>, resume: upgrade::Resume) {
        let mut splitters = resume.splitters;
        let mut eofs = resume.eofs;
        let needed = if pipe { 2 } else { 1 };
        let mut exit: Option<i64> = None;
        let mut parked: Vec<u8> = Vec::new();
        let mut parking = self.parking.subscribe();
        // Once the child is gone its output gets one bounded grace to drain,
        // from the exit: a descendant still writing to the pipe cannot hold
        // the session open.
        let mut drain_by: Option<tokio::time::Instant> = None;
        loop {
            let event = match drain_by {
                // Nothing left to read, so no reader parks: the upgrade alone says when.
                None if eofs >= needed => tokio::select! {
                    event = events.recv() => event,
                    _ = parking.wait_for(|p| *p) => {
                        self.park_session(&sid, splitters, Vec::new(), exit, events);
                        return;
                    }
                },
                None => events.recv().await,
                Some(_) if eofs >= needed => None,
                Some(by) => tokio::time::timeout_at(by, events.recv()).await.ok().flatten(),
            };
            let Some(event) = event else { break };
            match event {
                ChildEvent::Output(stream, bytes) => {
                    if pipe {
                        let lines = splitters[stream as usize].add(&bytes);
                        self.pipe_lines(&sid, stream, lines);
                    } else {
                        self.pty_output(&sid, &bytes);
                    }
                }
                ChildEvent::Eof(stream) => {
                    eofs += 1;
                    if pipe {
                        if let Some(tail) = splitters[stream as usize].flush() {
                            self.pipe_lines(&sid, stream, vec![tail]);
                        }
                    }
                }
                ChildEvent::Exit(code) => {
                    exit = Some(code);
                    if let Some(s) = self.state.locked().sessions.get(&sid) {
                        let _ = s.reaped.send(true);
                    }
                    let grace = if pipe { Duration::from_secs(2) } else { Duration::from_millis(500) };
                    drain_by = Some(tokio::time::Instant::now() + grace);
                }
                ChildEvent::Parked(stream) => parked.push(stream),
            }
            if !parked.is_empty() && eofs + parked.len() >= needed {
                self.park_session(&sid, splitters, parked, exit, events);
                return;
            }
        }
        if pipe {
            for (stream, splitter) in splitters.iter_mut().enumerate() {
                if let Some(tail) = splitter.flush() {
                    self.pipe_lines(&sid, stream as u8, vec![tail]);
                }
            }
        }
        self.session_exited(&sid, exit.unwrap_or(-1));
    }

    fn pty_output(self: &Arc<Self>, sid: &str, bytes: &[u8]) {
        let mut st = self.state.locked();
        let Some(session) = st.sessions.get_mut(sid) else {
            return;
        };
        session.bytes_out += bytes.len() as u64;
        if let Body::Pty(p) = &mut session.body {
            p.modes.feed(bytes);
            p.ring.add(bytes);
        }
        let attached: Vec<u64> = session.attached.iter().copied().collect();
        for cid in attached {
            let Some(conn) = st.conns.get(&cid) else {
                continue;
            };
            if conn.gaps.contains(sid) {
                continue;
            }
            if conn.shedding() {
                self.open_gap(&mut st, cid, sid);
                continue;
            }
            self.outbox_add(&mut st, cid, sid, OutData::Bytes(bytes));
        }
    }

    fn pipe_lines(self: &Arc<Self>, sid: &str, stream: u8, raw: Vec<Vec<u8>>) {
        if raw.is_empty() {
            return;
        }
        let mut st = self.state.locked();
        let Some(session) = st.sessions.get_mut(sid) else {
            return;
        };
        let Body::Pipe(buffer) = &mut session.body else {
            return;
        };
        let lines: Vec<Line> = raw.into_iter().map(|b| buffer.add(stream, b)).collect();
        session.last_active = Instant::now();
        if let Some(sent) = session.awaiting_token.filter(|_| stream == STREAM_STDOUT) {
            if lines.iter().any(|l| crate::wake::is_reply_token(&l.bytes)) {
                session.awaiting_token = None;
                let provider = session.chat.as_ref().map_or("", |c| c.provider.as_str());
                log(format!("wake1 timing: {provider} send to first token {}ms", sent.elapsed().as_millis()));
            }
        }
        let mut failed = false;
        let mut turn_over = false;
        if let Some(recorder) = session.recorder.as_ref().filter(|_| stream == STREAM_STDOUT) {
            for line in &lines {
                let mut write = Vec::new();
                if let Some(acp) = session.acp.as_mut() {
                    // Only the conversation is kept: no handshake, no replayed history.
                    let step = acp.take(&line.bytes);
                    if step.keep {
                        recorder.line(line.seq, &line.bytes);
                    }
                    step.say.into_iter().for_each(|extra| recorder.extra(extra));
                    write = step.write;
                    turn_over |= step.done;
                } else if let Some(codex) = session.codex.as_mut() {
                    recorder.line(line.seq, &line.bytes);
                    let step = codex.take(&line.bytes);
                    write = step.write;
                    step.record.into_iter().for_each(|extra| recorder.extra(extra));
                    failed |= step.failed;
                } else {
                    recorder.line(line.seq, &line.bytes);
                    team::advance_streamed_chars(&mut session.streamed_chars, &line.bytes);
                    // A tool that needs no asking (full access, auto-approved, allowed for good) is answered here.
                    write.extend(session.approvals.take(&line.bytes));
                    let to_ask = session.approvals.take_to_ask();
                    if let Some((workspace, pane)) = session.approvals.ask_in().cloned() {
                        let full_access = session.approvals.full_access();
                        for asked in to_ask {
                            self.ask_operator(sid, workspace.clone(), pane.clone(), asked, full_access);
                        }
                    }
                }
                if let Some(input) = &session.input {
                    for answer in write {
                        let _ = input.send(answer.into_bytes());
                    }
                }
            }
        }
        // A Codex server whose handshake failed is of no use: the next turn starts another.
        if failed {
            let (engine, sid) = (self.clone(), sid.to_string());
            tokio::spawn(async move { engine.terminate(&sid).await });
        }
        // An Antigravity turn's process is the turn's: its stdin closes, and
        // one still up a moment later is ended.
        if turn_over {
            session.input = None;
            let (engine, sid) = (self.clone(), sid.to_string());
            tokio::spawn(async move {
                tokio::time::sleep(ACP_EXIT_GRACE).await;
                engine.terminate(&sid).await;
            });
        }
        session.bytes_out += lines.iter().map(|l| l.bytes.len() as u64).sum::<u64>();
        let attached: Vec<u64> = session.attached.iter().copied().collect();
        for cid in attached {
            self.outbox_add(&mut st, cid, sid, OutData::Lines(&lines));
        }
    }

    /// Puts a chat's `AskUserQuestion` or `ExitPlanMode` to the operator as
    /// a question in its pane and answers the harness with what they said
    /// ([crate::operator_tools]). It stops waiting when the harness does or
    /// the chat ends.
    fn ask_operator(self: &Arc<Self>, sid: &str, workspace: PathBuf, pane: PathBuf, asked: crate::tool_approvals::Asked, full_access: bool) {
        let (engine, sid) = (self.clone(), sid.to_string());
        tokio::task::spawn_blocking(move || {
            let gone = || {
                let st = engine.state.locked();
                !st.sessions.get(&sid).is_some_and(|s| s.approvals.still_asking(&asked.request_id))
            };
            let decision = crate::operator_tools::settle(&workspace, &pane, &asked.tool, &asked.input, full_access, &gone);
            let mut st = engine.state.locked();
            let Some(session) = st.sessions.get_mut(&sid) else {
                return;
            };
            if let (Some(line), Some(input)) = (session.approvals.asked(&asked, &decision), &session.input) {
                let _ = input.send(line.into_bytes());
            }
        });
    }

    fn outbox_add(self: &Arc<Self>, st: &mut State, cid: u64, sid: &str, data: OutData) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        let window = conn.window_for(sid);
        let outbox = conn.outboxes.entry(sid.to_string()).or_insert_with(|| Outbox::new(window));
        match data {
            OutData::Bytes(b) => {
                if b.is_empty() {
                    return;
                }
                outbox.bytes.extend_from_slice(b);
                outbox.pending += b.len();
            }
            OutData::Lines(lines) => {
                if lines.is_empty() {
                    return;
                }
                outbox.lines.extend_from_slice(lines);
                outbox.pending += lines.iter().map(|l| l.bytes.len()).sum::<usize>();
            }
        }
        if outbox.live() {
            self.flush(st, cid, sid);
        } else if outbox.timer.is_none() {
            self.flush(st, cid, sid);
            self.arm_window(st, cid, sid);
        } else if outbox.pending >= OUTPUT_BATCH_MAX_BYTES {
            self.flush(st, cid, sid);
        }
    }

    fn flush(self: &Arc<Self>, st: &mut State, cid: u64, sid: &str) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        let Some(outbox) = conn.outboxes.get_mut(sid) else {
            return;
        };
        let frames = outbox.take_frames(sid);
        let count = frames.len() as u64;
        for frame in frames {
            conn.send(frame);
        }
        if let Some(s) = st.sessions.get_mut(sid) {
            s.flushes += count;
        }
        self.check_pressure(st, cid);
    }

    fn arm_window(self: &Arc<Self>, st: &mut State, cid: u64, sid: &str) {
        st.timer_gen += 1;
        let gen = st.timer_gen;
        let Some(outbox) = st.conns.get_mut(&cid).and_then(|c| c.outboxes.get_mut(sid)) else {
            return;
        };
        outbox.timer = Some(gen);
        let window = outbox.window;
        let eng = self.clone();
        let sid = sid.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(window).await;
            let mut st = eng.state.locked();
            let Some(outbox) = st.conns.get_mut(&cid).and_then(|c| c.outboxes.get_mut(&sid)) else {
                return;
            };
            if outbox.timer != Some(gen) {
                return;
            }
            outbox.timer = None;
            if outbox.is_empty() {
                return;
            }
            eng.flush(&mut st, cid, &sid);
            eng.arm_window(&mut st, cid, &sid);
        });
    }

    fn mark_live(self: &Arc<Self>, st: &mut State, sid: &str) {
        let Some(session) = st.sessions.get(sid) else {
            return;
        };
        let attached: Vec<u64> = session.attached.iter().copied().collect();
        for cid in attached {
            let Some(conn) = st.conns.get_mut(&cid) else {
                continue;
            };
            let window = conn.window_for(sid);
            let outbox = conn.outboxes.entry(sid.to_string()).or_insert_with(|| Outbox::new(window));
            outbox.live_since = Some(Instant::now());
            if !outbox.is_empty() {
                self.flush(st, cid, sid);
            }
        }
    }

    fn check_pressure(self: &Arc<Self>, st: &mut State, cid: u64) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        let slow = conn.pending() >= BACKPRESSURE_SLOW_BYTES;
        if slow == conn.slow {
            return;
        }
        conn.slow = slow;
        self.apply_windows(st, cid);
    }

    fn apply_windows(self: &Arc<Self>, st: &mut State, cid: u64) {
        let Some(conn) = st.conns.get_mut(&cid) else {
            return;
        };
        let mut restart = Vec::new();
        for (sid, outbox) in conn.outboxes.iter_mut() {
            let next = if conn.background || conn.slow || conn.background_sessions.contains(sid) { BACKGROUND_WINDOW } else { BATCH_WINDOW };
            if next == outbox.window {
                continue;
            }
            let faster = next < outbox.window;
            outbox.window = next;
            if faster && outbox.timer.is_some() {
                outbox.timer = None;
                if !outbox.is_empty() {
                    restart.push(sid.clone());
                }
            }
        }
        for sid in restart {
            self.flush(st, cid, &sid);
            self.arm_window(st, cid, &sid);
        }
    }

    fn session_exited(self: &Arc<Self>, sid: &str, code: i64) {
        let mut st = self.state.locked();
        let Some(session) = st.sessions.get_mut(sid) else {
            return;
        };
        session.exit_code = Some(code);
        session.input = None;
        if let Some(recorder) = &session.recorder {
            recorder.exited(code);
        }
        let _ = session.exited.send(true);
        let is_pty = matches!(session.body, Body::Pty(_));
        let attached: Vec<u64> = session.attached.iter().copied().collect();
        let frame = control_frame(&json!({"type": "exited", "sessionId": sid, "exitCode": code}));
        for cid in attached {
            if is_pty && st.conns.get_mut(&cid).is_some_and(|c| c.gaps.remove(sid)) {
                self.heal(&mut st, cid, sid);
            }
            self.flush(&mut st, cid, sid);
            if let Some(conn) = st.conns.get(&cid) {
                conn.send(frame.clone());
            }
        }
        log(format!("session {sid} exited ({code})"));
        // A chat the engine ran has its lines in the transcript, and no
        // client reaps it, so a suspended one would hold its buffer (up to
        // `PIPE_BUFFER_BYTES`) until it woke. With nobody attached they go.
        if let Some(session) = st.sessions.get_mut(sid).filter(|s| s.chat.is_some() && s.attached.is_empty()) {
            if let Body::Pipe(buffer) = &mut session.body {
                buffer.release();
            }
        }
        // Kept until reaped, for a reconnecting app; nobody reaps while draining.
        if st.draining {
            self.forget(&mut st, sid);
        }
        self.arm_idle(&mut st);
    }

    /// A PTY's tree gets SIGKILL; a pipe's gets SIGTERM, then SIGKILL after
    /// a grace, then its stragglers. Waits,
    /// bounded, for the exit.
    async fn terminate(&self, sid: &str) {
        let (pid, pipe, mut exited, mut reaped) = {
            let st = self.state.locked();
            let Some(s) = st.sessions.get(sid) else {
                return;
            };
            if !s.running() {
                return;
            }
            let pipe = matches!(s.body, Body::Pipe(_));
            // A run stopped is not a run failed (`run.failed`). The state's lock before the runs'.
            if let Some(run) = self.cli_runs.locked().iter_mut().find(|r| r.sid == sid) {
                run.stopping = true;
            }
            (s.pid, pipe, s.exited.subscribe(), s.reaped.subscribe())
        };
        if pipe {
            // The ladder follows the child, not the drain: a helper holding
            // its output open must not hold up the straggler pass.
            let grace = Duration::from_millis(800);
            let mut signalled = kill_tree_off_loop(pid, false).await;
            if !wait_exit(&mut reaped, grace).await {
                signalled.extend(kill_tree_off_loop(pid, true).await);
                if !wait_exit(&mut reaped, grace).await {
                    signalled.clear();
                }
            }
            kill_stragglers(pid, signalled, grace).await;
            wait_exit(&mut exited, Duration::from_secs(3)).await;
        } else {
            kill_tree_off_loop(pid, true).await;
            wait_exit(&mut exited, Duration::from_secs(2)).await;
        }
    }

    fn forget(&self, st: &mut State, sid: &str) {
        let Some(session) = st.sessions.shift_remove(sid) else {
            return;
        };
        crate::harness_account_hub::forget_launch(sid);
        self.retired.locked().remove(sid);
        if st.by_key.get(&session.key).is_some_and(|s| s == sid) {
            st.by_key.remove(&session.key);
        }
        for cid in &session.attached {
            if let Some(conn) = st.conns.get_mut(cid) {
                conn.streaming.remove(sid);
                conn.background_sessions.remove(sid);
                conn.gaps.remove(sid);
                conn.outboxes.remove(sid);
            }
        }
        if st.draining && st.sessions.is_empty() {
            log("drained - nothing left to hold");
            self.finish(st, false);
        }
    }

    fn stats(&self) -> Map<String, Value> {
        let lag = self.lag.locked().read("main", Instant::now());
        self.lag_asked.notify_one();
        let st = self.state.locked();
        let sessions: Vec<Value> = st
            .sessions
            .values()
            .map(|s| {
                json!({
                    "sessionId": s.id,
                    "kind": s.kind(),
                    "bytesIn": s.bytes_in,
                    "bytesOut": s.bytes_out,
                    "flushes": s.flushes,
                    "ringBytes": s.buffered_bytes(),
                    "attached": s.attached.len(),
                    "worker": 0,
                })
            })
            .collect();
        let mut ids: Vec<&u64> = st.conns.keys().collect();
        ids.sort();
        let connections: Vec<Value> = ids
            .into_iter()
            .map(|id| {
                let c = &st.conns[id];
                json!({
                    "id": id,
                    "pendingBytes": c.pending(),
                    "bytesSent": c.session_link().sent.load(Ordering::Relaxed),
                    "streaming": c.streaming.len(),
                    "worker": 0,
                })
            })
            .collect();
        msg(json!({
            "pid": std::process::id(),
            "uptimeMs": self.started.elapsed().as_millis() as u64,
            "isolates": [lag],
            "sessions": sessions,
            "connections": connections,
            "gitReads": crate::git::read_stats(),
        }))
    }

    /// Stops listening, releases the endpoint record, refuses spawns, and
    /// exits once its last session exits.
    pub fn drain(&self) {
        let mut st = self.state.locked();
        if st.draining {
            return;
        }
        st.draining = true;
        st.idle_gen += 1;
        log(format!("draining: {} session(s) held, no new ones accepted", st.sessions.len()));
        self.stop_listening.notify_one();
        self.stop_data.notify_one();
        if let Some(e) = self.endpoint.locked().take() {
            endpoint::remove_endpoint_if_mine(&self.config.data_root, &e);
        }
        let exited: Vec<String> = st.sessions.values().filter(|s| !s.running()).map(|s| s.id.clone()).collect();
        for sid in exited {
            self.forget(&mut st, &sid);
        }
        if st.sessions.is_empty() {
            self.finish(&mut st, false);
        }
    }

    pub fn shutdown(&self, kill_sessions: bool) {
        let mut st = self.state.locked();
        self.finish(&mut st, kill_sessions);
    }

    fn finish(&self, st: &mut State, kill_sessions: bool) {
        if st.shut_down {
            return;
        }
        st.shut_down = true;
        st.idle_gen += 1;
        crate::event_log::end_all(Path::new(&self.config.data_root));
        crate::db::checkpoint_all();
        self.stop_outside();
        self.stop_lan_listener_only();
        if kill_sessions && !st.sessions.is_empty() {
            log(format!("shutting down, killing {} session tree(s)", st.sessions.len()));
            for s in st.sessions.values().filter(|s| s.running()) {
                process::kill_tree(s.pid, matches!(s.body, Body::Pty(_)));
            }
        }
        st.sessions.clear();
        st.by_key.clear();
        for conn in st.conns.values_mut() {
            conn.closed = true;
            conn.disconnect.send_replace(true);
        }
        st.conns.clear();
        self.stop_listening.notify_one();
        self.stop_data.notify_one();
        if let Some(e) = self.endpoint.locked().take() {
            endpoint::remove_endpoint_if_mine(&self.config.data_root, &e);
        }
        let _ = self.done.send(true);
    }

    /// Exits after the idle period with nothing held. Disconnects alone never
    /// stop it, and neither does quiet while this computer is shared: its
    /// paired clients reach it only while it runs (env1). Nor while an
    /// automation waits for its time, looked at again each idle period.
    fn arm_idle(self: &Arc<Self>, st: &mut State) {
        st.idle_gen += 1;
        if st.draining || st.shut_down || !st.sessions.is_empty() || !st.conns.is_empty() {
            return;
        }
        if self.lan.locked().config.enabled {
            return;
        }
        let gen = st.idle_gen;
        let eng = self.clone();
        let idle = self.config.idle_shutdown;
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(idle).await;
                if eng.state.locked().idle_gen != gen {
                    return;
                }
                let looking = eng.clone();
                if !tokio::task::spawn_blocking(move || looking.automations_waiting()).await.unwrap_or(false) {
                    break;
                }
            }
            let mut st = eng.state.locked();
            if st.idle_gen != gen || !st.sessions.is_empty() || !st.conns.is_empty() || eng.lan.locked().config.enabled {
                return;
            }
            log(format!("idle for {}m with nothing held - exiting", idle.as_secs() / 60));
            eng.finish(&mut st, false);
        });
    }
}

/// `process::kill_tree` on a blocking thread: the walk runs `ps`.
async fn kill_tree_off_loop(pid: i64, force: bool) -> Vec<i64> {
    tokio::task::spawn_blocking(move || process::kill_tree(pid, force)).await.unwrap_or_default()
}

/// A child that exits on SIGTERM ends the ladder early, but a helper it
/// started may outlast it: every descendant signalled gets `grace`, then is
/// killed.
async fn kill_stragglers(root: i64, signalled: Vec<i64>, grace: Duration) {
    #[cfg(unix)]
    {
        let survivors = move || process::survivors(root, &signalled);
        let check = survivors.clone();
        let alive = tokio::task::spawn_blocking(check).await.unwrap_or_default();
        if alive.is_empty() {
            return;
        }
        tokio::time::sleep(grace).await;
        let _ = tokio::task::spawn_blocking(move || process::kill_pids(&survivors())).await;
    }
    #[cfg(windows)]
    let _ = (root, signalled, grace);
}

async fn wait_exit(exited: &mut watch::Receiver<bool>, limit: Duration) -> bool {
    tokio::time::timeout(limit, exited.wait_for(|gone| *gone)).await.is_ok()
}

fn send_reset(conn: &Conn, sid: &str, ring: &[u8]) {
    let mut out = Vec::with_capacity(REPLAY_RESET.len() + ring.len());
    out.extend_from_slice(&REPLAY_RESET);
    out.extend_from_slice(ring);
    conn.send(session_frame(FRAME_OUTPUT, sid, &out));
}

/// The event loop's lateness, sampled every 10 ms.
struct LagProbe {
    samples: Vec<i64>,
    next: usize,
    count: usize,
    /// When the measurements were last asked for.
    asked: Option<Instant>,
}

impl Default for LagProbe {
    fn default() -> Self {
        LagProbe { samples: vec![0; 1024], next: 0, count: 0, asked: None }
    }
}

impl LagProbe {
    /// How long sampling carries on after the measurements were last asked
    /// for: longer than a client leaves between two reads of them.
    const WATCHED_FOR: Duration = Duration::from_secs(10);

    /// Whether a client has asked for the measurements lately.
    fn watched(&self, now: Instant) -> bool {
        self.asked.is_some_and(|asked| now.duration_since(asked) < Self::WATCHED_FOR)
    }

    fn record(&mut self, drift_us: i64) {
        self.samples[self.next] = drift_us.max(0);
        self.next = (self.next + 1) % self.samples.len();
        self.count = (self.count + 1).min(self.samples.len());
    }

    /// The measurements for a client asking at [now]. The first ask after a
    /// pause has none yet: samples from before it are not the loop now.
    fn read(&mut self, name: &str, now: Instant) -> Value {
        if !self.watched(now) {
            (self.next, self.count) = (0, 0);
        }
        self.asked = Some(now);
        self.snapshot(name)
    }

    fn snapshot(&self, name: &str) -> Value {
        if self.count == 0 {
            return json!({"name": name, "p50Us": 0, "p99Us": 0, "maxUs": 0, "samples": 0});
        }
        let mut sorted = self.samples[..self.count].to_vec();
        sorted.sort_unstable();
        let at = |q: f64| sorted[((sorted.len() - 1) as f64 * q).round() as usize];
        json!({"name": name, "p50Us": at(0.5), "p99Us": at(0.99), "maxUs": sorted[sorted.len() - 1], "samples": self.count})
    }
}
