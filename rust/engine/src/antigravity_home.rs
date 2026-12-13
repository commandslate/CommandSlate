// An Antigravity chat's own Gemini folder, as `grok_home` builds Grok's:
// `<thread dir>/agent-homes/antigravity/<thread id>`, given to `agy acp` as
// `--gemini-dir`, so the chat's conversations, settings and MCP config are
// its own and the operator's `~/.gemini` is left alone. The sign-in needs
// nothing in it: the token is in the keyring. MCP servers do not go in the home:
// ACP's `session/new` takes them, CommandSlateMCP over HTTP (or its relay
// over stdio) and the operator's own beside it.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::chat_mcp::{Server, SERVER_NAME};
use crate::threads::ChatTarget;

/// The folder `agy` keeps everything in under the operator's home.
pub const CONFIG_DIR: &str = ".gemini";

/// The flag that moves that folder.
pub const HOME_FLAG: &str = "--gemini-dir";

/// The CLI's own data folder inside it (`--app-data-dir`'s default).
const APP_DATA: &str = "antigravity-cli";

/// Sign-in files linked in: none. `agy` keeps its Google token in the
/// system keyring, which every folder shares; signed in, no credential file
/// appears under `~/.gemini`.
pub const SIGN_IN_FILES: [&str; 0] = [];

/// The agent's home directory for the thread agent's pane.
pub fn path(target: &ChatTarget) -> PathBuf {
    target.thread_dir.join("agent-homes").join("antigravity").join(&target.thread_id)
}

/// The operator's own `~/.gemini`, which every chat's folder is seeded from.
fn account_home() -> Option<PathBuf> {
    crate::harness_auth::user_home().map(|home| home.join(CONFIG_DIR))
}

/// Builds the chat's folder and returns it. [slot_home] is the account
/// slot's folder, else the operator's own is the sign-in it seeds from.
pub fn prepare(target: &ChatTarget, slot_home: Option<&Path>) -> Result<String, String> {
    let account = slot_home.map(Path::to_path_buf).or_else(account_home);
    prepare_from(target, account.as_deref())
}

fn prepare_from(target: &ChatTarget, account: Option<&Path>) -> Result<String, String> {
    let home = path(target);
    fs::create_dir_all(home.join(APP_DATA)).map_err(|e| e.to_string())?;
    if let Some(account) = account.filter(|account| *account != home) {
        crate::grok_home::link_sign_in_files(&home, account, &SIGN_IN_FILES);
    }
    Ok(home.to_string_lossy().into_owned())
}

/// Whether this folder has conversation [session]: the CLI keeps one as
/// `conversations/<id>.db` and `implicit/<id>.pb` in its data.
pub fn has_session(target: &ChatTarget, session: &str) -> bool {
    fn holds(dir: &Path, session: &str, depth: u8) -> bool {
        let Ok(entries) = fs::read_dir(dir) else {
            return false;
        };
        entries.flatten().any(|entry| {
            entry.file_name().to_string_lossy().contains(session) || (depth > 0 && entry.path().is_dir() && holds(&entry.path(), session, depth - 1))
        })
    }
    let data = path(target).join(APP_DATA);
    !session.is_empty() && ["conversations", "implicit"].iter().any(|dir| holds(&data.join(dir), session, 3))
}

/// ACP's `{name, value}` pairs for a JSON object of strings.
fn pairs(map: Option<&Value>) -> Value {
    let list: Vec<Value> = map
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(name, value)| json!({"name": name, "value": value.as_str().unwrap_or_default()}))
        .collect();
    Value::Array(list)
}

/// One server in ACP's `McpServer` shape from a Claude-shaped config:
/// `{type, url, headers}` for a remote one, `{command, args, env}` else.
fn acp_server(name: &str, config: &Value) -> Option<Value> {
    if let Some(url) = config.get("url").and_then(Value::as_str).filter(|u| !u.is_empty()) {
        let kind = match config.get("type").and_then(Value::as_str) {
            Some("sse") => "sse",
            _ => "http",
        };
        return Some(json!({"type": kind, "name": name, "url": url, "headers": pairs(config.get("headers"))}));
    }
    let command = config.get("command").and_then(Value::as_str).filter(|c| !c.is_empty())?;
    let args = config.get("args").cloned().filter(Value::is_array).unwrap_or_else(|| json!([]));
    Some(json!({"name": name, "command": command, "args": args, "env": pairs(config.get("env"))}))
}

/// `session/new`'s `mcpServers`: CommandSlateMCP, then the operator's own.
pub fn mcp_servers(server: Option<&Server>, own: &[crate::mcp_servers::Own]) -> Vec<Value> {
    let ours = server.and_then(|server| match server {
        Server::Host { port, token } => acp_server(
            SERVER_NAME,
            &json!({"type": "http", "url": format!("http://127.0.0.1:{port}/mcp"),
                    "headers": {"Authorization": format!("Bearer {token}")}}),
        ),
        Server::Relay { launch, environment } => {
            acp_server(SERVER_NAME, &json!({"command": launch.command, "args": launch.args, "env": Value::Object(environment.clone())}))
        }
    });
    let theirs = own.iter().filter(|o| o.id != SERVER_NAME).filter_map(|o| acp_server(&o.id, &o.config));
    ours.into_iter().chain(theirs).collect()
}

/// The `session/new` parameters for [cwd] with [others] beside it.
pub fn new_session_params(cwd: &str, others: &[String], servers: Vec<Value>) -> Value {
    let mut params = Map::new();
    params.insert("cwd".into(), json!(cwd));
    params.insert("mcpServers".into(), Value::Array(servers));
    if !others.is_empty() {
        params.insert("additionalDirectories".into(), json!(others));
    }
    Value::Object(params)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat_mcp::ServerLaunch;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("cs-agy-home-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn target(root: &Path) -> ChatTarget {
        ChatTarget { thread_id: "t-1".into(), thread_dir: root.join("thread"), provider: "antigravity".into() }
    }

    #[test]
    fn the_host_goes_over_http_and_the_relay_and_own_servers_over_their_own_shape() {
        let host = Server::Host { port: 4100, token: "tok".into() };
        let own = vec![
            crate::mcp_servers::Own { id: "gitlab".into(), config: json!({"type": "http", "url": "https://g/mcp"}), tool_seconds: None },
            crate::mcp_servers::Own {
                id: "pw".into(),
                config: json!({"command": "npx", "args": ["-y", "pw"], "env": {"A": "1"}}),
                tool_seconds: None,
            },
        ];
        let servers = mcp_servers(Some(&host), &own);
        assert_eq!(
            servers[0],
            json!({"type": "http", "name": "commandslate-mcp", "url": "http://127.0.0.1:4100/mcp",
                   "headers": [{"name": "Authorization", "value": "Bearer tok"}]})
        );
        assert_eq!(servers[1]["url"], "https://g/mcp");
        assert_eq!(servers[2], json!({"name": "pw", "command": "npx", "args": ["-y", "pw"], "env": [{"name": "A", "value": "1"}]}));
        let mut environment = Map::new();
        environment.insert("WORKSPACE_ROLE".into(), "director".into());
        let launch = ServerLaunch { command: "dart".into(), args: vec!["run".into()] };
        let relay = mcp_servers(Some(&Server::Relay { launch, environment }), &[]);
        assert_eq!(relay[0]["command"], "dart");
        assert_eq!(relay[0]["env"][0]["name"], "WORKSPACE_ROLE");
        assert!(mcp_servers(None, &[]).is_empty());
        let params = new_session_params("/w", &["/o".into()], Vec::new());
        assert_eq!(params, json!({"cwd": "/w", "mcpServers": [], "additionalDirectories": ["/o"]}));
    }

    #[test]
    fn a_home_is_the_chats_own_and_holds_its_conversations() {
        let root = scratch("home");
        let account = root.join("account");
        fs::create_dir_all(&account).unwrap();
        fs::write(account.join("settings.json"), "{}").unwrap();
        let target = target(&root);
        let home = PathBuf::from(prepare_from(&target, Some(&account)).unwrap());
        assert_eq!(home, root.join("thread").join("agent-homes").join("antigravity").join("t-1"));
        assert!(home.join(APP_DATA).is_dir());
        assert!(!home.join("settings.json").exists(), "the keyring signs it in; nothing is linked");

        assert!(!has_session(&target, "abc"));
        fs::create_dir_all(home.join(APP_DATA).join("implicit")).unwrap();
        fs::write(home.join(APP_DATA).join("implicit").join("abc.pb"), "").unwrap();
        assert!(has_session(&target, "abc"));
        fs::create_dir_all(home.join(APP_DATA).join("conversations")).unwrap();
        fs::write(home.join(APP_DATA).join("conversations").join("def.db"), "").unwrap();
        assert!(has_session(&target, "def"));
        let _ = fs::remove_dir_all(&root);
    }
}
