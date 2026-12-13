// Timings for a thread chat's projection on a real transcript, off by
// default: `CS_BENCH_TRANSCRIPT=<file.ndjson> cargo test --release --test
// desk_chat_bench -- --ignored --nocapture`.

use std::time::Instant;

use cs_engine::team;

fn transcript() -> Option<String> {
    let path = std::env::var("CS_BENCH_TRANSCRIPT").ok()?;
    Some(std::fs::read_to_string(path).expect("transcript"))
}

#[test]
#[ignore]
fn full_projection() {
    let Some(text) = transcript() else { return };
    let mut best = u128::MAX;
    let mut size = 0;
    for _ in 0..5 {
        let start = Instant::now();
        let chat = team::project_desk_chat("claude", &text, None, Vec::new()).unwrap();
        let from = chat.messages.len().saturating_sub(400);
        let shown: Vec<_> = chat.messages[from..].iter().map(|m| m.to_json()).collect();
        size = serde_json::to_vec(&shown).unwrap().len();
        best = best.min(start.elapsed().as_millis());
        let turns = chat.messages.iter().filter(|m| m.kind.name() == "user").count();
        let tools = chat.messages.iter().filter(|m| m.kind.name() == "tool").count();
        println!("messages {} turns {turns} tools {tools}", chat.messages.len());
    }
    println!("full projection: {} bytes in, best {best} ms, last 400 messages {size} bytes", text.len());
}
