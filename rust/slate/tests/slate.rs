//! `slate` against a scripted model: each request takes the next answer.

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::Duration;

use serde_json::{Value, json};

enum Answer {
    Text(&'static str),
    Call(&'static str, Value),
    Status(u16, &'static str),
    /// Says this and then nothing more.
    Hang(&'static str),
}

/// Its address, and the bodies of the requests it gets.
fn model(answers: Vec<Answer>) -> (String, Receiver<Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (send, bodies) = mpsc::channel();
    thread::spawn(move || {
        let mut answers = answers.into_iter();
        let mut held = Vec::new();
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let (mut first, mut length) = (String::new(), 0);
            reader.read_line(&mut first).unwrap();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                if line.trim().is_empty() {
                    break;
                }
                if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                    length = n.trim().parse().unwrap();
                }
            }
            let mut body = vec![0; length];
            reader.read_exact(&mut body).unwrap();
            if first.starts_with("GET") {
                let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
                continue;
            }
            let body = serde_json::from_slice(&body).unwrap();
            let _ = send.send(body);
            let start = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n";
            let chunk = |delta: Value, end: Value| format!("data: {}\n\n", json!({"choices": [{"delta": delta, "finish_reason": end}]}));
            let usage = "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":100,\"completion_tokens\":10,\"prompt_tokens_details\":{\"cached_tokens\":60}}}\n\ndata: [DONE]\n\n";
            let out = match answers.next().expect("a request too many") {
                Answer::Text(text) => start.to_string() + &chunk(json!({"content": text}), json!("stop")) + usage,
                Answer::Call(name, args) => {
                    let call = json!([{"index": 0, "id": "same-every-time", "function": {"name": name, "arguments": args.to_string()}}]);
                    start.to_string() + &chunk(json!({"tool_calls": call}), json!("tool_calls")) + usage
                }
                Answer::Status(status, body) => format!("HTTP/1.1 {status} No\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()),
                Answer::Hang(text) => {
                    let out = start.to_string() + &chunk(json!({"content": text}), Value::Null);
                    let _ = stream.write_all(out.as_bytes());
                    held.push(stream);
                    continue;
                }
            };
            let _ = stream.write_all(out.as_bytes());
        }
    });
    (base, bodies)
}

struct Slate {
    child: Child,
    stdin: ChildStdin,
    out: BufReader<ChildStdout>,
}

impl Drop for Slate {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Slate {
    fn start(home: &Path, base: &str, more: &[&str]) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_slate"))
            .args(["-p", "--input-format", "stream-json", "--output-format"])
            .args(["stream-json", "--verbose", "--include-partial-messages"])
            .args(["--model", "test", "--permission-prompt-tool", "stdio"])
            .args(more)
            .current_dir(home.join("work"))
            .env("SLATE_HOME", home.join("slate"))
            .env("SLATE_BASE_URL", base)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        Self { stdin: child.stdin.take().unwrap(), out: BufReader::new(child.stdout.take().unwrap()), child }
    }

    fn send(&mut self, line: Value) {
        writeln!(self.stdin, "{line}").unwrap();
    }

    fn say(&mut self, text: &str) {
        self.send(json!({"type": "user", "message": {"role": "user", "content": [{"type": "text", "text": text}]}}));
    }

    /// The next line [wanted] takes.
    fn until(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        loop {
            let mut line = String::new();
            assert!(self.out.read_line(&mut line).unwrap() > 0, "slate ended");
            let line = serde_json::from_str(&line).unwrap();
            if wanted(&line) {
                return line;
            }
        }
    }

    fn result(&mut self) -> Value {
        self.until(|l| l["type"] == "result")
    }

    fn answer(&mut self, asked: &Value, response: Value) {
        self.send(json!({"type": "control_response", "response": {
            "subtype": "success", "request_id": asked["request_id"], "response": response,
        }}));
    }
}

fn scratch(name: &str) -> PathBuf {
    let home = Path::new(env!("CARGO_TARGET_TMPDIR")).join(name);
    let _ = fs::remove_dir_all(&home);
    fs::create_dir_all(home.join("work")).unwrap();
    home
}

fn roles(body: &Value) -> Vec<&str> {
    let messages = body["messages"].as_array().unwrap();
    messages.iter().map(|m| m["role"].as_str().unwrap()).collect()
}

#[test]
fn works_asks_and_resumes() {
    let home = scratch("works");
    fs::write(home.join("work/a.txt"), "one\ntwo\n").unwrap();
    let command = json!({"command": "echo from the shell"});
    let (base, bodies) = model(vec![
        Answer::Status(503, "busy"),
        Answer::Call("Read", json!({"file_path": "a.txt"})),
        Answer::Call("Edit", json!({"file_path": "a.txt", "old_string": "two", "new_string": "2"})),
        Answer::Call("Bash", command.clone()),
        Answer::Call("Bash", command),
        Answer::Text("All done."),
        Answer::Text("I remember."),
    ]);
    let mut slate = Slate::start(&home, &base, &["--permission-mode", "acceptEdits"]);
    slate.say("change two");
    slate.until(|l| l["subtype"] == "api_retry");
    let patched = slate.until(|l| !l["tool_use_result"].is_null());
    assert_eq!(patched["tool_use_result"]["structuredPatch"][0]["lines"], json!([" one", "-two", "+2"]));
    let no = slate.until(|l| l["type"] == "control_request");
    assert_eq!(no["request"]["tool_name"], "Bash");
    slate.answer(&no, json!({"behavior": "deny", "message": "not now"}));
    let yes = slate.until(|l| l["type"] == "control_request");
    slate.answer(&yes, json!({"behavior": "allow", "updatedInput": {"command": "echo changed"}}));
    let result = slate.result();
    assert_eq!(result["result"], "All done.");
    assert_eq!(result["usage"]["cache_read_input_tokens"], 300);
    assert_eq!(fs::read_to_string(home.join("work/a.txt")).unwrap(), "one\n2\n");

    let last = bodies.iter().nth(5).unwrap();
    let said: Vec<&Value> = last["messages"].as_array().unwrap().iter().collect();
    let results: Vec<&str> = said.iter().filter(|m| m["role"] == "tool").map(|m| m["content"].as_str().unwrap()).collect();
    assert_eq!(results[0], "1\tone\n2\ttwo\n");
    assert_eq!(results[2..], ["not now", "changed"]);
    let ids: std::collections::HashSet<_> = said.iter().filter_map(|m| m["tool_call_id"].as_str()).collect();
    assert_eq!(ids.len(), 4, "each call has an id of its own");

    let id = result["session_id"].as_str().unwrap().to_string();
    drop(slate);
    let mut again = Slate::start(&home, &base, &["--resume", &id]);
    again.say("/model other");
    assert_eq!(again.result()["local_command"], "model");
    again.say("/effort high");
    again.result();
    again.say("and now?");
    assert_eq!(again.result()["result"], "I remember.");
    let body = bodies.recv().unwrap();
    assert_eq!(roles(&body).len(), 12);
    assert_eq!((&body["model"], &body["reasoning_effort"]), (&json!("other"), &json!("high")));

    let mut lost = Slate::start(&home, &base, &["--resume", "gone"]);
    let why = lost.result()["errors"][0].as_str().unwrap().to_string();
    assert_eq!(why, "No conversation found with session ID: gone");
}

#[test]
fn a_tool_switched_off_never_runs() {
    let deny = r#"{"permissions":{"deny":["Bash"]}}"#;
    for (at, off) in [["--disallowedTools", "Write,Bash"], ["--tools", "Read"], ["--settings", deny]].iter().enumerate() {
        let home = scratch(&format!("off-{at}"));
        let (base, bodies) = model(vec![Answer::Call("Bash", json!({"command": "echo > ran"})), Answer::Text("Cannot.")]);
        let mut slate = Slate::start(&home, &base, &[&["--permission-mode", "bypassPermissions"], &off[..]].concat());
        slate.say("go");
        assert_eq!(slate.result()["result"], "Cannot.");
        assert!(!home.join("work/ran").exists(), "{off:?}");
        let offered = bodies.recv().unwrap()["tools"].to_string();
        assert!(!offered.contains(r#""name":"Bash""#) && offered.contains(r#""name":"Read""#), "{off:?}");
    }
}

#[test]
fn stops_and_summarises() {
    let home = scratch("stops");
    let (base, bodies) = model(vec![
        Answer::Hang("I was say"),
        Answer::Call("Bash", json!({"command": "sleep 30"})),
        Answer::Status(400, r#"{"error":{"message":"maximum context length is 10"}}"#),
        Answer::Text("They want x."),
        Answer::Text("Went on."),
    ]);
    let mut slate = Slate::start(&home, &base, &["--permission-mode", "bypassPermissions"]);
    let stop = json!({"type": "control_request", "request_id": "int-1", "request": {"subtype": "interrupt"}});
    slate.say("first");
    slate.until(|l| l["event"]["type"] == "content_block_delta");
    slate.send(stop.clone());
    assert_eq!(slate.result()["terminal_reason"], "aborted_by_user");

    slate.say("second");
    slate.until(|l| l["type"] == "assistant" && l["message"]["content"][0]["type"] == "tool_use");
    thread::sleep(Duration::from_millis(100));
    slate.send(stop);
    assert_eq!(slate.result()["terminal_reason"], "aborted_by_user");

    // Too long for the model: summarised, and the same turn goes on.
    slate.say("third");
    slate.until(|l| l["subtype"] == "compact_boundary");
    assert_eq!(slate.result()["result"], "Went on.");
    let all: Vec<Value> = bodies.try_iter().collect();
    let kept = &all[1]["messages"][2];
    assert_eq!(kept["content"], "I was say");
    assert_eq!(roles(&all[4]), ["system", "user"]);
    let told = all[4]["messages"][1]["content"].as_str().unwrap();
    assert!(told.contains("They want x.") && told.contains("third"));
}

#[cfg(unix)]
#[test]
fn a_turn_ends_when_its_work_is_finished() {
    let home = scratch("finish");
    let look = json!({"command": "true"});
    let (base, bodies) = model(vec![
        Answer::Text("Hello."),
        Answer::Call("Bash", look.clone()),
        Answer::Text("I made it."),
        Answer::Call("Bash", json!({"command": "touch named"})),
        Answer::Text(""),
        Answer::Text("Named it."),
        Answer::Call("Bash", look),
        Answer::Text("Cannot."),
        Answer::Text("Still cannot."),
    ]);
    let check = r#"cat > input; test -e named || echo '{"decision":"block","reason":"Name the thread."}'"#;
    let settings = json!({"hooks": {"Stop": [{"hooks": [{"type": "command", "command": check}]}]}}).to_string();
    let mut slate = Slate::start(&home, &base, &["--permission-mode", "bypassPermissions", "--settings", &settings]);
    slate.say("hi");
    assert_eq!(slate.result()["result"], "Hello.", "a talk is not checked");
    slate.say("make it");
    assert_eq!(slate.result()["result"], "Named it.");
    let input: Value = serde_json::from_str(&fs::read_to_string(home.join("work/input")).unwrap()).unwrap();
    assert!(input["hook_event_name"] == "Stop" && input["turn_started_ms"].as_u64() > Some(1_600_000_000_000));
    let asked: Vec<Value> = bodies.try_iter().map(|b| b["messages"].as_array().unwrap().last().unwrap()["content"].clone()).collect();
    assert!(asked[3].as_str().unwrap().ends_with("- Name the thread."), "{asked:?}");
    assert!(asked[5].as_str().unwrap().contains("reply was empty"), "{asked:?}");

    fs::remove_file(home.join("work/named")).unwrap();
    slate.say("again");
    assert_eq!(slate.result()["result"], "Still cannot.", "the same thing is asked once");
}
