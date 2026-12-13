// Grok's two wires into `ChatEvent`s: ACP JSON-RPC lines, through the shared
// decoder in `acp`, and the headless `streaming-json` stream, one sub-agent
// router for both.

use serde_json::Value;

use super::event::{ChatEvent, Object};
use super::{dart_num_string, dart_trim, non_empty, str_of, todo};

pub use super::acp::*;

/// ACP lines and the headless stream, one
/// router for both.
#[derive(Default)]
pub struct LineParser {
    sub_agents: SubAgentRouter,
}

impl LineParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn parse_line(&mut self, line: &str) -> Vec<ChatEvent> {
        if is_json_rpc(line) {
            if let Some(message) = decode_acp_line(line) {
                let router = &mut self.sub_agents;
                return parse_acp_transcript_line(&message, |p| router.map_session_update(p, None));
            }
        }
        parse_streaming_line(line, Some(&mut self.sub_agents))
    }
}

pub fn parse_streaming_line(line: &str, sub_agents: Option<&mut SubAgentRouter>) -> Vec<ChatEvent> {
    let trimmed = dart_trim(line);
    if trimmed.is_empty() {
        return Vec::new();
    }
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) else {
        return Vec::new();
    };
    let Some(router) = sub_agents else {
        return streaming_own(&obj);
    };
    let sid = either(&obj, "sessionId", "session_id");
    if let Some(key) = str_of(sid).and_then(|s| router.child_key(s)) {
        let key = key.to_string();
        return wrap(&key, streaming_own(&obj));
    }
    let said = matches!(str_of(obj.get("type")), Some("text" | "thought" | "tool_call" | "tool_call_update" | "plan" | "plan_update"));
    if let Some(key) = router.foreground_child(&obj).filter(|_| said) {
        return wrap(&key, streaming_own(&obj));
    }
    router.map_own_update(&obj, || streaming_own(&obj))
}

fn streaming_own(obj: &Object) -> Vec<ChatEvent> {
    let num = |k: &str| match obj.get(k) {
        Some(Value::Number(n)) => Some(n.clone()),
        _ => None,
    };
    match str_of(obj.get("type")) {
        Some("text") => non_empty(obj.get("data")).map(|d| ChatEvent::AssistantTextDelta(d.to_string())).into_iter().collect(),
        Some("thought") => non_empty(obj.get("data")).map(|d| ChatEvent::Thinking { text: d.to_string(), is_delta: true }).into_iter().collect(),
        Some("tool_call") => tool_call_events(obj),
        Some("tool_call_update") => tool_call_update_events(obj),
        Some("plan" | "plan_update") => todo::parse_acp_plan(obj).map(ChatEvent::PlanUpdated).into_iter().collect(),
        Some("end") => {
            let mut out = Vec::new();
            if let Some(sid) = non_empty(obj.get("sessionId")) {
                out.push(ChatEvent::SessionStarted { session_id: sid.to_string(), model: None, mcp_servers: None });
            }
            // What Grok prints as the operator's stop ends it.
            if str_of(obj.get("stopReason")) == Some("cancelled") {
                out.push(ChatEvent::TurnAborted { reason: None });
                return out;
            }
            if let Some(notice) = stop_reason_notice(obj.get("stopReason")) {
                out.push(ChatEvent::error(notice));
            }
            let mut usage = Object::new();
            if let Some(Value::Object(u)) = obj.get("usage") {
                usage.extend(u.clone());
            }
            if let Some(cost) = obj.get("total_cost_usd").filter(|v| v.is_number()) {
                usage.insert("total_cost_usd".into(), cost.clone());
            }
            out.push(ChatEvent::TurnComplete { usage: (!usage.is_empty()).then_some(usage) });
            out
        }
        Some("error") => vec![
            ChatEvent::BackendError {
                message: non_empty(obj.get("message")).unwrap_or("Grok error.").to_string(),
                is_fatal: true,
                retryable: false,
                notice: false,
                host_lost: false,
                lost_mid_turn: false,
            },
            ChatEvent::TurnComplete { usage: None },
        ],
        Some("retry_state") => vec![ChatEvent::BackendError {
            message: retry_state_message(obj),
            is_fatal: false,
            retryable: true,
            notice: false,
            host_lost: false,
            lost_mid_turn: false,
        }],
        Some("max_turns_reached") => vec![ChatEvent::error(match num("num_turns") {
            Some(n) => format!("Max turns reached ({}) - Grok stopped this turn early.", dart_num_string(&n)),
            None => "Max turns reached - Grok stopped this turn early.".into(),
        })],
        Some("auto_compact_started") => {
            let mut buf = String::from("Compacting context");
            if let Some(pct) = obj.get("percentage").and_then(Value::as_f64) {
                buf.push_str(&format!(" - {}% of the context window used", pct.round() as i64));
            }
            if let (Some(used), Some(window)) = (num("tokens_used"), num("context_window")) {
                buf.push_str(&format!(" ({} of {} tokens)", dart_num_string(&used), dart_num_string(&window)));
            }
            buf.push('.');
            vec![ChatEvent::error(buf)]
        }
        Some("auto_compact_completed") => {
            vec![ChatEvent::error(match (num("tokens_before"), num("tokens_after")) {
                (Some(b), Some(a)) => format!("Context compacted: {} -> {} tokens.", dart_num_string(&b), dart_num_string(&a)),
                _ => "Context compacted.".into(),
            })]
        }
        Some("auto_compact_failed") => {
            vec![ChatEvent::error(match non_empty(obj.get("message")) {
                Some(m) => format!("Context compaction failed: {m}"),
                None => "Context compaction failed.".into(),
            })]
        }
        Some("auto_compact_cancelled") => vec![ChatEvent::error("Context compaction cancelled.")],
        _ => Vec::new(),
    }
}

fn retry_state_message(obj: &Object) -> String {
    let cause = if obj.get("is_rate_limited") == Some(&Value::Bool(true)) {
        "Rate-limited".to_string()
    } else if let Some(t) = non_empty(obj.get("error_type")) {
        format!("Transient error ({t})")
    } else {
        "Transient error".to_string()
    };
    if str_of(either(obj, "state", "status")) == Some("exhausted") {
        return format!("{cause} - retries exhausted.");
    }
    match obj.get("attempts") {
        Some(Value::Number(n)) => format!("{cause} - retrying (attempt {}).", dart_num_string(n)),
        _ => format!("{cause} - retrying."),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As `grok` 1.0.104 printed a foreground sub-agent: no session on the child's lines.
    #[test]
    fn a_foreground_sub_agents_untagged_lines_are_its_own_and_its_answer_ends_it() {
        let mut parser = LineParser::new();
        let mut all = Vec::new();
        for line in [
            r#"{"type":"tool_call","toolCallId":"call-aa-16","title":"spawn_subagent","kind":"task","status":"pending","toolName":"spawn_subagent","rawInput":{"description":"Read it","prompt":"Read","background":false}}"#,
            r#"{"type":"tool_call_update","toolCallId":"call-aa-16","status":null,"content":[],"rawOutput":null}"#,
            r#"{"type":"tool_call","toolCallId":"call-bb-0","title":"read_file","kind":"read","status":"pending","toolName":"read_file","rawInput":{"target_file":"/r/README.md"}}"#,
            r#"{"type":"text","data":"calc-app"}"#,
            r#"{"type":"tool_call_update","toolCallId":"call-aa-16","status":"completed","content":[{"type":"content","content":{"type":"text","text":"calc-app\n\n<subagent_meta>id=s1</subagent_meta>"}}],"rawOutput":{"type":"SubagentCompleted","output":"calc-app","subagent_id":"s1"}}"#,
            r#"{"type":"text","data":"It said calc-app."}"#,
        ] {
            all.extend(parser.parse_line(line));
        }
        let child = |e: &ChatEvent| matches!(e, ChatEvent::SubAgentEvent { parent_tool_use_id, .. } if parent_tool_use_id == "call-aa-16");
        assert!(matches!(&all[0], ChatEvent::ToolUseStarted { id, .. } if id == "call-aa-16"));
        assert!(matches!(&all[1], ChatEvent::SubAgentEvent { inner, .. } if matches!(**inner, ChatEvent::ToolUseStarted { .. })));
        assert!(matches!(&all[2], ChatEvent::SubAgentEvent { inner, .. } if matches!(**inner, ChatEvent::AssistantTextDelta(_))));
        assert_eq!(all.iter().filter(|e| child(e)).count(), 2);
        assert!(all.iter().any(|e| matches!(e, ChatEvent::ToolResult { id, result, .. } if id == "call-aa-16" && result == "calc-app")));
        assert!(all.iter().any(|e| matches!(e, ChatEvent::SubAgentLifecycle { id, phase: crate::chat::event::SubAgentPhase::Completed, result, .. } if id == "call-aa-16" && result == "calc-app")));
        assert!(matches!(all.last(), Some(ChatEvent::AssistantTextDelta(t)) if t == "It said calc-app."));
    }

    /// As `grok` 1.0.106 printed it: a foreground spawn no longer says `background` at all.
    #[test]
    fn a_spawn_that_does_not_say_background_waits_on_its_child_and_its_answer_ends_it() {
        let mut parser = LineParser::new();
        let mut all = Vec::new();
        for line in [
            r#"{"type":"tool_call","toolCallId":"call-be-1\nfc_42_0","title":"spawn_subagent","kind":"task","status":"pending","toolName":"spawn_subagent","rawInput":{"prompt":"Reply with exactly: SUB","description":"Reply with SUB"}}"#,
            r#"{"type":"tool_call_update","toolCallId":"call-be-1\nfc_42_0","status":null,"content":[],"rawOutput":null,"locations":[]}"#,
            r#"{"type":"thought","data":"Reply with SUB."}"#,
            r#"{"type":"text","data":"SUB"}"#,
            r#"{"type":"tool_call_update","toolCallId":"call-be-1\nfc_42_0","status":"completed","content":[{"type":"content","content":{"type":"text","text":"SUB\n\n<subagent_meta>id=fb6d</subagent_meta>"}}],"rawOutput":{"type":"SubagentCompleted","output":"SUB","subagent_id":"fb6d","subagent_type":"general-purpose"}}"#,
            r#"{"type":"thought","data":"The subagent replied SUB."}"#,
        ] {
            all.extend(parser.parse_line(line));
        }
        let key = "call-be-1\nfc_42_0";
        let child = |e: &ChatEvent| matches!(e, ChatEvent::SubAgentEvent { parent_tool_use_id, .. } if parent_tool_use_id == key);
        // The child's thought and its words are its own, not the parent's.
        assert_eq!(all.iter().filter(|e| child(e)).count(), 2);
        assert!(!all.iter().any(|e| matches!(e, ChatEvent::AssistantTextDelta(t) if t == "SUB")));
        assert!(all
            .iter()
            .any(|e| matches!(e, ChatEvent::SubAgentLifecycle { id, phase: crate::chat::event::SubAgentPhase::Completed, .. } if id == key)));
        // The parent's own thought after the result is the parent's.
        assert!(matches!(all.last(), Some(e) if !child(e)));
    }

    #[test]
    fn a_turn_grok_ends_as_cancelled_is_a_stopped_one() {
        let events = LineParser::new().parse_line(r#"{"type":"end","stopReason":"cancelled","sessionId":"s-1","requestId":""}"#);
        assert!(matches!(events.last(), Some(ChatEvent::TurnAborted { .. })));
    }
}
