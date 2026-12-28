// Waking a sleeping chat (wake1). A send to a chat that is not running is accepted at once and
// held here; the first starts the launch, every later one waits behind it,
// and each is handed over exactly once: delivered in the order sent, or
// reported not sent with the launch's reason. A quiet chat is suspended after
// the grace, never mid-turn, at a prompt, or with a send or pre-warm pending.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::protocol::SessionKey;
use crate::sync::Locked;

/// How long a suspend that was blocked waits to look again.
pub const AUTO_SUSPEND_RETRY: Duration = Duration::from_secs(120);

/// The auto-suspend grace's default, in minutes.
pub const DEFAULT_GRACE_MINUTES: u64 = 20;

/// The launches a pre-warm may have in flight at once, so opening several
/// sleeping chats in a row never starts a crowd of CLIs.
pub const PREWARM_LIMIT: usize = 2;

/// One chat's launch in flight and the sends waiting on it, oldest first.
struct Launching<T> {
    sends: Vec<T>,
    /// Started by a pre-warm, not a send.
    prewarm: bool,
}

/// The chats being woken, by key. Generic over what a send carries, so the
/// order and the exactly-once hand-over are tested without a CLI.
pub struct Wakes<T> {
    launching: Mutex<HashMap<SessionKey, Launching<T>>>,
    /// A relaunch asked for (a repo changed) that cannot begin yet, as a
    /// launch or a turn is in flight: its relay first, then every send made
    /// since, all for the chat it starts. Locked before `launching`.
    held: Mutex<HashMap<SessionKey, Held<T>>>,
}

/// The sends held for a relaunch.
struct Held<T> {
    sends: Vec<T>,
    /// Reserved by a repo change still under way, whose relay is not in
    /// yet: it goes ahead of these sends, or they are let go if none comes.
    reserved: bool,
}

impl<T> Default for Wakes<T> {
    fn default() -> Self {
        Self { launching: Mutex::new(HashMap::new()), held: Mutex::new(HashMap::new()) }
    }
}

/// What `relaunch` did with a relay.
#[derive(Debug, PartialEq, Eq)]
pub enum Relaunch {
    /// The relaunch began: the caller ends the chat and starts it again.
    Begun,
    /// It waits for what is in flight: the caller calls `promote` until it begins.
    Held,
    /// A relaunch already waits; the relay goes in after the sends held by it.
    Joined,
}

/// What `queue` asks of its caller.
#[derive(Debug, PartialEq, Eq)]
pub enum Queued {
    /// No launch was in flight: the caller starts one, then drains with `next`.
    Launch,
    /// It waits behind the launch in flight.
    Behind,
}

impl<T> Wakes<T> {
    /// Holds [send] for [key]'s chat. With no launch in flight one is begun,
    /// and the caller starts it.
    pub fn queue(&self, key: &SessionKey, send: T) -> Queued {
        let mut held = self.held.locked();
        if let Some(waiting) = held.get_mut(key) {
            waiting.sends.push(send);
            return Queued::Behind;
        }
        let mut all = self.launching.locked();
        match all.get_mut(key) {
            Some(launching) => {
                launching.sends.push(send);
                Queued::Behind
            }
            None => {
                all.insert(key.clone(), Launching { sends: vec![send], prewarm: false });
                Queued::Launch
            }
        }
    }

    /// A relaunch of [key]'s chat with [relay] first, as a repo change asks.
    /// [busy] is whether its chat is on a turn or being handed one. It
    /// begins at once when nothing is in flight; else it is held, and every
    /// send from now waits behind its relay rather than going to the chat
    /// it is to end.
    pub fn relaunch(&self, key: &SessionKey, relay: T, busy: bool) -> Relaunch {
        let mut held = self.held.locked();
        if let Some(waiting) = held.get_mut(key) {
            // The sends reserved for this repo change were made after it: its relay goes first.
            if std::mem::take(&mut waiting.reserved) {
                waiting.sends.insert(0, relay);
                return Relaunch::Held;
            }
            waiting.sends.push(relay);
            return Relaunch::Joined;
        }
        let mut all = self.launching.locked();
        if busy || all.contains_key(key) {
            held.insert(key.clone(), Held { sends: vec![relay], reserved: false });
            return Relaunch::Held;
        }
        all.insert(key.clone(), Launching { sends: vec![relay], prewarm: false });
        Relaunch::Begun
    }

    /// Begins the relaunch held for [key] once nothing is in flight: true
    /// when it began, its relay and the sends behind it now the launch's.
    pub fn promote(&self, key: &SessionKey, busy: bool) -> bool {
        let mut held = self.held.locked();
        let mut all = self.launching.locked();
        if busy || all.contains_key(key) {
            return false;
        }
        let sends = held.remove(key).map(|h| h.sends).unwrap_or_default();
        all.insert(key.clone(), Launching { sends, prewarm: false });
        true
    }

    /// Holds every send for [key]'s chat from now, while a repo change that
    /// may relaunch it is under way: `relaunch` puts its relay ahead of
    /// them, or `release` lets them go. A relaunch held already keeps them.
    pub fn reserve(&self, key: &SessionKey) {
        self.held.locked().entry(key.clone()).or_insert(Held { sends: Vec::new(), reserved: true });
    }

    /// The repo change that reserved [key] relaunched nothing: the sends it
    /// held go on as any send to the chat, behind a launch in flight or as
    /// one. True when the caller starts that launch.
    pub fn release(&self, key: &SessionKey) -> bool {
        let mut held = self.held.locked();
        if !held.get(key).is_some_and(|h| h.reserved) {
            return false;
        }
        let sends = held.remove(key).map(|h| h.sends).unwrap_or_default();
        if sends.is_empty() {
            return false;
        }
        let mut all = self.launching.locked();
        match all.get_mut(key) {
            Some(launching) => {
                launching.sends.extend(sends);
                false
            }
            None => {
                all.insert(key.clone(), Launching { sends, prewarm: false });
                true
            }
        }
    }

    /// Begins a pre-warm's launch for [key]: false when one is in flight
    /// already, or [limit] pre-warms are.
    pub fn begin_prewarm(&self, key: &SessionKey, limit: usize) -> bool {
        let mut all = self.launching.locked();
        if all.contains_key(key) || all.values().filter(|l| l.prewarm).count() >= limit {
            return false;
        }
        all.insert(key.clone(), Launching { sends: Vec::new(), prewarm: true });
        true
    }

    /// The chat is up: the sends waiting now, oldest first, each handed over
    /// once. The launch stays in flight while any are handed over, so a send
    /// that comes meanwhile waits for the next call rather than overtaking
    /// them; None once none wait, and the launch is over.
    pub fn next(&self, key: &SessionKey) -> Option<Vec<T>> {
        let mut all = self.launching.locked();
        let launching = all.get_mut(key)?;
        if launching.sends.is_empty() {
            all.remove(key);
            return None;
        }
        Some(std::mem::take(&mut launching.sends))
    }

    /// The launch failed: every send waiting on it, handed over once, and
    /// the launch is over.
    pub fn failed(&self, key: &SessionKey) -> Vec<T> {
        self.launching.locked().remove(key).map(|l| l.sends).unwrap_or_default()
    }

    /// Whether [key]'s chat is being woken.
    pub fn waking(&self, key: &SessionKey) -> bool {
        let held = self.held.locked();
        held.contains_key(key) || self.launching.locked().contains_key(key)
    }

    /// Whether a send to [key]'s chat waits on a launch or a relaunch, or
    /// is being handed over: a pre-warm with none waits for nothing.
    pub fn sends_waiting(&self, key: &SessionKey) -> bool {
        let held = self.held.locked();
        held.contains_key(key) || self.launching.locked().get(key).is_some_and(|l| !l.prewarm || !l.sends.is_empty())
    }

    /// Whether a relaunch of [key]'s chat waits for what is in flight.
    #[cfg(test)]
    pub fn held(&self, key: &SessionKey) -> bool {
        self.held.locked().contains_key(key)
    }

    /// What waits for [key]'s chat, oldest first, each read by [read].
    #[cfg(test)]
    pub fn peek<R>(&self, key: &SessionKey, read: impl Fn(&T) -> R) -> Vec<R> {
        let held = self.held.locked();
        let all = self.launching.locked();
        let launching = all.get(key).map(|l| l.sends.iter()).into_iter().flatten();
        launching.chain(held.get(key).map(|h| h.sends.iter()).into_iter().flatten()).map(read).collect()
    }

    /// Whether any chat is being woken.
    pub fn any(&self) -> bool {
        let held = self.held.locked();
        !held.is_empty() || !self.launching.locked().is_empty()
    }
}

/// How long a send is remembered by its client id: a client's Retry comes
/// well within it, and the ids it holds stay few.
pub const SENT_KEPT_FOR: Duration = Duration::from_secs(60 * 60);

/// What became of a send the engine took under a client id.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fate {
    /// Taken, and not yet handed to the agent or reported not sent.
    OnItsWay,
    /// Handed to the agent.
    Delivered,
}

/// A client id the engine has already taken a send under.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Repeat {
    pub fate: Fate,
}

struct Taken {
    fate: Fate,
    at: Instant,
    /// A repeat came while it was on its way: its client waits to hear how it went.
    waited: bool,
}

/// The sends taken under a client id, so a send made again under the same
/// id (a Retry after the connection came back, while the first was still on
/// its way or had been delivered unseen) is never handed to the agent twice.
/// One reported not sent is forgotten, so a Retry sends it once more.
#[derive(Default)]
pub struct Sent {
    taken: Mutex<HashMap<String, Taken>>,
}

impl Sent {
    /// Takes a send under [id]: the repeat when one was taken under it already.
    pub fn take(&self, id: &str) -> Result<(), Repeat> {
        self.take_at(id, Instant::now())
    }

    fn take_at(&self, id: &str, now: Instant) -> Result<(), Repeat> {
        let mut all = self.taken.locked();
        all.retain(|_, t| now.saturating_duration_since(t.at) < SENT_KEPT_FOR);
        if let Some(taken) = all.get_mut(id) {
            taken.waited |= taken.fate == Fate::OnItsWay;
            return Err(Repeat { fate: taken.fate });
        }
        all.insert(id.to_string(), Taken { fate: Fate::OnItsWay, at: now, waited: false });
        Ok(())
    }

    /// [id]'s send was handed to the agent: true when a repeat waits to hear so.
    pub fn delivered(&self, id: &str) -> bool {
        let mut all = self.taken.locked();
        let Some(taken) = all.get_mut(id) else { return false };
        taken.fate = Fate::Delivered;
        std::mem::take(&mut taken.waited)
    }

    /// [id]'s send was not sent, and is forgotten: true when a repeat waits to hear so.
    pub fn not_sent(&self, id: &str) -> bool {
        self.taken.locked().remove(id).is_some_and(|t| t.waited)
    }
}

/// Whether a stdout line is the agent's first sign of a reply, in any
/// provider's wire: a text, thinking or tool delta, not a handshake or init.
pub fn is_reply_token(line: &[u8]) -> bool {
    const MARKS: [&[u8]; 9] = [
        b"\"content_block_delta\"",
        b"\"content_block_start\"",
        b"\"type\":\"assistant\"",
        b"item/agentMessage/delta",
        b"item/reasoning/",
        b"item/started",
        b"\"type\":\"text\"",
        b"\"type\":\"thought\"",
        b"\"type\":\"tool_call\"",
    ];
    MARKS.iter().any(|mark| line.windows(mark.len()).any(|w| w == *mark))
}

/// When a chat is due to suspend: [grace] after the latest of the stamps;
/// None when switched off or there is none.
pub fn due_at(enabled: bool, grace: Duration, stamps: &[Option<Instant>]) -> Option<Instant> {
    if !enabled {
        return None;
    }
    stamps.iter().flatten().max().map(|from| *from + grace)
}

/// What a chat is doing that a suspend must leave alone.
#[derive(Default, Clone, Copy)]
pub struct Busy {
    /// On a turn.
    pub working: bool,
    /// At a question, an approval or a repo request.
    pub at_prompt: bool,
    /// A send or a pre-warm waits on its launch, or a line on its turn.
    pub pending: bool,
    /// Between turns with background work or sub-agents running (watch1): it is working,
    /// not quiet, so a quiet suspend leaves it alone.
    pub watching: bool,
}

/// Why a chat cannot be suspended now, or None when it can.
/// Work in flight is never killed.
pub fn blocked_reason(busy: Busy) -> Option<&'static str> {
    if busy.at_prompt {
        return Some("blocked at a prompt");
    }
    if busy.working {
        return Some("mid-turn");
    }
    if busy.pending {
        return Some("a send is waiting on it");
    }
    if busy.watching {
        return Some("watching background work");
    }
    None
}

/// Settings > Agents' two rows: on, and twenty
/// minutes, unless set otherwise.
pub fn settings(all: &serde_json::Value) -> (bool, Duration) {
    let enabled = all.get("autoSuspend").and_then(serde_json::Value::as_bool).unwrap_or(true);
    let minutes = all.get("autoSuspendGraceMinutes").and_then(serde_json::Value::as_f64).filter(|m| *m > 0.0).unwrap_or(DEFAULT_GRACE_MINUTES as f64);
    (enabled, Duration::from_secs_f64(minutes * 60.0))
}

/// A failed launch's reason as a kind the client words, and the words.
pub fn reason(why: &str, provider_name: &str) -> (&'static str, String) {
    // The agent's own CLI may be there: this one names what is missing and the switch that asks for it.
    if why == crate::thread_chat::SLATE_AGENT_MISSING {
        return ("cliMissing", why.to_string());
    }
    let lower = why.to_lowercase();
    if lower.contains("is not installed") || lower.contains("notfound") || lower.contains("no such file") {
        return ("cliMissing", format!("{provider_name} isn't installed on this computer."));
    }
    if lower.contains("sign in") || lower.contains("signed out") || lower.contains("not logged in") || lower.contains("login") {
        return ("signIn", format!("{provider_name} needs you to sign in again."));
    }
    if lower.contains("no account") || lower.contains("account") {
        return ("noAccount", format!("There's no {provider_name} account to run this on."));
    }
    if lower.contains("cannot be started here") {
        return ("unsupported", format!("A {provider_name} chat can't be started here yet."));
    }
    if lower.contains("shutting down") {
        return ("stopping", "CommandSlate's engine is shutting down.".to_string());
    }
    if lower.contains("app window has") {
        return ("appOwned", "The CommandSlate app has this workspace open, so it runs this chat.".to_string());
    }
    ("other", format!("The agent didn't start: {why}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(pane: &str) -> SessionKey {
        SessionKey { workspace_dir: "/w".into(), pane_id: pane.into() }
    }

    #[test]
    fn sends_queue_behind_one_launch_and_are_handed_over_once_each_in_order() {
        let wakes = Wakes::default();
        let k = key("chat:t:claude");
        assert_eq!(wakes.queue(&k, 1), Queued::Launch);
        assert_eq!(wakes.queue(&k, 2), Queued::Behind);
        assert_eq!(wakes.queue(&k, 3), Queued::Behind);
        assert!(wakes.waking(&k));
        assert_eq!(wakes.next(&k), Some(vec![1, 2, 3]));
        // One sent while the first ones are delivered waits for the next drain.
        assert_eq!(wakes.queue(&k, 4), Queued::Behind);
        assert_eq!(wakes.next(&k), Some(vec![4]));
        assert_eq!(wakes.next(&k), None);
        assert!(!wakes.waking(&k));
        assert_eq!(wakes.next(&k), None);
        // The launch is over: the next send starts another.
        assert_eq!(wakes.queue(&k, 5), Queued::Launch);
    }

    #[test]
    fn a_failed_launch_reports_every_queued_send_once() {
        let wakes = Wakes::default();
        let k = key("chat:t:codex");
        wakes.queue(&k, "a");
        wakes.queue(&k, "b");
        assert_eq!(wakes.failed(&k), vec!["a", "b"]);
        assert!(wakes.failed(&k).is_empty());
        assert_eq!(wakes.next(&k), None);
        assert!(!wakes.waking(&k));
    }

    #[test]
    fn a_relaunch_goes_first_and_sends_made_meanwhile_wait_behind_it() {
        let wakes = Wakes::default();
        let k = key("chat:t:claude");
        assert_eq!(wakes.relaunch(&k, "relay", false), Relaunch::Begun);
        // The operator's messages, sent while the chat is relaunched.
        assert_eq!(wakes.queue(&k, "hello"), Queued::Behind);
        assert_eq!(wakes.queue(&k, "again"), Queued::Behind);
        assert_eq!(wakes.next(&k), Some(vec!["relay", "hello", "again"]));
        assert_eq!(wakes.next(&k), None);
    }

    #[test]
    fn a_relaunch_that_must_wait_holds_every_send_made_after_it_behind_its_relay() {
        let wakes = Wakes::default();
        let k = key("chat:t:claude");
        // A launch in flight (a pre-warm, or a send's) with one send behind it, sent before the change.
        assert!(wakes.begin_prewarm(&k, 2));
        assert_eq!(wakes.queue(&k, "before"), Queued::Behind);
        assert_eq!(wakes.relaunch(&k, "relay", false), Relaunch::Held);
        assert!(wakes.waking(&k));
        // Sent after the change: none joins the launch in flight, whose chat the relaunch ends.
        for send in ["one", "two", "three"] {
            assert_eq!(wakes.queue(&k, send), Queued::Behind);
        }
        assert!(!wakes.promote(&k, false), "the launch in flight hands its own sends over first");
        assert_eq!(wakes.next(&k), Some(vec!["before"]));
        assert_eq!(wakes.next(&k), None);
        // Its chat on that turn: the relaunch still waits, and a send made meanwhile waits with it.
        assert!(!wakes.promote(&k, true));
        assert_eq!(wakes.queue(&k, "four"), Queued::Behind);
        // A second change while held: its relay goes in where it came.
        assert_eq!(wakes.relaunch(&k, "relay 2", false), Relaunch::Joined);
        assert!(wakes.promote(&k, false));
        assert_eq!(wakes.next(&k), Some(vec!["relay", "one", "two", "three", "four", "relay 2"]));
        assert_eq!(wakes.next(&k), None);
        assert!(!wakes.waking(&k));
    }

    #[test]
    fn a_relaunch_waits_for_a_turn_on_the_chat_it_ends() {
        let wakes = Wakes::default();
        let k = key("chat:t:codex");
        assert_eq!(wakes.relaunch(&k, "relay", true), Relaunch::Held);
        assert_eq!(wakes.queue(&k, "a"), Queued::Behind);
        assert_eq!(wakes.queue(&k, "b"), Queued::Behind);
        assert!(!wakes.promote(&k, true));
        assert!(wakes.promote(&k, false));
        assert_eq!(wakes.next(&k), Some(vec!["relay", "a", "b"]));
    }

    #[test]
    fn chats_wake_apart() {
        let wakes = Wakes::default();
        assert_eq!(wakes.queue(&key("a"), 1), Queued::Launch);
        assert_eq!(wakes.queue(&key("b"), 2), Queued::Launch);
        assert_eq!(wakes.failed(&key("a")), vec![1]);
        assert_eq!(wakes.next(&key("b")), Some(vec![2]));
    }

    #[test]
    fn a_send_during_a_prewarm_waits_behind_it_and_prewarms_are_capped() {
        let wakes = Wakes::default();
        assert!(wakes.begin_prewarm(&key("a"), 2));
        assert!(!wakes.begin_prewarm(&key("a"), 2));
        assert_eq!(wakes.queue(&key("a"), 7), Queued::Behind);
        assert!(wakes.begin_prewarm(&key("b"), 2));
        assert!(!wakes.begin_prewarm(&key("c"), 2));
        assert_eq!(wakes.next(&key("a")), Some(vec![7]));
        assert_eq!(wakes.next(&key("a")), None);
        assert!(wakes.begin_prewarm(&key("c"), 2));
        // A pre-warm nobody sent behind ends with no sends.
        assert_eq!(wakes.next(&key("b")), None);
        assert!(!wakes.waking(&key("b")));
    }

    #[test]
    fn a_send_waits_on_a_launch_a_relaunch_or_a_repo_change_but_not_on_a_bare_prewarm() {
        let wakes = Wakes::default();
        let k = key("chat:t:codex");
        assert!(!wakes.sends_waiting(&k));
        // A pre-warm alone: nothing the operator sent waits on it.
        assert!(wakes.begin_prewarm(&k, 2));
        assert!(!wakes.sends_waiting(&k));
        assert_eq!(wakes.queue(&k, "behind the pre-warm"), Queued::Behind);
        assert!(wakes.sends_waiting(&k));
        assert_eq!(wakes.next(&k), Some(vec!["behind the pre-warm"]));
        assert_eq!(wakes.next(&k), None);
        // A send's own launch, until its chat has it.
        assert_eq!(wakes.queue(&k, "a"), Queued::Launch);
        assert!(wakes.sends_waiting(&k));
        assert_eq!(wakes.next(&k), Some(vec!["a"]));
        assert!(wakes.sends_waiting(&k), "still being handed over");
        assert_eq!(wakes.next(&k), None);
        assert!(!wakes.sends_waiting(&k));
        // Held for a repo change, with or without a send behind it yet.
        wakes.reserve(&k);
        assert!(wakes.sends_waiting(&k));
        assert_eq!(wakes.relaunch(&k, "relay", true), Relaunch::Held);
        assert!(wakes.sends_waiting(&k));
        assert!(wakes.promote(&k, false));
        assert_eq!(wakes.next(&k), Some(vec!["relay"]));
        assert_eq!(wakes.next(&k), None);
        assert!(!wakes.sends_waiting(&k));
    }

    #[test]
    fn a_send_made_again_under_its_client_id_is_a_repeat_until_it_is_reported_not_sent() {
        let sent = Sent::default();
        let now = Instant::now();
        assert_eq!(sent.take_at("a", now), Ok(()));
        assert_eq!(sent.take_at("a", now), Err(Repeat { fate: Fate::OnItsWay }));
        // The repeat waits to hear how the first went; told once.
        assert!(sent.delivered("a"));
        assert!(!sent.delivered("a"));
        assert_eq!(sent.take_at("a", now), Err(Repeat { fate: Fate::Delivered }));

        assert_eq!(sent.take_at("b", now), Ok(()));
        assert!(!sent.not_sent("b"));
        // Not sent: a Retry sends it once more.
        assert_eq!(sent.take_at("b", now), Ok(()));

        // Forgotten after an hour.
        assert_eq!(sent.take_at("a", now + SENT_KEPT_FOR), Ok(()));
    }

    #[test]
    fn suspend_is_due_after_the_grace_from_the_latest_stamp() {
        let now = Instant::now();
        let grace = Duration::from_secs(60);
        let later = now + Duration::from_secs(30);
        assert_eq!(due_at(true, grace, &[Some(now), None, Some(later)]), Some(later + grace));
        assert_eq!(due_at(false, grace, &[Some(now)]), None);
        assert_eq!(due_at(true, grace, &[None]), None);
    }

    #[test]
    fn suspend_never_stops_a_working_chat_one_at_a_prompt_or_one_with_a_pending_send() {
        assert!(blocked_reason(Busy { working: true, ..Busy::default() }).is_some());
        assert_eq!(blocked_reason(Busy { watching: true, ..Busy::default() }), Some("watching background work"));
        assert!(blocked_reason(Busy { at_prompt: true, ..Busy::default() }).is_some());
        assert!(blocked_reason(Busy { pending: true, ..Busy::default() }).is_some());
        assert_eq!(blocked_reason(Busy::default()), None);
    }

    #[test]
    fn settings_default_to_on_and_twenty_minutes() {
        let (on, grace) = settings(&serde_json::json!({}));
        assert!(on);
        assert_eq!(grace, Duration::from_secs(20 * 60));
        let (on, grace) = settings(&serde_json::json!({"autoSuspend": false, "autoSuspendGraceMinutes": 5}));
        assert!(!on);
        assert_eq!(grace, Duration::from_secs(300));
    }

    #[test]
    fn launch_failures_read_in_plain_words() {
        assert_eq!(reason("Claude Code is not installed on this machine", "Claude Code").0, "cliMissing");
        assert_eq!(reason("could not start /x/codex (NotFound)", "Codex").0, "cliMissing");
        let missing = crate::thread_chat::SLATE_AGENT_MISSING;
        assert_eq!(reason(missing, "Claude Code"), ("cliMissing", missing.to_string()), "never blamed on Claude Code");
        assert_eq!(reason("Please run /login", "Claude Code").0, "signIn");
        assert_eq!(reason("no account slot", "Grok").0, "noAccount");
        assert_eq!(reason("the engine is shutting down", "Grok").0, "stopping");
        let (kind, words) = reason("disk full", "Codex");
        assert_eq!(kind, "other");
        assert!(words.contains("disk full"));
    }
}
