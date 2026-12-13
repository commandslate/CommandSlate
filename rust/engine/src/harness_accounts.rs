// Named harness account slots, and which one a chat launches with, as
// `HarnessAccounts` keeps them.
// Moving a CLI's config home moves its identity: Claude takes the slot as its
// config home; Codex, Grok and Antigravity seed their home from it. The registry is
// `harness-accounts/accounts.json` under the data root, one map per harness;
// the slot folders beside it are the source of truth for which accounts
// exist. No credential is ever read here.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::{json, Map, Value};

use crate::harness_auth::Harness;
use crate::protocol::dart_json_indented;
use crate::sync::Locked;

/// Claude's alone: Claude has no per-pane home, so this relocates its whole config.
pub const CLAUDE_CONFIG_DIR: &str = "CLAUDE_CONFIG_DIR";

/// Claude's Anthropic profile home. The CLI checks it before the claude.ai
/// credential, so pinning only [CLAUDE_CONFIG_DIR] would not switch accounts.
pub const ANTHROPIC_CONFIG_DIR: &str = "ANTHROPIC_CONFIG_DIR";

/// Inside the slot directory, so removing the slot deletes it too.
const PROFILE_DIR: &str = "anthropic";

/// The built-in entry for the operator's existing home; never persisted.
pub const AMBIENT: &str = "ambient";

/// The legacy `settings.json` key, read once for migration and never written.
const LEGACY_KEY: &str = "harnessAccounts";

const REGISTRY: &str = "accounts.json";

/// What `--resume` and the CLI's own history read, relative to an account
/// home. Folders move file by file; [APPENDED] files are appended.
const HISTORY_DIRS: [&str; 5] = ["projects", "todos", "file-history", "plans", "session-env"];
const APPENDED: [&str; 1] = ["history.jsonl"];

/// Held across every registry read-modify-write, so two changes never race.
static WRITES: Mutex<()> = Mutex::new(());

fn slot_id_pattern() -> &'static regex::Regex {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN.get_or_init(|| regex::Regex::new(r"^acct-[0-9a-f]{8}(-[0-9a-f]+)?$").expect("slot id pattern"))
}

fn text(raw: Option<&Value>) -> Option<String> {
    raw.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

/// What `claude auth status` said a slot is signed in as, cached for first
/// paint only. The probe is always the truth.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Label {
    pub email: Option<String>,
    pub org_name: Option<String>,
    pub subscription_type: Option<String>,
}

impl Label {
    /// The JSON object in a status command's output, or None.
    pub fn try_parse(output: &str) -> Option<Label> {
        let (start, end) = (output.find('{')?, output.rfind('}')?);
        if end <= start {
            return None;
        }
        Label::from_json(&serde_json::from_str::<Value>(&output[start..=end]).ok()?)
    }

    pub fn from_json(raw: &Value) -> Option<Label> {
        let raw = raw.as_object()?;
        let label = Label { email: text(raw.get("email")), org_name: text(raw.get("orgName")), subscription_type: text(raw.get("subscriptionType")) };
        (!label.is_empty()).then_some(label)
    }

    pub fn is_empty(&self) -> bool {
        self.email.is_none() && self.org_name.is_none() && self.subscription_type.is_none()
    }

    pub fn to_json(&self) -> Value {
        let mut out = Map::new();
        for (key, value) in [("email", &self.email), ("orgName", &self.org_name), ("subscriptionType", &self.subscription_type)] {
            if let Some(v) = value {
                out.insert(key.into(), v.clone().into());
            }
        }
        Value::Object(out)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Slot {
    pub id: String,
    /// Resolved once at creation and stored verbatim: the credential is keyed
    /// by this exact spelling, so it is never re-derived.
    pub config_dir: Option<String>,
    /// Stored verbatim like [config_dir]; None on older slots until
    /// [Accounts::anthropic_config_dir_for] backfills it.
    pub anthropic_config_dir: Option<String>,
    pub nickname: Option<String>,
    pub label: Option<Label>,
    /// Who this slot is supposed to be. Separate from [label], which every
    /// probe refreshes, so the mismatch guard has something to compare against.
    pub expected: Option<Label>,
}

impl Slot {
    pub fn ambient() -> Slot {
        Slot { id: AMBIENT.into(), config_dir: None, anthropic_config_dir: None, nickname: None, label: None, expected: None }
    }

    pub fn is_ambient(&self) -> bool {
        self.id == AMBIENT
    }

    fn to_json(&self) -> Value {
        let mut out = Map::new();
        out.insert("id".into(), self.id.clone().into());
        if let Some(dir) = self.config_dir.as_ref().filter(|d| !d.is_empty()) {
            out.insert("configDir".into(), dir.clone().into());
        }
        if let Some(dir) = self.anthropic_config_dir.as_ref().filter(|d| !d.is_empty()) {
            out.insert("anthropicConfigDir".into(), dir.clone().into());
        }
        if let Some(nick) = self.nickname.as_ref().filter(|n| !n.trim().is_empty()) {
            out.insert("nickname".into(), nick.clone().into());
        }
        if let Some(label) = &self.label {
            out.insert("label".into(), label.to_json());
        }
        if let Some(label) = &self.expected {
            out.insert("expected".into(), label.to_json());
        }
        Value::Object(out)
    }

    /// None for anything without a usable id, including the ambient id.
    fn from_json(raw: &Value) -> Option<Slot> {
        let raw = raw.as_object()?;
        let id = text(raw.get("id"))?;
        if id == AMBIENT {
            return None;
        }
        // Verbatim, not trimmed: this is the string the credential is keyed by.
        let verbatim = |key: &str| raw.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from);
        Some(Slot {
            id,
            config_dir: verbatim("configDir"),
            anthropic_config_dir: verbatim("anthropicConfigDir"),
            nickname: text(raw.get("nickname")),
            label: raw.get("label").and_then(Label::from_json),
            expected: raw.get("expected").and_then(Label::from_json),
        })
    }
}

/// A running chat on an account home: what the removal guard and the stale
/// check read.
#[derive(Clone, Debug, PartialEq)]
pub struct PaneUse {
    pub provider_id: String,
    pub label: String,
    pub workspace: String,
    /// The account home it launched with; empty for the system account.
    pub config_dir: String,
}

impl PaneUse {
    pub fn to_json(&self) -> Value {
        json!({"label": self.label, "workspace": self.workspace})
    }
}

/// Why a slot was not removed. The client words each one.
#[derive(Clone, Debug, PartialEq)]
pub enum Refusal {
    Ambient { home: String },
    NoSuchSlot,
    PanesRunning(Vec<PaneUse>),
    NotInside { root: String },
    CouldNotDelete { dir: String, error: String },
}

impl Refusal {
    pub fn to_json(&self) -> Value {
        match self {
            Refusal::Ambient { home } => json!({"kind": "ambient", "home": home}),
            Refusal::NoSuchSlot => json!({"kind": "noSuchSlot"}),
            Refusal::PanesRunning(panes) => {
                json!({"kind": "panesRunning", "panes": panes.iter().map(PaneUse::to_json).collect::<Vec<_>>()})
            }
            Refusal::NotInside { root } => json!({"kind": "notInside", "root": root}),
            Refusal::CouldNotDelete { dir, error } => json!({"kind": "couldNotDelete", "dir": dir, "error": error}),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct MoveReport {
    pub moved: Vec<String>,
    /// Files the keeper already had in a different version; the loser's copy
    /// sits beside it as `<name>.from-<slot>.<ext>`.
    pub kept_both: Vec<String>,
    pub failed: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Merge {
    Merged(MoveReport),
    /// The panes that postponed it.
    Postponed(Vec<PaneUse>),
    FailedMove(MoveReport),
    Refused(Refusal),
}

/// Every live chat of a harness on an account home.
pub type PanesOn<'a> = &'a dyn Fn(&str, &str) -> Vec<PaneUse>;

/// The registry, slot directories and resolution rule for one harness.
pub struct Accounts {
    pub harness: &'static Harness,
    data_root: PathBuf,
    /// The operator's own home for the harness, else the real one; a test seam.
    ambient_override: Option<PathBuf>,
    /// Slots found as bare folders this run, so a duplicate can name its source.
    adopted: Mutex<HashSet<String>>,
}

impl Accounts {
    pub fn new(harness: &'static Harness, data_root: &Path) -> Accounts {
        Accounts { harness, data_root: data_root.to_path_buf(), ambient_override: None, adopted: Mutex::new(HashSet::new()) }
    }

    #[cfg(test)]
    fn with_ambient(harness: &'static Harness, data_root: &Path, ambient: &Path) -> Accounts {
        Accounts { ambient_override: Some(ambient.to_path_buf()), ..Accounts::new(harness, data_root) }
    }

    pub fn provider_id(&self) -> &'static str {
        self.harness.id
    }

    fn accounts_dir(&self) -> PathBuf {
        self.data_root.join("harness-accounts")
    }

    fn registry_file(&self) -> PathBuf {
        self.accounts_dir().join(REGISTRY)
    }

    pub fn slots_root(&self) -> PathBuf {
        self.accounts_dir().join(self.harness.id)
    }

    fn slot_dir(&self, id: &str) -> PathBuf {
        self.slots_root().join(id)
    }

    /// Claude takes the slot as its config home; every other harness seeds
    /// its own home from it.
    fn pins_config_dir(&self) -> bool {
        self.harness.id == "claude"
    }

    /// Whether the CLI can say who is signed in (it has a status command that names the account).
    pub fn has_probeable_identity(&self) -> bool {
        self.harness.id == "claude"
    }

    /// Whether a second account can be kept apart from the first: the CLI's
    /// sign-in lives in a home a slot can stand for. Antigravity's is in the
    /// keyring every folder shares, so a sign-in on a slot would replace the
    /// operator's own.
    pub fn has_slots(&self) -> bool {
        self.pins_config_dir() || self.harness.home_env.is_some()
    }

    pub fn list_slots(&self) -> Vec<Slot> {
        let registry = self.registry();
        let mut out = vec![ambient_of(&registry)];
        out.extend(self.slots_from(&registry));
        out
    }

    /// The system account, with the name the operator gave it.
    fn ambient_slot(&self) -> Slot {
        ambient_of(&self.registry())
    }

    pub fn persisted_slots(&self) -> Vec<Slot> {
        self.slots_from(&self.registry())
    }

    pub fn slot_by_id(&self, id: Option<&str>) -> Option<Slot> {
        let id = id.filter(|id| !id.is_empty())?;
        if id == AMBIENT {
            return Some(self.ambient_slot());
        }
        self.persisted_slots().into_iter().find(|s| s.id == id)
    }

    pub fn default_slot_id(&self) -> Option<String> {
        text(self.registry().get("default"))
    }

    /// The workspace at [workspace_dir]'s own pick for this harness.
    pub fn workspace_override(&self, workspace_dir: Option<&Path>) -> Option<String> {
        crate::workspaces::harness_account_id(&self.data_root, workspace_dir?, self.harness.id)
    }

    pub fn thread_override(&self, thread_id: Option<&str>) -> Option<String> {
        let thread_id = thread_id.filter(|t| !t.is_empty())?;
        let id = self.registry().get("threads")?.get(thread_id)?.as_str()?.to_string();
        (!id.is_empty()).then_some(id)
    }

    /// The slot for a launch: thread choice, workspace override, global
    /// default, then the system account.
    pub fn resolve_slot(&self, workspace_dir: Option<&Path>, thread_id: Option<&str>) -> Slot {
        self.slot_by_id(self.thread_override(thread_id).as_deref())
            .or_else(|| self.slot_by_id(self.workspace_override(workspace_dir).as_deref()))
            .or_else(|| self.slot_by_id(self.default_slot_id().as_deref()))
            .unwrap_or_else(|| self.ambient_slot())
    }

    /// The single accessor every launch and probe uses, so they pass the same
    /// bytes. None for the system account.
    pub fn config_dir_for(&self, slot_id: Option<&str>) -> Option<String> {
        let id = slot_id.filter(|id| !id.is_empty() && *id != AMBIENT)?;
        let slot = self.slot_by_id(Some(id))?;
        if let Some(stored) = slot.config_dir.filter(|d| !d.is_empty()) {
            return Some(stored);
        }
        // No stored path (a hand-written entry): the one derivation.
        Some(self.slot_dir(id).to_string_lossy().into_owned())
    }

    pub fn anthropic_config_dir_for(&self, slot_id: Option<&str>) -> Option<String> {
        if self.harness.id != "claude" {
            return None;
        }
        let id = slot_id.filter(|id| !id.is_empty() && *id != AMBIENT)?;
        let slot = self.slot_by_id(Some(id))?;
        if let Some(stored) = slot.anthropic_config_dir.filter(|d| !d.is_empty()) {
            return Some(stored);
        }
        let established = self.establish_profile_dir(id)?;
        let backfill = established.clone();
        // Guarded again inside the change: a concurrent reader may have set it.
        self.update_slot(id, move |s| {
            if s.anthropic_config_dir.is_none() {
                s.anthropic_config_dir = Some(backfill.clone());
            }
        });
        self.slot_by_id(Some(id)).and_then(|s| s.anthropic_config_dir).or(Some(established))
    }

    /// Creates and canonicalises the profile home, the one place it is spelled.
    fn establish_profile_dir(&self, id: &str) -> Option<String> {
        let dir = self.slot_dir(id).join(PROFILE_DIR);
        fs::create_dir_all(&dir).ok()?;
        Some(resolved(&dir))
    }

    /// Both of Claude's identity homes for [slot_id]; empty for the system account.
    pub fn claude_identity_environment(&self, slot_id: Option<&str>) -> Vec<(String, String)> {
        let Some(config) = self.config_dir_for(slot_id) else {
            return Vec::new();
        };
        let mut env = vec![(CLAUDE_CONFIG_DIR.to_string(), config)];
        if let Some(profile) = self.anthropic_config_dir_for(slot_id) {
            env.push((ANTHROPIC_CONFIG_DIR.to_string(), profile));
        }
        env
    }

    /// The env a status probe or a sign-in of [slot_id] runs under: the same
    /// home a chat on that slot would get.
    pub fn probe_environment(&self, slot_id: Option<&str>) -> Vec<(String, String)> {
        if self.pins_config_dir() {
            return self.claude_identity_environment(slot_id);
        }
        let Some(variable) = self.harness.home_env else {
            return Vec::new();
        };
        match self.config_dir_for(slot_id).or_else(|| self.ambient_home().map(|h| h.to_string_lossy().into_owned())) {
            Some(dir) => vec![(variable.to_string(), dir)],
            None => Vec::new(),
        }
    }

    /// The env a Claude launch on [slot_id] carries; empty for any other
    /// harness, whose account travels as the home it is seeded from.
    pub fn environment_for(&self, slot_id: Option<&str>) -> Vec<(String, String)> {
        if !self.pins_config_dir() {
            return Vec::new();
        }
        self.claude_identity_environment(slot_id)
    }

    /// Creates a slot seeded from the home the workspace resolves to now, so
    /// trust and settings carry forward.
    pub fn add_slot(&self, nickname: Option<String>, seed_from: Option<&Path>) -> Result<Slot, String> {
        let id = self.new_slot_id();
        let dir = self.slot_dir(&id);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        // Canonicalised once, here, after it exists.
        let canonical = resolved(&dir);
        let numbered = self.persisted_slots().iter().filter(|s| s.id != id).count() + 2;
        let slot = Slot {
            id: id.clone(),
            config_dir: Some(canonical.clone()),
            anthropic_config_dir: if self.harness.id == "claude" { self.establish_profile_dir(&id) } else { None },
            // A harness that cannot name its account would show only its id;
            // the words are the app's own.
            nickname: nickname.or_else(|| (!self.has_probeable_identity()).then(|| format!("Account {numbered}"))),
            label: None,
            expected: None,
        };
        let source = self.resolve_slot(seed_from, None);
        self.seed_slot(Path::new(&canonical), self.config_dir_for(Some(&source.id)).as_deref());
        if self.harness.id == "codex" {
            pin_codex_file_store(Path::new(&canonical));
        }
        let kept = slot.clone();
        self.mutate(move |registry| {
            let mut slots: Vec<Slot> = slots_listed(registry).into_iter().filter(|s| s.id != kept.id).collect();
            slots.push(kept.clone());
            put_slots(registry, &slots);
        })?;
        Ok(slot)
    }

    /// None or the ambient id clears it: "no default" and "ambient" are one state.
    pub fn set_default_slot_id(&self, slot_id: Option<&str>) -> Result<(), String> {
        let id = slot_id.filter(|id| !id.is_empty() && *id != AMBIENT).map(String::from);
        self.mutate(move |registry| match &id {
            Some(id) => {
                registry.insert("default".into(), id.clone().into());
            }
            None => {
                registry.shift_remove("default");
            }
        })
    }

    /// Unlike the default, the ambient id is stored: "use the system account"
    /// must beat a workspace pin.
    pub fn set_thread_slot_id(&self, thread_id: &str, slot_id: Option<&str>) -> Result<(), String> {
        let (thread, id) = (thread_id.to_string(), slot_id.filter(|id| !id.is_empty()).map(String::from));
        self.mutate(move |registry| {
            let mut threads = registry.get("threads").and_then(Value::as_object).cloned().unwrap_or_default();
            match &id {
                Some(id) => {
                    threads.insert(thread.clone(), id.clone().into());
                }
                None => {
                    threads.shift_remove(&thread);
                }
            }
            if threads.is_empty() {
                registry.shift_remove("threads");
            } else {
                registry.insert("threads".into(), Value::Object(threads));
            }
        })
    }

    /// Blank clears it. The system account is never listed among the slots,
    /// so its name is kept beside them.
    pub fn set_nickname(&self, slot_id: &str, nickname: Option<&str>) {
        let nick = nickname.map(str::trim).filter(|n| !n.is_empty()).map(String::from);
        if slot_id == AMBIENT {
            let _ = self.mutate(move |registry| match &nick {
                Some(nick) => {
                    registry.insert(AMBIENT_NICKNAME.into(), nick.clone().into());
                }
                None => {
                    registry.shift_remove(AMBIENT_NICKNAME);
                }
            });
            return;
        }
        self.update_slot(slot_id, move |s| s.nickname = nick.clone());
    }

    /// Refreshes only the cached label, never the expectation.
    pub fn cache_label(&self, slot_id: &str, label: Option<Label>) {
        self.update_slot(slot_id, move |s| s.label = label.clone());
    }

    /// Establishes who [slot_id] should be, only when nothing has:
    /// overwriting would let the mismatch guard compare a probe against itself.
    pub fn adopt_expected_identity(&self, slot_id: &str, label: Option<&Label>) {
        let Some(label) = label.filter(|l| l.email.as_deref().is_some_and(|e| !e.trim().is_empty())).cloned() else {
            return;
        };
        self.update_slot(slot_id, move |s| {
            if s.expected.is_none() {
                s.expected = Some(label.clone());
            }
        });
    }

    /// Re-points the expectation: the operator affirming a deliberate switch.
    pub fn set_expected_identity(&self, slot_id: &str, label: Option<Label>) {
        self.update_slot(slot_id, move |s| s.expected = label.clone());
    }

    /// Removes a slot and deletes its directory; the guards live here.
    pub fn remove_slot(&self, slot_id: &str, panes_on: PanesOn) -> Result<(), Refusal> {
        if slot_id == AMBIENT {
            return Err(Refusal::Ambient { home: self.ambient_label() });
        }
        if self.slot_by_id(Some(slot_id)).is_none() {
            return Err(Refusal::NoSuchSlot);
        }
        // Before anything is deleted: refuse while a live chat uses this home.
        if let Some(config) = self.config_dir_for(Some(slot_id)) {
            let live = panes_on(self.harness.id, &config);
            if !live.is_empty() {
                return Err(Refusal::PanesRunning(live));
            }
        }
        // The derived path, not the stored one: a resolved prefix would defeat
        // the containment check.
        let root = self.slots_root();
        let dir = self.slot_dir(slot_id);
        if dir.parent() != Some(root.as_path()) || dir.file_name().and_then(|n| n.to_str()) != Some(slot_id) {
            return Err(Refusal::NotInside { root: root.to_string_lossy().into_owned() });
        }
        if dir.exists() {
            if let Err(e) = fs::remove_dir_all(&dir) {
                return Err(Refusal::CouldNotDelete { dir: dir.to_string_lossy().into_owned(), error: e.to_string() });
            }
        }
        // The last slot gone leaves the harness's folder empty; non-recursive,
        // so anything else in it is kept.
        if fs::read_dir(&root).is_ok_and(|mut d| d.next().is_none()) {
            let _ = fs::remove_dir(&root);
        }
        let id = slot_id.to_string();
        let _ = self.mutate(move |registry| {
            let slots: Vec<Slot> = slots_listed(registry).into_iter().filter(|s| s.id != id).collect();
            put_slots(registry, &slots);
            for key in ["default", "pendingNew"] {
                if registry.get(key).and_then(Value::as_str) == Some(id.as_str()) {
                    registry.shift_remove(key);
                }
            }
            if let Some(threads) = registry.get("threads").and_then(Value::as_object).cloned() {
                let kept: Map<String, Value> = threads.into_iter().filter(|(_, v)| v.as_str() != Some(id.as_str())).collect();
                if kept.is_empty() {
                    registry.shift_remove("threads");
                } else {
                    registry.insert("threads".into(), Value::Object(kept));
                }
            }
        });
        // Stale workspace pins too; best effort.
        let _ = crate::workspaces::clear_harness_account(&self.data_root, self.harness.id, slot_id);
        Ok(())
    }

    /// The slot an Add account made and has not yet seen signed in. Persisted,
    /// so a quit mid sign-in is cleaned up on the next launch.
    pub fn pending_new_slot_id(&self) -> Option<String> {
        text(self.registry().get("pendingNew"))
    }

    pub fn set_pending_new_slot_id(&self, slot_id: Option<&str>) -> Result<(), String> {
        let id = slot_id.filter(|id| !id.is_empty()).map(String::from);
        self.mutate(move |registry| match &id {
            Some(id) => {
                registry.insert("pendingNew".into(), id.clone().into());
            }
            None => {
                registry.shift_remove("pendingNew");
            }
        })
    }

    pub fn was_adopted(&self, slot_id: &str) -> bool {
        self.adopted.locked().contains(slot_id)
    }

    /// The live chats on [slot_id]'s home; empty for the system account.
    pub fn panes_on_slot(&self, slot_id: &str, panes_on: PanesOn) -> Vec<PaneUse> {
        self.config_dir_for(Some(slot_id)).map(|dir| panes_on(self.harness.id, &dir)).unwrap_or_default()
    }

    /// Folds [loser] into [keeper]: moves its history into the keeper's home,
    /// re-points every default, thread and workspace pin, then removes it. A
    /// file the keeper already has is kept beside it under a new name, never
    /// overwritten. Nothing is removed while a chat runs on the loser or while
    /// any history file is left behind; calling it again carries on.
    pub fn merge_slot_into(&self, loser: &str, keeper: &str, panes_on: PanesOn) -> Merge {
        let (lost, kept) = (self.slot_by_id(Some(loser)), self.slot_by_id(Some(keeper)));
        if lost.as_ref().is_none_or(Slot::is_ambient) || kept.is_none() || loser == keeper {
            return Merge::Refused(Refusal::NoSuchSlot);
        }
        let live = self.panes_on_slot(loser, panes_on);
        if !live.is_empty() {
            return Merge::Postponed(live);
        }
        let from = self.config_dir_for(Some(loser));
        let to = self.config_dir_for(Some(keeper)).or_else(|| self.ambient_home().map(|h| h.to_string_lossy().into_owned()));
        let (Some(from), Some(to)) = (from, to) else {
            return Merge::Refused(Refusal::NoSuchSlot);
        };
        let report = move_history(Path::new(&from), Path::new(&to), loser);
        if !report.failed.is_empty() {
            return Merge::FailedMove(report);
        }
        self.repoint(loser, keeper);
        let left = history_files_in(Path::new(&from));
        if !left.is_empty() {
            return Merge::FailedMove(MoveReport { failed: left, ..report });
        }
        match self.remove_slot(loser, panes_on) {
            Ok(()) => Merge::Merged(report),
            Err(why) => Merge::Refused(why),
        }
    }

    /// Every reference to [loser] now names [keeper]. The system account is
    /// "no default" globally, and its id in a thread or workspace pin.
    fn repoint(&self, loser: &str, keeper: &str) {
        let (lost, kept) = (loser.to_string(), keeper.to_string());
        let _ = self.mutate(move |registry| {
            if registry.get("default").and_then(Value::as_str) == Some(lost.as_str()) {
                if kept == AMBIENT {
                    registry.shift_remove("default");
                } else {
                    registry.insert("default".into(), kept.clone().into());
                }
            }
            if registry.get("pendingNew").and_then(Value::as_str) == Some(lost.as_str()) {
                registry.shift_remove("pendingNew");
            }
            if let Some(threads) = registry.get("threads").and_then(Value::as_object).cloned() {
                let moved: Map<String, Value> =
                    threads.into_iter().map(|(k, v)| if v.as_str() == Some(lost.as_str()) { (k, kept.clone().into()) } else { (k, v) }).collect();
                registry.insert("threads".into(), Value::Object(moved));
            }
        });
        let _ = crate::workspaces::repoint_harness_account(&self.data_root, self.harness.id, loser, keeper);
    }

    /// Copies the non-credential config a fresh slot needs, so a chat does
    /// not meet a first-run prompt. Nothing copied may be a credential.
    fn seed_slot(&self, destination: &Path, source: Option<&str>) {
        if self.harness.id == "claude" {
            seed_projects(destination, &claude_config_file(source));
        }
        let Some(source) = source.map(PathBuf::from).or_else(|| self.ambient_home()) else {
            return;
        };
        let names: &[&str] = if self.harness.id == "claude" { &["settings.json", "CLAUDE.md"] } else { &[] };
        for name in names {
            let from = source.join(name);
            if from.is_file() {
                // One unreadable file is not a reason to fail the whole slot.
                let _ = fs::copy(&from, destination.join(name));
            }
        }
    }

    /// The operator's own home for this harness (`~/.claude`, `~/.codex`).
    pub fn ambient_home(&self) -> Option<PathBuf> {
        if let Some(home) = &self.ambient_override {
            return Some(home.clone());
        }
        let set = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
        Some(PathBuf::from(set("USERPROFILE").or_else(|| set("HOME"))?).join(self.harness.config_dir))
    }

    /// Every account home: the system one, then each slot's.
    pub fn all_homes(&self) -> Vec<String> {
        let mut out: Vec<String> = self.ambient_home().map(|h| h.to_string_lossy().into_owned()).into_iter().collect();
        out.extend(self.persisted_slots().iter().filter_map(|s| self.config_dir_for(Some(&s.id))));
        out
    }

    /// `~/.codex`: how the system account names the home it stands for.
    pub fn ambient_label(&self) -> String {
        format!("~/{}", self.harness.config_dir)
    }

    fn new_slot_id(&self) -> String {
        let existing: HashSet<String> = self.persisted_slots().into_iter().map(|s| s.id).collect();
        let mut attempt = 0u32;
        loop {
            let id = format!("acct-{:04x}{:04x}", rand::random::<u16>(), rand::random::<u16>());
            // A clash would point two slots at one directory, so it is checked.
            if !existing.contains(&id) && !self.slot_dir(&id).exists() {
                return id;
            }
            if attempt > 64 {
                return format!("{id}-{attempt:x}");
            }
            attempt += 1;
        }
    }

    /// This harness's map in the registry.
    fn registry(&self) -> Map<String, Value> {
        self.read_root().0.get(self.harness.id).and_then(Value::as_object).cloned().unwrap_or_default()
    }

    /// Reads the slot list inside the change, so concurrent changes to other
    /// slots survive.
    fn update_slot(&self, slot_id: &str, change: impl Fn(&mut Slot)) {
        let id = slot_id.to_string();
        let _ = self.mutate(move |registry| {
            let mut slots = slots_listed(registry);
            let Some(slot) = slots.iter_mut().find(|s| s.id == id) else {
                return;
            };
            change(slot);
            put_slots(registry, &slots);
        });
    }

    /// Read-modify-write of this harness's map; the others are carried through.
    fn mutate(&self, change: impl FnOnce(&mut Map<String, Value>)) -> Result<(), String> {
        let _held = WRITES.locked();
        let (root, damaged) = self.read_root();
        if damaged {
            let file = self.registry_file();
            let aside = format!("{}.damaged-{}", file.to_string_lossy(), chrono::Utc::now().timestamp_millis());
            let _ = fs::rename(&file, aside);
        }
        let mut root = root;
        let mut registry = root.get(self.harness.id).and_then(Value::as_object).cloned().unwrap_or_default();
        // Adoption is persisted on the first write.
        let slots = self.slots_from(&registry);
        put_slots(&mut registry, &slots);
        change(&mut registry);
        if registry.get("slots").and_then(Value::as_array).is_some_and(Vec::is_empty) {
            registry.shift_remove("slots");
        }
        if registry.is_empty() {
            root.shift_remove(self.harness.id);
        } else {
            root.insert(self.harness.id.into(), Value::Object(registry));
        }
        crate::workspaces::write_file(&self.registry_file(), &dart_json_indented(&Value::Object(root))).map_err(|(_, why)| why)
    }

    /// The registry's slots plus every slot directory it does not name: the
    /// directories are the source of truth for which accounts exist.
    fn slots_from(&self, registry: &Map<String, Value>) -> Vec<Slot> {
        let mut out = slots_listed(registry);
        let known: HashSet<String> = out.iter().map(|s| s.id.clone()).collect();
        out.extend(self.orphan_slots(&known));
        out
    }

    fn orphan_slots(&self, known: &HashSet<String>) -> Vec<Slot> {
        let Ok(entries) = fs::read_dir(self.slots_root()) else {
            return Vec::new();
        };
        let mut found: Vec<(i128, Slot)> = Vec::new();
        for entry in entries.flatten() {
            if !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let Some(id) = entry.file_name().to_str().map(String::from) else {
                continue;
            };
            if !slot_id_pattern().is_match(&id) || known.contains(&id) {
                continue;
            }
            self.adopted.locked().insert(id.clone());
            let path = entry.path();
            let profile = path.join(PROFILE_DIR);
            let stamp = entry.metadata().map(|m| changed_at(&m)).unwrap_or(0);
            found.push((
                stamp,
                Slot {
                    id,
                    config_dir: Some(resolved(&path)),
                    anthropic_config_dir: (self.harness.id == "claude" && profile.is_dir()).then(|| resolved(&profile)),
                    nickname: None,
                    label: None,
                    expected: None,
                },
            ));
        }
        found.sort_by_key(|(at, _)| *at);
        found.into_iter().map(|(_, s)| s).collect()
    }

    /// The registry and whether it was damaged. Missing is the one moment the
    /// old `settings.json` registry is migrated.
    fn read_root(&self) -> (Map<String, Value>, bool) {
        let file = self.registry_file();
        if !file.exists() {
            // Once, ever: a later missing registry reads as empty (slot folders
            // are still adopted) rather than migrating again.
            let marker = PathBuf::from(format!("{}.migrated", file.to_string_lossy()));
            if marker.exists() {
                return (Map::new(), false);
            }
            let migrated = self.legacy_root();
            if !migrated.is_empty() {
                let text = dart_json_indented(&Value::Object(migrated.clone()));
                if crate::workspaces::write_file(&file, &text).is_err() {
                    return (migrated, false);
                }
                // Without the marker the next read simply migrates again.
                let _ = fs::write(&marker, "");
            }
            return (migrated, false);
        }
        match fs::read_to_string(&file).ok().and_then(|raw| decode_tolerant(&raw)) {
            Some(Value::Object(root)) => (root, false),
            _ => (Map::new(), true),
        }
    }

    fn legacy_root(&self) -> Map<String, Value> {
        fs::read_to_string(self.data_root.join("settings.json"))
            .ok()
            .and_then(|raw| decode_tolerant(&raw))
            .and_then(|v| v.get(LEGACY_KEY)?.as_object().cloned())
            .unwrap_or_default()
    }
}

fn slots_listed(registry: &Map<String, Value>) -> Vec<Slot> {
    let mut seen = HashSet::new();
    registry.get("slots").and_then(Value::as_array).into_iter().flatten().filter_map(Slot::from_json).filter(|s| seen.insert(s.id.clone())).collect()
}

/// Where a harness's map keeps the system account's name.
const AMBIENT_NICKNAME: &str = "ambientNickname";

fn ambient_of(registry: &Map<String, Value>) -> Slot {
    Slot { nickname: text(registry.get(AMBIENT_NICKNAME)), ..Slot::ambient() }
}

fn put_slots(registry: &mut Map<String, Value>, slots: &[Slot]) {
    registry.insert("slots".into(), Value::Array(slots.iter().map(Slot::to_json).collect()));
}

/// The real on-disk spelling, else as given.
fn resolved(path: &Path) -> String {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf()).to_string_lossy().into_owned()
}

/// The inode change time, the creation time on Windows.
fn changed_at(meta: &fs::Metadata) -> i128 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.ctime() as i128 * 1_000_000_000 + meta.ctime_nsec() as i128
    }
    #[cfg(not(unix))]
    {
        meta.created().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i128)
    }
}

/// JSON tolerating a byte-order mark and the trailing junk a torn write leaves.
fn decode_tolerant(raw: &str) -> Option<Value> {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    serde_json::Deserializer::from_str(raw).into_iter::<Value>().next()?.ok()
}

/// `.claude.json` in a pinned config
/// home, else the operator's own.
fn claude_config_file(config_dir: Option<&str>) -> Option<PathBuf> {
    if let Some(dir) = config_dir.filter(|d| !d.trim().is_empty()) {
        return Some(Path::new(dir.trim()).join(".claude.json"));
    }
    if let Some(dir) = std::env::var(CLAUDE_CONFIG_DIR).ok().filter(|d| !d.trim().is_empty()) {
        return Some(Path::new(dir.trim()).join(".claude.json"));
    }
    let home = ["USERPROFILE", "HOME"].iter().find_map(|v| std::env::var(v).ok().filter(|h| !h.trim().is_empty()))?;
    Some(Path::new(home.trim()).join(".claude.json"))
}

/// Windows keys a project by either separator.
fn separator_spellings(path: &str) -> Vec<String> {
    if !cfg!(windows) {
        return vec![path.to_string()];
    }
    let mut out = vec![path.to_string()];
    for spelled in [path.replace('/', "\\"), path.replace('\\', "/")] {
        if !out.contains(&spelled) {
            out.push(spelled);
        }
    }
    out
}

/// Only each folder's trust flag and the onboarding mark go into a fresh
/// slot's `.claude.json`: the rest of a `projects` entry belongs to the
/// account that earned it.
fn seed_projects(destination: &Path, source: &Option<PathBuf>) {
    let Some(config) = source.as_ref().and_then(|f| fs::read_to_string(f).ok()).and_then(|raw| decode_tolerant(&raw)) else {
        return;
    };
    let Some(config) = config.as_object() else {
        return;
    };
    let mut seeded = Map::new();
    for (key, value) in config.get("projects").and_then(Value::as_object).into_iter().flatten() {
        if key.is_empty() || value.get("hasTrustDialogAccepted") != Some(&Value::Bool(true)) {
            continue;
        }
        for spelling in separator_spellings(&crate::folder_trust::canonical(key)) {
            seeded.insert(spelling, json!({"hasTrustDialogAccepted": true}));
        }
    }
    // Carried forward from the source, not asserted.
    let onboarded = config.get("hasCompletedOnboarding") == Some(&Value::Bool(true));
    if seeded.is_empty() && !onboarded {
        return;
    }
    let mut out = Map::new();
    if onboarded {
        out.insert("hasCompletedOnboarding".into(), true.into());
    }
    if !seeded.is_empty() {
        out.insert("projects".into(), Value::Object(seeded));
    }
    // Non-fatal: the slot works, its chats will just be asked about trust.
    let _ = fs::write(destination.join(".claude.json"), dart_json_indented(&Value::Object(out)));
}

/// `cli_auth_credentials_store = "file"`, so `codex login` writes
/// `auth.json` inside the slot rather than the OS keyring.
fn pin_codex_file_store(slot_dir: &Path) {
    let file = slot_dir.join("config.toml");
    if !file.exists() {
        let _ = fs::write(file, "cli_auth_credentials_store = \"file\"\n");
    }
}

/// Every history file under [home], relative to it, `/`-separated. The guard
/// before a merged slot's folder is deleted.
pub fn history_files_in(home: &Path) -> Vec<String> {
    fn walk(dir: &Path, base: &Path, out: &mut Vec<String>) {
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let Ok(kind) = entry.file_type() else { continue };
            if kind.is_dir() {
                walk(&entry.path(), base, out);
            } else if kind.is_file() {
                if let Ok(rel) = entry.path().strip_prefix(base) {
                    out.push(rel.to_string_lossy().replace('\\', "/"));
                }
            }
        }
    }
    let mut out: Vec<String> = APPENDED.iter().filter(|n| home.join(n).is_file()).map(|n| n.to_string()).collect();
    for name in HISTORY_DIRS {
        walk(&home.join(name), home, &mut out);
    }
    out
}

fn move_history(from: &Path, to: &Path, tag: &str) -> MoveReport {
    let mut report = MoveReport::default();
    for name in APPENDED {
        let src = from.join(name);
        if !src.is_file() {
            continue;
        }
        let appended = (|| -> std::io::Result<()> {
            use std::io::Write;
            fs::create_dir_all(to)?;
            let bytes = fs::read(&src)?;
            fs::OpenOptions::new().create(true).append(true).open(to.join(name))?.write_all(&bytes)?;
            fs::remove_file(&src)
        })();
        if appended.is_ok() { &mut report.moved } else { &mut report.failed }.push(name.to_string());
    }
    for rel in history_files_in(from) {
        if APPENDED.contains(&rel.as_str()) {
            continue;
        }
        match move_file(&from.join(&rel), &to.join(&rel), tag) {
            Ok(true) => report.moved.push(rel),
            Ok(false) => report.kept_both.push(rel),
            Err(_) => report.failed.push(rel),
        }
    }
    report
}

/// Moves [src] to [dest]; true when it landed there, false when the keeper
/// already had a different file there and [src] was kept beside it.
fn move_file(src: &Path, dest: &Path, tag: &str) -> std::io::Result<bool> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut target = dest.to_path_buf();
    let mut kept_both = false;
    let mut n = 0u32;
    while target.exists() {
        if same_bytes(src, &target) {
            fs::remove_file(src)?;
            return Ok(!kept_both);
        }
        kept_both = true;
        let stem = dest.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let ext = dest.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let suffix = if n == 0 { String::new() } else { format!("-{n}") };
        target = dest.with_file_name(format!("{stem}.from-{tag}{suffix}{ext}"));
        n += 1;
    }
    if fs::rename(src, &target).is_err() {
        // Another volume: copy, check the copy, then let the original go.
        fs::copy(src, &target)?;
        if !same_bytes(src, &target) {
            let _ = fs::remove_file(&target);
            return Err(std::io::Error::other("copy did not match"));
        }
        fs::remove_file(src)?;
    }
    Ok(!kept_both)
}

fn same_bytes(a: &Path, b: &Path) -> bool {
    match (fs::read(a), fs::read(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// A Claude session id as the app mints it. Anything else is refused, so an
/// id can never walk out of the directory it is joined onto.
fn session_id_ok(id: &str) -> bool {
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN.get_or_init(|| regex::Regex::new(r"^[0-9A-Za-z][0-9A-Za-z_-]{7,127}$").expect("session id pattern")).is_match(id)
}

/// Whether Claude config folder [home] holds conversation [session], under
/// any project. One it lacks makes `--resume` fail with "No conversation
/// found", so a launch starts a new one instead.
pub fn has_claude_conversation(session: &str, home: &Path) -> bool {
    let file_name = format!("{session}.jsonl");
    session_id_ok(session) && fs::read_dir(home.join("projects")).into_iter().flatten().flatten().any(|e| e.path().join(&file_name).is_file())
}

/// Copies conversation [session] into [target]
/// from whichever of [homes] holds the newest copy, when the target lacks it
/// or holds an older one. Claude files conversations inside its config home,
/// so `--resume` under another account finds nothing. A copy, never a move;
/// no credential is touched. The home it copied from, or None.
pub fn carry_claude_conversation(session: &str, target: &Path, homes: &[PathBuf]) -> Option<PathBuf> {
    if !session_id_ok(session) {
        return None;
    }
    let file_name = format!("{session}.jsonl");
    let mut newest: Option<(PathBuf, std::ffi::OsString, PathBuf, std::time::SystemTime)> = None;
    let mut all = vec![target.to_path_buf()];
    all.extend(homes.iter().filter(|h| h.as_path() != target).cloned());
    // Strictly newer replaces the target: a Windows copy keeps its timestamp,
    // so a tie means already carried.
    for home in all {
        for entry in fs::read_dir(home.join("projects")).into_iter().flatten().flatten() {
            if !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let file = entry.path().join(&file_name);
            let Ok(modified) = fs::metadata(&file).and_then(|m| m.modified()) else { continue };
            if newest.as_ref().is_none_or(|(_, _, _, at)| modified > *at) {
                newest = Some((home.clone(), entry.file_name(), file, modified));
            }
        }
    }
    let (home, project, file, _) = newest?;
    if home == target {
        return None;
    }
    let dest = target.join("projects").join(&project);
    fs::create_dir_all(&dest).ok()?;
    fs::copy(&file, dest.join(&file_name)).ok()?;
    let _ = copy_tree(&home.join("projects").join(&project).join(session), &dest.join(session));
    let _ = copy_tree(&home.join("file-history").join(session), &target.join("file-history").join(session));
    Some(home)
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if !from.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)?.flatten() {
        let kind = entry.file_type()?;
        let dest = to.join(entry.file_name());
        if kind.is_dir() {
            copy_tree(&entry.path(), &dest)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), dest)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness_auth::harness;

    fn scratch(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!("cs-accounts-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        fs::canonicalize(&root).unwrap()
    }

    fn none(_: &str, _: &str) -> Vec<PaneUse> {
        Vec::new()
    }

    #[test]
    fn a_slot_resolves_by_thread_then_default_then_the_system_account() {
        let root = scratch("resolve");
        let ambient = root.join("home/.claude");
        fs::create_dir_all(&ambient).unwrap();
        fs::write(ambient.join("settings.json"), "{}").unwrap();
        let accounts = Accounts::with_ambient(harness("claude").unwrap(), &root, &ambient);
        assert!(accounts.resolve_slot(None, None).is_ambient());
        let slot = accounts.add_slot(None, None).unwrap();
        assert!(slot_id_pattern().is_match(&slot.id));
        let dir = PathBuf::from(slot.config_dir.clone().unwrap());
        assert!(dir.join("settings.json").is_file(), "the system account's settings seed the slot");
        assert!(dir.join("anthropic").is_dir());
        accounts.set_default_slot_id(Some(&slot.id)).unwrap();
        assert_eq!(accounts.resolve_slot(None, None).id, slot.id);
        accounts.set_thread_slot_id("t-1", Some(AMBIENT)).unwrap();
        assert!(accounts.resolve_slot(None, Some("t-1")).is_ambient(), "a thread's system pick beats the default");
        let env = accounts.environment_for(Some(&slot.id));
        assert_eq!(env[0], (CLAUDE_CONFIG_DIR.to_string(), slot.config_dir.clone().unwrap()));
        assert_eq!(env[1].0, ANTHROPIC_CONFIG_DIR);
        assert!(accounts.environment_for(Some(AMBIENT)).is_empty());
    }

    #[test]
    fn a_removed_slot_takes_its_folder_and_every_pin_with_it() {
        let root = scratch("remove");
        let accounts = Accounts::with_ambient(harness("claude").unwrap(), &root, &root.join("h"));
        let slot = accounts.add_slot(Some("Work".into()), None).unwrap();
        accounts.set_default_slot_id(Some(&slot.id)).unwrap();
        accounts.set_thread_slot_id("t-1", Some(&slot.id)).unwrap();
        let busy =
            |_: &str, _: &str| vec![PaneUse { provider_id: "claude".into(), label: "a".into(), workspace: "w".into(), config_dir: String::new() }];
        assert!(matches!(accounts.remove_slot(&slot.id, &busy), Err(Refusal::PanesRunning(_))));
        assert_eq!(accounts.remove_slot(AMBIENT, &none), Err(Refusal::Ambient { home: "~/.claude".into() }));
        accounts.remove_slot(&slot.id, &none).unwrap();
        assert!(!PathBuf::from(slot.config_dir.unwrap()).exists());
        assert_eq!(accounts.default_slot_id(), None);
        assert_eq!(accounts.thread_override(Some("t-1")), None);
        assert_eq!(accounts.list_slots().len(), 1);
    }

    #[test]
    fn a_bare_slot_folder_is_adopted_and_a_damaged_registry_set_aside() {
        let root = scratch("adopt");
        let accounts = Accounts::with_ambient(harness("codex").unwrap(), &root, &root.join("h"));
        fs::create_dir_all(accounts.slots_root().join("acct-0000abcd")).unwrap();
        fs::create_dir_all(accounts.slots_root().join("not-a-slot")).unwrap();
        let ids: Vec<String> = accounts.persisted_slots().into_iter().map(|s| s.id).collect();
        assert_eq!(ids, ["acct-0000abcd"]);
        assert!(accounts.was_adopted("acct-0000abcd"));
        fs::write(accounts.registry_file(), "{\"codex\": {}} trailing").unwrap();
        assert_eq!(accounts.persisted_slots().len(), 1, "trailing junk is tolerated");
        fs::write(accounts.registry_file(), "not json").unwrap();
        accounts.set_nickname("acct-0000abcd", Some("Second"));
        assert_eq!(accounts.slot_by_id(Some("acct-0000abcd")).unwrap().nickname.as_deref(), Some("Second"));
        let aside = fs::read_dir(accounts.accounts_dir()).unwrap().flatten().any(|e| e.file_name().to_string_lossy().contains(".damaged-"));
        assert!(aside);
    }

    #[test]
    fn the_system_account_keeps_its_own_name() {
        let root = scratch("ambient-name");
        let accounts = Accounts::with_ambient(harness("antigravity").unwrap(), &root, &root.join("h"));
        accounts.set_nickname(AMBIENT, Some("  Work "));
        assert_eq!(accounts.list_slots()[0].nickname.as_deref(), Some("Work"));
        assert_eq!(accounts.slot_by_id(Some(AMBIENT)).unwrap().nickname.as_deref(), Some("Work"));
        assert_eq!(accounts.resolve_slot(None, None).nickname.as_deref(), Some("Work"));
        assert!(accounts.persisted_slots().is_empty(), "naming it adds no slot");
        accounts.set_nickname(AMBIENT, Some(" "));
        assert_eq!(accounts.list_slots()[0].nickname, None);
    }

    #[test]
    fn the_legacy_registry_is_migrated_once() {
        let root = scratch("legacy");
        fs::write(
            root.join("settings.json"),
            r#"{"harnessAccounts": {"claude": {"slots": [{"id": "acct-12345678", "nickname": "Old"}], "default": "acct-12345678"}}}"#,
        )
        .unwrap();
        let accounts = Accounts::with_ambient(harness("claude").unwrap(), &root, &root.join("h"));
        assert_eq!(accounts.default_slot_id().as_deref(), Some("acct-12345678"));
        assert!(accounts.registry_file().is_file());
        fs::remove_file(accounts.registry_file()).unwrap();
        assert_eq!(accounts.default_slot_id(), None, "a later missing registry reads as empty");
    }

    #[test]
    fn a_merge_moves_history_and_keeps_both_copies_of_a_clash() {
        let root = scratch("merge");
        let ambient = root.join("h/.claude");
        fs::create_dir_all(ambient.join("projects/p")).unwrap();
        fs::write(ambient.join("projects/p/a.jsonl"), "keeper").unwrap();
        fs::write(ambient.join("history.jsonl"), "1\n").unwrap();
        let accounts = Accounts::with_ambient(harness("claude").unwrap(), &root, &ambient);
        let slot = accounts.add_slot(None, None).unwrap();
        let home = PathBuf::from(slot.config_dir.clone().unwrap());
        fs::create_dir_all(home.join("projects/p")).unwrap();
        fs::write(home.join("projects/p/a.jsonl"), "loser").unwrap();
        fs::write(home.join("projects/p/b.jsonl"), "only").unwrap();
        fs::write(home.join("history.jsonl"), "2\n").unwrap();
        accounts.set_default_slot_id(Some(&slot.id)).unwrap();
        let Merge::Merged(report) = accounts.merge_slot_into(&slot.id, AMBIENT, &none) else {
            panic!("not merged");
        };
        assert_eq!(report.kept_both, ["projects/p/a.jsonl"]);
        assert_eq!(fs::read_to_string(ambient.join(format!("projects/p/a.from-{}.jsonl", slot.id))).unwrap(), "loser");
        assert_eq!(fs::read_to_string(ambient.join("projects/p/b.jsonl")).unwrap(), "only");
        assert_eq!(fs::read_to_string(ambient.join("history.jsonl")).unwrap(), "1\n2\n");
        assert!(!home.exists());
        assert_eq!(accounts.default_slot_id(), None, "the system account is no default");
    }

    #[test]
    fn a_conversation_is_carried_to_the_home_that_lacks_it() {
        let root = scratch("carry");
        let (old, new) = (root.join("old"), root.join("new"));
        fs::create_dir_all(old.join("projects/-r/sess-0001")).unwrap();
        fs::write(old.join("projects/-r/sess-0001.jsonl"), "x").unwrap();
        fs::write(old.join("projects/-r/sess-0001/sub.jsonl"), "y").unwrap();
        assert_eq!(carry_claude_conversation("sess-0001", &new, std::slice::from_ref(&old)), Some(old.clone()));
        assert_eq!(fs::read_to_string(new.join("projects/-r/sess-0001.jsonl")).unwrap(), "x");
        assert!(new.join("projects/-r/sess-0001/sub.jsonl").is_file());
        assert_eq!(carry_claude_conversation("../../etc", &new, &[old]), None);
    }

    #[test]
    fn a_conversation_is_resumable_only_where_its_file_is() {
        let root = scratch("has");
        fs::create_dir_all(root.join("projects/-scratch")).unwrap();
        fs::write(root.join("projects/-scratch/sess-0002.jsonl"), "x").unwrap();
        assert!(has_claude_conversation("sess-0002", &root));
        assert!(!has_claude_conversation("sess-gone-03", &root), "a conversation no project holds");
        assert!(!has_claude_conversation("sess-0002", &root.join("other")), "another home");
        assert!(!has_claude_conversation("../projects", &root));
    }
}
