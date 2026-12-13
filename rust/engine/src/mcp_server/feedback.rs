// The page review and annotation tools: `request_page_review` (a worker asks
// the operator to look at a page), and `get_page_feedback`,
// `resolve_page_feedback` and `find_page_feedback_source` over what the
// operator sent back. The delivery file (`panes/<id>/page_feedback.json`)
// names which annotations were sent; the annotations themselves are read
// fresh from the workspace root's store (`previews/<siteKey>/annotations.json`)
// on every call, never from the thread's pinned dir, because annotations are
// keyed by origin and the app keeps them at the root.

use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::context::Ctx;
use super::tools::{dart_len, dart_trim, error_json, json_out, Answer};

pub const NAMES: [&str; 4] = ["request_page_review", "get_page_feedback", "resolve_page_feedback", "find_page_feedback_source"];

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

/// Tool [name]'s listing for this pane.
pub fn definition(_ctx: &Ctx, name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "request_page_review" => (
            tool_text!("request_page_review"),
            json!({
                "type": "object",
                "properties": {
                    "url": {"type": "string", "description": "The http(s) page to look at, e.g. \"http://localhost:5173/pricing\"."},
                    "note": {"type": "string", "description": "One line on what to look at and why, shown to the operator with the request."},
                },
                "required": ["url"],
            }),
        ),
        "get_page_feedback" => (
            tool_text!("get_page_feedback"),
            json!({
                "type": "object",
                "properties": {
                    "status": {"type": "string", "enum": ["open", "all", "addressed"], "description": "Which to return. Defaults to open - the ones still wanting work."},
                    "route": {"type": "string", "description": "Only annotations made on this route. Omit for all of them."},
                },
            }),
        ),
        "resolve_page_feedback" => (
            tool_text!("resolve_page_feedback"),
            json!({
                "type": "object",
                "properties": {
                    "annotation_id": {"type": "string", "description": "The id printed with the annotation."},
                    "note": {"type": "string", "description": "What you did, or why you did not. Required - an outcome with no explanation tells the operator nothing."},
                    "outcome": {"type": "string", "enum": ["addressed", "declined"], "description": "Defaults to addressed."},
                },
                "required": ["annotation_id", "note"],
            }),
        ),
        "find_page_feedback_source" => (
            tool_text!("find_page_feedback_source"),
            json!({
                "type": "object",
                "properties": {
                    "annotation_id": {"type": "string", "description": "Search for the text this annotation quoted. Either this or text is required."},
                    "text": {"type": "string", "description": "Search for this exact string instead."},
                    "folder": {"type": "string", "description": "Checkout to search. Defaults to the folder this pane is pinned to."},
                },
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Answers tool [name].
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let answered = match name {
        "request_page_review" => request_page_review(ctx, args),
        "get_page_feedback" => get_page_feedback(ctx, args),
        "resolve_page_feedback" => resolve_page_feedback(ctx, args),
        "find_page_feedback_source" => find_page_feedback_source(ctx, args),
        _ => return Answer::Rpc(-32602, format!("Unknown tool: {name}")),
    };
    match answered {
        Ok(text) => Answer::Text(text),
        Err(why) => Answer::Thrown(why),
    }
}

/// What a handler that failed says: its error text.
type Thrown = String;

// ---- argument casts

/// The type name a cast error gives a decoded JSON value.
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

fn cast_error(v: &Value, wanted: &str) -> Thrown {
    format!("type '{}' is not a subtype of type '{wanted}' in type cast", dart_type(v))
}

/// `map[key] as String?`.
fn opt_str<'a>(map: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, Thrown> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(other) => Err(cast_error(other, "String?")),
    }
}

/// `(map[key] as String?)?.trim()`.
fn trimmed<'a>(map: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, Thrown> {
    Ok(opt_str(map, key)?.map(dart_trim))
}

/// Trims the JavaScript whitespace set from one end.
fn is_dart_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{feff}'
}

fn utf16_prefix(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().take(n).collect();
    String::from_utf16_lossy(&units)
}

// ---- dates

/// A parsed timestamp: microseconds since the epoch, and whether UTC.
#[derive(Clone, Copy, Debug)]
struct DartDate {
    micros: i64,
    utc: bool,
}

impl DartDate {
    fn parse(text: &str) -> Option<DartDate> {
        let micros = crate::link_snapshot::dart_parse_micros(text)?;
        // `dart_parse_micros`' grammar: a `Z` or an offset makes it UTC.
        static ZONE: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r"^[+-]?\d{4,6}-?\d\d-?\d\d[ T]\d\d(?::?\d\d(?::?\d\d(?:[.,]\d+)?)?)?( ?[zZ]| ?[-+]\d\d(?::?\d\d)?)$").unwrap()
        });
        let utc = ZONE.is_match(text);
        Some(DartDate { micros, utc })
    }

    /// Local time.
    fn epoch() -> DartDate {
        DartDate { micros: 0, utc: false }
    }

    fn iso(self) -> String {
        use chrono::TimeZone;
        let secs = self.micros.div_euclid(1_000_000);
        let sub = self.micros.rem_euclid(1_000_000);
        let base = if self.utc {
            chrono::Utc.timestamp_opt(secs, 0).single().map(|t| t.format("%Y-%m-%dT%H:%M:%S").to_string())
        } else {
            chrono::Local.timestamp_opt(secs, 0).single().map(|t| t.format("%Y-%m-%dT%H:%M:%S").to_string())
        }
        .unwrap_or_default();
        let (ms, us) = (sub / 1000, sub % 1000);
        let fraction = if us == 0 { format!("{ms:03}") } else { format!("{ms:03}{us:03}") };
        format!("{base}.{fraction}{}", if self.utc { "Z" } else { "" })
    }
}

/// `DateTime.tryParse(map[key] as String? ?? '') ?? epoch`.
fn date_or_epoch(map: &Map<String, Value>, key: &str) -> Result<DartDate, Thrown> {
    Ok(opt_str(map, key)?.and_then(DartDate::parse).unwrap_or_else(DartDate::epoch))
}

// ---- the annotation model

const MAX_PAGE_TEXT: usize = 2000;
const TRUNCATION_MARKER: &str = "[TRUNCATED]";

fn bound(text: &str) -> String {
    let len = dart_len(text);
    if len <= MAX_PAGE_TEXT {
        return text.to_string();
    }
    if len <= MAX_PAGE_TEXT + TRUNCATION_MARKER.len() && text.ends_with(TRUNCATION_MARKER) {
        return text.to_string();
    }
    format!("{}{TRUNCATION_MARKER}", utf16_prefix(text, MAX_PAGE_TEXT))
}

fn bound_or_none(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(bound)
}

const KINDS: [&str; 4] = ["comment", "region", "element", "textEdit"];
const LIFECYCLES: [&str; 3] = ["open", "addressed", "dismissed"];
const ANCHOR_STATES: [&str; 3] = ["resolved", "degraded", "orphaned"];

fn from_wire(v: Option<&Value>, names: &[&'static str], default: &'static str) -> &'static str {
    v.and_then(Value::as_str).and_then(|s| names.iter().find(|n| **n == s).copied()).unwrap_or(default)
}

#[derive(Clone)]
struct Quote {
    exact: String,
    prefix: String,
    suffix: String,
}

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Rect {
    fn from_json(raw: Option<&Value>) -> Option<Rect> {
        let m = raw?.as_object()?;
        let n = |k: &str| m.get(k).and_then(Value::as_f64);
        Some(Rect { x: n("x")?, y: n("y")?, width: n("width")?, height: n("height")? })
    }

    fn to_json(self) -> Value {
        json!({"x": f(self.x), "y": f(self.y), "width": f(self.width), "height": f(self.height)})
    }
}

/// A double as JSON: always with a fraction or an exponent.
fn f(x: f64) -> Value {
    serde_json::Number::from_f64(x).map(Value::Number).unwrap_or(Value::Null)
}

/// `num.round()`: half away from zero.
fn round(x: f64) -> i64 {
    x.round() as i64
}

#[derive(Clone, Default)]
struct Anchor {
    text_quote: Option<Quote>,
    text_position_start: Option<i64>,
    css_path: Option<String>,
    css_path_stable: bool,
    xpath: Option<String>,
    rect: Option<Rect>,
    tag_name: Option<String>,
    screenshot_path: Option<String>,
    region: Option<Rect>,
}

impl Anchor {
    fn from_json(raw: Option<&Value>) -> Result<Anchor, Thrown> {
        let Some(m) = raw.and_then(Value::as_object) else { return Ok(Anchor::default()) };
        let text_quote = m.get("textQuote").and_then(Value::as_object).and_then(|q| {
            let exact = q.get("exact").and_then(Value::as_str).filter(|e| !e.is_empty())?;
            Some(Quote {
                exact: bound(exact),
                prefix: bound_or_none(q.get("prefix")).unwrap_or_default(),
                suffix: bound_or_none(q.get("suffix")).unwrap_or_default(),
            })
        });
        let text_position_start = match m.get("textPositionStart") {
            None | Some(Value::Null) => None,
            Some(Value::Number(n)) => Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64)),
            Some(other) => return Err(cast_error(other, "num?")),
        };
        let css_path = bound_or_none(m.get("cssPath"));
        let css_path_stable = m.get("cssPathStable") == Some(&Value::Bool(true));
        let xpath = bound_or_none(m.get("xpath"));
        let rect = Rect::from_json(m.get("rect"));
        let tag_name = bound_or_none(m.get("tagName"));
        let screenshot_path = opt_str(m, "screenshotPath")?.map(String::from);
        let region = Rect::from_json(m.get("region"));
        Ok(Anchor { text_quote, text_position_start, css_path, css_path_stable, xpath, rect, tag_name, screenshot_path, region })
    }

    fn to_json(&self) -> Value {
        let mut out = Map::new();
        if let Some(q) = &self.text_quote {
            let mut quote = Map::new();
            quote.insert("exact".into(), json!(q.exact));
            if !q.prefix.is_empty() {
                quote.insert("prefix".into(), json!(q.prefix));
            }
            if !q.suffix.is_empty() {
                quote.insert("suffix".into(), json!(q.suffix));
            }
            out.insert("textQuote".into(), Value::Object(quote));
        }
        if let Some(t) = self.text_position_start {
            out.insert("textPositionStart".into(), json!(t));
        }
        if let Some(c) = &self.css_path {
            out.insert("cssPath".into(), json!(c));
        }
        out.insert("cssPathStable".into(), json!(self.css_path_stable));
        if let Some(x) = &self.xpath {
            out.insert("xpath".into(), json!(x));
        }
        if let Some(r) = self.rect {
            out.insert("rect".into(), r.to_json());
        }
        if let Some(t) = &self.tag_name {
            out.insert("tagName".into(), json!(t));
        }
        if let Some(s) = &self.screenshot_path {
            out.insert("screenshotPath".into(), json!(s));
        }
        if let Some(r) = self.region {
            out.insert("region".into(), r.to_json());
        }
        Value::Object(out)
    }
}

#[derive(Clone)]
struct Provenance {
    /// `runSession` or `unknown`.
    source: &'static str,
    checkout_path: Option<String>,
    branch: Option<String>,
    commit: Option<String>,
    note: Option<String>,
}

impl Provenance {
    fn from_json(raw: Option<&Value>) -> Result<Provenance, Thrown> {
        let Some(m) = raw.and_then(Value::as_object) else {
            return Ok(Provenance {
                source: "unknown",
                checkout_path: None,
                branch: None,
                commit: None,
                note: Some("Stored before provenance was recorded.".into()),
            });
        };
        Ok(Provenance {
            source: from_wire(m.get("source"), &["runSession", "unknown"], "unknown"),
            checkout_path: opt_str(m, "checkoutPath")?.map(String::from),
            branch: opt_str(m, "branch")?.map(String::from),
            commit: opt_str(m, "commit")?.map(String::from),
            note: opt_str(m, "note")?.map(String::from),
        })
    }

    fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("source".into(), json!(self.source));
        for (key, value) in [("checkoutPath", &self.checkout_path), ("branch", &self.branch), ("commit", &self.commit), ("note", &self.note)] {
            if let Some(v) = value {
                out.insert(key.into(), json!(v));
            }
        }
        Value::Object(out)
    }

    fn short_commit(&self) -> Option<String> {
        let full = self.commit.as_ref()?;
        Some(if dart_len(full) < 7 { full.clone() } else { utf16_prefix(full, 7) })
    }
}

#[derive(Clone)]
struct Annotation {
    id: String,
    kind: &'static str,
    url: String,
    route: String,
    anchor: Anchor,
    created_at: DartDate,
    note: String,
    before: Option<String>,
    after: Option<String>,
    lifecycle: &'static str,
    anchor_state: &'static str,
    last_resolved_by: Option<String>,
    worker_note: Option<String>,
    provenance: Provenance,
    route_pattern: Option<String>,
    delivered_to: Vec<String>,
}

impl Annotation {
    /// None for an entry that is not one, Err
    /// where one of its casts throws.
    fn from_json(raw: &Value) -> Result<Option<Annotation>, Thrown> {
        let Some(m) = raw.as_object() else { return Ok(None) };
        let (Some(Value::String(id)), Some(kind)) =
            (m.get("id"), m.get("kind").and_then(Value::as_str).and_then(|k| KINDS.iter().find(|n| **n == k)))
        else {
            return Ok(None);
        };
        let url = bound(opt_str(m, "url")?.unwrap_or(""));
        let route = bound(opt_str(m, "route")?.unwrap_or("/"));
        let anchor = Anchor::from_json(m.get("anchor"))?;
        let created_at = date_or_epoch(m, "createdAt")?;
        let note = opt_str(m, "note")?.unwrap_or("").to_string();
        let before = opt_str(m, "before")?.map(bound);
        let after = opt_str(m, "after")?.map(String::from);
        let lifecycle = from_wire(m.get("lifecycle"), &LIFECYCLES, "open");
        let anchor_state = from_wire(m.get("anchorState"), &ANCHOR_STATES, "orphaned");
        let last_resolved_by = opt_str(m, "lastResolvedBy")?.map(String::from);
        let worker_note = opt_str(m, "workerNote")?.map(String::from);
        let provenance = Provenance::from_json(m.get("provenance"))?;
        let route_pattern = opt_str(m, "routePattern")?.map(String::from);
        let delivered_to = match m.get("deliveredTo") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(ids)) => ids.iter().filter_map(Value::as_str).filter(|s| !s.is_empty()).map(String::from).collect(),
            Some(other) => return Err(cast_error(other, "List<dynamic>?")),
        };
        Ok(Some(Annotation {
            id: id.clone(),
            kind,
            url,
            route,
            anchor,
            created_at,
            note,
            before,
            after,
            lifecycle,
            anchor_state,
            last_resolved_by,
            worker_note,
            provenance,
            route_pattern,
            delivered_to,
        }))
    }

    fn to_json(&self) -> Map<String, Value> {
        let mut out = Map::new();
        out.insert("id".into(), json!(self.id));
        out.insert("kind".into(), json!(self.kind));
        out.insert("url".into(), json!(self.url));
        out.insert("route".into(), json!(self.route));
        out.insert("anchor".into(), self.anchor.to_json());
        out.insert("createdAt".into(), json!(self.created_at.iso()));
        out.insert("note".into(), json!(self.note));
        if let Some(b) = &self.before {
            out.insert("before".into(), json!(b));
        }
        if let Some(a) = &self.after {
            out.insert("after".into(), json!(a));
        }
        out.insert("lifecycle".into(), json!(self.lifecycle));
        out.insert("anchorState".into(), json!(self.anchor_state));
        if let Some(r) = &self.last_resolved_by {
            out.insert("lastResolvedBy".into(), json!(r));
        }
        if let Some(w) = &self.worker_note {
            out.insert("workerNote".into(), json!(w));
        }
        out.insert("provenance".into(), self.provenance.to_json());
        out.insert("routePattern".into(), json!(self.route_pattern.clone().unwrap_or_else(|| route_pattern_for(&self.route))));
        if !self.delivered_to.is_empty() {
            out.insert("deliveredTo".into(), json!(self.delivered_to));
        }
        out
    }

    /// The text a source lookup searches for.
    fn quote(&self) -> Option<&str> {
        self.before.as_deref().or(self.anchor.text_quote.as_ref().map(|q| q.exact.as_str()))
    }
}

/// Identifier segments as `:param`.
fn route_pattern_for(route: &str) -> String {
    static DIGITS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\d+$").unwrap());
    static UUID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$").unwrap());
    static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^[0-9a-f]{12,}$").unwrap());
    let path = route.split('?').next().unwrap_or("").split('#').next().unwrap_or("");
    let joined = path
        .split('/')
        .map(|s| if !s.is_empty() && (DIGITS.is_match(s) || UUID.is_match(s) || HEX.is_match(s)) { ":param" } else { s })
        .collect::<Vec<_>>()
        .join("/");
    if joined.is_empty() {
        "/".into()
    } else {
        joined
    }
}

// ---- the store

#[derive(PartialEq, Eq, Clone, Copy)]
enum SiteState {
    Missing,
    Unreadable,
    Loaded,
}

fn annotations_path(root: &str, site_key: &str) -> String {
    let sep = std::path::MAIN_SEPARATOR;
    format!("{root}{sep}previews{sep}{site_key}{sep}annotations.json")
}

fn probe_site(file: &str) -> SiteState {
    if !Path::new(file).is_file() {
        return SiteState::Missing;
    }
    let Ok(text) = fs::read_to_string(file) else { return SiteState::Unreadable };
    if dart_trim(&text).is_empty() {
        return SiteState::Unreadable;
    }
    let Ok(decoded) = serde_json::from_str::<Value>(&text) else { return SiteState::Unreadable };
    let raw = match &decoded {
        Value::Object(m) => m.get("annotations").unwrap_or(&Value::Null),
        other => other,
    };
    if raw.is_array() {
        SiteState::Loaded
    } else {
        SiteState::Unreadable
    }
}

fn read_from_disk(file: &str) -> Result<Vec<Annotation>, Thrown> {
    if !Path::new(file).is_file() {
        return Ok(Vec::new());
    }
    let Ok(text) = fs::read_to_string(file) else { return Ok(Vec::new()) };
    if dart_trim(&text).is_empty() {
        return Ok(Vec::new());
    }
    let Ok(decoded) = serde_json::from_str::<Value>(&text) else { return Ok(Vec::new()) };
    let raw = match &decoded {
        Value::Object(m) => m.get("annotations").cloned().unwrap_or(Value::Null),
        other => other.clone(),
    };
    let Value::Array(entries) = raw else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for entry in &entries {
        if let Some(a) = Annotation::from_json(entry)? {
            out.push(a);
        }
    }
    Ok(out)
}

/// Stores an annotation, read fresh: what is on disk now, with
/// [annotation] in its place, in creation order.
fn put(file: &str, site_key: &str, annotation: Annotation) -> Result<(), Thrown> {
    let hydrated = read_from_disk(file)?;
    let on_disk = read_from_disk(file)?;
    let mut merged: Vec<Annotation> = Vec::new();
    let mut upsert = |a: Annotation, replace: bool| match merged.iter().position(|m| m.id == a.id) {
        Some(at) if replace => merged[at] = a,
        Some(_) => {}
        None => merged.push(a),
    };
    for a in on_disk {
        upsert(a, true);
    }
    for a in hydrated {
        upsert(a, false);
    }
    upsert(annotation, true);
    merged.sort_by_key(|a| a.created_at.micros);
    let annotations: Vec<Value> = merged.iter().map(|a| Value::Object(a.to_json())).collect();
    let payload = json_out(json!({"version": 1, "siteKey": site_key, "annotations": annotations}));
    // Non-fatal, as in the store: the annotation still applies for this call.
    let _ = super::chat_files::write_atomically(file, &payload);
    Ok(())
}

// ---- the delivery

struct Delivery {
    site_key: String,
    url: String,
    route: String,
    annotation_ids: Vec<String>,
}

static SEQ: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^<!--\s*cs-seq:\s*(\d+)\s*-->\s*").unwrap());

/// A `cs-seq` file's body.
fn sequenced_body(content: &str) -> &str {
    match SEQ.find(content) {
        Some(found) => dart_trim(&content[found.end()..]),
        None => dart_trim(content),
    }
}

fn read_delivery(pane_dir: &str) -> Result<Option<Delivery>, Thrown> {
    let file = Path::new(pane_dir).join("page_feedback.json");
    if !file.is_file() {
        return Ok(None);
    }
    let Ok(content) = fs::read_to_string(&file) else { return Ok(None) };
    let body = sequenced_body(&content);
    if body.is_empty() {
        return Ok(None);
    }
    let Ok(Value::Object(decoded)) = serde_json::from_str::<Value>(body) else { return Ok(None) };
    let Some(Value::Array(ids)) = decoded.get("annotationIds") else { return Ok(None) };
    let annotation_ids: Vec<String> = ids.iter().filter_map(Value::as_str).filter(|s| !s.is_empty()).map(String::from).collect();
    if annotation_ids.is_empty() {
        return Ok(None);
    }
    let Some(site_key) = decoded.get("siteKey").and_then(Value::as_str).filter(|s| !s.is_empty()) else { return Ok(None) };
    let url = opt_str(&decoded, "url")?.unwrap_or("").to_string();
    let route = opt_str(&decoded, "route")?.unwrap_or("/").to_string();
    date_or_epoch(&decoded, "deliveredAt")?;
    Ok(Some(Delivery { site_key: site_key.to_string(), url, route, annotation_ids }))
}

/// A delivery, the annotations behind it, and an account of the ones it
/// could not produce.
struct Loaded {
    delivery: Delivery,
    annotations: Vec<Annotation>,
    /// Named by the delivery, not in a store that WAS read: the operator
    /// removed them.
    removed_ids: Vec<String>,
    /// Named by the delivery, unresolvable because the store did not load.
    unresolved_ids: Vec<String>,
    store_state: SiteState,
    store_path: String,
    from_root: bool,
}

fn load_delivered(ctx: &Ctx) -> Result<Option<Loaded>, Thrown> {
    let Some(pane_id) = ctx.pane_id().filter(|p| !p.is_empty()) else { return Ok(None) };
    // This pane's own (thread-pinned) dir first, then the root's, where an
    // older build wrote every pane's delivery.
    let (delivery, from_root) = match read_delivery(&ctx.pane_dir(pane_id))? {
        Some(d) => (d, false),
        None => {
            let root = ctx.workspace_root_dir();
            if root == ctx.workspace_dir() {
                return Ok(None);
            }
            match read_delivery(&format!("{root}/panes/{pane_id}"))? {
                Some(d) => (d, true),
                None => return Ok(None),
            }
        }
    };
    let store_path = annotations_path(ctx.workspace_root_dir(), &delivery.site_key);
    let store_state = probe_site(&store_path);
    let stored = read_from_disk(&store_path)?;
    let find = |id: &str| stored.iter().rev().find(|a| a.id == id);
    let missing: Vec<String> = delivery.annotation_ids.iter().filter(|id| find(id).is_none()).cloned().collect();
    let annotations: Vec<Annotation> = delivery.annotation_ids.iter().filter_map(|id| find(id).cloned()).collect();
    let loaded = store_state == SiteState::Loaded;
    Ok(Some(Loaded {
        annotations,
        removed_ids: if loaded { missing.clone() } else { Vec::new() },
        unresolved_ids: if loaded { Vec::new() } else { missing },
        store_state,
        store_path,
        from_root,
        delivery,
    }))
}

fn plural(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "s"
    }
}

/// It must read as a bug, because it is one.
fn store_failure_sentence(loaded: &Loaded) -> String {
    let key = &loaded.delivery.site_key;
    let what = if loaded.store_state == SiteState::Missing {
        format!("there is no annotation store at all for site key \"{key}\"")
    } else {
        format!("the annotation store for site key \"{key}\" could not be read")
    };
    let n = loaded.delivery.annotation_ids.len();
    format!(
        "THIS IS A DEFECT, NOT AN EMPTY INBOX: a delivery of {n} annotation{} exists for this pane, but {what}. Looked in \"{}\". The operator DID send these - do not tell them there was nothing, and do not resolve or dismiss the ids. Report it to your director as a page-feedback storage fault and name that path.",
        plural(n),
        loaded.store_path
    )
}

// ---- the tools

const REVIEW_REQUEST_SUBMITTED: &str = "Review request delivered to the operator. DO NOT WAIT for an answer - carry on working. If the operator leaves feedback on the page it arrives later as page feedback addressed to this pane (you will see a notice; read it with get_page_feedback). No response is also a legitimate outcome, so never block on this or ask again for the same page.";

const DELIVERY_FROM_ROOT_NOTE: &str = "This delivery was found in the board root rather than under the thread that owns this pane, which means it was sent by a build from before that routing was fixed. The annotations themselves are current - read live from the store - but the delivery itself may be an old one. If it looks stale, ask the operator to send it again.";

const MAX_REVIEW_NOTE: usize = 300;

fn request_page_review(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, Thrown> {
    let Some(id) = ctx.pane_id().filter(|p| !p.is_empty()) else {
        return Ok(error_json("WORKSPACE_PANE_ID is not set for this pane."));
    };
    let Some(raw_url) = trimmed(args, "url")?.filter(|u| !u.is_empty()) else {
        return Ok(error_json("url is required - the page you want looked at."));
    };
    let Some(url) = dart_uri::parse(raw_url).filter(|u| (u.scheme == "http" || u.scheme == "https") && !u.host.is_empty()) else {
        return Ok(error_json("url must be an http(s) URL, e.g. \"http://localhost:5173/pricing\"."));
    };
    let note = trimmed(args, "note")?.unwrap_or("");
    let note = if dart_len(note) <= MAX_REVIEW_NOTE { note.to_string() } else { format!("{}...", utf16_prefix(note, MAX_REVIEW_NOTE)) };
    let file = Path::new(&ctx.pane_dir(id)).join("review_request.json");
    let body = json!({"url": url.text, "note": note, "requestedAt": crate::threads::dart_local_now()});
    let seq = super::channels::next_seq(&file);
    super::channels::write(&file, seq, &body).map_err(|e| format!("FileSystemException: {e}"))?;
    Ok(json_out(json!({"ok": true, "summary": REVIEW_REQUEST_SUBMITTED})))
}

fn get_page_feedback(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, Thrown> {
    let Some(loaded) = load_delivered(ctx)? else {
        return Ok(json_out(json!({
            "status": "none",
            "summary": "No page feedback has been delivered to this pane. Usually that simply means the operator has not sent any - they do it from the board preview panel. If they have told you they sent some, say so rather than assuming they did not: a delivery that was written somewhere this pane does not read looks exactly like this.",
        })));
    };
    // A storage fault is answered before the filter, so it can never read as
    // "nothing matching that filter".
    if loaded.store_state != SiteState::Loaded {
        return Ok(json_out(json!({
            "status": "store_unreadable",
            "url": loaded.delivery.url,
            "route": loaded.delivery.route,
            "count": 0,
            "delivered": loaded.delivery.annotation_ids.len(),
            "unresolved": loaded.unresolved_ids,
            "storePath": loaded.store_path,
            "summary": store_failure_sentence(&loaded),
        })));
    }
    let status = trimmed(args, "status")?.unwrap_or("open");
    let route = trimmed(args, "route")?;
    let filtered: Vec<&Annotation> = loaded
        .annotations
        .iter()
        .filter(|a| status == "all" || (status == "addressed" && a.lifecycle == "addressed") || (status == "open" && a.lifecycle == "open"))
        .filter(|a| route.is_none_or(|r| r.is_empty() || a.route == r))
        .collect();

    let checkout = ctx.folders().into_iter().next();
    let mut sources: Vec<(String, Lookup)> = Vec::new();
    if let Some(checkout) = &checkout {
        for a in &filtered {
            let Some(quote) = a.quote().filter(|q| !q.is_empty()) else { continue };
            let found = lookup_source(ctx, quote, checkout, Some(&a.route));
            match sources.iter_mut().find(|(id, _)| *id == a.id) {
                Some(slot) => slot.1 = found,
                None => sources.push((a.id.clone(), found)),
            }
        }
    }

    let removed = loaded.removed_ids.len();
    let removed_note = if removed == 0 {
        String::new()
    } else {
        format!(
            " {removed} annotation{} from this delivery {} since been removed by the operator (see the removed field) - do not act on or resolve those ids.",
            plural(removed),
            if removed == 1 { "has" } else { "have" }
        )
    };
    let mut by_status = Map::new();
    for a in &loaded.annotations {
        let n = by_status.get(a.lifecycle).and_then(Value::as_i64).unwrap_or(0);
        by_status.insert(a.lifecycle.into(), json!(n + 1));
    }
    let mut routes: Vec<&str> = Vec::new();
    for a in &loaded.annotations {
        if !routes.contains(&a.route.as_str()) {
            routes.push(&a.route);
        }
    }
    let held = by_status.iter().map(|(k, v)| format!("{v} {k}")).collect::<Vec<_>>().join(", ");
    let route_note = match route {
        Some(r) if !r.is_empty() && !routes.contains(&r) => {
            format!(" Nothing in it is on route \"{r}\" - it is on {}.", routes.iter().map(|r| format!("\"{r}\"")).collect::<Vec<_>>().join(", "))
        }
        _ => String::new(),
    };
    let total = loaded.annotations.len();
    let empty_summary = format!(
        "Nothing matched status \"{status}\"{}, but the delivery is NOT empty: it holds {total} annotation{}{}.{route_note} Call this again with status \"all\" to see them before you conclude there is nothing to do.",
        match route {
            Some(r) if !r.is_empty() => format!(" on route \"{r}\""),
            _ => String::new(),
        },
        plural(total),
        if held.is_empty() { String::new() } else { format!(" ({held})") },
    );

    let mut out = Map::new();
    out.insert("status".into(), json!("ok"));
    out.insert("url".into(), json!(loaded.delivery.url));
    out.insert("route".into(), json!(loaded.delivery.route));
    out.insert("count".into(), json!(filtered.len()));
    out.insert("delivered".into(), json!(total));
    out.insert("deliveredByStatus".into(), Value::Object(by_status));
    if removed > 0 {
        out.insert("removed".into(), json!(loaded.removed_ids));
    }
    if loaded.from_root {
        out.insert("deliveryReadFromWorkspaceRoot".into(), json!(true));
    }
    out.insert("markdown".into(), json!(render_markdown(&filtered, Some(&loaded.delivery.url), &sources, checkout.as_deref())));
    out.insert("data".into(), sidecar(&filtered, &sources));
    let lead = if filtered.is_empty() {
        empty_summary
    } else {
        "Read the markdown field. Mark each one with resolve_page_feedback when you have dealt with it.".to_string()
    };
    let root_note = if loaded.from_root { format!(" {DELIVERY_FROM_ROOT_NOTE}") } else { String::new() };
    out.insert("summary".into(), json!(format!("{lead}{removed_note}{root_note}")));
    Ok(json_out(Value::Object(out)))
}

fn resolve_page_feedback(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, Thrown> {
    let annotation_id = trimmed(args, "annotation_id")?;
    let note = trimmed(args, "note")?;
    let Some(annotation_id) = annotation_id.filter(|a| !a.is_empty()) else {
        return Ok(error_json("annotation_id is required."));
    };
    let Some(note) = note.filter(|n| !n.is_empty()) else {
        return Ok(error_json("note is required - an outcome with no explanation tells the operator nothing."));
    };
    let outcome = if args.get("outcome").and_then(Value::as_str) == Some("declined") { "declined" } else { "addressed" };

    let Some(loaded) = load_delivered(ctx)? else {
        return Ok(error_json("No page feedback has been delivered to this pane."));
    };
    let Some(target) = loaded.annotations.iter().find(|a| a.id == annotation_id) else {
        // A storage fault is not a deletion, and a deletion is not a mistake.
        if loaded.unresolved_ids.iter().any(|i| i == annotation_id) {
            return Ok(error_json(&store_failure_sentence(&loaded)));
        }
        if loaded.removed_ids.iter().any(|i| i == annotation_id) {
            return Ok(json_out(json!({
                "ok": true,
                "annotationId": annotation_id,
                "outcome": "removed",
                "summary": "That annotation was removed by the operator after it was sent to you. There is nothing to do and nothing to record - move on to the rest of the delivery.",
            })));
        }
        return Ok(error_json(&format!(
            "No annotation \"{annotation_id}\" in this pane delivery. Call get_page_feedback to see the ids you were given."
        )));
    };
    let mut target = target.clone();
    target.lifecycle = if outcome == "declined" { "dismissed" } else { "addressed" };
    target.worker_note = Some(note.to_string());
    // The workspace root's store.
    put(&loaded.store_path, &loaded.delivery.site_key, target)?;
    let summary = if outcome == "declined" {
        "Recorded as declined with your reason. The operator sees it beside their own words."
    } else {
        "Marked addressed. Your note is shown beside the operator own words on that annotation."
    };
    Ok(json_out(json!({"ok": true, "annotationId": annotation_id, "outcome": outcome, "summary": summary})))
}

fn find_page_feedback_source(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, Thrown> {
    let explicit = trimmed(args, "text")?;
    let annotation_id = trimmed(args, "annotation_id")?;
    let mut quote: Option<String> = explicit.map(String::from);
    let mut route: Option<String> = None;

    if quote.as_deref().is_none_or(str::is_empty) {
        if let Some(annotation_id) = annotation_id.filter(|a| !a.is_empty()) {
            let loaded = load_delivered(ctx)?;
            let target = loaded.as_ref().and_then(|l| l.annotations.iter().find(|a| a.id == annotation_id));
            let Some(target) = target else {
                if let Some(loaded) = loaded.as_ref().filter(|l| l.unresolved_ids.iter().any(|i| i == annotation_id)) {
                    return Ok(error_json(&store_failure_sentence(loaded)));
                }
                if loaded.as_ref().is_some_and(|l| l.removed_ids.iter().any(|i| i == annotation_id)) {
                    return Ok(json_out(json!({
                        "ok": true,
                        "annotationId": annotation_id,
                        "outcome": "removed",
                        "summary": "That annotation was removed by the operator after it was sent to you, so there is nothing to look up.",
                    })));
                }
                return Ok(error_json(&format!("No annotation \"{annotation_id}\" in this pane delivery.")));
            };
            quote = target.quote().map(String::from);
            route = Some(target.route.clone());
            if quote.as_deref().is_none_or(str::is_empty) {
                return Ok(error_json("That annotation quoted no text - it is a region or an element pick, so there is no string to search for."));
            }
        }
    }
    let Some(quote) = quote.filter(|q| !q.is_empty()) else { return Ok(error_json("Pass annotation_id or text.")) };

    let folder = trimmed(args, "folder")?;
    let checkout = match folder.filter(|f| !f.is_empty()) {
        Some(f) => Some(f.to_string()),
        None => ctx.folders().into_iter().next(),
    };
    let Some(checkout) = checkout else { return Ok(error_json("This pane is not pinned to a folder, so pass folder.")) };

    let result = lookup_source(ctx, &quote, &checkout, route.as_deref());
    let empty = result.candidates.is_empty();
    Ok(json_out(json!({
        "status": if empty { "not_found" } else { "ok" },
        "engine": result.engine,
        "searchedCheckout": result.searched_checkout,
        "result": result.to_json(),
        "limits": SOURCE_LOOKUP_CAVEAT,
        "summary": if empty {
            "Not found in this checkout. That is an answer, not an error - the text may be interpolated, live in a locale file under a key, or be served from a database.".to_string()
        } else {
            format!("Candidates only. {SOURCE_LOOKUP_CAVEAT}")
        },
    })))
}

// ---- the markdown

const SOURCE_LOOKUP_CAVEAT: &str = "These are candidates from a plain text search, not an answer. It is wrong in predictable ways: interpolated strings (`Hello ${name}`) never appear literally; localisation keys mean the visible text lives in a locale file rather than where the element is; compiled or generated markup may contain the string or may not contain it at all; text split across elements has no single node holding it; and a string used in forty places will list forty files. Confirm before editing.";

fn source_of<'a>(sources: &'a [(String, Lookup)], id: &str) -> Option<&'a Lookup> {
    sources.iter().find(|(i, _)| i == id).map(|(_, s)| s)
}

fn render_markdown(annotations: &[&Annotation], url: Option<&str>, sources: &[(String, Lookup)], receiving: Option<&str>) -> String {
    let mut b = String::new();
    let line = |b: &mut String, text: &str| {
        b.push_str(text);
        b.push('\n');
    };
    line(&mut b, &format!("## Page feedback{}", url.map(|u| format!(" - {u}")).unwrap_or_default()));
    line(&mut b, "");
    if annotations.is_empty() {
        line(&mut b, "No open annotations.");
        return b;
    }
    for (index, a) in annotations.iter().enumerate() {
        line(&mut b, &format!("### {}. {} ({})", index + 1, kind_title(a.kind), a.lifecycle));
        line(&mut b, "");
        if a.kind == "textEdit" {
            line(&mut b, &format!("- **Before:** {}", fence(a.before.as_deref().unwrap_or(""))));
            line(&mut b, &format!("- **After:**  {}", fence(a.after.as_deref().unwrap_or(""))));
        }
        if !dart_trim(&a.note).is_empty() {
            line(&mut b, &format!("- **What they said:** {}", operator_words(&a.note)));
        }
        line(&mut b, &format!("- **Route:** {}", fence(&a.route)));
        if let Some(pattern) = a.route_pattern.as_ref().filter(|p| **p != a.route) {
            line(&mut b, &format!("  (pattern {})", fence(pattern)));
        }
        if let Some(css) = &a.anchor.css_path {
            let tag = a.anchor.tag_name.as_deref().unwrap_or("element");
            let caveat = if a.anchor.css_path_stable {
                ""
            } else {
                " (position-based path - a sibling reorder invalidates it, so confirm against the screenshot)"
            };
            line(&mut b, &format!("- **Element:** {} at {}{caveat}", fence(tag), fence(css)));
        }
        if let Some(q) = a.anchor.text_quote.as_ref().filter(|_| a.kind != "textEdit") {
            line(&mut b, &format!("- **Text there:** {}", fence(&q.exact)));
        }
        if let Some(r) = a.anchor.rect.filter(|_| a.kind == "region") {
            line(&mut b, &format!("- **Region:** {}x{} at ({}, {}) in page coordinates", round(r.width), round(r.height), round(r.x), round(r.y)));
        }
        line(&mut b, &format!("- **Anchor:** {}", anchor_sentence(a)));
        line(&mut b, &format!("- **Where it was served from:** {}", provenance_sentence(a)));
        let source = source_of(sources, &a.id);
        let searched = source.and_then(|s| s.searched_checkout.as_deref()).or(receiving);
        if let Some(mismatch) = checkout_mismatch_line(a, searched) {
            line(&mut b, &mismatch);
        }
        if let Some(shot) = &a.anchor.screenshot_path {
            line(&mut b, &format!("- **Screenshot:** {}", fence(shot)));
            line(&mut b, "  (open it with `read_image_as_png`)");
        }
        write_sources(&mut b, source, a);
        line(&mut b, &format!("- **Id:** `{}` (pass this to `resolve_page_feedback`)", a.id));
        line(&mut b, "");
    }
    b
}

fn checkout_mismatch_line(a: &Annotation, searched: Option<&str>) -> Option<String> {
    let served = a.provenance.checkout_path.as_deref();
    match (served, searched) {
        (Some(served), Some(searched)) if served != searched => {
            let branch = a.provenance.branch.as_ref().map(|b| format!(" (branch `{b}`)")).unwrap_or_default();
            Some(format!(
                "  - **The page was served from a different checkout than you are standing in.** Served: `{served}`{branch}. Yours: `{searched}`. The same file may differ between them, so what you change here is not necessarily what produced the page."
            ))
        }
        (None, Some(_)) => Some(
            "  - The checkout that served the page was not recorded, so whether your tree is the one that produced it is unknown. Do not assume it was."
                .into(),
        ),
        _ => None,
    }
}

fn write_sources(b: &mut String, source: Option<&Lookup>, a: &Annotation) {
    let mut line = |text: &str| {
        b.push_str(text);
        b.push('\n');
    };
    let Some(source) = source else {
        let quoted = !a.quote().unwrap_or("").is_empty();
        line(if quoted {
            "- **Candidate sources:** not looked up. Call `find_page_feedback_source` with this id to search for the quoted text."
        } else {
            "- **Candidate sources:** none searched for - this annotation quotes no text, so there is no string to grep. Work from the element path, the route and the screenshot."
        });
        return;
    };
    if source.candidates.is_empty() {
        line("- **Candidate sources:** not found in this checkout. That is an answer, not an error - the text may be interpolated, come from a locale file under a key, or be served from a database.");
        return;
    }
    line("- **Candidate sources**");
    for c in &source.candidates {
        line(&format!("  - {}{}", fence(&format!("{}:{}", c.rel_path, c.line)), if c.partial { "  (partial match)" } else { "" }));
    }
    if let Some(partial) = &source.used_partial_query {
        line(&format!(
            "  - The exact text was not found, so these matched the leading literal run of it: {}. That is the interpolated-string case, and the surrounding line is what to read.",
            fence(partial)
        ));
    }
    if source.truncated {
        line("  - More matches existed than are listed.");
    }
    line(&format!("  - {SOURCE_LOOKUP_CAVEAT}"));
    if let (Some(served), Some(searched)) = (&a.provenance.checkout_path, &source.searched_checkout) {
        if served != searched {
            line(&format!(
                "  - Searched `{searched}`, which is NOT the checkout the page was served from. These are candidates in your tree, not proof of what produced the page."
            ));
        }
    }
}

fn sidecar(annotations: &[&Annotation], sources: &[(String, Lookup)]) -> Value {
    let list: Vec<Value> = annotations
        .iter()
        .map(|a| {
            let mut m = a.to_json();
            if let Some(s) = source_of(sources, &a.id) {
                m.insert("sources".into(), s.to_json());
            }
            Value::Object(m)
        })
        .collect();
    json!({"count": annotations.len(), "annotations": list})
}

fn kind_title(kind: &str) -> &'static str {
    match kind {
        "comment" => "Comment",
        "region" => "Region",
        "element" => "Element",
        _ => "Replace text",
    }
}

fn anchor_sentence(a: &Annotation) -> String {
    let suffix = a.last_resolved_by.as_ref().map(|r| format!(" (rule {r})")).unwrap_or_default();
    match a.anchor_state {
        "resolved" => format!("resolved - this is pointing at the element it was made on{suffix}"),
        "degraded" => format!("DEGRADED - the page changed and this was re-attached on weaker evidence{suffix}. Check it is the right element before you edit"),
        _ => format!("ORPHANED - the page changed and this could not be re-attached at all{suffix}. The text, the note and the screenshot are still exact; the element is not. Work from the screenshot"),
    }
}

fn provenance_sentence(a: &Annotation) -> String {
    let p = &a.provenance;
    if p.source == "unknown" {
        let why = p.note.as_ref().map(|w| format!(" - {w}")).unwrap_or_default();
        return format!("NOT RECORDED{why} Do not assume it was your branch.");
    }
    let mut parts = Vec::new();
    if let Some(c) = &p.checkout_path {
        parts.push(format!("`{c}`"));
    }
    if let Some(b) = &p.branch {
        parts.push(format!("branch `{b}`"));
    }
    if let Some(c) = p.short_commit() {
        parts.push(format!("at `{c}`"));
    }
    parts.join(", ")
}

/// A code span the text cannot break out of.
fn fence(raw: &str) -> String {
    let text = visible(raw);
    if text.is_empty() {
        return "(empty)".into();
    }
    let (mut longest, mut run) = (0, 0);
    for c in text.chars() {
        if c == '`' {
            run += 1;
            longest = longest.max(run);
        } else {
            run = 0;
        }
    }
    let fence = "`".repeat(longest + 1);
    let pad = if text.starts_with('`') || text.ends_with('`') { " " } else { "" };
    format!("{fence}{pad}{text}{pad}{fence}")
}

/// Continuation lines indented into the bullet.
fn operator_words(note: &str) -> String {
    dart_trim(note).replace("\r\n", "\n").replace('\r', "\n").replace('\n', "\n  ")
}

/// Line breaks and tabs escaped, edge white space marked.
fn visible(text: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let mut out = text.replace('\r', "\\r").replace('\n', "\\n").replace('\t', "\\t");
    let left = out.trim_start_matches(is_dart_space);
    if left.len() != out.len() {
        out = format!("␣{left}");
    }
    let right = out.trim_end_matches(is_dart_space);
    if right.len() != out.len() {
        out = format!("{right}␣");
    }
    out
}

// ---- the source lookup

const CANDIDATE_LIMIT: usize = 20;
const BUILTIN_MAX_FILE_BYTES: u64 = 512 * 1024;

const SOURCE_EXTENSIONS: [&str; 27] = [
    "dart", "ts", "tsx", "js", "jsx", "vue", "svelte", "html", "htm", "cs", "razor", "cshtml", "py", "rb", "go", "rs", "java", "kt", "swift", "php",
    "erb", "hbs", "ejs", "twig", "jinja", "md", "mdx",
];
const DATA_EXTENSIONS: [&str; 6] = ["json", "yaml", "yml", "arb", "po", "xliff"];

#[derive(Clone)]
struct Candidate {
    rel_path: String,
    line: i64,
    partial: bool,
}

struct Lookup {
    candidates: Vec<Candidate>,
    engine: &'static str,
    searched_checkout: Option<String>,
    used_partial_query: Option<String>,
    truncated: bool,
}

impl Lookup {
    fn none() -> Lookup {
        Lookup { candidates: Vec::new(), engine: "none", searched_checkout: None, used_partial_query: None, truncated: false }
    }

    fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("engine".into(), json!(self.engine));
        if let Some(s) = &self.searched_checkout {
            out.insert("searchedCheckout".into(), json!(s));
        }
        if let Some(q) = &self.used_partial_query {
            out.insert("usedPartialQuery".into(), json!(q));
        }
        out.insert("truncated".into(), json!(self.truncated));
        let candidates: Vec<Value> = self.candidates.iter().map(|c| json!({"path": c.rel_path, "line": c.line, "partial": c.partial})).collect();
        out.insert("candidates".into(), Value::Array(candidates));
        Value::Object(out)
    }
}

/// `rg` beside this executable, else on PATH.
fn rg_command() -> Option<String> {
    let name = if cfg!(windows) { "rg.exe" } else { "rg" };
    if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
        let bundled = dir.join(name);
        if bundled.is_file() {
            return Some(bundled.to_string_lossy().into_owned());
        }
    }
    let ok = Command::new("rg").arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success());
    ok.then(|| "rg".to_string())
}

fn forward_slashes(path: &str) -> String {
    let mut s = path.replace('\\', "/");
    while s.len() > 1 && s.ends_with('/') && !s.ends_with(":/") {
        s.pop();
    }
    s
}

/// Case-insensitive where the file system is.
fn is_within(path: &str, root: &str) -> bool {
    let (mut a, mut b) = (forward_slashes(path), forward_slashes(root));
    if cfg!(any(windows, target_os = "macos")) {
        a = a.to_lowercase();
        b = b.to_lowercase();
    }
    a == b || a.starts_with(&if b.ends_with('/') { b.clone() } else { format!("{b}/") })
}

fn same_path(a: &str, b: &str) -> bool {
    is_within(a, b) && is_within(b, a)
}

fn worktrees_excludes(ctx: &Ctx, search_root: &str) -> Vec<String> {
    let mut globs = vec!["-g".to_string(), "!_worktrees".to_string()];
    let root = forward_slashes(&crate::worktrees::worktrees_root(&ctx.data_root()));
    let base = forward_slashes(search_root);
    if !same_path(&root, &base) && is_within(&root, &base) {
        let prefix = if base.ends_with('/') { base.len() } else { base.len() + 1 };
        globs.extend(["-g".to_string(), format!("!/{}", &root[prefix..])]);
    }
    globs
}

fn lookup_source(ctx: &Ctx, quote: &str, checkout: &str, route: Option<&str>) -> Lookup {
    let trimmed = dart_trim(quote);
    if trimmed.is_empty() || checkout.is_empty() || !Path::new(checkout).is_dir() {
        return Lookup::none();
    }
    let canonical = fs::canonicalize(checkout).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| checkout.to_string());
    let rg = rg_command();
    let run = |needle: &str, partial: bool| match &rg {
        Some(rg) => ripgrep(ctx, rg, &canonical, needle, partial),
        None => builtin_scan(ctx, &canonical, needle, partial),
    };
    let mut candidates = run(trimmed, false);
    let mut partial_query = None;
    if candidates.is_empty() {
        if let Some(reduced) = leading_literal_run(trimmed).filter(|r| r != trimmed) {
            candidates = run(&reduced, true);
            if !candidates.is_empty() {
                partial_query = Some(reduced);
            }
        }
    }
    let truncated = candidates.len() > CANDIDATE_LIMIT;
    let ranked = rank(candidates, route).into_iter().take(CANDIDATE_LIMIT).collect();
    Lookup {
        candidates: ranked,
        engine: if rg.is_some() { "ripgrep" } else { "builtin" },
        searched_checkout: Some(canonical),
        used_partial_query: partial_query,
        truncated,
    }
}

/// `rg --json --fixed-strings`: page copy is not a regex.
fn ripgrep(ctx: &Ctx, command: &str, root: &str, needle: &str, partial: bool) -> Vec<Candidate> {
    use std::io::BufRead;
    let mut args: Vec<String> = ["--json", "--fixed-strings", "--hidden", "-g", "!.git"].map(String::from).to_vec();
    args.extend(worktrees_excludes(ctx, root));
    args.extend(["--max-count", "3", "--", needle, "."].map(String::from));
    let Ok(mut child) = Command::new(command).args(&args).current_dir(root).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn()
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if let Some(stdout) = child.stdout.take() {
        for line in std::io::BufReader::new(stdout).split(b'\n') {
            let Ok(line) = line else { break };
            if line.is_empty() {
                continue;
            }
            if out.len() > CANDIDATE_LIMIT {
                let _ = child.kill();
                break;
            }
            let Ok(event) = serde_json::from_slice::<Value>(&line) else { continue };
            if event.get("type").and_then(Value::as_str) != Some("match") {
                continue;
            }
            let Some(data) = event.get("data").and_then(Value::as_object) else { continue };
            let path = data.get("path").and_then(|p| p.get("text")).and_then(Value::as_str);
            let number = data.get("line_number").and_then(Value::as_i64);
            if let (Some(path), Some(number)) = (path, number) {
                out.push(Candidate { rel_path: normalise(path), line: number, partial });
            }
        }
    }
    let _ = child.wait();
    out
}

/// The built-in scan, over the fallback walk.
fn builtin_scan(ctx: &Ctx, root: &str, needle: &str, partial: bool) -> Vec<Candidate> {
    let mut out = Vec::new();
    for (rel, size) in walk_root(ctx, root, 20000) {
        if out.len() > CANDIDATE_LIMIT {
            break;
        }
        if size > BUILTIN_MAX_FILE_BYTES {
            continue;
        }
        let file = Path::new(root).join(rel.replace('/', std::path::MAIN_SEPARATOR_STR));
        let Ok(text) = fs::read_to_string(&file) else { continue };
        let Some(at) = text.find(needle) else { continue };
        let line = text[..at].matches('\n').count() as i64 + 1;
        out.push(Candidate { rel_path: rel, line, partial });
    }
    out
}

const WALK_SKIP_DIRS: [&str; 9] = [".git", "node_modules", "build", ".dart_tool", "target", "dist", "obj", ".venv", "_worktrees"];

/// (relPath, size), symlinks left out.
fn walk_root(ctx: &Ctx, root: &str, limit: usize) -> Vec<(String, u64)> {
    let ignore = Gitignore::load(root);
    let skip = crate::worktrees::worktrees_root(&ctx.data_root());
    let mut files = Vec::new();
    let mut truncated = false;
    fn walk(dir: &Path, prefix: &str, ignore: &Gitignore, skip: &str, limit: usize, files: &mut Vec<(String, u64)>, truncated: &mut bool) {
        let Ok(children) = fs::read_dir(dir) else { return };
        for child in children.flatten() {
            if *truncated {
                return;
            }
            let name = child.file_name().to_string_lossy().into_owned();
            if name.is_empty() {
                continue;
            }
            let rel = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
            let Ok(kind) = child.file_type() else { continue };
            let path = child.path();
            if kind.is_dir() {
                if WALK_SKIP_DIRS.contains(&name.to_lowercase().as_str()) {
                    continue;
                }
                if same_path(&path.to_string_lossy(), skip) {
                    continue;
                }
                if ignore.matches_dir(&rel, &name) {
                    continue;
                }
                walk(&path, &rel, ignore, skip, limit, files, truncated);
            } else if kind.is_file() {
                if name == ".git" || ignore.matches_file(&rel, &name) {
                    continue;
                }
                if files.len() >= limit {
                    *truncated = true;
                    return;
                }
                let Ok(meta) = child.metadata() else { continue };
                files.push((rel, meta.len()));
            }
        }
    }
    walk(Path::new(root), "", &ignore, &skip, limit, &mut files, &mut truncated);
    files
}

/// The root `.gitignore`, best effort.
#[derive(Default)]
struct Gitignore {
    dir_anchored: Vec<Regex>,
    dir_name: Vec<Regex>,
    any_anchored: Vec<Regex>,
    any_name: Vec<Regex>,
}

impl Gitignore {
    fn load(root: &str) -> Gitignore {
        let mut out = Gitignore::default();
        let Ok(text) = fs::read_to_string(Path::new(root).join(".gitignore")) else { return out };
        for line in text.lines() {
            let mut line = dart_trim(line).to_string();
            if line.is_empty() || line.starts_with('#') || line.starts_with('!') {
                continue;
            }
            let is_dir = line.ends_with('/');
            if is_dir {
                line.pop();
            }
            let anchored = line.starts_with('/') || line.contains('/');
            if let Some(rest) = line.strip_prefix('/') {
                line = rest.to_string();
            }
            let Some(regex) = glob_to_regex(&line) else { continue };
            match (is_dir, anchored) {
                (true, true) => out.dir_anchored.push(regex),
                (true, false) => out.dir_name.push(regex),
                (false, true) => out.any_anchored.push(regex),
                (false, false) => out.any_name.push(regex),
            }
        }
        out
    }

    fn matches_dir(&self, rel: &str, name: &str) -> bool {
        self.dir_anchored.iter().any(|r| r.is_match(rel))
            || self.dir_name.iter().any(|r| r.is_match(name))
            || self.any_anchored.iter().any(|r| r.is_match(rel))
            || self.any_name.iter().any(|r| r.is_match(name))
    }

    fn matches_file(&self, rel: &str, name: &str) -> bool {
        self.any_anchored.iter().any(|r| r.is_match(rel)) || self.any_name.iter().any(|r| r.is_match(name))
    }
}

fn glob_to_regex(glob: &str) -> Option<Regex> {
    let mut sb = String::from("(?i)^");
    let chars: Vec<char> = glob.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        match chars[i] {
            '*' if chars.get(i + 1) == Some(&'*') => {
                sb.push_str(".*");
                i += 1;
            }
            '*' => sb.push_str("[^/]*"),
            '?' => sb.push_str("[^/]"),
            c => sb.push_str(&regex::escape(&c.to_string())),
        }
        i += 1;
    }
    sb.push('$');
    Regex::new(&sb).ok()
}

/// Source files first, route-ish paths, exact hits, shallow first.
fn rank(candidates: Vec<Candidate>, route: Option<&str>) -> Vec<Candidate> {
    let route_words: Vec<String> =
        route.map(|r| r.split('/').filter(|s| dart_len(s) > 2 && *s != ":param").map(str::to_lowercase).collect()).unwrap_or_default();
    let score = |c: &Candidate| {
        let mut value: i64 = 0;
        let ext = if c.rel_path.contains('.') { c.rel_path.rsplit('.').next().unwrap_or("").to_lowercase() } else { String::new() };
        if SOURCE_EXTENSIONS.contains(&ext.as_str()) {
            value -= 100;
        }
        if DATA_EXTENSIONS.contains(&ext.as_str()) {
            value -= 40;
        }
        let lower = c.rel_path.to_lowercase();
        if route_words.iter().any(|w| lower.contains(w.as_str())) {
            value -= 50;
        }
        if c.partial {
            value += 25;
        }
        value + c.rel_path.matches('/').count() as i64
    };
    let mut sorted = candidates;
    sorted.sort_by(|a, b| score(a).cmp(&score(b)).then_with(|| super::chat_files::dart_cmp(&a.rel_path, &b.rel_path)));
    sorted
}

/// The leading half of the words, for interpolated copy.
fn leading_literal_run(quote: &str) -> Option<String> {
    let words: Vec<&str> = quote.split(is_dart_space).filter(|w| !w.is_empty()).collect();
    if words.len() < 2 {
        return None;
    }
    let half = words.len().div_ceil(2);
    let prefix = words[..half].join(" ");
    (dart_len(&prefix) >= 4).then_some(prefix)
}

fn normalise(path: &str) -> String {
    let out = path.replace('\\', "/");
    out.strip_prefix("./").map(String::from).unwrap_or(out)
}

/// What `Uri.tryParse(...)` makes of an http(s) link, and `toString()` of
/// it: scheme and host lowercased, the default port dropped, dot segments
/// removed, and every character a URI cannot hold percent-encoded.
mod dart_uri {
    pub struct Uri {
        pub scheme: String,
        pub host: String,
        pub text: String,
    }

    const UNRESERVED: &str = "-._~";
    const SUB_DELIMS: &str = "!$&'()*+,;=";

    fn hex(b: u8) -> String {
        format!("%{b:02X}")
    }

    /// Percent-encodes what [allowed] does not take, and normalises an
    /// existing escape (unreserved ones decoded, hex uppercased).
    fn normalize(part: &str, allowed: impl Fn(char) -> bool) -> String {
        let bytes = part.as_bytes();
        let mut out = String::new();
        let chars: Vec<(usize, char)> = part.char_indices().collect();
        let mut ci = 0;
        while ci < chars.len() {
            let (at, c) = chars[ci];
            if c == '%' {
                let digits = bytes.get(at + 1..at + 3).and_then(|d| std::str::from_utf8(d).ok()).and_then(|d| u8::from_str_radix(d, 16).ok());
                match digits {
                    Some(b) if b.is_ascii_alphanumeric() || UNRESERVED.contains(b as char) => {
                        out.push(b as char);
                        ci += 3;
                        continue;
                    }
                    Some(b) => {
                        out.push_str(&hex(b));
                        ci += 3;
                        continue;
                    }
                    None => {
                        out.push_str("%25");
                        ci += 1;
                        continue;
                    }
                }
            }
            if c.is_ascii_alphanumeric() || allowed(c) {
                out.push(c);
            } else {
                let mut buf = [0u8; 4];
                for b in c.encode_utf8(&mut buf).bytes() {
                    out.push_str(&hex(b));
                }
            }
            ci += 1;
        }
        out
    }

    fn path_char(c: char) -> bool {
        UNRESERVED.contains(c) || SUB_DELIMS.contains(c) || matches!(c, ':' | '@' | '/')
    }

    fn query_char(c: char) -> bool {
        path_char(c) || c == '?'
    }

    /// RFC 3986 dot-segment removal.
    fn remove_dots(path: &str) -> String {
        if !path.contains('.') {
            return path.to_string();
        }
        let mut out: Vec<&str> = Vec::new();
        let segments: Vec<&str> = path.split('/').collect();
        let last = segments.len() - 1;
        for (i, seg) in segments.iter().enumerate() {
            match *seg {
                "." => {
                    if i == last {
                        out.push("");
                    }
                }
                ".." => {
                    if out.len() > 1 {
                        out.pop();
                    }
                    if i == last {
                        out.push("");
                    }
                }
                s => out.push(s),
            }
        }
        out.join("/")
    }

    pub fn parse(raw: &str) -> Option<Uri> {
        let colon = raw.find(':')?;
        let scheme = &raw[..colon];
        if scheme.is_empty()
            || !scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c))
        {
            return None;
        }
        let scheme = scheme.to_ascii_lowercase();
        let rest = raw[colon + 1..].replace('\\', "/");
        let (rest, fragment) = match rest.split_once('#') {
            Some((r, f)) => (r.to_string(), Some(f.to_string())),
            None => (rest, None),
        };
        let (rest, query) = match rest.split_once('?') {
            Some((r, q)) => (r.to_string(), Some(q.to_string())),
            None => (rest, None),
        };
        let (authority, path) = match rest.strip_prefix("//") {
            Some(after) => match after.find('/') {
                Some(at) => (Some(after[..at].to_string()), after[at..].to_string()),
                None => (Some(after.to_string()), String::new()),
            },
            None => (None, rest),
        };
        let mut text = format!("{scheme}:");
        let mut host_out = String::new();
        if let Some(authority) = authority {
            let (userinfo, hostport) = match authority.rsplit_once('@') {
                Some((u, h)) => (Some(u.to_string()), h.to_string()),
                None => (None, authority),
            };
            let (host, port) = if hostport.starts_with('[') {
                let close = hostport.find(']')?;
                let host = hostport[..=close].to_string();
                let after = &hostport[close + 1..];
                (host, after.strip_prefix(':').map(String::from))
            } else {
                match hostport.rsplit_once(':') {
                    Some((h, p)) => (h.to_string(), Some(p.to_string())),
                    None => (hostport, None),
                }
            };
            let port = match port.as_deref() {
                None | Some("") => None,
                Some(p) => Some(p.parse::<u32>().ok().filter(|p| *p <= 65535)?),
            };
            let host_text = if host.starts_with('[') {
                host.to_ascii_lowercase()
            } else {
                normalize(&host, |c| UNRESERVED.contains(c) || SUB_DELIMS.contains(c)).to_lowercase()
            };
            host_out = host_text.trim_start_matches('[').trim_end_matches(']').to_string();
            text.push_str("//");
            if let Some(u) = userinfo {
                text.push_str(&normalize(&u, |c| UNRESERVED.contains(c) || SUB_DELIMS.contains(c) || c == ':'));
                text.push('@');
            }
            text.push_str(&host_text);
            let default = match scheme.as_str() {
                "http" => Some(80),
                "https" => Some(443),
                _ => None,
            };
            if let Some(p) = port.filter(|p| Some(*p) != default) {
                text.push_str(&format!(":{p}"));
            }
            text.push_str(&remove_dots(&normalize(&path, path_char)));
        } else {
            text.push_str(&normalize(&path, path_char));
        }
        if let Some(q) = query {
            text.push('?');
            text.push_str(&normalize(&q, query_char));
        }
        if let Some(f) = fragment {
            text.push('#');
            text.push_str(&normalize(&f, query_char));
        }
        Some(Uri { scheme, host: host_out, text })
    }
}
