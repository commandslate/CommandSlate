use std::io::Write;

use serde_json::{json, Value};

use super::*;
use crate::protocol::Line;

/// A scratch dir of its own for each test.
fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("cs-chat-cache-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir.join("chat.ndjson")
}

fn turn(text: &str, id: &str, at: u32) -> String {
    json!({"v": 1, "ts": format!("2026-11-19T03:45:{:02}.000Z", at % 60), "provider": "claude", "kind": "turn", "role": "user", "text": text, "id": id}).to_string()
}

fn raw(sid: &str, seq: i64, line: &Value) -> String {
    json!({"v": 1, "ts": format!("2026-11-19T03:46:{:02}.000Z", seq % 60), "provider": "claude", "kind": "raw", "sid": sid, "seq": seq, "line": line.to_string()}).to_string()
}

fn rewind(turn: &str) -> String {
    json!({"v": 1, "ts": "2026-11-19T03:47:00.000Z", "provider": "claude", "kind": "rewind", "id": turn}).to_string()
}

fn reply(text: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
}

fn delta(text: &str) -> Value {
    json!({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}})
}

fn tool_use(id: &str, command: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "Bash", "input": {"command": command}}]}})
}

fn edit(id: &str) -> Value {
    json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": id, "name": "Edit", "input": {"file_path": "lib/a.dart", "old_string": "a\nb", "new_string": "a\nc\nd"}}]}})
}

fn tool_result(id: &str, out: &str) -> Value {
    json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": id, "content": out, "is_error": false}]}})
}

fn done() -> Value {
    json!({"type": "result", "subtype": "success", "is_error": false, "result": "", "usage": {"output_tokens": 12}})
}

/// A long working session: turns, streamed text, steps, edits and their
/// results, as the transcript would hold them, one record a line.
fn session(sid: &str, turns: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut seq = 0;
    let mut line = |v: Value, out: &mut Vec<String>| {
        seq += 1;
        out.push(raw(sid, seq, &v));
    };
    for t in 0..turns {
        out.push(turn(&format!("Do part {t}"), &format!("turn-{t}"), t as u32));
        line(delta("Looking "), &mut out);
        line(delta("at it."), &mut out);
        line(reply("Looking at it."), &mut out);
        for s in 0..4 {
            let id = format!("tu-{t}-{s}");
            line(if s == 2 { edit(&id) } else { tool_use(&id, &format!("ls {s}")) }, &mut out);
            line(tool_result(&id, &format!("output of {s}\n").repeat(30)), &mut out);
        }
        line(reply(&format!("Done with part {t}.")), &mut out);
        line(done(), &mut out);
    }
    out
}

/// Every message a fresh read of [path] makes, in full, the trailing
/// half-written line left out as the cache leaves it.
fn fresh(path: &Path, live: Option<&Live<'_>>) -> Vec<Value> {
    let bytes = std::fs::read(path).unwrap_or_default();
    let whole = bytes.iter().rposition(|b| *b == b'\n').map_or(0, |i| i + 1);
    let text = String::from_utf8_lossy(&bytes[..whole]).into_owned();
    let lines = live.map(|l| crate::team::LiveLines { sid: l.sid, lines: l.lines });
    let chat = crate::team::project_desk_chat("claude", &text, lines, Vec::new()).unwrap();
    chat.messages
        .iter()
        .map(|m| {
            let mut v = m.to_json();
            if let (Some(extra), Value::Object(o)) = (chat.extras.get(&m.id), &mut v) {
                o.extend(extra.clone());
            }
            v
        })
        .collect()
}

fn all(cache: &ChatCache) -> Vec<Value> {
    (0..cache.len()).map(|i| cache.message_json(i, false).unwrap()).collect()
}

/// Times a live line is stamped with as it is read; the rest must match.
fn timeless(messages: Vec<Value>) -> Vec<Value> {
    messages
        .into_iter()
        .map(|mut m| {
            if let Value::Object(o) = &mut m {
                o.remove("at");
                o.remove("resolvedAt");
            }
            m
        })
        .collect()
}

fn append(path: &Path, text: &str) {
    append_bytes(path, text.as_bytes());
}

fn append_bytes(path: &Path, bytes: &[u8]) {
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
    f.write_all(bytes).unwrap();
}

fn assert_lines_eq(cache: &[Value], fresh: &[Value], when: &str) {
    assert_eq!(cache.len(), fresh.len(), "{when}: message count");
    for (k, (a, b)) in cache.iter().zip(fresh).enumerate() {
        assert_eq!(a, b, "{when}: message {k}");
    }
}

/// A client's copy of the chat, kept up to date by `since`.
struct Copy {
    epoch: u64,
    version: u64,
    messages: Vec<Value>,
}

impl Copy {
    fn first(cache: &ChatCache) -> Copy {
        Copy { epoch: cache.epoch, version: cache.version, messages: all(cache) }
    }

    fn update(&mut self, cache: &ChatCache) {
        if cache.epoch != self.epoch {
            *self = Copy::first(cache);
            return;
        }
        let (changed, removed) = cache.since(self.version, 0);
        self.messages.retain(|m| !removed.iter().any(|id| m["id"] == json!(id)));
        for i in changed {
            let m = cache.message_json(i, false).unwrap();
            match self.messages.iter().position(|o| o["id"] == m["id"]) {
                Some(at) => self.messages[at] = m,
                None => self.messages.push(m),
            }
        }
        self.version = cache.version;
    }
}

#[test]
fn incremental_projection_matches_a_full_one_as_lines_are_appended() {
    let path = scratch("append");
    let lines = session("s", 4);
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let mut copy = Copy::first(&cache);
    for (k, line) in lines.iter().enumerate() {
        // Half a line first, as a writer caught mid-write leaves it.
        let (head, rest) = line.split_at(line.len() / 2);
        append(&path, head);
        cache.catch_up(None, &[], 0);
        append(&path, &format!("{rest}\n"));
        cache.catch_up(None, &[], 0);
        copy.update(&cache);
        let fresh = fresh(&path, None);
        assert_lines_eq(&all(&cache), &fresh, &format!("after line {k}"));
        // Deltas on the first read make what a fresh read does.
        assert_lines_eq(&copy.messages, &fresh, &format!("deltas after line {k}"));
    }
    assert!(cache.len() > 20);
}

#[test]
fn a_streamed_reply_is_the_tail_until_its_message_replaces_it() {
    let path = scratch("tail");
    append(&path, &format!("{}\n{}\n", turn("hi", "t1", 1), raw("s", 1, &delta("Hel"))));
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let mut copy = Copy::first(&cache);
    assert_eq!(cache.message(cache.len() - 1).unwrap().text, "Hel");
    append(&path, &format!("{}\n", raw("s", 2, &delta("lo"))));
    assert!(cache.catch_up(None, &[], 0));
    copy.update(&cache);
    assert_eq!(copy.messages.last().unwrap()["text"], "Hello");
    append(&path, &format!("{}\n", raw("s", 3, &reply("Hello"))));
    cache.catch_up(None, &[], 0);
    copy.update(&cache);
    // One reply, not the streamed one beside it.
    assert_lines_eq(&copy.messages, &fresh(&path, None), "finished");
    // Nothing new: nothing moves, and the version holds.
    let version = cache.version;
    assert!(!cache.catch_up(None, &[], 0));
    assert_eq!(cache.version, version);
}

#[test]
fn live_lines_ahead_of_the_transcript_fold_in_and_are_not_taken_twice() {
    let path = scratch("live");
    let lines = session("s", 2);
    // The transcript holds the first turn; the live session has every line.
    let first_turn = lines.iter().position(|l| l.contains("Do part 1")).unwrap();
    append(&path, &(lines[..first_turn].join("\n") + "\n"));
    let live_lines: Vec<Line> = lines
        .iter()
        .filter_map(|l| {
            let r: Value = serde_json::from_str(l).unwrap();
            let seq = r.get("seq")?.as_i64()?;
            Some(Line { seq, stream: 0, bytes: r["line"].as_str().unwrap().as_bytes().into() })
        })
        .collect();
    // Up to the second turn's operator message, then all of it.
    let before_turn: Vec<Line> = live_lines.iter().filter(|l| l.seq <= 16).cloned().collect();
    let live = Live { sid: "s", lines: &before_turn, recorded_here: false };
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), Some(&live), 0).unwrap();
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&live))), "built");
    // The rest of the turn's lines go to the transcript; the live session
    // runs ahead with all of them.
    let live = Live { sid: "s", lines: &live_lines, recorded_here: false };
    append(&path, &(lines[first_turn..].join("\n") + "\n"));
    let epoch = cache.epoch;
    cache.catch_up(Some(&live), &[], 0);
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&live))), "caught up");
    // The operator's turn record stood among lines folded ahead: built again.
    assert_ne!(cache.epoch, epoch, "rebuilt when a record lands between live lines");

    // Lines folded ahead, then recorded: no rebuild, same chat.
    let path = scratch("live-recorded");
    append(&path, &(lines[..first_turn + 3].join("\n") + "\n"));
    let live = Live { sid: "s", lines: &live_lines, recorded_here: false };
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), Some(&live), 0).unwrap();
    let epoch = cache.epoch;
    let ahead = timeless(all(&cache));
    assert_lines_eq(&ahead, &timeless(fresh(&path, Some(&live))), "ahead");
    append(&path, &(lines[first_turn + 3..].join("\n") + "\n"));
    cache.catch_up(Some(&live), &[], 0);
    assert_eq!(cache.epoch, epoch);
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&live))), "recorded");
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, None)), "as the transcript has it");

    // The engine records its own session's lines: they come from the file.
    let path = scratch("live-here");
    append(&path, &(lines[..first_turn].join("\n") + "\n"));
    let here = Live { sid: "s", lines: &live_lines, recorded_here: true };
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), Some(&here), 0).unwrap();
    assert_lines_eq(&all(&cache), &fresh(&path, None), "recorded here");
    append(&path, &(lines[first_turn..].join("\n") + "\n"));
    cache.catch_up(Some(&here), &[], 0);
    assert_lines_eq(&all(&cache), &fresh(&path, Some(&here)), "recorded here, caught up");
}

#[test]
fn a_restart_or_a_session_gone_with_lines_ahead_builds_again() {
    let path = scratch("restart");
    let lines = session("s", 1);
    append(&path, &(lines[..3].join("\n") + "\n"));
    let live_lines = vec![Line { seq: 3, stream: 0, bytes: reply("Ahead").to_string().into_bytes().into() }];
    let live = Live { sid: "s", lines: &live_lines, recorded_here: false };
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), Some(&live), 0).unwrap();
    assert!(all(&cache).iter().any(|m| m["text"] == "Ahead"));
    // The process went without its line being written: a fresh read has no such line.
    cache.catch_up(None, &[], 0);
    assert_lines_eq(&all(&cache), &fresh(&path, None), "session gone");
    // A new session's lines, the engine restarted with nothing cached.
    let next = vec![Line { seq: 1, stream: 0, bytes: reply("New session").to_string().into_bytes().into() }];
    let live = Live { sid: "s2", lines: &next, recorded_here: false };
    cache.catch_up(Some(&live), &[], 0);
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&live))), "new session");
    let rebuilt = ChatCache::build(&path, "claude", Vec::new(), Some(&live), 0).unwrap();
    assert_lines_eq(&timeless(all(&cache)), &timeless(all(&rebuilt)), "as a restarted engine builds it");
}

#[test]
fn a_rewind_a_rewritten_file_and_a_compaction_match_a_full_projection() {
    let path = scratch("rewind");
    let lines = session("s", 3);
    append(&path, &(lines.join("\n") + "\n"));
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let mut copy = Copy::first(&cache);
    append(&path, &format!("{}\n", rewind("turn-1")));
    cache.catch_up(None, &[], 0);
    copy.update(&cache);
    assert_lines_eq(&all(&cache), &fresh(&path, None), "rewound");
    assert_lines_eq(&copy.messages, &fresh(&path, None), "rewound, by deltas");
    assert!(!all(&cache).iter().any(|m| m["text"] == "Do part 2"));

    // The file written again, shorter.
    std::fs::write(&path, lines[..5].join("\n") + "\n").unwrap();
    cache.catch_up(None, &[], 0);
    assert_lines_eq(&all(&cache), &fresh(&path, None), "rewritten");

    // `/compact`, and a Codex compaction that runs, then finishes.
    let path = scratch("compact");
    append(&path, &format!("{}\n", turn("/compact", "tc", 1)));
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    append(&path, &(lines[..6].join("\n") + "\n"));
    cache.catch_up(None, &[], 0);
    assert_lines_eq(&all(&cache), &fresh(&path, None), "after /compact");

    let path = scratch("codex-compact");
    let codex = |seq: i64, v: Value| {
        json!({"v": 1, "ts": "2026-11-19T03:46:00.000Z", "provider": "codex", "kind": "raw", "sid": "c", "seq": seq, "line": v.to_string()})
            .to_string()
    };
    let item = |method: &str| json!({"method": method, "params": {"item": {"type": "contextCompaction", "id": "k"}}});
    append(&path, &format!("{}\n", codex(1, item("item/started"))));
    let mut cache = ChatCache::build(&path, "codex", Vec::new(), None, 0).unwrap();
    let mut copy = Copy::first(&cache);
    assert_eq!(copy.messages.last().unwrap()["compacting"], json!(true));
    append(&path, &format!("{}\n", codex(2, item("item/completed"))));
    assert!(cache.catch_up(None, &[], 0));
    copy.update(&cache);
    let text = std::fs::read_to_string(&path).unwrap();
    let full = crate::team::project_desk_chat("codex", &text, None, Vec::new()).unwrap();
    assert_eq!(full.messages.len(), copy.messages.len());
    assert_eq!(copy.messages.last().unwrap().get("compacting"), None, "the compaction finished");
}

#[test]
fn paging_by_turns_returns_every_message_once_in_order() {
    let path = scratch("pages");
    append(&path, &(session("s", 7).join("\n") + "\n"));
    let cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let mut start = cache.last_turns(2);
    let mut pages = vec![(start, cache.len())];
    // The newest two turns: two operator messages, and what followed them.
    let opens = |from: usize, to: usize| (from..to).filter(|&i| cache.message(i).unwrap().kind == Kind::User).count();
    assert_eq!(opens(start, cache.len()), 2);
    while start > 0 {
        let cursor = cache.message(start).unwrap().id.clone();
        let from = cache.turns_before(&cursor, 3).unwrap();
        assert!(from < start);
        assert!(opens(from, start) <= 3);
        pages.push((from, start));
        start = from;
    }
    let mut seen: Vec<usize> = pages.iter().rev().flat_map(|&(a, b)| a..b).collect();
    let n = seen.len();
    seen.dedup();
    assert_eq!(seen.len(), n, "no repeats");
    assert_eq!(seen, (0..cache.len()).collect::<Vec<_>>(), "no gaps, in order");
    // Each page starts a turn: a turn is never split.
    for &(from, _) in &pages {
        assert!(from == 0 || cache.message(from).unwrap().kind == Kind::User);
    }
    assert!(cache.turns_before("nothing", 3).is_none());
}

#[test]
fn a_slim_step_carries_its_summary_and_the_full_read_the_rest() {
    let path = scratch("slim");
    append(&path, &(session("s", 1).join("\n") + "\n"));
    let cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let i = (0..cache.len()).find(|&i| !cache.message(i).unwrap().diff.is_empty()).unwrap();
    let slim = cache.message_json(i, true).unwrap();
    let full = cache.message_json(i, false).unwrap();
    assert_eq!(slim["slim"], json!(true));
    assert!(slim.get("diff").is_none() && slim.get("result").is_none());
    let diff = full["diff"].as_str().unwrap();
    let count = |c: char, skip: &str| diff.split('\n').filter(|l| l.starts_with(c) && !l.starts_with(skip)).count();
    assert_eq!(slim["diffStat"], json!({"added": count('+', "+++"), "removed": count('-', "---")}));
    assert!(full["diff"].as_str().is_some_and(|d| !d.is_empty()));
    assert_eq!(slim["text"], full["text"]);
    assert_eq!(slim["tool"], full["tool"]);
    // A reply is never cut.
    let r = (0..cache.len()).find(|&i| cache.message(i).unwrap().kind == Kind::Assistant).unwrap();
    assert_eq!(cache.message_json(r, true), cache.message_json(r, false));
}

#[test]
fn a_turn_that_refers_to_threads_reads_back_with_them_and_another_without() {
    let path = scratch("thread-refs");
    let refs = json!([{"threadId": "t-auth", "title": "Fix the login redirect"}]);
    let referring = crate::thread_chat::user_turn_record_referring("claude", "Do it that way", Some("turn-a"), refs.as_array().unwrap());
    append(&path, &format!("{referring}\n{}\n", turn("And the rest", "turn-b", 1)));
    let cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let said = |words: &str| all(&cache).into_iter().find(|m| m["text"] == json!(words)).unwrap();
    assert_eq!(said("Do it that way")["threadRefs"], refs);
    assert!(said("And the rest").get("threadRefs").is_none());
}

#[test]
fn find_reaches_every_message_loaded_or_not() {
    let path = scratch("find");
    append(&path, &(session("s", 5).join("\n") + "\n"));
    let cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let hits = cache.find("DO PART 0", 100);
    assert_eq!(hits.len(), 1, "the oldest operator message: {hits:?}");
    assert!(cache.index_of(&hits[0].0).unwrap() < cache.last_turns(2));
    assert_eq!(cache.find("done with part", 100).len(), 5);
    assert!(cache.find("", 100).is_empty());
}

/// A real transcript (`CS_REPLAY_TRANSCRIPT`) written a chunk at a time,
/// the cache checked against a fresh read at each step.
#[test]
#[ignore]
fn a_real_transcript_replayed_in_chunks_matches_a_full_projection() {
    let Ok(source) = std::env::var("CS_REPLAY_TRANSCRIPT") else { return };
    let bytes = std::fs::read(source).unwrap();
    let path = scratch("replay");
    let steps = 40;
    let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
    let mut copy = Copy::first(&cache);
    for k in 1..=steps {
        let to = bytes.len() * k / steps;
        let from = bytes.len() * (k - 1) / steps;
        append_bytes(&path, &bytes[from..to]);
        cache.catch_up(None, &[], 0);
        copy.update(&cache);
        let fresh = fresh(&path, None);
        assert_lines_eq(&all(&cache), &fresh, &format!("step {k}"));
        assert_lines_eq(&copy.messages, &fresh, &format!("deltas at step {k}"));
    }
}

/// The lines of [lines] a live session printed, by seq.
fn live_of(lines: &[String]) -> Vec<Line> {
    lines
        .iter()
        .filter_map(|l| {
            let r: Value = serde_json::from_str(l).unwrap();
            let seq = r.get("seq")?.as_i64()?;
            Some(Line { seq, stream: 0, bytes: r["line"].as_str().unwrap().as_bytes().into() })
        })
        .collect()
}

#[test]
fn a_fetching_fold_asks_only_for_the_lines_past_what_it_holds_and_reads_as_a_full_one() {
    let path = scratch("fetching");
    let lines = session("s", 3);
    let live_lines = live_of(&lines);
    let first_turn = lines.iter().position(|l| l.contains("Do part 1")).unwrap();
    append(&path, &(lines[..first_turn].join("\n") + "\n"));
    let asked = std::cell::RefCell::new(Vec::new());
    let shown = std::cell::Cell::new(live_lines.len() - 6);
    // The session's buffer, as the engine's fetch copies it out.
    let fetch = |after: &dyn Fn(&str) -> Option<i64>| {
        let from = after("s");
        asked.borrow_mut().push(from);
        let lines: Vec<Line> = live_lines[..shown.get()].iter().filter(|l| from.is_none_or(|f| l.seq > f)).cloned().collect();
        Some(Fetched { sid: "s".into(), lines, recorded_here: false })
    };
    let mut cache = ChatCache::build_fetching(&path, "claude", Vec::new(), &fetch, 0).unwrap();
    let recorded = live_of(&lines[..first_turn]).last().unwrap().seq;
    assert_eq!(asked.borrow().last(), Some(&Some(recorded)), "the build asks past what the transcript holds");
    let whole = Live { sid: "s", lines: &live_lines[..shown.get()], recorded_here: false };
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&whole))), "built");

    // More lines come: the next fold asks past the newest it folded ahead.
    let epoch = cache.epoch;
    let ahead = live_lines[shown.get() - 1].seq;
    shown.set(live_lines.len());
    assert!(cache.catch_up_fetching(&fetch, &[], 0));
    assert_eq!(asked.borrow().last(), Some(&Some(ahead)));
    assert_eq!(cache.epoch, epoch, "folded on, not built again");
    let whole = Live { sid: "s", lines: &live_lines, recorded_here: false };
    assert_lines_eq(&timeless(all(&cache)), &timeless(fresh(&path, Some(&whole))), "folded on");

    // The transcript catches up with lines between them: built again, the
    // build asking afresh past what the file holds.
    append(&path, &(lines[first_turn..].join("\n") + "\n"));
    cache.catch_up_fetching(&fetch, &[], 0);
    assert_ne!(cache.epoch, epoch);
    assert_eq!(asked.borrow().last(), Some(&Some(live_lines.last().unwrap().seq)));
    assert_lines_eq(&all(&cache), &fresh(&path, None), "as the transcript has it");
}

#[test]
fn caches_past_the_budget_go_least_recently_read_first_and_the_one_read_stays() {
    let path = scratch("trim");
    append(&path, &(session("s", 1).join("\n") + "\n"));
    let mut all: HashMap<PathBuf, Held> = HashMap::new();
    let at = |n: u64| Instant::now() - Duration::from_secs(100 - n);
    for (n, name) in ["a", "b", "c"].iter().enumerate() {
        let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
        cache.bytes = 10;
        cache.last_used = at(n as u64);
        all.insert(PathBuf::from(name), Arc::new(Mutex::new(cache)));
    }
    // Under the budget: all stay.
    trim_in(&mut all, Path::new("a"), 30);
    assert_eq!(all.len(), 3);
    // Over it: the least recently read goes, never the one being read.
    trim_in(&mut all, Path::new("a"), 20);
    assert!(all.contains_key(Path::new("a")) && !all.contains_key(Path::new("b")) && all.contains_key(Path::new("c")));
    // One being read elsewhere stays too, though it is over on its own.
    let c = all[Path::new("c")].clone();
    let _reading = c.lock().unwrap();
    trim_in(&mut all, Path::new("a"), 0);
    assert_eq!(all.len(), 2);
    // Past [KEPT] the oldest go whatever they weigh.
    drop(_reading);
    for n in 0..KEPT + 3 {
        let mut cache = ChatCache::build(&path, "claude", Vec::new(), None, 0).unwrap();
        cache.bytes = 0;
        cache.last_used = at(n as u64);
        all.insert(PathBuf::from(format!("k{n}")), Arc::new(Mutex::new(cache)));
    }
    trim_in(&mut all, Path::new("a"), usize::MAX);
    assert_eq!(all.len(), KEPT);
    assert!(all.contains_key(Path::new("a")));
}

/// A teammate's view (`team::ChatView`) as both of its reads give it.
fn view_json(v: &crate::team::ChatView) -> Value {
    json!({
        "messages": timeless(v.messages.iter().map(|m| m.to_json()).collect()),
        "working": v.working,
        "lastReply": v.last_reply,
        "proposalReply": v.proposal_reply,
        "streaming": v.streaming,
        "errored": v.errored,
    })
}

#[test]
fn a_teammate_chat_kept_between_reads_reads_as_a_full_projection() {
    let path = scratch("teammate");
    let mut lines = session("s", 40);
    // A finished turn proposing a thread, then one still streaming.
    let thread = "Start it?\n```commandslate-thread\n{\"title\": \"Fix it\", \"brief\": \"It breaks.\"}\n```";
    lines.push(turn("Any issues?", "turn-p", 50));
    lines.push(raw("s", 900, &reply(thread)));
    lines.push(raw("s", 901, &done()));
    lines.push(turn("And now?", "turn-q", 51));
    lines.push(raw("s", 902, &delta("Still ")));
    lines.push(raw("s", 903, &delta("going")));
    let roots = Vec::new();
    let mut held = None;
    for (k, line) in lines.iter().enumerate() {
        append(&path, &format!("{line}\n"));
        if k % 7 != 0 && k + 1 != lines.len() {
            continue;
        }
        let none = |_: &dyn Fn(&str) -> Option<i64>| None;
        let cache = open_as(&path, "claude", roots.clone(), false, &none, 0).unwrap();
        if let Some(before) = &held {
            assert!(Arc::ptr_eq(before, &cache), "kept, not built again");
        }
        let c = cache.lock().unwrap();
        let working = c.peek(false, 0).working;
        let text = std::fs::read_to_string(&path).unwrap();
        let (desk, runs) = crate::team::project_chat_with_workflows("claude", &text, None, roots.clone()).unwrap();
        let cached = crate::team::cached_view(&c, working, &roots, false);
        assert_eq!(view_json(&cached), view_json(&desk), "desk read after line {k}");
        let none = std::collections::HashSet::new();
        assert_eq!(c.fold().workflows().finish_read(false, &none, 0), runs.finish_read(false, &none, 0));
        let phone = crate::team::project_chat("claude", &text, None, roots.clone()).unwrap();
        let fitted = crate::team::cached_view(&c, working, &roots, true);
        assert_eq!(view_json(&fitted), view_json(&phone), "phone read after line {k}");
        drop(c);
        held = Some(cache);
    }
    let last = held.unwrap();
    let c = last.lock().unwrap();
    let view = crate::team::cached_view(&c, c.peek(false, 0).working, &roots, false);
    assert!(view.working && view.streaming, "the last turn still streams");
    assert!(view.thread().is_some(), "the finished turn's thread stands");
    assert_eq!(view.messages.len(), crate::team::MAX_MESSAGES);
}
