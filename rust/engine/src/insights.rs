//! Insights (ins1): what each of a workspace's threads used, read off its
//! chat transcripts on this machine and kept in the store's `usage_turns`. A
//! thread is one task: its turns, the tokens they reported, their cost where
//! the harness gave one, by model and by local day. Nothing is sent anywhere.
//!
//! The store keeps every turn it has read, so a chat that was cleared or a
//! thread whose history was deleted still counts. A transcript is read again
//! only when its size or time moved; one that shrank was rewritten, and its
//! earlier turns stay as a generation of their own.
//!
//! Claude Code's `total_cost_usd` adds up over a process, so a turn's cost
//! is its `model_usage_since_last_result` when the CLI gives one, else the
//! step from the last result's total. A figure a harness did not report is
//! left out, never read as zero.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::{Local, TimeZone};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::chat::ChatEvent;
use crate::transcript::{Record, RecordKind};

/// One turn as a transcript reported it.
#[derive(Clone, Debug, Default, PartialEq)]
struct Turn {
    at: i64,
    model: String,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    cost: Option<f64>,
    /// The account slot it ran on, from its turn's end; None where none was noted.
    account: Option<String>,
}

#[derive(Clone, Default)]
struct Totals {
    turns: i64,
    input: i64,
    output: i64,
    cache_read: i64,
    cache_write: i64,
    cost: f64,
    /// Turns whose cost was reported, so an average leaves the rest out.
    costed: i64,
}

impl Totals {
    fn add(&mut self, o: &Totals) {
        self.turns += o.turns;
        self.input += o.input;
        self.output += o.output;
        self.cache_read += o.cache_read;
        self.cache_write += o.cache_write;
        self.cost += o.cost;
        self.costed += o.costed;
    }

    fn json(&self) -> Value {
        json!({
            "turns": self.turns,
            "inputTokens": self.input,
            "outputTokens": self.output,
            "cacheReadTokens": self.cache_read,
            "cacheWriteTokens": self.cache_write,
            "costUsd": if self.costed > 0 { json!(self.cost) } else { Value::Null },
            "costedTurns": self.costed,
        })
    }
}

fn int(map: &Map<String, Value>, keys: &[&str]) -> i64 {
    keys.iter().find_map(|k| map.get(*k).and_then(Value::as_f64)).map_or(0, |v| v.round() as i64)
}

fn local_day(at: i64) -> Option<String> {
    (at > 0).then(|| Local.timestamp_millis_opt(at).single()).flatten().map(|d| d.format("%Y-%m-%d").to_string())
}

/// Codex's running token totals, a set per Codex thread (the chat's own and
/// each sub-agent's). A turn makes many model calls and the app server only
/// says what the last one used, so a turn's tokens are how far the totals
/// moved since the turn before.
#[derive(Default)]
struct CodexTotals {
    /// Per thread: the totals last seen, and the part earlier turns counted.
    threads: HashMap<String, ([i64; 4], [i64; 4])>,
}

impl CodexTotals {
    const KEYS: [&'static str; 4] = ["inputTokens", "cachedInputTokens", "cacheWriteInputTokens", "outputTokens"];

    fn figures(map: Option<&Value>) -> Option<[i64; 4]> {
        let map = map?.as_object()?;
        Some(Self::KEYS.map(|k| map.get(k).and_then(Value::as_f64).map_or(0, |v| v.round() as i64)))
    }

    /// One `thread/tokenUsage/updated` notification.
    fn note(&mut self, params: Option<&Value>) {
        let Some(params) = params else { return };
        let Some(thread) = params.get("threadId").and_then(Value::as_str) else { return };
        let usage = params.get("tokenUsage");
        let Some(total) = Self::figures(usage.and_then(|u| u.get("total"))) else { return };
        let last = Self::figures(usage.and_then(|u| u.get("last"))).unwrap_or_default();
        // A thread first seen part-way, or one whose totals started again,
        // counts from just before this call.
        let before = || std::array::from_fn(|i| (total[i] - last[i]).max(0));
        match self.threads.get_mut(thread) {
            Some((seen, counted)) => {
                if (0..4).any(|i| total[i] < seen[i]) {
                    *counted = before();
                }
                *seen = total;
            }
            None => {
                self.threads.insert(thread.to_string(), (total, before()));
            }
        }
    }

    /// What every thread used since the last turn ended, or None when the
    /// transcript carries no totals (`codex exec` reports a turn's own).
    fn take_turn(&mut self) -> Option<[i64; 4]> {
        if self.threads.is_empty() {
            return None;
        }
        let mut used = [0; 4];
        for (seen, counted) in self.threads.values_mut() {
            for i in 0..4 {
                used[i] += seen[i] - counted[i];
            }
            *counted = *seen;
        }
        Some(used)
    }
}

/// Every turn one transcript reported, in order. Usage maps are read in
/// every spelling a backend uses, as `chat/_lib/usage.ts` reads them.
fn read_turns(text: &str) -> Vec<Turn> {
    let mut out: Vec<Turn> = Vec::new();
    let mut parsers: HashMap<String, crate::chat::ChatLineParser> = HashMap::new();
    let mut model: Option<String> = None;
    // Claude Code's running total for the process, to step from.
    let mut claude_total: Option<f64> = None;
    let mut codex = CodexTotals::default();
    // A thread moved between harnesses carries the conversation with it:
    // each harness's transcript counts the turns that harness took.
    let owner = crate::handoff::owner(text);
    // How many turns were out when the last turn ended.
    let mut ended = 0;
    for line in text.lines() {
        let Some(r) = Record::try_parse(line) else { continue };
        if owner.as_deref().is_some_and(|owner| r.provider != owner) {
            continue;
        }
        // A fork's transcript opens with a copy of another thread's turns,
        // which that thread already counts: its own start at the mark.
        if r.kind == RecordKind::Fork {
            out.clear();
            ended = 0;
            claude_total = None;
            codex = CodexTotals::default();
            continue;
        }
        // A turn's end names the account for every turn reported since the last one.
        if r.kind == RecordKind::TurnEnd {
            if let Some(account) = &r.account {
                for turn in out[ended..].iter_mut() {
                    turn.account = Some(account.clone());
                }
            }
            ended = out.len();
            continue;
        }
        if r.kind != RecordKind::Raw {
            continue;
        }
        let Some(raw) = r.line.as_deref().filter(|l| !l.is_empty()) else { continue };
        let obj: Option<Map<String, Value>> = match serde_json::from_str::<Value>(raw) {
            Ok(Value::Object(m)) => Some(m),
            _ => None,
        };
        let kind = obj.as_ref().and_then(|o| o.get("type")).and_then(Value::as_str);
        if kind == Some("system") {
            if let Some(m) = obj.as_ref().and_then(|o| o.get("model")).and_then(Value::as_str).filter(|m| !m.is_empty()) {
                model = Some(m.to_string());
            }
        }
        let provider = r.provider.clone();
        if provider == "codex" && obj.as_ref().and_then(|o| o.get("method")).and_then(Value::as_str) == Some("thread/tokenUsage/updated") {
            codex.note(obj.as_ref().and_then(|o| o.get("params")));
        }
        if !parsers.contains_key(&provider) {
            let Some(p) = crate::chat::line_parser(&provider) else { continue };
            parsers.insert(provider.clone(), p);
        }
        let parse = parsers.get_mut(&provider).expect("inserted above");
        for event in parse(raw) {
            let ChatEvent::TurnComplete { usage } = event else { continue };
            let usage = usage.unwrap_or_default();
            let mut turn = Turn {
                at: r.at,
                model: model.clone().unwrap_or_else(|| provider.clone()),
                input: int(&usage, &["input_tokens", "prompt_tokens", "inputTokens"]),
                output: int(&usage, &["output_tokens", "completion_tokens", "outputTokens"]),
                cache_read: int(
                    &usage,
                    &["cache_read_input_tokens", "cached_input_tokens", "cacheReadInputTokens", "cachedReadTokens", "cacheReadTokens"],
                ),
                cache_write: int(
                    &usage,
                    &[
                        "cache_creation_input_tokens",
                        "cache_write_input_tokens",
                        "cacheCreationInputTokens",
                        "cacheWriteInputTokens",
                        "cacheCreationTokens",
                        "cachedWriteTokens",
                    ],
                ),
                cost: usage.get("total_cost_usd").and_then(Value::as_f64),
                account: None,
            };
            if provider == "codex" {
                if let Some([input, cache_read, cache_write, output]) = codex.take_turn() {
                    (turn.input, turn.cache_read, turn.cache_write, turn.output) = (input, cache_read, cache_write, output);
                }
                // Codex counts what it read from cache inside its input; the
                // store keeps them apart, as the other harnesses report them.
                turn.input = (turn.input - turn.cache_read).max(0);
            }
            if let Some(result) = obj.as_ref().filter(|_| kind == Some("result")) {
                // The model that cost the most this turn names it.
                let models = result.get("model_usage_since_last_result").or_else(|| result.get("modelUsage")).and_then(Value::as_object);
                let cost_of = |v: &Value| v.get("costUSD").and_then(Value::as_f64).unwrap_or(0.0);
                if let Some((name, _)) = models.and_then(|m| m.iter().max_by(|a, b| cost_of(a.1).total_cmp(&cost_of(b.1)))) {
                    turn.model = name.clone();
                }
                let running = result.get("total_cost_usd").and_then(Value::as_f64);
                if let (None, Some(now)) = (turn.cost, running) {
                    turn.cost = Some(match claude_total {
                        Some(before) if now >= before => now - before,
                        // A new process starts its total again.
                        _ => now,
                    });
                }
                if running.is_some() {
                    claude_total = running;
                }
            }
            out.push(turn);
        }
    }
    out
}

/// The store's connection and this workspace's key in it.
fn open(workspace_dir: &Path) -> Result<(Connection, String), String> {
    let (root, workspace) = crate::db::place_of(workspace_dir);
    Ok((crate::db::open(&root)?, workspace))
}

/// Every transcript of [record]'s own chat.
fn transcripts(workspace_dir: &Path, record: &Value) -> Vec<PathBuf> {
    let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
    let dir = crate::threads::dir_of(workspace_dir, record).join("chat");
    let Ok(entries) = fs::read_dir(&dir) else { return Vec::new() };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(Result::ok)
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "ndjson") && p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(id)))
        .collect();
    paths.sort();
    paths
}

/// Brings [path]'s turns in the store up to date with the file.
fn sync_transcript(db: &mut Connection, workspace: &str, path: &Path, thread_id: &str) -> rusqlite::Result<()> {
    let Ok(meta) = fs::metadata(path) else { return Ok(()) };
    let len = meta.len() as i64;
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64);
    let key = path.to_string_lossy().to_string();
    let held: Option<(i64, i64, i64)> = db
        .query_row("SELECT size_bytes, modified_ms, generation FROM usage_transcripts WHERE transcript_path = ?1", [&key], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?))
        })
        .optional()?;
    let gen = match held {
        Some((l, m, _)) if l == len && m == mtime => return Ok(()),
        Some((l, _, g)) if len < l => g + 1,
        Some((_, _, g)) => g,
        None => 0,
    };
    let Ok(text) = fs::read_to_string(path) else { return Ok(()) };
    let turns = read_turns(&text);
    let tx = db.transaction()?;
    tx.execute("DELETE FROM usage_turns WHERE transcript_path = ?1 AND generation = ?2", params![key, gen])?;
    tx.execute("DELETE FROM usage_turn_accounts WHERE transcript_path = ?1 AND generation = ?2", params![key, gen])?;
    {
        let mut on = tx.prepare("INSERT INTO usage_turn_accounts (transcript_path, generation, turn_number, account) VALUES (?1, ?2, ?3, ?4)")?;
        for (seq, t) in turns.iter().enumerate() {
            if let Some(account) = &t.account {
                on.execute(params![key, gen, seq as i64, account])?;
            }
        }
    }
    {
        let mut put = tx.prepare(
            "INSERT INTO usage_turns (transcript_path, generation, turn_number, workspace, thread_id, at_ms, local_day, model,
               input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        )?;
        for (seq, t) in turns.iter().enumerate() {
            put.execute(params![
                key,
                gen,
                seq as i64,
                workspace,
                thread_id,
                t.at,
                local_day(t.at),
                t.model,
                t.input,
                t.output,
                t.cache_read,
                t.cache_write,
                t.cost
            ])?;
        }
    }
    tx.execute(
        "INSERT INTO usage_transcripts (transcript_path, workspace, thread_id, size_bytes, modified_ms, generation)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(transcript_path) DO UPDATE SET workspace = ?2, thread_id = ?3, size_bytes = ?4, modified_ms = ?5,
           generation = ?6",
        params![key, workspace, thread_id, len, mtime, gen],
    )?;
    tx.commit()
}

/// What Insights knows of a thread: from its record, open or closed.
struct Meta {
    title: String,
    provider: String,
    parent: Option<String>,
    closed: bool,
    outcome: Option<String>,
    created_at: Option<String>,
    worked_ms: Option<i64>,
}

impl Meta {
    fn of(r: &Value, closed: bool) -> Meta {
        let text = |k: &str| r.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string);
        Meta {
            title: text("title").unwrap_or_default(),
            provider: text("provider").unwrap_or_default(),
            parent: text("parentId"),
            closed,
            outcome: text("outcome"),
            created_at: text("createdAt"),
            worked_ms: r.get("workedMs").and_then(Value::as_i64),
        }
    }
}

/// Reads what changed on disk into the store, then answers from it.
fn read(workspace_dir: &Path) -> Result<Value, String> {
    let (mut db, workspace) = open(workspace_dir)?;
    let fail = |e: rusqlite::Error| e.to_string();
    let mut records: Vec<Value> = Vec::new();
    let mut meta: HashMap<String, Meta> = HashMap::new();
    for r in crate::db::read_threads(&db, &workspace).map_err(fail)? {
        if let Some(id) = r.get("id").and_then(Value::as_str) {
            if !meta.contains_key(id) {
                meta.insert(id.to_string(), Meta::of(&r, false));
                records.push(r);
            }
        }
    }
    // Newest close first, and an open record over a closed one.
    for r in crate::db::read_closed_threads(&db, &workspace).map_err(fail)?.into_iter().rev() {
        if let Some(id) = r.get("id").and_then(Value::as_str) {
            meta.entry(id.to_string()).or_insert_with(|| Meta::of(&r, true));
        }
    }
    for r in &records {
        let id = r.get("id").and_then(Value::as_str).unwrap_or_default();
        for path in transcripts(workspace_dir, r) {
            sync_transcript(&mut db, &workspace, &path, id).map_err(fail)?;
        }
    }
    answer(&db, &workspace, &meta).map_err(fail)
}

/// The harness a transcript is of, from its name: `<thread id>-<provider>.ndjson`.
fn provider_of(transcript_path: &str) -> Option<String> {
    let stem = Path::new(transcript_path).file_stem()?.to_str()?;
    let (_, provider) = stem.rsplit_once('-')?;
    (!provider.is_empty() && crate::chat::line_parser(provider).is_some()).then(|| provider.to_string())
}

/// How far into its task a turn came, given the turns before it: the first
/// five, up to the fifteenth, up to the thirtieth, and the rest. A long
/// thread carries its history into every turn, which Insights shows by band.
fn depth_of(turns_before: i64) -> i64 {
    match turns_before {
        0..=4 => 0,
        5..=14 => 1,
        15..=29 => 2,
        _ => 3,
    }
}

/// The `insights` reply out of the store: one row per top-level thread that
/// used anything, newest first. A sub-thread's turns are its top thread's.
fn answer(db: &Connection, workspace: &str, meta: &HashMap<String, Meta>) -> rusqlite::Result<Value> {
    let top = |id: &str| -> String {
        let mut at = id.to_string();
        let mut hops = 0;
        while let Some(p) = meta.get(&at).and_then(|m| m.parent.clone()) {
            hops += 1;
            if hops > 16 || !meta.contains_key(&p) {
                break;
            }
            at = p;
        }
        at
    };
    #[derive(Default)]
    struct Task {
        totals: Totals,
        models: BTreeMap<String, Totals>,
        /// By day, model, depth, harness and account, so a range of days still splits by any.
        days: BTreeMap<(String, String, i64, String, String), Totals>,
        first_at: Option<i64>,
        last_at: Option<i64>,
    }
    let mut tasks: HashMap<String, Task> = HashMap::new();
    // A sub-thread starts its own conversation, so depth counts each thread's own turns.
    let mut taken: HashMap<String, i64> = HashMap::new();
    // In the order they were taken, so a turn's place in its thread is its count.
    let mut q = db.prepare(
        "SELECT t.thread_id, t.model, t.local_day, t.input_tokens, t.output_tokens, t.cache_read_tokens, t.cache_write_tokens,
                t.cost_usd, NULLIF(t.at_ms, 0), t.transcript_path, a.account
         FROM usage_turns t
         LEFT JOIN usage_turn_accounts a
           ON a.transcript_path = t.transcript_path AND a.generation = t.generation AND a.turn_number = t.turn_number
         WHERE t.workspace = ?1 ORDER BY t.at_ms, t.transcript_path, t.generation, t.turn_number",
    )?;
    let rows = q.query_map([workspace], |r| {
        let cost: Option<f64> = r.get(7)?;
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            Totals {
                turns: 1,
                input: r.get(3)?,
                output: r.get(4)?,
                cache_read: r.get(5)?,
                cache_write: r.get(6)?,
                cost: cost.unwrap_or(0.0),
                costed: i64::from(cost.is_some()),
            },
            r.get::<_, Option<i64>>(8)?,
            r.get::<_, String>(9)?,
            r.get::<_, Option<String>>(10)?,
        ))
    })?;
    for row in rows {
        let (thread, model, day, t, at, transcript, account) = row?;
        // The harness that took the turn, which a thread moved between harnesses has more than one of.
        let provider = provider_of(&transcript).or_else(|| meta.get(&thread).map(|m| m.provider.clone())).unwrap_or_default();
        let before = taken.entry(thread.clone()).or_default();
        let depth = depth_of(*before);
        *before += 1;
        let task = tasks.entry(top(&thread)).or_default();
        task.totals.add(&t);
        if let Some(day) = day {
            task.days.entry((day, model.clone(), depth, provider, account.unwrap_or_default())).or_default().add(&t);
        }
        task.models.entry(model).or_default().add(&t);
        task.first_at = match (task.first_at, at) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        };
        task.last_at = task.last_at.max(at);
    }
    let usage_rows = |by: &BTreeMap<String, Totals>, key: &str| -> Value {
        Value::Array(
            by.iter()
                .map(|(k, t)| {
                    let mut v = t.json();
                    v[key] = json!(k);
                    v
                })
                .collect(),
        )
    };
    let mut threads: Vec<(i64, Value)> = Vec::new();
    for (id, task) in tasks {
        if task.totals.turns == 0 {
            continue;
        }
        let m = meta.get(&id);
        let mut row = task.totals.json();
        let fields = row.as_object_mut().expect("totals are an object");
        fields.insert("id".into(), json!(id));
        fields.insert("title".into(), json!(m.map_or("", |m| m.title.as_str())));
        fields.insert("provider".into(), json!(m.map_or("", |m| m.provider.as_str())));
        fields.insert("closed".into(), json!(m.is_none_or(|m| m.closed)));
        if let Some(m) = m {
            if let Some(o) = &m.outcome {
                fields.insert("outcome".into(), json!(o));
            }
            if let Some(c) = &m.created_at {
                fields.insert("createdAt".into(), json!(c));
            }
            if let Some(ms) = m.worked_ms {
                fields.insert("workedMs".into(), json!(ms));
            }
        }
        if let Some(at) = task.first_at {
            fields.insert("firstAt".into(), json!(at));
        }
        if let Some(at) = task.last_at {
            fields.insert("lastAt".into(), json!(at));
        }
        fields.insert("models".into(), usage_rows(&task.models, "model"));
        let days = task
            .days
            .iter()
            .map(|((day, model, depth, provider, account), t)| {
                let mut v = t.json();
                v["day"] = json!(day);
                v["model"] = json!(model);
                v["depth"] = json!(depth);
                if !provider.is_empty() {
                    v["provider"] = json!(provider);
                }
                if !account.is_empty() {
                    v["account"] = json!(account);
                }
                v
            })
            .collect();
        fields.insert("days".into(), Value::Array(days));
        threads.push((task.last_at.unwrap_or(0), row));
    }
    threads.sort_by_key(|t| std::cmp::Reverse(t.0));
    Ok(json!({
        "type": "insights",
        "threads": threads.into_iter().map(|(_, v)| v).collect::<Vec<_>>(),
    }))
}

/// The `insights` reply for [workspace_dir], or why the store could not answer.
pub fn reply(workspace_dir: &Path) -> Result<Value, String> {
    read(workspace_dir).map_err(|e| format!("{}: {e}", crate::db::FILE_NAME))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(at: &str, line: Value) -> String {
        json!({"v": 1, "ts": at, "provider": "claude", "kind": "raw", "line": line.to_string()}).to_string()
    }

    fn result(cost: f64, output: i64) -> Value {
        json!({"type": "result", "subtype": "success", "total_cost_usd": cost, "usage": {"input_tokens": 1, "output_tokens": output}})
    }

    #[test]
    fn claude_cost_steps_from_the_process_total() {
        let lines = [
            raw("2026-11-29T10:00:00Z", json!({"type": "system", "subtype": "init", "model": "claude-opus-5-5"})),
            raw("2026-11-29T10:01:00Z", result(2.0, 100)),
            raw("2026-11-29T10:02:00Z", result(2.5, 50)),
            // A new process: its total starts again.
            raw("2026-11-29T10:03:00Z", result(0.25, 5)),
        ]
        .join("\n");
        let turns = read_turns(&lines);
        let costs: Vec<f64> = turns.iter().map(|t| t.cost.unwrap()).collect();
        assert_eq!(costs, [2.0, 0.5, 0.25]);
        assert_eq!(turns.iter().map(|t| t.output).sum::<i64>(), 155);
        assert!(turns.iter().all(|t| t.model == "claude-opus-5-5"));
    }

    #[test]
    fn a_codex_turn_is_every_call_it_made_with_cache_apart_from_input() {
        let line = |method: &str, params: Value| {
            let rpc = json!({"jsonrpc": "2.0", "method": method, "params": params}).to_string();
            json!({"v": 1, "ts": "2026-11-29T10:00:00Z", "provider": "codex", "kind": "raw", "line": rpc}).to_string()
        };
        let used = |thread: &str, total: [i64; 3], last: [i64; 3]| {
            let of = |f: [i64; 3]| json!({"inputTokens": f[0], "cachedInputTokens": f[1], "outputTokens": f[2]});
            line("thread/tokenUsage/updated", json!({"threadId": thread, "tokenUsage": {"total": of(total), "last": of(last)}}))
        };
        let done = || line("turn/completed", json!({"threadId": "main", "turn": {"id": "t", "status": "completed"}}));
        let lines = [
            line("turn/started", json!({"threadId": "main"})),
            // Two calls in the first turn, and a sub-agent's one.
            used("main", [100, 0, 10], [100, 0, 10]),
            used("main", [300, 150, 30], [200, 150, 20]),
            used("kid", [50, 0, 5], [50, 0, 5]),
            done(),
            used("main", [600, 400, 40], [300, 250, 10]),
            done(),
        ]
        .join("\n");
        let turns = read_turns(&lines);
        let figures: Vec<[i64; 3]> = turns.iter().map(|t| [t.input, t.cache_read, t.output]).collect();
        assert_eq!(figures, [[200, 150, 35], [50, 250, 10]]);
    }

    #[test]
    fn a_turn_is_on_the_account_its_end_names() {
        let end = |ts: &str, account: Option<&str>| {
            let mut r = json!({"v": 1, "ts": ts, "provider": "claude", "kind": "turn_end"});
            if let Some(a) = account {
                r["account"] = json!(a);
            }
            r.to_string()
        };
        let lines = [
            raw("2026-11-29T10:01:00Z", result(1.0, 10)),
            end("2026-11-29T10:01:01Z", None),
            raw("2026-11-29T10:02:00Z", result(1.5, 10)),
            end("2026-11-29T10:02:01Z", Some("slot-b")),
            raw("2026-11-29T10:03:00Z", result(2.0, 10)),
        ]
        .join("\n");
        let accounts: Vec<Option<String>> = read_turns(&lines).into_iter().map(|t| t.account).collect();
        // Before it was noted, the one named, and a turn still open.
        assert_eq!(accounts, [None, Some("slot-b".to_string()), None]);
    }

    #[test]
    fn a_cleared_chat_keeps_its_turns() {
        let ws = std::env::temp_dir().join(format!("cs-insights-{}", rand::random::<u64>()));
        let chat = ws.join("threads").join("t-0000000000000001").join("chat");
        fs::create_dir_all(&chat).unwrap();
        crate::threads::seed_threads(&ws, r#"[{"id":"t-0000000000000001","title":"A task","provider":"claude"}]"#);
        let file = chat.join("t-0000000000000001-claude.ndjson");
        let two = [raw("2026-11-29T10:01:00Z", result(1.0, 10)), raw("2026-11-29T10:02:00Z", result(1.5, 10))].join("\n");
        fs::write(&file, &two).unwrap();
        let first = reply(&ws).unwrap();
        assert_eq!(first["threads"][0]["turns"], 2);
        // Cleared, then one new turn in a new process.
        fs::write(&file, raw("2026-11-29T11:00:00Z", result(0.25, 10))).unwrap();
        let after = reply(&ws).unwrap();
        let row = &after["threads"][0];
        assert_eq!(row["turns"], 3);
        assert!((row["costUsd"].as_f64().unwrap() - 1.75).abs() < 1e-9);
        assert_eq!(row["title"], "A task");
        // Three turns in, so every day's row is in the first band.
        assert!(row["days"].as_array().unwrap().iter().all(|d| d["depth"] == 0 && d["provider"] == "claude"));
        assert_eq!([depth_of(4), depth_of(5), depth_of(15), depth_of(30)], [0, 1, 2, 3]);
        let _ = fs::remove_dir_all(&ws);
    }
}
