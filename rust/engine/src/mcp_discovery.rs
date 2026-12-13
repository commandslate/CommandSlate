// The MCP servers a workspace's folders declare: `.mcp.json` anywhere in the tree,
// `.claude/settings*.json`, `.cursor/mcp.json` and `.vscode/mcp.json`. The
// first server of a name wins, the fixed locations before the nested walk.
// They are wired into a chat only while the workspace's
// `wire_workspace_mcp_servers` is on, never under the built-in name, never
// over an operator's own entry, and only from a folder whose trust answer
// allows it.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

const MAX_DEPTH: usize = 4;

/// Directories the discovery walk skips, matched lowercased.
const SKIP_DIRS: [&str; 20] = [
    "build",
    ".dart_tool",
    ".git",
    "node_modules",
    ".idea",
    "dist",
    "out",
    ".next",
    ".nuxt",
    "target",
    "vendor",
    "__pycache__",
    ".venv",
    "venv",
    ".symlinks",
    "ios",
    "android",
    "macos",
    "linux",
    "coverage",
];

const RESERVED: [&str; 3] = [crate::chat_mcp::SERVER_NAME, "ai-slate-orchestrator", "ai-board-orchestrator"];

/// The workspace setting that wires them.
pub const WIRE_KEY: &str = "wire_workspace_mcp_servers";

/// One declared server, its config passed through verbatim.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub name: String,
    pub config: Map<String, Value>,
    pub source_path: String,
    pub folder_name: String,
}

impl Found {
    /// `McpServer.summary`.
    pub fn summary(&self) -> String {
        if let Some(command) = self.config.get("command").and_then(Value::as_str).filter(|c| !c.is_empty()) {
            let args: Vec<String> = self
                .config
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).collect())
                .unwrap_or_default();
            return if args.is_empty() { command.to_string() } else { format!("{command} {}", args.join(" ")) };
        }
        let url = self.config.get("url").or_else(|| self.config.get("httpUrl")).and_then(Value::as_str);
        if let Some(url) = url.filter(|u| !u.is_empty()) {
            return url.to_string();
        }
        self.config.get("type").and_then(Value::as_str).unwrap_or("server").to_string()
    }
}

fn leaf(path: &str) -> String {
    let mut p = path.replace('\\', "/");
    if p.len() > 1 && p.ends_with('/') {
        p.pop();
    }
    p.rsplit('/').next().unwrap_or_default().to_string()
}

fn norm(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn well_known(folder: &Path) -> Vec<PathBuf> {
    [".mcp.json", ".claude/settings.json", ".claude/settings.local.json", ".cursor/mcp.json", ".vscode/mcp.json"]
        .iter()
        .map(|rel| folder.join(rel))
        .filter(|f| f.is_file())
        .collect()
}

/// The fixed locations, then every nested `.mcp.json`
/// breadth-first, so a shallower one wins a name.
fn config_files(folder: &Path) -> Vec<PathBuf> {
    let mut files = well_known(folder);
    let top = norm(&folder.join(".mcp.json"));
    let mut frontier = vec![folder.to_path_buf()];
    for _ in 0..MAX_DEPTH {
        let mut next = Vec::new();
        for dir in &frontier {
            let Ok(children) = fs::read_dir(dir) else { continue };
            for child in children.flatten() {
                let Ok(kind) = child.file_type() else { continue };
                let name = child.file_name().to_string_lossy().into_owned();
                if kind.is_dir() {
                    if name.starts_with('.') || SKIP_DIRS.contains(&name.to_lowercase().as_str()) {
                        continue;
                    }
                    next.push(child.path());
                } else if kind.is_file() && name == ".mcp.json" && norm(&child.path()) != top {
                    files.push(child.path());
                }
            }
        }
        frontier = next;
    }
    files
}

/// `mcpServers` (Claude, `.mcp.json`) or `servers` (VS Code).
fn servers_in(file: &Path, folder_name: &str) -> Vec<Found> {
    let Some(json) = fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else {
        return Vec::new();
    };
    let Some(servers) = json.get("mcpServers").or_else(|| json.get("servers")).and_then(Value::as_object) else {
        return Vec::new();
    };
    servers
        .iter()
        .filter_map(|(name, config)| {
            Some(Found {
                name: name.clone(),
                config: config.as_object()?.clone(),
                source_path: file.to_string_lossy().into_owned(),
                folder_name: folder_name.to_string(),
            })
        })
        .collect()
}

/// The full discovery over [folders], de-duplicated by name and sorted by
/// it, case-insensitively.
pub fn discover(folders: &[String]) -> Vec<Found> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for folder in folders {
        let name = leaf(folder);
        for file in config_files(Path::new(folder)) {
            for server in servers_in(&file, &name) {
                if seen.insert(server.name.clone()) {
                    out.push(server);
                }
            }
        }
    }
    out.sort_by_key(|s| s.name.to_lowercase());
    out
}

/// The workspace folder holding [server]
/// (the longest match) must allow trust; one outside every folder passes.
fn trusted(data_root: &Path, folders: &[String], server: &Found) -> bool {
    let source = crate::folder_trust::key_of(&server.source_path);
    let owner = folders
        .iter()
        .filter(|f| {
            let key = crate::folder_trust::key_of(f);
            source == key || source.starts_with(&format!("{key}/"))
        })
        .max_by_key(|f| crate::folder_trust::key_of(f).len());
    owner.is_none_or(|o| crate::folder_trust::status_of(data_root, o).allows_trust())
}

/// Whether the workspace wires what its folders declare.
pub fn wired(workspace: &Path) -> bool {
    crate::workspace_settings::stored_key(workspace, WIRE_KEY).ok().flatten().and_then(|v| v.as_bool()).unwrap_or(false)
}

/// The discovered servers a chat gets on top of [own], while the switch is
/// on: reserved names and names already taken stay out, as does any from a
/// folder not trusted.
pub fn for_chat(data_root: &Path, workspace: &Path, own: &[crate::mcp_servers::Own]) -> Vec<crate::mcp_servers::Own> {
    if !wired(workspace) {
        return Vec::new();
    }
    let folders = crate::workspaces::folders(data_root, workspace);
    let taken: HashSet<&str> = own.iter().map(|o| o.id.as_str()).collect();
    discover(&folders)
        .into_iter()
        .filter(|s| !RESERVED.contains(&s.name.as_str()) && !taken.contains(s.name.as_str()))
        .filter(|s| trusted(data_root, &folders, s))
        .map(|s| crate::mcp_servers::Own { id: s.name, config: Value::Object(s.config), tool_seconds: None })
        .collect()
}

/// An `mcpServers` reply with what the folders declare beside the
/// operator's entries (not reserved, not an entry's id), and whether they
/// are wired.
pub fn annotate(data_root: &Path, workspace: &Path, mut reply: Value) -> Value {
    let Some(body) = reply.as_object_mut() else { return reply };
    if body.get("type").and_then(Value::as_str) != Some("mcpServers") {
        return reply;
    }
    let ids: HashSet<String> = body
        .get("servers")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|s| s.get("serverId").or_else(|| s.get("id")).and_then(Value::as_str).map(String::from))
        .collect();
    let folders = crate::workspaces::folders(data_root, workspace);
    let found: Vec<Value> = discover(&folders)
        .into_iter()
        .filter(|s| !RESERVED.contains(&s.name.as_str()) && !ids.contains(&s.name))
        .map(|s| {
            json!({
                "name": s.name,
                "folderName": s.folder_name,
                "summary": s.summary(),
                "sourcePath": s.source_path,
            })
        })
        .collect();
    body.insert("discovered".into(), Value::Array(found));
    body.insert("workspaceServersWired".into(), Value::Bool(wired(workspace)));
    reply
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-mcp-discovery-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn fixed_locations_win_and_skipped_dirs_are_skipped() {
        let dir = scratch("walk");
        fs::write(dir.join(".mcp.json"), r#"{"mcpServers":{"a":{"command":"top"}}}"#).unwrap();
        fs::create_dir_all(dir.join("tools/mcp")).unwrap();
        fs::write(dir.join("tools/mcp/.mcp.json"), r#"{"mcpServers":{"a":{"command":"deep"},"b":{"url":"http://x"}}}"#).unwrap();
        fs::create_dir_all(dir.join("node_modules/x")).unwrap();
        fs::write(dir.join("node_modules/x/.mcp.json"), r#"{"mcpServers":{"c":{"command":"no"}}}"#).unwrap();
        fs::create_dir_all(dir.join(".vscode")).unwrap();
        fs::write(dir.join(".vscode/mcp.json"), r#"{"servers":{"d":{"type":"stdio","command":"code"}}}"#).unwrap();
        let found = discover(&[dir.to_string_lossy().into_owned()]);
        let names: Vec<&str> = found.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["a", "b", "d"]);
        assert_eq!(found[0].summary(), "top");
        assert_eq!(found[1].summary(), "http://x");
        let _ = fs::remove_dir_all(&dir);
    }
}
