// `create_project`: asks the workspace to make a new project in its root
// (never in a worktree), link it, and by default put it on this thread. It
// rides `add_repo_to_thread`'s channel (`repo_request.json`) with
// `newProject` set; the engine names the folder by its new-project rule and
// puts it to the operator (`repo_requests.rs`).

use std::path::Path;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::channels;
use super::context::{normalize_folder_path, repo_leaf_name, Ctx};
use super::tools::{self, cast_error, dart_trim, error_json, json_out, Answer};

/// `args[key] as String?`, or the error its cast throws.
fn str_cast<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(other) => Err(cast_error(other, "String?")),
    }
}

/// `(args[key] as num?)?.toInt()`, or the error its cast throws.
fn int_cast(args: &Map<String, Value>, key: &str) -> Result<Option<i64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64))),
        Some(other) => Err(cast_error(other, "num?")),
    }
}

/// The record this pane's thread is, or None: the adopted board's record
/// for the workspace root, else the one whose id is the folder's name.
fn own_thread_record(ctx: &Ctx) -> Option<Map<String, Value>> {
    let root = ctx.workspace_root_dir();
    let own = normalize_folder_path(&ctx.workspace_dir());
    let records: Vec<Map<String, Value>> = crate::threads::read_threads(Path::new(root))
        .unwrap_or_default()
        .into_iter()
        .filter_map(|r| match r {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .filter(|m| ["id", "dir"].iter().all(|k| m.get(*k).and_then(Value::as_str).is_some_and(|v| !v.is_empty())))
        .collect();
    if own == normalize_folder_path(root) {
        return records.into_iter().find(|r| r.get("origin").and_then(Value::as_str) == Some("adopted-board"));
    }
    let leaf = own.rsplit('/').next().unwrap_or_default().to_string();
    records.into_iter().find(|r| r.get("id").and_then(Value::as_str).is_some_and(|id| id.to_lowercase() == leaf))
}

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 1] = ["create_project"];

/// Tool [name]'s listing for this pane.
pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    (name == "create_project").then(|| {
        json!({
            "name": "create_project",
            "description": tool_text!("create_project"),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "The project's folder name: lowercase letters, digits and single dashes, e.g. \"billing-api\". Anything else is turned into that form.",
                    },
                    "why": {
                        "type": "string",
                        "description": "One or two sentences on what the project is for. Shown to the operator on the card.",
                    },
                    "mod": {
                        "type": "boolean",
                        "description": "The project is a CommandSlate mod (an installed plugin). It is made in the Mod Space, the one space every mod is built in, instead of this space's root, and linked here too so this thread can build it.",
                    },
                    "add_to_thread": {
                        "type": "boolean",
                        "description": "Put it on this thread too, so you can work in it (default true).",
                    },
                    "timeout_seconds": {
                        "type": "integer",
                        "description": "Optional shorter wait; clamped to the board's question_timeout_seconds ceiling (default 600).",
                    },
                },
                "required": ["name", "why"],
            },
        })
    })
}

fn summary(result: &Map<String, Value>, name: &str) -> String {
    let detail = result.get("detail").and_then(Value::as_str).unwrap_or("no detail");
    match result.get("status").and_then(Value::as_str).unwrap_or_default() {
        "declined" => format!("The operator said no, so no project \"{name}\" was made. Do not make the folder yourself; carry on within your scope."),
        "timeout" => "Nobody answered in time, so no project was made. Do not make the folder yourself; note the project you needed in your report.".into(),
        "failed" => format!(
            "The operator said yes but \"{name}\" could not be made: {detail}. Nothing was forced. Report this rather than retrying or making the folder by hand."
        ),
        _ => tools::repo_request_summary(result),
    }
}

fn create_project(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, String> {
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Ok(error_json("WORKSPACE_PANE_ID is not set for this pane, so the request cannot be attributed. create_project is unavailable."));
    };
    let asked = str_cast(args, "name")?.map(dart_trim).unwrap_or_default().to_string();
    // The dialog's rule: lowercase letters, digits and single dashes.
    let name = crate::worktrees::slugify_title(&asked);
    if name.is_empty() {
        return Ok(error_json("name is required: lowercase letters, digits and dashes, e.g. \"billing-api\"."));
    }
    let why = str_cast(args, "why")?.map(dart_trim).unwrap_or_default().to_string();
    if why.is_empty() {
        return Ok(error_json("why is required - the operator reads it to decide whether to make it."));
    }
    let Some(record) = own_thread_record(ctx) else {
        return Ok(error_json("This pane is not on a thread, so there is no operator card to raise."));
    };
    let folders = ctx.folders();
    if let Some(already) = folders.iter().find(|f| repo_leaf_name(f).to_lowercase() == name) {
        let on_thread = record
            .get("folders")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .any(|f| normalize_folder_path(f) == normalize_folder_path(already));
        let summary = if on_thread {
            format!("\"{name}\" is already a project on this thread. Check your briefing for its checkout; nothing was raised.")
        } else {
            format!("\"{name}\" is already a project in this workspace. Ask for it with add_repo_to_thread instead; nothing was raised.")
        };
        return Ok(json_out(json!({
            "status": if on_thread { "already_on_thread" } else { "already_linked" },
            "repo": already,
            "summary": summary,
        })));
    }
    let settings = tools::settings_map(ctx.workspace_root_dir());
    let ceiling = settings.get("question_timeout_seconds").and_then(Value::as_f64).filter(|v| *v >= 1.0).map_or(600, |v| v as i64);
    let timeout = channels::effective_timeout(int_cast(args, "timeout_seconds")?, ceiling);
    let dir = ctx.pane_dir(pane_id);
    let (request_file, result_file) = (Path::new(&dir).join("repo_request.json"), Path::new(&dir).join("repo_request_result.json"));
    let valid =
        |b: &Map<String, Value>| ["requestId", "repo"].iter().all(|k| b.get(*k).and_then(Value::as_str).is_some_and(|v| !dart_trim(v).is_empty()));
    if let Some(pending) = channels::pending(&request_file, &result_file, valid, "requestedAtIso", &tools::REPO_STATUSES, true) {
        return Ok(json_out(json!({
            "status": "busy",
            "pendingRequestId": pending,
            "summary": format!("This pane already has request \"{pending}\" open with the operator. Wait for it to resolve."),
        })));
    }
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let seq = channels::next_seq(&request_file);
    let request = format!("arq-{seq}");
    let mut raised = json!({
        "requestId": request,
        "repo": name,
        "linked": false,
        "query": asked,
        "reason": why,
        "candidates": [],
        "timeoutSeconds": timeout,
        "requestedAtIso": crate::threads::dart_local_now(),
        "newProject": true,
    });
    if args.get("add_to_thread") == Some(&Value::Bool(false)) {
        raised["addToThread"] = json!(false);
    }
    if args.get("mod") == Some(&Value::Bool(true)) {
        raised["mod"] = json!(true);
    }
    channels::write(&request_file, seq, &raised).map_err(|e| e.to_string())?;
    crate::mod_events::needs_you(Path::new(&dir), "repoRequest", &format!("Create the project {name}? {why}"));
    let result = channels::wait(&result_file, &request, &tools::REPO_STATUSES, true, Duration::from_secs(timeout as u64), || false);
    let mut out = tools::repo_result_json(&request, result.as_ref());
    let summary = summary(&out, &name);
    out.insert("name".into(), json!(name));
    out.insert("timeoutSeconds".into(), json!(timeout));
    out.insert("summary".into(), json!(summary));
    Ok(json_out(Value::Object(out)))
}

/// Answers tool [name].
pub fn call(ctx: &Ctx, _name: &str, args: &Map<String, Value>) -> Answer {
    match create_project(ctx, args) {
        Ok(text) => Answer::Text(text),
        Err(why) => Answer::Thrown(why),
    }
}
