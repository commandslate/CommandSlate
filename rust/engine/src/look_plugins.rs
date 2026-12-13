//! Themes and backdrops are installed plugins. A plugin brings them by listing their
//! ids in its manifest (`contributes.themes`, `contributes.backdrops`) and
//! keeping their files in folders laid out as the data root's own were:
//! `<plugin>/themes/<id>.json` and `<plugin>/backdrops/` (each backdrop's
//! `<id>.json` and files, a theme's `_theme.<id>.html` page and
//! `_wall.<id>.*` wallpaper). Only plugins that are on are worn.
//!
//! theme_save, backdrop_save and the app's own saving make one plugin per
//! theme or backdrop (`theme-<id>`, `backdrop-<id>`), so each shows in
//! Settings > Plugins and uninstalling it removes the look. A look that came
//! with a plugin of several, or one installed from a repo, is changed there.
//!
//! `<data root>/backdrops/` is left as the inbox a file is copied into
//! before a save names it, and holds `active.json`; `<data root>/themes/`
//! holds `apply.json`. Looks saved there before they were plugins move into
//! plugins of their own the first time they are read.

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::workspaces::write_file;

/// Which kind of look a plugin brings.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Theme,
    Backdrop,
}

impl Kind {
    fn key(self) -> &'static str {
        match self {
            Kind::Theme => "themes",
            Kind::Backdrop => "backdrops",
        }
    }
    fn prefix(self) -> &'static str {
        match self {
            Kind::Theme => "theme",
            Kind::Backdrop => "backdrop",
        }
    }
}

/// An installed plugin that brings looks.
#[derive(Clone, Debug)]
pub struct Owner {
    pub id: String,
    pub name: String,
    /// The plugin's folder, laid out as a data root.
    pub root: PathBuf,
    pub enabled: bool,
    pub themes: Vec<String>,
    pub backdrops: Vec<String>,
}

impl Owner {
    fn ids(&self, kind: Kind) -> &[String] {
        match kind {
            Kind::Theme => &self.themes,
            Kind::Backdrop => &self.backdrops,
        }
    }

    /// Whether a save may write this look here: a plugin made for this one look alone.
    fn made_for(&self, kind: Kind, id: &str) -> bool {
        let other = match kind {
            Kind::Theme => &self.backdrops,
            Kind::Backdrop => &self.themes,
        };
        self.ids(kind) == [id.to_string()] && other.is_empty() && self.id.starts_with(&format!("{}-", kind.prefix()))
    }

    pub fn backdrops_dir(&self) -> PathBuf {
        crate::backdrops::dir(&self.root)
    }
}

pub fn plugins_dir(data_root: &Path) -> PathBuf {
    data_root.join("plugins")
}

fn state_file(data_root: &Path) -> PathBuf {
    plugins_dir(data_root).join("state.json")
}

fn read_state(data_root: &Path) -> Value {
    fs::read_to_string(state_file(data_root))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

fn write_state(data_root: &Path, state: &Value) -> Result<(), String> {
    write_file(&state_file(data_root), &serde_json::to_string_pretty(state).unwrap_or_default()).map_err(|(_, e)| e)
}

fn disabled(data_root: &Path) -> Vec<String> {
    read_state(data_root)["disabled"].as_array().into_iter().flatten().filter_map(|d| d.as_str().map(String::from)).collect()
}

fn listed(manifest: &Value, kind: Kind) -> Vec<String> {
    manifest["contributes"][kind.key()].as_array().into_iter().flatten().filter_map(|v| v.as_str().map(String::from)).collect()
}

/// Every installed plugin that brings a theme or backdrop, by plugin id; with
/// [all] the ones turned off too. Looks saved before they were plugins are moved
/// into plugins first.
pub fn owners(data_root: &Path, all: bool) -> Vec<Owner> {
    migrate(data_root);
    let Ok(entries) = fs::read_dir(plugins_dir(data_root)) else { return Vec::new() };
    let off = disabled(data_root);
    let mut out: Vec<Owner> = entries
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter_map(|e| {
            let id = e.file_name().to_string_lossy().into_owned();
            if id.starts_with('.') {
                return None;
            }
            let manifest: Value = serde_json::from_str(&fs::read_to_string(e.path().join("plugin.json")).ok()?).ok()?;
            if manifest["id"].as_str() != Some(id.as_str()) {
                return None;
            }
            let (themes, backdrops) = (listed(&manifest, Kind::Theme), listed(&manifest, Kind::Backdrop));
            if themes.is_empty() && backdrops.is_empty() {
                return None;
            }
            let enabled = !off.contains(&id);
            Some(Owner { name: manifest["name"].as_str().unwrap_or(&id).to_string(), root: e.path(), enabled, themes, backdrops, id })
        })
        .filter(|o| all || o.enabled)
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// The plugin that brings [kind] [id], the ones turned off included.
pub fn owner_of(data_root: &Path, kind: Kind, id: &str) -> Option<Owner> {
    owners(data_root, true).into_iter().find(|o| o.ids(kind).iter().any(|i| i == id))
}

/// The worn themes' JSON, each once (the first plugin by id wins), with the plugin each came from as `plugin`.
pub fn themes(data_root: &Path) -> Vec<Value> {
    collect(data_root, Kind::Theme, crate::looks::themes_in)
}

/// The backdrops of the plugins that are on, as [themes] gives themes.
pub fn backdrops(data_root: &Path) -> Vec<Value> {
    collect(data_root, Kind::Backdrop, crate::backdrops::saved_in)
}

fn collect(data_root: &Path, kind: Kind, read: impl Fn(&Path) -> Vec<Value>) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    for owner in owners(data_root, false) {
        for mut look in read(&owner.root) {
            let Some(id) = look["id"].as_str().map(String::from) else { continue };
            if !owner.ids(kind).contains(&id) || out.iter().any(|l| l["id"] == id.as_str()) {
                continue;
            }
            look["plugin"] = json!(owner.id);
            out.push(look);
        }
    }
    out
}

/// The folder a save of [kind] [id] writes to: the plugin made for it, or a new
/// one's (made by [publish] once the look is saved). Refused when another plugin brings it.
pub fn save_root(data_root: &Path, kind: Kind, id: &str) -> Result<PathBuf, String> {
    if let Some(owner) = owner_of(data_root, kind, id) {
        if !owner.made_for(kind, id) {
            return Err(format!(
                "the {} \"{id}\" comes with the installed plugin \"{}\": change it in that plugin's own files and install it again, or uninstall it in Settings > Plugins first",
                kind.prefix(),
                owner.name
            ));
        }
        return Ok(owner.root);
    }
    let base = plugin_id(kind, id);
    let taken = |m: &str| plugins_dir(data_root).join(m).join("plugin.json").exists();
    let mut chosen = base.clone();
    let mut n = 2;
    while taken(&chosen) {
        let tail = format!("-{n}");
        let mut head = base.clone();
        head.truncate(40 - tail.len());
        chosen = format!("{}{tail}", head.trim_end_matches('-'));
        n += 1;
    }
    Ok(plugins_dir(data_root).join(chosen))
}

/// A plugin id for one look: `theme-<id>` or `backdrop-<id>`, as lower-case words joined by single hyphens, at most 40 characters.
fn plugin_id(kind: Kind, id: &str) -> String {
    let words: Vec<&str> = id.split('-').filter(|w| !w.is_empty()).collect();
    let mut out = format!("{}-{}", kind.prefix(), words.join("-"));
    out.truncate(40);
    out.trim_end_matches('-').to_string()
}

/// Writes the manifest of the plugin at [root] that brings [kind] [id] alone,
/// raising its version, and turns it on. [name] and [about] are the look's own.
pub fn publish(data_root: &Path, root: &Path, kind: Kind, id: &str, name: &str, about: Option<&str>) -> Result<(), String> {
    let plugin_id = root.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string();
    let file = root.join("plugin.json");
    let was: Option<Value> = fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok());
    let saves = was.as_ref().and_then(|m| m["version"].as_str()).and_then(|v| v.rsplit('.').next()?.parse::<u64>().ok()).map_or(0, |n| n + 1);
    let (what, icon) = match kind {
        Kind::Theme => ("Theme", json!({"lucide": "palette", "material": "palette", "phosphor": "palette"})),
        Kind::Backdrop => ("Backdrop", json!({"lucide": "image", "material": "wallpaper", "phosphor": "image"})),
    };
    let mut description = match about.map(str::trim).filter(|a| !a.is_empty()) {
        Some(about) => format!("{what}: {about}"),
        None => format!("{what} \"{name}\", made by an agent."),
    };
    if description.chars().count() > 500 {
        description = description.chars().take(499).collect::<String>() + "…";
    }
    let manifest = json!({
        "format": "commandslate.plugin/1",
        "id": plugin_id,
        "name": name.chars().take(60).collect::<String>(),
        "version": format!("1.0.{saves}"),
        "description": description,
        "author": "CommandSlate",
        "icon": icon,
        "contributes": {kind.key(): [id]},
    });
    write_file(&file, &serde_json::to_string_pretty(&manifest).unwrap_or_default()).map_err(|(_, e)| e)?;
    let mut state = read_state(data_root);
    if let Some(off) = state["disabled"].as_array_mut() {
        off.retain(|d| d.as_str() != Some(plugin_id.as_str()));
    }
    if was.is_none() {
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        if !state["installedAt"].is_object() {
            state["installedAt"] = json!({});
        }
        state["installedAt"][&plugin_id] = json!(now);
    }
    write_state(data_root, &state)
}

/// Undoes a save that made [root] and was refused: a folder with no manifest yet goes.
pub fn discard_unpublished(root: &Path) {
    if !root.join("plugin.json").exists() {
        let _ = fs::remove_dir_all(root);
    }
}

/// Removes [kind] [id]: the plugin made for it is uninstalled with what it kept.
/// One that came with a plugin of several, or from a repo, is refused.
pub fn remove(data_root: &Path, kind: Kind, id: &str) -> Result<(), String> {
    let Some(owner) = owner_of(data_root, kind, id) else { return Err(format!("no saved {} \"{id}\"", kind.prefix())) };
    if !owner.made_for(kind, id) {
        return Err(format!(
            "the {} \"{id}\" comes with the installed plugin \"{}\": uninstall that plugin in Settings > Plugins to remove it",
            kind.prefix(),
            owner.name
        ));
    }
    uninstall(data_root, &owner.id)
}

/// Deletes installed plugin [id], what it kept, and its entries in the plugins' state, as Settings > Plugins does.
fn uninstall(data_root: &Path, id: &str) -> Result<(), String> {
    let dir = plugins_dir(data_root).join(id);
    fs::remove_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let _ = fs::remove_dir_all(data_root.join("plugin-data").join(id));
    let mut state = read_state(data_root);
    if let Some(off) = state["disabled"].as_array_mut() {
        off.retain(|d| d.as_str() != Some(id));
    }
    for key in ["installedAt", "sources"] {
        if let Some(map) = state[key].as_object_mut() {
            map.remove(id);
        }
    }
    write_state(data_root, &state)
}

/// Copies the files [names] from the inbox (`<data root>/backdrops/`) into
/// [folder] where it lacks them, so a look can name a file an agent or the app
/// put there. A theme's new wallpaper replaces its old ones. The copies' inbox names.
pub fn take_from_inbox(data_root: &Path, folder: &Path, names: &[String]) -> Vec<String> {
    let inbox = crate::backdrops::dir(data_root);
    if inbox == folder {
        return Vec::new();
    }
    let mut taken = Vec::new();
    for name in names {
        let from = inbox.join(name);
        if !crate::backdrops::plain_file_name(name) || !from.is_file() {
            continue;
        }
        if let Some(theme) = name.strip_prefix("_wall.").and_then(|rest| rest.split('.').next()) {
            crate::backdrops::remove_theme_wallpapers(folder, theme);
        } else if folder.join(name).is_file() {
            continue;
        }
        if fs::create_dir_all(folder).is_ok() && fs::copy(&from, folder.join(name)).is_ok() {
            taken.push(name.clone());
        }
    }
    taken
}

/// Deletes [names] from the inbox once a save has its own copies.
pub fn clear_inbox(data_root: &Path, names: &[String]) {
    let inbox = crate::backdrops::dir(data_root);
    for name in names {
        let _ = fs::remove_file(inbox.join(name));
    }
}

/// The files a look names (`image.file`, `video.file`, `html.file`).
pub fn named_files(look: &Value) -> Vec<String> {
    ["image", "video", "html"].iter().filter_map(|k| look[*k]["file"].as_str().map(String::from)).collect()
}

/// Moves the themes in `<data root>/themes/` and the backdrops in
/// `<data root>/backdrops/`, with the files each owns, into plugins of their own.
/// A look whose plugin is already there is left where it was.
fn migrate(data_root: &Path) {
    let themes_dir = data_root.join("themes");
    for theme in crate::looks::themes_in(data_root) {
        let Some(id) = theme["id"].as_str() else { continue };
        let root = plugins_dir(data_root).join(plugin_id(Kind::Theme, id));
        if root.join("plugin.json").exists() {
            continue;
        }
        let inbox = crate::backdrops::dir(data_root);
        let owned = |name: &str| name == crate::backdrops::theme_page(id) || name.starts_with(&format!("_wall.{id}."));
        if move_into(&themes_dir, &crate::looks::themes_dir(&root), |n| n == format!("{id}.json")).is_err()
            || move_into(&inbox, &crate::backdrops::dir(&root), owned).is_err()
        {
            continue;
        }
        let name = theme["name"].as_str().unwrap_or(id);
        let _ = publish(data_root, &root, Kind::Theme, id, name, theme["description"].as_str());
    }
    for backdrop in crate::backdrops::saved_in(data_root) {
        let Some(id) = backdrop["id"].as_str() else { continue };
        let root = plugins_dir(data_root).join(plugin_id(Kind::Backdrop, id));
        if root.join("plugin.json").exists() {
            continue;
        }
        let prefix = format!("{id}.");
        if move_into(&crate::backdrops::dir(data_root), &crate::backdrops::dir(&root), |n| n.starts_with(&prefix)).is_err() {
            continue;
        }
        let name = backdrop["name"].as_str().unwrap_or(id);
        let _ = publish(data_root, &root, Kind::Backdrop, id, name, backdrop["description"].as_str());
    }
}

/// Moves the plain files in [from] that [pick] names into [to].
fn move_into(from: &Path, to: &Path, pick: impl Fn(&str) -> bool) -> std::io::Result<()> {
    let Ok(entries) = fs::read_dir(from) else { return Ok(()) };
    fs::create_dir_all(to)?;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.path().is_file() && !name.ends_with(".tmp") && pick(&name) {
            fs::rename(entry.path(), to.join(&name))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-engine-look-plugins-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&dir);
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_plugin_id_is_lower_case_words_at_most_forty() {
        assert_eq!(plugin_id(Kind::Theme, "deep-sea"), "theme-deep-sea");
        assert_eq!(plugin_id(Kind::Backdrop, "9--rain-"), "backdrop-9-rain");
        let long = plugin_id(Kind::Backdrop, "a-very-long-backdrop-name-that-goes-on-and-on");
        assert!(long.len() <= 40 && !long.ends_with('-'));
    }

    #[test]
    fn looks_saved_before_plugins_move_into_plugins_of_their_own() {
        let root = Scratch::new("migrate");
        let themes = root.0.join("themes");
        let inbox = crate::backdrops::dir(&root.0);
        fs::create_dir_all(&themes).unwrap();
        fs::create_dir_all(&inbox).unwrap();
        fs::write(themes.join("dunes.json"), r##"{"id":"dunes","name":"Dunes","dark":true,"tokens":{"accent":"#c96"}}"##).unwrap();
        fs::write(themes.join("apply.json"), r#"{"key":null}"#).unwrap();
        fs::write(inbox.join("_wall.dunes.png"), [0u8; 4]).unwrap();
        fs::write(inbox.join("rain.json"), r##"{"id":"rain","name":"Rain","html":{"file":"rain.html"}}"##).unwrap();
        fs::write(inbox.join("rain.html"), "<canvas></canvas>").unwrap();
        fs::write(inbox.join("active.json"), r#"{"id":"rain"}"#).unwrap();

        let ids: Vec<String> = owners(&root.0, false).into_iter().map(|o| o.id).collect();
        assert_eq!(ids, ["backdrop-rain", "theme-dunes"]);
        assert!(themes.join("apply.json").exists() && !themes.join("dunes.json").exists());
        assert!(inbox.join("active.json").exists() && !inbox.join("rain.html").exists());
        assert!(plugins_dir(&root.0).join("theme-dunes/backdrops/_wall.dunes.png").is_file());
        assert_eq!(themes_of(&root.0), ["dunes"]);
        assert_eq!(backdrops(&root.0)[0]["plugin"], "backdrop-rain");
    }

    fn themes_of(root: &Path) -> Vec<String> {
        themes(root).iter().filter_map(|t| t["id"].as_str().map(String::from)).collect()
    }

    #[test]
    fn a_look_is_worn_while_its_plugin_is_on_and_goes_with_it() {
        let root = Scratch::new("toggle");
        let at = save_root(&root.0, Kind::Theme, "dunes").unwrap();
        fs::create_dir_all(at.join("themes")).unwrap();
        fs::write(at.join("themes/dunes.json"), r#"{"id":"dunes","name":"Dunes","dark":true}"#).unwrap();
        publish(&root.0, &at, Kind::Theme, "dunes", "Dunes", None).unwrap();
        assert_eq!(themes_of(&root.0), ["dunes"]);

        fs::write(state_file(&root.0), r#"{"disabled":["theme-dunes"]}"#).unwrap();
        assert!(themes_of(&root.0).is_empty());
        // Saving it again turns its plugin back on and raises its version.
        publish(&root.0, &at, Kind::Theme, "dunes", "Dunes", None).unwrap();
        assert_eq!(themes_of(&root.0), ["dunes"]);
        let manifest: Value = serde_json::from_str(&fs::read_to_string(at.join("plugin.json")).unwrap()).unwrap();
        assert_eq!(manifest["version"], "1.0.1");

        remove(&root.0, Kind::Theme, "dunes").unwrap();
        assert!(!at.exists() && themes_of(&root.0).is_empty());
        assert!(remove(&root.0, Kind::Theme, "dunes").is_err());
    }

    #[test]
    fn a_look_that_came_with_a_plugin_of_several_is_changed_there() {
        let root = Scratch::new("pack");
        let pack = plugins_dir(&root.0).join("ocean-pack");
        fs::create_dir_all(pack.join("themes")).unwrap();
        fs::write(pack.join("themes/deep.json"), r#"{"id":"deep","name":"Deep","dark":true}"#).unwrap();
        fs::write(
            pack.join("plugin.json"),
            r#"{"format":"commandslate.plugin/1","id":"ocean-pack","name":"Ocean pack","version":"1","contributes":{"themes":["deep","shallow"]}}"#,
        )
        .unwrap();
        assert_eq!(themes_of(&root.0), ["deep"]);
        assert!(save_root(&root.0, Kind::Theme, "deep").is_err());
        assert!(remove(&root.0, Kind::Theme, "deep").is_err());
        // A theme it names but does not hold is not made up.
        assert!(themes(&root.0).iter().all(|t| t["id"] != "shallow"));
    }
}
