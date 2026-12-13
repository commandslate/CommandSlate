// Installed plugins for a thread's agent: `plugin_dev_guide` serves the
// installed-plugin reference (`docs/plugins/`), and `plugin_install` puts a plugin the
// agent wrote in one of its thread's folders into the app. The install is a
// file in `<data>/plugin-inbox/` that the app takes (`main/plugins/serve.ts`):
// it asks the operator before a new plugin, or one asking for more than it had,
// goes in, and writes back what happened. Mods are built in the Mod Space
// (`mod_space.rs`): the request says whether this one's folder is there, so a
// plugin from there follows its folder and one from elsewhere is installed
// with a word that it is not.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use super::chat_files::write_atomically;
use super::context::Ctx;
use super::tools::Answer;
use crate::protocol::dart_json;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 2] = ["plugin_dev_guide", "plugin_install"];

/// Long enough for the operator to read what a plugin asks for and answer.
const WAIT: Duration = Duration::from_secs(600);
const POLL: Duration = Duration::from_millis(250);

const TOPICS: [&str; 5] = ["overview", "runtime", "page-catalog", "hooks", "types"];

fn guide(topic: &str) -> Option<&'static str> {
    Some(match topic {
        "overview" => include_str!("../../../../docs/plugins/README.md"),
        "runtime" => include_str!("../../../../docs/plugins/runtime.md"),
        "page-catalog" => include_str!("../../../../docs/plugins/page-catalog.md"),
        "hooks" => include_str!("../../../../docs/plugins/hooks.md"),
        "types" => include_str!("../../../../docs/plugins/cs.d.ts"),
        _ => return None,
    })
}

pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "plugin_dev_guide" => (
            tool_text!("plugin_dev_guide"),
            json!({
                "type": "object",
                "properties": {"topic": {"type": "string", "enum": TOPICS, "description": "overview (start here), runtime (the cs API), page-catalog (the components), hooks, or types (cs.d.ts)."}},
            }),
        ),
        "plugin_install" => (
            tool_text!("plugin_install"),
            json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The plugin's folder (the one holding plugin.json), inside one of this thread's folders."},
                    "why": {"type": "string", "description": "One sentence for the operator on what the plugin is for, shown when they are asked."},
                },
                "required": ["path"],
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Whether [path] is [folder] or inside it, compared as the disk spells them.
fn inside(path: &Path, folder: &Path) -> bool {
    match (path.canonicalize(), folder.canonicalize()) {
        (Ok(p), Ok(f)) => p.starts_with(f),
        _ => false,
    }
}

/// The plugin folder at [raw], when it is one and the thread may install from it.
fn plugin_folder(ctx: &Ctx, raw: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err(format!("{raw}: give the plugin's folder as an absolute path"));
    }
    if !path.join("plugin.json").is_file() {
        return Err(format!("{raw}: there is no plugin.json in this folder"));
    }
    if !ctx.folders().iter().any(|f| inside(&path, Path::new(f))) {
        return Err(format!("{raw}: not inside one of this thread's folders; write the plugin in a repo on the thread"));
    }
    path.canonicalize().map_err(|e| format!("{raw}: {e}"))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    if !ctx.is_director() || ctx.pane_id().is_none() {
        return Answer::Failed("only a thread's agent can make and install plugins".into());
    }
    match name {
        "plugin_dev_guide" => {
            let topic = args.get("topic").and_then(Value::as_str).unwrap_or("overview");
            match guide(topic) {
                Some(text) => Answer::Text(text.to_string()),
                None => Answer::Failed(format!("topic: one of {}", TOPICS.join(", "))),
            }
        }
        "plugin_install" => {
            let raw = args.get("path").and_then(Value::as_str).unwrap_or_default();
            match plugin_folder(ctx, raw) {
                Ok(folder) => install(ctx, &folder, args.get("why").and_then(Value::as_str).unwrap_or_default()),
                Err(e) => Answer::Failed(e),
            }
        }
        _ => Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    }
}

fn install(ctx: &Ctx, folder: &Path, why: &str) -> Answer {
    let inbox = ctx.data_root().join("plugin-inbox");
    if fs::create_dir_all(&inbox).is_err() {
        return Answer::Failed("CommandSlate's data folder cannot be written.".into());
    }
    let id = format!("i{}-{}", chrono::Utc::now().timestamp_millis(), crate::protocol::radix36(u64::from(rand::random::<u32>())));
    let data_root = ctx.data_root();
    let mut request = json!({
        "path": folder.to_string_lossy(),
        "why": why.chars().take(300).collect::<String>(),
        "paneId": ctx.pane_id(),
        "workspaceDir": ctx.workspace_dir(),
        // A plugin from a Mod Space folder follows it; one from elsewhere goes in, and its card says so.
        "inModSpace": crate::mod_space::holds(&data_root, folder),
    });
    if let Some(root) = crate::mod_space::root(&data_root) {
        request["modSpaceRoot"] = json!(root.to_string_lossy());
    }
    let request_file = inbox.join(format!("{id}.install.json"));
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
    let taken = !(request_file.exists() && fs::remove_file(&request_file).is_ok());
    Answer::Failed(if taken {
        "The operator has not answered yet. Ask them in the chat before trying again.".into()
    } else {
        "CommandSlate did not take the install. It may not be running, or it uses a different data folder than this agent.".into()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_guide_topic_is_served() {
        for topic in TOPICS {
            assert!(guide(topic).is_some_and(|t| !t.is_empty()), "{topic}");
        }
        assert!(guide("nope").is_none());
    }

    #[test]
    fn a_folder_inside_another_is_inside_and_a_sibling_is_not() {
        let root = std::env::temp_dir().join(format!("cs-installed-plugins-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("repo/my-plugin")).unwrap();
        fs::create_dir_all(root.join("repo-two")).unwrap();
        assert!(inside(&root.join("repo/my-plugin"), &root.join("repo")));
        assert!(!inside(&root.join("repo-two"), &root.join("repo")));
        assert!(!inside(&root.join("repo/../repo-two"), &root.join("repo")));
        let _ = fs::remove_dir_all(&root);
    }
}
