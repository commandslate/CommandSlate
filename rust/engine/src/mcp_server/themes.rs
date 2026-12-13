// The theme tools, over the themes the installed plugins that are on bring
// (`look_plugins.rs`: theme_save makes a plugin of its own for each), the data
// root's one-shot `themes/apply.json`, and a custom theme's checks.

use std::fs;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::chat_files::write_atomically;
use super::context::Ctx;
use super::tools::{dart_len, dart_trim, Answer};
use crate::protocol::{dart_json, dart_json_indented};

macro_rules! tool_text {
    ($name:literal) => {
        crate::team_store::prompt_text(include_str!(concat!("../../../../prompts/tools/", $name, ".md")))
    };
}

pub const NAMES: [&str; 3] = ["theme_list", "theme_get", "theme_save"];

const TOKENS: [&str; 15] = [
    "background",
    "surface",
    "surfaceVariant",
    "primary",
    "onPrimary",
    "secondary",
    "onSecondary",
    "accent",
    "textPrimary",
    "textSecondary",
    "textMuted",
    "border",
    "success",
    "warning",
    "error",
];

/// The built-in theme keys, in order.
const BASE_KEYS: [&str; 5] = ["light", "carbon", "slate", "netrunner", "mercury-dark"];

/// The scene themes, which a theme cannot start from but apply_id can switch to.
const SCENE_KEYS: [&str; 6] = ["scene-aquarium", "scene-lagoon", "scene-starfield", "scene-vinyl", "scene-night-shift", "scene-cloud-sea"];

const FIELDS: [&str; 11] = ["id", "name", "dark", "basedOn", "tokens", "description", "colors", "frame", "backdrop", "radius", "font"];

/// The deck colours `colors` may set by name, as the client writes them (`lib/deck.ts`, `--cs-<name>`).
const COLOR_TOKENS: &[&str] = &[
    "bg",
    "bg-deep",
    "bg-alt",
    "surface",
    "surface-raised",
    "surface-overlay",
    "input-bg",
    "border",
    "border-strong",
    "text-primary",
    "text-secondary",
    "text-tertiary",
    "text-disabled",
    "accent",
    "accent-text",
    "accent-solid",
    "on-accent",
    "accent-subtle",
    "focus-ring",
    "hover",
    "hover-strong",
    "selected-bg",
    "on-selected",
    "on-selected-muted",
    "text-selection",
    "pressed",
    "scrim",
    "scrollbar-thumb",
    "scrollbar-thumb-hover",
    "state-working",
    "state-waiting",
    "state-done",
    "state-error",
    "state-idle",
    "success-fill",
    "success-text",
    "success-subtle",
    "warning-fill",
    "warning-text",
    "warning-subtle",
    "danger-fill",
    "danger-text",
    "danger-subtle",
    "info-fill",
    "info-text",
    "info-subtle",
    "success-on-fill",
    "warning-on-fill",
    "danger-on-fill",
    "info-on-fill",
    "hover-wash",
    "disabled-bg",
    "key-fill",
    "panel-list",
    "panel-chat",
    "term-bg",
    "term-fg",
    "term-cursor",
    "term-selection",
    "term-ansi-0",
    "term-ansi-1",
    "term-ansi-2",
    "term-ansi-3",
    "term-ansi-4",
    "term-ansi-5",
    "term-ansi-6",
    "term-ansi-7",
    "term-ansi-8",
    "term-ansi-9",
    "term-ansi-10",
    "term-ansi-11",
    "term-ansi-12",
    "term-ansi-13",
    "term-ansi-14",
    "term-ansi-15",
];

const MAX_FRAME: usize = 4000;
const MAX_FONT: usize = 200;

pub fn definition(name: &str) -> Option<Value> {
    let (description, schema) = match name {
        "theme_list" => (tool_text!("theme_list"), json!({"type": "object", "properties": {}})),
        "theme_get" => (
            tool_text!("theme_get"),
            json!({"type": "object", "properties": {"id": {"type": "string", "description": "The theme id."}}, "required": ["id"]}),
        ),
        "theme_save" => (
            tool_text!("theme_save"),
            json!({
                "type": "object",
                "properties": {
                    "theme": {"type": "object", "description": "The theme JSON, as this description sets out."},
                    "apply": {"type": "boolean", "description": "Switch to it after saving (default true)."},
                    "apply_id": {"type": "string", "description": "Switch to this theme without saving anything: a saved id, a built-in key, or \"default\"."},
                    "delete_id": {"type": "string", "description": "Remove this saved theme."},
                },
            }),
        ),
        _ => return None,
    };
    Some(json!({"name": name, "description": description, "inputSchema": schema}))
}

/// Where `apply.json` goes; the themes themselves are in look plugins.
fn store_dir(ctx: &Ctx) -> std::path::PathBuf {
    ctx.data_root().join("themes")
}

fn parse_hex(raw: &str) -> Option<u32> {
    let mut hex = dart_trim(raw).replacen('#', "", 1);
    if hex.is_empty() || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    if hex.len() == 3 {
        hex = hex.chars().flat_map(|c| [c, c]).collect();
    }
    if hex.len() == 6 {
        hex = format!("ff{hex}");
    }
    if hex.len() != 8 {
        return None;
    }
    u32::from_str_radix(&hex, 16).ok()
}

/// Each colour role a theme sets, as ARGB.
type Tokens = Vec<(String, u32)>;

/// `CustomThemeSpec.parse`: the id and tokens, or every problem.
fn parse(theme: &Value, backdrops_dir: &Path) -> Result<(String, Tokens), Vec<String>> {
    let Value::Object(json) = theme else { return Err(vec!["the theme must be a JSON object".into()]) };
    let mut errors = Vec::new();
    for k in json.keys() {
        if !FIELDS.contains(&k.as_str()) {
            errors.push(format!("{k}: not a theme field ({})", FIELDS.join(", ")));
        }
    }
    static ID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^[a-z0-9][a-z0-9-]{0,39}$").unwrap());
    let id = json.get("id").and_then(Value::as_str).filter(|id| ID.is_match(id));
    if id.is_none() {
        errors.push("id: lowercase letters, digits and dashes, up to 40, e.g. \"deep-sea\"".into());
    }
    let name_ok = json.get("name").and_then(Value::as_str).is_some_and(|n| !dart_trim(n).is_empty() && dart_len(n) <= 40);
    if !name_ok {
        errors.push("name: a short display name, up to 40 characters".into());
    }
    if !json.get("dark").is_some_and(Value::is_boolean) {
        errors.push("dark: true or false".into());
    }
    match json.get("basedOn") {
        None | Some(Value::Null) => {}
        Some(Value::String(b)) if BASE_KEYS.contains(&b.as_str()) => {}
        Some(_) => errors.push(format!("basedOn: one of {}, or left out", BASE_KEYS.join(", "))),
    }
    let mut tokens = Vec::new();
    match json.get("tokens") {
        None | Some(Value::Null) => {}
        Some(Value::Object(raw)) => {
            for (key, value) in raw {
                if !TOKENS.contains(&key.as_str()) {
                    errors.push(format!("tokens.{key}: not a colour role ({})", TOKENS.join(", ")));
                    continue;
                }
                match value.as_str().and_then(parse_hex) {
                    Some(argb) => tokens.push((key.clone(), argb)),
                    None => errors.push(format!("tokens.{key}: \"#rgb\", \"#rrggbb\" or \"#aarrggbb\"")),
                }
            }
        }
        _ => errors.push("tokens: an object of colour roles".into()),
    }
    match json.get("colors") {
        None | Some(Value::Null) => {}
        Some(Value::Object(raw)) => {
            for (key, value) in raw {
                if !COLOR_TOKENS.contains(&key.as_str()) {
                    errors.push(format!("colors.{key}: not a deck colour (see the list in this tool's description)"));
                } else if value.as_str().and_then(parse_hex).is_none() {
                    errors.push(format!("colors.{key}: \"#rgb\", \"#rrggbb\" or \"#aarrggbb\""));
                }
            }
        }
        Some(_) => errors.push("colors: an object of deck colours by name".into()),
    }
    let frame_ok = |f: &str| !f.trim().is_empty() && f.chars().count() <= MAX_FRAME && !f.contains([';', '{', '}', '<', '>', '\\']);
    if json.get("frame").is_some_and(|f| !f.is_null() && !f.as_str().is_some_and(frame_ok)) {
        errors.push(format!("frame: a CSS background value, up to {MAX_FRAME} characters, without ; {{ }} < > or \\"));
    }
    if json.get("radius").is_some_and(|r| !r.is_null() && !r.as_f64().is_some_and(|r| (0.0..=2.0).contains(&r))) {
        errors.push("radius: a number from 0 (square) to 2 (very round); 1 is the app's own".into());
    }
    match json.get("font") {
        None | Some(Value::Null) => {}
        Some(Value::Object(font)) => {
            for (key, value) in font {
                let ok = value
                    .as_str()
                    .is_some_and(|f| !f.trim().is_empty() && f.chars().count() <= MAX_FONT && !f.contains([';', '{', '}', '<', '>', '\\']));
                if key != "ui" && key != "mono" {
                    errors.push(format!("font.{key}: not a font field (ui, mono)"));
                } else if !ok {
                    errors.push(format!("font.{key}: a CSS font-family list, up to {MAX_FONT} characters, e.g. \"Inter, system-ui, sans-serif\""));
                }
            }
        }
        Some(_) => errors.push("font: {\"ui\": ..., \"mono\": ...}".into()),
    }
    match json.get("backdrop") {
        None | Some(Value::Null) => {}
        Some(Value::Object(look)) => crate::backdrops::check_look(look, "backdrop.", backdrops_dir, &mut errors),
        Some(_) => errors.push("backdrop: an object, as backdrop_save's look".into()),
    }
    let sets = ["tokens", "colors", "frame", "backdrop", "radius", "font"].iter().any(|k| match json.get(*k) {
        Some(Value::Object(o)) => !o.is_empty(),
        Some(v) => !v.is_null(),
        None => false,
    });
    if !sets {
        errors.push("a theme sets at least one of tokens, colors, frame, backdrop, radius or font".into());
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    Ok((id.unwrap_or_default().to_string(), tokens))
}

/// The WCAG contrast ratio of two colours, alpha ignored.
fn contrast(a: u32, b: u32) -> f64 {
    let channel = |v: u32| {
        let c = v as f64 / 255.0;
        if c <= 0.03928 {
            c / 12.92
        } else {
            ((c + 0.055) / 1.055).powf(2.4)
        }
    };
    let lum = |argb: u32| 0.2126 * channel((argb >> 16) & 0xff) + 0.7152 * channel((argb >> 8) & 0xff) + 0.0722 * channel(argb & 0xff);
    let (la, lb) = (lum(a), lum(b));
    let (hi, lo) = if la > lb { (la, lb) } else { (lb, la) };
    (hi + 0.05) / (lo + 0.05)
}

fn shortfalls(tokens: &[(String, u32)]) -> Vec<String> {
    let get = |role: &str| tokens.iter().find(|(k, _)| k == role).map(|(_, v)| *v);
    let mut out = Vec::new();
    let mut check = |fg: &str, bg: &str, min: f64| {
        let (Some(a), Some(b)) = (get(fg), get(bg)) else { return };
        let r = contrast(a, b);
        if r < min {
            let kind = if min == 4.5 { "4.5:1 text" } else { "3:1 non-text" };
            out.push(format!("{fg} on {bg} is {r:.2}:1, under the {kind} minimum"));
        }
    };
    for s in ["background", "surface", "surfaceVariant"] {
        for role in ["textPrimary", "textSecondary", "textMuted"] {
            check(role, s, 4.5);
        }
        for role in ["accent", "primary", "secondary", "success", "warning", "error"] {
            check(role, s, 3.0);
        }
    }
    check("onPrimary", "primary", 4.5);
    check("onSecondary", "secondary", 4.5);
    out
}

/// Why a theme was not saved or removed: what is wrong with it, or the disk's error.
pub(crate) enum Saving {
    Refused(Vec<String>),
    Failed(String),
}

/// Checks and saves [theme] as an installed plugin of its own (`look_plugins.rs`):
/// `themes/<id>.json` in the plugin's folder, an inline backdrop page and any
/// file it names from the inbox beside the plugin's backdrops. Its id and the
/// roles short of AA. Shared by theme_save and the app's `saveTheme`.
pub(crate) fn save_theme(data_root: &Path, mut theme: Value) -> Result<(String, Vec<String>), Saving> {
    use crate::look_plugins::{self, Kind};
    // A theme read back from the looks carries the plugin it came with; that is the engine's note, not a field.
    if let Value::Object(fields) = &mut theme {
        fields.remove("plugin");
    }
    // The id is read ahead of the checks only to find the plugin's folder; parse refuses a bad one.
    static ID: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^[a-z0-9][a-z0-9-]{0,39}$").unwrap());
    let Some(id) = theme.get("id").and_then(Value::as_str).filter(|id| ID.is_match(id)).map(String::from) else {
        let errors = parse(&theme, &crate::backdrops::dir(data_root)).err();
        return Err(Saving::Refused(errors.unwrap_or_else(|| vec!["id: lowercase letters, digits and dashes, up to 40".into()])));
    };
    let root = look_plugins::save_root(data_root, Kind::Theme, &id).map_err(|e| Saving::Refused(vec![e]))?;
    let taken = look_plugins::take_from_inbox(data_root, &crate::backdrops::dir(&root), &look_plugins::named_files(&theme["backdrop"]));
    let saved = write_theme(&root, theme);
    let published = saved.and_then(|(id, low, name, about)| {
        look_plugins::publish(data_root, &root, Kind::Theme, &id, &name, about.as_deref()).map_err(Saving::Failed)?;
        Ok((id, low))
    });
    match published {
        Ok(out) => {
            look_plugins::clear_inbox(data_root, &taken);
            Ok(out)
        }
        Err(e) => {
            look_plugins::discard_unpublished(&root);
            Err(e)
        }
    }
}

/// Checks and writes [theme] into the look plugin at [root]; its id, the roles short of AA, its name and description.
fn write_theme(root: &Path, mut theme: Value) -> Result<(String, Vec<String>, String, Option<String>), Saving> {
    let dir = crate::looks::themes_dir(root);
    let backdrops_dir = crate::backdrops::dir(root);
    let (id, tokens) = parse(&theme, &backdrops_dir).map_err(Saving::Refused)?;
    // An inline page is written beside the plugin's backdrops, so the app can serve it.
    if let Some(Value::Object(look)) = theme.get("backdrop").cloned() {
        let look = super::dart_io::create_dir(&backdrops_dir)
            .and_then(|_| crate::backdrops::store_html(look, &backdrops_dir, &crate::backdrops::theme_page(&id)))
            .map_err(Saving::Failed)?;
        theme["backdrop"] = Value::Object(look);
    }
    super::dart_io::create_dir(&dir)
        .and_then(|_| write_atomically(&dir.join(format!("{id}.json")).to_string_lossy(), &dart_json_indented(&theme)))
        .map_err(Saving::Failed)?;
    let name = theme["name"].as_str().unwrap_or(&id).to_string();
    let about = theme["description"].as_str().map(String::from);
    Ok((id, shortfalls(&tokens), name, about))
}

/// Uninstalls the plugin made for theme [id], with the page and wallpaper it owns.
pub(crate) fn remove_theme(data_root: &Path, id: &str) -> Result<(), Saving> {
    crate::look_plugins::remove(data_root, crate::look_plugins::Kind::Theme, id).map_err(|e| Saving::Refused(vec![e]))
}

/// Asks the app to apply a theme, failing with `dart_io`'s error text.
fn request_apply(dir: &Path, key: Option<&str>) -> Result<(), String> {
    super::dart_io::create_dir(dir)?;
    write_atomically(&dir.join("apply.json").to_string_lossy(), &dart_json(&json!({"key": key})))
}

pub fn call(ctx: &Ctx, name: &str, args: &Map<String, Value>) -> Answer {
    let dir = store_dir(ctx);
    let saved: Vec<(String, Map<String, Value>)> = crate::look_plugins::themes(&ctx.data_root())
        .into_iter()
        .filter_map(|t| match t {
            Value::Object(mut t) => {
                t.remove("plugin");
                Some((t.get("id")?.as_str()?.to_string(), t))
            }
            _ => None,
        })
        .collect();
    let find = |id: &str| saved.iter().find(|(k, _)| k == id).map(|(_, v)| v);
    let fail = Answer::Thrown;
    match name {
        "theme_list" => {
            let saved: Vec<Value> = saved
                .iter()
                .map(|(id, t)| json!({"id": id, "name": t.get("name").cloned().unwrap_or(Value::Null), "dark": t.get("dark").cloned().unwrap_or(Value::Null)}))
                .collect();
            Answer::Text(dart_json(&json!({"builtIn": BASE_KEYS, "scenes": SCENE_KEYS, "saved": saved})))
        }
        "theme_get" => {
            let id = match args.get("id") {
                Some(Value::String(s)) => s.clone(),
                other => {
                    let shown = other.map_or("null".to_string(), super::prompts::dart_to_string);
                    return Answer::Text(dart_json(&json!({"error": format!("no saved theme \"{shown}\"")})));
                }
            };
            match find(&id) {
                Some(theme) => {
                    // Its page comes back inline, as it was given, so it can be edited and saved again.
                    let mut theme = theme.clone();
                    let page =
                        theme.get("backdrop").and_then(|b| b.get("html")).and_then(|h| h.get("file")).and_then(Value::as_str).map(String::from);
                    if let Some(file) = page.filter(|f| *f == crate::backdrops::theme_page(&id)) {
                        let owner = crate::look_plugins::owner_of(&ctx.data_root(), crate::look_plugins::Kind::Theme, &id);
                        if let Some(text) = owner.and_then(|o| fs::read_to_string(o.backdrops_dir().join(file)).ok()) {
                            theme["backdrop"]["html"] = Value::String(text);
                        }
                    }
                    Answer::Text(dart_json_indented(&Value::Object(theme)))
                }
                None => Answer::Text(dart_json(&json!({"error": format!("no saved theme \"{id}\"")}))),
            }
        }
        "theme_save" => {
            let theme = args.get("theme").filter(|t| !t.is_null());
            if let (None, Some(Value::String(delete))) = (theme, args.get("delete_id")) {
                return match remove_theme(&ctx.data_root(), delete) {
                    Ok(()) => Answer::Text(dart_json(&json!({"ok": true, "deleted": delete}))),
                    Err(Saving::Refused(errors)) => Answer::Text(dart_json(&json!({"error": errors.join("; ")}))),
                    Err(Saving::Failed(e)) => fail(e),
                };
            }
            if let (None, Some(Value::String(apply_id))) = (theme, args.get("apply_id")) {
                let key = if apply_id == "default" {
                    None
                } else if BASE_KEYS.contains(&apply_id.as_str()) || SCENE_KEYS.contains(&apply_id.as_str()) {
                    Some(apply_id.clone())
                } else if find(apply_id).is_some() {
                    Some(format!("custom.{apply_id}"))
                } else {
                    return Answer::Text(dart_json(&json!({"error": format!("no theme \"{apply_id}\"")})));
                };
                return match request_apply(&dir, key.as_deref()) {
                    Ok(()) => Answer::Text(dart_json(&json!({"ok": true, "active": apply_id}))),
                    Err(e) => fail(e),
                };
            }
            let (id, low) = match save_theme(&ctx.data_root(), theme.cloned().unwrap_or(Value::Null)) {
                Ok(saved) => saved,
                Err(Saving::Refused(errors)) => return Answer::Text(dart_json(&json!({"ok": false, "errors": errors}))),
                Err(Saving::Failed(e)) => return fail(e),
            };
            let apply = args.get("apply") != Some(&Value::Bool(false));
            if apply {
                if let Err(e) = request_apply(&dir, Some(&format!("custom.{id}"))) {
                    return fail(e);
                }
            }
            let mut out = Map::new();
            out.insert("ok".into(), json!(true));
            out.insert("id".into(), json!(id));
            out.insert("applied".into(), json!(apply));
            if !low.is_empty() {
                out.insert(
                    "contrast".into(),
                    json!(format!("Below WCAG AA, so the app lifts these until they pass: {}. Adjust them to keep your own shade.", low.join("; "))),
                );
            }
            out.insert(
                "note".into(),
                json!(if apply {
                    "The app switches to it now. It is an installed plugin of its own: Settings > Plugins lists it, and uninstalling it there removes it."
                } else {
                    "Saved as an installed plugin of its own (Settings > Plugins); the operator can pick it in Settings > General."
                }),
            );
            if let Some(owner) = crate::look_plugins::owner_of(&ctx.data_root(), crate::look_plugins::Kind::Theme, &id) {
                out.insert("plugin".into(), json!(owner.id));
            }
            Answer::Text(dart_json(&Value::Object(out)))
        }
        _ => Answer::Text(dart_json(&json!({"error": format!("unknown theme tool {name}")}))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn errors(theme: Value) -> Vec<String> {
        let folder = std::env::temp_dir().join("cs-theme-parse-none");
        parse(&theme, &folder).err().unwrap_or_default()
    }

    #[test]
    fn a_theme_sets_more_than_roles_and_nothing_escapes_its_stylesheet() {
        let base = json!({"id": "deep-sea", "name": "Deep Sea", "dark": true});
        let with = |k: &str, v: Value| {
            let mut t = base.clone();
            t[k] = v;
            t
        };
        assert!(errors(with("colors", json!({"panel-list": "#102030", "term-ansi-15": "#fff"}))).is_empty());
        assert!(errors(with("frame", json!("linear-gradient(135deg, #0b1622, #10283a)"))).is_empty());
        assert!(errors(with("radius", json!(1.4))).is_empty());
        assert!(errors(with("font", json!({"ui": "Inter, system-ui, sans-serif"}))).is_empty());
        assert!(errors(with("backdrop", json!({"css": "linear-gradient(#000, #123)", "dark": true}))).is_empty());
        // Nothing set at all, an unknown colour, a frame or font that could close its rule, a radius out of range.
        assert_eq!(errors(base.clone()).len(), 1);
        assert_eq!(errors(with("colors", json!({"not-a-token": "#fff"}))).len(), 1);
        assert_eq!(errors(with("frame", json!("red; } body { display: none"))).len(), 1);
        assert_eq!(errors(with("font", json!({"ui": "x} html {color:red"}))).len(), 1);
        assert_eq!(errors(with("radius", json!(3))).len(), 1);
        assert!(errors(with("backdrop", json!({"image": {"url": "http://plain.example/a.png"}}))).iter().any(|e| e.starts_with("backdrop.image")));
    }
}
