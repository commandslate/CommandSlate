// Test builds only: the system allocator, counting on each thread what it
// allocates, so a test can measure what a piece of work costs on its own
// thread while the others run beside it.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

pub struct Counting;

thread_local! {
    static ALLOCS: Cell<u64> = const { Cell::new(0) };
    static BYTES: Cell<u64> = const { Cell::new(0) };
    static LIVE: Cell<i64> = const { Cell::new(0) };
    static PEAK: Cell<i64> = const { Cell::new(0) };
}

fn note(bytes: usize, sign: i64) {
    // A thread being torn down has no counters left: its frees go uncounted.
    let _ = LIVE.try_with(|l| {
        l.set(l.get() + sign * bytes as i64);
        let _ = PEAK.try_with(|p| p.set(p.get().max(l.get())));
    });
    if sign > 0 {
        let _ = ALLOCS.try_with(|a| a.set(a.get() + 1));
        let _ = BYTES.try_with(|b| b.set(b.get() + bytes as u64));
    }
}

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        note(layout.size(), 1);
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        note(layout.size(), -1);
        unsafe { System.dealloc(ptr, layout) }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        note(layout.size(), -1);
        note(new_size, 1);
        unsafe { System.realloc(ptr, layout, new_size) }
    }
}

/// What this thread has allocated so far: how many times, how many bytes,
/// and how many are still held.
#[derive(Clone, Copy, Debug)]
pub struct Count {
    pub allocs: u64,
    pub bytes: u64,
    pub live: i64,
    /// The most held at once, over what was held at the start.
    pub peak: i64,
}

pub fn now() -> Count {
    Count { allocs: ALLOCS.with(Cell::get), bytes: BYTES.with(Cell::get), live: LIVE.with(Cell::get), peak: PEAK.with(Cell::get) }
}

/// What [f] allocated on this thread, what it still holds after, and the
/// most it held at once.
pub fn measure<T>(f: impl FnOnce() -> T) -> (T, Count) {
    let before = now();
    PEAK.with(|p| p.set(before.live));
    let out = f();
    let after = now();
    let count = Count {
        allocs: after.allocs - before.allocs,
        bytes: after.bytes - before.bytes,
        live: after.live - before.live,
        peak: after.peak - before.live,
    };
    (out, count)
}
