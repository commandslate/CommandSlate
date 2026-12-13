//! What is drawn behind the app (look1). A backdrop is `<data root>/backdrops/<id>.json`
//! with any files it names beside it, and `active.json` says which is on:
//! an id, "off", or nothing to follow the theme's own. A look is any mix of
//! a colour, CSS background layers, an image, a video and an HTML page the
//! app runs in a sandbox, so a still, a gradient, an ASCII scene or a canvas
//! animation are all one kind of thing. A theme may carry a look too
//! (`backdrop` in its file), checked here.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{json, Map, Value};

use crate::workspaces::write_file;

/// The choice that shows no backdrop, the theme's included.
pub const OFF: &str = "off";

const ACTIVE_FILE: &str = "active.json";

/// The most an HTML page may hold, inline or as a file.
pub const MAX_HTML_BYTES: usize = 512 * 1024;

/// The longest `css`.
const MAX_CSS: usize = 8000;

/// The largest file the operator may import, so a stray pick does not copy gigabytes.
const MAX_IMPORT_BYTES: u64 = 512 * 1024 * 1024;

static ID: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[a-z0-9][a-z0-9-]{0,39}$").unwrap());

/// A file a look names: a plain name in the backdrops folder, never a path.
/// A leading underscore is a theme's page (`_theme.<id>.html`), which no backdrop id can own.
static FILE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$").unwrap());

/// The file a theme's inline page is stored in.
pub fn theme_page(theme_id: &str) -> String {
    format!("_theme.{theme_id}.html")
}

/// The prefix of a theme's own wallpaper (`_wall.<id>.<ext>`), which no backdrop id can own.
fn theme_wallpaper_prefix(theme_id: &str) -> String {
    format!("_wall.{theme_id}.")
}

/// Copies the image at [path] in as theme [theme_id]'s wallpaper, replacing
/// any it had; the file name its look names.
pub fn import_theme_wallpaper(data_root: &Path, theme_id: &str, path: &Path) -> Result<String, String> {
    if !ID.is_match(theme_id) {
        return Err(format!("{theme_id}: not a theme id"));
    }
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    if !IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("{}: not an image ({})", path.display(), IMAGE_EXTENSIONS.join(", ")));
    }
    let size = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?.len();
    if size > MAX_IMPORT_BYTES {
        return Err(format!("{}: larger than {} MB", path.display(), MAX_IMPORT_BYTES / (1024 * 1024)));
    }
    let folder = dir(data_root);
    fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let file = format!("{}{ext}", theme_wallpaper_prefix(theme_id));
    let staged = folder.join(format!("{file}.tmp"));
    fs::copy(path, &staged).map_err(|e| format!("{}: {e}", path.display()))?;
    remove_theme_wallpapers(&folder, theme_id);
    fs::rename(&staged, folder.join(&file)).map_err(|e| format!("{file}: {e}"))?;
    Ok(file)
}

/// Deletes every wallpaper theme [theme_id] owns in [folder].
pub fn remove_theme_wallpapers(folder: &Path, theme_id: &str) {
    let prefix = theme_wallpaper_prefix(theme_id);
    for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix) && !name.ends_with(".tmp") {
            let _ = fs::remove_file(entry.path());
        }
    }
}

static HEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$").unwrap());

const FITS: [&str; 5] = ["cover", "contain", "fill", "tile", "center"];

const IMAGE_EXTENSIONS: [&str; 7] = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg"];
const VIDEO_EXTENSIONS: [&str; 4] = ["mp4", "webm", "mov", "m4v"];
const HTML_EXTENSIONS: [&str; 2] = ["html", "htm"];

pub fn dir(data_root: &Path) -> PathBuf {
    data_root.join("backdrops")
}

/// Whether [name] is a file name a look may name: plain, never a path.
pub fn plain_file_name(name: &str) -> bool {
    FILE.is_match(name)
}

/// The backdrops the installed plugins that are on bring (`look_plugins.rs`).
pub fn saved(data_root: &Path) -> Vec<Value> {
    crate::look_plugins::backdrops(data_root)
}

/// Every backdrop in [data_root]'s backdrops folder (a look plugin's), in file
/// name order: an object whose id is its file's name.
pub fn saved_in(data_root: &Path) -> Vec<Value> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir(data_root)).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| p.is_file()).collect();
    files.sort();
    files
        .into_iter()
        .filter_map(|file| {
            let name = file.file_name()?.to_str()?.to_string();
            if !name.ends_with(".json") || name == ACTIVE_FILE {
                return None;
            }
            let json: Value = serde_json::from_str(&fs::read_to_string(&file).ok()?).ok()?;
            let id = json.get("id")?.as_str()?;
            (format!("{id}.json") == name).then_some(json)
        })
        .collect()
}

/// The backdrop on: an id, "off", or None to follow the theme.
pub fn active(data_root: &Path) -> Option<String> {
    let raw = fs::read_to_string(dir(data_root).join(ACTIVE_FILE)).ok()?;
    let json: Value = serde_json::from_str(&raw).ok()?;
    json.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).map(String::from)
}

/// Turns [id] on, "off" for none, or None to follow the theme. An id must be saved.
pub fn choose(data_root: &Path, id: Option<&str>) -> Result<(), String> {
    let file = dir(data_root).join(ACTIVE_FILE);
    match id {
        None => match fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("{}: {e}", file.display())),
            _ => Ok(()),
        },
        Some(id) if id == OFF || saved(data_root).iter().any(|b| b["id"] == id) => {
            write_file(&file, &json!({"id": id}).to_string()).map_err(|(_, e)| e)
        }
        Some(id) => Err(format!("no saved backdrop \"{id}\"")),
    }
}

/// Uninstalls the plugin made for [id] with the files it owns; turned off first when it is on.
pub fn remove(data_root: &Path, id: &str) -> Result<(), String> {
    if !ID.is_match(id) {
        return Err(format!("no saved backdrop \"{id}\""));
    }
    crate::look_plugins::remove(data_root, crate::look_plugins::Kind::Backdrop, id)?;
    if active(data_root).as_deref() == Some(id) {
        choose(data_root, None)?;
    }
    Ok(())
}

fn number_in(look: &Map<String, Value>, key: &str, at: &str, lo: f64, hi: f64, errors: &mut Vec<String>) {
    match look.get(key) {
        None | Some(Value::Null) => {}
        Some(v) if v.as_f64().is_some_and(|n| (lo..=hi).contains(&n)) => {}
        Some(_) => errors.push(format!("{at}{key}: a number from {lo} to {hi}")),
    }
}

/// Where a medium comes from: `url` (https, or data: for an image) or `file` in the backdrops folder.
fn source(media: &Map<String, Value>, at: &str, data_url: bool, folder: &Path, errors: &mut Vec<String>) {
    match (media.get("url"), media.get("file")) {
        (Some(Value::String(url)), None) => {
            let ok = url.starts_with("https://") || (data_url && url.starts_with("data:image/"));
            if !ok || url.len() > 2 * 1024 * 1024 {
                errors.push(format!("{at}url: an https:// link{}", if data_url { " or a data:image/ URL" } else { "" }));
            }
        }
        (None, Some(Value::String(file))) => {
            if !FILE.is_match(file) || !folder.join(file).is_file() {
                errors.push(format!("{at}file: the name of a file in the backdrops folder ({})", folder.display()));
            }
        }
        _ => errors.push(format!("{at}url or file: exactly one")),
    }
}

/// Checks [look] (a backdrop's fields, or a theme's `backdrop`), every problem prefixed with [at].
pub fn check_look(look: &Map<String, Value>, at: &str, folder: &Path, errors: &mut Vec<String>) {
    let shows = ["color", "css", "image", "video", "html"].iter().any(|k| look.get(*k).is_some_and(|v| !v.is_null()));
    if !shows {
        errors.push(format!("{at}color, css, image, video or html: at least one"));
    }
    if let Some(c) = look.get("color").filter(|v| !v.is_null()) {
        if !c.as_str().is_some_and(|c| HEX.is_match(c.trim())) {
            errors.push(format!("{at}color: \"#rgb\", \"#rrggbb\" or \"#aarrggbb\""));
        }
    }
    if let Some(css) = look.get("css").filter(|v| !v.is_null()) {
        if !css.as_str().is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= MAX_CSS) {
            errors.push(format!("{at}css: a CSS background value, up to {MAX_CSS} characters"));
        }
    }
    match look.get("image") {
        None | Some(Value::Null) => {}
        Some(Value::Object(image)) => {
            let at = format!("{at}image.");
            source(image, &at, true, folder, errors);
            if let Some(fit) = image.get("fit").filter(|v| !v.is_null()) {
                if !fit.as_str().is_some_and(|f| FITS.contains(&f)) {
                    errors.push(format!("{at}fit: one of {}", FITS.join(", ")));
                }
            }
            if image.get("position").is_some_and(|p| !p.is_null() && !p.as_str().is_some_and(|p| p.len() <= 40)) {
                errors.push(format!("{at}position: a CSS position, e.g. \"center\" or \"20% 80%\""));
            }
            number_in(image, "opacity", &at, 0.0, 1.0, errors);
            number_in(image, "blur", &at, 0.0, 60.0, errors);
        }
        Some(_) => errors.push(format!("{at}image: an object")),
    }
    match look.get("video") {
        None | Some(Value::Null) => {}
        Some(Value::Object(video)) => {
            let at = format!("{at}video.");
            source(video, &at, false, folder, errors);
            number_in(video, "opacity", &at, 0.0, 1.0, errors);
            number_in(video, "blur", &at, 0.0, 60.0, errors);
            number_in(video, "rate", &at, 0.25, 4.0, errors);
        }
        Some(_) => errors.push(format!("{at}video: an object")),
    }
    match look.get("html") {
        None | Some(Value::Null) => {}
        Some(Value::String(page)) if !page.trim().is_empty() && page.len() <= MAX_HTML_BYTES => {}
        Some(Value::Object(page)) => match page.get("file") {
            Some(Value::String(file)) if FILE.is_match(file) && folder.join(file).is_file() => {}
            _ => errors.push(format!("{at}html.file: the name of a file in the backdrops folder")),
        },
        Some(_) => errors.push(format!("{at}html: a whole HTML page as a string, up to {} KB", MAX_HTML_BYTES / 1024)),
    }
    number_in(look, "glass", at, 0.0, 1.0, errors);
    number_in(look, "frost", at, 0.0, 40.0, errors);
    if look.get("dark").is_some_and(|d| !d.is_null() && !d.is_boolean()) {
        errors.push(format!("{at}dark: true or false"));
    }
}

/// [look] with an inline `html` page written to [page_file] in [folder] and named instead, so the file stays small and the page can be served.
pub fn store_html(mut look: Map<String, Value>, folder: &Path, page_file: &str) -> Result<Map<String, Value>, String> {
    if let Some(Value::String(page)) = look.get("html") {
        write_file(&folder.join(page_file), page).map_err(|(_, e)| e)?;
        look.insert("html".into(), json!({"file": page_file}));
    }
    Ok(look)
}

/// Checks and saves [spec] as a backdrop in an installed plugin of its own
/// (`look_plugins.rs`), replacing one of the same id, with the files it names
/// taken from the inbox; the id, or every problem.
pub fn save(data_root: &Path, spec: &Value) -> Result<String, Vec<String>> {
    use crate::look_plugins::{self, Kind};
    // A backdrop read back from the looks carries the plugin it came with; that is the engine's note, not a field.
    let mut spec = spec.clone();
    if let Value::Object(fields) = &mut spec {
        fields.remove("plugin");
    }
    let spec = &spec;
    let id = spec.get("id").and_then(Value::as_str).filter(|id| ID.is_match(id) && *id != OFF);
    let Some(id) = id else { return write(&dir(data_root), spec) };
    let root = look_plugins::save_root(data_root, Kind::Backdrop, id).map_err(|e| vec![e])?;
    let taken = look_plugins::take_from_inbox(data_root, &dir(&root), &look_plugins::named_files(spec));
    let saved = write(&dir(&root), spec).and_then(|id| {
        let name = spec["name"].as_str().unwrap_or(&id);
        look_plugins::publish(data_root, &root, Kind::Backdrop, &id, name, spec["description"].as_str()).map_err(|e| vec![e])?;
        Ok(id)
    });
    match &saved {
        Ok(_) => look_plugins::clear_inbox(data_root, &taken),
        Err(_) => look_plugins::discard_unpublished(&root),
    }
    saved
}

/// Checks [spec] and writes it into [folder]; the id, or every problem.
fn write(folder: &Path, spec: &Value) -> Result<String, Vec<String>> {
    let Value::Object(json) = spec else { return Err(vec!["the backdrop must be a JSON object".into()]) };
    let folder = folder.to_path_buf();
    let mut errors = Vec::new();
    const FIELDS: [&str; 11] = ["id", "name", "description", "color", "css", "image", "video", "html", "glass", "frost", "dark"];
    for k in json.keys() {
        if !FIELDS.contains(&k.as_str()) {
            errors.push(format!("{k}: not a backdrop field ({})", FIELDS.join(", ")));
        }
    }
    let id = json.get("id").and_then(Value::as_str).filter(|id| ID.is_match(id) && *id != OFF);
    if id.is_none() {
        errors.push("id: lowercase letters, digits and dashes, up to 40, e.g. \"night-rain\"".into());
    }
    if !json.get("name").and_then(Value::as_str).is_some_and(|n| !n.trim().is_empty() && n.chars().count() <= 40) {
        errors.push("name: a short display name, up to 40 characters".into());
    }
    if json.get("description").is_some_and(|d| !d.is_null() && !d.as_str().is_some_and(|d| d.chars().count() <= 200)) {
        errors.push("description: one sentence, up to 200 characters".into());
    }
    check_look(json, "", &folder, &mut errors);
    if !errors.is_empty() {
        return Err(errors);
    }
    let id = id.unwrap_or_default().to_string();
    let stored = store_html(json.clone(), &folder, &format!("{id}.html")).map_err(|e| vec![e])?;
    let text = serde_json::to_string_pretty(&Value::Object(stored)).unwrap_or_default();
    write_file(&folder.join(format!("{id}.json")), &text).map_err(|(_, e)| vec![e])?;
    Ok(id)
}

/// Copies the image, video or HTML page at [path] in as a new backdrop and turns it on; its id.
pub fn import(data_root: &Path, path: &Path) -> Result<String, String> {
    let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
    let kind = if IMAGE_EXTENSIONS.contains(&ext.as_str()) {
        "image"
    } else if VIDEO_EXTENSIONS.contains(&ext.as_str()) {
        "video"
    } else if HTML_EXTENSIONS.contains(&ext.as_str()) {
        "html"
    } else {
        return Err(format!("{}: not an image, a video or an HTML page", path.display()));
    };
    let size = fs::metadata(path).map_err(|e| format!("{}: {e}", path.display()))?.len();
    let limit = if kind == "html" { MAX_HTML_BYTES as u64 } else { MAX_IMPORT_BYTES };
    if size > limit {
        return Err(format!("{}: larger than {} MB", path.display(), limit / (1024 * 1024)));
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("backdrop");
    let mut slug: String = stem.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    slug = slug.split('-').filter(|s| !s.is_empty()).collect::<Vec<_>>().join("-");
    slug.truncate(32);
    let slug = if slug.is_empty() || !slug.starts_with(|c: char| c.is_ascii_alphanumeric()) {
        "backdrop".to_string()
    } else {
        slug.trim_end_matches('-').to_string()
    };
    let folder = dir(data_root);
    let taken = |id: &str| {
        id == OFF
            || crate::look_plugins::owner_of(data_root, crate::look_plugins::Kind::Backdrop, id).is_some()
            || folder.join(format!("{id}.json")).exists()
    };
    let mut id = slug.clone();
    let mut n = 2;
    while taken(&id) {
        id = format!("{slug}-{n}");
        n += 1;
    }
    let file = format!("{id}.{ext}");
    fs::create_dir_all(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    fs::copy(path, folder.join(&file)).map_err(|e| format!("{}: {e}", path.display()))?;
    let name: String = stem.chars().take(40).collect();
    let mut spec = json!({"id": id, "name": if name.trim().is_empty() { id.clone() } else { name }});
    spec[kind] = match kind {
        "image" => json!({"file": file, "fit": "cover"}),
        _ => json!({"file": file}),
    };
    save(data_root, &spec).map_err(|e| e.join("; "))?;
    choose(data_root, Some(&id))?;
    Ok(id)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("cs-engine-backdrops-{name}-{}", std::process::id()));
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
    fn a_file_a_look_names_never_leaves_the_backdrops_folder() {
        let root = Scratch::new("escape");
        fs::create_dir_all(dir(&root.0)).unwrap();
        fs::write(root.0.join("secret.html"), "x").unwrap();
        for file in ["../secret.html", "/etc/passwd", "..", "a/b.png", ".hidden"] {
            let spec = json!({"id": "x", "name": "X", "html": {"file": file}});
            assert!(save(&root.0, &spec).is_err(), "{file} was taken");
            let spec = json!({"id": "x", "name": "X", "image": {"file": file}});
            assert!(save(&root.0, &spec).is_err(), "{file} was taken");
        }
        let spec = json!({"id": "x", "name": "X", "image": {"url": "http://example.com/a.png"}});
        assert!(save(&root.0, &spec).is_err(), "plain http was taken");
    }

    #[test]
    fn saves_an_inline_page_as_a_file_and_removes_what_it_owns() {
        let root = Scratch::new("page");
        let id = save(&root.0, &json!({"id": "rain", "name": "Rain", "html": "<canvas></canvas>", "glass": 0.7})).unwrap();
        assert_eq!(id, "rain");
        let stored = &saved(&root.0)[0];
        assert_eq!(stored["html"]["file"], "rain.html");
        assert_eq!(stored["plugin"], "backdrop-rain");
        let own = root.0.join("plugins/backdrop-rain");
        assert_eq!(fs::read_to_string(dir(&own).join("rain.html")).unwrap(), "<canvas></canvas>");
        choose(&root.0, Some("rain")).unwrap();
        assert_eq!(active(&root.0).as_deref(), Some("rain"));
        remove(&root.0, "rain").unwrap();
        assert!(saved(&root.0).is_empty());
        assert!(!own.exists());
        assert_eq!(active(&root.0), None);
        assert!(choose(&root.0, Some("rain")).is_err());
        choose(&root.0, Some(OFF)).unwrap();
        assert_eq!(active(&root.0).as_deref(), Some(OFF));
    }

    #[test]
    fn imports_a_picture_under_a_free_id_and_turns_it_on() {
        let root = Scratch::new("import");
        let picture = root.0.join("My Photo.PNG");
        fs::write(&picture, [0u8; 8]).unwrap();
        assert_eq!(import(&root.0, &picture).unwrap(), "my-photo");
        assert_eq!(import(&root.0, &picture).unwrap(), "my-photo-2");
        assert_eq!(active(&root.0).as_deref(), Some("my-photo-2"));
        let first = saved(&root.0).into_iter().find(|b| b["id"] == "my-photo").unwrap();
        assert_eq!(first["image"]["file"], "my-photo.png");
        assert!(import(&root.0, &root.0.join("notes.txt")).is_err());
    }
}
