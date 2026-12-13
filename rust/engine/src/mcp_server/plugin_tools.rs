// The tools installed plugins give the workspace's agents. Each plugin's
// `plugin.json` (`<data>/plugins/<id>/`, written by the app's installer; the
// app's `client/src/shared/plugins.ts` is its schema) lists them under
// `contributes.agentTools`; a call is a file in `<data>/plugin-inbox/`
// that the app hands to the plugin's logic, which writes the answer back. A
// plugin turned off (`plugins/state.json`) gives none, and no plugin tool may
// take the name of one of CommandSlate's own.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::chat_files::write_atomically;
use super::context::{Ctx, TEAMMATE_ROLE};
use super::tools::Answer;
use crate::protocol::dart_json;

/// How long a call waits for the plugin: a tracker can be slow, an operator's confirmation slower.
const WAIT: Duration = Duration::from_secs(150);
const POLL: Duration = Duration::from_millis(200);
const MAX_TOOLS: usize = 20;

/// The Issues plugin's tool a teammate proposes a ticket with, a proposal
/// though its manifest predates `proposes`.
const PROPOSE_TICKET: &str = "propose_ticket";

/// One plugin tool as its manifest lists it.
pub struct PluginTool {
    pub plugin: String,
    pub name: String,
    pub description: String,
    pub schema: Value,
    /// What it proposes (`proposes`, e.g. "ticket"): in an outside agent's
    /// chat with a teammate the call goes back to that agent, never to the plugin.
    pub proposes: Option<String>,
}

/// [tool]'s `proposes`, a short lowercase word, else `ticket` for the legacy name.
fn proposes_of(tool: &Value, name: &str) -> Option<String> {
    let said =
        tool["proposes"].as_str().map(str::trim).filter(|p| (1..=32).contains(&p.len()) && p.chars().all(|c| c.is_ascii_lowercase() || c == '-'));
    said.map(String::from).or_else(|| (name == PROPOSE_TICKET).then(|| "ticket".to_string()))
}

fn plugins_dir(ctx: &Ctx) -> PathBuf {
    ctx.data_root().join("plugins")
}

fn disabled(dir: &Path) -> Vec<String> {
    fs::read_to_string(dir.join("state.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["disabled"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|d| d.as_str().map(String::from))
        .collect()
}

/// Who this pane is to a plugin tool's `for`: a thread's agent, one of its workers, or a teammate.
fn audience(ctx: &Ctx) -> &'static str {
    if ctx.role() == TEAMMATE_ROLE {
        "teammate"
    } else if ctx.is_director() {
        "thread"
    } else {
        "worker"
    }
}

fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    (2..=63).contains(&name.len())
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_')
}

/// The plugin tools this pane is shown, in plugin then manifest order.
pub fn tools_for(ctx: &Ctx) -> Vec<PluginTool> {
    tools_in(&plugins_dir(ctx), audience(ctx))
}

/// The tools the plugins in [dir] give a pane that is [who] to them.
fn tools_in(dir: &Path, who: &str) -> Vec<PluginTool> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let off = disabled(dir);
    let mut ids: Vec<String> =
        entries.filter_map(|e| e.ok()).filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    ids.sort();
    let mut out: Vec<PluginTool> = Vec::new();
    for id in ids {
        if id.starts_with('.') || off.contains(&id) {
            continue;
        }
        let Some(manifest) = fs::read_to_string(dir.join(&id).join("plugin.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
            continue;
        };
        if manifest["id"].as_str() != Some(id.as_str()) {
            continue;
        }
        for tool in manifest["contributes"]["agentTools"].as_array().into_iter().flatten().take(MAX_TOOLS) {
            let Some(name) = tool["name"].as_str().filter(|n| valid_name(n)) else { continue };
            let for_ok = match tool["for"].as_array() {
                Some(list) => list.iter().any(|f| f.as_str() == Some(who)),
                None => who == "thread",
            };
            if !for_ok || super::tools::known(name) || out.iter().any(|t| t.name == name) || !tool["inputSchema"].is_object() {
                continue;
            }
            out.push(PluginTool {
                plugin: id.clone(),
                name: name.to_string(),
                description: tool["description"].as_str().unwrap_or_default().to_string(),
                schema: tool["inputSchema"].clone(),
                proposes: proposes_of(tool, name),
            });
        }
    }
    out
}

/// The names of the plugin tools a pane that is [who] (`thread`, `worker` or `teammate`) is shown.
pub fn names_for(data_root: &Path, who: &str) -> Vec<String> {
    tools_in(&data_root.join("plugins"), who).into_iter().map(|t| t.name).collect()
}

/// The listings of [tools_for].
pub fn definitions(ctx: &Ctx) -> Vec<Value> {
    tools_for(ctx).into_iter().map(|t| json!({"name": t.name, "description": t.description, "inputSchema": t.schema})).collect()
}

/// Answers plugin tool [name] when this pane has one by that name.
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Option<Answer> {
    let tool = tools_for(ctx).into_iter().find(|t| t.name == name)?;
    Some(submit(ctx, &tool, args))
}

fn submit(ctx: &Ctx, tool: &PluginTool, args: &Map<String, Value>) -> Answer {
    // An outside agent's own chat with this teammate: what it proposes goes
    // back to that agent, never to the plugin or shown in the app.
    if let Some(kind) = &tool.proposes {
        if let Some(chat) = ctx.teammate_id().filter(|id| crate::team::scope_of(id).1.is_some()) {
            let dir = ctx.workspace_dir();
            return match crate::teammate_proposals::capture_proposal(Path::new(&dir), chat, kind, &tool.plugin, &tool.name, args) {
                Ok(()) => Answer::Text(format!(
                    "Proposed to the outside agent that asked you: it gets this {kind} in its reply and decides what to do with it. Nothing was sent to {} or shown in CommandSlate.",
                    tool.plugin
                )),
                Err(e) => Answer::Failed(format!("The {kind} could not be kept for the outside agent: {e}")),
            };
        }
    }
    let inbox = ctx.data_root().join("plugin-inbox");
    if fs::create_dir_all(&inbox).is_err() {
        return Answer::Failed("CommandSlate's data folder cannot be written.".into());
    }
    let id = format!("p{}-{}", chrono::Utc::now().timestamp_millis(), crate::protocol::radix36(u64::from(rand::random::<u32>())));
    let mut context = Map::new();
    context.insert("role".into(), json!(audience(ctx)));
    if let Some(pane) = ctx.pane_id() {
        context.insert("paneId".into(), json!(pane));
    }
    if let Some(teammate) = ctx.teammate_id() {
        // A plugin knows the teammate, not an outside agent's chat with it.
        context.insert("teammateId".into(), json!(crate::team::scope_of(teammate).0));
    }
    if let Some(harness) = ctx.harness() {
        context.insert("harness".into(), json!(harness));
    }
    context.insert("workspaceDir".into(), json!(ctx.workspace_dir()));
    let request = json!({
        "plugin": tool.plugin,
        "tool": tool.name,
        "arguments": Value::Object(args.clone()),
        "context": Value::Object(context),
    });
    let request_file = inbox.join(format!("{id}.request.json"));
    let result_file = inbox.join(format!("{id}.result.json"));
    if write_atomically(&request_file.to_string_lossy(), &dart_json(&request)).is_err() {
        return Answer::Failed("CommandSlate's data folder cannot be written.".into());
    }
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline {
        if let Some(found) = fs::read_to_string(&result_file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
            let _ = fs::remove_file(&result_file);
            let text = found["text"].as_str().unwrap_or_default().to_string();
            return if found["isError"] == true { Answer::Failed(text) } else { Answer::Text(text) };
        }
        std::thread::sleep(POLL);
    }
    // Taken back unanswered, so a write is not done later, unseen.
    let taken = !(request_file.exists() && fs::remove_file(&request_file).is_ok());
    Answer::Failed(if taken {
        "The plugin took the request but did not answer in time. If it was a change, check before trying again.".into()
    } else {
        "CommandSlate did not answer. It may not be running, or it uses a different data folder than this agent.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plugins(name: &str, list: &[(&str, Value)], disabled: &[&str]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-plugin-tools-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for (id, manifest) in list {
            fs::create_dir_all(dir.join(id)).unwrap();
            fs::write(dir.join(id).join("plugin.json"), manifest.to_string()).unwrap();
        }
        fs::write(dir.join("state.json"), json!({"disabled": disabled}).to_string()).unwrap();
        dir
    }

    fn manifest(id: &str, tools: Value) -> Value {
        json!({"format": "commandslate.plugin/1", "id": id, "name": id, "version": "1", "contributes": {"agentTools": tools}})
    }

    fn tool(name: &str) -> Value {
        json!({"name": name, "description": "d", "inputSchema": {"type": "object"}})
    }

    #[test]
    fn a_tool_is_shown_to_its_audience_and_a_thread_by_default() {
        let dir = plugins(
            "audience",
            &[(
                "issues",
                manifest(
                    "issues",
                    json!([tool("get_issue"), {"name": "team_only", "description": "d", "inputSchema": {"type": "object"}, "for": ["teammate"]}]),
                ),
            )],
            &[],
        );
        let names = |who: &str| tools_in(&dir, who).into_iter().map(|t| t.name).collect::<Vec<_>>();
        assert_eq!(names("thread"), ["get_issue"]);
        assert_eq!(names("teammate"), ["team_only"]);
        assert!(names("worker").is_empty());
    }

    #[test]
    fn a_tool_proposes_what_its_manifest_says_and_propose_ticket_a_ticket() {
        let dir = plugins(
            "proposes",
            &[(
                "mods",
                manifest(
                    "mods",
                    json!([
                        tool("propose_ticket"),
                        {"name": "propose_doc", "description": "d", "inputSchema": {"type": "object"}, "proposes": "doc-page"},
                        {"name": "loud", "description": "d", "inputSchema": {"type": "object"}, "proposes": "Not A Word"},
                        tool("plain")
                    ]),
                ),
            )],
            &[],
        );
        let shown: Vec<(String, Option<String>)> = tools_in(&dir, "thread").into_iter().map(|t| (t.name, t.proposes)).collect();
        assert_eq!(
            shown,
            [
                ("propose_ticket".to_string(), Some("ticket".to_string())),
                ("propose_doc".to_string(), Some("doc-page".to_string())),
                ("loud".to_string(), None),
                ("plain".to_string(), None),
            ]
        );
    }

    #[test]
    fn an_off_plugin_a_mismatched_folder_a_bad_name_or_a_core_name_gives_nothing() {
        let dir = plugins(
            "refused",
            &[
                ("off", manifest("off", json!([tool("from_off")]))),
                ("folder", manifest("other", json!([tool("from_folder")]))),
                ("names", manifest("names", json!([tool("Bad-Name"), tool("browse"), {"name": "no_schema", "description": "d"}, tool("kept")]))),
                ("twice", manifest("twice", json!([tool("kept")]))),
            ],
            &["off"],
        );
        let shown: Vec<(String, String)> = tools_in(&dir, "thread").into_iter().map(|t| (t.plugin, t.name)).collect();
        assert_eq!(shown, [("names".to_string(), "kept".to_string())]);
    }
}
