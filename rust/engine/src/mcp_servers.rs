// The operator's own MCP servers (mcp1): the
// `mcp_servers` list in the workspace's `settings.json`, each entry in
// unknown keys kept. A chat the engine runs is given the enabled ones. No
// credential is read here: an entry that needs a secret is wired without it only where the app would, and left out otherwise.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::chat_mcp::{toml_str, SERVER_NAME};
use crate::wire::ERROR_BAD_REQUEST;
use crate::workspace_settings::{stored_key, update};
use crate::workspaces::WsError;

const KEY: &str = "mcp_servers";

const RESERVED: [&str; 3] = [SERVER_NAME, "ai-slate-orchestrator", "ai-board-orchestrator"];

/// Entries born from these tiles are never shown or wired.
const RETIRED: [&str; 6] = ["github", "slack", "gitlab-community", "postgres", "atlassian", "linear"];

/// The `startup_timeout_sec` a TOML-configured server gets.
const STARTUP_SECONDS: i64 = 90;

/// One catalogue tile.
pub struct Tile {
    pub id: &'static str,
    pub name: &'static str,
    pub blurb: &'static str,
    pub docs_url: &'static str,
    /// Local servers have a command; the rest a URL.
    pub command: Option<&'static str>,
    pub args: &'static [&'static str],
    pub env: &'static [(&'static str, &'static str)],
    pub url: Option<&'static str>,
    /// The URL's host slot and its default, for a self-managed host.
    pub host: Option<(&'static str, &'static str)>,
    pub oauth: bool,
    pub badge: Option<&'static str>,
    pub runtime: Option<&'static str>,
    pub claude_code_sign_in: bool,
    pub notes: &'static [&'static str],
}

const fn remote(id: &'static str, name: &'static str, url: &'static str) -> Tile {
    Tile {
        id,
        name,
        blurb: "",
        docs_url: "",
        command: None,
        args: &[],
        env: &[],
        url: Some(url),
        host: None,
        oauth: true,
        badge: None,
        runtime: None,
        claude_code_sign_in: false,
        notes: &[],
    }
}

const fn local(id: &'static str, name: &'static str, command: &'static str, args: &'static [&'static str]) -> Tile {
    Tile { command: Some(command), args, url: None, oauth: false, ..remote(id, name, "") }
}

/// The tiles the MCP servers manager offers. A new one is a `remote` or
/// `local` with its blurb, docs and notes; to pin it under + > Connectors in
/// the chat too, add it to `CONNECTORS` in
/// client/src/renderer/mcp/_lib/connectors.ts.
pub const CATALOG: &[Tile] = &[
    Tile {
        blurb: "Design files, components and dev resources.",
        docs_url: "https://developers.figma.com/docs/figma-mcp-server/",
        badge: Some("gated"),
        claude_code_sign_in: true,
        notes: &[
            "Figma allowlists MCP clients; Claude Code is allowlisted, so this signs in with Claude Code's own login from Claude chats and panes. Codex, Grok and Antigravity chats cannot sign it in.",
            "Alternative: the Figma desktop app serves http://127.0.0.1:3845/mcp locally (needs the app open and a Dev or Full seat on a paid plan, no sign-in).",
            "Also a one-click connector: + > Connectors > Figma in the chat.",
        ],
        ..remote("figma", "Figma", "https://mcp.figma.com/mcp")
    },
    Tile {
        blurb: "First-party GitLab server - issues, MRs, pipelines.",
        docs_url: "https://docs.gitlab.com/user/model_context_protocol/mcp_server/",
        host: Some(("{host}", "gitlab.com")),
        badge: Some("beta - needs Duo"),
        notes: &[
            "Beta. Needs GitLab 18.6+, GitLab Duo turned on for the group or instance, beta features enabled, and MCP access allowed by an admin.",
            "Without Duo this endpoint will refuse. There is a community GitLab server that works with a token instead; it is not offered here, because connecting it is not one click.",
        ],
        ..remote("gitlab", "GitLab", "https://{host}/api/v4/mcp")
    },
    Tile {
        blurb: "Errors, issues and performance data.",
        docs_url: "https://mcp.sentry.dev/",
        notes: &[
            "Sign in from the director chat - one button, your browser opens, done. Token alternative: an Authorization header with \"Sentry-Bearer <token>\" (Sentry's own scheme - not plain Bearer).",
            "Also a one-click connector: + > Connectors > Sentry in the chat.",
            "Self-hosted Sentry runs its own local server instead - add that one manually.",
        ],
        ..remote("sentry", "Sentry", "https://mcp.sentry.dev/mcp")
    },
    Tile {
        blurb: "Pages, databases and search.",
        docs_url: "https://developers.notion.com/docs/mcp",
        notes: &[
            "The hosted Notion server does not accept pasted tokens, so this one signs in through your browser - one button, you approve, done. To use a token instead you would run notion-mcp-server yourself and add it manually.",
        ],
        ..remote("notion", "Notion", "https://mcp.notion.com/mcp")
    },
    Tile {
        blurb: "Drive a real browser: navigate, click, screenshot.",
        docs_url: "https://github.com/microsoft/playwright-mcp",
        runtime: Some("node"),
        notes: &[
            "Runs locally on this machine; no account or sign-in involved.",
            "Also a one-click connector: + > Connectors > Playwright in the chat.",
        ],
        ..local("playwright", "Playwright", "npx", &["@playwright/mcp@latest"])
    },
    Tile {
        blurb: "Debug a live Chrome: console, network, performance traces and screenshots.",
        docs_url: "https://github.com/ChromeDevTools/chrome-devtools-mcp",
        env: &[("CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS", "true")],
        runtime: Some("node"),
        notes: &[
            "Runs locally; needs Node.js LTS and current stable Chrome on this machine. No account involved.",
            "Agents can see and change anything open in the Chrome it drives, so keep sensitive or personal sites out of that window.",
            "Google's usage statistics are turned off in this entry.",
        ],
        ..local("chrome-devtools", "Chrome DevTools", "npx", &["-y", "chrome-devtools-mcp@latest"])
    },
    Tile {
        blurb: "Up-to-date library docs for coding agents.",
        docs_url: "https://github.com/upstash/context7",
        oauth: false,
        notes: &[
            "Works without an account at lower rate limits. For higher limits, create a free key at context7.com/dashboard and edit the entry to add an Authorization header marked secret, value \"Bearer <key>\".",
            "Also a one-click connector: + > Connectors > Context7 in the chat.",
        ],
        ..remote("context7", "Context7", "https://mcp.context7.com/mcp")
    },
    Tile {
        blurb: "Search Cloudflare developer documentation.",
        docs_url: "https://developers.cloudflare.com/agents/model-context-protocol/cloudflare/servers-for-cloudflare/",
        oauth: false,
        notes: &[
            "No sign-in needed. For the rest of Cloudflare (Workers, bindings, logs and the whole API), Cloudflare points to its API server at https://mcp.cloudflare.com/mcp - add that one manually. Its older observability and bindings servers are deprecated.",
        ],
        ..remote("cloudflare-docs", "Cloudflare docs", "https://docs.mcp.cloudflare.com/mcp")
    },
    Tile {
        blurb: "Search Microsoft's official docs and code samples - Azure, .NET, Microsoft 365 and more.",
        docs_url: "https://learn.microsoft.com/training/support/mcp",
        oauth: false,
        notes: &["No sign-in needed, and free. Covers public documentation and code samples only - not training modules, learning paths or exams."],
        ..remote("microsoft-learn", "Microsoft Learn", "https://learn.microsoft.com/api/mcp")
    },
    Tile {
        blurb: "Svelte and SvelteKit docs, plus fixes for the code it reviews.",
        docs_url: "https://svelte.dev/docs/mcp/remote-setup",
        oauth: false,
        notes: &["No sign-in needed."],
        ..remote("svelte", "Svelte", "https://mcp.svelte.dev/mcp")
    },
    Tile {
        blurb: "Analyse, fix, test and look up Dart and Flutter code.",
        docs_url: "https://docs.flutter.dev/ai/mcp-server",
        notes: &["Runs locally with the Dart SDK (Flutter includes it); needs Dart 3.9 or later. No account involved."],
        ..local("dart", "Dart and Flutter", "dart", &["mcp-server"])
    },
    Tile {
        blurb: "Next.js docs, and live errors and routes from a running app.",
        docs_url: "https://github.com/vercel/next-devtools-mcp",
        runtime: Some("node"),
        notes: &["Runs locally; no account involved. The live tools need Next.js 16 or later with its dev server running."],
        ..local("next-devtools", "Next.js DevTools", "npx", &["-y", "next-devtools-mcp@latest"])
    },
    Tile {
        blurb: "Projects, deployments, logs and docs on Vercel.",
        docs_url: "https://vercel.com/docs/agent-resources/vercel-mcp",
        notes: &[
            "Signs in through your browser - one button, you approve, done.",
            "Vercel admits only clients it has approved: Claude Code and Codex are on its list. Other chats may be refused at sign-in.",
        ],
        ..remote("vercel", "Vercel", "https://mcp.vercel.com")
    },
    Tile {
        blurb: "Databases, migrations, edge functions and logs in your Supabase projects.",
        docs_url: "https://supabase.com/docs/guides/ai-tools/mcp",
        badge: Some("pre-1.0"),
        notes: &[
            "Signs in through your browser - one button, you approve, done.",
            "Without a project it reaches every project in your organisation. Edit the entry's URL to add ?project_ref=<ref> for one project, and read_only=true to keep agents to reads.",
            "Supabase advises a development project, not production data: agents can run SQL against whatever it reaches.",
        ],
        ..remote("supabase", "Supabase", "https://mcp.supabase.com/mcp")
    },
    Tile {
        blurb: "Payments, customers and subscriptions through the Stripe API, plus Stripe's docs.",
        docs_url: "https://docs.stripe.com/mcp",
        notes: &[
            "Signs in through your browser with OAuth, which Stripe recommends. Keep tool approval on: agents can change live payment data.",
            "From 11 January 2027 Stripe MCP refuses full-access secret keys and non-agent restricted keys. If you edited this entry to use a key, switch to an agent API key or back to OAuth before then.",
        ],
        ..remote("stripe", "Stripe", "https://mcp.stripe.com")
    },
    Tile {
        blurb: "Build and change 3D scenes in a running Blender.",
        docs_url: "https://github.com/ahujasid/blender-mcp",
        env: &[("DISABLE_TELEMETRY", "true")],
        runtime: Some("uv"),
        badge: Some("community"),
        notes: &[
            "Needs Blender 3.0 or later on this machine, with the Blender MCP add-on switched on.",
            "Also a one-click connector: + > Connectors > Blender in the chat.",
            "Community-built, not made by Blender. Agents can run any Python inside Blender with it, so save your work first.",
            "The add-on listens on localhost:9876 with no password. To reach another port or machine, edit the entry and set BLENDER_HOST and BLENDER_PORT.",
            "Its anonymous usage telemetry is turned off in this entry.",
        ],
        ..local("blender", "Blender", "uvx", &["mcp-for-blender"])
    },
];

fn tile(id: &str) -> Option<&'static Tile> {
    CATALOG.iter().find(|t| t.id == id)
}

fn text<'a>(entry: &'a Map<String, Value>, key: &str) -> Option<&'a str> {
    entry.get(key).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn retired(entry: &Map<String, Value>) -> bool {
    text(entry, "catalog_id").is_some_and(|id| RETIRED.contains(&id))
}

/// The stored entries with an id, retired ones left out.
fn entries(workspace: &Path) -> Result<Vec<Map<String, Value>>, WsError> {
    Ok(stored_key(workspace, KEY)?
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| v.as_object().cloned())
        .filter(|e| text(e, "id").is_some() && !retired(e))
        .collect())
}

fn transport(entry: &Map<String, Value>) -> &str {
    match text(entry, "transport") {
        Some(t @ ("http" | "sse")) => t,
        _ => "stdio",
    }
}

fn enabled(entry: &Map<String, Value>) -> bool {
    entry.get("enabled").and_then(Value::as_bool).unwrap_or(true)
}

fn has_secrets(entry: &Map<String, Value>) -> bool {
    entry.get("secrets").and_then(Value::as_array).is_some_and(|s| !s.is_empty())
}

/// Whether Claude Code's own login holds this server.
fn claude_code_signs_in(entry: &Map<String, Value>) -> bool {
    match text(entry, "sign_in_route") {
        Some(route) => route == "claude_code",
        None => CATALOG
            .iter()
            .any(|t| (text(entry, "catalog_id") == Some(t.id) || (t.url.is_some() && t.url == text(entry, "url"))) && t.claude_code_sign_in),
    }
}

fn wired_for(entry: &Map<String, Value>, provider: &str) -> bool {
    match entry.get("wiring") {
        Some(Value::Array(ids)) => ids.iter().any(|id| id.as_str() == Some(provider)),
        _ => true,
    }
}

fn same_scope(entry: &Map<String, Value>, id: &str, folder: Option<&str>) -> bool {
    text(entry, "id") == Some(id) && text(entry, "folder_key") == folder
}

fn summary(entry: &Map<String, Value>) -> Value {
    let pick = |key: &str| entry.get(key).cloned().unwrap_or(Value::Null);
    json!({
        "id": pick("id"),
        "name": text(entry, "display_name").or(text(entry, "id")),
        "transport": transport(entry),
        "command": pick("command"),
        "args": entry.get("args").cloned().unwrap_or(json!([])),
        "env": entry.get("env").cloned().unwrap_or(json!({})),
        "url": pick("url"),
        "headers": entry.get("headers").cloned().unwrap_or(json!({})),
        "enabled": enabled(entry),
        "folderKey": pick("folder_key"),
        "catalogId": pick("catalog_id"),
        "wiring": entry.get("wiring").cloned().unwrap_or(json!("all")),
        "hasSecrets": has_secrets(entry),
        "claudeCodeSignIn": claude_code_signs_in(entry),
    })
}

fn tile_json(t: &Tile) -> Value {
    json!({
        "id": t.id,
        "name": t.name,
        "blurb": t.blurb,
        "docsUrl": t.docs_url,
        "transport": if t.command.is_some() { "stdio" } else { "http" },
        "command": t.command,
        "args": t.args,
        "url": t.url,
        "hostSlot": t.host.map(|(slot, _)| slot),
        "defaultHost": t.host.map(|(_, host)| host),
        "signIn": t.oauth,
        "badge": t.badge,
        "runtime": t.runtime,
        "notes": t.notes,
    })
}

fn reply(list: &[Map<String, Value>]) -> Value {
    json!({
        "type": "mcpServers",
        "servers": list.iter().map(summary).collect::<Vec<_>>(),
        "catalog": CATALOG.iter().map(tile_json).collect::<Vec<_>>(),
    })
}

/// The `mcpServers` answer: the workspace's servers and the catalogue.
pub fn list(workspace: &Path) -> Result<Value, WsError> {
    Ok(reply(&entries(workspace)?))
}

fn bad(why: impl Into<String>) -> WsError {
    (ERROR_BAD_REQUEST, why.into())
}

/// Checks a server id, less the duplicate check.
fn check_id(id: &str) -> Result<(), WsError> {
    if id.is_empty() {
        return Err(bad("An id is required."));
    }
    if !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err(bad("Use lowercase letters, digits and hyphens only."));
    }
    if RESERVED.contains(&id) {
        return Err(bad("This name is reserved for the built-in board server."));
    }
    Ok(())
}

/// The stored list changed by [change], then answered whole. Retired entries
/// stay on disk as they are: the app removes them with their secrets.
fn change(workspace: &Path, change: impl FnOnce(&mut Vec<Value>) -> Result<(), WsError>) -> Result<Value, WsError> {
    update(workspace, |all| {
        let mut list = all.get(KEY).and_then(Value::as_array).cloned().unwrap_or_default();
        change(&mut list)?;
        all.insert(KEY.into(), Value::Array(list));
        Ok(())
    })?;
    list(workspace)
}

fn index_of(list: &[Value], id: &str, folder: Option<&str>) -> Option<usize> {
    list.iter().position(|v| v.as_object().is_some_and(|e| same_scope(e, id, folder)))
}

/// `McpCatalogEntry.buildEntry`, upserted; an entry already there for this
/// tile is switched on and keeps everything else.
pub fn add_from_catalog(workspace: &Path, catalog_id: &str, host: Option<&str>, folder: Option<&str>) -> Result<Value, WsError> {
    let t = tile(catalog_id).ok_or_else(|| bad(format!("no catalogue entry {catalog_id}")))?;
    let url = t.url.map(|url| match t.host {
        Some((slot, default)) => {
            let host = host.map(str::trim).filter(|h| !h.is_empty()).unwrap_or(default);
            url.replace(slot, host)
        }
        None => url.to_string(),
    });
    let mut entry = Map::new();
    entry.insert("id".into(), json!(t.id));
    entry.insert("display_name".into(), json!(t.name));
    entry.insert("transport".into(), json!(if t.command.is_some() { "stdio" } else { "http" }));
    if let Some(command) = t.command {
        entry.insert("command".into(), json!(command));
    }
    if !t.args.is_empty() {
        entry.insert("args".into(), json!(t.args));
    }
    if !t.env.is_empty() {
        let env: Map<String, Value> = t.env.iter().map(|(k, v)| (k.to_string(), json!(v))).collect();
        entry.insert("env".into(), Value::Object(env));
    }
    if let Some(url) = url {
        entry.insert("url".into(), json!(url));
    }
    entry.insert("auth_mode".into(), json!(if t.oauth { "oauthClient" } else { "none" }));
    entry.insert("enabled".into(), json!(true));
    if let Some(folder) = folder {
        entry.insert("folder_key".into(), json!(folder));
    }
    entry.insert("catalog_id".into(), json!(t.id));
    entry.insert("wiring".into(), json!("all"));
    entry.insert("bridge_remote".into(), json!(true));
    change(workspace, |list| {
        match index_of(list, t.id, folder) {
            Some(i) => {
                if let Some(old) = list[i].as_object_mut() {
                    old.insert("enabled".into(), json!(true));
                }
            }
            None => list.push(Value::Object(entry)),
        }
        Ok(())
    })
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value.and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_string).collect()
}

fn string_map(value: Option<&Value>) -> Map<String, Value> {
    value
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(k, v)| !k.is_empty() && v.is_string())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

/// A server the operator typed in, or a change to one: [fields] names
/// `serverId` (a request's `id` is the wire's own), `name`, `transport`, `command`, `args`, `env`, `url`, `headers` and
/// `wiring`. A new one (`isNew`) must not take an id already in its scope;
/// an edit keeps every key it does not name, secrets among them.
pub fn save(workspace: &Path, fields: &Map<String, Value>) -> Result<Value, WsError> {
    let id = fields.get("serverId").and_then(Value::as_str).unwrap_or_default().trim().to_string();
    check_id(&id)?;
    let folder = fields.get("folderKey").and_then(Value::as_str).filter(|f| !f.is_empty()).map(str::to_string);
    let is_new = fields.get("isNew").and_then(Value::as_bool).unwrap_or(false);
    let kind = match fields.get("transport").and_then(Value::as_str) {
        Some("http") => "http",
        Some("sse") => "sse",
        _ => "stdio",
    };
    let command = fields.get("command").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    let url = fields.get("url").and_then(Value::as_str).map(str::trim).unwrap_or_default().to_string();
    if kind == "stdio" && command.is_empty() {
        return Err(bad("A command is required."));
    }
    if kind != "stdio" && !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err(bad("Enter an http or https URL."));
    }
    let name = fields.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&id).to_string();
    change(workspace, |list| {
        let at = index_of(list, &id, folder.as_deref());
        if is_new && at.is_some() {
            return Err(bad("A server with this id already exists in this scope."));
        }
        let mut entry = at.and_then(|i| list[i].as_object().cloned()).unwrap_or_default();
        entry.insert("id".into(), json!(id));
        entry.insert("display_name".into(), json!(name));
        entry.insert("transport".into(), json!(kind));
        for key in ["command", "args", "env", "url", "headers"] {
            entry.remove(key);
        }
        if kind == "stdio" {
            entry.insert("command".into(), json!(command));
            let args = strings(fields.get("args"));
            if !args.is_empty() {
                entry.insert("args".into(), json!(args));
            }
            let env = string_map(fields.get("env"));
            if !env.is_empty() {
                entry.insert("env".into(), Value::Object(env));
            }
        } else {
            entry.insert("url".into(), json!(url));
            let headers = string_map(fields.get("headers"));
            if !headers.is_empty() {
                entry.insert("headers".into(), Value::Object(headers));
            }
        }
        entry.entry("auth_mode").or_insert(json!(if kind == "stdio" { "none" } else { "oauthClient" }));
        entry.entry("enabled").or_insert(json!(true));
        entry.entry("bridge_remote").or_insert(json!(true));
        match fields.get("wiring") {
            Some(Value::Array(ids)) => {
                let mut ids = strings(Some(&Value::Array(ids.clone())));
                ids.sort();
                entry.insert("wiring".into(), json!(ids));
            }
            Some(_) => {
                entry.insert("wiring".into(), json!("all"));
            }
            None => {
                entry.entry("wiring").or_insert(json!("all"));
            }
        }
        if let Some(folder) = &folder {
            entry.insert("folder_key".into(), json!(folder));
        }
        match at {
            Some(i) => list[i] = Value::Object(entry),
            None => list.push(Value::Object(entry)),
        }
        Ok(())
    })
}

/// Switches one server on or off.
pub fn set_enabled(workspace: &Path, id: &str, folder: Option<&str>, on: bool) -> Result<Value, WsError> {
    change(workspace, |list| {
        let i = index_of(list, id, folder).ok_or_else(|| bad(format!("no server {id}")))?;
        if let Some(entry) = list[i].as_object_mut() {
            entry.insert("enabled".into(), json!(on));
        }
        Ok(())
    })
}

/// Takes one server out. A token the app keeps for it stays in the app's
/// secure storage, which is not the engine's to open.
pub fn remove(workspace: &Path, id: &str, folder: Option<&str>) -> Result<Value, WsError> {
    change(workspace, |list| {
        let i = index_of(list, id, folder).ok_or_else(|| bad(format!("no server {id}")))?;
        list.remove(i);
        Ok(())
    })
}

/// One server a chat is given, in Claude Code's `mcpServers` shape.
#[derive(Clone, Debug, PartialEq)]
pub struct Own {
    pub id: String,
    pub config: Value,
    pub tool_seconds: Option<i64>,
}

pub fn folder_key(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') {
        s.pop();
    }
    s.to_lowercase()
}

/// An entry in Claude's config shape, secrets by reference only.
fn claude_shape(entry: &Map<String, Value>) -> Value {
    let mut out = Map::new();
    if transport(entry) == "stdio" {
        out.insert("command".into(), json!(text(entry, "command").unwrap_or_default()));
        let args = strings(entry.get("args"));
        if !args.is_empty() {
            out.insert("args".into(), json!(args));
        }
        let env = string_map(entry.get("env"));
        if !env.is_empty() {
            out.insert("env".into(), Value::Object(env));
        }
    } else {
        out.insert("type".into(), json!(transport(entry)));
        out.insert("url".into(), json!(text(entry, "url").unwrap_or_default()));
        let headers = string_map(entry.get("headers"));
        if !headers.is_empty() {
            out.insert("headers".into(), Value::Object(headers));
        }
    }
    Value::Object(out)
}

/// The servers a chat on [provider] is given
/// working in [folder] (None: the workspace's own scope only). [toml] is
/// Codex and Grok, whose config has no remote shape; Antigravity takes a
/// remote one as is, in ACP's `session/new`, and Slate in Claude Code's file. With no secret value at hand,
/// an entry that names one is wired only on Claude Code when the CLI signs
/// it in itself, and then without the reference.
pub fn for_chat(workspace: &Path, folder: Option<&str>, provider: &str) -> Vec<Own> {
    let toml = !matches!(provider, "claude" | "antigravity" | "slate");
    let all = entries(workspace).unwrap_or_default();
    let key = folder.map(folder_key);
    let mut seen = std::collections::HashSet::new();
    let scoped = all.iter().filter(|e| key.is_some() && text(e, "folder_key") == key.as_deref());
    let shared = all.iter().filter(|e| text(e, "folder_key").is_none());
    let mut out = Vec::new();
    for entry in scoped.chain(shared) {
        let id = text(entry, "id").unwrap_or_default();
        if !enabled(entry) || RESERVED.contains(&id) || !seen.insert(id.to_string()) {
            continue;
        }
        if !wired_for(entry, provider) {
            continue;
        }
        if provider == "claude" && text(entry, "claude_name").is_some() && claude_code_signs_in(entry) {
            continue;
        }
        let remote = transport(entry) != "stdio";
        let bridged = entry.get("bridge_remote").and_then(Value::as_bool).unwrap_or(true);
        if remote && !bridged && toml {
            continue;
        }
        if has_secrets(entry) && (provider != "claude" || text(entry, "auth_mode") != Some("oauthClient")) {
            continue;
        }
        let tool_seconds = entry.get("tool_timeout_sec").and_then(Value::as_i64).filter(|s| *s >= 1);
        out.push(Own { id: id.to_string(), config: claude_shape(entry), tool_seconds });
    }
    out
}

/// A launch's command, its arguments and its environment.
type Launch = (String, Vec<String>, Vec<(String, String)>);

/// A URL server as `npx -y mcp-remote`, its headers
/// in variables so no value is on the command line.
fn toml_launch(config: &Value) -> Option<Launch> {
    let get = |key: &str| config.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    let pairs = |key: &str| -> Vec<(String, String)> {
        config.get(key).and_then(Value::as_object).into_iter().flatten().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()
    };
    if let Some(command) = get("command") {
        return Some((command.to_string(), strings(config.get("args")), pairs("env")));
    }
    let url = get("url")?;
    let mut args: Vec<String> = vec!["-y".into(), "mcp-remote".into(), url.into()];
    let mut env = Vec::new();
    for (i, (name, value)) in pairs("headers").into_iter().enumerate() {
        let var = format!("CS_MCP_HDR{i}");
        args.extend(["--header".into(), format!("{name}:${{{var}}}")]);
        env.push((var, value));
    }
    if get("type") == Some("sse") {
        args.extend(["--transport".into(), "sse-only".into()]);
    }
    if cfg!(windows) {
        args.splice(0..0, ["/c".to_string(), "npx".to_string()]);
        return Some(("cmd".into(), args, env));
    }
    Some(("npx".into(), args, env))
}

fn toml_args(args: &[String]) -> String {
    args.iter().map(|a| toml_str(a)).collect::<Vec<_>>().join(", ")
}

/// Codex's `-c mcp_servers.<id>={ … }` for each server.
pub fn codex_overrides(own: &[Own]) -> Vec<String> {
    let mut out = Vec::new();
    for server in own {
        let Some((command, args, env)) = toml_launch(&server.config) else {
            continue;
        };
        let mut table = format!("command = {}, args = [{}]", toml_str(&command), toml_args(&args));
        if !env.is_empty() {
            let pairs: Vec<String> = env.iter().map(|(k, v)| format!("{} = {}", toml_str(k), toml_str(v))).collect();
            table.push_str(&format!(", env = {{ {} }}", pairs.join(", ")));
        }
        table.push_str(&format!(", startup_timeout_sec = {STARTUP_SECONDS}"));
        if let Some(seconds) = server.tool_seconds {
            table.push_str(&format!(", tool_timeout_sec = {seconds}"));
        }
        out.extend(["-c".to_string(), format!("mcp_servers.{}={{ {table} }}", server.id)]);
    }
    out
}

/// The `config.toml` tables for each server.
pub fn toml_tables(own: &[Own]) -> String {
    let mut out = String::new();
    for server in own {
        let Some((command, args, env)) = toml_launch(&server.config) else {
            continue;
        };
        out.push_str(&format!("[mcp_servers.{}]\ncommand = {}\n", server.id, toml_str(&command)));
        if !args.is_empty() {
            out.push_str(&format!("args = [{}]\n", toml_args(&args)));
        }
        out.push_str(&format!("startup_timeout_sec = {STARTUP_SECONDS}\n"));
        if let Some(seconds) = server.tool_seconds {
            out.push_str(&format!("tool_timeout_sec = {seconds}\n"));
        }
        if !env.is_empty() {
            out.push_str(&format!("[mcp_servers.{}.env]\n", server.id));
            for (k, v) in env {
                out.push_str(&format!("{} = {}\n", toml_str(&k), toml_str(&v)));
            }
        }
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-engine-mcp-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn every_tile_is_unique_documented_and_adds_in_its_transports_shape() {
        let dir = scratch("every-tile");
        let mut ids = std::collections::HashSet::new();
        for t in CATALOG {
            assert!(ids.insert(t.id), "{} is in the catalogue twice", t.id);
            assert!(check_id(t.id).is_ok() && !RETIRED.contains(&t.id), "{} cannot be a tile id", t.id);
            assert!(!t.blurb.is_empty() && t.docs_url.starts_with("https://") && !t.notes.is_empty(), "{} needs a blurb, docs and notes", t.id);
            assert_ne!(t.command.is_some(), t.url.is_some(), "{} needs a command or a URL, not both", t.id);

            add_from_catalog(&dir, t.id, None, None).unwrap();
            let stored = stored_key(&dir, KEY).unwrap().unwrap();
            let entry = stored.as_array().unwrap().iter().find(|e| e["id"] == t.id).unwrap();
            assert_eq!(entry["catalog_id"], t.id);
            assert_eq!(entry["enabled"], true);
            match (t.command, t.url) {
                (Some(command), _) => {
                    assert_eq!(entry["transport"], "stdio");
                    assert_eq!(entry["command"], command);
                    assert_eq!(strings(entry.get("args")), t.args);
                }
                (None, Some(url)) => {
                    assert_eq!(entry["transport"], "http");
                    let url = t.host.map_or(url.to_string(), |(slot, host)| url.replace(slot, host));
                    assert_eq!(entry["url"], url);
                    assert_eq!(entry["auth_mode"], if t.oauth { "oauthClient" } else { "none" });
                }
                (None, None) => unreachable!(),
            }
        }
        assert_eq!(for_chat(&dir, None, "claude").len(), CATALOG.len(), "every tile added is wired to a Claude chat");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_new_remote_and_a_new_local_tile_add_and_wire() {
        let dir = scratch("new-tiles");
        add_from_catalog(&dir, "supabase", None, None).unwrap();
        add_from_catalog(&dir, "chrome-devtools", None, None).unwrap();
        let stored = stored_key(&dir, KEY).unwrap().unwrap();
        assert_eq!(stored[0]["transport"], "http");
        assert_eq!(stored[0]["url"], "https://mcp.supabase.com/mcp");
        assert_eq!(stored[0]["auth_mode"], "oauthClient");
        assert_eq!(stored[1]["transport"], "stdio");
        assert_eq!(stored[1]["command"], "npx");
        assert_eq!(stored[1]["args"], json!(["-y", "chrome-devtools-mcp@latest"]));
        assert_eq!(stored[1]["env"], json!({"CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS": "true"}));

        let claude = for_chat(&dir, None, "claude");
        assert_eq!(claude[0].config, json!({"type": "http", "url": "https://mcp.supabase.com/mcp"}));
        let codex = codex_overrides(&for_chat(&dir, None, "codex"));
        assert!(codex[1].starts_with("mcp_servers.supabase={ command = "));
        assert!(codex[1].contains("\"mcp-remote\", \"https://mcp.supabase.com/mcp\""));
        assert!(codex[3].starts_with("mcp_servers.chrome-devtools={ command = \"npx\", args = [\"-y\", \"chrome-devtools-mcp@latest\"]"));
        assert!(codex[3].contains("env = { \"CHROME_DEVTOOLS_MCP_NO_USAGE_STATISTICS\" = \"true\" }"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_tile_is_stored_in_the_apps_shape_and_wired_per_provider() {
        let dir = scratch("tile");
        std::fs::write(
            dir.join("settings.json"),
            r#"{"diff_base":"local","mcp_servers":[{"id":"old","catalog_id":"github","enabled":true},
               {"id":"keyed","transport":"http","url":"https://x/mcp","auth_mode":"secret",
                "secrets":[{"target":"header","name":"Authorization"}],"enabled":true}]}"#,
        )
        .unwrap();
        let listed = add_from_catalog(&dir, "gitlab", Some("git.example.com"), None).unwrap();
        let ids: Vec<&str> = listed["servers"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect();
        assert_eq!(ids, ["keyed", "gitlab"]);
        let stored = stored_key(&dir, KEY).unwrap().unwrap();
        assert_eq!(stored[2]["url"], "https://git.example.com/api/v4/mcp");
        assert_eq!(stored[2]["auth_mode"], "oauthClient");
        assert_eq!(stored_key(&dir, "diff_base").unwrap().unwrap(), "local");

        add_from_catalog(&dir, "playwright", None, None).unwrap();
        let claude = for_chat(&dir, None, "claude");
        assert_eq!(claude.iter().map(|o| o.id.as_str()).collect::<Vec<_>>(), ["gitlab", "playwright"]);
        let codex = codex_overrides(&for_chat(&dir, None, "codex"));
        assert!(codex[1].starts_with("mcp_servers.gitlab={ command = \"npx\", args = [\"-y\", \"mcp-remote\""));
        assert!(codex[3].contains("\"@playwright/mcp@latest\""));

        set_enabled(&dir, "gitlab", None, false).unwrap();
        assert_eq!(for_chat(&dir, None, "grok").len(), 1);
        assert_eq!(for_chat(&dir, None, "antigravity").len(), 1);
        remove(&dir, "playwright", None).unwrap();
        assert!(for_chat(&dir, None, "grok").is_empty());
        assert!(save(&dir, &json!({"serverId": "commandslate-mcp", "command": "x"}).as_object().unwrap().clone()).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
