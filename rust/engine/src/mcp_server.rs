// `cs-engine mcp`: CommandSlateMCP, CommandSlate's tool server for the
// agents. It registers as `commandslate-mcp` (the name that
// namespaces every chat's tools, so not renameable without a migration).
//
//   cs-engine mcp                         MCP over stdio for the one pane whose
//                                         environment it is started with
//   cs-engine mcp --serve-http --data-root <dir> --version <v>
//                                         the shared host every registered
//                                         pane reaches over loopback HTTP
//   cs-engine mcp --ask-hook | --tool-hook | --turn-hook start|stop
//                 | --server-hook | --branch-hook ...
//                                         Claude Code hooks (`hooks.rs`)
//   cs-engine mcp cli <command> ...       `slatectl`, as `cs-engine cli`
//
// Each request is answered as the pane it comes from ([context::Ctx]); the
// tools are `tools.rs` and the group modules beside it.

mod backdrops;
mod blender;
mod browser;
mod builder;
pub mod channels;
pub(crate) mod chat_files;
pub mod context;
mod dart_io;
pub mod dart_json;
mod deploy;
mod feedback;
mod fleet;
pub mod hooks;
pub mod http;
mod installed_plugins;
mod media;
mod memory;
mod plugin_guard;
mod plugin_schema;
pub mod plugin_tools;
mod plugins;
mod project;
pub mod prompts;
mod pull_requests;
mod requests;
mod review;
mod runs;
#[cfg(test)]
mod showcase_fixtures;
pub(crate) mod themes;
pub(crate) mod toml_lite;
pub mod tools;
mod worktrees;

use std::io::{BufRead, Write};
use std::sync::{Arc, Mutex};

use serde_json::{json, Map, Value};

use crate::protocol::dart_json;
use context::Ctx;

/// The MCP protocol versions served, newest first.
const PROTOCOL_VERSIONS: [&str; 4] = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

/// The server's name, as `serverInfo` gives it.
pub const SERVER_NAME: &str = "commandslate-mcp";

/// Left in the agent's pane by `name_branch`; the engine takes it and
/// announces the thread, whose rows then read the new branch.
pub const BRANCH_NAMED_FLAG: &str = "branch-named.flag";

/// Left by `name_thread` so the engine refreshes the thread title.
pub const THREAD_NAMED_FLAG: &str = "thread-named.flag";

/// The value of [flag] in [args].
pub fn arg_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let at = args.iter().position(|a| a == flag)?;
    args.get(at + 1).map(String::as_str)
}

/// `cs-engine mcp [args]`.
pub fn main(args: &[String]) -> i32 {
    // An older engine started this with `-- <CommandSlateMCP launch>`; that
    // launch is not needed any more.
    let args = match args.iter().position(|a| a == "--") {
        Some(at) => &args[..at],
        None => args,
    };
    if args.first().map(String::as_str) == Some("cli") {
        return crate::slatectl::run(&args[1..]);
    }
    for mode in hooks::MODES {
        if args.iter().any(|a| a == mode) {
            return hooks::run(mode, args);
        }
    }
    if args.iter().any(|a| a == "--serve-http") {
        return http::serve(args);
    }
    serve_stdio()
}

/// One JSON-RPC message answered as [ctx]'s pane: the reply, or None for a
/// notification. A tool call may wait (an operator question), so callers
/// that serve more than one request run each on a thread of its own.
pub fn handle(ctx: &Ctx, message: &Map<String, Value>) -> Option<Value> {
    let id = message.get("id").filter(|id| !id.is_null())?.clone();
    let method = message.get("method").and_then(Value::as_str);
    let params = message.get("params").and_then(Value::as_object);
    let result = match method {
        Some("initialize") => {
            let asked = params.and_then(|p| p.get("protocolVersion")).and_then(Value::as_str);
            let version = asked.filter(|v| PROTOCOL_VERSIONS.contains(v)).unwrap_or(PROTOCOL_VERSIONS[0]);
            Ok(json!({
                "protocolVersion": version,
                "capabilities": {"tools": {}, "prompts": {}},
                "serverInfo": {"name": SERVER_NAME, "version": "0.1.0"},
            }))
        }
        Some("ping") => Ok(json!({})),
        Some("tools/list") => Ok(json!({"tools": tools::list(ctx)})),
        Some("tools/call") => {
            let name = params.and_then(|p| p.get("name")).and_then(Value::as_str);
            let empty = Map::new();
            let args = params.and_then(|p| p.get("arguments")).and_then(Value::as_object).unwrap_or(&empty);
            tools::dispatch(ctx, name, args).into_reply()
        }
        Some("prompts/list") => Ok(prompts::list(ctx)),
        Some("prompts/get") => prompts::get(ctx, params),
        other => {
            let shown = other.map_or("null".to_string(), String::from);
            Err(json!({"code": -32601, "message": format!("Method not found: {shown}")}))
        }
    };
    Some(match result {
        Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
        Err(error) => json!({"jsonrpc": "2.0", "id": id, "error": error}),
    })
}

/// The stdio transport: one message per line in, one reply per line out,
/// each request on a thread of its own so a waiting call holds up nothing.
fn serve_stdio() -> i32 {
    let ctx = Arc::new(Ctx::from_process());
    let out = Arc::new(Mutex::new(std::io::stdout()));
    let mut running = Vec::new();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(Value::Object(message)) = serde_json::from_str::<Value>(line.trim()) else { continue };
        if message.get("id").is_none_or(Value::is_null) {
            continue;
        }
        let (ctx, out) = (ctx.clone(), out.clone());
        running.push(std::thread::spawn(move || {
            if let Some(reply) = handle(&ctx, &message) {
                let mut out = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = writeln!(out, "{}", dart_json(&reply));
                let _ = out.flush();
            }
        }));
        running.retain(|t| !t.is_finished());
    }
    // stdin closed: what is still being answered is still written.
    for call in running {
        let _ = call.join();
    }
    0
}
