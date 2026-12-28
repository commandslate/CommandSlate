//! How much of each harness's plan limit is used, as the harness itself
//! says it: Claude Code from
//! `claude -p '/usage'`, Codex from the newest rollout's last `token_count`
//! event, Grok from its terminal app's billing log line, Antigravity from
//! `agy usage --json`. A harness with no
//! figure says why, and never reads as zero. Nothing here reads a
//! credential: a sign-in is told by its file being there.
//!
//! Each figure is the account the workspace in front resolves to (its pin,
//! else the default, else the system account), read from that account's
//! home, so switching workspace switches the figures with it.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::harness_accounts::{Accounts, AMBIENT};
use crate::providers::{self, Provider};

/// The CLI cold-starts a runtime, so it is given a while.
const CLI_TIMEOUT: Duration = Duration::from_secs(30);
const TAIL_BYTES: u64 = 512 * 1024;
/// Grok's log is one file for everything it does, so the line can be far back.
const GROK_TAIL_BYTES: u64 = 64 * 1024 * 1024;
const GROK_MARKER: &str = "billing: fetched credits config";

/// How long a figure is served before it is read again: a spawn is dear, a
/// local file is not. A read that gave no figure is tried again sooner.
fn keep_for(provider: &str, known: bool) -> Duration {
    let keep = match provider {
        "claude" => Duration::from_secs(180),
        "grok" | "antigravity" | "muse" => Duration::from_secs(300),
        _ => Duration::from_secs(90),
    };
    if known {
        keep
    } else {
        keep.min(Duration::from_secs(60))
    }
}

/// The figures read last, per harness and account, so a client may ask as
/// often as it likes and a workspace switch back finds its figure kept.
#[derive(Default)]
pub struct Cache {
    read: HashMap<(&'static str, String), (Instant, Value)>,
}

impl Cache {
    /// The `harnessUsage` reply: one entry per harness that is installed
    /// and signed in on the account [workspace] resolves to. `refresh`
    /// reads every one again.
    pub fn reply(&mut self, refresh: bool, now_ms: i64, data_root: &Path, workspace: Option<&Path>) -> Value {
        let mut harnesses = Vec::new();
        for provider in providers::ALL {
            let account = account(provider.id, data_root, workspace);
            if !provider.installed() || !signed_in(provider.id, &account) {
                self.read.remove(&(provider.id, account.slot));
                continue;
            }
            let key = (provider.id, account.slot.clone());
            let fresh = self.read.get(&key).is_some_and(|(at, v)| at.elapsed() < keep_for(provider.id, v["known"] != json!(false)));
            if refresh || !fresh {
                self.read.insert(key.clone(), (Instant::now(), read(provider, &account, now_ms)));
            }
            harnesses.push(self.read[&key].1.clone());
        }
        json!({ "type": "harnessUsage", "harnesses": harnesses })
    }
}

/// The account a figure is read from: its slot, the variables a CLI run on
/// it takes, and the home its files are in.
#[derive(Debug, PartialEq)]
struct Account {
    slot: String,
    env: Vec<(String, String)>,
    home: Option<PathBuf>,
}

/// The account [workspace] resolves to for [provider], as a chat started
/// there without a thread pin would run on. The system account keeps the
/// CLI's own home, its variable honoured.
fn account(provider: &str, data_root: &Path, workspace: Option<&Path>) -> Account {
    let own_home = || match provider {
        "codex" => cli_home("CODEX_HOME", ".codex"),
        "grok" => cli_home("GROK_HOME", ".grok"),
        _ => None,
    };
    let ambient = || Account { slot: AMBIENT.into(), env: Vec::new(), home: own_home() };
    let Some(harness) = crate::harness_auth::harness(provider) else { return ambient() };
    let accounts = Accounts::new(harness, data_root);
    if !accounts.has_slots() {
        return ambient();
    }
    let slot = accounts.resolve_slot(workspace, None);
    if slot.is_ambient() {
        return ambient();
    }
    let home = accounts.config_dir_for(Some(&slot.id)).map(PathBuf::from);
    Account { env: accounts.probe_environment(Some(&slot.id)), slot: slot.id, home }
}

fn home() -> Option<PathBuf> {
    ["HOME", "USERPROFILE"].iter().find_map(|k| std::env::var_os(k).filter(|v| !v.is_empty())).map(PathBuf::from)
}

/// A CLI's own home: where its variable points, else its dot folder.
fn cli_home(variable: &str, folder: &str) -> Option<PathBuf> {
    std::env::var_os(variable).filter(|v| !v.is_empty()).map(PathBuf::from).or_else(|| home().map(|h| h.join(folder)))
}

/// Claude Code's sign-in is the CLI's to tell: a signed-out run prints no figure.
fn signed_in(provider: &str, account: &Account) -> bool {
    match provider {
        "codex" | "grok" => account.home.as_ref().is_some_and(|h| h.join("auth.json").is_file()),
        // Its models are the operator's own: no plan, no limits.
        "slate" => false,
        _ => true,
    }
}

fn read(provider: &Provider, account: &Account, now_ms: i64) -> Value {
    let mut usage = match provider.id {
        "claude" => match provider.resolve().and_then(|exe| run_cli(&exe, &["-p", "/usage"], &account.env)) {
            Some(out) => parse_claude(&out),
            None => unknown("claudeFailed"),
        },
        "codex" => match &account.home {
            Some(home) => read_codex(&home.join("sessions")),
            None => unknown("codexUnreadable"),
        },
        // A run that fails or is signed out gives no figure.
        "antigravity" => match provider.resolve().and_then(|exe| run_cli(&exe, &["usage", "--json"], &account.env)) {
            Some(out) => parse_antigravity(&out),
            None => unknown("antigravityNoFigure"),
        },
        "muse" => match provider.resolve().and_then(|exe| run_cli(&exe, &["usage", "--json"], &account.env)) {
            Some(out) => parse_muse(&out),
            None => unknown("museNoFigure"),
        },
        _ => match &account.home {
            Some(home) => read_grok(&home.join("logs").join("unified.jsonl"), now_ms),
            None => unknown("grokUnreadable"),
        },
    };
    usage.insert("provider".into(), json!(provider.id));
    usage.insert("name".into(), json!(provider.name));
    usage.insert("slotId".into(), json!(account.slot));
    usage.insert("readAtMs".into(), json!(now_ms));
    Value::Object(usage)
}

fn unknown(why: &str) -> Map<String, Value> {
    let mut usage = Map::new();
    usage.insert("known".into(), json!(false));
    usage.insert("unknown".into(), json!(why));
    usage.insert("windows".into(), json!([]));
    usage
}

/// One run of a CLI's usage command, whatever it exits with: `claude -p
/// /usage` exits 255 on success. None when it did not start or outran its time.
fn run_cli(exe: &Path, args: &[&str], env: &[(String, String)]) -> Option<String> {
    let mut child = Command::new(exe)
        .args(args)
        .envs(env.iter().map(|(k, v)| (k, v)))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = String::new();
        let _ = stdout.read_to_string(&mut out);
        out
    });
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() < CLI_TIMEOUT => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
    reader.join().ok()
}

fn claude_line() -> &'static Regex {
    static LINE: OnceLock<Regex> = OnceLock::new();
    // The prose drifts: the clause separator may be a dot, a dash or a bar,
    // and other clauses ("2h 42m of 5h", "day 4 of 7") may come before the reset.
    LINE.get_or_init(|| Regex::new(r"(?i)^Current\s+(.+?):\s*(\d+(?:\.\d+)?)%\s*used(?:.*?[·\-|]\s*resets\s+(.+?))?\s*$").unwrap())
}

/// The bar takes the session window, else the weekly all-models one, else
/// the first; no usage line at all is unknown.
fn parse_claude(output: &str) -> Map<String, Value> {
    let mut windows: Vec<Value> = Vec::new();
    let mut caveat: Option<&str> = None;
    for line in output.lines().map(str::trim).filter(|l| !l.is_empty()) {
        if let Some(found) = claude_line().captures(line) {
            let Ok(percent) = found[2].parse::<f64>() else { continue };
            let name = found[1].trim();
            let mut letters = name.chars();
            let label = letters.next().map_or(String::new(), |c| c.to_uppercase().chain(letters).collect());
            let mut window = json!({ "label": label, "percent": percent });
            if let Some(resets) = found.get(3) {
                window["resetText"] = json!(resets.as_str().trim());
            }
            windows.push(window);
        } else if caveat.is_none() && line.to_lowercase().starts_with("approximate") {
            caveat = Some(line);
        }
    }
    let label = |w: &Value| w["label"].as_str().unwrap_or_default().to_lowercase();
    let Some(bar) = windows
        .iter()
        .find(|w| label(w) == "session")
        .or_else(|| windows.iter().find(|w| label(w).contains("all models")))
        .or(windows.first())
        .cloned()
    else {
        return unknown("claudeOutput");
    };
    let mut usage = Map::new();
    usage.insert("known".into(), json!(true));
    usage.insert("percent".into(), bar["percent"].clone());
    usage.insert("windowLabel".into(), bar["label"].clone());
    if let Some(resets) = bar.get("resetText") {
        usage.insert("resetText".into(), resets.clone());
    }
    if let Some(caveat) = caveat {
        usage.insert("caveat".into(), json!(caveat));
    }
    usage.insert("windows".into(), Value::Array(windows));
    usage
}

/// `muse usage --json`: the plan's five-hour window, which the bar takes,
/// and its week. No allowance (signed out, or no plan) is no figure.
fn parse_muse(output: &str) -> Map<String, Value> {
    let reply = serde_json::from_str::<Value>(output.trim()).unwrap_or_default();
    let allowance = &reply["allowance"];
    let mut windows: Vec<Value> = Vec::new();
    for (key, label, minutes) in [("window", "Session", 300), ("weekly", "Week", 10080)] {
        let Some(percent) = allowance[key]["usedPercent"].as_f64() else { continue };
        let mut window = json!({"label": label, "percent": percent.clamp(0.0, 100.0), "windowMinutes": minutes});
        if let Some(at) = allowance[key]["resetsAtMs"].as_i64().filter(|at| *at > 0) {
            window["resetsAtMs"] = json!(at);
        }
        windows.push(window);
    }
    let Some(bar) = windows.first().cloned() else { return unknown("museNoFigure") };
    let mut usage = Map::new();
    usage.insert("known".into(), json!(true));
    usage.insert("percent".into(), bar["percent"].clone());
    usage.insert("windowLabel".into(), bar["label"].clone());
    for field in ["windowMinutes", "resetsAtMs"] {
        if let Some(value) = bar.get(field) {
            usage.insert(field.into(), value.clone());
        }
    }
    if let Some(tier) = allowance["tier"].as_str().filter(|t| !t.is_empty()) {
        usage.insert("plan".into(), json!(tier));
    }
    usage.insert("windows".into(), Value::Array(windows));
    usage
}

/// `agy usage --json`: each model group's five-hour and weekly bucket as a
/// window named for both, by what is left of it. The bar takes the first
/// five-hour one, the default models'. A bucket nobody has drawn on resets
/// at the epoch, which is no time at all.
fn parse_antigravity(output: &str) -> Map<String, Value> {
    let reply = serde_json::from_str::<Value>(output.trim()).unwrap_or_default();
    let mut windows: Vec<Value> = Vec::new();
    for group in reply["command"]["data"]["groups"].as_array().into_iter().flatten() {
        let name = group["name"].as_str().unwrap_or_default().trim();
        for bucket in group["buckets"].as_array().into_iter().flatten() {
            let Some(left) = bucket["remaining_fraction"].as_f64() else { continue };
            let (span, minutes) = match bucket["window"].as_str() {
                Some("5h") => ("5 hours", Some(300)),
                Some("weekly") => ("week", Some(10080)),
                other => (other.unwrap_or_default(), None),
            };
            let percent = ((1.0 - left.clamp(0.0, 1.0)) * 1000.0).round() / 10.0;
            let label = [name, span].iter().filter(|part| !part.is_empty()).copied().collect::<Vec<_>>();
            let mut window = json!({ "label": match label[..] {
                [name, span] => format!("{name} ({span})"),
                _ => label.concat(),
            }, "percent": percent });
            if let Some(minutes) = minutes {
                window["windowMinutes"] = json!(minutes);
            }
            if let Some(at) = millis(&bucket["reset_time"]).filter(|at| *at > 0) {
                window["resetsAtMs"] = json!(at);
            }
            windows.push(window);
        }
    }
    let Some(bar) = windows.iter().find(|w| w["windowMinutes"] == 300).or(windows.first()).cloned() else {
        return unknown("antigravityNoFigure");
    };
    let mut usage = Map::new();
    usage.insert("known".into(), json!(true));
    usage.insert("percent".into(), bar["percent"].clone());
    usage.insert("windowLabel".into(), bar["label"].clone());
    for field in ["windowMinutes", "resetsAtMs"] {
        if let Some(value) = bar.get(field) {
            usage.insert(field.into(), value.clone());
        }
    }
    usage.insert("windows".into(), Value::Array(windows));
    usage
}

/// A file's last lines, without its first when the read began mid-line.
fn tail_lines(file: &Path, max_bytes: u64) -> std::io::Result<Vec<String>> {
    let mut handle = File::open(file)?;
    let length = handle.metadata()?.len();
    let start = length.saturating_sub(max_bytes);
    handle.seek(SeekFrom::Start(start))?;
    let mut bytes = Vec::new();
    handle.read_to_end(&mut bytes)?;
    let text = String::from_utf8_lossy(&bytes);
    let mut lines: Vec<String> = text.lines().map(str::to_owned).collect();
    if start > 0 && !lines.is_empty() {
        lines.remove(0);
    }
    Ok(lines)
}

fn dirs_newest_first(dir: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = fs::read_dir(dir)
        .map(|entries| entries.flatten().filter(|e| e.file_type().is_ok_and(|t| t.is_dir())).map(|e| e.path()).collect())
        .unwrap_or_default();
    dirs.sort();
    dirs.reverse();
    dirs
}

/// The newest rollout without walking the whole tree: `<yyyy>/<mm>/<dd>`
/// names sort by date, so the largest are tried first.
fn newest_rollout(sessions: &Path) -> Option<PathBuf> {
    for year in dirs_newest_first(sessions) {
        for month in dirs_newest_first(&year) {
            for day in dirs_newest_first(&month) {
                let newest = fs::read_dir(&day)
                    .ok()?
                    .flatten()
                    .filter(|e| {
                        let name = e.file_name().to_string_lossy().into_owned();
                        name.starts_with("rollout-") && name.ends_with(".jsonl")
                    })
                    .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
                    .max();
                if let Some((_, path)) = newest {
                    return Some(path);
                }
            }
        }
    }
    None
}

fn codex_window(label: &str, raw: &Value) -> Option<Value> {
    let percent = raw.get("used_percent")?.as_f64()?;
    let mut window = json!({ "label": label, "percent": percent });
    if let Some(minutes) = raw.get("window_minutes").and_then(Value::as_f64) {
        window["windowMinutes"] = json!(minutes.round() as i64);
    }
    if let Some(seconds) = raw.get("resets_at").and_then(Value::as_f64) {
        window["resetsAtMs"] = json!(seconds.round() as i64 * 1000);
    }
    Some(window)
}

fn read_codex(sessions: &Path) -> Map<String, Value> {
    let Some(rollout) = newest_rollout(sessions) else { return unknown("codexNoSessions") };
    let Ok(lines) = tail_lines(&rollout, TAIL_BYTES) else { return unknown("codexUnreadable") };
    for line in lines.iter().rev().filter(|l| l.contains("\"token_count\"")) {
        let Ok(event) = serde_json::from_str::<Value>(line.trim()) else { continue };
        let payload = &event["payload"];
        if payload["type"] != "token_count" {
            continue;
        }
        let limits = &payload["rate_limits"];
        // An event with no limit inside it is unknown, never 0%.
        let Some(head) = codex_window("primary", &limits["primary"]) else { return unknown("codexNoLimits") };
        let mut usage = Map::new();
        usage.insert("known".into(), json!(true));
        for field in ["percent", "windowMinutes", "resetsAtMs"] {
            if let Some(value) = head.get(field) {
                usage.insert(field.into(), value.clone());
            }
        }
        let windows: Vec<Value> = std::iter::once(head).chain(codex_window("secondary", &limits["secondary"])).collect();
        usage.insert("windows".into(), Value::Array(windows));
        return usage;
    }
    unknown("codexNoEvents")
}

fn millis(iso: &Value) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(iso.as_str()?).ok().map(|at| at.timestamp_millis())
}

/// The newest billing line Grok's terminal app logged: as fresh as the
/// operator's last `grok` run, and no figure once its period has ended.
fn read_grok(log: &Path, now_ms: i64) -> Map<String, Value> {
    if !log.is_file() {
        return unknown("grokNoData");
    }
    let Ok(lines) = tail_lines(log, GROK_TAIL_BYTES) else { return unknown("grokUnreadable") };
    let entry =
        lines.iter().rev().filter(|l| l.contains(GROK_MARKER)).find_map(|l| serde_json::from_str::<Value>(l.trim()).ok().filter(Value::is_object));
    let Some(entry) = entry else { return unknown("grokNoData") };
    let logged = millis(&entry["ts"]);
    let config = &entry["ctx"]["config"];
    let period = &config["currentPeriod"];
    let Some(end) = millis(&period["end"]) else { return unknown("grokNoData") };
    let mut usage = if now_ms >= end {
        unknown("grokStale")
    } else {
        let build = config["productUsage"].as_array().and_then(|all| all.iter().find(|u| u["product"] == "GrokBuild"));
        // Protobuf JSON drops zero: an unused period carries no percent at all.
        let percent = match build {
            Some(build) => build["usagePercent"].as_f64(),
            None => config["creditUsagePercent"].as_f64(),
        }
        .unwrap_or(0.0);
        let mut usage = Map::new();
        usage.insert("known".into(), json!(true));
        usage.insert("percent".into(), json!(percent));
        usage.insert("resetsAtMs".into(), json!(end));
        if let Some(start) = millis(&period["start"]) {
            usage.insert("windowMinutes".into(), json!((end - start) / 60_000));
        }
        usage.insert("windows".into(), json!([]));
        usage
    };
    if let Some(logged) = logged {
        usage.insert("loggedAtMs".into(), json!(logged));
    }
    usage
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_gives_each_groups_buckets_by_what_is_used() {
        let out = r#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
            {"name":"Gemini Models","buckets":[
                {"window":"weekly","remaining_fraction":0.985,"reset_time":"2026-12-13T13:21:58Z"},
                {"window":"5h","remaining_fraction":0.75,"reset_time":"2026-12-06T18:21:58Z"}]},
            {"name":"Claude and GPT models","buckets":[
                {"window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}"#;
        let usage = parse_antigravity(out);
        assert_eq!(usage["known"], true);
        assert_eq!(usage["percent"], json!(25.0));
        assert_eq!(usage["windowLabel"], json!("Gemini Models (5 hours)"));
        assert_eq!(usage["resetsAtMs"], json!(1796581318000_i64));
        let windows = usage["windows"].as_array().unwrap();
        assert_eq!(windows[0], json!({"label": "Gemini Models (week)", "percent": 1.5, "windowMinutes": 10080, "resetsAtMs": 1797168118000_i64}));
        assert_eq!(windows[2], json!({"label": "Claude and GPT models (5 hours)", "percent": 0.0, "windowMinutes": 300}));
        assert_eq!(parse_antigravity("Not signed in")["unknown"], json!("antigravityNoFigure"));
    }

    #[test]
    fn the_figure_is_read_from_the_account_the_workspace_resolves_to() {
        let root = std::env::temp_dir().join(format!("cs-usage-account-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let codex = Accounts::new(crate::harness_auth::harness("codex").unwrap(), &root);
        let ws = root.join("ws");

        let before = account("codex", &root, Some(&ws));
        assert_eq!(before.slot, AMBIENT);
        assert!(before.env.is_empty());

        let slot = codex.add_slot(None, None).unwrap();
        codex.set_default_slot_id(Some(&slot.id)).unwrap();
        let after = account("codex", &root, Some(&ws));
        assert_eq!(after.slot, slot.id);
        let home = slot.config_dir.unwrap();
        assert_eq!(after.home.as_deref(), Some(Path::new(&home)));
        assert_eq!(after.env, vec![("CODEX_HOME".to_string(), home.clone())]);

        // Signed in by its own home's file, never the system account's.
        assert!(!signed_in("codex", &after));
        fs::write(Path::new(&home).join("auth.json"), "{}").unwrap();
        assert!(signed_in("codex", &after));

        // Antigravity keeps one sign-in for every folder: always the system account.
        assert_eq!(account("antigravity", &root, Some(&ws)).slot, AMBIENT);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn claude_prose_gives_the_session_window_and_every_other() {
        let out = "Current session: 12% used · resets 4pm\nCurrent week (all models): 40.5% used\nApproximate, based on local sessions.\n";
        let usage = parse_claude(out);
        assert_eq!(usage["percent"], json!(12.0));
        assert_eq!(usage["windowLabel"], json!("Session"));
        assert_eq!(usage["resetText"], json!("4pm"));
        assert_eq!(usage["windows"].as_array().unwrap().len(), 2);
        assert_eq!(usage["caveat"], json!("Approximate, based on local sessions."));
        assert_eq!(parse_claude("Not signed in")["unknown"], json!("claudeOutput"));
    }

    #[test]
    fn claude_prose_with_time_spent_before_the_reset_still_reads() {
        // Claude Code 2026-12: how far into the window comes between the figure and its reset.
        let out = "Current session: 34% used · 2h 42m of 5h · resets Dec 12 at 2:50am (Europe/London)\n\
                   Current week (all models): 30% used · day 4 of 7 · resets Dec 15 at 7am (Europe/London)\n\
                   Current week (Fable): 15% used · resets Dec 15 at 7am (Europe/London)\n";
        let usage = parse_claude(out);
        assert_eq!(usage["percent"], json!(34.0), "the session window, not the last line that parsed");
        assert_eq!(usage["windowLabel"], json!("Session"));
        assert_eq!(usage["resetText"], json!("Dec 12 at 2:50am (Europe/London)"));
        assert_eq!(usage["windows"].as_array().unwrap().len(), 3);
    }
}
