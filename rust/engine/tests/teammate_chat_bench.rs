// A long teammate chat read as the team requests read it, off by default:
// `CS_BENCH_TRANSCRIPT=<file.ndjson> CS_BENCH_MODE=full|cached cargo test
// --release --test teammate_chat_bench -- --ignored --nocapture`. Each mode in
// its own run, so the peak RSS is that mode's. The transcript is replayed into
// a scratch file, its last part a line a read, as a live chat grows.

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;

use cs_engine::{chat_cache, team};

struct Counting;

static ALLOCS: AtomicUsize = AtomicUsize::new(0);
static BYTES: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
        BYTES.fetch_add(layout.size(), Ordering::Relaxed);
        unsafe { System.alloc(layout) }
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new: usize) -> *mut u8 {
        ALLOCS.fetch_add(1, Ordering::Relaxed);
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
fn teammate_reads() {
    let Ok(source) = std::env::var("CS_BENCH_TRANSCRIPT") else { return };
    let cached = std::env::var("CS_BENCH_MODE").as_deref() == Ok("cached");
    let text = std::fs::read_to_string(source).unwrap();
    let lines: Vec<&str> = text.lines().collect();
    let reads = 200.min(lines.len() / 2);
    let head = lines.len() - reads;
    let dir = std::env::temp_dir().join(format!("cs-teammate-bench-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("team-mate-claude.ndjson");
    std::fs::write(&path, lines[..head].join("\n") + "\n").unwrap();
    let rss_before = status_kb("VmRSS:");
    let mut times = Vec::new();
    let (mut allocs, mut bytes) = (0, 0);
    let mut shown = 0;
    for k in 0..reads {
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f, "{}", lines[head + k]).unwrap();
        drop(f);
        let (a0, b0) = (ALLOCS.load(Ordering::Relaxed), BYTES.load(Ordering::Relaxed));
        let start = Instant::now();
        let view = if cached {
            let none = |_: &dyn Fn(&str) -> Option<i64>| None;
            let cache = chat_cache::open_as(&path, "claude", Vec::new(), false, &none, 0).unwrap();
            let c = cache.lock().unwrap();
            let working = c.peek(false, 0).working;
            let runs = c.fold().workflows();
            (team::cached_view(&c, working, &[], false), runs)
        } else {
            let text = std::fs::read_to_string(&path).unwrap();
            team::project_chat_with_workflows("claude", &text, None, Vec::new()).unwrap()
        };
        let took = start.elapsed();
        if k > 0 {
            // The first read builds either way.
            times.push(took.as_secs_f64() * 1000.0);
            allocs += ALLOCS.load(Ordering::Relaxed) - a0;
            bytes += BYTES.load(Ordering::Relaxed) - b0;
        }
        shown = view.0.messages.len();
    }
    times.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let n = times.len();
    println!(
        "{}: {} bytes, {reads} reads, {shown} shown; per read median {:.2} ms p95 {:.2} ms, {} allocs, {} KiB allocated; RSS {} -> {} KiB, peak {} KiB",
        if cached { "cached" } else { "full" },
        text.len(),
        times[n / 2],
        times[n * 95 / 100],
        allocs / n,
        bytes / n / 1024,
        rss_before,
        status_kb("VmRSS:"),
        status_kb("VmHWM:"),
    );
    let _ = std::fs::remove_dir_all(&dir);
}
