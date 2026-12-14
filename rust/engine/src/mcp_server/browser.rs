// The browser tools: `browse` (a page read off screen), `open_in_browser`
// (a page put in front of the operator, its text read back) and the three
// `browser_*` tools that drive the thread's built-in browser, grouped by
// risk: `browser_read` looks, `browser_act` works the page, `browser_eval`
// runs the agent's own script. Each is one blocking round trip over a pane
// file the app answers (`browse.json`, `open_preview.json`,
// `browser_control.json`).

use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine as _;
use serde_json::{json, Map, Value};

use super::channels;
use super::context::Ctx;
use super::tools::{dart_len, dart_trim, error_json, json_out, Answer};
use crate::protocol::dart_json;

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 6] = ["browse", "open_in_browser", "browser_read", "browser_act", "browser_eval", "browser_sizes"];

/// The most sizes `browser_sizes` lays a page out at in one call: each is a
/// live page in the operator's Browser. The app holds the same cap
/// (`MAX_FRAMES` in the client's `browser/_lib/sizes.ts`).
pub const MAX_SIZES: usize = 6;

/// The tools that take `frame`: which Sizes canvas frame to work on while
/// `browser_sizes` has the canvas up (the app picks it, the first by default).
const FRAMED: [&str; 3] = ["browser_read", "browser_act", "browser_eval"];
const FRAME_DESCRIPTION: &str = "While the Sizes canvas (browser_sizes) is up: the frame to work on, by id (\"frame-2\") or size (\"phone\", \"1366x768\"); default the first. A navigation in it moves every frame.";

/// `browser_sizes` waits for every size's page, so it gets longer by default.
const SIZES_TIMEOUT_S: i64 = 45;

/// Each browser tool's actions, and the arguments each cannot do without.
/// The schema can only require what every action
/// needs, so the rest is checked before anything reaches the app.
/// A tool's actions, each with the arguments it cannot do without.
type Actions = &'static [(&'static str, &'static [&'static str])];

const ACTIONS: [(&str, Actions); 4] = [
    ("browser_read", &[("snapshot", &[]), ("screenshot", &[]), ("tabs", &[]), ("console", &[]), ("network", &[]), ("wait", &[])]),
    (
        "browser_act",
        &[
            ("navigate", &["url"]),
            ("viewport", &[]),
            ("click", &[]),
            ("hover", &[]),
            ("drag", &[]),
            ("type", &["text"]),
            ("key", &["keys"]),
            ("scroll", &[]),
            ("upload", &["ref", "paths"]),
        ],
    ),
    ("browser_eval", &[("eval", &["code"])]),
    ("browser_sizes", &[("sizes", &["url", "sizes"])]),
];

/// Tool [name]'s listing for this pane.
pub fn definition(ctx: &Ctx, name: &str) -> Option<Value> {
    let description = match name {
        // request_page_review is a worker's tool, and the React client has none.
        "browse" if ctx.is_director() || ctx.env("COMMANDSLATE_CLIENT") == Some("react") => tool_text!("browse"),
        "browse" => format!("{} {}", tool_text!("browse"), tool_text!("browse_page_review")),
        "open_in_browser" => tool_text!("open_in_browser"),
        "browser_read" => tool_text!("browser_read"),
        "browser_act" => tool_text!("browser_act"),
        "browser_eval" => tool_text!("browser_eval"),
        "browser_sizes" => tool_text!("browser_sizes"),
        _ => return None,
    };
    let schema = match name {
        "browse" => json!({
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "The http(s) page to open, e.g. \"https://example.com/docs\"."
                },
                "max_chars": {
                    "type": "integer",
                    "description": "How much page text to return (default 12000, max 60000). The result says whether it was truncated."
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "How long to wait for the page (default 30, max 120)."
                }
            },
            "required": [
                "url"
            ]
        }),
        "open_in_browser" => json!({
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "The http(s) page to open, e.g. \"http://localhost:4321/docs/\"."
                },
                "note": {
                    "type": "string",
                    "description": "Optional one line on what they are being shown, carried onto the tab."
                }
            },
            "required": [
                "url"
            ]
        }),
        "browser_read" => json!({
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "snapshot",
                        "screenshot",
                        "tabs",
                        "console",
                        "network",
                        "wait"
                    ]
                },
                "query": {
                    "type": "string",
                    "description": "snapshot: only lines containing this (any case), e.g. \"sign in\"."
                },
                "max_items": {
                    "type": "integer",
                    "description": "snapshot: default 250, max 1500."
                },
                "include_text": {
                    "type": "boolean",
                    "description": "snapshot: add the visible text (first 8000 chars)."
                },
                "viewport_only": {
                    "type": "boolean",
                    "description": "snapshot: only elements on screen."
                },
                "interactive_only": {
                    "type": "boolean",
                    "description": "snapshot: only elements you can act on."
                },
                "region": {
                    "type": "array",
                    "items": {
                        "type": "number"
                    },
                    "description": "screenshot: [x0, y0, x1, y1] in the last full screenshot's pixels, for a close-up."
                },
                "select": {
                    "type": "string",
                    "description": "tabs: tab id to activate."
                },
                "close": {
                    "type": "string",
                    "description": "tabs: tab id to close."
                },
                "new_tab_url": {
                    "type": "string",
                    "description": "tabs: open this URL in place of the page (the browser is one window, one tab)."
                },
                "errors_only": {
                    "type": "boolean",
                    "description": "console."
                },
                "pattern": {
                    "type": "string",
                    "description": "console: regex, any case."
                },
                "url_pattern": {
                    "type": "string",
                    "description": "network: URL contains this, e.g. \"/api/\"."
                },
                "failed_only": {
                    "type": "boolean",
                    "description": "network."
                },
                "limit": {
                    "type": "integer",
                    "description": "console, network: most recent N (default 100)."
                },
                "text": {
                    "type": "string",
                    "description": "wait: text to wait for."
                },
                "selector": {
                    "type": "string",
                    "description": "wait: CSS selector."
                },
                "gone": {
                    "type": "boolean",
                    "description": "wait: until it disappears."
                },
                "seconds": {
                    "type": "integer",
                    "description": "wait: with no text or selector."
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "Seconds (default 20, max 90)."
                }
            },
            "required": [
                "action"
            ]
        }),
        "browser_act" => json!({
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": [
                        "navigate",
                        "viewport",
                        "click",
                        "hover",
                        "drag",
                        "type",
                        "key",
                        "scroll",
                        "upload"
                    ]
                },
                "url": {
                    "type": "string",
                    "description": "navigate: \"localhost:5173\" gains a scheme."
                },
                "preset": {
                    "type": "string",
                    "enum": [
                        "fit",
                        "phone_small",
                        "phone",
                        "tablet",
                        "laptop",
                        "desktop"
                    ],
                    "description": "viewport: \"fit\" fills the panel."
                },
                "width": {
                    "type": "integer",
                    "description": "viewport: CSS pixels."
                },
                "height": {
                    "type": "integer",
                    "description": "viewport: CSS pixels."
                },
                "ref": {
                    "type": "string",
                    "description": "From the latest snapshot, e.g. \"e12\"."
                },
                "x": {
                    "type": "number",
                    "description": "With y, in the last full screenshot's pixels."
                },
                "y": {
                    "type": "number"
                },
                "to_ref": {
                    "type": "string",
                    "description": "drag: ref to drop on."
                },
                "to_x": {
                    "type": "number",
                    "description": "drag: drop point."
                },
                "to_y": {
                    "type": "number"
                },
                "button": {
                    "type": "string",
                    "enum": [
                        "left",
                        "right",
                        "middle"
                    ],
                    "description": "click."
                },
                "clicks": {
                    "type": "integer",
                    "description": "click: 1-3; 3 selects a line or paragraph."
                },
                "modifiers": {
                    "type": "array",
                    "items": {
                        "type": "string",
                        "enum": [
                            "shift",
                            "ctrl",
                            "alt",
                            "meta"
                        ]
                    },
                    "description": "click: keys held."
                },
                "force": {
                    "type": "boolean",
                    "description": "click: even when something covers it."
                },
                "text": {
                    "type": "string",
                    "description": "type."
                },
                "clear": {
                    "type": "boolean",
                    "description": "type: replace the contents (default true)."
                },
                "submit": {
                    "type": "boolean",
                    "description": "type: press Enter after."
                },
                "per_key": {
                    "type": "boolean",
                    "description": "type: key by key, for a field that reacts to keys rather than its value (autocompletes, games, terminals). Slower; a newline is Enter."
                },
                "keys": {
                    "type": "string",
                    "description": "key: e.g. \"Enter\", \"ctrl+a\"."
                },
                "count": {
                    "type": "integer",
                    "description": "key: repeats (default 1, max 50)."
                },
                "direction": {
                    "type": "string",
                    "enum": [
                        "up",
                        "down",
                        "left",
                        "right"
                    ],
                    "description": "scroll."
                },
                "amount": {
                    "type": "integer",
                    "description": "scroll: pixels (default 600)."
                },
                "paths": {
                    "type": "array",
                    "items": {
                        "type": "string"
                    },
                    "description": "upload: absolute file paths."
                },
                "dialog": {
                    "type": "string",
                    "enum": [
                        "dismiss",
                        "accept"
                    ],
                    "description": "Answer to a confirm() or prompt() the page opens (default dismiss). Alerts always close."
                },
                "dialog_text": {
                    "type": "string",
                    "description": "With dialog \"accept\": the prompt() answer."
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "Seconds (default 20, max 90)."
                }
            },
            "required": [
                "action"
            ]
        }),
        "browser_eval" => json!({
            "type": "object",
            "properties": {
                "code": {
                    "type": "string"
                },
                "dialog": {
                    "type": "string",
                    "enum": [
                        "dismiss",
                        "accept"
                    ],
                    "description": "Answer to a confirm() or prompt() the page opens (default dismiss). Alerts always close."
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "Seconds (default 20, max 90)."
                }
            },
            "required": [
                "code"
            ]
        }),
        "browser_sizes" => json!({
            "type": "object",
            "properties": {
                "url": {
                    "type": "string",
                    "description": "The http(s) page to lay out at every size, e.g. \"localhost:5173/pricing\"."
                },
                "sizes": {
                    "type": "array",
                    "items": {
                        "type": "string"
                    },
                    "maxItems": MAX_SIZES,
                    "description": "1-6 sizes, each a preset (\"phone_small\", \"phone\", \"tablet\", \"laptop\", \"desktop\") or \"WIDTHxHEIGHT\" in CSS pixels, e.g. [\"phone\", \"tablet\", \"1366x768\"]."
                },
                "timeout_seconds": {
                    "type": "integer",
                    "description": "Seconds for every page to load (default 45, max 90)."
                }
            },
            "required": [
                "url",
                "sizes"
            ]
        }),
        _ => return None,
    };
    let mut schema = schema;
    if FRAMED.contains(&name) {
        if let Some(properties) = schema.get_mut("properties").and_then(Value::as_object_mut) {
            properties.insert("frame".into(), json!({"type": "string", "description": FRAME_DESCRIPTION}));
        }
    }
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Answers tool [name].
pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let answer = match name {
        "browse" => browse(ctx, args).map(Answer::Text),
        "open_in_browser" => open_in_browser(ctx, args).map(Answer::Text),
        _ => browser_control(ctx, name, args).map(Answer::Content),
    };
    answer.unwrap_or_else(Answer::Thrown)
}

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

fn cast_error(v: &Value, wanted: &str) -> String {
    format!("type '{}' is not a subtype of type '{wanted}' in type cast", dart_type(v))
}

/// `args[key] as String?`.
fn opt_str<'a>(args: &'a Map<String, Value>, key: &str) -> Result<Option<&'a str>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(v) => Err(cast_error(v, "String?")),
    }
}

/// `(args[key] as num?)?.toInt()`.
fn opt_int(args: &Map<String, Value>, key: &str) -> Result<Option<i64>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(n.as_i64().unwrap_or_else(|| n.as_f64().unwrap_or(0.0) as i64))),
        Some(v) => Err(cast_error(v, "num?")),
    }
}

/// A string field of an app's answer, as `raw[key] as String?` reads it:
/// another type throws, and the tool with it.
fn field(body: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    opt_str(body, key).map(|v| v.map(String::from))
}

/// The answer's `status`, one of [names], else [fallback].
fn status_of(body: &Map<String, Value>, names: &[&str], fallback: &str) -> String {
    match body.get("status").and_then(Value::as_str) {
        Some(s) if names.contains(&s) => s.to_string(),
        _ => fallback.to_string(),
    }
}

// ---- an http(s) link, parsed and normalised

const HEX: &[u8; 16] = b"0123456789ABCDEF";

fn unreserved(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~')
}

fn sub_delim(b: u8) -> bool {
    matches!(b, b'!' | b'$' | b'&' | b'\'' | b'(' | b')' | b'*' | b'+' | b',' | b';' | b'=')
}

fn hex_val(b: u8) -> Option<u8> {
    (b as char).to_digit(16).map(|d| d as u8)
}

/// One component normalized: an escape of an
/// unreserved character decoded, other escapes upper-cased, a bare `%`
/// escaped, and each byte [allowed] refuses escaped. [lower] lowercases
/// ASCII letters (a host).
fn normalize(part: &str, allowed: impl Fn(u8) -> bool, lower: bool) -> String {
    let bytes = part.as_bytes();
    let mut out = String::new();
    let mut i = 0;
    let push_escape = |out: &mut String, b: u8| {
        out.push('%');
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 15) as usize] as char);
    };
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%' {
            if let (Some(h), Some(l)) = (bytes.get(i + 1).copied().and_then(hex_val), bytes.get(i + 2).copied().and_then(hex_val)) {
                let decoded = h * 16 + l;
                if unreserved(decoded) {
                    out.push(if lower { decoded.to_ascii_lowercase() } else { decoded } as char);
                } else {
                    push_escape(&mut out, decoded);
                }
                i += 3;
                continue;
            }
            push_escape(&mut out, b'%');
            i += 1;
            continue;
        }
        if b < 0x80 && allowed(b) {
            out.push(if lower { b.to_ascii_lowercase() } else { b } as char);
        } else {
            push_escape(&mut out, b);
        }
        i += 1;
    }
    out
}

/// RFC 3986's `remove_dot_segments`.
fn remove_dots(path: &str) -> String {
    fn pop(out: &mut String) {
        match out.rfind('/') {
            Some(at) => out.truncate(at),
            None => out.clear(),
        }
    }
    let mut input = path.to_string();
    let mut out = String::new();
    while !input.is_empty() {
        if let Some(rest) = input.strip_prefix("../") {
            input = rest.to_string();
        } else if let Some(rest) = input.strip_prefix("./") {
            input = rest.to_string();
        } else if let Some(rest) = input.strip_prefix("/./") {
            input = format!("/{rest}");
        } else if input == "/." {
            input = "/".into();
        } else if let Some(rest) = input.strip_prefix("/../") {
            input = format!("/{rest}");
            pop(&mut out);
        } else if input == "/.." {
            input = "/".into();
            pop(&mut out);
        } else if input == "." || input == ".." {
            input.clear();
        } else {
            let start = usize::from(input.starts_with('/'));
            let end = input[start..].find('/').map_or(input.len(), |i| i + start);
            out.push_str(&input[..end]);
            input = input[end..].to_string();
        }
    }
    out
}

/// The link [raw] (scheme added) parses to, as (scheme, host, text); None
/// where `Uri.tryParse` gives null. Only what an http(s) link needs: any
/// other link is refused whatever it parses to.
fn parse_url(raw: &str) -> Option<(String, String, String)> {
    let colon = raw.find(':')?;
    let scheme = &raw[..colon];
    let valid =
        scheme.bytes().enumerate().all(|(i, b)| b.is_ascii_alphabetic() || (i > 0 && (b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.'))));
    if scheme.is_empty() || !valid {
        return Some((String::new(), String::new(), raw.to_string()));
    }
    let scheme = scheme.to_ascii_lowercase();
    let rest = &raw[colon + 1..];
    let Some(after) = rest.strip_prefix("//") else {
        return Some((scheme, String::new(), raw.to_string()));
    };
    let end = after.find(['/', '\\', '?', '#']).unwrap_or(after.len());
    let (authority, tail) = after.split_at(end);
    let (userinfo, hostport) = match authority.find('@') {
        Some(at) => (Some(&authority[..at]), &authority[at + 1..]),
        None => (None, authority),
    };
    if hostport.contains('@') {
        return None;
    }
    let (host, port) = if let Some(inner) = hostport.strip_prefix('[') {
        let close = inner.find(']')?;
        let host = &inner[..close];
        let address = host.split("%25").next().unwrap_or_default();
        if address.is_empty() || !address.bytes().all(|b| b.is_ascii_hexdigit() || matches!(b, b':' | b'.')) {
            return None;
        }
        let after = &inner[close + 1..];
        let port = match after {
            "" => None,
            p => Some(p.strip_prefix(':')?),
        };
        (format!("[{}]", host.to_ascii_lowercase()), port)
    } else {
        match hostport.find(':') {
            Some(c) => (normalize(&hostport[..c], |b| unreserved(b) || sub_delim(b), true), Some(&hostport[c + 1..])),
            None => (normalize(hostport, |b| unreserved(b) || sub_delim(b), true), None),
        }
    };
    let port = match port {
        None | Some("") => None,
        Some(p) if p.bytes().all(|b| b.is_ascii_digit()) => {
            let n: u64 = p.parse().ok()?;
            let default = match scheme.as_str() {
                "http" => Some(80),
                "https" => Some(443),
                _ => None,
            };
            (default != Some(n)).then_some(n)
        }
        Some(_) => return None,
    };
    let (path_part, query, fragment) = {
        let (before_frag, fragment) = match tail.find('#') {
            Some(h) => (&tail[..h], Some(&tail[h + 1..])),
            None => (tail, None),
        };
        match before_frag.find('?') {
            Some(q) => (&before_frag[..q], Some(&before_frag[q + 1..]), fragment),
            None => (before_frag, None, fragment),
        }
    };
    let pchar = |b: u8| unreserved(b) || sub_delim(b) || matches!(b, b':' | b'@');
    let path = normalize(&path_part.replace('\\', "/"), |b| pchar(b) || b == b'/', false);
    let path = remove_dots(&path);
    let path = if path_part.is_empty() { String::new() } else { path };
    let mut text = format!("{scheme}://");
    if let Some(user) = userinfo {
        text.push_str(&normalize(user, |b| unreserved(b) || sub_delim(b) || b == b':', false));
        text.push('@');
    }
    text.push_str(&host);
    if let Some(port) = port {
        text.push_str(&format!(":{port}"));
    }
    text.push_str(&path);
    if let Some(q) = query {
        text.push('?');
        text.push_str(&normalize(q, |b| pchar(b) || b == b'/' || b == b'?', false));
    }
    if let Some(f) = fragment {
        text.push('#');
        text.push_str(&normalize(f, |b| pchar(b) || b == b'/' || b == b'?', false));
    }
    let bare_host = host.trim_start_matches('[').trim_end_matches(']').to_string();
    Some((scheme, bare_host, text))
}

/// The agent's link as `browse` and `open_in_browser` take it: a bare
/// "example.com/docs" gains a scheme, and only an http(s) link with a host
/// is kept.
fn http_url(raw: &str) -> Option<String> {
    let with_scheme = if raw.contains("://") { raw.to_string() } else { format!("https://{raw}") };
    let (scheme, host, text) = parse_url(&with_scheme)?;
    ((scheme == "http" || scheme == "https") && !host.is_empty()).then_some(text)
}

// ---- the round trip

/// Writes [body] (its `requestId` from the file's next sequence, made by
/// [make]) as the pane's request [file], then waits for [result] to name it.
fn round_trip(
    file: &Path,
    result: &Path,
    make: impl FnOnce(u64) -> Value,
    timeout: Duration,
    poll: Duration,
) -> Result<(String, Option<Map<String, Value>>), String> {
    let seq = channels::next_seq(file);
    let body = make(seq);
    let id = body.get("requestId").and_then(Value::as_str).unwrap_or_default().to_string();
    channels::write(file, seq, &body)?;
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Some(answer) = channels::read_body(result) {
            let named = answer.get("requestId").and_then(Value::as_str).map(dart_trim);
            if named.is_some_and(|n| !n.is_empty() && n == id) {
                return Ok((id, Some(answer)));
            }
        }
        std::thread::sleep(poll);
    }
    Ok((id, None))
}

/// The pane's id, when the launch names one.
fn pane(ctx: &Ctx) -> Option<String> {
    ctx.pane_id().filter(|id| !id.is_empty()).map(String::from)
}

const NO_ANSWER: &str = "The board did not answer in time. The most likely cause is that CommandSlate is not running, or is running on a different board than this pane belongs to.";

fn browse(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, String> {
    let Some(id) = pane(ctx) else {
        return Ok(error_json("WORKSPACE_PANE_ID is not set for this pane, so the board cannot answer a browse. The tool is unavailable here."));
    };
    let raw = opt_str(args, "url")?.map(dart_trim).unwrap_or_default();
    if raw.is_empty() {
        return Ok(error_json("url is required - the page you want read."));
    }
    let Some(url) = http_url(raw) else {
        return Ok(error_json("url must be an http(s) URL, e.g. \"https://example.com/docs\"."));
    };
    // The timeout and text cap, clamped.
    let timeout = match opt_int(args, "timeout_seconds")?.unwrap_or(30) {
        t if t < 1 => 30,
        t => t.min(120),
    };
    let max_chars = opt_int(args, "max_chars")?.unwrap_or(12000).clamp(200, 60000);
    let dir = PathBuf::from(ctx.pane_dir(&id));
    let (_, answer) = round_trip(
        &dir.join("browse.json"),
        &dir.join("browse_result.json"),
        |seq| {
            json!({
                "requestId": format!("b-{seq}"),
                "url": url,
                "timeoutSeconds": timeout,
                "maxChars": max_chars,
                "requestedAt": crate::threads::dart_local_now(),
            })
        },
        // The workspace gives up first, with its reason.
        Duration::from_secs(timeout as u64 + 5),
        Duration::from_millis(250),
    )?;
    let (status, requested, final_url, title, text, truncated, message) = match &answer {
        Some(a) => (
            status_of(a, &["ok", "failed", "unavailable", "timeout"], "failed"),
            field(a, "requestedUrl")?.unwrap_or_default(),
            field(a, "finalUrl")?,
            field(a, "title")?,
            field(a, "text")?,
            a.get("truncated") == Some(&Value::Bool(true)),
            field(a, "message")?,
        ),
        None => ("timeout".into(), url.clone(), None, None, None, false, Some(NO_ANSWER.to_string())),
    };
    let msg = message.clone().unwrap_or_default();
    let summary = match status.as_str() {
        "ok" => format!(
            "Read {} characters{} from {}.",
            text.as_deref().map_or(0, dart_len),
            if truncated { " (truncated - raise max_chars for more)" } else { "" },
            final_url.as_deref().unwrap_or(&requested)
        ),
        "failed" => dart_trim(&format!(
            "The page did not load, so there is nothing to report about its contents. Say that rather than describing a page you did not see. {msg}"
        ))
        .to_string(),
        "unavailable" => dart_trim(&format!("The board has no browser available right now, so the page was not opened. {msg}")).to_string(),
        _ => dart_trim(&format!("No answer from the board. {msg}")).to_string(),
    };
    let mut out = Map::new();
    out.insert("status".into(), json!(status));
    out.insert("requestedUrl".into(), json!(requested));
    if let Some(v) = final_url {
        out.insert("finalUrl".into(), json!(v));
    }
    if let Some(v) = title {
        out.insert("title".into(), json!(v));
    }
    if let Some(v) = text {
        out.insert("text".into(), json!(v));
    }
    out.insert("truncated".into(), json!(truncated));
    out.insert("summary".into(), json!(summary));
    Ok(json_out(Value::Object(out)))
}

fn open_in_browser(ctx: &Ctx, args: &Map<String, Value>) -> Result<String, String> {
    let Some(id) = pane(ctx) else {
        return Ok(error_json("WORKSPACE_PANE_ID is not set for this pane, so the board cannot open a page for it. The tool is unavailable here."));
    };
    let raw = opt_str(args, "url")?.map(dart_trim).unwrap_or_default();
    if raw.is_empty() {
        return Ok(error_json("url is required - the page to open."));
    }
    let Some(url) = http_url(raw) else {
        return Ok(error_json("url must be an http(s) URL, e.g. \"http://localhost:4321/docs/\"."));
    };
    let note = opt_str(args, "note")?.map(dart_trim).unwrap_or_default();
    // Counted in UTF-16 units.
    let note = if dart_len(note) <= 300 {
        note.to_string()
    } else {
        let units: Vec<u16> = note.encode_utf16().take(300).collect();
        format!("{}...", String::from_utf16_lossy(&units))
    };
    let dir = PathBuf::from(ctx.pane_dir(&id));
    let (_, answer) = round_trip(
        &dir.join("open_preview.json"),
        &dir.join("open_preview_result.json"),
        |seq| json!({"requestId": format!("op-{seq}"), "url": url, "note": note, "requestedAt": crate::threads::dart_local_now()}),
        Duration::from_secs(30 + 5),
        Duration::from_millis(150),
    )?;
    let flag = |a: &Map<String, Value>, k: &str| a.get(k) == Some(&Value::Bool(true));
    let (status, shown_url, final_url, title, text, truncated, on_screen, thread, message) = match &answer {
        Some(a) => (
            status_of(a, &["opened", "openedButFailed", "invalidUrl", "unavailable", "timeout"], "unavailable"),
            field(a, "url")?.unwrap_or_default(),
            field(a, "finalUrl")?,
            field(a, "title")?,
            field(a, "text")?,
            flag(a, "truncated"),
            flag(a, "onScreen"),
            field(a, "threadTitle")?,
            field(a, "message")?,
        ),
        None => ("timeout".into(), url.clone(), None, None, None, false, false, None, Some(NO_ANSWER.to_string())),
    };
    let msg = message.clone().unwrap_or_default();
    let place = thread.as_ref().map_or("this thread".to_string(), |t| format!("\"{t}\""));
    let summary = match status.as_str() {
        "opened" if on_screen => "The page is open in the operator's browser panel now. They are looking at it, so talk about what is on it.".to_string(),
        "opened" => format!("The page is open on {place}, which is NOT the thread the operator is looking at right now. Tell them where it is rather than saying \"have a look\"."),
        "openedButFailed" => dart_trim(&format!("The panel is up but the page did not load, so there is nothing to describe. Say that rather than guessing at its contents. {msg}")).to_string(),
        "invalidUrl" => message.clone().unwrap_or_else(|| "That URL is not usable.".to_string()),
        "unavailable" => dart_trim(&format!("Nothing was opened. {msg}")).to_string(),
        _ => dart_trim(&format!("No answer from the board. {msg}")).to_string(),
    };
    let mut out = Map::new();
    out.insert("status".into(), json!(status));
    out.insert("url".into(), json!(shown_url));
    if let Some(v) = final_url {
        out.insert("finalUrl".into(), json!(v));
    }
    if let Some(v) = title {
        out.insert("title".into(), json!(v));
    }
    if let Some(v) = text {
        out.insert("text".into(), json!(v));
    }
    out.insert("truncated".into(), json!(truncated));
    out.insert("onScreen".into(), json!(on_screen));
    if let Some(v) = thread {
        out.insert("thread".into(), json!(v));
    }
    out.insert("summary".into(), json!(summary));
    Ok(json_out(Value::Object(out)))
}

/// The action [args] asks [tool] for, or why not.
fn action_for(tool: &str, args: &Map<String, Value>) -> Result<&'static str, String> {
    let (_, actions) = ACTIONS.iter().find(|(t, _)| *t == tool).copied().unwrap_or(ACTIONS[0]);
    let valid = actions.iter().map(|(a, _)| format!("\"{a}\"")).collect::<Vec<_>>().join(", ");
    // browser_eval has one action and takes no `action` argument.
    let asked = if actions.len() == 1 { Some(actions[0].0) } else { args.get("action").and_then(Value::as_str) };
    let Some(asked) = asked.filter(|a| !a.is_empty()) else {
        return Err(format!("{tool} needs an action: one of {valid}."));
    };
    let Some((action, required)) = actions.iter().find(|(a, _)| *a == asked).copied() else {
        // The likeliest slip is an action of a sibling tool.
        let owner = ACTIONS.iter().find(|(t, acts)| *t != tool && acts.iter().any(|(a, _)| *a == asked)).map(|(t, _)| *t);
        return Err(match owner {
            Some(owner) => format!("\"{asked}\" is a {owner} action, not a {tool} one. Call {owner}."),
            None => format!("{tool} has no action \"{asked}\". Use one of {valid}."),
        });
    };
    let missing: Vec<&str> = required
        .iter()
        .filter(|name| match args.get(**name) {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) => s.is_empty(),
            Some(Value::Array(l)) => l.is_empty(),
            _ => false,
        })
        .copied()
        .collect();
    if !missing.is_empty() {
        let verb = if missing.len() == 1 { "was" } else { "were" };
        return Err(format!("{tool} action \"{action}\" needs {}, which {verb} not given.", missing.join(" and ")));
    }
    Ok(action)
}

/// One browser tool, answered as content blocks since a
/// screenshot is an image.
fn browser_control(ctx: &Ctx, tool: &str, args: &Map<String, Value>) -> Result<Vec<Value>, String> {
    let text_block = |text: String| json!({"type": "text", "text": text});
    let Some(id) = pane(ctx) else {
        return Ok(vec![text_block(error_json(
            "WORKSPACE_PANE_ID is not set for this pane, so the board cannot drive a browser for it. The tool is unavailable here.",
        ))]);
    };
    let action = match action_for(tool, args).and_then(|a| if a == "sizes" { sizes_args(args).map(|()| a) } else { Ok(a) }) {
        Ok(a) => a,
        Err(why) => return Ok(vec![text_block(error_json(&why))]),
    };
    let fallback = if action == "sizes" { SIZES_TIMEOUT_S } else { 20 };
    let timeout = match opt_int(args, "timeout_seconds")?.unwrap_or(fallback) {
        t if t < 1 => fallback,
        t => t.min(90),
    };
    let mut params = args.clone();
    params.shift_remove("timeout_seconds");
    params.shift_remove("action");
    let dir = PathBuf::from(ctx.pane_dir(&id));
    let (_, answer) = round_trip(
        &dir.join("browser_control.json"),
        &dir.join("browser_control_result.json"),
        |seq| {
            json!({
                "requestId": format!("bc-{seq}"),
                "action": action,
                "params": params,
                "timeoutSeconds": timeout,
                "requestedAt": crate::threads::dart_local_now(),
            })
        },
        // The workspace's own deadline, plus room for the page to settle.
        Duration::from_secs(timeout as u64 + 10),
        Duration::from_millis(120),
    )?;
    let (status, message, url, title, mut data, image) = match &answer {
        Some(a) => (
            status_of(a, &["ok", "failed", "stopped", "unavailable", "timeout"], "unavailable"),
            field(a, "message")?,
            field(a, "url")?,
            field(a, "title")?,
            a.get("data").and_then(Value::as_object).cloned().unwrap_or_default(),
            field(a, "imagePngBase64")?,
        ),
        None => (
            "timeout".into(),
            Some("The board did not answer in time. Either CommandSlate is not running (or is on a different board than this pane belongs to), or the page is stuck - for example on a dialog only the operator can close. Ask the operator to look at the browser.".to_string()),
            None,
            None,
            Map::new(),
            None,
        ),
    };
    // Long text reads best as lines, not as one escaped JSON string.
    let snapshot = data.shift_remove("snapshot");
    let page_text = data.shift_remove("pageText");
    let console = data.shift_remove("console");
    let network = data.shift_remove("network");
    let evaluated = if action == "eval" { data.shift_remove("result") } else { None };
    // One labelled screenshot per size, each saved beside the pane's other screenshots.
    let size_blocks = match data.shift_remove("sizes") {
        Some(Value::Array(shots)) if action == "sizes" => {
            let (listing, blocks) = sizes_blocks(&shots, &dir);
            data.insert("sizes".into(), Value::Array(listing));
            blocks
        }
        _ => Vec::new(),
    };
    // The usual case of each flag says nothing.
    if data.get("trusted") == Some(&Value::Bool(true)) {
        data.shift_remove("trusted");
    }
    if data.get("navigated") == Some(&Value::Bool(false)) {
        data.shift_remove("navigated");
    }
    if data.get("truncated") == Some(&Value::Bool(false)) {
        data.shift_remove("truncated");
    }
    data.shift_remove("scale");
    // Saved as well as returned, so a client that drops image results can
    // still open it.
    if let Some(image) = &image {
        let bytes = base64::engine::general_purpose::STANDARD.decode(image).map_err(|e| format!("FormatException: {e}"))?;
        let file = format!("{}{}browser_screenshot.png", dir.display(), std::path::MAIN_SEPARATOR);
        if fs::write(&file, bytes).is_ok() {
            data.insert("savedTo".into(), json!(file));
        }
    }
    let mut header = Map::new();
    header.insert("status".into(), json!(status));
    if let Some(v) = url {
        header.insert("url".into(), json!(v));
    }
    if let Some(v) = title {
        header.insert("title".into(), json!(v));
    }
    if let Some(v) = message.filter(|m| !m.is_empty()) {
        header.insert("message".into(), json!(v));
    }
    for (k, v) in data {
        header.insert(k, v);
    }
    let mut parts = vec![dart_json(&Value::Object(header))];
    if let Some(Value::String(e)) = evaluated {
        parts.push(if e.is_empty() { "\"\"".into() } else { e });
    }
    if let Some(Value::String(s)) = snapshot {
        parts.push(if s.is_empty() { "(no elements)".into() } else { s });
    }
    if let Some(Value::String(t)) = page_text {
        parts.push(format!("--- page text ---\n{t}"));
    }
    for extra in [console, network].into_iter().flatten() {
        if let Value::String(s) = extra {
            if !s.is_empty() {
                parts.push(s);
            }
        }
    }
    let mut blocks = vec![text_block(parts.join("\n\n"))];
    if let Some(image) = image {
        blocks.push(json!({"type": "image", "data": image, "mimeType": "image/png"}));
    }
    blocks.extend(size_blocks);
    Ok(blocks)
}

/// `browser_sizes`' arguments as far as the engine can judge them: a url,
/// and one to [MAX_SIZES] sizes, each a string. Whether a size is a preset or
/// a WIDTHxHEIGHT the app can lay out is the app's to say (`parseViewport`),
/// so its list of presets lives in one place.
fn sizes_args(args: &Map<String, Value>) -> Result<(), String> {
    let url = opt_str(args, "url").map_err(|_| "url must be a string: the http(s) page to lay out.".to_string())?.map(dart_trim).unwrap_or_default();
    if url.is_empty() {
        return Err("browser_sizes needs url: the http(s) page to lay out at each size.".into());
    }
    if http_url(url).is_none() {
        return Err(format!("\"{url}\" is not an http(s) URL."));
    }
    let Some(Value::Array(sizes)) = args.get("sizes") else {
        return Err("sizes must be a list of sizes, e.g. [\"phone\", \"tablet\", \"1366x768\"].".into());
    };
    if sizes.is_empty() {
        return Err("sizes is empty: give 1 to 6 sizes, e.g. [\"phone\", \"tablet\", \"laptop\"].".into());
    }
    if sizes.len() > MAX_SIZES {
        return Err(format!("At most {MAX_SIZES} sizes at once; {} were given. Split them over two calls.", sizes.len()));
    }
    if let Some(bad) = sizes.iter().find(|s| !matches!(s, Value::String(t) if !dart_trim(t).is_empty())) {
        return Err(format!("Each size is a preset name or \"WIDTHxHEIGHT\" as a string, not {bad}."));
    }
    Ok(())
}

/// The app's per-size answers as the agent gets them: a listing without the
/// images (each with where its screenshot was saved), and per size with a
/// picture, a text label then its image block. Saved as well as returned, so
/// a client that drops image results can still open them.
fn sizes_blocks(shots: &[Value], dir: &Path) -> (Vec<Value>, Vec<Value>) {
    let mut listing = Vec::new();
    let mut blocks = Vec::new();
    for (i, shot) in shots.iter().enumerate() {
        let Some(shot) = shot.as_object() else { continue };
        let mut entry = shot.clone();
        let image = match entry.shift_remove("image") {
            Some(Value::String(s)) if !s.is_empty() => Some(s),
            _ => None,
        };
        let size = entry.get("size").and_then(Value::as_str).unwrap_or("size").to_string();
        let width = entry.get("width").and_then(Value::as_i64).unwrap_or(0);
        let height = entry.get("height").and_then(Value::as_i64).unwrap_or(0);
        if let Some(image) = image {
            // A size name is a preset or WxH; anything else is kept out of the file name.
            let safe: String = size.chars().map(|c| if c.is_ascii_alphanumeric() || c == '_' { c } else { '-' }).collect();
            let file = dir.join(format!("browser_sizes_{}_{safe}.png", i + 1));
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&image) {
                if fs::write(&file, bytes).is_ok() {
                    entry.insert("savedTo".into(), json!(file.display().to_string()));
                }
            }
            blocks.push(json!({"type": "text", "text": format!("{size} ({width}x{height} CSS pixels):")}));
            blocks.push(json!({"type": "image", "data": image, "mimeType": "image/png"}));
        }
        listing.push(Value::Object(entry));
    }
    (listing, blocks)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap()
    }

    #[test]
    fn browser_sizes_is_listed_with_its_description_and_cap() {
        assert!(NAMES.contains(&"browser_sizes"));
        assert_eq!(action_for("browser_sizes", &args(json!({"url": "localhost:4799", "sizes": ["phone"]}))), Ok("sizes"));
    }

    #[test]
    fn the_driving_tools_take_a_sizes_frame_and_the_others_do_not() {
        let ctx = Ctx::new(std::collections::HashMap::new(), ".".into());
        for name in NAMES {
            let def = definition(&ctx, name).unwrap();
            let frame = &def["inputSchema"]["properties"]["frame"];
            assert_eq!(frame.is_object(), FRAMED.contains(&name), "{name}");
            if FRAMED.contains(&name) {
                assert_eq!(frame["type"], "string");
                assert!(def["inputSchema"]["required"].as_array().is_none_or(|r| !r.contains(&json!("frame"))), "{name}");
            }
        }
    }

    #[test]
    fn browser_sizes_needs_a_url_and_sizes() {
        let missing = action_for("browser_sizes", &args(json!({"sizes": ["phone"]}))).unwrap_err();
        assert_eq!(missing, "browser_sizes action \"sizes\" needs url, which was not given.");
        let both = action_for("browser_sizes", &args(json!({}))).unwrap_err();
        assert_eq!(both, "browser_sizes action \"sizes\" needs url and sizes, which were not given.");
        let empty = action_for("browser_sizes", &args(json!({"url": "x.dev", "sizes": []}))).unwrap_err();
        assert!(empty.contains("needs sizes"), "{empty}");
    }

    #[test]
    fn browser_sizes_refuses_too_many_sizes() {
        let seven = args(json!({"url": "localhost:4799", "sizes": ["phone", "phone", "phone", "phone", "phone", "phone", "tablet"]}));
        assert_eq!(sizes_args(&seven).unwrap_err(), "At most 6 sizes at once; 7 were given. Split them over two calls.");
        let six = args(json!({"url": "localhost:4799", "sizes": ["phone_small", "phone", "tablet", "laptop", "desktop", "1920x1080"]}));
        assert_eq!(sizes_args(&six), Ok(()));
    }

    #[test]
    fn browser_sizes_refuses_a_size_that_is_not_a_string_and_a_url_that_is_not_http() {
        let number = args(json!({"url": "localhost:4799", "sizes": ["phone", 390]}));
        assert_eq!(sizes_args(&number).unwrap_err(), "Each size is a preset name or \"WIDTHxHEIGHT\" as a string, not 390.");
        let blank = args(json!({"url": "localhost:4799", "sizes": ["  "]}));
        assert!(sizes_args(&blank).is_err());
        let not_list = args(json!({"url": "localhost:4799", "sizes": "phone"}));
        assert!(sizes_args(&not_list).unwrap_err().starts_with("sizes must be a list"));
        let ftp = args(json!({"url": "ftp://files.example.com", "sizes": ["phone"]}));
        assert_eq!(sizes_args(&ftp).unwrap_err(), "\"ftp://files.example.com\" is not an http(s) URL.");
        // A name the app does not know is the app's to refuse, with its list of presets.
        assert_eq!(sizes_args(&args(json!({"url": "localhost:4799", "sizes": ["watch"]}))), Ok(()));
    }

    #[test]
    fn each_size_comes_back_labelled_with_its_own_image_and_saved() {
        let dir = std::env::temp_dir().join(format!("cs-browser-sizes-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        // A 1x1 PNG.
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
        let shots = vec![
            json!({"size": "phone", "width": 390, "height": 844, "status": "ok", "image": png}),
            json!({"size": "1366x768", "width": 1366, "height": 768, "status": "failed", "message": "Did not load: ERR_CONNECTION_REFUSED"}),
            json!({"size": "tablet", "width": 768, "height": 1024, "status": "ok", "image": png}),
        ];
        let (listing, blocks) = sizes_blocks(&shots, &dir);
        assert_eq!(listing.len(), 3);
        assert!(listing.iter().all(|e| e.get("image").is_none()));
        assert_eq!(listing[1]["message"], "Did not load: ERR_CONNECTION_REFUSED");
        let saved = listing[0]["savedTo"].as_str().unwrap();
        assert!(saved.ends_with("browser_sizes_1_phone.png") && Path::new(saved).exists(), "{saved}");
        assert!(listing[2]["savedTo"].as_str().unwrap().ends_with("browser_sizes_3_tablet.png"));
        let kinds: Vec<&str> = blocks.iter().map(|b| b["type"].as_str().unwrap()).collect();
        assert_eq!(kinds, ["text", "image", "text", "image"]);
        assert_eq!(blocks[0]["text"], "phone (390x844 CSS pixels):");
        assert_eq!(blocks[2]["text"], "tablet (768x1024 CSS pixels):");
        let _ = fs::remove_dir_all(&dir);
    }
}
