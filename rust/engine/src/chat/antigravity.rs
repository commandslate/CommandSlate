// Antigravity's wire into `ChatEvent`s: `agy acp` speaks ACP JSON-RPC, so
// its updates, tool calls, plans, diffs and sub-agents go through the decoder
// Grok's ACP lines use (`acp`). Three things are its own. Its tools carry
// their own names and capitalised arguments (`run_command` with a
// `CommandLine`, `update_steps`, `mcp_<server>_<tool>`), so each is turned
// into the spelling the chat reads a step from before it is decoded. The
// context's size comes as a `usage_update`, kept for the turn's figures. And
// an error answer: ACP ends a refused `session/new` or `session/prompt` with
// one ("Authentication required" while nobody is signed in), and the engine
// writes one into the transcript for a turn that never reached the CLI.

use std::collections::HashSet;

use serde_json::{json, Value};

use super::acp::{decode_acp_line, is_json_rpc, parse_acp_transcript_line, AcpMessage, SubAgentRouter};
use super::event::{ChatEvent, Object};
use super::{looks_like_auth_required, non_empty, str_of, usage_limit};
use crate::protocol::dart_json;

/// What signs the operator in: Google's interactive sign-in, then exit.
pub const LOGIN_COMMAND: &str = "agy acp --login";

#[derive(Default)]
pub struct LineParser {
    /// An agent the operator added (acpa1): plain ACP, with none of `agy`'s own names.
    added: bool,
    /// The tool calls an added agent has opened.
    opened: HashSet<String>,
    sub_agents: SubAgentRouter,
    /// The newest `usage_update`: tokens in the context, and its size.
    context: Option<(Value, Value)>,
}

impl LineParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn added() -> Self {
        Self { added: true, ..Self::default() }
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<ChatEvent> {
        if !is_json_rpc(line) {
            return Vec::new();
        }
        let Some(mut message) = decode_acp_line(line) else {
            return Vec::new();
        };
        if let Some(events) = error_events(&message, self.added) {
            return events;
        }
        if let Some(update) = message.params.as_mut().and_then(|p| p.get_mut("update")).and_then(Value::as_object_mut) {
            match str_of(update.get("sessionUpdate")) {
                Some("usage_update") => {
                    let figure = |key: &str| update.get(key).filter(|v| v.is_number()).cloned();
                    self.context = figure("used").zip(figure("size")).or(self.context.take());
                }
                Some("tool_call" | "tool_call_update") if !self.added => neutral_tool(update),
                Some(kind @ ("tool_call" | "tool_call_update")) => {
                    let first = non_empty(update.get("toolCallId")).is_some_and(|id| self.opened.insert(id.to_string()));
                    // A call refused before it ran may come as its failure alone.
                    if first && kind == "tool_call_update" && non_empty(update.get("title")).is_some() {
                        update.insert("sessionUpdate".into(), json!("tool_call"));
                    }
                    if let Some(name) = added_tool_name(update) {
                        update.insert("name".into(), json!(name));
                    }
                }
                _ => {}
            }
        }
        let router = &mut self.sub_agents;
        let mut events = parse_acp_transcript_line(&message, |p| router.map_session_update(p, None));
        // `agy` puts the prompt's figures in the answer's `usage`, not `_meta`.
        let usage = message.result.as_ref().and_then(|r| r.get("usage")).and_then(Value::as_object);
        for event in &mut events {
            let ChatEvent::TurnComplete { usage: reported } = event else { continue };
            if reported.is_none() {
                *reported = usage.cloned();
            }
            if let Some((used, size)) = &self.context {
                let figures = reported.get_or_insert_with(Default::default);
                figures.insert("context_tokens".into(), used.clone());
                figures.insert("context_window".into(), size.clone());
            }
        }
        events
    }
}

/// `agy`'s name for an MCP tool, `mcp_<server>_<tool>`, as every other
/// harness spells it: `mcp__<server>__<tool>`. CommandSlateMCP's own name
/// is matched whole; another server's is taken up to its first underscore.
fn mcp_name(name: &str) -> Option<String> {
    let rest = name.strip_prefix("mcp_").filter(|rest| !rest.starts_with('_'))?;
    let ours = crate::chat_mcp::SERVER_NAME;
    let (server, tool) = match rest.strip_prefix(ours).and_then(|tool| tool.strip_prefix('_')) {
        Some(tool) => (ours, tool),
        None => rest.split_once('_')?,
    };
    (!server.is_empty() && !tool.is_empty()).then(|| format!("mcp__{server}__{tool}"))
}

/// The name an added agent's call goes by where its title is words for a
/// person, so the step reads as that tool and CommandSlate's own ones keep
/// their cards: Goose says it in `_meta`, Gemini CLI leads an MCP call's id
/// with it.
fn added_tool_name(update: &Object) -> Option<String> {
    let ours = crate::chat_mcp::SERVER_NAME;
    let goose = update.get("_meta").and_then(|m| m.pointer("/goose/toolCall/toolName")).and_then(Value::as_str);
    if let Some(name) = goose.filter(|name| !name.is_empty()) {
        return Some(if name.contains("__") { format!("mcp__{name}") } else { name.to_string() });
    }
    let (name, _) = str_of(update.get("toolCallId"))?.split_once("__")?;
    mcp_name(name).filter(|_| name.starts_with(&format!("mcp_{ours}_")))
}

/// A value `agy` may hand over as JSON text of itself: `"\"push_branches\""`
/// or `"{}"` read as the string or object inside.
fn unquoted(value: Option<&Value>) -> Option<Value> {
    match value? {
        Value::String(text) => Some(match serde_json::from_str::<Value>(text.trim()) {
            Ok(inner @ (Value::String(_) | Value::Object(_))) => inner,
            _ => Value::String(text.clone()),
        }),
        other => Some(other.clone()),
    }
}

/// `agy`'s deferred `call_mcp_tool` (`ServerName`, `ToolName`, `Arguments`)
/// as the MCP tool it calls, so the step reads as that tool, the way Grok's
/// `use_tool` does.
fn called_mcp_tool(args: &Object) -> Option<(String, Object)> {
    let text = |key: &str| match unquoted(args.get(key)) {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        _ => None,
    };
    let (server, tool) = (text("ServerName")?, text("ToolName")?);
    let inner = match unquoted(args.get("Arguments")) {
        Some(Value::Object(inner)) => inner,
        _ => Object::new(),
    };
    Some((format!("mcp__{server}__{tool}"), inner))
}

fn rename(args: &mut Object, pairs: &[(&str, &str)]) {
    for (from, to) in pairs {
        if let Some(value) = args.remove(*from) {
            args.entry(*to).or_insert(value);
        }
    }
}

/// A `tool_call` or its update with `agy`'s own tool names and argument
/// spellings (`Path`, `CommandLine`, `Target`) turned into the ones a step's
/// verb, detail, diff and plan are read from, whichever harness ran it.
fn neutral_tool(update: &mut Object) {
    let Some(name) = non_empty(update.get("name")).map(str::to_string) else {
        return;
    };
    let mut args = match update.get("rawInput").or(update.get("args")) {
        Some(Value::Object(args)) => args.clone(),
        _ => Object::new(),
    };
    let mut named = name.clone();
    match name.as_str() {
        "read_file" => rename(&mut args, &[("Path", "path")]),
        "write_file" => rename(&mut args, &[("Path", "path"), ("Content", "content")]),
        "edit_file" => {
            rename(&mut args, &[("Path", "path"), ("Target", "old_string"), ("Replacement", "new_string")]);
            // Several replacements in one call: each side's lines, in order.
            let edits: Vec<&Object> = args.get("Edits").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_object).collect();
            if !edits.is_empty() && !args.contains_key("old_string") && !args.contains_key("new_string") {
                let side = |key: &str| edits.iter().filter_map(|e| str_of(e.get(key))).collect::<Vec<_>>().join("\n");
                let (old, new) = (side("Target"), side("Replacement"));
                args.insert("old_string".into(), json!(old));
                args.insert("new_string".into(), json!(new));
            }
        }
        "run_command" => {
            rename(&mut args, &[("CommandLine", "command"), ("toolSummary", "description")]);
            command_result(update);
        }
        "search_web" => named = "web_search".into(),
        "update_steps" => {
            named = "todo_write".into();
            let todos: Vec<Value> = args
                .remove("steps")
                .as_ref()
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_object)
                .map(|step| json!({"content": step.get("title"), "status": step.get("status")}))
                .collect();
            args.insert("todos".into(), Value::Array(todos));
        }
        "call_mcp_tool" => {
            if let Some((tool, inner)) = called_mcp_tool(&args) {
                named = tool;
                args = inner;
            }
        }
        "invoke_subagent" => {
            named = "Agent".into();
            rename(&mut args, &[("Role", "description"), ("Prompt", "prompt"), ("TypeName", "subagent_type")]);
        }
        other => {
            if let Some(mcp) = mcp_name(other) {
                named = mcp;
            }
        }
    }
    update.insert("name".into(), json!(named));
    update.insert("rawInput".into(), Value::Object(args));
}

/// A finished `run_command`'s output without the sentence `agy` puts ahead
/// of it, and failed when the command exited with anything but zero, which
/// `agy` reports as completed.
fn command_result(update: &mut Object) {
    let Some(raw) = update.get("rawOutput").and_then(Value::as_object) else {
        return;
    };
    let code = raw.get("exit_code").and_then(Value::as_i64);
    let Some(said) = str_of(raw.get("output")).map(|text| text.replace("\r\n", "\n")) else {
        return;
    };
    let output = said.split_once("Command output:\n").map_or(said.as_str(), |(_, output)| output);
    let text = match code {
        Some(code) if code != 0 => format!("Exit code {code}\n{output}"),
        _ => output.to_string(),
    };
    if code.is_some_and(|code| code != 0) && update.get("status") == Some(&json!("completed")) {
        update.insert("status".into(), json!("failed"));
    }
    update.insert("content".into(), json!([{"type": "content", "content": {"type": "text", "text": text.trim_end()}}]));
}

/// The words of an error answer, its `data` detail after them when it has one.
pub fn error_message(message: &AcpMessage) -> Option<String> {
    let error = message.error.as_ref().filter(|_| message.is_response())?;
    let mut words = inner_words(non_empty(error.get("message")).unwrap_or("The agent answered with an error."));
    let detail = match error.get("data") {
        Some(Value::String(s)) => Some(s.trim().to_string()),
        Some(Value::Object(m)) => non_empty(m.get("message").or(m.get("details"))).map(|s| s.trim().to_string()),
        _ => None,
    };
    if let Some(detail) = detail.filter(|d| !d.is_empty() && !words.contains(d.as_str())) {
        words = format!("{words}: {detail}");
    }
    Some(words)
}

/// [said] itself, or the message inside when it is the JSON text of an API's
/// error, which may hold another in turn.
fn inner_words(said: &str) -> String {
    let mut words = said.trim().to_string();
    for _ in 0..4 {
        let Ok(body) = serde_json::from_str::<Value>(&words) else { break };
        let body = body.get(0).unwrap_or(&body);
        let Some(inner) = non_empty(body.pointer("/error/message").or(body.get("message"))) else { break };
        words = inner.trim().to_string();
    }
    words
}

/// Whether an error answer is a sign-in the agent needs: by its words, or by
/// ACP's own code for it where the agent was [added] and words it its own way.
pub fn wants_sign_in(message: &AcpMessage, added: bool) -> bool {
    const AUTH_REQUIRED: i64 = -32000;
    let code = message.error.as_ref().and_then(|e| e.get("code")).and_then(Value::as_i64);
    (added && code == Some(AUTH_REQUIRED)) || error_message(message).is_some_and(|words| looks_like_auth_required(&words))
}

/// An error answer as the turn's end: a sign-in it needs, a usage limit, or
/// a fatal error.
fn error_events(message: &AcpMessage, added: bool) -> Option<Vec<ChatEvent>> {
    let words = error_message(message)?;
    let first = if wants_sign_in(message, added) {
        ChatEvent::AuthRequiredError { message: words, login_command: (!added).then(|| LOGIN_COMMAND.into()) }
    } else if let Some(limit) = usage_limit::from_text(&words) {
        ChatEvent::UsageLimitNotice(limit)
    } else {
        ChatEvent::BackendError { message: words, is_fatal: true, retryable: false, notice: false, host_lost: false, lost_mid_turn: false }
    };
    Some(vec![first, ChatEvent::TurnComplete { usage: None }])
}

/// The line the engine writes for a turn that failed before the CLI could
/// answer: an error answer to no request, which ends the turn.
pub fn failed_turn(why: &str) -> String {
    dart_json(&json!({"jsonrpc": "2.0", "id": null, "error": {"code": -32603, "message": why}}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(lines: &[&str]) -> Vec<ChatEvent> {
        let mut parser = LineParser::new();
        lines.iter().flat_map(|l| parser.parse_line(l)).collect()
    }

    #[test]
    fn a_turn_streams_text_and_closes_on_its_stop_reason() {
        let events = parse(&[
            r#"{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}"#,
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_thought_chunk","content":{"type":"text","text":"hm"}}}}"#,
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Hello"}}}}"#,
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"tool_call","toolCallId":"c1","title":"Read file","kind":"read","status":"completed","rawInput":{"path":"a.txt"},"content":[{"type":"content","content":{"type":"text","text":"body"}}]}}}"#,
            r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","_meta":{"usage":{"inputTokens":5}}}}"#,
            "not json",
        ]);
        assert!(matches!(&events[0], ChatEvent::Thinking { text, is_delta: true } if text == "hm"));
        assert!(matches!(&events[1], ChatEvent::AssistantTextDelta(t) if t == "Hello"));
        assert!(matches!(&events[2], ChatEvent::ToolUseStarted { id, .. } if id == "c1"));
        assert!(matches!(&events[3], ChatEvent::ToolResult { result, is_error: false, .. } if result == "body"));
        assert!(matches!(&events[4], ChatEvent::TurnComplete { usage: Some(u) } if u["inputTokens"] == 5));
        assert_eq!(events.len(), 5);
    }

    /// A recorded turn's answers (`>>` lines are what was sent).
    fn fixture() -> Vec<&'static str> {
        include_str!("../../tests/fixtures/antigravity_acp_turn.ndjson").lines().filter(|l| !l.starts_with(">>")).collect()
    }

    #[test]
    fn a_recorded_turn_runs_its_tool_answers_and_counts_its_tokens() {
        let events = parse(&fixture());
        let tool = events.iter().position(|e| matches!(e, ChatEvent::ToolUseStarted { name, .. } if name == "run_command"));
        let result = events.iter().position(|e| matches!(e, ChatEvent::ToolResult { is_error: false, .. }));
        let text = events.iter().position(|e| matches!(e, ChatEvent::AssistantTextDelta(t) if t == "done"));
        assert!(tool < result && result < text && tool.is_some(), "{events:?}");
        assert!(matches!(
            events.last(),
            Some(ChatEvent::TurnComplete { usage: Some(u) }) if u["totalTokens"] == 18683 && u["inputTokens"] == 11429
        ));
    }

    fn tool(body: &str) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":"s","update":{{"sessionUpdate":"tool_call","toolCallId":"c1",{body}}}}}}}"#
        )
    }

    /// The one tool a line starts, by its name and arguments.
    fn started(body: &str) -> (String, Object) {
        parse(&[&tool(body)])
            .into_iter()
            .find_map(|e| match e {
                ChatEvent::ToolUseStarted { name, args, .. } => Some((name, args)),
                _ => None,
            })
            .expect("a tool")
    }

    #[test]
    fn its_tools_take_the_names_and_arguments_a_step_is_read_from() {
        let (name, input) = started(
            r#""name":"edit_file","rawInput":{"Path":"/r/a.py","Edits":[{"Target":"a","Replacement":"b"},{"Target":"c","Replacement":"d"}]}"#,
        );
        assert_eq!(
            (name.as_str(), &input["path"], &input["old_string"], &input["new_string"]),
            ("edit_file", &json!("/r/a.py"), &json!("a\nc"), &json!("b\nd"))
        );

        let (name, input) = started(r#""name":"run_command","rawInput":{"CommandLine":"ls","toolSummary":"List"}"#);
        assert_eq!((name.as_str(), &input["command"], &input["description"]), ("run_command", &json!("ls"), &json!("List")));

        let (name, input) = started(r#""name":"update_steps","rawInput":{"steps":[{"status":"in_progress","title":"Read it"}]}"#);
        assert_eq!((name.as_str(), &input["todos"]), ("todo_write", &json!([{"content": "Read it", "status": "in_progress"}])));

        let (name, input) = started(r#""name":"invoke_subagent","rawInput":{"Prompt":"Read it","Role":"Reader","TypeName":"research"}"#);
        assert_eq!((name.as_str(), &input["description"], &input["subagent_type"]), ("Agent", &json!("Reader"), &json!("research")));

        assert_eq!(started(r#""name":"mcp_commandslate-mcp_show_in_chat","rawInput":{}"#).0, "mcp__commandslate-mcp__show_in_chat");
        assert_eq!(started(r#""name":"mcp_github_list_issues","rawInput":{}"#).0, "mcp__github__list_issues");
        assert_eq!(started(r#""name":"search_web","rawInput":{"query":"acp"}"#).0, "web_search");
    }

    #[test]
    fn a_deferred_mcp_call_reads_as_the_tool_it_calls() {
        // As agy writes it: each value the JSON text of itself.
        let (name, input) = started(
            r#""name":"call_mcp_tool","rawInput":{"ServerName":"\"commandslate-mcp\"","ToolName":"\"push_branches\"","Arguments":"{\"repo\":\"a\"}"}"#,
        );
        assert_eq!((name.as_str(), &input["repo"]), ("mcp__commandslate-mcp__push_branches", &json!("a")));
        let (name, input) =
            started(r#""name":"call_mcp_tool","rawInput":{"ServerName":"commandslate-mcp","ToolName":"pull_requests","Arguments":{}}"#);
        assert_eq!((name.as_str(), input.len()), ("mcp__commandslate-mcp__pull_requests", 0));
        assert_eq!(started(r#""name":"call_mcp_tool","rawInput":{"ToolName":"x"}"#).0, "call_mcp_tool");
    }

    #[test]
    fn a_command_that_exits_non_zero_fails_with_its_output_alone() {
        let events = parse(&[&tool(
            r#""name":"run_command","status":"completed","rawInput":{"CommandLine":"false"},"rawOutput":{"exit_code":3,"output":"Command exited with code 3.\n\nCommand output:\noops\r\n"}"#,
        )]);
        assert!(
            events.iter().any(|e| matches!(e, ChatEvent::ToolResult { result, is_error: true, .. } if result == "Exit code 3\noops")),
            "{events:?}"
        );
    }

    #[test]
    fn the_turns_figures_carry_the_context_it_last_reported() {
        let events = parse(&[
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s","update":{"sessionUpdate":"usage_update","used":30619,"size":1048576}}}"#,
            r#"{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":5}}}"#,
        ]);
        assert!(matches!(
            events.last(),
            Some(ChatEvent::TurnComplete { usage: Some(u) })
                if u["inputTokens"] == 5 && u["context_tokens"] == 30619 && u["context_window"] == 1048576
        ));
    }

    #[test]
    fn a_refused_session_asks_for_a_sign_in_and_ends_the_turn() {
        let events = parse(&[r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Authentication required"}}"#]);
        assert!(matches!(
            &events[0],
            ChatEvent::AuthRequiredError { login_command: Some(c), .. } if c == LOGIN_COMMAND
        ));
        assert!(matches!(&events[1], ChatEvent::TurnComplete { usage: None }));
    }

    #[test]
    fn an_added_agents_calls_and_refusals_read_as_what_they_are() {
        let mut parser = LineParser::added();
        let update = |body: Value| json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s", "update": body}}).to_string();
        let name = |events: &[ChatEvent]| match &events[0] {
            ChatEvent::ToolUseStarted { name, .. } => name.clone(),
            other => panic!("{other:?}"),
        };
        // Goose 1.64 and Gemini CLI 0.74 title a call for a person and name the tool elsewhere.
        let goose = json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "commandslate-mcp: show in chat · /x",
            "_meta": {"goose": {"toolCall": {"toolName": "commandslate-mcp__show_in_chat"}}}});
        assert_eq!(name(&parser.parse_line(&update(goose))), "mcp__commandslate-mcp__show_in_chat");
        let gemini = json!({"sessionUpdate": "tool_call", "title": "show_in_chat(path: /x)", "kind": "other",
            "toolCallId": "mcp_commandslate-mcp_show_in_chat__mcp_commandslate-mcp_show_in_chat_1_0"});
        assert_eq!(name(&parser.parse_line(&update(gemini))), "mcp__commandslate-mcp__show_in_chat");
        // A write outside its workspace comes as the failure alone.
        let refused = parser.parse_line(&update(
            json!({"sessionUpdate": "tool_call_update", "toolCallId": "c2", "title": "write_file", "kind": "edit", "status": "failed"}),
        ));
        assert!(matches!(&refused[1], ChatEvent::ToolResult { is_error: true, .. }), "{refused:?}");

        // Its own words for a sign-in, under ACP's code; an API's error as JSON text.
        let signed_out =
            parser.parse_line(r#"{"jsonrpc":"2.0","id":2,"error":{"code":-32000,"message":"Gemini API key is missing or not configured."}}"#);
        assert!(matches!(&signed_out[0], ChatEvent::AuthRequiredError { login_command: None, .. }));
        let inner = json!({"error": {"code": 400, "message": "API key not valid."}}).to_string();
        let line =
            json!({"jsonrpc": "2.0", "id": 3, "error": {"code": 400, "message": json!({"error": {"message": inner}}).to_string()}}).to_string();
        assert!(matches!(&parser.parse_line(&line)[0], ChatEvent::BackendError { message, .. } if message == "API key not valid."));
    }

    #[test]
    fn the_engines_failure_line_is_a_fatal_error() {
        let events = parse(&[&failed_turn("agy is not installed")]);
        assert!(matches!(&events[0], ChatEvent::BackendError { message, is_fatal: true, .. } if message == "agy is not installed"));
        assert!(matches!(&events[1], ChatEvent::TurnComplete { .. }));
    }
}
