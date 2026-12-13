//! How the app looks beyond settings.json (look1): the themes the installed
//! plugins that are on bring (`look_plugins.rs`), the switch an agent asked for in
//! `<data root>/themes/apply.json`, and the backdrops (`backdrops.rs`).

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{json, Value};

use crate::wire::ERROR_BAD_REQUEST;
use crate::workspaces::WsError;

/// The themes folder of [root]: the data root's (for `apply.json`) or a look plugin's.
pub fn themes_dir(data_root: &Path) -> PathBuf {
    data_root.join("themes")
}

const APPLY_FILE: &str = "apply.json";

/// Every theme's JSON in [data_root]'s themes folder (a look plugin's), in file
/// name order. A file that is not a theme, or whose id is not its name, is left out.
pub fn themes_in(data_root: &Path) -> Vec<Value> {
    let mut files: Vec<PathBuf> =
        fs::read_dir(themes_dir(data_root)).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
    files.sort();
    files
        .into_iter()
        .filter_map(|file| {
            let name = file.file_name()?.to_str()?.to_string();
            if !name.ends_with(".json") || name == APPLY_FILE {
                return None;
            }
            let json: Value = serde_json::from_str(&fs::read_to_string(&file).ok()?).ok()?;
            let id = json.get("id")?.as_str()?;
            (format!("{id}.json") == name).then_some(json)
        })
        .collect()
}

/// The switch an agent asked for, removed
/// as it is read. `Some(None)` asks for Default.
fn take_apply_request(data_root: &Path) -> Option<Option<String>> {
    let file = themes_dir(data_root).join(APPLY_FILE);
    let raw = fs::read_to_string(&file).ok()?;
    // Already taken by another read is fine: the request is gone either way.
    let _ = fs::remove_file(&file);
    let json: Value = serde_json::from_str(&raw).ok()?;
    Some(json.get("key").and_then(Value::as_str).map(String::from))
}

/// The `looks` reply. With [take_apply] an agent's pending switch is taken
/// and carried as `apply`, so only one reader carries it out.
pub fn read(data_root: &Path, take_apply: bool) -> Value {
    let mut out = json!({
        "type": "looks",
        "themes": crate::look_plugins::themes(data_root),
        "backdrop": crate::backdrops::active(data_root),
        "backdrops": crate::backdrops::saved(data_root),
    });
    if take_apply {
        if let Some(key) = take_apply_request(data_root) {
            out["apply"] = json!({"key": key});
        }
    }
    out
}

/// `setBackdrop`: an id, "off", or null to follow the theme. Replies looks.
pub fn set_backdrop(data_root: &Path, id: Option<&str>) -> Result<Value, WsError> {
    crate::backdrops::choose(data_root, id).map_err(|e| (ERROR_BAD_REQUEST, e))?;
    Ok(read(data_root, false))
}

/// `removeBackdrop`: a saved backdrop and its files. Replies looks.
pub fn remove_backdrop(data_root: &Path, id: &str) -> Result<Value, WsError> {
    crate::backdrops::remove(data_root, id).map_err(|e| (ERROR_BAD_REQUEST, e))?;
    Ok(read(data_root, false))
}

/// `importBackdrop`: an image, video or HTML page on disk copied in as a backdrop and turned on. Replies looks.
pub fn import_backdrop(data_root: &Path, path: &str) -> Result<Value, WsError> {
    crate::backdrops::import(data_root, Path::new(path)).map_err(|e| (ERROR_BAD_REQUEST, e))?;
    Ok(read(data_root, false))
}

/// `saveTheme`: [theme] checked and saved as theme_save saves it. With
/// [wallpaper], that image is copied in as the theme's own and its backdrop's
/// `image.file` names it. Replies looks; refused with every problem.
pub fn save_theme(data_root: &Path, theme: Option<&Value>, wallpaper: Option<&str>) -> Result<Value, WsError> {
    use crate::mcp_server::themes::{save_theme, Saving};
    let mut theme = theme.cloned().unwrap_or(Value::Null);
    if let Some(path) = wallpaper.filter(|p| !p.is_empty()) {
        let id = theme.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        let file = crate::backdrops::import_theme_wallpaper(data_root, &id, Path::new(path)).map_err(|e| (ERROR_BAD_REQUEST, e))?;
        let Some(fields) = theme.as_object_mut() else { return Err((ERROR_BAD_REQUEST, "the theme must be a JSON object".into())) };
        let look = fields.entry("backdrop").or_insert_with(|| json!({}));
        if !look.is_object() {
            *look = json!({});
        }
        let image = look.as_object_mut().map(|l| l.entry("image").or_insert_with(|| json!({}))).filter(|i| i.is_object());
        match image {
            Some(image) => {
                image["file"] = json!(file);
                image.as_object_mut().map(|i| i.remove("url"));
                if image.get("fit").is_none() {
                    image["fit"] = json!("cover");
                }
            }
            None => look["image"] = json!({"file": file, "fit": "cover"}),
        }
    }
    match save_theme(data_root, theme) {
        Ok(_) => Ok(read(data_root, false)),
        Err(Saving::Refused(errors)) => Err((ERROR_BAD_REQUEST, errors.join("; "))),
        Err(Saving::Failed(e)) => Err((ERROR_BAD_REQUEST, e)),
    }
}

/// `removeTheme`: a saved theme with the page and wallpaper it owns. Replies looks.
pub fn remove_theme(data_root: &Path, id: &str) -> Result<Value, WsError> {
    use crate::mcp_server::themes::{remove_theme, Saving};
    match remove_theme(data_root, id) {
        Ok(()) => Ok(read(data_root, false)),
        Err(Saving::Refused(errors)) => Err((ERROR_BAD_REQUEST, errors.join("; "))),
        Err(Saving::Failed(e)) => Err((ERROR_BAD_REQUEST, e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-engine-looks-{name}-{}", std::process::id()));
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
    fn lists_saved_themes_and_takes_an_apply_request_once() {
        let root = Scratch::new("themes");
        let dir = themes_dir(&root.0);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("deep-sea.json"), r##"{"id":"deep-sea","name":"Deep sea","dark":true,"tokens":{"accent":"#33aaff"}}"##).unwrap();
        fs::write(dir.join("misnamed.json"), r#"{"id":"other"}"#).unwrap();
        fs::write(dir.join("broken.json"), "{ not json").unwrap();
        fs::write(dir.join(APPLY_FILE), r#"{"key":"custom.deep-sea"}"#).unwrap();

        let first = read(&root.0, true);
        assert_eq!(first["themes"].as_array().unwrap().len(), 1);
        assert_eq!(first["themes"][0]["id"], "deep-sea");
        assert_eq!(first["apply"]["key"], "custom.deep-sea");
        assert!(read(&root.0, true).get("apply").is_none());
    }

    #[test]
    fn a_theme_saved_with_a_wallpaper_owns_its_copy_and_takes_it_when_removed() {
        let root = Scratch::new("wallpaper");
        let picture = root.0.join("dunes.PNG");
        fs::write(&picture, b"\x89PNG not really").unwrap();
        let theme = json!({"id": "dunes", "name": "Dunes", "dark": true, "tokens": {"accent": "#e0a050"}, "backdrop": {"glass": 0.8}});
        let looks = save_theme(&root.0, Some(&theme), Some(picture.to_str().unwrap())).unwrap();
        assert_eq!(looks["themes"][0]["backdrop"]["image"]["file"], "_wall.dunes.png");
        assert_eq!(looks["themes"][0]["backdrop"]["glass"], 0.8);
        assert_eq!(looks["themes"][0]["plugin"], "theme-dunes");
        let copy = root.0.join("plugins/theme-dunes/backdrops/_wall.dunes.png");
        assert!(copy.is_file());
        // The inbox copy went into the plugin.
        assert!(!crate::backdrops::dir(&root.0).join("_wall.dunes.png").exists());
        // Not an image, and a bad theme: nothing is written.
        assert!(save_theme(
            &root.0,
            Some(&json!({"id": "x", "name": "X", "dark": true, "tokens": {}})),
            Some(root.0.join("a.txt").to_str().unwrap())
        )
        .is_err());
        assert!(save_theme(&root.0, Some(&json!({"id": "Bad Id"})), None).is_err());
        remove_theme(&root.0, "dunes").unwrap();
        assert!(!copy.exists());
        assert!(!root.0.join("plugins/theme-dunes").exists());
        assert!(read(&root.0, false)["themes"].as_array().unwrap().is_empty());
        assert!(remove_theme(&root.0, "../dunes").is_err());
    }
}
