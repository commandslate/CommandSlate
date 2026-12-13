// `show_in_chat`: a file drawn in the chat that asked for it. The credential
// guard, then a copy of the file, and of the local files a page links, in the
// chat's own `shown/` folder, which is where the desktop app reads the card
// from. Nothing else is kept: no library, no record. Paths follow POSIX
// rules; Windows paths are not checked yet.

use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use super::context::{Ctx, TEAMMATE_ENV, TEAMMATE_ROLE};
use super::tools::{dart_len, dart_trim, json_out, opt_str, Answer};

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const SHOW: &str = "show_in_chat";

/// The folder, in a thread's or a teammate's own, that holds what its chat shows.
pub const SHOWN_DIR: &str = "shown";

/// A teammate's workspace directory, which its relay is not started in.
pub const TEAMMATE_WORKSPACE_ENV: &str = "COMMANDSLATE_TEAMMATE_WORKSPACE_DIR";

const MAX_FILE_BYTES: u64 = 50 * 1024 * 1024;
const MAX_BUNDLE_BYTES: u64 = 100 * 1024 * 1024;
const MAX_BUNDLE_FILES: usize = 400;
const BUNDLE_MAX_CLIMB: usize = 3;

pub fn definition() -> Value {
    json!({
        "name": SHOW,
        "description": tool_text!("show_in_chat"),
        "inputSchema": {
            "type": "object",
            "properties": {
                "path": {"type": "string", "description": "Absolute path of the file."},
                "title": {"type": "string", "description": "Descriptive title. Names the card in the chat."},
            },
            "required": ["path", "title"],
        },
    })
}

fn teammate_id(ctx: &Ctx) -> Option<String> {
    ctx.env(TEAMMATE_ENV).map(dart_trim).filter(|s| !s.is_empty()).map(String::from)
}

/// Listed for every workspace pane, and for a teammate's relay only when the
/// app named the teammate.
pub fn listed(ctx: &Ctx) -> bool {
    ctx.role() != TEAMMATE_ROLE || teammate_id(ctx).is_some()
}

/// The string argument [key], made absolute against the launch directory.
/// Err when it is not a string.
pub(super) fn path_arg(ctx: &Ctx, args: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    Ok(opt_str(args, key)?.map(|s| {
        let t = dart_trim(s);
        if t.is_empty() {
            s.to_string()
        } else if Path::new(t).is_absolute() {
            t.to_string()
        } else {
            ctx.resolve(t)
        }
    }))
}

// ---- package:path, POSIX style

pub(super) mod posix {
    /// `p.normalize`.
    pub fn normalize(path: &str) -> String {
        let absolute = path.starts_with('/');
        let mut parts: Vec<&str> = Vec::new();
        for part in path.split('/') {
            match part {
                "" | "." => {}
                ".." => {
                    if parts.last().is_some_and(|p| *p != "..") {
                        parts.pop();
                    } else if !absolute {
                        parts.push("..");
                    }
                }
                other => parts.push(other),
            }
        }
        let joined = parts.join("/");
        match (absolute, joined.is_empty()) {
            (true, _) => format!("/{joined}"),
            (false, true) => ".".into(),
            (false, false) => joined,
        }
    }

    /// `p.join(a, b)`.
    pub fn join(a: &str, b: &str) -> String {
        if a.is_empty() || b.starts_with('/') {
            b.to_string()
        } else if b.is_empty() || a.ends_with('/') {
            format!("{a}{b}")
        } else {
            format!("{a}/{b}")
        }
    }

    /// `p.dirname` of a normalized absolute path.
    pub fn dirname(path: &str) -> String {
        match path.rfind('/') {
            Some(0) | None => "/".into(),
            Some(i) => path[..i].to_string(),
        }
    }

    /// `p.basename`.
    pub fn basename(path: &str) -> String {
        let trimmed = path.trim_end_matches('/');
        if trimmed.is_empty() {
            return if path.is_empty() { String::new() } else { "/".into() };
        }
        trimmed.rsplit('/').next().unwrap_or_default().to_string()
    }

    fn parts(path: &str) -> Vec<&str> {
        path.split('/').filter(|p| !p.is_empty()).collect()
    }

    /// `p.split(path).length` of a normalized absolute path.
    pub fn split_len(path: &str) -> usize {
        1 + parts(path).len()
    }

    /// `p.absolute`: a relative path against the process's own directory.
    pub fn absolute(path: &str) -> String {
        if path.starts_with('/') {
            return path.to_string();
        }
        let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
        join(&cwd, path)
    }

    /// `p.isWithin`; a relative path is taken against the process's directory.
    pub fn is_within(parent: &str, child: &str) -> bool {
        let (parent, child) = (normalize(&absolute(parent)), normalize(&absolute(child)));
        let (p, c) = (parts(&parent), parts(&child));
        c.len() > p.len() && c[..p.len()] == p[..]
    }

    /// `p.equals` for absolute paths.
    pub fn equals(a: &str, b: &str) -> bool {
        normalize(a) == normalize(b)
    }

    /// `p.relative(path, from: from)` for absolute paths.
    pub fn relative(path: &str, from: &str) -> String {
        let (path, from) = (normalize(path), normalize(from));
        let (p, f) = (parts(&path), parts(&from));
        let common = p.iter().zip(&f).take_while(|(a, b)| a == b).count();
        let mut out: Vec<&str> = vec![".."; f.len() - common];
        out.extend(&p[common..]);
        if out.is_empty() {
            ".".into()
        } else {
            out.join("/")
        }
    }
}

/// Compares in UTF-16 code unit order.
pub(super) fn dart_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn dart_sorted(set: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut out: Vec<String> = set.into_iter().collect();
    out.sort_by(|a, b| dart_cmp(a, b));
    out
}

// ---- the credential guard

/// JavaScript's `\s`, as class members.
pub(super) const JS_SPACE: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

/// File-name patterns, matched against the leaf lowercased in ASCII only.
static BLOCKED_NAMES: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        r"^\.env(\.[^\n\r\x{2028}\x{2029}]+)?$",
        r"^(config|settings)\.(json|ya?ml|toml|ini|xml)$",
        r"credential",
        r"^secrets?(\.|$)",
        r"\.(pem|key|pfx|p12|jks|keystore)$",
        r"^id_(rsa|ed25519|ecdsa|dsa)",
        r"^\.?(npmrc|netrc|pypirc|htpasswd)$",
        r"^(kubeconfig|\.kube)",
    ]
    .iter()
    .map(|p| Regex::new(p).unwrap())
    .collect()
});

static BLOCKED_CONTENT: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    let b = r"(?-u:\b)";
    [
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----".to_string(),
        format!(r"{b}AKIA[0-9A-Z]{{16}}{b}"),
        format!(r"{b}gh[pousr]_[A-Za-z0-9]{{30,}}{b}"),
        format!(r"{b}glpat-[A-Za-z0-9_-]{{20,}}{b}"),
        format!(r"{b}xox[baprs]-[A-Za-z0-9-]{{10,}}{b}"),
        format!(r"{b}sk-(ant-)?[A-Za-z0-9_-]{{20,}}{b}"),
        format!(r"{b}eyJ[A-Za-z0-9_-]{{20,}}\.eyJ[A-Za-z0-9_-]{{20,}}{b}"),
        format!(r"://[^/{JS_SPACE}:@]+:[^/{JS_SPACE}:@]+@"),
    ]
    .iter()
    .map(|p| Regex::new(p).unwrap())
    .collect()
});

/// `latin1.decode`: one char per byte.
pub(super) fn latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| b as char).collect()
}

pub(super) fn block_reason(file_name: &str, content: &str) -> Option<String> {
    let leaf = file_name.replace('\\', "/").rsplit('/').next().unwrap_or_default().to_string();
    let folded = leaf.to_ascii_lowercase();
    if BLOCKED_NAMES.iter().any(|p| p.is_match(&folded)) {
        return Some(format!(
            "a file shown in the chat must never be a credential or configuration file (refused by file name: \"{leaf}\"). Show a report about the work instead."
        ));
    }
    if BLOCKED_CONTENT.iter().any(|p| p.is_match(content)) {
        return Some("the file contains what looks like secret material (a credential-shaped token or private key). A file shown in the chat must never contain credentials - redact the secret and show it again.".into());
    }
    None
}

// ---- the stored copy's name

/// Writes the file atomically, failing with `dart_io`'s error text.
pub(super) fn write_atomically(file: &str, text: &str) -> Result<(), String> {
    super::dart_io::write_atomically(Path::new(file), text)
}

const WINDOWS_RESERVED: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5",
    "lpt6", "lpt7", "lpt8", "lpt9",
];

/// A readable file stem. A cut at 80 UTF-16 units that splits a surrogate
/// pair leaves U+FFFD.
fn readable_stem(raw: &str) -> String {
    static NOT_WORD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[^\p{L}\p{N}._]+").unwrap());
    static DASHES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"-{2,}").unwrap());
    static ENDS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[-.]+|[-.]+$").unwrap());
    static TAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[-.]+$").unwrap());
    let s = NOT_WORD.replace_all(dart_trim(raw), "-");
    let s = DASHES.replace_all(&s, "-");
    let mut s = ENDS.replace_all(&s, "").into_owned();
    if dart_len(&s) > 80 {
        let units: Vec<u16> = s.encode_utf16().take(80).collect();
        let cut = String::from_utf16_lossy(&units);
        s = TAIL.replace_all(&cut, "").into_owned();
    }
    if s.is_empty() {
        return "file".into();
    }
    if WINDOWS_RESERVED.contains(&s.to_lowercase().as_str()) {
        return format!("{s}-file");
    }
    s
}

fn extension_of(leaf: &str) -> String {
    match leaf.rfind('.') {
        Some(dot) if dot > 0 && dot != leaf.len() - 1 => leaf[dot + 1..].to_lowercase(),
        _ => String::new(),
    }
}

/// A tie rounding up.
fn mb(bytes: u64) -> String {
    let tenths = (bytes as u128 * 20 + 1024 * 1024) / (2 * 1024 * 1024);
    format!("{}.{} MB", tenths / 10, tenths % 10)
}

// ---- a page's assets

struct Plan {
    root: String,
    assets: Vec<String>,
    missing: Vec<String>,
    skipped: Vec<String>,
    error: Option<String>,
}

/// A literal matched case-insensitively in ASCII only.
fn ci(word: &str) -> String {
    word.chars()
        .map(
            |c| {
                if c.is_ascii_alphabetic() {
                    format!("[{}{}]", c.to_ascii_lowercase(), c.to_ascii_uppercase())
                } else {
                    regex::escape(&c.to_string())
                }
            },
        )
        .collect()
}

static HTML_REF: LazyLock<Regex> = LazyLock::new(|| {
    let names = ["src", "href", "poster", "data", "xlink:href"].map(ci).join("|");
    Regex::new(&format!(r#"(?-u:\b)(?:{names})[{JS_SPACE}]*=[{JS_SPACE}]*(?:"([^"]*)"|'([^']*)')"#)).unwrap()
});
static SRCSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r#"(?-u:\b){}[{JS_SPACE}]*=[{JS_SPACE}]*(?:"([^"]*)"|'([^']*)')"#, ci("srcset"))).unwrap());
static CSS_URL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(&format!(r#"url\([{JS_SPACE}]*(?:"([^"]*)"|'([^']*)'|([^)'"]*))[{JS_SPACE}]*\)"#)).unwrap());
static CSS_IMPORT: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!(r#"@import[{JS_SPACE}]+(?:"([^"]*)"|'([^']*)')"#)).unwrap());
static JS_IMPORT: LazyLock<Regex> = LazyLock::new(|| {
    let s = format!("[{JS_SPACE}]");
    let names = format!(r"[A-Za-z0-9_*{{}}{JS_SPACE},$]");
    Regex::new(&format!(
        r#"(?:(?-u:\b)import{s}*(?:{names}+{s}*from{s}*)?|(?-u:\b)import{s}*\({s}*|(?-u:\b)export{s}*{names}+{s}*from{s}*)(?:"([^"]*)"|'([^']*)')"#
    ))
    .unwrap()
});
static SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-zA-Z][a-zA-Z0-9+.-]*:").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(&format!("[{JS_SPACE}]+")).unwrap());
static MARKUP_COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<!--(?s:.)*?-->").unwrap());
static CSS_COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"/\*(?s:.)*?\*/").unwrap());

/// `Uri.decodeComponent`, or None where it throws.
fn uri_decode(s: &str) -> Option<String> {
    if !s.bytes().any(|b| b == b'%' || b > 127) {
        return Some(s.to_string());
    }
    let units: Vec<u16> = s.encode_utf16().collect();
    let mut bytes = Vec::new();
    let mut i = 0;
    while i < units.len() {
        let u = units[i];
        if u > 127 {
            return None;
        }
        if u == b'%' as u16 {
            if i + 3 > units.len() {
                return None;
            }
            let hex = |c: u16| (c as u8 as char).to_digit(16).filter(|_| c < 128);
            bytes.push((hex(units[i + 1])? * 16 + hex(units[i + 2])?) as u8);
            i += 3;
        } else {
            bytes.push(u as u8);
            i += 1;
        }
    }
    String::from_utf8(bytes).ok()
}

fn plan_html_bundle(ctx: &Ctx, html: &str) -> Plan {
    let page_dir = posix::dirname(html);
    let home = ctx.env("HOME").or_else(|| ctx.env("USERPROFILE")).map(|h| if h.starts_with('/') { h.to_string() } else { posix::join(ctx.cwd(), h) });
    let mut limit = page_dir.clone();
    for _ in 0..BUNDLE_MAX_CLIMB {
        let up = posix::dirname(&limit);
        if up == limit {
            break;
        }
        if home.as_deref().is_some_and(|h| posix::equals(&up, h)) {
            break;
        }
        if posix::split_len(&up) <= 2 {
            break;
        }
        limit = up;
    }
    let mut assets: Vec<String> = Vec::new();
    let mut asset_set: HashSet<String> = HashSet::new();
    let mut missing: HashSet<String> = HashSet::new();
    let mut skipped: HashSet<String> = HashSet::new();
    let mut queue: Vec<String> = vec![html.to_string()];
    let mut seen: HashSet<String> = HashSet::from([posix::normalize(html)]);
    let mut bytes: u64 = 0;
    let mut error: Option<String> = None;

    while error.is_none() {
        let Some(file) = queue.pop() else { break };
        let Ok(raw) = fs::read(&file) else { continue };
        let mut text = String::from_utf8_lossy(&raw).into_owned();
        let ext = extension_of(&posix::basename(&file));
        let markup = matches!(ext.as_str(), "html" | "htm" | "svg");
        if markup {
            text = MARKUP_COMMENT.replace_all(&text, "").into_owned();
        } else if ext == "css" {
            text = CSS_COMMENT.replace_all(&text, "").into_owned();
        }
        let mut refs: Vec<String> = Vec::new();
        let groups = |re: &Regex, refs: &mut Vec<String>| {
            for m in re.captures_iter(&text) {
                if let Some(v) = m.iter().skip(1).flatten().next() {
                    refs.push(v.as_str().to_string());
                }
            }
        };
        if markup {
            groups(&HTML_REF, &mut refs);
            for m in SRCSET.captures_iter(&text) {
                let list = m.get(1).or_else(|| m.get(2)).map(|g| g.as_str()).unwrap_or_default();
                for part in list.split(',') {
                    let url = SPACES.split(dart_trim(part)).next().unwrap_or_default();
                    if !url.is_empty() {
                        refs.push(url.to_string());
                    }
                }
            }
            groups(&CSS_URL, &mut refs);
            groups(&JS_IMPORT, &mut refs);
        } else if ext == "css" {
            groups(&CSS_URL, &mut refs);
            groups(&CSS_IMPORT, &mut refs);
        } else {
            groups(&JS_IMPORT, &mut refs);
        }

        for raw_ref in refs {
            let mut r = dart_trim(&raw_ref).to_string();
            if r.is_empty() || r.starts_with('#') || r.starts_with("//") || r.contains("{{") || r.contains("${") || SCHEME.is_match(&r) {
                continue;
            }
            r = r.split('#').next().unwrap_or_default().split('?').next().unwrap_or_default().to_string();
            if r.is_empty() {
                continue;
            }
            if let Some(decoded) = uri_decode(&r) {
                r = decoded;
            }
            if r.starts_with('/') || r.starts_with('\\') {
                skipped.insert(r);
                continue;
            }
            let resolved = posix::normalize(&posix::join(&posix::dirname(&file), &r));
            if !seen.insert(resolved.clone()) {
                continue;
            }
            if !posix::is_within(&limit, &resolved) {
                skipped.insert(r);
                continue;
            }
            let Ok(meta) = fs::metadata(&resolved) else {
                missing.insert(r);
                continue;
            };
            if meta.is_dir() {
                continue;
            }
            let size = meta.len();
            if assets.len() >= MAX_BUNDLE_FILES || bytes + size > MAX_BUNDLE_BYTES {
                skipped.insert(r);
                error.get_or_insert_with(|| {
                    format!("the page and its assets exceed the bundle limit ({MAX_BUNDLE_FILES} files, {}).", mb(MAX_BUNDLE_BYTES))
                });
                continue;
            }
            if asset_set.insert(resolved.clone()) {
                assets.push(resolved.clone());
            }
            bytes += size;
            if matches!(extension_of(&posix::basename(&resolved)).as_str(), "html" | "htm" | "css" | "js" | "mjs" | "svg") {
                queue.push(resolved);
            }
        }
    }

    let mut root = page_dir;
    for a in &assets {
        while !posix::is_within(&root, a) {
            root = posix::dirname(&root);
        }
    }
    Plan { root, assets: dart_sorted(assets), missing: dart_sorted(missing), skipped: dart_sorted(skipped), error }
}

// ---- the tool

/// Where this chat's shown files are kept: a teammate's own folder, else the
/// thread's (the workspace's, for a pane on no thread).
fn shown_dir(ctx: &Ctx, teammate: Option<&str>) -> String {
    let own = match teammate {
        Some(id) => {
            let pinned = ctx.env(TEAMMATE_WORKSPACE_ENV).map(dart_trim).filter(|s| !s.is_empty()).map(String::from);
            let workspace = pinned.unwrap_or_else(|| ctx.workspace_root_dir().to_string());
            Path::new(&workspace).join("team").join(id)
        }
        None => PathBuf::from(ctx.workspace_dir()),
    };
    own.join(SHOWN_DIR).to_string_lossy().into_owned()
}

pub fn show_in_chat(ctx: &Ctx, args: &Map<String, Value>) -> Answer {
    let (path, title) = match (path_arg(ctx, args, "path"), opt_str(args, "title")) {
        (Ok(p), Ok(t)) => (p, t),
        (Err(e), _) | (_, Err(e)) => return Answer::Thrown(e),
    };
    let teammate = if ctx.role() == TEAMMATE_ROLE { teammate_id(ctx) } else { None };
    if teammate.is_none() && ctx.pane_id().is_none() {
        return Answer::Text("Error: WORKSPACE_PANE_ID is not set for this pane.".into());
    }
    let Some(path) = path.filter(|p| !dart_trim(p).is_empty()) else { return Answer::Text("Error: path is required.".into()) };
    let Some(title) = title.map(dart_trim).filter(|t| !t.is_empty()) else {
        return Answer::Text("Error: title is required: a descriptive title for the card.".into());
    };

    let shown = match store(ctx, &shown_dir(ctx, teammate.as_deref()), &path, title) {
        Ok(shown) => shown,
        Err(Unshown::Failed(message)) => return Answer::Text(format!("Error: {message}")),
        Err(Unshown::Threw(e)) => return Answer::Thrown(e),
    };

    let mut out = Map::new();
    out.insert("shown".into(), json!(true));
    out.insert("title".into(), json!(title));
    out.insert("storedAt".into(), json!(shown.path));
    if shown.assets > 0 {
        out.insert("assetsCopied".into(), json!(shown.assets));
    }
    if !shown.missing.is_empty() {
        out.insert("missingAssets".into(), json!(shown.missing.iter().take(20).collect::<Vec<_>>()));
    }
    if !shown.skipped.is_empty() {
        out.insert("assetsNotCopied".into(), json!(shown.skipped.iter().take(20).collect::<Vec<_>>()));
    }
    let note = if shown.missing.is_empty() && shown.skipped.is_empty() {
        ""
    } else {
        " Some local files the page links were not copied (listed); fix the links and show it again if the page needs them."
    };
    out.insert(
        "summary".into(),
        json!(format!(
            "It shows in your chat now: drawn there when the chat can preview its format, else as a file card. The chat holds a copy, so call again to show a revision.{note}"
        )),
    );
    Answer::Text(json_out(Value::Object(out)))
}

struct Shown {
    path: String,
    assets: usize,
    missing: Vec<String>,
    skipped: Vec<String>,
}

/// Why nothing was shown: its failure message, or the error it threw.
enum Unshown {
    Failed(String),
    Threw(String),
}

/// A copy of [source], and of the local files a page links, in [files_dir],
/// named after [title].
fn store(ctx: &Ctx, files_dir: &str, source: &str, title: &str) -> Result<Shown, Unshown> {
    use Unshown::{Failed, Threw};
    let given = dart_trim(source);
    // A path that cannot be statted reads as not found.
    if fs::metadata(given).is_err() {
        return Err(Failed(format!("file not found: {given}")));
    }
    let real = match fs::canonicalize(given) {
        Ok(real) => real.to_string_lossy().into_owned(),
        Err(e) => {
            let e = super::dart_io::fs_error("Cannot resolve symbolic links", given, &e);
            return Err(Failed(format!("could not read {given}: {e}")));
        }
    };
    let meta = fs::metadata(&real).ok().filter(|m| m.is_file());
    let Some(meta) = meta else {
        return Err(Failed(format!(
            "{given} is not a regular file (a folder, device or socket cannot be shown; show a file, or a page that links its assets)."
        )));
    };
    let length = meta.len();
    if length > MAX_FILE_BYTES {
        return Err(Failed(format!("the file is {}; the limit is {} per file.", mb(length), mb(MAX_FILE_BYTES))));
    }
    let (given_leaf, real_leaf) = (posix::basename(given), posix::basename(&real));
    let bytes = super::dart_io::read_bytes(Path::new(&real)).map_err(Threw)?;
    let content = latin1(&bytes);
    let mut leaves = vec![given_leaf.clone()];
    if real_leaf != given_leaf {
        leaves.push(real_leaf);
    }
    for leaf in &leaves {
        if let Some(blocked) = block_reason(leaf, &content) {
            return Err(Failed(blocked));
        }
    }
    drop(content);

    let ext = extension_of(&given_leaf);
    let plan = if ext == "html" || ext == "htm" {
        let plan = plan_html_bundle(ctx, &real);
        if let Some(error) = &plan.error {
            return Err(Failed(error.clone()));
        }
        for asset in &plan.assets {
            let asset_bytes = super::dart_io::read_bytes(Path::new(asset)).map_err(Threw)?;
            if let Some(blocked) = block_reason(&posix::basename(asset), &latin1(&asset_bytes)) {
                return Err(Failed(format!("the page links {}, and {blocked}", posix::relative(asset, &posix::dirname(&real)))));
            }
        }
        Some(plan)
    } else {
        None
    };
    let stem = readable_stem(title);

    super::dart_io::create_dir(Path::new(files_dir)).map_err(Threw)?;

    let bundled = plan.as_ref().is_some_and(|p| !p.assets.is_empty());
    let entry_path = if let (true, Some(plan)) = (bundled, &plan) {
        let staging = make_staging(files_dir)
            .map_err(|e| Threw(super::dart_io::fs_error("Creation of temporary directory failed", &posix::join(files_dir, ".stage-"), &e)))?;
        let copied = (|| -> Result<String, String> {
            let entry_rel = posix::relative(&real, &plan.root);
            for file in std::iter::once(&real).chain(&plan.assets) {
                let target = posix::join(&staging, &posix::relative(file, &plan.root));
                if let Some(parent) = Path::new(&target).parent() {
                    super::dart_io::create_dir(parent)?;
                }
                super::dart_io::copy(Path::new(file), Path::new(&target))?;
            }
            let dir_name = claim_folder(&staging, files_dir, &stem).map_err(|_| "FileSystemException: no free folder name".to_string())?;
            Ok(posix::join(&posix::join(files_dir, &dir_name), &entry_rel))
        })();
        match copied {
            Ok(entry) => entry,
            Err(e) => {
                let _ = fs::remove_dir_all(&staging);
                return Err(Failed(format!("could not store the page: {e}")));
            }
        }
    } else {
        let name = claim_file(files_dir, &stem, &ext)
            .map_err(|e| Threw(super::dart_io::fs_error("Cannot create file", &posix::join(files_dir, &format!("{stem}.{ext}")), &e)))?;
        let target = posix::join(files_dir, &name);
        let written = fs::OpenOptions::new()
            .write(true)
            .truncate(true)
            .open(&target)
            .and_then(|mut f| {
                f.write_all(&bytes)?;
                f.sync_all()
            })
            .map_err(|e| super::dart_io::fs_error("Cannot open file", &target, &e));
        if let Err(e) = written {
            let _ = fs::remove_file(&target);
            return Err(Failed(format!("could not store the file: {e}")));
        }
        target
    };

    let plan = plan.unwrap_or(Plan { root: String::new(), assets: Vec::new(), missing: Vec::new(), skipped: Vec::new(), error: None });
    Ok(Shown { path: entry_path, assets: plan.assets.len(), missing: plan.missing, skipped: plan.skipped })
}

/// `Directory.createTemp('.stage-')` inside [dir].
fn make_staging(dir: &str) -> std::io::Result<String> {
    loop {
        let tail: String = (0..6).map(|_| char::from_digit(rand::random::<u32>() % 36, 36).unwrap_or('0')).collect();
        let path = posix::join(dir, &format!(".stage-{tail}"));
        match fs::create_dir(&path) {
            Ok(()) => return Ok(path),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
}

/// `<stem>.<ext>`, else `<stem>-2.<ext>`, ..., created exclusively.
fn claim_file(dir: &str, stem: &str, ext: &str) -> std::io::Result<String> {
    let suffix = if ext.is_empty() { String::new() } else { format!(".{ext}") };
    for i in 1.. {
        let name = if i == 1 { format!("{stem}{suffix}") } else { format!("{stem}-{i}{suffix}") };
        let path = posix::join(dir, &name);
        if fs::metadata(&path).is_ok() {
            continue;
        }
        match fs::OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(_) => return Ok(name),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    unreachable!()
}

/// [staging] renamed to `<stem>`, else `<stem>-2`, ...
fn claim_folder(staging: &str, dir: &str, stem: &str) -> std::io::Result<String> {
    for i in 1..10000 {
        let name = if i == 1 { stem.to_string() } else { format!("{stem}-{i}") };
        let target = posix::join(dir, &name);
        if fs::metadata(&target).is_ok() {
            continue;
        }
        if fs::rename(staging, &target).is_ok() {
            return Ok(name);
        }
    }
    Err(std::io::Error::other("no free folder name"))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::collections::HashMap;

    /// An empty workspace directory, spelled as the disk spells it.
    fn workspace_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-chat-files-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        fs::canonicalize(dir).unwrap()
    }

    fn pane(workspace: &Path, extra: &[(&str, &str)]) -> Ctx {
        let dir = workspace.to_string_lossy().into_owned();
        let mut env: HashMap<String, String> = HashMap::from([("COMMANDSLATE_WORKSPACE_ROOT_DIR".to_string(), dir.clone())]);
        env.extend(extra.iter().map(|(k, v)| (k.to_string(), v.to_string())));
        Ctx::new(env, dir)
    }

    fn answer(ctx: &Ctx, path: &Path, title: &str) -> Value {
        let args = json!({"path": path.to_string_lossy(), "title": title});
        match show_in_chat(ctx, args.as_object().unwrap()) {
            Answer::Text(text) => serde_json::from_str(&text).unwrap_or(Value::String(text)),
            _ => panic!("no answer"),
        }
    }

    #[test]
    fn a_mermaid_diagram_may_be_shown() {
        for leaf in ["flow.mmd", "Login Flow.mermaid", "/scratch/arch-v2.MMD"] {
            assert_eq!(block_reason(leaf, "flowchart TD\n  A --> B\n"), None, "{leaf}");
        }
    }

    #[test]
    fn a_shown_file_is_copied_into_the_chats_own_folder_and_nowhere_else() {
        let workspace = workspace_dir("thread");
        let thread = workspace.join("threads/t-1");
        fs::create_dir_all(thread.join("scratch")).unwrap();
        let source = thread.join("scratch/mock.html");
        fs::write(&source, "<h1>Settings</h1>").unwrap();
        let ctx = pane(&workspace, &[("WORKSPACE_PANE_ID", "t-1"), ("COMMANDSLATE_WORKSPACE_DIR", &thread.to_string_lossy())]);

        let first = answer(&ctx, &source, "Settings mock-up");
        let stored = thread.join("shown/Settings-mock-up.html");
        assert_eq!(first["shown"], true, "{first}");
        assert_eq!(first["storedAt"], stored.to_string_lossy().as_ref());
        assert_eq!(fs::read_to_string(&stored).unwrap(), "<h1>Settings</h1>");
        // A revision is a second copy, so the earlier card keeps what it drew.
        let second = answer(&ctx, &source, "Settings mock-up");
        assert_eq!(second["storedAt"], thread.join("shown/Settings-mock-up-2.html").to_string_lossy().as_ref());
        assert!(!workspace.join("repos").exists(), "no library is written");
    }

    #[test]
    fn a_teammate_shows_into_its_own_folder_and_a_secret_is_refused() {
        let workspace = workspace_dir("teammate");
        let source = workspace.join("flow.mmd");
        fs::write(&source, "flowchart TD\n  A --> B\n").unwrap();
        let ctx =
            pane(&workspace, &[("WORKSPACE_ROLE", TEAMMATE_ROLE), (TEAMMATE_ENV, "mate-1"), (TEAMMATE_WORKSPACE_ENV, &workspace.to_string_lossy())]);
        assert!(listed(&ctx) && !listed(&pane(&workspace, &[("WORKSPACE_ROLE", TEAMMATE_ROLE)])));
        let shown = answer(&ctx, &source, "Flow");
        assert_eq!(shown["storedAt"], workspace.join("team/mate-1/shown/Flow.mmd").to_string_lossy().as_ref());

        let env = workspace.join(".env");
        fs::write(&env, "A=1").unwrap();
        let refused = answer(&ctx, &env, "Settings");
        assert!(refused.as_str().is_some_and(|text| text.starts_with("Error: ") && text.contains(".env")), "{refused}");
    }
}
