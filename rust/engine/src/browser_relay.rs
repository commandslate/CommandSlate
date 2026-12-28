// The engine's end of the browser tools' pane files, for the chats it runs:
// `browser_control.json` (browser_read, browser_act, browser_eval),
// `open_preview.json` (open_in_browser) and `browse.json` (browse). Each
// request is taken once, by its requestId, and every answer is written in the
// `cs-seq` envelope, numbered one past the file's own.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{Map, Value};

use crate::questions::{dart_time_ms, read, text, write_sequenced};

pub const CONTROL_FILE: &str = "browser_control.json";
pub const CONTROL_RESULT_FILE: &str = "browser_control_result.json";
pub const OPEN_PREVIEW_FILE: &str = "open_preview.json";
pub const OPEN_PREVIEW_RESULT_FILE: &str = "open_preview_result.json";
pub const BROWSE_FILE: &str = "browse.json";
pub const BROWSE_RESULT_FILE: &str = "browse_result.json";

/// The browser control timeout's default and ceiling.
const DEFAULT_CONTROL_TIMEOUT_S: i64 = 20;
const MAX_CONTROL_TIMEOUT_S: i64 = 90;
const OPEN_PREVIEW_TIMEOUT_S: i64 = 30;
/// The browse timeout's default and ceiling.
const DEFAULT_BROWSE_TIMEOUT_S: i64 = 30;
const MAX_BROWSE_TIMEOUT_S: i64 = 120;
/// The asker waits its timeout plus 10 s; a
/// request older than that (one left from before the engine started) is not
/// answered. Any less and a request the asker still waits on is dropped.
const STALE_SLACK_MS: i64 = 10_000;

const STATUSES: [&str; 5] = ["ok", "failed", "stopped", "unavailable", "timeout"];

/// One browser_* call waiting on the thread's browser.
#[derive(Debug, Clone, PartialEq)]
pub struct ControlRequest {
    pub request_id: String,
    pub action: String,
    pub params: Map<String, Value>,
    pub timeout_seconds: i64,
}

impl ControlRequest {
    /// The notice's `request`, the contract's fields only.
    pub fn to_wire(&self) -> Value {
        serde_json::json!({
            "requestId": self.request_id,
            "action": self.action,
            "params": self.params,
            "timeoutSeconds": self.timeout_seconds,
        })
    }
}

/// One open_in_browser call.
#[derive(Debug, Clone, PartialEq)]
pub struct OpenPreview {
    pub request_id: String,
    pub url: String,
    pub note: String,
}

/// One browse call.
#[derive(Debug, Clone, PartialEq)]
pub struct Browse {
    pub request_id: String,
    pub url: String,
}

/// What one sweep of a pane found new.
#[derive(Debug, Default)]
pub struct Found {
    pub control: Option<ControlRequest>,
    pub open_preview: Option<OpenPreview>,
    pub browse: Option<Browse>,
}

impl Found {
    pub fn is_empty(&self) -> bool {
        self.control.is_none() && self.open_preview.is_none() && self.browse.is_none()
    }
}

/// The last requestId taken from each of a pane's files.
type Taken = HashMap<&'static str, String>;

/// A decoded request file: its requestId, how long its asker waits in
/// seconds, and the request.
type Decode<T> = fn(&Map<String, Value>) -> Option<(String, i64, T)>;

/// Shared by every watch on a pane: a chat relaunched before its old
/// session's loop has stopped has two for a moment.
static TAKEN: LazyLock<Mutex<HashMap<PathBuf, Arc<Mutex<Taken>>>>> = LazyLock::new(Default::default);

/// One pane's request files, swept as often as the agent's round trips need.
/// Remembers the last requestId taken from each file, so each comes once.
#[derive(Clone)]
pub struct PaneWatch {
    pane: PathBuf,
    taken: Arc<Mutex<Taken>>,
}

impl PaneWatch {
    pub fn new(pane: PathBuf) -> Self {
        let taken = TAKEN.lock().unwrap_or_else(|e| e.into_inner()).entry(pane.clone()).or_default().clone();
        Self { pane, taken }
    }

    /// The requests not taken before that the asker still waits on.
    pub fn sweep(&self, now_ms: i64) -> Found {
        let mut taken = self.taken.lock().unwrap_or_else(|e| e.into_inner());
        Found {
            control: self.take(&mut taken, CONTROL_FILE, CONTROL_RESULT_FILE, now_ms, control_request),
            open_preview: self.take(&mut taken, OPEN_PREVIEW_FILE, OPEN_PREVIEW_RESULT_FILE, now_ms, open_preview),
            browse: self.take(&mut taken, BROWSE_FILE, BROWSE_RESULT_FILE, now_ms, browse),
        }
    }

    /// A partial write does not decode and is read again next sweep; a
    /// request already answered or given up on is taken but not returned.
    fn take<T>(&self, taken: &mut Taken, file: &'static str, result_file: &str, now_ms: i64, decode: Decode<T>) -> Option<T> {
        let body = read(&self.pane.join(file))?;
        let (id, timeout_s, request) = decode(&body)?;
        if taken.get(file) == Some(&id) {
            return None;
        }
        taken.insert(file, id.clone());
        let asked = body.get("requestedAt").and_then(Value::as_str).and_then(dart_time_ms);
        if asked.is_some_and(|at| now_ms > at + timeout_s * 1000 + STALE_SLACK_MS) {
            return None;
        }
        let answered = read(&self.pane.join(result_file)).is_some_and(|r| text(&r, "requestId") == Some(id.as_str()));
        (!answered).then_some(request)
    }
}

fn clamp_timeout(raw: Option<&Value>, default: i64, max: i64) -> i64 {
    match raw.and_then(Value::as_f64).map(|v| v as i64) {
        Some(v) if v >= 1 => v.min(max),
        _ => default,
    }
}

fn control_request(body: &Map<String, Value>) -> Option<(String, i64, ControlRequest)> {
    let request_id = text(body, "requestId")?.to_string();
    let action = text(body, "action")?.to_string();
    let params = body.get("params").and_then(Value::as_object).cloned().unwrap_or_default();
    let timeout_seconds = clamp_timeout(body.get("timeoutSeconds"), DEFAULT_CONTROL_TIMEOUT_S, MAX_CONTROL_TIMEOUT_S);
    let request = ControlRequest { request_id: request_id.clone(), action, params, timeout_seconds };
    Some((request_id, timeout_seconds, request))
}

fn open_preview(body: &Map<String, Value>) -> Option<(String, i64, OpenPreview)> {
    let request_id = text(body, "requestId")?.to_string();
    let url = text(body, "url")?.to_string();
    let note = body.get("note").and_then(Value::as_str).unwrap_or_default().to_string();
    Some((request_id.clone(), OPEN_PREVIEW_TIMEOUT_S, OpenPreview { request_id, url, note }))
}

fn browse(body: &Map<String, Value>) -> Option<(String, i64, Browse)> {
    let request_id = text(body, "requestId")?.to_string();
    let url = text(body, "url")?.to_string();
    let timeout_s = clamp_timeout(body.get("timeoutSeconds"), DEFAULT_BROWSE_TIMEOUT_S, MAX_BROWSE_TIMEOUT_S);
    Some((request_id.clone(), timeout_s, Browse { request_id, url }))
}

/// A window's result as `BrowserControlResult.toJson` writes it: its fields
/// in that order, `data` only when it holds something. Refused without a
/// requestId or with an unknown status.
pub fn control_result_body(result: Value) -> Result<Map<String, Value>, String> {
    let Value::Object(mut raw) = result else {
        return Err("result must be an object".into());
    };
    let request_id = text(&raw, "requestId").ok_or("result.requestId is required")?.to_string();
    let status = raw.get("status").and_then(Value::as_str).unwrap_or_default();
    if !STATUSES.contains(&status) {
        return Err(format!("result.status must be one of {}", STATUSES.join(", ")));
    }
    let mut body = Map::new();
    body.insert("requestId".into(), Value::String(request_id));
    body.insert("status".into(), Value::String(status.to_string()));
    for key in ["message", "url", "title"] {
        if let Some(Value::String(s)) = raw.remove(key) {
            body.insert(key.into(), Value::String(s));
        }
    }
    if let Some(Value::Object(data)) = raw.remove("data") {
        if !data.is_empty() {
            body.insert("data".into(), Value::Object(data));
        }
    }
    if let Some(Value::String(image)) = raw.remove("imagePngBase64") {
        body.insert("imagePngBase64".into(), Value::String(image));
    }
    Ok(body)
}

/// Writes a result where the asking browser_* tool reads it. Blocking: a
/// screenshot is megabytes, so callers run it off the runtime.
pub fn write_control_result(pane: &Path, body: Map<String, Value>, now_ms: i64) -> Result<(), String> {
    write_sequenced(&pane.join(CONTROL_RESULT_FILE), body, now_ms)
}

/// The answer when there is no browser to act on.
pub fn control_unavailable(request_id: &str, message: &str) -> Map<String, Value> {
    let mut body = Map::new();
    body.insert("requestId".into(), Value::String(request_id.into()));
    body.insert("status".into(), Value::String("unavailable".into()));
    body.insert("message".into(), Value::String(message.into()));
    body
}

/// What an open-preview request is checked for before opening: an http(s) URL with a host.
pub fn is_page_url(url: &str) -> bool {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"));
    rest.and_then(|r| r.split(['/', '?', '#']).next())
        .map(|authority| authority.rsplit('@').next().unwrap_or_default())
        .and_then(|host| host.split(':').next())
        .is_some_and(|host| !host.is_empty())
}

/// Whether [typed] names a file on this computer rather than a web address:
/// a `file:` URL, or a path to a web page file.
pub fn names_a_file(typed: &str) -> bool {
    typed.starts_with("file:") || (!typed.contains("://") && is_page_file(Path::new(typed)))
}

fn is_page_file(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e| ["html", "htm", "xhtml", "svg"].iter().any(|k| e.eq_ignore_ascii_case(k)))
}

/// A web page file an agent asks to show, as the `file:` URL the Browser
/// loads. Only a page file that exists inside one of [roots] (the thread's
/// own folders) after links resolve: an agent shows what it made, never any
/// other file on the computer. A relative path is read against [cwd], then
/// each root.
pub fn page_file_url(typed: &str, cwd: &Path, roots: &[PathBuf]) -> Result<String, &'static str> {
    const NOT_A_PAGE: &str = "Only an .html, .htm, .xhtml or .svg file opens in the browser.";
    const NOT_FOUND: &str = "No such file.";
    const OUTSIDE: &str = "That file is outside this thread's folders, so it was not opened.";
    let named = typed.strip_prefix("file://").map(|rest| rest.strip_prefix("localhost").unwrap_or(rest)).unwrap_or(typed);
    // `file:///C:/x` leaves `/C:/x`, which is no Windows path.
    let named = match named.as_bytes() {
        [b'/', drive, b':', ..] if drive.is_ascii_alphabetic() => &named[1..],
        _ => named,
    };
    let decoded = percent_decoded(named);
    let given = Path::new(&decoded);
    if !is_page_file(given) {
        return Err(NOT_A_PAGE);
    }
    let candidates: Vec<PathBuf> = if given.is_absolute() {
        vec![given.to_path_buf()]
    } else {
        std::iter::once(cwd).chain(roots.iter().map(PathBuf::as_path)).map(|base| base.join(given)).collect()
    };
    let real = candidates.iter().find_map(|c| std::fs::canonicalize(c).ok().filter(|p| p.is_file())).ok_or(NOT_FOUND)?;
    // The link's target decides, so a link out of the thread's folders is refused.
    if !is_page_file(&real) {
        return Err(NOT_A_PAGE);
    }
    if !roots.iter().filter_map(|r| std::fs::canonicalize(r).ok()).any(|root| real.starts_with(root)) {
        return Err(OUTSIDE);
    }
    Ok(file_url(&real))
}

fn percent_decoded(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%').then(|| text.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())).flatten();
        match hex {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// [path], absolute, as a `file:` URL: forward slashes, Windows' `\\?\` prefix
/// dropped, and every byte a URL would read as its own escaped.
fn file_url(path: &Path) -> String {
    let text = path.to_string_lossy().replace('\\', "/");
    let text = text.strip_prefix("//?/").unwrap_or(&text);
    let mut url = String::from(if text.starts_with('/') { "file://" } else { "file:///" });
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"/:-._~".contains(&byte) {
            url.push(byte as char);
        } else {
            url.push_str(&format!("%{byte:02X}"));
        }
    }
    url
}

/// An open-preview result, as its channel writes it.
pub struct OpenPreviewAnswer {
    pub status: &'static str,
    pub thread_title: Option<String>,
    pub on_screen: bool,
    pub message: Option<&'static str>,
}

pub fn write_open_preview_result(pane: &Path, request: &OpenPreview, answer: OpenPreviewAnswer, now_ms: i64) -> Result<(), String> {
    let mut body = Map::new();
    body.insert("requestId".into(), Value::String(request.request_id.clone()));
    body.insert("status".into(), Value::String(answer.status.into()));
    body.insert("url".into(), Value::String(request.url.clone()));
    // Opened: the tab was pointed at it; the window does not say where it ended up.
    if answer.status == "opened" {
        body.insert("finalUrl".into(), Value::String(request.url.clone()));
    }
    body.insert("truncated".into(), Value::Bool(false));
    body.insert("readFromVisibleTab".into(), Value::Bool(false));
    if let Some(title) = answer.thread_title {
        body.insert("threadTitle".into(), Value::String(title));
    }
    body.insert("onScreen".into(), Value::Bool(answer.on_screen));
    if let Some(message) = answer.message {
        body.insert("message".into(), Value::String(message.into()));
    }
    write_sequenced(&pane.join(OPEN_PREVIEW_RESULT_FILE), body, now_ms)
}

/// A browse result saying browse cannot be done here: it needs an
/// off-screen browser engine, which a client window does not have.
pub fn write_browse_unavailable(pane: &Path, request: &Browse, now_ms: i64) -> Result<(), String> {
    let mut body = Map::new();
    body.insert("requestId".into(), Value::String(request.request_id.clone()));
    body.insert("status".into(), Value::String("unavailable".into()));
    body.insert("requestedUrl".into(), Value::String(request.url.clone()));
    body.insert("truncated".into(), Value::Bool(false));
    body.insert("message".into(), Value::String(BROWSE_UNAVAILABLE.into()));
    write_sequenced(&pane.join(BROWSE_RESULT_FILE), body, now_ms)
}

const BROWSE_UNAVAILABLE: &str = "browse is not available in this CommandSlate: it has no off-screen browser to read pages in. \
     Use open_in_browser to open the page in the thread's browser, then browser_read to read it.";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;

    fn pane(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cs-browser-relay-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// As the control channel writes it.
    fn submit(pane: &Path, seq: u64, action: &str, requested_at: &str) {
        let body = json!({
            "requestId": format!("bc-{seq}"),
            "action": action,
            "params": {"ref": "e12", "text": "hi"},
            "timeoutSeconds": 20,
            "requestedAt": requested_at,
        });
        fs::write(pane.join(CONTROL_FILE), format!("<!-- cs-seq: {seq} -->\n{body}")).unwrap();
    }

    fn local_now() -> (String, i64) {
        let now = chrono::Local::now();
        (now.naive_local().format("%Y-%m-%dT%H:%M:%S%.6f").to_string(), now.timestamp_millis())
    }

    /// The `cs-seq` envelope unwrapped, then the payload decoded.
    fn dart_read(file: &Path) -> (Option<u64>, Value) {
        let content = fs::read_to_string(file).unwrap();
        let re = regex::Regex::new(r"^<!--\s*cs-seq:\s*(\d+)\s*-->\s*").unwrap();
        let found = re.captures(&content).expect("a cs-seq envelope");
        let seq = found[1].parse().ok();
        (seq, serde_json::from_str(content[found[0].len()..].trim()).unwrap())
    }

    #[test]
    fn each_control_request_is_taken_once() {
        let pane = pane("once");
        let (asked, now) = local_now();
        let watch = PaneWatch::new(pane.clone());
        assert!(watch.sweep(now).is_empty(), "nothing asked yet");

        submit(&pane, 1, "snapshot", &asked);
        let first = watch.sweep(now).control.expect("the first request");
        assert_eq!(first.request_id, "bc-1");
        assert_eq!(first.action, "snapshot");
        assert_eq!(first.params, json!({"ref": "e12", "text": "hi"}).as_object().unwrap().clone());
        assert_eq!(first.timeout_seconds, 20);
        assert!(watch.sweep(now).control.is_none(), "the same request is not taken twice");

        submit(&pane, 2, "click", &asked);
        assert_eq!(watch.sweep(now).control.map(|r| r.request_id).as_deref(), Some("bc-2"));
        assert!(watch.sweep(now).control.is_none());
    }

    #[test]
    fn a_partial_write_is_read_again_and_a_stale_or_answered_one_never() {
        let pane = pane("partial");
        let (asked, now) = local_now();
        let watch = PaneWatch::new(pane.clone());
        fs::write(pane.join(CONTROL_FILE), "<!-- cs-seq: 3 -->\n{\"requestId\": \"bc-3\", \"act").unwrap();
        assert!(watch.sweep(now).control.is_none());
        submit(&pane, 3, "tabs", &asked);
        assert!(watch.sweep(now).control.is_some(), "the finished write is taken");

        // Left from before a restart: the asker gave up long ago.
        submit(&pane, 4, "tabs", &asked);
        assert!(watch.sweep(now + 60_000).control.is_none());

        // Already answered, by the app or an engine before this one.
        submit(&pane, 5, "tabs", &asked);
        let answered = control_result_body(json!({"requestId": "bc-5", "status": "ok"})).unwrap();
        write_control_result(&pane, answered, now).unwrap();
        assert!(PaneWatch::new(pane.clone()).sweep(now).control.is_none());
    }

    #[test]
    fn a_timeout_is_clamped_as_the_dart_side_clamps_it() {
        let body = |t: Value| json!({"requestId": "bc-1", "action": "wait", "timeoutSeconds": t});
        let timeout = |t: Value| control_request(body(t).as_object().unwrap()).unwrap().1;
        assert_eq!(timeout(json!(500)), 90);
        assert_eq!(timeout(json!(0)), 20);
        assert_eq!(timeout(Value::Null), 20);
        assert_eq!(timeout(json!(45)), 45);
    }

    #[test]
    fn a_result_is_written_as_write_result_writes_it() {
        let pane = pane("result");
        let image = "iVBORw0KGgo".repeat(200_000);
        let result = json!({
            "requestId": "bc-7",
            "status": "ok",
            "url": "http://localhost:41013/",
            "title": "Home",
            "data": {"tabs": [{"id": 1, "active": true}]},
            "imagePngBase64": image,
            "extra": "dropped",
        });
        let now = chrono::Utc::now().timestamp_millis();
        write_control_result(&pane, control_result_body(result).unwrap(), now).unwrap();
        let (seq, body) = dart_read(&pane.join(CONTROL_RESULT_FILE));
        assert_eq!(seq, Some(1), "a new file starts at 1");
        let keys: Vec<_> = body.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["requestId", "status", "url", "title", "data", "imagePngBase64"]);
        assert_eq!(body["data"], json!({"tabs": [{"id": 1, "active": true}]}));
        assert_eq!(body["imagePngBase64"].as_str().map(str::len), Some(image.len()));

        // nextWriteSequence: one past the file's own; an empty data is left out.
        let failed = control_result_body(json!({"requestId": "bc-8", "status": "failed", "message": "No such ref.", "data": {}})).unwrap();
        write_control_result(&pane, failed, now).unwrap();
        let (seq, body) = dart_read(&pane.join(CONTROL_RESULT_FILE));
        assert_eq!(seq, Some(2));
        assert_eq!(body, json!({"requestId": "bc-8", "status": "failed", "message": "No such ref."}));
    }

    #[test]
    fn a_result_without_an_id_or_a_known_status_is_refused() {
        assert!(control_result_body(json!({"status": "ok"})).is_err());
        assert!(control_result_body(json!({"requestId": " ", "status": "ok"})).is_err());
        assert!(control_result_body(json!({"requestId": "bc-1", "status": "done"})).is_err());
        assert!(control_result_body(json!("bc-1")).is_err());
    }

    #[test]
    fn the_unavailable_answer_is_a_decodable_result() {
        let pane = pane("unavailable");
        let now = chrono::Utc::now().timestamp_millis();
        write_control_result(&pane, control_unavailable("bc-2", "No window."), now).unwrap();
        let (_, body) = dart_read(&pane.join(CONTROL_RESULT_FILE));
        assert_eq!(body, json!({"requestId": "bc-2", "status": "unavailable", "message": "No window."}));
    }

    #[test]
    fn open_preview_and_browse_are_taken_and_answered() {
        let pane = pane("open");
        let (asked, now) = local_now();
        let request = json!({"requestId": "op-1", "url": "http://localhost:3000/", "note": "the fix", "requestedAt": asked});
        fs::write(pane.join(OPEN_PREVIEW_FILE), format!("<!-- cs-seq: 1 -->\n{request}")).unwrap();
        let browse_ask = json!({"requestId": "b-1", "url": "https://example.com", "timeoutSeconds": 30, "maxChars": 12000, "requestedAt": asked});
        fs::write(pane.join(BROWSE_FILE), format!("<!-- cs-seq: 1 -->\n{browse_ask}")).unwrap();

        let watch = PaneWatch::new(pane.clone());
        let found = watch.sweep(now);
        let open = found.open_preview.expect("the open request");
        assert_eq!((open.url.as_str(), open.note.as_str()), ("http://localhost:3000/", "the fix"));
        let answer = OpenPreviewAnswer { status: "opened", thread_title: Some("Fix".into()), on_screen: true, message: None };
        write_open_preview_result(&pane, &open, answer, now).unwrap();
        let (seq, body) = dart_read(&pane.join(OPEN_PREVIEW_RESULT_FILE));
        assert_eq!(seq, Some(1));
        assert_eq!(body["requestId"], "op-1");
        assert_eq!(body["status"], "opened");
        assert_eq!(body["threadTitle"], "Fix");
        assert_eq!(body["onScreen"], true);

        let browse = found.browse.expect("the browse request");
        write_browse_unavailable(&pane, &browse, now).unwrap();
        let (_, body) = dart_read(&pane.join(BROWSE_RESULT_FILE));
        assert_eq!(body["requestId"], "b-1");
        assert_eq!(body["status"], "unavailable");
        assert_eq!(body["requestedUrl"], "https://example.com");

        assert!(watch.sweep(now).is_empty(), "each is taken once");
    }

    #[test]
    fn an_agent_opens_only_a_page_file_inside_its_threads_folders() {
        let base = std::env::temp_dir().join(format!("cs-page-file-{}", std::process::id()));
        let (mine, other) = (base.join("mine dir"), base.join("other"));
        fs::create_dir_all(&mine).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::write(mine.join("index.html"), "<p>hi</p>").unwrap();
        fs::write(mine.join("notes.txt"), "x").unwrap();
        fs::write(other.join("secret.html"), "x").unwrap();
        let roots = vec![mine.clone()];
        let url = page_file_url("index.html", &mine, &roots).unwrap();
        assert!(url.starts_with("file:///") && url.ends_with("/mine%20dir/index.html"), "{url}");
        // The URL it was given opens the same file.
        assert_eq!(page_file_url(&url, &other, &roots).unwrap(), url);
        assert!(page_file_url("notes.txt", &mine, &roots).is_err());
        assert!(page_file_url("missing.html", &mine, &roots).is_err());
        assert!(page_file_url(other.join("secret.html").to_str().unwrap(), &mine, &roots).is_err());
        assert!(page_file_url("../other/secret.html", &mine, &roots).is_err());
        assert!(
            names_a_file("out/report.html")
                && names_a_file("file:///x.html")
                && !names_a_file("localhost:3000")
                && !names_a_file("https://a.dev/x.html")
        );
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn only_an_http_url_with_a_host_is_a_page() {
        assert!(is_page_url("http://localhost:3000/a?b"));
        assert!(is_page_url("https://user@example.com"));
        assert!(!is_page_url("https:///path"));
        assert!(!is_page_url("file:///etc/passwd"));
        assert!(!is_page_url("localhost:3000"));
    }
}
