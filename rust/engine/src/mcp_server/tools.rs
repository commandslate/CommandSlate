// Every tool `cs-engine mcp` serves: the list a pane is shown, in order and
// with its gating, and the one dispatch every call goes through. The thread
// and workspace tools live here too; each other group has a module of its
// own. Descriptions come from `prompts/tools/`.

use std::fs;
use std::path::Path;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::channels;
use super::context::{normalize_folder_path, repo_leaf_name, Ctx, TEAMMATE_ROLE};
use crate::protocol::{dart_json, dart_json_indented};
use crate::threads::dart_local_now;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

/// How a call is answered.
#[derive(Debug, PartialEq)]
pub enum Answer {
    /// The tool's text, `isError: false`, as `_text(id, await handler(args))`.
    Text(String),
    /// A handler that threw: `Error: $e`, `isError: true`.
    Thrown(String),
    /// Text as it is, with `isError: true`.
    Failed(String),
    /// Content blocks (a screenshot is an image), `isError: false`.
    Content(Vec<Value>),
    /// A JSON-RPC error instead of a result.
    Rpc(i64, String),
}

impl Answer {
    /// The JSON-RPC `result` (Ok) or `error` (Err) for this answer.
    pub fn into_reply(self) -> Result<Value, Value> {
        let text = |text: String, error: bool| json!({"content": [{"type": "text", "text": text}], "isError": error});
        match self {
            Answer::Text(t) => Ok(text(t, false)),
            Answer::Thrown(why) => Ok(text(format!("Error: {why}"), true)),
            Answer::Failed(t) => Ok(text(t, true)),
            Answer::Content(blocks) => Ok(json!({"content": blocks, "isError": false})),
            Answer::Rpc(code, message) => Err(json!({"code": code, "message": message})),
        }
    }
}

/// The tools this pane is shown.
pub fn list(ctx: &Ctx) -> Vec<Value> {
    let hidden = hidden(ctx);
    let mut listed: Vec<Value> = names_for_role(ctx).into_iter().filter(|n| !hidden.contains(n)).filter_map(|n| definition(ctx, n)).collect();
    listed.extend(super::plugin_tools::definitions(ctx));
    listed
}

/// The tool names a role sees, in order.
fn names_for_role(ctx: &Ctx) -> Vec<&'static str> {
    use super::{backdrops, blender, browser, feedback, plugins, review, themes};
    let mut names: Vec<&'static str> = Vec::new();
    if ctx.role() == TEAMMATE_ROLE {
        if super::chat_files::listed(ctx) {
            names.push(super::chat_files::SHOW);
        }
        if super::builder::listed(ctx) {
            names.extend(super::builder::NAMES);
            names.extend(super::pull_requests::NAMES);
        }
        if super::memory::listed(ctx) {
            names.extend(super::memory::NAMES);
        }
        return names;
    }
    let director = ctx.is_director();
    names.extend([
        "get_workspace_paths",
        "get_workspace_state",
        "list_folders",
        "update_plan",
        "wait_for_background",
        "read_image_as_png",
        "add_repo_to_thread",
        "note_dependency",
        "create_project",
    ]);
    names.extend(browser::NAMES);
    if director || blender::connector_on(ctx) {
        names.extend(blender::NAMES);
    }
    if director {
        names.push("plugin_guide");
        names.extend(plugins::NAMES);
        names.extend(super::installed_plugins::NAMES);
        names.extend(themes::NAMES);
        names.extend(backdrops::NAMES);
    }
    names.extend(review::NAMES);
    names.extend(super::pull_requests::NAMES);
    // Opening requests pushes, on the operator's yes; never from a review sub-thread.
    if !review::is_review_thread(ctx) {
        names.extend(super::requests::NAMES);
    }
    names.extend(super::runs::NAMES);
    names.push(super::chat_files::SHOW);
    if director {
        names.extend([
            "update_goal",
            "set_thread_state",
            "name_thread",
            "name_branch",
            "set_space_logo",
            "name_space",
            "ask_operator",
            "approve_tool_use",
            "show_release_notes",
            "list_worktrees",
        ]);
    } else {
        names.extend(["set_activity", "set_working", "register_worktree"]);
        names.extend(feedback::NAMES);
    }
    names
}

/// Whether this pane gets CommandSlate's `update_plan`: Codex has no plan tool
/// of its own, and Claude Code turns its `TodoWrite` and task tools off in some
/// sessions (remote, unattended), so it gets it as a fallback. Slate has none
/// either. Grok keeps its own.
fn plans_here(ctx: &Ctx) -> bool {
    matches!(ctx.harness(), Some("codex" | "claude" | "slate"))
}

/// Whether this pane gets `wait_for_background`: only Claude Code reports
/// its background commands and monitors, so only it has any to wait on.
fn waits_here(ctx: &Ctx) -> bool {
    matches!(ctx.harness(), Some("claude" | "slate"))
}

/// What the listing hides from [names_for_role]'s list.
fn hidden(ctx: &Ctx) -> Vec<&'static str> {
    use super::{blender, feedback, review};
    let mut off = Vec::new();
    if !blender::applies(ctx) {
        off.extend(blender::NAMES);
    }
    let sep = std::path::MAIN_SEPARATOR;
    if !ctx.folders().iter().any(|f| Path::new(&format!("{f}{sep}CHANGELOG.md")).exists()) {
        off.push("show_release_notes");
    }
    if !review::is_review_thread(ctx) {
        off.extend(review::NAMES);
    }
    if !plans_here(ctx) {
        off.push("update_plan");
    }
    if !waits_here(ctx) {
        off.push("wait_for_background");
    }
    if ctx.env("COMMANDSLATE_CLIENT") == Some("react") {
        off.extend(feedback::NAMES);
    }
    off
}

/// Whether [name] has a handler, listed for this pane or not.
pub fn known(name: &str) -> bool {
    use super::{backdrops, blender, browser, builder, feedback, installed_plugins, memory, plugins, project, pull_requests, requests, review, runs};
    NATIVE.contains(&name)
        || [
            &browser::NAMES[..],
            &feedback::NAMES,
            &project::NAMES,
            &blender::NAMES,
            &backdrops::NAMES,
            &plugins::NAMES,
            &installed_plugins::NAMES,
            &review::NAMES,
            &pull_requests::NAMES,
            &runs::NAMES,
            &requests::NAMES,
            &builder::NAMES,
            &memory::NAMES,
        ]
        .iter()
        .any(|group| group.contains(&name))
}

/// The arguments naming a file the agent sees from its own launch
/// directory, made absolute against it.
fn with_launch_relative_paths(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Map<String, Value> {
    let keys: &[&str] = match name {
        "read_image_as_png" => &["path", "output"],
        "show_in_chat" => &["path"],
        "register_worktree" => &["path"],
        _ => return args.clone(),
    };
    let mut out = args.clone();
    for key in keys {
        if let Some(Value::String(v)) = args.get(*key) {
            let v = dart_trim(v);
            if !v.is_empty() {
                let resolved = if Path::new(v).is_absolute() { v.to_string() } else { ctx.resolve(v) };
                out.insert((*key).to_string(), Value::String(resolved));
            }
        }
    }
    out
}

/// [asked] (an older name too) with [args], as the pane calls it.
pub fn dispatch(ctx: &Ctx, asked: Option<&str>, args: &Map<String, Value>) -> Answer {
    let Some(name) = asked.map(current_name) else { return Answer::Rpc(-32602, "Unknown tool: null".into()) };
    if !known(name) {
        return super::plugin_tools::call(ctx, name, args).unwrap_or_else(|| Answer::Rpc(-32602, format!("Unknown tool: {name}")));
    }
    let args = with_launch_relative_paths(ctx, name, args);
    if super::review::NAMES.contains(&name) && !super::review::is_review_thread(ctx) {
        return Answer::Failed(error_json(&format!("{name} is only available in a local agent review sub-thread.")));
    }
    if super::requests::NAMES.contains(&name) && (ctx.role() == TEAMMATE_ROLE || super::review::is_review_thread(ctx)) {
        return Answer::Failed(error_json(&format!("{name} is only available to a thread's own agent.")));
    }
    call(ctx, name, &args)
}

/// Tool [name]'s listing for this pane, whichever group it is in.
pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    use super::{backdrops, blender, browser, builder, feedback, installed_plugins, memory, plugins, project, pull_requests, requests, review, runs};
    macro_rules! route {
        ($($group:ident),*) => {
            $(if $group::NAMES.contains(&name) {
                return $group::definition(ctx, name);
            })*
        };
    }
    route!(browser, feedback, project, pull_requests, requests, runs, builder, memory, blender, backdrops, plugins, installed_plugins, review);
    base_definition(name)
}

/// Answers tool [name], whichever group it is in.
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    use super::{backdrops, blender, browser, builder, feedback, installed_plugins, memory, plugins, project, pull_requests, requests, review, runs};
    macro_rules! route {
        ($($group:ident),*) => {
            $(if $group::NAMES.contains(&name) {
                return $group::call(ctx, name, args);
            })*
        };
    }
    route!(browser, feedback, project, pull_requests, requests, runs, builder, memory, blender, backdrops, plugins, installed_plugins, review);
    base_call(ctx, name, args)
}

/// The tools served natively, in listing order.
pub const NATIVE: [&str; 26] = [
    "get_workspace_paths",
    "get_workspace_state",
    "list_folders",
    "update_plan",
    "wait_for_background",
    "read_image_as_png",
    "add_repo_to_thread",
    "note_dependency",
    "plugin_guide",
    "theme_list",
    "theme_get",
    "theme_save",
    "show_in_chat",
    "update_goal",
    "set_thread_state",
    "name_thread",
    "name_branch",
    "set_space_logo",
    "name_space",
    "ask_operator",
    "approve_tool_use",
    "show_release_notes",
    "list_worktrees",
    "set_activity",
    "set_working",
    "register_worktree",
];

/// An older build's names, still answered.
pub fn current_name(asked: &str) -> &str {
    match asked {
        "get_board_paths" => "get_workspace_paths",
        "get_board_state" => "get_workspace_state",
        other => other,
    }
}

/// A tool description from `prompts/tools/`, for the tools
/// whose listing is built per pane.
pub(super) fn prompt(name: &str) -> String {
    match name {
        "read_image_as_png" => tool_text!("read_image_as_png"),
        "plugin_spec_guide" => tool_text!("plugin_spec_guide"),
        _ => String::new(),
    }
}

/// The listing of thread tool [name] for this pane.
fn base_definition(name: &str) -> Option<Value> {
    if name == "read_image_as_png" {
        return Some(super::media::image_definition());
    }
    if super::themes::NAMES.contains(&name) {
        return super::themes::definition(name);
    }
    if name == super::chat_files::SHOW {
        return Some(super::chat_files::definition());
    }
    let timeout = || {
        json!({
            "type": "integer",
            "description": "Optional shorter wait; clamped to the board's question_timeout_seconds ceiling (default 600).",
        })
    };
    let empty = || json!({"type": "object", "properties": {}});
    let schema = match name {
        "get_workspace_paths" | "get_workspace_state" | "list_folders" | "plugin_guide" => empty(),
        "update_plan" => json!({
            "type": "object",
            "properties": {
                "explanation": {"type": "string", "description": "Optional: why the plan changed, in one sentence."},
                "plan": {
                    "type": "array",
                    "description": "The WHOLE plan, every step in order, each time: it replaces the one shown.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "step": {"type": "string", "description": "The step, as a short imperative line."},
                            "status": {"type": "string", "enum": ["pending", "in_progress", "completed"]},
                        },
                        "required": ["step", "status"],
                    },
                },
            },
            "required": ["plan"],
        }),
        "add_repo_to_thread" => json!({
            "type": "object",
            "properties": {
                "repo": {"type": "string", "description": "The repo you need, as you understand it: a folder name such as \"command-slate-api\", or a path. A name is matched against the workspace repos not on this thread yet; an absolute path outside the workspace folder adds that folder itself, git-initialised first when it is not a repo."},
                "reason": {"type": "string", "description": "One or two sentences on what you need to change there and why. Shown to the operator on the card."},
                "timeout_seconds": timeout(),
            },
            "required": ["repo", "reason"],
        }),
        "note_dependency" => json!({
            "type": "object",
            "properties": {
                "from": {"type": "string", "description": "The repo that uses the other as a library, by folder name: usually the app, website or service."},
                "to": {"type": "string", "description": "The library, framework or component kit it uses, by folder name: another repo of this workspace, never an app or an API."},
                "evidence": {"type": "string", "description": "Where you saw it, in a sentence: the file and what it takes from the other repo. Shown to the operator on the card."},
                "timeout_seconds": timeout(),
            },
            "required": ["from", "to", "evidence"],
        }),
        "update_goal" => json!({
            "type": "object",
            "properties": {
                "status": {"type": "string", "enum": ["complete", "blocked"], "description": "\"complete\" or \"blocked\"."},
                "note": {"type": "string", "description": "One line: what was done (complete) or what you need from the operator (blocked). Shown on the goal bar."},
            },
            "required": ["status", "note"],
        }),
        "set_thread_state" => json!({
            "type": "object",
            "properties": {
                "state": {"type": "string", "enum": ["needs_you", "finished"], "description": "\"needs_you\" or \"finished\"."},
                "note": {"type": "string", "description": "One line: what you need from the operator (needs_you) or what was done (finished). Shown on the thread row."},
            },
            "required": ["state", "note"],
        }),
        "name_thread" => json!({
            "type": "object",
            "properties": {
                "title": {"type": "string", "description": "The new display title for this thread."},
            },
            "required": ["title"],
        }),
        "name_space" => json!({
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "The space's new name, as people would say it (PixelForge, Recipe Box)."},
            },
            "required": ["name"],
        }),
        "set_space_logo" => json!({
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Absolute path of the square SVG or picture to make the space's logo."},
            },
            "required": ["path"],
        }),
        "name_branch" => json!({
            "type": "object",
            "properties": {
                "name": {"type": "string", "description": "The branch's name: <kind>/<short-slug>, the kind one of feature, fix, hotfix, chore, docs or refactor (e.g. fix/thread-setup-race). A name with no kind gets feature/."},
            },
            "required": ["name"],
        }),
        "ask_operator" => json!({
            "type": "object",
            "properties": {
                "question": {"type": "string", "description": "The question to show the operator."},
                "mode": {"type": "string", "enum": ["single", "multi"], "description": "single (radio buttons, default) or multi (checkboxes)."},
                "options": {
                    "type": "array",
                    "description": "The choices to offer. May be empty for a free-text-only question; a free-text \"Other\" box is always shown.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "label": {"type": "string"},
                            "description": {"type": "string", "description": "Optional dimmed explanation under the label."},
                        },
                        "required": ["label"],
                    },
                },
                "timeout_seconds": timeout(),
                "kind": {"type": "string", "description": "Free-form tag for the question (\"question\" default)."},
            },
            "required": ["question"],
        }),
        "approve_tool_use" => json!({
            "type": "object",
            "properties": {
                "tool_name": {"type": "string", "description": "The name of the tool awaiting approval."},
                "input": {"type": "object", "description": "The pending tool input; echoed back on approval as updatedInput (unchanged)."},
            },
            "required": ["tool_name"],
        }),
        "show_release_notes" => json!({
            "type": "object",
            "properties": {
                "notes": {"type": "string", "description": "The release-notes body to display verbatim. Omit to fall back to the top CHANGELOG.md entry in the project root."},
                "version": {"type": "string", "description": "Optional version string shown as an eyebrow chip (e.g. \"0.0.62\"). Filled from the CHANGELOG heading when notes are omitted and this is not given."},
                "title": {"type": "string", "description": "Optional display title for the sheet header (defaults to \"Release notes\")."},
            },
        }),
        "set_activity" => json!({
            "type": "object",
            "properties": {
                "activity": {"type": "string", "description": "What you are doing now, in one short present-tense sentence (e.g. \"wiring the roster row to board state\"). Pass an empty string to clear it. Capped at 120 characters and truncated beyond that."},
            },
            "required": ["activity"],
        }),
        "set_working" => json!({
            "type": "object",
            "properties": {
                "working": {"type": "boolean", "description": "true while you are actively working a turn, false when you have stopped and are waiting."},
            },
            "required": ["working"],
        }),
        "wait_for_background" => json!({
            "type": "object",
            "properties": {
                "tasks": {
                    "type": "array",
                    "description": "The ids of the background tasks you wait on, as the harness gave them when each started (\"Command running in background with ID: ...\").",
                    "items": {"type": "string"},
                    "minItems": 1,
                    "maxItems": 20,
                },
                "waiting": {"type": "boolean", "description": "Optional, default true. false says you no longer wait on them."},
            },
            "required": ["tasks"],
        }),
        "list_worktrees" => json!({
            "type": "object",
            "properties": {},
        }),
        "register_worktree" => json!({
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Absolute path of the worktree directory you created (the path you passed to `git worktree add`)."},
                "branch": {"type": "string", "description": "The branch checked out there, e.g. \"feature/my-change\". Optional - the board re-reads it from the checkout anyway - but it makes the registration legible on its own."},
                "repo_root": {"type": "string", "description": "The repo the worktree belongs to (the checkout you ran `git worktree add` from). Defaults to your pinned folder."},
                "folder": {"type": "string", "description": "The workspace folder this repo is linked as, if it differs from repo_root. Used to file the worktree against the right repo on the thread's record."},
            },
            "required": ["path"],
        }),
        _ => return None,
    };
    let description = match name {
        "get_workspace_paths" => tool_text!("get_workspace_paths"),
        "get_workspace_state" => tool_text!("get_workspace_state"),
        "list_folders" => tool_text!("list_folders"),
        "update_plan" => tool_text!("update_plan"),
        "wait_for_background" => tool_text!("wait_for_background"),
        "add_repo_to_thread" => tool_text!("add_repo_to_thread"),
        "note_dependency" => tool_text!("note_dependency"),
        "update_goal" => tool_text!("update_goal"),
        "set_thread_state" => tool_text!("set_thread_state"),
        "name_thread" => tool_text!("name_thread"),
        "name_branch" => tool_text!("name_branch"),
        "set_space_logo" => tool_text!("set_space_logo"),
        "name_space" => tool_text!("name_space"),
        "ask_operator" => tool_text!("ask_operator"),
        "approve_tool_use" => tool_text!("approve_tool_use"),
        "show_release_notes" => tool_text!("show_release_notes"),
        "set_activity" => tool_text!("set_activity"),
        "set_working" => tool_text!("set_working"),
        "list_worktrees" => tool_text!("list_worktrees"),
        "register_worktree" => tool_text!("register_worktree"),
        "plugin_guide" => tool_text!("plugin_guide"),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Whether `tools/list` names native tool [name] for this pane, by
/// Whether a role sees a tool, hidden ones included.
pub fn listed(ctx: &Ctx, name: &str) -> bool {
    let role = ctx.role();
    if name == super::chat_files::SHOW {
        return super::chat_files::listed(ctx);
    }
    if super::builder::NAMES.contains(&name) {
        return super::builder::listed(ctx);
    }
    if super::memory::NAMES.contains(&name) {
        return super::memory::listed(ctx);
    }
    if role == TEAMMATE_ROLE {
        // Read-only, so its own chat reads requests and checks as a thread does.
        return super::pull_requests::NAMES.contains(&name) && super::builder::listed(ctx);
    }
    match name {
        "get_workspace_paths" | "get_workspace_state" | "list_folders" | "add_repo_to_thread" | "note_dependency" | "read_image_as_png" => true,
        "update_plan" => plans_here(ctx),
        "wait_for_background" => waits_here(ctx),
        "update_goal" | "set_thread_state" | "name_thread" | "name_branch" | "set_space_logo" | "name_space" | "ask_operator"
        | "approve_tool_use" | "list_worktrees" => ctx.is_director(),
        "show_release_notes" => {
            ctx.is_director() && ctx.folders().iter().any(|f| Path::new(&format!("{f}{}CHANGELOG.md", std::path::MAIN_SEPARATOR)).exists())
        }
        "set_activity" | "set_working" | "register_worktree" => !ctx.is_director(),
        "plugin_guide" => ctx.is_director(),
        "theme_list" | "theme_get" | "theme_save" => ctx.is_director(),
        _ => false,
    }
}

/// Answers thread tool [name] with [args].
fn base_call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    match name {
        "get_workspace_paths" => get_workspace_paths(ctx),
        "get_workspace_state" => get_workspace_state(ctx),
        "list_folders" => list_folders(ctx),
        "update_plan" => Answer::Text(update_plan(args.get("plan"))),
        "wait_for_background" => Answer::Text(wait_for_background(args)),
        "add_repo_to_thread" => add_repo_to_thread(ctx, args),
        "note_dependency" => note_dependency(ctx, args),
        "update_goal" => match (opt_str(args, "status"), opt_str(args, "note")) {
            (Ok(status), Ok(note)) => update_goal(ctx, status, note),
            (Err(e), _) | (_, Err(e)) => Answer::Thrown(e),
        },
        "name_thread" => match opt_str(args, "title") {
            Ok(title) => name_thread(ctx, title),
            Err(e) => Answer::Thrown(e),
        },
        "name_space" => match opt_str(args, "name") {
            Ok(name) => name_space(ctx, name),
            Err(e) => Answer::Thrown(e),
        },
        "set_space_logo" => match opt_str(args, "path") {
            Ok(path) => set_space_logo(ctx, path),
            Err(e) => Answer::Thrown(e),
        },
        "name_branch" => match opt_str(args, "name") {
            Ok(name) => name_branch(ctx, name),
            Err(e) => Answer::Thrown(e),
        },
        "set_thread_state" => match (opt_str(args, "state"), opt_str(args, "note")) {
            (Ok(state), Ok(note)) => set_thread_state(ctx, state, note),
            (Err(e), _) | (_, Err(e)) => Answer::Thrown(e),
        },
        "ask_operator" => ask_operator(ctx, args),
        "approve_tool_use" => approve_tool_use(ctx, args),
        "show_release_notes" => show_release_notes(ctx, args),
        "set_activity" => match opt_str(args, "activity") {
            Ok(activity) => set_activity(ctx, activity),
            Err(e) => Answer::Thrown(e),
        },
        "set_working" => set_working(ctx, args.get("working")),
        "list_worktrees" => super::worktrees::list_worktrees(ctx, args),
        "read_image_as_png" => super::media::read_image_as_png(ctx, args),
        "show_in_chat" => super::chat_files::show_in_chat(ctx, args),
        "theme_list" | "theme_get" | "theme_save" => super::themes::call(ctx, name, args),
        // Only a thread's own agent may use plugins.
        "plugin_guide" if !ctx.is_director() || ctx.pane_id().is_none() => {
            Answer::Text(dart_json(&json!({"ok": false, "errors": ["only a thread's agent can use plugins"]})))
        }
        "plugin_guide" => Answer::Text(prompt("plugin_spec_guide")),
        "register_worktree" => super::worktrees::register_worktree(ctx, args),
        _ => Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    }
}

// ---- argument casts

/// The type name a cast error gives [v].
pub(super) fn dart_type_name(v: &Value) -> &'static str {
    match v {
        Value::Null => "Null",
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_f64() => "double",
        Value::Number(_) => "int",
        Value::String(_) => "String",
        Value::Array(_) => "List<dynamic>",
        Value::Object(_) => "_Map<String, dynamic>",
    }
}

/// The `TypeError` text of `v as <wanted>`.
pub(super) fn cast_error(v: &Value, wanted: &str) -> String {
    format!("type '{}' is not a subtype of type '{wanted}' in type cast", dart_type_name(v))
}

/// `args[key] as String?`: Err with the `TypeError` text where the cast throws.
pub(super) fn opt_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(v) => Err(cast_error(v, "String?")),
    }
}

/// `(args[key] as num?)?.toInt()`.
pub(super) fn opt_int(args: &Map<String, Value>, key: &str) -> Result<Option<i64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64))),
        Some(v) => Err(cast_error(v, "num?")),
    }
}

/// `(args[key] as String?)?.trim() ?? ''`.
fn trimmed(args: &Map<String, Value>, key: &str) -> Result<String, String> {
    Ok(opt_str(args, key)?.map(dart_trim).unwrap_or_default().to_string())
}

/// Trims Unicode white space and the BOM.
pub(super) fn dart_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}

// ---- results

pub(super) fn json_out(value: Value) -> String {
    dart_json_indented(&value)
}

pub(super) fn error_json(message: &str) -> String {
    json_out(json!({"ok": false, "error": message}))
}

/// The length in UTF-16 code units.
pub(super) fn dart_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// `substring(0, n)` in UTF-16 code units.
fn dart_prefix(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

/// Runs of white space as one space, cut to [max] with an ellipsis.
fn one_line(text: &str, max: usize) -> String {
    static RUNS: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"[\s\u{feff}]+").unwrap());
    let flat = RUNS.replace_all(text, " ");
    let flat = dart_trim(&flat);
    if dart_len(flat) <= max {
        flat.to_string()
    } else {
        format!("{}…", dart_prefix(flat, max - 1))
    }
}

const ACTIVITY_MAX: usize = 120;

// ---- read-only tools

fn get_workspace_paths(ctx: &Ctx) -> Answer {
    let dir = ctx.workspace_dir();
    let sep = std::path::MAIN_SEPARATOR;
    Answer::Text(dart_json(&json!({
        "workspaceDir": dir,
        "panes": format!("{dir}{sep}panes"),
    })))
}

/// The pane's board state from the store.
pub(super) fn read_state(ctx: &Ctx) -> Result<String, String> {
    let (root, workspace, thread) = crate::db::board_place(Path::new(&ctx.workspace_dir()));
    match crate::db::open_existing(&root) {
        Some(_) => {
            Ok(crate::db::board_state(&root, &workspace, &thread).unwrap_or_else(|| "{\"workers\": [], \"note\": \"No board state yet.\"}".into()))
        }
        None => Ok("{\"workers\": [], \"note\": \"No board state yet.\"}".into()),
    }
}

fn get_workspace_state(ctx: &Ctx) -> Answer {
    match read_state(ctx) {
        Err(e) => Answer::Thrown(e),
        Ok(text) => Answer::Text(text),
    }
}

fn list_folders(ctx: &Ctx) -> Answer {
    let folders = ctx.folders();
    if folders.is_empty() {
        return Answer::Text("No folders configured.".into());
    }
    let mut lines = Vec::new();
    for (i, folder) in folders.iter().enumerate() {
        let swapped = folder.replace('\\', "/");
        // No parts is an error.
        let Some(leaf) = swapped.split('/').rfind(|s| !s.is_empty()) else { return Answer::Thrown("Bad state: No element".into()) };
        let default = if i == 0 { " (default)" } else { "" };
        lines.push(format!("{i}: {leaf}{default} — {folder}"));
    }
    Answer::Text(lines.join("\n").trim_end().to_string())
}

// ---- the pane's own state

fn update_plan(plan: Option<&Value>) -> String {
    let steps = match plan {
        Some(Value::Array(steps)) if steps.iter().all(|s| s.as_object().is_some_and(|m| m.get("step").is_some_and(Value::is_string))) => steps,
        _ => return error_json("plan must be a list of {step, status}. Nothing was changed."),
    };
    let done = steps.iter().filter(|s| s.get("status").and_then(Value::as_str) == Some("completed")).count();
    json_out(json!({"updated": true, "summary": format!("Plan updated: {done} of {} steps done.", steps.len())}))
}

/// Nothing is written: the engine reads the call off the chat's own
/// transcript (`chat_work::Work::wait`), so it costs no request and a
/// restarted engine reads it again.
fn wait_for_background(args: &Map<String, Value>) -> String {
    let tasks: Vec<&str> = args
        .get("tasks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect();
    if tasks.is_empty() {
        return error_json("tasks must list at least one background task id. Nothing was changed.");
    }
    let waiting = args.get("waiting").and_then(Value::as_bool).unwrap_or(true);
    let summary = if waiting {
        format!(
            "Waiting on {}: the thread shows as working while any of them runs. An id that is not one of your running background tasks does nothing.",
            tasks.join(", ")
        )
    } else {
        format!("No longer waiting on {}.", tasks.join(", "))
    };
    json_out(json!({"waiting": waiting, "tasks": tasks, "summary": summary}))
}

fn write_atomically(file: &Path, text: &str) -> Result<(), String> {
    super::dart_io::write_atomically(file, text)
}

fn set_activity(ctx: &Ctx, activity: Option<&str>) -> Answer {
    let Some(id) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let dir = ctx.pane_dir(id);
    let text = one_line(activity.unwrap_or(""), ACTIVITY_MAX);
    let written = (|| {
        super::dart_io::create_dir(Path::new(&dir))?;
        let file = Path::new(&dir).join("status.json");
        let mut status = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| match serde_json::from_str::<Value>(&raw) {
                Ok(Value::Object(map)) => Some(map),
                _ => None,
            })
            .unwrap_or_default();
        status.insert("summary".into(), json!(text));
        status.insert("updatedAt".into(), json!(dart_local_now()));
        write_atomically(&file, &dart_json(&Value::Object(status)))
    })();
    if let Err(e) = written {
        return Answer::Text(error_json(&format!("Could not record the activity: {e}")));
    }
    let summary = if text.is_empty() {
        "Cleared your activity line. Your row falls back to naming the task you were assigned.".to_string()
    } else {
        format!(
            "The operator now sees \"{text}\" on your row. Call this again when you move on to something else - if it is left to go stale the board falls back to naming your assigned task."
        )
    };
    Answer::Text(json_out(json!({"set": true, "workerId": id, "activity": text, "summary": summary})))
}

fn set_working(ctx: &Ctx, working: Option<&Value>) -> Answer {
    let Some(id) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let Some(working) = working.and_then(Value::as_bool) else {
        return Answer::Text(error_json("working must be true or false. Nothing was changed."));
    };
    let dir = ctx.pane_dir(id);
    let flag = dart_json(&json!({"working": working, "workingAt": dart_local_now()}));
    let written = super::dart_io::create_dir(Path::new(&dir)).and_then(|_| write_atomically(&Path::new(&dir).join("working.json"), &flag));
    if let Err(e) = written {
        return Answer::Text(error_json(&format!("Could not record the working flag: {e}")));
    }
    let summary = if working {
        "Your thread now shows as working in the sidebar. Call set_working with false when you stop."
    } else {
        "Your thread now shows as resting in the sidebar."
    };
    Answer::Text(json_out(json!({"set": true, "workerId": id, "working": working, "summary": summary})))
}

fn update_goal(ctx: &Ctx, status: Option<&str>, note: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("update_goal is for the thread's own agent. Report to the director instead."));
    }
    let Some(id) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let wire = dart_trim(status.unwrap_or("")).to_lowercase();
    if wire != "complete" && wire != "blocked" {
        return Answer::Text(error_json(&format!(
            "status must be \"complete\" or \"blocked\"; got \"{}\". Nothing was changed.",
            status.unwrap_or("")
        )));
    }
    let reason = one_line(note.unwrap_or(""), ACTIVITY_MAX);
    if reason.is_empty() {
        return Answer::Text(error_json(if wire == "complete" {
            "note is required: one line on what was done."
        } else {
            "note is required: say what you need from the operator."
        }));
    }
    let dir = ctx.pane_dir(id);
    let saved = fs::read_to_string(Path::new(&dir).join("chat_goal.json")).ok().and_then(|raw| match serde_json::from_str::<Value>(&raw) {
        Ok(Value::Object(map)) => Some(map),
        _ => None,
    });
    let Some(saved) = saved.filter(|s| s.get("status").and_then(Value::as_str) != Some("complete")) else {
        return Answer::Text(error_json("This thread has no open goal. Only the operator sets one, with /goal. Nothing was changed."));
    };
    let flag = dart_json(&json!({"ref": id, "status": wire, "note": reason}));
    let written =
        super::dart_io::create_dir(Path::new(&dir)).and_then(|_| super::dart_io::write(&Path::new(&dir).join("goal.flag"), flag.as_bytes()));
    if let Err(e) = written {
        return Answer::Text(error_json(&format!("Could not update the goal: {e}")));
    }
    nudge_engine(ctx);
    let summary = if wire == "complete" {
        "Marked the goal complete. The board stops prompting you to continue, and the goal bar shows your note."
    } else {
        "Marked the goal blocked. The board stops prompting you until the operator answers or resumes it; the goal bar shows what you need."
    };
    Answer::Text(json_out(json!({
        "updated": true,
        "goal": saved.get("objective").cloned().unwrap_or(Value::Null),
        "status": wire,
        "note": reason,
        "summary": summary,
    })))
}

fn set_thread_state(ctx: &Ctx, state: Option<&str>, note: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("set_thread_state is for the thread's own agent. Report to the director instead."));
    }
    let Some(id) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let wire = dart_trim(state.unwrap_or("")).to_lowercase();
    if wire != "needs_you" && wire != "finished" {
        return Answer::Text(error_json(&format!(
            "state must be \"needs_you\" or \"finished\"; got \"{}\". Nothing was changed.",
            state.unwrap_or("")
        )));
    }
    let reason = one_line(note.unwrap_or(""), ACTIVITY_MAX);
    if reason.is_empty() {
        return Answer::Text(error_json(if wire == "finished" {
            "note is required: one line on what was done."
        } else {
            "note is required: say what you need from the operator."
        }));
    }
    let dir = ctx.pane_dir(id);
    let flag = dart_json(&json!({"ref": id, "status": wire, "note": reason}));
    let written =
        super::dart_io::create_dir(Path::new(&dir)).and_then(|_| super::dart_io::write(&Path::new(&dir).join("thread-state.flag"), flag.as_bytes()));
    if let Err(e) = written {
        return Answer::Text(error_json(&format!("Could not file the thread: {e}")));
    }
    nudge_engine(ctx);
    let summary =
        if wire == "finished" { "Pinned the thread as finished." } else { "Filed the thread under Needs you until the operator writes to it." };
    Answer::Text(json_out(json!({"updated": true, "state": wire, "note": reason, "summary": summary})))
}

/// Has the engine read the flag a tool just left in its pane now, where it
/// would otherwise sit until the pane's next poll.
fn nudge_engine(ctx: &Ctx) {
    crate::client::nudge_panes(&ctx.data_root().to_string_lossy());
}

/// The space's shown name, as `updateWorkspace`'s `displayName` sets it; its
/// folder, and every path keyed by it, stays as it is.
fn name_space(ctx: &Ctx, name: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("name_space is for the thread's own agent."));
    }
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty() && n.chars().count() <= 60) else {
        return Answer::Text(error_json("Give the space a name of 60 characters at most."));
    };
    let change = crate::workspaces::Change { display_name: Some(name.to_string()), ..Default::default() };
    match crate::workspaces::update(&ctx.data_root(), ctx.workspace_root_dir(), change) {
        Ok(_) => {
            nudge_engine(ctx);
            Answer::Text(json_out(json!({"named": true, "name": name, "summary": "The space is named."})))
        }
        Err((_, why)) => Answer::Text(error_json(&format!("{why} The name was not changed."))),
    }
}

/// The space's icon from a picture the agent drew or found: written into the
/// workspace's own dir as `setWorkspaceIcon` writes it, held to the same checks.
fn set_space_logo(ctx: &Ctx, path: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("set_space_logo is for the thread's own agent."));
    }
    let Some(path) = path.map(str::trim).filter(|p| Path::new(p).is_absolute()) else {
        return Answer::Text(error_json("Give the logo's absolute path."));
    };
    match crate::workspace_icon::set(Path::new(ctx.workspace_root_dir()), Path::new(path)) {
        Ok(()) => {
            nudge_engine(ctx);
            Answer::Text(json_out(json!({"set": true, "summary": "The space's logo is set."})))
        }
        Err((_, why)) => Answer::Text(error_json(&format!("{why} The logo was not changed."))),
    }
}

fn name_thread(ctx: &Ctx, title: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("name_thread is for the thread's own agent."));
    }
    let Some(pane) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let Some(record) = own_thread_record(ctx) else {
        return Answer::Text(error_json("This pane is not on a thread, so there is no thread to name."));
    };
    let Some(id) = record.get("id").and_then(Value::as_str) else {
        return Answer::Text(error_json("The thread record has no id."));
    };
    match crate::threads::rename_thread(Path::new(ctx.workspace_root_dir()), id, title.unwrap_or("")) {
        Ok(updated) => {
            let dir = ctx.pane_dir(pane);
            let written = super::dart_io::create_dir(Path::new(&dir))
                .and_then(|_| super::dart_io::write(&Path::new(&dir).join(super::THREAD_NAMED_FLAG), b"{}"));
            nudge_engine(ctx);
            Answer::Text(json_out(json!({
                "renamed": record.get("title") != updated.get("title"),
                "threadId": id,
                "title": updated.get("title"),
                "summary": match written {
                    Ok(()) => "Saved the thread title.".to_string(),
                    Err(e) => format!("Saved the thread title, but could not notify the app: {e}"),
                },
            })))
        }
        Err((_, why)) => Answer::Text(error_json(&format!("{why} Nothing was renamed."))),
    }
}

/// `name_branch`: the thread's agent names the working branch its new
/// thread was cut on, in every worktree of the thread, while it is not on
/// origin. The engine refreshes the thread's rows from the flag left behind.
fn name_branch(ctx: &Ctx, name: Option<&str>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("name_branch is for the thread's own agent."));
    }
    let Some(pane) = ctx.pane_id() else {
        return Answer::Text(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let name = dart_trim(name.unwrap_or(""));
    if name.is_empty() {
        return Answer::Text(error_json("name is required: <kind>/<short-slug>, e.g. fix/thread-setup-race."));
    }
    let Some(id) = own_thread_record(ctx).and_then(|r| r.get("id").and_then(Value::as_str).map(str::to_string)) else {
        return Answer::Text(error_json("This pane is not on a thread, so there is no branch to name."));
    };
    let ws = Path::new(ctx.workspace_root_dir()).to_path_buf();
    match crate::worktrees::name_thread_branch(&ws, &id, name) {
        Ok((old, new)) => {
            let dir = ctx.pane_dir(pane);
            let _ = super::dart_io::create_dir(Path::new(&dir))
                .and_then(|_| super::dart_io::write(&Path::new(&dir).join(super::BRANCH_NAMED_FLAG), b"{}"));
            nudge_engine(ctx);
            let summary = if old == new {
                format!("The branch is already {new}; nothing changed.")
            } else {
                format!("{old} is now {new} in every worktree of this thread (renamed, or cut fresh from the base where {old} had landed). Commit on {new} from here on; the checkouts did not move.")
            };
            Answer::Text(json_out(json!({"renamed": old != new, "from": old, "branch": new, "summary": summary})))
        }
        Err(why) => Answer::Text(error_json(&format!("{why} Nothing was renamed."))),
    }
}

// ---- workspace settings, as `WorkspaceSettings.load` reads the few used here

struct Settings {
    question_timeout_seconds: i64,
    allow_operator_questions: bool,
    unattended_allows: bool,
}

/// `<workspaceDir>/settings.json` as `WorkspaceSettings.load` reads it: an
/// object, else nothing set.
pub(super) fn settings_map(root_dir: &str) -> Map<String, Value> {
    fs::read_to_string(format!("{root_dir}/settings.json"))
        .ok()
        .and_then(|raw| match serde_json::from_str::<Value>(&raw) {
            Ok(Value::Object(map)) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

fn settings(root_dir: &str) -> Settings {
    let map = settings_map(root_dir);
    Settings {
        // A number of at least 1, truncated.
        question_timeout_seconds: map.get("question_timeout_seconds").and_then(Value::as_f64).filter(|v| *v >= 1.0).map_or(600, |v| v as i64),
        allow_operator_questions: map.get("allow_operator_questions").and_then(Value::as_bool).unwrap_or(true),
        unattended_allows: map.get("unattended_tool_policy").and_then(Value::as_str) == Some("allow"),
    }
}

// ---- ask_operator and the permission gate

const ANSWER_STATUSES: [&str; 4] = ["answered", "timeout", "dismissed", "busy"];

/// What a question must carry to be read.
fn question_valid(q: &Map<String, Value>) -> bool {
    let text = |k: &str| q.get(k).and_then(Value::as_str).is_some_and(|v| !dart_trim(v).is_empty());
    text("requestId") && text("question")
}

pub(super) fn question_pending(pane: &Path) -> Option<String> {
    channels::pending(&pane.join("question.json"), &pane.join("answer.json"), question_valid, "askedAtIso", &ANSWER_STATUSES, true)
}

/// The operator's answer to a question.
pub(super) struct Operator {
    pub(super) status: String,
    pub(super) selected: Vec<String>,
    pub(super) free_text: Option<String>,
}

pub(super) fn await_answer(pane: &Path, id: &str, timeout: i64, abort: impl Fn() -> bool) -> Operator {
    let answer = channels::wait(&pane.join("answer.json"), id, &ANSWER_STATUSES, true, Duration::from_secs(timeout.max(0) as u64), abort);
    match answer {
        Some(body) => Operator {
            status: channels::str_of(&body, "status").to_string(),
            selected: body
                .get("selected")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(String::from)
                .collect(),
            free_text: body.get("freeText").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from),
        },
        None => Operator { status: "timeout".into(), selected: Vec::new(), free_text: None },
    }
}

fn ask_operator(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("ask_operator is only for the thread's agent. Put the question to the operator in your reply instead."));
    }
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Answer::Text(error_json(
            "WORKSPACE_PANE_ID is not set for this pane, so the question cannot be attributed. ask_operator is unavailable.",
        ));
    };
    let question = match opt_str(args, "question") {
        Ok(q) => q.map(dart_trim).unwrap_or(""),
        Err(e) => return Answer::Thrown(e),
    };
    if question.is_empty() {
        return Answer::Text(error_json("question is required."));
    }
    let multi = args.get("mode").and_then(Value::as_str) == Some("multi");
    let options: Vec<crate::questions::Choice> = args
        .get("options")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_object)
        .filter_map(|o| {
            let label = dart_trim(o.get("label")?.as_str()?);
            if label.is_empty() {
                return None;
            }
            let description = o.get("description").and_then(Value::as_str).map(dart_trim).filter(|d| !d.is_empty());
            Some(crate::questions::Choice::new(label, description))
        })
        .collect();
    let kind = match opt_str(args, "kind") {
        Ok(k) => k.map(dart_trim),
        Err(e) => return Answer::Thrown(e),
    };
    let root = ctx.workspace_root_dir();
    let set = settings(root);
    if !set.allow_operator_questions {
        return Answer::Text(json_out(json!({
            "status": "questions_off",
            "selected": [],
            "summary": "Operator questions are turned off for this board, so this was not shown. Proceed with your own best judgment and note in your report that you decided without asking.",
        })));
    }
    let requested = match opt_int(args, "timeout_seconds") {
        Ok(r) => r,
        Err(e) => return Answer::Thrown(e),
    };
    let timeout = channels::effective_timeout(requested, set.question_timeout_seconds);
    let dir = ctx.pane_dir(pane_id);
    let pane = Path::new(&dir);
    if let Some(pending) = question_pending(pane) {
        return Answer::Text(json_out(json!({
            "status": "busy",
            "pendingRequestId": pending,
            "summary": format!("This pane already has question \"{pending}\" pending with the operator. Wait for it to resolve before asking again."),
        })));
    }
    let kind = kind.filter(|k| !k.is_empty()).unwrap_or("question");
    let request = match ask(pane, question, multi, &options, timeout, kind) {
        Ok(request) => request,
        Err(e) => return Answer::Thrown(e),
    };
    let answer = await_answer(pane, &request, timeout, || false);
    let summary = match answer.status.as_str() {
        "answered" => format!(
            "The operator answered{}{}.",
            if answer.selected.is_empty() { String::new() } else { format!(": {}", answer.selected.join("; ")) },
            answer.free_text.as_ref().map_or(String::new(), |t| format!(" (free text: {t})")),
        ),
        "dismissed" => {
            "The operator saw the question and declined to choose. Proceed with your own best judgment and record that the operator did not choose."
                .into()
        }
        "timeout" => format!("No answer within {timeout}s. Proceed with your own best judgment and note the unanswered question in your report."),
        _ => "Another question was already pending.".into(),
    };
    let mut out = Map::new();
    out.insert("status".into(), json!(answer.status));
    out.insert("requestId".into(), json!(request));
    out.insert("selected".into(), json!(answer.selected));
    if let Some(text) = &answer.free_text {
        out.insert("freeText".into(), json!(text));
    }
    out.insert("timeoutSeconds".into(), json!(timeout));
    out.insert("summary".into(), json!(summary));
    Answer::Text(json_out(Value::Object(out)))
}

/// The question written, or the error text of the step that failed (the
/// folder made, then the file written).
fn ask(pane: &Path, question: &str, multi: bool, options: &[crate::questions::Choice], timeout: i64, kind: &str) -> Result<String, String> {
    super::dart_io::create_dir(pane)?;
    crate::questions::ask(pane, question, multi, options, timeout, kind, channels_now()).map_err(|_| {
        let file = pane.join("question.json");
        match fs::OpenOptions::new().append(true).create(true).open(&file) {
            Err(e) => super::dart_io::fs_error("Cannot open file", &file.to_string_lossy(), &e),
            Ok(_) => format!("FileSystemException: Cannot write file, path = '{}'", file.to_string_lossy()),
        }
    })
}

pub(super) fn channels_now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn permit_allow(input: Option<&Value>) -> String {
    match input.filter(|v| v.is_object()) {
        Some(input) => dart_json(&json!({"behavior": "allow", "updatedInput": input})),
        None => dart_json(&json!({"behavior": "allow"})),
    }
}

fn permit_deny(message: &str) -> String {
    dart_json(&json!({"behavior": "deny", "message": message}))
}

/// A heartbeat at most 20 s old.
pub(super) fn app_attached(root_dir: &str) -> bool {
    let file = format!("{}/app-attached.lease", root_dir.trim_end_matches(['/', '\\']));
    let Ok(raw) = fs::read_to_string(file) else { return false };
    let first = raw.split('\n').next().unwrap_or("").trim();
    crate::questions::dart_time_ms(first).is_some_and(|seen| channels_now() - seen <= 20_000)
}

fn truncate_summary(text: &str) -> String {
    if dart_len(text) <= 200 {
        text.to_string()
    } else {
        format!("{}...", dart_prefix(text, 200))
    }
}

fn tool_input_summary(input: Option<&Value>) -> Option<String> {
    let input = input?.as_object().filter(|m| !m.is_empty())?;
    if let Some(command) = input.get("command").and_then(Value::as_str).map(dart_trim).filter(|c| !c.is_empty()) {
        return Some(truncate_summary(command));
    }
    let path = match input.get("file_path") {
        None | Some(Value::Null) => input.get("path"),
        found => found,
    };
    if let Some(path) = path.and_then(Value::as_str).map(dart_trim).filter(|p| !p.is_empty()) {
        return Some(truncate_summary(path));
    }
    Some(truncate_summary(&dart_json(&Value::Object(input.clone()))))
}

fn unattended(set: &Settings, tool: &str, input: Option<&Value>) -> String {
    if set.unattended_allows {
        permit_allow(input)
    } else {
        permit_deny(&crate::thread_brief::render("director/unattended_pause", &[("tool_name", tool)]))
    }
}

fn approve_tool_use(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(permit_deny("approve_tool_use is director-only."));
    }
    // `(args['tool_name'] ?? args['toolName'] ?? args['name'] ?? '').toString()`:
    // only a string (or nothing) reads the same here as there.
    let named = ["tool_name", "toolName", "name"].iter().find_map(|k| args.get(*k).filter(|v| !v.is_null()));
    let shown;
    let tool = match named {
        None => "",
        Some(Value::String(s)) => dart_trim(s),
        Some(other) => {
            shown = super::prompts::dart_to_string(other);
            dart_trim(&shown)
        }
    };
    let input = args.get("input");
    if tool.is_empty() {
        return Answer::Text(permit_deny("Could not determine the tool name from the permission request; denying for safety."));
    }
    if crate::tool_approvals::auto_approved(tool) {
        return Answer::Text(permit_allow(input));
    }
    let root = ctx.workspace_root_dir();
    if crate::tool_approvals::stored(Path::new(root)).contains(tool) {
        return Answer::Text(permit_allow(input));
    }
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Answer::Text(permit_deny(&format!("No attributable director pane for the permission request; denying \"{tool}\" for safety.")));
    };
    let set = settings(root);
    if !app_attached(root) {
        return Answer::Text(unattended(&set, tool, input));
    }
    let timeout = set.question_timeout_seconds;
    let dir = ctx.pane_dir(pane_id);
    let pane = Path::new(&dir);
    if question_pending(pane).is_some() {
        return Answer::Text(permit_deny("Another operator prompt is pending; try again."));
    }
    let question = match tool_input_summary(input) {
        Some(summary) => format!("Allow the director to use the tool \"{tool}\"?\n{summary}"),
        None => format!("Allow the director to use the tool \"{tool}\"?"),
    };
    let choices = [crate::questions::Choice::new("Allow", None), crate::questions::Choice::new("Deny", None)];
    let request = match ask(pane, &question, false, &choices, timeout, "permission") {
        Ok(request) => request,
        Err(e) => return Answer::Thrown(e),
    };
    let answer = await_answer(pane, &request, timeout, || !app_attached(root));
    if answer.status == "timeout" && !app_attached(root) {
        return Answer::Text(unattended(&set, tool, input));
    }
    let approved = answer.status == "answered" && answer.selected.iter().any(|s| s.to_lowercase() == "allow");
    Answer::Text(if approved { permit_allow(input) } else { permit_deny(&format!("Operator did not approve \"{tool}\".")) })
}

// ---- show_release_notes

/// The first `## [X.Y.Z]` heading's version and body.
fn top_changelog_entry(changelog: &str) -> Option<(String, String)> {
    static HEADING: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^##\s+\[(\d+\.\d+\.\d+)\]").unwrap());
    static NEXT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^##\s").unwrap());
    // `LineSplitter`: \n, \r\n and a lone \r each end a line.
    let lines: Vec<&str> = changelog.split("\r\n").flat_map(|l| l.split(['\n', '\r'])).collect();
    let lines = if changelog.ends_with('\n') || changelog.ends_with('\r') { &lines[..lines.len() - 1] } else { &lines[..] };
    let start = lines.iter().position(|l| HEADING.is_match(l))?;
    let version = HEADING.captures(lines[start])?[1].to_string();
    let body: Vec<&str> = lines[start + 1..].iter().take_while(|l| !NEXT.is_match(l)).copied().collect();
    Some((version, dart_trim(&body.join("\n")).to_string()))
}

fn show_release_notes(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    if !ctx.is_director() {
        return Answer::Text(error_json("show_release_notes is only for the thread's agent. Give the notes to the operator in your reply instead."));
    }
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Answer::Text(error_json(
            "WORKSPACE_PANE_ID is not set for this pane, so the sheet cannot be attributed. show_release_notes is unavailable.",
        ));
    };
    let (notes, version, title) = match (opt_str(args, "notes"), opt_str(args, "version"), opt_str(args, "title")) {
        (Ok(n), Ok(v), Ok(t)) => (n, v, t),
        (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Answer::Thrown(e),
    };
    let mut notes = notes.map(dart_trim).map(String::from);
    let mut version = version.map(dart_trim).map(String::from);
    let title = title.map(dart_trim);
    if notes.as_deref().is_none_or(str::is_empty) {
        let root = ctx.env("WORKSPACE_ROOT").filter(|r| !r.is_empty()).map(String::from);
        let base = root.or_else(|| ctx.folders().first().cloned());
        let entry = base.and_then(|base| fs::read_to_string(format!("{base}/CHANGELOG.md")).ok()).and_then(|text| top_changelog_entry(&text));
        let Some((entry_version, body)) = entry else {
            return Answer::Text(error_json(
                "notes was empty and no top \"## [X.Y.Z]\" entry could be read from CHANGELOG.md in the project root. Pass the notes body directly.",
            ));
        };
        if version.as_deref().is_none_or(str::is_empty) {
            version = Some(entry_version.clone());
        }
        if body.is_empty() {
            return Answer::Text(error_json(&format!(
                "The top CHANGELOG.md entry (version {entry_version}) had no body to show. Pass the notes body directly."
            )));
        }
        notes = Some(body);
    }
    let notes = notes.unwrap_or_default();
    let version = version.filter(|v| !v.is_empty());
    let title = title.filter(|t| !t.is_empty());
    let dir = ctx.pane_dir(pane_id);
    let file = Path::new(&dir).join("release_notes.json");
    if let Err(e) = super::dart_io::create_dir(Path::new(&dir)) {
        return Answer::Thrown(e);
    }
    let seq = channels::next_seq(&file);
    let request = format!("rn-{seq}");
    let mut body = Map::new();
    body.insert("requestId".into(), json!(request));
    body.insert("notes".into(), json!(notes));
    if let Some(v) = &version {
        body.insert("version".into(), json!(v));
    }
    if let Some(t) = title {
        body.insert("title".into(), json!(t));
    }
    body.insert("shownAtIso".into(), json!(dart_local_now()));
    if let Err(e) = channels::write(&file, seq, &Value::Object(body)) {
        return Answer::Thrown(e);
    }
    let mut out = Map::new();
    out.insert("ok".into(), json!(true));
    out.insert("requestId".into(), json!(request));
    if let Some(v) = &version {
        out.insert("version".into(), json!(v));
    }
    if let Some(t) = title {
        out.insert("title".into(), json!(t));
    }
    out.insert("notes".into(), json!(notes));
    out.insert(
        "summary".into(),
        json!("Release notes sheet opened on the board for copy-paste. It stays up until the operator closes it; nothing is awaited."),
    );
    Answer::Text(json_out(Value::Object(out)))
}

// ---- note_dependency

const DEPENDENCY_STATUSES: [&str; 6] = ["confirmed", "rejected", "later", "timeout", "busy", "failed"];

fn note_dependency(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Answer::Text(error_json(
            "WORKSPACE_PANE_ID is not set for this pane, so the note cannot be attributed. note_dependency is unavailable.",
        ));
    };
    let (from, to, evidence) = match (trimmed(args, "from"), trimmed(args, "to"), trimmed(args, "evidence")) {
        (Ok(f), Ok(t), Ok(e)) => (f, t, e),
        (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Answer::Thrown(e),
    };
    if from.is_empty() || to.is_empty() {
        return Answer::Text(error_json("from and to are required, as repo folder names."));
    }
    if from.to_lowercase() == to.to_lowercase() {
        return Answer::Text(error_json("from and to must be two different repos."));
    }
    if evidence.is_empty() {
        return Answer::Text(error_json("evidence is required - the operator reads it to decide whether the dependency is real."));
    }
    let root = ctx.workspace_root_dir();
    let ceiling = settings(root).question_timeout_seconds;
    let requested = match opt_int(args, "timeout_seconds") {
        Ok(r) => r,
        Err(e) => return Answer::Thrown(e),
    };
    let timeout = channels::effective_timeout(requested, ceiling);
    let dir = ctx.pane_dir(pane_id);
    let (request_file, result_file) = (Path::new(&dir).join("dependency_note.json"), Path::new(&dir).join("dependency_note_result.json"));
    let valid = |b: &Map<String, Value>| ["requestId", "from", "to", "evidence"].iter().all(|k| !dart_trim(channels::str_of(b, k)).is_empty());
    if let Some(pending) = channels::pending(&request_file, &result_file, valid, "requestedAtIso", &DEPENDENCY_STATUSES, false) {
        return Answer::Text(json_out(json!({
            "status": "busy",
            "pendingRequestId": pending,
            "summary": format!("This pane already has dependency note \"{pending}\" open with the operator. Wait for it to resolve."),
        })));
    }
    if let Err(e) = super::dart_io::create_dir(Path::new(&dir)) {
        return Answer::Thrown(e);
    }
    let seq = channels::next_seq(&request_file);
    let request = format!("dep-{seq}");
    let note = json!({
        "requestId": request,
        "from": from,
        "to": to,
        "evidence": evidence,
        "timeoutSeconds": timeout,
        "requestedAtIso": dart_local_now(),
    });
    if let Err(e) = channels::write(&request_file, seq, &note) {
        return Answer::Thrown(e);
    }
    let found = channels::wait(&result_file, &request, &DEPENDENCY_STATUSES, false, Duration::from_secs(timeout as u64), || false);
    let (status, added, reversed, detail, resolved) = match &found {
        Some(b) => (
            channels::str_of(b, "status").to_string(),
            b.get("addedToThread") == Some(&Value::Bool(true)),
            b.get("reversed") == Some(&Value::Bool(true)),
            channels::str_of(b, "detail").to_string(),
            channels::str_of(b, "resolvedAtIso").to_string(),
        ),
        None => ("timeout".to_string(), false, false, String::new(), dart_local_now()),
    };
    let mut out = Map::new();
    out.insert("requestId".into(), json!(request));
    out.insert("status".into(), json!(status));
    if added {
        out.insert("addedToThread".into(), json!(true));
    }
    if reversed {
        out.insert("reversed".into(), json!(true));
    }
    if !detail.is_empty() {
        out.insert("detail".into(), json!(detail));
    }
    out.insert("resolvedAtIso".into(), json!(resolved));
    out.insert("summary".into(), json!(dependency_summary(&from, &to, &status, added, reversed, &detail)));
    Answer::Text(json_out(Value::Object(out)))
}

fn dependency_summary(note_from: &str, note_to: &str, status: &str, added: bool, reversed: bool, detail: &str) -> String {
    let (from, to) = if reversed { (note_to, note_from) } else { (note_from, note_to) };
    let link = format!("{from} depends on {to}");
    match status {
        "confirmed" => {
            let turned = if reversed { format!("The operator turned your note round: {link}, not the other way. ") } else { String::new() };
            let added = if !added {
                String::new()
            } else if detail.is_empty() {
                format!(" {to} is now on this thread.")
            } else {
                format!(" {detail}")
            };
            format!(
                "{turned}The operator confirmed that {link}, and the board has mapped it: agents on either repo are now briefed with it.{added} Make a fix that belongs in {to} there, then update {from} to pick it up."
            )
        }
        "rejected" => format!("The operator said {note_to} is not a dependency of {note_from}. Nothing was mapped; do not note it again."),
        "later" => "The operator has not decided yet; nothing is mapped. Carry on, and do not note it again in this task.".into(),
        "timeout" => "Nobody answered in time; nothing is mapped yet. The card stays with the operator. Carry on.".into(),
        "busy" => "This pane already has a dependency note open. Wait for it to resolve.".into(),
        _ => format!("The board could not take it: {detail}. Nothing was mapped."),
    }
}

// ---- add_repo_to_thread

/// Caps on the repos `add_repo_to_thread` offers and the root entries it reads.
const MAX_CANDIDATES: usize = 40;
const MAX_ROOT_ENTRIES: usize = 400;
pub(super) const REPO_STATUSES: [&str; 6] = ["added", "declined", "timeout", "busy", "created", "failed"];

/// The thread store's readable records. A list that cannot be read, or
/// holds a record that would not parse, reads as the list rebuilt from
/// `threads/*/`. A record on a removed harness is kept as read; only its
/// provider would change.
pub(super) fn records(root: &str) -> Vec<Map<String, Value>> {
    if let Ok(records) = crate::threads::read_threads(Path::new(root)) {
        let mut valid = Vec::new();
        let mut damaged = false;
        for record in records {
            let Value::Object(map) = record else { continue };
            // `as List?` on these throws, and the throw is a damaged file.
            if ["folders", "worktrees", "attachments"].iter().any(|k| map.get(*k).is_some_and(|v| !v.is_null() && !v.is_array())) {
                damaged = true;
                break;
            }
            let text = |k: &str| map.get(k).and_then(Value::as_str).filter(|v| !v.is_empty()).is_some();
            if text("id") && text("dir") {
                valid.push(map);
            }
        }
        if !damaged {
            return valid;
        }
    }
    rebuilt_records(root)
}

/// The damaged records recovered: the adopted board's record when the dir has
/// prior state, then one record per `threads/<id>/`, sorted.
fn rebuilt_records(root: &str) -> Vec<Map<String, Value>> {
    let dir = Path::new(root);
    let mut out = Vec::new();
    let panes = fs::read_dir(dir.join("panes")).is_ok_and(|mut e| e.next().is_some());
    if dir.join("history.jsonl").is_file() || dir.join("director-chat-sessions.json").is_file() || panes {
        let mut map = Map::new();
        map.insert("id".into(), json!("director"));
        map.insert("dir".into(), json!("."));
        map.insert("origin".into(), json!("adopted-board"));
        out.push(map);
    }
    let mut ids: Vec<String> = fs::read_dir(dir.join("threads"))
        .map(|entries| {
            entries
                .flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|id| !id.is_empty())
                .collect()
        })
        .unwrap_or_default();
    ids.sort();
    for id in ids {
        let mut map = Map::new();
        map.insert("id".into(), json!(id));
        map.insert("dir".into(), json!(id));
        out.push(map);
    }
    out
}

/// None when the pane is on no thread.
pub(super) fn own_thread_record(ctx: &Ctx) -> Option<Map<String, Value>> {
    let root = ctx.workspace_root_dir();
    let own = ctx.workspace_dir();
    let valid = records(root);
    let adopted = normalize_folder_path(&own) == normalize_folder_path(root);
    let leaf = normalize_folder_path(&own).rsplit('/').next().unwrap_or_default().to_string();
    valid.into_iter().find(|r| {
        if adopted {
            r.get("origin").and_then(Value::as_str) == Some("adopted-board")
        } else {
            r.get("id").and_then(Value::as_str).is_some_and(|id| id.to_lowercase() == leaf)
        }
    })
}

/// The pane's own thread record's folders.
fn own_thread_folders(ctx: &Ctx) -> Option<Vec<String>> {
    own_thread_record(ctx)
        .map(|r| r.get("folders").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect())
}

#[derive(Clone)]
struct Candidate {
    path: String,
    linked: bool,
}

impl Candidate {
    fn name(&self) -> String {
        repo_leaf_name(&self.path)
    }
}

fn candidates(linked_folders: &[String], thread_folders: &[String], root_repos: &[String]) -> Vec<Candidate> {
    let on_thread: std::collections::HashSet<String> = thread_folders.iter().map(|f| normalize_folder_path(f)).collect();
    let linked: std::collections::HashSet<String> = linked_folders.iter().map(|f| normalize_folder_path(f)).collect();
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for f in linked_folders {
        let key = normalize_folder_path(f);
        if on_thread.contains(&key) || !seen.insert(key) {
            continue;
        }
        out.push(Candidate { path: f.clone(), linked: true });
    }
    for f in root_repos {
        let key = normalize_folder_path(f);
        if on_thread.contains(&key) || linked.contains(&key) || !seen.insert(key) {
            continue;
        }
        out.push(Candidate { path: f.clone(), linked: false });
    }
    out
}

/// The git repos directly in [root], hidden ones skipped.
fn discover_root_repos(root: &str) -> Vec<String> {
    let Ok(entries) = fs::read_dir(root) else { return Vec::new() };
    let mut dirs: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .map(|e| format!("{}{}{}", root.trim_end_matches(std::path::MAIN_SEPARATOR), std::path::MAIN_SEPARATOR, e.file_name().to_string_lossy()))
        .collect();
    dirs.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut found = Vec::new();
    for (looked, dir) in dirs.into_iter().enumerate() {
        if looked + 1 > MAX_ROOT_ENTRIES {
            break;
        }
        if repo_leaf_name(&dir).starts_with('.') {
            continue;
        }
        if Path::new(&format!("{dir}{}.git", std::path::MAIN_SEPARATOR)).is_dir() {
            found.push(dir);
        }
    }
    found
}

fn squash(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit()).collect()
}

fn match_candidate(query: &str, candidates: &[Candidate]) -> Option<Candidate> {
    let q = dart_trim(query);
    if q.is_empty() || candidates.is_empty() {
        return None;
    }
    let ordered: Vec<&Candidate> = candidates.iter().filter(|c| c.linked).chain(candidates.iter().filter(|c| !c.linked)).collect();
    let q_path = normalize_folder_path(q);
    if let Some(c) = ordered.iter().find(|c| normalize_folder_path(&c.path) == q_path) {
        return Some((*c).clone());
    }
    let by_leaf = |leaf: &str| -> Option<Candidate> {
        let lower = leaf.to_lowercase();
        if let Some(c) = ordered.iter().find(|c| c.name().to_lowercase() == lower) {
            return Some((*c).clone());
        }
        let squashed = squash(leaf);
        if squashed.is_empty() {
            return None;
        }
        ordered.iter().find(|c| squash(&c.name()) == squashed).map(|c| (*c).clone())
    };
    if let Some(c) = by_leaf(q) {
        return Some(c);
    }
    let tail = repo_leaf_name(q);
    if tail != q {
        if let Some(c) = by_leaf(&tail) {
            return Some(c);
        }
    }
    let needle = squash(&tail);
    if dart_len(&needle) < 2 {
        return None;
    }
    let containing: Vec<&Candidate> = ordered
        .iter()
        .copied()
        .filter(|c| {
            let name = squash(&c.name());
            (name.contains(&needle) || needle.contains(&name)) && !name.is_empty()
        })
        .collect();
    let linked_hits: Vec<&Candidate> = containing.iter().copied().filter(|c| c.linked).collect();
    if linked_hits.len() == 1 {
        return Some(linked_hits[0].clone());
    }
    if linked_hits.is_empty() && containing.len() == 1 {
        return Some(containing[0].clone());
    }
    None
}

/// The folder of [thread_folders] that [query] names: by path, or by its
/// name or last path part, in any case and spelling (`Command-Slate` is
/// `commandslate`), as `match_candidate` matches a candidate before guessing.
fn on_thread_match(query: &str, thread_folders: &[String]) -> Option<String> {
    let q = dart_trim(query);
    if q.is_empty() {
        return None;
    }
    let q_path = normalize_folder_path(q);
    if let Some(f) = thread_folders.iter().find(|f| normalize_folder_path(f) == q_path) {
        return Some(f.clone());
    }
    let names = |leaf: &str| (leaf.to_lowercase(), squash(leaf));
    let mut wanted = vec![names(q)];
    let tail = repo_leaf_name(q);
    if tail != q {
        wanted.push(names(&tail));
    }
    thread_folders
        .iter()
        .find(|f| {
            let (lower, squashed) = names(&repo_leaf_name(f));
            wanted.iter().any(|(l, s)| *l == lower || (!s.is_empty() && *s == squashed))
        })
        .cloned()
}

/// The folder [query] names when it is a path (`~/…` and one relative to
/// the pane's folder included) that lands outside [workspace_root]: the
/// absolute path, as spelt on disk when it is there. None for a name, and
/// for a path in the workspace folder, which is matched as a name is. The
/// engine judges the folder itself (`worktrees::picked_folder`).
fn outside_path(ctx: &Ctx, query: &str, workspace_root: &str) -> Option<String> {
    let home = || crate::worktrees::home_dir().unwrap_or_default();
    let path = if query == "~" {
        home()
    } else if let Some(rest) = query.strip_prefix("~/").or_else(|| query.strip_prefix("~\\")) {
        Path::new(&home()).join(rest).to_string_lossy().into_owned()
    } else if query.contains('/') || query.contains('\\') {
        ctx.resolve(query)
    } else {
        return None;
    };
    let real = |p: &str| fs::canonicalize(p).map_or_else(|_| p.to_string(), |r| crate::worktrees::without_verbatim_prefix(&r.to_string_lossy()));
    let (path, root) = (real(&path), real(workspace_root));
    let key = |s: &str| normalize_folder_path(s).trim_end_matches('/').to_string();
    let (p, r) = (key(&path), key(&root));
    let inside = !r.is_empty() && (p == r || p.starts_with(&format!("{r}/")));
    (!inside && Path::new(&path).is_absolute()).then_some(path)
}

fn add_repo_to_thread(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Answer::Text(error_json(
            "WORKSPACE_PANE_ID is not set for this pane, so the request cannot be attributed. add_repo_to_thread is unavailable.",
        ));
    };
    let query = match trimmed(args, "repo") {
        Ok(q) => q,
        Err(e) => return Answer::Thrown(e),
    };
    if query.is_empty() {
        return Answer::Text(error_json("repo is required."));
    }
    let reason = match trimmed(args, "reason") {
        Ok(r) => r,
        Err(e) => return Answer::Thrown(e),
    };
    if reason.is_empty() {
        return Answer::Text(error_json("reason is required - the operator reads it to decide whether this is the right repo."));
    }
    let Some(thread_folders) = own_thread_folders(ctx) else {
        return Answer::Text(error_json("This pane is not on a thread, so there is no thread to add a repo to."));
    };
    // A repo already on the thread is never offered again, nor a look-alike
    // in its place: the candidates leave it out, so the fuzzy match below
    // would otherwise propose the nearest other name (command-slate-website
    // for commandslate).
    if let Some(folder) = on_thread_match(&query, &thread_folders) {
        let checkout = own_thread_record(ctx)
            .and_then(|r| {
                r.get("worktrees").and_then(Value::as_array).into_iter().flatten().find_map(|w| {
                    let same = w.get("folder").and_then(Value::as_str).is_some_and(|f| normalize_folder_path(f) == normalize_folder_path(&folder));
                    let path = w.get("path").and_then(Value::as_str).filter(|_| same)?;
                    let branch = w.get("branch").and_then(Value::as_str).unwrap_or_default();
                    Some(if branch.is_empty() { path.to_string() } else { format!("{path} on branch {branch}") })
                })
            })
            .unwrap_or_else(|| folder.clone());
        return Answer::Text(json_out(json!({
            "status": "already_on_thread",
            "query": query,
            "repo": folder,
            "checkout": checkout,
            "onThread": thread_folders.iter().map(|f| repo_leaf_name(f)).collect::<Vec<_>>(),
            "summary": format!("{} is already on this thread; its checkout is {checkout}. Work there; nothing was raised.", repo_leaf_name(&folder)),
        })));
    }
    let workspace_root = ctx.workspace_root();
    let mut found = candidates(&ctx.folders(), &thread_folders, &discover_root_repos(&workspace_root));
    found.truncate(MAX_CANDIDATES);
    let chosen = match_candidate(&query, &found);
    // A path that lands outside the workspace folder goes on as the folder
    // it names, from anywhere on this computer (anyf1); a name is matched
    // against the workspace's repos as ever.
    let elsewhere = chosen.is_none().then(|| outside_path(ctx, &query, &workspace_root)).flatten();
    let anywhere = elsewhere.is_some();
    let chosen = chosen.or_else(|| elsewhere.map(|path| Candidate { path, linked: false }));
    let Some(chosen) = chosen else {
        let already = thread_folders.iter().any(|f| {
            normalize_folder_path(f) == normalize_folder_path(&query) || repo_leaf_name(f).to_lowercase() == repo_leaf_name(&query).to_lowercase()
        });
        let summary = if already {
            format!("\"{query}\" is already on this thread. Check your briefing for its checkout; nothing was raised.")
        } else if found.is_empty() {
            format!("No repo matched \"{query}\", and there are no other workspace repos this thread could have. Nothing was raised. Carry on within your scope and write down the change you needed.")
        } else {
            format!("No repo matched \"{query}\" well enough to propose, so nothing was raised. Call again with one of the candidates by name.")
        };
        let on_thread: Vec<String> = thread_folders.iter().map(|f| repo_leaf_name(f)).collect();
        let listed: Vec<Value> = found.iter().map(|c| json!({"name": c.name(), "path": c.path, "linked": c.linked})).collect();
        return Answer::Text(json_out(json!({
            "status": if already { "already_on_thread" } else { "no_match" },
            "query": query,
            "onThread": on_thread,
            "candidates": listed,
            "summary": summary,
        })));
    };
    let root = ctx.workspace_root_dir();
    let ceiling = settings(root).question_timeout_seconds;
    let requested = match opt_int(args, "timeout_seconds") {
        Ok(r) => r,
        Err(e) => return Answer::Thrown(e),
    };
    let timeout = channels::effective_timeout(requested, ceiling);
    let dir = ctx.pane_dir(pane_id);
    let (request_file, result_file) = (Path::new(&dir).join("repo_request.json"), Path::new(&dir).join("repo_request_result.json"));
    let valid =
        |b: &Map<String, Value>| ["requestId", "repo"].iter().all(|k| b.get(*k).and_then(Value::as_str).is_some_and(|v| !dart_trim(v).is_empty()));
    if let Some(pending) = channels::pending(&request_file, &result_file, valid, "requestedAtIso", &REPO_STATUSES, true) {
        return Answer::Text(json_out(json!({
            "status": "busy",
            "pendingRequestId": pending,
            "summary": format!("This pane already has repo request \"{pending}\" open with the operator. Wait for it to resolve."),
        })));
    }
    if let Err(e) = super::dart_io::create_dir(Path::new(&dir)) {
        return Answer::Thrown(e);
    }
    let seq = channels::next_seq(&request_file);
    let request = format!("arq-{seq}");
    let mut raised = json!({
        "requestId": request,
        "repo": chosen.path,
        "linked": chosen.linked,
        "query": query,
        "reason": reason,
        "candidates": found.iter().map(|c| json!({"path": c.path, "linked": c.linked})).collect::<Vec<_>>(),
        "timeoutSeconds": timeout,
        "requestedAtIso": dart_local_now(),
    });
    if anywhere {
        // Only the folder named goes on: no workspace repo is offered in its place.
        raised["anywhere"] = json!(true);
        raised["candidates"] = json!([]);
    }
    if let Err(e) = channels::write(&request_file, seq, &raised) {
        return Answer::Thrown(e);
    }
    crate::mod_events::needs_you(Path::new(&dir), "repoRequest", &format!("Add {} to this thread? {reason}", repo_leaf_name(&chosen.path)));
    let result = channels::wait(&result_file, &request, &REPO_STATUSES, true, Duration::from_secs(timeout as u64), || false);
    let mut out = repo_result_json(&request, result.as_ref());
    let summary = repo_request_summary(&out);
    out.insert("proposed".into(), json!(chosen.path));
    out.insert("timeoutSeconds".into(), json!(timeout));
    out.insert("summary".into(), json!(summary));
    Answer::Text(json_out(Value::Object(out)))
}

/// The repo request result read (or the timeout's).
pub(super) fn repo_result_json(request: &str, found: Option<&Map<String, Value>>) -> Map<String, Value> {
    let Some(b) = found else {
        let mut out = Map::new();
        out.insert("requestId".into(), json!(request));
        out.insert("status".into(), json!("timeout"));
        out.insert("repo".into(), json!(""));
        out.insert("next".into(), json!("none"));
        out.insert("resolvedAtIso".into(), json!(dart_local_now()));
        return out;
    };
    let s = |k: &str| channels::str_of(b, k);
    let next = match s("next") {
        n @ ("relaunch" | "none") => n,
        _ => "none",
    };
    let mut out = Map::new();
    out.insert("requestId".into(), json!(dart_trim(s("requestId"))));
    out.insert("status".into(), json!(s("status")));
    out.insert("repo".into(), json!(s("repo")));
    if b.get("newlyLinked") == Some(&Value::Bool(true)) {
        out.insert("newlyLinked".into(), json!(true));
    }
    if !s("branch").is_empty() {
        out.insert("branch".into(), json!(s("branch")));
    }
    if !s("worktreePath").is_empty() {
        out.insert("worktreePath".into(), json!(s("worktreePath")));
    }
    out.insert("next".into(), json!(next));
    if b.get("autoApproved") == Some(&Value::Bool(true)) {
        out.insert("autoApproved".into(), json!(true));
    }
    if b.get("initialised") == Some(&Value::Bool(true)) {
        out.insert("initialised".into(), json!(true));
    }
    if !s("detail").is_empty() {
        out.insert("detail".into(), json!(s("detail")));
    }
    out.insert("resolvedAtIso".into(), json!(s("resolvedAtIso")));
    out
}

pub(super) fn repo_request_summary(r: &Map<String, Value>) -> String {
    let s = |k: &str| r.get(k).and_then(Value::as_str).unwrap_or("");
    let repo = s("repo");
    let name = if repo.is_empty() { "The repo".to_string() } else { repo_leaf_name(repo) };
    let detail = r.get("detail").and_then(Value::as_str);
    match s("status") {
        "added" => {
            let (path, branch) = (s("worktreePath"), s("branch"));
            let place = if path.is_empty() {
                String::new()
            } else {
                format!(" Its checkout is at {path}{}.", if branch.is_empty() { String::new() } else { format!(" on {branch}") })
            };
            let how = if r.get("autoApproved") == Some(&Value::Bool(true)) {
                " It was added without asking, because the operator allowed linked repos on this thread."
            } else {
                ""
            };
            let next = match s("next") {
                "relaunch" => " END YOUR TURN NOW. The board relaunches you into this same session with the new folder in scope and tells you to continue. Do not edit it before then - you cannot yet.",
                _ => "",
            };
            let mut note = detail.map_or(String::new(), |d| format!(" {d}"));
            if r.get("initialised") == Some(&Value::Bool(true)) {
                note = format!(
                    " It was not a git repo, so CommandSlate INITIALISED one there (git init in {repo}): it has no commits yet, so work in that folder itself; its first commit is part of the work.{note}"
                );
            }
            format!("{name} is now on this thread.{place}{note}{how}{next}")
        }
        "declined" => format!("The operator said no, so {name} was not added and your scope is unchanged. Carry on within your scope, write down the change you needed in {name}, and do not try to make it."),
        "timeout" => "Nobody answered in time, so nothing was added. Carry on within your scope and note the change you needed in your report.".into(),
        "busy" => "This pane already has a repo request open. Wait for it to resolve.".into(),
        "created" => dart_trim(&format!(
            "{name} was made at {repo} and linked to the workspace, but it is NOT on this thread, so you cannot write there. {}",
            detail.unwrap_or("")
        ))
        .to_string(),
        _ => format!(
            "{} {name} could not be added: {}. Nothing was forced and your scope is unchanged. Report this rather than retrying.",
            if r.get("autoApproved") == Some(&Value::Bool(true)) { "REFUSED:" } else { "The operator said yes but" },
            detail.unwrap_or("no detail")
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn only_a_path_that_lands_outside_the_workspace_takes_the_folder_route() {
        let base = fs::canonicalize(std::env::temp_dir()).unwrap().join(format!("cs-outside-path-{}", std::process::id()));
        let (root, away) = (base.join("code"), base.join("away"));
        fs::create_dir_all(root.join("api")).unwrap();
        fs::create_dir_all(&away).unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let ctx = Ctx::new(HashMap::new(), s(&root.join("api")));
        let outside = |q: &str| outside_path(&ctx, q, &s(&root));
        // A name is matched against the workspace repos, as ever.
        assert_eq!(outside("command-slate-api"), None);
        // In the workspace folder: matched as a name is, never the folder route.
        assert_eq!(outside(&s(&root.join("api"))), None);
        assert_eq!(outside(&s(&root)), None);
        assert_eq!(outside("../other"), None, "relative to the pane's folder, still in the workspace");
        // Outside it: the folder itself, absolute and as spelt on disk.
        assert_eq!(outside(&s(&away)), Some(s(&away)));
        assert_eq!(outside("../../away"), Some(s(&away)));
        let _ = fs::remove_dir_all(&base);
    }
}
