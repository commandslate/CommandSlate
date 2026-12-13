// The Cloudflare fleet map and its agent tools, `fleet_search` and
// `fleet_worker`: every
// Worker the wrangler configs under the workspace's folders (and the fleet
// roots the operator added) describe, how they call each other and what they
// share, cached in `<workspaceDir>/deploys/fleet_cache.json`. A JSON config
// that does not parse is recorded with its parse error (`dart_json.rs`).

use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::tools::{json_out, Answer};
use crate::protocol::dart_json;

pub const NAMES: [&str; 2] = ["fleet_search", "fleet_worker"];

/// The wrangler config names, in the order wrangler prefers them.
const CONFIGS: [&str; 3] = ["wrangler.jsonc", "wrangler.json", "wrangler.toml"];
const SKIP: [&str; 9] = ["node_modules", "dist", "build", "out", "target", "vendor", "coverage", "bower_components", "__pycache__"];
const MAX_DEPTH: usize = 8;
const REWALK_AFTER: Duration = Duration::from_secs(10 * 60);
const CACHE_VERSION: i64 = 2;

// ---- the model

#[derive(Clone)]
struct Route {
    pattern: String,
    zone: Option<String>,
    custom_domain: bool,
}

#[derive(Clone)]
struct Binding {
    kind: String,
    name: String,
    target: Option<String>,
    detail: Option<String>,
}

impl Binding {
    fn resource_key(&self) -> Option<String> {
        match self.kind.as_str() {
            "kv" | "d1" | "r2" | "analytics_engine" | "vectorize" | "hyperdrive" | "secrets_store" | "dispatch_namespace" => {
                self.target.as_ref().map(|t| format!("{}:{t}", self.kind))
            }
            "queue_producer" | "queue_consumer" => Some(format!("queue:{}", self.target.as_deref().unwrap_or("null"))),
            _ => None,
        }
    }

    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("kind".into(), json!(self.kind));
        m.insert("name".into(), json!(self.name));
        if let Some(t) = &self.target {
            m.insert("target".into(), json!(t));
        }
        if let Some(d) = &self.detail {
            m.insert("detail".into(), json!(d));
        }
        Value::Object(m)
    }
}

#[derive(Clone)]
struct Worker {
    name: String,
    config_path: String,
    env: Option<String>,
    main: Option<String>,
    compatibility_date: Option<String>,
    workers_dev: Option<bool>,
    routes: Vec<Route>,
    crons: Vec<String>,
    bindings: Vec<Binding>,
    vars: Vec<String>,
    logs: Option<bool>,
    traces: Option<bool>,
    also_at: Vec<String>,
}

impl Worker {
    /// `calls`: the bindings that reach another Worker.
    fn calls(&self) -> impl Iterator<Item = &Binding> {
        self.bindings.iter().filter(|b| {
            b.target.as_deref().is_some_and(|t| t != self.name)
                && ["service", "durable_object", "tail_consumer", "workflow"].contains(&b.kind.as_str())
        })
    }

    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("name".into(), json!(self.name));
        m.insert("configPath".into(), json!(self.config_path));
        let mut opt = |k: &str, v: &Option<String>| {
            if let Some(v) = v {
                m.insert(k.into(), json!(v));
            }
        };
        opt("env", &self.env);
        opt("main", &self.main);
        opt("compatibilityDate", &self.compatibility_date);
        if let Some(v) = self.workers_dev {
            m.insert("workersDev".into(), json!(v));
        }
        if !self.routes.is_empty() {
            let routes: Vec<Value> = self
                .routes
                .iter()
                .map(|r| {
                    let mut o = Map::new();
                    o.insert("pattern".into(), json!(r.pattern));
                    if let Some(z) = &r.zone {
                        o.insert("zone".into(), json!(z));
                    }
                    if r.custom_domain {
                        o.insert("customDomain".into(), json!(true));
                    }
                    Value::Object(o)
                })
                .collect();
            m.insert("routes".into(), json!(routes));
        }
        if !self.crons.is_empty() {
            m.insert("crons".into(), json!(self.crons));
        }
        if !self.bindings.is_empty() {
            m.insert("bindings".into(), json!(self.bindings.iter().map(Binding::to_json).collect::<Vec<_>>()));
        }
        if !self.vars.is_empty() {
            m.insert("vars".into(), json!(self.vars));
        }
        if let Some(v) = self.logs {
            m.insert("logs".into(), json!(v));
        }
        if let Some(v) = self.traces {
            m.insert("traces".into(), json!(v));
        }
        if !self.also_at.is_empty() {
            m.insert("alsoAt".into(), json!(self.also_at));
        }
        Value::Object(m)
    }

    /// A Worker read back from the cache.
    fn from_json(j: &Value) -> Worker {
        let s = |k: &str| j.get(k).and_then(Value::as_str).map(String::from);
        let text = |v: &Value| match v {
            Value::String(s) => s.clone(),
            other => dart_string(other),
        };
        let list = |k: &str| j.get(k).and_then(Value::as_array).cloned().unwrap_or_default();
        Worker {
            name: j.get("name").map(text).unwrap_or_else(|| "null".into()),
            config_path: j.get("configPath").map(text).unwrap_or_else(|| "null".into()),
            env: s("env"),
            main: s("main"),
            compatibility_date: s("compatibilityDate"),
            workers_dev: j.get("workersDev").and_then(Value::as_bool),
            routes: list("routes")
                .iter()
                .map(|r| Route {
                    pattern: r.get("pattern").map(text).unwrap_or_else(|| "null".into()),
                    zone: r.get("zone").and_then(Value::as_str).map(String::from),
                    custom_domain: r.get("customDomain") == Some(&Value::Bool(true)),
                })
                .collect(),
            crons: list("crons").iter().map(text).collect(),
            bindings: list("bindings")
                .iter()
                .map(|b| Binding {
                    kind: b.get("kind").map(text).unwrap_or_else(|| "null".into()),
                    name: b.get("name").map(text).unwrap_or_else(|| "null".into()),
                    target: b.get("target").and_then(Value::as_str).map(String::from),
                    detail: b.get("detail").and_then(Value::as_str).map(String::from),
                })
                .collect(),
            vars: list("vars").iter().map(text).collect(),
            logs: j.get("logs").and_then(Value::as_bool),
            traces: j.get("traces").and_then(Value::as_bool),
            also_at: list("alsoAt").iter().map(text).collect(),
        }
    }
}

/// A decoded JSON value as text: a string bare, anything else as written.
fn dart_string(v: &Value) -> String {
    match v {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => s.clone(),
        Value::Number(n) => match (n.as_i64(), n.as_f64()) {
            (Some(i), _) => i.to_string(),
            (None, Some(f)) if f.fract() == 0.0 && f.abs() < 1e21 => format!("{f:.1}"),
            (None, Some(f)) => f.to_string(),
            _ => n.to_string(),
        },
        other => dart_json(other),
    }
}

// ---- from a config

fn str_of(v: Option<&Value>) -> Option<String> {
    v.and_then(Value::as_str).map(String::from)
}

fn workers_from_config(raw: &Map<String, Value>, path: &str) -> Vec<Worker> {
    let top = str_of(raw.get("name"));
    let mut out = Vec::new();
    if let Some(top) = &top {
        out.push(worker(raw, top, path, None, None));
    }
    if let Some(Value::Object(envs)) = raw.get("env") {
        for (key, section) in envs {
            let Value::Object(m) = section else { continue };
            let name = str_of(m.get("name")).or_else(|| top.as_ref().map(|t| format!("{t}-{key}")));
            let Some(name) = name else { continue };
            out.push(worker(m, &name, path, Some(key.clone()), Some(raw)));
        }
    }
    out
}

fn worker(m: &Map<String, Value>, name: &str, path: &str, env: Option<String>, parent: Option<&Map<String, Value>>) -> Worker {
    let inherit = |k: &str| -> Option<&Value> {
        if m.contains_key(k) {
            m.get(k)
        } else {
            parent.and_then(|p| p.get(k))
        }
    };
    let own_routes = m.contains_key("routes") || m.contains_key("route");
    let route_source = match parent {
        Some(p) if !own_routes => p,
        _ => m,
    };
    let crons = match inherit("triggers") {
        Some(Value::Object(t)) => match t.get("crons") {
            Some(Value::Array(c)) => c.iter().map(dart_string).collect(),
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };
    let observed = |part: &str| -> Option<bool> {
        let Some(Value::Object(obs)) = inherit("observability") else { return None };
        if let Some(Value::Object(own)) = obs.get(part) {
            if let Some(Value::Bool(b)) = own.get("enabled") {
                return Some(*b);
            }
        }
        if part == "logs" {
            if let Some(Value::Bool(b)) = obs.get("enabled") {
                return Some(*b);
            }
        }
        None
    };
    Worker {
        name: name.into(),
        config_path: path.into(),
        env,
        main: str_of(inherit("main")),
        compatibility_date: str_of(inherit("compatibility_date")),
        workers_dev: inherit("workers_dev").and_then(Value::as_bool),
        routes: routes(route_source),
        crons,
        bindings: bindings(m, name),
        vars: match m.get("vars") {
            Some(Value::Object(v)) => v.keys().cloned().collect(),
            _ => Vec::new(),
        },
        logs: observed("logs"),
        traces: observed("traces"),
        also_at: Vec::new(),
    }
}

fn routes(m: &Map<String, Value>) -> Vec<Route> {
    let one = |r: &Value| -> Option<Route> {
        match r {
            Value::String(s) => Some(Route { pattern: s.clone(), zone: None, custom_domain: false }),
            Value::Object(o) => {
                let pattern = o.get("pattern")?.as_str()?.to_string();
                let zone = str_of(o.get("zone_name")).or_else(|| str_of(o.get("zone_id")));
                Some(Route { pattern, zone, custom_domain: o.get("custom_domain") == Some(&Value::Bool(true)) })
            }
            _ => None,
        }
    };
    let mut out: Vec<Route> = m.get("route").and_then(one).into_iter().collect();
    if let Some(Value::Array(list)) = m.get("routes") {
        out.extend(list.iter().filter_map(one));
    }
    out
}

/// `a ?? b`: the first that is not null (a JSON null counts as null).
fn or<'a>(a: Option<&'a Value>, b: Option<&'a Value>) -> Option<&'a Value> {
    a.filter(|v| !v.is_null()).or(b)
}

fn bindings(m: &Map<String, Value>, own: &str) -> Vec<Binding> {
    let mut out = Vec::new();
    let list = |v: Option<&Value>| -> Vec<Map<String, Value>> {
        match v {
            Some(Value::Array(a)) => a.iter().filter_map(Value::as_object).cloned().collect(),
            _ => Vec::new(),
        }
    };
    let mut add = |kind: &str, name: Option<&Value>, target: Option<&Value>, detail: Option<&Value>| {
        let Some(name) = name.and_then(Value::as_str).filter(|n| !n.is_empty()) else { return };
        let text = |v: Option<&Value>| v.and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        out.push(Binding { kind: kind.into(), name: name.into(), target: text(target), detail: text(detail) });
    };
    let selfv = json!(own);
    for b in list(m.get("kv_namespaces")) {
        add("kv", b.get("binding"), or(b.get("id"), b.get("preview_id")), None);
    }
    for b in list(m.get("d1_databases")) {
        add("d1", b.get("binding"), or(b.get("database_id"), b.get("database_name")), b.get("database_name"));
    }
    for b in list(m.get("r2_buckets")) {
        add("r2", b.get("binding"), b.get("bucket_name"), None);
    }
    if let Some(Value::Object(dos)) = m.get("durable_objects") {
        for b in list(dos.get("bindings")) {
            add("durable_object", b.get("name"), or(b.get("script_name"), Some(&selfv)), b.get("class_name"));
        }
    }
    for b in list(m.get("services")) {
        add("service", b.get("binding"), b.get("service"), b.get("entrypoint"));
    }
    if let Some(Value::Object(q)) = m.get("queues") {
        for b in list(q.get("producers")) {
            add("queue_producer", b.get("binding"), b.get("queue"), None);
        }
        for b in list(q.get("consumers")) {
            add("queue_consumer", b.get("queue"), b.get("queue"), None);
        }
    }
    for b in list(m.get("tail_consumers")) {
        add("tail_consumer", b.get("service"), b.get("service"), None);
    }
    for b in list(m.get("workflows")) {
        add("workflow", b.get("binding"), or(b.get("script_name"), Some(&selfv)), b.get("class_name"));
    }
    for b in list(m.get("analytics_engine_datasets")) {
        add("analytics_engine", b.get("binding"), or(b.get("dataset"), b.get("binding")), None);
    }
    for b in list(m.get("vectorize")) {
        add("vectorize", b.get("binding"), b.get("index_name"), None);
    }
    for b in list(m.get("hyperdrive")) {
        add("hyperdrive", b.get("binding"), b.get("id"), None);
    }
    for b in list(m.get("secrets_store_secrets")) {
        add("secrets_store", b.get("binding"), b.get("store_id"), b.get("secret_name"));
    }
    for b in list(m.get("dispatch_namespaces")) {
        add("dispatch_namespace", b.get("binding"), b.get("namespace"), None);
    }
    for b in list(m.get("ratelimits")) {
        let ns = match b.get("namespace_id") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) => Some(json!(s)),
            Some(other) => Some(json!(dart_string(other))),
        };
        add("rate_limiter", b.get("name"), ns.as_ref(), None);
    }
    if let Some(Value::Object(unsafe_)) = m.get("unsafe") {
        for b in list(unsafe_.get("bindings")) {
            if b.get("type").and_then(Value::as_str) == Some("ratelimit") {
                let ns = json!(b.get("namespace_id").filter(|v| !v.is_null()).map(dart_string).unwrap_or_default());
                add("rate_limiter", b.get("name"), Some(&ns), None);
            }
        }
    }
    for b in list(m.get("send_email")) {
        add("send_email", b.get("name"), b.get("destination_address"), None);
    }
    for b in list(m.get("pipelines")) {
        add("pipeline", b.get("binding"), b.get("pipeline"), None);
    }
    if let Some(Value::Object(a)) = m.get("assets") {
        add("assets", a.get("binding"), a.get("directory"), None);
    }
    if let Some(Value::Object(i)) = m.get("images") {
        add("images", i.get("binding"), None, None);
    }
    for b in list(m.get("mtls_certificates")) {
        add("mtls_certificate", b.get("binding"), b.get("certificate_id"), None);
    }
    for key in ["ai", "browser", "version_metadata"] {
        if let Some(Value::Object(o)) = m.get(key) {
            add(key, o.get("binding"), None, None);
        }
    }
    out
}

// ---- the scan

struct Cached {
    mtime: i64,
    size: u64,
    workers: Vec<Worker>,
    error: Option<String>,
}

impl Cached {
    fn to_json(&self) -> Value {
        let mut m = Map::new();
        m.insert("mtime".into(), json!(self.mtime));
        m.insert("size".into(), json!(self.size));
        if !self.workers.is_empty() {
            m.insert("workers".into(), json!(self.workers.iter().map(Worker::to_json).collect::<Vec<_>>()));
        }
        if let Some(e) = &self.error {
            m.insert("error".into(), json!(e));
        }
        Value::Object(m)
    }
}

struct Cache {
    roots: Vec<String>,
    walked_at_ms: i64,
    walked_at: String,
    files: Vec<(String, Cached)>,
}

fn cache_file(ws: &str) -> PathBuf {
    Path::new(ws).join("deploys").join("fleet_cache.json")
}

fn fleet_roots(ws: &str) -> Vec<String> {
    let Ok(text) = fs::read_to_string(Path::new(ws).join("deploys").join("fleet_roots.json")) else { return Vec::new() };
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Array(list)) => list.iter().filter_map(Value::as_str).filter(|r| !r.trim().is_empty()).map(String::from).collect(),
        _ => Vec::new(),
    }
}

/// The fleet cache; None for a missing, damaged or older cache.
fn read_cache(ws: &str) -> Option<Cache> {
    let v: Value = serde_json::from_str(&fs::read_to_string(cache_file(ws)).ok()?).ok()?;
    if v.get("version").and_then(Value::as_i64) != Some(CACHE_VERSION) {
        return None;
    }
    let roots = v.get("roots")?.as_array()?.iter().map(dart_string).collect();
    let walked_at = dart_string(v.get("walkedAt")?);
    let walked_at_ms = crate::questions::dart_time_ms(&walked_at)?;
    crate::questions::dart_time_ms(&dart_string(v.get("scannedAt")?))?;
    let mut files = Vec::new();
    for (path, f) in v.get("files")?.as_object()? {
        files.push((
            path.clone(),
            Cached {
                mtime: f.get("mtime")?.as_i64()?,
                size: f.get("size")?.as_u64()?,
                workers: match f.get("workers") {
                    None | Some(Value::Null) => Vec::new(),
                    Some(Value::Array(w)) => w.iter().map(Worker::from_json).collect(),
                    Some(_) => return None,
                },
                error: match f.get("error") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(e)) => Some(e.clone()),
                    Some(_) => return None,
                },
            },
        ));
    }
    Some(Cache { roots, walked_at_ms, walked_at, files })
}

/// `p.normalize(Directory(r).absolute.path)`.
fn normalized(path: &str, cwd: &str) -> String {
    let joined = if Path::new(path).is_absolute() { PathBuf::from(path) } else { Path::new(cwd).join(path) };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push("..");
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out.to_string_lossy().into_owned()
}

/// Every config under [roots], one per folder (wrangler's pick).
fn walk(roots: &[String]) -> Vec<String> {
    fn visit(dir: &Path, depth: usize, found: &mut BTreeSet<String>) {
        let Ok(entries) = fs::read_dir(dir) else { return };
        for e in entries.flatten() {
            let Ok(kind) = e.file_type() else { continue };
            let name = e.file_name().to_string_lossy().into_owned();
            if kind.is_file() {
                if CONFIGS.contains(&name.as_str()) {
                    found.insert(e.path().to_string_lossy().into_owned());
                }
            } else if kind.is_dir() && depth < MAX_DEPTH && !name.starts_with('.') && !SKIP.contains(&name.as_str()) {
                visit(&e.path(), depth + 1, found);
            }
        }
    }
    let mut found = BTreeSet::new();
    for r in roots {
        let d = Path::new(r);
        if d.is_dir() {
            visit(d, 0, &mut found);
        }
    }
    let mut by_dir: HashMap<String, String> = HashMap::new();
    let rank = |f: &str| CONFIGS.iter().position(|c| Path::new(f).file_name().is_some_and(|n| n == *c)).unwrap_or(9);
    for f in found {
        let dir = Path::new(&f).parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
        match by_dir.get(&dir) {
            Some(have) if rank(have) <= rank(&f) => {}
            _ => {
                by_dir.insert(dir, f);
            }
        }
    }
    let mut out: Vec<String> = by_dir.into_values().collect();
    out.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    out
}

/// Parses one config; Err when its JSON error text cannot be written.
fn parse(path: &str, mtime: i64, size: u64) -> Cached {
    let failed = |error: String| Cached { mtime, size, workers: Vec::new(), error: Some(error) };
    let source = match super::dart_io::read_string(Path::new(path)) {
        Ok(source) => source,
        Err(e) => return failed(format!("Could not read: {e}")),
    };
    let raw = if path.to_lowercase().ends_with(".toml") {
        match super::toml_lite::parse(&source) {
            Ok(raw) => raw,
            Err(why) => return failed(format!("Not valid TOML: {why}")),
        }
    } else {
        let stripped = crate::deploy_cloudflare::strip_json_comments(&source);
        if let Some(e) = super::dart_json::decode_error(&stripped) {
            return failed(format!("Not valid JSON: {e}"));
        }
        match serde_json::from_str::<Value>(&stripped) {
            Ok(Value::Object(m)) => m,
            // A lone surrogate serde refuses names no Worker.
            Err(_) => Map::new(),
            Ok(_) => return failed("Not a JSON object.".into()),
        }
    };
    Cached { mtime, size, workers: workers_from_config(&raw, path), error: None }
}

struct Index {
    workers: Vec<Worker>,
    roots: Vec<String>,
    out: HashMap<String, Vec<Edge>>,
    /// The order the edges went in, for the edge count and the unknown callees.
    edges_from: Vec<String>,
    into: HashMap<String, Vec<Edge>>,
    by_resource: HashMap<String, Vec<String>>,
}

#[derive(Clone)]
struct Edge {
    from: String,
    to: String,
    via: String,
}

impl Edge {
    fn to_json(&self) -> Value {
        json!({"from": self.from, "to": self.to, "via": self.via})
    }
}

struct Scanned {
    index: Index,
    errors: Vec<(String, String)>,
}

fn scan(ws: &str, roots: &[String], rewalk: bool, cwd: &str) -> Scanned {
    let now = chrono::Local::now();
    let now_ms = now.timestamp_millis();
    let started = crate::threads::dart_local_now();
    let mut norm: Vec<String> = roots.iter().filter(|r| !r.trim().is_empty()).map(|r| normalized(r, cwd)).collect();
    norm.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    norm.dedup();
    let cache = read_cache(ws);
    let stale = match &cache {
        None => true,
        Some(c) => rewalk || c.roots != norm || now_ms - c.walked_at_ms > REWALK_AFTER.as_millis() as i64,
    };
    let paths: Vec<String> = match (&cache, stale) {
        (Some(c), false) => c.files.iter().map(|(p, _)| p.clone()).filter(|p| Path::new(p).is_file()).collect(),
        _ => walk(&norm),
    };
    let mut files: Vec<(String, Cached)> = Vec::new();
    let mut old: HashMap<String, Cached> = cache.as_ref().map(|_| HashMap::new()).unwrap_or_default();
    let walked_at = match &cache {
        Some(c) if !stale => c.walked_at.clone(),
        _ => started.clone(),
    };
    if let Some(c) = cache {
        for (p, f) in c.files {
            old.insert(p, f);
        }
    }
    for path in paths {
        let Ok(meta) = fs::metadata(&path) else { continue };
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64);
        let size = meta.len();
        if let Some(was) = old.remove(&path).filter(|o| o.mtime == mtime && o.size == size) {
            files.push((path, was));
            continue;
        }
        let parsed = parse(&path, mtime, size);
        files.push((path, parsed));
    }
    let mut map = Map::new();
    for (p, f) in &files {
        map.insert(p.clone(), f.to_json());
    }
    let cache_text = dart_json(&json!({
        "version": CACHE_VERSION,
        "roots": norm,
        "walkedAt": walked_at,
        "scannedAt": started,
        "files": map,
    }));
    let _ = crate::workspaces::write_file(&cache_file(ws), &cache_text);
    build(files, norm)
}

fn in_main_checkout(config: &str) -> bool {
    let mut d = Path::new(config).parent().map(Path::to_path_buf).unwrap_or_default();
    loop {
        let git = d.join(".git");
        if git.is_dir() {
            return true;
        }
        if git.is_file() {
            return false;
        }
        match d.parent() {
            Some(p) => d = p.to_path_buf(),
            None => return true,
        }
    }
}

fn build(files: Vec<(String, Cached)>, roots: Vec<String>) -> Scanned {
    let mut errors = Vec::new();
    let mut order: Vec<String> = Vec::new();
    let mut by_name: HashMap<String, Vec<Worker>> = HashMap::new();
    for (path, f) in files {
        if let Some(e) = f.error {
            errors.push((path, e));
        }
        for w in f.workers {
            if !by_name.contains_key(&w.name) {
                order.push(w.name.clone());
            }
            by_name.entry(w.name.clone()).or_default().push(w);
        }
    }
    let mut workers = Vec::new();
    for name in order {
        let mut copies = by_name.remove(&name).unwrap_or_default();
        if copies.len() == 1 {
            workers.push(copies.remove(0));
            continue;
        }
        let weight = |w: &Worker| w.routes.len() + w.bindings.len();
        copies.sort_by(|a, b| {
            let (am, bm) = (!in_main_checkout(&a.config_path) as u8, !in_main_checkout(&b.config_path) as u8);
            am.cmp(&bm)
                .then_with(|| a.config_path.encode_utf16().cmp(b.config_path.encode_utf16()))
                .then_with(|| weight(b).cmp(&weight(a)))
                .then_with(|| (a.env.is_some() as u8).cmp(&(b.env.is_some() as u8)))
        });
        let mut kept = copies[0].clone();
        let mut also = Vec::new();
        for c in &copies[1..] {
            if c.config_path != kept.config_path && !also.contains(&c.config_path) {
                also.push(c.config_path.clone());
            }
        }
        kept.also_at = also;
        workers.push(kept);
    }
    Scanned { index: Index::new(workers, roots), errors }
}

impl Index {
    fn new(mut workers: Vec<Worker>, roots: Vec<String>) -> Index {
        workers.sort_by(|a, b| a.name.encode_utf16().cmp(b.name.encode_utf16()));
        let mut ix =
            Index { workers: Vec::new(), roots, out: HashMap::new(), edges_from: Vec::new(), into: HashMap::new(), by_resource: HashMap::new() };
        let mut producers: Vec<(String, Vec<String>)> = Vec::new();
        let mut consumers: HashMap<String, Vec<String>> = HashMap::new();
        for w in &workers {
            for b in w.calls() {
                ix.add_edge(Edge { from: w.name.clone(), to: b.target.clone().unwrap(), via: format!("{} {}", b.kind, b.name) });
            }
            for b in &w.bindings {
                if let Some(key) = b.resource_key() {
                    let set = ix.by_resource.entry(key).or_default();
                    if !set.contains(&w.name) {
                        set.push(w.name.clone());
                    }
                }
                if let Some(t) = &b.target {
                    if b.kind == "queue_producer" {
                        match producers.iter_mut().find(|(k, _)| k == t) {
                            Some((_, l)) => l.push(w.name.clone()),
                            None => producers.push((t.clone(), vec![w.name.clone()])),
                        }
                    }
                    if b.kind == "queue_consumer" {
                        consumers.entry(t.clone()).or_default().push(w.name.clone());
                    }
                }
            }
        }
        for (q, ps) in &producers {
            for p in ps {
                for c in consumers.get(q).cloned().unwrap_or_default() {
                    if *p != c {
                        ix.add_edge(Edge { from: p.clone(), to: c, via: format!("queue {q}") });
                    }
                }
            }
        }
        ix.workers = workers;
        ix
    }

    fn add_edge(&mut self, e: Edge) {
        if !self.out.contains_key(&e.from) {
            self.edges_from.push(e.from.clone());
        }
        self.out.entry(e.from.clone()).or_default().push(e.clone());
        self.into.entry(e.to.clone()).or_default().push(e);
    }

    fn worker(&self, name: &str) -> Option<&Worker> {
        self.workers.iter().find(|w| w.name == name)
    }

    fn callees(&self, name: &str) -> Vec<Edge> {
        self.out.get(name).cloned().unwrap_or_default()
    }

    fn callers(&self, name: &str) -> Vec<Edge> {
        self.into.get(name).cloned().unwrap_or_default()
    }

    fn edge_count(&self) -> usize {
        self.out.values().map(Vec::len).sum()
    }

    fn unknown_callees(&self) -> Vec<String> {
        let mut out: Vec<String> = Vec::new();
        for from in &self.edges_from {
            for e in &self.out[from] {
                if self.worker(&e.to).is_none() && !out.contains(&e.to) {
                    out.push(e.to.clone());
                }
            }
        }
        out
    }

    fn upstream(&self, name: &str, depth: i64) -> Vec<(String, i64, String)> {
        let mut seen = vec![name.to_string()];
        let mut out = Vec::new();
        let mut frontier = vec![name.to_string()];
        let mut hop = 1;
        while hop <= depth && !frontier.is_empty() {
            let mut next = Vec::new();
            for n in &frontier {
                for e in self.callers(n) {
                    if !seen.contains(&e.from) {
                        seen.push(e.from.clone());
                        out.push((e.from.clone(), hop, format!("{} -> {}", e.via, e.to)));
                        next.push(e.from.clone());
                    }
                }
            }
            frontier = next;
            hop += 1;
        }
        out
    }

    fn shared(&self, name: &str) -> Vec<(String, Vec<String>)> {
        let Some(w) = self.worker(name) else { return Vec::new() };
        let mut out: Vec<(String, Vec<String>)> = Vec::new();
        for b in &w.bindings {
            let Some(key) = b.resource_key() else { continue };
            let mut others: Vec<String> = self.by_resource.get(&key).cloned().unwrap_or_default().into_iter().filter(|n| n != name).collect();
            if others.is_empty() {
                continue;
            }
            others.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            match out.iter_mut().find(|(k, _)| *k == key) {
                Some(slot) => slot.1 = others,
                None => out.push((key, others)),
            }
        }
        out
    }

    fn search(&self, query: &str, limit: usize) -> Vec<&Worker> {
        let lower = query.to_lowercase();
        let words: Vec<&str> = lower.split(char::is_whitespace).filter(|w| !w.is_empty()).collect();
        if words.is_empty() {
            return self.workers.iter().take(limit).collect();
        }
        let mut scored: Vec<(u8, &Worker)> = Vec::new();
        for w in &self.workers {
            let name = w.name.to_lowercase();
            let mut parts = vec![name.clone(), w.env.clone().unwrap_or_default()];
            parts.extend(w.routes.iter().map(|r| r.pattern.clone()));
            parts.extend(w.crons.iter().cloned());
            parts.extend(w.bindings.iter().map(|b| format!("{} {} {}", b.kind, b.name, b.target.as_deref().unwrap_or(""))));
            parts.push(w.config_path.clone());
            let hay = parts.join("\n").to_lowercase();
            if !words.iter().all(|word| hay.contains(word)) {
                continue;
            }
            let score = if name == words.join(" ") {
                0
            } else if words.iter().all(|word| name.contains(word)) {
                1
            } else {
                2
            };
            scored.push((score, w));
        }
        scored.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.name.encode_utf16().cmp(b.1.name.encode_utf16())));
        scored.into_iter().take(limit).map(|(_, w)| w).collect()
    }
}

// ---- the tools

fn coverage(s: &Scanned) -> Value {
    let mut m = Map::new();
    m.insert("workers".into(), json!(s.index.workers.len()));
    m.insert("links".into(), json!(s.index.edge_count()));
    m.insert("scannedFolders".into(), json!(s.index.roots));
    m.insert(
        "note".into(),
        json!("Built from wrangler configs in these folders, not from the Cloudflare account. A Worker deployed from somewhere else is not on the map. The operator adds folders from the Cloudflare panel's Fleet section."),
    );
    if !s.errors.is_empty() {
        let mut errors = Map::new();
        for (p, e) in &s.errors {
            errors.insert(p.clone(), json!(e));
        }
        m.insert("unreadableConfigs".into(), Value::Object(errors));
    }
    Value::Object(m)
}

fn row(ix: &Index, w: &Worker) -> Value {
    let mut m = Map::new();
    m.insert("name".into(), json!(w.name));
    if let Some(e) = &w.env {
        m.insert("env".into(), json!(e));
    }
    if !w.routes.is_empty() {
        m.insert("routes".into(), json!(w.routes.iter().take(3).map(|r| r.pattern.clone()).collect::<Vec<_>>()));
    }
    if w.routes.len() > 3 {
        m.insert("moreRoutes".into(), json!(w.routes.len() - 3));
    }
    if !w.crons.is_empty() {
        m.insert("crons".into(), json!(w.crons));
    }
    m.insert("calls".into(), json!(ix.callees(&w.name).len()));
    m.insert("calledBy".into(), json!(ix.callers(&w.name).len()));
    m.insert("config".into(), json!(w.config_path));
    Value::Object(m)
}

fn int_arg(args: &Map<String, Value>, key: &str, default: i64) -> i64 {
    match args.get(key) {
        Some(Value::Number(n)) if n.is_i64() => n.as_i64().unwrap_or(default),
        _ => default,
    }
}

/// Answers [name] for the Cloudflare checkout [dir].
pub fn call(name: &str, args: &Map<String, Value>, dir: &str, workspace: &str, folders: &[String], cwd: &str) -> Answer {
    let mut roots: Vec<String> = folders.to_vec();
    roots.extend(fleet_roots(workspace));
    let rewalk = name == "fleet_search" && args.get("rescan") == Some(&Value::Bool(true));
    let s = scan(workspace, &roots, rewalk, cwd);
    let ix = &s.index;
    if name == "fleet_search" {
        let limit = int_arg(args, "limit", 25).clamp(1, 200) as usize;
        let query = args.get("query").and_then(Value::as_str).unwrap_or("");
        let all = ix.search(query, 100_000);
        let mut out = Map::new();
        out.insert("fleet".into(), coverage(&s));
        out.insert("matched".into(), json!(all.len()));
        out.insert("results".into(), json!(all.iter().take(limit).map(|w| row(ix, w)).collect::<Vec<_>>()));
        if all.len() > limit {
            out.insert("truncated".into(), json!(all.len() - limit));
        }
        return Answer::Text(json_out(Value::Object(out)));
    }
    let mut worker_name = args.get("name").and_then(Value::as_str).map(|n| n.trim().to_string()).unwrap_or_default();
    if worker_name.is_empty() {
        worker_name = crate::deploy::Target::Cloudflare.detect(Path::new(dir)).and_then(|d| d.project).unwrap_or_default();
    }
    if worker_name.is_empty() {
        return Answer::Text(json_out(json!({"ok": false, "error": format!("Pass \"name\": no Worker is configured in {dir}.")})));
    }
    let Some(w) = ix.worker(&worker_name) else {
        return Answer::Text(json_out(json!({
            "ok": false,
            "error": format!("No Worker named \"{worker_name}\" in the fleet map."),
            "closest": ix.search(&worker_name, 5).iter().map(|m| m.name.clone()).collect::<Vec<_>>(),
            "fleet": coverage(&s),
        })));
    };
    let depth = int_arg(args, "depth", 2).clamp(1, 5);
    let callers = ix.callers(&worker_name);
    let upstream = ix.upstream(&worker_name, depth);
    let shared = ix.shared(&worker_name);
    let unknown = ix.unknown_callees();
    let mut shared_with: Vec<&String> = Vec::new();
    for (_, l) in &shared {
        for n in l {
            if !shared_with.contains(&n) {
                shared_with.push(n);
            }
        }
    }
    let mut out = Map::new();
    out.insert("ok".into(), json!(true));
    out.insert(
        "beforeYouChange".into(),
        json!(format!(
            "{} Worker(s) call {worker_name} directly and {} within {depth} hop(s). It shares {} resource(s) with {} other Worker(s). Changing its routes, RPC/fetch interface, queue messages or shared data affects them.",
            callers.len(),
            upstream.len(),
            shared.len(),
            shared_with.len()
        )),
    );
    out.insert("worker".into(), w.to_json());
    out.insert("calledBy".into(), json!(callers.iter().map(Edge::to_json).collect::<Vec<_>>()));
    out.insert("upstream".into(), json!(upstream.iter().take(100).map(|(w, h, v)| json!({"worker": w, "hops": h, "via": v})).collect::<Vec<_>>()));
    if upstream.len() > 100 {
        out.insert("upstreamTruncated".into(), json!(upstream.len() - 100));
    }
    let calls: Vec<Value> = ix
        .callees(&worker_name)
        .iter()
        .map(|e| {
            let mut j = e.to_json();
            if unknown.contains(&e.to) {
                j["notInFleetMap"] = json!(true);
            }
            j
        })
        .collect();
    out.insert("calls".into(), json!(calls));
    let mut shares = Map::new();
    for (k, l) in &shared {
        shares.insert(k.clone(), json!({"workers": l.len(), "sample": l.iter().take(20).collect::<Vec<_>>()}));
    }
    out.insert("shares".into(), Value::Object(shares));
    out.insert("fleet".into(), coverage(&s));
    Answer::Text(json_out(Value::Object(out)))
}

/// The fleet tools' listings.
pub fn definition(name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "fleet_search" => (
            super::tools::prompt("fleet_search"),
            json!({
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Words to match, e.g. \"api.example.com\", \"orders queue\", \"d1 billing\"."},
                    "limit": {"type": "integer", "description": "Most rows to return (default 25, max 200)."},
                    "rescan": {"type": "boolean", "description": "Walk the fleet folders again first (new repos). The map is already refreshed for changed files on every call."},
                },
            }),
        ),
        "fleet_worker" => (
            super::tools::prompt("fleet_worker"),
            json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string", "description": "Worker name (an environment's Worker is \"<name>-<env>\" unless it sets its own name)."},
                    "path": {"type": "string", "description": "Instead of a name: a checkout whose wrangler config names the Worker. Defaults to your working directory."},
                    "depth": {"type": "integer", "description": "How many hops of callers to follow (default 2, max 5)."},
                },
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}
