// The read's half of the usage-limit card and the session notices (ulim1,
// note1): what `readThreadChat` adds from the fold's `chat_notices::Notices`,
// and `resumeAtUsageReset` and `signInMcpServer`.
//
// The card's wait is the engine's: a timer here
// sends the carry-on line into the thread's chat when the
// account resets, for every provider, whatever window shows the thread.
// A wait lives as long as this engine; a card that settled (resumed,
// switched) is kept in the thread's pane dir, so its quiet line stays.
//
// A notice's Sign in runs the chat's own CLI login:
// `claude mcp login` or `codex mcp login` in a hidden terminal under the
// chat's account, the CLI opening the browser itself. A server CommandSlate
// wires into a Claude chat is first found in, or added to, Claude Code's
// own config at user scope under the same name and address. One sign-in at a time: a second abandons the
// first. Connected, the chat ends once it is idle, and its next turn
// starts it with the server signed in.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use serde_json::{json, Map, Value};

use super::thread_chat_read::ChatAsk;
use super::*;
use crate::chat::event::UsageLimitInfo;
use crate::chat_notices::{self as notices, said, Diagnosis, LimitView, Phase, Settled, SignIn};
use crate::team::DeskFold;

/// How long a sign-in waits for the browser.
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(5 * 60);

/// A card's wait for its reset.
#[derive(Clone, Copy)]
struct Wait {
    limit_at: i64,
    resume_at: i64,
    generation: u64,
}

/// The chat's newest limit as the last read folded it, by thread.
static LIMITS: Mutex<Option<HashMap<String, (UsageLimitInfo, i64)>>> = Mutex::new(None);
static WAITS: Mutex<Option<HashMap<String, Wait>>> = Mutex::new(None);
static WAIT_GENERATION: AtomicU64 = AtomicU64::new(0);

/// Where each server's latest sign-in got to, by thread and server.
static SIGN_INS: Mutex<Option<HashMap<(String, String), SignIn>>> = Mutex::new(None);
/// The sign-in running: its thread and server, generation and process.
static IN_FLIGHT: Mutex<Option<(String, String, u64, i64)>> = Mutex::new(None);
static SIGN_IN_GENERATION: AtomicU64 = AtomicU64::new(0);

/// A thread's key in the maps above: its transcript, one per chat.
fn key_of(target: &ChatTarget) -> String {
    target.transcript().to_string_lossy().into_owned()
}

fn waiting(key: &str) -> Option<Wait> {
    WAITS.locked().as_ref()?.get(key).copied()
}

fn stop_waiting(key: &str) {
    if let Some(waits) = WAITS.locked().as_mut() {
        waits.remove(key);
    }
}

fn sign_in_of(key: &str, server: &str) -> Option<SignIn> {
    SIGN_INS.locked().as_ref()?.get(&(key.to_string(), server.to_string())).cloned()
}

fn set_sign_in(key: &str, server: &str, state: SignIn) {
    SIGN_INS.locked().get_or_insert_with(HashMap::new).insert((key.to_string(), server.to_string()), state);
}

/// The tool server's launch, found once.
fn diagnosis(data_root: &Path, target: &ChatTarget) -> Diagnosis {
    static FOUND: OnceLock<Result<crate::chat_mcp::ServerLaunch, String>> = OnceLock::new();
    let Ok(launch) = FOUND.get_or_init(|| crate::chat_mcp::locate(data_root)) else {
        return Diagnosis { source: "notFound", ..Diagnosis::default() };
    };
    let config_path = (target.provider == "claude")
        .then(|| target.thread_dir.join("mcp").join(format!("{}.json", target.thread_id)).to_string_lossy().into_owned());
    Diagnosis { source: "bundledExe", command: Some(launch.command.clone()), config_path }
}

/// The workspace a thread dir is in: the workspace's own, or `threads/<id>` under it.
fn workspace_of(target: &ChatTarget) -> Option<&Path> {
    if target.thread_dir.ends_with(Path::new("threads").join(&target.thread_id)) {
        target.thread_dir.parent().and_then(Path::parent)
    } else {
        Some(target.thread_dir.as_path())
    }
}

/// The ids CommandSlate wires into [target]'s chat.
fn managed(data_root: &Path, target: &ChatTarget) -> HashSet<String> {
    let Some(ws) = workspace_of(target) else { return HashSet::new() };
    thread_chat::own_servers(data_root, ws, target).into_iter().map(|o| o.id).collect()
}

/// The CommandSlate-wired server [server] is, with its config, when it is one.
fn managed_entry(data_root: &Path, target: &ChatTarget, server: &str) -> Option<crate::mcp_servers::Own> {
    let ws = workspace_of(target)?;
    let id = notices::workspace_id_for_server(server);
    thread_chat::own_servers(data_root, ws, target).into_iter().find(|o| o.id == server || o.id == id)
}

impl Engine {
    /// `readThreadChat`'s notices, and the usage-limit card's state on its
    /// `usageLimit`, for [target] as of [now].
    pub(super) fn chat_notices_reply(&self, reply: &mut Value, target: &ChatTarget, fold: &DeskFold, _live: bool, now: i64) {
        let key = key_of(target);
        let messages = fold.messages();
        if let Some((info, at)) = fold.usage_limit() {
            LIMITS.locked().get_or_insert_with(HashMap::new).insert(key.clone(), (info.clone(), *at));
            let pane = crate::questions::pane_dir(target);
            let view = LimitView {
                info,
                at: *at,
                cleared: crate::harness_account_hub::chat_limit_cleared_at(&target.thread_id),
                now,
                settled: notices::read_settled(&pane),
                waiting: waiting(&key).filter(|w| w.limit_at == *at).map(|w| w.resume_at),
                user_after: notices::user_after(messages, *at),
                message_id: notices::message_before(messages, *at),
            };
            match notices::limit_wire(&view) {
                Some(card) => reply["usageLimit"] = card,
                None => {
                    if let Some(map) = reply.as_object_mut() {
                        map.remove("usageLimit");
                    }
                }
            }
        }
        let Some(roster) = fold.notices().roster() else { return };
        let data_root = Path::new(&self.config.data_root);
        let at = notices::message_before(messages, roster.at);
        let mut out = Vec::new();
        let tools = notices::workspace_tools(&roster.servers);
        if tools != notices::ToolsState::Available {
            out.extend(notices::workspace_tools_notice(&tools, &diagnosis(data_root, target), at));
        }
        // Only a roster with a server down is worth reading the workspace's servers for.
        let down = roster.servers.iter().any(|s| s.name != crate::chat_mcp::SERVER_NAME && !notices::is_connected(s));
        if down {
            let rows = notices::mcp_auth(&roster.servers, &managed(data_root, target), &target.provider);
            out.extend(notices::mcp_notice(&rows, |name| sign_in_of(&key, name), at));
        }
        if !out.is_empty() {
            reply["notices"] = Value::Array(out);
        }
    }

    /// `resumeAtUsageReset` and `signInMcpServer`.
    pub(super) async fn chat_notices_request(self: &Arc<Self>, cid: u64, kind: &str, m: &Map<String, Value>, rid: Option<Value>) {
        let answer = match kind {
            "resumeAtUsageReset" => self.resume_at_usage_reset(m).await,
            _ => self.sign_in_mcp_server(m).await,
        };
        let st = self.state.locked();
        match answer {
            Ok(thread) => {
                self.announce_chat(&st, &thread);
                self.reply(&st, cid, ok(&rid));
            }
            Err((code, why)) => self.reply(&st, cid, coded_error(&rid, code, &why)),
        }
    }

    /// The thread [m] names, its workspace as given and as found.
    async fn notice_target(&self, m: &Map<String, Value>) -> Result<(String, PathBuf, ChatTarget), (&'static str, String)> {
        let target = self.chat_target(m).await?;
        let root = PathBuf::from(&self.config.data_root);
        let given = m.get("workspaceDir").and_then(Value::as_str).unwrap_or_default().to_string();
        let workspace = threads::known_workspace(&root, &given).map_err(|e| (ERROR_UNKNOWN_WORKSPACE, e))?;
        Ok((given, workspace, target))
    }

    /// The chat's newest limit, read again so it is the fold's latest.
    async fn newest_limit(self: &Arc<Self>, given: &str, target: &ChatTarget) -> Option<(UsageLimitInfo, i64)> {
        let (eng, given, t) = (self.clone(), given.to_string(), target.clone());
        let mut ask = Map::new();
        ask.insert("limit".into(), json!(1));
        let _ = tokio::task::spawn_blocking(move || eng.thread_chat_json(&given, &t, &ChatAsk::of(&ask))).await;
        LIMITS.locked().as_ref()?.get(&key_of(target)).cloned()
    }

    /// `resumeWhenReady`, `continueNow` (now) and `cancelResume` (cancel).
    /// A thread moved to another account since the limit carries on at
    /// once, and its card reads switched.
    async fn resume_at_usage_reset(self: &Arc<Self>, m: &Map<String, Value>) -> Result<String, (&'static str, String)> {
        let (given, workspace, target) = self.notice_target(m).await?;
        let key = key_of(&target);
        let flag = |k: &str| m.get(k).and_then(Value::as_bool).unwrap_or(false);
        let (info, at) = self
            .newest_limit(&given, &target)
            .await
            .filter(|(info, _)| info.status == crate::chat::event::UsageLimitStatus::Reached)
            .ok_or_else(|| (ERROR_BAD_REQUEST, "the chat holds no reached usage limit".to_string()))?;
        let thread = target.thread_id.clone();
        let pane = crate::questions::pane_dir(&target);
        if notices::read_settled(&pane).is_some_and(|s| s.limit_at == at) {
            return Err((ERROR_BAD_REQUEST, "that usage limit was already carried on from".into()));
        }
        if flag("cancel") {
            stop_waiting(&key);
            return Ok(thread);
        }
        let moved = crate::harness_account_hub::chat_limit_cleared_at(&thread).is_some_and(|c| c > at);
        let later = notices::resume_at(&info, now_ms()).filter(|_| !flag("now") && !moved);
        let Some(resume_at) = later else {
            let phase = if moved { Phase::Switched } else { Phase::Resumed };
            return self.carry_on(&given, &workspace, &target, at, phase).await.map(|()| thread).map_err(|why| (ERROR_CHAT_UNAVAILABLE, why));
        };
        let generation = WAIT_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        WAITS.locked().get_or_insert_with(HashMap::new).insert(key.clone(), Wait { limit_at: at, resume_at, generation });
        let eng = self.clone();
        tokio::spawn(async move {
            let wait = (resume_at - now_ms()).max(0) as u64;
            tokio::time::sleep(Duration::from_millis(wait)).await;
            if waiting(&key).is_none_or(|w| w.generation != generation) {
                return;
            }
            if let Err(why) = eng.carry_on(&given, &workspace, &target, at, Phase::Resumed).await {
                log(format!("thread {} did not carry on after its usage limit reset: {why}", target.thread_id));
            }
            let st = eng.state.locked();
            eng.announce_chat(&st, &target.thread_id);
        });
        Ok(thread)
    }

    /// `continueNow`: the turn the limit stopped goes again with
    /// [notices::CONTINUE_LINE], and the card settles as [phase]. Refused
    /// while the agent is on a turn; the card is open again then.
    async fn carry_on(self: &Arc<Self>, given: &str, workspace: &Path, target: &ChatTarget, limit_at: i64, phase: Phase) -> Result<(), String> {
        let key = key_of(target);
        stop_waiting(&key);
        let line = notices::CONTINUE_LINE;
        let sent = if crate::providers::per_turn(&target.provider) {
            if self.live_chat(target).is_some() {
                return Err("the agent is still on a turn".into());
            }
            let record = threads::relay_turn_line(&target.provider, line, &threads::dart_utc_now());
            self.grok_turn(given, workspace, target, &record, line).await
        } else {
            let sid = match self.live_chat(target) {
                Some(sid) => sid,
                None => {
                    let sid = self.start_chat(workspace, target).await?;
                    self.serve_pane(given, workspace, target, &sid);
                    sid
                }
            };
            if self.turn_open(&sid) {
                return Err("the agent is still on a turn".into());
            }
            self.relay_turn(workspace, target, &sid, line).await
        };
        sent?;
        notices::write_settled(&crate::questions::pane_dir(target), Settled { limit_at, phase })
    }

    /// A notice's Sign in: answered once it has started; its progress is
    /// on the notice's row.
    async fn sign_in_mcp_server(self: &Arc<Self>, m: &Map<String, Value>) -> Result<String, (&'static str, String)> {
        let (_, workspace, target) = self.notice_target(m).await?;
        let server = m.get("server").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
        if server.is_empty() {
            return Err((ERROR_BAD_REQUEST, "which server to sign in to?".into()));
        }
        let key = key_of(&target);
        let generation = SIGN_IN_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
        // Starting a sign-in abandons the one running, so clicking again always works.
        let previous = IN_FLIGHT.locked().replace((key.clone(), server.clone(), generation, -1));
        if let Some((k, s, _, pid)) = previous {
            if pid > 0 {
                process::kill_tree(pid, true);
            }
            if (k.as_str(), s.as_str()) != (key.as_str(), server.as_str()) {
                set_sign_in(&k, &s, SignIn { phase: "failed", message: Some(said::SUPERSEDED.into()) });
            }
        }
        set_sign_in(&key, &server, SignIn { phase: "opening", message: None });
        let eng = self.clone();
        tokio::spawn(async move {
            let ended = eng.run_sign_in(&workspace, &target, &server, generation).await;
            let current = IN_FLIGHT.locked().as_ref().is_some_and(|f| f.2 == generation);
            if !current {
                return;
            }
            *IN_FLIGHT.locked() = None;
            let connected = ended.phase == "connected";
            set_sign_in(&key, &server, ended);
            {
                let st = eng.state.locked();
                eng.announce_chat(&st, &target.thread_id);
            }
            if connected {
                eng.reload_when_idle(&target).await;
            }
        });
        Ok(m.get("threadId").and_then(Value::as_str).unwrap_or_default().to_string())
    }

    /// An MCP sign-in for a chat the engine runs: how the sign-in ended.
    async fn run_sign_in(self: &Arc<Self>, workspace: &Path, target: &ChatTarget, server: &str, generation: u64) -> SignIn {
        let label = notices::server_label(server);
        let failed = |message: String| SignIn { phase: "failed", message: Some(message) };
        let unavailable = |message: String| SignIn { phase: "unavailable", message: Some(message) };
        let data_root = PathBuf::from(&self.config.data_root);
        let provider = target.provider.clone();
        if !matches!(provider.as_str(), "claude" | "codex") {
            return unavailable(said::cannot_sign_in_here(&label));
        }
        let Some(executable) = crate::providers::get(&provider).and_then(|p| p.resolve()) else {
            return failed(said::could_not_start(&label));
        };
        let executable = executable.to_string_lossy().into_owned();
        let account = crate::harness_account_hub::launch_account(&data_root, &provider, workspace, &target.thread_id, None);
        let env: HashMap<String, String> = account.env.into_iter().collect();
        let cwd = target.thread_dir.to_string_lossy().into_owned();
        let (dr, t, s) = (data_root.clone(), target.clone(), server.to_string());
        let entry = tokio::task::spawn_blocking(move || managed_entry(&dr, &t, &s)).await.ok().flatten();
        let mut name = server.to_string();
        if let Some(entry) = entry {
            let url = entry.config.get("url").and_then(Value::as_str).filter(|u| !u.is_empty()).map(str::to_string);
            let Some(url) = url else {
                return unavailable(said::no_web_address(&label));
            };
            if provider != "claude" {
                return unavailable(said::cannot_sign_in_here(&label));
            }
            match self.into_claude_config(&executable, &env, &cwd, &entry, &url).await {
                Some(found) => name = found,
                None => return failed(said::could_not_add_to_claude(&label)),
            }
        } else if !notices::cli_can_sign_in(&provider, server) {
            return unavailable(said::cannot_sign_in_here(&label));
        }
        self.cli_login(&executable, &name, &env, &cwd, target, server, generation).await
    }

    /// The name Claude Code's own config has [entry]
    /// under, found by its address, or added at user scope as its id.
    async fn into_claude_config(
        &self,
        executable: &str,
        env: &HashMap<String, String>,
        cwd: &str,
        entry: &crate::mcp_servers::Own,
        url: &str,
    ) -> Option<String> {
        let listed = run_cli(executable, &["mcp", "list"], env, cwd, Duration::from_secs(60)).await.map(|(_, out)| out).unwrap_or_default();
        let known = notices::parse_claude_mcp_list(&listed);
        if let Some((name, _)) = known.iter().find(|(_, u)| notices::same_url(u, url)) {
            return Some(name.clone());
        }
        let taken = known.iter().any(|(n, _)| *n == entry.id);
        let name = if taken { format!("{}-commandslate", entry.id) } else { entry.id.clone() };
        let transport = if entry.config.get("type").and_then(Value::as_str) == Some("sse") { "sse" } else { "http" };
        let mut args: Vec<String> = ["mcp", "add", "--scope", "user", "--transport", transport].map(String::from).into();
        // Plain headers only: a credential never rides an entry.
        for (k, v) in entry.config.get("headers").and_then(Value::as_object).into_iter().flatten() {
            if let Some(v) = v.as_str() {
                args.extend(["-H".to_string(), format!("{k}: {v}")]);
            }
        }
        args.extend([name.clone(), url.to_string()]);
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let added = run_cli(executable, &refs, env, cwd, Duration::from_secs(60)).await;
        added.filter(|(code, _)| *code == 0).map(|_| name)
    }

    /// `<cli> mcp login <name>` in a hidden terminal;
    /// its output is never shown, since the address it prints carries the
    /// sign-in's state.
    #[allow(clippy::too_many_arguments)]
    async fn cli_login(
        &self,
        executable: &str,
        name: &str,
        env: &HashMap<String, String>,
        cwd: &str,
        target: &ChatTarget,
        server: &str,
        generation: u64,
    ) -> SignIn {
        let label = notices::server_label(server);
        let line = notices::login_command_line(executable, name);
        let spec = PtySpec { command_line: &line, cwd, cols: 200, rows: 30, base_env: None, extra_env: env };
        let mut started = match process::start_pty(spec) {
            Ok(started) => started,
            Err(_) => return SignIn { phase: "failed", message: Some(said::could_not_start(&label)) },
        };
        let pid = started.started.pid;
        if let Some(f) = IN_FLIGHT.locked().as_mut().filter(|f| f.2 == generation) {
            f.3 = pid;
        }
        set_sign_in(&key_of(target), server, SignIn { phase: "waiting", message: Some(said::finish_in_browser(&label)) });
        {
            let st = self.state.locked();
            self.announce_chat(&st, &target.thread_id);
        }
        // Bounded: only the last few KB matter, and only for the success line.
        let mut tail = String::new();
        let mut code = None;
        let deadline = tokio::time::Instant::now() + SIGN_IN_TIMEOUT;
        loop {
            match tokio::time::timeout_at(deadline, started.started.events.recv()).await {
                Err(_) => break,
                Ok(None) => break,
                Ok(Some(ChildEvent::Output(_, bytes))) => {
                    tail.push_str(&String::from_utf8_lossy(&bytes));
                    if tail.len() > 8192 {
                        let cut = tail.len() - 8192;
                        let cut = (cut..tail.len()).find(|i| tail.is_char_boundary(*i)).unwrap_or(tail.len());
                        tail.drain(..cut);
                    }
                }
                // Parked by an engine upgrade: no more output, as at an end of stream.
                Ok(Some(ChildEvent::Eof(_) | ChildEvent::Parked(_))) => {}
                Ok(Some(ChildEvent::Exit(c))) => {
                    code = Some(c);
                    break;
                }
            }
        }
        drop(started.master);
        let Some(code) = code else {
            process::kill_tree(pid, true);
            return SignIn { phase: "failed", message: Some(said::TIMED_OUT.into()) };
        };
        if IN_FLIGHT.locked().as_ref().is_none_or(|f| f.2 != generation) {
            return SignIn { phase: "failed", message: Some(said::SUPERSEDED.into()) };
        }
        if notices::login_succeeded(code, &tail) {
            SignIn { phase: "connected", message: None }
        } else {
            SignIn { phase: "failed", message: Some(said::did_not_finish(&label)) }
        }
    }

    /// The chat ends once it is idle, so its next turn starts it with the
    /// server signed in.
    async fn reload_when_idle(self: &Arc<Self>, target: &ChatTarget) {
        self.grok_wired.locked().remove(&target.session_key());
        let Some(sid) = self.live_chat(target).filter(|_| target.takes_stdin_turns()) else { return };
        while self.turn_open(&sid) {
            tokio::time::sleep(PANE_POLL).await;
        }
        if self.live_chat(target).as_deref() == Some(sid.as_str()) {
            self.terminate(&sid).await;
            let st = self.state.locked();
            self.announce_chat(&st, &target.thread_id);
        }
    }
}

/// Runs `<executable> <args>` to its end within [limit]: its exit code and output.
async fn run_cli(executable: &str, args: &[&str], env: &HashMap<String, String>, cwd: &str, limit: Duration) -> Option<(i32, String)> {
    use std::process::{Command, Stdio};
    let child = Command::new(executable)
        .args(args)
        .envs(env)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let pid = child.id() as i64;
    let waited = tokio::task::spawn_blocking(move || child.wait_with_output());
    match tokio::time::timeout(limit, waited).await {
        Ok(Ok(Ok(out))) => Some((out.status.code().unwrap_or(-1), String::from_utf8_lossy(&out.stdout).into_owned())),
        Ok(_) => None,
        Err(_) => {
            process::kill_tree(pid, true);
            None
        }
    }
}
