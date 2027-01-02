//! A thread's chat run by the engine: the command that starts the
//! harness, the conversation it resumes, and the transcript it leaves, each
//! in one shape, so the app and the engine can take turns on one thread.
//!
//! Claude Code is one long-lived stream-json process, Codex one long-lived
//! `codex app-server` (`codex_chat` drives it), and Grok and Antigravity a
//! process per turn (`grok -p`; `agy acp`, which `antigravity_chat` drives).
//! Each gets CommandSlateMCP (`chat_mcp`) and the thread's briefing
//! (`thread_brief`), Grok through a home of its own (`grok_home`) and
//! Antigravity through `session/new` in a Gemini folder of its own
//! (`antigravity_home`). Not here
//! yet: the operator's own MCP servers and account slots, so Claude Code
//! and Codex run on the operator's own home.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::protocol::{dart_json, dart_json_indented};
use crate::providers;
use crate::threads::{self, ChatTarget};

/// Edits go through, and anything else the
/// operator's own Claude Code settings do not allow is asked about.
const ASKING_MODE: &str = "acceptEdits";

/// Full access, nothing is asked about.
const FULL_ACCESS_MODE: &str = "bypassPermissions";

/// Whether thread [thread_id]'s chat asks before
/// each tool. The workspace's approval setting, held at Ask each time for a
/// thread an outside agent started at that level (its record's
/// `askEachTime`), whatever the workspace says.
pub fn asks_before_tools(workspace_dir: &Path, thread_id: &str) -> bool {
    let held = threads::read_threads(workspace_dir).ok().is_some_and(|all| {
        all.iter().any(|r| r.get("id").and_then(Value::as_str) == Some(thread_id) && r.get("askEachTime") == Some(&Value::Bool(true)))
    });
    held || crate::workspace_settings::asks_before_tools(workspace_dir)
}

/// ship1: whether thread [thread_id]'s agent pushes, opens requests and
/// merges with no card when the operator asks for it in the thread's chat.
/// It follows the thread's access: on Full access an ask is enough; on Ask
/// each time each one waits on its card. Deploys and releases always ask.
pub fn ships_on_ask(workspace_dir: &Path, thread_id: &str) -> bool {
    !asks_before_tools(workspace_dir, thread_id)
}

/// The mode a thread's chat starts in, from its approval setting.
fn permission_mode(workspace_dir: &Path, thread_id: &str) -> &'static str {
    if asks_before_tools(workspace_dir, thread_id) {
        ASKING_MODE
    } else {
        FULL_ACCESS_MODE
    }
}

/// Where the harness asks: its own pipe, which `tool_approvals` answers.
const PERMISSION_PROMPT: &str = "stdio";

/// Why a chat does not start when `slateAgent` is on and its CLI is not here, as the operator reads it.
pub const SLATE_AGENT_MISSING: &str =
    "slate-agent is not installed on this computer. Install it, or turn off \"Start Claude Code with a smaller prompt\" in Settings > Agents > Advanced.";

/// CommandSlateMCP's `--ask-hook` on the thread's pane,
/// each part quoted for the shell Claude Code runs a hook in.
fn ask_hook_command(relay: &crate::chat_mcp::ServerLaunch, target: &ChatTarget) -> String {
    hook_command(relay, target, "--ask-hook")
}

/// CommandSlateMCP's hook [mode] on the thread's pane.
fn hook_command(relay: &crate::chat_mcp::ServerLaunch, target: &ChatTarget, mode: &str) -> String {
    let mut parts = vec![format!("\"{}\"", relay.command)];
    parts.extend(relay.args.iter().map(|a| format!("\"{a}\"")));
    format!("{} {mode} --board-dir \"{}\" --pane-id {}", parts.join(" "), target.thread_dir.to_string_lossy(), target.thread_id)
}

/// Claude's hook settings: `AskUserQuestion`, and `ExitPlanMode` while plan
/// approval is intercepted, go to the operator's dialog, or are denied while
/// questions are off (the hook outlasts the question's own timeout); and
/// while the thread's branch is a working name, `--branch-hook` on Bash.
/// Slate's turns end through `--finish-hook` too.
fn ask_hooks(workspace_dir: &Path, relay: &crate::chat_mcp::ServerLaunch, target: &ChatTarget) -> Value {
    let command = ask_hook_command(relay, target);
    let seconds = crate::chat_mcp::tool_seconds(workspace_dir);
    let entry = |matcher: &str| {
        json!({
            "matcher": matcher,
            "hooks": [{"type": "command", "command": command, "timeout": seconds}],
        })
    };
    let mut pre = vec![entry("AskUserQuestion")];
    if crate::workspace_settings::intercepts_plan_approval(workspace_dir) {
        pre.push(entry("ExitPlanMode"));
    }
    // While the branch is its working name, a commit waits for `name_branch`.
    if crate::worktrees::thread_unnamed_branch(workspace_dir, &target.thread_id).is_some() {
        pre.push(json!({
            "matcher": "Bash",
            "hooks": [{"type": "command", "command": hook_command(relay, target, "--branch-hook"), "timeout": 10}],
        }));
    }
    let mut hooks = json!({"PreToolUse": pre});
    if target.provider == "slate" {
        hooks["Stop"] = json!([{"hooks": [{"type": "command", "command": hook_command(relay, target, "--finish-hook"), "timeout": 15}]}]);
    }
    hooks
}

/// The launch settings: hidden attribution (no co-author line on a
/// commit, no footer on a pull request) when [hide_attribution], the ask
/// hooks when CommandSlateMCP's [relay] is found, and the tools the operator
/// allowed for good. None when there is nothing to set.
fn launch_settings(
    workspace_dir: &Path,
    hide_attribution: bool,
    relay: Option<&crate::chat_mcp::ServerLaunch>,
    target: &ChatTarget,
) -> Option<String> {
    let mut settings = Map::new();
    if let Some(relay) = relay {
        settings.insert("hooks".into(), ask_hooks(workspace_dir, relay, target));
    }
    if hide_attribution {
        settings.insert("attribution".into(), json!({"commit": "", "pr": ""}));
    }
    let allowed = crate::tool_approvals::stored(workspace_dir);
    if !allowed.is_empty() {
        settings.insert("permissions".into(), json!({"allow": allowed}));
    }
    (!settings.is_empty()).then(|| dart_json(&Value::Object(settings)))
}

/// What to start, and where.
#[derive(Default)]
pub struct Launch {
    pub executable: String,
    pub args: Vec<String>,
    pub cwd: String,
    /// Variables added to the engine's own for this process.
    pub env: Vec<(String, String)>,
    /// What a new conversation is told before the operator's first words.
    pub briefing: Option<String>,
    /// The harness account slot it runs on, and that slot's home (empty for
    /// the system account), for the switcher's stale and removal checks.
    pub account: Option<(String, String)>,
    /// The model and reasoning level its flags put it on; None where the
    /// pick goes with each turn instead (Codex) or is not the thread's.
    pub on: Option<providers::Pick>,
}

/// What a thread's chat starts with besides its harness's own flags.
#[derive(Default, Clone)]
pub struct Wired {
    /// CommandSlateMCP; None when its server is nowhere to be found.
    pub server: Option<crate::chat_mcp::Server>,
    /// The line that points at the briefing's file, and the briefing.
    pub brief: Option<(String, String)>,
    /// The operator's own MCP servers, already chosen for the chat's agent.
    pub own: Vec<crate::mcp_servers::Own>,
    /// CommandSlateMCP's own launch, for Claude Code's `--ask-hook`.
    pub relay: Option<crate::chat_mcp::ServerLaunch>,
    /// What a per-turn chat (Grok, Antigravity) is owed once, as [owed]
    /// took it for this turn.
    pub owed: Owed,
}

/// The operator's servers for the thread's chat, scoping a
/// thread on exactly one folder to that folder, any other to the workspace.
/// Then the servers its folders declare, while the workspace wires them.
pub fn own_servers(data_root: &Path, workspace_dir: &Path, target: &ChatTarget) -> Vec<crate::mcp_servers::Own> {
    let folders: Vec<String> = record_of(workspace_dir, &target.thread_id)
        .and_then(|r| r.get("folders").and_then(Value::as_array).cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(Value::as_str)
        .map(String::from)
        .collect();
    let folder = (folders.len() == 1).then(|| folders[0].as_str());
    let mut own = crate::mcp_servers::for_chat(workspace_dir, folder, &target.provider);
    let found = crate::mcp_discovery::for_chat(data_root, workspace_dir, &own);
    own.extend(found);
    own
}

/// The orchestration state for a thread's chat the engine starts:
/// the thread's board state in the store (`thread_board_state`), as JSON and
/// markdown, threaded, with the workspace's settings whole, so
/// `get_workspace_state` reads it. The engine runs no panes, so `workers`
/// and `paneIds` are empty. Best effort: the state is a mirror, not the
/// control path. A thread kept in the workspace's own dir is the root board,
/// written unthreaded.
pub fn write_board_state(workspace_dir: &Path, target: &ChatTarget) {
    let settings = crate::workspace_settings::snapshot(workspace_dir);
    let record = record_of(workspace_dir, &target.thread_id);
    let threaded = target.thread_dir != workspace_dir;
    let now = chrono::Local::now().format("%Y-%m-%dT%H:%M:%S%.6f").to_string();
    let note = crate::thread_brief::render("thread-scope/board_state_note", &[]);
    let mention = format!("@{}", target.thread_id);
    let mut snapshot = Map::new();
    snapshot.insert("updatedAt".into(), json!(now));
    if let Some(record) = &record {
        let title = record.get("title").cloned().unwrap_or(Value::Null);
        snapshot.insert("thread".into(), json!({ "id": target.thread_id, "title": title }));
    }
    if threaded {
        snapshot.insert("directorId".into(), json!(target.thread_id));
        snapshot.insert("directorMention".into(), json!(mention));
        snapshot.insert("scopeNote".into(), json!(note));
    }
    // The engine runs no workers: the ones last written stay.
    let (root, workspace, thread) = crate::db::board_place(&target.thread_dir);
    let written: Option<Value> = crate::db::board_state(&root, &workspace, &thread).and_then(|text| serde_json::from_str(&text).ok());
    for key in ["workers", "paneIds"] {
        let kept = written.as_ref().and_then(|w| w.get(key)).filter(|v| v.is_array());
        snapshot.insert(key.into(), kept.cloned().unwrap_or_else(|| json!([])));
    }
    snapshot.insert("settings".into(), settings.clone());
    let on = |key: &str| if settings.get(key).and_then(Value::as_bool) == Some(true) { "ON" } else { "OFF" };
    let host = settings.get("git_host").and_then(Value::as_str).unwrap_or("auto");
    let scope = if threaded { format!("> {note}\n\nYour director token: `{mention}`\n\n") } else { String::new() };
    let markdown = format!(
        "# Board state\n\n_Updated {now}._\n\n{scope}## Settings\n\
         - auto_merge_request: **{}**\n- git_host: `{host}`\n\
         - worktrees: never removed automatically; the operator deletes them\n",
        on("auto_merge_request"),
    );
    let json = dart_json_indented(&Value::Object(snapshot));
    let _ = crate::db::put_board_state(&root, &workspace, &thread, &json, &markdown);
}

/// After a settings write: every thread's board state that is already
/// there is rewritten, so a running agent's `get_workspace_state` reads the
/// change.
pub fn refresh_board_states(workspace_dir: &Path) {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    let written: std::collections::HashSet<String> = crate::db::board_state_threads(&root, &workspace).into_iter().collect();
    let mut done = std::collections::HashSet::new();
    for record in threads::read_threads(workspace_dir).unwrap_or_default() {
        let Some(id) = record.get("id").and_then(Value::as_str) else { continue };
        let thread_dir = threads::dir_of(workspace_dir, &record);
        let key = if thread_dir == workspace_dir { String::new() } else { id.to_string() };
        // Root-board threads share the workspace's state: it is written once.
        if !written.contains(&key) || !done.insert(thread_dir.clone()) {
            continue;
        }
        let target = ChatTarget { thread_id: id.into(), thread_dir, provider: String::new() };
        write_board_state(workspace_dir, &target);
    }
}

fn record_of(workspace_dir: &Path, thread_id: &str) -> Option<Map<String, Value>> {
    threads::read_threads(workspace_dir)
        .unwrap_or_default()
        .into_iter()
        .rev()
        .filter_map(|record| match record {
            Value::Object(record) => Some(record),
            _ => None,
        })
        .find(|record| record.get("id").and_then(Value::as_str) == Some(thread_id))
}

/// Writes the thread's briefing into its pane's file, and returns the line
/// that points at it with the briefing itself.
pub fn brief(data_root: &Path, workspace_dir: &Path, target: &ChatTarget) -> Result<(String, String), String> {
    let record = record_of(workspace_dir, &target.thread_id).unwrap_or_default();
    let owner = threads::worktree_owner_id(&record).and_then(|parent| record_of(workspace_dir, parent)).unwrap_or_else(|| record.clone());
    let name = providers::get(&target.provider).map_or("", |p| p.name);
    let mut input = crate::thread_brief::input_for(
        &record,
        &owner,
        &crate::workspaces::folders(data_root, workspace_dir),
        target,
        name,
        crate::workspace_settings::custom_system_prompt(workspace_dir),
    );
    let places = skill_places(data_root, workspace_dir, target);
    input.skills = crate::skills::briefing_block(&crate::skills::scan(&places), &target.provider, &places);
    input.coordination = coordination(workspace_dir, &target.thread_id, &record);
    input.scratch_dir = crate::threads_home::scratch_of(workspace_dir, &target.thread_id).map(|p| p.to_string_lossy().into_owned());
    let briefing = crate::thread_brief::briefing(&input);
    let file = crate::thread_brief::write_bootstrap(target, &briefing)?;
    Ok((crate::thread_brief::durable_pointer(target, &file), briefing))
}

/// Where [target]'s chat finds skills: its checkouts in launch order, its own
/// directory, and the CLI homes it runs on (its account slot's ahead of the
/// ambient one, which a slot's chat no longer reads itself).
pub fn skill_places(data_root: &Path, workspace_dir: &Path, target: &ChatTarget) -> crate::skills::Places {
    let folders = thread_folders(workspace_dir, &target.thread_id).into_iter().map(PathBuf::from).collect();
    places_for(data_root, workspace_dir, target, folders)
}

/// [skill_places] for a thread not yet made, tagged with [folders] and to run
/// on [provider]: no thread directory of its own (one that does not exist
/// is named, so it adds nothing) and the workspace's account slot.
pub fn draft_skill_places(data_root: &Path, workspace_dir: &Path, provider: &str, folders: Vec<PathBuf>) -> crate::skills::Places {
    let target = ChatTarget { thread_id: String::new(), thread_dir: workspace_dir.join("threads").join(".draft"), provider: provider.to_string() };
    places_for(data_root, workspace_dir, &target, folders)
}

fn places_for(data_root: &Path, workspace_dir: &Path, target: &ChatTarget, folders: Vec<PathBuf>) -> crate::skills::Places {
    let slot_home = |provider: &str| {
        crate::harness_account_hub::launch_account(data_root, provider, workspace_dir, &target.thread_id, None)
            .home
            .filter(|home| !home.is_empty())
            .map(PathBuf::from)
    };
    let homes = |provider: &str, ambient: Vec<PathBuf>| -> Vec<PathBuf> {
        // Only the chat's own CLI runs on a slot; every other CLI's home is the ambient one.
        let own = (target.provider == provider).then(|| slot_home(provider)).flatten();
        let mut out: Vec<PathBuf> = Vec::new();
        for home in own.into_iter().chain(ambient) {
            if !out.contains(&home) {
                out.push(home);
            }
        }
        out
    };
    crate::skills::Places {
        folders,
        thread_dir: target.thread_dir.clone(),
        home: crate::skills::home_dir(),
        claude_homes: homes("claude", crate::skills::ambient_claude_homes()),
        codex_homes: homes("codex", crate::skills::ambient_codex_homes()),
        grok_home: crate::skills::ambient_grok_home(),
    }
}

/// The thread's part in a coordinated team, for its briefing: a coordinator,
/// a sub-thread a coordinator started, or neither.
fn coordination(workspace_dir: &Path, thread_id: &str, record: &Map<String, Value>) -> Option<crate::thread_brief::Coordination> {
    use crate::thread_brief::Coordination;
    if record.get(threads::COORDINATOR) == Some(&Value::Bool(true)) {
        return Some(Coordination::Coordinator {
            thread_id: thread_id.to_string(),
            opens_request: record.get(threads::OPENS_REQUEST) == Some(&Value::Bool(true)),
        });
    }
    if record.get(threads::OWN_WORKTREES) != Some(&Value::Bool(true)) {
        return None;
    }
    let parent_id = record.get("parentId").and_then(Value::as_str)?.to_string();
    let parent_title =
        record_of(workspace_dir, &parent_id).and_then(|p| p.get("title").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    Some(Coordination::SubThread { thread_id: thread_id.to_string(), parent_id, parent_title })
}

/// The directory a thread's chat runs in, which its tools resolve relative
/// paths against.
pub fn working_directory(workspace_dir: &Path, target: &ChatTarget) -> Result<String, String> {
    if target.takes_stdin_turns() {
        let own = own_directory(workspace_dir, target);
        fs::create_dir_all(&own).map_err(|e| e.to_string())?;
        return Ok(own.to_string_lossy().into_owned());
    }
    Ok(home_and_others(workspace_dir, target)?.0)
}

/// Where a thread with no repos works: a thread with no project in its
/// scratch folder outside the app's data (`~/.cs/scratch/<id>`), any other
/// in its own folder.
fn own_directory(workspace_dir: &Path, target: &ChatTarget) -> PathBuf {
    crate::threads_home::scratch_of(workspace_dir, &target.thread_id).unwrap_or_else(|| target.thread_dir.clone())
}

/// Claude files a conversation under the folder it ran in, so one a thread
/// had in its folder ([was]) before it worked in [now] (a thread with no
/// project, now in its scratch) is copied under [now] in each account home,
/// once, so its `--resume` finds it.
fn carry_claude_session(data_root: &Path, was: &Path, now: &Path, session: &str) {
    let canonical = |p: &Path| crate::folder_trust::canonical(&p.to_string_lossy());
    let (was, now) = (canonical(was), canonical(now));
    if was == now || session.is_empty() || session.contains(['/', '\\']) {
        return;
    }
    let homes = crate::worktree_move::claude_homes(data_root);
    let file = format!("{session}.jsonl");
    let key = crate::worktree_move::claude_project_key(&now);
    if homes.iter().any(|home| home.join("projects").join(&key).join(&file).is_file()) {
        return;
    }
    crate::worktree_move::carry_claude_project(&was, &now, &homes);
}

/// [id]'s provider and where its CLI is.
fn installed(id: &str) -> Result<(&'static providers::Provider, String), String> {
    let provider = providers::get(id).ok_or_else(|| {
        if providers::added::shaped(id) {
            return "This thread's agent was removed. Add it again in Settings > Connections, or move the thread to another agent.".to_string();
        }
        format!("a {id} chat cannot be started here yet")
    })?;
    let executable = provider.resolve().ok_or_else(|| format!("{} is not installed on this machine", provider.name))?;
    Ok((provider, executable.to_string_lossy().into_owned()))
}

/// What a Claude chat starts: [claude], or `slate-agent` when `slateAgent` is
/// on. It takes Claude Code's own arguments and becomes `claude`, so the rest
/// of the launch is the same.
pub fn claude_executable(claude: String, prefs: &crate::settings::ClaudePrefs) -> Result<String, String> {
    if !prefs.slate_agent {
        return Ok(claude);
    }
    let found = providers::find_cli("slate-agent").ok_or(SLATE_AGENT_MISSING)?;
    Ok(found.to_string_lossy().into_owned())
}

/// What a thread's Codex or Grok chat runs in: its first folder, as a Chat
/// only thread's agent runs in its first worktree; the thread's own
/// directory when it has none. The rest are the other folders it may write.
fn home_and_others(workspace_dir: &Path, target: &ChatTarget) -> Result<(String, Vec<String>), String> {
    let own = own_directory(workspace_dir, target);
    fs::create_dir_all(&own).map_err(|e| e.to_string())?;
    let own = fs::canonicalize(&own).unwrap_or(own).to_string_lossy().into_owned();
    let mut folders = thread_folders(workspace_dir, &target.thread_id);
    if folders.is_empty() {
        return Ok((own, Vec::new()));
    }
    let home = folders.remove(0);
    folders.push(own);
    Ok((home, folders))
}

/// A TOML basic string.
fn toml_str(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

/// The git dirs a linked worktree [checkout] commits into: its `.git` is a
/// file naming `<repo>/.git/worktrees/<name>` (its index and HEAD), whose
/// `commondir` leads back to `<repo>/.git` (the objects and refs). Codex
/// follows that file and keeps the dir it names read-only unless it is
/// named writable itself, so both are. Empty for a checkout with its own
/// `.git` directory.
fn linked_git_dirs(checkout: &str) -> Vec<String> {
    let dirs = || -> Option<[String; 2]> {
        let pointer = fs::read_to_string(Path::new(checkout).join(".git")).ok()?;
        let gitdir = fs::canonicalize(Path::new(checkout).join(pointer.trim().strip_prefix("gitdir:")?.trim())).ok()?;
        let common = fs::read_to_string(gitdir.join("commondir")).ok()?;
        let common = fs::canonicalize(gitdir.join(common.trim())).ok()?;
        Some([gitdir.to_string_lossy().into_owned(), common.to_string_lossy().into_owned()])
    };
    dirs().map(Vec::from).unwrap_or_default()
}

/// The app's `board` permissions profile as config overrides: the working
/// directory and [others] writable, `.git` with them, each of [dirs] too (a
/// linked worktree's git dirs, where a commit writes its index and objects,
/// and `slatectl`'s requests), and the network on. A profile rather than
/// `sandbox_mode`, which makes `.git` read-only.
fn codex_permissions(others: &[String], dirs: &[String]) -> Vec<String> {
    let write = r#"{ "." = "write", ".git" = "write" }"#;
    let mut filesystem: Vec<String> = others.iter().map(|root| format!("{} = {write}", toml_str(root))).collect();
    let mut seen = std::collections::BTreeSet::new();
    for dir in dirs.iter().filter(|d| seen.insert(d.as_str())) {
        filesystem.push(format!(r#"{} = {{ "." = "write" }}"#, toml_str(dir)));
    }
    filesystem.push(format!(r#"":workspace_roots" = {write}"#));
    let profile =
        format!(r#"permissions.board={{ extends = ":workspace", filesystem = {{ {} }}, network = {{ enabled = true }} }}"#, filesystem.join(", "));
    ["-c".into(), r#"default_permissions="board""#.into(), "-c".into(), profile].into()
}

/// The folder `slatectl` files this chat's requests in, where no folder of
/// [others] holds it: a thread with no project works in its scratch, outside
/// its own directory.
fn slatectl_dir(target: &ChatTarget, others: &[String]) -> Option<String> {
    let dir = crate::questions::pane_dir(target).join(crate::slatectl_catalog::DIR_NAME);
    fs::create_dir_all(&dir).ok()?;
    let dir = fs::canonicalize(&dir).ok()?;
    (!others.iter().any(|root| dir.starts_with(root))).then(|| dir.to_string_lossy().into_owned())
}

/// Codex's own profile with no sandbox, for a thread on full access. Its
/// policy there is never to ask, so a sandboxed command could only fail: npm's
/// cache, `slatectl`'s requests and a browser are all outside the checkouts.
const CODEX_FULL_ACCESS: &str = r#"default_permissions=":danger-full-access""#;

/// The permissions a thread's Codex runs under: the `board` profile where the
/// chat [asks], which the operator's approval lifts, else no sandbox.
fn codex_access(asks: bool, others: &[String], dirs: &[String]) -> Vec<String> {
    if asks {
        codex_permissions(others, dirs)
    } else {
        vec!["-c".into(), CODEX_FULL_ACCESS.into()]
    }
}

/// The path as Codex keys `[projects.*]`.
fn codex_trust_key(path: &str) -> String {
    let mut key = if cfg!(windows) { path.replace('/', "\\").to_lowercase() } else { path.replace('\\', "/") };
    let floor = if cfg!(windows) { 3 } else { 1 };
    while key.len() > floor && (key.ends_with('/') || key.ends_with('\\')) {
        key.pop();
    }
    key
}

/// The `[projects.'…']` tables trusted in [toml].
fn codex_trusted_keys(toml: &str) -> Vec<String> {
    let header = regex::Regex::new(r#"^\s*\[projects\.(?:'(.+?)'|"(.+?)")\]\s*$"#).expect("projects header");
    let trusted = regex::Regex::new(r#"^trust_level\s*=\s*["']trusted["']\s*$"#).expect("trust line");
    let lines: Vec<&str> = toml.lines().collect();
    let mut out = Vec::new();
    for (i, line) in lines.iter().enumerate() {
        let Some(m) = header.captures(line) else { continue };
        let key = m.get(1).or(m.get(2)).map_or("", |k| k.as_str());
        for next in &lines[i + 1..] {
            let next = next.trim();
            if next.starts_with('[') {
                break;
            }
            if trusted.is_match(next) {
                out.push(key.to_string());
                break;
            }
        }
    }
    out
}

/// Codex's trusted projects as one config override: a fresh worktree is
/// trusted nowhere, and Codex refuses commands there. The operator's own
/// trusted projects are carried, since the override replaces the table;
/// the thread's checkouts are added where trust is allowed, and a folder
/// the operator refused is dropped. Empty when nothing is trusted.
pub(crate) fn codex_trust(config: &str, checkouts: &[&String], status: &dyn Fn(&str) -> crate::folder_trust::Status) -> Vec<String> {
    use crate::folder_trust::Status;
    let mut keys: std::collections::BTreeSet<String> = codex_trusted_keys(config).into_iter().collect();
    for path in checkouts.iter().filter(|p| !p.trim().is_empty() && status(p).allows_trust()) {
        keys.insert(codex_trust_key(path));
    }
    keys.retain(|k| !k.is_empty() && status(k) != Status::NotTrusted);
    if keys.is_empty() {
        return Vec::new();
    }
    let tables: Vec<String> = keys.iter().map(|k| format!(r#"{} = {{ trust_level = "trusted" }}"#, toml_str(k))).collect();
    vec!["-c".into(), format!("projects={{ {} }}", tables.join(", "))]
}

/// The Codex chat: `codex app-server` in the thread's first folder. The
/// model, the conversation and the approval policy go over its pipe.
pub fn codex_launch(data_root: &Path, workspace_dir: &Path, target: &ChatTarget, wired: &Wired) -> Result<Launch, String> {
    let (_, executable) = installed(&target.provider)?;
    let (cwd, others) = home_and_others(workspace_dir, target)?;
    let mut args = vec!["app-server".to_string()];
    let mut dirs: Vec<String> = std::iter::once(&cwd).chain(&others).flat_map(|c| linked_git_dirs(c)).collect();
    dirs.extend(slatectl_dir(target, &others));
    args.extend(codex_access(asks_before_tools(workspace_dir, &target.thread_id), &others, &dirs));
    // The account's slot is the chat's home: its MCP servers go in as `-c`
    // overrides, so nothing is written into it.
    let account = crate::harness_account_hub::launch_account(data_root, "codex", workspace_dir, &target.thread_id, None);
    let config = account
        .home
        .clone()
        .map(PathBuf::from)
        .or_else(crate::codex_ask::codex_home)
        .and_then(|home| fs::read_to_string(home.join("config.toml")).ok())
        .unwrap_or_default();
    let status = |path: &str| crate::folder_trust::status_of(data_root, path);
    let checkouts: Vec<&String> = std::iter::once(&cwd).chain(&others).collect();
    args.extend(codex_trust(&config, &checkouts, &status));
    let mut env = Vec::new();
    if let Some(server) = &wired.server {
        let seconds = crate::chat_mcp::tool_seconds(workspace_dir);
        let (config, variables) = crate::chat_mcp::codex_config(server, seconds);
        args.extend(config);
        env = variables;
    }
    args.extend(crate::mcp_servers::codex_overrides(&wired.own));
    if let Some(home) = &account.home {
        env.push(("CODEX_HOME".to_string(), home.clone()));
    }
    let briefing = new_briefing(workspace_dir, target, wired);
    Ok(Launch { executable, args, cwd, env, briefing, account: Some((account.slot, account.home.unwrap_or_default())), on: None })
}

/// The briefing, for a conversation that has not had it: a resumed one has.
fn new_briefing(workspace_dir: &Path, target: &ChatTarget, wired: &Wired) -> Option<String> {
    let (_, briefing) = wired.brief.as_ref()?;
    stored_session(workspace_dir, target).is_none().then(|| briefing.clone())
}

/// The first words a new conversation gets: the briefing, then the operator's,
/// marked as theirs so the agent acts on them rather than waiting for them.
pub fn briefed_turn(briefing: Option<String>, words: &str) -> String {
    match briefing {
        Some(briefing) => format!("{briefing}\n\n{FIRST_MESSAGE}\n\n{words}"),
        None => words.to_string(),
    }
}

const FIRST_MESSAGE: &str = "---\n\nThe operator's first message:";

/// What the operator changed on a thread after its conversation began, which
/// its next turn of its own carries once, on every harness.
#[derive(Default, Clone, Debug, PartialEq)]
pub struct Owed {
    /// The coordinator section: the operator made it a coordinator (setCoordinator).
    pub coordinator: Option<String>,
}

/// The coordinator section of the briefing thread [thread_id] is owed, once:
/// the operator made it a coordinator (setCoordinator) after its
/// conversation began. Taking it clears the record's marker, so it is
/// `Some` for one turn only.
pub fn owed_coordinator_section(workspace_dir: &Path, thread_id: &str) -> Option<String> {
    if !threads::take_coordinator_brief(workspace_dir, thread_id) {
        return None;
    }
    let record = record_of(workspace_dir, thread_id)?;
    coordination(workspace_dir, thread_id, &record).map(|c| crate::thread_brief::coordination_section(&c))
}

/// Everything thread [thread_id] is owed at its next turn, taken.
pub fn owed(workspace_dir: &Path, thread_id: &str) -> Owed {
    Owed { coordinator: owed_coordinator_section(workspace_dir, thread_id) }
}

/// A turn's words with [owed] ahead of them once: a new conversation's
/// [briefing] that has the coordinator section already takes nothing more,
/// one written before the change takes it at its end, and a running
/// conversation gets it ahead of the operator's words.
pub fn owed_turn(briefing: Option<String>, owed: Owed, words: &str) -> String {
    match briefing {
        Some(mut briefing) => {
            if let Some(section) = owed.coordinator.filter(|s| !briefing.contains(s.trim())) {
                briefing = format!("{briefing}\n\n{section}");
            }
            briefed_turn(Some(briefing), words)
        }
        None => match owed.coordinator {
            Some(section) => format!("{section}\n\n---\n\n{CONVERTED_NOTE}\n\n{OPERATOR_MESSAGE}\n\n{words}"),
            None => words.to_string(),
        },
    }
}

/// The `from.kind` of that relay in the transcript, which the chat draws as
/// a "made an orchestrator" card ([crate::team]'s `madeCoordinator`).
pub const MADE_COORDINATOR: &str = "coordinator";

/// What a conversation on a turn is sent the moment the operator makes it a
/// coordinator (setCoordinator): coordinator [section], which it would
/// otherwise see only with the operator's next message, while it may be
/// running the work as sub-agents.
pub fn converted_now(section: &str) -> String {
    format!("{}\n\n---\n\n{}", section.trim(), crate::thread_brief::render("coordinator/converted_now", &[]))
}

const CONVERTED_NOTE: &str = "The operator has made this thread an orchestrator: the section above holds from now on, beside your briefing.";

const OPERATOR_MESSAGE: &str = "The operator's message:";

#[cfg(test)]
mod briefed_turn_tests {
    use super::*;

    #[test]
    fn the_operators_words_follow_the_briefing_marked_as_theirs() {
        let sent = briefed_turn(Some("Briefing.".into()), "Fix the build.");
        assert_eq!(sent, "Briefing.\n\n---\n\nThe operator's first message:\n\nFix the build.");
    }

    #[test]
    fn a_briefed_conversation_gets_the_words_alone() {
        assert_eq!(briefed_turn(None, "Fix the build."), "Fix the build.");
    }

    #[test]
    fn a_thread_made_a_coordinator_is_told_once_at_its_next_turn() {
        let ws = std::env::temp_dir().join(format!("cs-engine-owed-coordinator-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        fs::create_dir_all(&ws).unwrap();
        threads::seed_threads(&ws, r#"[{"id":"t-1","title":"Lead","dir":"t-1"}]"#);
        assert_eq!(owed_coordinator_section(&ws, "t-1"), None, "nothing is owed before the operator asks");
        threads::set_coordinator(&ws, "t-1").unwrap();

        let section = owed_coordinator_section(&ws, "t-1").expect("owed after setCoordinator");
        let coordinator = crate::thread_brief::Coordination::Coordinator { thread_id: "t-1".into(), opens_request: false };
        assert_eq!(section, crate::thread_brief::coordination_section(&coordinator));
        assert!(section.contains("t-1"));
        assert_eq!(owed_coordinator_section(&ws, "t-1"), None, "delivered once");

        // A running conversation gets it ahead of the operator's words.
        let owed = Owed { coordinator: Some(section.clone()) };
        let sent = owed_turn(None, owed.clone(), "Split it up.");
        assert!(sent.starts_with(&section), "{sent}");
        assert!(sent.contains(CONVERTED_NOTE), "{sent}");
        assert!(sent.ends_with("The operator's message:\n\nSplit it up."), "{sent}");
        // A new conversation whose briefing has it already does not get it twice.
        let briefing = format!("Briefing.\n\n{section}");
        let fresh = owed_turn(Some(briefing.clone()), owed.clone(), "Split it up.");
        assert_eq!(fresh, briefed_turn(Some(briefing), "Split it up."));
        assert_eq!(fresh.matches(section.trim()).count(), 1);
        // One briefed before the change takes it at the briefing's end, once.
        let stale = owed_turn(Some("Briefing.".into()), owed, "Split it up.");
        assert_eq!(stale.matches(section.trim()).count(), 1);
        assert!(stale.starts_with("Briefing.") && stale.ends_with("first message:\n\nSplit it up."), "{stale}");
        assert_eq!(owed_turn(None, Owed::default(), "Split it up."), "Split it up.");
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn a_coordinator_told_mid_turn_gets_its_section_then_the_stop_sub_agents_note() {
        let coordinator = crate::thread_brief::Coordination::Coordinator { thread_id: "t-1".into(), opens_request: false };
        let section = crate::thread_brief::coordination_section(&coordinator);
        let sent = converted_now(&section);
        assert!(sent.starts_with(section.trim()), "{sent}");
        assert!(sent.contains("SUB-THREADS, NEVER SUB-AGENTS"), "{sent}");
        assert!(sent.ends_with("end your turn once those are started."), "{sent}");
        assert!(!sent.contains("{{"), "{sent}");
    }

    #[test]
    fn the_relay_that_makes_a_thread_a_coordinator_reads_as_its_card() {
        let marked = |text: &str, kind: &str| {
            let line = threads::relay_turn_line("claude", text, "2026-12-05T10:00:01.000Z");
            let mut r: serde_json::Value = serde_json::from_str(&line).unwrap();
            r["from"] = serde_json::json!({"kind": kind, "threadId": "t-1"});
            r.to_string()
        };
        let lines =
            [user_turn_record("claude", "Clean up the widgets.", Some("u-1")), marked("Coordinate.", MADE_COORDINATOR), marked("Other.", "other")];
        let chat = crate::team::project_desk_chat("claude", &lines.join("\n"), None, Vec::new()).unwrap();
        let relays: Vec<_> = chat.messages.iter().filter(|m| m.kind == crate::link_chat::Kind::Relay).collect();
        assert_eq!(relays.len(), 2);
        assert_eq!(relays[0].text, "Coordinate.");
        assert_eq!(chat.extras[&relays[0].id]["madeCoordinator"], serde_json::json!({"threadId": "t-1"}));
        // Any other relay stays a plain one.
        assert!(chat.extras.get(&relays[1].id).is_none_or(|e| !e.contains_key("madeCoordinator")));
    }

    #[test]
    fn a_section_that_did_not_reach_a_coordinator_is_owed_again() {
        let ws = std::env::temp_dir().join(format!("cs-engine-owe-again-{}", std::process::id()));
        let _ = fs::remove_dir_all(&ws);
        fs::create_dir_all(&ws).unwrap();
        threads::seed_threads(&ws, r#"[{"id":"t-1","title":"Lead","dir":"t-1"},{"id":"t-2","title":"Plain","dir":"t-2"}]"#);
        threads::set_coordinator(&ws, "t-1").unwrap();
        assert!(owed_coordinator_section(&ws, "t-1").is_some());
        threads::owe_coordinator_brief(&ws, "t-1").unwrap();
        assert!(owed_coordinator_section(&ws, "t-1").is_some(), "taken at the next turn after all");
        // A thread that does not coordinate is owed nothing.
        threads::owe_coordinator_brief(&ws, "t-2").unwrap();
        assert_eq!(owed_coordinator_section(&ws, "t-2"), None);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn the_briefing_does_not_tell_the_agent_to_wait_past_a_message() {
        let closing = crate::thread_brief::render("chat-only/closing", &[]);
        assert!(closing.contains("act on it now"), "{closing}");
    }
}

/// What the thread's next turn runs on: its model pick, as its chat's
/// provider reads it.
pub fn pick(workspace_dir: &Path, target: &ChatTarget) -> providers::Pick {
    providers::get(&target.provider).map(|provider| providers::pick(workspace_dir, &target.thread_id, provider)).unwrap_or_default()
}

/// A Codex turn on [pick], which goes with each turn.
pub fn codex_turn(pick: providers::Pick, text: String) -> crate::codex_chat::Turn {
    crate::codex_chat::Turn { text, model: pick.model, effort: pick.effort, compact: false }
}

/// The turns that move a running Claude Code chat from [on] to [pick]:
/// `/model` when the model changed, and `/effort` when the level did, or
/// with a new model, so the level is the pick's whatever that model starts
/// on. Claude Code runs each as a local command, at no cost, and the turns
/// after it are on what it set.
pub fn claude_switch(on: &providers::Pick, pick: &providers::Pick) -> Vec<String> {
    let model = pick.model.as_deref().filter(|_| on.model != pick.model);
    let effort = pick.effort.as_deref().filter(|_| model.is_some() || on.effort != pick.effort);
    [("model", model), ("effort", effort)]
        .into_iter()
        .filter_map(|(command, value)| Some(threads::claude_user_turn(&format!("/{command} {}", value?))))
        .collect()
}

/// Whether a Claude Code chat said it takes `/model` and `/effort` as turns:
/// the newest of its [lines] (newest first) that lists its commands, which
/// a `system/init`, a `commands_changed` and its answer to `initialize` do.
/// None when none does yet.
pub fn claude_takes_switch<'a>(lines: impl Iterator<Item = &'a [u8]>) -> Option<bool> {
    let has = |bytes: &[u8], needle: &[u8]| bytes.windows(needle.len()).any(|w| w == needle);
    for line in lines.filter(|l| has(l, b"\"slash_commands\"") || has(l, b"\"commands\"")) {
        let Ok(parsed) = serde_json::from_slice::<Value>(line) else { continue };
        let listed = parsed.get("commands").or_else(|| parsed.pointer("/response/response/commands"));
        let names: Vec<String> = match parsed.get("slash_commands") {
            Some(names) => crate::chat::slash::parse_init_slash_commands(Some(names)),
            None => crate::chat::slash::parse_command_list(listed),
        }
        .into_iter()
        .map(|c| c.name)
        .collect();
        if !names.is_empty() {
            return Some(crate::chat::claude::TUNING_COMMANDS.iter().all(|c| names.iter().any(|n| n == c)));
        }
    }
    None
}

/// [record], a turn's, naming the [pick] it goes to the agent on, which is
/// how the chat marks the turn a new model or level starts at. Any other
/// record is returned as it is.
pub fn turn_record_on(record: &str, pick: &providers::Pick) -> String {
    let Ok(Value::Object(mut turn)) = serde_json::from_str::<Value>(record) else {
        return record.to_string();
    };
    if turn.get("kind").and_then(Value::as_str) != Some("turn") {
        return record.to_string();
    }
    for (key, value) in [("model", &pick.model), ("effort", &pick.effort)] {
        if let Some(value) = value.as_deref().filter(|v| !v.is_empty()) {
            turn.insert(key.into(), value.into());
        }
    }
    dart_json(&Value::Object(turn))
}

/// A random version 4 UUID, which is what Grok names a session with.
pub(crate) fn new_session_id() -> String {
    let mut b: [u8; 16] = rand::random();
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let hex: String = b.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

/// One Grok turn, and the session it runs in.
pub struct GrokTurn {
    pub launch: Launch,
    pub session: String,
}

/// `grok -p <prompt>` as a streaming-json
/// process, resuming the conversation the chat last had or naming a new one.
/// `--always-approve` is on, as it is in the app: Grok has nothing to ask over.
/// It runs in a home of its own (`grok_home`), which is where its tools, its
/// sign-in and its conversations are; a conversation that home does not
/// have starts anew, with the briefing ahead of the operator's words.
pub fn grok_turn(data_root: &Path, workspace_dir: &Path, target: &ChatTarget, prompt: &str, wired: &Wired) -> Result<GrokTurn, String> {
    let (provider, executable) = installed(&target.provider)?;
    let (cwd, others) = home_and_others(workspace_dir, target)?;
    let folders: Vec<String> = std::iter::once(cwd.clone()).chain(others).collect();
    let seconds = crate::chat_mcp::tool_seconds(workspace_dir);
    let account = crate::harness_account_hub::launch_account(data_root, "grok", workspace_dir, &target.thread_id, None);
    let slot_home = account.home.as_deref().map(Path::new);
    let home = crate::grok_home::prepare(data_root, target, &folders, wired.server.as_ref(), &wired.own, seconds, slot_home)?;
    let resumed = stored_session(workspace_dir, target).filter(|session| crate::grok_home::has_session(target, session));
    let briefing = match (&resumed, &wired.brief) {
        (None, Some((_, briefing))) => Some(briefing.clone()),
        _ => None,
    };
    let words = owed_turn(briefing, wired.owed.clone(), prompt);
    let mut args: Vec<String> =
        ["-p", words.as_str(), "--no-auto-update", "--always-approve", "--output-format", "streaming-json"].map(String::from).into();
    let on = providers::pick(workspace_dir, &target.thread_id, provider);
    for (flag, value) in [("--model", &on.model), ("--reasoning-effort", &on.effort)] {
        if let Some(value) = value {
            args.extend([flag.to_string(), value.clone()]);
        }
    }
    if let Some((pointer, _)) = &wired.brief {
        args.extend(["--rules".into(), pointer.clone()]);
    }
    args.extend(["--cwd".into(), cwd.clone()]);
    let env = vec![(crate::grok_home::HOME_VARIABLE.to_string(), home)];
    let session = match resumed {
        Some(session) => {
            args.extend(["--resume".into(), session.clone()]);
            session
        }
        None => {
            let session = new_session_id();
            args.extend(["--session-id".into(), session.clone()]);
            session
        }
    };
    let account = Some((account.slot, account.home.unwrap_or_default()));
    Ok(GrokTurn { launch: Launch { executable, args, cwd, env, account, on: Some(on), ..Launch::default() }, session })
}

/// One Antigravity turn: its process, and what its driver sends it.
pub struct AntigravityTurn {
    pub launch: Launch,
    pub plan: crate::antigravity_chat::Plan,
}

/// `agy acp` for one turn (`antigravity_chat` drives it), in a Gemini folder
/// of its own (`antigravity_home`, through `--gemini-dir`), the thread's
/// model pick set on the session. `--dangerously-skip-permissions` is on, as Grok's
/// `--always-approve` is: there is nobody to ask over the turn's pipe.
/// CommandSlateMCP and the operator's servers go in `session/new`, and a
/// conversation the folder does not have starts anew, the briefing ahead of
/// the operator's words.
pub fn antigravity_turn(data_root: &Path, workspace_dir: &Path, target: &ChatTarget, prompt: &str, wired: &Wired) -> Result<AntigravityTurn, String> {
    let (provider, executable) = installed(&target.provider)?;
    let (cwd, others) = home_and_others(workspace_dir, target)?;
    if let Some(agent) = providers::added::agent(provider.id) {
        return added_turn(data_root, workspace_dir, target, prompt, wired, (agent, provider, executable), (cwd, others));
    }
    if provider.id == providers::muse::MUSE.id {
        return Ok(muse_turn(data_root, workspace_dir, target, prompt, wired, (provider, executable), (cwd, others)));
    }
    let account = crate::harness_account_hub::launch_account(data_root, provider.id, workspace_dir, &target.thread_id, None);
    let home = crate::antigravity_home::prepare(target, account.home.as_deref().map(Path::new))?;
    let resume = stored_session(workspace_dir, target).filter(|session| crate::antigravity_home::has_session(target, session));
    let mut args: Vec<String> = ["acp", "--dangerously-skip-permissions", crate::antigravity_home::HOME_FLAG, home.as_str()].map(String::from).into();
    for other in &others {
        args.extend(["--add-dir".to_string(), other.clone()]);
    }
    // `agy acp` refuses `--model` and `--effort`: the driver sets them on the session.
    let on = providers::pick(workspace_dir, &target.thread_id, provider);
    let plan = crate::antigravity_chat::Plan {
        model: on.model.clone(),
        effort: on.effort.clone(),
        cwd: cwd.clone(),
        others: others.clone(),
        servers: crate::antigravity_home::mcp_servers(wired.server.as_ref(), &wired.own),
        resume,
        words: owed_turn(None, wired.owed.clone(), prompt),
        briefed: owed_turn(wired.brief.as_ref().map(|(_, briefing)| briefing.clone()), wired.owed.clone(), prompt),
        added: None,
    };
    let account = Some((account.slot, account.home.unwrap_or_default()));
    // No variable moves Antigravity's folder: the flag does.
    Ok(AntigravityTurn { launch: Launch { executable, args, cwd, account, on: Some(on), ..Launch::default() }, plan })
}

/// A turn of an ACP agent the operator added: its own command, in its own
/// folder and sign-in, carrying on the conversation it last named. Its
/// permission requests wait for the operator where the thread asks before tools.
fn added_turn(
    data_root: &Path,
    workspace_dir: &Path,
    target: &ChatTarget,
    prompt: &str,
    wired: &Wired,
    (agent, provider, executable): (&providers::added::Agent, &'static providers::Provider, String),
    (cwd, others): (String, Vec<String>),
) -> Result<AntigravityTurn, String> {
    let args = providers::added::split(&agent.command)?.into_iter().skip(1).collect();
    let on = providers::pick(workspace_dir, &target.thread_id, provider);
    let relay = wired.server.as_ref().and(wired.relay.clone()).map(|launch| {
        let environment = crate::chat_mcp::environment(data_root, workspace_dir, target);
        crate::chat_mcp::Server::Relay { launch, environment }
    });
    let mut stdio_servers = crate::antigravity_home::mcp_servers(relay.as_ref(), &wired.own);
    stdio_servers.retain(|server| server.get("command").is_some());
    let plan = crate::antigravity_chat::Plan {
        model: on.model.clone().filter(|_| !agent.offers.models.is_empty()),
        effort: on.effort.clone(),
        cwd: cwd.clone(),
        others,
        servers: crate::antigravity_home::mcp_servers(wired.server.as_ref(), &wired.own),
        resume: stored_session(workspace_dir, target),
        words: owed_turn(None, wired.owed.clone(), prompt),
        briefed: owed_turn(wired.brief.as_ref().map(|(_, briefing)| briefing.clone()), wired.owed.clone(), prompt),
        added: Some(crate::antigravity_chat::Added {
            model_option: agent.offers.model_option.clone(),
            effort_option: agent.offers.effort_option.clone(),
            stdio_servers,
            asks: asks_before_tools(workspace_dir, &target.thread_id),
        }),
    };
    Ok(AntigravityTurn { launch: Launch { executable, args, cwd, env: agent.variables(), on: Some(on), ..Launch::default() }, plan })
}

/// A turn of Muse Code: `muse acp` on the operator's own sign-in, driven as an
/// added agent's is. The model is set on the session, where the CLI still
/// lists it (`providers::muse::offers`), and the reasoning level on the
/// process. A thread that asks before tools gets Muse Code's permission
/// requests as cards; on full access each is allowed and its shell is unsandboxed.
fn muse_turn(
    data_root: &Path,
    workspace_dir: &Path,
    target: &ChatTarget,
    prompt: &str,
    wired: &Wired,
    (provider, executable): (&'static providers::Provider, String),
    (cwd, others): (String, Vec<String>),
) -> AntigravityTurn {
    let executable = providers::muse::runner(Path::new(&executable)).to_string_lossy().into_owned();
    let offers =
        providers::muse::offers(&executable, &data_root.join("acp-check"), |exe, args, folder| crate::antigravity_chat::look(exe, args, &[], folder))
            .unwrap_or_default();
    let on = providers::pick(workspace_dir, &target.thread_id, provider);
    let relay = wired.server.as_ref().and(wired.relay.clone()).map(|launch| {
        let environment = crate::chat_mcp::environment(data_root, workspace_dir, target);
        crate::chat_mcp::Server::Relay { launch, environment }
    });
    let mut stdio_servers = crate::antigravity_home::mcp_servers(relay.as_ref(), &wired.own);
    stdio_servers.retain(|server| server.get("command").is_some());
    let models: Vec<String> = offers.models.iter().map(|m| m.id.clone()).collect();
    let asks = asks_before_tools(workspace_dir, &target.thread_id);
    let plan = crate::antigravity_chat::Plan {
        model: providers::muse::offered(on.model.clone(), &models),
        // Not a session option: `turn_args` sets it on the process.
        effort: None,
        cwd: cwd.clone(),
        others,
        servers: crate::antigravity_home::mcp_servers(wired.server.as_ref(), &wired.own),
        resume: stored_session(workspace_dir, target),
        words: owed_turn(None, wired.owed.clone(), prompt),
        briefed: owed_turn(wired.brief.as_ref().map(|(_, briefing)| briefing.clone()), wired.owed.clone(), prompt),
        added: Some(crate::antigravity_chat::Added {
            model_option: offers.model_option.or(Some("model".to_string())),
            effort_option: None,
            stdio_servers,
            asks,
        }),
    };
    let args = providers::muse::turn_args(on.effort.as_deref(), asks);
    AntigravityTurn { launch: Launch { executable, args, cwd, on: Some(on), ..Launch::default() }, plan }
}

/// The chat as a stream-json process in the
/// thread's own directory, with the thread's folders added to it, on the
/// thread's model pick, resuming the conversation it last had.
/// [prefs] are the operator's settings a Claude Code launch takes. It runs on
/// the account slot the thread resolves to, its conversation carried there.
pub fn launch(
    data_root: &Path,
    workspace_dir: &Path,
    target: &ChatTarget,
    prefs: &crate::settings::ClaudePrefs,
    wired: &Wired,
) -> Result<Launch, String> {
    let hide_attribution = prefs.hide_attribution;
    let (provider, own_cli) = installed(&target.provider)?;
    // Slate takes the same arguments; the operator's Claude Code settings are not its.
    let claude = provider.id == "claude";
    let executable = if claude { claude_executable(own_cli, prefs)? } else { own_cli };
    fs::create_dir_all(&target.thread_dir).map_err(|e| e.to_string())?;
    // Where it works, as the brief and the other providers say: a thread with no project in its scratch folder.
    let own = own_directory(workspace_dir, target);
    fs::create_dir_all(&own).map_err(|e| e.to_string())?;
    let mut args: Vec<String> = [
        "-p",
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--include-partial-messages",
        "--verbose",
        "--forward-subagent-text",
    ]
    .map(String::from)
    .into();
    // A pick made while it runs reaches it as turns (`claude_switch`).
    let on = providers::pick(workspace_dir, &target.thread_id, provider);
    for (flag, value) in [("--model", &on.model), ("--effort", &on.effort)] {
        if let Some(value) = value {
            args.extend([flag.to_string(), value.clone()]);
        }
    }
    if let Some((pointer, _)) = &wired.brief {
        args.extend(["--append-system-prompt".into(), pointer.clone()]);
    }
    let mut env = if claude { prefs.env() } else { Vec::new() };
    if wired.server.is_some() || !wired.own.is_empty() {
        let config = crate::chat_mcp::claude_config(target, wired.server.as_ref(), &wired.own)?;
        args.extend(["--mcp-config".into(), config]);
    }
    if wired.server.is_some() {
        let millis = crate::chat_mcp::tool_seconds(workspace_dir) * 1000;
        env.push(("MCP_TOOL_TIMEOUT".to_string(), millis.to_string()));
    }
    args.extend(["--permission-mode".into(), permission_mode(workspace_dir, &target.thread_id).into()]);
    args.extend(["--permission-prompt-tool".into(), PERMISSION_PROMPT.into()]);
    if let Some(settings) = launch_settings(workspace_dir, hide_attribution, wired.relay.as_ref(), target) {
        args.extend(["--settings".into(), settings]);
    }
    let session = stored_session(workspace_dir, target);
    if let Some(session) = session.as_ref().filter(|_| claude) {
        carry_claude_session(data_root, &target.thread_dir, &own, session);
    }
    let account = crate::harness_account_hub::launch_account(data_root, provider.id, workspace_dir, &target.thread_id, session.as_deref());
    env.extend(account.env);
    // A conversation no account home has any more starts anew, unannounced.
    if let Some(session) = account.resume {
        args.extend(["--resume".into(), session]);
    }
    // Variadic, so it goes last. The attachments' folder is one of them:
    // nobody is asked here, so a file outside the chat's folders is refused.
    let mut folders = thread_folders(workspace_dir, &target.thread_id);
    let dropped = workspace_dir.join(DROPPED);
    if fs::create_dir_all(&dropped).is_ok() {
        folders.push(dropped.to_string_lossy().into_owned());
    }
    // Working outside its folder, it still reads its panes and shown files there.
    if own != target.thread_dir {
        folders.push(target.thread_dir.to_string_lossy().into_owned());
    }
    args.push("--add-dir".into());
    args.extend(folders);
    let cwd = own.to_string_lossy().into_owned();
    let briefing = new_briefing(workspace_dir, target, wired);
    Ok(Launch { executable, args, cwd, env, briefing, account: Some((account.slot, account.home.unwrap_or_default())), on: Some(on) })
}

/// Where the thread works, spelled as the disk spells it: each folder's
/// worktree when the thread has one for it, as its briefing names, else the
/// folder. The record keeps folders lowercased, and the CLI refuses a launch
/// for a missing one.
fn thread_folders(workspace_dir: &Path, thread_id: &str) -> Vec<String> {
    let records = threads::read_threads(workspace_dir).unwrap_or_default();
    let by_id = |id: &str| records.iter().rev().find(|r| r.get("id").and_then(Value::as_str) == Some(id));
    let Some(record) = by_id(thread_id) else {
        return Vec::new();
    };
    let owner = record.as_object().and_then(threads::worktree_owner_id).and_then(by_id).unwrap_or(record);
    let worktree_of = |folder: &str| {
        let want = crate::worktrees::normalize_folder(folder);
        let field = |w: &'_ Value, key: &str| w.get(key).and_then(Value::as_str).map(str::to_string);
        owner
            .get("worktrees")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .find(|w| field(w, "folder").is_some_and(|f| crate::worktrees::normalize_folder(&f) == want))
            .and_then(|w| field(w, "path"))
            .filter(|path| Path::new(path).is_dir())
    };
    // A repo worked in place: on Linux its lowercased name is another folder, or none.
    let spelt = |folder: &str| crate::worktrees::spelt_of(record, folder).unwrap_or_else(|| crate::worktrees::spelt_on_disk(folder));
    record
        .get("folders")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter_map(|folder| fs::canonicalize(worktree_of(folder).unwrap_or_else(|| spelt(folder))).ok())
        .filter(|path| path.is_dir())
        .map(|path| path.to_string_lossy().into_owned())
        .collect()
}

/// The chat-session file: the harness's own conversation id per chat.
fn sessions_file(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join("director-chat-sessions.json")
}

fn session_key(target: &ChatTarget) -> String {
    format!("{}::{}", target.thread_id, target.provider)
}

fn read_sessions(workspace_dir: &Path) -> Map<String, Value> {
    fs::read_to_string(sessions_file(workspace_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// The conversation this chat last had, for `--resume`.
pub fn stored_session(workspace_dir: &Path, target: &ChatTarget) -> Option<String> {
    read_sessions(workspace_dir).get(&session_key(target))?.get("session_id")?.as_str().filter(|id| !id.is_empty()).map(String::from)
}

/// Keeps [session_id] as this chat's conversation; None forgets it, after a
/// resume the harness no longer has.
pub fn store_session(workspace_dir: &Path, target: &ChatTarget, session_id: Option<&str>) {
    let mut all = read_sessions(workspace_dir);
    match session_id {
        Some(id) => {
            let entry = json!({"session_id": id, "updated": threads::dart_utc_now()});
            all.insert(session_key(target), entry);
        }
        None => {
            all.remove(&session_key(target));
        }
    }
    let file = sessions_file(workspace_dir);
    let tmp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    if fs::write(&tmp, dart_json_indented(&Value::Object(all))).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

/// Forgets every conversation [thread_id]'s chats kept in [workspace_dir],
/// for a thread that leaves it: the harness keys a resume by the old folder.
pub fn forget_sessions(workspace_dir: &Path, thread_id: &str) {
    let mut all = read_sessions(workspace_dir);
    let prefix = format!("{thread_id}::");
    let before = all.len();
    all.retain(|key, _| !key.starts_with(&prefix));
    if all.len() == before {
        return;
    }
    let file = sessions_file(workspace_dir);
    let tmp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    if fs::write(&tmp, dart_json_indented(&Value::Object(all))).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

/// The workspace's folder of files attached to a turn.
const DROPPED: &str = "dropped";

/// How long a copied attachment is kept there.
const DROPPED_MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);

/// Copies the operator's [files] into the workspace's `dropped/`, as the
/// composer does on send, and returns the copies. Older copies are cleared
/// first, and a file that cannot be copied is left out: the turn still goes.
pub fn attach(workspace_dir: &Path, files: &[String]) -> Vec<String> {
    attach_into(&workspace_dir.join(DROPPED), files)
}

/// [attach] into [folder]: a teammate's copies go under its own scratch
/// folder, the one place its chat can read them.
pub fn attach_into(folder: &Path, files: &[String]) -> Vec<String> {
    if files.is_empty() || fs::create_dir_all(folder).is_err() {
        return Vec::new();
    }
    prune_dropped(folder);
    files
        .iter()
        .filter_map(|file| {
            let source = Path::new(file);
            let copy = folder.join(source.file_name()?);
            if !source.is_file() {
                return None;
            }
            // Already here (a paired computer sent it in first): copying a
            // file onto itself would empty it.
            let same = fs::canonicalize(source).ok().is_some_and(|s| fs::canonicalize(&copy).ok() == Some(s));
            (same || fs::copy(source, &copy).is_ok()).then(|| copy.to_string_lossy().into_owned())
        })
        .collect()
}

fn prune_dropped(dropped: &Path) {
    let Ok(entries) = fs::read_dir(dropped) else {
        return;
    };
    for entry in entries.flatten() {
        let old = entry
            .metadata()
            .ok()
            .filter(|m| m.is_file())
            .and_then(|m| m.modified().ok())
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > DROPPED_MAX_AGE);
        if old {
            let _ = fs::remove_file(entry.path());
        }
    }
}

/// The turn as the composer sends it: the words, then the attached-files
/// line for the [attached] paths, which is read back as attachments.
pub fn turn_text(words: &str, attached: &[String]) -> String {
    if attached.is_empty() {
        return words.to_string();
    }
    let line = format!("Attached file(s): {}", attached.join(", "));
    if words.is_empty() {
        line
    } else {
        format!("{words} — {line}")
    }
}

/// An operator's turn as the transcript keeps it, with
/// [id] the turn's checkpoint key when it has one.
pub fn user_turn_record(provider: &str, text: &str, id: Option<&str>) -> String {
    user_turn_record_referring(provider, text, id, &[])
}

/// An operator's turn that refers to other threads (tref1): [refs] as the
/// wire's `ThreadRef`s, kept on the record for the chips under its message.
pub fn user_turn_record_referring(provider: &str, text: &str, id: Option<&str>, refs: &[Value]) -> String {
    let mut record = json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "turn",
        "role": "user",
        "text": text,
    });
    if let Some(id) = id {
        record["id"] = id.into();
    }
    if !refs.is_empty() {
        record["threadRefs"] = refs.into();
    }
    dart_json(&record)
}

/// Marks an operator's turn that came from outside the thread's own window
/// (`slatectl thread send` in a terminal, which anything there could run):
/// kept as the operator's words, never counted as typed in the thread (ship1).
pub const TURN_VIA: &str = "via";

/// ship1: whether a turn's transcript [record] is the operator typing in the
/// thread itself: a user turn with no [TURN_VIA]. A relay (a teammate, a
/// coordinator, an automation, a plugin, a goal), a kick-off (empty) or
/// anything unreadable is not.
pub fn typed_by_operator(record: &str) -> bool {
    let Ok(v) = serde_json::from_str::<Value>(record) else { return false };
    v.get("kind").and_then(Value::as_str) == Some("turn") && v.get("role").and_then(Value::as_str) == Some("user") && v.get(TURN_VIA).is_none()
}

/// One stdout line as a raw record, and what else it means for the chat.
struct Recorded {
    /// None for a line the transcript does not keep.
    record: Option<String>,
    /// The line closed a turn.
    turn_ended: bool,
    session_id: Option<String>,
}

/// What a line means, read as its provider's wire. [session] is the
/// conversation the chat is known to be on.
///
/// Claude: a partial message (`stream_event`) is for whoever is watching
/// live, the whole message follows it and is what the transcript keeps
/// (save a message's start and end, for their token counts), and
/// an approval asked over the pipe is the session's, not the chat's.
/// Codex: the logged app-server lines, and a sub-agent's thread ending its
/// turn does not end the chat's. Grok: every line, and likewise a
/// sub-agent's session.
fn read_line(provider: &str, line: &str, session: Option<&str>) -> (bool, bool, Option<String>) {
    let ours = |on: Option<&str>| on.is_none() || session.is_none() || on == session;
    if provider == "codex" {
        let logged = crate::codex_chat::logged(line);
        let ended = logged.turn_completed.is_some_and(|on| ours(on.as_deref()));
        return (logged.keep, ended, logged.thread);
    }
    if stopped_line(provider) == Some(line) {
        return (true, true, None);
    }
    let parsed: Option<Value> = serde_json::from_str(line).ok();
    let field = |key: &str| parsed.as_ref()?.get(key)?.as_str().map(String::from);
    let kind = field("type").unwrap_or_default();
    let filled = !line.trim().is_empty();
    if providers::acp(provider) {
        // The driver passes only what the transcript keeps. A turn ends on
        // `session/prompt`'s answer or on any error answer; `session/new`'s
        // names the conversation.
        let Some(message) = crate::chat::acp::decode_acp_line(line).filter(|m| m.is_response()) else {
            return (filled, false, None);
        };
        let result = message.result.as_ref();
        let ended = message.error.is_some() || result.is_some_and(|r| r.get("stopReason").is_some_and(|s| !s.is_null()));
        let named = result.and_then(|r| r.get("sessionId")).and_then(Value::as_str).filter(|id| !id.is_empty());
        return (filled, ended, named.map(String::from));
    }
    if provider == "grok" {
        let on = field("sessionId").or_else(|| field("session_id")).filter(|id| !id.is_empty());
        let ended = ["end", "error"].contains(&kind.as_str()) && ours(on.as_deref());
        return (filled, ended, on.filter(|_| ended && kind == "end"));
    }
    let passing = ["stream_event", "control_request", "control_cancel_request"];
    // A message's start and end are a few hundred bytes and carry its
    // output-token count, which the working line reads from the transcript.
    let counted = kind == "stream_event"
        && parsed.as_ref().and_then(|p| p.get("event")?.get("type")?.as_str()).is_some_and(|t| t == "message_start" || t == "message_delta");
    let session_id = field("session_id").filter(|id| !id.is_empty());
    (filled && (counted || !passing.contains(&kind.as_str())), kind == "result", session_id)
}

/// [at] is the session and sequence number of a line the CLI printed; a
/// line the engine wrote for it has none.
fn record_line(provider: &str, at: Option<(&str, i64)>, line: &str, session: Option<&str>) -> Recorded {
    let (keep, turn_ended, session_id) = read_line(provider, line, session);
    Recorded {
        record: keep.then(|| {
            let mut record = json!({
                "v": 1,
                "ts": threads::dart_utc_now(),
                "provider": provider,
                "kind": "raw",
                "line": line,
            });
            if let Some((sid, seq)) = at {
                record["sid"] = json!(sid);
                record["seq"] = json!(seq);
            }
            dart_json(&record)
        }),
        turn_ended,
        session_id,
    }
}

/// The line a provider's chat reads as a turn that failed with [why]; None
/// where the wire has none.
fn failure_line(provider: &str, session: Option<&str>, why: &str) -> Option<String> {
    match provider {
        "codex" => Some(crate::codex_chat::failed_turn(session, why)),
        "grok" => Some(dart_json(&json!({"type": "error", "message": why}))),
        acp if providers::acp(acp) => Some(crate::chat::antigravity::failed_turn(why)),
        _ => None,
    }
}

/// The line that closes a turn the operator stopped by ending its process:
/// ACP's `cancelled` stop reason, which the chat reads as a stopped turn.
/// Claude and Codex are stopped over the pipe and say so themselves.
fn stopped_line(provider: &str) -> Option<&'static str> {
    (provider == "grok" || providers::acp(provider)).then_some(STOPPED_LINE)
}

const STOPPED_LINE: &str = r#"{"jsonrpc":"2.0","id":null,"result":{"stopReason":"cancelled"}}"#;

/// Whether the line that closed a turn says the turn failed: Claude's
/// `result` with `is_error`, Codex's `turn/completed` with a failed turn.
fn turn_failed(provider: &str, line: &str) -> bool {
    let Ok(parsed) = serde_json::from_str::<Value>(line) else {
        return false;
    };
    match provider {
        "codex" => parsed.pointer("/params/turn/status").and_then(Value::as_str) == Some("failed"),
        "grok" => parsed.get("type").and_then(Value::as_str) == Some("error"),
        acp if providers::acp(acp) => parsed.get("error").is_some_and(|e| !e.is_null()),
        _ => parsed.get("is_error").and_then(Value::as_bool) == Some(true),
    }
}

/// The rule for the failed notice: a fatal backend
/// error that is not a lost host, a conversation the CLI no longer has, or a
/// usage limit. Losses the workspace recovers from are not the operator's news.
fn alarming(provider: &str, line: &str) -> bool {
    // Every fatal error line names its type `error`, so the rest skip the parse.
    if !line.contains("error") {
        return false;
    }
    let Some(mut parse) = crate::chat::line_parser(provider) else {
        return false;
    };
    parse(line).iter().any(|event| {
        matches!(event, crate::chat::event::ChatEvent::BackendError { message, is_fatal: true, host_lost: false, .. }
            if !crate::chat::looks_like_session_not_found(message) && crate::chat::usage_limit::from_text(message).is_none())
    })
}

/// Whether [line] is Claude's or Slate's error `result` for a `--resume` of a
/// conversation it no longer has ("No conversation found with session ID").
fn lost_conversation(provider: &str, line: &str) -> bool {
    if !matches!(provider, "claude" | "slate") || !line.contains("is_error") {
        return false;
    }
    let Ok(parsed) = serde_json::from_str::<Value>(line) else {
        return false;
    };
    parsed.get("type").and_then(Value::as_str) == Some("result")
        && parsed.get("is_error").and_then(Value::as_bool) == Some(true)
        && parsed
            .get("errors")
            .and_then(Value::as_array)
            .is_some_and(|all| all.iter().filter_map(Value::as_str).any(crate::chat::looks_like_session_not_found))
}

/// The usage limits a line reports:
/// a `UsageLimitNotice`, or a backend error worded as a limit.
fn usage_limits(provider: &str, line: &str) -> Vec<crate::chat::event::UsageLimitInfo> {
    use crate::chat::event::ChatEvent;
    // Every limit report says limit, quota or out of usage, so the rest skip the parse.
    let lower = line.to_ascii_lowercase();
    if !["limit", "quota", "out of"].iter().any(|w| lower.contains(w)) {
        return Vec::new();
    }
    let Some(mut parse) = crate::chat::line_parser(provider) else {
        return Vec::new();
    };
    parse(line)
        .into_iter()
        .filter_map(|event| match event {
            ChatEvent::UsageLimitNotice(info) => Some(info),
            ChatEvent::BackendError { message, .. } => crate::chat::usage_limit::from_text(&message),
            _ => None,
        })
        .collect()
}

/// Where a chat's turns stand, for whoever acts when one ends.
#[derive(Default)]
struct Turns {
    open: AtomicBool,
    ended: AtomicU64,
    failed: AtomicBool,
    alarmed: AtomicBool,
    broke: AtomicBool,
    lost: AtomicBool,
    context_tokens: AtomicU64,
    cache_ttl_seconds: AtomicU64,
    started_ms: AtomicI64,
}

/// A reading of [Turns].
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct TurnState {
    /// A turn is running.
    pub open: bool,
    /// How many turns have ended on their own closing line.
    pub ended: u64,
    /// The last of them failed.
    pub failed: bool,
    /// The last of them failed in a way the operator is told about: the
    /// "stopped on an error" notice, which leaves out what the workspace
    /// recovers from on its own.
    pub alarmed: bool,
    /// The last of them failed in any way, a usage limit included, and not
    /// because the operator stopped it: the thread goes no further alone.
    pub broke: bool,
    /// The conversation it resumed turned out gone: it was forgotten, and
    /// this process is ended so the next turn starts a new one, unannounced.
    pub lost: bool,
    /// A Claude chat's context as its newest reply counted it; 0 when unknown.
    pub context_tokens: u64,
    /// How long its prompt cache lasts, from the newest reply that wrote one; 0 when unknown.
    pub cache_ttl_seconds: u64,
    /// When the latest turn was started, as epoch ms; 0 before any.
    pub started_ms: i64,
}

/// The context reading: a top-level `assistant` line's
/// usage summed, and the cache lifetime its cache write names (an hour or
/// five minutes). None for any other line.
fn claude_context(line: &str) -> Option<(u64, Option<u64>)> {
    let parsed = serde_json::from_str::<Value>(line).ok()?;
    if parsed.get("type").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    if parsed.get("parent_tool_use_id").and_then(Value::as_str).is_some_and(|p| !p.is_empty()) {
        return None;
    }
    let usage = parsed.pointer("/message/usage")?.as_object()?;
    let total: u64 = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"]
        .iter()
        .filter_map(|key| usage.get(*key).and_then(Value::as_f64))
        .map(|n| n.max(0.0) as u64)
        .sum();
    let positive = |key: &str| usage.get("cache_creation").and_then(|c| c.get(key)).and_then(Value::as_f64).is_some_and(|n| n > 0.0);
    let ttl = if positive("ephemeral_1h_input_tokens") {
        Some(3600)
    } else if positive("ephemeral_5m_input_tokens") {
        Some(300)
    } else {
        None
    };
    (total > 0).then_some((total, ttl))
}

/// A conversation smaller than this is cheap to re-send.
const IDLE_COMPACT_MIN_CONTEXT: u64 = 200_000;

/// A shorter cache runs out before a pause is worth catching.
const IDLE_COMPACT_MIN_CACHE_TTL: u64 = 3600;

/// How long before the cache expires the compaction goes in.
const IDLE_COMPACT_LEAD: Duration = Duration::from_secs(120);

/// How long after [turns]' last ending an idle
/// Claude chat is compacted, or None when it is not worth it.
pub fn idle_compaction_delay(turns: &TurnState) -> Option<Duration> {
    if turns.context_tokens < IDLE_COMPACT_MIN_CONTEXT || turns.cache_ttl_seconds < IDLE_COMPACT_MIN_CACHE_TTL {
        return None;
    }
    Some(Duration::from_secs(turns.cache_ttl_seconds) - IDLE_COMPACT_LEAD)
}

/// A turn's end, with the account slot the chat ran on where it has one, so
/// Insights can say whose usage the turn was.
fn turn_end_record(provider: &str, account: Option<&str>) -> String {
    let mut record = json!({
        "v": 1,
        "ts": threads::dart_utc_now(),
        "provider": provider,
        "kind": "turn_end",
    });
    if let Some(account) = account.filter(|a| !a.is_empty()) {
        record["account"] = json!(account);
    }
    dart_json(&record)
}

/// Where a chat keeps its harness conversation id between launches.
pub enum Conversation {
    /// `director-chat-sessions.json`, beside every other thread's.
    Thread,
    /// The teammate's own `sessions.json`, by its id.
    Teammate(String),
}

impl Conversation {
    fn stored(&self, workspace_dir: &Path, target: &ChatTarget) -> Option<String> {
        match self {
            Conversation::Thread => stored_session(workspace_dir, target),
            Conversation::Teammate(id) => crate::teammate_chat::stored_session(workspace_dir, id, &target.provider),
        }
    }

    fn store(&self, workspace_dir: &Path, target: &ChatTarget, session: Option<&str>) {
        match self {
            Conversation::Thread => store_session(workspace_dir, target, session),
            Conversation::Teammate(id) => crate::teammate_chat::store_session(workspace_dir, id, &target.provider, session),
        }
    }
}

/// How often a running turn's working time is banked, so a crash loses at most this.
const WORK_CHECKPOINT: Duration = Duration::from_secs(60);

/// Writes a running chat's output into its transcript, off the engine's
/// threads: a line is handed over and the session carries on.
pub struct Recorder {
    notes: mpsc::Sender<Note>,
    turns: Arc<Turns>,
}

enum Note {
    /// A stdout line and its sequence number.
    Line(i64, String),
    /// A line the engine writes for the CLI.
    Extra(String),
    /// The operator's turn went in, on this conversation when it is known.
    TurnStarted(Option<String>),
    /// This many `/model` and `/effort` turns went in ahead of the turn.
    Switching(u32),
    /// The operator stopped the turn, so its ending is no failure.
    Stopped,
    Exited(i64),
}

/// Keeps a transcript file open in the `Recorder` thread so bursts of tool
/// output write through a `BufWriter` and sync only on turn boundaries, clean
/// shutdown, or a 2-second interval rather than per line.
struct TranscriptWriter {
    path: PathBuf,
    thread_id: String,
    writer: Option<std::io::BufWriter<std::fs::File>>,
    dir_created: bool,
    dirty_since_sync: bool,
    last_sync: std::time::Instant,
}

const SYNC_INTERVAL: Duration = Duration::from_secs(2);

impl TranscriptWriter {
    fn new(target: &ChatTarget) -> Self {
        Self {
            path: target.transcript(),
            thread_id: target.thread_id.clone(),
            writer: None,
            dir_created: false,
            dirty_since_sync: false,
            last_sync: std::time::Instant::now(),
        }
    }

    fn write_line(&mut self, line: &str) {
        use std::io::Write;
        if self.writer.is_none() {
            if !self.dir_created {
                if let Some(dir) = self.path.parent() {
                    let _ = fs::create_dir_all(dir);
                }
                self.dir_created = true;
            }
            if let Ok(file) = fs::OpenOptions::new().create(true).append(true).open(&self.path) {
                self.writer = Some(std::io::BufWriter::new(file));
            }
        }
        if let Some(w) = self.writer.as_mut() {
            if w.write_all(line.as_bytes()).is_ok() && w.write_all(b"\n").is_ok() {
                self.dirty_since_sync = true;
            } else {
                self.writer = None;
            }
        }
    }

    fn flush(&mut self) {
        use std::io::Write;
        if let Some(w) = self.writer.as_mut() {
            if w.flush().is_err() {
                self.writer = None;
            }
        }
        crate::chat_cache::wake(&self.thread_id);
    }

    fn sync(&mut self) {
        use std::io::Write;
        if let Some(w) = self.writer.as_mut() {
            let _ = w.flush();
            if self.dirty_since_sync {
                let _ = w.get_ref().sync_data();
                self.dirty_since_sync = false;
                self.last_sync = std::time::Instant::now();
            }
        }
        crate::chat_cache::wake(&self.thread_id);
    }

    fn maybe_sync(&mut self) {
        if self.dirty_since_sync && self.last_sync.elapsed() >= SYNC_INTERVAL {
            self.sync();
        }
    }
}

/// Claude Code's `system` `init`, which opens each turn it runs, the ones it
/// starts on its own too.
fn wakes(line: &str) -> bool {
    line.contains("\"init\"")
        && serde_json::from_str::<Value>(line)
            .is_ok_and(|v| v.get("type").and_then(Value::as_str) == Some("system") && v.get("subtype").and_then(Value::as_str) == Some("init"))
}

impl Recorder {
    /// [sid] is the engine session the lines belong to, which is how a
    /// reader tells a recorded line from one it already has live.
    pub fn start(workspace_dir: PathBuf, target: ChatTarget, sid: String, kept: Conversation) -> Recorder {
        Recorder::start_on(workspace_dir, target, sid, kept, None)
    }

    /// [start] for a chat launched on the account slot [account].
    pub fn start_on(workspace_dir: PathBuf, target: ChatTarget, sid: String, kept: Conversation, account: Option<String>) -> Recorder {
        let (notes, taken) = mpsc::channel::<Note>();
        let turns = Arc::new(Turns::default());
        let state = turns.clone();
        std::thread::spawn(move || {
            // `turnEnded`: a thread's turn closes its checkpoint span however it
            // ended, before anyone is told it did, so a read of the turns finds it.
            let checkpointed = matches!(kept, Conversation::Thread);
            let close_checkpoint = || {
                if checkpointed {
                    crate::thread_checkpoints::turn_ended(&workspace_dir, &target.thread_id);
                }
            };
            // Mods hear a thread's turn end as it ends: done, failed or stopped.
            let tell_ended = |status: &str| {
                if checkpointed {
                    crate::mod_events::tell_now(&workspace_dir, &target.thread_id, crate::mod_events::TURN_ENDED, json!({"status": status}));
                }
            };
            // A turn is a working spell, banked on the record
            // when it ends and every [WORK_CHECKPOINT] while it runs.
            let mut spell: Option<std::time::Instant> = None;
            let bank = |since: std::time::Instant| {
                if checkpointed {
                    let spent = since.elapsed().as_millis() as i64;
                    let _ = threads::add_worked(&workspace_dir, &target.thread_id, spent);
                }
            };
            let provider = target.provider.clone();
            let mut session = kept.stored(&workspace_dir, &target);
            // The conversation a turn runs on before the CLI has confirmed it.
            let mut expected: Option<String> = None;
            let (mut open, mut stopped) = (false, false);
            // A turn the agent started on its own is checkpointed ([thread_checkpoints::turn_woke]).
            let mut woke = false;
            // This turn hit a failure the operator is told about (`Turns::alarmed`).
            let mut alarmed = false;
            // The engine's own `/model` and `/effort` turns Claude Code has yet to answer.
            let mut switching = 0u32;
            let mut writer = TranscriptWriter::new(&target);
            let mut batch = Vec::new();
            while let Ok(first) = taken.recv() {
                batch.clear();
                batch.push(first);
                while let Ok(more) = taken.try_recv() {
                    batch.push(more);
                }
                let mut wrote = false;
                let mut must_sync = false;
                for note in batch.drain(..) {
                    let (at, line) = match note {
                        Note::Line(seq, line) => (Some((sid.as_str(), seq)), line),
                        Note::Extra(line) => (None, line),
                        Note::Switching(turns) => {
                            switching += turns;
                            continue;
                        }
                        Note::TurnStarted(on) => {
                            (open, stopped, alarmed) = (true, false, false);
                            woke = false;
                            expected = on;
                            spell.get_or_insert_with(std::time::Instant::now);
                            continue;
                        }
                        Note::Stopped => {
                            stopped = true;
                            continue;
                        }
                        // A process gone mid-turn leaves the turn closed, and says so
                        // unless the operator stopped it.
                        Note::Exited(code) => {
                            must_sync = true;
                            if open || std::mem::take(&mut woke) {
                                close_checkpoint();
                            }
                            if let Some(since) = spell.take() {
                                bank(since);
                            }
                            state.open.store(false, Ordering::SeqCst);
                            if !std::mem::take(&mut open) {
                                continue;
                            }
                            tell_ended(if stopped { "stopped" } else { "failed" });
                            let name = providers::get(&provider).map_or("The agent", |p| p.name);
                            let why = format!("{name} ended before the turn did (exit code {code}).");
                            match failure_line(&provider, session.as_deref(), &why) {
                                // A process gone mid-turn is the app's fatal backend error.
                                Some(line) if !stopped => {
                                    alarmed = true;
                                    (None, line)
                                }
                                _ => match stopped_line(&provider).filter(|_| stopped) {
                                    Some(line) => (None, line.to_string()),
                                    None => {
                                        writer.write_line(&turn_end_record(&provider, account.as_deref()));
                                        wrote = true;
                                        continue;
                                    }
                                },
                            }
                        }
                    };
                    // The conversation it resumed is gone: forgotten, not shown, the
                    // turn closed quietly, and the process ended by the server.
                    if lost_conversation(&provider, &line) {
                        session = None;
                        expected = None;
                        kept.store(&workspace_dir, &target, None);
                        if std::mem::take(&mut woke) && !open {
                            close_checkpoint();
                        }
                        if std::mem::take(&mut open) {
                            close_checkpoint();
                            writer.write_line(&turn_end_record(&provider, account.as_deref()));
                            writer.sync();
                            state.failed.store(false, Ordering::SeqCst);
                            state.alarmed.store(false, Ordering::SeqCst);
                            state.broke.store(false, Ordering::SeqCst);
                            state.ended.fetch_add(1, Ordering::SeqCst);
                        }
                        if let Some(since) = spell.take() {
                            bank(since);
                        }
                        state.open.store(false, Ordering::SeqCst);
                        state.lost.store(true, Ordering::SeqCst);
                        continue;
                    }
                    if provider == "claude" {
                        if let Some((context, ttl)) = claude_context(&line) {
                            state.context_tokens.store(context, Ordering::SeqCst);
                            if let Some(ttl) = ttl {
                                state.cache_ttl_seconds.store(ttl, Ordering::SeqCst);
                            }
                        }
                    }
                    // Claude Code wakes on its own when a background task it started
                    // finishes: no operator turn went in, but it works, and its changes count.
                    if checkpointed && !open && !woke && provider == "claude" && wakes(&line) {
                        woke = crate::thread_checkpoints::turn_woke(&workspace_dir, &target.thread_id);
                    }
                    alarmed |= alarming(&provider, &line);
                    for limit in usage_limits(&provider, &line) {
                        crate::harness_account_hub::record_session_limit(&sid, &limit);
                    }
                    // The one the turn was started on first: it may be a new one.
                    let on = expected.as_deref().or(session.as_deref());
                    let recorded = record_line(&provider, at, &line, on);
                    if let Some(record) = recorded.record {
                        writer.write_line(&record);
                        wrote = true;
                    }
                    // Such a turn's `result` is the command's: the operator's turn is still to come.
                    let switched = recorded.turn_ended && switching > 0 && crate::chat::claude::is_tuning_reply(&line);
                    if switched {
                        switching -= 1;
                    }
                    let turn_ended = recorded.turn_ended && !switched;
                    if turn_ended {
                        if let Some(since) = spell.take() {
                            bank(since);
                        }
                    } else if let Some(since) = spell.filter(|s| s.elapsed() >= WORK_CHECKPOINT) {
                        bank(since);
                        spell = Some(std::time::Instant::now());
                    }
                    if turn_ended {
                        (open, woke) = (false, false);
                        close_checkpoint();
                        writer.write_line(&turn_end_record(&provider, account.as_deref()));
                        writer.sync();
                        wrote = false;
                        must_sync = false;
                        // After the record, so whoever acts on the ending finds it written.
                        let failed = turn_failed(&provider, &line);
                        tell_ended(if stopped {
                            "stopped"
                        } else if failed {
                            "failed"
                        } else {
                            "done"
                        });
                        state.failed.store(failed, Ordering::SeqCst);
                        state.broke.store(!stopped && (failed || alarmed), Ordering::SeqCst);
                        state.alarmed.store(std::mem::take(&mut alarmed), Ordering::SeqCst);
                        state.ended.fetch_add(1, Ordering::SeqCst);
                        state.open.store(false, Ordering::SeqCst);
                    }
                    if recorded.session_id.is_some() && recorded.session_id != session {
                        session = recorded.session_id;
                        kept.store(&workspace_dir, &target, session.as_deref());
                    }
                }
                if must_sync {
                    writer.sync();
                } else if wrote {
                    writer.flush();
                    writer.maybe_sync();
                }
            }
            writer.sync();
            // The session was forgotten with its turn open: the span closes too.
            if open || woke {
                close_checkpoint();
                state.open.store(false, Ordering::SeqCst);
            }
        });
        Recorder { notes, turns }
    }

    pub fn turns(&self) -> TurnState {
        TurnState {
            open: self.turns.open.load(Ordering::SeqCst),
            ended: self.turns.ended.load(Ordering::SeqCst),
            failed: self.turns.failed.load(Ordering::SeqCst),
            alarmed: self.turns.alarmed.load(Ordering::SeqCst),
            broke: self.turns.broke.load(Ordering::SeqCst),
            lost: self.turns.lost.load(Ordering::SeqCst),
            context_tokens: self.turns.context_tokens.load(Ordering::SeqCst),
            cache_ttl_seconds: self.turns.cache_ttl_seconds.load(Ordering::SeqCst),
            started_ms: self.turns.started_ms.load(Ordering::SeqCst),
        }
    }

    pub fn line(&self, seq: i64, line: &[u8]) {
        let _ = self.notes.send(Note::Line(seq, String::from_utf8_lossy(line).into_owned()));
    }

    /// A line the engine writes into the transcript for the CLI.
    pub fn extra(&self, line: String) {
        let _ = self.notes.send(Note::Extra(line));
    }

    /// The operator's turn went in. [session] is the conversation it runs
    /// on, where the launch named one.
    pub fn turn_started(&self, session: Option<String>) {
        // Set here, not by the writer: the caller's next look must see it.
        self.turns.open.store(true, Ordering::SeqCst);
        self.turns.started_ms.store(crate::questions::now_ms(), Ordering::SeqCst);
        let _ = self.notes.send(Note::TurnStarted(session));
    }

    /// [turns] `/model` and `/effort` turns went in ahead of the operator's:
    /// their `result`s end no turn.
    pub fn switching(&self, turns: usize) {
        let _ = self.notes.send(Note::Switching(turns as u32));
    }

    pub fn stopped(&self) {
        let _ = self.notes.send(Note::Stopped);
    }

    pub fn exited(&self, code: i64) {
        let _ = self.notes.send(Note::Exited(code));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target(dir: &Path) -> ChatTarget {
        ChatTarget { thread_id: "t-1".into(), thread_dir: dir.join("threads").join("t-1"), provider: "claude".into() }
    }

    #[test]
    fn a_draft_finds_its_tagged_repos_skills_and_marks_claudes_own_native() {
        let dir = std::env::temp_dir().join(format!("cs-draft-skills-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let repo = dir.join("web");
        let skill = repo.join(".claude").join("skills").join("ship");
        fs::create_dir_all(&skill).unwrap();
        fs::write(skill.join("SKILL.md"), "---\nname: ship\ndescription: Ship it\n---\n").unwrap();
        let places = draft_skill_places(&dir, &dir.join("ws"), "claude", vec![repo.clone()]);
        assert_eq!(places.folders, [repo]);
        let skills = crate::skills::scan(&places);
        let ship = skills.iter().find(|s| s.name == "ship").expect("the repo's skill");
        assert_eq!(ship.origin, "web");
        assert!(crate::skills::native(ship, "claude", &places), "Claude loads a repo's .claude skills itself");
        assert!(!crate::skills::native(ship, "codex", &draft_skill_places(&dir, &dir.join("ws"), "codex", places.folders.clone())));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_resume_of_a_gone_conversation_is_recognised_and_nothing_else() {
        let gone = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: 0000-dead"],"session_id":"0000-dead"}"#;
        assert!(lost_conversation("claude", gone));
        assert!(lost_conversation("slate", gone), "Slate words it as Claude does");
        assert!(!lost_conversation("codex", gone), "their wording only");
        let other = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["Overloaded"]}"#;
        assert!(!lost_conversation("claude", other));
        let fine = r#"{"type":"result","subtype":"success","is_error":false,"result":"No conversation found with session ID: x"}"#;
        assert!(!lost_conversation("claude", fine), "a reply that quotes it is no failure");
    }

    #[test]
    fn a_failed_turn_broke_unless_the_operator_stopped_it() {
        let dir = std::env::temp_dir().join(format!("cs-chat-broke-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let target = target(&dir);
        fs::create_dir_all(&target.thread_dir).unwrap();
        let recorder = Recorder::start(dir.clone(), target.clone(), "s-broke".into(), Conversation::Thread);
        let turn = |n: u64, stop: bool, line: &str| {
            recorder.turn_started(None);
            if stop {
                recorder.stopped();
            }
            recorder.line(n as i64, line.as_bytes());
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while recorder.turns().ended < n && std::time::Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(recorder.turns().ended, n);
            recorder.turns().broke
        };
        let api = r#"{"type":"result","subtype":"success","is_error":true,"result":"API Error: 500 Internal server error"}"#;
        let limit = r#"{"type":"result","subtype":"success","is_error":true,"result":"You've hit your session limit"}"#;
        let cut = r#"{"type":"result","subtype":"error_during_execution","is_error":true}"#;
        let done = r#"{"type":"result","subtype":"success","is_error":false,"result":"Done"}"#;
        assert!(turn(1, false, api));
        assert!(!turn(2, false, done));
        assert!(turn(3, false, limit));
        assert!(!turn(4, true, cut), "a Stop is no failure");
        assert!(turn(5, false, cut));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_gone_conversation_is_forgotten_and_its_error_kept_out_of_the_chat() {
        let dir = std::env::temp_dir().join(format!("cs-chat-lost-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let target = target(&dir);
        fs::create_dir_all(&target.thread_dir).unwrap();
        store_session(&dir, &target, Some("0000-dead-0000"));
        let recorder = Recorder::start(dir.clone(), target.clone(), "s-lost".into(), Conversation::Thread);
        recorder.turn_started(None);
        let gone = r#"{"type":"result","subtype":"error_during_execution","is_error":true,"errors":["No conversation found with session ID: 0000-dead-0000"],"session_id":"0000-dead-0000"}"#;
        recorder.line(1, gone.as_bytes());
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while !recorder.turns().lost && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        let turns = recorder.turns();
        assert!(turns.lost && !turns.open && !turns.failed && !turns.alarmed && !turns.broke);
        assert_eq!(stored_session(&dir, &target), None, "forgotten, so the next launch starts anew");
        let transcript = fs::read_to_string(target.transcript()).unwrap_or_default();
        assert!(!transcript.contains("No conversation found"), "never shown");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn attached_files_are_copied_and_named_on_the_apps_line() {
        let dir = std::env::temp_dir().join(format!("cs-chat-attach-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let shot = dir.join("shot.png");
        fs::write(&shot, b"png").unwrap();
        let missing = dir.join("gone.txt").to_string_lossy().into_owned();
        let copied = attach(&dir, &[shot.to_string_lossy().into_owned(), missing]);
        let copy = dir.join("dropped").join("shot.png");
        assert_eq!(copied, [copy.to_string_lossy().into_owned()]);
        assert_eq!(fs::read(&copy).unwrap(), b"png");
        // One already in dropped/ (sent in by a paired computer) is kept, not emptied.
        assert_eq!(attach(&dir, &[copy.to_string_lossy().into_owned()]), copied);
        assert_eq!(fs::read(&copy).unwrap(), b"png");
        assert_eq!(turn_text("look", &copied), format!("look — Attached file(s): {}", copied[0]));
        assert_eq!(crate::link_thread_turns::turn_text(&turn_text("look", &copied)), "look");
        assert_eq!(turn_text("", &copied), format!("Attached file(s): {}", copied[0]));
        assert_eq!(turn_text("words", &[]), "words");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_conversation_is_kept_and_forgotten_beside_the_others() {
        let dir = std::env::temp_dir().join(format!("cs-chat-sessions-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(sessions_file(&dir), r#"{"t-9::claude":{"session_id":"other","updated":"x"}}"#).unwrap();
        let target = target(&dir);
        assert_eq!(stored_session(&dir, &target), None);
        store_session(&dir, &target, Some("abc"));
        assert_eq!(stored_session(&dir, &target).as_deref(), Some("abc"));
        store_session(&dir, &target, None);
        assert_eq!(stored_session(&dir, &target), None);
        assert_eq!(read_sessions(&dir)["t-9::claude"]["session_id"], "other");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_claude_chat_with_no_project_works_in_its_scratch_folder() {
        let data = std::env::temp_dir().join(format!("cs-chat-home-cwd-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(&data).unwrap();
        let (home, _) = crate::threads_home::ensure_at(&data, &data.join("scratch-root")).unwrap();
        let made = threads::create_thread(&home, "Plain chat", Some("claude"), &[], false, false, false, &Map::new()).unwrap();
        let id = made["id"].as_str().unwrap().to_string();
        let target = ChatTarget { thread_id: id.clone(), thread_dir: home.join("threads").join(&id), provider: "claude".into() };
        let scratch = crate::threads_home::scratch_of(&home, &id).unwrap();
        assert_eq!(working_directory(&home, &target).unwrap(), scratch.to_string_lossy());
        if providers::get("claude").and_then(|p| p.resolve()).is_none() {
            let _ = fs::remove_dir_all(&data);
            return;
        }
        let launch = launch(&data, &home, &target, &crate::settings::ClaudePrefs::default(), &Wired::default()).unwrap();
        assert_eq!(launch.cwd, scratch.to_string_lossy(), "where with_own_files and a move look for what it made");
        assert!(scratch.is_dir());
        // Slate Agent takes the same launch, or says it is missing; it never falls back unsaid.
        let lean = crate::settings::ClaudePrefs { slate_agent: true, ..Default::default() };
        match (super::launch(&data, &home, &target, &lean, &Wired::default()), providers::find_cli("slate-agent")) {
            (Ok(on), Some(exe)) => assert_eq!((on.executable, on.args), (exe.to_string_lossy().into_owned(), launch.args.clone())),
            (Err(why), None) => assert_eq!(why, SLATE_AGENT_MISSING),
            (on, exe) => panic!("{:?} with {exe:?}", on.map(|l| l.executable)),
        }
        let thread_dir = target.thread_dir.to_string_lossy().into_owned();
        let add_dir = launch.args.iter().position(|a| a == "--add-dir").unwrap();
        assert!(launch.args[add_dir..].contains(&thread_dir), "its own folder stays readable: {:?}", launch.args);
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_conversation_had_in_the_thread_s_folder_is_carried_to_its_scratch() {
        let data = std::env::temp_dir().join(format!("cs-chat-carry-session-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        let (was, now) = (data.join("threads/t-1"), data.join("scratch/t-1"));
        fs::create_dir_all(&was).unwrap();
        fs::create_dir_all(&now).unwrap();
        let accounts = crate::harness_accounts::Accounts::new(crate::harness_auth::harness("claude").unwrap(), &data);
        let slot = accounts.add_slot(None, None).unwrap();
        let account_home = PathBuf::from(accounts.config_dir_for(Some(&slot.id)).unwrap());
        let key = |p: &Path| crate::worktree_move::claude_project_key(&crate::folder_trust::canonical(&p.to_string_lossy()));
        let old = account_home.join("projects").join(key(&was));
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("s-1.jsonl"), "{}\n").unwrap();
        carry_claude_session(&data, &was, &now, "s-1");
        let carried = account_home.join("projects").join(key(&now)).join("s-1.jsonl");
        assert_eq!(fs::read_to_string(&carried).unwrap(), "{}\n");
        // Once: what it says there after is kept.
        fs::write(&carried, "{}\n{\"later\":1}\n").unwrap();
        carry_claude_session(&data, &was, &now, "s-1");
        assert_eq!(fs::read_to_string(&carried).unwrap(), "{}\n{\"later\":1}\n");
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn a_suspended_chat_wakes_on_the_same_conversation() {
        // A suspend ends the process and keeps the conversation; the wake's
        // launch resumes it.
        let dir = std::env::temp_dir().join(format!("cs-chat-wake-{}", std::process::id()));
        let root = dir.join("data");
        fs::create_dir_all(&root).unwrap();
        let target = target(&dir);
        store_session(&dir, &target, Some("conv-wake-1"));
        if providers::get("claude").and_then(|p| p.resolve()).is_none() {
            let _ = fs::remove_dir_all(&dir);
            return;
        }
        // On an account of its own whose home holds the conversation.
        let accounts = crate::harness_accounts::Accounts::new(crate::harness_auth::harness("claude").unwrap(), &root);
        let slot = accounts.add_slot(None, None).unwrap();
        accounts.set_default_slot_id(Some(&slot.id)).unwrap();
        let home = PathBuf::from(accounts.config_dir_for(Some(&slot.id)).unwrap());
        fs::create_dir_all(home.join("projects/-t-1")).unwrap();
        fs::write(home.join("projects/-t-1/conv-wake-1.jsonl"), "{}\n").unwrap();
        let resumes = || {
            let launch = launch(&root, &dir, &target, &crate::settings::ClaudePrefs::default(), &Wired::default()).unwrap();
            launch.args.iter().position(|a| a == "--resume").map(|at| launch.args[at + 1].clone())
        };
        assert_eq!(resumes().as_deref(), Some("conv-wake-1"));
        // Gone from the home: a new conversation, never a failed resume.
        fs::remove_file(home.join("projects/-t-1/conv-wake-1.jsonl")).unwrap();
        assert_eq!(resumes(), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_partial_message_is_not_recorded_and_a_result_ends_the_turn() {
        let partial = r#"{"type":"stream_event","session_id":"s"}"#;
        let partial = record_line("claude", Some(("p1", 3)), partial, None);
        assert!(partial.record.is_none());
        assert!(!partial.turn_ended);
        let delta = r#"{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi"}}}"#;
        assert!(record_line("claude", Some(("p1", 3)), delta, None).record.is_none());
        for counted in [
            r#"{"type":"stream_event","event":{"type":"message_start","message":{"usage":{"output_tokens":1}}}}"#,
            r#"{"type":"stream_event","event":{"type":"message_delta","usage":{"output_tokens":420}}}"#,
        ] {
            assert!(record_line("claude", Some(("p1", 3)), counted, None).record.is_some(), "{counted}");
        }
        let result = r#"{"type":"result","session_id":"s"}"#;
        let result = record_line("claude", Some(("p1", 4)), result, None);
        assert!(result.turn_ended);
        assert_eq!(result.session_id.as_deref(), Some("s"));
        let record = crate::transcript::Record::try_parse(&result.record.unwrap()).unwrap();
        assert_eq!(record.sid.as_deref(), Some("p1"));
        assert_eq!(record.seq, Some(4));
    }

    #[test]
    fn a_sub_agents_ending_is_not_the_chats_and_only_the_chats_end_names_the_session() {
        let child = r#"{"type":"end","sessionId":"child"}"#;
        assert_eq!(read_line("grok", child, Some("mine")), (true, false, None));
        let own = r#"{"type":"end","sessionId":"mine"}"#;
        assert_eq!(read_line("grok", own, Some("mine")), (true, true, Some("mine".into())));
        let text = r#"{"type":"text","data":"hi","sessionId":"mine"}"#;
        assert_eq!(read_line("grok", text, Some("mine")), (true, false, None));
        let done = r#"{"method":"turn/completed","params":{"threadId":"child"}}"#;
        assert_eq!(read_line("codex", done, Some("th1")), (true, false, None));
        let failed = failure_line("codex", Some("th1"), "it broke").unwrap();
        assert_eq!(read_line("codex", &failed, Some("th1")), (true, true, None));
        let failed = failure_line("grok", None, "it broke").unwrap();
        assert!(record_line("grok", None, &failed, None).turn_ended);
    }

    #[test]
    fn an_antigravity_turn_ends_on_its_prompts_answer_or_an_error_and_its_new_session_is_named() {
        let named = r#"{"jsonrpc":"2.0","id":2,"result":{"sessionId":"s-1"}}"#;
        assert_eq!(read_line("antigravity", named, None), (true, false, Some("s-1".into())));
        let update = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1"}}"#;
        assert_eq!(read_line("antigravity", update, Some("s-1")), (true, false, None));
        let end = r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}"#;
        assert_eq!(read_line("antigravity", end, Some("s-1")), (true, true, None));
        let failed = failure_line("antigravity", None, "agy is missing").unwrap();
        assert!(record_line("antigravity", None, &failed, None).turn_ended);
        assert!(turn_failed("antigravity", &failed));
        assert!(!turn_failed("antigravity", end));
        // A turn stopped by ending its process closes as a stopped one, not a failed one.
        for provider in ["grok", "antigravity"] {
            let stopped = stopped_line(provider).unwrap();
            assert!(record_line(provider, None, stopped, Some("s-1")).turn_ended);
            assert!(!turn_failed(provider, stopped) && !alarming(provider, stopped));
            let mut parser = crate::chat::line_parser(provider).unwrap();
            assert!(matches!(parser(stopped)[..], [crate::chat::ChatEvent::TurnAborted { .. }]));
        }
        assert_eq!(stopped_line("claude"), None);
    }

    #[test]
    fn codex_trust_carries_the_operators_adds_the_checkouts_and_drops_a_refusal() {
        use crate::folder_trust::Status;
        let config = "model = \"x\"\n\n[projects.'/kept']\ntrust_level = \"trusted\"\n\n[projects.\"/refused\"]\ntrust_level = \"trusted\"\n\n[projects.'/untrusted']\ntrust_level = \"untrusted\"\n";
        let status = |p: &str| match p {
            "/refused" => Status::NotTrusted,
            "/wt/undecided" => Status::Undecided,
            _ => Status::Trusted,
        };
        let (wt, other, undecided) = ("/wt/a.b/".to_string(), "/wt/c".to_string(), "/wt/undecided".to_string());
        let args = codex_trust(config, &[&wt, &other, &undecided], &status);
        assert_eq!(args[0], "-c");
        assert_eq!(
            args[1],
            r#"projects={ "/kept" = { trust_level = "trusted" }, "/wt/a.b" = { trust_level = "trusted" }, "/wt/c" = { trust_level = "trusted" } }"#
        );
        assert!(codex_trust("", &[&undecided], &status).is_empty());
    }

    #[test]
    fn a_linked_worktree_names_its_own_and_its_repos_git_dirs_and_a_plain_checkout_none() {
        let root = std::env::temp_dir().join(format!("cs-linked-git-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let repo = root.join("repo");
        fs::create_dir_all(&repo).unwrap();
        let git = |dir: &Path, args: &[&str]| {
            let ok = std::process::Command::new("git").current_dir(dir).args(args).output().unwrap().status.success();
            assert!(ok, "git {args:?}");
        };
        git(&repo, &["init", "-q"]);
        git(&repo, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"]);
        let wt = root.join("wt");
        git(&repo, &["worktree", "add", "-q", "-b", "thread/t-1", wt.to_str().unwrap()]);
        let common = fs::canonicalize(repo.join(".git")).unwrap();
        let own = common.join("worktrees").join("wt");
        let expected = [own, common].map(|p| p.to_string_lossy().into_owned());
        assert_eq!(linked_git_dirs(wt.to_str().unwrap()), expected);
        assert!(linked_git_dirs(repo.to_str().unwrap()).is_empty());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn codex_writes_where_the_thread_does_and_a_grok_session_is_a_uuid() {
        let args = codex_permissions(&[r#"C:\work\api"#.to_string()], &[]);
        assert_eq!(args[1], r#"default_permissions="board""#);
        assert_eq!(
            args[3],
            r#"permissions.board={ extends = ":workspace", filesystem = { "C:\\work\\api" = { "." = "write", ".git" = "write" }, ":workspace_roots" = { "." = "write", ".git" = "write" } }, network = { enabled = true } }"#
        );
        // A linked worktree's repo git dir is writable, once however many checkouts share it.
        let repo = "/src/api/.git".to_string();
        let args = codex_permissions(&[], &[repo.clone(), repo]);
        assert_eq!(
            args[3],
            r#"permissions.board={ extends = ":workspace", filesystem = { "/src/api/.git" = { "." = "write" }, ":workspace_roots" = { "." = "write", ".git" = "write" } }, network = { enabled = true } }"#
        );
        // Only a chat that asks is sandboxed, and it always is.
        assert_eq!(codex_access(true, &[], &[]), codex_permissions(&[], &[]));
        assert_eq!(codex_access(false, &[], &[]), ["-c", r#"default_permissions=":danger-full-access""#]);
        let id = new_session_id();
        let parts: Vec<usize> = id.split('-').map(str::len).collect();
        assert_eq!(parts, [8, 4, 4, 4, 12]);
        assert_eq!(&id[14..15], "4");
    }
}
