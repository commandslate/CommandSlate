// A long live thread's pipe lines kept and read as the engine keeps and
// reads them, off by default: `CS_BENCH_TRANSCRIPT=<file.ndjson> cargo test
// --release --test live_lines_bench -- --ignored --nocapture`. The
// transcript's stdout lines go through a session's buffer until 32 MiB have
// passed (it keeps the last 8), then the chat is read as a live chat is:
// its lines fetched for a fold, the buffer copied out for a projection, and
// an attach's catch-up.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use cs_engine::chat_cache::{ChatCache, Fetched};
use cs_engine::pipe::LineBuffer;
use cs_engine::protocol::Line;

struct Counting;

static BYTES: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        BYTES.fetch_add(layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new: usize) -> *mut u8 {
        BYTES.fetch_add(new, Ordering::Relaxed);
        unsafe { System.realloc(ptr, layout, new) }
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

fn status_kb(field: &str) -> usize {
    std::fs::read_to_string("/proc/self/status")
        .unwrap_or_default()
        .lines()
        .find(|l| l.starts_with(field))
        .and_then(|l| l.split_whitespace().nth(1)?.parse().ok())
        .unwrap_or(0)
}

#[test]
#[ignore]
fn live_thread_lines() {
    let Ok(source) = std::env::var("CS_BENCH_TRANSCRIPT") else { return };
    let raw: Vec<Vec<u8>> = std::fs::read_to_string(source)
        .unwrap()
        .lines()
        .filter_map(|l| serde_json::from_str::<serde_json::Value>(l).ok())
        .filter(|r| r["kind"] == "raw")
        .filter_map(|r| Some(r["line"].as_str()?.as_bytes().to_vec()))
        .collect();
    let rss_start = status_kb("VmRSS:");
    let mut buffer = LineBuffer::default();
    let (mut passed, mut i) = (0usize, 0usize);
    let start = Instant::now();
    let b0 = BYTES.load(Ordering::Relaxed);
    while passed < 32 << 20 {
        let bytes = raw[i % raw.len()].clone();
        i += 1;
        passed += bytes.len();
        // As `pipe_lines` takes them: the line kept, and one handed on.
        let line = buffer.add(0, bytes);
        std::hint::black_box(&line);
    }
    let fill_ms = start.elapsed().as_secs_f64() * 1000.0;
    let fill_alloc = BYTES.load(Ordering::Relaxed) - b0;
    let held = status_kb("VmRSS:");
    let dir = std::env::temp_dir().join(format!("cs-live-bench-{}", std::process::id()));
    let _ = std::fs::create_dir_all(&dir);
    let path = dir.join("chat.ndjson");
    std::fs::write(&path, "").unwrap();
    let b0 = BYTES.load(Ordering::Relaxed);
    let start = Instant::now();
    let reads = 20;
    for _ in 0..reads {
        // A fold built from the live lines, as a chat opened mid-turn is.
        let fetch = |_: &dyn Fn(&str) -> Option<i64>| Some(Fetched { sid: "s".into(), lines: buffer.since(0), recorded_here: false });
        let cache = ChatCache::build_fetching(&path, "claude", Vec::new(), &fetch, 0).unwrap();
        std::hint::black_box(cache.len());
        drop(cache);
        // The buffer copied out whole (`live_lines`) and an attach's catch-up.
        let copied: Vec<Line> = buffer.since(0);
        let catch_up: Vec<Line> = buffer.since(buffer.last_seq() / 2);
        std::hint::black_box((copied.len(), catch_up.len()));
    }
    let read_ms = start.elapsed().as_secs_f64() * 1000.0 / reads as f64;
    let read_alloc = (BYTES.load(Ordering::Relaxed) - b0) / reads;
    println!(
        "{} MiB through, {} MiB kept: fill {fill_ms:.0} ms, {} MiB allocated; a read {read_ms:.1} ms, {} MiB allocated; RSS start {} KiB, held {} KiB, peak {} KiB",
        passed >> 20,
        buffer.bytes() >> 20,
        fill_alloc >> 20,
        read_alloc >> 20,
        rss_start,
        held,
        status_kb("VmHWM:"),
    );
    let _ = std::fs::remove_dir_all(&dir);
}
