// The usage-limit card and the session notices, as a desk chat folds them. The read's half, and the requests, are `server/chat_notices.rs`.
//
// The desk fold (`team::DeskFold`) hands every tapped event to
// [Notices::event], which keeps the CLI's session-start roster (Claude's
// `system/init` `mcp_servers`). What the notices say of it is worked out
// here, pure, so it is tested without an engine: [workspace_tools],
// [mcp_auth], and the limit card's state ([LimitCard], [limit_wire]).

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use crate::chat::event::{McpServerReport, UsageLimitInfo, UsageLimitStatus};
use crate::chat::ChatEvent;
use crate::link_chat::{Kind, Message};

/// The turn a limit
/// stopped goes again with this line, the conversation intact.
pub const CONTINUE_LINE: &str = "[board] The usage limit that stopped your last turn no longer applies \
(it reset, or this thread moved to another account). Carry on from exactly where you stopped.";

/// `resumeWhenReady` waits this long past the reset, so the account is
/// surely back when the turn goes.
pub const RESUME_GRACE_MS: i64 = 20_000;

/// The roster a session started with.
#[derive(Clone, Debug, PartialEq)]
pub struct Roster {
    pub session: String,
    pub servers: Vec<McpServerReport>,
    /// When the session first reported it (epoch ms): where its notices stand.
    pub at: i64,
}

/// What a chat's events said about its session: the CLI's session-start
/// roster (CommandSlateMCP's tools, MCP servers that need signing in).
#[derive(Clone, Debug, Default)]
pub struct Notices {
    session: Option<String>,
    roster: Option<Roster>,
}

impl Notices {
    /// One event the chat's parser tapped, at [at] (epoch ms), from item [item_id].
    pub fn event(&mut self, event: &ChatEvent, _item_id: &str, at: i64) {
        match event {
            ChatEvent::SessionStarted { session_id, mcp_servers, .. } => {
                self.session = Some(session_id.clone());
                if let Some(servers) = mcp_servers {
                    self.reported(session_id.clone(), servers, at);
                }
            }
            // A roster that comes after the session started.
            ChatEvent::McpServersReported(servers) => {
                let session = self.session.clone().unwrap_or_default();
                self.reported(session, servers, at);
            }
            _ => {}
        }
    }

    /// The newest roster stands where its session first reported one; a
    /// later report in the same session (Claude says it every turn) only
    /// brings its statuses up to date.
    fn reported(&mut self, session: String, servers: &[McpServerReport], at: i64) {
        match &mut self.roster {
            Some(r) if r.session == session => r.servers = servers.to_vec(),
            _ => self.roster = Some(Roster { session, servers: servers.to_vec(), at }),
        }
    }

    /// The newest session's roster, when the CLI reported one (Claude only).
    pub fn roster(&self) -> Option<&Roster> {
        self.roster.as_ref()
    }
}

/// `McpServerReport.isConnected`: no status reads as connected.
pub fn is_connected(server: &McpServerReport) -> bool {
    server.status.as_deref().map(str::trim).is_none_or(|s| s.is_empty() || s.eq_ignore_ascii_case("connected"))
}

/// `WorkspaceToolsState`, as the roster says it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ToolsState {
    Available,
    /// Registered but not connected, with the CLI's word for it.
    Failed(Option<String>),
    /// The roster does not have it.
    Absent,
}

/// The state of the workspace's tools in a reported roster.
pub fn workspace_tools(servers: &[McpServerReport]) -> ToolsState {
    match servers.iter().find(|s| s.name == crate::chat_mcp::SERVER_NAME) {
        Some(s) if is_connected(s) => ToolsState::Available,
        Some(s) => ToolsState::Failed(s.status.clone()),
        None => ToolsState::Absent,
    }
}

/// How this chat's relay was wired.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Diagnosis {
    /// `bundledExe` or `notFound`.
    pub source: &'static str,
    pub command: Option<String>,
    pub config_path: Option<String>,
}

/// The workspaceTools notice for [state], or None when the tools are there.
pub fn workspace_tools_notice(state: &ToolsState, diagnosis: &Diagnosis, message_id: Option<&str>) -> Option<Value> {
    let (word, status) = match state {
        ToolsState::Available => return None,
        ToolsState::Failed(status) => ("failed", status.as_deref()),
        ToolsState::Absent => ("absent", None),
    };
    let mut out = Map::new();
    out.insert("id".into(), json!("workspace-tools"));
    out.insert("kind".into(), json!("workspaceTools"));
    out.insert("state".into(), json!(word));
    out.insert("source".into(), json!(if diagnosis.source.is_empty() { "notFound" } else { diagnosis.source }));
    if let Some(status) = status.filter(|s| !s.is_empty()) {
        out.insert("reportedStatus".into(), json!(status));
    }
    if let Some(command) = &diagnosis.command {
        out.insert("command".into(), json!(command));
    }
    if let Some(path) = &diagnosis.config_path {
        out.insert("configPath".into(), json!(path));
    }
    if let Some(id) = message_id {
        out.insert("messageId".into(), json!(id));
    }
    Some(Value::Object(out))
}

/// `mcpServerLabel`: `plugin:sentry:sentry` reads as "Sentry".
pub fn server_label(name: &str) -> String {
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() == 3 && parts[0] == "plugin" && !parts[2].is_empty() {
        let mut chars = parts[2].chars();
        let first = chars.next().map(|c| c.to_uppercase().collect::<String>()).unwrap_or_default();
        return first + chars.as_str();
    }
    name.to_string()
}

/// `plugin:cloudflare:cloudflare` is `cloudflare`.
pub fn workspace_id_for_server(name: &str) -> String {
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() == 3 && parts[0] == "plugin" && !parts[2].is_empty() {
        return parts[2].to_lowercase();
    }
    name.to_string()
}

/// Whether [provider]'s CLI signs [name] in itself
/// (`claude mcp login`, `codex mcp login`). Not a claude.ai connector.
pub fn cli_can_sign_in(provider: &str, name: &str) -> bool {
    match provider {
        "claude" => !name.starts_with("claude.ai "),
        "codex" => true,
        _ => false,
    }
}

/// One server row of an mcpSignIn notice.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AuthRow {
    pub name: String,
    pub needs_auth: bool,
    /// CommandSlate configures it, or the chat's CLI signs it in.
    pub managed: bool,
}

impl AuthRow {
    /// `McpServerAuthReport.canSignIn`.
    pub fn can_sign_in(&self) -> bool {
        self.needs_auth && self.managed
    }
}

/// The roster's servers
/// not working that the notice can act on, sign-in rows first; empty when
/// there is nothing to say. [managed] are the ids CommandSlate wires.
pub fn mcp_auth(servers: &[McpServerReport], managed: &HashSet<String>, provider: &str) -> Vec<AuthRow> {
    let mut needs_auth = Vec::new();
    let mut failed = Vec::new();
    for server in servers {
        let name = server.name.as_str();
        if name == crate::chat_mcp::SERVER_NAME || is_connected(server) {
            continue;
        }
        // A plugin's server the workspace has taken over: the board's own row matters.
        if name.starts_with("plugin:") && managed.contains(&workspace_id_for_server(name)) {
            continue;
        }
        let status = server.status.as_deref().unwrap_or_default().to_lowercase();
        // Still connecting in the background: not a fault.
        if status == "pending" {
            continue;
        }
        let auth = status.contains("auth");
        let ours = managed.contains(name);
        let actionable = ours || (auth && cli_can_sign_in(provider, name));
        if !actionable {
            continue;
        }
        let row = AuthRow { name: name.to_string(), needs_auth: auth, managed: ours || cli_can_sign_in(provider, name) };
        if auth {
            needs_auth.push(row);
        } else {
            failed.push(row);
        }
    }
    needs_auth.extend(failed);
    needs_auth
}

/// `McpSignInState` as the wire carries it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SignIn {
    /// asking, opening, waiting, connected, failed or unavailable.
    pub phase: &'static str,
    pub message: Option<String>,
}

impl SignIn {
    pub fn busy(&self) -> bool {
        matches!(self.phase, "asking" | "opening" | "waiting")
    }

    pub fn wire(&self) -> Value {
        let mut out = json!({"phase": self.phase});
        if let Some(m) = &self.message {
            out["message"] = json!(m);
        }
        out
    }
}

/// The mcpSignIn notice for [rows], each with the sign-in [state_of] says.
pub fn mcp_notice(rows: &[AuthRow], state_of: impl Fn(&str) -> Option<SignIn>, message_id: Option<&str>) -> Option<Value> {
    if rows.is_empty() {
        return None;
    }
    let servers: Vec<Value> = rows
        .iter()
        .map(|r| {
            let mut row = json!({
                "name": r.name,
                "label": server_label(&r.name),
                "needsAuth": r.needs_auth,
                "managed": r.managed,
                "canSignIn": r.can_sign_in(),
            });
            if let Some(s) = state_of(&r.name) {
                row["signIn"] = s.wire();
            }
            row
        })
        .collect();
    let mut out = json!({"id": "mcp-sign-in", "kind": "mcpSignIn", "servers": servers});
    if let Some(id) = message_id {
        out["messageId"] = json!(id);
    }
    Some(out)
}

/// The message a notice made at [at] stands after: the last one folded by then.
pub fn message_before(messages: &[Message], at: i64) -> Option<&str> {
    messages.iter().rev().find(|m| m.at <= at).map(|m| m.id.as_str())
}

// ---------------------------------------------------------------- the limit card

/// `UsageLimitCardPhase`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Open,
    Waiting,
    Resumed,
    Switched,
}

impl Phase {
    pub fn name(self) -> &'static str {
        match self {
            Phase::Open => "open",
            Phase::Waiting => "waiting",
            Phase::Resumed => "resumed",
            Phase::Switched => "switched",
        }
    }

    fn of(word: &str) -> Option<Phase> {
        Some(match word {
            "open" => Phase::Open,
            "waiting" => Phase::Waiting,
            "resumed" => Phase::Resumed,
            "switched" => Phase::Switched,
            _ => return None,
        })
    }
}

/// A card that settled: the limit it was for (the fold's `at` for it) and
/// how it ended. Kept in the thread's pane dir, so the quiet line stays.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Settled {
    pub limit_at: i64,
    pub phase: Phase,
}

const SETTLED_FILE: &str = "usage-limit-card.json";

pub fn read_settled(pane: &Path) -> Option<Settled> {
    let v: Value = serde_json::from_str(&fs::read_to_string(pane.join(SETTLED_FILE)).ok()?).ok()?;
    let phase = Phase::of(v.get("phase")?.as_str()?).filter(|p| matches!(p, Phase::Resumed | Phase::Switched))?;
    Some(Settled { limit_at: v.get("limitAt")?.as_i64()?, phase })
}

pub fn write_settled(pane: &Path, settled: Settled) -> Result<(), String> {
    fs::create_dir_all(pane).map_err(|e| e.to_string())?;
    let body = json!({"limitAt": settled.limit_at, "phase": settled.phase.name()});
    crate::workspaces::write_file(&pane.join(SETTLED_FILE), &body.to_string()).map_err(|(_, why)| why)
}

/// What the card for the chat's newest limit reads from.
pub struct LimitView<'a> {
    pub info: &'a UsageLimitInfo,
    /// When the fold took the limit (epoch ms): the card's identity.
    pub at: i64,
    /// When a move to another account last cleared the thread's limit.
    pub cleared: Option<i64>,
    pub now: i64,
    pub settled: Option<Settled>,
    /// The waiting turn's time, while a wait for this limit runs.
    pub waiting: Option<i64>,
    /// The operator said something after the limit.
    pub user_after: bool,
    pub message_id: Option<&'a str>,
}

/// The card's `usageLimit`, or None when there is no card to show: a
/// reached limit's card is open until it settles; it stays open past the
/// reset (Resume carries on at once) until the operator writes again, and
/// goes when the thread moved account without the turn carrying on. A
/// settled card is the one quiet line, for good.
pub fn limit_wire(v: &LimitView) -> Option<Value> {
    if v.info.status != UsageLimitStatus::Reached {
        return None;
    }
    let phase = match (v.settled.filter(|s| s.limit_at == v.at), v.waiting) {
        (Some(s), _) => s.phase,
        (None, Some(_)) => Phase::Waiting,
        (None, None) => {
            if v.cleared.is_some_and(|c| c > v.at) {
                return None;
            }
            let in_force = v.info.resets_at.is_none_or(|r| r > v.now);
            if !in_force && v.user_after {
                return None;
            }
            Phase::Open
        }
    };
    let mut out = crate::harness_account_hub::limit_json(v.info);
    out["phase"] = json!(phase.name());
    if let Some(w) = &v.info.window {
        out["window"] = json!(w);
    }
    if let Some(m) = &v.info.message {
        out["message"] = json!(m);
    }
    if let Some(id) = v.message_id {
        out["messageId"] = json!(id);
    }
    if let (Phase::Waiting, Some(at)) = (phase, v.waiting) {
        out["resumeAt"] = json!(at);
    }
    Some(out)
}

/// Whether the operator wrote after [at].
pub fn user_after(messages: &[Message], at: i64) -> bool {
    messages.iter().rev().take_while(|m| m.at > at).any(|m| m.kind == Kind::User)
}

/// `resumeWhenReady`'s time: the reset and its grace, or None to go now.
pub fn resume_at(info: &UsageLimitInfo, now: i64) -> Option<i64> {
    info.resets_at.filter(|r| *r > now).map(|r| r + RESUME_GRACE_MS)
}

// ---------------------------------------------------------------- the CLI's own sign-in

/// `<executable> mcp login <server>` for a shell, run in a hidden terminal
/// (with no TTY the CLI gives up). The chat's variables go in the child's environment.
pub fn login_command_line(executable: &str, server: &str) -> String {
    use crate::cli_host::quote;
    if cfg!(windows) {
        let q = |s: &str| format!("\"{}\"", s.replace('"', ""));
        return format!("{} mcp login {}", q(executable), q(server));
    }
    format!("exec {} mcp login {}", quote(executable), quote(server))
}

/// Whether a login that exited with [code] after printing [tail] signed in.
pub fn login_succeeded(code: i64, tail: &str) -> bool {
    code == 0 || tail.contains("Authenticated with") || tail.contains("Successfully logged in")
}

/// The web servers in `claude mcp list` output
/// (`name: url (HTTP) - status`); claude.ai connectors are left out. The
/// name runs up to the last `: http`, so `plugin:figma:figma` keeps its colons.
pub fn parse_claude_mcp_list(output: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for line in output.lines().map(str::trim) {
        let Some(dash) = line.find(" - ") else { continue };
        let head = &line[..dash];
        let at = head.rfind(": https://").or_else(|| head.rfind(": http://"));
        let Some(at) = at else { continue };
        let name = &head[..at];
        let url = head[at + 2..].split_whitespace().next().unwrap_or_default();
        if name.is_empty() || name.starts_with("claude.ai ") {
            continue;
        }
        out.push((name.to_string(), url.to_string()));
    }
    out
}

/// A trailing slash does not make another server.
pub fn same_url(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/') == b.trim().trim_end_matches('/')
}

/// The sentences a sign-in ends with (`app_en.arb`).
pub mod said {
    pub fn finish_in_browser(label: &str) -> String {
        format!("Finish signing in to {label} in your browser.")
    }
    pub const TIMED_OUT: &str = "Timed out waiting for your browser. Try again.";
    pub const SUPERSEDED: &str = "Stopped because another sign-in started. Try again.";
    pub fn did_not_finish(label: &str) -> String {
        format!("The sign-in to {label} did not finish. Try again.")
    }
    pub fn could_not_start(label: &str) -> String {
        format!("Could not start the sign-in for {label}.")
    }
    pub fn no_web_address(name: &str) -> String {
        format!("{name} has no web address to sign in to.")
    }
    pub fn could_not_add_to_claude(name: &str) -> String {
        format!("CommandSlate could not add {name} to Claude Code to sign it in.")
    }
    pub fn cannot_sign_in_here(server: &str) -> String {
        format!("{server} cannot be signed in from here.")
    }
}

#[cfg(test)]
#[path = "chat_notices_tests.rs"]
mod tests;
