// Replacing the engine with a newer build in place (upg1), so an app update
// brings the engine with it and no terminal stops.
//
// `upgrade` names the new build. It is run once to check that it reads this
// engine's hand-over (`handoff-format`), then the engine waits until
// nothing is mid-way: no chat on a turn or at a prompt, no request being
// answered, no install or sign-in, no command of its own running. Quiet
// chats are put to sleep as they come to rest (wake1 wakes them on the next
// send). Then every session's readers park (`carry.rs`), its state goes into
// a hand-over file, and the engine execs the new build with the same pid:
// the children stay its own, and their descriptors and the control socket's
// listener are kept across the exec. The new engine (`serve --resume`)
// reads the file, takes the sessions and the listener back, and serves the
// same endpoint and token. Clients see their connection close and reconnect.
//
// If the exec fails the sessions are started reading again where they
// stopped, and the engine carries on as it was.

use super::*;

/// The hand-over file this build writes.
pub const HANDOFF_FORMAT: u32 = 1;

/// Every hand-over format this build reads, oldest first. When
/// [HANDOFF_FORMAT] goes up, the one before stays here (and `migrate` turns
/// it into the new one), so an engine on the last release can still hand
/// over to this one instead of being restarted.
pub const HANDOFF_READS: &[u32] = &[1];

/// What `cs-engine handoff-format` prints: the oldest format this build
/// reads. Engines before `handoff-formats` ask only this, and go ahead when
/// it is their own; a single format is all they write.
pub fn handoff_format_line() -> String {
    HANDOFF_READS.first().copied().unwrap_or(HANDOFF_FORMAT).to_string()
}

/// What `cs-engine handoff-formats` prints: every format it reads.
pub fn handoff_formats_line() -> String {
    HANDOFF_READS.iter().map(u32::to_string).collect::<Vec<_>>().join(" ")
}

/// A hand-over in a format this build reads, as the format it works on.
fn migrate(snap: Value) -> Result<Value, String> {
    let format = snap.get("format").and_then(Value::as_u64).unwrap_or(0) as u32;
    if !HANDOFF_READS.contains(&format) {
        return Err(format!("the hand-over is in format {format}, which this build does not read"));
    }
    // Each step turns format n into n + 1, here, as formats are added.
    Ok(snap)
}

/// Whether a build that answered `handoff-formats` with [said] (or, before
/// that, `handoff-format`) takes this engine's hand-over.
fn reads_ours(said: &str) -> bool {
    said.split_whitespace().filter_map(|f| f.parse::<u32>().ok()).any(|f| f == HANDOFF_FORMAT)
}

const SNAPSHOT_FILE: &str = "engine-upgrade.json";
/// A request unanswered this long is taken to have none coming.
const STALE_REQUEST: Duration = Duration::from_secs(15 * 60);
/// How long the sessions are given to park.
const PARK_BUDGET: Duration = Duration::from_secs(5);
/// How often a waiting upgrade looks again.
const DRIVE_POLL: Duration = Duration::from_secs(1);
/// How long the new build is given to say its format.
const CHECK_BUDGET: Duration = Duration::from_secs(15);

pub fn snapshot_path(data_root: &str) -> PathBuf {
    Path::new(data_root).join(SNAPSHOT_FILE)
}

/// The requests asked and not yet answered, by connection and request id.
#[derive(Default)]
pub(super) struct Requests {
    open: Mutex<HashMap<(u64, String), (String, Instant)>>,
}

impl Requests {
    pub(super) fn asked(&self, cid: u64, id: Option<&Value>, kind: &str) {
        let Some(id) = id.filter(|v| !v.is_null()) else {
            return;
        };
        self.open.locked().insert((cid, id.to_string()), (kind.to_string(), Instant::now()));
    }

    pub(super) fn answered(&self, cid: u64, message: &Value) {
        let Some(id) = message.get("id").filter(|v| !v.is_null()) else {
            return;
        };
        let mut open = self.open.locked();
        if !open.is_empty() {
            open.remove(&(cid, id.to_string()));
        }
    }

    /// The kind of a request still being answered on a connection [live] keeps.
    pub(super) fn waiting(&self, live: impl Fn(u64) -> bool) -> Option<String> {
        let mut open = self.open.locked();
        open.retain(|(cid, _), (_, at)| live(*cid) && at.elapsed() < STALE_REQUEST);
        open.values().next().map(|(kind, _)| kind.clone())
    }
}

/// A session whose readers stopped for an upgrade: what its `run_session`
/// was part way through.
pub(super) struct Parked {
    pub splitters: [LineSplitter; 2],
    /// The streams still open, which the next engine reads on.
    pub open: Vec<u8>,
    pub exit: Option<i64>,
    pub events: mpsc::UnboundedReceiver<ChildEvent>,
}

/// Where a `run_session` handed on picks up.
#[derive(Default)]
pub(super) struct Resume {
    pub splitters: [LineSplitter; 2],
    pub eofs: usize,
}

#[derive(Clone)]
pub(super) struct Pending {
    executable: PathBuf,
    version: String,
}

/// Why a hand-over did not happen: [Retry] once things settle again, or
/// give the upgrade up.
#[cfg(unix)]
enum Stop {
    Retry(String),
    GiveUp(String),
}

/// The formats [exe] says it reads: `handoff-formats`, or from a build
/// before it the one `handoff-format` names. None when it says nothing.
async fn handoff_formats(exe: &Path) -> Option<String> {
    for ask in ["handoff-formats", "handoff-format"] {
        let exe = exe.to_path_buf();
        let run = tokio::task::spawn_blocking(move || {
            std::process::Command::new(exe).arg(ask).stdin(std::process::Stdio::null()).stderr(std::process::Stdio::null()).output()
        });
        let out = tokio::time::timeout(CHECK_BUDGET, run).await.ok()?.ok()?.ok()?;
        let said = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if out.status.success() && !said.is_empty() {
            return Some(said);
        }
    }
    None
}

impl Engine {
    pub(super) async fn upgrade_request(self: Arc<Self>, cid: u64, m: &Map<String, Value>, rid: Option<Value>) {
        let reply = self.upgrade_answer(m, &rid).await;
        let st = self.state.locked();
        self.reply(&st, cid, reply);
    }

    async fn upgrade_answer(self: &Arc<Self>, m: &Map<String, Value>, rid: &Option<Value>) -> Value {
        if !cfg!(unix) {
            return coded_error(rid, ERROR_UPGRADE_UNSUPPORTED, "This engine cannot be upgraded in place here.");
        }
        let text = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("").to_string();
        let (exe, version) = (PathBuf::from(text("executable")), text("version"));
        if version.is_empty() || !exe.is_absolute() {
            return error(rid, "upgrade needs an absolute executable and a version");
        }
        if !exe.is_file() {
            return error(rid, &format!("there is no engine at {}", exe.display()));
        }
        if version == self.version() {
            return with_id(msg(json!({"type": "ok", "state": "current"})), rid);
        }
        // Asked again for the build it waits on: what it waits on, for the app to show.
        let same = self.upgrade.locked().as_ref().is_some_and(|p| p.executable == exe && p.version == version);
        if same {
            return self.waiting_reply(rid).await;
        }
        match handoff_formats(&exe).await {
            Some(said) if reads_ours(&said) => {}
            found => {
                let said = found.unwrap_or_else(|| "none".to_string());
                log(format!("upg1: {} reads hand-over format(s) {said}, not {HANDOFF_FORMAT}", exe.display()));
                return coded_error(rid, ERROR_UPGRADE_UNSUPPORTED, &format!("{version} cannot take this engine's sessions over."));
            }
        }
        let first = {
            let mut pending = self.upgrade.locked();
            let first = pending.is_none();
            *pending = Some(Pending { executable: exe.clone(), version: version.clone() });
            first
        };
        log(format!("upg1: upgrading {} to {version} ({}) once nothing is mid-way", self.version(), exe.display()));
        if first {
            tokio::spawn(self.clone().drive_upgrade());
        }
        self.waiting_reply(rid).await
    }

    /// `relabel`: an app update whose engine is this same build (equal build
    /// ids from CI) takes this engine as it is, under the new version, with
    /// nothing restarted. Refused unless this engine has an id and it is the
    /// one given, and while an upgrade waits (that one goes ahead instead).
    pub(super) fn relabel_answer(&self, m: &Map<String, Value>, rid: &Option<Value>) -> Value {
        self.relabel_as(crate::build_id::build_id(), m, rid)
    }

    /// [relabel_answer] for an engine whose build id is [own].
    pub(super) fn relabel_as(&self, own: Option<&str>, m: &Map<String, Value>, rid: &Option<Value>) -> Value {
        let text = |k: &str| m.get(k).and_then(Value::as_str).unwrap_or("").trim().to_string();
        let (version, given) = (text("version"), text("buildId"));
        if version.is_empty() || given.is_empty() {
            return error(rid, "relabel needs a version and a buildId");
        }
        let Some(own) = own else {
            return coded_error(rid, ERROR_RELABEL_REFUSED, "This engine has no build id: a local or dirty build is always upgraded.");
        };
        if given != own {
            return coded_error(rid, ERROR_RELABEL_REFUSED, &format!("{version} is build {given}; this engine is build {own}."));
        }
        if self.upgrade_pending() {
            return coded_error(rid, ERROR_RELABEL_REFUSED, "An upgrade is under way.");
        }
        let from = std::mem::replace(&mut *self.version.locked(), version.clone());
        if from == version {
            return with_id(msg(json!({"type": "ok", "state": "current"})), rid);
        }
        log(format!("relabel: build {own} is {version} now (was {from}), nothing restarted"));
        with_id(msg(json!({"type": "ok", "state": "relabeled", "from": from})), rid)
    }

    /// `ok` with state waiting, and waitingOn while something is mid-way.
    async fn waiting_reply(self: &Arc<Self>, rid: &Option<Value>) -> Value {
        let mut reply = msg(json!({"type": "ok", "state": "waiting"}));
        if let Some(why) = self.upgrade_blocked().await {
            reply.insert("waitingOn".into(), json!(why));
        }
        with_id(reply, rid)
    }

    /// An upgrade is waiting: turns that would start are held (`hold_turn`).
    pub(super) fn upgrade_pending(&self) -> bool {
        self.upgrade.locked().is_some()
    }

    /// An upgrade waiting, as a test sees it, with nothing driving it.
    #[cfg(test)]
    pub(super) fn set_upgrade_pending(&self, on: bool) {
        *self.upgrade.locked() = on.then(|| Pending { executable: PathBuf::from("/nonexistent"), version: "test".into() });
    }

    /// Puts quiet chats to sleep and hands over once nothing is mid-way.
    async fn drive_upgrade(self: Arc<Self>) {
        let mut said = String::new();
        loop {
            let Some(pending) = self.upgrade.locked().clone() else {
                return;
            };
            self.suspend_for_upgrade().await;
            match self.upgrade_blocked().await {
                Some(why) => {
                    if why != said {
                        log(format!("upg1: waiting to upgrade to {}: {why}", pending.version));
                        said = why;
                    }
                }
                None => {
                    #[cfg(unix)]
                    match self.hand_over(&pending).await {
                        Err(Stop::Retry(why)) => {
                            log(format!("upg1: not upgrading yet: {why}"));
                            said = why;
                        }
                        Err(Stop::GiveUp(why)) => {
                            log(format!("upg1: the upgrade to {} did not go ahead: {why}", pending.version));
                            *self.upgrade.locked() = None;
                            // The turns held for it go now, on this engine.
                            tokio::spawn(self.clone().resume_queues());
                            return;
                        }
                        Ok(()) => {}
                    }
                }
            }
            if self.state.locked().shut_down {
                *self.upgrade.locked() = None;
                return;
            }
            tokio::time::sleep(DRIVE_POLL).await;
        }
    }

    /// Every chat at rest is put to sleep, as a quiet one is.
    async fn suspend_for_upgrade(self: &Arc<Self>) {
        let chats: Vec<(String, ChatTarget, Option<String>, crate::wake::Busy)> = {
            let st = self.state.locked();
            st.sessions
                .values()
                .filter(|s| s.running())
                .filter_map(|s| Some((s.id.clone(), s.chat.clone()?, s.teammate_id.clone(), chat_busy(s))))
                .collect()
        };
        for (sid, chat, teammate, busy) in chats {
            if busy.working || busy.at_prompt {
                continue;
            }
            let _ = self.suspend_chat(&sid, &chat, teammate.as_deref(), busy, "upgrading").await;
        }
    }

    /// What the upgrade waits on, None once nothing is mid-way.
    async fn upgrade_blocked(&self) -> Option<String> {
        let pids: HashSet<i64> = {
            let st = self.state.locked();
            if let Some(why) = self.sessions_blocked(&st) {
                return Some(why);
            }
            st.sessions.values().filter(|s| s.running()).map(|s| s.pid).collect()
        };
        let busy = [
            (!self.per_turn_chats.locked().is_empty(), "a goal is between turns"),
            (!self.turn_queues.locked().is_empty(), "queued turns are being sent"),
            (!self.answering_repo_requests.locked().is_empty(), "a repo request is being answered"),
            (!self.side_questions.locked().is_empty(), "a side question is being answered"),
            (self.wakes.any(), "a chat is waking"),
            (self.cli_updater.get().is_some_and(|u| u.busy()), "an agent CLI is being updated"),
        ];
        if let Some((_, why)) = busy.iter().find(|(on, _)| *on) {
            return Some(why.to_string());
        }
        #[cfg(unix)]
        {
            let children = tokio::task::spawn_blocking(crate::carry::children).await.unwrap_or_default();
            let helpers = process::helpers();
            if let Some(pid) = children.into_iter().find(|p| !pids.contains(p) && !helpers.contains(p)) {
                return Some(format!("process {pid}, which the engine started, is still running"));
            }
        }
        let _ = pids;
        None
    }

    /// What the sessions and requests the state holds leave mid-way.
    fn sessions_blocked(&self, st: &State) -> Option<String> {
        if st.draining || st.shut_down {
            return Some("the engine is shutting down".into());
        }
        // Said as the app shows it: how many agents, and whether one needs the operator.
        let (mut asking, mut working, mut resting) = (0, 0, 0);
        for s in st.sessions.values().filter(|s| s.running()) {
            if s.chat.is_some() || s.recorder.is_some() || s.codex.is_some() || s.acp.is_some() {
                let busy = chat_busy(s);
                if busy.at_prompt {
                    asking += 1;
                } else if busy.working || s.acp.is_some() {
                    working += 1;
                } else {
                    resting += 1;
                }
            } else if s.input.as_ref().is_some_and(|i| i.unwritten() > 0) {
                return Some(format!("input to {} is still being written", s.id));
            }
        }
        let agents = |n: usize| if n == 1 { "an agent".to_string() } else { format!("{n} agents") };
        if asking > 0 {
            let waits = if asking == 1 { "waits" } else { "wait" };
            return Some(format!("{} {waits} for your answer", agents(asking)));
        }
        if working > 0 {
            let is = if working == 1 { "is" } else { "are" };
            return Some(format!("{} {is} finishing a turn", agents(working)));
        }
        if resting > 0 {
            return Some("agents are being put to sleep".into());
        }
        let live: HashSet<u64> = st.conns.keys().copied().collect();
        self.requests.waiting(|cid| live.contains(&cid)).map(|kind| format!("a {kind} request is being answered"))
    }

    /// [sid]'s `run_session` stopped for an upgrade, part way through this.
    pub(super) fn park_session(
        &self,
        sid: &str,
        splitters: [LineSplitter; 2],
        open: Vec<u8>,
        exit: Option<i64>,
        events: mpsc::UnboundedReceiver<ChildEvent>,
    ) {
        if let Some(s) = self.state.locked().sessions.get_mut(sid) {
            s.parked = Some(Parked { splitters, open, exit, events });
        }
        self.upgrade_parked.notify_waiters();
    }

    /// Parks every session and execs [pending]; returns only when it did not.
    #[cfg(unix)]
    async fn hand_over(self: &Arc<Self>, pending: &Pending) -> Result<(), Stop> {
        use std::os::unix::process::CommandExt;

        log(format!("upg1: handing over to {}", pending.version));
        let gate = crate::carry::park_all();
        let _ = self.parking.send(true);
        let deadline = Instant::now() + PARK_BUDGET;
        loop {
            let reading = {
                let st = self.state.locked();
                st.sessions.values().filter(|s| s.running() && s.parked.is_none()).count()
            };
            if reading == 0 && gate.settled() {
                break;
            }
            if Instant::now() >= deadline {
                self.unpark();
                return Err(Stop::Retry(format!("{reading} session(s) did not stop reading in time")));
            }
            let _ = tokio::time::timeout(Duration::from_millis(50), self.upgrade_parked.notified()).await;
        }

        // Held to the exec: nothing changes under the snapshot.
        let mut st = self.state.locked();
        let late = st.sessions.values().any(|s| s.running() && s.parked.is_none());
        if let Some(why) = self.sessions_blocked(&st).or(late.then(|| "a session started".to_string())) {
            drop(st);
            self.unpark();
            return Err(Stop::Retry(why));
        }
        let (snapshot, carried) = self.snapshot(&mut st, pending);
        let path = snapshot_path(&self.config.data_root);
        if let Err(e) = write_private(&path, &dart_json(&snapshot)) {
            drop(st);
            self.unpark();
            return Err(Stop::GiveUp(format!("could not write {}: {e}", path.display())));
        }
        for &fd in &carried {
            crate::carry::set_cloexec(fd, false);
        }
        log(format!("upg1: exec {} as {} with {} session(s)", pending.executable.display(), pending.version, st.sessions.len()));
        let idle = (self.config.idle_shutdown.as_secs() / 60).to_string();
        let _ = std::io::Write::flush(&mut std::io::stdout());
        let failed = std::process::Command::new(&pending.executable)
            .args(["serve", "--data-dir", &self.config.data_root, "--idle-minutes", &idle])
            .args(["--app-version", &pending.version, "--resume"])
            .arg(&path)
            .exec();

        for &fd in &carried {
            crate::carry::set_cloexec(fd, true);
        }
        let _ = std::fs::remove_file(&path);
        drop(st);
        self.unpark();
        Err(Stop::GiveUp(format!("exec failed: {failed}")))
    }

    /// The hand-over file's contents, and the descriptors it names.
    #[cfg(unix)]
    fn snapshot(&self, st: &mut State, pending: &Pending) -> (Value, Vec<i32>) {
        let listener = self.listener_fd.load(Ordering::SeqCst);
        let mut carried = vec![listener];
        let endpoint = self.endpoint();
        let mut sessions = Vec::new();
        for s in st.sessions.values_mut() {
            // A chat's session that ended holds nothing a client attaches to.
            if s.chat.is_some() {
                continue;
            }
            let pipe = matches!(s.body, Body::Pipe(_));
            let mut fds = process::Fds::default();
            let (mut exit, mut eofs, mut splitters) = (None, 0, Vec::new());
            if let Some(parked) = s.parked.as_mut() {
                while let Ok(event) = parked.events.try_recv() {
                    if let ChildEvent::Exit(code) = event {
                        parked.exit = Some(code);
                    }
                }
                exit = parked.exit;
                let needed: usize = if pipe { 2 } else { 1 };
                eofs = needed - parked.open.len().min(needed);
                let open = |stream: u8, fd: i32| if parked.open.contains(&stream) && fd >= 0 { fd } else { -1 };
                if pipe {
                    fds.stdout = open(STREAM_STDOUT, s.fds.stdout);
                    fds.stderr = open(STREAM_STDERR, s.fds.stderr);
                    // Only while its writer lives: a closed one's descriptor may be another's now.
                    if s.input.as_ref().is_some_and(|i| !i.is_closed()) {
                        fds.stdin = s.fds.stdin;
                    }
                } else if crate::carry::is_open(s.fds.pty) {
                    fds.pty = s.fds.pty;
                }
                splitters = parked.splitters.iter().map(LineSplitter::to_json).collect();
            }
            carried.extend([fds.pty, fds.stdin, fds.stdout, fds.stderr].into_iter().filter(|&fd| fd >= 0));
            let mut entry = msg(json!({
                "id": s.id,
                "key": s.key.to_json(),
                "label": s.label,
                "startedAt": s.started_at,
                "pid": s.pid,
                "running": s.running(),
                "exitCode": s.exit_code,
                "bytesIn": s.bytes_in,
                "bytesOut": s.bytes_out,
                "flushes": s.flushes,
                "cwd": s.cwd,
                "fds": {"pty": fds.pty, "stdin": fds.stdin, "stdout": fds.stdout, "stderr": fds.stderr},
                "exit": exit,
                "eofs": eofs,
                "splitters": splitters,
            }));
            match &s.body {
                Body::Pty(p) => {
                    entry.insert(
                        "pty".into(),
                        json!({
                            "ring": p.ring.to_json(),
                            "modes": p.modes.to_json(),
                            "cols": p.cols,
                            "rows": p.rows,
                            "cwd": p.cwd,
                            "thread": p.thread,
                        }),
                    );
                }
                Body::Pipe(buffer) => {
                    entry.insert("pipe".into(), buffer.to_json());
                }
            }
            sessions.push(Value::Object(entry));
        }
        let runs: Vec<Value> = self.cli_runs.locked().iter().map(cli_serve::Run::to_json).collect();
        let snapshot = json!({
            "format": HANDOFF_FORMAT,
            "from": self.version(),
            "version": pending.version,
            "port": endpoint.as_ref().map(|e| e.port),
            "token": endpoint.as_ref().map(|e| e.token.clone()),
            "listener": listener,
            "sessionCounter": st.session_counter,
            "baseEnv": st.base_env,
            "runs": runs,
            "sessions": sessions,
        });
        (snapshot, carried)
    }

    /// Every parked session reads and waits again where it stopped, its
    /// input as it was.
    #[cfg(unix)]
    fn unpark(self: &Arc<Self>) {
        crate::carry::reopen();
        let _ = self.parking.send(false);
        let again: Vec<(String, bool, mpsc::UnboundedReceiver<ChildEvent>, Resume)> = {
            let mut st = self.state.locked();
            st.sessions
                .values_mut()
                .filter_map(|s| {
                    let mut parked = s.parked.take()?;
                    while let Ok(event) = parked.events.try_recv() {
                        if let ChildEvent::Exit(code) = event {
                            parked.exit = Some(code);
                        }
                    }
                    let pipe = matches!(s.body, Body::Pipe(_));
                    let needed: usize = if pipe { 2 } else { 1 };
                    let eofs = needed - parked.open.len().min(needed);
                    let events = if pipe {
                        let open = |stream: u8, fd: i32| if parked.open.contains(&stream) { fd } else { -1 };
                        let fds = process::Fds {
                            stdout: open(STREAM_STDOUT, s.fds.stdout),
                            stderr: open(STREAM_STDERR, s.fds.stderr),
                            ..Default::default()
                        };
                        process::resume_pipe_events(s.pid, fds, parked.exit)
                    } else {
                        process::resume_pty_events(s.pid, s.fds.pty, parked.exit)
                    };
                    Some((s.id.clone(), pipe, events, Resume { splitters: parked.splitters, eofs }))
                })
                .collect()
        };
        for (sid, pipe, events, resume) in again {
            tokio::spawn(self.clone().run_session_from(sid, pipe, events, resume));
        }
    }

    /// Starts from the hand-over file at [path] an earlier engine of this
    /// pid left: its sessions, its listener and its endpoint.
    #[cfg(unix)]
    pub async fn resume(self: &Arc<Self>, path: &Path) -> std::io::Result<()> {
        use std::os::fd::FromRawFd;

        let bad = |what: &str| std::io::Error::new(std::io::ErrorKind::InvalidData, what.to_string());
        let raw = std::fs::read(path)?;
        let _ = std::fs::remove_file(path);
        let snap: Value = serde_json::from_slice(&raw).map_err(|e| bad(&e.to_string()))?;
        let snap = migrate(snap).map_err(|e| bad(&e))?;
        let fd = snap.get("listener").and_then(Value::as_i64).unwrap_or(-1) as i32;
        let port = snap.get("port").and_then(Value::as_u64).unwrap_or(0) as u16;
        let token = snap.get("token").and_then(Value::as_str).unwrap_or("").to_string();
        if fd < 0 || port == 0 || token.is_empty() || !crate::carry::is_open(fd) {
            return Err(bad("the hand-over names no listener"));
        }
        crate::carry::set_cloexec(fd, true);
        let listener = unsafe { std::net::TcpListener::from_raw_fd(fd) };
        listener.set_nonblocking(true)?;
        let listener = TcpListener::from_std(listener)?;

        let restored = self.restore(&snap);
        let held = restored.len();
        self.listen(listener, Endpoint { port, token }).await?;
        for (sid, pipe, events, resume) in restored {
            tokio::spawn(self.clone().run_session_from(sid, pipe, events, resume));
        }
        // What else the earlier engine ran (the board MCP host) is reaped here.
        let pids: HashSet<i64> = self.state.locked().sessions.values().map(|s| s.pid).collect();
        tokio::task::spawn_blocking(move || {
            for pid in crate::carry::children().into_iter().filter(|p| !pids.contains(p)) {
                process::note_helper(pid);
                crate::carry::reap_when_done(pid, move || process::forget_helper(pid));
            }
        });
        log(format!("upg1: took over from {} with {held} running session(s)", snap.get("from").and_then(Value::as_str).unwrap_or("?")));
        Ok(())
    }

    /// The sessions and runs in [snap], each running one's events and where
    /// its `run_session` picks up.
    #[cfg(unix)]
    fn restore(self: &Arc<Self>, snap: &Value) -> Vec<(String, bool, mpsc::UnboundedReceiver<ChildEvent>, Resume)> {
        let mut out = Vec::new();
        let mut st = self.state.locked();
        st.session_counter = snap.get("sessionCounter").and_then(Value::as_u64).unwrap_or(0);
        st.base_env = snap.get("baseEnv").filter(|v| v.is_object()).map(|v| string_map(Some(v)));
        let list = |v: &Value, k: &str| v.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        for v in list(snap, "sessions") {
            let (Some(sid), Some(key)) = (v.get("id").and_then(Value::as_str), SessionKey::try_decode(v.get("key"))) else {
                continue;
            };
            let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let int = |k: &str| v.get(k).and_then(Value::as_i64);
            let fd = |k: &str| v.get("fds").and_then(|f| f.get(k)).and_then(Value::as_i64).unwrap_or(-1) as i32;
            let pid = int("pid").unwrap_or(0);
            let exit = int("exit");
            let splitters = list(&v, "splitters");
            let splitter = |at: usize| splitters.get(at).map(LineSplitter::from_json).unwrap_or_default();
            let resume = Resume { splitters: [splitter(0), splitter(1)], eofs: int("eofs").unwrap_or(0) as usize };
            let mut exit_code = int("exitCode");
            let mut running = v.get("running") == Some(&Value::Bool(true));
            let (mut input, mut fds, mut events) = (None, process::Fds::default(), None);
            let body = if let Some(p) = v.get("pty") {
                let master = if running && crate::carry::is_open(fd("pty")) {
                    let adopted = process::adopt_pty(pid, fd("pty"), exit);
                    input = Some(adopted.started.input);
                    fds = adopted.started.fds;
                    events = Some(adopted.started.events);
                    adopted.master
                } else {
                    // Ended, or its terminal did not come across: nothing to write to.
                    match std::fs::File::open("/dev/null") {
                        Ok(null) => process::Master::Adopted(null.into()),
                        Err(_) => continue,
                    }
                };
                let num = |k: &str| p.get(k).and_then(Value::as_u64).unwrap_or(0).clamp(1, u16::MAX as u64) as u16;
                let field = |k: &str| p.get(k).and_then(Value::as_str).unwrap_or("").to_string();
                Body::Pty(Box::new(PtyBody {
                    master,
                    ring: SessionRing::from_json(p.get("ring").unwrap_or(&Value::Null)),
                    modes: ModeTracker::from_json(p.get("modes").unwrap_or(&Value::Null)),
                    cols: num("cols"),
                    rows: num("rows"),
                    cwd: field("cwd"),
                    thread: field("thread"),
                }))
            } else {
                if running {
                    let carried = process::Fds { pty: -1, stdin: fd("stdin"), stdout: fd("stdout"), stderr: fd("stderr") };
                    let adopted = process::adopt_pipe(pid, carried, exit);
                    input = Some(adopted.input);
                    fds = adopted.fds;
                    events = Some(adopted.events);
                }
                Body::Pipe(LineBuffer::from_json(v.get("pipe").unwrap_or(&Value::Null)))
            };
            if running && events.is_none() {
                running = false;
                exit_code = Some(-1);
            }
            let (exited, _) = watch::channel(!running);
            let (reaped, _) = watch::channel(!running);
            let session = Session {
                id: sid.to_string(),
                key: key.clone(),
                label: text("label"),
                started_at: text("startedAt"),
                pid,
                attached: HashSet::new(),
                exit_code: if running { None } else { exit_code.or(Some(-1)) },
                bytes_in: int("bytesIn").unwrap_or(0) as u64,
                bytes_out: int("bytesOut").unwrap_or(0) as u64,
                flushes: int("flushes").unwrap_or(0) as u64,
                input,
                fds,
                parked: None,
                exited,
                reaped,
                cwd: text("cwd"),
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
                streamed_chars: match &body {
                    Body::Pipe(b) => crate::team::streamed_chars(b.newest_first().filter(|l| l.stream != 1).map(|l| &l.bytes[..])),
                    Body::Pty(_) => 0,
                },
                body,
            };
            let pipe = matches!(session.body, Body::Pipe(_));
            st.sessions.insert(sid.to_string(), session);
            st.by_key.insert(key, sid.to_string());
            if let Some(events) = events {
                out.push((sid.to_string(), pipe, events, resume));
            }
        }
        let runs: Vec<cli_serve::Run> = list(snap, "runs").iter().filter_map(cli_serve::Run::from_json).collect();
        for run in &runs {
            if let Some(s) = st.sessions.get(&run.sid).filter(|s| s.running()) {
                self.announce_run_end(run, s.exited.subscribe());
                if run.origin.by_agent() {
                    self.watch_idle(run.sid.clone());
                }
            }
        }
        *self.cli_runs.locked() = runs;
        out
    }
}

/// [text] in a file only its owner reads: it carries the endpoint's token.
#[cfg(unix)]
fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut file = std::fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).open(path)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_is_waited_on_until_its_reply_names_it() {
        let requests = Requests::default();
        requests.asked(1, Some(&json!(7)), "gitStatus");
        requests.asked(1, None, "input");
        assert_eq!(requests.waiting(|_| true).as_deref(), Some("gitStatus"));
        requests.answered(1, &json!({"type": "ok", "id": 8}));
        requests.answered(2, &json!({"type": "ok", "id": 7}));
        assert!(requests.waiting(|_| true).is_some());
        requests.answered(1, &json!({"type": "ok", "id": 7}));
        assert_eq!(requests.waiting(|_| true), None);
    }

    #[test]
    fn this_build_reads_the_format_it_writes() {
        assert!(HANDOFF_READS.contains(&HANDOFF_FORMAT));
        assert!(HANDOFF_READS.windows(2).all(|w| w[0] < w[1]), "oldest first");
        assert!(reads_ours(&handoff_formats_line()));
        // An engine from before handoff-formats checks handoff-format against its own.
        assert_eq!(handoff_format_line(), HANDOFF_READS[0].to_string());
    }

    #[test]
    fn a_build_that_reads_other_formats_is_refused() {
        assert!(!reads_ours(""));
        assert!(!reads_ours("garbage"));
        assert!(!reads_ours(&(HANDOFF_FORMAT + 1).to_string()));
        assert!(reads_ours(&format!("{} {}", HANDOFF_FORMAT, HANDOFF_FORMAT + 1)));
    }

    #[test]
    fn a_hand_over_in_a_format_not_read_is_refused() {
        assert!(migrate(json!({"format": HANDOFF_FORMAT, "sessions": []})).is_ok());
        assert!(migrate(json!({"format": 0})).is_err());
        assert!(migrate(json!({"format": HANDOFF_FORMAT + 99})).is_err());
        assert!(migrate(json!({})).is_err());
    }

    #[test]
    fn a_closed_connection_leaves_nothing_to_wait_on() {
        let requests = Requests::default();
        requests.asked(3, Some(&json!("a")), "worktreeCreate");
        assert_eq!(requests.waiting(|cid| cid != 3), None);
    }
}
