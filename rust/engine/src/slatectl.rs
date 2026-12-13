// `slatectl`, the program an agent runs, as `cs-engine cli <command> ...`:
// parses argv against the catalog, files one request under the pane's dir,
// waits for the workspace's answer and prints it. It starts in milliseconds and writes nothing outside
// the pane's dir, so an agent's sandbox lets it run. It also tells the engine
// over its wire that the request is there, which a sandbox may refuse: the
// engine then finds the file by its own poll.
//
// The catalog and the wire constants are `slatectl_catalog.rs`. Agents are
// briefed on the messages here, so their wording is part of the contract.

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::endpoint::DATA_DIR_ENV;
use crate::link_snapshot::{dart_parse_micros, now_micros};
use crate::protocol::{dart_json, dart_json_indented, iso8601_now, radix36};
use crate::slatectl_catalog::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum FlagKind {
    String,
    Boolean,
    Integer,
}

pub struct Flag {
    /// Long name without the dashes; also the key in the request's `args`.
    pub name: &'static str,
    pub help: &'static str,
    pub kind: FlagKind,
    pub value_name: &'static str,
    pub short: Option<&'static str>,
    /// Given more than once, its values are sent as a list.
    pub repeatable: bool,
}

impl Flag {
    fn usage(&self) -> String {
        match self.kind {
            FlagKind::Boolean => format!("--{}", self.name),
            _ => format!("--{} <{}>", self.name, self.value_name),
        }
    }

    fn kind_name(&self) -> &'static str {
        match self.kind {
            FlagKind::String => "string",
            FlagKind::Boolean => "boolean",
            FlagKind::Integer => "integer",
        }
    }
}

pub struct Positional {
    pub name: &'static str,
    pub help: &'static str,
    pub required: bool,
    /// Takes every remaining word, joined by spaces.
    pub rest: bool,
    /// The rest words are a command line: with several, a word the shell had
    /// to quote is quoted again.
    pub shell_words: bool,
    /// `-` as its whole value reads it from standard input.
    pub stdin: bool,
}

impl Positional {
    fn usage(&self) -> String {
        let inner = if self.rest { format!("{}...", self.name) } else { self.name.to_string() };
        if self.required {
            format!("<{inner}>")
        } else {
            format!("[{inner}]")
        }
    }
}

pub struct Command {
    /// Dotted id; its words are what is typed (`run.start` is `run start`).
    pub id: &'static str,
    pub summary: &'static str,
    pub description: &'static str,
    pub positionals: &'static [Positional],
    /// With `--wait` when [wait_flag].
    pub flags: &'static [Flag],
    pub examples: &'static [&'static str],
    pub wait_flag: bool,
    /// Waits on an agent's turn: always with no `--wait` switch, else when it
    /// is on. Then the default wait is `LONG_WAIT_MS`.
    pub long_wait: bool,
}

impl Command {
    fn words(&self) -> Vec<&'static str> {
        self.id.split('.').collect()
    }

    fn group(&self) -> &'static str {
        let words = self.words();
        if words.len() > 1 {
            words[0]
        } else {
            ""
        }
    }

    fn usage(&self) -> String {
        let mut parts = vec![format!("slatectl {}", self.words().join(" "))];
        parts.extend(self.positionals.iter().map(Positional::usage));
        if !self.flags.is_empty() {
            parts.push("[flags]".into());
        }
        parts.join(" ")
    }

    fn to_json(&self) -> Value {
        let mut map = Map::new();
        map.insert("id".into(), self.id.into());
        map.insert("usage".into(), self.usage().into());
        map.insert("summary".into(), self.summary.into());
        if !self.description.is_empty() {
            map.insert("description".into(), self.description.into());
        }
        let positionals: Vec<Value> = self
            .positionals
            .iter()
            .map(|p| {
                let mut one = Map::new();
                one.insert("name".into(), p.name.into());
                one.insert("help".into(), p.help.into());
                one.insert("required".into(), p.required.into());
                if p.rest {
                    one.insert("rest".into(), true.into());
                }
                Value::Object(one)
            })
            .collect();
        map.insert("positionals".into(), positionals.into());
        let flags: Vec<Value> = self.flags.iter().map(|f| json!({"name": f.name, "help": f.help, "type": f.kind_name()})).collect();
        map.insert("flags".into(), flags.into());
        if !self.examples.is_empty() {
            map.insert("examples".into(), json!(self.examples));
        }
        Value::Object(map)
    }
}

/// Exit code for a usage error (bad flag, unknown command).
const USAGE_EXIT: i32 = 2;

/// How the workspace answered; `as_str` is the wire name.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Status {
    Ok,
    NotFound,
    Invalid,
    Unavailable,
    Failed,
    /// Nothing answered in time. Only this side makes it.
    Timeout,
    /// A thread wait ended with the agent waiting on the operator.
    Waiting,
}

impl Status {
    const ALL: [Status; 7] = [Status::Ok, Status::NotFound, Status::Invalid, Status::Unavailable, Status::Failed, Status::Timeout, Status::Waiting];

    fn as_str(self) -> &'static str {
        match self {
            Status::Ok => "ok",
            Status::NotFound => "notFound",
            Status::Invalid => "invalid",
            Status::Unavailable => "unavailable",
            Status::Failed => "failed",
            Status::Timeout => "timeout",
            Status::Waiting => "waiting",
        }
    }

    fn from_wire(value: Option<&Value>) -> Status {
        let name = value.and_then(Value::as_str);
        Status::ALL.into_iter().find(|s| Some(s.as_str()) == name).unwrap_or(Status::Failed)
    }

    /// 0 ok, 1 refused or failed, 2 waiting on the operator (also usage),
    /// 3 no answer.
    fn exit_code(self) -> i32 {
        match self {
            Status::Ok => 0,
            Status::Waiting => 2,
            Status::Timeout => 3,
            _ => 1,
        }
    }
}

struct UsageError {
    message: String,
    spec: Option<&'static Command>,
    group: Option<String>,
}

impl UsageError {
    fn plain(message: String) -> Self {
        UsageError { message, spec: None, group: None }
    }

    fn of(spec: &'static Command, message: String) -> Self {
        UsageError { message, spec: Some(spec), group: None }
    }
}

struct Invocation {
    spec: &'static Command,
    args: Map<String, Value>,
    json: bool,
    timeout_seconds: Option<i64>,
}

impl Invocation {
    /// How long to wait for the workspace; `--wait` adds headroom so the
    /// workspace is the one to report "not up yet".
    fn timeout_ms(&self) -> i64 {
        if let Some(seconds) = self.timeout_seconds {
            return seconds.saturating_mul(1000);
        }
        if self.spec.wait_flag {
            let wait = self.args.get("wait").and_then(Value::as_i64).unwrap_or(60);
            return wait.saturating_add(15).saturating_mul(1000);
        }
        if self.spec.long_wait && (self.args.get("wait") == Some(&Value::Bool(true)) || !self.spec.flags.iter().any(|f| f.name == "wait")) {
            return LONG_WAIT_MS as i64;
        }
        30_000
    }
}

enum Parse {
    Command(Invocation),
    Help { spec: Option<&'static Command>, group: Option<String>, json: bool },
}

fn match_command(words: &[String]) -> Option<(&'static Command, usize)> {
    // Longest match first, so `run start` beats a future `run`.
    for n in (1..=words.len()).rev() {
        let id = words[..n].join(".");
        if let Some(spec) = CATALOG.iter().find(|c| c.id == id) {
            return Some((spec, n));
        }
    }
    None
}

fn is_group(word: &str) -> bool {
    CATALOG.iter().any(|c| c.group() == word)
}

/// An integer parse: a sign, then decimal digits or `0x` hex.
fn parse_int(raw: &str) -> Option<i64> {
    let text = raw.trim();
    let (negative, digits) = match text.strip_prefix('-') {
        Some(rest) => (true, rest),
        None => (false, text.strip_prefix('+').unwrap_or(text)),
    };
    let hex = digits.strip_prefix("0x").or_else(|| digits.strip_prefix("0X"));
    let value = match hex {
        Some(hex) if !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit()) => i64::from_str_radix(hex, 16).ok()?,
        Some(_) => return None,
        None if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) => digits.parse::<i64>().ok()?,
        None => return None,
    };
    Some(if negative { -value } else { value })
}

/// [word] as one argument on a command line, quoted only when needed.
fn quote_shell_word(word: &str) -> String {
    let special = |c: char| c.is_whitespace() || "\"'`$&|<>()^;*?".contains(c);
    if !word.is_empty() && !word.chars().any(special) {
        return word.to_string();
    }
    if cfg!(windows) {
        return format!("\"{}\"", word.replace('"', "\\\""));
    }
    format!("'{}'", word.replace('\'', "'\\''"))
}

/// Parses [argv] (everything after `slatectl`) against the catalog.
fn parse_args(argv: &[String]) -> Result<Parse, UsageError> {
    let json = argv.iter().any(|a| a == "--json");
    let leading = argv.iter().take_while(|a| !a.starts_with('-')).count();
    let words = &argv[..leading];
    let wants_help = argv.iter().any(|a| a == "--help" || a == "-h");
    let unknown = |words: &[String]| format!("Unknown command \"{}\".", words.join(" "));

    if words.is_empty() {
        return Ok(Parse::Help { spec: None, group: None, json });
    }
    if words[0] == "help" {
        let rest = &words[1..];
        if rest.is_empty() {
            return Ok(Parse::Help { spec: None, group: None, json });
        }
        if let Some((spec, _)) = match_command(rest) {
            return Ok(Parse::Help { spec: Some(spec), group: None, json });
        }
        if is_group(&rest[0]) {
            return Ok(Parse::Help { spec: None, group: Some(rest[0].clone()), json });
        }
        return Err(UsageError::plain(unknown(rest)));
    }

    let Some((spec, consumed)) = match_command(words) else {
        if is_group(&words[0]) {
            if words.len() == 1 || wants_help {
                return Ok(Parse::Help { spec: None, group: Some(words[0].clone()), json });
            }
            return Err(UsageError { message: unknown(words), spec: None, group: Some(words[0].clone()) });
        }
        return Err(UsageError::plain(unknown(words)));
    };
    if wants_help {
        return Ok(Parse::Help { spec: Some(spec), group: None, json });
    }

    let mut positional_words: Vec<String> = words[consumed..].to_vec();
    let tokens = &argv[leading..];
    let mut args = Map::new();
    let mut timeout = None;
    let own = |name: &str| spec.flags.iter().find(|f| f.name == name);
    let global = |name: &str| GLOBAL_FLAGS.iter().find(|f| f.name == name);
    // A command ending in a rest positional keeps unknown flags as part of
    // that text.
    let takes_rest = spec.positionals.last().is_some_and(|p| p.rest);

    // Flags and positionals interleave: `slatectl run exec npm run dev --open`.
    let mut j = 0;
    while j < tokens.len() {
        let token = &tokens[j];
        if token == "--" {
            positional_words.extend_from_slice(&tokens[j + 1..]);
            break;
        }
        if !token.starts_with('-') || token == "-" {
            positional_words.push(token.clone());
            j += 1;
            continue;
        }
        let name: String;
        let mut inline: Option<String> = None;
        if let Some(body) = token.strip_prefix("--") {
            match body.split_once('=') {
                Some((before, after)) => {
                    name = before.to_string();
                    inline = Some(after.to_string());
                }
                None => name = body.to_string(),
            }
        } else {
            let short = &token[1..];
            match spec.flags.iter().find(|f| f.short == Some(short)) {
                Some(flag) => name = flag.name.to_string(),
                None if short == "h" => name = "help".to_string(),
                None if takes_rest => {
                    positional_words.push(token.clone());
                    j += 1;
                    continue;
                }
                None => {
                    return Err(UsageError::of(spec, format!("Unknown flag \"{token}\".")));
                }
            }
        }
        // Flags that reached us as one word ("--parent t-1 --model haiku"): a shell
        // that did not split a variable, as zsh does not split an unquoted $FLAGS.
        // Read as text they would vanish into a rest positional, silently.
        if let Some((first, _)) = name.split_once(char::is_whitespace) {
            if own(first).or_else(|| global(first)).is_some() {
                return Err(UsageError::of(
                    spec,
                    format!(
                        "\"{token}\" reached slatectl as one word, so none of it was read. Pass each flag and its value as words of their own: written out, or from an array (zsh does not split an unquoted $VAR)."
                    ),
                ));
            }
        }
        let Some(flag) = own(&name).or_else(|| global(&name)) else {
            if takes_rest {
                positional_words.push(token.clone());
                j += 1;
                continue;
            }
            return Err(UsageError::of(spec, format!("Unknown flag \"--{name}\".")));
        };
        let value: Value;
        if flag.kind == FlagKind::Boolean {
            value = match inline.as_deref() {
                None => true,
                Some(text) => !(text == "false" || text == "0"),
            }
            .into();
            j += 1;
        } else {
            let raw = match &inline {
                Some(text) => text.clone(),
                None => match tokens.get(j + 1) {
                    Some(next) => next.clone(),
                    None => {
                        return Err(UsageError::of(spec, format!("--{name} needs a value.")));
                    }
                },
            };
            j += if inline.is_none() { 2 } else { 1 };
            if flag.kind == FlagKind::Integer {
                let Some(n) = parse_int(&raw) else {
                    return Err(UsageError::of(spec, format!("--{name} needs a number, not \"{raw}\".")));
                };
                value = n.into();
            } else {
                value = raw.into();
            }
        }
        if global(&name).is_some() && own(&name).is_none() {
            if name == "timeout" {
                timeout = value.as_i64();
            }
            continue;
        }
        if flag.repeatable {
            match args.entry(name).or_insert_with(|| Value::Array(Vec::new())) {
                Value::Array(list) => list.push(value),
                other => *other = Value::Array(vec![value]),
            }
            continue;
        }
        args.insert(name, value);
    }

    let mut k = 0;
    for p in spec.positionals {
        if p.rest {
            let rest = &positional_words[k.min(positional_words.len())..];
            k = positional_words.len();
            if rest.is_empty() {
                if p.required {
                    return Err(UsageError::of(spec, format!("Missing <{}>.", p.name)));
                }
                continue;
            }
            let text =
                if p.shell_words && rest.len() > 1 { rest.iter().map(|w| quote_shell_word(w)).collect::<Vec<_>>().join(" ") } else { rest.join(" ") };
            args.insert(p.name.into(), text.into());
            continue;
        }
        if k >= positional_words.len() {
            if p.required {
                return Err(UsageError::of(spec, format!("Missing <{}>.", p.name)));
            }
            continue;
        }
        args.insert(p.name.into(), positional_words[k].clone().into());
        k += 1;
    }
    if k < positional_words.len() {
        return Err(UsageError::of(spec, format!("Unexpected \"{}\".", positional_words[k..].join(" "))));
    }

    Ok(Parse::Command(Invocation { spec, args, json, timeout_seconds: timeout }))
}

fn overview_help() -> String {
    let mut out = String::from(
        "slatectl - run dev servers through CommandSlate.\n\n\
         Usage: slatectl <command> [args] [--json]\n\n\
         Commands:\n",
    );
    let width = CATALOG.iter().map(|c| c.words().join(" ").len()).max().unwrap_or(0);
    for c in CATALOG {
        let words = c.words().join(" ");
        out.push_str(&format!("  {words:<width$}  {}\n", c.summary));
    }
    out.push_str(
        "\nEvery command takes --json for a machine-readable answer.\n\
         Exit codes: 0 ok, 1 refused or failed, 2 bad usage, 3 no answer\n\
         (CommandSlate is closed: open it and try again).\n\n\
         Runs: add --open only to the run that serves a UI; an API, worker or\n\
         watcher stays in a terminal. Reuse a run `run list` shows. \"Did not\n\
         start\" means the run could not open: try once more, then say so. A run\n\
         waiting for input (a password) is typed into beside the chat. An idle\n\
         agent run stops by itself (Settings > Terminal), and every run stops\n\
         when its thread is merged, archived or deleted. Stop one with\n\
         `run stop` when asked, to restart it, or when memory runs low.\n\
         Not on PATH: use $COMMANDSLATE_CLI.\n\n\
         More: slatectl help <command>\n",
    );
    out
}

fn group_help(group: &str) -> String {
    let mut out = format!("slatectl {group} - commands:\n\n");
    for c in CATALOG.iter().filter(|c| c.group() == group) {
        out.push_str(&format!("  {}\n      {}\n", c.usage(), c.summary));
    }
    out
}

fn wrap(text: &str, width: usize) -> String {
    let mut out = String::new();
    let mut line = String::new();
    for word in text.split_whitespace() {
        if line.is_empty() {
            line.push_str(word);
        } else if line.len() + 1 + word.len() > width {
            out.push_str(&line);
            out.push('\n');
            line = word.to_string();
        } else {
            line.push(' ');
            line.push_str(word);
        }
    }
    out.push_str(&line);
    out
}

fn command_help(spec: &Command) -> String {
    let mut out = format!("{}\n\n{}\n", spec.usage(), spec.summary);
    if !spec.description.is_empty() {
        out.push_str(&format!("\n{}\n", wrap(spec.description, 78)));
    }
    if !spec.positionals.is_empty() {
        out.push_str("\nArguments:\n");
        for p in spec.positionals {
            out.push_str(&format!("  {:<20} {}\n", p.usage(), p.help));
        }
    }
    out.push_str("\nFlags:\n");
    for f in spec.flags.iter().chain(GLOBAL_FLAGS) {
        out.push_str(&format!("  {:<24} {}\n", f.usage(), f.help));
    }
    if !spec.examples.is_empty() {
        out.push_str("\nExamples:\n");
        for e in spec.examples {
            out.push_str(&format!("  {e}\n"));
        }
    }
    out
}

// A pipe nobody reads must not turn an answer into a panic.
fn out(text: &str) {
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(text.as_bytes());
    let _ = stdout.flush();
}

fn err(text: &str) {
    let mut stderr = std::io::stderr().lock();
    let _ = stderr.write_all(text.as_bytes());
    let _ = stderr.flush();
}

fn env(name: &str) -> Option<String> {
    let value = std::env::var_os(name)?.to_string_lossy().trim().to_string();
    (!value.is_empty()).then_some(value)
}

/// Runs the CLI on [argv] (everything after `cli`). Returns the exit code.
pub fn run(argv: &[String]) -> i32 {
    // The operator's own, about this computer and no workspace: kept out of
    // the catalog the agents read, and its one question takes a typed answer.
    if argv.first().map(String::as_str) == Some("share") {
        return crate::lan_cli::main(&argv[1..]);
    }
    let parsed = match parse_args(argv) {
        Ok(parsed) => parsed,
        Err(e) => {
            err(&format!("slatectl: {}\n", e.message));
            if let Some(spec) = e.spec {
                err(&format!("Usage: {}\nSee: slatectl help {}\n", spec.usage(), spec.words().join(" ")));
            } else if let Some(group) = e.group {
                err(&group_help(&group));
            } else {
                err("See: slatectl help\n");
            }
            return USAGE_EXIT;
        }
    };
    match parsed {
        Parse::Help { spec, group, json } => {
            if json {
                let commands: Vec<Value> = match spec {
                    Some(spec) => vec![spec.to_json()],
                    None => CATALOG.iter().filter(|c| group.as_deref().is_none_or(|g| c.group() == g)).map(Command::to_json).collect(),
                };
                out(&format!("{}\n", dart_json_indented(&json!({ "commands": commands }))));
            } else if let Some(spec) = spec {
                out(&command_help(spec));
            } else if let Some(group) = group {
                out(&group_help(&group));
            } else {
                out(&overview_help());
            }
            0
        }
        Parse::Command(invocation) => {
            let cwd = std::env::current_dir().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
            send(&invocation, &cwd)
        }
    }
}

/// Tells the engine serving [workspace_dir] that a request was just filed, so
/// it is read now and not at the pane's next poll.
fn nudge(workspace_dir: Option<&str>) {
    let of_workspace = || Some(crate::db::place_of(Path::new(workspace_dir?)).0.to_string_lossy().into_owned());
    if let Some(data_root) = env(DATA_DIR_ENV).or_else(of_workspace) {
        crate::client::nudge_panes(&data_root);
    }
}

/// Whether the engine answers for the workspace: it heartbeats its lease
/// while it serves the chats it runs there.
fn app_attached(workspace_dir: &str) -> bool {
    let dir = workspace_dir.trim_end_matches(['/', '\\']);
    let Ok(raw) = fs::read_to_string(format!("{dir}/{}", crate::cli_host::LEASE)) else {
        return false;
    };
    let first = raw.split('\n').next().unwrap_or_default().trim();
    dart_parse_micros(first).is_some_and(|seen| now_micros() - seen <= LEASE_TTL_MS as i64 * 1000)
}

/// [data_root]'s workspace list, from its store when it has one; never
/// makes a store.
fn listed_workspaces(data_root: &Path) -> Vec<Value> {
    crate::db::open_existing(data_root).and_then(|db| crate::db::read_workspaces(&db).ok()).unwrap_or_default()
}

fn send(invocation: &Invocation, cwd: &str) -> i32 {
    let fail = |status: Status, message: &str| -> i32 {
        if invocation.json {
            out(&format!(
                "{}\n",
                dart_json(&json!({
                    "ok": false,
                    "status": status.as_str(),
                    "message": message,
                }))
            ));
        } else {
            err(&format!("slatectl: {message}\n"));
        }
        status.exit_code()
    };

    let mut pane_dir = env(PANE_DIR_ENV);
    let mut root = env(ROOT_DIR_ENV);
    // A chat's own pane is how the engine knows which thread asked, so a
    // chat's thread command never goes through another workspace's.
    if ENGINE_GROUPS.contains(&invocation.spec.group()) && pane_dir.is_none() {
        // Threads span workspaces: any open one carries the request.
        let Some(open) = thread_workspace(cwd, root.as_deref()) else {
            return fail(Status::Unavailable, APP_NOT_OPEN);
        };
        if root.as_deref() != Some(open.as_str()) {
            pane_dir = Some(Path::new(&open).join("panes").join(SHELL_PANE_ID).to_string_lossy().into_owned());
            root = Some(open);
        }
    }
    let mut args = invocation.args.clone();
    for p in invocation.spec.positionals {
        if p.stdin && args.get(p.name).and_then(Value::as_str) == Some("-") {
            let mut text = String::new();
            if let Err(e) = std::io::Read::read_to_string(&mut std::io::stdin(), &mut text) {
                return fail(Status::Failed, &format!("Could not read standard input: {e}"));
            }
            args.insert(p.name.into(), text.into());
        }
    }
    if pane_dir.is_none() {
        // A plain terminal: the workspace is the one this directory is in.
        let Some(found) = locate_workspace(cwd) else {
            return fail(
                Status::Unavailable,
                "This directory is in no CommandSlate workspace. cd into one of its \
                 repos, or run this from an agent pane on the board.",
            );
        };
        pane_dir = Some(Path::new(&found).join("panes").join(SHELL_PANE_ID).to_string_lossy().into_owned());
        root = Some(found);
    }
    let pane_dir = pane_dir.unwrap_or_default();
    if root.as_deref().is_some_and(|root| !app_attached(root)) {
        return fail(
            Status::Timeout,
            "CommandSlate is not open on this board right now, so nothing can act \
             on the command.",
        );
    }

    let channel = Channel::new(&pane_dir);
    let request_id = new_request_id();
    let timeout_ms = invocation.timeout_ms();
    let mut request = Map::new();
    request.insert("requestId".into(), request_id.clone().into());
    request.insert("command".into(), invocation.spec.id.into());
    request.insert("args".into(), Value::Object(args));
    request.insert("cwd".into(), cwd.into());
    request.insert("requestedAt".into(), iso8601_now().into());
    request.insert("timeoutMs".into(), timeout_ms.into());
    if let Err(e) = channel.submit(&request_id, &dart_json(&Value::Object(request))) {
        return fail(Status::Failed, &format!("Could not file the request: {e}"));
    }
    nudge(root.as_deref());
    let response = channel.await_response(&request_id, timeout_ms);
    if invocation.json {
        let mut body = Map::new();
        body.insert("requestId".into(), response.request_id.clone().into());
        body.insert("ok".into(), (response.status == Status::Ok).into());
        body.insert("status".into(), response.status.as_str().into());
        body.insert("message".into(), response.text.clone().into());
        body.insert("data".into(), Value::Object(response.data.clone()));
        out(&format!("{}\n", dart_json_indented(&Value::Object(body))));
    } else if response.status == Status::Ok || response.status == Status::Waiting {
        if !response.text.is_empty() {
            out(&format!("{}\n", response.text));
        }
    } else {
        err(&format!("slatectl: {}\n", response.text));
    }
    response.status.exit_code()
}

/// One request through [pane_dir]'s channel, as `slatectl` files it, for a
/// caller in this process (the agents' run tools): its status as the wire
/// words it, its text and its data.
pub(crate) fn ask(
    data_root: &Path,
    pane_dir: &str,
    command: &str,
    args: Map<String, Value>,
    cwd: &str,
    timeout_ms: i64,
) -> (&'static str, String, Map<String, Value>) {
    let channel = Channel::new(pane_dir);
    let request_id = new_request_id();
    let request = json!({
        "requestId": request_id,
        "command": command,
        "args": Value::Object(args),
        "cwd": cwd,
        "requestedAt": iso8601_now(),
        "timeoutMs": timeout_ms,
    });
    if let Err(e) = channel.submit(&request_id, &dart_json(&request)) {
        return ("failed", format!("Could not file the request: {e}"), Map::new());
    }
    crate::client::nudge_panes(&data_root.to_string_lossy());
    let response = channel.await_response(&request_id, timeout_ms);
    (response.status.as_str(), response.text, response.data)
}

/// A fresh request id: unique across processes and safe as a file name.
fn new_request_id() -> String {
    use std::hash::{BuildHasher, Hasher};
    // A per-process random key: no generator to seed, and no two processes
    // started in one microsecond share it.
    let salt = std::collections::hash_map::RandomState::new().build_hasher().finish() as u32;
    format!("c{}-{}-{}", radix36(now_micros().max(0) as u64), std::process::id(), radix36(u64::from(salt)),)
}

struct Response {
    request_id: String,
    status: Status,
    text: String,
    data: Map<String, Value>,
}

impl Response {
    fn timeout(request_id: &str, text: String) -> Response {
        Response { request_id: request_id.to_string(), status: Status::Timeout, text, data: Map::new() }
    }

    /// Null for a file that is not an answer, or is still being written.
    fn decode(body: &str) -> Option<Response> {
        let raw: Value = serde_json::from_str(body).ok()?;
        let raw = raw.as_object()?;
        let request_id = raw.get("requestId")?.as_str()?;
        if request_id.is_empty() {
            return None;
        }
        let text = match raw.get("message") {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(text)) => text.clone(),
            Some(_) => return None,
        };
        Some(Response {
            request_id: request_id.to_string(),
            status: Status::from_wire(raw.get("status")),
            text,
            data: raw.get("data").and_then(Value::as_object).cloned().unwrap_or_default(),
        })
    }
}

/// How long to sleep before the next look for an answer, [waited] in: an
/// eighth of the wait so far, so a quick answer is seen quickly and a slow
/// one costs few looks. The first looks are a millisecond apart because the
/// OS can stretch a sleep several times over for a process an agent runs
/// (macOS made 20 ms into 90).
fn poll_after(waited: Duration) -> Duration {
    if waited >= Duration::from_millis(FAST_POLL_FOR_MS) {
        return Duration::from_millis(SLOW_POLL_MS);
    }
    (waited / 8).clamp(Duration::from_millis(FIRST_POLL_MS), Duration::from_millis(POLL_MS))
}

/// One pane's request and answer directory, and the round trip over it.
struct Channel {
    pane_dir: String,
    dir: PathBuf,
}

impl Channel {
    fn new(pane_dir: &str) -> Channel {
        Channel { pane_dir: pane_dir.to_string(), dir: PathBuf::from(format!("{pane_dir}{}{DIR_NAME}", std::path::MAIN_SEPARATOR)) }
    }

    fn file(&self, request_id: &str, suffix: &str) -> PathBuf {
        self.dir.join(format!("{request_id}{suffix}"))
    }

    /// Files the request through a temp file and a rename, so the workspace
    /// never reads half of one.
    fn submit(&self, request_id: &str, body: &str) -> std::io::Result<()> {
        fs::create_dir_all(&self.dir)?;
        let file = self.file(request_id, REQUEST_SUFFIX);
        let tmp = PathBuf::from(format!("{}.tmp-{}-0", file.to_string_lossy(), std::process::id()));
        {
            let mut handle = fs::File::create(&tmp)?;
            handle.write_all(body.as_bytes())?;
            handle.sync_all()?;
        }
        if let Err(e) = fs::rename(&tmp, &file) {
            // Windows can refuse a rename over an existing file.
            if !tmp.exists() {
                return Err(e);
            }
            if file.exists() {
                fs::remove_file(&file)?;
            }
            fs::rename(&tmp, &file)?;
        }
        Ok(())
    }

    /// Waits for the answer, consuming it. Withdraws the request if the
    /// workspace has not taken it within the ack timeout, or on timeout.
    fn await_response(&self, request_id: &str, timeout_ms: i64) -> Response {
        let started = Instant::now();
        let timeout = Duration::from_millis(timeout_ms.max(0) as u64);
        let ack_timeout = Duration::from_millis(ACK_TIMEOUT_MS);
        let file = self.file(request_id, RESULT_SUFFIX);
        let ack = self.file(request_id, ACK_SUFFIX);
        let seconds = timeout_ms / 1000;
        let mut accepted = false;
        let response = loop {
            if started.elapsed() >= timeout {
                self.withdraw(request_id);
                break Response::timeout(
                    request_id,
                    if accepted || ack.exists() {
                        format!(
                            "CommandSlate took the request but did not answer within \
                             {seconds}s. It may still be working on it."
                        )
                    } else {
                        format!(
                            "No answer from CommandSlate in {seconds}s. Is the \
                             app open on the board this pane belongs to?"
                        )
                    },
                );
            }
            let read = fs::read_to_string(&file).ok().and_then(|body| Response::decode(&body));
            if let Some(response) = read.filter(|r| r.request_id == request_id) {
                // Another reader may have taken the file first.
                let _ = fs::remove_file(&file);
                break response;
            }
            let waited = started.elapsed();
            if !accepted && waited >= ack_timeout && ack_timeout < timeout {
                accepted = ack.exists() || file.exists();
                // Withdrawing is a claim too: if the workspace just took it,
                // the claim fails.
                if !accepted && self.withdraw(request_id) {
                    break Response::timeout(
                        request_id,
                        format!(
                            "CommandSlate did not pick up the request within \
                             {}s, so nothing was done. The app is open, \
                             but nothing is reading this pane's requests ({}). Try \
                             again; if it keeps happening, use the tray's 'Restart MCP \
                             Service'.",
                            ACK_TIMEOUT_MS / 1000,
                            self.pane_dir
                        ),
                    );
                }
                accepted = true;
            }
            std::thread::sleep(poll_after(waited));
        };
        // The ack is a marker only.
        let _ = fs::remove_file(&ack);
        response
    }

    /// Takes the request back before the workspace has seen it, claiming it
    /// as the workspace does: an exclusive create of the ack. False when the
    /// workspace had already taken it.
    fn withdraw(&self, request_id: &str) -> bool {
        let mark = self.file(request_id, ACK_SUFFIX);
        let claimed = fs::OpenOptions::new().write(true).create_new(true).open(&mark).is_ok();
        if !claimed {
            return false;
        }
        let _ = fs::remove_file(self.file(request_id, REQUEST_SUFFIX));
        let _ = fs::remove_file(&mark);
        true
    }
}

/// Every data root a running CommandSlate could use: the override alone,
/// else release then debug. Creates nothing.
fn candidate_data_roots() -> Vec<PathBuf> {
    if let Some(root) = env(DATA_DIR_ENV) {
        return vec![PathBuf::from(root)];
    }
    let cwd = || std::env::current_dir().unwrap_or_default();
    let base = if cfg!(windows) {
        env("APPDATA").map(PathBuf::from).unwrap_or_else(cwd)
    } else if cfg!(target_os = "macos") {
        env("HOME").map(|home| Path::new(&home).join("Library").join("Application Support")).unwrap_or_else(cwd)
    } else {
        env("XDG_DATA_HOME").map(PathBuf::from).or_else(|| env("HOME").map(|home| Path::new(&home).join(".local").join("share"))).unwrap_or_else(cwd)
    };
    let release = base.join("commandslate");
    let debug = if !cfg!(windows) {
        base.join("commandslate-debug")
    } else {
        match env("USERPROFILE") {
            Some(profile) => Path::new(&profile).join("Documents").join("Development").join("commandslate"),
            None => release.clone(),
        }
    };
    if debug == release {
        vec![release]
    } else {
        vec![release, debug]
    }
}

/// `workspaces/` under [root], or a `boards/` an older build left unmoved.
fn workspaces_data_root(root: &Path) -> PathBuf {
    let current = root.join("workspaces");
    if current.exists() {
        return current;
    }
    let legacy = root.join("boards");
    let is_link = fs::symlink_metadata(&legacy).is_ok_and(|m| m.file_type().is_symlink());
    if !is_link && legacy.is_dir() {
        return legacy;
    }
    current
}

/// [path] with `.` and `..` resolved by name, as a list of parts.
fn normal_parts(path: &str) -> Vec<String> {
    let mut parts: Vec<String> = Vec::new();
    for component in Path::new(path).components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.last().is_some_and(|p| p != "/" && p != "..") {
                    parts.pop();
                } else {
                    parts.push("..".into());
                }
            }
            Component::RootDir => parts.push("/".into()),
            other => {
                let part = other.as_os_str().to_string_lossy().into_owned();
                // Windows names compare without case.
                parts.push(if cfg!(windows) { part.to_lowercase() } else { part });
            }
        }
    }
    parts
}

/// Whether [cwd] is [path] or inside it.
fn holds(path: &str, cwd: &str) -> bool {
    let (outer, inner) = (normal_parts(path), normal_parts(cwd));
    !outer.is_empty() && inner.len() >= outer.len() && inner[..outer.len()] == outer[..]
}

/// Every worktree path in the workspace's thread records.
fn thread_worktree_paths(workspace_dir: &Path) -> Vec<String> {
    fn walk(node: &Value, found: &mut Vec<String>) {
        match node {
            Value::Object(map) => {
                if let Some(Value::Array(worktrees)) = map.get("worktrees") {
                    for worktree in worktrees {
                        if let Some(path) = worktree.get("path").and_then(Value::as_str) {
                            found.push(path.to_string());
                        }
                    }
                }
                map.values().for_each(|v| walk(v, found));
            }
            Value::Array(list) => list.iter().for_each(|v| walk(v, found)),
            _ => {}
        }
    }
    let mut found = Vec::new();
    let (root, workspace) = crate::db::place_of(workspace_dir);
    if let Some(threads) = crate::db::open_existing(&root).and_then(|db| crate::db::read_threads(&db, &workspace).ok()) {
        walk(&Value::Array(threads), &mut found);
    }
    found
}

/// The workspace a thread command goes through - [root]
/// (the pane's) when a window watches it, else the one [cwd] is in when
/// watched, else any watched one. None when CommandSlate is not open.
fn thread_workspace(cwd: &str, root: Option<&str>) -> Option<String> {
    if let Some(root) = root.filter(|r| app_attached(r)) {
        return Some(root.to_string());
    }
    if let Some(here) = locate_workspace(cwd).filter(|d| app_attached(d)) {
        return Some(here);
    }
    for data_root in candidate_data_roots() {
        for entry in &listed_workspaces(&data_root) {
            let Some(dir_name) = entry.get("boardDirName").and_then(Value::as_str).filter(|name| !name.is_empty()) else {
                continue;
            };
            let dir = workspaces_data_root(&data_root).join(dir_name).to_string_lossy().into_owned();
            if app_attached(&dir) {
                return Some(dir);
            }
        }
    }
    None
}

/// The dir of the workspace [cwd] belongs to: the one whose root, folders or
/// thread worktrees hold it. An open workspace beats a closed one, then the
/// most specific match wins.
fn locate_workspace(cwd: &str) -> Option<String> {
    // (attached, depth, dir)
    let mut matches: Vec<(bool, usize, String)> = Vec::new();
    for root in candidate_data_roots() {
        for entry in &listed_workspaces(&root) {
            let Some(dir_name) = entry.get("boardDirName").and_then(Value::as_str).filter(|name| !name.is_empty()) else {
                continue;
            };
            let workspace_dir = workspaces_data_root(&root).join(dir_name);
            let deepest =
                |paths: &[String]| paths.iter().filter(|path| !path.is_empty() && holds(path, cwd)).map(|path| path.encode_utf16().count()).max();
            let mut own: Vec<String> = Vec::new();
            if let Some(root) = entry.get("root").and_then(Value::as_str) {
                own.push(root.to_string());
            }
            if let Some(Value::Array(folders)) = entry.get("folders") {
                own.extend(folders.iter().filter_map(Value::as_str).map(String::from));
            }
            // Only a directory outside the workspace's folders needs the
            // thread list read.
            let Some(depth) = deepest(&own).or_else(|| deepest(&thread_worktree_paths(&workspace_dir))) else {
                continue;
            };
            let dir = workspace_dir.to_string_lossy().into_owned();
            matches.push((app_attached(&dir), depth, dir));
        }
    }
    matches.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    matches.into_iter().next().map(|m| m.2)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(words: &[&str]) -> Vec<String> {
        words.iter().map(|w| w.to_string()).collect()
    }

    #[test]
    fn flags_glued_into_one_word_are_refused_not_read_as_text() {
        let glued = argv(&["thread", "start", ".", "Add tests", "--parent t-1 --provider claude --model haiku"]);
        let Err(refused) = parse_args(&glued) else { panic!("glued flags were read as message text") };
        assert!(refused.message.contains("one word"), "{}", refused.message);
    }

    #[test]
    fn flags_as_words_of_their_own_still_parse() {
        let split = argv(&["thread", "start", ".", "Add tests", "--parent", "t-1", "--provider", "claude"]);
        let Ok(Parse::Command(call)) = parse_args(&split) else { panic!("split flags did not parse") };
        assert_eq!(call.args.get("parent").and_then(Value::as_str), Some("t-1"));
    }

    #[test]
    fn a_rest_message_may_still_hold_words_that_look_like_flags() {
        let text = argv(&["thread", "start", ".", "Explain", "--no-such thing"]);
        assert!(parse_args(&text).is_ok());
    }
}
