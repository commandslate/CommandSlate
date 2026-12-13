// The local agent review's tools, served to a review sub-thread and nobody
// else: `review_diff`, `review_findings` and
// `add_review_comment`. They read the snapshot the review view shows, from
// the sub-thread's `review/` folder: `session.json`
// (who reviews), `diff.json` (the parent's diff per repo) and
// `findings.json` (the insight cards). A comment goes into `review/inbox/` as
// a file of its own; the agent sees only its own reviewer's comments, from
// the parent's `review_comments.json` and that inbox.
//
// The snapshot is read strictly: a field of the wrong type fails the call
// with a cast error.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{dart_len, dart_trim, error_json, json_out, Answer};

pub const NAMES: [&str; 3] = ["review_diff", "review_findings", "add_review_comment"];

/// Past this `review_diff` with no path lists files only.
const MAX_CHARS: usize = 80000;

/// One file's lines go out in pages of about this.
const PAGE_CHARS: usize = 60000;

const CONTEXT_LINES: usize = 3;

const NOT_READY: &str = "The board has not prepared this review's diff yet. It writes it when the review opens; try again in a moment.";

const NO_LINES_NOTE: &str =
    "This file's changed lines are not in the review's snapshot. Comment on the whole file: add_review_comment with path and no lines.";

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

/// The review's folder under the pane's workspace dir.
fn channel_dir(ctx: &Ctx) -> PathBuf {
    Path::new(&ctx.workspace_dir()).join("review")
}

/// The pane's thread dir holds a review session.
pub fn is_review_thread(ctx: &Ctx) -> bool {
    read_session(&channel_dir(ctx)).is_some()
}

/// Tool [name]'s listing for this pane.
pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "review_diff" => (
            tool_text!("review_diff"),
            json!({
                "type": "object",
                "properties": {
                    "repo": {"type": "string", "description": "One repo, by the name review_diff lists."},
                    "path": {"type": "string", "description": "One file, as review_diff spells its path."},
                    "page": {
                        "type": "integer",
                        "description": "With path: the page of a long file's lines, from 1. The answer says how many pages there are.",
                    },
                },
            }),
        ),
        "review_findings" => (tool_text!("review_findings"), json!({"type": "object", "properties": {}})),
        "add_review_comment" => (
            tool_text!("add_review_comment"),
            json!({
                "type": "object",
                "properties": {
                    "repo": {
                        "type": "string",
                        "description": "The repo, by the name review_diff lists. May be left out when the review has one repo.",
                    },
                    "path": {
                        "type": "string",
                        "description": "The file, as listed. Leave out for a general comment on the change as a whole.",
                    },
                    "side": {
                        "type": "string",
                        "enum": ["new", "old"],
                        "description": "new (default) for added or context lines, old for removed ones.",
                    },
                    "start_line": {"type": "integer", "description": "Leave out (with end_line) to comment on the whole file."},
                    "end_line": {"type": "integer", "description": "Defaults to start_line."},
                    "body": {"type": "string", "description": "The comment, in Markdown."},
                    "severity": {"type": "string", "enum": ["blocker", "suggestion", "nit"]},
                },
                "required": ["body", "severity"],
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Answers tool [name].
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let dir = channel_dir(ctx);
    let Some(session) = read_session(&dir) else {
        return Answer::Text(error_json(&format!("{name} is only available in a local agent review sub-thread.")));
    };
    let result = match name {
        "review_diff" => review_diff(args, &dir, &session),
        "review_findings" => review_findings(&dir, &session),
        "add_review_comment" => add_comment(args, &dir, &session),
        _ => Ok(error_json(&format!("Unknown review tool: {name}"))),
    };
    match result {
        Ok(text) => Answer::Text(text),
        Err(why) => Answer::Thrown(why),
    }
}

// ---- argument casts

/// The type name a cast error gives [v].
fn dart_type(v: &Value) -> &'static str {
    match v {
        Value::Null => "Null",
        Value::Bool(_) => "bool",
        Value::Number(n) if n.is_f64() => "double",
        Value::Number(_) => "int",
        Value::String(_) => "String",
        Value::Array(_) => "List<dynamic>",
        Value::Object(_) => "_Map<String, dynamic>",
    }
}

fn cast_error(v: &Value, wanted: &str) -> String {
    format!("type '{}' is not a subtype of type '{wanted}' in type cast", dart_type(v))
}

type Cast<T> = Result<T, String>;

/// `m[key] as String?`.
fn as_str<'a>(m: &'a Map<String, Value>, key: &str) -> Cast<Option<&'a str>> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(v) => Err(cast_error(v, "String?")),
    }
}

/// `m[key] as int?`.
fn as_int(m: &Map<String, Value>, key: &str) -> Cast<Option<i64>> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) if !n.is_f64() => Ok(n.as_i64()),
        Some(v) => Err(cast_error(v, "int?")),
    }
}

/// `(m[key] as num?)?.toInt()`.
fn as_num(m: &Map<String, Value>, key: &str) -> Cast<Option<i64>> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0).trunc() as i64))),
        Some(v) => Err(cast_error(v, "num?")),
    }
}

/// `(m[key] as List?) ?? const []`.
fn as_list<'a>(m: &'a Map<String, Value>, key: &str) -> Cast<&'a [Value]> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(a)) => Ok(a),
        Some(v) => Err(cast_error(v, "List<dynamic>?")),
    }
}

/// `m[key] as Map<String, dynamic>?`.
fn as_map<'a>(m: &'a Map<String, Value>, key: &str) -> Cast<Option<&'a Map<String, Value>>> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Object(o)) => Ok(Some(o)),
        Some(v) => Err(cast_error(v, "Map<String, dynamic>?")),
    }
}

/// An int, or any number truncated.
fn lenient_int(v: Option<&Value>) -> Option<i64> {
    match v? {
        Value::Number(n) => Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0).trunc() as i64)),
        _ => None,
    }
}

/// A decoded JSON value as text: a string bare, anything else as written.
fn dart_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) if n.is_f64() => {
            let f = n.as_f64().unwrap_or(0.0);
            if f.fract() == 0.0 && f.abs() < 1e21 {
                format!("{f:.1}")
            } else {
                f.to_string()
            }
        }
        Value::Number(n) => n.to_string(),
        Value::Array(a) => format!("[{}]", a.iter().map(dart_string).collect::<Vec<_>>().join(", ")),
        Value::Object(m) => {
            format!("{{{}}}", m.iter().map(|(k, v)| format!("{k}: {}", dart_string(v))).collect::<Vec<_>>().join(", "))
        }
    }
}

// ---- the snapshot

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Context,
    Add,
    Remove,
}

struct Line {
    kind: Kind,
    text: String,
    old: Option<i64>,
    new: Option<i64>,
}

struct Hunk {
    header: String,
    lines: Vec<Line>,
}

struct DiffFile {
    path: String,
    old_path: Option<String>,
    change: &'static str,
    added: Option<i64>,
    deleted: Option<i64>,
    binary: bool,
    hunks: Vec<Hunk>,
}

impl DiffFile {
    fn churn(&self) -> i64 {
        self.added.unwrap_or(0) + self.deleted.unwrap_or(0)
    }
}

struct Payload {
    branch: Option<String>,
    target: String,
    scope: &'static str,
    unavailable: Option<&'static str>,
    unavailable_message: Option<String>,
    files_omitted: i64,
    files: Vec<DiffFile>,
}

struct DiffRepo {
    repo: String,
    payload: Payload,
}

const CHANGE_TYPES: [&str; 6] = ["added", "modified", "deleted", "renamed", "copied", "typeChanged"];
const UNAVAILABLE: [&str; 6] = ["noBranch", "noChanges", "targetNotFound", "branchGone", "gitFailed", "worktreeMissing"];
const SCOPES: [&str; 3] = ["committed", "uncommitted", "all"];

fn scope_of(wire: Option<&str>) -> &'static str {
    SCOPES.iter().find(|s| Some(**s) == wire).copied().unwrap_or("committed")
}

fn line_of(m: &Map<String, Value>) -> Cast<Line> {
    let kind = match as_str(m, "kind")? {
        Some("add") => Kind::Add,
        Some("remove") => Kind::Remove,
        _ => Kind::Context,
    };
    Ok(Line { kind, text: as_str(m, "text")?.unwrap_or_default().to_string(), old: as_int(m, "oldLine")?, new: as_int(m, "newLine")? })
}

fn hunk_of(m: &Map<String, Value>) -> Cast<Hunk> {
    let header = as_str(m, "header")?.unwrap_or_default().to_string();
    for key in ["oldStart", "oldLines", "newStart", "newLines"] {
        as_num(m, key)?;
    }
    let mut lines = Vec::new();
    for l in as_list(m, "lines")? {
        if let Value::Object(l) = l {
            lines.push(line_of(l)?);
        }
    }
    Ok(Hunk { header, lines })
}

fn file_of(m: &Map<String, Value>) -> Cast<DiffFile> {
    let path = as_str(m, "path")?.unwrap_or_default().to_string();
    let old_path = as_str(m, "oldPath")?.map(String::from);
    let wire = as_str(m, "changeType")?;
    let change = CHANGE_TYPES.iter().find(|c| Some(**c) == wire).copied().unwrap_or("modified");
    let added = as_num(m, "added")?;
    let deleted = as_num(m, "deleted")?;
    let binary = m.get("binary") == Some(&Value::Bool(true));
    as_num(m, "similarity")?;
    as_num(m, "hunksAvailable")?;
    let mut hunks = Vec::new();
    for h in as_list(m, "hunks")? {
        if let Value::Object(h) = h {
            hunks.push(hunk_of(h)?);
        }
    }
    Ok(DiffFile { path, old_path, change, added, deleted, binary, hunks })
}

/// A worker diff payload, every field cast in order.
fn payload_of(m: &Map<String, Value>) -> Cast<Payload> {
    as_str(m, "workerId")?;
    as_str(m, "label")?;
    let branch = as_str(m, "branch")?.map(String::from);
    let target = match as_str(m, "target")? {
        Some(t) => t.to_string(),
        None => as_str(m, "base")?.unwrap_or("main").to_string(),
    };
    let mut files = Vec::new();
    for f in as_list(m, "files")? {
        if let Value::Object(f) = f {
            files.push(file_of(f)?);
        }
    }
    as_list(m, "commits")?;
    if let Some(caps) = as_map(m, "caps")? {
        for key in ["maxFileLines", "maxFiles", "maxSummaryFiles"] {
            as_num(caps, key)?;
        }
    }
    as_num(m, "filesWithoutHunks")?;
    let files_omitted = as_num(m, "filesOmitted")?.unwrap_or(0);
    as_list(m, "pathsNotFound")?;
    for c in as_list(m, "candidates")? {
        if let Value::Object(c) = c {
            as_str(c, "name")?;
        }
    }
    as_str(m, "baseRef")?;
    if !m.get("targetFreshness").is_none_or(Value::is_null) {
        if let Some(f) = as_map(m, "targetFreshness")? {
            as_num(f, "ahead")?;
            as_num(f, "behind")?;
            as_str(f, "target")?;
        }
    }
    let wire = as_str(m, "unavailable")?;
    let unavailable = wire.and_then(|w| UNAVAILABLE.iter().find(|u| **u == w).copied());
    let unavailable_message = as_str(m, "unavailableMessage")?.map(String::from);
    let scope = scope_of(as_str(m, "scope")?);
    Ok(Payload { branch, target, scope, unavailable, unavailable_message, files_omitted, files })
}

fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

/// None when the app has not written one yet.
fn read_diff(dir: &Path) -> Cast<Option<Vec<DiffRepo>>> {
    let Some(Value::Object(raw)) = read_json(&dir.join("diff.json")) else { return Ok(None) };
    let Some(Value::Array(repos)) = raw.get("repos") else { return Ok(None) };
    let mut out = Vec::new();
    for r in repos {
        let Value::Object(r) = r else { continue };
        let (Some(Value::String(repo)), Some(Value::String(_)), Some(Value::Object(payload))) = (r.get("repo"), r.get("dir"), r.get("payload"))
        else {
            continue;
        };
        out.push(DiffRepo { repo: repo.clone(), payload: payload_of(payload)? });
    }
    Ok(Some(out))
}

// ---- the session and comments

struct Session {
    reviewer: Map<String, Value>,
    reviewer_id: String,
    comments_path: String,
}

/// The reviewer, or None for no reviewer.
fn reviewer_of(v: Option<&Value>) -> Option<Map<String, Value>> {
    let Value::Object(j) = v? else { return None };
    let id = j.get("id")?.as_str().filter(|id| !id.is_empty())?;
    let text = |key: &str| j.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    if let Some(name) = text("name") {
        out.insert("name".into(), json!(name));
    }
    for (from, to) in [("provider", "provider"), ("model", "model"), ("writerModel", "writerModel")] {
        if let Some(v) = text(from) {
            out.insert(to.into(), json!(v));
        }
    }
    Some(out)
}

fn read_session(dir: &Path) -> Option<Session> {
    let Value::Object(j) = read_json(&dir.join("session.json"))? else { return None };
    let reviewer = reviewer_of(j.get("reviewer"))?;
    j.get("parentThreadId")?.as_str()?;
    let comments_path = j.get("parentComments")?.as_str()?.to_string();
    let reviewer_id = reviewer["id"].as_str().unwrap_or_default().to_string();
    Some(Session { reviewer, reviewer_id, comments_path })
}

/// The parts of a stored comment the tools read.
struct Comment {
    id: String,
    repo: String,
    path: String,
    old_side: bool,
    start: i64,
    end: i64,
    body: String,
    severity: Option<&'static str>,
    status: &'static str,
    reviewer_id: Option<String>,
    created: i64,
}

const SEVERITIES: [&str; 3] = ["blocker", "suggestion", "nit"];
const STATUSES: [&str; 4] = ["pending", "sent", "addressed", "outdated"];

fn severity_of(v: Option<&Value>) -> Option<&'static str> {
    let w = v?.as_str()?;
    SEVERITIES.iter().find(|s| **s == w).copied()
}

/// None for a record that cannot be placed.
fn comment_of(j: &Map<String, Value>) -> Cast<Option<Comment>> {
    let int = |key: &str| match j.get(key) {
        Some(Value::Number(n)) if !n.is_f64() => n.as_i64(),
        _ => None,
    };
    let (Some(Value::String(id)), Some(Value::String(path)), Some(start), Some(end)) = (j.get("id"), j.get("path"), int("start"), int("end")) else {
        return Ok(None);
    };
    let repo = as_str(j, "repo")?.unwrap_or_default().to_string();
    let old_side = j.get("side").and_then(Value::as_str) == Some("old");
    as_str(j, "scope")?;
    let body = as_str(j, "body")?.unwrap_or_default().to_string();
    let reviewer_id = reviewer_of(j.get("reviewer")).map(|r| r["id"].as_str().unwrap_or_default().to_string());
    let severity = severity_of(j.get("severity"));
    let status = j.get("status").and_then(Value::as_str).and_then(|w| STATUSES.iter().find(|s| **s == w).copied());
    let created =
        j.get("createdAt").and_then(Value::as_str).and_then(crate::link_snapshot::dart_parse_micros).unwrap_or_else(crate::link_snapshot::now_micros);
    Ok(Some(Comment {
        id: id.clone(),
        repo,
        path: path.clone(),
        old_side,
        start,
        end: start.max(end),
        body,
        severity,
        status: status.unwrap_or("pending"),
        reviewer_id,
        created,
    }))
}

/// The inbox's comments, oldest first.
fn inbox_comments(dir: &Path) -> Cast<Vec<Comment>> {
    let Ok(entries) = fs::read_dir(dir.join("inbox")) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() || !path.to_string_lossy().ends_with(".json") {
            continue;
        }
        let Some(Value::Object(raw)) = read_json(&path) else { continue };
        if let Some(c) = comment_of(&raw)? {
            out.push(c);
        }
    }
    out.sort_by_key(|c| c.created);
    Ok(out)
}

/// This reviewer's comments, from the parent's store and
/// then the inbox. Never another reviewer's.
fn own_comments(dir: &Path, session: &Session) -> Cast<Vec<Comment>> {
    let mut out: Vec<Comment> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    if let Some(Value::Object(raw)) = read_json(Path::new(&session.comments_path)) {
        if let Some(Value::Array(list)) = raw.get("comments") {
            for e in list {
                let Value::Object(e) = e else { continue };
                if let Some(c) = comment_of(e)? {
                    if c.reviewer_id.as_deref() == Some(&session.reviewer_id) && seen.insert(c.id.clone()) {
                        out.push(c);
                    }
                }
            }
        }
    }
    for c in inbox_comments(dir)? {
        if c.reviewer_id.as_deref() == Some(&session.reviewer_id) && seen.insert(c.id.clone()) {
            out.push(c);
        }
    }
    Ok(out)
}

// ---- review_diff

fn line_text(l: &Line) -> String {
    let n = |v: Option<i64>| v.map_or("null".to_string(), |n| n.to_string());
    match l.kind {
        Kind::Add => format!("+ {} | {}", n(l.new), l.text),
        Kind::Remove => format!("- {} | {}", n(l.old), l.text),
        Kind::Context => format!("  {} | {}", n(l.new), l.text),
    }
}

fn comment_json(c: &Comment) -> Value {
    let general = c.path.is_empty();
    let mut out = Map::new();
    out.insert("id".into(), json!(c.id));
    if !general && c.start > 0 {
        out.insert("side".into(), json!(if c.old_side { "old" } else { "new" }));
    }
    if !general {
        let lines = if c.start <= 0 {
            "file".to_string()
        } else if c.end > c.start {
            format!("{}-{}", c.start, c.end)
        } else {
            c.start.to_string()
        };
        out.insert("lines".into(), json!(lines));
    }
    if let Some(s) = c.severity {
        out.insert("severity".into(), json!(s));
    }
    out.insert("status".into(), json!(c.status));
    out.insert("body".into(), json!(c.body));
    Value::Object(out)
}

/// [f]'s hunks in pages of about [budget] characters; a
/// hunk that spans pages repeats its header, marked `continued`.
fn pages_of(f: &DiffFile, budget: usize) -> Vec<Vec<Value>> {
    let mut pages: Vec<Vec<Value>> = vec![Vec::new()];
    let mut size = 0usize;
    for h in &f.hunks {
        let mut chunk: Vec<String> = Vec::new();
        let mut continued = false;
        let close = |chunk: &mut Vec<String>, continued: &mut bool, pages: &mut Vec<Vec<Value>>| {
            if chunk.is_empty() {
                return;
            }
            let mut page = Map::new();
            page.insert("header".into(), json!(h.header));
            if *continued {
                page.insert("continued".into(), json!(true));
            }
            page.insert("lines".into(), json!(std::mem::take(chunk)));
            pages.last_mut().expect("one page").push(Value::Object(page));
            *continued = true;
        };
        for l in &h.lines {
            let text = line_text(l);
            let len = dart_len(&text);
            if size > 0 && size + len > budget {
                close(&mut chunk, &mut continued, &mut pages);
                pages.push(Vec::new());
                size = 0;
            }
            chunk.push(text);
            size += len + 1;
        }
        close(&mut chunk, &mut continued, &mut pages);
    }
    pages
}

fn file_json(f: &DiffFile, mine: &[&Comment], hunks: bool) -> Map<String, Value> {
    let mut out = Map::new();
    out.insert("path".into(), json!(f.path));
    if let Some(old) = &f.old_path {
        out.insert("oldPath".into(), json!(old));
    }
    out.insert("change".into(), json!(f.change));
    if let Some(a) = f.added {
        out.insert("added".into(), json!(a));
    }
    if let Some(d) = f.deleted {
        out.insert("removed".into(), json!(d));
    }
    if f.binary {
        out.insert("binary".into(), json!(true));
    }
    if hunks {
        let hunks: Vec<Value> =
            f.hunks.iter().map(|h| json!({"header": h.header, "lines": h.lines.iter().map(line_text).collect::<Vec<_>>()})).collect();
        out.insert("hunks".into(), Value::Array(hunks));
    }
    if !mine.is_empty() {
        out.insert("yourComments".into(), Value::Array(mine.iter().map(|c| comment_json(c)).collect()));
    }
    out
}

fn repo_names(repos: &[DiffRepo]) -> String {
    repos.iter().map(|r| r.repo.as_str()).collect::<Vec<_>>().join(", ")
}

fn review_diff(args: &Map<String, Value>, dir: &Path, session: &Session) -> Cast<String> {
    let Some(repos) = read_diff(dir)? else { return Ok(error_json(NOT_READY)) };
    let want_repo = as_str(args, "repo")?.map(dart_trim);
    let want_path = as_str(args, "path")?.map(dart_trim);
    let page = lenient_int(args.get("page")).unwrap_or(1);
    let mine = own_comments(dir, session)?;
    let on = |repo: &str, path: &str| -> Vec<&Comment> { mine.iter().filter(|c| c.repo == repo && c.path == path).collect() };
    let shown: Vec<&DiffRepo> = repos.iter().filter(|r| want_repo.is_none_or(|w| w.is_empty() || r.repo == w)).collect();
    if shown.is_empty() {
        return Ok(error_json(&format!("No repo \"{}\" in this review. Repos: {}.", want_repo.unwrap_or("null"), repo_names(&repos))));
    }
    let path_given = want_path.is_some_and(|p| !p.is_empty());
    let build = |hunks: bool| -> Map<String, Value> {
        let repos: Vec<Value> = shown
            .iter()
            .map(|r| {
                let p = &r.payload;
                let mut out = Map::new();
                out.insert("repo".into(), json!(r.repo));
                out.insert("branch".into(), json!(p.branch));
                out.insert("target".into(), json!(p.target));
                out.insert("scope".into(), json!(p.scope));
                if let Some(u) = p.unavailable {
                    out.insert("unavailable".into(), json!(p.unavailable_message.clone().unwrap_or_else(|| u.to_string())));
                }
                if p.files_omitted > 0 {
                    out.insert("filesOmitted".into(), json!(p.files_omitted));
                }
                let files: Vec<Value> =
                    if path_given { Vec::new() } else { p.files.iter().map(|f| Value::Object(file_json(f, &on(&r.repo, &f.path), hunks))).collect() };
                out.insert("files".into(), Value::Array(files));
                let general = on(&r.repo, "");
                if !general.is_empty() {
                    out.insert("yourGeneralComments".into(), Value::Array(general.iter().map(|c| comment_json(c)).collect()));
                }
                Value::Object(out)
            })
            .collect();
        let mut out = Map::new();
        out.insert("repos".into(), Value::Array(repos));
        out
    };
    if let Some(want) = want_path.filter(|p| !p.is_empty()) {
        let holding: Vec<&&DiffRepo> = shown.iter().filter(|r| r.payload.files.iter().any(|f| f.path == want)).collect();
        if holding.len() > 1 {
            let names: Vec<&str> = holding.iter().map(|r| r.repo.as_str()).collect();
            return Ok(error_json(&format!("\"{want}\" is in several repos ({}); pass repo.", names.join(", "))));
        }
        if let Some(r) = holding.first() {
            let f = r.payload.files.iter().find(|f| f.path == want).expect("held");
            let pages = pages_of(f, PAGE_CHARS);
            if page < 1 || page as usize > pages.len() {
                return Ok(error_json(&format!("page must be from 1 to {} for \"{want}\".", pages.len())));
            }
            let no_lines = f.hunks.is_empty() && !f.binary && f.churn() > 0;
            let note = if no_lines {
                Some(NO_LINES_NOTE.to_string())
            } else if (page as usize) < pages.len() {
                Some(format!("Page {page} of {}. Call review_diff with page {} for the rest of this file.", pages.len(), page + 1))
            } else {
                None
            };
            let count = pages.len();
            let mut file = file_json(f, &on(&r.repo, &f.path), false);
            file.insert("hunks".into(), Value::Array(pages.into_iter().nth(page as usize - 1).unwrap_or_default()));
            if count > 1 {
                file.insert("page".into(), json!(page));
                file.insert("pages".into(), json!(count));
            }
            let mut out = Map::new();
            out.insert("repo".into(), json!(r.repo));
            out.insert("file".into(), Value::Object(file));
            if let Some(note) = note {
                out.insert("note".into(), json!(note));
            }
            return Ok(json_out(Value::Object(out)));
        }
        return Ok(error_json(&format!("\"{want}\" is not in this review's diff.")));
    }
    // Sized from the lines first, so a diff far past the limit is never
    // serialised only to be thrown away.
    let estimate: usize = shown
        .iter()
        .flat_map(|r| &r.payload.files)
        .flat_map(|f| &f.hunks)
        .map(|h| dart_len(&h.header) + h.lines.iter().map(|l| dart_len(&l.text) + 16).sum::<usize>())
        .sum();
    if estimate <= MAX_CHARS {
        let full = json_out(Value::Object(build(true)));
        if dart_len(&full) <= MAX_CHARS {
            return Ok(full);
        }
    }
    let mut out = build(false);
    out.insert("note".into(), json!("The whole diff is too large to return at once. Call review_diff with repo and path for each file's lines."));
    Ok(json_out(Value::Object(out)))
}

// ---- review_findings

fn list<'a>(j: &'a Map<String, Value>, key: &str) -> Cast<&'a [Value]> {
    as_list(j, key)
}

fn text_or_empty(j: &Map<String, Value>, key: &str) -> String {
    j.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
}

fn insert_nonempty(out: &mut Map<String, Value>, key: &str, value: String) {
    if !value.is_empty() {
        out.insert(key.into(), json!(value));
    }
}

const SOURCES: [&str; 4] = ["npm-audit", "dependabot", "dart-analyze", "eslint"];

fn source_of(v: Option<&Value>) -> Option<&'static str> {
    let w = v?.as_str()?;
    SOURCES.iter().find(|s| **s == w).copied()
}

fn summary_of(j: &Map<String, Value>) -> Cast<Option<Value>> {
    let Some(Value::String(repo)) = j.get("repo") else { return Ok(None) };
    let n = |k: &str| match j.get(k) {
        Some(Value::Number(n)) if !n.is_f64() => n.as_i64().unwrap_or(0),
        _ => 0,
    };
    let deps: Vec<String> = as_list(j, "dependencyFiles")?.iter().filter_map(Value::as_str).map(String::from).collect();
    let mut out = Map::new();
    out.insert("repo".into(), json!(repo));
    out.insert("files".into(), json!(n("files")));
    out.insert("added".into(), json!(n("added")));
    out.insert("removed".into(), json!(n("removed")));
    if !deps.is_empty() {
        out.insert("dependencyFiles".into(), json!(deps));
    }
    Ok(Some(Value::Object(out)))
}

fn vuln_of(j: &Map<String, Value>) -> Option<Value> {
    let package = j.get("package")?.as_str()?;
    let source = source_of(j.get("source"))?;
    let raw = j.get("severity").map_or("null".to_string(), dart_string).to_lowercase();
    let severity = match raw.as_str() {
        "medium" => "moderate",
        s @ ("critical" | "high" | "moderate" | "low" | "unknown") => s,
        _ => "unknown",
    };
    let mut out = Map::new();
    out.insert("repo".into(), json!(text_or_empty(j, "repo")));
    out.insert("package".into(), json!(package));
    insert_nonempty(&mut out, "ecosystem", text_or_empty(j, "ecosystem"));
    insert_nonempty(&mut out, "installed", text_or_empty(j, "installed"));
    insert_nonempty(&mut out, "fixed", text_or_empty(j, "fixed"));
    out.insert("severity".into(), json!(severity));
    out.insert("source".into(), json!(source));
    insert_nonempty(&mut out, "title", text_or_empty(j, "title"));
    insert_nonempty(&mut out, "url", text_or_empty(j, "url"));
    if j.get("introduced") == Some(&Value::Bool(true)) {
        out.insert("introduced".into(), json!(true));
    }
    Some(Value::Object(out))
}

fn quality_of(j: &Map<String, Value>) -> Option<Value> {
    let int = |k: &str| match j.get(k) {
        Some(Value::Number(n)) if !n.is_f64() => n.as_i64(),
        _ => None,
    };
    let path = j.get("path")?.as_str()?;
    let line = int("line")?;
    let source = source_of(j.get("source"))?;
    let raw = j.get("severity").map_or("null".to_string(), dart_string).to_lowercase();
    let severity = if matches!(raw.as_str(), "error" | "warning" | "info") { raw } else { "info".to_string() };
    let column = int("column").unwrap_or(0);
    let mut out = Map::new();
    out.insert("repo".into(), json!(text_or_empty(j, "repo")));
    out.insert("path".into(), json!(path));
    out.insert("line".into(), json!(line));
    if column > 0 {
        out.insert("column".into(), json!(column));
    }
    out.insert("severity".into(), json!(severity));
    out.insert("message".into(), json!(text_or_empty(j, "message")));
    insert_nonempty(&mut out, "rule", text_or_empty(j, "rule"));
    out.insert("source".into(), json!(source));
    Some(Value::Object(out))
}

fn source_status_of(j: &Map<String, Value>) -> Option<Value> {
    let source = source_of(j.get("source"))?;
    let outcome = match j.get("outcome").and_then(Value::as_str) {
        Some("ran") => "ran",
        Some("plan") => "plan",
        _ => "failed",
    };
    let mut out = Map::new();
    out.insert("source".into(), json!(source));
    insert_nonempty(&mut out, "repo", text_or_empty(j, "repo"));
    out.insert("outcome".into(), json!(outcome));
    insert_nonempty(&mut out, "message", text_or_empty(j, "message"));
    Some(Value::Object(out))
}

/// Microseconds since the epoch as a UTC ISO 8601 timestamp.
fn dart_utc_iso(micros: i64) -> String {
    let secs = micros.div_euclid(1_000_000);
    let sub = micros.rem_euclid(1_000_000);
    let at = chrono::DateTime::from_timestamp(secs, 0).unwrap_or_default();
    let base = at.format("%Y-%m-%dT%H:%M:%S").to_string();
    let (ms, us) = (sub / 1000, sub % 1000);
    if us == 0 {
        format!("{base}.{ms:03}Z")
    } else {
        format!("{base}.{ms:03}{us:03}Z")
    }
}

fn findings_json(raw: &Value) -> Cast<Map<String, Value>> {
    let empty = Map::new();
    let j = raw.as_object().unwrap_or(&empty);
    let maps = |items: &[Value]| -> Vec<Map<String, Value>> { items.iter().filter_map(|v| v.as_object().cloned()).collect() };
    let mut summary = Vec::new();
    for s in maps(list(j, "summary")?) {
        if let Some(v) = summary_of(&s)? {
            summary.push(v);
        }
    }
    let vulns: Vec<Value> = maps(list(j, "vulnerabilities")?).iter().filter_map(vuln_of).collect();
    let quality: Vec<Value> = maps(list(j, "codeQuality")?).iter().filter_map(quality_of).collect();
    let sources: Vec<Value> = maps(list(j, "sources")?).iter().filter_map(source_status_of).collect();
    let mut out = Map::new();
    out.insert("summary".into(), Value::Array(summary));
    out.insert("vulnerabilities".into(), Value::Array(vulns));
    out.insert("codeQuality".into(), Value::Array(quality));
    out.insert("sources".into(), Value::Array(sources));
    if let Some(at) = j.get("checkedAt").and_then(Value::as_str).and_then(crate::link_snapshot::dart_parse_micros) {
        out.insert("checkedAt".into(), json!(dart_utc_iso(at)));
    }
    Ok(out)
}

fn review_findings(dir: &Path, session: &Session) -> Cast<String> {
    let Some(raw) = read_json(&dir.join("findings.json")).filter(|v| !v.is_null()) else {
        return Ok(error_json("The board is still gathering this review's findings; try again in a moment."));
    };
    let mut out = findings_json(&raw)?;
    out.insert("yourComments".into(), json!(own_comments(dir, session)?.len()));
    Ok(json_out(Value::Object(out)))
}

// ---- add_review_comment

/// `rc-` and six hex digits.
fn new_id() -> String {
    let n: u32 = rand::random::<u32>() & 0xff_ffff;
    format!("rc-{n:06x}")
}

fn write_atomically(file: &Path, contents: &str) -> std::io::Result<()> {
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = PathBuf::from(format!("{}.tmp-{}-{}", file.display(), std::process::id(), rand::random::<u32>()));
    fs::write(&tmp, contents)?;
    if fs::rename(&tmp, file).is_err() {
        let _ = fs::remove_file(file);
        fs::rename(&tmp, file)?;
    }
    Ok(())
}

/// A new comment's record, as `ReviewComment.toJson` writes it.
struct NewComment<'a> {
    repo: &'a str,
    path: &'a str,
    old_side: bool,
    start: i64,
    end: i64,
    excerpt: Vec<String>,
    before: Vec<String>,
    after: Vec<String>,
    scope: &'a str,
    body: &'a str,
    severity: &'a str,
}

/// Writes [c] into the inbox (`submit`) and returns its id.
fn submit(dir: &Path, session: &Session, c: NewComment) -> Cast<String> {
    let id = new_id();
    let at = crate::threads::dart_utc_now();
    let mut out = Map::new();
    out.insert("id".into(), json!(id));
    out.insert("repo".into(), json!(c.repo));
    out.insert("path".into(), json!(c.path));
    out.insert("side".into(), json!(if c.old_side { "old" } else { "new" }));
    out.insert("start".into(), json!(c.start));
    out.insert("end".into(), json!(c.end));
    out.insert("excerpt".into(), json!(c.excerpt));
    if !c.before.is_empty() {
        out.insert("before".into(), json!(c.before));
    }
    if !c.after.is_empty() {
        out.insert("after".into(), json!(c.after));
    }
    out.insert("scope".into(), json!(c.scope));
    out.insert("body".into(), json!(c.body));
    out.insert("author".into(), json!("agent"));
    out.insert("reviewer".into(), Value::Object(session.reviewer.clone()));
    out.insert("severity".into(), json!(c.severity));
    out.insert("status".into(), json!("pending"));
    out.insert("createdAt".into(), json!(at));
    out.insert("updatedAt".into(), json!(at));
    let file = dir.join("inbox").join(format!("{id}.json"));
    write_atomically(&file, &crate::protocol::dart_json(&Value::Object(out)))
        .map_err(|e| format!("FileSystemException: Cannot write file, path = '{}' ({e})", file.display()))?;
    Ok(id)
}

fn add_comment(args: &Map<String, Value>, dir: &Path, session: &Session) -> Cast<String> {
    let Some(repos) = read_diff(dir)? else { return Ok(error_json(NOT_READY)) };
    let path = as_str(args, "path")?.map(dart_trim).unwrap_or_default().to_string();
    let body = as_str(args, "body")?.map(dart_trim).unwrap_or_default().to_string();
    let start = lenient_int(args.get("start_line"));
    let end_given = lenient_int(args.get("end_line"));
    let end = end_given.or(start);
    let severity = severity_of(args.get("severity"));
    if body.is_empty() {
        return Ok(error_json("body is required."));
    }
    if start.is_none() && end_given.is_some() {
        return Ok(error_json("end_line needs start_line."));
    }
    if path.is_empty() && start.is_some() {
        return Ok(error_json("start_line needs path: the file the lines are in."));
    }
    let Some(severity) = severity else { return Ok(error_json("severity must be blocker, suggestion or nit.")) };
    let old_side = args.get("side").and_then(Value::as_str) == Some("old");
    let mut repo_name = as_str(args, "repo")?.map(dart_trim).unwrap_or_default().to_string();
    if repo_name.is_empty() && path.is_empty() {
        // A general comment on a multi-repo review files under the first
        // repo; it is sent with the rest either way.
        repo_name = repos.first().map(|r| r.repo.clone()).unwrap_or_default();
    }
    if repo_name.is_empty() {
        let holding: Vec<&str> = repos.iter().filter(|r| r.payload.files.iter().any(|f| f.path == path)).map(|r| r.repo.as_str()).collect();
        if holding.len() != 1 {
            return Ok(error_json(&if holding.is_empty() {
                format!("\"{path}\" is not in this review's diff.")
            } else {
                format!("\"{path}\" is in several repos ({}); pass repo.", holding.join(", "))
            }));
        }
        repo_name = holding[0].to_string();
    }
    let Some(repo) = repos.iter().find(|r| r.repo == repo_name) else {
        return Ok(error_json(&format!("No repo \"{repo_name}\" in this review. Repos: {}.", repo_names(&repos))));
    };
    let scope = repo.payload.scope;
    let (Some(start), false) = (start, path.is_empty()) else {
        if !path.is_empty() && !repo.payload.files.iter().any(|f| f.path == path) {
            return Ok(error_json(&format!("\"{path}\" is not in {repo_name}'s diff.")));
        }
        let comment = NewComment {
            repo: &repo.repo,
            path: &path,
            old_side: false,
            start: 0,
            end: 0,
            excerpt: Vec::new(),
            before: Vec::new(),
            after: Vec::new(),
            scope,
            body: &body,
            severity,
        };
        let id = submit(dir, session, comment)?;
        let mut out = Map::new();
        out.insert("ok".into(), json!(true));
        out.insert("id".into(), json!(id));
        out.insert("repo".into(), json!(repo.repo));
        if !path.is_empty() {
            out.insert("path".into(), json!(path));
        }
        out.insert("lines".into(), json!(if path.is_empty() { "general" } else { "file" }));
        out.insert("status".into(), json!("pending"));
        return Ok(json_out(Value::Object(out)));
    };
    let Some(file) = repo.payload.files.iter().find(|f| f.path == path) else {
        return Ok(error_json(&format!("\"{path}\" is not in {repo_name}'s diff.")));
    };
    let end = end.unwrap_or(start);
    // The range's lines on that side, with context.
    let (lo, hi) = (start.min(end), start.max(end));
    let lines: Vec<(i64, &str)> =
        file.hunks.iter().flat_map(|h| &h.lines).filter_map(|l| if old_side { l.old } else { l.new }.map(|n| (n, l.text.as_str()))).collect();
    let first = lines.iter().position(|(n, _)| *n >= lo).filter(|&i| lines[i].0 <= hi);
    let Some(first) = first else {
        let side = if old_side { "old" } else { "new" };
        return Ok(error_json(&format!(
            "Lines {start}-{end} of {path} are not in the diff on the {side} side. Use the line numbers review_diff shows."
        )));
    };
    let mut last = first;
    while last + 1 < lines.len() && lines[last + 1].0 <= hi {
        last += 1;
    }
    let texts = |from: usize, to: usize| -> Vec<String> { lines[from..to].iter().map(|(_, t)| t.to_string()).collect() };
    let (first_line, last_line) = (lines[first].0, lines[last].0);
    let comment = NewComment {
        repo: &repo.repo,
        path: &file.path,
        old_side,
        start: first_line,
        end: last_line,
        excerpt: texts(first, last + 1),
        before: texts(first.saturating_sub(CONTEXT_LINES), first),
        after: texts(last + 1, lines.len().min(last + 1 + CONTEXT_LINES)),
        scope,
        body: &body,
        severity,
    };
    let id = submit(dir, session, comment)?;
    let lines = if last_line > first_line { format!("{first_line}-{last_line}") } else { first_line.to_string() };
    Ok(json_out(json!({
        "ok": true,
        "id": id,
        "repo": repo.repo,
        "path": file.path,
        "side": if old_side { "old" } else { "new" },
        "lines": lines,
        "status": "pending",
    })))
}
