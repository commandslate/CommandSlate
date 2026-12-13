// Timings for Turn diffs' `turns` read on a real transcript, off by default:
// `CS_BENCH_TRANSCRIPT=<file.ndjson> cargo test --release --test thread_work_bench
// -- --ignored --nocapture`. The desktop asks for it on every new chat
// message and every few seconds while a turn runs, so a repeat read is the
// number that matters.

use std::path::PathBuf;
use std::time::Instant;

use cs_engine::link_thread_work::ThreadWork;
use serde_json::json;

#[test]
#[ignore]
fn turns_read() {
    let Ok(source) = std::env::var("CS_BENCH_TRANSCRIPT") else { return };
    let root = std::env::temp_dir().join(format!("cs-turns-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&root);
    let (ws, id) = (root.join("ws"), "t-bench");
    let chat = ws.join("threads").join(id).join("chat");
    std::fs::create_dir_all(&chat).unwrap();
    std::fs::create_dir_all(ws.join("checkpoints")).unwrap();
    let records = vec![json!({"id": id, "dir": format!("threads/{id}"), "title": "t"})];
    let (data, key) = cs_engine::db::place_of(&ws);
    cs_engine::db::write(&data, |tx| cs_engine::db::put_threads(tx, &key, &records).map_err(|e| e.to_string())).unwrap();
    let transcript = chat.join(format!("{id}-claude.ndjson"));
    std::fs::copy(&source, &transcript).unwrap();
    // Twenty turns over one repo that is not one: the counts miss, so the
    // time is the log's and the transcript's reads.
    let repo = root.join("repo").to_string_lossy().into_owned();
    let mut entries = Vec::new();
    for n in 0..20 {
        for phase in ["start", "end"] {
            entries.push(json!({"turn": format!("turn-{n}"), "phase": phase, "at": "2026-11-28T10:00:00.000Z", "repos": {repo.clone(): "abc"}}));
        }
    }
    std::fs::write(ws.join("checkpoints").join(format!("{id}.json")), json!({"entries": entries}).to_string()).unwrap();
    let at: PathBuf = ws.clone();
    let work = ThreadWork { workspace_dir: Box::new(move || Some(at.clone())), record: None };
    let bytes = std::fs::metadata(&transcript).unwrap().len();
    let mut times = Vec::new();
    for _ in 0..10 {
        let start = Instant::now();
        let frame = work.turns("", id, false);
        times.push(start.elapsed().as_micros());
        assert_eq!(frame["ok"], json!(true));
    }
    println!("turns: {bytes} byte transcript, first {} us, repeat best {} us", times[0], times[1..].iter().min().unwrap());
    let _ = std::fs::remove_dir_all(&root);
}

// `CS_BENCH_REPO=<checkout> cargo test --release --test thread_work_bench
// -- --ignored --nocapture search_read`: the Explorer's name search over a
// large checkout, with a query most paths only match letter by letter.
#[test]
#[ignore]
fn search_read() {
    let Ok(repo) = std::env::var("CS_BENCH_REPO") else { return };
    let work = ThreadWork { workspace_dir: Box::new(|| None), record: Some(json!({"folders": [repo]})) };
    let leaf = std::path::Path::new(&repo).file_name().unwrap().to_string_lossy().into_owned();
    let mut best = u128::MAX;
    let mut hits = 0;
    for _ in 0..10 {
        let start = Instant::now();
        let frame = work.search("", "", &leaf, "srvts");
        best = best.min(start.elapsed().as_micros());
        hits = frame["paths"].as_array().map_or(0, Vec::len);
    }
    println!("search: best {best} us, {hits} hits");
}
