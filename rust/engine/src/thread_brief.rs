// A thread agent's briefing: the words come from
// `prompts/`, word for word. It is kept in the pane's
// `bootstrap.md`, which the launch points at, so an agent that loses it to a
// clear or a compaction reads it again.
//
// Not here yet: the SDKS AND TOOLS block, workspace dependencies, the ticket
// block and a review's brief.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Map, Value};

use crate::team_store::prompt_text;
use crate::threads::ChatTarget;
use crate::workspaces::write_file;

macro_rules! prompt {
    ($key:literal) => {
        include_str!(concat!("../../../prompts/", $key, ".md"))
    };
}

/// The prompts a briefing is built from.
fn source(key: &str) -> &'static str {
    match key {
        "chat-only/intro" => prompt!("chat-only/intro"),
        "chat-only/intro_per_repo" => prompt!("chat-only/intro_per_repo"),
        "chat-only/repos" => prompt!("chat-only/repos"),
        "chat-only/no_repos" => prompt!("chat-only/no_repos"),
        "chat-only/repos_table_header" => prompt!("chat-only/repos_table_header"),
        "chat-only/rules" => prompt!("chat-only/rules"),
        "chat-only/main_mode" => prompt!("chat-only/main_mode"),
        "chat-only/main_mode_any_base" => prompt!("chat-only/main_mode_any_base"),
        "chat-only/workspace" => prompt!("chat-only/workspace"),
        "chat-only/files" => prompt!("chat-only/files"),
        "chat-only/files_claude" => prompt!("chat-only/files_claude"),
        "chat-only/closing" => prompt!("chat-only/closing"),
        "chat-only/finish_title" => prompt!("chat-only/finish_title"),
        "chat-only/finish_project" => prompt!("chat-only/finish_project"),
        "chat-only/finish_commit" => prompt!("chat-only/finish_commit"),
        "chat-only/branch_rule_unnamed" => prompt!("chat-only/branch_rule_unnamed"),
        "chat-only/branch_unnamed_commit" => prompt!("chat-only/branch_unnamed_commit"),
        "chat-only/title_rule_unnamed" => prompt!("chat-only/title_rule_unnamed"),
        "chat-only/sub_agent_rule_none" => prompt!("chat-only/sub_agent_rule_none"),
        "chat-only/plan_tool" => prompt!("chat-only/plan_tool"),
        "chat-only/plan_tool_claude" => prompt!("chat-only/plan_tool_claude"),
        "chat-only/plan_tool_codex" => prompt!("chat-only/plan_tool_codex"),
        "chat-only/edit_tools" => prompt!("chat-only/edit_tools"),
        "chat-only/edit_tools_claude" => prompt!("chat-only/edit_tools_claude"),
        "chat-only/edit_tools_codex" => prompt!("chat-only/edit_tools_codex"),
        "chat-only/reply_rule" => prompt!("chat-only/reply_rule"),
        "tools/ship_mode_ask_each_time" => prompt!("tools/ship_mode_ask_each_time"),
        "tools/ship_mode_full_access" => prompt!("tools/ship_mode_full_access"),
        "chat-only/sub_agent_rule_budget" => prompt!("chat-only/sub_agent_rule_budget"),
        "chat-only/sub_agent_rule_per_repo" => prompt!("chat-only/sub_agent_rule_per_repo"),
        "chat-only/sub_agent_rule_coordinator" => prompt!("chat-only/sub_agent_rule_coordinator"),
        "director/unresolved_workspace_dir" => prompt!("director/unresolved_workspace_dir"),
        "director/autostart_discuss" => prompt!("director/autostart_discuss"),
        "director/autostart_auto" => prompt!("director/autostart_auto"),
        "director/kickoff_discuss" => prompt!("director/kickoff_discuss"),
        "director/kickoff_auto" => prompt!("director/kickoff_auto"),
        "director/unattended_pause" => prompt!("director/unattended_pause"),
        "thread-scope/board_state_note" => prompt!("thread-scope/board_state_note"),
        "thread-setup/dependencies_not_installed" => {
            prompt!("thread-setup/dependencies_not_installed")
        }
        "thread-setup/dependencies_not_installed_line" => {
            prompt!("thread-setup/dependencies_not_installed_line")
        }
        "thread-setup/dependencies_pending_line" => prompt!("thread-setup/dependencies_pending_line"),
        "thread-setup/ports" => prompt!("thread-setup/ports"),
        "thread-setup/ports_line" => prompt!("thread-setup/ports_line"),
        "thread-scope/add_repo" => prompt!("thread-scope/add_repo"),
        "thread-scope/add_repo_no_repos" => prompt!("thread-scope/add_repo_no_repos"),
        "thread-scope/add_repo_repos" => prompt!("thread-scope/add_repo_repos"),
        "thread-scope/command_cli" => prompt!("thread-scope/command_cli"),
        "thread-scope/scratch" => prompt!("thread-scope/scratch"),
        "repo-sub-agents/spawn_hint_claude" => prompt!("repo-sub-agents/spawn_hint_claude"),
        "repo-sub-agents/spawn_hint_codex" => prompt!("repo-sub-agents/spawn_hint_codex"),
        "repo-sub-agents/spawn_hint_grok" => prompt!("repo-sub-agents/spawn_hint_grok"),
        "thread-context/section" => prompt!("thread-context/section"),
        "thread-context/images_note" => prompt!("thread-context/images_note"),
        "coordinator/coordinator" => prompt!("coordinator/coordinator"),
        "coordinator/sub_thread" => prompt!("coordinator/sub_thread"),
        "coordinator/finish_request" => prompt!("coordinator/finish_request"),
        "coordinator/converted_now" => prompt!("coordinator/converted_now"),
        "pr-watch/news" => prompt!("pr-watch/news"),
        "pr-watch/last" => prompt!("pr-watch/last"),
        "pr-watch/over" => prompt!("pr-watch/over"),
        "pane-launch/durable_instructions" => prompt!("pane-launch/durable_instructions"),
        "goal/start" => prompt!("goal/start"),
        "goal/continue" => prompt!("goal/continue"),
        "codex-prompts/init" => prompt!("codex-prompts/init"),
        "codex-prompts/review" => prompt!("codex-prompts/review"),
        "codex-prompts/review_focus" => prompt!("codex-prompts/review_focus"),
        "side-question/intro" => prompt!("side-question/intro"),
        "side-question/earlier" => prompt!("side-question/earlier"),
        "side-question/earlier_exchange" => prompt!("side-question/earlier_exchange"),
        "side-question/question" => prompt!("side-question/question"),
        "side-question/command" => prompt!("side-question/command"),
        "research-mode/brief" => prompt!("research-mode/brief"),
        "diagram-mode/brief" => prompt!("diagram-mode/brief"),
        "thread-reference/pointer" => prompt!("thread-reference/pointer"),
        "thread-reference/pointer_line" => prompt!("thread-reference/pointer_line"),
        "thread-reference/pointer_line_bare" => prompt!("thread-reference/pointer_line_bare"),
        "thread-reference/pointer_state" => prompt!("thread-reference/pointer_state"),
        "thread-reference/pointer_repo" => prompt!("thread-reference/pointer_repo"),
        "thread-reference/pointer_repo_based" => prompt!("thread-reference/pointer_repo_based"),
        "thread-reference/pointer_repo_bare" => prompt!("thread-reference/pointer_repo_bare"),
        "thread-reference/pointer_no_repos" => prompt!("thread-reference/pointer_no_repos"),
        "thread-reference/pointer_elsewhere" => prompt!("thread-reference/pointer_elsewhere"),
        "thread-reference/pointer_pushed" => prompt!("thread-reference/pointer_pushed"),
        "thread-reference/pointer_not_pushed" => prompt!("thread-reference/pointer_not_pushed"),
        "rewind/replay" => prompt!("rewind/replay"),
        "fork/replay" => prompt!("fork/replay"),
        "handoff/replay" => prompt!("handoff/replay"),
        "import/replay" => prompt!("import/replay"),
        "move/replay" => prompt!("move/replay"),
        "move/project" => prompt!("move/project"),
        "brought/intro" => prompt!("brought/intro"),
        "brought/side_chat" => prompt!("brought/side_chat"),
        "brought/fork" => prompt!("brought/fork"),
        "brought/outro" => prompt!("brought/outro"),
        "plugins/action" => prompt!("plugins/action"),
        "plugins/action_data_model" => prompt!("plugins/action_data_model"),
        "plugins/action_data_model_too_big" => prompt!("plugins/action_data_model_too_big"),
        "plugins/thread" => prompt!("plugins/thread"),
        "new-space-coordinator/brief" => prompt!("new-space-coordinator/brief"),
        "new-space-coordinator/layout_auto" => prompt!("new-space-coordinator/layout_auto"),
        "new-space-coordinator/layout_monorepo" => prompt!("new-space-coordinator/layout_monorepo"),
        "new-space-coordinator/layout_repos" => prompt!("new-space-coordinator/layout_repos"),
        "skills/catalog" => prompt!("skills/catalog"),
        "skills/catalog_line" => prompt!("skills/catalog_line"),
        "skills/invoked" => prompt!("skills/invoked"),
        "skills/invoked_line" => prompt!("skills/invoked_line"),
        _ => "",
    }
}

static SLOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{([a-z0-9_]+)\}\}").unwrap());

/// One pass, so braces inside a value are left alone.
pub fn render(key: &str, values: &[(&str, &str)]) -> String {
    let template = prompt_text(source(key));
    SLOT.replace_all(&template, |slot: &Captures| {
        values.iter().find(|(name, _)| *name == &slot[1]).map_or_else(|| slot[0].to_string(), |(_, value)| value.to_string())
    })
    .into_owned()
}

/// The agent's copy of a sent message: the composer's research and diagram
/// mode briefs in front of [text], each on when its flag is.
pub fn with_mode_briefs(text: String, research: bool, diagram: bool) -> String {
    let mut out = text;
    for (on, key) in [(diagram, "diagram-mode/brief"), (research, "research-mode/brief")] {
        if on {
            out = format!("{}\n\n{out}", render(key, &[]).trim());
        }
    }
    out
}

/// One repo on the thread, where the agent works in it.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Repo {
    pub name: String,
    pub path: String,
    pub branch: Option<String>,
    pub base: Option<String>,
    pub read_only: bool,
    /// A build and test hint; empty with none.
    pub run: String,
}

/// What a briefing is written from.
#[derive(Clone, Debug, Default)]
pub struct Input {
    pub repos: Vec<Repo>,
    /// The thread's own directory.
    pub workspace_dir: String,
    /// A checkout whose dependencies did not install: its path and why.
    pub setup_notes: Vec<(String, String)>,
    /// A checkout whose setup was still on the setup queue at launch: its
    /// path, `queued` or `running`, and what is left, in words.
    pub setup_pending: Vec<(String, String, String)>,
    /// A repo's ports: its name, its checkout and the ports.
    pub ports: Vec<(String, String, Vec<i64>)>,
    pub provider_name: String,
    pub provider_id: String,
    pub merge_to_main: bool,
    pub max_sub_agents: i64,
    pub custom_system_prompt: String,
    /// The workspace's repos the thread could ask for, by name.
    pub requestable: Vec<String>,
    pub context: String,
    pub attachments: Vec<String>,
    /// `off`, `discuss` or `auto`.
    pub autostart: String,
    /// The SKILLS section: skills the CLI does not load itself (`skills::briefing_block`); empty with none.
    pub skills: String,
    /// The thread's part in a coordinated team, if it has one.
    pub coordination: Option<Coordination>,
    /// The operator marked the request as a plugin or theme for CommandSlate.
    pub makes_plugin: bool,
    /// A coordinator started from a new space's composer: it makes the space's repos itself, one per technology.
    pub new_space: bool,
    /// How its repos are laid out, as the operator picked: `monorepo`, `repos`, else the coordinator decides.
    pub new_space_layout: String,
    /// The working branch a quick cut gave the thread, while its agent has
    /// not named it yet (`name_branch`).
    pub unnamed_branch: Option<String>,
    /// The thread is still titled from its request's first line, and no
    /// name is coming but its agent's (`name_thread`).
    pub unnamed_title: bool,
    /// A thread with no project's scratch folder, which is also where it
    /// works (`threads_home::scratch_of`); None for any other thread, whose
    /// scratch is under its own directory.
    pub scratch_dir: Option<String>,
}

/// A thread that starts and gathers sub-threads, or one of those sub-threads.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Coordination {
    /// [opens_request]: it ends by opening the group's pull request, as a builder teammate's do.
    Coordinator {
        thread_id: String,
        opens_request: bool,
    },
    SubThread {
        thread_id: String,
        parent_id: String,
        parent_title: String,
    },
}

/// The coordinator's or sub-thread's section of the briefing.
pub fn coordination_section(c: &Coordination) -> String {
    match c {
        Coordination::Coordinator { thread_id, opens_request } => {
            // A step 8 on its own line after step 7, or nothing.
            let finish =
                if *opens_request { format!("\n{}", render("coordinator/finish_request", &[("thread_id", thread_id)])) } else { String::new() };
            render("coordinator/coordinator", &[("thread_id", thread_id), ("finish", &finish)])
        }
        Coordination::SubThread { thread_id, parent_id, parent_title } => {
            render("coordinator/sub_thread", &[("thread_id", thread_id), ("parent_id", parent_id), ("parent_title", parent_title)])
        }
    }
}

fn repo_agent_name(repo: &str) -> String {
    let mut slug = String::new();
    for c in repo.to_lowercase().chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            slug.push(c);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_matches('-');
    format!("repo-{}", if slug.is_empty() { "repo" } else { slug })
}

fn env_token(repo: &str) -> String {
    let mut token = String::new();
    for c in repo.to_uppercase().chars() {
        if c.is_ascii_uppercase() || c.is_ascii_digit() {
            token.push(c);
        } else if !token.ends_with('_') {
            token.push('_');
        }
    }
    let token = token.trim_matches('_');
    if token.is_empty() {
        "REPO".into()
    } else {
        token.into()
    }
}

/// The naming rule while the thread's branch is still the working name a
/// quick cut gave it; nothing once the agent has named it.
fn branch_rule(input: &Input) -> String {
    let branch = match &input.unnamed_branch {
        Some(branch) => format!("\n{}", render("chat-only/branch_rule_unnamed", &[("branch", branch)])),
        None => String::new(),
    };
    // The title's rule sits beside the branch's: both ask for one name, once the work is understood.
    let title = if input.unnamed_title { format!("\n{}", render("chat-only/title_rule_unnamed", &[])) } else { String::new() };
    format!("{branch}{title}")
}

/// ship1: the shipping rule for a thread on Full access ([on_ask]) or Ask
/// each time. It lives once, after the push, request and merge tool
/// descriptions (`mcp_server/requests.rs`); the briefing does not repeat it.
pub fn ship_rule_for(on_ask: bool) -> String {
    render(if on_ask { "tools/ship_mode_full_access" } else { "tools/ship_mode_ask_each_time" }, &[])
}

fn sub_agent_rule(input: &Input, per_repo: bool) -> String {
    // A coordinator's pieces are sub-threads: no budget rule invites sub-agents beside them.
    if matches!(input.coordination, Some(Coordination::Coordinator { .. })) {
        return render("chat-only/sub_agent_rule_coordinator", &[]);
    }
    // Slate has no sub-agents to start.
    if input.provider_id == "slate" {
        return render("chat-only/sub_agent_rule_none", &[]);
    }
    if per_repo {
        let hint = match input.provider_id.as_str() {
            "codex" => render("repo-sub-agents/spawn_hint_codex", &[]),
            "grok" => render("repo-sub-agents/spawn_hint_grok", &[]),
            _ => render("repo-sub-agents/spawn_hint_claude", &[]),
        };
        let agents: Vec<String> = input.repos.iter().map(|r| format!("`{}` ({})", repo_agent_name(&r.name), r.name)).collect();
        return render(
            "chat-only/sub_agent_rule_per_repo",
            &[("count", &input.repos.len().to_string()), ("spawn_hint", &hint), ("agents", &agents.join(", ")), ("first_repo", &input.repos[0].name)],
        );
    }
    if input.max_sub_agents <= 0 {
        return render("chat-only/sub_agent_rule_none", &[]);
    }
    render(
        "chat-only/sub_agent_rule_budget",
        &[("max", &input.max_sub_agents.to_string()), ("plural", if input.max_sub_agents == 1 { "" } else { "s" })],
    )
}

fn repos_table(repos: &[Repo]) -> String {
    if repos.is_empty() {
        return render("chat-only/no_repos", &[]);
    }
    let cell = |value: Option<&str>| match value {
        Some(v) if !v.trim().is_empty() => v.replace('|', "/"),
        _ => "-".to_string(),
    };
    let mut lines = vec![render("chat-only/repos_table_header", &[])];
    for r in repos {
        lines.push(format!(
            "| {} | {} | {} | {} | {} | {} |",
            cell(Some(&r.name)),
            cell(Some(&r.path)),
            cell(r.branch.as_deref()),
            cell(r.base.as_deref()),
            if r.read_only { "read-only" } else { "edit" },
            cell(Some(&r.run)),
        ));
    }
    lines.join("\n")
}

fn setup_notes_block(notes: &[(String, String)], pending: &[(String, String, String)]) -> String {
    if notes.is_empty() && pending.is_empty() {
        return String::new();
    }
    let done = notes.iter().map(|(path, note)| render("thread-setup/dependencies_not_installed_line", &[("path", path), ("note", note)]));
    let waiting = pending.iter().map(|(path, state, steps)| {
        let state = if state == "running" { "running" } else { "waiting its turn behind other threads' setup" };
        render("thread-setup/dependencies_pending_line", &[("path", path), ("state", state), ("steps", steps)])
    });
    let lines: Vec<String> = done.chain(waiting).collect();
    let block = render("thread-setup/dependencies_not_installed", &[("lines", &lines.join("\n"))]);
    format!("\n{block}\n")
}

fn ports_block(ports: &[(String, String, Vec<i64>)]) -> String {
    if ports.is_empty() {
        return String::new();
    }
    let lines: Vec<String> = ports
        .iter()
        .map(|(repo, path, ports)| {
            let listed: Vec<String> = ports.iter().map(i64::to_string).collect();
            render("thread-setup/ports_line", &[("repo", repo), ("ports", &listed.join(", ")), ("token", &env_token(repo)), ("path", path)])
        })
        .collect();
    format!("\n{}\n", render("thread-setup/ports", &[("lines", &lines.join("\n"))]))
}

/// The add-repo block, with no confirmed dependencies.
fn add_repo_block(requestable: &[String]) -> String {
    let line = if requestable.is_empty() {
        render("thread-scope/add_repo_no_repos", &[])
    } else {
        render("thread-scope/add_repo_repos", &[("repos", &requestable.join(", "))])
    };
    render("thread-scope/add_repo", &[("repos_line", &line)])
}

fn command_cli_block(workspace_dir: &str, scratch_dir: Option<&str>) -> String {
    let cli = render("thread-scope/command_cli", &[]);
    if workspace_dir.trim().is_empty() {
        return cli;
    }
    let scratch = scratch_dir.map(PathBuf::from).unwrap_or_else(|| Path::new(workspace_dir.trim()).join("scratch"));
    let scratch = render("thread-scope/scratch", &[("scratch_dir", &scratch.to_string_lossy())]);
    format!("{cli}\n\n{scratch}")
}

/// The rules that name a CLI's own tools, for the CLI that runs: its plan
/// tool, its edit tools, and the reply rule, which Claude Code's own system
/// prompt already gives.
fn cli_rules(input: &Input) -> [(&'static str, String); 3] {
    let (plan, edit, reply) = match input.provider_id.as_str() {
        "claude" => ("chat-only/plan_tool_claude", "chat-only/edit_tools_claude", String::new()),
        "codex" => ("chat-only/plan_tool_codex", "chat-only/edit_tools_codex", format!("\n{}", render("chat-only/reply_rule", &[]))),
        _ => ("chat-only/plan_tool", "chat-only/edit_tools", format!("\n{}", render("chat-only/reply_rule", &[]))),
    };
    [("plan_tool", render(plan, &[])), ("edit_tools", render(edit, &[])), ("reply_rule", reply)]
}

/// Where a file the operator asks for goes: Claude Code publishes it as a
/// Claude artifact and links it; any other harness shows it in the chat,
/// which keeps a copy past the scratch folder's end.
fn files_rule(input: &Input) -> String {
    match input.provider_id.as_str() {
        "claude" => render("chat-only/files_claude", &[]),
        _ => render("chat-only/files", &[]),
    }
}

fn solo_bootstrap(input: &Input) -> String {
    let live_workspace =
        if input.workspace_dir.trim().is_empty() { render("director/unresolved_workspace_dir", &[]) } else { input.workspace_dir.trim().to_string() };
    let mut bases: Vec<&str> = Vec::new();
    for r in input.repos.iter().filter(|r| !r.read_only) {
        if let Some(base) = r.base.as_deref().filter(|b| !b.is_empty()) {
            if !bases.contains(&base) {
                bases.push(base);
            }
        }
    }
    let base_name = match bases.as_slice() {
        [only] => only.to_string(),
        _ => render("chat-only/main_mode_any_base", &[]),
    };
    // A coordinator is offered no per-repo sub-agents: its pieces are sub-threads.
    let coordinates = matches!(input.coordination, Some(Coordination::Coordinator { .. }));
    let per_repo = input.repos.len() >= 2 && input.max_sub_agents <= 0 && !coordinates;
    let main_mode = if input.merge_to_main { render("chat-only/main_mode", &[("base", &base_name)]) } else { String::new() };
    let custom = if input.custom_system_prompt.trim().is_empty() { String::new() } else { format!("\n{}\n", input.custom_system_prompt) };
    let intro = if per_repo { "chat-only/intro_per_repo" } else { "chat-only/intro" };
    let parts = [
        render(intro, &[("provider_name", &input.provider_name)]),
        custom,
        render("chat-only/repos", &[("table", &repos_table(&input.repos))]),
        setup_notes_block(&input.setup_notes, &input.setup_pending).trim().to_string(),
        ports_block(&input.ports).trim().to_string(),
        input.skills.trim().to_string(),
        {
            let [plan, edit, reply] = cli_rules(input);
            render(
                "chat-only/rules",
                &[
                    ("sub_agent_rule", &sub_agent_rule(input, per_repo)),
                    ("branch_rule", &branch_rule(input)),
                    (plan.0, &plan.1),
                    (edit.0, &edit.1),
                    (reply.0, &reply.1),
                ],
            )
        },
        main_mode,
        render("chat-only/workspace", &[("live_workspace", &live_workspace), ("files", &files_rule(input))]),
        add_repo_block(&input.requestable),
        command_cli_block(&input.workspace_dir, input.scratch_dir.as_deref()),
        render("chat-only/closing", &[]),
    ];
    let kept: Vec<String> = parts.into_iter().filter(|part| !part.trim().is_empty()).collect();
    kept.join("\n\n")
}

static IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\(").unwrap());

/// The briefing, then the thread's own context and
/// how it starts.
pub fn briefing(input: &Input) -> String {
    let base = solo_bootstrap(input);
    let mut brief: Vec<String> = Vec::new();
    if !input.context.is_empty() {
        brief.push(input.context.clone());
    }
    if !input.attachments.is_empty() {
        brief.push(format!("Attached file(s): {}", input.attachments.join(", ")));
    }
    let with_context = if brief.is_empty() {
        base
    } else {
        let section = render("thread-context/section", &[("context", &brief.join("\n\n"))]);
        let images = if IMAGE.is_match(&input.context) { format!("\n{}\n", render("thread-context/images_note", &[])) } else { String::new() };
        format!("{base}\n\n{section}\n{images}")
    };
    let with_context = match &input.coordination {
        Some(c) => format!("{with_context}\n\n{}\n", coordination_section(c)),
        None => with_context,
    };
    // After the coordinator's section, whose step for a thread with no repos it replaces.
    let with_context = if input.new_space {
        let layout = match input.new_space_layout.as_str() {
            "monorepo" => render("new-space-coordinator/layout_monorepo", &[]),
            "repos" => render("new-space-coordinator/layout_repos", &[]),
            _ => render("new-space-coordinator/layout_auto", &[]),
        };
        format!("{with_context}\n\n{}\n", render("new-space-coordinator/brief", &[("layout", &layout)]))
    } else {
        with_context
    };
    let with_context = if input.makes_plugin { format!("{with_context}\n\n{}\n", render("plugins/thread", &[])) } else { with_context };
    let autostart = match input.autostart.as_str() {
        "discuss" => render("director/autostart_discuss", &[]),
        "auto" => render("director/autostart_auto", &[]),
        _ => String::new(),
    };
    if autostart.is_empty() {
        with_context
    } else {
        format!("{with_context}\n\n{autostart}\n")
    }
}

/// How a checkout is built and tested, from what is in it.
fn run_hint(dir: &Path) -> String {
    let has = |name: &str| dir.join(name).is_file();
    let mut hints: Vec<&str> = Vec::new();
    if has("pubspec.yaml") {
        hints.push("flutter analyze; flutter test");
    }
    if has("package.json") {
        hints.push("npm test (see package.json scripts)");
    }
    if has("Cargo.toml") {
        hints.push("cargo build; cargo test");
    }
    if has("go.mod") {
        hints.push("go build ./...; go test ./...");
    }
    if has("pyproject.toml") || has("setup.py") {
        hints.push("pytest");
    }
    if has("pom.xml") {
        hints.push("mvn test");
    }
    if has("build.gradle") || has("build.gradle.kts") {
        hints.push("gradle test");
    }
    if hints.is_empty() {
        let dotnet = fs::read_dir(dir).is_ok_and(|entries| {
            entries.flatten().any(|entry| {
                let name = entry.file_name().to_string_lossy().into_owned();
                name.ends_with(".sln") || name.ends_with(".csproj")
            })
        });
        if dotnet {
            hints.push("dotnet build; dotnet test");
        }
    }
    hints.join("; ")
}

use crate::worktrees::normalize_folder as normal;

fn leaf(path: &str) -> String {
    let p = path.replace('\\', "/");
    p.trim_end_matches('/').rsplit('/').next().unwrap_or_default().to_string()
}

/// The branch a checkout worked on in place is on; empty when it has none.
fn current_branch(checkout: &Path) -> String {
    fs::read_to_string(checkout.join(".git").join("HEAD"))
        .ok()
        .and_then(|head| head.trim().strip_prefix("ref: refs/heads/").map(String::from))
        .unwrap_or_default()
}

fn text<'a>(of: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    of.get(key).and_then(Value::as_str).filter(|v| !v.is_empty())
}

/// What a thread's briefing is written from: its [record], the record its
/// worktrees are on ([owner]: a sub-thread works in its parent's), and the
/// workspace's folders.
pub fn input_for(
    record: &Map<String, Value>,
    owner: &Map<String, Value>,
    workspace_folders: &[String],
    target: &ChatTarget,
    provider_name: &str,
    custom_system_prompt: String,
) -> Input {
    let folders: Vec<&str> = record.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    let worktrees: Vec<&Map<String, Value>> =
        owner.get("worktrees").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object).collect();
    // A sub-thread in its parent's worktrees only reads; one on its own changes them.
    let is_sub_thread = crate::threads::worktree_owner_id(record).is_some();
    let roles = record.get("repoRoles").and_then(Value::as_object);
    let repos = folders
        .iter()
        .map(|folder| {
            let want = normal(folder);
            // The record keeps its folders lowercased and its worktrees' as
            // spelt, so they pair by that key. An exact match missed every
            // folder with a capital in it and sent the agent to the main
            // checkout while PORTS named the worktree.
            let worktree = worktrees.iter().find(|w| text(w, "folder").is_some_and(|f| normal(f) == want));
            // The record spells a folder in lower case; the disk has its real name.
            let spelt = crate::worktrees::spelt_on_disk(folder);
            let real = fs::canonicalize(&spelt).map(|path| path.to_string_lossy().into_owned()).unwrap_or(spelt);
            let path = worktree.and_then(|w| text(w, "path")).unwrap_or(&real).to_string();
            let branch = worktree.and_then(|w| text(w, "branch")).map(String::from).unwrap_or_else(|| current_branch(Path::new(&path)));
            let role = roles.and_then(|r| r.get(&want)).and_then(Value::as_str);
            Repo {
                // PORTS names a repo by its worktree's folder; the table does too.
                name: leaf(worktree.and_then(|w| text(w, "folder")).unwrap_or(&real)),
                run: run_hint(Path::new(&path)),
                branch: (!branch.is_empty()).then_some(branch),
                base: worktree.and_then(|w| text(w, "baseBranch")).map(String::from),
                read_only: is_sub_thread || role == Some("investigate"),
                path,
            }
        })
        .collect();
    let own: Vec<&Map<String, Value>> =
        record.get("worktrees").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object).collect();
    let path_of = |w: &Map<String, Value>| text(w, "path").unwrap_or_default().to_string();
    let unnamed_branch = crate::worktrees::unnamed_branch(record);
    let setup_notes = own.iter().filter_map(|w| Some((path_of(w), text(w, "setupNote")?.to_string()))).collect();
    let setup_pending = own
        .iter()
        .filter_map(|w| {
            let state = text(w, "setupState")?.to_string();
            let steps: Vec<&str> = w.get("setupPending").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            Some((path_of(w), state, steps.join(", ")))
        })
        .collect();
    let ports = own
        .iter()
        .filter_map(|w| {
            let ports: Vec<i64> = w.get("ports")?.as_array()?.iter().filter_map(Value::as_i64).collect();
            let repo = leaf(text(w, "folder").unwrap_or_default());
            (!ports.is_empty()).then(|| (repo, path_of(w), ports))
        })
        .collect();
    let on_thread: Vec<String> = folders.iter().map(|f| normal(f)).collect();
    let mut seen: Vec<String> = Vec::new();
    let mut requestable = Vec::new();
    for folder in workspace_folders {
        let key = normal(folder);
        if on_thread.contains(&key) || seen.contains(&key) {
            continue;
        }
        seen.push(key);
        requestable.push(leaf(folder));
    }
    Input {
        repos,
        workspace_dir: target.thread_dir.to_string_lossy().into_owned(),
        setup_notes,
        setup_pending,
        ports,
        provider_name: provider_name.to_string(),
        provider_id: target.provider.clone(),
        merge_to_main: record.get("merge_to_main").and_then(Value::as_bool).unwrap_or(false),
        max_sub_agents: record.get("max_sub_agents").and_then(Value::as_i64).unwrap_or(0),
        custom_system_prompt,
        requestable,
        context: text(record, "context").unwrap_or_default().to_string(),
        attachments: record.get("attachments").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect(),
        autostart: text(record, "autostart").unwrap_or("off").to_string(),
        skills: String::new(),
        coordination: None,
        makes_plugin: record.get(crate::threads::PLUGIN) == Some(&Value::Bool(true)),
        new_space: record.get(crate::threads::COORDINATOR) == Some(&Value::Bool(true))
            && record.get(crate::threads::NEW_SPACE) == Some(&Value::Bool(true)),
        new_space_layout: text(record, crate::threads::NEW_SPACE_LAYOUT).unwrap_or("auto").to_string(),
        unnamed_branch,
        unnamed_title: record.get(crate::threads::PROVISIONAL_TITLE) == Some(&Value::Bool(true)),
        scratch_dir: None,
    }
}

pub fn bootstrap_file(target: &ChatTarget) -> PathBuf {
    target.thread_dir.join("panes").join(&target.thread_id).join("bootstrap.md")
}

const BANNER: &str = "<!-- generated by Command Slate — do not edit; overwritten on every pane spawn -->";

/// The briefing in the pane's file. An empty one
/// is refused, since an empty file reads as healthy to every check.
pub fn write_bootstrap(target: &ChatTarget, briefing: &str) -> Result<PathBuf, String> {
    if briefing.trim().is_empty() {
        return Err("the briefing came out empty".into());
    }
    let file = bootstrap_file(target);
    write_file(&file, &format!("{BANNER}\n\n{briefing}")).map_err(|(_, why)| why)?;
    Ok(file)
}

/// The line a launch carries for good.
pub fn durable_pointer(target: &ChatTarget, bootstrap: &Path) -> String {
    render("pane-launch/durable_instructions", &[("pane_id", &target.thread_id), ("bootstrap_path", &bootstrap.to_string_lossy())])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(name: &str) -> Repo {
        Repo { name: name.into(), path: format!("/wt/{name}"), branch: Some("feature/x".into()), ..Repo::default() }
    }

    fn input(repos: Vec<Repo>) -> Input {
        Input {
            repos,
            workspace_dir: "/data/ws/threads/t-1".into(),
            provider_name: "Claude Code".into(),
            provider_id: "claude".into(),
            autostart: "off".into(),
            ..Input::default()
        }
    }

    #[test]
    fn a_coordinator_is_offered_no_sub_agents_only_sub_threads() {
        let lead = Some(Coordination::Coordinator { thread_id: "t-1".into(), opens_request: false });
        let budgeted = Input { max_sub_agents: 3, coordination: lead.clone(), ..input(vec![repo("App")]) };
        let per_repo = Input { coordination: lead, ..input(vec![repo("App"), repo("Api")]) };
        for coordinator in [budgeted, per_repo] {
            let text = briefing(&coordinator);
            assert!(text.contains("- NO SUB-AGENTS. This thread is an orchestrator"), "{text}");
            assert!(text.contains("SUB-THREADS, NEVER SUB-AGENTS"), "{text}");
            assert!(!text.contains("unless the operator asks for them"), "no opening for sub-agents: {text}");
            assert!(!text.contains("its own sub-agent"), "{text}");
            assert!(!text.contains("AT MOST"), "{text}");
        }
        // A thread that does not coordinate keeps its own rule.
        assert!(solo_bootstrap(&input(vec![repo("App")])).contains("DO THE WORK YOURSELF. Do not spawn sub-agents"));
        assert!(solo_bootstrap(&input(vec![repo("App"), repo("Api")])).contains("its own sub-agent"));
    }

    #[test]
    fn only_claude_code_is_told_to_publish_a_file_as_a_claude_artifact() {
        let claude = solo_bootstrap(&input(Vec::new()));
        assert!(claude.contains("`Artifact` tool") && claude.contains("give its link"), "{claude}");
        let codex = solo_bootstrap(&Input { provider_name: "Codex".into(), provider_id: "codex".into(), ..input(Vec::new()) });
        assert!(!codex.contains("Artifact") && codex.contains("the chat keeps its own copy"), "{codex}");
        for brief in [claude, codex] {
            assert!(brief.contains("`show_in_chat` it") && !brief.contains("publish_artifact"), "{brief}");
        }
    }

    #[test]
    fn each_cli_is_told_only_its_own_plan_and_edit_tools() {
        let claude = solo_bootstrap(&input(Vec::new()));
        assert!(claude.contains("with `TodoWrite`") && claude.contains("with `Edit` and `Write`"), "{claude}");
        assert!(!claude.contains("apply_patch") && !claude.contains("Reply tersely"), "{claude}");
        let codex = solo_bootstrap(&Input { provider_name: "Codex".into(), provider_id: "codex".into(), ..input(Vec::new()) });
        assert!(codex.contains("with `update_plan` before") && codex.contains("with `apply_patch`"), "{codex}");
        assert!(!codex.contains("TodoWrite") && !codex.contains("`Edit`") && codex.contains("\n- Reply tersely"), "{codex}");
        let other = solo_bootstrap(&Input { provider_name: "Grok".into(), provider_id: "grok".into(), ..input(Vec::new()) });
        assert!(other.contains("your todo tool") && other.contains("with your edit tools"), "{other}");
        assert!(!other.contains("TodoWrite") && !other.contains("apply_patch"), "{other}");
    }

    #[test]
    fn a_mode_flag_puts_its_brief_in_front_of_the_message() {
        assert_eq!(with_mode_briefs("hi".into(), false, false), "hi");
        let drawn = with_mode_briefs("the login flow".into(), false, true);
        assert!(drawn.starts_with("[Diagram mode]"), "{drawn}");
        assert!(drawn.contains(".mmd") && drawn.contains("show_in_chat"), "{drawn}");
        assert!(drawn.ends_with("\n\nthe login flow"), "{drawn}");
        let both = with_mode_briefs("x".into(), true, true);
        assert!(both.starts_with("[Research mode]"), "{both}");
        assert!(both.contains("\n\n[Diagram mode]") && both.ends_with("\n\nx"), "{both}");
    }

    #[test]
    fn every_slot_of_a_briefing_is_filled() {
        let mut full = input(vec![repo("api"), repo("web")]);
        full.setup_notes = vec![("/wt/api".into(), "npm install failed".into())];
        full.setup_pending = vec![("/wt/web".into(), "queued".into(), "`npm ci --prefer-offline` in client/".into())];
        full.ports = vec![("api".into(), "/wt/api".into(), vec![4100, 4101])];
        full.merge_to_main = true;
        full.requestable = vec!["docs".into()];
        full.context = "Ship it ![shot](a.png)".into();
        full.autostart = "auto".into();
        let mut budget = input(vec![repo("api"), repo("web")]);
        budget.max_sub_agents = 2;
        for case in [input(Vec::new()), input(vec![repo("api")]), full, budget] {
            let text = briefing(&case);
            assert!(!text.contains("{{"), "an unfilled slot in:\n{text}");
            assert!(text.contains("/data/ws/threads/t-1"));
        }
    }

    #[test]
    fn a_checkout_still_on_the_setup_queue_is_named_with_what_is_left() {
        let record = serde_json::json!({"id": "t-1", "worktrees": [{
            "folder": "/src/web", "path": "/wt/web", "branch": "b", "provenance": "created",
            "setupPending": ["`npm ci --prefer-offline --no-audit --no-fund` in client/", "the setup command `make`"],
            "setupState": "queued",
        }]})
        .as_object()
        .unwrap()
        .clone();
        let (input, text) = brief_of(&record);
        assert_eq!(input.setup_pending.len(), 1);
        assert!(
            text.contains("- /wt/web: still waiting its turn behind other threads' setup when you started: `npm ci --prefer-offline --no-audit --no-fund` in client/, the setup command `make`. CommandSlate is running these for you; do not run them yourself."),
            "{text}"
        );
        assert!(text.contains("SETUP DID NOT FINISH"));
    }

    #[test]
    fn a_thread_with_a_provisional_title_is_told_to_name_it_and_a_named_one_is_not() {
        let record = serde_json::json!({"id": "t-1", "title": "can you look at", "provisionalTitle": true}).as_object().unwrap().clone();
        let (input, text) = brief_of(&record);
        assert!(input.unnamed_title);
        assert!(text.contains("NAME THE THREAD") && text.contains("`name_thread`"), "{text}");
        assert!(!text.contains("{{"));
        let named = crate::threads::renamed_record(Value::Object(record), "Harden LAN pairing");
        assert!(named.get("provisionalTitle").is_none(), "a rename makes the title the thread's own");
        let (input, text) = brief_of(named.as_object().unwrap());
        assert!(!input.unnamed_title && !text.contains("NAME THE THREAD"));
    }

    #[test]
    fn only_a_new_space_coordinator_is_told_to_make_the_space_itself() {
        let json = |v: serde_json::Value| v.as_object().unwrap().clone();
        let (input, text) = brief_of(&json(serde_json::json!({"id": "t-1", "coordinator": true, "newSpace": true})));
        assert!(input.new_space);
        assert!(text.contains("## You start a new space") && text.contains("logo.svg"));
        assert!(!text.contains("{{"));
        assert!(text.contains("is one repo"), "it decides when no layout is picked");
        assert!(text.contains("Never split the first build-out"), "one agent builds out every layout");
        let (_, mono) = brief_of(&json(serde_json::json!({"id": "t-1", "coordinator": true, "newSpace": true, "newSpaceLayout": "monorepo"})));
        assert!(mono.contains("single monorepo") && !mono.contains("chose multiple repos"));
        let (_, repos) = brief_of(&json(serde_json::json!({"id": "t-1", "coordinator": true, "newSpace": true, "newSpaceLayout": "repos"})));
        assert!(repos.contains("chose multiple repos") && !repos.contains("single monorepo"));
        // A coordinator from anywhere else, and a thread merely marked, keep the briefing they had.
        for record in [serde_json::json!({"id": "t-1", "coordinator": true}), serde_json::json!({"id": "t-1", "newSpace": true})] {
            let (input, text) = brief_of(&json(record));
            assert!(!input.new_space);
            assert!(!text.contains("## You start a new space"));
        }
    }

    #[test]
    fn a_thread_marked_as_a_plugin_is_told_to_build_it_with_the_plugin_tools() {
        let record = serde_json::json!({"id": "t-1", "plugin": true}).as_object().unwrap().clone();
        let (input, text) = brief_of(&record);
        assert!(input.makes_plugin);
        assert!(text.contains("## You make a plugin") && text.contains("plugin_guide"));
        assert!(!text.contains("{{"));
        let (_, plain) = brief_of(&serde_json::json!({"id": "t-1"}).as_object().unwrap().clone());
        assert!(!plain.contains("## You make a plugin"));
    }

    #[test]
    fn a_repo_row_names_where_the_agent_works_and_whether_it_edits() {
        let mut read_only = repo("docs");
        read_only.read_only = true;
        let text = briefing(&input(vec![repo("api"), read_only]));
        assert!(text.contains("| api | /wt/api | feature/x | - | edit | - |"));
        assert!(text.contains("| docs | /wt/docs | feature/x | - | read-only | - |"));
        assert!(text.contains("`repo-api` (api), `repo-docs` (docs)"));
    }

    /// A main checkout on `main` and a worktree of it on the thread's branch,
    /// both with capitals in their path as on macOS.
    fn checkouts(name: &str) -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("cs-brief-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let main = root.join("Developer").join("CommandSlate").join("App");
        let worktree = root.join("wt").join("cs-1");
        fs::create_dir_all(main.join(".git")).unwrap();
        fs::write(main.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
        fs::create_dir_all(&worktree).unwrap();
        (fs::canonicalize(main).unwrap(), fs::canonicalize(worktree).unwrap())
    }

    /// The record as the engine keeps it: folders lowercased, worktrees spelt.
    fn record(main: &Path, worktree: Option<&Path>) -> Map<String, Value> {
        let main = main.to_string_lossy().into_owned();
        let mut record = serde_json::json!({"id": "t-1", "folders": [main.to_lowercase()]});
        if let Some(path) = worktree {
            record["worktrees"] = serde_json::json!([{
                "folder": main, "path": path.to_string_lossy(), "branch": "feature/thread",
                "baseBranch": "main", "ports": [41020],
            }]);
        }
        record.as_object().unwrap().clone()
    }

    fn brief_of(record: &Map<String, Value>) -> (Input, String) {
        let target = ChatTarget { thread_id: "t-1".into(), thread_dir: "/data/t-1".into(), provider: "claude".into() };
        let input = input_for(record, record, &[], &target, "Claude Code", String::new());
        let text = briefing(&input);
        (input, text)
    }

    #[test]
    fn a_worktree_thread_is_sent_to_its_worktree_and_branch_not_the_main_checkout() {
        let (main, worktree) = checkouts("worktree");
        let (input, text) = brief_of(&record(&main, Some(&worktree)));
        let wt = worktree.to_string_lossy();
        assert_eq!(input.repos.len(), 1);
        assert_eq!(input.repos[0].path, wt);
        assert_eq!(input.repos[0].branch.as_deref(), Some("feature/thread"));
        assert_eq!(input.repos[0].base.as_deref(), Some("main"));
        assert!(text.contains(&format!("| App | {wt} | feature/thread | main | edit |")), "{text}");
        // The table and PORTS name the same checkout.
        assert_eq!(input.ports, vec![("App".to_string(), wt.to_string(), vec![41020])]);
        assert!(!text.contains(&format!("| {} |", main.to_string_lossy())), "{text}");
    }

    #[test]
    fn a_main_checkout_thread_is_sent_to_the_main_checkout_on_its_branch() {
        let (main, _) = checkouts("local");
        let (input, text) = brief_of(&record(&main, None));
        let path = main.to_string_lossy();
        assert_eq!(input.repos.len(), 1);
        assert_eq!(normal(&input.repos[0].path), normal(&path));
        assert_eq!(input.repos[0].branch.as_deref(), Some("main"));
        assert_eq!(input.repos[0].base, None);
        assert!(input.ports.is_empty());
        assert!(text.to_lowercase().contains(&format!("| app | {} | main | - | edit |", path.to_lowercase())), "{text}");
    }

    #[test]
    fn names_are_cut_as_the_app_cuts_them() {
        assert_eq!(repo_agent_name("Command Slate.API"), "repo-command-slate-api");
        assert_eq!(repo_agent_name("--"), "repo-repo");
        assert_eq!(env_token("command-slate-api"), "COMMAND_SLATE_API");
    }
}
