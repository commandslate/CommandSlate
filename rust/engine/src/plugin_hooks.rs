//! Hooks: points where the engine asks the installed plugins before it goes
//! on. A plugin that is on and lists the hook in its manifest's
//! `contributes.hooks` is asked through `<data>/plugin-inbox`, the way its
//! agent tools are: the engine writes `<id>.request.json` with a `hook`
//! name and its payload as `arguments`, the app hands it to the plugin's
//! `cs.hooks.on(name)`, and `<id>.result.json` comes back with the answer as
//! JSON text. Every subscribed plugin is asked at once and waited on for
//! [WAIT] at most; a plugin that does not answer in time is left out, and its
//! request taken back so it is not answered later, unseen.
//!
//! A gate (`push.before`, `merge.before`) only ever adds a stop: an answer
//! that is late, thrown or not a reason goes on as if unasked.
//!
//! The hooks, their payloads and answers are docs/plugins/hooks.md.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

/// How long the engine waits for the plugins' answers, all together.
pub const WAIT: Duration = Duration::from_millis(2500);
const POLL: Duration = Duration::from_millis(50);
/// The asked hooks: the ones a client may ask through `askHook` too.
pub const HOOKS: &[&str] = &[THREAD_CREATING, TURN_SENDING, PUSH_BEFORE, MERGE_BEFORE];
/// Lets a plugin ask teammates for turns (`teammateTrigger`); never asked.
pub const BOT_TRIGGER: &str = "bot.trigger";
/// Before a thread is made with no repos chosen: `{title, brief, provider}`;
/// a plugin may answer `{repos: [folder path]}`, paths as `cs.repos.list()`
/// gives them. The client takes the first plugin's, by id, that names any.
pub const THREAD_CREATING: &str = "thread.creating";
/// Before an operator's turn goes to a thread's agent: `{threadId, title,
/// teammateId?, text}`; a plugin may answer `{prepend: string}`, put ahead
/// of the message as its own (`with_prepends`).
pub const TURN_SENDING: &str = "turn.sending";
/// Before a thread's branches are pushed, card or not: `{threadId, title,
/// teammateId?, branches: [{repo, branch, commits}]}`; `{block: reason}` stops it.
pub const PUSH_BEFORE: &str = "push.before";
/// Before a thread's requests are merged, card or not: `{threadId, title,
/// teammateId?, method, requests: [{repo, url, number}]}`; `{block: reason}` stops it.
pub const MERGE_BEFORE: &str = "merge.before";

/// The most of one plugin's `prepend` that reaches the agent.
pub const PREPEND_CHARS: usize = 4000;
/// The most of a block's reason the operator and agent are shown.
pub const BLOCK_CHARS: usize = 600;

static DATA_ROOT: OnceLock<PathBuf> = OnceLock::new();

/// The data root the engine serves, for the hooks told from deep inside it; set once by `serve`.
pub fn set_data_root(root: &str) {
    if !root.is_empty() {
        let _ = DATA_ROOT.set(PathBuf::from(root));
    }
}

/// The data root [workspace] is under: the one `serve` set, else the store
/// that holds it (a helper process, such as the ask hook, has no other).
pub fn data_root_of(workspace: &Path) -> PathBuf {
    DATA_ROOT.get().cloned().unwrap_or_else(|| crate::db::place_of(workspace).0)
}

/// [plugin]'s name as its manifest gives it, else its id: what the
/// operator knows it by in Settings > Plugins.
pub fn plugin_name(data_root: &Path, plugin: &str) -> String {
    fs::read_to_string(data_root.join("plugins").join(plugin).join("plugin.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|m| m["name"].as_str().map(str::trim).filter(|n| !n.is_empty()).map(String::from))
        .unwrap_or_else(|| plugin.to_string())
}

fn capped(text: &str, most: usize) -> String {
    match text.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_string(),
    }
}

/// A gate's stop: which plugin, and why.
#[derive(Debug, PartialEq)]
pub struct Block {
    pub plugin: String,
    pub reason: String,
}

/// The first stop among [answers], by plugin id: an answer whose `block` is
/// a string with words. Anything else (no `block`, an empty or non-string
/// one, an answer that never came) stops nothing, so a mod can add a stop
/// but never take one away.
pub fn first_block(answers: &[(String, Value)]) -> Option<Block> {
    answers.iter().find_map(|(plugin, answer)| {
        let reason = answer.get("block")?.as_str()?.trim();
        (!reason.is_empty()).then(|| Block { plugin: plugin.clone(), reason: capped(reason, BLOCK_CHARS) })
    })
}

/// Asks the gate [hook] (`push.before`, `merge.before`): the stop the first
/// plugin to block puts, named as the operator knows it, or None to go on.
pub fn gate(data_root: &Path, hook: &str, payload: &Value, workspace_dir: &str) -> Option<String> {
    let block = first_block(&ask(data_root, hook, payload, workspace_dir))?;
    Some(blocked_words(&plugin_name(data_root, &block.plugin), &block.plugin, &block.reason))
}

/// A stop as the operator and agent read it: whose, and why.
pub fn blocked_words(name: &str, plugin: &str, reason: &str) -> String {
    format!("Stopped by a mod, {name} ({plugin}): {reason} Switch it off in Settings > Plugins to go on without it.")
}

/// [text] with each plugin's `prepend` from [answers] ahead of it, capped,
/// and marked with the plugin's id so the agent knows whose words they are.
pub fn with_prepends(text: &str, answers: &[(String, Value)]) -> String {
    let added: Vec<String> = answers
        .iter()
        .filter_map(|(plugin, answer)| {
            let said = answer.get("prepend")?.as_str()?.trim();
            (!said.is_empty()).then(|| format!("<mod-context from=\"{plugin}\">\n{}\n</mod-context>", capped(said, PREPEND_CHARS)))
        })
        .collect();
    if added.is_empty() {
        return text.to_string();
    }
    format!("{}\n\n{text}", added.join("\n\n"))
}

fn disabled(plugins: &Path) -> Vec<String> {
    fs::read_to_string(plugins.join("state.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["disabled"].as_array().cloned())
        .unwrap_or_default()
        .iter()
        .filter_map(|d| d.as_str().map(String::from))
        .collect()
}

/// The plugins that are on and subscribe to [hook], in id order.
pub fn subscribers(data_root: &Path, hook: &str) -> Vec<String> {
    let plugins = data_root.join("plugins");
    let Ok(entries) = fs::read_dir(&plugins) else { return Vec::new() };
    let off = disabled(&plugins);
    let mut ids: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter(|e| e.path().is_dir())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|id| !id.starts_with('.') && !off.contains(id))
        .filter(|id| {
            fs::read_to_string(plugins.join(id).join("plugin.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).is_some_and(|m| {
                m["id"].as_str() == Some(id.as_str())
                    && m["contributes"]["hooks"].as_array().is_some_and(|h| h.iter().any(|n| n.as_str() == Some(hook)))
            })
        })
        .collect();
    ids.sort();
    ids
}

fn write_atomically(path: &Path, text: &str) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path)
}

/// Tells every plugin subscribed to [hook] [payload], answers unread.
pub fn tell(data_root: &Path, hook: &str, payload: &Value, workspace_dir: &str) {
    let _ = ask(data_root, hook, payload, workspace_dir);
}

/// Whether [plugin] is on and lists [hook] in its manifest.
pub fn subscribed(data_root: &Path, plugin: &str, hook: &str) -> bool {
    subscribers(data_root, hook).iter().any(|p| p == plugin)
}

/// Asks every plugin subscribed to [hook] with [payload]; the answers that came in time, by plugin id, in id order.
pub fn ask(data_root: &Path, hook: &str, payload: &Value, workspace_dir: &str) -> Vec<(String, Value)> {
    ask_within(data_root, hook, payload, workspace_dir, WAIT)
}

fn ask_within(data_root: &Path, hook: &str, payload: &Value, workspace_dir: &str, wait: Duration) -> Vec<(String, Value)> {
    let plugins = subscribers(data_root, hook);
    if plugins.is_empty() {
        return Vec::new();
    }
    let inbox = data_root.join("plugin-inbox");
    if fs::create_dir_all(&inbox).is_err() {
        return Vec::new();
    }
    let stamp = chrono::Utc::now().timestamp_millis();
    let mut waiting: Vec<(String, PathBuf, PathBuf)> = Vec::new();
    for id in plugins {
        let rid = format!("h{stamp}-{}", crate::protocol::radix36(u64::from(rand::random::<u32>())));
        let request = json!({
            "plugin": id,
            "tool": "",
            "hook": hook,
            "arguments": payload,
            "context": { "workspaceDir": workspace_dir },
        });
        let request_file = inbox.join(format!("{rid}.request.json"));
        if write_atomically(&request_file, &request.to_string()).is_ok() {
            waiting.push((id, request_file, inbox.join(format!("{rid}.result.json"))));
        }
    }
    let mut answers: Vec<(String, Value)> = Vec::new();
    let deadline = Instant::now() + wait;
    while !waiting.is_empty() && Instant::now() < deadline {
        waiting.retain(|(id, _, result)| {
            let Some(found) = fs::read_to_string(result).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { return true };
            let _ = fs::remove_file(result);
            if found["isError"] != true {
                let answer = found["text"].as_str().and_then(|t| serde_json::from_str::<Value>(t).ok()).unwrap_or(Value::Null);
                if answer.is_object() {
                    answers.push((id.clone(), answer));
                }
            }
            false
        });
        if !waiting.is_empty() {
            std::thread::sleep(POLL);
        }
    }
    // Taken back unanswered.
    for (_, request, _) in waiting {
        let _ = fs::remove_file(request);
    }
    answers.sort_by(|a, b| a.0.cmp(&b.0));
    answers
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-plugin-hooks-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn install(root: &Path, id: &str, hooks: Value) {
        let dir = root.join("plugins").join(id);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("plugin.json"), json!({ "id": id, "contributes": { "hooks": hooks } }).to_string()).unwrap();
    }

    #[test]
    fn only_plugins_that_are_on_and_subscribe_are_asked() {
        let root = fresh("subscribers");
        install(&root, "b", json!(["thread.creating"]));
        install(&root, "a", json!(["thread.creating"]));
        install(&root, "c", json!([]));
        install(&root, "off", json!(["thread.creating"]));
        fs::write(root.join("plugins").join("state.json"), r#"{"disabled":["off"]}"#).unwrap();
        assert_eq!(subscribers(&root, THREAD_CREATING), vec!["a", "b"]);
    }

    #[test]
    fn an_answer_in_time_is_kept_and_a_late_one_is_taken_back() {
        let root = fresh("ask");
        install(&root, "picker", json!(["thread.creating"]));
        install(&root, "slow", json!(["thread.creating"]));
        let inbox = root.join("plugin-inbox");
        let answering = {
            let inbox = inbox.clone();
            std::thread::spawn(move || {
                for _ in 0..100 {
                    let found = fs::read_dir(&inbox).ok().into_iter().flatten().filter_map(|e| e.ok()).find(|e| {
                        let name = e.file_name().to_string_lossy().into_owned();
                        name.ends_with(".request.json") && fs::read_to_string(e.path()).unwrap_or_default().contains("\"picker\"")
                    });
                    if let Some(e) = found {
                        let name = e.file_name().to_string_lossy().replace(".request.json", ".result.json");
                        fs::write(inbox.join(name), json!({ "text": r#"{"repos":["api","web"]}"# }).to_string()).unwrap();
                        let _ = fs::remove_file(e.path());
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            })
        };
        let answers = ask_within(&root, THREAD_CREATING, &json!({}), "/ws", Duration::from_millis(600));
        answering.join().unwrap();
        assert_eq!(answers, vec![("picker".to_string(), json!({ "repos": ["api", "web"] }))]);
        let left: Vec<_> = fs::read_dir(&inbox).unwrap().filter_map(|e| e.ok()).collect();
        assert!(left.is_empty(), "the slow plugin's request is taken back");
    }

    /// Answers [plugin]'s first request in [inbox] with [result].
    fn answer_as(inbox: PathBuf, plugin: &'static str, result: Value) -> std::thread::JoinHandle<()> {
        std::thread::spawn(move || {
            for _ in 0..100 {
                let found = fs::read_dir(&inbox).ok().into_iter().flatten().filter_map(|e| e.ok()).find(|e| {
                    let name = e.file_name().to_string_lossy().into_owned();
                    name.ends_with(".request.json") && fs::read_to_string(e.path()).unwrap_or_default().contains(&format!("\"{plugin}\""))
                });
                if let Some(e) = found {
                    let name = e.file_name().to_string_lossy().replace(".request.json", ".result.json");
                    fs::write(inbox.join(name), result.to_string()).unwrap();
                    let _ = fs::remove_file(e.path());
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        })
    }

    #[test]
    fn a_gate_stops_only_on_a_block_in_time_and_a_throw_late_or_odd_answer_lets_it_go() {
        let root = fresh("gate");
        for id in ["a-thrower", "b-odd", "c-empty", "d-slow"] {
            install(&root, id, json!(["push.before"]));
        }
        let inbox = root.join("plugin-inbox");
        let answering = [
            answer_as(inbox.clone(), "a-thrower", json!({ "text": "boom", "isError": true })),
            answer_as(inbox.clone(), "b-odd", json!({ "text": r#"{"block":42}"# })),
            answer_as(inbox.clone(), "c-empty", json!({ "text": r#"{"block":"  "}"# })),
        ];
        let answers = ask_within(&root, PUSH_BEFORE, &json!({}), "/ws", Duration::from_millis(600));
        answering.into_iter().for_each(|h| h.join().unwrap());
        assert_eq!(first_block(&answers), None, "a throw, a non-string, an empty reason and a late answer stop nothing");

        install(&root, "e-guard", json!(["push.before"]));
        let answering = answer_as(inbox.clone(), "e-guard", json!({ "text": r#"{"block":"Release freeze until Monday."}"# }));
        let answers = ask_within(&root, PUSH_BEFORE, &json!({}), "/ws", Duration::from_millis(600));
        answering.join().unwrap();
        let block = first_block(&answers).expect("a reason in time stops it");
        assert_eq!(block, Block { plugin: "e-guard".into(), reason: "Release freeze until Monday.".into() });
        let long = json!({ "block": "x".repeat(BLOCK_CHARS + 50) });
        assert_eq!(first_block(&[("p".into(), long)]).unwrap().reason.chars().count(), BLOCK_CHARS + 1, "capped, with an ellipsis");
    }

    #[test]
    fn prepends_go_ahead_of_the_message_capped_and_marked_by_plugin() {
        let answers = vec![
            ("issues".to_string(), json!({ "prepend": "COM-1: Fix login" })),
            ("odd".to_string(), json!({ "prepend": 7 })),
            ("long".to_string(), json!({ "prepend": "y".repeat(PREPEND_CHARS + 10) })),
        ];
        let sent = with_prepends("Go", &answers);
        assert!(sent.starts_with("<mod-context from=\"issues\">\nCOM-1: Fix login\n</mod-context>\n\n<mod-context from=\"long\">"));
        assert!(sent.ends_with("</mod-context>\n\nGo"));
        assert!(!sent.contains("odd"), "a non-string prepend adds nothing");
        assert!(sent.contains(&format!("{}…", "y".repeat(PREPEND_CHARS))) && !sent.contains(&"y".repeat(PREPEND_CHARS + 1)));
        assert_eq!(with_prepends("Go", &[]), "Go");
    }
}
