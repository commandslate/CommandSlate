//! A teammate's chat run by the engine (trun1): the brief, the command and
//! the read-only rules it is given.
//! It runs on any harness a thread's chat runs on (trun2): Claude Code and
//! Codex as one process for every turn ([launch]), Grok and Antigravity as a
//! process per turn ([turn]). One that may not edit runs only where the
//! harness itself holds it to that ([refusal]).
//!
//! What the app adds on top is not here yet: a teammate's worktrees, its
//! pages server, and the tracker brief. With
//! no worktree every repo it reaches is read-only, which is the app's own
//! posture until a worktree is cut.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{json, Map, Value};

use crate::link_chat::Kind;
use crate::protocol::{dart_json, dart_json_indented};
use crate::providers;
use crate::team_store::{can_edit, prompt_text};
use crate::thread_chat::Launch;
use crate::threads::ChatTarget;
use crate::workspaces::write_file;

macro_rules! prompt {
    ($key:literal) => {
        include_str!(concat!("../../../prompts/", $key, ".md"))
    };
}

/// The prompts a brief is built from.
fn source(key: &str) -> &'static str {
    match key {
        "brief/intro" => prompt!("teammates/brief/intro"),
        "brief/job" => prompt!("teammates/brief/job"),
        "brief/may_do" => prompt!("teammates/brief/may_do"),
        "brief/style" => prompt!("teammates/brief/style"),
        "brief/where" => prompt!("teammates/brief/where"),
        "brief/where_no_repos" => prompt!("teammates/brief/where_no_repos"),
        "brief/where_no_repos_read_only" => prompt!("teammates/brief/where_no_repos_read_only"),
        "brief/where_repos" => prompt!("teammates/brief/where_repos"),
        "brief/where_repos_read_only" => prompt!("teammates/brief/where_repos_read_only"),
        "brief/where_workspace_folders" => prompt!("teammates/brief/where_workspace_folders"),
        "brief/where_workspace_folders_read_only" => {
            prompt!("teammates/brief/where_workspace_folders_read_only")
        }
        "brief/scratch_folder" => prompt!("teammates/brief/scratch_folder"),
        "brief/repo_line_plain" => prompt!("teammates/brief/repo_line_plain"),
        "brief/repo_line_pending" => prompt!("teammates/brief/repo_line_pending"),
        "brief/git" => prompt!("teammates/brief/git"),
        "brief/web" => prompt!("teammates/brief/web"),
        "brief/pages" => prompt!("teammates/brief/pages"),
        "brief/show" => prompt!("teammates/brief/show"),
        "brief/threads" => prompt!("teammates/brief/threads"),
        "brief/threads_auto" => prompt!("teammates/brief/threads_auto"),
        "brief/threads_never" => prompt!("teammates/brief/threads_never"),
        "brief/threads_propose" => prompt!("teammates/brief/threads_propose"),
        "brief/tickets_on_request" => prompt!("teammates/brief/tickets_on_request"),
        "brief/ticket_then_coordinator" => prompt!("teammates/brief/ticket_then_coordinator"),
        "brief/ticket_to_builder" => prompt!("teammates/brief/ticket_to_builder"),
        "brief/mods" => prompt!("teammates/brief/mods"),
        "brief/teammates" => prompt!("teammates/brief/teammates"),
        "brief/reply" => prompt!("teammates/brief/reply"),
        "brief/memory" => prompt!("teammates/brief/memory"),
        "brief/memory_tool" => prompt!("teammates/brief/memory_tool"),
        "brief/memory_read_only" => prompt!("teammates/brief/memory_read_only"),
        "skills/intro" => prompt!("teammates/skills/intro"),
        "skills/entry" => prompt!("teammates/skills/entry"),
        "skills/deep_dive" => prompt!("teammates/skills/deep_dive"),
        "skills/deep_dive_triggers" => prompt!("teammates/skills/deep_dive_triggers"),
        "skills/brainstorm_triggers" => prompt!("teammates/skills/brainstorm_triggers"),
        "skills/invoked" => prompt!("teammates/skills/invoked"),
        "skills/brainstorm" => prompt!("teammates/skills/brainstorm"),
        "hand_over" => prompt!("teammates/hand_over"),
        _ => "",
    }
}

static SLOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{([a-z0-9_]+)\}\}").unwrap());

/// One pass over the template, so braces inside a
/// value are left alone. A slot with no value stays as written.
fn render(key: &str, values: &[(&str, &str)]) -> String {
    render_text(source(key), values)
}

/// [render] on a prompt file's text rather than its key.
pub fn render_text(file: &str, values: &[(&str, &str)]) -> String {
    let template = prompt_text(file);
    SLOT.replace_all(&template, |slot: &Captures| {
        values.iter().find(|(name, _)| *name == &slot[1]).map_or_else(|| slot[0].to_string(), |(_, value)| value.to_string())
    })
    .into_owned()
}

/// What installed plugins add to a teammate's brief (`plugin_published::agent_context`).
#[derive(Default, Clone)]
pub struct PluginContext {
    /// How it hands work on, in place of its threads section; none leaves
    /// threads. Only the ones that reach how its threads start count
    /// (`HandOff::reaches`): a teammate that starts threads itself (`auto`)
    /// keeps its threads section unless a plugin opted it in ([brief]).
    pub hand_off: Vec<crate::plugin_published::HandOff>,
    /// Sections added after the rest.
    pub extra: Vec<String>,
}

impl PluginContext {
    /// What the plugins that are on add for a teammate in [workspace_dir]. One
    /// whose [hand_off] setting is `threads` is given no plugin hand-off. One
    /// set to `issues` (or unset) is given them all, and [brief] keeps the ones
    /// that reach how its threads start: an `auto` teammate, even one set to
    /// `issues`, stays on threads unless an entry opts it in with
    /// `threadStart: ["auto"]`.
    pub fn read(data_root: &Path, workspace_dir: &Path, hand_off: &str) -> PluginContext {
        let (by_plugin, extra) = crate::plugin_published::agent_context(data_root, &workspace_dir.to_string_lossy(), "teammate");
        PluginContext { hand_off: if hand_off == "threads" { Vec::new() } else { by_plugin }, extra }
    }
}

const SLATE_KIT: &str = "slate-kit";

const THREAD_FENCE: &str = "commandslate-thread";

/// What a brief is written from.
pub struct BriefInput<'a> {
    pub name: &'a str,
    pub intent: &'a str,
    pub may_do: &'a str,
    pub style: &'a str,
    /// Its own repos; none means the whole workspace.
    pub folders: &'a [String],
    /// Every folder of the workspace; the ones not its own are read-only.
    pub workspace_folders: &'a [String],
    /// The repo names it may start a thread on.
    pub repos: &'a [String],
    pub scratch: &'a str,
    pub edits: bool,
    pub thread_start: &'a str,
    /// What installed plugins add, a hand-off among it.
    pub plugins: &'a PluginContext,
    /// Its launch has CommandSlateMCP's show_in_chat.
    pub can_show: bool,
    /// Its MEMORY.md; None leaves the section out.
    pub memory: Option<&'a crate::team_memory::Memory>,
    /// Its launch has the `remember` tool: its own chat, with CommandSlateMCP.
    pub can_remember: bool,
    /// The rest of the team as it may ask them, "Carlos (scoper)"; empty when
    /// it has no `message_teammate` (an outside agent's chat, or no CommandSlateMCP).
    pub teammates: &'a [String],
}

/// The memory section: MEMORY.md as it is now, and how to change it.
fn memory_brief(memory: &crate::team_memory::Memory, can_remember: bool) -> String {
    let shown = |text: &str| if text.trim().is_empty() { "(empty)".to_string() } else { text.to_string() };
    let how = render(if can_remember { "brief/memory_tool" } else { "brief/memory_read_only" }, &[]);
    render("brief/memory", &[("memory_path", &memory.memory_path), ("how", &how), ("memory", &shown(&memory.memory))])
}

fn leaf(folder: &str) -> &str {
    folder.split(['\\', '/']).rfind(|part| !part.is_empty()).unwrap_or(folder)
}

/// The ways of working every teammate is briefed on: its title, its command,
/// and the prompts of its triggers and instructions.
const BUILT_IN_SKILLS: [(&str, &str, &str, &str); 2] = [
    ("Deep dive", "deep-dive", "skills/deep_dive_triggers", "skills/deep_dive"),
    ("Brainstorm", "brainstorm", "skills/brainstorm_triggers", "skills/brainstorm"),
];

fn skills_brief() -> String {
    let mut out = format!("{}\n", render("skills/intro", &[]));
    for (title, command, triggers, instructions) in BUILT_IN_SKILLS {
        let entry = render(
            "skills/entry",
            &[
                ("title", title),
                ("command", command),
                ("triggers", &prompt_text(source(triggers))),
                ("instructions", &prompt_text(source(instructions))),
            ],
        );
        out.push_str(&format!("\n{entry}\n"));
    }
    out.trim_end().to_string()
}

/// The builders' names among [teammates], as `BriefInput::teammates` words
/// them ("Bob (builder)").
fn builders_of(teammates: &[String]) -> Vec<&str> {
    teammates.iter().filter_map(|t| t.strip_suffix(" (builder)")).map(str::trim).filter(|n| !n.is_empty()).collect()
}

/// A teammate's brief, with no worktrees, no pages server and no
/// publishing: an editing teammate's repos wait on a worktree, so each is
/// named as read-only for now.
pub fn brief(input: &BriefInput) -> String {
    let repo_line = |folder: &String| {
        let key = if input.edits { "brief/repo_line_pending" } else { "brief/repo_line_plain" };
        render(key, &[("repo", leaf(folder)), ("path", folder)])
    };
    let others: Vec<&str> = input.workspace_folders.iter().filter(|f| !input.folders.contains(f)).map(String::as_str).collect();
    let by_reach = |edits: &'static str, reads: &'static str| if input.edits { edits } else { reads };

    let repos = if input.folders.is_empty() {
        render(by_reach("brief/where_no_repos", "brief/where_no_repos_read_only"), &[])
    } else {
        let lines: Vec<String> = input.folders.iter().map(repo_line).collect();
        render(by_reach("brief/where_repos", "brief/where_repos_read_only"), &[("repos", &lines.join("\n"))])
    };
    let workspace_folders = if others.is_empty() {
        String::new()
    } else {
        let key = if input.folders.is_empty() { "brief/where_workspace_folders" } else { "brief/where_workspace_folders_read_only" };
        render(key, &[("folders", &others.join(", "))])
    };
    let scratch_folder = render("brief/scratch_folder", &[("scratch", input.scratch)]);
    let kit = format!("{}/{SLATE_KIT}", input.scratch);
    let core_threads = || {
        if input.thread_start == "never" {
            render("brief/threads_never", &[])
        } else if input.repos.is_empty() {
            String::new()
        } else {
            let how = if input.thread_start == "auto" { "brief/threads_auto" } else { "brief/threads_propose" };
            render("brief/threads", &[("fence", THREAD_FENCE), ("repos", &input.repos.join(", ")), ("how", &render(how, &[]))])
        }
    };
    // The plugin hand-offs meant for this teammate (`HandOff::reaches`).
    let taken: Vec<&str> = input.plugins.hand_off.iter().filter(|h| h.reaches(input.thread_start)).map(|h| h.text.as_str()).collect();
    // A teammate that starts threads itself keeps its threads section: a
    // hand-off that did not opt it in never replaces it, or a builder files
    // tickets in place of building. The plugin's tools stay; it files one
    // when asked. One that opted it in hands work on the plugin's way, and
    // the work then runs on a coordinator thread of the teammate's own.
    let threads = if input.thread_start == "auto" {
        let core = core_threads();
        if !taken.is_empty() {
            format!("{}\n\n{}", taken.join("\n\n"), render("brief/ticket_then_coordinator", &[]))
        } else if core.is_empty() || input.plugins.hand_off.is_empty() {
            core
        } else {
            format!("{core}\n\n{}", render("brief/tickets_on_request", &[]))
        }
    } else if !taken.is_empty() {
        taken.join("\n\n")
    } else {
        core_threads()
    };

    let mut parts = vec![render("brief/intro", &[("name", input.name)]), render("brief/job", &[("intent", input.intent.trim())])];
    if !input.may_do.trim().is_empty() {
        parts.push(render("brief/may_do", &[("may_do", input.may_do.trim())]));
    }
    if !input.style.trim().is_empty() {
        parts.push(render("brief/style", &[("style", input.style.trim())]));
    }
    if let Some(memory) = input.memory {
        parts.push(memory_brief(memory, input.can_remember));
    }
    parts.push(render("brief/where", &[("repos", &repos), ("workspace_folders", &workspace_folders), ("scratch_folder", &scratch_folder)]));
    if input.edits {
        parts.push(render("brief/git", &[]));
    }
    parts.push(render("brief/web", &[]));
    parts.push(render("brief/pages", &[("kit", &kit), ("served", "")]));
    if input.can_show {
        parts.push(render("brief/show", &[]));
    }
    if !threads.is_empty() {
        parts.push(threads);
        // Built through a thread, so only a teammate that may start one and
        // whose brief carries the core threads section (no plugin hand-off
        // took its place).
        if taken.is_empty() && input.thread_start != "never" {
            parts.push(render("brief/mods", &[]));
        }
    }
    if !input.teammates.is_empty() {
        parts.push(render("brief/teammates", &[("teammates", &input.teammates.join(", "))]));
    }
    // One that hands work on as a ticket, with a builder on the team, sends
    // the developer through the filed ticket's Pass to <builder> rather than
    // handing the work to the builder before the ticket exists.
    let builders = builders_of(input.teammates);
    if !taken.is_empty() && input.thread_start != "auto" && !builders.is_empty() {
        parts.push(render("brief/ticket_to_builder", &[("builders", &builders.join(", "))]));
    }
    parts.extend(input.plugins.extra.iter().cloned());
    parts.push(skills_brief());
    parts.push(render("brief/reply", &[]));
    parts.join("\n\n")
}

const CLAUDE_TOOLS: &str = "Read,Grep,Glob,Edit,Write,NotebookEdit,Bash,TodoWrite,WebSearch,WebFetch";

/// What a
/// teammate given CommandSlateMCP may call with nobody to ask.
/// The thread tools' channel answers only about the threads it started,
/// `open_pull_request` pushes nothing without the operator's yes, the pull
/// request reads are read-only, `remember` writes only its own memory, and
/// `message_teammate` only puts a turn to a teammate the engine lets it ask.
const MCP_TOOLS: &str = "mcp__commandslate-mcp__show_in_chat,mcp__commandslate-mcp__watch_threads,mcp__commandslate-mcp__message_thread,mcp__commandslate-mcp__start_thread,mcp__commandslate-mcp__message_teammate,mcp__commandslate-mcp__open_pull_request,mcp__commandslate-mcp__pull_requests,mcp__commandslate-mcp__pull_request_log,mcp__commandslate-mcp__pull_request_failures,mcp__commandslate-mcp__remember";

/// Where a teammate's tool off the allow list is asked about: the engine's
/// pipe, which goes through on full access and is an approval in its chat
/// otherwise. A deny rule refuses before it is asked.
const PERMISSION_PROMPT: &str = "stdio";

/// A teammate's Claude args; [mcp_config] is the teammate server's
/// `--mcp-config` file, when there is one, and [plugin_tools] the installed
/// plugins' tools it offers a teammate, callable as freely as its own. [folders]
/// go last: `--add-dir` takes every token after it.
#[allow(clippy::too_many_arguments)]
pub fn claude_args(
    brief: &str,
    model: Option<&str>,
    effort: Option<&str>,
    resume: Option<&str>,
    settings: &str,
    folders: &[String],
    mcp_config: Option<&str>,
    plugin_tools: &[String],
) -> Vec<String> {
    let allowed = match mcp_config {
        Some(_) => std::iter::once(format!("{CLAUDE_TOOLS},{MCP_TOOLS}"))
            .chain(plugin_tools.iter().map(|t| format!("mcp__commandslate-mcp__{t}")))
            .collect::<Vec<_>>()
            .join(","),
        None => CLAUDE_TOOLS.to_string(),
    };
    let mut args: Vec<String> =
        ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--include-partial-messages", "--verbose"].map(String::from).into();
    // A flag with no value is left out.
    let flags = [
        ("--model", model),
        ("--effort", effort),
        ("--append-system-prompt", Some(brief)),
        // Only what the launch names: no MCP server from the operator's config.
        ("--strict-mcp-config", None),
        // Except the workspace server in teammate mode.
        ("--mcp-config", mcp_config),
        ("--tools", Some(CLAUDE_TOOLS)),
        ("--allowedTools", Some(allowed.as_str())),
        ("--permission-mode", Some("default")),
        ("--permission-prompt-tool", Some(PERMISSION_PROMPT)),
        ("--settings", Some(settings)),
        ("--resume", resume),
    ];
    for (name, value) in flags {
        match value.filter(|v| !v.is_empty()) {
            Some(value) => args.extend([name.to_string(), value.to_string()]),
            None if name == "--strict-mcp-config" => args.push(name.to_string()),
            None => {}
        }
    }
    if !folders.is_empty() {
        args.push("--add-dir".into());
        args.extend(folders.iter().cloned());
    }
    args
}

/// A path as the CLI's `//`-anchored pattern, with
/// a Windows drive in POSIX form (`C:\Users\a` is `//c/Users/a`).
fn absolute_pattern(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    let bytes = s.as_bytes();
    let drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && (bytes.len() == 2 || bytes[2] == b'/');
    if drive {
        s = format!("{}{}", s[..1].to_lowercase(), &s[2..]);
    } else if let Some(rest) = s.strip_prefix('/') {
        s = rest.to_string();
    }
    format!("//{s}")
}

/// No push, on every harness with deny rules.
const GIT_PUSH_RULE: &str = "Bash(git push:*)";

/// A teammate's Claude settings on no base: no edit under any of
/// [read_only_folders], and no push, since nothing a teammate does leaves
/// this machine. [allowed] are the workspace's tools allowed for good.
pub fn claude_settings(read_only_folders: &[String], allowed: &[String]) -> String {
    let mut deny: Vec<String> =
        read_only_folders.iter().filter(|root| !root.is_empty()).map(|root| format!("Edit({}/**)", absolute_pattern(root))).collect();
    deny.push(GIT_PUSH_RULE.into());
    let mut permissions = json!({"deny": deny});
    if !allowed.is_empty() {
        permissions["allow"] = json!(allowed);
    }
    dart_json_indented(&json!({"permissions": permissions}))
}

/// The folders that exist, spelled as the disk spells them, each
/// once whatever its case.
fn on_disk(folders: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    folders
        .iter()
        .filter_map(|folder| fs::canonicalize(folder).ok())
        .filter(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned())
        .filter(|real| seen.insert(real.to_lowercase()))
        .collect()
}

/// The workspace folders that are not [own],
/// compared without case. None when it has no repos of its own.
pub fn read_only_others(own: &[String], workspace: &[String]) -> Vec<String> {
    if own.is_empty() {
        return Vec::new();
    }
    let mine: HashSet<String> = own.iter().map(|f| f.to_lowercase()).collect();
    workspace.iter().filter(|f| !mine.contains(&f.to_lowercase())).cloned().collect()
}

fn teammate_dir(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    workspace_dir.join("team").join(teammate_id)
}

/// Where the files attached to a teammate's turns are copied: under its
/// scratch folder, its chat's working directory.
pub fn attachments_dir(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    teammate_dir(workspace_dir, teammate_id).join("scratch").join("attachments")
}

/// The repos [record] ticked as its own; none means the whole workspace.
fn ticked_folders(record: &Map<String, Value>) -> Vec<String> {
    record.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}

/// Where [record]'s skills are found (tskill1): the `.claude`, `.agents`
/// and the rest of its own repos (else the workspace's folders) and of the
/// operator's ambient homes, as a thread's are.
pub fn skill_places(workspace_dir: &Path, record: &Map<String, Value>, workspace_folders: &[String]) -> crate::skills::Places {
    let ticked = ticked_folders(record);
    let folders = on_disk(if ticked.is_empty() { workspace_folders } else { &ticked });
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    crate::skills::Places {
        folders: folders.into_iter().map(PathBuf::from).collect(),
        thread_dir: teammate_dir(workspace_dir, id),
        home: crate::skills::home_dir(),
        claude_homes: crate::skills::ambient_claude_homes(),
        codex_homes: crate::skills::ambient_codex_homes(),
        grok_home: crate::skills::ambient_grok_home(),
    }
}

/// The provider [crate::skills::dispatch] is given for a teammate: none
/// loads a skill itself, so every skill goes as a pointer to its SKILL.md.
/// Its Claude Code has no Skill tool, and its Read reaches any path.
pub const SKILL_POINTER: &str = "teammate";

/// A command opening [text], `/name` and what follows; None for ordinary words.
pub(crate) fn leading_command(text: &str) -> Option<(&str, &str)> {
    let rest = text.strip_prefix('/')?;
    let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
    let (name, after) = rest.split_at(end);
    let mut chars = name.chars();
    let valid = chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'));
    valid.then_some((name, after))
}

/// Whether [text] holds a command or a skill [command_text] would rewrite,
/// before any skills folder is scanned.
pub fn names_a_command(text: &str) -> bool {
    leading_command(text).is_some() || crate::skills::mentions_any(text)
}

/// The operator's words as a teammate's agent gets them (tskill1): a
/// leading `/deep-dive` or `/brainstorm` names the skill its brief holds, a
/// leading `/name` of one of [skills] is taken as `$name`, and every `$name`
/// is pointed at its SKILL.md. Its CLI never gets a slash it does not know.
pub fn command_text(text: &str, skills: &[crate::skills::Skill], places: &crate::skills::Places) -> String {
    let text = match leading_command(text) {
        Some((name, after)) => {
            let built_in = BUILT_IN_SKILLS.iter().find(|(_, command, _, _)| command.eq_ignore_ascii_case(name));
            if let Some((title, command, _, _)) = built_in {
                let said = render("skills/invoked", &[("title", title), ("command", command)]);
                return format!("{}\n\n{}", said.trim_end(), after.trim()).trim_end().to_string();
            }
            let skill = skills.iter().any(|s| s.user_invocable && (s.name == name || s.skill == name));
            if skill {
                format!("${name}{after}")
            } else {
                text.to_string()
            }
        }
        None => text.to_string(),
    };
    crate::skills::dispatch(&text, SKILL_POINTER, skills, places)
}

fn sessions_file(workspace_dir: &Path, teammate_id: &str) -> PathBuf {
    teammate_dir(workspace_dir, teammate_id).join("sessions.json")
}

fn read_sessions(workspace_dir: &Path, teammate_id: &str) -> Map<String, Value> {
    fs::read_to_string(sessions_file(workspace_dir, teammate_id))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// The conversation to resume on [provider].
pub fn stored_session(workspace_dir: &Path, teammate_id: &str, provider: &str) -> Option<String> {
    read_sessions(workspace_dir, teammate_id).get(provider)?.as_str().filter(|id| !id.is_empty()).map(String::from)
}

/// Writes a teammate's session; None forgets it.
pub fn store_session(workspace_dir: &Path, teammate_id: &str, provider: &str, session: Option<&str>) {
    let mut all = read_sessions(workspace_dir, teammate_id);
    match session {
        Some(id) => all.insert(provider.to_string(), json!(id)),
        None => all.remove(provider),
    };
    let _ = write_file(&sessions_file(workspace_dir, teammate_id), &dart_json(&Value::Object(all)));
}

/// The harnesses a teammate's chat runs on.
pub const HARNESSES: [&str; 4] = ["claude", "codex", "grok", "antigravity"];

/// A teammate's chat on [provider]: its session key and its transcript.
pub fn chat_on(workspace_dir: &Path, teammate_id: &str, provider: &str) -> ChatTarget {
    ChatTarget { thread_id: crate::team::chat_instance_id(teammate_id), thread_dir: workspace_dir.to_path_buf(), provider: provider.into() }
}

/// One thing said in a teammate's conversation, on the agent that heard it.
pub struct Said {
    /// Epoch ms.
    pub at: i64,
    pub provider: &'static str,
    pub kind: Kind,
    pub text: String,
}

/// What the operator, the board and teammate [teammate_id] said, on every
/// agent it ran on, oldest first.
pub fn conversation(workspace_dir: &Path, teammate_id: &str) -> Vec<Said> {
    let mut said = Vec::new();
    for provider in HARNESSES {
        let file = chat_on(workspace_dir, teammate_id, provider).transcript();
        let Ok(text) = fs::read_to_string(file) else { continue };
        let Some(chat) = crate::team::project_desk_chat(provider, &text, None, Vec::new()) else { continue };
        for m in chat.messages {
            if matches!(m.kind, Kind::User | Kind::Relay | Kind::Assistant) {
                said.push(Said { at: m.at, provider, kind: m.kind, text: m.text });
            }
        }
    }
    said.sort_by_key(|s| s.at);
    said
}

/// The hand-over brief a turn to [provider] carries ahead of the operator's
/// words (tbar1): what [said], oldest first, holds since that agent last
/// replied, all of it when it never did, cut to its newest part as a
/// rewind's replay is. None when no other agent heard any of it, so the
/// agent's own conversation already holds it.
pub fn hand_over(provider: &str, said: &[Said]) -> Option<String> {
    let heard = said.iter().rposition(|s| s.provider == provider && s.kind == Kind::Assistant).map_or(0, |at| at + 1);
    let missed = &said[heard..];
    if missed.iter().all(|s| s.provider == provider) {
        return None;
    }
    let turns: Vec<(&str, &str)> = missed
        .iter()
        .map(|s| {
            let role = match s.kind {
                Kind::User => "Operator",
                Kind::Assistant => providers::get(s.provider).map_or(s.provider, |p| p.name),
                _ => "Board",
            };
            (role, s.text.as_str())
        })
        .collect();
    let transcript = crate::rewind::hand_off_transcript(&turns, crate::rewind::REPLAY_MAX_CHARS);
    (!transcript.is_empty()).then(|| render("hand_over", &[("transcript", &transcript)]))
}

/// [hand_over] for teammate [teammate_id]'s next turn to [provider], read
/// from its transcripts. Nothing is read while it has run on no other agent.
pub fn hand_over_to(workspace_dir: &Path, teammate_id: &str, provider: &str) -> Option<String> {
    let elsewhere = HARNESSES
        .iter()
        .filter(|p| **p != provider)
        .any(|p| fs::metadata(chat_on(workspace_dir, teammate_id, p).transcript()).is_ok_and(|m| m.len() > 0));
    if !elsewhere {
        return None;
    }
    hand_over(provider, &conversation(workspace_dir, teammate_id))
}

/// Starts teammate [teammate_id]'s conversation over (tbar1): its transcript
/// emptied on every agent and every session it would resume forgotten, and the
/// files it showed removed. Its scratch folder and its record are not touched.
pub fn clear(workspace_dir: &Path, teammate_id: &str) -> Result<(), String> {
    for provider in HARNESSES {
        let file = chat_on(workspace_dir, teammate_id, provider).transcript();
        // Emptied, not removed, as a thread's is.
        if file.exists() {
            fs::write(&file, "").map_err(|e| format!("transcript: {e}"))?;
        }
    }
    let sessions = sessions_file(workspace_dir, teammate_id);
    if sessions.exists() {
        write_file(&sessions, &dart_json(&json!({}))).map_err(|(_, e)| e)?;
    }
    // The files that chat showed: no card is left to open them.
    let _ = fs::remove_dir_all(teammate_dir(workspace_dir, teammate_id).join(crate::mcp_server::chat_files::SHOWN_DIR));
    Ok(())
}

/// Whether [provider] itself holds a teammate to read-only: Claude Code by
/// its deny rules, Codex by its sandbox. Grok and Antigravity, as they are
/// started here, are only told, by the brief (operator call: a read-only
/// teammate may run on them on those terms).
pub fn holds_read_only(provider: &str) -> bool {
    matches!(provider, "claude" | "codex")
}

/// Why a teammate on [provider] cannot be started, in the operator's words;
/// None when it can. Every harness runs one, read-only or not: where the
/// harness cannot hold it to read-only ([holds_read_only]), its brief asks.
pub fn refusal(provider: &str, _edits: bool) -> Option<String> {
    (providers::get(provider).is_none() || !HARNESSES.contains(&provider)).then(|| format!("A teammate can't run on {provider}."))
}

/// Whether [record] may edit, by its role or what it may do.
pub fn record_edits(record: &Map<String, Value>) -> bool {
    let text = |key: &str| record.get(key).and_then(Value::as_str).unwrap_or_default();
    can_edit(record.get("role").and_then(Value::as_str), text("mayDo"))
}

/// What every harness starts a teammate with: its scratch folder, the
/// folders it may only read, its brief, and the teammate server.
struct Setup {
    id: String,
    provider: &'static providers::Provider,
    executable: String,
    dir: PathBuf,
    scratch: String,
    read_only: Vec<String>,
    brief: String,
    /// Claude Code's `--mcp-config` file.
    claude_mcp: Option<String>,
    /// The same server for the other harnesses.
    server: Option<crate::chat_mcp::Server>,
    /// The installed plugins' tools that server offers a teammate.
    plugin_tools: Vec<String>,
    model: Option<String>,
    effort: Option<String>,
}

/// [Setup] for [record]'s chat on [provider]. [workspace_folders] are the
/// workspace's own, as `workspaces.json` has them. [plugins] is what installed
/// plugins add to the brief, a hand-off in place of the thread block. [server] is
/// CommandSlateMCP's working launch and the data root, for the
/// teammate server with show_in_chat the app gives a teammate.
/// Refused for a harness that cannot run a teammate.
fn setup(
    workspace_dir: &Path,
    record: &Map<String, Value>,
    provider: &str,
    workspace_folders: &[String],
    plugins: &PluginContext,
    server: Option<(&Path, &crate::chat_mcp::ServerLaunch)>,
) -> Result<Setup, String> {
    let text = |key: &str| record.get(key).and_then(Value::as_str).unwrap_or_default();
    let id = text("id");
    let edits = record_edits(record);
    if let Some(why) = refusal(provider, edits) {
        return Err(why);
    }
    let provider = providers::get(provider).ok_or_else(|| format!("A teammate can't run on {provider}."))?;
    let executable = provider.resolve().ok_or_else(|| format!("{} is not installed on this machine", provider.name))?;

    let ticked = ticked_folders(record);
    let own = on_disk(&ticked);
    let workspace = on_disk(workspace_folders);

    // With no worktree cut here, its own checkouts are read-only too.
    let checkouts = if ticked.is_empty() { workspace.clone() } else { own.clone() };
    let mut read_only = checkouts.clone();
    if !ticked.is_empty() {
        read_only.extend(read_only_others(&own, &workspace));
    }

    let dir = teammate_dir(workspace_dir, id);
    let scratch = dir.join("scratch");
    fs::create_dir_all(&scratch).map_err(|e| format!("scratch folder: {e}"))?;
    // Spelled as the disk spells it, which is what a sandbox matches on.
    let scratch = fs::canonicalize(&scratch).unwrap_or(scratch);

    let named = if ticked.is_empty() { workspace_folders } else { ticked.as_slice() };
    let repos: Vec<String> = named.iter().map(|f| leaf(f).to_string()).collect();
    let scratch_path = scratch.to_string_lossy().into_owned();
    // A config that cannot be written leaves the chat without the server, not unstarted.
    let (claude_mcp, mcp_server) = match server {
        Some((data_root, launch)) if provider.id == "claude" => {
            let file = dir.join("mcp.json");
            let written = crate::chat_mcp::teammate_config(&file, launch, data_root, workspace_dir, id, &workspace);
            (written.ok(), None)
        }
        Some((data_root, launch)) => {
            let server = crate::chat_mcp::teammate_server(launch, data_root, workspace_dir, id, &workspace);
            (None, Some(server))
        }
        None => (None, None),
    };
    let can_show = claude_mcp.is_some() || mcp_server.is_some();
    let plugin_tools = match server {
        Some((data_root, _)) if can_show => crate::mcp_server::plugin_tools::names_for(data_root, "teammate"),
        _ => Vec::new(),
    };
    // Unreadable memory leaves the section out rather than the chat unstarted.
    let memory = crate::team_memory::read(workspace_dir, id).ok();
    let own_chat = crate::team::scope_of(id).1.is_none();
    // Who it may hand work to: only its own chat has message_teammate.
    let teammates: Vec<String> = if can_show && own_chat {
        crate::team_store::records(workspace_dir)
            .unwrap_or_default()
            .iter()
            .filter_map(Value::as_object)
            .filter(|t| t.get("id").and_then(Value::as_str) != Some(id))
            .map(|t| {
                let said = |k: &str| t.get(k).and_then(Value::as_str).map(str::trim).unwrap_or_default();
                if said("role").is_empty() {
                    said("name").to_string()
                } else {
                    format!("{} ({})", said("name"), said("role"))
                }
            })
            .collect()
    } else {
        Vec::new()
    };
    let brief = brief(&BriefInput {
        teammates: &teammates,
        memory: memory.as_ref(),
        can_remember: can_show && own_chat,
        name: text("name"),
        intent: text("intent"),
        may_do: text("mayDo"),
        style: text("style"),
        folders: if edits { &checkouts } else { &own },
        workspace_folders: &workspace,
        repos: &repos,
        scratch: &scratch_path,
        edits,
        thread_start: record.get("threadStart").and_then(Value::as_str).unwrap_or("propose"),
        plugins,
        can_show,
    });
    let optional = |key: &str| record.get(key).and_then(Value::as_str).filter(|v| !v.is_empty()).map(String::from);
    Ok(Setup {
        id: id.to_string(),
        provider,
        executable: executable.to_string_lossy().into_owned(),
        dir,
        scratch: scratch_path,
        read_only,
        brief,
        claude_mcp,
        server: mcp_server,
        plugin_tools,
        model: optional("model"),
        effort: optional("effort"),
    })
}

/// What starts [record]'s chat on [provider] when it is one process for
/// every turn (Claude Code, Codex): its scratch folder as the working
/// directory, the repos it reaches read-only, and the brief. Refused when
/// the read-only rules cannot be written: a launch without them could edit
/// a checkout. Grok and Antigravity start a process per turn: see [turn].
#[allow(clippy::too_many_arguments)]
pub fn launch(
    data_root: &Path,
    workspace_dir: &Path,
    record: &Map<String, Value>,
    provider: &str,
    workspace_folders: &[String],
    plugins: &PluginContext,
    server: Option<&crate::chat_mcp::ServerLaunch>,
) -> Result<Launch, String> {
    let with = server.map(|launch| (data_root, launch));
    let s = setup(workspace_dir, record, provider, workspace_folders, plugins, with)?;
    match s.provider.id {
        "claude" => claude_launch(data_root, workspace_dir, s),
        "codex" => {
            // The account's slot is its home, as a thread's Codex chat's is.
            let account = crate::harness_account_hub::launch_account(data_root, "codex", workspace_dir, &crate::team::chat_instance_id(&s.id), None);
            let config = account
                .home
                .clone()
                .map(PathBuf::from)
                .or_else(crate::codex_ask::codex_home)
                .and_then(|home| fs::read_to_string(home.join("config.toml")).ok())
                .unwrap_or_default();
            let status = |path: &str| crate::folder_trust::status_of(data_root, path);
            let mut launch = codex_launch(workspace_dir, s, &config, &status);
            if let Some(home) = &account.home {
                launch.env.push(("CODEX_HOME".to_string(), home.clone()));
            }
            launch.account = Some((account.slot, account.home.unwrap_or_default()));
            Ok(launch)
        }
        other => Err(format!("a {other} teammate takes a process per turn")),
    }
}

fn claude_launch(data_root: &Path, workspace_dir: &Path, s: Setup) -> Result<Launch, String> {
    let settings = s.dir.join("claude-settings.json");
    let allowed: Vec<String> = crate::tool_approvals::stored(workspace_dir).into_iter().collect();
    let body = claude_settings(&s.read_only, &allowed);
    if fs::read_to_string(&settings).ok().as_deref() != Some(body.as_str()) {
        fs::write(&settings, &body).map_err(|e| format!("read-only rules: {e}"))?;
    }
    // On the account its chat is pinned to, as a thread's is; a conversation
    // no account home has any more starts anew, unannounced.
    let session = stored_session(workspace_dir, &s.id, "claude");
    let account =
        crate::harness_account_hub::launch_account(data_root, "claude", workspace_dir, &crate::team::chat_instance_id(&s.id), session.as_deref());
    let resume = account.resume;
    Ok(Launch {
        executable: crate::thread_chat::claude_executable(s.executable, &crate::settings::claude_prefs(data_root))?,
        args: claude_args(
            &s.brief,
            s.model.as_deref(),
            s.effort.as_deref(),
            resume.as_deref(),
            &settings.to_string_lossy(),
            &s.read_only,
            s.claude_mcp.as_deref(),
            &s.plugin_tools,
        ),
        cwd: s.scratch,
        env: account.env,
        account: Some((account.slot, account.home.unwrap_or_default())),
        ..Launch::default()
    })
}

/// The Codex profile a teammate runs under: everything readable, only its
/// scratch folder (the working directory) writable, and no network, so
/// nothing it does leaves this machine, `git push` included.
pub const CODEX_PROFILE: &str =
    r#"permissions.teammate={ extends = ":workspace", filesystem = { ":workspace_roots" = { "." = "write" } }, network = { enabled = false } }"#;

/// `codex app-server` for a teammate: the sandbox profile, its scratch
/// folder trusted (Codex refuses commands in an untrusted one), the model
/// pick, and the teammate server. The conversation and the approval
/// policy (never: nobody is asked) go over its pipe, and the brief ahead
/// of the first words of a new conversation.
pub fn codex_args(
    model: Option<&str>,
    effort: Option<&str>,
    trust: Vec<String>,
    server: Option<(&crate::chat_mcp::Server, i64)>,
) -> (Vec<String>, Vec<(String, String)>) {
    let mut args: Vec<String> = ["app-server", "-c", r#"default_permissions="teammate""#, "-c", CODEX_PROFILE].map(String::from).into();
    for (key, value) in [("model", model), ("model_reasoning_effort", effort)] {
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            args.extend(["-c".into(), format!("{key}={}", crate::chat_mcp::toml_str(value))]);
        }
    }
    args.extend(trust);
    let mut env = Vec::new();
    if let Some((server, seconds)) = server {
        let (config, variables) = crate::chat_mcp::codex_config(server, seconds);
        args.extend(config);
        env = variables;
    }
    (args, env)
}

fn codex_launch(workspace_dir: &Path, s: Setup, config: &str, status: &dyn Fn(&str) -> crate::folder_trust::Status) -> Launch {
    let trust = crate::thread_chat::codex_trust(config, &[&s.scratch], status);
    let seconds = crate::chat_mcp::tool_seconds(workspace_dir);
    let (args, env) = codex_args(s.model.as_deref(), s.effort.as_deref(), trust, s.server.as_ref().map(|server| (server, seconds)));
    let resumed = stored_session(workspace_dir, &s.id, "codex").is_some();
    Launch { executable: s.executable, args, cwd: s.scratch, env, briefing: (!resumed).then_some(s.brief), ..Launch::default() }
}

/// One turn of a teammate on Grok or Antigravity: its process, the Grok
/// session it runs in, or what Antigravity's driver sends.
pub struct Turn {
    pub launch: Launch,
    pub session: Option<String>,
    pub plan: Option<crate::antigravity_chat::Plan>,
}

/// What [record]'s next turn on a per-turn harness starts with, carrying
/// [prompt]. [target] is the teammate's chat, whose home the harness keeps
/// its conversations in.
#[allow(clippy::too_many_arguments)]
pub fn turn(
    data_root: &Path,
    workspace_dir: &Path,
    target: &crate::threads::ChatTarget,
    record: &Map<String, Value>,
    workspace_folders: &[String],
    plugins: &PluginContext,
    server: Option<&crate::chat_mcp::ServerLaunch>,
    prompt: &str,
) -> Result<Turn, String> {
    let with = server.map(|launch| (data_root, launch));
    let s = setup(workspace_dir, record, &target.provider, workspace_folders, plugins, with)?;
    // Each turn starts on the account the chat is pinned to now.
    let account = crate::harness_account_hub::launch_account(data_root, s.provider.id, workspace_dir, &target.thread_id, None);
    let slot_home = account.home.as_deref().map(Path::new);
    match s.provider.id {
        "grok" => {
            let folders: Vec<String> = std::iter::once(s.scratch.clone()).chain(s.read_only.iter().cloned()).collect();
            let seconds = crate::chat_mcp::tool_seconds(workspace_dir);
            let home = crate::grok_home::prepare(data_root, target, &folders, s.server.as_ref(), &[], seconds, slot_home)?;
            let resumed = stored_session(workspace_dir, &s.id, "grok").filter(|session| crate::grok_home::has_session(target, session));
            let (args, session) = grok_args(&s.brief, prompt, s.model.as_deref(), s.effort.as_deref(), &s.scratch, resumed);
            let env = vec![(crate::grok_home::HOME_VARIABLE.to_string(), home)];
            let launch = Launch { executable: s.executable, args, cwd: s.scratch, env, ..Launch::default() };
            Ok(Turn { launch, session: Some(session), plan: None })
        }
        "antigravity" => {
            let home = crate::antigravity_home::prepare(target, slot_home)?;
            let resume = stored_session(workspace_dir, &s.id, "antigravity").filter(|session| crate::antigravity_home::has_session(target, session));
            let args = antigravity_args(&home, &s.read_only);
            let plan = crate::antigravity_chat::Plan {
                model: s.model.clone(),
                effort: s.effort.clone(),
                cwd: s.scratch.clone(),
                others: s.read_only.clone(),
                servers: crate::antigravity_home::mcp_servers(s.server.as_ref(), &[]),
                resume,
                words: prompt.to_string(),
                briefed: crate::thread_chat::briefed_turn(Some(s.brief.clone()), prompt),
                added: None,
            };
            let launch = Launch { executable: s.executable, args, cwd: s.scratch, ..Launch::default() };
            Ok(Turn { launch, session: None, plan: Some(plan) })
        }
        other => Err(format!("a {other} teammate is one process for every turn")),
    }
}

/// `grok -p` for one teammate turn: the brief appended to its system prompt
/// on every turn, `git push` denied, its scratch folder the working
/// directory, resuming [resumed] or naming a new session, which is returned.
/// `--always-approve` as for a thread: nobody is asked over the turn's pipe.
pub fn grok_args(
    brief: &str,
    prompt: &str,
    model: Option<&str>,
    effort: Option<&str>,
    scratch: &str,
    resumed: Option<String>,
) -> (Vec<String>, String) {
    let mut args: Vec<String> = ["-p", prompt, "--no-auto-update", "--always-approve", "--output-format", "streaming-json"].map(String::from).into();
    for (flag, value) in [("--model", model), ("--reasoning-effort", effort)] {
        if let Some(value) = value.filter(|v| !v.is_empty()) {
            args.extend([flag.to_string(), value.to_string()]);
        }
    }
    args.extend(["--rules".into(), brief.to_string()]);
    args.extend(["--deny".into(), GIT_PUSH_RULE.into()]);
    args.extend(["--cwd".into(), scratch.to_string()]);
    let session = match resumed {
        Some(session) => {
            args.extend(["--resume".into(), session.clone()]);
            session
        }
        None => {
            let session = crate::thread_chat::new_session_id();
            args.extend(["--session-id".into(), session.clone()]);
            session
        }
    };
    (args, session)
}

/// `agy acp` for one teammate turn, in its own Gemini folder [home], with
/// the folders it reaches beside its scratch folder. Antigravity has no
/// deny rule to refuse `git push` with: its brief says not to.
pub fn antigravity_args(home: &str, read_only: &[String]) -> Vec<String> {
    let mut args: Vec<String> = ["acp", "--dangerously-skip-permissions", crate::antigravity_home::HOME_FLAG, home].map(String::from).into();
    for other in read_only {
        args.extend(["--add-dir".to_string(), other.clone()]);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_teammates_attachments_are_copied_under_its_scratch_folder() {
        let dir = std::env::temp_dir().join(format!("cs-teammate-attach-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let shot = dir.join("shot.png");
        fs::write(&shot, b"png").unwrap();
        let into = attachments_dir(&dir, "tm-1");
        assert_eq!(into, dir.join("team").join("tm-1").join("scratch").join("attachments"));
        let copied = crate::thread_chat::attach_into(&into, &[shot.to_string_lossy().into_owned()]);
        assert_eq!(copied, [into.join("shot.png").to_string_lossy().into_owned()]);
        assert_eq!(fs::read(into.join("shot.png")).unwrap(), b"png");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_teammates_commands_reach_its_agent_without_a_slash() {
        let dir = std::env::temp_dir().join(format!("cs-teammate-skills-{}", std::process::id()));
        let repo = dir.join("app");
        // A name no operator's own folders hold, so it is not qualified as `app:`.
        let skill = repo.join(".claude").join("skills").join("cs-test-grill");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join("SKILL.md"), "---\nname: cs-test-grill\ndescription: Grill the plan.\n---\nAsk hard questions.\n").unwrap();
        let record = json!({"id": "tm-1", "folders": [repo.to_string_lossy()]});
        let places = skill_places(&dir, record.as_object().unwrap(), &[]);
        let skills = crate::skills::scan(&places);
        assert!(skills.iter().any(|s| s.name == "cs-test-grill"));
        let said = |text: &str| command_text(text, &skills, &places);

        let brainstorm = said("/brainstorm the onboarding flow");
        assert!(brainstorm.starts_with("[The operator started this message with /brainstorm: work through it with your Brainstorm skill.]"));
        assert!(brainstorm.ends_with("\n\nthe onboarding flow"));
        assert!(said("/Deep-Dive").contains("your Deep dive skill.]"));
        assert!(!said("/deep-dive").ends_with('\n'));

        let skilled = said("/cs-test-grill my release plan");
        assert!(skilled.starts_with("cs-test-grill my release plan\n\n"));
        assert!(skilled.contains("SKILL.md"));
        assert!(said("use $cs-test-grill here").contains("SKILL.md"));

        assert_eq!(said("/unknown thing"), "/unknown thing");
        assert_eq!(said("plain words"), "plain words");
        assert!(!names_a_command("plain words") && !names_a_command("a /path/inside"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_path_is_anchored_and_a_drive_is_posix() {
        assert_eq!(absolute_pattern("/Users/a/repo/"), "//Users/a/repo");
        assert_eq!(absolute_pattern(r"C:\Users\a"), "//c/Users/a");
        assert_eq!(absolute_pattern("rel/dir"), "//rel/dir");
    }

    #[test]
    fn every_reached_repo_is_denied_edits_and_nothing_is_pushed() {
        let settings = claude_settings(&["/r/app".into(), String::new(), "/r/site".into()], &[]);
        let parsed: Value = serde_json::from_str(&settings).unwrap();
        assert_eq!(parsed["permissions"]["deny"], json!(["Edit(//r/app/**)", "Edit(//r/site/**)", "Bash(git push:*)"]));
        assert!(parsed["permissions"].get("allow").is_none());
        let trusted: Value = serde_json::from_str(&claude_settings(&[], &["mcp__figma__get_file".into()])).unwrap();
        assert_eq!(trusted["permissions"]["allow"], json!(["mcp__figma__get_file"]));
    }

    fn target_of(ws: &Path, id: &str, provider: &str) -> crate::threads::ChatTarget {
        crate::threads::ChatTarget { thread_id: format!("team-{id}"), thread_dir: ws.to_path_buf(), provider: provider.into() }
    }

    #[test]
    fn every_harness_runs_a_teammate_read_only_or_not() {
        for provider in HARNESSES {
            assert_eq!(refusal(provider, false), None, "{provider} read-only");
            assert_eq!(refusal(provider, true), None, "{provider} with edits");
        }
        assert!(refusal("gemini", true).is_some());
        assert!(refusal("gemini", false).is_some());
        // Claude Code and Codex hold it to read-only themselves; Grok and Antigravity only by the brief below.
        assert!(holds_read_only("claude") && holds_read_only("codex"));
        assert!(!holds_read_only("grok") && !holds_read_only("antigravity"));
    }

    #[test]
    fn a_read_only_teammates_brief_tells_it_never_to_edit() {
        // The only rail on a harness that can't hold read-only itself, so it must always be there.
        let workspace = vec!["/r/app".to_string(), "/r/site".to_string()];
        for folders in [vec![], vec!["/r/app".to_string()]] {
            let text = brief(&BriefInput {
                name: "Ada",
                intent: "Review.",
                may_do: "",
                style: "",
                folders: &folders,
                workspace_folders: &workspace,
                repos: &[],
                scratch: "/ws/team/mate-r/scratch",
                edits: false,
                thread_start: "",
                plugins: &PluginContext::default(),
                can_show: false,
                memory: None,
                can_remember: false,
                teammates: &[],
            });
            assert!(text.contains("READING ONLY") || text.contains("none to edit"), "{folders:?}: {text}");
        }
    }

    /// A brief for a teammate whose threads start as [thread_start], with [plugins].
    fn threads_brief(thread_start: &str, plugins: &PluginContext) -> String {
        brief(&BriefInput {
            name: "Bo",
            intent: "Build what I ask for, through threads.",
            may_do: "",
            style: "",
            folders: &["/r/app".to_string()],
            workspace_folders: &["/r/app".to_string()],
            repos: &["app".to_string()],
            scratch: "/ws/team/mate-b/scratch",
            edits: true,
            thread_start,
            plugins,
            can_show: false,
            memory: None,
            can_remember: false,
            teammates: &[],
        })
    }

    const TICKETS_ONLY: &str = "TICKETS. You hand work on as a ticket with propose_ticket, never as a thread.";

    /// A tracker's hand-off, for the teammates [thread_start] names (None: no `threadStart`).
    fn hand_off_for(thread_start: Option<&[&str]>) -> PluginContext {
        let thread_start = thread_start.map(|l| l.iter().map(|s| s.to_string()).collect());
        let hand_off = crate::plugin_published::HandOff { text: TICKETS_ONLY.to_string(), thread_start };
        PluginContext { hand_off: vec![hand_off], extra: Vec::new() }
    }

    fn ticket_plugin() -> PluginContext {
        hand_off_for(None)
    }

    #[test]
    fn a_builder_a_plugin_opts_in_files_a_ticket_and_coordinates_it_on_its_own_thread() {
        let text = threads_brief("auto", &hand_off_for(Some(&["auto"])));
        assert!(text.contains(TICKETS_ONLY));
        assert!(text.contains(&render("brief/ticket_then_coordinator", &[])));
        assert!(!text.contains("THREADS - HANDING WORK ON") && !text.contains(&render("brief/tickets_on_request", &[])));
        // An entry for proposing teammates alone leaves a builder on threads.
        let text = threads_brief("auto", &hand_off_for(Some(&["propose"])));
        assert!(text.contains(&render("brief/threads_auto", &[])) && !text.contains(TICKETS_ONLY));
        assert!(text.contains(&render("brief/tickets_on_request", &[])));
        // And one for builders alone leaves a proposing teammate on its threads.
        let text = threads_brief("propose", &hand_off_for(Some(&["auto"])));
        assert!(text.contains(&render("brief/threads_propose", &[])) && !text.contains(TICKETS_ONLY));
        assert!(!text.contains(&render("brief/ticket_then_coordinator", &[])));
    }

    #[test]
    fn a_builder_with_no_plugin_starts_threads_and_hears_nothing_of_tickets() {
        let text = threads_brief("auto", &PluginContext::default());
        assert!(text.contains(&render("brief/threads_auto", &[])));
        assert!(text.contains("start_thread"));
        assert!(!text.contains("ticket"), "{text}");
    }

    #[test]
    fn a_plugin_hand_off_never_replaces_a_builders_threads() {
        let text = threads_brief("auto", &ticket_plugin());
        assert!(text.contains(&render("brief/threads_auto", &[])));
        assert!(text.contains("start_thread"));
        assert!(!text.contains(TICKETS_ONLY) && !text.contains("never as a thread"), "{text}");
        assert!(text.contains(&render("brief/tickets_on_request", &[])));
        // Without the plugin the brief is what it was; the plugin only adds the tickets line.
        let plain = threads_brief("auto", &PluginContext::default());
        assert_eq!(text.replace(&format!("\n\n{}", render("brief/tickets_on_request", &[])), ""), plain);
    }

    #[test]
    fn a_proposing_teammate_hands_work_on_the_plugins_way() {
        let text = threads_brief("propose", &ticket_plugin());
        assert!(text.contains(TICKETS_ONLY));
        assert!(!text.contains("THREADS - HANDING WORK ON") && !text.contains(&render("brief/tickets_on_request", &[])));
    }

    #[test]
    fn a_teammate_that_never_starts_threads_is_told_so() {
        let text = threads_brief("never", &PluginContext::default());
        assert!(text.contains(&render("brief/threads_never", &[])));
        assert!(!text.contains("THREADS - HANDING WORK ON"));
    }

    #[test]
    fn a_builder_set_to_hand_work_on_as_issues_still_starts_threads() {
        let root = std::env::temp_dir().join(format!("cs-mate-hand-off-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("plugins").join("tracker")).unwrap();
        fs::create_dir_all(root.join("plugin-data").join("tracker")).unwrap();
        let published = json!({"agentContext:/ws": [{"for": ["teammate"], "slot": "handOff", "text": TICKETS_ONLY}]});
        fs::write(root.join("plugin-data").join("tracker").join("published.json"), published.to_string()).unwrap();
        fs::write(root.join("plugins").join("state.json"), json!({"disabled": []}).to_string()).unwrap();

        let plugins = PluginContext::read(&root, Path::new("/ws"), "issues");
        assert_eq!(plugins.hand_off, ticket_plugin().hand_off);
        let text = threads_brief("auto", &plugins);
        assert!(text.contains(&render("brief/threads_auto", &[])) && !text.contains(TICKETS_ONLY));
        assert!(text.contains(&render("brief/tickets_on_request", &[])));
        // Set to threads, it is given no hand-off at all.
        assert!(PluginContext::read(&root, Path::new("/ws"), "threads").hand_off.is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_teammates_brief_names_who_it_may_ask_and_builds_mods_through_a_thread() {
        let repos = vec!["app".to_string()];
        let with = |thread_start: &str, teammates: &[String]| {
            brief(&BriefInput {
                name: "Bob",
                intent: "Build.",
                may_do: "",
                style: "",
                folders: &[],
                workspace_folders: &[],
                repos: &repos,
                scratch: "/ws/team/b/scratch",
                edits: false,
                thread_start,
                plugins: &PluginContext::default(),
                can_show: true,
                memory: None,
                can_remember: true,
                teammates,
            })
        };
        let team = vec!["Carlos (scoper)".to_string()];
        let auto = with("auto", &team);
        assert!(auto.contains("TEAMMATES") && auto.contains("Carlos (scoper)") && auto.contains("message_teammate"), "{auto}");
        assert!(auto.contains("MODS") && auto.contains("mod to true") && !auto.contains("{{"), "{auto}");
        // Alone, there is no one to ask; never starting threads, it builds no mods.
        let alone = with("never", &[]);
        assert!(!alone.contains("TEAMMATES") && !alone.contains("MODS"), "{alone}");
    }

    #[test]
    fn a_scoper_filing_tickets_sends_the_developer_through_pass_to_builder() {
        let repos = vec!["app".to_string()];
        let with = |thread_start: &str, plugins: &PluginContext, teammates: &[String]| {
            brief(&BriefInput {
                name: "Carlos",
                intent: "Scope.",
                may_do: "",
                style: "",
                folders: &[],
                workspace_folders: &[],
                repos: &repos,
                scratch: "/ws/team/c/scratch",
                edits: false,
                thread_start,
                plugins,
                can_show: true,
                memory: None,
                can_remember: true,
                teammates,
            })
        };
        let team = vec!["Bob (builder)".to_string(), "Ada (reviewer)".to_string(), "Bea (builder)".to_string()];
        let text = with("propose", &ticket_plugin(), &team);
        assert!(text.contains("PASSING A TICKET TO A BUILDER. The builders on this team: Bob, Bea."), "{text}");
        assert!(text.contains("press Create on its card, then Pass to <builder>") && !text.contains("{{"), "{text}");
        // It comes after the teammates section it narrows.
        assert!(text.find("TEAMMATES").unwrap() < text.find("PASSING A TICKET").unwrap());
        // No builder, no ticket hand-off, or a builder itself: nothing of it.
        assert!(!with("propose", &ticket_plugin(), &["Ada (reviewer)".to_string()]).contains("PASSING A TICKET"));
        assert!(!with("propose", &PluginContext::default(), &team).contains("PASSING A TICKET"));
        assert!(!with("auto", &hand_off_for(Some(&["auto"])), &team).contains("PASSING A TICKET"));
    }

    #[test]
    fn a_teammates_brief_carries_its_memory() {
        let memory = crate::team_memory::Memory { memory_path: "/ws/team/m/MEMORY.md".into(), memory: String::new() };
        let with = |can_remember: bool| {
            brief(&BriefInput {
                name: "Ada",
                intent: "Review.",
                may_do: "",
                style: "",
                folders: &[],
                workspace_folders: &[],
                repos: &[],
                scratch: "/ws/team/m/scratch",
                edits: false,
                thread_start: "",
                plugins: &PluginContext::default(),
                can_show: can_remember,
                memory: Some(&memory),
                can_remember,
                teammates: &[],
            })
        };
        let own = with(true);
        assert!(own.contains("/ws/team/m/MEMORY.md"), "{own}");
        assert!(own.contains("MEMORY.md now:\n(empty)"), "{own}");
        assert!(own.contains("`remember`") && !own.contains("{{"), "{own}");
        let outside = with(false);
        assert!(!outside.contains("`remember`") && outside.contains("cannot change it"), "{outside}");
    }

    #[test]
    fn a_codex_teammate_writes_only_its_scratch_folder_and_has_no_network() {
        let server = crate::chat_mcp::teammate_server(
            &crate::chat_mcp::ServerLaunch { command: "/app/CommandSlateMCP".into(), args: Vec::new() },
            Path::new("/data"),
            Path::new("/ws"),
            "mate-1",
            &["/r/app".into(), "/r/site".into()],
        );
        let trust = vec!["-c".to_string(), r#"projects={ "/ws/team/mate-1/scratch" = { trust_level = "trusted" } }"#.to_string()];
        let (args, env) = codex_args(Some("gpt-5.5"), Some("high"), trust.clone(), Some((&server, 720)));
        assert_eq!(&args[..5], ["app-server", "-c", r#"default_permissions="teammate""#, "-c", CODEX_PROFILE]);
        assert!(CODEX_PROFILE.contains(r#"":workspace_roots" = { "." = "write" }"#));
        assert!(CODEX_PROFILE.contains("network = { enabled = false }"));
        let at = |value: &str| args.iter().position(|a| a == value).unwrap();
        assert_eq!(args[at(r#"model="gpt-5.5""#) - 1], "-c");
        assert_eq!(args[at(r#"model_reasoning_effort="high""#) - 1], "-c");
        assert_eq!(args[at(&trust[1]) - 1], "-c");
        let mcp = args.iter().find(|a| a.starts_with("mcp_servers.commandslate-mcp=")).unwrap();
        assert!(mcp.contains(r#"command = "/app/CommandSlateMCP""#), "{mcp}");
        assert!(mcp.contains(r#"WORKSPACE_ROLE = "teammate""#), "{mcp}");
        assert!(mcp.contains(r#"COMMANDSLATE_TEAMMATE_ID = "mate-1""#), "{mcp}");
        assert!(mcp.contains("tool_timeout_sec = 720"), "{mcp}");
        assert!(env.is_empty(), "a relay needs no token variable");
        // No model pick and no server: the profile alone.
        let (bare, _) = codex_args(None, Some(""), Vec::new(), None);
        assert_eq!(bare.len(), 5);
    }

    #[test]
    fn a_grok_teammate_turn_is_briefed_denied_push_and_resumes_its_session() {
        let (args, session) = grok_args("BRIEF", "hello", Some("grok-code"), None, "/ws/team/m/scratch", None);
        let at = |flag: &str| args.iter().position(|a| a == flag).unwrap();
        assert_eq!(&args[..2], ["-p", "hello"]);
        assert!(args.contains(&"--always-approve".to_string()));
        assert_eq!(args[at("--rules") + 1], "BRIEF");
        assert_eq!(args[at("--deny") + 1], "Bash(git push:*)");
        assert_eq!(args[at("--cwd") + 1], "/ws/team/m/scratch");
        assert_eq!(args[at("--model") + 1], "grok-code");
        assert!(!args.contains(&"--reasoning-effort".to_string()));
        assert_eq!(args[at("--session-id") + 1], session);
        assert!(!args.contains(&"--resume".to_string()));
        let (again, kept) = grok_args("BRIEF", "more", None, None, "/s", Some("sess-1".into()));
        assert_eq!(kept, "sess-1");
        assert_eq!(again[again.iter().position(|a| a == "--resume").unwrap() + 1], "sess-1");
        assert!(!again.contains(&"--session-id".to_string()));
    }

    #[test]
    fn an_antigravity_teammate_turn_adds_the_repos_it_reaches() {
        let args = antigravity_args("/ws/agent-homes/antigravity/team-m", &["/r/app".into(), "/r/site".into()]);
        assert_eq!(
            args,
            [
                "acp",
                "--dangerously-skip-permissions",
                "--gemini-dir",
                "/ws/agent-homes/antigravity/team-m",
                "--add-dir",
                "/r/app",
                "--add-dir",
                "/r/site"
            ]
        );
    }

    #[test]
    fn a_per_turn_teammate_turn_works_in_its_scratch_folder_with_its_brief_and_tools() {
        let root = std::env::temp_dir().join(format!("cs-mate-turn-{}", std::process::id()));
        let (ws, repo) = (root.join("ws"), root.join("app"));
        for dir in [&ws, &repo] {
            fs::create_dir_all(dir).unwrap();
        }
        let real = |p: &Path| fs::canonicalize(p).unwrap().to_string_lossy().into_owned();
        let record = json!({
            "id": "mate-2", "name": "Tri", "intent": "Keep the build green.", "role": "triage",
            "folders": [repo.to_string_lossy()], "model": "m-1",
        });
        let record = record.as_object().unwrap();
        let folders = [repo.to_string_lossy().into_owned()];
        let server = crate::chat_mcp::ServerLaunch { command: "/app/CommandSlateMCP".into(), args: Vec::new() };
        let scratch = real(&ws.join("team").join("mate-2").join("scratch").tap_mkdir());
        if providers::get("antigravity").and_then(|p| p.resolve()).is_some() {
            let target = target_of(&ws, "mate-2", "antigravity");
            let t = turn(&root, &ws, &target, record, &folders, &PluginContext::default(), Some(&server), "hi").unwrap();
            let plan = t.plan.unwrap();
            assert_eq!(plan.cwd, scratch);
            assert_eq!(t.launch.cwd, scratch);
            assert_eq!(plan.others, [real(&repo)]);
            assert_eq!(plan.model.as_deref(), Some("m-1"));
            assert!(plan.briefed.ends_with("\n\nhi") && plan.briefed.contains("`show_in_chat`"));
            assert_eq!(plan.servers[0]["name"], "commandslate-mcp");
            assert!(t.launch.args.windows(2).any(|w| w == ["--add-dir".to_string(), real(&repo)]));
        }
        if providers::get("grok").and_then(|p| p.resolve()).is_some() {
            let target = target_of(&ws, "mate-2", "grok");
            store_session(&ws, "mate-2", "grok", Some("not-in-its-home"));
            let t = turn(&root, &ws, &target, record, &folders, &PluginContext::default(), Some(&server), "hi").unwrap();
            assert_eq!(t.launch.cwd, scratch);
            // A session its home does not have starts anew.
            assert!(t.launch.args.contains(&"--session-id".to_string()));
            let home = &t.launch.env[0].1;
            let config = fs::read_to_string(Path::new(home).join("config.toml")).unwrap();
            assert!(config.contains("WORKSPACE_ROLE = \"teammate\""), "{config}");
            let rules = &t.launch.args[t.launch.args.iter().position(|a| a == "--rules").unwrap() + 1];
            assert!(rules.contains("`show_in_chat`"));
        }
        let _ = fs::remove_dir_all(&root);
    }

    trait Mkdir {
        fn tap_mkdir(self) -> PathBuf;
    }

    impl Mkdir for PathBuf {
        fn tap_mkdir(self) -> PathBuf {
            fs::create_dir_all(&self).unwrap();
            self
        }
    }

    #[test]
    fn a_launch_adds_its_repos_read_only_and_resumes_its_conversation() {
        let root = std::env::temp_dir().join(format!("cs-mate-launch-{}", std::process::id()));
        let (ws, repo, other) = (root.join("ws"), root.join("app"), root.join("site"));
        for dir in [&ws, &repo, &other] {
            fs::create_dir_all(dir).unwrap();
        }
        let real = |p: &Path| fs::canonicalize(p).unwrap().to_string_lossy().into_owned();
        let record = json!({
            "id": "mate-1", "name": "Pat", "intent": "Pair with me.", "role": "pair",
            "folders": [repo.to_string_lossy()], "model": "opus",
        });
        let folders = [repo.to_string_lossy().into_owned(), other.to_string_lossy().into_owned()];
        store_session(&ws, "mate-1", "claude", Some("conv-9"));
        assert_eq!(fs::read_to_string(sessions_file(&ws, "mate-1")).unwrap(), r#"{"claude":"conv-9"}"#);
        if providers::get("claude").and_then(|p| p.resolve()).is_none() {
            let _ = fs::remove_dir_all(&root);
            return;
        }
        let bare = launch(&root, &ws, record.as_object().unwrap(), "claude", &folders, &PluginContext::default(), None).unwrap();
        assert!(!bare.args.iter().any(|a| a == "--mcp-config"));
        let server = crate::chat_mcp::ServerLaunch { command: "/app/CommandSlateMCP".into(), args: Vec::new() };
        let lean = crate::settings::ClaudePrefs { slate_agent: true, ..Default::default() };
        crate::settings::write(&root, json!({"slateAgent": true}).as_object().unwrap()).unwrap();
        let through = launch(&root, &ws, record.as_object().unwrap(), "claude", &folders, &PluginContext::default(), None);
        assert_eq!(through.map(|l| (l.executable, l.args)), crate::thread_chat::claude_executable(String::new(), &lean).map(|exe| (exe, bare.args)));
        crate::settings::write(&root, json!({"slateAgent": false}).as_object().unwrap()).unwrap();
        let launch = launch(&root, &ws, record.as_object().unwrap(), "claude", &folders, &PluginContext::default(), Some(&server)).unwrap();
        let at = |flag: &str| launch.args.iter().position(|a| a == flag).unwrap();
        // The teammate server, its tools allowed up front, and the brief told of show_in_chat.
        let config: Value = serde_json::from_str(&fs::read_to_string(&launch.args[at("--mcp-config") + 1]).unwrap()).unwrap();
        let entry = &config["mcpServers"]["commandslate-mcp"];
        assert_eq!(entry["command"], "/app/CommandSlateMCP");
        assert_eq!(entry["env"]["WORKSPACE_ROLE"], "teammate");
        assert_eq!(entry["env"]["COMMANDSLATE_TEAMMATE_ID"], "mate-1");
        assert!(launch.args[at("--allowedTools") + 1].contains("mcp__commandslate-mcp__show_in_chat"));
        assert!(launch.args[at("--allowedTools") + 1].contains("mcp__commandslate-mcp__message_teammate"));
        // A tool off the list is asked about over the engine's pipe, not refused.
        assert_eq!(launch.args[at("--permission-prompt-tool") + 1], "stdio");
        assert!(launch.args[at("--append-system-prompt") + 1].contains("`show_in_chat`"));
        assert_eq!(launch.cwd, real(&ws.join("team").join("mate-1").join("scratch")));
        // No Claude home has conv-9, so it is not resumed: a new conversation starts.
        assert!(!launch.args.iter().any(|a| a == "--resume"));
        assert_eq!(launch.args[at("--model") + 1], "opus");
        assert_eq!(launch.args[at("--add-dir") + 1..], [real(&repo), real(&other)]);
        let settings: Value = serde_json::from_str(&fs::read_to_string(&launch.args[at("--settings") + 1]).unwrap()).unwrap();
        assert_eq!(
            settings["permissions"]["deny"],
            json!([
                format!("Edit({}/**)", absolute_pattern(&real(&repo))),
                format!("Edit({}/**)", absolute_pattern(&real(&other))),
                "Bash(git push:*)"
            ])
        );
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn a_codex_launch_runs_in_its_scratch_folder_and_briefs_a_new_conversation_only() {
        if providers::get("codex").and_then(|p| p.resolve()).is_none() {
            return;
        }
        let root = std::env::temp_dir().join(format!("cs-mate-codex-{}", std::process::id()));
        let (ws, repo) = (root.join("ws"), root.join("app"));
        for dir in [&ws, &repo] {
            fs::create_dir_all(dir).unwrap();
        }
        // A reviewer only reads, and Codex's sandbox holds it to that.
        let record = json!({"id": "mate-3", "name": "Ada", "intent": "Review.", "role": "reviewer", "folders": [repo.to_string_lossy()]});
        let record = record.as_object().unwrap();
        let folders = [repo.to_string_lossy().into_owned()];
        let server = crate::chat_mcp::ServerLaunch { command: "/app/CommandSlateMCP".into(), args: Vec::new() };
        let fresh = launch(&root, &ws, record, "codex", &folders, &PluginContext::default(), Some(&server)).unwrap();
        let scratch = fs::canonicalize(ws.join("team").join("mate-3").join("scratch")).unwrap();
        assert_eq!(fresh.cwd, scratch.to_string_lossy());
        assert_eq!(fresh.args[0], "app-server");
        assert!(fresh.args.contains(&CODEX_PROFILE.to_string()));
        assert!(fresh.args.iter().any(|a| a.starts_with("mcp_servers.commandslate-mcp=")));
        assert!(fresh.args.iter().any(|a| a.starts_with("projects=") && a.contains(&*scratch.to_string_lossy())));
        assert!(fresh.briefing.as_deref().is_some_and(|b| b.contains("`show_in_chat`")));
        store_session(&ws, "mate-3", "codex", Some("thread-7"));
        let resumed = launch(&root, &ws, record, "codex", &folders, &PluginContext::default(), None).unwrap();
        assert_eq!(resumed.briefing, None);
        // Switching back to Claude Code keeps its own conversation.
        store_session(&ws, "mate-3", "claude", Some("conv-1"));
        assert_eq!(stored_session(&ws, "mate-3", "codex").as_deref(), Some("thread-7"));
        assert_eq!(stored_session(&ws, "mate-3", "claude").as_deref(), Some("conv-1"));
        let _ = fs::remove_dir_all(&root);
    }

    fn said(at: i64, provider: &'static str, kind: Kind, text: &str) -> Said {
        Said { at, provider, kind, text: text.into() }
    }

    /// The conversation inside a hand-over brief.
    fn handed(brief: &str) -> &str {
        let from = brief.find("<conversation>\n").unwrap() + "<conversation>\n".len();
        &brief[from..brief.find("\n</conversation>").unwrap()]
    }

    #[test]
    fn a_hand_over_to_an_agent_that_never_spoke_holds_the_whole_conversation() {
        let all = [
            said(1, "claude", Kind::User, "Name the release."),
            said(2, "claude", Kind::Assistant, "Call it Harbor."),
            said(3, "claude", Kind::Relay, "The build is green."),
        ];
        let brief = hand_over("codex", &all).unwrap();
        assert_eq!(handed(&brief), "Operator:\nName the release.\n\nClaude Code:\nCall it Harbor.\n\nBoard:\nThe build is green.");
        assert!(brief.starts_with("[board] "));
        assert!(brief.ends_with("[board] The operator's next message follows."));
        // The agent that heard it all is handed nothing.
        assert_eq!(hand_over("claude", &all), None);
        assert_eq!(hand_over("codex", &[]), None);
    }

    #[test]
    fn a_hand_over_holds_what_was_said_since_the_agent_last_spoke() {
        let all = [
            said(1, "claude", Kind::User, "Name the release."),
            said(2, "claude", Kind::Assistant, "Call it Harbor."),
            said(3, "codex", Kind::User, "Shorter?"),
            said(4, "codex", Kind::Assistant, "Quay."),
            said(5, "codex", Kind::User, "Stopped before a reply."),
        ];
        // Back on the first agent: only what the other heard since.
        let back = hand_over("claude", &all).unwrap();
        assert_eq!(handed(&back), "Operator:\nShorter?\n\nOpenAI Codex:\nQuay.\n\nOperator:\nStopped before a reply.");
        // The other agent replied after everything the first said, so its own conversation holds the rest.
        assert_eq!(hand_over("codex", &all), None);
        // Once the first agent answers, the other is handed that turn alone.
        let mut later = Vec::from(all);
        later.push(said(6, "claude", Kind::User, "Pick one."));
        later.push(said(7, "claude", Kind::Assistant, "Quay it is."));
        let again = hand_over("codex", &later).unwrap();
        assert_eq!(handed(&again), "Operator:\nStopped before a reply.\n\nOperator:\nPick one.\n\nClaude Code:\nQuay it is.");
    }

    #[test]
    fn a_long_hand_over_keeps_its_newest_part() {
        let long = "old words ".repeat(crate::rewind::REPLAY_MAX_CHARS / 5);
        let all = [said(1, "claude", Kind::User, &long), said(2, "claude", Kind::Assistant, "The newest reply.")];
        let brief = hand_over("codex", &all).unwrap();
        let kept = handed(&brief);
        assert_eq!(kept.encode_utf16().count(), crate::rewind::REPLAY_MAX_CHARS);
        assert!(kept.ends_with("Claude Code:\nThe newest reply."));
        assert!(!kept.starts_with("Operator:"));
    }

    #[test]
    fn clearing_a_teammate_empties_its_chat_on_every_agent_and_keeps_its_scratch_folder() {
        let ws = std::env::temp_dir().join(format!("cs-mate-clear-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        let scratch = teammate_dir(&ws, "mate-4").join("scratch");
        fs::create_dir_all(&scratch).unwrap();
        fs::create_dir_all(ws.join("chat")).unwrap();
        fs::write(scratch.join("notes.md"), "kept").unwrap();
        let shown = teammate_dir(&ws, "mate-4").join("shown");
        fs::create_dir_all(&shown).unwrap();
        fs::write(shown.join("Mock.html"), "<p>mock</p>").unwrap();
        let turn = |provider: &str, ts: &str, text: &str| {
            json!({"v": 1, "ts": ts, "provider": provider, "kind": "turn", "role": "user", "text": text}).to_string()
        };
        let reply = json!({"type": "assistant", "message": {"content": [{"type": "text", "text": "Call it Harbor."}]}});
        let raw =
            json!({"v": 1, "ts": "2026-11-19T03:45:50.000Z", "provider": "claude", "kind": "raw", "sid": "s", "seq": 1, "line": reply.to_string()});
        let on_claude = format!("{}\n{raw}\n", turn("claude", "2026-11-19T03:45:49.000Z", "Name the release."));
        fs::write(chat_on(&ws, "mate-4", "claude").transcript(), on_claude).unwrap();
        fs::write(chat_on(&ws, "mate-4", "codex").transcript(), format!("{}\n", turn("codex", "2026-11-19T03:46:00.000Z", "Shorter?"))).unwrap();
        store_session(&ws, "mate-4", "claude", Some("conv-1"));
        store_session(&ws, "mate-4", "codex", Some("thread-2"));
        // Before: one conversation across both agents, in time order.
        let before = conversation(&ws, "mate-4");
        let texts: Vec<&str> = before.iter().map(|s| s.text.as_str()).collect();
        assert_eq!(texts, ["Name the release.", "Call it Harbor.", "Shorter?"]);
        assert!(hand_over("codex", &before).is_some());

        clear(&ws, "mate-4").unwrap();

        assert!(conversation(&ws, "mate-4").is_empty());
        // What the chat showed goes with it; the scratch folder stays.
        assert!(!shown.exists() && scratch.join("notes.md").exists());
        for provider in ["claude", "codex"] {
            assert_eq!(fs::read_to_string(chat_on(&ws, "mate-4", provider).transcript()).unwrap(), "");
            assert_eq!(stored_session(&ws, "mate-4", provider), None);
        }
        // An agent it never ran on gets no transcript from a clear.
        assert!(!chat_on(&ws, "mate-4", "grok").transcript().exists());
        assert_eq!(fs::read_to_string(scratch.join("notes.md")).unwrap(), "kept");
        let _ = fs::remove_dir_all(&ws);
    }
}
