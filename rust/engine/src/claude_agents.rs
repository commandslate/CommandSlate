// Claude Code project agents (mcp1), as the composer's Agents manager keeps
// them: `<folder>/.claude/agents/<name>.md` in each workspace folder.

use std::fs;
use std::path::Path;

use serde_json::{json, Value};

use crate::wire::ERROR_BAD_REQUEST;
use crate::workspaces::{write_file, WsError};

/// `model:` is documented for the plain aliases only.
pub const MODELS: [&str; 4] = ["fable", "opus", "sonnet", "haiku"];

fn unquote(value: &str) -> &str {
    let quoted = value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\'')));
    if quoted {
        &value[1..value.len() - 1]
    } else {
        value
    }
}

/// The frontmatter's name, description and model.
fn parse(content: &str, fallback: &str) -> (String, String, Option<String>) {
    let content = content.replace("\r\n", "\n");
    let mut lines = content.split('\n');
    if lines.next().map(str::trim) != Some("---") {
        return (fallback.into(), String::new(), None);
    }
    let (mut name, mut description, mut model) = (None, String::new(), None);
    for line in lines {
        if line.trim() == "---" {
            break;
        }
        let Some(colon) = line.find(':').filter(|c| *c > 0) else {
            continue;
        };
        let value = unquote(line[colon + 1..].trim()).to_string();
        match line[..colon].trim() {
            "name" if !value.is_empty() => name = Some(value),
            "description" => description = value,
            "model" => model = Some(value),
            _ => {}
        }
    }
    (name.unwrap_or_else(|| fallback.into()), description, model)
}

fn leaf(path: &str) -> String {
    Path::new(path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.into())
}

/// Every agent across [folders], the first of a name kept, sorted by name;
/// with the folders an agent may be made in.
pub fn list(folders: &[String]) -> Value {
    let mut agents: Vec<(String, String, Option<String>, String)> = Vec::new();
    for folder in folders {
        let Ok(read) = fs::read_dir(Path::new(folder).join(".claude").join("agents")) else {
            continue;
        };
        for path in read.flatten().map(|e| e.path()) {
            let file = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if !path.is_file() || !file.to_lowercase().ends_with(".md") {
                continue;
            }
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            let (name, description, model) = parse(&content, &file[..file.len() - 3]);
            if !agents.iter().any(|a| a.0 == name) {
                agents.push((name, description, model, folder.clone()));
            }
        }
    }
    agents.sort_by_key(|a| a.0.to_lowercase());
    json!({
        "type": "claudeAgents",
        "agents": agents.iter().map(|(name, description, model, folder)| json!({
            "name": name, "description": description, "model": model, "folder": folder,
        })).collect::<Vec<_>>(),
        "projects": folders.iter().map(|f| json!({"path": f, "leaf": leaf(f)})).collect::<Vec<_>>(),
        "models": MODELS,
    })
}

/// A simple token bare, anything else double-quoted.
fn yaml(value: &str) -> String {
    let simple = !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || "_./-".contains(c));
    if simple {
        value.into()
    } else {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

fn single_line(value: &str) -> String {
    value.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn content(name: &str, description: &str, model: Option<&str>, prompt: &str) -> String {
    let mut out = format!("---\nname: {}\ndescription: {}\n", yaml(name), yaml(&single_line(description)));
    if let Some(model) = model {
        out.push_str(&format!("model: {}\n", yaml(model)));
    }
    out.push_str(&format!("---\n\n{}\n", prompt.trim_end()));
    out
}

fn bad(why: impl Into<String>) -> WsError {
    (ERROR_BAD_REQUEST, why.into())
}

/// The Create Agent form's checks, then the file. Only ever inside one of
/// [folders]; an agent of that name there already is refused. The reply's
/// `createdAgentsDir` says a running Claude chat must start again to see it.
pub fn create(folders: &[String], folder: &str, name: &str, description: &str, model: Option<&str>, prompt: &str) -> Result<Value, WsError> {
    if !folders.iter().any(|f| f == folder) {
        return Err(bad("The agent was not created: that folder is not in this workspace."));
    }
    let named = name.starts_with(|c: char| c.is_ascii_lowercase()) && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    if !named {
        return Err(bad("Use lowercase letters, digits and hyphens, starting with a letter."));
    }
    let dir = Path::new(folder).join(".claude").join("agents");
    let file = dir.join(format!("{name}.md"));
    if file.exists() {
        return Err(bad(format!("An agent named {name} already exists in this project.")));
    }
    if description.trim().is_empty() {
        return Err(bad("Describe when to use this agent."));
    }
    if prompt.trim().is_empty() {
        return Err(bad("Give the agent a prompt."));
    }
    let model = model.filter(|m| !m.is_empty() && *m != "inherit");
    if model.is_some_and(|m| !MODELS.contains(&m)) {
        return Err(bad("Pick one of the listed models."));
    }
    let created_dir = !dir.is_dir();
    fs::create_dir_all(&dir).map_err(|e| bad(e.to_string()))?;
    write_file(&file, &content(name, description.trim(), model, prompt))?;
    let mut reply = list(folders);
    reply["createdAgentsDir"] = json!(created_dir);
    Ok(reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agent_is_written_as_the_app_writes_it_and_read_back() {
        let dir = std::env::temp_dir().join(format!("cs-engine-agents-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let folder = dir.to_string_lossy().into_owned();
        let folders = vec![folder.clone()];
        let made = create(&folders, &folder, "reviewer", "Reviews \"diffs\"\nfor bugs", Some("opus"), "Be careful.\n\n").unwrap();
        assert_eq!(made["createdAgentsDir"], true);
        assert_eq!(made["agents"][0]["description"], "Reviews \\\"diffs\\\" for bugs");
        let written = fs::read_to_string(dir.join(".claude/agents/reviewer.md")).unwrap();
        assert_eq!(written, "---\nname: reviewer\ndescription: \"Reviews \\\"diffs\\\" for bugs\"\nmodel: opus\n---\n\nBe careful.\n");
        assert!(create(&folders, &folder, "reviewer", "x", None, "y").is_err());
        assert!(create(&folders, "/elsewhere", "other", "x", None, "y").is_err());
        assert!(create(&folders, &folder, "Bad", "x", None, "y").is_err());
        let _ = fs::remove_dir_all(&dir);
    }
}
