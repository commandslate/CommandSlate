// A CLI's error text as a one-line headline.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use super::dart_trim;
use crate::link_snapshot::JS_WS_CLASS;

/// The longest headline before it is cut at a word.
const TITLE_MAX: usize = 140;

fn re(cell: &'static OnceLock<Regex>, source: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(&source.replace(r"\s", &format!("[{JS_WS_CLASS}]"))).unwrap())
}

/// No terminal colour, tracing prefix or trailing
/// JSON-RPC code, and an error that arrived as a JSON body unwrapped.
pub fn clean_cli_error_text(raw: &str) -> String {
    static ANSI: OnceLock<Regex> = OnceLock::new();
    static TRACING: OnceLock<Regex> = OnceLock::new();
    static RPC_CODE: OnceLock<Regex> = OnceLock::new();
    let ansi = re(&ANSI, r"\x1B\[[0-9;?]*[ -/]*[@-~]");
    let tracing = re(&TRACING, r"^[0-9]{4}-[0-9][0-9]-[0-9][0-9]T[0-9:.]+Z?\s+(?:ERROR|WARN|INFO|DEBUG|TRACE)\s+[A-Za-z0-9_:]+:\s*");
    let rpc_code = re(&RPC_CODE, r"\s*\(code -?[0-9]+\)\s*$");
    let text = ansi.replace_all(raw, "");
    let text = dart_trim(&text);
    let text = tracing.replace(text, "");
    let mut text = rpc_code.replace(&text, "").into_owned();
    if let Some(unwrapped) = json_message(&text) {
        text = unwrapped;
    }
    dart_trim(&text).to_string()
}

pub fn tidy_cli_error_title(raw: &str) -> String {
    static MCP_REQUIRED: OnceLock<Regex> = OnceLock::new();
    static MCP_CLIENT: OnceLock<Regex> = OnceLock::new();
    static ERROR_PREFIX: OnceLock<Regex> = OnceLock::new();
    let clean = clean_cli_error_text(raw);
    let mcp_required = re(&MCP_REQUIRED, r"(?is)required MCP servers? failed to initiali[sz]e:\s*([^:]+?)\s*:\s*(.+)$");
    let mcp_client = re(&MCP_CLIENT, r#"(?is)MCP (?:client|server) for [`"]?([^`"\s]+)[`"]? failed to start\s*:?\s*(.*)$"#);
    if let Some(m) = mcp_required.captures(&clean).or_else(|| mcp_client.captures(&clean)) {
        return format!("MCP server \"{}\" did not start", dart_trim(&m[1]));
    }
    let error_prefix = re(&ERROR_PREFIX, r"(?i)^(?:error|fatal error)\s*:\s*");
    let mut head = clean;
    loop {
        let next = error_prefix.replace(&head, "").into_owned();
        if next == head {
            break;
        }
        head = next;
    }
    let first_line = dart_trim(head.split('\n').next().unwrap_or_default()).to_string();
    let units: Vec<u16> = first_line.encode_utf16().collect();
    let mut title = first_line;
    if units.len() > TITLE_MAX {
        // `lastIndexOf(' ', 140)`: the last space at or before unit 140.
        let cut = units[..=TITLE_MAX].iter().rposition(|&u| u == 0x20);
        let end = match cut {
            Some(c) if c > 40 => c,
            _ => TITLE_MAX,
        };
        title = format!("{}…", String::from_utf16_lossy(&units[..end]));
    }
    if title.is_empty() {
        title = "Something went wrong".into();
    }
    title
}

/// The `message` an error carried as a JSON body, or None.
fn json_message(text: &str) -> Option<String> {
    if !text.starts_with('{') {
        return None;
    }
    let decoded: Value = serde_json::from_str(text).ok()?;
    let m = decoded.as_object()?;
    match m.get("error") {
        Some(Value::Object(e)) if e.get("message").is_some_and(Value::is_string) => {
            return e["message"].as_str().map(str::to_string);
        }
        Some(Value::String(e)) if !e.is_empty() => return Some(e.clone()),
        _ => {}
    }
    m.get("message").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}
