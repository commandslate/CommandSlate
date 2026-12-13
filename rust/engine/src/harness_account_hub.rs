// The account switcher's state for every harness, as `HarnessAccountHub`
// keeps it: each slot's probe,
// the sign-in in flight, duplicate merging, the chats still on another
// account, and the actions the bottom bar's switcher takes. App-wide, one
// per engine. Notices are structured; the client words them, since a name
// depends on its content creator mode.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::chat::event::{UsageLimitInfo, UsageLimitStatus};
use crate::harness_accounts::{Accounts, Label, Merge, PaneUse, Slot, AMBIENT};
use crate::harness_auth::{Harness, HARNESSES};
use crate::harness_login::{Failure, Login, Phase, NO_PROGRESS};
use crate::sync::Locked;

const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
/// Probes running at once for one harness.
const PROBE_BATCH: usize = 3;
/// A probe older than this is not trusted to merge on.
const FRESH_FOR: Duration = Duration::from_secs(120);
const INSTALL_RECHECK: Duration = Duration::from_secs(30);
const MERGE_RECHECK: Duration = Duration::from_secs(20);

/// A chat the engine started, with the account home it launched on.
#[derive(Clone, Debug)]
pub struct Launched {
    pub provider: String,
    pub slot: String,
    /// Empty for the system account.
    pub home: String,
    pub workspace_dir: PathBuf,
    pub thread_id: String,
}

static LAUNCHED: Mutex<Option<HashMap<String, Launched>>> = Mutex::new(None);

/// Bumped by whatever changes what the switcher shows.
static REVISION: AtomicU64 = AtomicU64::new(1);

fn bump() {
    REVISION.fetch_add(1, Ordering::SeqCst);
}

/// Notes the account a chat session started on.
pub fn record_launch(sid: &str, launched: Launched) {
    LAUNCHED.locked().get_or_insert_with(HashMap::new).insert(sid.to_string(), launched);
    bump();
}

/// The account chat session [sid] started on, while it runs.
pub fn launched_of(sid: &str) -> Option<Launched> {
    LAUNCHED.locked().as_ref()?.get(sid).cloned()
}

/// A chat that ended leaves the account it ran on; a view reads again so a
/// thread bar follows it at once.
pub fn forget_launch(sid: &str) {
    let gone = LAUNCHED.locked().as_mut().and_then(|map| map.remove(sid)).is_some();
    if gone {
        bump();
    }
}

/// The last usage limit each account reported, by harness and slot, kept
/// in memory until a later report.
static LIMITS: Mutex<Option<HashMap<(String, String), UsageLimitInfo>>> = Mutex::new(None);

/// When a move last cleared each thread's own chat limit, in ms since the epoch.
static CHAT_LIMITS_CLEARED: Mutex<Option<HashMap<String, i64>>> = Mutex::new(None);

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// A limit chat session [sid] reported, held against
/// the account it launched on. A text report after a
/// structured one keeps the structured reset time.
pub fn record_session_limit(sid: &str, info: &UsageLimitInfo) {
    let Some((provider, slot)) = LAUNCHED.locked().as_ref().and_then(|m| m.get(sid)).map(|l| (l.provider.clone(), l.slot.clone())) else {
        return;
    };
    let mut limits = LIMITS.locked();
    let map = limits.get_or_insert_with(HashMap::new);
    let key = (provider, slot);
    let merged = match map.get(&key) {
        Some(previous) if info.resets_at.is_none() && previous.resets_at.is_some() && info.status == previous.status => UsageLimitInfo {
            status: info.status,
            resets_at: previous.resets_at,
            window: info.window.clone().or_else(|| previous.window.clone()),
            utilization: info.utilization.or(previous.utilization),
            message: info.message.clone(),
            grace_active: info.grace_active,
        },
        _ => info.clone(),
    };
    if map.get(&key) == Some(&merged) {
        return;
    }
    map.insert(key, merged);
    drop(limits);
    bump();
}

/// The last report for [slot], or None. A reached limit whose
/// reset time has passed reads as None: it is over.
fn limit_of(provider: &str, slot: &str) -> Option<UsageLimitInfo> {
    let limits = LIMITS.locked();
    let info = limits.as_ref()?.get(&(provider.to_string(), slot.to_string()))?;
    let over = info.status == UsageLimitStatus::Reached && info.resets_at.is_some_and(|at| at <= now_ms());
    (!over).then(|| info.clone())
}

/// When a move last cleared [thread]'s chat limit (`chat.usageLimit = null`);
/// a limit its chat reported before then no longer counts.
pub fn chat_limit_cleared_at(thread: &str) -> Option<i64> {
    CHAT_LIMITS_CLEARED.locked().as_ref()?.get(thread).copied()
}

/// A reported limit as the wire carries it: its status, reset time and the
/// "resets 4:12 PM" label.
pub fn limit_json(info: &UsageLimitInfo) -> Value {
    let status = match info.status {
        UsageLimitStatus::Allowed => "allowed",
        UsageLimitStatus::Warning => "warning",
        UsageLimitStatus::Reached => "reached",
    };
    let mut out = Map::new();
    out.insert("status".into(), status.into());
    if let Some(at) = info.resets_at {
        out.insert("resetsAt".into(), at.into());
    }
    if let Some(label) = crate::chat::usage_limit::reset_label(info) {
        out.insert("resetLabel".into(), label.into());
    }
    Value::Object(out)
}

/// What the hub needs of the engine's running chats.
pub trait Host: Send + Sync {
    /// Every running chat session: its id and whether a turn is open.
    fn chats(&self) -> Vec<(String, bool)>;
    /// Ends these idle chats, so each next turn starts on the account in use.
    fn restart(&self, sids: Vec<String>);
    /// Ends these idle chats and starts each again at once on the account
    /// its thread resolves to now, resuming its conversation; returns once
    /// they are started.
    fn relaunch(&self, sids: Vec<String>);
}

#[derive(Clone, Debug, PartialEq)]
pub struct Probe {
    /// `signedIn`, `notSignedIn` or `unknown`.
    pub state: &'static str,
    pub label: Option<Label>,
    pub reason: Option<&'static str>,
}

impl Probe {
    fn unknown(reason: Option<&'static str>) -> Probe {
        Probe { state: "unknown", label: None, reason }
    }

    /// On email only, case-insensitively.
    fn mismatched_with(&self, expected: Option<&Label>) -> bool {
        let want = expected.and_then(|l| l.email.as_deref()).map(str::to_lowercase);
        let got = self.label.as_ref().and_then(|l| l.email.as_deref()).map(str::to_lowercase);
        matches!((want, got), (Some(w), Some(g)) if w != g)
    }
}

/// The status command under the slot's home.
fn probe_slot(accounts: &Accounts, slot_id: &str) -> Probe {
    let h = accounts.harness;
    let Some(exe) = crate::providers::get(h.id).and_then(|p| p.resolve()) else {
        return Probe::unknown(Some("notInstalled"));
    };
    if h.status_args.is_empty() {
        return Probe::unknown(Some("noProbe"));
    }
    let mut command = Command::new(exe);
    command.args(h.status_args).env("PATH", crate::worktree_setup::shell_path()).envs(accounts.probe_environment(Some(slot_id)));
    let run = crate::worktree_setup::run_bounded(command, Some(PROBE_TIMEOUT));
    let exit = if run.timed_out { Some(-1) } else { run.exit_code };
    let state = crate::harness_auth::classify(exit, &run.output);
    Probe {
        state,
        // From the same run as the state; Claude's is the status that names the account.
        label: (state == "signedIn" && h.id == "claude").then(|| Label::try_parse(&run.output)).flatten(),
        reason: (state == "unknown").then(|| if crate::harness_auth::node_missing(exit, &run.output) { "nodeMissing" } else { "probeInconclusive" }),
    }
}

#[derive(Default)]
struct State {
    probes: HashMap<String, HashMap<String, Probe>>,
    probed_at: HashMap<String, HashMap<String, Instant>>,
    probing: HashSet<String>,
    notices: HashMap<String, Value>,
    /// Claimed before the CLI starts, so [login] is None for a moment.
    signing_in: Option<(String, String)>,
    login: Option<Arc<Login>>,
    /// An Add account between its ask and its sign-in's claim.
    adding: bool,
    pending_new: Option<(String, String)>,
    /// The workspace [pending_new] was asked from, whose pin its switch clears.
    pending_workspace: Option<PathBuf>,
    /// Losers waiting for their chats to stop, to their keepers.
    postponed: HashMap<String, HashMap<String, String>>,
    merged_into: HashMap<String, HashMap<String, String>>,
    restarting: HashSet<String>,
    installed: HashMap<String, bool>,
    installed_at: Option<Instant>,
}

pub struct Hub {
    data_root: PathBuf,
    host: Arc<dyn Host>,
    state: Mutex<State>,
    merge_recheck: AtomicBool,
    accounts: HashMap<&'static str, Arc<Accounts>>,
}

/// A slot's identity for duplicate finding: email and organisation.
fn identity_of(probe: Option<&Probe>) -> Option<String> {
    let probe = probe.filter(|p| p.state == "signedIn")?;
    let email = probe.label.as_ref()?.email.as_deref()?.trim().to_lowercase();
    if email.is_empty() {
        return None;
    }
    let org = probe.label.as_ref()?.org_name.as_deref().unwrap_or_default().trim().to_lowercase();
    Some(format!("{email}\u{0}{org}"))
}

fn same_home(a: &str, b: &str) -> bool {
    if a.is_empty() || b.is_empty() {
        return a.is_empty() && b.is_empty();
    }
    let canon = |p: &str| std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p));
    a == b || canon(a) == canon(b)
}

impl Hub {
    pub fn new(data_root: PathBuf, host: Arc<dyn Host>) -> Arc<Hub> {
        let accounts = HARNESSES.iter().map(|h| (h.id, Arc::new(Accounts::new(h, &data_root)))).collect();
        Arc::new(Hub { data_root, host, state: Mutex::new(State::default()), merge_recheck: AtomicBool::new(false), accounts })
    }

    fn accounts(&self, provider: &str) -> Option<Arc<Accounts>> {
        self.accounts.get(provider).cloned()
    }

    /// The harnesses whose CLI is installed, rechecked while any is missing.
    fn providers(&self) -> Vec<&'static Harness> {
        let mut st = self.state.locked();
        let stale = st.installed_at.is_none_or(|at| at.elapsed() >= INSTALL_RECHECK) && st.installed.values().any(|i| !i) || st.installed.is_empty();
        if stale {
            for h in &HARNESSES {
                let now = crate::providers::get(h.id).and_then(|p| p.resolve()).is_some();
                st.installed.insert(h.id.to_string(), now);
            }
            st.installed_at = Some(Instant::now());
        }
        HARNESSES.iter().filter(|h| st.installed.get(h.id).copied().unwrap_or(false)).collect()
    }

    fn launched(&self) -> Vec<(String, bool, Launched)> {
        let live = self.host.chats();
        let map = LAUNCHED.locked();
        let Some(map) = map.as_ref() else { return Vec::new() };
        live.into_iter().filter_map(|(sid, open)| map.get(&sid).map(|l| (sid, open, l.clone()))).collect()
    }

    fn pane_use(&self, launched: &Launched) -> PaneUse {
        // A teammate's chat goes by its teammate's name.
        let mate = launched.thread_id.strip_prefix(&crate::team::chat_instance_id("")).and_then(|id| {
            let roster = crate::team::read_team(&launched.workspace_dir).ok()?;
            crate::team::find_chat(&roster, id).map(|t| t.name).filter(|n| !n.trim().is_empty())
        });
        let title = mate.unwrap_or_else(|| {
            crate::threads::read_threads(&launched.workspace_dir)
                .unwrap_or_default()
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(launched.thread_id.as_str()))
                .and_then(|r| r.get("title").and_then(Value::as_str).filter(|t| !t.trim().is_empty()).map(String::from))
                .unwrap_or_else(|| launched.thread_id.clone())
        });
        let workspace = crate::workspaces::facts(&self.data_root, &launched.workspace_dir).map(|f| f.label).unwrap_or_default();
        PaneUse { provider_id: launched.provider.clone(), label: title, workspace, config_dir: launched.home.clone() }
    }

    /// The running chats of [provider] on the home [dir].
    fn panes_on(&self, provider: &str, dir: &str) -> Vec<PaneUse> {
        self.launched()
            .into_iter()
            .filter(|(_, _, l)| l.provider == provider && !l.home.is_empty() && same_home(&l.home, dir))
            .map(|(_, _, l)| self.pane_use(&l))
            .collect()
    }

    /// The home a launch of [thread] in [workspace] would use now; empty for the system account.
    fn current_home(&self, accounts: &Accounts, workspace: &Path, thread: &str) -> String {
        let slot = accounts.resolve_slot(Some(workspace), Some(thread));
        accounts.config_dir_for(Some(&slot.id)).unwrap_or_default()
    }

    /// The running chats whose account home is not the one they would get now.
    fn stale(&self, provider: &str) -> Vec<(String, bool, Launched)> {
        let Some(accounts) = self.accounts(provider) else { return Vec::new() };
        self.launched()
            .into_iter()
            .filter(|(_, _, l)| l.provider == provider)
            .filter(|(_, _, l)| !same_home(&l.home, &self.current_home(&accounts, &l.workspace_dir, &l.thread_id)))
            .collect()
    }

    fn duplicate_groups(&self, accounts: &Accounts, fresh_only: bool) -> Vec<Vec<Slot>> {
        if !accounts.has_probeable_identity() {
            return Vec::new();
        }
        let provider = accounts.provider_id();
        let st = self.state.locked();
        let mut groups: Vec<(String, Vec<Slot>)> = Vec::new();
        for slot in accounts.list_slots() {
            if fresh_only {
                let at = st.probed_at.get(provider).and_then(|m| m.get(&slot.id));
                if at.is_none_or(|at| at.elapsed() > FRESH_FOR) {
                    continue;
                }
            }
            let Some(id) = identity_of(st.probes.get(provider).and_then(|m| m.get(&slot.id))) else { continue };
            match groups.iter_mut().find(|(k, _)| *k == id) {
                Some((_, group)) => group.push(slot),
                None => groups.push((id, vec![slot])),
            }
        }
        groups.into_iter().map(|(_, g)| g).filter(|g| g.len() > 1).collect()
    }

    /// The system account, else the default, else the oldest.
    fn keeper_of(accounts: &Accounts, group: &[Slot]) -> Slot {
        if let Some(s) = group.iter().find(|s| s.is_ambient()) {
            return s.clone();
        }
        let fallback = accounts.default_slot_id();
        group.iter().find(|s| Some(&s.id) == fallback.as_ref()).unwrap_or(&group[0]).clone()
    }

    fn duplicate_of(&self, accounts: &Accounts, slot: &Slot) -> Option<Slot> {
        for group in self.duplicate_groups(accounts, false) {
            if !group.iter().any(|s| s.id == slot.id) {
                continue;
            }
            let keeper = Self::keeper_of(accounts, &group);
            return (keeper.id != slot.id).then_some(keeper);
        }
        None
    }

    fn notice(&self, provider: &str, notice: Option<Value>) {
        let mut st = self.state.locked();
        match notice {
            Some(n) => st.notices.insert(provider.to_string(), n),
            None => st.notices.remove(provider),
        };
        drop(st);
        bump();
    }

    fn reconcile(self: &Arc<Self>, provider: &str) -> HashMap<String, String> {
        let mut merged = HashMap::new();
        let Some(accounts) = self.accounts(provider).filter(|a| a.has_probeable_identity()) else { return merged };
        if self.state.locked().signing_in.as_ref().is_some_and(|(p, _)| p == provider) {
            return merged;
        }
        let mut waiting = HashMap::new();
        let mut kept_as: Option<Slot> = None;
        let panes_on = |p: &str, d: &str| self.panes_on(p, d);
        for group in self.duplicate_groups(&accounts, true) {
            let keeper = Self::keeper_of(&accounts, &group);
            for loser in &group {
                if loser.id == keeper.id {
                    continue;
                }
                let pending = self.state.locked().pending_new.clone();
                if pending.as_ref().is_some_and(|(p, s)| p == provider && *s == loser.id) {
                    continue;
                }
                match accounts.merge_slot_into(&loser.id, &keeper.id, &panes_on) {
                    Merge::Merged(report) => {
                        merged.insert(loser.id.clone(), keeper.id.clone());
                        let mut st = self.state.locked();
                        st.merged_into.entry(provider.into()).or_default().insert(loser.id.clone(), keeper.id.clone());
                        st.probes.entry(provider.into()).or_default().remove(&loser.id);
                        st.probed_at.entry(provider.into()).or_default().remove(&loser.id);
                        kept_as = Some(keeper.clone());
                        eprintln!(
                            "accounts: merged a duplicate {provider} account into {} ({} moved, {} kept beside)",
                            keeper.id,
                            report.moved.len(),
                            report.kept_both.len()
                        );
                    }
                    Merge::Postponed(_) => {
                        waiting.insert(loser.id.clone(), keeper.id.clone());
                    }
                    Merge::FailedMove(report) => {
                        eprintln!("accounts: could not merge {} into {}: {} not moved", loser.id, keeper.id, report.failed.len());
                        let reason = json!({"kind": "notMoved", "count": report.failed.len()});
                        let notice = json!({"kind": "couldNotMerge", "error": true, "slotId": keeper.id, "reason": reason});
                        self.notice(provider, Some(notice));
                    }
                    Merge::Refused(why) => {
                        let notice = json!({"kind": "couldNotMerge", "error": true, "slotId": keeper.id, "reason": why.to_json()});
                        self.notice(provider, Some(notice));
                    }
                }
            }
        }
        {
            let mut st = self.state.locked();
            if waiting.is_empty() {
                st.postponed.remove(provider);
            } else {
                st.postponed.insert(provider.into(), waiting);
            }
        }
        self.sync_merge_recheck();
        if let Some(keeper) = kept_as {
            self.notice(provider, Some(json!({"kind": "mergedDuplicate", "slotId": keeper.id})));
        }
        bump();
        merged
    }

    /// While a merge waits on running chats, look again every twenty seconds.
    fn sync_merge_recheck(self: &Arc<Self>) {
        if self.state.locked().postponed.is_empty() || self.merge_recheck.swap(true, Ordering::SeqCst) {
            return;
        }
        let hub = self.clone();
        std::thread::spawn(move || loop {
            std::thread::sleep(MERGE_RECHECK);
            let postponed = hub.state.locked().postponed.clone();
            if postponed.is_empty() {
                hub.merge_recheck.store(false, Ordering::SeqCst);
                return;
            }
            for (provider, losers) in postponed {
                let Some(accounts) = hub.accounts(&provider) else { continue };
                let free = losers.keys().any(|id| accounts.panes_on_slot(id, &|p, d| hub.panes_on(p, d)).is_empty());
                if free {
                    hub.probe_provider(&provider, false, true);
                }
            }
        });
    }

    /// A slot an interrupted Add account left: removed when it reads signed
    /// out, kept once it reads signed in.
    fn settle_pending_new(&self, provider: &str) {
        let Some(accounts) = self.accounts(provider) else { return };
        let Some(id) = accounts.pending_new_slot_id() else { return };
        let (mine, signing, probe) = {
            let st = self.state.locked();
            let key = (provider.to_string(), id.clone());
            (st.pending_new.as_ref() == Some(&key), st.signing_in.as_ref() == Some(&key), st.probes.get(provider).and_then(|m| m.get(&id)).cloned())
        };
        if mine || signing {
            return;
        }
        if accounts.slot_by_id(Some(&id)).is_none() {
            let _ = accounts.set_pending_new_slot_id(None);
            return;
        }
        match probe.map(|p| p.state) {
            Some("notSignedIn") => {
                if accounts.remove_slot(&id, &|p, d| self.panes_on(p, d)).is_ok() {
                    let mut st = self.state.locked();
                    st.probes.entry(provider.into()).or_default().remove(&id);
                    st.probed_at.entry(provider.into()).or_default().remove(&id);
                    eprintln!("accounts: removed a {provider} account an interrupted Add account left behind");
                    bump();
                }
            }
            Some("signedIn") => {
                let _ = accounts.set_pending_new_slot_id(None);
            }
            _ => {}
        }
    }

    /// Every slot (or the one in use), three at a time. Nothing when a
    /// probe of [provider] is already running.
    fn probe_provider(self: &Arc<Self>, provider: &str, resolved_only: bool, reconcile: bool) {
        let Some(accounts) = self.accounts(provider) else { return };
        if self.state.locked().probing.insert(provider.to_string()) {
            self.probe_claimed(&accounts, resolved_only, reconcile);
        }
    }

    /// Every slot, once any probe of [provider] already running has ended:
    /// what it reads was read after the call, never before it.
    fn probe_after_running(self: &Arc<Self>, provider: &str) {
        let Some(accounts) = self.accounts(provider) else { return };
        while !self.state.locked().probing.insert(provider.to_string()) {
            std::thread::sleep(Duration::from_millis(100));
        }
        self.probe_claimed(&accounts, false, false);
    }

    /// The probe itself, for the caller that holds [State::probing].
    fn probe_claimed(self: &Arc<Self>, accounts: &Arc<Accounts>, resolved_only: bool, reconcile: bool) {
        let provider = accounts.provider_id();
        bump();
        let slots = if resolved_only { vec![accounts.resolve_slot(None, None)] } else { accounts.list_slots() };
        let mut results: Vec<(String, Probe)> = Vec::new();
        for chunk in slots.chunks(PROBE_BATCH) {
            let probed: Vec<(String, Probe)> = std::thread::scope(|scope| {
                let runs: Vec<_> = chunk.iter().map(|s| (s.id.clone(), scope.spawn(|| probe_slot(accounts, &s.id)))).collect();
                runs.into_iter().map(|(id, run)| (id, run.join().unwrap_or_else(|_| Probe::unknown(Some("probeInconclusive"))))).collect()
            });
            results.extend(probed);
        }
        {
            let mut st = self.state.locked();
            let node = results.iter().any(|(_, r)| r.reason == Some("nodeMissing"));
            let shown_node = st.notices.get(provider).is_some_and(|n| n["kind"] == "needsNode");
            if node {
                st.notices.insert(provider.into(), json!({"kind": "needsNode", "error": true}));
            } else if shown_node {
                st.notices.remove(provider);
            }
        }
        self.keep_probes(accounts, &results);
        self.state.locked().probing.remove(provider);
        bump();
        if reconcile && !resolved_only {
            self.settle_pending_new(provider);
            self.reconcile(provider);
        }
    }

    /// Holds what [results] read, and caches each named account on its slot.
    fn keep_probes(&self, accounts: &Accounts, results: &[(String, Probe)]) {
        let provider = accounts.provider_id();
        {
            let mut st = self.state.locked();
            let now = Instant::now();
            for (id, probe) in results {
                st.probes.entry(provider.into()).or_default().insert(id.clone(), probe.clone());
                st.probed_at.entry(provider.into()).or_default().insert(id.clone(), now);
            }
        }
        if accounts.has_probeable_identity() {
            for (id, probe) in results {
                if id == AMBIENT || probe.state == "unknown" {
                    continue;
                }
                accounts.cache_label(id, probe.label.clone());
                accounts.adopt_expected_identity(id, probe.label.as_ref());
            }
        }
    }

    /// Probes in the background; the reply already shows them running.
    pub fn refresh(self: &Arc<Self>, provider: Option<&str>) {
        let targets: Vec<&'static str> = self.providers().into_iter().map(|h| h.id).filter(|id| provider.is_none_or(|p| p == *id)).collect();
        for id in targets {
            let Some(accounts) = self.accounts(id) else { continue };
            // Claimed here, not in the thread: a view read as this returns
            // already shows the probe running.
            if !self.state.locked().probing.insert(id.to_string()) {
                continue;
            }
            bump();
            let hub = self.clone();
            std::thread::spawn(move || hub.probe_claimed(&accounts, false, true));
        }
    }

    fn probe_unsettled(&self, accounts: &Accounts) {
        let provider = accounts.provider_id();
        let unsettled: Vec<Slot> = {
            let st = self.state.locked();
            accounts
                .list_slots()
                .into_iter()
                .filter(|s| !matches!(st.probes.get(provider).and_then(|m| m.get(&s.id)).map(|p| p.state), Some("signedIn" | "notSignedIn")))
                .collect()
        };
        let probed: Vec<(String, Probe)> = std::thread::scope(|scope| {
            let runs: Vec<_> = unsettled.iter().map(|s| (s.id.clone(), scope.spawn(|| probe_slot(accounts, &s.id)))).collect();
            runs.into_iter().filter_map(|(id, run)| Some((id, run.join().ok()?))).collect()
        });
        let mut st = self.state.locked();
        let now = Instant::now();
        for (id, probe) in probed.into_iter().filter(|(_, p)| p.state != "unknown") {
            st.probes.entry(provider.into()).or_default().insert(id.clone(), probe);
            st.probed_at.entry(provider.into()).or_default().insert(id, now);
        }
    }

    /// Makes [slot] the default and clears this workspace's pin.
    fn switch_to(&self, provider: &str, slot_id: &str, workspace: Option<&Path>) {
        let Some(accounts) = self.accounts(provider) else { return };
        self.notice(provider, None);
        let done = accounts.set_default_slot_id(Some(slot_id)).and_then(|()| match workspace {
            Some(ws) if accounts.workspace_override(Some(ws)).is_some() => {
                crate::workspaces::set_harness_account_id(&self.data_root, ws, provider, None).map(|_| ()).map_err(|(_, why)| why)
            }
            _ => Ok(()),
        });
        if let Err(error) = done {
            self.notice(provider, Some(json!({"kind": "couldNotSwitch", "error": true, "detail": error})));
        }
        bump();
    }

    fn use_only_here(&self, provider: &str, slot_id: &str, workspace: Option<&Path>) {
        let Some(workspace) = workspace else { return };
        self.notice(provider, None);
        if crate::workspaces::set_harness_account_id(&self.data_root, workspace, provider, Some(slot_id)).is_err() {
            self.notice(provider, Some(json!({"kind": "workspaceNotSaved", "error": true})));
        }
        bump();
    }

    /// After a switch, the idle chats it moved off their account (in
    /// [workspace] only, when given) start again on the new one, resuming
    /// their conversations, so nothing waits on a Restart. A chat mid-turn
    /// is never cut off: it moves when it next starts.
    fn follow_switch(self: &Arc<Self>, provider: &str, workspace: Option<&Path>) {
        let idle: Vec<String> = self
            .stale(provider)
            .into_iter()
            .filter(|(_, open, l)| !open && workspace.is_none_or(|ws| same_home(&l.workspace_dir.to_string_lossy(), &ws.to_string_lossy())))
            .map(|(sid, _, _)| sid)
            .collect();
        if idle.is_empty() {
            return;
        }
        let hub = self.clone();
        std::thread::spawn(move || {
            hub.host.relaunch(idle);
            bump();
        });
    }

    /// A new slot and its sign-in, for the caller that holds [State::adding].
    fn add_account(self: &Arc<Self>, provider: &str, workspace: Option<&Path>) {
        let Some(accounts) = self.accounts(provider) else { return };
        if self.state.locked().signing_in.is_some() {
            return;
        }
        self.notice(provider, None);
        let slot = match accounts.add_slot(None, workspace) {
            Ok(slot) => slot,
            Err(error) => {
                self.notice(provider, Some(json!({"kind": "couldNotCreate", "error": true, "detail": error})));
                return;
            }
        };
        {
            let mut st = self.state.locked();
            st.pending_new = Some((provider.into(), slot.id.clone()));
            st.pending_workspace = workspace.map(Path::to_path_buf);
        }
        // Best effort: without it a quit mid sign-in leaves the slot for the next launch to settle.
        let _ = accounts.set_pending_new_slot_id(Some(&slot.id));
        bump();
        // A sign-in that got in first, or no CLI to run: the slot made for this one goes.
        if !self.sign_in(provider, &slot.id) {
            self.drop_pending_new(provider, &slot.id);
        }
    }

    /// One Add account at a time, and none beside a sign-in: two asks at
    /// once would each make a slot, and only one could be signed in.
    fn begin_add(&self) -> Result<(), String> {
        let mut st = self.state.locked();
        if st.adding || st.signing_in.is_some() {
            return Err("a sign-in is already running".into());
        }
        st.adding = true;
        Ok(())
    }

    /// Starts the CLI's own sign-in on [slot_id]. False when it did not
    /// start: another is running, there is no CLI to run, or it was
    /// cancelled as it started.
    fn sign_in(self: &Arc<Self>, provider: &str, slot_id: &str) -> bool {
        let Some(accounts) = self.accounts(provider) else { return false };
        let key = (provider.to_string(), slot_id.to_string());
        // Claimed before the CLI starts, so two asks at once start one sign-in.
        {
            let mut st = self.state.locked();
            if st.signing_in.is_some() {
                return false;
            }
            st.signing_in = Some(key.clone());
        }
        self.notice(provider, None);
        let h = accounts.harness;
        let exe = crate::providers::get(h.id).and_then(|p| p.resolve());
        let Some(exe) = exe.filter(|_| !h.login_args.is_empty()) else {
            {
                let mut st = self.state.locked();
                if st.signing_in.as_ref() == Some(&key) {
                    st.signing_in = None;
                }
            }
            let binary = crate::providers::get(h.id).map_or(h.id, |p| p.binary);
            self.notice(provider, Some(json!({"kind": "cliMissing", "error": true, "binary": binary})));
            return false;
        };
        let mut env = vec![("PATH".to_string(), crate::worktree_setup::shell_path().to_string())];
        env.extend(accounts.probe_environment(Some(slot_id)));
        let login = Login::start(&exe, h.login_args, &env, NO_PROGRESS);
        {
            let mut st = self.state.locked();
            // Cancelled while the CLI was starting: the claim is gone, and so is this run.
            if st.signing_in.as_ref() != Some(&key) || st.login.is_some() {
                drop(st);
                login.cancel();
                return false;
            }
            st.login = Some(login.clone());
        }
        bump();
        let hub = self.clone();
        std::thread::spawn(move || {
            let mut seen = login.to_json();
            loop {
                std::thread::sleep(Duration::from_millis(150));
                let now = login.to_json();
                if now != seen {
                    seen = now;
                    bump();
                }
                if login.is_finished() {
                    break;
                }
                // Cancelled from elsewhere: nothing to finish.
                if !hub.state.locked().login.as_ref().is_some_and(|l| Arc::ptr_eq(l, &login)) {
                    return;
                }
            }
            if hub.state.locked().login.as_ref().is_some_and(|l| Arc::ptr_eq(l, &login)) {
                hub.finish_sign_in(&login);
            }
        });
        true
    }

    fn end_session(&self) -> Option<(String, String)> {
        let mut st = self.state.locked();
        st.login = None;
        st.signing_in.take()
    }

    fn finish_sign_in(self: &Arc<Self>, login: &Login) {
        let Some((provider, slot_id)) = self.end_session() else { return };
        bump();
        let Some(accounts) = self.accounts(&provider) else { return };
        let key = (provider.clone(), slot_id.clone());
        // After any probe already running: one that began before the sign-in
        // ended would read the slot as it was, and a new account read signed
        // out is deleted below.
        self.probe_after_running(&provider);
        let read = |hub: &Hub| hub.state.locked().probes.get(&provider).and_then(|m| m.get(&slot_id)).cloned();
        let unread = |probe: &Option<Probe>| probe.as_ref().is_none_or(|p| p.state == "unknown" && p.reason != Some("nodeMissing"));
        let succeeded = login.phase() == Phase::Succeeded;
        let exists = || accounts.slot_by_id(Some(&slot_id)).is_some();
        let mut probe = read(self);
        // The CLI said it signed in and the status could not be read: once more before it is believed.
        if succeeded && unread(&probe) && exists() {
            self.keep_probes(&accounts, &[(slot_id.clone(), probe_slot(&accounts, &slot_id))]);
            probe = read(self);
        }
        let signed_in = probe.as_ref().is_some_and(|p| p.state == "signedIn");
        let was_new = self.state.locked().pending_new.as_ref() == Some(&key);
        if !signed_in {
            // Signed in as far as the CLI said, and still unread: the slot and
            // its sign-in are kept. A new one keeps the registry's mark, so
            // the next read that settles it keeps or removes it.
            if succeeded && unread(&probe) && exists() {
                {
                    let mut st = self.state.locked();
                    if st.pending_new.as_ref() == Some(&key) {
                        st.pending_new = None;
                        st.pending_workspace = None;
                    }
                }
                self.notice(&provider, Some(json!({"kind": "signInUnread", "error": true, "slotId": slot_id})));
                return;
            }
            let failure = login.failure();
            let notice = if probe.as_ref().is_some_and(|p| p.reason == Some("nodeMissing")) {
                Some(json!({"kind": "needsNode", "error": true}))
            } else if failure == Some(Failure::Cancelled) {
                // The operator's own Cancel, seen here before it ended the session: no news.
                None
            } else if let Some(failure) = failure {
                Some(json!({"kind": "signInFailed", "error": true, "failure": crate::harness_login::failure_json(&failure)}))
            } else {
                Some(json!({"kind": "signInStillSignedOut", "error": true}))
            };
            self.notice(&provider, notice);
            self.drop_pending_new(&provider, &slot_id);
            return;
        }
        // The workspace the Add account was asked from: its pin goes with the switch.
        let mut workspace = None;
        if was_new {
            let mut st = self.state.locked();
            st.pending_new = None;
            workspace = st.pending_workspace.take();
            drop(st);
            let _ = accounts.set_pending_new_slot_id(None);
        }
        if !exists() {
            bump();
            return;
        }
        self.probe_unsettled(&accounts);
        self.reconcile(&provider);
        let into = self.state.locked().merged_into.get(&provider).and_then(|m| m.get(&slot_id)).cloned();
        if let Some(into) = into {
            if was_new && accounts.slot_by_id(Some(&into)).is_some() {
                self.switch_to(&provider, &into, workspace.as_deref());
                self.notice(&provider, Some(json!({"kind": "alreadyHere", "slotId": into})));
            }
            bump();
            return;
        }
        if was_new {
            self.switch_to(&provider, &slot_id, workspace.as_deref());
            self.notice(&provider, Some(json!({"kind": "added", "slotId": slot_id})));
        }
        bump();
    }

    fn drop_pending_new(&self, provider: &str, slot_id: &str) {
        let mut st = self.state.locked();
        if st.pending_new.as_ref() != Some(&(provider.to_string(), slot_id.to_string())) {
            return;
        }
        st.pending_new = None;
        st.pending_workspace = None;
        st.probes.entry(provider.into()).or_default().remove(slot_id);
        drop(st);
        if let Some(accounts) = self.accounts(provider) {
            let _ = accounts.remove_slot(slot_id, &|p, d| self.panes_on(p, d));
        }
        bump();
    }

    fn cancel_sign_in(&self) {
        let login = self.state.locked().login.clone();
        if let Some(login) = login {
            login.cancel();
        }
        if let Some((provider, slot)) = self.end_session() {
            self.drop_pending_new(&provider, &slot);
        }
        bump();
    }

    fn remove(&self, provider: &str, slot_id: &str) {
        let Some(accounts) = self.accounts(provider) else { return };
        match accounts.remove_slot(slot_id, &|p, d| self.panes_on(p, d)) {
            Err(why) => self.notice(provider, Some(json!({"kind": "removeRefused", "error": true, "reason": why.to_json()}))),
            Ok(()) => {
                self.state.locked().probes.entry(provider.into()).or_default().remove(slot_id);
                self.notice(provider, None);
            }
        }
        bump();
    }

    /// Restarts the chats still on another account, each resuming its
    /// conversation; one mid-turn is left alone.
    fn restart_stale(self: &Arc<Self>, provider: &str) {
        if !self.state.locked().restarting.insert(provider.to_string()) {
            return;
        }
        self.notice(provider, None);
        let mut restarted = Vec::new();
        let mut skipped = Vec::new();
        for (sid, open, launched) in self.stale(provider) {
            let label = self.pane_use(&launched).label;
            if open {
                skipped.push(json!({"kind": "midTurn", "label": label}));
            } else {
                restarted.push(sid);
            }
        }
        let done = restarted.len();
        if !restarted.is_empty() {
            self.host.restart(restarted);
        }
        if done > 0 || !skipped.is_empty() {
            let notice = json!({"kind": "restarted", "error": done == 0, "count": done, "skipped": skipped});
            self.notice(provider, Some(notice));
        }
        self.state.locked().restarting.remove(provider);
        bump();
    }

    /// The account [thread] is on: its running chat's, else the one it would
    /// start on now. A chat keeps its account until it starts again.
    fn thread_slot(&self, accounts: &Accounts, workspace: Option<&Path>, thread: &str) -> String {
        let provider = accounts.provider_id();
        let running = self.launched().into_iter().find(|(_, _, l)| l.provider == provider && l.thread_id == thread);
        if let Some((_, _, l)) = running.filter(|(_, _, l)| accounts.slot_by_id(Some(&l.slot)).is_some()) {
            return l.slot;
        }
        accounts.resolve_slot(workspace, Some(thread)).id
    }

    /// Pins [thread] to [slot_id] (no pin when that is
    /// the account it would follow anyway, so a later default still applies),
    /// clears the limit its chat reached, and relaunches its idle chat there,
    /// resuming the conversation. A chat mid-turn is never cut off; the pin
    /// applies on its next start, and [mid_turn_note] goes into its chat as
    /// a relay note.
    fn move_thread(&self, accounts: &Accounts, workspace: &Path, thread: &str, slot_id: &str, mid_turn_note: Option<&str>) -> Result<Value, String> {
        let followed = accounts.resolve_slot(Some(workspace), None);
        accounts.set_thread_slot_id(thread, (followed.id != slot_id).then_some(slot_id))?;
        CHAT_LIMITS_CLEARED.locked().get_or_insert_with(HashMap::new).insert(thread.to_string(), now_ms());
        let provider = accounts.provider_id();
        let mut mid_turn = false;
        let mut ended = Vec::new();
        for (sid, open, l) in self.stale(provider) {
            if l.thread_id != thread {
                continue;
            }
            if open {
                mid_turn = true;
            } else {
                ended.push(sid);
            }
        }
        let restarted = !ended.is_empty();
        if restarted {
            self.host.relaunch(ended);
        }
        if let Some(note) = mid_turn_note.map(str::trim).filter(|n| mid_turn && !n.is_empty()) {
            relay_note(&self.data_root, workspace, thread, provider, note);
        }
        bump();
        Ok(json!({"threadId": thread, "providerId": provider, "slotId": slot_id, "midTurn": mid_turn, "restarted": restarted}))
    }

    /// `harnessAccountAction`: does [action], long work in the background.
    /// moveThread answers what came of the move.
    pub fn act(self: &Arc<Self>, m: &Map<String, Value>) -> Result<Option<Value>, String> {
        let text = |k: &str| m.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        let action = text("action").unwrap_or_default();
        let workspace = text("workspaceDir").map(PathBuf::from);
        if action == "cancelSignIn" {
            self.cancel_sign_in();
            return Ok(None);
        }
        if action == "submitCode" {
            let login = self.state.locked().login.clone().ok_or("no sign-in is running")?;
            login.submit_code(&text("code").unwrap_or_default());
            bump();
            return Ok(None);
        }
        let provider = text("providerId").ok_or("providerId is required")?;
        let accounts = self.accounts(&provider).ok_or_else(|| format!("unknown harness {provider}"))?;
        let slot_id = text("slotId");
        let slot = || -> Result<Slot, String> { accounts.slot_by_id(slot_id.as_deref()).ok_or_else(|| "no such account slot".into()) };
        let hub = self.clone();
        let background = move |work: Box<dyn FnOnce(&Arc<Hub>) + Send>| {
            std::thread::spawn(move || work(&hub));
        };
        match action.as_str() {
            "switch" => {
                let id = slot()?.id;
                self.switch_to(&provider, &id, workspace.as_deref());
                self.follow_switch(&provider, None);
            }
            "useOnlyHere" => {
                let id = slot()?.id;
                if workspace.is_none() {
                    return Err("no workspace to pin to".into());
                }
                self.use_only_here(&provider, &id, workspace.as_deref());
                self.follow_switch(&provider, workspace.as_deref());
            }
            "add" => {
                if !accounts.has_slots() {
                    return Err(format!("{provider} keeps one sign-in for every folder, so it has no second account"));
                }
                self.begin_add()?;
                background(Box::new(move |hub| {
                    hub.add_account(&provider, workspace.as_deref());
                    hub.state.locked().adding = false;
                    bump();
                }));
            }
            "signIn" => {
                let id = slot()?.id;
                self.sign_in(&provider, &id);
            }
            "remove" => {
                let id = slot()?.id;
                background(Box::new(move |hub| hub.remove(&provider, &id)));
            }
            "rename" => {
                accounts.set_nickname(&slot()?.id, text("name").as_deref());
                bump();
            }
            "affirm" => {
                let id = slot()?.id;
                let probed = self.state.locked().probes.get(&provider).and_then(|m| m.get(&id)).and_then(|p| p.label.clone());
                if let Some(label) = probed {
                    accounts.set_expected_identity(&id, Some(label));
                    bump();
                }
            }
            "merge" => {
                self.notice(&provider, None);
                self.refresh(Some(&provider));
            }
            "restartStale" => {
                background(Box::new(move |hub| hub.restart_stale(&provider)));
            }
            "moveThread" => {
                let id = slot()?.id;
                let thread = text("threadId").ok_or("threadId is required")?;
                let workspace = workspace.ok_or("workspaceDir is required")?;
                return self.move_thread(&accounts, &workspace, &thread, &id, text("midTurnNote").as_deref()).map(Some);
            }
            other => return Err(format!("unknown harnessAccountAction {other}")),
        }
        Ok(None)
    }

    /// The `harnessAccounts` reply: every installed harness's slots as the
    /// switcher draws them, for the workspace in front; with [thread], the
    /// account that thread is on too.
    pub fn view(self: &Arc<Self>, workspace: Option<&Path>, thread: Option<&str>) -> Value {
        // Read before the view is: a change made while it is put together
        // may be missing from it, and then its revision must not claim it,
        // or a client holding this view would not read again.
        let revision = REVISION.load(Ordering::SeqCst);
        let providers = self.providers();
        let mut out = Vec::new();
        for h in providers {
            let Some(accounts) = self.accounts(h.id) else { continue };
            let provider = crate::providers::get(h.id);
            let resolved = accounts.resolve_slot(workspace, None);
            let stale: Vec<Value> = self.stale(h.id).iter().map(|(_, _, l)| json!(self.pane_use(l).label)).collect();
            let st_slots = accounts.list_slots();
            let mut slots = Vec::new();
            for slot in &st_slots {
                let (probe, postponed) = {
                    let st = self.state.locked();
                    (st.probes.get(h.id).and_then(|m| m.get(&slot.id)).cloned(), st.postponed.get(h.id).is_some_and(|m| m.contains_key(&slot.id)))
                };
                let mut row = Map::new();
                row.insert("id".into(), slot.id.clone().into());
                row.insert("isAmbient".into(), slot.is_ambient().into());
                if let Some(nick) = &slot.nickname {
                    row.insert("nickname".into(), nick.clone().into());
                }
                if let Some(label) = &slot.label {
                    row.insert("label".into(), label.to_json());
                }
                if let Some(label) = &slot.expected {
                    row.insert("expected".into(), label.to_json());
                }
                row.insert("state".into(), probe.as_ref().map_or("unknown", |p| p.state).into());
                row.insert("probed".into(), probe.is_some().into());
                if let Some(reason) = probe.as_ref().and_then(|p| p.reason) {
                    row.insert("reason".into(), reason.into());
                }
                if let Some(label) = probe.as_ref().and_then(|p| p.label.as_ref()) {
                    row.insert("probedLabel".into(), label.to_json());
                }
                row.insert("mismatched".into(), probe.as_ref().is_some_and(|p| p.mismatched_with(slot.expected.as_ref())).into());
                if let Some(keeper) = self.duplicate_of(&accounts, slot) {
                    row.insert("duplicateOf".into(), keeper.id.into());
                }
                row.insert("mergePostponed".into(), postponed.into());
                if !h.login_args.is_empty() {
                    // The system account is the operator's own home, which a plain login already signs in.
                    let env = if slot.is_ambient() { Vec::new() } else { accounts.probe_environment(Some(&slot.id)) };
                    let binary = provider.map_or(h.id, |p| p.binary);
                    row.insert("loginCommand".into(), login_command(binary, h.login_args, &env, cfg!(windows)).into());
                }
                if let Some(limit) = limit_of(h.id, &slot.id) {
                    row.insert("limit".into(), limit_json(&limit));
                }
                slots.push(Value::Object(row));
            }
            let thread_slot = thread.map(|t| self.thread_slot(&accounts, workspace, t));
            let st = self.state.locked();
            out.push(json!({
                "threadSlotId": thread_slot,
                "id": h.id,
                "displayName": provider.map_or(h.id, |p| p.name),
                "binary": provider.map_or(h.id, |p| p.binary),
                "configDirName": h.config_dir,
                "hasProbeableIdentity": accounts.has_probeable_identity(),
                "canAdd": accounts.has_slots(),
                "pinnedHere": accounts.workspace_override(workspace).is_some(),
                "probing": st.probing.contains(h.id),
                "resolvedSlotId": resolved.id,
                "notice": st.notices.get(h.id).cloned(),
                "stale": stale,
                "restarting": st.restarting.contains(h.id),
                "slots": slots,
            }));
        }
        let st = self.state.locked();
        let signing_in = st.signing_in.as_ref().map(|(p, s)| json!({"providerId": p, "slotId": s}));
        let login = st.login.as_ref().map(|l| l.to_json());
        json!({
            "type": "harnessAccounts",
            "revision": revision,
            "providers": out,
            "signingIn": signing_in,
            "loginStatus": login,
        })
    }
}

/// The line that signs a slot in from the operator's own terminal: its home
/// set the way a chat on it gets it, then the CLI's login. PowerShell on
/// Windows, a POSIX shell elsewhere.
fn login_command(binary: &str, args: &[&str], env: &[(String, String)], windows: bool) -> String {
    let login = std::iter::once(binary).chain(args.iter().copied()).collect::<Vec<_>>().join(" ");
    if windows {
        let sets: Vec<String> = env.iter().map(|(k, v)| format!("$env:{k} = '{}'", v.replace('\'', "''"))).collect();
        return sets.into_iter().chain(std::iter::once(login)).collect::<Vec<_>>().join("; ");
    }
    let quote = |v: &str| {
        if !v.is_empty() && v.chars().all(|c| c.is_ascii_alphanumeric() || "_-./:@+,".contains(c)) {
            v.to_string()
        } else {
            format!("'{}'", v.replace('\'', r"'\''"))
        }
    };
    env.iter().map(|(k, v)| format!("{k}={}", quote(v))).chain(std::iter::once(login)).collect::<Vec<_>>().join(" ")
}

/// [text] in [thread]'s [provider] chat as a relay turn,
/// the same note back to back kept once.
fn relay_note(data_root: &Path, workspace: &Path, thread: &str, provider: &str, text: &str) {
    let ws = crate::threads::known_workspace(data_root, &workspace.to_string_lossy()).unwrap_or_else(|_| workspace.to_path_buf());
    let Ok(target) = crate::threads::resolve_chat(&ws, thread) else { return };
    if target.provider != provider {
        return;
    }
    let last = std::fs::read_to_string(target.transcript()).ok().and_then(|all| {
        let line = all.lines().rev().find(|l| !l.trim().is_empty())?.to_string();
        serde_json::from_str::<Value>(&line).ok()
    });
    let same = last.is_some_and(|r| r.get("role").and_then(Value::as_str) == Some("relay") && r.get("text").and_then(Value::as_str) == Some(text));
    if !same {
        let _ = crate::threads::append_record(&target, &crate::threads::relay_turn_line(provider, text, &crate::threads::dart_utc_now()));
    }
}

/// How a chat of [provider] for [thread] in [workspace] launches on its
/// account: the variables it carries, the slot, and that slot's home
/// (None for the system account). Claude's conversation is carried into
/// that home first when it was had on another.
pub struct LaunchAccount {
    pub env: Vec<(String, String)>,
    pub slot: String,
    pub home: Option<String>,
    /// The conversation to resume: the one asked for, unless it is Claude's
    /// and no account home has it, when the launch starts a new one quietly.
    pub resume: Option<String>,
}

/// The variables that put a one-off call of [provider] (a thread's name, a
/// pull request's text, a route, a sign-out) on the account [workspace]
/// uses: the space's own, else the default, else the system login. Empty
/// for the system login, or a harness with no accounts.
pub fn space_environment(data_root: &Path, provider: &str, workspace: Option<&Path>) -> Vec<(String, String)> {
    let Some(h) = crate::harness_auth::harness(provider) else { return Vec::new() };
    let accounts = Accounts::new(h, data_root);
    let slot = accounts.resolve_slot(workspace, None);
    if slot.is_ambient() {
        return Vec::new();
    }
    accounts.probe_environment(Some(&slot.id))
}

fn resumable(accounts: &Accounts, session: String, target: &Path) -> Option<String> {
    let homes: Vec<PathBuf> = accounts.all_homes().into_iter().map(PathBuf::from).collect();
    crate::harness_accounts::carry_claude_conversation(&session, target, &homes);
    crate::harness_accounts::has_claude_conversation(&session, target).then_some(session)
}

/// Whether the account a chat of [provider] for [thread] would launch on
/// has reached its usage limit, which has not reset yet.
pub fn limit_reached(data_root: &Path, provider: &str, workspace: &Path, thread: &str) -> bool {
    let Some(h) = crate::harness_auth::harness(provider) else {
        return false;
    };
    let slot = Accounts::new(h, data_root).resolve_slot(Some(workspace), Some(thread));
    limit_of(provider, &slot.id).is_some_and(|l| l.status == UsageLimitStatus::Reached)
}

pub fn launch_account(data_root: &Path, provider: &str, workspace: &Path, thread: &str, session: Option<&str>) -> LaunchAccount {
    let Some(h) = crate::harness_auth::harness(provider) else {
        return LaunchAccount { env: Vec::new(), slot: AMBIENT.into(), home: None, resume: session.map(String::from) };
    };
    let accounts = Accounts::new(h, data_root);
    let slot = accounts.resolve_slot(Some(workspace), Some(thread));
    let home = accounts.config_dir_for(Some(&slot.id));
    let mut resume = session.map(String::from);
    if provider == "claude" {
        if let (Some(session), Some(target)) = (session, home.clone().map(PathBuf::from).or_else(|| accounts.ambient_home())) {
            resume = resumable(&accounts, session.to_string(), &target);
        }
    }
    LaunchAccount { env: accounts.environment_for(Some(&slot.id)), slot: slot.id, home, resume }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NoChats;
    impl Host for NoChats {
        fn chats(&self) -> Vec<(String, bool)> {
            Vec::new()
        }
        fn restart(&self, _: Vec<String>) {}
        fn relaunch(&self, _: Vec<String>) {}
    }

    #[test]
    fn a_switch_sets_the_default_and_a_rename_names_the_slot() {
        let root = std::env::temp_dir().join(format!("cs-hub-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let hub = Hub::new(root.clone(), Arc::new(NoChats));
        let accounts = hub.accounts("codex").unwrap();
        let slot = accounts.add_slot(None, None).unwrap();
        let act = |v: Value| hub.act(v.as_object().unwrap());
        act(json!({"action": "switch", "providerId": "codex", "slotId": slot.id})).unwrap();
        assert_eq!(accounts.default_slot_id(), Some(slot.id.clone()));
        act(json!({"action": "rename", "providerId": "codex", "slotId": slot.id, "name": "Work"})).unwrap();
        assert_eq!(accounts.slot_by_id(Some(&slot.id)).unwrap().nickname.as_deref(), Some("Work"));
        act(json!({"action": "switch", "providerId": "codex", "slotId": "ambient"})).unwrap();
        assert_eq!(accounts.default_slot_id(), None);
        assert!(act(json!({"action": "switch", "providerId": "codex", "slotId": "acct-nope"})).is_err());
        let env = launch_account(&root, "codex", &root, "t-1", None);
        assert!(env.env.is_empty() && env.slot == AMBIENT);
    }

    #[test]
    fn a_teammate_and_a_one_off_call_follow_the_account_like_a_thread() {
        let root = std::env::temp_dir().join(format!("cs-hub-mate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let hub = Hub::new(root.clone(), Arc::new(NoChats));
        let accounts = hub.accounts("codex").unwrap();
        let slot = accounts.add_slot(None, None).unwrap();
        let home = accounts.config_dir_for(Some(&slot.id)).unwrap();
        let act = |v: Value| hub.act(v.as_object().unwrap());
        // On the system login, a quick call carries nothing: the CLI's own sign-in.
        assert!(space_environment(&root, "codex", Some(&root)).is_empty());
        // A teammate's chat is moved as a thread is, by its chat id.
        let mate = crate::team::chat_instance_id("mate-1");
        let ws = root.to_string_lossy().to_string();
        act(json!({"action": "moveThread", "providerId": "codex", "slotId": slot.id, "threadId": mate, "workspaceDir": ws})).unwrap();
        assert_eq!(launch_account(&root, "codex", &root, &mate, None).home.as_deref(), Some(home.as_str()));
        assert_eq!(launch_account(&root, "codex", &root, "t-1", None).slot, AMBIENT, "the move is the teammate's alone");
        // A switch reaches the one-off calls too.
        act(json!({"action": "switch", "providerId": "codex", "slotId": slot.id})).unwrap();
        assert_eq!(space_environment(&root, "codex", Some(&root)), vec![("CODEX_HOME".to_string(), home)]);
    }

    #[test]
    fn moving_a_thread_pins_it_unless_it_follows_that_account_anyway() {
        let root = std::env::temp_dir().join(format!("cs-hub-move-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let hub = Hub::new(root.clone(), Arc::new(NoChats));
        let accounts = hub.accounts("codex").unwrap();
        let slot = accounts.add_slot(None, None).unwrap();
        let ws = root.to_string_lossy().to_string();
        let act = |v: Value| hub.act(v.as_object().unwrap());
        let moved =
            act(json!({"action": "moveThread", "providerId": "codex", "slotId": slot.id, "threadId": "t-1", "workspaceDir": ws})).unwrap().unwrap();
        assert_eq!(moved["midTurn"], json!(false));
        assert_eq!(accounts.resolve_slot(Some(&root), Some("t-1")).id, slot.id);
        assert_eq!(accounts.resolve_slot(Some(&root), Some("t-2")).id, AMBIENT, "only that thread moves");
        assert_eq!(hub.thread_slot(&accounts, Some(&root), "t-1"), slot.id);
        act(json!({"action": "moveThread", "providerId": "codex", "slotId": "ambient", "threadId": "t-1", "workspaceDir": ws})).unwrap();
        assert_eq!(accounts.thread_override(Some("t-1")), None, "back on the followed account, no pin is kept");
        assert!(act(json!({"action": "moveThread", "providerId": "codex", "slotId": slot.id, "workspaceDir": ws})).is_err());
        assert!(chat_limit_cleared_at("t-1").is_some(), "a move clears the chat's limit");
    }

    #[test]
    fn one_add_account_at_a_time_and_none_where_the_sign_in_is_shared() {
        let root = std::env::temp_dir().join(format!("cs-hub-add-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let hub = Hub::new(root.clone(), Arc::new(NoChats));
        // Antigravity's token is in the keyring: a slot could not hold a second one.
        assert!(hub.accounts("claude").unwrap().has_slots() && hub.accounts("codex").unwrap().has_slots());
        assert!(!hub.accounts("antigravity").unwrap().has_slots());
        let refused = hub.act(json!({"action": "add", "providerId": "antigravity"}).as_object().unwrap());
        assert!(refused.is_err());
        assert!(hub.accounts("antigravity").unwrap().persisted_slots().is_empty(), "no slot was made");
        hub.begin_add().unwrap();
        assert!(hub.begin_add().is_err(), "a second ask while the first is making its slot");
        hub.state.locked().adding = false;
        hub.state.locked().signing_in = Some(("claude".into(), "acct-00000001".into()));
        assert!(hub.begin_add().is_err(), "nor beside a sign-in");
        assert!(!hub.sign_in("claude", "acct-00000002"), "one sign-in at a time");
        assert_eq!(hub.state.locked().signing_in, Some(("claude".into(), "acct-00000001".into())), "the first keeps its claim");
    }

    #[test]
    fn a_chat_limit_is_held_against_its_account_until_it_resets() {
        let launched = |slot: &str| Launched {
            provider: "claude".into(),
            slot: slot.into(),
            home: String::new(),
            workspace_dir: PathBuf::from("/nowhere"),
            thread_id: "t-limit".into(),
        };
        let reached = |resets_at: Option<i64>| UsageLimitInfo {
            status: UsageLimitStatus::Reached,
            resets_at,
            window: None,
            utilization: None,
            message: None,
            grace_active: false,
        };
        record_launch("s-limit-1", launched("acct-limit-a"));
        let later = now_ms() + 3_600_000;
        record_session_limit("s-limit-1", &reached(Some(later)));
        // A text report with no reset time keeps the one the structured report gave.
        record_session_limit("s-limit-1", &reached(None));
        assert_eq!(limit_of("claude", "acct-limit-a").and_then(|l| l.resets_at), Some(later));
        assert_eq!(limit_json(&limit_of("claude", "acct-limit-a").unwrap())["status"], json!("reached"));
        assert!(limit_of("claude", "acct-limit-b").is_none(), "only that account is out");
        record_launch("s-limit-2", launched("acct-limit-b"));
        record_session_limit("s-limit-2", &reached(Some(now_ms() - 1)));
        assert!(limit_of("claude", "acct-limit-b").is_none(), "a reset that passed is over");
        let before = REVISION.load(Ordering::SeqCst);
        forget_launch("s-limit-2");
        assert!(REVISION.load(Ordering::SeqCst) > before, "an ended chat is news to the views");
        record_session_limit("s-limit-2", &reached(None));
        assert!(limit_of("claude", "acct-limit-b").is_none(), "a chat no longer running reports for no account");
        forget_launch("s-limit-1");
    }
}
