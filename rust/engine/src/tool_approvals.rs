//! Tool approvals for a chat the engine runs (run1). The harness asks over
//! its own pipe (`--permission-prompt-tool stdio`): a `can_use_tool` control
//! request waits here until the operator answers it from their window.
//!
//! A tool allowed for good goes into the workspace's `tool-approvals.json`,
//! under these rules: plain tool names
//! only, and only allows.

use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::protocol::{dart_json, dart_json_indented};
use crate::workspaces::write_file;

const FILE: &str = "tool-approvals.json";

/// Never asked about, so never stored.
const AUTO_APPROVED: [&str; 10] = ["Read", "Glob", "Grep", "LS", "NotebookRead", "TodoWrite", "WebFetch", "WebSearch", "BashOutput", "Task"];

const WORKSPACE_TOOL_PREFIX: &str = "mcp__commandslate-mcp__";

/// An MCP server's two sign-in tools.
const MCP_AUTH_SUFFIXES: [&str; 2] = ["__authenticate", "__complete_authentication"];

/// `mcp__<server>__authenticate` or its completion.
fn is_mcp_auth_tool(name: &str) -> bool {
    name.strip_prefix("mcp__")
        .is_some_and(|rest| MCP_AUTH_SUFFIXES.iter().any(|suffix| rest.strip_suffix(suffix).is_some_and(|server| !server.is_empty())))
}

/// The workspace's own tools (`ask_operator` and the
/// rest), MCP sign-in, and the read-only built-ins. Never put to the operator.
pub fn auto_approved(name: &str) -> bool {
    name.starts_with(WORKSPACE_TOOL_PREFIX) || is_mcp_auth_tool(name) || AUTO_APPROVED.contains(&name)
}

/// What the harness is told when the operator says no.
const DECLINED: &str = "The operator declined this.";

fn file(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join(FILE)
}

/// A plain tool name. A parameterised rule is refused
/// because the CLI does not honour one from here.
pub fn storable(name: &str) -> bool {
    !name.is_empty() && !name.contains(['(', ')', ' ', '\n']) && !name.starts_with(WORKSPACE_TOOL_PREFIX) && !AUTO_APPROVED.contains(&name)
}

/// The tools allowed for good in this workspace. A file that cannot be read
/// allows nothing, so the rail never fails open.
pub fn stored(workspace_dir: &Path) -> BTreeSet<String> {
    fs::read_to_string(file(workspace_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.get("tools")?.as_array().cloned())
        .into_iter()
        .flatten()
        .filter_map(|tool| tool.as_str().map(|name| name.trim().to_string()))
        .filter(|name| storable(name))
        .collect()
}

/// Allows [tool] for good.
pub fn remember(workspace_dir: &Path, tool: &str) {
    let tool = tool.trim();
    let mut tools = stored(workspace_dir);
    if !storable(tool) || !tools.insert(tool.to_string()) {
        return;
    }
    let text = dart_json_indented(&json!({"version": 1, "tools": tools}));
    let _ = write_file(&file(workspace_dir), &text);
}

/// Asks again for [tool]. The next launch's
/// `--settings` leaves it out; a running chat keeps it until it restarts.
pub fn revoke(workspace_dir: &Path, tool: &str) -> Result<(), crate::workspaces::WsError> {
    let mut tools = stored(workspace_dir);
    if !tools.remove(tool.trim()) {
        return Ok(());
    }
    write_file(&file(workspace_dir), &dart_json_indented(&json!({"version": 1, "tools": tools})))
}

/// One tool use the harness waits on.
#[derive(Clone, Debug, PartialEq)]
pub struct Asked {
    pub request_id: String,
    pub tool: String,
    /// The tool's input, given back untouched when it is allowed.
    pub input: Value,
    /// The harness's own words for why it asks.
    pub reason: Option<String>,
}

impl Asked {
    pub fn to_json(&self) -> Value {
        let mut out = json!({
            "requestId": self.request_id,
            "tool": self.tool,
            "input": self.input,
            "canRemember": storable(&self.tool),
        });
        if let Some(reason) = &self.reason {
            out["reason"] = json!(reason);
        }
        out
    }
}

fn asked(line: &Value) -> Option<Asked> {
    let request = line.get("request")?;
    if request.get("subtype")?.as_str()? != "can_use_tool" {
        return None;
    }
    let words = |key: &str| request.get(key)?.as_str().map(String::from);
    Some(Asked {
        request_id: line.get("request_id")?.as_str()?.to_string(),
        tool: words("tool_name")?,
        input: request.get("input").cloned().unwrap_or_else(|| json!({})),
        reason: words("decision_reason").filter(|r| !r.is_empty()),
    })
}

/// The control response that settles [asked].
fn answer(asked: &Asked, allow: bool) -> String {
    respond(asked, allow, DECLINED)
}

/// A control response that denies with [why] when it does not allow.
fn respond(asked: &Asked, allow: bool, why: &str) -> String {
    let response = if allow { json!({"behavior": "allow", "updatedInput": asked.input}) } else { json!({"behavior": "deny", "message": why}) };
    format!(
        "{}\n",
        dart_json(&json!({
            "type": "control_response",
            "response": {
                "subtype": "success",
                "request_id": asked.request_id,
                "response": response,
            },
        }))
    )
}

/// What settling one request does.
pub struct Settled {
    /// Lines for the harness's stdin.
    pub lines: Vec<String>,
    /// The tool to keep in the workspace's file.
    pub remembered: Option<String>,
}

/// One running chat's approvals: what it waits on, and the tools allowed
/// for good since it started (the launch settings cover the earlier ones).
#[derive(Default)]
pub struct Pending {
    waiting: Vec<Asked>,
    always: BTreeSet<String>,
    /// The chat runs with full access: nothing but a question is put up.
    full_access: bool,
    /// `AskUserQuestion` and `ExitPlanMode` requests for the operator's
    /// question, not yet handed to [crate::operator_tools].
    to_ask: Vec<Asked>,
    /// Those being asked, until the harness cancels them or the turn ends.
    asking: BTreeSet<String>,
    /// The workspace and the pane its questions go up in; None where there
    /// is nobody to ask, and then [take] denies them at once.
    ask_in: Option<(PathBuf, PathBuf)>,
}

impl Pending {
    /// A chat's approvals; with [full_access] every tool goes through
    /// unasked. `AskUserQuestion` and `ExitPlanMode` are never approvals:
    /// [take] sets them aside for the operator's question.
    pub fn new(full_access: bool) -> Self {
        Self { full_access, ..Self::default() }
    }

    /// Whether [tool] goes through without the operator being asked.
    fn goes_through(&self, tool: &str) -> bool {
        auto_approved(tool) || self.always.contains(tool) || self.full_access
    }

    pub fn to_json(&self) -> Value {
        Value::Array(self.waiting.iter().map(Asked::to_json).collect())
    }

    /// Takes one stdout line of the chat. A request for a tool that goes
    /// through ([goes_through]) is answered at once, with the line returned
    /// here; any other waits. A cancelled request and a finished turn stop
    /// the waiting.
    pub fn take(&mut self, line: &[u8]) -> Option<String> {
        let text = std::str::from_utf8(line).ok()?;
        if !text.contains("\"control_") && !text.contains("\"result\"") {
            return None;
        }
        let parsed: Value = serde_json::from_str(text).ok()?;
        match parsed.get("type")?.as_str()? {
            "control_request" => {
                let asked = asked(&parsed)?;
                if crate::operator_tools::handles(&asked.tool) {
                    if self.ask_in.is_none() {
                        return Some(respond(&asked, false, DECLINED));
                    }
                    self.asking.insert(asked.request_id.clone());
                    self.to_ask.push(asked);
                    return None;
                }
                if self.goes_through(&asked.tool) {
                    return Some(answer(&asked, true));
                }
                self.waiting.push(asked);
            }
            "control_cancel_request" => {
                let id = parsed.get("request_id")?.as_str()?;
                self.waiting.retain(|a| a.request_id != id);
                self.asking.remove(id);
            }
            "result" => {
                self.waiting.clear();
                self.asking.clear();
            }
            _ => {}
        }
        None
    }

    /// Questions go up in [pane], under [workspace]'s settings.
    pub fn asking_in(mut self, workspace: PathBuf, pane: PathBuf) -> Self {
        self.ask_in = Some((workspace, pane));
        self
    }

    /// The workspace and pane [asking_in] set.
    pub fn ask_in(&self) -> Option<&(PathBuf, PathBuf)> {
        self.ask_in.as_ref()
    }

    /// Whether this chat runs with full access.
    pub fn full_access(&self) -> bool {
        self.full_access
    }

    /// Turns full access on or off for the requests to come; on, what
    /// waits goes through, with the lines for the harness returned.
    pub fn set_full_access(&mut self, on: bool) -> Vec<String> {
        self.full_access = on;
        if !on {
            return Vec::new();
        }
        std::mem::take(&mut self.waiting).iter().map(|a| answer(a, true)).collect()
    }

    /// The requests [take] set aside for the operator's question.
    pub fn take_to_ask(&mut self) -> Vec<Asked> {
        std::mem::take(&mut self.to_ask)
    }

    /// Whether the harness still waits on [request_id]'s question.
    pub fn still_asking(&self, request_id: &str) -> bool {
        self.asking.contains(request_id)
    }

    /// Stops waiting on every question, as a stopped turn does.
    pub fn stop_asking(&mut self) {
        self.asking.clear();
    }

    /// The control response for a question's [decision]; None once the
    /// harness stopped waiting on it.
    pub fn asked(&mut self, asked: &Asked, decision: &crate::operator_tools::Decision) -> Option<String> {
        if !self.asking.remove(&asked.request_id) {
            return None;
        }
        Some(match decision {
            crate::operator_tools::Decision::Allow => respond(asked, true, ""),
            crate::operator_tools::Decision::Deny(why) => respond(asked, false, why),
        })
    }

    /// The operator's answer to [request_id]; None when nothing waits on it.
    /// With [remember] an allow covers the tool from now on, and every other
    /// request for it that waits.
    pub fn settle(&mut self, request_id: &str, allow: bool, remember: bool) -> Option<Settled> {
        let at = self.waiting.iter().position(|a| a.request_id == request_id)?;
        let asked = self.waiting.remove(at);
        let mut lines = vec![answer(&asked, allow)];
        let remembered = (allow && remember && storable(&asked.tool)).then(|| asked.tool.clone());
        if let Some(tool) = &remembered {
            self.always.insert(tool.clone());
            let (same, rest) = std::mem::take(&mut self.waiting).into_iter().partition(|a| &a.tool == tool);
            self.waiting = rest;
            lines.extend(same.iter().map(|a| answer(a, true)));
        }
        Some(Settled { lines, remembered })
    }

    /// Settles everything that waits with nobody there to ask, as the
    /// workspace's unattended tool policy says: an
    /// allow, or a deny the agent can act on rather than wait out.
    pub fn settle_unattended(&mut self, allow: bool) -> Vec<String> {
        std::mem::take(&mut self.waiting)
            .iter()
            .map(|asked| {
                let why = crate::thread_brief::render("director/unattended_pause", &[("tool_name", &asked.tool)]);
                respond(asked, allow, &why)
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(id: &str, tool: &str) -> Vec<u8> {
        dart_json(&json!({
            "type": "control_request",
            "request_id": id,
            "request": {
                "subtype": "can_use_tool",
                "tool_name": tool,
                "input": {"command": "ls"},
                "decision_reason": "This command requires approval",
            },
        }))
        .into_bytes()
    }

    fn behaviour(line: &str) -> (String, String) {
        let v: Value = serde_json::from_str(line).unwrap();
        let response = &v["response"];
        (response["request_id"].as_str().unwrap().to_string(), response["response"]["behavior"].as_str().unwrap().to_string())
    }

    #[test]
    fn a_request_waits_until_it_is_answered_and_a_no_is_a_deny() {
        let mut pending = Pending::default();
        assert_eq!(pending.take(&request("r1", "Bash")), None);
        assert_eq!(pending.to_json()[0]["requestId"], "r1");
        assert_eq!(pending.to_json()[0]["input"]["command"], "ls");
        assert!(pending.settle("other", true, false).is_none());
        let settled = pending.settle("r1", false, true).unwrap();
        assert_eq!(behaviour(&settled.lines[0]), ("r1".into(), "deny".into()));
        assert_eq!(settled.remembered, None);
        assert_eq!(pending.to_json(), json!([]));
    }

    #[test]
    fn full_access_turned_on_lets_what_waits_through_and_off_asks_again() {
        let mut pending = Pending::default();
        assert_eq!(pending.take(&request("r1", "Bash")), None);
        let through = pending.set_full_access(true);
        assert_eq!(through.iter().map(|l| behaviour(l)).collect::<Vec<_>>(), [("r1".into(), "allow".into())]);
        assert_eq!(pending.to_json(), json!([]));
        assert!(pending.take(&request("r2", "Bash")).is_some());
        assert!(pending.set_full_access(false).is_empty());
        assert_eq!(pending.take(&request("r3", "Bash")), None);
        assert_eq!(pending.to_json()[0]["requestId"], "r3");
    }

    #[test]
    fn an_allow_for_good_covers_the_tool_and_only_that_tool() {
        let mut pending = Pending::default();
        pending.take(&request("r1", "Bash"));
        pending.take(&request("r2", "Bash"));
        pending.take(&request("r3", "Skill"));
        let settled = pending.settle("r1", true, true).unwrap();
        let answered: Vec<_> = settled.lines.iter().map(|l| behaviour(l)).collect();
        assert_eq!(answered, [("r1".into(), "allow".into()), ("r2".into(), "allow".into())]);
        assert_eq!(settled.remembered.as_deref(), Some("Bash"));
        assert_eq!(pending.to_json()[0]["requestId"], "r3");
        let at_once = pending.take(&request("r4", "Bash")).unwrap();
        assert_eq!(behaviour(&at_once), ("r4".into(), "allow".into()));
        let v: Value = serde_json::from_str(&at_once).unwrap();
        assert_eq!(v["response"]["response"]["updatedInput"]["command"], "ls");
    }

    #[test]
    fn workspace_sign_in_and_read_only_tools_are_never_asked_about() {
        let mut pending = Pending::default();
        for (id, tool) in [
            ("r1", "mcp__commandslate-mcp__ask_operator"),
            ("r2", "mcp__figma__authenticate"),
            ("r3", "mcp__figma__complete_authentication"),
            ("r4", "Read"),
        ] {
            let at_once = pending.take(&request(id, tool)).unwrap();
            assert_eq!(behaviour(&at_once), (id.into(), "allow".into()));
        }
        assert_eq!(pending.take(&request("r5", "mcp__figma__get_file")), None);
        assert_eq!(pending.take(&request("r6", "mcp____authenticate")), None);
        assert_eq!(pending.to_json().as_array().unwrap().len(), 2);
    }

    #[test]
    fn full_access_asks_nothing_and_questions_are_never_approvals() {
        let mut pending = Pending::new(true);
        pending.ask_in = Some(("/ws".into(), "/ws/pane".into()));
        let at_once = pending.take(&request("r1", "Bash")).unwrap();
        assert_eq!(behaviour(&at_once), ("r1".into(), "allow".into()));
        assert!(pending.take(&request("r2", "mcp__figma__get_file")).is_some());
        assert_eq!(pending.take(&request("r3", "AskUserQuestion")), None);
        assert_eq!(pending.take(&request("r4", "ExitPlanMode")), None);
        assert_eq!(pending.to_json(), json!([]), "no approval card");
        let to_ask: Vec<_> = pending.take_to_ask().into_iter().map(|a| a.tool).collect();
        assert_eq!(to_ask, ["AskUserQuestion", "ExitPlanMode"]);
        assert!(pending.take_to_ask().is_empty());
    }

    #[test]
    fn a_question_is_answered_once_and_not_after_a_cancel() {
        let mut pending = Pending::default();
        let denied = pending.take(&request("r0", "AskUserQuestion")).unwrap();
        assert_eq!(behaviour(&denied), ("r0".into(), "deny".into()), "nobody to ask");
        pending.ask_in = Some(("/ws".into(), "/ws/pane".into()));
        pending.take(&request("r1", "AskUserQuestion"));
        pending.take(&request("r2", "AskUserQuestion"));
        let mut asked = pending.take_to_ask();
        assert!(pending.still_asking("r1"));
        let deny = crate::operator_tools::Decision::Deny("answered".into());
        let line = pending.asked(&asked[0], &deny).unwrap();
        assert_eq!(behaviour(&line), ("r1".into(), "deny".into()));
        assert!(pending.asked(&asked[0], &deny).is_none(), "answered once");
        pending.take(br#"{"type":"control_cancel_request","request_id":"r2"}"#);
        assert!(!pending.still_asking("r2"));
        assert!(pending.asked(&asked.remove(1), &crate::operator_tools::Decision::Allow).is_none());
    }

    #[test]
    fn a_cancel_and_a_finished_turn_stop_the_waiting() {
        let mut pending = Pending::default();
        pending.take(&request("r1", "Bash"));
        pending.take(&request("r2", "Bash"));
        pending.take(br#"{"type":"control_cancel_request","request_id":"r1"}"#);
        assert_eq!(pending.to_json().as_array().unwrap().len(), 1);
        pending.take(br#"{"type":"result","subtype":"success"}"#);
        assert_eq!(pending.to_json(), json!([]));
    }

    #[test]
    fn only_a_plain_tool_name_is_kept_and_a_bad_file_allows_nothing() {
        let dir = std::env::temp_dir().join(format!("cs-approvals-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        assert!(stored(&dir).is_empty());
        for tool in ["Bash", "Bash(rm:*)", "Read", "mcp__commandslate-mcp__browse", "Skill"] {
            remember(&dir, tool);
        }
        let kept: Vec<String> = stored(&dir).into_iter().collect();
        assert_eq!(kept, ["Bash", "Skill"]);
        assert_eq!(fs::read_to_string(file(&dir)).unwrap(), "{\n  \"version\": 1,\n  \"tools\": [\n    \"Bash\",\n    \"Skill\"\n  ]\n}");
        fs::write(file(&dir), "{").unwrap();
        assert!(stored(&dir).is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }
}
