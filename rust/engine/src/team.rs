// The Team as the engine serves it (`team1`): the roster in a workspace's
// `team.json`, the marks the sidebar keeps in `team/presence.json`, each
// teammate's chat transcript in `chat/team-<id>-<provider>.ndjson`, and the
// pipe session its CLI runs in. The app writes all of these; the engine
// reads them and writes only a relay turn, so the phone and the app see one
// Team whether or not a window is open.
//
// Presence, as far as disk and a session can tell: a teammate with no live session is
// asleep, one mid-turn is working, one whose last reply proposed a thread
// or asked a question needs you, and one that replied since the
// operator last had its chat open has a new reply.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex, OnceLock};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::chat::event::{UsageLimitInfo, UsageLimitStatus};
use crate::chat::{dart_trim, line_parser, ChatEvent};
use crate::link_chat::{fit_text, line_id, record_id, scrub_chat_text, Item, Kind, Message, Projected, Projector, Root, PHONE_MESSAGE_PREFIX};
use crate::protocol::Line;
use crate::sub_agents::SubAgents;
use crate::threads::{ChatTarget, CHAT_PROVIDERS};
use crate::transcript::{Record, RecordKind};
use crate::workflow_runs::WorkflowRuns;

pub fn team_file(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join("team.json")
}

pub fn presence_file(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join("team").join("presence.json")
}

/// The id a teammate's transcript and session are
/// filed under.
pub fn chat_instance_id(teammate_id: &str) -> String {
    format!("team-{teammate_id}")
}

/// A teammate chat's `slatectl` channel, where its builder tools ask and
/// `server/teammate_cli.rs` answers: its pane directory, as
/// `questions::pane_dir` names it for the chat's target.
pub fn pane_dir(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    workspace_dir.join("panes").join(chat_instance_id(teammate_id))
}

// An outside agent's own chat with a teammate: the same teammate (record,
// brief, harness and model) under a scoped id, `<teammate>~<agent>`, so its
// transcript, session, scratch, proposals and tickets are its own and the
// operator's chat is never touched. The teammate's relay server is named
// the scoped id, which is how it knows whose chat it is in.

const SCOPE: char = '~';

/// Outside agent [agent]'s own chat with teammate [teammate_id].
pub fn scoped_id(teammate_id: &str, agent: &str) -> String {
    format!("{teammate_id}{SCOPE}{agent}")
}

/// The teammate [id] is a chat with, and the outside agent whose chat it
/// is, if it is one.
pub fn scope_of(id: &str) -> (&str, Option<&str>) {
    match id.split_once(SCOPE) {
        Some((mate, agent)) => (mate, Some(agent)),
        None => (id, None),
    }
}

/// Whether [agent] can name a scoped chat: a file name's characters only.
pub fn valid_agent_id(agent: &str) -> bool {
    !agent.is_empty() && agent.len() <= 64 && agent.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// [t] as outside agent [agent]'s own chat with it sees it.
pub fn scoped(t: &Teammate, agent: &str) -> Teammate {
    let mut s = t.clone();
    s.id = scoped_id(&t.id, agent);
    s
}

/// Chat [id] in [roster]: a teammate, or an outside agent's chat with one.
pub fn find_chat(roster: &[Teammate], id: &str) -> Option<Teammate> {
    let (mate, agent) = scope_of(id);
    let t = roster.iter().find(|t| t.id == mate)?;
    Some(agent.map_or_else(|| t.clone(), |a| scoped(t, a)))
}

/// The outside agents with a chat of their own with teammate [teammate_id],
/// by agent id, newest written first.
pub fn scoped_chats(workspace_dir: &Path, teammate_id: &str) -> Vec<String> {
    let prefix = format!("{}{SCOPE}", chat_instance_id(teammate_id));
    let Ok(dir) = std::fs::read_dir(workspace_dir.join("chat")) else { return Vec::new() };
    let mut found: Vec<(std::time::SystemTime, String)> = Vec::new();
    for entry in dir.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(rest) = name.strip_prefix(&prefix).and_then(|r| r.strip_suffix(".ndjson")) else { continue };
        let Some((agent, _provider)) = rest.rsplit_once('-') else { continue };
        if !valid_agent_id(agent) {
            continue;
        }
        let modified = entry.metadata().and_then(|m| m.modified()).unwrap_or(std::time::UNIX_EPOCH);
        match found.iter_mut().find(|(_, a)| a == agent) {
            Some(had) => had.0 = had.0.max(modified),
            None => found.push((modified, agent.to_string())),
        }
    }
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|(_, a)| a).collect()
}

/// The name an outside agent had when it last wrote to its chat with
/// [teammate_id], kept beside the chat.
pub fn scoped_name(workspace_dir: &Path, teammate_id: &str, agent: &str) -> Option<String> {
    let raw = std::fs::read_to_string(workspace_dir.join("team").join(scoped_id(teammate_id, agent)).join("agent.json")).ok()?;
    serde_json::from_str::<Value>(&raw).ok()?.get("name")?.as_str().map(String::from)
}

/// Keeps [name] as the outside agent's name beside its chat.
pub fn keep_scoped_name(workspace_dir: &Path, teammate_id: &str, agent: &str, name: &str) {
    let file = workspace_dir.join("team").join(scoped_id(teammate_id, agent)).join("agent.json");
    let _ = crate::workspaces::write_file(&file, &serde_json::json!({"name": name}).to_string());
}

/// The most messages a chat read carries.
pub const MAX_MESSAGES: usize = 60;

const LINE_MAX: usize = 120;

const ISSUE_FENCE: &str = "commandslate-issue";
const THREAD_FENCE: &str = "commandslate-thread";

/// The harnesses that became Claude Code.
const REMOVED_HARNESSES: [&str; 2] = ["gemini", "copilot"];

/// One record of `team.json`, with the fields the Team API shows.
#[derive(Clone, Debug)]
pub struct Teammate {
    pub id: String,
    pub name: String,
    pub role: Option<String>,
    pub hue: i64,
    pub face: Value,
    pub provider_id: String,
    /// Its record names an agent; one that names none reads as Claude Code.
    pub picked: bool,
    pub folders: Vec<String>,
    pub worktrees: Vec<String>,
    /// The threads it started, newest first.
    pub threads: Vec<Value>,
    /// Propose, auto or never.
    pub thread_start: String,
    /// Issues (the default) or threads: whether a plugin's hand-off may
    /// replace how it hands work on. `threads` takes none. `issues` takes the
    /// ones that reach how its threads start, and the role decides that
    /// (`plugin_published::HandOff::reaches`): a teammate that starts threads
    /// itself (`auto`) takes only an entry that opts it in, so with none it is
    /// briefed on threads even when set to `issues` - a builder that cannot
    /// start threads is broken (`teammate_chat::brief`).
    pub hand_off: String,
    /// The model and reasoning its record picks, None for the agent's own.
    pub model: Option<String>,
    pub effort: Option<String>,
    /// Whether it may edit, by its role or what it may do.
    pub edits: bool,
    /// A tool off its allow list goes through unasked (`access: full`).
    pub full_access: bool,
}

/// The list, or the `teammates` of a map. A missing
/// file is an empty team; a damaged one is an error the caller reports.
pub fn read_team(workspace_dir: &Path) -> Result<Vec<Teammate>, String> {
    Ok(team_records(workspace_dir)?.iter().filter_map(teammate_of).collect())
}

/// `team.json`'s records as written: the list, or the `teammates` of a map.
fn team_records(workspace_dir: &Path) -> Result<Vec<Value>, String> {
    let file = team_file(workspace_dir);
    if !file.exists() {
        return Ok(Vec::new());
    }
    let raw = std::fs::read_to_string(&file).map_err(|e| format!("team.json: {e}"))?;
    let decoded: Value = serde_json::from_str(&raw).map_err(|e| format!("team.json: {e}"))?;
    match decoded {
        Value::Array(l) => Ok(l),
        Value::Object(mut m) => match m.remove("teammates") {
            Some(Value::Array(l)) => Ok(l),
            _ => Err("team.json has no teammates".into()),
        },
        _ => Err("team.json is not a team".into()),
    }
}

/// A thread record for the reads a thread's checkouts answer, standing for
/// teammate [id]'s deck, in the order its Explorer lists them:
/// its scratch folder, then its own repos (in their worktrees where it edits
/// in one), then every other folder of the workspace, which it may read.
pub fn deck_record(data_root: &Path, workspace_dir: &Path, id: &str) -> Result<Value, String> {
    let raw = team_records(workspace_dir)?
        .into_iter()
        .find(|r| r.get("id").and_then(Value::as_str) == Some(id))
        .ok_or_else(|| format!("no teammate {id}"))?;
    let t = teammate_of(&raw).ok_or_else(|| format!("no teammate {id}"))?;
    let scratch = workspace_dir.join("team").join(&t.id).join("scratch");
    let mut folders: Vec<String> = Vec::new();
    if scratch.is_dir() {
        folders.push(scratch.to_string_lossy().into_owned());
    }
    let workspace = crate::workspaces::folders(data_root, workspace_dir);
    for f in t.folders.iter().chain(workspace.iter()) {
        if !folders.iter().any(|have| have.eq_ignore_ascii_case(f)) {
            folders.push(f.clone());
        }
    }
    let worktrees = raw.get("worktrees").cloned().unwrap_or_else(|| json!([]));
    Ok(json!({"folders": folders, "worktrees": worktrees}))
}

/// `Teammate.fromJson`'s acceptance: an id, a name and an intent.
fn teammate_of(raw: &Value) -> Option<Teammate> {
    let m = raw.as_object()?;
    let text = |k: &str| m.get(k).and_then(Value::as_str).map(str::to_string);
    let id = text("id").filter(|s| !s.is_empty())?;
    let name = text("name").filter(|s| !s.is_empty())?;
    m.get("intent").and_then(Value::as_str)?;
    let provider = text("providerId").unwrap_or_else(|| "claude".into());
    let provider_id = if REMOVED_HARNESSES.contains(&provider.as_str()) { "claude".into() } else { provider };
    let strings = |k: &str| -> Vec<String> {
        m.get(k).and_then(Value::as_array).map(|l| l.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
    };
    let worktrees = m
        .get("worktrees")
        .and_then(Value::as_array)
        .map(|l| l.iter().filter_map(|w| w.get("path").and_then(Value::as_str)).map(str::to_string).collect())
        .unwrap_or_default();
    Some(Teammate {
        id,
        name,
        role: text("role").filter(|s| !s.is_empty()),
        hue: m.get("hue").and_then(Value::as_i64).unwrap_or(0),
        face: m.get("face").cloned().unwrap_or(Value::Null),
        provider_id,
        picked: text("providerId").is_some_and(|p| !p.is_empty()),
        folders: strings("folders"),
        worktrees,
        threads: m.get("threads").and_then(Value::as_array).cloned().unwrap_or_default(),
        thread_start: text("threadStart").unwrap_or_else(|| "propose".into()),
        hand_off: text("handOff").unwrap_or_else(|| "issues".into()),
        model: text("model").filter(|s| !s.is_empty()),
        effort: text("effort").filter(|s| !s.is_empty()),
        edits: crate::teammate_chat::record_edits(m),
        full_access: text("access").as_deref() == Some("full"),
    })
}

/// Where [t]'s chat is: on the harness its record names, which the form
/// writes on every save, so a switch takes effect at once and a fresh
/// session starts there. A record naming no harness a teammate runs on
/// falls back to the transcript written last, as `resolve_chat` picks a
/// thread's, else Claude Code.
pub fn chat_target(workspace_dir: &Path, t: &Teammate) -> ChatTarget {
    let instance = chat_instance_id(&t.id);
    let target = |provider: &str| ChatTarget { thread_id: instance.clone(), thread_dir: workspace_dir.to_path_buf(), provider: provider.into() };
    if crate::teammate_chat::HARNESSES.contains(&t.provider_id.as_str()) {
        return target(&t.provider_id);
    }
    let provider = newest_transcripts(workspace_dir, t).pop().map_or("claude", |(_, p)| p);
    target(provider)
}

/// Whether [t] still waits for its agent: its record names none and it has
/// never talked, as the teammate a new workspace starts with. An older
/// record that names none has a transcript, and stays on that agent.
pub fn awaits_agent(workspace_dir: &Path, t: &Teammate) -> bool {
    !t.picked && newest_transcripts(workspace_dir, t).is_empty()
}

/// The one agent a teammate that waits for its agent is given without
/// asking: the only one of [installed]. With none or several, the operator picks.
pub fn only_agent<'a>(installed: &[&'a str]) -> Option<&'a str> {
    match installed {
        [only] => Some(only),
        _ => None,
    }
}

/// The providers [t]'s chat has a transcript on, oldest written first.
pub fn newest_transcripts(workspace_dir: &Path, t: &Teammate) -> Vec<(std::time::SystemTime, &'static str)> {
    let instance = chat_instance_id(&t.id);
    let mut found: Vec<(std::time::SystemTime, &'static str)> = CHAT_PROVIDERS
        .iter()
        .filter_map(|p| {
            let target = ChatTarget { thread_id: instance.clone(), thread_dir: workspace_dir.to_path_buf(), provider: (*p).into() };
            let modified = std::fs::metadata(target.transcript()).and_then(|m| m.modified()).ok()?;
            Some((modified, *p))
        })
        .collect();
    found.sort();
    found
}

/// The browse roots for a teammate: its worktrees, then its folders, so a
/// path inside one crosses as the repo's name.
pub fn roots(t: &Teammate) -> Vec<Root> {
    let mut out: Vec<Root> = Vec::new();
    for dir in t.worktrees.iter().chain(t.folders.iter()) {
        let name = crate::link_snapshot::folder_leaf(dir);
        if name.is_empty() || out.iter().any(|r| r.name.eq_ignore_ascii_case(&name)) {
            continue;
        }
        out.push(Root { dir: dir.clone(), name });
    }
    out
}

/// The presence saved for one teammate, in epoch ms.
#[derive(Clone, Debug, Default)]
pub struct Marks {
    pub seen_at: Option<i64>,
    pub reply_at: Option<i64>,
    pub reply_line: Option<String>,
}

impl Marks {
    /// Whether it is unread: it replied after the chat was last on screen.
    pub fn unread(&self) -> bool {
        match (self.reply_at, self.seen_at) {
            (Some(reply), Some(seen)) => reply > seen,
            (Some(_), None) => true,
            _ => false,
        }
    }
}

/// A bad or missing file marks nothing.
pub fn read_presence(workspace_dir: &Path) -> HashMap<String, Marks> {
    let mut out = HashMap::new();
    let Ok(raw) = std::fs::read_to_string(presence_file(workspace_dir)) else {
        return out;
    };
    let Ok(Value::Object(decoded)) = serde_json::from_str::<Value>(&raw) else {
        return out;
    };
    let Some(Value::Object(mates)) = decoded.get("teammates") else {
        return out;
    };
    for (id, v) in mates {
        let Some(v) = v.as_object() else { continue };
        let date = |k: &str| v.get(k).and_then(Value::as_str).and_then(crate::transcript::dart_parse_millis);
        out.insert(
            id.clone(),
            Marks {
                seen_at: date("seenAt"),
                reply_at: date("replyAt"),
                reply_line: v.get("replyLine").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
            },
        );
    }
    out
}

fn fence_re(name: &str) -> Regex {
    Regex::new(&format!("```{name}[^\\n]*\\n([\\s\\S]*?)```")).unwrap()
}

fn issue_fence() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| fence_re(ISSUE_FENCE))
}

fn thread_fence() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| fence_re(THREAD_FENCE))
}

fn json_field(m: &Map<String, Value>, key: &str) -> String {
    match m.get(key) {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => dart_trim(s).to_string(),
        Some(v) => dart_trim(&v.to_string()).to_string(),
    }
}

/// A reply as the chat shows it: every thread block taken out (and the
/// ticket blocks older teammates wrote, now the Issues plugin's to propose),
/// an unfinished one hidden from its opening fence on, and a last line that
/// could still grow into an opener hidden too.
pub fn shown_text(text: &str) -> String {
    let mut s = issue_fence().replace_all(text, "").into_owned();
    s = thread_fence().replace_all(&s, "").into_owned();
    let openers = [format!("```{ISSUE_FENCE}"), format!("```{THREAD_FENCE}")];
    for opener in &openers {
        if let Some(at) = s.find(opener.as_str()) {
            s.truncate(at);
        }
    }
    let line_start = s.rfind('\n').map_or(0, |at| at + 1);
    let last = s[line_start..].trim_start();
    if last.starts_with('`') && openers.iter().any(|o| o.starts_with(last)) {
        s.truncate(line_start);
    }
    s.trim_end().to_string()
}

/// Markdown marks stripped from one trimmed line.
fn strip_markdown(line: &str) -> String {
    static RULE: OnceLock<Regex> = OnceLock::new();
    static TABLE_RULE: OnceLock<Regex> = OnceLock::new();
    static HEADING: OnceLock<Regex> = OnceLock::new();
    static QUOTE: OnceLock<Regex> = OnceLock::new();
    static BULLET: OnceLock<Regex> = OnceLock::new();
    static IMAGE: OnceLock<Regex> = OnceLock::new();
    static LINK: OnceLock<Regex> = OnceLock::new();
    static CODE: OnceLock<Regex> = OnceLock::new();
    static STRONG: OnceLock<Regex> = OnceLock::new();
    static STRIKE: OnceLock<Regex> = OnceLock::new();
    let s = line.trim();
    if RULE.get_or_init(|| Regex::new(r"^([-*_]\s*){3,}$").unwrap()).is_match(s)
        || TABLE_RULE.get_or_init(|| Regex::new(r"^\|?[\s:-]+(\|[\s:-]+)+\|?$").unwrap()).is_match(s)
    {
        return String::new();
    }
    let mut s = HEADING.get_or_init(|| Regex::new(r"^#{1,6}\s+").unwrap()).replace(s, "").into_owned();
    s = QUOTE.get_or_init(|| Regex::new(r"^(>\s*)+").unwrap()).replace(&s, "").into_owned();
    s = BULLET.get_or_init(|| Regex::new(r"^([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?").unwrap()).replace(&s, "").into_owned();
    s = IMAGE.get_or_init(|| Regex::new(r"!\[([^\]]*)\]\([^)]*\)").unwrap()).replace_all(&s, "$1").into_owned();
    s = LINK.get_or_init(|| Regex::new(r"\[([^\]]+)\]\([^)]*\)").unwrap()).replace_all(&s, "$1").into_owned();
    s = CODE.get_or_init(|| Regex::new(r"`([^`]*)`").unwrap()).replace_all(&s, "$1").into_owned();
    s = STRONG.get_or_init(|| Regex::new(r"(\*\*|__)(.+?)(\*\*|__)").unwrap()).replace_all(&s, "$2").into_owned();
    s = STRIKE.get_or_init(|| Regex::new(r"~~(.+?)~~").unwrap()).replace_all(&s, "$1").into_owned();
    let s = s.trim();
    let s = if s.starts_with('|') && s.ends_with('|') && s.len() > 1 {
        s[1..s.len() - 1].split('|').map(str::trim).filter(|c| !c.is_empty()).collect::<Vec<_>>().join(" · ")
    } else {
        s.to_string()
    };
    s.trim().to_string()
}

/// The non-empty lines outside code fences, markdown off.
fn prose_lines(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut in_fence = false;
    for raw in text.split('\n') {
        let trimmed = raw.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let plain = strip_markdown(trimmed);
        if !plain.is_empty() {
            out.push(plain);
        }
    }
    out
}

pub fn plain_first_line(text: &str) -> String {
    let Some(line) = prose_lines(text).into_iter().next() else {
        return String::new();
    };
    let chars: Vec<char> = line.chars().collect();
    if chars.len() <= LINE_MAX {
        return line;
    }
    let cut: String = chars[..LINE_MAX - 1].iter().collect();
    format!("{}…", cut.trim_end())
}

/// The last line of prose ends in a question mark.
pub fn asks_a_question(reply: &str) -> bool {
    let lines = prose_lines(reply);
    let Some(last) = lines.last() else {
        return false;
    };
    let last = last.trim_end_matches(|c: char| c.is_whitespace() || matches!(c, '*' | '_' | ')' | '"' | '”' | '’'));
    last.ends_with('?') || last.ends_with('？')
}

/// A teammate's chat, projected as the phone's thread chat is.
#[derive(Debug, Default)]
pub struct ChatView {
    /// The last [MAX_MESSAGES], oldest first, replies with their blocks
    /// taken out.
    pub messages: Vec<Message>,
    /// The last turn has not ended.
    pub working: bool,
    /// The last reply's full text, blocks included.
    pub last_reply: String,
    /// The latest reply of a finished turn holding a well-formed thread
    /// block, in full.
    pub proposal_reply: String,
    /// The last message is the reply the running turn streams.
    pub streaming: bool,
    /// The last message was an error, after the last reply.
    pub errored: Option<String>,
}

impl ChatView {
    /// The thread the standing proposal is.
    pub fn thread(&self) -> Option<ThreadProposal> {
        thread_proposal(&self.proposal_reply)
    }

    pub fn thread_title(&self) -> Option<String> {
        self.thread().map(|t| t.title)
    }

    /// The standing proposal taken away: once it is settled (dismissed,
    /// filed or started) nothing reads it as waiting.
    pub fn forget_proposal(&mut self) {
        self.proposal_reply.clear();
    }

    /// While the streaming reply has opened a block: its kind and, once
    /// typed in full, its title. It stays after the block
    /// closes, until the reply stops streaming.
    pub fn drafting(&self) -> Option<(&'static str, Option<String>)> {
        static TITLE: OnceLock<Regex> = OnceLock::new();
        if !self.working || !self.streaming {
            return None;
        }
        let open = self.last_reply.find(&format!("```{THREAD_FENCE}"))?;
        let kind = "thread";
        let title = TITLE
            .get_or_init(|| Regex::new(r#""title"\s*:\s*"((?:[^"\\]|\\.)*)""#).unwrap())
            .captures(&self.last_reply[open..])
            .map(|c| dart_trim(&c[1]).to_string())
            .filter(|t| !t.is_empty());
        Some((kind, title))
    }
}

/// `ThreadProposal`: a thread the teammate proposed, for the operator to
/// start or amend.
#[derive(Clone, Debug, PartialEq)]
pub struct ThreadProposal {
    pub title: String,
    /// A repo folder name or path, resolved against the workspace.
    pub repo: String,
    pub branch: String,
    pub brief: String,
}

/// The last well-formed thread block in [text].
pub fn thread_proposal(text: &str) -> Option<ThreadProposal> {
    let mut found = None;
    for c in thread_fence().captures_iter(text) {
        let body = c.get(1).map_or("", |m| m.as_str());
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(dart_trim(body)) {
            let (title, brief) = (json_field(&m, "title"), json_field(&m, "brief"));
            if !title.is_empty() && !brief.is_empty() {
                found = Some(ThreadProposal { title, repo: json_field(&m, "repo"), branch: json_field(&m, "branch"), brief });
            }
        }
    }
    found
}

/// A thread proposal's id, from what it says.
pub fn thread_id(p: &ThreadProposal) -> String {
    record_id("t", 0, &format!("{}\n{}\n{}\n{}", p.title, p.repo, p.branch, p.brief))
}

/// `project_chat`'s live half: the session's id, so its lines already in
/// the transcript are not taken twice, and the lines it has buffered.
pub struct LiveLines<'a> {
    pub sid: &'a str,
    pub lines: &'a [Line],
}

/// [transcript] (the whole file) and the live session's lines through the
/// projector, as the link's feed would stream them. None for a provider the
/// projector has no parser for.
pub fn project_chat(provider: &str, transcript: &str, live: Option<LiveLines<'_>>, roots: Vec<Root>) -> Option<ChatView> {
    let chat = project(provider, transcript, live, roots.clone(), false, false)?;
    Some(chat_view(chat.messages, chat.working, &roots, true))
}

/// [project_chat] for a client on this machine (`readTeammateChat`), with
/// the chat's `Workflow` runs, their files not yet read, from the same
/// pass: a reply's messages and runs then come from one moment, so a run's
/// step is in the messages it is matched against. Its messages keep their
/// text in full, neither cut nor scrubbed as the phone's are.
pub fn project_chat_with_workflows(
    provider: &str,
    transcript: &str,
    live: Option<LiveLines<'_>>,
    roots: Vec<Root>,
) -> Option<(ChatView, WorkflowRuns)> {
    let chat = project(provider, transcript, live, roots.clone(), false, true)?;
    Some((chat_view(chat.messages, chat.working, &roots, false), chat.workflows))
}

/// [messages] as the phone may carry them: each user, relay and assistant
/// message's text through [fit_text], cut and scrubbed, and dropped when
/// nothing safe is left.
fn fit_messages(messages: Vec<Message>, roots: &[Root]) -> Vec<Message> {
    messages
        .into_iter()
        .filter_map(|mut m| match m.kind {
            Kind::User | Kind::Relay | Kind::Assistant => {
                m.text = fit_text(m.kind, &m.text, roots)?;
                Some(m)
            }
            _ => Some(m),
        })
        .collect()
}

/// [messages], their text in full, as a teammate's chat: proposals are read
/// from each whole reply, scrubbed as the phone's card is so both sides name
/// it by the same id; with [fit], what is shown is cut and scrubbed for the
/// phone once the blocks are out.
fn chat_view(messages: Vec<Message>, working: bool, roots: &[Root], fit: bool) -> ChatView {
    let refs: Vec<&Message> = messages.iter().collect();
    chat_view_of(&refs, working, roots, fit)
}

/// [chat_view] over messages it borrows, as a kept fold holds them: only the
/// last [MAX_MESSAGES] shown are copied, so a long chat costs what it shows.
fn chat_view_of(messages: &[&Message], working: bool, roots: &[Root], fit: bool) -> ChatView {
    let mut view = ChatView { working, ..ChatView::default() };
    for m in messages.iter().rev() {
        match m.kind {
            Kind::Assistant => {
                view.last_reply = m.text.clone();
                break;
            }
            Kind::Error if view.errored.is_none() => view.errored = Some(m.text.clone()),
            _ => {}
        }
    }
    view.streaming = working && messages.last().is_some_and(|m| m.kind == Kind::Assistant);
    // A proposal stands until a later turn proposes another; a turn with none leaves it. The running turn's
    // replies count once it ends.
    let finished = if working { messages.iter().rposition(|m| m.kind == Kind::User).unwrap_or(0) } else { messages.len() };
    if let Some(reply) = messages[..finished]
        .iter()
        .rev()
        .filter(|m| m.kind == Kind::Assistant)
        .map(|m| scrub_chat_text(&m.text, roots))
        .find(|text| thread_proposal(text).is_some())
    {
        view.proposal_reply = reply;
    }
    // From the newest back, so only what is kept is copied.
    let mut shown: Vec<Message> = Vec::with_capacity(MAX_MESSAGES.min(messages.len()));
    for m in messages.iter().rev() {
        if shown.len() == MAX_MESSAGES {
            break;
        }
        let mut m = match m.kind {
            Kind::Assistant => {
                let text = shown_text(&m.text);
                if text.trim().is_empty() {
                    continue;
                }
                Message { text, ..(*m).clone() }
            }
            Kind::User | Kind::Tool | Kind::Error => (*m).clone(),
            _ => continue,
        };
        if fit && matches!(m.kind, Kind::User | Kind::Relay | Kind::Assistant) {
            match fit_text(m.kind, &m.text, roots) {
                Some(text) => m.text = text,
                None => continue,
            }
        }
        shown.push(m);
    }
    shown.reverse();
    view.messages = shown;
    view
}

/// The projected messages of a transcript that is no longer written, by its
/// path, kept while its size and time stand.
type Earlier = HashMap<PathBuf, (std::time::SystemTime, u64, Vec<Message>)>;
static EARLIER: LazyLock<Mutex<Earlier>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// [t]'s messages on the harnesses it ran on besides [current], each
/// transcript read by its own provider's parser, so a teammate that
/// switched harness keeps its history. Ids are prefixed with the provider,
/// so they never meet the current chat's.
pub fn earlier_messages(workspace_dir: &Path, t: &Teammate, current: &str, roots: &[Root]) -> Vec<Message> {
    let mut out = Vec::new();
    for (modified, provider) in newest_transcripts(workspace_dir, t) {
        if provider == current {
            continue;
        }
        let target = ChatTarget { thread_id: chat_instance_id(&t.id), thread_dir: workspace_dir.to_path_buf(), provider: provider.into() };
        let file = target.transcript();
        let size = std::fs::metadata(&file).map(|m| m.len()).unwrap_or(0);
        let hit = {
            let kept = EARLIER.lock().unwrap_or_else(|e| e.into_inner());
            kept.get(&file).filter(|(at, len, _)| *at == modified && *len == size).map(|(_, _, messages)| messages.clone())
        };
        if let Some(messages) = hit {
            out.extend(messages);
            continue;
        }
        let text = std::fs::read_to_string(&file).unwrap_or_default();
        let messages: Vec<Message> = project_chat_with_workflows(provider, &text, None, roots.to_vec())
            .map(|(view, _)| view.messages)
            .unwrap_or_default()
            .into_iter()
            .map(|mut m| {
                m.id = format!("{provider}:{}", m.id);
                m
            })
            .collect();
        out.extend(messages.iter().cloned());
        let mut kept = EARLIER.lock().unwrap_or_else(|e| e.into_inner());
        if kept.len() >= 32 {
            kept.clear();
        }
        kept.insert(file, (modified, size, messages));
    }
    out
}

/// [current]'s messages after the [earlier] ones that came before them,
/// in time order, the last [MAX_MESSAGES] of them.
pub fn with_earlier(earlier: Vec<Message>, current: Vec<Message>) -> Vec<Message> {
    if earlier.is_empty() {
        return current;
    }
    let mut all: Vec<Message> = earlier.into_iter().chain(current).collect();
    all.sort_by_key(|m| m.at);
    let from = all.len().saturating_sub(MAX_MESSAGES);
    all.split_off(from)
}

/// [project_chat] (with [fit], for the phone) or
/// [project_chat_with_workflows]'s view from a kept fold, [ChatCache] opened
/// with `full` false: the messages folded and the text still streaming.
pub fn cached_view(cache: &crate::chat_cache::ChatCache, working: bool, roots: &[Root], fit: bool) -> ChatView {
    let refs: Vec<&Message> = (0..cache.len()).filter_map(|i| cache.message(i)).collect();
    chat_view_of(&refs, working, roots, fit)
}

/// Every message [transcript] and the live session's lines make, oldest
/// first, and whether the last turn is still running. A thread's chat
/// (`readThreadChat`) is this as it stands; a teammate's is cut down from it.
/// With [full], the agent's thoughts are messages too and each tool step
/// carries its output: what a client on this machine may show, and the
/// phone's feed only sends when its relay allows.
pub fn project_messages(provider: &str, transcript: &str, live: Option<LiveLines<'_>>, roots: Vec<Root>, full: bool) -> Option<(Vec<Message>, bool)> {
    let chat = project(provider, transcript, live, roots.clone(), full, false)?;
    Some((fit_messages(chat.messages, &roots), chat.working))
}

/// A thread's chat for a client on this machine (`readThreadChat`): the
/// messages in full, their text neither cut nor scrubbed, with what the
/// phone's shape has no room for beside them.
pub struct DeskChat {
    pub messages: Vec<Message>,
    /// By message id: a step's tool and when its result came, an error's
    /// fatal, cancelled or limit flag, a compaction still running.
    pub extras: HashMap<String, Map<String, Value>>,
    pub working: bool,
    /// Each finished turn, oldest first: `endedAt`, the CLI's own `usage`
    /// map as it reported it, and `outputTokens` counted while it streamed.
    pub turns: Vec<Value>,
    /// Output tokens the running turn has streamed, once any are counted.
    pub turn_output_tokens: Option<i64>,
    /// The sub-agents the chat spawned, each with its own chat
    /// (`sub_agents::SubAgents`).
    pub sub_agents: Vec<Value>,
    /// The `Workflow` runs the chat launched, their files not yet read
    /// (`workflow_runs::WorkflowRuns::finish_read`).
    pub workflows: WorkflowRuns,
    /// The chat's last usage limit report and when it came, as the chat's
    /// `usageLimit` holds it: a reached one with no reset time keeps the
    /// reset time an earlier reached one gave.
    pub usage_limit: Option<(UsageLimitInfo, i64)>,
    /// What the session said about itself (`chat_notices`).
    pub notices: crate::chat_notices::Notices,
    /// The plan, background work and builds (`chat_work`).
    pub work: crate::chat_work::Work,
    /// The setup ledger the setup cards are read from (`chat_cards`).
    pub cards: crate::chat_cards::Cards,
}

pub fn project_desk_chat(provider: &str, transcript: &str, live: Option<LiveLines<'_>>, roots: Vec<Root>) -> Option<DeskChat> {
    project(provider, transcript, live, roots, true, true)
}

/// Output token counts summed: each message's
/// count replaces the last, and a new message banks it.
#[derive(Default)]
struct TokenCount {
    done: i64,
    message: i64,
    /// Characters streamed into the current message. A CLI that counts
    /// output tokens only at a message's end (Claude Code) would otherwise
    /// leave the live count standing still while the reply streams.
    streamed: i64,
    seen: bool,
    /// A command ran in a fork this turn: its output was never streamed
    /// here, and the turn's own usage is what counts it.
    forked: bool,
}

/// About four characters to a token, the terminal's own rough guess.
const CHARS_PER_TOKEN: i64 = 4;

impl TokenCount {
    fn total(&self) -> Option<i64> {
        self.seen.then_some(self.done + self.current())
    }

    /// The current message's count: the CLI's own once it gives one past the
    /// streamed estimate, the estimate until then.
    fn current(&self) -> i64 {
        self.message.max(self.streamed / CHARS_PER_TOKEN)
    }
}

/// Updates a running Claude Code session's streamed character count for one
/// stdout line as `pipe_lines` ingests it.
pub fn advance_streamed_chars(current: &mut i64, bytes: &[u8]) {
    let has = |needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    if has(b"\"stream_event\"") {
        if has(b"\"message_start\"") {
            *current = 0;
            return;
        }
        if !has(b"\"content_block_delta\"") {
            return;
        }
        let Ok(line) = serde_json::from_slice::<Value>(bytes) else { return };
        let Some(delta) = line.get("event").and_then(|e| e.get("delta")) else { return };
        let text = match delta.get("type").and_then(Value::as_str) {
            Some("text_delta") => delta.get("text"),
            Some("thinking_delta") => delta.get("thinking"),
            _ => None,
        };
        *current += text.and_then(Value::as_str).map_or(0, |t| t.chars().count() as i64);
    } else if has(b"\"type\":\"result\"") || has(b"\"type\": \"result\"") {
        *current = 0;
    }
}

/// Characters a Claude Code session has streamed into its current message,
/// read from its newest lines back to that message's start: the deltas a
/// chat the engine records leaves out of its transcript. A quoted key can
/// only be the line's own, never text inside it, which JSON escapes.
pub fn streamed_chars<'a>(newest_first: impl Iterator<Item = &'a [u8]>) -> i64 {
    let has = |bytes: &[u8], needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    let mut chars = 0;
    for bytes in newest_first {
        if has(bytes, b"\"type\":\"result\"") || has(bytes, b"\"type\": \"result\"") {
            break;
        }
        if !has(bytes, b"\"stream_event\"") {
            continue;
        }
        if has(bytes, b"\"message_start\"") {
            break;
        }
        if !has(bytes, b"\"content_block_delta\"") {
            continue;
        }
        let Ok(line) = serde_json::from_slice::<Value>(bytes) else { continue };
        let Some(delta) = line.get("event").and_then(|e| e.get("delta")) else { continue };
        let text = match delta.get("type").and_then(Value::as_str) {
            Some("text_delta") => delta.get("text"),
            Some("thinking_delta") => delta.get("thinking"),
            _ => None,
        };
        chars += text.and_then(Value::as_str).map_or(0, |t| t.chars().count() as i64);
    }
    chars
}

fn project(provider: &str, transcript: &str, live: Option<LiveLines<'_>>, roots: Vec<Root>, full: bool, desk: bool) -> Option<DeskChat> {
    let mut fold = DeskFold::new(provider, roots, full, desk)?;
    let records = crate::transcript::parse_all(transcript);
    // The live session's recorded lines stay where the transcript has them,
    // between the turns they answer; its buffer adds only what is newer.
    let recorded = live.as_ref().and_then(|live| recorded_seq(&records, live.sid));
    fold.records(&records);
    let now = chrono::Utc::now().timestamp_millis();
    if let Some(live) = &live {
        fold.live_lines(live.sid, live.lines, recorded, now);
    }
    Some(fold.finish(live.is_some(), now))
}

/// The last of session [sid]'s lines [records] holds.
pub fn recorded_seq(records: &[Record], sid: &str) -> Option<i64> {
    records.iter().filter(|r| r.sid.as_deref() == Some(sid)).filter_map(|r| r.seq).max()
}

/// A chat's projection as it stands, folded a record at a time: what
/// [project] builds in one pass, kept so a transcript that grows is folded
/// only where it grew (`chat_cache`). Its messages only ever grow at the end,
/// except for what [DeskFold::take_touched] names.
pub struct DeskFold {
    /// The harness whose lines the projector reads now.
    provider: String,
    projector: Projector,
    chat: DeskChat,
    agents: Option<SubAgents>,
    /// A step's tool id to its message, until its result comes.
    steps: HashMap<String, String>,
    /// Every step's tool id to its message, for a sub-agent's card.
    spawned: HashMap<String, String>,
    tokens: TokenCount,
    /// The session whose lines were folded last.
    session: Option<String>,
    full: bool,
    desk: bool,
    /// Messages already folded that changed since the last take, by id.
    touched: Vec<String>,
    /// What the newest turn that says went to the agent on.
    on: Option<crate::providers::Pick>,
}

/// What a read works out of a [DeskFold] as of now without changing it;
/// the text still streaming is [DeskFold::tail].
pub struct DeskPeek {
    pub working: bool,
    pub turn_output_tokens: Option<i64>,
    pub sub_agents: Vec<Value>,
}

impl DeskFold {
    pub fn new(provider: &str, roots: Vec<Root>, full: bool, desk: bool) -> Option<Self> {
        let parser = line_parser(provider)?;
        let mut projector = Projector::new(parser, 0);
        projector.roots = roots;
        projector.send_thinking = full;
        // Each reply whole, so a block near the end of a long one is still
        // found; a caller for the phone fits the text once it has read it.
        projector.keep_text = true;
        if desk {
            projector.tapped = Some(Vec::new());
        }
        let agents = if desk { SubAgents::new(provider, projector.roots.clone(), full) } else { None };
        // The first root is where a command with no `cd` ran.
        let cards = crate::chat_cards::Cards::new(&projector.roots);
        Some(DeskFold {
            provider: provider.to_string(),
            projector,
            chat: DeskChat {
                messages: Vec::new(),
                extras: HashMap::new(),
                working: false,
                turns: Vec::new(),
                turn_output_tokens: None,
                sub_agents: Vec::new(),
                workflows: WorkflowRuns::default(),
                usage_limit: None,
                notices: Default::default(),
                work: Default::default(),
                cards,
            },
            agents,
            steps: HashMap::new(),
            spawned: HashMap::new(),
            tokens: TokenCount::default(),
            session: None,
            full,
            desk,
            touched: Vec::new(),
            on: None,
        })
    }

    /// A whole transcript's records, less what a rewind hid.
    pub fn records(&mut self, records: &[Record]) {
        let hidden = crate::transcript::rewound(records);
        for (r, hidden) in records.iter().zip(hidden) {
            if !hidden {
                self.record(r);
            }
        }
    }

    /// One transcript record a rewind did not hide.
    pub fn record(&mut self, r: &Record) {
        // A thread handed from one harness to another carries the first's
        // lines ahead of its own: each is read by the harness that wrote it.
        if !r.provider.is_empty() && r.provider != self.provider {
            if let Some(parse) = line_parser(&r.provider) {
                self.projector.reads_with(parse);
                if let Some(agents) = &mut self.agents {
                    agents.reads(&r.provider);
                }
                self.provider = r.provider.clone();
            }
        }
        if r.kind == RecordKind::Handoff {
            let text = r.text.clone().unwrap_or_default();
            let id = record_id("h", r.at, &text);
            self.item(&Item::Note { id: id.clone(), at: r.at, text }, None);
            if let (true, Some(from)) = (self.desk, &r.from) {
                self.chat.extras.entry(id).or_default().insert("handoff".into(), from.clone());
            }
            return;
        }
        if r.kind == RecordKind::TurnEnd {
            let out = self.projector.end_turn();
            let chat = &mut self.chat;
            if self.desk {
                chat.work.projected(&out, &chat.messages, &mut chat.extras, &mut self.touched, r.at);
                chat.cards.projected(&out, &mut chat.extras, &mut self.touched);
            }
            fold_projected(&mut chat.messages, &mut chat.extras, &mut self.steps, out, r.at, self.full, self.desk);
            if self.desk {
                chat.cards.turn_ended(&mut chat.extras, &mut self.touched);
            }
            return;
        }
        if let (RecordKind::Brought | RecordKind::Fork, Some(from)) = (r.kind, &r.from) {
            let text = r.text.clone().unwrap_or_default();
            let id = record_id(if r.kind == RecordKind::Fork { "f" } else { "b" }, r.at, &text);
            self.item(&Item::Note { id: id.clone(), at: r.at, text }, None);
            // The desk draws it as a card that names where it came from.
            if self.desk {
                let key = if r.kind == RecordKind::Fork { "forkedFrom" } else { "brought" };
                self.chat.extras.entry(id).or_default().insert(key.into(), from.clone());
            }
            return;
        }
        let Some(item) = record_item(r, None) else {
            return;
        };
        // An operator turn's id: the turn a rewind goes back to.
        let turn = match (&item, &r.id) {
            (Item::Turn { is_relay: false, .. }, Some(turn)) => Some(turn.as_str()),
            _ => None,
        };
        let before = self.chat.messages.len();
        self.item(&item, turn);
        // The threads an operator's message referred to, for the chips under it (tref1).
        if self.desk && !r.thread_refs.is_empty() {
            let chat = &mut self.chat;
            for m in chat.messages[before..].iter().filter(|m| m.kind == Kind::User) {
                chat.extras.entry(m.id.clone()).or_default().insert("threadRefs".into(), json!(r.thread_refs));
            }
        }
        // The engine's word that the operator made the thread a coordinator: a card, not the relayed section.
        let made = r.from.as_ref().filter(|f| r.is_relay() && f.get("kind").and_then(Value::as_str) == Some(crate::thread_chat::MADE_COORDINATOR));
        if let (true, Some(from)) = (self.desk, made) {
            let chat = &mut self.chat;
            for m in chat.messages[before..].iter().filter(|m| m.kind == Kind::Relay) {
                chat.extras.entry(m.id.clone()).or_default().insert("madeCoordinator".into(), json!({"threadId": from.get("threadId")}));
            }
        }
        // A turn that went to the agent on another model or level than the
        // one before it is marked with what changed.
        let Some(on) = &r.on else {
            return;
        };
        let changed = self.on.as_ref().map(|was| on.changed_from(was)).filter(|changed| !changed.is_empty());
        self.on = Some(on.clone());
        if let (true, Some(changed)) = (self.desk, changed) {
            let mut switched = Map::new();
            switched.insert("provider".into(), json!(r.provider));
            for (key, value) in [("model", changed.model), ("effort", changed.effort)] {
                if let Some(value) = value {
                    switched.insert(key.into(), json!(value));
                }
            }
            let chat = &mut self.chat;
            for m in chat.messages[before..].iter().filter(|m| matches!(m.kind, Kind::User | Kind::Relay)) {
                chat.extras.entry(m.id.clone()).or_default().insert("switched".into(), Value::Object(switched.clone()));
            }
        }
    }

    /// The live session's lines the transcript does not hold yet: those after
    /// [recorded], stamped [now] as they are read.
    pub fn live_lines(&mut self, sid: &str, lines: &[Line], recorded: Option<i64>, now: i64) {
        for l in lines {
            if l.stream == 1 || recorded.is_some_and(|seq| l.seq <= seq) {
                continue;
            }
            let line = String::from_utf8_lossy(&l.bytes);
            let line = line.trim_end();
            if line.is_empty() {
                continue;
            }
            let item = Item::Line { id: line_id(sid, l.seq), at: now, line: line.to_string() };
            self.item(&item, None);
        }
    }

    pub fn item(&mut self, item: &Item, turn: Option<&str>) {
        let (at, starts_turn, item_id) = match item {
            Item::Turn { at, id, .. } => (*at, true, id),
            Item::Line { at, id, .. } | Item::Note { at, id, .. } => (*at, false, id),
        };
        if starts_turn {
            self.tokens = TokenCount::default();
            if self.desk {
                self.chat.work.turn_started(item_id, at);
            }
            if let Some(agents) = &mut self.agents {
                agents.turn_started(at);
            }
        }
        // A line of another process: what the last one left running went with it.
        if let (Item::Line { .. }, Some(sid)) = (item, crate::link_chat::line_session(item_id)) {
            if self.session.as_deref() != Some(sid) {
                if self.session.is_some() {
                    self.chat.work.process_gone(at);
                    self.chat.workflows.process_gone(at);
                    if let Some(agents) = &mut self.agents {
                        agents.process_gone(at);
                    }
                }
                self.session = Some(sid.to_string());
            }
        }
        let (full, desk) = (self.full, self.desk);
        let chat = &mut self.chat;
        let before = chat.messages.len();
        let out = self.projector.add(item);
        for p in &out {
            match p {
                Projected::ToolCall { message_id, tool_id, .. } => {
                    self.spawned.insert(tool_id.clone(), message_id.clone());
                }
                // A result lands on a step folded before.
                Projected::ToolOutput { message_id, .. } => self.touched.push(message_id.clone()),
                Projected::ToolResult { tool_id, .. } => {
                    if let Some(id) = self.steps.get(tool_id) {
                        self.touched.push(id.clone());
                    }
                }
                _ => {}
            }
        }
        if desk {
            chat.work.projected(&out, &chat.messages, &mut chat.extras, &mut self.touched, at);
            chat.cards.projected(&out, &mut chat.extras, &mut self.touched);
        }
        fold_projected(&mut chat.messages, &mut chat.extras, &mut self.steps, out, at, full, desk);
        if let Some(turn) = turn.filter(|_| desk) {
            for m in chat.messages[before..].iter().filter(|m| m.kind == Kind::User) {
                chat.extras.entry(m.id.clone()).or_default().insert("turnId".into(), json!(turn));
            }
        }
        let Some(tapped) = self.projector.tapped.as_mut().map(std::mem::take) else {
            return;
        };
        for (event, id) in &tapped {
            if let ChatEvent::ContextCompaction { done: true } = event {
                // The divider a compaction opened stops running.
                if let Some(open) = chat
                    .messages
                    .iter()
                    .rev()
                    .find(|m| m.kind == Kind::Compaction && chat.extras.get(&m.id).is_some_and(|e| e.get("compacting") == Some(&json!(true))))
                {
                    self.touched.push(open.id.clone());
                }
            }
            desk_event(chat, event, before, at, item_id, &mut self.tokens);
            chat.notices.event(event, item_id, at);
            chat.work.event(event, item_id, &mut chat.messages, &mut chat.extras, &mut self.touched, at);
            chat.cards.event(event, &mut chat.extras, &mut self.touched);
            let spawned = &self.spawned;
            if let Some(agents) = &mut self.agents {
                agents.event(event, id, at, |tool| spawned.get(tool).cloned());
            }
            if desk {
                chat.workflows.event(event, at, |tool| spawned.get(tool).cloned());
            }
        }
    }

    /// The messages folded so far, oldest first, and what the desk keeps
    /// beside each by id.
    pub fn messages(&self) -> &[Message] {
        &self.chat.messages
    }

    pub fn extras(&self) -> &HashMap<String, Map<String, Value>> {
        &self.chat.extras
    }

    pub fn turns(&self) -> &[Value] {
        &self.chat.turns
    }

    pub fn usage_limit(&self) -> Option<&(UsageLimitInfo, i64)> {
        self.chat.usage_limit.as_ref()
    }

    /// The session's notices as folded (`chat_notices`).
    pub fn notices(&self) -> &crate::chat_notices::Notices {
        &self.chat.notices
    }

    /// The plan, background work and builds as folded (`chat_work`).
    pub fn work(&self) -> &crate::chat_work::Work {
        &self.chat.work
    }

    /// Whether what the chat left running is session [sid]'s: a process
    /// that has yet to write a line has nothing running.
    pub fn runs_in(&self, sid: &str) -> bool {
        self.session.as_deref().is_none_or(|s| s == sid)
    }

    /// The sub-agents and workflow runs at work as of [now], less the runs
    /// asked to stop ([stopped]).
    pub fn agents_at_work(&self, stopped: &HashSet<String>, now: i64) -> Vec<crate::chat_work::AgentAtWork> {
        self.agents.iter().flat_map(|a| a.at_work(now)).chain(self.chat.workflows.at_work(stopped)).collect()
    }

    /// The messages already folded that changed since the last call, by id;
    /// they may repeat.
    pub fn take_touched(&mut self) -> Vec<String> {
        std::mem::take(&mut self.touched)
    }

    /// The `Workflow` runs as folded, to be read as of a moment.
    pub fn workflows(&self) -> WorkflowRuns {
        self.chat.workflows.clone()
    }

    /// Each forked command's agent (`SubAgents::forked`).
    pub fn forked_agents(&self) -> Vec<crate::sub_agents::Forked> {
        self.agents.as_ref().map_or_else(Vec::new, SubAgents::forked)
    }

    /// The Claude Code task sub-agent [id] works as (`SubAgents::running_task`).
    pub fn sub_agent_task(&self, id: &str) -> Option<String> {
        self.agents.as_ref()?.running_task(id)
    }

    /// The streamed text that has no finished message yet, as the messages
    /// [DeskFold::finish] would end it with.
    pub fn tail(&self) -> Vec<Message> {
        let mut tail = Vec::new();
        for p in self.projector.peek_flush() {
            if let Projected::Message(m) = p {
                tail.push(m);
            }
        }
        tail
    }

    /// What [DeskFold::finish] would add as of [now], leaving the fold to go on.
    pub fn peek(&self, live: bool, now: i64) -> DeskPeek {
        let working = self.projector.working();
        DeskPeek {
            working,
            turn_output_tokens: if working { self.tokens.total() } else { None },
            sub_agents: self.agents.as_ref().map_or_else(Vec::new, |a| a.read(live, now)),
        }
    }

    /// The running turn's count with [streamed] characters of the current
    /// message that never reached the fold ([streamed_chars]).
    pub fn turn_tokens_streaming(&self, streamed: i64) -> Option<i64> {
        let t = &self.tokens;
        t.seen.then(|| t.done + t.message.max((t.streamed + streamed) / CHARS_PER_TOKEN))
    }

    /// The chat as [project] gives it, as of [now].
    pub fn finish(mut self, live: bool, now: i64) -> DeskChat {
        let out = self.projector.flush();
        let chat = &mut self.chat;
        if self.desk {
            chat.work.projected(&out, &chat.messages, &mut chat.extras, &mut self.touched, now);
            chat.cards.projected(&out, &mut chat.extras, &mut self.touched);
        }
        fold_projected(&mut chat.messages, &mut chat.extras, &mut self.steps, out, now, self.full, self.desk);
        chat.working = self.projector.working();
        if chat.working {
            chat.turn_output_tokens = self.tokens.total();
        }
        if let Some(agents) = self.agents {
            chat.sub_agents = agents.finish_read(live, now);
        }
        self.chat
    }
}

/// Folds a projector's entries into [messages], with the desk's extras
/// when [desk]: a step's tool, and when its result came. [steps] holds a
/// step's tool id to its message until then.
pub(crate) fn fold_projected(
    messages: &mut Vec<Message>,
    extras: &mut HashMap<String, Map<String, Value>>,
    steps: &mut HashMap<String, String>,
    out: Vec<Projected>,
    at: i64,
    full: bool,
    desk: bool,
) {
    for p in out {
        match p {
            Projected::Message(m) => {
                if desk && m.kind == Kind::User {
                    if let Some(more) = crate::chat_images::user_message(&m) {
                        extras.entry(m.id.clone()).or_default().extend(more);
                    }
                }
                messages.push(m);
            }
            // A step's output arrives after the step, and belongs on it.
            Projected::ToolOutput { message_id, result, is_error } if full => {
                if let Some(m) = messages.iter_mut().rev().find(|m| m.id == message_id) {
                    m.result = result;
                    m.result_is_error = is_error;
                }
            }
            Projected::ToolCall { message_id, tool_id, name, args, .. } if desk => {
                let extra = extras.entry(message_id.clone()).or_default();
                if let Some(id) = crate::user_plugins::chat_plugin_id(&name, &args) {
                    extra.insert("chatPluginId".into(), json!(id));
                }
                if let Some(asked) = crate::operator_tools::asked(&name, &args) {
                    extra.insert("operatorAsked".into(), asked);
                }
                extra.insert("tool".into(), json!(name));
                crate::chat_cards::call(extra, &name, &args);
                steps.insert(tool_id, message_id);
            }
            Projected::ToolArgs { message_id, args } if desk => {
                let extra = extras.entry(message_id).or_default();
                let tool = extra.get("tool").and_then(Value::as_str).unwrap_or("").to_string();
                if let Some(id) = crate::user_plugins::chat_plugin_id(&tool, &args) {
                    extra.insert("chatPluginId".into(), json!(id));
                }
                if let Some(asked) = crate::operator_tools::asked(&tool, &args) {
                    extra.insert("operatorAsked".into(), asked);
                }
            }
            Projected::ToolResult { tool_id, result } if desk => {
                if let Some(message_id) = steps.remove(&tool_id) {
                    let extra = extras.entry(message_id.clone()).or_default();
                    extra.insert("resolvedAt".into(), json!(at));
                    // A refused save wrote nothing, so there is no card to draw at it.
                    if extra.contains_key("chatPluginId") && !crate::user_plugins::plugin_saved(&result) {
                        extra.remove("chatPluginId");
                    }
                    let tool = extra.get("tool").and_then(Value::as_str).unwrap_or("");
                    let asked_operator = tool.contains("commandslate-mcp") && tool.ends_with("__ask_operator");
                    if let Some(shown) = crate::chat_shown::shown(tool, &result) {
                        extra.insert("shown".into(), shown);
                    }
                    let answers = if asked_operator {
                        // The question as asked, else the step's detail, which is it cut short.
                        let asked = extra.get("operatorAsked").and_then(|a| a.get(0)?.get("question")?.as_str()).map(String::from);
                        let question =
                            asked.unwrap_or_else(|| messages.iter().rev().find(|m| m.id == message_id).map_or(String::new(), |m| m.detail.clone()));
                        crate::operator_tools::ask_operator_answers(&question, &result)
                    } else {
                        crate::operator_tools::answers(&result)
                    };
                    if !answers.is_empty() {
                        extra.insert("operatorAnswers".into(), json!(answers));
                    }
                    crate::chat_cards::result(extra, &result);
                }
            }
            _ => {}
        }
    }
}

/// What one tapped event adds to a desk chat. [before] is where the item's
/// own messages start.
fn desk_event(chat: &mut DeskChat, event: &ChatEvent, before: usize, at: i64, item_id: &str, tokens: &mut TokenCount) {
    let flag_errors = |chat: &mut DeskChat, flags: &[&str]| {
        for m in &chat.messages[before..] {
            if m.kind == Kind::Error {
                let extra = chat.extras.entry(m.id.clone()).or_default();
                for flag in flags {
                    extra.insert((*flag).into(), json!(true));
                }
            }
        }
    };
    let limit = match event {
        ChatEvent::UsageLimitNotice(info) => Some(info.clone()),
        ChatEvent::BackendError { message, .. } => crate::chat::usage_limit::from_text(message),
        _ => None,
    };
    if let Some(info) = limit {
        // A new limit merged with the one held.
        let merged = match &chat.usage_limit {
            Some((previous, _))
                if info.resets_at.is_none() && previous.status == UsageLimitStatus::Reached && info.status == UsageLimitStatus::Reached =>
            {
                UsageLimitInfo {
                    resets_at: previous.resets_at,
                    window: info.window.clone().or_else(|| previous.window.clone()),
                    utilization: info.utilization.or(previous.utilization),
                    message: info.message.clone().or_else(|| previous.message.clone()),
                    ..info
                }
            }
            _ => info,
        };
        chat.usage_limit = Some((merged, at));
    }
    match event {
        ChatEvent::TurnComplete { usage } => {
            let mut turn = Map::new();
            turn.insert("endedAt".into(), json!(at));
            if let Some(usage) = usage {
                turn.insert("usage".into(), Value::Object(usage.clone()));
            }
            // A fork's output is in the turn's usage and nowhere in the count:
            // the larger stands, so the turn keeps what its live count showed.
            let reported = usage.as_ref().filter(|_| tokens.forked).and_then(|u| u.get("output_tokens")).and_then(Value::as_i64).filter(|n| *n > 0);
            let counted = match (tokens.total(), reported) {
                (Some(n), Some(r)) => Some(n.max(r)),
                (n, r) => n.or(r),
            };
            if let Some(n) = counted {
                turn.insert("outputTokens".into(), json!(n));
            }
            chat.turns.push(Value::Object(turn));
            *tokens = TokenCount::default();
        }
        ChatEvent::ToolUseStarted { id, .. } if id.starts_with(crate::chat::claude::FORKED_PREFIX) => {
            tokens.forked = true;
        }
        ChatEvent::OutputTokenCount { output_tokens, starts_message } => {
            if *starts_message {
                tokens.done += tokens.current();
                tokens.message = 0;
                tokens.streamed = 0;
            } else {
                // The CLI's own count for the message replaces the estimate.
                tokens.streamed = 0;
            }
            tokens.message = *output_tokens;
            tokens.seen = true;
        }
        ChatEvent::AssistantTextDelta(text) | ChatEvent::Thinking { text, is_delta: true } if tokens.seen => {
            tokens.streamed += text.chars().count() as i64;
        }
        ChatEvent::TurnAborted { .. } => flag_errors(chat, &["cancelled"]),
        ChatEvent::BackendError { is_fatal: true, notice: false, .. } => flag_errors(chat, &["fatal"]),
        ChatEvent::AuthRequiredError { .. } => flag_errors(chat, &["fatal", "auth"]),
        ChatEvent::UsageLimitNotice(_) => flag_errors(chat, &["fatal", "limit"]),
        ChatEvent::ContextCompaction { done } => {
            // The CLI's own compaction, as a divider: running until done.
            let open = chat
                .messages
                .iter()
                .rev()
                .find(|m| m.kind == Kind::Compaction && chat.extras.get(&m.id).is_some_and(|e| e.get("compacting") == Some(&json!(true))));
            if let Some(id) = open.map(|m| m.id.clone()) {
                if *done {
                    chat.extras.entry(id).or_default().remove("compacting");
                }
                return;
            }
            let id = format!("{item_id}:compact");
            let seq = chat.messages.last().map_or(0, |m| m.seq);
            chat.messages.push(Message {
                id: id.clone(),
                seq,
                kind: Kind::Compaction,
                text: "Conversation compacted.".into(),
                at,
                detail: String::new(),
                diff: String::new(),
                result: String::new(),
                result_is_error: false,
            });
            if !*done {
                chat.extras.entry(id).or_default().insert("compacting".into(), json!(true));
            }
        }
        _ => {}
    }
}

/// A transcript record as an item; the live session's own
/// lines come from its buffer instead.
fn record_item(r: &Record, skip_sid: Option<&str>) -> Option<Item> {
    match r.kind {
        RecordKind::Turn => {
            let text = r.text.clone().unwrap_or_default();
            let role = r.role.as_deref().unwrap_or("null");
            Some(Item::Turn { id: record_id("t", r.at, &format!("{role}\n{text}")), at: r.at, text, is_relay: r.is_relay() })
        }
        RecordKind::Raw => {
            let line = r.line.clone().unwrap_or_default();
            if line.is_empty() {
                return None;
            }
            match (&r.sid, r.seq) {
                (Some(sid), Some(seq)) => {
                    if Some(sid.as_str()) == skip_sid {
                        return None;
                    }
                    Some(Item::Line { id: line_id(sid, seq), at: r.at, line })
                }
                _ => Some(Item::Line { id: record_id("r", r.at, &line), at: r.at, line }),
            }
        }
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    NeedsYou,
    Error,
    NewReply,
    Working,
    Idle,
    Asleep,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::NeedsYou => "needsYou",
            State::Error => "error",
            State::NewReply => "newReply",
            State::Working => "working",
            State::Idle => "idle",
            State::Asleep => "asleep",
        }
    }
}

/// A teammate's presence and its line, from what disk and the
/// session say. [view] is None when the chat could not be read.
/// What a teammate is doing, for the prop its face holds (`Teammate.activity`):
/// its standing proposal, the running turn's latest tool step, or rest.
/// None while asleep, and on a step that says nothing about the work.
pub fn activity(live: bool, view: Option<&ChatView>) -> Option<&'static str> {
    let view = view.filter(|_| live)?;
    if view.thread_title().is_some() {
        return Some("proposing");
    }
    if !view.working {
        return Some("chilling");
    }
    // The running turn's steps: everything after the operator's last message.
    let turn = view.messages.iter().rposition(|m| m.kind == Kind::User).map_or(0, |i| i + 1);
    let step = view.messages[turn..].iter().rev().find(|m| m.kind == Kind::Tool)?;
    step_activity(&step.text, &step.detail)
}

/// The activity a tool step's verb (`link_chat::tool_verb`) and detail show.
fn step_activity(verb: &str, detail: &str) -> Option<&'static str> {
    let page = [".html", ".svg", ".png", ".jpg", ".webp"].iter().any(|ext| detail.to_ascii_lowercase().contains(ext));
    Some(match verb {
        "Searched the web" | "Fetched a web page" | "Used the browser" => "browsing",
        "Read a file" | "Searched the code" => "investigating",
        "Showed a file" => "mockingUp",
        "Edited a file" if page => "mockingUp",
        "Edited a file" | "Ran a command" => "building",
        _ => return None,
    })
}

pub fn presence(live: bool, view: Option<&ChatView>, marks: Option<&Marks>) -> (State, String) {
    let unread = marks.is_some_and(Marks::unread);
    let replied = || marks.and_then(|m| m.reply_line.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| "Replied".into());
    if live {
        if let Some(v) = view {
            if let Some(t) = v.thread_title() {
                return (State::NeedsYou, format!("Proposed: {t}"));
            }
            if !v.working && asks_a_question(&v.last_reply) {
                return (State::NeedsYou, "Asked you a question".into());
            }
            if !v.working {
                if let Some(e) = &v.errored {
                    let line = plain_first_line(e);
                    return (State::Error, if line.is_empty() { "Something went wrong".into() } else { line });
                }
            }
        }
    }
    if unread {
        return (State::NewReply, replied());
    }
    if !live {
        return (State::Asleep, String::new());
    }
    if view.is_some_and(|v| v.working) {
        return (State::Working, "Thinking".into());
    }
    (State::Idle, if marks.is_some_and(|m| m.reply_at.is_some()) { replied() } else { "Idle".into() })
}

/// One teammate for `team`.
pub fn teammate_json(t: &Teammate, provider: &str, pick_agent: bool, state: State, caption: &str, activity: Option<&str>) -> Value {
    let mut m = Map::new();
    m.insert("id".into(), json!(t.id));
    m.insert("name".into(), json!(t.name));
    if let Some(role) = &t.role {
        m.insert("role".into(), json!(role));
    }
    m.insert("hue".into(), json!(t.hue));
    m.insert("face".into(), t.face.clone());
    m.insert("provider".into(), json!(provider));
    if pick_agent {
        m.insert("pickAgent".into(), json!(true));
    }
    for (key, pick) in [("model", &t.model), ("effort", &t.effort)] {
        if let Some(pick) = pick {
            m.insert(key.into(), json!(pick));
        }
    }
    m.insert("edits".into(), json!(t.edits));
    m.insert("state".into(), json!(state.name()));
    if !caption.is_empty() {
        m.insert("caption".into(), json!(caption));
    }
    if let Some(activity) = activity {
        m.insert("activity".into(), json!(activity));
    }
    Value::Object(m)
}

/// A file's size and modified time: what a poll compares, never its bytes.
fn stamp(path: &Path) -> Stamp {
    let m = std::fs::metadata(path).ok()?;
    Some((m.len(), m.modified().ok()?))
}

/// A file's stamp: its size and modified time.
type Stamp = Option<(u64, std::time::SystemTime)>;

/// A chat session as a watch sees it: its id, last line and whether it
/// still runs.
type SessionMark = Option<(String, i64, bool)>;

/// What a Team watch compares between two polls.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Signature {
    roster: Stamp,
    presence: Stamp,
    /// Per teammate: its transcript's and proposals' stamps, its session's
    /// mark, and the stamps of what its Home shows ([home_files]).
    mates: Vec<(String, Stamp, Stamp, SessionMark, Vec<Stamp>)>,
}

/// The files a teammate's Home reads beside its chat: its memory and its
/// automations' state. An outside agent's chat has none of its own.
pub fn home_files(workspace_dir: &Path, chat_id: &str) -> Vec<PathBuf> {
    if scope_of(chat_id).1.is_some() {
        return Vec::new();
    }
    let mut files: Vec<PathBuf> = crate::team_memory::watched(workspace_dir, chat_id).into();
    files.push(workspace_dir.join("team").join(chat_id).join(HOME_STATE));
    files
}

/// A teammate's automation runs and refused triggers, under its folder.
pub const HOME_STATE: &str = "home.json";

impl Signature {
    /// [chats] is each teammate's id and the chat it reads as, in roster
    /// order; [session] answers for a chat's key with (sid, last seq, running).
    pub fn of(workspace_dir: &Path, chats: &[(String, ChatTarget)], session: impl Fn(&crate::protocol::SessionKey) -> SessionMark) -> Signature {
        Signature {
            roster: stamp(&team_file(workspace_dir)),
            presence: stamp(&presence_file(workspace_dir)),
            mates: chats
                .iter()
                .map(|(id, target)| {
                    (
                        id.clone(),
                        stamp(&target.transcript()),
                        stamp(&workspace_dir.join("team").join(id).join("proposals.json")),
                        session(&target.session_key()),
                        home_files(workspace_dir, id).iter().map(|f| stamp(f)).collect(),
                    )
                })
                .collect(),
        }
    }

    /// Who moved since [self]: None for the roster itself (team.json or the
    /// marks changed, or the ids differ), else each teammate whose chat did,
    /// once, by its own id however many of its chats (an outside agent's
    /// own, too) moved.
    pub fn changes(&self, next: &Signature) -> Vec<Option<String>> {
        let ids = |s: &Signature| s.mates.iter().map(|m| m.0.clone()).collect::<Vec<_>>();
        if self.roster != next.roster || self.presence != next.presence || ids(self) != ids(next) {
            return vec![None];
        }
        let mut moved: Vec<Option<String>> = Vec::new();
        for (_, b) in self.mates.iter().zip(&next.mates).filter(|(a, b)| a != b) {
            let mate = Some(scope_of(&b.0).0.to_string());
            if !moved.contains(&mate) {
                moved.push(mate);
            }
        }
        moved
    }
}

/// The relay turn a phone's message is recorded as, so the projector shows
/// it as the operator's.
pub fn phone_turn(text: &str) -> String {
    format!("{PHONE_MESSAGE_PREFIX} {text}")
}

/// The CLI's interrupt request.
pub fn claude_interrupt(seq: u64) -> String {
    format!(
        "{}\n",
        crate::protocol::dart_json(&json!({
            "type": "control_request",
            "request_id": format!("int-{seq}"),
            "request": {"subtype": "interrupt"},
        }))
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(kind: Kind, text: &str, detail: &str) -> Message {
        Message {
            id: String::new(),
            seq: 0,
            kind,
            text: text.into(),
            at: 0,
            detail: detail.into(),
            diff: String::new(),
            result: String::new(),
            result_is_error: false,
        }
    }

    #[test]
    fn a_teammate_holds_what_its_work_calls_for() {
        let view = |working: bool, steps: &[(&str, &str)]| ChatView {
            working,
            messages: std::iter::once(message(Kind::Tool, "Edited a file", "src/a.rs"))
                .chain(std::iter::once(message(Kind::User, "go", "")))
                .chain(steps.iter().map(|(verb, detail)| message(Kind::Tool, verb, detail)))
                .collect(),
            ..ChatView::default()
        };
        assert_eq!(activity(false, Some(&view(true, &[("Read a file", "")]))), None);
        assert_eq!(activity(true, Some(&view(false, &[]))), Some("chilling"));
        // A step from an earlier turn says nothing about this one.
        assert_eq!(activity(true, Some(&view(true, &[]))), None);
        assert_eq!(activity(true, Some(&view(true, &[("Read a file", ""), ("Used the browser", "")]))), Some("browsing"));
        assert_eq!(activity(true, Some(&view(true, &[("Searched the code", "bug")]))), Some("investigating"));
        assert_eq!(activity(true, Some(&view(true, &[("Ran a command", "cargo test")]))), Some("building"));
        assert_eq!(activity(true, Some(&view(true, &[("Edited a file", "scratch/mock.html")]))), Some("mockingUp"));
        assert_eq!(activity(true, Some(&view(true, &[("Updated the plan", "")]))), None);
    }

    /// One `plugin_save` step folded from [call_args], with [late] args if an
    /// ACP harness sent them only at the end, and [result]: the step's extras.
    fn chat_plugin_fold(call_args: Value, late: Option<Value>, result: &str) -> Map<String, Value> {
        let (mut messages, mut extras, mut steps) = (Vec::new(), HashMap::new(), HashMap::new());
        let obj = |v: Value| v.as_object().cloned().unwrap();
        let mut out = vec![Projected::ToolCall {
            message_id: "m1".into(),
            tool_id: "t1".into(),
            name: "mcp__commandslate-mcp__plugin_save".into(),
            args: obj(call_args),
            at: 1,
        }];
        if let Some(late) = late {
            out.push(Projected::ToolArgs { message_id: "m1".into(), args: obj(late) });
        }
        out.push(Projected::ToolResult { tool_id: "t1".into(), result: result.into() });
        fold_projected(&mut messages, &mut extras, &mut steps, out, 2, true, true);
        extras.remove("m1").unwrap()
    }

    #[test]
    fn a_chat_plugin_save_marks_its_step() {
        let saved = r#"{"ok":true,"id":"report","revision":1,"created":true,"enabled":true}"#;
        let extra = chat_plugin_fold(json!({"id": "report", "placement": "chat"}), None, saved);
        assert_eq!(extra.get("chatPluginId"), Some(&json!("report")));
        assert!(extra.contains_key("resolvedAt"));
    }

    #[test]
    fn a_refused_chat_plugin_save_draws_no_card() {
        let refused = r#"{"ok":false,"errors":["components[2].component: Graph is not in the deck catalog"]}"#;
        let extra = chat_plugin_fold(json!({"id": "report", "placement": "chat"}), None, refused);
        assert_eq!(extra.get("chatPluginId"), None);
    }

    #[test]
    fn arguments_that_come_late_still_place_the_plugin_in_the_chat() {
        let saved = r#"{"ok":true,"id":"report","revision":2,"created":false,"enabled":true}"#;
        let extra = chat_plugin_fold(json!({}), Some(json!({"id": "report", "placement": "chat"})), saved);
        assert_eq!(extra.get("chatPluginId"), Some(&json!("report")));
        let refused = r#"{"ok":false,"errors":["name: must be text"]}"#;
        let extra = chat_plugin_fold(json!({}), Some(json!({"id": "report", "placement": "chat"})), refused);
        assert_eq!(extra.get("chatPluginId"), None);
    }

    #[test]
    fn an_old_ticket_block_is_hidden_and_proposes_nothing() {
        let text = "Here you go.\n```commandslate-issue\n{\"title\": \" Fix it \", \"description\": \"Why\"}\n```\nAnything else?";
        assert_eq!(shown_text(text), "Here you go.\n\nAnything else?");
        assert!(asks_a_question(text));
        assert!(standing(text).thread().is_none());
    }

    #[test]
    fn an_unfinished_block_is_hidden() {
        assert_eq!(shown_text("Done.\n```commandslate-issue\n{\"ti"), "Done.");
        assert_eq!(shown_text("Done.\n```commandsl"), "Done.");
        assert_eq!(shown_text("Done.\n`code` stays"), "Done.\n`code` stays");
    }

    fn standing(reply: &str) -> ChatView {
        ChatView { proposal_reply: reply.into(), last_reply: reply.into(), ..ChatView::default() }
    }

    #[test]
    fn of_two_thread_blocks_the_last_well_formed_one_stands() {
        let reply = concat!(
            "First.\n```commandslate-thread\n{\"title\": \"One\", \"brief\": \"a\"}\n```\n",
            "Then.\n```commandslate-thread\n{\"title\": \"Two\", \"brief\": \"b\", \"repo\": \"app\"}\n```\n",
            "```commandslate-thread\n{\"title\": \"Three\"}\n```\nDone."
        );
        let t = standing(reply).thread().unwrap();
        assert_eq!((t.title.as_str(), t.repo.as_str()), ("Two", "app"));
        assert_eq!(shown_text(reply), "First.\n\nThen.\n\n\nDone.");
    }

    #[test]
    fn a_malformed_block_proposes_nothing_and_shows_no_json() {
        for reply in [
            "Before.\n```commandslate-issue\n{\"title\": \"x\", \"description\": }\n```\nAfter.",
            "Before.\n```commandslate-issue\n{\"title\": \"x\"}\n```\nAfter.",
            "Before.\n```commandslate-thread\n{\"brief\": \"b\"}\n```\nAfter.",
        ] {
            let view = standing(reply);
            assert!(view.thread().is_none(), "{reply}");
            assert_eq!(shown_text(reply), "Before.\n\nAfter.", "{reply}");
        }
    }

    #[test]
    fn drafting_shows_only_while_the_turn_runs() {
        let mut view = standing("Here.\n```commandslate-thread\n{\"title\": \"Fix it\", \"bri");
        assert_eq!(view.drafting(), None);
        (view.working, view.streaming) = (true, true);
        assert_eq!(view.drafting(), Some(("thread", Some("Fix it".into()))));
        view.last_reply = "```commandslate-thread\n{\"ti".into();
        assert_eq!(view.drafting(), Some(("thread", None)));
        view.last_reply = "```commandslate-thread\n{\"title\": \"T\", \"brief\": \"b\"}\n```".into();
        assert_eq!(view.drafting(), Some(("thread", Some("T".into()))));
        // A tool step after the reply, or the turn stopping or failing, clears it.
        view.streaming = false;
        assert_eq!(view.drafting(), None);
    }

    #[test]
    fn a_running_turns_proposal_waits_for_its_end() {
        let msg = |kind: Kind, text: &str| Message {
            id: String::new(),
            seq: 0,
            kind,
            text: text.into(),
            at: 0,
            detail: String::new(),
            diff: String::new(),
            result: String::new(),
            result_is_error: false,
        };
        let old = "```commandslate-thread\n{\"title\": \"Old\", \"brief\": \"b\"}\n```";
        let new = "```commandslate-thread\n{\"title\": \"New\", \"brief\": \"b\"}\n```";
        let chat = || vec![msg(Kind::User, "a"), msg(Kind::Assistant, old), msg(Kind::User, "b"), msg(Kind::Assistant, new)];
        assert_eq!(chat_view(chat(), true, &[], true).thread_title().as_deref(), Some("Old"));
        assert_eq!(chat_view(chat(), false, &[], true).thread_title().as_deref(), Some("New"));
        let quiet = vec![msg(Kind::User, "a"), msg(Kind::Assistant, old), msg(Kind::User, "b"), msg(Kind::Assistant, "ok")];
        assert_eq!(chat_view(quiet, false, &[], true).thread_title().as_deref(), Some("Old"));
    }

    #[test]
    fn first_line_is_plain() {
        assert_eq!(plain_first_line("## **Hello** `there`\nmore"), "Hello there");
        assert_eq!(plain_first_line("```\ncode\n```\n- item"), "item");
        let long = "x".repeat(130);
        assert_eq!(plain_first_line(&long).chars().count(), LINE_MAX);
    }

    #[test]
    fn presence_follows_the_sidebar() {
        let asleep = presence(false, None, None);
        assert_eq!(asleep.0, State::Asleep);
        let marks = Marks { seen_at: Some(1), reply_at: Some(2), reply_line: Some("Hi".into()) };
        assert_eq!(presence(false, None, Some(&marks)).0, State::NewReply);
        let view = ChatView { working: true, ..ChatView::default() };
        assert_eq!(presence(true, Some(&view), None).0, State::Working);
        let view = ChatView { last_reply: "Shall I?".into(), ..ChatView::default() };
        assert_eq!(presence(true, Some(&view), None), (State::NeedsYou, "Asked you a question".into()));
        let view = ChatView { errored: Some("**Boom**".into()), ..ChatView::default() };
        assert_eq!(presence(true, Some(&view), None), (State::Error, "Boom".into()));
        assert_eq!(presence(true, Some(&ChatView::default()), None).0, State::Idle);
    }

    #[test]
    fn team_file_reads_both_shapes() {
        let dir = std::env::temp_dir().join(format!("cs-engine-team-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mate = json!({"id": "t-1", "name": "Ada", "intent": "Review", "hue": 7, "providerId": "gemini", "face": {"body": "circle"}, "tickets": [{"issueId": "i1", "title": "Fix", "key": "COM-1", "url": "https://x/1", "provider": "linear"}]});
        std::fs::write(team_file(&dir), json!({"version": 1, "teammates": [mate.clone(), {"name": "no id"}]}).to_string()).unwrap();
        let team = read_team(&dir).unwrap();
        assert_eq!(team.len(), 1);
        assert_eq!(team[0].provider_id, "claude");
        assert_eq!(chat_target(&dir, &team[0]).transcript(), dir.join("chat").join("team-t-1-claude.ndjson"));
        std::fs::write(team_file(&dir), json!([mate]).to_string()).unwrap();
        assert_eq!(read_team(&dir).unwrap().len(), 1);
        std::fs::write(team_file(&dir), "{").unwrap();
        assert!(read_team(&dir).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_teammates_deck_reads_its_scratch_then_its_repos_then_the_rest() {
        let root = std::env::temp_dir().join(format!("cs-engine-team-deck-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("workspaces").join("demo-1")).unwrap();
        crate::workspaces::seed_workspaces(&root, r#"[{"name":"demo","boardDirName":"demo-1","folders":["/src/app","/src/api"]}]"#);
        let listed = crate::threads::workspaces(&root).unwrap();
        let ws = crate::threads::known_workspace(&root, listed[0]["workspaceDir"].as_str().unwrap()).unwrap();
        let worktree = json!({"folder": "/src/api", "path": "/wt/api", "branch": "b"});
        std::fs::write(
            team_file(&ws),
            json!([
                {"id": "t-1", "name": "Ada", "intent": "Build", "folders": ["/src/api"], "worktrees": [worktree.clone()]},
                {"id": "t-2", "name": "Bo", "intent": "Read"}
            ])
            .to_string(),
        )
        .unwrap();
        let scratch = ws.join("team").join("t-1").join("scratch");
        std::fs::create_dir_all(&scratch).unwrap();
        assert_eq!(
            deck_record(&root, &ws, "t-1").unwrap(),
            json!({"folders": [scratch.to_string_lossy(), "/src/api", "/src/app"], "worktrees": [worktree]})
        );
        // No scratch folder yet, and no repos of its own: every workspace folder, as listed.
        assert_eq!(deck_record(&root, &ws, "t-2").unwrap(), json!({"folders": ["/src/app", "/src/api"], "worktrees": []}));
        assert!(deck_record(&root, &ws, "t-3").is_err());
        assert!(deck_record(&root, &ws, "../t-1").is_err());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn chat_projects_transcript_and_live_lines() {
        let transcript = concat!(
            "{\"v\":1,\"ts\":\"2026-11-19T03:45:49.820Z\",\"provider\":\"claude\",\"kind\":\"turn\",\"role\":\"user\",\"text\":\"hello\"}\n",
            "{\"v\":1,\"ts\":\"2026-11-19T03:45:50.000Z\",\"provider\":\"claude\",\"kind\":\"raw\",\"sid\":\"old\",\"seq\":1,\"line\":\"{\\\"type\\\":\\\"assistant\\\",\\\"message\\\":{\\\"content\\\":[{\\\"type\\\":\\\"text\\\",\\\"text\\\":\\\"Hi there\\\"}]}}\"}\n",
            "{\"v\":1,\"ts\":\"2026-11-19T03:45:51.000Z\",\"provider\":\"claude\",\"kind\":\"raw\",\"sid\":\"old\",\"seq\":2,\"line\":\"{\\\"type\\\":\\\"result\\\",\\\"subtype\\\":\\\"success\\\",\\\"is_error\\\":false,\\\"result\\\":\\\"Hi there\\\"}\"}\n",
        );
        let view = project_chat("claude", transcript, None, Vec::new()).unwrap();
        assert!(!view.working);
        assert_eq!(view.last_reply, "Hi there");
        let kinds: Vec<&str> = view.messages.iter().map(|m| m.kind.name()).collect();
        assert_eq!(kinds, vec!["user", "assistant"]);
        let turn = format!(
            "{{\"v\":1,\"ts\":\"2026-11-19T03:46:00.000Z\",\"provider\":\"claude\",\"kind\":\"turn\",\"role\":\"relay\",\"text\":{}}}\n",
            serde_json::to_string(&phone_turn("again")).unwrap()
        );
        let with_turn = format!("{transcript}{turn}");
        let view = project_chat("claude", &with_turn, None, Vec::new()).unwrap();
        assert!(view.working);
        assert_eq!(view.messages.last().unwrap().kind.name(), "user");
        assert_eq!(view.messages.last().unwrap().text, "again");
        // The pass that also folds the runs shows the same chat.
        let (both, runs) = project_chat_with_workflows("claude", &with_turn, None, Vec::new()).unwrap();
        let json = |v: &ChatView| v.messages.iter().map(|m| m.to_json()).collect::<Vec<_>>();
        assert_eq!(json(&both), json(&view));
        assert_eq!((both.working, both.last_reply.as_str()), (view.working, view.last_reply.as_str()));
        assert!(runs.finish_read(false, &Default::default(), 0).is_empty());
        assert!(project_chat("other", "", None, Vec::new()).is_none());
    }

    /// A claude transcript: [user]'s turn, then each of [lines], a raw CLI line.
    fn transcript_of(user: &str, lines: &[Value]) -> String {
        let mut out =
            json!({"v": 1, "ts": "2026-11-19T03:45:49.820Z", "provider": "claude", "kind": "turn", "role": "user", "text": user}).to_string();
        for (k, line) in lines.iter().enumerate() {
            let record = json!({"v": 1, "ts": "2026-11-19T03:45:50.000Z", "provider": "claude", "kind": "raw", "sid": "s", "seq": k + 1, "line": line.to_string()});
            out.push('\n');
            out.push_str(&record.to_string());
        }
        out.push('\n');
        out
    }

    fn reply_line(text: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
    }

    fn done_line() -> Value {
        json!({"type": "result", "subtype": "success", "is_error": false, "result": ""})
    }

    /// Prose of [n] characters or more, a path in it.
    fn long_prose(n: usize) -> String {
        let mut s = String::from("See /home/ada/secret/notes.txt first.\n");
        while s.len() < n {
            s.push_str("The quick brown fox jumps over the lazy dog, again and again.\n");
        }
        s
    }

    fn desk_view(transcript: &str) -> ChatView {
        project_chat_with_workflows("claude", transcript, None, Vec::new()).unwrap().0
    }

    #[test]
    fn a_long_reply_s_thread_block_is_found_and_shown_in_full_on_the_desk() {
        let prose = long_prose(10_000);
        let block = "```commandslate-thread\n{\"title\": \"Fix it\", \"repo\": \"app\", \"branch\": \"fix/it\", \"brief\": \"Do the fix.\"}\n```";
        let reply = format!("{prose}\n{block}");
        let transcript = transcript_of("go", &[reply_line(&reply), done_line()]);
        let view = desk_view(&transcript);
        assert_eq!(view.thread_title().as_deref(), Some("Fix it"));
        assert_eq!(view.thread().unwrap().brief, "Do the fix.");
        let shown = &view.messages.last().unwrap().text;
        assert_eq!(shown, prose.trim_end());
        assert!(shown.contains("/home/ada/secret/notes.txt"));
        // The phone's view finds the same proposal, by the same id.
        let phone = project_chat("claude", &transcript, None, Vec::new()).unwrap();
        assert_eq!(phone.thread().map(|t| thread_id(&t)), view.thread().map(|t| thread_id(&t)));
    }

    #[test]
    fn a_long_reply_s_old_ticket_block_is_hidden_on_the_desk() {
        let prose = long_prose(10_000);
        let block = "```commandslate-issue\n{\"title\": \"File it\", \"description\": \"Broken.\", \"priority\": 2}\n```";
        let reply = format!("{prose}\n{block}\n\nShall I file it?");
        let transcript = transcript_of("go", &[reply_line(&reply), done_line()]);
        let view = desk_view(&transcript);
        assert!(view.thread().is_none());
        let shown = &view.messages.last().unwrap().text;
        assert!(shown.starts_with(prose.trim_end()));
        assert!(shown.ends_with("Shall I file it?"));
        assert!(!shown.contains("commandslate-issue"));
    }

    #[test]
    fn drafting_reads_a_long_streaming_reply() {
        let delta =
            |text: &str| json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}});
        let prose = long_prose(10_000);
        let transcript = transcript_of("go", &[delta(&prose), delta("```commandslate-thread\n{\"title\": \"Late one\", \"bri")]);
        let view = desk_view(&transcript);
        assert!(view.working && view.streaming);
        assert_eq!(view.drafting(), Some(("thread", Some("Late one".to_string()))));
        assert_eq!(view.messages.last().unwrap().text, prose.trim_end());
    }

    #[test]
    fn a_recorded_chat_counts_its_turn_s_tokens_from_the_messages_start_and_end() {
        // What the engine records of a chat it runs: no deltas, but each
        // message's start and end with their counts.
        let start = |n: i64| json!({"type": "stream_event", "event": {"type": "message_start", "message": {"usage": {"output_tokens": n}}}});
        let end = |n: i64| json!({"type": "stream_event", "event": {"type": "message_delta", "usage": {"output_tokens": n}}});
        let lines = [start(1), end(300), reply_line("Running it."), start(2)];
        let working = project_desk_chat("claude", &transcript_of("go", &lines), None, Vec::new()).unwrap();
        assert!(working.working);
        assert_eq!(working.turn_output_tokens, Some(302));
        let lines = [start(1), end(300), reply_line("Running it."), start(2), end(40), reply_line("Done."), done_line()];
        let ended = project_desk_chat("claude", &transcript_of("go", &lines), None, Vec::new()).unwrap();
        assert_eq!(ended.turns.last().and_then(|t| t.get("outputTokens")), Some(&json!(340)));

        // While the second message streams, its deltas are in the session's
        // buffer only: they climb the count from there.
        let delta = |kind: &str, key: &str, text: &str| {
            json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": kind, key: text}}}).to_string()
        };
        let prose = "a \"message_start\" in prose does not stop it";
        let buffer = [
            delta("text_delta", "text", "the first message's, not counted"),
            start(2).to_string(),
            delta("thinking_delta", "thinking", &"x".repeat(400)),
            delta("text_delta", "text", prose),
            delta("text_delta", "text", &"y".repeat(355)),
        ];
        let chars = streamed_chars(buffer.iter().rev().map(String::as_bytes));
        assert_eq!(chars, 400 + prose.len() as i64 + 355);
        let lines = [start(1), end(300), reply_line("Running it."), start(2)];
        let mut fold = DeskFold::new("claude", Vec::new(), true, true).unwrap();
        let records: Vec<Record> = crate::transcript::parse_all(&transcript_of("go", &lines));
        fold.records(&records);
        assert_eq!(fold.turn_tokens_streaming(chars), Some(300 + chars / CHARS_PER_TOKEN));
    }

    #[test]
    fn the_phone_s_teammate_chat_is_still_cut_and_scrubbed() {
        let prose = long_prose(10_000);
        let transcript = transcript_of("go", &[reply_line(&prose), done_line()]);
        let phone = project_chat("claude", &transcript, None, Vec::new()).unwrap();
        let shown = &phone.messages.last().unwrap().text;
        assert_eq!(shown.encode_utf16().count(), crate::link_chat::TEXT_MAX_CHARS);
        assert!(shown.ends_with('…'));
        assert!(!shown.contains("/home/ada"));
        assert!(shown.contains("…/notes.txt"));
        // A short reply crosses as it did.
        let short = transcript_of("go", &[reply_line("Saved /home/ada/x.txt."), done_line()]);
        let phone = project_chat("claude", &short, None, Vec::new()).unwrap();
        assert_eq!(phone.messages.last().unwrap().text, crate::link_chat::fit_text(Kind::Assistant, "Saved /home/ada/x.txt.", &[]).unwrap());
        // The projection a PR is drafted from is fitted too.
        let (messages, _) = project_messages("claude", &transcript, None, Vec::new(), true).unwrap();
        assert_eq!(messages.last().unwrap().text, *shown);
    }

    #[test]
    fn a_teammate_that_switched_harness_keeps_what_it_said_on_the_last_one() {
        let dir = std::env::temp_dir().join(format!("cs-engine-team-switch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("chat")).unwrap();
        let mate = json!({"id": "t-9", "name": "Ada", "intent": "Review", "providerId": "codex"});
        std::fs::write(team_file(&dir), json!([mate]).to_string()).unwrap();
        let t = &read_team(&dir).unwrap()[0];
        // Its Claude Code chat, written before the switch.
        let claude = ChatTarget { thread_id: chat_instance_id("t-9"), thread_dir: dir.clone(), provider: "claude".into() };
        std::fs::write(claude.transcript(), transcript_of("hello", &[reply_line("Hi, on Claude."), done_line()])).unwrap();
        // The record names the harness now, whatever was written last.
        let target = chat_target(&dir, t);
        assert_eq!(target.provider, "codex");
        assert_eq!(target.transcript(), dir.join("chat").join("team-t-9-codex.ndjson"));
        let earlier = earlier_messages(&dir, t, "codex", &[]);
        let texts: Vec<&str> = earlier.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts, ["hello", "Hi, on Claude."]);
        assert!(earlier.iter().all(|m| m.id.starts_with("claude:")));
        // The new harness's messages follow, in time order.
        let mut now = earlier[1].clone();
        (now.id, now.text, now.at) = ("m-1".into(), "Hi, on Codex.".into(), earlier[1].at + 1);
        let merged = with_earlier(earlier.clone(), vec![now]);
        let texts: Vec<&str> = merged.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts, ["hello", "Hi, on Claude.", "Hi, on Codex."]);
        // Back on Claude Code, nothing is earlier but what Codex said.
        assert!(earlier_messages(&dir, t, "claude", &[]).is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_turn_stopped_before_the_cli_answered_is_no_longer_working() {
        // Stopped mid-startup: the user's turn, then the engine's turn_end.
        let open = transcript_of("go", &[]);
        assert!(project_desk_chat("claude", &open, None, Vec::new()).unwrap().working);
        let end = json!({"v": 1, "ts": "2026-11-19T03:45:51.000Z", "provider": "claude", "kind": "turn_end"});
        let stopped = format!("{open}{end}\n");
        let chat = project_desk_chat("claude", &stopped, None, Vec::new()).unwrap();
        assert!(!chat.working);
        assert_eq!(chat.messages.len(), 1);
    }

    #[test]
    fn a_turn_that_went_out_on_another_model_or_level_says_what_changed() {
        let turn = |text: &str, model: &str, effort: &str| {
            let at = "2026-11-19T03:45:49.820Z";
            json!({"v": 1, "ts": at, "provider": "claude", "kind": "turn", "role": "user", "text": text, "model": model, "effort": effort})
                .to_string()
        };
        let turns = [turn("one", "opus", "medium"), turn("two", "opus", "medium"), turn("three", "fable", "medium"), turn("four", "sonnet", "high")];
        let chat = project_desk_chat("claude", &format!("{}\n", turns.join("\n")), None, Vec::new()).unwrap();
        let switched: Vec<Value> =
            chat.messages.iter().map(|m| chat.extras.get(&m.id).and_then(|e| e.get("switched")).cloned().unwrap_or(Value::Null)).collect();
        // The first has nothing before it to differ from.
        let (model, both) = (json!({"provider": "claude", "model": "fable"}), json!({"provider": "claude", "model": "sonnet", "effort": "high"}));
        assert_eq!(switched, [Value::Null, Value::Null, model, both]);
    }

    #[test]
    fn a_thread_s_desk_chat_keeps_a_long_reply_whole() {
        let prose = long_prose(10_000);
        let transcript = transcript_of("go", &[reply_line(&prose), done_line()]);
        let chat = project_desk_chat("claude", &transcript, None, Vec::new()).unwrap();
        assert_eq!(chat.messages.last().unwrap().text, prose);
    }
}
