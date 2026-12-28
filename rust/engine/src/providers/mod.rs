//! The harnesses the engine knows, one file each. A provider is data: its
//! id, its CLI, how its chat takes a turn, and the models and reasoning
//! levels its picker offers.
//!
//! Adding one is a new file beside these with a `Provider` const, and its
//! line in [ALL]. The operator adds more by their command ([added]), so what
//! lists, validates or describes providers asks [every], [known] and [get].

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::protocol::dart_json_indented;
use crate::wire::{ERROR_BAD_REQUEST, ERROR_THREADS_UNREADABLE};

pub mod added;
pub mod antigravity;
mod claude;
mod codex;
mod grok;
pub mod muse;
mod slate;

pub(crate) use slate::forget as forget_slate_models;

/// The built-in providers, in the order a picker lists them.
pub const ALL: [&Provider; 6] = [&claude::CLAUDE, &codex::CODEX, &grok::GROK, &antigravity::ANTIGRAVITY, &muse::MUSE, &slate::SLATE];

/// [ALL]'s ids, in the same order.
pub const IDS: [&str; ALL.len()] = {
    let mut ids = [""; ALL.len()];
    let mut i = 0;
    while i < ALL.len() {
        ids[i] = ALL[i].id;
        i += 1;
    }
    ids
};

/// The reasoning level a harness starts on when it offers it.
const DEFAULT_EFFORT: &str = "medium";

/// How a provider's headless chat takes the operator's turn.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Turns {
    /// One long-lived process: a turn is a line on its stdin.
    Stdin,
    /// A process per turn, started by whoever owns the chat.
    PerTurn,
}

/// What Send now does while a provider's chat is on a turn (steer1): the
/// wire Provider's `steer`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Steer {
    /// The message goes into the reply in flight, which stays one turn:
    /// Claude Code on stdin, Antigravity as a second `session/prompt`.
    Join,
    /// The harness's own steer: Codex's `turn/steer`.
    Native,
    /// The reply is stopped and the message goes as the next turn. No
    /// provider takes it yet.
    Interrupt,
    /// It waits in the queue for the turn to end; [reason] says why.
    None { reason: &'static str },
}

impl Steer {
    /// As the wire's `steer`.
    pub fn wire(self) -> &'static str {
        match self {
            Steer::Join => "join",
            Steer::Native => "native",
            Steer::Interrupt => "interrupt",
            Steer::None { .. } => "none",
        }
    }
}

/// One model in a provider's picker.
pub struct Model {
    /// What the CLI's model flag takes.
    pub id: &'static str,
    pub name: &'static str,
    pub description: Option<&'static str>,
    /// In the main list; false puts it under "More models".
    pub primary: bool,
}

impl Model {
    pub const fn main(id: &'static str, name: &'static str, description: &'static str) -> Self {
        Self { id, name, description: Some(description), primary: true }
    }

    pub const fn more(id: &'static str, name: &'static str, description: &'static str) -> Self {
        Self { id, name, description: Some(description), primary: false }
    }

    pub const fn plain(id: &'static str, name: &'static str, primary: bool) -> Self {
        Self { id, name, description: None, primary }
    }
}

pub struct Provider {
    /// What a thread record and a transcript's name carry.
    pub id: &'static str,
    pub name: &'static str,
    /// The CLI's executable, without an extension.
    pub binary: &'static str,
    pub turns: Turns,
    /// What Send now does mid-turn.
    pub steer: Steer,
    /// In picker order. Read through [Provider::models]: Slate's are not known here.
    models: &'static [Model],
    /// Reasoning levels, lowest first; empty when the harness has none.
    pub efforts: &'static [&'static str],
    /// The model it starts on unasked. The list's first is the flagship,
    /// which is too costly to land on without a pick.
    pub everyday: Option<&'static str>,
    /// Model lines only an explicit pick runs on, by a part of their id.
    pub flagships: &'static [&'static str],
    /// The one extra it offers beside model and reasoning (`ultracode`,
    /// `fast`), off unless picked.
    pub boost: Option<&'static str>,
}

impl Provider {
    /// Its models, in picker order.
    pub fn models(&self) -> &'static [Model] {
        if self.id == slate::SLATE.id {
            slate::models()
        } else {
            self.models
        }
    }

    /// The everyday model when listed, else the
    /// first that is not a flagship, else the first.
    pub fn default_model(&self) -> Option<&'static str> {
        let models = self.models();
        let listed = |id: &&str| models.iter().any(|m| m.id == *id);
        if let Some(everyday) = self.everyday.filter(listed) {
            return Some(everyday);
        }
        let flagship = |id: &str| {
            let lower = id.to_lowercase();
            self.flagships.iter().any(|f| lower.contains(f))
        };
        models.iter().find(|m| !flagship(m.id)).or(models.first()).map(|m| m.id)
    }

    /// The one an added agent starts on, else medium when offered, else the lowest.
    pub fn default_effort(&self) -> Option<&'static str> {
        let own = added::agent(self.id).and_then(|a| a.offers.effort.as_deref()).and_then(|own| self.efforts.iter().find(|e| **e == own));
        own.or_else(|| self.efforts.iter().find(|e| **e == DEFAULT_EFFORT)).or(self.efforts.first()).copied()
    }

    /// Whether its CLI is on this machine: on PATH, or where its installer puts it.
    pub fn installed(&self) -> bool {
        self.resolve().is_some()
    }

    /// Where its CLI is on this machine.
    pub fn resolve(&self) -> Option<PathBuf> {
        find_cli(self.binary)
    }

    /// As the wire's `Provider`.
    pub fn describe(&self) -> Value {
        let exe = self.resolve();
        let versioned = exe.as_deref().filter(|_| self.id == claude::CLAUDE.id).map(claude::versioned_names).unwrap_or_default();
        let models: Vec<Value> = self
            .models()
            .iter()
            .map(|m| {
                let mut model = Map::new();
                model.insert("id".into(), m.id.into());
                let name = versioned.iter().find(|(id, _)| *id == m.id).map_or(m.name, |(_, name)| name);
                model.insert("name".into(), name.into());
                if let Some(d) = m.description {
                    model.insert("description".into(), d.into());
                }
                model.insert("primary".into(), m.primary.into());
                Value::Object(model)
            })
            .collect();
        let mut out = Map::new();
        out.insert("id".into(), self.id.into());
        out.insert("name".into(), self.name.into());
        out.insert("installed".into(), exe.is_some().into());
        let sign_in = exe.and_then(|exe| crate::harness_auth::harness(self.id)?.sign_in_line(&exe));
        if let Some(line) = sign_in {
            out.insert("signIn".into(), line.into());
        }
        out.insert("takesTurns".into(), (self.turns == Turns::Stdin).into());
        out.insert("steer".into(), self.steer.wire().into());
        if let Steer::None { reason } = self.steer {
            out.insert("steerReason".into(), reason.into());
        }
        out.insert("models".into(), models.into());
        out.insert("efforts".into(), json!(self.efforts));
        if let Some(model) = self.default_model() {
            out.insert("defaultModel".into(), model.into());
        }
        if let Some(effort) = self.default_effort() {
            out.insert("defaultEffort".into(), effort.into());
        }
        if let Some(boost) = self.boost {
            out.insert("boost".into(), boost.into());
        }
        Value::Object(out)
    }
}

pub fn get(id: &str) -> Option<&'static Provider> {
    ALL.iter().find(|p| p.id == id).copied().or_else(|| added::get(id))
}

/// Every provider here: the built-in ones, then those the operator added.
pub fn every() -> impl Iterator<Item = &'static Provider> {
    ALL.into_iter().chain(added::all())
}

/// Whether [id] names a chat's provider: one here, or an added agent since
/// removed, whose chats still read.
pub fn known(id: &str) -> bool {
    IDS.contains(&id) || added::shaped(id)
}

/// Whether [id]'s turns are driven over ACP (`antigravity_chat`).
pub fn acp(id: &str) -> bool {
    id == "antigravity" || id == muse::MUSE.id || added::shaped(id)
}

/// What Send now does on [id]'s chat mid-turn; an unknown one queues.
pub fn steer(id: &str) -> Steer {
    get(id).map_or(Steer::None { reason: "" }, |p| p.steer)
}

/// The providers whose chat is a process per turn. Codex takes its turns
/// per turn too, but in one long-lived app-server.
const PROCESS_PER_TURN: [&str; 3] = ["grok", "antigravity", "muse"];

/// Whether [id]'s chat is a process per turn (Grok, Antigravity, Muse Code, an added
/// ACP agent): nothing
/// runs between turns, and a turn ends with its process.
pub fn per_turn(id: &str) -> bool {
    PROCESS_PER_TURN.contains(&id) || added::shaped(id)
}

/// The `providers` reply.
pub fn describe_all() -> Value {
    let providers: Vec<Value> = every().map(|p| p.describe()).collect();
    json!({"type": "providers", "providers": providers})
}

/// Where the CLI [binary] is on this machine: beside the engine, where the app
/// ships its own (`slate`, `slate-agent`), else the first of [search_dirs] that has it.
/// One named by its whole path is that file.
pub(crate) fn find_cli(binary: &str) -> Option<PathBuf> {
    if Path::new(binary).is_absolute() {
        return Some(PathBuf::from(binary)).filter(|path| path.is_file());
    }
    let names: Vec<String> =
        if cfg!(windows) { ["exe", "cmd", "bat"].iter().map(|ext| format!("{binary}.{ext}")).collect() } else { vec![binary.to_string()] };
    let beside = std::env::current_exe().ok().and_then(|exe| exe.parent().map(PathBuf::from));
    beside
        .into_iter()
        .chain(search_dirs())
        .flat_map(|dir| names.iter().map(move |name| dir.join(name)).collect::<Vec<_>>())
        .find(|path| path.is_file())
}

/// PATH, then the folders the CLIs' own installers use, which a process
/// started from the Dock or a service does not have on its PATH.
pub(crate) fn search_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|path| std::env::split_paths(&path).collect()).unwrap_or_default();
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(home) = home.map(PathBuf::from) {
        for sub in [".local/bin", ".claude/local", ".bun/bin", ".npm-global/bin", ".grok/bin"] {
            dirs.push(home.join(sub));
        }
    }
    // Muse Code's Windows installer adds this to the user's PATH, which a
    // process started before the install does not have.
    if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|_| cfg!(windows)) {
        dirs.push(PathBuf::from(local).join("Programs").join("muse"));
    }
    if cfg!(unix) {
        dirs.push("/opt/homebrew/bin".into());
        dirs.push("/usr/local/bin".into());
    }
    dirs
}

type TuningError = (&'static str, String);

fn tuning_file(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join("pane-tuning.json")
}

fn read_tuning(workspace_dir: &Path) -> Map<String, Value> {
    fs::read_to_string(tuning_file(workspace_dir))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// The `tuning` reply: what [pane] runs on under [provider]. A pick stored
/// under another provider does not count, since their vocabularies differ;
/// what is not stored is the provider's default.
pub fn tuning(workspace_dir: &Path, pane: &str, provider: &Provider) -> Value {
    let all = read_tuning(workspace_dir);
    let stored = all.get(pane).and_then(Value::as_object).filter(|t| t.get("provider").and_then(Value::as_str) == Some(provider.id));
    let pick = |key: &str| stored.and_then(|t| t.get(key)).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let mut out = Map::new();
    out.insert("type".into(), "tuning".into());
    out.insert("provider".into(), provider.id.into());
    if let Some(model) = pick("model").or(provider.default_model().map(String::from)) {
        out.insert("model".into(), model.into());
    }
    if let Some(effort) = pick("effort").or(provider.default_effort().map(String::from)) {
        out.insert("effort".into(), effort.into());
    }
    // On only as the extra this provider offers.
    if let Some(boost) = provider.boost.filter(|b| pick("boost").as_deref() == Some(b)) {
        out.insert("boost".into(), boost.into());
    }
    out.insert("picked".into(), stored.is_some().into());
    Value::Object(out)
}

/// The model and reasoning level a turn runs on, as a pick names them.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Pick {
    pub model: Option<String>,
    pub effort: Option<String>,
}

impl Pick {
    /// What [self] changes of [was]: the model and the level that differ.
    pub fn changed_from(&self, was: &Pick) -> Pick {
        let moved = |now: &Option<String>, was: &Option<String>| now.clone().filter(|_| now != was);
        Pick { model: moved(&self.model, &was.model), effort: moved(&self.effort, &was.effort) }
    }

    pub fn is_empty(&self) -> bool {
        self.model.is_none() && self.effort.is_none()
    }
}

/// What [pane]'s next turn runs on under [provider]: [tuning]'s model and level.
pub fn pick(workspace_dir: &Path, pane: &str, provider: &Provider) -> Pick {
    let tuning = tuning(workspace_dir, pane, provider);
    let named = |key: &str| tuning.get(key).and_then(Value::as_str).map(String::from);
    Pick { model: named("model"), effort: named("effort") }
}

/// Stores [pane]'s pick, keeping what the
/// request leaves out. The app holds this file in memory while it has the
/// workspace open, so a write then would be lost and is refused.
pub fn set_tuning(
    workspace_dir: &Path,
    pane: &str,
    provider: &Provider,
    model: Option<&str>,
    effort: Option<&str>,
    boost: Option<bool>,
) -> Result<Value, TuningError> {
    if let Some(effort) = effort.filter(|e| !provider.efforts.contains(e)) {
        let why = format!("{} has no reasoning level {effort}", provider.name);
        return Err((ERROR_BAD_REQUEST, why));
    }
    let mut all = read_tuning(workspace_dir);
    let mut entry = all
        .get(pane)
        .and_then(Value::as_object)
        .filter(|t| t.get("provider").and_then(Value::as_str) == Some(provider.id))
        .cloned()
        .unwrap_or_default();
    // Key order: provider, model, effort, boost.
    let boost = match boost {
        Some(true) => provider.boost.map(Value::from),
        Some(false) => None,
        None => entry.get("boost").cloned(),
    };
    let keep = |entry: &Map<String, Value>, key: &str, new: Option<&str>| {
        new.map(|s| Value::from(s.trim())).or_else(|| entry.get(key).cloned()).filter(|v| v.as_str().is_some_and(|s| !s.is_empty()))
    };
    let (model, effort) = (keep(&entry, "model", model), keep(&entry, "effort", effort));
    entry.clear();
    entry.insert("provider".into(), provider.id.into());
    for (key, value) in [("model", model), ("effort", effort), ("boost", boost)] {
        if let Some(value) = value {
            entry.insert(key.into(), value);
        }
    }
    all.insert(pane.into(), Value::Object(entry));
    let file = tuning_file(workspace_dir);
    let failed = |e: std::io::Error| (ERROR_THREADS_UNREADABLE, format!("{}: {e}", file.display()));
    let tmp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    fs::write(&tmp, dart_json_indented(&Value::Object(all))).map_err(failed)?;
    fs::rename(&tmp, &file).map_err(failed)?;
    Ok(tuning(workspace_dir, pane, provider))
}

/// [pane]'s stored pick, as it is, from [from]'s file into [to]'s: a thread
/// moved to another workspace runs on what it ran on.
pub fn carry_tuning(from: &Path, to: &Path, pane: &str) {
    let Some(entry) = read_tuning(from).get(pane).cloned() else { return };
    let mut all = read_tuning(to);
    all.insert(pane.into(), entry);
    let file = tuning_file(to);
    let tmp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    if fs::write(&tmp, dart_json_indented(&Value::Object(all))).is_ok() {
        let _ = fs::rename(&tmp, &file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_skip_the_flagship() {
        assert_eq!(get("claude").unwrap().default_model(), Some("opus"));
        assert_eq!(get("codex").unwrap().default_model(), Some("gpt-6.2-sol"));
        assert_eq!(get("grok").unwrap().default_model(), Some("grok-4.7"));
        assert_eq!(get("antigravity").unwrap().default_model(), Some("gemini-4-hydrogen"));
        assert_eq!(get("claude").unwrap().default_effort(), Some("medium"));
        assert_eq!(get("antigravity").unwrap().default_effort(), Some("medium"));
        assert_eq!(IDS, ["claude", "codex", "grok", "antigravity", "muse", "slate"]);
        assert_eq!(get("muse").unwrap().default_model(), Some("muse-wonder-1.0"));
        assert!(acp("muse") && per_turn("muse"));
    }

    #[test]
    fn grok_and_antigravity_take_a_process_per_turn() {
        assert!(per_turn("grok") && per_turn("antigravity"));
        assert!(!per_turn("claude") && !per_turn("codex") && !per_turn("nobody"));
        assert_eq!(get("antigravity").unwrap().binary, "agy");
        assert_eq!(get("antigravity").unwrap().name, "Google Antigravity");
    }

    #[test]
    fn each_provider_says_how_it_steers() {
        let wire = |id: &str| {
            let d = get(id).unwrap().describe();
            (d["steer"].as_str().unwrap().to_string(), d.get("steerReason").and_then(Value::as_str).map(String::from))
        };
        assert_eq!(wire("claude"), ("join".into(), None));
        assert_eq!(wire("codex"), ("native".into(), None));
        assert_eq!(wire("antigravity"), ("join".into(), None));
        let grok = Some("Grok can not take a message mid-reply yet, so it waits for the reply to end.".to_string());
        assert_eq!(wire("grok"), ("none".into(), grok));
        assert_eq!(Steer::Interrupt.wire(), "interrupt");
        assert!(matches!(steer("nobody"), Steer::None { .. }));
    }

    #[test]
    fn a_pick_is_kept_under_its_provider_only() {
        let dir = std::env::temp_dir().join(format!("cs-tuning-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (claude, codex) = (get("claude").unwrap(), get("codex").unwrap());
        let set = set_tuning(&dir, "t-1", claude, Some("sonnet"), None, Some(true)).unwrap();
        assert_eq!(set["model"], "sonnet");
        assert_eq!(set["effort"], "medium");
        assert_eq!(set["boost"], "ultracode");
        let off = set_tuning(&dir, "t-1", claude, None, Some("high"), Some(false)).unwrap();
        assert!(off.get("boost").is_none());
        let text = fs::read_to_string(tuning_file(&dir)).unwrap();
        assert_eq!(text, "{\n  \"t-1\": {\n    \"provider\": \"claude\",\n    \"model\": \"sonnet\",\n    \"effort\": \"high\"\n  }\n}");
        let other = tuning(&dir, "t-1", codex);
        assert_eq!(other["model"], "gpt-6.2-sol");
        assert_eq!(other["picked"], false);
        assert!(set_tuning(&dir, "t-1", claude, None, Some("ultra"), None).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
