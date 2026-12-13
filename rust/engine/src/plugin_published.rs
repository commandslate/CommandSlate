//! What installed plugins publish for the engine: each plugin that is on keeps
//! `<data>/plugin-data/<id>/published.json`, a map the app writes for it
//! (`client/src/main/plugins/host.ts`, keys `threadBadge:<threadId>`,
//! `agentContext:<workspaceDir>` and `turnNote:<teammate or thread id>`).
//! A plugin turned off publishes nothing; plugins are read in id order.

use std::fs;
use std::path::Path;

use serde_json::{Map, Value};

/// The most text one plugin's brief entries or note may add, so a plugin cannot crowd out the brief.
const MAX_TEXT: usize = 16_000;

fn disabled(data_root: &Path) -> Vec<String> {
    fs::read_to_string(data_root.join("plugins").join("state.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["disabled"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|d| d.as_str().map(String::from))
        .collect()
}

/// Each installed, on plugin's published map, by plugin id.
fn maps(data_root: &Path) -> Vec<(String, Map<String, Value>)> {
    let Ok(entries) = fs::read_dir(data_root.join("plugins")) else { return Vec::new() };
    let off = disabled(data_root);
    let mut ids: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| !id.starts_with('.') && !off.contains(id))
        .collect();
    ids.sort();
    ids.into_iter()
        .filter_map(|id| {
            let text = fs::read_to_string(data_root.join("plugin-data").join(&id).join("published.json")).ok()?;
            let map = serde_json::from_str::<Value>(&text).ok()?.as_object()?.clone();
            Some((id, map))
        })
        .collect()
}

/// What the plugins that are on publish under [key], by plugin id.
pub fn values(data_root: &Path, key: &str) -> Vec<(String, Value)> {
    maps(data_root).into_iter().filter_map(|(id, mut m)| m.remove(key).map(|v| (id, v))).collect()
}

/// Each thread's badges, `{plugin, ...badge}`, for the threads [ids] name.
pub fn thread_badges<'a>(data_root: &Path, ids: impl Iterator<Item = &'a str>) -> std::collections::HashMap<String, Vec<Value>> {
    let all = maps(data_root);
    let mut out = std::collections::HashMap::new();
    for id in ids {
        let key = format!("threadBadge:{id}");
        let found: Vec<Value> = all
            .iter()
            .filter_map(|(plugin, m)| {
                let mut badge = m.get(&key)?.as_object()?.clone();
                badge.get("label")?.as_str()?;
                badge.insert("plugin".into(), Value::String(plugin.clone()));
                Some(Value::Object(badge))
            })
            .collect();
        if !found.is_empty() {
            out.insert(id.to_string(), found);
        }
    }
    out
}

/// A plugin's `handOff` entry: how a teammate hands work on, and which
/// teammates it is for by how their threads start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HandOff {
    pub text: String,
    /// The entry's `threadStart` list; None when it names none.
    pub thread_start: Option<Vec<String>>,
}

impl HandOff {
    /// An entry that names no `threadStart` is for teammates that do not
    /// start threads themselves (`propose`, `never`). A teammate that does
    /// (`auto`, a builder) takes only an entry that opts in with `auto`, so a
    /// tracker's "tickets, never threads" never stops a builder building.
    pub fn reaches(&self, thread_start: &str) -> bool {
        match &self.thread_start {
            Some(list) => list.iter().any(|s| s == thread_start),
            None => thread_start != "auto",
        }
    }
}

/// What the plugins add to the brief of agents who are [who] (`thread`,
/// `worker` or `teammate`) in [workspace_dir]: the hand-offs, and the rest.
pub fn agent_context(data_root: &Path, workspace_dir: &str, who: &str) -> (Vec<HandOff>, Vec<String>) {
    let (mut hand_off, mut rest) = (Vec::new(), Vec::new());
    for (_, entries) in values(data_root, &format!("agentContext:{workspace_dir}")) {
        let mut used = 0;
        for entry in entries.as_array().into_iter().flatten() {
            let for_ok = entry["for"].as_array().is_some_and(|f| f.iter().any(|x| x.as_str() == Some(who)));
            let Some(text) = entry["text"].as_str().map(str::trim).filter(|t| !t.is_empty() && for_ok) else { continue };
            used += text.len();
            if used > MAX_TEXT {
                break;
            }
            if entry["slot"].as_str() == Some("handOff") {
                let thread_start = entry["threadStart"].as_array().map(|l| l.iter().filter_map(Value::as_str).map(String::from).collect());
                hand_off.push(HandOff { text: text.to_string(), thread_start });
            } else {
                rest.push(text.to_string());
            }
        }
    }
    (hand_off, rest)
}

/// The notes the plugins keep for teammate or thread [id], each plugin's once.
pub fn turn_notes(data_root: &Path, id: &str) -> Vec<String> {
    values(data_root, &format!("turnNote:{id}"))
        .into_iter()
        .filter_map(|(_, v)| v.as_str().map(str::trim).filter(|t| !t.is_empty()).map(|t| t.chars().take(MAX_TEXT).collect()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn root(name: &str, plugins: &[(&str, Value)], off: &[&str]) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-plugin-published-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        for (id, published) in plugins {
            fs::create_dir_all(dir.join("plugins").join(id)).unwrap();
            fs::create_dir_all(dir.join("plugin-data").join(id)).unwrap();
            fs::write(dir.join("plugin-data").join(id).join("published.json"), published.to_string()).unwrap();
        }
        fs::write(dir.join("plugins").join("state.json"), json!({"disabled": off}).to_string()).unwrap();
        dir
    }

    #[test]
    fn a_plugin_turned_off_publishes_nothing() {
        let dir = root(
            "off",
            &[
                ("on", json!({"agentContext:/ws": [{"for": ["teammate"], "text": "on"}]})),
                ("off", json!({"agentContext:/ws": [{"for": ["teammate"], "text": "off"}]})),
            ],
            &["off"],
        );
        assert_eq!(agent_context(&dir, "/ws", "teammate"), (vec![], vec!["on".to_string()]));
        assert_eq!(agent_context(&dir, "/ws", "thread"), (vec![], vec![]));
    }

    #[test]
    fn a_hand_off_reaches_a_builder_only_when_it_opts_in() {
        let dir = root(
            "hand-off",
            &[(
                "tracker",
                json!({"agentContext:/ws": [
                    {"for": ["teammate"], "slot": "handOff", "text": "plain"},
                    {"for": ["teammate"], "slot": "handOff", "threadStart": ["auto"], "text": "builders"},
                    {"for": ["teammate"], "slot": "handOff", "threadStart": ["auto", "propose"], "text": "both"},
                ]}),
            )],
            &[],
        );
        let (hand_off, rest) = agent_context(&dir, "/ws", "teammate");
        assert!(rest.is_empty());
        let reaching = |start: &str| hand_off.iter().filter(|h| h.reaches(start)).map(|h| h.text.as_str()).collect::<Vec<_>>();
        assert_eq!(reaching("auto"), ["builders", "both"]);
        assert_eq!(reaching("propose"), ["plain", "both"]);
        assert_eq!(reaching("never"), ["plain"]);
        assert_eq!(hand_off[0].thread_start, None);
        let _ = fs::remove_dir_all(&dir);
    }
}
