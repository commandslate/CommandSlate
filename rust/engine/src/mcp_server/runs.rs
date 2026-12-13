// The run tools (runlife1): `list_runs` and `stop_run`, the servers and
// commands `slatectl run` started in the pane's thread. Each goes through the
// pane's `slatectl` channel as `run list` and `run stop`, marked
// `ownThread`, so the engine answers with the same code the CLI uses and
// keeps the agent to its own thread's runs.

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{error_json, json_out, opt_str, Answer};
use crate::slatectl_catalog::PANE_DIR_ENV;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 2] = ["list_runs", "stop_run"];

/// How long a call waits for the engine; a stop waits for the process to go.
const LIST_TIMEOUT_MS: i64 = 20_000;
const STOP_TIMEOUT_MS: i64 = 30_000;

pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "list_runs" => (tool_text!("list_runs"), json!({"type": "object", "properties": {}})),
        "stop_run" => (
            tool_text!("stop_run"),
            json!({
                "type": "object",
                "properties": {
                    "session": {"type": "string", "description": "The run: its name (\"web\"), name:action (\"web:dev\") or session id, as list_runs shows it."},
                },
                "required": ["session"],
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    match name {
        "list_runs" => ask(ctx, "run.list", Map::new(), LIST_TIMEOUT_MS),
        "stop_run" => {
            let session = match opt_str(args, "session") {
                Ok(Some(s)) if !s.trim().is_empty() => s.trim().to_string(),
                Ok(_) => return Answer::Failed(error_json("Name the run to stop: list_runs shows this thread's runs.")),
                Err(e) => return Answer::Thrown(e),
            };
            let mut asked = Map::new();
            asked.insert("session".into(), json!(session));
            ask(ctx, "run.stop", asked, STOP_TIMEOUT_MS)
        }
        _ => Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    }
}

/// The pane's `slatectl` channel: the one its chat was given, else its
/// pane directory.
fn pane_dir(ctx: &Ctx) -> Option<String> {
    let given = ctx.env(PANE_DIR_ENV).map(str::trim).filter(|d| !d.is_empty()).map(String::from);
    given.or_else(|| ctx.pane_id().map(|id| ctx.pane_dir(id)))
}

/// [command] through the channel, kept to the pane's own thread.
fn ask(ctx: &Ctx, command: &str, mut args: Map<String, Value>, timeout_ms: i64) -> Answer {
    let Some(dir) = pane_dir(ctx) else {
        return Answer::Failed(error_json("This pane has no CommandSlate thread, so it has no runs to list or stop."));
    };
    args.insert("ownThread".into(), json!(true));
    let (status, text, data) = crate::slatectl::ask(&ctx.data_root(), &dir, command, args, ctx.cwd(), timeout_ms);
    let body = json!({"status": status, "summary": text, "data": Value::Object(data)});
    if status == "ok" {
        Answer::Text(json_out(body))
    } else {
        Answer::Failed(json_out(body))
    }
}
