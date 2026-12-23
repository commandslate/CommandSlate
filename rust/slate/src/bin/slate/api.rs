//! An OpenAI-compatible `chat/completions` endpoint: OpenAI, OpenRouter,
//! Ollama, LM Studio, vLLM and most others.

use std::io::{BufRead, BufReader, Read};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use ureq::Agent;

use crate::Stop;

/// How long a model may say nothing: a local one loads from disk first.
const SILENCE: Duration = Duration::from_secs(600);
/// The waits between tries of a request that failed before its first word.
const RETRY_AFTER: [u64; 3] = [1, 4, 10];

pub struct Api {
    base: String,
    key: Option<String>,
    agent: Agent,
}

#[derive(Default, Clone, Copy)]
pub struct Usage {
    /// Tokens sent, the cached ones included.
    pub prompt: u64,
    pub cached: u64,
    pub output: u64,
}

#[derive(Default)]
pub struct Reply {
    pub text: String,
    pub thinking: String,
    /// Tool name and its arguments as the model wrote them.
    pub calls: Vec<(String, String)>,
    pub usage: Usage,
}

pub enum Said<'a> {
    Text(&'a str),
    Thinking(&'a str),
    /// The request failed with this and is sent again.
    Retry(&'a str, usize),
}

pub enum Fail {
    /// Stopped by the user, with what the model had said so far.
    Stopped(String),
    /// The conversation is longer than the model takes.
    TooLong(String),
    Other(String),
}

enum Part {
    Line(String),
    Error { status: u16, body: String },
    End,
}

/// The tool calls of one reply, put together from its pieces.
#[derive(Default)]
struct Calls(Vec<(u64, String, String, String)>);

impl Calls {
    /// Pieces of one call share an index. Some servers give every call index
    /// 0, or none, so a new id also starts a new call.
    fn add(&mut self, piece: &Value) {
        let id = piece["id"].as_str().unwrap_or("");
        let index = piece["index"].as_u64();
        let same = |c: &&mut (u64, String, String, String)| index.is_none_or(|i| i == c.0) && (id.is_empty() || c.1 == id);
        let call = match self.0.iter_mut().rev().find(same) {
            Some(call) => call,
            None => {
                self.0.push((index.unwrap_or(0), id.into(), String::new(), String::new()));
                self.0.last_mut().unwrap()
            }
        };
        call.2.push_str(piece["function"]["name"].as_str().unwrap_or(""));
        match &piece["function"]["arguments"] {
            Value::String(text) => call.3.push_str(text),
            Value::Null => {}
            whole => call.3 = whole.to_string(),
        }
    }
}

impl Api {
    pub fn new(base: &str, key: Option<String>) -> Self {
        let agent = Agent::config_builder().http_status_as_error(false).timeout_connect(Some(Duration::from_secs(15))).build().into();
        Self { base: base.trim_end_matches('/').into(), key, agent }
    }

    fn get(&self, url: &str) -> Result<Value, String> {
        let mut request = self.agent.get(url).config().timeout_global(Some(Duration::from_secs(10))).build();
        if let Some(key) = &self.key {
            request = request.header("Authorization", format!("Bearer {key}"));
        }
        let mut answer = request.call().map_err(|e| self.unreachable(&e))?;
        let body = answer.body_mut().read_to_string().map_err(|e| e.to_string())?;
        let status = answer.status().as_u16();
        if status != 200 {
            return Err(refused(status, &body));
        }
        serde_json::from_str(&body).map_err(|e| e.to_string())
    }

    /// The models the endpoint lists.
    pub fn models(&self) -> Result<Vec<String>, String> {
        let list = self.get(&format!("{}/models", self.base))?;
        let ids = list["data"].as_array().into_iter().flatten().filter_map(|m| m["id"].as_str());
        Ok(ids.map(String::from).collect())
    }

    /// The window a local Ollama loaded [model] with. It cuts a longer
    /// conversation without a word, so its own figure is the one to go by.
    pub fn loaded_window(&self, model: &str) -> Option<u64> {
        if !["//localhost", "//127.0.0.1", "//[::1]"].iter().any(|h| self.base.contains(h)) {
            return None;
        }
        let list = self.get(&format!("{}/api/ps", self.base.trim_end_matches("/v1"))).ok()?;
        let loaded = list["models"].as_array()?;
        loaded.iter().find(|m| m["name"] == model)?["context_length"].as_u64()
    }

    fn unreachable(&self, why: &ureq::Error) -> String {
        format!("Could not reach {} ({why}).", self.base)
    }

    /// Sends [body] and reads the reply as it is written.
    pub fn stream(&self, body: &Value, stop: &Stop, said: &mut dyn FnMut(Said)) -> Result<Reply, Fail> {
        for attempt in 0.. {
            let mut started = false;
            let result = self.once(body, stop, &mut |s| {
                started = true;
                said(s);
            });
            let (status, why) = match result {
                Ok(reply) => return Ok(reply),
                Err((_, Fail::Other(why))) if started => return Err(Fail::Other(why)),
                Err((status, Fail::Other(why))) => (status, why),
                Err((_, other)) => return Err(other),
            };
            let passing = status == 0 || status == 408 || status == 429 || status >= 500;
            let Some(wait) = RETRY_AFTER.get(attempt).filter(|_| passing) else {
                return Err(Fail::Other(why));
            };
            said(Said::Retry(&why, attempt + 1));
            let until = Instant::now() + Duration::from_secs(*wait);
            while Instant::now() < until {
                if stop.hit() {
                    return Err(Fail::Stopped(String::new()));
                }
                thread::sleep(Duration::from_millis(50));
            }
        }
        unreachable!()
    }

    /// One try. A failure carries its HTTP status, 0 when there was none.
    fn once(&self, body: &Value, stop: &Stop, said: &mut dyn FnMut(Said)) -> Result<Reply, (u16, Fail)> {
        let mut request = self.agent.post(format!("{}/chat/completions", self.base)).header("Content-Type", "application/json");
        if let Some(key) = &self.key {
            request = request.header("Authorization", format!("Bearer {key}"));
        }
        let (body, base) = (body.to_string(), self.base.clone());
        let (send, parts) = mpsc::channel();
        // Its own thread, so a stop does not wait for the model's next word:
        // the reader goes away with the channel.
        thread::spawn(move || {
            let answer = match request.send(body) {
                Ok(answer) => answer,
                Err(e) => {
                    let body = format!("Could not reach {base} ({e}).");
                    let _ = send.send(Part::Error { status: 0, body });
                    return;
                }
            };
            let status = answer.status().as_u16();
            let reader = answer.into_body().into_reader();
            if status != 200 {
                let mut body = String::new();
                let _ = reader.take(20_000).read_to_string(&mut body);
                let _ = send.send(Part::Error { status, body });
                return;
            }
            for line in BufReader::new(reader).lines() {
                let part = match line {
                    Ok(line) => Part::Line(line),
                    Err(e) => Part::Error { status: 0, body: format!("The connection broke: {e}") },
                };
                if send.send(part).is_err() {
                    return;
                }
            }
            let _ = send.send(Part::End);
        });

        let mut reply = Reply::default();
        let mut calls = Calls::default();
        let mut finished = false;
        let mut heard = Instant::now();
        loop {
            if stop.hit() {
                return Err((0, Fail::Stopped(reply.text)));
            }
            let part = match parts.recv_timeout(Duration::from_millis(50)) {
                Ok(part) => part,
                Err(RecvTimeoutError::Timeout) if heard.elapsed() < SILENCE => continue,
                Err(_) => {
                    return Err((0, Fail::Other("The model stopped answering.".into())));
                }
            };
            heard = Instant::now();
            let line = match part {
                Part::Line(line) => line,
                Part::End if finished => break,
                Part::End => {
                    return Err((0, Fail::Other("The reply ended before it was complete.".into())));
                }
                Part::Error { status: 0, body } => {
                    return Err((0, Fail::Other(body)));
                }
                Part::Error { status, body } => {
                    let why = refused(status, &body);
                    let fail = if too_long(status, &why) { Fail::TooLong(why) } else { Fail::Other(why) };
                    return Err((status, fail));
                }
            };
            let Some(data) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if data == "[DONE]" {
                break;
            }
            let Ok(chunk) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if !chunk["error"].is_null() {
                let why = refused(500, data);
                let fail = if too_long(400, &why) { Fail::TooLong(why) } else { Fail::Other(why) };
                return Err((500, fail));
            }
            if let Some(usage) = chunk.get("usage").filter(|u| u.is_object()) {
                reply.usage = Usage {
                    prompt: usage["prompt_tokens"].as_u64().unwrap_or(0),
                    cached: usage["prompt_tokens_details"]["cached_tokens"].as_u64().unwrap_or(0),
                    output: usage["completion_tokens"].as_u64().unwrap_or(0),
                };
            }
            let choice = &chunk["choices"][0];
            finished |= choice["finish_reason"].is_string();
            let delta = &choice["delta"];
            let thought = delta["reasoning_content"].as_str().or(delta["reasoning"].as_str());
            if let Some(text) = thought.filter(|t| !t.is_empty()) {
                reply.thinking.push_str(text);
                said(Said::Thinking(text));
            }
            if let Some(text) = delta["content"].as_str().filter(|t| !t.is_empty()) {
                reply.text.push_str(text);
                said(Said::Text(text));
            }
            for piece in delta["tool_calls"].as_array().into_iter().flatten() {
                calls.add(piece);
            }
        }
        reply.calls = calls.0.into_iter().map(|(_, _, name, args)| (name, args)).collect();
        Ok(reply)
    }
}

/// The endpoint's own words for a refusal.
fn refused(status: u16, body: &str) -> String {
    let parsed: Value = serde_json::from_str(body).unwrap_or(json!(null));
    let error = &parsed["error"];
    let words = error["message"].as_str().or(error.as_str()).unwrap_or(body).trim();
    let hint = if status == 401 || status == 403 { " Check `api_key` in ~/.slate/config.json." } else { "" };
    format!("The model's server answered {status}: {words}{hint}")
}

fn too_long(status: u16, why: &str) -> bool {
    let why = why.to_lowercase();
    (status == 400 || status == 413) && why.contains("context") && ["length", "window", "exceed", "size"].iter().any(|w| why.contains(w))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn puts_tool_calls_together_from_their_pieces() {
        let mut calls = Calls::default();
        let piece = |id: &str, index: u64, name: &str, args: &str| json!({"id": id, "index": index, "function": {"name": name, "arguments": args}});
        calls.add(&piece("a", 0, "Bash", "{\"comm"));
        calls.add(&piece("", 0, "", "and\":1}"));
        // A second call that wrongly says index 0 again.
        calls.add(&piece("b", 0, "Read", "{}"));
        let got: Vec<_> = calls.0.iter().map(|c| (c.2.as_str(), c.3.as_str())).collect();
        assert_eq!(got, [("Bash", "{\"command\":1}"), ("Read", "{}")]);
    }
}
