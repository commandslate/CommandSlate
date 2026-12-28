// A thread's director chat as the phone sees it: CLI lines and transcript turns
// classified into the link's messages, filtered and fitted to the server's
// caps, and the checks the relay holds chat frames to.
//
// Never crosses: a worker's diff, a sub-agent's output, a tool's name or raw
// arguments, an absolute path in prose.

use std::borrow::Cow;
use std::sync::OnceLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::chat::cli_error::tidy_cli_error_title;
use crate::chat::event::{TodoStatus, UsageLimitInfo, UsageLimitStatus};
use crate::chat::usage_limit::reset_label;
use crate::chat::{collapse_js_ws, dart_num_string, dart_trim, todo, utf16_prefix, ChatEvent, ChatLineParser};
use crate::link_snapshot::{absolute_path_pattern, looks_like_absolute_path, JS_WS_CLASS};

/// User, relay and assistant text; also a `chat.send`'s text.
pub const TEXT_MAX_CHARS: usize = 4000;
/// The agent's reasoning: rougher and likelier to name something in passing,
/// so it is cut harder than an answer.
pub const THINKING_MAX_CHARS: usize = 2000;
pub const TOOL_MAX_CHARS: usize = 80;
pub const TOOL_DETAIL_MAX_CHARS: usize = 160;
pub const DIFF_MAX_CHARS: usize = 4000;
pub const DIFF_MAX_LINES: usize = 60;
pub const DIFF_LINE_MAX_CHARS: usize = 240;
/// A tool step's result, sent as its tail (a command's verdict comes last).
pub const RESULT_MAX_CHARS: usize = 2000;
/// Lines of output in one result, plus one that may say how many more.
pub const RESULT_MAX_LINES: usize = 41;
pub const RESULT_LINE_MAX_CHARS: usize = 240;
/// A backstop on tracked tool calls; an entry goes when its result lands.
const MAX_TRACKED_STEPS: usize = 512;
pub const NOTICE_MAX_CHARS: usize = 300;
pub const ID_MAX_CHARS: usize = 80;

/// Prefix of a phone's message typed into the director, read back as the
/// operator's own `user` message.
pub const PHONE_MESSAGE_PREFIX: &str = "[Message from the operator by phone]";

/// Why a thread has no chat the phone can show.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unavailable {
    ProviderUnsupported,
    NotFound,
    Unavailable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    User,
    Relay,
    Assistant,
    Thinking,
    Tool,
    Error,
    Compaction,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::User => "user",
            Kind::Relay => "relay",
            Kind::Assistant => "assistant",
            Kind::Thinking => "thinking",
            Kind::Tool => "tool",
            Kind::Error => "error",
            Kind::Compaction => "compaction",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Message {
    pub id: String,
    pub seq: i64,
    pub kind: Kind,
    pub text: String,
    /// Epoch ms.
    pub at: i64,
    /// A tool step's detail, or empty; absolute paths never.
    pub detail: String,
    /// An edit step's changed lines, capped and path-scrubbed, or empty.
    pub diff: String,
    /// The step's output, set only on a history replay.
    pub result: String,
    pub result_is_error: bool,
}

impl Message {
    pub fn to_json(&self) -> Value {
        self.to_json_with(true, true)
    }

    /// [Message::to_json], its diff and its output in only when asked for:
    /// a slim read leaves them where they are rather than copy and drop them.
    pub fn to_json_with(&self, diff: bool, result: bool) -> Value {
        let mut m = Map::new();
        m.insert("id".into(), json!(self.id));
        m.insert("seq".into(), json!(self.seq));
        m.insert("kind".into(), json!(self.kind.name()));
        m.insert("text".into(), json!(self.text));
        m.insert("at".into(), json!(self.at));
        if !self.detail.is_empty() {
            m.insert("detail".into(), json!(self.detail));
        }
        if diff && !self.diff.is_empty() {
            m.insert("diff".into(), json!(self.diff));
        }
        if !self.result.is_empty() {
            if result {
                m.insert("result".into(), json!(self.result));
            }
            if self.result_is_error {
                m.insert("resultIsError".into(), json!(true));
            }
        }
        Value::Object(m)
    }
}

/// One thing the chat is built from, in the order it happened. Its id is
/// stable across resubscribes, whichever source it is read from.
#[derive(Clone, Debug)]
pub enum Item {
    Turn {
        id: String,
        at: i64,
        text: String,
        is_relay: bool,
    },
    Line {
        id: String,
        at: i64,
        line: String,
    },
    /// Words put into the conversation that open no turn: what the operator
    /// brought in from a side chat or a fork, and a fork's starting mark.
    Note {
        id: String,
        at: i64,
        text: String,
    },
}

/// What one item made: the messages and the tool hooks, in order.
#[derive(Clone, Debug, PartialEq)]
pub enum Projected {
    Message(Message),
    /// A tool step crossed as [message_id].
    ToolCall {
        message_id: String,
        tool_id: String,
        name: String,
        args: Map<String, Value>,
        at: i64,
    },
    /// A crossed step's arguments that came only after it started (an ACP
    /// harness may send them with its terminal update), ahead of its result.
    ToolArgs {
        message_id: String,
        args: Map<String, Value>,
    },
    /// A raw, unscrubbed tool result, for the desktop's own use.
    ToolResult {
        tool_id: String,
        result: String,
    },
    /// A result for a step that crossed, already fitted; this may leave.
    ToolOutput {
        message_id: String,
        result: String,
        is_error: bool,
    },
}

/// One of a thread's checkouts: its folder on disk and the repo's folder
/// name, what the phone calls it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Root {
    pub dir: String,
    pub name: String,
}

fn u16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

pub fn line_id(sid: &str, seq: i64) -> String {
    fit_id(&format!("l:{sid}:{seq}"))
}

/// The session a [line_id] is of: the process that wrote the line.
pub fn line_session(id: &str) -> Option<&str> {
    id.strip_prefix("l:")?.rsplit_once(':').map(|(sid, _)| sid)
}

/// The id of a transcript record with no cursor, from its time and content.
pub fn record_id(prefix: &str, at: i64, content: &str) -> String {
    fit_id(&format!("{prefix}:{at}:{}", fnv(content)))
}

fn fit_id(id: &str) -> String {
    if u16_len(id) <= ID_MAX_CHARS - 4 {
        id.to_string()
    } else {
        format!("h:{}", fnv(id))
    }
}

fn fnv(s: &str) -> String {
    let mut h: u32 = 0x811c_9dc5;
    for unit in s.encode_utf16() {
        h ^= u32::from(unit);
        h = h.wrapping_mul(0x0100_0193);
    }
    format!("{h:08x}")
}

/// Folds items into messages, one thread at a time.
pub struct Projector {
    parse: ChatLineParser,
    next_seq: i64,
    working: bool,
    wrap_up_said: bool,
    /// The reset of the window a turn already wrapped up in: a later turn in
    /// the same window is out, not wrapping up.
    wrapped_up_window: Option<i64>,
    has_wrapped_up: bool,
    streaming: String,
    streaming_id: String,
    streaming_at: i64,
    /// Off unless the relay carries `thinking`: an unknown kind fails the
    /// whole frame on the server, not just the message.
    pub send_thinking: bool,
    thinking: String,
    thinking_id: String,
    thinking_at: i64,
    /// Messages dropped because they could not be made safe to send.
    pub dropped: usize,
    /// The thread's checkouts: a path inside one crosses rebased onto it.
    pub roots: Vec<Root>,
    step_messages: indexmap::IndexMap<String, String>,
    /// When set, the events the phone's messages leave out (turn usage,
    /// token counts, compaction, why a turn ended, sub-agents) are kept here
    /// with their event ids for a client on this machine, which drains them
    /// after each item.
    pub tapped: Option<Vec<(ChatEvent, String)>>,
    /// When set, a user, relay or assistant message keeps its text as it
    /// came, neither cut nor scrubbed: for a client on this machine, or a
    /// caller that fits it with [fit_text] once it has read what it needs.
    pub keep_text: bool,
}

/// A copy that cannot read lines: its parser's state stays with the
/// original, so the copy takes only events already parsed ([Projector::feed])
/// and [Projector::flush]. A sub-agent's feed is such a projector, which lets
/// a read settle a snapshot of the agents without touching the ones kept.
impl Clone for Projector {
    fn clone(&self) -> Self {
        Projector {
            parse: Box::new(|_| Vec::new()),
            next_seq: self.next_seq,
            working: self.working,
            wrap_up_said: self.wrap_up_said,
            wrapped_up_window: self.wrapped_up_window,
            has_wrapped_up: self.has_wrapped_up,
            streaming: self.streaming.clone(),
            streaming_id: self.streaming_id.clone(),
            streaming_at: self.streaming_at,
            send_thinking: self.send_thinking,
            thinking: self.thinking.clone(),
            thinking_id: self.thinking_id.clone(),
            thinking_at: self.thinking_at,
            dropped: self.dropped,
            roots: self.roots.clone(),
            step_messages: self.step_messages.clone(),
            tapped: self.tapped.clone(),
            keep_text: self.keep_text,
        }
    }
}

impl Projector {
    /// The parser the next lines are read with: a conversation carried from
    /// another harness holds that harness's lines before its own.
    pub fn reads_with(&mut self, parse: ChatLineParser) {
        self.parse = parse;
    }

    /// What [Projector::flush] would give now, leaving the streamed text
    /// where it is: a read of a chat still streaming shows its tail without
    /// ending it.
    pub fn peek_flush(&self) -> Vec<Projected> {
        let mut copy = Projector {
            parse: Box::new(|_| Vec::new()),
            next_seq: self.next_seq,
            working: self.working,
            wrap_up_said: self.wrap_up_said,
            wrapped_up_window: self.wrapped_up_window,
            has_wrapped_up: self.has_wrapped_up,
            streaming: self.streaming.clone(),
            streaming_id: self.streaming_id.clone(),
            streaming_at: self.streaming_at,
            send_thinking: self.send_thinking,
            thinking: self.thinking.clone(),
            thinking_id: self.thinking_id.clone(),
            thinking_at: self.thinking_at,
            dropped: 0,
            roots: self.roots.clone(),
            step_messages: indexmap::IndexMap::new(),
            tapped: None,
            keep_text: self.keep_text,
        };
        copy.flush()
    }

    pub fn new(parse: ChatLineParser, first_seq: i64) -> Self {
        Projector {
            parse,
            next_seq: first_seq,
            working: false,
            wrap_up_said: false,
            wrapped_up_window: None,
            has_wrapped_up: false,
            streaming: String::new(),
            streaming_id: String::new(),
            streaming_at: 0,
            send_thinking: false,
            thinking: String::new(),
            thinking_id: String::new(),
            thinking_at: 0,
            dropped: 0,
            roots: Vec::new(),
            step_messages: indexmap::IndexMap::new(),
            tapped: None,
            keep_text: false,
        }
    }

    /// Whether the last thing seen opened a turn that has not ended.
    pub fn working(&self) -> bool {
        self.working
    }

    pub fn add(&mut self, item: &Item) -> Vec<Projected> {
        let mut out = Vec::new();
        match item {
            Item::Turn { id, at, text, is_relay } => {
                self.flush_streaming(&mut out);
                self.working = true;
                if !is_relay && is_compact_command(text) {
                    self.emit(&mut out, id, Kind::Compaction, "Conversation compacted.", *at, "", "");
                } else if *is_relay && text.starts_with(PHONE_MESSAGE_PREFIX) {
                    let rest = dart_trim(&text[PHONE_MESSAGE_PREFIX.len()..]);
                    self.emit(&mut out, id, Kind::User, rest, *at, "", "");
                } else {
                    let kind = if *is_relay { Kind::Relay } else { Kind::User };
                    self.emit(&mut out, id, kind, text, *at, "", "");
                }
            }
            Item::Note { id, at, text } => {
                // Whatever the agent was saying ends above it; a turn that runs goes on.
                self.flush_streaming(&mut out);
                self.emit(&mut out, id, Kind::Relay, text, *at, "", "");
            }
            Item::Line { id, at, line } => {
                let events = if dart_trim(line).is_empty() { Vec::new() } else { (self.parse)(line) };
                for (k, event) in events.iter().enumerate() {
                    self.event(&mut out, event, &format!("{id}:{k}"), *at);
                }
            }
        }
        out
    }

    /// One event already parsed, as a line's event [id] at [at]: a
    /// sub-agent's own chat is projected from the events its parent carried.
    pub fn feed(&mut self, event: &ChatEvent, id: &str, at: i64) -> Vec<Projected> {
        let mut out = Vec::new();
        self.event(&mut out, event, id, at);
        out
    }

    /// A turn the engine closed with no word from the CLI (a `turn_end`
    /// record, written when the operator stopped it): no longer working.
    pub fn end_turn(&mut self) -> Vec<Projected> {
        let mut out = Vec::new();
        self.flush_streaming(&mut out);
        self.working = false;
        out
    }

    /// Streamed text that never got its finished message, as one message.
    pub fn flush(&mut self) -> Vec<Projected> {
        let mut out = Vec::new();
        self.flush_streaming(&mut out);
        out
    }

    fn event(&mut self, out: &mut Vec<Projected>, event: &ChatEvent, id: &str, at: i64) {
        if let Some(tapped) = &mut self.tapped {
            if matches!(
                event,
                ChatEvent::TurnComplete { .. }
                    | ChatEvent::TurnAborted { .. }
                    | ChatEvent::OutputTokenCount { .. }
                    | ChatEvent::ContextCompaction { .. }
                    | ChatEvent::BackendError { .. }
                    | ChatEvent::AuthRequiredError { .. }
                    | ChatEvent::UsageLimitNotice(_)
                    | ChatEvent::ToolUseStarted { .. }
                    | ChatEvent::ToolResult { .. }
                    | ChatEvent::SubAgentEvent { .. }
                    | ChatEvent::SubAgentLifecycle { .. }
                    | ChatEvent::WorkflowRunUpdate(_)
                    | ChatEvent::ShellTaskStarted { .. }
                    | ChatEvent::ShellTaskEnded { .. }
                    | ChatEvent::PlanUpdated(_)
                    | ChatEvent::ToolProgress { .. }
                    | ChatEvent::SessionStarted { .. }
                    | ChatEvent::McpServersReported(_)
            ) {
                tapped.push((event.clone(), id.to_string()));
            }
        }
        match event {
            ChatEvent::AssistantTextDelta(text) => {
                self.working = true;
                if self.streaming.is_empty() {
                    self.streaming_id = id.to_string();
                    self.streaming_at = at;
                }
                self.streaming.push_str(text);
            }
            ChatEvent::AssistantMessage(text) => {
                self.working = true;
                self.streaming.clear();
                self.emit(out, id, Kind::Assistant, text, at, "", "");
            }
            ChatEvent::ToolUseStarted { id: tool_id, name, args } => {
                self.working = true;
                self.flush_streaming(out);
                let before = out.len();
                let verb = tool_verb(name, args);
                let detail = tool_detail(name, args);
                let diff = tool_diff(name, args);
                self.emit(out, id, Kind::Tool, &verb, at, &detail, &diff);
                if out.len() > before {
                    let Some(Projected::Message(m)) = out.last() else {
                        return;
                    };
                    let message_id = m.id.clone();
                    out.push(Projected::ToolCall {
                        message_id: message_id.clone(),
                        tool_id: tool_id.clone(),
                        name: name.clone(),
                        args: args.clone(),
                        at,
                    });
                    if self.step_messages.len() >= MAX_TRACKED_STEPS {
                        self.step_messages.shift_remove_index(0);
                    }
                    self.step_messages.insert(tool_id.clone(), message_id);
                }
            }
            ChatEvent::TurnComplete { .. } => {
                self.flush_streaming(out);
                self.working = false;
                self.wrap_up_said = false;
            }
            ChatEvent::TurnAborted { .. } => {
                self.flush_streaming(out);
                self.working = false;
                self.emit(out, id, Kind::Error, "Turn cancelled.", at, "", "");
            }
            ChatEvent::BackendError { notice: true, .. } => {}
            ChatEvent::BackendError { message, is_fatal, .. } => {
                // What the agent wrote before it failed goes ahead of the failure.
                if *is_fatal {
                    self.flush_streaming(out);
                }
                self.emit(out, id, Kind::Error, &tidy_cli_error_title(message), at, "", "");
                if *is_fatal {
                    self.working = false;
                }
            }
            ChatEvent::AuthRequiredError { message, .. } => {
                self.flush_streaming(out);
                self.emit(out, id, Kind::Error, message, at, "", "");
                self.working = false;
            }
            ChatEvent::UsageLimitNotice(info) => self.usage_limit(out, info, id, at),
            ChatEvent::ToolProgress { id: tool_id, args: Some(args), .. } if !args.is_empty() => {
                if let Some(message_id) = self.step_messages.get(tool_id) {
                    out.push(Projected::ToolArgs { message_id: message_id.clone(), args: args.clone() });
                }
            }
            ChatEvent::ToolResult { id: tool_id, result, is_error, .. } => {
                out.push(Projected::ToolResult { tool_id: tool_id.clone(), result: result.clone() });
                if let Some(message_id) = self.step_messages.shift_remove(tool_id) {
                    let fitted = fit_result(result);
                    if !fitted.is_empty() {
                        out.push(Projected::ToolOutput {
                            message_id,
                            result: fitted,
                            // The operator's answer comes back as a deny; such a step is answered.
                            is_error: *is_error && crate::operator_tools::answers(result).is_empty(),
                        });
                    }
                }
            }
            ChatEvent::Thinking { text, is_delta } => {
                self.working = true;
                if !self.send_thinking {
                    return;
                }
                if *is_delta {
                    if self.thinking.is_empty() {
                        self.thinking_id = id.to_string();
                        self.thinking_at = at;
                    }
                    self.thinking.push_str(text);
                } else {
                    self.thinking.clear();
                    self.emit(out, id, Kind::Thinking, text, at, "", "");
                }
            }
            _ => {}
        }
    }

    fn usage_limit(&mut self, out: &mut Vec<Projected>, info: &UsageLimitInfo, id: &str, at: i64) {
        // Only a reached limit is news. Past it inside the CLI's wrap-up
        // allowance the turn still runs: say so once.
        if info.grace_active && self.working && (self.wrap_up_said || !self.has_wrapped_up || info.resets_at != self.wrapped_up_window) {
            if !self.wrap_up_said {
                self.wrap_up_said = true;
                self.wrapped_up_window = info.resets_at;
                self.has_wrapped_up = true;
                self.flush_streaming(out);
                let text = match reset_label(info) {
                    Some(reset) => format!("Wrapping up past the usage limit - {reset}."),
                    None => "Wrapping up past the usage limit.".into(),
                };
                self.emit(out, id, Kind::Relay, &text, at, "", "");
            }
            return;
        }
        if info.status == UsageLimitStatus::Reached {
            self.flush_streaming(out);
            let text = match reset_label(info) {
                Some(reset) => format!("This account reached its usage limit - {reset}."),
                None => "This account reached its usage limit.".into(),
            };
            self.emit(out, id, Kind::Error, &text, at, "", "");
            self.working = false;
        }
    }

    /// A run of reasoning deltas, as one message, flushed before what it led to.
    fn flush_thinking(&mut self, out: &mut Vec<Projected>) {
        if self.thinking.is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.thinking);
        let id = format!("{}:t", self.thinking_id);
        self.emit(out, &id, Kind::Thinking, &text, self.thinking_at, "", "");
    }

    fn flush_streaming(&mut self, out: &mut Vec<Projected>) {
        self.flush_thinking(out);
        if self.streaming.is_empty() {
            return;
        }
        let text = std::mem::take(&mut self.streaming);
        let id = format!("{}:s", self.streaming_id);
        self.emit(out, &id, Kind::Assistant, &text, self.streaming_at, "", "");
    }

    #[allow(clippy::too_many_arguments)]
    fn emit(&mut self, out: &mut Vec<Projected>, id: &str, kind: Kind, raw: &str, at: i64, detail: &str, diff: &str) {
        let kept = self.keep_text && matches!(kind, Kind::User | Kind::Relay | Kind::Assistant) && !dart_trim(raw).is_empty();
        let fitted = if kept { Some(raw.to_string()) } else { fit_text(kind, raw, &self.roots) };
        let Some(text) = fitted else {
            if !dart_trim(raw).is_empty() {
                self.dropped += 1;
            }
            return;
        };
        let seq = self.next_seq;
        self.next_seq += 1;
        let tool = kind == Kind::Tool;
        out.push(Projected::Message(Message {
            id: fit_id(id),
            seq,
            kind,
            text,
            at: at.max(0),
            // A detail that cannot be sanitised is left off; the verb still
            // crosses.
            detail: if tool { fit_detail(detail) } else { String::new() },
            diff: if tool { diff.to_string() } else { String::new() },
            result: String::new(),
            result_is_error: false,
        }));
    }
}

/// `/compact`, alone or with instructions after it.
pub fn is_compact_command(text: &str) -> bool {
    let trimmed = dart_trim(text);
    let command = "/compact";
    trimmed == command
        || trimmed.strip_prefix(command).and_then(|rest| rest.chars().next()).is_some_and(|c| dart_trim(c.encode_utf8(&mut [0; 4])).is_empty())
}

fn js_re(cell: &'static OnceLock<Regex>, source: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(&source.replace(r"\s", &format!("[{JS_WS_CLASS}]"))).unwrap())
}

fn tool_forbidden(text: &str) -> bool {
    text.contains(['\\', '/', '\r', '\n', '`'])
}

/// [raw] as the text a [kind] message may carry, or None when
/// nothing safe is left.
pub fn fit_text(kind: Kind, raw: &str, roots: &[Root]) -> Option<String> {
    match kind {
        Kind::User | Kind::Relay | Kind::Assistant | Kind::Thinking => {
            // Reasoning keeps its head: what the agent set out to do says
            // more than where it stopped.
            let max = if kind == Kind::Thinking { THINKING_MAX_CHARS } else { TEXT_MAX_CHARS };
            let text = cut(&scrub_chat_text(raw, roots), max);
            (!dart_trim(&text).is_empty() && !looks_like_absolute_path(&text)).then_some(text)
        }
        Kind::Tool => {
            let text = dart_trim(raw);
            (!text.is_empty() && u16_len(text) <= TOOL_MAX_CHARS && !tool_forbidden(text)).then(|| text.to_string())
        }
        Kind::Error | Kind::Compaction => {
            let scrubbed = scrub_chat_text(&collapse_js_ws(raw), &[]);
            let flat = dart_trim(&scrubbed);
            let sentence = if kind == Kind::Error { first_sentence(flat) } else { flat };
            let text = dart_trim(&cut(sentence, NOTICE_MAX_CHARS)).to_string();
            (!text.is_empty() && !looks_like_absolute_path(&text)).then_some(text)
        }
    }
}

/// A tool step's detail, or empty when nothing safe is left.
pub fn fit_detail(raw: &str) -> String {
    static BREAKS: OnceLock<Regex> = OnceLock::new();
    static SPACES: OnceLock<Regex> = OnceLock::new();
    let breaks = BREAKS.get_or_init(|| Regex::new(r"[\r\n\t]+").unwrap());
    let spaces = SPACES.get_or_init(|| Regex::new(r" {2,}").unwrap());
    let scrubbed = scrub_chat_text(&breaks.replace_all(raw, " "), &[]).replace('`', "");
    let collapsed = spaces.replace_all(&scrubbed, " ");
    let flat = dart_trim(&collapsed);
    if flat.is_empty() || looks_like_absolute_path(flat) {
        return String::new();
    }
    cut(flat, TOOL_DETAIL_MAX_CHARS)
}

/// [text] with every [c] made [by], copied only when it has one.
fn without<'a>(text: &'a str, c: char, by: &str) -> Cow<'a, str> {
    if text.contains(c) {
        Cow::Owned(text.replace(c, by))
    } else {
        Cow::Borrowed(text)
    }
}

/// A tool's output as the phone may see it, its last lines,
/// each cut and scrubbed, under a line counting what was dropped. Empty means
/// send nothing; the server refuses a blank.
pub fn fit_result(raw: &str) -> String {
    let stripped = without(raw, '\r', "");
    let mut lines: Vec<&str> = stripped.split('\n').collect();
    while lines.last().is_some_and(|l| dart_trim(l).is_empty()) {
        lines.pop();
    }
    if lines.is_empty() {
        return String::new();
    }
    let room = RESULT_MAX_LINES - 1;
    let mut kept = Vec::new();
    let mut total = 0;
    for raw_line in lines.iter().rev() {
        if kept.len() >= room {
            break;
        }
        let line = cut(&scrub_chat_text(&without(raw_line, '\t', "  "), &[]), RESULT_LINE_MAX_CHARS);
        let len = u16_len(&line);
        if total + len + 1 > RESULT_MAX_CHARS {
            break;
        }
        total += len + 1;
        kept.push(line);
    }
    if kept.is_empty() {
        return String::new();
    }
    kept.reverse();
    let more = lines.len() - kept.len();
    if more > 0 && total + 28 <= RESULT_MAX_CHARS {
        kept.insert(0, if more == 1 { "1 earlier line".into() } else { format!("{more} earlier lines") });
    }
    dart_trim(&kept.join("\n")).to_string()
}

/// A tool name without its MCP server prefix, trimmed and lowercased.
fn bare_name(name: &str) -> String {
    let bare = if name.contains("__") { name.rsplit("__").next().unwrap_or_default() } else { name };
    dart_trim(bare).to_lowercase()
}

const EDITORS: [&str; 9] =
    ["edit", "write", "multiedit", "notebookedit", "create_file", "write_file", "edit_file", "search_replace", "str_replace_based_edit_tool"];

/// An edit step's changed lines as `-`/`+`, from the call's
/// arguments, scrubbed and capped; empty when the call carries no edit.
pub fn tool_diff(name: &str, args: &Map<String, Value>) -> String {
    if args.is_empty() || !EDITORS.contains(&bare_name(name).as_str()) {
        return String::new();
    }
    let text = |key: &str| args.get(key).and_then(Value::as_str).filter(|s| !s.is_empty());
    let removed = text("old_string").or_else(|| text("oldString"));
    let added = text("new_string").or_else(|| text("newString")).or_else(|| text("content"));
    if removed.is_none() && added.is_none() {
        return String::new();
    }
    let mut lines: Vec<String> = Vec::new();
    if let Some(r) = removed {
        lines.extend(r.split('\n').map(|l| format!("-{l}")));
    }
    if let Some(a) = added {
        lines.extend(a.split('\n').map(|l| format!("+{l}")));
    }
    let mut kept: Vec<String> = Vec::new();
    let mut total = 0;
    for raw in lines.iter().take(DIFF_MAX_LINES) {
        let scrubbed = scrub_chat_text(&raw.replace('\t', "  "), &[]);
        let line = cut(scrubbed.trim_end_matches(is_dart_ws), DIFF_LINE_MAX_CHARS);
        let len = u16_len(&line);
        if total + len + 1 > DIFF_MAX_CHARS {
            break;
        }
        total += len + 1;
        kept.push(if line.is_empty() { raw[..1].to_string() } else { line });
    }
    if kept.is_empty() {
        return String::new();
    }
    let more = lines.len() - kept.len();
    if more > 0 && total + 24 <= DIFF_MAX_CHARS {
        kept.push(if more == 1 { "  1 more line".into() } else { format!("  {more} more lines") });
    }
    kept.join("\n")
}

fn is_dart_ws(c: char) -> bool {
    dart_trim(c.encode_utf8(&mut [0; 4])).is_empty()
}

pub const SHELL_TOOLS: [&str; 11] = [
    "bash",
    "shell",
    "powershell",
    "pwsh",
    "cmd",
    "terminal",
    "run_command",
    "run_terminal_cmd",
    "run_terminal_command",
    "execute_command",
    "local_shell",
];

/// What a tool step did, read from one known argument per
/// tool; empty for unknown tools. Already through [fit_detail].
pub fn tool_detail(name: &str, args: &Map<String, Value>) -> String {
    if args.is_empty() {
        return String::new();
    }
    let bare = bare_name(name);
    let arg = |key: &str| -> Option<String> {
        match args.get(key)? {
            Value::String(s) if !dart_trim(s).is_empty() => Some(dart_trim(s).to_string()),
            Value::Number(n) => Some(dart_num_string(n)),
            Value::Bool(b) => Some(b.to_string()),
            _ => None,
        }
    };
    let first = |keys: &[&str]| keys.iter().find_map(|k| arg(k));
    let detail = match bare.as_str() {
        b if SHELL_TOOLS.contains(&b) => first(&["command", "cmd", "script", "input"]),
        "read"
        | "read_file"
        | "view"
        | "notebookread"
        | "edit"
        | "write"
        | "multiedit"
        | "notebookedit"
        | "create_file"
        | "write_file"
        | "edit_file"
        | "search_replace"
        | "apply_patch"
        | "str_replace_based_edit_tool" => first(&["file_path", "path", "filePath", "notebook_path", "file", "target_file"]),
        "grep" | "search" | "find" => first(&["pattern", "query", "regex"]),
        "glob" | "ls" | "list_files" | "list_dir" => first(&["pattern", "path", "glob", "target_directory"]),
        "ask_question" => {
            args.get("questions").and_then(|q| q.get(0)?.get("question")?.as_str()).map(|q| dart_trim(q).to_string()).filter(|q| !q.is_empty())
        }
        "web_search" | "websearch" | "toolsearch" | "search_tool" => first(&["query", "q"]),
        "webfetch" | "web_fetch" | "fetch" => first(&["url", "uri"]),
        "task" | "spawn_agent" | "spawn_subagent" | "agent" => first(&["description", "subagent_type", "name"]),
        "skill" => first(&["skill", "name"]),
        "todowrite" | "todo_write" | "update_plan" => plan_detail(args),
        _ => None,
    };
    if let Some(d) = detail {
        return fit_detail(&d);
    }
    // Gated on the board's MCP prefix so a third-party `speak` cannot reach
    // these.
    if !name.contains("commandslate-mcp") {
        return String::new();
    }
    let board = match bare.as_str() {
        // The spoken summary is written for the operator.
        "speak" => arg("text"),
        "assign_task" | "enqueue_task" => first(&["title", "worker_id"]),
        "send_to_worker" | "cancel_task" | "compact_pane" => arg("worker_id"),
        "add_repo_to_thread" => arg("repo"),
        "create_project" => arg("name"),
        "set_activity" => arg("activity"),
        "show_in_chat" | "publish_artifact" => first(&["title", "path"]),
        "register_worktree" => first(&["branch", "folder"]),
        "ticket_ready_for_review" => arg("summary"),
        "ask_operator" => arg("question"),
        _ => None,
    };
    board.map_or_else(String::new, |b| fit_detail(&b))
}

/// A todo call's plan as one line (steps done, current step), or None.
fn plan_detail(args: &Map<String, Value>) -> Option<String> {
    let todos = todo::parse_claude_todos(args).or_else(|| todo::parse_codex_todos(Some(&Value::Object(args.clone()))))?;
    if todos.is_empty() {
        return None;
    }
    let done = todos.iter().filter(|t| t.status == TodoStatus::Completed).count();
    let count = format!("{done} of {} done", todos.len());
    Some(match todos.iter().find(|t| t.status == TodoStatus::InProgress) {
        Some(active) => format!("{count} · {}", active.text),
        None => count,
    })
}

/// The command line a shell tool was called with. Raw:
/// for the desktop to classify its own command, never to send.
pub fn shell_command(name: &str, args: &Map<String, Value>) -> Option<String> {
    if !SHELL_TOOLS.contains(&bare_name(name).as_str()) {
        return None;
    }
    ["command", "cmd", "script", "input"]
        .iter()
        .find_map(|k| args.get(*k).and_then(Value::as_str).map(dart_trim).filter(|s| !s.is_empty()).map(str::to_string))
}

fn first_sentence(text: &str) -> &str {
    static RE: OnceLock<Regex> = OnceLock::new();
    match js_re(&RE, r"[.!?](\s|$)").find(text) {
        Some(m) => &text[..m.start() + 1],
        None => text,
    }
}

/// [text] cut to [max] UTF-16 units with an ellipsis, never
/// splitting a surrogate pair.
fn cut(text: &str, max: usize) -> String {
    // Never more UTF-16 units than bytes.
    if text.len() <= max || u16_len(text) <= max {
        return text.to_string();
    }
    format!("{}…", utf16_prefix(text, max - 1))
}

/// The verb phrase a tool step shows, from a fixed table: a
/// tool name is not somewhere a path or command may ride out.
pub fn tool_verb(name: &str, args: &Map<String, Value>) -> String {
    let bare = bare_name(name);
    let board_tool = name.contains("commandslate-mcp");
    if bare == "ticket_ready_for_review" && board_tool {
        return if args.get("reason").and_then(Value::as_str) == Some("needs_human") {
            "Needs you to test".into()
        } else {
            "Ready for review".into()
        };
    }
    let board = workspace_verb(&bare);
    if let (Some(verb), true) = (board, board_tool) {
        return verb.into();
    }
    if matches!(bare.as_str(), "assign_task" | "enqueue_task" | "speak" | "ask_operator") {
        return board.unwrap_or_default().into();
    }
    if bare == "askuserquestion" || bare == "ask_question" {
        return "Asked the operator a question".into();
    }
    if board_tool {
        return "Used a board tool".into();
    }
    let verb = match bare.as_str() {
        "task" | "spawn_agent" | "spawn_subagent" | "agent" => "Started a sub-agent",
        "edit"
        | "write"
        | "multiedit"
        | "notebookedit"
        | "apply_patch"
        | "str_replace_based_edit_tool"
        | "create_file"
        | "write_file"
        | "edit_file"
        | "search_replace"
        | "file_change" => "Edited a file",
        b if SHELL_TOOLS.contains(&b) => "Ran a command",
        "read" | "read_file" | "view" | "notebookread" => "Read a file",
        "grep" | "glob" | "ls" | "list_files" | "list_dir" | "search" | "find" => "Searched the code",
        "web_search" | "websearch" => "Searched the web",
        "webfetch" | "web_fetch" | "fetch" => "Fetched a web page",
        "todowrite" | "todo_write" => "Updated the plan",
        // Claude Code's and Grok's lookup of a tool they have not loaded yet.
        "toolsearch" | "search_tool" => "Looked up a tool",
        // Codex's wait on the sub-agents it started.
        "wait" | "wait_agent" => "Waited for a sub-agent",
        _ => "Used a tool",
    };
    verb.into()
}

fn workspace_verb(bare: &str) -> Option<&'static str> {
    Some(match bare {
        "assign_task" => "Assigned a task",
        "enqueue_task" => "Queued a task",
        "speak" => "Spoke a summary",
        "ask_operator" => "Asked the operator a question",
        "get_workspace_state" => "Checked the board",
        "list_workers" => "Checked the workers",
        "report_to_director" => "Sent a report",
        "send_to_worker" => "Messaged a worker",
        "set_activity" => "Updated its status",
        "register_worktree" => "Registered a worktree",
        "add_repo_to_thread" => "Asked for another repo",
        "create_project" => "Asked to create a project",
        "show_in_chat" | "publish_artifact" => "Showed a file",
        "browse" | "browser_act" | "browser_read" | "browser_eval" | "browser_sizes" | "open_in_browser" => "Used the browser",
        _ => return None,
    })
}

// The scrubber.

fn absolute_path_find(text: &str) -> Option<(usize, usize)> {
    absolute_path_pattern().find(text).map(|m| (m.start(), m.end()))
}

fn next_char(s: &str, i: usize) -> Option<char> {
    s[i..].chars().next()
}

fn is_drive(s: &str, i: usize) -> bool {
    let mut it = s[i..].chars();
    matches!((it.next(), it.next()), (Some(c), Some(':')) if c.is_ascii_alphabetic())
}

fn starts_path(s: &str, i: usize) -> bool {
    matches!(next_char(s, i), Some('/' | '\\' | '~')) || is_drive(s, i)
}

fn ends_token(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '"' | '\'' | '(' | ')' | '<' | '>' | '[' | ']' | '`' | ',' | ';')
}

fn token_end(s: &str, from: usize) -> usize {
    s[from..].char_indices().find(|(_, c)| ends_token(*c)).map_or(s.len(), |(i, _)| from + i)
}

/// Every absolute path in [text] cut to `…/<leaf>`,
/// following paths across spaces. It errs towards taking too much: it may
/// lose a word, never leak one. A path inside one of [roots] is rebased onto
/// the root's name instead, so the phone can still open the file.
pub fn scrub_chat_text(text: &str, roots: &[Root]) -> String {
    // Every absolute path has a separator; most lines have none.
    if memchr::memchr2(b'/', b'\\', text.as_bytes()).is_none() {
        return text.to_string();
    }
    static ACCOUNT_WORD: OnceLock<Regex> = OnceLock::new();
    let account_word = js_re(&ACCOUNT_WORD, r#"^ +[A-Z][^\s\\/"`,;()<>\[\]]*"#);
    let mut out = text.to_string();
    for _ in 0..64 {
        let Some((m_start, m_end)) = absolute_path_find(&out) else {
            break;
        };
        let mut start = m_start;
        while start < m_end && !starts_path(&out, start) {
            start += next_char(&out, start).map_or(1, char::len_utf8);
        }
        if start >= m_end {
            out = format!("{}…{}", &out[..m_start], &out[m_end..]);
            continue;
        }
        let first = next_char(&out, start);
        let backslash = first == Some('\\') || is_drive(&out, start);
        let slash = first != Some('\\');
        let mut end = token_end(&out, start);
        loop {
            let next = end + out[end..].bytes().take_while(|b| *b == b' ').count();
            if next == end || next >= out.len() {
                break;
            }
            let tail = token_end(&out, next);
            let token = &out[next..tail];
            let continues = (backslash && token.contains('\\')) || (slash && token.contains('/'));
            if !continues {
                break;
            }
            end = tail;
        }
        if let Some(rebased) = rebase_on_root(&out[start..end], roots) {
            out = format!("{}{}{}", &out[..start], rebased, &out[end..]);
            continue;
        }
        if ends_at_account(&out[start..end]) {
            // A path ending at an account folder has no separator after a
            // spaced name, so capitalised words after it go too.
            for _ in 0..3 {
                let Some(m) = account_word.find(&out[end..]) else {
                    break;
                };
                end += m.end();
            }
        }
        let raw = &out[start..end];
        let segments: Vec<&str> = raw.split(['\\', '/']).map(dart_trim).filter(|s| !s.is_empty() && *s != "~" && !is_drive_only(s)).collect();
        // A path this shallow ends at an account folder: its leaf is the name.
        let floor = if raw.starts_with('~') { 1 } else { 3 };
        let leaf = if segments.len() < floor { String::new() } else { segments.last().unwrap_or(&"").replace(':', "") };
        let replacement = if leaf.is_empty() { "…".to_string() } else { format!("…/{leaf}") };
        out = format!("{}{}{}", &out[..start], replacement, &out[end..]);
    }
    out
}

fn is_drive_only(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 2 && b[0].is_ascii_alphabetic() && b[1] == b':'
}

fn ends_at_account(path: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(?:[A-Za-z]:)?[\\/]+(?:Users|home|Documents and Settings)[\\/]+[^\\/]+[\\/]*$").unwrap()).is_match(path)
}

/// Whether host paths compare case-insensitively.
fn paths_case_insensitive() -> bool {
    cfg!(any(windows, target_os = "macos"))
}

/// [raw], an absolute path, as `<root name>/<path inside it>` when it is
/// inside one of [roots] (the deepest that holds it), else None.
fn rebase_on_root(raw: &str, roots: &[Root]) -> Option<String> {
    static TAIL: OnceLock<Regex> = OnceLock::new();
    if roots.is_empty() {
        return None;
    }
    let tail = TAIL.get_or_init(|| Regex::new(r"(?:#L[0-9][A-Za-z0-9_-]*|:[0-9]+(?::[0-9]+)?(?:-[0-9]+)?)?[.,:;!?]*$").unwrap()).find(raw)?;
    let mut body = raw[..tail.start()].to_string();
    let suffix = &raw[tail.start()..];
    if body.starts_with("~/") || body.starts_with("~\\") {
        let home = std::env::var("HOME").ok().or_else(|| std::env::var("USERPROFILE").ok())?;
        if home.is_empty() {
            return None;
        }
        body = paths::join(&home, &body[2..]);
    }
    let directory = body.ends_with('/') || body.ends_with('\\');
    let key = |path: &str| {
        let n = paths::normalize(path);
        if paths_case_insensitive() {
            n.to_lowercase()
        } else {
            n
        }
    };
    let target = key(&body);
    let mut best: Option<(&Root, usize)> = None;
    for root in roots {
        if root.dir.is_empty() || root.name.is_empty() {
            continue;
        }
        let dir = key(&root.dir);
        if dir != target && !paths::is_within(&dir, &target) {
            continue;
        }
        let len = u16_len(&dir);
        if best.is_none_or(|(_, l)| len > l) {
            best = Some((root, len));
        }
    }
    let (best, _) = best?;
    // Sliced, not made relative: the root may be spelt in another case than
    // the path (a board's folder is stored lowercased), and a case-sensitive
    // relative walk would climb out through '..'.
    let normal = paths::normalize(&body);
    let root_units = u16_len(&paths::normalize(&best.dir));
    let units: Vec<u16> = normal.encode_utf16().collect();
    let inside = if units.len() > root_units {
        let rest = String::from_utf16_lossy(&units[root_units..]);
        rest.trim_start_matches(['\\', '/']).to_string()
    } else {
        String::new()
    };
    let mut parts = vec![best.name.clone()];
    if !inside.is_empty() {
        parts.extend(paths::split(&inside));
    }
    if parts.iter().any(|s| s == "..") {
        return None;
    }
    Some(format!("{}{}{suffix}", parts.join("/"), if directory { "/" } else { "" }))
}

/// The host's `package:path` context, as far as the rebase needs it: POSIX
/// on macOS and Linux, Windows' separators and roots on Windows.
pub(crate) mod paths {
    fn is_sep(c: char) -> bool {
        c == '/' || (cfg!(windows) && c == '\\')
    }

    const SEP: &str = if cfg!(windows) { "\\" } else { "/" };

    /// The root of [path] (`/`, `C:\`, `\\server\share\`), or empty.
    fn root_len(path: &str) -> usize {
        if !cfg!(windows) {
            return usize::from(path.starts_with('/'));
        }
        let b = path.as_bytes();
        if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
            return if b.len() >= 3 && is_sep(b[2] as char) { 3 } else { 2 };
        }
        if b.len() >= 2 && is_sep(b[0] as char) && is_sep(b[1] as char) {
            // `\\server\share\`.
            let mut seps = 0;
            for (i, c) in path.char_indices().skip(2) {
                if is_sep(c) {
                    seps += 1;
                    if seps == 2 {
                        return i + 1;
                    }
                }
            }
            return path.len();
        }
        usize::from(b.first().is_some_and(|c| is_sep(*c as char)))
    }

    fn root_of(path: &str) -> String {
        let root = &path[..root_len(path)];
        if cfg!(windows) {
            root.replace('/', "\\")
        } else {
            root.to_string()
        }
    }

    /// `p.normalize`.
    pub fn normalize(path: &str) -> String {
        if path.is_empty() {
            return ".".into();
        }
        let root = root_of(path);
        let mut parts: Vec<&str> = Vec::new();
        for part in path[root_len(path)..].split(is_sep) {
            match part {
                "" | "." => {}
                ".." => {
                    if parts.last().is_some_and(|p| *p != "..") {
                        parts.pop();
                    } else if root.is_empty() {
                        parts.push("..");
                    }
                }
                p => parts.push(p),
            }
        }
        let joined = parts.join(SEP);
        match (root.is_empty(), joined.is_empty()) {
            (true, true) => ".".into(),
            _ => format!("{root}{joined}"),
        }
    }

    /// `p.isWithin` for two normalized absolute paths.
    pub fn is_within(parent: &str, child: &str) -> bool {
        if parent == child {
            return false;
        }
        if parent.ends_with(is_sep) {
            return child.starts_with(parent);
        }
        child.strip_prefix(parent).and_then(|rest| rest.chars().next()).is_some_and(is_sep)
    }

    /// `p.split` of a relative path.
    pub fn split(path: &str) -> Vec<String> {
        path.split(is_sep).filter(|s| !s.is_empty()).map(str::to_string).collect()
    }

    /// `p.join(base, rest)`.
    pub fn join(base: &str, rest: &str) -> String {
        if rest.is_empty() {
            return base.to_string();
        }
        if root_len(rest) > 0 {
            return rest.to_string();
        }
        if base.ends_with(is_sep) {
            format!("{base}{rest}")
        } else {
            format!("{base}{SEP}{rest}")
        }
    }
}

// Frames.

// Checks: the server's strict zod shapes.
