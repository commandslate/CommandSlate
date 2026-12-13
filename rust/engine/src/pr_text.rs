//! A pull request's title and body from one quick headless call (prtext1) on
//! the operator's `pullRequestModel` when picked, else the quick model,
//! from the branch's
//! commits and diff, the repo's template and, on a thread's worktree, the
//! thread's brief and final report, in the workspace's own Create PR prompt
//! or the built-in one. [scrub] strips local paths and attachments from the
//! thread part and from the answer, so `/Users/<name>/...` never reaches a
//! host. It writes nothing; the dialog keeps its commit-based text when no
//! answer comes.

use std::path::Path;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{json, Value};

use crate::chat::utf16_prefix;
use crate::link_chat::Kind;
use crate::link_thread_writes::git;
use crate::team_store::prompt_text;

const COMMITS_MAX: usize = 12000;
const DIFF_STAT_MAX: usize = 12000;
const DIFF_PATCH_MAX: usize = 40000;
const TEMPLATE_MAX: usize = 8000;
const THREAD_MAX: usize = 20000;
const TITLE_MAX: usize = 120;

const INPUTS_SLOT: &str = "{{inputs}}";
const FORMAT_SLOT: &str = "{{format}}";

/// Where GitHub reads one, most specific first.
const PR_TEMPLATES: [&str; 6] = [
    ".github/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    "docs/PULL_REQUEST_TEMPLATE.md",
    "pull_request_template.md",
    "PULL_REQUEST_TEMPLATE.md",
];

const MR_TEMPLATE: &str = ".gitlab/merge_request_templates/Default.md";

const READY_FOR_REVIEW: &str = "ticket_ready_for_review";

macro_rules! prompt {
    ($key:literal) => {
        include_str!(concat!("../../../prompts/", $key, ".md"))
    };
}

fn source(key: &str) -> &'static str {
    match key {
        "pr-text/write" => prompt!("pr-text/write"),
        "pr-text/format_default" => prompt!("pr-text/format_default"),
        "pr-text/format_template" => prompt!("pr-text/format_template"),
        "pr-text/inputs" => prompt!("pr-text/inputs"),
        "pr-text/template_section" => prompt!("pr-text/template_section"),
        "pr-text/thread_section" => prompt!("pr-text/thread_section"),
        _ => "",
    }
}

static SLOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{([a-z0-9_]+)\}\}").unwrap());

/// One pass, so braces inside a value are left alone.
fn render(key: &str, values: &[(&str, &str)]) -> String {
    let template = prompt_text(source(key));
    SLOT.replace_all(&template, |slot: &Captures| {
        values.iter().find(|(name, _)| *name == &slot[1]).map_or_else(|| slot[0].to_string(), |(_, value)| value.to_string())
    })
    .into_owned()
}

#[derive(Default)]
pub struct Input {
    pub base_branch: String,
    pub head_branch: String,
    pub commits: String,
    pub diff_stat: String,
    pub diff_patch: String,
    pub template: Option<String>,
    pub thread_brief: Option<String>,
    pub thread_report: Option<String>,
    /// Shortens local paths inside the checkout to their repo path.
    pub repo_root: Option<String>,
}

fn blank(text: &Option<String>) -> bool {
    text.as_deref().unwrap_or_default().trim().is_empty()
}

impl Input {
    fn has_template(&self) -> bool {
        !blank(&self.template)
    }

    fn has_thread(&self) -> bool {
        !blank(&self.thread_brief) || !blank(&self.thread_report)
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn cap(text: &str, max: usize) -> String {
    let t = text.trim_end();
    if utf16_len(t) <= max {
        return t.to_string();
    }
    format!("{}\n[... truncated]", utf16_prefix(t, max).trim_end())
}

fn or_none(text: &str) -> &str {
    if text.trim().is_empty() {
        "(none)"
    } else {
        text
    }
}

fn inputs(input: &Input) -> String {
    let template_section = if input.has_template() {
        let template = cap(input.template.as_deref().unwrap_or_default().trim(), TEMPLATE_MAX);
        format!("\n\n{}", render("pr-text/template_section", &[("template", &template)]))
    } else {
        String::new()
    };
    let mut thread_section = String::new();
    if input.has_thread() {
        let root = input.repo_root.as_deref();
        let brief = scrub(input.thread_brief.as_deref().unwrap_or_default().trim(), root);
        let brief = cap(&brief, THREAD_MAX / 2);
        let report = scrub(input.thread_report.as_deref().unwrap_or_default().trim(), root);
        let report = cap(&report, THREAD_MAX.saturating_sub(utf16_len(&brief)));
        thread_section = format!("\n\n{}", render("pr-text/thread_section", &[("brief", or_none(&brief)), ("report", or_none(&report))]));
    }
    let (commits, stat, patch) = (cap(&input.commits, COMMITS_MAX), cap(&input.diff_stat, DIFF_STAT_MAX), cap(&input.diff_patch, DIFF_PATCH_MAX));
    render(
        "pr-text/inputs",
        &[
            ("base_branch", &input.base_branch),
            ("head_branch", &input.head_branch),
            ("commits", or_none(&commits)),
            ("diff_stat", or_none(&stat)),
            ("diff_patch", or_none(&patch)),
            ("template_section", &template_section),
            ("thread_section", &thread_section),
        ],
    )
}

/// The operator's [template] from Settings, else the
/// built-in. A template without `{{inputs}}` gets them appended; one without
/// `{{format}}` keeps its own format.
pub fn prompt(input: &Input, template: &str) -> String {
    let format = render(if input.has_template() { "pr-text/format_template" } else { "pr-text/format_default" }, &[]);
    let inputs = inputs(input);
    if template.trim().is_empty() {
        return render("pr-text/write", &[("format", &format), ("inputs", &inputs)]);
    }
    // Format first: the diff may itself spell a slot.
    let with_format = template.replace(FORMAT_SLOT, &format);
    if with_format.contains(INPUTS_SLOT) {
        with_format.replace(INPUTS_SLOT, &inputs)
    } else {
        format!("{}\n\n{inputs}", with_format.trim_end())
    }
}

static MD_IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[[^\]\n]*\]\([^)\n]*\)").unwrap());
static HTML_IMAGE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<img\b[^>]*>").unwrap());
static MD_LINK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"\[([^\]\n]*)\]\(([^)\s\n]*)(?:\s+"[^"\n]*")?\)"#).unwrap());
static ATTACHMENT_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\[(?:Image|Pasted text|Attachment|File) #?\d+[^\]\n]*\]").unwrap());
static HTML_COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
static FILE_SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)file://").unwrap());
static LOCAL_SCHEME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(file|attachment|cs|commandslate):").unwrap());
static TRAIL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[.,;:!?]+$").unwrap());

/// The system roots taken as the start of a POSIX path.
const POSIX_ROOTS: [&str; 10] = ["Users", "home", "private", "var", "tmp", "Volumes", "opt", "mnt", "root", "srv"];

fn ascii_word(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// A local path matched at byte [at] of [text], lookbehinds included: the end
/// of an absolute local path (POSIX user or system root, or a Windows drive)
/// that starts there, ending at whitespace, a quote, a bracket or a backtick.
fn local_path_at(text: &str, at: usize) -> Option<usize> {
    let rest = &text[at..];
    let before = text[..at].chars().next_back();
    let posix = rest.strip_prefix('/').and_then(|tail| {
        let root = POSIX_ROOTS.iter().find(|r| tail.starts_with(*r) && tail[r.len()..].starts_with('/'))?;
        let ok = before.is_none_or(|c| !(ascii_word(c) || matches!(c, '.' | '-' | '/')));
        ok.then_some(1 + root.len() + 1)
    });
    let drive = || {
        let mut chars = rest.chars();
        chars.next().filter(char::is_ascii_alphabetic)?;
        (chars.next() == Some(':') && matches!(chars.next(), Some('\\' | '/')) && before.is_none_or(|c| !ascii_word(c))).then_some(3)
    };
    let head = posix.or_else(drive)?;
    let tail = rest[head..].char_indices().find(|(_, c)| c.is_whitespace() || "\"'`<>()[]{}".contains(*c)).map_or(rest.len() - head, |(i, _)| i);
    Some(at + head + tail)
}

fn is_local_target(target: &str) -> bool {
    let t = target.trim();
    !t.is_empty() && (LOCAL_SCHEME.is_match(t) || local_path_at(t, 0).is_some() || t.starts_with("~/"))
}

fn norm_root(root: Option<&str>) -> Option<String> {
    let root = root?.trim();
    if root.is_empty() {
        return None;
    }
    let mut r = root.replace('\\', "/");
    while r.len() > 1 && r.ends_with('/') {
        r.pop();
    }
    Some(r.to_lowercase())
}

/// One absolute path, shortened to its path in [root] or its file name.
fn shorten(path: &str, root: Option<&str>) -> String {
    let trail = TRAIL.find(path).map_or("", |m| m.as_str());
    let path = &path[..path.len() - trail.len()];
    let norm = path.replace('\\', "/");
    if let Some(root) = root {
        let lower = norm.to_lowercase();
        if lower == root {
            return format!(".{trail}");
        }
        if lower.starts_with(&format!("{root}/")) {
            if let Some(inside) = norm.get(root.len() + 1..) {
                return format!("{inside}{trail}");
            }
        }
    }
    let parts: Vec<&str> = norm.split('/').filter(|s| !s.is_empty()).collect();
    let leaf = if parts.len() <= 2 { "" } else { parts[parts.len() - 1] };
    format!("{leaf}{trail}")
}

/// [text] without machine-local things: image embeds
/// and attachment tags dropped, local links reduced to their words, absolute
/// paths shortened to their path in [repo_root] or their file name.
pub fn scrub(text: &str, repo_root: Option<&str>) -> String {
    let out = MD_IMAGE.replace_all(text, "");
    let out = HTML_IMAGE.replace_all(&out, "");
    let out = ATTACHMENT_TAG.replace_all(&out, "");
    let out = MD_LINK.replace_all(&out, |m: &Captures| if is_local_target(&m[2]) { m[1].to_string() } else { m[0].to_string() });
    let root = norm_root(repo_root);
    let out = FILE_SCHEME.replace_all(&out, "").into_owned();
    let mut scrubbed = String::with_capacity(out.len());
    let mut at = 0;
    while at < out.len() {
        if let Some(end) = local_path_at(&out, at) {
            scrubbed.push_str(&shorten(&out[at..end], root.as_deref()));
            at = end;
            continue;
        }
        let c = out[at..].chars().next().unwrap();
        scrubbed.push(c);
        at += c.len_utf8();
    }
    scrubbed
}

/// `PullRequestText`.
#[derive(Debug, PartialEq, Eq)]
pub struct Text {
    pub title: String,
    pub body: String,
}

static HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*#+\s*").unwrap());
static QUOTES: LazyLock<Regex> = LazyLock::new(|| Regex::new("^[\"'`]+|[\"'`]+$").unwrap());
static SPACES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\s+").unwrap());
static BLANK_LINES: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n{3,}").unwrap());

/// The model's JSON, a code fence or prose around it
/// forgiven; None without a non-empty `title` and a string `body`. Scrubbed,
/// HTML comments removed, the title one line and capped.
pub fn parse(reply: &str, repo_root: Option<&str>) -> Option<Text> {
    let (start, end) = (reply.find('{')?, reply.rfind('}')?);
    if end <= start {
        return None;
    }
    let Ok(Value::Object(json)) = serde_json::from_str::<Value>(&reply[start..=end]) else { return None };
    let (raw_title, raw_body) = (json.get("title")?.as_str()?, json.get("body")?.as_str()?);
    let title = scrub(raw_title, repo_root);
    let title = HTML_COMMENT.replace_all(&title, "");
    let title = title.split('\n').next().unwrap_or_default();
    let title = HEADING.replace(title, "");
    let title = QUOTES.replace_all(&title, "");
    let title = SPACES.replace_all(&title, " ");
    let title = title.trim();
    let mut title = title.strip_suffix('.').unwrap_or(title).to_string();
    if title.is_empty() {
        return None;
    }
    if utf16_len(&title) > TITLE_MAX {
        let cut = utf16_prefix(&title, TITLE_MAX);
        let kept = match cut.rfind(' ') {
            Some(space) if utf16_len(&cut[..space]) > TITLE_MAX / 2 => &cut[..space],
            _ => cut,
        };
        title = format!("{}…", kept.trim_end());
    }
    let body = scrub(raw_body, repo_root);
    let body = HTML_COMMENT.replace_all(&body, "");
    let body = BLANK_LINES.replace_all(&body, "\n\n").trim().to_string();
    Some(Text { title, body })
}

/// The object in [value] that is a `ticket_ready_for_review` call, and its
/// arguments; each harness records a tool call in its own shape.
fn ready_for_review(value: &Value) -> Option<String> {
    match value {
        Value::Object(map) => {
            let named = ["name", "tool", "title", "toolName"]
                .iter()
                .any(|k| map.get(*k).and_then(Value::as_str).is_some_and(|n| n.ends_with(READY_FOR_REVIEW)));
            if named {
                for key in ["input", "arguments", "rawInput", "args"] {
                    let args = match map.get(key) {
                        Some(Value::String(text)) => serde_json::from_str::<Value>(text).ok(),
                        Some(other) => Some(other.clone()),
                        None => None,
                    };
                    let Some(Value::Object(args)) = args else { continue };
                    let field = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                    if let Some(summary) = field("summary") {
                        let mut report = summary.to_string();
                        if let Some(steps) = field("howToTest") {
                            report = format!("{report}\n\n{steps}");
                        }
                        return Some(report);
                    }
                }
            }
            map.values().find_map(ready_for_review)
        }
        Value::Array(items) => items.iter().find_map(ready_for_review),
        _ => None,
    }
}

/// What the thread's agent last reported, its
/// ready-for-review summary, else its last reply.
fn thread_report(workspace: &Path, thread_id: &str) -> Option<String> {
    let target = crate::threads::resolve_chat(workspace, thread_id).ok()?;
    let transcript = std::fs::read_to_string(target.transcript()).ok()?;
    let reported = transcript.lines().rev().filter_map(|line| serde_json::from_str::<Value>(line).ok()).find_map(|record| ready_for_review(&record));
    if reported.is_some() {
        return reported;
    }
    let (messages, _) = crate::team::project_messages(&target.provider, &transcript, None, Vec::new(), true)?;
    messages.iter().rev().find(|m| m.kind == Kind::Assistant && !m.text.trim().is_empty()).map(|m| m.text.trim().to_string())
}

/// The repo's template on [git_ref], GitLab's first
/// on a GitLab.
fn template(dir: &str, git_ref: &str) -> Option<String> {
    let mut paths: Vec<&str> = PR_TEMPLATES.to_vec();
    if crate::ship::origin_is_gitlab(dir) {
        paths.insert(0, MR_TEMPLATE);
    } else {
        paths.push(MR_TEMPLATE);
    }
    paths.into_iter().find_map(|path| {
        let shown = git(dir, &["show", &format!("{git_ref}:{path}")]);
        (shown.ok() && !shown.stdout.trim().is_empty()).then_some(shown.stdout)
    })
}

/// The thread whose worktree [checkout] is.
fn thread_of(workspace: &Path, checkout: &str) -> Option<Value> {
    let records = crate::threads::read_threads(workspace).ok()?;
    records.into_iter().find(|record| {
        record.get("worktrees").and_then(Value::as_array).is_some_and(|worktrees| {
            worktrees.iter().filter_map(|w| w.get("path").and_then(Value::as_str)).any(|path| crate::git::same_folder(path, checkout))
        })
    })
}

/// `writePullRequestText` for [branch] into [target] in the checkout [dir]:
/// the body of a `pullRequestText` reply, a failure included. Blocks for the
/// git reads and the call, the call thirty seconds at most.
pub fn write(data_root: &Path, dir: &str, branch: &str, target: &str, workspace_dir: Option<&str>) -> Result<Value, String> {
    let top = crate::git_write::checkout(data_root, dir)?;
    let at = top.to_string_lossy().into_owned();
    let remote = format!("origin/{target}");
    let base = if crate::ship::ref_exists(&at, &remote) { remote } else { target.to_string() };
    let log = git(&at, &["log", "--reverse", "--max-count=50", "--format=%B%x00", &format!("{base}..{branch}")]);
    let commits: Vec<&str> = if log.ok() { log.stdout.split('\0').map(str::trim).filter(|m| !m.is_empty()).collect() } else { Vec::new() };
    let range = format!("{base}...{branch}");
    let diff = |args: &[&str]| {
        let run = git(&at, args);
        if run.ok() {
            run.stdout.trim_end().to_string()
        } else {
            String::new()
        }
    };
    let mut input = Input {
        base_branch: target.to_string(),
        head_branch: branch.to_string(),
        commits: commits.join("\n\n"),
        diff_stat: diff(&["diff", "--no-color", "--stat=120", "-M", &range]),
        diff_patch: diff(&["diff", "--no-color", "--no-ext-diff", "-M", &range]),
        template: template(&at, branch),
        repo_root: Some(at.clone()),
        ..Input::default()
    };
    let workspace = workspace_dir.and_then(|d| crate::threads::known_workspace(data_root, d).ok());
    let record = workspace.as_deref().and_then(|ws| thread_of(ws, &at));
    let mut provider = None;
    if let (Some(ws), Some(record)) = (workspace.as_deref(), record.as_ref()) {
        let id = record.get("id").and_then(Value::as_str).unwrap_or_default();
        input.thread_brief = record.get("context").and_then(Value::as_str).map(str::to_string);
        input.thread_report = thread_report(ws, id);
        provider = record.get("provider").and_then(Value::as_str).map(str::to_string);
    }
    let template = workspace.as_deref().map(crate::workspace_settings::pr_text_prompt).unwrap_or_default();
    let failed = |why: &str| Ok(json!({"type": "pullRequestText", "failure": why}));
    let chosen = crate::settings::writer_model(data_root, crate::settings::PULL_REQUEST_MODEL);
    let Some(pick) = crate::quick_model::pick_for(chosen.as_ref(), provider.as_deref()) else { return failed("noHarness") };
    let pick = pick.on_account(data_root, workspace.as_deref());
    // The workspace's agent-chat folder.
    let cwd = match workspace.as_deref() {
        Some(ws) => {
            let dir = ws.join("agent-chat");
            let _ = std::fs::create_dir_all(&dir);
            dir
        }
        None => data_root.to_path_buf(),
    };
    let Some(reply) = crate::quick_model::run(&pick, &prompt(&input, &template), &cwd, "pr-text") else {
        return failed("failed");
    };
    match parse(&reply, input.repo_root.as_deref()) {
        Some(text) => Ok(json!({"type": "pullRequestText", "title": text.title, "body": text.body})),
        None => failed("badAnswer"),
    }
}
