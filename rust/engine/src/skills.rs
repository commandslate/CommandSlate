//! Agent skills (`<root>/<name>/SKILL.md`) across a thread's repos and the
//! operator's own folders, for every provider.
//!
//! Each CLI finds only some of them itself: Claude Code the `.claude/skills`
//! of its folders and its config home, Codex the `.agents/skills` of its one
//! working folder and its homes, Grok and Antigravity none (each runs in a
//! home of its own). The engine scans them all, so a skill from any repo, or
//! any CLI's global folder, works on any chat:
//!
//! - `$name` in a message is rewritten per provider at send time ([dispatch]):
//!   left for the CLI when it loads that skill itself (Claude's leading one
//!   as `/name`), else a pointer to its SKILL.md rides the agent's copy.
//! - the briefing lists the skills the CLI will not load ([briefing_block]),
//!   so the agent can reach for them unasked.
//!
//! A name two places define differently is shown as `origin:name`, its
//! origin the repo's folder name or `user`; neither is native then, since
//! which one a CLI would pick is its own business.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Value};

/// A skill's folders inside a repo, and the CLI each one is named for.
const REPO_ROOTS: [(&str, &str); 5] =
    [(".claude/skills", "claude"), (".agents/skills", "agents"), (".codex/skills", "codex"), (".gemini/skills", "gemini"), (".grok/skills", "grok")];

/// How deep under a root a SKILL.md is looked for (`<root>/<group>/<name>`).
const MAX_DEPTH: usize = 3;
/// Directories read per root: a skills folder never needs more.
const MAX_ENTRIES: usize = 4000;
/// Skills kept per thread.
const MAX_SKILLS: usize = 400;
/// What of a SKILL.md is read for its frontmatter.
const HEAD_BYTES: usize = 32 * 1024;
/// Skills the briefing names, and how much of each description it keeps.
const BRIEFED: usize = 40;
const BRIEF_DESCRIPTION: usize = 200;
/// The origin of a skill in the operator's own folders.
pub const USER: &str = "user";

/// Where a thread's chat looks for skills and which of those its CLI loads.
#[derive(Clone, Debug, Default)]
pub struct Places {
    /// The thread's checkouts, as its chat is given them, the first first.
    pub folders: Vec<PathBuf>,
    /// The thread's own directory.
    pub thread_dir: PathBuf,
    /// The home folder: `HOME`, else `USERPROFILE`.
    pub home: Option<PathBuf>,
    /// Claude Code's config homes: the chat's own first (its account slot's), then the ambient one.
    pub claude_homes: Vec<PathBuf>,
    /// Codex's homes, the same way.
    pub codex_homes: Vec<PathBuf>,
    /// Grok's operator home (`GROK_HOME`, else `~/.grok`).
    pub grok_home: Option<PathBuf>,
}

/// One skill as the composer, the briefing and a send see it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Skill {
    /// What `$` names it by: its own name, or `origin:name` when another differs.
    pub name: String,
    /// The name its SKILL.md gives, else its folder's.
    pub skill: String,
    pub description: String,
    /// Its SKILL.md.
    pub path: String,
    /// The repo's folder name, or [USER].
    pub origin: String,
    /// The CLI its folder is named for: claude, agents, codex, gemini or grok.
    pub source: String,
    /// The operator may start it (`user-invocable` is not false).
    pub user_invocable: bool,
    /// The agent may start it unasked (`disable-model-invocation` is not true).
    pub model_invocable: bool,
    /// The skills folders it was found in: one copy can be linked under several.
    roots: Vec<PathBuf>,
}

impl Skill {
    pub fn to_json(&self, native: bool) -> Value {
        json!({
            "name": self.name,
            "skill": self.skill,
            "description": self.description,
            "path": self.path,
            "origin": self.origin,
            "source": self.source,
            "userInvocable": self.user_invocable,
            "modelInvocable": self.model_invocable,
            "native": native,
        })
    }
}

fn env_dir(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// The home folder, as the CLIs read it.
pub fn home_dir() -> Option<PathBuf> {
    env_dir("HOME").or_else(|| env_dir("USERPROFILE"))
}

/// [variable]'s folder, then `~/<dot>`: an account switcher sets the
/// variable, and the operator's own skills stay in the dot folder.
fn ambient_homes(variable: &str, dot: &str) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = env_dir(variable).into_iter().chain(home_dir().map(|h| h.join(dot))).collect();
    out.dedup_by(|a, b| real(a) == real(b));
    out
}

/// Claude Code's ambient config homes: `CLAUDE_CONFIG_DIR`, then `~/.claude`.
pub fn ambient_claude_homes() -> Vec<PathBuf> {
    ambient_homes("CLAUDE_CONFIG_DIR", ".claude")
}

/// Codex's ambient homes: `CODEX_HOME`, then `~/.codex`.
pub fn ambient_codex_homes() -> Vec<PathBuf> {
    ambient_homes("CODEX_HOME", ".codex")
}

/// Grok's operator home: `GROK_HOME`, else `~/.grok`.
pub fn ambient_grok_home() -> Option<PathBuf> {
    env_dir("GROK_HOME").or_else(|| Some(home_dir()?.join(".grok")))
}

/// Spelled as the disk spells it, so the same folder reached two ways is one.
fn real(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn leaf(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Every skills folder of [places], each once, the repos' first in the thread's order.
fn roots(places: &Places) -> Vec<(PathBuf, String, &'static str)> {
    let mut out: Vec<(PathBuf, String, &'static str)> = Vec::new();
    for folder in places.folders.iter().chain(std::iter::once(&places.thread_dir)) {
        let origin = if folder == &places.thread_dir { USER.to_string() } else { leaf(folder) };
        for (sub, source) in REPO_ROOTS {
            out.push((folder.join(sub), origin.clone(), source));
        }
    }
    for home in &places.claude_homes {
        out.push((home.join("skills"), USER.into(), "claude"));
    }
    if let Some(home) = &places.home {
        out.push((home.join(".agents").join("skills"), USER.into(), "agents"));
    }
    for home in &places.codex_homes {
        out.push((home.join("skills"), USER.into(), "codex"));
    }
    if let Some(home) = &places.home {
        let gemini = home.join(".gemini");
        for sub in [gemini.join("skills"), gemini.join("config").join("skills"), gemini.join("antigravity-cli").join("skills")] {
            out.push((sub, USER.into(), "gemini"));
        }
    }
    if let Some(home) = &places.grok_home {
        out.push((home.join("skills"), USER.into(), "grok"));
    }
    let mut seen = HashSet::new();
    out.retain(|(root, _, _)| root.is_dir() && seen.insert(real(root)));
    out
}

/// The skills folders [provider]'s CLI reads itself on this thread.
fn native_roots(provider: &str, places: &Places) -> HashSet<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    match provider {
        "claude" => {
            // Its working folder is the thread's; every checkout is an added directory.
            for folder in places.folders.iter().chain(std::iter::once(&places.thread_dir)) {
                out.push(folder.join(".claude").join("skills"));
            }
            out.extend(places.claude_homes.first().map(|home| home.join("skills")));
        }
        "codex" => {
            // Only its working folder is a project to it: the first checkout, else the thread's.
            let cwd = places.folders.first().unwrap_or(&places.thread_dir);
            out.push(cwd.join(".agents").join("skills"));
            out.extend(places.codex_homes.first().map(|home| home.join("skills")));
            out.extend(places.home.as_ref().map(|home| home.join(".agents").join("skills")));
        }
        _ => {}
    }
    out.iter().map(|p| real(p)).collect()
}

/// The skills on a thread, scanned from [places]. A name is one skill per
/// origin: the first copy found speaks for it, and every folder holding a
/// copy is kept, since each CLI loads its own. A name two origins define
/// differently is qualified as `origin:name`.
pub fn scan(places: &Places) -> Vec<Skill> {
    let mut kept: Vec<(Skill, Vec<u8>)> = Vec::new();
    for (root, origin, source) in roots(places) {
        for file in skill_files(&root) {
            let Some(skill) = read_skill(&file, &root, &origin, source) else { continue };
            let words = fs::read(&file).unwrap_or_default();
            let same = |k: &Skill, w: &Vec<u8>| k.skill == skill.skill && (k.origin == skill.origin || *w == words);
            if let Some((k, _)) = kept.iter_mut().find(|(k, w)| same(k, w)) {
                k.roots.extend(skill.roots);
                continue;
            }
            if kept.len() < MAX_SKILLS {
                kept.push((skill, words));
            }
        }
    }
    let mut skills: Vec<Skill> = kept.into_iter().map(|(s, _)| s).collect();
    let clashing: HashSet<String> =
        skills.iter().filter(|s| skills.iter().filter(|o| o.skill == s.skill).count() > 1).map(|s| s.skill.clone()).collect();
    for s in &mut skills {
        if clashing.contains(&s.skill) {
            s.name = format!("{}:{}", s.origin, s.skill);
        }
    }
    skills
}

/// Whether [provider]'s CLI loads [skill] itself under the name `$` gives it.
pub fn native(skill: &Skill, provider: &str, places: &Places) -> bool {
    let own = native_roots(provider, places);
    skill.name == skill.skill && skill.roots.iter().any(|root| own.contains(root))
}

/// The SKILL.md files under [root], at most [MAX_DEPTH] down, never inside a
/// skill or a hidden folder (Codex's bundled `.system` is its own).
fn skill_files(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut entries = 0;
    let mut stack = vec![(root.to_path_buf(), 0usize)];
    while let Some((dir, depth)) = stack.pop() {
        let Ok(read) = fs::read_dir(&dir) else { continue };
        let mut children: Vec<PathBuf> = Vec::new();
        for entry in read.flatten() {
            entries += 1;
            if entries > MAX_ENTRIES {
                break;
            }
            let path = entry.path();
            if leaf(&path).starts_with('.') || !path.is_dir() {
                continue;
            }
            children.push(path);
        }
        children.sort();
        for child in children.into_iter().rev() {
            let file = child.join("SKILL.md");
            if file.is_file() {
                out.push(file);
            } else if depth + 1 < MAX_DEPTH {
                stack.push((child, depth + 1));
            }
        }
    }
    out.sort();
    out
}

fn read_skill(file: &Path, root: &Path, origin: &str, source: &str) -> Option<Skill> {
    let mut head = fs::read(file).ok()?;
    head.truncate(HEAD_BYTES);
    let text = String::from_utf8_lossy(&head).replace("\r\n", "\n");
    let fields = frontmatter(&text);
    let field = |key: &str| fields.iter().find(|(k, _)| k == key).map(|(_, v)| v.trim().to_string());
    let folder = leaf(file.parent()?);
    let skill = field("name").filter(|n| valid_name(n)).unwrap_or(folder);
    if !valid_name(&skill) {
        return None;
    }
    let yes = |key: &str| field(key).is_some_and(|v| matches!(v.to_lowercase().as_str(), "true" | "yes" | "on" | "1"));
    let no = |key: &str| field(key).is_some_and(|v| matches!(v.to_lowercase().as_str(), "false" | "no" | "off" | "0"));
    Some(Skill {
        name: skill.clone(),
        skill,
        description: field("description").unwrap_or_default(),
        path: file.to_string_lossy().into_owned(),
        origin: origin.to_string(),
        source: source.to_string(),
        user_invocable: !no("user-invocable"),
        model_invocable: !yes("disable-model-invocation"),
        roots: vec![real(root)],
    })
}

/// A name `$` can carry: a letter or digit, then those, `-`, `_` or `:`.
fn valid_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_alphanumeric()) && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
}

/// The top-level `key: value` pairs of a SKILL.md's frontmatter. A folded or
/// literal block, or a plain value carried onto indented lines, is joined
/// into one line: only names, descriptions and flags are read.
fn frontmatter(text: &str) -> Vec<(String, String)> {
    let mut lines = text.lines();
    if lines.next().map(str::trim_end) != Some("---") {
        return Vec::new();
    }
    let mut out: Vec<(String, String)> = Vec::new();
    for line in lines {
        if line.trim_end() == "---" {
            break;
        }
        let indented = line.starts_with(' ') || line.starts_with('\t');
        if indented || line.trim().is_empty() {
            if let Some((_, value)) = out.last_mut() {
                let more = line.trim();
                if !more.is_empty() && !more.starts_with('#') {
                    if !value.is_empty() {
                        value.push(' ');
                    }
                    value.push_str(more);
                }
            }
            continue;
        }
        let Some((key, value)) = line.split_once(':') else { continue };
        let value = value.trim();
        let value = if value.starts_with('|') || value.starts_with('>') { "" } else { value };
        out.push((key.trim().to_string(), unquote(value)));
    }
    out
}

fn unquote(value: &str) -> String {
    let inner = |q: char| value.strip_prefix(q).and_then(|v| v.strip_suffix(q));
    if let Some(v) = inner('"') {
        return v.replace("\\\"", "\"").replace("\\\\", "\\");
    }
    if let Some(v) = inner('\'') {
        return v.replace("''", "'");
    }
    value.to_string()
}

/// `$name` at the start or after a space or an opening bracket.
static MENTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(^|[\s(\[])\$([A-Za-z0-9][A-Za-z0-9:_-]*)").unwrap());

/// The skill a `$` names: its shown name exactly, else the first of that own name.
fn named<'a>(skills: &'a [Skill], token: &str) -> Option<&'a Skill> {
    let token = token.trim_end_matches([':', '-', '_']);
    skills.iter().find(|s| s.name == token).or_else(|| skills.iter().find(|s| s.skill == token)).filter(|s| s.user_invocable)
}

/// Whether [text] could name a skill at all, before anything is scanned.
pub fn mentions_any(text: &str) -> bool {
    MENTION.is_match(text)
}

/// The operator's words as [provider]'s CLI should get them: a `$name` it
/// loads itself left in its own form (Claude's, opening the message, as
/// `/name`), every other one named plainly with its SKILL.md listed after.
/// Words without a skill come back unchanged.
pub fn dispatch(text: &str, provider: &str, skills: &[Skill], places: &Places) -> String {
    rewrite(text, skills, &|skill, start| {
        let own = native(skill, provider, places);
        match provider {
            "claude" if own && start == 0 => Some(format!("/{}", skill.skill)),
            "codex" if own => Some(format!("${}", skill.skill)),
            _ => None,
        }
    })
}

/// [dispatch] for words that reach the CLI inside a prompt of the engine's
/// own, where it reads no form of its own: every `$name` named plainly,
/// with its SKILL.md listed after.
pub fn point(text: &str, skills: &[Skill]) -> String {
    rewrite(text, skills, &|_, _| None)
}

/// [text] with each `$name` of a skill as [own_form] writes it for the CLI
/// (given the skill and where its `$` is), or else named plainly and its
/// SKILL.md listed after the words.
fn rewrite(text: &str, skills: &[Skill], own_form: &dyn Fn(&Skill, usize) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut cursor = 0;
    let mut pointed: Vec<&Skill> = Vec::new();
    for found in MENTION.captures_iter(text) {
        let (Some(whole), Some(token)) = (found.get(0), found.get(2)) else { continue };
        let Some(skill) = named(skills, token.as_str()) else { continue };
        let start = whole.start() + found.get(1).map_or(0, |m| m.len());
        let end = start + 1 + token.as_str().trim_end_matches([':', '-', '_']).len();
        out.push_str(&text[cursor..start]);
        match own_form(skill, start) {
            Some(form) => out.push_str(&form),
            None => {
                out.push_str(&skill.name);
                if !pointed.iter().any(|p| p.path == skill.path) {
                    pointed.push(skill);
                }
            }
        }
        cursor = end;
    }
    if cursor == 0 && pointed.is_empty() {
        return text.to_string();
    }
    out.push_str(&text[cursor..]);
    if pointed.is_empty() {
        return out;
    }
    let lines: Vec<String> =
        pointed.iter().map(|s| crate::thread_brief::render("skills/invoked_line", &[("name", &s.name), ("path", &s.path)])).collect();
    let block = crate::thread_brief::render("skills/invoked", &[("skills", &lines.join("\n"))]);
    format!("{}\n\n{}", out.trim_end(), block)
}

/// A description's gist for the briefing: its first sentence on one line,
/// or, when that is longer than [max] characters, its words up to [max]
/// cut at a word, never inside one.
fn gist(text: &str, max: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let sentence = flat.find(". ").map_or(flat.as_str(), |end| &flat[..=end]);
    if sentence.chars().count() <= max {
        return sentence.to_string();
    }
    let mut cut = String::new();
    for word in sentence.split(' ') {
        if cut.chars().count() + 1 + word.chars().count() > max.saturating_sub(1) {
            break;
        }
        if !cut.is_empty() {
            cut.push(' ');
        }
        cut.push_str(word);
    }
    format!("{}…", cut.trim_end_matches([',', ';', ':']))
}

/// The briefing's SKILLS section: what [provider]'s CLI will not load on its
/// own and the agent may start unasked. Empty when there is nothing.
pub fn briefing_block(skills: &[Skill], provider: &str, places: &Places) -> String {
    let listed: Vec<String> = skills
        .iter()
        .filter(|s| s.model_invocable && !native(s, provider, places))
        .take(BRIEFED)
        .map(|s| {
            crate::thread_brief::render(
                "skills/catalog_line",
                &[("name", &s.name), ("origin", &s.origin), ("description", &gist(&s.description, BRIEF_DESCRIPTION)), ("path", &s.path)],
            )
        })
        .collect();
    if listed.is_empty() {
        return String::new();
    }
    crate::thread_brief::render("skills/catalog", &[("skills", &listed.join("\n"))])
}

#[cfg(test)]
mod gist_tests {
    use super::gist;

    #[test]
    fn a_description_is_cut_to_its_first_sentence() {
        let rust = "Rust rules for writing, reviewing, and refactoring Rust code. Use when editing .rs files or Cargo.toml.";
        assert_eq!(gist(rust, 200), "Rust rules for writing, reviewing, and refactoring Rust code.");
        assert_eq!(gist("Grill the user\n  about a plan", 200), "Grill the user about a plan");
    }

    #[test]
    fn a_long_first_sentence_is_cut_at_a_word() {
        let long = "Build agent-generated UI with A2UI, the open protocol where an agent streams layout data";
        let cut = gist(long, 40);
        assert_eq!(cut, "Build agent-generated UI with A2UI, the…");
        assert!(cut.chars().count() <= 40);
    }
}
