//! A mutex lock that survives a poisoned mutex.
//!
//! The engine is the session host: one panic while a request holds the
//! shared state must not make every later `lock()` panic too, which would
//! take down every PTY and chat the host keeps alive. Each guarded value is
//! left consistent between statements, so the guard a panicking holder left
//! behind is taken as it is.

use std::sync::{Mutex, MutexGuard, PoisonError};

pub trait Locked<T: ?Sized> {
    /// The guard, whether or not a holder panicked.
    fn locked(&self) -> MutexGuard<'_, T>;
}

impl<T: ?Sized> Locked<T> for Mutex<T> {
    fn locked(&self) -> MutexGuard<'_, T> {
        self.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    #[test]
    fn a_panic_while_held_leaves_the_lock_usable() {
        let m = Arc::new(Mutex::new(1));
        let held = Arc::clone(&m);
        let _ = std::thread::spawn(move || {
            let mut g = held.locked();
            *g = 2;
            panic!("panics while holding the lock");
        })
        .join();
        assert!(m.is_poisoned());
        assert_eq!(*m.locked(), 2);
        *m.locked() = 3;
        assert_eq!(*m.locked(), 3);
    }
}
