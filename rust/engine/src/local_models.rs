//! The models that run on this computer, through Ollama (lmod1): what is
//! installed, what suits the computer's memory, and downloads, which carry on
//! in the engine whatever page is open. Slate runs them.
// shortcut: Ollama at its default address only, read OLLAMA_HOST when someone serves it elsewhere.

use std::collections::{BTreeMap, HashMap};
use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

use crate::sync::Locked;

const OLLAMA: &str = "http://127.0.0.1:11434";
const ANSWER: Duration = Duration::from_secs(5);

/// The coding models offered, best first: name, bytes to download. Sizes are the Ollama library's.
// shortcut: a fixed list goes stale as models come out, fetch it from the site when it changes between releases
const SUGGESTED: [(&str, u64); 7] = [
    ("qwen4:35b-a3b", 36_981_025_185),
    ("flint-1.1:40b-a2b", 24_166_852_839),
    ("qwen3.8:27b", 17_741_871_939),
    ("qwen3.6:35b", 22_621_314_161),
    ("gpt-oss:20b", 13_793_441_427),
    ("qwen3.5:9b", 6_550_825_373),
    ("qwen3.5:4b", 3_324_173_757),
];

/// A download under way, or the failure of one that ended.
struct Pull {
    layers: HashMap<String, (u64, u64)>,
    error: Option<String>,
    stop: Arc<AtomicBool>,
}

pub struct Ollama {
    base: String,
    pulls: Mutex<BTreeMap<String, Pull>>,
    /// Whether the model of a digest can call tools.
    tools: Mutex<HashMap<String, bool>>,
}

/// This computer's own.
pub fn here() -> &'static Arc<Ollama> {
    static HERE: OnceLock<Arc<Ollama>> = OnceLock::new();
    HERE.get_or_init(|| Arc::new(Ollama::at(OLLAMA)))
}

/// How a model of [bytes] sits in [memory]: `good`, `tight` beside other apps, or `tooBig`.
fn fit(bytes: u64, memory: u64) -> &'static str {
    // The weights, and room for the conversation.
    let needs = bytes as f64 * 1.15 + 3e9;
    match needs / memory.max(1) as f64 {
        share if share <= 0.65 => "good",
        share if share <= 0.8 => "tight",
        _ => "tooBig",
    }
}

/// The name Ollama pulls, from what a person pastes: a name, a page of
/// ollama.com or huggingface.co, or the whole `ollama run` line.
fn model_name(typed: &str) -> Result<String, String> {
    let mut name = typed.trim();
    for lead in ["ollama run ", "ollama pull ", "https://", "http://", "www."] {
        name = name.strip_prefix(lead).unwrap_or(name).trim();
    }
    let name = name.split(['?', '#']).next().unwrap_or_default().trim_end_matches('/');
    let name = name.strip_prefix("ollama.com/").map_or(name, |page| page.strip_prefix("library/").unwrap_or(page));
    let name = match name.strip_prefix("huggingface.co/").or_else(|| name.strip_prefix("hf.co/")) {
        // A page inside the repo is still the repo.
        Some(repo) => format!("hf.co/{}", repo.split('/').take(2).collect::<Vec<_>>().join("/")),
        None => name.to_string(),
    };
    let plain = |c: char| c.is_ascii_alphanumeric() || "._-:/".contains(c);
    if name.is_empty() || !name.chars().all(plain) {
        return Err(format!("\"{}\" is not a model name", typed.trim()));
    }
    Ok(name)
}

/// Ollama lists a model asked for without a tag as `:latest`.
fn same(a: &str, b: &str) -> bool {
    let tagged =
        |name: &str| if name.rsplit('/').next().is_some_and(|last| last.contains(':')) { name.to_string() } else { format!("{name}:latest") };
    tagged(a).eq_ignore_ascii_case(&tagged(b))
}

impl Ollama {
    fn at(base: &str) -> Self {
        Self { base: base.into(), pulls: Mutex::default(), tools: Mutex::default() }
    }

    /// A request, and its answer's body; Ollama's own words when it refuses.
    /// Without [within] the body may take as long as it takes.
    fn call(&self, method: &str, path: &str, body: Option<Value>, within: Option<Duration>) -> Result<ureq::Body, String> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .allow_non_standard_methods(true)
            .timeout_connect(Some(ANSWER))
            .timeout_global(within)
            .proxy(None)
            .build()
            .into();
        let request = ureq::http::Request::builder()
            .method(method)
            .uri(format!("{}{path}", self.base))
            .header("Content-Type", "application/json")
            .body(body.map(|b| b.to_string()).unwrap_or_default())
            .map_err(|e| e.to_string())?;
        let answer = agent.run(request).map_err(|e| format!("Ollama did not answer: {e}"))?;
        let status = answer.status();
        let mut body = answer.into_body();
        if status.is_success() {
            return Ok(body);
        }
        let said = body.read_to_string().ok().and_then(|text| serde_json::from_str::<Value>(&text).ok());
        Err(said.and_then(|v| Some(v["error"].as_str()?.to_string())).unwrap_or_else(|| format!("Ollama answered {}", status.as_u16())))
    }

    fn json(&self, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
        let text = self.call(method, path, body, Some(ANSWER))?.read_to_string().map_err(|e| e.to_string())?;
        serde_json::from_str(&text).map_err(|e| e.to_string())
    }

    /// Each installed model: name, bytes, parameters, and whether it can call
    /// tools, which an agent needs. An error when Ollama is not running.
    fn installed(&self) -> Result<Vec<Value>, String> {
        let list = self.json("GET", "/api/tags", None)?;
        let models = list["models"].as_array().cloned().unwrap_or_default();
        Ok(models
            .iter()
            .filter_map(|m| {
                let name = m["name"].as_str()?;
                let digest = m["digest"].as_str().unwrap_or(name);
                let known = self.tools.locked().get(digest).copied();
                let tools = known.or_else(|| {
                    let shown = self.json("POST", "/api/show", Some(json!({"model": name}))).ok()?;
                    let can = shown["capabilities"].as_array()?.iter().any(|c| c == "tools");
                    self.tools.locked().insert(digest.into(), can);
                    Some(can)
                });
                // Unread is not a no: only a model known to lack tools is marked.
                Some(json!({"name": name, "bytes": m["size"], "parameters": m["details"]["parameter_size"], "tools": tools.unwrap_or(true)}))
            })
            .collect())
    }

    /// The `localModels` reply.
    pub fn reply(&self) -> Value {
        let memory = sysinfo::System::new().map_or(0, |mut system| {
            system.refresh_memory();
            system.total_memory()
        });
        let (state, installed) = match self.installed() {
            Ok(models) => ("running", models),
            Err(_) if find().is_some() => ("stopped", Vec::new()),
            Err(_) => ("missing", Vec::new()),
        };
        let has = |name: &str| installed.iter().any(|m| m["name"].as_str().is_some_and(|n| same(n, name)));
        let suggested: Vec<Value> = SUGGESTED
            .iter()
            .filter(|(name, _)| !has(name))
            .map(|(name, bytes)| json!({"name": name, "bytes": bytes, "fit": fit(*bytes, memory)}))
            .collect();
        let pulls: Vec<Value> = self
            .pulls
            .locked()
            .iter()
            .map(|(name, pull)| {
                let (received, total) = pull.layers.values().fold((0, 0), |(r, t), (received, total)| (r + received, t + total));
                json!({"name": name, "received": received, "total": total, "error": pull.error})
            })
            .collect();
        json!({
            "type": "localModels",
            "state": state,
            "agent": agent(&installed),
            "memoryBytes": memory,
            "installed": installed,
            "suggested": suggested,
            "pulls": pulls,
        })
    }

    /// `localModelAction`: `pull`, `cancel` (which also puts a failure away), `delete` or `start`.
    pub fn act(self: &Arc<Self>, action: &str, model: &str) -> Result<(), String> {
        match action {
            "pull" => self.pull(model_name(model)?),
            "cancel" => {
                if let Some(pull) = self.pulls.locked().remove(model) {
                    pull.stop.store(true, Ordering::Relaxed);
                }
            }
            "delete" => {
                self.call("DELETE", "/api/delete", Some(json!({"model": model})), Some(ANSWER))?;
                crate::providers::forget_slate_models();
            }
            "start" => start()?,
            other => return Err(format!("unknown action {other}")),
        }
        Ok(())
    }

    fn pull(self: &Arc<Self>, name: String) {
        let stop = Arc::new(AtomicBool::new(false));
        {
            let mut pulls = self.pulls.locked();
            if pulls.get(&name).is_some_and(|p| p.error.is_none()) {
                return;
            }
            pulls.insert(name.clone(), Pull { layers: HashMap::new(), error: None, stop: stop.clone() });
        }
        let ollama = self.clone();
        std::thread::spawn(move || {
            let ended = ollama.download(&name, &stop);
            // Cancelled: its entry is gone, or is a newer download's.
            if stop.load(Ordering::Relaxed) {
                return;
            }
            crate::providers::forget_slate_models();
            let mut pulls = ollama.pulls.locked();
            match ended {
                Ok(()) => drop(pulls.remove(&name)),
                Err(why) => {
                    if let Some(pull) = pulls.get_mut(&name) {
                        pull.error = Some(why);
                    }
                }
            }
        });
    }

    /// Runs one download to its end. Leaving early drops the connection,
    /// which stops Ollama; it keeps what came and resumes from there.
    fn download(&self, name: &str, stop: &AtomicBool) -> Result<(), String> {
        let body = self.call("POST", "/api/pull", Some(json!({"model": name, "stream": true})), None)?;
        for line in BufReader::new(body.into_reader()).lines() {
            let line = line.map_err(|e| format!("The download stopped: {e}"))?;
            if stop.load(Ordering::Relaxed) {
                return Ok(());
            }
            let Ok(news) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(why) = news["error"].as_str() {
                let unknown = why.contains("file does not exist");
                return Err(if unknown { "There is no model with this name".into() } else { why.into() });
            }
            if news["status"] == "success" {
                return Ok(());
            }
            if let (Some(layer), Some(total)) = (news["digest"].as_str(), news["total"].as_u64()) {
                if let Some(pull) = self.pulls.locked().get_mut(name).filter(|p| std::ptr::eq(&*p.stop, stop)) {
                    pull.layers.insert(layer.into(), (news["completed"].as_u64().unwrap_or(0), total));
                }
            }
        }
        Err("The download stopped before its end".into())
    }
}

/// Whether Slate can run the [installed] models: `ready`, `missing` when its
/// CLI is not here, or `elsewhere` when its config names another service.
fn agent(installed: &[Value]) -> &'static str {
    let Some(slate) = crate::providers::get("slate").filter(|p| p.resolve().is_some()) else { return "missing" };
    let listed = slate.models();
    let shows = |m: &Value| listed.iter().any(|l| m["name"].as_str() == Some(l.id));
    // An empty list is Ollama just started, not another service.
    if installed.is_empty() || listed.is_empty() || installed.iter().any(shows) {
        "ready"
    } else {
        "elsewhere"
    }
}

/// How Ollama is started here: its Mac app, else its CLI.
fn find() -> Option<Command> {
    if cfg!(target_os = "macos") && std::path::Path::new("/Applications/Ollama.app").is_dir() {
        let mut open = Command::new("/usr/bin/open");
        open.args(["-g", "-a", "/Applications/Ollama.app"]);
        return Some(open);
    }
    let mut serve = Command::new(crate::providers::find_cli("ollama")?);
    serve.arg("serve");
    Some(serve)
}

fn start() -> Result<(), String> {
    let mut command = find().ok_or("Ollama is not installed on this computer")?;
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let mut child = command.spawn().map_err(|e| format!("Ollama did not start: {e}"))?;
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Instant;

    #[test]
    fn a_model_is_named_as_ollama_pulls_it_however_it_is_pasted() {
        for (typed, name) in [
            (" qwen3.6:35b ", "qwen3.6:35b"),
            ("ollama run gpt-oss:20b", "gpt-oss:20b"),
            ("https://ollama.com/library/qwen3.5:9b", "qwen3.5:9b"),
            ("https://ollama.com/someone/model", "someone/model"),
            ("https://huggingface.co/unsloth/Qwen3-GGUF/tree/main?x=1", "hf.co/unsloth/Qwen3-GGUF"),
            ("hf.co/a/b-GGUF:Q4_K_M", "hf.co/a/b-GGUF:Q4_K_M"),
        ] {
            assert_eq!(model_name(typed).as_deref(), Ok(name), "{typed}");
        }
        assert!(model_name("").is_err() && model_name("two words").is_err() && model_name("a;rm").is_err());
        assert!(same("llama3.2", "llama3.2:latest") && same("hf.co/a/b", "hf.co/a/b:latest") && !same("a:1", "a:2"));
    }

    #[test]
    fn a_model_fits_by_the_memory_it_needs() {
        let gb = 1u64 << 30;
        let of = |memory: u64| SUGGESTED.map(|(_, bytes)| fit(bytes, memory * gb));
        assert_eq!(of(48), ["tooBig", "good", "good", "good", "good", "good", "good"]);
        assert_eq!(of(16), ["tooBig", "tooBig", "tooBig", "tooBig", "tooBig", "good", "good"]);
    }

    /// An Ollama that answers each request with what [route] gives for its first line.
    fn stand_in(route: fn(&str) -> (u16, &'static str, bool)) -> Arc<Ollama> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming().map_while(Result::ok) {
                std::thread::spawn(move || {
                    let mut reader = BufReader::new(stream.try_clone().unwrap());
                    let (mut first, mut line, mut length) = (String::new(), String::new(), 0);
                    reader.read_line(&mut first).unwrap();
                    while reader.read_line(&mut line).is_ok_and(|n| n > 2) {
                        if let Some(n) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                            length = n.trim().parse().unwrap();
                        }
                        line.clear();
                    }
                    reader.read_exact(&mut vec![0; length]).unwrap();
                    let (status, body, hangs) = route(&first);
                    let mut stream = stream;
                    write!(stream, "HTTP/1.1 {status} X\r\nConnection: close\r\n\r\n{body}").unwrap();
                    // One more line now and then, until the other end leaves.
                    while hangs && stream.write_all(b"{\"status\":\"pulling\"}\n").is_ok() {
                        std::thread::sleep(Duration::from_millis(10));
                    }
                });
            }
        });
        Arc::new(Ollama::at(&base))
    }

    fn until(what: &str, done: impl Fn() -> bool) {
        let began = Instant::now();
        while !done() {
            assert!(began.elapsed() < Duration::from_secs(10), "{what}");
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_download_shows_how_far_it_is_and_is_cancelled_or_says_why_it_failed() {
        const PART: &str = "{\"status\":\"pulling a\",\"digest\":\"a\",\"total\":100,\"completed\":40}\n{\"status\":\"pulling b\",\"digest\":\"b\",\"total\":10,\"completed\":10}\n";
        let slow = stand_in(|line| if line.contains("/api/pull") { (200, PART, true) } else { (404, "", false) });
        slow.act("pull", "one:1b").unwrap();
        until("its progress is read", || slow.reply()["pulls"][0]["received"] == 50);
        assert_eq!(slow.reply()["pulls"][0]["total"], 110);
        slow.act("cancel", "one:1b").unwrap();
        assert_eq!(slow.reply()["pulls"], json!([]));

        let refused = stand_in(|_| (200, "{\"status\":\"pulling manifest\"}\n{\"error\":\"file does not exist\"}\n", false));
        refused.act("pull", "none").unwrap();
        until("its failure is kept", || refused.reply()["pulls"][0]["error"] == "There is no model with this name");
        refused.act("cancel", "none").unwrap();
        assert_eq!(refused.reply()["pulls"], json!([]));

        let done = stand_in(|_| (200, "{\"status\":\"success\"}\n", false));
        done.act("pull", "two").unwrap();
        until("a finished one is gone", || done.reply()["pulls"] == json!([]));
    }

    #[test]
    fn installed_models_say_whether_they_can_call_tools_and_are_not_suggested() {
        let ollama = stand_in(|line| match line {
            l if l.contains("/api/tags") => {
                (200, r#"{"models":[{"name":"qwen3.5:4b","digest":"d","size":5,"details":{"parameter_size":"4B"}}]}"#, false)
            }
            l if l.contains("/api/show") => (200, r#"{"capabilities":["completion"]}"#, false),
            _ => (404, r#"{"error":"model not found"}"#, false),
        });
        let reply = ollama.reply();
        assert_eq!(reply["state"], "running");
        assert_eq!(reply["installed"], json!([{"name": "qwen3.5:4b", "bytes": 5, "parameters": "4B", "tools": false}]));
        assert!(!reply["suggested"].as_array().unwrap().iter().any(|s| s["name"] == "qwen3.5:4b"));
        assert_eq!(ollama.act("delete", "gone"), Err("model not found".into()), "in Ollama's own words");
    }
}
