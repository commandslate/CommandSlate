// The MCP prompts: `/brainstorm` for every pane,
// and `/worktree-setup` ahead of it for a worker. Claude Code shows each as
// `/mcp__commandslate-mcp__<name>`.

use serde_json::{json, Map, Value};

use super::context::{Ctx, TEAMMATE_ROLE};

macro_rules! prompt_text {
    ($path:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/", $path, ".md")))
    };
}

struct Prompt {
    name: &'static str,
    description: String,
    /// (name, description, required)
    arguments: Vec<(&'static str, &'static str, bool)>,
    template: String,
}

fn brainstorm() -> Prompt {
    Prompt {
        name: "brainstorm",
        description: prompt_text!("workspace-prompts/brainstorm/description"),
        arguments: vec![("topic", "What to brainstorm (optional).", false)],
        template: format!("{}\n{}", prompt_text!("workspace-prompts/brainstorm/prompt"), prompt_text!("teammates/skills/brainstorm")),
    }
}

fn worktree_setup() -> Prompt {
    Prompt {
        name: "worktree-setup",
        description: prompt_text!("workspace-prompts/worktree-setup/description"),
        arguments: vec![("branch_name", "The type-prefixed branch to create, e.g. \"feature/multi-runner\".", true)],
        template: prompt_text!("workspace-prompts/worktree-setup/prompt"),
    }
}

fn for_role(role: &str) -> Vec<Prompt> {
    if role == "director" || role == TEAMMATE_ROLE {
        vec![brainstorm()]
    } else {
        vec![worktree_setup(), brainstorm()]
    }
}

fn list_json(p: &Prompt) -> Value {
    let mut out = Map::new();
    out.insert("name".into(), json!(p.name));
    out.insert("description".into(), json!(p.description));
    if !p.arguments.is_empty() {
        let args: Vec<Value> = p.arguments.iter().map(|(n, d, r)| json!({"name": n, "description": d, "required": r})).collect();
        out.insert("arguments".into(), Value::Array(args));
    }
    Value::Object(out)
}

/// `prompts/list`.
pub fn list(ctx: &Ctx) -> Value {
    json!({"prompts": for_role(ctx.role()).iter().map(list_json).collect::<Vec<_>>()})
}

/// Each `{{slot}}` its value, or `<slot>` when blank.
fn render(template: &str, values: &Map<String, Value>) -> String {
    static SLOT: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"\{\{([a-z0-9_]+)\}\}").unwrap());
    SLOT.replace_all(template, |c: &regex::Captures| {
        let key = &c[1];
        match values.get(key).and_then(Value::as_str) {
            Some(v) if !super::tools::dart_trim(v).is_empty() => v.to_string(),
            _ => format!("<{key}>"),
        }
    })
    .into_owned()
}

/// A decoded JSON value as text, as `prompts/get` stringifies
/// a caller's argument.
pub(super) fn dart_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else {
                let f = n.as_f64().unwrap_or(0.0);
                if f.fract() == 0.0 && f.abs() < 1e21 {
                    format!("{f:.1}")
                } else {
                    f.to_string()
                }
            }
        }
        Value::Bool(b) => b.to_string(),
        Value::Null => "null".into(),
        Value::Array(a) => format!("[{}]", a.iter().map(dart_to_string).collect::<Vec<_>>().join(", ")),
        Value::Object(m) => {
            format!("{{{}}}", m.iter().map(|(k, v)| format!("{k}: {}", dart_to_string(v))).collect::<Vec<_>>().join(", "))
        }
    }
}

/// `prompts/get`: the named prompt rendered with the caller's arguments,
/// the pane id and the worktrees root.
pub fn get(ctx: &Ctx, params: Option<&Map<String, Value>>) -> Result<Value, Value> {
    let asked = params.and_then(|p| p.get("name")).and_then(Value::as_str);
    // An older build's name for `/workspace-status`.
    let name = if asked == Some("board-status") { Some("workspace-status") } else { asked };
    let prompts = for_role(ctx.role());
    let Some(prompt) = name.and_then(|n| prompts.iter().find(|p| p.name == n)) else {
        let shown = name.unwrap_or("null");
        return Err(json!({"code": -32602, "message": format!("Unknown prompt: {shown}")}));
    };
    let mut values = Map::new();
    if let Some(Value::Object(args)) = params.and_then(|p| p.get("arguments")) {
        for (k, v) in args {
            if !v.is_null() {
                values.insert(k.clone(), Value::String(dart_to_string(v)));
            }
        }
    }
    values.insert("pane_id".into(), json!(ctx.pane_id().unwrap_or("this-pane")));
    values.insert("worktrees_root".into(), json!(crate::worktrees::worktrees_root(&ctx.data_root())));
    Ok(json!({
        "description": prompt.description,
        "messages": [{"role": "user", "content": {"type": "text", "text": render(&prompt.template, &values)}}],
    }))
}
