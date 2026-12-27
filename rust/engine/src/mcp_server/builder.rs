// A teammate's thread tools, whatever its role: `watch_threads` reads the
// threads it started (a coordinator with its sub-threads), `message_thread`
// writes to one of them, `start_thread` starts one when its threads start
// straight away, and `open_pull_request` asks the operator to push one's
// branch and open its request. Each goes through the teammate's own `slatectl`
// channel as `builder.threads`, `builder.message`, `builder.start` or
// `builder.request`, and the engine
// answers only about its own threads (`server/teammate_cli.rs`). An outside
// agent's chat with it has none of them.

use std::path::Path;

use serde_json::{json, Map, Value};

use super::chat_files::TEAMMATE_WORKSPACE_ENV;
use super::context::{Ctx, TEAMMATE_ENV, TEAMMATE_ROLE};
use super::tools::{error_json, json_out, opt_str, Answer};
use crate::slatectl_catalog::PANE_DIR_ENV;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 5] = ["watch_threads", "message_thread", "start_thread", "open_pull_request", "message_teammate"];

/// What a thread started with `mod` is told ahead of its brief: build the mod in its repo and install it.
const MOD_BRIEF: &str = include_str!("../../../../prompts/teammates/mod_thread.md");

/// How long a read, and a send, waits for the engine.
const TIMEOUT_MS: i64 = 30_000;

/// A start waits longer: the thread's record is made before it answers.
const START_TIMEOUT_MS: i64 = 90_000;

/// Whether this relay answers for a teammate's own chat, any role.
pub fn listed(ctx: &Ctx) -> bool {
    if ctx.role() != TEAMMATE_ROLE {
        return false;
    }
    let (Some(id), Some(ws)) = (env(ctx, TEAMMATE_ENV), env(ctx, TEAMMATE_WORKSPACE_ENV)) else {
        return false;
    };
    if crate::team::scope_of(&id).1.is_some() {
        return false;
    }
    crate::team::read_team(Path::new(&ws)).ok().is_some_and(|team| team.iter().any(|t| t.id == id))
}

fn env(ctx: &Ctx, name: &str) -> Option<String> {
    ctx.env(name).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    if !listed(ctx) {
        return None;
    }
    let (description, schema) = match name {
        "watch_threads" => (
            tool_text!("watch_threads"),
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "Optional: one thread to read in full (a thread you started, or one of an orchestrator's sub-threads), by id. Leave it out for all of yours."},
                },
            }),
        ),
        "message_thread" => (
            tool_text!("message_thread"),
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "The thread you started, by id, as watch_threads lists it."},
                    "message": {"type": "string", "description": "What to tell it: an answer, a correction, a change of plan, or something to pass on to its sub-threads."},
                },
                "required": ["id", "message"],
            }),
        ),
        "start_thread" => (
            tool_text!("start_thread"),
            json!({
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "A short name for the work."},
                    "brief": {"type": "string", "description": "What the thread's agent should do: the goal, what was agreed, the files that matter, and how to tell it is done. It is the thread's first message."},
                    "repo": {"type": "string", "description": "The repo it works in, by its folder name. Leave it out for a chat-only thread. With mod, the mod's folder name in the Mod Space (the title's when left out)."},
                    "branch": {"type": "string", "description": "Optional: the branch to cut, e.g. feature/short-slug."},
                    "coordinator": {"type": "boolean", "description": "Optional: it plans the work and runs sub-threads for the parts. Only for work too large for one agent."},
                    "models": {"type": "array", "items": {"type": "string"}, "description": "Optional: try the work on two to four models at once, each as provider:model (e.g. claude:opus, codex:gpt-5.5). Each gets its own thread from the same brief, on its own branch; the developer sees them as one task, compares them and keeps one. Not with orchestrator or mod."},
                    "mod": {"type": "boolean", "description": "Optional: the work is a CommandSlate mod. The thread runs in the Mod Space (made the first time), in the mod's own folder and git repo there, and is told to build it from the mod reference and install it, which asks the developer first. It stays yours to watch and message."},
                },
                "required": ["brief"],
            }),
        ),
        "message_teammate" => (
            tool_text!("message_teammate"),
            json!({
                "type": "object",
                "properties": {
                    "teammate": {"type": "string", "description": "The teammate to ask, by its name or id."},
                    "message": {"type": "string", "description": "Everything it needs, since it has not seen your chat: the goal, what was agreed, what you found, the repos, files, branches and thread ids that matter, and what you want back."},
                    "reason": {"type": "string", "description": "One sentence: why this is the teammate's job or an answer only it has, and not yours."},
                    "reply": {"type": "boolean", "description": "Optional, true when left out: its answer comes back to you as a turn once it has finished."},
                    "take_over": {"type": "boolean", "description": "Optional, false when left out: the teammate takes the whole job over and does it, starting the threads it needs as its own thread rules allow, instead of only answering. Leave the job to it from then on."},
                },
                "required": ["teammate", "message", "reason"],
            }),
        ),
        "open_pull_request" => (
            tool_text!("open_pull_request"),
            json!({
                "type": "object",
                "properties": {
                    "id": {"type": "string", "description": "The thread you started whose work it is, by id; an orchestrator's request takes in its sub-threads' merged work."},
                    "title": {"type": "string", "description": "Optional: the request's title; the thread's title when left out."},
                    "body": {"type": "string", "description": "Optional: the request's description; the thread's last report when left out."},
                    "repo": {"type": "string", "description": "Optional: only this repo, by folder name, when the thread works in several."},
                    "draft": {"type": "boolean", "description": "Optional: open it as a draft."},
                },
                "required": ["id"],
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    if !listed(ctx) {
        return Answer::Failed(error_json("Only a teammate's own chat starts, watches and messages its threads."));
    }
    let text = |key: &str| match opt_str(args, key) {
        Ok(v) => Ok(v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())),
        Err(e) => Err(e),
    };
    let mut asked = Map::new();
    let command = match name {
        "watch_threads" => {
            match text("id") {
                Ok(Some(id)) => asked.insert("id".into(), json!(id)),
                Ok(None) => None,
                Err(e) => return Answer::Thrown(e),
            };
            "builder.threads"
        }
        "message_thread" => {
            match (text("id"), text("message")) {
                (Ok(Some(id)), Ok(Some(message))) => {
                    asked.insert("id".into(), json!(id));
                    asked.insert("message".into(), json!(message));
                }
                (Err(e), _) | (_, Err(e)) => return Answer::Thrown(e),
                _ => return Answer::Failed(error_json("Name the thread (id) and say what to tell it (message).")),
            }
            "builder.message"
        }
        "start_thread" => {
            for key in ["title", "brief", "repo", "branch"] {
                match text(key) {
                    Ok(Some(v)) => {
                        asked.insert(key.into(), json!(v));
                    }
                    Ok(None) => {}
                    Err(e) => return Answer::Thrown(e),
                }
            }
            if !asked.contains_key("brief") {
                return Answer::Failed(error_json("Say what the thread is for (brief): it is the thread's first message."));
            }
            if args.get("coordinator").and_then(Value::as_bool) == Some(true) {
                asked.insert("coordinator".into(), json!(true));
            }
            match args.get("models") {
                None | Some(Value::Null) => {}
                Some(Value::Array(all)) if all.iter().all(Value::is_string) => {
                    if args.get("mod").and_then(Value::as_bool) == Some(true) {
                        return Answer::Failed(error_json("A mod is built once, in its own folder: start it without models."));
                    }
                    asked.insert("models".into(), json!(all));
                }
                Some(_) => return Answer::Failed(error_json("models is a list of provider:model names, e.g. [\"claude:opus\", \"codex:gpt-5.5\"].")),
            }
            if args.get("mod").and_then(Value::as_bool) == Some(true) {
                let brief = asked.get("brief").and_then(Value::as_str).unwrap_or_default();
                let brief = format!("{}\n\n{brief}", crate::team_store::prompt_text(MOD_BRIEF).trim());
                asked.insert("brief".into(), json!(brief));
                // Started in the Mod Space, in the mod's own folder, wherever it was asked from.
                asked.insert("mod".into(), json!(true));
            }
            "builder.start"
        }
        "message_teammate" => {
            match (text("teammate"), text("message"), text("reason")) {
                (Ok(Some(to)), Ok(Some(message)), Ok(Some(reason))) => {
                    asked.insert("teammate".into(), json!(to));
                    asked.insert("message".into(), json!(message));
                    asked.insert("reason".into(), json!(reason));
                }
                (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Answer::Thrown(e),
                _ => return Answer::Failed(error_json("Name the teammate, say what you are handing it (message) and why it is theirs (reason).")),
            }
            asked.insert("reply".into(), json!(args.get("reply").and_then(Value::as_bool) != Some(false)));
            asked.insert("takeOver".into(), json!(args.get("take_over").and_then(Value::as_bool) == Some(true)));
            "builder.ask"
        }
        "open_pull_request" => {
            for key in ["id", "title", "body", "repo"] {
                match text(key) {
                    Ok(Some(v)) => {
                        asked.insert(key.into(), json!(v));
                    }
                    Ok(None) => {}
                    Err(e) => return Answer::Thrown(e),
                }
            }
            if !asked.contains_key("id") {
                return Answer::Failed(error_json("Name the thread (id) whose work the request is for."));
            }
            if args.get("draft").and_then(Value::as_bool) == Some(true) {
                asked.insert("draft".into(), json!(true));
            }
            "builder.request"
        }
        _ => return Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    };
    let Some(dir) = env(ctx, PANE_DIR_ENV) else {
        return Answer::Failed(error_json("This teammate's chat has no CommandSlate channel; start it again from the Team page."));
    };
    let timeout = if command == "builder.start" { START_TIMEOUT_MS } else { TIMEOUT_MS };
    let (status, summary, data) = crate::slatectl::ask(&ctx.data_root(), &dir, command, asked, ctx.cwd(), timeout);
    let body = json!({"status": status, "summary": summary, "data": Value::Object(data)});
    if status == "ok" {
        Answer::Text(json_out(body))
    } else {
        Answer::Failed(json_out(body))
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;

    use super::*;

    fn teammate(workspace: &Path, id: &str) -> Ctx {
        let dir = workspace.to_string_lossy().into_owned();
        let env = HashMap::from([
            ("WORKSPACE_ROLE".to_string(), TEAMMATE_ROLE.to_string()),
            (TEAMMATE_ENV.to_string(), id.to_string()),
            (TEAMMATE_WORKSPACE_ENV.to_string(), dir.clone()),
        ]);
        Ctx::new(env, dir)
    }

    #[test]
    fn every_teammate_starts_watches_and_messages_its_threads_in_its_own_chat() {
        let workspace = std::env::temp_dir().join(format!("cs-builder-tools-{}", std::process::id()));
        let _ = fs::remove_dir_all(&workspace);
        fs::create_dir_all(&workspace).unwrap();
        let team = r#"[{"id":"mate-b","name":"Bo","intent":"","role":"builder"},{"id":"mate-s","name":"So","intent":"","role":"scoper"}]"#;
        fs::write(crate::team::team_file(&workspace), team).unwrap();

        for mate in [teammate(&workspace, "mate-b"), teammate(&workspace, "mate-s")] {
            assert!(listed(&mate));
            assert!(NAMES.iter().all(|n| super::super::tools::listed(&mate, n) && definition(&mate, n).is_some()));
        }
        // An outside agent's chat with it, or one no longer on the team, has none.
        for other in [teammate(&workspace, "mate-s~codex"), teammate(&workspace, "mate-gone")] {
            assert!(!listed(&other) && definition(&other, "watch_threads").is_none());
            assert!(matches!(call(&other, "message_thread", &Map::new()), Answer::Failed(_)));
        }
        // A start names what the thread is for, and a request its thread.
        assert!(matches!(call(&teammate(&workspace, "mate-s"), "start_thread", &Map::new()), Answer::Failed(_)));
        assert!(matches!(call(&teammate(&workspace, "mate-s"), "open_pull_request", &Map::new()), Answer::Failed(_)));
        // An ask names its teammate, what it hands over and why.
        let half = json!({"teammate": "Bo", "message": "Build the export page"}).as_object().cloned().unwrap();
        assert!(matches!(call(&teammate(&workspace, "mate-s"), "message_teammate", &half), Answer::Failed(_)));
        // Its own chat reads requests and checks; an outside agent's does not.
        assert!(super::super::pull_requests::NAMES.iter().all(|n| super::super::tools::listed(&teammate(&workspace, "mate-s"), n)));
        assert!(!super::super::tools::listed(&teammate(&workspace, "mate-s~codex"), "pull_requests"));
        // A thread's agent is no teammate, builder or not.
        let pane = Ctx::new(HashMap::new(), workspace.to_string_lossy().into_owned());
        assert!(!listed(&pane) && !super::super::tools::listed(&pane, "watch_threads"));
        let _ = fs::remove_dir_all(&workspace);
    }
}
