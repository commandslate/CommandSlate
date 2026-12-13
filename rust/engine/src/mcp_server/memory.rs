// A teammate's `remember` tool (tmem1): it changes its own MEMORY.md
// (`crate::team_memory`). Its purpose is its job, set on its form, so it
// writes no SOUL.md. Listed for a teammate's own chat only; an
// outside agent's chat with it reads the memory in its brief and never writes.

use std::path::Path;

use serde_json::{json, Map, Value};

use super::chat_files::TEAMMATE_WORKSPACE_ENV;
use super::context::{Ctx, TEAMMATE_ENV, TEAMMATE_ROLE};
use super::tools::{error_json, json_out, opt_str, Answer};
use crate::team_memory::{self, Which};

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 1] = ["remember"];

fn env(ctx: &Ctx, name: &str) -> Option<String> {
    ctx.env(name).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// The teammate's own chat and its workspace, when this relay answers for one.
fn own_chat(ctx: &Ctx) -> Option<(String, String)> {
    if ctx.role() != TEAMMATE_ROLE {
        return None;
    }
    let (id, ws) = (env(ctx, TEAMMATE_ENV)?, env(ctx, TEAMMATE_WORKSPACE_ENV)?);
    crate::team::scope_of(&id).1.is_none().then_some((id, ws))
}

pub fn listed(ctx: &Ctx) -> bool {
    own_chat(ctx).is_some()
}

pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    if name != "remember" || !listed(ctx) {
        return None;
    }
    let schema = json!({
        "type": "object",
        "properties": {
            "mode": {"type": "string", "enum": ["append", "replace"], "description": "append (the default) adds text as a new paragraph; replace writes the whole file as text."},
            "text": {"type": "string", "description": "What to add, or the whole file for replace."},
        },
        "required": ["text"],
    });
    Some(json!({"name": name, "description": tool_text!("remember"), "inputSchema": schema}))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    if name != "remember" {
        return Answer::Rpc(-32602, format!("Unknown tool: {name}"));
    }
    let Some((id, ws)) = own_chat(ctx) else {
        return Answer::Failed(error_json("Only a teammate changes its own memory, in its own chat."));
    };
    let field = |key: &str| opt_str(args, key).map(|v| v.unwrap_or_default());
    let (file, mode, text) = match (field("file"), field("mode"), field("text")) {
        (Ok(f), Ok(m), Ok(t)) => (f, m, t),
        (Err(e), _, _) | (_, Err(e), _) | (_, _, Err(e)) => return Answer::Thrown(e),
    };
    // An older brief may still name a file: only MEMORY.md is taken.
    if !file.trim().is_empty() && Which::parse(&file) != Some(Which::Memory) {
        return Answer::Failed(error_json("Only MEMORY.md is yours to change; your purpose is your job, which the developer sets."));
    }
    let which = Which::Memory;
    let workspace = Path::new(&ws);
    let written = match mode.trim() {
        "" | "append" => team_memory::append(workspace, &id, which, &text),
        "replace" => team_memory::write(workspace, &id, which, &text),
        _ => return Answer::Failed(error_json("mode is append or replace.")),
    };
    if let Err(why) = written {
        return Answer::Failed(error_json(&why));
    }
    let now = team_memory::read(workspace, &id).unwrap_or_default();
    let (path, chars) = (now.memory_path, now.memory.chars().count());
    Answer::Text(json_out(json!({"file": which.file_name(), "path": path, "chars": chars})))
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::fs;

    use super::*;

    fn pane(workspace: &Path, id: &str) -> Ctx {
        let dir = workspace.to_string_lossy().into_owned();
        let env = HashMap::from([
            ("WORKSPACE_ROLE".to_string(), TEAMMATE_ROLE.to_string()),
            (TEAMMATE_ENV.to_string(), id.to_string()),
            (TEAMMATE_WORKSPACE_ENV.to_string(), dir.clone()),
        ]);
        Ctx::new(env, dir)
    }

    #[test]
    fn a_teammate_remembers_in_its_own_chat_only() {
        let workspace = std::env::temp_dir().join(format!("cs-remember-{}", std::process::id()));
        let _ = fs::remove_dir_all(&workspace);
        fs::create_dir_all(&workspace).unwrap();
        let own = pane(&workspace, "mate-1");
        assert!(super::super::tools::listed(&own, "remember") && definition(&own, "remember").is_some());
        let args = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<Map<String, Value>>();
        assert!(matches!(call(&own, "remember", &args(&[("text", "Main is protected.")])), Answer::Text(_)));
        assert!(matches!(call(&own, "remember", &args(&[("file", "soul"), ("mode", "replace"), ("text", "I scope.")])), Answer::Failed(_)));
        assert!(matches!(call(&own, "remember", &args(&[("file", "diary"), ("text", "x")])), Answer::Failed(_)));
        let m = team_memory::read(&workspace, "mate-1").unwrap();
        assert_eq!((m.memory.as_str(), m.soul.as_str()), ("Main is protected.", ""));

        // An outside agent's chat and a thread's agent are shown no such tool.
        let outside = pane(&workspace, "mate-1~agent-2");
        assert!(!super::super::tools::listed(&outside, "remember"));
        assert!(matches!(call(&outside, "remember", &args(&[("text", "x")])), Answer::Failed(_)));
        let thread = Ctx::new(HashMap::new(), workspace.to_string_lossy().into_owned());
        assert!(!super::super::tools::listed(&thread, "remember"));
        let _ = fs::remove_dir_all(&workspace);
    }
}
