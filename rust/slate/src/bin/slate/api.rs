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
/// The waits between tries of a request that failed.
const RETRY_AFTER: [u64; 3] = [1, 4, 10];
/// The longest wait a server may ask for before the next try.
const WAIT_MAX: u64 = 60;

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
    /// The field the server gave the thinking in, and takes it back in.
    pub thinking_key: &'static str,
    pub calls: Vec<Asked>,
    /// It stopped at the model's output limit, not at its end.
    pub cut: bool,
    pub usage: Usage,
}

/// A tool call as the model wrote it.
#[derive(Default)]
pub struct Asked {
    index: u64,
    id: String,
    pub name: String,
    pub args: String,
    /// What the server wants back with the call: Gemini's thought signature.
    pub extra: Value,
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
    Refused {
        status: u16,
        body: String,
        wait: Option<u64>,
    },
    /// The connection failed.
    Broke(String),
    End,
}

/// A failed try: whether another may go better, and the seconds to wait
/// first when the server said.
struct Failed {
    fail: Fail,
    again: bool,
    wait: Option<u64>,
}

impl Failed {
    fn last(fail: Fail) -> Self {
        Self { fail, again: false, wait: None }
    }

    fn broke(why: String) -> Self {
        Self { fail: Fail::Other(why), again: true, wait: None }
    }

    fn refused(status: u16, body: &str, wait: Option<u64>) -> Self {
        let why = refused(status, body);
        if too_long(status, &why) {
            return Self::last(Fail::TooLong(why));
        }
        Self { fail: Fail::Other(why), again: status == 408 || status == 429 || status >= 500, wait }
    }
}

/// The tool calls of one reply, put together from its pieces.
#[derive(Default)]
struct Calls(Vec<Asked>);

impl Calls {
    /// Pieces of one call share an index. Some servers give every call index
    /// 0, or none, so a new id also starts a new call.
    fn add(&mut self, piece: &Value) {
        let id = piece["id"].as_str().unwrap_or("");
        let index = piece["index"].as_u64();
        let same = |c: &&mut Asked| index.is_none_or(|i| i == c.index) && (id.is_empty() || c.id == id);
        let call = match self.0.iter_mut().rev().find(same) {
            Some(call) => call,
            None => {
                self.0.push(Asked { index: index.unwrap_or(0), id: id.into(), ..Asked::default() });
                self.0.last_mut().unwrap()
            }
        };
        call.name.push_str(piece["function"]["name"].as_str().unwrap_or(""));
        match &piece["function"]["arguments"] {
            Value::String(text) => call.args.push_str(text),
            Value::Null => {}
            whole => call.args = whole.to_string(),
        }
        if let Some(extra) = piece.get("extra_content").filter(|e| !e.is_null()) {
            call.extra = extra.clone();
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
        let latest = format!("{model}:latest");
        loaded.iter().find(|m| m["name"] == model || m["name"] == latest.as_str())?["context_length"].as_u64()
    }

    /// The window the endpoint's list gives [model]: OpenRouter, vLLM and Groq each name it otherwise.
    pub fn listed_window(&self, model: &str) -> Option<u64> {
        let list = self.get(&format!("{}/models", self.base)).ok()?;
        let about = list["data"].as_array()?.iter().find(|m| m["id"] == model)?;
        ["context_length", "max_model_len", "context_window"].iter().find_map(|key| about[key].as_u64()).filter(|w| *w > 0)
    }

    fn unreachable(&self, why: &ureq::Error) -> String {
        format!("Could not reach {} ({why}).", self.base)
    }

    /// Sends [body] and reads the reply as it is written. A reply that breaks
    /// off is asked for again: none of its calls has run.
    pub fn stream(&self, body: &Value, stop: &Stop, said: &mut dyn FnMut(Said)) -> Result<Reply, Fail> {
        for attempt in 0.. {
            let failed = match self.once(body, stop, said) {
                Ok(reply) => return Ok(reply),
                Err(failed) => failed,
            };
            let (Fail::Other(why), true, Some(wait)) = (&failed.fail, failed.again, RETRY_AFTER.get(attempt)) else {
                return Err(failed.fail);
            };
            said(Said::Retry(why, attempt + 1));
            let until = Instant::now() + Duration::from_secs(failed.wait.unwrap_or(0).clamp(*wait, WAIT_MAX));
            while Instant::now() < until {
                if stop.hit() {
                    return Err(Fail::Stopped(String::new()));
                }
                thread::sleep(Duration::from_millis(50));
            }
        }
        unreachable!()
    }

    fn once(&self, body: &Value, stop: &Stop, said: &mut dyn FnMut(Said)) -> Result<Reply, Failed> {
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
                    let _ = send.send(Part::Broke(format!("Could not reach {base} ({e}).")));
                    return;
                }
            };
            let status = answer.status().as_u16();
            let wait = answer.headers().get("Retry-After").and_then(|w| w.to_str().ok()?.trim().parse().ok());
            let reader = answer.into_body().into_reader();
            if status != 200 {
                let mut body = String::new();
                let _ = reader.take(20_000).read_to_string(&mut body);
                let _ = send.send(Part::Refused { status, body, wait });
                return;
            }
            for line in BufReader::new(reader).lines() {
                let part = match line {
                    Ok(line) => Part::Line(line),
                    Err(e) => Part::Broke(format!("The connection broke: {e}")),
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
                return Err(Failed::last(Fail::Stopped(reply.text)));
            }
            let part = match parts.recv_timeout(Duration::from_millis(50)) {
                Ok(part) => part,
                Err(RecvTimeoutError::Timeout) if heard.elapsed() < SILENCE => continue,
                Err(_) => {
                    return Err(Failed::last(Fail::Other("The model stopped answering.".into())));
                }
            };
            heard = Instant::now();
            let line = match part {
                Part::Line(line) => line,
                Part::End if finished => break,
                Part::End => return Err(Failed::broke("The reply ended before it was complete.".into())),
                Part::Broke(why) => return Err(Failed::broke(why)),
                Part::Refused { status, body, wait } => return Err(Failed::refused(status, &body, wait)),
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
                let status = chunk["error"]["code"].as_u64().and_then(|c| u16::try_from(c).ok());
                return Err(Failed::refused(status.unwrap_or(500), data, None));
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
            reply.cut |= choice["finish_reason"] == "length";
            let delta = &choice["delta"];
            let thought = ["reasoning_content", "reasoning"].into_iter().find_map(|key| Some((key, delta[key].as_str().filter(|t| !t.is_empty())?)));
            if let Some((key, text)) = thought {
                reply.thinking_key = key;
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
        reply.calls = calls.0;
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
    let says = |words: &[&str]| words.iter().any(|w| why.contains(w));
    let context = why.contains("context") && says(&["length", "window", "exceed", "size"]);
    // 500 is an error inside a reply that gave no code of its own.
    matches!(status, 400 | 413 | 500) && (context || says(&["prompt is too long", "input token count"]))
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
        let got: Vec<_> = calls.0.iter().map(|c| (c.name.as_str(), c.args.as_str())).collect();
        assert_eq!(got, [("Bash", "{\"command\":1}"), ("Read", "{}")]);
    }
}
