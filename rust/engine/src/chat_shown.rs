//! The file a `show_in_chat` step put in the chat, read from the step's
//! result (`shown`, `title` and `storedAt`), for the desktop chat's card under
//! the step.

use serde_json::{json, Value};

/// `{title, path}` when [tool] is `show_in_chat` and [result] says the file
/// is shown; else none. A step from before the tool was renamed
/// (`publish_artifact`, answering `published`) reads the same way, so an
/// older conversation keeps its cards.
pub fn shown(tool: &str, result: &str) -> Option<Value> {
    let bare = tool.rsplit("__").next().unwrap_or(tool);
    let flag = match bare {
        "show_in_chat" => "shown",
        "publish_artifact" => "published",
        _ => return None,
    };
    let answer = answer_of(result)?;
    if answer.get(flag).and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let path = answer.get("storedAt").and_then(Value::as_str).filter(|p| !p.is_empty())?;
    let title = answer.get("title").and_then(Value::as_str).unwrap_or("");
    Some(json!({ "title": title, "path": path }))
}

/// The tool's JSON answer: the result itself, or the text of an MCP content
/// list's first block that parses.
fn answer_of(result: &str) -> Option<Value> {
    let parsed: Value = serde_json::from_str(result.trim()).ok()?;
    match parsed {
        Value::Object(_) => Some(parsed),
        Value::Array(blocks) => blocks.iter().find_map(|b| {
            let text = b.get("text").and_then(Value::as_str)?;
            serde_json::from_str::<Value>(text.trim()).ok().filter(Value::is_object)
        }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ANSWER: &str = r#"{"shown":true,"title":"Settings mock-up","storedAt":"/data/workspaces/w/threads/t-1/shown/Settings-mock-up.html"}"#;
    const EARLIER: &str = r#"{"published":true,"title":"Settings mock-up","repo":"acme-web","storedAt":"/data/workspaces/w/repos/acme-web/a1/mock.html","artifactId":"a1"}"#;

    #[test]
    fn reads_a_shown_result() {
        let want = json!({"title": "Settings mock-up", "path": "/data/workspaces/w/threads/t-1/shown/Settings-mock-up.html"});
        assert_eq!(shown("mcp__commandslate-mcp__show_in_chat", ANSWER), Some(want.clone()));
        let blocks = json!([{ "type": "text", "text": ANSWER }]).to_string();
        assert_eq!(shown("show_in_chat", &blocks), Some(want));
    }

    #[test]
    fn reads_a_step_from_before_the_rename() {
        let want = json!({"title": "Settings mock-up", "path": "/data/workspaces/w/repos/acme-web/a1/mock.html"});
        assert_eq!(shown("mcp__commandslate-mcp__publish_artifact", EARLIER), Some(want));
    }

    #[test]
    fn refuses_anything_else() {
        assert_eq!(shown("mcp__commandslate-mcp__open_in_browser", ANSWER), None);
        assert_eq!(shown("show_in_chat", EARLIER), None);
        assert_eq!(shown("show_in_chat", "Error: title is required."), None);
        assert_eq!(shown("show_in_chat", r#"{"shown":false,"storedAt":"/x"}"#), None);
        assert_eq!(shown("show_in_chat", r#"{"shown":true,"storedAt":""}"#), None);
    }
}
