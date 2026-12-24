//! `slate`: a small coding agent for any OpenAI-compatible model. It takes
//! the options and speaks the `stream-json` lines of Claude Code that
//! CommandSlate uses, so it runs where `claude` does.

mod agent;
mod api;
mod mcp;
mod session;
mod tools;

use std::collections::{BTreeSet, HashMap, VecDeque};
use std::env;
use std::fs;
use std::io::{BufRead, IsTerminal, Read, Write};
use std::path::PathBuf;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde_json::{Value, json};

use agent::{Agent, Mode};
use api::Api;
use session::Session;
use tools::Tools;

const USAGE: &str = "Usage: slate -p \"what to do\" [options]
       slate models            the models it can use, as JSON

  --model <id>                 the first of `slate models` by default
  --effort <level>             sent as reasoning_effort, for a model that takes it
  --permission-mode <mode>     default, acceptEdits or bypassPermissions
  --resume <session id>        go on with a conversation
  --add-dir <dir>...           more folders to work in
  --tools <names>              only these of its own tools, \"\" for none at all
  --disallowedTools <names>    never these, MCP tools too
  --max-turns <n>              at most so many replies to one message
  --append-system-prompt <text>
  --mcp-config <file>          MCP servers, as for Claude Code
  --output-format <format>     text, json or stream-json
  --input-format <format>      text or stream-json

Settings are in ~/.slate/config.json: base_url, api_key, models, context_window.
";

/// Counts the stops: one ends the turns begun before it and none after.
#[derive(Clone, Default)]
pub struct Stop {
    count: Arc<AtomicU64>,
    at: u64,
}

impl Stop {
    pub fn hit(&self) -> bool {
        self.count.load(Ordering::SeqCst) > self.at
    }
}

/// A user's message, and the count of stops when it came.
pub struct In {
    at: u64,
    text: String,
}

/// What stdin brought: messages, and answers to what was asked.
#[derive(Clone, Default)]
pub struct Input {
    queue: Arc<Mutex<VecDeque<In>>>,
    came: Arc<Condvar>,
    answers: Arc<Mutex<HashMap<String, Value>>>,
    stops: Arc<AtomicU64>,
    ended: Arc<AtomicBool>,
}

impl Input {
    pub fn answer(&self, id: &str) -> Option<Value> {
        self.answers.lock().unwrap().remove(id)
    }

    pub fn closed(&self) -> bool {
        self.ended.load(Ordering::SeqCst)
    }

    /// Waits for the next turn; None once stdin ended and all is done.
    fn next(&self) -> Option<In> {
        let mut queue = self.queue.lock().unwrap();
        loop {
            if let Some(said) = queue.pop_front() {
                return Some(said);
            }
            if self.closed() {
                return None;
            }
            queue = self.came.wait(queue).unwrap();
        }
    }

    fn read(&self, line: &str, wire: &Wire) {
        let Ok(message) = serde_json::from_str::<Value>(line) else {
            return;
        };
        match message["type"].as_str() {
            Some("user") => {
                let said = In { at: self.stops.load(Ordering::SeqCst), text: agent::text_of(&message) };
                self.queue.lock().unwrap().push_back(said);
                self.came.notify_one();
            }
            Some("control_response") => {
                let mut response = message["response"].clone();
                if let Some(id) = response["request_id"].as_str().map(String::from) {
                    let answer = response["response"].take();
                    self.answers.lock().unwrap().insert(id, answer);
                }
            }
            Some("control_request") => {
                let mut response = json!({"subtype": "success", "request_id": message["request_id"]});
                match message["request"]["subtype"].as_str() {
                    Some("interrupt") => {
                        self.stops.fetch_add(1, Ordering::SeqCst);
                    }
                    Some("initialize") => {
                        response["response"] = json!({"commands": [
                            {"name": "compact", "description": "Summarise the conversation to make it shorter"},
                            {"name": "effort", "description": "Set how much the model reasons", "argumentHint": "<level>"},
                            {"name": "model", "description": "Use another model", "argumentHint": "<model>"},
                        ]});
                    }
                    other => {
                        response["subtype"] = json!("error");
                        response["error"] = json!(format!("slate has no {other:?} request"));
                    }
                }
                wire.line(json!({"type": "control_response", "response": response}));
            }
            _ => {}
        }
    }
}

/// Stdout, in the format asked for.
#[derive(Clone, Copy, Default)]
pub struct Wire {
    format: Format,
    pub partial: bool,
}

#[derive(Clone, Copy, Default, PartialEq)]
enum Format {
    #[default]
    Text,
    Json,
    Stream,
}

impl Wire {
    pub fn line(&self, line: Value) {
        let result = line["type"] == "result";
        let text = match self.format {
            Format::Stream => line.to_string(),
            Format::Json if result => line.to_string(),
            Format::Text if result && line["is_error"] == true => {
                eprintln!("slate: {}", line["result"].as_str().unwrap_or(""));
                return;
            }
            Format::Text if result => line["result"].as_str().unwrap_or("").to_string(),
            _ => return,
        };
        let mut out = std::io::stdout().lock();
        // Whoever read this is gone: so is the reason to go on.
        if writeln!(out, "{text}").and_then(|()| out.flush()).is_err() {
            std::process::exit(1);
        }
    }
}

#[derive(Default)]
struct Options {
    words: Vec<String>,
    values: HashMap<String, String>,
    dirs: Vec<PathBuf>,
    flags: Vec<String>,
}

/// Claude Code's options that take a value. Those we have no use for are
/// taken all the same, so its command lines work.
const VALUED: [&str; 14] = [
    "--model",
    "--permission-mode",
    "--permission-prompt-tool",
    "--resume",
    "--append-system-prompt",
    "--mcp-config",
    "--settings",
    "--output-format",
    "--input-format",
    "--tools",
    "--effort",
    "--max-turns",
    "--disallowedTools",
    "--setting-sources",
];
const FLAGS: [&str; 7] =
    ["-p", "--print", "--verbose", "--include-partial-messages", "--forward-subagent-text", "--strict-mcp-config", "--no-session-persistence"];

fn parse(args: &[String]) -> Result<Options, String> {
    let mut options = Options::default();
    let mut args = args.iter().peekable();
    while let Some(arg) = args.next() {
        let (name, inline) = match arg.split_once('=') {
            Some((name, value)) if name.starts_with("--") => (name, Some(value.to_string())),
            _ => (arg.as_str(), None),
        };
        if name == "--" {
            options.words.extend(args.by_ref().cloned());
        } else if name == "--add-dir" {
            options.dirs.extend(inline.map(PathBuf::from));
            while let Some(dir) = args.next_if(|a| !a.starts_with("--")) {
                options.dirs.push(dir.into());
            }
        } else if VALUED.contains(&name) {
            let value = inline.or_else(|| args.next().cloned());
            options.values.insert(name.into(), value.ok_or(format!("{name} needs a value"))?);
        } else if FLAGS.contains(&name) {
            options.flags.push(name.into());
        } else if name.starts_with('-') {
            return Err(format!("unknown option {name}\n\n{USAGE}"));
        } else {
            options.words.push(arg.clone());
        }
    }
    Ok(options)
}

/// The tool names in an option's [value].
fn names(value: &str) -> impl Iterator<Item = &str> {
    value.split([',', ' ']).filter(|name| !name.is_empty())
}

/// `~/.slate`, or `SLATE_HOME`.
fn slate_home() -> PathBuf {
    env::var_os("SLATE_HOME").map_or_else(|| env::home_dir().unwrap_or_default().join(".slate"), PathBuf::from)
}

struct Config {
    api: Api,
    models: Vec<String>,
    window: Option<u64>,
}

fn config() -> Result<Config, String> {
    let path = slate_home().join("config.json");
    let file: Value = match fs::read_to_string(&path) {
        Ok(text) => serde_json::from_str(&text).map_err(|e| format!("{} is not valid JSON: {e}", path.display()))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({}),
        Err(e) => return Err(format!("Could not read {}: {e}", path.display())),
    };
    let word = |variable: &str, key: &str| {
        let set = env::var(variable).ok().or_else(|| file[key].as_str().map(String::from));
        set.filter(|v| !v.is_empty())
    };
    let base = word("SLATE_BASE_URL", "base_url");
    Ok(Config {
        api: Api::new(base.as_deref().unwrap_or("http://localhost:11434/v1"), word("SLATE_API_KEY", "api_key")),
        models: file["models"].as_array().into_iter().flatten().filter_map(|m| m.as_str().map(String::from)).collect(),
        window: file["context_window"].as_u64(),
    })
}

fn run() -> Result<bool, String> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("--version" | "-v") => {
            println!("{} (Slate)", env!("CARGO_PKG_VERSION"));
            return Ok(true);
        }
        Some("--help" | "-h") => {
            print!("{USAGE}");
            return Ok(true);
        }
        Some("models") => {
            let config = config()?;
            let models = match config.models.is_empty() {
                true => config.api.models()?,
                false => config.models,
            };
            println!("{}", json!(models));
            return Ok(true);
        }
        _ => {}
    }
    let options = parse(&args)?;
    let value = |name: &str| options.values.get(name).map(String::as_str);
    let flag = |name: &str| options.flags.iter().any(|f| f == name);
    let wire = Wire {
        format: match value("--output-format") {
            None | Some("text") => Format::Text,
            Some("json") => Format::Json,
            Some("stream-json") => Format::Stream,
            Some(other) => return Err(format!("unknown output format {other}")),
        },
        partial: flag("--include-partial-messages"),
    };
    // A word that is no command of ours is not a request to work.
    if !flag("-p") && !flag("--print") {
        return Err(format!("-p is missing\n\n{USAGE}"));
    }
    let input = Input::default();
    if value("--input-format") == Some("stream-json") {
        let input = input.clone();
        // Read from the start, so an `initialize` is answered at once.
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                input.read(&line, &wire);
            }
            let _queue = input.queue.lock().unwrap();
            input.ended.store(true, Ordering::SeqCst);
            input.came.notify_one();
        });
    } else {
        let mut text = options.words.join(" ");
        if text.is_empty() && !std::io::stdin().is_terminal() {
            std::io::stdin().read_to_string(&mut text).map_err(|e| e.to_string())?;
        }
        if text.trim().is_empty() {
            return Err(format!("nothing to do\n\n{USAGE}"));
        }
        input.queue.lock().unwrap().push_back(In { at: 0, text });
        input.ended.store(true, Ordering::SeqCst);
    }

    let keep = !flag("--no-session-persistence");
    let home = slate_home();
    let session = match Session::open(keep.then_some(home.as_path()), value("--resume")) {
        Ok(session) => session,
        Err(why) => {
            // The words by which the caller knows to start a new one.
            wire.line(json!({
                "type": "result", "subtype": "error_during_execution", "is_error": true,
                "errors": [why], "result": why, "session_id": value("--resume"),
            }));
            return Ok(false);
        }
    };
    let config = config()?;
    let model = match (value("--model"), config.models.first()) {
        (Some(model), _) => model.to_string(),
        (None, Some(first)) => first.clone(),
        (None, None) => {
            let listed = config.api.models()?;
            let first = listed.into_iter().next();
            first.ok_or("The model's server lists no model. Install one, or name one with --model.")?
        }
    };
    let settings: Value = match value("--settings") {
        Some(text) => serde_json::from_str(text).map_err(|e| format!("--settings is not valid JSON: {e}"))?,
        None => json!({}),
    };
    let list = |at: &str| settings.pointer(at).and_then(Value::as_array).cloned().unwrap_or_default();
    let cwd = env::current_dir().map_err(|e| e.to_string())?;
    let tools = Tools::new(cwd, &options.dirs, agent::output_dir(&home, &session.id));
    let mut servers = Vec::new();
    let mut server_states = Vec::new();
    if let Some(file) = value("--mcp-config") {
        let text = fs::read_to_string(file).map_err(|e| format!("{file}: {e}"))?;
        let servers_file = serde_json::from_str(&text).map_err(|e| format!("{file}: {e}"))?;
        for (name, server) in mcp::connect(&servers_file) {
            let status = match server {
                Ok(server) => {
                    servers.push(Arc::new(server));
                    "connected"
                }
                Err(why) => {
                    eprintln!("slate: MCP server {name}: {why}");
                    "failed"
                }
            };
            server_states.push(json!({"name": name, "status": status}));
        }
    }
    let mut denied: BTreeSet<String> = list("/permissions/deny").iter().filter_map(|t| t.as_str().map(String::from)).collect();
    denied.extend(names(value("--disallowedTools").unwrap_or("")).map(String::from));
    if let Some(rule) = denied.iter().find(|rule| rule.contains('(')) {
        return Err(format!("{rule}: slate can only refuse a whole tool, by its name"));
    }
    let mut definitions = agent::tool_definitions(&servers);
    match value("--tools") {
        None | Some("default") => {}
        Some("") => definitions.clear(),
        Some(only) => {
            let own = tools::definitions();
            let own = own.iter().filter_map(|d| d["function"]["name"].as_str());
            denied.extend(own.filter(|name| !names(only).any(|n| n == *name)).map(String::from));
        }
    }
    definitions.retain(|d| !d["function"]["name"].as_str().is_some_and(|name| denied.contains(name)));
    let max_steps = match value("--max-turns") {
        Some(most) => Some(most.parse().map_err(|_| format!("--max-turns takes a number, not {most}"))?),
        None => None,
    };
    let mcp_millis = env::var("MCP_TOOL_TIMEOUT").ok().and_then(|t| t.parse().ok());
    let mut agent = Agent {
        api: config.api,
        model,
        effort: value("--effort").map(String::from),
        window: config.window,
        set_window: config.window,
        max_steps,
        system: agent::system_prompt(&tools, &servers, value("--append-system-prompt")),
        session,
        tools,
        definitions,
        servers,
        server_states,
        mode: match value("--permission-mode") {
            Some("bypassPermissions") => Mode::Bypass,
            Some("acceptEdits") => Mode::AcceptEdits,
            None | Some("default") => Mode::Ask,
            Some(other) => return Err(format!("unknown permission mode {other}")),
        },
        allowed: list("/permissions/allow").iter().filter_map(|t| t.as_str().map(String::from)).collect(),
        denied,
        asks: value("--permission-prompt-tool") == Some("stdio"),
        hooks: list("/hooks/PreToolUse"),
        stop_hooks: list("/hooks/Stop"),
        open_plan: Vec::new(),
        leaving: false,
        mcp_timeout: Duration::from_millis(mcp_millis.unwrap_or(600_000)),
        wire,
        input: input.clone(),
        filled: (0, 0),
    };
    let mut good = true;
    while let Some(said) = input.next() {
        let stop = Stop { count: input.stops.clone(), at: said.at };
        good = agent.turn(&said.text, &stop);
    }
    Ok(good)
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(why) => {
            eprintln!("slate: {why}");
            ExitCode::from(2)
        }
    }
}
