// The provider-neutral chat event model:
// every harness's output lines are normalised into these. `to_json` leaves
// nulls out.

use serde_json::{Map, Value};

pub type Object = Map<String, Value>;

#[derive(Clone, Debug, PartialEq)]
pub struct McpServerReport {
    pub name: String,
    pub status: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TodoStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TodoItem {
    pub text: String,
    pub status: TodoStatus,
    pub key: Option<String>,
}

impl TodoItem {
    /// What names the step across revisions; the text when there is no key.
    pub fn key(&self) -> &str {
        match &self.key {
            Some(k) if !k.is_empty() => k,
            _ => &self.text,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UsageLimitStatus {
    Allowed,
    Warning,
    Reached,
}

#[derive(Clone, Debug, PartialEq)]
pub struct UsageLimitInfo {
    pub status: UsageLimitStatus,
    /// Milliseconds since the epoch, UTC.
    pub resets_at: Option<i64>,
    pub window: Option<String>,
    pub utilization: Option<f64>,
    pub message: Option<String>,
    pub grace_active: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SubAgentPhase {
    Working,
    Completed,
    TurnEnded,
    Failed,
    Stopped,
    Unknown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkflowRunStatus {
    Running,
    Completed,
    Failed,
    Stopped,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkflowAgentState {
    Queued,
    Running,
    Done,
    Failed,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorkflowAgentReport {
    pub index: Option<i64>,
    pub agent_id: Option<String>,
    pub label: Option<String>,
    pub phase: Option<String>,
    pub state: Option<WorkflowAgentState>,
    pub activity: Option<String>,
    pub result: Option<String>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorkflowRunUpdate {
    pub id: String,
    pub task_id: Option<String>,
    pub run_id: Option<String>,
    pub name: Option<String>,
    pub summary: Option<String>,
    pub transcript_dir: Option<String>,
    pub output_file: Option<String>,
    pub status: Option<WorkflowRunStatus>,
    pub detail: Option<String>,
    pub phases: Option<Vec<String>>,
    pub agents: Option<Vec<WorkflowAgentReport>>,
    pub logs: Option<Vec<String>>,
    pub duration_ms: Option<i64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct SlashCommandSpec {
    pub name: String,
    pub description: String,
    pub argument_hint: String,
    pub aliases: Vec<String>,
    pub builtin: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CliModelOption {
    pub value: String,
    pub display_name: String,
    pub description: String,
    pub efforts: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CliAgentInfo {
    pub name: String,
    pub description: String,
    pub model: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct CliAccountInfo {
    pub email: Option<String>,
    pub organization: Option<String>,
    pub plan: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum ChatEvent {
    SessionStarted {
        session_id: String,
        model: Option<String>,
        mcp_servers: Option<Vec<McpServerReport>>,
    },
    AssistantTextDelta(String),
    AssistantMessage(String),
    Thinking {
        text: String,
        is_delta: bool,
    },
    ToolUseStarted {
        id: String,
        name: String,
        args: Object,
    },
    ToolResult {
        id: String,
        result: String,
        is_error: bool,
        completes_sub_agent: bool,
        patch: Option<String>,
        tool_use_result: Option<Object>,
    },
    OutputTokenCount {
        output_tokens: i64,
        starts_message: bool,
    },
    ToolProgress {
        id: String,
        output: Option<String>,
        elapsed_seconds: Option<i64>,
        replace: bool,
        args: Option<Object>,
    },
    ShellTaskStarted {
        id: String,
        /// The harness's own id for the task, as the agent names it.
        task: String,
    },
    ShellTaskEnded {
        id: String,
        status: String,
        exit_code: Option<i64>,
    },
    PlanUpdated(Vec<TodoItem>),
    UserTurnLifecycle {
        id: String,
        state: String,
    },
    TurnComplete {
        usage: Option<Object>,
    },
    UsageLimitNotice(UsageLimitInfo),
    TurnAborted {
        reason: Option<String>,
    },
    BackendError {
        message: String,
        is_fatal: bool,
        retryable: bool,
        notice: bool,
        host_lost: bool,
        lost_mid_turn: bool,
    },
    ContextCompaction {
        done: bool,
    },
    McpServersReported(Vec<McpServerReport>),
    AuthRequiredError {
        message: String,
        login_command: Option<String>,
    },
    SubAgentEvent {
        parent_tool_use_id: String,
        inner: Box<ChatEvent>,
    },
    SubAgentLifecycle {
        id: String,
        run_id: String,
        phase: SubAgentPhase,
        starts_run: bool,
        output_available: bool,
        description: String,
        result: String,
    },
    WorkflowRunUpdate(WorkflowRunUpdate),
    SlashCommandsReported {
        commands: Vec<SlashCommandSpec>,
        complete: bool,
        models: Vec<CliModelOption>,
        agents: Vec<CliAgentInfo>,
        account: Option<CliAccountInfo>,
    },
}

impl ChatEvent {
    /// A reportable error with every flag off.
    pub fn error(message: impl Into<String>) -> ChatEvent {
        ChatEvent::BackendError { message: message.into(), is_fatal: false, retryable: false, notice: false, host_lost: false, lost_mid_turn: false }
    }

    /// A tool result that completes its sub-agent and carries nothing else.
    pub fn tool_result(id: impl Into<String>, result: impl Into<String>, is_error: bool) -> Self {
        ChatEvent::ToolResult { id: id.into(), result: result.into(), is_error, completes_sub_agent: true, patch: None, tool_use_result: None }
    }
}

pub fn run_status_name(s: WorkflowRunStatus) -> &'static str {
    match s {
        WorkflowRunStatus::Running => "running",
        WorkflowRunStatus::Completed => "completed",
        WorkflowRunStatus::Failed => "failed",
        WorkflowRunStatus::Stopped => "stopped",
    }
}
