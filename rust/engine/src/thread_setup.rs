//! The threads whose repos are being put on them, and the chats of theirs
//! being launched. A chat waits to launch while its thread is being set up,
//! so its briefing names every checkout the operator tagged; a repo added to
//! a thread waits for a launch already under way, so it can tell whether
//! that chat must be relaunched to hear of it. Cutting a worktree fetches
//! first, so on a slow network a chat started meanwhile (a pre-warm, a send,
//! a goal) used to launch with no repos and never hear of them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::sync::Notify;

use crate::sync::Locked;

#[derive(Default, Clone, Copy)]
struct Counts {
    holds: usize,
    launches: usize,
}

#[derive(Default)]
pub struct Setups {
    threads: Mutex<HashMap<String, Counts>>,
    changed: Notify,
}

/// Held while a thread's repos are put on it; dropping it lets its chat launch.
pub struct Hold {
    setups: Arc<Setups>,
    thread_id: String,
}

/// Held while a thread's chat is launched.
pub struct Launch {
    setups: Arc<Setups>,
    thread_id: String,
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.setups.release(&self.thread_id, |c| c.holds -= 1);
    }
}

impl Drop for Launch {
    fn drop(&mut self) {
        self.setups.release(&self.thread_id, |c| c.launches -= 1);
    }
}

impl Setups {
    fn release(&self, thread_id: &str, change: impl FnOnce(&mut Counts)) {
        {
            let mut threads = self.threads.locked();
            if let Some(counts) = threads.get_mut(thread_id) {
                change(counts);
                if counts.holds == 0 && counts.launches == 0 {
                    threads.remove(thread_id);
                }
            }
        }
        self.changed.notify_waiters();
    }

    fn counts(&self, thread_id: &str) -> Counts {
        self.threads.locked().get(thread_id).copied().unwrap_or_default()
    }

    /// Marks [thread_id] as being set up until the hold is dropped: a launch
    /// not begun yet waits for it.
    pub fn hold(self: &Arc<Self>, thread_id: &str) -> Hold {
        self.threads.locked().entry(thread_id.to_string()).or_default().holds += 1;
        Hold { setups: self.clone(), thread_id: thread_id.to_string() }
    }

    pub fn busy(&self, thread_id: &str) -> bool {
        self.counts(thread_id).holds > 0
    }

    /// Waits until [ready] holds for [thread_id]'s counts, up to [limit];
    /// then, while still under the lock, [then] runs on them. Whether the
    /// wait ended because [ready] held.
    async fn wait(&self, thread_id: &str, limit: Duration, ready: impl Fn(Counts) -> bool, then: impl FnOnce(&mut HashMap<String, Counts>)) -> bool {
        let deadline = tokio::time::Instant::now() + limit;
        let mut then = Some(then);
        loop {
            // Listening before the check, so a change in between is not missed.
            let notified = self.changed.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let timed_out = tokio::time::Instant::now() >= deadline;
            {
                let mut threads = self.threads.locked();
                let counts = threads.get(thread_id).copied().unwrap_or_default();
                if ready(counts) || timed_out {
                    if let Some(then) = then.take() {
                        then(&mut threads);
                    }
                    return ready(counts);
                }
            }
            let _ = tokio::time::timeout_at(deadline, notified).await;
        }
    }

    /// Begins a launch of [thread_id]'s chat once no hold is on it, waiting
    /// up to [limit] (then it begins anyway): the launch, and whether the
    /// thread had settled.
    pub async fn launch(self: &Arc<Self>, thread_id: &str, limit: Duration) -> (Launch, bool) {
        let id = thread_id.to_string();
        let settled = self.wait(thread_id, limit, |c| c.holds == 0, |threads| threads.entry(id).or_default().launches += 1).await;
        (Launch { setups: self.clone(), thread_id: thread_id.to_string() }, settled)
    }

    /// Waits, up to [limit], for the launches of [thread_id]'s chat under
    /// way to end. Under a hold no new one begins, so after this a chat
    /// that is up was launched before the hold.
    pub async fn launches_done(&self, thread_id: &str, limit: Duration) -> bool {
        self.wait(thread_id, limit, |c| c.launches == 0, |_| {}).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_thread_with_no_hold_launches_at_once() {
        let setups = Arc::new(Setups::default());
        let (_launch, settled) = setups.launch("t-1", Duration::from_millis(1)).await;
        assert!(settled);
    }

    #[tokio::test]
    async fn a_launch_waits_until_every_hold_on_its_thread_is_dropped() {
        let setups = Arc::new(Setups::default());
        let first = setups.hold("t-1");
        let second = setups.hold("t-1");
        let other = setups.hold("t-2");
        let waiter = {
            let setups = setups.clone();
            tokio::spawn(async move { setups.launch("t-1", Duration::from_secs(5)).await.1 })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        drop(first);
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished(), "one hold is still on the thread");
        drop(second);
        assert!(waiter.await.unwrap());
        assert!(setups.busy("t-2"), "another thread's hold is its own");
        drop(other);
        assert!(!setups.busy("t-2"));
    }

    #[tokio::test]
    async fn a_launch_runs_out_rather_than_hang() {
        let setups = Arc::new(Setups::default());
        let _held = setups.hold("t-1");
        let (_launch, settled) = setups.launch("t-1", Duration::from_millis(30)).await;
        assert!(!settled);
    }

    #[tokio::test]
    async fn a_hold_waits_for_a_launch_already_under_way() {
        let setups = Arc::new(Setups::default());
        let (launch, _) = setups.launch("t-1", Duration::from_secs(1)).await;
        let _hold = setups.hold("t-1");
        let waiter = {
            let setups = setups.clone();
            tokio::spawn(async move { setups.launches_done("t-1", Duration::from_secs(5)).await })
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiter.is_finished(), "the launch is still under way");
        drop(launch);
        assert!(waiter.await.unwrap());
    }
}
