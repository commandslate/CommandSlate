// The deploy plugins' agent tools: `deploy_status`, `deploy_preview`, `deploy_logs` and
// `deploy_production` (which never deploys by itself: a thread's agent sends
// it to the engine's `thread.deploy`, which puts it on the operator's dialog
// when their own message asked for it and deploys merged main on their click;
// anywhere else it says the operator deploys). The targets' own work is the engine's `deploy*.rs`, shared
// with the operator's panel, which words a few messages for the panel;
// [dart_words] gives the agent-facing wording. Cloudflare's extra tools are here too: `cf_d1_query`, behind the
// same read-only gate, and the fleet map (`fleet.rs`).

/// Cloudflare's extra tool, answered here.
pub const D1_QUERY: &str = "cf_d1_query";

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{json_out, Answer};
use crate::deploy::{self as engine, Target, TARGETS};
use crate::deploy_cloudflare as cloudflare;
use crate::deploy_vercel as vercel;

pub const NAMES: [&str; 4] = ["deploy_status", "deploy_preview", "deploy_logs", "deploy_production"];

/// Off only when `WORKSPACE_DEPLOY_DISABLED` names it.
fn enabled(ctx: &Ctx, t: Target) -> bool {
    match ctx.env("WORKSPACE_DEPLOY_DISABLED").filter(|v| !v.is_empty()) {
        None => true,
        Some(off) => !off.split(',').map(str::trim).any(|id| id == t.id()),
    }
}

/// The enabled targets that claim any of [dirs].
pub fn targets_for(ctx: &Ctx, dirs: &[String]) -> Vec<Target> {
    TARGETS.into_iter().filter(|&t| enabled(ctx, t) && dirs.iter().any(|d| !d.is_empty() && t.claims(Path::new(d)))).collect()
}

/// The pane's own targets.
pub fn pane_targets(ctx: &Ctx) -> Vec<Target> {
    let mut dirs = vec![ctx.cwd().to_string(), ctx.workspace_root()];
    dirs.extend(ctx.folders());
    targets_for(ctx, &dirs)
}

/// The deploy tool schema for [name], or None with no targets.
pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    let targets = pane_targets(ctx);
    if targets.is_empty() {
        return None;
    }
    let names = targets.iter().map(|t| t.label()).collect::<Vec<_>>().join(" / ");
    let path = json!({
        "type": "string",
        "description": "The checkout to act on (or any folder inside it). Defaults to your current working directory - pass your worktree path if you are not sure that is where you are.",
    });
    let target = json!({
        "type": "string",
        "enum": targets.iter().map(|t| t.id()).collect::<Vec<_>>(),
        "description": "Which deploy target. Needed only when a repo deploys to more than one.",
    });
    let props = || json!({"path": path, "target": target});
    let named = |text: &str| text.replace("{{names}}", &names);
    let (description, schema) = match name {
        "deploy_status" => (named(&super::tools::prompt("deploy_status")), json!({"type": "object", "properties": props()})),
        "deploy_preview" => (named(&super::tools::prompt("deploy_preview")), json!({"type": "object", "properties": props()})),
        "deploy_logs" => {
            let mut p = props();
            p["lines"] = json!({"type": "integer", "description": "How many of the most recent lines (default 100)."});
            p["seconds"] = json!({
                "type": "integer",
                "description": "For a live capture, how long to listen (default 10, max 60). Make a request meanwhile to see logs.",
            });
            (named(&super::tools::prompt("deploy_logs")), json!({"type": "object", "properties": p}))
        }
        "deploy_production" => {
            let mut p = props();
            p["version"] = json!({
                "type": "string",
                "description": "The version on the default branch you checked (its package.json, Cargo.toml, pubspec or latest tag), shown on the operator's dialog.",
            });
            (super::tools::prompt("deploy_production"), json!({"type": "object", "properties": p}))
        }
        D1_QUERY if targets.contains(&Target::Cloudflare) => (
            super::tools::prompt(D1_QUERY),
            json!({
                "type": "object",
                "properties": {
                    "path": {"type": "string", "description": "The checkout (or a folder in it). Defaults to your working directory."},
                    "sql": {"type": "string", "description": "The SELECT to run."},
                    "database": {"type": "string", "description": "Binding or database name. Needed only when several D1 databases are bound."},
                    "local": {"type": "boolean", "description": "Query the local dev database instead of the remote one (default false)."},
                },
                "required": ["sql"],
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// How long `deploy_production` waits on the engine: the dialog's ten
/// minutes, then the build and upload.
const DEPLOY_TIMEOUT_MS: i64 = 30 * 60 * 1000;

/// ship1: a thread's own agent sends `deploy_production` to the engine as
/// `thread.deploy`, which shows the operator a dialog when their own message
/// asked for it and deploys merged main on their click. None for a pane with
/// no thread or no channel, which keeps the old answer.
fn ask_thread_deploy(ctx: &Ctx, t: Target, dir: &str, args: &Map<String, Value>) -> Option<Answer> {
    let id = super::tools::own_thread_record(ctx)?.get("id").and_then(Value::as_str).map(String::from)?;
    let channel = super::requests::pane_dir(ctx)?;
    let mut asked = Map::new();
    asked.insert("id".into(), json!(id));
    asked.insert("target".into(), json!(t.id()));
    asked.insert("path".into(), json!(dir));
    if let Some(v) = args.get("version").and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty()) {
        asked.insert("version".into(), json!(v));
    }
    let (status, text, data) = crate::slatectl::ask(&ctx.data_root(), &channel, "thread.deploy", asked, ctx.cwd(), DEPLOY_TIMEOUT_MS);
    let body = json!({"status": status, "summary": text, "data": Value::Object(data)});
    Some(if status == "ok" { Answer::Text(json_out(body)) } else { Answer::Failed(json_out(body)) })
}

/// The engine words a few messages for the panel; these are the
/// agent-facing ones.
fn dart_words(text: &str) -> String {
    let mut out = text.to_string();
    for (engine_says, dart_says) in [
        (
            "No wrangler.toml, wrangler.json or wrangler.jsonc here. Set one up from the Cloudflare deploy panel, or write one and review it.",
            "No wrangler.toml, wrangler.json or wrangler.jsonc here. Ask the operator to set one up from the Cloudflare panel, or write one and let them review it.",
        ),
        (
            "This repo is not linked to a Vercel project. Link it from the Vercel deploy panel.",
            "This repo is not linked to a Vercel project. The operator links it from the Vercel panel on the right rail.",
        ),
        ("Link it from the Vercel deploy panel first.", "Link it from the Vercel panel first."),
        ("Link it from the Vercel deploy panel.", "Link it from the Vercel panel."),
    ] {
        out = out.replace(engine_says, dart_says);
    }
    for t in TARGETS {
        out = out.replace(
            &format!("The operator connects it from the {} deploy panel.", t.label()),
            &format!("The operator connects it from the {} panel on the right rail.", t.label()),
        );
    }
    out
}

fn no_cli(t: Target) -> &'static str {
    match t {
        Target::Cloudflare => {
            "wrangler is not installed (or there is no node to run it). The operator installs it from the Cloudflare panel on the right rail."
        }
        Target::Vercel => {
            "The vercel CLI is not installed (or there is no node to run it). The operator installs it from the Vercel panel on the right rail."
        }
    }
}

/// A deploy record read and written back, `at` normalised.
fn record_json(raw: &Value) -> Option<(i64, Value)> {
    let m = raw.as_object()?;
    let target = m.get("target")?.as_str()?;
    let project = m.get("project")?.as_str()?;
    let at = m.get("at").map(|v| match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    })?;
    let (at_us, at_iso) = dart_utc(&at)?;
    let s = |k: &str| m.get(k).and_then(Value::as_str).map(String::from);
    let mut out = Map::new();
    out.insert("target".into(), json!(target));
    out.insert("project".into(), json!(project));
    out.insert("repo".into(), json!(s("repo").unwrap_or_else(|| project.to_string())));
    out.insert("repoPath".into(), json!(s("repoPath").unwrap_or_default()));
    out.insert("at".into(), json!(at_iso));
    for k in ["branch", "url", "aliasUrl"] {
        if let Some(v) = s(k) {
            out.insert(k.into(), json!(v));
        }
    }
    let targets: Vec<String> = m.get("targets").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
    if !targets.is_empty() {
        out.insert("targets".into(), json!(targets));
    }
    for k in ["versionId", "commit", "by", "pluginVersion"] {
        if let Some(v) = s(k) {
            out.insert(k.into(), json!(v));
        }
    }
    Some((at_us, Value::Object(out)))
}

/// [at] as microseconds, written back as UTC ISO 8601.
fn dart_utc(at: &str) -> Option<(i64, String)> {
    let ms = crate::questions::dart_time_ms(at)?;
    // Sub-millisecond digits: up to six are kept.
    let micros = at
        .split('.')
        .nth(1)
        .map(|f| f.trim_end_matches('Z').chars().take_while(char::is_ascii_digit).collect::<String>())
        .map(|d| format!("{d:0<6}")[3..6].parse::<i64>().unwrap_or(0))
        .unwrap_or(0);
    let us = ms * 1000 + micros;
    let t = chrono::DateTime::from_timestamp_micros(us)?;
    let base = t.format("%Y-%m-%dT%H:%M:%S").to_string();
    let sub = t.timestamp_subsec_micros();
    let (ms3, us3) = (sub / 1000, sub % 1000);
    let iso = if us3 == 0 { format!("{base}.{ms3:03}Z") } else { format!("{base}.{ms3:03}{us3:03}Z") };
    Some((us, iso))
}

/// A record as `toJson` writes it, with its time in microseconds for sorting.
type Timed = (i64, Value);

/// The previews and production lists.
fn records(workspace: &str) -> (Vec<Timed>, Vec<Timed>) {
    let raw: Value =
        fs::read_to_string(engine::records_file(Path::new(workspace))).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or(Value::Null);
    if !raw.is_object() {
        return (Vec::new(), Vec::new());
    }
    let list = |k: &str| raw.get(k).and_then(Value::as_array).into_iter().flatten().filter_map(record_json).collect::<Vec<_>>();
    (list("previews"), list("production"))
}

/// Saves the deploy records after a preview is added: every record
/// normalised, the unreadable ones dropped. The engine's own writer keeps the
/// older records as they are.
fn resave_records(workspace: &str) {
    let file = engine::records_file(Path::new(workspace));
    if !file.exists() {
        return;
    }
    let (previews, production) = records(workspace);
    let text = crate::protocol::dart_json_indented(&json!({
        "previews": previews.into_iter().map(|(_, r)| r).collect::<Vec<_>>(),
        "production": production.into_iter().map(|(_, r)| r).collect::<Vec<_>>(),
    }));
    let _ = crate::workspaces::write_file(&file, &text);
}

fn is_for(r: &Value, t: Target, project: &str) -> bool {
    r["target"] == t.id() && r["project"] == project
}

fn production_for(production: &[Timed], t: Target, project: &str) -> Option<Value> {
    production.iter().find(|(_, r)| is_for(r, t, project)).map(|(_, r)| r.clone())
}

fn account(t: Target, cli: &engine::Cli, dir: &Path) -> Value {
    let found = match t {
        Target::Cloudflare => cloudflare::account(cli, dir),
        Target::Vercel => vercel::account(cli, dir),
    };
    // `DeployAccount.toJson`: loggedIn, then who, detail and error when set.
    let mut out = Map::new();
    out.insert("loggedIn".into(), json!(found.get("loggedIn").and_then(Value::as_bool).unwrap_or(false)));
    for k in ["who", "detail", "error"] {
        if let Some(v) = found.get(k).and_then(Value::as_str) {
            out.insert(k.into(), json!(dart_words(v)));
        }
    }
    Value::Object(out)
}

fn status(t: Target, dir: &Path, previews: &[Timed], production: &[Timed]) -> Value {
    let cli = t.locate(dir);
    let d = t.detect(dir);
    let account = cli.as_ref().map(|c| account(t, c, dir));
    let project = d.as_ref().and_then(|d| d.project.clone());
    let mut out = Map::new();
    out.insert("target".into(), json!(t.id()));
    out.insert("plugin".into(), json!({"name": t.label(), "version": t.version()}));
    out.insert("cli".into(), cli.as_ref().map_or(Value::Null, |c| json!({"name": t.cli().bin, "source": c.source, "describe": c.describe()})));
    out.insert("account".into(), account.unwrap_or(Value::Null));
    out.insert("deploysAs".into(), d.as_ref().map_or(Value::Null, |d| json!(dart_words(&d.summary))));
    out.insert("project".into(), project.as_ref().map_or(Value::Null, |p| json!(p)));
    out.insert("details".into(), d.as_ref().map_or(Value::Null, |d| json!(d.details.iter().map(|s| dart_words(s)).collect::<Vec<_>>())));
    if let Some(problem) = d.as_ref().and_then(|d| d.problem.as_ref()) {
        out.insert("problem".into(), json!(dart_words(problem)));
    }
    if let Some(blocker) = d.as_ref().and_then(|d| d.preview_blocker.as_ref()) {
        out.insert("previewBlocker".into(), json!(dart_words(blocker)));
    }
    let latest: Vec<Value> = match &project {
        None => Vec::new(),
        Some(p) => {
            let mut mine: Vec<&Timed> = previews.iter().filter(|(_, r)| is_for(r, t, p)).collect();
            mine.sort_by_key(|r| std::cmp::Reverse(r.0));
            mine.into_iter().take(5).map(|(_, r)| r.clone()).collect()
        }
    };
    out.insert("latestPreviews".into(), json!(latest));
    out.insert("production".into(), project.as_deref().and_then(|p| production_for(production, t, p)).unwrap_or(Value::Null));
    Value::Object(out)
}

fn err(text: &str) -> Answer {
    Answer::Text(json_out(json!({"ok": false, "error": text})))
}

/// Answers the four deploy tools.
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let workspace = ctx.workspace_root_dir().to_string();
    let dir = match args.get("path").and_then(Value::as_str).map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => p.to_string(),
        None => ctx.cwd().to_string(),
    };
    if !Path::new(&dir).is_dir() {
        return err(&format!("No such folder: {dir}"));
    }
    let claiming = targets_for(ctx, std::slice::from_ref(&dir));
    if name == D1_QUERY && claiming.contains(&Target::Cloudflare) {
        return d1_query(&dir, args);
    }
    if super::fleet::NAMES.contains(&name) && claiming.contains(&Target::Cloudflare) {
        return super::fleet::call(name, args, &dir, &workspace, &ctx.folders(), ctx.cwd());
    }
    if claiming.is_empty() {
        let on: Vec<&str> = TARGETS.into_iter().filter(|&t| enabled(ctx, t)).map(|t| t.label()).collect();
        return err(&format!(
            "Nothing in {dir} deploys with a CommandSlate deploy plugin (enabled: {}). The operator sets one up from its panel on the right rail.",
            on.join(", ")
        ));
    }
    let targets = match args.get("target").and_then(Value::as_str).filter(|w| !w.is_empty()) {
        Some(wanted) => {
            let picked: Vec<Target> = claiming.iter().copied().filter(|t| t.id() == wanted).collect();
            if picked.is_empty() {
                let ids: Vec<&str> = claiming.iter().map(|t| t.id()).collect();
                return err(&format!("\"{wanted}\" does not deploy this repo. It deploys with: {}.", ids.join(", ")));
            }
            picked
        }
        None => claiming,
    };
    let path = PathBuf::from(&dir);
    let ws = PathBuf::from(&workspace);
    if name == "deploy_status" {
        let (previews, production) = records(&workspace);
        let facts = engine::facts(&path);
        let rows: Vec<Value> = targets.iter().map(|&t| status(t, &path, &previews, &production)).collect();
        return Answer::Text(json_out(json!({"branch": facts.branch, "commit": facts.commit, "targets": rows})));
    }
    if targets.len() > 1 {
        let ids: Vec<&str> = targets.iter().map(|t| t.id()).collect();
        return err(&format!("This repo deploys with more than one target; pass \"target\": {}.", ids.join(" or ")));
    }
    let t = targets[0];
    match name {
        "deploy_production" => {
            // A thread's agent asks the engine, which deploys on the operator's click when they asked for it.
            if let Some(asked) = ask_thread_deploy(ctx, t, &dir, args) {
                return asked;
            }
            let plan = t.plan_production(&path);
            let mut out = Map::new();
            out.insert("ok".into(), json!(false));
            out.insert("deployed".into(), json!(false));
            out.insert("humanOnly".into(), json!(true));
            out.insert("message".into(), json!(format!(
                "Nothing was deployed. Production deploys need the operator's click: once this branch is merged into local main, they choose \"Deploy to production\" from the Deploy menu (Source Control, or the merged diff card) or the {} panel. Tell them it is ready for that, and offer deploy_preview for a preview URL in the meantime.",
                t.label()
            )));
            out.insert("target".into(), json!(t.id()));
            out.insert("mainCheckout".into(), json!(plan.dir.to_string_lossy()));
            if let Some(b) = &plan.branch {
                out.insert("mainBranch".into(), json!(b));
            }
            out.insert("readyForProduction".into(), json!(plan.refusal.is_none()));
            if let Some(r) = &plan.refusal {
                out.insert("notReadyBecause".into(), json!(dart_words(r)));
            }
            Answer::Text(json_out(Value::Object(out)))
        }
        "deploy_preview" => {
            let outcome = match t.locate(&path) {
                None => engine::Outcome::no(no_cli(t)),
                Some(cli) => match t {
                    Target::Cloudflare => cloudflare::preview(&cli, &path, &ws, ctx.pane_id()),
                    Target::Vercel => vercel::preview(&cli, &path, &ws, ctx.pane_id()),
                },
            };
            if outcome.ok {
                resave_records(&workspace);
            }
            let mut out = Map::new();
            out.insert("ok".into(), json!(outcome.ok));
            out.insert("target".into(), json!(t.id()));
            out.insert("message".into(), json!(dart_words(&outcome.message)));
            if let Some(url) = &outcome.url {
                out.insert("previewUrl".into(), json!(url));
            }
            if let Some(log) = outcome.log.as_ref().filter(|_| !outcome.ok) {
                out.insert("log".into(), json!(log));
            }
            Answer::Text(json_out(Value::Object(out)))
        }
        "deploy_logs" => {
            let lines = match args.get("lines") {
                Some(Value::Number(n)) if n.is_i64() => n.as_i64().unwrap_or(100),
                _ => 100,
            }
            .clamp(1, 1000) as usize;
            let d = t.detect(&path);
            let Some(project) = d.as_ref().and_then(|d| d.project.clone()) else {
                let why = d.and_then(|d| d.problem).map(|p| dart_words(&p)).unwrap_or_else(|| format!("No {} to read logs for.", t.noun()));
                return err(&why);
            };
            let live = engine::log_file(&ws, t.id(), &project);
            let fresh = fs::metadata(&live)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|at| at.elapsed().ok())
                .is_some_and(|age| age < Duration::from_secs(30 * 60));
            if fresh {
                let text = fs::read_to_string(&live).unwrap_or_default();
                let all: Vec<&str> = dart_lines(&text);
                let from = all.len().saturating_sub(lines);
                return Answer::Text(json_out(json!({
                    "ok": true,
                    "target": t.id(),
                    "source": "the operator's live log stream",
                    "lines": all[from..],
                })));
            }
            let Some(cli) = t.locate(&path) else {
                return err(&format!("{} is not installed. The operator installs it from the {} panel.", t.cli().bin, t.label()));
            };
            let (_, production) = records(&workspace);
            let url = production_for(&production, t, &project).and_then(|r| r["url"].as_str().map(String::from));
            let seconds = match args.get("seconds") {
                Some(Value::Number(n)) if n.is_i64() => n.as_i64().unwrap_or(10),
                _ => 10,
            }
            .clamp(2, 60) as u64;
            let (at, cmd, env) = match t {
                Target::Cloudflare => cloudflare::logs_command(&path, &project),
                Target::Vercel => vercel::logs_command(&path, url.as_deref()),
            };
            let snap = engine::capture(&cli, &at, &cmd, &env, Duration::from_secs(seconds));
            let mut out = Map::new();
            out.insert("ok".into(), json!(snap.is_some()));
            out.insert("target".into(), json!(t.id()));
            out.insert("source".into(), json!("live capture"));
            let kept: Vec<String> = snap.as_ref().map_or(Vec::new(), |s| s[s.len().saturating_sub(lines)..].to_vec());
            out.insert("lines".into(), json!(kept));
            match &snap {
                None => {
                    out.insert("error".into(), json!(format!("Could not start {}.", t.cli().bin)));
                }
                Some(s) if s.is_empty() => {
                    out.insert("note".into(), json!("Nothing arrived while listening. Most platforms only log when the app gets a request."));
                }
                _ => {}
            }
            Answer::Text(json_out(Value::Object(out)))
        }
        // A target's extra tool asked of a repo that target does not claim.
        _ => err(&format!("Unknown tool {name}")),
    }
}

/// `d1ReadOnlyRefusal`'s write keywords.
const WRITES: [&str; 21] = [
    "INSERT",
    "UPDATE",
    "DELETE",
    "UPSERT",
    "CREATE",
    "DROP",
    "ALTER",
    "ATTACH",
    "DETACH",
    "PRAGMA",
    "VACUUM",
    "REINDEX",
    "ANALYZE",
    "BEGIN",
    "COMMIT",
    "ROLLBACK",
    "SAVEPOINT",
    "RELEASE",
    "TRUNCATE",
    "GRANT",
    "REVOKE",
];

/// `d1ReadOnlyRefusal`: why [sql] is not one plain read, or None.
fn d1_refusal(sql: &str) -> Option<String> {
    // Every token looked for is ASCII, so byte indexes match UTF-16 ones.
    let units: Vec<u16> = sql.encode_utf16().collect();
    let at = |i: usize| units.get(i).copied();
    let is = |i: usize, c: char| at(i) == Some(c as u16);
    let mut statements: Vec<Vec<String>> = vec![Vec::new()];
    let mut word: Vec<u16> = Vec::new();
    let mut unterminated = false;
    let end_word = |word: &mut Vec<u16>, statements: &mut Vec<Vec<String>>| {
        if !word.is_empty() {
            statements.last_mut().unwrap().push(String::from_utf16_lossy(word).to_uppercase());
            word.clear();
        }
    };
    let mut i = 0;
    while i < units.len() {
        let c = units[i];
        if is(i, '-') && is(i + 1, '-') {
            end_word(&mut word, &mut statements);
            while i < units.len() && units[i] != '\n' as u16 {
                i += 1;
            }
            continue;
        }
        if is(i, '/') && is(i + 1, '*') {
            end_word(&mut word, &mut statements);
            let end = (i + 2..units.len().saturating_sub(1)).find(|&j| is(j, '*') && is(j + 1, '/'));
            match end {
                Some(e) => {
                    i = e + 2;
                    continue;
                }
                None => {
                    unterminated = true;
                    break;
                }
            }
        }
        let close = match char::from_u32(c as u32) {
            Some('\'') => Some('\''),
            Some('"') => Some('"'),
            Some('`') => Some('`'),
            Some('[') => Some(']'),
            _ => None,
        };
        if let Some(close) = close {
            end_word(&mut word, &mut statements);
            let mut j = i + 1;
            let mut closed = false;
            while j < units.len() {
                if is(j, close) {
                    if close != ']' && is(j + 1, close) {
                        j += 2;
                        continue;
                    }
                    closed = true;
                    break;
                }
                j += 1;
            }
            if !closed {
                unterminated = true;
                break;
            }
            statements.last_mut().unwrap().push("?".into());
            i = j + 1;
            continue;
        }
        if is(i, ';') {
            end_word(&mut word, &mut statements);
            statements.push(Vec::new());
            i += 1;
            continue;
        }
        let wordy = char::from_u32(c as u32).is_some_and(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '$');
        if wordy {
            word.push(c);
        } else {
            end_word(&mut word, &mut statements);
        }
        i += 1;
    }
    end_word(&mut word, &mut statements);
    if unterminated {
        return Some("The query has an unterminated string or comment.".into());
    }
    let statements: Vec<&Vec<String>> = statements.iter().filter(|s| !s.is_empty()).collect();
    if statements.is_empty() {
        return Some("The query is empty.".into());
    }
    if statements.len() > 1 {
        return Some(format!("Only one statement is allowed; this has {}.", statements.len()));
    }
    let words = statements[0];
    let first = &words[0];
    if first != "SELECT" && first != "WITH" {
        return Some(format!(
            "Only SELECT queries are allowed (this starts with {first}). cf_d1_query is read-only: changing data is the operator's call, not an agent's."
        ));
    }
    for (i, w) in words.iter().enumerate() {
        if w == "REPLACE" && words.get(i + 1).is_some_and(|n| n == "INTO") {
            return Some("REPLACE INTO writes data; cf_d1_query is read-only.".into());
        }
        if WRITES.contains(&w.as_str()) {
            return Some(format!("{w} is not allowed; cf_d1_query is read-only."));
        }
    }
    None
}

/// `cf_d1_query`'s call: the read-only gate, the binding, `wrangler d1 execute`.
fn d1_query(dir: &str, args: &Map<String, Value>) -> Answer {
    let refuse = |text: String| Answer::Text(crate::protocol::dart_json(&json!({"ok": false, "error": text})));
    let Some(sql) = args.get("sql").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
        return refuse("\"sql\" is required.".into());
    };
    let database = args.get("database").and_then(Value::as_str).filter(|d| !d.is_empty());
    let remote = args.get("local") != Some(&Value::Bool(true));
    if let Some(why) = d1_refusal(sql) {
        return refuse(format!("Refused: {why}"));
    }
    let path = Path::new(dir);
    let Some(config) = cloudflare::Config::find(path) else {
        return refuse("No wrangler config here, so no D1 bindings.".into());
    };
    let Some(cli) = Target::Cloudflare.locate(path) else { return refuse(no_cli(Target::Cloudflare).into()) };
    // `D1Binding`: the binding, and `database_name` when the config gives one.
    let bindings: Vec<(String, Option<String>)> = config
        .raw
        .get("d1_databases")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|d| {
            let binding = d.get("binding")?.as_str()?.to_string();
            Some((binding, d.get("database_name").and_then(Value::as_str).map(String::from)))
        })
        .collect();
    let names = || bindings.iter().map(|(b, _)| b.as_str()).collect::<Vec<_>>().join(", ");
    let chosen = match database {
        Some(db) => match bindings.iter().rev().find(|(b, n)| b == db || n.as_deref() == Some(db)) {
            Some(found) => found.clone(),
            None => {
                let bound = if bindings.is_empty() { "none".to_string() } else { names() };
                return refuse(format!("No D1 database \"{db}\" is bound in {}. Bound: {bound}.", config.file_name()));
            }
        },
        None if bindings.len() == 1 => bindings[0].clone(),
        None if bindings.is_empty() => return refuse("This Worker binds no D1 database.".into()),
        None => return refuse(format!("This Worker binds several D1 databases; pass \"database\": {}.", names())),
    };
    let target = chosen.1.clone().unwrap_or(chosen.0.clone());
    let run = engine::run_cli(
        &cli,
        &config.directory(),
        &["d1", "execute", &target, if remote { "--remote" } else { "--local" }, "--json", "--command", sql],
        engine::RunOpts { timeout: Some(Duration::from_secs(120)), env: cloudflare::quiet_env(), ..Default::default() },
    );
    if !run.ok() {
        return refuse(dart_words(&Target::Cloudflare.explain(&run.text(), "The query failed.")));
    }
    let body = match run.stdout.find('[') {
        Some(start) => run.stdout[start..].trim().to_string(),
        None => run.text(),
    };
    let rows: Value = serde_json::from_str(&body).unwrap_or(Value::String(body));
    Answer::Text(json_out(json!({"ok": true, "result": rows})))
}

/// `LineSplitter`: lines without their endings, no empty last line.
fn dart_lines(text: &str) -> Vec<&str> {
    let mut out: Vec<&str> = text.split("\r\n").flat_map(|l| l.split(['\n', '\r'])).collect();
    if text.ends_with('\n') || text.ends_with('\r') {
        out.pop();
    }
    out
}
