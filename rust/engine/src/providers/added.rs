//! ACP agents the operator added by their command (acpa1): any CLI that
//! speaks the Agent Client Protocol, run as Antigravity is, a process per
//! turn. Each is a [Provider] like the built-in ones, with an id of its own,
//! `acp-<slug>`, which goes into thread records and file names.
//!
//! They live in `<data root>/acp-agents.json`, readable by its owner only: an
//! agent's variables may hold a key. What an agent offers (its models, its
//! reasoning levels) is what it answered when it was added
//! (`antigravity_chat::look`), since nothing else can say.

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};

use serde_json::{json, Map, Value};

use super::{Model, Provider, Steer, Turns};
use crate::sync::Locked;

const FILE: &str = "acp-agents.json";
const PREFIX: &str = "acp-";
/// The longest slug, so a transcript's file name stays short.
const SLUG_MOST: usize = 32;
const AGENTS_MOST: usize = 20;
/// How many models are in the picker's main list.
const MAIN: usize = 12;

/// The one model of an agent that offers no choice: a picker needs a row to
/// pick the agent by. Never sent to the agent.
pub const ITS_OWN: &str = "default";

/// A value an agent offers, as its id and what to call it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Choice {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
}

/// What an agent offers to pick: its models and reasoning levels, the one it
/// starts on, and the session option each is set by.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Offers {
    pub models: Vec<Choice>,
    pub model: Option<String>,
    /// None with [models]: the agent takes `session/set_model` instead.
    pub model_option: Option<String>,
    pub efforts: Vec<String>,
    pub effort: Option<String>,
    pub effort_option: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Agent {
    pub id: String,
    pub name: String,
    /// The command line as the operator typed it.
    pub command: String,
    pub env: Map<String, Value>,
    pub offers: Offers,
}

impl Agent {
    pub fn variables(&self) -> Vec<(String, String)> {
        self.env.iter().filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string()))).collect()
    }

    /// As [FILE] keeps it.
    fn stored(&self) -> Value {
        let o = &self.offers;
        let models: Vec<Value> = o.models.iter().map(|m| json!({"id": m.id, "name": m.name, "description": m.description})).collect();
        json!({
            "id": self.id,
            "name": self.name,
            "command": self.command,
            "env": self.env,
            "models": models,
            "model": o.model,
            "modelOption": o.model_option,
            "efforts": o.efforts,
            "effort": o.effort,
            "effortOption": o.effort_option,
        })
    }

    /// One [stored] agent back; None for one that names nothing to run.
    fn from_stored(v: &Value) -> Option<Agent> {
        let text = |v: &Value, key: &str| v.get(key).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(String::from);
        let list = |key: &str| v.get(key).and_then(Value::as_array).cloned().unwrap_or_default();
        let offers = Offers {
            models: list("models")
                .iter()
                .filter_map(|m| Some(Choice { id: text(m, "id")?, name: text(m, "name")?, description: text(m, "description") }))
                .collect(),
            model: text(v, "model"),
            model_option: text(v, "modelOption"),
            efforts: list("efforts").iter().filter_map(|e| e.as_str().map(String::from)).collect(),
            effort: text(v, "effort"),
            effort_option: text(v, "effortOption"),
        };
        let id = text(v, "id").filter(|id| shaped(id))?;
        let env = v.get("env").and_then(Value::as_object).cloned().unwrap_or_default();
        Some(Agent { id, name: text(v, "name")?, command: text(v, "command")?, env, offers })
    }

    /// As the wire's `AcpAgent`: its variables by name only.
    fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "command": self.command,
            "variables": self.env.keys().collect::<Vec<_>>(),
            "installed": get(&self.id).is_some_and(|p| p.installed()),
            "models": self.offers.models.len(),
        })
    }
}

struct Listed {
    provider: Provider,
    agent: Agent,
}

static ROOT: RwLock<Option<PathBuf>> = RwLock::new(None);
static LISTED: RwLock<&'static [Listed]> = RwLock::new(&[]);
/// One change to the file at a time.
static CHANGING: Mutex<()> = Mutex::new(());

/// Where the engine keeps its data; reads the agents added there.
pub fn set_data_root(root: &Path) {
    *ROOT.write().unwrap_or_else(|e| e.into_inner()) = Some(root.to_path_buf());
    list(read(root));
}

/// Whether [id] is one of these by its shape, added here or since removed: a
/// removed agent's threads still read. Only a slug, since it names files.
pub fn shaped(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|slug| {
        !slug.is_empty() && slug.len() <= SLUG_MOST + 4 && slug.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    })
}

fn listed() -> &'static [Listed] {
    *LISTED.read().unwrap_or_else(|e| e.into_inner())
}

pub fn all() -> impl Iterator<Item = &'static Provider> {
    listed().iter().map(|l| &l.provider)
}

pub fn get(id: &str) -> Option<&'static Provider> {
    all().find(|p| p.id == id)
}

pub fn agent(id: &str) -> Option<&'static Agent> {
    listed().iter().map(|l| &l.agent).find(|a| a.id == id)
}

/// Shows [agents] to every picker. A provider is `'static`, so each list is
/// kept for good; it changes only when the operator edits one.
fn list(agents: Vec<Agent>) {
    let made: Vec<Listed> = agents
        .into_iter()
        .filter_map(|agent| {
            let binary = split(&agent.command).ok()?.into_iter().next()?;
            Some(Listed { provider: provider(&agent, &binary), agent })
        })
        .collect();
    *LISTED.write().unwrap_or_else(|e| e.into_inner()) = Vec::leak(made);
}

fn provider(agent: &Agent, binary: &str) -> Provider {
    let kept = |s: &str| -> &'static str { s.to_string().leak() };
    let offers = &agent.offers;
    let mut models: Vec<Model> = offers
        .models
        .iter()
        .enumerate()
        .map(|(i, m)| Model { id: kept(&m.id), name: kept(&m.name), description: m.description.as_deref().map(kept), primary: i < MAIN })
        .collect();
    if models.is_empty() {
        models.push(Model::plain(ITS_OWN, "The agent's own", true));
    }
    let efforts: Vec<&'static str> = offers.efforts.iter().map(|e| kept(e)).collect();
    Provider {
        id: kept(&agent.id),
        name: kept(&agent.name),
        binary: kept(binary),
        turns: Turns::PerTurn,
        steer: Steer::None { reason: "An agent you added can not take a message mid-reply, so it waits for the reply to end." },
        models: models.leak(),
        efforts: efforts.leak(),
        everyday: offers.model.as_deref().map(kept),
        flagships: &[],
        boost: None,
    }
}

fn read(root: &Path) -> Vec<Agent> {
    let agents = fs::read_to_string(root.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|v| v.get("agents")?.as_array().cloned());
    agents.unwrap_or_default().iter().filter_map(Agent::from_stored).collect()
}

fn write(root: &Path, agents: &[Agent]) -> Result<(), String> {
    let file = root.join(FILE);
    let temp = file.with_extension(format!("json.tmp-{}", std::process::id()));
    let text = crate::protocol::dart_json_indented(&json!({"version": 1, "agents": agents.iter().map(Agent::stored).collect::<Vec<_>>()}));
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut out = options.open(&temp).map_err(|e| e.to_string())?;
    out.write_all(text.as_bytes()).and_then(|()| out.sync_all()).map_err(|e| e.to_string())?;
    drop(out);
    fs::rename(&temp, &file).map_err(|e| e.to_string())
}

fn root() -> Result<PathBuf, String> {
    ROOT.read().unwrap_or_else(|e| e.into_inner()).clone().ok_or_else(|| "The engine has no data folder.".to_string())
}

/// The `acpAgents` reply.
pub fn reply() -> Value {
    json!({"type": "acpAgents", "agents": listed().iter().map(|l| l.agent.to_json()).collect::<Vec<_>>()})
}

/// What the operator typed for an agent. A variable with no value keeps the
/// one stored.
pub struct Typed {
    pub id: Option<String>,
    pub name: String,
    pub command: String,
    pub env: Vec<(String, Option<String>)>,
}

/// Adds or changes an agent, once it has answered: [look] starts it and asks
/// what it offers, and one that does not answer is not kept. Blocks until then.
pub fn save(typed: Typed, look: impl FnOnce(&Agent, &Path) -> Result<Offers, String>) -> Result<Value, String> {
    let root = root()?;
    let name = typed.name.trim().to_string();
    if name.is_empty() {
        return Err("Give the agent a name.".into());
    }
    split(&typed.command)?.first().ok_or("Type the command that starts the agent.")?;
    let was = typed.id.as_deref().and_then(agent);
    if typed.id.is_some() && was.is_none() {
        return Err("That agent was removed.".into());
    }
    let mut env = Map::new();
    for (variable, value) in typed.env {
        let variable = variable.trim().to_string();
        if variable.is_empty() || variable.contains(['=', '\0']) {
            return Err(format!("\"{variable}\" is no name for a variable."));
        }
        let value = match value {
            Some(value) => value,
            None => was.and_then(|w| w.env.get(&variable)?.as_str().map(String::from)).ok_or(format!("Give {variable} a value."))?,
        };
        env.insert(variable, json!(value));
    }
    let mut made =
        Agent { id: was.map(|w| w.id.clone()).unwrap_or_default(), name, command: typed.command.trim().into(), env, offers: Offers::default() };
    made.offers = look(&made, &root)?;

    let _one = CHANGING.locked();
    let mut agents = read(&root);
    if made.id.is_empty() {
        if agents.len() >= AGENTS_MOST {
            return Err(format!("{AGENTS_MOST} agents are the most. Remove one first."));
        }
        made.id = unused_id(&made.name, &agents);
    }
    match agents.iter_mut().find(|a| a.id == made.id) {
        Some(at) => *at = made,
        None => agents.push(made),
    }
    write(&root, &agents)?;
    list(agents);
    Ok(reply())
}

/// Takes an agent off. Its threads keep their chats, and can be moved to another agent.
pub fn remove(id: &str) -> Result<Value, String> {
    let root = root()?;
    let _one = CHANGING.locked();
    let mut agents = read(&root);
    agents.retain(|a| a.id != id);
    write(&root, &agents)?;
    list(agents);
    Ok(reply())
}

fn unused_id(name: &str, agents: &[Agent]) -> String {
    let words: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { ' ' }).collect();
    let mut slug = words.split_whitespace().collect::<Vec<_>>().join("-");
    slug.truncate(SLUG_MOST);
    let slug = match slug.trim_matches('-') {
        "" => "agent",
        slug => slug,
    };
    let free = |id: &String| !agents.iter().any(|a| a.id == *id);
    std::iter::once(format!("{PREFIX}{slug}")).chain((2..).map(|n| format!("{PREFIX}{slug}-{n}"))).find(free).unwrap_or_default()
}

/// A command line as its words: spaces part them, quotes hold them together.
/// A backslash is itself, as a Windows path has it.
pub fn split(line: &str) -> Result<Vec<String>, String> {
    let mut words = Vec::new();
    let (mut word, mut open) = (None::<String>, None::<char>);
    for c in line.chars() {
        match (open, c) {
            (Some(quote), c) if c == quote => open = None,
            (None, '"' | '\'') => {
                open = Some(c);
                word.get_or_insert_default();
            }
            (None, c) if c.is_whitespace() => words.extend(word.take()),
            _ => word.get_or_insert_default().push(c),
        }
    }
    if open.is_some() {
        return Err("The command has a quote that is never closed.".into());
    }
    words.extend(word);
    if let Some(first) = words.first_mut() {
        if let (Some(rest), Some(home)) = (first.strip_prefix("~/"), crate::harness_auth::user_home()) {
            *first = home.join(rest).to_string_lossy().into_owned();
        }
    }
    Ok(words)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_line_is_split_by_spaces_and_held_by_quotes() {
        assert_eq!(split(r#"npx -y "@some/agent" --flag='a b' """#).unwrap(), ["npx", "-y", "@some/agent", "--flag=a b", ""]);
        assert_eq!(split(r"C:\tools\agent.exe acp").unwrap(), [r"C:\tools\agent.exe", "acp"]);
        assert!(split("agent 'oops").is_err());
        assert!(split("  ").unwrap().is_empty());
    }

    #[test]
    fn only_a_slug_names_an_added_agent() {
        assert!(shaped("acp-goose") && shaped("acp-goose-2"));
        assert!(!shaped("acp-") && !shaped("acp-../x") && !shaped("acp-a:b") && !shaped("goose") && !shaped("acp-A"));
    }

    /// The one test of the shared list, so none races it.
    #[test]
    fn an_agent_is_kept_once_it_answers_and_its_variables_stay_on_this_computer() {
        let root = std::env::temp_dir().join(format!("cs-acp-agents-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        set_data_root(&root);
        let typed = |id: Option<&str>, value: Option<&str>| Typed {
            id: id.map(String::from),
            name: "My Agent!".into(),
            command: "my-agent acp".into(),
            env: vec![("KEY".into(), value.map(String::from))],
        };
        let offers = || Offers { models: vec![Choice { id: "m1".into(), name: "M1".into(), description: None }], ..Offers::default() };
        assert_eq!(save(typed(None, Some("s3cret")), |_, _| Err("no answer".into())), Err("no answer".into()));
        assert!(all().next().is_none(), "one that does not answer is not kept");

        let reply = save(typed(None, Some("s3cret")), |_, _| Ok(offers())).unwrap();
        assert_eq!((&reply["agents"][0]["id"], &reply["agents"][0]["variables"]), (&json!("acp-my-agent"), &json!(["KEY"])));
        assert!(!reply.to_string().contains("s3cret"), "a value is never sent to a window");
        assert_eq!(get("acp-my-agent").unwrap().models()[0].id, "m1");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(root.join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
        }

        save(typed(Some("acp-my-agent"), None), |a, _| Ok(assert_eq!(a.env["KEY"], "s3cret")).map(|()| Offers::default())).unwrap();
        assert_eq!(get("acp-my-agent").unwrap().models()[0].id, ITS_OWN);
        save(typed(None, Some("x")), |_, _| Ok(offers())).unwrap();
        assert!(get("acp-my-agent-2").is_some());

        set_data_root(&root);
        assert_eq!(all().count(), 2, "they are read back");
        remove("acp-my-agent").unwrap();
        remove("acp-my-agent-2").unwrap();
        assert!(get("acp-my-agent").is_none() && shaped("acp-my-agent"));
        let _ = fs::remove_dir_all(&root);
    }
}
